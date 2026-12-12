import 'dart:io';

import 'package:http/http.dart' as http;
import 'package:path_provider/path_provider.dart';

import '../constants.dart';
import 'device.dart';
import 'distribution.dart';

/// Instala el agente de control remoto que manda el portal.
///
/// A los TV box de los clientes no se llega desde el servidor (están detrás del router de su casa),
/// pero la app sí llama al portal. Cuando el panel deja la tarea apuntada, el portal la envía en la
/// consulta normal (`/api/client/info` → `agent_install`) y aquí se hace el trabajo: descargar los
/// archivos, instalarlos con root y contar cómo fue. Solo la versión portal en Android.
class AgentInstaller {
  AgentInstaller._();

  static bool get supported => AppDistribution.updaterEnabled && Device.isAndroid;

  /// Marca de instalación en curso: una por arranque, para no repetirla mientras va.
  static bool busy = false;

  /// Dónde deja los archivos el instalador del agente (server/tvbox/instalar-agente.sh).
  static const String _destino = '/system/iptv-agente';
  static const String _rc = '/system/etc/init/iptv-agente.rc';

  /// Hace la instalación y devuelve el texto de lo ocurrido (lo que el panel enseña).
  static Future<({bool ok, String log})> install({
    required String conf,
    required List<({String name, String url})> files,
    required Map<String, String> headers,
  }) async {
    final pasos = <String>[];
    try {
      final base = await getApplicationSupportDirectory();
      final dir = Directory('${base.path}/iptv-agente');
      if (dir.existsSync()) dir.deleteSync(recursive: true);
      dir.createSync(recursive: true);

      // El agente.conf viene en la respuesta: lleva la dirección del portal y la clave de registro.
      File('${dir.path}/agente.conf').writeAsStringSync(conf);
      pasos.add('agente.conf escrito');

      for (final f in files) {
        final res = await http
            .get(Uri.parse(f.url), headers: headers)
            .timeout(AppConfig.apiTimeout);
        if (res.statusCode != 200 || res.bodyBytes.isEmpty) {
          return (ok: false, log: '${pasos.join('\n')}\nNo se pudo descargar ${f.name} (${res.statusCode})');
        }
        File('${dir.path}/${f.name}').writeAsBytesSync(res.bodyBytes);
        pasos.add('${f.name} descargado (${res.bodyBytes.length} bytes)');
      }

      final root = await _run(['id']);
      pasos.add('\$ su -c id\n${root.salida}');
      if (!RegExp(r'uid=0').hasMatch(root.salida)) {
        return (
          ok: false,
          log: '${pasos.join('\n')}\n\nEste TV box no da permisos de root a las aplicaciones, '
              'así que la app no puede instalar el agente. Hay que instalarlo por ADB.',
        );
      }

      final instalar = await _run(['sh', '${dir.path}/instalar-agente.sh']);
      pasos.add('\$ su -c "sh instalar-agente.sh"\n${instalar.salida}');

      // Lo que decide si quedó bien es que los archivos estén en su sitio, no el texto del instalador:
      // la prueba de conexión con el panel puede fallar (equipo sin internet en ese momento) y el agente
      // igual queda instalado y funcionando en el siguiente encendido.
      final puesto = await _run(['ls', '$_destino/iptv-agente.sh', '$_destino/agente.conf', _rc]);
      final bien = puesto.codigo == 0 && !puesto.salida.contains('No such file');
      if (bien && RegExp(r'No se pudo hablar').hasMatch(instalar.salida)) {
        pasos.add('El agente quedó instalado, pero todavía no pudo hablar con el panel. '
            'Aparecerá en Control remoto cuando el equipo alcance la dirección del portal.');
      }
      return (ok: bien, log: pasos.join('\n\n'));
    } catch (e) {
      return (ok: false, log: '${pasos.join('\n\n')}\n\nError: $e');
    }
  }

  /// Reinicia el equipo para que el agente arranque (el servicio se carga al encender).
  static Future<void> reboot() async {
    await _run(['reboot']);
  }

  /// Ejecuta algo como root. `su -c` es lo que entienden tanto el su de fábrica como Magisk.
  static Future<({int codigo, String salida})> _run(List<String> comando) async {
    try {
      final r = await Process.run('su', ['-c', comando.join(' ')]);
      final salida = '${r.stdout}${r.stderr}'.trim();
      return (codigo: r.exitCode, salida: salida.isEmpty ? '(sin salida)' : salida);
    } on ProcessException catch (e) {
      return (codigo: 127, salida: 'No hay su en este equipo: ${e.message}');
    }
  }
}
