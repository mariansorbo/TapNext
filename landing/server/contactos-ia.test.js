import test from 'node:test';
import assert from 'node:assert/strict';
import { ordenarTelefonos, repartirTelefonos, normalizarDatos, leerTarjetaConIA } from './contactos-ia.js';

test('ordena los teléfonos: WhatsApp y 11 primero, fijos al final, sin repetidos', () => {
  const r = ordenarTelefonos([
    { numero: '4222-1111', tipo: 'fijo' },
    { numero: '11 5555-1234', tipo: 'whatsapp' },
    { numero: '011 5555 1234', tipo: 'celular' },
    { numero: '221 444-8888', tipo: 'celular' },
  ]);
  assert.deepEqual(r, ['11 5555-1234', '221 444-8888', '4222-1111']);
});

test('normaliza lo que devuelve la IA', () => {
  const d = normalizarDatos({ nombre: '  Lola   Gómez ', mail: 'LOLA@X.COM', instagram: '@lola', telefonos: [{ numero: '11 5555 1234', tipo: 'whatsapp' }] });
  assert.equal(d.nombre, 'Lola Gómez');
  assert.equal(d.mail, 'lola@x.com');
  assert.equal(d.instagram, 'lola');
  assert.equal(d.telefono, '11 5555 1234');
});

test('reparte celular, fijo y otros', () => {
  const r = repartirTelefonos([
    { numero: '4222-1111', tipo: 'fijo' },
    { numero: '11 5555-1234', tipo: 'whatsapp' },
    { numero: '0800-333-4444', tipo: 'otro' },
    { numero: '221 444-8888', tipo: 'celular' },
  ]);
  assert.deepEqual(r, { telefono: '11 5555-1234', telefonoFijo: '4222-1111', telefonoOtro: '221 444-8888 / 0800-333-4444' });
  assert.deepEqual(repartirTelefonos([]), { telefono: '', telefonoFijo: '', telefonoOtro: '' });
});

test('sin clave avisa; con clave llama a Gemini y arma los datos', async () => {
  const original = { fetch: globalThis.fetch, key: process.env.GEMINI_API_KEY, model: process.env.GEMINI_MODEL };
  try {
    delete process.env.GEMINI_API_KEY;
    await assert.rejects(leerTarjetaConIA(Buffer.from('x')), (e) => e.codigo === 503 && e.message === 'IA_NO_CONFIGURADA');
    process.env.GEMINI_API_KEY = 'clave-de-prueba';
    process.env.GEMINI_MODEL = 'modelo-falso';
    let visto;
    globalThis.fetch = async (url, init) => {
      visto = { url: String(url), body: JSON.parse(init.body), clave: init.headers['x-goog-api-key'] };
      const texto = JSON.stringify({ nombre: 'Martín Rodríguez', empresa: 'Gráfica del Sur', telefonos: [{ numero: '4222-1111', tipo: 'fijo' }, { numero: '11 5555-1234', tipo: 'whatsapp' }] });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: texto }] } }] }), { status: 200 });
    };
    const d = await leerTarjetaConIA(Buffer.from('imagen'), 'image/jpeg');
    assert.match(visto.url, /models\/modelo-falso:generateContent$/);
    assert.equal(visto.clave, 'clave-de-prueba');
    assert.equal(visto.body.contents[0].parts[1].inlineData.mimeType, 'image/jpeg');
    assert.equal(d.nombre, 'Martín Rodríguez');
    assert.equal(d.telefono, '11 5555-1234');
    assert.equal(d.telefonoFijo, '4222-1111');
    globalThis.fetch = async () => new Response('{}', { status: 429 });
    await assert.rejects(leerTarjetaConIA(Buffer.from('x')), (e) => e.codigo === 429);
  } finally {
    globalThis.fetch = original.fetch;
    for (const [k, v] of [['GEMINI_API_KEY', original.key], ['GEMINI_MODEL', original.model]]) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
});
