// Relé compartido: el servidor baja UNA sola copia del canal y se la reparte a todos los que lo
// estén viendo. Sirve para los canales que vienen de fuera (de un proveedor por internet): sin
// esto, cada cliente abre su propia conexión y se baja su propia copia, así que diez personas
// viendo el mismo canal gastan diez veces el ancho de banda de internet.
//
// Solo vale para canales continuos (MPEG-TS). Los HLS (.m3u8) se entregan como siempre.
import { Readable } from 'node:stream';

/** Relés encendidos: id del canal → Rele. */
const reles = new Map();

const UA = 'VLC/3.0.20 LibVLC/3.0.20';

/** Busca dónde empieza un paquete de video entero, para que el cliente arranque limpio. */
function inicioDePaquete(buf) {
  const limite = Math.min(buf.length - 376, 1880);
  for (let i = 0; i < limite; i++) {
    if (buf[i] === 0x47 && buf[i + 188] === 0x47 && buf[i + 376] === 0x47) return i;
  }
  return 0;
}

class Rele {
  constructor(streamId, urls, opciones) {
    this.streamId = streamId;
    this.urls = urls;
    this.opciones = opciones;
    this.clientes = new Set();
    this.buffer = [];
    this.bufferBytes = 0;
    this.bytesEntrada = 0;
    this.bytesSalida = 0;
    this.conectado = false;
    this.tipo = 'video/mp2t';
    this.desde = Date.now();
    this.vivo = true;
    this.controlador = new AbortController();
    this.temporizadorApagado = null;
    this.bucle();
  }

  /** Guarda los últimos segundos para que quien llegue después empiece a ver enseguida. */
  guardar(trozo) {
    this.buffer.push(trozo);
    this.bufferBytes += trozo.length;
    while (this.bufferBytes > this.opciones.bufferBytes && this.buffer.length > 1) {
      this.bufferBytes -= this.buffer.shift().length;
    }
  }

  repartir(trozo) {
    this.bytesEntrada += trozo.length;
    this.guardar(trozo);
    for (const res of this.clientes) {
      // Cliente que no da abasto (WiFi malo): se le corta a él, sin frenar a los demás.
      if (res.writableLength > this.opciones.maxAtrasoBytes) {
        this.clientes.delete(res);
        res.destroy();
        continue;
      }
      res.write(trozo);
      this.bytesSalida += trozo.length;
    }
  }

  async bucle() {
    let fallos = 0;
    while (this.vivo) {
      for (const url of this.urls) {
        if (!this.vivo) return;
        try {
          const upstream = await fetch(url, {
            headers: { 'User-Agent': UA },
            signal: this.controlador.signal,
            redirect: 'follow',
          });
          if (!upstream.ok || !upstream.body) {
            await upstream.body?.cancel().catch(() => {});
            continue;
          }
          this.tipo = upstream.headers.get('content-type') || 'video/mp2t';
          this.conectado = true;
          fallos = 0;
          for await (const trozo of Readable.fromWeb(upstream.body)) {
            if (!this.vivo) return;
            this.repartir(Buffer.from(trozo));
          }
        } catch {
          // Se cayó el origen: se prueba la siguiente fuente y luego se reintenta.
        }
        this.conectado = false;
        if (!this.vivo) return;
      }
      fallos++;
      await new Promise((r) => setTimeout(r, Math.min(1000 * fallos, 10_000)));
    }
  }

  entra(res) {
    clearTimeout(this.temporizadorApagado);
    this.temporizadorApagado = null;
    const guardado = Buffer.concat(this.buffer);
    if (guardado.length > 376) res.write(guardado.subarray(inicioDePaquete(guardado)));
    this.clientes.add(res);
  }

  sale(res) {
    this.clientes.delete(res);
    if (this.clientes.size === 0 && !this.temporizadorApagado) {
      // Se deja encendido un rato: quien cambia de canal y vuelve no hace reconectar el origen.
      this.temporizadorApagado = setTimeout(() => this.apagar(), this.opciones.esperaApagadoMs);
      this.temporizadorApagado.unref?.();
    }
  }

  apagar() {
    this.vivo = false;
    clearTimeout(this.temporizadorApagado);
    this.controlador.abort();
    for (const res of this.clientes) res.end();
    this.clientes.clear();
    this.buffer = [];
    this.bufferBytes = 0;
    if (reles.get(this.streamId) === this) reles.delete(this.streamId);
  }
}

function opcionesDe(settings) {
  const mb = (v, porDefecto) => Math.max(0.25, Math.min(64, Number(v) || porDefecto)) * 1024 * 1024;
  return {
    bufferBytes: mb(settings?.relay_buffer_mb, 2),
    maxAtrasoBytes: mb(settings?.relay_max_backlog_mb, 8),
    esperaApagadoMs: Math.max(0, Math.min(600, Number(settings?.relay_linger_seconds ?? 30))) * 1000,
  };
}

/**
 * Entrega el canal desde el relé compartido. Si nadie lo estaba viendo, abre la única conexión
 * con el origen; si ya estaba encendido, el cliente se cuelga de ella sin gastar internet.
 */
export function serveFromRelay(req, res, { streamId, urls, settings }) {
  let rele = reles.get(streamId);
  if (!rele || !rele.vivo) {
    rele = new Rele(streamId, urls, opcionesDe(settings));
    reles.set(streamId, rele);
  }
  res.statusCode = 200;
  res.setHeader('Content-Type', rele.tipo || 'video/mp2t');
  res.setHeader('Cache-Control', 'no-cache, no-store');
  res.flushHeaders?.();
  rele.entra(res);
  const salir = () => rele.sale(res);
  res.on('close', salir);
  res.on('error', salir);
  return undefined;
}

/** Para el panel: qué canales están encendidos, cuánta gente los ve y cuánto se ahorra. */
export function relayStats() {
  return [...reles.values()].map((r) => ({
    stream_id: r.streamId,
    viewers: r.clientes.size,
    connected: r.conectado,
    uptime_seconds: Math.round((Date.now() - r.desde) / 1000),
    in_mbps: Number(((r.bytesEntrada * 8) / Math.max(1, (Date.now() - r.desde) / 1000) / 1e6).toFixed(2)),
    out_mbps: Number(((r.bytesSalida * 8) / Math.max(1, (Date.now() - r.desde) / 1000) / 1e6).toFixed(2)),
  }));
}

/** Apaga todos los relés (al cerrar el servidor y en las pruebas). */
export function stopRelays() {
  for (const r of [...reles.values()]) r.apagar();
  reles.clear();
}
