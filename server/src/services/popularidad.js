// Cuántas veces se abre cada canal. Con esto el portal sabe cuáles son los más vistos y los
// puede dejar encendidos de antemano, para que el cliente no espere al arrancar.
import { db } from '../db/index.js';
import { now } from '../lib/util.js';

const HORA = 3600;
const GUARDAR_DIAS = 60;

/** Pendientes por guardar: id del canal → cuántas veces. Se vuelcan cada tanto, no una por una. */
const pendientes = new Map();

/** Anota que alguien abrió el canal. No espera: si falla el guardado, no se le daña la reproducción. */
export function anotarVista(streamId) {
  const id = Number(streamId);
  if (!Number.isInteger(id) || id <= 0) return;
  pendientes.set(id, (pendientes.get(id) || 0) + 1);
}

/** Vuelca al disco lo acumulado. */
export async function volcarVistas() {
  if (!pendientes.size) return 0;
  const lote = [...pendientes.entries()];
  pendientes.clear();
  const hora = Math.floor(now() / HORA) * HORA;
  let guardadas = 0;
  for (const [streamId, veces] of lote) {
    try {
      const fila = await db('stream_views').where({ stream_id: streamId, hour: hora }).first();
      if (fila) await db('stream_views').where({ id: fila.id }).update({ views: fila.views + veces });
      else await db('stream_views').insert({ stream_id: streamId, hour: hora, views: veces });
      guardadas += veces;
    } catch {
      // Si no se pudo guardar, se devuelve a la cola para el siguiente intento.
      pendientes.set(streamId, (pendientes.get(streamId) || 0) + veces);
    }
  }
  return guardadas;
}

/**
 * Los canales más vistos. `dias` es cuánto se mira atrás; `mismaHora` pesa el doble lo que se vio
 * a esta misma hora del día, porque la televisión se ve por costumbre (noticias, novela, partido).
 */
export async function masVistos({ limite = 10, dias = 7, mismaHora = true } = {}) {
  const desde = now() - dias * 86400;
  const filas = await db('stream_views').where('hour', '>=', desde).select('stream_id', 'hour', 'views');
  if (!filas.length) return [];
  const horaActual = Math.floor((now() % 86400) / HORA);
  const puntos = new Map();
  for (const f of filas) {
    const h = Math.floor((Number(f.hour) % 86400) / HORA);
    const cerca = mismaHora && Math.abs(h - horaActual) <= 1;
    const peso = cerca ? 2 : 1;
    puntos.set(f.stream_id, (puntos.get(f.stream_id) || 0) + Number(f.views) * peso);
  }
  return [...puntos.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, Math.max(0, limite))
    .map(([stream_id, puntaje]) => ({ stream_id, puntaje }));
}

/** Borra lo más viejo, para que la tabla no crezca sin fin. */
export async function purgarVistas() {
  await db('stream_views').where('hour', '<', now() - GUARDAR_DIAS * 86400).del();
}
