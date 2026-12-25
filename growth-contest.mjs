import {normalizeEffort, SEASON} from './growth-loop.mjs';

const FROM = Date.parse(SEASON.opensAt);
const END = Date.parse('2026-12-18T05:00:00Z');
const encoder = new TextEncoder();

// An accepted contest row is checked by the Pages runner against the verified X link,
// current Cat ownership, the kit picture, and the public paid creation at entry time.
export async function contestEffort(db, secret, now = Date.now(), {opensAt = FROM} = {}) {
  if (typeof secret !== 'string' || secret.length < 32) throw Error('Contest scoring identity is not configured.');
  const key = await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const source = await db.prepare(`SELECT c.id,c.cat,c.x_id,c.entered_at,w.sha256
    FROM contest_entries c JOIN njc_texel_works w ON w.id=c.ref AND w.cat=c.cat
    WHERE c.withdrawn=0 AND c.section='works' AND c.entered_at>=? AND c.entered_at<?
      AND lower(w.payer)=lower(c.wallet) AND w.proof_id=c.proof
      AND json_extract(c.checks,'$.holdsCat')=1 AND json_extract(c.checks,'$.jazzOk')=1
      AND json_extract(c.checks,'$.pfp.matched')=1
    ORDER BY c.entered_at,c.id`).bind(opensAt,Math.min(END,now+1)).all();
  // The source records were filed when the approved contest runner accepted them.
  // The board may be read after the event's filing window.
  const rows = [];
  for (const receipt of source.results || []) {
    if (!/^[a-f0-9]{64}$/.test(receipt.sha256 || '') || !/^\d{1,25}$/.test(receipt.x_id || '')) continue;
    const bytes = await crypto.subtle.sign('HMAC',key,encoder.encode('njc-growth-x-v1\n'+receipt.x_id));
    const entrant = Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
    rows.push(normalizeEffort({
      lane:'contest', contest:'dec20', receipt:'contest:'+receipt.id, entrant, cat:receipt.cat,
      at:receipt.entered_at, media:receipt.sha256, eligible:true, reason:'Verified entry in the City art contest.',
    },receipt.entered_at,{opensAt}));
  }
  return rows;
}
