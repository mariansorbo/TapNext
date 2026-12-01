import { test } from 'node:test';
import assert from 'node:assert/strict';
import { construirWsc, validarWifi } from './wifi-wsc.js';

test('wsc: estructura TLV con SSID y clave', () => {
  const b = construirWsc('Bar', 'clave1234');
  assert.deepEqual([...b.slice(0, 2)], [0x10, 0x0e]);
  assert.equal((b[2] << 8) | b[3], b.length - 4);
  const txt = Buffer.from(b).toString('latin1');
  assert.ok(txt.includes('Bar') && txt.includes('clave1234'));
});
test('wsc: entra holgado en una NTAG215 (504 bytes)', () => {
  assert.ok(construirWsc('x'.repeat(32), 'y'.repeat(63)).length < 200);
});
test('wsc: red abierta usa auth 0x0001', () => {
  const b = [...construirWsc('Libre', '')];
  const i = b.findIndex((v, k) => v === 0x10 && b[k + 1] === 0x03);
  assert.deepEqual(b.slice(i + 4, i + 6), [0x00, 0x01]);
});
test('validarWifi', () => {
  assert.ok(validarWifi('', 'x').error);
  assert.ok(validarWifi('A', '123').error);
  assert.deepEqual(validarWifi(' Bar "1". ', 'clave;1234'), { ssid: 'Bar "1".', password: 'clave;1234' });
});
