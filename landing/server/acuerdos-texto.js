// Texto del acuerdo con minoristas (consignación de llaveros + kit exhibidor en
// comodato + anticipo a cuenta). Función pura: dado un set de parámetros y los
// datos del comercio devuelve el texto exacto que se firma.
//
// Los parámetros se congelan en la fila del acuerdo cuando el admin genera el
// link (acuerdos.params_json); cambiar los DEFAULTS después NO toca acuerdos ya
// creados. Si cambia el texto de las cláusulas, subir ACUERDO_TEXTO_VERSION: la
// firma guarda la versión, el texto completo renderizado y su hash.

import { createHash } from 'node:crypto';

// v2: cláusula 11 (confidencialidad, no copia y exclusividad).
// v3: con penalidad, la cláusula 11 deja asentado el reconocimiento del daño.
// v4: día de cobro explícito (fecha de entrega + plazo), visita al local, mora automática y disposiciones generales.
// v5: llaveros entregados al firmar y pendientes de entrega (dentro de N días de la primera entrega; un solo día de cobro).
// v6: quién firma (razón social, carácter, CUIT), muestras con datos del comercio, exclusividad en todos sus locales y aval personal.
export const ACUERDO_TEXTO_VERSION = 6;

// Valores por defecto — todo lo que el admin puede cambiar por comercio.
// Los valores de reposición no tienen default a propósito (no hay dato): el
// admin tiene que cargarlos antes de generar el link.
export const PARAMS_DEFAULT = {
  precioRendicion: 8000,
  precioSugeridoDesde: 20000,
  precioSugeridoHasta: 25000,
  plazoDias: 60,
  fechaEntrega: null, // 'YYYY-MM-DD' opcional: con ella el contrato dice el día exacto de cobro
  unidIg: 10,
  unidWpp: 10,
  unidAlias: 0, // llaveros de datos de transferencia (alias/CBU); 0 = el lote no los incluye
  // Pendientes de entrega: se entregan después de la primera entrega, dentro de diasEntregaPendiente días.
  pendIg: 0,
  pendWpp: 0,
  pendAlias: 0,
  diasEntregaPendiente: 10,
  muestras: 3,
  muestrasDetalle: '1 de Instagram, 1 de WhatsApp y 1 de Datos de transferencia',
  anticipo: 50000,
  anticipoReembolsable: true,
  tasaMoraMensual: 2,
  diasReclamoFabrica: 7,
  preavisoDias: 15,
  valorReposicionStand: null,
  valorReposicionMuestra: null,
  jurisdiccion: 'CABA',
  confidencialidadMeses: 24,
  noCompetenciaMeses: 12,
  penalidad: 10000000, // multa por copiar o competir; poné 0 para no pedirla
  avalPersonal: true, // quien firma se obliga también a título personal (solidario)
  exclusividadVenta: true,
};

const NUM = ['precioRendicion', 'precioSugeridoDesde', 'precioSugeridoHasta', 'plazoDias', 'unidIg', 'unidWpp', 'unidAlias', 'pendIg', 'pendWpp', 'pendAlias', 'diasEntregaPendiente',
  'muestras', 'anticipo', 'tasaMoraMensual', 'diasReclamoFabrica', 'preavisoDias', 'valorReposicionStand',
  'valorReposicionMuestra', 'confidencialidadMeses', 'noCompetenciaMeses', 'penalidad'];

// Mezcla lo que mandó el admin con los defaults y valida. Devuelve { params } o { error }.
export function normalizarParams(entrada = {}) {
  const p = { ...PARAMS_DEFAULT };
  for (const k of Object.keys(PARAMS_DEFAULT)) {
    if (entrada[k] === undefined || entrada[k] === null || entrada[k] === '') continue;
    p[k] = entrada[k];
  }
  for (const k of NUM) {
    if (p[k] === null) continue;
    const n = Number(p[k]);
    if (!Number.isFinite(n) || n < 0) return { error: `El valor de "${k}" no es un número válido.` };
    p[k] = n;
  }
  p.anticipoReembolsable = p.anticipoReembolsable === true || p.anticipoReembolsable === 'true' || p.anticipoReembolsable === 1;
  p.avalPersonal = !(p.avalPersonal === false || p.avalPersonal === 'false' || p.avalPersonal === 0);
  p.exclusividadVenta = !(p.exclusividadVenta === false || p.exclusividadVenta === 'false' || p.exclusividadVenta === 0);
  if (p.penalidad === 0) p.penalidad = null;
  p.muestrasDetalle = String(p.muestrasDetalle || '').trim().slice(0, 300);
  if (p.fechaEntrega !== null && p.fechaEntrega !== undefined) {
    const f = String(p.fechaEntrega).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f) || sumarDias(f, 0) !== f) return { error: 'La fecha de entrega no es válida.' };
    p.fechaEntrega = f;
  }
  p.jurisdiccion = String(p.jurisdiccion || '').trim().slice(0, 80) || PARAMS_DEFAULT.jurisdiccion;
  if (!(p.precioRendicion > 0)) return { error: 'El precio de rendición tiene que ser mayor a 0.' };
  if (!(p.plazoDias >= 1)) return { error: 'El plazo de rendición tiene que ser de al menos 1 día.' };
  if (unidadesEntregadas(p) < 1) return { error: 'El lote tiene que tener al menos una unidad para entregar al firmar.' };
  if (unidadesPendientes(p) > 0 && !(p.diasEntregaPendiente >= 1))
    return { error: 'Poné en cuántos días entregás los llaveros pendientes.' };
  if (p.valorReposicionStand === null || !(p.valorReposicionStand > 0))
    return { error: 'Cargá el valor de reposición del stand.' };
  if (p.muestras > 0 && (p.valorReposicionMuestra === null || !(p.valorReposicionMuestra > 0)))
    return { error: 'Cargá el valor de reposición de cada muestra.' };
  return { params: p };
}

// Fechas en texto ("martes 20 de enero de 2027") sin depender de la zona horaria.
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

// iso = 'YYYY-MM-DD'. Devuelve otro iso, n días después (n puede ser 0).
export function sumarDias(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function fechaLarga(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return `${DIAS[dt.getUTCDay()]} ${d} de ${MESES[m - 1]} de ${y}`;
}

export const pesos = (n) => `$${Number(n || 0).toLocaleString('es-AR', { maximumFractionDigits: 2 })}`;

// Entregados al firmar / pendientes de entrega / total del lote. Los campos nuevos pueden no existir en
// acuerdos creados antes de sumarlos (params congelados): ahí valen 0.
export const unidadesEntregadas = (p) => (p.unidIg || 0) + (p.unidWpp || 0) + (p.unidAlias || 0);
export const unidadesPendientes = (p) => (p.pendIg || 0) + (p.pendWpp || 0) + (p.pendAlias || 0);
export const unidadesTotales = (p) => unidadesEntregadas(p) + unidadesPendientes(p);

const listaTipos = (ig, wpp, alias) =>
  [ig ? `${ig} de Instagram` : null, wpp ? `${wpp} de WhatsApp` : null, alias ? `${alias} de Datos de transferencia` : null]
    .filter(Boolean).join(', ').replace(/, ([^,]*)$/, ' y $1');

// Texto completo. `comercio`: { nombre, documento, domicilio, local } (los dos
// últimos pueden venir vacíos en la vista previa, antes de que los complete).
export function armarContrato(params, comercio = {}) {
  const p = params;
  const entregadas = unidadesEntregadas(p);
  const pend = unidadesPendientes(p);
  const total = entregadas + pend;
  const maxLote = total * p.precioRendicion;
  const detalleLote = listaTipos(p.unidIg, p.unidWpp, p.unidAlias); // lo que se entrega al firmar
  const detallePend = listaTipos(p.pendIg, p.pendWpp, p.pendAlias); // lo que queda pendiente
  const muestras = p.muestras > 0
    ? `${p.muestras} llaveros de muestra${p.muestrasDetalle ? ` (${p.muestrasDetalle})` : ''}`
    : 'sin llaveros de muestra';
  const fechaCobro = p.fechaEntrega ? sumarDias(p.fechaEntrega, p.plazoDias) : null;
  const lugarCobro = comercio.domicilio ? ` (${comercio.domicilio})` : '';
  const medio = comercio.canal === 'whatsapp' ? 'El número de WhatsApp verificado' : 'El mail verificado';
  // Quien firma y a nombre de quién: nombre, documento, carácter (titular o representante), negocio y domicilio.
  const negocio = comercio.razonSocial
    ? `${comercio.caracter === 'representante' ? 'en representación de' : 'titular de'} «${comercio.razonSocial}»${comercio.cuitNegocio ? ` (CUIT ${comercio.cuitNegocio})` : ''}`
    : '';
  const quien = comercio.nombre
    ? `${comercio.nombre}${comercio.documento ? `, DNI/CUIT ${comercio.documento}` : ''}${negocio ? `, ${negocio}` : ''}${comercio.domicilio ? `, con domicilio en ${comercio.domicilio}` : ''}`
    : '[nombre, DNI/CUIT, negocio y domicilio del Comercio]';
  const datosMuestras = p.muestras > 0 && /whatsapp|transferencia/i.test(p.muestrasDetalle || '');

  const resumen = [
    `Recibís ${entregadas} llaveros en consignación (${detalleLote}), un stand exhibidor y ${muestras}.${
      pend > 0 ? ` Te quedan por entregar ${pend} más (${detallePend}), dentro de los ${p.diasEntregaPendiente} días de la primera entrega.` : ''
    }`,
    `Por cada llavero que vendas le debés a NextTap ${pesos(p.precioRendicion)}. El precio al público lo ponés vos (sugerido ${pesos(p.precioSugeridoDesde)} a ${pesos(p.precioSugeridoHasta)}).`,
    `Pagás un anticipo de ${pesos(p.anticipo)} ahora; se descuenta de lo que debas al rendir.`,
    fechaCobro
      ? `Entrega prevista: ${fechaLarga(p.fechaEntrega)}. El día de cobro es el ${fechaLarga(fechaCobro)} (a los ${p.plazoDias} días): NextTap pasa por tu local a cobrar lo vendido y a retirar lo que no vendiste.`
      : `Tenés ${p.plazoDias} días desde la entrega para rendir. El día exacto de cobro (entrega + ${p.plazoDias} días) queda escrito en la constancia de recepción, y NextTap pasa por tu local a cobrar lo vendido y a retirar lo que no vendiste.`,
    `Los llaveros que no devuelvas, devuelvas activados o devuelvas dañados se pagan como vendidos (${pesos(p.precioRendicion)} c/u).`,
    `NextTap es un desarrollo propio: no podés copiarlo ni desarrollar o participar en un producto equivalente${p.exclusividadVenta ? ', ni vender equivalentes de otras marcas,' : ''} en ninguno de tus locales ni de los negocios vinculados, durante el acuerdo y ${p.noCompetenciaMeses} meses después (cláusula 11).${p.avalPersonal ? ' Firmás también a título personal por lo que el comercio deba (cláusula 13).' : ''}`,
  ];

  const clausulas = [
    {
      titulo: '1. Partes y notificaciones',
      texto: `NextTap, representada por su titular, y ${quien} (en adelante, "el Comercio", que incluye el negocio y a quien lo firma). ${medio} por el Comercio al firmar es su domicilio electrónico: todas las notificaciones se consideran válidas enviadas allí.`,
    },
    {
      titulo: '2. Objeto',
      texto: `NextTap entrega al Comercio, según el Anexo, un lote de llaveros NFC en consignación y un kit exhibidor en comodato. El Comercio actúa por cuenta propia e independiente: no hay relación laboral ni sociedad entre las partes. La exclusividad se rige por la cláusula 11.`,
    },
    {
      titulo: '3. Anticipo a cuenta',
      texto: `El Comercio paga ${pesos(p.anticipo)} como anticipo a cuenta de lo que deba por llaveros vendidos. El acuerdo entra en vigencia y se entrega el lote cuando el pago se acredita. En cada rendición el anticipo se descuenta de lo adeudado. ${
        p.anticipoReembolsable
          ? 'Si al terminar la relación queda saldo a favor del Comercio, NextTap lo devuelve, previo descuento de cualquier monto que el Comercio deba (llaveros no devueltos, kit, intereses).'
          : 'El anticipo no es reembolsable: si al terminar la relación queda saldo a favor, NextTap lo conserva como compensación por la reserva del lote.'
      }`,
    },
    {
      titulo: '4. Llaveros en consignación',
      texto: `${
        pend > 0
          ? `El lote es de ${total} llaveros: ${entregadas} se entregan al firmar (${detalleLote}) y ${pend} quedan pendientes de entrega (${detallePend}). NextTap entrega los pendientes dentro de los ${p.diasEntregaPendiente} días corridos desde la primera entrega, en el local del Comercio y con constancia de recepción; hasta entonces siguen siendo de NextTap y el Comercio no responde por ellos. Si NextTap no los entrega en ese plazo, el Comercio puede desistir de los no entregados, sin penalidad y sin afectar lo ya entregado.`
          : `El lote es de ${total} llaveros (${detalleLote}).`
      } Siguen siendo propiedad de NextTap hasta que el Comercio los vende a un cliente final. El Comercio fija libremente el precio de venta; NextTap solo sugiere entre ${pesos(p.precioSugeridoDesde)} y ${pesos(p.precioSugeridoHasta)}. Por cada llavero vendido el Comercio debe a NextTap ${pesos(p.precioRendicion)}. El Comercio no puede prestar, regalar, empeñar ni vender los llaveros a otros comercios o revendedores. Al recibirlos, el Comercio reconoce que están completos, nuevos, sin activar y en perfecto estado, y responde por su robo, pérdida o rotura desde la entrega. El Comercio cuenta el stock junto con NextTap al recibirlo (constancia de recepción), lleva registro de lo que vende y permite a NextTap contar el stock en el local, en horario comercial y con aviso previo. Los llaveros se exhiben y se venden solo en el local informado; para llevarlos a otro local hace falta autorización escrita de NextTap.`,
    },
    {
      titulo: '5. Llaveros que se consideran vendidos',
      texto: `Al rendir se consideran vendidos, y se deben a ${pesos(p.precioRendicion)} cada uno, todos los llaveros que (a) no se devuelvan, (b) se devuelvan con el chip activado o desbloqueado, o (c) se devuelvan dañados, rotos o con defectos.${
        p.diasReclamoFabrica > 0
          ? ` Queda exceptuado el defecto de fábrica comunicado a NextTap dentro de los ${p.diasReclamoFabrica} días de la entrega: en ese caso NextTap cambia la unidad.`
          : ''
      } NextTap puede verificar en su plataforma qué llaveros fueron activados, y ese registro hace fe de la venta salvo prueba en contrario.`,
    },
    {
      titulo: '6. Rendición y día de cobro',
      texto: `El plazo de rendición es de ${p.plazoDias} días corridos desde la entrega.${
        pend > 0 ? ' El plazo es uno solo para todo el lote y se cuenta desde la primera entrega: los llaveros entregados después se rinden el mismo día de cobro.' : ''
      } ${
        fechaCobro
          ? `La entrega está prevista para el ${fechaLarga(p.fechaEntrega)}, por lo que el plazo vence el ${fechaLarga(fechaCobro)}: ese es el día de cobro. Si la entrega efectiva fuera otro día, la constancia de recepción fija la fecha real y el día de cobro se recalcula con ella.`
          : `La fecha de entrega, y con ella el día de cobro (entrega + ${p.plazoDias} días), constan en la constancia de recepción que el Comercio confirma al recibir el lote.`
      } El día de cobro NextTap pasa por el local del Comercio${lugarCobro}, en horario comercial, a cobrar lo vendido y a retirar los llaveros no vendidos y, si el acuerdo termina, el kit. El Comercio tiene que estar, o dejar a alguien autorizado, con el stock y el kit completos y ordenados para contarlos. Si no hay nadie, el vencimiento y los intereses corren igual y el Comercio paga dentro de las 48 horas por transferencia o Mercado Pago; NextTap vuelve a pasar a retirar lo que corresponda. Si es NextTap quien no puede ir ese día, avisa con anticipación y reprograma sin que corran intereses por esa demora. Al vencer el plazo, el Comercio paga lo vendido (menos el anticipo) y devuelve lo no vendido. Puede pagar antes o en partes. Para recibir un nuevo lote debe haber rendido el anterior. El pago es por transferencia o Mercado Pago a las cuentas que indique NextTap, y NextTap entrega comprobante de cada pago recibido. La mora es automática por el solo vencimiento del plazo, sin necesidad de aviso: desde el día siguiente corre sobre el saldo impago un interés simple de ${p.tasaMoraMensual}% mensual.`,
    },
    {
      titulo: '7. Control de activación',
      texto: `NextTap puede mantener bloqueados los chips hasta su venta o pago, y desactivar los de llaveros no rendidos una vez vencido el plazo.`,
    },
    {
      titulo: '8. Kit exhibidor (comodato gratuito)',
      texto: `El kit incluye un stand exhibidor (valor de reposición ${pesos(p.valorReposicionStand)}) y ${muestras}${p.muestras > 0 ? ` (valor de reposición ${pesos(p.valorReposicionMuestra)} cada una)` : ''}. Es propiedad de NextTap y se presta sin costo. El Comercio lo usa solo para exhibir en su local y lo devuelve completo y en las mismas condiciones, salvo el desgaste normal por uso. Si no lo devuelve, o lo devuelve roto o incompleto, paga el valor de reposición de lo faltante o dañado, que NextTap puede descontar del anticipo. Las muestras son de exhibición: no se venden ni se activan.${
        datosMuestras
          ? ' Las muestras de WhatsApp y de Datos de transferencia pueden llevar los datos del Comercio: puede informarlos al firmar, después desde su cuenta, o pasárselos a NextTap por WhatsApp. Hasta que los informe, esas muestras muestran el contacto de NextTap. Lo que informe queda visible para cualquiera que apoye un celular en la muestra; el Comercio declara que esos datos son suyos y autoriza a mostrarlos.'
          : ''
      } Al terminar el acuerdo, el Comercio entrega el kit en su local el día de cobro o en el plazo que NextTap indique, y el retiro es por cuenta de NextTap. Mientras el Comercio siga con un nuevo lote, conserva el kit.`,
    },
    {
      titulo: '9. Marca y postventa',
      texto: `El Comercio puede usar la marca NextTap solo para exhibir y vender. No puede modificar el producto ni prometer funciones que no tiene. Los reclamos de postventa los atiende NextTap por el canal que informe.`,
    },
    {
      titulo: '10. Datos personales',
      texto: `El Comercio consiente que NextTap trate sus datos solo para gestionar este acuerdo, según la política de privacidad vigente (Ley 25.326).`,
    },
    {
      titulo: '11. Confidencialidad, no copia y exclusividad',
      texto: `a) El Comercio reconoce que el producto NextTap (llaveros NFC cuyo destino se configura desde la plataforma, su diseño, el stand exhibidor, la marca y el software) es un desarrollo propio de NextTap. Por eso se obliga a no desarrollar, fabricar ni hacer fabricar, ni participar en el desarrollo, la fabricación o la comercialización de un producto igual o equivalente (llaveros, tarjetas u objetos con tecnología NFC que abran un destino configurable), por sí o por interpósita persona, ya sea solo, en sociedad o como colaborador de un tercero, durante la vigencia del acuerdo y ${p.noCompetenciaMeses} meses después de su terminación.${
        p.exclusividadVenta
          ? ' Durante la vigencia, el Comercio tampoco exhibirá ni venderá productos equivalentes de otras marcas, en ninguno de esos locales, junto con los de NextTap ni por separado.'
          : ''
      } Estas obligaciones alcanzan a todos los locales, sucursales, puntos de venta y negocios del Comercio, de quien firma y de las personas o sociedades que los controlen, integren o compartan marca o titularidad con ellos, existentes o futuros, hayan sido o no informados al firmar.${
        comercio.otrosLocales ? ` El Comercio informa además estos locales: ${comercio.otrosLocales}.` : ''
      } b) El Comercio mantendrá en reserva la información que reciba de NextTap (proveedores, costos, precios de rendición, diseños, funcionamiento de la plataforma y toda información no pública) durante la vigencia y ${p.confidencialidadMeses} meses después. c) El Comercio no copiará ni hará copiar el diseño del stand, de los llaveros o de sus pantallas, ni los desarmará ni analizará para replicarlos. d) El Comercio declara que entiende el alcance de esta cláusula y que la acepta como condición para recibir el kit y los llaveros.${
        p.penalidad
          ? ` e) Si incumple esta cláusula, el Comercio abona a NextTap una penalidad de ${pesos(p.penalidad)}, sin perjuicio de reclamar mayores daños y de pedir que cese la conducta. El Comercio reconoce que el perjuicio que le causaría a NextTap la copia o la competencia con su producto (pérdida de mercado, de inversión en desarrollo y de diferenciación) excede ampliamente el valor del lote y del kit entregados, y que esa penalidad es una estimación razonable de ese perjuicio y no una sanción desproporcionada.`
          : ' e) El incumplimiento de esta cláusula obliga al Comercio a indemnizar los daños causados y habilita a NextTap a pedir que cese la conducta.'
      } Si algún tribunal considerara excesivo el alcance de alguna parte de esta cláusula, se aplica en la medida máxima que ese tribunal admita y el resto sigue vigente.`,
    },
    {
      titulo: '12. Vigencia y terminación',
      texto: `El acuerdo es por tiempo indeterminado. Cualquiera de las partes puede terminarlo con ${p.preavisoDias} días de aviso. Ante un incumplimiento, NextTap puede exigir la devolución inmediata del kit y de los llaveros no vendidos.`,
    },
    {
      titulo: '13. Disposiciones generales',
      texto: `a) Quien firma declara que sus datos son verdaderos y que tiene facultades para obligar al Comercio (si es una sociedad, firma en su representación). b) El Comercio no puede ceder ni transferir este acuerdo, ni los llaveros ni el kit. c) Este acuerdo contiene todo lo pactado y reemplaza cualquier conversación o promesa anterior; solo puede modificarse por escrito, aceptado por el mismo medio verificado. d) Si alguna cláusula fuera inválida, las demás siguen vigentes. e) El Comercio puede pedir a NextTap una copia del acuerdo firmado cuando quiera.${
        p.avalPersonal
          ? ' f) Quien firma se obliga además personalmente, como obligado solidario (sin beneficio de excusión ni de división), por el pago de todo lo que el Comercio deba, la devolución del kit y de los llaveros, y el cumplimiento de la cláusula 11, aunque firme en representación de una sociedad o de un tercero.'
          : ''
      }`,
    },
    {
      titulo: '14. Jurisdicción',
      texto: `Rige la ley argentina. Las partes intentarán una mediación previa y, de no resolverse, se someten a los tribunales ordinarios de ${p.jurisdiccion}.`,
    },
    {
      titulo: 'Anexo — Lote y kit',
      texto: `Llaveros en consignación: ${total} ${
        pend > 0
          ? `(${entregadas} entregados al firmar: ${detalleLote}; ${pend} pendientes de entrega: ${detallePend}, dentro de los ${p.diasEntregaPendiente} días de la primera entrega)`
          : `(${detalleLote})`
      }; valor máximo del lote al precio de rendición: ${pesos(maxLote)}. Kit: 1 stand exhibidor, ${muestras}. Anticipo: ${pesos(p.anticipo)}. Plazo de rendición: ${p.plazoDias} días desde la entrega.${fechaCobro ? ` Entrega prevista: ${fechaLarga(p.fechaEntrega)}. Día de cobro: ${fechaLarga(fechaCobro)}.` : ' Día de cobro: entrega + ' + p.plazoDias + ' días, según la constancia de recepción.'} La recepción física se confirma con el código de retiro al momento de la entrega.`,
    },
  ];

  const texto = [`ACUERDO DE CONSIGNACIÓN Y COMODATO — NextTap (v${ACUERDO_TEXTO_VERSION})`, '']
    .concat(clausulas.flatMap((c) => [c.titulo, c.texto, '']))
    .join('\n')
    .trim();
  return { version: ACUERDO_TEXTO_VERSION, resumen, clausulas, texto, hash: hashTexto(texto) };
}

export const hashTexto = (texto) => createHash('sha256').update(texto).digest('hex');
