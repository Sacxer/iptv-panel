// Recodificar a H.264: la receta de ffmpeg y el tope de canales a la vez.
import test from 'node:test';
import assert from 'node:assert/strict';
import { argumentosFfmpeg, recodificando, stopRelays } from '../src/services/relay.js';

const opciones = {
  ffmpeg: 'ffmpeg', chip: 'auto', dispositivo: '/dev/dri/renderD128',
  videoKbps: 2000, audioKbps: 128, calidad: 24,
};

test.after(() => stopRelays());

test('con el chip de video usa VAAPI y entrega MPEG-TS con H.264', () => {
  const a = argumentosFfmpeg('http://origen/canal', opciones);
  const texto = a.join(' ');
  assert.ok(texto.includes('-vaapi_device /dev/dri/renderD128'), 'debe pedir el chip de video');
  assert.ok(texto.includes('-vf format=nv12,hwupload'), 'el cuadro se sube al chip para encodear');
  assert.ok(texto.includes('-c:v h264_vaapi'), 'debe salir en H.264');
  assert.ok(texto.includes('-f mpegts'), 'debe salir como flujo continuo');
  assert.equal(a[a.length - 1], 'pipe:1', 'ffmpeg escribe en la salida, no en un archivo');
});

test('al chip de Intel se le pide calidad fija, que es el unico modo que admite', () => {
  // Con «-b:v» el driver contesta «no admite ese modo» y ffmpeg ni arranca.
  const a = argumentosFfmpeg('http://origen/canal', opciones).join(' ');
  assert.ok(a.includes('-rc_mode CQP'), 'debe ir en modo de calidad fija');
  assert.ok(a.includes('-qp 24'));
  assert.ok(!a.includes('-b:v'), 'no debe pedirle velocidad fija al chip');
  assert.ok(!a.includes('scale_vaapi'), 'ese filtro falla si el chip no decodifica MPEG-2');
});

test('sin chip de video lo hace el procesador, en modo rápido', () => {
  const a = argumentosFfmpeg('http://origen/canal', { ...opciones, chip: 'cpu' }).join(' ');
  assert.ok(a.includes('-c:v libx264'));
  assert.ok(a.includes('-preset veryfast'), 'no puede ir lento: es en vivo');
  assert.ok(!a.includes('vaapi'), 'no debe pedir el chip si no lo hay');
});

test('el audio siempre sale en AAC, que lo entienden todas las apps', () => {
  for (const chip of ['auto', 'cpu']) {
    const a = argumentosFfmpeg('http://x', { ...opciones, chip }).join(' ');
    assert.ok(a.includes('-c:a aac'), `falta AAC con ${chip}`);
    assert.ok(a.includes('-b:a 128k'));
  }
});

test('en el procesador la velocidad se respeta y el tope se calcula encima', () => {
  const a = argumentosFfmpeg('http://x', { ...opciones, chip: 'cpu', videoKbps: 1500 }).join(' ');
  assert.ok(a.includes('-b:v 1500k'));
  assert.ok(a.includes('-maxrate 1950k'));
});

test('la dirección del canal entra tal cual, sin partirla', () => {
  const url = 'http://192.168.60.100:8000/play/a025/index.m3u8';
  const a = argumentosFfmpeg(url, opciones);
  assert.equal(a[a.indexOf('-i') + 1], url);
});

test('al empezar no hay ningún canal recodificándose', () => {
  assert.equal(recodificando(), 0);
});

test('si ffmpeg no está, el canal se entrega como antes en vez de quedar en negro', async () => {
  const urls = ['http://origen.test/canal.ts'];
  const res = {
    statusCode: 0, cabeceras: {}, terminado: false,
    setHeader(k, v) { this.cabeceras[k] = v; },
    end() { this.terminado = true; },
    flushHeaders() {},
    write() {},
    on() {},
  };
  const { serveFromRelay } = await import('../src/services/relay.js');
  await serveFromRelay({}, res, {
    streamId: 9901, urls, recodificar: true,
    settings: { recode_ffmpeg: 'ffmpeg-que-no-existe-aqui', recode_max_channels: 8 },
  });
  assert.equal(res.statusCode, 302, 'debe redirigir al origen');
  assert.equal(res.cabeceras.Location, urls[0]);
  assert.ok(res.terminado);
});

test('pasado el tope de canales a la vez, no se recodifica más', async () => {
  const { serveFromRelay } = await import('../src/services/relay.js');
  const res = {
    statusCode: 0, cabeceras: {},
    setHeader(k, v) { this.cabeceras[k] = v; }, end() {}, flushHeaders() {}, write() {}, on() {},
  };
  await serveFromRelay({}, res, {
    streamId: 9902, urls: ['http://origen.test/otro.ts'], recodificar: true,
    settings: { recode_ffmpeg: 'ffmpeg-que-no-existe-aqui', recode_max_channels: 0 },
  });
  assert.equal(res.statusCode, 302, 'con el tope lleno se entrega directo');
});

test('si el canal ya viene en H.264 solo se reempaqueta, sin tocar el video', () => {
  const a = argumentosFfmpeg('http://astra/play/a025/index.m3u8', { ...opciones, copiarVideo: true });
  const texto = a.join(' ');
  assert.ok(texto.includes('-c copy'), 'no debe recodificar lo que ya está bien');
  assert.ok(!texto.includes('libx264') && !texto.includes('h264_vaapi'), 'no debe gastar chip ni procesador');
  assert.ok(texto.includes('-f mpegts'), 'pero sí debe salir como flujo continuo');
});
