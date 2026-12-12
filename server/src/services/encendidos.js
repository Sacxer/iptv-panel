// «Canales siempre encendidos»: el portal mantiene prendida su copia de los canales elegidos (y de
// los más vistos, si se pide), aunque en ese momento nadie los esté viendo. Así el cliente que
// entra arranca al instante, y el proveedor de internet ve una sola conexión estable en vez de
// decenas que se abren y se cierran.
//
// Solo tiene sentido en los canales que se entregan por relé: los de la red local van por
// redirección y el portal ni los toca.
import { db } from '../db/index.js';
import { getSettings } from '../lib/settings.js';
import { parseJson } from '../lib/util.js';
import { encender, relayStats, soltar } from './relay.js';
import { masVistos, volcarVistas } from './popularidad.js';

/** Canales que no sirven para repartir (el origen manda HLS o da error): no se insiste cada minuto. */
const descartados = new Map(); // id → hasta cuándo (ms)
const REINTENTO_MS = 30 * 60 * 1000;

const estado = { encendidos: [], ultimoRepaso: 0, motivos: {} };

/** ¿Estamos dentro del horario configurado? Vacío o 0-0 significa todo el día. */
export function enHorario(settings, fecha = new Date()) {
  const desde = Number(settings.warm_from_hour ?? 0);
  const hasta = Number(settings.warm_to_hour ?? 0);
  if (!Number.isInteger(desde) || !Number.isInteger(hasta) || desde === hasta) return true;
  const h = horaLocal(fecha, settings.timezone);
  return desde < hasta ? (h >= desde && h < hasta) : (h >= desde || h < hasta);
}

/** La hora del operador, no la del servidor (que suele estar en UTC). */
function horaLocal(fecha, zona) {
  if (!zona) return fecha.getHours();
  try {
    return Number(new Intl.DateTimeFormat('es-CO', { timeZone: zona, hour: 'numeric', hour12: false }).format(fecha)) % 24;
  } catch {
    return fecha.getHours();
  }
}

/** Qué canales deberían estar encendidos ahora mismo. */
export async function canalesAEncender(settings) {
  if (!settings.warm_enabled || !enHorario(settings)) return [];
  const tope = Math.max(0, Math.min(40, Number(settings.warm_max_channels) || 0)) || 40;

  // Los marcados a mano manda el operador; van primero.
  const marcados = await db('streams')
    .where({ type: 'live', enabled: true, always_on: true })
    .whereIn('delivery_mode', ['relay', 'recode'])
    .select('id', 'source_url', 'backup_urls', 'delivery_mode');
  const elegidos = new Map(marcados.map((s) => [s.id, { ...s, motivo: 'marcado' }]));

  // Y los más vistos, si se pidieron.
  const cuantos = Math.max(0, Math.min(40, Number(settings.warm_top) || 0));
  if (cuantos > 0) {
    const top = await masVistos({ limite: cuantos * 2, dias: Number(settings.warm_days) || 7 });
    if (top.length) {
      const filas = await db('streams')
        .whereIn('id', top.map((t) => t.stream_id))
        .where({ type: 'live', enabled: true })
        .whereIn('delivery_mode', ['relay', 'recode'])
        .select('id', 'source_url', 'backup_urls', 'delivery_mode');
      const porId = new Map(filas.map((f) => [f.id, f]));
      let puestos = 0;
      for (const t of top) {
        if (puestos >= cuantos) break;
        const fila = porId.get(t.stream_id);
        if (!fila || elegidos.has(fila.id)) continue;
        elegidos.set(fila.id, { ...fila, motivo: 'más visto' });
        puestos++;
      }
    }
  }

  return [...elegidos.values()].slice(0, tope);
}

/** Un repaso: prende lo que falte, suelta lo que ya no toca. */
export async function repasar() {
  const settings = await getSettings();
  const quiero = await canalesAEncender(settings);
  const ahora = Date.now();
  const deseados = new Set();
  const motivos = {};

  for (const canal of quiero) {
    if ((descartados.get(canal.id) ?? 0) > ahora) continue;
    const urls = [canal.source_url, ...(parseJson(canal.backup_urls, []) || [])].filter(Boolean);
    if (!urls.length) continue;
    deseados.add(canal.id);
    motivos[canal.id] = canal.motivo;
    const r = await encender(canal.id, urls, settings, canal.delivery_mode === 'recode');
    if (!r.ok) {
      // No es video continuo: se anota y no se vuelve a intentar en un buen rato.
      descartados.set(canal.id, ahora + REINTENTO_MS);
      deseados.delete(canal.id);
      delete motivos[canal.id];
    }
  }

  // Lo que estaba fijo y ya no toca, se suelta (se apaga solo cuando nadie lo esté viendo).
  for (const r of relayStats()) {
    if (r.always_on && !deseados.has(r.stream_id)) soltar(r.stream_id);
  }

  estado.encendidos = [...deseados];
  estado.motivos = motivos;
  estado.ultimoRepaso = Math.floor(ahora / 1000);
  return estado;
}

export function estadoEncendidos() {
  return { ...estado, descartados: [...descartados.keys()] };
}

/** Arranca el vigilante: repasa cada minuto y guarda las vistas acumuladas. */
export function startWarmKeeper() {
  const tick = async () => {
    try {
      await volcarVistas();
      await repasar();
    } catch (err) {
      console.error('Canales siempre encendidos:', err.message);
    }
  };
  const timer = setInterval(tick, 60_000);
  timer.unref();
  tick().catch(() => {});
  return () => clearInterval(timer);
}
