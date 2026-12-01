// Operaciones del libro de un acuerdo contra la base: cargar, confirmar, observar, anular y
// liquidar movimientos. Las reglas de cuenta están en acuerdos-libro.js (puras, con tests).
//
// Cada función devuelve { status, body } (el caller hace res.status(status).json(body)).
// `por` es 'admin' o 'comercio'. Un movimiento lo confirma SIEMPRE la parte que no lo cargó.
// Lo confirmado no se toca: una corrección se hace con un movimiento nuevo.

import {
  TIPOS_LLAVERO, ROTULO_TIPO, normalizarMovimiento, fechaValida, calcularCuenta, fotoLiquidacion, puedeSaldarse,
  hashMovimiento, quienConfirma, textoMovimiento,
} from './acuerdos-libro.js';
import { pesos } from './acuerdos-texto.js';

const err = (status, error) => ({ status, body: { error } });
const ok = (body = { ok: true }) => ({ status: 200, body });

// Hoy en Argentina (YYYY-MM-DD), aunque el server corra en UTC.
export const hoyAR = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });

export const ESTADOS_CON_CUENTA = ['pagado', 'saldado'];

export function crearCuenta(deps) {
  const { db, enviarCorreo = async () => false, avisarAdmin = async () => {} } = deps;
  const q = async (sql, args = []) => (await db.execute({ sql, args })).rows;
  const one = async (sql, args = []) => (await q(sql, args))[0] || null;

  const parsear = (r) => ({ ...r, detalle: JSON.parse(r.detalle) });
  async function movimientos(acuerdoId) {
    return (await q(`SELECT * FROM acuerdo_movimientos WHERE acuerdo_id = ? ORDER BY id`, [acuerdoId])).map(parsear);
  }
  const cuentaDe = (a, params, movs) =>
    calcularCuenta({ params, anticipoPagado: ESTADOS_CON_CUENTA.includes(a.estado), movimientos: movs });

  // Lo que ve cada parte: cuenta + movimientos con lo que puede hacer con cada uno.
  function vistaDe(a, params, movs, rol) {
    const cuenta = cuentaDe(a, params, movs);
    return {
      cuenta,
      movimientos: movs.map((m) => ({
        id: m.id,
        tipo: m.tipo,
        texto: textoMovimiento(m),
        detalle: m.detalle,
        fecha: m.fecha,
        nota: m.nota || '',
        cargadoPor: m.cargado_por,
        cargadoEn: m.cargado_en,
        estado: m.estado,
        confirmadoPor: m.confirmado_por || null,
        confirmadoEn: m.confirmado_en || null,
        observacion: m.observacion || '',
        anuladoMotivo: m.anulado_motivo || '',
        huella: String(m.hash).slice(0, 12),
        // Acciones disponibles para quien mira:
        puedeConfirmar: m.estado === 'pendiente' && quienConfirma(m) === rol,
        puedeObservar: rol === 'comercio' && m.estado === 'pendiente' && m.cargado_por === 'admin',
        puedeAnular: (m.estado === 'pendiente' || m.estado === 'observado') && (rol === 'admin' || m.cargado_por === rol),
      })),
    };
  }

  // A dónde mandarle la copia al comercio: su mail (o el que dio al firmar si verificó por WhatsApp).
  async function mailDelComercio(a) {
    if (a.canal === 'email') return a.email;
    return (await one(`SELECT mail_copia FROM acuerdo_firmas WHERE acuerdo_id = ?`, [a.id]))?.mail_copia || null;
  }

  async function notificar(a, params, titulo, m, cuenta, { alComercio }) {
    const lineas = [
      `${titulo} — ${a.comercio}`,
      `${textoMovimiento(m)}${m.fecha ? ` (${m.fecha})` : ''}${m.nota ? ` · "${m.nota}"` : ''}`,
      `Saldo actual: ${cuenta.saldo > 0 ? `el comercio debe ${pesos(cuenta.saldo)}` : cuenta.saldo < 0 ? `saldo a favor del comercio ${pesos(-cuenta.saldo)}` : 'en cero'}.`,
    ];
    avisarAdmin({ asunto: `📒 ${titulo} — ${a.comercio}`, lineas }).catch(() => {});
    if (alComercio) {
      const to = await mailDelComercio(a);
      if (to) enviarCorreo({ to, subject: `${titulo} — tu cuenta con NextTap`, text: `${lineas.join('\n')}\n\nPodés ver todo el detalle en el link de tu acuerdo.` }).catch(() => {});
    }
  }

  async function insertar(a, { tipo, detalle, fecha, nota, por, meta }) {
    const prev = await one(`SELECT hash FROM acuerdo_movimientos WHERE acuerdo_id = ? ORDER BY id DESC LIMIT 1`, [a.id]);
    const cargadoEn = new Date().toISOString();
    const hash = hashMovimiento(prev?.hash, { acuerdoId: a.id, tipo, detalle, fecha, nota, cargadoPor: por, cargadoEn });
    const [fila] = await q(
      `INSERT INTO acuerdo_movimientos (acuerdo_id, tipo, detalle, fecha, nota, cargado_por, cargado_en, hash, hash_prev, confirmado_meta)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [a.id, tipo, JSON.stringify(detalle), fecha, nota || null, por, cargadoEn, hash, prev?.hash || null, JSON.stringify({ cargo: meta || {} })]
    );
    return one(`SELECT * FROM acuerdo_movimientos WHERE id = ?`, [fila.id]).then(parsear);
  }

  async function registrar(a, params, { tipo, entrada, fecha, nota, por, meta }) {
    if (a.estado === 'saldado') return err(409, 'Este acuerdo ya está saldado.');
    if (a.estado !== 'pagado') return err(409, 'Todavía no se recibió el anticipo: no se pueden cargar movimientos.');
    if (por === 'comercio' && tipo !== 'pago') return err(403, 'El comercio solo puede avisar pagos.');
    const norm = normalizarMovimiento(tipo, entrada);
    if (norm.error) return err(400, norm.error);
    if (fecha && !fechaValida(fecha)) return err(400, 'La fecha no es válida.');
    const movs = await movimientos(a.id);
    const cuenta = cuentaDe(a, params, movs);
    const abiertos = movs.filter((m) => m.estado === 'pendiente' || m.estado === 'observado');
    if (tipo !== 'pago') {
      if (cuenta.liquidacionConfirmada) return err(409, 'La cuenta ya está liquidada: solo se pueden cargar pagos.');
      if (abiertos.some((m) => m.tipo === 'liquidacion')) return err(409, 'Hay una liquidación esperando confirmación.');
    }
    // No pasarse de lo acordado (contando lo que ya está cargado y esperando confirmación).
    const enCurso = (t) => abiertos.filter((m) => m.tipo === t).reduce((o, m) => {
      for (const k of TIPOS_LLAVERO) o[k] = (o[k] || 0) + (m.detalle[k] || 0);
      return o;
    }, {});
    if (tipo === 'entrega') {
      const ya = enCurso('entrega');
      for (const k of TIPOS_LLAVERO) {
        const falta = cuenta.porEntregar[k] - (ya[k] || 0);
        if ((norm.detalle[k] || 0) > falta) return err(409, `Te pasás de lo acordado en ${ROTULO_TIPO[k]}: faltan entregar ${Math.max(0, falta)}.`);
      }
    }
    if (tipo === 'devolucion') {
      const ya = enCurso('devolucion');
      for (const k of TIPOS_LLAVERO) {
        const queda = cuenta.enPoder[k] - (ya[k] || 0);
        if ((norm.detalle[k] || 0) > queda) return err(409, `No se pueden devolver más ${ROTULO_TIPO[k]} de los que tiene el comercio (${Math.max(0, queda)}).`);
      }
    }
    const m = await insertar(a, { tipo, detalle: norm.detalle, fecha: fecha || hoyAR(), nota: String(nota || '').slice(0, 300), por, meta });
    if (por === 'comercio') notificar(a, params, 'El comercio avisó un pago (falta que lo confirmes)', m, cuenta, { alComercio: false });
    return ok({ ok: true, id: m.id });
  }

  // Reevalúa el cierre: liquidación confirmada + saldo cero + nada pendiente → saldado.
  async function reevaluarCierre(a, params) {
    const fresco = await one(`SELECT * FROM acuerdos WHERE id = ?`, [a.id]);
    if (fresco.estado !== 'pagado') return fresco;
    const cuenta = cuentaDe(fresco, params, await movimientos(a.id));
    if (!puedeSaldarse(cuenta)) return fresco;
    const r = await db.execute({ sql: `UPDATE acuerdos SET estado = 'saldado', saldado_en = NOW() WHERE id = ? AND estado = 'pagado'`, args: [a.id] });
    return r.rowsAffected ? { ...fresco, estado: 'saldado' } : fresco;
  }

  async function confirmar(a, params, mid, por, meta) {
    const m = (await movimientos(a.id)).find((x) => x.id === Number(mid));
    if (!m) return err(404, 'Movimiento no encontrado.');
    if (m.estado !== 'pendiente') return err(409, 'Este movimiento ya no está esperando confirmación.');
    if (quienConfirma(m) !== por) return err(403, 'Este movimiento lo tiene que confirmar la otra parte.');
    const r = await db.execute({
      sql: `UPDATE acuerdo_movimientos SET estado = 'confirmado', confirmado_por = ?, confirmado_en = NOW(), confirmado_meta = ? WHERE id = ? AND estado = 'pendiente'`,
      args: [por, JSON.stringify({ cargo: JSON.parse(m.confirmado_meta || '{}').cargo || {}, confirmo: meta || {} }), m.id],
    });
    if (!r.rowsAffected) return err(409, 'Este movimiento ya fue confirmado.');
    const fresco = await reevaluarCierre(a, params);
    const cuenta = cuentaDe(fresco, params, await movimientos(a.id));
    const cerro = fresco.estado === 'saldado';
    await notificar(fresco, params, cerro ? '✅ Cuenta saldada' : 'Movimiento confirmado', { ...m, estado: 'confirmado' }, cuenta, { alComercio: true });
    return ok({ ok: true, saldado: cerro });
  }

  async function observar(a, params, mid, nota) {
    const texto = String(nota || '').trim().slice(0, 300);
    if (texto.length < 3) return err(400, 'Contanos qué no coincide.');
    const m = (await movimientos(a.id)).find((x) => x.id === Number(mid));
    if (!m) return err(404, 'Movimiento no encontrado.');
    if (m.estado !== 'pendiente' || m.cargado_por !== 'admin') return err(409, 'Este movimiento no se puede observar.');
    await q(`UPDATE acuerdo_movimientos SET estado = 'observado', observacion = ?, observado_en = NOW() WHERE id = ? AND estado = 'pendiente'`, [texto, m.id]);
    const cuenta = cuentaDe(a, params, await movimientos(a.id));
    notificar(a, params, 'El comercio observó un movimiento', { ...m, nota: `Observación: ${texto}` }, cuenta, { alComercio: false });
    return ok();
  }

  async function anular(a, mid, por, motivo) {
    const m = (await movimientos(a.id)).find((x) => x.id === Number(mid));
    if (!m) return err(404, 'Movimiento no encontrado.');
    if (m.estado !== 'pendiente' && m.estado !== 'observado')
      return err(409, 'Un movimiento confirmado no se anula: se corrige cargando otro movimiento.');
    if (por !== 'admin' && m.cargado_por !== por) return err(403, 'Solo podés anular lo que cargaste vos.');
    const texto = String(motivo || '').trim().slice(0, 300);
    if (texto.length < 3) return err(400, 'Poné el motivo.');
    await q(`UPDATE acuerdo_movimientos SET estado = 'anulado', anulado_por = ?, anulado_en = NOW(), anulado_motivo = ? WHERE id = ? AND estado IN ('pendiente','observado')`, [por, texto, m.id]);
    return ok();
  }

  async function liquidar(a, params, { nota, meta }) {
    if (a.estado !== 'pagado') return err(409, a.estado === 'saldado' ? 'Este acuerdo ya está saldado.' : 'Todavía no se recibió el anticipo.');
    const movs = await movimientos(a.id);
    if (movs.some((m) => m.tipo === 'liquidacion' && m.estado !== 'anulado')) return err(409, 'Ya hay una liquidación cargada.');
    if (movs.some((m) => m.estado === 'pendiente' || m.estado === 'observado'))
      return err(409, 'Antes de liquidar, confirmá o anulá los movimientos que están pendientes.');
    const cuenta = cuentaDe(a, params, movs);
    if (cuenta.entregado.total < 1) return err(409, 'No hay entregas confirmadas: no hay nada que liquidar.');
    const m = await insertar(a, { tipo: 'liquidacion', detalle: fotoLiquidacion(cuenta), fecha: hoyAR(), nota: String(nota || '').slice(0, 300), por: 'admin', meta });
    return ok({ ok: true, id: m.id });
  }

  return { movimientos, cuentaDe, vistaDe, registrar, confirmar, observar, anular, liquidar };
}
