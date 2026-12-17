// Entrega de streams: validación de acceso, control de conexiones y redirección/proxy.
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { db, insertId } from '../db/index.js';
import {
  activeOutageFor, canAccessStream, clientIp, findUserByCredentials, sectionAllowed, userPackageIds, userStatus,
} from '../lib/access.js';
import { getSettings } from '../lib/settings.js';
import { bool, now, parseJson } from '../lib/util.js';
import { normalizeMac } from '../lib/deviceDetect.js';
import { recordDeviceSeen } from './devices.js';
import { serveFromRelay } from './relay.js';
import { anotarConexion } from './historialCliente.js';
import { anotarVista } from './popularidad.js';
import {
  effectiveMode, pickServer, queueKill, signNodeToken,
} from './nodes.js';

/** Conexiones en modo proxy que se pueden cortar desde el panel. */
const activeProxies = new Map();

/** Modos en los que el servidor sabe con exactitud cuándo el cliente cierra. */
export const EXACT_MODES = ['proxy', 'relay', 'node', 'app'];

export async function dropConnection(id) {
  const controller = activeProxies.get(id);
  if (controller) {
    controller.abort();
    activeProxies.delete(id);
  }
  const conn = await db('connections').where({ id }).first();
  if (conn?.server_id) queueKill(conn.server_id, id);
  await db('connections').where({ id }).del();
}

const NODE_TOKEN_TTL = 12 * 3600;

const KIND_TYPE = { live: 'live', movie: 'movie', series: 'episode' };
const STATUS_TEXT = {
  expired: 'Suscripción vencida',
  suspended: 'Servicio suspendido',
  disabled: 'Cuenta deshabilitada',
};

function deny(res, status, message) {
  res.status(status).type('text/plain; charset=utf-8').send(message);
}

/**
 * Atiende /live|movie|series/{u}/{p}/{id}.{ext}.
 * `kind` es 'live' | 'movie' | 'series'.
 */
export async function serveStream(req, res, { kind, username, password, streamId, ext }) {
  const user = await findUserByCredentials(username, password);
  if (!user) return deny(res, 401, 'Credenciales inválidas');

  const equipo = req.method !== 'HEAD' ? await recordDeviceSeen(req, user, 'stream') : null;
  const status = userStatus(user);
  if (status !== 'active') {
    return deny(res, 403, status === 'suspended' && user.suspension_reason ? user.suspension_reason : STATUS_TEXT[status]);
  }

  const packageIds = await userPackageIds(user.id);
  const outage = await activeOutageFor(packageIds);
  if (outage && bool(outage.block_playback)) {
    return deny(res, 403, `${outage.title}${outage.reason ? `: ${outage.reason}` : ''}`);
  }

  const stream = await db('streams').where({ id: streamId }).first();
  if (!stream || !bool(stream.enabled) || stream.type !== KIND_TYPE[kind]) return deny(res, 404, 'Contenido no encontrado');
  // Sección que no está en su plan: la misma respuesta que si no existiera
  if (!sectionAllowed(user, kind)) return deny(res, 404, 'Contenido no encontrado');

  const settings = await getSettings();
  const scope = packageIds.length ? packageIds : settings.allow_all_without_package ? null : [];
  if (!(await canAccessStream(stream, scope))) return deny(res, 403, 'El contenido no está incluido en tu plan');

  const t = now();
  const ip = clientIp(req);
  const userAgent = (req.get('user-agent') || '').slice(0, 500);
  const isHead = req.method === 'HEAD';
  // Firma estable del equipo, para contar conexiones por aparato y no por IP (la ONU se la cambia).
  // Un reproductor de televisor no puede mandar cabeceras: su identificador llega como ?did= en la dirección.
  const macCliente = normalizeMac(req.get('x-device-mac'));
  const idCliente = String(req.get('x-device-id') || req.query?.did || '').trim().slice(0, 100);
  const deviceKey = macCliente ? `mac:${macCliente}` : (idCliente ? `id:${idCliente}` : '');

  const urls = [stream.source_url, ...(parseJson(stream.backup_urls, []) || [])].filter(Boolean);
  // Para saber cuáles son los más vistos (y dejarlos encendidos de antemano).
  if (!isHead) anotarVista(stream.id);
  const isHls = ext === 'm3u8' || /\.m3u8(\?|$)/i.test(urls[0] || '');

  // 1) Decidir cómo se entrega: nodo (reenvío/transcodificación), directo, o el modo general de Ajustes.
  const mode = effectiveMode(stream);
  let server = null;
  let delivery; // node | direct | proxy | redirect | xtream_upstream
  if (mode === 'restream' || mode === 'transcode') {
    server = await pickServer(stream);
    if (server) delivery = 'node';
    else if (settings.node_fallback_direct && urls.length) delivery = 'redirect';
    else return deny(res, 503, 'No hay servidores de streaming disponibles para este canal');
  } else if (mode === 'direct') {
    delivery = 'redirect';
  } else if (mode === 'relay' && !isHls) {
    // Una sola copia del canal para todos: pensado para los que vienen de fuera.
    delivery = 'relay';
  } else if (mode === 'recode') {
    // Una sola copia y además convertida a H.264. Aquí sí vale un HLS de origen: lo abre ffmpeg.
    delivery = 'recode';
  } else if (settings.stream_mode === 'xtream_upstream' && settings.xtream_upstream_url && stream.xtream_id) {
    delivery = 'xtream_upstream';
  } else if (settings.stream_mode === 'proxy' && !isHls) {
    delivery = 'proxy';
  } else {
    delivery = 'redirect';
  }
  if (delivery !== 'xtream_upstream' && delivery !== 'node' && !urls.length) {
    return deny(res, 404, 'El contenido no tiene fuente configurada');
  }

  // 2) Control de conexiones.
  let connectionId = null;
  if (!isHead) {
    const timeout = Number(settings.connection_timeout_seconds) || 60;
    const active = await db('connections').where('user_id', user.id).where('last_seen_at', '>=', t - timeout);
    // Firma del equipo para contar conexiones. La IP no sirve: la ONU del cliente se la cambia y el portal
    // creía que era otro equipo, así que el cliente gastaba dos conexiones y le salía «límite alcanzado».
    // Se usa la MAC si la manda, si no su identificador, y solo como último recurso la IP con el agente.
    const esDeEsteEquipo = (c) => ((deviceKey && c.device_key)
      ? c.device_key === deviceKey
      : (!c.device_key && c.ip === ip && c.user_agent === userAgent));
    // Las conexiones de este aparato: por su firma o por el dispositivo registrado (aunque haya cambiado de IP).
    // Lo segundo solo si el dispositivo se sabe con certeza (su app lo dice o entró con su contraseña propia):
    // dos TV box iguales con la misma app en casas distintas se registran como uno y no deben quitarse la conexión.
    const seguro = equipo && (deviceKey || user.access_device_id || String(equipo.uid || '').startsWith('id:'));
    const propias = active.filter((c) => esDeEsteEquipo(c) || (seguro && c.device_id === equipo.id));
    // Límite propio del dispositivo (null = sin límite propio; 0 = bloqueado). El del cliente sigue siendo el tope.
    const limiteEquipo = equipo && equipo.max_connections !== null && equipo.max_connections !== undefined
      ? Number(equipo.max_connections) : null;
    if (limiteEquipo === 0) return deny(res, 403, 'Este equipo no tiene permitido ver. Comuníquese con su proveedor');
    // El mismo canal otra vez es la misma conexión. Otro canal abre otra solo si el equipo tiene permitidas
    // varias y le quedan libres (p. ej. multipantalla); si no, reemplaza la que tenía, como siempre.
    // Si el cliente ya usó todas las suyas, tampoco: el equipo cambia de canal en vez de quedarse sin ver.
    const max = Number(user.max_connections);
    const otraMas = limiteEquipo > 1 && propias.length < limiteEquipo && (!(max > 0) || active.length < max);
    let same = propias.find((c) => c.stream_id === stream.id) || null;
    if (!same && !otraMas) same = propias[0] || null;
    if (!same && max > 0 && active.length >= max) {
      return deny(res, 429, `Límite de conexiones alcanzado (${max})`);
    }
    const row = {
      stream_id: stream.id, stream_type: stream.type, last_seen_at: t, mode: delivery === 'node' ? 'node' : delivery,
      server_id: server?.id ?? null,
      ...(equipo ? { device_id: equipo.id } : {}),
      // Una conexión vieja sin firma la adopta en cuanto el equipo se identifica.
      ...(deviceKey ? { device_key: deviceKey } : {}),
    };
    if (same && !EXACT_MODES.includes(same.mode) && !['proxy', 'relay', 'node'].includes(delivery)) {
      await db('connections').where({ id: same.id }).update(row);
      connectionId = same.id;
    } else {
      // En modos exactos cada reproducción tiene su propia conexión; la anterior del mismo equipo se reemplaza.
      if (same) await dropConnection(same.id);
      connectionId = await insertId(db, 'connections', {
        ...row, user_id: user.id, ip, user_agent: userAgent, device_key: deviceKey || null, started_at: t,
      });
    }
    await db('users').where({ id: user.id }).update({ last_seen_at: t, last_ip: ip });
    anotarConexion({ userId: user.id, streamId: stream.id, ip, nueva: !same || same.stream_id !== stream.id });
  }

  // 3) Entregar.
  if (delivery === 'node') {
    const token = signNodeToken({ s: stream.id, c: connectionId || 0, u: user.id, e: t + NODE_TOKEN_TTL }, server.token);
    const nodeExt = ext === 'm3u8' ? 'm3u8' : 'ts';
    return res.redirect(302, `${server.public_url.replace(/\/+$/, '')}/live/${stream.id}.${nodeExt}?token=${token}`);
  }
  if (delivery === 'xtream_upstream') {
    const upstream = settings.xtream_upstream_url.replace(/\/+$/, '');
    const e = encodeURIComponent;
    return res.redirect(302, `${upstream}/${kind}/${e(username)}/${e(password)}/${stream.xtream_id}.${ext}`);
  }
  if (delivery === 'relay' || delivery === 'recode') {
    if (isHead) {
      res.status(200).type('video/mp2t').end();
      return undefined;
    }
    return await serveFromRelay(req, res, {
      streamId: stream.id, urls, settings,
      recodificar: delivery === 'recode',
      // El que ya viene en H.264 no se recodifica: se reempaqueta, que no cuesta nada.
      copiarVideo: delivery === 'recode' && /264|AVC/i.test(stream.health_video || ''),
    });
  }
  if (delivery === 'proxy') {
    if (isHead) {
      res.status(200).type(kind === 'live' ? 'video/mp2t' : 'video/mp4').end();
      return undefined;
    }
    return proxyStream(req, res, urls, connectionId, settings);
  }
  return res.redirect(302, urls[0]);
}

async function proxyStream(req, res, urls, connectionId, settings) {
  const controller = new AbortController();
  activeProxies.set(connectionId, controller);
  const heartbeatMs = Math.max(5, Math.floor((Number(settings.connection_timeout_seconds) || 60) / 3)) * 1000;
  const heartbeat = setInterval(() => {
    db('connections').where({ id: connectionId }).update({ last_seen_at: now() }).catch(() => {});
  }, heartbeatMs);

  let closed = false;
  res.on('close', () => {
    closed = true;
    clearInterval(heartbeat);
    controller.abort();
    if (activeProxies.get(connectionId) === controller) activeProxies.delete(connectionId);
    db('connections').where({ id: connectionId }).del().catch(() => {});
  });

  for (const url of urls) {
    if (closed) return;
    try {
      const headers = { 'User-Agent': req.get('user-agent') || 'VLC/3.0.20 LibVLC/3.0.20' };
      if (req.headers.range) headers.Range = req.headers.range;
      const upstream = await fetch(url, { headers, signal: controller.signal, redirect: 'follow' });
      if (!upstream.ok || !upstream.body) {
        await upstream.body?.cancel().catch(() => {});
        continue;
      }
      res.status(upstream.status);
      for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
        const v = upstream.headers.get(h);
        if (v) res.setHeader(h, v);
      }
      if (!upstream.headers.get('content-type')) res.setHeader('content-type', 'video/mp2t');
      await pipeline(Readable.fromWeb(upstream.body), res);
      return;
    } catch {
      if (closed || res.headersSent) {
        if (!res.writableEnded) res.destroy();
        return;
      }
      // Probar la siguiente fuente de respaldo.
    }
  }
  if (!res.headersSent) deny(res, 502, 'La fuente del canal no está disponible');
}
