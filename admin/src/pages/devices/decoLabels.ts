// Textos y formatos del control remoto de TV box.
import type { DecoCommandStatus, DecoCommandType } from '../../types';
import type { Tone } from '../../utils/labels';

export const DECO_COMMAND_STATUS: Record<DecoCommandStatus, { label: string; tone: Tone }> = {
  pending: { label: 'En espera', tone: 'blue' },
  sent: { label: 'Ejecutando', tone: 'amber' },
  done: { label: 'Hecho', tone: 'green' },
  failed: { label: 'Falló', tone: 'red' },
  cancelled: { label: 'Cancelada', tone: 'gray' },
  expired: { label: 'Vencida', tone: 'gray' },
};

export interface DecoCommandOption {
  value: DecoCommandType;
  label: string;
  description: string;
  /** Pide confirmación antes de enviar. */
  danger?: boolean;
}

export const DECO_COMMANDS: DecoCommandOption[] = [
  { value: 'install_app', label: 'Instalar PTOVISION', description: 'La última versión publicada en «Actualizaciones de la app», con el APK de la arquitectura del equipo.' },
  { value: 'refresh', label: 'Actualizar datos', description: 'Resumen del equipo y nueva lista de apps instaladas.' },
  { value: 'open_app', label: 'Abrir una app', description: 'La pone en pantalla.' },
  { value: 'stop_app', label: 'Cerrar una app', description: 'La detiene por completo (se vuelve a abrir desde cero).' },
  { value: 'key', label: 'Tecla del control', description: 'Como si se pulsara en el control remoto.' },
  { value: 'install_apk', label: 'Instalar APK', description: 'Un APK subido al panel. Instala o actualiza sin tocar el equipo.' },
  { value: 'send_file', label: 'Enviar archivo', description: 'Copia un archivo subido al panel a una carpeta del equipo.' },
  { value: 'uninstall_app', label: 'Desinstalar app', description: 'Quita la app y sus datos del equipo.', danger: true },
  { value: 'reboot', label: 'Reiniciar', description: 'Reinicia el equipo; vuelve en uno o dos minutos.', danger: true },
  { value: 'optimize', label: 'Optimizar el equipo', description: 'Libera memoria: frena las apps que trabajan sin usarse, quita animaciones y búsquedas de Wi-Fi, y deja PTOVISION lista para abrir más rápido. No quita apps.' },
  {
    value: 'brand',
    label: 'Optimizar y poner la imagen de PTOVISION',
    description: 'Lo mismo que el .bat del técnico: logo y video de arranque, fondo del menú, YouTube para TV y la optimización en cada encendido. Solo en Sinergy p281 y TVN 01: el panel y el propio equipo revisan el modelo, y a los demás no se les manda nada. Baja unos 110 MB por equipo y se ve al próximo encendido.',
  },
  { value: 'update_agent', label: 'Actualizar agente', description: 'Pone en el equipo la versión del agente que trae este panel.' },
  {
    value: 'shell',
    label: 'Comando',
    description: 'Se ejecuta como root en el equipo y devuelve lo que escriba. Queda en el registro de actividad.',
    danger: true,
  },
];

export const DECO_COMMAND_LABEL = Object.fromEntries(DECO_COMMANDS.map((c) => [c.value, c.label])) as Record<DecoCommandType, string>;

export const REMOTE_KEY_LABEL: Record<string, string> = {
  home: 'Inicio',
  back: 'Atrás',
  up: 'Arriba',
  down: 'Abajo',
  left: 'Izquierda',
  right: 'Derecha',
  ok: 'OK',
  enter: 'Enter',
  vol_up: 'Subir volumen',
  vol_down: 'Bajar volumen',
  mute: 'Silencio',
  menu: 'Menú',
  play_pause: 'Reproducir / pausa',
  channel_up: 'Canal +',
  channel_down: 'Canal −',
};

/** Comandos de consulta frecuentes para el campo de comando manual. */
export const QUICK_COMMANDS: { label: string; command: string }[] = [
  { label: 'Apps instaladas', command: 'pm list packages -3' },
  { label: 'Memoria', command: 'cat /proc/meminfo | head -n 8' },
  { label: 'Espacio', command: 'df' },
  { label: 'Procesos que más gastan', command: 'top -n 1 -m 10' },
  { label: 'Últimos errores', command: 'logcat -d -t 200 *:E' },
  { label: 'Propiedades', command: 'getprop | head -n 80' },
];

/** KB a texto corto: "412 MB", "2,4 GB". */
export function formatKb(kb: number | null | undefined): string {
  if (kb === null || kb === undefined || !Number.isFinite(kb)) return '—';
  if (kb >= 1024 * 1024) return `${(kb / 1024 / 1024).toLocaleString('es-CO', { maximumFractionDigits: 1 })} GB`;
  if (kb >= 1024) return `${Math.round(kb / 1024).toLocaleString('es-CO')} MB`;
  return `${Math.round(kb)} KB`;
}

/** Color según la temperatura del procesador (°C). */
export function tempTone(t: number | null | undefined): Tone {
  if (t === null || t === undefined) return 'gray';
  if (t >= 85) return 'red';
  if (t >= 75) return 'amber';
  return 'green';
}

/** Calidad de la señal Wi-Fi (dBm). */
export function wifiQuality(rssi: number | null | undefined): { label: string; tone: Tone } | null {
  if (rssi === null || rssi === undefined) return null;
  if (rssi >= -60) return { label: 'buena', tone: 'green' };
  if (rssi >= -70) return { label: 'regular', tone: 'amber' };
  return { label: 'débil', tone: 'red' };
}
