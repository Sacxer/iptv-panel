import 'package:flutter/widgets.dart';

/// Decide sola cómo encaja cada canal en la pantalla.
///
/// Si la imagen del canal es casi del mismo formato que la pantalla, la llena y se come los
/// bordes negros que muchos canales traen metidos en la propia imagen. Si es de formato muy
/// distinto (un 4:3 en un televisor ancho), la respeta entera para no recortar a la gente.
BoxFit ajusteAutomatico(int ancho, int alto, Size pantalla, {double margen = 0.12}) {
  if (ancho <= 0 || alto <= 0) return BoxFit.contain;
  if (pantalla.width <= 0 || pantalla.height <= 0) return BoxFit.contain;
  final formatoVideo = ancho / alto;
  final formatoPantalla = pantalla.width / pantalla.height;
  final diferencia = (formatoVideo - formatoPantalla).abs() / formatoPantalla;
  return diferencia <= margen ? BoxFit.cover : BoxFit.contain;
}
