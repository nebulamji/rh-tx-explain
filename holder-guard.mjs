// Holder guard (KB 11-24): the poison check and the send check are free for the wallets we serve. A JazzCat holder, or a
// Cat's own ERC-6551 wallet, gets GUARD_CAPS.cat free guard reads a day; a $JAZZ holder (any amount) gets GUARD_CAPS.jazz;
// everyone else pays the normal x402 price. Access, never a payout. The perk is keyed to the wallet being checked, so
// anyone can check a holder's wallet for free and nobody else's. Fail closed: a read or quota error means no perk.
const CATS = '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2', JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc', CHAIN = 4663n;
export const GUARD_CAPS = {cat: 200, jazz: 20};
const balanceOf = a => '0x70a08231' + a.slice(2).padStart(64, '0');
const call = (to, data) => ['eth_call', [{to, data}, 'latest']];
const big = h => BigInt(h && h !== '0x' ? h : '0x0');
// Which perk a wallet has right now, from the chain: holds a Cat, is a Cat's own wallet, holds $JAZZ, or none.
export async function guardPerk(address, rpc) {
  const a = address.toLowerCase();
  const [cats, jazz, tok] = await rpc([call(CATS, balanceOf(a)), call(JAZZ, balanceOf(a)), call(a, '0xfc0c546a')]);
  if (cats == null || jazz == null) throw new Error('holder read unavailable');
  if (big(cats) > 0n) return {kind: 'cat', cats: Number(big(cats))};
  // a Cat's own wallet: its ERC-6551 token() names Robinhood Chain and the JazzCats contract
  if (tok && tok.length >= 2 + 64 * 3 && BigInt('0x' + tok.slice(2, 66)) === CHAIN && '0x' + tok.slice(90, 130).toLowerCase() === CATS)
    return {kind: 'cat-wallet', cat: Number(BigInt('0x' + tok.slice(130, 194)))};
  if (big(jazz) > 0n) return {kind: 'jazz'};
  return null;
}
// One free guard read for `address`, or null. The daily count shares the holder-key table under a "guard:" key, so it
// never spends a holder's 20 free paid reads and needs no new schema.
// tg-4d deep review §9.11: a free guard read that failed or came back incomplete is given back (never below zero).
export const refundGuardRead = (env, wallet, day) => env?.QDB?.prepare ? env.QDB.prepare('UPDATE njc_holder_read_quota SET used=used-1 WHERE wallet=? AND day=? AND used>0').bind('guard:' + String(wallet).toLowerCase(), day).run().catch(() => null) : null;
export async function guardPass(env, address, {rpc, clock = () => Date.now()} = {}) {
  if (!env?.QDB?.prepare || !rpc || !/^0x[0-9a-fA-F]{40}$/.test(address || '')) return null;
  try {
    const perk = await guardPerk(address, rpc);
    if (!perk) return null;
    const wallet = address.toLowerCase(), cap = perk.kind === 'jazz' ? GUARD_CAPS.jazz : GUARD_CAPS.cat, day = new Date(clock()).toISOString().slice(0, 10);
    const used = await env.QDB.prepare(`INSERT INTO njc_holder_read_quota(wallet,day,used) VALUES (?,?,1)
     ON CONFLICT(wallet,day) DO UPDATE SET used=used+1 WHERE used < ? RETURNING used`).bind('guard:' + wallet, day, cap).first();
    if (!Number.isSafeInteger(used?.used) || used.used < 1 || used.used > cap) return null;
    return {...perk, wallet, left: cap - used.used, day};
  } catch { return null; }
}
