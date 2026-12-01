import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizarCodigo, motivoNoUsable, aplicarCodigo } from './codigos-promo.js';

test('normalizarCodigo: mayúsculas, sin espacios, rechaza raros', () => {
  assert.equal(normalizarCodigo(' rrpp mdp '), 'RRPPMDP');
  assert.equal(normalizarCodigo('ab'), '');
  assert.equal(normalizarCodigo('hola!!!'), '');
  assert.equal(normalizarCodigo(null), '');
});

test('motivoNoUsable: inactivo, vencido, agotado, ok', () => {
  const base = { activo: true, usos_max: 1, vence_en: null };
  assert.equal(motivoNoUsable(null, 0), 'Ese código no existe o ya no está activo.');
  assert.equal(motivoNoUsable({ ...base, activo: false }, 0), 'Ese código no existe o ya no está activo.');
  assert.equal(motivoNoUsable({ ...base, vence_en: '2020-01-01' }, 0), 'Ese código venció.');
  assert.equal(motivoNoUsable(base, 1), 'Ese código ya fue usado.');
  assert.equal(motivoNoUsable(base, 0), null);
});

test('aplicarCodigo: items_gratis deja todo en 0 y no toca más allá del tope', () => {
  const r = aplicarCodigo({ tipo: 'items_gratis', max_unidades: null }, [20000, 20000]);
  assert.deepEqual(r.precios, [0, 0]);
  assert.equal(r.descuento, 40000);
  const t = aplicarCodigo({ tipo: 'items_gratis', max_unidades: 2 }, [20000, 20000, 20000]);
  assert.deepEqual(t.precios, [0, 0, 20000]);
});

test('aplicarCodigo: pct redondea', () => {
  const r = aplicarCodigo({ tipo: 'pct', descuento_pct: 15, max_unidades: null }, [19990]);
  assert.deepEqual(r.precios, [16992]);
  assert.equal(r.descuento, 2998);
});
