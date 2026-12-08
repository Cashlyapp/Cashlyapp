import { notify, notifyError } from '../app/notify.js';
export function initBackup({
  state,
  el,
  saveTransaction,
  fetchAllTransactions,
  isTransactionsReady,
  todayISO,
  CATEGORY_BY_ID
}) {
  // Las exportaciones descargan TODO el histórico (la app solo tiene en
  // memoria los meses recientes).
  el.btnExport?.addEventListener('click', async () => {
    let allTxs;
    try {
      allTxs = await fetchAllTransactions();
    } catch (err) {
      notifyError('Error preparando la copia de seguridad', err);
      return;
    }
    const data = JSON.stringify(allTxs, null, 2);
    const blob = new Blob([data], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cashly-${todayISO()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  el.btnExportCSV?.addEventListener('click', async () => {
    try {
      const allTxs = await fetchAllTransactions();
      exportCSV({ ...state, txs: allTxs }, CATEGORY_BY_ID);
    } catch (err) {
      notifyError('Error exportando CSV', err);
    }
  });

  el.fileImport?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const text = await file.text();
      const json = JSON.parse(text);
      if (!Array.isArray(json)) {
        notify('El JSON debe ser un array de transacciones', { type: 'warning' });
        return;
      }

      if (!isTransactionsReady()) {
        notify('Cashly aún se está conectando. Espera un momento y vuelve a intentarlo.', { type: 'warning' });
        return;
      }

      const promises = [];
      for (const item of json) {
        if (!item.type || !item.amountCents || !item.date) continue;

        promises.push(saveTransaction({
          type: item.type === 'transfer'
            ? 'transfer'
            : (item.type === 'income' ? 'income' : 'expense'),
          amountCents: item.amountCents,
          category: item.type === 'transfer'
            ? null
            : (item.categoryId || (item.type === 'income' ? 'other_inc' : 'other_exp')),
          date: typeof item.date === 'string' ? item.date.slice(0, 10) : todayISO(),
          merchant: item.type === 'transfer' ? '' : (item.merchant || ''),
          accountId: item.type === 'transfer' ? null : (item.accountId || null),
          fromAccountId: item.type === 'transfer' ? (item.fromAccountId || null) : null,
          toAccountId: item.type === 'transfer' ? (item.toAccountId || null) : null,
          paymentCard: item.type === 'transfer' ? '' : (item.paymentCard || ''),
          note: item.note || '',
          source: item.source || 'import',
          recurringFreq: '',
          recurringEndsOn: ''
        }, null));
      }

      await Promise.all(promises);
      notify(`Importadas ${promises.length} transacciones`, { type: 'success' });
    } catch (err) {
      console.error(err);
      notifyError('Error al importar JSON', err);
    } finally {
      e.target.value = '';
    }
  });
}

export function exportCSV(state, CATEGORY_BY_ID) {
  const rows = [
    ['Fecha','Tipo','Cuenta','Desde','Hacia','Categoría','Descripción','Importe']
  ];

  state.txs.forEach(t => {
    const accountName = state.accounts.find(a => a.id === t.accountId)?.name || '';
    const fromName = state.accounts.find(a => a.id === t.fromAccountId)?.name || '';
    const toName = state.accounts.find(a => a.id === t.toAccountId)?.name || '';
    rows.push([
      t.date,
      t.type,
      accountName,
      fromName,
      toName,
      CATEGORY_BY_ID[t.categoryId]?.name || '',
      t.note || '',
      (t.amountCents / 100).toFixed(2)
    ]);
  });

  const csv = rows.map(r => r.join(',')).join('\n');

  const blob = new Blob([csv], { type:'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'cashly_movimientos.csv';
  a.click();
  URL.revokeObjectURL(url);
}
