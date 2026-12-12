import crypto from 'node:crypto';
import zlib from 'node:zlib';

/**
 * Caché corta de las listas que piden las apps (canales, películas, categorías y el M3U).
 *
 * Todas las apps piden lo mismo cada vez que arrancan: construirlo de nuevo para cada cliente
 * cuesta trabajo al servidor y ancho de banda a la casa. Aquí se guarda ya armado y comprimido
 * durante unos segundos, se manda comprimido a quien lo acepte (casi todas lo aceptan) y, si el
 * cliente ya lo tiene igual, se le contesta «no ha cambiado» sin mandar nada.
 */

const TTL_MS = Number(process.env.CATALOG_CACHE_MS ?? 30_000);
const MAX_ENTRADAS = 200;

/** clave -> { cuerpo, gz, etag, at } */
const cache = new Map();

/** Borra lo guardado (lo usa el panel al cambiar el contenido y las pruebas). */
export function limpiarCatalogo() {
  cache.clear();
}

function comprimir(cuerpo) {
  try {
    return zlib.gzipSync(cuerpo, { level: 6 });
  } catch {
    return null;
  }
}

function guardar(clave, texto) {
  const cuerpo = Buffer.from(texto, 'utf8');
  const entrada = {
    cuerpo,
    gz: cuerpo.length >= 1024 ? comprimir(cuerpo) : null,
    etag: `"${crypto.createHash('sha1').update(cuerpo).digest('base64url')}"`,
    at: Date.now(),
  };
  if (cache.size >= MAX_ENTRADAS) cache.clear();
  cache.set(clave, entrada);
  return entrada;
}

function vigente(clave) {
  const e = cache.get(clave);
  if (!e) return null;
  if (TTL_MS > 0 && Date.now() - e.at > TTL_MS) {
    cache.delete(clave);
    return null;
  }
  return e;
}

/**
 * Responde una lista, usando lo guardado si sigue fresco.
 *
 * @param clave   identifica el contenido (acción, paquetes del cliente, dirección del portal…).
 * @param tipo    tipo de contenido de la respuesta.
 * @param generar función que arma el texto cuando no está guardado.
 * @param ajustar opcional: retoca el texto para cada cliente (p. ej. poner su usuario y clave).
 */
export async function responderCatalogo(req, res, { clave, tipo, generar, ajustar = null }) {
  let entrada = vigente(clave);
  if (!entrada) entrada = guardar(clave, await generar());

  // Lo que se guarda es común; lo que se manda puede llevar los datos del cliente.
  if (ajustar) {
    const texto = ajustar(entrada.cuerpo.toString('utf8'));
    const cuerpo = Buffer.from(texto, 'utf8');
    entrada = {
      cuerpo,
      gz: cuerpo.length >= 1024 ? comprimir(cuerpo) : null,
      etag: `"${crypto.createHash('sha1').update(cuerpo).digest('base64url')}"`,
      at: entrada.at,
    };
  }

  res.setHeader('ETag', entrada.etag);
  res.setHeader('Cache-Control', 'private, max-age=30');
  res.setHeader('Vary', 'Accept-Encoding');

  const yaLoTiene = (req.get('if-none-match') || '')
    .split(',')
    .some((v) => v.trim().replace(/^W\//, '') === entrada.etag);
  if (yaLoTiene) return res.status(304).end();

  res.type(tipo);
  if (entrada.gz && /\bgzip\b/.test(req.get('accept-encoding') || '')) {
    res.setHeader('Content-Encoding', 'gzip');
    return res.end(entrada.gz);
  }
  return res.end(entrada.cuerpo);
}
