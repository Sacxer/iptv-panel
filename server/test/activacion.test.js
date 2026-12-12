// Códigos de activación: seis dígitos y la app queda conectada, sin teclear dirección ni claves.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startTestServer } from './helpers.js';

let ctx;
let cliente;
before(async () => {
  ctx = await startTestServer();
  const canal = (await ctx.api('POST', '/api/admin/streams', {
    type: 'live', name: 'zz-act', source_url: 'http://origen.test/c.ts',
  })).data;
  const paquete = (await ctx.api('POST', '/api/admin/packages', { name: 'zz-paq-act', stream_ids: [canal.id] })).data;
  cliente = (await ctx.api('POST', '/api/admin/users', {
    username: 'zz-activar', password: 'clave123', max_connections: 1, package_ids: [paquete.id],
  })).data;
});
after(async () => ctx.stop());

const crear = async (cuerpo = {}) => (await ctx.api('POST', `/api/admin/users/${cliente.id}/activation-code`, cuerpo)).data;
const canjear = async (code, extra = {}) => ctx.api('POST', '/api/client/activate', { code, ...extra }, { auth: false });

describe('códigos de activación', () => {
  test('son seis dígitos y vencen', async () => {
    const c = await crear({ hours: 48 });
    assert.match(c.code, /^[1-9]\d{5}$/, 'seis dígitos que no empiezan por cero');
    assert.equal(c.hours, 48);
    assert.ok(c.expires_at > Math.floor(Date.now() / 1000));
  });

  test('canjeado devuelve la cuenta y la dirección del portal', async () => {
    const c = await crear();
    const r = await canjear(c.code);
    assert.equal(r.status, 200);
    assert.equal(r.data.user.username, cliente.username);
    assert.equal(r.data.user.password, cliente.password);
    assert.ok(r.data.server, 'la app recibe la identidad del portal');
  });

  test('un código solo sirve una vez', async () => {
    const c = await crear();
    assert.equal((await canjear(c.code)).status, 200);
    const otra = await canjear(c.code);
    assert.equal(otra.status, 409);
  });

  test('crear uno nuevo anula el anterior sin usar', async () => {
    const viejo = await crear();
    const nuevo = await crear();
    assert.notEqual(viejo.code, nuevo.code);
    assert.equal((await canjear(viejo.code)).status, 410, 'el viejo queda anulado');
    assert.equal((await canjear(nuevo.code)).status, 200);
  });

  test('rechaza lo que no es un código de seis dígitos', async () => {
    assert.equal((await canjear('123')).status, 400);
    assert.equal((await canjear('abcdef')).status, 400);
  });

  test('el cliente suspendido no puede activar', async () => {
    const c = await crear();
    await ctx.api('POST', '/api/admin/users/bulk', { action: 'suspend', ids: [cliente.id], reason: 'prueba' });
    assert.equal((await canjear(c.code)).status, 403);
    await ctx.api('POST', '/api/admin/users/bulk', { action: 'reactivate', ids: [cliente.id] });
  });

  test('queda anotado a qué equipo se canjeó', async () => {
    const c = await crear();
    await ctx.api('POST', '/api/client/activate', { code: c.code }, {
      auth: false, headers: { 'X-Device-Mac': 'AA:BB:CC:DD:EE:01' },
    });
    const lista = (await ctx.api('GET', `/api/admin/users/${cliente.id}/activation-codes`)).data;
    const usado = lista.find((x) => x.code === c.code);
    assert.equal(usado.status, 'usado');
    assert.equal(usado.used_mac, 'AA:BB:CC:DD:EE:01');
    assert.ok(usado.used_at);
  });

  test('se puede anular a mano uno sin usar', async () => {
    const c = await crear();
    assert.equal((await ctx.api('DELETE', `/api/admin/users/${cliente.id}/activation-codes/${c.id}`)).status, 200);
    assert.equal((await canjear(c.code)).status, 410);
  });
});
