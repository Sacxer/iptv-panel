// Revisión periódica de las fuentes de canales y películas (en línea / caídos).
import { db } from '../db/index.js';
import { getSettings } from '../lib/settings.js';
import { analizarTs, resumirTs } from '../lib/tsinfo.js';
import { idList, now, parseJson } from '../lib/util.js';

const UA = 'VLC/3.0.20 LibVLC/3.0.20';

const state = {
  running: false,
  progress: { total: 0, done: 0, online: 0, offline: 0 },
  started_at: null,
  finished_at: null,
  last_result: null,
};

export const healthState = () => ({ ...state, progress: { ...state.progress } });

/** Igual que healthState, pero si el servidor se reinició recupera la fecha de la última revisión guardada. */
export async function healthStatus() {
  const current = healthState();
  if (!current.last_result) {
    const row = await db('streams').max({ t: 'health_checked_at' }).first();
    if (row?.t) current.last_result = { finished_at: Number(row.t), restored: true };
  }
  return current;
}

function errorText(err) {
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return 'Tiempo de espera agotado';
  const code = err?.cause?.code || err?.code;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'Dominio no encontrado';
  if (code === 'ECONNREFUSED') return 'Conexión rechazada';
  if (code === 'ECONNRESET') return 'Conexión reiniciada por el origen';
  if (code === 'CERT_HAS_EXPIRED' || String(code).includes('CERT')) return 'Certificado SSL inválido';
  return (err?.message || 'Error desconocido').slice(0, 200);
}

/** Lee el cuerpo durante `ms` y devuelve cuántos bytes llegaron. */
async function leerDurante(res, ms) {
  const reader = res.body?.getReader();
  if (!reader) return { bytes: 0, primero: null, segundos: 0 };
  const inicio = Date.now();
  let bytes = 0;
  let primero = null;
  const muestra = [];
  let muestraBytes = 0;
  try {
    while (Date.now() - inicio < ms) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value?.length) {
        if (primero === null) primero = Buffer.from(value.subarray(0, 512));
        // Una muestra más larga para leer las tablas del canal (qué imagen y qué sonido trae).
        if (muestraBytes < MUESTRA_MAX) {
          const cacho = Buffer.from(value.subarray(0, MUESTRA_MAX - muestraBytes));
          muestra.push(cacho);
          muestraBytes += cacho.length;
        }
        bytes += value.length;
      }
    }
  } catch { /* el origen cortó: nos quedamos con lo recibido */ }
  reader.cancel().catch(() => {});
  return { bytes, primero, segundos: (Date.now() - inicio) / 1000, muestra: Buffer.concat(muestra) };
}

const lineas = (texto) => texto.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

/** Cuánto se guarda de cada canal para leer sus tablas: con 256 KB sobra y no pesa. */
const MUESTRA_MAX = 256 * 1024;

/** De una lista HLS maestra saca la variante; de una normal, los trozos con su duración. */
function leerHls(texto, base) {
  const l = lineas(texto);
  for (let i = 0; i < l.length; i++) {
    if (l[i].startsWith('#EXT-X-STREAM-INF') && l[i + 1] && !l[i + 1].startsWith('#')) {
      return { variante: new URL(l[i + 1], base).toString() };
    }
  }
  const trozos = [];
  for (let i = 0; i < l.length; i++) {
    const m = /^#EXTINF:([\d.]+)/.exec(l[i]);
    if (m && l[i + 1] && !l[i + 1].startsWith('#')) {
      trozos.push({ url: new URL(l[i + 1], base).toString(), segundos: Number(m[1]) || 0 });
    }
  }
  return { trozos };
}

/** Mide la calidad de un canal HLS bajando trozos reales. Devuelve los Mbps y una muestra del video. */
async function medirHls(texto, url, headers, timeoutMs, measureMs) {
  let lista = leerHls(texto, url);
  let base = url;
  if (lista.variante) {
    base = lista.variante;
    const r = await fetch(base, { headers, signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' });
    if (!r.ok) return null;
    lista = leerHls(await r.text(), base);
  }
  if (!lista.trozos?.length) return { mbps: null, muestra: null };
  const inicio = Date.now();
  let bytes = 0;
  let segundosVideo = 0;
  let muestra = null;
  for (const trozo of lista.trozos.slice(-3)) {
    if (Date.now() - inicio > measureMs) break;
    const r = await fetch(trozo.url, { headers, signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' })
      .catch(() => null);
    if (!r?.ok) continue;
    const cuerpo = Buffer.from(await r.arrayBuffer().catch(() => new ArrayBuffer(0)));
    bytes += cuerpo.length;
    if (!muestra && cuerpo.length) muestra = cuerpo.subarray(0, MUESTRA_MAX);
    segundosVideo += trozo.segundos;
  }
  const mbps = bytes && segundosVideo > 0 ? Number((bytes * 8 / 1e6 / segundosVideo).toFixed(2)) : null;
  return { mbps, muestra };
}

/**
 * Comprueba que una URL entregue contenido reproducible leyendo solo los primeros bytes.
 * Con `measureMs` además mide la calidad real (Mbps) que entrega el origen.
 * Devuelve { ok, ms, error, mbps }.
 */
export async function probeUrl(url, { timeoutMs = 8000, vod = false, measureMs = 0 } = {}) {
  const started = Date.now();
  const signal = AbortSignal.timeout(Math.max(timeoutMs, measureMs + timeoutMs));
  try {
    const headers = { 'User-Agent': UA };
    if (vod) headers.Range = 'bytes=0-4095';
    const res = await fetch(url, { headers, signal, redirect: 'follow' });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return { ok: false, ms: Date.now() - started, error: `HTTP ${res.status}`, mbps: null };
    }
    const type = (res.headers.get('content-type') || '').toLowerCase();
    const isPlaylist = /\.m3u8(\?|$)/i.test(res.url || url) || type.includes('mpegurl');
    if (isPlaylist) {
      const texto = await res.text();
      if (!texto.includes('#EXTM3U')) return { ok: false, ms: Date.now() - started, error: 'Lista HLS inválida', mbps: null };
      const medida = measureMs > 0 && !vod
        ? await medirHls(texto, res.url || url, headers, timeoutMs, measureMs).catch(() => null)
        : null;
      return {
        ok: true, ms: Date.now() - started, error: null, mbps: medida?.mbps ?? null,
        pistas: medida?.muestra ? resumirTs(analizarTs(medida.muestra)) : null,
      };
    }
    const { bytes, primero, segundos, muestra } = await leerDurante(res, measureMs > 0 && !vod ? measureMs : 1);
    if (!bytes || !primero) return { ok: false, ms: Date.now() - started, error: 'Respuesta vacía', mbps: null };
    if (type.includes('text/html')) {
      return { ok: false, ms: Date.now() - started, error: 'El origen devolvió una página web, no video', mbps: null };
    }
    // Un canal en vivo llega al ritmo del video, así que los bytes por segundo son su calidad real.
    const mbps = measureMs > 0 && !vod && segundos >= 1 ? Number((bytes * 8 / 1e6 / segundos).toFixed(2)) : null;
    return { ok: true, ms: Date.now() - started, error: null, mbps, pistas: muestra?.length ? resumirTs(analizarTs(muestra)) : null };
  } catch (err) {
    return { ok: false, ms: Date.now() - started, error: errorText(err), mbps: null };
  }
}

async function checkStream(stream, timeoutMs, measureMs) {
  const urls = [stream.source_url, ...(parseJson(stream.backup_urls, []) || [])].filter(Boolean);
  if (!urls.length) return { status: 'unknown', ms: null, error: 'Sin URL de origen', mbps: null };
  let last = null;
  for (const url of urls) {
    last = await probeUrl(url, { timeoutMs, vod: stream.type !== 'live', measureMs });
    if (last.ok) return { status: 'online', ms: last.ms, error: null, mbps: last.mbps, pistas: last.pistas ?? null };
  }
  return { status: 'offline', ms: last.ms, error: last.error, mbps: null, pistas: null };
}

/** Ejecuta la revisión. Sin `ids`, revisa primero los que llevan más tiempo sin comprobarse. */
export async function runHealthCheck({ ids = null, types = ['live', 'movie'], limit = null } = {}) {
  if (state.running) return healthState();
  const settings = await getSettings();
  const q = db('streams').whereIn('type', types).where('enabled', true)
    .select('id', 'type', 'source_url', 'backup_urls', 'health_status', 'health_fail_count');
  if (ids) q.whereIn('id', idList(ids));
  else {
    // Los canales importados de Astra con monitoreo activo ya reciben su estado (onair) desde Astra.
    q.whereNotIn('id', db('astra_channels').join('astra_sources', 'astra_sources.id', 'astra_channels.source_id')
      .where('astra_sources.status_poll', true).whereNotNull('astra_channels.stream_id').select('astra_channels.stream_id'));
    q.orderByRaw('health_checked_at IS NOT NULL').orderBy('health_checked_at', 'asc')
      .limit(limit ?? Math.max(1, Number(settings.stream_check_batch) || 500));
  }
  const streams = await q;

  state.running = true;
  state.started_at = now();
  state.finished_at = null;
  state.progress = { total: streams.length, done: 0, online: 0, offline: 0 };
  const timeoutMs = Math.max(2, Number(settings.stream_check_timeout_seconds) || 8) * 1000;
  const concurrency = Math.max(1, Math.min(50, Number(settings.stream_check_concurrency) || 10));
  // Segundos que se queda escuchando cada canal para medir su calidad (0 = no medir).
  const measureMs = Math.max(0, Math.min(15, Number(settings.stream_check_measure_seconds ?? 4))) * 1000;
  const results = [];

  try {
    let index = 0;
    const worker = async () => {
      while (index < streams.length) {
        const stream = streams[index++];
        const r = await checkStream(stream, timeoutMs, measureMs);
        const t = now();
        await db('streams').where({ id: stream.id }).update({
          health_status: r.status,
          health_checked_at: t,
          health_ms: r.ms,
          ...(r.mbps !== undefined ? { health_mbps: r.mbps } : {}),
          // Lo que trae el canal: solo se pisa lo guardado cuando esta revisión pudo mirarlo.
          ...(r.pistas ? {
            health_video: r.pistas.video,
            health_audio: r.pistas.audio,
            health_track_warning: r.pistas.aviso,
          } : {}),
          health_error: r.error ? r.error.slice(0, 255) : null,
          health_fail_count: r.status === 'offline' ? Number(stream.health_fail_count || 0) + 1 : 0,
          ...(r.status === 'offline' && stream.health_status !== 'offline' ? { health_down_since: t } : {}),
          ...(r.status !== 'offline' ? { health_down_since: null } : {}),
        });
        results.push({ id: stream.id, ...r });
        state.progress.done++;
        if (r.status === 'online') state.progress.online++;
        if (r.status === 'offline') state.progress.offline++;
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, streams.length || 1) }, worker));
  } finally {
    state.running = false;
    state.finished_at = now();
    state.last_result = { ...state.progress, started_at: state.started_at, finished_at: state.finished_at };
  }
  return { ...healthState(), results };
}

export async function healthSummary() {
  const rows = await db('streams').whereIn('type', ['live', 'movie']).where('enabled', true)
    .groupBy('type', 'health_status').select('type', 'health_status').count({ c: '*' });
  const summary = {
    live: { online: 0, offline: 0, unknown: 0, total: 0, low: 0 },
    movie: { online: 0, offline: 0, unknown: 0, total: 0, low: 0 },
  };
  for (const r of rows) {
    const bucket = summary[r.type];
    const key = ['online', 'offline'].includes(r.health_status) ? r.health_status : 'unknown';
    bucket[key] += Number(r.c);
    bucket.total += Number(r.c);
  }
  // Canales que responden pero entregan menos de lo que necesita el reproductor: se ven a tirones.
  const settings = await getSettings().catch(() => ({}));
  const minimo = Number(settings.stream_low_mbps ?? 1);
  if (minimo > 0) {
    const bajos = await db('streams').whereIn('type', ['live', 'movie']).where('enabled', true)
      .where('health_status', 'online').whereNotNull('health_mbps').where('health_mbps', '<', minimo)
      .groupBy('type').select('type').count({ c: '*' });
    for (const r of bajos) if (summary[r.type]) summary[r.type].low = Number(r.c);
  }
  return summary;
}

/** Programa la revisión automática según los ajustes. */
export function startHealthMonitor() {
  let lastRun = 0;
  const tick = async () => {
    const settings = await getSettings().catch(() => null);
    if (!settings?.stream_check_enabled || state.running) return;
    const every = Math.max(5, Number(settings.stream_check_interval_minutes) || 30) * 60;
    if (now() - lastRun < every) return;
    lastRun = now();
    await runHealthCheck().catch((err) => console.error('Revisión de canales fallida:', err.message));
  };
  const timer = setInterval(tick, 60_000);
  timer.unref();
  setTimeout(tick, 20_000).unref();
  return () => clearInterval(timer);
}
