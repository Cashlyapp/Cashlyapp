// Herramientas de mantenimiento para usar desde la consola del navegador.
// No forman parte de la interfaz normal de la app.

import { isTransactionsReady, fetchAllTransactions, deleteTransaction } from '../transactions-service.js';
import { notify, notifyError } from '../app/notify.js';

/**
 * Limpia transacciones en un rango de fechas.
 *
 * @param {string|null|undefined} fromISO  Fecha inicio (YYYY-MM-DD) o null/undefined → desde el principio.
 * @param {string|null|undefined|boolean} toISOOrFlag
 *        - Si es string: fecha fin (YYYY-MM-DD) o null → hasta el final.
 *        - Si es boolean: se interpreta como removeAll (y no hay fecha fin).
 * @param {boolean} [maybeFlag]           Si se pasa, es el removeAll cuando el 2º parámetro es fecha.
 *
 * Formas válidas:
 *  cleanupDuplicateTransactions("2025-12-01");                 // desde 01/12 en adelante, SOLO duplicados
 *  cleanupDuplicateTransactions("2025-12-01", true);           // desde 01/12 en adelante, TODOS
 *  cleanupDuplicateTransactions("2025-12-01", "2100-12-30");   // entre 01/12 y 30/12/2100, SOLO duplicados
 *  cleanupDuplicateTransactions("2025-12-01", "2100-12-30", true); // mismo rango, TODOS
 *  cleanupDuplicateTransactions(null, "2025-12-31", true);     // desde el inicio hasta 31/12, TODOS
 */
export async function cleanupDuplicateTransactions(fromISO, toISOOrFlag, maybeFlag) {
  if (!isTransactionsReady()) {
    notify('Cashly aún se está conectando. Espera un momento y vuelve a intentarlo.', { type: 'warning' });
    return;
  }

  // --- Normalizar parámetros ---
  let removeAll = false;
  let toISO = null;

  // Caso: cleanup("2025-12-01", true)
  if (typeof toISOOrFlag === 'boolean') {
    removeAll = toISOOrFlag;
  } else {
    toISO = toISOOrFlag || null;
    if (typeof maybeFlag === 'boolean') {
      removeAll = maybeFlag;
    }
  }

  fromISO = fromISO || null;

  if (!fromISO && !toISO) {
    notify('Debes indicar al menos una fecha (desde, hasta o ambas)', { type: 'warning' });
    return;
  }

  let from = null;
  let to = null;

  if (fromISO) {
    from = new Date(fromISO + 'T00:00:00');
    if (isNaN(from)) {
      notify('Fecha "desde" inválida. Usa YYYY-MM-DD', { type: 'warning' });
      return;
    }
  }

  if (toISO) {
    to = new Date(toISO + 'T23:59:59');
    if (isNaN(to)) {
      notify('Fecha "hasta" inválida. Usa YYYY-MM-DD', { type: 'warning' });
      return;
    }
  }

  const seen = new Set();
  const toDelete = [];
  let totalInRange = 0;

  const allTxs = await fetchAllTransactions();
  for (const tx of allTxs) {
    if (!tx?.id || !tx.date) continue;

    const d = new Date(tx.date + 'T00:00:00');
    if (isNaN(d)) continue;

    if (from && d < from) continue;
    if (to && d > to) continue;

    totalInRange++;

    if (removeAll) {
      // MODO: borrar TODO en el rango
      toDelete.push(tx.id);
      continue;
    }

    // MODO: sólo duplicados
    const key = [
      tx.type,
      tx.categoryId,
      tx.amountCents,
      (tx.note || '').trim().toLowerCase(),
      tx.date
    ].join('|');

    if (seen.has(key)) {
      toDelete.push(tx.id);
    } else {
      seen.add(key);
    }
  }

  // Log de debug para la consola
  console.log('[cleanupDuplicateTransactions] from:', fromISO, 'to:', toISO, 'removeAll:', removeAll);
  console.log('[cleanupDuplicateTransactions] total en rango:', totalInRange, 'a borrar:', toDelete.length);

  if (!toDelete.length) {
    if (removeAll) {
      notify(totalInRange === 0
        ? 'No hay transacciones en ese rango'
        : 'Hay transacciones en el rango pero ninguna ha sido marcada para borrar (revisa la lógica)'
      , { type: 'warning' });
    } else {
      notify('No se han encontrado transacciones duplicadas en ese rango', { type: 'warning' });
    }
    return;
  }

  let desc = '';
  if (fromISO && toISO) desc = `entre ${fromISO} y ${toISO}`;
  else if (fromISO) desc = `desde ${fromISO} hasta el final`;
  else if (toISO) desc = `desde el inicio hasta ${toISO}`;

  const modo = removeAll ? 'TODAS las transacciones' : 'las transacciones duplicadas';
  const ok = confirm(`Se van a borrar ${toDelete.length} ${modo} ${desc}. ¿Continuar?`);
  if (!ok) return;

  try {
    await Promise.all(toDelete.map(id => deleteTransaction(id)));
    notify(`Borradas ${toDelete.length} ${removeAll ? 'transacciones' : 'duplicados'} ${desc}.`, { type: 'success' });
  } catch (err) {
    console.error(err);
    notifyError('Error borrando', err);
  }
}

// Disponible en la consola: cleanupDuplicateTransactions("2025-12-01")
window.cleanupDuplicateTransactions = cleanupDuplicateTransactions;
