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
  getAgent, getSetup, listAgents, listCommands, listFiles, prepareAgent, rotateEnrollToken, tempDecoFilePath, updateAgent, updateSetup,
} from '../../services/decos.js';
import { listPackages, savePackage, sendPackage } from '../../services/decoPaquetes.js';
import { adbAvailable, clientSearch, jobState, scan, startClientSearch, startInstall, suggestedRange } from '../../services/decoAdb.js';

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
// Buscar en todos los clientes a cuáles TV box se puede llegar (en segundo plano; GET devuelve la última)
router.get('/decos/adb/search', (_req, res) => res.json(clientSearch()));
router.post('/decos/adb/search', async (req, res) => res.status(202).json(await startClientSearch(req.admin)));
router.post('/decos/adb/install', async (req, res) => {
  res.status(202).json(await startInstall(req.admin, req.body || {}));
});
router.get('/decos/adb/install/:id', async (req, res) => res.json(jobState(req.params.id)));

/* Archivos para enviar a los equipos */
router.get('/decos/files', async (_req, res) => res.json(await listFiles()));

/** Recibe un archivo (cuerpo binario) en una ruta temporal y se la pasa a `guardar`. */
async function recibir(req, guardar) {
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
    return await guardar(tmp);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** Sube un archivo. Si es un APK, lee el paquete y la versión. */
router.post('/decos/files/upload', async (req, res) => {
  const name = decodeURIComponent(String(req.query.name || 'archivo'));
  res.status(201).json(await recibir(req, (tmp) => addFile(tmp, name, req.admin)));
});

/* Paquetes del técnico (.bat), uno por modelo; se descargan con el agente.conf de este portal adentro */
router.get('/decos/packages', async (_req, res) => res.json(await listPackages()));
router.post('/decos/packages/:kind', async (req, res) => {
  res.status(201).json(await recibir(req, (tmp) => savePackage(String(req.params.kind), tmp, req.admin)));
});
router.get('/decos/packages/:kind/download', async (req, res) => sendPackage(String(req.params.kind), res));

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
/** Preparar equipo: instala PTOVISION, quita las otras apps elegidas y pone la cuenta del cliente. */
router.post('/decos/:id/prepare', async (req, res) => {
  res.status(201).json(await prepareAgent(req.admin, idParam(req), req.body || {}));
});
router.delete('/decos/:id', async (req, res) => res.json(await deleteAgent(idParam(req), req.admin)));

export default router;
