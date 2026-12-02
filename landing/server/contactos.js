// Solapa "Contactos" del admin: tarjetas y volantes que se juntan en la calle.
// Se saca la foto, se anota qué pasó y con qué propósito se va a contactar
// (vender llaveros, cotizar menúes, algo custom, vender stands…), y se deja
// registrado por qué vía se mandó cada mensaje. Acá nunca se manda nada solo:
// el envío lo hace el admin desde su celular (WhatsApp / Instagram / mail).
//
// Admin (montado bajo /api/admin con requireAdmin):
//   GET    /contactos                  → lista (sin fotos) + historial de contactos de cada uno
//   POST   /contactos                  → alta { nombre, empresa, rubro, telefono, mail, instagram, web,
//                                              detalle, proposito, propositoDetalle, via, ocr }
//   PATCH  /contactos/:id              → mismos campos + estado
//   DELETE /contactos/:id
//   PUT    /contactos/:id/foto/:n      → cuerpo binario image/* (n = 1 frente, 2 dorso)
//   GET    /contactos/:id/foto/:n      → la imagen
//   POST   /contactos/:id/envios       → { via, proposito, mensaje }: deja asentado un contacto
//   DELETE /contactos/envios/:id       → deshace un asiento
//   GET    /contactos/exportar         → CSV (abre en Excel) con todos los contactos
//
// La lectura de la tarjeta (OCR) se hace en el navegador (src/contactos-admin.js),
// sin claves ni servicios externos; acá solo se guarda el texto leído (`ocr`).

import express from 'express';
import { db } from './db.js';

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
  ALTER TABLE contactos_tarjetas ADD COLUMN IF NOT EXISTS direccion TEXT; -- calle y número leídos de la tarjeta; llenan el domicilio del acuerdo
  UPDATE contactos_tarjetas SET proposito = 'minorista' WHERE minorista AND proposito <> 'minorista';
  CREATE TABLE IF NOT EXISTS contactos_envios (
    id SERIAL PRIMARY KEY,
    contacto_id INTEGER NOT NULL REFERENCES contactos_tarjetas(id) ON DELETE CASCADE,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    via TEXT NOT NULL,
    proposito TEXT,
    mensaje TEXT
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

// Campos de texto editables: [clave del body, columna, largo máximo]
const CAMPOS = [
  ['nombre', 'nombre', 120],
  ['empresa', 'empresa', 160],
  ['rubro', 'rubro', 120],
  ['telefono', 'telefono', 60],
  ['mail', 'mail', 160],
  ['instagram', 'instagram', 80],
  ['web', 'web', 200],
  ['direccion', 'direccion', 200],
  ['detalle', 'detalle', 2000],
  ['propositoDetalle', 'proposito_detalle', 1000],
  ['ocr', 'ocr', 4000],
];

function parseId(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new ContactoError(400, 'Id inválido.');
  return n;
}

const csv = (v) => `"${String(v ?? '').replace(/"/g, '""').replace(/\r?\n/g, ' ')}"`;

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
        `SELECT id, creado_en, nombre, empresa, rubro, telefono, mail, instagram, web, direccion, detalle,
                proposito, proposito_detalle, via, estado, ocr, minorista,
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
      const cab = ['Fecha', 'Nombre', 'Empresa', 'Rubro', 'Teléfono', 'Mail', 'Instagram', 'Web', 'Dirección', 'Propósito', 'Minorista', 'Detalle del propósito', 'Vía', 'Estado', 'Qué pasó', 'Contactos hechos'];
      const lineas = [cab.map(csv).join(';')];
      for (const f of filas) {
        lineas.push(
          [
            new Date(f.creado_en).toLocaleDateString('es-AR'),
            f.nombre, f.empresa, f.rubro, f.telefono, f.mail, f.instagram, f.web, f.direccion,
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

  router.post(
    '/contactos',
    wrap(async (req, res) => {
      const b = req.body || {};
      const valores = CAMPOS.map(([k, , max]) => texto(b[k], max));
      const proposito = elegir(b.proposito, PROPOSITOS, 'llaveros');
      const via = elegir(b.via, VIAS);
      const cols = CAMPOS.map(([, c]) => c);
      const filas = await q(
        `INSERT INTO contactos_tarjetas (${cols.join(', ')}, proposito, via, minorista)
         VALUES (${[...cols, 'p', 'v', 'm'].map(() => '?').join(', ')}) RETURNING id`,
        [...valores, proposito, via, proposito === 'minorista']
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
        const proposito = elegir(b.proposito, PROPOSITOS, 'llaveros');
        sets.push('proposito = ?', 'minorista = ?');
        args.push(proposito, proposito === 'minorista');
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
        [id, via, elegir(b.proposito, PROPOSITOS), texto(b.mensaje, 4000)]
      );
      await db.execute({ sql: `UPDATE contactos_tarjetas SET estado = 'contactado' WHERE id = ? AND estado = 'nuevo'`, args: [id] });
      res.status(201).json({ id: filas[0].id });
    })
  );

  return router;
}
