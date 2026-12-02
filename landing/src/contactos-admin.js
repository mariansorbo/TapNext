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
import { extraerDatos, armarMensaje, linkContacto, faltaCompletar, limpiarInstagram, PROPOSITOS, VIAS } from './contactos-parse.js';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmtFecha = (v) => new Date(v).toLocaleDateString('es-AR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

const ESTADOS = { nuevo: 'Nuevo', contactado: 'Contactado', respondio: 'Respondió', cerrado: 'Cerrado', descartado: 'Descartado' };
const CAMPOS_TARJETA = [
  ['nombre', 'Nombre', 'text'],
  ['empresa', 'Empresa / local', 'text'],
  ['rubro', 'Rubro', 'text'],
  ['telefono', 'Teléfono', 'tel'],
  ['mail', 'Mail', 'email'],
  ['instagram', 'Instagram', 'text'],
  ['web', 'Web', 'text'],
  ['direccion', 'Dirección', 'text'],
];
const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';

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
  const mensajesEditados = new Map(); // id → texto que el admin tocó a mano
  const form = { fotos: [null, null], proposito: 'llaveros', via: null, ocr: ['', ''], lineasOcr: [[], []], leyendo: 0 };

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
        <div class="ct-grupo"><span class="ct-rotulo">Para qué lo contacto</span><div class="ct-chips" id="ct-propositos">${chips(PROPOSITOS, form.proposito, 'prop')}</div></div>
        <label class="ct-campo" id="ct-prop-det" hidden><span>Detalle</span><input id="ct-prop-det-in" maxlength="300" placeholder="Qué hay que hacer / mandar"></label>
        <div class="ct-grupo"><span class="ct-rotulo">Por dónde</span><div class="ct-chips" id="ct-vias">${chips({ wpp: VIAS.wpp, ig: VIAS.ig, mail: VIAS.mail, llamar: VIAS.llamar, visita: VIAS.visita }, form.via, 'via')}</div></div>
        <details class="ct-datos" id="ct-datos"><summary>Datos de la tarjeta <small id="ct-ocr-estado"></small></summary>
          <div class="ct-grid">${CAMPOS_TARJETA.map(([k, l, t]) => `<label class="ct-campo"><span>${l}</span><input data-nuevo="${k}" type="${t}" autocomplete="off"></label>`).join('')}</div>
        </details>
        <button type="button" class="ct-guardar" id="ct-guardar">Guardar</button>
        <p class="ct-estado" id="ct-estado" role="status"></p>
      </section>
      <section class="ct-bloque">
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

  async function leerTarjeta(indice, blob) {
    const est = raiz.querySelector('#ct-ocr-estado');
    form.leyendo++;
    est.textContent = '· leyendo…';
    try {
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
      const d = extraerDatos(form.ocr.join('\n'), { lineas: form.lineasOcr.flat() });
      for (const [k, v] of Object.entries(d)) {
        const inp = raiz.querySelector(`[data-nuevo="${k}"]`);
        if (inp && v && !inp.dataset.tocado) inp.value = v; // no pisa lo que ya escribiste
      }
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
          proposito: form.proposito,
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
    ['minoristas', 'Minoristas', (c) => c.proposito === 'minorista'],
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

  function mensajeDe(c) {
    return mensajesEditados.get(c.id) ?? armarMensaje(c, c.proposito, c.via || 'wpp');
  }

  function detalleHtml(c) {
    const via = c.via || '';
    const link = via ? linkContacto(c, via, mensajeDe(c), c.proposito) : '';
    const faltaDato = via && via !== 'visita' && !link;
    return `
      <div class="ct-det">
        <div class="ct-det-fotos">${c.tiene_foto ? '<img data-foto-id="1" alt="Frente">' : ''}${c.tiene_foto2 ? '<img data-foto-id="2" alt="Dorso">' : ''}</div>
        ${c.detalle ? `<p class="ct-nota">${esc(c.detalle)}</p>` : ''}
        <div class="ct-grid">${CAMPOS_TARJETA.map(([k, l, t]) => `<label class="ct-campo"><span>${l}</span><input data-edit="${k}" type="${t}" value="${esc(c[k])}"></label>`).join('')}</div>
        ${c.proposito === 'minorista' ? '<button type="button" class="ct-guardar" data-act="acuerdo">📄 Preparar acuerdo de consignación</button><p class="ct-ayuda">Abre Acuerdos con el comercio y el contacto ya cargados; el link lo generás y mandás vos.</p>' : ''}
        <div class="ct-grupo"><span class="ct-rotulo">Para qué</span><div class="ct-chips">${chips(PROPOSITOS, c.proposito, 'cprop')}</div></div>
        ${c.proposito === 'custom' || c.proposito === 'otro' ? `<label class="ct-campo"><span>Detalle</span><input data-edit="propositoDetalle" value="${esc(c.proposito_detalle)}"></label>` : ''}
        <div class="ct-grupo"><span class="ct-rotulo">Por dónde</span><div class="ct-chips">${chips(VIAS, c.via, 'cvia')}</div></div>
        ${via && via !== 'visita' ? `<label class="ct-campo"><span>Mensaje</span><textarea data-msg rows="5">${esc(mensajeDe(c))}</textarea></label>
          ${via === 'ig' ? '<p class="ct-ayuda">Instagram no deja precargar el texto: se copia solo y lo pegás en el chat.</p>' : ''}
          ${via === 'mail' ? '<p class="ct-ayuda">Se abre el mail ya escrito, sin enviar. Mandalo solo a mails verificados.</p>' : ''}
          ${faltaDato ? `<p class="ct-ayuda is-error">Falta ${via === 'wpp' || via === 'llamar' ? 'un teléfono válido' : via === 'ig' ? 'el Instagram' : 'el mail'} para esta vía.</p>` : ''}
          <button type="button" class="ct-guardar" data-act="contactar" ${faltaDato ? 'disabled' : ''}>${via === 'llamar' ? 'Llamar' : `Abrir ${esc(VIAS[via])} con el mensaje`}</button>` : ''}
        <div class="ct-grupo"><span class="ct-rotulo">Estado</span><div class="ct-chips">${chips(ESTADOS, c.estado, 'cestado')}</div></div>
        ${c.envios.length ? `<div class="ct-hist"><span class="ct-rotulo">Contactos hechos</span>${c.envios
          .map((e) => `<div class="ct-hist-fila"><span>${fmtFecha(e.creado_en)} · ${esc(VIAS[e.via] || e.via)}${e.proposito ? ` · ${esc(PROPOSITOS[e.proposito] || '')}` : ''}</span><button type="button" class="ct-x" data-act="borrar-envio" data-envio="${e.id}" aria-label="Deshacer">✕</button></div>`)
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
          <span class="ct-card-meta"><span class="ct-badge">${esc(PROPOSITOS[c.proposito] || c.proposito)}</span>${c.via ? `<span class="ct-badge">${esc(VIAS[c.via])}</span>` : ''}<span class="ct-badge ct-est-${c.estado}">${esc(ESTADOS[c.estado])}</span>${c.tiene_foto ? '📷' : ''} <small>${fmtFecha(c.creado_en)}</small></span>
        </button>
        ${abierto === c.id ? detalleHtml(c) : ''}
      </article>`
      )
      .join('');
    cargarFotos();
  }

  async function cargarFotos() {
    for (const img of raiz.querySelectorAll('img[data-foto-id]')) {
      const id = img.closest('.ct-card').dataset.id;
      apiBlob(`/contactos/${id}/foto/${img.dataset.fotoId}`)
        .then((b) => (img.src = URL.createObjectURL(b)))
        .catch(() => img.remove());
    }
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

  async function contactar(c) {
    const via = c.via;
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
    const m = e.target.closest('[data-msg]');
    if (m) mensajesEditados.set(Number(m.closest('.ct-card').dataset.id), m.value);
  });

  raiz.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.prop) {
      form.proposito = t.dataset.prop;
      raiz.querySelectorAll('#ct-propositos .ct-chip').forEach((b) => b.classList.toggle('is-on', b === t));
      raiz.querySelector('#ct-prop-det').hidden = !['custom', 'otro'].includes(form.proposito);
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
      return patch(c, { proposito: t.dataset.cprop });
    }
    if (t.dataset.cvia) {
      mensajesEditados.delete(c.id);
      return patch(c, { via: t.dataset.cvia });
    }
    if (t.dataset.cestado) return patch(c, { estado: t.dataset.cestado });
    if (t.dataset.act === 'contactar') return contactar(c);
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
    },
  };
}
