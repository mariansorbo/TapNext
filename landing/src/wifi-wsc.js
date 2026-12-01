// Registro de Wi-Fi para un chip NFC (Wi-Fi Simple Configuration, "WSC").
//
// Es un registro NDEF de tipo MIME `application/vnd.wfa.wsc` cuyo contenido es
// una credencial en formato TLV (tipo 2 bytes, largo 2 bytes, valor). Android la
// lee al acercar el chip y ofrece conectarse; iPhone no la interpreta.
//
// Sin dependencias de DOM para poder probarlo con node:test.

export const MIME_WSC = 'application/vnd.wfa.wsc';

const AUTH = { WPA2: 0x0020, ABIERTA: 0x0001 };
const ENC = { AES: 0x0008, NINGUNA: 0x0001 };

const u16 = (n) => [(n >> 8) & 0xff, n & 0xff];
const tlv = (tipo, bytes) => [...u16(tipo), ...u16(bytes.length), ...bytes];

/**
 * Valida lo que escribió el admin. Devuelve { ssid, password } limpios
 * o { error } con un mensaje para mostrar.
 * Nada de `limpiar` ni recortes de puntuación: el nombre de la red y la clave
 * pueden llevar comillas o puntos en las puntas.
 */
export function validarWifi(ssidCrudo, passwordCruda) {
  const quitar = (s) => String(s ?? '').replace(/[​-‍⁠﻿­\r\n\t]/g, '');
  const ssid = quitar(ssidCrudo).trim();
  const password = quitar(passwordCruda);
  if (!ssid) return { error: 'Falta el nombre de la red.' };
  if (new TextEncoder().encode(ssid).length > 32) return { error: 'El nombre de la red es muy largo (máximo 32 caracteres).' };
  if (password && (password.length < 8 || password.length > 63)) {
    return { error: 'La contraseña tiene entre 8 y 63 caracteres. Dejala vacía si la red es abierta.' };
  }
  return { ssid, password };
}

/** Payload del registro WSC (Uint8Array). Sin contraseña = red abierta. */
export function construirWsc(ssid, password) {
  const enc = new TextEncoder();
  const abierta = !password;
  const credencial = [
    ...tlv(0x1026, [1]), // índice de red
    ...tlv(0x1045, [...enc.encode(ssid)]), // SSID
    ...tlv(0x1003, u16(abierta ? AUTH.ABIERTA : AUTH.WPA2)), // autenticación
    ...tlv(0x100f, u16(abierta ? ENC.NINGUNA : ENC.AES)), // cifrado
    ...tlv(0x1027, [...enc.encode(password || '')]), // clave
    ...tlv(0x1020, [0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), // MAC: cualquiera
  ];
  return new Uint8Array(tlv(0x100e, credencial));
}
