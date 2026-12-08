// OCR de tickets/extractos con Tesseract: carga de la librería y
// conversión del texto reconocido en movimientos candidatos.

import { parseAmountToCents, todayISO } from '../core-utils.js';

let TesseractModule = null;

/** Carga Tesseract (solo la primera vez) y lo devuelve. */
export async function ensureTesseractLoaded() {
  if (TesseractModule) return TesseractModule;

  // CDN estándar
  const mod = await import('https://cdn.jsdelivr.net/npm/tesseract.js@5.0.4/dist/tesseract.min.js');
  TesseractModule = mod.default || mod;
  return TesseractModule;
}

export function findAmountToken(line) {
  let s = line
    .normalize('NFKC')
    .replace(/[‐-–—−]/g, '-')
    .replace(/\s+/g, ' ');

  const negativeNear = (match) => {
    const idx = match.index;
    const context = s.slice(Math.max(0, idx - 3), idx);
    return context.includes('-');
  };

  // Formato con espacio: "34 00€"
  const spaced = /(\d{1,3})\s(\d{2})\s*€?/;
  let m = spaced.exec(s);
  if (m) {
    const cents = parseInt(m[1] + m[2], 10);
    return { cents, negative: negativeNear(m) };
  }

  // Formato normal: "1.234,56€" / "1234.56"
  const normal = /(\d{1,4}(?:[.\s]\d{3})*(?:[.,]\d{2})|\d+[.,]\d{2})\s*€?/;
  m = normal.exec(s);
  if (m) {
    const cents = parseAmountToCents(m[1]);
    return { cents, negative: negativeNear(m) };
  }

  return null;
}

export function parseLinesToTxs(lines) {
  const out = [];
  let currentDateISO = todayISO();
  let lastDesc = '';

  for (const lnRaw of lines) {
    let ln = lnRaw.trim();
    if (!ln) continue;

    // Detectar fecha tipo "12/11/2025" o "2025-11-12"
    const dateMatch =
      ln.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/) ||
      ln.match(/(\d{4})-(\d{2})-(\d{2})/);
    if (dateMatch) {
      let y, m, d;
      if (dateMatch[1].length === 4) {
        // YYYY-MM-DD
        y = parseInt(dateMatch[1], 10);
        m = parseInt(dateMatch[2], 10);
        d = parseInt(dateMatch[3], 10);
      } else {
        // DD/MM/YYYY
        d = parseInt(dateMatch[1], 10);
        m = parseInt(dateMatch[2], 10);
        y = parseInt(dateMatch[3].length === 2 ? '20' + dateMatch[3] : dateMatch[3], 10);
      }
      currentDateISO = `${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
      lastDesc = '';
      continue;
    }

    const tok = findAmountToken(ln);
    if (!tok || !Number.isFinite(tok.cents) || Math.abs(tok.cents) === 0) {
      if (/[A-Za-zÁÉÍÓÚáéíóúñÑ]/.test(ln)) lastDesc = ln;
      continue;
    }

    const type = tok.negative ? 'expense' : 'income';
    const amountCents = Math.abs(tok.cents);

    let note = ln.replace(/\s*[€]?\s*[\d\s.,−–—-]{3,}\s*€?\s*$/, '').trim();
    if (note.length < 4 && lastDesc) note = lastDesc;

    out.push({
      type,
      amountCents,
      date: currentDateISO,
      merchant: note || 'Movimiento',
      categoryId: type === 'expense' ? 'other_exp' : 'other_inc'
    });
  }

  return out;
}

export function parseTextToCandidates(text) {
  const lines = text.split(/\r?\n/);
  const txs = parseLinesToTxs(lines);
  if (txs.length) return txs;

  // Fallback: si no hubo fechas ni nada claro, toma HOY
  const out = [];
  for (const ln of lines) {
    const tok = findAmountToken(ln);
    if (tok && Number.isFinite(tok.cents) && Math.abs(tok.cents) > 0) {
      const type = tok.negative ? 'expense' : 'income';
      out.push({
        type,
        amountCents: Math.abs(tok.cents),
        date: todayISO(),
        merchant: 'Detectado por OCR',
        categoryId: type === 'expense' ? 'other_exp' : 'other_inc'
      });
    }
  }
  return out;
}
