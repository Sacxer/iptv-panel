// Instalación del agente en los TV box por la red, usando la depuración ADB que traen abierta de fábrica.
// Así no hay que llevar un PC hasta el equipo: el propio servidor se conecta, copia los archivos y lo reinicia.
//
// Todo pasa por aquí: buscar equipos en un rango de la red o en todos los clientes, instalar en varios y, si se pide,
// cerrar la depuración al terminar. El trabajo corre en segundo plano y el panel consulta su avance.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { config } from '../config.js';
import { db } from '../db/index.js';
import { normalizeMac } from '../lib/deviceDetect.js';
import { logAction } from '../lib/log.js';
import { getSettings } from '../lib/settings.js';
import { HttpError, int, now } from '../lib/util.js';
import {
  agentConfText, checkPrepare, getSetup, prepareAgent, TVBOX_DIR, TVBOX_FILES,
} from './decos.js';
import { OWN_PACKAGE, removableApps, tipoDeDeco } from './decoPtovision.js';
import { anotarEquipo } from './devices.js';
import { mapStatus, refreshExternalClients } from './billingSync.js';

export const ADB_PORT = 5555;
const ADB = process.env.ADB_PATH || 'adb';
const SCAN_TIMEOUT_MS = 1200;
const SCAN_CONCURRENCY = 64;
export const MAX_SCAN_HOSTS = 1024;
/** Puertos que se prueban en cada cliente: el de siempre y el que se reenvía en su router. */
export const CLIENT_PORTS = [ADB_PORT, 15555];
const PROBE_CONCURRENCY = 4;
const CLIENT_SEEN_SECONDS = 3 * 86400; // con más días, esa IP ya puede ser de otro cliente
const SAME_CLIENT_SECONDS = 3600;

/** Permite usar un script .js como "adb" (pruebas): se ejecuta con el mismo Node. */
function adbCommand(args) {
  return /\.m?js$/i.test(ADB) ? [process.execPath, [ADB, ...args]] : [ADB, args];
}

/** Ejecuta adb. Devuelve { ok, out } y nunca lanza: el panel muestra la salida tal cual. */
export function adb(args, { timeout = 60_000 } = {}) {
  const [cmd, cmdArgs] = adbCommand(args);
  return new Promise((resolve) => {
    execFile(cmd, cmdArgs, { timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const out = `${stdout || ''}${stderr || ''}`.trim();
      resolve({ ok: !err, code: err ? (err.code ?? err.signal ?? null) : 0, out: out || (err ? err.message : '') });
    });
  });
}

/** ¿Está instalado adb en este servidor? */
export async function adbAvailable() {
  const r = await adb(['version'], { timeout: 10_000 });
  return { available: r.ok, version: r.ok ? r.out.split('\n')[0] : '', error: r.ok ? '' : r.out };
}

/* ------------------------------------ Buscar equipos ------------------------------------ */

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

export function parseIp(ip) {
  const m = IPV4.exec(String(ip || '').trim());
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((n) => n > 255)) return null;
  return parts;
}

/**
 * Dirección de un equipo: "192.168.30.5" o "190.40.1.2:15555" (cuando el router del cliente reenvía
 * la depuración a otro puerto). Devuelve null si no es válida.
 */
export function parseTarget(text) {
  const m = /^(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})(?::(\d{1,5}))?$/.exec(String(text || '').trim());
  if (!m || !parseIp(m[1])) return null;
  const port = m[2] ? Number(m[2]) : ADB_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { ip: m[1], port, target: `${m[1]}:${port}` };
}

/** Como se escribe en el panel: la IP sola si usa el puerto de siempre. */
const comoSeEscribe = (t) => (t.port === ADB_PORT ? t.ip : t.target);

const toInt = (parts) => ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
const toIp = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

/**
 * Direcciones de un rango: "192.168.30.0/24", "192.168.30.10-60" o una sola IP.
 * Nunca devuelve más de MAX_SCAN_HOSTS (para no barrer medio internet por error).
 */
export function expandRange(range) {
  const text = String(range || '').trim();
  const cidr = /^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/.exec(text);
  if (cidr) {
    const base = parseIp(cidr[1]);
    const bits = Number(cidr[2]);
    if (!base || bits < 16 || bits > 32) throw new HttpError(400, 'Rango no válido (usa de /16 a /32, p. ej. 192.168.30.0/24)');
    const size = 2 ** (32 - bits);
    if (size > MAX_SCAN_HOSTS) throw new HttpError(400, `Ese rango tiene ${size} direcciones: usa uno más pequeño (máximo ${MAX_SCAN_HOSTS})`);
    const start = (toInt(base) & (size === 2 ** 32 ? 0 : ~(size - 1))) >>> 0;
    const out = [];
    for (let i = 0; i < size; i++) {
      const ip = toIp(start + i);
      const last = (start + i) & 255;
      if (size > 2 && (last === 0 || last === 255)) continue; // red y difusión
      out.push(ip);
    }
    return out;
  }
  const rango = /^(\d+\.\d+\.\d+)\.(\d{1,3})\s*-\s*(\d{1,3})$/.exec(text);
  if (rango) {
    const desde = Number(rango[2]);
    const hasta = Number(rango[3]);
    if (desde > hasta || hasta > 255) throw new HttpError(400, 'Rango no válido (p. ej. 192.168.30.10-60)');
    if (hasta - desde + 1 > MAX_SCAN_HOSTS) throw new HttpError(400, `Máximo ${MAX_SCAN_HOSTS} direcciones`);
    const out = [];
    for (let i = desde; i <= hasta; i++) out.push(`${rango[1]}.${i}`);
    return out;
  }
  const uno = parseTarget(text);
  if (uno) return [comoSeEscribe(uno)];
  throw new HttpError(400, 'Escribe una IP (con puerto si el router lo reenvía, p. ej. 190.40.1.2:15555), '
    + 'un rango (192.168.30.10-60) o una red (192.168.30.0/24)');
}

/** Red local del servidor, para proponerla en el panel. */
export function suggestedRange(interfaces = os.networkInterfaces()) {
  for (const list of Object.values(interfaces)) {
    for (const a of list || []) {
      const family = a.family === 4 || a.family === 'IPv4';
      if (!family || a.internal) continue;
      const parts = parseIp(a.address);
      if (parts) return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
    }
  }
  return '';
}

/** ¿Tiene abierto el puerto de la depuración? */
export function portOpen(ip, port = ADB_PORT, timeout = SCAN_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    const done = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeout);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    socket.connect(port, ip);
  });
}

async function pool(items, limit, fn) {
  const out = [];
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const index = i++;
      const value = await fn(items[index]);
      if (value) out.push(value);
    }
  }));
  return out;
}

/** Datos del equipo (marca, modelo, serie y si ya tiene el agente). */
export async function probeDevice(ip) {
  const t = parseTarget(ip);
  if (!t) return { ip, reachable: false, authorized: false, detail: 'Dirección no válida' };
  const target = t.target;
  const conectado = await adb(['connect', target], { timeout: 15_000 });
  if (!/connected to/i.test(conectado.out)) {
    return { ip, reachable: true, authorized: false, detail: conectado.out || 'No respondió a la conexión ADB' };
  }
  const prop = async (name) => {
    const r = await adb(['-s', target, 'shell', 'getprop', name], { timeout: 15_000 });
    return r.ok ? r.out.trim() : '';
  };
  const marca = await prop('ro.product.manufacturer');
  if (!marca && !(await prop('ro.product.model'))) {
    return { ip, reachable: true, authorized: false, detail: 'El equipo pide autorizar esta conexión en su pantalla' };
  }
  const model = await prop('ro.product.model');
  const agente = await adb(['-s', target, 'shell', 'ls', '/system/iptv-agente/iptv-agente.sh'], { timeout: 15_000 });
  const red = await adb(['-s', target, 'shell', 'cat /sys/class/net/eth0/address /sys/class/net/wlan0/address'], { timeout: 15_000 });
  const mac = (red.out.match(/([0-9a-f]{2}:){5}[0-9a-f]{2}/gi) || []).map(normalizeMac).find(Boolean) || '';
  // Apps que no vienen de fábrica: para saber qué IPTV tiene hoy y si ya está la nuestra.
  const lista = await adb(['-s', target, 'shell', 'pm', 'list', 'packages', '-3'], { timeout: 20_000 });
  const apps = [...lista.out.matchAll(/^package:([\w.]+)\s*$/gm)].map((m) => m[1]);
  return {
    ip,
    reachable: true,
    authorized: true,
    has_app: apps.includes(OWN_PACKAGE),
    removable: removableApps(apps),
    brand: marca,
    model,
    kind: tipoDeDeco({ model, hardware: await prop('ro.hardware'), build: await prop('ro.build.display.id') }),
    android: await prop('ro.build.version.release'),
    serial: await prop('ro.serialno'),
    has_agent: agente.ok && !/no such file/i.test(agente.out),
    mac,
  };
}

/** Busca TV box con la depuración abierta en un rango de la red. */
export async function scan(range) {
  const { available, error } = await adbAvailable();
  if (!available) throw new HttpError(503, `Falta adb en el servidor: instálalo con "sudo apt-get install -y adb" (${error})`);
  const ips = expandRange(range);
  const abiertos = await pool(ips, SCAN_CONCURRENCY, async (dir) => {
    const t = parseTarget(dir);
    return t && (await portOpen(t.ip, t.port)) ? dir : null;
  });
  abiertos.sort((a, b) => toInt(parseTarget(a).ip.split('.').map(Number)) - toInt(parseTarget(b).ip.split('.').map(Number)));
  const devices = [];
  for (const ip of abiertos) devices.push(await probeDevice(ip));
  return { range, scanned: ips.length, devices };
}

/* ------------------------------------ Buscar en todos los clientes ------------------------------------ */

/** Red propia del operador (privadas y CGNAT). A una IP pública puede haber cualquiera: no se toca. */
export function redPropia(ip) {
  const p = parseIp(ip);
  if (!p) return false;
  const [a, b] = p;
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

/** Direcciones desde las que se conectaron los clientes en los últimos días, con quién estaba en cada una. */
async function clientAddresses(t = now()) {
  const rows = await db('devices as d')
    .join('users as u', 'u.id', db.raw('coalesce(d.user_id, d.last_user_id)'))
    .whereNotNull('d.last_ip').where('d.last_seen_at', '>', t - CLIENT_SEEN_SECONDS)
    .orderBy('d.last_seen_at', 'desc')
    .select('d.last_ip', 'd.last_seen_at', 'u.id', 'u.username', 'u.full_name');
  const porIp = new Map();
  const ajenas = new Set();
  for (const r of rows) {
    const ip = String(r.last_ip).replace(/^::ffff:/i, '');
    if (!redPropia(ip)) { ajenas.add(ip); continue; }
    if (!porIp.has(ip)) porIp.set(ip, []);
    const users = porIp.get(ip);
    if (!users.some((u) => u.id === r.id)) {
      users.push({ id: r.id, username: r.username, full_name: r.full_name || '', last_seen_at: Number(r.last_seen_at) });
    }
  }
  // También las casas de los clientes de WispHub, aunque nunca hayan puesto una cuenta: la IP la da WispHub.
  const wisp = new Map();
  const billing = (await getSettings()).billing_integration;
  if (billing?.base_url && billing.api_key) {
    await refreshExternalClients().catch((err) => console.error('Buscar TV box: no se pudo traer WispHub:', err.message));
    const externos = await db('external_clients as e').leftJoin('users as u', 'u.id', 'e.user_id').whereNotNull('e.ip')
      .select('e.ip', 'e.name', 'e.status', 'e.external_id', 'u.id', 'u.username', 'u.full_name');
    for (const e of externos) {
      if (mapStatus(e.status, billing) === 'disabled') continue; // retirados: ya no hay ONU
      const ip = String(e.ip).trim().replace(/^::ffff:/i, '');
      if (!redPropia(ip)) { ajenas.add(ip); continue; }
      if (!porIp.has(ip)) porIp.set(ip, []);
      if (!wisp.has(ip)) wisp.set(ip, []);
      wisp.get(ip).push({ name: e.name || '', external_id: e.external_id });
      const users = porIp.get(ip);
      // La cuenta unida a ese cliente es de esa casa aunque no se haya conectado en días.
      if (e.id && !users.some((u) => u.id === e.id)) users.push({ id: e.id, username: e.username, full_name: e.full_name || '', last_seen_at: null, wisphub: true });
    }
  }
  return { addresses: [...porIp].map(([ip, users]) => ({ ip, users, wisphub: wisp.get(ip) || [] })), skipped: ajenas.size };
}

let busqueda = null; // la última búsqueda (solo corre una a la vez)
let nextSearch = 1;

/** La última búsqueda en todos los clientes, terminada o en curso; null si no se ha hecho ninguna. */
export const clientSearch = () => busqueda;

/**
 * Prueba en todos los clientes si se puede llegar a un TV box. Solo mira: no instala ni cambia nada.
 * Corre en segundo plano y el panel consulta el avance.
 */
export async function startClientSearch(admin) {
  if (busqueda && !busqueda.finished_at) return busqueda;
  const { available, error } = await adbAvailable();
  if (!available) throw new HttpError(503, `Falta adb en el servidor: instálalo con "sudo apt-get install -y adb" (${error})`);
  const { addresses, skipped } = await clientAddresses();
  const job = {
    id: nextSearch++, started_at: now(), finished_at: null, error: null, ports: CLIENT_PORTS,
    total: addresses.length, checked: 0, found: 0, skipped, devices: [], unreachable: [],
  };
  busqueda = job;

  (async () => {
    const abiertos = [];
    await pool(addresses, SCAN_CONCURRENCY / CLIENT_PORTS.length, async ({ ip, users, wisphub }) => {
      const puertos = await Promise.all(CLIENT_PORTS.map((port) => portOpen(ip, port)));
      const con = CLIENT_PORTS.filter((_, i) => puertos[i]);
      for (const port of con) abiertos.push({ dir: comoSeEscribe({ ip, port, target: `${ip}:${port}` }), users, wisphub });
      if (!con.length) job.unreachable.push({ ip, users, wisphub });
      job.checked += 1;
      job.found = abiertos.length;
    });
    await pool(abiertos, PROBE_CONCURRENCY, async ({ dir, users, wisphub }) => {
      const equipo = await probeDevice(dir);
      await adb(['disconnect', parseTarget(dir).target], { timeout: 10_000 });
      // La cuenta se propone sola únicamente si en esa dirección hay un solo cliente y estuvo hace poco.
      // o si es la cuenta unida al cliente de WispHub que tiene esa IP.
      const seguro = users.length === 1 && (users[0].wisphub || now() - users[0].last_seen_at < SAME_CLIENT_SECONDS);
      if (seguro && equipo.authorized) {
        await anotarEquipo(equipo, { ip: parseTarget(dir).ip, userId: users[0].id, llama: false }).catch(() => {});
      }
      job.devices.push({ ...equipo, users, wisphub, user: seguro ? { id: users[0].id, username: users[0].username } : null });
    });
    await logAction(admin, 'deco.adb_search', 'deco', null, { clientes: job.total, equipos: job.devices.length }).catch(() => {});
  })().catch((err) => { job.error = err.message; }).finally(() => { job.finished_at = now(); });

  return job;
}

/* ------------------------------------ Instalar ------------------------------------ */

const jobs = new Map(); // id -> { id, started_at, finished_at, close_adb, devices: [...] }
let nextJob = 1;

const REMOTE_DIR = '/data/local/tmp/iptv-agente';

/** Instala el agente en un equipo. Devuelve { ok, log } con todo lo que respondió el equipo. */
export async function installOn(ip, { closeAdb = false, conf, files }) {
  const t = parseTarget(ip);
  if (!t) return { ok: false, log: [], error: 'Dirección no válida' };
  const target = t.target;
  const log = [];
  const paso = async (titulo, args, opciones) => {
    const r = await adb(args, opciones);
    log.push(`$ ${titulo}\n${r.out}`.trim());
    return r;
  };

  const conectar = await paso('conectar', ['connect', target], { timeout: 15_000 });
  if (!/connected to/i.test(conectar.out)) return { ok: false, log, error: 'No se pudo conectar por ADB' };

  await paso('root', ['-s', target, 'root'], { timeout: 30_000 });
  await new Promise((r) => { setTimeout(r, 2000); });
  await paso('reconectar', ['connect', target], { timeout: 15_000 });

  const quien = await paso('usuario', ['-s', target, 'shell', 'id', '-u'], { timeout: 15_000 });
  if (!/^0\b/m.test(quien.out)) {
    return { ok: false, log, error: 'El equipo no da root por ADB (hace falta una versión userdebug o con su)' };
  }

  await paso('carpeta', ['-s', target, 'shell', 'mkdir', '-p', REMOTE_DIR], { timeout: 15_000 });
  for (const [nombre, origen] of files) {
    const r = await paso(`copiar ${nombre}`, ['-s', target, 'push', origen, `${REMOTE_DIR}/${nombre}`], { timeout: 120_000 });
    if (!r.ok) return { ok: false, log, error: `No se pudo copiar ${nombre}` };
  }
  const confTmp = path.join(os.tmpdir(), `agente-conf-${process.pid}-${Date.now()}`);
  fs.writeFileSync(confTmp, conf);
  try {
    const r = await paso('copiar agente.conf', ['-s', target, 'push', confTmp, `${REMOTE_DIR}/agente.conf`], { timeout: 60_000 });
    if (!r.ok) return { ok: false, log, error: 'No se pudo copiar agente.conf' };
  } finally {
    fs.rmSync(confTmp, { force: true });
  }

  const instalar = await paso('instalar', ['-s', target, 'shell', 'sh', `${REMOTE_DIR}/instalar-agente.sh`], { timeout: 180_000 });
  // Se juzga por lo que dice el instalador, no por el código de salida: hay equipos en los que adb termina
  // con error aunque todo salió bien (el agente quedó instalado y reportando).
  if (!/Agente instalado/.test(instalar.out) || /Falta |No se pudo|Hace falta root/i.test(instalar.out)) {
    return { ok: false, log, error: 'La instalación en el equipo falló (mira el detalle)' };
  }
  if (!instalar.ok) log.push(`(adb terminó con código ${instalar.code}, pero el agente quedó instalado)`);
  await paso('limpiar', ['-s', target, 'shell', 'rm', '-rf', REMOTE_DIR], { timeout: 15_000 });

  // El instalador hace un primer reporte: de ahí sale el número del equipo en el panel.
  const id = int(/\(equipo (\d+)\)/.exec(instalar.out)?.[1], 0) || null;
  if (closeAdb && !id) {
    log.push('La depuración quedó abierta: el agente todavía no pudo hablar con el panel y sería la única forma de volver a entrar.');
  } else if (closeAdb) {
    // Con el agente reportando ya no hace falta la depuración abierta en la red.
    // Sin reiniciar el equipo (el cliente puede estar viendo): se reinicia solo el servicio de depuración, unos
    // segundos después, para que deje de escuchar en la red ya. Los ajustes quedan para los próximos encendidos.
    await paso('cerrar depuración', ['-s', target, 'shell',
      'setprop persist.service.adb.enable 0; setprop service.adb.tcp.port -1; setprop persist.adb.tcp.port ""; '
      + '( trap "" HUP; sleep 3; setprop ctl.restart adbd ) </dev/null >/dev/null 2>&1 &'], { timeout: 20_000 });
  }
  // Sin reiniciar: el instalador ya dejó el agente corriendo.
  await adb(['disconnect', target], { timeout: 10_000 });
  return { ok: true, log, agentId: id };
}

/** Archivos del agente que trae el portal (server/tvbox/). */
export function agentFiles() {
  const needed = ['iptv-agente.sh', 'iptv-agente.rc', 'instalar-agente.sh'];
  const files = needed.map((name) => [name, path.join(TVBOX_DIR, name)]);
  const falta = files.find(([, p]) => !fs.existsSync(p));
  if (falta) throw new HttpError(500, `Este portal no trae ${falta[0]} (server/tvbox/)`);
  return files;
}

export function jobState(id) {
  const job = jobs.get(int(id, 0));
  if (!job) throw new HttpError(404, 'Trabajo no encontrado');
  return job;
}

/** Instala en varios equipos, uno tras otro, en segundo plano. Devuelve el trabajo para seguirlo. */
export async function startInstall(admin, { ips = [], close_adb: closeAdb = false, prepare = null } = {}) {
  const lista = [...new Set(ips.map((ip) => String(ip).trim()))].filter((ip) => parseTarget(ip));
  if (!lista.length) throw new HttpError(400, 'Elige al menos un equipo');
  if (lista.length > 50) throw new HttpError(400, 'Máximo 50 equipos por vez');
  const { available, error } = await adbAvailable();
  if (!available) throw new HttpError(503, `Falta adb en el servidor: instálalo con "sudo apt-get install -y adb" (${error})`);

  const setup = await getSetup();
  if (!setup.agent_url) throw new HttpError(400, 'Primero indica la dirección del portal para los equipos (Conectar TV box)');
  const conf = agentConfText(setup.agent_url, setup.enroll_token);
  const files = agentFiles();
  if (prepare?.user_id && lista.length > 1) throw new HttpError(400, 'Una misma cuenta no se reparte en varios equipos: elige uno solo');
  // Con varios equipos, cada uno lleva la cuenta de su cliente: accounts = { dirección: id del cliente }.
  const cuentas = prepare?.accounts || {};
  const planDe = (ip) => ({ ...prepare, user_id: cuentas[ip] ?? prepare.user_id });
  if (prepare) for (const ip of lista) await checkPrepare(planDe(ip)); // que falle ahora y no con el equipo a medias

  const job = {
    id: nextJob++,
    started_at: now(),
    finished_at: null,
    close_adb: Boolean(closeAdb),
    devices: lista.map((ip) => ({ ip, status: 'pending', error: null, log: '' })),
  };
  jobs.set(job.id, job);
  if (jobs.size > 20) jobs.delete([...jobs.keys()][0]);

  (async () => {
    for (const device of job.devices) {
      device.status = 'running';
      try {
        const r = await installOn(device.ip, { closeAdb: job.close_adb, conf, files });
        device.status = r.ok ? 'done' : 'failed';
        device.error = r.error || null;
        device.log = (r.log || []).join('\n\n');
        device.agent_id = r.agentId || null;
        if (r.ok && prepare) {
          if (!r.agentId) throw new Error('El agente quedó instalado, pero no pudo hablar con el panel: prepáralo desde Control remoto cuando aparezca');
          const { commands } = await prepareAgent(admin, r.agentId, planDe(device.ip));
          device.queued = commands.map((c) => c.label);
        }
      } catch (err) {
        device.status = 'failed';
        device.error = err.message;
      }
    }
    job.finished_at = now();
    await logAction(admin, 'deco.adb_install', 'deco', null, {
      equipos: job.devices.map((d) => ({ ip: d.ip, estado: d.status })), cerro_adb: job.close_adb,
    }).catch(() => {});
  })();

  return job;
}

// Re-exportado (no copiado): decos.js y este archivo se importan mutuamente.
export { TVBOX_FILES as TVBOX_AGENT_FILES } from './decos.js';
