// Relé compartido: el servidor baja UNA sola copia del canal y se la reparte a todos los que lo
// estén viendo. Sirve para los canales que vienen de fuera (de un proveedor por internet): sin
// esto, cada cliente abre su propia conexión y se baja su propia copia, así que diez personas
// viendo el mismo canal gastan diez veces el ancho de banda de internet.
//
// Solo vale para canales continuos (MPEG-TS). Los HLS (.m3u8) se entregan como siempre.
//
// Con `recodificar` el relé no copia los bytes tal cual: pasa el canal por ffmpeg y lo deja en
// H.264. Eso es para los canales que llegan en MPEG-2, que los aparatos Android no saben decodificar
// (se oye el audio y la pantalla queda negra). Se recodifica una sola vez por canal, no por cliente,
// y solo mientras alguien lo esté viendo.
import { Readable } from 'node:stream';
import { spawn } from 'node:child_process';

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
    // Un relé fijo se queda encendido aunque nadie lo esté viendo: así el primero que entra
    // arranca al instante y el origen ve una sola conexión estable.
    this.fijo = false;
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
    // Hasta no ver lo que manda el origen no se sabe si se puede repartir. Si resulta ser una lista HLS
    // o una página de error, no es video continuo: a esos clientes se les redirige como siempre, porque
    // repartir el texto de la lista como si fuera video deja la pantalla en negro.
    this.sirve = null;
    this.motivo = '';
    this.proceso = null;
    this.recodifica = Boolean(opciones.recodificar);
    this.intentosVacios = 0;
    this.urlFinal = urls[0] || '';
    this.listo = new Promise((r) => { this.avisarListo = r; });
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
    if (this.recodifica) return this.bucleFfmpeg();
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
          this.urlFinal = upstream.url || url;
          this.conectado = true;
          fallos = 0;
          let revisado = this.sirve !== null;
          for await (const trozo of Readable.fromWeb(upstream.body)) {
            if (!this.vivo) return;
            const buf = Buffer.from(trozo);
            if (!revisado) {
              revisado = true;
              if (!esVideoContinuo(this.tipo, this.urlFinal, buf)) {
                this.sirve = false;
                this.avisarListo();
                this.apagar();
                return;
              }
              this.sirve = true;
              this.avisarListo();
            }
            this.repartir(buf);
          }
        } catch {
          // Se cayó el origen: se prueba la siguiente fuente y luego se reintenta.
        }
        this.conectado = false;
        if (!this.vivo) return;
      }
      fallos++;
      // Ni una fuente respondió: que el primer cliente no se quede esperando.
      if (this.sirve === null && fallos >= this.urls.length) this.avisarListo();
      await new Promise((r) => setTimeout(r, Math.min(1000 * fallos, 10_000)));
    }
  }

  /**
   * Igual que el bucle normal, pero el canal lo trae ffmpeg ya convertido a H.264. Si ffmpeg no
   * logra entregar video (no está, le falta el chip, la fuente no sirve), se marca el relé como
   * «no sirve» y el cliente recibe el canal como antes: nada queda peor que ahora.
   */
  async bucleFfmpeg() {
    let fallos = 0;
    while (this.vivo) {
      for (const url of this.urls) {
        if (!this.vivo) return;
        const bytesAntes = this.bytesEntrada;
        const arranque = Date.now();
        try {
          await this.correrFfmpeg(url);
        } catch (e) {
          this.motivo = String(e?.message || e).slice(0, 300);
        }
        this.conectado = false;
        if (!this.vivo) return;
        const dioVideo = this.bytesEntrada > bytesAntes;
        if (dioVideo) {
          this.intentosVacios = 0;
          fallos = 0;
        } else if (Date.now() - arranque < 15_000) {
          // Ni un byte y se murió enseguida: casi seguro es ffmpeg y no la fuente.
          this.intentosVacios++;
        }
        if (this.intentosVacios >= 2 && this.sirve !== true) {
          this.sirve = false;
          this.avisarListo();
          this.apagar();
          return;
        }
      }
      fallos++;
      if (this.sirve === null && fallos >= this.urls.length) this.avisarListo();
      await new Promise((r) => setTimeout(r, Math.min(1000 * fallos, 10_000)));
    }
  }

  /** Levanta ffmpeg para una fuente y reparte lo que salga, hasta que termine. */
  correrFfmpeg(url) {
    const o = this.opciones;
    const proceso = spawn(o.ffmpeg, argumentosFfmpeg(url, o), { stdio: ['ignore', 'pipe', 'pipe'] });
    this.proceso = proceso;
    this.urlFinal = url;
    this.tipo = 'video/mp2t';
    let errores = '';
    proceso.stderr.on('data', (d) => { errores = (errores + d.toString()).slice(-600); });
    proceso.stdout.on('data', (trozo) => {
      if (!this.vivo) return;
      const buf = Buffer.from(trozo);
      if (this.sirve !== true) {
        if (buf[0] !== 0x47 && inicioDePaquete(buf) === 0 && buf.length > 376) return;
        this.sirve = true;
        this.conectado = true;
        this.motivo = '';
        this.avisarListo();
      }
      this.repartir(buf);
    });
    return new Promise((resolver) => {
      const fin = (codigo) => {
        if (this.proceso === proceso) this.proceso = null;
        if (this.bytesEntrada === 0 || this.sirve !== true) {
          this.motivo = (errores.split('\n').filter(Boolean).pop() || `ffmpeg terminó (${codigo})`).slice(0, 300);
        }
        resolver();
      };
      proceso.on('error', (e) => { this.motivo = `no se pudo arrancar ffmpeg: ${e.message}`; fin(-1); });
      proceso.on('close', fin);
    });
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
    if (this.fijo) return;
    if (this.clientes.size === 0 && !this.temporizadorApagado) {
      // Se deja encendido un rato: quien cambia de canal y vuelve no hace reconectar el origen.
      this.temporizadorApagado = setTimeout(() => this.apagar(), this.opciones.esperaApagadoMs);
      this.temporizadorApagado.unref?.();
    }
  }

  apagar() {
    this.vivo = false;
    this.avisarListo?.();
    if (this.proceso) {
      this.proceso.kill('SIGKILL');
      this.proceso = null;
    }
    clearTimeout(this.temporizadorApagado);
    this.controlador.abort();
    for (const res of this.clientes) res.end();
    this.clientes.clear();
    this.buffer = [];
    this.bufferBytes = 0;
    if (reles.get(this.streamId) === this) reles.delete(this.streamId);
  }
}

/**
 * ¿Lo que manda el origen es video continuo (MPEG-TS), que es lo único que se puede repartir?
 * Una lista HLS o una página de error no lo son: repartirlas deja a todo el mundo en negro.
 */
export function esVideoContinuo(tipo, url, primerosBytes) {
  const t = String(tipo || '').toLowerCase();
  if (t.includes('mpegurl') || t.includes('text/html') || t.includes('application/json')) return false;
  if (/\.m3u8(\?|$)/i.test(String(url || ''))) return false;
  const inicio = primerosBytes.subarray(0, 8).toString('latin1');
  if (inicio.startsWith('#EXTM3U') || inicio.startsWith('<')) return false;
  // Un flujo MPEG-TS lleva un 0x47 cada 188 bytes. Si no aparece ese patrón, no es video continuo.
  if (primerosBytes.length < 376) return true; // muy poco para juzgar: se le da el beneficio de la duda
  const limite = Math.min(primerosBytes.length - 376, 1880);
  for (let i = 0; i <= limite; i++) {
    if (primerosBytes[i] === 0x47 && primerosBytes[i + 188] === 0x47 && primerosBytes[i + 376] === 0x47) return true;
  }
  return false;
}

function opcionesDe(settings, recodificar = false, copiarVideo = false) {
  const mb = (v, porDefecto) => Math.max(0.25, Math.min(64, Number(v) || porDefecto)) * 1024 * 1024;
  const num = (v, porDefecto, min, max) => Math.max(min, Math.min(max, Number(v) || porDefecto));
  return {
    bufferBytes: mb(settings?.relay_buffer_mb, 2),
    maxAtrasoBytes: mb(settings?.relay_max_backlog_mb, 8),
    esperaApagadoMs: Math.max(0, Math.min(600, Number(settings?.relay_linger_seconds ?? 30))) * 1000,
    recodificar,
    copiarVideo: Boolean(copiarVideo),
    ffmpeg: String(settings?.recode_ffmpeg || 'ffmpeg'),
    chip: ['auto', 'vaapi', 'cpu'].includes(settings?.recode_hardware) ? settings.recode_hardware : 'auto',
    dispositivo: String(settings?.recode_device || '/dev/dri/renderD128'),
    videoKbps: num(settings?.recode_video_kbps, 2000, 300, 20_000),
    // Menos número = mejor imagen y más datos. 24 se ve bien en canales SD.
    calidad: num(settings?.recode_qp, 24, 18, 35),
    audioKbps: num(settings?.recode_audio_kbps, 128, 48, 512),
  };
}

/**
 * Receta de ffmpeg: con el chip de video (VAAPI) cuesta casi nada de procesador; si el chip no está,
 * `cpu` lo hace con x264 en modo rápido. La salida es siempre MPEG-TS con H.264 y audio AAC, que es
 * lo que entienden todas las apps.
 */
export function argumentosFfmpeg(url, o) {
  // Ya viene en H.264: no se toca el video, solo se reempaqueta como flujo continuo. Cuesta
  // prácticamente nada y sirve para que una lista HLS llegue como TS a cualquier app.
  if (o.copiarVideo) {
    return [
      '-hide_banner', '-nostdin', '-loglevel', 'error',
      '-fflags', '+genpts+discardcorrupt', '-user_agent', UA,
      '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5',
      '-i', url,
      '-c', 'copy', '-f', 'mpegts', '-flush_packets', '1', 'pipe:1',
    ];
  }
  const comunes = [
    '-hide_banner', '-nostdin', '-loglevel', 'error',
    '-fflags', '+genpts+discardcorrupt', '-user_agent', UA,
    '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5',
  ];
  const salida = [
    '-c:a', 'aac', '-b:a', `${o.audioKbps}k`, '-ac', '2',
    '-f', 'mpegts', '-flush_packets', '1', 'pipe:1',
  ];
  if (o.chip === 'cpu') {
    return [
      ...comunes, '-i', url,
      '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-profile:v', 'main',
      '-b:v', `${o.videoKbps}k`, '-maxrate', `${Math.round(o.videoKbps * 1.3)}k`, '-bufsize', `${o.videoKbps * 2}k`,
      '-g', '50', '-sc_threshold', '0', '-pix_fmt', 'yuv420p',
      ...salida,
    ];
  }
  // El chip de Intel no decodifica MPEG-2, así que eso lo hace el procesador (para canales SD cuesta
  // poquísimo) y el chip se encarga de lo caro, que es encodear. La calidad se pide con «qp» porque
  // el driver de Intel solo admite ese modo: pedirle una velocidad fija lo hace fallar al arrancar.
  return [
    ...comunes,
    '-vaapi_device', o.dispositivo,
    '-i', url,
    '-vf', 'format=nv12,hwupload',
    '-c:v', 'h264_vaapi', '-rc_mode', 'CQP', '-qp', String(o.calidad), '-g', '50',
    ...salida,
  ];
}

/** Cuántos canales se están recodificando ahora mismo. */
export function recodificando() {
  let n = 0;
  for (const r of reles.values()) if (r.vivo && r.recodifica) n++;
  return n;
}

/**
 * Entrega el canal desde el relé compartido. Si nadie lo estaba viendo, abre la única conexión
 * con el origen; si ya estaba encendido, el cliente se cuelga de ella sin gastar internet.
 */
export async function serveFromRelay(req, res, { streamId, urls, settings, recodificar = false, copiarVideo = false }) {
  let rele = reles.get(streamId);
  if (!rele || !rele.vivo) {
    // Tope de canales recodificándose a la vez: pasado ese número, el canal se entrega como antes
    // en vez de ahogar el servidor.
    if (recodificar) {
      const tope = Math.max(1, Math.min(64, Number(settings?.recode_max_channels) || 8));
      if (recodificando() >= tope) {
        res.statusCode = 302;
        res.setHeader('Location', urls[0]);
        res.end();
        return undefined;
      }
    }
    rele = new Rele(streamId, urls, opcionesDe(settings, recodificar, copiarVideo));
    reles.set(streamId, rele);
  }
  if (rele.sirve === null) {
    // El primero espera a saber qué manda el origen; si tarda, se le entrega como siempre.
    // Recodificar arranca más despacio: ffmpeg tiene que abrir la fuente y llenar el primer trozo.
    await Promise.race([rele.listo, new Promise((r) => setTimeout(r, rele.recodifica ? 12_000 : 6000))]);
  }
  if (rele.sirve !== true) {
    // No es video continuo (lista HLS, página de error…): se entrega como antes del relé.
    res.statusCode = 302;
    res.setHeader('Location', rele.urlFinal || urls[0]);
    res.end();
    return undefined;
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

/**
 * Deja un canal encendido sin que nadie lo esté viendo («siempre encendido»). Devuelve si el
 * origen sirve para repartir: un HLS o una página de error no, y a ese canal no se insiste.
 */
export async function encender(streamId, urls, settings, recodificar = false, copiarVideo = false) {
  let rele = reles.get(streamId);
  if (!rele || !rele.vivo) {
    rele = new Rele(streamId, urls, opcionesDe(settings, recodificar, copiarVideo));
    reles.set(streamId, rele);
  }
  rele.fijo = true;
  clearTimeout(rele.temporizadorApagado);
  rele.temporizadorApagado = null;
  if (rele.sirve === null) {
    await Promise.race([rele.listo, new Promise((r) => setTimeout(r, rele.recodifica ? 15_000 : 8000))]);
  }
  if (rele.sirve === false) {
    // No es video continuo (o ffmpeg no pudo): no tiene sentido mantenerlo prendido.
    const motivo = rele.recodifica ? (rele.motivo || 'ffmpeg_no_pudo') : 'no_es_video_continuo';
    rele.fijo = false;
    rele.apagar();
    return { ok: false, motivo };
  }
  if (rele.sirve === null) {
    // Ni una fuente respondió. No se deja reintentando: el proveedor no necesita que lo
    // llamemos cada diez segundos por un canal caído.
    rele.fijo = false;
    if (rele.clientes.size === 0) rele.apagar();
    return { ok: false, motivo: 'sin_respuesta' };
  }
  return { ok: true, conectado: rele.conectado, viendo: rele.clientes.size };
}

/** Quita el «siempre encendido»: si nadie lo está viendo, se apaga tras la espera de costumbre. */
export function soltar(streamId) {
  const rele = reles.get(streamId);
  if (!rele || !rele.fijo) return false;
  rele.fijo = false;
  if (rele.clientes.size === 0) rele.apagar();
  return true;
}

/** Para el panel: qué canales están encendidos, cuánta gente los ve y cuánto se ahorra. */
export function relayStats() {
  return [...reles.values()].map((r) => ({
    stream_id: r.streamId,
    always_on: Boolean(r.fijo),
    recoding: Boolean(r.recodifica),
    note: r.motivo || null,
    viewers: r.clientes.size,
    connected: r.conectado,
    uptime_seconds: Math.round((Date.now() - r.desde) / 1000),
    in_mbps: Number(((r.bytesEntrada * 8) / Math.max(1, (Date.now() - r.desde) / 1000) / 1e6).toFixed(2)),
    out_mbps: Number(((r.bytesSalida * 8) / Math.max(1, (Date.now() - r.desde) / 1000) / 1e6).toFixed(2)),
  }));
}

/** Apaga todos los relés (al cerrar el servidor y en las pruebas). */
export function stopRelays() {
  for (const r of [...reles.values()]) { r.fijo = false; r.apagar(); }
  reles.clear();
}
