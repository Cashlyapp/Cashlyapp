// Inicio de sesión, registro y cierre de sesión.

import { el } from '../app/dom.js';
import { notify, notifyError } from '../app/notify.js';

let authMode = 'login'; // 'login' | 'register'

function setAuthMode(mode) {
  authMode = mode;
  const title = document.getElementById('authTitle');
  if (!title) return;

  if (mode === 'login') {
    title.textContent = 'Iniciar sesión';
    el.authSubmit.textContent = 'Entrar';
    el.toggleMode.textContent = '¿No tienes cuenta? Regístrate';
  } else {
    title.textContent = 'Crear cuenta';
    el.authSubmit.textContent = 'Registrarme';
    el.toggleMode.textContent = '¿Ya tienes cuenta? Inicia sesión';
  }
}

/**
 * @param {{onSignedOut: () => void}} options
 *   onSignedOut: limpia datos y listeners tras cerrar sesión.
 */
export function initAuthUI({ onSignedOut }) {
  setAuthMode('login');

  el.toggleMode?.addEventListener('click', () => {
    setAuthMode(authMode === 'login' ? 'register' : 'login');
  });

  el.authCancel?.addEventListener('click', () => {
    el.authDialog?.close();
  });

  el.authForm?.addEventListener('submit', async (e) => {
    e.preventDefault();

    const email = el.authEmail.value.trim();
    const password = el.authPassword.value;

    if (!email || !password) {
      notify('Email y contraseña requeridos', { type: 'warning' });
      return;
    }

    try {
      const { auth, signInWithEmailAndPassword, createUserWithEmailAndPassword } =
        window.__firebase || {};
      if (!auth) {
        notify('Firebase Auth no inicializado', { type: 'warning' });
        return;
      }

      if (authMode === 'login') {
        await signInWithEmailAndPassword(auth, email, password);
      } else {
        await createUserWithEmailAndPassword(auth, email, password);
      }

      el.authDialog.close();
    } catch (err) {
      console.error(err);
      notifyError('Error de autenticación', err);
    }
  });

  // Cerrar sesión (si añades un botón con id="btnLogout")
  const btnLogout = document.getElementById('btnLogout');
  btnLogout?.addEventListener('click', async () => {
    try {
      const { auth, signOut } = window.__firebase || {};
      if (!auth) return;
      await signOut(auth);
      onSignedOut();
      el.authInfo.textContent = 'Offline';
      if (el.authDialog && !el.authDialog.open) {
        el.authDialog.showModal();
      }
    } catch (err) {
      console.error(err);
      notifyError('Error al cerrar sesión', err);
    }
  });
}
