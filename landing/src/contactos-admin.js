// Solapa "Contactos" del admin: sacar la foto de una tarjeta o volante en el
// momento, anotar qué pasó y con qué propósito contactarlo, y después escribirle
// por WhatsApp / Instagram / mail dejando registrada la vía. Pensada primero para
// celular. Backend: server/contactos.js. Nada se manda solo: cada botón abre la
// app con el mensaje escrito y vos apretás enviar.
//
// La lectura de la tarjeta usa Tesseract.js en el navegador (gratis, sin clave):
// se baja de un CDN recién cuando se saca la primera foto. Lo que lee es una
// sugerencia: los campos se pueden corregir antes y después de guardar.

import './contactos-admin.css';
import { extraerDatos, listaPropositos, armarMensaje, armarSegundoMensaje, telefonoWhatsapp, linkContacto, faltaCompletar, limpiarInstagram, PROPOSITOS, VIAS } from './contactos-parse.js';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmtFecha = (v) => new Date(v).toLocaleDateString('es-AR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

const ESTADOS = { nuevo: 'Nuevo', contactado: 'Contactado', respondio: 'Respondió', cerrado: 'Cerrado', descartado: 'Descartado' };
const CAMPOS_TARJETA = [
  ['nombre', 'Nombre', 'text'],
  ['empresa', 'Empresa / local', 'text'],
  ['rubro', 'Rubro', 'text'],
  ['telefono', 'Celular (WhatsApp)', 'tel'],
  ['telefonoFijo', 'Teléfono fijo', 'tel'],
  ['telefonoOtro', 'Otros teléfonos', 'text'],
  ['mail', 'Mail', 'email'],
  ['instagram', 'Instagram', 'text'],
  ['web', 'Web', 'text'],
  ['direccion', 'Dirección', 'text'],
];
const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';

// Chips de elección múltiple: `activos` es la lista de claves marcadas.
const chipsMulti = (opciones, activos, attr) =>
  Object.entries(opciones)
    .map(([k, label]) => `<button type="button" class="ct-chip${activos.includes(k) ? ' is-on' : ''}" data-${attr}="${k}" aria-pressed="${activos.includes(k)}">${esc(label)}</button>`)
    .join('');

const etiquetasProp = (v) => listaPropositos(v).map((p) => PROPOSITOS[p]).join(' + ');

const chips = (opciones, activo, attr) =>
  Object.entries(opciones)
    .map(([k, label]) => `<button type="button" class="ct-chip${k === activo ? ' is-on' : ''}" data-${attr}="${k}">${esc(label)}</button>`)
    .join('');

// Achica la foto (la cámara del celular saca 4000 px): ~1500 px de lado largo y JPEG 80 %.
async function achicar(archivo, maximo = 1500) {
  const bmp = await createImageBitmap(archivo);
  const escala = Math.min(1, maximo / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * escala);
  canvas.height = Math.round(bmp.height * escala);
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  return new Promise((ok, mal) => canvas.toBlob((b) => (b ? ok(b) : mal(new Error('No se pudo procesar la foto.'))), 'image/jpeg', 0.8));
}

// Prepara la foto para el OCR: la agranda (lado largo ~2200 px), la pasa a gris y le estira el
// contraste. Los celulares sacan tarjetas con sombras y poca luz; esto mejora la lectura.
async function prepararParaOcr(blob) {
  const bmp = await createImageBitmap(blob);
  const escala = 2200 / Math.max(bmp.width, bmp.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * escala);
  canvas.height = Math.round(bmp.height * escala);
  const g = canvas.getContext('2d', { willReadFrequently: true });
  g.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const img = g.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  const hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) {
    const y = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0;
    d[i] = d[i + 1] = d[i + 2] = y;
    hist[y]++;
  }
  // Recorta el 1 % más oscuro y el 1 % más claro y estira el resto a 0–255.
  const total = canvas.width * canvas.height;
  let acc = 0;
  let lo = 0;
  let hi = 255;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= total * 0.01) { lo = v; break; }
  }
  acc = 0;
  for (let v = 255; v >= 0; v--) {
    acc += hist[v];
    if (acc >= total * 0.01) { hi = v; break; }
  }
  const rango = Math.max(1, hi - lo);
  for (let i = 0; i < d.length; i += 4) {
    d[i] = d[i + 1] = d[i + 2] = Math.max(0, Math.min(255, Math.round(((d[i] - lo) * 255) / rango)));
  }
  g.putImageData(img, 0, 0);
  return canvas;
}

let tesseractPromesa = null;
function cargarTesseract() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  tesseractPromesa ||= new Promise((ok, mal) => {
    const s = document.createElement('script');
    s.src = TESSERACT_URL;
    s.onload = () => ok(window.Tesseract);
    s.onerror = () => {
      tesseractPromesa = null;
      mal(new Error('No se pudo cargar el lector de tarjetas (¿sin internet?).'));
    };
    document.head.appendChild(s);
  });
  return tesseractPromesa;
}

export function initContactosAdmin({ api, apiBlob, alPrepararAcuerdo }) {
  const raiz = document.getElementById('contactos-tab');
  let contactos = [];
  let filtro = 'activos';
  let abierto = null;
  let cargado = false;
  let materiales = { materiales: [], instagram: '' }; // links para mandar según el propósito + Instagram de NextTap
  const mensajes2Editados = new Map(); // 2º mensaje (contenido) que tocaste a mano
  const mensajesEditados = new Map(); // id → texto que el admin tocó a mano
  const form = { fotos: [null, null], propositos: ['llaveros'], via: null, ocr: ['', ''], lineasOcr: [[], []], leyendo: 0 };

  const toast = (txt, error = false) => {
    const el = raiz.querySelector('#ct-estado');
    el.textContent = txt;
    el.className = `ct-estado${error ? ' is-error' : ''}`;
  };

  function pintarBase() {
    raiz.innerHTML = `
      <section class="ct-bloque">
        <h3 class="ct-titulo">Nueva tarjeta</h3>
        <div class="ct-fotos">
          <label class="ct-foto" id="ct-foto-1"><input type="file" accept="image/*" capture="environment" data-foto="0" hidden><span>📷 Sacar foto</span></label>
          <label class="ct-foto ct-foto-chica" id="ct-foto-2"><input type="file" accept="image/*" capture="environment" data-foto="1" hidden><span>+ Dorso</span></label>
        </div>
        <label class="ct-campo"><span>¿Qué pasó? ¿Cómo me comunico?</span>
          <textarea id="ct-detalle" rows="3" placeholder="Ej: hablé con la dueña, le interesó, escribirle a la tarde por WhatsApp" maxlength="2000"></textarea></label>
        <div class="ct-grupo"><span class="ct-rotulo">Para qué lo contacto <small>(podés marcar varios)</small></span><div class="ct-chips" id="ct-propositos">${chipsMulti(PROPOSITOS, form.propositos, 'prop')}</div></div>
        <label class="ct-campo" id="ct-prop-det" hidden><span>Detalle</span><input id="ct-prop-det-in" maxlength="300" placeholder="Qué hay que hacer / mandar"></label>
        <div class="ct-grupo"><span class="ct-rotulo">Por dónde</span><div class="ct-chips" id="ct-vias">${chips({ wpp: VIAS.wpp, ig: VIAS.ig, mail: VIAS.mail, llamar: VIAS.llamar, visita: VIAS.visita }, form.via, 'via')}</div></div>
        <details class="ct-datos" id="ct-datos"><summary>Datos de la tarjeta <small id="ct-ocr-estado"></small></summary>
          <div class="ct-grid">${CAMPOS_TARJETA.map(([k, l, t]) => `<label class="ct-campo"><span>${l}</span><input data-nuevo="${k}" type="${t}" autocomplete="off"></label>`).join('')}</div>
        </details>
        <button type="button" class="ct-guardar" id="ct-guardar">Guardar</button>
        <p class="ct-estado" id="ct-estado" role="status"></p>
      </section>
      <section class="ct-bloque">
        <details class="ct-datos" id="ct-materiales"><summary>📎 Materiales para mandar <small id="ct-mat-estado"></small></summary>
          <div class="ct-agente-cuerpo">
            <p class="ct-ayuda">Videos e imágenes por propósito: se mandan como SEGUNDO mensaje, después del primero. Los archivos de la biblioteca privada (los que dicen privado:…) están en el servidor, no tienen link público y se adjuntan solo desde la app del celular. Cualquier otro link (Drive, YouTube…) viaja dentro del texto.</p>
            <div id="ct-mat-lista"></div>
            <div class="ct-mat-subir"><span class="ct-rotulo">Subir archivos (videos, imágenes) — quedan privados en tu servidor</span>
              <select id="ct-mat-subir-prop">${Object.entries(PROPOSITOS).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select>
              <input type="file" id="ct-mat-archivos" accept="video/mp4,video/quicktime,image/png,image/jpeg,image/webp,application/pdf" multiple>
              <button type="button" class="ct-btn" id="ct-mat-subir">Subir y asignar a ese propósito</button>
              <small id="ct-mat-subir-estado"></small></div>
            <label class="ct-campo"><span>Instagram de NextTap (va en el segundo mensaje)</span><input id="ct-mat-ig" type="url" placeholder="https://instagram.com/…" autocomplete="off"></label>
            <button type="button" class="ct-btn" id="ct-mat-guardar">Guardar materiales</button>
          </div>
        </details>
        <details class="ct-datos" id="ct-agente"><summary>🧠 Instrucciones de la IA <small id="ct-agente-estado"></small></summary>
          <div class="ct-agente-cuerpo">
            <p class="ct-ayuda">Lo que la IA sabe de tu negocio y cómo querés que escriba. Se usa en todos los mensajes. Editalo cuando cambie algo (precios, ofertas, tono).</p>
            <textarea id="ct-agente-texto" rows="8"></textarea>
            <button type="button" class="ct-btn" id="ct-agente-guardar">Guardar instrucciones</button>
          </div>
        </details>
        <div class="ct-lista-cab"><h3 class="ct-titulo">Contactos</h3><button type="button" class="ct-btn" id="ct-exportar">Exportar a Excel</button></div>
        <div class="ct-chips" id="ct-filtros"></div>
        <div id="ct-lista"></div>
      </section>`;
  }

  // ---- alta ----
  async function procesarFoto(indice, archivo) {
    try {
      const blob = await achicar(archivo);
      form.fotos[indice] = blob;
      const lab = raiz.querySelector(`#ct-foto-${indice + 1}`);
      lab.classList.add('tiene');
      lab.style.backgroundImage = `url(${URL.createObjectURL(blob)})`;
      lab.querySelector('span').textContent = indice ? 'Dorso ✓' : '';
      leerTarjeta(indice, blob);
    } catch (err) {
      toast(err.message, true);
    }
  }

  // Vuelca los datos leídos en el formulario sin pisar lo que ya escribiste. En el dorso solo se completan los vacíos.
  function volcarDatos(d, soloVacios = false) {
    for (const [k, v] of Object.entries(d)) {
      const inp = raiz.querySelector(`[data-nuevo="${k}"]`);
      if (!inp || !v || inp.dataset.tocado) continue;
      if (soloVacios && inp.value) continue;
      inp.value = v;
    }
  }

  // Primero la IA de visión del servidor (entiende qué es nombre, empresa y WhatsApp); si no está
  // configurada o falla, se usa el lector del navegador (Tesseract).
  async function leerTarjeta(indice, blob) {
    const est = raiz.querySelector('#ct-ocr-estado');
    form.leyendo++;
    est.textContent = '· leyendo…';
    try {
      try {
        const { datos } = await api('/contactos/leer-tarjeta', { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: blob });
        volcarDatos(datos, indice > 0);
        est.textContent = '· leída con IA, revisalo';
        return;
      } catch (err) {
        if (err.message !== 'IA_NO_CONFIGURADA') console.warn('[contactos] IA', err.message);
        est.textContent = '· leyendo con el lector del navegador…';
      }
      const T = await cargarTesseract();
      const imagen = await prepararParaOcr(blob);
      // Modo "texto disperso" (11): las tarjetas tienen bloques sueltos, no párrafos.
      const worker = await T.createWorker('spa');
      try {
        await worker.setParameters({ tessedit_pageseg_mode: '11', preserve_interword_spaces: '1' });
        const { data } = await worker.recognize(imagen);
        form.ocr[indice] = data.text || '';
        form.lineasOcr[indice] = (data.lines || []).map((l) => ({ text: l.text, confidence: l.confidence }));
      } finally {
        await worker.terminate();
      }
      volcarDatos(extraerDatos(form.ocr.join('\n'), { lineas: form.lineasOcr.flat() }));
      est.textContent = '· completado, revisalo';
    } catch (err) {
      est.textContent = '· no se pudo leer, cargalo a mano';
      console.warn('[contactos] OCR', err);
    } finally {
      form.leyendo--;
    }
  }

  async function guardar() {
    const btn = raiz.querySelector('#ct-guardar');
    const detalle = raiz.querySelector('#ct-detalle').value;
    const datos = Object.fromEntries([...raiz.querySelectorAll('[data-nuevo]')].map((i) => [i.dataset.nuevo, i.value]));
    if (!form.fotos[0] && !form.fotos[1] && !detalle.trim() && !Object.values(datos).some((v) => v.trim())) {
      return toast('Sacá la foto o anotá algo antes de guardar.', true);
    }
    btn.disabled = true;
    toast('Guardando…');
    try {
      const { id } = await api('/contactos', {
        method: 'POST',
        body: JSON.stringify({
          ...datos,
          instagram: limpiarInstagram(datos.instagram),
          detalle,
          proposito: form.propositos.join(','),
          propositoDetalle: raiz.querySelector('#ct-prop-det-in').value,
          via: form.via,
          ocr: form.ocr.join('\n---\n').trim(),
        }),
      });
      for (const [i, blob] of form.fotos.entries()) {
        if (blob) await api(`/contactos/${id}/foto/${i + 1}`, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: blob });
      }
      // Limpiar para la próxima tarjeta (el propósito queda: suelen venir en tanda).
      Object.assign(form, { fotos: [null, null], via: null, ocr: ['', ''], lineasOcr: [[], []] });
      pintarBase();
      pintarFiltros();
      await listar();
      toast('Guardado ✓');
    } catch (err) {
      btn.disabled = false;
      toast(err.message, true);
    }
  }

  // ---- lista ----
  const FILTROS = [
    ['activos', 'Activos', (c) => !['cerrado', 'descartado'].includes(c.estado)],
    ['nuevo', 'Nuevos', (c) => c.estado === 'nuevo'],
    ['contactado', 'Contactados', (c) => c.estado === 'contactado'],
    ['respondio', 'Respondieron', (c) => c.estado === 'respondio'],
    ['cerrado', 'Cerrados', (c) => c.estado === 'cerrado' || c.estado === 'descartado'],
    ['minoristas', 'Minoristas', (c) => listaPropositos(c.proposito).includes('minorista')],
    ['todos', 'Todos', () => true],
  ];

  function pintarFiltros() {
    raiz.querySelector('#ct-filtros').innerHTML = FILTROS.map(
      ([k, l, fn]) => `<button type="button" class="ct-chip${k === filtro ? ' is-on' : ''}" data-filtro="${k}">${l} <small>${contactos.filter(fn).length}</small></button>`
    ).join('');
  }

  async function listar() {
    try {
      contactos = (await api('/contactos')).contactos;
      cargado = true;
      pintarFiltros();
      pintarLista();
    } catch (err) {
      raiz.querySelector('#ct-lista').innerHTML = `<p class="ct-estado is-error">${esc(err.message)}</p>`;
    }
  }

  // La vía con la que se redacta y se abre el mensaje: la que elegiste o, si no elegiste ninguna (o es "Visita"),
  // la que mejor encaja con los datos del contacto: WhatsApp si hay celular, si no Instagram, si no mail.
  function viaDe(c) {
    if (c.via && c.via !== 'visita') return c.via;
    if (telefonoWhatsapp(c.telefono) || telefonoWhatsapp(c.telefonoOtro)) return 'wpp';
    return c.instagram ? 'ig' : c.mail ? 'mail' : 'wpp';
  }

  function mensajeDe(c) {
    return mensajesEditados.get(c.id) ?? armarMensaje(c, c.proposito, viaDe(c));
  }

  // La charla se lee en el celular, de las notificaciones de WhatsApp Business: NO se guarda en el servidor.
  const CHATS = () => typeof window.NexttapChats?.leer === 'function';
  const charlas = new Map(); // id del contacto → mensajes leídos al abrir la ficha (solo en memoria)

  async function cargarCharla(c, card) {
    const caja = card.querySelector('[data-charla]');
    if (!caja || !CHATS()) return;
    try {
      const estado = JSON.parse(window.NexttapChats.estado());
      if (!estado.activo) {
        caja.innerHTML = '<span class="ct-rotulo">💬 Charla reciente de WhatsApp</span><p class="ct-ayuda">Para leer las respuestas de este contacto, dale permiso a la app para ver las notificaciones de WhatsApp Business (una sola vez).</p><button type="button" class="ct-btn" data-act="activar-charla">Activar lectura de WhatsApp</button>';
        return;
      }
      const claves = { telefonos: [c.telefono, c.telefonoFijo, c.telefonoOtro].filter(Boolean), nombres: [c.nombre, c.empresa].filter(Boolean) };
      const msgs = JSON.parse(window.NexttapChats.leer(JSON.stringify(claves)));
      charlas.set(c.id, msgs);
      caja.innerHTML = `<span class="ct-rotulo">💬 Charla reciente de WhatsApp <small>(solo en este celular, se borra sola)</small></span>${
        msgs.length
          ? msgs.map((m) => `<div class="ct-msg ct-msg-recibido"><span>${esc(m.texto)}</span><small>Te escribió · ${fmtFecha(m.t)}</small></div>`).join('')
          : '<p class="ct-ayuda">No hay mensajes recientes de esta persona en este celular.</p>'
      }`;
    } catch (err) {
      caja.querySelector('p').textContent = `No se pudo leer la charla (${err.message}).`;
    }
  }

  const NATIVO = () => typeof window.NexttapShare?.enviar === 'function'; // solo dentro de la app del celular

  function segundoDe(c) {
    const s = armarSegundoMensaje(c, c.proposito, materiales);
    return { ...s, texto: mensajes2Editados.get(c.id) ?? s.texto };
  }

  // Paso 2: el contenido (videos / imágenes / links / Instagram) que se manda después del primer mensaje.
  function bloqueContenido(c, via) {
    const s = segundoDe(c);
    if (!s.archivos.length && !s.enlaces.length && !s.texto) {
      return '<div class="ct-paso2"><span class="ct-rotulo">2º mensaje · contenido</span><p class="ct-ayuda">No hay material cargado para este propósito. Agregalo en 📎 Materiales para mandar.</p></div>';
    }
    const iconos = { video: '🎬', imagen: '🖼️', documento: '📄' };
    const adjuntable = via === 'wpp' && NATIVO();
    const ayuda = adjuntable
      ? 'Se abre WhatsApp con los archivos ya adjuntos; vos elegís mandarlos.'
      : via === 'wpp'
        ? 'Los archivos son privados: se adjuntan solo desde la app del celular. Desde el navegador va únicamente el texto.'
        : 'Los archivos son privados y solo se adjuntan desde WhatsApp en la app del celular; por esta vía va únicamente el texto.';
    return `<div class="ct-paso2">
      <span class="ct-rotulo">2º mensaje · contenido</span>
      ${s.archivos.map((a) => `<label class="ct-arch"><input type="checkbox" data-arch="${esc(a.url)}" checked><span>${iconos[a.tipo] || '📎'} ${esc(a.titulo)}</span></label>`).join('')}
      <textarea data-msg2 rows="4" placeholder="Texto que acompaña (opcional)">${esc(s.texto)}</textarea>
      <p class="ct-ayuda">${ayuda}</p>
      <button type="button" class="ct-guardar" data-act="contenido">${adjuntable && s.archivos.length ? `Enviar ${s.archivos.length} archivo${s.archivos.length > 1 ? 's' : ''} por WhatsApp` : `Abrir ${esc(VIAS[via])} con el contenido`}</button>
    </div>`;
  }

  function detalleHtml(c) {
    const via = viaDe(c);
    const link = linkContacto(c, via, mensajeDe(c), c.proposito);
    const faltaDato = !link;
    return `
      <div class="ct-det">
        <div class="ct-det-fotos">${c.tiene_foto ? '<img data-foto-id="1" alt="Frente">' : ''}${c.tiene_foto2 ? '<img data-foto-id="2" alt="Dorso">' : ''}</div>
        ${c.detalle ? `<p class="ct-nota">${esc(c.detalle)}</p>` : ''}
        <div class="ct-grid">${CAMPOS_TARJETA.map(([k, l, t]) => `<label class="ct-campo"><span>${l}</span><input data-edit="${k}" type="${t}" value="${esc(c[k])}"></label>`).join('')}</div>
        ${listaPropositos(c.proposito).includes('minorista') ? '<button type="button" class="ct-guardar" data-act="acuerdo">📄 Preparar acuerdo de consignación</button><p class="ct-ayuda">Abre Acuerdos con el comercio y el contacto ya cargados; el link lo generás y mandás vos.</p>' : ''}
        <div class="ct-grupo"><span class="ct-rotulo">Para qué</span><div class="ct-chips">${chipsMulti(PROPOSITOS, listaPropositos(c.proposito), 'cprop')}</div></div>
        ${listaPropositos(c.proposito).some((p) => p === 'custom' || p === 'otro') ? `<label class="ct-campo"><span>Detalle</span><input data-edit="propositoDetalle" value="${esc(c.proposito_detalle)}"></label>` : ''}
        <div class="ct-grupo"><span class="ct-rotulo">Por dónde</span><div class="ct-chips">${chips(VIAS, c.via, 'cvia')}</div></div>
        <label class="ct-campo"><span>Qué quiero decirle / responderle <small>(la IA lo usa para redactar)</small></span><textarea data-edit="intencion" rows="2" placeholder="Ej: confirmarle la visita del martes y mandarle el detalle del kit">${esc(c.intencion)}</textarea></label>
        <div class="ct-charla" data-charla><span class="ct-rotulo">💬 Charla reciente de WhatsApp</span><p class="ct-ayuda">${CHATS() ? 'Cargando…' : 'La charla se lee desde la app del celular (de las notificaciones de WhatsApp Business). Desde el navegador no está disponible.'}</p></div>
        ${(!c.via || c.via === 'visita') ? `<p class="ct-ayuda">Vía sugerida: <b>${esc(VIAS[via])}</b> (según los datos del contacto). Elegí otra arriba si preferís.</p>` : ''}
        ${`<div class="ct-ia-fila"><button type="button" class="ct-btn ct-btn-ia" data-act="generar">✨ Generar mensaje con IA</button><small data-ia-estado></small></div>
          <label class="ct-campo"><span>Mensaje</span><textarea data-msg rows="5">${esc(mensajeDe(c))}</textarea></label>
          ${via === 'ig' ? '<p class="ct-ayuda">Instagram no deja precargar el texto: se copia solo y lo pegás en el chat.</p>' : ''}
          ${via === 'mail' ? '<p class="ct-ayuda">Se abre el mail ya escrito, sin enviar. Mandalo solo a mails verificados.</p>' : ''}
          ${faltaDato ? `<p class="ct-ayuda is-error">Falta ${via === 'wpp' || via === 'llamar' ? 'un teléfono válido' : via === 'ig' ? 'el Instagram' : 'el mail'} para esta vía.</p>` : ''}
          <button type="button" class="ct-guardar" data-act="contactar" ${faltaDato ? 'disabled' : ''}>${via === 'llamar' ? 'Llamar' : `Abrir ${esc(VIAS[via])} con el mensaje`}</button>`}
        ${via !== 'llamar' ? bloqueContenido(c, via) : ''}
        <div class="ct-grupo"><span class="ct-rotulo">Estado</span><div class="ct-chips">${chips(ESTADOS, c.estado, 'cestado')}</div></div>
        ${c.envios.length ? `<div class="ct-hist"><span class="ct-rotulo">Contactos hechos</span>${c.envios
          .map((e) => `<div class="ct-hist-fila"><span>${fmtFecha(e.creado_en)} · ${esc(VIAS[e.via] || e.via)}${e.proposito ? ` · ${esc(etiquetasProp(e.proposito))}` : ''}</span><button type="button" class="ct-x" data-act="borrar-envio" data-envio="${e.id}" aria-label="Deshacer">✕</button></div>`)
          .join('')}</div>` : ''}
        <button type="button" class="ct-borrar" data-act="borrar">Eliminar contacto</button>
      </div>`;
  }

  function pintarLista() {
    const fn = FILTROS.find(([k]) => k === filtro)[2];
    const lista = contactos.filter(fn);
    const cont = raiz.querySelector('#ct-lista');
    if (!lista.length) {
      cont.innerHTML = '<p class="ct-ayuda">No hay contactos en este filtro.</p>';
      return;
    }
    cont.innerHTML = lista
      .map(
        (c) => `
      <article class="ct-card" data-id="${c.id}">
        <button type="button" class="ct-card-cab" data-act="abrir" aria-expanded="${abierto === c.id}">
          <span class="ct-card-tit">${esc(c.empresa || c.nombre || 'Sin nombre')}${c.empresa && c.nombre ? ` <small>${esc(c.nombre)}</small>` : ''}</span>
          <span class="ct-card-meta">${listaPropositos(c.proposito).map((p) => `<span class="ct-badge">${esc(PROPOSITOS[p])}</span>`).join('')}${c.via ? `<span class="ct-badge">${esc(VIAS[c.via])}</span>` : ''}<span class="ct-badge ct-est-${c.estado}">${esc(ESTADOS[c.estado])}</span><span class="ct-badge ct-dias ${ultimoContacto(c).clase}">⏱ ${ultimoContacto(c).texto}</span>${c.tiene_foto ? '📷' : ''} <small>${fmtFecha(c.creado_en)}</small></span>
        </button>
        ${abierto === c.id ? detalleHtml(c) : ''}
      </article>`
      )
      .join('');
    cargarFotos();
    const abierta = raiz.querySelector('.ct-card .ct-det');
    if (abierta) cargarCharla(buscar(abierta.closest('.ct-card').dataset.id), abierta.closest('.ct-card'));
  }

  async function cargarFotos() {
    for (const img of raiz.querySelectorAll('img[data-foto-id]')) {
      const id = img.closest('.ct-card').dataset.id;
      apiBlob(`/contactos/${id}/foto/${img.dataset.fotoId}`)
        .then((b) => (img.src = URL.createObjectURL(b)))
        .catch(() => img.remove());
    }
  }

  function pintarMateriales() {
    const fila = (m = {}) => `<div class="ct-mat-fila">
      <select data-mat="proposito">${Object.entries(PROPOSITOS).map(([k, l]) => `<option value="${k}"${m.proposito === k ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>
      <input data-mat="titulo" placeholder="Nombre (ej. Video de los llaveros)" maxlength="80" value="${esc(m.titulo)}">
      <input data-mat="url" placeholder="https://… o privado:archivo.mp4" value="${esc(m.url)}">
      <button type="button" class="ct-x" data-act="mat-quitar" aria-label="Quitar">✕</button></div>`;
    raiz.querySelector('#ct-mat-lista').innerHTML = materiales.materiales.map(fila).join('') + '<button type="button" class="ct-btn" data-act="mat-agregar">+ Agregar material</button>';
    raiz.querySelector('#ct-mat-lista').dataset.plantilla = fila();
    raiz.querySelector('#ct-mat-ig').value = materiales.instagram || '';
  }

  // Sube los archivos elegidos a la biblioteca privada y los agrega a la lista del propósito elegido.
  async function subirMateriales() {
    const archivos = [...raiz.querySelector('#ct-mat-archivos').files];
    const estado = raiz.querySelector('#ct-mat-subir-estado');
    if (!archivos.length) return (estado.textContent = 'Elegí al menos un archivo.');
    const proposito = raiz.querySelector('#ct-mat-subir-prop').value;
    const filas = leerFilasMateriales();
    try {
      for (const [i, f] of archivos.entries()) {
        estado.textContent = `Subiendo ${i + 1} de ${archivos.length}…`;
        const { nombre } = await api(`/contactos/material/${encodeURIComponent(f.name)}`, { method: 'PUT', headers: { 'Content-Type': f.type || 'application/octet-stream' }, body: f });
        filas.push({ proposito, titulo: f.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').slice(0, 80), url: `privado:${nombre}` });
      }
      await api('/contactos/materiales', { method: 'PUT', body: JSON.stringify({ materiales: filas, instagram: raiz.querySelector('#ct-mat-ig').value }) });
      raiz.querySelector('#ct-mat-archivos').value = '';
      estado.textContent = 'Listo ✓';
      await cargarMateriales();
    } catch (err) {
      estado.textContent = err.message;
    }
  }

  function leerFilasMateriales() {
    return [...raiz.querySelectorAll('.ct-mat-fila')].map((f) => ({
      proposito: f.querySelector('[data-mat="proposito"]').value,
      titulo: f.querySelector('[data-mat="titulo"]').value,
      url: f.querySelector('[data-mat="url"]').value,
    }));
  }

  async function cargarMateriales() {
    try {
      materiales = await api('/contactos/materiales');
      pintarMateriales();
      pintarLista();
    } catch {
      /* sin materiales: los mensajes salen sin links */
    }
  }

  async function cargarAgente() {
    try {
      const { instrucciones, disponible } = await api('/contactos/agente');
      const campo = raiz.querySelector('#ct-agente-texto');
      if (campo && document.activeElement !== campo) campo.value = instrucciones;
      raiz.querySelector('#ct-agente-estado').textContent = disponible ? '' : '· falta una clave de IA en el servidor';
    } catch {
      /* sin instrucciones: la solapa sigue andando */
    }
  }

  // "hace N días" desde el último contacto registrado (lo que mandaste o anotaste del chat); sin nada, "sin contactar".
  function ultimoContacto(c) {
    const fechas = (c.envios || []).map((e) => new Date(e.creado_en).getTime()).filter(Boolean);
    if (!fechas.length) return { texto: 'Sin contactar', clase: 'ct-dias-nunca' };
    const dias = Math.floor((Date.now() - Math.max(...fechas)) / 86400000);
    const texto = dias <= 0 ? 'Contactado hoy' : dias === 1 ? 'Hace 1 día' : `Hace ${dias} días`;
    return { texto, clase: dias >= 7 ? 'ct-dias-viejo' : dias >= 3 ? 'ct-dias-medio' : 'ct-dias-ok' };
  }

  const buscar = (id) => contactos.find((c) => c.id === Number(id));

  async function patch(c, cambios) {
    try {
      await api(`/contactos/${c.id}`, { method: 'PATCH', body: JSON.stringify(cambios) });
      await listar();
    } catch (err) {
      alert(err.message);
    }
  }

  // Pide a Claude (server/contactos-agente.js) un mensaje con la nota del local, lo que querés decirle y el chat.
  async function generarConIA(c, card, boton) {
    const estado = card.querySelector('[data-ia-estado]');
    boton.disabled = true;
    estado.textContent = 'Redactando…';
    try {
      const pedido = card.querySelector('[data-edit="intencion"]')?.value || '';
      const { mensaje } = await api(`/contactos/${c.id}/mensaje-ia`, { method: 'POST', body: JSON.stringify({ via: viaDe(c), pedido, chat: (charlas.get(c.id) || []).map((m) => ({ direccion: 'recibido', texto: m.texto, creado_en: new Date(m.t).toISOString() })) }) });
      mensajesEditados.set(c.id, mensaje);
      card.querySelector('[data-msg]').value = mensaje;
      estado.textContent = 'Listo: leelo, corregilo si hace falta y abrilo.';
    } catch (err) {
      estado.textContent = err.message === 'AGENTE_NO_CONFIGURADO' ? 'Falta cargar una clave de IA en el servidor (GEMINI_API_KEY o ANTHROPIC_API_KEY).' : err.message;
    } finally {
      boton.disabled = false;
    }
  }

  // Segundo mensaje. En la app del celular adjunta los archivos de verdad (puente NexttapShare); en el navegador
  // (o en otras vías) los archivos viajan como links dentro del texto.
  async function enviarContenido(c, card) {
    const via = viaDe(c);
    const s = segundoDe(c);
    const texto = (card.querySelector('[data-msg2]')?.value ?? s.texto).trim();
    const elegidos = [...card.querySelectorAll('[data-arch]:checked')].map((i) => i.dataset.arch);
    const archivos = s.archivos.filter((a) => elegidos.includes(a.url));
    if (!archivos.length && !texto) return alert('No hay nada para mandar: marcá algún archivo o escribí un texto.');
    const tel = telefonoWhatsapp(c.telefono) || telefonoWhatsapp(c.telefonoOtro);
    let abierto = false;
    if (via === 'wpp' && NATIVO() && archivos.length && tel) {
      try {
        // Los archivos son privados: la app los baja con tu sesión de admin, no tienen link público.
        const urls = archivos.map((a) => `${location.origin}/api/admin/contactos/material/${encodeURIComponent(a.url.replace(/^privado:/, ''))}`);
        window.NexttapShare.enviar(tel, texto, JSON.stringify(urls), sessionStorage.getItem('tap_admin_token') || '');
        abierto = true;
      } catch (err) {
        console.warn('[contactos] share nativo', err);
      }
    }
    if (!abierto) {
      // Sin la app del celular no se pueden adjuntar archivos (son privados, no hay link público): va solo el texto.
      if (archivos.length) alert('Los archivos se adjuntan solo desde la app del celular, porque son privados y no tienen link. Ahora va únicamente el texto.');
      const conLinks = texto;
      if (!conLinks) return;
      const link = linkContacto(c, via, conLinks, c.proposito);
      if (!link) return alert('Falta el dato de contacto para esta vía.');
      if (via === 'ig') navigator.clipboard?.writeText(conLinks).catch(() => {});
      if (via === 'mail') window.location.href = link;
      else window.open(link, '_blank', 'noopener');
    }
    try {
      const resumen = [`[Contenido] ${texto}`.trim(), ...archivos.map((a) => `(${a.titulo})`)].join(' ');
      await api(`/contactos/${c.id}/envios`, { method: 'POST', body: JSON.stringify({ via, proposito: c.proposito, mensaje: resumen }) });
      await listar();
    } catch (err) {
      alert(`Se abrió, pero no se pudo registrar: ${err.message}`);
    }
  }

  async function contactar(c) {
    const via = viaDe(c);
    const mensaje = raiz.querySelector(`.ct-card[data-id="${c.id}"] [data-msg]`)?.value ?? mensajeDe(c);
    if (via !== 'llamar' && faltaCompletar(mensaje)) return alert('El mensaje tiene un [COMPLETAR …] sin reemplazar. Completalo antes de abrir.');
    const link = linkContacto(c, via, mensaje, c.proposito);
    if (!link) return alert('Falta el dato de contacto para esta vía.');
    if (via === 'ig') navigator.clipboard?.writeText(mensaje).catch(() => {});
    if (via === 'mail' || via === 'llamar') window.location.href = link;
    else window.open(link, '_blank', 'noopener');
    try {
      await api(`/contactos/${c.id}/envios`, { method: 'POST', body: JSON.stringify({ via, proposito: c.proposito, mensaje: via === 'llamar' ? null : mensaje }) });
      await listar();
    } catch (err) {
      alert(`Se abrió, pero no se pudo registrar: ${err.message}`);
    }
  }

  // ---- eventos ----
  raiz.addEventListener('change', (e) => {
    const f = e.target.closest('input[data-foto]');
    if (f && f.files[0]) return procesarFoto(Number(f.dataset.foto), f.files[0]);
    const ed = e.target.closest('[data-edit]');
    if (ed) {
      const c = buscar(ed.closest('.ct-card').dataset.id);
      const v = ed.dataset.edit === 'instagram' ? limpiarInstagram(ed.value) : ed.value;
      mensajesEditados.delete(c.id);
      return patch(c, { [ed.dataset.edit]: v });
    }
  });

  raiz.addEventListener('input', (e) => {
    if (e.target.matches('[data-nuevo]')) e.target.dataset.tocado = '1';
    const m2 = e.target.closest('[data-msg2]');
    if (m2) mensajes2Editados.set(Number(m2.closest('.ct-card').dataset.id), m2.value);
    const m = e.target.closest('[data-msg]');
    if (m) mensajesEditados.set(Number(m.closest('.ct-card').dataset.id), m.value);
  });

  raiz.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.prop) {
      // Elección múltiple: cada toque marca o desmarca; siempre queda al menos uno.
      const k = t.dataset.prop;
      const nuevos = form.propositos.includes(k) ? form.propositos.filter((x) => x !== k) : [...form.propositos, k];
      if (nuevos.length) form.propositos = nuevos;
      raiz.querySelectorAll('#ct-propositos .ct-chip').forEach((b) => {
        b.classList.toggle('is-on', form.propositos.includes(b.dataset.prop));
        b.setAttribute('aria-pressed', String(form.propositos.includes(b.dataset.prop)));
      });
      raiz.querySelector('#ct-prop-det').hidden = !form.propositos.some((p) => p === 'custom' || p === 'otro');
      return;
    }
    if (t.dataset.via && t.closest('#ct-vias')) {
      form.via = form.via === t.dataset.via ? null : t.dataset.via;
      raiz.querySelectorAll('#ct-vias .ct-chip').forEach((b) => b.classList.toggle('is-on', b.dataset.via === form.via));
      return;
    }
    if (t.dataset.filtro) {
      filtro = t.dataset.filtro;
      pintarFiltros();
      return pintarLista();
    }
    if (t.id === 'ct-guardar') return guardar();
    if (t.dataset.act === 'mat-agregar') {
      t.insertAdjacentHTML('beforebegin', raiz.querySelector('#ct-mat-lista').dataset.plantilla);
      return;
    }
    if (t.dataset.act === 'mat-quitar') return t.closest('.ct-mat-fila').remove();
    if (t.id === 'ct-mat-subir') return subirMateriales();
    if (t.id === 'ct-mat-guardar') {
      const filas = [...raiz.querySelectorAll('.ct-mat-fila')].map((f) => ({
        proposito: f.querySelector('[data-mat="proposito"]').value,
        titulo: f.querySelector('[data-mat="titulo"]').value,
        url: f.querySelector('[data-mat="url"]').value,
      }));
      return api('/contactos/materiales', { method: 'PUT', body: JSON.stringify({ materiales: filas, instagram: raiz.querySelector('#ct-mat-ig').value }) })
        .then(async () => {
          await cargarMateriales();
          mensajesEditados.clear();
          mensajes2Editados.clear();
          raiz.querySelector('#ct-mat-estado').textContent = '· guardado ✓';
        })
        .catch((err) => alert(err.message));
    }
    if (t.id === 'ct-agente-guardar') {
      return api('/contactos/agente', { method: 'PUT', body: JSON.stringify({ instrucciones: raiz.querySelector('#ct-agente-texto').value }) })
        .then(() => (raiz.querySelector('#ct-agente-estado').textContent = '· guardado ✓'))
        .catch((err) => alert(err.message));
    }
    if (t.id === 'ct-exportar') {
      return apiBlob('/contactos/exportar')
        .then((b) => {
          const a = document.createElement('a');
          a.href = URL.createObjectURL(b);
          a.download = 'contactos-nexttap.csv';
          a.click();
        })
        .catch((err) => alert(err.message));
    }
    const card = t.closest('.ct-card');
    if (!card) return;
    const c = buscar(card.dataset.id);
    if (t.dataset.act === 'abrir') {
      abierto = abierto === c.id ? null : c.id;
      return pintarLista();
    }
    if (t.dataset.cprop) {
      mensajesEditados.delete(c.id);
      const actuales = listaPropositos(c.proposito);
      const nuevos = actuales.includes(t.dataset.cprop) ? actuales.filter((x) => x !== t.dataset.cprop) : [...actuales, t.dataset.cprop];
      return patch(c, { proposito: (nuevos.length ? nuevos : actuales).join(',') });
    }
    if (t.dataset.cvia) {
      mensajesEditados.delete(c.id);
      return patch(c, { via: t.dataset.cvia });
    }
    if (t.dataset.cestado) return patch(c, { estado: t.dataset.cestado });
    if (t.dataset.act === 'contactar') return contactar(c);
    if (t.dataset.act === 'generar') return generarConIA(c, card, t);
    if (t.dataset.act === 'activar-charla') return window.NexttapChats?.activar();
    if (t.dataset.act === 'contenido') return enviarContenido(c, card);
    if (t.dataset.act === 'acuerdo') {
      const esMail = (v) => /@/.test(v || '');
      return alPrepararAcuerdo?.({
        comercio: c.empresa || c.nombre || '',
        email: esMail(c.mail) ? c.mail : c.telefono || '',
        tel: c.telefono || '',
        domicilio: c.direccion || '',
      });
    }
    if (t.dataset.act === 'borrar-envio') {
      return api(`/contactos/envios/${t.dataset.envio}`, { method: 'DELETE' }).then(listar).catch((err) => alert(err.message));
    }
    if (t.dataset.act === 'borrar' && confirm('¿Eliminar este contacto y sus fotos? No se puede deshacer.')) {
      abierto = null;
      return api(`/contactos/${c.id}`, { method: 'DELETE' }).then(listar).catch((err) => alert(err.message));
    }
  });

  return {
    async abrir() {
      if (!raiz.firstChild) pintarBase();
      if (!cargado) {
        pintarFiltros();
      }
      await listar();
      cargarAgente();
      cargarMateriales();
    },
  };
}
