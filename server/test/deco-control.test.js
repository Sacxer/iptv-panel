// Control remoto de TV box: registro del agente, reportes, órdenes, archivos y el agente real (mksh + toybox).
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, test } from 'node:test';
import { fakeApk } from './apkFixture.js';
import { startTestServer } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const AGENT_SRC = path.resolve(here, '..', 'tvbox', 'iptv-agente.sh');

let ctx;
before(async () => { ctx = await startTestServer(); });
after(async () => ctx.stop());

/** Petición como la hace el agente: texto plano y token en Authorization. */
async function agentReq(method, url, body, token, headers = {}) {
  const res = await fetch(ctx.base + url, {
    method,
    headers: { 'Content-Type': 'text/plain', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body,
  });
  const buf = Buffer.from(await res.arrayBuffer());
  return { status: res.status, text: buf.toString('utf8'), buf, headers: res.headers };
}

/** "clave=valor" de la parte de arriba de una respuesta (antes de "--"). */
function meta(text) {
  const head = text.split('\n--\n')[0];
  return Object.fromEntries(head.split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
}
const scriptOf = (text) => (text.includes('\n--\n') ? text.split('\n--\n').slice(1).join('\n--\n') : '');

async function token() {
  return (await ctx.api('POST', '/api/admin/auth/login', { username: 'admin', password: 'admin12345' })).data.token;
}

async function uploadFile(buffer, name) {
  const res = await fetch(`${ctx.base}/api/admin/decos/files/upload?name=${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', Authorization: `Bearer ${await token()}` },
    body: buffer,
  });
  return { status: res.status, data: await res.json() };
}

const REPORT = [
  'uid=abcdef0123456789', 'version=1.0.0', 'uptime=3600', 'temp=84', 'load=1.52',
  'ram_total=1017000', 'ram_free=350000', 'data_total=5000000', 'data_free=2500000', 'system_free=412000',
  'app=com.niklabs.pp', 'screen=on', 'network=wifi', 'ip=192.168.100.177', 'wifi=PTOVISION TORRES|-58|65', 'adb_port=5555',
].join('\n');

describe('control remoto de TV box', () => {
  let enroll;
  let tvToken;
  let agentId;

  test('la configuración crea la clave de registro y los ajustes no la muestran', async () => {
    const s = await ctx.api('GET', '/api/admin/decos/setup');
    assert.equal(s.status, 200, JSON.stringify(s.data));
    enroll = s.data.enroll_token;
    assert.match(enroll, /^[0-9a-f]{48}$/);
    assert.match(s.data.conf, new RegExp(`REGISTRO=${enroll}`));
    assert.equal(s.data.agent_version, '1.0.0');
    assert.equal((await ctx.api('GET', '/api/admin/decos/setup')).data.enroll_token, enroll, 'no cambia sola');
    const settings = (await ctx.api('GET', '/api/admin/settings')).data;
    assert.equal(settings.deco_enroll_token, undefined);
    assert.equal(settings.deco_enroll_token_set, true);

    const bad = await ctx.api('PUT', '/api/admin/decos/setup', { agent_url: 'https://panel.com/x' });
    assert.equal(bad.status, 400);
    const rc = await ctx.api('GET', '/api/admin/decos/setup/files/iptv-agente.rc');
    assert.equal(rc.status, 200);
    assert.match(rc.data, /service iptv_agente/);
    assert.equal((await ctx.api('GET', '/api/admin/decos/setup/files/..%2F.env')).status, 404);
    assert.equal((await ctx.api('GET', '/api/admin/decos/setup/files/config.js')).status, 404);
    const ok = await ctx.api('PUT', '/api/admin/decos/setup', { agent_url: 'http://192.168.30.100:25461/', poll_seconds: 45 });
    assert.equal(ok.data.agent_url, 'http://192.168.30.100:25461');
    assert.equal(ok.data.poll_seconds, 45);
    await ctx.api('PUT', '/api/admin/decos/setup', { poll_seconds: 60 });
  });

  test('registro: clave equivocada no; la correcta da un token propio que se conserva tras restablecer', async () => {
    assert.equal((await agentReq('POST', '/api/deco/register', 'uid=abcdef0123456789\n', 'clave-mala')).status, 401);
    assert.equal((await agentReq('POST', '/api/deco/register', 'uid=x\n', enroll)).status, 400, 'huella muy corta');
    const r = await agentReq('POST', '/api/deco/register', [
      'uid=abcdef0123456789', 'version=1.0.0', 'brand=Allwinner', 'model=TVN 01', 'android=7.1.2', 'mac=02:aa:bb:cc:dd:ee', 'ip=192.168.100.177',
    ].join('\n'), enroll);
    assert.equal(r.status, 200, r.text);
    const v = meta(r.text);
    tvToken = v.token;
    agentId = Number(v.id);
    assert.match(tvToken, /^[0-9a-f]{48}$/);
    assert.equal(v.interval, '60');
    const again = await agentReq('POST', '/api/deco/register', 'uid=abcdef0123456789\n', enroll);
    assert.equal(meta(again.text).token, tvToken);
    assert.equal(meta(again.text).id, String(agentId));
    const portPanel = await agentReq('POST', '/api/deco/poll', '', 'token-inventado');
    assert.equal(portPanel.status, 401);
  });

  test('el reporte guarda el estado, pide inventario y el panel lo muestra en línea', async () => {
    const r = await agentReq('POST', '/api/deco/poll', REPORT, tvToken);
    assert.equal(r.status, 200, r.text);
    assert.equal(meta(r.text).interval, '60');
    assert.equal(meta(r.text).inventory, '1', 'todavía no ha mandado inventario');
    assert.equal(meta(r.text).command, undefined);

    const inv = await agentReq('POST', '/api/deco/poll', `${REPORT}\n[inventory]\nbuild=TVN01-7.1.2\nabi=armeabi-v7a\npackage=com.niklabs.pp|1.6.0.1|1601\npackage=no es paquete|1|1\n`, tvToken);
    assert.equal(meta(inv.text).inventory, undefined);

    const list = await ctx.api('GET', '/api/admin/decos');
    assert.equal(list.status, 200);
    assert.equal(list.data.summary.total, 1);
    assert.equal(list.data.summary.online, 1);
    assert.equal(list.data.summary.hot, 1, '84 °C cuenta como caliente');
    const a = list.data.data[0];
    assert.equal(a.display_name, 'TVN 01 (Allwinner H3)');
    assert.equal(a.status.temp, 84);
    assert.equal(a.status.wifi_ssid, 'PTOVISION TORRES');
    assert.equal(a.status.wifi_rssi, -58);
    assert.equal(a.status.app, 'com.niklabs.pp');
    assert.equal(a.local_ip, '192.168.100.177');
    assert.equal(a.agent_outdated, false);

    const detail = await ctx.api('GET', `/api/admin/decos/${agentId}?live=1`);
    assert.deepEqual(detail.data.inventory.packages, [{ package: 'com.niklabs.pp', version: '1.6.0.1', code: 1601 }]);
    assert.equal(detail.data.inventory.props.abi, 'armeabi-v7a');
    assert.equal(detail.data.live, true);
    assert.equal(meta((await agentReq('POST', '/api/deco/poll', REPORT, tvToken)).text).interval, '5', 'con la ficha abierta consulta seguido');
    await ctx.db('deco_agents').where({ id: agentId }).update({ live_until: null });
  });

  test('órdenes: una por consulta, en orden, con su resultado y código de salida', async () => {
    const bad = await ctx.api('POST', '/api/admin/decos/commands', { agent_ids: [agentId], type: 'borrar_todo' });
    assert.equal(bad.status, 400);
    assert.equal((await ctx.api('POST', '/api/admin/decos/commands', { agent_ids: [agentId], type: 'open_app', params: { package: 'x; reboot' } })).status, 400);
    assert.equal((await ctx.api('POST', '/api/admin/decos/commands', { agent_ids: [agentId], type: 'key', params: { key: 'rm' } })).status, 400);
    assert.equal((await ctx.api('POST', '/api/admin/decos/commands', { agent_ids: [9999], type: 'reboot' })).status, 400);

    const c1 = await ctx.api('POST', '/api/admin/decos/commands', { agent_ids: [agentId], type: 'key', params: { key: 'ok' } });
    assert.equal(c1.status, 201, JSON.stringify(c1.data));
    const c2 = await ctx.api('POST', '/api/admin/decos/commands', { agent_ids: [agentId], type: 'shell', params: { command: 'echo hola; exit 3', timeout_seconds: 30 } });
    const c3 = await ctx.api('POST', '/api/admin/decos/commands', { agent_ids: [agentId], type: 'open_app', params: { package: 'com.niklabs.pp' } });
    assert.equal((await ctx.api('GET', '/api/admin/decos')).data.data[0].pending_commands, 3);

    const p1 = await agentReq('POST', '/api/deco/poll', REPORT, tvToken);
    const m1 = meta(p1.text);
    assert.equal(Number(m1.command), c1.data.commands[0].id);
    assert.equal(m1.type, 'key');
    assert.equal(scriptOf(p1.text).trim(), 'input keyevent 23');
    assert.equal((await agentReq('POST', `/api/deco/result/${m1.command}`, 'ok\n', tvToken, { 'X-Exit-Code': '0' })).status, 200);

    const p2 = await agentReq('POST', '/api/deco/poll', REPORT, tvToken);
    const m2 = meta(p2.text);
    assert.equal(Number(m2.command), c2.data.commands[0].id);
    assert.equal(m2.timeout, '30');
    assert.equal(scriptOf(p2.text).trim(), 'echo hola; exit 3');
    await agentReq('POST', `/api/deco/result/${m2.command}`, 'hola\n', tvToken, { 'X-Exit-Code': '3' });

    const p3 = await agentReq('POST', '/api/deco/poll', REPORT, tvToken);
    assert.match(scriptOf(p3.text), /cmd package resolve-activity .*LEANBACK_LAUNCHER "\$p"/);
    assert.match(scriptOf(p3.text), /^p='com\.niklabs\.pp'$/m);
    const p4 = await agentReq('POST', '/api/deco/poll', REPORT, tvToken);
    assert.equal(meta(p4.text).command, undefined, 'la 3 ya se entregó');

    const list = (await ctx.api('GET', `/api/admin/decos/commands?agent_id=${agentId}`)).data;
    const byId = Object.fromEntries(list.map((c) => [c.id, c]));
    assert.equal(byId[c1.data.commands[0].id].status, 'done');
    assert.equal(byId[c2.data.commands[0].id].status, 'failed');
    assert.equal(byId[c2.data.commands[0].id].exit_code, 3);
    assert.equal(byId[c2.data.commands[0].id].output, 'hola\n');
    assert.equal(byId[c3.data.commands[0].id].status, 'sent');
    const logs = (await ctx.api('GET', '/api/admin/logs?limit=50')).data;
    const rows = Array.isArray(logs) ? logs : logs.data;
    assert.ok(rows.some((l) => l.action === 'deco.command.shell' && /echo hola/.test(l.details || '')), 'el comando manual queda en el registro');
  });

  test('cancelar, vencer y dar por perdida una orden', async () => {
    const c = await ctx.api('POST', '/api/admin/decos/commands', { agent_ids: [agentId], type: 'reboot' });
    const id = c.data.commands[0].id;
    // La orden 3 de la prueba anterior sigue "enviada": se da por perdida al pasar su tiempo.
    const sent = (await ctx.api('GET', `/api/admin/decos/commands?agent_id=${agentId}&status=sent`)).data[0];
    await ctx.db('deco_commands').where({ id: sent.id }).update({ sent_at: Math.floor(Date.now() / 1000) - 3600 });
    const cancel = await ctx.api('POST', `/api/admin/decos/commands/${id}/cancel`);
    assert.equal(cancel.data.status, 'cancelled');
    assert.equal((await ctx.api('POST', `/api/admin/decos/commands/${id}/cancel`)).status, 409);

    const e = await ctx.api('POST', '/api/admin/decos/commands', { agent_ids: [agentId], type: 'refresh', expires_hours: 1 });
    await ctx.db('deco_commands').where({ id: e.data.commands[0].id }).update({ expires_at: 1 });
    const p = await agentReq('POST', '/api/deco/poll', REPORT, tvToken);
    assert.equal(meta(p.text).command, undefined, 'ni la cancelada ni la vencida se entregan');
    const list = (await ctx.api('GET', `/api/admin/decos/commands?agent_id=${agentId}`)).data;
    assert.equal(list.find((x) => x.id === e.data.commands[0].id).status, 'expired');
    const lost = list.find((x) => x.id === sent.id);
    assert.equal(lost.status, 'failed');
    assert.match(lost.output, /no devolvió el resultado/);
    // Un resultado que llega tarde no cambia una orden cerrada.
    await agentReq('POST', `/api/deco/result/${sent.id}`, 'tarde', tvToken, { 'X-Exit-Code': '0' });
    const after = (await ctx.api('GET', `/api/admin/decos/commands?agent_id=${agentId}`)).data.find((x) => x.id === sent.id);
    assert.equal(after.status, 'failed');
  });

  test('archivos: el APK se sube, la orden lo instala y el equipo lo baja con su MD5', async () => {
    const junk = await uploadFile(Buffer.from('no soy un apk'), 'roto.apk');
    assert.equal(junk.status, 400);
    const apkBuf = fakeApk({ pkg: 'com.niklabs.pp', versionCode: 1601, versionName: '1.6.0.1', abis: [] });
    const up = await uploadFile(apkBuf, 'Perfect Player 1.6.0.1.apk');
    assert.equal(up.status, 201, JSON.stringify(up.data));
    assert.equal(up.data.kind, 'apk');
    assert.equal(up.data.package_name, 'com.niklabs.pp');
    assert.equal(up.data.version_name, '1.6.0.1');
    const md5 = crypto.createHash('md5').update(apkBuf).digest('hex');
    assert.equal(up.data.md5, md5);
    const other = await uploadFile(Buffer.from('fondo'), 'fondo.jpg');
    assert.equal(other.data.kind, 'file');

    assert.equal((await ctx.api('POST', '/api/admin/decos/commands', { agent_ids: [agentId], type: 'install_apk', params: { file_id: other.data.id } })).status, 400);
    assert.equal((await ctx.api('POST', '/api/admin/decos/commands', { agent_ids: [agentId], type: 'send_file', params: { file_id: other.data.id, dest: '/etc/passwd' } })).status, 400);
    const c = await ctx.api('POST', '/api/admin/decos/commands', { agent_ids: [agentId], type: 'install_apk', params: { file_id: up.data.id } });
    assert.equal(c.data.commands[0].label, 'Instalar Perfect Player 1.6.0.1.apk');
    const p = await agentReq('POST', '/api/deco/poll', REPORT, tvToken);
    assert.match(scriptOf(p.text), new RegExp(`sh "\\$AGENTE" bajar ${up.data.id} ${md5} "\\$f"`));
    assert.match(scriptOf(p.text), /pm install -r "\$f"/);

    assert.equal((await agentReq('GET', `/api/deco/files/${up.data.id}`, undefined, 'token-malo')).status, 401);
    const dl = await agentReq('GET', `/api/deco/files/${up.data.id}`, undefined, tvToken);
    assert.equal(dl.status, 200);
    assert.equal(dl.headers.get('x-md5'), md5);
    assert.equal(crypto.createHash('md5').update(dl.buf).digest('hex'), md5);

    // Un equipo solo baja los archivos de sus propias órdenes
    assert.equal((await agentReq('GET', `/api/deco/files/${other.data.id}`, undefined, tvToken)).status, 404, 'archivo de otra orden: no');
    const otro = await agentReq('POST', '/api/deco/register', REPORT.replace('uid=abcdef0123456789', 'uid=otroequipo1234'), enroll);
    assert.equal(otro.status, 200, otro.text);
    const otroToken = meta(otro.text).token;
    assert.equal((await agentReq('GET', `/api/deco/files/${up.data.id}`, undefined, otroToken)).status, 404, 'el APK pedido por otro equipo: no');

    const agentSh = await agentReq('GET', '/api/deco/agent.sh', undefined, tvToken);
    assert.equal(agentSh.status, 200);
    assert.match(agentSh.text, /^IPTV_AGENTE_VERSION=/m);
    assert.equal((await agentReq('GET', '/api/deco/agent.sh', undefined, enroll)).status, 200, 'también con la clave de registro');
    assert.equal((await agentReq('GET', '/api/deco/agent.sh', undefined, 'x')).status, 401);
  });

  test('se vincula con el equipo de la app propia (cliente asignado)', async () => {
    const u = (await ctx.api('POST', '/api/admin/users', { username: 'cliente-tv', password: 'clave1234', full_name: 'Cliente de prueba' })).data;
    await ctx.api('GET', '/player_api.php?username=cliente-tv&password=clave1234', undefined, {
      headers: {
        'User-Agent': 'IPTVPlayer/1.0 (Android 7.1.2; TVN 01)', 'X-Device-Id': '6f1c2a9e-0d1b-4a55-9a0e-6c1f2b3c4d5e',
        'X-Device-Type': 'tvbox', 'X-Device-Model': 'TVN 01', 'X-App-Name': 'IPTV Player',
      },
    });
    await agentReq('POST', '/api/deco/poll', `${REPORT}\napp_device_id=6f1c2a9e-0d1b-4a55-9a0e-6c1f2b3c4d5e`, tvToken);
    const a = (await ctx.api('GET', '/api/admin/decos')).data.data[0];
    assert.ok(a.device, JSON.stringify(a));
    assert.equal(a.device.user_id, u.id);
    assert.equal(a.device.username, 'cliente-tv');
    const found = (await ctx.api('GET', '/api/admin/decos?search=cliente-tv')).data.data;
    assert.equal(found.length, 1, 'se encuentra por el cliente');
  });

  test('varios equipos a la vez, bloqueo y borrado', async () => {
    const r2 = await agentReq('POST', '/api/deco/register', 'uid=fedcba9876543210\nmodel=TVN 01\n', enroll);
    const id2 = Number(meta(r2.text).id);
    const token2 = meta(r2.text).token;
    const many = await ctx.api('POST', '/api/admin/decos/commands', { agent_ids: [agentId, id2], type: 'refresh' });
    assert.equal(many.data.created, 2);
    assert.ok(many.data.batch);
    assert.equal((await ctx.api('GET', `/api/admin/decos/commands?batch=${many.data.batch}`)).data.length, 2);

    assert.equal((await ctx.api('PUT', `/api/admin/decos/${id2}`, { enabled: false, name: 'Bodega 1' })).data.enabled, false);
    assert.equal((await agentReq('POST', '/api/deco/poll', REPORT, token2)).status, 403);
    assert.equal((await agentReq('POST', '/api/deco/register', 'uid=fedcba9876543210\n', enroll)).status, 403);
    assert.equal((await ctx.api('DELETE', `/api/admin/decos/${id2}`)).status, 200);
    assert.equal((await agentReq('POST', '/api/deco/poll', REPORT, token2)).status, 401, 'borrado: tendría que registrarse de nuevo');
    assert.equal((await ctx.api('GET', `/api/admin/decos/commands?batch=${many.data.batch}`)).data.length, 1, 'sus órdenes se borran con él');
  });

  test('un revendedor no ve ni controla los TV box', async () => {
    await ctx.api('POST', '/api/admin/admins', { username: 'revende', password: 'revende123', role: 'reseller' });
    const login = await ctx.api('POST', '/api/admin/auth/login', { username: 'revende', password: 'revende123' });
    const h = { headers: { Authorization: `Bearer ${login.data.token}` }, auth: false };
    assert.equal((await ctx.api('GET', '/api/admin/decos', undefined, h)).status, 403);
    assert.equal((await ctx.api('POST', '/api/admin/decos/commands', { agent_ids: [agentId], type: 'reboot' }, h)).status, 403);
  });
});

/* ------------------------------ El agente de verdad (mksh + toybox) ------------------------------ */

function has(bin) {
  return spawnSync('sh', ['-c', `command -v ${bin}`]).status === 0;
}
const canRunAgent = has('mksh') && has('toybox');

/** Carpeta con lo mínimo de un Android: applets de toybox y comandos del sistema simulados. */
function fakeAndroid(dir) {
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const toybox = execFileSync('sh', ['-c', 'command -v toybox']).toString().trim();
  // Lo que el agente puede usar en Android 7: applets de toybox (sin grep ni tr, a propósito) más timeout y dd.
  const applets = ['nc', 'tail', 'head', 'sed', 'cut', 'md5sum', 'wc', 'mkfifo', 'mknod', 'date', 'sleep',
    'cat', 'mv', 'rm', 'mkdir', 'chmod', 'ls', 'df', 'uname', 'printf', 'sync', 'kill', 'cp', 'pwd'];
  for (const a of applets) fs.symlinkSync(toybox, path.join(bin, a));
  for (const a of ['timeout', 'dd']) {
    const found = spawnSync('sh', ['-c', `command -v ${a}`], { encoding: 'utf8' }).stdout.trim();
    if (found) fs.symlinkSync(found, path.join(bin, a));
  }
  fs.symlinkSync(execFileSync('sh', ['-c', 'command -v mksh']).toString().trim(), path.join(bin, 'sh'));
  const stub = (name, body) => {
    fs.writeFileSync(path.join(bin, name), `#!${path.join(bin, 'sh')}\n${body}\n`);
    fs.chmodSync(path.join(bin, name), 0o755);
  };
  stub('getprop', `case $1 in
  ro.serialno) echo TESTSERIAL123 ;; ro.product.manufacturer) echo Allwinner ;; ro.product.model) echo 'TVN 01' ;;
  ro.build.version.release) echo 7.1.2 ;; ro.build.display.id) echo prueba ;; ro.hardware) echo sun8iw7p1 ;;
  ro.product.cpu.abi) echo armeabi-v7a ;; service.adb.tcp.port) echo 5555 ;;
esac`);
  stub('dumpsys', `case $1 in
  activity) echo '  mResumedActivity: ActivityRecord{8b6d0a9 u0 com.niklabs.pp/com.niklabs.perfectplayer.MainActivity t5}' ;;
  power) echo 'Display Power: state=ON' ;;
  wifi) echo 'mWifiInfo SSID: "PTOVISION TORRES", BSSID: 00:11:22:33:44:55, RSSI: -61, Link speed: 65Mbps, Frequency: 2412MHz' ;;
  package) printf '    versionCode=1601 minSdk=16 targetSdk=22\\n    versionName=1.6.0.1\\n' ;;
esac`);
  stub('pm', 'case $1 in list) echo package:com.niklabs.pp ;; install) echo Success ;; esac');
  stub('wm', 'echo "Physical size: 1280x720"');
  stub('ip', 'case $4 in wlan0) echo "    inet 192.168.100.177/24 brd 192.168.100.255 scope global wlan0" ;; esac');
  stub('input', `echo "input $*" >> "${path.join(dir, 'acciones.log')}"`);
  stub('reboot', `echo reboot >> "${path.join(dir, 'acciones.log')}"`);
  stub('mount', 'exit 0');
  return bin;
}

describe('agente real (mksh + toybox)', { skip: canRunAgent ? false : 'faltan mksh o toybox en este equipo' }, () => {
  let dir;
  let env;
  let agentPath;
  let enroll;

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agente-tv-'));
    const bin = fakeAndroid(dir);
    const home = path.join(dir, 'system-pv');
    fs.mkdirSync(home);
    agentPath = path.join(home, 'iptv-agente.sh');
    fs.copyFileSync(AGENT_SRC, agentPath);
    enroll = (await ctx.api('GET', '/api/admin/decos/setup')).data.enroll_token;
    fs.writeFileSync(path.join(home, 'agente.conf'), `PANEL=${ctx.base}\nREGISTRO=${enroll}\n`);
    env = { PATH: bin, IPTV_AGENTE_DATOS: path.join(dir, 'datos'), HOME: dir };
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Asíncrono: el portal de prueba corre en este mismo proceso y tiene que poder responder.
  const run = (args) => new Promise((resolve) => {
    const child = spawn(path.join(path.dirname(agentPath), '..', 'bin', 'sh'), [agentPath, ...args], { env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => child.kill('SIGKILL'), 60000);
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });

  test('los scripts del equipo no tienen errores de sintaxis (mksh)', () => {
    for (const f of ['iptv-agente.sh', 'instalar-agente.sh']) {
      const r = spawnSync('mksh', ['-n', path.resolve(here, '..', 'tvbox', f)], { encoding: 'utf8' });
      assert.equal(r.status, 0, `${f}: ${r.stderr}`);
    }
  });

  test('se registra y reporta estado e inventario', async () => {
    const r = await run(['una-vez']);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /Reporte entregado/);
    const row = await ctx.db('deco_agents').where({ serial: 'TESTSERIAL123' }).first();
    assert.ok(row, 'quedó registrado');
    assert.match(row.uid, /^[0-9a-f]{32}$/);
    assert.equal(row.model, 'TVN 01');
    assert.equal(row.agent_version, '1.0.0');
    const st = JSON.parse(row.status);
    assert.equal(st.app, 'com.niklabs.pp');
    assert.equal(st.screen, 'on');
    assert.ok(st.uptime > 0);
    const inv = JSON.parse(row.inventory);
    assert.deepEqual(inv.packages, [{ package: 'com.niklabs.pp', version: '1.6.0.1', code: 1601 }]);
    assert.equal(inv.props.resolution, '1280x720');
  });

  test('ejecuta una orden y devuelve la salida y el código', async () => {
    const row = await ctx.db('deco_agents').where({ serial: 'TESTSERIAL123' }).first();
    const c = await ctx.api('POST', '/api/admin/decos/commands', { agent_ids: [row.id], type: 'shell', params: { command: 'echo "hola desde el deco"; getprop ro.product.model; exit 4' } });
    const k = await ctx.api('POST', '/api/admin/decos/commands', { agent_ids: [row.id], type: 'key', params: { key: 'home' } });
    const r = await run(['una-vez']);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const done = (await ctx.api('GET', `/api/admin/decos/commands?agent_id=${row.id}`)).data.find((x) => x.id === c.data.commands[0].id);
    assert.equal(done.status, 'failed');
    assert.equal(done.exit_code, 4);
    assert.equal(done.output, 'hola desde el deco\nTVN 01\n');
    await run(['una-vez']);
    const key = (await ctx.api('GET', `/api/admin/decos/commands?agent_id=${row.id}`)).data.find((x) => x.id === k.data.commands[0].id);
    assert.equal(key.status, 'done', JSON.stringify(key));
    assert.match(fs.readFileSync(path.join(dir, 'acciones.log'), 'utf8'), /input keyevent 3/);
  });

  test('baja un archivo binario con su MD5 y se actualiza a sí mismo', async () => {
    const data = crypto.randomBytes(300000);
    const up = await uploadFile(data, 'binario.bin');
    const dest = path.join(dir, 'bajado.bin');
    const r = await run(['bajar', String(up.data.id), up.data.md5, dest]);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.ok(fs.readFileSync(dest).equals(data), 'el archivo llegó idéntico');
    const bad = await run(['bajar', String(up.data.id), '0'.repeat(32), path.join(dir, 'malo.bin')]);
    assert.notEqual(bad.status, 0);
    assert.match(bad.stdout, /llegó dañado/);
    assert.equal(fs.existsSync(path.join(dir, 'malo.bin')), false);

    fs.appendFileSync(agentPath, '\n# copia vieja\n');
    const u = await run(['actualizar']);
    assert.equal(u.status, 0, `${u.stdout}\n${u.stderr}`);
    assert.equal(fs.readFileSync(agentPath, 'utf8'), fs.readFileSync(AGENT_SRC, 'utf8'));
  });
});
