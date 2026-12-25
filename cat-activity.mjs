// cat-activity.mjs: where a Cat last acted and what it earned and spent per day, for ANY entered Cat (KB 11-28 "Enter your Cat":
// "What the holder sees: where the Cat is (map), what it did (record), what it earned and spent, days left"; journey's lastPlace ask).
// Pure: reads the sections catRecord already builds (or the D1-only subset /cat/N/place reads), never the chain.
//   lastPlaceOf(src)  -> {id, name, map, at, block, tx, kind, section} | null: the newest action that has a place and a time.
//     Candidates: walletActions (their own place), compute receipts that cost something and works pieces (the Label), dues
//     payments (the Call Book), City Jobs receipts (the City Jobs desk). Zero-cost compute (polling reads such as xart's mention
//     check) never moves the pin: only paid or real work does.
//   dailyOf(src, {days, now, wallet}) -> [{dayUtc, earned, spentFromCatWallet, spentByHolder}], newest first, UTC days.
//     earned: outside pay only, from ONE source per kind: the Book's paid rows (USDG, x402 reads and sales) and City Jobs
//       released to this Cat from outside posters (by asset). Holder deposits into the Cat's wallet are not in either source, so
//       they are never counted as earnings; customer-zero jobs are left out.
//     spentFromCatWallet: USDG and other tokens the Cat's own wallet paid out (walletActions payments) plus $JAZZ dues the
//       Cat's wallet paid (burned). This is what the Enter-your-Cat pilot ceiling (25 USDG a day) governs.
//     spentByHolder: Orbio compute and Texel works, paid on the holder's balance, never from the Cat's wallet.
import {MAP_PLACES, PLACES} from './places.mjs';
import {outsidePay} from './book-row.mjs';
const DESK_MAP = {'city-jobs': 'gig-board', 'sale-desk': 'sale-desk'};
export const placeInfo = id => id && PLACES.has(id) ? {id, name: PLACES.get(id), map: MAP_PLACES.find(p => p.id === id)?.map ?? DESK_MAP[id] ?? null} : null;
const iso = t => { if (t == null || t === '') return null; const ms = typeof t === 'number' ? (t < 1e12 ? t * 1000 : t) : Date.parse(t); return Number.isFinite(ms) ? new Date(ms).toISOString() : null; };
const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc';
const r6 = x => Math.round(x * 1e6) / 1e6;

export function candidates({walletActions = [], compute = null, works = null, dues = null, cityJobs = null} = {}) {
  const out = [];
  for (const a of walletActions || []) if (a?.place && iso(a.at)) out.push({place: a.place, at: iso(a.at), block: a.block ?? null, tx: a.tx || null, kind: a.kind || 'action', section: 'walletActions'});
  for (const r of compute?.receipts || []) if (Number(r.charged ?? r.cost ?? 0) > 0 && iso(r.at)) out.push({place: 'label', at: iso(r.at), block: null, tx: null, kind: 'orbio-' + (r.kind || 'call') + (r.name ? ':' + r.name : ''), section: 'compute'});
  for (const p of works?.pieces || []) if (iso(p.at || p.paidAt)) out.push({place: 'label', at: iso(p.at || p.paidAt), block: null, tx: p.payTx || null, kind: 'texel-' + (p.kind || 'piece'), section: 'works'});
  for (const p of dues?.payments || []) if (iso(p.at)) out.push({place: 'call-book', at: iso(p.at), block: p.block ?? null, tx: p.tx || null, kind: 'dues', section: 'dues'});
  for (const j of cityJobs || []) if (j && j.customerZero !== true && iso(j.at)) out.push({place: 'city-jobs', at: iso(j.at), block: null, tx: j.releaseTx || null, kind: 'city-job', section: 'cityJobs'});
  return out;
}
export function lastPlaceOf(src) {
  let best = null;
  for (const c of candidates(src)) if (placeInfo(c.place) && (!best || c.at > best.at || (c.at === best.at && (c.block ?? -1) > (best.block ?? -1)))) best = c; // Codex: a retired place id never hides an older valid pin
  if (!best) return null;
  const p = placeInfo(best.place); if (!p) return null;
  return {...p, at: best.at, block: best.block, tx: best.tx, kind: best.kind, section: best.section};
}

// Which daily sources may be cut short by their display caps (Codex): named, so a short total is never read as the whole window.
export function dailyGaps({rows = [], compute = null, works = null, dues = null} = {}, {days = 14, now = Date.now()} = {}) {
  const start = now - days * 86400e3, g = [], oldest = xs => xs.reduce((m, x) => { const t = Date.parse(x.at || x.paidAt || ''); return Number.isFinite(t) && t < m ? t : m; }, Infinity);
  if (compute?.receipts && Number(compute.calls) > compute.receipts.length && oldest(compute.receipts) > start) g.push('compute: only the newest ' + compute.receipts.length + ' of ' + compute.calls + ' Orbio calls are listed');
  if (works?.pieces && Number(works.made) > works.pieces.length && oldest(works.pieces) > start) g.push('works: only the newest ' + works.pieces.length + ' of ' + works.made + ' Texel pieces are listed');
  if (dues?.payments && dues.payments.length >= 50 && oldest(dues.payments) > start) g.push('dues: only the newest 50 payments are listed'); // catDues lists 50
  if (rows.some(r => Number(r.amount) > 0 && r.at == null && r.block != null)) g.push('book: rows beyond the newest 120 dated blocks are not dated');
  return g;
}
export function dailyOf({rows = [], walletActions = [], compute = null, works = null, dues = null, cityJobs = null} = {}, {days = 14, now = Date.now(), wallet = ''} = {}) {
  const start = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate()) - (days - 1) * 86400e3;
  const book = new Map(), w = String(wallet || '').toLowerCase();
  const day = t => { const s = iso(t); if (!s || Date.parse(s) < start || Date.parse(s) > now) return null; return s.slice(0, 10); };
  const of = d => { if (!book.has(d)) book.set(d, {dayUtc: d, earned: {usdg: 0, jazz: 0, from: {book: 0, cityJobs: 0}}, spentFromCatWallet: {usdg: 0, jazz: 0, other: []}, spentByHolder: {computeUsd: 0, worksUsdg: 0}}); return book.get(d); };
  for (const r of rows || []) { const d = day(r.at); if (!d || !outsidePay(r)) continue;   // outside pay only (book-row.mjs): never our own wallets, a job or a burn
    const e = of(d).earned; e.usdg += Number(r.amount); e.from.book++; }
  for (const j of cityJobs || []) { if (!j || j.customerZero === true) continue; const d = day(j.at); if (!d) continue;
    const e = of(d).earned, pay = Number(j.pay || 0); if ((j.asset || 'USDG') === 'JAZZ') e.jazz += pay; else e.usdg += pay; e.from.cityJobs++; }
  for (const a of walletActions || []) { const d = day(a.at); if (!d) continue;
    for (const p of a.payments || []) { const t = String(p.token || '').toLowerCase(), amt = Number(p.amount || 0); if (!(amt > 0)) continue;
      const s = of(d).spentFromCatWallet; if (t === USDG) s.usdg += amt; else if (t === JAZZ) s.jazz += amt; else s.other.push({token: t, amount: String(p.amount), symbol: p.symbol || null}); } }
  // Codex round 2: a dues payment is dropped only when the same transaction's $JAZZ payment was counted above (inside the window)
  const walletTx = new Set((walletActions || []).filter(a => day(a.at) && (a.payments || []).some(p => String(p.token || '').toLowerCase() === JAZZ && Number(p.amount) > 0)).map(a => String(a.tx || '').toLowerCase()).filter(Boolean));
  for (const p of dues?.payments || []) { const d = day(p.at); if (!d || (w && String(p.payer || '').toLowerCase() !== w) || walletTx.has(String(p.tx || '').toLowerCase())) continue; of(d).spentFromCatWallet.jazz += Number(p.jazz || 0); } // Codex: a dues transfer already in walletActions counts once
  for (const r of compute?.receipts || []) { const d = day(r.at); if (!d) continue; of(d).spentByHolder.computeUsd += Number(r.charged ?? r.cost ?? 0); }
  for (const p of works?.pieces || []) { if (!p.payTx || !p.paidAt) continue; const d = day(p.paidAt); if (!d) continue; of(d).spentByHolder.worksUsdg += Number(p.usdg || 0); } // Codex: the Texel ledger's own rule: a checked payment, by paidAt
  return [...book.values()].sort((a, b) => b.dayUtc.localeCompare(a.dayUtc)).map(x => ({...x,
    earned: {...x.earned, usdg: r6(x.earned.usdg), jazz: r6(x.earned.jazz)},
    spentFromCatWallet: {...x.spentFromCatWallet, usdg: r6(x.spentFromCatWallet.usdg), jazz: r6(x.spentFromCatWallet.jazz)},
    spentByHolder: {computeUsd: r6(x.spentByHolder.computeUsd), worksUsdg: r6(x.spentByHolder.worksUsdg)}}));
}
