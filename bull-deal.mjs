// The Bull lane (KB 11-26): one door for anyone to settle a deal on Timotheia (formerly Bull; same team, API and contracts,
// renamed by 12-27) through Jazz.Bot. bull_deal plans only: it asks Timotheia's API for the unsigned approve +
// createAgreement steps, built with Jazz.Bot's ref, checks them, and hands them back for the payer to sign in its own
// wallet. No account, no custody, nothing sent. Timotheia charges no protocol fee (api.timotheia.com/api/v1
// agentFacts.fees "0%", read 12-27) and JazzFeeFlow never received a BULL partner share, so nothing from these deals is
// burned. Each answer words the fee from Timotheia's own quote (feeFacts), never from a constant. The web door is
// https://newjazzcity.pages.dev/bull/.
import {keccak_256} from '@noble/hashes/sha3';
import {bytesToHex, utf8ToBytes} from '@noble/hashes/utils';
import {listed} from './blocklist.mjs';
import {checksum} from './vendor/jazzcat/keccak.js';
import {isHeld} from './check-hold.mjs';

export const BULL_API = 'https://www.bull.family/api/v1';
export const JAZZ_FEE_FLOW = '0x338363c90595b8a35539c5f232108cb4090f0d8e';
// The ref is JazzFeeFlow itself, the same default as City Jobs (newjazzcity-site functions/api/jobs/[[path]].js). It was
// set up for Bull's partner share (a push, TM 11-27); with Timotheia's fee at 0% nothing arrives (JazzFeeFlow received 0
// BULL from 11-19 to 12-27). Env BULL_REF overrides.
export const BULL_REF_DEFAULT = JAZZ_FEE_FLOW;
export const BULL_LANE = 'https://newjazzcity.pages.dev/bull/';
export const TIMOTHEIA = 'Timotheia (formerly Bull)';
export const TIMOTHEIA_AGREEMENT = '0x68EA365B103f98392B1e5Be9f38d4AD47B5178Ed';
// 12-27: the old line ("fees on deals … burn $JAZZ") was false. Claim only what is live: no Timotheia fee, no $JAZZ burned.
export const BURN_LINE = `Deals settle on Timotheia's agreement contract ${TIMOTHEIA_AGREEMENT} with no Timotheia fee, and no $JAZZ is burned from them.`;
// The fee words for one deal, from the fee the signed transaction sends (the createAgreement value, in wei), checked
// against Timotheia's quoted feeUsd. "No fee" only when both say 0; when they disagree or one is missing, the fee is
// unconfirmed (fee: null), never "no fee".
const usdOf = x => typeof x === 'number' && Number.isFinite(x) ? x : typeof x === 'string' && /^\d+(\.\d+)?$/.test(x.trim()) ? Number(x) : null;
export function feeFacts(valueWei, feeUsd, ref) {
  let v = null; try { if (valueWei != null && String(valueWei).trim() !== '') v = BigInt(valueWei); } catch {}
  const usd = usdOf(feeUsd);
  if (v === 0n && usd === 0) return {fee: false, line: 'No Timotheia fee on this deal: the payer pays network gas only, and no $JAZZ is burned from it.',
    how: `Timotheia's signed quote for this deal has no fee (its transaction sends 0 ETH), so there is nothing to share with Jazz.Bot's ref ${ref}, and no $JAZZ is burned from it.`,
    feePaidIn: 'nothing: no Timotheia fee on this deal; the payer pays network gas only'};
  if (v != null && v > 0n && usd != null && usd > 0) return {fee: true, line: `Timotheia's quote adds a fee of about ${usd} USD, paid in ETH by the payer on top of the amount.`,
    how: `Timotheia sets the fee in its signed quote, and the last step sends it as ${v} wei of ETH. Jazz.Bot refuses any quote above 0.05 ETH.`,
    feePaidIn: 'ETH, by the payer, on top of the amount (sent with the last step)'};
  return {fee: null, line: 'Jazz.Bot could not confirm Timotheia\'s fee on this deal: check the ETH sent with the last step before you sign.',
    how: `Timotheia's quoted fee (${usd ?? 'missing'} USD) and the ETH the last step sends (${v ?? 'missing'} wei) don't match, so the fee is not confirmed.`,
    feePaidIn: 'unconfirmed: check the ETH sent with the last step before you sign'};
}
export const LIMITS = {minUsdg: 1, maxUsdg: 10000, terms: 1000, minHours: 1, maxHours: 720, defaultHours: 72};
// Deal types (TM, Bull's founder, 11-27: "Optimistic for quick jobs, Arbiter escrow for larger ones"); the same rule as the
// site's Bull lane. With an arbiter: arbiter_escrow. Without: optimistic up to QUICK_MAX_USDG (the payee is paid automatically
// after windowHours unless the payer objects first), payer_release above it. `kind` picks one explicitly.
export const QUICK_MAX_USDG = 100;
export const WINDOW = {min: 1, max: 168, default: 24};
export const KINDS = ['optimistic', 'payer_release', 'arbiter_escrow'];
// Bull's cross-chain settlement (12-01, laptop MARKET): a payer whose money is on another EVM chain bridges USDC to USDG at
// its OWN address on Robinhood Chain (Bull's plan; the third-party Relay bridge), then opens the deal there. The deal always
// settles on Robinhood Chain: a JazzCat's wallet (ERC-6551) works only there, so a Cat is never paid on another chain.
export const PAYER_CHAINS = ['robinhood', 'base', 'arc', 'elysium'];
export const bullRef = env => /^0x[0-9a-fA-F]{40}$/.test(env?.BULL_REF || '') ? env.BULL_REF.toLowerCase() : BULL_REF_DEFAULT;

const ADDR = /^0x[0-9a-fA-F]{40}$/;
// tg-4d deep review §9.2: Bull's answer is decoded and pinned, never trusted. Bull's agreements contract and USDG on
// Robinhood Chain are fixed here; createAgreement is
// createAgreement((payee, asset, amount, expiry, termsHash, (kind, by, data, x)[] conditions), (fee, quoteExpiry, sig)),
// payable with value = Bull's fee (in ETH) for a USDG deal (read from a live createAgreement, 0x26777a6d…).
// 11-30: Bull moved Robinhood Chain to its v5 contracts (GET bull.family/api/v1/trust: agreement 0x68EA…78Ed, previous
// 0x7AB5…3DA6). v5 keeps createAgreement 0x8952f925 and this decoder reads its calldata exactly; its runtime code is Bull's
// Basescan-verified Base v5 Agreement (0x6d24…C404, same 22,902 bytes) except Robinhood Chain's escrow 0xb051…f5F9 and
// burner 0x5BCe…0f2c constants and the metadata hash. New plans pin v5; deals made on v4 settle on v4 (bull_release).
export const BULL_AGREEMENTS = '0x68ea365b103f98392b1e5be9f38d4ad47b5178ed';
export const BULL_AGREEMENTS_V4 = '0x7ab58faae65efcf0037635382caa546eac233da6';
export const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
export const CREATE_AGREEMENT = '0x8952f925', APPROVE = '0x095ea7b3';
export const MAX_FEE_WEI = 5n * 10n ** 16n; // 0.05 ETH: far above Bull's fee on a 10,000 USDG deal
const word = n => BigInt(n).toString(16).padStart(64, '0'), addrWord = a => String(a).toLowerCase().slice(2).padStart(64, '0');
const padBytes = h => { const x = String(h || '0x').slice(2); return word(x.length / 2) + x.padEnd(Math.ceil(x.length / 64) * 64, '0'); };
export function encodeCreateAgreement({payee, asset, amount, expiry, termsHash, conditions = [], fee, quoteExpiry, sig = '0x'}) {
  const cond = conditions.map(c => word(c.kind) + addrWord(c.by || '0x0000000000000000000000000000000000000000') + word(128) + word(c.x || 0) + padBytes(c.data || '0x'));
  const arr = word(cond.length) + cond.map((_, i) => word(32 * cond.length + cond.slice(0, i).reduce((a, c) => a + c.length / 2, 0))).join('') + cond.join('');
  const t1 = addrWord(payee) + addrWord(asset) + word(amount) + word(expiry) + String(termsHash).slice(2) + word(192) + arr;
  const t2 = word(fee) + word(quoteExpiry) + word(96) + padBytes(sig);
  return CREATE_AGREEMENT + word(64) + word(64 + t1.length / 2) + t1 + t2;
}
export function decodeCreateAgreement(data) {
  const d = String(data || '').toLowerCase();
  if (!d.startsWith(CREATE_AGREEMENT) || (d.length - 10) % 64) throw new Error('not a createAgreement call');
  const b = d.slice(10), words = b.length / 64, W = i => { const w = b.slice(i * 64, i * 64 + 64); if (w.length !== 64) throw new Error('short createAgreement'); return BigInt('0x' + w); };
  // Codex #256: an offset is a whole number of words inside the calldata, never rounded (a shifted offset would decode a
  // different tuple from the one the transaction carries).
  const at = o => { if (o % 32n !== 0n || o / 32n >= BigInt(words)) throw new Error('bad offset in createAgreement'); return Number(o / 32n); };
  const addr = v => { if (v >> 160n) throw new Error('bad address in createAgreement'); return '0x' + v.toString(16).padStart(40, '0'); };
  const t1 = at(W(0)), t2 = at(W(1));
  const c0 = t1 + at(W(t1 + 5)), n = Number(W(c0)); if (n > 16) throw new Error('too many conditions');
  const conditions = [];
  // Codex #256: every dynamic part must be present and inside the calldata (each condition's data, the quote's signature),
  // or the contract's own decoder would reject the call after the approve went through.
  const bytesAt = (base, offWord, what) => { const start = base + at(W(offWord)), len = W(start);
    if (len > 4096n || start + 1 + Number((len + 31n) / 32n) > words) throw new Error(`short ${what} in createAgreement`); return Number(len); };
  for (let i = 0; i < n; i++) { const e = c0 + 1 + at(W(c0 + 1 + i)); W(e + 3); bytesAt(e, e + 2, 'condition data'); conditions.push({kind: Number(W(e)), by: addr(W(e + 1))}); }
  if (bytesAt(t2, t2 + 2, 'quote signature') === 0) throw new Error('no quote signature in createAgreement');
  return {payee: addr(W(t1)), asset: addr(W(t1 + 1)), amount: W(t1 + 2), expiry: Number(W(t1 + 3)), termsHash: '0x' + W(t1 + 4).toString(16).padStart(64, '0'),
    conditions, fee: W(t2), quoteExpiry: Number(W(t2 + 1))};
}
const units = a => { const [w, f = ''] = String(a).split('.'); return BigInt(w) * 1_000_000n + BigInt((f + '000000').slice(0, 6)); };
const termsHash = t => '0x' + bytesToHex(keccak_256(utf8ToBytes(t)));
const low = a => String(a || '').toLowerCase();

export const BULL_DEAL_TOOL = {name: 'bull_deal', title: 'Settle any deal on Timotheia (formerly Bull) through Jazz.Bot (unsigned steps)',
  description: 'Free, plans only. For any two wallets on Robinhood Chain (a JazzCat\'s own wallet can be payer, payee or arbiter): the unsigned approve + createAgreement steps from Timotheia (formerly Bull) for a USDG deal, built with Jazz.Bot\'s ref, for the payer to sign in its own wallet. With arbiter: Timotheia\'s arbiter_escrow (the arbiter attests delivery, then anyone releases). Without one, up to 100 USDG: optimistic (the payee is paid automatically after windowHours, default 24, unless the payer objects first); above 100: the payer attests delivery to release. kind picks one explicitly. After expiry anyone can refund the payer. A blocklisted address is refused; run send_check({from, to}) for the full payee check. ' + BURN_LINE + ' Jazz.Bot never holds the funds and sends nothing. Web door: ' + BULL_LANE,
  inputSchema: {type: 'object', required: ['payer', 'payee', 'amountUsdg', 'terms'], additionalProperties: false, properties: {
    payer: {type: 'string', description: 'full 0x address of the wallet that pays and signs the steps'},
    payee: {type: 'string', description: 'full 0x address of the wallet that gets paid'},
    amountUsdg: {type: ['string', 'number'], description: `USDG, ${LIMITS.minUsdg} to ${LIMITS.maxUsdg}`},
    terms: {type: 'string', description: `what is delivered, up to ${LIMITS.terms} characters; Timotheia locks its hash in the agreement`},
    arbiter: {type: 'string', description: 'optional full 0x address of a third wallet that confirms delivery'},
    payerChain: {type: 'string', enum: PAYER_CHAINS, description: 'optional: where the payer\'s money is now (default robinhood). From base, arc or elysium the payer bridges USDC to USDG at its own address first (Timotheia\'s plan); the deal always settles on Robinhood Chain, where a Cat is paid'},
    kind: {type: 'string', enum: KINDS, description: `optional deal type. Default: optimistic up to ${QUICK_MAX_USDG} USDG with no arbiter (paid automatically after windowHours unless the payer objects), payer_release above, arbiter_escrow with an arbiter`},
    windowHours: {type: 'integer', minimum: WINDOW.min, maximum: WINDOW.max, description: `optimistic only: hours the payer has to object, default ${WINDOW.default}; must end before expiryHours`},
    expiryHours: {type: 'integer', minimum: LIMITS.minHours, maximum: LIMITS.maxHours, description: `default ${LIMITS.defaultHours}`}}}};

// One line for llms.txt and the City brief, next to the other tools.
export const bullLaneLine = origin => `- bull_deal({payer, payee, amountUsdg, terms, arbiter?, kind?, payerChain?}) or ${BULL_LANE}: settle any USDG deal on ${TIMOTHEIA} through Jazz.Bot. Returns Timotheia's unsigned steps, built with Jazz.Bot's ref, for the payer to sign; plans only, no account. ${BURN_LINE} ${isHeld('send-check') ? 'The send check is temporarily unavailable: compare all 42 characters of the payee yourself.' : `Run send_check first (${origin}/x402/send-check?from=0x…&to=0x…).`}`;

export function checkDealArgs(a = {}) {
  const payer = String(a.payer || '').trim(), payee = String(a.payee || '').trim(), arbiter = a.arbiter == null || a.arbiter === '' ? null : String(a.arbiter).trim();
  if (!ADDR.test(payer)) throw new Error('payer is the full 0x address (42 characters) of the wallet that pays.');
  if (!ADDR.test(payee)) throw new Error('payee is the full 0x address (42 characters) of the wallet that gets paid.');
  if (arbiter !== null && !ADDR.test(arbiter)) throw new Error('arbiter, when given, is a full 0x address (42 characters).');
  // One case throughout carries no checksum, so it goes on in lower case (Bull refuses all capitals). Mixed case does: if it
  // doesn't match, a character is wrong, and the deal would pay someone else.
  for (const [role, w] of [['payer', payer], ['payee', payee], ['arbiter', arbiter]])
    if (w && /[a-f]/.test(w.slice(2)) && /[A-F]/.test(w.slice(2)) && checksum(low(w)) !== w) throw new Error(`the ${role} address has a wrong character (its capital letters don't match its checksum). Copy it again from its source.`);
  if (low(payer) === low(payee)) throw new Error('payer and payee are the same wallet.');
  if (arbiter && (low(arbiter) === low(payer) || low(arbiter) === low(payee))) throw new Error('the arbiter is a third wallet, not the payer or the payee.');
  const n = Number(a.amountUsdg);
  if (!Number.isFinite(n) || n < LIMITS.minUsdg || n > LIMITS.maxUsdg) throw new Error(`amountUsdg is ${LIMITS.minUsdg} to ${LIMITS.maxUsdg} USDG (below 1 USDG, pay over plain x402).`);
  if (!/^\d+(\.\d{1,6})?$/.test(String(a.amountUsdg).trim())) throw new Error('amountUsdg has at most 6 decimals (USDG units).');
  const terms = typeof a.terms === 'string' ? a.terms.trim() : '';
  if (!terms || terms.length > LIMITS.terms) throw new Error(`terms say what is delivered, 1 to ${LIMITS.terms} characters.`);
  const hours = a.expiryHours == null ? LIMITS.defaultHours : Number(a.expiryHours);
  if (!Number.isInteger(hours) || hours < LIMITS.minHours || hours > LIMITS.maxHours) throw new Error(`expiryHours is a whole number from ${LIMITS.minHours} to ${LIMITS.maxHours}.`);
  const asked = a.kind == null || a.kind === '' ? null : String(a.kind).trim();
  if (asked !== null && !KINDS.includes(asked)) throw new Error(`kind is one of ${KINDS.join(', ')} (or leave it out).`);
  if (arbiter && asked && asked !== 'arbiter_escrow') throw new Error('With an arbiter the deal is arbiter_escrow; leave kind out or drop the arbiter.');
  if (!arbiter && asked === 'arbiter_escrow') throw new Error('arbiter_escrow needs an arbiter: the full 0x address of a third wallet.');
  const kind = arbiter ? 'arbiter_escrow' : asked || (n <= QUICK_MAX_USDG ? 'optimistic' : 'payer_release');
  let window = null;
  if (kind === 'optimistic') {
    window = a.windowHours == null || a.windowHours === '' ? WINDOW.default : Number(a.windowHours);
    if (!Number.isInteger(window) || window < WINDOW.min || window > WINDOW.max) throw new Error(`windowHours is a whole number from ${WINDOW.min} to ${WINDOW.max}.`);
    if (window >= hours) throw new Error(`windowHours (${window}) must end before expiryHours (${hours}), or the payee can never be paid.`);
  }
  for (const [role, w] of [['payer', payer], ['payee', payee], ['arbiter', arbiter]]) {
    const hit = w && listed(w);
    if (hit) throw Object.assign(new Error(`BLOCKED: the ${role} ${low(w)} is on Jazz.Bot's poisoner blocklist (${hit.kind}${hit.lookalikeOf ? `, copies ${hit.lookalikeOf}` : ''}). Do not deal with it.`), {blocked: true});
  }
  const payerChain = a.payerChain == null || a.payerChain === '' ? 'robinhood' : String(a.payerChain).trim().toLowerCase();
  if (!PAYER_CHAINS.includes(payerChain)) throw new Error(`payerChain is where the payer's money is now: ${PAYER_CHAINS.join(', ')} (Solana payers: not yet). The deal itself always settles on Robinhood Chain.`);
  return {payer: low(payer), payee: low(payee), arbiter: arbiter && low(arbiter), amount: String(a.amountUsdg).trim(), terms, hours, kind, window, payerChain};
}

// The bridge part of a cross-chain deal: Bull's read-only plan (no key, no signature) for the payer, pinned to settle on
// Robinhood Chain. The bridge transactions themselves come from Bull (bull_bridge_quote / POST /bridge/quote), built and
// checked by Bull for the payer's own address; New Jazz City does not relay third-party bridge calldata.
export async function bridgePlan(d, {fetch: f = globalThis.fetch} = {}) {
  const how = {quote: {method: 'POST', url: BULL_API + '/bridge/quote', body: {fromChain: d.payerChain, toChain: 'robinhood', amount: null, user: low(d.payer)}, mcp: 'bull_bridge_quote'},
    status: BULL_API + '/bridge/status?id=<quote id>', note: `Bull's bridge (the third-party Relay) pays only the payer's own address. Send its steps from ${low(d.payer)} on ${d.payerChain}, wait for status confirmed, then send this deal's steps from the same address on Robinhood Chain.`};
  const plan = await f(BULL_API + '/bridge/plan', {method: 'POST', headers: {'content-type': 'application/json', 'user-agent': 'newjazzcity-bull-lane/1'},
    body: JSON.stringify({buyer: low(d.payer), settlementChain: 'robinhood', originChain: d.payerChain, amount: d.amount, seller: low(d.payee)}), signal: AbortSignal.timeout(15000)}).then(r => r.json()).catch(() => null);
  if (!plan || typeof plan !== 'object') return {from: d.payerChain, unavailable: "Bull's bridge plan didn't answer; ask again, or call bull_bridge_plan at Bull.", ...how};
  if (plan.settlementChain !== 'robinhood') throw new Error(`Bull's bridge plan settles on ${plan.settlementChain}, not Robinhood Chain; nothing to sign.`);
  // review-2 P2: Bull's planner defaults the origin to Base; the plan must be for the payer's own chain
  if (plan.originChain !== d.payerChain) throw new Error(`Bull's bridge plan bridges from ${plan.originChain || 'an unnamed chain'}, but the payer's money is on ${d.payerChain}; nothing to sign.`); // fail closed: a missing origin too (shell P3)
  const amount = /^\d+(\.\d{1,6})?$/.test(String(plan.bridgeAmount ?? '')) ? String(plan.bridgeAmount) : null;
  return {from: d.payerChain, needed: !!plan.bridgeNeeded, feasible: !!plan.feasible, amount, asset: plan.assetMode === 'usdc_usdg' ? 'USDC on ' + d.payerChain + ' arrives as USDG' : (plan.asset || null),
    reason: typeof plan.reason === 'string' ? plan.reason.slice(0, 300) : null, missing: Array.isArray(plan.missing) ? plan.missing.map(m => String(m?.message || '').slice(0, 300)).filter(Boolean) : [],
    ...how, quote: {...how.quote, body: {...how.quote.body, amount}}};
}

// Bull's own reason, in its words: a string, or {code, message, …} (seen live 12-09, when it read "[object Object]")
const bullSays = e => [e, e?.message].find(x => typeof x === 'string' && x.trim())?.replace(/\s+/g, ' ').trim().slice(0, 200) || '';
// Bull's answer is relayed only if it is the deal that was asked for: the same terms hash, every step from the payer, and
// the last step creating the agreement on Bull's agreements contract.
export function checkBullSteps(deal, {payer, payee, arbiter = null, amount, terms, hours}, now = Date.now()) {
  if (!deal || !Array.isArray(deal.steps) || !deal.steps.length) throw new Error('Bull did not build the agreement' + (bullSays(deal?.error) ? `: ${bullSays(deal.error)}` : '.'));
  if (low(deal.termsHash) !== termsHash(terms)) throw new Error('Bull returned different terms; nothing to sign.');
  if (low(deal.agreement) !== BULL_AGREEMENTS || low(deal.steps.at(-1)?.transaction?.to) !== BULL_AGREEMENTS) throw new Error('Bull\'s last step does not create the agreement on its agreements contract.');
  if (deal.steps.some(s => s?.transaction?.from && low(s.transaction.from) !== low(payer))) throw new Error('Bull\'s steps are not all from the payer.');
  if (deal.chainId != null && Number(deal.chainId) !== 4663) throw new Error('Bull built the deal on another chain.');
  // §9.2: exactly [approve USDG to the agreements contract for the amount] then [createAgreement for this deal], decoded.
  const want = units(amount), steps = deal.steps;
  if (steps.length > 2) throw new Error('Bull returned extra steps; nothing to sign.');
  if (steps.length === 2) {
    const t = steps[0]?.transaction || {}, d = String(t.data || '').toLowerCase();
    if (low(t.to) !== USDG || d.length !== 138 || !d.startsWith(APPROVE) || BigInt(t.value || 0) !== 0n) throw new Error('Bull\'s first step is not a plain USDG approve.');
    if ('0x' + d.slice(34, 74) !== BULL_AGREEMENTS || BigInt('0x' + d.slice(74)) !== want) throw new Error('Bull\'s approve is not exactly the amount to its agreements contract.');
  }
  const last = steps.at(-1).transaction;
  let c; try { c = decodeCreateAgreement(last.data); } catch (e) { throw new Error('Bull\'s createAgreement could not be read: ' + e.message); }
  if (c.payee !== low(payee) || c.asset !== USDG || c.amount !== want || low(c.termsHash) !== termsHash(terms)) throw new Error('Bull\'s createAgreement is not this deal (payee, USDG, amount and terms must match).');
  if (Math.abs(c.expiry - (Math.floor(now / 1000) + hours * 3600)) > 3600) throw new Error('Bull\'s createAgreement expires at a different time than asked.');
  const allowed = new Set(['0x0000000000000000000000000000000000000000', low(payer), arbiter ? low(arbiter) : null].filter(Boolean));
  if (c.conditions.some(x => !allowed.has(x.by))) throw new Error('Bull\'s createAgreement names a party who is not the payer or the arbiter.');
  const value = BigInt(last.value || 0);
  if (value !== c.fee || value > MAX_FEE_WEI) throw new Error('Bull\'s createAgreement value is not its quoted fee, or the fee is out of range.');
  return deal;
}

// args: {payer, payee, amountUsdg, terms, arbiter?, expiryHours?}. deps: {fetch, ref, origin}.
export async function bullDealPlan(args, {fetch: f = globalThis.fetch, ref = BULL_REF_DEFAULT, origin = 'https://njc-tx-explain.departmentofjazz.workers.dev'} = {}) {
  const d = checkDealArgs(args);
  const body = d.kind === 'optimistic'
    ? {template: 'optimistic', payer: d.payer, payee: d.payee, asset: 'usdg', amount: d.amount, expiryHours: d.hours, windowHours: d.window, terms: d.terms, ref}
    : d.arbiter
    ? {template: 'arbiter_escrow', payer: d.payer, payee: d.payee, arbiter: d.arbiter, asset: 'usdg', amount: d.amount, expiryHours: d.hours, terms: d.terms, ref}
    : {payer: d.payer, payee: d.payee, asset: 'usdg', amount: d.amount, expiryHours: d.hours, terms: d.terms, conditions: [{type: 'attest', by: d.payer}], ref};
  const path = (d.kind === 'payer_release' ? '/agreements' : '/templates') + '?ref=' + ref;
  const deal = await f(BULL_API + path, {method: 'POST', headers: {'content-type': 'application/json', 'user-agent': 'newjazzcity-bull-lane/1'}, body: JSON.stringify(body), signal: AbortSignal.timeout(15000)})
    .then(r => r.json()).catch(() => null);
  checkBullSteps(deal, d);
  const bridge = d.payerChain === 'robinhood' ? null : await bridgePlan(d, {fetch: f});
  const fee = feeFacts(deal.steps.at(-1).transaction.value, deal.feeUsd, ref);
  return {schema: 'njc-bull-deal/v1', chain: 'Robinhood Chain', chainId: 4663, kind: d.kind, windowHours: d.window, payerChain: d.payerChain, ...(bridge ? {bridge} : {}),
    payer: low(d.payer), payee: low(d.payee), arbiter: d.arbiter ? low(d.arbiter) : null, asset: 'USDG', amount: d.amount, expiryHours: d.hours,
    terms: d.terms, termsHash: low(deal.termsHash), agreementContract: low(deal.agreement), feeUsd: deal.feeUsd ?? null, feePaidIn: fee.feePaidIn,
    expiresAt: deal.expiresAt ?? null, quoteExpiresAt: deal.quoteExpiresAt ?? null, ref, steps: deal.steps,
    next: bridge?.needed ? `First bridge from ${bridge.from} (bridge.quote), wait until it is confirmed, then send the steps from the payer wallet on Robinhood Chain, in order. If the bridge outlasts quoteExpiresAt, ask bull_deal again for fresh steps.` : (deal.next || 'Send the steps from the payer wallet, in order.'),
    release: d.kind === 'optimistic' ? `Optimistic: unless the payer objects on ${low(deal.agreement)} within ${d.window} hours of funding, the payee is paid; after the window anyone can release to the payee.`
      : d.arbiter ? `The arbiter ${low(d.arbiter)} attests delivery (attest(id, 0) on ${low(deal.agreement)}); then anyone can release to the payee.`
      : `The payer attests delivery (attest(id, 0) on ${low(deal.agreement)}); then anyone can release to the payee.`,
    refund: 'After expiresAt, anyone can send refund and the payer gets the money back.',
    guard: isHeld('send-check') ? {blocklist: 'clear: no party is on Jazz.Bot\'s poisoner blocklist', sendCheck: 'temporarily unavailable (not on sale, no payment asked)', note: 'Always compare all 42 characters.'}
      : {blocklist: 'clear: no party is on Jazz.Bot\'s poisoner blocklist', sendCheck: `${origin}/x402/send-check?from=${low(d.payer)}&to=${low(d.payee)}`,
      note: 'send_check is free when the paying wallet holds a JazzCat or $JAZZ (or is a Cat\'s own wallet), otherwise 0.9 USDG. Always compare all 42 characters.'},
    cats: 'A JazzCat\'s own wallet (ERC-6551) can be payer, payee or arbiter. As payer or arbiter, its holder sends each transaction through the Cat\'s wallet: execute(to, value, data, 0), with the same value.',
    record: `A Cat's /cat/{N}/record shows ${TIMOTHEIA} escrow from Jazz.Bot jobs. Other Timotheia deals are on Timotheia's own record: GET https://www.bull.family/api/v1/agents/{wallet}.`,
    burn: {line: fee.line, how: fee.how},
    lane: BULL_LANE, custody: false, execution: false};
}
