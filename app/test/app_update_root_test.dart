// En los equipos con root la actualización entra sola: se descarga, se verifica y se instala
// sin que nadie acepte nada en la pantalla del televisor.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:iptv_player/providers/app_update_provider.dart';
import 'package:iptv_player/providers/profiles_provider.dart';
import 'package:iptv_player/providers/session_provider.dart';
import 'package:iptv_player/services/apk_downloader.dart';
import 'package:iptv_player/services/apk_installer.dart';
import 'package:iptv_player/services/app_update.dart';
import 'package:iptv_player/services/storage.dart';
import 'package:shared_preferences/shared_preferences.dart';

class InstaladorFalso extends ApkInstaller {
  bool conRoot;
  bool instalaBien;
  final List<String> conRootInstalados = [];
  final List<String> normales = [];

  InstaladorFalso({this.conRoot = true, this.instalaBien = true});

  @override
  Future<String> updatesDir() async => Directory.systemTemp.path;

  @override
  Future<bool> hasRoot() async => conRoot;

  @override
  Future<bool> installWithRoot(String apkPath, {required String packageName, required String activity}) async {
    if (!conRoot) return false;
    conRootInstalados.add(apkPath);
    return instalaBien;
  }

  @override
  Future<void> install(String apkPath) async => normales.add(apkPath);
}

class DescargadorFalso extends ApkDownloader {
  int descargas = 0;
  bool falla = false;

  @override
  Future<void> removeOtherDownloads(String dir, String keepName) async {}

  @override
  Future<File> download({
    required Uri uri,
    required String targetPath,
    required String sha256,
    int expectedSize = 0,
    DownloadProgress? onProgress,
    DownloadCancelToken? cancelToken,
    Future<void> Function()? beforeRetry,
  }) async {
    descargas++;
    if (falla) {
      throw const ApkDownloadException('La descarga está dañada', corrupted: true);
    }
    final f = File(targetPath);
    await f.writeAsBytes(List.filled(16, 0));
    return f;
  }
}

final info = AppUpdateInfo(
  mandatory: false,
  release: const AppUpdateRelease(id: 1, versionName: '1.0.6', versionCode: 2007, notes: 'Mejoras'),
  file: const AppUpdateFile(
    id: 7,
    abi: 'arm64-v8a',
    size: 32 * 1024 * 1024,
    sha256: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    url: '/api/client/app-update/download/7',
  ),
  downloadUri: Uri.parse('http://192.168.30.100:8080/api/client/app-update/download/7'),
);

Future<(AppUpdateController, Storage)> crear(InstaladorFalso instalador, DescargadorFalso descargador) async {
  final storage = await Storage.init();
  return (
    AppUpdateController(
      storage: storage,
      profiles: ProfilesProvider(storage),
      session: SessionProvider(storage),
      navigatorKey: GlobalKey<NavigatorState>(),
      installer: instalador,
      downloader: descargador,
    ),
    storage,
  );
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() => SharedPreferences.setMockInitialValues({}));

  test('con root: descarga, verifica e instala sin preguntar', () async {
    final instalador = InstaladorFalso();
    final descargador = DescargadorFalso();
    final (control, _) = await crear(instalador, descargador);

    expect(await control.actualizarEnSilencio(info), isTrue);
    expect(descargador.descargas, 1);
    expect(instalador.conRootInstalados.length, 1);
    expect(instalador.normales, isEmpty, reason: 'no se abre el instalador del sistema');
  });

  test('sin root no toca nada: se sigue por el camino de siempre', () async {
    final instalador = InstaladorFalso(conRoot: false);
    final descargador = DescargadorFalso();
    final (control, _) = await crear(instalador, descargador);

    expect(await control.actualizarEnSilencio(info), isFalse);
    expect(descargador.descargas, 0, reason: 'ni siquiera descarga');
  });

  test('si falla una vez no lo reintenta en bucle', () async {
    final instalador = InstaladorFalso(instalaBien: false);
    final descargador = DescargadorFalso();
    final (control, storage) = await crear(instalador, descargador);

    expect(await control.actualizarEnSilencio(info), isFalse);
    expect(storage.rootUpdateTried(info.release.versionCode), isTrue);
    expect(await control.actualizarEnSilencio(info), isFalse);
    expect(descargador.descargas, 1, reason: 'la segunda vez ya no descarga');
  });

  test('una descarga dañada no instala nada', () async {
    final instalador = InstaladorFalso();
    final descargador = DescargadorFalso()..falla = true;
    final (control, _) = await crear(instalador, descargador);

    expect(await control.actualizarEnSilencio(info), isFalse);
    expect(instalador.conRootInstalados, isEmpty);
  });
}
