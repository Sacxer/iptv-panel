// Comparar las cuentas del panel con los clientes de la plataforma de facturación (WispHub): de quién es cada
// cuenta, cuáles sobran y qué clientes no tienen cuenta. Solo informa: no vincula, no corta y no borra nada.
//
// Cada cuenta se reconoce, en este orden: por el vínculo que ya tenga, por la cédula, porque su usuario aparece
// en algún dato de WispHub y por la IP desde la que se conecta. Si dos señales apuntan a clientes distintos no
// se adivina: queda en «revisar».
import { db } from '../db/index.js';
import { userStatus } from '../lib/access.js';
import { getSettings } from '../lib/settings.js';
import { HttpError, int, now, parseJson } from '../lib/util.js';
import { mapStatus, normalizeRecord, refreshExternalClients } from './billingSync.js';
import { redPropia } from './decoAdb.js';
import { limpiarIp } from './historialCliente.js';

const SEMANA = 7 * 86400;
const digitos = (v) => String(v ?? '').replace(/\D/g, '');
const texto = (v) => String(v ?? '').trim().toLowerCase();

/** Datos sueltos de un registro de WispHub: { 'plan_internet.nombre': '…' } (dos niveles). */
function campos(record, prefijo = '', nivel = 0) {
  const out = {};
  for (const [k, v] of Object.entries(record || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      if (nivel < 1) Object.assign(out, campos(v, `${prefijo}${k}.`, nivel + 1));
    } else if (v !== null && v !== '' && !Array.isArray(v)) out[`${prefijo}${k}`] = texto(v);
  }
  return out;
}

const unico = (map, key, value) => { if (key) map.set(key, map.has(key) && map.get(key) !== value ? null : value); };

/**
 * ¿En qué dato de WispHub está escrito el usuario del panel? (un número de contrato, el comentario, el usuario
 * PPPoE…). Donde también hay IP, las dos señales deben decir lo mismo; si no hay con qué comprobarlo, se pide que
 * coincidan casi todas las cuentas. Así una numeración parecida por casualidad no se toma por buena.
 */
function buscarCampoUsuario(usuarios, registros, porIp) {
  const porCampo = new Map();
  for (const r of registros) {
    for (const [campo, valor] of Object.entries(r.campos)) {
      if (!porCampo.has(campo)) porCampo.set(campo, new Map());
      const palabras = new Set([valor, ...valor.split(/[^a-z0-9._-]+/)].filter((p) => p.length >= 4));
      for (const p of palabras) unico(porCampo.get(campo), p, r);
    }
  }
  let mejor = null;
  for (const [campo, valores] of porCampo) {
    let coinciden = 0;
    let comparadas = 0;
    let iguales = 0;
    for (const u of usuarios) {
      const r = valores.get(texto(u.username));
      if (!r) continue;
      coinciden++;
      const porSuIp = porIp.get(u.id);
      if (porSuIp) { comparadas++; if (porSuIp.includes(r)) iguales++; }
    }
    const comprobado = comparadas >= 3 ? iguales / comparadas >= 0.7 && coinciden >= usuarios.length * 0.05 : coinciden >= usuarios.length * 0.6;
    if (coinciden >= 3 && comprobado && (!mejor || coinciden > mejor.matches)) {
      mejor = { field: campo, matches: coinciden, checked: comparadas, agree: iguales, valores };
    }
  }
  return mejor;
}

/** Lógica pura (se prueba sin red): usuarios del panel + registros de WispHub → grupos. */
export function comparar({ usuarios, registros }) {
  const porId = new Map(registros.map((r) => [r.id, r]));
  const indiceIp = new Map();
  const indiceCedula = new Map();
  const cedula = (r) => { const d = digitos(r.document_id); return d.length >= 5 ? d : ''; };
  for (const r of registros) {
    if (r.ip) indiceIp.set(r.ip, [...(indiceIp.get(r.ip) || []), r]);
    if (cedula(r)) indiceCedula.set(cedula(r), [...(indiceCedula.get(cedula(r)) || []), r]);
  }
  // La IP de un cliente retirado se le da a otro: mandan los que siguen vivos.
  const vivos = (lista = []) => {
    const v = lista.filter((r) => r.mapped !== 'disabled');
    return v.length ? v : lista;
  };

  const porIp = new Map();
  for (const u of usuarios) {
    const conocidas = u.ips.filter((x) => indiceIp.has(x.ip)); // de la más reciente a la más vieja
    // Todas las de la última semana de uso: si la cuenta se usa desde dos casas, no se adivina de quién es.
    const recientes = conocidas.filter((x) => x.at >= conocidas[0].at - SEMANA);
    if (recientes.length) porIp.set(u.id, [...new Set(recientes.flatMap((x) => vivos(indiceIp.get(x.ip))))]);
  }
  const campo = buscarCampoUsuario(usuarios, registros, porIp);

  const filas = usuarios.map((u) => {
    const fila = { user: u, client: null, method: null, group: null, note: '' };
    if (u.linked_id && porId.has(u.linked_id)) return { ...fila, client: porId.get(u.linked_id), method: 'linked' };
    const doc = digitos(u.document_id) || (/^\d{7,10}$/.test(u.username) ? u.username : '');
    const porCodigo = campo?.valores.get(texto(u.username));
    const senales = [
      ['document', vivos(indiceCedula.get(doc))],
      ['code', porCodigo ? [porCodigo] : []],
      ['ip', porIp.get(u.id) || []],
    ].filter(([, lista]) => lista.length);
    if (!senales.length) return { ...fila, group: u.last_seen_at ? 'no_client' : 'never_used' };
    // Cada señal da uno o varios candidatos: vale el que esté en todas.
    const quedan = senales.reduce((acc, [, lista]) => acc.filter((r) => lista.includes(r)), senales[0][1]);
    const mismaPersona = quedan.length > 0 && quedan.every((r) => cedula(r) && cedula(r) === cedula(quedan[0]));
    if (quedan.length === 1 || mismaPersona) return { ...fila, client: quedan[0], method: senales[0][0] };
    const nombres = [...new Set((quedan.length ? quedan : senales.flatMap(([, lista]) => lista)).map((r) => r.name || r.id))].slice(0, 4).join(' o de ');
    return { ...fila, group: 'review', note: `Puede ser de ${nombres}` };
  });

  // Varias cuentas para el mismo cliente: queda como principal la vinculada o la que se usó más recientemente.
  const porCliente = new Map();
  for (const f of filas) if (f.client) porCliente.set(f.client.id, [...(porCliente.get(f.client.id) || []), f]);
  for (const grupo of porCliente.values()) {
    grupo.sort((a, b) => Number(b.method === 'linked') - Number(a.method === 'linked')
      || (b.user.last_seen_at || 0) - (a.user.last_seen_at || 0) || a.user.id - b.user.id);
    grupo.forEach((f, i) => {
      f.group = f.client.mapped === 'disabled' ? 'cancelled' : i === 0 ? 'ok' : 'repeated';
      if (f.group === 'repeated') f.note = `Su cliente ya usa la cuenta ${grupo[0].user.username}`;
    });
  }
  // Quien tiene varios servicios y una sola cuenta no está «sin cuenta».
  const conCuenta = new Set(filas.map((f) => f.client && cedula(f.client)).filter(Boolean));
  const missing = registros.filter((r) => r.mapped !== 'disabled' && !r.linked && !porCliente.has(r.id) && !conCuenta.has(cedula(r)));
  return { filas, missing, campo: campo ? { field: campo.field, matches: campo.matches, checked: campo.checked, agree: campo.agree } : null };
}

const cliente = (r) => r && ({
  external_id: r.id, name: r.name, document_id: r.document_id, plan: r.plan, status: r.status, status_mapped: r.mapped, ip: r.ip,
});

/** Compara todas las cuentas con la última copia de los clientes de la plataforma. */
async function compararCopia(config) {
  const externos = await db('external_clients').where({ provider: config.provider });
  const vinculos = new Map(externos.filter((e) => e.user_id).map((e) => [e.user_id, e.external_id]));
  const registros = externos.map((e) => {
    const raw = parseJson(e.raw, {}) || {};
    return {
      id: e.external_id, row_id: e.id, name: e.name || '', document_id: e.document_id || '', plan: e.plan || '', status: e.status || '',
      mapped: mapStatus(e.status, config), ip: limpiarIp(e.ip || normalizeRecord(raw, config).ip), linked: Boolean(e.user_id), campos: campos(raw),
    };
  });
  const ips = new Map();
  const visto = new Map(); // también cuenta haber entrado a la app sin poner ningún canal
  for (const r of await db('user_ips').orderBy('last_seen_at', 'desc').select('user_id', 'ip', 'last_seen_at')) {
    const at = Number(r.last_seen_at);
    if (!visto.has(r.user_id)) visto.set(r.user_id, at);
    if (redPropia(r.ip)) ips.set(r.user_id, [...(ips.get(r.user_id) || []), { ip: r.ip, at }]);
  }
  const usuarios = (await db('users').orderBy('username')).map((u) => ({
    id: u.id, username: u.username, full_name: u.full_name || '', document_id: u.document_id || '', status: userStatus(u),
    last_seen_at: Math.max(Number(u.last_seen_at) || 0, visto.get(u.id) || 0) || null,
    linked_id: vinculos.get(u.id) || u.external_id || null, ips: ips.get(u.id) || [],
  }));
  return { usuarios, registros, ...comparar({ usuarios, registros }) };
}

/**
 * Cuentas reconocidas sin ninguna duda y todavía sin unir: id de external_clients → { user_id, method }.
 * Es lo único que la sincronización une además de lo que coincide por los datos de la cuenta.
 */
export async function reconocidosSinUnir(config) {
  const { filas } = await compararCopia(config);
  return new Map(filas.filter((f) => f.group === 'ok' && f.method !== 'linked' && !f.client.linked)
    .map((f) => [f.client.row_id, { user_id: f.user.id, method: f.method }]));
}

/** Trae los clientes de la plataforma y los compara con todas las cuentas del panel. */
export async function compararConPlataforma() {
  const config = (await getSettings()).billing_integration;
  if (!config.base_url || !config.api_key) throw new HttpError(400, 'Primero pon la API Key de WispHub en la pestaña «Conexión»');
  if (!(await refreshExternalClients())) throw new HttpError(502, 'WispHub no devolvió ningún cliente: no hay con qué comparar');
  const { usuarios, registros, filas, missing, campo } = await compararCopia(config);
  const summary = { ok: 0, repeated: 0, cancelled: 0, no_client: 0, never_used: 0, review: 0 };
  for (const f of filas) summary[f.group]++;
  const primera = await db('user_ips').min({ t: 'first_seen_at' }).first();
  return {
    compared_at: now(),
    accounts: usuarios.length,
    clients: registros.length,
    clients_active: registros.filter((r) => r.mapped !== 'disabled').length,
    clients_with_ip: registros.filter((r) => r.ip).length,
    history_since: primera?.t ? Number(primera.t) : null,
    username_field: campo,
    summary,
    items: filas.map((f) => ({
      user_id: f.user.id, username: f.user.username, full_name: f.user.full_name, status: f.user.status,
      last_seen_at: f.user.last_seen_at, ip: f.user.ips[0]?.ip || null, group: f.group, method: f.method, note: f.note,
      linked: f.method === 'linked', client: cliente(f.client),
    })),
    missing: missing.map(cliente),
  };
}

/** Pone en la cuenta los datos de WispHub que le falten. Nunca pisa lo que ya estaba escrito. */
export async function completarDatos(conn, userId, ext, { soloNombre = false } = {}) {
  const user = await conn('users').where({ id: userId }).first();
  const datos = soloNombre ? { full_name: ext.name } : {
    full_name: ext.name, document_id: ext.document_id, phone: ext.phone, email: ext.email, external_id: ext.external_id, external_status: ext.status,
  };
  const patch = Object.fromEntries(Object.entries(datos).filter(([k, v]) => v && !user[k]));
  if (Object.keys(patch).length) await conn('users').where({ id: userId }).update({ ...patch, updated_at: now() });
  return Object.keys(patch).length > 0;
}

/**
 * Une cada cuenta con su cliente de WispHub y completa los datos que falten (nombre, cédula, teléfono, correo).
 * Si el cliente ya tiene otra cuenta, a esta solo se le pone el nombre. Nunca pisa lo que ya estaba escrito.
 */
export async function unirComparados(items) {
  const lista = (Array.isArray(items) ? items : []).map((i) => ({ user: int(i?.user_id, 0), ext: String(i?.external_id || '') })).filter((i) => i.user && i.ext);
  if (!lista.length) throw new HttpError(400, 'Elige al menos una cuenta');
  if (lista.length > 5000) throw new HttpError(400, 'Máximo 5000 cuentas por vez');
  const { provider } = (await getSettings()).billing_integration;
  const out = { linked: 0, named: 0, skipped: 0 };
  await db.transaction(async (trx) => {
    for (const { user: userId, ext: externalId } of lista) {
      const ext = await trx('external_clients').where({ provider, external_id: externalId }).first();
      if (!ext || !(await trx('users').where({ id: userId }).first())) { out.skipped++; continue; }
      if (ext.user_id && ext.user_id !== userId) {
        if (await completarDatos(trx, userId, ext, { soloNombre: true })) out.named++; else out.skipped++;
        continue;
      }
      await trx('external_clients').where({ id: ext.id }).update({ user_id: userId, link_method: ext.link_method || 'compare' });
      await completarDatos(trx, userId, ext);
      out.linked++;
    }
  });
  return out;
}
