// Control remoto de los TV box con agente (solo administradores).
import fs from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Router } from 'express';
import { adminOnly } from '../../lib/auth.js';
import { HttpError, int } from '../../lib/util.js';
import {
  MAX_DECO_FILE_BYTES, TVBOX_DIR, TVBOX_FILES, addFile, cancelCommand, createCommands, deleteAgent, deleteFile, fileForDownload,
  getAgent, getSetup, listAgents, listCommands, listFiles, rotateEnrollToken, tempDecoFilePath, updateAgent, updateSetup,
} from '../../services/decos.js';
import { adbAvailable, jobState, scan, startInstall, suggestedRange } from '../../services/decoAdb.js';

const router = Router();
router.use('/decos', adminOnly);

const idParam = (req) => {
  const id = int(req.params.id, 0);
  if (id <= 0) throw new HttpError(404, 'No encontrado');
  return id;
};

router.get('/decos', async (req, res) => {
  res.json(await listAgents({ search: req.query.search, status: req.query.status }));
});

/* Conexión de equipos nuevos: dirección del portal, clave de registro y archivo agente.conf */
router.get('/decos/setup', async (_req, res) => res.json(await getSetup()));
router.put('/decos/setup', async (req, res) => res.json(await updateSetup(req.body || {}, req.admin)));
router.post('/decos/setup/rotate', async (req, res) => res.json(await rotateEnrollToken(req.admin)));
/** Archivos para instalar el agente a mano (iptv-agente.sh, iptv-agente.rc, instalar-agente.sh, README.md). */
router.get('/decos/setup/files/:name', async (req, res) => {
  const name = String(req.params.name);
  if (!TVBOX_FILES.includes(name)) throw new HttpError(404, 'Archivo no encontrado');
  const file = path.join(TVBOX_DIR, name);
  if (!fs.existsSync(file)) throw new HttpError(404, 'Este portal no trae los archivos del agente (server/tvbox/)');
  res.download(file, name);
});

/* Instalar el agente por la red (depuración ADB del TV box), sin llevar un PC hasta el equipo */
router.get('/decos/adb', async (_req, res) => {
  res.json({ ...(await adbAvailable()), suggested_range: suggestedRange() });
});
router.post('/decos/adb/scan', async (req, res) => {
  res.json(await scan(req.body?.range));
});
router.post('/decos/adb/install', async (req, res) => {
  res.status(202).json(await startInstall(req.admin, req.body || {}));
});
router.get('/decos/adb/install/:id', async (req, res) => res.json(jobState(req.params.id)));

/* Archivos para enviar a los equipos */
router.get('/decos/files', async (_req, res) => res.json(await listFiles()));

/** Sube un archivo (cuerpo binario). Si es un APK, lee el paquete y la versión. */
router.post('/decos/files/upload', async (req, res) => {
  const name = decodeURIComponent(String(req.query.name || 'archivo'));
  const tmp = tempDecoFilePath();
  let bytes = 0;
  try {
    await pipeline(req, new Transform({
      transform(chunk, _enc, cb) {
        bytes += chunk.length;
        if (bytes > MAX_DECO_FILE_BYTES) cb(new HttpError(413, 'El archivo supera el tamaño máximo (512 MB)'));
        else cb(null, chunk);
      },
    }), fs.createWriteStream(tmp));
    if (!bytes) throw new HttpError(400, 'No llegó ningún archivo');
    res.status(201).json(await addFile(tmp, name, req.admin));
  } finally {
    fs.rmSync(tmp, { force: true });
  }
});

router.get('/decos/files/:id/download', async (req, res) => {
  const { file, path } = await fileForDownload(idParam(req));
  res.download(path, file.name);
});

router.delete('/decos/files/:id', async (req, res) => res.json(await deleteFile(idParam(req), req.admin)));

/* Órdenes */
router.get('/decos/commands', async (req, res) => {
  res.json(await listCommands({
    agent_id: req.query.agent_id, batch: req.query.batch, status: req.query.status, limit: req.query.limit,
  }));
});
router.post('/decos/commands', async (req, res) => res.status(201).json(await createCommands(req.admin, req.body || {})));
router.post('/decos/commands/:id/cancel', async (req, res) => res.json(await cancelCommand(idParam(req), req.admin)));

/* Un equipo */
router.get('/decos/:id', async (req, res) => {
  // ?live=1 (el panel tiene abierta la ficha): el equipo consulta seguido durante unos minutos.
  res.json(await getAgent(idParam(req), { live: req.query.live === '1' || req.query.live === 'true' }));
});
router.put('/decos/:id', async (req, res) => res.json(await updateAgent(idParam(req), req.body || {}, req.admin)));
router.delete('/decos/:id', async (req, res) => res.json(await deleteAgent(idParam(req), req.admin)));

export default router;
