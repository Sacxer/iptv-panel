import 'dart:async';

import 'package:flutter/services.dart';

import '../constants.dart';
import '../models/profile.dart';
import '../providers/profiles_provider.dart';
import 'api_exception.dart';
import 'device.dart';
import 'portal_api.dart';
import 'storage.dart';

/// Cuenta enviada a distancia.
///
/// El panel (por el agente del TV box) o el instalador del técnico abren la app con un código de
/// activación (ver `RemoteAccountChannel.kt`). Aquí se canjea y la app queda con la cuenta del cliente,
/// sin escribir nada en el televisor. El resultado queda en `Storage.remoteAccountResult`, de donde lo
/// lee quien mandó la orden para saber si de verdad quedó puesta.
class RemoteAccount {
  final Storage storage;
  final ProfilesProvider profiles;

  /// Entra con el perfil que quedó puesto.
  final void Function(Profile profile) onReady;

  /// Aviso en pantalla (al empezar y si falla).
  final void Function(String message) onNotice;

  final Future<ActivationResult> Function(String code) redeem;

  /// Espera entre intentos cuando no hay red (recién encendido, la red tarda en subir).
  final Duration retryDelay;
  static const int maxAttempts = 6;

  RemoteAccount({
    required this.storage,
    required this.profiles,
    required this.onReady,
    required this.onNotice,
    Future<ActivationResult> Function(String code)? redeem,
    this.retryDelay = const Duration(seconds: 5),
  }) : redeem = redeem ?? ((code) => activarEnPortalPropio(code: code));

  static const MethodChannel _channel = MethodChannel('iptv_player/remote_account');

  /// Código con el que abrieron la app, si hay uno. Se entrega una sola vez.
  static Future<String?> take() async {
    if (!Device.isAndroid) return null;
    try {
      return await _channel.invokeMethod<String>('take');
    } on PlatformException {
      return null;
    } on MissingPluginException {
      return null;
    }
  }

  /// Atiende los códigos que lleguen con la app ya abierta.
  void listen() {
    if (!Device.isAndroid) return;
    _channel.setMethodCallHandler((call) async {
      if (call.method != 'nuevo') return;
      final code = await take();
      if (code != null) unawaited(apply(code));
    });
  }

  bool _busy = false;

  /// Canjea el código y deja la cuenta puesta. Devuelve `false` si no se pudo (la app sigue con la
  /// cuenta que tenía).
  Future<bool> apply(String code) async {
    if (_busy) return false;
    _busy = true;
    try {
      onNotice('Configurando la cuenta…');
      final cuenta = await _canjear(code);
      final perfil = await _guardar(cuenta);
      await storage.setRemoteAccountResult('$code|ok|${cuenta.username}');
      onReady(perfil);
      return true;
    } on ApiException catch (e) {
      await storage.setRemoteAccountResult('$code|error|${e.message}');
      onNotice('No se pudo configurar la cuenta: ${e.message}');
      return false;
    } finally {
      _busy = false;
    }
  }

  Future<ActivationResult> _canjear(String code) async {
    for (var intento = 1;; intento++) {
      try {
        return await redeem(code);
      } on ApiException catch (e) {
        final sinRed = e.kind == ApiErrorKind.network || e.kind == ApiErrorKind.timeout;
        if (!sinRed || intento >= maxAttempts) rethrow;
        await Future<void>.delayed(retryDelay);
      }
    }
  }

  /// Un equipo, una cuenta de este portal: la nueva reemplaza a la anterior (si el TV box pasa a otro
  /// cliente, no queda adentro la clave del primero). Si es el mismo usuario se conserva su perfil, con
  /// favoritos y recientes. Las listas M3U y los perfiles de otros servidores no se tocan.
  Future<Profile> _guardar(ActivationResult cuenta) async {
    final hosts = {cuenta.serverUrl, ...AppConfig.portalUrls}.map(_host).toSet();
    final delPortal = profiles.profiles
        .where((p) =>
            p.isXtream && {p.serverUrl, ...p.portalUrls}.map(_host).any(hosts.contains))
        .toList();
    final mismo = delPortal.where((p) => p.username == cuenta.username).firstOrNull;

    final perfil = Profile(
      id: mismo?.id ?? ProfilesProvider.newId(),
      name: cuenta.serverName.isNotEmpty ? cuenta.serverName : AppConfig.appName,
      type: ProfileType.xtream,
      serverUrl: cuenta.serverUrl,
      username: cuenta.username,
      password: cuenta.password,
      createdAt: mismo?.createdAt ?? DateTime.now().millisecondsSinceEpoch ~/ 1000,
      portalUrls: AppConfig.portalUrls,
    );
    await profiles.save(perfil);
    await profiles.markUsed(perfil);
    for (final p in delPortal) {
      if (p.id != perfil.id) await profiles.delete(p);
    }
    return perfil;
  }

  static String _host(String url) => (Uri.tryParse(url)?.host ?? '').toLowerCase();
}
