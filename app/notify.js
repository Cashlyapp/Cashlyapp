// Avisos no bloqueantes (sustituyen a alert()).
// - Se apilan abajo de la pantalla y desaparecen solos.
// - Un mismo mensaje repetido no se duplica: se muestra un contador (×3).
// - Se pintan por encima de los diálogos abiertos (capa superior con popover).
// - Muestran un aviso fijo mientras no hay conexión.

const DURATION = { info: 3500, success: 3000, warning: 5000, error: 6000 };
const supportsPopover = typeof HTMLElement !== 'undefined' &&
  Object.prototype.hasOwnProperty.call(HTMLElement.prototype, 'popover');

let container = null;
const active = new Map(); // clave → { node, timer, count }

function getContainer() {
  if (container) return container;
  container = document.createElement('div');
  container.className = 'toast-stack';
  container.setAttribute('aria-live', 'polite');
  if (supportsPopover) container.setAttribute('popover', 'manual');
  document.body.appendChild(container);
  return container;
}

// Vuelve a colocar la pila encima de todo (p. ej. si se ha abierto un diálogo después)
function bringToFront() {
  const c = getContainer();
  if (supportsPopover) {
    try {
      if (c.matches(':popover-open')) c.hidePopover();
      c.showPopover();
    } catch { /* sin soporte real */ }
  } else {
    // Sin popover: lo metemos dentro del diálogo abierto para que se vea
    const openDialog = document.querySelector('dialog[open]');
    const parent = openDialog || document.body;
    if (c.parentElement !== parent) parent.appendChild(c);
  }
}

function hideContainerIfEmpty() {
  if (!container || active.size) return;
  if (supportsPopover) {
    try { container.hidePopover(); } catch { /* ya oculto */ }
  }
}

function removeToast(key) {
  const item = active.get(key);
  if (!item) return;
  clearTimeout(item.timer);
  active.delete(key);
  item.node.classList.add('toast--leaving');
  setTimeout(() => {
    item.node.remove();
    hideContainerIfEmpty();
  }, 200);
}

/**
 * Muestra un aviso.
 * @param {string} message
 * @param {{type?: 'info'|'success'|'warning'|'error', duration?: number, key?: string, sticky?: boolean}} [options]
 * @returns {string} clave del aviso (para cerrarlo con dismiss)
 */
export function notify(message, options = {}) {
  const type = options.type || 'info';
  const key = options.key || `${type}:${message}`;
  const duration = options.sticky ? 0 : (options.duration ?? DURATION[type] ?? 4000);

  bringToFront();

  const existing = active.get(key);
  if (existing) {
    existing.count += 1;
    existing.node.querySelector('.toast__text').textContent = message;
    existing.node.querySelector('.toast__count').textContent = existing.count > 1 ? `×${existing.count}` : '';
    clearTimeout(existing.timer);
    if (duration) existing.timer = setTimeout(() => removeToast(key), duration);
    return key;
  }

  const node = document.createElement('div');
  node.className = `toast toast--${type}`;
  node.setAttribute('role', type === 'error' ? 'alert' : 'status');

  const text = document.createElement('span');
  text.className = 'toast__text';
  text.textContent = message;

  const count = document.createElement('span');
  count.className = 'toast__count';

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'toast__close';
  close.setAttribute('aria-label', 'Cerrar aviso');
  close.textContent = '×';
  close.addEventListener('click', () => removeToast(key));

  node.append(text, count, close);
  getContainer().appendChild(node);

  const item = { node, count: 1, timer: null };
  if (duration) item.timer = setTimeout(() => removeToast(key), duration);
  active.set(key, item);
  return key;
}

export function dismiss(key) {
  removeToast(key);
}

/** Traduce los errores habituales de Firebase a un texto comprensible. */
export function describeError(err) {
  const code = err?.code || '';
  const messages = {
    'permission-denied': 'No tienes permiso para esta operación. Cierra sesión y vuelve a entrar.',
    'unavailable': 'No hay conexión con el servidor. Inténtalo de nuevo en un momento.',
    'deadline-exceeded': 'El servidor ha tardado demasiado en responder. Inténtalo de nuevo.',
    'unauthenticated': 'Tu sesión ha caducado. Vuelve a iniciar sesión.',
    'resource-exhausted': 'Demasiadas operaciones seguidas. Espera un momento.',
    'auth/invalid-credential': 'Email o contraseña incorrectos.',
    'auth/wrong-password': 'Contraseña incorrecta.',
    'auth/user-not-found': 'No existe ninguna cuenta con ese email.',
    'auth/email-already-in-use': 'Ya existe una cuenta con ese email.',
    'auth/weak-password': 'La contraseña es demasiado débil (mínimo 6 caracteres).',
    'auth/invalid-email': 'El email no es válido.',
    'auth/too-many-requests': 'Demasiados intentos. Espera unos minutos.',
    'auth/network-request-failed': 'No hay conexión. Revisa tu red.'
  };
  return messages[code] || err?.message || String(err || 'Error desconocido');
}

/** Aviso de error con prefijo: notifyError('Error al guardar', err) */
export function notifyError(prefix, err) {
  if (err) console.error(err);
  const detail = err ? describeError(err) : '';
  return notify(detail ? `${prefix}: ${detail}` : prefix, { type: 'error' });
}

// Aviso fijo mientras no hay conexión
const OFFLINE_KEY = 'connection:offline';
function updateConnectionStatus() {
  if (navigator.onLine) {
    if (active.has(OFFLINE_KEY)) {
      dismiss(OFFLINE_KEY);
      notify('Conexión recuperada. Sincronizando cambios…', { type: 'success' });
    }
  } else {
    notify('Sin conexión. Puedes seguir usando Cashly: los cambios se guardarán al volver la conexión.', {
      type: 'warning', key: OFFLINE_KEY, sticky: true
    });
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', updateConnectionStatus);
  window.addEventListener('offline', updateConnectionStatus);
  window.addEventListener('DOMContentLoaded', () => {
    if (!navigator.onLine) updateConnectionStatus();
  });
}
