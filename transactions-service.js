// Capa de acceso a Firestore para transacciones

let _db = null;
let _user = null;
let _col = null;
let _fs = null;          // módulo de firestore (collection, addDoc, etc.)
let _unsubscribe = null; // para cancelar el onSnapshot si hiciera falta

function toLocalISODate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Normaliza el nombre de un comercio para utilizarlo como ID de documento.
 */
function normalizeMerchantKey(value) {
  if (typeof value !== 'string') {
    return '';
  }

  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

// =============================
// Recurrencias
// =============================

// Límite de seguridad de cuotas generadas por adelantado
const MAX_YEARS_BY_FREQ = { monthly: 10, weekly: 3 };

function addYearsISO(iso, years) {
  const d = new Date(iso + 'T00:00:00');
  d.setFullYear(d.getFullYear() + years);
  return toLocalISODate(d);
}

/**
 * Devuelve las fechas de las cuotas posteriores a startISO (sin incluirla).
 * - Mensual: mismo día del mes que la fecha inicial (si el mes es más corto,
 *   el último día del mes: 31 → 30 / 28...).
 * - Semanal: cada 7 días.
 * @returns {{dates: string[], truncatedAt: (string|null)}}
 */
export function buildOccurrenceDates(startISO, freq, endsOnISO) {
  const start = new Date(startISO + 'T00:00:00');
  if (Number.isNaN(start.getTime()) || !MAX_YEARS_BY_FREQ[freq]) {
    return { dates: [], truncatedAt: null };
  }

  const maxEnd = addYearsISO(startISO, MAX_YEARS_BY_FREQ[freq]);
  let end = /^\d{4}-\d{2}-\d{2}$/.test(endsOnISO || '') ? endsOnISO : addYearsISO(startISO, 1);
  let truncatedAt = null;
  if (end > maxEnd) {
    truncatedAt = maxEnd;
    end = maxEnd;
  }

  const dates = [];
  const day = start.getDate();
  for (let i = 1; ; i++) {
    let d;
    if (freq === 'monthly') {
      const y = start.getFullYear();
      const m = start.getMonth() + i;
      const lastDay = new Date(y, m + 1, 0).getDate();
      d = new Date(y, m, Math.min(day, lastDay));
    } else {
      d = new Date(start);
      d.setDate(d.getDate() + 7 * i);
    }
    const iso = toLocalISODate(d);
    if (iso > end) break;
    dates.push(iso);
  }
  return { dates, truncatedAt };
}

// Campos que se copian del movimiento original a cada cuota
function instanceFields(tx) {
  return {
    type: tx.type,
    amountCents: tx.amountCents,
    categoryId: tx.categoryId ?? null,
    merchant: tx.merchant || '',
    accountId: tx.accountId ?? null,
    fromAccountId: null,
    toAccountId: null,
    paymentCard: tx.paymentCard || '',
    note: tx.note || '',
    source: tx.source || 'manual'
  };
}

// Ejecuta operaciones en lotes (Firestore admite 500 por lote)
async function commitInBatches(ops) {
  const { writeBatch } = _fs;
  for (let i = 0; i < ops.length; i += 450) {
    const batch = writeBatch(_db);
    ops.slice(i, i + 450).forEach(op => op(batch));
    await batch.commit();
  }
}

function sameRecurring(a, b) {
  return (a?.freq || '') === (b?.freq || '') && (a?.endsOn || '') === (b?.endsOn || '');
}

/**
 * Devuelve las cuotas (no el original) de la serie a la que pertenece un movimiento.
 * Soporta series antiguas sin seriesId: se localizan por tipo, categoría, importe,
 * cuenta y comercio, con fecha día 1 posterior al original y dentro del fin.
 */
async function findSeriesInstances(txId, txData) {
  const { query, where, getDocs } = _fs;
  const seriesId = txData.seriesId || null;

  if (seriesId) {
    const snap = await getDocs(query(_col, where('seriesId', '==', seriesId)));
    return snap.docs
      .filter(d => d.id !== seriesId)
      .map(d => ({ ref: d.ref, id: d.id, ...mapDocToTx(d) }));
  }

  // Serie antigua: solo si este movimiento es el original
  if (!txData.recurring || !txData.recurring.freq) return [];
  const origin = mapDocToTx({ id: txId, data: () => txData });
  const snap = await getDocs(query(
    _col,
    where('type', '==', txData.type),
    where('amountCents', '==', txData.amountCents)
  ));
  const endsOn = txData.recurring.endsOn || '9999-12-31';
  return snap.docs
    .map(d => ({ ref: d.ref, id: d.id, raw: d.data() || {}, ...mapDocToTx(d) }))
    .filter(t =>
      t.id !== txId &&
      !t.raw.seriesId &&
      !t.raw.recurring &&
      (t.categoryId ?? null) === (txData.categoryId ?? null) &&
      (t.accountId ?? null) === (txData.accountId ?? null) &&
      (t.merchant || '') === (txData.merchant || '') &&
      t.date > origin.date &&
      t.date <= endsOn &&
      t.date.endsWith('-01')
    );
}

/**
 * Indica si un movimiento (en memoria) forma parte de una serie recurrente.
 */
export function isPartOfSeries(tx) {
  return !!(tx && (tx.seriesId || (tx.recurring && tx.recurring.freq)));
}

/**
 * @typedef {Object} InternalTx
 * @property {string} id
 * @property {'income'|'expense'|'transfer'|'adjustment'} type
 * @property {number} amountCents
 * @property {string} categoryId
 * @property {string} date
 * @property {string} [merchant]
 * @property {string|null} [accountId]
 * @property {string|null} [fromAccountId]
 * @property {string|null} [toAccountId]
 * @property {string} [paymentCard]
 * @property {string} [note]
 * @property {'manual'|'apple_pay'|'ocr'|'import'} [source]
 * @property {{freq: 'monthly'|'weekly', endsOn: (string|null)}|null} [recurring]
 * @property {string} [seriesId] id del movimiento original de la serie recurrente
 */
function mapDocToTx(docSnap) {
  const data = docSnap.data() || {};
  const dateField = data.date;
  let dateISO;

  if (typeof dateField === 'string') {
    // Ya viene como "YYYY-MM-DD"
    dateISO = dateField.slice(0, 10);
  } else if (dateField && typeof dateField.toDate === 'function') {
    // Timestamp de Firestore → Date local → cadena local
    dateISO = toLocalISODate(dateField.toDate());
  } else {
    // Por seguridad, hoy
    dateISO = toLocalISODate(new Date());
  }

  return {
    id: docSnap.id,
    ...data,
    date: dateISO // SIEMPRE string en memoria
  };
}



function ensureReady() {
  if (!_db || !_user || !_col || !_fs) {
    throw new Error('Servicio de transacciones no inicializado');
  }
}

/**
 * Devuelve true si el servicio está listo para hacer operaciones
 */
export function isTransactionsReady() {
  return !!(_db && _user && _col && _fs);
}

// =============================
// Carga de movimientos por ventana de fechas
// =============================
// En lugar de descargar todo el histórico en cada arranque, se escucha solo
// desde una fecha (fromDate) en adelante. La ventana se amplía bajo demanda
// (al ir a meses anteriores) y fetchAllTransactions() descarga todo para
// exportaciones y mantenimiento.

let _callback = null;
let _onError = null;
let _fromDate = null;        // null = sin límite (todo el histórico)
let _unsubLegacy = null;
let _stringTxs = [];         // fechas guardadas como "YYYY-MM-DD"
let _legacyTxs = [];         // fechas antiguas guardadas como Timestamp

function createdAtMillis(tx) {
  const c = tx.createdAt;
  if (c && typeof c.toMillis === 'function') return c.toMillis();
  return 0;
}

function sortTxs(list) {
  return list.sort((a, b) =>
    (b.date || '').localeCompare(a.date || '') ||
    createdAtMillis(b) - createdAtMillis(a)
  );
}

function emit() {
  if (!_callback) return;
  const legacy = _fromDate ? _legacyTxs.filter(t => t.date >= _fromDate) : _legacyTxs;
  const ids = new Set(_stringTxs.map(t => t.id));
  const merged = _stringTxs.concat(legacy.filter(t => !ids.has(t.id)));
  _callback(sortTxs(merged));
}

function handleListenerError(err) {
  console.error('Firestore transactions error:', err);
  if (_onError) _onError(err);
}

function stopListeners() {
  if (_unsubscribe) { _unsubscribe(); _unsubscribe = null; }
  if (_unsubLegacy) { _unsubLegacy(); _unsubLegacy = null; }
}

/**
 * (Re)arranca los listeners desde fromDate. Resuelve cuando llegan los
 * primeros datos de ambos listeners.
 */
function startListeners(fromDate) {
  const { onSnapshot, query, orderBy, where, Timestamp } = _fs;
  stopListeners();
  _fromDate = fromDate || null;

  const q = _fromDate
    ? query(_col, where('date', '>=', _fromDate), orderBy('date', 'desc'), orderBy('createdAt', 'desc'))
    : query(_col, orderBy('date', 'desc'), orderBy('createdAt', 'desc'));

  // Salvaguarda: movimientos muy antiguos con la fecha como Timestamp no
  // entran en el filtro de texto; se escuchan aparte (normalmente, ninguno).
  const qLegacy = query(_col, where('date', '>=', Timestamp.fromMillis(0)));

  return new Promise((resolve) => {
    let mainReady = false;
    let legacyReady = false;
    const maybeResolve = () => { if (mainReady && legacyReady) resolve(); };

    _unsubscribe = onSnapshot(q, (snap) => {
      _stringTxs = snap.docs.map(mapDocToTx);
      if (!mainReady) { mainReady = true; maybeResolve(); }
      emit();
    }, (err) => {
      handleListenerError(err);
      mainReady = true; maybeResolve();
    });

    _unsubLegacy = onSnapshot(qLegacy, (snap) => {
      _legacyTxs = snap.docs.map(mapDocToTx);
      if (!legacyReady) { legacyReady = true; maybeResolve(); }
      emit();
    }, (err) => {
      handleListenerError(err);
      legacyReady = true; maybeResolve();
    });
  });
}

/**
 * Inicializa el listener de transacciones del usuario actual.
 * Llama a callbackOnData(lista) cada vez que hay cambios.
 * @param {(list: InternalTx[]) => void} callbackOnData
 * @param {{fromDate?: (string|null), onError?: (err: any) => void}} [options]
 */
export async function initTransactionsListener(callbackOnData, { fromDate = null, onError = null } = {}) {
  if (!window.__firebase) {
    throw new Error('Firebase no inicializado todavía');
  }

  const { db, user } = window.__firebase;
  if (!db || !user) {
    throw new Error('Faltan db o user en __firebase');
  }

  _db = db;
  _user = user;

  if (!_fs) {
    _fs = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
  }

  _col = _fs.collection(_db, 'users', _user.uid, 'transactions');
  _callback = callbackOnData;
  _onError = onError;

  await startListeners(fromDate);
}

/** Deja de escuchar cambios (al cerrar sesión). */
export function stopTransactionsListener() {
  stopListeners();
  _callback = null;
  _stringTxs = [];
  _legacyTxs = [];
}

/** Fecha desde la que hay movimientos cargados (null = todo el histórico). */
export function getLoadedFromDate() {
  return _fromDate;
}

/**
 * Garantiza que están cargados los movimientos desde `fromDate`
 * (null = todo). Si ya lo están, no hace nada.
 * @returns {Promise<boolean>} true si ha tenido que ampliar la carga
 */
export async function ensureTransactionsLoadedFrom(fromDate) {
  ensureReady();
  const alreadyLoaded = _fromDate === null || (fromDate && fromDate >= _fromDate);
  if (alreadyLoaded) return false;
  await startListeners(fromDate || null);
  return true;
}

/**
 * Descarga TODOS los movimientos una vez (para exportar, CSV, limpieza...).
 * @returns {Promise<InternalTx[]>}
 */
export async function fetchAllTransactions() {
  ensureReady();
  const snap = await _fs.getDocs(_col);
  return sortTxs(snap.docs.map(mapDocToTx));
}

/**
 * Crea o actualiza una transacción
 * formData es el objeto que ya construyes en main.js
 * options.applyToFuture: al editar un movimiento de una serie, aplica también
 *   los cambios (importe, categoría, cuenta...) a sus cuotas futuras.
 * Devuelve { truncatedAt } si la serie se ha recortado por el límite de seguridad.
 */
export async function saveTransaction(formData, editingId, options = {}) {
  ensureReady();
  const {
    serverTimestamp,
    doc,
    runTransaction
  } = _fs;

  const isTransfer = formData.type === 'transfer';
  const isAdjustment = formData.type === 'adjustment';
  const baseTx = {
    type: formData.type,
    amountCents: formData.amountCents,
    categoryId: (isTransfer || isAdjustment) ? null : formData.category,
    date: formData.date,
    merchant: (isTransfer || isAdjustment) ? '' : (formData.merchant || ''),
    accountId: isTransfer ? null : (formData.accountId ?? null),
    fromAccountId: isTransfer ? (formData.fromAccountId ?? null) : null,
    toAccountId: isTransfer ? (formData.toAccountId ?? null) : null,
    paymentCard: (isTransfer || isAdjustment) ? '' : (formData.paymentCard || ''),
    note: formData.note || '',
    source: formData.source || 'manual',
    recurring: !isTransfer && !isAdjustment && formData.recurringFreq
      ? {
          freq: formData.recurringFreq,
          endsOn: formData.recurringEndsOn || null
        }
      : null,
  };

  // 1) EDICIÓN: actualiza el documento y aprende el comercio si procede
  if (editingId) {
    const txRef = doc(
      _db,
      'users',
      _user.uid,
      'transactions',
      editingId
    );

    const merchantKey = normalizeMerchantKey(baseTx.merchant);
    let previousTx = null;
    let finalTx = null;

    await runTransaction(_db, async (transaction) => {
      const currentTxSnapshot = await transaction.get(txRef);

      if (!currentTxSnapshot.exists()) {
        throw new Error('La transacción que intentas editar ya no existe');
      }

      const currentTx = currentTxSnapshot.data() || {};
      previousTx = currentTx;

      const currentDefaultCategory =
        currentTx.type === 'income'
          ? 'other_inc'
          : 'other_exp';

      const newDefaultCategory =
        baseTx.type === 'income'
          ? 'other_inc'
          : 'other_exp';

      const wasUncategorized =
        currentTx.type === baseTx.type &&
        currentTx.categoryId === currentDefaultCategory;

      const hasNewCategory =
        baseTx.categoryId &&
        baseTx.categoryId !== newDefaultCategory;

      const canLearnMerchant =
        baseTx.type !== 'transfer' &&
        wasUncategorized &&
        hasNewCategory &&
        merchantKey;

      if (canLearnMerchant) {
        const ruleKey = `${baseTx.type}_${merchantKey}`;

        const ruleRef = doc(
          _db,
          'users',
          _user.uid,
          'merchantRules',
          ruleKey
        );

        const existingRuleSnapshot = await transaction.get(ruleRef);

        if (!existingRuleSnapshot.exists()) {
          transaction.set(ruleRef, {
            ruleKey,
            merchantKey,
            type: baseTx.type,
            displayName: baseTx.merchant,
            categoryId: baseTx.categoryId,
            source: 'manual',
            createdAt: serverTimestamp()
          });
        }
      }

      const accountIdForUpdate =
        formData.accountId === undefined
          ? (currentTx.accountId ?? null)
          : baseTx.accountId;

      // Una cuota de una serie no es el "original": no guarda regla de recurrencia
      const isInstance = !!currentTx.seriesId && currentTx.seriesId !== editingId;

      finalTx = {
        type: baseTx.type,
        amountCents: baseTx.amountCents,
        categoryId: baseTx.categoryId,
        date: baseTx.date,
        merchant: baseTx.merchant,
        accountId: accountIdForUpdate,
        fromAccountId: baseTx.fromAccountId,
        toAccountId: baseTx.toAccountId,
        paymentCard: baseTx.paymentCard,
        note: baseTx.note,
        source: baseTx.source,
        recurring: isInstance ? null : baseTx.recurring
      };

      transaction.update(txRef, finalTx);
    });

    return syncSeriesAfterEdit(editingId, previousTx, finalTx, options);
  }

  // 2) ALTA: creamos la transacción "base" (y sus cuotas en el mismo lote)
  const txRef = doc(_col);
  const origin = { ...baseTx, createdAt: serverTimestamp() };
  if (baseTx.recurring) origin.seriesId = txRef.id;

  const ops = [batch => batch.set(txRef, origin)];
  let truncatedAt = null;

  if (baseTx.recurring) {
    const occ = buildOccurrenceDates(baseTx.date, baseTx.recurring.freq, baseTx.recurring.endsOn);
    truncatedAt = occ.truncatedAt;
    for (const date of occ.dates) {
      ops.push(batch => batch.set(doc(_col), {
        ...instanceFields(baseTx),
        date,
        recurring: null,
        seriesId: txRef.id,
        createdAt: serverTimestamp()
      }));
    }
  }

  await commitInBatches(ops);
  return { truncatedAt };
}

/**
 * Tras editar un movimiento, mantiene su serie coherente:
 * - Si es el original y cambia la repetición (o la fecha): borra las cuotas
 *   futuras (posteriores a hoy) y las vuelve a generar.
 * - Si se quita la repetición: borra las cuotas futuras.
 * - Si se pide applyToFuture: copia los cambios a las cuotas posteriores.
 */
async function syncSeriesAfterEdit(txId, previousTx, finalTx, { applyToFuture = false } = {}) {
  const { doc, serverTimestamp } = _fs;
  const today = toLocalISODate(new Date());
  const isOrigin = !previousTx.seriesId || previousTx.seriesId === txId;
  const result = { truncatedAt: null };

  const recurrenceChanged = isOrigin && (
    !sameRecurring(previousTx.recurring, finalTx.recurring) ||
    (finalTx.recurring && previousTx.date !== finalTx.date)
  );

  if (recurrenceChanged) {
    const instances = await findSeriesInstances(txId, previousTx);
    const ops = instances
      .filter(t => t.date > today)
      .map(t => batch => batch.delete(t.ref));

    // Las cuotas pasadas que se conservan pasan a la serie nueva / quedan sueltas
    const keptPast = instances.filter(t => t.date <= today);

    if (finalTx.recurring) {
      const occ = buildOccurrenceDates(finalTx.date, finalTx.recurring.freq, finalTx.recurring.endsOn);
      result.truncatedAt = occ.truncatedAt;
      // Solo regeneramos fechas que aún no han llegado y que no existan ya
      const pastDates = new Set(keptPast.map(t => t.date));
      for (const date of occ.dates) {
        if (date <= today || pastDates.has(date)) continue;
        ops.push(batch => batch.set(doc(_col), {
          ...instanceFields(finalTx),
          date,
          recurring: null,
          seriesId: txId,
          createdAt: serverTimestamp()
        }));
      }
      ops.push(batch => batch.update(doc(_col, txId), { seriesId: txId }));
      keptPast.forEach(t => ops.push(batch => batch.update(t.ref, { seriesId: txId })));
    }

    await commitInBatches(ops);
    return result;
  }

  if (applyToFuture) {
    const instances = await findSeriesInstances(txId, previousTx);
    const fields = instanceFields(finalTx);
    delete fields.source;
    const ops = instances
      .filter(t => t.date > previousTx.date && t.id !== txId)
      .map(t => batch => batch.update(t.ref, fields));
    await commitInBatches(ops);
  }

  return result;
}

/**
 * Elimina una transacción por id.
 * options.withFuture: borra también las cuotas posteriores de su serie.
 */
export async function deleteTransaction(id, options = {}) {
  ensureReady();
  const { doc, deleteDoc, getDoc } = _fs;
  const ref = doc(_db, 'users', _user.uid, 'transactions', id);

  if (!options.withFuture) {
    await deleteDoc(ref);
    return;
  }

  const snap = await getDoc(ref);
  if (!snap.exists()) return;
  const data = snap.data() || {};
  const date = mapDocToTx(snap).date;

  const instances = await findSeriesInstances(id, data);
  const ops = instances
    .filter(t => t.date > date)
    .map(t => batch => batch.delete(t.ref));
  ops.push(batch => batch.delete(ref));
  await commitInBatches(ops);
}
