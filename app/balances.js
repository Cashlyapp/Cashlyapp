// Cálculo de saldos de cuentas y evolución del patrimonio.
// Funciones puras sobre el estado (sin tocar el DOM).

import { state } from './state.js';
import { todayISO } from '../core-utils.js';

export function getActiveAccounts() {
  return state.accounts.filter(account => !account.archived);
}

export function calculateAccountBalance(account) {
  let balance = Number(account.initialBalanceCents) || 0;
  const cutoff = account.initialBalanceDate || '';
  const today = todayISO();

  for (const tx of state.txs) {
    // initialBalanceCents representa el saldo REAL al cierre de cutoff.
    // Por tanto solo aplicamos movimientos de días posteriores.
    if (cutoff && tx.date <= cutoff) continue;
    // Las cuotas futuras de los recurrentes (generadas por adelantado) aún no
    // han ocurrido: no deben restar del saldo actual.
    if (tx.date > today) continue;

    const amount = Number(tx.amountCents) || 0;
    if (tx.type === 'transfer') {
      if (tx.fromAccountId === account.id) balance -= amount;
      if (tx.toAccountId === account.id) balance += amount;
      continue;
    }
    if (tx.type === 'adjustment') {
      if (tx.accountId === account.id) balance += amount;
      continue;
    }

    if (tx.accountId !== account.id) continue;
    if (tx.type === 'income') balance += amount;
    else if (tx.type === 'expense') balance -= amount;
  }
  return balance;
}

export function calculateAccountBalanceAt(account, targetDate) {
  let balance = Number(account.initialBalanceCents) || 0;
  const cutoff = account.initialBalanceDate || '';
  if (!cutoff || !targetDate || targetDate < cutoff) return null;

  for (const tx of state.txs) {
    if (!tx.date || tx.date <= cutoff || tx.date > targetDate) continue;
    const amount = Number(tx.amountCents) || 0;
    if (tx.type === 'transfer') {
      if (tx.fromAccountId === account.id) balance -= amount;
      if (tx.toAccountId === account.id) balance += amount;
    } else if (tx.type === 'adjustment') {
      if (tx.accountId === account.id) balance += amount;
    } else if (tx.accountId === account.id) {
      if (tx.type === 'income') balance += amount;
      else if (tx.type === 'expense') balance -= amount;
    }
  }
  return balance;
}

export function buildWealthHistorySeries() {
  const accounts = getActiveAccounts().filter(a => a.initialBalanceDate);
  if (!accounts.length) return { labels: [], values: [] };
  // Solo mostramos patrimonio total desde la fecha en la que TODAS las cuentas activas
  // tienen un saldo de partida fiable.
  const start = accounts.map(a => a.initialBalanceDate).sort().at(-1);
  const end = todayISO();
  if (!start || start > end) return { labels: [], values: [] };

  const labels = [];
  const values = [];
  const d = new Date(start + 'T12:00:00');
  const last = new Date(end + 'T12:00:00');
  while (d <= last) {
    const iso = d.toISOString().slice(0, 10);
    let total = 0;
    let valid = true;
    for (const account of accounts) {
      const value = calculateAccountBalanceAt(account, iso);
      if (value == null) { valid = false; break; }
      total += value;
    }
    if (valid) {
      labels.push(iso);
      values.push(total);
    }
    d.setDate(d.getDate() + 1);
  }
  return { labels, values };
}
