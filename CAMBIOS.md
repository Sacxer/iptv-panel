# Cambios del panel IPTV

Cada versión nueva del panel se anota aquí. El panel instalado la muestra en *Versión y actualizaciones* cuando
hay una más nueva en GitHub. Para actualizar un servidor:
`curl -fsSL https://raw.githubusercontent.com/Sacxer/iptv-panel/main/install.sh | sudo bash`
(hace un backup y conserva todos los datos).

## 1.14.3 · 2026-12-17

- **Conectar TV box** ya no marca «La instalación en el equipo falló» cuando el agente sí quedó instalado: en algunos
  Sinergy, adb termina con error aunque todo salió bien. Ahora se juzga por lo que dice el instalador, y al terminar
  sigue con la limpieza y el cierre de la depuración. El aviso final ya no dice que los equipos se reinician.
- **Poner la cuenta** ya muestra el usuario que quedó («Cuenta puesta: …» salía vacío en los TV box).
- **Imagen de PTOVISION**: si el equipo trae un primer logo de fábrica distinto, el resultado lo dice (ese logo se deja
  y solo cambia el video de arranque).

## 1.14.2 · 2026-12-17

- **Conexiones por dispositivo**: en cada equipo se elige cuántos canales puede ver a la vez (al agregarlo o al
  editarlo). Si no se elige, usa las del cliente, como hasta ahora. Con **Ninguna** queda bloqueado y no puede ver.
  El total del cliente sigue siendo el tope: un equipo con 2 en un cliente de 1 solo ve uno. La ficha del cliente
  muestra cuántas usa cada equipo (p. ej. «1/2 conexiones»).
- **Conectar TV box ya no reinicia el equipo**: el agente queda corriendo apenas se instala, así que el cliente no ve
  apagarse el televisor. Si se pidió cerrar la depuración, se cierra sin reiniciar.
- En *Clientes*, el usuario va en su propia columna, con su botón de copiar. Si el cliente no tiene nombre, el usuario
  hace de nombre.

## 1.14.1 · 2026-12-17

- **Dónde está cada TV box.** No tienen GPS, pero el panel sabe desde qué IP se conectan y WispHub dice de qué casa es
  cada IP. En Dispositivos y en la ficha del cliente sale si el equipo está **en la casa del cliente**, **en la casa de
  otro cliente** (con enlace al mapa si WispHub tiene las coordenadas de esa casa) o **fuera de su red**.
- **Aviso «Cambió de casa»** cuando un TV box, Smart TV o decodificador aparece en otra casa o fuera de la red. Se cierra
  solo cuando vuelve. Los celulares y tabletas no avisan, porque se mueven todo el tiempo.
- **Cambiar de cliente.** Para pasar el TV box de un cliente que se retiró a otro: lo del cliente anterior deja de servir
  (su lista cambia de contraseña, o se crea un código nuevo), y si el equipo tiene el agente se le pone la cuenta nueva
  sin ir a la casa.
- **Optimizar y poner la imagen de PTOVISION por la red**, sin ir a la casa: lo mismo que el .bat del técnico (logo y video
  de arranque, fondo del menú, YouTube para TV y la optimización en cada encendido). Está en *Control remoto*, al preparar
  un equipo y en *Buscar TV box*. **Solo en Sinergy p281 y TVN 01**: el panel revisa el modelo antes de enviar y a los
  demás no les manda nada; el equipo lo vuelve a revisar antes de bajar los archivos, y el logo solo se cambia si encuentra
  el de fábrica. Usa el paquete del técnico de ese modelo subido en *Paquetes*.
- **Buscar TV box** también revisa las casas de los clientes de WispHub por la IP que tienen allá, aunque nunca hayan puesto
  una cuenta. Si el cliente está unido a una cuenta, el TV box encontrado queda en Dispositivos con su dueño.
- Los clientes de WispHub que no tienen cuenta salen con su nombre y la marca «WispHub, sin cuenta».

## 1.14.0 · 2026-12-16

- **Agregar un dispositivo eligiendo cómo se conecta**, desde la ficha del cliente o desde *Dispositivos*:
  - **Código**: para la app PTOVISION. Cada equipo tiene el suyo, y al usarlo se llenan solos la marca, el modelo y la versión.
  - **Lista M3U o usuario**: para TiviMate, Smarters y otras. Cada equipo recibe su propia lista y contraseña, así se sabe
    cuál es aunque la app no lo diga, y borrarlo no afecta a los demás del cliente.
  - **MAC**: se registra la MAC y PTOVISION entra sola. Solo funciona dentro de la red y con la app 1.3.0 o más nueva.
- **La información de los TV box llega a Dispositivos.** La marca, el modelo, la serie y la MAC que informan el agente y la
  búsqueda en los clientes ahora completan el dispositivo del cliente. Antes solo se veían en *Control remoto*. Si en la
  casa hay varios y no se sabe cuál es, se registra aparte.
- Se reconocen mejor los TV box que se hacían pasar por tabletas, y las apps IPTV, IPTV Pro y M3U IPTV.
- **Comparar cuentas**: «Coinciden» se separa en **sin unir** y **ya unidas**, con un botón para unirlas todas de una vez.
- Botón para **copiar el nombre del cliente** en la lista de clientes, en su ficha y al comparar.

## 1.13.0 · 2026-12-16

- **Comparar las cuentas con WispHub.** En *Migración WispHub → Comparar cuentas* se ve de qué cliente es cada cuenta
  y cuáles sobran: repetidas, de clientes retirados, en uso sin dueño conocido y nunca usadas. También salen los
  clientes de WispHub que no tienen cuenta. Cada lista se puede descargar para Excel.
- Se reconocen por cédula, por el número de la cuenta (si está escrito en algún dato de WispHub) y por la **IP** desde
  la que se conectan. Si las señales no coinciden no se adivina: la cuenta queda «Por revisar».
- Comparar solo mira: no corta, no vincula y no borra a nadie. Desde la lista se pueden unir las que coinciden
  (completa nombre, cédula y teléfono sin pisar lo escrito) o deshabilitar las que sobran, que se pueden habilitar otra vez.
- **Sincronizar solo los clientes reconocidos.** La sincronización con WispHub une las cuentas que reconoce sin dudas (por
  cédula, número o IP), les pone nombre, cédula y teléfono, y deja a los demás como están: **ya no crea cuentas nuevas**.
  Viene encendido; se cambia en *Conexión*. Una cuenta que se usa desde dos casas queda «Por revisar».
- En modo de cortes «Manual», el botón de sincronizar ya no viene marcado para aplicar suspensiones.
- **Ficha del cliente.** Al tocar un cliente se abre su página con sus datos, la suscripción, las acciones, sus
  dispositivos, lo que ve y el registro de lo que se ha hecho con su cuenta.
- El panel guarda desde qué IP se conecta cada cliente (un año) y qué canales abre (90 días).

## 1.12.0 · 2026-12-16

- **Buscar TV box en todos los clientes.** En *Dispositivos → Control remoto → Buscar TV box*, el panel prueba la casa
  de cada cliente que se conectó en los últimos 3 días y muestra los TV box a los que se puede entrar: de quién es, qué
  modelo y qué apps de IPTV tiene. Solo mira; en cada uno hay un botón «Opciones» para instalar PTOVISION, quitar otras
  apps y poner la cuenta, que ya viene propuesta. También lista los clientes a los que no se puede entrar.
- Al instalar en varios a la vez, cada equipo recibe la cuenta de su propio cliente.
- **Corregido: nadie se queda sin canales.** Las otras apps (TiviMate, Perfect Player…) ya no se quitan mientras
  PTOVISION no tenga una cuenta puesta. Primero se instala, después se pone la cuenta y al final se quitan.
- La depuración del TV box se cierra al terminar solo si el agente ya habló con el panel, para no perder el acceso.

## 1.11.0 · 2026-12-16

- **Preparar un TV box a distancia.** En *Dispositivos → Control remoto*, «Preparar con PTOVISION» instala o
  actualiza la app, quita las otras apps de IPTV (Perfect Player y otras conocidas vienen marcadas) y pone la
  cuenta del cliente: la app entra sola, sin escribir nada en el televisor.
- **Lo mismo desde «Instalar por red».** Al buscar equipos se ve qué apps tiene cada uno, y lo que se elija queda
  en fila para cuando el equipo encienda con el agente.
- La cuenta viaja como código de activación de un solo uso: ni el usuario ni la contraseña quedan en las órdenes.
  Si se cancela la orden, el código deja de servir.
- Las otras apps solo se quitan si PTOVISION quedó instalada.
- **Todo solo, sin aceptar nada en el televisor.** Los TV box con agente instalan la última versión publicada y quitan
  Perfect Player y las demás apps de IPTV conocidas. Se hace al encender, con la pantalla apagada o de madrugada, para
  no cortar el programa. Viene encendido; se apaga en *Control remoto → Conectar TV box*.
- **Los paquetes .bat del técnico se descargan del panel**, uno por modelo y ya con la clave de registro adentro.
- Orden nueva «Optimizar el equipo»: frena las apps que trabajan sin usarse, quita animaciones y búsquedas de Wi-Fi.
- El panel reconoce el modelo: TVN 01 (Allwinner H3) y Sinergy p281 (Amlogic).
- La app se llama **PTOVISION** (necesita la app 1.2.0 para recibir la cuenta a distancia).

## App 1.2.0

- La app se llama PTOVISION. Se instala encima de la anterior y conserva las cuentas.
- Recibe la cuenta del cliente desde el panel o desde el instalador del técnico.

## 1.10.2 · 2026-12-16

- **Panel con estilo de vidrio suave.** Tarjetas, menús, ventanas y barras translúcidas sobre un fondo con luz de
  color, en tema oscuro y claro, en computador y celular. Los colores del texto se ajustaron para que se lean
  bien sobre el vidrio.
- Si el equipo pide menos transparencia (ajuste de accesibilidad) o el navegador no admite el desenfoque, los
  fondos salen más sólidos. No cambia ninguna función del panel.

## 1.10.1 · 2026-12-12

- El chip de video de Intel no decodifica MPEG-2 y solo admite calidad fija. Ahora el canal se
  decodifica en el procesador (en SD cuesta poquísimo) y el chip hace lo caro, que es encodear.
- Ajuste nuevo: la calidad con el chip de video (24 por defecto; menos número, mejor imagen).
- El instalador mete al usuario del portal en los grupos `render` y `video`: sin eso no puede abrir
  el chip de video.

## 1.10.0 · 2026-12-12

- Canales en MPEG-2: nuevo modo **«Relé + pasar a H.264»**. Los aparatos Android no traen decodificador de
  MPEG-2, así que en TiviMate o IPTV Smarters esos canales solo daban audio con la pantalla en negro. Ahora el
  portal los convierte con el chip de video del servidor, una sola vez por canal y solo mientras alguien los ve.
- Lo que ya viene en H.264 no se convierte: se reempaqueta como flujo continuo, lo que además hace que una lista
  HLS llegue como TS a cualquier app y que la conexión se cuente exacta.
- Si ffmpeg falla o se llena el tope de canales a la vez, el canal se entrega como antes: nunca queda en negro.
- Ajustes nuevos: con qué convertir (chip de video o procesador), el dispositivo, la calidad y el tope de canales.

## 1.9.0 · 2026-12-12

- **Códigos de activación.** En *Clientes → Datos de acceso* se genera un **código de seis dígitos**: el cliente lo escribe en la app y queda conectado, sin teclear la dirección del servidor, ni el usuario, ni la contraseña. Sirve una sola vez, vence (72 horas de fábrica), se puede anular, y queda anotado a qué equipo y MAC se canjeó. Generar uno nuevo anula el anterior sin usar, y nadie puede probar códigos a lo bestia: diez intentos errados por dirección y queda bloqueada un rato.

## App 1.1.0

- **Activar con el código y nada más.** La app trae adentro la dirección del portal, así que la pantalla de inicio pide solo los seis dígitos. Si el portal atiende en varios puertos, los prueba en orden hasta dar con el suyo (y si en uno de ellos contesta otro programa, sigue con el siguiente). Queda la opción «Configurar a mano» para quien la necesite.
- Los dígitos se escriben con el control del televisor como en el resto de la app (OK abre el teclado), y el mensaje que sale en pantalla es el del portal: «ese código ya se usó», «ya venció», «el servicio está suspendido».

## 1.8.0 · 2026-12-12

- **Canales siempre encendidos.** El portal puede mantener prendida su copia de los canales que elijas, aunque en ese momento nadie los esté viendo: el cliente que entra arranca al instante, sin esperar a que el proveedor responda, y el proveedor ve una sola conexión estable en vez de decenas que se abren y se cierran. Se marca canal por canal («Siempre encendido» en el modo de entrega Relé) o se deja que el panel escoja solo **los más vistos**. En *Ajustes → Transmisión* se ponen el tope de canales, los días de historial y el horario (por ejemplo, solo de 6 de la tarde a medianoche), porque un canal mantenido encendido gasta ancho de banda las 24 horas. Si el canal no responde o no manda video continuo, no se insiste: se suelta y se reintenta media hora después.
- **El panel sabe qué canales se ven más.** Se cuentan las reproducciones por hora, con lo que *Ajustes* muestra el listado de los más vistos de los últimos días y cuáles se pueden mantener encendidos.
- **Relé compartido a la vista.** Nueva tarjeta en *Ajustes* con lo que está pasando ahora: qué canales se reparten, cuánta gente los ve, cuántos Mbps entran de internet, cuántos se reparten y cuántos se ahorran.

## 1.7.2 · 2026-12-12

- **Las apps viejas vuelven a cargar la lista.** El portal ya contesta `panel_api.php`, la petición «de una sola vez» de XtreamUI con la que algunas apps y decodificadores piden la cuenta, las categorías y todos los canales juntos (Perfect Player, Smarters antiguos). Antes respondía «no encontrado» y esos clientes se quedaban con la lista vacía. Va por el mismo guardado del catálogo, así que no cuesta trabajo extra al servidor.
- **Guía de programación.** Se puede cargar una guía XMLTV, emparejarla sola con los canales por nombre y armarla; el cliente ve «ahora» y «a continuación».
- **Zona horaria.** Quedó en la del operador, para que los vencimientos y la guía no salgan corridos.

## 1.7.1 · 2026-12-12

- **Un equipo, un registro.** Hasta ahora, si la ONU del cliente le cambiaba la IP, o si el mismo aparato entraba por la app y por la API Xtream, el panel lo anotaba dos veces y le gastaba dos conexiones (de ahí los «límite alcanzado» sin motivo). Ahora la app manda su MAC y el portal reconoce el equipo por ella: la misma MAC es el mismo aparato, cambie de IP o reinstalen la app. Los registros repetidos de un aparato se unen solos, y en *Dispositivos → Duplicados* aparece «Misma MAC» como motivo.
- **Las conexiones se cuentan por equipo, no por IP.** Un cliente con una sola conexión ya no se queda por fuera cuando su equipo cambia de dirección en mitad de la película.
- **La revisión de canales dice si traen imagen y sonido.** Además de responder y de los Mbps, ahora lee lo que el canal publica y muestra, por ejemplo, «H.264 + AAC»; marca en ámbar los canales que llegan **sin sonido**, los que anuncian sonido pero no lo mandan, y los que no traen imagen.
- **Relé compartido: no se reparte lo que no es video.** Algunos proveedores responden con una lista HLS aunque la dirección no lo diga; repartir ese texto como si fuera video dejaba el canal en negro. Ahora el portal lo detecta y entrega ese canal como siempre, sin relé.

## 1.7.0 · 2026-12-12

- **Relé compartido**: el portal baja **una sola copia** del canal y se la reparte a todos los que lo estén viendo. Es para los canales que vienen de fuera: antes, diez clientes viendo el mismo canal abrían diez conexiones a internet y se bajaban diez copias; ahora es una sola, vean diez o vean quinientos. Se activa canal por canal en *Entrega → Relé compartido*.
- El relé guarda los últimos segundos, así que quien pone el canal después arranca al instante y con imagen limpia; si un cliente no da abasto se le corta solo a él sin frenar a los demás; si el proveedor se cae, reconecta solo; y al quedarse sin espectadores sigue encendido medio minuto por si alguien vuelve.
- Ajustes nuevos: cuánto se guarda por delante, a partir de qué atraso se corta a un cliente y cuánto sigue encendido un canal sin nadie viéndolo.
- Aviso: en este modo el video pasa por el servidor del portal, así que hay que tenerle ojo al ancho de banda de su tarjeta de red. Para canales que ya están en la red local sigue siendo mejor la redirección de siempre.

## 1.6.0 · 2026-12-12

- El portal entrega el catálogo (canales, categorías, películas y la lista M3U) comprimido y ya armado. Antes lo construía entero para cada cliente: con 20 apps pidiéndolo a la vez tardaba 251 ms cada una; ahora se arma una sola vez y se reparte. La lista también viaja comprimida, unas cinco veces más liviana, y si el cliente ya la tiene igual se le contesta «no ha cambiado» sin mandar nada.
- Cualquier cambio hecho en el panel borra lo guardado al momento, así que los clientes lo ven enseguida.

## 1.5.0 · 2026-12-12
- La revisión de canales ahora **mide la calidad**: escucha unos segundos cada canal en vivo y guarda
  cuántos Mbps entrega de verdad el origen (en HLS baja trozos reales). Un canal que responde pero llega
  con muy pocos datos ya no aparece como «En línea»: se marca **«Calidad baja»**, con su cifra en Mbps,
  y hay un filtro nuevo para verlos todos juntos. El resumen del panel los separa del resto.
- En *Ajustes* se puede elegir cuántos segundos se mide cada canal (0 = no medir) y a partir de cuántos
  Mbps avisar.

## App 1.0.9

- La app le dice al portal la MAC del equipo. Así el panel lo reconoce siempre como el mismo aparato, aunque la ONU le cambie la IP o se reinstale la app: ya no aparece dos veces en la lista ni le gasta dos conexiones al cliente.

## App 1.0.8 · 2026-12-12

- Se acabaron las pausas con «Cargando…» en medio del canal. La TV en vivo guarda ahora medio minuto de señal por delante (antes, un segundo), así los baches del proveedor o del WiFi de la casa no se ven. Medido en un canal real: la señal llega a tirones, de 0,1 a 11,5 Mbps de un segundo a otro.
- Cuando se queda sin datos, espera a tener colchón antes de seguir, en vez de arrancar y pararse cada dos por tres.
- El cartel «Cargando…» solo sale cuando la imagen está parada de verdad, no encima de un canal que se está viendo bien.

## App 1.0.7 · 2026-12-12

- La TV en vivo se entrega directa al chip de video del equipo. En un TV box de prueba (Allwinner H3) el mismo canal pasó de 20 a 42 cuadros por segundo, sin los tirones de antes, y la app bajó de 1,29 a 0,78 núcleos de procesador. Se acabó la imagen partida con los colores separados.
- Cada canal se ajusta solo a la pantalla: si viene casi del mismo formato, la llena y se come los bordes negros que traen muchos canales; si es de formato muy distinto, respeta la imagen entera. El ajuste que se elija a mano queda recordado para ese canal.
- Cambiar de canal es más rápido: los canales HLS arrancan en el trozo más nuevo en vez de tres atrás, y se reaprovecha la conexión. En el mismo TV box, de 4,2 a 1,6-2,5 segundos.
- Arreglado el botón Atrás dentro de un canal: antes mostraba y escondía los controles sin salir nunca; ahora vuelve al menú.
- En Ajustes → Reproducción se puede volver al modo «Compatible» si algún equipo viejo no se lleva bien con el directo.

## App 1.0.6 · 2026-12-12
- La TV en vivo arranca antes al cambiar de canal. Se bajó la memoria intermedia (que para el directo solo
  retrasaba la imagen) y se acortó el análisis previo de la señal. Las películas siguen igual.
- En los equipos que dan root la actualización **se instala sola**, sin que nadie tenga que aceptar nada en
  la pantalla del televisor. Se descarga, se verifica el sha256, se instala y la app vuelve a abrirse. Si el
  equipo no da root, o si falla una vez, se sigue ofreciendo como siempre.

## 1.4.2 · 2026-12-12
- El panel no deja pedir la instalación del agente en un equipo con una app anterior a la 1.0.5: avisa qué
  versión tiene y que hay que actualizarla. Antes la tarea se entregaba, la app vieja no la entendía y el
  equipo se quedaba en «instalando» para siempre. Si quedó alguna tarea así, ahora espera a que actualicen
  la app en vez de darse por entregada.

## 1.4.1 · 2026-12-12
- Instalar por red: ahora acepta la dirección con puerto (`190.40.1.2:15555`). Sirve para los TV box en casa
  del cliente: se reenvía en su router un puerto hacia el 5555 del equipo y el servidor le instala el agente
  desde donde esté, sin que el equipo tenga la app. Deja marcado «cerrar la depuración ADB al terminar» y
  quita el reenvío después.

## 1.4.0 · 2026-12-11
- Dispositivos: en el menú de cada equipo, **Instalar agente de control remoto**. El panel deja la tarea
  apuntada y la app del equipo la recoge en su siguiente consulta al portal: descarga el agente, lo instala
  con root y reinicia. Sirve para los TV box de los clientes, a los que el servidor no puede llegar porque
  están detrás del router de su casa (con **Instalar por red** solo se podía dentro de la misma red).
- El detalle del equipo muestra cómo va («pendiente», «instalando», «instalado» o «no se pudo») y el texto
  completo de lo que pasó en el equipo, para saber si le faltó root.
- Se puede cancelar la tarea mientras el equipo no la haya recogido.
- Agente: ahora funciona en los TV box que no traen el comando `nc` suelto (lo busca dentro de toybox o de
  busybox). Antes el agente quedaba instalado pero no lograba hablar con el panel y no aparecía en Control
  remoto. Comprobado en un Amlogic con Android 7.1.2.

## App 1.0.5 · 2026-12-11
- La app instala el agente de control remoto cuando el panel se lo pide, en TV box con root. Si el equipo no
  da root a las aplicaciones, lo informa al panel y no toca nada.
- Para saber si quedó bien se miran los archivos instalados en el equipo, no el texto del instalador: si el
  agente quedó puesto pero todavía no alcanzó el panel, el panel lo dice así en vez de marcar un error.

## 1.3.0 · 2026-12-11
- Control remoto: botón **Instalar por red**. El servidor busca los TV box con la depuración ADB abierta en el
  rango de red que indiques, muestra marca y modelo de los que encuentra y les instala el agente él mismo
  (copia los archivos, lo instala y reinicia el equipo), con el avance y el detalle de cada uno. Ya no hace
  falta llevar un PC hasta el TV box. Opción de cerrar la depuración ADB al terminar.
- El instalador agrega `adb` al servidor, que es lo que usa esa pantalla.

## App 1.0.4 · 2026-12-11
- TV box: los casilleros de texto ya se pueden usar con el control. Antes, al llegar al primer casillero se
  abría solo el teclado y, al cerrarlo con Atrás, el control dejaba de responder: las flechas no salían del
  casillero y el OK no volvía a abrir el teclado (solo lo abría ENTER, que los controles de TV box no envían).
  Ahora las flechas siempre mueven entre casilleros, el OK abre el teclado y Atrás lo cierra sin perder el
  sitio. Comprobado en un Amlogic con Android 7.1.2.

## 1.2.5 · 2026-12-11
- Ubuntu 20.04: la base se compila con g++-10, que el instalador instala si hace falta (el compilador que trae
  el sistema no entiende C++20).

## 1.2.4 · 2026-12-11
- Ubuntu 20.04: la base se compila llamando a node-gyp (npm rebuild no compilaba ese paquete). Con esto la
  instalación termina en servidores con glibc 2.31.

## 1.2.3 · 2026-12-11
- Ubuntu 20.04: al compilar la base hay que quitar antes el binario precompilado, porque el módulo lo prefiere
  aunque no sirva en ese sistema. Con esto la instalación termina.

## 1.2.2 · 2026-12-11
- La comprobación anterior no detectaba el problema de la base en Ubuntu 20.04 (el módulo carga su parte
  nativa recién al abrir una base), así que la instalación seguía deteniéndose. Ahora sí se detecta y se compila.

## 1.2.1 · 2026-12-11
- Instalación en Ubuntu 20.04: la base de datos se compila en el servidor cuando el binario que trae npm no
  sirve para ese sistema (antes la instalación se detenía con un error de GLIBC).

## 1.2.0 · 2026-12-11
- Control remoto de TV box (*Dispositivos → Control remoto*, solo administradores): agente para equipos con root
  (`server/tvbox/`) que reporta estado e inventario y recibe órdenes (reiniciar, instalar APK, abrir/cerrar apps, teclas,
  comandos, actualizar el agente), a uno o a varios a la vez. Archivos para enviar, clave de registro y `agente.conf` desde el
  panel. Tablas nuevas `deco_agents`, `deco_commands` y `deco_files` (migración `015_deco_control`).
- Cada TV box solo puede descargar los archivos de sus propias órdenes.
- El panel avisa si un TV box tiene la depuración ADB abierta en la red.

## 1.1.0 · 2026-09-17
- Qué ve cada cliente: en la ficha y en el cambio masivo se marcan Canales en vivo, Películas y Series. Sin marcar es automático (según sus paquetes). Lo que no se marca no aparece en las apps, sale vacío en apps de terceros y no está en la lista M3U.
- Clientes solo con canales: la app (versión 1.0.3 en adelante) abre directo en el último canal que vieron.
- Las versiones del panel ahora llevan número y en «Versión y actualizaciones» se ven las novedades de cada una.

## 1.0.0 · 2026-09-16
- Instalación en una línea, sin datos, que muestra la dirección del panel, el usuario y la contraseña. Convive con XtreamUI y XUI.one sin tocarlos.
- El mismo servidor queda como nodo de streaming (reenvío y transcodificación) y trae perfiles de transcodificación listos: 1080p, 720p y 480p.
- Copias de seguridad: descarga, Google Drive, programadas y restauración.
- WispHub: revisar ya los clientes suspendidos, actualizar un cliente y elegir cada cuánto se sincroniza.
- Puertos del panel y de clientes separados y configurables desde Servidores; la dirección para clientes sigue a la IP del servidor si cambia.
- La app busca el servidor en la red local y se reconecta sola si cambia la IP.
- Actualizaciones de la app de celular y TV box desde GitHub, con aviso en los equipos.
