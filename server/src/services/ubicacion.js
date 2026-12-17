// Dónde está un equipo, deducido de la red desde la que se conecta.
//
// Los TV box no tienen GPS. Lo que sí se sabe es su última IP, y WispHub dice de qué cliente es cada IP de la red:
//   casa        → la IP es la de la casa de su dueño
//   otra_casa   → la IP es la de otro cliente (se prestó, se vendió o se llevó a otra parte)
//   por_unir    → la IP es de un cliente de WispHub, pero su dueño no está unido a WispHub: no se puede comparar
//   red         → la IP es de la red propia, pero WispHub no dice de quién es
//   fuera       → se conecta desde internet de otra empresa
// Los celulares se mueven todo el tiempo: solo se avisa por los equipos que deberían quedarse quietos.

import { db } from '../db/index.js';
import { getSettings } from '../lib/settings.js';
import { now } from '../lib/util.js';
import { redPropia } from './decoAdb.js';
import { mapStatus } from './billingSync.js';
import { raiseAlert, TYPE_LABEL } from './devices.js';

/** Equipos que viven en una casa: si cambian de casa, se avisa. */
export const QUIETOS = ['tvbox', 'smart_tv', 'stb'];

const limpiarIp = (ip) => String(ip || '').trim().replace(/^::ffff:/i, '');

const numero = (v) => {
  const n = Number(String(v ?? '').trim().replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};

const valida = (lat, lng) => (lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat !== 0 || lng !== 0)
  ? { lat, lng } : null);

/**
 * Coordenadas de la casa según la plataforma, si las tiene. Cada plataforma las guarda a su manera: un campo
 * «coordenadas» con «lat,lng», o dos campos separados.
 */
export function coordenadasDe(raw) {
  let r = raw;
  if (typeof r === 'string') {
    try { r = JSON.parse(r); } catch { return null; }
  }
  if (!r || typeof r !== 'object') return null;
  const campos = Object.entries(r).map(([k, v]) => [k.toLowerCase(), v]);
  const buscar = (re) => campos.find(([k, v]) => re.test(k) && v !== null && v !== '' && typeof v !== 'object')?.[1];
  const juntas = buscar(/^(coordenadas|coordinates|coords|ubicacion|ubicación|gps|location|geo|latlng|lat_lng)$/);
  if (juntas) {
    const m = String(juntas).match(/(-?\d{1,3}(?:[.,]\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:[.,]\d+)?)/);
    if (m) {
      const c = valida(numero(m[1]), numero(m[2]));
      if (c) return c;
    }
  }
  return valida(numero(buscar(/^(lat|latitud|latitude)$/)), numero(buscar(/^(lng|lon|long|longitud|longitude)$/)));
}

/** Clientes de la plataforma por IP, y qué cuentas del panel están unidas a alguno. */
async function mapaDeCasas() {
  const billing = (await getSettings()).billing_integration || {};
  const filas = await db('external_clients').whereNotNull('ip').whereNot('ip', '')
    .select('ip', 'name', 'external_id', 'user_id', 'status', 'raw');
  const porIp = new Map();
  for (const f of filas) {
    if (mapStatus(f.status, billing) === 'disabled') continue; // retirado: esa IP ya no es de él
    const ip = limpiarIp(f.ip);
    if (!porIp.has(ip)) porIp.set(ip, []);
    porIp.get(ip).push(f);
  }
  const unidos = new Set((await db('external_clients').whereNotNull('user_id').distinct('user_id')).map((x) => x.user_id));
  return { porIp, unidos };
}

function lugarCon(device, { porIp, unidos }, nombres) {
  const ip = limpiarIp(device.last_ip);
  if (!ip) return null;
  if (!redPropia(ip)) return { kind: 'fuera', ip };
  const casas = porIp.get(ip) || [];
  if (!casas.length) return { kind: 'red', ip };
  const suya = device.user_id ? casas.find((c) => c.user_id === device.user_id) : null;
  const casa = suya || casas[0];
  const out = {
    ip,
    client: {
      name: casa.name || '', external_id: casa.external_id, user_id: casa.user_id ?? null,
      username: casa.user_id ? nombres.get(casa.user_id) ?? null : null,
    },
    coords: coordenadasDe(casa.raw),
  };
  if (suya) return { kind: 'casa', ...out };
  // Sin dueño, o la casa la tiene otra cuenta: es otra casa. Si ni el dueño ni esa casa están unidos, no se sabe.
  if (!device.user_id || casa.user_id || unidos.has(device.user_id)) return { kind: device.user_id ? 'otra_casa' : 'red', ...out };
  return { kind: 'por_unir', ...out };
}

/** Lugar de cada dispositivo (Map id → lugar o null). */
export async function lugares(devices) {
  const out = new Map();
  if (!devices.some((d) => d.last_ip)) return out;
  const mapa = await mapaDeCasas();
  const ids = [...new Set([...mapa.porIp.values()].flat().map((c) => c.user_id).filter(Boolean))];
  const nombres = new Map();
  for (let i = 0; i < ids.length; i += 500) {
    for (const u of await db('users').whereIn('id', ids.slice(i, i + 500)).select('id', 'username')) nombres.set(u.id, u.username);
  }
  for (const d of devices) out.set(d.id, lugarCon(d, mapa, nombres));
  return out;
}

const nombreDe = (d) => d.name || [d.brand, d.model].filter(Boolean).join(' ') || TYPE_LABEL[d.type] || 'Dispositivo';

/**
 * Avisa por los TV box que aparecen en otra casa o fuera de la red, y cierra el aviso cuando vuelven.
 * Solo mira los que se conectaron hace poco: el lugar de hace un mes no dice dónde están hoy.
 */
export async function revisarLugares() {
  const desde = now() - 6 * 3600;
  const equipos = await db('devices').whereIn('type', QUIETOS).whereNotNull('user_id').whereNotNull('last_ip')
    .where('last_seen_at', '>=', desde).whereNot('inventory_status', 'retired');
  if (!equipos.length) return { checked: 0, moved: 0 };
  const donde = await lugares(equipos);
  const duenos = new Map((await db('users').whereIn('id', [...new Set(equipos.map((d) => d.user_id))]).select('id', 'username'))
    .map((u) => [u.id, u.username]));
  let movidos = 0;
  for (const d of equipos) {
    const l = donde.get(d.id);
    if (!l) continue;
    if (l.kind === 'casa') {
      await db('device_alerts').where({ device_id: d.id, type: 'moved', status: 'open' })
        .update({ status: 'resolved', resolution: 'Volvió a la casa del cliente', resolved_at: now() });
      continue;
    }
    if (l.kind !== 'otra_casa' && l.kind !== 'fuera') continue;
    movidos++;
    const de = duenos.get(d.user_id) || 'su cliente';
    const lugar = l.kind === 'fuera'
      ? `desde fuera de la red (IP ${l.ip})`
      : `desde la casa de ${l.client.name || `el cliente ${l.client.external_id}`}${l.client.username ? ` (cuenta ${l.client.username})` : ''}`;
    await raiseAlert(d, 'moved', `El ${TYPE_LABEL[d.type] || 'equipo'} ${nombreDe(d)} de ${de} se está conectando ${lugar}.`);
  }
  return { checked: equipos.length, moved: movidos };
}

/** Revisa cada 10 minutos. */
export function startLugares() {
  let corriendo = false;
  const tick = async () => {
    if (corriendo) return;
    corriendo = true;
    try {
      await revisarLugares();
    } catch (err) {
      console.error('Revisión de dónde están los equipos fallida:', err.message);
    } finally {
      corriendo = false;
    }
  };
  const timer = setInterval(tick, 10 * 60_000);
  timer.unref();
  setTimeout(tick, 30_000).unref();
  return () => clearInterval(timer);
}
