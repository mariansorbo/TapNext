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


// Calle y número: "Av. Mitre 1234", "Belgrano 55 - Lanús". Con palabra de calle (Av., Calle, Ruta…) alcanza un número
// de 1 a 5 cifras; sin ella, el número tiene que tener 2 a 5 y la línea no puede parecer un teléfono ni un horario.
const RE_CALLE = /\b(?:av(?:enida|da)?|calle|pasaje|pje|diagonal|diag|bv|bulevar|boulevard|ruta|camino|autopista)\b\.?/i;
const RE_HORARIO = /\b(?:hs|hrs|horario|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo|desde|hasta|abierto|todos los d[ií]as)\b|\b\d{1,2}\s*(?:a|-|y)\s*\d{1,2}\b/i;
const RE_LOCALIDAD = /\b(?:caba|capital federal|buenos aires|bs\.? ?as|gba|lan[uú]s|avellaneda|lomas|quilmes|banfield|temperley|adrogu[eé]|mor[oó]n|ramos mej[ií]a|san justo|la plata|c[oó]rdoba|rosario|mendoza|belgrano|palermo|caballito|flores|almagro)\b/i;

/** Devuelve { i, texto } de la línea que parece una dirección, o null. */
function buscarDireccion(lineas, ocupadas) {
  for (const [i, original] of lineas.entries()) {
    if (ocupadas.has(i)) continue;
    // Si la dirección comparte línea con un teléfono ("... Tel: 4222-1111"), se corta ahí.
    const l = original.replace(/\s*[-|·•,]?\s*\b(?:tel(?:[eé]fono)?|cel(?:ular)?|wh?a?tsapp|wsp|wpp)\b.*$/i, '').trim();
    if (!l || /^(?:tel|cel|wh?a?tsapp|wsp|wpp|m[oó]vil)/i.test(l)) continue;
    if (RE_HORARIO.test(l)) continue;
    const m = l.match(/^((?:av(?:enida|da)?\.?\s+|calle\s+|pasaje\s+|pje\.?\s+|diagonal\s+|bv\.?\s+|ruta\s+|camino\s+)?[A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÑáéíóúñ.'° ]{1,40}?)\s+(?:n[°ºo.]*\s*)?(\d{1,5})\b/);
    if (!m) continue;
    const conCalle = RE_CALLE.test(m[1]);
    const digitos = l.replace(/\D/g, '').length;
    if (!conCalle && (m[2].length < 2 || digitos > 7)) continue; // sin palabra de calle, 8+ cifras es un teléfono
    let texto = l.replace(/[\s,;.\-–|]+$/, '');
    // La localidad suele venir en la línea de abajo ("CABA", "Lanús, Buenos Aires").
    const sig = lineas[i + 1];
    if (sig && !ocupadas.has(i + 1) && sig.length <= 50 && RE_LOCALIDAD.test(sig) && !/@/.test(sig) && sig.replace(/\D/g, '').length <= 5) {
      texto += `, ${sig.replace(/[\s,;.\-–|]+$/, '')}`;
      return { i, texto, extra: i + 1 };
    }
    return { i, texto };
  }
  return null;
}

// Palabras de cargo (la línea de arriba o de abajo de un nombre suele ser el cargo).
const RE_CARGO = /\b(?:gerente|director\w*|due[ñn]\w*|propietari\w*|ventas|comercial|encargad\w*|socio|ceo|fundador\w*|titular|responsable|administraci[oó]n|arquitect\w*|contador\w*|abogad\w*|dise[ñn]ad\w*|manager|owner|presidente|coordinador\w*|jefe|atenci[oó]n|representante|vendedor\w*|asesor\w*|consultor\w*)\b/i;
const RE_NEGOCIO = /\b(?:la|el|los|las|del|de|y|srl|s\.?a\.?|estudio|local|kiosco|panader\w*|librer\w*|taller|centro|casa|grupo|bar|resto\w*|cafe\w*|caf[eé]|ferreter\w*|regaler\w*|imprenta|gr[aá]fica|barber\w*|peluquer\w*|sal[oó]n|tienda|shop|store|muebler\w*|concesionaria|inmobiliaria|distribuidora|servicios|soluciones|marketing|dise[ñn]o|studio|cocina\w*|pizzer\w*|helader\w*)\b|&/i;
const RE_TITULO = /^(?:lic|dr|dra|ing|arq|cdor|cr|sr|sra|mg|abog)\.?\s+/i;

/**
 * Todos los teléfonos de las líneas, ordenados: primero el que parece de WhatsApp
 * (celular: 11 al inicio, 15, +54 9 o rotulado WhatsApp/cel), después los fijos.
 */
export function buscarTelefonos(lineas) {
  const vistos = new Map();
  for (const [i, l] of lineas.entries()) {
    if (RE_MAIL.test(l) || /\b(?:cuit|cuil|c\.?p\.?|ing\.? brutos)\b/i.test(l)) continue;
    const esFax = /\bfax\b/i.test(l);
    for (const m of l.matchAll(/\+?\d[\d\s().-]{5,}\d/g)) {
      // Dos números pegados sin separador claro ("4444-5555  11 5555-1234"): se parten por doble espacio o barra.
      const trozos = m[0].replace(/\D/g, '').length > 13 ? m[0].split(/\s{2,}|\s[-–/·•]\s|\//) : [m[0]];
      for (const t of trozos) {
        const crudo = t.trim();
        const dig = crudo.replace(/\D/g, '');
        if (dig.length < 8 || dig.length > 13) continue;
        const antes = l.slice(Math.max(0, m.index - 14), m.index);
        const base = dig.replace(/^54/, '').replace(/^9/, '');
        let p = 0;
        if (/wh?a?t?s?a?p?p?|wsp|wpp|cel(?:ular)?|m[oó]vil/i.test(antes) || /^\s*(?:wh?a?tsapp|wsp|wpp|cel)/i.test(l)) p += 6;
        if (/^\+?\s*54\s*9/.test(crudo) || /^549/.test(dig)) p += 4;
        if (/^0?11/.test(base) || /^11/.test(dig)) p += 3;
        if (/^0?\d{2,4}15\d{6,8}$/.test(base) || /^15\d{8}$/.test(base)) p += 4;
        if (/\b(?:tel(?:[eé]fono)?|fijo|l[ií]nea|oficina|central)\b/i.test(antes)) p -= 1;
        if (esFax) p -= 6;
        if (dig.length === 8) p -= 1; // sin código de área: casi seguro un fijo
        const clave = dig.slice(-8);
        const previo = vistos.get(clave);
        if (!previo || previo.p < p) vistos.set(clave, { texto: crudo.replace(/\s+/g, ' '), p, i, orden: previo ? previo.orden : vistos.size });
      }
    }
  }
  return [...vistos.values()].sort((a, b) => b.p - a.p || a.orden - b.orden);
}

/**
 * Lee el texto crudo del OCR y devuelve los campos que se pueden deducir.
 * `opciones.lineas` = [{ text, confidence }] del OCR: las líneas leídas con poca
 * confianza (basura de logos o fondos) no se toman por nombre ni empresa.
 */
export function extraerDatos(textoOcr, opciones = {}) {
  const norm = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  const confianza = new Map((opciones.lineas || []).map((l) => [norm(l.text), l.confidence]));
  const out = { nombre: '', empresa: '', telefono: '', mail: '', instagram: '', web: '', direccion: '' };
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
  // Dirección: se busca antes que el teléfono, porque a veces comparten línea ("Belgrano 55 - Lanús Tel: 4222-1111").
  // Sus líneas no se toman por nombre ni empresa.
  const dir = buscarDireccion(lineas, usadas);
  if (dir) {
    out.direccion = dir.texto;
    usadas.add(dir.i);
    if (dir.extra !== undefined) usadas.add(dir.extra);
  }

  // Teléfonos: el de WhatsApp (celular) va primero; si hay otro, queda anotado al lado.
  const telefonos = buscarTelefonos(lineas);
  out.telefono = telefonos.slice(0, 3).map((t) => t.texto).join(' / ');
  for (const t of telefonos) if (!dir || t.i !== dir.i) usadas.add(t.i);

  // Nombre y empresa: de las líneas que quedan (sin dígitos ni símbolos de contacto),
  // la primera que parece un nombre de persona (2-4 palabras) y la primera otra línea.
  const libres = lineas
    .map((l, i) => ({ l, i }))
    .filter(({ l, i }) => !usadas.has(i) && !/\d/.test(l) && /[A-Za-zÁÉÍÓÚÑáéíóúñ]{3}/.test(l) && l.length <= 60 && (confianza.get(l) ?? 100) >= 60);
  // Persona: 2 a 4 palabras en Título o MAYÚSCULAS (sin "Lic./Dr."), que no parezca negocio ni cargo.
  const palabraNombre = /^(?:[A-ZÁÉÍÓÚÑÜ][a-záéíóúñü'.-]*|[A-ZÁÉÍÓÚÑÜ.'-]+)$/;
  const sinTitulo = (l) => l.replace(RE_TITULO, '');
  const parecePersona = (l) => {
    const palabras = sinTitulo(l).split(' ');
    return palabras.length >= 2 && palabras.length <= 4 && palabras.every((w) => w.length >= 2 && palabraNombre.test(w)) && !RE_CARGO.test(l);
  };
  const puntaje = ({ l, i }) => {
    let p = 1;
    if (RE_NEGOCIO.test(sinTitulo(l))) p -= 3; // "Panadería La Esquina" no es una persona
    if ([lineas[i - 1], lineas[i + 1]].some((v) => v && RE_CARGO.test(v))) p += 3; // el nombre va pegado al cargo
    if (RE_TITULO.test(l)) p += 2;
    const n = sinTitulo(l).split(' ').length;
    if (n === 2 || n === 3) p += 1;
    return p;
  };
  const personas = libres.filter(({ l }) => parecePersona(l)).sort((a, b) => puntaje(b) - puntaje(a) || a.i - b.i);
  const persona = personas[0] && puntaje(personas[0]) > 0 ? personas[0] : null;
  if (persona) out.nombre = sinTitulo(persona.l);
  // Empresa: preferentemente la línea con aspecto de negocio; si no, la primera que no sea persona ni cargo.
  const resto = libres.filter((x) => x !== persona && !RE_CARGO.test(x.l));
  const empresa = resto.find(({ l }) => RE_NEGOCIO.test(l) && !parecePersona(l)) || resto.find(({ l }) => !parecePersona(l)) || resto[0];
  if (empresa) out.empresa = empresa.l;
  return out;
}

/** Teléfono argentino → dígitos para wa.me (549 + área + número). Devuelve '' si no se puede. */
export function telefonoWhatsapp(tel) {
  // El campo puede traer varios ("11 5555-1234 / 4444-5555"): se usa el primero que arme un WhatsApp válido.
  const partes = String(tel || '').split(/\s*[\/;|]\s*/).filter(Boolean);
  if (partes.length > 1) {
    for (const p of partes) {
      const r = telefonoWhatsapp(p);
      if (r) return r;
    }
    return '';
  }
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
  if (d.length === 10 && d.startsWith('15')) d = `11${d.slice(2)}`; // "15 5555 1234" sin área: Buenos Aires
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
