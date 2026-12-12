import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../services/device.dart';
import '../theme.dart';
import 'focusable_card.dart';

/// Ayudas de diseño adaptable.
class Responsive {
  Responsive._();

  /// Pantalla grande (TV, escritorio, tablet horizontal): barra lateral.
  static bool isWide(BuildContext context) =>
      Device.isTv || MediaQuery.sizeOf(context).width >= 840;

  static bool isTv(BuildContext context) => Device.isTv;

  static double posterMaxExtent(BuildContext context) =>
      Device.isTv ? 150 : (MediaQuery.sizeOf(context).width < 500 ? 130 : 165);
}

/// Imagen de red en caché con marcador de posición.
class NetImage extends StatelessWidget {
  final String? url;
  final BoxFit fit;
  final IconData placeholderIcon;
  final double? width;
  final double? height;
  final int? memCacheWidth;

  const NetImage({
    super.key,
    required this.url,
    this.fit = BoxFit.cover,
    this.placeholderIcon = Icons.tv,
    this.width,
    this.height,
    this.memCacheWidth = 320,
  });

  Widget _placeholder() => Container(
        width: width,
        height: height,
        color: AppColors.surfaceHigh,
        alignment: Alignment.center,
        child: Icon(placeholderIcon, color: AppColors.textMuted, size: 28),
      );

  @override
  Widget build(BuildContext context) {
    final u = url;
    if (u == null || u.isEmpty || !(u.startsWith('http'))) {
      return _placeholder();
    }
    return CachedNetworkImage(
      imageUrl: u,
      fit: fit,
      width: width,
      height: height,
      memCacheWidth: memCacheWidth,
      fadeInDuration: const Duration(milliseconds: 150),
      placeholder: (_, _) => _placeholder(),
      errorWidget: (_, _, _) => _placeholder(),
    );
  }
}

/// Indicador de carga con mensaje.
class LoadingView extends StatelessWidget {
  final String message;
  const LoadingView({super.key, this.message = 'Cargando…'});

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const SizedBox(
              width: 42, height: 42, child: CircularProgressIndicator()),
          const SizedBox(height: 16),
          Text(message,
              textAlign: TextAlign.center,
              style: const TextStyle(color: AppColors.textSecondary)),
        ],
      ),
    );
  }
}

/// Mensaje de error con botón Reintentar.
class ErrorView extends StatelessWidget {
  final String message;
  final VoidCallback? onRetry;
  final String title;

  /// Acción adicional junto a "Reintentar" (p. ej. "Buscar servidor").
  final Widget? secondary;

  const ErrorView({
    super.key,
    required this.message,
    this.onRetry,
    this.title = 'Algo salió mal',
    this.secondary,
  });

  @override
  Widget build(BuildContext context) {
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(24),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 480),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(Icons.cloud_off_rounded,
                  size: 56, color: AppColors.textMuted),
              const SizedBox(height: 12),
              Text(title,
                  style: const TextStyle(
                      fontSize: 20, fontWeight: FontWeight.w700)),
              const SizedBox(height: 8),
              Text(message,
                  textAlign: TextAlign.center,
                  style: const TextStyle(color: AppColors.textSecondary)),
              if (onRetry != null || secondary != null) ...[
                const SizedBox(height: 20),
                Wrap(
                  alignment: WrapAlignment.center,
                  spacing: 12,
                  runSpacing: 12,
                  children: [
                    if (onRetry != null)
                      TvButton(
                        label: 'Reintentar',
                        icon: Icons.refresh,
                        primary: true,
                        autofocus: true,
                        onPressed: onRetry,
                      ),
                    ?secondary,
                  ],
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

/// Estado vacío.
class EmptyView extends StatelessWidget {
  final String message;
  final IconData icon;
  final Widget? action;

  const EmptyView({
    super.key,
    required this.message,
    this.icon = Icons.inbox_outlined,
    this.action,
  });

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 56, color: AppColors.textMuted),
            const SizedBox(height: 12),
            Text(message,
                textAlign: TextAlign.center,
                style: const TextStyle(
                    color: AppColors.textSecondary, fontSize: 16)),
            if (action != null) ...[const SizedBox(height: 20), action!],
          ],
        ),
      ),
    );
  }
}

/// Campo de texto manejable con el control remoto de un TV box.
///
/// En un televisor no hay ratón ni teclado: el foco se mueve con las flechas y se entra con OK.
/// Un `TextField` normal se traga las flechas (mueve el cursor dentro del texto), así que al
/// llegar al primer campo ya no se puede salir de él. Además, el OK del control (DPAD_CENTER)
/// no abre el teclado en pantalla; solo lo hace ENTER, que muchos controles no envían.
///
/// Por eso aquí hay dos focos: el de fuera, que es el que recorren las flechas, y el de dentro,
/// que es el del texto y solo recibe el foco al pulsar OK. Al cerrar el teclado (Atrás) el foco
/// vuelve al de fuera y las flechas siguen moviéndose entre controles.
class TvTextField extends StatefulWidget {
  final TextEditingController controller;
  final String label;
  final String? hint;
  final bool obscure;
  final TextInputType? keyboardType;
  final TextInputAction? textInputAction;
  final ValueChanged<String>? onChanged;
  final ValueChanged<String>? onSubmitted;
  final bool autofocus;

  /// Foco del campo (el de fuera): sirve para llevar el foco aquí desde otra parte.
  final FocusNode? focusNode;
  final Widget? prefixIcon;
  final Widget? suffix;
  final String? errorText;

  /// Para campos como el código de activación: dígitos grandes y centrados.
  final bool big;
  final int? maxLength;
  final List<TextInputFormatter>? inputFormatters;

  const TvTextField({
    super.key,
    required this.controller,
    required this.label,
    this.hint,
    this.obscure = false,
    this.keyboardType,
    this.textInputAction,
    this.onChanged,
    this.onSubmitted,
    this.autofocus = false,
    this.focusNode,
    this.prefixIcon,
    this.suffix,
    this.errorText,
    this.big = false,
    this.maxLength,
    this.inputFormatters,
  });

  @override
  State<TvTextField> createState() => _TvTextFieldState();
}

class _TvTextFieldState extends State<TvTextField> {
  /// Teclas que abren el teclado: OK del control, ENTER y el botón A de un mando.
  static final _abrir = <LogicalKeyboardKey>{
    LogicalKeyboardKey.select,
    LogicalKeyboardKey.enter,
    LogicalKeyboardKey.numpadEnter,
    LogicalKeyboardKey.space,
    LogicalKeyboardKey.gameButtonA,
  };

  FocusNode? _creado;
  final FocusNode _texto =
      FocusNode(debugLabel: 'campo-texto', skipTraversal: true);
  bool _escribiendo = false;
  bool _tecladoVisto = false;

  FocusNode get _campo =>
      widget.focusNode ?? (_creado ??= FocusNode(debugLabel: 'campo'));

  @override
  void initState() {
    super.initState();
    _texto.addListener(_cambioTexto);
    _campo.addListener(_cambioCampo);
    if (widget.autofocus) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        // En televisor el foco se queda en el campo y el teclado lo abre el OK; con pantalla
        // táctil se empieza a escribir directamente, como siempre.
        if (Device.isTv) {
          _campo.requestFocus();
        } else {
          _texto.requestFocus();
        }
      });
    }
  }

  @override
  void dispose() {
    _texto.removeListener(_cambioTexto);
    _campo.removeListener(_cambioCampo);
    _texto.dispose();
    _creado?.dispose();
    super.dispose();
  }

  void _cambioTexto() {
    if (!mounted) return;
    setState(() {
      _escribiendo = _texto.hasFocus;
      if (!_escribiendo) _tecladoVisto = false;
    });
  }

  void _cambioCampo() {
    if (mounted) setState(() {});
  }

  /// Entra a escribir: pasa el foco al texto y abre el teclado en pantalla.
  void _escribir() {
    if (_escribiendo) return;
    _texto.requestFocus();
    SystemChannels.textInput.invokeMethod('TextInput.show');
  }

  /// Sale del texto sin salir del campo, para que las flechas vuelvan a mover el foco.
  void _soltar() {
    if (!_escribiendo) return;
    _campo.requestFocus();
  }

  KeyEventResult _teclas(FocusNode node, KeyEvent e) {
    if (e is! KeyDownEvent) return KeyEventResult.ignored;
    if (!_escribiendo && _abrir.contains(e.logicalKey)) {
      _escribir();
      return KeyEventResult.handled;
    }
    // Si el teclado está cerrado y la flecha llega hasta aquí, se sale del texto y se sigue
    // moviendo el foco en esa dirección.
    if (_escribiendo) {
      final direcciones = <LogicalKeyboardKey, TraversalDirection>{
        LogicalKeyboardKey.arrowDown: TraversalDirection.down,
        LogicalKeyboardKey.arrowUp: TraversalDirection.up,
      };
      final dir = direcciones[e.logicalKey];
      if (dir != null) {
        _soltar();
        _campo.focusInDirection(dir);
        return KeyEventResult.handled;
      }
    }
    return KeyEventResult.ignored;
  }

  @override
  Widget build(BuildContext context) {
    // Atrás cierra el teclado pero deja el foco dentro del texto: ahí las flechas no moverían
    // nada. Al ver que el teclado se cerró, se devuelve el foco al campo.
    final tecladoAbierto = MediaQuery.viewInsetsOf(context).bottom > 0;
    if (_escribiendo) {
      if (tecladoAbierto) {
        _tecladoVisto = true;
      } else if (_tecladoVisto) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) _soltar();
        });
      }
    }
    _texto.skipTraversal = true;
    final marcado = _campo.hasPrimaryFocus && !_escribiendo;

    return Focus(
      focusNode: _campo,
      onKeyEvent: _teclas,
      child: Container(
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(12),
          border: Border.all(
            color: marcado ? AppColors.focus : Colors.transparent,
            width: 2.5,
          ),
        ),
        child: TextField(
          controller: widget.controller,
          focusNode: _texto,
          obscureText: widget.obscure,
          keyboardType: widget.keyboardType,
          textInputAction: widget.textInputAction ?? TextInputAction.next,
          onChanged: widget.onChanged,
          onSubmitted: (v) {
            _soltar();
            widget.onSubmitted?.call(v);
          },
          onTapOutside: (_) => _soltar(),
          autocorrect: false,
          enableSuggestions: !widget.obscure,
          maxLength: widget.maxLength,
          inputFormatters: widget.inputFormatters,
          textAlign: widget.big ? TextAlign.center : TextAlign.start,
          style: widget.big
              ? const TextStyle(fontSize: 38, fontWeight: FontWeight.w800, letterSpacing: 10)
              : const TextStyle(fontSize: 16),
          decoration: InputDecoration(
            counterText: widget.maxLength != null ? '' : null,
            labelText: widget.label,
            hintText: marcado && widget.hint == null
                ? 'Pulse OK para escribir'
                : widget.hint,
            prefixIcon: widget.prefixIcon,
            suffixIcon: widget.suffix,
            errorText: widget.errorText,
          ),
        ),
      ),
    );
  }
}

/// Encabezado de sección.
class SectionTitle extends StatelessWidget {
  final String title;
  final Widget? trailing;
  const SectionTitle(this.title, {super.key, this.trailing});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(4, 8, 4, 10),
      child: Row(
        children: [
          Expanded(
            child: Text(title,
                style: const TextStyle(
                    fontSize: 20, fontWeight: FontWeight.w700)),
          ),
          ?trailing,
        ],
      ),
    );
  }
}

String two(int n) => n.toString().padLeft(2, '0');

String formatTime(DateTime d) => '${two(d.hour)}:${two(d.minute)}';

String formatDate(DateTime d) => '${two(d.day)}/${two(d.month)}/${d.year}';

String formatDateTime(DateTime d) => '${formatDate(d)} ${formatTime(d)}';

String formatDuration(Duration d) {
  final h = d.inHours;
  final m = d.inMinutes.remainder(60);
  final s = d.inSeconds.remainder(60);
  return h > 0 ? '$h:${two(m)}:${two(s)}' : '${two(m)}:${two(s)}';
}

void showSnack(BuildContext context, String message) {
  ScaffoldMessenger.maybeOf(context)
    ?..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(message)));
}

/// Diálogo de confirmación enfocable.
Future<bool> confirmDialog(
  BuildContext context, {
  required String title,
  required String message,
  String confirm = 'Aceptar',
  String cancel = 'Cancelar',
  bool danger = false,
}) async {
  final result = await showDialog<bool>(
    context: context,
    builder: (ctx) => AlertDialog(
      title: Text(title),
      content: Text(message),
      actions: [
        TvButton(
          label: cancel,
          autofocus: true,
          dense: true,
          onPressed: () => Navigator.of(ctx).pop(false),
        ),
        TvButton(
          label: confirm,
          primary: !danger,
          danger: danger,
          dense: true,
          onPressed: () => Navigator.of(ctx).pop(true),
        ),
      ],
    ),
  );
  return result ?? false;
}
