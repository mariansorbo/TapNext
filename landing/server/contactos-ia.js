// IA de Google (Gemini, plan gratuito) para la solapa Contactos:
//   - leerTarjetaConIA: lee la foto de una tarjeta (visión) y devuelve nombre, empresa, rubro, teléfonos…
//   - generarTextoConGemini: redacta texto (lo usa el agente de mensajes cuando no hay clave de Claude).
// Es opcional: sin GEMINI_API_KEY la solapa sigue con el lector del navegador (Tesseract).
//
//   GEMINI_API_KEY   clave gratis de https://aistudio.google.com/apikey (va en el .env / Render)
//   GEMINI_MODEL     opcional; por defecto se prueban los modelos "flash" vigentes de la cuenta
//
// Ojo con la privacidad: en el plan gratuito Google puede usar lo que se manda para mejorar sus
// productos. Acá solo viaja la foto de la tarjeta o el contexto de un contacto, nunca otros datos.

const BASE = 'https://generativelanguage.googleapis.com/v1beta';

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

export class IaError extends Error {
  constructor(mensaje, codigo = 502) {
    super(mensaje);
    this.codigo = codigo;
  }
}

// ---------------------------------------------------------------- elección de modelo
// Google retira modelos seguido ("gemini-2.5-flash ya no está disponible para cuentas nuevas"): en vez de fijar
// uno, se listan los de la cuenta y se prueban en orden hasta que uno responda. Primero los "lite" (responden en
// ~3 s; los flash grandes tardan 15-20 s y suelen estar saturados en el plan gratis), de la versión más nueva a la
// más vieja; después los flash. Cada intento tiene tope de tiempo. El que anda se recuerda un rato.
let modelos = { lista: null, hasta: 0 };
let ultimoQueAnda = null;

function versionDe(nombre) {
  const m = /^gemini-(\d+(?:\.\d+)?)-flash(-lite)?$/.exec(nombre);
  return m ? { v: parseFloat(m[1]), lite: Boolean(m[2]) } : null;
}

async function candidatos(clave) {
  if (process.env.GEMINI_MODEL) return [process.env.GEMINI_MODEL];
  if (!modelos.lista || Date.now() > modelos.hasta) {
    let nombres = [];
    try {
      const res = await fetch(`${BASE}/models?pageSize=200`, { headers: { 'x-goog-api-key': clave } });
      if (res.ok) {
        const { models = [] } = await res.json();
        nombres = models.filter((m) => (m.supportedGenerationMethods || []).includes('generateContent')).map((m) => m.name.replace(/^models\//, ''));
      }
    } catch {
      /* sin listado: se usan los alias */
    }
    const estables = nombres
      .map((n) => ({ n, ...versionDe(n) }))
      .filter((x) => x.v)
      .sort((a, b) => Number(b.lite) - Number(a.lite) || b.v - a.v)
      .map((x) => x.n);
    modelos = { lista: [...estables.slice(0, 6), 'gemini-flash-lite-latest', 'gemini-flash-latest'], hasta: Date.now() + 60 * 60 * 1000 };
  }
  return ultimoQueAnda ? [ultimoQueAnda, ...modelos.lista.filter((m) => m !== ultimoQueAnda)] : modelos.lista;
}

/**
 * Llama a generateContent probando modelos hasta que uno responda. 404 (retirado), 503 (saturado),
 * 429 (cuota de ese modelo) y 500 pasan al siguiente; 400/403 es la clave y corta.
 */
async function llamarGemini(cuerpo) {
  const clave = process.env.GEMINI_API_KEY;
  if (!clave) throw new IaError('IA_NO_CONFIGURADA', 503);
  let ultimo = 502;
  for (const modelo of (await candidatos(clave)).slice(0, 6)) {
    let res;
    try {
      res = await fetch(`${BASE}/models/${encodeURIComponent(modelo)}:generateContent`, {
        method: 'POST',
        headers: { 'x-goog-api-key': clave, 'Content-Type': 'application/json' },
        body: JSON.stringify(cuerpo),
        signal: AbortSignal.timeout(20000), // un modelo lento no deja colgado el pedido: se pasa al siguiente
      });
    } catch {
      ultimo = 504;
      continue;
    }
    if (res.ok) {
      ultimoQueAnda = modelo;
      return res.json();
    }
    ultimo = res.status;
    if ([404, 429, 500, 503].includes(res.status)) {
      if (res.status === 404 && modelo === ultimoQueAnda) ultimoQueAnda = null;
      continue;
    }
    if (res.status === 400 || res.status === 403) {
      console.error('[contactos-ia]', res.status, (await res.text()).slice(0, 300));
      throw new IaError('La clave de la IA no es válida o no tiene permiso.', 502);
    }
    throw new IaError(`La IA respondió ${res.status}.`, 502);
  }
  modelos = { lista: null, hasta: 0 }; // la próxima vez se vuelve a listar
  if (ultimo === 504) throw new IaError('La IA tardó demasiado en responder. Probá de nuevo.', 504);
  if (ultimo === 429) throw new IaError('Se agotó la cuota gratuita de la IA por ahora. Probá en un rato.', 429);
  throw new IaError('La IA está saturada o sin modelos disponibles ahora. Probá en un rato.', 503);
}

const textoDe = (cuerpo) => cuerpo?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';

/** Redacta texto con Gemini (system + user). Lo usa el agente de mensajes si no hay clave de Claude. */
export async function generarTextoConGemini(sistema, usuario) {
  const cuerpo = await llamarGemini({
    systemInstruction: { parts: [{ text: sistema }] },
    contents: [{ role: 'user', parts: [{ text: usuario }] }],
    generationConfig: { temperature: 0.7, maxOutputTokens: 2000 },
  });
  const texto = textoDe(cuerpo).trim();
  if (!texto) throw new IaError('La IA no devolvió ningún mensaje.', 502);
  return texto;
}

// ---------------------------------------------------------------- lectura de tarjetas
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
  const cuerpo = await llamarGemini({
    contents: [{ parts: [{ text: PROMPT }, { inlineData: { mimeType: mime, data: buffer.toString('base64') } }] }],
    generationConfig: { temperature: 0, responseMimeType: 'application/json', responseSchema: ESQUEMA },
  });
  try {
    return normalizarDatos(JSON.parse(textoDe(cuerpo)));
  } catch {
    throw new IaError('La IA devolvió una respuesta que no se pudo leer.', 502);
  }
}
