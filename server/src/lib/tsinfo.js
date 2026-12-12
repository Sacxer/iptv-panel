// Lee las «etiquetas» que trae un canal de TV (MPEG-TS) para saber qué manda de verdad:
// si hay imagen, con qué compresión, y si hay sonido o viene mudo. No decodifica nada: solo
// mira las tablas que el propio canal publica (PAT y PMT) y cuánto llega por cada pista.

/** Qué es cada tipo de pista, según la norma. */
const TIPOS = {
  0x01: { clase: 'video', nombre: 'MPEG-1' },
  0x02: { clase: 'video', nombre: 'MPEG-2' },
  0x10: { clase: 'video', nombre: 'MPEG-4' },
  0x1b: { clase: 'video', nombre: 'H.264' },
  0x24: { clase: 'video', nombre: 'HEVC' },
  0x33: { clase: 'video', nombre: 'VVC' },
  0x03: { clase: 'audio', nombre: 'MP2' },
  0x04: { clase: 'audio', nombre: 'MP2' },
  0x0f: { clase: 'audio', nombre: 'AAC' },
  0x11: { clase: 'audio', nombre: 'AAC' },
  0x1c: { clase: 'audio', nombre: 'PCM' },
  0x81: { clase: 'audio', nombre: 'AC-3' },
  0x84: { clase: 'audio', nombre: 'E-AC-3' },
  0x87: { clase: 'audio', nombre: 'E-AC-3' },
};

/** Descriptores que delatan un sonido escondido dentro de una pista «privada» (0x06). */
const DESCRIPTORES_AUDIO = {
  0x6a: 'AC-3',
  0x7a: 'E-AC-3',
  0x7b: 'DTS',
  0x81: 'AC-3',
};

const PAQUETE = 188;

/** Recorre los paquetes del flujo, alineándose al primer 0x47 bueno. */
function* paquetes(buf) {
  let inicio = -1;
  const limite = Math.min(buf.length - 2 * PAQUETE, 4 * PAQUETE);
  for (let i = 0; i <= limite; i++) {
    if (buf[i] === 0x47 && buf[i + PAQUETE] === 0x47) { inicio = i; break; }
  }
  if (inicio < 0) return;
  for (let i = inicio; i + PAQUETE <= buf.length; i += PAQUETE) {
    const p = buf.subarray(i, i + PAQUETE);
    if (p[0] !== 0x47) return; // se perdió la alineación: no vale la pena seguir adivinando
    yield p;
  }
}

/** Carga útil de un paquete, ya sin cabecera ni relleno. */
function cuerpo(p) {
  const control = (p[3] >> 4) & 0x03;
  if (control === 0 || control === 2) return null;
  let desde = 4;
  if (control === 3) desde += 1 + p[4];
  return desde < PAQUETE ? p.subarray(desde) : null;
}

const pidDe = (p) => ((p[1] & 0x1f) << 8) | p[2];
const empiezaSeccion = (p) => (p[1] & 0x40) !== 0;

/** Primera sección de una tabla (PAT/PMT), saltando el puntero. */
function seccion(payload) {
  if (!payload || !payload.length) return null;
  const salto = 1 + payload[0];
  return salto < payload.length ? payload.subarray(salto) : null;
}

function leerPat(sec) {
  if (!sec || sec[0] !== 0x00) return [];
  const largo = ((sec[1] & 0x0f) << 8) | sec[2];
  const fin = Math.min(3 + largo - 4, sec.length);
  const pmts = [];
  for (let i = 8; i + 4 <= fin; i += 4) {
    const programa = (sec[i] << 8) | sec[i + 1];
    const pid = ((sec[i + 2] & 0x1f) << 8) | sec[i + 3];
    if (programa !== 0) pmts.push(pid);
  }
  return pmts;
}

function leerPmt(sec) {
  if (!sec || sec[0] !== 0x02) return [];
  const largo = ((sec[1] & 0x0f) << 8) | sec[2];
  const fin = Math.min(3 + largo - 4, sec.length);
  const infoLargo = ((sec[10] & 0x0f) << 8) | sec[11];
  const pistas = [];
  let i = 12 + infoLargo;
  while (i + 5 <= fin) {
    const tipo = sec[i];
    const pid = ((sec[i + 1] & 0x1f) << 8) | sec[i + 2];
    const esLargo = ((sec[i + 3] & 0x0f) << 8) | sec[i + 4];
    let info = TIPOS[tipo] || null;
    let idioma = '';
    const desc = sec.subarray(i + 5, Math.min(i + 5 + esLargo, fin));
    for (let d = 0; d + 2 <= desc.length;) {
      const etiqueta = desc[d];
      const dl = desc[d + 1];
      if (etiqueta === 0x0a && dl >= 3) idioma = String.fromCharCode(desc[d + 2], desc[d + 3], desc[d + 4]).trim();
      if (!info && DESCRIPTORES_AUDIO[etiqueta]) info = { clase: 'audio', nombre: DESCRIPTORES_AUDIO[etiqueta] };
      d += 2 + dl;
    }
    if (info) pistas.push({ pid, clase: info.clase, nombre: info.nombre, idioma });
    i += 5 + esLargo;
  }
  return pistas;
}

/**
 * Qué trae el canal. Devuelve las pistas de imagen y de sonido encontradas, y cuántos bytes llegó
 * de cada una, que es lo que distingue un canal mudo de uno que solo anuncia el sonido.
 */
export function analizarTs(buf) {
  const resultado = { esTs: false, video: null, audio: [], paquetes: 0, sinTablas: false };
  const bytesPorPid = new Map();
  let pmtPids = [];
  let pistas = [];
  for (const p of paquetes(buf)) {
    resultado.esTs = true;
    resultado.paquetes++;
    const pid = pidDe(p);
    bytesPorPid.set(pid, (bytesPorPid.get(pid) || 0) + PAQUETE);
    if (!empiezaSeccion(p)) continue;
    if (pid === 0 && !pmtPids.length) pmtPids = leerPat(seccion(cuerpo(p)));
    else if (pmtPids.includes(pid) && !pistas.length) pistas = leerPmt(seccion(cuerpo(p)));
  }
  if (!resultado.esTs) return resultado;
  if (!pistas.length) {
    resultado.sinTablas = true;
    return resultado;
  }
  const conDatos = (t) => ({ ...t, bytes: bytesPorPid.get(t.pid) || 0, llega: (bytesPorPid.get(t.pid) || 0) > 0 });
  resultado.video = pistas.filter((t) => t.clase === 'video').map(conDatos)[0] || null;
  resultado.audio = pistas.filter((t) => t.clase === 'audio').map(conDatos);
  return resultado;
}

/** Resumen corto para el panel: «H.264 + AAC», «sin sonido», «sin imagen»… */
export function resumirTs(info) {
  if (!info?.esTs) return null;
  if (info.sinTablas) return { video: null, audio: null, aviso: 'no_tablas' };
  const video = info.video && info.video.llega ? info.video.nombre : null;
  const conSonido = info.audio.filter((a) => a.llega);
  const audio = conSonido.length ? [...new Set(conSonido.map((a) => a.nombre))].join(', ') : null;
  let aviso = null;
  if (!video) aviso = 'sin_video';
  else if (!audio) aviso = info.audio.length ? 'audio_sin_datos' : 'sin_audio';
  return { video, audio, aviso };
}
