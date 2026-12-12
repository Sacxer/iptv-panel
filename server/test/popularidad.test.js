// Los canales más vistos: se cuentan las reproducciones y el portal elige cuáles dejar encendidos.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startTestServer } from './helpers.js';

let ctx;
let muyVisto;
let pocoVisto;
let deRedLocal;
let cliente;
before(async () => {
  ctx = await startTestServer();
  const { api } = ctx;
  const nuevo = async (name, delivery) => (await api('POST', '/api/admin/streams', {
    type: 'live', name, source_url: 'http://origen.test/c.ts', delivery_mode: delivery,
  })).data;
  // Para contar vistas se usan canales por redirección: no abren conexión con el origen (que no existe).
  muyVisto = await nuevo('zz-muy-visto', 'direct');
  pocoVisto = await nuevo('zz-poco-visto', 'direct');
  deRedLocal = await nuevo('zz-red-local', 'default');
  const paquete = (await api('POST', '/api/admin/packages', {
    name: 'zz-paq-pop', stream_ids: [muyVisto.id, pocoVisto.id, deRedLocal.id],
  })).data;
  cliente = (await api('POST', '/api/admin/users', {
    username: 'zz-pop', password: 'clave123', max_connections: 10, package_ids: [paquete.id],
  })).data;
});
after(async () => {
  const { stopRelays } = await import('../src/services/relay.js');
  stopRelays();
  await ctx.stop();
});

const ver = async (id) => ctx.api('GET', `/live/${cliente.username}/${cliente.password}/${id}.ts`, undefined, { raw: true, auth: false });

describe('canales más vistos', () => {
  test('cuenta las reproducciones de cada canal', async () => {
    for (let i = 0; i < 5; i++) await ver(muyVisto.id);
    await ver(pocoVisto.id);
    await ver(deRedLocal.id);
    await ver(deRedLocal.id);
    const { volcarVistas } = await import('../src/services/popularidad.js');
    assert.ok(await volcarVistas() >= 8, 'debe guardar lo acumulado');

    const top = (await ctx.api('GET', '/api/admin/system/most-watched?days=7&limit=10')).data;
    assert.equal(top[0].stream_id, muyVisto.id, 'el más visto va primero');
    assert.ok(top[0].views >= 5);
    const local = top.find((t) => t.stream_id === deRedLocal.id);
    assert.ok(local, 'los de red local también se cuentan');
    assert.equal(local.delivery_mode, 'default');
  });

  test('elige para encender solo los de relé, nunca los de red local', async () => {
    await ctx.api('PUT', `/api/admin/streams/${muyVisto.id}`, { delivery_mode: 'relay' });
    const { canalesAEncender } = await import('../src/services/encendidos.js');
    const elegidos = await canalesAEncender({
      warm_enabled: true, warm_top: 5, warm_days: 7, warm_max_channels: 10, warm_from_hour: 0, warm_to_hour: 0,
    });
    const ids = elegidos.map((e) => e.id);
    assert.ok(ids.includes(muyVisto.id), 'el más visto por relé sí');
    assert.ok(!ids.includes(deRedLocal.id), 'el de red local no: va por redirección y el portal ni lo toca');
  });

  test('respeta el tope y los marcados a mano van primero', async () => {
    await ctx.api('PUT', `/api/admin/streams/${pocoVisto.id}`, { delivery_mode: 'relay', always_on: true });
    const { canalesAEncender } = await import('../src/services/encendidos.js');
    const elegidos = await canalesAEncender({
      warm_enabled: true, warm_top: 5, warm_days: 7, warm_max_channels: 1, warm_from_hour: 0, warm_to_hour: 0,
    });
    assert.equal(elegidos.length, 1, 'el tope manda');
    assert.equal(elegidos[0].id, pocoVisto.id, 'el marcado a mano va primero');
    assert.equal(elegidos[0].motivo, 'marcado');
  });

  test('apagado, no enciende nada', async () => {
    const { canalesAEncender } = await import('../src/services/encendidos.js');
    assert.deepEqual(await canalesAEncender({ warm_enabled: false, warm_top: 5 }), []);
  });

  test('el panel muestra los relés encendidos y el ahorro', async () => {
    const r = (await ctx.api('GET', '/api/admin/system/relay')).data;
    assert.ok(Array.isArray(r.relays));
    assert.ok(r.totals && typeof r.totals.saved_mbps === 'number');
    assert.ok(r.warm && Array.isArray(r.warm.encendidos));
  });
});
