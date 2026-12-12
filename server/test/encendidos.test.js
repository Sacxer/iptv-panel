// Canales siempre encendidos: el portal mantiene la copia prendida sin espectadores, suelta los
// que ya no tocan y respeta el horario del operador.
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, test } from 'node:test';

const { encender, soltar, relayStats, stopRelays } = await import('../src/services/relay.js');
const { enHorario } = await import('../src/services/encendidos.js');

/** Origen falso de video continuo, que cuenta las conexiones. */
function crearOrigen(tipo = 'video/mp2t', cuerpoRaro = null) {
  let conexiones = 0;
  const abiertas = new Set();
  const servidor = http.createServer((req, res) => {
    conexiones++;
    res.writeHead(200, { 'Content-Type': tipo });
    if (cuerpoRaro) { res.end(cuerpoRaro); return; }
    abiertas.add(res);
    const t = setInterval(() => {
      const p = Buffer.alloc(188 * 7, 0);
      for (let i = 0; i < 7; i++) p[i * 188] = 0x47;
      if (!res.writableEnded) res.write(p);
    }, 10);
    res.on('close', () => { clearInterval(t); abiertas.delete(res); });
  });
  return { servidor, get conexiones() { return conexiones; }, cerrarTodas() { for (const r of abiertas) r.destroy(); } };
}

let origen;
let url;
before(async () => {
  origen = crearOrigen();
  await new Promise((r) => origen.servidor.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${origen.servidor.address().port}/canal.ts`;
});
after(async () => {
  stopRelays();
  origen.cerrarTodas();
  await new Promise((r) => origen.servidor.close(r));
});

const ajustes = { relay_buffer_mb: 1, relay_max_backlog_mb: 4, relay_linger_seconds: 0 };

describe('canales siempre encendidos', () => {
  test('se queda prendido sin que nadie lo vea, con una sola conexión al origen', async () => {
    const r = await encender(901, [url], ajustes);
    assert.equal(r.ok, true);
    const antes = origen.conexiones;
    await new Promise((res) => setTimeout(res, 300));
    const vivo = relayStats().find((x) => x.stream_id === 901);
    assert.ok(vivo, 'debe seguir encendido sin espectadores');
    assert.equal(vivo.always_on, true);
    assert.equal(vivo.viewers, 0);
    assert.equal(origen.conexiones, antes, 'no debe reconectar el origen');
    assert.ok(vivo.in_mbps >= 0);
  });

  test('pedirlo dos veces no abre otra conexión al origen', async () => {
    const antes = origen.conexiones;
    await encender(901, [url], ajustes);
    assert.equal(origen.conexiones, antes);
  });

  test('al soltarlo se apaga, porque nadie lo está viendo', async () => {
    assert.equal(soltar(901), true);
    await new Promise((res) => setTimeout(res, 150));
    assert.equal(relayStats().find((x) => x.stream_id === 901), undefined);
  });

  test('un origen que no manda video continuo no se deja encendido', async () => {
    const hls = crearOrigen('application/vnd.apple.mpegurl', '#EXTM3U\n#EXT-X-VERSION:3\n');
    await new Promise((r) => hls.servidor.listen(0, '127.0.0.1', r));
    const u = `http://127.0.0.1:${hls.servidor.address().port}/lista.m3u8`;
    const r = await encender(902, [u], ajustes);
    assert.equal(r.ok, false);
    assert.equal(r.motivo, 'no_es_video_continuo');
    assert.equal(relayStats().find((x) => x.stream_id === 902), undefined);
    await new Promise((res) => hls.servidor.close(res));
  });

  test('un canal caído no se queda reintentando encendido', async () => {
    // Puerto cerrado: nadie contesta.
    const r = await encender(903, ['http://127.0.0.1:1/caido.ts'], ajustes);
    assert.equal(r.ok, false);
    assert.equal(r.motivo, 'sin_respuesta');
    assert.equal(relayStats().find((x) => x.stream_id === 903), undefined);
  });

  test('el horario del operador decide, no el del servidor', () => {
    assert.equal(enHorario({ warm_from_hour: 0, warm_to_hour: 0 }), true, 'iguales = todo el día');
    const seis = new Date('2026-12-12T23:30:00Z'); // 18:30 en Colombia
    assert.equal(enHorario({ warm_from_hour: 18, warm_to_hour: 0, timezone: 'America/Bogota' }, seis), true);
    const medioDia = new Date('2026-12-12T17:00:00Z'); // 12:00 en Colombia
    assert.equal(enHorario({ warm_from_hour: 18, warm_to_hour: 0, timezone: 'America/Bogota' }, medioDia), false);
    const madrugada = new Date('2026-12-12T04:00:00Z'); // 23:00 del día anterior en Colombia
    assert.equal(enHorario({ warm_from_hour: 18, warm_to_hour: 2, timezone: 'America/Bogota' }, madrugada), true);
  });
});
