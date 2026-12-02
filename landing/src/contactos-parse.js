// Funciones puras de la solapa Contactos: sacar datos del texto que el OCR lee de
// una tarjeta, normalizar teléfonos para WhatsApp y armar los mensajes.
// Sin DOM, para poder probarlas con `node --test`.

const RE_MAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;
const RE_WEB = /\b(?:https?:\/\/)?(?:www\.)[^\s,;|]+|\b[a-z0-9-]+\.(?:com|com\.ar|net|org|tech|ar|shop|store)(?:\/[^\s,;|]*)?\b/i;

export function limpiarInstagram(v) {
  return String(v || '')
    .trim()
    .replace(/^https?:\/\/(www\.)?instagram\.com\//i, '')
    .replace(/^@+/, '')
    .replace(/[/?#].*$/, '')
    .replace(/[^A-Za-z0-9._]/g, '')
    .slice(0, 30);
}

/** Lee el texto crudo del OCR y devuelve los campos que se pueden deducir. */
export function extraerDatos(textoOcr) {
  const out = { nombre: '', empresa: '', telefono: '', mail: '', instagram: '', web: '' };
  const lineas = String(textoOcr || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 1)
    // El OCR suele leer la @ como Q, © o (: se repara solo cuando lo que sigue parece un dominio.
    .map((l) => (l.includes('@') ? l : l.replace(/([A-Za-z0-9._-]{2,})\s*[Q©(]\s*([A-Za-z0-9-]+\.(?:com|net|org|tech|ar)[\w.]*)/, '$1@$2')));
  const usadas = new Set();

  for (const [i, l] of lineas.entries()) {
    const m = l.match(RE_MAIL);
    if (m && !out.mail) {
      out.mail = m[0].toLowerCase();
      usadas.add(i);
    }
  }
  for (const [i, l] of lineas.entries()) {
    const ig = l.match(/instagram\.com\/([A-Za-z0-9._]+)/i) || l.match(/(?:^|\s)(?:ig|insta(?:gram)?)\s*[:\-]?\s*@?([A-Za-z0-9._]{3,})/i) || l.match(/(?:^|\s)@([A-Za-z0-9._]{3,})/);
    if (ig && !out.instagram && !l.match(RE_MAIL)) {
      out.instagram = limpiarInstagram(ig[1]);
      usadas.add(i);
    }
  }
  for (const [i, l] of lineas.entries()) {
    if (out.web || l.match(RE_MAIL)) continue;
    if (/instagram\.com/i.test(l)) continue;
    const w = l.match(RE_WEB);
    if (w) {
      out.web = w[0].replace(/[.,;]+$/, '');
      usadas.add(i);
    }
  }
  for (const [i, l] of lineas.entries()) {
    if (out.telefono || l.match(RE_MAIL)) continue;
    const sinEtiqueta = l.replace(/^(tel(?:[eé]fono)?|cel(?:ular)?|wh?a?tsapp|wsp|wpp|movil|m[oó]vil)\.?\s*[:\-]?\s*/i, '');
    const t = sinEtiqueta.match(/(\+?\d[\d\s().-]{6,}\d)/);
    if (t) {
      const dig = t[1].replace(/\D/g, '');
      if (dig.length >= 8 && dig.length <= 14) {
        out.telefono = t[1].replace(/\s+/g, ' ').trim();
        usadas.add(i);
      }
    }
  }

  // Nombre y empresa: de las líneas que quedan (sin dígitos ni símbolos de contacto),
  // la primera que parece un nombre de persona (2-4 palabras) y la primera otra línea.
  const libres = lineas.filter((l, i) => !usadas.has(i) && !/\d/.test(l) && /[A-Za-zÁÉÍÓÚÑáéíóúñ]{3}/.test(l) && l.length <= 60);
  const parecePersona = (l) => /^[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+(?:\s+[A-ZÁÉÍÓÚÑ][a-záéíóúñ.]+){1,3}$/.test(l);
  // Palabras típicas de un nombre de negocio: así "Panadería La Esquina" no se toma por una persona.
  const pareceNegocio = (l) => /\b(la|el|los|las|del|de|y|srl|sa|estudio|local|kiosco|panader\w*|librer\w*|taller|centro|casa|grupo|bar|resto\w*|cafe\w*|caf[eé]|ferreter\w*|regaler\w*)\b|&/i.test(l);
  const persona = libres.find((l) => parecePersona(l) && !pareceNegocio(l)) || libres.find(parecePersona);
  if (persona) out.nombre = persona;
  const empresa = libres.find((l) => l !== persona);
  if (empresa) out.empresa = empresa;
  return out;
}

/** Teléfono argentino → dígitos para wa.me (549 + área + número). Devuelve '' si no se puede. */
export function telefonoWhatsapp(tel) {
  let d = String(tel || '').replace(/\D/g, '');
  if (!d) return '';
  d = d.replace(/^00/, '');
  if (d.startsWith('54')) {
    d = d.slice(2);
    d = d.replace(/^9/, '');
  }
  d = d.replace(/^0/, '');
  // Quitar el "15" de celular que va después del código de área (2, 3 o 4 dígitos).
  if (d.length === 12) {
    for (const largo of [2, 3, 4]) {
      if (d.slice(largo, largo + 2) === '15') {
        d = d.slice(0, largo) + d.slice(largo + 2);
        break;
      }
    }
  }
  if (d.length !== 10) return '';
  return `549${d}`;
}

export const PROPOSITOS = {
  llaveros: 'Vender llaveros',
  stands: 'Vender stands',
  minorista: 'Potencial minorista',
  menues: 'Cotización de menúes',
  custom: 'Algo custom',
  otro: 'Otro',
};
export const VIAS = { wpp: 'WhatsApp', ig: 'Instagram', mail: 'Mail', llamar: 'Llamar', visita: 'Visita' };

const saludo = (c) => {
  const n = String(c.nombre || '').trim().split(/\s+/)[0];
  return n ? `Hola ${n}!` : 'Hola!';
};
const lugar = (c) => (c.empresa ? ` en ${c.empresa}` : '');

/**
 * Mensaje de arranque según el propósito. Lo que no se puede saber (cotización,
 * detalle de un pedido custom) queda como [COMPLETAR …] y bloquea el contacto
 * hasta que se reemplace.
 */
export function armarMensaje(c, proposito, via) {
  const hola = saludo(c);
  const firma = 'Mariano de NextTap';
  const cierre = via === 'mail' ? `\n\nSaludos,\n${firma}` : '';
  switch (proposito) {
    case 'stands':
    case 'minorista':
      return `${hola} Soy ${firma}. Te escribo por lo que charlamos${lugar(c)}. Armamos un exhibidor de mostrador con llaveros NFC: el cliente acerca el celular y se abre el link o WhatsApp al instante. Te dejo el detalle para tu local: https://next-tap.tech/minoristas${cierre}`;
    case 'menues':
      return `${hola} Soy ${firma}. Te paso la cotización de los diseños de menú${lugar(c)}: [COMPLETAR cotización]. Cualquier duda, avisame.${cierre}`;
    case 'custom':
      return `${hola} Soy ${firma}. Sobre lo que hablamos${lugar(c)}: [COMPLETAR detalle de lo que se va a hacer]. Avisame si lo vemos.${cierre}`;
    case 'otro':
      return `${hola} Soy ${firma}. Te escribo por lo que hablamos${lugar(c)}: [COMPLETAR].${cierre}`;
    case 'llaveros':
    default:
      return `${hola} Soy ${firma}. Te escribo por lo que charlamos${lugar(c)}. Hacemos llaveros NFC: acercás el celular y se abre tu WhatsApp, Instagram o el link que quieras. Mirá cómo funciona acá: https://next-tap.tech${cierre}`;
  }
}

export const asuntoMail = (c, proposito) =>
  proposito === 'menues' ? 'Cotización de diseños de menú' : proposito === 'stands' ? 'Exhibidor NextTap para tu local' : `NextTap${c.empresa ? ` para ${c.empresa}` : ''}`;

/** Link para abrir el contacto con el mensaje ya escrito. Instagram no admite texto: se copia aparte. */
export function linkContacto(c, via, mensaje, proposito) {
  if (via === 'wpp') {
    const t = telefonoWhatsapp(c.telefono);
    return t ? `https://wa.me/${t}?text=${encodeURIComponent(mensaje)}` : '';
  }
  if (via === 'ig') {
    const u = limpiarInstagram(c.instagram);
    return u ? `https://ig.me/m/${u}` : '';
  }
  if (via === 'mail') {
    return c.mail ? `mailto:${c.mail}?subject=${encodeURIComponent(asuntoMail(c, proposito))}&body=${encodeURIComponent(mensaje)}` : '';
  }
  if (via === 'llamar') {
    const d = String(c.telefono || '').replace(/[^\d+]/g, '');
    return d ? `tel:${d}` : '';
  }
  return '';
}

export const faltaCompletar = (mensaje) => /\[COMPLETAR|XXXXXX/.test(mensaje);
