// El catálogo que piden las apps (canales, categorías y M3U) va comprimido y guardado un rato.
// Ejecutar: node --test test/catalogo-cache.test.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { after, before, describe, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'iptv-cache-'));
process.env.DB_FILE = path.join(tmp, 'test.db');
process.env.ADMIN_PASSWORD = 'admin12345';
process.env.JWT_SECRET = 'test-secret';
process.env.ADMIN_DIST = path.join(tmp, 'no-admin');
process.env.AUTO_PUBLIC_URL = 'false';

const { createApp } = await import('../src/app.js');
const { bootstrap } = await import('../src/bootstrap.js');
const { db } = await import('../src/db/index.js');
const { limpiarCatalogo } = await import('../src/lib/catalogo-cache.js');

let server;
let base;

before(async () => {
  await bootstrap({ quiet: true });
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;

  const ahora = Math.floor(Date.now() / 1000);
  const [catId] = await db('categories')
    .insert({ name: 'Nacionales', type: 'live', sort_order: 1, created_at: ahora });
  for (let i = 1; i <= 60; i++) {
    await db('streams').insert({
      name: `Canal de prueba ${i}`, type: 'live', category_id: catId, enabled: true,
      source_url: `http://origen.local/${i}.ts`, created_at: ahora, updated_at: ahora, sort_order: i,
    });
  }
  await db('users').insert({
    username: 'cliente', password: 'secreta', enabled: true, max_connections: 1,
    created_at: ahora, updated_at: ahora,
  });
  limpiarCatalogo();
});

after(async () => {
  server.closeAllConnections();
  server.close();
  await db.destroy();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const url = (ruta) => `${base}${ruta}`;
const creds = 'username=cliente&password=secreta';

describe('catálogo guardado y comprimido', () => {
  // fetch descomprime solo: para ver los bytes tal como viajan se pide a pelo.
  const pedirCrudo = (ruta, cabeceras = {}) => new Promise((resolve, reject) => {
    const req = http.get(`${base}${ruta}`, { headers: { 'accept-encoding': 'gzip', ...cabeceras } }, (res) => {
      const trozos = [];
      res.on('data', (t) => trozos.push(t));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, cuerpo: Buffer.concat(trozos) }));
    });
    req.on('error', reject);
  });

  test('la lista de canales viaja comprimida y con etiqueta', async () => {
    const r = await pedirCrudo(`/player_api.php?${creds}&action=get_live_streams`);
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-encoding'], 'gzip');
    assert.ok(r.headers.etag, 'falta la etiqueta ETag');
    const texto = zlib.gunzipSync(r.cuerpo).toString('utf8');
    const canales = JSON.parse(texto);
    assert.equal(canales.length, 60);
    assert.equal(canales[0].name, 'Canal de prueba 1');
    // Lo que se ahorra de datos a cada cliente.
    assert.ok(r.cuerpo.length * 4 < Buffer.byteLength(texto),
      `comprimida deberia ser mucho menor: ${r.cuerpo.length} vs ${Buffer.byteLength(texto)}`);
  });

  test('si el cliente ya la tiene, no se le manda de nuevo', async () => {
    const primera = await fetch(url(`/player_api.php?${creds}&action=get_live_streams`));
    const etag = primera.headers.get('etag');
    await primera.arrayBuffer();
    const segunda = await fetch(url(`/player_api.php?${creds}&action=get_live_streams`), {
      headers: { 'if-none-match': etag },
    });
    assert.equal(segunda.status, 304);
    assert.equal((await segunda.text()).length, 0);
  });

  test('sin gzip se manda tal cual y es el mismo contenido', async () => {
    const r = await fetch(url(`/player_api.php?${creds}&action=get_live_streams`), {
      headers: { 'accept-encoding': 'identity' },
    });
    assert.equal(r.headers.get('content-encoding'), null);
    assert.equal((await r.json()).length, 60);
  });

  test('la lista M3U lleva el usuario y la clave de cada cliente', async () => {
    await db('users').insert({
      username: 'otro', password: 'distinta', enabled: true, max_connections: 1,
      created_at: Math.floor(Date.now() / 1000), updated_at: Math.floor(Date.now() / 1000),
    });
    const uno = await (await fetch(url(`/get.php?${creds}&type=m3u_plus`))).text();
    const dos = await (await fetch(url('/get.php?username=otro&password=distinta&type=m3u_plus'))).text();
    assert.ok(uno.includes('/live/cliente/secreta/'), 'el primero no lleva sus datos');
    assert.ok(dos.includes('/live/otro/distinta/'), 'el segundo no lleva los suyos');
    assert.ok(!dos.includes('cliente'), 'se coló el usuario del otro cliente');
    assert.ok(!uno.includes('\u0001'), 'quedaron marcas sin cambiar');
    assert.equal(uno.split('\n').filter((l) => l.startsWith('#EXTINF')).length, 60);
  });

  test('al cambiar el contenido se vuelve a armar', async () => {
    const antes = await (await fetch(url(`/player_api.php?${creds}&action=get_live_streams`))).json();
    await db('streams').insert({
      name: 'Canal nuevo', type: 'live', category_id: null, enabled: true,
      source_url: 'http://origen.local/x.ts', created_at: Math.floor(Date.now() / 1000), updated_at: Math.floor(Date.now() / 1000),
    });
    limpiarCatalogo();
    const despues = await (await fetch(url(`/player_api.php?${creds}&action=get_live_streams`))).json();
    assert.equal(despues.length, antes.length + 1);
  });
});
