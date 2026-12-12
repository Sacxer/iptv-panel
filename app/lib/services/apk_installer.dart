import 'dart:io';

import 'package:flutter/services.dart';

/// Instalación del APK descargado (canal nativo que solo existe en la versión "portal",
/// ver `android/app/src/portal/kotlin/.../FlavorSetup.kt`).
class ApkInstaller {
  static const MethodChannel _channel = MethodChannel('iptv_player/installer');

  const ApkInstaller();

  /// Carpeta de la caché donde se guarda el APK (la única que el sistema puede leer).
  Future<String> updatesDir() async {
    final dir = await _channel.invokeMethod<String>('updatesDir');
    if (dir == null || dir.isEmpty) {
      throw PlatformException(code: 'NO_DIR', message: 'Sin carpeta de descargas');
    }
    return dir;
  }

  /// `true` si ya se permitió "Instalar apps desconocidas" para esta app.
  Future<bool> canInstall() async =>
      await _channel.invokeMethod<bool>('canInstall') ?? false;

  /// Abre el ajuste para permitirlo. `false` si el equipo no tiene esa pantalla.
  Future<bool> openPermissionSettings() async =>
      await _channel.invokeMethod<bool>('openInstallPermissionSettings') ??
      false;

  /// Abre el instalador del sistema con el APK.
  Future<void> install(String apkPath) =>
      _channel.invokeMethod<bool>('install', {'path': apkPath});

  /// `true` si el equipo da root a las aplicaciones (los TV box de los clientes suelen darlo).
  Future<bool> hasRoot() async {
    if (!Platform.isAndroid) return false;
    try {
      final r = await Process.run('su', ['-c', 'id'])
          .timeout(const Duration(seconds: 8));
      return '${r.stdout}${r.stderr}'.contains('uid=0');
    } catch (_) {
      return false;
    }
  }

  /// Instala el APK con root, sin que nadie tenga que aceptar nada en la pantalla, y vuelve a
  /// abrir la app al terminar. Devuelve `false` si el equipo no da root o no se pudo lanzar.
  ///
  /// Se hace con un script suelto porque al reemplazar la app el sistema mata este proceso:
  /// el script sobrevive, termina la instalación y vuelve a abrir la app.
  Future<bool> installWithRoot(String apkPath, {required String packageName, required String activity}) async {
    if (!await hasRoot()) return false;
    try {
      final dir = await updatesDir();
      final script = File('$dir${Platform.pathSeparator}actualizar.sh');
      final registro = '$dir${Platform.pathSeparator}actualizar.log';
      await script.writeAsString('''#!/system/bin/sh
sleep 2
pm install -r "$apkPath" > "$registro" 2>&1
am start -n $packageName/$activity >> "$registro" 2>&1 ||
  monkey -p $packageName -c android.intent.category.LAUNCHER 1 >> "$registro" 2>&1
''');
      final r = await Process.run('su', ['-c', 'sh "${script.path}" >/dev/null 2>&1 &'])
          .timeout(const Duration(seconds: 15));
      return r.exitCode == 0;
    } catch (_) {
      return false;
    }
  }

  /// Qué dejó la última instalación con root (vacío si no hubo o si ya se limpió).
  Future<String> rootInstallLog() async {
    try {
      final f = File('${await updatesDir()}${Platform.pathSeparator}actualizar.log');
      if (!await f.exists()) return '';
      final texto = await f.readAsString();
      await f.delete().catchError((Object _) => f);
      return texto.trim();
    } catch (_) {
      return '';
    }
  }
}
