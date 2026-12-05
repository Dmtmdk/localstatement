import * as pdfjsLib from './vendor/pdf.min.mjs';
import { extractItems, parseStatement, toCSV, mergeDedupe } from './parser.js';
import { PRO_PUB_JWK } from './keys.js';
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', import.meta.url).href;
const $ = s => document.querySelector(s);
let results = []; // [{name, r}]
const isPro = () => localStorage.getItem('ls_pro') === '1';
async function verifyProKey(k) {
  k = (k || '').trim();
  if (!k.startsWith('LS1-')) return false;
  let b64 = k.slice(4).replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  let bin;
  try { bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0)); } catch { return false; }
  if (bin.length !== 72) return false;
  const id = bin.slice(0, 8), sig = bin.slice(8);
  const prefix = new TextEncoder().encode('localstatement-pro-v1:');
  const msg = new Uint8Array(prefix.length + id.length);
  msg.set(prefix); msg.set(id, prefix.length);
  try {
    const key = await crypto.subtle.importKey('jwk', { ...PRO_PUB_JWK, kty: 'OKP', crv: 'Ed25519' }, { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'Ed25519' }, key, sig, msg);
  } catch { return false; }
}
function refreshPro() {
  $('#pro-state').textContent = isPro() ? 'Pro unlocked: batch, merge, Xero & QIF exports are on.' : 'Free mode: one statement at a time, QuickBooks-ready CSV.';
  document.querySelectorAll('.pro-only').forEach(el => el.disabled = !isPro());
  $('#file').multiple = isPro();
}
$('#unlock').onclick = async () => {
  const k = $('#key').value.trim();
  if (await verifyProKey(k)) { localStorage.setItem('ls_pro', '1'); refreshPro(); $('#key-msg').textContent = 'Unlocked. Thank you!'; }
  else $('#key-msg').textContent = 'That key was not recognised. Reply to your order email and we will fix it.';
};
async function handle(files) {
  files = [...files].filter(f => /pdf$/i.test(f.name) || f.type === 'application/pdf');
  if (!files.length) return;
  if (!isPro() && files.length > 1) { files = files.slice(0, 1); $('#status').textContent = 'Free mode converts one file at a time (Pro does batches).'; }
  results = [];
  for (const f of files) {
    $('#status').textContent = `Reading ${f.name} on your device...`;
    try {
      const pages = await extractItems(pdfjsLib, new Uint8Array(await f.arrayBuffer()));
      results.push({ name: f.name, r: parseStatement(pages, { dmy: $('#dmy').checked, invert: $('#invert').checked }) });
    } catch (e) { results.push({ name: f.name, r: { transactions: [], warnings: ['Could not read this PDF: ' + e.message], recon: null } }); }
  }
  render();
}
function merged() { return results.length > 1 ? mergeDedupe(results.map(x => x.r.transactions)) : (results[0]?.r.transactions || []); }
function render() {
  const txs = merged();
  const notes = results.map(({ name, r }) => {
    const rec = r.recon ? (r.recon.ok ? `<span class="ok">Totals match the statement (opening ${r.recon.opening.toFixed(2)} → closing ${r.recon.closing.toFixed(2)})</span>` : `<span class="bad">Off by ${r.recon.diff.toFixed(2)}</span>`) : '';
    const scan = r.scanned ? ' <a href="#done-for-you">Scanned PDF? We can do it for you →</a>' : '';
    return `<div><b>${name}</b>: ${r.transactions.length} transactions. ${rec} ${r.warnings.filter(w => !/No opening/.test(w) || !r.recon).map(w => `<span class="warn">${w}</span>`).join(' ')}${scan}</div>`;
  }).join('');
  $('#status').innerHTML = notes;
  const sum = txs.reduce((s, t) => s + t.amount, 0);
  $('#table').innerHTML = txs.length ? `<table><thead><tr><th>Date</th><th>Description</th><th class="r">Amount</th><th class="r">Balance</th></tr></thead><tbody>${txs.slice(0, 500).map(t => `<tr><td>${t.date}</td><td>${t.description.replace(/</g, '&lt;')}</td><td class="r ${t.amount < 0 ? 'neg' : ''}">${t.amount.toFixed(2)}</td><td class="r">${t.balance == null ? '' : t.balance.toFixed(2)}</td></tr>`).join('')}</tbody><tfoot><tr><td colspan="2">${txs.length} rows, net</td><td class="r">${sum.toFixed(2)}</td><td></td></tr></tfoot></table>` : '';
  $('#downloads').hidden = !txs.length;
}
function download(fmt) {
  const txs = merged(); const ds = $('#datefmt').value;
  const body = toCSV(txs, fmt, ds); const ext = fmt === 'qif' ? 'qif' : 'csv';
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([body], { type: 'text/plain' }));
  a.download = (results.length > 1 ? 'merged-statements' : results[0].name.replace(/\.pdf$/i, '')) + (fmt === 'qbo' ? '-quickbooks' : '-' + fmt) + '.' + ext; a.click();
}
document.querySelectorAll('[data-fmt]').forEach(b => b.onclick = () => download(b.dataset.fmt));
$('#file').onchange = e => handle(e.target.files);
const dz = $('#drop');
dz.ondragover = e => { e.preventDefault(); dz.classList.add('over'); };
dz.ondragleave = () => dz.classList.remove('over');
dz.ondrop = e => { e.preventDefault(); dz.classList.remove('over'); handle(e.dataTransfer.files); };
['#dmy', '#invert'].forEach(s => $(s).onchange = () => { const f = $('#file').files; if (f.length) handle(f); });
if (document.documentElement.dataset.dmy === '1') { $('#dmy').checked = true; $('#datefmt').value = 'dmy'; }
refreshPro();
