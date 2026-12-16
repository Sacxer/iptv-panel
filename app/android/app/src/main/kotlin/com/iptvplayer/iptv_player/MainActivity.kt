package com.iptvplayer.iptv_player

import android.content.Intent
import android.view.KeyEvent
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine

class MainActivity : FlutterActivity() {
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        // Máscara y puerta de enlace reales para buscar el portal en la red (ambas versiones).
        NetworkInfoChannel.register(this, flutterEngine)
        // Cada distribución agrega lo suyo (src/play o src/portal).
        FlavorSetup.configure(this, flutterEngine)
        // Abrir al encender el TV box: solo la versión portal (en play responde "no disponible").
        AutoStartChannel.register(this, flutterEngine)
        // Código de activación que manda el panel o el instalador del técnico.
        RemoteAccountChannel.register(flutterEngine, intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        RemoteAccountChannel.onNewIntent(intent)
    }

    /**
     * Arregla el OK de los controles de TV box.
     *
     * Muchos TV box (Amlogic, Rockchip…) mandan el OK del control con el código físico de otra
     * tecla: por ejemplo 97, que en un teclado de PC es «Ctrl derecho». Android lo traduce bien a
     * DPAD_CENTER y el sistema responde, pero Flutter se queda con el código físico y trata la
     * pulsación como si fuera esa tecla rara, así que ningún botón de la app reacciona: el usuario
     * ve que el OK «no entra».
     *
     * Aquí se vuelve a armar la pulsación sin ese código físico (como la que manda el propio
     * Android), de modo que Flutter la reciba como el OK que es. Solo se tocan las teclas de
     * selección; el resto pasa tal cual.
     */
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val esSeleccion = event.keyCode == KeyEvent.KEYCODE_DPAD_CENTER ||
            event.keyCode == KeyEvent.KEYCODE_ENTER ||
            event.keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER ||
            event.keyCode == KeyEvent.KEYCODE_BUTTON_A
        // Códigos físicos de teclas de PC que no corresponden a un OK (Ctrl, Alt, Shift, Meta…):
        // si vienen con una tecla de selección, sobran.
        val fisicoRaro = event.scanCode != 0 && event.scanCode !in TECLAS_OK
        if (!esSeleccion || !fisicoRaro) return super.dispatchKeyEvent(event)

        val limpia = KeyEvent(
            event.downTime,
            event.eventTime,
            event.action,
            event.keyCode,
            event.repeatCount,
            0, // sin modificadores
            event.deviceId,
            0, // sin código físico: Flutter lo toma como el OK normal
            event.flags,
            event.source,
        )
        return super.dispatchKeyEvent(limpia)
    }

    private companion object {
        /** Códigos físicos que sí son de un OK de verdad (teclado y mandos normales). */
        val TECLAS_OK = setOf(28, 96, 232, 352, 353)
    }
}
