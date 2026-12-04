import test from 'node:test';
import assert from 'node:assert/strict';
import { armarContexto, redactarMensaje, INSTRUCCIONES_BASE } from './contactos-agente.js';

const contacto = { nombre: 'Lola Gómez', empresa: 'Peluquería Lola', rubro: 'Belleza', detalle: 'Le gustó el exhibidor, pidió ver precios', intencion: '' };

test('el contexto lleva la nota del local, el chat ordenado y las instrucciones', () => {
  const ctx = armarContexto({
    instrucciones: 'Vendo llaveros NFC.',
    contacto,
    envios: [{ creado_en: '2026-12-01T12:00:00Z', mensaje: 'Hola Lola!' }],
    chat: [{ creado_en: '2026-12-01T13:00:00Z', direccion: 'recibido', texto: 'Cuánto sale?' }],
    ejemplos: ['Hola Ana! Soy Mariano'],
    via: 'wpp',
    pedido: 'pasale el precio del kit',
    etiquetaProposito: 'Vender stands + Potencial minorista',
  });
  assert.match(ctx, /Vendo llaveros NFC\./);
  assert.match(ctx, /Le gustó el exhibidor/);
  assert.match(ctx, /pasale el precio del kit/);
  assert.match(ctx, /Vender stands \+ Potencial minorista/);
  assert.ok(ctx.indexOf('Hola Lola!') < ctx.indexOf('Cuánto sale?'));
  assert.match(ctx, /Lola Gómez: Cuánto sale\?/);
  assert.match(ctx, /Hola Ana! Soy Mariano/);
});

test('sin chat es el primer mensaje y se usan las instrucciones base', () => {
  const ctx = armarContexto({ contacto, via: 'wpp', etiquetaProposito: 'Vender llaveros' });
  assert.match(ctx, /es el primer mensaje/);
  assert.ok(ctx.includes(INSTRUCCIONES_BASE.slice(0, 30)));
});

test('sin clave avisa; con clave llama a la API de Claude y devuelve el texto', async () => {
  const original = { fetch: globalThis.fetch, key: process.env.ANTHROPIC_API_KEY };
  try {
    delete process.env.ANTHROPIC_API_KEY;
    await assert.rejects(redactarMensaje('x'), (e) => e.status === 503 && e.message === 'AGENTE_NO_CONFIGURADO');
    process.env.ANTHROPIC_API_KEY = 'clave-de-prueba';
    let visto;
    globalThis.fetch = async (url, init) => {
      visto = { url: String(url), headers: init.headers, body: JSON.parse(init.body) };
      return new Response(JSON.stringify({ content: [{ type: 'text', text: '"Hola Lola! Te paso el detalle."' }] }), { status: 200 });
    };
    const m = await redactarMensaje('contexto');
    assert.equal(visto.url, 'https://api.anthropic.com/v1/messages');
    assert.equal(visto.headers['x-api-key'], 'clave-de-prueba');
    assert.equal(visto.body.messages[0].content, 'contexto');
    assert.match(visto.body.system, /UN solo mensaje/);
    assert.equal(m, 'Hola Lola! Te paso el detalle.');
    globalThis.fetch = async () => new Response('{}', { status: 429 });
    await assert.rejects(redactarMensaje('x'), (e) => e.status === 429);
  } finally {
    globalThis.fetch = original.fetch;
    original.key === undefined ? delete process.env.ANTHROPIC_API_KEY : (process.env.ANTHROPIC_API_KEY = original.key);
  }
});
