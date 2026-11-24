// Skills (KB 11-24): tokens a JazzCat equips by holding them in its own wallet. Only Cats run skills. A Cat with a skill
// equipped takes that kind of City Job first; its $JAZZ tier sets how many skills it runs at once (its slots).
// The catalog lives on the site (newjazzcity.pages.dev/api/public/skills); only skills with a deployed collection count.
export const SLOTS = {0: 1, 1: 1, 2: 2, 3: 4, 4: 8}; // tier level -> skills a Cat runs at once
const word = v => BigInt(v).toString(16).padStart(64, '0'), addr = a => a.toLowerCase().slice(2).padStart(64, '0');

// The deployed skills, in catalog order: [{read, collection}].
export async function skillCatalog(origin, fetcher = fetch) {
  const r = await fetcher(`${origin}/api/public/skills`, {headers: {accept: 'application/json'}});
  if (!r.ok) throw Error('skills catalog ' + r.status);
  const j = await r.json();
  return (j.catalog || []).filter(s => /^0x[0-9a-fA-F]{40}$/.test(s.collection || '') && s.read).map(s => ({read: s.read, collection: s.collection.toLowerCase()}));
}

// aggregate3((address target, bool allowFailure, bytes callData)[]) with balanceOf(wallet) on each collection.
export function encodeBalances(collections, wallet) {
  const n = collections.length, cd = '70a08231' + addr(wallet); // 36 bytes
  const tuple = c => addr(c) + word(1) + word(96) + word(36) + cd + '0'.repeat(56); // callData padded to 64 bytes
  const heads = [], bodies = []; let off = n * 32;
  for (const c of collections) { const t = tuple(c); heads.push(word(off)); bodies.push(t); off += t.length / 2; }
  return '0x82ad56cb' + word(32) + word(n) + heads.join('') + bodies.join('');
}
// (bool success, bytes returnData)[] -> balances (0n where a call failed).
export function decodeBalances(hex, n) {
  const h = hex.replace(/^0x/, ''), at = i => BigInt('0x' + h.slice(i * 64, i * 64 + 64));
  const base = Number(at(0)) / 32, len = Number(at(base)), out = [];
  for (let i = 0; i < Math.min(n, len); i++) {
    const p = base + 1 + Number(at(base + 1 + i)) / 32; // tuple start, in words
    const ok = at(p) === 1n, dataAt = p + Number(at(p + 1)) / 32, dlen = Number(at(dataAt));
    out.push(ok && dlen >= 32 ? at(dataAt + 1) : 0n);
  }
  return out;
}
// The reads a Cat's wallet runs now: skills it holds, the first `slots` of them in catalog order.
export function activeReads(skills, balances, level) {
  return new Set(skills.filter((s, i) => balances[i] > 0n).slice(0, SLOTS[level] ?? 1).map(s => s.read));
}
