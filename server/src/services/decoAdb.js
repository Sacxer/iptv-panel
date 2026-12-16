// Instalación del agente en los TV box por la red, usando la depuración ADB que traen abierta de fábrica.
// Así no hay que llevar un PC hasta el equipo: el propio servidor se conecta, copia los archivos y lo reinicia.
//
// Todo pasa por aquí: buscar equipos en un rango de la red (puerto 5555), instalar en varios y, si se pide,
// cerrar la depuración al terminar. El trabajo corre en segundo plano y el panel consulta su avance.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { config } from '../config.js';
import { logAction } from '../lib/log.js';
import { HttpError, int, now } from '../lib/util.js';
import {
  agentConfText, checkPrepare, getSetup, prepareAgent, TVBOX_DIR, TVBOX_FILES,
} from './decos.js';
import { OWN_PACKAGE, removableApps, tipoDeDeco } from './decoPtovision.js';

export const ADB_PORT = 5555;
const ADB = process.env.ADB_PATH || 'adb';
const SCAN_TIMEOUT_MS = 1200;
const SCAN_CONCURRENCY = 64;
export const MAX_SCAN_HOSTS = 1024;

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
      resolve({ ok: !err, out: out || (err ? err.message : '') });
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
  if (!instalar.ok || /Falta |No se pudo|Hace falta root/i.test(instalar.out)) {
    return { ok: false, log, error: 'La instalación en el equipo falló (mira el detalle)' };
  }
  await paso('limpiar', ['-s', target, 'shell', 'rm', '-rf', REMOTE_DIR], { timeout: 15_000 });

  if (closeAdb) {
    // Con el agente instalado ya no hace falta la depuración abierta en la red.
    await paso('cerrar depuración', ['-s', target, 'shell',
      'setprop persist.service.adb.enable 0; setprop service.adb.tcp.port -1; setprop persist.adb.tcp.port ""'], { timeout: 20_000 });
  }
  await paso('reiniciar', ['-s', target, 'reboot'], { timeout: 30_000 });
  await adb(['disconnect', target], { timeout: 10_000 });
  // El instalador hace un primer reporte: de ahí sale el número del equipo en el panel.
  const id = int(/\(equipo (\d+)\)/.exec(instalar.out)?.[1], 0) || null;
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
  if (prepare?.user_id && lista.length > 1) throw new HttpError(400, 'La cuenta se manda a un equipo a la vez: elige uno solo');
  if (prepare) await checkPrepare(prepare); // que falle ahora y no con el equipo a medias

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
          const { commands } = await prepareAgent(admin, r.agentId, prepare);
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

export const TVBOX_AGENT_FILES = TVBOX_FILES;
