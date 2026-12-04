// Lectura de tarjetas con una IA de visión (Gemini de Google, plan gratuito).
// Entiende qué es nombre, empresa, cargo, teléfono de WhatsApp, etc., cosa que el OCR
// del navegador (Tesseract) no hace bien. Es opcional: sin GEMINI_API_KEY el endpoint
// avisa y la solapa Contactos sigue con el lector del navegador.
//
//   GEMINI_API_KEY   clave gratis de https://aistudio.google.com/apikey (va en el .env / Render)
//   GEMINI_MODEL     opcional; por defecto se elige solo un modelo "flash" disponible
//
// Ojo con la privacidad: en el plan gratuito Google puede usar lo que se manda para
// mejorar sus productos. Acá solo viaja la foto de la tarjeta, nunca otros datos.

const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const MODELOS_PREFERIDOS = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-flash-latest'];

export const iaDisponible = () => Boolean(process.env.GEMINI_API_KEY);

const PROMPT = `Esta es la foto de una tarjeta personal o un volante de un comercio o profesional de Argentina.
Extraé los datos con estas reglas:
- nombre: la PERSONA de contacto (nombre y apellido). Nunca el nombre del comercio. Si no hay una persona, vacío.
- cargo: su cargo o título, si figura.
- empresa: el nombre del comercio, marca o estudio.
- rubro: a qué se dedica, en pocas palabras (ej. "peluquería", "imprenta"). Si no lo dice, DEDUCILO por el nombre del comercio, el logo, los servicios o los productos que figuran; solo si no hay ninguna pista, dejalo vacío.
- telefonos: TODOS los números que veas. Para cada uno poné tipo "whatsapp" si tiene el ícono o la palabra WhatsApp, "celular" si es móvil (empieza con 11, 15 o +54 9), "fijo" si es línea fija, "otro" si no se sabe.
- mail, web: tal cual figuran. instagram: solo el usuario, sin @ ni link.
- direccion: calle y número, con la localidad si aparece.
No inventes nada: lo que no se vea claro, dejalo vacío.`;

const ESQUEMA = {
  type: 'OBJECT',
  properties: {
    nombre: { type: 'STRING' },
    cargo: { type: 'STRING' },
    empresa: { type: 'STRING' },
    rubro: { type: 'STRING' },
    telefonos: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { numero: { type: 'STRING' }, tipo: { type: 'STRING', enum: ['whatsapp', 'celular', 'fijo', 'otro'] } },
        required: ['numero', 'tipo'],
      },
    },
    mail: { type: 'STRING' },
    web: { type: 'STRING' },
    instagram: { type: 'STRING' },
    direccion: { type: 'STRING' },
  },
};

class IaError extends Error {
  constructor(mensaje, codigo = 502) {
    super(mensaje);
    this.codigo = codigo;
  }
}

let modeloElegido = null;

// Los nombres de modelo cambian con el tiempo: si el preferido ya no existe, se busca uno "flash" vigente.
async function elegirModelo(clave) {
  if (process.env.GEMINI_MODEL) return process.env.GEMINI_MODEL;
  if (modeloElegido) return modeloElegido;
  try {
    const res = await fetch(`${BASE}/models?pageSize=200`, { headers: { 'x-goog-api-key': clave } });
    if (res.ok) {
      const { models = [] } = await res.json();
      const ok = models
        .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
        .map((m) => m.name.replace(/^models\//, ''));
      modeloElegido =
        MODELOS_PREFERIDOS.find((m) => ok.includes(m)) ||
        ok.filter((m) => /flash/.test(m) && !/(lite|image|tts|thinking|preview|exp|live|audio)/.test(m)).sort().pop() ||
        MODELOS_PREFERIDOS[0];
      return modeloElegido;
    }
  } catch {
    /* sin listado: se prueba con el preferido */
  }
  return MODELOS_PREFERIDOS[0];
}

const limpiar = (v, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * Reparte los teléfonos en tres campos: celular (WhatsApp), fijo y otros. El celular es el
 * de WhatsApp si hay uno rotulado; si no, el primero que parezca móvil (11, 15, +54 9).
 */
export function repartirTelefonos(lista) {
  const ordenados = ordenarTelefonos(lista, 20);
  const tipos = new Map((Array.isArray(lista) ? lista : []).map((t) => [limpiar(t?.numero, 40), t?.tipo]));
  const esCelular = (n) => ['whatsapp', 'celular'].includes(tipos.get(n));
  const celular = ordenados.find(esCelular) || '';
  const fijo = ordenados.find((n) => n !== celular && tipos.get(n) === 'fijo') || '';
  const otros = ordenados.filter((n) => n !== celular && n !== fijo);
  return { telefono: celular, telefonoFijo: fijo, telefonoOtro: otros.join(' / ') };
}

/** Ordena los teléfonos: WhatsApp primero, después celulares, después el resto. */
export function ordenarTelefonos(lista, tope = 3) {
  const peso = { whatsapp: 0, celular: 1, otro: 2, fijo: 3 };
  const vistos = new Set();
  return (Array.isArray(lista) ? lista : [])
    .map((t, i) => ({ numero: limpiar(t?.numero, 40), tipo: t?.tipo, i }))
    .filter((t) => t.numero.replace(/\D/g, '').length >= 8)
    .filter((t) => {
      const k = t.numero.replace(/\D/g, '').slice(-8);
      if (vistos.has(k)) return false;
      vistos.add(k);
      return true;
    })
    .sort((a, b) => {
      // Dentro del mismo tipo, los que empiezan con 11 o 15 van antes (Buenos Aires).
      const bonus = (t) => (/^\+?(?:54\s*9?\s*)?(?:0?11|15)/.test(t.numero.replace(/[\s().-]/g, '')) ? -0.5 : 0);
      return (peso[a.tipo] ?? 2) + bonus(a) - ((peso[b.tipo] ?? 2) + bonus(b)) || a.i - b.i;
    })
    .slice(0, tope)
    .map((t) => t.numero);
}

/** Normaliza lo que devuelve la IA a los campos de la solapa. */
export function normalizarDatos(crudo) {
  const d = crudo && typeof crudo === 'object' ? crudo : {};
  return {
    nombre: limpiar(d.nombre, 120),
    cargo: limpiar(d.cargo, 120),
    empresa: limpiar(d.empresa, 160),
    rubro: limpiar(d.rubro, 120),
    ...repartirTelefonos(d.telefonos),
    mail: limpiar(d.mail, 160).toLowerCase(),
    web: limpiar(d.web, 200),
    instagram: limpiar(d.instagram, 80).replace(/^@+/, ''),
    direccion: limpiar(d.direccion, 200),
  };
}

/**
 * Manda la foto a Gemini y devuelve los campos. Lanza IaError (con `codigo` HTTP)
 * si falta la clave, si se agotó la cuota gratuita o si la respuesta no sirve.
 */
export async function leerTarjetaConIA(buffer, mime = 'image/jpeg') {
  const clave = process.env.GEMINI_API_KEY;
  if (!clave) throw new IaError('IA_NO_CONFIGURADA', 503);
  const modelo = await elegirModelo(clave);
  const res = await fetch(`${BASE}/models/${encodeURIComponent(modelo)}:generateContent`, {
    method: 'POST',
    headers: { 'x-goog-api-key': clave, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: PROMPT }, { inlineData: { mimeType: mime, data: buffer.toString('base64') } }] }],
      generationConfig: { temperature: 0, responseMimeType: 'application/json', responseSchema: ESQUEMA },
    }),
  });
  if (res.status === 404) modeloElegido = null; // el modelo ya no existe: la próxima vez se vuelve a buscar
  if (res.status === 429) throw new IaError('Se agotó la cuota gratuita de la IA por ahora. Se usa el lector del navegador.', 429);
  if (res.status === 400 || res.status === 403) {
    const detalle = await res.text();
    console.error('[contactos-ia]', res.status, detalle.slice(0, 300));
    throw new IaError('La clave de la IA no es válida o no tiene permiso.', 502);
  }
  if (!res.ok) throw new IaError(`La IA respondió ${res.status}.`, 502);
  const cuerpo = await res.json();
  const texto = cuerpo?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
  try {
    return normalizarDatos(JSON.parse(texto));
  } catch {
    throw new IaError('La IA devolvió una respuesta que no se pudo leer.', 502);
  }
}
