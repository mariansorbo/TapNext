import test from 'node:test';
import assert from 'node:assert/strict';
import { extraerDatos, telefonoWhatsapp, armarMensaje, linkContacto, faltaCompletar, limpiarInstagram } from './contactos-parse.js';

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
  assert.equal(armarMensaje(c, 'minorista', 'wpp'), armarMensaje(c, 'stands', 'wpp'));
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
  assert.match(d.telefono, /^11 5555-1234 \/ 4222-1111$/);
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
