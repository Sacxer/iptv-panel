import 'package:flutter_test/flutter_test.dart';
import 'package:iptv_player/models/profile.dart';
import 'package:iptv_player/providers/profiles_provider.dart';
import 'package:iptv_player/services/api_exception.dart';
import 'package:iptv_player/services/portal_api.dart';
import 'package:iptv_player/services/remote_account.dart';
import 'package:iptv_player/services/storage.dart';
import 'package:shared_preferences/shared_preferences.dart';

const _portal = 'http://192.168.30.100:9200';

ActivationResult _cuenta(String usuario) => ActivationResult(
    serverUrl: _portal, serverName: 'PTOVS TV', username: usuario, password: 'clave-$usuario');

void main() {
  late Storage storage;
  late ProfilesProvider profiles;
  late List<Profile> entradas;
  late List<String> avisos;

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    storage = await Storage.init();
    profiles = ProfilesProvider(storage);
    entradas = [];
    avisos = [];
  });

  RemoteAccount remoto(Future<ActivationResult> Function(String) redeem) => RemoteAccount(
        storage: storage,
        profiles: profiles,
        onReady: entradas.add,
        onNotice: avisos.add,
        redeem: redeem,
        retryDelay: Duration.zero,
      );

  test('deja la cuenta puesta, entra con ella y anota el resultado sin la contraseña', () async {
    expect(await remoto((c) async => _cuenta('cliente1')).apply('123456'), isTrue);
    expect(profiles.profiles.single.username, 'cliente1');
    expect(profiles.lastProfileId, profiles.profiles.single.id);
    expect(entradas.single.username, 'cliente1');
    expect(storage.remoteAccountResult, '123456|ok|cliente1');
  });

  test('la cuenta nueva reemplaza a la anterior del portal; lo demás no se toca', () async {
    await profiles.save(const Profile(
        id: 'viejo', name: 'PTOVS TV', type: ProfileType.xtream, serverUrl: _portal, username: 'anterior'));
    await profiles.save(const Profile(
        id: 'otro', name: 'Otro', type: ProfileType.xtream, serverUrl: 'http://otro.test:80', username: 'x'));
    await profiles.save(
        const Profile(id: 'm3u', name: 'Lista', type: ProfileType.m3uUrl, m3uUrl: 'http://192.168.30.100/l.m3u'));

    await remoto((c) async => _cuenta('cliente2')).apply('123456');
    expect(profiles.profiles.map((p) => p.username.isEmpty ? p.id : p.username).toSet(), {'x', 'm3u', 'cliente2'});
  });

  test('el mismo usuario conserva su perfil (favoritos) y estrena la clave', () async {
    await profiles.save(const Profile(
        id: 'p1', name: 'PTOVS TV', type: ProfileType.xtream, serverUrl: _portal, username: 'cliente1', password: 'vieja'));
    await remoto((c) async => _cuenta('cliente1')).apply('123456');
    expect(profiles.profiles.single.id, 'p1');
    expect(profiles.profiles.single.password, 'clave-cliente1');
  });

  test('sin red insiste; si el portal rechaza el código, no, y todo queda como estaba', () async {
    var intentos = 0;
    final ok = await remoto((c) async {
      if (++intentos < 3) throw const ApiException('sin red', kind: ApiErrorKind.network);
      return _cuenta('cliente1');
    }).apply('111111');
    expect(ok, isTrue);
    expect(intentos, 3);

    intentos = 0;
    final mal = await remoto((c) async {
      intentos++;
      throw const ApiException('Ese código ya venció, pide uno nuevo', statusCode: 410, kind: ApiErrorKind.http);
    }).apply('222222');
    expect(mal, isFalse);
    expect(intentos, 1);
    expect(profiles.profiles.single.username, 'cliente1');
    expect(storage.remoteAccountResult, '222222|error|Ese código ya venció, pide uno nuevo');
    expect(avisos.last, contains('ya venció'));
  });
}
