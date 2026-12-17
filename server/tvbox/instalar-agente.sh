#!/system/bin/sh
# Instala el agente del Portal IPTV en un TV box Android con root (Android 7 o más nuevo).
#
#   adb push iptv-agente /data/local/tmp/           (carpeta con este script, iptv-agente.sh,
#                                                    iptv-agente.rc y agente.conf del panel)
#   adb shell sh /data/local/tmp/iptv-agente/instalar-agente.sh
#
# Deja el agente en /system/iptv-agente (sigue ahí aunque se restablezca el equipo) y el servicio en
# /system/etc/init/iptv-agente.rc, que arranca solo en cada encendido.
ORIGEN=${0%/*}
DEST=/system/iptv-agente

if [ "$(id -u)" != 0 ]; then
  echo 'Hace falta root: conéctate con "adb root" o ejecuta este script con su.'
  exit 1
fi
for f in iptv-agente.sh iptv-agente.rc agente.conf; do
  if [ ! -s "$ORIGEN/$f" ]; then
    echo "Falta $f junto a este script (agente.conf se descarga del panel: Dispositivos → Control remoto → Conectar TV box)."
    exit 1
  fi
done
if ! sh -n "$ORIGEN/iptv-agente.sh"; then
  echo 'iptv-agente.sh está dañado (error de sintaxis).'
  exit 1
fi

if ! mount -o rw,remount /system 2>/dev/null && ! mount -o remount,rw /system 2>/dev/null; then
  echo 'No se pudo escribir en /system (¿equipo sin root completo o con verificación del sistema?).'
  exit 1
fi
mkdir -p "$DEST" \
  && cp "$ORIGEN/iptv-agente.sh" "$DEST/iptv-agente.sh" \
  && cp "$ORIGEN/agente.conf" "$DEST/agente.conf" \
  && cp "$ORIGEN/iptv-agente.rc" /system/etc/init/iptv-agente.rc \
  && chmod 755 "$DEST" "$DEST/iptv-agente.sh" \
  && chmod 600 "$DEST/agente.conf" \
  && chmod 644 /system/etc/init/iptv-agente.rc
c=$?
command -v restorecon >/dev/null 2>&1 && restorecon -R "$DEST" /system/etc/init/iptv-agente.rc 2>/dev/null
sync
mount -o ro,remount /system 2>/dev/null || mount -o remount,ro /system 2>/dev/null
if [ $c != 0 ]; then
  echo 'No se pudieron copiar los archivos.'
  exit 1
fi

echo 'Agente instalado. Probando la conexión con el panel…'
sh "$DEST/iptv-agente.sh" una-vez
# Arranca ya, sin reiniciar el equipo: el servicio lo seguirá arrancando en cada encendido y el agente no deja
# correr dos copias. Queda suelto de esta sesión de ADB (sin entrada ni salida, ignorando el cierre).
( trap '' HUP; exec sh "$DEST/iptv-agente.sh" </dev/null >/dev/null 2>&1 ) &
sleep 1
echo 'El agente quedó corriendo; no hace falta reiniciar el equipo.'
exit 0
