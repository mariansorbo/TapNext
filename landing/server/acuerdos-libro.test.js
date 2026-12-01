import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizarParams } from './acuerdos-texto.js';
import {
  esperadoPorTipo, normalizarMovimiento, calcularCuenta, fotoLiquidacion, puedeSaldarse, hashMovimiento, quienConfirma, textoMovimiento,
} from './acuerdos-libro.js';

const params = normalizarParams({
  valorReposicionStand: 30000, valorReposicionMuestra: 8000, unidIg: 5, unidWpp: 3, pendWpp: 3, pendAlias: 2,
}).params; // contrato: 5 IG, 6 WPP (3+3), 2 alias = 13 llaveros; $8.000 c/u; anticipo $50.000

const mov = (tipo, detalle, extra = {}) => ({ id: Math.random(), tipo, detalle, estado: 'confirmado', cargado_por: 'admin', ...extra });

test('esperado: entregado al firmar + pendiente, por tipo', () => {
  const e = esperadoPorTipo(params);
  assert.deepEqual({ ig: e.ig, wpp: e.wpp, alias: e.alias, total: e.total }, { ig: 5, wpp: 6, alias: 2, total: 13 });
});

test('normalizarMovimiento: entregas, devoluciones y pagos', () => {
  assert.deepEqual(normalizarMovimiento('entrega', { ig: '5', wpp: 3 }).detalle, { ig: 5, wpp: 3, alias: 0 });
  assert.match(normalizarMovimiento('entrega', { ig: 0 }).error, /al menos un llavero/);
  assert.match(normalizarMovimiento('devolucion', {}).error, /al menos un llavero/);
  assert.deepEqual(normalizarMovimiento('pago', { monto: '12000.5', via: 'efectivo' }).detalle, { monto: 12000.5, via: 'efectivo', sentido: 'a_nexttap' });
  assert.equal(normalizarMovimiento('pago', { monto: 100, via: 'raro', sentido: 'al_comercio' }).detalle.via, 'transferencia');
  assert.match(normalizarMovimiento('pago', { monto: 0 }).error, /mayor a 0/);
  assert.match(normalizarMovimiento('liquidacion', {}).error, /no válido/);
});

test('cuenta: antes de entregar nada, todo está por entregar y no se debe nada', () => {
  const c = calcularCuenta({ params, anticipoPagado: true, movimientos: [] });
  assert.equal(c.entregado.total, 0);
  assert.equal(c.porEntregar.total, 13);
  assert.equal(c.importe, 0);
  assert.equal(c.saldo, -50000); // el anticipo queda a favor del comercio hasta que entregue
});

test('cuenta: primera entrega, segunda entrega, devolución y pagos', () => {
  const m1 = mov('entrega', { ig: 5, wpp: 3, alias: 0 }); // 8 llaveros al firmar
  let c = calcularCuenta({ params, anticipoPagado: true, movimientos: [m1] });
  assert.equal(c.enPoder.total, 8);
  assert.equal(c.porEntregar.total, 5);
  assert.equal(c.importe, 64000); // 8 × $8.000
  assert.equal(c.saldo, 14000); // 64.000 − anticipo 50.000

  const m2 = mov('entrega', { ig: 0, wpp: 3, alias: 2 }); // segunda entrega (pendientes)
  const m3 = mov('devolucion', { ig: 1, wpp: 1, alias: 0 });
  const m4 = mov('pago', { monto: 10000, via: 'transferencia', sentido: 'a_nexttap' });
  c = calcularCuenta({ params, anticipoPagado: true, movimientos: [m1, m2, m3, m4] });
  assert.equal(c.entregado.total, 13);
  assert.equal(c.porEntregar.total, 0);
  assert.equal(c.devuelto.total, 2);
  assert.equal(c.enPoder.total, 11);
  assert.equal(c.importe, 88000);
  assert.equal(c.saldo, 28000); // 88.000 − 50.000 − 10.000
});

test('los movimientos pendientes, observados o anulados no cuentan en el saldo', () => {
  const ok = mov('entrega', { ig: 5, wpp: 0, alias: 0 });
  const pend = mov('entrega', { ig: 0, wpp: 3, alias: 0 }, { estado: 'pendiente' });
  const obs = mov('pago', { monto: 99999, via: 'efectivo', sentido: 'a_nexttap' }, { estado: 'observado' });
  const anu = mov('devolucion', { ig: 5, wpp: 0, alias: 0 }, { estado: 'anulado' });
  const c = calcularCuenta({ params, anticipoPagado: false, movimientos: [ok, pend, obs, anu] });
  assert.equal(c.enPoder.total, 5);
  assert.equal(c.saldo, 40000); // sin anticipo recibido: 5 × 8.000
  assert.equal(c.movimientosPendientes, 2);
});

test('liquidación y cierre: se salda con liquidación confirmada y saldo cero', () => {
  const base = [mov('entrega', { ig: 5, wpp: 3, alias: 0 }), mov('devolucion', { ig: 0, wpp: 1, alias: 0 })];
  let c = calcularCuenta({ params, anticipoPagado: true, movimientos: base }); // 7 × 8.000 = 56.000 − 50.000 = 6.000
  assert.equal(c.saldo, 6000);
  const foto = fotoLiquidacion(c);
  assert.equal(foto.unidadesVendidas, 7);
  assert.equal(foto.saldo, 6000);

  const liq = mov('liquidacion', foto);
  c = calcularCuenta({ params, anticipoPagado: true, movimientos: [...base, liq] });
  assert.equal(c.liquidacionConfirmada, true);
  assert.equal(puedeSaldarse(c), false); // todavía debe $6.000

  const pago = mov('pago', { monto: 6000, via: 'efectivo', sentido: 'a_nexttap' });
  c = calcularCuenta({ params, anticipoPagado: true, movimientos: [...base, liq, pago] });
  assert.equal(c.saldo, 0);
  assert.equal(puedeSaldarse(c), true);

  // con algo pendiente de confirmar no se cierra
  const pendiente = mov('pago', { monto: 1, via: 'efectivo', sentido: 'a_nexttap' }, { estado: 'pendiente' });
  assert.equal(puedeSaldarse(calcularCuenta({ params, anticipoPagado: true, movimientos: [...base, liq, pago, pendiente] })), false);
});

test('saldo a favor del comercio se cierra devolviéndole la plata', () => {
  const base = [mov('entrega', { ig: 5, wpp: 0, alias: 0 })]; // 40.000 − 50.000 = −10.000
  const liq = mov('liquidacion', fotoLiquidacion(calcularCuenta({ params, anticipoPagado: true, movimientos: base })));
  let c = calcularCuenta({ params, anticipoPagado: true, movimientos: [...base, liq] });
  assert.equal(c.saldo, -10000);
  const reembolso = mov('pago', { monto: 10000, via: 'transferencia', sentido: 'al_comercio' });
  c = calcularCuenta({ params, anticipoPagado: true, movimientos: [...base, liq, reembolso] });
  assert.equal(c.saldo, 0);
  assert.equal(puedeSaldarse(c), true);
});

test('cadena de huellas: cambiar un movimiento cambia todas las siguientes', () => {
  const a = { acuerdoId: 1, tipo: 'entrega', detalle: { ig: 5 }, fecha: '2026-12-01', nota: '', cargadoPor: 'admin', cargadoEn: '2026-12-01T10:00:00Z' };
  const h1 = hashMovimiento(null, a);
  const h2 = hashMovimiento(h1, { ...a, tipo: 'pago' });
  assert.equal(h1, hashMovimiento(null, a)); // determinística
  assert.notEqual(h1, hashMovimiento(null, { ...a, detalle: { ig: 6 } }));
  assert.notEqual(h2, hashMovimiento('otra', { ...a, tipo: 'pago' }));
});

test('quién confirma y cómo se lee un movimiento', () => {
  assert.equal(quienConfirma({ cargado_por: 'admin' }), 'comercio');
  assert.equal(quienConfirma({ cargado_por: 'comercio' }), 'admin');
  assert.equal(textoMovimiento({ tipo: 'entrega', detalle: { ig: 5, wpp: 3 } }), 'Entrega de 5 de Instagram, 3 de WhatsApp');
  assert.match(textoMovimiento({ tipo: 'pago', detalle: { monto: 6000, via: 'efectivo', sentido: 'a_nexttap' } }), /Pago de \$6\.000 \(efectivo\)/);
});
