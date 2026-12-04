// Solapa "Contactos" del admin: tarjetas y volantes que se juntan en la calle.
// Se saca la foto, se anota qué pasó y con qué propósito se va a contactar
// (vender llaveros, cotizar menúes, algo custom, vender stands…), y se deja
// registrado por qué vía se mandó cada mensaje. Acá nunca se manda nada solo:
// el envío lo hace el admin desde su celular (WhatsApp / Instagram / mail).
//
// Admin (montado bajo /api/admin con requireAdmin):
//   GET    /contactos                  → lista (sin fotos) + historial de contactos de cada uno
//   POST   /contactos                  → alta { nombre, empresa, rubro, telefono (celular), telefonoFijo, telefonoOtro, mail, instagram, web,
//                                              detalle, proposito, propositoDetalle, via, ocr }
//   PATCH  /contactos/:id              → mismos campos + estado
//   DELETE /contactos/:id
//   PUT    /contactos/:id/foto/:n      → cuerpo binario image/* (n = 1 frente, 2 dorso)
//   GET    /contactos/:id/foto/:n      → la imagen
//   POST   /contactos/:id/envios       → { via, proposito, mensaje }: deja asentado un contacto
//   DELETE /contactos/envios/:id       → deshace un asiento
//   GET    /contactos/exportar         → CSV (abre en Excel) con todos los contactos
//   GET    /contactos/ia               → { disponible }: si hay GEMINI_API_KEY (ver contactos-ia.js)
//   POST   /contactos/leer-tarjeta     → cuerpo image/*: los datos de la tarjeta leídos con IA
//
// La lectura de la tarjeta (OCR) se hace en el navegador (src/contactos-admin.js),
// sin claves ni servicios externos; acá solo se guarda el texto leído (`ocr`).

import express from 'express';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from './db.js';
import { leerTarjetaConIA, iaDisponible } from './contactos-ia.js';
import { registrarRutasAgente } from './contactos-agente.js';

export const PROPOSITOS = ['llaveros', 'stands', 'minorista', 'menues', 'custom', 'otro'];
export const VIAS = ['wpp', 'ig', 'mail', 'llamar', 'visita'];
export const ESTADOS = ['nuevo', 'contactado', 'respondio', 'cerrado', 'descartado'];

await db.executeMultiple(`
  CREATE TABLE IF NOT EXISTS contactos_tarjetas (
    id SERIAL PRIMARY KEY,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    nombre TEXT, empresa TEXT, rubro TEXT,
    telefono TEXT, mail TEXT, instagram TEXT, web TEXT,
    detalle TEXT,                          -- qué pasó en el lugar / cómo comunicarse
    proposito TEXT NOT NULL DEFAULT 'llaveros',
    proposito_detalle TEXT,                -- para custom / otro
    via TEXT,                              -- vía preferida
    estado TEXT NOT NULL DEFAULT 'nuevo',
    ocr TEXT,                              -- texto leído de la foto
    foto BYTEA, foto2 BYTEA
  );
  -- Potencial minorista: desde acá se prepara el acuerdo de la solapa Acuerdos.
  -- (la columna se mantiene sincronizada con proposito = 'minorista'; ver más abajo)
  ALTER TABLE contactos_tarjetas ADD COLUMN IF NOT EXISTS minorista BOOLEAN NOT NULL DEFAULT FALSE;
  ALTER TABLE contactos_tarjetas ADD COLUMN IF NOT EXISTS telefono_fijo TEXT; -- telefono = celular (WhatsApp)
  ALTER TABLE contactos_tarjetas ADD COLUMN IF NOT EXISTS telefono_otro TEXT; -- los demás números, separados por " / "
  ALTER TABLE contactos_tarjetas ADD COLUMN IF NOT EXISTS direccion TEXT; -- calle y número leídos de la tarjeta; llenan el domicilio del acuerdo
  UPDATE contactos_tarjetas SET proposito = 'minorista' WHERE minorista AND proposito NOT LIKE '%minorista%';
  ALTER TABLE contactos_tarjetas ADD COLUMN IF NOT EXISTS intencion TEXT; -- qué querés decirle / responderle a este contacto
  CREATE TABLE IF NOT EXISTS contactos_agente (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    instrucciones TEXT NOT NULL DEFAULT '',
    editada_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE TABLE IF NOT EXISTS contactos_envios (
    id SERIAL PRIMARY KEY,
    contacto_id INTEGER NOT NULL REFERENCES contactos_tarjetas(id) ON DELETE CASCADE,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    via TEXT NOT NULL,
    proposito TEXT,
    mensaje TEXT
  );
  -- Materiales para mandar según el propósito (videos, carpetas de imágenes): son links, el archivo vive donde lo subas.
  CREATE TABLE IF NOT EXISTS contactos_materiales (
    id SERIAL PRIMARY KEY,
    proposito TEXT NOT NULL,
    titulo TEXT NOT NULL,
    url TEXT NOT NULL,
    orden INTEGER NOT NULL DEFAULT 0
  );
  -- Archivos privados (videos, imágenes) para mandar a contactos: viven en la base, nunca en el repo ni en la web.
  CREATE TABLE IF NOT EXISTS contactos_archivos (
    nombre TEXT PRIMARY KEY,
    mime TEXT NOT NULL,
    datos BYTEA NOT NULL,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE TABLE IF NOT EXISTS contactos_ajustes (
    clave TEXT PRIMARY KEY,
    valor TEXT NOT NULL DEFAULT ''
  );
`);

const q = async (sql, args = []) => (await db.execute({ sql, args })).rows;

class ContactoError extends Error {
  constructor(status, mensaje) {
    super(mensaje);
    this.status = status;
  }
}

const texto = (v, max) => {
  const s = String(v ?? '').trim();
  return s ? s.slice(0, max) : null;
};
const elegir = (v, lista, porDefecto = null) => (lista.includes(v) ? v : porDefecto);

// El propósito es de elección múltiple: se guarda como "stands,minorista" (sin repetidos ni inválidos).
const propositos = (v) => {
  const lista = (Array.isArray(v) ? v : String(v ?? '').split(',')).map((x) => String(x).trim()).filter((x, i, a) => PROPOSITOS.includes(x) && a.indexOf(x) === i);
  return lista.length ? lista : ['llaveros'];
};

// Campos de texto editables: [clave del body, columna, largo máximo]
const CAMPOS = [
  ['nombre', 'nombre', 120],
  ['empresa', 'empresa', 160],
  ['rubro', 'rubro', 120],
  ['telefono', 'telefono', 60],
  ['telefonoFijo', 'telefono_fijo', 60],
  ['telefonoOtro', 'telefono_otro', 120],
  ['mail', 'mail', 160],
  ['instagram', 'instagram', 80],
  ['web', 'web', 200],
  ['direccion', 'direccion', 200],
  ['detalle', 'detalle', 2000],
  ['propositoDetalle', 'proposito_detalle', 1000],
  ['intencion', 'intencion', 1000],
  ['ocr', 'ocr', 4000],
];

function parseId(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new ContactoError(400, 'Id inválido.');
  return n;
}

const csv = (v) => `"${String(v ?? '').replace(/"/g, '""').replace(/\r?\n/g, ' ')}"`;

// Material PRIVADO (videos, imágenes): vive en server/material/ y solo se entrega con sesión de admin
// (GET /contactos/material/:archivo). En la tabla se guarda como "privado:<archivo>". Se manda como SEGUNDO mensaje.
// Se siembra una sola vez; después se edita desde la solapa.
const CARPETA_MATERIAL = join(dirname(fileURLToPath(import.meta.url)), 'material');
const NOMBRE_MATERIAL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/;
const BASE_MATERIAL = 'privado:';
const MATERIAL_INICIAL = [
  ['llaveros', 'Video de los llaveros', 'llaveros-reel.mp4'],
  ['stands', 'Video del stand de mostrador', 'stands-reel.mp4'],
  ['minorista', 'Video del stand de mostrador', 'stands-reel.mp4'],
  ['menues', 'Menú NFC 7 · Celular centrado', 'menu-07-celular-centrado.png'],
  ['menues', 'Menú NFC 9 · Póker centrado, ícono stand', 'menu-09-poker-centrado-icono-stand.png'],
  ['menues', 'Menú NFC 10 · Celular centrado, ícono stand', 'menu-10-celular-centrado-icono-stand.png'],
  ['menues', 'Menú NFC 11 · Celular menú + WiFi', 'menu-11-celular-menu-wifi.png'],
  ['menues', 'Menú NFC 12 · Póker menú + WiFi', 'menu-12-poker-menu-wifi.png'],
  ['menues', 'Menú NFC 13 · Tarjeta menú + WiFi', 'menu-13-tarjeta-menu-wifi.png'],
  ['menues', 'Menú NFC 14 · Póker reseña', 'menu-14-poker-resena.png'],
  ['menues', 'Hoja con todos los diseños', 'menu-hoja-resumen.png'],
];
const MIME = { mp4: 'video/mp4', mov: 'video/quicktime', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', pdf: 'application/pdf' };
const mimeDe = (nombre) => MIME[String(nombre).split('.').pop().toLowerCase()] || null;

// En desarrollo: si existe server/material/ (ignorada por git), se importa a la base y se siembran los materiales de ejemplo.
// En producción esa carpeta no existe: los archivos se suben desde el panel (📎 Materiales para mandar).
if (existsSync(CARPETA_MATERIAL)) {
  for (const nombre of readdirSync(CARPETA_MATERIAL)) {
    if (!NOMBRE_MATERIAL.test(nombre) || !mimeDe(nombre)) continue;
    await q('INSERT INTO contactos_archivos (nombre, mime, datos) VALUES (?, ?, ?) ON CONFLICT (nombre) DO NOTHING RETURNING nombre', [nombre, mimeDe(nombre), readFileSync(join(CARPETA_MATERIAL, nombre))]);
  }
  const yaSembrado = await q(`SELECT 1 FROM contactos_ajustes WHERE clave = 'materiales_sembrados'`);
  if (!yaSembrado.length) {
    for (const [i, [proposito, titulo, archivo]] of MATERIAL_INICIAL.entries()) {
      if (!existsSync(join(CARPETA_MATERIAL, archivo))) continue;
      await q('INSERT INTO contactos_materiales (proposito, titulo, url, orden) VALUES (?, ?, ?, ?) RETURNING id', [proposito, titulo, `${BASE_MATERIAL}${archivo}`, i]);
    }
    await q(`INSERT INTO contactos_ajustes (clave, valor) VALUES ('materiales_sembrados', '1') RETURNING clave`);
  }
}

async function leerMateriales() {
  const materiales = await q('SELECT id, proposito, titulo, url FROM contactos_materiales ORDER BY orden, id');
  const ig = (await q(`SELECT valor FROM contactos_ajustes WHERE clave = 'instagram_url'`))[0];
  return { materiales, instagram: ig?.valor || '' };
}

export function crearContactosAdminRouter() {
  const router = express.Router();
  const wrap = (fn) => async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      if (err instanceof ContactoError) return res.status(err.status).json({ error: err.message });
      console.error('[contactos]', err);
      res.status(500).json({ error: 'No se pudo completar la operación.' });
    }
  };

  router.get(
    '/contactos',
    wrap(async (_req, res) => {
      const filas = await q(
        `SELECT id, creado_en, nombre, empresa, rubro, telefono, telefono_fijo AS "telefonoFijo", telefono_otro AS "telefonoOtro", mail, instagram, web, direccion, detalle,
                proposito, proposito_detalle, intencion, via, estado, ocr, minorista,
                (foto IS NOT NULL) AS tiene_foto, (foto2 IS NOT NULL) AS tiene_foto2
           FROM contactos_tarjetas ORDER BY creado_en DESC, id DESC`
      );
      const envios = await q('SELECT id, contacto_id, creado_en, via, proposito, mensaje FROM contactos_envios ORDER BY creado_en DESC, id DESC');
      const porContacto = new Map();
      for (const e of envios) {
        if (!porContacto.has(e.contacto_id)) porContacto.set(e.contacto_id, []);
        porContacto.get(e.contacto_id).push(e);
      }
      res.json({ contactos: filas.map((f) => ({ ...f, envios: porContacto.get(f.id) || [] })) });
    })
  );

  router.get(
    '/contactos/exportar',
    wrap(async (_req, res) => {
      const filas = await q(
        `SELECT c.*, (SELECT string_agg(to_char(e.creado_en AT TIME ZONE 'America/Argentina/Buenos_Aires', 'DD/MM/YYYY HH24:MI') || ' ' || e.via, ' | ' ORDER BY e.creado_en)
                        FROM contactos_envios e WHERE e.contacto_id = c.id) AS historial
           FROM contactos_tarjetas c ORDER BY c.creado_en`
      );
      const cab = ['Fecha', 'Nombre', 'Empresa', 'Rubro', 'Celular (WhatsApp)', 'Teléfono fijo', 'Otros teléfonos', 'Mail', 'Instagram', 'Web', 'Dirección', 'Propósito', 'Minorista', 'Detalle del propósito', 'Vía', 'Estado', 'Qué pasó', 'Contactos hechos'];
      const lineas = [cab.map(csv).join(';')];
      for (const f of filas) {
        lineas.push(
          [
            new Date(f.creado_en).toLocaleDateString('es-AR'),
            f.nombre, f.empresa, f.rubro, f.telefono, f.telefono_fijo, f.telefono_otro, f.mail, f.instagram, f.web, f.direccion,
            f.proposito, f.minorista ? 'Sí' : 'No', f.proposito_detalle, f.via, f.estado, f.detalle, f.historial,
          ].map(csv).join(';')
        );
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="contactos-nexttap.csv"');
      // BOM + separador ";" para que Excel en español lo abra en columnas y con tildes.
      res.send('﻿sep=;\r\n' + lineas.join('\r\n'));
    })
  );

  registrarRutasAgente(router, {
    q,
    wrap,
    ContactoError,
    parseId,
    vias: VIAS,
    etiquetas: { llaveros: 'Vender llaveros', stands: 'Vender stands', minorista: 'Potencial minorista (vendedor de nuestro producto)', menues: 'Cotización de menúes', custom: 'Algo custom', otro: 'Otro' },
  });

  // Materiales para mandar (links por propósito) y el Instagram de NextTap que va en los mensajes.
  router.get(
    '/contactos/materiales',
    wrap(async (_req, res) => {
      res.json(await leerMateriales());
    })
  );

  router.put(
    '/contactos/materiales',
    wrap(async (req, res) => {
      const entrada = Array.isArray(req.body?.materiales) ? req.body.materiales.slice(0, 40) : [];
      const limpios = [];
      for (const m of entrada) {
        const proposito = elegir(m?.proposito, PROPOSITOS);
        const titulo = texto(m?.titulo, 80);
        const url = String(m?.url ?? '').trim().slice(0, 500);
        if (!proposito || !titulo || !url) continue;
        const privado = /^privado:([^\s]+)$/.exec(url);
        if (privado ? !NOMBRE_MATERIAL.test(privado[1]) : !/^https:\/\/[^\s]+$/i.test(url)) throw new ContactoError(400, `El link de "${titulo}" tiene que empezar con https://`);
        limpios.push({ proposito, titulo, url });
      }
      const instagram = String(req.body?.instagram ?? '').trim().slice(0, 300);
      if (instagram && !/^https:\/\/[^\s]+$/i.test(instagram)) throw new ContactoError(400, 'El link de Instagram tiene que empezar con https://');
      await q('DELETE FROM contactos_materiales RETURNING id');
      for (const [i, m] of limpios.entries()) {
        await q('INSERT INTO contactos_materiales (proposito, titulo, url, orden) VALUES (?, ?, ?, ?) RETURNING id', [m.proposito, m.titulo, m.url, i]);
      }
      await q(`INSERT INTO contactos_ajustes (clave, valor) VALUES ('instagram_url', ?) ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor RETURNING clave`, [instagram]);
      res.json({ ok: true });
    })
  );

  // Entrega un archivo de la biblioteca privada. Solo con sesión de admin (el router ya exige requireAdmin).
  router.get(
    '/contactos/material/:archivo',
    wrap(async (req, res) => {
      const archivo = req.params.archivo;
      const fila = NOMBRE_MATERIAL.test(archivo) ? (await q('SELECT mime, datos FROM contactos_archivos WHERE nombre = ?', [archivo]))[0] : null;
      if (!fila) throw new ContactoError(404, 'No existe ese archivo.');
      res.setHeader('Content-Type', fila.mime);
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.setHeader('X-Robots-Tag', 'noindex');
      res.send(fila.datos);
    })
  );

  // Sube un archivo a la biblioteca privada (cuerpo binario). Devuelve el nombre con el que quedó guardado.
  router.put(
    '/contactos/material/:archivo',
    express.raw({ type: () => true, limit: '40mb' }),
    wrap(async (req, res) => {
      const original = req.params.archivo;
      const ext = String(original).split('.').pop().toLowerCase();
      const mime = MIME[ext];
      if (!mime) throw new ContactoError(400, 'Formato no permitido (usá mp4, mov, png, jpg, webp o pdf).');
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw new ContactoError(400, 'Falta el archivo.');
      // Nombre seguro y sin pisar otro archivo: se le suma un sufijo si ya existe.
      const base = String(original).replace(/\.[^.]+$/, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 60) || 'archivo';
      let nombre = `${base}.${ext}`;
      for (let n = 2; (await q('SELECT 1 FROM contactos_archivos WHERE nombre = ?', [nombre])).length; n++) nombre = `${base}-${n}.${ext}`;
      await q('INSERT INTO contactos_archivos (nombre, mime, datos) VALUES (?, ?, ?) RETURNING nombre', [nombre, mime, req.body]);
      res.status(201).json({ nombre });
    })
  );

  router.get('/contactos/ia', (_req, res) => res.json({ disponible: iaDisponible() }));

  router.post(
    '/contactos/leer-tarjeta',
    express.raw({ type: 'image/*', limit: '8mb' }),
    wrap(async (req, res) => {
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw new ContactoError(400, 'Falta la imagen.');
      try {
        res.json({ datos: await leerTarjetaConIA(req.body, req.headers['content-type']?.split(';')[0] || 'image/jpeg') });
      } catch (err) {
        if (err.codigo) throw new ContactoError(err.codigo, err.message);
        throw err;
      }
    })
  );

  router.post(
    '/contactos',
    wrap(async (req, res) => {
      const b = req.body || {};
      const valores = CAMPOS.map(([k, , max]) => texto(b[k], max));
      const lista = propositos(b.proposito);
      const proposito = lista.join(',');
      const via = elegir(b.via, VIAS);
      const cols = CAMPOS.map(([, c]) => c);
      const filas = await q(
        `INSERT INTO contactos_tarjetas (${cols.join(', ')}, proposito, via, minorista)
         VALUES (${[...cols, 'p', 'v', 'm'].map(() => '?').join(', ')}) RETURNING id`,
        [...valores, proposito, via, lista.includes('minorista')]
      );
      res.status(201).json({ id: filas[0].id });
    })
  );

  router.patch(
    '/contactos/:id',
    wrap(async (req, res) => {
      const id = parseId(req.params.id);
      const b = req.body || {};
      const sets = [];
      const args = [];
      for (const [k, c, max] of CAMPOS) {
        if (k in b) {
          sets.push(`${c} = ?`);
          args.push(texto(b[k], max));
        }
      }
      if ('proposito' in b) {
        const lista = propositos(b.proposito);
        sets.push('proposito = ?', 'minorista = ?');
        args.push(lista.join(','), lista.includes('minorista'));
      }
      if ('via' in b) {
        sets.push('via = ?');
        args.push(elegir(b.via, VIAS));
      }
      if ('estado' in b) {
        const estado = elegir(b.estado, ESTADOS);
        if (!estado) throw new ContactoError(400, 'Estado inválido.');
        sets.push('estado = ?');
        args.push(estado);
      }
      if (!sets.length) throw new ContactoError(400, 'No hay nada para cambiar.');
      const r = await db.execute({ sql: `UPDATE contactos_tarjetas SET ${sets.join(', ')} WHERE id = ?`, args: [...args, id] });
      if (!r.rowsAffected) throw new ContactoError(404, 'No existe ese contacto.');
      res.json({ ok: true });
    })
  );

  router.delete(
    '/contactos/envios/:id',
    wrap(async (req, res) => {
      await db.execute({ sql: 'DELETE FROM contactos_envios WHERE id = ?', args: [parseId(req.params.id)] });
      res.json({ ok: true });
    })
  );

  router.delete(
    '/contactos/:id',
    wrap(async (req, res) => {
      await db.execute({ sql: 'DELETE FROM contactos_tarjetas WHERE id = ?', args: [parseId(req.params.id)] });
      res.json({ ok: true });
    })
  );

  router.put(
    '/contactos/:id/foto/:n',
    express.raw({ type: 'image/*', limit: '8mb' }),
    wrap(async (req, res) => {
      const id = parseId(req.params.id);
      const col = req.params.n === '2' ? 'foto2' : req.params.n === '1' ? 'foto' : null;
      if (!col) throw new ContactoError(400, 'Foto inválida.');
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw new ContactoError(400, 'Falta la imagen.');
      const r = await db.execute({ sql: `UPDATE contactos_tarjetas SET ${col} = ? WHERE id = ?`, args: [req.body, id] });
      if (!r.rowsAffected) throw new ContactoError(404, 'No existe ese contacto.');
      res.json({ ok: true });
    })
  );

  router.get(
    '/contactos/:id/foto/:n',
    wrap(async (req, res) => {
      const id = parseId(req.params.id);
      const col = req.params.n === '2' ? 'foto2' : 'foto';
      const filas = await q(`SELECT ${col} AS foto FROM contactos_tarjetas WHERE id = ?`, [id]);
      if (!filas[0]?.foto) throw new ContactoError(404, 'Sin foto.');
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.send(filas[0].foto);
    })
  );

  router.post(
    '/contactos/:id/envios',
    wrap(async (req, res) => {
      const id = parseId(req.params.id);
      const b = req.body || {};
      const via = elegir(b.via, VIAS);
      if (!via) throw new ContactoError(400, 'Falta la vía.');
      const existe = await q('SELECT id FROM contactos_tarjetas WHERE id = ?', [id]);
      if (!existe.length) throw new ContactoError(404, 'No existe ese contacto.');
      const filas = await q(
        'INSERT INTO contactos_envios (contacto_id, via, proposito, mensaje) VALUES (?, ?, ?, ?) RETURNING id',
        [id, via, b.proposito ? propositos(b.proposito).join(',') : null, texto(b.mensaje, 4000)]
      );
      await db.execute({ sql: `UPDATE contactos_tarjetas SET estado = 'contactado' WHERE id = ? AND estado = 'nuevo'`, args: [id] });
      res.status(201).json({ id: filas[0].id });
    })
  );

  return router;
}
