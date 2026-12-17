# Agente de control remoto para TV box

Programa pequeño (un script de `sh`) que se instala en los TV box de la empresa para manejarlos desde el panel:
*Dispositivos → Control remoto*. Con él se ve el estado de cada equipo (en línea, temperatura, memoria, espacio,
Wi-Fi, app en pantalla, apps instaladas) y se le envían órdenes: reiniciar, abrir o cerrar una app, instalar un APK
subido al panel, enviar un archivo, pulsar una tecla del control, ejecutar un comando o actualizar el agente.

## Cómo funciona

- El equipo pregunta al portal cada minuto (`POST /api/deco/poll`): manda su estado y recibe la siguiente orden
  pendiente. **No se abre ningún puerto en el TV box**: si el equipo está detrás de un router, igual funciona.
- Mientras alguien tiene abierta la ficha del equipo en el panel, pregunta cada 5 segundos.
- Solo usa lo que trae Android 7 o más nuevo: `sh` (mksh), `nc` y herramientas de toybox. No necesita curl ni busybox.
- El protocolo es HTTP/1.0 en texto plano `clave=valor` (ver [docs/API.md](../../docs/API.md), sección 4).

## Requisitos

- **Root** (TV box de fábrica `userdebug` o `eng`, o con `su`) y `/system` escribible.
- SELinux permisivo, o una política que permita el dominio `su` del archivo `iptv-agente.rc`.
- El equipo tiene que llegar al portal por la red (cualquier puerto del portal sirve; normalmente el de clientes).

## Instalación

1. En el panel: *Dispositivos → Control remoto → Conectar TV box*. Revisa la dirección del portal que usarán los
   equipos y descarga `agente.conf` (lleva esa dirección y la clave de registro), `iptv-agente.sh`,
   `iptv-agente.rc` e `instalar-agente.sh`.
2. Pon los cuatro archivos en una carpeta llamada `iptv-agente` y, con el equipo conectado por ADB (`adb root`):

   ```bash
   adb push iptv-agente /data/local/tmp/
   adb shell sh /data/local/tmp/iptv-agente/instalar-agente.sh
   ```

   El agente queda corriendo enseguida, sin reiniciar el equipo, y arranca solo en cada encendido.

3. El equipo aparece solo en *Control remoto* (con marca, modelo, IP y apps). Si tiene la app propia instalada,
   se vincula con su ficha de *Dispositivos* y se ve el cliente asignado.

Queda en `/system/iptv-agente/`, así que sigue instalado aunque se restablezca el equipo de fábrica: al volver a
arrancar se registra de nuevo y conserva su ficha (la huella sale del número de serie y la MAC).

Comandos útiles en el equipo:

```sh
sh /system/iptv-agente/iptv-agente.sh una-vez   # un reporte ahora y muestra si llegó al portal
sh /system/iptv-agente/iptv-agente.sh estado    # lo que reportaría (sin enviar nada)
cat /data/local/iptv-agente/agente.log          # registro del agente
```

## Seguridad

- Cada equipo tiene su propio token (se lo da el portal al registrarse con la clave de registro). Desde el panel
  se puede **bloquear** (deja de recibir órdenes) o **quitar** un equipo. Cambiar la clave de registro no afecta a
  los equipos ya registrados.
- Las órdenes las crean solo los administradores (los revendedores no ven esta sección) y todas quedan en el
  *Registro de actividad*, incluido el texto de los comandos manuales.
- El tráfico va por HTTP sin cifrar (el `nc` de Android no hace HTTPS): úsalo dentro de la red de la empresa o por
  una VPN, no por internet abierto.
- Si los equipos tienen la depuración ADB abierta en la red (puerto 5555), cualquiera en la red puede controlarlos
  sin clave. Con el agente instalado ya no hace falta y conviene cerrarla; cómo se hace depende del equipo
  (en muchos está en `service.adb.tcp.port` de `/system/build.prop`). El panel muestra en cada equipo si la tiene
  abierta.

## Quitar el agente

```sh
mount -o rw,remount /system
rm -rf /system/iptv-agente /system/etc/init/iptv-agente.rc
mount -o ro,remount /system
rm -rf /data/local/iptv-agente
reboot
```
