import {
  monthNames,
  todayISO,
  toMonthKey,
  parseAmountToCents,
  centsToEUR,
  escapeHtml
} from './core-utils.js';

import {
  CATEGORIES,
  CATEGORY_BY_ID,
  COLOR_HISTORY_INCOME,
  COLOR_HISTORY_EXPENSE,
  COLOR_HISTORY_BALANCE
} from './categories.js';

import {
  initTransactionsListener,
  saveTransaction,
  deleteTransaction,
  isTransactionsReady,
  isPartOfSeries,
  fetchAllTransactions,
  stopTransactionsListener
} from './transactions-service.js';
import { computeRequiredFromDate, syncTransactionsWindow } from './app/data-window.js';

import {
  initAccountsListener,
  ensureDefaultAccounts,
  updateAccountOpeningBalance,
  DEFAULT_ACCOUNT_IDS,
  stopAccountsListener
} from './accounts-service.js';

import { state, APP_VERSION } from './app/state.js';
import { el } from './app/dom.js';
import { initBackup } from './features/backup.js';
import { initShortcutToken } from './features/shortcut-token.js';
import { notify, notifyError } from './app/notify.js';
import {
  getActiveAccounts,
  calculateAccountBalance,
  buildWealthHistorySeries
} from './app/balances.js';
import './features/maintenance.js';
import { initAuthUI } from './features/auth-ui.js';
import { renderStatistics } from './features/statistics.js';
import { getVisibleMonthTxs, buildHistorySeries } from './app/selectors.js';
import {
  ensureTesseractLoaded,
  parseTextToCandidates
} from './features/ocr-parser.js';
import { getShortcutExpenseFromUrl } from './features/shortcuts.js';
import {
  suggestExpenseCategory,
  initMerchantSuggestions
} from './features/merchants.js';

// ===== SPLASH CONTROL =====
function hideSplash() {
  const sp = document.getElementById('splash');
  if (!sp) return;
  sp.classList.add('hide');   // solo ocultar, sin eliminar
}

function showSplash() {
  const sp = document.getElementById('splash');
  if (!sp) return;
  sp.classList.remove('hide'); // mostrar como overlay/spinner
}

/**
 * @typedef {Object} InternalTx
 * @property {string} id
 * @property {'income'|'expense'|'transfer'} type
 * @property {number} amountCents       // céntimos
 * @property {string} categoryId
 * @property {string} date              // ISO YYYY-MM-DD
 * @property {string} [merchant]
 * @property {string|null} [accountId]
 * @property {string|null} [fromAccountId]
 * @property {string|null} [toAccountId]
 * @property {string} [paymentCard]
 * @property {string} [note]
 * @property {'manual'|'apple_pay'|'ocr'|'import'} [source]
 * @property {{freq: 'monthly'|'weekly', endsOn: (string|null)}|null} [recurring]
 */


// =============================
// 2. Estado global y referencias DOM
// =============================

if (el.appVersion) {
  el.appVersion.textContent = APP_VERSION;
}

// Animación del logotipo al entrar (vía transición)
function showLogoWithTransition() {
  const logo = document.querySelector('.brand-logo');
  if (!logo) return;

  // Quitamos por si acaso
  logo.classList.remove('brand-logo--visible');

  // Esperamos al siguiente frame para asegurar que el estilo inicial (opacity 0)
  // se ha aplicado antes de añadir la clase visible → transición garantizada
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      logo.classList.add('brand-logo--visible');
    });
  });
}

// Cuando el DOM está listo
document.addEventListener('DOMContentLoaded', () => {
  showLogoWithTransition();
});

// Cuando la página vuelve a mostrarse (PWA / volver atrás, etc.)
window.addEventListener('pageshow', () => {
  showLogoWithTransition();
});


// =============================
// 3. Mes visible y helpers UI
// =============================

function updateMonthLabel() {
  const [y, m] = state.month.split('-').map(Number);
  el.monthLabel.textContent = `${monthNames[m - 1]} ${y}`;
}

function changeMonth(delta) {
  const [y, m] = state.month.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  state.month = toMonthKey(d);
  updateMonthLabel();
  refreshList();
  syncTransactionsWindow();
}

function initCategoryOptions(forType) {
  const txType = forType || (el.radioIncome.checked ? 'income' : 'expense');

  el.selectCategory.innerHTML = '';
  const frag = document.createDocumentFragment();

  CATEGORIES
    .filter(c => c.type === txType)
    .forEach(c => {
      const opt = document.createElement('option');
      opt.value = c.id;
      opt.textContent = `${c.emoji} ${c.name}`;
      frag.appendChild(opt);
    });

  el.selectCategory.appendChild(frag);

  // Categoría por defecto
  if (txType === 'expense') {
    el.selectCategory.value = 'other_exp';
  }
}


// =============================
// Menú hamburguesa de la barra
// =============================
el.btnMenu?.addEventListener('click', (e) => {
  e.stopPropagation();
  el.toolbarMenu?.classList.toggle('toolbar-menu--open');
});

// Cerrar el menú al hacer clic fuera
document.addEventListener('click', (e) => {
  if (!el.toolbarMenu?.classList.contains('toolbar-menu--open')) return;

  // Si hacemos click dentro del menú o en el botón, no cerrar
  if (e.target.closest('#toolbarMenu') || e.target.closest('#btnMenu')) return;

  el.toolbarMenu.classList.remove('toolbar-menu--open');
});


// =============================
// 4. Renderizado principal
// =============================




// Construye la tarjeta HTML de un movimiento
function renderTxCard(tx, { compact = false } = {}) {
  const isTransfer = tx.type === 'transfer';
  const fromAccount = isTransfer ? state.accounts.find(a => a.id === tx.fromAccountId) : null;
  const toAccount = isTransfer ? state.accounts.find(a => a.id === tx.toAccountId) : null;
  const cat = isTransfer
    ? { name: 'Transferencia', emoji: '↔️' }
    : (CATEGORY_BY_ID[tx.categoryId] || {
        name: 'Sin categoría',
        emoji: tx.type === 'income' ? '➕' : '➖'
      });

  const li = document.createElement('li');
  li.className = `tx ${tx.type}${compact ? ' tx--compact' : ''}`;
  li.dataset.id = tx.id;

  const emojiDiv = document.createElement('div');
  emojiDiv.className = 'emoji';
  emojiDiv.textContent = cat.emoji;

  const mainDiv = document.createElement('div');
  mainDiv.className = 'main';

  const titleDiv = document.createElement('div');
  titleDiv.className = 'title';
  titleDiv.textContent = isTransfer ? 'Transferencia' : (tx.merchant || tx.note || cat.name);

  const subDiv = document.createElement('div');
  subDiv.className = 'sub';

    const d = tx.date
    ? new Date(tx.date + 'T00:00:00')
    : new Date();


  // categoría + fecha en la línea pequeña
  const subParts = isTransfer
    ? [
        `${fromAccount?.name || 'Cuenta'} → ${toAccount?.name || 'Cuenta'}`,
        tx.note || '',
        d.toLocaleDateString('es-ES')
      ].filter(Boolean)
    : [
        cat.name,
        state.accounts.find(a => a.id === tx.accountId)?.name || '',
        tx.merchant ? tx.note : '',
        d.toLocaleDateString('es-ES')
      ].filter(Boolean);

subDiv.textContent = subParts.join(' • ');

  mainDiv.appendChild(titleDiv);
  mainDiv.appendChild(subDiv);

  const amountDiv = document.createElement('div');
  amountDiv.className = 'amount';
  amountDiv.textContent =
    isTransfer ? centsToEUR(tx.amountCents) : ((tx.type === 'expense' ? '-' : '+') + ' ' + centsToEUR(tx.amountCents));

  const actionsDiv = document.createElement('div');
  actionsDiv.className = 'actions';

  const btnEdit = document.createElement('button');
  btnEdit.type = 'button';
  btnEdit.textContent = 'Editar';
  btnEdit.addEventListener('click', () => openEditDialog(tx));

  const btnDelete = document.createElement('button');
  btnDelete.type = 'button';
  btnDelete.textContent = 'Eliminar';
  btnDelete.classList.add('danger');
  btnDelete.addEventListener('click', () => openDeleteDialog(tx.id));

  actionsDiv.appendChild(btnEdit);
  actionsDiv.appendChild(btnDelete);

  li.appendChild(emojiDiv);
  li.appendChild(mainDiv);
  li.appendChild(amountDiv);
  if (!compact) {
    li.appendChild(actionsDiv);
  } else {
    li.classList.add('tx--clickable');
    li.tabIndex = 0;
    li.setAttribute('role', 'button');
    li.addEventListener('click', () => openEditDialog(tx));
    li.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openEditDialog(tx);
      }
    });
  }

  return li;
}


// Render lista + totales + gráfico
function refreshList() {
  const list = getVisibleMonthTxs();
  const hasTx = list.length > 0;
  toggleEmptyState(hasTx);
  // ----- Lista + estado vacío -----
  el.txList.innerHTML = '';
  if (!list.length) {
  } else {
    const frag = document.createDocumentFragment();
    list.slice(0, 8).forEach(tx => frag.appendChild(renderTxCard(tx, { compact: true })));
    el.txList.appendChild(frag);
  }

  // ----- Totales y agregados por categoría (solo gastos en el donut base) -----
  let inc = 0;
  let exp = 0;
  const byCategory = {};

  for (const tx of list) {
    const amount = tx.amountCents || 0;

    if (tx.type === 'income') {
      // INGRESOS: solo suman al total de ingresos
      inc += amount;
    } else if (tx.type === 'expense') {
      // GASTOS: suman a gastos + donut. Las transferencias quedan fuera.
      exp += amount;
      const catId = tx.categoryId || 'other_exp';
      byCategory[catId] = (byCategory[catId] || 0) + amount;
    }
  }

  el.totalsIncome.textContent  = centsToEUR(inc);
  el.totalsExpense.textContent = centsToEUR(exp);
  el.totalsBalance.textContent = centsToEUR(inc - exp);

  // KPI: porcentaje de ingresos gastados
  const kpi = document.getElementById('kpiSpendRate');
  if (inc > 0) {
    const rate = (exp / inc) * 100;
    kpi.textContent = `Este mes has gastado el ${rate.toFixed(1)}% de tus ingresos`;
  } else {
    kpi.textContent = '';
  }


  // R2: los gráficos dejan de pertenecer a Inicio.
  // Conservamos sus funciones para reutilizarlas en Estadísticas (R4).

  renderWealthCard();
  if (!document.getElementById('movementsView')?.hidden) renderAllMovements();
  if (!document.getElementById('statsView')?.hidden) renderStatistics();
  if (!document.getElementById('wealthView')?.hidden) renderWealthPage();

  // Si el diálogo de histórico está abierto, lo refrescamos
  if (el.dlgHistory?.open) {
    renderHistoryChart();
  }
}

function toggleEmptyState(hasTx) {
  // Empty state de la LISTA
  if (el.emptyState) {
    el.emptyState.classList.toggle('hidden', hasTx);
  }

  const showCharts = hasTx;

  if (el.chartEmpty) {
    el.chartEmpty.classList.toggle('hidden', showCharts);
  }
}


// =============================
// 4.1 Histórico de meses (diálogo)
// =============================


function renderHistoryChart() {
  if (!el.historyCanvas) return;

  const { labels, income, expense, balance } = buildHistorySeries(8);

  // Si no hay datos, destruimos el gráfico anterior y listo
  if (!labels.length) {
    if (state.chartHistory) {
      state.chartHistory.destroy();
      state.chartHistory = null;
    }
    return;
  }

  const ctx = el.historyCanvas.getContext('2d');

  if (state.chartHistory) {
    state.chartHistory.destroy();
    state.chartHistory = null;
  }

  state.chartHistory = new Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          label: 'Ingresos',
          data: income,
          backgroundColor: COLOR_HISTORY_INCOME,
          borderRadius: 4
        },
        {
          label: 'Gastos',
          data: expense,
          backgroundColor: COLOR_HISTORY_EXPENSE,
          borderRadius: 4
        },
        {
          label: 'Saldo',
          data: balance,
          type: 'line',
          borderColor: COLOR_HISTORY_BALANCE,
          borderWidth: 2,
          tension: 0.3,
          pointRadius: 3
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        x: {
          grid: { display: false },
          ticks: { color: '#e5e7eb' }
        },
        y: {
          grid: { color: 'rgba(148, 163, 184, 0.2)' },
          ticks: {
            color: '#e5e7eb',
            callback(value) {
              const n = Number(value);
              if (Number.isNaN(n)) return value;
              return n.toLocaleString('es-ES', {
                minimumFractionDigits: 0,
                maximumFractionDigits: 0
              }) + ' €';
            }
          }
        }
      },
      plugins: {
        legend: {
          labels: {
            color: '#e5e7eb',
            boxWidth: 12,
            boxHeight: 12
          }
        },
        tooltip: {
          callbacks: {
            label(ctx) {
              const v = ctx.parsed.y;
              return `${ctx.dataset.label}: ${centsToEUR(Math.round(v * 100))}`;
            }
          }
        }
      }
    }
  });
}


// =============================
// 5. Inicialización básica UI
// =============================

initCategoryOptions();

function getSelectedTxType() {
  if (el.radioTransfer?.checked) return 'transfer';
  return el.radioIncome?.checked ? 'income' : 'expense';
}

function updateTransactionFormMode() {
  const type = getSelectedTxType();
  const isTransfer = type === 'transfer';

  if (!isTransfer) initCategoryOptions(type);

  if (el.merchantField) el.merchantField.hidden = isTransfer;
  if (el.accountField) el.accountField.hidden = isTransfer;
  if (el.categoryField) el.categoryField.hidden = isTransfer;
  if (el.recurringField) el.recurringField.hidden = isTransfer || el.dlgTx?.dataset.seriesInstance === '1';
  if (el.transferFields) el.transferFields.hidden = !isTransfer;

  if (el.selectCategory) el.selectCategory.required = !isTransfer;
  if (el.selectAccount) el.selectAccount.required = !isTransfer;
  if (el.selectFromAccount) el.selectFromAccount.required = isTransfer;
  if (el.selectToAccount) el.selectToAccount.required = isTransfer;

  if (isTransfer) renderTransferAccountOptions();
}

if (el.radioIncome && el.radioExpense) {
  el.radioIncome.addEventListener('change', updateTransactionFormMode);
  el.radioExpense.addEventListener('change', updateTransactionFormMode);
  el.radioTransfer?.addEventListener('change', updateTransactionFormMode);
}

state.month = toMonthKey(new Date());
updateMonthLabel();
refreshList();

// Navegación de meses
el.btnPrevMonth?.addEventListener('click', () => changeMonth(-1));
el.btnNextMonth?.addEventListener('click', () => changeMonth(1));


// =============================
// 5.5 Cuentas y saldos
// =============================


function renderWealthCard() {
  if (!el.wealthCard || !el.wealthTotal || !el.wealthBreakdown) return;

  const accounts = getActiveAccounts();
  const balances = accounts.map(account => ({
    account,
    balance: calculateAccountBalance(account)
  }));
  const total = balances.reduce((sum, item) => sum + item.balance, 0);

  el.wealthTotal.textContent = centsToEUR(total);
  el.wealthBreakdown.innerHTML = '';

  for (const { account, balance } of balances) {
    const item = document.createElement('div');
    item.className = 'wealth-account';
    const icon = account.type === 'cash' ? '💶' : '🏦';
    item.innerHTML = `
      <span class="wealth-account__name">${icon} ${escapeHtml(account.name)}</span>
      <strong class="wealth-account__value">${centsToEUR(balance)}</strong>
    `;
    el.wealthBreakdown.appendChild(item);
  }

  el.wealthCard.classList.toggle('wealth-card--empty', balances.length === 0);
}




function formatShortDate(iso) {
  if (!iso) return '';
  const [, m, d] = iso.split('-');
  return `${d}/${m}`;
}

function renderWealthDialog() {
  if (!el.dlgWealth) return;
  const balances = getActiveAccounts().map(account => ({ account, balance: calculateAccountBalance(account) }));
  const total = balances.reduce((sum, x) => sum + x.balance, 0);
  if (el.wealthDialogTotal) el.wealthDialogTotal.textContent = centsToEUR(total);

  if (el.wealthDistribution) {
    el.wealthDistribution.innerHTML = balances.map(({account,balance}) => {
      const pct = total > 0 && balance > 0 ? (balance / total * 100) : 0;
      const icon = account.type === 'cash' ? '💶' : '🏦';
      return `<div class="wealth-dist-row"><div><strong>${icon} ${escapeHtml(account.name)}</strong><span>${centsToEUR(balance)}</span></div><strong>${pct.toFixed(1).replace('.', ',')}%</strong></div>`;
    }).join('');
  }

  const series = buildWealthHistorySeries();
  const first = series.values[0] ?? total;
  const last = series.values.at(-1) ?? total;
  const diff = last - first;
  const pct = first !== 0 ? diff / Math.abs(first) * 100 : 0;
  if (el.wealthChangeAmount) el.wealthChangeAmount.textContent = `${diff >= 0 ? '+' : ''}${centsToEUR(diff)}`;
  if (el.wealthChangePct) el.wealthChangePct.textContent = `${pct >= 0 ? '+' : ''}${pct.toFixed(1).replace('.', ',')} %`;

  if (state.chartWealth) { state.chartWealth.destroy(); state.chartWealth = null; }
  if (el.wealthHistoryCanvas && series.labels.length && window.Chart) {
    state.chartWealth = new Chart(el.wealthHistoryCanvas, {
      type: 'line',
      data: { labels: series.labels.map(formatShortDate), datasets: [{ label: 'Patrimonio', data: series.values.map(v => v/100), tension: .3, fill: false }] },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => centsToEUR(Math.round(c.parsed.y*100)) } } }, scales: { x: { ticks: { maxTicksLimit: 6 } }, y: { ticks: { callback: v => `${v.toLocaleString('es-ES')} €` } } } }
    });
  }

  if (el.wealthAccountsList) {
    el.wealthAccountsList.innerHTML = '';
    for (const {account,balance} of balances) {
      const pct = total > 0 && balance > 0 ? balance/total*100 : 0;
      const btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'wealth-account-row';
      btn.innerHTML = `<span><strong>${account.type === 'cash' ? '💶' : '🏦'} ${escapeHtml(account.name)}</strong><small>${pct.toFixed(0)}% de tu dinero</small></span><span><strong>${centsToEUR(balance)}</strong><b>›</b></span>`;
      btn.addEventListener('click', () => openAccountDetail(account.id));
      el.wealthAccountsList.appendChild(btn);
    }
  }
}

function renderWealthPage() {
  const balances = getActiveAccounts().map(account => ({
    account,
    balance: calculateAccountBalance(account)
  }));
  const total = balances.reduce((sum, item) => sum + item.balance, 0);

  const totalEl = document.getElementById('wealthPageTotal');
  if (totalEl) totalEl.textContent = centsToEUR(total);

  const distribution = document.getElementById('wealthPageDistribution');
  if (distribution) {
    distribution.innerHTML = balances.map(({account,balance}) => {
      const pct = total > 0 && balance > 0 ? balance / total * 100 : 0;
      const icon = account.type === 'cash' ? '💶' : '🏦';
      return `<div class="wealth-page-dist-row"><div><strong>${icon} ${escapeHtml(account.name)}</strong><span>${centsToEUR(balance)}</span></div><strong>${pct.toFixed(1).replace('.', ',')}%</strong></div>`;
    }).join('');
  }

  const series = buildWealthHistorySeries();
  const first = series.values[0] ?? total;
  const last = series.values.at(-1) ?? total;
  const diff = last - first;
  const pct = first !== 0 ? diff / Math.abs(first) * 100 : 0;
  document.getElementById('wealthPageChangeAmount').textContent = `${diff >= 0 ? '+' : ''}${centsToEUR(diff)}`;
  document.getElementById('wealthPageChangePct').textContent = `${pct >= 0 ? '+' : ''}${pct.toFixed(1).replace('.', ',')} %`;

  if (state.wealthPageChart) state.wealthPageChart.destroy();
  const canvas = document.getElementById('wealthPageChart');
  if (canvas && series.labels.length && window.Chart) {
    state.wealthPageChart = new Chart(canvas.getContext('2d'), {
      type:'line',
      data:{labels:series.labels.map(formatShortDate),datasets:[{
        label:'Patrimonio',data:series.values.map(v=>v/100),tension:.32,fill:true,
        borderWidth:2,pointRadius:2,backgroundColor:'rgba(99,102,241,.10)',borderColor:'#818cf8'
      }]},
      options:{responsive:true,maintainAspectRatio:false,plugins:{legend:{display:false},tooltip:{callbacks:{label:c=>centsToEUR(Math.round(c.parsed.y*100))}}},scales:{x:{ticks:{maxTicksLimit:7,color:'#94a3b8'},grid:{display:false}},y:{ticks:{color:'#94a3b8',callback:v=>`${v.toLocaleString('es-ES')} €`},grid:{color:'rgba(148,163,184,.10)'}}}}
    });
  }

  const list = document.getElementById('wealthPageAccountsList');
  if (list) {
    list.innerHTML = '';
    for (const {account,balance} of balances) {
      const pctAccount = total > 0 && balance > 0 ? balance/total*100 : 0;
      const btn = document.createElement('button');
      btn.type='button';
      btn.className='wealth-page-account-row';
      btn.innerHTML=`<span><strong>${account.type==='cash'?'💶':'🏦'} ${escapeHtml(account.name)}</strong><small>${pctAccount.toFixed(0)}% de tu dinero</small></span><span><strong>${centsToEUR(balance)}</strong><b>›</b></span>`;
      btn.addEventListener('click',()=>openAccountDetail(account.id));
      list.appendChild(btn);
    }
  }
}

function initR5WealthPage() {
  document.getElementById('btnManageAccountsFromWealth')?.addEventListener('click', () => {
    openAccountsDialog();
  });
}
window.addEventListener('DOMContentLoaded', initR5WealthPage);
initShortcutToken();

function openAccountDetail(accountId) {
  const account = state.accounts.find(a => a.id === accountId);
  if (!account || !el.dlgAccountDetail || !el.accountDetailContent) return;
  const balance = calculateAccountBalance(account);
  const cutoff = account.initialBalanceDate || '';
  let income=0, expense=0, transfers=0, adjustments=0;
  const today = todayISO();
  const related = state.txs.filter(tx => {
    if (!tx.date || (cutoff && tx.date <= cutoff)) return false;
    if (tx.date > today) return false; // cuotas futuras: aún no afectan al saldo
    if (tx.type === 'transfer') return tx.fromAccountId === account.id || tx.toAccountId === account.id;
    return tx.accountId === account.id;
  }).sort((a,b) => (b.date || '').localeCompare(a.date || ''));
  for (const tx of related) {
    const amount=Number(tx.amountCents)||0;
    if (tx.type==='income') income+=amount;
    else if (tx.type==='expense') expense+=amount;
    else if (tx.type==='transfer') transfers += tx.toAccountId===account.id ? amount : -amount;
    else if (tx.type==='adjustment') adjustments += amount;
  }
  const recent = related.slice(0,8).map(tx => {
    let label = tx.merchant || tx.note || (tx.type==='transfer' ? 'Transferencia' : tx.type==='adjustment' ? 'Ajuste de saldo' : tx.type==='income' ? 'Ingreso' : 'Gasto');
    let sign = tx.type==='income' ? '+' : tx.type==='expense' ? '-' : tx.type==='adjustment' ? ((Number(tx.amountCents)||0)>=0 ? '+' : '') : (tx.toAccountId===account.id ? '+' : '-');
    return `<div class="account-detail-tx"><span><strong>${escapeHtml(label)}</strong><small>${escapeHtml(tx.date || '')}</small></span><strong>${sign}${centsToEUR(Number(tx.amountCents)||0)}</strong></div>`;
  }).join('') || '<p class="sub">Sin movimientos posteriores al saldo inicial.</p>';
  el.accountDetailContent.innerHTML = `<div class="account-detail-hero"><span>${account.type==='cash'?'💶':'🏦'} ${escapeHtml(account.name)}</span><strong>${centsToEUR(balance)}</strong><small>Saldo actual</small></div><h4>Desde el inicio</h4><div class="account-detail-stats"><div><span>Ingresos</span><strong>${income === 0 ? centsToEUR(0) : `+${centsToEUR(income)}`}</strong></div><div><span>Gastos</span><strong>${expense === 0 ? centsToEUR(0) : `-${centsToEUR(expense)}`}</strong></div><div><span>Transferencias</span><strong>${transfers === 0 ? centsToEUR(0) : `${transfers > 0 ? '+' : ''}${centsToEUR(transfers)}`}</strong></div><div><span>Ajustes</span><strong>${adjustments === 0 ? centsToEUR(0) : `${adjustments > 0 ? '+' : ''}${centsToEUR(adjustments)}`}</strong></div></div><button type="button" class="account-adjust-btn" id="btnAdjustAccountBalance"><span class="account-adjust-icon" aria-hidden="true">⚖</span><span>Ajustar saldo</span></button><h4>Movimientos recientes</h4>${recent}`;
  el.dlgAccountDetail.showModal();
  document.getElementById('btnAdjustAccountBalance')?.addEventListener('click', () => openBalanceAdjustmentDialog(account.id));
}

async function saveBalanceAdjustment(accountId, realBalanceCents, note = '') {
  const account = state.accounts.find(a => a.id === accountId);
  if (!account) throw new Error('Cuenta no encontrada');
  const current = calculateAccountBalance(account);
  const difference = realBalanceCents - current;
  if (difference === 0) return false;
  await saveTransaction({
    type: 'adjustment', amountCents: difference, category: null,
    date: todayISO(), merchant: '', accountId,
    fromAccountId: null, toAccountId: null, paymentCard: '',
    note: note || 'Ajuste de saldo', source: 'manual',
    recurringFreq: '', recurringEndsOn: ''
  }, null);
  return true;
}

function openBalanceAdjustmentDialog(accountId) {
  const account = state.accounts.find(a => a.id === accountId);
  if (!account || !el.dlgBalanceAdjustment) return;
  const current = calculateAccountBalance(account);
  el.dlgBalanceAdjustment.dataset.accountId = accountId;
  if (el.adjustAccountName) el.adjustAccountName.textContent = `${account.type==='cash'?'💶':'🏦'} ${account.name}`;
  if (el.adjustCurrentBalance) el.adjustCurrentBalance.textContent = centsToEUR(current);
  if (el.adjustRealBalance) el.adjustRealBalance.value = (current / 100).toFixed(2).replace('.', ',');
  if (el.adjustDifference) el.adjustDifference.textContent = centsToEUR(0);
  if (el.adjustNote) el.adjustNote.value = '';
  el.dlgBalanceAdjustment.showModal();
}

function refreshAdjustmentDifference() {
  const account = state.accounts.find(a => a.id === el.dlgBalanceAdjustment?.dataset.accountId);
  if (!account || !el.adjustDifference) return;
  const real = parseAmountToCents(el.adjustRealBalance?.value || '');
  if (Number.isNaN(real)) { el.adjustDifference.textContent = '—'; return; }
  const diff = real - calculateAccountBalance(account);
  el.adjustDifference.textContent = `${diff > 0 ? '+' : ''}${centsToEUR(diff)}`;
}


function renderAccountsBalanceDialog() {
  if (!el.accountsBalanceList) return;
  el.accountsBalanceList.innerHTML = '';

  for (const account of getActiveAccounts()) {
    const card = document.createElement('section');
    card.className = 'account-balance-card';
    const icon = account.type === 'cash' ? '💶' : '🏦';
    const current = calculateAccountBalance(account);

    card.innerHTML = `
      <div class="account-balance-head">
        <div><strong>${icon} ${escapeHtml(account.name)}</strong><span>Saldo actual calculado</span></div>
        <strong class="account-current">${centsToEUR(current)}</strong>
      </div>
      <label class="field">
        <span>Saldo real al cierre (€)</span>
        <input class="account-opening" type="text" inputmode="decimal" value="${(Number(account.initialBalanceCents || 0) / 100).toFixed(2).replace('.', ',')}">
      </label>
      <label class="field">
        <span>Fecha de cierre</span>
        <input class="account-date" type="date" value="${account.initialBalanceDate || todayISO()}">
      </label>
      <button type="button" class="account-save">Guardar saldo</button>
    `;

    card.querySelector('.account-save').addEventListener('click', async () => {
      const amountInput = card.querySelector('.account-opening');
      const dateInput = card.querySelector('.account-date');
      const cents = parseAmountToCents(amountInput.value);
      if (!Number.isFinite(cents)) { notify('Introduce un saldo válido.', { type: 'warning' }); return; }
      if (!dateInput.value) { notify('Selecciona una fecha de cierre.', { type: 'warning' }); return; }

      showSplash();
      try {
        await updateAccountOpeningBalance(account.id, cents, dateInput.value);
      } catch (err) {
        console.error(err);
        notifyError('Error guardando el saldo', err);
      } finally {
        hideSplash();
      }
    });

    el.accountsBalanceList.appendChild(card);
  }
}

// =============================
// 6. Diálogo de alta / edición
// =============================


function renderAccountOptions({ selectedId = null, allowUnassigned = false } = {}) {
  if (!el.selectAccount) return;

  const accounts = getActiveAccounts();
  el.selectAccount.innerHTML = '';

  if (allowUnassigned) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = 'Sin asignar';
    el.selectAccount.appendChild(option);
  }

  for (const account of accounts) {
    const option = document.createElement('option');
    option.value = account.id;
    option.textContent = `${account.type === 'cash' ? '💶' : '🏦'} ${account.name}`;
    el.selectAccount.appendChild(option);
  }

  if (selectedId && accounts.some(account => account.id === selectedId)) {
    el.selectAccount.value = selectedId;
  } else if (allowUnassigned && !selectedId) {
    el.selectAccount.value = '';
  } else if (accounts.some(account => account.id === DEFAULT_ACCOUNT_IDS.MAIN)) {
    el.selectAccount.value = DEFAULT_ACCOUNT_IDS.MAIN;
  } else if (accounts.length) {
    el.selectAccount.value = accounts[0].id;
  }

  el.selectAccount.disabled = accounts.length === 0;
}

function renderTransferAccountOptions({ fromId = null, toId = null } = {}) {
  const accounts = getActiveAccounts();
  const fill = (select, selectedId) => {
    if (!select) return;
    select.innerHTML = '';
    for (const account of accounts) {
      const option = document.createElement('option');
      option.value = account.id;
      option.textContent = `${account.type === 'cash' ? '💶' : '🏦'} ${account.name}`;
      select.appendChild(option);
    }
    if (selectedId && accounts.some(a => a.id === selectedId)) select.value = selectedId;
  };

  fill(el.selectFromAccount, fromId || DEFAULT_ACCOUNT_IDS.CASH);
  const defaultTo = toId || (accounts.some(a => a.id === DEFAULT_ACCOUNT_IDS.MAIN) ? DEFAULT_ACCOUNT_IDS.MAIN : accounts.find(a => a.id !== el.selectFromAccount?.value)?.id);
  fill(el.selectToAccount, defaultTo);
}

function resetFormForNew() {
  el.form.reset();

  if (el.inputMerchant) {
    el.inputMerchant.value = '';
  }

  if (el.inputPaymentCard) {
    el.inputPaymentCard.value = '';
  }

  renderAccountOptions({ selectedId: DEFAULT_ACCOUNT_IDS.MAIN });

  if (el.btnCancelTx) {
    el.btnCancelTx.textContent = 'Cancelar';
  }

  el.radioIncome.checked = true;
  el.radioExpense.checked = false;
  if (el.radioTransfer) el.radioTransfer.checked = false;

  el.dlgTx.dataset.seriesInstance = '';
  initCategoryOptions('income');
  renderTransferAccountOptions();
  updateTransactionFormMode();

  el.inputDate.value = todayISO();
  el.recurringFreq.value = '';
  el.recurringEndsOn.value = '';

  el.dlgTitle.textContent = 'Nuevo movimiento';
  el.dlgTx.dataset.editingId = '';
  el.dlgTx.dataset.seriesInstance = '';
  el.dlgTx.dataset.source = 'manual';

  if (el.btnDeleteTx) {
    el.btnDeleteTx.hidden = true;
  }
}

function setDefaultRecurringEndIfNeeded() {
  if (!el.recurringFreq || !el.recurringEndsOn || !el.inputDate) return;

  const freq = el.recurringFreq.value;
  const currentEnd = (el.recurringEndsOn.value || '').trim();
  const baseDateStr = el.inputDate.value;

  // Solo si es mensual, no hay fecha fin puesta y tenemos fecha base
  if (!freq || currentEnd || !baseDateStr) return;

  const baseDate = new Date(baseDateStr + 'T00:00:00');
  if (Number.isNaN(baseDate.getTime())) return;

  const nextYear = new Date(baseDate);
  nextYear.setFullYear(nextYear.getFullYear() + 1);

  const yyyy = nextYear.getFullYear();
  const mm = String(nextYear.getMonth() + 1).padStart(2, '0');
  const dd = String(nextYear.getDate()).padStart(2, '0');

  el.recurringEndsOn.value = `${yyyy}-${mm}-${dd}`;
}



function openEditDialog(tx) {
  el.form.reset();
  // Las cuotas generadas de una serie no tienen su propia repetición
  el.dlgTx.dataset.seriesInstance = (tx.seriesId && tx.seriesId !== tx.id) ? '1' : '';
  el.radioIncome.checked = tx.type === 'income';
  el.radioExpense.checked = tx.type === 'expense';
  if (el.radioTransfer) el.radioTransfer.checked = tx.type === 'transfer';

  if (tx.type !== 'transfer') initCategoryOptions(tx.type);
  renderTransferAccountOptions({ fromId: tx.fromAccountId || null, toId: tx.toAccountId || null });
  updateTransactionFormMode();

  el.inputAmount.value = (tx.amountCents / 100).toString().replace('.', ',');
  el.inputDate.value = tx.date || todayISO();


  if (tx.type !== 'transfer') {
    el.selectCategory.value = tx.categoryId || (tx.type === 'income' ? 'other_inc' : 'other_exp');
  }
  el.inputNote.value = tx.note || '';

  if (el.inputMerchant) {
  el.inputMerchant.value = tx.merchant || '';
}

if (el.inputPaymentCard) {
  el.inputPaymentCard.value = tx.paymentCard || '';
}

if (tx.type !== 'transfer') {
  renderAccountOptions({
    selectedId: tx.accountId || null,
    allowUnassigned: !tx.accountId
  });
}

  if (tx.recurring && tx.recurring.freq) {
    el.recurringFreq.value = tx.recurring.freq;
    el.recurringEndsOn.value = tx.recurring.endsOn || '';
  } else {
    el.recurringFreq.value = '';
    el.recurringEndsOn.value = '';
  }

  el.dlgTitle.textContent = 'Editar movimiento';
el.dlgTx.dataset.editingId = tx.id;
el.dlgTx.dataset.source = tx.source || 'manual';

if (el.btnDeleteTx) {
  el.btnDeleteTx.hidden = false;
}

if (el.btnCancelTx) {
  el.btnCancelTx.textContent = 'Cancelar';
}

el.dlgTx.showModal();
}


function openDeleteDialog(id) {
  el.dlgConfirmDelete.dataset.id = id;
  el.dlgConfirmDelete.showModal();
}

el.fabAdd?.addEventListener('click', () => {
  resetFormForNew();
  el.dlgTx.showModal();
});

el.btnDeleteTx?.addEventListener('click', () => {
  const id = el.dlgTx.dataset.editingId;
  if (!id) return;
  el.dlgTx.close();
  openDeleteDialog(id);
});

el.btnCancelTx?.addEventListener('click', () => {
  el.dlgTx.close();
});

el.btnCancelDelete?.addEventListener('click', () => {
  el.dlgConfirmDelete.close();
});

el.btnConfirmDelete?.addEventListener('click', async () => {
  const id = el.dlgConfirmDelete.dataset.id;
  el.dlgConfirmDelete.close();
  if (!id) return;

  if (!isTransactionsReady()) {
    notify('Cashly aún se está conectando. Espera un momento y vuelve a intentarlo.', { type: 'warning' });
    return;
  }

  const tx = state.txs.find(t => t.id === id);
  const withFuture = isPartOfSeries(tx)
    ? confirm('Este movimiento se repite. ¿Borrar también las cuotas posteriores?\n\nAceptar: este y los siguientes\nCancelar: solo este')
    : false;

  try {
    await deleteTransaction(id, { withFuture });
  } catch (e) {
    console.error(e);
    notifyError('Error eliminando', e);
  }
});


// Guardar movimiento
el.form?.addEventListener('submit', async (e) => {
  e.preventDefault();

  const fd = new FormData(el.form);
  const raw = Object.fromEntries(fd.entries());

  const amountCents = parseAmountToCents(raw.amount);
  if (!raw.amount || isNaN(amountCents)) {
    notify('Importe inválido', { type: 'warning' });
    return;
  }
  if (!raw.date) {
    notify('Fecha requerida', { type: 'warning' });
    return;
  }
  if (raw.recurringFreq && raw.recurringEndsOn && raw.recurringEndsOn < raw.date) {
    notify('La fecha "Hasta" de la repetición no puede ser anterior a la fecha del movimiento.', { type: 'warning' });
    return;
  }

  const type = raw.type === 'transfer' ? 'transfer' : (raw.type === 'income' ? 'income' : 'expense');

  // --- lógica de recurrentes ---
  let recurringFreq = type === 'transfer' ? '' : (raw.recurringFreq || '');
  let recurringEndsOn = type === 'transfer' ? '' : (raw.recurringEndsOn || '').trim();

  // Si se repite y no han indicado fecha fin, poner por defecto 1 año después
  if (recurringFreq && !recurringEndsOn) {
    const baseDate = new Date(raw.date + 'T00:00:00');
    if (!Number.isNaN(baseDate.getTime())) {
      const nextYear = new Date(baseDate);
      nextYear.setFullYear(nextYear.getFullYear() + 1);

      const yyyy = nextYear.getFullYear();
      const mm = String(nextYear.getMonth() + 1).padStart(2, '0');
      const dd = String(nextYear.getDate()).padStart(2, '0');

      recurringEndsOn = `${yyyy}-${mm}-${dd}`;
    }
  }

  const payload = {
    type,
    amountCents,
    category: type === 'transfer' ? null : (raw.category || (type === 'income' ? 'other_inc' : 'other_exp')),
    date: raw.date,
    merchant: type === 'transfer' ? '' : (raw.merchant?.trim() || ''),
    accountId: type === 'transfer' ? null : (raw.accountId || null),
    fromAccountId: type === 'transfer' ? (raw.fromAccountId || null) : null,
    toAccountId: type === 'transfer' ? (raw.toAccountId || null) : null,
    paymentCard: type === 'transfer' ? '' : (raw.paymentCard?.trim() || ''),
    note: raw.note?.trim() || '',
    source: el.dlgTx.dataset.source || 'manual',
    recurringFreq,
    recurringEndsOn
  };
  if (!isTransactionsReady()) {
    notify('Cashly aún se está conectando. Espera un momento y vuelve a intentarlo.', { type: 'warning' });
    return;
  }

  const editingId = el.dlgTx.dataset.editingId || null;

  if (type === 'transfer') {
    if (!payload.fromAccountId || !payload.toAccountId) {
      notify('Selecciona la cuenta de origen y la de destino.', { type: 'warning' });
      return;
    }
    if (payload.fromAccountId === payload.toAccountId) {
      notify('La cuenta de origen y la de destino deben ser distintas.', { type: 'warning' });
      return;
    }
  } else if (!editingId && !payload.accountId) {
    notify('Selecciona una cuenta para el movimiento.', { type: 'warning' });
    return;
  }

  // Si se edita un movimiento de una serie recurrente, preguntar si los
  // cambios se aplican también a las cuotas futuras.
  let applyToFuture = false;
  const editingTx = editingId ? state.txs.find(t => t.id === editingId) : null;
  if (editingTx && isPartOfSeries(editingTx)) {
    const fieldsChanged =
      editingTx.type !== payload.type ||
      editingTx.amountCents !== payload.amountCents ||
      (editingTx.categoryId ?? null) !== (payload.category ?? null) ||
      (editingTx.merchant || '') !== payload.merchant ||
      (payload.accountId !== null && (editingTx.accountId ?? null) !== payload.accountId) ||
      (editingTx.paymentCard || '') !== payload.paymentCard ||
      (editingTx.note || '') !== payload.note;
    const recurrenceChanged =
      (editingTx.recurring?.freq || '') !== (payload.recurringFreq || '') ||
      (editingTx.recurring?.endsOn || '') !== (payload.recurringEndsOn || '') ||
      (!!editingTx.recurring && editingTx.date !== payload.date);
    // Si cambia la repetición, las cuotas futuras se regeneran con los datos nuevos
    if (fieldsChanged && !recurrenceChanged) {
      applyToFuture = confirm('Este movimiento se repite. ¿Aplicar también los cambios a las cuotas posteriores?\n\nAceptar: este y los siguientes\nCancelar: solo este');
    }
  }

  // 1️⃣ Cerrar el diálogo ANTES de empezar el guardado
  el.dlgTx.close();

  // 2️⃣ Mostrar siempre la pantalla de carga mientras se guarda
  showSplash();

  try {
    const result = await saveTransaction(payload, editingId, { applyToFuture });
    if (result?.truncatedAt) {
      notify(`La repetición se ha generado hasta el ${result.truncatedAt} (límite máximo). Podrás ampliarla más adelante editando el movimiento original.`, { type: 'info' });
    }
  } catch (e2) {
    console.error(e2);
    notifyError('Error al guardar', e2);
  } finally {
    // 3️⃣ Ocultar pantalla de carga al terminar
    hideSplash();
  }
});




// =============================
// 7. Vista completa de movimientos
// =============================
const r3MovementState = { filter: 'all', search: '' };

function getFilteredMovementTxs() {
  const monthTxs = getVisibleMonthTxs();
  const q = r3MovementState.search.trim().toLocaleLowerCase('es');
  return monthTxs.filter(tx => {
    if (r3MovementState.filter !== 'all' && tx.type !== r3MovementState.filter) return false;
    if (!q) return true;
    const cat = CATEGORY_BY_ID[tx.categoryId]?.name || '';
    const account = state.accounts.find(a => a.id === tx.accountId)?.name || '';
    const from = state.accounts.find(a => a.id === tx.fromAccountId)?.name || '';
    const to = state.accounts.find(a => a.id === tx.toAccountId)?.name || '';
    return [tx.merchant, tx.note, cat, account, from, to, tx.date]
      .filter(Boolean).join(' ').toLocaleLowerCase('es').includes(q);
  });
}

function renderAllMovements() {
  const listEl = document.getElementById('allTxList');
  if (!listEl) return;
  const txs = getFilteredMovementTxs();
  listEl.innerHTML = '';
  const frag = document.createDocumentFragment();
  txs.forEach(tx => frag.appendChild(renderTxCard(tx, { compact: true })));
  listEl.appendChild(frag);
  document.getElementById('allTxEmpty')?.classList.toggle('hidden', txs.length > 0);
  const meta = document.getElementById('movementResultsMeta');
  if (meta) meta.textContent = `${txs.length} ${txs.length === 1 ? 'movimiento' : 'movimientos'} · ${el.currentMonth?.textContent || ''}`;
}

function showR3View(target) {
  const home = document.getElementById('homeView');
  const movements = document.getElementById('movementsView');
  const stats = document.getElementById('statsView');
  const wealth = document.getElementById('wealthView');
  if (!home || !movements) return;

  const movementMode = target === 'movements';
  const statsMode = target === 'stats';
  const wealthMode = target === 'wealth';

  home.hidden = movementMode || statsMode || wealthMode;
  movements.hidden = !movementMode;
  if (stats) stats.hidden = !statsMode;
  if (wealth) wealth.hidden = !wealthMode;

  if (movementMode) renderAllMovements();
  if (statsMode) renderStatistics();
  if (wealthMode) renderWealthPage();

  if (movementMode || statsMode || wealthMode) {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
}

function initR3Movements() {
  document.querySelectorAll('[data-tx-filter]').forEach(btn => {
    btn.addEventListener('click', () => {
      r3MovementState.filter = btn.dataset.txFilter || 'all';
      document.querySelectorAll('[data-tx-filter]').forEach(x => x.classList.toggle('is-active', x === btn));
      renderAllMovements();
    });
  });
  document.getElementById('movementSearch')?.addEventListener('input', event => {
    r3MovementState.search = event.target.value || '';
    renderAllMovements();
  });
  document.getElementById('btnNewMovementTop')?.addEventListener('click', () => el.fabAdd?.click());
}
window.addEventListener('DOMContentLoaded', initR3Movements);



// =============================
// 8. Arranque: conexión con Firebase y carga de datos
// =============================

const pendingShortcutExpense = getShortcutExpenseFromUrl(todayISO);

document.addEventListener('firebase-ready', async () => {
  const { user } = window.__firebase || {};

  if (user && el.authInfo) {
    el.authInfo.textContent =
      `Conectado • ${user.email || user.uid.slice(0, 8)}`;
  }

  try {
    // 1) Cuentas primero: sus fechas de saldo inicial deciden desde cuándo
    //    hay que cargar movimientos.
    let resolveAccountsReady;
    const accountsReady = new Promise(resolve => { resolveAccountsReady = resolve; });

    await initAccountsListener((accountList) => {
      state.accounts = accountList;
      resolveAccountsReady();

      // Mantiene sincronizado el selector si las cuentas cambian.
      if (!el.dlgTx?.open) {
        renderAccountOptions({ selectedId: DEFAULT_ACCOUNT_IDS.MAIN });
        renderTransferAccountOptions();
      }
      if (el.dlgOcr?.open) renderOcrAccountOptions();
      renderWealthCard();
      if (el.dlgAccounts?.open) renderAccountsBalanceDialog();
      if (el.dlgWealth?.open) renderWealthDialog();

      // Si una cuenta tiene un saldo inicial más antiguo, ampliamos la carga
      syncTransactionsWindow();
    });

    await accountsReady;
    await ensureDefaultAccounts(todayISO());

    // 2) Movimientos: solo la ventana necesaria (no todo el histórico)
    await initTransactionsListener((txList) => {
      state.txs = txList;
      refreshList();
    }, {
      fromDate: computeRequiredFromDate(),
      onError: (err) => notifyError('Error sincronizando movimientos', err)
    });

    hideSplash();

    if (pendingShortcutExpense) {
      openShortcutExpenseDialog(pendingShortcutExpense);
    }
  } catch (err) {
    hideSplash();
    notifyError('Error cargando tus datos', err);
  }
});



// =============================
// 9. Copias de seguridad / CSV y atajos de Apple Pay
// =============================
initBackup({
  state,
  el,
  saveTransaction,
  fetchAllTransactions,
  isTransactionsReady,
  todayISO,
  CATEGORY_BY_ID
});

// Sugerencias y autocategorización de comercios viven en features/merchants.js.

function openShortcutExpenseDialog(expense) {
  if (!expense || !el.dlgTx || !el.form) return;

  resetFormForNew();

  el.radioExpense.checked = true;
  el.radioIncome.checked = false;

  initCategoryOptions('expense');

  el.inputAmount.value = expense.amount;
  el.inputDate.value = expense.date;
  el.inputMerchant.value = expense.merchant;
  if (el.inputPaymentCard) {
    el.inputPaymentCard.value = expense.paymentCard || '';
  }
  el.inputNote.value = '';

  const suggestedCategory =
    suggestExpenseCategory(expense.merchant);

  const categoryExists = Array.from(
    el.selectCategory.options
  ).some(option => option.value === suggestedCategory);

  el.selectCategory.value = categoryExists
    ? suggestedCategory
    : 'other_exp';

  el.recurringFreq.value = '';
  el.recurringEndsOn.value = '';

  el.dlgTitle.textContent = 'Revisar gasto';
  el.dlgTx.dataset.editingId = '';
  el.dlgTx.dataset.seriesInstance = '';
  el.dlgTx.dataset.source = 'apple_pay';

  if (el.btnDeleteTx) {
    el.btnDeleteTx.hidden = true;
  }

  if (el.btnCancelTx) {
    el.btnCancelTx.textContent = 'Descartar';
  }

  el.dlgTx.showModal();

  // Elimina importe y comercio de la barra de direcciones.
  window.history.replaceState(
    {},
    document.title,
    window.location.pathname
  );
}

// =============================
// Limpieza avanzada de transacciones por rango de fechas
// =============================




// =============================
// 10. Autenticación (features/auth-ui.js)
// =============================

initAuthUI({
  onSignedOut: () => {
    stopTransactionsListener();
    stopAccountsListener();
    state.txs = [];
    state.accounts = [];
    refreshList();
  }
});

// =============================
// 11. Importación por OCR (parser en features/ocr-parser.js)
// =============================

let ocrCandidates = [];

// Carga perezosa de Tesseract la primera vez

// Detecta un importe y si es negativo (por guion)

// Usa la fecha de hoy si no detectamos nada en el texto


// Render de candidatos en el diálogo OCR
function renderCandidatesForImport(candidates) {
  ocrCandidates = candidates;
  el.ocrPreview.innerHTML = '';
  const list = document.createElement('ul');
  list.style.listStyle = 'none';
  list.style.padding = '0';

  candidates.forEach((tx, i) => {
    const li = document.createElement('li');
    li.style.margin = '6px 0';
    li.style.padding = '8px';
    li.style.border = '1px solid #334155';
    li.style.borderRadius = '8px';

    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.checked = true;
    chk.dataset.index = String(i);
    chk.style.marginRight = '6px';

    const label = document.createElement('span');
    label.textContent =
      `${tx.type === 'income' ? '+' : '-'} ${centsToEUR(tx.amountCents)} • ` +
      `${tx.date} • ${tx.merchant}`;

    li.appendChild(chk);
    li.appendChild(label);
    list.appendChild(li);
  });

  el.ocrPreview.appendChild(list);
  el.ocrImport.disabled = !candidates.length;
}


function renderOcrAccountOptions() {
  if (!el.ocrAccount) return;
  const accounts = getActiveAccounts();
  const current = el.ocrAccount.value;
  el.ocrAccount.innerHTML = '<option value="">Selecciona una cuenta</option>';
  for (const account of accounts) {
    const option = document.createElement('option');
    option.value = account.id;
    option.textContent = `${account.type === 'cash' ? '💶' : '🏦'} ${account.name}`;
    el.ocrAccount.appendChild(option);
  }
  const preferred = current && accounts.some(a => a.id === current)
    ? current
    : (accounts.find(a => a.id === DEFAULT_ACCOUNT_IDS.MAIN)?.id || accounts[0]?.id || '');
  el.ocrAccount.value = preferred;
}

// Eventos OCR
el.btnOcr?.addEventListener('click', () => {
  renderOcrAccountOptions();
  el.ocrFiles.click();
});

el.ocrCancel?.addEventListener('click', () => {
  el.dlgOcr.close();
  el.ocrPreview.innerHTML = '';
  el.ocrStatus.textContent = 'Listo';
  ocrCandidates = [];
});

// Cuando se cambia la frecuencia recurrente
el.recurringFreq?.addEventListener('change', () => {
  setDefaultRecurringEndIfNeeded();
});

// Cuando se cambia la fecha, si es mensual y no hay fecha fin, recalcular
el.inputDate?.addEventListener('change', () => {
  setDefaultRecurringEndIfNeeded();
});

function applyMerchantCategorySuggestion() {
  if (!el.radioExpense.checked) return;

  const merchant = el.inputMerchant?.value?.trim();

  if (!merchant) {
    el.selectCategory.value = 'other_exp';
    return;
  }

  const suggestedCategory = suggestExpenseCategory(merchant);

  const availableCategories = Array.from(el.selectCategory.options)
    .map(option => option.value);

  if (availableCategories.includes(suggestedCategory)) {
    el.selectCategory.value = suggestedCategory;
  } else {
    el.selectCategory.value = 'other_exp';
  }
}

initMerchantSuggestions({
  state,
  el,
  CATEGORY_BY_ID,
  onBlurCategorySuggestion: applyMerchantCategorySuggestion
});

el.ocrFiles?.addEventListener('change', async (e) => {
  const files = Array.from(e.target.files || []);
  if (!files.length) return;

  el.dlgOcr.showModal();
  el.ocrStatus.textContent = 'Preparando OCR...';
  el.ocrPreview.innerHTML = '';
  el.ocrImport.disabled = true;

  try {
    const TesseractModule = await ensureTesseractLoaded();

    const results = [];

    for (const [idx, file] of files.entries()) {
      el.ocrStatus.textContent = `Procesando imagen ${idx + 1}/${files.length}...`;

      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });

      const { data } = await TesseractModule.recognize(
        dataUrl,
        'spa+eng',
        {
          logger: m => {
            if (m.status) {
              el.ocrStatus.textContent =
                `Imagen ${idx + 1}/${files.length}: ${m.status} ${Math.round((m.progress || 0) * 100)}%`;
            }
          }
        }
      );

      results.push(data.text || '');
    }

    const candidates = results.flatMap(text => parseTextToCandidates(text));
    if (!candidates.length) {
      el.ocrStatus.textContent = 'No se detectaron importes. Prueba a recortar mejor la zona de movimientos.';
      el.ocrImport.disabled = true;
      return;
    }

    renderCandidatesForImport(candidates);
    el.ocrStatus.textContent = `Detectados ${candidates.length} movimientos`;
  } catch (err) {
    console.error(err);
    notifyError('Error OCR', err);
    el.dlgOcr.close();
  } finally {
    el.ocrFiles.value = '';
  }
});

// Importar candidatos seleccionados
el.ocrImport?.addEventListener('click', async () => {
  if (!isTransactionsReady()) {
    notify('Cashly aún se está conectando. Espera un momento y vuelve a intentarlo.', { type: 'warning' });
    return;
  }

  const accountId = el.ocrAccount?.value || '';
  if (!accountId) {
    notify('Selecciona la cuenta en la que quieres importar los movimientos.', { type: 'warning' });
    return;
  }

  const checkboxes = el.ocrPreview.querySelectorAll('input[type="checkbox"]');
  const toImport = [];

  checkboxes.forEach((chk) => {
    if (!chk.checked) return;
    const idx = Number(chk.dataset.index);
    const tx = ocrCandidates[idx];
    if (!tx) return;

    toImport.push({
  type: tx.type,
  amountCents: tx.amountCents,
  category:
    tx.categoryId ||
    (tx.type === 'income' ? 'other_inc' : 'other_exp'),
  date: tx.date,
  merchant: tx.merchant || '',
  accountId,
  paymentCard: '',
  note: '',
  source: 'ocr',
  recurringFreq: '',
  recurringEndsOn: ''
});
  });

  if (!toImport.length) {
    notify('No hay movimientos seleccionados', { type: 'warning' });
    return;
  }

  try {
    const promises = toImport.map(t => saveTransaction(t, null));
    await Promise.all(promises);
    el.dlgOcr.close();
    el.ocrPreview.innerHTML = '';
    ocrCandidates = [];
  } catch (err) {
    console.error(err);
    notifyError('Error importando movimientos', err);
  }
});

// =============================
// 12. Diálogos de cuentas, patrimonio e histórico
// =============================

function openAccountsDialog() {
  if (el.toolbarMenu) {
    el.toolbarMenu.classList.remove('toolbar-menu--open');
    el.toolbarMenu.classList.remove('open');
  }

  renderAccountsBalanceDialog();

  if (el.dlgAccounts && !el.dlgAccounts.open) {
    el.dlgAccounts.showModal();
  }
}

el.btnAccounts?.addEventListener('click', (event) => {
  event.preventDefault();
  event.stopPropagation();
  openAccountsDialog();
});
el.wealthCard?.addEventListener('click', () => {
  document.querySelector('[data-r1-nav="wealth"]')?.click();
});
el.btnCloseWealth?.addEventListener('click', () => el.dlgWealth?.close());
el.adjustRealBalance?.addEventListener('input', refreshAdjustmentDifference);
el.btnCancelBalanceAdjustment?.addEventListener('click', () => el.dlgBalanceAdjustment?.close());
el.btnSaveBalanceAdjustment?.addEventListener('click', async () => {
  const accountId = el.dlgBalanceAdjustment?.dataset.accountId;
  const real = parseAmountToCents(el.adjustRealBalance?.value || '');
  if (!accountId || Number.isNaN(real)) { notify('Introduce un saldo real válido.', { type: 'warning' }); return; }
  try {
    const changed = await saveBalanceAdjustment(accountId, real, el.adjustNote?.value.trim() || '');
    el.dlgBalanceAdjustment?.close();
    if (!changed) { notify('El saldo ya coincide con Cashly.', { type: 'info' }); return; }
    // El listener de Firestore refrescará los saldos; cerramos el detalle para evitar mostrar datos antiguos.
    el.dlgAccountDetail?.close();
  } catch (err) { console.error(err); notifyError('Error ajustando saldo', err); }
});

el.btnCloseAccountDetail?.addEventListener('click', () => el.dlgAccountDetail?.close());

el.btnCloseAccounts?.addEventListener('click', () => {
  el.dlgAccounts?.close();
});

el.btnOpenHistory?.addEventListener('click', () => {
  if (!el.dlgHistory) return;
  el.dlgHistory.showModal();

  // Renderizamos el gráfico justo al abrir (el canvas ya tiene tamaño)
  setTimeout(() => {
    renderHistoryChart();
  }, 0);
});

el.btnCloseHistory?.addEventListener('click', () => {
  el.dlgHistory?.close();
});


// =============================
// 13. Navegación entre pestañas
// =============================
function initR1Navigation(){
  const setActive = (target) => {
    document.querySelectorAll('[data-r1-nav]').forEach(btn => {
      btn.classList.toggle('is-active', btn.dataset.r1Nav === target);
    });
  };
  document.querySelectorAll('[data-r1-nav]').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.r1Nav;
      if (target === 'home') {
        setActive('home');
        showR3View('home');
        window.scrollTo({top:0, behavior:'smooth'});
        return;
      }
      if (target === 'movements') {
        setActive('movements');
        showR3View('movements');
        return;
      }
      if (target === 'wealth') {
        setActive('wealth');
        showR3View('wealth');
        return;
      }
      if (target === 'stats') {
        setActive('stats');
        showR3View('stats');
      }
    });
  });
  document.getElementById('dlgWealth')?.addEventListener('close', () => setActive('home'));
  document.getElementById('dlgHistory')?.addEventListener('close', () => setActive('home'));
}
window.addEventListener('DOMContentLoaded', () => {
  initR1Navigation();
  document.getElementById('btnViewAllMovements')?.addEventListener('click', () => {
    document.querySelector('[data-r1-nav="movements"]')?.click();
  });
});
