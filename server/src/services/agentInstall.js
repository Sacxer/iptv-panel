// Instalar el agente del control remoto a través de la app del equipo.
//
// Con los TV box de los clientes el servidor no puede entrar (están detrás del router de su casa), pero la
// app sí llama al portal cada rato. Así que el panel deja la tarea apuntada en el equipo, la app la recoge
// en su consulta normal, se descarga el agente, lo instala con root y responde cómo le fue.
import fs from 'node:fs';
import path from 'node:path';
import { db } from '../db/index.js';
import { logAction } from '../lib/log.js';
import { HttpError, int, now } from '../lib/util.js';
import { agentConfText, getSetup, TVBOX_DIR } from './decos.js';

/** Archivos que necesita el instalador en el equipo (agente.conf va aparte: lleva la clave). */
export const AGENT_FILES = ['iptv-agente.sh', 'iptv-agente.rc', 'instalar-agente.sh'];

export const INSTALL_STATES = ['', 'pending', 'running', 'done', 'failed'];

/** Ruta de un archivo del agente, comprobando que el portal los traiga. */
export function agentFilePath(name) {
  if (!AGENT_FILES.includes(name)) throw new HttpError(404, 'Archivo no encontrado');
  const file = path.join(TVBOX_DIR, name);
  if (!fs.existsSync(file)) throw new HttpError(500, 'Este portal no trae los archivos del agente (server/tvbox/)');
  return file;
}

/** El panel pide instalar el agente en un equipo: queda pendiente hasta que la app lo recoja. */
export async function queueInstall(id, admin) {
  const device = await db('devices').where({ id: int(id, 0) }).first();
  if (!device) throw new HttpError(404, 'Equipo no encontrado');
  // Solo la app del portal (la de Google Play no puede instalar nada; un televisor Tizen/webOS tampoco).
  if (device.app_distribution && device.app_distribution !== 'portal') {
    const donde = device.app_distribution === 'play' ? 'la app de Google Play' : 'un televisor';
    throw new HttpError(400, `Este equipo usa ${donde}: el agente solo se puede instalar con la app del portal`);
  }
  if (!device.app) throw new HttpError(400, 'Este equipo no tiene la app del portal instalada');
  const setup = await getSetup();
  if (!setup.agent_url) {
    throw new HttpError(400, 'Primero indica la dirección del portal para los equipos (Control remoto → Conectar TV box)');
  }
  AGENT_FILES.forEach(agentFilePath);

  await db('devices').where({ id: device.id }).update({
    agent_install: 'pending', agent_install_log: null, agent_install_at: now(), updated_at: now(),
  });
  await logAction(admin, 'device.agent_install', 'device', device.id, { equipo: device.name || device.model || device.uid });
  return db('devices').where({ id: device.id }).first();
}

/** Quita la tarea pendiente. */
export async function cancelInstall(id, admin) {
  const device = await db('devices').where({ id: int(id, 0) }).first();
  if (!device) throw new HttpError(404, 'Equipo no encontrado');
  await db('devices').where({ id: device.id }).update({ agent_install: '', updated_at: now() });
  await logAction(admin, 'device.agent_install_cancel', 'device', device.id, {});
  return db('devices').where({ id: device.id }).first();
}

/**
 * Tarea para la app, si este equipo tiene una pendiente. Devuelve el agente.conf (con la clave de registro)
 * y de dónde bajar los demás archivos. Al entregarla queda en «running»: si el equipo no responde, el panel
 * lo ve ahí parado.
 */
export async function taskFor(device, baseUrl = '/api/client') {
  if (!device || device.agent_install !== 'pending') return null;
  const setup = await getSetup();
  if (!setup.agent_url) return null;
  await db('devices').where({ id: device.id }).update({ agent_install: 'running', agent_install_at: now() });
  return {
    conf: agentConfText(setup.agent_url, setup.enroll_token),
    files: AGENT_FILES.map((name) => ({ name, url: `${baseUrl}/agent-files/${name}` })),
    agent_version: setup.agent_version,
  };
}

/** La app cuenta cómo le fue. El panel muestra el texto tal cual. */
export async function reportInstall(device, { ok, log }) {
  if (!device) return null;
  const texto = String(log || '').slice(0, 20_000);
  await db('devices').where({ id: device.id }).update({
    agent_install: ok ? 'done' : 'failed',
    agent_install_log: texto || null,
    agent_install_at: now(),
    updated_at: now(),
  });
  return db('devices').where({ id: device.id }).first();
}
