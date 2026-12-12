// La revisión de canales mide la calidad real del origen, no solo que responda.
// Se levanta un servidor de mentira con tres canales: uno bueno, uno flojo y uno HLS.
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, test } from 'node:test';
import { probeUrl } from '../src/services/streamHealth.js';

let servidor;
let base;

/** Envía `mbps` megabits por segundo en trozos, como haría un canal en vivo. */
function emitir(res, mbps, ms) {
  res.writeHead(200, { 'Content-Type': 'video/mp2t' });
  const porTrozo = Math.max(1, Math.round((mbps * 1e6) / 8 / 10)); // 10 envíos por segundo
  const trozo = Buffer.alloc(porTrozo, 0x47);
  const reloj = setInterval(() => res.write(trozo), 100);
  setTimeout(() => { clearInterval(reloj); res.end(); }, ms);
  res.on('close', () => clearInterval(reloj));
}

before(async () => {
  servidor = http.createServer((req, res) => {
    if (req.url === '/bueno.ts') return emitir(res, 4, 6000);
    if (req.url === '/flojo.ts') return emitir(res, 0.3, 6000);
    if (req.url === '/maestra.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      return res.end(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000\nvariante.m3u8\n`);
    }
    if (req.url === '/variante.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      return res.end(`#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,\ntrozo.ts\n`);
    }
    if (req.url === '/trozo.ts') { // 2 segundos de video a 2 Mbps = 500 KB
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      return res.end(Buffer.alloc(500 * 1000, 0x47));
    }
    if (req.url === '/pagina') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<html>no soy video</html>'); }
    if (req.url === '/vacio.ts') { res.writeHead(200, { 'Content-Type': 'video/mp2t' }); return res.end(); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${servidor.address().port}`;
});

after(() => servidor?.close());

describe('calidad de los canales', () => {
  test('un canal con buena calidad se mide cerca de su velocidad real', async () => {
    const r = await probeUrl(`${base}/bueno.ts`, { timeoutMs: 8000, measureMs: 3000 });
    assert.equal(r.ok, true);
    assert.ok(r.mbps > 2.5 && r.mbps < 6, `esperaba unos 4 Mbps, dio ${r.mbps}`);
  });

  test('un canal que responde pero entrega poco se delata', async () => {
    const r = await probeUrl(`${base}/flojo.ts`, { timeoutMs: 8000, measureMs: 3000 });
    assert.equal(r.ok, true, 'responde, así que no está caído');
    assert.ok(r.mbps < 1, `esperaba menos de 1 Mbps, dio ${r.mbps}`);
  });

  test('sin medición se comporta como antes (solo mira que responda)', async () => {
    const r = await probeUrl(`${base}/bueno.ts`, { timeoutMs: 8000 });
    assert.equal(r.ok, true);
    assert.equal(r.mbps, null);
  });

  test('en HLS sigue la lista maestra y mide con los trozos', async () => {
    const r = await probeUrl(`${base}/maestra.m3u8`, { timeoutMs: 8000, measureMs: 3000 });
    assert.equal(r.ok, true);
    assert.ok(r.mbps > 1.5 && r.mbps < 2.5, `esperaba unos 2 Mbps, dio ${r.mbps}`);
  });

  test('sigue detectando los caídos', async () => {
    const pagina = await probeUrl(`${base}/pagina`, { timeoutMs: 5000, measureMs: 2000 });
    assert.equal(pagina.ok, false);
    assert.match(pagina.error, /página web/);
    const vacio = await probeUrl(`${base}/vacio.ts`, { timeoutMs: 5000, measureMs: 2000 });
    assert.equal(vacio.ok, false);
    assert.equal(vacio.error, 'Respuesta vacía');
    const falta = await probeUrl(`${base}/no-existe.ts`, { timeoutMs: 5000, measureMs: 2000 });
    assert.equal(falta.ok, false);
    assert.equal(falta.error, 'HTTP 404');
  });

  test('las películas no se miden: se sigue pidiendo solo el principio', async () => {
    const r = await probeUrl(`${base}/bueno.ts`, { timeoutMs: 8000, measureMs: 3000, vod: true });
    assert.equal(r.ok, true);
    assert.equal(r.mbps, null);
  });
});
