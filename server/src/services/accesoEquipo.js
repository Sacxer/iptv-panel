// Las tres maneras de agregarle un dispositivo a un cliente, según la app con la que se va a conectar:
//   code → PTOVISION: se escribe un código de seis dígitos una sola vez.
//   mac  → PTOVISION: se registra la MAC y la app entra sola, sin escribir nada.
//   m3u  → cualquier otra app: un enlace (o usuario y contraseña) propio de ese equipo. Como nadie más lo
//          usa, el panel sabe qué aparato es aunque la app no lo diga, y borrarlo no afecta a los demás.
import crypto from 'node:crypto';
import { db, insertId } from '../db/index.js';
import { userStatus } from '../lib/access.js';
import { normalizeMac } from '../lib/deviceDetect.js';
import { logAction } from '../lib/log.js';
import { HttpError, now, oneOf } from '../lib/util.js';
import { crearCodigo } from './activacion.js';
import { redPropia } from './decoAdb.js';

export const FORMAS = ['code', 'm3u', 'mac'];

// Sin letras que se confundan al escribirla con el control remoto (l, 1, o, 0, i).
const LETRAS = 'abcdefghjkmnpqrstuvwxyz23456789';
const nuevaClave = () => Array.from({ length: 10 }, () => LETRAS[crypto.randomInt(LETRAS.length)]).join('');

/** Enlaces y datos para entrar con un usuario y una contraseña. */
export function enlaces(base, username, password) {
  const qs = `username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`;
  return {
    m3u_url: `${base}/get.php?${qs}&type=m3u_plus&output=ts`,
    m3u8_url: `${base}/get.php?${qs}&type=m3u_plus&output=m3u8`,
    epg_url: `${base}/xmltv.php?${qs}`,
    xtream: { server: base, username, password },
  };
}

/** Agrega el dispositivo al cliente y devuelve su registro. */
export async function agregarDispositivo({ user, body = {}, admin }) {
  const forma = oneOf(body.connect_by, FORMAS, 'connect_by');
  const t = now();
  const datos = {
    connect_by: forma, user_id: user.id, inventory_status: 'assigned', updated_at: t,
    name: String(body.name || '').trim().slice(0, 255) || null,
    notes: String(body.notes || '').trim().slice(0, 5000) || null,
  };
  if (body.max_connections !== undefined && body.max_connections !== null && body.max_connections !== '') {
    const n = Number(body.max_connections);
    if (!Number.isInteger(n) || n < 0 || n > 10) throw new HttpError(400, 'Las conexiones del equipo van de 0 a 10');
    datos.max_connections = n;
  }
  let previo = null;
  if (forma === 'm3u') datos.access_key = nuevaClave();
  if (forma === 'mac') {
    datos.mac = normalizeMac(body.mac);
    if (!datos.mac) throw new HttpError(400, 'Esa MAC no sirve. Son 12 letras y números, así: AA:BB:CC:DD:EE:FF');
    previo = await db('devices').where({ mac: datos.mac }).whereNot('inventory_status', 'retired')
      .orderBy('last_seen_at', 'desc').first();
    if (previo?.user_id && previo.user_id !== user.id) {
      const otro = await db('users').where({ id: previo.user_id }).first('username');
      throw new HttpError(409, `Esa MAC ya la tiene el cliente ${otro?.username || 'otro'}. Pásele el equipo a este cliente desde Dispositivos.`);
    }
  }
  let id = previo?.id;
  if (previo) {
    for (const k of ['name', 'notes']) if (!datos[k]) delete datos[k];
    await db('devices').where({ id }).update(datos);
  } else {
    // El tipo queda sin fijar: lo completa el equipo cuando se conecta.
    id = await insertId(db, 'devices', { type: 'unknown', ownership: 'unknown', source: 'manual', created_at: t, ...datos });
  }
  if (forma === 'code') await crearCodigo({ userId: user.id, deviceId: id, admin, horas: body.hours });
  return db('devices').where({ id }).first();
}

/**
 * Pasa un equipo a otro cliente (p. ej. el de un cliente que se retiró). La forma de conectarse sigue igual,
 * pero lo del cliente anterior deja de servir: otra contraseña propia u otro código. Si el TV box tiene el
 * agente y PTOVISION, se le puede poner la cuenta nueva sin ir a la casa.
 */
export async function pasarACliente({ device, user, admin, ponerCuenta = false }) {
  if (device.user_id === user.id) throw new HttpError(400, 'Ese equipo ya es de este cliente');
  const t = now();
  const datos = { user_id: user.id, last_user_id: device.user_id ?? device.last_user_id ?? null, inventory_status: 'assigned', updated_at: t };
  if (device.connect_by === 'm3u') datos.access_key = nuevaClave();
  await db('devices').where({ id: device.id }).update(datos);
  // Los avisos del dueño anterior ya no aplican.
  await db('device_alerts').where({ device_id: device.id, status: 'open' }).whereIn('type', ['new_tvbox', 'foreign_user', 'moved'])
    .update({ status: 'resolved', resolution: `Pasado al cliente ${user.username}`, resolved_by: admin?.id ?? null, resolved_at: t });
  if (device.connect_by === 'code') await crearCodigo({ userId: user.id, deviceId: device.id, admin });
  let cuenta = null;
  if (ponerCuenta) {
    const agente = await db('deco_agents').where({ device_id: device.id, enabled: true }).orderBy('last_seen_at', 'desc').first('id');
    if (!agente) cuenta = { ok: false, error: 'Este equipo no tiene el agente: hay que poner la cuenta en el televisor' };
    else {
      try {
        const { createCommands } = await import('./decos.js');
        const r = await createCommands(admin, { type: 'send_account', agent_ids: [agente.id], params: { user_id: user.id } });
        cuenta = { ok: true, command_id: r.commands[0]?.id ?? null };
      } catch (err) {
        cuenta = { ok: false, error: err.message };
      }
    }
  }
  await logAction(admin, 'device.transfer', 'device', device.id, { from: device.user_id ?? null, to: user.id, ponerCuenta });
  return { device: await db('devices').where({ id: device.id }).first(), cuenta };
}

/** Lo que hay que escribir (o no) en el equipo para que entre. */
export async function accesoDe(device, base) {
  const out = { device_id: device.id, connect_by: device.connect_by || null, connected: Boolean(device.last_seen_at) };
  if (device.connect_by === 'mac') out.mac = device.mac;
  if (device.connect_by === 'code') {
    const c = await db('activation_codes').where({ device_id: device.id, revoked: false }).orderBy('id', 'desc').first();
    const sirve = c && !c.used_at && (!c.expires_at || Number(c.expires_at) > now());
    out.code = sirve ? { code: c.code, expires_at: Number(c.expires_at) || null } : null;
  }
  if (device.connect_by === 'm3u' && device.access_key) {
    const user = await db('users').where({ id: device.user_id }).first('username');
    if (user) Object.assign(out, enlaces(base, user.username, device.access_key));
  }
  return out;
}

/**
 * La app sin cuenta pregunta si su MAC está registrada. La MAC se puede copiar, así que solo vale desde la
 * red del operador y para equipos agregados a propósito de esta manera.
 */
export async function entrarPorMac(mac, ip) {
  const m = normalizeMac(mac);
  if (!m) throw new HttpError(400, 'Este equipo no deja leer su MAC: use un código');
  if (!redPropia(ip)) throw new HttpError(403, 'La entrada por MAC solo funciona desde la red del proveedor');
  const device = await db('devices').where({ mac: m, connect_by: 'mac' }).whereNotNull('user_id')
    .whereNot('inventory_status', 'retired').first();
  const user = device && await db('users').where({ id: device.user_id }).first();
  if (!user) throw new HttpError(404, 'Esta MAC todavía no está registrada');
  if (userStatus(user) !== 'active') throw new HttpError(403, 'La cuenta de este equipo no está activa');
  return { user };
}
