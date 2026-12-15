// USDG checks sold by the City can use the existing City settler. The worker verifies
// the payer before doing the read. The box independently checks and simulates the
// authorization against the open claim, under its existing gas limits.
import {authorizationSigner, USDG_DOMAIN} from './mint-queue.mjs';
import {CITY_PAYEES, paymentOnChain, selfSettle} from './settle-queue.mjs';

const routes = new Set(['poison-check', 'send-check', 'halt-check', 'full-check']);
const lower = x => typeof x === 'string' ? x.toLowerCase() : '';
const uintTime = x => typeof x === 'string' && /^(0|[1-9][0-9]{0,14})$/.test(x);
const word = x => typeof x === 'string' && /^0x[0-9a-f]{64}$/i.test(x);

export function cityCheck(route, terms) {
  return routes.has(route) && CITY_PAYEES.has(lower(terms.payTo)) &&
    lower(terms.asset) === lower(USDG_DOMAIN.verifyingContract);
}

export async function verifyCityCheck(payload, terms, rpc, now = Math.floor(Date.now() / 1000)) {
  const {authorization: a, signature} = payload.payload;
  const accepted = payload.accepted;
  const matches = payload.x402Version === 2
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
  const payer = lower(a.from).slice(2).padStart(64, '0');
  const read = data => ['eth_call', [{to: terms.asset, data}, 'latest']];
  try {
    const [used, balance] = await rpc([read('0xe94a0102' + payer + a.nonce.slice(2)), read('0x70a08231' + payer)]);
    if (!word(used) || !word(balance)) throw Error();
    if (BigInt(used) !== 0n) return {isValid: false, invalidReason: 'authorization_already_used'};
    if (BigInt(balance) < BigInt(a.value)) return {isValid: false, invalidReason: 'insufficient_funds'};
    return {isValid: true, payer: a.from};
  } catch {
    return {isValid: false, unavailable: true, invalidReason: 'Payment verification temporarily unavailable'};
  }
}

export async function settleCityCheck(db, path, payload, rpc) {
  const {authorization, signature} = payload.payload;
  const queued = await selfSettle(db, {source: 'tool', sourceId: path, authorization, signature}, {requireNew: true}).catch(() => ({}));
  if (queued.conflict) return {conflict: true};
  if (queued.tx) return {success: true, transaction: queued.tx, payer: authorization.from, network: 'eip155:4663'};
  if ((queued.refused || queued.abandoned) && (await paymentOnChain(rpc, authorization)).unused)
    return {success: false, errorReason: 'Payment was not settled. Request a fresh challenge.'};
  return {checking: true};
}
