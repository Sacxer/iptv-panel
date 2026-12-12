// panel_api.php: la petición «de una sola vez» de XtreamUI, la que usan varias apps viejas.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startTestServer } from './helpers.js';

let ctx;
let canal;
let cliente;
before(async () => {
  ctx = await startTestServer();
  const { api } = ctx;
  canal = (await api('POST', '/api/admin/streams', { type: 'live', name: 'zz-panelapi', source_url: 'http://origen.test/c.ts' })).data;
  const paquete = (await api('POST', '/api/admin/packages', { name: 'zz-paq-panelapi', stream_ids: [canal.id] })).data;
  cliente = (await api('POST', '/api/admin/users', {
    username: 'zz-panelapi', password: 'clave123', max_connections: 1, package_ids: [paquete.id],
  })).data;
});
after(async () => ctx.stop());

const pedir = async (usuario, clave) => (await ctx.api(
  'GET', `/panel_api.php?username=${usuario}&password=${clave}`, undefined, { auth: false },
)).data;

describe('panel_api.php', () => {
  test('con la clave mala contesta igual que XtreamUI', async () => {
    assert.deepEqual(await pedir('zz-panelapi', 'mala'), { user_info: { auth: 0 } });
  });

  test('trae cuenta, servidor, categorías y canales en una sola respuesta', async () => {
    const r = await pedir(cliente.username, cliente.password);
    assert.equal(r.user_info.auth, 1);
    assert.equal(r.user_info.username, cliente.username);
    assert.ok(r.server_info.port, 'debe decir el puerto del portal');
    assert.ok(Array.isArray(r.categories.live));
    assert.ok(Array.isArray(r.categories.movie));
    assert.ok(Array.isArray(r.categories.series));
    const mio = r.available_channels[String(canal.id)];
    assert.ok(mio, 'el canal del paquete debe venir en available_channels');
    assert.equal(mio.name, 'zz-panelapi');
    assert.equal(mio.stream_type, 'live');
    assert.equal(mio.stream_id, canal.id);
  });

  test('solo entrega los canales de sus paquetes', async () => {
    const ajeno = (await ctx.api('POST', '/api/admin/streams', { type: 'live', name: 'zz-ajeno', source_url: 'http://origen.test/x.ts' })).data;
    const r = await pedir(cliente.username, cliente.password);
    assert.equal(r.available_channels[String(ajeno.id)], undefined);
  });

  test('al cliente cortado le llega la cuenta pero sin canales', async () => {
    await ctx.api('PUT', `/api/admin/users/${cliente.id}`, { enabled: false });
    const r = await pedir(cliente.username, cliente.password);
    assert.equal(r.user_info.auth, 1);
    assert.deepEqual(r.available_channels, {});
    assert.deepEqual(r.categories.live, []);
    await ctx.api('PUT', `/api/admin/users/${cliente.id}`, { enabled: true });
  });
});
