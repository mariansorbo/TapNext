// Pantalla de firma del acuerdo con el comercio (link único /acuerdo/<token>).
// Flujo: resumen → verificar mail con código → datos + tres casillas + firma
// escrita → listo. Lo guarda todo el server (server/acuerdos.js).
import './acuerdo.css';

const API_BASE = import.meta.env.VITE_API_BASE || '';
const $ = (id) => document.getElementById(id);

const token = (location.pathname.match(/\/acuerdo\/([^/?#]+)/) || [])[1] || new URLSearchParams(location.search).get('t') || '';
let sesion = '';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function api(ruta, cuerpo) {
  const res = await fetch(`${API_BASE}/api/acuerdos/${encodeURIComponent(token)}${ruta}`, {
    method: cuerpo ? 'POST' : 'GET',
    headers: { ...(cuerpo ? { 'Content-Type': 'application/json' } : {}), ...(sesionCuenta ? { 'x-acuerdo-sesion': sesionCuenta } : {}) },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'No pudimos conectar. Probá de nuevo.');
  return data;
}

function estado(id, texto, tipo = '') {
  const el = $(id);
  el.textContent = texto;
  el.className = `ac-estado${tipo ? ` is-${tipo}` : ''}`;
}

function mostrar(id) {
  for (const s of ['ac-cargando', 'ac-error', 'ac-paso-verificar', 'ac-paso-firmar', 'ac-paso-listo', 'ac-paso-gate', 'ac-paso-cuenta']) $(s).hidden = s !== id;
  window.scrollTo(0, 0);
}

const clausulasHtml = (cl) => cl.map((c) => `<h3>${esc(c.titulo)}</h3><p>${esc(c.texto)}</p>`).join('');

function mostrarError(msg) {
  $('ac-error-msg').textContent = msg;
  mostrar('ac-error');
}

// Encabezado del link: saludo con el nombre del comercio y el kit con los números de este acuerdo.
function pintarEncabezado(d) {
  $('ac-hero-saludo').textContent = `Hola ${d.comercio}: acá está tu acuerdo.`;
  const k = d.kit || {};
  if (k.muestras > 0) {
    $('ac-kit-muestras-t').textContent = `${k.muestras} llaveros de muestra`;
    $('ac-kit-muestras-p').textContent = `${k.muestrasDetalle ? `${k.muestrasDetalle}. ` : ''}Fijos al exhibidor para que tu cliente los pruebe. Nadie se los lleva.`;
  }
  if (k.loteTotal > 0) $('ac-kit-stock-p').textContent = `${k.loteTotal} llaveros listos para activar, para entregar a quien los compre.`;
  // Con el acuerdo ya firmado el kit se pliega para que la cuenta quede a la vista.
  $('ac-kit').open = d.estado === 'enviado';
}

async function cargar() {
  if (!token) return mostrarError('Falta el link completo del acuerdo. Pedile a NextTap que te lo vuelva a mandar.');
  let d;
  try {
    d = await api('');
  } catch (err) {
    return mostrarError(err.message);
  }
  pintarEncabezado(d);
  if (d.estado === 'vencido') return mostrarError('Este link venció. Pedile a NextTap uno nuevo.');
  if (d.estado !== 'enviado') return mostrarGate(d); // ya firmado: entra a su cuenta
  $('ac-comercio').textContent = d.comercio;
  const wa = d.canal === 'whatsapp';
  $('ac-mail').textContent = d.contactoEnmascarado;
  $('ac-verif-titulo').textContent = wa ? 'Primero, verificamos tu WhatsApp' : 'Primero, verificamos tu mail';
  $('ac-mailcopia-caja').hidden = !wa;
  $('ac-c3-texto').textContent = wa
    ? 'Acepto firmar electrónicamente y que mi WhatsApp verificado es mi domicilio para notificaciones.'
    : 'Acepto firmar electrónicamente y que mi mail verificado es mi domicilio para notificaciones.';
  $('ac-resumen').innerHTML = d.resumen.map((r) => `<li>${esc(r)}</li>`).join('');
  $('ac-clausulas').innerHTML = clausulasHtml(d.clausulas);
  $('ac-clausulas-2').innerHTML = clausulasHtml(d.clausulas);
  $('ac-c2-texto').textContent =
    `Voy a recibir ${d.unidades} llaveros${d.pendientes ? ` ahora y ${d.pendientes} más dentro de los ${d.diasEntregaPendiente} días` : ''}, el stand y las muestras, nuevos, sin activar y en perfecto estado. ` +
    `Entiendo que los llaveros que no devuelva, devuelva activados, dañados o con defectos los pago como vendidos (${d.precioRendicionTexto} c/u).`;
  $('ac-nombre').value = '';
  $('ac-local').value = d.comercio;
  // Lo que cargó NextTap viene precargado: el comercio lo confirma o lo corrige.
  $('ac-razon').value = d.prefill?.razonSocial || d.comercio;
  $('ac-domicilio').value = d.prefill?.domicilio || '';
  $('ac-muestras-caja').hidden = !d.datosMuestras;
  $('ac-c1-texto').textContent = `Leí y acepto el acuerdo y el anexo, incluida la cláusula 11 (confidencialidad, no copia y exclusividad en todos mis locales)${d.avalPersonal ? ' y la 13 (firmo también a título personal)' : ''}.`;
  mostrar('ac-paso-verificar');
}

async function pedirCodigo() {
  const nombre = $('ac-nombre-previo').value.trim().replace(/\s+/g, ' ');
  if (nombre.length < 5 || !nombre.includes(' ')) {
    estado('ac-verificar-estado', 'Escribí tu nombre y apellido para recibir el código.', 'error');
    $('ac-nombre-previo').focus();
    return;
  }
  $('ac-pedir-codigo').disabled = true;
  estado('ac-verificar-estado', 'Enviando…');
  try {
    const r = await api('/codigo', { nombre });
    $('ac-codigo-caja').hidden = false;
    $('ac-pedir-codigo').hidden = true;
    estado('ac-verificar-estado', r.canal === 'whatsapp' ? `Te lo mandamos por WhatsApp (${r.contactoEnmascarado}).` : `Te lo mandamos a ${r.contactoEnmascarado}. Revisá también spam.`, 'ok');
    $('ac-codigo').focus();
  } catch (err) {
    $('ac-pedir-codigo').disabled = false;
    estado('ac-verificar-estado', err.message, 'error');
  }
}

async function verificar() {
  estado('ac-verificar-estado', 'Verificando…');
  try {
    const r = await api('/verificar', { codigo: $('ac-codigo').value });
    sesion = r.sesion;
    // El nombre que dio al pedir el código ya viene cargado en el formulario de firma (lo puede corregir).
    $('ac-nombre').value = r.nombre || $('ac-nombre-previo').value.trim();
    mostrar('ac-paso-firmar');
  } catch (err) {
    estado('ac-verificar-estado', err.message, 'error');
  }
}

function actualizarBoton() {
  const ok = ['ac-c1', 'ac-c2', 'ac-c3'].every((id) => $(id).checked) && $('ac-firma').value.trim().length >= 5;
  $('ac-firmar').disabled = !ok;
}

async function firmar(e) {
  e.preventDefault();
  $('ac-firmar').disabled = true;
  estado('ac-firmar-estado', 'Firmando…');
  try {
    const r = await api('/firmar', {
      sesion,
      nombre: $('ac-nombre').value,
      documento: $('ac-documento').value,
      local: $('ac-local').value,
      domicilio: $('ac-domicilio').value,
      razonSocial: $('ac-razon').value,
      caracter: $('ac-caracter').value,
      cuitNegocio: $('ac-cuit-negocio').value,
      otrosLocales: $('ac-otros-locales').value,
      muestraWpp: $('ac-muestra-wpp').value,
      muestraAlias: $('ac-muestra-alias').value,
      mailCopia: $('ac-mailcopia').value,
      firmaNombre: $('ac-firma').value,
      aceptaContrato: $('ac-c1').checked,
      aceptaStock: $('ac-c2').checked,
      aceptaFirma: $('ac-c3').checked,
    });
    $('ac-anticipo').textContent = r.anticipoTexto;
    mostrar('ac-paso-listo');
  } catch (err) {
    estado('ac-firmar-estado', err.message, 'error');
    actualizarBoton();
  }
}

$('ac-pedir-codigo').addEventListener('click', pedirCodigo);
$('ac-reenviar').addEventListener('click', pedirCodigo);
$('ac-verificar').addEventListener('click', verificar);
$('ac-codigo').addEventListener('keydown', (e) => e.key === 'Enter' && verificar());
$('ac-form').addEventListener('submit', firmar);
for (const id of ['ac-c1', 'ac-c2', 'ac-c3']) $(id).addEventListener('change', actualizarBoton);
$('ac-firma').addEventListener('input', actualizarBoton);


// ---- Tu cuenta (acuerdo ya firmado) ----
let sesionCuenta = '';
const pesos = (n) => `$${Math.round(Number(n)).toLocaleString('es-AR')}`;
const fmtFecha = (v, hora = false) => {
  if (!v) return '—';
  const d = /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? new Date(`${v}T12:00:00`) : new Date(v);
  return d.toLocaleDateString('es-AR', { day: 'numeric', month: 'short', year: 'numeric', ...(hora ? { hour: '2-digit', minute: '2-digit' } : {}) });
};
const ESTADO_MOV = {
  confirmado: () => 'Confirmado',
  observado: () => 'Observaste este movimiento: NextTap lo revisa',
  anulado: () => 'Anulado',
  pendiente: (m) => (m.cargadoPor === 'admin' ? 'Falta tu confirmación' : 'Falta que lo confirme NextTap'),
};

function mostrarGate(d) {
  $('ac-gate-comercio').textContent = d.comercio;
  $('ac-gate-texto').innerHTML = `Para ver tu cuenta, verificamos tu ${d.canal === 'whatsapp' ? 'WhatsApp' : 'mail'}: <b>${esc(d.contactoEnmascarado)}</b>.`;
  mostrar('ac-paso-gate');
}

async function pedirCodigoGate() {
  $('ac-gate-pedir').disabled = true;
  estado('ac-gate-estado', 'Enviando…');
  try {
    const r = await api('/codigo', {});
    $('ac-gate-caja').hidden = false;
    $('ac-gate-pedir').hidden = true;
    estado('ac-gate-estado', r.canal === 'whatsapp' ? `Te lo mandamos por WhatsApp (${r.contactoEnmascarado}).` : `Te lo mandamos a ${r.contactoEnmascarado}. Revisá también spam.`, 'ok');
    $('ac-gate-codigo').focus();
  } catch (err) {
    $('ac-gate-pedir').disabled = false;
    estado('ac-gate-estado', err.message, 'error');
  }
}

async function verificarGate() {
  estado('ac-gate-estado', 'Verificando…');
  try {
    const r = await api('/verificar', { codigo: $('ac-gate-codigo').value });
    sesionCuenta = r.sesion;
    await cargarCuenta();
  } catch (err) {
    estado('ac-gate-estado', err.message, 'error');
  }
}

function movimientoHtml(m) {
  const quien = m.cargadoPor === 'admin' ? 'NextTap' : 'vos';
  return `<div class="ac-mov ac-mov--${m.estado}">
    <div class="ac-mov-top"><b>${esc(m.texto)}</b><span class="ac-mov-estado">${esc(ESTADO_MOV[m.estado](m))}</span></div>
    <small>${fmtFecha(m.fecha)} · lo cargó ${quien}${m.confirmadoEn ? ` · confirmado ${fmtFecha(m.confirmadoEn, true)}` : ''}</small>
    ${m.nota ? `<p class="ac-mov-nota">“${esc(m.nota)}”</p>` : ''}
    ${m.observacion ? `<p class="ac-mov-obs">Tu observación: ${esc(m.observacion)}</p>` : ''}
    ${m.anuladoMotivo ? `<p class="ac-mov-nota">Anulado: ${esc(m.anuladoMotivo)}</p>` : ''}
    ${m.puedeConfirmar || m.puedeObservar || m.puedeAnular ? `<div class="ac-mov-acc">
      ${m.puedeConfirmar ? `<button type="button" class="ac-btn" data-mov-confirmar="${m.id}">Confirmar</button>` : ''}
      ${m.puedeObservar ? `<button type="button" class="ac-btn ac-btn--sec" data-mov-observar="${m.id}">No coincide</button>` : ''}
      ${m.puedeAnular ? `<button type="button" class="ac-btn ac-btn--sec" data-mov-anular="${m.id}">Anular</button>` : ''}
    </div>` : ''}
  </div>`;
}

function pintarCuenta(d) {
  const c = d.cuenta;
  const faltan = [c.porEntregar.ig && `${c.porEntregar.ig} de Instagram`, c.porEntregar.wpp && `${c.porEntregar.wpp} de WhatsApp`, c.porEntregar.alias && `${c.porEntregar.alias} de Datos de transferencia`].filter(Boolean).join(' y ');
  const fila = (dt, dd, fuerte = false) => (dd ? `<div><dt>${esc(dt)}</dt><dd${fuerte ? ' class="ac-fuerte"' : ''}>${dd}</dd></div>` : '');
  $('ac-cuenta-kicker').textContent = `${d.comercio}${d.firmante ? ` · firmó ${d.firmante}` : ''}`;
  const aviso =
    d.estado === 'firmado' ? `Todavía no recibimos el anticipo de ${d.anticipoTexto}. Cuando llegue vas a ver acá las entregas.`
    : d.estado === 'saldado' ? 'Cuenta saldada ✓: la liquidación está confirmada por las dos partes y el saldo es cero.'
    : d.diaCobro ? `Día de cobro: ${fmtFecha(d.diaCobro)}.` : 'El día de cobro se fija con la fecha de la primera entrega.';
  $('ac-cuenta-aviso').textContent = aviso;
  const saldo = c.saldo > 0 ? `Debés ${pesos(c.saldo)}` : c.saldo < 0 ? `Tenés ${pesos(-c.saldo)} a tu favor` : 'En cero';
  $('ac-cuenta-resumen').innerHTML =
    d.estado === 'firmado'
      ? ''
      : [
          fila('Entregado', `${c.entregado.total} de ${c.esperado.total}${c.porEntregar.total ? ` · faltan ${faltan}` : ''}`),
          fila('Devuelto', c.devuelto.total ? String(c.devuelto.total) : ''),
          fila('En tu poder', String(c.enPoder.total)),
          fila('A rendir', `${pesos(c.importe)} (${c.enPoder.total} × ${pesos(c.precio)})`),
          fila('Anticipo', c.anticipo ? `− ${pesos(c.anticipo)}` : ''),
          fila('Pagos confirmados', c.pagosANextTap ? `− ${pesos(c.pagosANextTap)}` : ''),
          fila('Te devolvimos', c.reembolsos ? `+ ${pesos(c.reembolsos)}` : ''),
          fila('Saldo', saldo, true),
        ].join('');
  $('ac-cuenta-movs').innerHTML = d.movimientos.length
    ? d.movimientos.slice().reverse().map(movimientoHtml).join('')
    : '<p class="ac-cuenta-aviso">Todavía no hay movimientos.</p>';
  $('ac-pago-caja').hidden = d.estado !== 'pagado';
  const puedeMuestras = d.datosMuestras && (d.estado === 'firmado' || d.estado === 'pagado');
  $('ac-muestras-cuenta').hidden = !puedeMuestras;
  $('ac-muestras-actual').textContent =
    d.muestras.wpp || d.muestras.alias
      ? `Ahora cargados: WhatsApp ${d.muestras.wpp || '—'} · transferencia ${d.muestras.alias || '—'}.`
      : 'Todavía no cargaste nada: las muestras muestran el contacto de NextTap.';
  $('ac-pago-fecha').value = new Date().toLocaleDateString('en-CA');
  mostrar('ac-paso-cuenta');
}

async function cargarCuenta() {
  pintarCuenta(await api('/cuenta'));
}

async function accionMovimiento(ruta, cuerpo) {
  estado('ac-cuenta-estado', 'Guardando…');
  try {
    await api(ruta, cuerpo || {});
    estado('ac-cuenta-estado', 'Listo.', 'ok');
    await cargarCuenta();
  } catch (err) {
    estado('ac-cuenta-estado', err.message, 'error');
  }
}

async function avisarPago(e) {
  e.preventDefault();
  estado('ac-cuenta-estado', 'Enviando…');
  try {
    await api('/pagos', { monto: $('ac-pago-monto').value, via: $('ac-pago-via').value, fecha: $('ac-pago-fecha').value, nota: $('ac-pago-nota').value });
    $('ac-pago-monto').value = '';
    $('ac-pago-nota').value = '';
    await cargarCuenta();
    estado('ac-cuenta-estado', 'Avisamos a NextTap. Cuando lo confirme, suma a tu saldo.', 'ok');
  } catch (err) {
    estado('ac-cuenta-estado', err.message, 'error');
  }
}

$('ac-gate-pedir').addEventListener('click', pedirCodigoGate);
$('ac-gate-reenviar').addEventListener('click', pedirCodigoGate);
$('ac-gate-verificar').addEventListener('click', verificarGate);
$('ac-gate-codigo').addEventListener('keydown', (e) => e.key === 'Enter' && verificarGate());
$('ac-pago-form').addEventListener('submit', avisarPago);
$('ac-muestras-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  estado('ac-cuenta-estado', 'Guardando…');
  try {
    await api('/muestras', { wpp: $('ac-cuenta-muestra-wpp').value, alias: $('ac-cuenta-muestra-alias').value });
    $('ac-cuenta-muestra-wpp').value = '';
    $('ac-cuenta-muestra-alias').value = '';
    await cargarCuenta();
    estado('ac-cuenta-estado', 'Listo: NextTap programa tus muestras con esos datos.', 'ok');
  } catch (err) {
    estado('ac-cuenta-estado', err.message, 'error');
  }
});
$('ac-paso-cuenta').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.movConfirmar) {
    if (confirm('¿Confirmás este movimiento? Una vez confirmado no se puede borrar.')) accionMovimiento(`/movimientos/${b.dataset.movConfirmar}/confirmar`);
  } else if (b.dataset.movObservar) {
    const nota = prompt('¿Qué no coincide? Contanos y NextTap lo revisa.');
    if (nota) accionMovimiento(`/movimientos/${b.dataset.movObservar}/observar`, { nota });
  } else if (b.dataset.movAnular) {
    if (confirm('¿Anular este aviso de pago?')) accionMovimiento(`/movimientos/${b.dataset.movAnular}/anular`, { motivo: 'Lo cargué mal' });
  }
});

cargar();
