import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../constants.dart';
import '../models/profile.dart';
import '../providers/profiles_provider.dart';
import '../services/api_exception.dart';
import '../services/device.dart';
import '../services/portal_api.dart';
import '../theme.dart';
import '../widgets/common.dart';
import '../widgets/focusable_card.dart';
import 'session_loader_screen.dart';

/// Activación con código: el cliente escribe los seis dígitos que le dio el operador y queda
/// conectado. La app ya trae adentro la dirección del portal, así que no hay que teclear nada más.
///
/// Si el equipo deja leer su MAC también la muestra: registrándola en el panel, entra sola.
class ActivationScreen extends StatefulWidget {
  const ActivationScreen({super.key});

  @override
  State<ActivationScreen> createState() => _ActivationScreenState();
}

class _ActivationScreenState extends State<ActivationScreen> {
  final _codigo = TextEditingController();
  final _foco = FocusNode(debugLabel: 'codigo-activacion');
  bool _activando = false;
  String? _error;
  Timer? _espera;

  @override
  void initState() {
    super.initState();
    if (Device.mac.isNotEmpty && AppConfig.tienePortalPropio) unawaited(_preguntarPorMac());
  }

  /// Pregunta cada 20 segundos, mientras esta pantalla esté abierta.
  Future<void> _preguntarPorMac() async {
    final r = await activarPorMac();
    if (!mounted) return;
    final cuenta = r.cuenta;
    if (cuenta != null && !_activando) {
      setState(() => _activando = true);
      await _entrar(cuenta);
      return;
    }
    if (r.seguir) _espera = Timer(const Duration(seconds: 20), _preguntarPorMac);
  }

  @override
  void dispose() {
    _espera?.cancel();
    _codigo.dispose();
    _foco.dispose();
    super.dispose();
  }

  bool get _completo => _codigo.text.replaceAll(RegExp(r'\D'), '').length == 6;

  Future<void> _activar() async {
    final code = _codigo.text.replaceAll(RegExp(r'\D'), '');
    if (code.length != 6) {
      setState(() => _error = 'El código son seis dígitos');
      return;
    }
    setState(() {
      _activando = true;
      _error = null;
    });

    ActivationResult cuenta;
    try {
      cuenta = await activarEnPortalPropio(code: code);
    } on ApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _activando = false;
        _error = e.message;
      });
      return;
    }
    if (!mounted) return;
    await _entrar(cuenta);
  }

  Future<void> _entrar(ActivationResult cuenta) async {
    _espera?.cancel();
    final profiles = context.read<ProfilesProvider>();
    final perfil = Profile(
      id: ProfilesProvider.newId(),
      name: cuenta.serverName.isNotEmpty ? cuenta.serverName : AppConfig.appName,
      type: ProfileType.xtream,
      serverUrl: cuenta.serverUrl,
      username: cuenta.username,
      password: cuenta.password,
      createdAt: DateTime.now().millisecondsSinceEpoch ~/ 1000,
      portalUrls: AppConfig.portalUrls,
    );
    await profiles.save(perfil);
    await profiles.markUsed(perfil);
    if (!mounted) return;
    setState(() => _activando = false);
    Navigator.of(context).pushReplacement(
      MaterialPageRoute(builder: (_) => SessionLoaderScreen(profile: perfil)),
    );
  }

  @override
  Widget build(BuildContext context) {
    final narrow = MediaQuery.sizeOf(context).width < 600;
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: EdgeInsets.symmetric(horizontal: narrow ? 20 : 48, vertical: 28),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 520),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    children: [
                      Container(
                        padding: const EdgeInsets.all(10),
                        decoration: BoxDecoration(
                          color: AppColors.accent,
                          borderRadius: BorderRadius.circular(12),
                        ),
                        child: const Icon(Icons.live_tv_rounded, size: 28),
                      ),
                      const SizedBox(width: 14),
                      const Expanded(
                        child: Text(
                          AppConfig.appName,
                          style: TextStyle(fontSize: 26, fontWeight: FontWeight.w800),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 30),
                  const Text(
                    'Escriba su código',
                    style: TextStyle(fontSize: 24, fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 8),
                  const Text(
                    'Son los seis números que le dio su proveedor. No hace falta nada más: '
                    'ni direcciones, ni usuario, ni contraseña.',
                    style: TextStyle(color: AppColors.textSecondary),
                  ),
                  const SizedBox(height: 26),
                  TvTextField(
                    controller: _codigo,
                    focusNode: _foco,
                    autofocus: true,
                    label: 'Código de activación',
                    hint: '000000',
                    big: true,
                    maxLength: 6,
                    keyboardType: TextInputType.number,
                    textInputAction: TextInputAction.done,
                    inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                    errorText: _error,
                    onChanged: (_) => setState(() => _error = null),
                    onSubmitted: (_) => _activar(),
                  ),
                  const SizedBox(height: 22),
                  TvButton(
                    label: _activando ? 'Activando…' : 'Activar',
                    icon: Icons.check_rounded,
                    primary: true,
                    onPressed: _activando || !_completo ? null : _activar,
                  ),
                  const SizedBox(height: 10),
                  Text(
                    'Si el código no sirve, pida uno nuevo a su proveedor: cada código se usa una sola vez.',
                    style: const TextStyle(color: AppColors.textSecondary, fontSize: 13),
                  ),
                  if (Device.mac.isNotEmpty) ...[
                    const SizedBox(height: 22),
                    Text(
                      'MAC de este equipo: ${Device.mac}',
                      style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w600),
                    ),
                    const SizedBox(height: 4),
                    const Text(
                      'También puede dictársela a su proveedor: al registrarla, la app entra sola.',
                      style: TextStyle(color: AppColors.textSecondary, fontSize: 13),
                    ),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
