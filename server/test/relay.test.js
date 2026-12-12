// El relé compartido: una sola copia del canal desde el origen, repartida a todos.
// Ejecutar: node --test test/relay.test.js
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, test } from 'node:test';

const { serveFromRelay, relayStats, stopRelays } = await import('../src/services/relay.js');

/** Origen falso: manda paquetes de video sin parar y cuenta cuántas veces lo conectan. */
function crearOrigen() {
  let conexiones = 0;
  const abiertas = new Set();
  const servidor = http.createServer((req, res) => {
    conexiones++;
    res.writeHead(200, { 'Content-Type': 'video/mp2t' });
    abiertas.add(res);
    let n = 0;
    const t = setInterval(() => {
      const paquete = Buffer.alloc(188 * 7, 0);
      for (let i = 0; i < 7; i++) {
        paquete[i * 188] = 0x47;
        paquete[i * 188 + 3] = n % 16;
      }
      n++;
      if (!res.writableEnded) res.write(paquete);
    }, 10);
    res.on('close', () => { clearInterval(t); abiertas.delete(res); });
  });
  return {
    servidor,
    get conexiones() { return conexiones; },
    cerrarTodas() { for (const r of abiertas) r.destroy(); },
  };
}

let origen;
let urlOrigen;
let portal;
let urlPortal;

before(async () => {
  origen = crearOrigen();
  origen.servidor.listen(0);
  await new Promise((r) => origen.servidor.once('listening', r));
  urlOrigen = `http://127.0.0.1:${origen.servidor.address().port}/canal.ts`;

  portal = http.createServer((req, res) => {
    serveFromRelay(req, res, {
      streamId: 7,
      urls: [urlOrigen],
      settings: { relay_buffer_mb: 1, relay_max_backlog_mb: 1, relay_linger_seconds: 1 },
    });
  });
  portal.listen(0);
  await new Promise((r) => portal.once('listening', r));
  urlPortal = `http://127.0.0.1:${portal.address().port}/ver.ts`;
});

after(async () => {
  stopRelays();
  origen.cerrarTodas();
  portal.closeAllConnections();
  portal.close();
  origen.servidor.closeAllConnections();
  origen.servidor.close();
});

/** Abre un cliente y devuelve cuántos bytes recibe, con la forma de cerrarlo. */
function verCanal() {
  return new Promise((resolve, reject) => {
    const req = http.get(urlPortal, (res) => {
      const estado = { status: res.statusCode, tipo: res.headers['content-type'], bytes: 0, trozos: 0, primero: null };
      res.on('data', (t) => {
        estado.bytes += t.length;
        estado.trozos++;
        if (!estado.primero) estado.primero = t;
      });
      resolve({ estado, cerrar: () => req.destroy() });
    });
    req.on('error', reject);
  });
}

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

describe('relé compartido', () => {
  test('tres clientes, una sola conexión con el origen', async () => {
    const antes = origen.conexiones;
    const a = await verCanal();
    await esperar(300);
    const b = await verCanal();
    const c = await verCanal();
    await esperar(500);

    assert.equal(origen.conexiones - antes, 1, 'el origen debería recibir una sola conexión');
    for (const [nombre, cli] of [['primero', a], ['segundo', b], ['tercero', c]]) {
      assert.equal(cli.estado.status, 200, `el ${nombre} no recibió 200`);
      assert.ok(cli.estado.bytes > 0, `el ${nombre} no recibió video`);
    }
    // Quien llega después arranca con lo guardado, sin esperar al siguiente paquete.
    assert.ok(b.estado.bytes > 0 && b.estado.primero[0] === 0x47, 'el segundo no arrancó en un paquete entero');

    a.cerrar(); b.cerrar(); c.cerrar();
    await esperar(100);
  });

  test('el panel ve cuánta gente mira y cuánto entra', async () => {
    const a = await verCanal();
    const b = await verCanal();
    await esperar(400);
    const info = relayStats().find((r) => r.stream_id === 7);
    assert.ok(info, 'el relé debería aparecer en el resumen');
    assert.equal(info.viewers, 2);
    assert.ok(info.in_mbps > 0, 'debería contar lo que entra');
    a.cerrar(); b.cerrar();
    await esperar(100);
  });

  test('sin nadie viendo, el canal se apaga y suelta el origen', async () => {
    const a = await verCanal();
    await esperar(300);
    a.cerrar();
    await esperar(1600); // la espera de apagado es de 1 s en esta prueba
    assert.equal(relayStats().length, 0, 'el relé debería haberse apagado solo');
  });

  test('un origen que manda lista HLS no se reparte: se redirige como siempre', async () => {
    // Varios proveedores de fuera responden con una lista .m3u8 aunque la dirección no lo diga.
    // Repartir ese texto como si fuera video dejaba la pantalla en negro.
    const hls = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:3,\ntrozo1.ts\n');
    });
    hls.listen(0);
    await new Promise((r) => hls.once('listening', r));
    const urlHls = `http://127.0.0.1:${hls.address().port}/canal`;

    const portalHls = http.createServer((req, res) => {
      serveFromRelay(req, res, {
        streamId: 99,
        urls: [urlHls],
        settings: { relay_buffer_mb: 1, relay_max_backlog_mb: 1, relay_linger_seconds: 1 },
      });
    });
    portalHls.listen(0);
    await new Promise((r) => portalHls.once('listening', r));

    const respuesta = await new Promise((resolve, reject) => {
      const req = http.get(`http://127.0.0.1:${portalHls.address().port}/ver.ts`, (res) => {
        res.resume();
        resolve({ status: res.statusCode, location: res.headers.location });
      });
      req.on('error', reject);
    });
    assert.equal(respuesta.status, 302, 'debe redirigir, no repartir la lista');
    assert.equal(respuesta.location, urlHls);
    assert.ok(!relayStats().some((r) => r.stream_id === 99), 'no debe quedar un relé encendido para ese canal');

    portalHls.closeAllConnections();
    portalHls.close();
    hls.closeAllConnections();
    hls.close();
  });

  test('si se cae el origen, se reconecta solo', async () => {
    const a = await verCanal();
    await esperar(300);
    const bytesAntes = a.estado.bytes;
    origen.cerrarTodas();
    await esperar(1500);
    assert.ok(a.estado.bytes > bytesAntes, 'el cliente debería seguir recibiendo tras la caída');
    a.cerrar();
    await esperar(100);
  });
});
