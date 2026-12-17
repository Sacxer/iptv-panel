// Comparar las cuentas del panel con los clientes de WispHub, y los datos de la página del cliente.
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, test } from 'node:test';
import { startTestServer } from './helpers.js';

let ctx;
before(async () => { ctx = await startTestServer(); });
after(async () => { await ctx.stop(); });

describe('de quién es cada cuenta (sin red)', () => {
  const reg = (id, extra = {}) => ({ id: String(id), name: `Cliente ${id}`, document_id: '', ip: '', mapped: 'active', campos: {}, ...extra });
  const cta = (id, username, extra = {}) => ({ id, username, document_id: '', last_seen_at: null, linked_id: null, ...extra, ips: (extra.ips || []).map((x) => (typeof x === 'string' ? { ip: x, at: 1000 } : x)) });
  const grupos = (r) => Object.fromEntries(r.filas.map((f) => [f.user.username, f.group]));

  test('por IP: coincide, repetida, retirado, sin cliente y nunca usada', async () => {
    const { comparar } = await import('../src/services/compararClientes.js');
    const r = comparar({
      registros: [reg(1, { ip: '172.16.1.1' }), reg(2, { ip: '172.16.1.2', mapped: 'disabled' }), reg(3, { ip: '172.16.1.3' })],
      usuarios: [
        cta(1, 'a', { ips: ['172.16.1.1'], last_seen_at: 100 }),
        cta(2, 'b', { ips: ['172.16.1.1'], last_seen_at: 200 }),
        cta(3, 'c', { ips: ['172.16.1.2'], last_seen_at: 100 }),
        cta(4, 'd', { ips: ['172.16.9.9'], last_seen_at: 100 }),
        cta(5, 'e'),
      ],
    });
    assert.deepEqual(grupos(r), { a: 'repeated', b: 'ok', c: 'cancelled', d: 'no_client', e: 'never_used' });
    assert.deepEqual(r.missing.map((m) => m.id), ['3']);
  });

  test('no adivina: señales que no coinciden o una IP de dos clientes quedan para revisar', async () => {
    const { comparar } = await import('../src/services/compararClientes.js');
    const r = comparar({
      registros: [reg(1, { ip: '172.16.1.1', document_id: '1.020.304' }), reg(2, { ip: '172.16.1.2' }), reg(3, { ip: '172.16.1.3' }), reg(4, { ip: '172.16.1.3' })],
      usuarios: [
        cta(1, 'choca', { document_id: '1020304', ips: ['172.16.1.2'], last_seen_at: 1 }),
        cta(2, 'doble', { ips: ['172.16.1.3'], last_seen_at: 1 }),
      ],
    });
    assert.deepEqual(grupos(r), { choca: 'review', doble: 'review' });
  });

  test('usada desde dos casas a la vez no se adivina; si se mudó, vale la de ahora', async () => {
    const { comparar } = await import('../src/services/compararClientes.js');
    const dia = 86400;
    const r = comparar({
      registros: [reg(1, { ip: '172.16.1.1' }), reg(2, { ip: '172.16.1.2' })],
      usuarios: [
        cta(1, 'dos', { ips: [{ ip: '172.16.1.1', at: 100 * dia }, { ip: '172.16.1.2', at: 99 * dia }], last_seen_at: 1 }),
        cta(2, 'mudada', { ips: [{ ip: '172.16.9.9', at: 100 * dia }, { ip: '172.16.1.2', at: 98 * dia }, { ip: '172.16.1.1', at: 50 * dia }], last_seen_at: 1 }),
      ],
    });
    assert.deepEqual(grupos(r), { dos: 'review', mudada: 'ok' });
    assert.equal(r.filas[1].client.id, '2');
  });

  test('la IP de un cliente retirado que ahora es de otro: manda el activo', async () => {
    const { comparar } = await import('../src/services/compararClientes.js');
    const r = comparar({
      registros: [reg(1, { ip: '172.16.1.1', mapped: 'disabled' }), reg(2, { ip: '172.16.1.1' })],
      usuarios: [cta(1, 'a', { ips: ['172.16.1.1'], last_seen_at: 1 })],
    });
    assert.equal(r.filas[0].client.id, '2');
    assert.equal(r.filas[0].group, 'ok');
  });

  test('una persona con dos servicios y una cuenta no sobra, ni su segundo servicio sale «sin cuenta»', async () => {
    const { comparar } = await import('../src/services/compararClientes.js');
    const r = comparar({
      registros: [reg(1, { document_id: '10203040' }), reg(2, { document_id: '10203040' })],
      usuarios: [cta(1, '10203040')],
    });
    assert.equal(r.filas[0].group, 'ok');
    assert.equal(r.missing.length, 0);
  });

  test('encuentra el usuario del panel escrito en un dato de WispHub y no cae con números parecidos', async () => {
    const { comparar } = await import('../src/services/compararClientes.js');
    const registros = [];
    const usuarios = [];
    for (let i = 0; i < 10; i++) {
      // El contrato (en un comentario) es la cuenta; el id tiene la misma numeración, pero corrida.
      registros.push(reg(123500 + i, { ip: `172.16.1.${i}`, campos: { id_servicio: String(123500 + i), comentarios: `tv: ${123501 + i}` } }));
      usuarios.push(cta(i + 1, String(123501 + i), i < 4 ? { ips: [`172.16.1.${i}`], last_seen_at: 1 } : {}));
    }
    const r = comparar({ registros, usuarios });
    assert.equal(r.campo.field, 'comentarios');
    assert.equal(r.campo.agree, 4);
    assert.ok(r.filas.every((f) => f.group === 'ok'));
    assert.equal(r.filas[9].client.id, '123509');
  });
});

describe('comparar contra la plataforma y página del cliente', () => {
  let wisp;
  const clientes = [
    { id_servicio: 1, usuario: 'ana.w', nombre: 'Ana Ruiz', cedula: '1020304050', telefono: '3001112233', estado: 'Activo', ip: '172.16.140.1', direccion: 'Calle 5', plan_internet: { nombre: 'Fibra + TV' }, password_servicio: 'zz-secreto' },
    { id_servicio: 2, usuario: 'beto.w', nombre: 'Beto Díaz', cedula: '555666777', estado: 'Suspendido', ip: '172.16.140.2', plan_internet: null },
  ];
  before(async () => {
    wisp = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ count: clientes.length, next: null, previous: null, results: clientes }));
    }).listen(0);
    await new Promise((r) => wisp.once('listening', r));
  });
  after(() => wisp.close());

  test('sin API Key lo explica; con ella agrupa, no corta a nadie y une lo elegido', async () => {
    const { api, db } = ctx;
    assert.equal((await api('POST', '/api/admin/integrations/billing/compare')).status, 400);
    await api('PUT', '/api/admin/integrations/billing', {
      cut_mode: 'external', config: { base_url: `http://127.0.0.1:${wisp.address().port}/api`, api_key: 'X.1' },
    });
    const mk = async (username) => (await api('POST', '/api/admin/users', { username, password: 'tv12345' })).data;
    const [ana, beto, otra] = [await mk('123001'), await mk('123002'), await mk('123003')];
    const { anotarIp } = await import('../src/services/historialCliente.js');
    await anotarIp(ana.id, '::ffff:172.16.140.1');
    await anotarIp(beto.id, '172.16.140.2');

    const r = (await api('POST', '/api/admin/integrations/billing/compare')).data;
    assert.deepEqual(r.summary, { ok: 2, repeated: 0, cancelled: 0, no_client: 0, never_used: 1, review: 0 });
    const deAna = r.items.find((i) => i.username === '123001');
    assert.equal(deAna.client.name, 'Ana Ruiz');
    assert.equal(deAna.method, 'ip');
    assert.ok(deAna.last_seen_at, 'entrar a la app cuenta como haberla usado');
    assert.doesNotMatch(JSON.stringify(r), /zz-secreto/);
    // Comparar solo mira: ni vínculos ni cortes, aunque el cliente esté suspendido allá.
    assert.equal((await db('external_clients').whereNotNull('user_id')).length, 0);
    assert.equal((await api('GET', `/api/admin/users/${beto.id}`)).data.status, 'active');

    await api('PUT', `/api/admin/users/${ana.id}`, { phone: '310' });
    const u = (await api('POST', '/api/admin/integrations/billing/compare/link', {
      items: [{ user_id: ana.id, external_id: '1' }, { user_id: otra.id, external_id: '1' }, { user_id: otra.id, external_id: 'no-existe' }],
    })).data;
    assert.deepEqual(u, { linked: 1, named: 1, skipped: 1 });
    const perfil = (await api('GET', `/api/admin/users/${ana.id}/profile`)).data;
    assert.equal(perfil.user.full_name, 'Ana Ruiz');
    assert.equal(perfil.user.phone, '310', 'no pisa lo que ya estaba escrito');
    assert.equal(perfil.services[0].address, 'Calle 5');
    assert.equal(perfil.ips[0].ip, '172.16.140.1');
    const logs = (await api('GET', `/api/admin/users/${ana.id}/logs`)).data;
    assert.deepEqual(logs.map((l) => l.action), ['user.update', 'user.create']);
    await api('PUT', '/api/admin/integrations/billing', { cut_mode: 'manual' });
  });

  test('sincronizar: solo une las reconocidas y nunca crea cuentas', async () => {
    const { api, db } = ctx;
    clientes.push({ id_servicio: 3, usuario: 'caro.w', nombre: 'Caro', cedula: '999888777', estado: 'Activo', ip: '172.16.140.3', plan_internet: null });
    const antes = (await db('users')).length;
    const pedir = (dry_run) => api('POST', '/api/admin/integrations/billing/external-clients/bulk-link', { status: 'all', create_missing: true, dry_run });
    const lote = (await pedir(true)).data;
    assert.equal(lote.created, 0);
    assert.deepEqual(lote.items.map((i) => [i.name, i.action, i.method]), [['Beto Díaz', 'link', 'ip']]);
    // La sincronización automática hace lo mismo, y Caro (sin cuenta conocida) queda igual.
    const s = (await api('POST', '/api/admin/integrations/billing/sync')).data.stats;
    assert.equal(s.linked_now, 1);
    assert.equal(s.unlinked_external, 1);
    const beto = await db('users').where({ username: '123002' }).first();
    assert.deepEqual([beto.full_name, beto.external_id, Boolean(beto.suspended)], ['Beto Díaz', '2', false], 'en modo manual no se corta');
    assert.equal((await pedir(false)).data.created, 0);
    assert.equal((await db('users')).length, antes);
  });

  test('lo que ve: cuenta cada vez que abre un canal y desde qué IP', async () => {
    const { api } = ctx;
    const canal = (await api('POST', '/api/admin/streams', { type: 'live', name: 'zz-canal', source_url: 'http://origen.test/c.ts', delivery_mode: 'direct' })).data;
    const paq = (await api('POST', '/api/admin/packages', { name: 'zz-paq', stream_ids: [canal.id] })).data;
    const c = (await api('POST', '/api/admin/users', { username: 'zz-ve', password: 'clave123', package_ids: [paq.id] })).data;
    for (let i = 0; i < 2; i++) await api('GET', `/live/zz-ve/clave123/${canal.id}.ts`, undefined, { raw: true, auth: false });
    await new Promise((r) => setTimeout(r, 200));
    const v = (await api('GET', `/api/admin/users/${c.id}/views?days=7`)).data;
    assert.equal(v.items[0].name, 'zz-canal');
    assert.equal(v.items[0].views, 1, 'recargar el mismo canal no suma');
    assert.ok((await api('GET', `/api/admin/users/${c.id}/profile`)).data.ips.length === 1);
    assert.equal((await api('GET', '/api/admin/users/99999/profile')).status, 404);
  });
});
