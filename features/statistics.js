// Pantalla de Estadísticas: gastos por categoría, evolución y por cuenta.

import { state } from '../app/state.js';
import { el } from '../app/dom.js';
import { centsToEUR, escapeHtml } from '../core-utils.js';
import { getVisibleMonthTxs, buildHistorySeries } from '../app/selectors.js';
import {
  CATEGORY_BY_ID,
  CHART_COLORS,
  COLOR_HISTORY_INCOME,
  COLOR_HISTORY_EXPENSE,
  COLOR_HISTORY_BALANCE
} from '../categories.js';

function renderStatsCategories() {
  const canvas = document.getElementById('statsCategoryChart');
  const legend = document.getElementById('statsCategoryLegend');
  if (!canvas || !legend) return;
  const byCategory = {};
  let total = 0;
  getVisibleMonthTxs().forEach(tx => {
    if (tx.type !== 'expense') return;
    const amount = tx.amountCents || 0;
    total += amount;
    const id = tx.categoryId || 'other_exp';
    byCategory[id] = (byCategory[id] || 0) + amount;
  });
  document.getElementById('statsCategoryTotal').textContent = centsToEUR(total);
  const entries = Object.entries(byCategory).filter(([,v]) => v > 0).sort((a,b) => b[1]-a[1]);
  legend.innerHTML = entries.length ? entries.map(([id,cents]) => {
    const cat = CATEGORY_BY_ID[id] || {name:'Otros gastos',emoji:'•'};
    const pct = total ? (cents/total*100).toFixed(1) : '0.0';
    return `<div class="stats-legend-row"><span>${escapeHtml(cat.emoji)} ${escapeHtml(cat.name)}</span><strong>${centsToEUR(cents)} <small>${pct}%</small></strong></div>`;
  }).join('') : '<div class="stats-empty">No hay gastos este mes.</div>';
  if (state.statsCategoryChart) state.statsCategoryChart.destroy();
  if (!entries.length) { state.statsCategoryChart = null; return; }
  state.statsCategoryChart = new Chart(canvas.getContext('2d'), {
    type:'doughnut',
    data:{
      labels:entries.map(([id]) => CATEGORY_BY_ID[id]?.name || 'Otros gastos'),
      datasets:[{data:entries.map(([,c]) => c/100),backgroundColor:entries.map((_,i)=>CHART_COLORS[i%CHART_COLORS.length]),borderWidth:0}]
    },
    options:{responsive:true,maintainAspectRatio:false,cutout:'70%',plugins:{legend:{display:false}}}
  });
}

function renderStatsHistory() {
  const canvas = document.getElementById('statsHistoryChart');
  if (!canvas) return;
  const { labels, income, expense, balance } = buildHistorySeries(8);
  if (state.statsHistoryChart) state.statsHistoryChart.destroy();
  if (!labels.length) { state.statsHistoryChart = null; return; }
  state.statsHistoryChart = new Chart(canvas.getContext('2d'), {
    type:'bar',
    data:{labels,datasets:[
      {label:'Ingresos',data:income,backgroundColor:COLOR_HISTORY_INCOME,borderRadius:5},
      {label:'Gastos',data:expense,backgroundColor:COLOR_HISTORY_EXPENSE,borderRadius:5},
      {label:'Balance',data:balance,type:'line',borderColor:COLOR_HISTORY_BALANCE,backgroundColor:COLOR_HISTORY_BALANCE,tension:.28,pointRadius:3}
    ]},
    options:{responsive:true,maintainAspectRatio:false,interaction:{mode:'index',intersect:false},plugins:{legend:{labels:{color:'#cbd5e1'}}},scales:{x:{ticks:{color:'#94a3b8'},grid:{display:false}},y:{ticks:{color:'#94a3b8'},grid:{color:'rgba(148,163,184,.10)'}}}}
  });
}

function renderStatsAccounts() {
  const root = document.getElementById('statsAccountsList');
  if (!root) return;
  const expenses = getVisibleMonthTxs().filter(tx => tx.type === 'expense');
  const totals = new Map();
  expenses.forEach(tx => totals.set(tx.accountId || '', (totals.get(tx.accountId || '') || 0) + (tx.amountCents || 0)));
  const total = expenses.reduce((s,tx)=>s+(tx.amountCents||0),0);
  const rows = state.accounts.map(account => ({account,cents:totals.get(account.id)||0})).sort((a,b)=>b.cents-a.cents);
  root.innerHTML = rows.length ? rows.map(({account,cents}) => {
    const pct = total ? cents/total*100 : 0;
    return `<div class="stats-account-row"><div class="stats-account-row__top"><span>${account.type === 'cash' ? '💶' : '🏦'} ${escapeHtml(account.name)}</span><strong>${centsToEUR(cents)} <small>${pct.toFixed(1)}%</small></strong></div><div class="stats-account-bar"><span style="width:${Math.min(100,pct)}%"></span></div></div>`;
  }).join('') : '<div class="stats-empty">No hay cuentas.</div>';
}

export function renderStatistics() {
  const label = document.getElementById('statsMonthLabel');
  if (label) label.textContent = el.currentMonth?.textContent || '';
  renderStatsCategories();
  renderStatsHistory();
  renderStatsAccounts();
}

function initR4Statistics() {
  document.querySelectorAll('[data-stats-tab]').forEach(btn => btn.addEventListener('click', () => {
    const tab = btn.dataset.statsTab;
    document.querySelectorAll('[data-stats-tab]').forEach(x => x.classList.toggle('is-active', x === btn));
    document.querySelectorAll('[data-stats-panel]').forEach(x => x.classList.toggle('is-active', x.dataset.statsPanel === tab));
    if (tab === 'evolution') setTimeout(renderStatsHistory,0);
  }));
}
window.addEventListener('DOMContentLoaded', initR4Statistics);
