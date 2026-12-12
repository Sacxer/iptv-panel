#!/system/bin/sh
# Agente de control remoto del Portal IPTV para TV box Android con root.
#
# Corre como servicio del sistema (ver iptv-agente.rc) y consulta al portal cada cierto tiempo:
# reporta su estado y recoge la siguiente orden pendiente. Nunca abre un puerto en el equipo.
# Solo usa lo que trae Android: sh (mksh), nc y las herramientas de toybox. Sin curl, sin busybox.
#
# Archivos: este script y agente.conf (PANEL=http://ip:puerto y REGISTRO=clave) en la misma carpeta;
# el token propio del equipo y los temporales en /data/local/iptv-agente.
#
# Uso:
#   sh iptv-agente.sh                      bucle principal (lo arranca el servicio)
#   sh iptv-agente.sh una-vez              un solo reporte (para probar)
#   sh iptv-agente.sh estado               muestra lo que se reportaría, sin enviar nada
#   sh iptv-agente.sh bajar ID MD5 DESTINO descarga un archivo del portal y comprueba su MD5
#   sh iptv-agente.sh actualizar           reemplaza este script por la versión del portal
IPTV_AGENTE_VERSION=1.0.0

case $0 in
  /*) AGENTE=$0 ;;
  *) AGENTE=$(pwd)/$0 ;;
esac
DIR=${AGENTE%/*}
DATOS=${IPTV_AGENTE_DATOS:-/data/local/iptv-agente}
APPS_PROPIAS=${IPTV_AGENTE_APPS:-com.iptvplayer.app}
HTTP_TIEMPO=90
CR=$(printf '\r')

mkdir -p "$DATOS/trabajo" 2>/dev/null
chmod 700 "$DATOS" 2>/dev/null
T=$DATOS/trabajo/$$
mkdir -p "$T"
trap 'rm -rf "$T"' EXIT
trap '' PIPE

# Solo se usan herramientas que trae cualquier Android 7 o más nuevo; si falta timeout, un vigilante
# en segundo plano corta lo que se demore de más.
if command -v timeout >/dev/null 2>&1; then
  con_tiempo() { timeout "$@"; }
else
  con_tiempo() {
    _s=$1
    shift
    "$@" &
    _cp=$!
    ( sleep "$_s"; kill "$_cp" 2>/dev/null ) &
    _wd=$!
    wait "$_cp"
    _rc=$?
    kill "$_wd" 2>/dev/null
    return $_rc
  }
fi

# Algunos TV box (Amlogic con Android 7, por ejemplo) no traen el comando `nc` suelto: viene dentro de
# toybox o de busybox. Se busca una vez y se usa esa forma en todas las peticiones.
if command -v nc >/dev/null 2>&1; then
  NC='nc'
elif command -v toybox >/dev/null 2>&1 && toybox 2>/dev/null | tr ' ' '\n' 2>/dev/null | grep -qx nc; then
  NC='toybox nc'
elif command -v busybox >/dev/null 2>&1 && busybox 2>/dev/null | tr ' ,' '\n\n' 2>/dev/null | grep -qx nc; then
  NC='busybox nc'
else
  NC=''
fi

# Tamaño de un archivo en bytes.
bytes() { echo $(($(wc -c < "$1" 2>/dev/null || echo 0))); }

registro() {
  f=$DATOS/agente.log
  if [ -f "$f" ] && [ "$(bytes "$f")" -gt 200000 ]; then mv -f "$f" "$f.1"; fi
  printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >> "$f"
}

# Valor de "clave=valor" en un archivo (la última vez que aparece).
valor() { sed -n "s/^$1=//p" "$2" 2>/dev/null | tail -n 1 | sed "s/$CR\$//"; }

numero() { case $1 in ''|*[!0-9]*) echo "$2" ;; *) echo "$1" ;; esac; }

leer_conf() {
  PANEL=''
  REGISTRO=''
  for c in "$DIR/agente.conf" "$DATOS/agente.conf"; do
    [ -r "$c" ] || continue
    v=$(valor PANEL "$c"); [ -n "$v" ] && PANEL=$v
    v=$(valor REGISTRO "$c"); [ -n "$v" ] && REGISTRO=$v
  done
  PANEL=${PANEL%/}
  hp=${PANEL#http://}
  hp=${hp%%/*}
  PANEL_HOSTPORT=$hp
  PANEL_HOST=${hp%:*}
  PANEL_PUERTO=${hp##*:}
  [ "$PANEL_PUERTO" = "$hp" ] && PANEL_PUERTO=80
}

token() { cat "$DATOS/token" 2>/dev/null; }

# ---------------------------------------------------------------------------------------------
# HTTP/1.0 con nc. La petición se escribe por una tubería con nombre que se cierra solo cuando
# nc termina: así nc no corta la conexión antes de recibir la respuesta.
# http METODO RUTA ARCHIVO_CUERPO|'' TOKEN ARCHIVO_RESPUESTA [CABECERA_EXTRA] → deja HTTP_STATUS
# ---------------------------------------------------------------------------------------------
http() {
  _largo=0
  [ -n "$3" ] && _largo=$(bytes "$3")
  rm -f "$T/fifo"
  [ -n "$NC" ] || { HTTP_STATUS=000; return 1; }
  mkfifo "$T/fifo" 2>/dev/null || mknod "$T/fifo" p 2>/dev/null || { HTTP_STATUS=000; return 1; }
  con_tiempo "$HTTP_TIEMPO" $NC -w 15 "$PANEL_HOST" "$PANEL_PUERTO" < "$T/fifo" > "$5" 2>/dev/null &
  _pid=$!
  exec 3> "$T/fifo"
  printf '%s %s HTTP/1.0\r\nHost: %s\r\nUser-Agent: iptv-agente/%s\r\nAuthorization: Bearer %s\r\nContent-Type: text/plain\r\nContent-Length: %s\r\nConnection: close\r\n' \
    "$1" "$2" "$PANEL_HOSTPORT" "$IPTV_AGENTE_VERSION" "$4" "$_largo" >&3 2>/dev/null
  [ -n "$6" ] && printf '%s\r\n' "$6" >&3 2>/dev/null
  printf '\r\n' >&3 2>/dev/null
  [ -n "$3" ] && cat "$3" >&3 2>/dev/null
  wait "$_pid"
  exec 3>&-
  rm -f "$T/fifo"
  HTTP_STATUS=$(head -n 1 "$5" 2>/dev/null | cut -d' ' -f2)
  case $HTTP_STATUS in [1-5][0-9][0-9]) ;; *) HTTP_STATUS=000 ;; esac
}

# Bytes de la cabecera HTTP (hasta la línea vacía, incluida).
largo_cabecera() {
  _n=0
  while IFS= read -r _l; do
    _n=$((_n + ${#_l} + 1))
    if [ "$_l" = "$CR" ] || [ -z "$_l" ]; then break; fi
  done < "$1"
  echo "$_n"
}

# Cuerpo de una respuesta de texto (sin la cabecera).
cuerpo_texto() { sed "s/$CR\$//" "$1" | sed '1,/^$/d'; }

# Cuerpo binario de una respuesta → archivo destino.
cuerpo_binario() {
  _hl=$(largo_cabecera "$1")
  tail -c +$((_hl + 1)) "$1" > "$2" 2>/dev/null
}

# ---------------------------------------------------------------------------------------------
# Datos del equipo
# ---------------------------------------------------------------------------------------------
huella() {
  if [ -s "$DATOS/uid" ]; then cat "$DATOS/uid"; return; fi
  s=$(getprop ro.serialno)
  case $s in ''|unknown|0123456789ABCDEF|0000000000000000) s='' ;; esac
  e=$(cat /sys/class/net/eth0/address 2>/dev/null)
  w=$(cat /sys/class/net/wlan0/address 2>/dev/null)
  if [ -n "$s$e" ]; then
    u=$(printf '%s|%s' "$s" "$e" | md5sum | cut -c1-32)
  elif [ -n "$w" ]; then
    u=$(printf 'w|%s' "$w" | md5sum | cut -c1-32)
  else
    u=$(sed 's/-//g' /proc/sys/kernel/random/uuid 2>/dev/null | cut -c1-32)
  fi
  echo "$u" > "$DATOS/uid"
  echo "$u"
}

mac_principal() {
  m=$(cat /sys/class/net/eth0/address 2>/dev/null)
  [ -z "$m" ] && m=$(cat /sys/class/net/wlan0/address 2>/dev/null)
  echo "$m"
}

temperatura() {
  _m=0
  for _f in /sys/class/thermal/thermal_zone*/temp; do
    [ -r "$_f" ] || continue
    _v=$(cat "$_f" 2>/dev/null)
    case $_v in ''|*[!0-9]*) continue ;; esac
    [ "$_v" -gt 1000 ] && _v=$((_v / 1000))
    [ "$_v" -gt "$_m" ] && _m=$_v
  done
  [ "$_m" -gt 0 ] && echo "$_m"
}

mem() { sed -n "s/^$1: *\([0-9]*\).*/\1/p" /proc/meminfo | head -n 1; }

espacio() {
  # df en KB: total y disponible
  _l=$(df "$1" 2>/dev/null | tail -n 1 | sed 's/  */ /g')
  _t=$(echo "$_l" | cut -d' ' -f2)
  _d=$(echo "$_l" | cut -d' ' -f4)
  case $_t in ''|*[!0-9]*) return ;; esac
  case $_d in ''|*[!0-9]*) return ;; esac
  printf '%s_total=%s\n%s_free=%s\n' "$2" "$_t" "$2" "$_d"
}

ip_de() { ip -4 addr show "$1" 2>/dev/null | sed -n 's/.*inet \([0-9.]*\)\/.*/\1/p' | head -n 1; }

app_en_pantalla() {
  dumpsys activity activities 2>/dev/null \
    | sed -n 's/.*mResumedActivity: ActivityRecord{[^ ]* [^ ]* \([^ /]*\)\/.*/\1/p' | head -n 1
}

pantalla() {
  case $(dumpsys power 2>/dev/null | sed -n 's/.*Display Power: state=//p' | head -n 1) in
    ON*) echo on ;;
    OFF*) echo off ;;
  esac
}

WIFI_CACHE=''
WIFI_VUELTA=0
wifi_info() {
  # dumpsys wifi es pesado: se consulta una de cada 5 vueltas.
  WIFI_VUELTA=$((WIFI_VUELTA + 1))
  if [ -z "$WIFI_CACHE" ] || [ "$WIFI_VUELTA" -ge 5 ]; then
    WIFI_VUELTA=0
    _w=$(dumpsys wifi 2>/dev/null | sed -n '/mWifiInfo/p' | head -n 1)
    _ssid=$(echo "$_w" | sed -n 's/.*SSID: \(.*\), BSSID.*/\1/p' | sed 's/["|]//g')
    _rssi=$(echo "$_w" | sed -n 's/.*RSSI: \(-*[0-9]*\).*/\1/p')
    _vel=$(echo "$_w" | sed -n 's/.*Link speed: \([0-9]*\).*/\1/p')
    WIFI_CACHE="$_ssid|$_rssi|$_vel"
  fi
  echo "$WIFI_CACHE"
}

id_app_propia() {
  for _p in $APPS_PROPIAS; do
    _x=$(sed -n 's/.*name="flutter.device_id">\([^<]*\)<.*/\1/p' "/data/data/$_p/shared_prefs/FlutterSharedPreferences.xml" 2>/dev/null | head -n 1)
    [ -n "$_x" ] && { echo "$_x"; return; }
  done
}

identidad() {
  printf 'uid=%s\nversion=%s\n' "$(huella)" "$IPTV_AGENTE_VERSION"
  printf 'brand=%s\nmodel=%s\nandroid=%s\n' "$(getprop ro.product.manufacturer)" "$(getprop ro.product.model)" "$(getprop ro.build.version.release)"
  printf 'serial=%s\nmac=%s\n' "$(getprop ro.serialno)" "$(mac_principal)"
}

estado() {
  printf 'uid=%s\nversion=%s\n' "$(huella)" "$IPTV_AGENTE_VERSION"
  printf 'uptime=%s\n' "$(cut -d. -f1 /proc/uptime)"
  printf 'temp=%s\n' "$(temperatura)"
  printf 'load=%s\n' "$(cut -d' ' -f1 /proc/loadavg)"
  _mt=$(mem MemTotal)
  _ma=$(mem MemAvailable)
  [ -z "$_ma" ] && _ma=$(( $(numero "$(mem MemFree)" 0) + $(numero "$(mem Cached)" 0) ))
  printf 'ram_total=%s\nram_free=%s\n' "$_mt" "$_ma"
  espacio /data data
  _sl=$(df /system 2>/dev/null | tail -n 1 | sed 's/  */ /g' | cut -d' ' -f4)
  printf 'system_free=%s\n' "$(numero "$_sl" '')"
  printf 'app=%s\nscreen=%s\n' "$(app_en_pantalla)" "$(pantalla)"
  _ip=$(ip_de eth0)
  if [ -n "$_ip" ]; then
    printf 'network=ethernet\nip=%s\n' "$_ip"
  else
    _ip=$(ip_de wlan0)
    [ -n "$_ip" ] && printf 'network=wifi\nip=%s\nwifi=%s\n' "$_ip" "$(wifi_info)"
  fi
  printf 'adb_port=%s\n' "$(getprop service.adb.tcp.port)"
  _id=$(id_app_propia)
  [ -n "$_id" ] && printf 'app_device_id=%s\n' "$_id"
}

inventario() {
  echo '[inventory]'
  printf 'brand=%s\nmodel=%s\n' "$(getprop ro.product.manufacturer)" "$(getprop ro.product.model)"
  printf 'android=%s\nbuild=%s\n' "$(getprop ro.build.version.release)" "$(getprop ro.build.display.id)"
  printf 'hardware=%s\nabi=%s\n' "$(getprop ro.hardware)" "$(getprop ro.product.cpu.abi)"
  printf 'resolution=%s\nkernel=%s\n' "$(wm size 2>/dev/null | sed -n 's/.*: //p' | tail -n 1)" "$(uname -r)"
  printf 'mac_eth=%s\nmac_wifi=%s\n' "$(cat /sys/class/net/eth0/address 2>/dev/null)" "$(cat /sys/class/net/wlan0/address 2>/dev/null)"
  pm list packages -3 2>/dev/null | sed -n "s/^package:\([^$CR]*\).*/\1/p" | while read -r _p; do
    [ -n "$_p" ] || continue
    dumpsys package "$_p" 2>/dev/null > "$T/pkg"
    _v=$(sed -n 's/^ *versionName=//p' "$T/pkg" | head -n 1)
    _c=$(sed -n 's/^ *versionCode=\([0-9]*\).*/\1/p' "$T/pkg" | head -n 1)
    printf 'package=%s|%s|%s\n' "$_p" "$_v" "$_c"
  done
  rm -f "$T/pkg"
}

# ---------------------------------------------------------------------------------------------
# Conversación con el portal
# ---------------------------------------------------------------------------------------------
registrar() {
  _ip=$(ip_de eth0)
  [ -z "$_ip" ] && _ip=$(ip_de wlan0)
  { identidad; printf 'ip=%s\n' "$_ip"; } > "$T/cuerpo"
  http POST /api/deco/register "$T/cuerpo" "$REGISTRO" "$T/resp"
  if [ "$HTTP_STATUS" != 200 ]; then
    registro "registro rechazado (HTTP $HTTP_STATUS)"
    return 1
  fi
  cuerpo_texto "$T/resp" > "$T/r"
  _tk=$(valor token "$T/r")
  [ -n "$_tk" ] || return 1
  echo "$_tk" > "$DATOS/token"
  chmod 600 "$DATOS/token"
  valor id "$T/r" > "$DATOS/id"
  registro "registrado en $PANEL como equipo $(cat "$DATOS/id")"
  return 0
}

resultado() { # ID CODIGO ARCHIVO_SALIDA
  _i=0
  while [ $_i -lt 3 ]; do
    http POST "/api/deco/result/$1" "$3" "$(token)" "$T/resp_res" "X-Exit-Code: $2"
    if [ "$HTTP_STATUS" = 200 ] || [ "$HTTP_STATUS" = 404 ]; then return 0; fi
    _i=$((_i + 1))
    sleep 5
  done
  registro "no se pudo entregar el resultado de la orden $1 (HTTP $HTTP_STATUS)"
}

ejecutar_orden() { # ID TIPO TIEMPO (el script ya está en $T/orden.sh)
  _id=$1
  _tipo=$2
  _tiempo=$(numero "$3" 120)
  registro "orden $_id ($_tipo)"
  if [ "$_tipo" = reboot ]; then
    echo 'Reiniciando el equipo…' > "$T/salida"
    resultado "$_id" 0 "$T/salida"
    sync
    sleep 1
    reboot
    sleep 60
    exit 0
  fi
  AGENTE=$AGENTE DATOS=$DATOS con_tiempo "$_tiempo" sh "$T/orden.sh" > "$T/salida" 2>&1 < /dev/null
  _codigo=$?
  [ "$_codigo" = 124 ] && echo "(se detuvo: pasaron los $_tiempo s de tiempo máximo)" >> "$T/salida"
  if [ "$(bytes "$T/salida")" -gt 65536 ]; then
    dd if="$T/salida" of="$T/salida.c" bs=1024 count=64 2>/dev/null || head -c 65536 "$T/salida" > "$T/salida.c"
    mv -f "$T/salida.c" "$T/salida"
    printf '\n… (salida recortada en el equipo)\n' >> "$T/salida"
  fi
  resultado "$_id" "$_codigo" "$T/salida"
  if [ "$_tipo" = update_agent ] && [ "$_codigo" = 0 ]; then
    registro 'agente actualizado: se reinicia'
    rm -rf "$T"
    exec sh "$AGENTE"
  fi
}

# Un reporte. Devuelve 0 si habló con el portal; deja INTERVALO, PEDIR_INVENTARIO y ORDEN.
reportar() {
  ORDEN=''
  if [ ! -s "$DATOS/token" ]; then
    registrar || return 1
    PEDIR_INVENTARIO=1
  fi
  estado > "$T/cuerpo"
  [ "$PEDIR_INVENTARIO" = 1 ] && inventario >> "$T/cuerpo"
  http POST /api/deco/poll "$T/cuerpo" "$(token)" "$T/resp"
  case $HTTP_STATUS in
    200) ;;
    401) registro 'el portal ya no reconoce este equipo: se registra de nuevo'; rm -f "$DATOS/token"; return 1 ;;
    403) registro 'equipo bloqueado en el portal'; INTERVALO=600; return 1 ;;
    *) return 1 ;;
  esac
  PEDIR_INVENTARIO=0
  cuerpo_texto "$T/resp" > "$T/r"
  sed '/^--$/,$d' "$T/r" > "$T/meta"
  INTERVALO=$(numero "$(valor interval "$T/meta")" 60)
  [ "$(valor inventory "$T/meta")" = 1 ] && PEDIR_INVENTARIO=1
  ORDEN=$(numero "$(valor command "$T/meta")" '')
  if [ -n "$ORDEN" ]; then
    sed '1,/^--$/d' "$T/r" > "$T/orden.sh"
    ORDEN_TIPO=$(valor type "$T/meta")
    ORDEN_TIEMPO=$(valor timeout "$T/meta")
  fi
  return 0
}

principal() {
  # Una sola copia a la vez (tras actualizarse, el agente se relanza con el mismo pid).
  _otro=$(cat "$DATOS/pid" 2>/dev/null)
  if [ -n "$_otro" ] && [ "$_otro" != "$$" ] && kill -0 "$_otro" 2>/dev/null \
    && [ -n "$(sed -n '/iptv-agente/p' "/proc/$_otro/cmdline" 2>/dev/null)" ]; then
    echo "El agente ya está corriendo (pid $_otro)"
    exit 0
  fi
  echo $$ > "$DATOS/pid"
  registro "inicia el agente $IPTV_AGENTE_VERSION"
  PEDIR_INVENTARIO=1
  fallos=0
  while true; do
    leer_conf
    if [ -z "$PANEL" ] || [ -z "$PANEL_HOST" ]; then
      sleep 300
      continue
    fi
    if reportar; then
      fallos=0
      if [ -n "$ORDEN" ]; then
        ejecutar_orden "$ORDEN" "$ORDEN_TIPO" "$ORDEN_TIEMPO"
        continue # consulta enseguida por si hay más órdenes
      fi
      sleep "$INTERVALO"
    else
      fallos=$((fallos + 1))
      _espera=$((fallos * 15))
      [ $_espera -gt 300 ] && _espera=300
      [ -n "$INTERVALO" ] && [ "$INTERVALO" -gt "$_espera" ] && _espera=$INTERVALO
      sleep "$_espera"
    fi
  done
}

bajar() { # ID MD5 DESTINO
  leer_conf
  case $1 in ''|*[!0-9]*) echo 'Falta el número del archivo'; return 2 ;; esac
  [ -n "$3" ] || { echo 'Falta el destino'; return 2; }
  HTTP_TIEMPO=1800 # archivos grandes por Wi-Fi
  http GET "/api/deco/files/$1" '' "$(token)" "$T/descarga"
  if [ "$HTTP_STATUS" != 200 ]; then
    echo "No se pudo descargar el archivo $1 (HTTP $HTTP_STATUS)"
    rm -f "$T/descarga"
    return 1
  fi
  mkdir -p "${3%/*}" 2>/dev/null
  cuerpo_binario "$T/descarga" "$3.parte"
  _md5=$(md5sum "$3.parte" | cut -d' ' -f1)
  if [ "$_md5" != "$2" ]; then
    # Respaldo sin tail -c: copia saltando la cabecera en bloques de su mismo tamaño.
    _hl=$(largo_cabecera "$T/descarga")
    dd if="$T/descarga" of="$3.parte" bs="$_hl" skip=1 2>/dev/null
    _md5=$(md5sum "$3.parte" | cut -d' ' -f1)
  fi
  rm -f "$T/descarga"
  if [ "$_md5" != "$2" ]; then
    echo "El archivo llegó dañado (MD5 $_md5, se esperaba $2)"
    rm -f "$3.parte"
    return 1
  fi
  mv -f "$3.parte" "$3"
  echo "Descargado: $3 ($(bytes "$3") bytes, MD5 correcto)"
}

actualizar() {
  leer_conf
  _tk=$(token)
  [ -n "$_tk" ] || _tk=$REGISTRO
  http GET /api/deco/agent.sh '' "$_tk" "$T/nuevo"
  if [ "$HTTP_STATUS" != 200 ]; then
    echo "No se pudo bajar el agente (HTTP $HTTP_STATUS)"
    return 1
  fi
  cuerpo_binario "$T/nuevo" "$T/nuevo.sh"
  if [ -z "$(head -n 1 "$T/nuevo.sh" | sed -n '/^#!/p')" ] || [ -z "$(valor IPTV_AGENTE_VERSION "$T/nuevo.sh")" ]; then
    echo 'La respuesta no parece el agente; no se cambió nada'
    return 1
  fi
  if ! sh -n "$T/nuevo.sh" 2>/dev/null; then
    echo 'El agente nuevo tiene errores de sintaxis; no se cambió nada'
    return 1
  fi
  _nueva=$(valor IPTV_AGENTE_VERSION "$T/nuevo.sh")
  case $DIR in /system/*) mount -o rw,remount /system 2>/dev/null || mount -o remount,rw /system 2>/dev/null ;; esac
  cp "$T/nuevo.sh" "$AGENTE.nuevo" && chmod 755 "$AGENTE.nuevo" && mv -f "$AGENTE.nuevo" "$AGENTE"
  _c=$?
  case $DIR in /system/*) mount -o ro,remount /system 2>/dev/null || mount -o remount,ro /system 2>/dev/null ;; esac
  if [ $_c = 0 ]; then
    echo "Agente actualizado: $IPTV_AGENTE_VERSION -> $_nueva"
  else
    echo 'No se pudo escribir el agente nuevo'
  fi
  return $_c
}

case $1 in
  '') principal ;;
  una-vez)
    leer_conf
    [ -n "$PANEL_HOST" ] || { echo "Falta PANEL en $DIR/agente.conf"; exit 1; }
    PEDIR_INVENTARIO=1
    if reportar; then
      echo "Reporte entregado a $PANEL (equipo $(cat "$DATOS/id" 2>/dev/null)). Próxima consulta en $INTERVALO s."
      [ -n "$ORDEN" ] && ejecutar_orden "$ORDEN" "$ORDEN_TIPO" "$ORDEN_TIEMPO"
      exit 0
    fi
    if [ -z "$NC" ]; then
      echo "Este equipo no trae nc (ni suelto, ni en toybox o busybox): el agente no puede hablar con el panel."
    else
      echo "No se pudo hablar con $PANEL (HTTP $HTTP_STATUS)"
    fi
    exit 1
    ;;
  estado) estado; inventario ;;
  bajar) shift; bajar "$@" ;;
  actualizar) actualizar ;;
  *) echo "Uso: sh $AGENTE [una-vez|estado|bajar ID MD5 DESTINO|actualizar]"; exit 2 ;;
esac
