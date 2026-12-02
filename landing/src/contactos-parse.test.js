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
