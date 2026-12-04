import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import { randomBytes, createHmac, createHash, timingSafeEqual } from 'node:crypto';
import { MercadoPagoConfig, Preference, Payment } from 'mercadopago';
import { db, asegurarTramosComision, TRAMOS_COMISION_DEFAULT } from './db.js';
import {
  calcularComisionVendedor,
  estadoModelo,
  tramosDeVendedor,
  fechaAR,
} from './comision.js';
import { generateOtp, hashValue, generateToken, generateLinkToken } from './otp.js';
import { validarPassword, crearLimitador } from './password.js';
import { enviarCorreo, correoDisponible, mailEntregaCoordinar, mailEntregaSalida, mailEntregaNoEstaba, mailEntregaRecordatorio, mailEntregaVencida, mailCompraComprador, mailVentaVendedor, mailActivacionGratis, mailRetiroComprador, mailRetiroVendedor } from './correo.js';
import { canalVerificacion, canalPorId, CAMPOS_COMPRADOR_VALIDOS } from './verificacion/index.js';
import { pantallaCustom } from './pantalla-custom.js';
import { pantallaWifi } from './pantalla-wifi.js';
import { DESTINO_TIPOS, DESTINO_META, normalizarDestino, resolverDestino, aUrlAbsoluta } from './destinos/index.js';
import { efemerideBloque } from './efemerides.js';
import { montarConsolaSticker } from './consola-sticker.js';
import { montarEdicionForzada } from './edicion-forzada.js';
import { montarConsolaB2 } from './consola-b2.js';
import { MODOS_ACTIVACION, modoDeLiberacion, crearLiberacion, crearModoActivacionRouter } from './modo-activacion.js';
import { crearDespachoRouter } from './despacho.js';
import {
  enviopackDisponible,
  PROVINCIAS_AR,
  esProvinciaValida,
  cotizarDomicilio,
  crearEnvio,
  etiquetaPdf,
} from './enviopack.js';
import {
  zonaGratisDe,
  zonasGratisActivas,
  hoyAR,
  sumarDiasHabiles,
  diasDisponibles,
  FRANJAS,
  esFranjaValida,
  PLAZO_DIAS_HABILES,
  DIAS_DEPOSITO,
  REENVIO_TEXTO_VERSION,
} from './entrega-propia.js';
import { enviarCapiPurchase, metaCapiDisponible } from './meta-capi.js';
import { enviarVentaPap, papDisponible, esPapVisitorId } from './pap.js';
import { enviarGaPurchase, ga4Disponible, esGaClientId, esGaSessionId } from './ga4.js';
import { TIPOS_CODIGO, MIN_RESERVA_CODIGO, normalizarCodigo, motivoNoUsable, aplicarCodigo } from './codigos-promo.js';
import { avisarAdmin, pesos, MIN_AVISO_SIN_PAGO } from './alertas-admin.js';
import { registrarTap, crearVisitasRouter, registrarAceptacionTyc, esVisitanteId } from './tracking.js';
import { crearSorteoRouter, crearSorteoAdminRouter } from './sorteo.js';
import { crearPapAdminRouter, crearAfiliadosPublicoRouter } from './pap-admin.js';
import { crearContactoEmpresasRouter } from './contacto-empresas.js';
import { crearContactosAdminRouter } from './contactos.js';
import { inicializarAcuerdos, crearAcuerdosAdminRouter, crearAcuerdosPublicoRouter } from './acuerdos.js';
import { crearPrivadoRouter } from './privado.js';
import {
  crearOrganizacionesRouter,
  crearOrganizacionesAdminRouter,
  organizacionDe,
  enviarImagenOrg,
} from './organizaciones.js';
import { paletaPantalla } from '../src/color-logo.js';

const PORT = process.env.PORT || 3001;
const OTP_TTL_MINUTES = 5;
const OTP_THROTTLE_SECONDS = 30;
const OTP_MAX_INTENTOS = 5; // fallos contra un mismo código antes de quemarlo
const SESSION_TTL_MINUTES = 30;
// Crear/cambiar la contraseña sin pedir la actual exige haber demostrado ser
// dueño del mail (código o Google) hace menos de esto.
const REAUTH_MINUTES = 10;

// Lote especial: stickers ya impresos sobre un material que NO admite candado
// físico (no se puede write-lock el chip) y que NO llevan ningún ID impreso.
// No nos interesa leer ni registrar su UID real — se dan de alta con un
// uid_nfc sentinel = LOTE_ESPECIAL_PREFIX + codigo_publico. Cuando el uid
// arranca con ese prefijo, el sticker sigue un flujo de venta aparte:
// quien lo tiene en la mano lo activa (posesión física = dueño legítimo),
// sin vendedor, sin pago y sin OTP previo. Ver activacion.html + /api/activacion.
const LOTE_ESPECIAL_PREFIX = '00000';
const esLoteEspecial = (uidNfc) => typeof uidNfc === 'string' && uidNfc.startsWith(LOTE_ESPECIAL_PREFIX);

// Vendedor por defecto del proceso de activación libre (lote especial): a él se
// le atribuye la venta al activar, y a él se le asigna el stock del lote al
// crearlo. Se resuelve por codigo_ref; sobreescribible por env var.
const LOTE_ESPECIAL_VENDEDOR_REF = process.env.LOTE_ESPECIAL_VENDEDOR_REF || 'marianovich';
async function vendedorEspecialId() {
  if (!LOTE_ESPECIAL_VENDEDOR_REF) return null;
  const v = await get('SELECT id FROM vendedores WHERE codigo_ref = ?', [LOTE_ESPECIAL_VENDEDOR_REF]);
  return v ? v.id : null;
}

// Login con Google — opcional, alternativo al WhatsApp+OTP (no lo reemplaza).
// Queda invisible hasta que se carguen estas tres variables de entorno.
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
const GOOGLE_REDIRECT_URI = process.env.GOOGLE_REDIRECT_URI || '';
const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:5173';
const GOOGLE_ENABLED = Boolean(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET && GOOGLE_REDIRECT_URI);
const GOOGLE_STATE_TTL_MS = 5 * 60_000;
const googleStates = new Map(); // state -> expira (ms) — CSRF del flujo OAuth, en memoria alcanza para esta escala

// Admin — login simple por contraseña compartida (el documento de requerimientos
// original dejaba esto "no definido"; esta es una decisión pragmática de MVP,
// pensada para un solo admin). Sin ADMIN_PASSWORD configurada, el panel queda
// inaccesible (no hay contraseña default).
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const ADMIN_SESSION_TTL_MINUTES = 60;

// Vendedor — login con WhatsApp + contraseña (a diferencia del comprador, que
// entra con OTP: el vendedor necesita entrar rápido y repetidas veces durante
// una jornada de venta, sin depender de recibir un WhatsApp cada vez). La
// contraseña la define/resetea el admin al cargar o editar el vendedor.
const VENDEDOR_SESSION_TTL_MINUTES = 60 * 12;

// Programación de chips en el taller (RS-01/RS-02): la clave de escritura de
// cada chip se DERIVA de secreto_maestro + uid_nfc — nunca se guarda en la
// base por chip. El único dato sensible a proteger es este secreto único.
const CHIP_MASTER_SECRET = process.env.CHIP_MASTER_SECRET || '';
// URL pública del router (este mismo backend) — es lo que se graba en el chip.
const PUBLIC_ROUTER_BASE = process.env.PUBLIC_ROUTER_BASE || `http://localhost:${process.env.PORT || 3001}`;
// URL pública de ESTE backend. El webhook de Mercado Pago tiene que pegarle a
// Render directo — PUBLIC_ROUTER_BASE puede apuntar al dominio del frontend
// (para que los links /v/ queden lindos), y ahí el webhook daría 404. Render
// setea RENDER_EXTERNAL_URL solo; en local cae a PUBLIC_ROUTER_BASE.
const API_PUBLIC_URL =
  process.env.RENDER_EXTERNAL_URL || process.env.API_PUBLIC_URL || PUBLIC_ROUTER_BASE;

// Pagos — Mercado Pago Checkout Pro. Sin MP_ACCESS_TOKEN configurada, los
// endpoints de venta/pago quedan inactivos (mismo patrón que Google Sign-In).
const MP_ACCESS_TOKEN = process.env.MP_ACCESS_TOKEN || '';
const MP_ENABLED = Boolean(MP_ACCESS_TOKEN);
const mpClient = MP_ENABLED ? new MercadoPagoConfig({ accessToken: MP_ACCESS_TOKEN }) : null;
// 'suelto' = sticker NFC sin impreso 3D (sin case) — se representa con
// modelo = NULL en la tabla stickers, tanto para stock todavía sin asignar
// como, una vez con vendedor, para stock deliberadamente destinado a
// venderse suelto (no hay forma de distinguir ambos casos en el inventario;
// la distinción solo importa al momento de la venta). El precio de cada
// modelo (mismo para cualquier función) vive en la tabla `precios` (ver /api/admin/precios).

function deriveChipPassword(uidNfc) {
  // Hex de 8 bytes — el software de programación del chip suele necesitar
  // recortar/adaptar esto al tamaño exacto que pida su PWD_AUTH (ej. NTAG
  // 213/215/216 usa PWD de 4 bytes). La fórmula es lo que importa: siempre
  // reproducible a partir del secreto maestro + el UID, nunca almacenada.
  return createHmac('sha256', CHIP_MASTER_SECRET).update(uidNfc).digest('hex').slice(0, 16);
}

function deriveChipPack(uidNfc) {
  // Mismo secreto + UID que PWD_AUTH, con un sufijo distinto para que no dé
  // el mismo hash — así el PACK es igual de reproducible sin depender de que
  // alguien lo recuerde a mano (ver 01a - Programación física del chip).
  // NTAG213/215/216 usa PACK de 2 bytes.
  return createHmac('sha256', CHIP_MASTER_SECRET).update(`${uidNfc}:pack`).digest('hex').slice(0, 4);
}

const app = express();
app.disable('x-powered-by');

// CORS: solo el front propio puede llamar a la API desde un navegador. Pedidos
// sin Origin (webhook de MP, taps del chip, curl) pasan igual — CORS no los
// frena. CORS_ORIGINS (coma) suma orígenes extra, ej. un preview de Vercel.
const ORIGENES_PERMITIDOS = new Set(
  [
    FRONTEND_URL,
    PUBLIC_ROUTER_BASE,
    'https://next-tap.tech',
    'https://www.next-tap.tech',
    ...(process.env.CORS_ORIGINS || '').split(','),
  ]
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean)
);
const ES_LOCALHOST = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
app.use(
  cors({
    origin: (origin, cb) =>
      cb(null, !origin || ORIGENES_PERMITIDOS.has(origin) || (process.env.NODE_ENV !== 'production' && ES_LOCALHOST.test(origin))),
  })
);
app.use(express.json());

// Páginas vistas de la landing (beacon anónimo, ver server/tracking.js).
app.use('/api', crearVisitasRouter());

// Sorteo de Instagram (disfraz del cubo QR) — ver server/sorteo.js.
app.use('/api/sorteo', crearSorteoRouter());

// Formulario de contacto de empresas.html — ver server/contacto-empresas.js.
app.use('/api', crearContactoEmpresasRouter());
// Valida el código de agencia de /mail/afiliados.html (ver server/pap-admin.js).
app.use('/api', crearAfiliadosPublicoRouter());

// Acuerdos con minoristas (link de firma del comercio). Ver server/acuerdos.js.
await inicializarAcuerdos(db);
const ACUERDOS_DEPS = { db, enviarCorreo, correoDisponible, avisarAdmin, frontendUrl: process.env.FRONTEND_URL || 'https://next-tap.tech' };
app.use('/api/acuerdos', crearAcuerdosPublicoRouter(ACUERDOS_DEPS));
// Paneles admin y vendedor: el HTML/JS solo se entrega con sesión (server/privado.js).
app.use('/privado', crearPrivadoRouter({ get, hashValue, puerto: process.env.PORT || 3001 }));

// Organizaciones (cuenta de empresa): nombre + imagen de la pantalla del tap —
// ver server/organizaciones.js.
// Resetear = reescritura maestra: borra a la persona, su contacto y la venta,
// y deja el llavero activable gratis para que lo active otra persona.
app.use(
  '/api',
  crearOrganizacionesRouter({
    requireAuth,
    resetearSticker: async (sticker, motivo) => {
      // Todavía sin activar y ya activable: no hay nada que borrar.
      if (sticker.estado === 'en_stock' && (await liberacionVigente(sticker.id))) return { status: 200, body: { ok: true } };
      return crearLiberacion(MODO_DEPS, { sticker, gratis: true, motivo, forzar: true });
    },
  })
);

function isoInMinutes(minutes) {
  return new Date(Date.now() + minutes * 60_000).toISOString();
}

function generateCodigoPublico() {
  // No secuencial (RS-03) — evita que se puedan barrer URLs tipo /v/A100, /v/A101...
  return randomBytes(5).toString('base64url').replace(/[^a-z0-9]/gi, '').slice(0, 6).toLowerCase();
}
function generateUidNfc() {
  return randomBytes(4).toString('hex');
}

// Minutos que el código de retiro sigue siendo válido antes de contar como
// no-show (ver "Cola de entrega y botón de despacho" en el vault).
const RETIRO_TTL_MIN = Number(process.env.RETIRO_TTL_MIN) || 120;

// Código de retiro: 4 dígitos que el comprador le muestra al vendedor en la
// feria. Único entre las ventas que todavía están esperando en la cola —
// reciclable una vez entregada/vencida esa venta.
async function generarCodigoRetiro() {
  for (let i = 0; i < 40; i++) {
    const cand = String(randomBytes(2).readUInt16BE(0) % 10000).padStart(4, '0');
    const choca = await get(
      `SELECT 1 FROM ventas WHERE codigo_retiro = ? AND retiro_estado IN ('pendiente', 'ausente')`,
      [cand]
    );
    if (!choca) return cand;
  }
  // Fallback ultra improbable: 4 dígitos con colisión 40 veces seguidas.
  return String(Date.now() % 10000).padStart(4, '0');
}

async function get(sql, args = []) {
  const res = await db.execute({ sql, args });
  return res.rows[0] || null;
}
async function all(sql, args = []) {
  const res = await db.execute({ sql, args });
  return res.rows;
}
async function run(sql, args = []) {
  const res = await db.execute({ sql, args });
  return { lastInsertRowid: res.rows[0]?.id ?? null, rowsAffected: res.rowsAffected };
}

// --- Ciclo de vida del sticker (SCD tipo 2, ver server/db.js) ---
// El estado "actual" de un sticker nunca se pisa con UPDATE: se cierra la
// fila vigente en sticker_estados y se inserta una nueva con los campos
// mergeados. `stickers_actual` (vista) expone siempre la fila vigente.

function derivarEtapa({ comprador_id, vendedor_id, modelo }) {
  if (comprador_id) return 'vendido';
  if (vendedor_id) return 'en_vendedor';
  if (modelo) return 'con_modelo';
  return 'en_lote';
}

// Crea la primera fila de estado de un sticker recién registrado (alta de UID).
async function crearEstadoInicial(stickerId, { modelo = null, funcion = null, vendedorId = null } = {}) {
  const etapa = derivarEtapa({ comprador_id: null, vendedor_id: vendedorId, modelo });
  const estado = 'en_stock';
  await run(
    `INSERT INTO sticker_estados (sticker_id, etapa, modelo, funcion, vendedor_id, comprador_id, estado)
     VALUES (?, ?, ?, ?, ?, NULL, ?)`,
    [stickerId, etapa, modelo, funcion, vendedorId, estado]
  );
}

// Cierra la fila vigente de un sticker y abre una nueva con los campos de
// `patch` mergeados sobre el estado actual (lo no especificado se conserva).
async function transicionarSticker(stickerId, patch) {
  const actual = await get('SELECT * FROM stickers_actual WHERE id = ?', [stickerId]);
  if (!actual) throw new Error(`Sticker ${stickerId} no encontrado.`);

  const siguiente = {
    modelo: 'modelo' in patch ? patch.modelo : actual.modelo,
    funcion: 'funcion' in patch ? patch.funcion : actual.funcion,
    vendedor_id: 'vendedor_id' in patch ? patch.vendedor_id : actual.vendedor_id,
    comprador_id: 'comprador_id' in patch ? patch.comprador_id : actual.comprador_id,
    estado: 'estado' in patch ? patch.estado : actual.estado,
  };
  siguiente.etapa = derivarEtapa(siguiente);

  await run('UPDATE sticker_estados SET vigente_hasta = NOW() WHERE sticker_id = ? AND vigente_hasta IS NULL', [
    stickerId,
  ]);
  await run(
    `INSERT INTO sticker_estados (sticker_id, etapa, modelo, funcion, vendedor_id, comprador_id, estado)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [stickerId, siguiente.etapa, siguiente.modelo, siguiente.funcion, siguiente.vendedor_id, siguiente.comprador_id, siguiente.estado]
  );
  return siguiente;
}

// --- Activación liberada (ver "Activación liberada" en el vault NextTap - Knowledge) ---
// Una liberación es un permiso para activar un sticker GRATIS (sin Mercado Pago).
// Está "vigente" mientras no se usó, no se revocó y no venció.
async function liberacionVigente(stickerId) {
  return get(
    `SELECT * FROM activaciones_liberadas
      WHERE sticker_id = ? AND usada_en IS NULL AND revocada_en IS NULL
        AND (expira_en IS NULL OR expira_en > NOW())
      ORDER BY id DESC LIMIT 1`,
    [stickerId]
  );
}

// Foto del estado actual de un sticker, para el antes/después de la bitácora.
async function snapshotSticker(stickerId) {
  const s = await get(
    'SELECT estado, funcion, modelo, vendedor_id, comprador_id FROM stickers_actual WHERE id = ?',
    [stickerId]
  );
  if (!s) return null;
  const d = await get('SELECT tipo, valor FROM destinos WHERE sticker_id = ?', [stickerId]);
  return { ...s, destino: d ? `${d.tipo}:${d.valor}` : null };
}

// Bitácora de acciones manuales del admin (sticker_eventos_admin) — el "porqué"
// que sticker_estados no guarda.
async function registrarEventoAdmin(stickerId, tipo, { antes = null, despues = null, motivo = null } = {}) {
  await run(
    `INSERT INTO sticker_eventos_admin (sticker_id, tipo, antes, despues, motivo) VALUES (?, ?, ?, ?, ?)`,
    [stickerId, tipo, antes ? JSON.stringify(antes) : null, despues ? JSON.stringify(despues) : null, motivo || null]
  );
}

// Consola de stickers (modal "Editar sticker" del panel) — módulo aparte para
// no entreverar este archivo. Ver server/consola-sticker.js.
montarConsolaSticker(app, {
  get,
  run,
  requireAdmin,
  transicionarSticker,
  registrarEventoAdmin,
  esLoteEspecial,
  DESTINO_TIPOS,
});

// Edición forzada (botón 🧪 del panel, para pruebas) — función + valor del
// destino de cualquier chip, sin importar estado. Ver server/edicion-forzada.js.
montarEdicionForzada(app, {
  get,
  run,
  requireAdmin,
  transicionarSticker,
  registrarEventoAdmin,
  DESTINO_TIPOS,
  DESTINO_META,
  normalizarDestino,
  PUBLIC_ROUTER_BASE,
});

// Editar sticker B2 (botón del panel, solo con la APK "NextTap Chips"): escribe
// el link y bloquea el chip con su clave derivada. Ver server/consola-b2.js.
montarConsolaB2(app, {
  get,
  run,
  requireAdmin,
  registrarEventoAdmin,
  deriveChipPassword,
  deriveChipPack,
  CHIP_MASTER_SECRET,
  PUBLIC_ROUTER_BASE,
});

// --- Auth: OTP passwordless, canal de verificación intercambiable (RF-12/RF-13) ---
//
// El código de un solo uso se manda por el canal activo (`canalVerificacion`:
// email hoy, whatsapp cuando se active). La columna `otp_sessions.whatsapp`
// guarda el "destino" sea cual sea el canal — se llama así por historia, no
// implica que sea un teléfono. `otp_sessions.canal` deja registrado con qué
// canal se emitió, así el /verify sabe con qué campo identificar al comprador
// aunque el canal activo cambie entremedio.

app.post('/api/auth/otp/request', async (req, res) => {
  const canal = canalVerificacion;
  const bruto = req.body?.destino ?? req.body?.whatsapp ?? req.body?.email ?? '';
  const destino = canal.normalizarDestino(bruto);
  if (!destino) return res.status(400).json({ error: `Ingresá un ${canal.nombre} válido.` });

  const throttleCutoff = new Date(Date.now() - OTP_THROTTLE_SECONDS * 1000).toISOString();
  const recent = await get(
    `SELECT id FROM otp_sessions WHERE whatsapp = ? AND usado = 0 AND creado_en > ? ORDER BY id DESC LIMIT 1`,
    [destino, throttleCutoff]
  );
  if (recent) {
    return res.status(429).json({ error: 'Esperá unos segundos antes de pedir otro código.' });
  }

  const code = generateOtp();
  await run('INSERT INTO otp_sessions (whatsapp, canal, codigo_hash, expira) VALUES (?, ?, ?, ?)', [
    destino,
    canal.id,
    hashValue(code),
    isoInMinutes(OTP_TTL_MINUTES),
  ]);

  if (canal.disponible) {
    try {
      await canal.enviarCodigo(destino, code);
    } catch (err) {
      console.error(`[OTP] Falló el envío por ${canal.id}:`, err.message);
      return res.status(502).json({ error: `No se pudo enviar el código por ${canal.nombre}. Probá de nuevo.` });
    }
    return res.json({ ok: true });
  }

  // Sin credenciales del canal: modo demo.
  console.log(`[OTP demo] Código para ${destino} (${canal.id}): ${code} (expira en ${OTP_TTL_MINUTES} min)`);

  // DEV ONLY: nunca devolver el código en la respuesta en producción — acá
  // reemplaza al envío real mientras el canal no tenga credenciales cargadas.
  res.json({ ok: true, debug_otp: code });
});

// Sesión del comprador. `metodo` queda registrado para saber si es una sesión
// "fuerte" (dueño del mail demostrado: otp/google) al crear la contraseña.
async function crearSesionComprador(compradorId, metodo) {
  const token = generateToken();
  await run('INSERT INTO sesiones (comprador_id, token_hash, expira, metodo) VALUES (?, ?, ?, ?)', [
    compradorId,
    hashValue(token),
    isoInMinutes(SESSION_TTL_MINUTES),
    metodo,
  ]);
  return token;
}

// Tope por IP de intentos fallidos de login (código o contraseña), aparte del
// tope por código: frena a quien prueba contra muchos mails distintos.
const loginFallosPorIp = crearLimitador({ max: 30, ventanaMs: 15 * 60_000 });
const passwordFallosPorEmail = crearLimitador({ max: 5, ventanaMs: 15 * 60_000 });
const vendedorFallosPorCuenta = crearLimitador({ max: 5, ventanaMs: 15 * 60_000 });
const DEMASIADOS_INTENTOS = 'Demasiados intentos. Esperá unos minutos y probá de nuevo.';

app.post('/api/auth/otp/verify', async (req, res) => {
  const brutoDestino = req.body?.destino ?? req.body?.whatsapp ?? req.body?.email ?? '';
  const destino = canalVerificacion.normalizarDestino(brutoDestino) || String(brutoDestino).trim();
  const code = String(req.body?.code || '').trim();
  if (!destino || !code) return res.status(400).json({ error: 'Faltan datos.' });

  const ip = req.ip || 'unknown';
  if (!loginFallosPorIp.permitido(ip)) return res.status(429).json({ error: DEMASIADOS_INTENTOS });

  const otp = await get(
    `SELECT * FROM otp_sessions WHERE whatsapp = ? AND usado = 0 AND expira > NOW() ORDER BY id DESC LIMIT 1`,
    [destino]
  );

  if (!otp) {
    loginFallosPorIp.registrarFallo(ip);
    return res.status(401).json({ error: 'Código inválido o expirado. Pedí uno nuevo.' });
  }
  if (otp.codigo_hash !== hashValue(code)) {
    loginFallosPorIp.registrarFallo(ip);
    const intentos = otp.intentos + 1;
    // Al llegar al tope el código se quema: hay que pedir otro (que a su vez
    // tiene el throttle de /otp/request). Así no se puede barrer el millón.
    await run('UPDATE otp_sessions SET intentos = ?, usado = ? WHERE id = ?', [
      intentos,
      intentos >= OTP_MAX_INTENTOS ? 1 : 0,
      otp.id,
    ]);
    const restantes = OTP_MAX_INTENTOS - intentos;
    return res.status(401).json({
      error:
        restantes > 0
          ? `Código incorrecto. ${restantes === 1 ? 'Te queda 1 intento' : `Te quedan ${restantes} intentos`}.`
          : 'Código incorrecto. Pedí un código nuevo.',
    });
  }

  await run('UPDATE otp_sessions SET usado = 1 WHERE id = ?', [otp.id]);

  // Con qué campo de `compradores` se identifica quien acaba de verificar,
  // según el canal que emitió el OTP (con fallback al canal activo).
  const canalEmisor = canalPorId(otp.canal) || canalVerificacion;
  const campo = canalEmisor.campoComprador;
  if (!CAMPOS_COMPRADOR_VALIDOS.includes(campo)) {
    return res.status(500).json({ error: 'Canal de verificación mal configurado.' });
  }

  let comprador = await get(`SELECT * FROM compradores WHERE ${campo} = ?`, [destino]);
  if (!comprador) {
    const result = await run(`INSERT INTO compradores (${campo}) VALUES (?)`, [destino]);
    comprador = await get('SELECT * FROM compradores WHERE id = ?', [result.lastInsertRowid]);
  }
  if (campo === 'email') {
    await run('UPDATE compradores SET email_verificado_en = NOW() WHERE id = ?', [comprador.id]);
  }

  const token = await crearSesionComprador(comprador.id, 'otp');

  res.json({
    token,
    comprador: { id: comprador.id, whatsapp: comprador.whatsapp, nombre: comprador.nombre, email: comprador.email },
  });
});

// Link "Activar mi cuenta" del primer mail al comprador. Solo se genera si la
// cuenta tiene mail y todavía no tiene contraseña (cuenta nueva): para quien ya
// la tiene el mail no lleva un login directo. Un solo uso; vence a los 7 días.
const ENLACE_ACCESO_MINUTES = 7 * 24 * 60;
async function crearEnlaceAcceso(compradorId) {
  const c = await get('SELECT email, password_hash FROM compradores WHERE id = ?', [compradorId]);
  if (!c?.email || c.password_hash) return null;
  const token = generateToken();
  await run('INSERT INTO enlaces_acceso (comprador_id, token_hash, expira) VALUES (?, ?, ?)', [
    compradorId,
    hashValue(token),
    isoInMinutes(ENLACE_ACCESO_MINUTES),
  ]);
  return `${FRONTEND_URL}/mi-panel.html?acceso=${token}`;
}

// Canje del link: abre una sesión "fuerte" (como un código) y marca el mail
// como verificado, porque el link solo llegó a esa casilla. El UPDATE es el
// que lo consume, así dos pedidos a la vez no lo usan dos veces.
app.post('/api/auth/enlace', async (req, res) => {
  const token = String(req.body?.token || '').trim();
  const ip = req.ip || 'unknown';
  if (!loginFallosPorIp.permitido(ip)) return res.status(429).json({ error: DEMASIADOS_INTENTOS });
  const invalido = () => {
    loginFallosPorIp.registrarFallo(ip);
    return res.status(401).json({ error: 'Este link ya se usó o venció. Entrá con tu mail y te mandamos un código.' });
  };
  if (!/^[a-f0-9]{64}$/.test(token)) return invalido();

  const consumido = await run(
    'UPDATE enlaces_acceso SET usado_en = NOW() WHERE token_hash = ? AND usado_en IS NULL AND expira > NOW()',
    [hashValue(token)]
  );
  if (!consumido.rowsAffected) return invalido();

  const enlace = await get('SELECT comprador_id FROM enlaces_acceso WHERE token_hash = ?', [hashValue(token)]);
  const comprador = await get('SELECT * FROM compradores WHERE id = ?', [enlace.comprador_id]);
  if (!comprador) return invalido();
  if (comprador.email) {
    await run('UPDATE compradores SET email_verificado_en = COALESCE(email_verificado_en, NOW()) WHERE id = ?', [comprador.id]);
  }
  const sesionToken = await crearSesionComprador(comprador.id, 'otp');
  res.json({
    token: sesionToken,
    comprador: { id: comprador.id, whatsapp: comprador.whatsapp, nombre: comprador.nombre, email: comprador.email },
  });
});

// Login con contraseña (opcional — solo para quien la creó desde Mi panel). El
// código por mail sigue funcionando siempre y es también el "me olvidé la
// contraseña": no hay flujo de reseteo aparte.
// Hash de relleno para comparar aunque el mail no exista / no tenga contraseña:
// así el tiempo de respuesta no delata qué mails tienen cuenta.
const HASH_RELLENO = bcrypt.hashSync(generateToken(), 10);

app.post('/api/auth/password/login', async (req, res) => {
  const email = normalizarEmail(req.body?.email);
  const password = String(req.body?.password ?? '');
  if (!email || !password) return res.status(400).json({ error: 'Completá tu mail y tu contraseña.' });

  const ip = req.ip || 'unknown';
  if (!loginFallosPorIp.permitido(ip) || !passwordFallosPorEmail.permitido(email)) {
    return res.status(429).json({ error: DEMASIADOS_INTENTOS });
  }

  const comprador = await get('SELECT * FROM compradores WHERE LOWER(email) = ?', [email]);
  const ok = await bcrypt.compare(password, comprador?.password_hash || HASH_RELLENO);
  if (!comprador || !comprador.password_hash || !ok) {
    loginFallosPorIp.registrarFallo(ip);
    passwordFallosPorEmail.registrarFallo(email);
    return res.status(401).json({ error: 'Mail o contraseña incorrectos.' });
  }
  passwordFallosPorEmail.limpiar(email);

  const token = await crearSesionComprador(comprador.id, 'password');
  res.json({
    token,
    comprador: { id: comprador.id, whatsapp: comprador.whatsapp, nombre: comprador.nombre, email: comprador.email },
  });
});

function normalizarEmail(raw) {
  const t = String(raw || '').trim().toLowerCase();
  return ES_EMAIL(t) ? t : null;
}

app.get('/api/auth/config', async (req, res) => {
  // Zonas con envío gratis (cartel del wizard). Si la consulta falla, el
  // checkout sigue andando sin el cartel.
  const zonasGratis = await zonasGratisActivas().catch(() => []);
  res.json({
    googleEnabled: GOOGLE_ENABLED,
    verificacion: {
      canal: canalVerificacion.id,
      nombre: canalVerificacion.nombre,
      tipoInput: canalVerificacion.tipoInput,
      placeholder: canalVerificacion.placeholder,
      // true = manda el código por mail de verdad. false = modo demo (lo
      // devuelve en la respuesta / lo loguea). Para diagnóstico de config.
      disponible: canalVerificacion.disponible,
    },
    destinos: DESTINO_TIPOS.map((id) => ({ id, ...DESTINO_META[id] })),
    // Envío a domicilio (compra online). Si no está configurado Enviopack, el
    // wizard oculta el paso de envío y cobra solo los stickers.
    envio: {
      habilitado: enviopackDisponible,
      provincias: PROVINCIAS_AR,
      // Reglas de la entrega propia (envío gratis en mano) para los textos del wizard.
      entregaPropia: { plazoDiasHabiles: PLAZO_DIAS_HABILES, diasDeposito: DIAS_DEPOSITO, zonas: zonasGratis },
    },
  });
});

app.get('/api/auth/google/start', (req, res) => {
  if (!GOOGLE_ENABLED) {
    return res.redirect(`${FRONTEND_URL}/mi-panel.html?google_error=not_configured`);
  }
  const state = generateToken();
  googleStates.set(state, Date.now() + GOOGLE_STATE_TTL_MS);

  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', GOOGLE_CLIENT_ID);
  url.searchParams.set('redirect_uri', GOOGLE_REDIRECT_URI);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid email');
  url.searchParams.set('state', state);
  url.searchParams.set('prompt', 'select_account');
  res.redirect(url.toString());
});

app.get('/api/auth/google/callback', async (req, res) => {
  const { code, state } = req.query;
  const stateExpira = googleStates.get(state);
  googleStates.delete(state);

  if (!GOOGLE_ENABLED || !code || !stateExpira || stateExpira < Date.now()) {
    return res.redirect(`${FRONTEND_URL}/mi-panel.html?google_error=invalid_state`);
  }

  try {
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: String(code),
        client_id: GOOGLE_CLIENT_ID,
        client_secret: GOOGLE_CLIENT_SECRET,
        redirect_uri: GOOGLE_REDIRECT_URI,
        grant_type: 'authorization_code',
      }),
    });
    const tokenData = await tokenRes.json();
    if (!tokenRes.ok) throw new Error(tokenData.error || 'No se pudo canjear el código de Google.');

    const profileRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    const profile = await profileRes.json();
    if (!profileRes.ok || !profile.sub) throw new Error('No se pudo leer el perfil de Google.');

    // Solo confiamos en el mail de Google si Google dice que está verificado:
    // si no, cualquiera podría crear una cuenta de Google con un mail ajeno y
    // quedar enganchado a la cuenta NextTap de ese mail.
    const email = profile.email_verified === true && profile.email ? String(profile.email).trim().toLowerCase() : null;
    if (!email) {
      return res.redirect(`${FRONTEND_URL}/mi-panel.html?google_error=email_no_verificado`);
    }

    let comprador = await get('SELECT * FROM compradores WHERE google_id = ?', [profile.sub]);
    if (!comprador) {
      comprador = await get('SELECT * FROM compradores WHERE LOWER(email) = ?', [email]);
      if (comprador) {
        await run('UPDATE compradores SET google_id = ? WHERE id = ?', [profile.sub, comprador.id]);
      }
    }
    if (!comprador) {
      const result = await run('INSERT INTO compradores (google_id, email, nombre) VALUES (?, ?, ?)', [
        profile.sub,
        email,
        profile.name || null,
      ]);
      comprador = await get('SELECT * FROM compradores WHERE id = ?', [result.lastInsertRowid]);
    }
    if (comprador.email && comprador.email.toLowerCase() === email) {
      await run('UPDATE compradores SET email_verificado_en = NOW() WHERE id = ?', [comprador.id]);
    }

    const token = await crearSesionComprador(comprador.id, 'google');

    res.redirect(`${FRONTEND_URL}/mi-panel.html?token=${token}`);
  } catch (err) {
    console.error('[Google OAuth] error:', err.message);
    res.redirect(`${FRONTEND_URL}/mi-panel.html?google_error=server_error`);
  }
});

app.delete('/api/auth/session', async (req, res) => {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (token) await run('DELETE FROM sesiones WHERE token_hash = ?', [hashValue(token)]);
  res.status(204).end();
});

// RF-15b: la sesión de edición expira tras inactividad corta — ventana deslizante.
async function requireAuth(req, res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return res.status(401).json({ error: 'Falta autenticación.' });

  const tokenHash = hashValue(token);
  const sesion = await get(`SELECT * FROM sesiones WHERE token_hash = ? AND expira > NOW()`, [tokenHash]);
  if (!sesion) return res.status(401).json({ error: 'Sesión inválida o expirada.' });

  await run('UPDATE sesiones SET expira = ? WHERE id = ?', [isoInMinutes(SESSION_TTL_MINUTES), sesion.id]);

  req.sesion = sesion;
  req.comprador = await get('SELECT * FROM compradores WHERE id = ?', [sesion.comprador_id]);
  next();
}

// Sesión abierta con código o Google hace menos de REAUTH_MINUTES: prueba
// fresca de que quien está del otro lado es dueño del mail.
function sesionReciente(sesion) {
  return (
    ['otp', 'google'].includes(sesion.metodo) &&
    new Date(sesion.creado_en).getTime() > Date.now() - REAUTH_MINUTES * 60_000
  );
}

// --- Panel del comprador (/mi-panel) ---

// El mail NO se edita desde el panel: es la identidad con la que se entra y se
// verifica en cada login (código o Google). Cambiarlo sin verificar el nuevo
// dejaría perder la cuenta o apropiarse de un mail ajeno.
app.get('/api/me', requireAuth, async (req, res) => {
  const { id, whatsapp, nombre, email, password_hash, email_verificado_en } = req.comprador;
  res.json({
    id,
    whatsapp,
    nombre,
    email,
    emailVerificado: Boolean(email_verificado_en),
    tienePassword: Boolean(password_hash),
    // Cuenta de empresa: { nombre, imagenUrl } — null si es una cuenta común.
    organizacion: await organizacionDe(id),
  });
});

// Crear o cambiar la contraseña. Como en cualquier cuenta:
//  - Cambiarla desde el panel: con la contraseña actual (si se manda, tiene
//    que ser correcta, sin excepciones).
//  - "Olvidé mi contraseña" / primera vez: sin la actual, pero solo con una
//    sesión recién abierta por código o Google (demostró ser dueño del mail).
// Si no alcanza, responde needsReauth y el panel pide un código por mail.
app.post('/api/me/password', requireAuth, async (req, res) => {
  const comprador = req.comprador;
  if (!comprador.email) {
    return res.status(400).json({ error: 'Tu cuenta no tiene mail: seguí entrando con código.' });
  }
  const nueva = String(req.body?.password ?? '');
  const actual = String(req.body?.passwordActual ?? '');

  let autorizado = !actual && sesionReciente(req.sesion);
  if (actual && comprador.password_hash) {
    const ip = req.ip || 'unknown';
    if (!passwordFallosPorEmail.permitido(comprador.email)) {
      return res.status(429).json({ error: DEMASIADOS_INTENTOS });
    }
    autorizado = await bcrypt.compare(actual, comprador.password_hash);
    if (!autorizado) {
      passwordFallosPorEmail.registrarFallo(comprador.email);
      loginFallosPorIp.registrarFallo(ip);
      return res.status(401).json({ error: 'La contraseña actual no es correcta.' });
    }
  }
  if (!autorizado) {
    return res.status(403).json({
      error: 'Por seguridad, confirmá que sos vos con un código que te mandamos al mail.',
      needsReauth: true,
    });
  }

  const error = await validarPassword(nueva, { email: comprador.email });
  if (error) return res.status(400).json({ error });

  const hash = await bcrypt.hash(nueva, BCRYPT_ROUNDS);
  await run('UPDATE compradores SET password_hash = ?, password_actualizado_en = NOW() WHERE id = ?', [
    hash,
    comprador.id,
  ]);
  // Cierra todas las demás sesiones: si alguien más tenía una abierta, afuera.
  await run('DELETE FROM sesiones WHERE comprador_id = ? AND id <> ?', [comprador.id, req.sesion.id]);

  const habiaPassword = Boolean(comprador.password_hash);
  enviarCorreo({
    to: comprador.email,
    subject: habiaPassword ? 'Cambiaste tu contraseña de NextTap' : 'Creaste una contraseña en NextTap',
    text:
      `${habiaPassword ? 'Se cambió' : 'Se creó'} la contraseña de tu cuenta de NextTap (${comprador.email}).\n\n` +
      'Si fuiste vos, no tenés que hacer nada. Si no fuiste vos, entrá a Mi panel con un código por mail ' +
      'y cambiala desde ahí: eso cierra cualquier otra sesión abierta.',
  });

  res.json({ ok: true, tienePassword: true });
});

app.get('/api/me/stickers', requireAuth, async (req, res) => {
  const rows = await all(
    `SELECT s.id, s.codigo_publico, s.estado, s.modelo, s.funcion, d.tipo AS destino_tipo, d.valor AS destino_valor, d.actualizado_en AS destino_actualizado_en,
            EXISTS (SELECT 1 FROM organizacion_stickers os WHERE os.sticker_id = s.id) AS de_empresa,
            EXISTS (SELECT 1 FROM stickers_bloqueados sb WHERE sb.sticker_id = s.id AND sb.comprador_id = s.comprador_id) AS bloqueado
       FROM stickers_actual s
       LEFT JOIN destinos d ON d.sticker_id = s.id
       WHERE s.comprador_id = ?
       ORDER BY s.id`,
    [req.comprador.id]
  );

  res.json(
    rows.map((r) => ({
      id: r.id,
      codigoPublico: r.codigo_publico,
      estado: r.estado,
      modelo: r.modelo,
      // Función asignada por el admin (fija, no la elige el comprador). Si está
      // seteada, Mi panel solo deja editar el valor del destino, no el tipo.
      funcion: r.funcion || null,
      // Llavero de una empresa: lo resetea la empresa, no la persona.
      deEmpresa: Boolean(r.de_empresa),
      // Bloqueado por su dueño: el tap no abre nada hasta que lo desbloquee.
      bloqueado: Boolean(r.bloqueado),
      destino: r.destino_tipo ? { tipo: r.destino_tipo, valor: r.destino_valor, actualizadoEn: r.destino_actualizado_en } : null,
    }))
  );
});

app.patch('/api/stickers/:id/destino', requireAuth, async (req, res) => {
  const stickerId = Number(req.params.id);

  const sticker = await get('SELECT * FROM stickers_actual WHERE id = ? AND comprador_id = ?', [stickerId, req.comprador.id]);
  if (!sticker) return res.status(404).json({ error: 'Sticker no encontrado.' });

  // La función (tipo de destino) la fija el admin al armar el stock. Si el
  // sticker ya la trae, el comprador solo carga el valor: ignoramos cualquier
  // `tipo` del body y usamos el de la ficha. Solo el stock viejo sin función
  // asignada cae al `tipo` que mande el front.
  const tipo = sticker.funcion || String(req.body?.tipo || '').trim();

  if (!DESTINO_TIPOS.includes(tipo)) return res.status(400).json({ error: 'Tipo de destino inválido.' });
  const norm = normalizarDestino(tipo, req.body?.valor);
  if (norm.error) return res.status(400).json({ error: norm.error });
  const valor = norm.valor;

  if (sticker.estado !== 'activo') {
    return res.status(400).json({ error: 'Este producto todavía no está activado.' });
  }

  const anterior = await get('SELECT * FROM destinos WHERE sticker_id = ?', [stickerId]);

  await db.execute({
    sql: `INSERT INTO destinos (sticker_id, tipo, valor, actualizado_en) VALUES (?, ?, ?, NOW())
     ON CONFLICT(sticker_id) DO UPDATE SET tipo = excluded.tipo, valor = excluded.valor, actualizado_en = NOW()`,
    args: [stickerId, tipo, valor],
  });

  await run(
    `INSERT INTO historial_cambios (sticker_id, comprador_id, campo_modificado, valor_anterior, valor_nuevo)
     VALUES (?, ?, 'destino', ?, ?)`,
    [stickerId, req.comprador.id, anterior ? `${anterior.tipo}:${anterior.valor}` : null, `${tipo}:${valor}`]
  );

  // No hay integración real de mail todavía — simulamos el aviso si el comprador cargó uno de respaldo.
  if (req.comprador.email) {
    console.log(
      `[Email demo] Aviso a ${req.comprador.email}: cambiaste el destino del sticker ${sticker.codigo_publico} a "${tipo}: ${valor}".`
    );
  }

  const actualizado = await get('SELECT * FROM destinos WHERE sticker_id = ?', [stickerId]);
  res.json({ tipo: actualizado.tipo, valor: actualizado.valor, actualizadoEn: actualizado.actualizado_en });
});

// El comprador suelta su llavero (para regalarlo): borra su destino, lo deja sin
// dueño y activable gratis por quien lo tenga en la mano. A diferencia de la
// reescritura maestra del admin, la venta que pagó se conserva (conservarVenta).
app.post('/api/me/stickers/:id/resetear', requireAuth, async (req, res) => {
  if (req.body?.confirmar !== true) return res.status(400).json({ error: 'Falta confirmar el reseteo.' });

  const sticker = await get('SELECT * FROM stickers_actual WHERE id = ? AND comprador_id = ?', [
    Number(req.params.id),
    req.comprador.id,
  ]);
  if (!sticker) return res.status(404).json({ error: 'Sticker no encontrado.' });
  if (sticker.estado !== 'activo') return res.status(400).json({ error: 'Este producto todavía no está activado.' });

  // Los llaveros de una empresa los resetea la empresa, no la persona.
  const deEmpresa = await get('SELECT 1 FROM organizacion_stickers WHERE sticker_id = ?', [sticker.id]);
  if (deEmpresa) return res.status(403).json({ error: 'Este llavero lo administra tu empresa.' });

  const anterior = await get('SELECT tipo, valor FROM destinos WHERE sticker_id = ?', [sticker.id]);
  const { status, body } = await crearLiberacion(MODO_DEPS, {
    sticker,
    gratis: true,
    motivo: 'Reseteado por el comprador (regalo)',
    forzar: true,
    conservarVenta: true,
  });
  if (status >= 400) return res.status(status).json(body);

  // Quien lo reciba lo activa limpio: el bloqueo del dueño anterior no pasa con el llavero.
  await run('DELETE FROM stickers_bloqueados WHERE sticker_id = ?', [sticker.id]);
  await run(
    `INSERT INTO historial_cambios (sticker_id, comprador_id, campo_modificado, valor_anterior, valor_nuevo)
     VALUES (?, ?, 'reset', ?, NULL)`,
    [sticker.id, req.comprador.id, anterior ? `${anterior.tipo}:${anterior.valor}` : null]
  );
  res.json({ ok: true });
});

// Bloquear / desbloquear: el dueño apaga su llavero (se perdió, se lo robaron)
// sin borrar nada — el destino queda guardado y el tap vuelve a andar al desbloquear.
async function stickerBloqueable(req, res) {
  const sticker = await get('SELECT * FROM stickers_actual WHERE id = ? AND comprador_id = ?', [
    Number(req.params.id),
    req.comprador.id,
  ]);
  if (!sticker) {
    res.status(404).json({ error: 'Sticker no encontrado.' });
    return null;
  }
  if (sticker.estado !== 'activo') {
    res.status(400).json({ error: 'Este producto todavía no está activado.' });
    return null;
  }
  // Los llaveros de una empresa los administra la empresa (los desactiva ella).
  const deEmpresa = await get('SELECT 1 FROM organizacion_stickers WHERE sticker_id = ?', [sticker.id]);
  if (deEmpresa) {
    res.status(403).json({ error: 'Este llavero lo administra tu empresa.' });
    return null;
  }
  return sticker;
}

app.post('/api/me/stickers/:id/bloquear', requireAuth, async (req, res) => {
  const sticker = await stickerBloqueable(req, res);
  if (!sticker) return;
  await db.execute({
    sql: `INSERT INTO stickers_bloqueados (sticker_id, comprador_id) VALUES (?, ?)
          ON CONFLICT(sticker_id) DO UPDATE SET comprador_id = excluded.comprador_id, bloqueado_en = NOW()`,
    args: [sticker.id, req.comprador.id],
  });
  await run(
    `INSERT INTO historial_cambios (sticker_id, comprador_id, campo_modificado, valor_anterior, valor_nuevo)
     VALUES (?, ?, 'bloqueo', NULL, 'bloqueado')`,
    [sticker.id, req.comprador.id]
  );
  res.json({ ok: true, bloqueado: true });
});

app.post('/api/me/stickers/:id/desbloquear', requireAuth, async (req, res) => {
  const sticker = await stickerBloqueable(req, res);
  if (!sticker) return;
  await run('DELETE FROM stickers_bloqueados WHERE sticker_id = ?', [sticker.id]);
  await run(
    `INSERT INTO historial_cambios (sticker_id, comprador_id, campo_modificado, valor_anterior, valor_nuevo)
     VALUES (?, ?, 'bloqueo', 'bloqueado', NULL)`,
    [sticker.id, req.comprador.id]
  );
  res.json({ ok: true, bloqueado: false });
});

// --- Ventas y pagos (wizard de compra → Mercado Pago Checkout Pro) ---

// Crea la venta (reserva un sticker en stock + registra el destino elegido, a la
// espera de pago) y devuelve el link de Checkout Pro. El destino recién se aplica
// de verdad al sticker cuando el webhook confirma el pago (ver /api/pagos/webhook).
// Stock disponible de un vendedor puntual — lo usa el wizard de compra presencial
// para mostrar solo los modelos que ese vendedor tiene físicamente consigo (con
// su NFC ya adentro), en vez del catálogo completo. Se busca primero por
// link_token (link nuevo, no adivinable); codigo_ref queda como fallback
// TEMPORAL mientras se reimprimen los stickers ya repartidos con el link
// viejo (?ref=<codigo_ref>) — sacar el fallback una vez reimpresos todos.
// Resuelve el ref del link presencial (?s=) a un vendedor y, si el link es de
// una promo (vendedor_promo_tokens), también a esa promo. Orden de resolución:
// token de promo → link_token común → codigo_ref legacy.
async function resolverRefPresencial(ref) {
  if (!ref) return { vendedor: null, promocionId: null };
  const promoTok = await get(
    `SELECT v.id, v.nombre, t.promocion_id
       FROM vendedor_promo_tokens t
       JOIN vendedores v ON v.id = t.vendedor_id
       JOIN promociones p ON p.id = t.promocion_id
      WHERE t.token = ? AND p.activa`,
    [ref]
  );
  if (promoTok) {
    return { vendedor: { id: promoTok.id, nombre: promoTok.nombre }, promocionId: promoTok.promocion_id };
  }
  const v = await get('SELECT id, nombre FROM vendedores WHERE link_token = ? OR codigo_ref = ?', [ref, ref]);
  return { vendedor: v || null, promocionId: null };
}

// Resuelve un link de promo genérico (pedido.html?promo=<token>), sin vendedor
// detrás — para campañas de pauta o cualquier link de compra online. Token
// inactivo o inexistente = sin promo (no rompe la compra, cobra precio de lista).
async function resolverPromoLink(token) {
  if (!token) return null;
  const row = await get(
    `SELECT t.promocion_id
       FROM promo_links t
       JOIN promociones p ON p.id = t.promocion_id
      WHERE t.token = ? AND t.activo AND p.activa`,
    [token]
  );
  return row ? row.promocion_id : null;
}

// Aplica una promo a las unidades reservadas. En el flujo actual todas son del
// mismo modelo, pero se agrupa por modelo por robustez. Devuelve el mismo array
// con `precio` (final) en cada item. Sin promo → precio de lista.
function preciosConPromo(reservados, promo, montosPorModelo) {
  if (!promo) return reservados.map((r) => ({ ...r, precio: r.precioLista }));
  const n = promo.unidades_pack;
  const idxPorModelo = new Map();
  reservados.forEach((r, i) => {
    const m = r.item.modelo;
    if (!idxPorModelo.has(m)) idxPorModelo.set(m, []);
    idxPorModelo.get(m).push(i);
  });
  const precioFinal = new Array(reservados.length);
  for (const [modelo, idxs] of idxPorModelo) {
    const unit = reservados[idxs[0]].precioLista;
    const enPromo = Math.floor(idxs.length / n) * n; // unidades que entran en un grupo completo
    let totalGrupo;
    if (promo.modo_precio === 'monto_fijo') {
      const montoPack = montosPorModelo.get(modelo);
      totalGrupo = montoPack == null ? unit * n : montoPack; // sin monto para ese modelo → la promo no aplica
    } else {
      totalGrupo = unit * n * (1 - Number(promo.descuento_pct) / 100);
    }
    idxs.forEach((idx, k) => {
      if (k >= enPromo) {
        precioFinal[idx] = unit;
        return;
      }
      // Repartimos el total del grupo entre sus n unidades; el sobrante del
      // redondeo cae en la primera, para que la suma del grupo dé exacta.
      const base = Math.round(totalGrupo / n);
      precioFinal[idx] = k % n === 0 ? totalGrupo - base * (n - 1) : base;
    });
  }
  return reservados.map((r, i) => ({ ...r, precio: precioFinal[i] }));
}

// ---- Códigos promocionales (ver server/codigos-promo.js) ----
// Usos que hoy ocupan el código: ventas confirmadas, más las pendientes de otro
// comprador de los últimos minutos (las del propio comprador no cuentan: si
// volvió de Mercado Pago sin pagar, puede reintentar con el mismo código).
async function usosVigentesCodigo(codigoId, compradorId) {
  const r = await get(
    `SELECT COUNT(*) AS n FROM ventas
      WHERE codigo_promo_id = ?
        AND (estado_pago = 'confirmado'
             OR (estado_pago = 'pendiente' AND comprador_id <> ? AND fecha > NOW() - INTERVAL '${MIN_RESERVA_CODIGO} minutes'))`,
    [codigoId, compradorId]
  );
  return Number(r?.n || 0);
}

// Valida el código y calcula los precios finales de las unidades. `precios` =
// precio de lista por unidad. Devuelve { error } o { codigo, precios, descuento }.
async function resolverCodigoPromo(codigoRaw, precios, compradorId) {
  const norm = normalizarCodigo(codigoRaw);
  const fila = norm ? await get('SELECT * FROM codigos_promo WHERE codigo = ?', [norm]) : null;
  const motivo = motivoNoUsable(fila, fila ? await usosVigentesCodigo(fila.id, compradorId) : 0);
  if (motivo) return { error: motivo };
  return { codigo: fila, ...aplicarCodigo(fila, precios) };
}

// El wizard lo llama al apretar "Aplicar" en el último paso, para mostrar el
// descuento. El server lo vuelve a calcular al crear la venta (esto es solo vista).
app.post('/api/codigos-promo/validar', requireAuth, async (req, res) => {
  const items = Array.isArray(req.body?.items) ? req.body.items : [];
  const precios = [];
  for (const it of items) {
    const row = await get('SELECT precio FROM precios WHERE modelo = ?', [String(it?.modelo || '').trim()]);
    if (!row) return res.status(400).json({ error: 'Modelo inválido.' });
    precios.push(row.precio);
  }
  if (!precios.length) return res.status(400).json({ error: 'No hay productos en la compra.' });
  const r = await resolverCodigoPromo(req.body?.codigo, precios, req.comprador.id);
  if (r.error) return res.status(400).json({ error: r.error });
  res.json({ codigo: r.codigo.codigo, descuento: r.descuento, precios: r.precios });
});

// Consulta pública de un link de promo online (pedido.html?promo=<token>):
// el wizard lo usa para mostrar el aviso de "sumá N para el descuento", igual
// que hace /vendedores/:ref/stock con la promo del link presencial.
app.get('/api/public/promo/:token', async (req, res) => {
  const token = String(req.params.token || '').trim().toLowerCase();
  const promocionId = await resolverPromoLink(token);
  if (!promocionId) return res.status(404).json({ error: 'Link de promo no encontrado.' });
  const p = await get('SELECT slug, nombre, unidades_pack FROM promociones WHERE id = ? AND activa', [promocionId]);
  if (!p) return res.status(404).json({ error: 'Link de promo no encontrado.' });
  res.json({ promo: { slug: p.slug, nombre: p.nombre, unidadesPack: p.unidades_pack } });
});

app.get('/api/public/vendedores/:ref/stock', async (req, res) => {
  const ref = String(req.params.ref || '').trim().toLowerCase();
  const { vendedor, promocionId } = await resolverRefPresencial(ref);
  if (!vendedor) return res.status(404).json({ error: 'Vendedor no encontrado.' });

  // Si el link es de una promo, el wizard avisa en el paso 1 cuánto falta para
  // llegar al pack (el mínimo real lo valida POST /api/ventas).
  let promo = null;
  if (promocionId) {
    const p = await get('SELECT slug, nombre, unidades_pack FROM promociones WHERE id = ? AND activa', [promocionId]);
    if (p) promo = { slug: p.slug, nombre: p.nombre, unidadesPack: p.unidades_pack };
  }

  const rows = await all(
    'SELECT modelo, COUNT(*) AS cantidad FROM stickers_actual WHERE vendedor_id = ? AND estado = ? GROUP BY modelo',
    [vendedor.id, 'en_stock']
  );
  // Funciones que este vendedor tiene físicamente asignadas (independiente del
  // modelo) — el wizard usa esto para deshabilitar en el paso 1 las funciones
  // que no tiene consigo, igual que ya hace con los modelos en el paso 2.
  const funcionRows = await all(
    'SELECT DISTINCT funcion FROM stickers_actual WHERE vendedor_id = ? AND estado = ? AND funcion IS NOT NULL',
    [vendedor.id, 'en_stock']
  );
  // Combos modelo+función realmente en mano — el wizard de compra fusiona los
  // pasos "función" y "modelo" en uno solo y arma sus tarjetas desde acá.
  // El stock con funcion IS NULL (sin función asignada) no arma combo vendible:
  // hay que asignarle función desde el panel de Admin para que aparezca.
  const comboRows = await all(
    `SELECT modelo, funcion, COUNT(*) AS cantidad
     FROM stickers_actual
     WHERE vendedor_id = ? AND estado = ? AND funcion IS NOT NULL
     GROUP BY modelo, funcion`,
    [vendedor.id, 'en_stock']
  );
  // modelo NULL = sticker sin impreso 3D ("suelto") — se agrupa como su propio bucket.
  res.json({
    vendedor: vendedor.nombre,
    modelos: rows.map((r) => ({ modelo: r.modelo || 'suelto', cantidad: r.cantidad })),
    funciones: funcionRows.map((r) => r.funcion),
    combos: comboRows.map((r) => ({ modelo: r.modelo || 'suelto', funcion: r.funcion, cantidad: r.cantidad })),
    promo,
  });
});

// Disponibilidad real para la compra online (pedido.html): combos modelo+función
// con unidades en_stock, de cualquier vendedor o sin asignar (reservarUnidad
// también tira de ahí). Sin función o sin modelo no arma combo vendible.
app.get('/api/public/disponibilidad', async (req, res) => {
  const rows = await all(
    `SELECT modelo, funcion, COUNT(*) AS cantidad
     FROM stickers_actual
     WHERE estado = 'en_stock' AND modelo IS NOT NULL AND funcion IS NOT NULL
     GROUP BY modelo, funcion`
  );
  res.json({ combos: rows.map((r) => ({ modelo: r.modelo, funcion: r.funcion, cantidad: Number(r.cantidad) })) });
});

// Precio por modelo — lo usa el wizard de compra para calcular el total.
app.get('/api/public/precios', async (req, res) => {
  const rows = await all('SELECT modelo, precio FROM precios');
  res.json(rows);
});

// Cotización de envío a domicilio (compra online). Sin auth: se llama en el
// checkout antes de verificar identidad. El costo se RE-cotiza server-side en
// POST /api/ventas — esta respuesta es solo para mostrar el precio.
app.get('/api/public/envio/cotizar', async (req, res) => {
  if (!enviopackDisponible) return res.status(503).json({ error: 'El envío no está disponible.' });
  const provincia = String(req.query.provincia || '');
  const cp = String(req.query.cp || '').trim();
  if (!esProvinciaValida(provincia)) return res.status(400).json({ error: 'Elegí una provincia.' });
  if (!/^\d{4}$/.test(cp)) return res.status(400).json({ error: 'El código postal son 4 dígitos.' });
  try {
    // Zona de envío gratis: lo lleva el dueño en mano, no se cotiza en Enviopack.
    const zona = await zonaGratisDe(provincia, cp);
    if (zona) {
      return res.json({
        costo: 0,
        gratis: true,
        modo: 'entrega_propia',
        zona,
        plazoDiasHabiles: PLAZO_DIAS_HABILES,
        diasDeposito: DIAS_DEPOSITO,
      });
    }
    const q = await cotizarDomicilio({ provincia, cp });
    res.json({ costo: q.costo, servicio: q.servicio, horasEntrega: q.horasEntrega });
  } catch (err) {
    console.error('[Enviopack] cotizar:', err.message);
    res.status(502).json({ error: 'No pudimos cotizar el envío a ese código postal. Probá de nuevo.' });
  }
});

// --- Entrega propia: coordinación desde el link del mail ---
// El comprador entra con /entrega.html?t=<token> (el token de 24 hex es el
// secreto: sólo lo recibe por mail) y elige día + franja entre mañana y la fecha
// límite, o pide recibirlo por Correo. Sin login: el token alcanza.
const entregaFallosPorIp = crearLimitador({ max: 30, ventanaMs: 15 * 60_000 });
const ESTADOS_EDITABLES_ENTREGA = ['a_coordinar', 'coordinado'];

// Busca la entrega por token. Si no corresponde, ya respondió el error y devuelve null.
async function entregaPorToken(req, res) {
  const ip = req.ip || 'desconocida';
  if (!entregaFallosPorIp.permitido(ip)) {
    res.status(429).json({ error: 'Demasiados intentos. Probá de nuevo en unos minutos.' });
    return null;
  }
  const token = String(req.params.token || '').trim().toLowerCase();
  const e = /^[0-9a-f]{24}$/.test(token)
    ? await get(
        `SELECT id, venta_id, estado, dest_nombre, localidad, zona,
                to_char(fecha_limite, 'YYYY-MM-DD') AS fecha_limite,
                to_char(entrega_fecha, 'YYYY-MM-DD') AS entrega_fecha,
                entrega_franja
           FROM venta_envios WHERE token = ? AND modo = 'entrega_propia'`,
        [token]
      )
    : null;
  if (!e) {
    entregaFallosPorIp.registrarFallo(ip);
    res.status(404).json({ error: 'Este link no es válido o ya venció.' });
    return null;
  }
  return e;
}

app.get('/api/public/entrega/:token', async (req, res) => {
  const e = await entregaPorToken(req, res);
  if (!e) return;
  const editable = ESTADOS_EDITABLES_ENTREGA.includes(e.estado);
  res.json({
    estado: e.estado,
    nombre: String(e.dest_nombre || '').trim().split(/\s+/)[0] || null,
    localidad: e.localidad,
    fechaLimite: e.fecha_limite,
    dias: editable ? diasDisponibles(e.fecha_limite) : [],
    franjas: FRANJAS,
    elegido: e.entrega_fecha ? { fecha: e.entrega_fecha, franja: e.entrega_franja } : null,
    diasDeposito: DIAS_DEPOSITO,
    // Pasamos y no había nadie: desde acá pide el envío por correo.
    puedePedirCorreo: e.estado === 'no_estaba',
  });
});

app.post('/api/public/entrega/:token/elegir', async (req, res) => {
  const e = await entregaPorToken(req, res);
  if (!e) return;
  if (!ESTADOS_EDITABLES_ENTREGA.includes(e.estado)) {
    return res.status(409).json({ error: 'Esta entrega ya no se puede modificar desde acá.' });
  }
  const fecha = String(req.body?.fecha || '');
  const franja = String(req.body?.franja || '');
  if (!diasDisponibles(e.fecha_limite).includes(fecha)) {
    return res.status(400).json({ error: 'Ese día ya no está disponible. Elegí otro.' });
  }
  if (!esFranjaValida(franja)) return res.status(400).json({ error: 'Elegí un horario.' });
  await run(
    `UPDATE venta_envios
        SET estado = 'coordinado', entrega_fecha = ?, entrega_franja = ?, entrega_elegida_en = NOW(), pidio_correo_en = NULL
      WHERE id = ?`,
    [fecha, franja, e.id]
  );
  const franjaLabel = FRANJAS.find((f) => f.id === franja)?.label || franja;
  alertaVenta(e.venta_id, `📅 Entrega coordinada — venta #${e.venta_id}`, {
    antes: [`El comprador eligió: ${fecha}, ${franjaLabel}. (Límite: ${e.fecha_limite}.)`, ''],
  });
  res.json({ ok: true, estado: 'coordinado', elegido: { fecha, franja } });
});

app.post('/api/public/entrega/:token/correo', async (req, res) => {
  const e = await entregaPorToken(req, res);
  if (!e) return;
  if (!ESTADOS_EDITABLES_ENTREGA.includes(e.estado) && e.estado !== 'no_estaba') {
    return res.status(409).json({ error: 'Esta entrega ya no se puede modificar desde acá.' });
  }
  await run(
    `UPDATE venta_envios SET estado = 'pidio_correo', pidio_correo_en = NOW(), entrega_fecha = NULL, entrega_franja = NULL WHERE id = ?`,
    [e.id]
  );
  alertaVenta(e.venta_id, `📮 Pidió Correo en vez de entrega en mano — venta #${e.venta_id}`, {
    antes: [
      'El comprador eligió recibirlo por Correo Argentino (el envío corre por su cuenta).',
      'Todavía no hay cobro automático del Correo: contactalo para coordinarlo.',
      '',
    ],
  });
  res.json({ ok: true, estado: 'pidio_correo' });
});

// Valida y normaliza el bloque `envio` del body de POST /api/ventas. Devuelve
// { error } | { envio: <campos listos para venta_envios sin costo/servicio> }.
function parseEnvio(raw) {
  if (!raw || typeof raw !== 'object') return { envio: null };
  if (!enviopackDisponible) return { error: 'El envío no está disponible.' };
  const s = (v, max) => String(v ?? '').trim().slice(0, max);
  const campos = {
    modo: 'domicilio',
    dest_nombre: s(raw.destNombre, 60),
    dest_telefono: s(raw.destTelefono, 30),
    calle: s(raw.calle, 50),
    numero: s(raw.numero, 8),
    piso: s(raw.piso, 8) || null,
    depto: s(raw.depto, 8) || null,
    referencia: s(raw.referencia, 120) || null,
    localidad: s(raw.localidad, 50),
    provincia: s(raw.provincia, 8),
    cp: s(raw.cp, 8),
    // Casilla de la entrega propia ("si no estoy, el reenvío por correo lo pago
    // yo"). Sólo se exige si el CP cae en una zona gratis (ver POST /api/ventas).
    aceptaReenvio: raw.aceptaReenvio === true,
  };
  if (!esProvinciaValida(campos.provincia)) return { error: 'Provincia de envío inválida.' };
  if (!/^\d{4}$/.test(campos.cp)) return { error: 'Código postal de envío inválido.' };
  for (const [k, label] of [
    ['dest_nombre', 'nombre'],
    ['dest_telefono', 'teléfono'],
    ['calle', 'calle'],
    ['numero', 'número'],
    ['localidad', 'localidad'],
  ]) {
    if (!campos[k]) return { error: `Falta el ${label} para el envío.` };
  }
  return { envio: campos };
}

// Una venta = un pago (una preferencia de Mercado Pago) que puede cubrir
// varios stickers a la vez. El body espera `items`: un array de
// {modelo, destinoTipo, destinoValor} — uno por sticker que se quiere
// comprar en esta misma transacción. El envío (si aplica) es único por
// venta, no por item.

// Reserva UNA unidad `en_stock` para un item de venta, respetando la cola de
// entrega: dentro del combo (vendedor + modelo + función) siempre sale primero
// la más vieja en stock — la "#1" que ve el vendedor en su panel. Recién si no
// hay, afloja el criterio: cualquier función de ese modelo del vendedor y, por
// último, stock global sin vendedor asignado.
// `excluir` = ids ya reservados en la misma venta, para no clavar dos veces la
// misma unidad cuando se compran varias del mismo combo.
async function reservarUnidad({ vendedorId, modelo, funcion, excluir = [] }) {
  const esSuelto = modelo === 'suelto';
  const cond = [`estado = 'en_stock'`, esSuelto ? 'modelo IS NULL' : 'modelo = ?'];
  const baseArgs = esSuelto ? [] : [modelo];
  if (excluir.length) cond.push('id <> ALL(?)');
  const exclArgs = excluir.length ? [excluir] : [];
  const orden = 'ORDER BY creado_en ASC, id ASC LIMIT 1';

  const intentos = [];
  if (vendedorId && funcion) intentos.push(['vendedor_id = ? AND funcion = ?', [vendedorId, funcion]]);
  if (vendedorId) intentos.push(['vendedor_id = ?', [vendedorId]]);
  // Stock global: si se pidió una función, tiene que coincidir (la compra online
  // ve solo combos con stock real de esa función). Sin función, cualquiera.
  if (funcion) intentos.push(['funcion = ?', [funcion]]);
  else intentos.push(['TRUE', []]);

  for (const [extraClause, extraArgs] of intentos) {
    const row = await get(
      `SELECT * FROM stickers_actual WHERE ${cond.join(' AND ')} AND ${extraClause} ${orden}`,
      [...baseArgs, ...exclArgs, ...extraArgs]
    );
    if (row) return row;
  }
  return null;
}

app.post('/api/ventas', requireAuth, async (req, res) => {
  alertarSiFallaCheckout(req, res, { flujo: 'compra' });
  if (!MP_ENABLED) return res.status(503).json({ error: 'Los pagos todavía no están configurados.' });

  const items = Array.isArray(req.body?.items) ? req.body.items : [];
  const vendedorToken = String(req.body?.vendedorToken || '').trim().toLowerCase();
  // Link de promo online (pedido.html?promo=<token>), independiente del
  // vendedorToken presencial — ver resolverPromoLink.
  const promoToken = String(req.body?.promoToken || '').trim().toLowerCase();

  // Envío a domicilio (compra online). parseEnvio valida los campos; el costo se
  // cotiza contra Enviopack más abajo (nunca se confía en un precio del cliente).
  const { envio: envioDatos, error: envioError } = parseEnvio(req.body?.envio);
  if (envioError) return res.status(400).json({ error: envioError });

  if (!items.length) return res.status(400).json({ error: 'No hay productos en la compra.' });
  for (const item of items) {
    const modelo = String(item?.modelo || '').trim();
    const destinoTipo = String(item?.destinoTipo || '').trim();
    // 'suelto' (sin impreso 3D) ya no se vende: solo modelos reales.
    if (!MODELOS.includes(modelo)) return res.status(400).json({ error: 'Modelo inválido.' });
    if (!DESTINO_TIPOS.includes(destinoTipo)) return res.status(400).json({ error: 'Tipo de destino inválido.' });
    // El valor del destino (el link/handle real) es opcional acá a propósito:
    // el comprador puede pagar y activar el NFC ahora, y configurar recién
    // desde su panel a dónde redirige — no hace falta decidirlo antes de pagar.
    // Pero si lo cargó, lo validamos ya (y se guarda normalizado más abajo).
    if (String(item?.destinoValor || '').trim()) {
      const norm = normalizarDestino(destinoTipo, item.destinoValor);
      if (norm.error) return res.status(400).json({ error: norm.error });
    }
  }

  // Resuelve vendedor + promo por el token del link presencial (acepta el token
  // común, un token de promo, o el codigo_ref legacy).
  const { vendedor, promocionId } = await resolverRefPresencial(vendedorToken);
  // Sin promo de vendedor (venta online directa, sin link presencial): probamos
  // el link de promo genérico que haya mandado el frontend.
  const promocionIdFinal = promocionId || (await resolverPromoLink(promoToken));

  // Si el link era de una promo, la cargamos para calcular el descuento y
  // validar el mínimo de unidades.
  let promo = null;
  const montosPromo = new Map();
  if (promocionIdFinal) {
    promo = await get('SELECT * FROM promociones WHERE id = ? AND activa', [promocionIdFinal]);
    if (promo) {
      if (items.length < promo.unidades_pack) {
        return res.status(400).json({ error: `La promo ${promo.nombre} necesita al menos ${promo.unidades_pack} unidades.` });
      }
      const montoRows = await all('SELECT modelo, monto_pack FROM promocion_montos WHERE promocion_id = ?', [promo.id]);
      for (const m of montoRows) montosPromo.set(m.modelo, m.monto_pack);
    }
  }

  // Reservamos un sticker en_stock por cada item pedido, antes de crear nada,
  // para no dejar una venta a medio armar si se corta el stock a mitad de camino.
  const reservados = [];
  for (const item of items) {
    const modelo = String(item.modelo).trim();
    const funcion = String(item.destinoTipo || '').trim() || null;
    const sticker = await reservarUnidad({
      vendedorId: vendedor?.id || null,
      modelo,
      funcion,
      excluir: reservados.map((r) => r.sticker.id),
    });

    if (!sticker) {
      return res.status(409).json({ error: `No hay stock disponible de ${modelo} en este momento.` });
    }
    const precioRow = await get('SELECT precio FROM precios WHERE modelo = ?', [modelo]);
    if (!precioRow) return res.status(409).json({ error: `No hay precio definido para ${modelo}.` });
    reservados.push({ sticker, item, precioLista: precioRow.precio });
  }

  // Resuelve el precio final de cada unidad según la promo (o precio de lista).
  let conPromo = preciosConPromo(reservados, promo, montosPromo);

  // Código promocional tipeado por el comprador. No se combina con una promo
  // por link (2x1): una sola rebaja por compra. Se valida acá, con el estado
  // real de la base — lo que mostró el wizard es solo de referencia.
  let codigoPromo = null;
  let descuentoCodigo = 0;
  const codigoRaw = String(req.body?.codigoPromo || '').trim();
  if (codigoRaw) {
    if (promo) return res.status(400).json({ error: 'El código no se puede combinar con otra promo.' });
    const r = await resolverCodigoPromo(codigoRaw, conPromo.map((c) => c.precio), req.comprador.id);
    if (r.error) return res.status(400).json({ error: r.error });
    codigoPromo = r.codigo;
    descuentoCodigo = r.descuento;
    conPromo = conPromo.map((c, i) => ({ ...c, precio: r.precios[i] }));
  }

  let vendedorIdVenta = vendedor?.id || null;
  const montoItems = conPromo.reduce((sum, r) => sum + r.precio, 0);

  // Cotización de envío server-side: es la fuente de verdad del costo (el
  // frontend solo lo mostró de referencia). Si Enviopack no responde, no
  // dejamos avanzar la compra con envío.
  let envioCotizado = null;
  if (envioDatos) {
    try {
      const zonaGratis = await zonaGratisDe(envioDatos.provincia, envioDatos.cp);
      if (zonaGratis) {
        // Entrega propia: gratis, sin Enviopack. Sin la aceptación explícita de
        // la regla del reenvío no se deja pagar (el wizard ya lo exige).
        if (!envioDatos.aceptaReenvio) {
          return res.status(400).json({
            error: 'Tenés que aceptar la condición del envío gratis (si no hay nadie, el reenvío por correo lo pagás vos).',
          });
        }
        envioCotizado = { ...envioDatos, costo: 0, servicio: null, modo: 'entrega_propia', zona: zonaGratis };
      } else {
        const q = await cotizarDomicilio({ provincia: envioDatos.provincia, cp: envioDatos.cp });
        envioCotizado = { ...envioDatos, costo: q.costo, servicio: q.servicio, modo: 'domicilio', zona: null };
      }
    } catch (err) {
      console.error('[Enviopack] cotizar en /ventas:', err.message);
      res.locals.detalleError = `Enviopack (cotizar): ${err.message}`;
      return res.status(502).json({ error: 'No pudimos calcular el envío. Probá de nuevo en un momento.' });
    }
  }
  const monto = montoItems + (envioCotizado ? envioCotizado.costo : 0);
  // Mercado Pago no cobra $0: si el código deja todo gratis y tampoco hay
  // envío a pagar, no hay nada que cobrar (todavía no soportamos ese caso).
  if (monto <= 0) {
    return res.status(400).json({ error: 'Con este código la compra queda sin costo. Agregá un envío con costo o escribinos.' });
  }

  for (const { sticker } of conPromo) {
    await transicionarSticker(sticker.id, { comprador_id: req.comprador.id, estado: 'vendido_pendiente' });
    if (!vendedorIdVenta && sticker.vendedor_id) vendedorIdVenta = sticker.vendedor_id;
  }

  // Datos del navegador para el Meta CAPI del webhook — este request es el
  // único punto del flujo con contexto real del comprador (el webhook de
  // Mercado Pago no lo tiene). _fbp/_fbc los manda el frontend (los lee de
  // document.cookie, mismo dominio que el pixel); ip/user-agent, del request.
  const fbp = String(req.body?.fbp || '').trim().slice(0, 200) || null;
  const fbc = String(req.body?.fbc || '').trim().slice(0, 200) || null;
  const clientIp = req.ip || null;
  const clientUa = String(req.headers['user-agent'] || '').slice(0, 500) || null;
  // Visitante anónimo de la landing (cookie nt_vid, ver server/tracking.js):
  // une esta venta con su recorrido y sus UTM. Lo manda el front porque esta
  // llamada va directo a Render y no ve la cookie de next-tap.tech.
  const visitanteId = esVisitanteId(req.body?.visitanteId) ? req.body.visitanteId : null;
  // Clic de afiliado de Post Affiliate Pro (cookie PAPVisitorId, ver src/pap.js).
  const papVisitorId = esPapVisitorId(req.body?.papVisitorId) ? req.body.papVisitorId : null;
  // Google Analytics del navegador (gtag), para el purchase server-side (ver server/ga4.js).
  const gaClientId = esGaClientId(req.body?.gaClientId) ? req.body.gaClientId : null;
  const gaSessionId = esGaSessionId(req.body?.gaSessionId) ? req.body.gaSessionId : null;

  const ventaResult = await run(
    `INSERT INTO ventas (vendedor_id, comprador_id, monto, estado_pago, promocion_id, codigo_promo_id, descuento_codigo, fbp, fbc, client_ip, client_ua, visitante_id, pap_visitor_id, ga_client_id, ga_session_id)
     VALUES (?, ?, ?, 'pendiente', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [vendedorIdVenta, req.comprador.id, monto, promo ? promo.id : null, codigoPromo ? codigoPromo.id : null, descuentoCodigo, fbp, fbc, clientIp, clientUa, visitanteId, papVisitorId, gaClientId, gaSessionId]
  );
  const ventaId = ventaResult.lastInsertRowid;

  // Evidencia de aceptación de TyC (lo que promete el propio texto: fecha,
  // versión, IP y user-agent). El wizard no deja avanzar sin el checkbox; si
  // igual llega sin aceptaTyc (un bundle viejo cacheado), la venta sigue y se
  // loguea — no cortamos una compra por esto.
  if (req.body?.aceptaTyc === true) {
    try {
      await registrarAceptacionTyc(req, {
        ventaId,
        compradorId: req.comprador.id,
        contexto: vendedorToken ? 'compra_presencial' : 'compra_online',
      });
    } catch (err) {
      console.error('[TyC] no se pudo registrar la aceptación de la venta', ventaId, err.message);
    }
  } else {
    console.warn('[TyC] venta', ventaId, 'creada sin aceptaTyc en el body');
  }

  for (const { sticker, item, precio } of conPromo) {
    await run('INSERT INTO venta_items (venta_id, sticker_id, monto, destino_tipo, destino_valor) VALUES (?, ?, ?, ?, ?)', [
      ventaId,
      sticker.id,
      precio,
      String(item.destinoTipo).trim(),
      String(item.destinoValor || '').trim()
        ? normalizarDestino(String(item.destinoTipo).trim(), item.destinoValor).valor || null
        : null,
    ]);
  }

  if (envioCotizado) {
    await run(
      `INSERT INTO venta_envios
         (venta_id, modo, estado, costo, servicio, dest_nombre, dest_telefono,
          calle, numero, piso, depto, referencia, localidad, provincia, cp,
          zona, acepta_reenvio_en, acepta_reenvio_version)
       VALUES (?, ?, 'pendiente_pago', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        ventaId, envioCotizado.modo, envioCotizado.costo, envioCotizado.servicio,
        envioCotizado.dest_nombre, envioCotizado.dest_telefono,
        envioCotizado.calle, envioCotizado.numero, envioCotizado.piso, envioCotizado.depto,
        envioCotizado.referencia, envioCotizado.localidad, envioCotizado.provincia, envioCotizado.cp,
        envioCotizado.zona,
        envioCotizado.modo === 'entrega_propia' ? new Date().toISOString() : null,
        envioCotizado.modo === 'entrega_propia' ? REENVIO_TEXTO_VERSION : null,
      ]
    );
  }

  try {
    // Las unidades a $0 (código promo) no viajan a MP, que no acepta items gratis.
    const mpItems = conPromo
      .filter(({ precio }) => precio > 0)
      .map(({ item, precio }) => ({
        title: `NextTap — ${item.modelo.charAt(0).toUpperCase() + item.modelo.slice(1)}`,
        quantity: 1,
        unit_price: precio,
        currency_id: 'ARS',
      }));
    // Con envío gratis (entrega propia) no hay item de envío: MP no acepta un
    // item de $0.
    if (envioCotizado && envioCotizado.costo > 0) {
      mpItems.push({ title: 'Envío a domicilio', quantity: 1, unit_price: envioCotizado.costo, currency_id: 'ARS' });
    }
    const preference = await new Preference(mpClient).create({
      body: {
        items: mpItems,
        external_reference: String(ventaId),
        back_urls: {
          success: `${FRONTEND_URL}/pedido.html?venta=${ventaId}&pago=exito`,
          failure: `${FRONTEND_URL}/pedido.html?venta=${ventaId}&pago=error`,
          pending: `${FRONTEND_URL}/pedido.html?venta=${ventaId}&pago=pendiente`,
        },
        auto_return: 'approved',
        notification_url: `${API_PUBLIC_URL}/api/pagos/webhook`,
      },
    });
    res.status(201).json({ ventaId, initPoint: preference.init_point });
    alertaVenta(ventaId, `🛒 Fue a pagar — venta #${ventaId} (${pesos(monto)})`, {
      antes: ['Un comprador llegó al final del checkout y fue a Mercado Pago.', ''],
      despues: ['', `Si en ${MIN_AVISO_SIN_PAGO} min no llega el pago (aprobado o rechazado), te aviso.`],
    });
  } catch (err) {
    console.error('[Mercado Pago] error creando preferencia:', err.message);
    res.locals.detalleError = `Mercado Pago (crear preferencia): ${err.message}`;
    // Si no se pudo iniciar el pago, no dejamos nada reservado a medias:
    // liberamos los stickers reservados y borramos la venta que recién armamos.
    await run('DELETE FROM venta_envios WHERE venta_id = ?', [ventaId]);
    await run('DELETE FROM venta_items WHERE venta_id = ?', [ventaId]);
    await run('DELETE FROM ventas WHERE id = ?', [ventaId]);
    for (const { sticker } of reservados) {
      await transicionarSticker(sticker.id, { comprador_id: null, estado: 'en_stock' });
    }
    res.status(502).json({ error: 'No se pudo iniciar el pago. Probá de nuevo.' });
  }
});

app.get('/api/ventas/:id', requireAuth, async (req, res) => {
  const venta = await get('SELECT * FROM ventas WHERE id = ? AND comprador_id = ?', [
    Number(req.params.id),
    req.comprador.id,
  ]);
  if (!venta) return res.status(404).json({ error: 'Venta no encontrada.' });

  const items = await all(
    `SELECT vi.*, s.codigo_publico, s.modelo FROM venta_items vi JOIN stickers_actual s ON s.id = vi.sticker_id
     WHERE vi.venta_id = ?`,
    [venta.id]
  );

  // Cola de entrega presencial: posición de esta venta entre las que están
  // esperando de este vendedor. Nivel vendedor por ahora — la cola por combo
  // (modelo+función) es un slice posterior. Las reencoladas ('ausente' que
  // volvieron) van al fondo.
  let posicionCola = null;
  let esperandoEntrega = null;
  if (venta.vendedor_id && venta.retiro_estado === 'pendiente') {
    const orden = (v) => [v.reencolada_en ? 1 : 0, +new Date(v.reencolada_en || v.fecha), v.id];
    const cola = await all(
      `SELECT id, fecha, reencolada_en FROM ventas
        WHERE vendedor_id = ? AND retiro_estado = 'pendiente'`,
      [venta.vendedor_id]
    );
    cola.sort((a, b) => {
      const [a1, a2, a3] = orden(a);
      const [b1, b2, b3] = orden(b);
      return a1 - b1 || a2 - b2 || a3 - b3;
    });
    esperandoEntrega = cola.length;
    posicionCola = cola.findIndex((v) => v.id === venta.id) + 1 || null;
  }

  const envio = await get(
    'SELECT modo, estado, costo, localidad, provincia, cp, tracking_numero FROM venta_envios WHERE venta_id = ?',
    [venta.id]
  );

  res.json({
    id: venta.id,
    estadoPago: venta.estado_pago,
    monto: venta.monto,
    codigoRetiro: venta.codigo_retiro || null,
    envio: envio
      ? {
          modo: envio.modo,
          estado: envio.estado,
          costo: envio.costo,
          localidad: envio.localidad,
          cp: envio.cp,
          tracking: envio.tracking_numero || null,
        }
      : null,
    tokenComprador: venta.token_comprador || null,
    retiroEstado: venta.retiro_estado || null,
    posicionCola,
    esperandoEntrega,
    items: items.map((it) => ({
      stickerCodigo: it.codigo_publico,
      modelo: it.modelo || 'suelto',
      destinoTipo: it.destino_tipo,
      destinoValor: it.destino_valor,
    })),
  });
});

// Manda los avisos post-venta (pago ya confirmado). Nunca lanza: si falta el
// mail de alguna de las partes, o Resend no está configurado, se saltea esa
// parte y sigue. Se llama una sola vez por venta — el webhook sale temprano si
// la venta ya estaba 'confirmado'.
async function notificarVentaConfirmada(ventaId) {
  // Resultado de cada mail, para la alerta al admin (ver alertaVentaConfirmada).
  const r = { comprador: 'sin_mail', vendedor: 'no_aplica', error: null };
  try {
    const venta = await get('SELECT * FROM ventas WHERE id = ?', [ventaId]);
    if (!venta) return r;

    const items = await all(
      `SELECT s.codigo_publico, s.modelo
         FROM venta_items vi JOIN stickers_actual s ON s.id = vi.sticker_id
        WHERE vi.venta_id = ?
        ORDER BY vi.id`,
      [ventaId]
    );
    if (!items.length) return r;
    const itemsMail = items.map((r) => ({ codigoPublico: r.codigo_publico, modelo: r.modelo }));
    const panelComprador = `${FRONTEND_URL}/mi-panel.html`;
    const panelVendedor = `${FRONTEND_URL}/vendedor.html`;

    // Venta presencial con cola de entrega (late binding): el aviso lleva el
    // código de retiro, no un ID de unidad — la unidad se asigna en el despacho.
    const conCola = !!venta.codigo_retiro;

    const comprador = venta.comprador_id
      ? await get('SELECT nombre, whatsapp, email FROM compradores WHERE id = ?', [venta.comprador_id])
      : null;
    if (comprador?.email) {
      const accesoUrl = await crearEnlaceAcceso(venta.comprador_id);
      const { subject, text, html } = conCola
        ? mailRetiroComprador({ codigoRetiro: venta.codigo_retiro, panelUrl: panelComprador, accesoUrl })
        : mailCompraComprador({ items: itemsMail, panelUrl: panelComprador, accesoUrl });
      r.comprador = estadoCorreo(await enviarCorreo({ to: comprador.email, subject, text, html }));
    } else {
      console.log(`[correo] Venta ${ventaId}: el comprador no tiene mail cargado — no se le avisa.`);
    }

    const vendedor = venta.vendedor_id
      ? await get('SELECT nombre, email FROM vendedores WHERE id = ?', [venta.vendedor_id])
      : null;
    if (vendedor?.email) {
      const { subject, text, html } = conCola
        ? mailRetiroVendedor({
            codigoRetiro: venta.codigo_retiro,
            comprador,
            monto: venta.monto,
            panelUrl: panelVendedor,
          })
        : mailVentaVendedor({
            items: itemsMail,
            comprador,
            monto: venta.monto,
            panelUrl: panelVendedor,
          });
      r.vendedor = estadoCorreo(await enviarCorreo({ to: vendedor.email, subject, text, html }));
    } else if (venta.vendedor_id) {
      r.vendedor = 'sin_mail';
      console.log(`[correo] Venta ${ventaId}: el vendedor no tiene mail cargado — no se le avisa.`);
    }
  } catch (err) {
    r.error = err.message;
    console.error(`[correo] Error armando los avisos de la venta ${ventaId}:`, err.message);
  }
  return r;
}

// true/false de enviarCorreo → estado legible (false puede ser "falló" o
// "Resend no configurado").
function estadoCorreo(ok) {
  if (ok) return 'enviado';
  return correoDisponible ? 'fallo' : 'no_configurado';
}

// Aviso de ACTIVACIÓN GRATIS al comprador (no pagó nada). Texto distinto según
// si es su primer NextTap o ya tenía otros en la cuenta.
async function notificarActivacionGratis(ventaId) {
  try {
    const venta = await get('SELECT * FROM ventas WHERE id = ?', [ventaId]);
    if (!venta) return;
    const items = await all(
      `SELECT s.codigo_publico, s.modelo
         FROM venta_items vi JOIN stickers_actual s ON s.id = vi.sticker_id
        WHERE vi.venta_id = ? ORDER BY vi.id`,
      [ventaId]
    );
    if (!items.length) return;
    const comprador = venta.comprador_id
      ? await get('SELECT email FROM compradores WHERE id = ?', [venta.comprador_id])
      : null;
    if (!comprador?.email) {
      console.log(`[correo] Activación gratis ${ventaId}: el comprador no tiene mail — no se avisa.`);
      return;
    }
    // ¿Ya tenía otros productos activos? (este ya está activo cuando llegamos acá)
    const activos = await get(
      'SELECT COUNT(*) AS n FROM stickers_actual WHERE comprador_id = ? AND estado = ?',
      [venta.comprador_id, 'activo']
    );
    const cuentaNueva = Number(activos?.n || 0) <= items.length;
    // Solo la cuenta nueva recibe el "Activar mi cuenta": los mails 2 y 3 de
    // quien activa varios llaveros seguidos ya van sin link (y sin contraseña
    // que ofrecer, si la creó con el primero).
    const { subject, text, html } = mailActivacionGratis({
      items: items.map((r) => ({ codigoPublico: r.codigo_publico, modelo: r.modelo })),
      panelUrl: `${FRONTEND_URL}/mi-panel.html`,
      cuentaNueva,
      accesoUrl: cuentaNueva ? await crearEnlaceAcceso(venta.comprador_id) : null,
    });
    await enviarCorreo({ to: comprador.email, subject, text, html });
  } catch (err) {
    console.error(`[correo] Error armando el aviso de activación gratis ${ventaId}:`, err.message);
  }
}

// Entrega propia: manda al comprador el mail con el link para elegir día y
// horario. Best-effort; devuelve 'enviado' | 'fallo' | 'sin_mail' | 'no_configurado'
// (mismos textos que TXT_MAIL) para que la alerta al admin lo cuente.
// `construir` arma { subject, text, html } a partir de { nombre, entregaUrl }.
async function enviarMailEntrega(e, token, construir) {
  try {
    const c = await get(
      `SELECT c.email FROM ventas v JOIN compradores c ON c.id = v.comprador_id WHERE v.id = ?`,
      [e.venta_id]
    );
    if (!c?.email) return 'sin_mail';
    const { subject, text, html } = construir({
      nombre: e.dest_nombre,
      entregaUrl: `${FRONTEND_URL}/entrega.html?t=${token}`,
    });
    const ok = await enviarCorreo({ to: c.email, subject, text, html });
    return ok ? 'enviado' : correoDisponible ? 'fallo' : 'no_configurado';
  } catch (err) {
    console.error('[entrega propia] no se pudo mandar el mail al comprador:', err.message);
    return 'fallo';
  }
}

const mandarMailCoordinarEntrega = (e, token, fechaLimite) =>
  enviarMailEntrega(e, token, (d) => mailEntregaCoordinar({ ...d, fechaLimite, diasDeposito: DIAS_DEPOSITO }));

// Crea el envío en Enviopack para una venta ya pagada (llamado desde el webhook).
// Best-effort e idempotente: si ya tiene enviopack_id o no hay fila de envío,
// no hace nada. Si Enviopack falla, deja la fila en 'error_enviopack' con el
// detalle — el admin la reintenta desde el panel.
// Devuelve { estado, tracking?, error? } para la alerta al admin.
async function crearEnvioParaVenta(ventaId) {
  try {
    const e = await get('SELECT * FROM venta_envios WHERE venta_id = ?', [ventaId]);
    if (!e) return { estado: 'no_aplica' };
    // Entrega propia: no va por Enviopack. Queda "a coordinar" con el plazo de
    // 7 días hábiles contado desde ahora (pago acreditado). Idempotente: si el
    // webhook llega dos veces no se corre la fecha límite.
    if (e.modo === 'entrega_propia') {
      if (e.estado === 'pendiente_pago') {
        const limite = sumarDiasHabiles(undefined, PLAZO_DIAS_HABILES);
        const token = e.token || randomBytes(12).toString('hex');
        await run(
          `UPDATE venta_envios SET estado = 'a_coordinar', fecha_limite = ?, token = ? WHERE id = ?`,
          [limite, token, e.id]
        );
        const mailCoordinar = await mandarMailCoordinarEntrega(e, token, limite);
        return { estado: 'a_coordinar', fechaLimite: limite, zona: e.zona, mailCoordinar };
      }
      return { estado: 'ya_creado' };
    }
    if (!enviopackDisponible) return { estado: 'no_configurado' };
    if (e.enviopack_id) return { estado: 'ya_creado' };
    try {
      const venta = await get(
        `SELECT v.monto, c.email FROM ventas v LEFT JOIN compradores c ON c.id = v.comprador_id WHERE v.id = ?`,
        [ventaId]
      );
      const { enviopackId, tracking, confirmado } = await crearEnvio(e, ventaId, venta?.monto, venta?.email);
      // Mientras la cuenta de Enviopack no pueda confirmar solo (ver TODO en
      // enviopack.js), el envío queda creado pero SIN correo/tracking hasta que
      // alguien lo confirme a mano en el panel de Enviopack.
      await run(
        `UPDATE venta_envios SET enviopack_id = ?, tracking_numero = ?, estado = ?, enviopack_error = NULL WHERE id = ?`,
        [enviopackId, tracking, confirmado ? 'por_despachar' : 'por_confirmar_enviopack', e.id]
      );
      return { estado: confirmado ? 'por_despachar' : 'por_confirmar_enviopack', tracking };
    } catch (err) {
      console.error(`[Enviopack] no se pudo crear el envío de la venta ${ventaId}:`, err.message);
      await run(`UPDATE venta_envios SET estado = 'error_enviopack', enviopack_error = ? WHERE id = ?`, [
        String(err.message).slice(0, 500),
        e.id,
      ]);
      return { estado: 'error_enviopack', error: err.message };
    }
  } catch (err) {
    console.error(`[Enviopack] error procesando el envío de la venta ${ventaId}:`, err.message);
    return { estado: 'error_enviopack', error: err.message };
  }
}

// Manda el Purchase a Meta CAPI para una venta recién confirmada. Best-effort
// e idempotente por event_id (Meta dedupea contra el Purchase que ya mandó el
// pixel del navegador con el mismo `purchase_<ventaId>` — ver src/comprar.js).
async function enviarCapiPurchaseDeVenta(venta, ventaId) {
  if (!metaCapiDisponible) return { estado: 'no_configurado' };
  try {
    const comprador = venta.comprador_id
      ? await get('SELECT email, whatsapp FROM compradores WHERE id = ?', [venta.comprador_id])
      : null;
    await enviarCapiPurchase({
      eventId: `purchase_${ventaId}`,
      value: venta.monto,
      currency: 'ARS',
      email: comprador?.email || null,
      telefono: comprador?.whatsapp || null,
      ip: venta.client_ip || null,
      userAgent: venta.client_ua || null,
      fbp: venta.fbp || null,
      fbc: venta.fbc || null,
      eventSourceUrl: FRONTEND_URL,
    });
    return { estado: 'enviado' };
  } catch (err) {
    console.error(`[Meta CAPI] no se pudo mandar el Purchase de la venta ${ventaId}:`, err.message);
    return { estado: 'fallo', error: err.message };
  }
}

// Manda el purchase a GA4 (Measurement Protocol). Es la única fuente del
// purchase en GA: el navegador no lo manda. transaction_id = id de la venta.
async function enviarGaPurchaseDeVenta(venta, ventaId) {
  if (!ga4Disponible) return { estado: 'no_configurado' };
  try {
    const envio = await get('SELECT costo FROM venta_envios WHERE venta_id = ?', [ventaId]);
    const items = await all(
      `SELECT vi.monto, vi.destino_tipo, s.modelo FROM venta_items vi
         JOIN stickers_actual s ON s.id = vi.sticker_id WHERE vi.venta_id = ?`,
      [ventaId]
    );
    await enviarGaPurchase({
      transactionId: ventaId,
      value: Number(venta.monto),
      shipping: Number(envio?.costo || 0),
      items: items.map((it) => ({ modelo: it.modelo || 'suelto', destinoTipo: it.destino_tipo || 'sin_funcion', precio: Number(it.monto) })),
      clientId: venta.ga_client_id || null,
      sessionId: venta.ga_session_id || null,
    });
    return { estado: 'enviado' };
  } catch (err) {
    console.error(`[GA4] no se pudo mandar el purchase de la venta ${ventaId}:`, err.message);
    return { estado: 'fallo', error: err.message };
  }
}

// Manda la venta a Post Affiliate Pro si vino de un clic de afiliado. La
// comisión se calcula sobre los productos: se descuenta el envío. OrderID =
// id de la venta (el webhook ya es idempotente, solo llega acá una vez).
async function enviarVentaPapDeVenta(venta, ventaId, items) {
  if (!papDisponible) return { estado: 'no_configurado' };
  if (!venta.pap_visitor_id) return { estado: 'no_aplica' };
  try {
    const envio = await get('SELECT costo FROM venta_envios WHERE venta_id = ?', [ventaId]);
    const totalCost = Math.max(0, Number(venta.monto) - Number(envio?.costo || 0));
    const modelos = (
      await all(
        'SELECT DISTINCT s.modelo FROM venta_items vi JOIN stickers_actual s ON s.id = vi.sticker_id WHERE vi.venta_id = ?',
        [ventaId]
      )
    )
      .map((r) => r.modelo)
      .filter(Boolean);
    await enviarVentaPap({
      orderId: ventaId,
      totalCost,
      visitorId: venta.pap_visitor_id,
      productId: modelos.join(',') || undefined,
      ip: venta.client_ip || null,
      userAgent: venta.client_ua || null,
      data1: `${items.length} unidad(es)`,
    });
    return { estado: 'enviado' };
  } catch (err) {
    console.error(`[PAP] no se pudo mandar la venta ${ventaId}:`, err.message);
    return { estado: 'fallo', error: err.message };
  }
}

// --- Alertas al admin (ver server/alertas-admin.js) ---

const horaAR = () => new Date().toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' });

// Resumen de una venta para las alertas. Por RF-22 NO incluye el valor del
// destino del comprador — solo si lo cargó o no.
async function resumenVenta(ventaId) {
  const venta = await get('SELECT * FROM ventas WHERE id = ?', [ventaId]);
  if (!venta) return [`Venta #${ventaId} (no está en la base)`];
  const items = await all(
    `SELECT vi.monto, vi.destino_tipo, vi.destino_valor, s.codigo_publico, s.modelo
       FROM venta_items vi JOIN stickers_actual s ON s.id = vi.sticker_id
      WHERE vi.venta_id = ? ORDER BY vi.id`,
    [ventaId]
  );
  const comprador = venta.comprador_id
    ? await get('SELECT nombre, email, whatsapp FROM compradores WHERE id = ?', [venta.comprador_id])
    : null;
  const vendedor = venta.vendedor_id ? await get('SELECT nombre FROM vendedores WHERE id = ?', [venta.vendedor_id]) : null;
  const envio = await get('SELECT * FROM venta_envios WHERE venta_id = ?', [ventaId]);
  const origen = venta.visitante_id
    ? await get(
        `SELECT utm_source, utm_medium, utm_campaign, utm_content, referer FROM visitas
          WHERE visitante_id = ? AND (utm_source IS NOT NULL OR referer IS NOT NULL) ORDER BY id LIMIT 1`,
        [venta.visitante_id]
      )
    : null;
  const origenTxt = origen
    ? [origen.utm_source, origen.utm_medium, origen.utm_campaign, origen.utm_content].filter(Boolean).join(' / ') ||
      origen.referer
    : null;
  return [
    `Venta #${venta.id} — ${pesos(venta.monto)}`,
    `Comprador: ${[comprador?.nombre, comprador?.email, comprador?.whatsapp].filter(Boolean).join(' · ') || '—'}`,
    `Vendedor: ${vendedor?.nombre || 'ninguno (online)'}`,
    `Productos (${items.length}):`,
    ...items.map(
      (it) =>
        `  • ${it.modelo || '—'} — ID ${it.codigo_publico} — ${pesos(it.monto)} — ${it.destino_tipo || 'sin función'}${
          it.destino_valor ? '' : ' (destino sin cargar)'
        }`
    ),
    envio
      ? `Envío: ${envio.calle} ${envio.numero}${envio.piso ? ` piso ${envio.piso}` : ''}${envio.depto ? ` dto ${envio.depto}` : ''}, ${envio.localidad}, ${envio.provincia} (CP ${envio.cp}) — ${pesos(envio.costo)} — para ${envio.dest_nombre} (${envio.dest_telefono || 'sin tel'})`
      : 'Envío: no (retira / presencial)',
    origenTxt && `Origen: ${origenTxt}`,
    `Hora: ${horaAR()}`,
  ];
}

// Alerta con el resumen de la venta en el medio. Fire-and-forget: nunca lanza.
function alertaVenta(ventaId, asunto, { antes = [], despues = [] } = {}) {
  resumenVenta(ventaId)
    .catch((err) => [`Venta #${ventaId} (no se pudo armar el resumen: ${err.message})`])
    .then((resumen) => avisarAdmin({ asunto, lineas: [...antes, ...resumen, ...despues] }));
}

const TXT_MAIL = {
  enviado: 'enviado',
  fallo: 'FALLÓ',
  sin_mail: 'no tiene mail cargado',
  no_configurado: 'no se mandó (Resend sin configurar)',
  no_aplica: 'no aplica',
};

// Venta confirmada: resumen + qué pasó con cada paso posterior al pago. El
// asunto marca ⚠️ si algo falló, para verlo sin abrir el mail.
function alertaVentaConfirmada(ventaId, { payment, avisos, envio, capi, pap, ga, enColaDeEntrega }) {
  const problemas = [];
  if (avisos.comprador !== 'enviado') problemas.push('mail al comprador');
  if (avisos.vendedor === 'fallo' || avisos.vendedor === 'sin_mail') problemas.push('mail al vendedor');
  if (avisos.error) problemas.push('avisos');

  let txtEnvio = 'no aplica';
  let accion = null;
  if (envio.estado === 'por_despachar') {
    txtEnvio = `creado en Enviopack (tracking ${envio.tracking || '—'}) — falta llevarlo al correo`;
    accion = 'despachar el envío';
  } else if (envio.estado === 'a_coordinar') {
    txtEnvio = `ENTREGA PROPIA (${envio.zona || 'zona gratis'}) — a coordinar con el comprador; llevarlo antes del ${envio.fechaLimite} (mail con el link para coordinar: ${TXT_MAIL[envio.mailCoordinar] || envio.mailCoordinar})`;
    accion = 'coordinar la entrega en mano';
    if (envio.mailCoordinar === 'fallo' || envio.mailCoordinar === 'no_configurado') problemas.push('mail de coordinación');
  } else if (envio.estado === 'por_confirmar_enviopack') {
    txtEnvio = 'creado en Enviopack pero SIN confirmar — confirmalo a mano en el panel de Enviopack';
    accion = 'confirmar el envío en Enviopack';
  } else if (envio.estado === 'error_enviopack') {
    txtEnvio = `FALLÓ: ${envio.error} — reintentá desde Admin > Envíos`;
    problemas.push('Enviopack');
  } else if (envio.estado === 'no_configurado') {
    txtEnvio = 'NO se creó: Enviopack no está configurado en el server — crealo a mano';
    problemas.push('Enviopack');
  } else if (envio.estado === 'ya_creado') {
    txtEnvio = 'ya estaba creado';
  }
  if (capi.estado === 'fallo') problemas.push('Meta CAPI');
  if (pap?.estado === 'fallo') problemas.push('Post Affiliate Pro');
  if (ga?.estado === 'fallo') problemas.push('Google Analytics');

  const asunto = problemas.length
    ? `⚠️ Venta #${ventaId} cobrada con problemas: ${problemas.join(', ')}`
    : `✅ Venta #${ventaId} confirmada${accion ? ` — falta ${accion}` : ''}`;
  alertaVenta(ventaId, asunto, {
    antes: [`Mercado Pago aprobó el pago ${payment.id} (${payment.payment_method_id || '—'}).`, ''],
    despues: [
      '',
      'Qué pasó después del pago:',
      `  • Unidades: ${enColaDeEntrega ? 'en cola de entrega del vendedor (se activan al despachar)' : 'activadas'}`,
      `  • Mail al comprador: ${TXT_MAIL[avisos.comprador]}`,
      `  • Mail al vendedor: ${TXT_MAIL[avisos.vendedor]}`,
      avisos.error && `  • Error armando los mails: ${avisos.error}`,
      `  • Envío: ${txtEnvio}`,
      `  • Meta CAPI: ${capi.estado === 'fallo' ? `FALLÓ: ${capi.error}` : capi.estado === 'enviado' ? 'enviado' : 'no configurado'}`,
      pap && pap.estado !== 'no_configurado' &&
        `  • Afiliados (PAP): ${pap.estado === 'fallo' ? `FALLÓ: ${pap.error}` : pap.estado === 'enviado' ? 'venta registrada' : 'sin afiliado'}`,
      ga && `  • Google Analytics: ${ga.estado === 'fallo' ? `FALLÓ: ${ga.error}` : ga.estado === 'enviado' ? 'enviado' : 'no configurado'}`,
    ],
  });
}

// Checkout que termina en error (4xx/5xx): avisa al admin con el mensaje que
// vio el comprador + el detalle técnico si el handler lo dejó en
// res.locals.detalleError. Se engancha al principio del handler.
function alertarSiFallaCheckout(req, res, { flujo, ignorar = [] }) {
  let respuesta = null;
  const json = res.json.bind(res);
  res.json = (body) => {
    respuesta = body;
    return json(body);
  };
  res.on('finish', () => {
    if (res.statusCode < 400 || ignorar.includes(res.statusCode)) return;
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const envio = req.body?.envio;
    avisarAdmin({
      asunto: `❌ Checkout falló (${flujo}): ${respuesta?.error || `HTTP ${res.statusCode}`}`,
      lineas: [
        `Un comprador intentó pagar y el server respondió ${res.statusCode}.`,
        '',
        `Lo que vio: ${respuesta?.error || '(sin mensaje — error interno)'}`,
        res.locals.detalleError && `Detalle técnico: ${res.locals.detalleError}`,
        `Comprador: ${req.comprador?.email || req.body?.email || '—'}`,
        req.params?.codigo && `Llavero: ${req.params.codigo}`,
        items.length > 0 && `Pidió: ${items.map((i) => i?.modelo || '?').join(', ')}`,
        envio && `Envío a: ${envio.localidad || '—'}, ${envio.provincia || '—'} (CP ${envio.cp || '—'})`,
        req.body?.vendedorToken && `Link de vendedor: ${req.body.vendedorToken}`,
        req.body?.promoToken && `Promo: ${req.body.promoToken}`,
        `Hora: ${horaAR()}`,
      ],
    });
  });
}

// Barrido: ventas en las que el comprador fue a Mercado Pago pero, pasados
// MIN_AVISO_SIN_PAGO minutos, no llegó ni pago aprobado ni rechazado. Una sola
// alerta por venta (aviso_admin_sin_pago_en). Ventana de 1 día para no avisar
// en masa las pendientes viejas la primera vez que corre.
async function avisarPagosQueNoLlegaron() {
  try {
    const ventas = await all(
      `SELECT id, monto FROM ventas
        WHERE estado_pago = 'pendiente' AND aviso_admin_sin_pago_en IS NULL
          AND fecha < NOW() - make_interval(mins => ?::int)
          AND fecha > NOW() - INTERVAL '1 day'
        ORDER BY id`,
      [MIN_AVISO_SIN_PAGO]
    );
    for (const v of ventas) {
      await run('UPDATE ventas SET aviso_admin_sin_pago_en = NOW() WHERE id = ?', [v.id]);
      alertaVenta(v.id, `⏳ No llegó el pago — venta #${v.id} (${pesos(v.monto)})`, {
        antes: [
          `El comprador fue a Mercado Pago hace más de ${MIN_AVISO_SIN_PAGO} min y no llegó ningún pago (ni aprobado ni rechazado).`,
          'Puede haber abandonado, o estar pagando en efectivo (Rapipago/Pago Fácil). Las unidades siguen reservadas.',
          '',
        ],
      });
    }
  } catch (err) {
    console.error('[alerta admin] barrido de pagos que no llegaron:', err.message);
  }
}
setInterval(avisarPagosQueNoLlegaron, 5 * 60 * 1000);

// Barrido de entregas propias que quedaron en depósito ("no estaba"): manda el
// recordatorio de los días 7 y 20 (una vez cada uno) y, a los DIAS_DEPOSITO,
// las pasa a 'vencido' y te avisa para que resuelvas (p. ej. devolver la plata).
// Idempotente: cada paso se "reclama" con un UPDATE ... RETURNING que sólo
// toma las filas que todavía no lo tuvieron, así que correr de más no repite mails.
// Cada recordatorio sólo corre en su tramo (7→20 y 20→30): si el server estuvo
// caído no manda uno viejo tarde.
const RECORDATORIOS_DEPOSITO = [
  { col: 'recordatorio7_en', desde: 7, hasta: 20 },
  { col: 'recordatorio20_en', desde: 20, hasta: DIAS_DEPOSITO },
];

async function barridoEntregasEnDeposito() {
  try {
    for (const { col, desde, hasta } of RECORDATORIOS_DEPOSITO) {
      const filas = await all(
        `UPDATE venta_envios SET ${col} = NOW()
          WHERE modo = 'entrega_propia' AND estado = 'no_estaba' AND ${col} IS NULL
            AND no_estaba_en <= NOW() - make_interval(days => ?::int)
            AND no_estaba_en >  NOW() - make_interval(days => ?::int)
          RETURNING *`,
        [desde, hasta]
      );
      for (const e of filas) {
        const diasRestantes = DIAS_DEPOSITO - desde;
        const r = await enviarMailEntrega(e, e.token, (d) => mailEntregaRecordatorio({ ...d, diasRestantes }));
        console.log(`[entrega propia] recordatorio día ${desde} — venta ${e.venta_id}: ${r}`);
      }
    }
    const vencidas = await all(
      `UPDATE venta_envios SET estado = 'vencido', vencido_en = NOW()
        WHERE modo = 'entrega_propia' AND estado = 'no_estaba'
          AND no_estaba_en <= NOW() - make_interval(days => ?::int)
        RETURNING *`,
      [DIAS_DEPOSITO]
    );
    for (const e of vencidas) {
      const r = await enviarMailEntrega(e, e.token, (d) => mailEntregaVencida(d));
      alertaVenta(e.venta_id, `⌛ Venció el depósito de 30 días — venta #${e.venta_id}`, {
        antes: [
          `El comprador no pidió el envío por correo en ${DIAS_DEPOSITO} días. El llavero sigue en tu depósito.`,
          `Mail de aviso al comprador: ${TXT_MAIL[r] || r}.`,
          'Resolvelo con él (devolución, envío igual, etc.) y después cerralo desde Admin > Entregas propias.',
          '',
        ],
      });
    }
  } catch (err) {
    console.error('[entrega propia] barrido de depósito:', err.message);
  }
}
setInterval(barridoEntregasEnDeposito, 60 * 60 * 1000);
// También una vez poco después de arrancar (Render/servidor propio reinician).
setTimeout(barridoEntregasEnDeposito, 30_000);

// Mercado Pago llama acá cuando cambia el estado de un pago (no hay sesión de
// usuario en este request). Confirmamos el estado real contra la API de MP en
// vez de confiar en el payload de la notificación (evita pagos falsificados).
app.post('/api/pagos/webhook', async (req, res) => {
  if (!MP_ENABLED) return res.sendStatus(200);

  const type = req.query.type || req.body?.type || req.body?.topic;
  const paymentId = req.query['data.id'] || req.body?.data?.id;
  if (type !== 'payment' || !paymentId) return res.sendStatus(200);

  try {
    const payment = await new Payment(mpClient).get({ id: paymentId });
    const ventaId = Number(payment.external_reference);
    const venta = await get('SELECT * FROM ventas WHERE id = ?', [ventaId]);
    if (!venta && payment.status === 'approved') {
      avisarAdmin({
        asunto: `🚨 Pago aprobado sin venta — MP ${payment.id}`,
        lineas: [
          `Mercado Pago aprobó el pago ${payment.id} por ${pesos(payment.transaction_amount)}, pero no hay ninguna venta #${payment.external_reference || '—'} en la base.`,
          'Nadie recibió nada: revisalo en Mercado Pago y contactá al comprador.',
          `Pagador: ${payment.payer?.email || '—'}`,
          `Hora: ${horaAR()}`,
        ],
      });
    }
    if (!venta || venta.estado_pago === 'confirmado') return res.sendStatus(200);

    const items = await all('SELECT * FROM venta_items WHERE venta_id = ?', [ventaId]);

    if (payment.status === 'approved') {
      await run('UPDATE ventas SET estado_pago = ?, payment_id = ? WHERE id = ?', [
        'confirmado',
        String(payment.id),
        ventaId,
      ]);
      // Venta presencial (con vendedor): entra a la cola de entrega con un
      // código de retiro. La unidad física se ata recién en el despacho — ver
      // "Cola de entrega y botón de despacho" en el vault. Sólo si no lo tiene
      // ya (webhook idempotente).
      if (venta.vendedor_id && !venta.codigo_retiro) {
        await run(
          `UPDATE ventas SET codigo_retiro = ?, token_comprador = ?, retiro_estado = 'pendiente', retiro_expira_en = ? WHERE id = ?`,
          [await generarCodigoRetiro(), randomBytes(16).toString('hex'), isoInMinutes(RETIRO_TTL_MIN), ventaId]
        );
        for (const item of items) {
          await run('UPDATE venta_items SET sticker_reservado_id = COALESCE(sticker_reservado_id, sticker_id) WHERE id = ?', [item.id]);
        }
      }
      // Activamos cada sticker de la venta — una venta con varios items activa
      // varios stickers a la vez. El destino es opcional: si el comprador no
      // lo cargó al pagar, el sticker igual queda "activo" y disponible para
      // usar/editar desde su panel apenas quiera (ver mi-panel.js).
      // Venta presencial con cola de entrega: el sticker NO se activa acá —
      // queda 'vendido_pendiente' hasta que el vendedor lo despache (late
      // binding). El destino también se aplica recién en la entrega.
      const enColaDeEntrega = !!venta.vendedor_id;

      for (const item of items) {
        if (!enColaDeEntrega && item.destino_valor) {
          // Ya debería venir normalizado desde /api/ventas, pero re-normalizamos
          // por las dudas (ventas viejas, cargas manuales) y caemos al crudo si
          // no valida — mejor un destino raro que ninguno.
          const norm = normalizarDestino(item.destino_tipo, item.destino_valor);
          await db.execute({
            sql: `INSERT INTO destinos (sticker_id, tipo, valor, actualizado_en) VALUES (?, ?, ?, NOW())
             ON CONFLICT(sticker_id) DO UPDATE SET tipo = excluded.tipo, valor = excluded.valor, actualizado_en = NOW()`,
            args: [item.sticker_id, item.destino_tipo, norm.valor || aUrlAbsoluta(item.destino_valor) || item.destino_valor],
          });
        }
        if (!enColaDeEntrega) await transicionarSticker(item.sticker_id, { estado: 'activo' });
        // Si este sticker se activó vía una "activación liberada con pago",
        // marcamos esa liberación como usada (la gratis se marca en el POST).
        await run(
          `UPDATE activaciones_liberadas SET usada_en = NOW(), usada_por_comprador_id = ?, venta_id = ?
            WHERE sticker_id = ? AND gratis = FALSE AND usada_en IS NULL AND revocada_en IS NULL`,
          [venta.comprador_id, ventaId, item.sticker_id]
        );
      }
      // Aviso por mail (best-effort) al comprador y al vendedor con el/los
      // codigo_publico que corresponden a esta venta — es el ID que el
      // vendedor tiene que entregar y el comprador tiene que recibir.
      const avisos = await notificarVentaConfirmada(ventaId);
      // Compra online con envío a domicilio: recién ahora (pago confirmado)
      // creamos el envío en Enviopack. Ver "Envio a domicilio" en el vault.
      const envio = await crearEnvioParaVenta(ventaId);
      // Meta CAPI: mismo event_id que el Purchase del pixel (src/comprar.js)
      // para que Meta dedupe. Best-effort — nunca puede frenar la venta.
      const capi = await enviarCapiPurchaseDeVenta(venta, ventaId);
      // Post Affiliate Pro: comisión al afiliado del clic. Best-effort.
      const pap = await enviarVentaPapDeVenta(venta, ventaId, items);
      // Google Analytics: purchase server-side. Best-effort.
      const ga = await enviarGaPurchaseDeVenta(venta, ventaId);
      // Alerta al admin con el resultado de cada paso de arriba.
      alertaVentaConfirmada(ventaId, { payment, avisos, envio, capi, pap, ga, enColaDeEntrega });
    } else if (payment.status === 'rejected' || payment.status === 'cancelled') {
      // MP notifica el mismo pago más de una vez: avisamos solo la primera.
      if (venta.estado_pago !== 'rechazado' || venta.payment_id !== String(payment.id)) {
        alertaVenta(ventaId, `🔴 Pago rechazado — venta #${ventaId} (${pesos(venta.monto)})`, {
          antes: [
            `Mercado Pago: ${payment.status} — ${payment.status_detail || 'sin detalle'}`,
            `Medio: ${[payment.payment_method_id, payment.payment_type_id].filter(Boolean).join(' / ') || '—'}`,
            'Se liberaron las unidades reservadas.',
            '',
          ],
        });
      }
      await run('UPDATE ventas SET estado_pago = ?, payment_id = ? WHERE id = ?', [
        'rechazado',
        String(payment.id),
        ventaId,
      ]);
      // Liberamos todos los stickers reservados de esta venta para que vuelvan a estar disponibles.
      for (const item of items) {
        const actual = await get('SELECT estado FROM stickers_actual WHERE id = ?', [item.sticker_id]);
        if (actual?.estado === 'vendido_pendiente') {
          await transicionarSticker(item.sticker_id, { comprador_id: null, estado: 'en_stock' });
        }
      }
    }
    res.sendStatus(200);
  } catch (err) {
    console.error('[Mercado Pago] error procesando webhook:', err.message);
    avisarAdmin({
      asunto: `🚨 Error procesando un pago de Mercado Pago (${paymentId})`,
      lineas: [
        `Pago MP: ${paymentId}`,
        `Error: ${err.message}`,
        '',
        'Puede haber quedado cobrado pero sin activar / sin envío. Revisá la venta en el admin y el pago en Mercado Pago.',
        `Hora: ${horaAR()}`,
      ],
    });
    res.sendStatus(200); // devolvemos 200 igual — si no, MP reintenta agresivamente
  }
});

// --- Admin (/admin) — inventario, vendedores, ventas, comisiones ---
// RF-22: separación de permisos — el admin NO tiene, por diseño, ningún
// endpoint para leer o editar el destino configurado por un comprador.

// Fuerza bruta contra la contraseña del admin: 5 fallos por IP y, como la IP
// se puede disfrazar, además un tope global de 20 fallos cada 15 minutos.
// Si alguien ataca, el admin también queda bloqueado un rato: preferible a
// que adivinen la clave.
const adminFallosPorIp = crearLimitador({ max: 5, ventanaMs: 15 * 60_000 });
const adminFallosGlobal = crearLimitador({ max: 20, ventanaMs: 15 * 60_000 });

// Comparación en tiempo constante (sobre los hashes, así el largo no importa):
// con `!==` el tiempo de respuesta delata cuántos caracteres van bien.
function passwordAdminCorrecta(password) {
  return timingSafeEqual(
    createHash('sha256').update(password).digest(),
    createHash('sha256').update(ADMIN_PASSWORD).digest()
  );
}

app.post('/api/admin/login', async (req, res) => {
  if (!ADMIN_PASSWORD) return res.status(503).json({ error: 'El panel de admin todavía no está configurado.' });
  const password = String(req.body?.password || '');

  const ip = req.ip || 'unknown';
  if (!adminFallosPorIp.permitido(ip) || !adminFallosGlobal.permitido('admin')) {
    return res.status(429).json({ error: DEMASIADOS_INTENTOS });
  }
  if (!passwordAdminCorrecta(password)) {
    adminFallosPorIp.registrarFallo(ip);
    adminFallosGlobal.registrarFallo('admin');
    return res.status(401).json({ error: 'Contraseña incorrecta.' });
  }
  adminFallosPorIp.limpiar(ip);

  const token = generateToken();
  await run('INSERT INTO admin_sesiones (token_hash, expira) VALUES (?, ?)', [
    hashValue(token),
    isoInMinutes(ADMIN_SESSION_TTL_MINUTES),
  ]);
  res.json({ token });
});

app.delete('/api/admin/session', async (req, res) => {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (token) await run('DELETE FROM admin_sesiones WHERE token_hash = ?', [hashValue(token)]);
  res.status(204).end();
});

async function requireAdmin(req, res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return res.status(401).json({ error: 'Falta autenticación.' });

  const tokenHash = hashValue(token);
  const sesion = await get(`SELECT * FROM admin_sesiones WHERE token_hash = ? AND expira > NOW()`, [
    tokenHash,
  ]);
  if (!sesion) return res.status(401).json({ error: 'Sesión inválida o expirada.' });

  await run('UPDATE admin_sesiones SET expira = ? WHERE id = ?', [isoInMinutes(ADMIN_SESSION_TTL_MINUTES), sesion.id]);
  next();
}

// --- Panel del vendedor (/vendedor) — login con contraseña + WhatsApp o email,
// ver qué stickers vendidos todavía tiene que entregar (RS-06: verificación de
// entrega física por codigo_publico). ---

const ES_EMAIL = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

app.post('/api/vendedor/login', async (req, res) => {
  // Acepta `identificador` (nuevo, whatsapp o email) y `whatsapp` (compat).
  const identificador = String(req.body?.identificador || req.body?.whatsapp || req.body?.email || '').trim();
  const password = String(req.body?.password || '');
  if (!identificador || !password) return res.status(400).json({ error: 'Faltan datos.' });

  // Mismos topes que el login con contraseña del comprador: por IP y por cuenta.
  const ip = req.ip || 'unknown';
  const claveCuenta = identificador.toLowerCase();
  if (!loginFallosPorIp.permitido(ip) || !vendedorFallosPorCuenta.permitido(claveCuenta)) {
    return res.status(429).json({ error: DEMASIADOS_INTENTOS });
  }

  const porEmail = identificador.includes('@');
  const vendedor = await get(
    porEmail
      ? 'SELECT * FROM vendedores WHERE LOWER(email) = LOWER(?)'
      : 'SELECT * FROM vendedores WHERE whatsapp = ?',
    [identificador]
  );
  // Compara siempre (con el hash de relleno si no hay cuenta), para que el
  // tiempo de respuesta no delate qué usuarios existen.
  const ok = await bcrypt.compare(password, vendedor?.password_hash || HASH_RELLENO);
  if (!vendedor || !vendedor.password_hash || !ok) {
    loginFallosPorIp.registrarFallo(ip);
    vendedorFallosPorCuenta.registrarFallo(claveCuenta);
    return res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
  }
  vendedorFallosPorCuenta.limpiar(claveCuenta);

  const token = generateToken();
  await run('INSERT INTO vendedor_sesiones (vendedor_id, token_hash, expira) VALUES (?, ?, ?)', [
    vendedor.id,
    hashValue(token),
    isoInMinutes(VENDEDOR_SESSION_TTL_MINUTES),
  ]);
  res.json({ token, vendedor: { id: vendedor.id, nombre: vendedor.nombre, codigoRef: vendedor.codigo_ref } });
});

app.delete('/api/vendedor/session', async (req, res) => {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (token) await run('DELETE FROM vendedor_sesiones WHERE token_hash = ?', [hashValue(token)]);
  res.status(204).end();
});

async function requireVendedor(req, res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return res.status(401).json({ error: 'Falta autenticación.' });

  const tokenHash = hashValue(token);
  const sesion = await get(`SELECT * FROM vendedor_sesiones WHERE token_hash = ? AND expira > NOW()`, [tokenHash]);
  if (!sesion) return res.status(401).json({ error: 'Sesión inválida o expirada.' });

  await run('UPDATE vendedor_sesiones SET expira = ? WHERE id = ?', [
    isoInMinutes(VENDEDOR_SESSION_TTL_MINUTES),
    sesion.id,
  ]);

  req.vendedor = await get('SELECT id, nombre, codigo_ref, comision_pct, whatsapp FROM vendedores WHERE id = ?', [
    sesion.vendedor_id,
  ]);
  next();
}

app.get('/api/vendedor/me', requireVendedor, (req, res) => {
  const { id, nombre, codigo_ref, comision_pct } = req.vendedor;
  res.json({ id, nombre, codigoRef: codigo_ref, comisionPct: comision_pct });
});

// Stock que el admin le asignó a este vendedor y todavía no vendió — lo que
// tiene físicamente consigo para vender.
app.get('/api/vendedor/stock', requireVendedor, async (req, res) => {
  // Mismo orden que usa la reserva de venta (reservarUnidad): la más vieja en
  // stock de cada combo es la "#1", la próxima que se entrega.
  const rows = await all(
    `SELECT id, codigo_publico, modelo, funcion FROM stickers_actual
       WHERE vendedor_id = ? AND etapa = 'en_vendedor' AND estado = 'en_stock'
       ORDER BY modelo, funcion, creado_en ASC, id ASC`,
    [req.vendedor.id]
  );
  // Agrupado por combo (modelo + función), con la posición en la cola de
  // entrega. La posición es dinámica: al venderse la #1, la #2 pasa a ser #1.
  const grupos = new Map();
  for (const r of rows) {
    const modelo = r.modelo || 'suelto';
    const funcion = r.funcion || null;
    const key = `${modelo}__${funcion || ''}`;
    if (!grupos.has(key)) grupos.set(key, { modelo, funcion, unidades: [] });
    const g = grupos.get(key);
    g.unidades.push({ posicion: g.unidades.length + 1, codigoPublico: r.codigo_publico, id: r.id });
  }
  res.json([...grupos.values()]);
});

// Ventas ya confirmadas (pagadas) de este vendedor — el codigo_publico de cada
// una es el ID que tiene que coincidir con el imprimible que le entrega al
// comprador (mecanismo de verificación de entrega, RS-06). El admin es quien
// después marca la entrega/liquidación desde su propio panel.
app.get('/api/vendedor/ventas', requireVendedor, async (req, res) => {
  const rows = await all(
    `SELECT s.id, s.codigo_publico, s.modelo, s.funcion, s.vigente_desde, c.whatsapp AS comprador_whatsapp, c.nombre AS comprador_nombre
       FROM stickers_actual s
       LEFT JOIN compradores c ON c.id = s.comprador_id
       WHERE s.vendedor_id = ? AND s.etapa = 'vendido' AND s.estado = 'activo'
       ORDER BY s.vigente_desde DESC`,
    [req.vendedor.id]
  );
  res.json(
    rows.map((r) => ({
      id: r.id,
      codigoPublico: r.codigo_publico,
      modelo: r.modelo || 'suelto',
      funcion: r.funcion,
      vendidoEn: r.vigente_desde,
      comprador: r.comprador_whatsapp ? { whatsapp: r.comprador_whatsapp, nombre: r.comprador_nombre } : null,
    }))
  );
});

// Estado de comisión del vendedor para la barra dinámica del panel. Devuelve
// { modeloActivo: false } mientras el modelo variable no esté activo — el panel
// simplemente no muestra la sección.
app.get('/api/vendedor/comision', requireVendedor, async (req, res) => {
  const c = await calcularComisionVendedor(req.vendedor.id);
  if (!c.modeloActivo) return res.json({ modeloActivo: false });
  res.json({
    modeloActivo: true,
    total: c.total,
    pendiente: c.pendiente,
    desde: c.desde,
    hasta: c.hasta,
    unidadesHoy: c.unidadesHoy,
    deuda: c.deuda,
    esSabadoHoy: c.esSabadoHoy,
    extraMarginalHoy: c.extraMarginalHoy,
    tramoActual: c.tramoActual,
    proximoTramo: c.proximoTramo,
    tramos: c.tramos,
    ultimosDias: c.porDia.slice(-14),
  });
});

app.get('/api/admin/vendedores', requireAdmin, async (req, res) => {
  const vendedores = await all(`
    SELECT v.*,
      (SELECT COUNT(*) FROM stickers_actual s WHERE s.vendedor_id = v.id) AS stock_total,
      (SELECT COUNT(*) FROM stickers_actual s WHERE s.vendedor_id = v.id AND s.estado = 'en_stock') AS stock_disponible
    FROM vendedores v ORDER BY v.id
  `);
  // Links de promo por vendedor (uno por promo activa), para el modal "Ver links".
  const promoTokens = await all(`
    SELECT t.vendedor_id, t.token, p.nombre
      FROM vendedor_promo_tokens t
      JOIN promociones p ON p.id = t.promocion_id
     WHERE p.activa
     ORDER BY p.id
  `);
  const linksPromoPorVendedor = new Map();
  for (const t of promoTokens) {
    if (!linksPromoPorVendedor.has(t.vendedor_id)) linksPromoPorVendedor.set(t.vendedor_id, []);
    linksPromoPorVendedor
      .get(t.vendedor_id)
      .push({ nombre: t.nombre, url: `${PUBLIC_ROUTER_BASE}/comprar.html?s=${t.token}` });
  }
  res.json(
    vendedores.map((v) => ({
      id: v.id,
      nombre: v.nombre,
      codigoRef: v.codigo_ref,
      linkToken: v.link_token,
      linkCompra: `${PUBLIC_ROUTER_BASE}/comprar.html?s=${v.link_token}`,
      links: [
        { nombre: 'Venta común', url: `${PUBLIC_ROUTER_BASE}/comprar.html?s=${v.link_token}` },
        ...(linksPromoPorVendedor.get(v.id) || []),
      ],
      comisionPct: v.comision_pct,
      whatsapp: v.whatsapp,
      email: v.email,
      aliasMp: v.alias_mp,
      tieneLogin: Boolean(v.password_hash),
      stockTotal: v.stock_total,
      stockDisponible: v.stock_disponible,
    }))
  );
});

const BCRYPT_ROUNDS = 10;

app.post('/api/admin/vendedores', requireAdmin, async (req, res) => {
  const nombre = String(req.body?.nombre || '').trim();
  const codigoRef = String(req.body?.codigoRef || '').trim().toLowerCase();
  const comisionPct = Number(req.body?.comisionPct ?? 50);
  const whatsapp = String(req.body?.whatsapp || '').trim();
  const email = String(req.body?.email || '').trim().toLowerCase();
  const aliasMp = String(req.body?.aliasMp || '').trim();
  const password = String(req.body?.password || '');

  if (!nombre || !codigoRef) return res.status(400).json({ error: 'Faltan datos.' });
  if (!/^[a-z0-9-]+$/.test(codigoRef)) {
    return res.status(400).json({ error: 'El código de referencia solo puede tener letras, números y guiones.' });
  }
  if (email && !ES_EMAIL(email)) return res.status(400).json({ error: 'El email no tiene un formato válido.' });
  const contacto = whatsapp || email;
  if (contacto && !password) {
    return res.status(400).json({ error: 'Si cargás WhatsApp o email para su login, definí también una contraseña.' });
  }

  const existe = await get('SELECT id FROM vendedores WHERE codigo_ref = ?', [codigoRef]);
  if (existe) return res.status(409).json({ error: 'Ya existe un vendedor con ese código de referencia.' });
  if (whatsapp) {
    const otroWa = await get('SELECT id FROM vendedores WHERE whatsapp = ?', [whatsapp]);
    if (otroWa) return res.status(409).json({ error: 'Ya existe un vendedor con ese WhatsApp.' });
  }
  if (email) {
    const otroMail = await get('SELECT id FROM vendedores WHERE LOWER(email) = ?', [email]);
    if (otroMail) return res.status(409).json({ error: 'Ya existe un vendedor con ese email.' });
  }

  const passwordHash = password ? await bcrypt.hash(password, BCRYPT_ROUNDS) : null;
  const linkToken = generateLinkToken();
  const result = await run(
    'INSERT INTO vendedores (nombre, codigo_ref, comision_pct, whatsapp, email, alias_mp, password_hash, link_token) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [nombre, codigoRef, comisionPct, whatsapp || null, email || null, aliasMp || null, passwordHash, linkToken]
  );
  const nuevoVendedorId = result.lastInsertRowid;
  // Escala de comisión variable por defecto (inerte hasta que se active el modelo).
  await asegurarTramosComision(nuevoVendedorId);
  // Un token de link por cada promo activa (mismo criterio que el backfill de db.js).
  const promosActivas = await all('SELECT id FROM promociones WHERE activa');
  for (const p of promosActivas) {
    await run('INSERT INTO vendedor_promo_tokens (vendedor_id, promocion_id, token) VALUES (?, ?, ?)', [
      nuevoVendedorId,
      p.id,
      generateLinkToken(),
    ]);
  }
  res.status(201).json({
    id: nuevoVendedorId,
    nombre,
    codigoRef,
    linkToken,
    linkCompra: `${PUBLIC_ROUTER_BASE}/comprar.html?s=${linkToken}`,
    comisionPct,
    whatsapp: whatsapp || null,
    email: email || null,
    aliasMp: aliasMp || null,
  });
});

// Promos activas, para elegir a cuál atar un link nuevo.
app.get('/api/admin/promociones', requireAdmin, async (req, res) => {
  const rows = await all('SELECT id, slug, nombre, unidades_pack, activa FROM promociones ORDER BY id');
  res.json(rows.map((p) => ({ id: p.id, slug: p.slug, nombre: p.nombre, unidadesPack: p.unidades_pack, activa: p.activa })));
});

// Links de promo genéricos (sin vendedor) — para campañas de pauta u otro
// canal online. Ver resolverPromoLink / GET /api/public/promo/:token.
app.get('/api/admin/promo-links', requireAdmin, async (req, res) => {
  const rows = await all(`
    SELECT t.id, t.token, t.etiqueta, t.activo, t.creado_en, p.nombre AS promo_nombre
      FROM promo_links t
      JOIN promociones p ON p.id = t.promocion_id
     ORDER BY t.creado_en DESC
  `);
  res.json(
    rows.map((r) => ({
      id: r.id,
      token: r.token,
      etiqueta: r.etiqueta,
      activo: r.activo,
      promoNombre: r.promo_nombre,
      url: `${PUBLIC_ROUTER_BASE}/pedido.html?promo=${r.token}`,
    }))
  );
});

app.post('/api/admin/promo-links', requireAdmin, async (req, res) => {
  const promocionId = Number(req.body?.promocionId);
  const etiqueta = String(req.body?.etiqueta || '').trim() || null;
  if (!Number.isInteger(promocionId)) return res.status(400).json({ error: 'Falta promocionId.' });
  const promo = await get('SELECT id, nombre FROM promociones WHERE id = ? AND activa', [promocionId]);
  if (!promo) return res.status(404).json({ error: 'Promo no encontrada o inactiva.' });

  const token = generateLinkToken();
  const result = await run('INSERT INTO promo_links (token, promocion_id, etiqueta) VALUES (?, ?, ?)', [
    token,
    promocionId,
    etiqueta,
  ]);
  res.status(201).json({
    id: result.lastInsertRowid,
    token,
    etiqueta,
    activo: true,
    promoNombre: promo.nombre,
    url: `${PUBLIC_ROUTER_BASE}/pedido.html?promo=${token}`,
  });
});

app.patch('/api/admin/promo-links/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const link = await get('SELECT id FROM promo_links WHERE id = ?', [id]);
  if (!link) return res.status(404).json({ error: 'Link no encontrado.' });
  const activo = Boolean(req.body?.activo);
  await run('UPDATE promo_links SET activo = ? WHERE id = ?', [activo, id]);
  res.json({ ok: true, activo });
});

// Códigos promocionales (ver server/codigos-promo.js). `usos` cuenta las ventas
// confirmadas que lo usaron.
app.get('/api/admin/codigos-promo', requireAdmin, async (req, res) => {
  const rows = await all(`
    SELECT c.*, (SELECT COUNT(*) FROM ventas v WHERE v.codigo_promo_id = c.id AND v.estado_pago = 'confirmado') AS usos
      FROM codigos_promo c ORDER BY c.id DESC`);
  res.json({ codigos: rows.map((r) => ({ ...r, usos: Number(r.usos) })) });
});

app.post('/api/admin/codigos-promo', requireAdmin, async (req, res) => {
  const codigo = normalizarCodigo(req.body?.codigo);
  if (!codigo) return res.status(400).json({ error: 'Código inválido: 4 a 32 letras, números o guiones.' });
  const tipo = String(req.body?.tipo || 'items_gratis');
  if (!TIPOS_CODIGO.includes(tipo)) return res.status(400).json({ error: 'Tipo inválido.' });
  const pct = tipo === 'pct' ? Number(req.body?.descuentoPct) : null;
  if (tipo === 'pct' && !(pct > 0 && pct <= 100)) return res.status(400).json({ error: 'descuentoPct debe estar entre 1 y 100.' });
  const maxUnidades = req.body?.maxUnidades == null || req.body.maxUnidades === '' ? null : Number(req.body.maxUnidades);
  if (maxUnidades != null && !(Number.isInteger(maxUnidades) && maxUnidades > 0)) return res.status(400).json({ error: 'maxUnidades inválido.' });
  const usosMax = req.body?.usosMax == null || req.body.usosMax === '' ? 1 : Number(req.body.usosMax);
  if (!(Number.isInteger(usosMax) && usosMax > 0)) return res.status(400).json({ error: 'usosMax inválido.' });
  const venceEn = req.body?.venceEn ? new Date(req.body.venceEn) : null;
  if (venceEn && Number.isNaN(venceEn.getTime())) return res.status(400).json({ error: 'venceEn inválido.' });
  if (await get('SELECT id FROM codigos_promo WHERE codigo = ?', [codigo])) {
    return res.status(409).json({ error: 'Ya existe un código igual.' });
  }
  const etiqueta = String(req.body?.etiqueta || '').trim().slice(0, 120) || null;
  await run(
    `INSERT INTO codigos_promo (codigo, etiqueta, tipo, descuento_pct, max_unidades, usos_max, vence_en)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [codigo, etiqueta, tipo, pct, maxUnidades, usosMax, venceEn ? venceEn.toISOString() : null]
  );
  res.status(201).json({ ok: true, codigo });
});

app.patch('/api/admin/codigos-promo/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!(await get('SELECT id FROM codigos_promo WHERE id = ?', [id]))) return res.status(404).json({ error: 'Código no encontrado.' });
  const activo = Boolean(req.body?.activo);
  await run('UPDATE codigos_promo SET activo = ? WHERE id = ?', [activo, id]);
  res.json({ ok: true, activo });
});

app.patch('/api/admin/vendedores/:id', requireAdmin, async (req, res) => {
  const vendedorId = Number(req.params.id);
  const vendedor = await get('SELECT * FROM vendedores WHERE id = ?', [vendedorId]);
  if (!vendedor) return res.status(404).json({ error: 'Vendedor no encontrado.' });

  const nombre = String(req.body?.nombre || '').trim();
  const codigoRef = String(req.body?.codigoRef || '').trim().toLowerCase();
  const comisionPct = Number(req.body?.comisionPct ?? vendedor.comision_pct);
  // whatsapp/password son opcionales en el PATCH: si no vienen en el body, se
  // conservan; si vienen vacíos explícitamente, se limpian (permite "sacarle" el login).
  const whatsapp = 'whatsapp' in (req.body || {}) ? String(req.body.whatsapp || '').trim() : vendedor.whatsapp;
  const email = 'email' in (req.body || {})
    ? String(req.body.email || '').trim().toLowerCase()
    : (vendedor.email || '');
  const aliasMp = 'aliasMp' in (req.body || {})
    ? String(req.body.aliasMp || '').trim()
    : (vendedor.alias_mp || '');
  const password = String(req.body?.password || '');

  if (!nombre || !codigoRef) return res.status(400).json({ error: 'Faltan datos.' });
  if (!/^[a-z0-9-]+$/.test(codigoRef)) {
    return res.status(400).json({ error: 'El código de referencia solo puede tener letras, números y guiones.' });
  }
  if (email && !ES_EMAIL(email)) return res.status(400).json({ error: 'El email no tiene un formato válido.' });
  const contacto = whatsapp || email;
  if (contacto && !password && !vendedor.password_hash) {
    return res.status(400).json({ error: 'Si cargás WhatsApp o email para su login, definí también una contraseña.' });
  }

  const otro = await get('SELECT id FROM vendedores WHERE codigo_ref = ? AND id != ?', [codigoRef, vendedorId]);
  if (otro) return res.status(409).json({ error: 'Ya existe otro vendedor con ese código de referencia.' });
  if (whatsapp) {
    const otroWa = await get('SELECT id FROM vendedores WHERE whatsapp = ? AND id != ?', [whatsapp, vendedorId]);
    if (otroWa) return res.status(409).json({ error: 'Ya existe otro vendedor con ese WhatsApp.' });
  }
  if (email) {
    const otroMail = await get('SELECT id FROM vendedores WHERE LOWER(email) = ? AND id != ?', [email, vendedorId]);
    if (otroMail) return res.status(409).json({ error: 'Ya existe otro vendedor con ese email.' });
  }

  const passwordHash = password ? await bcrypt.hash(password, BCRYPT_ROUNDS) : vendedor.password_hash;
  await run('UPDATE vendedores SET nombre = ?, codigo_ref = ?, comision_pct = ?, whatsapp = ?, email = ?, alias_mp = ?, password_hash = ? WHERE id = ?', [
    nombre,
    codigoRef,
    comisionPct,
    whatsapp || null,
    email || null,
    aliasMp || null,
    contacto ? passwordHash : null,
    vendedorId,
  ]);
  res.json({ id: vendedorId, nombre, codigoRef, comisionPct, whatsapp: whatsapp || null, email: email || null, aliasMp: aliasMp || null });
});

app.delete('/api/admin/vendedores/:id', requireAdmin, async (req, res) => {
  const vendedorId = Number(req.params.id);
  const vendedor = await get('SELECT id FROM vendedores WHERE id = ?', [vendedorId]);
  if (!vendedor) return res.status(404).json({ error: 'Vendedor no encontrado.' });

  const stock = await get('SELECT id FROM stickers_actual WHERE vendedor_id = ? LIMIT 1', [vendedorId]);
  if (stock) return res.status(409).json({ error: 'Tiene stock asignado — reasigná o eliminá esos stickers primero.' });
  const venta = await get('SELECT id FROM ventas WHERE vendedor_id = ? LIMIT 1', [vendedorId]);
  if (venta) return res.status(409).json({ error: 'Tiene ventas registradas — no se puede eliminar un vendedor con historial.' });

  // Sin stock ni ventas: lo único que puede colgar es alguna sesión de panel.
  await run('DELETE FROM vendedor_sesiones WHERE vendedor_id = ?', [vendedorId]);
  await run('DELETE FROM vendedores WHERE id = ?', [vendedorId]);
  res.status(204).end();
});

app.get('/api/admin/stickers', requireAdmin, async (req, res) => {
  const rows = await all(`
    SELECT s.id, s.codigo_publico, s.uid_nfc, s.estado, s.funcion, s.modelo, s.protegido_en, s.creado_en, s.vigente_desde,
      s.lote_id, l.nombre AS lote_nombre, l.cantidad AS lote_cantidad, l.creado_en AS lote_creado_en, l.tipo AS lote_tipo,
      l.modo_activacion AS lote_modo_activacion,
      v.nombre AS vendedor_nombre, v.codigo_ref AS vendedor_ref,
      c.whatsapp AS comprador_whatsapp, c.nombre AS comprador_nombre,
      lib.id AS lib_id, lib.gratis AS lib_gratis
    FROM stickers_actual s
    LEFT JOIN lotes l ON l.id = s.lote_id
    LEFT JOIN vendedores v ON v.id = s.vendedor_id
    LEFT JOIN compradores c ON c.id = s.comprador_id
    LEFT JOIN LATERAL (
      SELECT a.id, a.gratis FROM activaciones_liberadas a
      WHERE a.sticker_id = s.id AND a.usada_en IS NULL AND a.revocada_en IS NULL
        AND (a.expira_en IS NULL OR a.expira_en > NOW())
      ORDER BY a.id DESC LIMIT 1
    ) lib ON TRUE
    ORDER BY s.id DESC
  `);
  res.json(
    rows.map((r) => ({
      id: r.id,
      codigoPublico: r.codigo_publico,
      uidNfc: r.uid_nfc,
      // Lote especial: modelo y función quedaron fijados al crear el lote —
      // el panel los muestra de solo lectura (ver admin.js).
      loteEspecial: esLoteEspecial(r.uid_nfc),
      estado: r.estado,
      funcion: r.funcion,
      modelo: r.modelo,
      protegidoEn: r.protegido_en,
      creadoEn: r.creado_en,
      // Fecha desde la que está vigente el estado actual — cuando el sticker
      // tiene vendedor asignado, coincide con la fecha de esa asignación (la
      // transición de vendedor siempre abre una fila nueva en sticker_estados).
      asignadoEn: r.vendedor_ref ? r.vigente_desde : null,
      lote: r.lote_nombre,
      loteId: r.lote_id,
      loteCantidad: r.lote_cantidad,
      loteCreadoEn: r.lote_creado_en,
      // Etiqueta libre del lote, si se le puso una (ej. "Activación Bloqueada").
      loteTipoNombre: r.lote_tipo || null,
      // Tipo derivado: 'especial' (llaveros pre-impresos sin candado, UID
      // sentinel), 'normal' (tanda registrada junta desde el panel), o
      // 'suelto' (chip cargado de a uno en el taller, sin lote).
      loteTipo: esLoteEspecial(r.uid_nfc) ? 'especial' : (r.lote_id ? 'normal' : 'suelto'),
      // Modo de activación: el real, derivado de la liberación vigente (o su
      // ausencia); `liberacionId` es la fila a revocar para volver a 'bloqueada'.
      modoActivacion: modoDeLiberacion(r.lib_id ? { gratis: r.lib_gratis } : null),
      liberacionId: r.lib_id || null,
      loteModoActivacion: r.lote_modo_activacion || null,
      vendedor: r.vendedor_nombre ? { nombre: r.vendedor_nombre, codigoRef: r.vendedor_ref } : null,
      comprador: r.comprador_whatsapp ? { whatsapp: r.comprador_whatsapp, nombre: r.comprador_nombre } : null,
    }))
  );
});

const MODELOS = ['llavero', 'tarjeta', 'placa'];

app.post('/api/admin/stickers/batch', requireAdmin, async (req, res) => {
  const cantidad = Math.min(Math.max(Number(req.body?.cantidad) || 0, 1), 100);
  const modelo = String(req.body?.modelo || '').trim();
  const funcion = String(req.body?.funcion || '').trim();
  const vendedorId = req.body?.vendedorId ? Number(req.body.vendedorId) : null;

  if (!MODELOS.includes(modelo)) return res.status(400).json({ error: 'Modelo inválido.' });
  if (funcion && !DESTINO_TIPOS.includes(funcion)) return res.status(400).json({ error: 'Función inválida.' });
  if (vendedorId) {
    const vendedor = await get('SELECT id FROM vendedores WHERE id = ?', [vendedorId]);
    if (!vendedor) return res.status(404).json({ error: 'Vendedor no encontrado.' });
  }

  // El lote se registra primero — agrupa los UID que se dan de alta juntos
  // en esta misma tanda, antes de asignarlos a un vendedor o comprador.
  const loteResult = await run('INSERT INTO lotes (nombre, cantidad) VALUES (?, ?)', [
    `Lote ${new Date().toISOString().slice(0, 10)} — ${modelo} x${cantidad}`,
    cantidad,
  ]);
  const loteId = loteResult.lastInsertRowid;

  const creados = [];
  for (let i = 0; i < cantidad; i++) {
    const codigoPublico = generateCodigoPublico();
    const uidNfc = generateUidNfc();
    const result = await run('INSERT INTO stickers (codigo_publico, uid_nfc, lote_id) VALUES (?, ?, ?)', [
      codigoPublico,
      uidNfc,
      loteId,
    ]);
    const stickerId = result.lastInsertRowid;
    await crearEstadoInicial(stickerId, { modelo, funcion: funcion || null, vendedorId });
    creados.push({ id: stickerId, codigoPublico, uidNfc });
  }

  res.status(201).json({ loteId, creados });
});

// Alta de un lote ESPECIAL (stickers ya impresos, sin candado físico, sin ID
// impreso). No se registra ningún UID real: cada sticker recibe un uid_nfc
// sentinel = LOTE_ESPECIAL_PREFIX + codigo_publico. Devuelve la lista de links
// de activación — uno por sticker — que hay que grabar en cada chip.
app.post('/api/admin/stickers/lote-especial', requireAdmin, async (req, res) => {
  const nombre = String(req.body?.nombre || '').trim() || `Lote especial ${new Date().toISOString().slice(0, 10)}`;
  const modeloDefault = String(req.body?.modelo || 'llavero').trim();
  // Sobrescribir: si ya hay un lote con este mismo nombre, en vez de crear uno
  // nuevo (y quedar con dos lotes homónimos) se le agregan los stickers al
  // lote existente. Los stickers que ya tenía no se tocan.
  const sobrescribir = req.body?.sobrescribir === true || req.body?.overwrite === true;

  // Tres formas de decir qué crear (en orden de prioridad):
  //  - items:   [{ modelo, funcion, codigo? }] → uno por entrada, con su función
  //  - codigos: ["abc123", ...]                → stickers ya grabados afuera
  //  - cantidad + modelo                       → N iguales, sin función
  const items = Array.isArray(req.body?.items) ? req.body.items : null;
  const codigosPedidos = Array.isArray(req.body?.codigos)
    ? req.body.codigos.map((c) => String(c || '').trim().toLowerCase()).filter(Boolean)
    : null;

  let specs;
  if (items) {
    if (!items.length) return res.status(400).json({ error: 'Agregá al menos un sticker.' });
    specs = items.map((it) => ({
      codigo: it?.codigo ? String(it.codigo).trim().toLowerCase() : null,
      modelo: String(it?.modelo || modeloDefault).trim(),
      funcion: it?.funcion ? String(it.funcion).trim() : null,
    }));
  } else if (codigosPedidos) {
    specs = codigosPedidos.map((c) => ({ codigo: c, modelo: modeloDefault, funcion: null }));
  } else {
    const cantidad = Math.min(Math.max(Number(req.body?.cantidad) || 0, 1), 100);
    specs = Array.from({ length: cantidad }, () => ({ codigo: null, modelo: modeloDefault, funcion: null }));
  }
  if (specs.length > 100) return res.status(400).json({ error: 'Máximo 100 stickers por lote.' });

  for (const s of specs) {
    if (!MODELOS.includes(s.modelo)) return res.status(400).json({ error: `Modelo inválido: ${s.modelo}` });
    if (s.funcion && !DESTINO_TIPOS.includes(s.funcion)) {
      return res.status(400).json({ error: `Función inválida: ${s.funcion}` });
    }
    if (s.codigo && !/^[a-z0-9]{3,32}$/.test(s.codigo)) {
      return res.status(400).json({ error: 'Cada código debe ser alfanumérico (3–32 chars).' });
    }
  }
  const codigos = specs.map((s) => s.codigo).filter(Boolean);
  if (new Set(codigos).size !== codigos.length) {
    return res.status(400).json({ error: 'Hay códigos repetidos en la lista.' });
  }
  if (codigos.length) {
    const enUso = await all(`SELECT codigo_publico FROM stickers WHERE codigo_publico = ANY(?)`, [codigos]);
    if (enUso.length) {
      return res.status(409).json({ error: `Ya existen: ${enUso.map((r) => r.codigo_publico).join(', ')}` });
    }
  }

  const loteExistente = sobrescribir
    ? await get('SELECT id FROM lotes WHERE nombre = ? ORDER BY id DESC LIMIT 1', [nombre])
    : null;
  let loteId;
  if (loteExistente) {
    loteId = loteExistente.id;
    await run('UPDATE lotes SET cantidad = COALESCE(cantidad, 0) + ? WHERE id = ?', [specs.length, loteId]);
  } else {
    // Un lote especial se activa por posesión pagando → modo 'liberada'.
    const loteResult = await run(
      "INSERT INTO lotes (nombre, modo_activacion, cantidad) VALUES (?, 'liberada', ?)",
      [nombre, specs.length]
    );
    loteId = loteResult.lastInsertRowid;
  }
  const vendedorId = await vendedorEspecialId();

  const creados = [];
  for (const s of specs) {
    let codigoPublico = s.codigo;
    // codigo_publico único (reintenta ante la colisión, muy poco probable)
    while (!codigoPublico) {
      const cand = generateCodigoPublico();
      const yaHay = await get('SELECT id FROM stickers WHERE codigo_publico = ?', [cand]);
      if (!yaHay) codigoPublico = cand;
    }
    const uidNfc = `${LOTE_ESPECIAL_PREFIX}${codigoPublico}`;
    const result = await run('INSERT INTO stickers (codigo_publico, uid_nfc, lote_id) VALUES (?, ?, ?)', [
      codigoPublico,
      uidNfc,
      loteId,
    ]);
    await crearEstadoInicial(result.lastInsertRowid, { modelo: s.modelo, funcion: s.funcion, vendedorId });
    creados.push({
      id: result.lastInsertRowid,
      codigoPublico,
      modelo: s.modelo,
      funcion: s.funcion,
      // Se graba el router del backend (302 puro): el primer tap de un lote
      // especial sin dueño redirige a /activacion/ desde /v/, y una vez
      // activado el tap va directo al destino sin pasar por ninguna pantalla.
      link: `${PUBLIC_ROUTER_BASE}/v/${codigoPublico}`,
    });
  }

  res.status(201).json({
    loteId,
    cantidad: creados.length,
    creados,
    links: creados.map((c) => c.link),
    loteReusado: Boolean(loteExistente),
  });
});

// Alta individual "de taller": partís de un uid_nfc real (leído del chip físico)
// en vez de generarlo al azar. Devuelve la clave de escritura derivada UNA
// SOLA VEZ, para programar el chip en el momento — no se guarda en ningún lado.
app.post('/api/admin/stickers/individual', requireAdmin, async (req, res) => {
  if (!CHIP_MASTER_SECRET) {
    return res.status(503).json({ error: 'Configurá CHIP_MASTER_SECRET antes de dar de alta chips reales.' });
  }
  const uidNfc = String(req.body?.uidNfc || '').trim();
  // Función, modelo y vendedor son opcionales acá a propósito: el alta de un
  // chip NFC, la asignación de función/modelo (según qué impreso 3D lo lleva
  // adentro) y la asignación de vendedor no siempre pasan en el mismo
  // momento ni en ese orden — cada una se puede completar después, por
  // separado (ver PATCH /stickers/:id/funcion, /modelo y /asignar).
  const funcion = String(req.body?.funcion || '').trim();
  const modelo = String(req.body?.modelo || '').trim();
  const vendedorId = req.body?.vendedorId ? Number(req.body.vendedorId) : null;
  // ID de imprimible: el mismo código que se graba en el NFC, para que el
  // impreso 3D y el chip que lleva adentro queden identificados con un único
  // id físico. Si no se especifica, se genera uno al azar (comportamiento previo).
  const codigoImprimible = String(req.body?.codigoImprimible || '').trim();
  // Lote al que pertenece este UID — opcional: se puede registrar "suelto"
  // (sin lote) o asociarlo a un lote ya existente dado de alta antes.
  const loteId = req.body?.loteId ? Number(req.body.loteId) : null;
  // Sobrescribir: si el UID ya está registrado, en vez de cortar con 409 se
  // re-aplica función / modelo / vendedor / lote sobre el chip existente. El
  // codigo_publico (y por lo tanto la URL y las claves derivadas del UID) no
  // cambia. La activación y el dueño, si ya está activo, se conservan.
  const sobrescribir = req.body?.sobrescribir === true || req.body?.overwrite === true;

  if (!uidNfc) return res.status(400).json({ error: 'Falta el UID del chip.' });
  if (funcion && !DESTINO_TIPOS.includes(funcion)) return res.status(400).json({ error: 'Función inválida.' });
  if (modelo && !MODELOS.includes(modelo)) return res.status(400).json({ error: 'Modelo inválido.' });
  if (vendedorId) {
    const vendedor = await get('SELECT id FROM vendedores WHERE id = ?', [vendedorId]);
    if (!vendedor) return res.status(404).json({ error: 'Vendedor no encontrado.' });
  }
  if (loteId) {
    const lote = await get('SELECT id FROM lotes WHERE id = ?', [loteId]);
    if (!lote) return res.status(404).json({ error: 'Lote no encontrado.' });
  }

  const existente = await get('SELECT id, codigo_publico, lote_id FROM stickers WHERE uid_nfc = ?', [uidNfc]);
  if (existente && !sobrescribir) return res.status(409).json({ error: 'Ese UID ya está registrado.' });

  const writePassword = deriveChipPassword(uidNfc);
  const writePack = deriveChipPack(uidNfc);

  if (existente) {
    // El chip físico es el mismo (UID) → se conserva su codigo_publico y solo
    // se re-aplican los campos que vengan seteados en esta pasada.
    if (loteId && loteId !== existente.lote_id) {
      await run('UPDATE stickers SET lote_id = ? WHERE id = ?', [loteId, existente.id]);
      await run('UPDATE lotes SET cantidad = COALESCE(cantidad, 0) + 1 WHERE id = ?', [loteId]);
    }
    // No se toca `estado` ni `comprador_id`: si el chip ya estaba vendido /
    // activo, sigue estándolo — sobrescribir solo re-apunta función/modelo/vendedor.
    await transicionarSticker(existente.id, {
      ...(modelo ? { modelo } : {}),
      ...(funcion ? { funcion } : {}),
      ...(vendedorId ? { vendedor_id: vendedorId } : {}),
    });
    return res.status(200).json({
      id: existente.id,
      codigoPublico: existente.codigo_publico,
      uidNfc,
      loteId: loteId || existente.lote_id,
      url: `${PUBLIC_ROUTER_BASE}/v/${existente.codigo_publico}`,
      writePassword,
      writePack,
      sobrescrito: true,
    });
  }

  if (codigoImprimible) {
    const codigoEnUso = await get('SELECT id FROM stickers WHERE codigo_publico = ?', [codigoImprimible]);
    if (codigoEnUso) return res.status(409).json({ error: 'Ese ID de imprimible ya está en uso.' });
  }

  const codigoPublico = codigoImprimible || generateCodigoPublico();
  const result = await run('INSERT INTO stickers (codigo_publico, uid_nfc, lote_id) VALUES (?, ?, ?)', [
    codigoPublico,
    uidNfc,
    loteId,
  ]);
  await crearEstadoInicial(result.lastInsertRowid, { modelo: modelo || null, funcion: funcion || null, vendedorId });
  // Mantenemos `cantidad` del lote al día a medida que se le suman chips
  // (el asistente de grabado carga de a uno) — así la grilla muestra el x N real.
  if (loteId) {
    await run('UPDATE lotes SET cantidad = COALESCE(cantidad, 0) + 1 WHERE id = ?', [loteId]);
  }

  res.status(201).json({
    id: result.lastInsertRowid,
    codigoPublico,
    uidNfc,
    loteId,
    url: `${PUBLIC_ROUTER_BASE}/v/${codigoPublico}`,
    writePassword,
    writePack,
  });
});

// Lotes: listar y crear uno vacío. El asistente de grabado de chips crea un
// lote al empezar una tanda y le va sumando cada chip (loteId en
// /stickers/individual), así el taller sabe qué lote está escribiendo.
app.get('/api/admin/lotes', requireAdmin, async (req, res) => {
  const rows = await all(`
    SELECT l.id, l.nombre, l.tipo, l.modo_activacion, l.creado_en, COUNT(s.id) AS chips
    FROM lotes l
    LEFT JOIN stickers s ON s.lote_id = l.id
    GROUP BY l.id, l.nombre, l.tipo, l.modo_activacion, l.creado_en
    ORDER BY l.id DESC
  `);
  res.json(rows.map((r) => ({
    id: r.id, nombre: r.nombre, tipo: r.tipo || null,
    modoActivacion: r.modo_activacion || 'bloqueada',
    creadoEn: r.creado_en, chips: Number(r.chips) || 0,
  })));
});

app.post('/api/admin/lotes', requireAdmin, async (req, res) => {
  const nombre = String(req.body?.nombre || '').trim()
    || `Taller ${new Date().toLocaleString('es-AR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })}`;
  const tipo = String(req.body?.tipo || '').trim() || null;
  // Modo de activación por defecto del lote. El asistente de grabado manda
  // 'bloqueada' explícito; el modo real de cada chip se puede cambiar después.
  const modoActivacion = MODOS_ACTIVACION.includes(String(req.body?.modo_activacion || req.body?.modoActivacion || '').trim())
    ? String(req.body.modo_activacion || req.body.modoActivacion).trim()
    : 'bloqueada';
  const result = await run(
    'INSERT INTO lotes (nombre, tipo, modo_activacion, cantidad) VALUES (?, ?, ?, 0)',
    [nombre, tipo, modoActivacion]
  );
  res.status(201).json({ id: result.lastInsertRowid, nombre, tipo, modoActivacion });
});

// Editar nombre / tipo (etiqueta libre) de un lote existente.
app.patch('/api/admin/lotes/:id', requireAdmin, async (req, res) => {
  const loteId = Number(req.params.id);
  const lote = await get('SELECT id, nombre, tipo FROM lotes WHERE id = ?', [loteId]);
  if (!lote) return res.status(404).json({ error: 'Lote no encontrado.' });
  const nombre = 'nombre' in (req.body || {}) ? String(req.body.nombre || '').trim() : lote.nombre;
  const tipo = 'tipo' in (req.body || {}) ? (String(req.body.tipo || '').trim() || null) : lote.tipo;
  if (!nombre) return res.status(400).json({ error: 'El nombre no puede quedar vacío.' });
  await run('UPDATE lotes SET nombre = ?, tipo = ? WHERE id = ?', [nombre, tipo, loteId]);
  res.json({ id: loteId, nombre, tipo });
});

// Recalcula PWD_AUTH y PACK de un chip ya registrado — son determinísticos a
// partir de uid_nfc + CHIP_MASTER_SECRET, así que se pueden pedir las veces
// que haga falta (ej. para reprogramar un chip ya protegido) sin depender de
// haber copiado la clave que se mostró una sola vez en el alta.
app.get('/api/admin/stickers/:id/clave', requireAdmin, async (req, res) => {
  if (!CHIP_MASTER_SECRET) {
    return res.status(503).json({ error: 'Configurá CHIP_MASTER_SECRET para recalcular claves.' });
  }
  const stickerId = Number(req.params.id);
  const sticker = await get('SELECT uid_nfc FROM stickers WHERE id = ?', [stickerId]);
  if (!sticker) return res.status(404).json({ error: 'Sticker no encontrado.' });
  if (!sticker.uid_nfc) return res.status(400).json({ error: 'Este sticker no tiene UID real (es de un lote simulado).' });

  res.json({
    writePassword: deriveChipPassword(sticker.uid_nfc),
    writePack: deriveChipPack(sticker.uid_nfc),
  });
});

// Confirmación manual de que el AUTH0 ya se escribió a mano en el chip
// físico (ver 01a) — el sistema no tiene lector NFC conectado, así que nunca
// puede verificar el candado por su cuenta, solo registrar que el admin lo
// hizo.
app.patch('/api/admin/stickers/:id/candado', requireAdmin, async (req, res) => {
  const stickerId = Number(req.params.id);
  const sticker = await get('SELECT id, uid_nfc, protegido_en FROM stickers WHERE id = ?', [stickerId]);
  if (!sticker) return res.status(404).json({ error: 'Sticker no encontrado.' });
  if (!sticker.uid_nfc) return res.status(400).json({ error: 'Este sticker no tiene UID real (es de un lote simulado).' });
  if (sticker.protegido_en) return res.status(409).json({ error: 'Ya estaba marcado como protegido.' });

  await run('UPDATE stickers SET protegido_en = NOW() WHERE id = ?', [stickerId]);
  res.json({ ok: true });
});

// --- Activación liberada: activar un producto GRATIS (sin Mercado Pago) ---
// Ver "Activación liberada" en el vault NextTap - Knowledge.

// Helpers que server/modo-activacion.js necesita inyectados. El núcleo de la
// creación de liberaciones (con reescritura maestra) vive en ese módulo y se
// comparte entre este endpoint y los de cambio de modo.
const MODO_DEPS = {
  get, all, run, liberacionVigente, snapshotSticker, transicionarSticker,
  registrarEventoAdmin, vendedorEspecialId, deriveChipPassword, deriveChipPack,
  esLoteEspecial, normalizarDestino,
  CHIP_MASTER_SECRET, PUBLIC_ROUTER_BASE, FRONTEND_URL,
};

// Crea la instancia de activación liberada para un sticker. Opcionalmente
// re-aplica función/modelo/vendedor/lote (reescritura), y con `forzar` pisa un
// sticker que ya está activo o con dueño (reescritura maestra: anula la venta
// anterior, huérfana al comprador, borra el destino).
app.post('/api/admin/activaciones-liberadas', requireAdmin, async (req, res) => {
  // Un solo campo `codigo`: puede ser el código público, un UID de chip, o una
  // URL pegada (…/v/<cod>, …/activacion/<cod>, …?c=<cod>). Legacy: codigoPublico/uidNfc.
  let ident = String(req.body?.codigo || req.body?.codigoPublico || req.body?.uidNfc || '').trim();
  const urlMatch = ident.match(/(?:[?&]c=|\/(?:v|activacion)\/)([^/?#&\s]+)/i);
  if (urlMatch) ident = decodeURIComponent(urlMatch[1]).trim();
  const motivo = String(req.body?.motivo || '').trim() || null;
  const expiraDias = Number(req.body?.expiraDias) || 0;
  const destinoTipo = String(req.body?.destinoTipo || '').trim() || null;
  const destinoValorRaw = String(req.body?.destinoValor || '').trim();
  const funcion = String(req.body?.funcion || '').trim();
  const modelo = String(req.body?.modelo || '').trim();
  const vendedorId = req.body?.vendedorId ? Number(req.body.vendedorId) : null;
  const loteId = req.body?.loteId ? Number(req.body.loteId) : null;
  const forzar = req.body?.forzar === true;
  // gratis = true (default): se activa sin pagar. false: "activación liberada"
  // a secas — se activa pagando por Mercado Pago, sin OTP.
  const gratis = req.body?.gratis !== false;
  // UID físico leído del chip al escanear. Si viene junto con un código y el
  // sticker todavía no tiene uno vinculado, lo guardamos → de ahí en más el
  // escaneo resuelve ese chip solo (clave para los de lote especial).
  const uidFisico = String(req.body?.uidFisico || '').trim().toLowerCase() || null;

  if (!ident) return res.status(400).json({ error: 'Indicá el código público o el UID del chip.' });
  if (funcion && !DESTINO_TIPOS.includes(funcion)) return res.status(400).json({ error: 'Función inválida.' });
  if (modelo && !MODELOS.includes(modelo)) return res.status(400).json({ error: 'Modelo inválido.' });
  if (destinoTipo && !DESTINO_TIPOS.includes(destinoTipo)) return res.status(400).json({ error: 'Tipo de destino inválido.' });

  const identLower = ident.toLowerCase();
  const sticker = await get(
    'SELECT * FROM stickers WHERE codigo_publico = ? OR LOWER(uid_nfc) = ? OR LOWER(uid_fisico) = ?',
    [identLower, identLower, identLower]
  );
  if (!sticker) {
    return res.status(404).json({
      error:
        `No encontré ningún producto con "${ident}". Si escaneaste un llavero de lote especial, ` +
        `escribí su código a mano — el chip queda vinculado y la próxima vez el escaneo lo reconoce.`,
    });
  }

  // Vincular el chip físico a este sticker (una sola vez). No hace falta si el
  // uid_nfc ya ES el UID real (chip normal) o si ya está vinculado.
  let vinculado = false;
  if (uidFisico && uidFisico !== identLower && uidFisico !== String(sticker.uid_nfc).toLowerCase() && !sticker.uid_fisico) {
    const chocado = await get('SELECT codigo_publico FROM stickers WHERE LOWER(uid_fisico) = ? AND id != ?', [uidFisico, sticker.id]);
    if (chocado) {
      return res.status(409).json({ error: `Ese chip ya está vinculado a otro producto (${chocado.codigo_publico}).` });
    }
    await run('UPDATE stickers SET uid_fisico = ? WHERE id = ?', [uidFisico, sticker.id]);
    vinculado = true;
  }

  if (vendedorId) {
    const v = await get('SELECT id FROM vendedores WHERE id = ?', [vendedorId]);
    if (!v) return res.status(404).json({ error: 'Vendedor no encontrado.' });
  }
  if (loteId) {
    const l = await get('SELECT id FROM lotes WHERE id = ?', [loteId]);
    if (!l) return res.status(404).json({ error: 'Lote no encontrado.' });
  }

  // Mover el sticker a otro lote (opcional, propio de este endpoint).
  if (loteId && loteId !== sticker.lote_id) {
    await run('UPDATE stickers SET lote_id = ? WHERE id = ?', [loteId, sticker.id]);
    await run('UPDATE lotes SET cantidad = COALESCE(cantidad, 0) + 1 WHERE id = ?', [loteId]);
    sticker.lote_id = loteId;
  }

  // El núcleo (reescritura maestra + insert de la liberación) vive en
  // server/modo-activacion.js y se comparte con POST /stickers/:id/modo.
  const { status, body } = await crearLiberacion(MODO_DEPS, {
    sticker, gratis, motivo, funcion, modelo, vendedorId,
    destinoTipo, destinoValorRaw, expiraDias, forzar,
  });
  return res.status(status).json({ ...body, vinculado });
});

app.get('/api/admin/activaciones-liberadas', requireAdmin, async (req, res) => {
  const rows = await all(`
    SELECT a.*, s.codigo_publico, s.uid_nfc, sa.estado AS sticker_estado,
      v.nombre AS vendedor_nombre, c.email AS comprador_email
    FROM activaciones_liberadas a
    JOIN stickers s ON s.id = a.sticker_id
    LEFT JOIN stickers_actual sa ON sa.id = a.sticker_id
    LEFT JOIN vendedores v ON v.id = a.vendedor_id
    LEFT JOIN compradores c ON c.id = a.usada_por_comprador_id
    ORDER BY a.id DESC
  `);
  const ahora = Date.now();
  res.json(
    rows.map((r) => ({
      id: r.id,
      stickerId: r.sticker_id,
      codigoPublico: r.codigo_publico,
      stickerEstado: r.sticker_estado,
      motivo: r.motivo,
      gratis: r.gratis,
      destino: r.destino_valor ? { tipo: r.destino_tipo, valor: r.destino_valor } : null,
      vendedorNombre: r.vendedor_nombre,
      compradorEmail: r.comprador_email,
      creadaEn: r.creada_en,
      usadaEn: r.usada_en,
      revocadaEn: r.revocada_en,
      expiraEn: r.expira_en,
      estado: r.revocada_en
        ? 'revocada'
        : r.usada_en
          ? 'usada'
          : r.expira_en && new Date(r.expira_en).getTime() < ahora
            ? 'vencida'
            : 'vigente',
    }))
  );
});

app.delete('/api/admin/activaciones-liberadas/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const row = await get('SELECT * FROM activaciones_liberadas WHERE id = ?', [id]);
  if (!row) return res.status(404).json({ error: 'Activación liberada no encontrada.' });
  if (row.usada_en) return res.status(409).json({ error: 'Esta activación liberada ya se usó — no se puede revocar.' });
  if (row.revocada_en) return res.status(409).json({ error: 'Ya estaba revocada.' });
  await run('UPDATE activaciones_liberadas SET revocada_en = NOW() WHERE id = ?', [id]);
  await registrarEventoAdmin(row.sticker_id, 'revocacion_liberacion', { motivo: row.motivo });
  res.status(204).end();
});

// Modo de activación (bloqueada / liberada / gratis) por sticker y por lote.
// Ver server/modo-activacion.js.
app.use('/api/admin', requireAdmin, crearModoActivacionRouter(MODO_DEPS));
app.use('/api/admin', requireAdmin, crearSorteoAdminRouter());
// Solapa "Post Affiliate Pro" del panel (agencias, ventas por transferencia,
// comisiones y pagos). Ver server/pap-admin.js.
app.use('/api/admin', requireAdmin, crearPapAdminRouter());
app.use('/api/admin', requireAdmin, crearAcuerdosAdminRouter(ACUERDOS_DEPS));
// Contactos de tarjetas/volantes (solapa Contactos). Ver server/contactos.js.
app.use('/api/admin', requireAdmin, crearContactosAdminRouter());
app.use(
  '/api/admin',
  requireAdmin,
  crearOrganizacionesAdminRouter({
    // Llavero asignado a una empresa sin vender: activable gratis por quien lo reciba.
    liberarGratis: async (sticker, motivo) =>
      (await liberacionVigente(sticker.id))
        ? { status: 200, body: { ok: true } }
        : crearLiberacion(MODO_DEPS, { sticker, gratis: true, motivo }),
  })
);

// Cola de entrega y botón de despacho (late binding). Ver server/despacho.js y
// "Cola de entrega y botón de despacho" en el vault. El router aplica
// requireAdmin / requireVendedor por ruta.
const DESPACHO_DEPS = {
  get, all, run, transicionarSticker, registrarEventoAdmin, normalizarDestino,
  aUrlAbsoluta, isoInMinutes, RETIRO_TTL_MIN, requireAdmin, requireVendedor,
};
app.use('/api', crearDespachoRouter(DESPACHO_DEPS));

// Bitácora de acciones manuales del admin sobre un sticker.
app.get('/api/admin/stickers/:id/historial', requireAdmin, async (req, res) => {
  const stickerId = Number(req.params.id);
  const rows = await all(
    'SELECT tipo, antes, despues, motivo, creado_en FROM sticker_eventos_admin WHERE sticker_id = ? ORDER BY id DESC',
    [stickerId]
  );
  res.json(
    rows.map((r) => ({
      tipo: r.tipo,
      antes: r.antes,
      despues: r.despues,
      motivo: r.motivo,
      creadoEn: r.creado_en,
    }))
  );
});

// Asignar (o quitar, mandando vendedorId vacío) el vendedor de un NFC en stock —
// independiente de si ya tiene modelo definido o no.
app.patch('/api/admin/stickers/:id/asignar', requireAdmin, async (req, res) => {
  const stickerId = Number(req.params.id);
  const vendedorId = req.body?.vendedorId ? Number(req.body.vendedorId) : null;

  const sticker = await get('SELECT * FROM stickers_actual WHERE id = ?', [stickerId]);
  if (!sticker) return res.status(404).json({ error: 'Sticker no encontrado.' });
  if (sticker.estado !== 'en_stock') {
    return res.status(400).json({ error: 'Solo se puede reasignar stock que todavía no fue vendido.' });
  }
  if (vendedorId) {
    const vendedor = await get('SELECT id FROM vendedores WHERE id = ?', [vendedorId]);
    if (!vendedor) return res.status(404).json({ error: 'Vendedor no encontrado.' });
  }

  await transicionarSticker(stickerId, { vendedor_id: vendedorId });
  res.json({ ok: true });
});

// Asignar (o quitar) la función (tipo de destino previsto para el impreso) de
// un NFC en stock — mismo patrón que modelo: independiente, opcional, y solo
// editable mientras siga sin vendedor asignado.
app.patch('/api/admin/stickers/:id/funcion', requireAdmin, async (req, res) => {
  const stickerId = Number(req.params.id);
  const funcion = String(req.body?.funcion || '').trim();

  const sticker = await get('SELECT * FROM stickers_actual WHERE id = ?', [stickerId]);
  if (!sticker) return res.status(404).json({ error: 'Sticker no encontrado.' });
  if (sticker.estado !== 'en_stock') {
    return res.status(400).json({ error: 'Solo se puede editar la función de stock que todavía no fue vendido.' });
  }
  if (funcion && !DESTINO_TIPOS.includes(funcion)) return res.status(400).json({ error: 'Función inválida.' });

  await transicionarSticker(stickerId, { funcion: funcion || null });
  res.json({ ok: true });
});

// Asignar (o quitar) el modelo de un NFC en stock — independiente de si ya
// tiene vendedor asignado o no. Así el UID se puede registrar "crudo" apenas
// se lee el chip, y el modelo/vendedor se completan después, en cualquier orden.
app.patch('/api/admin/stickers/:id/modelo', requireAdmin, async (req, res) => {
  const stickerId = Number(req.params.id);
  const modelo = String(req.body?.modelo || '').trim();

  const sticker = await get('SELECT * FROM stickers_actual WHERE id = ?', [stickerId]);
  if (!sticker) return res.status(404).json({ error: 'Sticker no encontrado.' });
  if (sticker.estado !== 'en_stock') {
    return res.status(400).json({ error: 'Solo se puede editar el modelo de stock que todavía no fue vendido.' });
  }
  if (modelo && !MODELOS.includes(modelo)) return res.status(400).json({ error: 'Modelo inválido.' });

  await transicionarSticker(stickerId, { modelo: modelo || null });
  res.json({ ok: true });
});

// Precio por modelo imprimible — mismo precio para cualquier función.
app.get('/api/admin/precios', requireAdmin, async (req, res) => {
  const rows = await all('SELECT modelo, precio FROM precios ORDER BY modelo');
  res.json(rows);
});

app.patch('/api/admin/precios', requireAdmin, async (req, res) => {
  const modelo = String(req.body?.modelo || '').trim();
  const precio = Number(req.body?.precio);

  if (!MODELOS.includes(modelo) && modelo !== 'suelto') return res.status(400).json({ error: 'Modelo inválido.' });
  if (!Number.isFinite(precio) || precio < 0) return res.status(400).json({ error: 'Precio inválido.' });

  await run(
    `INSERT INTO precios (modelo, precio) VALUES (?, ?)
     ON CONFLICT(modelo) DO UPDATE SET precio = excluded.precio`,
    [modelo, precio]
  );
  res.json({ ok: true });
});

app.delete('/api/admin/stickers/:id', requireAdmin, async (req, res) => {
  const stickerId = Number(req.params.id);
  const sticker = await get('SELECT * FROM stickers_actual WHERE id = ?', [stickerId]);
  if (!sticker) return res.status(404).json({ error: 'Sticker no encontrado.' });
  if (sticker.estado !== 'en_stock') {
    return res.status(409).json({ error: 'Solo se puede eliminar stock que todavía no fue vendido.' });
  }
  // sticker_estados tiene ON DELETE CASCADE — se lleva puesto todo el historial de estados.
  await run('DELETE FROM stickers WHERE id = ?', [stickerId]);
  res.status(204).end();
});

app.get('/api/admin/ventas', requireAdmin, async (req, res) => {
  const conditions = [];
  const args = [];
  if (req.query.vendedorId) {
    conditions.push('ve.vendedor_id = ?');
    args.push(Number(req.query.vendedorId));
  }
  if (req.query.desde) {
    conditions.push('ve.fecha >= ?');
    args.push(String(req.query.desde));
  }
  if (req.query.hasta) {
    conditions.push('ve.fecha <= ?');
    args.push(String(req.query.hasta));
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const rows = await all(
    `
    SELECT ve.*, v.nombre AS vendedor_nombre
    FROM ventas ve
    LEFT JOIN vendedores v ON v.id = ve.vendedor_id
    ${where}
    ORDER BY ve.fecha DESC
  `,
    args
  );

  // Una venta puede tener varios stickers — traemos los códigos de todas de
  // una sola consulta y los agrupamos en memoria en vez de hacer N+1.
  const itemRows = rows.length
    ? await all(
        `SELECT vi.venta_id, s.codigo_publico, s.modelo FROM venta_items vi
         JOIN stickers_actual s ON s.id = vi.sticker_id
         WHERE vi.venta_id IN (${rows.map(() => '?').join(',')})`,
        rows.map((r) => r.id)
      )
    : [];
  const itemsPorVenta = new Map();
  for (const it of itemRows) {
    if (!itemsPorVenta.has(it.venta_id)) itemsPorVenta.set(it.venta_id, []);
    itemsPorVenta.get(it.venta_id).push({ stickerCodigo: it.codigo_publico, modelo: it.modelo || 'suelto' });
  }

  res.json(
    rows.map((r) => ({
      id: r.id,
      items: itemsPorVenta.get(r.id) || [],
      vendedorNombre: r.vendedor_nombre,
      monto: r.monto,
      estadoPago: r.estado_pago,
      comisionLiquidada: Boolean(r.comision_liquidada),
      anulada: Boolean(r.anulada_en),
      anuladaMotivo: r.anulada_motivo || null,
      fecha: r.fecha,
    }))
  );
});

// --- Envíos a domicilio (compra online) — ver "Envio a domicilio" en el vault ---

app.get('/api/admin/envios', requireAdmin, async (req, res) => {
  const estado = String(req.query.estado || '').trim();
  const cond = [];
  const args = [];
  if (estado) {
    cond.push('e.estado = ?');
    args.push(estado);
  }
  const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
  const rows = await all(
    `SELECT e.*, ve.estado_pago, ve.payment_id
       FROM venta_envios e
       JOIN ventas ve ON ve.id = e.venta_id
       ${where ? `${where} AND` : 'WHERE'} (e.modo <> 'entrega_propia' OR e.enviopack_id IS NOT NULL)
       ORDER BY e.creado_en DESC`,
    args
  );
  const provNombre = Object.fromEntries(PROVINCIAS_AR.map((p) => [p.id, p.nombre]));
  res.json(
    rows.map((r) => ({
      id: r.id,
      ventaId: r.venta_id,
      estado: r.estado,
      estadoPago: r.estado_pago,
      costo: r.costo,
      servicio: r.servicio,
      destinatario: r.dest_nombre,
      telefono: r.dest_telefono,
      direccion: [
        `${r.calle} ${r.numero}${r.piso ? ` piso ${r.piso}` : ''}${r.depto ? ` ${r.depto}` : ''}`,
        `${r.localidad} (${r.cp})`,
        provNombre[r.provincia] || r.provincia,
      ].join(' · '),
      referencia: r.referencia || null,
      enviopackId: r.enviopack_id || null,
      tracking: r.tracking_numero || null,
      error: r.enviopack_error || null,
      creadoEn: r.creado_en,
      despachadoEn: r.despachado_en,
    }))
  );
});

// Descarga la etiqueta (PDF) de un envío — el backend la trae de Enviopack para
// no exponer el token al panel.
app.get('/api/admin/envios/:id/etiqueta', requireAdmin, async (req, res) => {
  const e = await get('SELECT enviopack_id FROM venta_envios WHERE id = ?', [Number(req.params.id)]);
  if (!e?.enviopack_id) return res.status(409).json({ error: 'El envío todavía no tiene etiqueta.' });
  try {
    const pdf = await etiquetaPdf(e.enviopack_id);
    res.type('application/pdf').send(pdf);
  } catch (err) {
    console.error('[Enviopack] etiqueta:', err.message);
    res.status(502).json({ error: 'No se pudo traer la etiqueta de Enviopack.' });
  }
});

// Reintenta crear el envío en Enviopack (para los que quedaron en 'error_enviopack').
app.post('/api/admin/envios/:id/reintentar', requireAdmin, async (req, res) => {
  const e = await get('SELECT * FROM venta_envios WHERE id = ?', [Number(req.params.id)]);
  if (!e) return res.status(404).json({ error: 'Envío no encontrado.' });
  if (e.enviopack_id) return res.status(409).json({ error: 'Este envío ya está creado en Enviopack.' });
  await crearEnvioParaVenta(e.venta_id);
  const actualizado = await get('SELECT estado, enviopack_id, enviopack_error FROM venta_envios WHERE id = ?', [e.id]);
  res.json({
    estado: actualizado.estado,
    enviopackId: actualizado.enviopack_id || null,
    error: actualizado.enviopack_error || null,
  });
});

// --- Entregas propias (envío gratis en mano) — panel "Entregas propias" ---
// Estados activos (los que el admin tiene que atender). Los entregados y los
// que ya salieron por Enviopack dejan de aparecer acá.
const ESTADOS_ENTREGA_ACTIVOS = ['a_coordinar', 'coordinado', 'en_camino', 'no_estaba', 'pidio_correo', 'vencido'];

app.get('/api/admin/entregas', requireAdmin, async (req, res) => {
  const rows = await all(
    `SELECT e.*, to_char(e.fecha_limite, 'YYYY-MM-DD') AS fecha_limite_s,
            to_char(e.entrega_fecha, 'YYYY-MM-DD') AS entrega_fecha_s, c.email
       FROM venta_envios e
       JOIN ventas ve ON ve.id = e.venta_id
       LEFT JOIN compradores c ON c.id = ve.comprador_id
      WHERE e.modo = 'entrega_propia' AND e.estado = ANY(?) AND e.enviopack_id IS NULL
      ORDER BY (e.entrega_fecha IS NULL), e.entrega_fecha, e.fecha_limite, e.id`,
    [ESTADOS_ENTREGA_ACTIVOS]
  );
  res.json({
    hoy: hoyAR(),
    franjas: FRANJAS,
    entregas: rows.map((r) => ({
      id: r.id,
      ventaId: r.venta_id,
      estado: r.estado,
      destinatario: r.dest_nombre,
      telefono: r.dest_telefono,
      email: r.email || null,
      direccion: `${r.calle} ${r.numero}${r.piso ? ` piso ${r.piso}` : ''}${r.depto ? ` ${r.depto}` : ''} · ${r.localidad} (${r.cp})`,
      referencia: r.referencia || null,
      zona: r.zona,
      fechaLimite: r.fecha_limite_s,
      entregaFecha: r.entrega_fecha_s,
      entregaFranja: r.entrega_franja,
      salidaEn: r.salida_en,
      noEstabaEn: r.no_estaba_en,
    })),
  });
});

// Trae la entrega propia por id y valida que esté en uno de los estados dados.
// Si no corresponde, ya respondió el error y devuelve null.
async function entregaAdmin(req, res, estadosPermitidos) {
  const e = await get(`SELECT * FROM venta_envios WHERE id = ? AND modo = 'entrega_propia'`, [Number(req.params.id)]);
  if (!e) {
    res.status(404).json({ error: 'Entrega no encontrada.' });
    return null;
  }
  if (!estadosPermitidos.includes(e.estado)) {
    res.status(409).json({ error: `No se puede hacer eso con una entrega en estado "${e.estado}".` });
    return null;
  }
  return e;
}

// Avisa la salida: pasa a en_camino y manda el mail "hoy pasamos".
async function avisarSalidaEntrega(e) {
  await run(`UPDATE venta_envios SET estado = 'en_camino', salida_en = NOW() WHERE id = ?`, [e.id]);
  return enviarMailEntrega(e, e.token, (d) =>
    mailEntregaSalida({ ...d, franja: e.entrega_franja, diasDeposito: DIAS_DEPOSITO })
  );
}

// "Avisar salida de hoy": a todos los coordinados para hoy.
app.post('/api/admin/entregas/salida-hoy', requireAdmin, async (req, res) => {
  const filas = await all(
    `SELECT * FROM venta_envios WHERE modo = 'entrega_propia' AND estado = 'coordinado' AND entrega_fecha = ?`,
    [hoyAR()]
  );
  const resultado = { avisados: 0, sinMail: 0, fallos: 0 };
  for (const e of filas) {
    const r = await avisarSalidaEntrega(e);
    if (r === 'enviado') resultado.avisados += 1;
    else if (r === 'sin_mail') resultado.sinMail += 1;
    else resultado.fallos += 1;
  }
  res.json({ total: filas.length, ...resultado });
});

app.post('/api/admin/entregas/:id/salida', requireAdmin, async (req, res) => {
  const e = await entregaAdmin(req, res, ['coordinado']);
  if (!e) return;
  res.json({ mail: await avisarSalidaEntrega(e) });
});

app.post('/api/admin/entregas/:id/entregado', requireAdmin, async (req, res) => {
  const e = await entregaAdmin(req, res, ['a_coordinar', 'coordinado', 'en_camino']);
  if (!e) return;
  await run(`UPDATE venta_envios SET estado = 'entregado', entregado_en = NOW() WHERE id = ?`, [e.id]);
  res.json({ ok: true });
});

// Un solo intento: no había nadie. El llavero queda en depósito y el comprador
// recibe el mail con el link para pedir el envío por correo.
app.post('/api/admin/entregas/:id/no-estaba', requireAdmin, async (req, res) => {
  const e = await entregaAdmin(req, res, ['coordinado', 'en_camino']);
  if (!e) return;
  await run(`UPDATE venta_envios SET estado = 'no_estaba', no_estaba_en = NOW() WHERE id = ?`, [e.id]);
  const mail = await enviarMailEntrega(e, e.token, (d) => mailEntregaNoEstaba({ ...d, diasDeposito: DIAS_DEPOSITO }));
  res.json({ mail });
});

// Cierra una entrega vencida una vez que la resolviste por fuera (devolución, etc.).
app.post('/api/admin/entregas/:id/cerrar', requireAdmin, async (req, res) => {
  const e = await entregaAdmin(req, res, ['vencido']);
  if (!e) return;
  await run(`UPDATE venta_envios SET estado = 'cerrado' WHERE id = ?`, [e.id]);
  res.json({ ok: true });
});

// Reenvía el mail con el link de coordinación (por si no le llegó).
app.post('/api/admin/entregas/:id/reenviar-mail', requireAdmin, async (req, res) => {
  const e = await entregaAdmin(req, res, ['a_coordinar', 'coordinado']);
  if (!e) return;
  const limite = (await get(`SELECT to_char(fecha_limite, 'YYYY-MM-DD') AS f FROM venta_envios WHERE id = ?`, [e.id]))?.f;
  res.json({ mail: await mandarMailCoordinarEntrega(e, e.token, limite) });
});

// Reenvío por Enviopack para los que no estaban (o pidieron correo). Sin
// `confirmar` sólo cotiza (lo que hay que cobrarle al comprador); con
// `confirmar: true` crea el envío en Enviopack con el mismo circuito de siempre
// (después aparece en "Envíos a domicilio" con su etiqueta).
app.post('/api/admin/entregas/:id/reenvio', requireAdmin, async (req, res) => {
  const e = await entregaAdmin(req, res, ['no_estaba', 'pidio_correo', 'vencido']);
  if (!e) return;
  if (!enviopackDisponible) return res.status(503).json({ error: 'Enviopack no está configurado.' });
  let q;
  try {
    q = await cotizarDomicilio({ provincia: e.provincia, cp: e.cp });
  } catch (err) {
    console.error('[Enviopack] cotizar reenvío:', err.message);
    return res.status(502).json({ error: `No se pudo cotizar en Enviopack: ${err.message}` });
  }
  if (req.body?.confirmar !== true) return res.json({ costo: q.costo, servicio: q.servicio });
  try {
    const venta = await get(
      `SELECT v.monto, c.email FROM ventas v LEFT JOIN compradores c ON c.id = v.comprador_id WHERE v.id = ?`,
      [e.venta_id]
    );
    const { enviopackId, tracking, confirmado } = await crearEnvio(
      { ...e, servicio: q.servicio },
      e.venta_id,
      venta?.monto,
      venta?.email
    );
    const estado = confirmado ? 'por_despachar' : 'por_confirmar_enviopack';
    await run(
      `UPDATE venta_envios SET enviopack_id = ?, tracking_numero = ?, estado = ?, servicio = ?, reenvio_costo = ?, enviopack_error = NULL WHERE id = ?`,
      [enviopackId, tracking, estado, q.servicio, q.costo, e.id]
    );
    res.json({ estado, costo: q.costo, tracking });
  } catch (err) {
    console.error(`[Enviopack] no se pudo crear el reenvío de la venta ${e.venta_id}:`, err.message);
    res.status(502).json({ error: `Enviopack: ${err.message}` });
  }
});

// Marca un envío como despachado (ya lo llevaste al correo).
app.post('/api/admin/envios/:id/despachado', requireAdmin, async (req, res) => {
  const e = await get('SELECT estado FROM venta_envios WHERE id = ?', [Number(req.params.id)]);
  if (!e) return res.status(404).json({ error: 'Envío no encontrado.' });
  if (e.estado === 'pendiente_pago') return res.status(409).json({ error: 'El pago de este envío todavía no se confirmó.' });
  await run(`UPDATE venta_envios SET estado = 'despachado', despachado_en = NOW() WHERE id = ?`, [Number(req.params.id)]);
  res.json({ ok: true });
});

app.get('/api/admin/comisiones', requireAdmin, async (req, res) => {
  const rows = await all(`
    SELECT v.id, v.nombre, v.comision_pct, v.alias_mp,
      COALESCE(SUM(CASE WHEN ve.estado_pago = 'confirmado' THEN ve.monto ELSE 0 END), 0) AS ventas_totales,
      COALESCE(SUM(CASE WHEN ve.estado_pago = 'confirmado' AND ve.comision_liquidada = 0 THEN ve.monto ELSE 0 END), 0) AS base_pendiente,
      COALESCE(SUM(CASE WHEN ve.estado_pago = 'confirmado' AND ve.comision_liquidada = 1 THEN ve.monto ELSE 0 END), 0) AS base_liquidada,
      COUNT(CASE WHEN ve.estado_pago = 'confirmado' AND ve.comision_liquidada = 0 THEN 1 END) AS ventas_pendientes
    FROM vendedores v
    LEFT JOIN ventas ve ON ve.vendedor_id = v.id
    GROUP BY v.id
    ORDER BY v.id
  `);

  const modelo = await estadoModelo();

  const vendedores = await Promise.all(
    rows.map(async (r) => {
      const base = {
        vendedorId: r.id,
        nombre: r.nombre,
        comisionPct: r.comision_pct,
        aliasMp: r.alias_mp,
        ventasTotales: r.ventas_totales,
        ventasPendientes: Number(r.ventas_pendientes),
        // Cálculo % (vigente mientras el modelo variable esté inactivo).
        comisionPendiente: Math.round((r.base_pendiente * r.comision_pct) / 100),
        comisionLiquidada: Math.round((r.base_liquidada * r.comision_pct) / 100),
      };
      if (!modelo.activo) return base;
      const c = await calcularComisionVendedor(r.id);
      return {
        ...base,
        // Con el modelo activo, la comisión pendiente sale del motor por día.
        comisionPendiente: c.pendiente,
        comisionLiquidada: c.liquidado,
        tramoActual: c.tramoActual,
        deuda: c.deuda,
        unidadesHoy: c.unidadesHoy,
        totalPeriodo: c.total,
      };
    })
  );

  res.json({
    modeloActivo: modelo.activo,
    activadoEn: modelo.activadoEn,
    vendedores,
  });
});

// --- Comisión variable: switch global + config por vendedor ---

app.get('/api/admin/comision-modelo', requireAdmin, async (req, res) => {
  const m = await estadoModelo();
  res.json({ activo: m.activo, activadoEn: m.activadoEn });
});

app.post('/api/admin/comision-modelo/activar', requireAdmin, async (req, res) => {
  // Idempotente: no repisa activado_en si ya venía activo (así reactivar no
  // borra el historial de días ya contados).
  await run(
    `UPDATE comision_modelo
        SET activo = 1,
            activado_en = COALESCE(CASE WHEN activo = 1 THEN activado_en END, CURRENT_DATE)
      WHERE id = 1`
  );
  res.json(await estadoModelo());
});

app.post('/api/admin/comision-modelo/desactivar', requireAdmin, async (req, res) => {
  // Deja activado_en para poder reactivar sin perder el punto de partida.
  await run('UPDATE comision_modelo SET activo = 0 WHERE id = 1');
  res.json(await estadoModelo());
});

// Desglose por día del motor para un vendedor (drill-down del panel de Admin).
app.get('/api/admin/vendedores/:id/comision', requireAdmin, async (req, res) => {
  const vendedorId = Number(req.params.id);
  const vendedor = await get('SELECT id, nombre FROM vendedores WHERE id = ?', [vendedorId]);
  if (!vendedor) return res.status(404).json({ error: 'Vendedor no encontrado.' });
  const c = await calcularComisionVendedor(vendedorId, { hasta: req.query.hasta });
  const ausencias = await all(
    'SELECT fecha::text AS fecha, nota FROM vendedor_ausencias WHERE vendedor_id = ? ORDER BY fecha',
    [vendedorId]
  );
  res.json({ vendedor: { id: vendedor.id, nombre: vendedor.nombre }, ...c, ausencias });
});

app.get('/api/admin/vendedores/:id/comision-config', requireAdmin, async (req, res) => {
  const vendedorId = Number(req.params.id);
  const v = await get(
    `SELECT id, nombre, comision_bono_finde, comision_deuda_1d, comision_deuda_2d, comision_deuda_3d
       FROM vendedores WHERE id = ?`,
    [vendedorId]
  );
  if (!v) return res.status(404).json({ error: 'Vendedor no encontrado.' });
  await asegurarTramosComision(vendedorId);
  res.json({
    vendedorId: v.id,
    nombre: v.nombre,
    bonoFinde: v.comision_bono_finde,
    deuda1d: v.comision_deuda_1d,
    deuda2d: v.comision_deuda_2d,
    deuda3d: v.comision_deuda_3d,
    tramos: await tramosDeVendedor(vendedorId),
  });
});

app.put('/api/admin/vendedores/:id/comision-config', requireAdmin, async (req, res) => {
  const vendedorId = Number(req.params.id);
  const vendedor = await get('SELECT id FROM vendedores WHERE id = ?', [vendedorId]);
  if (!vendedor) return res.status(404).json({ error: 'Vendedor no encontrado.' });

  const tramos = Array.isArray(req.body?.tramos) ? req.body.tramos : null;
  if (!tramos || tramos.length !== TRAMOS_COMISION_DEFAULT.length) {
    return res.status(400).json({ error: `Se esperan ${TRAMOS_COMISION_DEFAULT.length} tramos.` });
  }
  const limpios = tramos.map((t, i) => ({
    orden: i + 1,
    etiqueta: String(t.etiqueta || TRAMOS_COMISION_DEFAULT[i].etiqueta).slice(0, 12),
    desde_u: Math.round(Number(t.desde_u)),
    hasta_u: Math.round(Number(t.hasta_u)),
    pct: Number(t.pct),
  }));
  for (const t of limpios) {
    if (![t.desde_u, t.hasta_u, t.pct].every(Number.isFinite) || t.hasta_u <= t.desde_u || t.pct < 0) {
      return res.status(400).json({ error: 'Tramos inválidos: revisá desde/hasta/porcentaje.' });
    }
  }

  const bonoFinde = Math.max(0, Number(req.body?.bonoFinde ?? 0.1));
  const d1 = Math.max(0, Math.round(Number(req.body?.deuda1d ?? 5)));
  const d2 = Math.max(0, Math.round(Number(req.body?.deuda2d ?? 10)));
  const d3 = Math.max(0, Math.round(Number(req.body?.deuda3d ?? 15)));

  await run('DELETE FROM vendedor_comision_tramos WHERE vendedor_id = ?', [vendedorId]);
  for (const t of limpios) {
    await run(
      `INSERT INTO vendedor_comision_tramos (vendedor_id, orden, etiqueta, desde_u, hasta_u, pct)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [vendedorId, t.orden, t.etiqueta, t.desde_u, t.hasta_u, t.pct]
    );
  }
  await run(
    `UPDATE vendedores SET comision_bono_finde = ?, comision_deuda_1d = ?, comision_deuda_2d = ?, comision_deuda_3d = ? WHERE id = ?`,
    [bonoFinde, d1, d2, d3, vendedorId]
  );
  res.json({ ok: true });
});

app.post('/api/admin/vendedores/:id/ausencias', requireAdmin, async (req, res) => {
  const vendedorId = Number(req.params.id);
  const vendedor = await get('SELECT id FROM vendedores WHERE id = ?', [vendedorId]);
  if (!vendedor) return res.status(404).json({ error: 'Vendedor no encontrado.' });
  const fecha = String(req.body?.fecha || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return res.status(400).json({ error: 'Fecha inválida (YYYY-MM-DD).' });
  const nota = String(req.body?.nota || '').trim().slice(0, 200) || null;
  await run(
    `INSERT INTO vendedor_ausencias (vendedor_id, fecha, nota) VALUES (?, ?, ?)
     ON CONFLICT (vendedor_id, fecha) DO UPDATE SET nota = EXCLUDED.nota`,
    [vendedorId, fecha, nota]
  );
  res.json({ ok: true });
});

app.delete('/api/admin/vendedores/:id/ausencias/:fecha', requireAdmin, async (req, res) => {
  const vendedorId = Number(req.params.id);
  const fecha = String(req.params.fecha || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return res.status(400).json({ error: 'Fecha inválida.' });
  await run('DELETE FROM vendedor_ausencias WHERE vendedor_id = ? AND fecha = ?', [vendedorId, fecha]);
  res.json({ ok: true });
});

// Registrar una liquidación del modelo variable (paga todo lo pendiente hasta hoy).
app.post('/api/admin/vendedores/:id/comision/liquidar', requireAdmin, async (req, res) => {
  const vendedorId = Number(req.params.id);
  const vendedor = await get('SELECT id FROM vendedores WHERE id = ?', [vendedorId]);
  if (!vendedor) return res.status(404).json({ error: 'Vendedor no encontrado.' });
  const ref = String(req.body?.ref || '').trim();
  if (!ref) return res.status(400).json({ error: 'Falta el número de operación de la transferencia.' });
  const c = await calcularComisionVendedor(vendedorId);
  if (!c.modeloActivo) return res.status(400).json({ error: 'El modelo variable no está activo.' });
  if (c.pendiente <= 0) return res.status(400).json({ error: 'Este vendedor no tiene comisión pendiente.' });
  await run(
    'INSERT INTO vendedor_comision_liquidaciones (vendedor_id, hasta_fecha, monto, ref) VALUES (?, ?, ?, ?)',
    [vendedorId, c.hasta, c.pendiente, ref]
  );
  res.json({ ok: true, monto: c.pendiente });
});

// Liquidar de una toda la comisión pendiente de un vendedor: marca todas sus
// ventas confirmadas sin liquidar y les graba el número de operación de la
// transferencia + la fecha. El pago real se hace por fuera (transferencia
// manual en Mercado Pago); acá solo se registra.
app.post('/api/admin/comisiones/:vendedorId/liquidar', requireAdmin, async (req, res) => {
  const vendedorId = Number(req.params.vendedorId);
  const ref = String(req.body?.ref || '').trim();
  const vendedor = await get('SELECT id FROM vendedores WHERE id = ?', [vendedorId]);
  if (!vendedor) return res.status(404).json({ error: 'Vendedor no encontrado.' });
  if (!ref) return res.status(400).json({ error: 'Falta el número de operación de la transferencia.' });

  const { rowsAffected } = await run(
    `UPDATE ventas SET comision_liquidada = 1, liquidacion_ref = ?, liquidada_en = NOW()
     WHERE vendedor_id = ? AND estado_pago = 'confirmado' AND comision_liquidada = 0`,
    [ref, vendedorId]
  );
  if (!rowsAffected) return res.status(400).json({ error: 'Este vendedor no tiene comisión pendiente.' });
  res.json({ ok: true, ventasLiquidadas: rowsAffected });
});

app.patch('/api/admin/ventas/:id/liquidar', requireAdmin, async (req, res) => {
  const ventaId = Number(req.params.id);
  const venta = await get('SELECT id FROM ventas WHERE id = ?', [ventaId]);
  if (!venta) return res.status(404).json({ error: 'Venta no encontrada.' });
  await run('UPDATE ventas SET comision_liquidada = 1 WHERE id = ?', [ventaId]);
  res.json({ ok: true });
});

// Cancelar una venta que quedó en 'pendiente' (pago abandonado o webhook que
// nunca llegó): borra la venta y libera sus stickers de vuelta a 'en_stock'
// (misma lógica que la rama 'rejected' del webhook). Solo pendientes.
app.delete('/api/admin/ventas/:id', requireAdmin, async (req, res) => {
  const ventaId = Number(req.params.id);
  const venta = await get('SELECT * FROM ventas WHERE id = ?', [ventaId]);
  if (!venta) return res.status(404).json({ error: 'Venta no encontrada.' });
  if (venta.estado_pago === 'confirmado') {
    return res.status(400).json({ error: 'No se puede cancelar una venta ya pagada.' });
  }
  const items = await all('SELECT * FROM venta_items WHERE venta_id = ?', [ventaId]);
  for (const item of items) {
    const actual = await get('SELECT estado FROM stickers_actual WHERE id = ?', [item.sticker_id]);
    if (actual && actual.estado !== 'activo') {
      await transicionarSticker(item.sticker_id, { comprador_id: null, estado: 'en_stock' });
    }
  }
  await run('DELETE FROM venta_items WHERE venta_id = ?', [ventaId]);
  await run('DELETE FROM ventas WHERE id = ?', [ventaId]);
  res.json({ ok: true, stickersLiberados: items.length });
});

// --- Router público: acá redirige el chip al ser tapeado (RF-14). ---
// Siempre va al destino configurado, nunca abre el panel de edición.

app.set('trust proxy', true);

const ROUTER_RATE_LIMIT = 60; // por IP, por minuto — RS-05, evita scraping masivo del inventario
const ROUTER_RATE_WINDOW_MS = 60_000;
const routerHits = new Map(); // ip -> { count, resetAt }

function routerThrottle(req, res, next) {
  const ip = req.ip || 'unknown';
  const now = Date.now();
  const entry = routerHits.get(ip);
  if (!entry || entry.resetAt < now) {
    routerHits.set(ip, { count: 1, resetAt: now + ROUTER_RATE_WINDOW_MS });
    return next();
  }
  entry.count++;
  if (entry.count > ROUTER_RATE_LIMIT) {
    return res.status(429).send('Demasiados intentos. Probá de nuevo en un rato.');
  }
  next();
}

// Pantalla de marca que se muestra un instante al tapear un sticker activado,
// antes de mandar al destino. Es la única superficie publicitaria de NextTap que
// ve quien tapea el sticker de otra persona (casi siempre un cliente potencial),
// así que vale ese ~1 s. HTML autónomo servido desde el backend: un request, sin
// bundle ni llamadas extra. Dura siempre 800 ms (1200 ms con organización),
// también para quien repite el mismo sticker. Sin JS, redirige ya.
// Link "Comprá el tuyo" de las pantallas del tap, con UTM para medir cuánta gente
// llega a la web desde un llavero ajeno. utm_content = función del llavero
// tocado (whatsapp, instagram…), para ver cuál convierte mejor.
function linkMarca(tipo) {
  const q = new URLSearchParams({ utm_source: 'llavero', utm_medium: 'tap' });
  if (tipo) q.set('utm_content', String(tipo).toLowerCase());
  return `https://next-tap.tech/?${q.toString().replace(/&/g, '&amp;')}`;
}

// Productos de una organización (cuenta de empresa, ver server/organizaciones.js):
// la pantalla del tap muestra NextTap con la imagen que cargó
// la organización arriba. `org` = { nombre, imagen } (imagen = URL relativa
// a la propia pantalla, `?logo=<ver>`: mismo origen, sin conexión nueva) o null.
// Devuelve las piezas que cada pantalla intercala: CSS, HTML y JS. La imagen ya
// viene cuadrada del editor de Mi panel; acá se muestra en un cuadro con
// object-fit: cover por las dudas. El JS `listo(cb)` espera a que la imagen
// esté decodificada (tope ORG_ESPERA_MAX ms) para que el tiempo en pantalla
// corra con la imagen ya visible.
const ORG_ESPERA_MAX = 1200;
function orgBloque(org, ahora = new Date()) {
  // Sin organización: pantalla de NextTap, con la efeméride del día si hay una
  // (va en el slot de la imagen, arriba de la marca).
  if (!org) {
    const ef = efemerideBloque(org, ahora);
    return { titulo: 'NextTap', css: ef.css, marca: '', imagen: ef.html, js: 'function listo(cb){cb()}' };
  }
  const esc = (v) =>
    String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  // Fondo = color mayoritario del logo (lo calcula el editor de Mi panel), con
  // texto claro u oscuro según contraste. Sin color, el negro de siempre.
  const p = paletaPantalla(org.color, org.borde);
  return {
    titulo: `${esc(org.nombre)} · NextTap`,
    color: p.fondo,
    css: `
  body.org{gap:22px;padding:24px;background:${p.fondo};color:${p.texto}}
  body.org .bar{background:${p.pista}}
  body.org .bar i{background:${p.acento}}
  body.org .mark .tap{background:${p.acento};color:${p.acentoTexto}}
  body.org .cta{color:${p.texto2};font-size:clamp(1rem,4.4vw,1.15rem);bottom:calc(env(safe-area-inset-bottom) + 72px)}
  body.org .cta b{color:${p.texto}}
  body.org .mark{font-size:clamp(2.3rem,12.5vw,3.7rem)}
  .firma{display:flex;flex-direction:column;align-items:center;gap:6px;text-align:center}
  .org-img{width:min(72vw,320px,40svh);aspect-ratio:1;border-radius:clamp(16px,6vw,26px);overflow:hidden;
    background:${p.pista};box-shadow:${p.sombra};opacity:0;transform:scale(.96);
    transition:opacity .25s ease,transform .3s cubic-bezier(.2,.7,.2,1)}
  .org-img.ok{opacity:1;transform:none}
  .org-img img{display:block;width:100%;height:100%;object-fit:cover}`,
    // En pantalla va solo la imagen + NextTap; el nombre queda en el título y el alt.
    marca: '',
    imagen: org.imagen ? `<div class="org-img" id="org-img"><img src="${esc(org.imagen)}" alt="${esc(org.nombre)}" fetchpriority="high"></div>` : '',
    js: `function listo(cb){
      var box=document.getElementById('org-img'), img=box&&box.querySelector('img'), hecho=false;
      if(!img) return cb();
      var fin=function(ok){ if(hecho) return; hecho=true; if(ok===false) box.style.display='none'; else box.className+=' ok'; cb(); };
      if(img.complete&&img.naturalWidth) return fin();
      img.onload=function(){ (img.decode?img.decode():Promise.resolve()).then(fin,fin) };
      img.onerror=function(){ fin(false) };
      setTimeout(fin,${ORG_ESPERA_MAX});
    }`,
  };
}

function pantallaRedireccion(destino, tipo, org = null, ahora = new Date()) {
  const jsUrl = JSON.stringify(String(destino))
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  const htmlUrl = String(destino)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const o = orgBloque(org, ahora);
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${o.titulo}</title>
${o.color ? `<meta name="theme-color" content="${o.color}">
` : ''}<noscript><meta http-equiv="refresh" content="0;url=${htmlUrl}"></noscript>
<style>
  :root{--ink:#14171A;--paper:#EDEFE9;--violet:#7B5CFF;--dur:800ms}
  *{margin:0;padding:0;box-sizing:border-box}
  html,body{height:100%}
  body{background:var(--ink);color:var(--paper);
    font-family:'Space Grotesk',ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;
    display:flex;flex-direction:column;align-items:center;justify-content:center;gap:30px;
    min-height:100svh;overflow:hidden;-webkit-font-smoothing:antialiased}
  .mark{display:flex;align-items:baseline;gap:.1em;font-weight:700;
    font-size:clamp(2.9rem,17vw,5.5rem);letter-spacing:-.03em;
    opacity:0;transform:translateY(8px) scale(.97);
    animation:rise .22s cubic-bezier(.2,.7,.2,1) forwards}
  .mark .tap{background:var(--violet);color:var(--ink);padding:.06em .26em .12em;
    border-radius:.16em;clip-path:inset(0 100% 0 0);
    animation:wipe .28s .05s cubic-bezier(.4,0,.1,1) forwards}
  .bar{width:min(150px,40vw);height:2px;border-radius:2px;background:rgba(237,239,233,.16);
    overflow:hidden}
  .bar i{display:block;height:100%;background:var(--violet);
    transform:translateX(-100%);animation:fill var(--dur) linear forwards paused}
  .run .bar i{animation-play-state:running}
  .cta{position:fixed;left:50%;transform:translateX(-50%);white-space:nowrap;
    bottom:calc(env(safe-area-inset-bottom) + 14px);padding:10px 16px;
    font-size:.9rem;color:rgba(237,239,233,.72);text-decoration:none;
    opacity:0;animation:show .2s .08s forwards}
  .cta b{color:var(--violet);font-weight:600;text-decoration:underline;text-underline-offset:3px}
  @keyframes show{to{opacity:1}}
  @keyframes rise{to{opacity:1;transform:none}}
  @keyframes wipe{to{clip-path:inset(0 0 0 0)}}
  @keyframes fill{to{transform:translateX(0)}}
  @media (prefers-reduced-motion:reduce){*{animation-duration:.01ms!important}}${o.css}
</style>
</head>
<body${org ? ' class="org"' : ''}>
  ${o.imagen}
  <div class="firma">
    <div class="mark">Next<span class="tap">Tap</span></div>
    ${o.marca}
  </div>
  <div class="bar"><i></i></div>
  <a class="cta" href="${linkMarca(tipo)}">Comprá el tuyo en <b>next-tap.tech</b></a>
  <script>
  (function(){
    ${o.js}
    // Tiempo en pantalla, contado desde que la pantalla ya se pintó (no desde
    // que llegó el HTML). Siempre el mismo, sin importar cuántas veces se toque.
    // Con organización, más largo: la pantalla es su marca y la imagen se tiene que ver.
    var to=${jsUrl}, dur=${org ? 1200 : 800};
    document.documentElement.style.setProperty('--dur',dur+'ms');
    var go=function(){location.replace(to)};
    var t=null;
    // Doble rAF = recién después del primer frame pintado arranca la cuenta, así
    // una carga lenta o un navegador que tarda en pintar no se come el tiempo.
    // Con imagen de organización, además espera a que la imagen esté lista.
    listo(function(){ requestAnimationFrame(function(){requestAnimationFrame(function(){
      document.documentElement.className='run';
      if(t!==false) t=setTimeout(go,dur);
    })}) });
    // Un toque en cualquier lado acelera la redirección, salvo en el link a la
    // marca: ahí solo frena el timer y deja que el link lleve a next-tap.tech.
    addEventListener('pointerdown',function(e){
      clearTimeout(t); t=false;
      if(!(e.target.closest&&e.target.closest('.cta'))) go();
    });
  })();
  </script>
</body>
</html>`;
}

// Lanzador de app (hoy solo WhatsApp). Se ve igual que pantallaRedireccion (marca
// + barrita), pero por debajo: en Android navega a un intent:// que abre la app
// directo (paquete com.whatsapp), sin pasar por la web de WhatsApp — cuyo botón
// "Abrir aplicación" tiene un timer que, si la app arranca en frío y tarda, cae a
// la página de descarga. En iOS / desktop va a la URL web. El intent se dispara
// apenas carga (así el arranque en frío corre en paralelo con la animación); si a
// los ~2.5 s seguimos visibles (Android bloqueó el salto), aparece un botón.
function pantallaApp({ web, intent }, tipo, org = null, ahora = new Date()) {
  const webJs = JSON.stringify(String(web)).replace(/</g, '\\u003c');
  const intentJs = JSON.stringify(String(intent)).replace(/</g, '\\u003c');
  const webHtml = String(web).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const o = orgBloque(org, ahora);
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${o.titulo}</title>
${o.color ? `<meta name="theme-color" content="${o.color}">
` : ''}<noscript><meta http-equiv="refresh" content="0;url=${webHtml}"></noscript>
<style>
  :root{--ink:#14171A;--paper:#EDEFE9;--violet:#7B5CFF;--dur:1200ms}
  *{margin:0;padding:0;box-sizing:border-box}
  html,body{height:100%}
  body{background:var(--ink);color:var(--paper);
    font-family:'Space Grotesk',ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;
    display:flex;flex-direction:column;align-items:center;justify-content:center;gap:30px;
    min-height:100svh;overflow:hidden;-webkit-font-smoothing:antialiased}
  .mark{display:flex;align-items:baseline;gap:.1em;font-weight:700;
    font-size:clamp(2.9rem,17vw,5.5rem);letter-spacing:-.03em;
    opacity:0;transform:translateY(10px) scale(.95);
    animation:rise .45s cubic-bezier(.2,.7,.2,1) forwards}
  .mark .tap{background:var(--violet);color:var(--ink);padding:.06em .26em .12em;
    border-radius:.16em;clip-path:inset(0 100% 0 0);
    animation:wipe .5s .14s cubic-bezier(.4,0,.1,1) forwards}
  .bar{width:min(150px,40vw);height:2px;border-radius:2px;background:rgba(237,239,233,.16);
    overflow:hidden;opacity:0;animation:rise .3s .25s forwards}
  .bar i{display:block;height:100%;background:var(--violet);
    transform:translateX(-100%);animation:fill var(--dur) .2s linear forwards}
  .cta{position:fixed;left:50%;transform:translateX(-50%);white-space:nowrap;
    bottom:calc(env(safe-area-inset-bottom) + 14px);padding:10px 16px;
    font-size:.9rem;color:rgba(237,239,233,.72);text-decoration:none;
    opacity:0;animation:show .4s .5s forwards}
  .cta b{color:var(--violet);font-weight:600;text-decoration:underline;text-underline-offset:3px}
  @keyframes show{to{opacity:1}}
  .btn{display:none;background:var(--paper);color:var(--ink);text-decoration:none;
    font-weight:600;padding:13px 28px;border-radius:999px;font-size:1rem}
  body.stuck .bar,body.stuck .cta{display:none}
  body.stuck .btn{display:inline-block}
  @keyframes rise{to{opacity:1;transform:none}}
  @keyframes wipe{to{clip-path:inset(0 0 0 0)}}
  @keyframes fill{to{transform:translateX(0)}}
  @media (prefers-reduced-motion:reduce){*{animation-duration:.01ms!important}}${o.css}
</style>
</head>
<body${org ? ' class="org"' : ''}>
  ${o.imagen}
  <div class="firma">
    <div class="mark">Next<span class="tap">Tap</span></div>
    ${o.marca}
  </div>
  <div class="bar"><i></i></div>
  <a class="btn" id="go" href="${webHtml}">Abrir WhatsApp</a>
  <a class="cta" href="${linkMarca(tipo)}">Comprá el tuyo en <b>next-tap.tech</b></a>
  <script>
  (function(){
    var web=${webJs}, intent=${intentJs};
    var target=/Android/i.test(navigator.userAgent)?intent:web;
    document.getElementById('go').setAttribute('href', target);
    var go=function(){ try{ location.href=target; }catch(e){} };
    ${o.js}
    // Sin organización el salto sale enseguida (el arranque en frío de la app
    // corre en paralelo con la animación). Con organización, primero se ve su
    // imagen un momento: la app tapa la pantalla apenas abre.
    var espera=${org ? 900 : 120};
    listo(function(){
      setTimeout(go,espera);
      setTimeout(function(){
        if(document.visibilityState==='visible') document.body.classList.add('stuck');
      },espera+2480);
    });
    addEventListener('pointerdown',function(e){
      if(!(e.target.closest&&e.target.closest('.cta'))) go();
    });
  })();
  </script>
</body>
</html>`;
}

// Pantalla para un chip que todavía no lleva a ningún lado: recién programado
// en el taller, o en stock de un vendedor sin vender. Estos son de venta
// presencial: NO se autoactivan (a diferencia del lote especial). Quien lo
// tapea solo ve que es real pero está sin activar — sin botones de acción,
// solo un link de texto a la marca. HTML autónomo, mismo criterio que
// pantallaRedireccion (un request, sin bundle).
// Llavero que la empresa desactivó (ver server/organizaciones.js).
function pantallaDesactivado(orgNombre, { titulo = 'Este llavero está desactivado.', texto } = {}) {
  const esc = (v) =>
    String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const quien = orgNombre ? esc(orgNombre) : 'la empresa';
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>NextTap — llavero desactivado</title>
<style>
  :root{--ink:#14171A;--paper:#EDEFE9;--violet:#7B5CFF}
  *{margin:0;padding:0;box-sizing:border-box}
  body{background:var(--ink);color:var(--paper);
    font-family:'Space Grotesk',ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;
    display:flex;flex-direction:column;align-items:center;justify-content:center;
    gap:18px;min-height:100svh;padding:32px 24px;text-align:center;-webkit-font-smoothing:antialiased}
  .mark{display:flex;align-items:baseline;gap:.1em;font-weight:700;font-size:clamp(2.2rem,12vw,3.4rem);letter-spacing:-.03em;margin-bottom:6px}
  .mark .tap{background:var(--violet);color:var(--ink);padding:.06em .26em .12em;border-radius:.16em}
  h1{font-size:clamp(1.3rem,6vw,1.8rem);font-weight:600;letter-spacing:-.02em;max-width:18ch}
  p{color:rgba(237,239,233,.62);max-width:32ch;line-height:1.5}
  a{color:rgba(237,239,233,.5);font-size:.85rem;text-decoration:none;margin-top:8px}
</style>
</head>
<body>
  <div class="mark">Next<span class="tap">Tap</span></div>
  <h1>${titulo}</h1>
  <p>${texto ?? `Lo desactivó ${quien}. Por ahora no lleva a ningún contacto.`}</p>
  <a href="${FRONTEND_URL}">Conocé NextTap &rarr;</a>
</body>
</html>`;
}

function pantallaNoActivado(codigo, cola = null, { activo = false } = {}) {
  const esc = (v) =>
    String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  // Producto ya activado (tiene dueño) pero sin destino cargado: el dueño entra
  // a su panel desde acá para elegir a dónde lleva el tap.
  const titulo = activo
    ? 'Este producto todav&iacute;a no tiene un destino.'
    : 'Este producto todav&iacute;a no est&aacute; activado.';
  const texto = activo
    ? 'El chip funciona y ya tiene due&ntilde;o, pero todav&iacute;a no se carg&oacute; a d&oacute;nde lleva. Su due&ntilde;o lo configura desde su panel.'
    : 'El chip funciona, pero todav&iacute;a no lleva a ning&uacute;n lado. Se activa cuando lo compr&aacute;s. Si ya te lo entregaron y sigue as&iacute;, avisale a quien te lo vendi&oacute;.';
  const panelLink = activo
    ? `<a class="panel" href="${esc(FRONTEND_URL)}/mi-panel.html">Acceder a mi panel</a>`
    : '';
  const codigoHtml = esc(codigo);
  const codigoLinea = codigoHtml
    ? `<p class="codigo">C&oacute;digo del chip: <b>${codigoHtml}</b></p>`
    : '';
  // Bloque solo visible cuando el chip está en el stock de un vendedor: su
  // posición en la cola de entrega + el combo + el vendedor asignado.
  const colaBloque = cola
    ? `<div class="cola">
         <div class="cola-pos">#${cola.posicion}<span class="cola-de"> de ${cola.total}</span></div>
         <div class="cola-combo">${esc(cola.combo)}</div>
         ${cola.vendedor ? `<div class="cola-vendedor">Stock de ${esc(cola.vendedor)}</div>` : ''}
       </div>`
    : '';
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>NextTap — producto sin activar</title>
<style>
  :root{--ink:#14171A;--paper:#EDEFE9;--violet:#7B5CFF}
  *{margin:0;padding:0;box-sizing:border-box}
  html,body{min-height:100%}
  body{background:var(--ink);color:var(--paper);
    font-family:'Space Grotesk',ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;
    display:flex;flex-direction:column;align-items:center;justify-content:center;
    gap:22px;min-height:100svh;padding:32px 24px;text-align:center;-webkit-font-smoothing:antialiased}
  .mark{display:flex;align-items:baseline;gap:.1em;font-weight:700;font-size:clamp(2.2rem,12vw,3.4rem);letter-spacing:-.03em;margin-bottom:6px}
  .mark .tap{background:var(--violet);color:var(--ink);padding:.06em .26em .12em;border-radius:.16em}
  h1{font-size:clamp(1.3rem,6vw,1.8rem);font-weight:600;letter-spacing:-.02em;max-width:16ch}
  p{color:rgba(237,239,233,.62);max-width:32ch;line-height:1.5}
  p.codigo{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.85rem;color:rgba(237,239,233,.5)}
  p.codigo b{color:var(--paper);letter-spacing:.06em}
  a.link{color:rgba(237,239,233,.5);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.8rem;letter-spacing:.03em;text-decoration:none;margin-top:6px}
  a.panel{position:absolute;top:max(16px,env(safe-area-inset-top));right:16px;color:var(--paper);background:rgba(123,92,255,.22);border:1px solid rgba(123,92,255,.55);border-radius:999px;padding:8px 14px;font-size:.85rem;font-weight:600;text-decoration:none}
  .cola{border:1px solid rgba(123,92,255,.4);background:rgba(123,92,255,.1);border-radius:14px;padding:16px 24px;display:flex;flex-direction:column;gap:4px;align-items:center}
  .cola-pos{font-size:clamp(1.8rem,9vw,2.6rem);font-weight:700;letter-spacing:-.02em;color:var(--paper)}
  .cola-de{font-size:.5em;font-weight:500;color:rgba(237,239,233,.55)}
  .cola-combo{font-size:.95rem;color:var(--paper)}
  .cola-vendedor{font-size:.82rem;color:rgba(237,239,233,.55)}
</style>
</head>
<body>
  ${panelLink}
  <div class="mark">Next<span class="tap">Tap</span></div>
  <h1>${titulo}</h1>
  <p>${texto}</p>
  ${colaBloque}
  ${codigoLinea}
  <a class="link" href="https://next-tap.tech">next-tap.tech</a>
</body>
</html>`;
}

// Función 'alias': pantalla propia de NextTap con los datos de transferencia que
// cargó el dueño y un botón que copia el alias al portapapeles. No redirige a
// ningún lado. `datos` viene del resolver del plugin: { alias, titular, banco,
// cbu?, cuit? }. HTML autónomo (un request, sin bundle), mismo criterio que
// pantallaRedireccion. noindex: no queremos CBUs de nadie en Google.
function pantallaAlias(datos = {}) {
  const esc = (v) =>
    String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const alias = String(datos.alias ?? '');
  const titular = String(datos.titular ?? '');
  const banco = String(datos.banco ?? '');
  const cbu = datos.cbu ? String(datos.cbu) : '';
  const cuit = datos.cuit ? String(datos.cuit) : '';
  const cuitLindo = /^\d{11}$/.test(cuit) ? `${cuit.slice(0, 2)}-${cuit.slice(2, 10)}-${cuit.slice(10)}` : cuit;

  const icoCopiar =
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>';
  const fila = (label, mostrar, copiar, principal) => {
    const cuerpo = `<span class="fila-t"><span class="lb">${esc(label)}</span><span class="val${principal ? ' alias' : ''}"${principal ? ' id="alias"' : ''}>${esc(mostrar)}</span></span>`;
    return copiar
      ? `<button type="button" class="fila${principal ? ' prin' : ''}" data-copy="${esc(copiar)}" aria-label="Copiar ${esc(label)}">${cuerpo}<span class="ico">${icoCopiar}</span></button>`
      : `<div class="fila">${cuerpo}</div>`;
  };

  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex,nofollow">
<title>NextTap — datos de transferencia</title>
<style>
  :root{--ink:#14171A;--paper:#EDEFE9;--violet:#7B5CFF;--line:#3a3f45;--mut:#9a9d9a}
  *{margin:0;padding:0;box-sizing:border-box}
  html,body{min-height:100%}
  body{background:var(--ink);color:var(--paper);
    font-family:'Space Grotesk',ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;
    display:flex;flex-direction:column;align-items:center;justify-content:flex-start;
    min-height:100svh;padding:max(28px,env(safe-area-inset-top)) 18px 40px;-webkit-font-smoothing:antialiased}
  .mark{display:inline-flex;align-items:center;gap:.1em;font-weight:700;font-size:clamp(2.6rem,14vw,3.3rem);line-height:1;letter-spacing:-.03em}
  .mark .tap{background:var(--violet);color:var(--ink);padding:.07em .24em .1em;border-radius:.18em;line-height:1}
  h1{width:min(420px,100%);margin-top:24px;padding-bottom:12px;border-bottom:1px dashed var(--line);
    font-size:clamp(1.4rem,6.5vw,1.6rem);font-weight:600;letter-spacing:-.02em;text-align:left}
  .ficha{width:min(420px,100%)}
  .fila{display:flex;align-items:center;gap:12px;width:100%;padding:13px 0;border:0;border-bottom:1px dashed var(--line);
    background:transparent;color:inherit;font-family:inherit;text-align:left}
  button.fila{cursor:pointer}
  .fila-t{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
  .lb{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.82rem;letter-spacing:.08em;text-transform:uppercase;color:var(--mut)}
  .val{font-size:1.4rem;line-height:1.2;word-break:break-word}
  button.fila .val{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:1.1rem;word-break:break-all}
  button.fila .val.alias{font-size:clamp(1.5rem,8vw,1.9rem);user-select:all;-webkit-user-select:all}
  .prin .lb{color:#9d86ff}
  .ico{flex:none;width:48px;height:48px;border-radius:12px;border:1px solid var(--line);display:flex;align-items:center;justify-content:center}
  .prin .ico{background:var(--violet);border-color:var(--violet);color:var(--ink)}
  .fila.done .ico{background:var(--paper);border-color:var(--paper);color:var(--ink)}
  .guia{width:min(420px,100%);margin-top:20px;background:#1f2328;border:1px solid var(--line);border-radius:16px;padding:16px;text-align:left}
  .guia p{font-size:1.05rem;line-height:1.45;color:rgba(237,239,233,.85)}
  .guia b{font-weight:600;color:var(--paper)}
  a.link{margin-top:22px;color:rgba(237,239,233,.45);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.82rem;letter-spacing:.03em;text-decoration:none}
  .toast{position:fixed;left:50%;transform:translateX(-50%) translateY(20px);
    bottom:calc(env(safe-area-inset-bottom) + 24px);background:var(--paper);color:var(--ink);
    font-weight:600;font-size:1rem;padding:11px 22px;border-radius:999px;opacity:0;pointer-events:none;transition:opacity .18s,transform .18s}
  .toast.on{opacity:1;transform:translateX(-50%) translateY(0)}
  @media (prefers-reduced-motion:reduce){.toast{transition:none}}
</style>
</head>
<body>
  <div class="mark">Next<span class="tap">Tap</span></div>
  <h1>Datos de transferencia</h1>
  <div class="ficha">
    ${titular ? fila('Titular', titular) : ''}
    ${banco ? fila('Banco', banco) : ''}
    ${fila('Alias', alias, alias, true)}
    ${cbu ? fila('CBU / CVU', cbu, cbu) : ''}
    ${cuit ? fila('CUIT / CUIL', cuitLindo, cuit) : ''}
  </div>
  <section class="guia">
    <p>Copiá el alias, abrí la app de tu banco, entrá a Transferir y pegalo. Antes de confirmar, revisá que aparezca ${titular ? `el nombre <b>${esc(titular)}</b>` : 'el nombre del titular'}.</p>
  </section>
  <a class="link" href="https://next-tap.tech">next-tap.tech</a>
  <div class="toast" id="toast">Copiado</div>
  <script>
  (function(){
    function copiar(text, done){
      try{
        if(navigator.clipboard && navigator.clipboard.writeText){
          navigator.clipboard.writeText(text).then(function(){done(true)}, fallback);
          return;
        }
      }catch(e){}
      fallback();
      function fallback(){
        try{
          var ta=document.createElement('textarea');
          ta.value=text; ta.setAttribute('readonly','');
          ta.style.position='fixed'; ta.style.left='-9999px';
          document.body.appendChild(ta);
          ta.select(); ta.setSelectionRange(0, text.length);
          var ok=document.execCommand('copy');
          document.body.removeChild(ta);
          done(!!ok);
        }catch(e){ done(false); }
      }
    }
    var toast=document.getElementById('toast'), tt;
    function flash(msg){
      toast.textContent=msg; toast.classList.add('on');
      clearTimeout(tt); tt=setTimeout(function(){toast.classList.remove('on')},1600);
    }
    Array.prototype.forEach.call(document.querySelectorAll('[data-copy]'), function(btn){
      btn.addEventListener('click', function(){
        var text=btn.getAttribute('data-copy')||'';
        copiar(text, function(ok){
          if(ok){
            flash('Copiado');
            btn.classList.add('done');
            setTimeout(function(){ btn.classList.remove('done'); },1600);
          }else{
            flash('Copialo a mano');
            try{
              var sel=window.getSelection(), rng=document.createRange();
              rng.selectNodeContents(document.getElementById('alias'));
              sel.removeAllRanges(); sel.addRange(rng);
            }catch(e){}
          }
        });
      });
    });
  })();
  </script>
</body>
</html>`;
}

// ?efe=AAAA-MM-DD en el link del tap muestra la pantalla de ese día (solo cambia
// el dibujo; sirve para ver una efeméride sin esperar a la fecha). Sin el
// parámetro, o con uno inválido, es hoy.
function fechaDePrueba(efe) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(efe ?? ''));
  const f = m && new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 15));
  return f && !Number.isNaN(f.getTime()) ? f : new Date();
}

app.get('/v/:codigo', routerThrottle, async (req, res) => {
  // Sticker y destino en una sola consulta: cada ida y vuelta a la base es
  // latencia que el tap paga antes de redirigir.
  // Imagen de la organización, pedida desde su propia pantalla del tap
  // (?logo=<ver>): mismo origen que la página, así anda detrás de cualquier
  // rewrite de /v/ sin configurar otra ruta.
  if (req.query.logo) return enviarImagenOrg(res, req.query.logo);

  // La empresa del llavero viene en la misma consulta: la de la asignación
  // (organizacion_stickers, aunque lo haya activado un empleado) o, si no hay,
  // la del dueño (cuenta de empresa). os.desactivado_en = la empresa lo apagó.
  const sticker = await get(
    `SELECT s.*, d.tipo AS destino_tipo, d.valor AS destino_valor, os.desactivado_en AS org_desactivado,
            sb.bloqueado_en AS bloqueado_en,
            o.nombre AS org_nombre, o.imagen_ver AS org_imagen_ver, o.color_fondo AS org_color, o.color_borde AS org_borde
       FROM stickers_actual s
       LEFT JOIN destinos d ON d.sticker_id = s.id
       LEFT JOIN stickers_bloqueados sb ON sb.sticker_id = s.id AND sb.comprador_id = s.comprador_id
       LEFT JOIN organizacion_stickers os ON os.sticker_id = s.id
       LEFT JOIN organizaciones o ON o.comprador_id = COALESCE(os.organizacion_id, s.comprador_id)
      WHERE s.codigo_publico = ?`,
    [req.params.codigo]
  );

  // Desactivado por la empresa: no lleva al contacto de nadie.
  if (sticker && sticker.org_desactivado) {
    registrarTap(req, res, { stickerId: sticker.id, resultado: 'desactivado' });
    return res.type('html').send(pantallaDesactivado(sticker.org_nombre));
  }

  // Bloqueado por su dueño (Mi panel): tampoco abre nada.
  if (sticker && sticker.estado === 'activo' && sticker.bloqueado_en) {
    registrarTap(req, res, { stickerId: sticker.id, resultado: 'bloqueado' });
    return res
      .type('html')
      .send(pantallaDesactivado(null, { titulo: 'Este llavero está bloqueado.', texto: 'Su dueño lo bloqueó. Por ahora no abre nada.' }));
  }

  if (sticker && sticker.estado === 'activo') {
    const org = sticker.org_nombre
      ? {
          nombre: sticker.org_nombre,
          imagen: sticker.org_imagen_ver ? `?logo=${sticker.org_imagen_ver}` : null,
          color: sticker.org_color,
          borde: sticker.org_borde,
        }
      : null;
    const destino = sticker.destino_tipo != null ? { tipo: sticker.destino_tipo, valor: sticker.destino_valor } : null;
    if (destino) {
      // El plugin del tipo resuelve el valor guardado a la acción del tap. Hoy
      // siempre es un redirect a una URL; filas viejas sin https:// las fuerza a
      // absoluta el propio resolver (si no, el browser las toma como relativas).
      const r = resolverDestino(destino.tipo, destino.valor);
      const tap = { stickerId: sticker.id, destinoTipo: destino.tipo };
      if (r.modo === 'app') {
        // WhatsApp: pantalla mínima que abre la app con un intent:// de Android.
        registrarTap(req, res, { ...tap, resultado: 'app' });
        return res.type('html').send(pantallaApp(r, destino.tipo, org, fechaDePrueba(req.query.efe)));
      }
      if (r.modo === 'redirect') {
        registrarTap(req, res, { ...tap, resultado: 'destino' });
        // Pantalla de marca solo si es una URL http(s) normal y el plugin no
        // pidió redirect directo (interstitial: false).
        if (r.interstitial !== false && /^https?:\/\//i.test(r.url)) {
          return res.type('html').send(pantallaRedireccion(r.url, destino.tipo, org, fechaDePrueba(req.query.efe)));
        }
        return res.redirect(302, r.url);
      }
      if (r.modo === 'landing') {
        // El tap no lleva a ningún lado: renderizamos la página de la función.
        // Hoy solo 'alias' (datos de transferencia + copiar).
        registrarTap(req, res, { ...tap, resultado: 'landing' });
        return res
          .type('html')
          .send(
            r.funcion === 'custom'
              ? pantallaCustom(r.datos)
              : r.funcion === 'wifi'
                ? pantallaWifi(r.datos)
                : pantallaAlias(r.datos)
          );
      }
    }
  }

  // Todavía sin activar y activable sin vendedor (lote especial, o con una
  // activación liberada vigente): el tap lleva a la pantalla de activación.
  if (
    sticker &&
    sticker.estado !== 'activo' &&
    (esLoteEspecial(sticker.uid_nfc) || (await liberacionVigente(sticker.id)))
  ) {
    registrarTap(req, res, { stickerId: sticker.id, resultado: 'activacion' });
    return res.redirect(302, `${FRONTEND_URL}/activacion/${sticker.codigo_publico}`);
  }

  // Chip real todavía sin activar (recién grabado en el taller, o en stock de
  // un vendedor sin vender), o un código que no reconocemos: pantalla "sin
  // activar" + invitación a comprar, en vez de tirar a la landing sin contexto.
  // Si está en el stock de un vendedor, sumamos su posición en la cola de
  // entrega (mismo criterio que reservarUnidad) — así el vendedor tapea una
  // unidad con el iPhone y la pantalla le dice qué número tiene y de qué combo.
  let cola = null;
  if (sticker && sticker.estado === 'en_stock' && sticker.vendedor_id) {
    const esSuelto = !sticker.modelo;
    const modeloClause = esSuelto ? 'modelo IS NULL' : 'modelo = ?';
    const funcionClause = sticker.funcion ? 'funcion = ?' : 'funcion IS NULL';
    const comboArgs = [sticker.vendedor_id];
    if (!esSuelto) comboArgs.push(sticker.modelo);
    if (sticker.funcion) comboArgs.push(sticker.funcion);

    const anteriores = await get(
      `SELECT COUNT(*) AS n FROM stickers_actual
         WHERE estado = 'en_stock' AND vendedor_id = ? AND ${modeloClause} AND ${funcionClause}
           AND (creado_en < ? OR (creado_en = ? AND id < ?))`,
      [...comboArgs, sticker.creado_en, sticker.creado_en, sticker.id]
    );
    const total = await get(
      `SELECT COUNT(*) AS n FROM stickers_actual
         WHERE estado = 'en_stock' AND vendedor_id = ? AND ${modeloClause} AND ${funcionClause}`,
      comboArgs
    );
    const vendedorRow = await get('SELECT nombre FROM vendedores WHERE id = ?', [sticker.vendedor_id]);
    const modeloLabel = sticker.modelo
      ? sticker.modelo.charAt(0).toUpperCase() + sticker.modelo.slice(1)
      : 'Suelto';
    cola = {
      posicion: Number(anteriores.n) + 1,
      total: Number(total.n),
      combo: sticker.funcion
        ? `${modeloLabel} · ${DESTINO_META[sticker.funcion]?.label || sticker.funcion}`
        : modeloLabel,
      vendedor: vendedorRow?.nombre || null,
    };
  }
  registrarTap(req, res, {
    stickerId: sticker ? sticker.id : null,
    resultado: !sticker ? 'desconocido' : sticker.estado === 'activo' ? 'sin_destino' : 'no_activado',
  });
  return res
    .type('html')
    .send(
      pantallaNoActivado(sticker ? sticker.codigo_publico : req.params.codigo, cola, {
        activo: Boolean(sticker && sticker.estado === 'activo'),
      })
    );
});

// --- Activación del lote especial: verificás tu email → pagás → editás ---
// Los llaveros vienen impresos sin candado y sin ID. El flujo es:
//   1. el que lo tiene en la mano verifica su email (ciclo OTP normal)
//   2. paga la activación por Mercado Pago (una sola vez)
//   3. el webhook de pago deja el sticker `activo` y ya lo edita desde Mi panel
// El pago reusa toda la maquinaria de `ventas` / `venta_items` / webhook.

app.get('/api/activacion/:codigo', routerThrottle, async (req, res) => {
  const sticker = await get('SELECT * FROM stickers_actual WHERE codigo_publico = ?', [req.params.codigo]);
  if (!sticker) {
    return res.status(404).json({ error: 'Este código no corresponde a un producto activable.' });
  }
  const liberada = await liberacionVigente(sticker.id);
  // Servible si: es lote especial, tiene una liberación (vigente o ya usada, para
  // que la redirección post-activación siga funcionando), o ya está activo.
  const tuvoLiberacion =
    liberada || (await get('SELECT 1 FROM activaciones_liberadas WHERE sticker_id = ? LIMIT 1', [sticker.id]));
  if (!esLoteEspecial(sticker.uid_nfc) && !tuvoLiberacion && sticker.estado !== 'activo') {
    return res.status(404).json({ error: 'Este código no corresponde a un producto activable.' });
  }
  const modelo = sticker.modelo || 'llavero';
  const precioRow = await get('SELECT precio FROM precios WHERE modelo = ?', [modelo]);
  const destino =
    sticker.estado === 'activo' ? await get('SELECT tipo, valor FROM destinos WHERE sticker_id = ?', [sticker.id]) : null;
  // El front solo hace window.location = destino, así que se lo damos ya
  // resuelto a URL absoluta (filas viejas se guardaron sin https://). Para
  // WhatsApp (modo 'app') usamos la URL web — el front no dispara intents.
  // Para 'landing' (alias) no hay URL externa: mandamos al propio /v/<código>,
  // que renderiza la página de la función.
  let destinoUrl = null;
  if (destino) {
    const r = resolverDestino(destino.tipo, destino.valor);
    destinoUrl =
      r.modo === 'landing'
        ? `${PUBLIC_ROUTER_BASE}/v/${sticker.codigo_publico}`
        : r.web || r.url || destino.valor;
  }
  // Llavero de una empresa: la activación le avisa a la persona que la empresa
  // va a ver su contacto, mail y teléfono, y que puede desactivarlo o resetearlo.
  const org = await get(
    `SELECT o.nombre FROM organizacion_stickers os JOIN organizaciones o ON o.comprador_id = os.organizacion_id
      WHERE os.sticker_id = ?`,
    [sticker.id]
  );
  res.json({
    codigo: sticker.codigo_publico,
    modelo,
    funcion: sticker.funcion || null,
    organizacion: org ? org.nombre : null,
    // en_stock (activable) | vendido_pendiente (pago sin confirmar) | activo
    estado: sticker.estado,
    yaActivado: sticker.estado === 'activo',
    // Activación liberada GRATIS vigente → sin Mercado Pago. Una liberada con
    // pago (gratis = false) sigue el flujo normal de pago, así que acá va false.
    liberada: Boolean(liberada && liberada.gratis),
    precio: precioRow ? Number(precioRow.precio) : null,
    pagosHabilitados: MP_ENABLED,
    destino: destinoUrl,
  });
});

// Sin verificación previa del email: para que la activación sea de un solo
// toque, el que tiene el llavero solo escribe su email y paga. La cuenta de
// comprador se crea SIN verificar — la verifica más tarde al entrar a Mi panel
// (login por código). Riesgo aceptado: alguien podría activar con un email
// ajeno, pero hace falta tener el llavero físico en la mano.
app.post('/api/activacion/:codigo', routerThrottle, async (req, res) => {
  // 401 = "verificá tu email" — es un paso normal del flujo, no un error.
  alertarSiFallaCheckout(req, res, { flujo: 'activación', ignorar: [401] });
  // Sesión de comprador verificada por OTP (Authorization: Bearer). Para la
  // activación GRATIS es obligatoria; para la paga, el email sin verificar
  // alcanza (Mercado Pago es la barrera).
  const bearer = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  let comprador = null;
  if (bearer) {
    const sesion = await get('SELECT * FROM sesiones WHERE token_hash = ? AND expira > NOW()', [hashValue(bearer)]);
    if (sesion) comprador = await get('SELECT * FROM compradores WHERE id = ?', [sesion.comprador_id]);
  }
  const verificado = Boolean(comprador);
  const email = (comprador?.email || String(req.body?.email || '').trim()).toLowerCase();
  if (!verificado && !ES_EMAIL(email)) return res.status(400).json({ error: 'Ingresá un email válido.' });

  const sticker = await get('SELECT * FROM stickers_actual WHERE codigo_publico = ?', [req.params.codigo]);
  const liberada = sticker ? await liberacionVigente(sticker.id) : null;
  if (!sticker || (!esLoteEspecial(sticker.uid_nfc) && !liberada)) {
    return res.status(404).json({ error: 'Este código no corresponde a un producto activable.' });
  }
  if (sticker.estado === 'activo') {
    return res.status(409).json({ error: 'Este llavero ya está activado. Entrá a "Mi panel" para editarlo.' });
  }

  // Activación gratis: no se activa nada hasta verificar el email por código.
  if (liberada && liberada.gratis && !verificado) {
    return res.status(401).json({ error: 'Verificá tu email antes de activar.', needsOtp: true });
  }

  if (!comprador) {
    comprador = await get('SELECT * FROM compradores WHERE LOWER(email) = ?', [email]);
    if (!comprador) {
      const r = await run('INSERT INTO compradores (email) VALUES (?)', [email]);
      comprador = await get('SELECT * FROM compradores WHERE id = ?', [r.lastInsertRowid]);
    }
  }

  // --- Activación liberada GRATIS: sin Mercado Pago. Activa al instante. ---
  if (liberada && liberada.gratis) {
    const vendedorId = liberada.vendedor_id || (await vendedorEspecialId());
    const funcionFinal = liberada.destino_tipo || sticker.funcion || 'instagram';
    const ventaRes = await run(
      `INSERT INTO ventas (vendedor_id, comprador_id, monto, estado_pago) VALUES (?, ?, 0, 'confirmado')`,
      [vendedorId, comprador.id]
    );
    const ventaId = ventaRes.lastInsertRowid;
    await run(
      'INSERT INTO venta_items (venta_id, sticker_id, monto, destino_tipo, destino_valor) VALUES (?, ?, 0, ?, ?)',
      [ventaId, sticker.id, liberada.destino_tipo || null, liberada.destino_valor || null]
    );
    await transicionarSticker(sticker.id, {
      comprador_id: comprador.id,
      funcion: funcionFinal,
      estado: 'activo',
      ...(vendedorId ? { vendedor_id: vendedorId } : {}),
    });
    if (liberada.destino_tipo && liberada.destino_valor) {
      const norm = normalizarDestino(liberada.destino_tipo, liberada.destino_valor);
      await db.execute({
        sql: `INSERT INTO destinos (sticker_id, tipo, valor, actualizado_en) VALUES (?, ?, ?, NOW())
              ON CONFLICT(sticker_id) DO UPDATE SET tipo = excluded.tipo, valor = excluded.valor, actualizado_en = NOW()`,
        args: [sticker.id, liberada.destino_tipo, norm.valor || liberada.destino_valor],
      });
    }
    await run(
      'UPDATE activaciones_liberadas SET usada_en = NOW(), usada_por_comprador_id = ?, venta_id = ? WHERE id = ?',
      [comprador.id, ventaId, liberada.id]
    );
    await registrarEventoAdmin(sticker.id, 'activacion_liberada_usada', {
      despues: { comprador: email, ventaId },
      motivo: liberada.motivo,
    });
    // Aviso por mail al comprador: activación gratis (no "compra"), con texto
    // distinto según si la cuenta ya existía o se creó recién.
    await notificarActivacionGratis(ventaId);
    return res.status(201).json({ liberada: true, activado: true });
  }

  if (!MP_ENABLED) return res.status(503).json({ error: 'Los pagos todavía no están configurados.' });

  const modelo = sticker.modelo || 'llavero';
  const precioRow = await get('SELECT precio FROM precios WHERE modelo = ?', [modelo]);
  if (!precioRow) return res.status(409).json({ error: `No hay precio definido para ${modelo}.` });
  // TEMPORAL — prueba de pago real de $500 solo para este llavero. QUITAR después de probar.
  const PRECIO_PRUEBA = { wi9xnh: 500 };
  const precioPrueba = PRECIO_PRUEBA[sticker.codigo_publico];
  const precio = precioPrueba ?? Number(precioRow.precio);
  // Liberada con pago: se atribuye al vendedor de la liberación si tiene uno.
  const vendedorId = (liberada && liberada.vendedor_id) || (await vendedorEspecialId());

  // Reusar la venta pendiente si ya había un pago sin terminar para este
  // sticker (aunque lo hubiera empezado otro email: posesión física manda).
  let venta = await get(
    `SELECT v.* FROM ventas v JOIN venta_items vi ON vi.venta_id = v.id
     WHERE vi.sticker_id = ? AND v.estado_pago = 'pendiente' ORDER BY v.id DESC LIMIT 1`,
    [sticker.id]
  );
  if (venta) {
    if (venta.comprador_id !== comprador.id) {
      await run('UPDATE ventas SET comprador_id = ? WHERE id = ?', [comprador.id, venta.id]);
    }
    if (precioPrueba != null) {
      // TEMPORAL (prueba de $500): la venta reutilizada queda con el monto de prueba.
      await run('UPDATE ventas SET monto = ? WHERE id = ?', [precio, venta.id]);
      await run('UPDATE venta_items SET monto = ? WHERE venta_id = ?', [precio, venta.id]);
    }
    await transicionarSticker(sticker.id, {
      comprador_id: comprador.id,
      funcion: sticker.funcion || 'instagram',
      estado: 'vendido_pendiente',
      ...(vendedorId ? { vendedor_id: vendedorId } : {}),
    });
  } else {
    await transicionarSticker(sticker.id, {
      comprador_id: comprador.id,
      funcion: sticker.funcion || 'instagram',
      estado: 'vendido_pendiente',
      ...(vendedorId ? { vendedor_id: vendedorId } : {}),
    });
    const r = await run(
      `INSERT INTO ventas (vendedor_id, comprador_id, monto, estado_pago) VALUES (?, ?, ?, 'pendiente')`,
      [vendedorId, comprador.id, precio]
    );
    venta = { id: r.lastInsertRowid };
    await run(
      'INSERT INTO venta_items (venta_id, sticker_id, monto, destino_tipo, destino_valor) VALUES (?, ?, ?, NULL, NULL)',
      [venta.id, sticker.id, precio]
    );
  }

  try {
    const preference = await new Preference(mpClient).create({
      body: {
        items: [
          { title: `Activación llavero NextTap`, quantity: 1, unit_price: precio, currency_id: 'ARS' },
        ],
        external_reference: String(venta.id),
        back_urls: {
          success: `${FRONTEND_URL}/activacion/${sticker.codigo_publico}?pago=exito`,
          failure: `${FRONTEND_URL}/activacion/${sticker.codigo_publico}?pago=error`,
          pending: `${FRONTEND_URL}/activacion/${sticker.codigo_publico}?pago=pendiente`,
        },
        auto_return: 'approved',
        notification_url: `${API_PUBLIC_URL}/api/pagos/webhook`,
      },
    });
    res.status(201).json({ ventaId: venta.id, initPoint: preference.init_point });
    alertaVenta(venta.id, `🛒 Fue a pagar una activación — venta #${venta.id} (${pesos(precio)})`, {
      antes: [`Alguien con el llavero ${sticker.codigo_publico} fue a Mercado Pago a pagar la activación.`, ''],
      despues: ['', `Si en ${MIN_AVISO_SIN_PAGO} min no llega el pago (aprobado o rechazado), te aviso.`],
    });
  } catch (err) {
    console.error('[Mercado Pago] error creando preferencia (activación):', err.message);
    res.locals.detalleError = `Mercado Pago (crear preferencia): ${err.message}`;
    res.status(502).json({ error: 'No se pudo iniciar el pago. Probá de nuevo.' });
  }
});

app.get('/api/health', (req, res) => res.json({ ok: true, version: (process.env.RENDER_GIT_COMMIT || '').slice(0, 7) || undefined }));

app.listen(PORT, () => {
  console.log(`API en http://localhost:${PORT}`);
});
