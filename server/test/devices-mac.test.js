// La MAC manda: el mismo aparato no se repite aunque cambie de IP, reinstale la app o entre por la API Xtream.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

process.env.TRUST_PROXY = 'true'; // para simular que la ONU le cambia la IP al cliente
const { startTestServer } = await import('./helpers.js');
const { normalizeMac } = await import('../src/lib/deviceDetect.js');

let api;
let db;
let stop;

before(async () => {
  ({ api, db, stop } = await startTestServer());
});
after(async () => stop());

const MAC = 'B8:27:EB:0A:1B:2C';
const TVBOX = 'Dalvik/2.1.0 (Linux; U; Android 9; X96Max_Plus2 Build/PPR1.180610.011)';

const equiposDe = async (userId) => (await api('GET', `/api/admin/devices?user_id=${userId}`)).data.data;

describe('equipos reconocidos por su MAC', () => {
  test('las MAC que no sirven para reconocer a nadie se descartan', () => {
    assert.equal(normalizeMac('b8-27-eb-0a-1b-2c'), MAC);
    assert.equal(normalizeMac('B827EB0A1B2C'), MAC);
    assert.equal(normalizeMac('02:00:00:00:00:00'), '', 'la falsa de Android');
    assert.equal(normalizeMac('00:00:00:00:00:00'), '');
    assert.equal(normalizeMac('no es una mac'), '');
  });

  test('la ONU le cambia la IP y sigue siendo el mismo equipo', async () => {
    const u = (await api('POST', '/api/admin/users', { username: 'macasa1', password: 'clave12345' })).data;
    const cab = (ip, extra = {}) => ({
      headers: {
        'User-Agent': 'okhttp/4.12', 'X-Device-Id': 'APP-1', 'X-Device-Type': 'tvbox',
        'X-Device-Mac': MAC, 'X-Forwarded-For': ip, ...extra,
      },
    });
    await api('GET', '/api/client/info?username=macasa1&password=clave12345', undefined, cab('10.20.0.5'));
    await api('GET', '/api/client/info?username=macasa1&password=clave12345', undefined, cab('10.20.0.77'));
    const lista = await equiposDe(u.id);
    assert.equal(lista.length, 1, JSON.stringify(lista.map((d) => [d.mac, d.last_ip])));
    assert.equal(lista[0].mac, MAC);
    assert.equal(lista[0].last_ip, '10.20.0.77');
  });

  test('reinstalar la app (otro identificador) no crea un equipo nuevo', async () => {
    const u = (await api('POST', '/api/admin/users', { username: 'macasa2', password: 'clave12345' })).data;
    const cab = (id) => ({ headers: { 'User-Agent': 'okhttp/4.12', 'X-Device-Id': id, 'X-Device-Type': 'tvbox', 'X-Device-Mac': MAC } });
    await api('GET', '/api/client/info?username=macasa2&password=clave12345', undefined, cab('VIEJO'));
    await api('GET', '/api/client/info?username=macasa2&password=clave12345', undefined, cab('NUEVO'));
    assert.equal((await equiposDe(u.id)).length, 1);
  });

  test('el mismo aparato por la app y por la API Xtream queda en un solo registro', async () => {
    const u = (await api('POST', '/api/admin/users', { username: 'macasa3', password: 'clave12345' })).data;
    // Primero entra por la API Xtream con el agente del reproductor: se crea un equipo por su firma.
    await api('GET', '/player_api.php?username=macasa3&password=clave12345', undefined, { headers: { 'User-Agent': TVBOX } });
    assert.equal((await equiposDe(u.id)).length, 1);
    // Luego la app se identifica con su MAC, y la API Xtream de la misma app también la manda.
    const appCab = { 'User-Agent': 'okhttp/4.12', 'X-Device-Id': 'APP-3', 'X-Device-Type': 'tvbox', 'X-Device-Mac': MAC };
    await api('GET', '/api/client/info?username=macasa3&password=clave12345', undefined, { headers: appCab });
    await api('GET', '/player_api.php?username=macasa3&password=clave12345', undefined, { headers: { ...appCab, 'User-Agent': TVBOX } });
    const lista = await equiposDe(u.id);
    assert.equal(lista.length, 1, JSON.stringify(lista.map((d) => [d.uid, d.mac, d.user_agent])));
    assert.equal(lista[0].mac, MAC);
  });

  test('dos aparatos con MAC distinta en la misma casa siguen siendo dos', async () => {
    const u = (await api('POST', '/api/admin/users', { username: 'macasa4', password: 'clave12345' })).data;
    const cab = (mac, id) => ({ headers: { 'User-Agent': 'okhttp/4.12', 'X-Device-Id': id, 'X-Device-Type': 'tvbox', 'X-Device-Mac': mac } });
    await api('GET', '/api/client/info?username=macasa4&password=clave12345', undefined, cab(MAC, 'A'));
    await api('GET', '/api/client/info?username=macasa4&password=clave12345', undefined, cab('B8:27:EB:99:88:77', 'B'));
    assert.equal((await equiposDe(u.id)).length, 2);
  });

  test('con otra IP no gasta una segunda conexión del cliente', async () => {
    const canal = (await api('POST', '/api/admin/streams', {
      name: 'Canal MAC', type: 'live', source_url: 'http://origen.test/mac.ts',
    })).data;
    const paquete = (await api('POST', '/api/admin/packages', { name: 'MAC', stream_ids: [canal.id] })).data;
    const u = (await api('POST', '/api/admin/users', {
      username: 'macasa5', password: 'clave12345', max_connections: 1, package_ids: [paquete.id],
    })).data;
    const cab = (ip) => ({
      raw: true,
      headers: { 'User-Agent': 'okhttp/4.12', 'X-Device-Id': 'APP-5', 'X-Device-Mac': MAC, 'X-Forwarded-For': ip },
    });
    const uno = await api('GET', `/live/macasa5/clave12345/${canal.id}.ts`, undefined, cab('10.30.0.9'));
    assert.equal(uno.status, 302);
    const dos = await api('GET', `/live/macasa5/clave12345/${canal.id}.ts`, undefined, cab('10.30.0.44'));
    assert.equal(dos.status, 302, 'la misma MAC desde otra IP no es una conexión nueva');
    const conexiones = await db('connections').where('user_id', u.id);
    assert.equal(conexiones.length, 1, JSON.stringify(conexiones.map((c) => [c.ip, c.device_key])));
    assert.equal(conexiones[0].device_key, `mac:${MAC}`);
    // Un aparato distinto sí ocupa la conexión que queda.
    const otro = await api('GET', `/live/macasa5/clave12345/${canal.id}.ts`, undefined, {
      raw: true, headers: { 'User-Agent': 'okhttp/4.12', 'X-Device-Id': 'APP-6', 'X-Device-Mac': 'B8:27:EB:55:44:33' },
    });
    assert.equal(otro.status, 429, 'otro equipo sí cuenta como segunda conexión');
  });
});
