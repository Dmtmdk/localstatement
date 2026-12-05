// LocalStatement parser: turns PDF text items into bank transactions. Runs in browser or Node.
const MONTHS = {jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,sept:9,oct:10,nov:11,dec:12};
const MON = '(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\\.?';
const AMT_RE = /^(\()?([-+])?\s?[$£€]?\s?(\d{1,3}(?:,\d{3})+|\d+)\.(\d{2})(\))?\s?(CR|DR|-)?$/i;
const TRAIL_AMT = /^(.*\S)\s+(\(?[-+]?\s?[$£€]?\s?(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2}\)?\s?(?:CR|DR|-)?)$/i;
const SKIP_DESC = /\b(beginning|opening|previous|starting|ending|closing|new)\s+balance\b|balance\s+(forward|brought|carried)|^total\b|\btotal\s+(deposits|withdrawals|debits|credits|fees)\b/i;

export async function extractItems(pdfjsLib, data) {
  const doc = await pdfjsLib.getDocument({ data, isEvalSupported: false, ...(globalThis.__pdfOpts || {}) }).promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    pages.push(tc.items.filter(i => i.str && i.str.trim()).map(i => ({ str: i.str, x: i.transform[4], y: i.transform[5], w: i.width || 0 })));
  }
  return pages;
}

export function parseAmount(s) {
  const m = String(s).trim().match(AMT_RE);
  if (!m) return null;
  let v = parseFloat(m[3].replace(/,/g, '') + '.' + m[4]);
  const neg = (m[1] && m[5]) || m[2] === '-' || /^(DR|-)$/i.test(m[6] || '');
  return { value: neg ? -v : v, explicitSign: !!(neg || m[2] === '+' || /CR/i.test(m[6] || '')) };
}

function groupRows(items, tol = 3) {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows = [];
  for (const it of sorted) {
    const r = rows.find(r => Math.abs(r.y - it.y) <= tol);
    if (r) r.items.push(it); else rows.push({ y: it.y, items: [it] });
  }
  rows.forEach(r => r.items.sort((a, b) => a.x - b.x));
  return rows;
}

function cellsOf(row) {
  const cells = [];
  for (const it of row.items) {
    let s = it.str.trim(); const right = it.x + it.w;
    const amts = [];
    if (!AMT_RE.test(s)) {
      let m; while ((m = s.match(TRAIL_AMT)) && amts.length < 3) { amts.unshift(m[2]); s = m[1]; }
    } else { amts.push(s); s = ''; }
    if (s) cells.push({ text: s, x: it.x, right: amts.length ? it.x + it.w * 0.6 : right });
    amts.forEach((a, i) => cells.push({ amt: a, x: right - (amts.length - i) * 40, right: right - (amts.length - 1 - i) * 40, center: right - (amts.length - i) * 40 + 20 }));
  }
  // merge adjacent text cells
  return cells.map(c => (c.amt && c.center === undefined) ? { ...c, center: (c.x + c.right) / 2 } : c);
}

function matchDate(text, dmy) {
  let m;
  const t = text.trim();
  if ((m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})\b\s*/))) return { y: +m[1], mo: +m[2], d: +m[3], rest: t.slice(m[0].length) };
  if ((m = t.match(/^(\d{1,2})[\/.-](\d{1,2})(?:[\/.-](\d{2,4}))?(?=\s|$)\s*/))) {
    let a = +m[1], b = +m[2]; let mo = dmy ? b : a, d = dmy ? a : b;
    if (mo > 12 && d <= 12) [mo, d] = [d, mo];
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    let y = m[3] ? +m[3] : null; if (y !== null && y < 100) y += 2000;
    return { y, mo, d, rest: t.slice(m[0].length) };
  }
  if ((m = t.match(new RegExp('^' + MON + '\\s+(\\d{1,2})(?:,?\\s+(\\d{4}))?(?=\\s|$)\\s*', 'i')))) return { y: m[3] ? +m[3] : null, mo: MONTHS[m[1].toLowerCase().slice(0, 3)] || MONTHS[m[1].toLowerCase()], d: +m[2], rest: t.slice(m[0].length) };
  if ((m = t.match(new RegExp('^(\\d{1,2})\\s+' + MON + '(?:\\s+(\\d{2,4}))?(?=\\s|$)\\s*', 'i')))) { let y = m[3] ? +m[3] : null; if (y !== null && y < 100) y += 2000; return { y, mo: MONTHS[m[2].toLowerCase().slice(0, 3)], d: +m[1], rest: t.slice(m[0].length) }; }
  return null;
}

function headerKinds(row) {
  const out = []; let merged = false;
  for (const it of row.items) {
    const s = it.str.toLowerCase(); const c = it.x + it.w / 2;
    const hits = [/withdrawal|debit|money out|paid out/, /deposit|credit|money in|paid in/, /balance/, /amount/].filter(r => r.test(s)).length;
    if (hits > 1) { merged = true; continue; }
    if (/withdrawal|debit|payments?\b|charges?\b|money out|paid out/.test(s)) out.push({ kind: 'debit', center: c, right: it.x + it.w });
    else if (/deposit|credit|money in|paid in/.test(s)) out.push({ kind: 'credit', center: c, right: it.x + it.w });
    else if (/balance/.test(s)) out.push({ kind: 'balance', center: c, right: it.x + it.w });
    else if (/^amount/.test(s.trim())) out.push({ kind: 'amount', center: c, right: it.x + it.w });
  }
  const hasDateish = row.items.some(i => /date|description|details|transaction/i.test(i.str));
  if (!hasDateish) return null;
  if (merged) return [];
  return out.length >= 1 ? out : null;
}

function inferPeriod(fullText) {
  const mon = new RegExp(MON + '\\s+(\\d{1,2}),?\\s+(\\d{4})', 'ig');
  const nums = /(\d{1,2})\/(\d{1,2})\/(\d{4})/g;
  const dates = [];
  const per = fullText.match(/(statement\s+period|period|from|for)[^\n]{0,80}/i);
  const scope = per ? per[0] : fullText;
  let m;
  while ((m = mon.exec(scope))) dates.push({ y: +m[3], mo: MONTHS[m[1].toLowerCase().slice(0, 3)] });
  while ((m = nums.exec(scope))) dates.push({ y: +m[3], mo: +m[1] });
  if (dates.length) { dates.sort((a, b) => a.y - b.y || a.mo - b.mo); return dates[dates.length - 1]; }
  const ys = (fullText.match(/\b(19|20)\d{2}\b/g) || []).map(Number);
  if (ys.length) { const f = {}; ys.forEach(y => f[y] = (f[y] || 0) + 1); return { y: +Object.keys(f).sort((a, b) => f[b] - f[a])[0], mo: 12 }; }
  return { y: new Date().getFullYear(), mo: 12 };
}

export function parseStatement(pages, opts = {}) {
  const dmy = !!opts.dmy; const warnings = [];
  const totalItems = pages.reduce((n, p) => n + p.length, 0);
  if (totalItems === 0) return { transactions: [], warnings: ['No text layer found. This looks like a scanned/image PDF.'], scanned: true, recon: null };
  const allRows = pages.map(p => groupRows(p));
  const fullText = allRows.map(rs => rs.map(r => r.items.map(i => i.str).join(' ')).join('\n')).join('\n');
  const period = inferPeriod(fullText);
  let headers = null, opening = null, closing = null;
  const txs = [];
  for (let pi = 0; pi < allRows.length; pi++) {
    let last = null, lastY = null;
    for (const row of allRows[pi]) {
      const hk = headerKinds(row); if (hk) { headers = hk.length ? hk : null; last = null; continue; }
      const cells = cellsOf(row);
      const texts = cells.filter(c => c.text); const amts = cells.filter(c => c.amt);
      const rowText = texts.map(c => c.text).join(' ');
      if (SKIP_DESC.test(rowText)) {
        if (amts.length) {
          const v = parseAmount(amts[amts.length - 1].amt).value;
          if (/beginning|opening|previous|starting|forward|brought/i.test(rowText) && opening === null) opening = v;
          if (/ending|closing|new\s+balance|carried/i.test(rowText)) closing = v;
        }
        last = null; continue;
      }
      const dt = texts.length ? matchDate(texts[0].text, dmy) : null;
      if (dt && amts.length) {
        let rest = [dt.rest, ...texts.slice(1).map(c => c.text)].join(' ').trim();
        const d2 = matchDate(rest, dmy); if (d2 && d2.rest !== rest) rest = d2.rest.trim();
        const tx = { mo: dt.mo, d: dt.d, y: dt.y, desc: rest.replace(/\s+/g, ' '), amount: null, balance: null, page: pi + 1 };
        let debit = null, credit = null, amount = null;
        for (const a of amts) {
          const pa = parseAmount(a.amt); if (!pa) continue;
          let kind = null;
          if (headers) { let best = null, bd = 1e9; for (const h of headers) { const dd = Math.min(Math.abs(h.center - a.center), Math.abs(h.right - a.right)); if (dd < bd) { bd = dd; best = h; } } kind = best && bd < 120 ? best.kind : null; }
          if (!kind) kind = amts.length >= 2 && a === amts[amts.length - 1] ? 'balance' : 'amount';
          if (kind === 'debit') debit = -Math.abs(pa.value);
          else if (kind === 'credit') credit = Math.abs(pa.value);
          else if (kind === 'balance') tx.balance = pa.value;
          else amount = pa.value, tx.explicit = pa.explicitSign;
        }
        tx.amount = amount !== null ? amount : (debit !== null ? debit : credit);
        if (debit !== null && credit !== null) tx.amount = +(debit + credit).toFixed(2);
        if (tx.amount === null) { last = null; continue; }
        txs.push(tx); last = tx; lastY = row.y; continue;
      }
      if (last && !dt && !amts.length && rowText && lastY - row.y < 20 && !/page\s+\d|continued|statement|account\s+(number|summary)/i.test(rowText)) {
        last.desc = (last.desc + ' ' + rowText).replace(/\s+/g, ' ').trim(); lastY = row.y; continue;
      }
      last = null;
    }
  }
  // years
  for (const t of txs) if (t.y === null) t.y = t.mo > period.mo ? period.y - 1 : period.y;
  // signs via running balance
  let prev = opening; let fixed = 0;
  for (const t of txs) {
    if (t.balance !== null && prev !== null) {
      const ok = Math.abs(prev + t.amount - t.balance) < 0.005, flip = Math.abs(prev - t.amount - t.balance) < 0.005;
      if (!ok && flip) { t.amount = -t.amount; fixed++; }
    }
    if (t.balance !== null) prev = t.balance; else if (prev !== null) prev = +(prev + t.amount).toFixed(2);
  }
  if (opts.invert) txs.forEach(t => t.amount = -t.amount);
  const sum = +txs.reduce((s, t) => s + t.amount, 0).toFixed(2);
  let recon = null;
  if (opening !== null && closing !== null) {
    const diff = +(closing - (opening + (opts.invert ? -sum : sum))).toFixed(2);
    recon = { opening, closing, sum, diff, ok: Math.abs(diff) < 0.005 };
    if (!recon.ok) warnings.push(`Totals are off by ${diff.toFixed(2)} vs the statement's opening/closing balance. Check for missed rows.`);
  } else warnings.push('No opening/closing balance found to double-check totals.');
  if (!txs.length) warnings.push('No transactions recognised. Try the day/month toggle, or send it to us for done-for-you conversion.');
  return { transactions: txs.map(t => ({ date: fmtISO(t), description: t.desc, amount: +t.amount.toFixed(2), balance: t.balance, page: t.page })), recon, warnings, signFixes: fixed, scanned: false };
}

function fmtISO(t) { return `${t.y}-${String(t.mo).padStart(2, '0')}-${String(t.d).padStart(2, '0')}`; }
export function fmtDate(iso, style) { const [y, m, d] = iso.split('-'); return style === 'iso' ? iso : style === 'dmy' ? `${d}/${m}/${y}` : `${m}/${d}/${y}`; }
const q = s => /[",\n]/.test(s) ? '"' + String(s).replace(/"/g, '""') + '"' : String(s);
export function toCSV(txs, format = 'qbo', dateStyle = 'mdy') {
  if (format === 'xero') return ['*Date,*Amount,Payee,Description,Reference', ...txs.map(t => [fmtDate(t.date, dateStyle), t.amount.toFixed(2), q(t.description.slice(0, 40)), q(t.description), ''].join(','))].join('\r\n');
  if (format === 'full') return ['Date,Description,Amount,Balance,Page', ...txs.map(t => [fmtDate(t.date, dateStyle), q(t.description), t.amount.toFixed(2), t.balance === null ? '' : t.balance.toFixed(2), t.page].join(','))].join('\r\n');
  if (format === 'qif') return ['!Type:Bank', ...txs.flatMap(t => ['D' + fmtDate(t.date, 'mdy'), 'T' + t.amount.toFixed(2), 'P' + t.description, '^'])].join('\r\n');
  return ['Date,Description,Amount', ...txs.map(t => [fmtDate(t.date, dateStyle), q(t.description), t.amount.toFixed(2)].join(','))].join('\r\n');
}
export function mergeDedupe(lists) {
  const seen = new Set(); const out = [];
  for (const t of lists.flat()) { const k = t.date + '|' + t.amount + '|' + t.description + '|' + (t.balance ?? ''); if (!seen.has(k)) { seen.add(k); out.push(t); } }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
