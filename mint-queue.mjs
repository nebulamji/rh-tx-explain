// Mint jobs (KB 12-04, "hire a Cat to mint"): the buyer's browser makes fresh wallets, signs each wallet's SeaDrop mintPublic
// (planned by mint_plan, mint-plan.mjs) and hands the City only the signed transactions. The City stores them and the box
// sender (/srv/njc/jobs/wire/mint-sender.mjs) broadcasts them the moment the public stage opens. The City never holds or can
// rebuild a wallet key: a signed transaction carries none.
//
// Every signed transaction is decoded here and checked before a job is stored: an EIP-1559 transaction for chain 4663, to
// SeaDrop, calling mintPublic for this collection with an allowed fee recipient, no third-party minter, a quantity inside the
// stage's per-wallet limit and exactly the stage's price; a valid low-s signature; nonce 0 on the transaction and on chain; no
// sender twice. The stage itself is read again (mint_plan's checks) and the job's start must be the stage's start on chain.
// JazzCats is always refused. Signed transactions are never shown publicly before the open: anyone holding one could send it
// early, where it reverts and spends the wallet's nonce.
//
// Payment (TODO, deliberately not wired): KB's terms are N × 2 USDG to the hired Cat's wallet, from the buyer's main wallet
// (mintJobTerms). Wiring it means calling the worker's x402Charge(req, url, mintJobTerms(...)) before the job is stored and
// storing only once the payment settles. Until then a job is stored with payment 'todo', and only while MINT_JOBS is on.
import {keccak_256} from '@noble/hashes/sha3';
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex, hexToBytes, utf8ToBytes} from '@noble/hashes/utils';
import {secp256k1} from '@noble/curves/secp256k1';
import {SEADROP, COLLECTION, MAX_WALLETS, readDrop, dropRefusal, feeAllowed, inET} from './mint-plan.mjs';

const ADDRESS = /^0x[0-9a-f]{40}$/, ZERO = '0x' + '0'.repeat(40), CHAIN = 4663n, N = secp256k1.CURVE.n;
const fail = (code, error) => Object.assign(Error(error), {code});
const big = b => b.length ? BigInt('0x' + bytesToHex(b)) : 0n;
const hex = b => '0x' + bytesToHex(b);

// RLP, strict: canonical lengths only, so one signed transaction has exactly one reading.
export function rlpDecode(bytes) {
  const len = (at, n) => { if (n > 4 || at + n > bytes.length || bytes[at] === 0) throw fail('BAD_TX', 'not a valid RLP length'); let v = 0; for (let i = 0; i < n; i++) v = v * 256 + bytes[at + i]; return v; };
  const item = at => {
    const b = bytes[at];
    if (b === undefined) throw fail('BAD_TX', 'the transaction ends early');
    if (b < 0x80) return [bytes.subarray(at, at + 1), at + 1];
    let start, size, list = b >= 0xc0;
    const tag = list ? b - 0xc0 : b - 0x80;
    if (tag < 56) { start = at + 1; size = tag; }
    else { const n = tag - 55; start = at + 1 + n; size = len(at + 1, n); if (size < 56) throw fail('BAD_TX', 'not a canonical RLP length'); }
    const end = start + size;
    if (end > bytes.length) throw fail('BAD_TX', 'the transaction ends early');
    if (!list) { if (size === 1 && bytes[start] < 0x80) throw fail('BAD_TX', 'not canonical RLP'); return [bytes.subarray(start, end), end]; }
    const out = []; for (let p = start; p < end;) { const [v, next] = item(p); out.push(v); p = next; }
    return [out, end];
  };
  const [v, end] = item(0);
  if (end !== bytes.length) throw fail('BAD_TX', 'there are bytes after the transaction');
  return v;
}
export function rlpEncode(v) {
  const head = (n, base) => { if (n < 56) return [base + n]; const b = []; for (let x = n; x > 0; x = Math.floor(x / 256)) b.unshift(x % 256); return [base + 55 + b.length, ...b]; };
  if (Array.isArray(v)) { const body = v.map(rlpEncode), size = body.reduce((s, b) => s + b.length, 0), out = new Uint8Array(head(size, 0xc0).length + size);
    out.set(head(size, 0xc0)); let p = head(size, 0xc0).length; for (const b of body) { out.set(b, p); p += b.length; } return out; }
  if (v.length === 1 && v[0] < 0x80) return v;
  const h = head(v.length, 0x80), out = new Uint8Array(h.length + v.length); out.set(h); out.set(v, h.length); return out;
}
// A scalar has no leading zero byte (RLP's canonical integer); an address is 20 bytes.
const scalar = (b, what) => { if (b.length && b[0] === 0) throw fail('BAD_TX', `${what} is not a canonical number`); if (b.length > 32) throw fail('BAD_TX', `${what} is too large`); return big(b); };
export const txHash = raw => hex(keccak_256(hexToBytes(String(raw).replace(/^0x/, ''))));

// An EIP-1559 (type 2) transaction: decoded, its sender recovered. Every other type is refused: legacy, 2930, blob, and
// EIP-7702 (which would let a signature hand the wallet's code to someone else).
export function decodeMintTx(raw) {
  if (typeof raw !== 'string' || !/^0x[0-9a-f]+$/i.test(raw) || raw.length % 2 || raw.length > 4002) throw fail('BAD_TX', 'a signed transaction is 0x-prefixed hex, at most 2,000 bytes');
  const bytes = hexToBytes(raw.slice(2));
  if (bytes[0] !== 0x02) throw fail('BAD_TX', 'only EIP-1559 (type 2) transactions are taken');
  const f = rlpDecode(bytes.subarray(1));
  if (!Array.isArray(f) || f.length !== 12 || f.slice(0, 8).some(Array.isArray) || !Array.isArray(f[8]) || f.slice(9).some(Array.isArray)) throw fail('BAD_TX', 'not an EIP-1559 transaction');
  const [chainId, nonce, tip, maxFee, gas] = ['chainId', 'nonce', 'maxPriorityFeePerGas', 'maxFeePerGas', 'gas'].map((w, i) => scalar(f[i], w));
  if (f[5].length !== 20) throw fail('BAD_TX', 'the transaction has no 20-byte to address');
  const value = scalar(f[6], 'value'), yParity = scalar(f[9], 'yParity'), r = scalar(f[10], 'r'), s = scalar(f[11], 's');
  // The signature: yParity 0 or 1, 0 < r < n, and low s (nodes refuse a high-s signature, so it could never be sent).
  if (yParity > 1n) throw fail('BAD_SIGNATURE', 'yParity is 0 or 1');
  if (r <= 0n || r >= N || s <= 0n || s >= N) throw fail('BAD_SIGNATURE', 'r and s are out of range');
  if (s > N / 2n) throw fail('BAD_SIGNATURE', 'the signature has a high s');
  const unsigned = rlpEncode(f.slice(0, 9)), payload = new Uint8Array(unsigned.length + 1); payload[0] = 2; payload.set(unsigned, 1);
  let from;
  try { const pub = new secp256k1.Signature(r, s).addRecoveryBit(Number(yParity)).recoverPublicKey(keccak_256(payload)).toRawBytes(false);
    from = hex(keccak_256(pub.subarray(1)).subarray(12)); } catch { throw fail('BAD_SIGNATURE', 'the signature does not recover a sender'); }
  return {type: 2, chainId, nonce, maxPriorityFeePerGas: tip, maxFeePerGas: maxFee, gas, to: hex(f[5]), value, data: hex(f[7]),
    accessList: f[8].length, from, hash: hex(keccak_256(bytes))};
}

// mintPublic(nftContract, feeRecipient, minterIfNotPayer, quantity), exactly: the selector and four words, nothing appended.
export function readMintPublic(data) {
  const h = String(data).toLowerCase();
  if (!h.startsWith('0x161ac21f') || h.length !== 10 + 4 * 64) return null;
  const w = h.slice(10).match(/.{64}/g);
  if (!w.slice(0, 3).every(x => /^0{24}/.test(x))) return null;
  return {nft: '0x' + w[0].slice(24), feeRecipient: '0x' + w[1].slice(24), minter: '0x' + w[2].slice(24), quantity: BigInt('0x' + w[3])};
}

// One decoded transaction against the stage as read now (r from readDrop). Returns the problem, or null.
export function mintTxProblem(t, nft, r) {
  if (t.chainId !== CHAIN) return ['WRONG_CHAIN', `it is signed for chain ${t.chainId}, not Robinhood Chain (4663)`];
  if (t.to !== SEADROP) return ['WRONG_TO', `it is sent to ${t.to}, not SeaDrop (${SEADROP})`];
  const m = readMintPublic(t.data);
  if (!m) return ['BAD_CALLDATA', 'its data is not a plain SeaDrop mintPublic call'];
  if (m.nft !== nft) return ['WRONG_CONTRACT', `it mints ${m.nft}, not ${nft}`];
  if (m.minter !== ZERO) return ['BAD_CALLDATA', 'it names a minter other than its own wallet'];
  if (!feeAllowed(r, m.feeRecipient)) return ['BAD_CALLDATA', `its fee recipient ${m.feeRecipient} is not one the drop allows`];
  if (m.quantity < 1n || m.quantity > BigInt(r.drop.maxPerWallet)) return ['OVER_WALLET_CAP', `it mints ${m.quantity}; the stage allows 1 to ${r.drop.maxPerWallet} per wallet`];
  if (t.value !== m.quantity * r.drop.mintPrice) return ['WRONG_VALUE', `it pays ${t.value} wei; ${m.quantity} at the stage's price is ${m.quantity * r.drop.mintPrice} wei`];
  if (t.nonce !== 0n) return ['NONCE_NOT_ZERO', `its nonce is ${t.nonce}; a fresh wallet's mint is nonce 0`];
  if (t.accessList) return ['BAD_TX', 'it carries an access list'];
  if (t.gas < 21_000n || t.gas > 30_000_000n) return ['BAD_TX', 'its gas limit is out of range'];
  if (t.maxPriorityFeePerGas > t.maxFeePerGas) return ['BAD_TX', 'its tip is over its max fee'];
  if (r.baseFee != null && t.maxFeePerGas < r.baseFee) return ['FEE_TOO_LOW', `its max fee ${t.maxFeePerGas} is under the current base fee ${r.baseFee}`];
  return null;
}

/// body: {nftContract, startTime, signedTxs, cat, payment: {from}}. rpc(calls) -> results (null for a revert).
/// Returns {job, txs} ready to store, or {code, error}.
export async function checkMintJob(body = {}, {rpc}) {
  try {
    const nft = String(body.nftContract ?? '').toLowerCase();
    if (!ADDRESS.test(nft) || nft === ZERO) throw fail('BAD_INPUT', 'nftContract is the collection\'s 0x address on Robinhood Chain.');
    if (nft === COLLECTION) throw fail('JAZZCATS_REFUSED', 'JazzCats are never minted through this service. Mint them from your own wallet.');
    if (!Number.isSafeInteger(body.startTime) || body.startTime <= 0) throw fail('BAD_INPUT', 'startTime is the stage\'s start, in seconds since 1970 (from mint_plan).');
    const cat = body.cat; if (!Number.isSafeInteger(cat) || cat < 1 || cat > 5678) throw fail('BAD_INPUT', 'cat is the JazzCat hired for the job, 1 to 5678.');
    const payer = String(body.payment?.from ?? '').toLowerCase();
    if (!ADDRESS.test(payer) || payer === ZERO) throw fail('BAD_INPUT', 'payment.from is the main wallet that pays for the job.');
    const raws = body.signedTxs;
    if (!Array.isArray(raws) || !raws.length || raws.length > MAX_WALLETS) throw fail('BAD_INPUT', `signedTxs is a list of 1 to ${MAX_WALLETS} signed transactions.`);
    const txs = raws.map((raw, i) => { try { return {...decodeMintTx(raw), raw: raw.toLowerCase()}; } catch (e) { throw fail(e.code || 'BAD_TX', `transaction ${i + 1}: ${e.message}`); } });
    if (new Set(txs.map(t => t.hash)).size !== txs.length) throw fail('DUPLICATE_TX', 'The same signed transaction is in the list twice.');
    const seen = new Set(); for (const [i, t] of txs.entries()) { if (seen.has(t.from)) throw fail('DUPLICATE_SENDER', `transaction ${i + 1}: its wallet ${t.from} already signs another mint here; one mint per wallet.`); seen.add(t.from); }
    if (seen.has(payer)) throw fail('BAD_INPUT', 'The paying main wallet is not one of the minting wallets.');
    const r = await readDrop(nft, {rpc, probe: txs[0].from});
    const maxQ = txs.reduce((m, t) => { const q = readMintPublic(t.data)?.quantity ?? 1n; return q > m ? q : m; }, 1n);
    const no = dropRefusal(r, Number(maxQ > 65535n ? 65536n : maxQ)); if (no) throw fail(no.code, no.error);
    if (r.drop.startTime !== body.startTime) throw fail('START_MISMATCH', `The stage starts at ${r.drop.startTime} (${inET(r.drop.startTime)}) on chain, not ${body.startTime}. Plan again.`);
    for (const [i, t] of txs.entries()) { const p = mintTxProblem(t, nft, r); if (p) throw fail(p[0], `transaction ${i + 1}: ${p[1]}.`); }
    // Each wallet's nonce on chain is still 0, so its signed mint can land (batches of 100, as the official node takes them).
    for (let i = 0; i < txs.length; i += 100) {
      const part = txs.slice(i, i + 100), got = await rpc(part.map(t => ['eth_getTransactionCount', [t.from, 'latest']]));
      const used = part.filter((t, k) => !/^0x0*$/i.test(String(got[k] ?? '')));
      if (used.length) throw fail('NONCE_USED', `${used.length} wallet(s) have already sent a transaction, so their mint can never land (first: ${used[0].from}).`);
    }
    const q = txs.map(t => Number(readMintPublic(t.data).quantity));
    return {job: {nft, startTime: body.startTime, cat, payer, priceWei: r.drop.mintPrice.toString(), endTime: r.drop.endTime, count: txs.length,
      nfts: q.reduce((s, x) => s + x, 0)}, txs: txs.map((t, i) => ({i, sender: t.from, hash: t.hash, raw: t.raw, quantity: q[i]}))};
  } catch (e) {
    if (e.code && typeof e.code === 'string') return {code: e.code, error: e.message};
    return {code: 'MINT_UNAVAILABLE', error: 'Could not check the mint right now. Try again in a moment.'};
  }
}

// KB 12-04: 2 USDG a mint, to the hired Cat's wallet, paid by the buyer's main wallet; one mint is one wallet's signed
// transaction. Pure: the terms the worker's x402Charge takes ({micro, payTo, description, robinhoodOnly, exactPayer}).
export const MINT_FEE_MICRO = 2_000_000;
export function mintJobTerms({count, cat, catWallet, payer}) {
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_WALLETS) throw fail('BAD_INPUT', `count is 1 to ${MAX_WALLETS}`);
  if (!ADDRESS.test(String(catWallet).toLowerCase()) || !ADDRESS.test(String(payer).toLowerCase())) throw fail('BAD_INPUT', 'catWallet and payer are 0x addresses');
  return {micro: count * MINT_FEE_MICRO, payTo: catWallet, exactPayer: payer, robinhoodOnly: true,
    description: `JazzCat #${cat} sends ${count} signed mint${count === 1 ? '' : 's'} at the open of a public drop (2 USDG each)`};
}

export const MINT_SQL = [
  `CREATE TABLE IF NOT EXISTS njc_mint_jobs(id TEXT PRIMARY KEY, nft TEXT NOT NULL, start_time INTEGER NOT NULL, end_time INTEGER NOT NULL,
    cat INTEGER NOT NULL, payer TEXT NOT NULL, pay_to TEXT NOT NULL, fee_micro INTEGER NOT NULL, payment TEXT NOT NULL, price_wei TEXT NOT NULL,
    count INTEGER NOT NULL, nfts INTEGER NOT NULL, status TEXT NOT NULL, note TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS njc_mint_txs(job TEXT NOT NULL, i INTEGER NOT NULL, sender TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, raw TEXT NOT NULL,
    quantity INTEGER NOT NULL, status TEXT NOT NULL, error TEXT, block INTEGER, PRIMARY KEY(job, i))`,
  'CREATE INDEX IF NOT EXISTS njc_mint_jobs_due ON njc_mint_jobs(status, start_time)',
  'CREATE INDEX IF NOT EXISTS njc_mint_txs_sender ON njc_mint_txs(sender, status)'];
const ensure = async db => { for (const s of MINT_SQL) await db.prepare(s).run(); };
const many = async (db, stmts) => db.batch ? db.batch(stmts) : Promise.all(stmts.map(s => s.run()));
const JOB_STATUS = new Set(['firing', 'sent', 'done', 'aborted']), TX_STATUS = new Set(['sent', 'minted', 'reverted', 'failed', 'skipped', 'pending']);
const json = (body, status = 200) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*'}});
// The sender's shared secret, compared by digest so the comparison takes the same time however much matches.
const sameSecret = (got, want) => { if (!want || typeof got !== 'string') return false; const a = sha256(utf8ToBytes(got)), b = sha256(utf8ToBytes('Bearer ' + want)); let d = 0; for (let i = 0; i < 32; i++) d |= a[i] ^ b[i]; return d === 0; };

/// /mint/jobs (POST, a buyer), /mint/jobs/due and /mint/jobs/report (the box sender, Bearer MINT_SENDER_SECRET),
/// /mint/jobs/{id} (GET, status without the signed transactions). Dark unless MINT_JOBS is 'on'.
/// deps: {rpc, catWallet(cat) -> 0x, now() -> ms}
export async function mintJobsRoute(req, env, {rpc, catWallet, now = Date.now} = {}) {
  if (env?.MINT_JOBS !== 'on') return json({error: 'Mint jobs are not open yet.'}, 404);
  const db = env.QDB; if (!db) return json({error: 'Mint jobs are unavailable right now.'}, 503);
  const url = new URL(req.url), path = url.pathname, sec = () => Math.floor(now() / 1000);
  if (path === '/mint/jobs' && req.method === 'POST') {
    const text = await req.text(); if (text.length > 600_000) return json({error: 'The job is too large.', code: 'BAD_INPUT'}, 413);
    let body; try { body = JSON.parse(text); } catch { return json({error: 'Send the job as JSON.', code: 'BAD_INPUT'}, 400); }
    const checked = await checkMintJob(body, {rpc});
    if (checked.code) return json(checked, checked.code === 'MINT_UNAVAILABLE' ? 503 : 400);
    const {job, txs} = checked;
    if (job.startTime < sec() - 30) return json({code: 'STAGE_OPEN', error: 'The stage is already open; jobs are taken only before the open.'}, 400);
    let payTo; try { payTo = String(await catWallet(job.cat)).toLowerCase(); } catch { payTo = ''; }
    if (!ADDRESS.test(payTo)) return json({code: 'BAD_INPUT', error: `JazzCat #${job.cat} has no wallet to be paid into yet.`}, 400);
    const terms = mintJobTerms({count: job.count, cat: job.cat, catWallet: payTo, payer: job.payer});
    // TODO(payment): charge `terms` with x402Charge here and continue only once it settles. Not wired (KB 12-04).
    const id = bytesToHex(keccak_256(utf8ToBytes([job.nft, job.startTime, ...txs.map(t => t.hash).sort()].join(':')))).slice(0, 32);
    await ensure(db);
    const existing = await db.prepare('SELECT status FROM njc_mint_jobs WHERE id=?').bind(id).first();
    if (existing) return json({job: id, status: existing.status, existing: true, check: `${url.origin}/mint/jobs/${id}`});
    // A wallet already waiting in another job would be sent twice; its second copy could only fail.
    for (let i = 0; i < txs.length; i += 90) { const part = txs.slice(i, i + 90);
      const hit = await db.prepare(`SELECT sender FROM njc_mint_txs WHERE status='queued' AND sender IN (${part.map(() => '?').join(',')}) LIMIT 1`).bind(...part.map(t => t.sender)).first();
      if (hit) return json({code: 'DUPLICATE_SENDER', error: `The wallet ${hit.sender} is already waiting in another job.`}, 409); }
    const at = now();
    await many(db, [db.prepare(`INSERT INTO njc_mint_jobs(id,nft,start_time,end_time,cat,payer,pay_to,fee_micro,payment,price_wei,count,nfts,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,'todo',?,?,?,'queued',?,?)`).bind(id, job.nft, job.startTime, job.endTime, job.cat, job.payer, payTo, terms.micro, job.priceWei, job.count, job.nfts, at, at),
      ...txs.map(t => db.prepare(`INSERT INTO njc_mint_txs(job,i,sender,hash,raw,quantity,status) VALUES(?,?,?,?,?,?,'queued')`).bind(id, t.i, t.sender, t.hash, t.raw, t.quantity))]);
    return json({job: id, status: 'queued', mints: job.count, nfts: job.nfts, startTime: job.startTime, startsAt: inET(job.startTime),
      payment: {status: 'todo', terms: {usdg: terms.micro / 1e6, payTo: terms.payTo, from: terms.exactPayer}},
      check: `${url.origin}/mint/jobs/${id}`, note: 'Keep each wallet unused until the open: its mint is signed at nonce 0.'}, 201);
  }
  if (path === '/mint/jobs/due' || path === '/mint/jobs/report') {
    if (!sameSecret(req.headers.get('authorization'), env.MINT_SENDER_SECRET)) return json({error: 'unauthorized'}, 401);
    await ensure(db);
    if (path === '/mint/jobs/due' && req.method === 'GET') {
      // Due: queued, starting within the next minute (or up to ten minutes ago, for a sender that was down at the open).
      const within = Math.min(Math.max(Number(url.searchParams.get('within')) || 60, 1), 300), t = sec();
      const {results: rows} = await db.prepare(`SELECT id,nft,start_time,end_time,price_wei,count FROM njc_mint_jobs WHERE status='queued' AND start_time<=? AND start_time>=?
        ORDER BY start_time LIMIT 20`).bind(t + within, t - 600).all();
      const jobs = [];
      for (const j of rows) { const {results: tx} = await db.prepare('SELECT i,sender,hash,raw,quantity FROM njc_mint_txs WHERE job=? ORDER BY i').bind(j.id).all();
        jobs.push({id: j.id, nftContract: j.nft, startTime: j.start_time, endTime: j.end_time, mintPriceWei: j.price_wei, txs: tx}); }
      return json({now: t, jobs});
    }
    if (path === '/mint/jobs/report' && req.method === 'POST') {
      let b; try { b = await req.json(); } catch { return json({error: 'Send the report as JSON.'}, 400); }
      if (!/^[0-9a-f]{32}$/.test(String(b?.job)) || !JOB_STATUS.has(b?.status)) return json({error: 'job and status (firing, sent, done or aborted) are required'}, 400);
      const rows = Array.isArray(b.txs) ? b.txs.slice(0, MAX_WALLETS) : [];
      if (rows.some(x => !/^0x[0-9a-f]{64}$/.test(String(x?.hash)) || !TX_STATUS.has(x?.status))) return json({error: 'each tx is {hash, status, error?, block?}'}, 400);
      const r = await many(db, [db.prepare('UPDATE njc_mint_jobs SET status=?, note=?, updated_at=? WHERE id=?').bind(b.status, b.note == null ? null : String(b.note).slice(0, 300), now(), b.job),
        ...rows.map(x => db.prepare('UPDATE njc_mint_txs SET status=?, error=?, block=? WHERE job=? AND hash=?')
          .bind(x.status, x.error == null ? null : String(x.error).slice(0, 200), Number.isSafeInteger(x.block) ? x.block : null, b.job, x.hash))]);
      return json({ok: true, job: b.job, updated: rows.length, found: (r?.[0]?.meta?.changes ?? 1) > 0});
    }
    return json({error: 'Not found'}, 404);
  }
  const m = /^\/mint\/jobs\/([0-9a-f]{32})$/.exec(path);
  if (m && req.method === 'GET') {
    await ensure(db);
    const j = await db.prepare('SELECT id,nft,start_time,cat,payment,count,nfts,status,note FROM njc_mint_jobs WHERE id=?').bind(m[1]).first();
    if (!j) return json({error: 'No such job.'}, 404);
    const {results} = await db.prepare('SELECT status, COUNT(*) AS n FROM njc_mint_txs WHERE job=? GROUP BY status').bind(m[1]).all();
    // The status only: the signed transactions are never shown, before or after the open.
    return json({job: j.id, nftContract: j.nft, startTime: j.start_time, startsAt: inET(j.start_time), cat: j.cat, mints: j.count, nfts: j.nfts,
      status: j.status, payment: j.payment, ...(j.note ? {note: j.note} : {}), txs: Object.fromEntries(results.map(x => [x.status, Number(x.n)]))});
  }
  return json({error: 'Not found'}, 404);
}
