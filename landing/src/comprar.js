import './styles.css';
import './pixel.js';
import { evento, obtenerVisitanteId } from './visita.js';
import { trackEvent } from './pixel.js';
import { gaEvent, obtenerGaIds } from './analytics.js';
import { obtenerPapVisitorId } from './pap.js';
import { applyBrand } from './brand.js';
import { initFaqAccordion } from './faq.js';
import { BRAND_ICONS } from './brand-icons.js';

// Ambos flujos (comprar.html presencial y pedido.html online) comparten el
// mismo carrito: el comprador elige un primer producto (función+modelo) y,
// en un paso aparte, se le pregunta si quiere sumar más — ahí aparece un
// mini formulario tipo carrito (función+modelo+cantidad) para agregar
// cuantos quiera, en la misma compra/pago.
// En ambos casos el destino (a dónde redirige el NFC) NO se pide acá — se
// configura después, desde el panel del comprador, una vez que pagó.
const isPresencial = document.body.dataset.flow === 'presencial';
// pedidoFullCatalogo.html: catálogo completo, sin restricciones — todas las
// funciones y los tres modelos habilitados.
const isFullCatalogo = document.body.dataset.flow === 'full';
// pedido.html: mismo wizard función→modelo que el catálogo completo, pero
// limitado a lo que hoy se puede vender de verdad (ver FUNCIONES_DISPONIBLES /
// MODELOS_DISPONIBLES más abajo).
const isLimitado = document.body.dataset.flow === 'limitado';
// Ambos usan el paso 0 (función) + paso 1 (modelo) en vez del combo único.
const tieneWizardModelo = isFullCatalogo || isLimitado;

applyBrand(isPresencial ? 'Comprá tu producto' : isFullCatalogo ? 'Pedí tu producto' : 'Pedí tu llavero');
initFaqAccordion();

// Atribuye esta visita al sticker "NextTap oficial" del vendedor, si vino con
// el link presencial (?s=<token opaco>) — solo aplica en comprar.html.
// El token se guarda en sessionStorage con timestamp: si el comprador navega
// un rato sin el parámetro en la URL (ej. vuelve del checkout), la atribución
// sigue en pie mientras no pase el TTL; pasado ese tiempo se pierde a propósito
// para no atribuirle la venta a un vendedor con el que ya no está el comprador.
const VENDOR_TOKEN_TTL_MS = 25 * 60_000;
const VENDOR_TOKEN_KEY = 'nexttap_vendedor_token';

function readVendorToken() {
  const params = new URLSearchParams(window.location.search);
  // ?s= es el link nuevo (token opaco); ?ref= es el link viejo (codigo_ref
  // legible) — se acepta como fallback TEMPORAL mientras se reimprimen los
  // stickers ya repartidos. Sacar el fallback a ?ref= una vez reimpresos todos.
  const fromUrl = params.get('s') || params.get('ref');
  if (fromUrl) {
    sessionStorage.setItem(VENDOR_TOKEN_KEY, JSON.stringify({ token: fromUrl, ts: Date.now() }));
    return fromUrl;
  }
  try {
    const saved = JSON.parse(sessionStorage.getItem(VENDOR_TOKEN_KEY) || 'null');
    if (saved && Date.now() - saved.ts < VENDOR_TOKEN_TTL_MS) return saved.token;
  } catch {
    // sessionStorage corrupto/inaccesible — se ignora, sigue sin atribución
  }
  return null;
}

const vendorToken = readVendorToken();
const refKicker = document.getElementById('buy-ref-kicker');

const PAY_STEP = 6;
// Los pasos "función" y "modelo" viejos se fusionaron en un paso 1 único que
// muestra combos (modelo+función) como opciones, y el paso "carrito" se sacó:
// la cantidad se elige en el mismo paso 1. Asumen todos el modelo llavero.
// pedidoFullCatalogo.html suma un paso 0 antes, para elegir el modelo
// (llavero/tarjeta/placa) — recién ahí el paso 1 arma los combos con ese modelo.
// El paso 5 (envío a domicilio) se suma sólo en el flujo online y sólo si el
// backend tiene Enviopack configurado (lo dice /auth/config).
let STEP_SEQUENCE = tieneWizardModelo ? [0, 1, 3, 4, PAY_STEP] : [1, 3, 4, PAY_STEP];

// Mismo patrón que mi-panel.js: en local pasa por el proxy de Vite, en producción
// apunta a la URL pública de la API (Render).
const API_BASE = import.meta.env.VITE_API_BASE || '';

async function api(path, options = {}) {
  const res = await fetch(`${API_BASE}/api${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Error de conexión con el servidor.');
  return data;
}

const FUNCTIONS = [
  { id: 'whatsapp', icon: BRAND_ICONS.whatsapp, label: 'WhatsApp', desc: 'Abre un chat directo' },
  { id: 'instagram', icon: BRAND_ICONS.instagram, label: 'Instagram', desc: 'Lleva a tu perfil' },
  { id: 'menu', icon: BRAND_ICONS.menu, label: 'Menú', desc: 'Tu carta digital' },
  { id: 'review', icon: BRAND_ICONS.googleMaps, label: 'Reseña', desc: 'Sumá reseñas en Google' },
  { id: 'web', icon: BRAND_ICONS.web, label: 'Web propia', desc: 'Tu sitio' },
  { id: 'agenda', icon: BRAND_ICONS.googleCalendar, label: 'Agenda', desc: 'Reservas y turnos' },
  { id: 'alias', icon: BRAND_ICONS.alias, label: 'Datos de Transferencia', desc: 'Mostrá tus datos para transferir' },
];

// Imagen del modelo según la función elegida en el paso anterior: con
// WhatsApp se ven todos los modelos con el logo de WhatsApp, con Instagram
// todos de Instagram, y así con cualquier función nueva. Para sumar una basta
// con dejar el archivo en /images/modelos/<función>-<modelo>.png (ej.
// menu-placa.png), sin tocar código. Si no existe, el onerror cae a la
// imagen genérica del modelo (MODELS[].img).
function modeloIcon(model, funcId) {
  if (!model) return '';
  const generica = model.img;
  if (!funcId) return `<img src="${generica}" alt="${model.label}" loading="lazy">`;
  return `<img src="/images/modelos/${funcId}-${model.id}.png" alt="${model.label}" loading="lazy"`
    + ` onerror="this.onerror=null; this.src='${generica}'">`;
}

const MODELS = [
  { id: 'llavero', label: 'Llavero', desc: 'Para llevar con vos', price: 8500, img: '/images/modelo-llavero.png' },
  { id: 'tarjeta', label: 'Stand', desc: 'Para dejar en el mostrador', price: 7500, img: '/images/modelo-tarjeta.png' },
  { id: 'placa', label: 'Placa', desc: 'Para pegar en la pared', price: 11000, img: '/images/modelo-placa.png' },
];

// Precio real por modelo (mismo para cualquier función), cargado desde el
// panel de Admin (ver /api/public/precios). Hasta que resuelva, usamos el
// price de MODELS como fallback.
let PRECIOS_MAP = {};
function getPrecio(modeloId) {
  if (modeloId in PRECIOS_MAP) return PRECIOS_MAP[modeloId];
  return MODELS.find((m) => m.id === modeloId)?.price || 0;
}
api('/public/precios')
  .then((rows) => {
    PRECIOS_MAP = Object.fromEntries(rows.map((r) => [r.modelo, r.precio]));
  })
  .catch(() => {
    // si falla, seguimos con el fallback de MODELS.price
  });

const state = {
  quantities: {}, // comboId -> cantidad elegida (>= 0), una por combo
  cart: [], // se arma al salir del paso 1: un item { functionId, modelId } por unidad
  contacto: '',
  otpVerified: false,
  authToken: null,
  // Envío a domicilio (online). costo/servicio salen de la cotización del backend.
  // gratis = el CP cae en una zona de entrega propia (la lleva el dueño en mano).
  envio: { habilitado: false, costo: null, servicio: null, gratis: false, entregaPropia: null },
  // Función elegida en el paso 0 (solo pedidoFullCatalogo.html).
  selectedFunction: null,
};

// Modelo por defecto del flujo online (a pedido, sin límite de stock): ahí el
// paso 1 ofrece todas las funciones sobre este modelo. En el presencial las
// opciones se reemplazan por los combos reales del vendedor (fetch de stock).
const DEFAULT_MODEL = 'llavero';
const MAX_POR_COMBO = 20;

// Cada opción del paso de combos tiene su propia cantidad y `max` = tope de
// unidades (stock del combo, o 20 online). `displayAs` decide qué se muestra
// en grande en la tarjeta: la función (flujos normales, un modelo fijo) o el
// modelo (pedidoFullCatalogo.html / pedido.html, con la función ya elegida
// en el paso 0).
function comboItem(funcId, modelId, max = MAX_POR_COMBO, displayAs = 'function') {
  const fn = FUNCTIONS.find((f) => f.id === funcId);
  const model = MODELS.find((m) => m.id === modelId);
  const byModel = displayAs === 'model';
  return {
    id: `${modelId}__${funcId}`,
    funcId,
    modelId,
    label: byModel ? (model ? model.label : modelId) : (fn ? fn.label : funcId),
    desc: byModel ? `$${getPrecio(modelId).toLocaleString('es-AR')}` : `${model ? model.label : modelId} NFC`,
    icon: byModel ? modeloIcon(model, funcId) : fn ? fn.icon : '',
    // Tarjeta vertical con la imagen del modelo en grande (ver renderCombos).
    byModel,
    tagline: byModel ? model?.desc || '' : '',
    max: Math.max(1, Math.min(Number(max) || MAX_POR_COMBO, MAX_POR_COMBO)),
  };
}

let comboItems = tieneWizardModelo ? [] : FUNCTIONS.map((f) => comboItem(f.id, DEFAULT_MODEL));

// Paso 0 (pedidoFullCatalogo.html y pedido.html): elegir función antes de ver
// los modelos. Recién con la función elegida, el paso 1 arma los combos
// función fija + cada modelo (llavero/tarjeta/placa — sin "suelto", que solo
// se ofrece armando el pedido a mano).
const MODEL_CHOICES = ['llavero', 'tarjeta', 'placa'];
// pedido.html (isLimitado) todavía no tiene stock impreso de tarjeta/placa: se
// muestran pero deshabilitados (ver renderCombos). pedidoFullCatalogo.html
// muestra el catálogo completo, sin esta restricción. Ajustar acá cuando haya
// stock real de tarjeta/placa.
// Respaldo si falla la consulta de disponibilidad.
const MODELOS_DISPONIBLES = ['llavero', 'tarjeta'];
const FUNCIONES_DISPONIBLES = ['whatsapp', 'instagram'];
// Disponibilidad real (GET /public/disponibilidad) para pedido.html: Map
// "modelo__funcion" -> unidades en stock. null = todavía no cargó (o falló) y
// se usan las listas de respaldo de arriba.
let disponibilidad = null;
const stockDe = (modelId, funcId) => disponibilidad?.get(`${modelId}__${funcId}`) || 0;
const funcionDisponible = (funcId) => disponibilidad
  ? MODEL_CHOICES.some((m) => stockDe(m, funcId) > 0)
  : FUNCIONES_DISPONIBLES.includes(funcId);
const modeloDisponible = (modelId, funcId) => disponibilidad
  ? stockDe(modelId, funcId) > 0
  : MODELOS_DISPONIBLES.includes(modelId);
if (isLimitado) {
  fetch('/api/public/disponibilidad')
    .then((r) => (r.ok ? r.json() : Promise.reject()))
    .then((data) => {
      disponibilidad = new Map((data.combos || []).map((c) => [`${c.modelo}__${c.funcion}`, c.cantidad]));
      renderFuncOptions();
      if (state.selectedFunction) {
        const f = state.selectedFunction;
        state.selectedFunction = null;
        selectFunction(f);
      }
    })
    .catch(() => {});
}
const funcOptions = document.getElementById('func-options');

function renderFuncOptions() {
  if (!funcOptions) return;
  funcOptions.innerHTML = '';
  FUNCTIONS.forEach((fn) => {
    // Igual que los modelos sin stock en renderCombos: en pedido.html (isLimitado)
    // las funciones que todavía no se pueden cargar se VEN (mismo catálogo que
    // pedidoFullCatalogo.html) pero deshabilitadas, no ocultas.
    const disponible = !isLimitado || funcionDisponible(fn.id);
    if (!disponible) {
      const card = document.createElement('div');
      card.className = 'option-card is-disabled';
      card.dataset.id = fn.id;
      card.innerHTML = `
        <div class="option-text">
          <div class="option-label">${fn.label}</div>
          <div class="option-desc">Por ahora no disponible</div>
        </div>
        ${fn.icon ? `<div class="option-icon">${fn.icon}</div>` : ''}
      `;
      funcOptions.appendChild(card);
      return;
    }
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'option-card' + (state.selectedFunction === fn.id ? ' is-selected' : '');
    card.dataset.id = fn.id;
    card.innerHTML = `
      <div class="option-text">
        <div class="option-label">${fn.label}</div>
        <div class="option-desc">${fn.desc}</div>
      </div>
      ${fn.icon ? `<div class="option-icon">${fn.icon}</div>` : ''}
    `;
    card.addEventListener('click', () => selectFunction(fn.id));
    funcOptions.appendChild(card);
  });
}

// Combos de todas las funciones que se tocaron en el paso 0 (id -> combo), para
// armar el carrito con lo elegido en cada una.
const combosVistos = new Map();

function selectFunction(funcId) {
  if (state.selectedFunction === funcId) return;
  state.selectedFunction = funcId;
  // Las cantidades NO se borran al cambiar de función: se puede armar un mismo
  // pedido con varias (ej. un llavero de Instagram + uno de WhatsApp). Los ids
  // de combo incluyen la función, así que no se pisan.
  comboItems = MODEL_CHOICES.map((modelId) => ({
    ...comboItem(funcId, modelId, isLimitado && disponibilidad ? stockDe(modelId, funcId) : MAX_POR_COMBO, 'model'),
    disponible: !isLimitado || modeloDisponible(modelId, funcId),
  }));
  comboItems.forEach((c) => combosVistos.set(c.id, c));
  renderFuncOptions();
  renderCombos();
  updateNextButton();
}
if (tieneWizardModelo) renderFuncOptions();

// Promo del link presencial (?s=<token de promo>), si aplica: { slug, nombre,
// unidadesPack }. La trae /public/vendedores/:ref/stock. null = venta estándar.
let promo = null;

const comboOptions = document.getElementById('combo-options');
const promoNote = document.getElementById('promo-note');
const carritoNote = document.getElementById('carrito-note');

function totalUnidades() {
  return Object.values(state.quantities).reduce((s, n) => s + (n || 0), 0);
}

// Aviso del paso 1 cuando entraste por un link de promo: cuánto falta para el
// pack (el mínimo real lo valida el server en POST /api/ventas).
function renderPromoNote() {
  if (!promoNote) return;
  if (!promo) {
    promoNote.hidden = true;
    return;
  }
  const faltan = promo.unidadesPack - totalUnidades();
  promoNote.hidden = false;
  if (faltan <= 0) {
    promoNote.className = 'wizard-step-note is-ok';
    promoNote.textContent = `✓ Descuento ${promo.nombre} aplicado.`;
  } else {
    promoNote.className = 'wizard-step-note is-warn';
    promoNote.textContent =
      totalUnidades() === 0
        ? `Entraste con un link ${promo.nombre}: elegí al menos ${promo.unidadesPack} unidades para el descuento.`
        : `Sumá ${faltan} más para el ${promo.nombre}.`;
  }
}

let cambioSeleccion = null;

function setQty(item, n) {
  const q = Math.max(0, Math.min(n, item.max));
  // Las tarjetas se re-renderizan en cada clic, así que el pulso de selección
  // (CSS .is-entrando / .is-saliendo) se dispara solo cuando cambia de 0 a >0
  // o al revés, no en cada + de una que ya estaba elegida.
  const antes = state.quantities[item.id] || 0;
  cambioSeleccion = antes === 0 && q > 0 ? { id: item.id, clase: 'is-entrando' }
    : antes > 0 && q === 0 ? { id: item.id, clase: 'is-saliendo' }
      : null;
  if (q === 0) delete state.quantities[item.id];
  else state.quantities[item.id] = q;
  renderCombos();
  updateNextButton();
}

function renderCombos() {
  comboOptions.innerHTML = '';
  if (!comboItems.length) {
    comboOptions.innerHTML = tieneWizardModelo
      ? '<p class="modal-status">Elegí primero una función.</p>'
      : '<p class="modal-status is-error">Este vendedor no tiene stock disponible en este momento.</p>';
    return;
  }
  comboItems.forEach((item) => {
    if (item.byModel) {
      renderModeloCard(item);
      return;
    }
    // Modelo sin stock hoy (ver MODELOS_DISPONIBLES): se muestra para que se
    // vea el catálogo completo, pero sin stepper — no se puede elegir.
    if (item.disponible === false) {
      const card = document.createElement('div');
      card.className = 'option-card combo-card is-disabled';
      card.dataset.id = item.id;
      card.innerHTML = `
        <div class="option-text">
          <div class="option-label">${item.label}</div>
          <div class="option-desc">Por ahora no disponible</div>
        </div>
        <div class="combo-right">
          ${item.icon ? `<div class="option-icon">${item.icon}</div>` : ''}
        </div>
      `;
      comboOptions.appendChild(card);
      return;
    }
    const qty = state.quantities[item.id] || 0;
    const card = document.createElement('div');
    card.className = 'option-card combo-card' + (qty > 0 ? ' is-selected' : '');
    card.dataset.id = item.id;
    card.innerHTML = `
      <div class="option-text">
        <div class="option-label">${item.label}</div>
        <div class="option-desc">${item.desc}</div>
      </div>
      <div class="combo-right">
        ${item.icon ? `<div class="option-icon">${item.icon}</div>` : ''}
        <div class="combo-stepper">
          <button type="button" class="combo-minus" aria-label="Restar"${qty === 0 ? ' disabled' : ''}>−</button>
          <span class="combo-qty">${qty}</span>
          <button type="button" class="combo-plus" aria-label="Sumar"${qty >= item.max ? ' disabled' : ''}>+</button>
        </div>
      </div>
    `;
    card.querySelector('.combo-minus').addEventListener('click', () => setQty(item, qty - 1));
    card.querySelector('.combo-plus').addEventListener('click', () => setQty(item, qty + 1));
    comboOptions.appendChild(card);
  });
  renderPromoNote();
  renderCarritoNote();
  cambioSeleccion = null;
}

// Tarjeta del modelo (pedido.html / pedidoFullCatalogo.html): la imagen va en
// grande sobre un "escenario" oscuro hecho en CSS, así el PNG con fondo
// transparente se adapta solo al negro de la página.
function renderModeloCard(item) {
  const disponible = item.disponible !== false;
  const qty = state.quantities[item.id] || 0;
  const card = document.createElement('div');
  card.className = 'option-card combo-card modelo-card'
    + (qty > 0 ? ' is-selected' : '')
    + (disponible ? '' : ' is-disabled')
    + (cambioSeleccion?.id === item.id ? ` ${cambioSeleccion.clase}` : '');
  card.dataset.id = item.id;
  card.innerHTML = `
    <div class="modelo-stage">${item.icon || ''}</div>
    <div class="modelo-body">
      <div class="option-text">
        <div class="option-label">${item.label}</div>
        ${item.tagline ? `<div class="modelo-tagline">${item.tagline}</div>` : ''}
      </div>
      <div class="modelo-foot">
      <div class="option-desc">${disponible ? item.desc : 'Por ahora no disponible'}</div>
      ${disponible ? `
      <div class="combo-stepper">
        <button type="button" class="combo-minus" aria-label="Restar"${qty === 0 ? ' disabled' : ''}>−</button>
        <span class="combo-qty">${qty}</span>
        <button type="button" class="combo-plus" aria-label="Sumar"${qty >= item.max ? ' disabled' : ''}>+</button>
      </div>` : ''}
      </div>
    </div>
  `;
  if (disponible) {
    card.querySelector('.combo-minus').addEventListener('click', () => setQty(item, qty - 1));
    card.querySelector('.combo-plus').addEventListener('click', () => setQty(item, qty + 1));
  }
  comboOptions.appendChild(card);
}
renderCombos();

// Arma el carrito con las cantidades de cada combo del paso 1. Se llama al salir
// del paso 1, así volver atrás y cambiar rehace todo.
function syncCartFromStep1() {
  state.cart = [];
  const todos = new Map([...combosVistos, ...comboItems.map((c) => [c.id, c])]);
  Object.entries(state.quantities).forEach(([id, n]) => {
    const item = todos.get(id);
    if (!item) return;
    for (let i = 0; i < n; i++) state.cart.push({ functionId: item.funcId, modelId: item.modelId });
  });
}

// Aviso del paso 1 cuando ya hay unidades: resume el pedido y recuerda que se
// puede sumar otra función volviendo al paso 0.
function renderCarritoNote() {
  if (!carritoNote) return;
  const todos = new Map([...combosVistos, ...comboItems.map((c) => [c.id, c])]);
  const partes = Object.entries(state.quantities)
    .filter(([, n]) => n > 0)
    .map(([id, n]) => {
      const it = todos.get(id);
      const fn = it && FUNCTIONS.find((f) => f.id === it.funcId);
      return it ? `${n} × ${it.label} ${fn ? fn.label : it.funcId}` : null;
    })
    .filter(Boolean);
  carritoNote.hidden = partes.length === 0;
  carritoNote.className = 'wizard-step-note is-ok';
  carritoNote.textContent = `En tu pedido: ${partes.join(' + ')}. ¿Querés otra función? Volvé atrás, elegila y se suma.`;
}

// Venta presencial: el vendedor solo tiene consigo los impresos 3D (con su NFC
// ya adentro) que el admin le cargó a él — el comprador solo puede elegir un
// combo (modelo+función) que ese vendedor tenga físicamente en mano.
if (isPresencial && vendorToken) {
  // Hasta que responda el stock del vendedor, no mostramos el catálogo completo
  // (sería dejar elegir la función). Arrancamos vacío.
  comboItems = [];
  renderCombos();
  api(`/public/vendedores/${vendorToken}/stock`)
    .then((data) => {
      refKicker.textContent = `Recomendado por ${data.vendedor}`;
      promo = data.promo || null;
      // La función la fija el admin: en presencial solo se ofrecen los combos
      // que el vendedor tiene con función asignada. Si tiene stock pero sin
      // función cargada, NO se ofrece nada (que la cargue en Admin) — nunca se
      // deja que el comprador elija la función.
      const combos = (data.combos || []).filter((c) => c.cantidad > 0 && c.funcion && c.modelo !== 'suelto');
      comboItems = combos.map((c) => comboItem(c.funcion, c.modelo, c.cantidad));
      renderCombos();
      updateNextButton();
    })
    .catch(() => {
      // Si falla la consulta, quedamos sin combos (mejor "no disponible" que
      // dejar elegir la función). renderCombos ya muestra el aviso.
      comboItems = [];
      renderCombos();
      updateNextButton();
    });
}

// Link de promo online (pedido.html?promo=<token>), sin vendedor detrás —
// independiente del flujo presencial de arriba. Token inválido o vencido =
// sigue como venta estándar (no rompe la compra).
const promoToken = new URLSearchParams(window.location.search).get('promo') || '';
if (!isPresencial && promoToken) {
  api(`/public/promo/${promoToken}`)
    .then((data) => {
      promo = data.promo || null;
      renderPromoNote();
    })
    .catch(() => {});
}

const modal = document.getElementById('wizard-modal');
const startButton = document.getElementById('start-wizard');
const closeButton = document.getElementById('wizard-close');
const backButton = document.getElementById('wizard-back');
const nextButton = document.getElementById('wizard-next');
const payButton = document.getElementById('wizard-pay');
const doneButton = document.getElementById('wizard-done');
const wizardNav = document.getElementById('wizard-nav');
const progressEl = document.getElementById('wizard-progress');
const steps = [...document.querySelectorAll('.wizard-step')];
const tycCheckbox = document.getElementById('wizard-tyc');
const whatsappInput = document.getElementById('wizard-whatsapp');
const verifTitleEl = document.getElementById('verif-title');
const verifLabelEl = document.getElementById('verif-label');
const sendOtpButton = document.getElementById('send-otp');

// Canal de verificación activo (email / whatsapp / ...). Lo define el backend;
// acá solo adaptamos los textos y el tipo de input. Fallback razonable por si
// /auth/config no responde.
const verif = { canal: 'email', nombre: 'email', tipoInput: 'email', placeholder: 'vos@ejemplo.com' };
api('/auth/config')
  .then((cfg) => {
    if (cfg?.verificacion) {
      Object.assign(verif, cfg.verificacion);
      whatsappInput.type = verif.tipoInput;
      whatsappInput.placeholder = verif.placeholder;
      if (verifTitleEl) verifTitleEl.textContent = `Validá tu ${verif.nombre}`;
      if (verifLabelEl) verifLabelEl.textContent = `Tu ${verif.nombre}`;
      sendOtpButton.textContent = `📲 Enviar código por ${verif.nombre}`;
    }
    // Envío a domicilio: sólo online y sólo si el backend lo tiene habilitado.
    if (!isPresencial && cfg?.envio?.habilitado) {
      state.envio.habilitado = true;
      initEnvioStep(cfg.envio.provincias || []);
      mostrarZonasGratis(cfg.envio.entregaPropia?.zonas || []);
      STEP_SEQUENCE = tieneWizardModelo ? [0, 1, 5, 3, 4, PAY_STEP] : [1, 5, 3, 4, PAY_STEP];
      renderProgressDots();
    }
  })
  .catch(() => {});
const otpCodeField = document.getElementById('otp-code-field');
const otpInput = document.getElementById('wizard-otp');
const confirmOtpButton = document.getElementById('confirm-otp');
const otpStatus = document.getElementById('otp-status');
const summaryBox = document.getElementById('wizard-summary');
const successSummary = document.getElementById('wizard-success-summary');

let dots = [];
function renderProgressDots() {
  progressEl.innerHTML = STEP_SEQUENCE.map(() => '<span class="wizard-dot"></span>').join('');
  dots = [...progressEl.querySelectorAll('.wizard-dot')];
}
renderProgressDots();

let currentStep = STEP_SEQUENCE[0];

// Nombre legible de cada paso, para el registro del recorrido (visita.js).
const NOMBRE_PASO = { 0: 'funcion', 1: 'modelo', 3: 'tyc', 4: 'contacto', 5: 'envio', [PAY_STEP]: 'pago' };

function showStep(step) {
  currentStep = step;
  const seqIndex = STEP_SEQUENCE.indexOf(step);
  if (step !== 'success') {
    evento('wizard_paso', { paso: NOMBRE_PASO[step] || String(step), orden: seqIndex + 1, total: STEP_SEQUENCE.length });
  }

  steps.forEach((el) => el.classList.toggle('is-active', el.dataset.step === String(step)));
  dots.forEach((dot, i) => {
    dot.classList.toggle('is-active', i === seqIndex);
    dot.classList.toggle('is-done', i < seqIndex || step === 'success');
  });

  const activeStepEl = steps.find((el) => el.dataset.step === String(step));
  const kickerEl = activeStepEl?.querySelector('.step-kicker');
  if (kickerEl) kickerEl.textContent = `Paso ${seqIndex + 1} de ${STEP_SEQUENCE.length}`;

  const isFormStep = step !== PAY_STEP && step !== 'success';
  wizardNav.hidden = !isFormStep;
  backButton.disabled = seqIndex <= 0;

  if (step === PAY_STEP) {
    renderSummary();
  }
  updateNextButton();
}

function updateNextButton() {
  if (currentStep === 0) nextButton.disabled = !state.selectedFunction;
  else if (currentStep === 1) {
    const total = totalUnidades();
    // Con link de promo, no se puede avanzar sin llegar al pack (el server
    // igual lo rechazaría con 400).
    nextButton.disabled = total === 0 || (promo && total < promo.unidadesPack);
  }
  else if (currentStep === 5) nextButton.disabled = !envioListo();
  else if (currentStep === 3) nextButton.disabled = !tycCheckbox.checked;
  else if (currentStep === 4) nextButton.disabled = !state.otpVerified;
  else nextButton.disabled = false;
}

tycCheckbox.addEventListener('change', updateNextButton);
whatsappInput.addEventListener('input', () => {
  sendOtpButton.disabled = !whatsappInput.value.trim();
});

sendOtpButton.addEventListener('click', async () => {
  const destino = whatsappInput.value.trim();
  if (!destino) return;
  sendOtpButton.disabled = true;
  try {
    const data = await api('/auth/otp/request', { method: 'POST', body: JSON.stringify({ destino }) });
    otpCodeField.hidden = false;
    otpStatus.className = 'modal-status';
    otpStatus.textContent = data.debug_otp
      ? `Código autocompletado (demo, no hay ${verif.nombre} real conectado).`
      : 'Código enviado.';
    if (data.debug_otp) otpInput.value = data.debug_otp;
    sendOtpButton.textContent = '📲 Reenviar código';
  } catch (err) {
    otpStatus.className = 'modal-status is-error';
    otpStatus.textContent = err.message;
  } finally {
    sendOtpButton.disabled = false;
  }
});

confirmOtpButton.addEventListener('click', async () => {
  const destino = whatsappInput.value.trim();
  const code = otpInput.value.trim();
  if (!code) {
    otpStatus.textContent = 'Ingresá el código.';
    otpStatus.className = 'modal-status is-error';
    return;
  }
  confirmOtpButton.disabled = true;
  try {
    const data = await api('/auth/otp/verify', { method: 'POST', body: JSON.stringify({ destino, code }) });
    state.otpVerified = true;
    state.authToken = data.token;
    evento('contacto_verificado');
    sessionStorage.setItem('tap_panel_token', data.token);
    otpStatus.textContent = '✓ Verificado.';
    otpStatus.className = 'modal-status is-success';
    whatsappInput.disabled = true;
    sendOtpButton.disabled = true;
    otpInput.disabled = true;
    updateNextButton();
    // Confirmado el código, avanza solo al siguiente paso — no hace falta
    // que el usuario toque "Siguiente" a mano.
    const i = STEP_SEQUENCE.indexOf(currentStep);
    if (i < STEP_SEQUENCE.length - 1) showStep(STEP_SEQUENCE[i + 1]);
  } catch (err) {
    otpStatus.textContent = err.message;
    otpStatus.className = 'modal-status is-error';
    confirmOtpButton.disabled = false;
    updateNextButton();
  }
});

// --- Paso 5: envío a domicilio (sólo online, sólo con Enviopack habilitado) ---
const envioEls = {};

function initEnvioStep(provincias) {
  const ids = ['provincia', 'cp', 'calcular', 'localidad', 'calle', 'numero', 'piso', 'depto', 'referencia', 'nombre', 'telefono', 'status'];
  ids.forEach((k) => (envioEls[k] = document.getElementById(`envio-${k}`)));
  if (!envioEls.provincia) return;
  envioEls.propia = document.getElementById('envio-propia');
  envioEls.aceptaReenvio = document.getElementById('envio-acepta-reenvio');
  envioEls.propiaDias = document.getElementById('envio-propia-dias');
  envioEls.propiaDeposito = document.getElementById('envio-propia-deposito');
  envioEls.aceptaReenvio?.addEventListener('change', updateNextButton);

  envioEls.provincia.innerHTML =
    '<option value="">Elegí tu provincia</option>' +
    provincias.map((p) => `<option value="${p.id}">${p.nombre}</option>`).join('');

  // El costo se calcula recién cuando el comprador toca "Calcular envío" — no
  // solo apenas hay provincia + CP. Cualquier cambio en esos dos invalida una
  // cotización anterior (si cambió el destino, el precio viejo ya no vale) y
  // "Siguiente" vuelve a bloquearse hasta recalcular.
  const invalidarCotizacion = () => {
    state.envio.costo = null;
    state.envio.servicio = null;
    resetEntregaPropia();
    envioEls.status.textContent = '';
    envioEls.status.className = 'modal-status';
    envioEls.calcular.disabled = !(envioEls.provincia.value && /^\d{4}$/.test(envioEls.cp.value.trim()));
    updateNextButton();
  };
  envioEls.provincia.addEventListener('change', invalidarCotizacion);
  envioEls.cp.addEventListener('input', () => {
    // El CP argentino "viejo" (el que pide Enviopack acá) son 4 números sin
    // letras — se ven CP nuevos con letra (ej. "B1824ABC") en direcciones
    // reales, así que filtramos cualquier no-dígito antes de que llegue a
    // romper la cotización.
    const soloDigitos = envioEls.cp.value.replace(/\D/g, '').slice(0, 4);
    if (soloDigitos !== envioEls.cp.value) envioEls.cp.value = soloDigitos;
    invalidarCotizacion();
  });
  envioEls.calcular.addEventListener('click', cotizarEnvio);
  ['localidad', 'calle', 'numero', 'nombre', 'telefono'].forEach((k) =>
    envioEls[k].addEventListener('input', updateNextButton)
  );
}

// Cartel fijo arriba del wizard con las zonas de envío gratis ("A, B y C").
// Los nombres vienen del backend, así que sumar una zona no toca el front.
function mostrarZonasGratis(zonas) {
  const el = document.getElementById('wizard-envio-gratis');
  if (!el || !zonas.length) return;
  const lista = zonas.length > 1 ? `${zonas.slice(0, -1).join(', ')} y ${zonas[zonas.length - 1]}` : zonas[0];
  // textContent para el listado: son nombres de la base, no HTML.
  el.textContent = '';
  el.append('🚚 ', Object.assign(document.createElement('b'), { textContent: 'Envío gratis' }), ` en ${lista}.`);
  el.hidden = false;
}

// Oculta el bloque de "envío gratis, lo llevamos nosotros" y destilda la casilla:
// si cambió el destino, la aceptación anterior ya no vale.
function resetEntregaPropia() {
  state.envio.gratis = false;
  if (envioEls.propia) envioEls.propia.hidden = true;
  if (envioEls.aceptaReenvio) envioEls.aceptaReenvio.checked = false;
}

async function cotizarEnvio() {
  const provincia = envioEls.provincia.value;
  const cp = envioEls.cp.value.trim();
  if (!provincia || !/^\d{4}$/.test(cp)) return; // el botón ya está deshabilitado en ese caso
  envioEls.calcular.disabled = true;
  envioEls.status.className = 'modal-status';
  envioEls.status.textContent = 'Calculando el costo de envío...';
  try {
    const q = await api(`/public/envio/cotizar?provincia=${encodeURIComponent(provincia)}&cp=${cp}`);
    state.envio.costo = q.costo;
    state.envio.servicio = q.servicio;
    if (q.gratis) {
      // Entrega propia: gratis, la lleva el dueño. Hay que aceptar la regla del
      // reenvío (casilla) antes de poder avanzar.
      state.envio.gratis = true;
      state.envio.entregaPropia = { plazoDiasHabiles: q.plazoDiasHabiles, diasDeposito: q.diasDeposito };
      if (envioEls.propiaDias) envioEls.propiaDias.textContent = q.plazoDiasHabiles;
      if (envioEls.propiaDeposito) envioEls.propiaDeposito.textContent = q.diasDeposito;
      if (envioEls.propia) envioEls.propia.hidden = false;
      envioEls.status.className = 'modal-status is-success';
      envioEls.status.textContent = `¡Envío gratis a ${q.zona}!`;
      envioEls.calcular.disabled = false;
      updateNextButton();
      return;
    }
    resetEntregaPropia();
    const dias = q.horasEntrega ? ` · llega en ~${Math.ceil(q.horasEntrega / 24)} días hábiles` : '';
    envioEls.status.className = 'modal-status is-success';
    envioEls.status.textContent = `Envío: $${q.costo.toLocaleString('es-AR')}${dias}`;
  } catch (err) {
    state.envio.costo = null;
    envioEls.status.className = 'modal-status is-error';
    envioEls.status.textContent = err.message;
  }
  envioEls.calcular.disabled = false;
  updateNextButton();
}

function getEnvioFields() {
  return {
    provincia: envioEls.provincia.value,
    cp: envioEls.cp.value.trim(),
    localidad: envioEls.localidad.value.trim(),
    calle: envioEls.calle.value.trim(),
    numero: envioEls.numero.value.trim(),
    piso: envioEls.piso.value.trim(),
    depto: envioEls.depto.value.trim(),
    referencia: envioEls.referencia.value.trim(),
    destNombre: envioEls.nombre.value.trim(),
    destTelefono: envioEls.telefono.value.trim(),
    aceptaReenvio: Boolean(state.envio.gratis && envioEls.aceptaReenvio?.checked),
  };
}

// El paso 5 está listo cuando hay cotización vigente y los campos obligatorios.
function envioListo() {
  if (!state.envio.habilitado) return true;
  if (state.envio.costo == null) return false;
  if (state.envio.gratis && !envioEls.aceptaReenvio?.checked) return false;
  const f = getEnvioFields();
  return Boolean(f.provincia && /^\d{4}$/.test(f.cp) && f.localidad && f.calle && f.numero && f.destNombre && f.destTelefono);
}

// GA4 (ecommerce): el carrito agrupado como `items`, con el precio que ve el
// comprador. El value de cada evento es items + envío cotizado. El purchase
// no sale de acá: lo manda el webhook (server/ga4.js), que ve todas las ventas.
function gaCarrito() {
  const items = [];
  state.cart.forEach((c) => {
    const id = `${c.modelId}__${c.functionId}`;
    const it = items.find((x) => x.item_id === id);
    if (it) {
      it.quantity += 1;
      return;
    }
    // Mismo item_name que el purchase del server (server/ga4.js), así GA no
    // ve dos productos distintos.
    items.push({
      item_id: id,
      item_name: `${c.modelId} · ${c.functionId}`,
      item_category: c.modelId,
      item_variant: c.functionId,
      price: getPrecio(c.modelId),
      quantity: 1,
    });
  });
  const shipping = state.envio.habilitado && state.envio.costo ? state.envio.costo : 0;
  const value = items.reduce((sum, it) => sum + it.price * it.quantity, 0) + shipping;
  return { currency: 'ARS', value, items, ...(shipping && { shipping }) };
}

// Código promocional aplicado en el último paso ({ codigo, descuento, unidades }).
// Es solo vista: el server lo vuelve a validar y calcular al crear la venta.
let codigoAplicado = null;
const codigoEls = {
  input: document.getElementById('codigo-input'),
  aplicar: document.getElementById('codigo-aplicar'),
  status: document.getElementById('codigo-status'),
};

function resetCodigo() {
  codigoAplicado = null;
  if (!codigoEls.input) return;
  codigoEls.input.value = (new URLSearchParams(window.location.search).get('codigo') || '').trim();
  codigoEls.status.textContent = '';
  codigoEls.status.className = 'modal-status';
}

codigoEls.aplicar?.addEventListener('click', async () => {
  const codigo = codigoEls.input.value.trim();
  if (!codigo) return;
  codigoEls.aplicar.disabled = true;
  try {
    const items = state.cart.map((item) => ({ modelo: item.modelId }));
    const r = await api('/codigos-promo/validar', {
      method: 'POST',
      headers: { Authorization: `Bearer ${state.authToken}` },
      body: JSON.stringify({ codigo, items }),
    });
    codigoAplicado = { codigo: r.codigo, descuento: r.descuento, unidades: state.cart.length };
    codigoEls.status.textContent = `✓ Código ${r.codigo} aplicado.`;
    codigoEls.status.className = 'modal-status is-success';
  } catch (err) {
    codigoAplicado = null;
    codigoEls.status.textContent = err.message;
    codigoEls.status.className = 'modal-status is-error';
  } finally {
    codigoEls.aplicar.disabled = false;
    renderSummary();
  }
});

function renderSummary() {
  state.contacto = whatsappInput.value.trim();
  // Si cambió el carrito después de aplicar el código, el descuento viejo no vale.
  if (codigoAplicado && codigoAplicado.unidades !== state.cart.length) {
    codigoAplicado = null;
    codigoEls.status.textContent = 'Cambiaste la compra: volvé a aplicar el código.';
    codigoEls.status.className = 'modal-status is-error';
  }

  const totalItems = state.cart.reduce((sum, item) => sum + getPrecio(item.modelId), 0);
  const costoEnvio = state.envio.habilitado && state.envio.costo ? state.envio.costo : 0;
  const descuentoCodigo = codigoAplicado ? codigoAplicado.descuento : 0;
  const total = totalItems - descuentoCodigo + costoEnvio;
  // El carrito son N unidades del mismo combo (paso 1) — se agrupa para el resumen.
  const groups = [];
  state.cart.forEach((item) => {
    const key = `${item.modelId}__${item.functionId}`;
    const g = groups.find((x) => x.key === key);
    if (g) g.qty += 1;
    else groups.push({ key, ...item, qty: 1 });
  });
  summaryBox.innerHTML = `
    <div class="cart-summary-title">Tu compra (${state.cart.length} unidad${state.cart.length === 1 ? '' : 'es'})</div>
    ${groups
      .map((item) => {
        const fn = FUNCTIONS.find((f) => f.id === item.functionId);
        const model = MODELS.find((m) => m.id === item.modelId);
        const precio = getPrecio(item.modelId);
        return `<div><span class="inline-icon">${fn ? fn.icon : ''}</span> <b>${model.label} · ${fn ? fn.label : item.functionId}</b>${item.qty > 1 ? ` ×${item.qty}` : ''} — $${(precio * item.qty).toLocaleString('es-AR')}</div>`;
      })
      .join('')}
    ${descuentoCodigo ? `<div><span class="inline-icon">🎟️</span> <b>Código ${codigoAplicado.codigo}</b> — −$${descuentoCodigo.toLocaleString('es-AR')}</div>` : ''}
    ${costoEnvio ? `<div><span class="inline-icon">📦</span> <b>Envío a domicilio</b> — $${costoEnvio.toLocaleString('es-AR')}</div>` : ''}
    ${state.envio.habilitado && state.envio.gratis ? `<div><span class="inline-icon">📦</span> <b>Envío gratis</b> — te lo llevamos en mano en hasta ${state.envio.entregaPropia?.plazoDiasHabiles || 7} días hábiles (un solo intento; si no estás, el reenvío por correo lo pagás vos)</div>` : ''}
    <div><b>${verif.nombre}:</b> ${state.contacto}</div>
    <div class="wizard-pay-note">Pagás y ya podés empezar a usar tu NFC. El destino de cada uno (a dónde redirige) lo vas a poder configurar y editar cuando quieras, desde tu panel.</div>
  `;
  payButton.textContent = `Pagar $${total.toLocaleString('es-AR')} y empezar a usar mi NFC`;
  payButton.disabled = state.cart.length === 0;
}

function openWizard() {
  Object.assign(state, {
    quantities: {},
    cart: [],
    contacto: '',
    otpVerified: false,
    selectedFunction: null,
  });
  combosVistos.clear();
  if (tieneWizardModelo) {
    comboItems = [];
    renderFuncOptions();
  }
  renderCombos();
  tycCheckbox.checked = false;
  resetCodigo();
  whatsappInput.value = '';
  whatsappInput.disabled = false;
  sendOtpButton.disabled = true;
  sendOtpButton.textContent = `📲 Enviar código por ${verif.nombre}`;
  otpCodeField.hidden = true;
  otpInput.value = '';
  otpInput.disabled = false;
  confirmOtpButton.disabled = false;
  otpStatus.textContent = '';
  otpStatus.className = 'modal-status';
  state.envio.costo = null;
  state.envio.servicio = null;
  resetEntregaPropia();
  if (envioEls.status) {
    envioEls.status.textContent = '';
    envioEls.status.className = 'modal-status';
  }
  payButton.disabled = false;
  payButton.textContent = 'Pagar';
  evento('wizard_abierto', { flujo: document.body.dataset.flow || null });
  // Click en "comprar online" — distinto de InitiateCheckout (que recién se
  // dispara al confirmar el pago), sirve como métrica líder de intención.
  trackEvent('AddToCart', { content_type: 'product', currency: 'ARS' });
  gaCheckoutIniciado = false;
  showStep(STEP_SEQUENCE[0]);
  modal.classList.add('is-open');
  modal.setAttribute('aria-hidden', 'false');
  document.body.classList.add('modal-open');
}

// begin_checkout sale una vez por apertura del wizard, al salir del paso 1
// (recién ahí hay carrito para mandar items y value).
let gaCheckoutIniciado = false;

function closeWizard() {
  // Cerrar sin haber pagado = abandono, con el paso en que quedó.
  if (modal.classList.contains('is-open') && currentStep !== 'success') {
    evento('wizard_cerrado', { paso: NOMBRE_PASO[currentStep] || String(currentStep) });
  }
  modal.classList.remove('is-open');
  modal.setAttribute('aria-hidden', 'true');
  document.body.classList.remove('modal-open');
}

startButton.addEventListener('click', openWizard);
closeButton.addEventListener('click', closeWizard);
modal.addEventListener('click', (e) => {
  if (e.target === modal) closeWizard();
});

// Los Términos y Condiciones completos se abren en /terminos.html, en otra
// pestaña (una sola fuente; el wizard queda abierto donde estaba).
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (modal.classList.contains('is-open')) closeWizard();
});

nextButton.addEventListener('click', () => {
  if (currentStep === 1) {
    syncCartFromStep1();
    if (!gaCheckoutIniciado && state.cart.length) {
      gaCheckoutIniciado = true;
      gaEvent('begin_checkout', gaCarrito());
    }
  }
  if (currentStep === 5) gaEvent('add_shipping_info', { ...gaCarrito(), shipping_tier: state.envio.servicio || 'domicilio' });
  const i = STEP_SEQUENCE.indexOf(currentStep);
  if (i < STEP_SEQUENCE.length - 1) showStep(STEP_SEQUENCE[i + 1]);
});
backButton.addEventListener('click', () => {
  const i = STEP_SEQUENCE.indexOf(currentStep);
  if (i > 0) showStep(STEP_SEQUENCE[i - 1]);
});

// Cookies que pone el propio pixel de Meta en este dominio — se mandan al
// backend para que el webhook (que no ve el browser del comprador) pueda
// armar el Purchase de Meta CAPI con el mismo contexto que el pixel.
function leerCookie(nombre) {
  const match = document.cookie.match(new RegExp(`(?:^|; )${nombre}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : '';
}

payButton.addEventListener('click', async () => {
  payButton.disabled = true;
  payButton.textContent = 'Redirigiendo a Mercado Pago...';
  try {
    const items = state.cart.map((item) => ({ modelo: item.modelId, destinoTipo: item.functionId, destinoValor: '' }));
    const body = {
      items,
      vendedorToken: vendorToken || '',
      promoToken: promoToken || '',
      codigoPromo: codigoAplicado ? codigoAplicado.codigo : '',
      fbp: leerCookie('_fbp'),
      fbc: leerCookie('_fbc'),
      // Clic de afiliado de Post Affiliate Pro (cookie de src/pap.js).
      papVisitorId: obtenerPapVisitorId(),
      // El server guarda la aceptación con versión, IP y user-agent.
      aceptaTyc: tycCheckbox.checked,
      // Une la venta con el recorrido anónimo (UTM, páginas, pasos).
      visitanteId: await obtenerVisitanteId(),
      // El purchase de GA lo manda el server (server/ga4.js) con estos ids.
      ...(await obtenerGaIds()),
    };
    if (state.envio.habilitado) body.envio = getEnvioFields();
    const data = await api('/ventas', {
      method: 'POST',
      headers: { Authorization: `Bearer ${state.authToken}` },
      body: JSON.stringify(body),
    });
    evento('pago_iniciado', { ventaId: data.ventaId, items: state.cart.length });
    trackEvent('InitiateCheckout', {
      content_type: 'product',
      num_items: state.cart.length,
      currency: 'ARS',
    });
    gaEvent('add_payment_info', { ...gaCarrito(), payment_type: 'Mercado Pago' });
    // Mercado Pago se encarga del cobro real — al volver, back_urls trae ?venta=&pago=.
    window.location.href = data.initPoint;
  } catch (err) {
    payButton.disabled = false;
    payButton.textContent = 'Pagar';
    alert(err.message);
  }
});

doneButton.addEventListener('click', closeWizard);

// Vuelta desde Mercado Pago (back_urls de la preferencia) — el pago en sí ya se
// resolvió allá; acá solo mostramos el resultado. La confirmación real (activar
// el/los sticker/s) la hace el webhook server-to-server, no esta vista.
async function checkReturnFromMercadoPago() {
  const params = new URLSearchParams(window.location.search);
  const ventaId = params.get('venta');
  const pago = params.get('pago');
  if (!ventaId || !pago) return;
  evento('volvio_de_pago', { ventaId: Number(ventaId) || null, pago });

  modal.classList.add('is-open');
  modal.setAttribute('aria-hidden', 'false');
  document.body.classList.add('modal-open');
  wizardNav.hidden = true;
  showStep('success');

  // El título y el check del paso son los de "compra lista"; si el pago no
  // salió, no tienen que decir que el producto ya es suyo.
  const successTitle = successSummary.parentElement.querySelector('h3');
  const successCheck = successSummary.parentElement.querySelector('.wizard-check');
  const marcarFallo = (titulo) => {
    successTitle.textContent = titulo;
    successCheck.textContent = '✕';
  };

  if (pago === 'error') {
    marcarFallo('El pago no se completó');
    successSummary.textContent = 'El pago no se pudo completar. No te cobramos nada — podés intentar de nuevo.';
    return;
  }

  marcarFallo('Confirmando tu pago');
  successCheck.textContent = '…';
  successSummary.textContent = 'Confirmando tu pago con Mercado Pago...';
  // El webhook puede tardar unos segundos más que el redirect del usuario — reintentamos brevemente.
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    try {
      const token = state.authToken || sessionStorage.getItem('tap_panel_token');
      if (!token) break;
      const venta = await api(`/ventas/${ventaId}`, { headers: { Authorization: `Bearer ${token}` } });
      if (venta.estadoPago === 'confirmado') {
        successTitle.textContent = '¡Listo! Tu producto ya es tuyo.';
        successCheck.textContent = '✓';
        // event_id = mismo id que usa el webhook server-side (CAPI) para este
        // pago, así Meta fusiona ambos envíos del mismo Purchase en vez de
        // contarlo dos veces. sessionStorage evita reenviarlo si el usuario
        // recarga esta pantalla de éxito.
        const purchaseFiredKey = `nexttap_purchase_fired_${ventaId}`;
        if (!sessionStorage.getItem(purchaseFiredKey)) {
          trackEvent(
            'Purchase',
            { value: venta.monto, currency: 'ARS', content_type: 'product', num_items: venta.items.length },
            `purchase_${ventaId}`
          );
          try {
            sessionStorage.setItem(purchaseFiredKey, '1');
          } catch {}
        }
        // Guardamos el token para "ver mi compra" sin re-verificar.
        if (venta.tokenComprador) {
          try {
            localStorage.setItem(`tap_compra_${ventaId}`, venta.tokenComprador);
          } catch {}
        }
        if (venta.codigoRetiro) {
          // Venta presencial: NO le damos un ID de unidad para buscar. El
          // vendedor despacha cualquier llavero del combo y lo verifica con
          // este código (ver "Cola de entrega y botón de despacho" en el vault).
          const cola =
            venta.posicionCola && venta.esperandoEntrega
              ? `<div class="wizard-pay-note">Sos el #${venta.posicionCola} de ${venta.esperandoEntrega} en la fila.</div>`
              : '';
          successSummary.innerHTML = `
            <div>¡Pago confirmado! Mostrale este código al vendedor:</div>
            <div class="pickup-code">${venta.codigoRetiro}</div>
            ${cola}
            <div class="wizard-pay-note">El vendedor te va a llamar y entregar tu llavero. Después configurás el destino desde tu panel.</div>
          `;
          setTimeout(() => {
            window.location.href = '/mi-panel.html';
          }, 12000);
          return;
        }
        // Online / sin cola: mostramos el ID de cada sticker ya asignado.
        const detalle = venta.items
          .map((it) => `<div><b>${it.modelo}</b>: tu ID es <code class="pickup-id">${it.stickerCodigo}</code></div>`)
          .join('');
        const cierre = venta.envio?.modo === 'entrega_propia'
          ? `<div class="wizard-pay-note">Te lo llevamos nosotros a ${venta.envio.localidad} (${venta.envio.cp}), sin cargo. Te vamos a escribir por mail para coordinar el día. Mientras tanto, ya podés configurar el destino desde tu panel.</div>`
          : venta.envio
          ? `<div class="wizard-pay-note">Te lo enviamos a ${venta.envio.localidad} (${venta.envio.cp}) por Correo Argentino. Mientras tanto, ya podés configurar el destino desde tu panel.</div>`
          : `<div class="wizard-pay-note">Pedile al vendedor la unidad con este código — ya la tiene marcada para vos. Te llevamos a tu panel para configurar el destino...</div>`;
        successSummary.innerHTML = `
          ${venta.items.length > 1 ? 'Tus productos ya están activos.' : 'Tu producto ya está activo.'}
          ${detalle}
          ${cierre}
        `;
        setTimeout(() => {
          window.location.href = '/mi-panel.html';
        }, 5000);
        return;
      }
      if (venta.estadoPago === 'rechazado') {
        marcarFallo('El pago no se completó');
        successSummary.textContent = 'El pago fue rechazado. No te cobramos nada — podés intentar de nuevo.';
        return;
      }
    } catch {
      break;
    }
  }
  marcarFallo('Pago en revisión');
  successCheck.textContent = '…';
  successSummary.textContent = 'Tu pago está en revisión. Te avisamos por mail apenas se confirme.';
}
checkReturnFromMercadoPago();

// Viniendo de un "Comprar" de la landing (/pedido.html?iniciar=1) el wizard se
// abre directo, sin pasar por el botón "Iniciar". Sacamos el parámetro de la
// URL para que recargar o volver atrás no lo reabra.
(() => {
  const params = new URLSearchParams(window.location.search);
  if (!params.has('iniciar') || params.has('venta')) return;
  params.delete('iniciar');
  const qs = params.toString();
  history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash);
  openWizard();
})();
