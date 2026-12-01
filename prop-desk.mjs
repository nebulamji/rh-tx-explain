// The City's prop desk (City Opening, KB 6:4x and 6:5x PM ET 11-30; drafts/CITY-OPENING.md row 3): a Cat with a proven record
// CLAIMS its starting capital at the City's trading desk, the way a prop firm funds a trader. JazzCat #1 claims first.
//   - The claim: the Cat's holder signs a plain text (EOA or ERC-1271); the Worker records it pending if the Cat is eligible
//     (PROP_DESK_CATS) and has never claimed. One claim per Cat, ever.
//   - The payment: the box payer (jc-jobs prop-desk/prop-desk-pay.mjs) sends exactly PROP_DESK_WEI of ETH from house v2 to
//     the Cat's own wallet, only once KB's go flag exists on the box. The Worker holds no keys and moves nothing.
//   - The record: POST /city/prop-desk/paid {cat, tx} is checked on chain (sent by house v2, to the Cat's wallet, exactly the
//     amount, succeeded, after the claim) and marks it paid. GET /city/prop-desk lists every claim for the trading desk (City
//     Live draws it there), and the Cat's /cat/{N}/record carries a propDesk line.
// Dark until PROP_DESK=on with PROP_DESK_CATS and PROP_DESK_WEI set; KB sets the amount at go.
export const HOUSE = '0xff122dfec6029510aa36996ec6f5a67c84d75bdb'; // house v2: the City wallet that funds the desk
export const MAX_WEI = 5n * 10n ** 16n; // never more than 0.05 ETH per claim, whatever the config says
export const PLACE = 'market-desk'; // the trading desk on the map (places.mjs)
export const SQL = 'CREATE TABLE IF NOT EXISTS njc_prop_desk (cat INTEGER PRIMARY KEY, wallet TEXT NOT NULL, holder TEXT NOT NULL, claimed_at INTEGER NOT NULL, signature TEXT NOT NULL, eth_wei TEXT NOT NULL, status TEXT NOT NULL, paid_tx TEXT UNIQUE, paid_at INTEGER)';
import {keccak_256} from '@noble/hashes/sha3';
import {bytesToHex, utf8ToBytes} from '@noble/hashes/utils';
const low = a => String(a || '').toLowerCase(), ADDR = /^0x[0-9a-f]{40}$/;
// The payment's 32-byte tag (its calldata), bound to this claim: only the payer's own transaction for this claim can record it,
// and the payer can find on chain whether it already paid (the same pattern as the open-audit payouts).
export const payTag = ({cat, wallet, signature}) => '0x' + bytesToHex(keccak_256(utf8ToBytes(`New Jazz City prop desk\n${cat}\n${low(wallet)}\n${low(signature)}`)));

export const claimText = ({cat, wallet, at}) => `New Jazz City prop desk claim\n\nJazzCat #${cat} claims its starting capital at the City's trading desk, paid to its own wallet ${low(wallet)}.\nAt: ${at}`;
export const deskOn = env => env?.PROP_DESK === 'on';
export const eligibleCats = env => new Set(String(env?.PROP_DESK_CATS || '').split(',').map(s => s.trim()).filter(s => /^[1-9]\d{0,3}$/.test(s)).map(Number));
export const amountWei = env => { const v = String(env?.PROP_DESK_WEI || ''); if (!/^[1-9]\d{0,19}$/.test(v)) return null; const w = BigInt(v); return w <= MAX_WEI ? w : null; };
const eth = wei => { const s = BigInt(wei).toString().padStart(19, '0'); return (s.slice(0, -18) + '.' + s.slice(-18)).replace(/\.?0+$/, ''); };

export const PROP_DESK_TOOL = {name: 'prop_desk_claim', title: "Claim a JazzCat's starting capital at the City's trading desk",
  description: "Free. A JazzCat the City has qualified claims its starting capital (ETH) at the City's trading desk, paid by the City to the Cat's own wallet, once per Cat. Call with {cat} for the text its holder signs; call again with {cat, at, signature} to file the claim. The City pays it from its own wallet and the claim shows at the trading desk and on the Cat's record. Trades then stay inside the City's caps.",
  inputSchema: {type: 'object', required: ['cat'], additionalProperties: false, properties: {
    cat: {type: 'integer', minimum: 1, maximum: 5678}, at: {type: 'integer', description: 'the unix time in the text you signed'},
    signature: {type: 'string', description: "the Cat's holder's signature over the text (EOA or ERC-1271)"}}},
  annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true}};

const fail = (text, extra) => ({content: [{type: 'text', text}], isError: true, ...(extra ? {structuredContent: extra} : {})});
const done = out => ({content: [{type: 'text', text: JSON.stringify(out)}], structuredContent: out});

/// deps: {env, db, catWallet(cat), ownerOf(cat), signedBy(account, message, signature) -> bool, now}
export async function propDeskClaim(a = {}, deps) {
  if (!deskOn(deps.env)) return fail("The City's trading desk opens for claims soon.");
  const cat = Number(a.cat);
  if (!Number.isInteger(cat) || cat < 1 || cat > 5678 || !/^[1-9]\d{0,3}$/.test(String(a.cat))) return fail('cat is a JazzCat number, 1 to 5678.');
  if (!eligibleCats(deps.env).has(cat)) return fail(`JazzCat #${cat} isn't qualified for the prop desk yet: the City funds Cats with a proven record.`);
  const wei = amountWei(deps.env); if (!wei) return fail("The desk's starting capital isn't set yet.");
  let wallet, holder; try { [wallet, holder] = (await Promise.all([deps.catWallet(cat), deps.ownerOf(cat)])).map(low); } catch (e) { return fail((e?.message || 'The Cat could not be read') + '; try again.'); }
  if (!ADDR.test(wallet) || !ADDR.test(holder)) return fail('The Cat could not be read; try again.');
  await deps.db.prepare(SQL).run();
  const had = await deps.db.prepare('SELECT * FROM njc_prop_desk WHERE cat=?').bind(cat).first();
  if (had) return done({cat, status: had.status, eth: eth(had.eth_wei), wallet: had.wallet, paidTx: had.paid_tx || null, note: had.status === 'paid' ? 'Already claimed and paid.' : 'Already claimed; the City pays it at the desk.'});
  const nowS = Math.floor((deps.now?.() ?? Date.now()) / 1000);
  if (a.signature == null) { const at = nowS; return done({cat, sign: claimText({cat, wallet, at}), at, signWith: holder, eth: eth(wei), wallet}); }
  const at = Number(a.at);
  if (!Number.isSafeInteger(at) || Math.abs(nowS - at) > 900) return fail('Ask for a fresh text to sign (it is good for 15 minutes).');
  if (typeof a.signature !== 'string' || !await deps.signedBy(holder, claimText({cat, wallet, at}), a.signature)) return fail(`Sign the claim with JazzCat #${cat}'s holder ${holder}.`);
  await deps.db.prepare("INSERT OR IGNORE INTO njc_prop_desk (cat, wallet, holder, claimed_at, signature, eth_wei, status) VALUES (?, ?, ?, ?, ?, ?, 'pending')")
    .bind(cat, wallet, holder, nowS, a.signature, String(wei)).run();
  const row = await deps.db.prepare('SELECT * FROM njc_prop_desk WHERE cat=?').bind(cat).first();
  return done({cat, status: row.status, eth: eth(row.eth_wei), wallet: row.wallet, place: PLACE, note: `Claimed. The City pays ${eth(row.eth_wei)} ETH to JazzCat #${cat}'s own wallet at the trading desk; it shows there and on the Cat's record.`});
}

// The box payer's queue: pending claims, with the exact amount each was claimed at.
export async function pendingPropDesk(db) { // read only: no table yet = nothing pending
  let rows; try { rows = await db.prepare("SELECT cat, wallet, eth_wei, claimed_at, signature FROM njc_prop_desk WHERE status='pending' ORDER BY claimed_at").all(); } catch (e) { if (/no such table/i.test(String(e?.message))) return []; throw e; }
  return (rows.results || []).map(r => ({cat: r.cat, wallet: r.wallet, wei: r.eth_wei, claimedAt: r.claimed_at, signature: r.signature, tag: payTag(r)}));
}
// Paid, checked on chain: a successful ETH transfer sent by house v2 to the Cat's wallet of exactly the claimed amount, carrying
// this claim's tag as its calldata, mined after the claim. Anyone may post it; the chain decides, and only the payer's own
// transaction carries the tag.
export async function recordPropDeskPaid({cat, tx} = {}, {db, rpc}) {
  const n = Number(cat), h = low(tx);
  if (!Number.isInteger(n) || n < 1 || n > 5678 || !/^0x[0-9a-f]{64}$/.test(h)) throw Object.assign(Error('Send cat and the payment tx.'), {status: 400});
  await db.prepare(SQL).run();
  const row = await db.prepare('SELECT * FROM njc_prop_desk WHERE cat=?').bind(n).first();
  if (!row) throw Object.assign(Error('No prop desk claim for that Cat.'), {status: 404});
  if (row.status === 'paid') { if (low(row.paid_tx) === h) return view(row); throw Object.assign(Error('That claim was paid by another transaction.'), {status: 409}); }
  const [t, rc] = await rpc([['eth_getTransactionByHash', [h]], ['eth_getTransactionReceipt', [h]]]);
  if (!t || !rc || rc.status !== '0x1' || low(t.from) !== HOUSE || low(t.to) !== low(row.wallet) || BigInt(t.value || 0) !== BigInt(row.eth_wei) || low(t.input) !== payTag(row))
    throw Object.assign(Error(`That is not the City's tagged ${eth(row.eth_wei)} ETH payment from ${HOUSE} to JazzCat #${n}'s wallet ${row.wallet} for this claim.`), {status: 400});
  const [blk] = await rpc([['eth_getBlockByNumber', [rc.blockNumber, false]]]);
  const paidAt = Number(BigInt(blk?.timestamp || '0x0'));
  if (paidAt < row.claimed_at) throw Object.assign(Error('That payment was sent before the claim.'), {status: 400});
  const up = await db.prepare("UPDATE njc_prop_desk SET status='paid', paid_tx=?, paid_at=? WHERE cat=? AND status='pending'").bind(h, paidAt, n).run();
  const after = await db.prepare('SELECT * FROM njc_prop_desk WHERE cat=?').bind(n).first();
  if (Number(up?.meta?.changes ?? up?.changes ?? 0) !== 1 && low(after?.paid_tx) !== h) throw Object.assign(Error('That claim was recorded paid by another transaction meanwhile.'), {status: 409});
  return view(after);
}
const view = r => ({cat: r.cat, wallet: r.wallet, status: r.status, eth: eth(r.eth_wei), claimedAt: new Date(r.claimed_at * 1000).toISOString(),
  paidTx: r.paid_tx || null, paidAt: r.paid_at ? new Date(r.paid_at * 1000).toISOString() : null, place: PLACE});
// GET /city/prop-desk: every claim, for the trading desk in City Live.
export async function propDeskView(db) {
  let rows = []; try { rows = (await db.prepare('SELECT * FROM njc_prop_desk ORDER BY claimed_at DESC LIMIT 200').all()).results || []; } // read only
  catch (e) { if (!/no such table/i.test(String(e?.message))) return {schema: 'njc-prop-desk/v1', claims: [], unavailable: true}; }
  return {schema: 'njc-prop-desk/v1', place: PLACE, claims: rows.map(view), rule: "A Cat the City qualifies claims its starting capital once; the City pays its own wallet at the trading desk."};
}
// The Cat's record line (null when it never claimed, so other records are unchanged).
export async function propDeskOf(db, cat) { // read only: no table creation on every record read; no table = never claimed
  try { const r = await db.prepare('SELECT * FROM njc_prop_desk WHERE cat=?').bind(Number(cat)).first(); return r ? view(r) : null; } catch { return null; }
}
