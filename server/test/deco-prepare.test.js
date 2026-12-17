// Preparar un TV box desde el panel: instalar PTOVISION, quitar las otras apps de IPTV y poner la cuenta.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fakeApk } from './apkFixture.js';
import { startTestServer } from './helpers.js';

const PKG = 'com.iptvplayer.app';
const PERFECT = 'com.niklabs.pp';

let ctx;
before(async () => { ctx = await startTestServer(); });
after(async () => ctx.stop());

async function agentReq(method, url, body, token) {
  const res = await fetch(ctx.base + url, {
    method, headers: { 'Content-Type': 'text/plain', Authorization: `Bearer ${token}` }, body,
  });
  return { status: res.status, text: await res.text() };
}
const valor = (text, k) => new RegExp(`^${k}=(.*)$`, 'm').exec(text)?.[1];
const scriptOf = (text) => text.split('\n--\n').slice(1).join('\n--\n');

async function subirVersion({ versionName, versionCode, abi, publicar = true }) {
  const token = (await ctx.api('POST', '/api/admin/auth/login', { username: 'admin', password: 'admin12345' })).data.token;
  const res = await fetch(`${ctx.base}/api/admin/app-releases/upload?name=app.apk`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', Authorization: `Bearer ${token}` },
    body: fakeApk({ pkg: PKG, versionCode, versionName, abis: [abi] }),
  });
  const data = await res.json();
  assert.equal(res.status, 201, JSON.stringify(data));
  if (publicar) await ctx.api('PATCH', `/api/admin/app-releases/${data.release.id}`, { published: true });
  return data;
}

describe('preparar un TV box con PTOVISION', () => {
  let tvToken;
  let agentId;
  let user;

  before(async () => {
    // Aquí se prueba lo que manda el operador; lo automático va en su propio grupo.
    const enroll = (await ctx.api('PUT', '/api/admin/decos/setup', { auto_app: false })).data.enroll_token;
    const r = await agentReq('POST', '/api/deco/register', 'uid=abcdef0123456789\nmodel=TVN 01\n', enroll);
    tvToken = valor(r.text, 'token');
    agentId = Number(valor(r.text, 'id'));
    await agentReq('POST', '/api/deco/poll', `uid=abcdef0123456789\n[inventory]\npackage=${PERFECT}|1.6|1\npackage=${PKG}|1.0.3|1004\npackage=app.smarttube.fdroid|32|1\npackage=com.tvlauncher|1|1\n`, tvToken);
    user = (await ctx.api('POST', '/api/admin/users', { username: 'cliente-box', password: 'clave-secreta-1' })).data;
  });

  test('la ficha propone las otras apps de IPTV y nunca la nuestra ni el menú de inicio', async () => {
    const d = (await ctx.api('GET', `/api/admin/decos/${agentId}`)).data;
    assert.deepEqual(d.removable.map((a) => [a.package, a.iptv]), [[PERFECT, true], ['app.smarttube.fdroid', false]]);
    assert.equal(d.removable[0].name, 'Perfect Player');
    for (const p of [PKG, 'com.tvlauncher', 'x; reboot']) {
      assert.equal((await ctx.api('POST', '/api/admin/decos/commands', { agent_ids: [agentId], type: 'only_ours', params: { packages: [p] } })).status, 400, p);
    }
  });

  test('sin una versión publicada no manda nada al equipo', async () => {
    const r = await ctx.api('POST', `/api/admin/decos/${agentId}/prepare`, { remove: [PERFECT], user_id: user.id });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /publícala/);
    assert.equal((await ctx.api('GET', `/api/admin/decos/${agentId}`)).data.commands.length, 0);
  });

  test('manda las órdenes en fila y la contraseña no aparece en ninguna', async () => {
    await subirVersion({ versionName: '1.2.0', versionCode: 1012, abi: 'armeabi-v7a' });
    await subirVersion({ versionName: '1.2.0', versionCode: 2012, abi: 'arm64-v8a' });
    const r = await ctx.api('POST', `/api/admin/decos/${agentId}/prepare`, { remove: [PERFECT], user_id: user.id });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.deepEqual(r.data.commands.map((c) => c.type), ['install_app', 'send_account', 'only_ours', 'refresh']);
    assert.equal(r.data.commands[1].label, 'Poner la cuenta de cliente-box');
    const guardado = JSON.stringify(await ctx.db('deco_commands').select('*'));
    assert.ok(!guardado.includes('clave-secreta-1'));

    // El equipo puede bajar los APK de esa orden (y solo mientras esté pendiente).
    const p = await agentReq('POST', '/api/deco/poll', 'uid=abcdef0123456789', tvToken);
    assert.equal(valor(p.text, 'type'), 'install_app');
    const ids = r.data.commands[0].params.file_ids;
    assert.equal(ids.length, 2);
    assert.equal((await agentReq('GET', `/api/deco/files/${ids[0]}`, undefined, tvToken)).status, 200);
  });

  test('el código de la orden sirve para activar la app; si se cancela la orden, ya no', async () => {
    const orden = await ctx.db('deco_commands').where({ type: 'send_account' }).first();
    const code = /--es codigo (\d{6})/.exec(orden.script)[1];
    const act = await ctx.api('POST', '/api/client/activate', { code }, { auth: false });
    assert.equal(act.status, 200);
    assert.equal(act.data.user.username, 'cliente-box');

    const otra = await ctx.api('POST', '/api/admin/decos/commands', { agent_ids: [agentId], type: 'send_account', params: { user_id: user.id } });
    assert.equal(otra.data.commands[0].script, undefined, 'el panel no recibe el código');
    const fila = await ctx.db('deco_commands').where({ id: otra.data.commands[0].id }).first();
    await ctx.api('POST', `/api/admin/decos/commands/${fila.id}/cancel`);
    const code2 = /--es codigo (\d{6})/.exec(fila.script)[1];
    assert.equal((await ctx.api('POST', '/api/client/activate', { code: code2 }, { auth: false })).status, 410);
  });

  test('una cuenta suspendida no se manda', async () => {
    await ctx.api('POST', `/api/admin/users/${user.id}/suspend`, { reason: 'mora' });
    const r = await ctx.api('POST', '/api/admin/decos/commands', { agent_ids: [agentId], type: 'send_account', params: { user_id: user.id } });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /suspendido/);
  });
});

describe('mantenimiento automático (nadie acepta nada en el televisor)', () => {
  let token;
  let id;
  const uid = 'uid=auto000000000001\napp_device_id=equipo-auto-1\nscreen=on\n';
  const apps = (codigo, ...otras) => `\n[inventory]\nhardware=amlogic\npackage=${PKG}|x|${codigo}\n${otras.map((p) => `package=${p}|1|1\n`).join('')}`;
  const poll = async (body) => (await agentReq('POST', '/api/deco/poll', uid + body, token)).text;
  const responder = (text, code = 0) => fetch(`${ctx.base}/api/deco/result/${valor(text, 'command')}`, {
    method: 'POST', headers: { 'Content-Type': 'text/plain', Authorization: `Bearer ${token}`, 'X-Exit-Code': String(code) }, body: 'x',
  });
  const aviso = async () => (await (await fetch(`${ctx.base}/api/client/app-update?package=${PKG}&version_code=1013&version_name=1.3.0&abis=armeabi-v7a&device_id=equipo-auto-1`)).json()).update;
  const VIENDO = `app=${PKG}\nuptime=90000`;
  const ENCENDIDO = `app=${PKG}\nuptime=40`;
  let hora;

  before(async () => {
    hora = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Bogota', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
    await subirVersion({ versionName: '1.3.0', versionCode: 1013, abi: 'armeabi-v7a' });
    const setup = (await ctx.api('PUT', '/api/admin/decos/setup', { auto_app: true })).data;
    assert.equal(setup.auto_app, true);
    const r = await agentReq('POST', '/api/deco/register', `${uid}model=Sinergy Digital TV\n`, setup.enroll_token);
    token = valor(r.text, 'token');
    id = Number(valor(r.text, 'id'));
  });

  test('actualiza al encender, luego quita Perfect Player, y no repite', async () => {
    if (hora < 3 || hora >= 5) assert.equal(valor(await poll(VIENDO + apps(1004, PERFECT)), 'command'), undefined, 'no corta el programa');
    let r = await poll(ENCENDIDO + apps(1004, PERFECT));
    assert.equal(valor(r, 'type'), 'install_app');
    assert.equal(await aviso(), false, 'la app no pide nada: la actualiza el agente');
    await responder(r);
    r = await poll(ENCENDIDO);
    assert.equal(valor(r, 'inventory'), '1', 'pide la lista de apps otra vez');
    await new Promise((ok) => { setTimeout(ok, 1100); });
    r = await poll(ENCENDIDO + apps(1013, PERFECT, 'org.xbmc.kodi'));
    assert.equal(valor(r, 'type'), 'only_ours');
    assert.ok(scriptOf(r).includes(PERFECT) && !scriptOf(r).includes('kodi'), 'solo las de IPTV conocidas');
    await responder(r);
    await new Promise((ok) => { setTimeout(ok, 1100); });
    // Una que viene de fábrica queda desactivada pero sigue en la lista: no se insiste.
    assert.equal(valor(await poll(ENCENDIDO + apps(1013, PERFECT)), 'command'), undefined);
    const d = (await ctx.api('GET', `/api/admin/decos/${id}`)).data;
    assert.equal(d.kind.id, 'p281');
    assert.equal(d.display_name, 'Sinergy p281 (Amlogic)');
    assert.ok(d.commands.every((c) => c.created_by === 'automático'));
  });

  test('sin cuenta en la app no quita la otra; en cuanto se la ponen, vuelve a intentarlo', async () => {
    await ctx.db('deco_commands').where({ agent_id: id }).decrement('created_at', 2 * 86400); // lo de antes, hace días
    const tivimate = ENCENDIDO + apps(1013, 'ar.tvplayer.tv');
    const r = await poll(tivimate);
    assert.equal(valor(r, 'type'), 'only_ours');
    await responder(r, 7); // «PTOVISION todavía no tiene una cuenta»
    await new Promise((ok) => { setTimeout(ok, 1100); });
    assert.equal(valor(await poll(tivimate), 'command'), undefined, 'no insiste en bucle');

    const user = (await ctx.api('POST', '/api/admin/users', { username: 'cliente-auto', password: 'clave12345' })).data;
    await ctx.api('POST', '/api/admin/decos/commands', { agent_ids: [id], type: 'send_account', params: { user_id: user.id } });
    const cuenta = await poll(tivimate);
    assert.equal(valor(cuenta, 'type'), 'send_account');
    await responder(cuenta);
    const otra = await poll(tivimate);
    assert.equal(valor(otra, 'type'), 'only_ours');
    await responder(otra);
    await new Promise((ok) => { setTimeout(ok, 1100); });
  });

  test('si la instalación falla no insiste en bucle y la app vuelve a avisar', async () => {
    await subirVersion({ versionName: '1.4.0', versionCode: 1014, abi: 'armeabi-v7a' });
    const r = await poll(ENCENDIDO + apps(1013));
    assert.equal(valor(r, 'type'), 'install_app');
    await responder(r, 1);
    await new Promise((ok) => { setTimeout(ok, 1100); });
    assert.equal(valor(await poll(ENCENDIDO + apps(1013)), 'command'), undefined);
    assert.equal(await aviso(), true);
  });

  test('apagado en los ajustes no hace nada', async () => {
    await ctx.api('PUT', '/api/admin/decos/setup', { auto_app: false });
    await subirVersion({ versionName: '1.5.0', versionCode: 1015, abi: 'armeabi-v7a' });
    assert.equal(valor(await poll(ENCENDIDO + apps(1013, 'ar.tvplayer.tv')), 'command'), undefined);
  });
});

describe('paquetes .bat en el panel', () => {
  const subir = async (kind, buf) => {
    const token = (await ctx.api('POST', '/api/admin/auth/login', { username: 'admin', password: 'admin12345' })).data.token;
    const h = { 'Content-Type': 'application/octet-stream', Authorization: `Bearer ${token}` };
    const r = await fetch(`${ctx.base}/api/admin/decos/packages/${kind}`, { method: 'POST', headers: h, body: buf });
    return { status: r.status, data: await r.json(), h };
  };

  test('se guarda una vez y se descarga con el agente.conf de este portal adentro', async () => {
    const { colaConArchivo, leerIndice } = await import('../src/services/decoPaquetes.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deco-zip-'));
    const file = path.join(dir, 'p.zip');
    let zip = Buffer.alloc(0);
    let ind = { total: 0, inicio: 0, indice: Buffer.alloc(0) };
    for (const [n, c] of [['Deco ñ/OPTIMIZAR.bat', 'echo hola'], ['Deco ñ/deco/agente/instalar-agente.sh', 'echo x']]) {
      zip = Buffer.concat([zip.subarray(0, ind.inicio), colaConArchivo(ind, n, Buffer.from(c))]);
      fs.writeFileSync(file, zip);
      ind = leerIndice(file);
    }
    assert.equal((await subir('otro', zip)).status, 404);
    assert.equal((await subir('tvn01', Buffer.from('no es un zip'))).status, 400);
    const ok = await subir('tvn01', zip);
    assert.equal(ok.status, 201, JSON.stringify(ok.data));
    assert.deepEqual(ok.data.map((x) => [x.id, x.size]), [['tvn01', zip.length], ['p281', null]]);

    const setup = (await ctx.api('PUT', '/api/admin/decos/setup', { agent_url: 'http://10.0.0.5:9200' })).data;
    const res = await fetch(`${ctx.base}/api/admin/decos/packages/tvn01/download`, { headers: ok.h });
    const bajado = Buffer.from(await res.arrayBuffer());
    assert.equal(Number(res.headers.get('content-length')), bajado.length);
    fs.writeFileSync(file, bajado);
    assert.deepEqual(leerIndice(file).nombres, ['Deco ñ/OPTIMIZAR.bat', 'Deco ñ/deco/agente/instalar-agente.sh', 'Deco ñ/deco/agente/agente.conf']);
    assert.ok(bajado.includes(`REGISTRO=${setup.enroll_token}`));
    const py = spawnSync('python', ['-I', '-c', 'import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print(len(z.namelist()))', file], { encoding: 'utf8' });
    if (py.status !== null && !py.error) assert.equal(py.stdout.trim(), '3', py.stderr);
    assert.equal((await subir('tvn01', bajado)).status, 400, 'con la clave adentro no se guarda');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

/* ------------------------------ Los guiones, con un Android de mentira ------------------------------ */

const shell = ['mksh', 'sh'].find((s) => spawnSync(s, ['-c', 'exit 0']).status === 0);

describe('guiones del equipo', { skip: shell ? false : 'no hay sh en este equipo' }, () => {
  let dir;
  const u = (p) => p.replace(/\\/g, '/');
  const en = (...p) => path.join(dir, ...p);

  /** Corre el guion con /system, /data y los comandos de Android cambiados por los de la carpeta de prueba. */
  function correr(script) {
    const real = script.replaceAll('/system/', `${u(dir)}/system/`).replaceAll('[ -d /system/pv ]', `[ -d ${u(dir)}/system/pv ]`)
      .replaceAll('/data/', `${u(dir)}/data/`).replaceAll('remount /system', 'remount /s').replaceAll('remount,rw /system', 'remount,rw /s')
      .replaceAll('remount,ro /system', 'remount,ro /s').replaceAll('sleep 4', ':');
    const falsos = `
D=${u(dir)}
getprop() { [ "$1" = ro.product.cpu.abilist ] && echo armeabi-v7a,armeabi; }
mount() { :; }
sync() { :; }
dumpsys() { [ -f "$D/apps/$2" ] && echo "    versionCode=$(cat "$D/apps/$2") minSdk=24"; }
appops() { echo "appops $*" >> "$D/am.log"; }
settings() { echo "settings $*" >> "$D/am.log"; }
cmd() { echo "cmd $*" >> "$D/am.log"; }
pm() {
  case $1 in
    path) [ -f "$D/apps/$2" ] ;;
    install) echo 1012 > "$D/apps/${PKG}"; echo Success ;;
    uninstall) [ -f "$D/fabrica/$2" ] && return 1; rm -f "$D/apps/$2" ;;
    disable-user) echo "$4" >> "$D/desactivadas" ;;
    list) [ -f "$D/desactivadas" ] && sed 's/^/package:/' "$D/desactivadas" ;;
  esac
}
am() {
  echo "am $*" >> "$D/am.log"
  case "$*" in *"--es codigo"*) [ -f "$D/respuesta" ] && cp "$D/respuesta" "$D/data/data/${PKG}/shared_prefs/FlutterSharedPreferences.xml" ;; esac
  return 0
}
AGENTE="$D/agente"
`;
    fs.writeFileSync(en('orden.sh'), falsos + real);
    const r = spawnSync(shell, [u(en('orden.sh'))], { encoding: 'utf8', timeout: 60_000 });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  }

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deco-guion-'));
    for (const d of ['apps', 'fabrica', 'system/pv/apks', 'system/bin', `data/data/${PKG}/shared_prefs`, 'data/data/com.tvlauncher/shared_prefs', 'data/local/tmp']) {
      fs.mkdirSync(en(d), { recursive: true });
    }
    // «bajar ID MD5 DESTINO» del agente: deja un APK con el contenido esperado.
    fs.writeFileSync(en('agente'), 'printf nuevo > "$4"\n');
    fs.writeFileSync(en(`apps/${PKG}`), '4\n');
    fs.writeFileSync(en(`apps/${PERFECT}`), '60100\n');
    fs.writeFileSync(en('apps/ru.iptvremote.android.iptv.pro'), '1\n');
    fs.writeFileSync(en('fabrica/ru.iptvremote.android.iptv.pro'), '');
    fs.writeFileSync(en('system/pv/apks/portal.apk'), 'viejo');
    fs.writeFileSync(en('system/pv/apks/perfectplayer.apk'), 'x');
    fs.writeFileSync(en('system/pv/pv_provisionar.sh'), `inst ${PERFECT} perfectplayer.apk\ninst ${PKG} portal.apk\n`);
    fs.writeFileSync(en('system/bin/pv_optim.sh'), `if pm path ${PERFECT}; then\n  am start -n ${PERFECT}/com.niklabs.perfectplayer.MainActivity\nfi\n`);
    const menu = `<string name="apps_order">${PERFECT}&#30;${PKG}&#30;app.smarttube.fdroid</string>\n`;
    fs.writeFileSync(en('system/pv/selected_apps.xml'), menu);
    fs.writeFileSync(en('data/data/com.tvlauncher/shared_prefs/selected_apps.xml'), menu);
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('optimizar: frena las de segundo plano que estén y compila la nuestra', async () => {
    const { optimizeScript } = await import('../src/services/decoPtovision.js');
    fs.writeFileSync(en('apps/org.xbmc.kodi'), '1\n');
    const r = correr(optimizeScript());
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /org\.xbmc\.kodi: ya no trabaja/);
    assert.doesNotMatch(r.out, /netflix/);
    const log = fs.readFileSync(en('am.log'), 'utf8');
    assert.match(log, /settings put global wifi_scan_always_enabled 0/);
    assert.match(log, /cmd package compile -m speed com\.iptvplayer\.app/);
    fs.rmSync(en('apps/org.xbmc.kodi'));
  });

  test('con la app vieja avisa en vez de mandar la cuenta a la nada', async () => {
    const { sendAccountScript } = await import('../src/services/decoPtovision.js');
    const r = correr(sendAccountScript('123456'));
    assert.equal(r.code, 4, r.out);
    assert.match(r.out, /instala primero la 1\.2\.0/);
  });

  test('instala la de su arquitectura, renueva la copia del sistema y la segunda vez no repite', async () => {
    const { installAppScript } = await import('../src/services/decoPtovision.js');
    const files = [
      { id: 7, abi: 'arm64-v8a', md5: 'no', version_code: 2012 },
      { id: 8, abi: 'armeabi-v7a', md5: '', version_code: 1012 },
    ];
    const { createHash } = await import('node:crypto');
    files[1].md5 = createHash('md5').update('nuevo').digest('hex');
    const r = correr(installAppScript(files, '1.2.0'));
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /PTOVISION 1\.2\.0 instalada/);
    assert.equal(fs.readFileSync(en('system/pv/apks/portal.apk'), 'utf8'), 'nuevo');
    assert.match(correr(installAppScript(files, '1.2.0')).out, /al día/);
  });

  const ajustes = (cuentas) => fs.writeFileSync(
    en(`data/data/${PKG}/shared_prefs/FlutterSharedPreferences.xml`),
    `<map>\n    <string name="flutter.settings_live_format">ts</string>\n${cuentas === null ? '' : `    <string name="flutter.profiles">${cuentas}</string>\n`}</map>\n`,
  );
  const UNA_CUENTA = '[{&quot;id&quot;:&quot;1&quot;,&quot;name&quot;:&quot;x&quot;}]';

  test('si nuestra app no tiene cuenta, no quita nada: el cliente se quedaría sin canales', async () => {
    const { onlyOursScript } = await import('../src/services/decoPtovision.js');
    for (const cuentas of [null, '[]']) {
      ajustes(cuentas);
      const r = correr(onlyOursScript([PERFECT]));
      assert.equal(r.code, 7, r.out);
      assert.match(r.out, /todavía no tiene una cuenta/);
      assert.ok(fs.existsSync(en(`apps/${PERFECT}`)));
    }
  });

  test('quita Perfect Player, desactiva la de fábrica y cambia lo que abre al encender', async () => {
    const { onlyOursScript } = await import('../src/services/decoPtovision.js');
    ajustes(UNA_CUENTA);
    const r = correr(onlyOursScript([PERFECT, 'ru.iptvremote.android.iptv.pro', 'ar.tvplayer.tv']));
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /com\.niklabs\.pp: quitada/);
    assert.match(r.out, /iptv\.pro: viene con el equipo, quedó desactivada/);
    assert.match(r.out, /ar\.tvplayer\.tv: no estaba/);
    assert.equal(fs.readFileSync(en('system/pv/pv_provisionar.sh'), 'utf8'), `inst ${PKG} portal.apk\n`);
    const alEncender = fs.readFileSync(en('system/bin/pv_optim.sh'), 'utf8');
    assert.ok(!alEncender.includes('niklabs'), alEncender);
    assert.match(alEncender, /am start -n com\.iptvplayer\.app\/com\.iptvplayer\.iptv_player\.MainActivity/);
    for (const f of ['system/pv/selected_apps.xml', 'data/data/com.tvlauncher/shared_prefs/selected_apps.xml']) {
      assert.equal(fs.readFileSync(en(f), 'utf8'), `<string name="apps_order">${PKG}&#30;app.smarttube.fdroid</string>\n`);
    }
    assert.ok(!fs.existsSync(en('system/pv/apks/perfectplayer.apk')));
  });

  test('si nuestra app no está, no quita nada', async () => {
    const { onlyOursScript } = await import('../src/services/decoPtovision.js');
    fs.renameSync(en(`apps/${PKG}`), en('guardada'));
    fs.writeFileSync(en('apps/ar.tvplayer.tv'), '1');
    const r = correr(onlyOursScript(['ar.tvplayer.tv']));
    fs.renameSync(en('guardada'), en(`apps/${PKG}`));
    assert.equal(r.code, 3, r.out);
    assert.ok(fs.existsSync(en('apps/ar.tvplayer.tv')));
  });

  test('la cuenta: dice si quedó puesta o por qué no', async () => {
    const { sendAccountScript } = await import('../src/services/decoPtovision.js');
    const responder = (v) => fs.writeFileSync(en('respuesta'), `<map>\n    <string name="flutter.cuenta_remota">${v}</string>\n</map>\n`);
    responder('123456|ok|cliente-box');
    const bien = correr(sendAccountScript('123456'));
    assert.equal(bien.code, 0, bien.out);
    assert.match(bien.out, /Cuenta puesta: cliente-box/);
    responder('123456|error|Ese código ya venció');
    const mal = correr(sendAccountScript('123456'));
    assert.equal(mal.code, 5);
    assert.match(mal.out, /ya venció/);
    assert.equal(correr(sendAccountScript('654321')).code, 6, 'la respuesta de otro código no cuenta');
  });
});
