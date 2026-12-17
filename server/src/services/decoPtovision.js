// Dejar un TV box listo para el cliente desde el panel: instalar nuestra app, quitar las otras apps de
// IPTV y ponerle la cuenta. Son tres órdenes del agente que se pueden mandar sueltas o encadenadas
// («Preparar equipo»), en ese orden: la nuestra, la cuenta y, solo si quedó con cuenta, se quitan las demás.
import { db } from '../db/index.js';
import { userStatus } from '../lib/access.js';
import { HttpError, int } from '../lib/util.js';

/** Id de la app en Android. No cambia aunque cambie el nombre visible: así las actualizaciones se instalan encima. */
export const OWN_PACKAGE = 'com.iptvplayer.app';
const OWN_ACTIVITY = `${OWN_PACKAGE}/com.iptvplayer.iptv_player.MainActivity`;

/** Primera compilación (versionCode sin el prefijo de arquitectura) que sabe recibir la cuenta: la 1.2.0. */
export const MIN_ACCOUNT_BUILD = 12;
export const MIN_ACCOUNT_VERSION = '1.2.0';

/** Apps de IPTV ajenas más comunes: el panel las propone marcadas. Las demás se listan sin marcar. */
export const OTHER_IPTV = {
  'com.niklabs.pp': 'Perfect Player',
  'ru.iptvremote.android.iptv': 'IPTV',
  'ru.iptvremote.android.iptv.pro': 'IPTV Pro',
  'com.nst.iptvsmarterstvbox': 'IPTV Smarters Pro',
  'ar.tvplayer.tv': 'TiviMate',
  'com.gsetech.smartiptv2': 'GSE Smart IPTV',
  'com.nathnetwork.xciptv': 'XCIPTV Player',
};

/** Apps que se instalan aparte y no son de IPTV, para que el panel les ponga nombre. */
const CONOCIDAS = {
  [OWN_PACKAGE]: 'PTOVISION',
  'app.smarttube.fdroid': 'SmartTube (YouTube)',
  'io.gh.reisxd.tizentube.cobalt': 'TizenTube (YouTube)',
  'com.netflix.mediaclient': 'Netflix',
  'com.tvlauncher': 'Menú de inicio',
};
/** Sin estas el equipo queda sin nuestra app o sin menú de inicio. */
const NO_QUITAR = new Set([OWN_PACKAGE, 'com.tvlauncher']);

/** Apps instaladas que se pueden quitar, con las de IPTV conocidas señaladas. */
export function removableApps(packages = []) {
  return packages
    .map((p) => (typeof p === 'string' ? { package: p, version: '' } : p))
    .filter((p) => !NO_QUITAR.has(p.package))
    .map((p) => ({
      package: p.package,
      name: OTHER_IPTV[p.package] || CONOCIDAS[p.package] || null,
      version: p.version || '',
      iptv: p.package in OTHER_IPTV,
    }))
    .sort((a, b) => Number(b.iptv) - Number(a.iptv) || a.package.localeCompare(b.package));
}

export function validateRemovable(list, pkgRe) {
  const out = [...new Set((Array.isArray(list) ? list : []).map((p) => String(p || '').trim()))].filter(Boolean);
  if (!out.length) throw new HttpError(400, 'Elige qué apps quitar');
  if (out.length > 30) throw new HttpError(400, 'Máximo 30 apps por vez');
  for (const p of out) {
    if (!pkgRe.test(p) || p.length > 128) throw new HttpError(400, `Nombre de paquete no válido: ${p}`);
    if (NO_QUITAR.has(p)) throw new HttpError(400, `${CONOCIDAS[p]} no se puede quitar desde aquí`);
  }
  return out;
}

/** Cliente al que se le pone la cuenta: debe existir y estar activo (si no, el código no serviría). */
export async function activeUser(userId) {
  const user = await db('users').where({ id: int(userId, 0) }).first();
  if (!user) throw new HttpError(400, 'Elige el cliente');
  const estado = userStatus(user);
  if (estado !== 'active') {
    throw new HttpError(400, `${user.username} ${estado === 'suspended' ? 'está suspendido' : 'no tiene la cuenta activa'}: reactívalo antes de mandarle la cuenta al equipo`);
  }
  return user;
}

/* ------------------------------------ Qué equipo es ------------------------------------ */

/** Modelos para los que hay paquete de instalación; `hardware` es ro.hardware. */
export const MODELOS = [
  { id: 'tvn01', label: 'TVN 01 (Allwinner H3)', es: (m, h) => h === 'sun8iw7p1' || m === 'TVN 01' },
  { id: 'p281', label: 'Sinergy p281 (Amlogic)', es: (m, h, b) => m === 'Sinergy Digital TV' || (h === 'amlogic' && /^p281\b/.test(b)) },
];

/** Tipo de TV box conocido ({ id, label }) o null si es otro modelo. */
export function tipoDeDeco({ model = '', hardware = '', build = '' }) {
  const m = MODELOS.find((x) => x.es(model || '', hardware || '', build || ''));
  return m ? { id: m.id, label: m.label } : null;
}

/* ------------------------------------ Mantenimiento automático ------------------------------------ */

const ENCENDIDO_RECIENTE = 15 * 60;

/**
 * ¿Se puede tocar la app sin cortarle el programa al cliente? Recién encendido, con la pantalla apagada,
 * en el menú de inicio o de madrugada (de 3 a 5).
 */
export function momentoLibre(status, hora) {
  return status.screen === 'off'
    || (status.uptime !== null && status.uptime !== undefined && status.uptime < ENCENDIDO_RECIENTE)
    || status.app === 'com.tvlauncher'
    || (hora >= 3 && hora < 5);
}

/** Qué le falta al equipo para quedar al día y solo con nuestra app: { type, params } o null. */
export function tareaAutomatica({ packages, latestCode, yaQuitadas = [] }) {
  const nuestra = packages.find((p) => p.package === OWN_PACKAGE);
  if (latestCode && (!nuestra || Number(nuestra.code || 0) % 1000 < latestCode % 1000)) return { type: 'install_app', params: {} };
  if (!nuestra) return null;
  const otras = packages.map((p) => p.package).filter((p) => p in OTHER_IPTV && !yaQuitadas.includes(p));
  return otras.length ? { type: 'only_ours', params: { packages: otras } } : null;
}

/* ------------------------------------ Scripts para el equipo ------------------------------------ */

// Solo herramientas que trae cualquier Android 7 (sh, sed, cut…), como el agente: sin grep ni tr.
const VERSION_INSTALADA = [
  `p=${OWN_PACKAGE}`,
  'v=$(dumpsys package "$p" 2>/dev/null | sed -n \'s/.*versionCode=\\([0-9]*\\).*/\\1/p\' | head -n 1)',
];
const ABRIR_SISTEMA = 'mount -o rw,remount /system 2>/dev/null || mount -o remount,rw /system 2>/dev/null';
const CERRAR_SISTEMA = 'sync; mount -o ro,remount /system 2>/dev/null || mount -o remount,ro /system 2>/dev/null';

/**
 * Instala o actualiza nuestra app con el APK de la arquitectura del equipo. Los decos preparados con el
 * paquete del técnico guardan otra copia en /system/pv (la que se reinstala si los restablecen de
 * fábrica): también se renueva, para que no vuelvan a una versión vieja.
 */
export function installAppScript(files, versionName) {
  const build = Math.max(...files.map((f) => f.version_code % 1000));
  return [
    ...VERSION_INSTALADA,
    'abis=$(getprop ro.product.cpu.abilist); [ -n "$abis" ] || abis=$(getprop ro.product.cpu.abi)',
    'id=""',
    'for a in $(echo "$abis" | sed "s/,/ /g") universal; do',
    '  case $a in',
    ...files.map((f) => `    ${f.abi}) id=${f.id}; md5=${f.md5} ;;`),
    '  esac',
    '  [ -n "$id" ] && break',
    'done',
    '[ -n "$id" ] || { echo "No hay un APK para este equipo ($abis)"; exit 2; }',
    'copia=/system/pv/apks/portal.apk',
    'al_dia() { [ ! -f "$copia" ] || [ "$(md5sum "$copia" | cut -d" " -f1)" = "$md5" ]; }',
    `if [ -n "$v" ] && [ $((v % 1000)) -ge ${build} ] && al_dia; then echo "Ya tiene PTOVISION al día (compilación $v)"; exit 0; fi`,
    'f=/data/local/tmp/ptovision.apk',
    'enpantalla=$(dumpsys activity activities 2>/dev/null | sed -n "s/.*mResumedActivity: ActivityRecord{[^ ]* [^ ]* \\([^ /]*\\)\\/.*/\\1/p" | head -n 1)',
    'sh "$AGENTE" bajar "$id" "$md5" "$f" || exit 2',
    'chmod 644 "$f"; c=0',
    `if [ -z "$v" ] || [ $((v % 1000)) -lt ${build} ]; then pm install -r "$f"; c=$?; fi`,
    'pm path "$p" >/dev/null 2>&1 || c=3',
    // En Android 10 o más nuevo la app pediría estos permisos en la pantalla: se dan aquí.
    'for o in SYSTEM_ALERT_WINDOW REQUEST_INSTALL_PACKAGES; do appops set "$p" $o allow >/dev/null 2>&1; done',
    'if [ $c = 0 ] && ! al_dia; then',
    `  ${ABRIR_SISTEMA}`,
    '  cat "$f" > "$copia"',
    '  al_dia && echo "Copia para restablecer de fábrica: al día" || { rm -f "$copia"; echo "Aviso: no cupo la copia para restablecer de fábrica"; }',
    `  ${CERRAR_SISTEMA}`,
    'fi',
    'rm -f "$f"',
    // Al actualizarla Android la cierra: si el cliente la estaba viendo, se vuelve a abrir.
    `[ $c = 0 ] && [ "$enpantalla" = "$p" ] && am start -n ${OWN_ACTIVITY} >/dev/null 2>&1`,
    `[ $c = 0 ] && echo "PTOVISION ${versionName} instalada" || echo "No se pudo instalar PTOVISION"`,
    'exit $c',
  ].join('\n');
}

/**
 * Quita otras apps. Nunca antes de comprobar que la nuestra está puesta y con una cuenta: el cliente no
 * puede quedar sin TV.
 * Si una viene con el sistema y no se deja desinstalar, se desactiva. En los decos preparados con el
 * paquete del técnico además se cambia lo que se abre al encender, porque abrían Perfect Player y lo
 * reinstalaban al restablecer de fábrica.
 */
export function onlyOursScript(packages) {
  const quitaPerfect = packages.includes('com.niklabs.pp');
  return [
    `p=${OWN_PACKAGE}`,
    'pm path "$p" >/dev/null 2>&1 || { echo "PTOVISION no está instalada: no se quitó nada"; exit 3; }',
    // Las cuentas de la app son una lista JSON en sus ajustes; sin ninguna queda vacía o no está.
    'cuenta=$(sed -n \'s/.*name="flutter\\.profiles">\\[{.*/si/p\' "/data/data/$p/shared_prefs/FlutterSharedPreferences.xml" 2>/dev/null | head -n 1)',
    '[ -n "$cuenta" ] || { echo "PTOVISION todavía no tiene una cuenta: no se quitó nada, para no dejar al cliente sin canales. Mándale primero la cuenta."; exit 7; }',
    'c=0',
    `for q in ${packages.join(' ')}; do`,
    '  if ! pm path "$q" >/dev/null 2>&1; then echo "$q: no estaba"; continue; fi',
    '  am force-stop "$q" 2>/dev/null',
    '  pm uninstall "$q" >/dev/null 2>&1',
    '  if ! pm path "$q" >/dev/null 2>&1; then echo "$q: quitada"; continue; fi',
    '  pm disable-user --user 0 "$q" >/dev/null 2>&1',
    '  if [ -n "$(pm list packages -d 2>/dev/null | sed -n "/^package:$q\\$/p")" ]; then echo "$q: viene con el equipo, quedó desactivada"',
    '  else echo "$q: no se pudo quitar"; c=1; fi',
    'done',
    ...(quitaPerfect ? [
      'if [ -d /system/pv ]; then',
      `  ${ABRIR_SISTEMA}`,
      '  t=/data/local/tmp/pv-cambio',
      '  cambiar() { [ -f "$1" ] && sed "$2" "$1" > "$t" && [ -s "$t" ] && cat "$t" > "$1"; rm -f "$t"; }',
      '  cambiar /system/pv/pv_provisionar.sh "/^inst com\\.niklabs\\.pp /d"',
      `  cambiar /system/bin/pv_optim.sh "s#com\\.niklabs\\.pp/com\\.niklabs\\.perfectplayer\\.MainActivity#${OWN_ACTIVITY}#; s#com\\.niklabs\\.pp#${OWN_PACKAGE}#g"`,
      '  cambiar /system/pv/selected_apps.xml "s/com\\.niklabs\\.pp&#30;//"',
      '  rm -f /system/pv/apks/perfectplayer.apk',
      `  ${CERRAR_SISTEMA}`,
      '  m=/data/data/com.tvlauncher/shared_prefs/selected_apps.xml',
      '  [ -f "$m" ] && am force-stop com.tvlauncher && cambiar "$m" "s/com\\.niklabs\\.pp&#30;//"',
      '  echo "Al encender se abrirá PTOVISION"',
      'fi',
    ] : []),
    `am start -n ${OWN_ACTIVITY} >/dev/null 2>&1`,
    'exit $c',
  ].join('\n');
}

/** Apps que suelen quedarse trabajando sin que nadie las use. Se pueden seguir abriendo. */
const SIN_SEGUNDO_PLANO = [
  'cm.aptoidetv.pt', 'com.android.chrome', 'org.mozilla.firefox', 'org.xbmc.kodi', 'com.android.morpheustv',
  'com.google.android.youtube.tvkids', 'com.netflix.mediaclient',
];

/**
 * Libera memoria y procesador. Todo se puede deshacer y no quita ninguna app. Lo usan la orden del panel
 * y el paquete del técnico.
 */
export function optimizeScript() {
  return [
    'enpantalla=$(dumpsys activity activities 2>/dev/null | sed -n "s/.*mResumedActivity: ActivityRecord{[^ ]* [^ ]* \\([^ /]*\\)\\/.*/\\1/p" | head -n 1)',
    `for q in ${SIN_SEGUNDO_PLANO.join(' ')}; do`,
    '  pm path "$q" >/dev/null 2>&1 || continue',
    '  appops set "$q" RUN_IN_BACKGROUND ignore >/dev/null 2>&1 && echo "$q: ya no trabaja en segundo plano"',
    '  [ "$q" = "$enpantalla" ] || am force-stop "$q" 2>/dev/null',
    'done',
    '# no buscar redes Wi-Fi ni Bluetooth todo el tiempo; sin animaciones',
    'for k in wifi_scan_always_enabled ble_scan_always_enabled window_animation_scale transition_animation_scale animator_duration_scale; do',
    '  settings put global $k 0',
    'done',
    '# si queda menos de 1 GB, borra los archivos temporales de las apps',
    'pm trim-caches 1G >/dev/null 2>&1',
    '# deja compiladas las apps que mas se usan, para que abran mas rapido',
    `for q in ${OWN_PACKAGE} com.tvlauncher app.smarttube.fdroid io.gh.reisxd.tizentube.cobalt; do`,
    '  pm path "$q" >/dev/null 2>&1 && cmd package compile -m speed "$q" >/dev/null 2>&1',
    'done',
    'echo "Equipo optimizado"',
  ].join('\n');
}

/**
 * Abre la app con un código de activación y espera a que ella cuente si quedó la cuenta. La orden solo
 * lleva el código (un uso, vence): ni el usuario ni la contraseña pasan por aquí.
 */
export function sendAccountScript(code) {
  return [
    ...VERSION_INSTALADA,
    '[ -n "$v" ] || { echo "PTOVISION no está instalada en este equipo"; exit 3; }',
    `[ $((v % 1000)) -ge ${MIN_ACCOUNT_BUILD} ] || { echo "La app de este equipo es vieja para recibir la cuenta: instala primero la ${MIN_ACCOUNT_VERSION} o más nueva"; exit 4; }`,
    `am start -n ${OWN_ACTIVITY} --es codigo ${code} >/dev/null 2>&1`,
    'i=0',
    'while [ $i -lt 45 ]; do',
    '  sleep 4',
    '  r=$(sed -n \'s/.*name="flutter\\.cuenta_remota">\\([^<]*\\)<.*/\\1/p\' "/data/data/$p/shared_prefs/FlutterSharedPreferences.xml" 2>/dev/null | tail -n 1)',
    '  case $r in',
    // [|] y no | a secas: en el sh de Android (mksh) un | suelto en el patrón es «o» y se comía todo el texto.
    `    "${code}|ok|"*) echo "Cuenta puesta: \${r##*[|]}"; exit 0 ;;`,
    `    "${code}|error|"*) echo "La app no pudo poner la cuenta: \${r##*[|]}"; exit 5 ;;`,
    '  esac',
    '  i=$((i + 1))',
    'done',
    'echo "La app se abrió pero no confirmó la cuenta. Revisa que el equipo tenga internet y vuelve a enviarla."',
    'exit 6',
  ].join('\n');
}
