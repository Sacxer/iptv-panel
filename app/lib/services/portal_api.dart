import 'dart:convert';

import 'package:http/http.dart' as http;

import '../constants.dart';
import '../models/json_utils.dart';
import '../models/portal_models.dart';
import 'api_exception.dart';
import 'device.dart';
import 'portal_relocator.dart';
import 'server_endpoint.dart';

/// Respuesta de `POST /api/client/playing`.
class PlayingResponse {
  final int? connectionId;
  final int intervalSeconds;

  const PlayingResponse({this.connectionId, this.intervalSeconds = 30});

  factory PlayingResponse.fromJson(dynamic json) {
    final j = asMap(json);
    final interval = asInt(j['interval_seconds']) ?? 30;
    return PlayingResponse(
      connectionId: asInt(j['connection_id']),
      intervalSeconds: interval.clamp(10, 600),
    );
  }
}

/// Cliente de la API de portal (`/api/client`) — funciones extra opcionales.
class PortalApi {
  /// Dirección del servidor (compartida con la API Xtream de la sesión).
  final ServerEndpoint endpoint;
  final String username;
  final String password;
  final http.Client _client;

  /// Si una petición falla por red, se llama; con `true` se repite una vez con la dirección nueva.
  ConnectionLostHandler? onConnectionLost;

  PortalApi({
    required String serverUrl,
    required this.username,
    required this.password,
    http.Client? client,
    ServerEndpoint? endpoint,
    this.onConnectionLost,
  })  : endpoint = endpoint ?? ServerEndpoint(serverUrl),
        _client = client ?? http.Client();

  String get baseUrl => endpoint.url;

  Map<String, String> get _headers => {
        ...Device.headers,
        'Accept': 'application/json',
      };

  Map<String, String> get _jsonHeaders =>
      {..._headers, 'Content-Type': 'application/json'};

  /// `true` si el servidor es el portal propio. Nunca lanza excepción.
  Future<bool> ping() async =>
      (await pingDetails()).status == PingStatus.portal;

  /// `/api/client/ping` con su identificador y puertos. Nunca lanza excepción.
  Future<PingResult> pingDetails() async {
    try {
      final res = await _client
          .get(Uri.parse('$baseUrl/api/client/ping'), headers: _headers)
          .timeout(AppConfig.pingTimeout);
      return PortalRelocator.parsePing(
          res.statusCode, utf8.decode(res.bodyBytes, allowMalformed: true));
    } catch (_) {
      return PingResult.unreachable;
    }
  }

  dynamic _decode(http.Response res) {
    final body = utf8.decode(res.bodyBytes, allowMalformed: true);
    if (res.statusCode != 200) {
      throw ApiException.forResponse(res.statusCode, body);
    }
    return body.trim().isEmpty ? const {} : jsonDecode(body);
  }

  /// Cuenta, avisos, mensajes y la identidad del portal (`server`).
  Future<PortalInfo> info({bool retried = false}) async {
    final usedBase = baseUrl;
    try {
      final uri = Uri.parse('$baseUrl/api/client/info').replace(
        queryParameters: {'username': username, 'password': password},
      );
      final res = await _client
          .get(uri, headers: _headers)
          .timeout(AppConfig.apiTimeout);
      return PortalInfo.fromJson(_decode(res));
    } catch (e) {
      final error = ApiException.from(e);
      final handler = onConnectionLost;
      if (!retried && error.canRelocate) {
        if (baseUrl != usedBase ||
            (handler != null &&
                await handler(error).catchError((Object _) => false))) {
          return info(retried: true);
        }
      }
      throw error;
    }
  }

  /// Cabeceras y dirección para que el instalador del agente descargue los archivos del portal.
  Map<String, String> get agentHeaders => _headers;

  Uri clientUri(String path) => Uri.parse('$baseUrl$path').replace(
        queryParameters: {'username': username, 'password': password},
      );

  /// Cuenta al portal cómo fue la instalación del agente en este equipo.
  Future<void> reportAgentInstall({required bool ok, required String log}) async {
    try {
      await _client
          .post(
            clientUri('/api/client/agent-install'),
            headers: _jsonHeaders,
            body: jsonEncode({'ok': ok, 'log': log}),
          )
          .timeout(AppConfig.apiTimeout);
    } catch (_) {
      // Si no llega, el panel lo ve como «instalando»: se puede volver a pedir.
    }
  }

  Future<void> markMessageRead(int id) async {
    try {
      final res = await _client
          .post(
            Uri.parse('$baseUrl/api/client/messages/$id/read'),
            headers: _jsonHeaders,
            body: jsonEncode({'username': username, 'password': password}),
          )
          .timeout(AppConfig.apiTimeout);
      _decode(res);
    } catch (e) {
      throw ApiException.from(e);
    }
  }

  /// Latido de reproducción. Lanza [ApiException] con `statusCode: 429` si se
  /// superó el límite de conexiones.
  Future<PlayingResponse> playing(String streamId, {int? connectionId}) async {
    try {
      final res = await _client
          .post(
            Uri.parse('$baseUrl/api/client/playing'),
            headers: _jsonHeaders,
            body: jsonEncode({
              'username': username,
              'password': password,
              'stream_id': asInt(streamId) ?? streamId,
              'connection_id': ?connectionId,
            }),
          )
          .timeout(AppConfig.apiTimeout);
      return PlayingResponse.fromJson(_decode(res));
    } catch (e) {
      throw ApiException.from(e);
    }
  }

  Future<void> stopped({int? connectionId}) async {
    try {
      final res = await _client
          .post(
            Uri.parse('$baseUrl/api/client/stopped'),
            headers: _jsonHeaders,
            body: jsonEncode({
              'username': username,
              'password': password,
              'connection_id': ?connectionId,
            }),
          )
          .timeout(const Duration(seconds: 10));
      _decode(res);
    } catch (e) {
      throw ApiException.from(e);
    }
  }

  void close() => _client.close();
}

/// Cuenta que el portal entrega al canjear un código de activación.
class ActivationResult {
  final String serverUrl;
  final String serverName;
  final String username;
  final String password;

  const ActivationResult({
    required this.serverUrl,
    required this.serverName,
    required this.username,
    required this.password,
  });
}

/// Lo que el portal dice que pasó, si lo dice en JSON (`{"error": "…"}`).
String _motivoDelPortal(String body) {
  try {
    return str(asMap(jsonDecode(body))['error']).trim();
  } catch (_) {
    return '';
  }
}

/// Canje del código de activación: seis dígitos y el equipo queda con su cuenta.
///
/// No necesita usuario ni contraseña (es justo lo que viene a buscar), así que va aparte del
/// resto de la API de portal.
Future<ActivationResult> activarConCodigo({
  required String serverUrl,
  required String code,
  http.Client? client,
}) async {
  final endpoint = ServerEndpoint(serverUrl);
  final http.Client c = client ?? http.Client();
  try {
    final res = await c
        .post(
          Uri.parse('${endpoint.url}/api/client/activate'),
          headers: {
            ...Device.headers,
            'Accept': 'application/json',
            'Content-Type': 'application/json',
          },
          body: jsonEncode({'code': code.replaceAll(RegExp(r'\D'), '')}),
        )
        .timeout(AppConfig.apiTimeout);
    final body = utf8.decode(res.bodyBytes, allowMalformed: true);
    if (res.statusCode != 200) {
      // El portal explica qué pasó con el código (ya usado, vencido, anulado, cuenta
      // suspendida…). Eso es justo lo que el cliente necesita leer en pantalla.
      final motivo = _motivoDelPortal(body);
      // Veredictos del portal sobre el código: esos sí los lee el cliente. Un 404 no cuenta,
      // porque es lo que contesta un portal viejo que todavía no sabe de códigos.
      const veredictos = {400, 403, 409, 410, 429};
      if (motivo.isNotEmpty && veredictos.contains(res.statusCode)) {
        throw ApiException(motivo, statusCode: res.statusCode, kind: ApiErrorKind.http);
      }
      if (res.statusCode == 404) {
        throw const ApiException(
          'El servidor todavía no admite códigos de activación: avísele a su proveedor',
          statusCode: 404,
          kind: ApiErrorKind.network,
        );
      }
      // Contestó algo que no es del portal (por ejemplo el XtreamUI viejo en ese puerto, o una
      // página de error): se trata como dirección equivocada para poder probar la siguiente.
      throw ApiException(
        'En esa dirección no responde el portal',
        statusCode: res.statusCode,
        kind: ApiErrorKind.network,
      );
    }
    final j = asMap(jsonDecode(body));
    final user = asMap(j['user']);
    final usuario = str(user['username']);
    final clave = str(user['password']);
    if (usuario.isEmpty || clave.isEmpty) {
      throw const ApiException('El portal no devolvió la cuenta del cliente');
    }
    return ActivationResult(
      serverUrl: endpoint.url,
      serverName: str(j['server_name']),
      username: usuario,
      password: clave,
    );
  } catch (e) {
    throw ApiException.from(e);
  } finally {
    if (client == null) c.close();
  }
}

/// Pregunta al portal si la MAC de este equipo ya está registrada a un cliente.
///
/// Mientras no lo esté devuelve `cuenta: null`, sin errores: la pantalla sigue pidiendo el código y vuelve
/// a preguntar. `seguir` es `false` si no tiene caso insistir (un portal viejo que no conoce esta forma, y
/// que contaría cada pregunta como un código errado).
Future<({ActivationResult? cuenta, bool seguir})> activarPorMac({
  List<String>? urls,
  http.Client? client,
}) async {
  final http.Client c = client ?? http.Client();
  try {
    for (final url in urls ?? AppConfig.portalUrls) {
      final endpoint = ServerEndpoint(url);
      try {
        final res = await c
            .post(
              Uri.parse('${endpoint.url}/api/client/activate'),
              headers: {
                ...Device.headers,
                'Accept': 'application/json',
                'Content-Type': 'application/json',
              },
              body: jsonEncode({'by': 'mac'}),
            )
            .timeout(AppConfig.apiTimeout);
        final body = utf8.decode(res.bodyBytes, allowMalformed: true);
        if (res.statusCode == 200) {
          final j = asMap(jsonDecode(body));
          final user = asMap(j['user']);
          final usuario = str(user['username']);
          final clave = str(user['password']);
          if (usuario.isEmpty || clave.isEmpty) continue;
          return (
            cuenta: ActivationResult(
              serverUrl: endpoint.url,
              serverName: str(j['server_name']),
              username: usuario,
              password: clave,
            ),
            seguir: false,
          );
        }
        // Contestó el portal: no se prueban las otras direcciones.
        if (_motivoDelPortal(body).isNotEmpty) return (cuenta: null, seguir: res.statusCode != 400);
      } catch (_) {
        // Sin red o no es el portal: se prueba la siguiente dirección.
      }
    }
    return (cuenta: null, seguir: true);
  } finally {
    if (client == null) c.close();
  }
}

/// Activa el equipo probando las direcciones que trae la app, en orden, hasta que una sea el
/// portal de verdad. Si el portal contesta que el código no sirve, no se prueba ninguna más:
/// ese mensaje es el que el cliente tiene que leer.
Future<ActivationResult> activarEnPortalPropio({
  required String code,
  List<String>? urls,
  http.Client? client,
}) async {
  final direcciones = urls ?? AppConfig.portalUrls;
  if (direcciones.isEmpty) {
    throw const ApiException('Esta app no trae la dirección del servidor');
  }
  ApiException? ultimo;
  for (final url in direcciones) {
    try {
      return await activarConCodigo(serverUrl: url, code: code, client: client);
    } on ApiException catch (e) {
      ultimo = e;
      final contestoElPortal = e.kind != ApiErrorKind.network && e.kind != ApiErrorKind.timeout;
      if (contestoElPortal) rethrow;
    }
  }
  throw ultimo ?? const ApiException('No se pudo conectar con el servidor');
}
