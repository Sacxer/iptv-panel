import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:media_kit/media_kit.dart';
import 'package:provider/provider.dart';
import 'package:window_manager/window_manager.dart';

import 'constants.dart';
import 'models/profile.dart';
import 'providers/app_update_provider.dart';
import 'providers/library_provider.dart';
import 'providers/portal_provider.dart';
import 'providers/profiles_provider.dart';
import 'providers/session_provider.dart';
import 'screens/profiles_screen.dart';
import 'screens/session_loader_screen.dart';
import 'services/device.dart';
import 'services/distribution.dart';
import 'services/native_network.dart';
import 'services/remote_account.dart';
import 'services/storage.dart';
import 'theme.dart';
import 'widgets/app_update_widgets.dart';

final GlobalKey<NavigatorState> navigatorKey = GlobalKey<NavigatorState>();

/// Para avisos breves que no dependen de una pantalla (p. ej. "Servidor encontrado…").
final GlobalKey<ScaffoldMessengerState> scaffoldMessengerKey =
    GlobalKey<ScaffoldMessengerState>();

void showGlobalNotice(String message) {
  scaffoldMessengerKey.currentState
    ?..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(
      content: Row(
        children: [
          const Icon(Icons.wifi_tethering_rounded, color: AppColors.success),
          const SizedBox(width: 12),
          Expanded(child: Text(message)),
        ],
      ),
      duration: const Duration(seconds: 4),
    ));
}

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  MediaKit.ensureInitialized();

  if (Device.isWindows) {
    await windowManager.ensureInitialized();
    const options = WindowOptions(
      title: AppConfig.appName,
      size: Size(1280, 760),
      minimumSize: Size(800, 520),
      center: true,
      backgroundColor: AppColors.background,
    );
    windowManager.waitUntilReadyToShow(options, () async {
      await windowManager.show();
      await windowManager.focus();
    });
  }

  await Device.init();
  NativeNetworkInfo.install();
  final storage = await Storage.init();
  // Código de activación que mandó el panel o el instalador del técnico (si la abrieron con uno).
  final codigo = await RemoteAccount.take();
  runApp(IptvApp(storage: storage, remoteCode: codigo));
}

class _BackIntent extends Intent {
  const _BackIntent();
}

class _FullScreenIntent extends Intent {
  const _FullScreenIntent();
}

class IptvApp extends StatelessWidget {
  final Storage storage;

  /// Código con el que abrieron la app: se canjea antes de entrar con la cuenta anterior.
  final String? remoteCode;
  const IptvApp({super.key, required this.storage, this.remoteCode});

  /// Actualizador propio: solo versión portal en Android. En la versión Play la constante
  /// es `false` y el compilador descarta todo ese código.
  static bool get _updater =>
      AppDistribution.updaterEnabled && AppUpdateController.supported;

  /// Entra con el perfil indicado dejando atrás lo que hubiera en pantalla (también el reproductor).
  static void _enter(Profile profile) {
    final nav = navigatorKey.currentState;
    final context = navigatorKey.currentContext;
    if (nav == null || context == null) return;
    context.read<PortalProvider>().stop();
    context.read<LibraryProvider>().clear();
    context.read<SessionProvider>().logout();
    nav.pushAndRemoveUntil(
      MaterialPageRoute(builder: (_) => const ProfilesScreen()),
      (_) => false,
    );
    nav.push(MaterialPageRoute(
      builder: (_) => SessionLoaderScreen(profile: profile),
    ));
  }

  RemoteAccount _remoteAccount(ProfilesProvider profiles) {
    final remote = RemoteAccount(
      storage: storage,
      profiles: profiles,
      onReady: _enter,
      onNotice: showGlobalNotice,
    )..listen();
    final code = remoteCode;
    if (code != null) {
      WidgetsBinding.instance.addPostFrameCallback((_) async {
        if (await remote.apply(code)) return;
        // No sirvió el código: la app entra como siempre, con la cuenta que ya tenía.
        final last = profiles.byId(profiles.lastProfileId);
        if (last != null && storage.autoLogin) _enter(last);
      });
    }
    return remote;
  }

  @override
  Widget build(BuildContext context) {
    return MultiProvider(
      providers: [
        Provider<Storage>.value(value: storage),
        ChangeNotifierProvider(create: (_) => ProfilesProvider(storage)),
        Provider<RemoteAccount>(
          lazy: false,
          create: (ctx) => _remoteAccount(ctx.read<ProfilesProvider>()),
        ),
        ChangeNotifierProvider(
          create: (ctx) => SessionProvider(
            storage,
            profiles: ctx.read<ProfilesProvider>(),
            onNotice: showGlobalNotice,
          ),
        ),
        ChangeNotifierProvider(create: (_) => LibraryProvider(storage)),
        ChangeNotifierProvider(
          create: (ctx) =>
              PortalProvider(storage, session: ctx.read<SessionProvider>()),
        ),
        if (AppDistribution.updaterEnabled && _updater)
          ChangeNotifierProvider(
            lazy: false,
            create: (ctx) => AppUpdateController(
              storage: storage,
              profiles: ctx.read<ProfilesProvider>(),
              session: ctx.read<SessionProvider>(),
              navigatorKey: navigatorKey,
            )..start(),
          ),
      ],
      child: MaterialApp(
        title: AppConfig.appName,
        debugShowCheckedModeBanner: false,
        theme: AppTheme.dark(),
        darkTheme: AppTheme.dark(),
        themeMode: ThemeMode.dark,
        navigatorKey: navigatorKey,
        scaffoldMessengerKey: scaffoldMessengerKey,
        shortcuts: {
          ...WidgetsApp.defaultShortcuts,
          // OK del control remoto.
          const SingleActivator(LogicalKeyboardKey.select): const ActivateIntent(),
          const SingleActivator(LogicalKeyboardKey.gameButtonA):
              const ActivateIntent(),
        },
        builder: (context, child) {
          return Shortcuts(
            shortcuts: const <ShortcutActivator, Intent>{
              SingleActivator(LogicalKeyboardKey.escape): _BackIntent(),
              SingleActivator(LogicalKeyboardKey.browserBack): _BackIntent(),
              SingleActivator(LogicalKeyboardKey.f11): _FullScreenIntent(),
              SingleActivator(LogicalKeyboardKey.enter, alt: true):
                  _FullScreenIntent(),
            },
            child: Actions(
              actions: <Type, Action<Intent>>{
                _BackIntent: CallbackAction<_BackIntent>(
                  onInvoke: (_) => navigatorKey.currentState?.maybePop(),
                ),
                _FullScreenIntent: CallbackAction<_FullScreenIntent>(
                  onInvoke: (_) => Device.toggleFullScreen(),
                ),
              },
              child: AppDistribution.updaterEnabled && _updater
                  ? AppUpdateGate(child: child ?? const SizedBox.shrink())
                  : child ?? const SizedBox.shrink(),
            ),
          );
        },
        home: ProfilesScreen(allowAutoLogin: remoteCode == null),
      ),
    );
  }
}
