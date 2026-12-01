import pg from 'pg';
import { randomBytes } from 'node:crypto';

const { Pool } = pg;

// Postgres real — DATABASE_URL es la convención estándar (Render, Railway,
// Supabase, Neon, Heroku... todos la setean así). En local, corré tu propio
// Postgres y poné DATABASE_URL en landing/.env (ver .env.example).
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    'Falta DATABASE_URL. Necesitás un Postgres real — local (docker/instalado) o hosteado (ej. Render Postgres) — y poner su connection string en landing/.env.'
  );
}
// La mayoría de los Postgres hosteados (Render, Supabase, Neon, Railway...)
// piden SSL y usan certificados que node no valida por default. localhost no
// lo necesita.
const isLocal = /localhost|127\.0\.0\.1/.test(connectionString);
// Conexiones abiertas hasta 5 min sin uso (el default de pg es 10 s): con taps
// espaciados, cada uno abría una conexión TLS nueva, varias idas y vueltas a la
// base antes de la primera consulta.
const pool = new Pool({
  connectionString,
  ssl: isLocal ? false : { rejectUnauthorized: false },
  idleTimeoutMillis: 5 * 60_000,
  keepAlive: true,
});
// Si la base corta una conexión ociosa, el pool la descarta; sin este handler
// el error tumba el proceso.
pool.on('error', (err) => console.error('[db] conexión ociosa cerrada:', err.message));

// Traduce placeholders estilo SQLite (`?`) a los de Postgres (`$1, $2...`) —
// así el resto del backend no tiene que cambiar la forma de escribir SQL.
function toPgPlaceholders(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

// Todo INSERT devuelve automáticamente el id insertado (Postgres no tiene
// "lastInsertRowid" como SQLite) — excepto `precios`, que no tiene columna id
// (su clave primaria es función+modelo).
function withReturningId(sql) {
  if (/^\s*insert\s+into\s+precios\b/i.test(sql)) return sql;
  if (/^\s*insert\s+into\b/i.test(sql) && !/\breturning\b/i.test(sql)) {
    return `${sql.replace(/;\s*$/, '')} RETURNING id`;
  }
  return sql;
}

export const db = {
  // Acepta un string (DDL / multi-statement, sin params) o {sql, args} — el
  // mismo shape que usaba @libsql/client, para no tener que tocar el resto
  // del backend.
  async execute(input) {
    if (typeof input === 'string') {
      const res = await pool.query(withReturningId(input));
      return { rows: res.rows || [] };
    }
    const { sql, args = [] } = input;
    const text = toPgPlaceholders(withReturningId(sql));
    const res = await pool.query(text, args);
    return { rows: res.rows, rowsAffected: res.rowCount };
  },
  // DDL con varios statements separados por ; (sin params) — node-postgres
  // los corre todos de una con el protocolo simple.
  async executeMultiple(sql) {
    await pool.query(sql);
  },
};

await db.executeMultiple(`
  CREATE TABLE IF NOT EXISTS compradores (
    id SERIAL PRIMARY KEY,
    whatsapp TEXT UNIQUE,
    nombre TEXT,
    email TEXT,
    google_id TEXT,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS vendedores (
    id SERIAL PRIMARY KEY,
    nombre TEXT NOT NULL,
    codigo_ref TEXT UNIQUE NOT NULL,
    comision_pct REAL NOT NULL DEFAULT 50,
    telegram_chat_id TEXT,
    whatsapp TEXT UNIQUE,
    password_hash TEXT,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  -- Lote de impresión/registro: se da de alta primero, antes de que exista
  -- ningún UID individual — agrupa los chips que se registraron juntos.
  CREATE TABLE IF NOT EXISTS lotes (
    id SERIAL PRIMARY KEY,
    nombre TEXT NOT NULL,
    cantidad INTEGER,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  -- Identidad inmutable del chip físico: se inserta una vez al registrar el
  -- UID y nunca se vuelve a tocar. Todo lo que cambia con el tiempo (modelo
  -- asignado, vendedor, comprador, estado) vive versionado en sticker_estados
  -- (SCD tipo 2) — ver más abajo.
  CREATE TABLE IF NOT EXISTS stickers (
    id SERIAL PRIMARY KEY,
    codigo_publico TEXT UNIQUE NOT NULL,
    uid_nfc TEXT UNIQUE,
    lote_id INTEGER REFERENCES lotes(id),
    -- Cuándo se armó el candado físico (AUTH0 escrito) — ver
    -- 01a - Programación física del chip. Vive acá y no en sticker_estados
    -- porque no es un paso del ciclo de vida comercial: es un hecho físico
    -- de una sola dirección, autodeclarado por el admin (el sistema no tiene
    -- lector NFC conectado y nunca puede verificarlo solo).
    protegido_en TIMESTAMPTZ,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  -- SCD tipo 2: una fila por cada estado que tuvo el sticker en su ciclo de
  -- vida (registrado → con modelo → con vendedor → vendido). vigente_hasta
  -- NULL = fila actual; nunca se hace UPDATE de los campos de negocio, se
  -- cierra la fila vieja (vigente_hasta = NOW()) y se inserta una nueva.
  CREATE TABLE IF NOT EXISTS sticker_estados (
    id SERIAL PRIMARY KEY,
    sticker_id INTEGER NOT NULL REFERENCES stickers(id) ON DELETE CASCADE,
    etapa TEXT NOT NULL,
    modelo TEXT,
    funcion TEXT,
    vendedor_id INTEGER REFERENCES vendedores(id),
    comprador_id INTEGER REFERENCES compradores(id),
    estado TEXT NOT NULL,
    vigente_desde TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    vigente_hasta TIMESTAMPTZ
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_sticker_estado_actual
    ON sticker_estados(sticker_id) WHERE vigente_hasta IS NULL;

  CREATE TABLE IF NOT EXISTS destinos (
    id SERIAL PRIMARY KEY,
    sticker_id INTEGER NOT NULL UNIQUE REFERENCES stickers(id),
    tipo TEXT NOT NULL,
    valor TEXT NOT NULL,
    actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  -- Llavero bloqueado por su dueño desde Mi panel: el tap no lleva a ningún
  -- lado. Vale solo mientras el llavero siga a nombre de quien lo bloqueó
  -- (comprador_id): si lo resetean y lo activa otra persona, el bloqueo no la alcanza.
  CREATE TABLE IF NOT EXISTS stickers_bloqueados (
    id SERIAL PRIMARY KEY,
    sticker_id INTEGER NOT NULL UNIQUE REFERENCES stickers(id) ON DELETE CASCADE,
    comprador_id INTEGER NOT NULL REFERENCES compradores(id),
    bloqueado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS historial_cambios (
    id SERIAL PRIMARY KEY,
    sticker_id INTEGER NOT NULL REFERENCES stickers(id),
    comprador_id INTEGER NOT NULL REFERENCES compradores(id),
    campo_modificado TEXT NOT NULL,
    valor_anterior TEXT,
    valor_nuevo TEXT,
    timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  -- Una venta es un pago (una preferencia de Mercado Pago) que puede cubrir
  -- varios stickers a la vez — el detalle de qué stickers y con qué destino
  -- cada uno vive en venta_items, no acá.
  CREATE TABLE IF NOT EXISTS ventas (
    id SERIAL PRIMARY KEY,
    vendedor_id INTEGER REFERENCES vendedores(id),
    comprador_id INTEGER REFERENCES compradores(id),
    monto REAL NOT NULL,
    payment_id TEXT,
    estado_pago TEXT NOT NULL DEFAULT 'pendiente',
    comision_liquidada INTEGER NOT NULL DEFAULT 0,
    fecha TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS venta_items (
    id SERIAL PRIMARY KEY,
    venta_id INTEGER NOT NULL REFERENCES ventas(id),
    sticker_id INTEGER NOT NULL REFERENCES stickers(id),
    monto REAL NOT NULL,
    destino_tipo TEXT,
    destino_valor TEXT
  );

  CREATE TABLE IF NOT EXISTS aceptaciones_tyc (
    id SERIAL PRIMARY KEY,
    sticker_id INTEGER REFERENCES stickers(id),
    comprador_id INTEGER REFERENCES compradores(id),
    version_tyc TEXT NOT NULL,
    ip TEXT,
    user_agent TEXT,
    timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  -- Precio por modelo imprimible (llavero/tarjeta/placa/suelto) — el mismo
  -- precio para cualquier función, editable desde el panel de Admin.
  CREATE TABLE IF NOT EXISTS precios (
    modelo TEXT PRIMARY KEY,
    precio REAL NOT NULL
  );

  CREATE TABLE IF NOT EXISTS otp_sessions (
    id SERIAL PRIMARY KEY,
    whatsapp TEXT NOT NULL,
    codigo_hash TEXT NOT NULL,
    expira TIMESTAMPTZ NOT NULL,
    usado INTEGER NOT NULL DEFAULT 0,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS sesiones (
    id SERIAL PRIMARY KEY,
    comprador_id INTEGER NOT NULL REFERENCES compradores(id),
    token_hash TEXT NOT NULL UNIQUE,
    expira TIMESTAMPTZ NOT NULL,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  -- Links de "Activar mi cuenta" que van en el primer mail al comprador: un
  -- solo uso, vencen. Abrirlos prueba que el mail es suyo (entra a Mi panel
  -- sin pedir código). Se guarda el hash, nunca el token.
  CREATE TABLE IF NOT EXISTS enlaces_acceso (
    id SERIAL PRIMARY KEY,
    comprador_id INTEGER NOT NULL REFERENCES compradores(id),
    token_hash TEXT NOT NULL UNIQUE,
    expira TIMESTAMPTZ NOT NULL,
    usado_en TIMESTAMPTZ,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS admin_sesiones (
    id SERIAL PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    expira TIMESTAMPTZ NOT NULL,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  -- Login del vendedor: WhatsApp + contraseña (a diferencia del comprador, que
  -- entra con OTP). Mismo patrón de tabla de sesión que sesiones/admin_sesiones.
  CREATE TABLE IF NOT EXISTS vendedor_sesiones (
    id SERIAL PRIMARY KEY,
    vendedor_id INTEGER NOT NULL REFERENCES vendedores(id),
    token_hash TEXT NOT NULL UNIQUE,
    expira TIMESTAMPTZ NOT NULL,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  -- Migraciones defensivas — Postgres soporta "IF NOT EXISTS" nativo en ADD
  -- COLUMN, así que no hace falta inspeccionar el schema a mano como con SQLite.
  ALTER TABLE stickers ADD COLUMN IF NOT EXISTS lote_id INTEGER REFERENCES lotes(id);
  ALTER TABLE stickers ADD COLUMN IF NOT EXISTS protegido_en TIMESTAMPTZ;
  -- UID físico real del chip, cuando se lo vincula a mano (lote especial: el
  -- uid_nfc es un sentinel "00000<codigo>", no el UID real — ver esLoteEspecial).
  -- Una vez vinculado, escanear el chip lo resuelve por acá.
  ALTER TABLE stickers ADD COLUMN IF NOT EXISTS uid_fisico TEXT;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_stickers_uid_fisico ON stickers(LOWER(uid_fisico)) WHERE uid_fisico IS NOT NULL;
  -- Etiqueta libre del lote (ej. "Activación Bloqueada"). Solo informativa —
  -- el comportamiento del tap lo sigue decidiendo esLoteEspecial(uid_nfc).
  ALTER TABLE lotes ADD COLUMN IF NOT EXISTS tipo TEXT;
  -- Modo de activación por defecto del lote: 'bloqueada' (necesita vendedor +
  -- pago/OTP), 'liberada' (activa por posesión pagando) o 'gratis' (activa por
  -- posesión sin pagar). El modo real de cada sticker se deriva de si tiene una
  -- activación liberada vigente (ver modoActivacionDe en server/modo-activacion.js);
  -- esta columna es la intención por defecto y el objetivo del cambio masivo.
  ALTER TABLE lotes ADD COLUMN IF NOT EXISTS modo_activacion TEXT NOT NULL DEFAULT 'bloqueada';
  ALTER TABLE compradores ADD COLUMN IF NOT EXISTS email TEXT;
  ALTER TABLE compradores ADD COLUMN IF NOT EXISTS google_id TEXT;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_compradores_google_id ON compradores(google_id);
  ALTER TABLE vendedores ADD COLUMN IF NOT EXISTS whatsapp TEXT;
  ALTER TABLE vendedores ADD COLUMN IF NOT EXISTS email TEXT;
  ALTER TABLE vendedores ADD COLUMN IF NOT EXISTS password_hash TEXT;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_vendedores_whatsapp ON vendedores(whatsapp);
  -- El vendedor puede loguearse con email + contraseña (además de whatsapp).
  -- Parcial: filas históricas sin email quedan fuera del índice único.
  CREATE UNIQUE INDEX IF NOT EXISTS idx_vendedores_email ON vendedores(LOWER(email)) WHERE email IS NOT NULL;
  ALTER TABLE sticker_estados DROP COLUMN IF EXISTS entregado_en CASCADE;
  -- Token opaco para el link público del vendedor (?s=...), separado del
  -- codigo_ref legible que usa para loguearse/identificarse en su panel —
  -- así no se puede enumerar vendedores cambiando el parámetro en la URL.
  ALTER TABLE vendedores ADD COLUMN IF NOT EXISTS link_token TEXT;
  -- Promociones de venta presencial (ver "Modo de venta 2x1" en el vault).
  -- Cada promo agrupa unidades del mismo modelo de a unidades_pack y
  -- descuenta cada grupo, ya sea por % del precio de lista (pct_lista) o
  -- fijando el total del grupo ('monto_fijo', con montos por modelo en
  -- promocion_montos). El estándar es "no hay promo" — no lleva fila acá.
  CREATE TABLE IF NOT EXISTS promociones (
    id SERIAL PRIMARY KEY,
    slug TEXT UNIQUE NOT NULL,
    nombre TEXT NOT NULL,
    unidades_pack INTEGER NOT NULL DEFAULT 2,
    modo_precio TEXT NOT NULL,          -- 'pct_lista' | 'monto_fijo'
    descuento_pct REAL,                 -- solo si modo_precio = 'pct_lista'
    activa BOOLEAN NOT NULL DEFAULT TRUE,
    creada_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  -- Total del grupo (pack de unidades_pack unidades) para un modelo, cuando
  -- la promo es monto_fijo. Modelo sin fila = la promo no le aplica.
  CREATE TABLE IF NOT EXISTS promocion_montos (
    promocion_id INTEGER NOT NULL REFERENCES promociones(id) ON DELETE CASCADE,
    modelo TEXT NOT NULL,
    monto_pack REAL NOT NULL,
    PRIMARY KEY (promocion_id, modelo)
  );
  -- Un token de link presencial por (vendedor, promo). Es la contracara
  -- física de cada cara del llavero del vendedor: cada promo activa le da al
  -- vendedor un link propio, aparte del común (vendedores.link_token). El modo
  -- no viaja editable en la URL: entrar por este token es lo que fija la promo.
  CREATE TABLE IF NOT EXISTS vendedor_promo_tokens (
    id SERIAL PRIMARY KEY,
    vendedor_id INTEGER NOT NULL REFERENCES vendedores(id) ON DELETE CASCADE,
    promocion_id INTEGER NOT NULL REFERENCES promociones(id) ON DELETE CASCADE,
    token TEXT UNIQUE NOT NULL,
    UNIQUE (vendedor_id, promocion_id)
  );
  -- Promo con la que se cerró la venta (NULL = venta estándar).
  ALTER TABLE ventas ADD COLUMN IF NOT EXISTS promocion_id INTEGER REFERENCES promociones(id);
  -- Link de promo genérico, sin vendedor detrás — para campañas de pauta o
  -- cualquier link de compra online (pedido.html?promo=<token>) que quiera
  -- aplicar una promo sin pasar por el flujo presencial de un vendedor.
  -- etiqueta es libre, solo para identificar el link en el admin (ej. "Ads —
  -- 2x1 septiembre"). Se puede crear más de uno por promo (distintos canales).
  CREATE TABLE IF NOT EXISTS promo_links (
    id SERIAL PRIMARY KEY,
    token TEXT UNIQUE NOT NULL,
    promocion_id INTEGER NOT NULL REFERENCES promociones(id) ON DELETE CASCADE,
    etiqueta TEXT,
    activo BOOLEAN NOT NULL DEFAULT TRUE,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  -- Códigos promocionales que tipea el comprador (ver server/codigos-promo.js).
  -- tipo 'items_gratis' = los productos van a $0 y solo se paga el envío;
  -- 'pct' = descuento_pct sobre los productos. max_unidades NULL = sin tope.
  -- Un uso lo ocupa una venta confirmada, o una pendiente de los últimos minutos.
  CREATE TABLE IF NOT EXISTS codigos_promo (
    id SERIAL PRIMARY KEY,
    codigo TEXT UNIQUE NOT NULL,
    etiqueta TEXT,
    tipo TEXT NOT NULL DEFAULT 'items_gratis',
    descuento_pct REAL,
    max_unidades INTEGER,
    usos_max INTEGER NOT NULL DEFAULT 1,
    vence_en TIMESTAMPTZ,
    activo BOOLEAN NOT NULL DEFAULT TRUE,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  ALTER TABLE ventas ADD COLUMN IF NOT EXISTS codigo_promo_id INTEGER REFERENCES codigos_promo(id);
  ALTER TABLE ventas ADD COLUMN IF NOT EXISTS descuento_codigo INTEGER NOT NULL DEFAULT 0;
  -- Limpieza de una iteración anterior (columnas efímeras, nunca tuvieron datos
  -- de valor): el modo de venta ahora es ventas.promocion_id + vendedor_promo_tokens.
  ALTER TABLE vendedores DROP COLUMN IF EXISTS link_token_2x1;
  ALTER TABLE ventas DROP COLUMN IF EXISTS modo_venta;
  -- Canal por el que se emitió cada OTP ('email' | 'whatsapp'). Las filas
  -- previas a este cambio quedan NULL: eran todas por whatsapp.
  ALTER TABLE otp_sessions ADD COLUMN IF NOT EXISTS canal TEXT;
  -- El comprador puede identificarse por email (canal de verificación email),
  -- no solo por whatsapp. Índice para el lookup del login; parcial porque hay
  -- filas históricas con email NULL.
  CREATE INDEX IF NOT EXISTS idx_compradores_email ON compradores(email) WHERE email IS NOT NULL;
  -- Login del comprador: el mail es su identidad, así que es único (sin
  -- distinguir mayúsculas) y se guarda normalizado. Si hubiera duplicados
  -- históricos el índice no se crea y queda un WARNING en el log, en vez de
  -- tirar abajo el arranque del server.
  UPDATE compradores SET email = LOWER(TRIM(email)) WHERE email IS NOT NULL AND email <> LOWER(TRIM(email));
  DO $$ BEGIN
    CREATE UNIQUE INDEX IF NOT EXISTS idx_compradores_email_unico ON compradores (LOWER(email)) WHERE email IS NOT NULL;
  EXCEPTION WHEN unique_violation THEN
    RAISE WARNING 'compradores: hay emails duplicados, no se creó idx_compradores_email_unico';
  END $$;
  -- Contraseña opcional del comprador (se crea desde Mi panel después de entrar
  -- con código). NULL = entra solo con código. email_verificado_en = última vez
  -- que demostró ser dueño del mail (OTP o Google con email_verified).
  ALTER TABLE compradores ADD COLUMN IF NOT EXISTS password_hash TEXT;
  ALTER TABLE compradores ADD COLUMN IF NOT EXISTS password_actualizado_en TIMESTAMPTZ;
  ALTER TABLE compradores ADD COLUMN IF NOT EXISTS email_verificado_en TIMESTAMPTZ;
  -- Intentos fallidos contra cada OTP: al 5º se quema (anti fuerza bruta).
  ALTER TABLE otp_sessions ADD COLUMN IF NOT EXISTS intentos INTEGER NOT NULL DEFAULT 0;
  -- Cómo se abrió cada sesión del comprador ('otp' | 'google' | 'password').
  -- Crear/cambiar la contraseña exige una sesión reciente abierta con otp/google.
  ALTER TABLE sesiones ADD COLUMN IF NOT EXISTS metodo TEXT;
  -- Alias o CVU de Mercado Pago del vendedor, para liquidarle la comisión por
  -- transferencia. Solo dato de contacto de pago — no se valida contra MP.
  ALTER TABLE vendedores ADD COLUMN IF NOT EXISTS alias_mp TEXT;
  -- Liquidación de comisión: número de operación de la transferencia y cuándo
  -- se hizo. Se completan al confirmar la liquidación desde el panel de Admin.
  ALTER TABLE ventas ADD COLUMN IF NOT EXISTS liquidacion_ref TEXT;
  ALTER TABLE ventas ADD COLUMN IF NOT EXISTS liquidada_en TIMESTAMPTZ;

  -- === Comisiones variables por tramos (ver "Comisiones variables - politica"
  -- en el vault NextTap - Knowledge). INERTE hasta que el admin lo active:
  -- mientras comision_modelo.activo = 0 toda la app sigue usando
  -- vendedores.comision_pct como siempre. Al activar se sella activado_en y el
  -- motor (server/comision.js) cuenta días y faltas desde esa fecha. ===
  CREATE TABLE IF NOT EXISTS comision_modelo (
    id INTEGER PRIMARY KEY,
    activo INTEGER NOT NULL DEFAULT 0,
    activado_en DATE
  );
  INSERT INTO comision_modelo (id, activo) VALUES (1, 0) ON CONFLICT (id) DO NOTHING;

  -- Escala marginal de comisión, propia de cada vendedor. 6 filas (orden 1..6)
  -- de menor a mayor: los dos primeros son tramos de "deuda" (desde_u negativo),
  -- el resto es venta normal del día. pct = porcentaje de la venta que se lleva
  -- el vendedor en ese tramo (mismo % para cualquier modelo). hasta_u del último
  -- es un tope alto simbólico.
  CREATE TABLE IF NOT EXISTS vendedor_comision_tramos (
    id SERIAL PRIMARY KEY,
    vendedor_id INTEGER NOT NULL REFERENCES vendedores(id) ON DELETE CASCADE,
    orden INTEGER NOT NULL,
    etiqueta TEXT NOT NULL,
    desde_u INTEGER NOT NULL,
    hasta_u INTEGER NOT NULL,
    pct REAL NOT NULL DEFAULT 50,
    UNIQUE (vendedor_id, orden)
  );
  ALTER TABLE vendedor_comision_tramos ADD COLUMN IF NOT EXISTS pct REAL NOT NULL DEFAULT 50;

  -- Días marcados como ausencia justificada (aviso previo / certificado). La
  -- falta en sí es derivada: día hábil sin ninguna venta confirmada y sin fila
  -- acá. Sábado y domingo nunca son falta.
  CREATE TABLE IF NOT EXISTS vendedor_ausencias (
    id SERIAL PRIMARY KEY,
    vendedor_id INTEGER NOT NULL REFERENCES vendedores(id) ON DELETE CASCADE,
    fecha DATE NOT NULL,
    nota TEXT,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (vendedor_id, fecha)
  );

  -- Liquidaciones del modelo variable: el motor calcula por día, así que el
  -- flag por-venta (ventas.comision_liquidada) no alcanza. Cada fila registra
  -- que se pagó todo hasta hasta_fecha inclusive.
  CREATE TABLE IF NOT EXISTS vendedor_comision_liquidaciones (
    id SERIAL PRIMARY KEY,
    vendedor_id INTEGER NOT NULL REFERENCES vendedores(id) ON DELETE CASCADE,
    hasta_fecha DATE NOT NULL,
    monto REAL NOT NULL,
    ref TEXT NOT NULL,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  -- Parámetros del modelo variable, por vendedor.
  ALTER TABLE vendedores ADD COLUMN IF NOT EXISTS comision_bono_finde REAL NOT NULL DEFAULT 0.10;
  ALTER TABLE vendedores ADD COLUMN IF NOT EXISTS comision_deuda_1d INTEGER NOT NULL DEFAULT 5;
  ALTER TABLE vendedores ADD COLUMN IF NOT EXISTS comision_deuda_2d INTEGER NOT NULL DEFAULT 10;
  ALTER TABLE vendedores ADD COLUMN IF NOT EXISTS comision_deuda_3d INTEGER NOT NULL DEFAULT 15;

  -- === Activación liberada (ver "Activación liberada" en el vault) ===
  -- Permiso para activar un sticker sin pasar por el flujo de venta normal.
  -- gratis = TRUE  -> se activa solo con el email, sin pagar.
  -- gratis = FALSE -> "activación liberada" a secas: se activa pagando por
  --                   Mercado Pago (como un lote especial) pero sobre un chip
  --                   cualquiera, sin OTP, quien lo tiene en la mano.
  -- Mientras haya una fila vigente (usada_en IS NULL, revocada_en IS NULL, sin
  -- vencer), POST /api/activacion/:codigo usa esta vía.
  CREATE TABLE IF NOT EXISTS activaciones_liberadas (
    id SERIAL PRIMARY KEY,
    sticker_id INTEGER NOT NULL REFERENCES stickers(id) ON DELETE CASCADE,
    motivo TEXT,
    destino_tipo TEXT,
    destino_valor TEXT,
    vendedor_id INTEGER REFERENCES vendedores(id),
    expira_en TIMESTAMPTZ,
    creada_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    usada_en TIMESTAMPTZ,
    usada_por_comprador_id INTEGER REFERENCES compradores(id),
    revocada_en TIMESTAMPTZ,
    venta_id INTEGER REFERENCES ventas(id)
  );
  CREATE INDEX IF NOT EXISTS idx_activ_liberada_sticker ON activaciones_liberadas(sticker_id);
  ALTER TABLE activaciones_liberadas ADD COLUMN IF NOT EXISTS gratis BOOLEAN NOT NULL DEFAULT TRUE;

  -- Bitácora de acciones manuales/destructivas del admin sobre un sticker
  -- (liberación, reescritura maestra, revocación, uso de una liberada).
  -- sticker_estados versiona el estado pero no el porqué ni el antes/después.
  CREATE TABLE IF NOT EXISTS sticker_eventos_admin (
    id SERIAL PRIMARY KEY,
    sticker_id INTEGER NOT NULL REFERENCES stickers(id) ON DELETE CASCADE,
    tipo TEXT NOT NULL,
    antes JSONB,
    despues JSONB,
    motivo TEXT,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_sticker_eventos_sticker ON sticker_eventos_admin(sticker_id);

  -- Anulación de una venta (ej. reescritura maestra sobre un chip activo). No se
  -- borra la fila: se marca, conservando historial y plata.
  ALTER TABLE ventas ADD COLUMN IF NOT EXISTS anulada_en TIMESTAMPTZ;
  ALTER TABLE ventas ADD COLUMN IF NOT EXISTS anulada_motivo TEXT;

  -- === Cola de entrega y botón de despacho (ver "Cola de entrega y botón de
  -- despacho" en el vault). Late binding: la unidad física se ata al pedido en
  -- la ENTREGA, no en el pago. Al pagar se reserva una unidad sólo para
  -- descontar stock; en el despacho el vendedor tapea CUALQUIER unidad del combo
  -- y el sistema re-apunta el venta_item a la tapeada (libera la original). ===
  -- Código de retiro: 4 dígitos que el comprador ve en la pantalla de compra
  -- exitosa y le muestra al vendedor. La verificación es siempre server-side
  -- (no hay estado compartido entre el dispositivo del vendedor y el del
  -- comprador). Se genera al confirmarse el pago (webhook).
  ALTER TABLE ventas ADD COLUMN IF NOT EXISTS codigo_retiro TEXT;
  -- Token opaco largo, guardado en el localStorage del comprador y en el link
  -- del mail de confirmación — para "ver mi compra" sin re-verificar.
  ALTER TABLE ventas ADD COLUMN IF NOT EXISTS token_comprador TEXT;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_ventas_token_comprador ON ventas(token_comprador) WHERE token_comprador IS NOT NULL;
  -- Estado de entrega presencial de la venta:
  --   pendiente  -> pagada, esperando en la cola del combo
  --   entregado  -> el vendedor despachó todas sus unidades
  --   ausente    -> se llamó al comprador y no apareció; vuelve al fondo de la cola
  -- Online con envío no usa esto (queda NULL).
  ALTER TABLE ventas ADD COLUMN IF NOT EXISTS retiro_estado TEXT;
  -- Momento en que el código de retiro deja de ser válido (no-show). Al vencer,
  -- el pedido pasa a 'ausente' y se recalcula al fondo de la cola.
  ALTER TABLE ventas ADD COLUMN IF NOT EXISTS retiro_expira_en TIMESTAMPTZ;
  ALTER TABLE ventas ADD COLUMN IF NOT EXISTS entregada_en TIMESTAMPTZ;
  ALTER TABLE ventas ADD COLUMN IF NOT EXISTS entregada_por_vendedor_id INTEGER REFERENCES vendedores(id);
  -- Cuándo el comprador llamó "ausente" volvió a la cola (para el orden FIFO:
  -- un pedido que volvió va detrás de los que nunca faltaron). NULL = nunca faltó.
  ALTER TABLE ventas ADD COLUMN IF NOT EXISTS reencolada_en TIMESTAMPTZ;
  -- Marca de despacho por item: qué unidad se entregó y cuándo. El venta_item
  -- puede terminar apuntando a un sticker distinto del reservado en el pago.
  ALTER TABLE venta_items ADD COLUMN IF NOT EXISTS entregado_en TIMESTAMPTZ;
  ALTER TABLE venta_items ADD COLUMN IF NOT EXISTS sticker_reservado_id INTEGER REFERENCES stickers(id);

  -- === Envío a domicilio (compra online) — ver "Envio a domicilio - Correo
  -- Argentino via Enviopack" en el vault. Una venta online con envío tiene una
  -- fila acá (1:1 con ventas). La venta presencial (retiro_estado != NULL) no. ===
  CREATE TABLE IF NOT EXISTS venta_envios (
    id SERIAL PRIMARY KEY,
    venta_id INTEGER NOT NULL UNIQUE REFERENCES ventas(id),
    -- 'domicilio' por ahora (envío a sucursal queda para una iteración futura).
    modo TEXT NOT NULL DEFAULT 'domicilio',
    -- pendiente_pago -> por_despachar -> despachado. 'error_enviopack' si la
    -- creación del envío en Enviopack falló tras el pago (se reintenta a mano).
    estado TEXT NOT NULL DEFAULT 'pendiente_pago',
    costo REAL NOT NULL,
    servicio TEXT,                         -- servicio Enviopack cotizado ('N' clásico)
    -- destinatario
    dest_nombre TEXT NOT NULL,
    dest_telefono TEXT NOT NULL,
    -- domicilio
    calle TEXT NOT NULL,
    numero TEXT NOT NULL,
    piso TEXT,
    depto TEXT,
    referencia TEXT,
    localidad TEXT NOT NULL,
    provincia TEXT NOT NULL,               -- ID ISO 3166-2:AR ('AR-B', 'AR-C', ...)
    cp TEXT NOT NULL,
    -- enviopack
    enviopack_id TEXT,
    tracking_numero TEXT,
    enviopack_error TEXT,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    despachado_en TIMESTAMPTZ
  );
  CREATE INDEX IF NOT EXISTS idx_venta_envios_estado ON venta_envios(estado);

  -- === Entrega propia (envío gratis que lleva el dueño en mano) — ver
  -- server/entrega-propia.js. venta_envios.modo = 'entrega_propia' (costo 0,
  -- sin Enviopack). Estados: pendiente_pago -> a_coordinar -> coordinado ->
  -- en_camino -> entregado | no_estaba -> (reactivado por Correo) ... ===
  ALTER TABLE venta_envios ADD COLUMN IF NOT EXISTS zona TEXT;
  -- Plazo prometido al comprador (7 días hábiles desde que se acredita el pago).
  ALTER TABLE venta_envios ADD COLUMN IF NOT EXISTS fecha_limite DATE;
  -- Evidencia de que el comprador aceptó, antes de pagar, que si no hay nadie
  -- en el único intento de entrega, el reenvío por Correo corre por su cuenta.
  ALTER TABLE venta_envios ADD COLUMN IF NOT EXISTS acepta_reenvio_en TIMESTAMPTZ;
  ALTER TABLE venta_envios ADD COLUMN IF NOT EXISTS acepta_reenvio_version TEXT;
  -- Coordinación: el comprador entra con un link secreto (/entrega.html?t=<token>)
  -- y elige día y franja entre hoy y la fecha límite, o pide Correo.
  ALTER TABLE venta_envios ADD COLUMN IF NOT EXISTS token TEXT;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_venta_envios_token ON venta_envios(token) WHERE token IS NOT NULL;
  ALTER TABLE venta_envios ADD COLUMN IF NOT EXISTS entrega_fecha DATE;
  ALTER TABLE venta_envios ADD COLUMN IF NOT EXISTS entrega_franja TEXT;
  ALTER TABLE venta_envios ADD COLUMN IF NOT EXISTS entrega_elegida_en TIMESTAMPTZ;
  ALTER TABLE venta_envios ADD COLUMN IF NOT EXISTS pidio_correo_en TIMESTAMPTZ;
  -- Seguimiento de la entrega en mano: cuándo se avisó la salida, cuándo se
  -- entregó, cuándo no había nadie. reenvio_costo = lo que costó el reenvío por
  -- Enviopack (que se le cobra al comprador aparte).
  ALTER TABLE venta_envios ADD COLUMN IF NOT EXISTS salida_en TIMESTAMPTZ;
  ALTER TABLE venta_envios ADD COLUMN IF NOT EXISTS entregado_en TIMESTAMPTZ;
  ALTER TABLE venta_envios ADD COLUMN IF NOT EXISTS no_estaba_en TIMESTAMPTZ;
  ALTER TABLE venta_envios ADD COLUMN IF NOT EXISTS reenvio_costo REAL;
  -- Depósito de 30 días tras "no estaba": recordatorios a los 7 y 20 días
  -- (una sola vez cada uno) y vencimiento a los 30 (estado 'vencido').
  ALTER TABLE venta_envios ADD COLUMN IF NOT EXISTS recordatorio7_en TIMESTAMPTZ;
  ALTER TABLE venta_envios ADD COLUMN IF NOT EXISTS recordatorio20_en TIMESTAMPTZ;
  ALTER TABLE venta_envios ADD COLUMN IF NOT EXISTS vencido_en TIMESTAMPTZ;

  -- Zonas con envío gratis por entrega propia. Rangos de CP (4 dígitos) por
  -- provincia (id de Enviopack: 'C' = CABA, 'B' = Buenos Aires). Se edita acá
  -- (o desde el admin cuando exista la pantalla) sin tocar código.
  CREATE TABLE IF NOT EXISTS envio_zonas_gratis (
    id SERIAL PRIMARY KEY,
    zona TEXT NOT NULL,
    provincia TEXT NOT NULL,
    cp_desde INTEGER NOT NULL,
    cp_hasta INTEGER NOT NULL,
    activo BOOLEAN NOT NULL DEFAULT TRUE,
    nota TEXT,
    UNIQUE (zona, provincia, cp_desde, cp_hasta)
  );
  INSERT INTO envio_zonas_gratis (zona, provincia, cp_desde, cp_hasta, nota) VALUES
    ('Capital Federal', 'C', 1000, 1440, 'CPs de CABA; revisar el borde 1440'),
    ('Lanús', 'B', 1822, 1826, 'Valentín Alsina 1822, Gerli 1823, Lanús 1824, Monte Chingolo 1825, Remedios de Escalada 1826'),
    ('Avellaneda', 'B', 1868, 1875, 'Piñeyro 1868, Gerli 1869, Avellaneda 1870, Dock Sud 1871, Sarandí 1872, Wilde 1875; 1873 y 1874 sin confirmar al 100%'),
    ('Lomas de Zamora', 'B', 1828, 1828, 'Banfield'),
    ('Lomas de Zamora', 'B', 1832, 1832, 'Lomas de Zamora'),
    ('Lomas de Zamora', 'B', 1834, 1836, 'Temperley 1834, Turdera 1835, Llavallol 1836; Budge, Fiorito y otras sin CP confirmado')
  ON CONFLICT DO NOTHING;

  -- === Meta Conversions API (CAPI) — dedup server-side del Purchase que ya
  -- manda el pixel del navegador. El webhook de Mercado Pago (que dispara el
  -- Purchase real) no tiene contexto del browser del comprador, así que estos
  -- datos se capturan una sola vez, al crear la venta (POST /api/ventas, ahí sí
  -- hay un request real del comprador), y quedan guardados para cuando el
  -- webhook los necesite. Todo nullable: sin esto el CAPI manda el evento con
  -- peor calidad de matching en vez de no mandarlo. ===
  ALTER TABLE ventas ADD COLUMN IF NOT EXISTS fbp TEXT;
  ALTER TABLE ventas ADD COLUMN IF NOT EXISTS fbc TEXT;
  ALTER TABLE ventas ADD COLUMN IF NOT EXISTS client_ip TEXT;
  ALTER TABLE ventas ADD COLUMN IF NOT EXISTS client_ua TEXT;

  -- Post Affiliate Pro (ver server/pap.js): visitorId del clic de afiliado,
  -- capturado al crear la venta y mandado a sale.php cuando se confirma el pago.
  ALTER TABLE ventas ADD COLUMN IF NOT EXISTS pap_visitor_id TEXT;
  -- Google Analytics (gtag) del comprador, para atribuir el purchase que
  -- manda el webhook por Measurement Protocol (ver server/ga4.js).
  ALTER TABLE ventas ADD COLUMN IF NOT EXISTS ga_client_id TEXT;
  ALTER TABLE ventas ADD COLUMN IF NOT EXISTS ga_session_id TEXT;

  -- Alerta al admin "no llegó el pago" (ver avisarPagosQueNoLlegaron en
  -- index.js): cuándo se mandó, para avisar una sola vez por venta.
  ALTER TABLE ventas ADD COLUMN IF NOT EXISTS aviso_admin_sin_pago_en TIMESTAMPTZ;

  -- === Registro de visitas (ver server/tracking.js). Todo anónimo: no hay
  -- nombre ni contacto, solo lo que el navegador manda en cada request.
  -- visitante_id es un id random guardado en el propio navegador (cookie en el
  -- tap, localStorage en la landing) — sirve para contar repetidos, no identifica
  -- a nadie. es_bot marca las previsualizaciones de link (WhatsApp, Facebook,
  -- Google...) para poder excluirlas de las métricas sin perder el dato. ===

  -- Un toque (o apertura del link) de un sticker: /v/:codigo.
  CREATE TABLE IF NOT EXISTS taps (
    id SERIAL PRIMARY KEY,
    sticker_id INTEGER REFERENCES stickers(id) ON DELETE SET NULL,
    codigo TEXT NOT NULL,                  -- tal como vino en la URL (puede no existir)
    -- destino | app | landing | activacion | no_activado | sin_destino | desconocido
    resultado TEXT NOT NULL,
    destino_tipo TEXT,
    visitante_id TEXT,
    primera_vez BOOLEAN,                   -- primera vez que este navegador toca este sticker
    ip TEXT,
    pais TEXT,
    region TEXT,
    ciudad TEXT,
    user_agent TEXT,
    dispositivo TEXT,                      -- ios | android | desktop | otro
    app_origen TEXT,                       -- instagram | facebook | whatsapp | tiktok | ... | NULL
    idioma TEXT,
    referer TEXT,
    es_bot BOOLEAN NOT NULL DEFAULT FALSE,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_taps_sticker ON taps(sticker_id, creado_en);
  CREATE INDEX IF NOT EXISTS idx_taps_creado ON taps(creado_en);
  CREATE INDEX IF NOT EXISTS idx_taps_visitante ON taps(visitante_id, codigo);

  -- Una página vista de la landing (beacon desde el navegador, POST /api/visitas).
  CREATE TABLE IF NOT EXISTS visitas (
    id SERIAL PRIMARY KEY,
    visitante_id TEXT,
    primera_vez BOOLEAN,
    pagina TEXT NOT NULL,
    utm_source TEXT,
    utm_medium TEXT,
    utm_campaign TEXT,
    utm_content TEXT,
    utm_term TEXT,
    vendedor_token TEXT,                   -- ?v= / ?ref= del link de un vendedor
    referer TEXT,                          -- document.referrer (más fiel que el header)
    ip TEXT,
    pais TEXT,
    region TEXT,
    ciudad TEXT,
    user_agent TEXT,
    dispositivo TEXT,
    app_origen TEXT,
    idioma TEXT,
    pantalla TEXT,                         -- '390x844'
    zona_horaria TEXT,
    es_bot BOOLEAN NOT NULL DEFAULT FALSE,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_visitas_creado ON visitas(creado_en);
  CREATE INDEX IF NOT EXISTS idx_visitas_visitante ON visitas(visitante_id);
  -- Señales del navegador que se leen por JS sin pedir permiso. huella = hash
  -- de todas ellas + user-agent: agrupa dispositivos "iguales" aunque borren
  -- la cookie (no es único — dos iPhone del mismo modelo dan la misma huella).
  ALTER TABLE visitas ADD COLUMN IF NOT EXISTS sesion_id TEXT;       -- una pestaña/visita (sessionStorage)
  ALTER TABLE visitas ADD COLUMN IF NOT EXISTS pixel_ratio REAL;
  ALTER TABLE visitas ADD COLUMN IF NOT EXISTS modo_oscuro BOOLEAN;
  ALTER TABLE visitas ADD COLUMN IF NOT EXISTS tactil BOOLEAN;
  ALTER TABLE visitas ADD COLUMN IF NOT EXISTS nucleos INTEGER;       -- navigator.hardwareConcurrency
  ALTER TABLE visitas ADD COLUMN IF NOT EXISTS memoria_gb REAL;       -- navigator.deviceMemory (solo Chrome/Android, redondeado)
  ALTER TABLE visitas ADD COLUMN IF NOT EXISTS conexion TEXT;         -- 4g/3g/... (solo Chrome/Android)
  ALTER TABLE visitas ADD COLUMN IF NOT EXISTS ahorro_datos BOOLEAN;
  ALTER TABLE visitas ADD COLUMN IF NOT EXISTS huella TEXT;
  CREATE INDEX IF NOT EXISTS idx_visitas_huella ON visitas(huella);

  -- Recorrido dentro de la landing: pasos del wizard, abandono, pago iniciado.
  -- La compra confirmada no se loguea acá: sale de ventas.visitante_id + estado_pago.
  CREATE TABLE IF NOT EXISTS eventos (
    id SERIAL PRIMARY KEY,
    visitante_id TEXT,
    sesion_id TEXT,
    nombre TEXT NOT NULL,
    pagina TEXT,
    datos JSONB,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_eventos_visitante ON eventos(visitante_id, creado_en);
  CREATE INDEX IF NOT EXISTS idx_eventos_nombre ON eventos(nombre, creado_en);

  -- Qué visitante (cookie nt_vid) hizo la compra: une el recorrido anónimo
  -- (visitas, eventos, UTM) con la venta.
  ALTER TABLE ventas ADD COLUMN IF NOT EXISTS visitante_id TEXT;

  -- Aceptación de TyC: se registra una por venta (la tabla nació por sticker,
  -- pero en la compra online el sticker todavía no está atado al comprador).
  ALTER TABLE aceptaciones_tyc ADD COLUMN IF NOT EXISTS venta_id INTEGER REFERENCES ventas(id) ON DELETE CASCADE;
  ALTER TABLE aceptaciones_tyc ADD COLUMN IF NOT EXISTS contexto TEXT;
`);

// Backfill: todo vendedor que no tenga link_token (altas previas a este
// cambio) recibe uno random antes de crear el índice único de abajo.
const vendedoresSinToken = (
  await db.execute('SELECT id FROM vendedores WHERE link_token IS NULL')
).rows;
for (const v of vendedoresSinToken) {
  await db.execute({
    sql: 'UPDATE vendedores SET link_token = ? WHERE id = ?',
    args: [randomBytes(6).toString('hex'), v.id],
  });
}

await db.executeMultiple(`
  CREATE UNIQUE INDEX IF NOT EXISTS idx_vendedores_link_token ON vendedores(link_token);
`);

// Seed de las promos base. Idempotente (ON CONFLICT sobre el slug) — editar
// montos/porcentajes después se hace desde la base, no acá.
await db.executeMultiple(`
  INSERT INTO promociones (slug, nombre, unidades_pack, modo_precio, descuento_pct)
  VALUES
    ('2x1', '2x1', 2, 'pct_lista', 50),
    ('2x30', '2 x 30k', 2, 'monto_fijo', NULL)
  ON CONFLICT (slug) DO NOTHING;

  INSERT INTO promocion_montos (promocion_id, modelo, monto_pack)
  SELECT p.id, 'llavero', 30000 FROM promociones p WHERE p.slug = '2x30'
  ON CONFLICT (promocion_id, modelo) DO NOTHING;
`);

// Backfill de tokens: un token por cada (vendedor, promo activa) que todavía
// no lo tenga. Corre también cuando se agrega una promo nueva o un vendedor
// nuevo (el alta de vendedor además lo hace en el endpoint, para no depender
// de un reinicio).
const paresSinToken = (
  await db.execute(`
    SELECT v.id AS vendedor_id, p.id AS promocion_id
    FROM vendedores v CROSS JOIN promociones p
    WHERE p.activa
      AND NOT EXISTS (
        SELECT 1 FROM vendedor_promo_tokens t
        WHERE t.vendedor_id = v.id AND t.promocion_id = p.id
      )
  `)
).rows;
for (const par of paresSinToken) {
  await db.execute({
    sql: 'INSERT INTO vendedor_promo_tokens (vendedor_id, promocion_id, token) VALUES (?, ?, ?)',
    args: [par.vendedor_id, par.promocion_id, randomBytes(6).toString('hex')],
  });
}

// Escala de comisión variable por vendedor: los 6 tramos por defecto (valores
// del simulador "Comisiones variables" del vault) para todo vendedor que aún no
// los tenga. Idempotente; el alta de vendedor también los crea en su endpoint.
// pct = % de la venta que se lleva el vendedor en ese tramo (mismo % para
// cualquier modelo). Pasos de 10 puntos alrededor de la Base (50%).
export const TRAMOS_COMISION_DEFAULT = [
  { orden: 1, etiqueta: '-2', desde_u: -10, hasta_u: -5, pct: 30 },
  { orden: 2, etiqueta: '-1', desde_u: -5, hasta_u: 0, pct: 40 },
  { orden: 3, etiqueta: 'Base', desde_u: 0, hasta_u: 20, pct: 50 },
  { orden: 4, etiqueta: '2', desde_u: 20, hasta_u: 30, pct: 60 },
  { orden: 5, etiqueta: '3', desde_u: 30, hasta_u: 40, pct: 70 },
  { orden: 6, etiqueta: '4', desde_u: 40, hasta_u: 999, pct: 80 },
];

// Migración: los tramos pasaron de "$ fijo por unidad" (monto_unidad) a "% de la
// venta" (pct). Si la columna vieja todavía existe, se limpian los tramos y se
// re-siembran con la escala nueva (el modelo está inactivo, no hay datos en juego).
const tramosTenianMontoUnidad = (
  await db.execute(
    `SELECT 1 FROM information_schema.columns
      WHERE table_name = 'vendedor_comision_tramos' AND column_name = 'monto_unidad'`
  )
).rows.length;
if (tramosTenianMontoUnidad) {
  await db.executeMultiple(`
    DELETE FROM vendedor_comision_tramos;
    ALTER TABLE vendedor_comision_tramos DROP COLUMN IF EXISTS monto_unidad;
  `);
  console.log('[migración comisión] tramos: $ por unidad → % de la venta (re-sembrados).');
}

export async function asegurarTramosComision(vendedorId) {
  const yaTiene = (
    await db.execute({
      sql: 'SELECT 1 FROM vendedor_comision_tramos WHERE vendedor_id = ? LIMIT 1',
      args: [vendedorId],
    })
  ).rows.length;
  if (yaTiene) return;
  for (const t of TRAMOS_COMISION_DEFAULT) {
    await db.execute({
      sql: `INSERT INTO vendedor_comision_tramos (vendedor_id, orden, etiqueta, desde_u, hasta_u, pct)
            VALUES (?, ?, ?, ?, ?, ?)`,
      args: [vendedorId, t.orden, t.etiqueta, t.desde_u, t.hasta_u, t.pct],
    });
  }
}

const vendedoresSinTramos = (
  await db.execute(
    `SELECT id FROM vendedores v
     WHERE NOT EXISTS (SELECT 1 FROM vendedor_comision_tramos t WHERE t.vendedor_id = v.id)`
  )
).rows;
for (const v of vendedoresSinTramos) {
  await asegurarTramosComision(v.id);
}

// Migración de datos: si `stickers` todavía tiene las columnas viejas
// (mutables) de una versión pre-SCD, movemos el estado actual de cada fila a
// sticker_estados antes de eliminarlas — así no se pierde el inventario ya
// cargado en producción al pasar al modelo versionado.
const columnasViejas = (
  await db.execute(
    `SELECT column_name FROM information_schema.columns
     WHERE table_name = 'stickers' AND column_name IN ('estado', 'modelo', 'funcion', 'vendedor_id', 'comprador_id')`
  )
).rows.map((r) => r.column_name);

if (columnasViejas.length > 0) {
  const filas = (
    await db.execute(
      'SELECT id, comprador_id, vendedor_id, estado, modelo, funcion FROM stickers ORDER BY id'
    )
  ).rows;
  for (const s of filas) {
    const etapa = s.comprador_id ? 'vendido' : s.vendedor_id ? 'en_vendedor' : s.modelo ? 'con_modelo' : 'en_lote';
    await db.execute({
      sql: `INSERT INTO sticker_estados (sticker_id, etapa, modelo, funcion, vendedor_id, comprador_id, estado)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      args: [s.id, etapa, s.modelo, s.funcion, s.vendedor_id, s.comprador_id, s.estado || 'en_stock'],
    });
  }
  await db.executeMultiple(`
    ALTER TABLE stickers DROP COLUMN IF EXISTS comprador_id;
    ALTER TABLE stickers DROP COLUMN IF EXISTS vendedor_id;
    ALTER TABLE stickers DROP COLUMN IF EXISTS estado;
    ALTER TABLE stickers DROP COLUMN IF EXISTS modelo;
    ALTER TABLE stickers DROP COLUMN IF EXISTS funcion;
  `);
  console.log(`[migración SCD] ${filas.length} sticker(s) migrados de columnas mutables a sticker_estados.`);
}

// Migración de datos: `precios` pasó de un valor por función+modelo a un
// valor único por modelo — si la tabla todavía tiene la columna `funcion`,
// colapsamos a una fila por modelo (privilegiando el precio de whatsapp, que
// hoy siempre coincide con el resto) antes de tirar la columna vieja.
const preciosConFuncion = (
  await db.execute(
    `SELECT column_name FROM information_schema.columns WHERE table_name = 'precios' AND column_name = 'funcion'`
  )
).rows;
if (preciosConFuncion.length > 0) {
  const filas = (
    await db.execute(`SELECT DISTINCT ON (modelo) modelo, precio FROM precios ORDER BY modelo, (funcion = 'whatsapp') DESC`)
  ).rows;
  await db.executeMultiple('CREATE TABLE IF NOT EXISTS tmp_precios_migracion (modelo TEXT PRIMARY KEY, precio REAL NOT NULL);');
  for (const f of filas) {
    await db.execute({
      sql: 'INSERT INTO tmp_precios_migracion (modelo, precio) VALUES (?, ?) ON CONFLICT (modelo) DO NOTHING RETURNING modelo',
      args: [f.modelo, f.precio],
    });
  }
  await db.executeMultiple('DROP TABLE precios; ALTER TABLE tmp_precios_migracion RENAME TO precios;');
  console.log(`[migración precios] tabla precios pasó de función+modelo a un precio único por modelo (${filas.length} modelos).`);
}

// Vista de lectura: expone el estado ACTUAL de cada sticker (identidad +
// última fila vigente de sticker_estados) con los mismos nombres de columna
// que tenía la tabla `stickers` antes de la migración — así casi todo el
// backend sigue leyendo con un SELECT normal, solo escribe distinto.
// protegido_en va al final del SELECT a propósito: CREATE OR REPLACE VIEW en
// Postgres no permite reordenar/insertar columnas en el medio de una vista ya
// existente, solo agregar al final (si no, tira "cannot change name of view
// column" contra la posición que ocupaba antes creado_en).
await db.executeMultiple(`
  CREATE OR REPLACE VIEW stickers_actual AS
  SELECT st.id, st.codigo_publico, st.uid_nfc, st.lote_id, st.creado_en,
         se.etapa, se.modelo, se.funcion, se.vendedor_id, se.comprador_id, se.estado, se.vigente_desde,
         st.protegido_en
  FROM stickers st
  JOIN sticker_estados se ON se.sticker_id = st.id AND se.vigente_hasta IS NULL;
`);

// Precarga un precio por modelo — el admin lo puede editar después desde el panel.
const PRECIOS_DEFAULT_POR_MODELO = { llavero: 8500, tarjeta: 7500, placa: 11000, suelto: 4500 };
const preciosExistentes = (await db.execute('SELECT COUNT(*) AS n FROM precios')).rows[0].n;
if (Number(preciosExistentes) === 0) {
  for (const [modelo, precio] of Object.entries(PRECIOS_DEFAULT_POR_MODELO)) {
    await db.execute({ sql: 'INSERT INTO precios (modelo, precio) VALUES (?, ?)', args: [modelo, precio] });
  }
}
