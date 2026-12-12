// Instalar el agente del control remoto a través de la app del equipo (sin ADB ni entrar a su red).
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startTestServer } from './helpers.js';

let ctx;
const UID = 'zz-prueba-agente-app';
/** Cabeceras de la app del portal en un TV box. */
const appHeaders = {
  'User-Agent': 'IPTVPlayer/1.0.4 (Android 7.1.2; Amlogic Sinergy Digital TV)',
  'X-Device-Id': UID,
  'X-App-Name': 'IPTV Player',
  'X-App-Distribution': 'portal',
};
let cliente;
let deviceId;

before(async () => {
  ctx = await startTestServer();
  // Un cliente de prueba y su equipo, que aparece al consultar el portal con la app.
  const r = await ctx.api('POST', '/api/admin/users', {
    username: 'zz-prueba-agente', password: 'clave12345', max_connections: 1,
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  cliente = { username: 'zz-prueba-agente', password: 'clave12345' };
  await ctx.api('GET', `/api/client/info?username=${cliente.username}&password=${cliente.password}`, undefined, { auth: false, headers: appHeaders });
  const lista = await ctx.api('GET', '/api/admin/devices?search=Sinergy');
  deviceId = lista.data.data[0]?.id;
  assert.ok(deviceId, 'el equipo quedó registrado por la app');
});

after(async () => {
  await ctx.stop();
});

const info = async () => {
  const r = await ctx.api('GET', `/api/client/info?username=${cliente.username}&password=${cliente.password}`, undefined, { auth: false, headers: appHeaders });
  return r.data;
};

describe('instalar el agente desde la app', () => {
  test('sin dirección del portal para los equipos, el panel no deja pedirlo', async () => {
    const r = await ctx.api('POST', `/api/admin/devices/${deviceId}/agent-install`);
    assert.equal(r.status, 400);
    assert.match(r.data.error, /dirección del portal/i);
  });

  test('la app recibe la tarea con su clave y los archivos, y solo una vez', async () => {
    await ctx.api('PUT', '/api/admin/decos/setup', { agent_url: 'http://192.168.30.100:25461' });
    const setup = (await ctx.api('GET', '/api/admin/decos/setup')).data;

    assert.equal((await info()).agent_install, null, 'sin tarea pendiente no se manda nada');

    const pedido = await ctx.api('POST', `/api/admin/devices/${deviceId}/agent-install`);
    assert.equal(pedido.status, 200, JSON.stringify(pedido.data));
    assert.equal(pedido.data.agent_install, 'pending');

    const tarea = (await info()).agent_install;
    assert.ok(tarea, 'la app recibe la tarea');
    assert.match(tarea.conf, /^PANEL=http:\/\/192\.168\.30\.100:25461$/m);
    assert.match(tarea.conf, new RegExp(`^REGISTRO=${setup.enroll_token}$`, 'm'));
    assert.deepEqual(tarea.files.map((f) => f.name), ['iptv-agente.sh', 'iptv-agente.rc', 'instalar-agente.sh']);

    // Entregada una vez, el equipo queda «instalando»: no se repite en cada consulta.
    assert.equal((await info()).agent_install, null);
    const estado = (await ctx.api('GET', `/api/admin/devices/${deviceId}`)).data;
    assert.equal(estado.agent_install, 'running');
  });

  test('la app descarga los archivos del agente con su propia cuenta', async () => {
    const r = await ctx.api('GET', `/api/client/agent-files/iptv-agente.sh?username=${cliente.username}&password=${cliente.password}`, undefined, { auth: false, headers: appHeaders });
    assert.equal(r.status, 200);
    assert.match(String(r.data), /#!\/system\/bin\/sh/);

    const malo = await ctx.api('GET', `/api/client/agent-files/..%2F..%2Fpackage.json?username=${cliente.username}&password=${cliente.password}`, undefined, { auth: false, headers: appHeaders });
    assert.equal(malo.status, 404, 'no se puede pedir cualquier archivo');

    const sinCuenta = await ctx.api('GET', '/api/client/agent-files/iptv-agente.sh', undefined, { auth: false, headers: appHeaders });
    assert.ok(sinCuenta.status === 401 || sinCuenta.status === 403, 'hace falta la cuenta del cliente');
  });

  test('la app cuenta cómo le fue y el panel lo ve', async () => {
    const ok = await ctx.api('POST', `/api/client/agent-install?username=${cliente.username}&password=${cliente.password}`,
      { ok: false, log: 'su: not allowed' }, { auth: false, headers: appHeaders });
    assert.equal(ok.status, 200);
    let estado = (await ctx.api('GET', `/api/admin/devices/${deviceId}`)).data;
    assert.equal(estado.agent_install, 'failed');
    assert.match(estado.agent_install_log, /not allowed/);

    // Se vuelve a pedir y esta vez sale bien.
    await ctx.api('POST', `/api/admin/devices/${deviceId}/agent-install`);
    assert.ok((await info()).agent_install, 'vuelve a entregarse');
    await ctx.api('POST', `/api/client/agent-install?username=${cliente.username}&password=${cliente.password}`,
      { ok: true, log: 'Agente instalado en /system/iptv-agente' }, { auth: false, headers: appHeaders });
    estado = (await ctx.api('GET', `/api/admin/devices/${deviceId}`)).data;
    assert.equal(estado.agent_install, 'done');
  });

  test('se puede quitar la tarea antes de que la recoja', async () => {
    await ctx.api('POST', `/api/admin/devices/${deviceId}/agent-install`);
    const quitada = await ctx.api('DELETE', `/api/admin/devices/${deviceId}/agent-install`);
    assert.equal(quitada.status, 200);
    assert.equal(quitada.data.agent_install, '');
    assert.equal((await info()).agent_install, null, 'ya no se entrega');
  });

  test('con la app anterior a la 1.0.5 no se deja pedir, y una tarea pendiente espera', async () => {
    const { appAlMenos } = await import('../src/services/agentInstall.js');
    assert.equal(appAlMenos('1.0.4'), false);
    assert.equal(appAlMenos('1.0.5'), true);
    assert.equal(appAlMenos('1.1.0'), true);
    assert.equal(appAlMenos(''), null, 'si no se sabe la versión, se deja intentar');

    // Un equipo con la app vieja.
    const viejas = { ...appHeaders, 'X-Device-Id': 'zz-prueba-app-vieja', 'X-App-Version': '1.0.3' };
    await ctx.api('GET', `/api/client/info?username=${cliente.username}&password=${cliente.password}`, undefined, { auth: false, headers: viejas });
    const lista = await ctx.api('GET', '/api/admin/devices?search=Sinergy');
    const viejo = lista.data.data.find((d) => d.device_id === 'zz-prueba-app-vieja');
    assert.ok(viejo, 'el equipo con la app vieja quedó registrado');

    const r = await ctx.api('POST', `/api/admin/devices/${viejo.id}/agent-install`);
    assert.equal(r.status, 400);
    assert.match(r.data.error, /1\.0\.3.*1\.0\.5/s);

    // Si quedó una tarea pendiente de antes, no se le entrega: espera a que actualicen la app.
    await ctx.db('devices').where({ id: viejo.id }).update({ agent_install: 'pending' });
    const info = await ctx.api('GET', `/api/client/info?username=${cliente.username}&password=${cliente.password}`, undefined, { auth: false, headers: viejas });
    assert.equal(info.data.agent_install, null);
    const estado = (await ctx.api('GET', `/api/admin/devices/${viejo.id}`)).data;
    assert.equal(estado.agent_install, 'pending', 'la tarea sigue esperando');
  });

  test('un revendedor no puede pedirlo', async () => {
    await ctx.api('POST', '/api/admin/admins', { username: 'zz-rev-agente', password: 'clave12345', role: 'reseller' });
    const login = await ctx.api('POST', '/api/admin/auth/login', { username: 'zz-rev-agente', password: 'clave12345' });
    const r = await ctx.api('POST', `/api/admin/devices/${deviceId}/agent-install`, undefined, {
      auth: false, headers: { Authorization: `Bearer ${login.data.token}` },
    });
    assert.equal(r.status, 403);
  });
});
