// La imagen de PTOVISION por la red: lo mismo que hace el .bat del técnico (logo y video de arranque, fondo del
// menú, menú de inicio, YouTube para TV y la optimización que se repite en cada encendido), pero mandado por el
// agente. Usa los archivos del paquete del técnico de ese modelo, subido en «Paquetes».
//
// El logo de arranque se escribe en una parte delicada del equipo, así que solo se hace en los modelos que
// conocemos y se comprueba dos veces: en el panel, con lo que informa el agente, y en el propio equipo antes de
// bajar nada. El instalador del paquete vuelve a revisarlo y solo cambia el logo si encuentra el de fábrica.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { config } from '../config.js';
import { db, insertId } from '../db/index.js';
import { HttpError, now } from '../lib/util.js';

/** Tipo de archivo en deco_files: no sale en la lista de archivos del panel. */
export const KIND_MARCA = 'marca';

const parseJson = (v) => {
  try { return JSON.parse(v); } catch { return null; }
};

const MODELOS_MARCA = {
  p281: {
    label: 'Sinergy p281',
    panel: (model, hardware) => model === 'Sinergy Digital TV' && (!hardware || hardware === 'amlogic'),
    equipo: '[ "$(getprop ro.product.model)" = "Sinergy Digital TV" ] && [ "$(getprop ro.product.device)" = "p281" ] && [ "$(getprop ro.board.platform)" = "gxl" ]',
  },
  tvn01: {
    label: 'TVN 01',
    panel: (model, hardware) => model === 'TVN 01' && (!hardware || hardware === 'sun8iw7p1'),
    equipo: '[ "$(getprop ro.product.model)" = "TVN 01" ] && [ "$(getprop ro.hardware)" = "sun8iw7p1" ]',
  },
};

export const MODELOS_CON_MARCA = Object.entries(MODELOS_MARCA).map(([id, m]) => ({ id, label: m.label }));

/** Modelo del agente si es uno de los que admiten la imagen de PTOVISION; null si es otro o no se sabe. */
export function modeloDeMarca(agent) {
  const hardware = parseJson(agent?.inventory)?.props?.hardware || '';
  const model = String(agent?.model || '').trim();
  return Object.keys(MODELOS_MARCA).find((id) => MODELOS_MARCA[id].panel(model, hardware)) || null;
}

/** Entradas de la carpeta deco/ del paquete, sin la clave del agente (la del portal la agrega cada descarga). */
export async function entradasDeco(zip) {
  // Import tardío: decoPaquetes depende de decos.js, que depende de este archivo.
  const { leerIndice } = await import('./decoPaquetes.js');
  const { total, indice } = leerIndice(zip);
  const fin = indice.length;
  const out = [];
  for (let p = 0, n = 0; n < total && p + 46 <= fin; n += 1) {
    const metodo = indice.readUInt16LE(p + 10);
    const comprimido = indice.readUInt32LE(p + 20);
    const largoNombre = indice.readUInt16LE(p + 28);
    const local = indice.readUInt32LE(p + 42);
    const nombre = indice.toString('utf8', p + 46, p + 46 + largoNombre);
    p += 46 + largoNombre + indice.readUInt16LE(p + 30) + indice.readUInt16LE(p + 32);
    const m = /(?:^|\/)deco\/(.+)$/.exec(nombre);
    if (!m || nombre.endsWith('/') || /(^|\/)agente\.conf$/.test(m[1]) || m[1].includes('..')) continue;
    out.push({ rel: m[1], metodo, comprimido, local });
  }
  return out;
}

export function leerEntrada(zip, e) {
  const fd = fs.openSync(zip, 'r');
  try {
    const cab = Buffer.alloc(30);
    fs.readSync(fd, cab, 0, 30, e.local);
    if (cab.readUInt32LE(0) !== 0x04034b50) throw new HttpError(400, 'El paquete está dañado: vuelva a subirlo');
    const datos = Buffer.alloc(e.comprimido);
    fs.readSync(fd, datos, 0, e.comprimido, e.local + 30 + cab.readUInt16LE(26) + cab.readUInt16LE(28));
    if (e.metodo === 0) return datos;
    if (e.metodo === 8) return zlib.inflateRawSync(datos);
    throw new HttpError(400, 'El paquete usa una compresión que el panel no conoce: vuelva a crearlo con el compresor de Windows');
  } finally {
    fs.closeSync(fd);
  }
}

const huellas = (buf) => ({
  md5: crypto.createHash('md5').update(buf).digest('hex'),
  sha256: crypto.createHash('sha256').update(buf).digest('hex'),
});

/**
 * Deja los archivos del paquete de ese modelo listos para que los baje el agente: [{ id, md5, rel, size }].
 * Se sacan del .zip una sola vez por versión del paquete.
 */
export async function archivosDeMarca(kind) {
  const m = MODELOS_MARCA[kind];
  if (!m) throw new HttpError(400, 'Ese modelo no admite la imagen de PTOVISION');
  const zip = path.join(config.decoFilesDir, 'paquetes', `${kind}.zip`);
  const st = fs.statSync(zip, { throwIfNoEntry: false });
  if (!st) throw new HttpError(400, `Falta subir el paquete del técnico del ${m.label} en Control remoto → Paquetes`);
  const huella = `${st.size}:${Math.floor(st.mtimeMs)}`;
  const guia = path.join(config.decoFilesDir, 'paquetes', `${kind}.marca.json`);
  const previa = parseJson(fs.existsSync(guia) ? fs.readFileSync(guia, 'utf8') : 'null');
  if (previa?.huella === huella) {
    const filas = await db('deco_files').whereIn('id', previa.files.map((f) => f.id)).select('id');
    const completos = filas.length === previa.files.length
      && previa.files.every((f) => fs.existsSync(path.join(config.decoFilesDir, `${f.id}.bin`)));
    if (completos) return previa.files;
  }

  const entradas = await entradasDeco(zip);
  for (const r of ['pv_instalar.sh', 'md5.txt']) {
    if (!entradas.some((e) => e.rel === r)) throw new HttpError(400, `Al paquete del ${m.label} le falta deco/${r}: vuelva a subirlo`);
  }
  fs.mkdirSync(config.decoFilesDir, { recursive: true });
  const files = [];
  for (const e of entradas) {
    const datos = leerEntrada(zip, e);
    const { md5, sha256 } = huellas(datos);
    let fila = await db('deco_files').where({ sha256, kind: KIND_MARCA }).first();
    if (!fila) {
      const id = await insertId(db, 'deco_files', {
        name: `${kind}/${e.rel}`.slice(0, 255), kind: KIND_MARCA, size: datos.length, md5, sha256, created_by: null, created_at: now(),
      });
      fila = await db('deco_files').where({ id }).first();
    }
    const destino = path.join(config.decoFilesDir, `${fila.id}.bin`);
    if (!fs.existsSync(destino)) fs.writeFileSync(destino, datos);
    files.push({ id: fila.id, md5, rel: e.rel, size: datos.length });
  }
  fs.writeFileSync(guia, JSON.stringify({ huella, files }));
  return files;
}

const comillas = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** Orden para el equipo: revisa el modelo, baja los archivos y corre el instalador del paquete. */
export function marcaScript(kind, files) {
  const m = MODELOS_MARCA[kind];
  const mb = Math.ceil(files.reduce((s, f) => s + f.size, 0) / 1048576);
  return [
    `if ! { ${m.equipo}; }; then`,
    `  echo "Este equipo no es un ${m.label} (modelo: $(getprop ro.product.model), placa: $(getprop ro.product.device) $(getprop ro.hardware)). No se instaló nada."`,
    '  exit 7',
    'fi',
    '[ "$(id -u)" = "0" ] || { echo "El agente no tiene permisos de administrador: no se instaló nada"; exit 7; }',
    'S=/data/local/tmp/pv',
    'rm -rf "$S"; mkdir -p "$S"',
    `echo "Equipo ${m.label} comprobado. Bajando la imagen de PTOVISION (${mb} MB)..."`,
    ...files.map((f) => `sh "$AGENTE" bajar ${f.id} ${f.md5} ${comillas(`/data/local/tmp/pv/${f.rel}`)} >/dev/null || { echo ${comillas(`No se pudo bajar ${f.rel}`)}; rm -rf "$S"; exit 2; }`),
    'R=$(sh "$S/pv_instalar.sh" 2>&1); c=$?',
    // El agente ya está puesto: el aviso del instalador sobre él no aplica aquí.
    'echo "$R" | grep -v "^PV_AVISO_AGENTE"',
    'rm -rf "$S"',
    'if ! echo "$R" | grep -q "^PV_LISTO"; then [ "$c" -ne 0 ] || c=1; exit $c; fi',
    // El instalador solo cambia el primer logo si encuentra el de fábrica que conoce; si no, lo deja.
    'if echo "$R" | grep -q "no se cambia"; then',
    '  echo "Listo: el video de arranque de PTOVISION sale la próxima vez que el equipo encienda. El primer logo se dejó el de fábrica (este equipo trae otro)."',
    'else',
    '  echo "Listo: el logo y el video de PTOVISION salen la próxima vez que el equipo encienda."',
    'fi',
  ].join('\n');
}
