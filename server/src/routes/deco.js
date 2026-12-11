// API que usan los TV box con agente (server/tvbox/iptv-agente.sh). Cuerpos y respuestas en texto plano
// "clave=valor" para que el equipo no necesite más que sh y nc. Responde en todos los puertos del portal.
import fs from 'node:fs';
import express, { Router } from 'express';
import { clientIp } from '../lib/access.js';
import { createAttemptLimiter } from '../lib/auth.js';
import { HttpError } from '../lib/util.js';
import {
  AGENT_FILE, authAgent, canDownloadAgent, fileForDownload, handlePoll, handleResult, registerAgent,
} from '../services/decos.js';

const router = Router();
// Intentos con una clave de registro equivocada, por IP (evita adivinarla a fuerza de intentos).
const registerAttempts = createAttemptLimiter({ max: 20, windowSeconds: 900 });

router.use(express.text({ type: () => true, limit: '1mb' }));

const bearer = (req) => {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
};
const sendText = (res, body) => res.type('text/plain').send(body);

router.post('/register', async (req, res) => {
  const ip = clientIp(req);
  registerAttempts.check(ip);
  try {
    sendText(res, await registerAgent(bearer(req), typeof req.body === 'string' ? req.body : '', ip));
    registerAttempts.reset(ip);
  } catch (err) {
    if (err.status === 401) registerAttempts.fail(ip);
    throw err;
  }
});

router.post('/poll', async (req, res) => {
  const agent = await authAgent(req);
  sendText(res, await handlePoll(agent, typeof req.body === 'string' ? req.body : '', clientIp(req)));
});

router.post('/result/:id', async (req, res) => {
  const agent = await authAgent(req);
  sendText(res, await handleResult(agent, req.params.id, req.get('x-exit-code'), typeof req.body === 'string' ? req.body : ''));
});

/** Archivo para una orden (APK u otro). La cabecera X-MD5 permite comprobarlo en el equipo. */
router.get('/files/:id', async (req, res) => {
  const agent = await authAgent(req);
  const { file, path } = await fileForDownload(req.params.id, agent);
  res.set('X-MD5', file.md5);
  res.sendFile(path, { headers: { 'Content-Type': 'application/octet-stream' } });
});

/** Versión actual del agente (para instalarlo o actualizarlo). Vale el token del equipo o la clave de registro. */
router.get('/agent.sh', async (req, res) => {
  if (!(await canDownloadAgent(bearer(req)))) throw new HttpError(401, 'Token no válido');
  if (!fs.existsSync(AGENT_FILE)) throw new HttpError(404, 'Este portal no trae el agente (server/tvbox/iptv-agente.sh)');
  res.sendFile(AGENT_FILE, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
});

export default router;
