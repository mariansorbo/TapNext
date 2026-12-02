// Solapa "Acuerdos" del admin: genera el link de firma para un comercio (con los
// valores por defecto editables), y lista los acuerdos como tarjetas que se abren
// para ver el detalle. Pensada primero para celular. Backend: server/acuerdos.js.
// El envío del link lo hace el admin a mano: acá nunca se manda nada solo.

import './acuerdos-admin.css';
import { telefonoWhatsapp } from './contactos-parse.js';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const pesos = (n) => `$${Math.round(Number(n)).toLocaleString('es-AR')}`;
const fmt = (v, conHora = false) => {
  if (!v) return '—';
  const d = /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? new Date(`${v}T12:00:00`) : new Date(v);
  return d.toLocaleDateString('es-AR', { day: 'numeric', month: 'short', year: 'numeric', ...(conHora ? { hour: '2-digit', minute: '2-digit' } : {}) });
};

const ESTADOS = { enviado: 'Por firmar', firmado: 'Falta anticipo', pagado: 'En curso', saldado: 'Saldado', vencido: 'Link vencido', anulado: 'Anulado' };
const FILTROS = [
  ['todos', 'Todos', () => true],
  ['porfirmar', 'Por firmar', (a) => a.estado === 'enviado'],
  ['anticipo', 'Falta anticipo', (a) => a.estado === 'firmado'],
  ['curso', 'En curso', (a) => a.estado === 'pagado'],
  ['revisar', 'Para revisar', (a) => (a.porConfirmar || 0) > 0 || (a.observados || 0) > 0],
  ['saldados', 'Saldados', (a) => a.estado === 'saldado'],
];

// Campos del formulario, por grupo: [clave, etiqueta, tipo, ayuda?]. Los tipos son number | text | date | bool.
// `fuera: true` = no es un parámetro del contrato (se manda aparte).
const GRUPOS = [
  { titulo: 'Lote y kit', campos: [
    ['unidIg', 'Instagram: entregados al firmar', 'number'],
    ['unidWpp', 'WhatsApp: entregados al firmar', 'number'],
    ['unidAlias', 'Datos de transferencia: entregados al firmar', 'number', 'Los del alias o CBU. Poné 0 si no los lleva.'],
    ['muestras', 'Muestras (cantidad)', 'number'],
    ['muestrasDetalle', 'Detalle de muestras (opcional)', 'text'],
    ['valorReposicionStand', 'Reposición del stand ($) *', 'number', 'Lo que te cuesta rehacerlo.'],
    ['valorReposicionMuestra', 'Reposición por muestra ($) *', 'number', 'Lo que te cuesta reponer una.'],
  ] },
  { titulo: 'Pendientes de entrega', campos: [
    ['pendIg', 'Instagram pendientes', 'number', 'Los que quedan por entregar después. 0 si entregás todo al firmar.'],
    ['pendWpp', 'WhatsApp pendientes', 'number'],
    ['pendAlias', 'Datos de transferencia pendientes', 'number'],
    ['diasEntregaPendiente', 'Los entregás dentro de (días)', 'number', 'Desde la primera entrega. El día de cobro es uno solo para todo el lote.'],
  ] },
  { titulo: 'Plata', campos: [
    ['precioRendicion', 'Precio de rendición ($ por unidad)', 'number'],
    ['anticipo', 'Anticipo ($)', 'number'],
    ['anticipoReembolsable', 'Anticipo reembolsable', 'bool', 'Sí: se devuelve el saldo a favor.'],
    ['precioSugeridoDesde', 'Precio sugerido desde ($)', 'number'],
    ['precioSugeridoHasta', 'Precio sugerido hasta ($)', 'number'],
    ['tasaMoraMensual', 'Interés por mora (% mensual simple)', 'number'],
  ] },
  { titulo: 'Fechas y plazos', campos: [
    ['fechaEntrega', 'Fecha de entrega prevista', 'date', 'Con ella el contrato dice el día exacto de cobro.'],
    ['plazoDias', 'Plazo de rendición (días)', 'number'],
    ['diasValidez', 'El link vence en (días)', 'number', '', { fuera: true, valor: 7 }],
    ['diasReclamoFabrica', 'Días para reclamar falla de fábrica', 'number'],
    ['preavisoDias', 'Preaviso para terminar (días)', 'number'],
  ] },
  { titulo: 'Protección de la idea', campos: [
    ['exclusividadVenta', 'No vender equivalentes de otras marcas', 'bool', 'Mientras dure el acuerdo.'],
    ['noCompetenciaMeses', 'No desarrollar producto equivalente (meses después)', 'number'],
    ['confidencialidadMeses', 'Confidencialidad (meses después)', 'number'],
    ['penalidad', 'Multa por copiar o competir ($)', 'number', 'Viene en $10.000.000. Poné 0 si no querés pedirla.'],
    ['avalPersonal', 'Firma también a título personal', 'bool', 'Quien firma responde con lo suyo (solidario) por lo que el comercio deba, el kit y la cláusula 11.'],
    ['jurisdiccion', 'Jurisdicción', 'text'],
  ] },
];

// Link para abrir el chat con el comercio y el mensaje ya escrito, según dónde estés:
//  - Compu: WhatsApp Web.
//  - Android (Chrome o la APK 1.1+): directo a WhatsApp Business (paquete com.whatsapp.w4b);
//    si no está instalada, cae a wa.me (abre el WhatsApp que haya).
//  - iPhone y APK vieja: wa.me, que abre el WhatsApp del teléfono.
// Sin número abre el selector de chats.
// Dentro de la APK un link con target=_blank (nueva pestaña) puede descartarse sin avisar: ahí el link va
// en la misma vista, y la app lo intercepta y abre WhatsApp. En un navegador se abre en pestaña nueva.
const ATTR_EXTERNO = /NextTapChips\//.test(navigator.userAgent || '') ? '' : 'target="_blank" rel="noopener"';

function urlWhatsapp(numero, mensaje) {
  const ua = navigator.userAgent || '';
  const texto = encodeURIComponent(mensaje || '');
  const tel = numero ? `phone=${numero}&` : '';
  const generico = numero ? `https://wa.me/${numero}?text=${texto}` : `https://wa.me/?text=${texto}`;
  const apk = ua.match(/NextTapChips\/(\d+(?:\.\d+)?)/);
  if (/Android/i.test(ua) && (!apk || parseFloat(apk[1]) >= 1.1)) {
    return `intent://send?${tel}text=${texto}#Intent;scheme=whatsapp;package=com.whatsapp.w4b;S.browser_fallback_url=${encodeURIComponent(generico)};end`;
  }
  if (/iPhone|iPad|iPod|Android/i.test(ua)) return generico;
  return `https://web.whatsapp.com/send?${tel}text=${texto}`;
}

async function copiar(texto, btn) {
  try {
    await navigator.clipboard.writeText(texto);
    const original = btn.textContent;
    btn.textContent = 'Copiado ✓';
    setTimeout(() => (btn.textContent = original), 1500);
  } catch {
    window.prompt('Copiá esto:', texto);
  }
}

const campoHtml = ([k, label, tipo, ayuda = '', extra = {}], defaults) => {
  const v = extra.valor ?? defaults[k];
  const control =
    tipo === 'bool'
      ? `<select data-param="${k}"><option value="true"${v !== false ? ' selected' : ''}>Sí</option><option value="false"${v === false ? ' selected' : ''}>No</option></select>`
      : `<input data-param="${k}" ${extra.fuera ? 'data-fuera="1"' : ''} type="${tipo}" value="${v === null || v === undefined ? '' : esc(v)}" ${tipo === 'number' ? 'inputmode="decimal" min="0" step="any"' : ''}>`;
  return `<label class="ac-ad-campo"><span>${esc(label)}</span>${control}${ayuda ? `<small>${esc(ayuda)}</small>` : ''}</label>`;
};

const listaTipos = (ig, wpp, alias) =>
  [ig && `${ig} de Instagram`, wpp && `${wpp} de WhatsApp`, alias && `${alias} de datos de transferencia`].filter(Boolean).join(' + ') || '—';

const fila = (dt, dd, fuerte = false) => (dd === null || dd === undefined || dd === '' ? '' : `<div><dt>${esc(dt)}</dt><dd${fuerte ? ' class="ac-fuerte"' : ''}>${dd}</dd></div>`);

export function initAcuerdosAdmin({ api }) {
  const raiz = document.getElementById('acuerdos-tab');
  let cargado = false;
  let defaults = {};
  let lista = [];
  let filtro = 'todos';
  const abiertas = new Set();

  raiz.innerHTML = `
    <div class="ac-ad-bloque">
      <details class="ac-ad-nuevo" id="ac-ad-nuevo">
        <summary>+ Nuevo acuerdo</summary>
        <div class="ac-ad-form">
          <p class="ac-ad-aviso">Los valores ya vienen cargados y los podés cambiar para este comercio. Los campos con * hay que completarlos. Al generar el link quedan congelados.</p>
          <div class="ac-ad-picker">
            <button type="button" class="ac-ad-btn" id="ac-ad-contactos-abrir">
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="M20 20l-4-4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
              Elegir de mis contactos
            </button>
            <div class="ac-ad-picker-panel" id="ac-ad-picker" hidden>
              <label class="ac-ad-buscar">
                <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="M20 20l-4-4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
                <input id="ac-ad-buscar" type="search" placeholder="Buscar por nombre, local, teléfono…" autocomplete="off">
              </label>
              <div class="ac-ad-picker-lista" id="ac-ad-picker-lista"></div>
            </div>
          </div>
          <div class="ac-ad-esenciales">
            <label class="ac-ad-campo"><span>Nombre del comercio</span><input id="ac-ad-comercio" maxlength="120" autocomplete="off"></label>
            <label class="ac-ad-campo"><span>Mail o WhatsApp del comercio</span><input id="ac-ad-email" maxlength="160" autocomplete="off" placeholder="mail@comercio.com  o  11 2263 6101"><small>Ahí le llega el código para firmar.</small></label>
            <label class="ac-ad-campo"><span>Teléfono (opcional)</span><input id="ac-ad-tel" maxlength="40" inputmode="tel" autocomplete="off"><small>Si el contacto es un mail, se usa para abrir su chat de WhatsApp.</small></label>
            <label class="ac-ad-campo"><span>Domicilio del local (opcional)</span><input id="ac-ad-dom" maxlength="200" autocomplete="off"><small>Le aparece ya cargado al firmar; lo puede corregir.</small></label>
          </div>
          <div id="ac-ad-grupos"></div>
          <button type="button" class="ac-ad-btn ac-ad-btn--primario" id="ac-ad-generar">Generar link</button>
          <p class="ac-ad-estado" id="ac-ad-status" role="status"></p>
        </div>
        <div class="ac-ad-resultado" id="ac-ad-resultado" hidden>
          <b>Link generado</b>
          <p class="ac-ad-aviso">Lo mandás vos, no se envía solo.</p>
          <input id="ac-ad-link" readonly>
          <textarea id="ac-ad-mensaje" rows="4" readonly></textarea>
          <div class="ac-ad-acciones">
            <a class="ac-ad-btn ac-ad-btn--primario" id="ac-ad-wa" ${ATTR_EXTERNO}>Abrir en WhatsApp</a>
            <button type="button" class="ac-ad-btn" id="ac-ad-copiar-link">Copiar link</button>
            <button type="button" class="ac-ad-btn" id="ac-ad-copiar-msg">Copiar mensaje</button>
          </div>
        </div>
      </details>
    </div>
    <div class="ac-ad-bloque">
      <h3 class="ac-ad-titulo">Acuerdos</h3>
      <div class="ac-ad-filtros" id="ac-ad-filtros" role="tablist"></div>
      <div class="ac-ad-lista" id="ac-ad-lista"></div>
    </div>`;

  const $ = (id) => document.getElementById(id);
  const estado = (texto, error = false) => {
    const el = $('ac-ad-status');
    el.className = `ac-ad-estado${error ? ' is-error' : texto ? ' is-ok' : ''}`;
    el.textContent = texto;
  };

  function pintarFormulario() {
    $('ac-ad-grupos').innerHTML = GRUPOS.map(
      (g, i) => `<details class="ac-ad-grupo"${i === 0 ? ' open' : ''}><summary>${esc(g.titulo)}</summary><div class="ac-ad-grupo-campos">${g.campos.map((c) => campoHtml(c, defaults)).join('')}</div></details>`
    ).join('');
  }

  function pintarFiltros() {
    $('ac-ad-filtros').innerHTML = FILTROS.map(([id, label, fn]) => {
      const n = lista.filter(fn).length;
      return `<button type="button" class="ac-ad-chip${filtro === id ? ' is-activo' : ''}" data-filtro="${id}">${label} (${n})</button>`;
    }).join('');
  }

  function pintarLista() {
    pintarFiltros();
    const fn = FILTROS.find((f) => f[0] === filtro)[2];
    const items = lista.filter(fn);
    $('ac-ad-lista').innerHTML = items.length
      ? items.map(tarjeta).join('')
      : `<p class="ac-ad-vacio">${lista.length ? 'No hay acuerdos en este filtro.' : 'Todavía no hay acuerdos.'}</p>`;
    for (const id of abiertas) {
      const card = raiz.querySelector(`.ac-card[data-id="${id}"]`);
      if (card) abrirTarjeta(card, true);
    }
  }

  const tarjeta = (a) => {
    const sub = [`${a.unidades} u${a.pendientes ? ` (+${a.pendientes} pendientes)` : ''}`, `${pesos(a.anticipo)} de anticipo`, a.diaCobro ? `Cobro: ${fmt(a.diaCobro)}` : `Creado ${fmt(a.creadoEn)}`];
    if (a.saldo !== null && a.saldo !== undefined) sub.push(a.saldo > 0 ? `Debe ${pesos(a.saldo)}` : a.saldo < 0 ? `A favor ${pesos(-a.saldo)}` : 'Saldo en cero');
    if (a.porConfirmar) sub.push(`${a.porConfirmar} para que confirmes`);
    if (a.observados) sub.push(`${a.observados} observado${a.observados > 1 ? 's' : ''}`);
    if (a.esperandoAlComercio) sub.push(`${a.esperandoAlComercio} esperando al comercio`);
    return `<article class="ac-card" data-id="${a.id}">
      <button type="button" class="ac-card-head" aria-expanded="false" data-toggle="${a.id}">
        <span class="ac-card-main"><b>${esc(a.comercio)}</b><small>${esc(sub.join(' · '))}</small></span>
        <span class="ac-badge ac-badge--${a.estado}">${esc(ESTADOS[a.estado] || a.estado)}</span>
        <span class="ac-chev" aria-hidden="true">›</span>
      </button>
      <div class="ac-card-body" hidden></div>
    </article>`;
  };

  async function abrirTarjeta(card, forzarAbierta = false) {
    const id = card.dataset.id;
    const head = card.querySelector('.ac-card-head');
    const body = card.querySelector('.ac-card-body');
    const abrir = forzarAbierta || head.getAttribute('aria-expanded') !== 'true';
    head.setAttribute('aria-expanded', String(abrir));
    body.hidden = !abrir;
    if (!abrir) return abiertas.delete(id);
    abiertas.add(id);
    body.innerHTML = '<p class="ac-ad-vacio">Cargando…</p>';
    try {
      body.innerHTML = detalleHtml(await api(`/acuerdos/${id}`));
    } catch (err) {
      body.innerHTML = `<p class="ac-ad-estado is-error">${esc(err.message)}</p>`;
    }
  }

  function detalleHtml(d) {
    const a = d.acuerdo;
    const p = a.params;
    const f = d.firma;
    const contacto = a.canal === 'whatsapp' ? `WhatsApp ${a.contacto}` : a.contacto;
    const acciones = [];
    if (a.estado === 'enviado' && d.link) {
      acciones.push(`<a class="ac-ad-btn ac-ad-btn--primario" ${ATTR_EXTERNO} data-wa-tel="${esc(d.whatsapp || '')}" data-wa-msg="${esc(d.mensaje)}" href="${esc(urlWhatsapp(d.whatsapp, d.mensaje))}">Abrir en WhatsApp</a>`);
      acciones.push(`<button type="button" class="ac-ad-btn" data-copiar="${esc(d.link)}">Copiar link</button>`);
      acciones.push(`<button type="button" class="ac-ad-btn" data-copiar="${esc(d.mensaje)}">Copiar mensaje</button>`);
    }
    if (a.estado === 'firmado') acciones.push(`<button type="button" class="ac-ad-btn ac-ad-btn--primario" data-pagado="${a.id}">Anticipo recibido</button>`);
    if (a.estado === 'enviado' || a.estado === 'firmado')
      acciones.push(`<button type="button" class="ac-ad-btn ac-ad-btn--peligro" data-anular="${a.id}">Anular</button>`);

    return `
      ${d.cuenta ? cuentaHtml(d) : ''}
      ${muestrasHtml(d)}
      <div class="ac-sec"><h4>Estado</h4><dl class="ac-dl">
        ${fila('Creado', fmt(a.creado_en, true))}
        ${a.estado === 'enviado' ? fila('El link vence', fmt(a.expira)) : ''}
        ${fila('Firmado', a.firmado_en ? fmt(a.firmado_en, true) : '')}
        ${fila('Anticipo recibido', a.anticipo_pagado_en ? `${fmt(a.anticipo_pagado_en, true)} (${esc(a.anticipo_via || '')})` : '')}
        ${fila('Contacto', esc(contacto))}
        ${fila('Teléfono', esc(a.telefono))}
      </dl></div>
      <div class="ac-sec"><h4>Qué se acordó</h4><dl class="ac-dl">
        ${fila('Entregado al firmar', listaTipos(p.unidIg, p.unidWpp, p.unidAlias) + ` (${(p.unidIg || 0) + (p.unidWpp || 0) + (p.unidAlias || 0)} u)`)}
        ${(p.pendIg || 0) + (p.pendWpp || 0) + (p.pendAlias || 0) ? fila('Pendiente de entrega', `${listaTipos(p.pendIg, p.pendWpp, p.pendAlias)} · dentro de ${p.diasEntregaPendiente} días de la primera entrega`, true) : ''}
        ${fila('Muestras', `${p.muestras}${p.muestrasDetalle ? ` — ${esc(p.muestrasDetalle)}` : ''}`)}
        ${fila('Precio de rendición', `${pesos(p.precioRendicion)} por unidad`, true)}
        ${fila('Anticipo', `${pesos(p.anticipo)} · ${p.anticipoReembolsable ? 'reembolsable' : 'no reembolsable'}`)}
        ${fila('Entrega prevista', p.fechaEntrega ? fmt(p.fechaEntrega) : 'Sin fecha: se fija en la entrega')}
        ${fila('Día de cobro', d.diaCobro ? fmt(d.diaCobro) : `Entrega + ${p.plazoDias} días`, true)}
        ${fila('Mora', `${p.tasaMoraMensual}% mensual simple`)}
        ${fila('Reposición', `stand ${pesos(p.valorReposicionStand)}${p.muestras ? ` · muestra ${pesos(p.valorReposicionMuestra)}` : ''}`)}
        ${fila('No copiar / competir', `${p.noCompetenciaMeses} meses${p.exclusividadVenta ? ' · exclusividad de venta' : ''}`)}
        ${fila('Penalidad', p.penalidad ? pesos(p.penalidad) : '')}
      </dl></div>
      ${f ? `<div class="ac-sec"><h4>Quién firmó</h4><dl class="ac-dl">
        ${fila('Nombre', esc(f.nombre), true)}
        ${fila('DNI / CUIT', esc(f.documento))}
        ${fila('Domicilio', esc(f.domicilio))}
        ${fila('Negocio', f.razon_social ? `${esc(f.razon_social)} · ${f.caracter === 'representante' ? 'firma en representación' : 'es el titular'}` : '')}
        ${fila('CUIT del negocio', esc(f.cuit_negocio))}
        ${fila('Local', esc(f.local_nombre))}
        ${fila('Otros locales', esc(f.otros_locales))}
        ${fila('Verificó con', esc(f.email_verificado))}
        ${fila('Nombre al pedir el código', esc(f.nombre_verificacion))}
        ${fila('Copia enviada a', esc(f.mail_copia))}
        ${fila('Firma escrita', esc(f.firma_nombre))}
        ${fila('Desde', esc(f.ip))}
        ${fila('Huella del texto', `<code>${esc(String(f.texto_hash).slice(0, 16))}…</code> (v${f.texto_version})`)}
      </dl>
      <details class="ac-contrato"><summary>Ver el contrato firmado</summary><pre>${esc(f.texto_firmado)}</pre></details></div>` : ''}
      ${acciones.length ? `<div class="ac-ad-acciones">${acciones.join('')}</div>` : ''}`;
  }


  // ---- Elegir un contacto ya guardado (solapa Contactos): trae nombre, WhatsApp, teléfono y dirección ----
  let contactos = [];
  const sinAcentos = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

  function llenarFormulario({ comercio = '', contacto = '', tel = '', domicilio = '' } = {}) {
    $('ac-ad-comercio').value = comercio;
    $('ac-ad-email').value = contacto;
    $('ac-ad-tel').value = tel;
    $('ac-ad-dom').value = domicilio;
  }

  function pintarContactos() {
    const caja = $('ac-ad-picker-lista');
    const consulta = sinAcentos($('ac-ad-buscar').value).trim();
    const digitos = consulta.replace(/\D/g, '');
    const coincide = (c) => {
      if (!consulta) return true;
      const texto = sinAcentos([c.empresa, c.nombre, c.rubro, c.telefono, c.mail, c.instagram, c.direccion].join(' '));
      if (texto.includes(consulta)) return true;
      return digitos.length >= 3 && String(c.telefono || '').replace(/\D/g, '').includes(digitos);
    };
    // Los potenciales minoristas primero.
    const items = contactos.filter(coincide).sort((a, b) => Number(b.minorista) - Number(a.minorista));
    if (!contactos.length) {
      caja.innerHTML = '<p class="ac-ad-vacio">Todavía no tenés contactos guardados. Cargalos en la solapa Contactos.</p>';
      return;
    }
    if (!items.length) {
      caja.innerHTML = '<p class="ac-ad-vacio">No encontré a nadie con eso.</p>';
      return;
    }
    caja.innerHTML = items.slice(0, 40).map((c) => {
      const titulo = c.empresa || c.nombre || c.telefono || c.mail || 'Sin nombre';
      const detalle = [c.empresa && c.nombre, c.telefono, !c.telefono && c.mail, c.direccion].filter(Boolean).join(' · ');
      return `<button type="button" class="ac-ad-contacto" data-contacto="${c.id}">
        <span><b>${esc(titulo)}</b>${c.minorista ? '<i class="ac-ad-etq">Minorista</i>' : ''}</span>
        <small>${esc(detalle || '—')}</small>
      </button>`;
    }).join('') + (items.length > 40 ? `<p class="ac-ad-vacio">Hay ${items.length - 40} más: seguí escribiendo para filtrar.</p>` : '');
  }

  async function abrirContactos() {
    const panel = $('ac-ad-picker');
    if (!panel.hidden) {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;
    $('ac-ad-picker-lista').innerHTML = '<p class="ac-ad-vacio">Cargando contactos…</p>';
    try {
      contactos = (await api('/contactos')).contactos || [];
    } catch (err) {
      $('ac-ad-picker-lista').innerHTML = `<p class="ac-ad-estado is-error">${esc(err.message)}</p>`;
      return;
    }
    pintarContactos();
    $('ac-ad-buscar').focus();
  }

  function elegirContacto(id) {
    const c = contactos.find((x) => x.id === Number(id));
    if (!c) return;
    // El código de firma sale por WhatsApp si el contacto tiene un celular válido; si no, por mail.
    const wpp = telefonoWhatsapp(c.telefono);
    llenarFormulario({
      comercio: c.empresa || c.nombre || '',
      contacto: wpp ? c.telefono : c.mail || c.telefono || '',
      tel: c.telefono || '',
      domicilio: c.direccion || '',
    });
    $('ac-ad-picker').hidden = true;
    $('ac-ad-buscar').value = '';
    estado(`Cargué los datos de ${c.empresa || c.nombre || 'ese contacto'}. Revisalos antes de generar el link.`);
    $('ac-ad-comercio').scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  // ---- Cuenta del acuerdo (cuando ya se recibió el anticipo): saldo, movimientos y formularios ----
  const hoy = () => new Date().toLocaleDateString('en-CA');
  const saldoTexto = (s) => (s > 0 ? `Debe ${pesos(s)}` : s < 0 ? `A favor del comercio ${pesos(-s)}` : 'En cero');
  const ESTADO_MOV = {
    confirmado: () => 'Confirmado',
    observado: () => 'Observado por el comercio',
    anulado: () => 'Anulado',
    pendiente: (m) => (m.cargadoPor === 'admin' ? 'Falta que lo confirme el comercio' : 'Falta que lo confirmes vos'),
  };

  function movimientoHtml(m, idAcuerdo) {
    const quien = m.cargadoPor === 'admin' ? 'vos' : 'el comercio';
    return `<div class="ac-mov ac-mov--${m.estado}">
      <div class="ac-mov-top"><b>${esc(m.texto)}</b><span class="ac-mov-estado">${esc(ESTADO_MOV[m.estado](m))}</span></div>
      <small>${fmt(m.fecha)} · lo cargó ${quien} · huella <code>${esc(m.huella)}</code></small>
      ${m.nota ? `<p class="ac-mov-nota">“${esc(m.nota)}”</p>` : ''}
      ${m.observacion ? `<p class="ac-mov-obs">El comercio dice: ${esc(m.observacion)}</p>` : ''}
      ${m.anuladoMotivo ? `<p class="ac-mov-nota">Anulado: ${esc(m.anuladoMotivo)}</p>` : ''}
      ${m.estado === 'confirmado' && m.confirmadoEn ? `<small>Confirmado ${fmt(m.confirmadoEn, true)}</small>` : ''}
      ${m.puedeConfirmar || m.puedeAnular ? `<div class="ac-ad-acciones">
        ${m.puedeConfirmar ? `<button type="button" class="ac-ad-btn ac-ad-btn--primario" data-mov-confirmar="${m.id}" data-ac="${idAcuerdo}">Confirmar</button>` : ''}
        ${m.puedeAnular ? `<button type="button" class="ac-ad-btn ac-ad-btn--peligro" data-mov-anular="${m.id}" data-ac="${idAcuerdo}">Anular</button>` : ''}
      </div>` : ''}
    </div>`;
  }

  function cuentaHtml(d) {
    const a = d.acuerdo;
    const { cuenta: c, movimientos } = d.cuenta;
    const faltan = (o) => listaTipos(o.ig, o.wpp, o.alias);
    const hayLiquidacion = movimientos.some((m) => m.tipo === 'liquidacion' && m.estado !== 'anulado');
    const saldado = a.estado === 'saldado';
    const soloPagos = c.liquidacionConfirmada;
    const numCampo = (k, label, v) => `<label class="ac-ad-campo"><span>${label}</span><input data-f="${k}" type="number" inputmode="numeric" min="0" step="1" value="${v || ''}" placeholder="0"></label>`;
    const camposQty = (pre) =>
      `${numCampo('ig', 'Instagram', pre?.ig)}${numCampo('wpp', 'WhatsApp', pre?.wpp)}${numCampo('alias', 'Datos de transferencia', pre?.alias)}`;
    const comunes = `<label class="ac-ad-campo"><span>Fecha</span><input data-f="fecha" type="date" value="${hoy()}"></label>
      <label class="ac-ad-campo"><span>Nota (opcional)</span><input data-f="nota" maxlength="300"></label>`;
    const form = (tipo, titulo, cuerpo) => `<div class="ac-reg-form" data-reg-form="${tipo}" hidden>
      <b>${titulo}</b>${cuerpo}${comunes}
      <button type="button" class="ac-ad-btn ac-ad-btn--primario" data-reg-enviar="${tipo}" data-ac="${a.id}">Registrar</button>
    </div>`;
    const botones = saldado
      ? ''
      : `<div class="ac-ad-acciones">
          ${soloPagos ? '' : '<button type="button" class="ac-ad-btn" data-reg-abrir="entrega">+ Entrega</button><button type="button" class="ac-ad-btn" data-reg-abrir="devolucion">+ Devolución</button>'}
          <button type="button" class="ac-ad-btn" data-reg-abrir="pago">+ Pago</button>
          ${!hayLiquidacion && c.entregado.total > 0 ? `<button type="button" class="ac-ad-btn ac-ad-btn--primario" data-liquidar="${a.id}">Liquidar la cuenta</button>` : ''}
        </div>
        ${form('entrega', 'Cargar una entrega', camposQty(c.porEntregar))}
        ${form('devolucion', 'Cargar una devolución', camposQty(null))}
        ${form('pago', 'Cargar un pago', `<label class="ac-ad-campo"><span>Monto ($)</span><input data-f="monto" type="number" inputmode="decimal" min="0" step="any"></label>
          <label class="ac-ad-campo"><span>Cómo</span><select data-f="via"><option value="transferencia">Transferencia</option><option value="efectivo">Efectivo</option><option value="mercadopago">Mercado Pago</option></select></label>
          <label class="ac-ad-campo"><span>Sentido</span><select data-f="sentido"><option value="a_nexttap">El comercio me paga</option><option value="al_comercio">Le devuelvo plata al comercio</option></select></label>`)}`;
    return `<div class="ac-sec"><h4>Cuenta</h4>
      <p class="ac-mov-aviso">${saldado ? 'Cuenta saldada: liquidación confirmada por las dos partes y saldo en cero.' : 'Lo que carga una parte lo confirma la otra. Hasta entonces no suma al saldo.'}</p>
      <dl class="ac-dl">
        ${fila('Entregado', `${c.entregado.total} de ${c.esperado.total}${c.porEntregar.total ? ` · faltan ${faltan(c.porEntregar)}` : ''}`)}
        ${fila('Devuelto', c.devuelto.total ? `${c.devuelto.total}` : '')}
        ${fila('En su poder', `${c.enPoder.total}`)}
        ${fila('A rendir', `${pesos(c.importe)} (${c.enPoder.total} × ${pesos(c.precio)})`)}
        ${fila('Anticipo recibido', c.anticipo ? `− ${pesos(c.anticipo)}` : '')}
        ${fila('Pagos confirmados', c.pagosANextTap ? `− ${pesos(c.pagosANextTap)}` : '')}
        ${fila('Devuelto al comercio', c.reembolsos ? `+ ${pesos(c.reembolsos)}` : '')}
        ${fila('Saldo', saldoTexto(c.saldo), true)}
        ${c.movimientosPendientes ? fila('Esperando confirmación', `${c.movimientosPendientes} movimiento(s)`) : ''}
      </dl>
      ${botones}
      <div class="ac-movs">${movimientos.length ? movimientos.slice().reverse().map((m) => movimientoHtml(m, a.id)).join('') : '<p class="ac-ad-vacio">Todavía no hay movimientos.</p>'}</div>
      ${d.mensajeCuenta ? `<div class="ac-ad-acciones"><a class="ac-ad-btn" ${ATTR_EXTERNO} data-wa-tel="${esc(d.whatsapp || '')}" data-wa-msg="${esc(d.mensajeCuenta)}" href="${esc(urlWhatsapp(d.whatsapp, d.mensajeCuenta))}">Avisarle al comercio por WhatsApp</a><button type="button" class="ac-ad-btn" data-copiar="${esc(d.link)}">Copiar link de su cuenta</button></div>` : ''}
    </div>`;
  }

  // ---- Llaveros de muestra: datos del comercio para las de WhatsApp y transferencia ----
  function muestrasHtml(d) {
    const a = d.acuerdo;
    if (!(a.params.muestras > 0) || !['firmado', 'pagado'].includes(a.estado)) return '';
    const m = d.muestras || {};
    return `<div class="ac-sec"><h4>Llaveros de muestra</h4>
      <p class="ac-mov-aviso">La de Instagram la programás vos. Las de WhatsApp y transferencia pueden llevar los datos del comercio; mientras no los cargue, muestran el contacto de NextTap.</p>
      <dl class="ac-dl">
        ${fila('WhatsApp de la muestra', m.wpp ? esc(m.wpp) : 'Todavía no lo cargó')}
        ${fila('Datos de transferencia', m.alias ? esc(m.alias) : 'Todavía no los cargó')}
        ${m.actualizadoEn ? fila('Última carga', `${fmt(m.actualizadoEn, true)} · ${m.por === 'admin' ? 'la cargaste vos' : 'la cargó el comercio'}`) : ''}
      </dl>
      <div class="ac-ad-acciones">
        <a class="ac-ad-btn" ${ATTR_EXTERNO} data-wa-tel="${esc(d.whatsapp || '')}" data-wa-msg="${esc(d.mensajeMuestras)}" href="${esc(urlWhatsapp(d.whatsapp, d.mensajeMuestras))}">Pedirle los datos por WhatsApp</a>
      </div>
      <details class="ac-contrato"><summary>Cargar los datos (si te los pasó por chat)</summary>
        <div class="ac-reg-form">
          <label class="ac-ad-campo"><span>WhatsApp para la muestra</span><input data-m="wpp" inputmode="tel" placeholder="11 2263 6101"></label>
          <label class="ac-ad-campo"><span>Datos de transferencia (alias o CBU y titular)</span><input data-m="alias" maxlength="160"></label>
          <button type="button" class="ac-ad-btn ac-ad-btn--primario" data-muestras-guardar="${a.id}">Guardar</button>
        </div>
      </details>
    </div>`;
  }

  // Lee un formulario de movimiento y lo manda al server.
  async function enviarMovimiento(btn) {
    const tipo = btn.dataset.regEnviar;
    const caja = btn.closest('[data-reg-form]');
    const v = (k) => caja.querySelector(`[data-f="${k}"]`)?.value ?? '';
    const detalle = tipo === 'pago' ? { monto: v('monto'), via: v('via'), sentido: v('sentido') } : { ig: v('ig'), wpp: v('wpp'), alias: v('alias') };
    await api(`/acuerdos/${btn.dataset.ac}/movimientos`, { method: 'POST', body: JSON.stringify({ tipo, detalle, fecha: v('fecha') || undefined, nota: v('nota') }) });
    await listar();
  }

  async function generar() {
    estado('');
    const params = {};
    let diasValidez = 7;
    for (const el of raiz.querySelectorAll('[data-param]')) {
      const k = el.dataset.param;
      if (el.dataset.fuera) diasValidez = Number(el.value) || 7;
      else params[k] = el.tagName === 'SELECT' ? el.value === 'true' : el.value;
    }
    try {
      const r = await api('/acuerdos', {
        method: 'POST',
        body: JSON.stringify({ comercio: $('ac-ad-comercio').value, contacto: $('ac-ad-email').value, telefono: $('ac-ad-tel').value, domicilio: $('ac-ad-dom').value, diasValidez, params }),
      });
      $('ac-ad-link').value = r.link;
      $('ac-ad-mensaje').value = r.mensaje;
      $('ac-ad-wa').href = urlWhatsapp(r.whatsapp, r.mensaje);
      $('ac-ad-wa').dataset.waTel = r.whatsapp || '';
      $('ac-ad-wa').dataset.waMsg = r.mensaje;
      $('ac-ad-resultado').hidden = false;
      $('ac-ad-resultado').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      estado('Listo: link generado.');
      await listar();
    } catch (err) {
      estado(err.message, true);
    }
  }

  async function listar() {
    lista = (await api('/acuerdos')).acuerdos;
    pintarLista();
  }

  raiz.addEventListener('input', (e) => {
    if (e.target.id === 'ac-ad-buscar') pintarContactos();
  });

  raiz.addEventListener('click', async (e) => {
    // Dentro de la APK (1.2+) WhatsApp Business se abre por código nativo, sin depender de links.
    const wa = e.target.closest('[data-wa-msg]');
    if (wa && typeof window.NfcNativo?.abrirWhatsappBusiness === 'function') {
      e.preventDefault();
      const r = window.NfcNativo.abrirWhatsappBusiness(wa.dataset.waTel || '', wa.dataset.waMsg || '');
      if (r !== 'ok') alert('No encontré WhatsApp Business instalada en este celular.');
      return;
    }
    const chip = e.target.closest('[data-filtro]');
    if (chip) {
      filtro = chip.dataset.filtro;
      return pintarLista();
    }
    const toggle = e.target.closest('[data-toggle]');
    if (toggle) return abrirTarjeta(toggle.closest('.ac-card'));
    const b = e.target.closest('button');
    if (!b) return;
    try {
      if (b.id === 'ac-ad-generar') await generar();
      else if (b.id === 'ac-ad-copiar-link') await copiar($('ac-ad-link').value, b);
      else if (b.id === 'ac-ad-copiar-msg') await copiar($('ac-ad-mensaje').value, b);
      else if (b.id === 'ac-ad-contactos-abrir') await abrirContactos();
      else if (b.dataset.contacto) elegirContacto(b.dataset.contacto);
      else if (b.dataset.copiar) await copiar(b.dataset.copiar, b);
      else if (b.dataset.muestrasGuardar) {
        const caja = b.closest('.ac-reg-form');
        await api(`/acuerdos/${b.dataset.muestrasGuardar}/muestras`, { method: 'POST', body: JSON.stringify({ wpp: caja.querySelector('[data-m="wpp"]').value, alias: caja.querySelector('[data-m="alias"]').value }) });
        await listar();
      } else if (b.dataset.regAbrir) {
        const caja = b.closest('.ac-sec').querySelector(`[data-reg-form="${b.dataset.regAbrir}"]`);
        const estabaAbierta = !caja.hidden;
        b.closest('.ac-sec').querySelectorAll('[data-reg-form]').forEach((f) => (f.hidden = true));
        caja.hidden = estabaAbierta;
      } else if (b.dataset.regEnviar) {
        b.disabled = true;
        try { await enviarMovimiento(b); } finally { b.disabled = false; }
      } else if (b.dataset.movConfirmar) {
        if (!confirm('¿Confirmás este movimiento? Una vez confirmado no se puede borrar.')) return;
        await api(`/acuerdos/${b.dataset.ac}/movimientos/${b.dataset.movConfirmar}/confirmar`, { method: 'POST', body: '{}' });
        await listar();
      } else if (b.dataset.movAnular) {
        const motivo = prompt('¿Por qué lo anulás? (queda asentado)');
        if (!motivo) return;
        await api(`/acuerdos/${b.dataset.ac}/movimientos/${b.dataset.movAnular}/anular`, { method: 'POST', body: JSON.stringify({ motivo }) });
        await listar();
      } else if (b.dataset.liquidar) {
        if (!confirm('¿Liquidar la cuenta? Se arma una foto de lo entregado, devuelto y pagado, y el comercio tiene que confirmarla.')) return;
        await api(`/acuerdos/${b.dataset.liquidar}/liquidar`, { method: 'POST', body: '{}' });
        await listar();
      } else if (b.dataset.pagado) {
        if (!confirm('¿Confirmás que ya recibiste el anticipo?')) return;
        await api(`/acuerdos/${b.dataset.pagado}/anticipo-pagado`, { method: 'POST', body: JSON.stringify({ via: 'transferencia' }) });
        await listar();
      } else if (b.dataset.anular) {
        if (!confirm('¿Anular este acuerdo? El link deja de funcionar.')) return;
        await api(`/acuerdos/${b.dataset.anular}/anular`, { method: 'POST', body: '{}' });
        await listar();
      }
    } catch (err) {
      alert(err.message);
    }
  });

  return {
    /** Deja cargados los datos del comercio en "+ Nuevo acuerdo" (viene de un contacto minorista). */
    precargar({ comercio = '', email = '', tel = '', domicilio = '' } = {}) {
      llenarFormulario({ comercio, contacto: email, tel, domicilio });
      $('ac-ad-nuevo').open = true;
      $('ac-ad-nuevo').scrollIntoView({ block: 'start' });
    },
    async abrir() {
      if (cargado) return listar();
      try {
        defaults = (await api('/acuerdos/defaults')).defaults;
        pintarFormulario();
        cargado = true;
        await listar();
      } catch (err) {
        raiz.insertAdjacentHTML('afterbegin', `<p class="ac-ad-estado is-error">${esc(err.message)}</p>`);
      }
    },
  };
}
