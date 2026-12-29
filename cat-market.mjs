// Each JazzCat is its own AI and compute market (JWP 12-06; tg/briefs/monday-router.md). Anyone (an agent, an app or a
// person) buys from a Cat's address: images, video clips and voice now, and GPU hours through a seated Cat (the Compute
// Desk's compute_job with viaCat). Model text is the verified lane (below; phala-lane.mjs), dark until the City's key is set.
// The buyer pays the maker (Texel) from its own wallet, by an EIP-3009 authorization the City relays as cat_texel does,
// and pays the holder's fee over x402 to the Cat's payee (CatPayees: 90% to the Cat's own wallet, 10% to JazzFeeFlow,
// whose auction burns $JAZZ). No City money is spent. A buyer's $JAZZ standing cuts the fee, never the cost.
// Outside buyers get the output only: nothing about the holder's setup or preferences, and never the holder's own Orbio
// grant (Orbio's terms (§6) prohibit standalone resale). The default is off: a Cat sells only after its holder signs a fee.
import {payeeOf} from './cat-intel.mjs';
import {TIERS, tierOf as tierOfBalance} from './tiers.mjs';
import {terms as texelTerms, authSigner, DOMAIN as USDG_DOMAIN, TYPES as AUTH_TYPES, OUTPUTS as TEXEL_OUTPUTS, MODELS as TEXEL_MODELS,
  CREDITS as TEXEL_CREDITS, DEFAULT_MODEL as TEXEL_DEFAULT, CAP_MAX as MEDIA_CAP_MAX, PLAN_S, RELAY_MARGIN_S, payTxByNonce, exactAuthorizationPayment,
  TEXEL_DOWN, TEXEL_DOWN_CODE, texelNone} from './texel.mjs';
import {lint as texelLint} from './vendor/jazzcat/proof.js';
import {checksum} from './vendor/jazzcat/keccak.js';
import {vault, redact} from './cat-privacy.mjs';
import {scanFiles} from './secret-scan.mjs';
import {VERIFIED, phalaModels, verifiedLive, costMicroOf, askPhala, perMillion} from './phala-lane.mjs';

export const SCHEMA = 'njc-cat-market/v1';
export const KINDS = Object.freeze(['image', 'video', 'voice', 'gpu']);
export const MEDIA = Object.freeze({image: 'image', video: 'video', voice: 'voice'}); // market kind -> Texel kind
const MEDIA_DEFAULT = Object.freeze({image: TEXEL_DEFAULT.image, video: TEXEL_DEFAULT.clip, voice: TEXEL_DEFAULT.voice});
// The share of the holder's fee a buyer still pays, by $JAZZ tier (tiers.mjs: none, Member, Partner, Elite, Prime).
export const TIER_KEEP_BPS = Object.freeze([10_000, 7_500, 5_000, 2_500, 0]);
export const FEE_BPS_MIN = 100, FEE_BPS_MAX = 10_000;            // a holder's fee: 1% to 100% over the live cost
export const FEE_MIN_MICRO = 1_000n;                             // and at least 0.001 USDG an order, before the tier cut
export const SIGN_WINDOW_S = 900, PAYER_QUOTES = 10, CITY_QUOTES = 300; // unpaid media quotes in 10 minutes
export const STALE_CLAIM_S = 180; // a payment claim older than this, still open, is a request that stopped mid-way
// The maker serves an output's file for 24 hours. A fee still due after 20 hours lapses (Codex 009fcaa): it is never
// collected for a file the buyer could no longer fetch.
export const FEE_DUE_WINDOW_S = 20 * 3600;
// What the 90/10 applies to on each lane (laptop 12-06: the quote and /routers say it exactly).
export const SPLIT = Object.freeze({
  direct: {lane: 'direct', appliesTo: 'the fee only', catWallet: '90% of the fee', jazzBurnAuction: '10% of the fee', source: 'the cost goes from your wallet to the source'},
  gpu: {lane: 'gpu', appliesTo: 'the Cat\'s markup', catWallet: 'the markup, straight to the Cat\'s wallet', jazzBurnAuction: '0.5% of the venue price to the $JAZZ buyback', source: 'you pay the venue directly'},
  verified: {lane: 'verified', appliesTo: 'the fee only', catWallet: '90% of the fee', jazzBurnAuction: '10% of the fee',
    source: 'you pay Jazz.Bot the whole price; it pays the attested model host the cost and pays the fee out to the Cat\'s payee'}});
export const DEFAULT_CONFIG = Object.freeze({houseCats: [], houseFeeBps: 0});
// The output id contract is the existing Texel integration's (texel.mjs, vendor/jazzcat/proof.js): 1 to 128 safe characters.
const ADDR = /^0x[0-9a-fA-F]{40}$/, SIG = /^0x[0-9a-fA-F]{130}$/, ORDER = /^mo_[0-9a-f]{24}$/, OUTPUT_ID = /^[A-Za-z0-9_-]{1,128}$/;
const lower = a => String(a || '').toLowerCase();
const sec = ms => Math.floor(ms / 1000);
const ceilDiv = (a, b) => (a + b - 1n) / b;
export const usdg = micro => { const n = BigInt(micro); return `${n / 1_000_000n}.${String(n % 1_000_000n).padStart(6, '0')}`; };
const fail = (message, status = 400, extra = {}) => Object.assign(new Error(message), {status}, extra);
const newId = () => 'mo_' + [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('');
const dayOf = s => new Date(s * 1000).toISOString().slice(0, 10);
// Who asked, as a short hash of the client address (never the address itself), as texel.mjs counts its quotes.
export async function callerKey(caller) {
  const raw = String(caller || 'unknown');
  return 'c:' + [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('njc-market-caller:' + raw)))].slice(0, 8).map(b => b.toString(16).padStart(2, '0')).join('');
}

// ---- config (wrangler vars; strings) ---------------------------------------------------------------------------------------
export function marketConfig(env = {}) {
  const houseCats = String(env.ROUTER_HOUSE_CATS || '').split(',').map(s => Number(s.trim())).filter(n => Number.isInteger(n) && n >= 1 && n <= 5678);
  const fee = Number(env.ROUTER_HOUSE_FEE_BPS);
  return {houseCats, houseFeeBps: Number.isInteger(fee) && fee >= FEE_BPS_MIN && fee <= FEE_BPS_MAX ? fee : 0};
}

// ---- storage ----------------------------------------------------------------------------------------------------------------
export const FEES_SQL = 'CREATE TABLE IF NOT EXISTS njc_cat_market_fees(cat INTEGER PRIMARY KEY, holder TEXT NOT NULL, fingerprint TEXT NOT NULL, fee_bps INTEGER NOT NULL, signature TEXT NOT NULL, at INTEGER NOT NULL)';
export const ORDERS_SQL = 'CREATE TABLE IF NOT EXISTS njc_cat_market_orders(id TEXT PRIMARY KEY, cat INTEGER NOT NULL, market TEXT NOT NULL, kind TEXT NOT NULL, lane TEXT NOT NULL, ' +
  'payer TEXT, model TEXT, source TEXT, cost_micro INTEGER NOT NULL, fee_micro INTEGER NOT NULL, price_micro INTEGER NOT NULL, tier INTEGER NOT NULL, ' +
  'status TEXT NOT NULL, pay_tx TEXT, supply_tx TEXT, output TEXT, made_at INTEGER, settle_at INTEGER, quote TEXT, why TEXT, ctl TEXT, nonce TEXT, claim TEXT, claim_at INTEGER, caller TEXT, relay_block INTEGER, day TEXT NOT NULL, at INTEGER NOT NULL, done_at INTEGER)';
const ORDERS_INDEX = ['CREATE INDEX IF NOT EXISTS njc_cat_market_orders_day ON njc_cat_market_orders(day, lane, status)',
  'CREATE INDEX IF NOT EXISTS njc_cat_market_orders_cat ON njc_cat_market_orders(cat, status)',
  // A text order's payment (payer + EIP-3009 nonce) belongs to one order once it is ready to settle (Codex b34b769).
  "CREATE UNIQUE INDEX IF NOT EXISTS njc_cat_market_orders_paid_once ON njc_cat_market_orders(payer, nonce) WHERE lane='verified' AND status IN ('settling','check','filled')"];
// The verified lane's payouts: the City owes each settled order's fee to the Cat's payee (CatPayees: 90% to the Cat's
// wallet, 10% to the $JAZZ burn auction once flushed). A row is 'owed' until the payout transfer (a keeper JWP runs and
// signs) records out_tx; nothing in the Worker moves funds.
export const PAYOUTS_SQL = 'CREATE TABLE IF NOT EXISTS njc_cat_market_payouts(order_id TEXT PRIMARY KEY, cat INTEGER NOT NULL, payee TEXT NOT NULL, ' +
  'fee_micro INTEGER NOT NULL, status TEXT NOT NULL, pay_tx TEXT, out_tx TEXT, at INTEGER NOT NULL, paid_at INTEGER)';
export async function marketTables(db) { for (const q of [FEES_SQL, ORDERS_SQL, ...ORDERS_INDEX, PAYOUTS_SQL]) await db.prepare(q).run(); }

// ---- the holder's fee (signed; it ends when the Cat changes hands) ------------------------------------------------------------
export const feeMessage = ({cat, feeBps, holder, fingerprint, at}) => ['New Jazz City: open my JazzCat\'s market', `Cat: #${cat}`,
  `Fee: ${(feeBps / 100).toFixed(2)}% over the live cost of each order (at least 0.001 USDG; $JAZZ holders pay less of it)`,
  `Paid to: ${payeeOf(cat)} (90% to the Cat's own wallet, 10% to JazzFeeFlow)`, `Control: ${lower(fingerprint)}`, `Holder: ${lower(holder)}`, `At: ${at}`].join('\n');
export const closeMessage = ({cat, holder, fingerprint, at}) => ['New Jazz City: close my JazzCat\'s market', `Cat: #${cat}`, `Control: ${lower(fingerprint)}`, `Holder: ${lower(holder)}`, `At: ${at}`].join('\n');
export function feeBpsOf(pct) {
  const n = Number(pct), bps = Math.round(n * 100);
  if (!Number.isFinite(n) || bps < FEE_BPS_MIN || bps > FEE_BPS_MAX) throw fail(`fee is a percent over the live cost, ${FEE_BPS_MIN / 100} to ${FEE_BPS_MAX / 100}.`);
  return bps;
}
const catOf = cat => { const n = Number(cat); if (!Number.isInteger(n) || n < 1 || n > 5678) throw fail('cat is a JazzCat number, 1 to 5678.'); return n; };
async function controlNow(cat, deps) {
  const c = await deps.control(cat).catch(() => null);
  if (!c?.fingerprint || !ADDR.test(String(c.root || ''))) throw fail(`Control of JazzCat #${cat} could not be read just now. Nothing changed; try again.`, 503);
  return {holder: lower(c.root), fingerprint: lower(c.fingerprint)};
}
export async function feeText(cat, {fee, close} = {}, deps) {
  cat = catOf(cat);
  const ctl = await controlNow(cat, deps), at = sec(deps.clock()), cfg = deps.config || DEFAULT_CONFIG;
  if (cfg.houseCats.includes(cat) && deps.isHouse(ctl.holder)) throw fail(`JazzCat #${cat}'s market is set by the City's configuration, not by a signed fee.`, 409);
  if (close) return {schema: SCHEMA, cat, sign: closeMessage({cat, ...ctl, at}), at, signWith: ctl.holder,
    how: `The holder personal_signs this exact text and POSTs {close: true, at, signature} to /cat/${cat}/market within 15 minutes.`};
  const feeBps = feeBpsOf(fee);
  return {schema: SCHEMA, cat, feePct: feeBps / 100, sign: feeMessage({cat, feeBps, ...ctl, at}), at, signWith: ctl.holder,
    how: `The holder personal_signs this exact text and POSTs {fee: ${feeBps / 100}, at, signature} to /cat/${cat}/market within 15 minutes.`};
}
export async function setFee(cat, {fee, close, at, signature} = {}, deps) {
  cat = catOf(cat);
  const cfg = deps.config || DEFAULT_CONFIG, ctl = await controlNow(cat, deps), now = sec(deps.clock()), t = Number(at);
  // A house Cat in config sells at the City's configured fee; a signed change would not take effect, so it is refused.
  if (cfg.houseCats.includes(cat) && deps.isHouse(ctl.holder)) throw fail(`JazzCat #${cat}'s market is set by the City's configuration, not by a signed fee.`, 409);
  if (!Number.isSafeInteger(t) || t > now + 60 || now - t > SIGN_WINDOW_S) throw fail('at is the unix time in the text you signed, within the last 15 minutes.', 401);
  await marketTables(deps.db);
  const feeBps = close ? 0 : feeBpsOf(fee);
  const text = close ? closeMessage({cat, ...ctl, at: t}) : feeMessage({cat, feeBps, ...ctl, at: t});
  if (!(await deps.signedBy(ctl.holder, text, signature))) throw fail(close ? `Sign the close text with the Cat's current holder, ${ctl.holder}.`
    : `Sign the fee text from GET /cat/${cat}/market?fee=${feeBps / 100} with the Cat's current holder, ${ctl.holder}.`, 401);
  // Opens and closes apply in signed order: a closed market keeps its row (fee 0) and the time it was signed, so an older
  // open can't revive it and an older close can't remove a newer fee. A new holder's first signature always applies.
  const r = await deps.db.prepare(`INSERT INTO njc_cat_market_fees(cat,holder,fingerprint,fee_bps,signature,at) VALUES (?,?,?,?,?,?)
    ON CONFLICT(cat) DO UPDATE SET holder=excluded.holder,fingerprint=excluded.fingerprint,fee_bps=excluded.fee_bps,signature=excluded.signature,at=excluded.at
    WHERE excluded.at>=njc_cat_market_fees.at OR njc_cat_market_fees.fingerprint<>excluded.fingerprint OR njc_cat_market_fees.holder<>excluded.holder`)
    .bind(cat, ctl.holder, ctl.fingerprint, feeBps, String(signature), t).run();
  if (!r?.meta?.changes) return {schema: SCHEMA, cat, applied: false, note: 'A newer signed change is already in place; this one was ignored.'};
  if (close) return {schema: SCHEMA, cat, applied: true, closed: true};
  return {schema: SCHEMA, cat, applied: true, open: true, feePct: feeBps / 100, payee: payeeOf(cat), address: `/cat/${cat}/v1`,
    note: 'Your Cat now sells to anyone at the live cost plus your fee. Buyers pay its payee: 90% to the Cat\'s wallet, 10% to the $JAZZ burn auction. It ends when the Cat changes hands.'};
}
// "Put my Cats to work" (KB 12-09, jazz-bot plan Phase 5): the site's one signature for every Cat a wallet holds
// (/api/city/activate?lanes=all, functions/_lib/activate-holding.js) also opens their markets, at the rate in its signed text,
// until its signed end date. The site checked the signature and wrote the row: {type: 'mandate', market: <bps>}. It counts only
// for the same holder and control, and a market the same holder signed closed after it stays closed.
export const WORK_BPS = 1_000;   // 10% over cost, as the signed text says; a row naming any other rate opens nothing
async function workFee(cat, ctl, row, deps) {
  const w = await deps.db.prepare('SELECT holder, control, expires, created, grant_json FROM city_cats WHERE cat=? AND active=1').bind(cat).first().catch(() => null);
  if (!w || lower(w.holder) !== ctl.holder || lower(w.control) !== ctl.fingerprint || !(Number(w.expires) > sec(deps.clock()))) return null;
  let g = null; try { g = JSON.parse(w.grant_json); } catch {}
  if (g?.type !== 'mandate' || g.market !== WORK_BPS) return null;
  if (row && lower(row.fingerprint) === ctl.fingerprint && lower(row.holder) === ctl.holder && Number(row.at) * 1000 >= Number(w.created)) return null;   // closed since
  return {feeBps: WORK_BPS, by: 'work', house: deps.isHouse(ctl.holder), ctl};
}
// The fee a Cat sells at now, or null (closed). House Cats (held by the City) use the City's configured fee.
export async function feeOf(cat, deps) {
  const cfg = deps.config || DEFAULT_CONFIG;
  const ctl = await controlNow(cat, deps);
  if (cfg.houseCats.includes(cat) && deps.isHouse(ctl.holder)) return cfg.houseFeeBps ? {feeBps: cfg.houseFeeBps, by: 'house', house: true, ctl} : null;
  await marketTables(deps.db);
  const row = await deps.db.prepare('SELECT * FROM njc_cat_market_fees WHERE cat=?').bind(cat).first();
  if (!row || !(Number(row.fee_bps) > 0) || lower(row.fingerprint) !== ctl.fingerprint || lower(row.holder) !== ctl.holder) return workFee(cat, ctl, row, deps);
  return {feeBps: Number(row.fee_bps), by: 'holder', house: deps.isHouse(ctl.holder), ctl};
}

// ---- pricing ----------------------------------------------------------------------------------------------------------------
// The fee is the holder's percent of the cost (at least 0.001 USDG); the buyer's tier keeps 100/75/50/25/0% of it.
export function feeFor(costMicro, feeBps, level = 0) {
  const keep = BigInt(TIER_KEEP_BPS[Math.max(0, Math.min(4, Number(level) || 0))]);
  let full = ceilDiv(BigInt(costMicro) * BigInt(feeBps), 10_000n);
  if (full < FEE_MIN_MICRO) full = FEE_MIN_MICRO;
  return {fullMicro: full, feeMicro: ceilDiv(full * keep, 10_000n), keepBps: Number(keep)};
}
const tierName = level => level ? TIERS[level - 1].name : 'none';
// A buyer's tier from the City's reads (worker marketTier): the holder snapshot (whole $JAZZ held and staked, at a block),
// the wallet's own lifetime JAZZ burns read from chain up to that same block (Codex 546ae93: one block for both, and
// the whole history, not a recent feed), and the live JazzCat balance. Verified only when the snapshot is fresh and
// both reads came back.
export function tierFromReads(holders, burnedWei, rawCats) {
  const verified = !!holders && holders.stale !== true && Number.isSafeInteger(Number(holders.block)) && typeof burnedWei === 'bigint' && rawCats != null;
  const t = tierOfBalance(BigInt(Math.floor(Number(holders?.balance) || 0)) * 10n ** 18n + (typeof burnedWei === 'bigint' ? burnedWei : 0n), {cat: rawCats != null && Number(rawCats) > 0});
  return {level: t.level, name: t.name, verified};
}
// A wallet's JAZZ burns (Transfers to the zero address or to 0x…dEaD, as the City's burns board counts them) from $JAZZ's
// mint block through `block`, in 9M-block windows (the official node allows 10M). null when any window can't be read.
export async function walletBurnsAt(rpcBatchFn, wallet, block, {jazz = '0x1f243c6638a6becd787f326b240227687a3835bc', from = 119655290} = {}) {
  const to = Number(block); if (!Number.isSafeInteger(to) || to < from || !ADDR.test(String(wallet || ''))) return null;
  const T = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', pad = a => '0x' + String(a).toLowerCase().slice(2).padStart(64, '0');
  const calls = []; for (let b = from; b <= to; b += 9_000_000) calls.push(['eth_getLogs', [{address: jazz, fromBlock: '0x' + b.toString(16), toBlock: '0x' + Math.min(to, b + 8_999_999).toString(16), topics: [T, pad(wallet), [pad('0x' + '0'.repeat(40)), pad('0x000000000000000000000000000000000000dead')]]}]]);
  const out = await rpcBatchFn(calls).catch(() => null);
  if (!Array.isArray(out) || out.length !== calls.length || out.some(x => !Array.isArray(x))) return null;
  return out.flat().filter(l => !l.removed).reduce((s, l) => s + BigInt(l.data), 0n);
}
async function tierFor(payer, deps) {
  if (!payer) return {level: 0, name: 'none', by: 'no payer named (name your wallet to be priced at your $JAZZ tier)'};
  const t = await deps.tierOf(payer).catch(() => null);
  // Only a complete, fresh read is a tier (Codex 8ddc7db); anything less is priced without a cut, and says so.
  if (!t || t.verified !== true) return {level: 0, name: 'none', by: 'your $JAZZ standing could not be fully read just now: priced without a tier cut (ask again for one)'};
  const level = Number.isInteger(t.level) && t.level >= 0 && t.level <= 4 ? t.level : 0;
  return {level, name: tierName(level), by: 'live $JAZZ standing'};
}
export function payerOf(v) { const s = String(v || '').trim(); if (!s) return null; if (!ADDR.test(s)) throw fail('payer is the 0x wallet that will pay.'); return lower(s); }

// ---- images, clips, voice: Texel, paid by the buyer directly (EIP-3009, relayed) plus the fee to the seller -----------------
let texelModels = null;
export const _resetTexel = () => { texelModels = null; };
async function mediaModels(deps) {
  if (texelModels && deps.clock() - texelModels.at < 3600e3) return texelModels.list;
  const r = await deps.fetcher(TEXEL_MODELS, {signal: AbortSignal.timeout(15000)}).catch(() => null);
  const list = r?.ok ? (await r.json().catch(() => null))?.data : null;
  if (!Array.isArray(list) || !list.length) throw fail(TEXEL_DOWN, 503, {code: TEXEL_DOWN_CODE});
  texelModels = {at: deps.clock(), list}; return list;
}
// strict: a list that can't be read throws TEXEL_DOWN (a quote never checks a model against an empty list, 12-29); else it
// is [] and the caller says why (catModels).
export async function mediaCatalog(deps, {strict = false} = {}) {
  const list = strict ? await mediaModels(deps) : await mediaModels(deps).catch(() => []);
  return list.filter(m => Object.values(MEDIA).includes(m.kind) && m.listed !== false && Number(m.priceUsd) > 0)
    .map(m => ({id: m.id, object: 'model', kind: Object.keys(MEDIA).find(k => MEDIA[k] === m.kind), unit: m.unit, listUsd: Number(m.priceUsd), owned_by: 'media-source'}));
}
// The source's exact terms for one output: asked unpaid, so nothing is paid here.
export async function mediaTerms(a, deps) {
  const kind = String(a.kind || '');
  if (!Object.hasOwn(MEDIA, kind)) throw fail('kind is image, video or voice.');
  const payer = payerOf(a.payer);
  if (!payer) throw fail('payer is the 0x wallet that will pay (it signs the media payment itself).');
  if (deps.isKey && !(await deps.isKey(payer))) throw fail('The payer must be an ordinary wallet: the media payment is an EIP-3009 authorization, which only a key can sign.', 409);
  const list = await mediaModels(deps), model = String(a.model || MEDIA_DEFAULT[kind]), m = list.find(x => x.id === model);
  const ofKind = list.filter(x => x.kind === MEDIA[kind] && x.listed !== false).map(x => x.id);
  if (!ofKind.length) throw fail(texelNone(kind), 503, {code: TEXEL_DOWN_CODE});
  if (!m || m.kind !== MEDIA[kind] || m.listed === false) throw fail(`model for ${kind} is one of: ${ofKind.join(', ')}.`);
  const prompt = typeof a.prompt === 'string' ? a.prompt.trim().slice(0, 2000) : '';
  if (!prompt) throw fail(kind === 'voice' ? 'prompt is the words to say.' : 'prompt says what to make.');
  // The prompt is the only free text sent to the maker (Codex ce2015b: it is the field privacy mode redacts). The model
  // comes from the maker's own list; numbers are numbers; an aspect ratio only where the model lists its values.
  if (a.aspectRatio != null && !(Array.isArray(m.videoAspectRatios) && m.videoAspectRatios.includes(String(a.aspectRatio))))
    throw fail(Array.isArray(m.videoAspectRatios) ? `aspectRatio for ${model} is one of ${m.videoAspectRatios.join(', ')}.` : `${model} takes no aspectRatio.`);
  for (const k of ['seconds', 'width', 'height']) if (a[k] != null && !(Number.isInteger(Number(a[k])) && Number(a[k]) > 0)) throw fail(`${k} is a whole number.`);
  const body = {model, prompt, ...(a.seconds != null ? {seconds: Number(a.seconds)} : {}), ...(a.aspectRatio != null ? {aspectRatio: String(a.aspectRatio)} : {}),
    ...(a.width != null ? {width: Number(a.width)} : {}), ...(a.height != null ? {height: Number(a.height)} : {})};
  const checked = await texelLint(body, {models: list});
  if (!checked.ok) throw fail('The source would not make this as asked: ' + checked.problems.join(' '));
  // Unpaid quotes are capped before the source is asked (as cat_texel caps them): per caller and City-wide, 10 minutes.
  // The caller is who asked (a short hash of the client address, never the address), not the payer the request names
  // (Codex f926a1a): naming someone else's wallet can't use up their quotes.
  await marketTables(deps.db);
  const since = sec(deps.clock()) - 600, who = await callerKey(deps.caller);
  const mine = await deps.db.prepare("SELECT COUNT(*) n FROM njc_cat_market_orders WHERE lane='direct' AND status='quoted' AND caller=? AND at>?").bind(who, since).first();
  if (Number(mine?.n || 0) >= PAYER_QUOTES) throw fail(`You already have ${PAYER_QUOTES} unpaid media quotes from the last 10 minutes. Sign one of them or wait.`, 429);
  const all = await deps.db.prepare("SELECT COUNT(*) n FROM njc_cat_market_orders WHERE lane='direct' AND status='quoted' AND at>?").bind(since).first();
  if (Number(all?.n || 0) >= CITY_QUOTES) throw fail('The markets have too many unpaid media quotes right now. Try again in a few minutes.', 429);
  // Requests to the maker never follow a redirect (Codex c7267b3; Workers support manual, not error): a 3xx is a non-answer,
  // so the prompt and any payment go to the checked host only.
  const res = await deps.fetcher(TEXEL_OUTPUTS, {method: 'POST', redirect: 'manual', headers: {'content-type': 'application/json'}, body: JSON.stringify(body), signal: AbortSignal.timeout(20000)}).catch(() => null);
  if (!res) throw fail('The media source did not answer. Nothing was quoted; try again.', 503);
  if (res.status !== 402) throw fail(`The media source answered ${res.status} instead of a price. Nothing was quoted.`, 502);
  const t = texelTerms(res.headers.get('payment-required'));
  if (t.amount > MEDIA_CAP_MAX) throw fail(`This costs ${usdg(t.amount)} USDG at the source, over the ${usdg(MEDIA_CAP_MAX)} USDG an order. Ask for less.`, 402);
  const now = sec(deps.clock()), auth = {from: checksum(payer), to: checksum(TEXEL_CREDITS), value: String(t.amount), validAfter: String(now - 60), validBefore: String(now + PLAN_S),
    nonce: '0x' + [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join('')};
  return {kind, model, payer, body, t, auth, now, caller: who};
}
export const signView = (payer, amount, auth) => ({what: `Authorize exactly ${usdg(amount)} USDG from ${payer} to the media source for this one output. It expires in ${PLAN_S} seconds.`,
  method: 'eth_signTypedData_v4', signer: payer,
  typedData: {domain: USDG_DOMAIN, types: {EIP712Domain: [{name: 'name', type: 'string'}, {name: 'version', type: 'string'}, {name: 'chainId', type: 'uint256'}, {name: 'verifyingContract', type: 'address'}], ...AUTH_TYPES},
    primaryType: 'TransferWithAuthorization', message: auth}});
// Store a quoted media order. market is 'cat:N' or 'name:<market>'; ctl binds it to the seller's terms at quote time (the
// Cat's control fingerprint, or the named market's lister). Expired quotes are swept here: their prompt and signing terms
// are dropped (user data kept only while it is needed).
export async function saveMediaOrder(deps, {cat, market, mt, feeMicro, tier, ctl, extra = {}}) {
  const id = newId();
  await marketTables(deps.db);
  await deps.db.prepare("UPDATE njc_cat_market_orders SET status='expired', quote=NULL, done_at=? WHERE lane='direct' AND status='quoted' AND at<?").bind(mt.now, mt.now - 600).run();
  await deps.db.prepare('INSERT INTO njc_cat_market_orders(id,cat,market,kind,lane,payer,model,source,cost_micro,fee_micro,price_micro,tier,status,quote,ctl,nonce,caller,day,at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id, cat, market, mt.kind, 'direct', mt.payer, mt.model, 'texel', Number(mt.t.amount), Number(feeMicro), Number(mt.t.amount + feeMicro), tier, 'quoted',
      JSON.stringify({body: mt.body, required: mt.t.required, accepted: mt.t.accepted, auth: mt.auth, ...extra}), lower(ctl), lower(mt.auth.nonce), mt.caller, dayOf(mt.now), mt.now).run();
  return id;
}
export async function mediaQuote(cat, a, deps) {
  cat = catOf(cat);
  const fee = await feeOf(cat, deps);
  if (!fee) throw fail(`JazzCat #${cat}'s market is closed: its holder hasn't set a fee. Nothing was quoted.`, 404, {code: 'market_closed'});
  // A Cat in privacy mode keeps its privacy terms here too (Codex c9a9b50): the prompt is redacted the way its tool calls
  // are (a key or recovery phrase is refused; emails, phones and API keys are replaced) before it reaches the maker or
  // is stored. A setting that can't be read sends nothing.
  if (typeof deps.privacyOf !== 'function') throw fail('This Cat\'s privacy setting could not be read, so nothing was sent. Try again in a moment.', 503);
  const priv = await deps.privacyOf(cat).catch(() => null);
  if (!priv || typeof priv.on !== 'boolean') throw fail('This Cat\'s privacy setting could not be read, so nothing was sent. Try again in a moment.', 503);
  // A key or recovery phrase never leaves the City and an API key is always replaced, privacy mode or not (Codex
  // f7f2217, 2ab3daf). Privacy mode also replaces emails and phone numbers.
  // A media prompt never needs a 64-hex-digit run, and a raw private key is exactly that (Codex 09f097e; the dataset
  // scanner lets a bare one through by design), so any is refused before anything is sent or stored.
  if (/(?:^|[^0-9a-fA-F])(?:0x)?[0-9a-fA-F]{64}(?![0-9a-fA-F])/.test(String(a.prompt ?? ''))) throw fail('The prompt holds a 64-digit hex string, which looks like a private key, so nothing was sent. Never put a key in a prompt.', 400);
  const v = vault(), scrubbed = redact(String(a.prompt ?? ''), v, 'the prompt');
  const outbound = priv.on ? scrubbed : scrubbed.replace(/\[(?:EMAIL|PHONE)_\d+\]/g, l => v.byLabel.get(l) ?? l);
  // Anything the City's secret scanner still recognizes in what would be sent (a Moth key, any token) is refused
  // (Codex ba5790a): no credential reaches the maker or the stored quote.
  if (scanFiles([{path: 'prompt.txt', text: outbound}]).findings.length) throw fail('The prompt holds what looks like a credential or key, so nothing was sent. Never put a key or token in a prompt.', 400);
  a = {...a, prompt: outbound};
  const mt = await mediaTerms(a, deps), tier = await tierFor(mt.payer, deps), f = feeFor(mt.t.amount, fee.feeBps, tier.level);
  const id = await saveMediaOrder(deps, {cat, market: 'cat:' + cat, mt, feeMicro: f.feeMicro, tier: tier.level, ctl: fee.ctl.fingerprint, extra: {privacy: priv.on}});
  return {schema: SCHEMA, cat, kind: mt.kind, model: mt.model, order: id, status: 'quoted', ...(priv.on ? {privacy: 'on: the prompt was redacted before it went to the maker', prompt: mt.body.prompt} : {}),
    price: {usdg: usdg(mt.t.amount + f.feeMicro), cost: usdg(mt.t.amount), fee: usdg(f.feeMicro), feeBeforeTier: usdg(f.fullMicro), feePct: fee.feeBps / 100},
    tier: {name: tier.name, level: tier.level, keepsPctOfFee: TIER_KEEP_BPS[tier.level] / 100, by: tier.by},
    payTo: payeeOf(cat), split: SPLIT.direct, sign: signView(mt.payer, mt.t.amount, mt.auth),
    expiresAt: new Date((mt.now + PLAN_S) * 1000).toISOString(),
    next: `Sign the typedData with ${mt.payer}, then POST {signature} to /cat/${cat}/v1/media/${id} within ${PLAN_S - RELAY_MARGIN_S} seconds` +
      (f.feeMicro > 0n ? `, paying the ${usdg(f.feeMicro)} USDG fee over x402 (the first POST answers 402 with the exact terms).` : '. Your tier pays no fee.') +
      ' The cost goes to the source from your wallet; the fee goes to the Cat\'s payee and settles only after the source accepts the order.'};
}
// An order ready to pay: a quote that is in time and signed by its payer, or an order whose source already took it and
// whose fee is still due (fee_due: the fee is collected again without asking the source twice). Anything else answers
// with its status.
export async function quotedOrder(market, orderId, signature, deps) {
  if (!ORDER.test(String(orderId || ''))) throw fail('order is the id the media quote returned (mo_…).');
  await marketTables(deps.db);
  const row = await deps.db.prepare('SELECT * FROM njc_cat_market_orders WHERE id=?').bind(orderId).first();
  if (!row || row.market !== market || row.lane !== 'direct') throw fail(`No media order ${orderId} here.`, 404);
  if (row.status === 'fee_due') {
    // Past the window the Cat's fee lapses and the output is released without it (Codex db74b36): the buyer paid the
    // maker, so they keep the output while the maker still serves it; nothing more is charged.
    if (sec(deps.clock()) - Number(row.made_at || row.at) > FEE_DUE_WINDOW_S) {
      await deps.db.prepare("UPDATE njc_cat_market_orders SET status='lapsed', done_at=? WHERE id=? AND status='fee_due'").bind(sec(deps.clock()), orderId).run();
      return {done: await orderStatus(market, orderId, deps)};
    }
    return {row, q: null, feeDue: true};
  }
  if (row.status !== 'quoted') return {done: await orderStatus(market, orderId, deps)};
  const q = JSON.parse(row.quote), now = sec(deps.clock());
  if (now > Number(q.auth.validBefore) - RELAY_MARGIN_S) {
    // "Nothing was paid" only if this request is the one that expired it (Codex d61fca7): if another request claimed the
    // order first, its payment may be settling, so the answer is the order as it stands.
    const ex = await deps.db.prepare("UPDATE njc_cat_market_orders SET status='expired', quote=NULL, done_at=? WHERE id=? AND status='quoted'").bind(now, orderId).run();
    if (!ex?.meta?.changes) return {done: await orderStatus(market, orderId, deps)};
    throw fail('This quote expired before it came back signed. Nothing was paid; ask again.', 410);
  }
  if (!SIG.test(String(signature || '')) || authSigner(q.auth, signature) !== lower(row.payer)) throw fail(`That signature is not ${row.payer}'s over this order's authorization (sign the typedData exactly as returned). Nothing was paid.`, 401);
  return {row, q};
}
// Relay the buyer's own authorization to the source, under this request's claim on the order. The source answering 402
// is a refusal (nothing settled: failed). Anything else without an output is unknown: the payment may have settled, so the
// order keeps its authorization nonce and the status read looks the payment up on chain. Never reported as refused.
export async function relayMedia(row, q, signature, deps, claim) {
  const claimed = await deps.db.prepare("UPDATE njc_cat_market_orders SET status='paying', claim=?, claim_at=? WHERE id=? AND status='quoted'").bind(claim, sec(deps.clock()), row.id).run();
  if (!claimed?.meta?.changes) throw fail('This order is already being paid.', 409);
  // The chain head before the relay anchors a later search for this payment by its nonce (Codex 6f25f20).
  const head = deps.rpc ? await deps.rpc('eth_blockNumber', []).catch(() => null) : null;
  if (/^0x[0-9a-f]+$/i.test(String(head || ''))) await deps.db.prepare('UPDATE njc_cat_market_orders SET relay_block=? WHERE id=? AND claim=?').bind(Number(BigInt(head)), row.id, claim).run();
  const header = btoa(JSON.stringify({x402Version: 2, resource: q.required.resource, accepted: q.accepted, payload: {signature, authorization: q.auth}}));
  const res = await deps.fetcher(TEXEL_OUTPUTS, {method: 'POST', redirect: 'manual', headers: {'content-type': 'application/json', 'PAYMENT-SIGNATURE': header}, body: JSON.stringify(q.body), signal: AbortSignal.timeout(60000)}).catch(() => null);
  let st = null; try { const pr = res?.headers.get('payment-response'); st = pr ? JSON.parse(atob(pr)) : null; } catch {}
  const answer = res ? await res.json().catch(() => ({})) : {};
  const output = [answer.id, answer.data?.id, answer.output?.id].find(x => OUTPUT_ID.test(String(x || ''))) || null;
  const supplyTx = /^0x[0-9a-fA-F]{64}$/.test(String(st?.transaction || '')) ? lower(st.transaction) : null;
  const done = sec(deps.clock());
  if (res?.status === 402 && !supplyTx) {
    await deps.db.prepare("UPDATE njc_cat_market_orders SET status='failed', quote=NULL, why=?, done_at=? WHERE id=? AND claim=?").bind('the source refused the payment', done, row.id, claim).run();
    throw fail('The media source refused the payment, so nothing was paid and the fee was not charged. Ask again for a new quote.', 502, {definitive: true});
  }
  if (!res || res.status >= 300 || !output) {
    await deps.db.prepare("UPDATE njc_cat_market_orders SET status='unknown', quote=NULL, supply_tx=?, why=?, done_at=? WHERE id=? AND claim=?")
      .bind(supplyTx, `the source answered ${res?.status ?? 'nothing'} without an output`, done, row.id, claim).run();
    throw fail(`The media source didn't confirm the order (${res?.status ?? 'no answer'}). The fee was not charged. Your own payment to the source may still have settled: read this order (GET /…/v1/media/${row.id}) before ordering again.`, 502);
  }
  // The output id is the buyer's only key to what they paid for (Codex 59e5506): the write is retried, and if the ledger
  // still can't take it, the id goes back to the buyer in the unconfirmed answer rather than being lost.
  for (let i = 0; ; i++) {
    let r = null;
    try { r = await deps.db.prepare('UPDATE njc_cat_market_orders SET supply_tx=?, output=?, made_at=?, quote=NULL WHERE id=? AND claim=?').bind(supplyTx, output, done, row.id, claim).run(); }
    catch (e) { if (i >= 2) throw Object.assign(Error('The maker took the order but it could not be recorded.'), {output, supplyTx}); continue; }
    if (r?.meta?.changes) break;
    // The claim was recovered while the maker worked (Codex 09f097e): the output is still kept on the order and handed to
    // the buyer, never dropped.
    // ... and the order moves to where a later read delivers it (Codex 39a2da6): the fee due (a fee-only POST, render
    // checked), or filled when no fee is owed.
    await deps.db.prepare(`UPDATE njc_cat_market_orders SET supply_tx=COALESCE(supply_tx, ?), output=?, made_at=?, claim=NULL,
      status = CASE WHEN status IN ('unknown','source_paid','paying') THEN (CASE WHEN fee_micro > 0 THEN 'fee_due' ELSE 'filled' END) ELSE status END
      WHERE id=? AND output IS NULL`).bind(supplyTx, output, done, row.id).run().catch(() => null);
    throw Object.assign(Error('The maker took the order after this request\'s claim was recovered.'), {output, supplyTx});
  }
  return {output, supplyTx};
}
export const claimToken = () => 'c_' + [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('');
export async function mediaOrder(cat, orderId, {signature} = {}, deps) {
  cat = catOf(cat);
  const got = await quotedOrder('cat:' + cat, orderId, signature, deps);
  if (got.done) return {body: got.done};
  const {row, q, feeDue} = got, feeMicro = BigInt(row.fee_micro), payTo = payeeOf(cat), claim = claimToken();
  // A fresh order goes to the source only under the terms it was quoted on: the same holder's open market (Codex b7479b4:
  // a market reopened by a new holder doesn't carry the old holder's quotes). A fee already due is owed to the payee,
  // which goes with the Cat.
  if (!feeDue) {
    const fee = await feeOf(cat, deps); if (!fee || fee.ctl.fingerprint !== lower(row.ctl)) throw fail(`JazzCat #${cat}'s market changed after this quote. Nothing was paid; ask again.`, 409);
    // Privacy mode is read again before anything is relayed (Codex 0c9d780): a Cat switched to private after the quote
    // never sends the quoted, unredacted prompt; an unreadable setting sends nothing.
    const priv = typeof deps.privacyOf === 'function' ? await deps.privacyOf(cat).catch(() => null) : null;
    if (!priv || typeof priv.on !== 'boolean') throw fail('This Cat\'s privacy setting could not be read, so nothing was sent. Nothing was paid; try again in a moment.', 503);
    if (priv.on && q.privacy !== true) throw fail(`JazzCat #${cat} switched to privacy mode after this quote. Nothing was paid; ask again for a quote under its privacy terms.`, 409);
  }
  // Inside the verified payment, before it settles, this request claims the order (Codex a89e838): a fresh order by
  // relaying it under this claim; a fee-due order by moving it to fee_paying. A second request finds it claimed, throws,
  // and its payment is released without settling.
  // A fee that is due is collected only for an output the maker finished (Codex beb9390): a render still running is a
  // retry later, and a failed one is never charged.
  const sent = async () => { const r = await deps.db.prepare('SELECT supply_tx FROM njc_cat_market_orders WHERE id=?').bind(row.id).first().catch(() => null);
    return {sent: true, tx: r?.supply_tx || null}; };
  // A fee-only retry answers in the same shape as the first order (Codex f7f2217): this order, the maker already paid,
  // only the Cat's fee outstanding, so no one starts a second paid render.
  if (feeDue) {
    const o = await readMade(row.output, deps);
    if (o === 'failed') {
      await deps.db.prepare("UPDATE njc_cat_market_orders SET status='render_failed', done_at=? WHERE id=? AND status='fee_due'").bind(sec(deps.clock()), row.id).run();
      return {response: plainResponse(200, {order: row.id, status: 'render_failed', makerPayment: await sent(), catFee: {paid: false},
        note: 'Your payment to the maker went through, but it could not make this output; the Cat\'s fee is not collected. Nothing more will be charged.'})};
    }
    if (o !== 'ready') return {response: plainResponse(202, {order: row.id, status: 'fee_due', makerPayment: await sent(), catFee: {paid: false},
      note: 'Your payment to the maker went through and it is still making the output (or didn\'t answer just now). Don\'t order again: POST to this order again in a little while; nothing more is charged until it is ready.'})};
  }
  let ranHere = false, charged = null, workErr = null, made = null;
  // The moment this request hands the fee to settlement (Codex 8ddc7db): a request that stops before it leaves the fee
  // due (never collected, never given away); one that stops after it is checked by hand.
  // Entering settlement is one conditional step (Codex ed1897f): this request's claim, still open, not yet settling. If
  // stale-claim recovery took the order meanwhile, the step fails and the payment is released, never charged.
  const settling = async () => {
    const r = await deps.db.prepare("UPDATE njc_cat_market_orders SET settle_at=? WHERE id=? AND claim=? AND status IN ('paying','fee_paying') AND settle_at IS NULL").bind(sec(deps.clock()), row.id, claim).run();
    if (!r?.meta?.changes) throw fail('This order moved on while it was being paid; nothing was charged. Read the order.', 409);
  };
  const work = feeDue ? async () => {
    const c = await deps.db.prepare("UPDATE njc_cat_market_orders SET status='fee_paying', claim=?, claim_at=?, settle_at=NULL WHERE id=? AND status='fee_due'").bind(claim, sec(deps.clock()), row.id).run();
    if (!c?.meta?.changes) throw fail('This order\'s fee is already being paid.', 409);
    ranHere = true; await settling(); return {output: row.output, supplyTx: row.supply_tx};
  } : async () => {
    ranHere = true;
    try {
      made = await relayMedia(row, q, signature, deps, claim);
      // With no fee to collect there is nothing to hold back for the render (Codex 666e76d): the order is filled now.
      if (feeMicro === 0n) return made;
      // The fee settles only for a finished output (Codex 41ed09a): the maker taking the order is not the render. Still
      // rendering after the wait: the fee is due later (a fee-only POST, checked again). Failed: no fee, ever.
      const state = await waitMade(made.output, deps);
      if (state === 'ready') { await settling(); return made; }
      if (state === 'failed') {
        await deps.db.prepare("UPDATE njc_cat_market_orders SET status='render_failed', done_at=? WHERE id=? AND claim=?").bind(sec(deps.clock()), row.id, claim).run();
        throw fail('The maker could not make this output, so the Cat\'s fee was not charged.', 410, {renderFailed: true});
      }
      await deps.db.prepare("UPDATE njc_cat_market_orders SET status='fee_due', done_at=? WHERE id=? AND claim=?").bind(sec(deps.clock()), row.id, claim).run();
      throw fail('The maker is still making this output.', 409, {deferred: true});
    } catch (e) { workErr = e; throw e; }
  };
  if (feeMicro > 0n) {
    const description = `JazzCat #${cat}'s fee on one ${row.kind} (${row.model}): ${usdg(feeMicro)} USDG to the Cat's payee (90% of the fee to its wallet, 10% to the $JAZZ burn auction). The source is paid from your own wallet; this fee settles only after the source accepts the order.`;
    if (!deps.paying) return {response: await deps.charge({micro: feeMicro, payTo, description, exactPayer: row.payer}, null)};
    try { charged = await deps.charge({micro: feeMicro, payTo, description, exactPayer: row.payer}, work); }
    catch (e) {
      // Unclear settlement after this request's claim: checked by hand; the output is shown (the fee may have settled).
      if (ranHere) await deps.db.prepare("UPDATE njc_cat_market_orders SET status='check', why=?, done_at=? WHERE id=? AND claim=? AND status IN ('paying','fee_paying')").bind(String(e.message || e).slice(0, 200), sec(deps.clock()), row.id, claim).run();
      throw fail('The source took the order, but the fee\'s settlement could not be confirmed. Nothing more will be charged; read order ' + row.id + '.', 502);
    }
    // A fee-due order's maker payment is already made: whatever stops this fee payment (refused before any work, a claim
    // conflict, a ledger failure), the answer keeps its payment headers and names the order (Codex 2ab3daf).
    if (charged instanceof Response && feeDue && !ranHere) return {response: await withOrder(charged, {order: row.id, status: 'fee_due', makerPayment: await sent(), catFee: {paid: false},
      note: 'Your payment to the maker was already made; only the Cat\'s fee is outstanding. Don\'t order again: retry only the fee on this same order (POST it again, no new signature).'})};
    if (charged instanceof Response) {
      // The relay ran and failed in a way that doesn't prove the maker's payment didn't settle (anything but its own
      // refusal, including our bookkeeping failing after it accepted): the buyer is sent to the order, never told
      // "not paid" (Codex beb9390).
      // The maker was paid either way: these answers say so apart from the Cat's fee (Codex d61fca7), so no one orders
      // (and pays the maker) again.
      if (ranHere && workErr?.deferred) return {response: plainResponse(202, {order: row.id, status: 'fee_due', makerPayment: await sent(), catFee: {paid: false},
        note: 'Your payment to the maker went through and it is making the output; the Cat\'s fee was not charged yet. Don\'t order again: POST to this order again (no new signature) once it is ready, and the answer carries the output.'})};
      if (ranHere && workErr?.renderFailed) return {response: plainResponse(200, {order: row.id, status: 'render_failed', makerPayment: await sent(), catFee: {paid: false},
        note: 'Your payment to the maker went through, but it could not make this output; the maker keeps that payment as credit for your wallet. The Cat\'s fee was not charged.'})};
      if (ranHere && workErr && !workErr.definitive && !/already being paid/.test(workErr.message || '')) return {response: unconfirmedResponse(row.id, `/cat/${cat}/v1/media/${row.id}`, outputFacts(workErr))};
      // The fee didn't settle. If this request's claim produced the output (or holds a fee-due order), the fee is due:
      // the output is held back until a fee-only payment on the same order settles. A rejection before any claim leaves
      // the order as it was.
      // The refused attempt's settlement marker goes with it (Codex 13fa398): the next attempt starts from nothing.
      const due = ranHere ? await deps.db.prepare("UPDATE njc_cat_market_orders SET status='fee_due', settle_at=NULL, done_at=? WHERE id=? AND claim=? AND status IN ('paying','fee_paying') AND output IS NOT NULL").bind(sec(deps.clock()), row.id, claim).run() : null;
      // Only the fee was refused (Codex 07a2cd3): the payment challenge is kept, and its body names the order, says the
      // maker was paid, and that only the fee is due, so no one orders (and pays the maker) again.
      if (due?.meta?.changes) {
        const orig = await charged.clone().json().catch(() => ({}));
        return {response: new Response(JSON.stringify({...orig, order: row.id, status: 'fee_due', makerPayment: await sent(), catFee: {paid: false, refused: true},
          note: 'Your payment to the maker went through; only the Cat\'s fee was refused. Don\'t order again: pay the fee on this same order (POST it again with the payment in this answer, no new signature) to get the output.'}), {status: charged.status, headers: charged.headers})};
      }
      return {response: charged};
    }
  } else if (!feeDue) { try { await work(); } catch (e) { if (!e.definitive && !e.status) return {response: unconfirmedResponse(row.id, `/cat/${cat}/v1/media/${row.id}`, outputFacts(e))}; throw e; } }
  const tx = String(charged?.st?.transaction || '').toLowerCase() || null;
  // The fee (if any) has settled: the order is recorded filled with its receipt (Codex 01ff999). Under this request's
  // claim first; if that matches nothing, by the order itself; retried if the ledger stumbles. If it still can't be
  // written, the buyer gets the output and the receipt anyway.
  let recorded = false;
  for (let i = 0; i < 3 && !recorded; i++) {
    try {
      const a1 = await deps.db.prepare("UPDATE njc_cat_market_orders SET status='filled', pay_tx=?, done_at=? WHERE id=? AND claim=?").bind(tx, sec(deps.clock()), row.id, claim).run();
      recorded = !!a1?.meta?.changes || !!(await deps.db.prepare("UPDATE njc_cat_market_orders SET status='filled', pay_tx=COALESCE(?, pay_tx), done_at=? WHERE id=? AND output IS NOT NULL AND status<>'filled'").bind(tx, sec(deps.clock()), row.id).run())?.meta?.changes
        || (await deps.db.prepare('SELECT status FROM njc_cat_market_orders WHERE id=?').bind(row.id).first())?.status === 'filled';
    } catch {}
  }
  const body = recorded ? await orderStatus('cat:' + cat, row.id, deps).catch(() => null) : null;
  return {charged, body: body ? {...body, feeTx: tx} : {schema: SCHEMA, market: 'cat:' + cat, order: row.id, status: 'filled', feeTx: tx, ...outputFacts({output: row.output || made?.output, supplyTx: made?.supplyTx}),
    note: 'Paid and made; the City could not record it just now. Keep this answer: it is your receipt.'}};
}
// The answer when an order's outcome can't be told: its id, and read it before paying again.
const outputFacts = e => e?.output ? {output: e.output, read: `${TEXEL_OUTPUTS}/${e.output}`, file: `${TEXEL_OUTPUTS}/${e.output}/file`, ...(e.supplyTx ? {supplyTx: e.supplyTx} : {})} : {};
export const unconfirmedResponse = (order, path, extra = {}) => new Response(JSON.stringify({error: {message: `The outcome of order ${order} could not be confirmed. Don't pay again: read the order first (GET ${path}).`, type: 'server_error', code: 'unconfirmed'}, order, paid: 'unknown', ...extra}),
  {status: 502, headers: {'content-type': 'application/json', 'cache-control': 'private, no-store', 'access-control-allow-origin': '*'}});
// The same response (status and headers, the x402 challenge included) with order facts added to its JSON body.
const withOrder = async (resp, extra) => new Response(JSON.stringify({...(await resp.clone().json().catch(() => ({}))), ...extra}), {status: resp.status, headers: resp.headers});
const plainResponse = (status, body) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json', 'cache-control': 'private, no-store', 'access-control-allow-origin': '*'}});
// Wait a little for the maker to finish (images take seconds): 'ready', 'failed' or 'pending'.
// The whole wait, reads included, is bounded by one deadline (Codex 666e76d), far inside STALE_CLAIM_S, so a render
// wait can never outlive the payment claim it runs under.
export const RENDER_WAIT_MS = 25_000, RENDER_POLL_MS = 2_500, RENDER_READ_MS = 8_000;
export async function waitMade(output, deps) {
  const end = deps.clock() + (deps.renderWaitMs ?? RENDER_WAIT_MS), poll = deps.renderPollMs ?? RENDER_POLL_MS, sleep = deps.sleep || (ms => new Promise(r => setTimeout(r, ms)));
  for (;;) {
    const left = end - deps.clock();
    const s = await readMade(output, deps, Math.max(500, Math.min(RENDER_READ_MS, left)));
    if (s !== 'pending' || deps.clock() + poll >= end) return s;
    await sleep(poll);
  }
}
// What the maker says about an output now: 'ready', 'failed', or 'pending' (still making it, or no answer).
export async function readMade(output, deps, ms = RENDER_READ_MS) {
  if (!OUTPUT_ID.test(String(output || ''))) return 'pending';
  const r = await deps.fetcher(`${TEXEL_OUTPUTS}/${output}`, {redirect: 'manual', signal: AbortSignal.timeout(ms)}).catch(() => null);
  const o = r?.ok ? await r.json().catch(() => null) : null;
  if (o?.id === output && o.status === 'failed') return 'failed';
  // Ready means the file itself can be fetched (Codex e2bacac), as texel.mjs finish checks it: the first byte of
  // /file comes back. A record that says ready while the file doesn't is still pending; nothing is charged for it.
  return o?.id === output && o.status === 'ready' && await fileReady(output, deps, ms) ? 'ready' : 'pending';
}
// The output's file answers with at least one byte (a range read of the first byte; the stream is closed after it).
// A public file GET with no payment or prompt in it, so following the maker's file redirect is fine here.
async function fileReady(output, deps, ms) {
  const r = await deps.fetcher(`${TEXEL_OUTPUTS}/${output}/file`, {headers: {range: 'bytes=0-0'}, signal: AbortSignal.timeout(ms)}).catch(() => null);
  if (!r || !(r.status === 200 || r.status === 206) || !r.body) return false;
  const reader = r.body.getReader();
  try { const {value} = await reader.read(); return !!value && value.length > 0; } catch { return false; } finally { reader.cancel().catch(() => {}); }
}
// An order's status. A fee still due holds the output back. An unknown supply payment is looked up on chain by the
// authorization's nonce (EIP-3009 AuthorizationUsed), the way cat_texel does.
export async function orderStatus(market, orderId, deps) {
  await marketTables(deps.db);
  const SELECT = 'SELECT id,cat,market,kind,lane,payer,model,cost_micro,fee_micro,status,supply_tx,pay_tx,output,made_at,settle_at,nonce,claim,claim_at,at FROM njc_cat_market_orders WHERE id=?';
  let row = await deps.db.prepare(SELECT).bind(orderId).first();
  if (row) row = {...row, ...(await deps.db.prepare('SELECT relay_block FROM njc_cat_market_orders WHERE id=?').bind(orderId).first().catch(() => ({})))};
  if (!row || row.market !== market || row.lane !== 'direct') throw fail(`No media order ${orderId} here.`, 404);
  // A claim that never finished (the request stopped mid-way): without an output the source's answer is unknown and is
  // looked up below; with one, the fee is due again if its settlement never started, and checked by hand if it did.
  if ((row.status === 'paying' || row.status === 'fee_paying') && sec(deps.clock()) - Number(row.claim_at || row.at) > STALE_CLAIM_S) {
    const to = !row.output ? 'unknown' : row.settle_at ? 'check' : Number(row.fee_micro) > 0 ? 'fee_due' : 'filled';
    // Only the claim that was read (its token and time) is recovered (Codex 13fa398); if another request moved the
    // order on meanwhile, the order is read again as it now stands.
    // ... and only if it hasn't started settling since; the claim token is cleared, so the stopped request can't go on
    // to settle if it wakes up (Codex ed1897f).
    // ... and the output it saw (Codex 71b9f11): an output recorded since then is never hidden by a recovery decided without it.
    const moved = await deps.db.prepare('UPDATE njc_cat_market_orders SET status=?, quote=NULL, claim=NULL WHERE id=? AND status=? AND claim IS ? AND claim_at IS ? AND settle_at IS ? AND output IS ?')
      .bind(to, orderId, row.status, row.claim ?? null, row.claim_at ?? null, row.settle_at ?? null, row.output ?? null).run();
    row = moved?.meta?.changes ? {...row, status: to} : await deps.db.prepare(SELECT).bind(orderId).first();
  }
  // An unknown payment to the maker is settled from chain (Codex 6f25f20): a hash the maker named is checked against this
  // order's authorization (payer, maker, amount, nonce); otherwise the nonce is searched from the block of the relay.
  if (row.status === 'unknown' && deps.rpc && row.nonce) {
    const rpcB = calls => Promise.all(calls.map(([m, p]) => deps.rpc(m, p)));
    const auth = {payer: row.payer, to: TEXEL_CREDITS, amount: BigInt(row.cost_micro), nonce: row.nonce};
    let tx = null;
    if (row.supply_tx) tx = await exactAuthorizationPayment(row.supply_tx, auth, rpcB).catch(() => false) ? row.supply_tx : null;
    else {
      const from = Number(row.relay_block);
      const range = Number.isSafeInteger(from) && from > 0 ? {fromBlock: '0x' + Math.max(0, from - 200).toString(16), toBlock: '0x' + (from + 20_000).toString(16)} : undefined;
      const found = await payTxByNonce(row.payer, row.nonce, rpcB, range).catch(() => null);
      if (found && await exactAuthorizationPayment(found, auth, rpcB).catch(() => false)) tx = found;
    }
    if (tx) { await deps.db.prepare("UPDATE njc_cat_market_orders SET status='source_paid', supply_tx=? WHERE id=? AND status='unknown'").bind(tx, orderId).run(); row = {...row, status: 'source_paid', supply_tx: tx}; }
  }
  if (row.status === 'fee_due' && sec(deps.clock()) - Number(row.made_at || row.at) > FEE_DUE_WINDOW_S) row = {...row, status: 'lapsed'};
  const notes = {fee_due: 'The source made this; the Cat\'s fee is still due. POST to this order again (no new signature needed) and pay the fee over x402 to get the output.',
    lapsed: 'The Cat\'s fee lapsed and is not collected; the output is yours (the maker serves the file for 24 hours after it is made). Nothing more will be charged.',
    render_failed: 'The maker could not make this output, so its fee is not collected. Nothing more will be charged.',
    rendering: 'The maker is still making this output.',
    unknown: 'The source did not confirm this order. If your payment to it settled, it shows here once it is found on chain.',
    source_paid: 'Your payment to the maker settled, but its answer never reached the City, so delivery is unresolved: the maker may have made the output. The Cat\'s fee was not charged; nothing more will be charged for this order. Keep the payment transaction (supplyTx) to ask the maker.',
    check: 'The fee\'s settlement could not be confirmed; nothing more will be charged for this order.'};
  const show = row.output && (row.status === 'filled' || row.status === 'check' || row.status === 'lapsed');
  return {schema: SCHEMA, market: row.market, order: row.id, kind: row.kind, model: row.model, status: row.status, cost: usdg(row.cost_micro), fee: usdg(row.fee_micro),
    ...(show ? {output: row.output, read: `${TEXEL_OUTPUTS}/${row.output}`, file: `${TEXEL_OUTPUTS}/${row.output}/file`, note: 'The file opens without a key for 24 hours; save it.'} : {}),
    ...(notes[row.status] ? {note: notes[row.status]} : {}), supplyTx: row.supply_tx, feeTx: row.pay_tx};
}
export const mediaStatus = (cat, orderId, deps) => orderStatus('cat:' + catOf(cat), orderId, deps);

// ---- model text: the verified lane (tg/briefs/phala-text-lane.md; supplier side in phala-lane.mjs) ---------------------------
// The buyer pays the whole price (the host's live cost at the quoted max_tokens, plus the holder's fee at the buyer's tier)
// to New Jazz City over x402, because the City pays the host. The fee is then owed to the Cat's payee (njc_cat_market_payouts;
// CatPayees splits it 90% to the Cat's wallet, 10% to the $JAZZ burn auction). From the first chat lane (box/cat-market-chat
// a89e838, whose earlier seller and box poller are gone: the Worker calls the host itself), its four open findings:
//   1. a Cat in privacy mode sells no model text (and doesn't list it); an unreadable setting refuses;
//   2. the rate the buyer was priced at travels into the fill, which re-reads the host's live rate and refuses above it;
//   3. the day's budget (City-wide PHALA_DAILY_CAP_USDC, default 2; per Cat ROUTER_CAT_DAILY_USDG, default 5) is reserved
//      inside the verified payment's work, never before the payment verifies;
//   4. every order names its payer (X-PAYER) and is bound to it, so every settlement is strict (x402Charge exactPayer).
// The answer is handed over only after the host's signed receipt checks out; then the payment settles. An order whose
// request reached the host stays counted against the caps whatever happens next ('host_failed' when the host failed,
// 'spent' when the answer was made but the payment didn't settle); one that never reached it gives its reservation back.
// A payer whose payment failed to settle after an answer was made ('spent') is refused for the rest of the day.
// Before settlement the order row holds the payment's identity (its EIP-3009 nonce and x402 claim), so an order whose
// settlement came back unclear is read back from chain and booked once (textStatus).
export const MAX_TOKENS_CAP = 2_048, MAX_TOKENS_DEFAULT = 512;    // every text order is priced at its max_tokens
// Input is priced at its UTF-8 byte count (an upper bound on tokens), plus each message's framing and a template margin.
export const MAX_INPUT_BYTES = 24_000, MAX_MESSAGES = 64, MESSAGE_OVERHEAD = 8, TEMPLATE_MARGIN = 16;
const TEXT_COUNTED = "'filling','settling','filled','check','spent','host_failed'";
export const FILL_S = 180;   // the payment must stay valid for a whole fill: the host's answer, its receipt and the settlement
const TEXT_LIVE = `lane='verified' AND day=? AND status IN (${TEXT_COUNTED})`;
// The request: the model and plain text only; anything that would reach past the model (tools, functions) is refused.
export function chatRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail('Send a JSON chat request: {model, messages}.');
  const model = String(body.model || '').trim();
  if (!model.startsWith(VERIFIED) || model.length > 160 || !/^[A-Za-z0-9._:/-]+$/.test(model)) throw fail(`model is one of the ${VERIFIED}… models (GET /cat/N/v1/models).`, 400, {code: 'model_not_found'});
  if (body.stream === true) throw fail('stream is not offered: send stream false (or leave it out).');
  if (body.n != null && Number(body.n) !== 1) throw fail('n is 1.');
  for (const k of ['tools', 'functions', 'tool_choice', 'function_call']) if (body[k] != null) throw fail('Tools are not offered here: send messages only.');
  if (!Array.isArray(body.messages) || !body.messages.length || body.messages.length > MAX_MESSAGES) throw fail(`messages is a list of 1 to ${MAX_MESSAGES} messages.`);
  let bytes = 0;
  const messages = body.messages.map(m => {
    const role = String(m?.role || '');
    if (!['system', 'user', 'assistant'].includes(role)) throw fail('Each message role is system, user or assistant. Tools are not offered here.');
    const parts = typeof m.content === 'string' ? [m.content] : Array.isArray(m.content) ? m.content.map(p => {
      if (p?.type !== 'text' || typeof p.text !== 'string') throw fail('Message content is text only.');
      return p.text;
    }) : null;
    if (!parts) throw fail('Each message has text content.');
    const content = parts.join('\n');
    bytes += new TextEncoder().encode(content).length;
    screenOutbound(content, 'A message');
    return {role, content};
  });
  if (bytes > MAX_INPUT_BYTES) throw fail(`The messages are ${bytes} bytes; an order takes up to ${MAX_INPUT_BYTES}.`, 413);
  // The host gets every message together, so they are screened together too (Codex b34b769: a phrase split across messages).
  screenOutbound(messages.map(m => m.content).join('\n'), 'The messages');
  const max = body.max_tokens ?? body.max_completion_tokens ?? MAX_TOKENS_DEFAULT;
  if (!Number.isInteger(max) || max < 1 || max > MAX_TOKENS_CAP) throw fail(`max_tokens is 1 to ${MAX_TOKENS_CAP}.`);
  const out = {model, messages, max_tokens: max};
  if (body.temperature != null) { const t = Number(body.temperature); if (!(t >= 0 && t <= 2)) throw fail('temperature is 0 to 2.'); out.temperature = t; }
  if (body.top_p != null) { const p = Number(body.top_p); if (!(p > 0 && p <= 1)) throw fail('top_p is above 0, up to 1.'); out.top_p = p; }
  if (body.stop != null) {
    const s = typeof body.stop === 'string' ? [body.stop] : body.stop;
    if (!Array.isArray(s) || !s.length || s.length > 4 || s.some(x => typeof x !== 'string' || !x || x.length > 64)) throw fail('stop is up to 4 strings.');
    for (const x of s) screenOutbound(x, 'A stop string');
    out.stop = s;
  }
  return {req: out, inputTokens: bytes + MESSAGE_OVERHEAD * messages.length + TEMPLATE_MARGIN};
}
// Nothing that looks like a key, recovery phrase or credential leaves the City in a text order (Codex dfa9b47; the media
// lane's rule): a 64-hex-digit run (a raw private key is exactly that), anything the redactor would refuse or replace as
// an API key, or anything the secret scanner recognizes is refused before pricing, so nothing is sent or charged.
function screenOutbound(text, where) {
  const no = what => fail(`${where} holds what looks like ${what}, so nothing was sent or charged. Never send a key or token to a model.`, 400, {code: 'secret_in_request'});
  if (/(?:^|[^0-9a-fA-F])(?:0x)?[0-9a-fA-F]{64}(?![0-9a-fA-F])/.test(text)) throw no('a private key (a 64-digit hex string)');
  const v = vault();
  try { redact(text, v, 'the message'); } catch { throw no('a private key or recovery phrase'); }
  if ([...v.byLabel.keys()].some(l => l.startsWith('[API_KEY_'))) throw no('an API key');
  if (scanFiles([{path: 'prompt.txt', text}]).findings.length) throw no('a credential or key');
}
// Privacy mode refuses model text (finding 1). Only a setting read as off counts as off.
async function privacyOff(cat, deps) {
  if (typeof deps.privacyOf !== 'function') return false;
  const p = await deps.privacyOf(cat).catch(() => null);
  return !!p && p.on === false;
}
const PRIVATE = cat => fail(`JazzCat #${cat} is in privacy mode, so it sells no model text. Nothing was charged.`, 403, {code: 'privacy_mode'});
const cityPayTo = deps => { const a = String(deps.cityPayTo || ''); if (!ADDR.test(a)) throw fail('The market is not set up to take this payment. Nothing was charged.', 503); return a; };
// The verified models a Cat lists right now ([] while dark, or in privacy mode).
async function textList(cat, deps) {
  if (!(await verifiedLive(deps).catch(() => false)) || !(await privacyOff(cat, deps))) return [];
  const list = await phalaModels(deps).catch(() => []);
  return list.map(m => ({id: VERIFIED + m.id, object: 'model', owned_by: 'new-jazz-city', kind: 'chat',
    njc: {verified: 'attested, signed receipt per answer', usdgPerMillionTokens: {input: perMillion(m.inFemto), output: perMillion(m.outFemto)}, maxTokens: Math.min(MAX_TOKENS_CAP, m.maxOut)}}));
}
async function textSpent(db, cat, day) {
  const [c, a] = await Promise.all([db.prepare(`SELECT COALESCE(SUM(cost_micro),0) s FROM njc_cat_market_orders WHERE cat=? AND ${TEXT_LIVE}`).bind(cat, day).first(),
    db.prepare(`SELECT COALESCE(SUM(cost_micro),0) s FROM njc_cat_market_orders WHERE ${TEXT_LIVE}`).bind(day).first()]);
  return {cat: BigInt(c?.s || 0), city: BigInt(a?.s || 0)};
}
// The order row is the reservation: inserted only while the Cat's and the City's spend today stay within their caps (finding 3).
export async function reserveText(db, o, caps) {
  const r = await db.prepare(`INSERT INTO njc_cat_market_orders(id,cat,market,kind,lane,payer,model,source,cost_micro,fee_micro,price_micro,tier,status,nonce,claim,claim_at,day,at)
    SELECT ?,?,?,'chat','verified',?,?,?,?,?,?,?,'filling',?,?,?,?,? WHERE
      (SELECT COALESCE(SUM(cost_micro),0) FROM njc_cat_market_orders WHERE cat=? AND ${TEXT_LIVE}) + ? <= ? AND
      (SELECT COALESCE(SUM(cost_micro),0) FROM njc_cat_market_orders WHERE ${TEXT_LIVE}) + ? <= ?`)
    .bind(o.id, o.cat, 'cat:' + o.cat, o.payer, o.model, o.source, Number(o.cost), Number(o.fee), Number(o.price), o.tier, o.nonce ?? null, o.claim ?? null, o.claimAt ?? null, o.day, o.at,
      o.cat, o.day, Number(o.cost), Number(caps.cat), o.day, Number(o.cost), Number(caps.city)).run();
  return !!r?.meta?.changes;
}
const DAILY = cat => fail(`JazzCat #${cat} has sold all the model text it can today. Try again after midnight UTC. Nothing was charged.`, 429, {code: 'daily_cap'});
// A price without messages: the per-million rates and how to get the exact one.
async function textEstimate(cat, payer, deps) {
  if (!(await verifiedLive(deps).catch(() => false))) throw NO_TEXT();
  if (!(await privacyOff(cat, deps))) throw PRIVATE(cat);
  const fee = await feeOf(cat, deps);
  if (!fee) throw fail(`JazzCat #${cat}'s market is closed: its holder hasn't set a fee.`, 404, {code: 'market_closed'});
  const models = await textList(cat, deps);
  if (!models.length) throw NO_TEXT();
  const tier = await tierFor(payer, deps);
  return {schema: SCHEMA, cat, kind: 'chat', estimate: true, verified: 'attested, signed receipt per answer', feePct: fee.feeBps / 100,
    tier: {name: tier.name, level: tier.level, keepsPctOfFee: TIER_KEEP_BPS[tier.level] / 100}, payTo: cityPayTo(deps), split: SPLIT.verified,
    models: models.map(m => ({model: m.id, ...m.njc.usdgPerMillionTokens, maxTokens: m.njc.maxTokens})),
    buy: {method: 'POST', path: `/cat/${cat}/v1/chat/completions`, headers: {'X-PAYER': payer || '0x… (your wallet)'}, body: {model: `${VERIFIED}…`, messages: '…', max_tokens: MAX_TOKENS_DEFAULT},
      note: 'answers 402 with the exact price; pay it from that wallet to get the answer, checked against its signed receipt'}};
}
export async function textQuote(cat, body, payerHeader, deps) {
  cat = catOf(cat);
  if (!(await verifiedLive(deps))) throw NO_TEXT();
  const {req, inputTokens} = chatRequest(body);
  const payer = payerOf(payerHeader);
  if (!payer) throw fail('Name the paying wallet in the X-PAYER header: a model-text order is priced for, and paid from, that one wallet. Nothing was charged.', 400, {code: 'payer_required'});
  if (!(await privacyOff(cat, deps))) throw PRIVATE(cat);
  const fee = await feeOf(cat, deps);
  if (!fee) throw fail(`JazzCat #${cat}'s market is closed: its holder hasn't set a fee. Nothing was charged.`, 404, {code: 'market_closed'});
  const id = req.model.slice(VERIFIED.length), m = (await phalaModels(deps)).find(x => x.id === id);
  if (!m) throw fail(`model is one of the ${VERIFIED}… models (GET /cat/${cat}/v1/models).`, 400, {code: 'model_not_found'});
  if (req.max_tokens > m.maxOut) throw fail(`max_tokens for this model is 1 to ${Math.min(MAX_TOKENS_CAP, m.maxOut)}.`);
  if (inputTokens + req.max_tokens > m.context) throw fail('The messages and max_tokens are longer than this model takes.', 413);
  const costMicro = costMicroOf(m, inputTokens, req.max_tokens), day = dayOf(sec(deps.clock())), caps = {cat: deps.phala.catCapMicro, city: deps.phala.capMicro};
  await marketTables(deps.db);
  const used = await textSpent(deps.db, cat, day);
  if (used.cat + costMicro > caps.cat || used.city + costMicro > caps.city) throw DAILY(cat);
  if (await unsettledPayer(deps.db, payer, day)) throw UNSETTLED();
  const tier = await tierFor(payer, deps), f = feeFor(costMicro, fee.feeBps, tier.level);
  return {cat, req, model: m, inputTokens, costMicro, fee, tier, day, caps, feeMicro: f.feeMicro, fullFeeMicro: f.fullMicro, priceMicro: costMicro + f.feeMicro,
    payTo: cityPayTo(deps), payee: payeeOf(cat), payer};
}
// Only a refused settlement after a made answer ('spent') marks a payer; a host failure ('host_failed') never does.
const unsettledPayer = (db, payer, day) => db.prepare("SELECT 1 x FROM njc_cat_market_orders WHERE lane='verified' AND day=? AND payer=? AND status='spent' LIMIT 1").bind(day, payer).first();
const UNSETTLED = () => fail('This wallet\'s last payment did not settle after its answer was made, so it can order model text again tomorrow (UTC). Nothing was charged.', 429, {code: 'payer_unsettled'});
// One booking of a paid order: the order filled and its fee owed to the Cat's payee, idempotent (the success path and the
// chain read-back both use it).
function bookFilled(db, {id, cat, payee, feeMicro, tx, now}) {
  const writes = [db.prepare("UPDATE njc_cat_market_orders SET status='filled', pay_tx=?, done_at=? WHERE id=? AND status IN ('settling','check','filled')").bind(tx || null, now, id)];
  // The fee is owed only for an order that is now filled (never for one that never reached settlement), once per order;
  // an order holds one payment, and a payment one order (the paid_once index).
  if (BigInt(feeMicro) > 0n) writes.push(db.prepare(`INSERT INTO njc_cat_market_payouts(order_id,cat,payee,fee_micro,status,pay_tx,at) SELECT ?,?,?,?,'owed',?,?
    WHERE EXISTS (SELECT 1 FROM njc_cat_market_orders WHERE id=? AND status='filled') ON CONFLICT(order_id) DO NOTHING`).bind(id, cat, payee, Number(feeMicro), tx || null, now, id));
  return typeof db.batch === 'function' ? db.batch(writes) : (async () => { for (const w of writes) await w.run(); })();
}
export const describeText = q => `JazzCat #${q.cat} sells ${q.req.model}: up to ${q.req.max_tokens} tokens out, priced at that cap, and the input priced at its byte count. ` +
  `${usdg(q.priceMicro)} USDG = ${usdg(q.costMicro)} live cost + ${usdg(q.feeMicro)} fee (${q.tier.name} tier), paid to Jazz.Bot, which pays the attested model host; ` +
  'the fee goes to the Cat\'s payee (90% to the Cat\'s wallet, 10% to the $JAZZ burn auction). Charged only after the answer\'s signed receipt checks out.';
const answerOf = (q, order, made, settlement, tx) => ({id: 'chatcmpl-' + order.id.slice(3), object: 'chat.completion', created: order.at, model: q.req.model,
  choices: made.answer.choices.map((c, i) => ({index: Number.isInteger(c?.index) ? c.index : i, message: {role: 'assistant', content: typeof c?.message?.content === 'string' ? c.message.content : '',
    ...(typeof c?.message?.reasoning_content === 'string' ? {reasoning_content: c.message.reasoning_content} : {})}, finish_reason: typeof c?.finish_reason === 'string' ? c.finish_reason : null})),
  usage: Object.fromEntries(['prompt_tokens', 'completion_tokens', 'total_tokens'].filter(k => Number.isSafeInteger(made.answer.usage?.[k])).map(k => [k, made.answer.usage[k]])),
  njc: {order: order.id, cat: q.cat, paid: usdg(q.priceMicro), cost: usdg(q.costMicro), fee: usdg(q.feeMicro), tier: q.tier.name, payTo: q.payTo, tx: tx || null, settlement,
    verified: {what: 'attested, signed receipt per answer', ...made.facts}}});
// deps.charge({micro, payTo, description, exactPayer}, work) is x402Charge: a Response (the 402 offer or an error), or
// {st, paidTo, network, result} once the payment verified, the work ran and the payment settled.
export async function textOrder(cat, body, payerHeader, deps) {
  const q = await textQuote(cat, body, payerHeader, deps);
  const terms = {micro: q.priceMicro, payTo: q.payTo, description: describeText(q), exactPayer: q.payer};
  if (!deps.paying) return {response: await deps.charge(terms, null)};
  const order = {id: newId(), cat: q.cat, payer: q.payer, model: q.req.model, source: 'verified:' + q.model.id, cost: q.costMicro, fee: q.feeMicro,
    price: q.priceMicro, tier: q.tier.level, day: q.day, at: sec(deps.clock())};
  const mark = (status, extra = {}) => { const keys = Object.keys(extra);
    return deps.db.prepare(`UPDATE njc_cat_market_orders SET status=?, done_at=?${keys.map(k => `, ${k}=?`).join('')} WHERE id=?`).bind(status, sec(deps.clock()), ...keys.map(k => extra[k]), order.id).run().catch(() => null); };
  // asked is set before the request leaves, independent of any D1 write (Codex dfa9b47): an order that may have reached the
  // host is never given back to the caps.
  let reserved = false, asked = false, made = null, rate = q.model;
  // Runs only after the payment verified and was claimed (x402Charge); a throw here releases the claim and nothing settles.
  const work = async (claim, authorization) => {
    const now = sec(deps.clock());
    // The payment must outlive the whole fill, or the City could pay the host for an answer it can't settle.
    const until = Number(authorization?.validBefore);
    if (!Number.isSafeInteger(until) || until - now < FILL_S) throw fail(`The signed payment must stay valid for at least ${FILL_S} seconds. You were not charged; sign a fresh payment.`, 402, {code: 'payment_too_short'});
    const nonce = String(authorization?.nonce || '').toLowerCase();
    if (!/^0x[0-9a-f]{64}$/.test(nonce)) throw fail('The signed payment has no 32-byte nonce. You were not charged.', 402);
    // The caps and the payer check use the day the reservation is made in (Codex dfa9b47), not the quote's.
    order.day = dayOf(now); order.at = now; order.nonce = nonce; order.claim = claim?.id != null ? String(claim.id) : null; order.claimAt = now;
    if (await unsettledPayer(deps.db, q.payer, order.day)) throw UNSETTLED();
    if (!(await reserveText(deps.db, order, q.caps))) throw DAILY(q.cat);
    reserved = true;
    // Finding 2: the fill never pays the host more than the buyer was priced at.
    const live = (await phalaModels(deps, {fresh: true}).catch(() => [])).find(x => x.id === q.model.id);
    if (!live || costMicroOf(live, q.inputTokens, q.req.max_tokens) > q.costMicro) {
      await mark('unasked', {why: 'live rate above the quoted rate'});
      throw fail('The model\'s live price could not be confirmed at or below the price you were quoted. You were not charged; ask again for a new price.', 409, {code: 'price_changed'});
    }
    rate = live;
    // Finding 1, again at the last moment (Codex dfa9b47): a holder who turned privacy mode on while this payment verified
    // stops the prompt here.
    if (!(await privacyOff(q.cat, deps))) { await mark('unasked', {why: 'privacy mode'}); throw PRIVATE(q.cat); }
    asked = true;
    let answer;
    try { answer = await askPhala(q.model.id, q.req, deps); }
    catch (e) { await mark(e.asked === false ? 'unasked' : 'host_failed', {why: String(e.message || e).slice(0, 200)}); throw e; }
    // Ready to settle (Codex b34b769): the order is marked 'settling' with everything a later read-back needs (the receipt
    // facts, the host's usage and the budget it books, the receiver the payment was signed to, and the block to search
    // from) before x402Charge settles. Only a 'settling' or 'check' order is ever read back from chain, and a payment can
    // be ready to settle on one order only; if this write fails, nothing settles.
    const u = answer.answer.usage || {};
    const billed = Number.isSafeInteger(u.prompt_tokens) && Number.isSafeInteger(u.completion_tokens) && u.prompt_tokens >= 0 && u.completion_tokens >= 0
      ? costMicroOf(rate, u.prompt_tokens, u.completion_tokens) : null;
    let timer;
    const block = deps.rpc ? await Promise.race([deps.rpc('eth_blockNumber', []), new Promise(r => { timer = setTimeout(() => r(null), 5000); })])
      .then(b => /^0x[0-9a-f]+$/i.test(String(b || '')) ? Number(BigInt(b)) : null, () => null).finally(() => clearTimeout(timer)) : null;
    const facts = JSON.stringify({receipt: answer.facts.receipt, servedAt: answer.facts.servedAt, keyset: answer.facts.keyset, session: answer.facts.session,
      usage: billed == null ? null : {prompt: u.prompt_tokens, completion: u.completion_tokens, micro: Number(billed)}, payTo: lower(q.payTo)});
    let ready = null;
    try { ready = await deps.db.prepare("UPDATE njc_cat_market_orders SET status='settling', quote=?, relay_block=?, cost_micro=? WHERE id=? AND status='filling'")
      .bind(facts, block, Number(billed != null && billed > q.costMicro ? billed : q.costMicro), order.id).run(); } catch { ready = null; }
    if (!ready?.meta?.changes) {
      await mark('host_failed', {why: 'the order could not be made ready to settle (its payment may belong to another order)'});
      throw fail('The answer was made but this order could not be made ready to settle. You were not charged.', 503, {code: 'not_settled'});
    }
    made = answer;
    return made;
  };
  let charged;
  try { charged = await deps.charge(terms, work); }
  catch (e) {
    // x402Charge settles only after the work returned an answer, so without one nothing was settled (the order keeps the
    // status the work gave it).
    if (!made) throw fail('The payment could not be completed just now. Nothing was charged; try again.', 503);
    // With one, the settlement came back unclear: the order stays counted for checking, and the buyer gets the answer it
    // signed for rather than paying twice for it. Its payment identity is on the row, so textStatus reads it back from chain.
    await mark('check', {why: String(e.message || e).slice(0, 200)});
    return {charged: null, body: answerOf(q, order, made, `unconfirmed: the payment's settlement could not be confirmed; nothing more will be charged for this order (read it: GET /cat/${q.cat}/v1/chat/completions/${order.id})`, null)};
  }
  if (charged instanceof Response) {
    // Not settled: an answer that was made stays counted, and its payer is refused for the day. A request that may have
    // reached the host stays counted; only one that never left gives its reservation back.
    if (made) await mark('spent', {why: 'the answer was made; the payment did not settle'});
    else if (reserved && !asked) await deps.db.prepare("UPDATE njc_cat_market_orders SET status='unpaid', done_at=? WHERE id=? AND status='filling'").bind(sec(deps.clock()), order.id).run().catch(() => null);
    return {response: charged};
  }
  const tx = String(charged?.st?.transaction || '').toLowerCase(), now = sec(deps.clock());
  // cost_micro is the City's budget for the order (the quote, or the host's usage at the fill's rate when that is higher);
  // the usage itself is kept with the receipt facts (Codex dfa9b47: never reported as paid to the host). Both were stored
  // when the order became ready to settle. Paid either way: a booking that fails is retried once and never turns a paid
  // answer into an error (the 'settling' row keeps its payment identity for the chain read-back).
  for (let i = 0; i < 2; i++) {
    try { await bookFilled(deps.db, {id: order.id, cat: q.cat, payee: q.payee, feeMicro: q.feeMicro, tx, now}); break; }
    catch { if (i) console.warn('verified lane: ledger write failed for ' + order.id); }
  }
  return {charged, body: answerOf(q, order, made, 'settled', tx)};
}
// An order's state: the read a buyer makes before deciding whether to pay again. An order whose settlement is unknown
// ('check', or 'filling' left by a request that stopped) is read back from chain by its payment identity (Codex dfa9b47):
// the payer's EIP-3009 authorization (AuthorizationUsed(payer, nonce) on USDG, then that transaction's transfer of exactly
// the price to the City). Found, the order is booked filled and its fee owed to the Cat's payee, once.
export async function textStatus(cat, orderId, deps) {
  cat = catOf(cat);
  if (!ORDER.test(String(orderId || ''))) throw fail('order is mo_ and 24 hex characters.', 400);
  await marketTables(deps.db);
  const SELECT = 'SELECT id,cat,market,lane,payer,model,status,fee_micro,price_micro,pay_tx,nonce,quote,relay_block,at,done_at FROM njc_cat_market_orders WHERE id=?';
  let row = await deps.db.prepare(SELECT).bind(orderId).first();
  if (!row || row.market !== 'cat:' + cat || row.lane !== 'verified') throw fail(`No model-text order ${orderId} here.`, 404);
  // Only an order that was made ready to settle is read back (Codex b34b769), against the receiver its payment was signed
  // to, from the block it was ready in.
  let facts = null; try { facts = JSON.parse(row.quote || 'null'); } catch { facts = null; }
  if ((row.status === 'check' || row.status === 'settling') && row.nonce && deps.rpc && ADDR.test(String(facts?.payTo || ''))) {
    const rpcB = calls => Promise.all(calls.map(([m, p]) => deps.rpc(m, p)));
    const auth = {payer: row.payer, to: lower(facts.payTo), amount: BigInt(row.price_micro), nonce: row.nonce};
    const from = Number(row.relay_block);
    const range = Number.isSafeInteger(from) && from > 0 ? {fromBlock: '0x' + Math.max(0, from - 200).toString(16), toBlock: '0x' + (from + 20_000).toString(16)} : undefined;
    const found = await payTxByNonce(row.payer, row.nonce, rpcB, range).catch(() => null);
    if (found && await exactAuthorizationPayment(found, auth, rpcB).catch(() => false)) {
      await bookFilled(deps.db, {id: row.id, cat, payee: payeeOf(cat), feeMicro: row.fee_micro, tx: lower(found), now: sec(deps.clock())});
      row = await deps.db.prepare(SELECT).bind(orderId).first();
    }
  }
  const charged = row.status === 'filled' ? 'yes' : ['check', 'settling', 'filling'].includes(row.status) ? 'unknown' : 'no';
  const notes = {filled: 'Paid and answered.', check: 'The payment\'s settlement could not be confirmed yet; nothing more will be charged for this order. Read it again later.',
    filling: 'This order is still being filled, or stopped before its answer was ready; nothing more will be charged for it.',
    settling: 'The answer was made and the payment is settling; nothing more will be charged for this order. Read it again shortly.', spent: 'The answer was made but the payment did not settle: not charged.',
    host_failed: 'The model host failed this order: not charged.', unasked: 'The model was not asked: not charged.', unpaid: 'The payment did not settle: not charged.'};
  return {schema: SCHEMA, market: row.market, order: row.id, kind: 'chat', model: row.model, status: row.status, charged, price: usdg(row.price_micro), payTx: row.pay_tx || null,
    ...(notes[row.status] ? {note: notes[row.status]} : {})};
}

// ---- what a Cat sells, and a quote for any kind -----------------------------------------------------------------------------
export async function catModels(cat, deps) {
  cat = catOf(cat);
  const fee = await feeOf(cat, deps);
  let mediaDown = false;   // Texel's list unread: say so, never an empty list that reads as "no models" (12-29)
  const media = fee ? await mediaCatalog(deps, {strict: true}).catch(() => { mediaDown = true; return []; }) : [];
  const text = fee ? await textList(cat, deps) : [];
  const kinds = kindsOf(fee, fee ? await seatedNow(cat, deps) : false, text.length > 0);
  return {object: 'list', data: [...text, ...media], njc: {schema: SCHEMA, cat, open: !!fee, ...(fee ? {feePct: fee.feeBps / 100, lanes: lanesOf(kinds, {cat, city: deps.cityPayTo})} : {}),
    ...(mediaDown ? {media: 'Texel (the maker) can\'t be reached right now, so its image, video and voice models aren\'t listed. Try again shortly.', mediaCode: TEXEL_DOWN_CODE} : {}),
    payTo: payeeOf(cat), kinds, ...(kinds.includes('gpu') ? {gpu: `GPU hours: compute_quote, then compute_job with viaCat ${cat}.`} : {})}};
}
// What a market sells right now: images, video and voice once open; GPU hours only for a Cat seated on the Compute Desk
// now (Codex b7479b4: never advertise what an order would be refused for).
// Model text ('chat') only while the verified lane is live and the Cat isn't in privacy mode (which refuses it).
export const kindsOf = (fee, seated = false, text = false) => !fee ? [] : [...(text ? ['chat'] : []), 'image', 'video', 'voice', ...(seated ? ['gpu'] : [])];
const seatedNow = async (cat, deps) => !!(deps.seatFor && await deps.seatFor(cat).catch(() => null));
// Each lane names where its payment goes (Codex dfa9b47): text to the City (which pays the host), media fees to the Cat's
// payee; GPU hours are paid per the Compute Desk's quote.
export const lanesOf = (kinds, {cat, city} = {}) => [...(kinds.includes('chat') ? [{kinds: ['chat'], ...SPLIT.verified, ...(city ? {payTo: city} : {})}] : []),
  {kinds: kinds.filter(k => MEDIA[k]), ...SPLIT.direct, ...(cat ? {payTo: payeeOf(cat)} : {})}, ...(kinds.includes('gpu') ? [{kinds: ['gpu'], ...SPLIT.gpu}] : [])];
export {tierFor};
// Model text isn't sold yet (the follow-up needs a funded seller): asked for, it answers this, never a payment.
export const NO_TEXT = () => fail('No live source sells model text through Jazz.Bot yet. Nothing was charged.', 503, {code: 'no_live_source'});
export async function catQuote(cat, a = {}, deps) {
  cat = catOf(cat);
  const kind = String(a.kind || 'image');
  if (kind === 'chat') return textEstimate(cat, payerOf(a.payer), deps);
  if (!KINDS.includes(kind)) throw fail('kind is image, video, voice or gpu.');
  const payer = payerOf(a.payer);
  if (kind === 'gpu') {
    const seat = deps.seatFor ? await deps.seatFor(cat).catch(() => null) : null;
    return {schema: SCHEMA, cat, kind, seated: !!seat, ...(seat ? {markupPct: Number(seat.markup_bps) / 100} : {}),
      how: seat ? `Price GPU hours with compute_quote (kind gpu_hours), then book with compute_job and viaCat ${cat}: you pay the venue directly, the Cat's markup to its wallet, and 0.5% to the $JAZZ buyback.`
        : `JazzCat #${cat} isn't seated on the Compute Desk yet; its holder seats it with compute_seat. Members (a JazzCat, or 1,000,000 $JAZZ staked) book at cost with compute_job.`};
  }
  // Media: the listed price less the source's 30% x402 terms; the exact price comes with the signed quote (POST /cat/N/v1/media).
  const fee = await feeOf(cat, deps);
  if (!fee) throw fail(`JazzCat #${cat}'s market is closed: its holder hasn't set a fee.`, 404, {code: 'market_closed'});
  const list = await mediaCatalog(deps, {strict: true}), model = String(a.model || MEDIA_DEFAULT[kind]), m = list.find(x => x.id === model && x.kind === kind);
  const ofKind = list.filter(x => x.kind === kind).map(x => x.id);
  if (!ofKind.length) throw fail(texelNone(kind), 503, {code: TEXEL_DOWN_CODE});
  if (!m) throw fail(`model for ${kind} is one of: ${ofKind.join(', ')}.`);
  const cost = BigInt(Math.ceil(m.listUsd * 0.7 * 1e6)), tier = await tierFor(payer, deps), f = feeFor(cost, fee.feeBps, tier.level);
  return {schema: SCHEMA, cat, kind, model, estimate: true, price: {usdg: usdg(cost + f.feeMicro), cost: usdg(cost), fee: usdg(f.feeMicro), feePct: fee.feeBps / 100},
    tier: {name: tier.name, level: tier.level, keepsPctOfFee: TIER_KEEP_BPS[tier.level] / 100}, payTo: payeeOf(cat), split: SPLIT.direct,
    buy: {method: 'POST', path: `/cat/${cat}/v1/media`, body: {kind, model, prompt: '…', payer: payer || '0x… (your wallet)'}, note: 'returns the exact price and the one thing to sign'}};
}

// ---- the board and the totals -------------------------------------------------------------------------------------------------
// Gross is what buyers paid the Cat's payee: the fee (the cost goes from the buyer to the maker). CatPayees splits
// it 90% to the Cat's wallet and 10% to the burn auction when it is flushed (shown here per order, rounded down to the
// auction). Counts cover text, images, video and voice; GPU bookings through a Cat are the Compute Desk's (compute_seat).
const GROSS = 'fee_micro';
export const SCOPE = 'text, images, video and voice orders (GPU bookings through a Cat are counted by the Compute Desk)';
export async function marketRows(deps) {
  await marketTables(deps.db);
  const cfg = deps.config || DEFAULT_CONFIG;
  const signed = (await deps.db.prepare('SELECT cat FROM njc_cat_market_fees WHERE fee_bps>0 ORDER BY at DESC LIMIT 100').all()).results || [];
  // and the Cats put to work with the site's one signature (workFee decides each below)
  const work = (await deps.db.prepare("SELECT cat FROM city_cats WHERE active=1 AND expires>? AND grant_json LIKE '%\"market\":%' ORDER BY created DESC LIMIT 100").bind(sec(deps.clock())).all().catch(() => ({}))).results || [];
  const fees = [...new Map([...signed, ...work].map(r => [Number(r.cat), r])).values()].slice(0, 100);
  const stats = (await deps.db.prepare(`SELECT cat, COUNT(*) n, COALESCE(SUM(${GROSS}),0) gross, COALESCE(SUM((${GROSS}) / 10),0) city, MAX(at) last
    FROM njc_cat_market_orders WHERE status='filled' AND market LIKE 'cat:%' GROUP BY cat`).all()).results || [];
  const by = new Map(stats.map(s => [Number(s.cat), s]));
  const cats = [...new Set([...cfg.houseCats, ...fees.map(f => Number(f.cat))])].slice(0, 100);
  let unread = 0;
  // Chat is advertised only with a sellable model in the host's catalog (Codex dfa9b47), read once per board.
  const live = await verifiedLive(deps).catch(() => false) && (await phalaModels(deps).catch(() => [])).length > 0;
  const rows = (await Promise.all(cats.map(async cat => {
    const fee = await feeOf(cat, deps).catch(() => { unread++; return null; });
    if (!fee) return null;
    const text = live && await privacyOff(cat, deps);
    const s = by.get(cat), kinds = kindsOf(fee, await seatedNow(cat, deps), text), gross = BigInt(s?.gross || 0), city = BigInt(s?.city || 0);
    return {market: `JazzCat #${cat}`, cat, address: `/cat/${cat}/v1`, feePct: fee.feeBps / 100, kinds, lanes: lanesOf(kinds, {cat, city: deps.cityPayTo}), ordersFilled: Number(s?.n || 0),
      usdgGross: usdg(gross), usdgToSeller: usdg(gross - city), usdgToBurnAuction: usdg(city), payTo: payeeOf(cat),
      lastOrderAt: s?.last ? new Date(Number(s.last) * 1000).toISOString() : null};
  }))).filter(Boolean);
  const out = rows.sort((a, b) => b.ordersFilled - a.ordersFilled || a.cat - b.cat);
  if (unread) Object.defineProperty(out, 'partial', {value: true}); // a market that couldn't be read, not a closed one
  return out;
}
export async function orderTotals(db) {
  await marketTables(db);
  const t = await db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(${GROSS}),0) gross,
    COALESCE(SUM(CASE WHEN market LIKE 'name:%' THEN (fee_micro + 9) / 10 ELSE (${GROSS}) / 10 END),0) city,
    COALESCE(SUM(CASE WHEN lane='direct' THEN cost_micro ELSE 0 END),0) direct FROM njc_cat_market_orders WHERE status='filled'`).first();
  const owed = await db.prepare("SELECT COALESCE(SUM(fee_micro),0) s FROM njc_cat_market_payouts WHERE status='owed'").first();
  const gross = BigInt(t?.gross || 0), city = BigInt(t?.city || 0);
  return {scope: SCOPE, ordersFilled: Number(t?.n || 0), usdgGross: usdg(gross), usdgToSellers: usdg(gross - city), usdgToBurnAuction: usdg(city),
    usdgPaidToSources: usdg(t?.direct || 0), usdgFeesOwedByCity: usdg(owed?.s || 0)};
}














