// JazzCat #1's SHADOW book, public and checkable (KB 5:40 PM ET 11-30; quant). The box publishes one snapshot to KV
// (cat1:book, jc-jobs cat1/autoportfolio/publish-book.mjs): the open and closed positions, each entry and exit with its QHooks
// quote, the rules, the live gate, and the decisions journal byte for byte. This serves it three ways:
//   /cat/1/book                    the page
//   /cat/1/book.json               the same as JSON, with the chain re-verified here on every read
//   /cat/1/book/decisions.jsonl    the journal exactly as written, so anyone can recompute every sha256: HELD BACK for now
//                                  (laptop 7:08 PM ET 11-30, until KB lifts the hold on a source name in early lines). The
//                                  log stays on the box unchanged and is still verified here on every read; the worker var
//                                  CAT1_RAW_PUBLIC = "1" serves it again, and every past hash still verifies.
// Read only. The shadow book was never traded or sent. JazzCat #1's LIVE desk account is a separate book (laptop 6:16 PM ET
// 11-30): its own journal and chain (snapshot field `live`), its own table, served raw at /cat/1/book/live.jsonl.
export const rawPublic = env => env?.CAT1_RAW_PUBLIC === '1';   // off unless the var says so
// The worker's own guard on the text it serves from the snapshot (shadow rows and actions, live rows and note) on the page and
// in book.json. The raw journals are served byte for byte (their hashes depend on it); their writers emit neutral text.
export const neutral = v => String(v ?? '').replace(/\(HEY (\d{4}-\d{2}-\d{2})\)/g, '(verified update, $1)').replace(/\(HEY\)/g, '(verified updates)').replace(/HEY-verified/gi, 'verified').replace(/heyresearch(\.xyz)?/gi, 'a verified source').replace(/\bHEY Research\b/gi, 'a verified source').replace(/\$?\bHEY\b/g, 'a verified source');
export const HELD_LINE = 'Raw decision log held back for now; its hashes stay fixed, so it can be checked byte for byte when it\'s published.';
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const ADDR = /^0x[0-9a-f]{40}$/i, HEX64 = /^[0-9a-f]{64}$/;
const cors = {'access-control-allow-origin': '*', 'cache-control': 'public, max-age=60'};
const et = iso => { const t = Date.parse(iso); return Number.isFinite(t) ? new Date(t).toLocaleString('en-US', {timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'}) + ' ET' : ''; };
const usd = v => (Number.isFinite(Number(v)) ? Number(v).toFixed(2) : '');
const amount = (raw, dec) => {
  try {
    const v = BigInt(String(raw));
    if (!Number.isInteger(dec) || dec < 0) return String(raw);
    if (dec === 0) return v.toString();   // no decimals: the integer as it is
    const s = v.toString().padStart(dec + 1, '0');
    return (s.slice(0, -dec) + '.' + s.slice(-dec)).replace(/\.?0+$/, '');
  } catch { return ''; }
};
const parsedLines = raw => String(raw || '').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } });

async function sha256Hex(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}
// The journal's own rule: hash = sha256(prev + JSON.stringify(the decision without prev and hash)), keys in file order,
// the first prev = 64 zeros. Recomputed from the raw text, never from the summary.
export async function verifyChain(raw) {
  let prev = '0'.repeat(64), n = 0;
  for (const line of String(raw || '').split('\n').filter(Boolean)) {
    let d; try { d = JSON.parse(line); } catch { return {ok: false, at: n, why: 'a line is not JSON'}; }
    const {prev: p, hash, ...body} = d;
    if (p !== prev) return {ok: false, at: n, why: 'prev does not match the hash before it'};
    if (!HEX64.test(String(hash)) || await sha256Hex(p + JSON.stringify(body)) !== hash) return {ok: false, at: n, why: 'a hash does not recompute'};
    prev = hash; n++;
  }
  return {ok: true, decisions: n, head: prev};
}

// Each position checked against the decisions that made it: its entry (a buy, same cost and quoted amount) and, when
// closed, its exit (a sell, same quoted USDG). A row no decision supports says so.
export function matchRows(s) {
  const byHash = new Map(parsedLines(s.decisionsJsonl).filter(Boolean).map(d => [d.hash, d]));
  const close = (a, b) => Number.isFinite(Number(a)) && Number.isFinite(Number(b)) && Math.abs(Number(a) - Number(b)) < 1e-9;
  const check = (p, closed) => {
    const e = byHash.get(p.entryHash), x = closed ? byHash.get(p.exitHash) : null, why = [];
    if (!e) why.push('no entry decision with that hash');
    else { if (e.action !== 'buy' || e.token !== p.token) why.push('the entry decision is not this buy'); if (!close(e.usdg, p.costUsdg)) why.push('cost differs from the entry decision'); if (String(e.quotedTokens) !== String(p.tokens)) why.push('amount differs from the entry quote'); }
    if (closed) { if (!x) why.push('no exit decision with that hash'); else { if (x.action !== 'sell' || x.token !== p.token) why.push('the exit decision is not this sell'); if (!close(x.quotedUsdg, p.exitUsdg)) why.push('exit differs from the exit quote'); } }
    return {...p, check: why.length ? {matched: false, why} : {matched: true}};
  };
  const open = (s.open || []).map(p => check(p, false)), closed = (s.closed || []).map(p => check(p, true));
  return {open, closed, rowsMatched: [...open, ...closed].every(p => p.check.matched)};
}

export async function bookSnapshot(env) {
  const s0 = env?.USAGE ? await env.USAGE.get('cat1:book', 'json').catch(() => null) : null;
  const s = s0 ? {...s0, open: (s0.open || []).map(p => ({...p, why: neutral(p.why)})), closed: (s0.closed || []).map(p => ({...p, why: neutral(p.why)})), lastActions: (s0.lastActions || []).map(neutral)} : s0;
  if (!s || s.cat !== 1 || s.mode !== 'shadow' || typeof s.decisionsJsonl !== 'string') return null;
  const m = matchRows(s);
  return {...s, open: m.open, closed: m.closed, chain: {...(s.chain || {}), verifiedHere: await verifyChain(s.decisionsJsonl), rowsMatched: m.rowsMatched}, liveView: await liveAccount(s)};
}

// The LIVE desk account's trades, from its own journal (never the shadow one), each with its transactions in full.
// A 'recorded' line puts earlier trades on the record (a retried record_action); a 'close' line closes a position whose coin
// the wallet no longer holds (no transaction).
export function liveRows(s) {
  const lines = parsedLines(s.live?.liveJsonl).filter(d => d && d.mode === 'live');
  const recorded = new Set(lines.filter(d => d.action === 'recorded').flatMap(d => (Array.isArray(d.txs) ? d.txs : [])));
  return lines.filter(d => d.action === 'buy' || d.action === 'sell' || d.action === 'close').map(d => ({
    at: d.at, side: d.action, token: ADDR.test(String(d.token)) ? String(d.token).toLowerCase() : null, symbol: neutral(d.symbol),
    amountIn: d.amountIn, received: d.received, receivedCurrency: d.receivedCurrency, minOut: d.minOut, belowMin: d.belowMin === true,
    usdg: d.usdg != null && Number.isFinite(Number(d.usdg)) ? Number(d.usdg) : null, why: neutral(d.why), hash: d.hash,
    onRecord: d.action === 'close' ? null : d.onRecord === true || (hashes(d).length > 0 && hashes(d).every(h => recorded.has(h))),
    txs: hashes(d)}));
}
const hashes = d => (Array.isArray(d.txs) ? d.txs : []).filter(h => /^0x[0-9a-f]{64}$/i.test(String(h)));
// The live account as book.json shows it (tg-4d's opening answer reads this field): what it is, its caps, its chain, its trades.
export async function liveAccount(s) {
  if (!s.live || typeof s.live.liveJsonl !== 'string') return null;
  const {liveJsonl, chain, ...rest} = s.live;
  // The publisher's own verdict counts: a journal it could not verify comes with its rows withheld, and is said so here,
  // never shown as an empty, verified book.
  const verifiedHere = chain?.ok === false ? {ok: false, why: `withheld by the publisher: ${String(chain.why || 'it does not verify')}`, at: chain.at} : await verifyChain(liveJsonl);
  const rows = verifiedHere.ok ? liveRows(s) : [];
  return {...rest, note: neutral(rest.note), chain: {formula: chain?.formula, verifiedHere}, trades: rows.filter(r => r.side !== 'close'), closes: rows.filter(r => r.side === 'close')};
}

function page(s, origin, RAW_PUBLIC = false) {
  const dec = s.decimals || {}, ch = s.chain.verifiedHere;
  const tok = a => (ADDR.test(a) ? `<code>${esc(a)}</code>` : '');
  const hash = h => (HEX64.test(String(h)) ? `<code title="${esc(h)}">${esc(String(h).slice(0, 12))}…</code>` : '');
  const mark = p => (p.check?.matched ? '<span class="ok">✓</span>' : `<span class="bad" title="${esc((p.check?.why || []).join('; '))}">✗ ${esc((p.check?.why || []).join('; '))}</span>`);
  const open = (s.open || []).map(p => `<tr><td><b>${esc(p.symbol)}</b><br>${tok(p.token)}</td><td>${esc(et(p.at))}</td><td>${usd(p.costUsdg)}</td>
    <td>${esc(amount(p.tokens, dec[p.token]))}</td><td>${p.mark != null ? `${usd(p.mark)} <small>(${esc(et(p.markAt))})</small>` : ''}</td><td>${hash(p.entryHash)} ${mark(p)}</td><td><small>${esc(p.why)}</small></td></tr>`).join('');
  const closed = (s.closed || []).map(p => `<tr><td><b>${esc(p.symbol)}</b><br>${tok(p.token)}</td><td>${esc(et(p.at))}<br>${esc(et(p.closedAt))}</td><td>${usd(p.costUsdg)}</td>
    <td>${esc(amount(p.tokens, dec[p.token]))}</td><td>${usd(p.exitUsdg)}</td><td>${usd(p.netUsdg)} <small>(${Number.isFinite(p.net) ? (p.net * 100).toFixed(1) + '%' : ''})</small></td>
    <td>${hash(p.entryHash)}<br>${hash(p.exitHash)} ${mark(p)}</td><td><small>${esc(p.why)}</small></td></tr>`).join('');
  const g = s.gate || {}, lv = s.liveView, live = lv?.trades || [], closes = lv?.closes || [];
  const unit = (v, cur) => (v === 'unmeasured' || v == null ? 'not measured' : cur === 'ETH' ? `${esc(amount(v, 18))} ETH` : esc(amount(v, dec[cur])));
  const closeList = closes.map(p => `<li><b>${esc(p.symbol)}</b> ${tok(p.token)} · ${esc(et(p.at))} · <small>${esc(p.why)}</small></li>`).join('');
  const liveTable = live.map(p => `<tr><td><b>${esc(p.symbol)}</b><br>${tok(p.token)}</td><td>${esc(et(p.at))}</td><td>${esc(p.side)}${p.usdg != null ? `<br><small>${usd(p.usdg)} USDG</small>` : ''}</td>
    <td>${p.side === 'buy' ? unit(p.amountIn, 'ETH') : unit(p.amountIn, p.token)}</td>
    <td>${unit(p.received, p.receivedCurrency === 'ETH' ? 'ETH' : p.token)} <small>(min ${unit(p.minOut, p.receivedCurrency === 'ETH' ? 'ETH' : p.token)})</small>${p.belowMin ? ' <span class="bad">under its minimum</span>' : ''}</td>
    <td>${p.txs.map(h => `<code>${esc(h)}</code>`).join('<br>')}</td><td>${p.onRecord ? '<span class="ok">✓</span>' : '<span class="bad">not yet</span>'}</td><td><small>${esc(p.why)}</small></td></tr>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>JazzCat #1 shadow book and live desk account · New Jazz City</title><style>body{font:15px/1.5 system-ui,sans-serif;margin:0;background:#0d0b14;color:#eee}main{max-width:1100px;margin:auto;padding:20px}
.banner{background:#3a2a00;border:1px solid #d9a400;color:#ffd75e;padding:10px 14px;border-radius:8px;font-weight:600}table{width:100%;border-collapse:collapse;margin:8px 0 22px;font-size:13px}
th,td{border-bottom:1px solid #2a2638;padding:6px;text-align:left;vertical-align:top}code{font-size:12px;word-break:break-all}pre{background:#16131f;padding:10px;overflow:auto;font-size:12px}a{color:#9fd0ff}
.ok{color:#7be39b}.bad{color:#ff8a8a}</style></head><body><main>
<h1>JazzCat #1 · shadow book and live desk account</h1>
<p class="banner">${esc(s.label)}</p>
<p>Since ${esc(et(s.opened))} · ${esc(s.runs)} hourly runs · last ${esc(et(s.updated))} · published ${esc(et(s.publishedAt))}</p>
<p><b>Live gate</b> (${esc(g.rule)}): ${g.met ? '<span class="ok">met</span>' : `<span class="bad">not yet</span>: ${esc(g.closed)} closed, net ${usd(g.netUsdg)} USDG`}. Until it is met, the book stays shadow.</p>
<p><b>Decisions chain:</b> ${ch.ok ? `<span class="ok">verified here</span>: ${esc(ch.decisions)} decisions, head <code>${esc(ch.head)}</code>` : `<span class="bad">does not verify</span> (${esc(ch.why)} at decision ${esc(ch.at + 1)})`}.
<b>Positions against their decisions:</b> ${s.chain.rowsMatched ? '<span class="ok">every row matches its entry (and exit) decision</span>' : '<span class="bad">a row does not match its decision (marked ✗ below)</span>'}.
${RAW_PUBLIC ? `<a href="${esc(origin)}/cat/1/book/decisions.jsonl">decisions.jsonl</a> · ` : ''}<a href="${esc(origin)}/cat/1/book.json">book.json</a></p>
<h2>Open (${(s.open || []).length})</h2><table><thead><tr><th>Coin</th><th>Entered</th><th>Cost (USDG)</th><th>Quoted out</th><th>Latest mark (USDG)</th><th>Decision</th><th>Why</th></tr></thead><tbody>${open}</tbody></table>
<h2>Closed (${(s.closed || []).length})</h2><table><thead><tr><th>Coin</th><th>In / out</th><th>Cost (USDG)</th><th>Quoted out</th><th>Exit quote (USDG)</th><th>Net (USDG)</th><th>Decisions</th><th>Why it closed</th></tr></thead><tbody>${closed}</tbody></table>
<h2>Live desk account (${live.length})</h2>${lv ? `<p>${esc(lv.note)}</p><p><b>Live chain:</b> ${lv.chain.verifiedHere.ok ? `<span class="ok">verified here</span>: ${esc(lv.chain.verifiedHere.decisions)} lines` : `<span class="bad">does not verify</span> (${esc(lv.chain.verifiedHere.why)}); its rows are withheld until it is repaired`} · <a href="${esc(origin)}/cat/1/book/live.jsonl">live.jsonl</a> · each transaction on <a href="${esc(origin)}/cat/1/record">JazzCat #1's record</a></p>
${live.length ? `<table><thead><tr><th>Coin</th><th>When</th><th>Side</th><th>In</th><th>Received</th><th>Transactions</th><th>On the record</th><th>Why</th></tr></thead><tbody>${liveTable}</tbody></table>` : lv.chain.verifiedHere.ok ? '<p>No live trades yet.</p>' : ''}${closeList ? `<p>Closed without a trade (the wallet held none of the coin):</p><ul>${closeList}</ul>` : ''}` : '<p>No live desk account yet.</p>'}
<h2>Rules</h2><pre>${esc(JSON.stringify(s.rules, null, 1))}</pre><p>Never in the book:</p><pre>${esc(JSON.stringify(s.exclude, null, 1))}</pre>
${RAW_PUBLIC ? `<h2>Check it yourself</h2><p>${esc(s.chain.formula)}. Every entry and exit above names its decision hash.</p>
<pre>// save as verify.mjs, then run: node verify.mjs   (Node 18 or later)
import {createHash} from 'node:crypto';
const lines = (await (await fetch('${esc(origin)}/cat/1/book/decisions.jsonl')).text()).trim().split('\\n');
let prev = '0'.repeat(64);
for (const l of lines) {
  const {prev: p, hash, ...d} = JSON.parse(l);
  const h = createHash('sha256').update(p + JSON.stringify(d)).digest('hex');
  if (p !== prev || h !== hash) throw Error('break at ' + d.at);
  prev = hash;
}
console.log('ok', lines.length, 'decisions, head', prev);</pre>` : `<h2>Check it yourself</h2><p>${esc(HELD_LINE)} Chain head: ${ch.head ? `<code>${esc(ch.head)}</code>` : 'not verified right now'}. Every entry and exit above names its decision hash.</p>`}
<p><small>Shadow quotes are QHooks' own (qhooks.com quote): a buy is booked at the quoted output less 1%, a mark is the quoted sell of exactly what the position holds, net of the router fee. Paper results. Not financial advice.</small></p>
</main></body></html>`;
}

export async function cat1BookRoute(url, env) {
  const p = url.pathname;
  if (p !== '/cat/1/book' && p !== '/cat/1/book.json' && p !== '/cat/1/book/decisions.jsonl' && p !== '/cat/1/book/live.jsonl') return null;
  const s = await bookSnapshot(env);
  if (!s) return Response.json({error: 'the shadow book is not published yet'}, {status: 503, headers: {...cors, 'cache-control': 'no-store'}});
  if (p.endsWith('/live.jsonl')) return new Response(s.live?.liveJsonl ?? '', {headers: {...cors, 'content-type': 'application/x-ndjson; charset=utf-8'}});   // before the held-back raw route
  if (p.endsWith('.jsonl')) {
    if (!rawPublic(env)) return Response.json({error: HELD_LINE, head: s.chain.verifiedHere.head ?? null}, {status: 404, headers: {...cors, 'cache-control': 'no-store'}});
    return new Response(s.decisionsJsonl, {headers: {...cors, 'content-type': 'application/x-ndjson; charset=utf-8'}});
  }
  if (p.endsWith('.json')) {
    const {decisionsJsonl, live: _raw, liveView, ...rest} = s;
    const lines = parsedLines(decisionsJsonl);   // a torn line is reported, never a crash
    const raw = rawPublic(env) ? {decisions: lines.filter(Boolean), raw: url.origin + '/cat/1/book/decisions.jsonl'} : {rawLog: HELD_LINE};   // held back: rows, actions and the chain head stay
    return Response.json({...rest, ...raw, unparsedLines: lines.filter(x => !x).length, live: liveView}, {headers: cors});
  }
  return new Response(page(s, url.origin, rawPublic(env)), {headers: {...cors, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'"}});
}
