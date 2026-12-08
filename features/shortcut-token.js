import { notifyError } from '../app/notify.js';
// Token personal para los atajos de iPhone (Apple Pay / Siri).
// El token solo se muestra al generarlo. En Firestore se guarda únicamente
// su hash SHA-256, en shortcutTokens/{hash} → { uid }, que es lo que el
// servidor consulta para saber a qué usuario pertenece cada atajo.

const FIRESTORE_URL = 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';

function randomToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const b64 = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `csh_${b64}`;
}

async function sha256Hex(text) {
  const data = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

async function getContext() {
  const { db, user } = window.__firebase || {};
  if (!db || !user) throw new Error('Inicia sesión primero');
  const fs = await import(FIRESTORE_URL);
  const privateRef = fs.doc(db, 'users', user.uid, 'private', 'shortcut');
  return { db, user, fs, privateRef };
}

/** Devuelve la fecha de creación del token actual, o null si no hay. */
async function getCurrentTokenInfo() {
  const { fs, privateRef } = await getContext();
  const snap = await fs.getDoc(privateRef);
  if (!snap.exists()) return null;
  const data = snap.data() || {};
  return {
    tokenHash: data.tokenHash || null,
    createdAt: data.createdAt?.toDate ? data.createdAt.toDate() : null
  };
}

/** Borra el token actual (si existe). */
async function revokeToken() {
  const { db, fs, privateRef } = await getContext();
  const current = await getCurrentTokenInfo();
  const batch = fs.writeBatch(db);
  if (current?.tokenHash) {
    batch.delete(fs.doc(db, 'shortcutTokens', current.tokenHash));
  }
  batch.delete(privateRef);
  await batch.commit();
}

/** Genera un token nuevo (invalida el anterior) y lo devuelve en claro. */
async function regenerateToken() {
  const { db, user, fs, privateRef } = await getContext();
  const current = await getCurrentTokenInfo();
  const token = randomToken();
  const tokenHash = await sha256Hex(token);

  const batch = fs.writeBatch(db);
  if (current?.tokenHash) {
    batch.delete(fs.doc(db, 'shortcutTokens', current.tokenHash));
  }
  batch.set(fs.doc(db, 'shortcutTokens', tokenHash), {
    uid: user.uid,
    createdAt: fs.serverTimestamp()
  });
  batch.set(privateRef, {
    tokenHash,
    createdAt: fs.serverTimestamp()
  });
  await batch.commit();
  return token;
}

export function initShortcutToken() {
  const dlg = document.getElementById('dlgShortcut');
  const btnOpen = document.getElementById('btnShortcut');
  const status = document.getElementById('shortcutStatus');
  const tokenBox = document.getElementById('shortcutTokenBox');
  const tokenInput = document.getElementById('shortcutToken');
  const btnCopy = document.getElementById('btnCopyShortcutToken');
  const btnGenerate = document.getElementById('btnGenerateShortcutToken');
  const btnRevoke = document.getElementById('btnRevokeShortcutToken');
  const btnClose = document.getElementById('btnCloseShortcut');
  if (!dlg || !btnOpen) return;

  async function refreshStatus() {
    tokenBox.hidden = true;
    tokenInput.value = '';
    status.textContent = 'Comprobando…';
    try {
      const info = await getCurrentTokenInfo();
      if (info) {
        const when = info.createdAt ? info.createdAt.toLocaleDateString('es-ES') : '';
        status.textContent = `Tienes un token activo${when ? ` (creado el ${when})` : ''}. Por seguridad no se puede volver a mostrar: si lo has perdido, genera uno nuevo.`;
        btnGenerate.textContent = 'Generar token nuevo';
        btnRevoke.hidden = false;
      } else {
        status.textContent = 'Todavía no tienes token. Genera uno para conectar tus atajos.';
        btnGenerate.textContent = 'Generar token';
        btnRevoke.hidden = true;
      }
    } catch (err) {
      console.error(err);
      status.textContent = 'No se ha podido comprobar el token: ' + (err?.message || err);
    }
  }

  btnOpen.addEventListener('click', () => {
    document.getElementById('toolbarMenu')?.classList.remove('toolbar-menu--open');
    dlg.showModal();
    refreshStatus();
  });

  btnGenerate.addEventListener('click', async () => {
    const info = await getCurrentTokenInfo().catch(() => null);
    if (info && !confirm('Se generará un token nuevo y el anterior dejará de funcionar. Tendrás que actualizarlo en tus atajos. ¿Continuar?')) return;
    btnGenerate.disabled = true;
    try {
      const token = await regenerateToken();
      await refreshStatus();
      tokenInput.value = token;
      tokenBox.hidden = false;
      status.textContent = 'Token generado. Cópialo ahora y pégalo en tus atajos: no se volverá a mostrar.';
    } catch (err) {
      console.error(err);
      notifyError('Error generando el token', err);
    } finally {
      btnGenerate.disabled = false;
    }
  });

  btnRevoke.addEventListener('click', async () => {
    if (!confirm('Tus atajos dejarán de funcionar hasta que generes un token nuevo. ¿Desactivar el token?')) return;
    try {
      await revokeToken();
      await refreshStatus();
    } catch (err) {
      console.error(err);
      notifyError('Error desactivando el token', err);
    }
  });

  btnCopy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(tokenInput.value);
      btnCopy.textContent = 'Copiado ✓';
      setTimeout(() => { btnCopy.textContent = 'Copiar'; }, 2000);
    } catch {
      tokenInput.select();
    }
  });

  btnClose.addEventListener('click', () => {
    tokenInput.value = '';
    dlg.close();
  });
}
