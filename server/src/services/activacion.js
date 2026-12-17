// Códigos de activación: el instalador escribe seis dígitos en la app y el equipo queda conectado,
// sin teclear la dirección del portal, ni el usuario, ni la contraseña. La app ya trae adentro la
// dirección del servidor, así que el código es lo único que falta.
//
// Cada código sirve una sola vez, vence, y queda anotado a qué equipo se canjeó.
import crypto from 'node:crypto';
import { db, insertId } from '../db/index.js';
import { userStatus } from '../lib/access.js';
import { HttpError, now } from '../lib/util.js';
import { normalizeMac } from '../lib/deviceDetect.js';
import { ligarConApp } from './devices.js';

const DIGITOS = 6;
const HORAS_POR_DEFECTO = 72;
const MAX_HORAS = 24 * 30;

/** Seis dígitos al azar, sin empezar por cero (para que se dicten y se escriban sin dudas). */
function sortearCodigo() {
  const min = 10 ** (DIGITOS - 1);
  const rango = 9 * min;
  return String(min + (crypto.randomInt(0, rango)));
}

/** Códigos que todavía sirven: no usados, no revocados y sin vencer. */
function vigentes(q = db('activation_codes')) {
  const t = now();
  return q.whereNull('used_at').where('revoked', false)
    .where((w) => w.whereNull('expires_at').orWhere('expires_at', '>', t));
}

/** Crea un código para un cliente (y, si se da, para uno de sus dispositivos). El anterior sin usar se revoca. */
export async function crearCodigo({ userId, deviceId = null, admin = null, horas, nota = '' }) {
  const user = await db('users').where({ id: Number(userId) }).first();
  if (!user) throw new HttpError(404, 'Cliente no encontrado');
  const validez = Math.max(1, Math.min(MAX_HORAS, Number(horas) || HORAS_POR_DEFECTO));

  await vigentes(db('activation_codes').where({ user_id: user.id, device_id: deviceId })).update({ revoked: true });

  let code = '';
  for (let intento = 0; intento < 40 && !code; intento++) {
    const candidato = sortearCodigo();
    const choca = await vigentes(db('activation_codes').where({ code: candidato })).first('id');
    const usado = await db('activation_codes').where({ code: candidato }).whereNotNull('used_at')
      .where('used_at', '>', now() - 86400).first('id');
    if (!choca && !usado) code = candidato;
  }
  if (!code) throw new HttpError(500, 'No se pudo generar un código libre, inténtalo otra vez');

  const t = now();
  const id = await insertId(db, 'activation_codes', {
    code,
    user_id: user.id,
    device_id: deviceId,
    created_by: admin?.id ?? null,
    created_by_username: admin?.username ?? null,
    created_at: t,
    expires_at: t + validez * 3600,
    note: String(nota || '').slice(0, 200) || null,
    revoked: false,
  });
  return { id, code, user_id: user.id, username: user.username, expires_at: t + validez * 3600, hours: validez };
}

/** Canjea el código y devuelve la cuenta con la que la app se queda conectada. */
export async function canjear(codigo, { ip = '', mac = '', deviceId = '', userAgent = '' } = {}) {
  const code = String(codigo || '').replace(/\D/g, '');
  if (code.length !== DIGITOS) throw new HttpError(400, 'El código son seis dígitos');

  const fila = await db('activation_codes').where({ code }).orderBy('id', 'desc').first();
  if (!fila) throw new HttpError(404, 'Código no válido');
  if (fila.revoked) throw new HttpError(410, 'Ese código fue anulado, pide uno nuevo');
  if (fila.used_at) throw new HttpError(409, 'Ese código ya se usó en otro equipo, pide uno nuevo');
  if (fila.expires_at && fila.expires_at <= now()) throw new HttpError(410, 'Ese código ya venció, pide uno nuevo');

  const user = await db('users').where({ id: fila.user_id }).first();
  if (!user) throw new HttpError(404, 'El cliente de ese código ya no existe');
  const estado = userStatus(user);
  if (estado !== 'active') throw new HttpError(403, estado === 'suspended' ? 'El servicio está suspendido' : 'La cuenta no está activa');

  await db('activation_codes').where({ id: fila.id }).update({
    used_at: now(),
    used_ip: String(ip || '').slice(0, 64) || null,
    used_mac: normalizeMac(mac) || null,
    used_device: String(deviceId || userAgent || '').slice(0, 120) || null,
  });

  if (fila.device_id && deviceId) await ligarConApp(fila.device_id, deviceId);

  return { user, code };
}

/** Los códigos de un cliente (o los últimos de todos), para el panel. */
export async function listarCodigos({ userId = null, limite = 50 } = {}) {
  const q = db('activation_codes as a')
    .leftJoin('users as u', 'u.id', 'a.user_id')
    .select('a.*', 'u.username')
    .orderBy('a.id', 'desc')
    .limit(Math.max(1, Math.min(200, Number(limite) || 50)));
  if (userId) q.where('a.user_id', Number(userId));
  const filas = await q;
  const t = now();
  return filas.map((f) => ({
    id: f.id,
    code: f.code,
    user_id: f.user_id,
    username: f.username,
    created_at: Number(f.created_at),
    created_by_username: f.created_by_username,
    expires_at: f.expires_at ? Number(f.expires_at) : null,
    used_at: f.used_at ? Number(f.used_at) : null,
    used_ip: f.used_ip,
    used_mac: f.used_mac,
    used_device: f.used_device,
    revoked: Boolean(f.revoked),
    note: f.note,
    status: f.used_at ? 'usado' : f.revoked ? 'anulado' : (f.expires_at && f.expires_at <= t ? 'vencido' : 'vigente'),
  }));
}

/** Anula un código que no se ha usado. */
export async function revocarCodigo(id) {
  const fila = await db('activation_codes').where({ id: Number(id) }).first();
  if (!fila) throw new HttpError(404, 'Código no encontrado');
  if (fila.used_at) throw new HttpError(409, 'Ese código ya se usó: no hay nada que anular');
  await db('activation_codes').where({ id: fila.id }).update({ revoked: true });
  return { ok: true };
}

/** Limpia los que ya no sirven, para que la tabla no crezca sin fin. */
export async function purgarCodigos() {
  await db('activation_codes')
    .where((w) => w.whereNotNull('used_at').orWhere('revoked', true).orWhere('expires_at', '<', now()))
    .where('created_at', '<', now() - 180 * 86400)
    .del();
}
