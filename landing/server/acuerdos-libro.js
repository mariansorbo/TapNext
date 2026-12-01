// Libro de movimientos de un acuerdo: reglas puras (sin base de datos ni red).
//
// Cada acuerdo tiene un libro que solo se agrega, nunca se edita: entregas, devoluciones,
// pagos y la liquidación final. Cada movimiento lo carga una parte y lo confirma la OTRA;
// hasta entonces está "pendiente" y NO cuenta en el saldo. Una corrección se hace
// anulando (queda a la vista) y volviendo a cargar.
//
// Qué cuenta como deuda (cláusulas 4, 5 y 6 del contrato): todo llavero entregado y no
// devuelto en buen estado se paga al precio de rendición. Saldo = lo que debe el comercio
// menos anticipo y pagos, más lo que NextTap le haya devuelto.

import { createHash } from 'node:crypto';

export const TIPOS = ['entrega', 'devolucion', 'pago', 'liquidacion'];
export const TIPOS_LLAVERO = ['ig', 'wpp', 'alias'];
export const ROTULO_TIPO = { ig: 'Instagram', wpp: 'WhatsApp', alias: 'Datos de transferencia' };
export const VIAS_PAGO = ['transferencia', 'mercadopago', 'efectivo'];

const entero = (n) => Math.max(0, Math.trunc(Number(n) || 0));
const suma = (o) => TIPOS_LLAVERO.reduce((t, k) => t + (o[k] || 0), 0);
const conTotal = (o) => ({ ...o, total: suma(o) });
const sinTotal = (o) => ({ ig: o.ig || 0, wpp: o.wpp || 0, alias: o.alias || 0 });
const redondear = (n) => Math.round(Number(n) * 100) / 100;

// Lo acordado en el contrato por tipo de llavero (entregado al firmar + pendiente).
export function esperadoPorTipo(p) {
  return conTotal({
    ig: (p.unidIg || 0) + (p.pendIg || 0),
    wpp: (p.unidWpp || 0) + (p.pendWpp || 0),
    alias: (p.unidAlias || 0) + (p.pendAlias || 0),
  });
}

// Valida y limpia lo que mandó quien carga el movimiento. { detalle } o { error }.
export function normalizarMovimiento(tipo, entrada = {}) {
  if (tipo === 'entrega' || tipo === 'devolucion') {
    const detalle = { ig: entero(entrada.ig), wpp: entero(entrada.wpp), alias: entero(entrada.alias) };
    if (suma(detalle) < 1) return { error: 'Cargá al menos un llavero.' };
    return { detalle };
  }
  if (tipo === 'pago') {
    const monto = redondear(entrada.monto);
    if (!(monto > 0)) return { error: 'El monto tiene que ser mayor a 0.' };
    const via = VIAS_PAGO.includes(entrada.via) ? entrada.via : 'transferencia';
    const sentido = entrada.sentido === 'al_comercio' ? 'al_comercio' : 'a_nexttap';
    return { detalle: { monto, via, sentido } };
  }
  return { error: 'Tipo de movimiento no válido.' };
}

export const fechaValida = (f) => /^\d{4}-\d{2}-\d{2}$/.test(String(f || '')) && !Number.isNaN(Date.parse(`${f}T12:00:00Z`));

// Cuenta del acuerdo. Solo cuentan los movimientos CONFIRMADOS; los pendientes se informan aparte.
// anticipoPagado: true si el anticipo ya se recibió (estado "pagado" o "saldado").
export function calcularCuenta({ params, anticipoPagado, movimientos }) {
  const esperado = esperadoPorTipo(params);
  const entregado = { ig: 0, wpp: 0, alias: 0 };
  const devuelto = { ig: 0, wpp: 0, alias: 0 };
  let pagosANextTap = 0;
  let reembolsos = 0;
  let liquidacion = null;
  let pendientes = 0;
  for (const m of movimientos) {
    if (m.estado === 'pendiente' || m.estado === 'observado') {
      pendientes += 1;
      continue;
    }
    if (m.estado !== 'confirmado') continue; // anulados no cuentan
    const d = m.detalle;
    if (m.tipo === 'entrega') for (const k of TIPOS_LLAVERO) entregado[k] += d[k] || 0;
    else if (m.tipo === 'devolucion') for (const k of TIPOS_LLAVERO) devuelto[k] += d[k] || 0;
    else if (m.tipo === 'pago') {
      if (d.sentido === 'al_comercio') reembolsos += d.monto;
      else pagosANextTap += d.monto;
    } else if (m.tipo === 'liquidacion') liquidacion = m;
  }
  const enPoder = { ig: entregado.ig - devuelto.ig, wpp: entregado.wpp - devuelto.wpp, alias: entregado.alias - devuelto.alias };
  const porEntregar = {
    ig: Math.max(0, esperado.ig - entregado.ig),
    wpp: Math.max(0, esperado.wpp - entregado.wpp),
    alias: Math.max(0, esperado.alias - entregado.alias),
  };
  const precio = params.precioRendicion;
  const anticipo = anticipoPagado ? params.anticipo : 0;
  const importe = redondear(suma(enPoder) * precio); // todo lo que no se devuelve se paga (cláusula 5)
  const saldo = redondear(importe - anticipo - pagosANextTap + reembolsos); // >0 debe el comercio; <0 saldo a favor
  return {
    esperado: conTotal(esperado),
    entregado: conTotal(entregado),
    porEntregar: conTotal(porEntregar),
    devuelto: conTotal(devuelto),
    enPoder: conTotal(enPoder),
    precio,
    importe,
    anticipo,
    pagosANextTap: redondear(pagosANextTap),
    reembolsos: redondear(reembolsos),
    saldo,
    movimientosPendientes: pendientes,
    liquidacionConfirmada: Boolean(liquidacion),
  };
}

// Foto de la cuenta que se firma en la liquidación (no cambia aunque después se cargue otra cosa).
export function fotoLiquidacion(cuenta) {
  return {
    entregado: sinTotal(cuenta.entregado),
    devuelto: sinTotal(cuenta.devuelto),
    vendidos: sinTotal(cuenta.enPoder),
    unidadesVendidas: cuenta.enPoder.total,
    precio: cuenta.precio,
    importe: cuenta.importe,
    anticipo: cuenta.anticipo,
    pagosANextTap: cuenta.pagosANextTap,
    reembolsos: cuenta.reembolsos,
    saldo: cuenta.saldo,
  };
}

// El acuerdo se salda cuando la liquidación está confirmada por las dos partes y el saldo es cero.
export const puedeSaldarse = (cuenta) => cuenta.liquidacionConfirmada && Math.abs(cuenta.saldo) < 0.005 && cuenta.movimientosPendientes === 0;

// Cadena de huellas: cada movimiento incluye la huella del anterior, así que alterar uno
// cambia todas las siguientes.
export function hashMovimiento(hashPrevio, contenido) {
  const canonico = JSON.stringify([
    contenido.acuerdoId, contenido.tipo, contenido.detalle, contenido.fecha, contenido.nota || '', contenido.cargadoPor, contenido.cargadoEn,
  ]);
  return createHash('sha256').update(`${hashPrevio || ''}|${canonico}`).digest('hex');
}

// Qué falta para que este movimiento quede firme: lo confirma la parte que NO lo cargó.
export const quienConfirma = (m) => (m.cargado_por === 'admin' ? 'comercio' : 'admin');

export function textoMovimiento(m) {
  const d = m.detalle;
  const lista = TIPOS_LLAVERO.filter((k) => d[k]).map((k) => `${d[k]} de ${ROTULO_TIPO[k]}`).join(', ');
  if (m.tipo === 'entrega') return `Entrega de ${lista}`;
  if (m.tipo === 'devolucion') return `Devolución de ${lista}`;
  if (m.tipo === 'pago')
    return d.sentido === 'al_comercio' ? `Devolución de saldo al comercio por $${d.monto.toLocaleString('es-AR')}` : `Pago de $${d.monto.toLocaleString('es-AR')} (${d.via})`;
  if (m.tipo === 'liquidacion') return `Liquidación: ${d.unidadesVendidas} llaveros a $${d.precio.toLocaleString('es-AR')}, saldo $${d.saldo.toLocaleString('es-AR')}`;
  return m.tipo;
}
