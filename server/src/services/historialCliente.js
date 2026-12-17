// Historial de cada cliente: desde qué IP se ha conectado y qué canales abre. Con las IP se sabe qué cuenta
// es de qué cliente de la plataforma de facturación; con los canales se arma la pestaña «Lo que ve».
import { db } from '../db/index.js';
import { now } from '../lib/util.js';

const DIA = 86400;
const GUARDAR_VISTAS_DIAS = 90;
const GUARDAR_IPS_DIAS = 365;

export const limpiarIp = (ip) => String(ip || '').trim().replace(/^::ffff:/i, '').split('/')[0];

/** Suma o crea la fila. Dos reproducciones a la vez pueden chocar al crearla: la segunda suma. */
async function sumar(tabla, clave, cambios, inicial) {
  if (await db(tabla).where(clave).update(cambios)) return;
  await db(tabla).insert({ ...clave, ...inicial }).catch(() => db(tabla).where(clave).update(cambios));
}

/** Anota desde dónde entró (a la app o a un canal). */
export async function anotarIp(userId, ip) {
  const t = now();
  const dir = limpiarIp(ip).slice(0, 64);
  if (dir) await sumar('user_ips', { user_id: userId, ip: dir }, { last_seen_at: t }, { first_seen_at: t, last_seen_at: t }).catch(() => {});
}

/** Anota la conexión. No se espera: si falla el guardado, la reproducción sigue igual. */
export function anotarConexion({ userId, streamId, ip, nueva }) {
  const t = now();
  const tareas = [anotarIp(userId, ip)];
  if (nueva) {
    tareas.push(sumar('user_views', { user_id: userId, stream_id: streamId, day: Math.floor(t / DIA) },
      { views: db.raw('views + 1'), last_at: t }, { views: 1, last_at: t }));
  }
  return Promise.all(tareas).catch(() => {});
}

export async function purgarHistorial() {
  const t = now();
  await db('user_views').where('day', '<', Math.floor(t / DIA) - GUARDAR_VISTAS_DIAS).del();
  await db('user_ips').where('last_seen_at', '<', t - GUARDAR_IPS_DIAS * DIA).del();
}

/** IP conocidas de un cliente, la más reciente primero: [{ ip, last_seen_at }]. */
export async function ipsDeCliente(userId, limite = 20) {
  const rows = await db('user_ips').where({ user_id: userId }).orderBy('last_seen_at', 'desc').limit(limite);
  return rows.map((r) => ({ ip: r.ip, first_seen_at: Number(r.first_seen_at), last_seen_at: Number(r.last_seen_at) }));
}

/** Canales que más abre un cliente en los últimos `dias`. */
export async function loQueVe(userId, { dias = 30, limite = 50 } = {}) {
  const rows = await db('user_views as v').leftJoin('streams as s', 's.id', 'v.stream_id')
    .where('v.user_id', userId).where('v.day', '>', Math.floor(now() / DIA) - dias)
    .groupBy('v.stream_id', 's.name', 's.type')
    .select('v.stream_id', 's.name', 's.type').sum({ views: 'v.views' }).max({ last_at: 'v.last_at' })
    .orderBy('views', 'desc').limit(limite);
  return rows.map((r) => ({ stream_id: r.stream_id, name: r.name || 'Contenido eliminado', type: r.type || null, views: Number(r.views), last_at: Number(r.last_at) }));
}
