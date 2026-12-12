// Saber si un canal trae imagen y sonido leyendo sus propias tablas (PAT/PMT).
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { analizarTs, resumirTs } from '../src/lib/tsinfo.js';

const PAQUETE = 188;

/** Un paquete MPEG-TS con la carga dada. */
function paquete(pid, carga, { inicio = true } = {}) {
  const p = Buffer.alloc(PAQUETE, 0xff);
  p[0] = 0x47;
  p[1] = (inicio ? 0x40 : 0) | ((pid >> 8) & 0x1f);
  p[2] = pid & 0xff;
  p[3] = 0x10; // solo carga útil
  carga.copy(p, 4, 0, Math.min(carga.length, PAQUETE - 4));
  return p;
}

/** Sección con puntero, cabecera y CRC de relleno. */
function seccion(tablaId, cuerpo) {
  const largo = cuerpo.length + 4 + 5; // cuerpo + CRC + cabecera desde el byte 3
  const sec = Buffer.alloc(3 + largo);
  sec[0] = tablaId;
  sec[1] = 0xb0 | ((largo >> 8) & 0x0f);
  sec[2] = largo & 0xff;
  sec[3] = 0x00; sec[4] = 0x01; // id
  sec[5] = 0xc1; sec[6] = 0x00; sec[7] = 0x00;
  cuerpo.copy(sec, 8);
  return Buffer.concat([Buffer.from([0x00]), sec]); // puntero
}

function patConPmt(pmtPid) {
  const cuerpo = Buffer.alloc(4);
  cuerpo.writeUInt16BE(1, 0); // programa 1
  cuerpo.writeUInt16BE(0xe000 | pmtPid, 2);
  return paquete(0, seccion(0x00, cuerpo));
}

/** PMT con las pistas pedidas: [{ tipo, pid, descriptores }] */
function pmt(pmtPid, pistas) {
  const cabecera = Buffer.alloc(4);
  cabecera.writeUInt16BE(0xe000 | pistas[0].pid, 0); // PCR
  cabecera.writeUInt16BE(0xf000, 2); // sin info de programa
  const partes = pistas.map((e) => {
    const d = e.descriptores ?? Buffer.alloc(0);
    const b = Buffer.alloc(5 + d.length);
    b[0] = e.tipo;
    b.writeUInt16BE(0xe000 | e.pid, 1);
    b.writeUInt16BE(0xf000 | d.length, 3);
    d.copy(b, 5);
    return b;
  });
  return paquete(pmtPid, seccion(0x02, Buffer.concat([cabecera, ...partes])));
}

const datos = (pid, cuantos) => Buffer.concat(
  Array.from({ length: cuantos }, () => paquete(pid, Buffer.alloc(10), { inicio: false })),
);

describe('qué trae un canal', () => {
  test('imagen y sonido: H.264 con AAC', () => {
    const flujo = Buffer.concat([
      patConPmt(0x100),
      pmt(0x100, [{ tipo: 0x1b, pid: 0x101 }, { tipo: 0x0f, pid: 0x102 }]),
      datos(0x101, 20), datos(0x102, 4),
    ]);
    const info = analizarTs(flujo);
    assert.equal(info.esTs, true);
    assert.equal(info.video.nombre, 'H.264');
    assert.equal(info.audio.length, 1);
    assert.deepEqual(resumirTs(info), { video: 'H.264', audio: 'AAC', aviso: null });
  });

  test('canal mudo: trae imagen pero ninguna pista de sonido', () => {
    const flujo = Buffer.concat([
      patConPmt(0x100), pmt(0x100, [{ tipo: 0x02, pid: 0x101 }]), datos(0x101, 20),
    ]);
    const resumen = resumirTs(analizarTs(flujo));
    assert.deepEqual(resumen, { video: 'MPEG-2', audio: null, aviso: 'sin_audio' });
  });

  test('anuncia sonido pero no manda nada por esa pista', () => {
    const flujo = Buffer.concat([
      patConPmt(0x100),
      pmt(0x100, [{ tipo: 0x1b, pid: 0x101 }, { tipo: 0x81, pid: 0x102 }]),
      datos(0x101, 30),
    ]);
    const resumen = resumirTs(analizarTs(flujo));
    assert.equal(resumen.video, 'H.264');
    assert.equal(resumen.audio, null);
    assert.equal(resumen.aviso, 'audio_sin_datos');
  });

  test('sonido AC-3 escondido en una pista privada', () => {
    const desc = Buffer.from([0x6a, 0x01, 0x00]); // descriptor AC-3
    const flujo = Buffer.concat([
      patConPmt(0x100),
      pmt(0x100, [{ tipo: 0x1b, pid: 0x101 }, { tipo: 0x06, pid: 0x102, descriptores: desc }]),
      datos(0x101, 20), datos(0x102, 3),
    ]);
    assert.deepEqual(resumirTs(analizarTs(flujo)), { video: 'H.264', audio: 'AC-3', aviso: null });
  });

  test('lo que no es un canal de TV se reconoce enseguida', () => {
    assert.equal(analizarTs(Buffer.from('#EXTM3U\n#EXT-X-VERSION:3\n')).esTs, false);
    assert.equal(analizarTs(Buffer.from('<html><body>error</body></html>')).esTs, false);
    assert.equal(resumirTs(analizarTs(Buffer.alloc(0))), null);
  });

  test('video sin las tablas a la vista: no se inventa nada', () => {
    const resumen = resumirTs(analizarTs(datos(0x101, 40)));
    assert.deepEqual(resumen, { video: null, audio: null, aviso: 'no_tablas' });
  });
});
