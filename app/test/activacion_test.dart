import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:iptv_player/constants.dart';
import 'package:iptv_player/services/api_exception.dart';
import 'package:iptv_player/services/portal_api.dart';

/// Cliente falso que responde lo que se le diga y guarda las peticiones.
(MockClient, List<http.Request>) fakeClient(Object? body, {int status = 200}) {
  final requests = <http.Request>[];
  final client = MockClient((req) async {
    requests.add(req);
    return http.Response(
      body is String ? body : jsonEncode(body),
      status,
      headers: {'content-type': 'application/json; charset=utf-8'},
    );
  });
  return (client, requests);
}

void main() {
  group('activación con código', () {
    test('manda los seis dígitos y devuelve la cuenta', () async {
      final (client, reqs) = fakeClient({
        'ok': true,
        'server_name': 'PTOVS TV',
        'user': {'username': 'cliente1', 'password': 'clave1'},
      });
      final r = await activarConCodigo(
        serverUrl: '192.168.30.100:9200',
        code: '12 34 56',
        client: client,
      );
      expect(r.username, 'cliente1');
      expect(r.password, 'clave1');
      expect(r.serverName, 'PTOVS TV');
      expect(r.serverUrl, 'http://192.168.30.100:9200');
      expect(reqs.single.url.path, '/api/client/activate');
      // Solo los dígitos, sin espacios ni guiones.
      expect(jsonDecode(reqs.single.body)['code'], '123456');
    });

    test('el error del portal llega con su mensaje', () async {
      final (client, _) = fakeClient({'error': 'Ese código ya se usó en otro equipo, pide uno nuevo'}, status: 409);
      await expectLater(
        activarConCodigo(serverUrl: 'http://portal.test', code: '123456', client: client),
        throwsA(isA<ApiException>().having((e) => e.message, 'mensaje', contains('ya se usó'))),
      );
    });

    test('si el portal no manda cuenta, se avisa', () async {
      final (client, _) = fakeClient({'ok': true, 'user': {}});
      await expectLater(
        activarConCodigo(serverUrl: 'http://portal.test', code: '123456', client: client),
        throwsA(isA<ApiException>()),
      );
    });

    test('si el primer puerto lo atiende otro programa, prueba el siguiente', () async {
      final pedidas = <String>[];
      final client = MockClient((req) async {
        pedidas.add('${req.url.host}:${req.url.port}');
        // El XtreamUI viejo en el 9200: contesta, pero con HTML y sin el JSON del portal.
        if (req.url.port == 9200) {
          return http.Response('<html><body>404 Not Found</body></html>', 404,
              headers: {'content-type': 'text/html'});
        }
        return http.Response(
          jsonEncode({'ok': true, 'server_name': 'PTOVS', 'user': {'username': 'c1', 'password': 'k1'}}),
          200,
          headers: {'content-type': 'application/json'},
        );
      });
      final r = await activarEnPortalPropio(
        code: '123456',
        urls: const ['http://192.168.30.100:9200', 'http://192.168.30.100:25461'],
        client: client,
      );
      expect(r.username, 'c1');
      expect(r.serverUrl, 'http://192.168.30.100:25461');
      expect(pedidas, ['192.168.30.100:9200', '192.168.30.100:25461']);
    });

    test('si el portal dice que el código ya se usó, no prueba más direcciones', () async {
      var llamadas = 0;
      final client = MockClient((req) async {
        llamadas++;
        return http.Response(jsonEncode({'error': 'Ese código ya se usó en otro equipo, pide uno nuevo'}), 409,
            headers: {'content-type': 'application/json'});
      });
      await expectLater(
        activarEnPortalPropio(
          code: '123456',
          urls: const ['http://uno.test', 'http://dos.test'],
          client: client,
        ),
        throwsA(isA<ApiException>().having((e) => e.message, 'mensaje', contains('ya se usó'))),
      );
      expect(llamadas, 1, reason: 'el mensaje del portal manda: no se insiste en otra dirección');
    });

    test('con un portal viejo (404) avisa que no admite códigos', () async {
      final (client, _) = fakeClient({'error': 'Ruta no encontrada'}, status: 404);
      await expectLater(
        activarEnPortalPropio(code: '123456', urls: const ['http://viejo.test'], client: client),
        throwsA(isA<ApiException>().having((e) => e.message, 'mensaje', contains('no admite códigos'))),
      );
    });

    test('por MAC: entra si está registrada y, si no, espera sin molestar', () async {
      final (si, reqs) = fakeClient({'ok': true, 'server_name': 'PTOVS', 'user': {'username': 'c9', 'password': 'k9'}});
      final r = await activarPorMac(urls: const ['http://portal.test'], client: si);
      expect(r.cuenta?.username, 'c9');
      expect(jsonDecode(reqs.single.body), {'by': 'mac'});

      final (no, _) = fakeClient({'error': 'Esta MAC todavía no está registrada'}, status: 404);
      final espera = await activarPorMac(urls: const ['http://portal.test'], client: no);
      expect(espera.cuenta, isNull);
      expect(espera.seguir, isTrue);
    });

    test('por MAC: con un portal viejo deja de preguntar', () async {
      final (viejo, reqs) = fakeClient({'error': 'El código son seis dígitos'}, status: 400);
      final r = await activarPorMac(urls: const ['http://uno.test', 'http://dos.test'], client: viejo);
      expect(r.cuenta, isNull);
      expect(r.seguir, isFalse);
      expect(reqs.length, 1);
    });

    test('la app trae la dirección del portal adentro', () {
      expect(AppConfig.tienePortalPropio, isTrue);
      expect(AppConfig.portalUrls, isNotEmpty);
      for (final u in AppConfig.portalUrls) {
        expect(u, startsWith('http'));
        expect(u, isNot(endsWith('/')));
      }
    });
  });
}
