// Botón "Grabar Wi-Fi" del panel de admin: escribe en el chip la red y la
// contraseña (registro WSC) para que un Android se conecte al acercarlo, SIN
// internet. No usa el servidor: la clave viaja del formulario al chip y nada más.
//
// OJO: grabar esto REEMPLAZA lo que tenga el chip (incluido el link de NextTap),
// así que ese chip deja de abrir la página de NextTap. Se avisa en el modal.
//
// Funciona en Chrome Android (Web NFC) y dentro de la APK (NDEFReader sobre el
// puente nativo, ver nfc-nativo.js). Un chip ya bloqueado con clave no se puede
// reescribir desde acá.

import './nfc-nativo.js';
import { avisar } from './nfc-nativo.js';
import { MIME_WSC, validarWifi, construirWsc } from './wifi-wsc.js';

const ESPERA_MS = 20000;

export function initWifiGrabar() {
  const overlay = document.getElementById('wifi-modal-overlay');
  const abrir = document.getElementById('open-wifi-button');
  if (!overlay || !abrir) return;

  const ssidEl = document.getElementById('wifi-ssid');
  const passEl = document.getElementById('wifi-password');
  const estadoEl = document.getElementById('wifi-status');
  const grabarBtn = document.getElementById('wifi-grabar');
  let ac = null;

  const estado = (txt, tipo) => {
    estadoEl.textContent = txt;
    estadoEl.className = 'modal-status' + (tipo ? ' is-' + tipo : '');
  };

  const cerrar = () => {
    if (ac) ac.abort();
    ac = null;
    overlay.classList.remove('is-open');
    passEl.value = '';
    grabarBtn.disabled = false;
    grabarBtn.textContent = 'Acercar chip y grabar';
  };

  abrir.addEventListener('click', () => {
    estado('', '');
    overlay.classList.add('is-open');
    ssidEl.focus();
  });
  document.getElementById('wifi-modal-close').addEventListener('click', cerrar);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) cerrar();
  });

  grabarBtn.addEventListener('click', async () => {
    if (!('NDEFReader' in window)) {
      estado('Este navegador no puede grabar chips. Abrí el panel en Chrome para Android o desde la app NextTap Demo.', 'error');
      return;
    }
    const v = validarWifi(ssidEl.value, passEl.value);
    if (v.error) {
      estado(v.error, 'error');
      return;
    }

    grabarBtn.disabled = true;
    grabarBtn.textContent = 'Acercá el chip…';
    estado('Apoyá el chip en la parte de atrás del celular y no lo muevas.', '');
    ac = new AbortController();
    const timer = setTimeout(() => ac && ac.abort(), ESPERA_MS);
    try {
      const ndef = new NDEFReader();
      await ndef.write(
        { records: [{ recordType: 'mime', mediaType: MIME_WSC, data: construirWsc(v.ssid, v.password) }] },
        { overwrite: true, signal: ac.signal },
      );
      avisar('ok');
      estado(`Listo: el chip tiene el Wi-Fi "${v.ssid}". Probalo acercándolo a otro Android.`, 'success');
    } catch (err) {
      avisar('error');
      const nombre = err && err.name;
      if (nombre === 'AbortError') estado('No se detectó el chip a tiempo. Probá de nuevo.', 'error');
      else if (nombre === 'NotAllowedError') estado('Chrome no dio permiso para usar el NFC. Revisá los permisos del sitio.', 'error');
      else if (nombre === 'NotReadableError') estado('El NFC está apagado. Activalo en los ajustes del celular.', 'error');
      else estado(`No se pudo grabar: ${(err && err.message) || 'error desconocido'}. Si el chip está bloqueado con clave, no se puede reescribir desde acá.`, 'error');
    } finally {
      clearTimeout(timer);
      ac = null;
      grabarBtn.disabled = false;
      grabarBtn.textContent = 'Acercar chip y grabar';
      passEl.value = '';
    }
  });
}
