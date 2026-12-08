// Decide desde qué fecha hay que tener cargados los movimientos.
// Se carga lo mínimo para que todo cuadre:
//  - los últimos HISTORY_MONTHS meses (gráficos de evolución, sugerencias...)
//  - desde el saldo inicial de cada cuenta (para calcular saldos)
//  - desde el mes que se está viendo (si se navega hacia atrás)
// Las fechas futuras (cuotas de recurrentes) se cargan siempre.

import { state } from './state.js';
import { todayISO } from '../core-utils.js';
import {
  ensureTransactionsLoadedFrom,
  getLoadedFromDate,
  isTransactionsReady
} from '../transactions-service.js';
import { notify, dismiss, notifyError } from './notify.js';

export const HISTORY_MONTHS = 12;

function monthStartISO(monthKey) {
  return `${monthKey}-01`;
}

/**
 * Fecha mínima necesaria, o null si hace falta todo el histórico
 * (por ejemplo, una cuenta sin fecha de saldo inicial).
 * @param {string} [extraDate] fecha adicional que deba quedar cubierta
 */
export function computeRequiredFromDate(extraDate) {
  if (state.accounts.some(a => !a.initialBalanceDate)) return null;

  const today = todayISO();
  const [y, m] = today.split('-').map(Number);
  const base = new Date(y, m - 1 - HISTORY_MONTHS, 1);
  const baseISO = `${base.getFullYear()}-${String(base.getMonth() + 1).padStart(2, '0')}-01`;

  const candidates = [
    baseISO,
    monthStartISO(state.month),
    ...state.accounts.map(a => a.initialBalanceDate),
    extraDate
  ].filter(Boolean);

  return candidates.sort()[0];
}

let syncing = null;

/**
 * Amplía la carga de movimientos si la ventana actual no basta.
 * Seguro de llamar a menudo: si no hace falta, no hace nada.
 */
export async function syncTransactionsWindow(extraDate) {
  if (!isTransactionsReady()) return;
  const required = computeRequiredFromDate(extraDate);
  const loaded = getLoadedFromDate();
  const covered = loaded === null || (required !== null && required >= loaded);
  if (covered) return;

  // Evita lanzar dos ampliaciones a la vez
  if (syncing) await syncing;

  const key = notify('Cargando movimientos anteriores…', { type: 'info', sticky: true, key: 'loading:older' });
  syncing = ensureTransactionsLoadedFrom(required)
    .catch(err => notifyError('No se han podido cargar los movimientos anteriores', err))
    .finally(() => { dismiss(key); syncing = null; });
  await syncing;
}
