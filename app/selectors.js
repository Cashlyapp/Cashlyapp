// Consultas sobre los movimientos cargados (sin tocar el DOM).

import { state } from './state.js';
import { monthNames, toMonthKey } from '../core-utils.js';

/** @typedef {import('../transactions-service.js').InternalTx} InternalTx */

// Devuelve las transacciones del mes visible
export function getVisibleMonthTxs() {
  const [y, m] = state.month.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const last  = new Date(y, m, 0);

  return state.txs.filter((/** @type {InternalTx} */ t) => {
    if (!t.date) return false;
    const d = new Date(t.date + 'T00:00:00');
    return d >= first && d <= last;
  });
}

// Construye las series para el histórico (últimos N meses con datos,
// pero nunca por encima del mes actual)
export function buildHistorySeries(limitMonths = 8) {
  /** @type {Map<string, {income: number, expense: number}>} */
  const buckets = new Map();

  for (const tx of state.txs) {
    if (!tx.date || tx.type === 'transfer') continue;
    const d = new Date(tx.date + 'T00:00:00');
    if (Number.isNaN(d.getTime())) continue;

    const key = toMonthKey(d); // "YYYY-MM"
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { income: 0, expense: 0 };
      buckets.set(key, bucket);
    }

    if (tx.type === 'income') bucket.income += tx.amountCents || 0;
    else if (tx.type === 'expense') bucket.expense += tx.amountCents || 0;
  }

  // Mes actual como límite superior
  const currentMonthKey = toMonthKey(new Date());

  // Nos quedamos solo con meses <= hoy y ordenados
  const keys = Array
    .from(buckets.keys())
    .filter(k => k <= currentMonthKey)   // 👈 evita meses futuros (2026, etc.)
    .sort();

  const lastKeys = keys.slice(-limitMonths); // últimos N meses válidos

  const labels = [];
  const income = [];
  const expense = [];
  const balance = [];

  for (const key of lastKeys) {
    const [y, m] = key.split('-').map(Number);
    const b = buckets.get(key) || { income: 0, expense: 0 };
    const inc = b.income;
    const exp = b.expense;

    labels.push(`${monthNames[m - 1].slice(0, 3)} ${String(y).slice(2)}`); // "Nov 25"
    income.push(inc / 100);
    expense.push(exp / 100);
    balance.push((inc - exp) / 100);
  }

  return { labels, income, expense, balance };
}
