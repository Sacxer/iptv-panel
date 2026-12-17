// Agregar dispositivos (código, MAC, lista propia) y que lo que informan los TV box llegue a Dispositivos.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

process.env.TRUST_PROXY = 'true'; // para simular desde qué casa llega cada equipo
process.env.DEVICE_THROTTLE_MS = '0';
const { startTestServer } = await import('./helpers.js');
const { detectDevice } = await import('../src/lib/deviceDetect.js');

let ctx;
let n = 0;
before(async () => { ctx = await startTestServer(); });
after(async () => ctx.stop());

const cliente = async () => (await ctx.api('POST', '/api/admin/users', { username: `zz-eq${++n}`, password: 'clave12345' })).data;
const agregar = (u, cuerpo) => ctx.api('POST', `/api/admin/users/${u.id}/devices`, cuerpo);
const equipos = async (u) => (await ctx.api('GET', `/api/admin/devices?user_id=${u.id}`)).data.data;
const equipo = async (id) => (await ctx.api('GET', `/api/admin/devices/${id}`)).data;
const entrar = (usuario, clave, ua, ip = '172.16.50.1', extra = {}) => ctx.api('GET', `/player_api.php?username=${usuario}&password=${clave}`, undefined, {
  auth: false, headers: { 'User-Agent': ua, 'X-Forwarded-For': ip, ...extra },
});
const APP = (id, mac, ip) => ({ auth: false, headers: {
  'User-Agent': 'IPTVPlayer/1.0 (Android 7.1.2; TVN 01)', 'X-Device-Id': id, 'X-Device-Type': 'tvbox', 'X-Device-Brand': 'Allwinner',
  'X-Device-Model': 'TVN 01', ...(mac ? { 'X-Device-Mac': mac } : {}), 'X-Forwarded-For': ip || '172.16.50.1',
} });
const TIVI = 'TiviMate/5.3.3 (Android 7.1.2)';

describe('agregar un dispositivo a un cliente', () => {
  test('lista propia: entra con su contraseña, se sabe cuál es y borrarlo no afecta a los demás', async () => {
    const u = await cliente();
    const sala = (await agregar(u, { connect_by: 'm3u', name: 'Sala' })).data;
    const cuarto = (await agregar(u, { connect_by: 'm3u', name: 'Cuarto' })).data;
    const clave = sala.xtream.password;
    assert.notEqual(clave, cuarto.xtream.password);
    assert.ok(sala.m3u_url.includes(clave));

    const r = await entrar(u.username, clave, TIVI);
    assert.equal(r.data.user_info.auth, 1);
    assert.equal(r.data.user_info.password, clave, 'la app sigue usando la contraseña del equipo');
    await entrar(u.username, cuarto.xtream.password, TIVI);
    const lista = await equipos(u);
    assert.equal(lista.length, 2, 'misma app y misma casa, pero no se mezclan');
    const s = lista.find((d) => d.name === 'Sala');
    assert.deepEqual([s.app, s.os, s.type, s.connect_by], ['TiviMate', 'Android 7.1.2', 'tvbox', 'm3u']);
    assert.equal('access_key' in s, false, 'la contraseña no sale en el listado');

    const m3u = await ctx.api('GET', new URL(sala.m3u_url).pathname + new URL(sala.m3u_url).search, undefined, { auth: false, raw: true });
    assert.equal(m3u.status, 200);
    await entrar(u.username, 'clave12345', TIVI);
    assert.equal((await equipos(u)).length, 3, 'la cuenta normal sigue sirviendo y va aparte');

    await ctx.api('DELETE', `/api/admin/devices/${sala.device_id}`);
    assert.equal((await entrar(u.username, clave, TIVI)).data.user_info.auth, 0);
    assert.equal((await entrar(u.username, cuarto.xtream.password, TIVI)).data.user_info.auth, 1);
  });

  test('la contraseña de un dispositivo no sirve con otro cliente', async () => {
    const [a, b] = [await cliente(), await cliente()];
    const x = (await agregar(a, { connect_by: 'm3u' })).data;
    assert.equal((await entrar(b.username, x.xtream.password, TIVI)).data.user_info.auth, 0);
  });

  test('código: cada dispositivo tiene el suyo y se llena con los datos del equipo que lo usó', async () => {
    const u = await cliente();
    const uno = (await agregar(u, { connect_by: 'code', name: 'Sala' })).data;
    const dos = (await agregar(u, { connect_by: 'code', name: 'Cuarto' })).data;
    assert.equal((await ctx.api('GET', `/api/admin/devices/${uno.device_id}/access`)).data.code.code, uno.code.code, 'el segundo no anula el primero');
    const r = await ctx.api('POST', '/api/client/activate', { code: uno.code.code }, APP('app-sala', 'AA:11:22:33:44:01'));
    assert.equal(r.data.user.username, u.username);
    const d = await equipo(uno.device_id);
    assert.deepEqual([d.name, d.model, d.mac, d.device_id], ['Sala', 'TVN 01', 'AA:11:22:33:44:01', 'app-sala']);
    assert.equal((await equipos(u)).length, 2, 'no aparece un tercero');
    assert.equal((await ctx.api('GET', `/api/admin/devices/${uno.device_id}/access`)).data.code, null, 'ya se usó');
    assert.ok((await ctx.api('POST', `/api/admin/devices/${uno.device_id}/code`)).data.code.code);
    assert.ok(dos.code.code);
  });

  test('MAC: la app entra sola, solo desde la red propia y solo si se registró para eso', async () => {
    const u = await cliente();
    const mac = 'AA:11:22:33:44:02';
    const pedir = (ip, m = mac) => ctx.api('POST', '/api/client/activate', { by: 'mac' }, APP('app-mac', m, ip));
    assert.equal((await pedir('172.16.50.9')).status, 404);
    assert.equal((await agregar(u, { connect_by: 'mac', mac: 'no-es' })).status, 400);
    const a = (await agregar(u, { connect_by: 'mac', mac: 'aa-11-22-33-44-02' })).data;
    assert.equal(a.mac, mac);
    assert.equal((await pedir('190.1.2.3')).status, 403, 'desde internet no');
    const r = await pedir('172.16.50.9');
    assert.equal(r.data.user.username, u.username);
    assert.equal((await equipos(u)).length, 1);
    assert.equal((await equipo(a.device_id)).model, 'TVN 01');

    const otro = await cliente();
    assert.equal((await agregar(otro, { connect_by: 'mac', mac })).status, 409, 'ya es de otro cliente');
    // Una MAC anotada en el inventario, sin pedir la entrada automática, no da acceso.
    await ctx.api('POST', '/api/admin/devices', { mac: 'AA:11:22:33:44:03', user_id: u.id });
    assert.equal((await pedir('172.16.50.9', 'AA:11:22:33:44:03')).status, 404);
    await ctx.api('POST', `/api/admin/users/${u.id}/suspend`, { reason: 'x' });
    assert.equal((await pedir('172.16.50.9')).status, 403);
  });
});

describe('lo que informa el TV box llega a Dispositivos', () => {
  let clave;
  let serie = 0;
  const hablar = async (token, texto, ip) => {
    const res = await fetch(`${ctx.base}/api/deco/poll`, { method: 'POST', headers: { 'Content-Type': 'text/plain', Authorization: `Bearer ${token}`, 'X-Forwarded-For': ip }, body: texto });
    assert.equal(res.status, 200, await res.text());
  };
  const agente = async (extra, ip) => {
    const { getSettings } = await import('../src/lib/settings.js');
    clave ||= (await ctx.api('POST', '/api/admin/decos/setup/rotate'), (await getSettings()).deco_enroll_token);
    const texto = [`uid=agenteprueba${++serie}`, 'version=1.0.0', 'brand=dolphin', 'model=TVN 01', 'serial=H3X', ...extra].join('\n');
    const res = await fetch(`${ctx.base}/api/deco/register`, { method: 'POST', headers: { 'Content-Type': 'text/plain', Authorization: `Bearer ${clave}`, 'X-Enroll-Token': clave, 'X-Forwarded-For': ip }, body: texto });
    const salida = await res.text();
    assert.equal(res.status, 200, salida);
    const token = /token=(\S+)/.exec(salida)[1];
    await hablar(token, texto, ip);
    return { token, texto };
  };

  test('completa el TiviMate de esa casa, que no dice marca ni modelo', async () => {
    const u = await cliente();
    await entrar(u.username, 'clave12345', TIVI, '172.16.60.1');
    const { token, texto } = await agente(['android=7.1.2', 'mac=aa:11:22:33:44:10'], '172.16.60.1');
    await hablar(token, texto, '172.16.60.1');
    const lista = await equipos(u);
    assert.equal(lista.length, 1);
    assert.deepEqual([lista[0].app, lista[0].brand, lista[0].model, lista[0].serial, lista[0].mac], ['TiviMate', 'dolphin', 'TVN 01', 'H3X', 'AA:11:22:33:44:10']);
  });

  test('con dos TV box en la casa no adivina cuál es: lo registra aparte', async () => {
    const u = await cliente();
    await entrar(u.username, 'clave12345', TIVI, '172.16.60.2');
    await entrar(u.username, 'clave12345', 'IPTVSmartersPlayer', '172.16.60.2');
    await ctx.db('devices').where({ user_id: u.id }).first().then(async (d) => {
      const otro = { ...d, uid: 'ua:otro', type: 'tvbox' };
      delete otro.id;
      await ctx.db('devices').insert(otro);
    });
    const antes = (await equipos(u)).length;
    await agente(['android=7.1.2', 'mac=aa:11:22:33:44:11'], '172.16.60.2');
    const lista = await equipos(u);
    assert.equal(lista.length, antes + 1);
    assert.equal(lista.filter((d) => d.model === 'TVN 01').length, 1);
  });

  test('por la MAC encuentra el que ya tiene nuestra app, aunque cambie de IP', async () => {
    const u = await cliente();
    await ctx.api('GET', `/api/client/info?username=${u.username}&password=clave12345`, undefined, APP('app-x', 'AA:11:22:33:44:12', '172.16.60.3'));
    await agente(['android=7.1.2', 'mac=aa:11:22:33:44:12'], '172.16.60.4');
    const lista = await equipos(u);
    assert.equal(lista.length, 1);
    assert.equal(lista[0].serial, 'H3X');
  });

  test('reconoce mejor el tipo, la app y el fabricante', () => {
    const d = (ua, h) => { const x = detectDevice(ua, h); return [x.type, x.brand, x.model, x.app]; };
    assert.deepEqual(d('Mozilla/5.0 (Linux; Android 12; Allwinner GS-HA2X-KO01 Build/SP1A.211105.004) IPTV/10.0.4'), ['tvbox', 'Allwinner', 'GS-HA2X-KO01', 'IPTV']);
    assert.deepEqual(d('Mozilla/5.0 (Linux; Android 14; Expressluck Apollo Premium2K TV Build/UKNV.261013.001) IPTV Pro/9.1.16'), ['tvbox', 'Expressluck', 'Apollo Premium2K TV', 'IPTV Pro']);
    assert.deepEqual(d('Mozilla/5.0 (m3u-ip.tv 3.0.5) Samsung').slice(0, 2), ['smart_tv', 'Samsung']);
    assert.equal(d('IPTVPlayer/1.0 (Android 7.1.2; Sinergy Digital TV)', { 'x-device-type': 'tablet', 'x-device-model': 'Sinergy Digital TV' })[0], 'tvbox');
    assert.equal(d('IPTVPlayer/1.0 (Android 14; SM-X200)', { 'x-device-type': 'tablet', 'x-device-model': 'SM-X200' })[0], 'tablet');
    assert.equal(d('Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 TV Safari/537.36')[0], 'smart_tv');
  });
});

describe('dónde está el equipo y pasarlo a otro cliente', () => {
  const casa = (externalId, ip, userId, extra = {}) => ctx.db('external_clients').insert({
    provider: 'wisphub', external_id: externalId, name: `Casa ${externalId}`, status: 'Activo', ip, user_id: userId ?? null,
    raw: JSON.stringify(extra), synced_at: Math.floor(Date.now() / 1000),
  });
  const tvbox = async (u, id, ip) => {
    await ctx.api('GET', `/api/client/info?username=${u.username}&password=clave12345`, undefined, APP(id, null, ip));
    return (await equipos(u)).find((d) => d.device_id === id);
  };

  test('lee las coordenadas como las guarde la plataforma', async () => {
    const { coordenadasDe } = await import('../src/services/ubicacion.js');
    assert.deepEqual(coordenadasDe({ coordenadas: '1.6144, -75.6062' }), { lat: 1.6144, lng: -75.6062 });
    assert.deepEqual(coordenadasDe(JSON.stringify({ Latitud: '1,61', Longitud: '-75,60' })), { lat: 1.61, lng: -75.6 });
    assert.equal(coordenadasDe({ coordenadas: '0,0' }), null);
    assert.equal(coordenadasDe({ nombre: 'x' }), null);
  });

  test('casa del cliente, casa de otro y fuera de la red; avisa y cierra el aviso al volver', async () => {
    const [a, b] = [await cliente(), await cliente()];
    await casa('7001', '172.16.70.1', a.id);
    await casa('7002', '172.16.70.2', b.id, { coordenadas: '1.6144,-75.6062' });
    let d = await tvbox(a, 'box-lugar', '172.16.70.1');
    assert.equal(d.location.kind, 'casa');

    d = await tvbox(a, 'box-lugar', '172.16.70.2');
    assert.deepEqual([d.location.kind, d.location.client.name, d.location.client.username, d.location.coords],
      ['otra_casa', 'Casa 7002', b.username, { lat: 1.6144, lng: -75.6062 }]);
    const { revisarLugares } = await import('../src/services/ubicacion.js');
    await revisarLugares();
    let avisos = (await ctx.api('GET', `/api/admin/devices/alerts?device_id=${d.id}`)).data.data;
    assert.equal(avisos.filter((x) => x.type === 'moved').length, 1);
    assert.match(avisos.find((x) => x.type === 'moved').message, /Casa 7002/);

    d = await tvbox(a, 'box-lugar', '8.8.4.4');
    assert.equal(d.location.kind, 'fuera');

    await tvbox(a, 'box-lugar', '172.16.70.1');
    await revisarLugares();
    avisos = (await ctx.api('GET', `/api/admin/devices/alerts?device_id=${d.id}&status=open`)).data.data;
    assert.equal(avisos.filter((x) => x.type === 'moved').length, 0, 'volvió a su casa');
  });

  test('un celular puede andar por ahí: no avisa', async () => {
    const a = await cliente();
    await casa('7101', '172.16.71.1', a.id);
    await ctx.api('GET', `/api/client/info?username=${a.username}&password=clave12345`, undefined,
      { auth: false, headers: { 'User-Agent': 'IPTVPlayer/1.0 (Android 14; SM-A145)', 'X-Device-Id': 'cel-1', 'X-Device-Type': 'mobile', 'X-Forwarded-For': '8.8.4.4' } });
    const { revisarLugares } = await import('../src/services/ubicacion.js');
    await revisarLugares();
    const d = (await equipos(a))[0];
    assert.equal(d.location.kind, 'fuera');
    assert.equal(d.open_alerts, 0);
  });

  test('pasar a otro cliente: lo del anterior deja de servir', async () => {
    const [viejo, nuevo] = [await cliente(), await cliente()];
    const x = (await agregar(viejo, { connect_by: 'm3u', name: 'Sala' })).data;
    const r = await ctx.api('POST', `/api/admin/devices/${x.device_id}/transfer`, { user_id: nuevo.id, send_account: true });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.device.user_id, nuevo.id);
    assert.equal(r.data.account.ok, false, 'sin agente no se puede poner la cuenta a distancia');
    assert.notEqual(r.data.access.xtream.password, x.xtream.password);
    assert.equal((await entrar(viejo.username, x.xtream.password, TIVI)).data.user_info.auth, 0);
    assert.equal((await entrar(nuevo.username, r.data.access.xtream.password, TIVI)).data.user_info.auth, 1);

    const c = (await agregar(viejo, { connect_by: 'code' })).data;
    const r2 = await ctx.api('POST', `/api/admin/devices/${c.device_id}/transfer`, { user_id: nuevo.id });
    assert.ok(r2.data.access.code?.code);
    assert.notEqual(r2.data.access.code.code, c.code.code);
    const canje = await ctx.api('POST', '/api/client/activate', { code: r2.data.access.code.code }, { auth: false });
    assert.equal(canje.data.user.username, nuevo.username);
    assert.equal((await ctx.api('POST', `/api/admin/devices/${c.device_id}/transfer`, { user_id: nuevo.id })).status, 400);
  });
});

describe('conexiones por dispositivo', () => {
  let canales;
  let paquete;
  before(async () => {
    canales = [];
    for (const n of ['zz-c1', 'zz-c2', 'zz-c3']) {
      canales.push((await ctx.api('POST', '/api/admin/streams', { type: 'live', name: n, source_url: `http://origen.test/${n}.ts`, delivery_mode: 'direct' })).data.id);
    }
    paquete = (await ctx.api('POST', '/api/admin/packages', { name: 'zz-paq-conex', stream_ids: canales })).data;
  });
  const ver = (u, canal, id) => ctx.api('GET', `/live/${u.username}/clave12345/${canal}.ts`, undefined, {
    auth: false, raw: true, headers: { 'User-Agent': 'IPTVPlayer/1.0 (Android 7.1.2; TVN 01)', 'X-Device-Id': id, 'X-Forwarded-For': '172.16.80.1' },
  });
  const enUso = async (u) => Number((await ctx.db('connections').where({ user_id: u.id }).count({ n: '*' }).first()).n);

  test('cada equipo con su límite; 0 lo bloquea; el del cliente sigue siendo el tope', async () => {
    const u = (await ctx.api('POST', '/api/admin/users', { username: `zz-conex${++n}`, password: 'clave12345', package_ids: [paquete.id], max_connections: 3 })).data;
    assert.equal((await ver(u, canales[0], 'multi-1')).status, 302);
    const d = (await equipos(u))[0];
    assert.equal(d.max_connections, null, 'sin límite propio: como siempre, otro canal reemplaza al anterior');
    assert.equal((await ver(u, canales[1], 'multi-1')).status, 302);
    assert.equal(await enUso(u), 1);

    assert.equal((await ctx.api('PUT', `/api/admin/devices/${d.id}`, { max_connections: 2 })).status, 200);
    assert.equal((await ver(u, canales[0], 'multi-1')).status, 302);
    assert.equal(await enUso(u), 2, 'con 2 permitidas, otro canal abre otra conexión');
    assert.equal((await ver(u, canales[2], 'multi-1')).status, 302);
    assert.equal(await enUso(u), 2, 'la tercera reemplaza una: nunca pasa de su límite');
    assert.equal((await equipo(d.id)).active_connections, 2);

    // El tope del cliente manda sobre el del equipo.
    await ctx.api('PUT', `/api/admin/users/${u.id}`, { max_connections: 1 });
    await ctx.db('connections').where({ user_id: u.id }).del();
    assert.equal((await ver(u, canales[0], 'multi-1')).status, 302);
    assert.equal((await ver(u, canales[1], 'multi-1')).status, 302);
    assert.equal(await enUso(u), 1);

    assert.equal((await ctx.api('PUT', `/api/admin/devices/${d.id}`, { max_connections: 0 })).status, 200);
    const r = await ver(u, canales[0], 'multi-1');
    assert.equal(r.status, 403);
    assert.match(await r.text(), /no tiene permitido ver/);
    assert.equal((await ctx.api('PUT', `/api/admin/devices/${d.id}`, { max_connections: 11 })).status, 400);
  });

  test('se puede fijar al agregarlo', async () => {
    const u = await cliente();
    const x = (await agregar(u, { connect_by: 'm3u', max_connections: 1 })).data;
    assert.equal((await equipo(x.device_id)).max_connections, 1);
  });
});
