// Control remoto de TV box con agente (root): registro, estado, órdenes y archivos.
//
// El agente (server/tvbox/iptv-agente.sh) corre en el equipo como servicio del sistema y consulta al
// portal cada cierto tiempo. Habla HTTP/1.0 en texto plano "clave=valor" para no necesitar nada más que
// el sh y el nc que ya trae Android (toybox). Nunca se abre un puerto en el equipo: él pregunta, el portal
// responde con la siguiente orden pendiente. Contrato completo en docs/API.md (sección 4).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config, ROOT_DIR } from '../config.js';
import { db, insertId, whereSearch } from '../db/index.js';
import { readApkInfo } from '../lib/apk.js';
import { logAction } from '../lib/log.js';
import { getSettings, saveSettings } from '../lib/settings.js';
import {
  HttpError, bool, int, now, parseJson, randomString,
} from '../lib/util.js';

export const TVBOX_DIR = path.join(ROOT_DIR, 'tvbox');
export const AGENT_FILE = path.join(TVBOX_DIR, 'iptv-agente.sh');
/** Archivos del agente que el panel deja descargar para instalarlo a mano (agente.conf lo genera el panel). */
export const TVBOX_FILES = ['iptv-agente.sh', 'iptv-agente.rc', 'instalar-agente.sh', 'README.md'];
export const MAX_DECO_FILE_BYTES = 512 * 1024 * 1024;
const MAX_OUTPUT_CHARS = 64 * 1024;
const MAX_PACKAGES = 400;
const SENT_GRACE_SECONDS = 120; // margen sobre el tiempo de la orden antes de darla por perdida
const LIVE_SECONDS = 300; // consultas seguidas mientras alguien mira el equipo en el panel
const LIVE_POLL_SECONDS = 5;
const INVENTORY_EVERY_SECONDS = 6 * 3600;
const DEFAULT_EXPIRE_HOURS = 72;
const MAX_TARGETS = 1000;

const PKG_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/;

/** Teclas del control remoto que se pueden enviar (nombre → código de Android). */
export const REMOTE_KEYS = {
  home: 3, back: 4, up: 19, down: 20, left: 21, right: 22, ok: 23, enter: 66,
  vol_up: 24, vol_down: 25, mute: 164, menu: 82, play_pause: 85, channel_up: 166, channel_down: 167,
};

const quote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** Script corto que resume el estado del equipo (respuesta visible de «Actualizar datos»). Sin grep: no todos lo traen. */
const SUMMARY_SCRIPT = [
  'echo "Equipo: $(getprop ro.product.manufacturer) $(getprop ro.product.model) · Android $(getprop ro.build.version.release)"',
  'u=$(cut -d. -f1 /proc/uptime); echo "Encendido hace: $((u / 86400)) d $((u % 86400 / 3600)) h $((u % 3600 / 60)) min · Carga: $(cut -d" " -f1-3 /proc/loadavg)"',
  "sed -n -e '/^MemTotal:/p' -e '/^MemFree:/p' -e '/^Cached:/p' /proc/meminfo",
  'df /data 2>/dev/null; df /system 2>/dev/null | tail -n 1',
  'exit 0',
].join('\n');

function openAppScript(pkg) {
  const p = quote(pkg);
  return [
    `p=${p}`,
    'a=$(cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.LEANBACK_LAUNCHER "$p" 2>/dev/null | tail -n 1)',
    'case "$a" in */*) ;; *) a=$(cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER "$p" 2>/dev/null | tail -n 1) ;; esac',
    'case "$a" in */*) am start -n "$a" ;; *) monkey -p "$p" 1 ;; esac',
  ].join('\n');
}

/**
 * Tipos de orden. `build` devuelve el script (sh) que ejecuta el equipo. Los parámetros se validan antes de
 * llegar aquí, así que lo que entra a un script nunca es texto libre, salvo el comando manual (`shell`).
 */
export const COMMAND_TYPES = {
  reboot: { label: () => 'Reiniciar el equipo', timeout: 60, build: () => 'reboot' },
  refresh: { label: () => 'Actualizar datos del equipo', timeout: 60, build: () => SUMMARY_SCRIPT },
  open_app: { label: (p) => `Abrir ${p.package}`, timeout: 60, params: ['package'], build: (p) => openAppScript(p.package) },
  stop_app: {
    label: (p) => `Cerrar ${p.package}`, timeout: 60, params: ['package'],
    build: (p) => `am force-stop ${quote(p.package)} && echo "Cerrada: ${p.package}"`,
  },
  uninstall_app: {
    label: (p) => `Desinstalar ${p.package}`, timeout: 180, params: ['package'],
    build: (p) => `pm uninstall ${quote(p.package)}`,
  },
  install_apk: {
    label: (_p, file) => `Instalar ${file.name}`, timeout: 1200, params: ['file_id'],
    build: (_p, file) => [
      `f=/data/local/tmp/iptv-agente-${file.id}.apk`,
      `sh "$AGENTE" bajar ${file.id} ${file.md5} "$f" || exit 2`,
      'pm install -r "$f"; c=$?',
      'rm -f "$f"',
      'exit $c',
    ].join('\n'),
  },
  send_file: {
    label: (p, file) => `Enviar ${file.name} a ${p.dest}`, timeout: 1200, params: ['file_id', 'dest'],
    build: (p, file) => `sh "$AGENTE" bajar ${file.id} ${file.md5} ${quote(p.dest)} && ls -l ${quote(p.dest)}`,
  },
  key: {
    label: (p) => `Tecla «${p.key}»`, timeout: 30, params: ['key'],
    build: (p) => `input keyevent ${REMOTE_KEYS[p.key]}`,
  },
  update_agent: { label: () => 'Actualizar el agente', timeout: 180, build: () => 'sh "$AGENTE" actualizar' },
  shell: { label: (p) => `Comando: ${String(p.command).split('\n')[0].slice(0, 80)}`, timeout: null, params: ['command'], build: (p) => p.command },
};

/* ------------------------------------ Utilidades ------------------------------------ */

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

const newSecret = () => crypto.randomBytes(24).toString('hex');

let agentVersionCache = null;
/** Versión del agente que trae este portal (línea IPTV_AGENTE_VERSION= del script). */
export function bundledAgentVersion() {
  if (agentVersionCache !== null) return agentVersionCache;
  try {
    const m = /^IPTV_AGENTE_VERSION=["']?([\w.-]+)/m.exec(fs.readFileSync(AGENT_FILE, 'utf8'));
    agentVersionCache = m ? m[1] : '';
  } catch {
    agentVersionCache = '';
  }
  return agentVersionCache;
}

function versionLess(a, b) {
  const pa = String(a || '').split('.').map((x) => int(x, 0));
  const pb = String(b || '').split('.').map((x) => int(x, 0));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0);
  }
  return false;
}

/** Lee el cuerpo "clave=valor" del agente. Lo que va después de "[inventory]" es el inventario. */
export function parseReport(text) {
  const status = {};
  let inventory = null;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line === '[inventory]') {
      inventory = { props: {}, packages: [] };
      continue;
    }
    const i = line.indexOf('=');
    if (i <= 0) continue;
    const key = line.slice(0, i).trim().toLowerCase().slice(0, 40);
    const value = line.slice(i + 1).trim().slice(0, 500);
    if (!inventory) {
      status[key] = value;
    } else if (key === 'package') {
      if (inventory.packages.length >= MAX_PACKAGES) continue;
      const [name, versionName, versionCode] = value.split('|');
      if (name && PKG_RE.test(name)) {
        inventory.packages.push({ package: name, version: (versionName || '').slice(0, 64), code: int(versionCode) });
      }
    } else {
      inventory.props[key] = value;
    }
  }
  if (inventory) inventory.packages.sort((a, b) => a.package.localeCompare(b.package));
  return { status, inventory };
}

const num = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Estado normalizado que se guarda y se muestra en el panel. */
export function normalizeStatus(s) {
  const [ssid, rssi, speed] = String(s.wifi || '').split('|');
  let temp = num(s.temp);
  if (temp !== null && temp > 1000) temp = Math.round(temp / 1000); // algunos núcleos reportan miligrados
  return {
    uptime: num(s.uptime),
    temp,
    load: num(s.load),
    ram_total_kb: num(s.ram_total),
    ram_free_kb: num(s.ram_free),
    data_total_kb: num(s.data_total),
    data_free_kb: num(s.data_free),
    system_free_kb: num(s.system_free),
    app: s.app && PKG_RE.test(s.app) ? s.app : null,
    screen: s.screen === 'on' || s.screen === 'off' ? s.screen : null,
    ip: s.ip || null,
    network: s.network || null,
    wifi_ssid: ssid || null,
    wifi_rssi: num(rssi),
    wifi_speed: num(speed),
    adb_port: num(s.adb_port),
  };
}

/** Datos de identidad que manda el equipo (cambian poco: se guardan en columnas). */
function identityPatch(status, inventory, agent = {}) {
  const s = { ...(inventory?.props || {}), ...status };
  const pick = (v, max) => (v === undefined || v === null || v === '' ? undefined : String(v).slice(0, max));
  const patch = {
    brand: pick(s.brand, 100),
    model: pick(s.model, 255),
    android: pick(s.android, 32),
    serial: pick(s.serial, 100),
    mac: s.mac ? String(s.mac).toUpperCase().slice(0, 32) : undefined,
    local_ip: pick(s.ip, 64),
    agent_version: pick(s.version, 32),
  };
  for (const [k, v] of Object.entries(patch)) if (v === undefined || v === agent[k]) delete patch[k];
  return patch;
}

async function deviceIdFor(appDeviceId) {
  if (!appDeviceId) return null;
  const uid = `id:${appDeviceId}`.slice(0, 128);
  const direct = await db('devices').where({ uid }).first('id');
  if (direct) return direct.id;
  const alias = await db('device_aliases').where({ uid }).first('device_id');
  return alias ? alias.device_id : null;
}

function pollSeconds(agent, settings, t) {
  if (agent.live_until && Number(agent.live_until) > t) return LIVE_POLL_SECONDS;
  return Math.max(10, int(agent.poll_seconds, 0) || int(settings.deco_poll_seconds, 60));
}

function isOnline(agent, settings, t) {
  if (!agent.last_seen_at) return false;
  const poll = Math.max(10, int(agent.poll_seconds, 0) || int(settings.deco_poll_seconds, 60));
  return t - Number(agent.last_seen_at) <= Math.max(poll * 3, 180);
}

/* ------------------------------------ Lado del equipo ------------------------------------ */

/** Registro (o nuevo registro tras restablecer) de un equipo con la clave de registro del portal. */
export async function registerAgent(enrollToken, body, ip) {
  const settings = await getSettings();
  if (!settings.deco_enroll_token || !safeEqual(enrollToken, settings.deco_enroll_token)) {
    throw new HttpError(401, 'Clave de registro inválida');
  }
  const { status, inventory } = parseReport(body);
  const uid = String(status.uid || '').trim().toLowerCase();
  if (!/^[a-z0-9_-]{8,64}$/.test(uid)) throw new HttpError(400, 'Falta la huella del equipo (uid)');
  const t = now();
  let agent = await db('deco_agents').where({ uid }).first();
  if (agent && !bool(agent.enabled)) throw new HttpError(403, 'Este equipo está bloqueado en el portal');
  const identity = identityPatch(status, inventory, agent || {});
  if (!agent) {
    const id = await insertId(db, 'deco_agents', {
      uid, token: newSecret(), enabled: true, ...identity, last_ip: ip || null,
      first_seen_at: t, last_seen_at: t, created_at: t, updated_at: t,
    });
    agent = await db('deco_agents').where({ id }).first();
    await logAction(null, 'deco.register', 'deco', id, { model: agent.model || null, ip });
  } else {
    await db('deco_agents').where({ id: agent.id }).update({ ...identity, last_ip: ip || null, last_seen_at: t, updated_at: t });
  }
  return [`id=${agent.id}`, `token=${agent.token}`, `interval=${pollSeconds(agent, settings, t)}`].join('\n') + '\n';
}

/** Equipo dueño del token (cabecera Authorization: Bearer). */
export async function authAgent(req) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) throw new HttpError(401, 'Falta el token del equipo');
  const agent = await db('deco_agents').where({ token }).first();
  if (!agent) throw new HttpError(401, 'Equipo no registrado');
  if (!bool(agent.enabled)) throw new HttpError(403, 'Equipo bloqueado en el portal');
  return agent;
}

/** Órdenes vencidas o sin respuesta: se cierran para que no queden pendientes para siempre. */
async function closeStale(t, agentId = null) {
  const scope = (q) => (agentId ? q.where('agent_id', agentId) : q);
  await scope(db('deco_commands').where('status', 'pending').whereNotNull('expires_at').where('expires_at', '<', t))
    .update({ status: 'expired', finished_at: t });
  const sent = await scope(db('deco_commands').where('status', 'sent')).select('id', 'sent_at', 'timeout_seconds', 'type');
  const lost = sent.filter((c) => t - Number(c.sent_at || 0) > Number(c.timeout_seconds || 0) + SENT_GRACE_SECONDS).map((c) => c.id);
  if (lost.length) {
    await db('deco_commands').whereIn('id', lost).update({
      status: 'failed', finished_at: t, output: 'El equipo no devolvió el resultado (se apagó, se reinició o perdió la conexión).',
    });
  }
}

/** Reporte periódico: guarda el estado y devuelve el intervalo y, si hay, la siguiente orden. */
export async function handlePoll(agent, body, ip) {
  const settings = await getSettings();
  const t = now();
  const { status, inventory } = parseReport(body);
  const st = normalizeStatus(status);
  const patch = {
    ...identityPatch(status, inventory, agent),
    status: JSON.stringify(st), last_seen_at: t, last_ip: ip || null, updated_at: t,
  };
  if (!agent.first_seen_at) patch.first_seen_at = t;
  if (inventory) {
    patch.inventory = JSON.stringify(inventory);
    patch.inventory_at = t;
  }
  const appDeviceId = String(status.app_device_id || '').trim().slice(0, 64);
  if (appDeviceId && (appDeviceId !== agent.app_device_id || !agent.device_id)) {
    patch.app_device_id = appDeviceId;
    const deviceId = await deviceIdFor(appDeviceId);
    if (deviceId) patch.device_id = deviceId;
  }
  await db('deco_agents').where({ id: agent.id }).update(patch);
  await closeStale(t, agent.id);

  const lines = [`interval=${pollSeconds(agent, settings, t)}`];
  const inventoryAt = inventory ? t : Number(agent.inventory_at || 0);
  if (t - inventoryAt > INVENTORY_EVERY_SECONDS) lines.push('inventory=1');
  const cmd = await db('deco_commands').where({ agent_id: agent.id, status: 'pending' }).orderBy('id').first();
  if (cmd) {
    const taken = await db('deco_commands').where({ id: cmd.id, status: 'pending' }).update({ status: 'sent', sent_at: t });
    if (taken) {
      lines.push(`command=${cmd.id}`, `type=${cmd.type}`, `timeout=${cmd.timeout_seconds}`, '--', cmd.script || '');
    }
  }
  return lines.join('\n') + '\n';
}

/** Resultado de una orden: código de salida y lo que escribió en pantalla. */
export async function handleResult(agent, commandId, exitCode, output) {
  const cmd = await db('deco_commands').where({ id: int(commandId, 0), agent_id: agent.id }).first();
  if (!cmd) throw new HttpError(404, 'Orden no encontrada');
  if (!['sent', 'pending'].includes(cmd.status)) return 'ok\n'; // ya cancelada o vencida
  const code = int(exitCode, null);
  let text = String(output || '');
  if (text.length > MAX_OUTPUT_CHARS) text = `${text.slice(0, MAX_OUTPUT_CHARS)}\n… (salida recortada)`;
  await db('deco_commands').where({ id: cmd.id }).update({
    status: code === 0 ? 'done' : 'failed', exit_code: code, output: text, finished_at: now(),
  });
  await db('deco_agents').where({ id: agent.id }).update({ last_seen_at: now() });
  return 'ok\n';
}

/* ------------------------------------ Archivos ------------------------------------ */

const decoFilePath = (file) => path.join(config.decoFilesDir, `${file.id}.bin`);

export function tempDecoFilePath() {
  fs.mkdirSync(config.decoFilesDir, { recursive: true });
  return path.join(config.decoFilesDir, `.subida-${randomString(10)}.part`);
}

async function hashFile(p) {
  const md5 = crypto.createHash('md5');
  const sha = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(p)) {
    md5.update(chunk);
    sha.update(chunk);
  }
  return { md5: md5.digest('hex'), sha256: sha.digest('hex') };
}

function serializeFile(f) {
  return {
    id: f.id,
    name: f.name,
    kind: f.kind,
    package_name: f.package_name || null,
    version_name: f.version_name || null,
    version_code: f.version_code === null || f.version_code === undefined ? null : Number(f.version_code),
    size: Number(f.size || 0),
    md5: f.md5,
    sha256: f.sha256 || null,
    created_by: f.created_by || null,
    created_at: Number(f.created_at),
    missing: !fs.existsSync(decoFilePath(f)),
  };
}

export async function listFiles() {
  return (await db('deco_files').orderBy('id', 'desc')).map(serializeFile);
}

/** Guarda un archivo subido (APK u otro) para enviarlo a los equipos. */
export async function addFile(tmpPath, originalName, admin) {
  const name = path.basename(String(originalName || 'archivo')).replace(/[^\w .,()+-]/g, '_').slice(0, 200) || 'archivo';
  const size = fs.statSync(tmpPath).size;
  const { md5, sha256 } = await hashFile(tmpPath);
  let apk = null;
  if (/\.apk$/i.test(name)) apk = readApkInfo(tmpPath); // lanza 400 si no es un APK válido
  const id = await insertId(db, 'deco_files', {
    name,
    kind: apk ? 'apk' : 'file',
    package_name: apk?.package ?? null,
    version_name: apk?.versionName ?? null,
    version_code: apk?.versionCode ?? null,
    size,
    md5,
    sha256,
    created_by: admin?.username ?? null,
    created_at: now(),
  });
  const file = await db('deco_files').where({ id }).first();
  fs.renameSync(tmpPath, decoFilePath(file));
  await logAction(admin, 'deco.file_upload', 'deco_file', id, { name, size, package: apk?.package ?? null });
  return serializeFile(file);
}

export async function deleteFile(id, admin) {
  const file = await db('deco_files').where({ id }).first();
  if (!file) throw new HttpError(404, 'Archivo no encontrado');
  await db('deco_files').where({ id }).del();
  fs.rmSync(decoFilePath(file), { force: true });
  await logAction(admin, 'deco.file_delete', 'deco_file', id, { name: file.name });
  return { ok: true };
}

/**
 * Archivo para descargar desde el equipo (o el panel).
 * Con `agent` solo se entrega si alguna orden suya lo usa: un equipo no descarga los archivos de otros.
 */
export async function fileForDownload(id, agent = null) {
  const fileId = int(id, 0);
  const file = await db('deco_files').where({ id: fileId }).first();
  if (!file) throw new HttpError(404, 'Archivo no encontrado');
  if (agent) {
    const active = await db('deco_commands').where('agent_id', agent.id)
      .whereIn('status', ['pending', 'sent']).select('params');
    const suyo = active.some((c) => int((parseJson(c.params, {}) || {}).file_id, 0) === fileId);
    if (!suyo) throw new HttpError(404, 'Archivo no encontrado');
  }
  const p = decoFilePath(file);
  if (!fs.existsSync(p)) throw new HttpError(404, 'El archivo ya no está en el servidor');
  return { file, path: p };
}

/* ------------------------------------ Lado del panel ------------------------------------ */

function serializeAgent(a, settings, t, extra = {}) {
  const status = parseJson(a.status, null) || {};
  const latest = bundledAgentVersion();
  const effectivePoll = Math.max(10, int(a.poll_seconds, 0) || int(settings.deco_poll_seconds, 60));
  return {
    id: a.id,
    uid: a.uid,
    name: a.name || null,
    display_name: a.name || [a.brand, a.model].filter(Boolean).join(' ') || `TV box ${a.id}`,
    notes: a.notes || '',
    enabled: bool(a.enabled),
    online: isOnline(a, settings, t),
    live: Boolean(a.live_until && Number(a.live_until) > t),
    brand: a.brand || null,
    model: a.model || null,
    android: a.android || null,
    serial: a.serial || null,
    mac: a.mac || null,
    local_ip: a.local_ip || null,
    last_ip: a.last_ip || null,
    agent_version: a.agent_version || null,
    agent_outdated: Boolean(latest && a.agent_version && versionLess(a.agent_version, latest)),
    poll_seconds: a.poll_seconds === null || a.poll_seconds === undefined ? null : Number(a.poll_seconds),
    effective_poll_seconds: effectivePoll,
    status,
    device_id: a.device_id || null,
    device: a.device_id ? {
      id: a.device_id,
      name: extra.device_name || null,
      user_id: extra.user_id || null,
      username: extra.username || null,
      full_name: extra.full_name || null,
    } : null,
    pending_commands: Number(extra.pending || 0),
    first_seen_at: a.first_seen_at ? Number(a.first_seen_at) : null,
    last_seen_at: a.last_seen_at ? Number(a.last_seen_at) : null,
    inventory_at: a.inventory_at ? Number(a.inventory_at) : null,
    created_at: Number(a.created_at),
  };
}

function agentsQuery() {
  return db('deco_agents as a')
    .leftJoin('devices as d', 'd.id', 'a.device_id')
    .leftJoin('users as u', 'u.id', 'd.user_id')
    .select('a.*', 'd.name as device_name', 'd.user_id as user_id', 'u.username as username', 'u.full_name as full_name');
}

async function pendingCounts(ids) {
  if (!ids.length) return new Map();
  const rows = await db('deco_commands').whereIn('agent_id', ids).whereIn('status', ['pending', 'sent'])
    .groupBy('agent_id').select('agent_id').count({ c: '*' });
  return new Map(rows.map((r) => [r.agent_id, Number(r.c)]));
}

/** Listado con resumen: en línea, calientes, con órdenes pendientes. */
export async function listAgents(query = {}) {
  const settings = await getSettings();
  const t = now();
  await closeStale(t);
  const q = agentsQuery().orderBy('a.id');
  whereSearch(q, ['a.name', 'a.model', 'a.brand', 'a.local_ip', 'a.last_ip', 'a.mac', 'a.serial', 'u.username', 'u.full_name'], query.search);
  const rows = await q;
  const pending = await pendingCounts(rows.map((r) => r.id));
  let data = rows.map((r) => serializeAgent(r, settings, t, { ...r, pending: pending.get(r.id) }));
  const summary = {
    total: data.length,
    online: data.filter((a) => a.online).length,
    hot: data.filter((a) => a.online && (a.status.temp ?? 0) >= 80).length,
    outdated: data.filter((a) => a.agent_outdated).length,
    pending: data.reduce((s, a) => s + a.pending_commands, 0),
  };
  if (query.status === 'online') data = data.filter((a) => a.online);
  else if (query.status === 'offline') data = data.filter((a) => !a.online);
  else if (query.status === 'hot') data = data.filter((a) => a.online && (a.status.temp ?? 0) >= 80);
  return { data, summary, agent_version: bundledAgentVersion() };
}

/** Detalle de un equipo. `live` pide al equipo consultar seguido durante unos minutos. */
export async function getAgent(id, { live = false } = {}) {
  const settings = await getSettings();
  const t = now();
  await closeStale(t, id);
  if (live) await db('deco_agents').where({ id }).update({ live_until: t + LIVE_SECONDS });
  const row = await agentsQuery().where('a.id', id).first();
  if (!row) throw new HttpError(404, 'Equipo no encontrado');
  const pending = await pendingCounts([row.id]);
  const commands = await db('deco_commands').where({ agent_id: id }).orderBy('id', 'desc').limit(50);
  return {
    ...serializeAgent(row, settings, t, { ...row, pending: pending.get(row.id) }),
    inventory: parseJson(row.inventory, null),
    commands: commands.map((c) => serializeCommand(c)),
  };
}

export async function updateAgent(id, body, admin) {
  const agent = await db('deco_agents').where({ id }).first();
  if (!agent) throw new HttpError(404, 'Equipo no encontrado');
  const patch = {};
  if (body.name !== undefined) patch.name = String(body.name ?? '').trim().slice(0, 255) || null;
  if (body.notes !== undefined) patch.notes = String(body.notes ?? '').slice(0, 2000);
  if (body.enabled !== undefined) patch.enabled = bool(body.enabled);
  if (body.poll_seconds !== undefined) {
    patch.poll_seconds = body.poll_seconds === null || body.poll_seconds === '' ? null : Math.max(10, Math.min(3600, int(body.poll_seconds, 60)));
  }
  if (!Object.keys(patch).length) return getAgent(id);
  patch.updated_at = now();
  await db('deco_agents').where({ id }).update(patch);
  await logAction(admin, 'deco.update', 'deco', id, patch);
  return getAgent(id);
}

export async function deleteAgent(id, admin) {
  const agent = await db('deco_agents').where({ id }).first();
  if (!agent) throw new HttpError(404, 'Equipo no encontrado');
  await db('deco_agents').where({ id }).del();
  await logAction(admin, 'deco.delete', 'deco', id, { name: agent.name, model: agent.model });
  return { ok: true };
}

export function serializeCommand(c, extra = {}) {
  return {
    id: c.id,
    agent_id: c.agent_id,
    agent_name: extra.agent_name ?? undefined,
    batch: c.batch || null,
    type: c.type,
    label: c.label || c.type,
    params: parseJson(c.params, {}) || {},
    status: c.status,
    exit_code: c.exit_code === null || c.exit_code === undefined ? null : Number(c.exit_code),
    output: c.output || '',
    timeout_seconds: Number(c.timeout_seconds),
    created_by: c.created_by || null,
    created_at: Number(c.created_at),
    sent_at: c.sent_at ? Number(c.sent_at) : null,
    finished_at: c.finished_at ? Number(c.finished_at) : null,
    expires_at: c.expires_at ? Number(c.expires_at) : null,
  };
}

/** Valida los parámetros de una orden y devuelve { params, file }. */
async function validateParams(type, body) {
  const spec = COMMAND_TYPES[type];
  const raw = body && typeof body === 'object' ? body : {};
  const params = {};
  let file = null;
  for (const name of spec.params || []) {
    const v = raw[name];
    if (name === 'package') {
      const pkg = String(v || '').trim();
      if (!PKG_RE.test(pkg) || pkg.length > 128) throw new HttpError(400, 'Nombre de paquete no válido (p. ej. com.empresa.app)');
      params.package = pkg;
    } else if (name === 'file_id') {
      file = await db('deco_files').where({ id: int(v, 0) }).first();
      if (!file) throw new HttpError(400, 'Elige un archivo subido al panel');
      if (type === 'install_apk' && file.kind !== 'apk') throw new HttpError(400, 'Ese archivo no es un APK');
      params.file_id = file.id;
    } else if (name === 'dest') {
      const dest = String(v || '').trim();
      if (!/^\/(data|sdcard|storage)\/[\w./+-]+$/.test(dest) || dest.includes('..')) {
        throw new HttpError(400, 'Ruta de destino no válida (p. ej. /sdcard/Download/archivo.apk)');
      }
      params.dest = dest;
    } else if (name === 'key') {
      const key = String(v || '').trim();
      if (!(key in REMOTE_KEYS)) throw new HttpError(400, `Tecla no válida. Permitidas: ${Object.keys(REMOTE_KEYS).join(', ')}`);
      params.key = key;
    } else if (name === 'command') {
      const command = String(v || '').replace(/\r\n/g, '\n').trim();
      if (!command) throw new HttpError(400, 'Escribe el comando');
      if (command.length > 8000) throw new HttpError(400, 'El comando es demasiado largo (máximo 8000 caracteres)');
      params.command = command;
    }
  }
  return { params, file };
}

/** Crea la misma orden para uno o varios equipos. */
export async function createCommands(admin, body) {
  const type = String(body?.type || '');
  const spec = COMMAND_TYPES[type];
  if (!spec) throw new HttpError(400, `Tipo de orden no válido. Permitidos: ${Object.keys(COMMAND_TYPES).join(', ')}`);
  const ids = [...new Set((Array.isArray(body.agent_ids) ? body.agent_ids : []).map((x) => int(x, 0)).filter((x) => x > 0))];
  if (!ids.length) throw new HttpError(400, 'Elige al menos un equipo');
  if (ids.length > MAX_TARGETS) throw new HttpError(400, `Máximo ${MAX_TARGETS} equipos por envío`);
  const agents = await db('deco_agents').whereIn('id', ids).select('id', 'enabled');
  if (agents.length !== ids.length) throw new HttpError(400, 'Algún equipo ya no existe; actualiza la lista');
  const { params, file } = await validateParams(type, body.params);
  const timeout = spec.timeout ?? Math.max(10, Math.min(3600, int(body.params?.timeout_seconds, 120)));
  const t = now();
  const hours = Math.max(1, Math.min(24 * 30, int(body.expires_hours, DEFAULT_EXPIRE_HOURS)));
  const batch = ids.length > 1 ? randomString(12) : null;
  const row = {
    batch,
    type,
    label: spec.label(params, file).slice(0, 255),
    params: JSON.stringify(params),
    script: spec.build(params, file),
    timeout_seconds: timeout,
    status: 'pending',
    created_by: admin?.username ?? null,
    created_at: t,
    expires_at: t + hours * 3600,
  };
  const created = [];
  await db.transaction(async (trx) => {
    for (const id of ids) created.push(await insertId(trx, 'deco_commands', { ...row, agent_id: id }));
  });
  await logAction(admin, `deco.command.${type}`, 'deco', ids.length === 1 ? ids[0] : null, {
    agents: ids.length, batch, label: row.label, ...(type === 'shell' ? { command: params.command.slice(0, 500) } : {}),
  });
  const rows = await db('deco_commands').whereIn('id', created).orderBy('id');
  return { batch, created: created.length, blocked: agents.filter((a) => !bool(a.enabled)).length, commands: rows.map((c) => serializeCommand(c)) };
}

export async function listCommands(query = {}) {
  await closeStale(now());
  const q = db('deco_commands as c').leftJoin('deco_agents as a', 'a.id', 'c.agent_id')
    .select('c.*', 'a.name as agent_name', 'a.model as agent_model', 'a.brand as agent_brand')
    .orderBy('c.id', 'desc')
    .limit(Math.max(1, Math.min(500, int(query.limit, 100))));
  if (query.agent_id) q.where('c.agent_id', int(query.agent_id, 0));
  if (query.batch) q.where('c.batch', String(query.batch));
  if (query.status) q.where('c.status', String(query.status));
  const rows = await q;
  return rows.map((c) => serializeCommand(c, {
    agent_name: c.agent_name || [c.agent_brand, c.agent_model].filter(Boolean).join(' ') || `TV box ${c.agent_id}`,
  }));
}

export async function cancelCommand(id, admin) {
  const cmd = await db('deco_commands').where({ id }).first();
  if (!cmd) throw new HttpError(404, 'Orden no encontrada');
  if (cmd.status !== 'pending') throw new HttpError(409, 'Solo se pueden cancelar órdenes que el equipo aún no ha recogido');
  await db('deco_commands').where({ id, status: 'pending' }).update({ status: 'cancelled', finished_at: now() });
  await logAction(admin, 'deco.command.cancel', 'deco', cmd.agent_id, { command_id: id, label: cmd.label });
  return serializeCommand(await db('deco_commands').where({ id }).first());
}

/* ------------------------------------ Configuración ------------------------------------ */

/** Dirección del portal que usan los equipos: la configurada o la URL para clientes. */
function agentUrl(settings) {
  return (settings.deco_agent_url || settings.public_url || '').replace(/\/+$/, '');
}

export function agentConfText(url, token) {
  return [
    '# Agente de TV box del Portal IPTV. Va junto a iptv-agente.sh (ver server/tvbox/README.md).',
    `PANEL=${url}`,
    `REGISTRO=${token}`,
    '',
  ].join('\n');
}

/** Datos para conectar equipos nuevos (crea la clave de registro la primera vez). */
export async function getSetup() {
  let settings = await getSettings();
  if (!settings.deco_enroll_token) settings = await saveSettings({ deco_enroll_token: newSecret() });
  const url = agentUrl(settings);
  return {
    agent_url: url,
    agent_url_custom: settings.deco_agent_url || '',
    enroll_token: settings.deco_enroll_token,
    poll_seconds: int(settings.deco_poll_seconds, 60),
    agent_version: bundledAgentVersion(),
    conf: agentConfText(url || 'http://IP-DEL-PORTAL:PUERTO', settings.deco_enroll_token),
    keys: Object.keys(REMOTE_KEYS),
  };
}

export async function updateSetup(body, admin) {
  const patch = {};
  if (body.agent_url !== undefined) {
    const url = String(body.agent_url || '').trim().replace(/\/+$/, '');
    if (url && !/^http:\/\/[^/\s:]+(:\d{1,5})?$/i.test(url)) {
      throw new HttpError(400, 'Usa http://ip-o-dominio:puerto (los equipos no usan https ni rutas)');
    }
    patch.deco_agent_url = url;
  }
  if (body.poll_seconds !== undefined) patch.deco_poll_seconds = Math.max(10, Math.min(3600, int(body.poll_seconds, 60)));
  if (Object.keys(patch).length) {
    await saveSettings(patch);
    await logAction(admin, 'deco.setup', 'settings', null, patch);
  }
  return getSetup();
}

/** Nueva clave de registro: los equipos ya registrados siguen funcionando con su propio token. */
export async function rotateEnrollToken(admin) {
  await saveSettings({ deco_enroll_token: newSecret() });
  await logAction(admin, 'deco.rotate_token', 'settings', null, null);
  return getSetup();
}

/** ¿El token sirve para bajar el agente? Vale el de un equipo o la clave de registro. */
export async function canDownloadAgent(token) {
  if (!token) return false;
  const settings = await getSettings();
  if (settings.deco_enroll_token && safeEqual(token, settings.deco_enroll_token)) return true;
  const agent = await db('deco_agents').where({ token }).first('id', 'enabled');
  return Boolean(agent && bool(agent.enabled));
}
