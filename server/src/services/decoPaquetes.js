// Paquetes del técnico (.bat) para dejar listo un TV box en la casa del cliente. Se guardan una vez en el
// portal, uno por modelo, y al descargarlos se les mete el agente.conf de este portal: el técnico solo
// descomprime y ejecuta. El zip se guarda sin la clave; la clave se agrega al vuelo en cada descarga.
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { config } from '../config.js';
import { logAction } from '../lib/log.js';
import { HttpError } from '../lib/util.js';
import { MODELOS } from './decoPtovision.js';
import { getSetup } from './decos.js';

const dir = () => path.join(config.decoFilesDir, 'paquetes');
const archivo = (kind) => path.join(dir(), `${kind}.zip`);
const modelo = (kind) => {
  const m = MODELOS.find((x) => x.id === kind);
  if (!m) throw new HttpError(404, 'No hay paquete para ese modelo');
  return m;
};

const TABLA = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = TABLA[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Índice de un zip: dónde empieza, cuántos archivos tiene y sus nombres. */
export function leerIndice(file) {
  const mal = () => new HttpError(400, 'El archivo no es un .zip válido');
  const { size } = fs.statSync(file);
  const fd = fs.openSync(file, 'r');
  try {
    const cola = Buffer.alloc(Math.min(size, 65_557));
    fs.readSync(fd, cola, 0, cola.length, size - cola.length);
    const i = cola.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
    if (i < 0 || i + 22 > cola.length) throw mal();
    const total = cola.readUInt16LE(i + 10);
    const bytes = cola.readUInt32LE(i + 12);
    const inicio = cola.readUInt32LE(i + 16);
    if (total === 0xffff || inicio + bytes > size) throw mal();
    const indice = Buffer.alloc(bytes);
    fs.readSync(fd, indice, 0, bytes, inicio);
    const nombres = [];
    for (let p = 0, n = 0; n < total; n += 1) {
      if (p + 46 > bytes || indice.readUInt32LE(p) !== 0x02014b50) throw mal();
      const largo = indice.readUInt16LE(p + 28);
      nombres.push(indice.toString('utf8', p + 46, p + 46 + largo));
      p += 46 + largo + indice.readUInt16LE(p + 30) + indice.readUInt16LE(p + 32);
    }
    return { total, inicio, indice, nombres };
  } finally {
    fs.closeSync(fd);
  }
}

/** Lo que va después de los archivos originales: el archivo nuevo, el índice de siempre más él, y el cierre. */
export function colaConArchivo({ total, inicio, indice }, nombre, contenido, fecha = new Date()) {
  const name = Buffer.from(nombre, 'utf8');
  const crc = crc32(contenido);
  const hora = (fecha.getHours() << 11) | (fecha.getMinutes() << 5) | (fecha.getSeconds() >> 1);
  const dia = ((fecha.getFullYear() - 1980) << 9) | ((fecha.getMonth() + 1) << 5) | fecha.getDate();
  const comun = Buffer.alloc(26);
  comun.writeUInt16LE(20, 0);
  comun.writeUInt16LE(0x0800, 2); // nombre en UTF-8
  comun.writeUInt16LE(hora, 6);
  comun.writeUInt16LE(dia, 8);
  comun.writeUInt32LE(crc, 10);
  comun.writeUInt32LE(contenido.length, 14);
  comun.writeUInt32LE(contenido.length, 18);
  comun.writeUInt16LE(name.length, 22);
  const local = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), comun, name, contenido]);
  const resto = Buffer.alloc(14);
  resto.writeUInt32LE(inicio, 10); // dónde quedó el archivo nuevo
  const entrada = Buffer.concat([Buffer.from('PK\x01\x02', 'latin1'), Buffer.from([20, 0]), comun, resto, name]);
  const cierre = Buffer.alloc(22);
  cierre.write('PK\x05\x06', 0, 'latin1');
  cierre.writeUInt16LE(total + 1, 8);
  cierre.writeUInt16LE(total + 1, 10);
  cierre.writeUInt32LE(indice.length + entrada.length, 12);
  cierre.writeUInt32LE(inicio + local.length, 16);
  return Buffer.concat([local, indice, entrada, cierre]);
}

/** Carpeta del paquete dentro del zip (la que tiene deco/agente/ con el instalador del agente). */
function carpetaAgente(nombres) {
  const n = nombres.find((x) => /(^|\/)deco\/agente\/instalar-agente\.sh$/.test(x));
  return n ? n.slice(0, -'instalar-agente.sh'.length) : null;
}

export async function listPackages() {
  return MODELOS.map((m) => {
    const st = fs.statSync(archivo(m.id), { throwIfNoEntry: false });
    return { id: m.id, label: m.label, size: st?.size ?? null, updated_at: st ? Math.floor(st.mtimeMs / 1000) : null };
  });
}

export async function savePackage(kind, tmp, admin) {
  const m = modelo(kind);
  const { nombres } = leerIndice(tmp);
  if (!carpetaAgente(nombres) || !nombres.some((n) => /\.bat$/i.test(n))) {
    throw new HttpError(400, 'Ese .zip no es un paquete de instalación de TV box (le faltan el .bat o deco/agente)');
  }
  if (nombres.some((n) => /(^|\/)agente\.conf$/.test(n))) {
    throw new HttpError(400, 'El paquete ya trae un agente.conf: súbelo sin él, el portal lo agrega en cada descarga');
  }
  fs.mkdirSync(dir(), { recursive: true });
  fs.copyFileSync(tmp, archivo(kind));
  await logAction(admin, 'deco.package', 'deco', null, { modelo: m.label });
  return listPackages();
}

/** Envía el paquete con el agente.conf de este portal adentro. */
export async function sendPackage(kind, res) {
  const m = modelo(kind);
  const file = archivo(kind);
  if (!fs.existsSync(file)) throw new HttpError(404, `Todavía no se ha subido el paquete de ${m.label}`);
  const setup = await getSetup();
  if (!setup.agent_url) throw new HttpError(400, 'Primero guarda la dirección del portal para los TV box');
  const indice = leerIndice(file);
  const cola = colaConArchivo(indice, `${carpetaAgente(indice.nombres)}agente.conf`, Buffer.from(setup.conf, 'utf8'));
  res.attachment(`PTOVISION ${m.label}.zip`);
  res.set({ 'Content-Type': 'application/zip', 'Content-Length': String(indice.inicio + cola.length), 'Cache-Control': 'no-store' });
  await pipeline(fs.createReadStream(file, { end: indice.inicio - 1 }), res, { end: false });
  res.end(cola);
}
