// Códigos promocionales que escribe el comprador en el paso final del wizard.
// Distintos de las "promociones" (2x1 por link): estos se tipean, se usan N
// veces (por defecto una) y pueden dejar los productos gratis para que solo
// se pague el envío.
//
// Acá vive solo la lógica pura (sin base): normalizar, decidir si un código se
// puede usar y calcular los precios. Las consultas viven en index.js.

export const TIPOS_CODIGO = ['items_gratis', 'pct'];

// Minutos que una venta pendiente (el comprador fue a Mercado Pago y no volvió)
// sigue ocupando el uso del código. Pasado ese tiempo se libera sola.
export const MIN_RESERVA_CODIGO = 30;

export function normalizarCodigo(raw) {
  const c = String(raw || '').toUpperCase().replace(/\s+/g, '');
  return /^[A-Z0-9-]{4,32}$/.test(c) ? c : '';
}

// `codigo` = fila de codigos_promo; `usosVigentes` = ventas confirmadas (o
// pendientes recientes) que ya lo usaron. Devuelve el motivo del rechazo o null.
export function motivoNoUsable(codigo, usosVigentes, ahora = new Date()) {
  if (!codigo || !codigo.activo) return 'Ese código no existe o ya no está activo.';
  if (codigo.vence_en && new Date(codigo.vence_en).getTime() < ahora.getTime()) return 'Ese código venció.';
  if (usosVigentes >= codigo.usos_max) return 'Ese código ya fue usado.';
  return null;
}

// precios = precio de lista de cada unidad, en el orden del carrito.
// Devuelve { precios (finales), descuento (total) }. El envío nunca se toca.
export function aplicarCodigo(codigo, precios) {
  const topes = codigo.max_unidades == null ? precios.length : Number(codigo.max_unidades);
  const finales = precios.map((p, i) => {
    if (i >= topes) return p;
    if (codigo.tipo === 'items_gratis') return 0;
    if (codigo.tipo === 'pct') return Math.round(p * (1 - Number(codigo.descuento_pct) / 100));
    return p;
  });
  const descuento = precios.reduce((s, p) => s + p, 0) - finales.reduce((s, p) => s + p, 0);
  return { precios: finales, descuento };
}
