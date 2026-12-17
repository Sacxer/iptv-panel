// Instalar el agente en los TV box por la red (depuración ADB), desde el panel y sin llevar un PC.
// El `adb` de verdad se sustituye por un programa de mentira que anota lo que se le pide.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { startTestServer } from './helpers.js';

let ctx;
let adbLog;
const fakeAdb = path.join(os.tmpdir(), `adb-mentira-${process.pid}.js`);

/** Programa que hace de adb: responde como un TV box con root y anota cada llamada. */
const FAKE_ADB = `
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.ADB_LOG, args.join(' ') + '\\n');
const sinPuerto = (a) => String(a).split(':')[0];
const equipo = sinPuerto(args[args.indexOf('-s') + 1] || '');
if (args[0] === 'version') { console.log('Android Debug Bridge version 1.0.41'); process.exit(0); }
if (args[0] === 'connect') {
  if (String(args[1]).startsWith('10.9.9.3')) { console.log('failed to connect to ' + args[1]); process.exit(0); }
  console.log('connected to ' + args[1]); process.exit(0);
}
if (args[0] === 'disconnect') { console.log('disconnected'); process.exit(0); }
const resto = args.slice(2);
if (resto[0] === 'shell' && resto[1] === 'getprop') {
  const props = {
    'ro.product.manufacturer': 'Allwinner', 'ro.product.model': 'TVN 01',
    'ro.build.version.release': '7.1.2', 'ro.serialno': 'H3CART00' + equipo.split('.').pop(),
  };
  // El 10.9.9.4 no está autorizado: no responde a getprop
  if (equipo === '10.9.9.4') process.exit(1);
  console.log(props[resto[2]] || ''); process.exit(0);
}
if (resto[0] === 'shell' && resto[1] === 'id') { console.log('0'); process.exit(0); }
if (resto[0] === 'shell' && resto[1] === 'ls') {
  if (equipo === '10.9.9.2') { console.log('/system/iptv-agente/iptv-agente.sh'); process.exit(0); }
  console.log('ls: /system/iptv-agente/iptv-agente.sh: No such file or directory'); process.exit(1);
}
if (resto[0] === 'shell' && resto[1] === 'pm') {
  console.log('package:com.niklabs.pp\\npackage:com.iptvplayer.app\\npackage:app.smarttube.fdroid'); process.exit(0);
}
if (resto[0] === 'push') {
  if (!fs.existsSync(resto[1])) { console.log('no existe ' + resto[1]); process.exit(1); }
  console.log('1 file pushed'); process.exit(0);
}
if (resto[0] === 'shell' && resto[1] === 'sh') {
  if (equipo === '10.9.9.5') { console.log('No se pudo escribir en /system'); process.exit(0); }
  console.log('Agente instalado en /system/iptv-agente');
  if (equipo === '10.9.9.6') {
    console.log('Reporte entregado a http://x (equipo ' + fs.readFileSync(process.env.ADB_LOG + '.id', 'utf8') + '). Próxima consulta en 60 s.');
    // Como en un Sinergy real: todo bien, pero adb termina con código 1.
    process.exit(1);
  }
  process.exit(0);
}
console.log('ok'); process.exit(0);
`;

/** Servidores de mentira escuchando en 5555 (los "TV box" de la prueba). */
const sockets = [];
function escuchar(ip) {
  return new Promise((resolve, reject) => {
    const s = net.createServer((c) => c.end());
    s.once('error', reject);
    s.listen(5555, ip, () => { sockets.push(s); resolve(s); });
  });
}

before(async () => {
  adbLog = path.join(os.tmpdir(), `adb-log-${process.pid}.txt`);
  fs.writeFileSync(adbLog, '');
  fs.writeFileSync(fakeAdb, FAKE_ADB);
  process.env.ADB_LOG = adbLog;
  // El servicio acepta un .js como adb y lo ejecuta con el mismo Node (igual que ffmpeg en las pruebas).
  process.env.ADB_PATH = fakeAdb;
  ctx = await startTestServer();
});

after(async () => {
  await ctx.stop();
  for (const s of sockets) s.close();
  fs.rmSync(fakeAdb, { force: true });
  fs.rmSync(adbLog, { force: true });
});

const esperar = async (fn, ms = 20_000) => {
  const fin = Date.now() + ms;
  while (Date.now() < fin) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => { setTimeout(r, 100); });
  }
  throw new Error('se acabó el tiempo esperando');
};

describe('instalar el agente por la red', () => {
  test('rangos: una IP, un tramo y una red; nada descomunal', async () => {
    const { expandRange, suggestedRange, parseIp, parseTarget } = await import('../src/services/decoAdb.js');
    assert.deepEqual(expandRange('192.168.30.7'), ['192.168.30.7']);
    assert.deepEqual(expandRange('192.168.30.10-12'), ['192.168.30.10', '192.168.30.11', '192.168.30.12']);
    const red = expandRange('192.168.30.0/24');
    assert.equal(red.length, 254, 'sin la de red ni la de difusión');
    assert.equal(red[0], '192.168.30.1');
    assert.equal(red.at(-1), '192.168.30.254');
    assert.throws(() => expandRange('10.0.0.0/8'), /de \/16 a \/32/);
    assert.throws(() => expandRange('192.168.0.0/20'), /más pequeño/);
    assert.throws(() => expandRange('hola'), /Escribe una IP/);
    assert.equal(suggestedRange({ eth0: [{ address: '192.168.30.100', family: 4, internal: false }] }), '192.168.30.0/24');
    assert.equal(parseIp('999.1.1.1'), null);

    // Equipos detrás del router del cliente: la depuración llega por otro puerto reenviado.
    assert.deepEqual(expandRange('190.40.1.2:15555'), ['190.40.1.2:15555']);
    assert.deepEqual(expandRange('192.168.30.7:5555'), ['192.168.30.7'], 'el puerto de siempre no se escribe');
    assert.deepEqual(parseTarget('190.40.1.2:15555'), { ip: '190.40.1.2', port: 15555, target: '190.40.1.2:15555' });
    assert.equal(parseTarget('190.40.1.2').port, 5555);
    assert.equal(parseTarget('190.40.1.2:0'), null);
    assert.equal(parseTarget('190.40.1.2:99999'), null);
    assert.throws(() => expandRange('190.40.1.2:abc'), /Escribe una IP/);
  });

  test('busca equipos con la depuración abierta y dice cuáles ya tienen el agente', async () => {
    await escuchar('127.0.0.1');
    const disponible = (await ctx.api('GET', '/api/admin/decos/adb')).data;
    assert.equal(disponible.available, true);
    assert.match(disponible.version, /Android Debug Bridge/);

    const r = await ctx.api('POST', '/api/admin/decos/adb/scan', { range: '127.0.0.1-3' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.scanned, 3);
    assert.equal(r.data.devices.length, 1, 'solo el que tiene el puerto abierto');
    const d = r.data.devices[0];
    assert.equal(d.ip, '127.0.0.1');
    assert.equal(d.authorized, true);
    assert.equal(d.brand, 'Allwinner');
    assert.equal(d.model, 'TVN 01');
    assert.equal(d.has_agent, false);
    assert.equal(d.has_app, true);
    assert.equal(d.kind?.id, 'tvn01');
    assert.deepEqual(d.removable.map((a) => [a.package, a.iptv]), [['com.niklabs.pp', true], ['app.smarttube.fdroid', false]]);
    assert.equal((await ctx.api('POST', '/api/admin/decos/adb/scan', { range: 'x' })).status, 400);
  });

  test('instala en el equipo: copia los archivos, ejecuta el instalador y reinicia', async () => {
    fs.writeFileSync(adbLog, '');
    const setup = (await ctx.api('GET', '/api/admin/decos/setup')).data;
    await ctx.api('PUT', '/api/admin/decos/setup', { agent_url: 'http://192.168.30.100:25461' });

    const job = await ctx.api('POST', '/api/admin/decos/adb/install', { ips: ['10.9.9.1'] });
    assert.equal(job.status, 202, JSON.stringify(job.data));
    assert.ok(['pending', 'running'].includes(job.data.devices[0].status), 'el trabajo arranca en segundo plano');

    const fin = await esperar(async () => {
      const j = (await ctx.api('GET', `/api/admin/decos/adb/install/${job.data.id}`)).data;
      return j.finished_at ? j : null;
    });
    assert.equal(fin.devices[0].status, 'done', fin.devices[0].error || '');
    const pasos = fs.readFileSync(adbLog, 'utf8');
    assert.match(pasos, /connect 10\.9\.9\.1:5555/);
    assert.match(pasos, /push .*iptv-agente\.sh .*\/data\/local\/tmp\/iptv-agente\/iptv-agente\.sh/);
    assert.match(pasos, /push .*agente-conf.* \/data\/local\/tmp\/iptv-agente\/agente\.conf/);
    assert.match(pasos, /shell sh \/data\/local\/tmp\/iptv-agente\/instalar-agente\.sh/);
    assert.doesNotMatch(pasos, /reboot/, 'no reinicia el equipo: el agente queda corriendo');
    assert.doesNotMatch(pasos, /persist\.service\.adb\.enable/, 'sin pedirlo, no cierra la depuración');
    assert.match(fin.devices[0].log, /Agente instalado/);
    assert.ok(setup.enroll_token, 'la clave de registro va en agente.conf');
  });

  test('puede cerrar la depuración al terminar, pero solo si el agente ya habló con el panel', async () => {
    fs.writeFileSync(`${adbLog}.id`, '1');
    const cerrar = async (ip) => {
      fs.writeFileSync(adbLog, '');
      const job = await ctx.api('POST', '/api/admin/decos/adb/install', { ips: [ip], close_adb: true });
      const fin = await esperar(async () => {
        const j = (await ctx.api('GET', `/api/admin/decos/adb/install/${job.data.id}`)).data;
        return j.finished_at ? j : null;
      });
      return { pasos: fs.readFileSync(adbLog, 'utf8'), log: fin.devices[0].log };
    };
    assert.match((await cerrar('10.9.9.6')).pasos, /persist\.service\.adb\.enable 0/);
    const sinReporte = await cerrar('10.9.9.1');
    assert.doesNotMatch(sinReporte.pasos, /persist\.service\.adb\.enable/, 'cerrarla sería quedarse afuera');
    assert.match(sinReporte.log, /quedó abierta/);
    fs.rmSync(`${adbLog}.id`, { force: true });
  });

  test('busca en todos los clientes: dice de quién es cada TV box y no instala nada', async () => {
    const t = Math.floor(Date.now() / 1000);
    const cliente = async (username) => (await ctx.api('POST', '/api/admin/users', { username, password: 'clave12345' })).data.id;
    const [a, b, c] = [await cliente('zz-casa-a'), await cliente('zz-casa-b'), await cliente('zz-casa-c')];
    const equipo = (uid, user_id, last_ip, hace) => ctx.db('devices').insert({
      uid, type: 'tvbox', user_id, last_ip, last_seen_at: t - hace, created_at: t, updated_at: t,
    });
    await equipo('zz1', a, '::ffff:127.0.0.1', 60); // el que tiene la depuración abierta (puerto 5555)
    await equipo('zz2', b, '127.0.0.9', 60); // no deja entrar
    await equipo('zz3', c, '8.8.8.8', 60); // fuera de la red del operador
    await equipo('zz4', c, '127.0.0.8', 10 * 86400); // hace muchos días
    const buscar = async () => {
      const r = await ctx.api('POST', '/api/admin/decos/adb/search');
      assert.equal(r.status, 202, JSON.stringify(r.data));
      return esperar(async () => {
        const j = (await ctx.api('GET', '/api/admin/decos/adb/search')).data;
        return j.finished_at ? j : null;
      });
    };
    assert.equal((await ctx.api('GET', '/api/admin/decos/adb/search')).data, null);
    fs.writeFileSync(adbLog, '');
    let j = await buscar();
    assert.equal(j.error, null);
    assert.deepEqual([j.total, j.checked, j.found, j.skipped], [2, 2, 1, 1]);
    assert.deepEqual(j.devices.map((d) => [d.ip, d.kind.id, d.users.map((u) => u.username), d.user?.username]), [['127.0.0.1', 'tvn01', ['zz-casa-a'], 'zz-casa-a']]);
    assert.deepEqual(j.unreachable.map((x) => [x.ip, x.users[0].username]), [['127.0.0.9', 'zz-casa-b']]);
    const pasos = fs.readFileSync(adbLog, 'utf8');
    assert.doesNotMatch(pasos, /push|install|uninstall|reboot|setprop|am start/);
    assert.match(pasos, /disconnect 127\.0\.0\.1:5555/, 'no deja la conexión abierta');

    // Dos clientes en la misma dirección: se muestran los dos y no se adivina la cuenta.
    await equipo('zz5', b, '127.0.0.1', 30);
    j = await buscar();
    assert.deepEqual(j.devices[0].users.map((u) => u.username), ['zz-casa-b', 'zz-casa-a']);
    assert.equal(j.devices[0].user, null);

    // Una casa que solo conoce WispHub (nunca puso una cuenta) también se revisa, y su cuenta unida sale como dueña.
    await ctx.db('devices').whereIn('uid', ['zz1', 'zz5']).update({ last_seen_at: t - 30 * 86400 });
    await ctx.api('PUT', '/api/admin/integrations/billing', { config: { base_url: 'http://127.0.0.1:9/api', api_key: 'X.Y' } });
    await ctx.db('external_clients').insert({ provider: 'wisphub', external_id: '9001', name: 'Casa Sin Cuenta', status: 'Activo', ip: '127.0.0.1', synced_at: t });
    j = await buscar();
    assert.deepEqual(j.devices.map((d) => [d.ip, d.wisphub.map((w) => w.name), d.users.length, d.user]), [['127.0.0.1', ['Casa Sin Cuenta'], 0, null]]);
    await ctx.db('external_clients').where({ external_id: '9001' }).update({ user_id: c });
    j = await buscar();
    assert.equal(j.devices[0].user?.username, 'zz-casa-c', 'la cuenta unida a ese cliente de WispHub');
    await ctx.db('external_clients').where({ external_id: '9001' }).del();
    await ctx.api('PUT', '/api/admin/integrations/billing', { config: { api_key: '' } });

    const { redPropia } = await import('../src/services/decoAdb.js');
    assert.deepEqual(['172.16.142.152', '100.64.1.1', '10.0.0.1', '172.32.0.1', '190.40.1.2', 'x'].map(redPropia), [true, true, true, false, false, false]);
  });

  test('avisa cuando el equipo no conecta o la instalación falla', async () => {
    const job = await ctx.api('POST', '/api/admin/decos/adb/install', { ips: ['10.9.9.3', '10.9.9.5'] });
    const fin = await esperar(async () => {
      const j = (await ctx.api('GET', `/api/admin/decos/adb/install/${job.data.id}`)).data;
      return j.finished_at ? j : null;
    });
    assert.deepEqual(fin.devices.map((d) => d.status), ['failed', 'failed']);
    assert.match(fin.devices[0].error, /No se pudo conectar/);
    assert.match(fin.devices[1].error, /falló/);
    assert.match(fin.devices[1].log, /No se pudo escribir/);

    assert.equal((await ctx.api('POST', '/api/admin/decos/adb/install', { ips: [] })).status, 400);
    assert.equal((await ctx.api('GET', '/api/admin/decos/adb/install/9999')).status, 404);
  });

  test('deja en fila lo que falta: quitar la otra app y poner la cuenta al encender', async () => {
    const setup = (await ctx.api('GET', '/api/admin/decos/setup')).data;
    const reg = await fetch(`${ctx.base}/api/deco/register`, {
      method: 'POST', headers: { 'Content-Type': 'text/plain', Authorization: `Bearer ${setup.enroll_token}` }, body: 'uid=equiporemoto01\n',
    });
    const id = Number(/^id=(\d+)$/m.exec(await reg.text())[1]);
    fs.writeFileSync(`${adbLog}.id`, String(id));
    const user = (await ctx.api('POST', '/api/admin/users', { username: 'zz-remoto', password: 'clave12345' })).data;
    const prepare = { install_app: false, remove: ['com.niklabs.pp'], user_id: user.id };

    const dos = await ctx.api('POST', '/api/admin/decos/adb/install', { ips: ['10.9.9.6', '10.9.9.1'], prepare });
    assert.equal(dos.status, 400, 'una cuenta no se reparte en varios equipos');

    const instalar = async (ip) => {
      const job = await ctx.api('POST', '/api/admin/decos/adb/install', { ips: [ip], prepare });
      assert.equal(job.status, 202, JSON.stringify(job.data));
      return esperar(async () => {
        const j = (await ctx.api('GET', `/api/admin/decos/adb/install/${job.data.id}`)).data;
        return j.finished_at ? j.devices[0] : null;
      });
    };
    const bien = await instalar('10.9.9.6');
    assert.equal(bien.status, 'done', bien.error || '');
    assert.equal(bien.agent_id, id);
    assert.deepEqual(bien.queued, ['Poner la cuenta de zz-remoto', 'Dejar solo PTOVISION (quitar 1)', 'Actualizar datos del equipo']);
    assert.equal((await ctx.api('GET', `/api/admin/decos/${id}`)).data.pending_commands, 3);

    // Con varios equipos, cada uno lleva la cuenta de su cliente.
    const varios = await ctx.api('POST', '/api/admin/decos/adb/install', {
      ips: ['10.9.9.6', '10.9.9.3'], prepare: { install_app: false, remove: ['com.niklabs.pp'], accounts: { '10.9.9.6': user.id } },
    });
    assert.equal(varios.status, 202, JSON.stringify(varios.data));
    const fin = await esperar(async () => {
      const j = (await ctx.api('GET', `/api/admin/decos/adb/install/${varios.data.id}`)).data;
      return j.finished_at ? j : null;
    });
    assert.deepEqual(fin.devices.map((d) => [d.status, d.queued?.[0]]), [['done', 'Poner la cuenta de zz-remoto'], ['failed', undefined]]);

    // Si el equipo no alcanza el panel, se dice: el agente quedó, pero nada se puso en fila.
    const sinPanel = await instalar('10.9.9.1');
    assert.equal(sinPanel.status, 'failed');
    assert.match(sinPanel.error, /no pudo hablar con el panel/);
    fs.rmSync(`${adbLog}.id`, { force: true });
  });

  test('un revendedor no puede usarlo', async () => {
    await ctx.api('POST', '/api/admin/admins', { username: 'zz-rev-adb', password: 'clave12345', role: 'reseller' });
    const login = await ctx.api('POST', '/api/admin/auth/login', { username: 'zz-rev-adb', password: 'clave12345' });
    const cabecera = { Authorization: `Bearer ${login.data.token}` };
    assert.equal((await ctx.api('GET', '/api/admin/decos/adb', undefined, { auth: false, headers: cabecera })).status, 403);
    assert.equal((await ctx.api('POST', '/api/admin/decos/adb/scan', { range: '127.0.0.1' }, { auth: false, headers: cabecera })).status, 403);
  });
});
