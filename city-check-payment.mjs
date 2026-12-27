// USDG checks sold by the City can use the existing City settler. The worker verifies
// the payer before doing the read. The box independently checks and simulates the
// authorization against the open claim, under its existing gas limits.
import {sha256} from '@noble/hashes/sha2';
import {bytesToHex, utf8ToBytes} from '@noble/hashes/utils';
import {authorizationSigner, USDG_DOMAIN} from './mint-queue.mjs';
import {CITY_PAYEES, paymentOnChain, queueSettle, selfSettle} from './settle-queue.mjs';

const routes = new Set(['poison-check', 'send-check', 'halt-check', 'full-check']);
const lower = x => typeof x === 'string' ? x.toLowerCase() : '';
const uintTime = x => typeof x === 'string' && /^(0|[1-9][0-9]{0,14})$/.test(x);
const word = x => typeof x === 'string' && /^0x[0-9a-f]{64}$/i.test(x);

export const isCheckRoute = route => routes.has(route);

// A common policy tag identifies these signed authorizations even if a relay
// drops the x402 extras. The random salt stays in the offer, off chain; the
// public nonce reveals neither the checked wallet nor repeated checks of it.
const historyTag = '0x8a747e3db74fcc1b';
function historyNonce(resource, salt) {
  const url = new URL(resource);
  url.searchParams.sort(); // MCP argument objects have no ordering. Duplicate values retain their order.
  const commitment = JSON.stringify(['wallet-history/paid-unknown/v1', url.href, salt]);
  return historyTag + bytesToHex(sha256(utf8ToBytes(commitment))).slice(0, 48);
}
export function historyNonceTerms(path) {
  const nonceSalt = bytesToHex(crypto.getRandomValues(new Uint8Array(24)));
  return {nonceSalt, authorizationNonce: historyNonce(path, nonceSalt)};
}
export const hasHistoryNonce = payload => lower(payload?.payload?.authorization?.nonce).startsWith(historyTag);
export function historyConsent(path, payload) {
  const nonce = lower(payload?.payload?.authorization?.nonce);
  if (!nonce.startsWith(historyTag)) return null; // ordinary client-generated nonce
  const {authorizationNonce, nonceSalt} = payload?.accepted?.extra || {};
  return /^[0-9a-f]{48}$/.test(nonceSalt || '') && nonce === lower(authorizationNonce) && nonce === historyNonce(path, nonceSalt);
}

export function cityCheck(route, terms) {
  return routes.has(route) && CITY_PAYEES.has(lower(terms?.payTo)) &&
    lower(terms.asset) === lower(USDG_DOMAIN.verifyingContract);
}

// The checks verifyCityCheck makes without the chain: the offer, the authorization's fields, its window and its signature.
// null when they all pass. The worker uses it to start a signed check's read before the chain half of verify (MiraiFi 12-27).
export function localCityCheck(payload, terms, now = Math.floor(Date.now() / 1000)) {
  const {authorization: a, signature} = payload?.payload || {};
  const accepted = payload?.accepted;
  const matches = payload?.x402Version === 2
    ? accepted?.scheme === 'exact' && accepted.network === 'eip155:4663' &&
      lower(accepted.payTo) === lower(terms.payTo) && lower(accepted.asset) === lower(terms.asset) &&
      accepted.amount === terms.maxAmountRequired
    : payload.x402Version === 1 && payload.scheme === 'exact' && ['robinhood', 'eip155:4663'].includes(payload.network);
  if (!matches)
    return {isValid: false, invalidReason: 'payment_requirements_mismatch'};
  if (!a || !/^0x[0-9a-f]{40}$/i.test(a.from) || !word(a.nonce) ||
      lower(a.to) !== lower(terms.payTo) || a.value !== terms.maxAmountRequired ||
      !uintTime(a.validAfter) || !uintTime(a.validBefore))
    return {isValid: false, invalidReason: 'invalid_authorization'};
  if (Number(a.validAfter) >= now || Number(a.validBefore) <= now + 30)
    return {isValid: false, invalidReason: 'authorization_outside_valid_window'};
  if (authorizationSigner(a, signature) !== lower(a.from))
    return {isValid: false, invalidReason: 'invalid_signature'};
  return null;
}

export async function verifyCityCheck(payload, terms, rpc, now = Math.floor(Date.now() / 1000)) {
  const refused = localCityCheck(payload, terms, now);
  if (refused) return refused;
  const a = payload.payload.authorization;
  const payer = lower(a.from).slice(2).padStart(64, '0');
  const read = data => ['eth_call', [{to: terms.asset, data}, 'latest']];
  try {
    const [used, balance] = await rpc([read('0xe94a0102' + payer + a.nonce.slice(2)), read('0x70a08231' + payer)]);
    if (!word(used) || !word(balance)) throw Error();
    if (BigInt(used) !== 0n) return {isValid: false, invalidReason: 'authorization_already_used'};
    if (BigInt(balance) < BigInt(a.value)) return {isValid: false, invalidReason: 'insufficient_funds'};
    return {isValid: true, payer: a.from, balance: BigInt(balance).toString()};
  } catch {
    return {isValid: false, unavailable: true, invalidReason: 'Payment verification temporarily unavailable'};
  }
}

// Bind recovery to the signed fields and the original URL including its entire query.
function historyRecoveryPath(path, payload) {
  if (payload.x402Version !== 2 || !/^\/x402\/(poison-check|send-check)\?/.test(path)) return path;
  const url = new URL(path, 'https://local.invalid');
  url.searchParams.sort();
  return url.pathname + url.search;
}

function proofKey(path, payload) {
  const {authorization: a, signature} = payload.payload, rail = payload.accepted || payload;
  const fields = [path, payload.x402Version, rail.scheme, rail.network, lower(rail.asset), lower(rail.payTo), rail.amount,
    lower(a.from), lower(a.to), a.value, a.validAfter, a.validBefore, lower(a.nonce), lower(signature)];
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify(fields))));
}

export async function recoverCityCheck(db, path, payload, rpc) {
  const a = payload?.payload?.authorization, signature = payload?.payload?.signature;
  if (!db?.prepare || !word(a?.nonce) || typeof a.from !== 'string' || typeof signature !== 'string' ||
      !/^0x[0-9a-f]{130}$/i.test(signature)) return null;
  let row;
  try {
    row = await db.prepare("SELECT id, status, tx, check_answer FROM njc_settle_queue WHERE payer=? AND nonce=? AND source='tool' AND check_answer IS NOT NULL")
      .bind(lower(a.from), lower(a.nonce)).first();
  } catch (e) {
    // Old schemas cannot contain a prepared answer. Other read failures must stop a retry.
    if (/no such table: njc_settle_queue|no such column: check_answer/i.test(String(e.message))) return null;
    throw e;
  }
  if (!row) return null;
  const saved = JSON.parse(row.check_answer);
  if (saved.key !== proofKey(historyRecoveryPath(path, payload), payload) && saved.key !== proofKey(path, payload)) return {conflict: true};
  if (row.status === 'settled' && word(row.tx)) {
    const marked = await db.prepare('UPDATE x402_claims SET tx=? WHERE id=? AND token=? AND (tx IS NULL OR tx=?)')
      .bind(row.tx, saved.claimId, saved.claimToken, row.tx).run();
    if (!marked.meta?.changes) return {checking: true};
    // The claim stays spent even after the prepared read has been delivered.
    await db.prepare('UPDATE njc_settle_queue SET check_answer=NULL WHERE id=?').bind(row.id).run();
    return {result: saved.result, payment: {...saved.payment, tx: row.tx},
      receipt: {success: true, transaction: row.tx, payer: saved.payment.payer, network: 'eip155:4663'}};
  }
  if (saved.respondOnVerify && ['queued', 'sending', 'sent'].includes(row.status)) {
    return {result: saved.result, payment: {...saved.payment, settlement: 'pending'}};
  }
  if (['refused','abandoned','lapsed'].includes(row.status) && (await paymentOnChain(rpc, a)).unused) {
    await db.prepare('DELETE FROM x402_claims WHERE id=? AND token=? AND tx IS NULL').bind(saved.claimId, saved.claimToken).run();
    await db.prepare('UPDATE njc_settle_queue SET check_answer=NULL WHERE id=?').bind(row.id).run();
    return {refused: true};
  }
  return {checking: true};
}

export function boundedHistoryResult(result) {
  // Keep the check's conclusion and warnings. History lists can grow without bound.
  const {chainId, address, from, to, verdict, why, window, payeeWindow, flags, poisonedHistory, blocklisted, poisoned, lookalikes} = result;
  return {chainId, address, from, to, verdict, why, window, payeeWindow, flags, poisonedHistory,
    blocklisted: blocklisted?.slice(0, 25), lookalikes: lookalikes?.slice(0, 25),
    poisoned: poisoned?.slice(0, 25).map(({token, tx, from, to, why}) => ({token, tx, from, to, why: why?.map(reason => reason.slice(0, 200))})),
    truncated: true, note: 'Evidence lists are truncated. Verify the full destination before sending.'};
}

export async function settleCityCheck(db, path, payload, rpc, purchase, verifiedBalance, paidHistory = false) {
  const {authorization, signature} = payload.payload;
  const respondOnVerify = payload.x402Version === 2;
  const saved = {key: proofKey(historyRecoveryPath(path, payload), payload), respondOnVerify, ...purchase};
  let preparedAnswer = JSON.stringify(saved);
  // D1 limits rows to 2 MB. Leave room for the authorization and box columns.
  if (utf8ToBytes(preparedAnswer).length > 1_900_000) {
    if (!paidHistory || !respondOnVerify) return {tooLarge: true};
    saved.result = boundedHistoryResult(purchase.result);
    preparedAnswer = JSON.stringify(saved);
  }
  const entry = {source: 'tool', sourceId: path.split('?')[0], authorization, signature, preparedAnswer};
  if (respondOnVerify) {
    if (typeof verifiedBalance !== 'string' || !/^[0-9]+$/.test(verifiedBalance)) return {checking: true};
    // Only the box owns retries. A slow confirmation must never abandon the queued job.
    const inserted = await queueSettle(db, {...entry, verifiedBalance});
    if (!inserted.queued) {
      const existing = await db.prepare('SELECT id FROM njc_settle_queue WHERE payer=? AND nonce=?')
        .bind(lower(authorization.from), lower(authorization.nonce)).first();
      return existing ? {conflict: true} : {balanceCommitted: true};
    }
  } else {
    const queued = await selfSettle(db, entry, {requireNew: true}).catch(() => ({unknown: true}));
    if (queued.conflict) return {conflict: true};
  }
  return await recoverCityCheck(db, path, payload, rpc) || {checking: true};
}
