import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:iptv_player/services/video_fit.dart';

void main() {
  const tvAncha = Size(1920, 1080);

  group('ajuste automático de cada canal', () {
    test('un canal 16:9 llena la pantalla ancha', () {
      expect(ajusteAutomatico(1920, 1080, tvAncha), BoxFit.cover);
    });

    test('un canal con bordes negros pequeños también la llena', () {
      // 1920x1040: trae una franja negra arriba y abajo metida en la imagen.
      expect(ajusteAutomatico(1920, 1040, tvAncha), BoxFit.cover);
    });

    test('un canal 4:3 se respeta entero, no se recorta', () {
      expect(ajusteAutomatico(720, 540, tvAncha), BoxFit.contain);
    });

    test('un canal de cine muy ancho se respeta entero', () {
      expect(ajusteAutomatico(1920, 800, tvAncha), BoxFit.contain);
    });

    test('mientras no se sabe el tamaño, no recorta nada', () {
      expect(ajusteAutomatico(0, 0, tvAncha), BoxFit.contain);
      expect(ajusteAutomatico(1920, 1080, Size.zero), BoxFit.contain);
    });

    test('en una pantalla 4:3 manda el formato de la pantalla', () {
      const tv43 = Size(1024, 768);
      expect(ajusteAutomatico(720, 540, tv43), BoxFit.cover);
      expect(ajusteAutomatico(1920, 1080, tv43), BoxFit.contain);
    });
  });
}
