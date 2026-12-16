package com.iptvplayer.iptv_player

import android.content.Intent
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

/**
 * Cuenta enviada a distancia: el panel (por el agente del TV box) o el instalador del técnico abren la
 * app con un código de activación y ella lo canjea sola, sin que nadie escriba nada en el televisor:
 *
 *   am start -n com.iptvplayer.app/com.iptvplayer.iptv_player.MainActivity --es codigo 123456
 *
 * Solo viaja el código (seis dígitos, un solo uso, vence); nunca el usuario ni la contraseña, y la app
 * lo canjea únicamente en el portal que trae adentro.
 */
object RemoteAccountChannel {
    private const val CHANNEL = "iptv_player/remote_account"
    private const val EXTRA = "codigo"
    private val CODIGO = Regex("^\\d{6}$")

    private var channel: MethodChannel? = null
    private var pendiente: String? = null

    fun register(engine: FlutterEngine, intent: Intent?) {
        guardar(intent)
        channel = MethodChannel(engine.dartExecutor.binaryMessenger, CHANNEL).apply {
            setMethodCallHandler { call, result ->
                when (call.method) {
                    // Se entrega una sola vez: al volver a abrir la pantalla no se canjea de nuevo.
                    "take" -> {
                        result.success(pendiente)
                        pendiente = null
                    }
                    else -> result.notImplemented()
                }
            }
        }
    }

    /** La app ya estaba abierta: se avisa a Dart para que recoja el código. */
    fun onNewIntent(intent: Intent?) {
        if (guardar(intent)) channel?.invokeMethod("nuevo", null)
    }

    private fun guardar(intent: Intent?): Boolean {
        val codigo = intent?.getStringExtra(EXTRA)?.trim() ?: return false
        // Se quita del intent: si Android recrea la pantalla, vuelve a entregar el mismo.
        intent.removeExtra(EXTRA)
        if (!CODIGO.matches(codigo)) return false
        pendiente = codigo
        return true
    }
}
