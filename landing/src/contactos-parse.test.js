import test from 'node:test';
import assert from 'node:assert/strict';
import { extraerDatos, listaPropositos, armarSegundoMensaje, tipoMaterial, telefonoWhatsapp, armarMensaje, linkContacto, faltaCompletar, limpiarInstagram } from './contactos-parse.js';

test('extrae datos de una tarjeta típica', () => {
  const d = extraerDatos(`Panadería La Esquina
Juan Pérez
Tel: 11 5555-1234
juan@laesquina.com.ar
www.laesquina.com.ar
@laesquina.ok`);
  assert.equal(d.mail, 'juan@laesquina.com.ar');
  assert.equal(d.instagram, 'laesquina.ok');
  assert.equal(d.web, 'www.laesquina.com.ar');
  assert.match(d.telefono, /5555-1234/);
  assert.equal(d.nombre, 'Juan Pérez');
  assert.equal(d.empresa, 'Panadería La Esquina');
});

test('lee la dirección de la tarjeta (con la localidad de abajo) y no la confunde con un teléfono', () => {
  const d = extraerDatos(`Taller Cronos
Ana Gómez
Av. Hipólito Yrigoyen 1234
Lomas de Zamora
Tel: 11 4244-5566
ana@cronos.com.ar`);
  assert.equal(d.direccion, 'Av. Hipólito Yrigoyen 1234, Lomas de Zamora');
  assert.match(d.telefono, /4244-5566/);
  assert.equal(d.empresa, "Taller Cronos");
  assert.equal(d.nombre, 'Ana Gómez');
});

test('dirección: sin palabra de calle, con teléfono en la misma línea, y lo que NO es dirección', () => {
  assert.equal(extraerDatos('Kiosco Sur\nBelgrano 55 - Lanús Tel: 4222-1111').direccion, 'Belgrano 55 - Lanús');
  assert.equal(extraerDatos('Kiosco Sur\nMitre 456, Avellaneda').direccion, 'Mitre 456, Avellaneda');
  assert.equal(extraerDatos('Kiosco Sur\nTel: 11 5555-1234').direccion, ''); // un teléfono no es una dirección
  assert.equal(extraerDatos('Kiosco Sur\nWhatsApp 11 5899 6216').direccion, '');
  assert.equal(extraerDatos('Kiosco Sur\nLunes a viernes 9 a 18 hs').direccion, ''); // un horario tampoco
  assert.equal(extraerDatos('Juan Pérez\nPanadería La Esquina').direccion, '');
});

test('teléfonos argentinos para WhatsApp', () => {
  assert.equal(telefonoWhatsapp('11 5555-1234'), '5491155551234');
  assert.equal(telefonoWhatsapp('011 15 5555-1234'), '5491155551234');
  assert.equal(telefonoWhatsapp('+54 9 11 5555 1234'), '5491155551234');
  assert.equal(telefonoWhatsapp('+5491155551234'), '5491155551234');
  assert.equal(telefonoWhatsapp('4444'), '');
});

test('mensajes y links', () => {
  const c = { nombre: 'Juan Pérez', empresa: 'La Esquina', telefono: '11 5555-1234', instagram: '@laesquina' };
  assert.match(armarMensaje(c, 'stands', 'ig'), /Hola Juan!.*minoristas/s);
  assert.ok(faltaCompletar(armarMensaje(c, 'menues', 'wpp')));
  assert.ok(armarMensaje(c, 'minorista', 'wpp').length > armarMensaje(c, 'stands', 'wpp').length * 1.5); // el de minorista es más largo y personal
  assert.ok(!faltaCompletar(armarMensaje(c, 'llaveros', 'wpp')));
  assert.match(linkContacto(c, 'wpp', 'hola', 'stands'), /^https:\/\/wa\.me\/5491155551234\?text=hola$/);
  assert.equal(linkContacto(c, 'ig', 'x', 'stands'), 'https://ig.me/m/laesquina');
  assert.equal(linkContacto(c, 'mail', 'x', 'stands'), '');
  assert.equal(limpiarInstagram('https://www.instagram.com/foo.bar/?hl=es'), 'foo.bar');
});

test('repara la @ mal leída por el OCR', () => {
  const d = extraerDatos('juan Qlaesquina.com.ar\nwww.laesquina.com.ar');
  assert.equal(d.mail, 'juan@laesquina.com.ar');
  assert.equal(d.web, 'www.laesquina.com.ar');
});

test('prefiere el teléfono de WhatsApp aunque haya dos', () => {
  const d = extraerDatos('Peluquería Lola\nTel: 4222-1111\nWhatsApp 11 5555-1234\nLola Gómez\nPropietaria');
  assert.equal(d.telefono, '11 5555-1234');
  assert.equal(d.telefonoFijo, '4222-1111');
  assert.equal(d.rubro, 'Belleza y peluquería');
  assert.equal(telefonoWhatsapp(d.telefono), '5491155551234');
  assert.equal(d.nombre, 'Lola Gómez');
  assert.equal(d.empresa, 'Peluquería Lola');
});

test('nombre en mayúsculas pegado al cargo, y descarta líneas de baja confianza', () => {
  const d = extraerDatos('GRÁFICA DEL SUR\nxK Tqw Zzv\nMARTÍN RODRÍGUEZ\nGerente comercial\n15 4444 8888', {
    lineas: [{ text: 'xK Tqw Zzv', confidence: 20 }],
  });
  assert.equal(d.nombre, 'MARTÍN RODRÍGUEZ');
  assert.equal(d.empresa, 'GRÁFICA DEL SUR');
  assert.equal(telefonoWhatsapp(d.telefono), '5491144448888');
});

test('guarda celular, fijo y otros en campos separados', () => {
  const d = extraerDatos('Ferretería El Tornillo\nTel: 4222-1111\nCel: 11 5555-1234\n0800-333-4444\n4999-8888');
  assert.equal(d.telefono, '11 5555-1234');
  assert.equal(d.telefonoFijo, '4222-1111');
  assert.match(d.telefonoOtro, /4999-8888/);
  assert.equal(d.rubro, 'Ferretería y construcción');
});

test('varios propósitos juntos en un solo mensaje, sin repetir frases', () => {
  const c = { nombre: 'Juan Pérez', empresa: 'La Esquina' };
  const m = armarMensaje(c, 'llaveros,stands', 'wpp');
  assert.match(m, /Hola Juan!/);
  assert.match(m, /llaveros NFC/);
  assert.match(m, /exhibidor/);
  assert.ok(!faltaCompletar(m));
  assert.ok(!/exhibidor de mostrador/.test(armarMensaje(c, 'stands,minorista', 'wpp')) && /kit demostrador/.test(armarMensaje(c, 'stands,minorista', 'wpp')));
  assert.ok(faltaCompletar(armarMensaje(c, 'llaveros,menues', 'wpp')));
});

test('lista de propósitos', () => {
  assert.deepEqual(listaPropositos('stands,minorista'), ['stands', 'minorista']);
  assert.deepEqual(listaPropositos('basura'), ['llaveros']);
  assert.deepEqual(listaPropositos(['custom', 'custom', 'x']), ['custom']);
});

test('el primer mensaje no lleva links; el segundo trae los archivos del propósito y el Instagram', () => {
  const c = { nombre: 'Juan Pérez', empresa: 'La Esquina' };
  const extras = {
    materiales: [
      { proposito: 'llaveros', titulo: 'Video de los llaveros', url: 'privado:llaveros-reel.mp4' },
      { proposito: 'stands', titulo: 'Video del stand', url: 'privado:stands-reel.mp4' },
      { proposito: 'llaveros', titulo: 'Catálogo', url: 'https://drive.google.com/abc' },
    ],
    instagram: 'https://instagram.com/nexttap',
  };
  assert.ok(!/privado|instagram/.test(armarMensaje(c, 'llaveros', 'wpp')));
  const s2 = armarSegundoMensaje(c, 'llaveros', extras);
  assert.deepEqual(s2.archivos.map((a) => [a.tipo, a.titulo]), [['video', 'Video de los llaveros']]);
  assert.deepEqual(s2.enlaces.map((e) => e.url), ['https://drive.google.com/abc']);
  assert.match(s2.texto, /llaveros en este video/);
  assert.match(s2.texto, /drive\.google\.com\/abc/);
  assert.ok(s2.texto.endsWith('https://instagram.com/nexttap'));
  // sin material solo queda el Instagram
  assert.equal(armarSegundoMensaje(c, 'otro', { materiales: [], instagram: 'https://instagram.com/nexttap' }).texto, 'Y acá nos podés seguir en Instagram: https://instagram.com/nexttap');
});

test('tipo de material según el link', () => {
  assert.equal(tipoMaterial('privado:a.mp4'), 'video');
  assert.equal(tipoMaterial('privado:a.PNG'), 'imagen');
  assert.equal(tipoMaterial('https://next-tap.tech/material/a.mp4'), 'enlace'); // lo público nunca se adjunta
  assert.equal(tipoMaterial('https://www.youtube.com/watch?v=1'), 'enlace');
  assert.equal(tipoMaterial('https://next-tap.tech/minoristas'), 'enlace');
});
