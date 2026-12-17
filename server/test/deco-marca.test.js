// La imagen de PTOVISION por la red: solo en los modelos conocidos, con los archivos del paquete del técnico.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { startTestServer } from './helpers.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let ctx;
let colaConArchivo;
let leerIndice;
before(async () => {
  ctx = await startTestServer();
  ({ colaConArchivo, leerIndice } = await import('../src/services/decoPaquetes.js'));
});
after(async () => ctx.stop());

const valor = (text, k) => new RegExp(`^${k}=(.*)$`, 'm').exec(text)?.[1];
const md5 = (b) => crypto.createHash('md5').update(b).digest('hex');

/** Un .zip como el del técnico, armado archivo por archivo. */
function paquete(archivos) {
  const tmp = path.join(os.tmpdir(), `zz-paquete-${process.pid}-${Date.now()}.zip`);
  let zip = colaConArchivo({ total: 0, inicio: 0, indice: Buffer.alloc(0) }, 'LEEME.txt', Buffer.from('hola'));
  for (const [nombre, contenido] of Object.entries(archivos)) {
    fs.writeFileSync(tmp, zip);
    const idx = leerIndice(tmp);
    zip = Buffer.concat([zip.subarray(0, idx.inicio), colaConArchivo(idx, nombre, Buffer.from(contenido))]);
  }
  fs.rmSync(tmp, { force: true });
  return zip;
}

async function registrar(uid, model) {
  const enroll = (await ctx.api('PUT', '/api/admin/decos/setup', { auto_app: false })).data.enroll_token;
  const res = await fetch(`${ctx.base}/api/deco/register`, { method: 'POST', headers: { 'Content-Type': 'text/plain', Authorization: `Bearer ${enroll}` }, body: `uid=${uid}\nmodel=${model}\n` });
  const text = await res.text();
  return { id: Number(valor(text, 'id')), token: valor(text, 'token') };
}

describe('imagen de PTOVISION por la red', () => {
  let sinergy;
  let otro;
  const instalador = '#!/system/bin/sh\necho PV_LISTO\n';

  before(async () => {
    const token = (await ctx.api('POST', '/api/admin/auth/login', { username: 'admin', password: 'admin12345' })).data.token;
    const zip = paquete({
      'P/OPTIMIZAR DECO SINERGY p281.bat': '@echo off',
      'P/deco/agente/instalar-agente.sh': 'echo agente',
      'P/deco/pv_instalar.sh': instalador,
      'P/deco/logo_pv.bin': 'LOGO',
      'P/deco/md5.txt': `${md5(instalador)}  pv_instalar.sh\n`,
    });
    const res = await fetch(`${ctx.base}/api/admin/decos/packages/p281`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', Authorization: `Bearer ${token}` }, body: zip });
    assert.equal(res.status, 201, await res.text());
    sinergy = await registrar('marca000000000001', 'Sinergy Digital TV');
    otro = await registrar('marca000000000002', 'X96 Max');
  });

  test('a otro modelo no se le manda nada; al Sinergy sí, y revisa el modelo otra vez en el equipo', async () => {
    const solo = await ctx.api('POST', '/api/admin/decos/commands', { type: 'brand', agent_ids: [otro.id] });
    assert.equal(solo.status, 400);
    assert.match(solo.data.error, /no es un Sinergy p281 y TVN 01|no se envió nada/);

    const r = await ctx.api('POST', '/api/admin/decos/commands', { type: 'brand', agent_ids: [sinergy.id, otro.id] });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.created, 1);
    assert.deepEqual(r.data.skipped.map((s) => s.id), [otro.id]);
    const orden = r.data.commands[0];
    assert.equal(orden.agent_id, sinergy.id);
    assert.match(orden.label, /imagen de PTOVISION \(Sinergy p281\)/);

    const { script } = await ctx.db('deco_commands').where({ id: orden.id }).first();
    assert.ok(script.indexOf('ro.product.device') < script.indexOf('bajar'), 'primero revisa el modelo en el equipo');
    assert.match(script, /"Sinergy Digital TV"/);
    assert.match(script, /bajar \d+ [0-9a-f]{32} '\/data\/local\/tmp\/pv\/pv_instalar\.sh'/);
    assert.doesNotMatch(script, /agente\.conf'/);
  });

  test('el equipo baja los archivos de su orden; no salen en la lista de archivos del panel', async () => {
    const orden = await ctx.db('deco_commands').where({ agent_id: sinergy.id, type: 'brand' }).first();
    const ids = JSON.parse(orden.params).file_ids;
    const fila = await ctx.db('deco_files').whereIn('id', ids).where('name', 'p281/pv_instalar.sh').first();
    const res = await fetch(`${ctx.base}/api/deco/files/${fila.id}`, { headers: { Authorization: `Bearer ${sinergy.token}` } });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), instalador);
    const ajeno = await fetch(`${ctx.base}/api/deco/files/${fila.id}`, { headers: { Authorization: `Bearer ${otro.token}` } });
    assert.equal(ajeno.status, 404, 'otro equipo no puede bajarlo');
    const lista = (await ctx.api('GET', '/api/admin/decos/files')).data;
    assert.equal(lista.some((f) => ids.includes(f.id)), false);
  });

  test('al preparar un equipo de otro modelo con la imagen, no se manda nada', async () => {
    const antes = await ctx.db('deco_commands').where({ agent_id: otro.id }).count({ n: '*' }).first();
    const r = await ctx.api('POST', `/api/admin/decos/${otro.id}/prepare`, { install_app: false, brand: true });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /no se puede poner/);
    const despues = await ctx.db('deco_commands').where({ agent_id: otro.id }).count({ n: '*' }).first();
    assert.equal(Number(despues.n), Number(antes.n));
  });

  test('sin el paquete del modelo, lo dice', async () => {
    const tvn = await registrar('marca000000000003', 'TVN 01');
    const r = await ctx.api('POST', '/api/admin/decos/commands', { type: 'brand', agent_ids: [tvn.id] });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /Falta subir el paquete del técnico del TVN 01/);
  });
});
