import './styles.css';
import './nfc-nativo.js'; // primero: en la APK instala NDEFReader antes de que lo mire el resto
import { applyBrand } from './brand.js';
import { initConsolaB2 } from './consola-b2.js';
import { initNfcGrabar } from './nfc-grabar.js';
import { initWifiGrabar } from './wifi-grabar.js';
import { initConsolaSticker } from './consola-sticker.js';
import { initEdicionForzada } from './edicion-forzada.js';
import { initDespacho } from './despacho.js';
import { modoCeldaHtml, wireModoButtons, MODO_INFO } from './modo-activacion-ui.js';
import { initSorteoAdmin } from './sorteo-admin.js';
import { initOrganizacionesAdmin } from './organizaciones-admin.js';
import { initPapAdmin } from './pap-admin.js';
import { initAcuerdosAdmin } from './acuerdos-admin.js';
import { initContactosAdmin } from './contactos-admin.js';

applyBrand('Admin');

const API_BASE = import.meta.env.VITE_API_BASE || '';
const TOKEN_KEY = 'tap_admin_token';

const getToken = () => sessionStorage.getItem(TOKEN_KEY);
const setToken = (t) => sessionStorage.setItem(TOKEN_KEY, t);
const clearToken = () => sessionStorage.removeItem(TOKEN_KEY);

async function api(path, options = {}) {
  const token = getToken();
  const res = await fetch(`${API_BASE}/api/admin${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !dashboardView.hidden) {
      clearToken();
      showLogin();
      loginStatus.className = 'modal-status is-error';
      loginStatus.textContent = 'Tu sesión expiró — entrá de nuevo.';
    }
    throw new Error(data.error || 'Error de conexión con el servidor.');
  }
  return data;
}

// Descarga binaria autenticada (fotos de contactos, exportación a CSV).
async function apiBlob(path) {
  const token = getToken();
  const res = await fetch(`${API_BASE}/api/admin${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) throw new Error('No se pudo descargar.');
  return res.blob();
}

const loginView = document.getElementById('admin-login-view');
const dashboardView = document.getElementById('admin-dashboard-view');
const passwordInput = document.getElementById('admin-password');
const loginButton = document.getElementById('admin-login-button');
const loginStatus = document.getElementById('admin-login-status');
const logoutButton = document.getElementById('admin-logout-button');

function showLogin() {
  loginView.hidden = false;
  dashboardView.hidden = true;
}

async function showDashboard() {
  loginView.hidden = true;
  dashboardView.hidden = false;
  renderFlow();
  let solapa = 'panel-tab';
  try {
    solapa = sessionStorage.getItem(TAB_KEY) || solapa;
  } catch {
    /* idem */
  }
  if (document.getElementById(solapa)) abrirSolapa(solapa);
  await loadAll();
}

async function loadAll() {
  await loadVendedores();
  await Promise.all([loadStickers(), loadPrecios(), loadVentas(), loadComisiones(), loadLiberadas(), loadEnvios(), loadEntregas(), loadSorteo(), loadOrganizaciones()]);
}

const loadSorteo = initSorteoAdmin({ api });
const loadOrganizaciones = initOrganizacionesAdmin({ api, apiBase: API_BASE });

loginButton.addEventListener('click', async () => {
  const password = passwordInput.value;
  if (!password) return;
  loginStatus.className = 'modal-status';
  loginStatus.textContent = 'Entrando...';
  try {
    const data = await api('/login', { method: 'POST', body: JSON.stringify({ password }) });
    setToken(data.token);
    passwordInput.value = '';
    loginStatus.textContent = '';
    await showDashboard();
  } catch (err) {
    loginStatus.className = 'modal-status is-error';
    loginStatus.textContent = err.message;
  }
});

logoutButton.addEventListener('click', async () => {
  try {
    await api('/session', { method: 'DELETE' });
    await fetch('/privado/sesion/admin', { method: 'DELETE' });
  } catch {
    // logout local igual si falla el pedido
  }
  clearToken();
  showLogin();
});

const MONEY = (n) => `$${Number(n).toLocaleString('es-AR')}`;
const FECHA = (v) => (v ? new Date(v).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: '2-digit' }) : '—');
const LOTE_TIPO_LABELS = { especial: 'Especial', normal: 'Lote', suelto: 'Suelto' };
const ESTADO_LABELS = { en_stock: 'En stock', vendido_pendiente: 'Vendido, sin activar', activo: 'Activo', inactivo: 'Inactivo' };
const FUNCION_LABELS = {
  whatsapp: 'WhatsApp',
  instagram: 'Instagram',
  pago: 'Pago',
  menu: 'Menú',
  review: 'Reseña',
  web: 'Web propia',
  agenda: 'Agenda',
  linktree: 'LinkTree',
  alias: 'Datos de transferencia',
  custom: 'Custom',
  wifi: 'Wi-Fi',
};

function renderTable(container, headers, rows) {
  if (!rows.length) {
    container.innerHTML = '<p class="admin-empty">Todavía no hay nada acá.</p>';
    return;
  }
  const theadHtml = `<thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead>`;
  container.innerHTML = `<table>${theadHtml}<tbody>${rows.join('')}</tbody></table>`;
}

// Diagrama ilustrativo del ciclo de vida de un producto, del chip crudo a la
// comisión liquidada. Es solo informativo — no interactúa con la API.
const FLOW_STEPS = [
  { title: 'Registro de NFC crudo', desc: 'Se lee el UID del chip físico y se registra en el sistema.' },
  { title: 'Derivación de clave', desc: 'Se calcula la contraseña de escritura del chip (HMAC) — nunca se guarda.' },
  { title: 'Asignación de modelo', desc: 'Se define qué impreso 3D lleva ese NFC adentro: input para la impresión.' },
  { title: 'Asignación a vendedor', desc: 'El NFC + modelo queda en poder de un vendedor, listo para vender.' },
  { title: 'Venta y activación', desc: 'El comprador paga y activa su destino (WhatsApp, Instagram, etc).' },
  { title: 'Liquidación al vendedor', desc: 'Confirmado el pago, se calcula y liquida su comisión.' },
];

function renderFlow() {
  const container = document.getElementById('admin-flow');
  if (container.dataset.rendered) return;
  container.dataset.rendered = '1';
  container.innerHTML = FLOW_STEPS.map(
    (step, i) => `
    ${i > 0 ? '<div class="admin-flow-arrow">→</div>' : ''}
    <div class="admin-flow-step">
      <div class="admin-flow-num">${i + 1}</div>
      <h4>${step.title}</h4>
      <p>${step.desc}</p>
    </div>`
  ).join('');
}

// Toggle genérico de "+ Agregar" — abre/cierra un panel colapsable inline y
// rota el ícono. Se usa solo para "Agregar vendedor" (los de Inventario
// ahora son modales, ver wireModal más abajo).
function wireToggle(buttonId, panelId) {
  const button = document.getElementById(buttonId);
  const panel = document.getElementById(panelId);
  button.addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    button.classList.toggle('is-open', !panel.hidden);
  });
}
wireToggle('toggle-add-vendedor', 'add-vendedor-panel');
wireToggle('toggle-pap-nuevo', 'pap-nuevo-panel');
wireToggle('toggle-pap-bienvenida', 'pap-bienvenida-panel');
wireToggle('toggle-pap-primer', 'pap-primer-panel');

// Solapas de arriba: "Panel" (todo lo de siempre) y "Post Affiliate Pro"
// (src/pap-admin.js, que carga sus datos recién la primera vez que se abre).
const papAdmin = initPapAdmin({ api });
const TAB_KEY = 'tap_admin_tab';
const acuerdosAdmin = initAcuerdosAdmin({ api });
const contactosAdmin = initContactosAdmin({
  api,
  apiBlob,
  // Un contacto marcado como minorista salta a Acuerdos con el formulario ya cargado.
  alPrepararAcuerdo: (datos) => {
    abrirSolapa('acuerdos-tab');
    acuerdosAdmin.precargar(datos);
  },
});
function abrirSolapa(id) {
  document.querySelectorAll('[data-admin-tab]').forEach((b) => {
    const activa = b.dataset.adminTab === id;
    b.classList.toggle('is-active', activa);
    b.setAttribute('aria-selected', String(activa));
    document.getElementById(b.dataset.adminTab).hidden = !activa;
  });
  try {
    sessionStorage.setItem(TAB_KEY, id);
  } catch {
    /* sin storage: arranca siempre en Panel */
  }
  if (id === 'pap-tab') papAdmin.abrir();
  if (id === 'acuerdos-tab') acuerdosAdmin.abrir();
  if (id === 'contactos-tab') contactosAdmin.abrir();
}
document.querySelectorAll('[data-admin-tab]').forEach((b) => b.addEventListener('click', () => abrirSolapa(b.dataset.adminTab)));

// Genérico para abrir/cerrar un .modal-overlay: click en el botón trigger lo
// abre, click en el botón de cerrar o en el fondo lo cierra.
function wireModal(triggerId, overlayId, closeId) {
  const overlay = document.getElementById(overlayId);
  document.getElementById(triggerId).addEventListener('click', () => overlay.classList.add('is-open'));
  document.getElementById(closeId).addEventListener('click', () => overlay.classList.remove('is-open'));
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.classList.remove('is-open');
  });
}
wireModal('toggle-precios', 'precios-modal-overlay', 'precios-modal-close');
wireModal('toggle-lote-especial', 'especial-modal-overlay', 'especial-modal-close');

// --- Modal "Lote especial": una fila por sticker (modelo + función) ---
const MODELOS_ESP = ['llavero', 'tarjeta', 'placa'];
const especialRows = document.getElementById('especial-rows');

function especialAddRow(modelo = 'llavero', funcion = 'instagram') {
  const row = document.createElement('div');
  row.className = 'especial-row modal-form';
  row.innerHTML = `
    <label>
      <span>Modelo</span>
      <select class="esp-modelo">
        ${MODELOS_ESP.map((m) => `<option value="${m}"${m === modelo ? ' selected' : ''}>${m[0].toUpperCase() + m.slice(1)}</option>`).join('')}
      </select>
    </label>
    <label>
      <span>¿A dónde apunta?</span>
      <select class="esp-funcion">
        <option value="">Sin definir</option>
        ${Object.entries(FUNCION_LABELS).map(([v, l]) => `<option value="${v}"${v === funcion ? ' selected' : ''}>${l}</option>`).join('')}
      </select>
    </label>
    <button type="button" class="btn-ghost esp-remove" title="Quitar">✕</button>
  `;
  row.querySelector('.esp-remove').addEventListener('click', () => {
    if (especialRows.children.length > 1) row.remove();
  });
  especialRows.appendChild(row);
}

document.getElementById('especial-add-row').addEventListener('click', () => especialAddRow());
especialAddRow('llavero', 'whatsapp');
especialAddRow('llavero', 'instagram');

document.getElementById('create-especial-button').addEventListener('click', async () => {
  const nombre = document.getElementById('especial-nombre').value.trim();
  const status = document.getElementById('especial-status');
  const result = document.getElementById('especial-result');
  const items = [...especialRows.querySelectorAll('.especial-row')].map((r) => ({
    modelo: r.querySelector('.esp-modelo').value,
    funcion: r.querySelector('.esp-funcion').value || null,
  }));
  if (!items.length) {
    status.className = 'modal-status is-error';
    status.textContent = 'Agregá al menos un sticker.';
    return;
  }
  status.className = 'modal-status';
  status.textContent = 'Creando lote especial...';
  result.hidden = true;
  try {
    const sobrescribir = document.getElementById('especial-sobrescribir').checked;
    const data = await api('/stickers/lote-especial', {
      method: 'POST',
      body: JSON.stringify({ nombre: nombre || undefined, items, sobrescribir }),
    });
    status.className = data.loteReusado ? 'modal-status is-error' : 'modal-status is-success';
    status.textContent = data.loteReusado
      ? `⚠ Lote ${data.loteId} ya existía — se le agregaron ${data.cantidad} sticker(s).`
      : `Lote ${data.loteId} — ${data.cantidad} sticker(s) creados.`;
    result.hidden = false;
    result.innerHTML =
      '<p style="margin-bottom:8px;"><b>Links para grabar en cada chip:</b></p>' +
      data.creados
        .map(
          (c) =>
            `<div style="font-family:var(--mono);font-size:.8rem;margin:4px 0;">` +
            `${c.modelo}/${FUNCION_LABELS[c.funcion] || '—'} · <a href="${c.link}" target="_blank" rel="noopener">${c.link}</a></div>`
        )
        .join('');
    await loadStickers();
  } catch (err) {
    status.className = 'modal-status is-error';
    status.textContent = err.message;
  }
});

let vendedoresCache = [];
let stickersCache = [];
let comisionesCache = [];

async function loadVendedores() {
  const container = document.getElementById('vendedores-table');
  try {
    vendedoresCache = await api('/vendedores');

    if (!vendedoresCache.length) {
      container.innerHTML = '<p class="admin-empty">Todavía no hay nada acá.</p>';
    } else {
      const rowsHtml = vendedoresCache
        .map(
          (v) => `
          <tr data-vendedor-row="${v.id}">
            <td><b>${v.nombre}</b></td>
            <td>${v.codigoRef}</td>
            <td>${v.comisionPct}%</td>
            <td>${(() => {
              const contacto = v.email || v.whatsapp;
              if (!contacto) return '—';
              return v.tieneLogin ? `${contacto} ✓ panel` : `${contacto} (sin contraseña)`;
            })()}</td>
            <td>${v.stockDisponible} / ${v.stockTotal}</td>
            <td>
              <button type="button" class="row-btn ver-links-btn" data-id="${v.id}">Ver links</button>
              <button type="button" class="row-btn ver-stock-btn" data-id="${v.id}">Ver stock asignado</button>
              <button type="button" class="row-btn edit-vendedor-btn" data-id="${v.id}">Editar</button>
              <button type="button" class="row-btn danger delete-vendedor-btn" data-id="${v.id}">Eliminar</button>
            </td>
          </tr>
          <tr class="vendedor-edit-row" data-vendedor-edit="${v.id}" hidden>
            <td colspan="6">
              <div class="vendedor-edit-form">
                <div class="modal-form">
                  <label><span>Nombre</span><input type="text" class="edit-v-nombre" value="${v.nombre}"></label>
                  <label><span>Código ref.</span><input type="text" class="edit-v-ref" value="${v.codigoRef}"></label>
                  <label><span>Comisión (%)</span><input type="number" class="edit-v-comision" value="${v.comisionPct}" min="0" max="100"></label>
                  <label><span>Email (para su panel)</span><input type="email" class="edit-v-email" value="${v.email || ''}"></label>
                  <label><span>WhatsApp (alternativa al email)</span><input type="tel" class="edit-v-whatsapp" value="${v.whatsapp || ''}"></label>
                  <label><span>Alias / CVU de Mercado Pago</span><input type="text" class="edit-v-alias" value="${v.aliasMp || ''}"></label>
                  <label><span>Nueva contraseña (dejar vacío para no cambiarla)</span><input type="password" class="edit-v-password" placeholder="••••••••"></label>
                </div>
                <div>
                  <button type="button" class="btn-primary modal-submit save-vendedor-btn" data-id="${v.id}" style="width:auto; display:inline-block;">Guardar</button>
                  <button type="button" class="btn-ghost cancel-vendedor-btn" data-id="${v.id}">Cancelar</button>
                </div>
                <p class="modal-status edit-v-status"></p>
              </div>
            </td>
          </tr>`
        )
        .join('');

      container.innerHTML = `<table><thead><tr><th>Nombre</th><th>Código ref.</th><th>Comisión</th><th>Login (email / WhatsApp)</th><th>Stock disponible / total</th><th></th></tr></thead><tbody>${rowsHtml}</tbody></table>`;

      container.querySelectorAll('.ver-links-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const vendedor = vendedoresCache.find((v) => String(v.id) === btn.dataset.id);
          openLinksModal(vendedor);
        });
      });
      container.querySelectorAll('.ver-stock-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const vendedor = vendedoresCache.find((v) => String(v.id) === btn.dataset.id);
          openStockModal(vendedor);
        });
      });
      container.querySelectorAll('.edit-vendedor-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const editRow = container.querySelector(`[data-vendedor-edit="${btn.dataset.id}"]`);
          editRow.hidden = !editRow.hidden;
        });
      });
      container.querySelectorAll('.cancel-vendedor-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          container.querySelector(`[data-vendedor-edit="${btn.dataset.id}"]`).hidden = true;
        });
      });
      container.querySelectorAll('.save-vendedor-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const editRow = container.querySelector(`[data-vendedor-edit="${btn.dataset.id}"]`);
          const nombre = editRow.querySelector('.edit-v-nombre').value.trim();
          const codigoRef = editRow.querySelector('.edit-v-ref').value.trim();
          const comisionPct = Number(editRow.querySelector('.edit-v-comision').value);
          const whatsapp = editRow.querySelector('.edit-v-whatsapp').value.trim();
          const email = editRow.querySelector('.edit-v-email').value.trim();
          const aliasMp = editRow.querySelector('.edit-v-alias').value.trim();
          const password = editRow.querySelector('.edit-v-password').value;
          const status = editRow.querySelector('.edit-v-status');
          status.className = 'modal-status';
          status.textContent = 'Guardando...';
          try {
            await api(`/vendedores/${btn.dataset.id}`, {
              method: 'PATCH',
              body: JSON.stringify({ nombre, codigoRef, comisionPct, whatsapp, email, aliasMp, ...(password ? { password } : {}) }),
            });
            await loadVendedores();
          } catch (err) {
            status.className = 'modal-status is-error';
            status.textContent = err.message;
          }
        });
      });
      container.querySelectorAll('.delete-vendedor-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!confirm('¿Eliminar este vendedor?')) return;
          try {
            await api(`/vendedores/${btn.dataset.id}`, { method: 'DELETE' });
            await loadVendedores();
          } catch (err) {
            alert(err.message);
          }
        });
      });
    }

    ['batch-vendedor', 'individual-vendedor'].forEach((id) => {
      const select = document.getElementById(id);
      const current = select.value;
      select.innerHTML =
        '<option value="">Sin asignar</option>' +
        vendedoresCache.map((v) => `<option value="${v.id}">${v.nombre} (${v.codigoRef})</option>`).join('');
      select.value = current;
    });
  } catch (err) {
    container.innerHTML = `<p class="admin-empty">${err.message}</p>`;
  }
}

document.getElementById('create-vendedor-button').addEventListener('click', async () => {
  const nombre = document.getElementById('new-vendedor-nombre').value.trim();
  const codigoRef = document.getElementById('new-vendedor-ref').value.trim();
  const comisionPct = Number(document.getElementById('new-vendedor-comision').value);
  const whatsapp = document.getElementById('new-vendedor-whatsapp').value.trim();
  const email = document.getElementById('new-vendedor-email').value.trim();
  const aliasMp = document.getElementById('new-vendedor-alias').value.trim();
  const password = document.getElementById('new-vendedor-password').value;
  const status = document.getElementById('vendedor-status');

  if (!nombre || !codigoRef) {
    status.className = 'modal-status is-error';
    status.textContent = 'Completá nombre y código de referencia.';
    return;
  }
  if ((whatsapp || email) && !password) {
    status.className = 'modal-status is-error';
    status.textContent = 'Si cargás email o WhatsApp, definí también una contraseña.';
    return;
  }
  status.className = 'modal-status';
  status.textContent = 'Creando...';
  try {
    await api('/vendedores', { method: 'POST', body: JSON.stringify({ nombre, codigoRef, comisionPct, whatsapp, email, aliasMp, password }) });
    status.className = 'modal-status is-success';
    status.textContent = 'Vendedor creado.';
    document.getElementById('new-vendedor-nombre').value = '';
    document.getElementById('new-vendedor-ref').value = '';
    document.getElementById('new-vendedor-whatsapp').value = '';
    document.getElementById('new-vendedor-email').value = '';
    document.getElementById('new-vendedor-alias').value = '';
    document.getElementById('new-vendedor-password').value = '';
    await loadVendedores();
    const panel = document.getElementById('add-vendedor-panel');
    panel.hidden = true;
    document.getElementById('toggle-add-vendedor').classList.remove('is-open');
  } catch (err) {
    status.className = 'modal-status is-error';
    status.textContent = err.message;
  }
});

// Modal "Ver stock asignado" — lee del cache de stickers ya cargado, sin pedir de nuevo a la API.
const stockModalOverlay = document.getElementById('stock-modal-overlay');
const stockModalTitle = document.getElementById('stock-modal-title');
const stockModalSub = document.getElementById('stock-modal-sub');
const stockModalTable = document.getElementById('stock-modal-table');
document.getElementById('stock-modal-close').addEventListener('click', closeStockModal);
stockModalOverlay.addEventListener('click', (e) => {
  if (e.target === stockModalOverlay) closeStockModal();
});

function openStockModal(vendedor) {
  const asignados = stickersCache.filter((s) => s.vendedor && s.vendedor.codigoRef === vendedor.codigoRef);
  stockModalTitle.textContent = `Stock asignado a ${vendedor.nombre}`;
  stockModalSub.textContent = `${asignados.length} sticker${asignados.length === 1 ? '' : 's'} en total.`;
  renderTable(
    stockModalTable,
    ['Código', 'Función', 'Modelo', 'Estado', 'Modo'],
    asignados.map((s) => {
      const m = MODO_INFO[s.modoActivacion || 'bloqueada'] || MODO_INFO.bloqueada;
      return `<tr>
        <td><b>${s.codigoPublico}</b></td>
        <td>${FUNCION_LABELS[s.funcion] || '—'}</td>
        <td>${s.modelo || '—'}</td>
        <td>${ESTADO_LABELS[s.estado] || s.estado}</td>
        <td><span class="admin-tag modo-tag modo-${s.modoActivacion || 'bloqueada'}">${m.icon} ${m.label}</span></td>
      </tr>`;
    })
  );
  stockModalOverlay.classList.add('is-open');
}
function closeStockModal() {
  stockModalOverlay.classList.remove('is-open');
}

// Modal "Ver links" — todos los links presenciales del vendedor: venta común +
// uno por cada promo activa (2x1, 2x30, ...). Cada uno es una cara de su llavero
// físico. Ver "Modo de venta 2x1" en el vault.
const linksModalOverlay = document.getElementById('links-modal-overlay');
const linksModalTitle = document.getElementById('links-modal-title');
const linksModalList = document.getElementById('links-modal-list');
document.getElementById('links-modal-close').addEventListener('click', closeLinksModal);
linksModalOverlay.addEventListener('click', (e) => {
  if (e.target === linksModalOverlay) closeLinksModal();
});

function openLinksModal(vendedor) {
  if (!vendedor) return;
  linksModalTitle.textContent = `Links de venta de ${vendedor.nombre}`;
  const links = vendedor.links || [{ nombre: 'Venta común', url: vendedor.linkCompra }];
  linksModalList.innerHTML = links
    .map(
      (l, i) => `
      <div>
        <span class="liquidar-label">${l.nombre}</span>
        <div class="liquidar-value" data-links-url="${i}">${l.url}</div>
        <button type="button" class="btn-ghost" data-links-copy="${i}" style="margin-top:8px;">Copiar</button>
      </div>`
    )
    .join('');
  linksModalList.querySelectorAll('[data-links-copy]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const url = linksModalList.querySelector(`[data-links-url="${btn.dataset.linksCopy}"]`).textContent;
      copiar(url, e.currentTarget);
    });
  });
  linksModalOverlay.classList.add('is-open');
}
function closeLinksModal() {
  linksModalOverlay.classList.remove('is-open');
}

// Inventario en 3 tablas, según en qué paso del flujo está cada NFC:
//   1. Crudos: falta función y/o modelo (todavía editable acá mismo).
//   2. Productos: ya tiene función+modelo, sin vendedor — se le asigna uno.
//   3. Asignados: ya tiene vendedor, todavía sin vender.
// Lo vendido no aparece acá — se ve en la sección Ventas.
async function loadStickers() {
  try {
    stickersCache = await api('/stickers');
    renderCrudosTable();
    renderProductosTable();
    renderAsignadosTable();
  } catch (err) {
    const msg = `<p class="admin-empty">${err.message}</p>`;
    document.getElementById('crudos-table').innerHTML = msg;
    document.getElementById('productos-table').innerHTML = msg;
    document.getElementById('asignados-table').innerHTML = msg;
  }
}

// Refresco de las tablas afectadas por un cambio de modo de activación.
function reloadInventarioYLiberadas() {
  return Promise.all([loadStickers(), loadLiberadas()]);
}

const FUNCION_OPTIONS = Object.entries(FUNCION_LABELS)
  .map(([id, label]) => `<option value="${id}">${label}</option>`)
  .join('');
const MODELO_OPTIONS_INV = ['llavero', 'tarjeta', 'placa']
  .map((id) => `<option value="${id}">${id[0].toUpperCase()}${id.slice(1)}</option>`)
  .join('');

function renderCrudosTable() {
  const container = document.getElementById('crudos-table');
  // Los de lote especial nunca van acá: su modelo y función se fijan al crear
  // el lote, no son "crudos" pendientes de definir.
  const crudos = stickersCache.filter(
    (s) => s.estado === 'en_stock' && !s.vendedor && !s.loteEspecial && (!s.funcion || !s.modelo)
  );

  if (!crudos.length) {
    container.innerHTML = '<p class="admin-empty">Todavía no hay nada acá.</p>';
    return;
  }

  const rowsHtml = crudos
    .map((s) => {
      // Lote especial: modelo y función se fijan al crear el lote — acá van de
      // solo lectura para no confundir (no se editan sticker por sticker).
      const funcionCell = s.loteEspecial
        ? `<td>${FUNCION_LABELS[s.funcion] || '<span class="admin-muted">sin definir</span>'}</td>`
        : `<td>
            <select class="row-funcion-select" data-id="${s.id}">
              <option value="">Sin asignar</option>
              ${FUNCION_OPTIONS}
            </select>
          </td>`;
      const modeloCell = s.loteEspecial
        ? `<td>${s.modelo || '<span class="admin-muted">sin definir</span>'}</td>`
        : `<td>
            <select class="row-modelo-select" data-id="${s.id}">
              <option value="">Sin asignar</option>
              ${MODELO_OPTIONS_INV}
            </select>
          </td>`;
      const loteCell = s.loteId
        ? `<b>#${s.loteId}</b>${s.lote ? ` ${s.lote}` : ''}${s.loteCantidad ? ` <span class="admin-muted">(x${s.loteCantidad})</span>` : ''}`
        : '<span class="admin-muted">—</span>';
      return `<tr>
        <td><b>${s.codigoPublico}</b>${s.loteEspecial ? ' <span class="admin-tag">Especial</span>' : ''}</td>
        ${funcionCell}
        ${modeloCell}
        <td>${FECHA(s.creadoEn)}</td>
        <td><span class="admin-tag">${s.loteTipoNombre || LOTE_TIPO_LABELS[s.loteTipo] || s.loteTipo}</span></td>
        <td>${loteCell}</td>
        ${modoCeldaHtml(s)}
        <td><button type="button" class="row-btn danger delete-sticker-btn" data-id="${s.id}">Eliminar</button></td>
      </tr>`;
    })
    .join('');

  container.innerHTML = `<table><thead><tr><th>Código</th><th>Función</th><th>Modelo</th><th>Creado</th><th>Tipo</th><th>Lote</th><th>Modo</th><th></th></tr></thead><tbody>${rowsHtml}</tbody></table>`;

  container.querySelectorAll('.row-funcion-select').forEach((select) => {
    const s = crudos.find((c) => String(c.id) === select.dataset.id);
    select.value = s.funcion || '';
    select.addEventListener('change', async () => {
      select.disabled = true;
      try {
        await api(`/stickers/${select.dataset.id}/funcion`, {
          method: 'PATCH',
          body: JSON.stringify({ funcion: select.value }),
        });
        await loadStickers();
      } catch (err) {
        select.disabled = false;
        alert(err.message);
      }
    });
  });
  container.querySelectorAll('.row-modelo-select').forEach((select) => {
    const s = crudos.find((c) => String(c.id) === select.dataset.id);
    select.value = s.modelo || '';
    select.addEventListener('change', async () => {
      select.disabled = true;
      try {
        await api(`/stickers/${select.dataset.id}/modelo`, {
          method: 'PATCH',
          body: JSON.stringify({ modelo: select.value }),
        });
        await loadStickers();
      } catch (err) {
        select.disabled = false;
        alert(err.message);
      }
    });
  });
  wireDeleteButtons(container);
  wireModoButtons(container, api, reloadInventarioYLiberadas);
}

function renderProductosTable() {
  const container = document.getElementById('productos-table');
  // Productos = stock listo para asignar a vendedor. Los de lote especial
  // entran siempre (aunque les falte la función), porque no pasan por "crudos".
  const productos = stickersCache.filter(
    (s) => s.estado === 'en_stock' && !s.vendedor && (s.loteEspecial || (s.funcion && s.modelo))
  );

  if (!productos.length) {
    container.innerHTML = '<p class="admin-empty">Todavía no hay nada acá.</p>';
    return;
  }

  const rowsHtml = productos
    .map(
      (s) => `<tr>
        <td><input type="checkbox" class="bulk-check" data-id="${s.id}"></td>
        <td><b>${s.codigoPublico}</b>${s.loteEspecial ? ' <span class="admin-tag">Especial</span>' : ''}</td>
        <td>${FUNCION_LABELS[s.funcion] || '<span class="admin-muted">sin definir</span>'}</td>
        <td>${s.modelo || '<span class="admin-muted">sin definir</span>'}</td>
        <td>
          <select class="row-vendedor-select" data-id="${s.id}">
            <option value="">Sin asignar</option>
            ${vendedoresCache.map((v) => `<option value="${v.id}">${v.nombre} (${v.codigoRef})</option>`).join('')}
          </select>
        </td>
        ${modoCeldaHtml(s)}
        <td><button type="button" class="row-btn danger delete-sticker-btn" data-id="${s.id}">Eliminar</button></td>
      </tr>`
    )
    .join('');

  container.innerHTML = `<table><thead><tr><th></th><th>Código</th><th>Función</th><th>Modelo</th><th>Vendedor</th><th>Modo</th><th></th></tr></thead><tbody>${rowsHtml}</tbody></table>`;

  container.querySelectorAll('.row-vendedor-select').forEach((select) => {
    select.addEventListener('change', async () => {
      if (!select.value) return;
      select.disabled = true;
      try {
        await api(`/stickers/${select.dataset.id}/asignar`, {
          method: 'PATCH',
          body: JSON.stringify({ vendedorId: select.value }),
        });
        await Promise.all([loadStickers(), loadVendedores()]);
      } catch (err) {
        select.disabled = false;
        alert(err.message);
      }
    });
  });
  container.querySelectorAll('.bulk-check').forEach((checkbox) => {
    checkbox.addEventListener('change', updateBulkAssignBar);
  });
  updateBulkAssignBar();
  wireDeleteButtons(container);
  wireModoButtons(container, api, reloadInventarioYLiberadas);
}

const bulkAssignBar = document.getElementById('bulk-assign-bar');
const bulkAssignCount = document.getElementById('bulk-assign-count');
const bulkAssignVendedorSelect = document.getElementById('bulk-assign-vendedor');
const bulkAssignStatus = document.getElementById('bulk-assign-status');

function updateBulkAssignBar() {
  const checked = document.querySelectorAll('#productos-table .bulk-check:checked');
  bulkAssignBar.hidden = checked.length === 0;
  bulkAssignCount.textContent = `${checked.length} seleccionado${checked.length === 1 ? '' : 's'}`;
  const currentVendedor = bulkAssignVendedorSelect.value;
  bulkAssignVendedorSelect.innerHTML =
    '<option value="">Elegí vendedor…</option>' +
    vendedoresCache.map((v) => `<option value="${v.id}">${v.nombre} (${v.codigoRef})</option>`).join('');
  bulkAssignVendedorSelect.value = currentVendedor;
  bulkAssignStatus.textContent = '';
  bulkAssignStatus.className = 'modal-status';
}

document.getElementById('bulk-assign-button').addEventListener('click', async () => {
  const ids = Array.from(document.querySelectorAll('#productos-table .bulk-check:checked')).map((c) => c.dataset.id);
  const vendedorId = bulkAssignVendedorSelect.value;
  if (!ids.length || !vendedorId) {
    bulkAssignStatus.className = 'modal-status is-error';
    bulkAssignStatus.textContent = 'Elegí al menos un NFC y un vendedor.';
    return;
  }
  bulkAssignStatus.className = 'modal-status';
  bulkAssignStatus.textContent = 'Asignando...';
  try {
    for (const id of ids) {
      await api(`/stickers/${id}/asignar`, { method: 'PATCH', body: JSON.stringify({ vendedorId }) });
    }
    await Promise.all([loadStickers(), loadVendedores()]);
  } catch (err) {
    bulkAssignStatus.className = 'modal-status is-error';
    bulkAssignStatus.textContent = err.message;
  }
});

function renderAsignadosTable() {
  const container = document.getElementById('asignados-table');
  const asignados = stickersCache.filter((s) => s.estado === 'en_stock' && s.vendedor);

  if (!asignados.length) {
    container.innerHTML = '<p class="admin-empty">Todavía no hay nada acá.</p>';
    return;
  }

  const rowsHtml = asignados
    .map(
      (s) => `<tr>
        <td><b>${s.codigoPublico}</b>${s.loteEspecial ? ' <span class="admin-tag">Especial</span>' : ''}</td>
        <td>${FUNCION_LABELS[s.funcion] || '—'}</td>
        <td>${s.modelo}</td>
        <td>${s.vendedor.nombre} (${s.vendedor.codigoRef})</td>
        <td>Asignado, sin vender</td>
        <td>${s.asignadoEn ? new Date(s.asignadoEn).toLocaleDateString('es-AR') : '—'}</td>
        ${modoCeldaHtml(s)}
        <td>
          <button type="button" class="row-btn quitar-vendedor-btn" data-id="${s.id}">Quitar vendedor</button>
          <button type="button" class="row-btn danger delete-sticker-btn" data-id="${s.id}">Eliminar</button>
        </td>
      </tr>`
    )
    .join('');

  container.innerHTML = `<table><thead><tr><th>Código</th><th>Función</th><th>Modelo</th><th>Vendedor</th><th>Estado</th><th>Fecha de asignación</th><th>Modo</th><th></th></tr></thead><tbody>${rowsHtml}</tbody></table>`;

  container.querySelectorAll('.quitar-vendedor-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await api(`/stickers/${btn.dataset.id}/asignar`, { method: 'PATCH', body: JSON.stringify({ vendedorId: null }) });
        await Promise.all([loadStickers(), loadVendedores()]);
      } catch (err) {
        btn.disabled = false;
        alert(err.message);
      }
    });
  });
  wireDeleteButtons(container);
  wireModoButtons(container, api, reloadInventarioYLiberadas);
}

function wireDeleteButtons(container) {
  container.querySelectorAll('.delete-sticker-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('¿Eliminar este sticker sin vender?')) return;
      try {
        await api(`/stickers/${btn.dataset.id}`, { method: 'DELETE' });
        await Promise.all([loadStickers(), loadVendedores()]);
      } catch (err) {
        alert(err.message);
      }
    });
  });
}

document.getElementById('create-batch-button').addEventListener('click', async () => {
  const cantidad = Number(document.getElementById('batch-cantidad').value);
  const funcion = document.getElementById('batch-funcion').value;
  const modelo = document.getElementById('batch-modelo').value;
  const vendedorId = document.getElementById('batch-vendedor').value || null;
  const status = document.getElementById('batch-status');

  status.className = 'modal-status';
  status.textContent = 'Creando lote...';
  try {
    const data = await api('/stickers/batch', {
      method: 'POST',
      body: JSON.stringify({ cantidad, funcion, modelo, vendedorId }),
    });
    status.className = 'modal-status is-success';
    status.textContent = `Creados ${data.creados.length} stickers.`;
    await Promise.all([loadStickers(), loadVendedores()]);
  } catch (err) {
    status.className = 'modal-status is-error';
    status.textContent = err.message;
  }
});

document.getElementById('create-individual-button').addEventListener('click', async () => {
  const uidNfc = document.getElementById('individual-uid').value.trim();
  const funcion = document.getElementById('individual-funcion').value;
  const modelo = document.getElementById('individual-modelo').value;
  const vendedorId = document.getElementById('individual-vendedor').value || null;
  const status = document.getElementById('individual-status');
  const result = document.getElementById('individual-result');

  if (!uidNfc) {
    status.className = 'modal-status is-error';
    status.textContent = 'Pegá el UID del chip primero.';
    return;
  }
  status.className = 'modal-status';
  status.textContent = 'Generando...';
  result.hidden = true;
  try {
    const sobrescribir = document.getElementById('individual-sobrescribir').checked;
    const data = await api('/stickers/individual', {
      method: 'POST',
      body: JSON.stringify({ uidNfc, funcion, modelo, vendedorId, sobrescribir }),
    });
    status.className = data.sobrescrito ? 'modal-status is-error' : 'modal-status is-success';
    status.textContent = data.sobrescrito
      ? '⚠ El UID ya estaba registrado — se sobrescribió. Copiá la clave ahora, no se vuelve a mostrar.'
      : 'Listo — copiá la clave ahora, no se vuelve a mostrar.';
    result.hidden = false;
    result.innerHTML = `
      ${data.sobrescrito ? '<div style="color:#e07a7a;"><b>⚠ UID sobrescrito</b> — se re-aplicaron función / modelo / vendedor.</div>' : ''}
      <div><b>Código público:</b> ${data.codigoPublico}</div>
      <div><b>URL a grabar en el chip:</b> ${data.url}</div>
      <div><b>Clave de escritura (PWD_AUTH):</b> ${data.writePassword}</div>
      <div><b>PACK:</b> ${data.writePack}</div>
    `;
    document.getElementById('individual-uid').value = '';
    await Promise.all([loadStickers(), loadVendedores()]);
  } catch (err) {
    status.className = 'modal-status is-error';
    status.textContent = err.message;
  }
});

const MODELO_LABELS = { llavero: 'Llavero', tarjeta: 'Stand', placa: 'Placa', suelto: 'Suelto' };
const MODELO_ORDEN = ['llavero', 'tarjeta', 'placa', 'suelto'];

async function loadPrecios() {
  const container = document.getElementById('precios-form');
  const status = document.getElementById('precios-status');
  try {
    const precios = await api('/precios');
    const porModelo = Object.fromEntries(precios.map((p) => [p.modelo, p.precio]));

    container.innerHTML = MODELO_ORDEN.map(
      (modelo) => `
      <label>
        <span>${MODELO_LABELS[modelo]}</span>
        <input type="number" class="precio-input" min="0" step="50" data-modelo="${modelo}" value="${porModelo[modelo] ?? ''}">
      </label>`
    ).join('');

    container.querySelectorAll('.precio-input').forEach((input) => {
      let lastSaved = input.value;
      input.addEventListener('change', async () => {
        const precio = Number(input.value);
        if (!Number.isFinite(precio) || precio < 0) {
          input.value = lastSaved;
          return;
        }
        status.className = 'modal-status';
        status.textContent = 'Guardando...';
        try {
          await api('/precios', { method: 'PATCH', body: JSON.stringify({ modelo: input.dataset.modelo, precio }) });
          lastSaved = input.value;
          status.className = 'modal-status is-success';
          status.textContent = 'Guardado.';
        } catch (err) {
          input.value = lastSaved;
          status.className = 'modal-status is-error';
          status.textContent = err.message;
        }
      });
    });
  } catch (err) {
    container.innerHTML = `<p class="admin-empty">${err.message}</p>`;
  }
}

async function loadVentas() {
  const container = document.getElementById('ventas-table');
  try {
    const ventas = await api('/ventas');
    renderTable(
      container,
      ['Productos', 'Vendedor', 'Monto', 'Estado', 'Fecha', ''],
      ventas.map(
        (v) => `<tr>
          <td>${
            v.items && v.items.length
              ? v.items.map((it) => `<b>${it.stickerCodigo}</b> (${it.modelo || 'sin modelo'})`).join(', ')
              : '—'
          }</td>
          <td>${v.vendedorNombre || '—'}</td>
          <td>${MONEY(v.monto)}</td>
          <td>${v.estadoPago}${v.anulada ? ` <span class="admin-tag">Anulada${v.anuladaMotivo === 'reescritura_maestra' ? ' · reescritura' : ''}</span>` : ''}</td>
          <td>${v.fecha}</td>
          <td>${
            v.anulada
              ? (v.comisionLiquidada ? '✓ liquidada (antes de anular)' : '—')
              : v.estadoPago === 'confirmado' && !v.comisionLiquidada
              ? `<button type="button" class="row-btn liquidar-btn" data-id="${v.id}">Liquidar</button>`
              : v.comisionLiquidada
                ? '✓ liquidada'
                : v.estadoPago === 'pendiente'
                  ? `<button type="button" class="row-btn danger cancelar-venta-btn" data-id="${v.id}">Cancelar</button>`
                  : ''
          }</td>
        </tr>`
      )
    );
    container.querySelectorAll('.liquidar-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await api(`/ventas/${btn.dataset.id}/liquidar`, { method: 'PATCH' });
          await Promise.all([loadVentas(), loadComisiones()]);
        } catch (err) {
          btn.disabled = false;
          alert(err.message);
        }
      });
    });
    container.querySelectorAll('.cancelar-venta-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('¿Cancelar esta venta pendiente? Los stickers vuelven a stock.')) return;
        btn.disabled = true;
        try {
          await api(`/ventas/${btn.dataset.id}`, { method: 'DELETE' });
          await Promise.all([loadVentas(), loadStickers(), loadComisiones()]);
        } catch (err) {
          btn.disabled = false;
          alert(err.message);
        }
      });
    });
  } catch (err) {
    container.innerHTML = `<p class="admin-empty">${err.message}</p>`;
  }
}

const ENVIO_ESTADO_LABEL = {
  pendiente_pago: 'Esperando pago',
  // Estado temporal (ver TODO en server/enviopack.js): la cuenta de Enviopack
  // hoy no puede confirmar solo el envío — queda creado como pedido/envío
  // pero sin correo asignado hasta confirmarlo a mano en el panel de Enviopack
  // ("Órdenes por procesar"). Sacar este estado cuando eso se resuelva.
  por_confirmar_enviopack: '⏳ Confirmar en Enviopack',
  por_despachar: 'Por despachar',
  despachado: 'Despachado',
  error_enviopack: '⚠ Error Enviopack',
};

async function loadEnvios() {
  const section = document.getElementById('envios-section');
  const container = document.getElementById('envios-table');
  let envios;
  try {
    envios = await api('/envios');
  } catch (err) {
    // Endpoint disponible siempre; si falla, mostramos el error sólo si ya
    // había envíos visibles.
    if (!section.hidden) container.innerHTML = `<p class="admin-empty">${err.message}</p>`;
    return;
  }
  if (!envios.length) {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  renderTable(
    container,
    ['Venta', 'Destinatario', 'Dirección', 'Costo', 'Estado', 'Tracking', ''],
    envios.map((e) => {
      const acciones = [];
      if (e.estado === 'error_enviopack') {
        acciones.push(`<button type="button" class="row-btn reintentar-envio-btn" data-id="${e.id}">Reintentar</button>`);
      }
      if (e.enviopackId && e.estado !== 'por_confirmar_enviopack') {
        acciones.push(`<button type="button" class="row-btn etiqueta-btn" data-id="${e.id}">Etiqueta</button>`);
      }
      if (e.estado === 'por_despachar') {
        acciones.push(`<button type="button" class="row-btn despachado-btn" data-id="${e.id}">Marcar despachado</button>`);
      }
      return `<tr>
        <td>#${e.ventaId}</td>
        <td>${e.destinatario}<br><small>${e.telefono}</small></td>
        <td><small>${e.direccion}</small>${e.referencia ? `<br><small>${e.referencia}</small>` : ''}</td>
        <td>${MONEY(e.costo)}</td>
        <td>${ENVIO_ESTADO_LABEL[e.estado] || e.estado}${e.error ? `<br><small title="${(e.error || '').replace(/"/g, '&quot;')}">${(e.error || '').slice(0, 60)}…</small>` : ''}</td>
        <td>${e.tracking || '—'}</td>
        <td>${acciones.join(' ')}</td>
      </tr>`;
    })
  );

  container.querySelectorAll('.reintentar-envio-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const r = await api(`/envios/${btn.dataset.id}/reintentar`, { method: 'POST' });
        if (r.error) alert(`Enviopack: ${r.error}`);
        await loadEnvios();
      } catch (err) {
        btn.disabled = false;
        alert(err.message);
      }
    });
  });
  container.querySelectorAll('.despachado-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('¿Marcar este envío como despachado?')) return;
      btn.disabled = true;
      try {
        await api(`/envios/${btn.dataset.id}/despachado`, { method: 'POST' });
        await loadEnvios();
      } catch (err) {
        btn.disabled = false;
        alert(err.message);
      }
    });
  });
  container.querySelectorAll('.etiqueta-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        // La etiqueta es un PDF protegido por el token de admin — la bajamos
        // con fetch y la abrimos como blob (no se puede en un <a href> pelado).
        const res = await fetch(`${API_BASE}/api/admin/envios/${btn.dataset.id}/etiqueta`, {
          headers: { Authorization: `Bearer ${getToken()}` },
        });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'No se pudo traer la etiqueta.');
        const url = URL.createObjectURL(await res.blob());
        window.open(url, '_blank');
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      } catch (err) {
        alert(err.message);
      } finally {
        btn.disabled = false;
      }
    });
  });
}

// --- Entregas propias (envío gratis en mano) ---
const ENTREGA_ESTADO_LABEL = {
  a_coordinar: 'A coordinar',
  coordinado: 'Coordinado',
  en_camino: '🚗 En camino',
  no_estaba: 'No estaba',
  pidio_correo: 'Pidió envío por correo',
  vencido: '⌛ Venció (resolver)',
};

// Lo que viene de compradores (nombre, dirección...) va escapado: es texto libre.
const escHtml = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fechaCorta = (iso) =>
  iso ? new Date(`${iso}T12:00:00Z`).toLocaleDateString('es-AR', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }) : '—';
const diasHasta = (iso, hoy) => Math.round((Date.parse(`${iso}T12:00:00Z`) - Date.parse(`${hoy}T12:00:00Z`)) / 86_400_000);
const TXT_MAIL_ENTREGA = {
  enviado: 'Mail enviado.',
  sin_mail: 'El comprador no tiene mail cargado.',
  no_configurado: 'No se mandó el mail (Resend sin configurar).',
  fallo: 'FALLÓ el mail al comprador.',
};

async function loadEntregas() {
  const section = document.getElementById('entregas-section');
  const container = document.getElementById('entregas-table');
  let data;
  try {
    data = await api('/entregas');
  } catch (err) {
    if (!section.hidden) container.innerHTML = `<p class="admin-empty">${err.message}</p>`;
    return;
  }
  if (!data.entregas.length) {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  const franjaLabel = (id) => data.franjas.find((f) => f.id === id)?.label || id || '';
  const paraHoy = data.entregas.filter((e) => e.estado === 'coordinado' && e.entregaFecha === data.hoy).length;
  const hoyBtn = document.getElementById('entregas-salida-hoy');
  hoyBtn.textContent = `Avisar salida de hoy (${paraHoy})`;
  hoyBtn.disabled = paraHoy === 0;
  hoyBtn.onclick = async () => {
    if (!confirm(`Se le manda el mail "hoy pasamos" a ${paraHoy} comprador(es) y pasan a "En camino". ¿Seguro?`)) return;
    hoyBtn.disabled = true;
    try {
      const r = await api('/entregas/salida-hoy', { method: 'POST' });
      alert(`Avisados: ${r.avisados}${r.sinMail ? ` · sin mail: ${r.sinMail}` : ''}${r.fallos ? ` · con error: ${r.fallos}` : ''}`);
      await loadEntregas();
    } catch (err) {
      alert(err.message);
      hoyBtn.disabled = false;
    }
  };

  renderTable(
    container,
    ['Venta', 'Destinatario', 'Dirección', 'Límite', 'Día elegido', 'Estado', ''],
    data.entregas.map((e) => {
      const dias = e.fechaLimite ? diasHasta(e.fechaLimite, data.hoy) : null;
      const urgente = ['a_coordinar', 'coordinado', 'en_camino'].includes(e.estado) && dias !== null && dias <= 2;
      const acciones = [];
      if (e.estado === 'coordinado') acciones.push(`<button type="button" class="row-btn" data-act="salida" data-id="${e.id}">Avisar salida</button>`);
      if (['a_coordinar', 'coordinado'].includes(e.estado)) acciones.push(`<button type="button" class="row-btn" data-act="reenviar-mail" data-id="${e.id}">Reenviar mail</button>`);
      if (['a_coordinar', 'coordinado', 'en_camino'].includes(e.estado)) acciones.push(`<button type="button" class="row-btn" data-act="entregado" data-id="${e.id}">Entregado</button>`);
      if (['coordinado', 'en_camino'].includes(e.estado)) acciones.push(`<button type="button" class="row-btn" data-act="no-estaba" data-id="${e.id}">No estaba</button>`);
      if (['no_estaba', 'pidio_correo', 'vencido'].includes(e.estado)) acciones.push(`<button type="button" class="row-btn" data-act="reenvio" data-id="${e.id}">Enviar por Enviopack</button>`);
      if (e.estado === 'vencido') acciones.push(`<button type="button" class="row-btn" data-act="cerrar" data-id="${e.id}">Cerrar</button>`);
      return `<tr>
        <td>#${e.ventaId}</td>
        <td>${escHtml(e.destinatario)}<br><small>${escHtml(e.telefono)}${e.email ? ` · ${escHtml(e.email)}` : ''}</small></td>
        <td><small>${escHtml(e.direccion)}</small>${e.referencia ? `<br><small>${escHtml(e.referencia)}</small>` : ''}</td>
        <td${urgente ? ' style="color:#e5484d;font-weight:600"' : ''}>${fechaCorta(e.fechaLimite)}${urgente ? `<br><small>${dias <= 0 ? 'VENCE HOY' : `faltan ${dias}`}</small>` : ''}</td>
        <td>${e.entregaFecha ? `${fechaCorta(e.entregaFecha)}${e.entregaFecha === data.hoy ? ' <b>(hoy)</b>' : ''}<br><small>${escHtml(franjaLabel(e.entregaFranja))}</small>` : '—'}</td>
        <td>${ENTREGA_ESTADO_LABEL[e.estado] || e.estado}</td>
        <td>${acciones.join(' ')}</td>
      </tr>`;
    })
  );

  container.querySelectorAll('button[data-act]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const { act, id } = btn.dataset;
      const confirmaciones = {
        salida: 'Se le manda el mail "hoy pasamos" y pasa a "En camino". ¿Seguro?',
        entregado: '¿Marcar como entregado?',
        cerrar: '¿Cerrar esta entrega? Hacelo cuando ya la resolviste con el comprador (devolución, etc.).',
        'no-estaba': 'Se marca "No estaba" y se le manda el mail con el link para pedir el envío por correo. ¿Seguro?',
      };
      if (confirmaciones[act] && !confirm(confirmaciones[act])) return;
      btn.disabled = true;
      try {
        if (act === 'reenvio') {
          // Primero cotiza: el costo es lo que hay que cobrarle al comprador.
          const q = await api(`/entregas/${id}/reenvio`, { method: 'POST', body: JSON.stringify({}) });
          if (!confirm(`El envío por Enviopack cuesta ${MONEY(q.costo)}. Cobraselo al comprador antes.\n\n¿Crear el envío ahora?`)) {
            btn.disabled = false;
            return;
          }
          const r = await api(`/entregas/${id}/reenvio`, { method: 'POST', body: JSON.stringify({ confirmar: true }) });
          alert(`Envío creado en Enviopack (${r.estado === 'por_despachar' ? 'por despachar' : 'confirmalo en Enviopack'}). Seguilo en "Envíos a domicilio".`);
          await Promise.all([loadEntregas(), loadEnvios()]);
          return;
        }
        const r = await api(`/entregas/${id}/${act}`, { method: 'POST' });
        if (r.mail) alert(TXT_MAIL_ENTREGA[r.mail] || r.mail);
        await loadEntregas();
      } catch (err) {
        btn.disabled = false;
        alert(err.message);
      }
    });
  });
}

async function loadComisiones() {
  const container = document.getElementById('comisiones-table');
  try {
    comisionesCache = await api('/comisiones');
    renderTable(
      container,
      ['Vendedor', 'Ventas totales', 'Comisión pendiente', 'Comisión liquidada', ''],
      comisionesCache.map(
        (c) => `<tr>
          <td><b>${c.nombre}</b> (${c.comisionPct}%)</td>
          <td>${MONEY(c.ventasTotales)}</td>
          <td>${MONEY(c.comisionPendiente)}</td>
          <td>${MONEY(c.comisionLiquidada)}</td>
          <td>${
            c.comisionPendiente > 0
              ? `<button type="button" class="row-btn liquidar-comision-btn" data-id="${c.vendedorId}">Liquidar</button>`
              : ''
          }</td>
        </tr>`
      )
    );
    container.querySelectorAll('.liquidar-comision-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const c = comisionesCache.find((x) => String(x.vendedorId) === btn.dataset.id);
        if (c) openLiquidarModal(c);
      });
    });
  } catch (err) {
    container.innerHTML = `<p class="admin-empty">${err.message}</p>`;
  }
}

// --- Modal "Liquidar comisión" -------------------------------------------------
// El pago real se hace por transferencia manual en Mercado Pago (no hay API de
// payouts self-serve). El modal solo copia alias y monto al portapapeles, abre
// MP en otra pestaña, y registra el número de operación al confirmar.
const MP_TRANSFERENCIA_URL = 'https://www.mercadopago.com.ar/money-transfer';
const liquidarOverlay = document.getElementById('liquidar-modal-overlay');
const liquidarSub = document.getElementById('liquidar-modal-sub');
const liquidarAliasEl = document.getElementById('liquidar-alias');
const liquidarMontoEl = document.getElementById('liquidar-monto');
const liquidarRefInput = document.getElementById('liquidar-ref');
const liquidarStatus = document.getElementById('liquidar-status');
let liquidarActual = null;

function closeLiquidarModal() {
  liquidarOverlay.classList.remove('is-open');
}
document.getElementById('liquidar-modal-close').addEventListener('click', closeLiquidarModal);
liquidarOverlay.addEventListener('click', (e) => {
  if (e.target === liquidarOverlay) closeLiquidarModal();
});

function openLiquidarModal(comision) {
  liquidarActual = comision;
  const alias = comision.aliasMp || '';
  liquidarSub.textContent = `${comision.nombre} — ${comision.ventasPendientes} venta${comision.ventasPendientes === 1 ? '' : 's'} sin liquidar.`;
  liquidarAliasEl.textContent = alias || '⚠️ sin alias cargado — editá el vendedor primero';
  liquidarMontoEl.textContent = MONEY(comision.comisionPendiente);
  liquidarRefInput.value = '';
  liquidarStatus.textContent = '';
  liquidarStatus.className = 'modal-status';
  document.getElementById('liquidar-copy-alias').disabled = !alias;
  liquidarOverlay.classList.add('is-open');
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

document.getElementById('liquidar-copy-alias').addEventListener('click', (e) => {
  if (liquidarActual?.aliasMp) copiar(liquidarActual.aliasMp, e.currentTarget);
});
document.getElementById('liquidar-copy-monto').addEventListener('click', (e) => {
  // Solo el número, sin símbolo ni separador de miles — así se pega limpio en MP.
  if (liquidarActual) copiar(String(liquidarActual.comisionPendiente), e.currentTarget);
});
document.getElementById('liquidar-open-mp').addEventListener('click', () => {
  window.open(MP_TRANSFERENCIA_URL, '_blank', 'noopener');
});
document.getElementById('liquidar-confirm').addEventListener('click', async () => {
  if (!liquidarActual) return;
  const ref = liquidarRefInput.value.trim();
  if (!ref) {
    liquidarStatus.className = 'modal-status is-error';
    liquidarStatus.textContent = 'Pegá el número de operación de la transferencia.';
    return;
  }
  liquidarStatus.className = 'modal-status';
  liquidarStatus.textContent = 'Registrando...';
  try {
    const data = await api(`/comisiones/${liquidarActual.vendedorId}/liquidar`, {
      method: 'POST',
      body: JSON.stringify({ ref }),
    });
    liquidarStatus.className = 'modal-status is-success';
    liquidarStatus.textContent = `Liquidado — ${data.ventasLiquidadas} venta(s) marcadas.`;
    await Promise.all([loadComisiones(), loadVentas()]);
    setTimeout(closeLiquidarModal, 900);
  } catch (err) {
    liquidarStatus.className = 'modal-status is-error';
    liquidarStatus.textContent = err.message;
  }
});

// --- Activación liberada: activación gratis + reescritura del chip ------------
// Ver "Activación liberada" en el vault NextTap - Knowledge.
const LIBERADA_ESTADO_LABELS = { vigente: 'Vigente', usada: 'Usada', vencida: 'Vencida', revocada: 'Revocada' };

async function loadLiberadas() {
  const container = document.getElementById('liberadas-table');
  try {
    const rows = await api('/activaciones-liberadas');
    renderTable(
      container,
      ['Código', 'Tipo', 'Estado', 'Motivo', 'Usada por', 'Vence', ''],
      rows.map((r) => `<tr>
        <td><b>${r.codigoPublico}</b></td>
        <td>${r.gratis ? 'Gratis' : 'Con pago'}</td>
        <td>${LIBERADA_ESTADO_LABELS[r.estado] || r.estado}</td>
        <td>${r.motivo || '<span class="admin-muted">—</span>'}</td>
        <td>${r.compradorEmail || '<span class="admin-muted">—</span>'}</td>
        <td>${r.expiraEn ? FECHA(r.expiraEn) : '<span class="admin-muted">no vence</span>'}</td>
        <td>
          <button type="button" class="row-btn ver-historial-btn" data-id="${r.stickerId}" data-cod="${r.codigoPublico}">Ver historial</button>
          ${r.estado === 'vigente' ? `<button type="button" class="row-btn danger revocar-liberada-btn" data-id="${r.id}">Revocar</button>` : ''}
        </td>
      </tr>`)
    );
    container.querySelectorAll('.revocar-liberada-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('¿Revocar esta activación liberada? No se va a poder usar.')) return;
        btn.disabled = true;
        try {
          await api(`/activaciones-liberadas/${btn.dataset.id}`, { method: 'DELETE' });
          await loadLiberadas();
        } catch (err) {
          btn.disabled = false;
          alert(err.message);
        }
      });
    });
    container.querySelectorAll('.ver-historial-btn').forEach((btn) => {
      btn.addEventListener('click', () => openHistorialModal(btn.dataset.id, btn.dataset.cod));
    });
  } catch (err) {
    container.innerHTML = `<p class="admin-empty">${err.message}</p>`;
  }
}

// Modal "Ver historial" — bitácora de acciones del admin sobre un sticker.
const historialOverlay = document.getElementById('historial-modal-overlay');
document.getElementById('historial-modal-close').addEventListener('click', () => historialOverlay.classList.remove('is-open'));
historialOverlay.addEventListener('click', (e) => { if (e.target === historialOverlay) historialOverlay.classList.remove('is-open'); });

const EVENTO_LABELS = {
  liberacion: 'Liberación creada',
  reescritura_maestra: 'Reescritura maestra',
  revocacion_liberacion: 'Liberación revocada',
  activacion_liberada_usada: 'Activación liberada usada',
};

async function openHistorialModal(stickerId, codigo) {
  document.getElementById('historial-modal-title').textContent = `Historial — ${codigo}`;
  document.getElementById('historial-modal-sub').textContent = 'Acciones manuales del admin sobre este producto.';
  const table = document.getElementById('historial-modal-table');
  table.innerHTML = '<p class="admin-empty">Cargando...</p>';
  historialOverlay.classList.add('is-open');
  try {
    const eventos = await api(`/stickers/${stickerId}/historial`);
    const resumen = (o) => (o ? Object.entries(o).map(([k, v]) => `${k}: ${v == null ? '—' : v}`).join(' · ') : '—');
    renderTable(
      table,
      ['Fecha', 'Acción', 'Antes', 'Después', 'Motivo'],
      eventos.map((e) => `<tr>
        <td>${FECHA(e.creadoEn)}</td>
        <td>${EVENTO_LABELS[e.tipo] || e.tipo}</td>
        <td style="font-size:.8rem;">${resumen(e.antes)}</td>
        <td style="font-size:.8rem;">${resumen(e.despues)}</td>
        <td>${e.motivo || '—'}</td>
      </tr>`)
    );
  } catch (err) {
    table.innerHTML = `<p class="admin-empty">${err.message}</p>`;
  }
}

// Modal "Activación liberada"
const liberadaOverlay = document.getElementById('liberada-modal-overlay');
const liberadaCodigo = document.getElementById('liberada-codigo');
const liberadaReescribir = document.getElementById('liberada-reescribir');
const liberadaReescribirCampos = document.getElementById('liberada-reescribir-campos');
const liberadaFuncion = document.getElementById('liberada-funcion');
const liberadaModelo = document.getElementById('liberada-modelo');
const liberadaVendedor = document.getElementById('liberada-vendedor');
const liberadaForzar = document.getElementById('liberada-forzar');
const liberadaStatus = document.getElementById('liberada-status');
const liberadaResult = document.getElementById('liberada-result');

function closeLiberadaModal() {
  liberadaOverlay.classList.remove('is-open');
  try { if (liberadaNdefAbort) liberadaNdefAbort.abort(); } catch {}
  liberadaNdefAbort = null;
}
document.getElementById('liberada-modal-close').addEventListener('click', closeLiberadaModal);
liberadaOverlay.addEventListener('click', (e) => { if (e.target === liberadaOverlay) closeLiberadaModal(); });

liberadaReescribir.addEventListener('change', () => {
  liberadaReescribirCampos.hidden = !liberadaReescribir.checked;
});

let liberadaModoGratis = true;
function openLiberadaModal(gratis) {
  liberadaModoGratis = gratis;
  document.getElementById('liberada-modal-title').textContent = gratis ? 'Activación gratis' : 'Activación liberada (con pago)';
  document.getElementById('liberada-modal-sub').textContent = gratis
    ? 'El que tiene el producto lo activa con su email, sin pagar. Podés reescribir el chip y forzar sobre uno que ya esté activo.'
    : 'El que tiene el producto lo activa pagando por Mercado Pago, sin OTP — como un lote especial pero sobre este chip. Podés reescribir el chip y forzar sobre uno que ya esté activo.';
  document.getElementById('liberada-submit').textContent = gratis ? 'Crear activación gratis' : 'Crear activación liberada';
  liberadaCodigo.value = '';
  liberadaUidFisico = '';
  document.getElementById('liberada-motivo').value = '';
  document.getElementById('liberada-expira').value = '';
  document.getElementById('liberada-destino-valor').value = '';
  liberadaReescribir.checked = false;
  liberadaReescribirCampos.hidden = true;
  liberadaForzar.checked = false;
  liberadaStatus.textContent = '';
  liberadaStatus.className = 'modal-status';
  liberadaResult.hidden = true;

  liberadaFuncion.innerHTML =
    '<option value="">Sin cambiar</option>' +
    Object.entries(FUNCION_LABELS).map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  liberadaModelo.innerHTML =
    '<option value="">Sin cambiar</option>' +
    ['llavero', 'tarjeta', 'placa'].map((m) => `<option value="${m}">${m[0].toUpperCase() + m.slice(1)}</option>`).join('');
  liberadaVendedor.innerHTML =
    '<option value="">Vendedor por defecto</option>' +
    vendedoresCache.map((v) => `<option value="${v.id}">${v.nombre} (${v.codigoRef})</option>`).join('');

  liberadaOverlay.classList.add('is-open');
}
document.getElementById('toggle-liberada-gratis').addEventListener('click', () => openLiberadaModal(true));
document.getElementById('toggle-liberada-pago').addEventListener('click', () => openLiberadaModal(false));

// Saca el código público de una URL grabada (…/v/<codigo>, …/activacion/<codigo>
// o …?c=<codigo>).
function codigoDesdeUrl(txt) {
  const m = String(txt || '').match(/(?:[?&]c=|\/(?:v|activacion)\/)([^/?#&\s]+)/i);
  return m ? decodeURIComponent(m[1]).trim() : '';
}

// Escaneo NFC de un chip. Preferimos leer la URL grabada y sacar de ahí el
// código público — funciona igual para lote especial (sin UID propio en la
// base) que para chips reales. Si el chip no tiene URL, guardamos el UID leído
// (liberadaUidFisico) para vincularlo cuando el admin tipee el código.
let liberadaNdefAbort = null;
let liberadaUidFisico = '';
document.getElementById('liberada-scan').addEventListener('click', async () => {
  if (!('NDEFReader' in window)) {
    liberadaStatus.className = 'modal-status is-error';
    liberadaStatus.textContent = 'Este navegador no soporta Web NFC. Usá Chrome en Android.';
    return;
  }
  liberadaStatus.className = 'modal-status';
  liberadaStatus.textContent = 'Acercá el chip al teléfono…';
  try {
    const ndef = new NDEFReader();
    liberadaNdefAbort = new AbortController();
    await ndef.scan({ signal: liberadaNdefAbort.signal });
    ndef.addEventListener('reading', ({ message, serialNumber }) => {
      let codigo = '';
      for (const rec of message?.records || []) {
        try {
          codigo = codigoDesdeUrl(new TextDecoder().decode(rec.data));
        } catch { /* record no decodificable */ }
        if (codigo) break;
      }
      const uid = String(serialNumber || '').replace(/[^0-9a-fA-F]/g, '').toLowerCase();
      if (codigo) {
        liberadaCodigo.value = codigo;
        liberadaUidFisico = uid; // lo vinculamos igual, por si todavía no está
        liberadaStatus.className = 'modal-status is-success';
        liberadaStatus.textContent = `Código leído del chip: ${codigo}`;
      } else if (uid) {
        // Sin URL: guardamos el UID y pedimos el código para vincularlo.
        liberadaUidFisico = uid;
        liberadaCodigo.value = '';
        liberadaCodigo.focus();
        liberadaStatus.className = 'modal-status';
        liberadaStatus.textContent = `Leí el chip (UID ${uid}). Escribí el código del producto — lo vinculo y la próxima vez lo reconozco solo.`;
      } else {
        liberadaStatus.className = 'modal-status is-error';
        liberadaStatus.textContent = 'No pude leer el chip. Escribí el código a mano.';
      }
      try { liberadaNdefAbort.abort(); } catch {}
      liberadaNdefAbort = null;
    });
  } catch (err) {
    liberadaStatus.className = 'modal-status is-error';
    liberadaStatus.textContent = `No se pudo leer el chip: ${err.message}`;
  }
});

document.getElementById('liberada-submit').addEventListener('click', async () => {
  const codigoRaw = liberadaCodigo.value.trim();
  if (!codigoRaw) {
    liberadaStatus.className = 'modal-status is-error';
    liberadaStatus.textContent = 'Indicá el código público o el UID del chip.';
    return;
  }
  const body = {
    // Puede ser el código público, un UID de chip, o una URL pegada — el
    // backend lo resuelve.
    codigo: codigoRaw,
    uidFisico: liberadaUidFisico || undefined,
    gratis: liberadaModoGratis,
    motivo: document.getElementById('liberada-motivo').value.trim() || undefined,
    expiraDias: Number(document.getElementById('liberada-expira').value) || undefined,
    forzar: liberadaForzar.checked,
  };
  const destinoValor = document.getElementById('liberada-destino-valor').value.trim();
  if (liberadaReescribir.checked) {
    if (liberadaFuncion.value) body.funcion = liberadaFuncion.value;
    if (liberadaModelo.value) body.modelo = liberadaModelo.value;
    if (liberadaVendedor.value) body.vendedorId = liberadaVendedor.value;
  }
  if (destinoValor) {
    body.destinoValor = destinoValor;
    body.destinoTipo = liberadaFuncion.value || undefined;
  }

  liberadaStatus.className = 'modal-status';
  liberadaStatus.textContent = 'Creando...';
  liberadaResult.hidden = true;
  try {
    const data = await api('/activaciones-liberadas', { method: 'POST', body: JSON.stringify(body) });
    liberadaStatus.className = 'modal-status is-success';
    liberadaStatus.textContent =
      (data.forzado
        ? `Listo — reescritura maestra aplicada${data.ventaAnuladaId ? ` (venta #${data.ventaAnuladaId} anulada)` : ''}.`
        : (data.gratis ? 'Activación gratis creada.' : 'Activación liberada creada.')) +
      (data.vinculado ? ' Chip vinculado ✓ — la próxima vez el escaneo lo reconoce solo.' : '');
    liberadaResult.hidden = false;
    liberadaResult.innerHTML = `
      <div><b>Tipo:</b> ${data.gratis ? 'Gratis — se activa solo con el email' : 'Con pago — el que reciba el producto paga para activarlo'}</div>
      <div><b>Código:</b> ${data.codigoPublico}</div>
      <div><b>URL a grabar en el chip:</b><br>${data.url}
        <button type="button" class="row-btn" data-lib-copy="${data.url}">copiar</button></div>
      <div><b>Link de activación (para compartir):</b><br>${data.activacionUrl}
        <button type="button" class="row-btn" data-lib-copy="${data.activacionUrl}">copiar</button></div>
      ${data.writePassword ? `<div><b>PWD_AUTH:</b> <span class="grabar-key">${data.writePassword}</span> · <b>PACK:</b> <span class="grabar-key">${data.writePack}</span></div>` : ''}
      ${liberadaReescribir.checked && 'NDEFReader' in window ? '<button type="button" class="btn-primary" id="liberada-grabar-url" style="width:100%; margin-top:10px;">Grabar URL en el chip ahora</button>' : ''}
    `;
    liberadaResult.querySelectorAll('[data-lib-copy]').forEach((b) => {
      b.addEventListener('click', (e) => copiar(b.dataset.libCopy, e.currentTarget));
    });
    const grabarBtn = document.getElementById('liberada-grabar-url');
    if (grabarBtn) {
      grabarBtn.addEventListener('click', async () => {
        grabarBtn.disabled = true;
        liberadaStatus.textContent = 'Acercá el chip y mantenelo pegado…';
        liberadaStatus.className = 'modal-status';
        try {
          const ndef = new NDEFReader();
          await ndef.write({ records: [{ recordType: 'url', data: data.url }] }, { overwrite: true });
          liberadaStatus.className = 'modal-status is-success';
          liberadaStatus.textContent = 'URL grabada en el chip.';
        } catch (err) {
          grabarBtn.disabled = false;
          liberadaStatus.className = 'modal-status is-error';
          liberadaStatus.textContent = `No se pudo grabar: ${err.message}. Si el chip tiene candado, desbloquealo con NFC Tools usando el PWD_AUTH.`;
        }
      });
    }
    await Promise.all([loadLiberadas(), loadStickers(), loadVentas()]);
  } catch (err) {
    liberadaStatus.className = 'modal-status is-error';
    liberadaStatus.textContent = err.message;
  }
});

initWifiGrabar();

initNfcGrabar({
  api,
  getVendedores: () => vendedoresCache,
  onSaved: () => { loadStickers(); },
});

initConsolaSticker({
  api,
  getVendedores: () => vendedoresCache,
  onChange: () => { loadStickers(); },
});

initEdicionForzada({ api, onChange: () => { loadStickers(); } });

initConsolaB2({ api, onChange: () => { loadStickers(); } });

initDespacho({ api });

if (getToken()) {
  showDashboard().catch(() => showLogin());
} else {
  showLogin();
}
