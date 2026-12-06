// Each JazzCat is its own AI and compute market (JWP 12-06; tg/briefs/monday-router.md). Anyone (an agent, an app or a
// person) buys from a Cat's address: model text in the standard chat-request format, images, clips and voice, and GPU
// hours. The Cat fills each order from the cheapest live source that allows resale, prices it at that cost plus the
// holder's fee, and is paid over x402 to its payee (CatPayees: 90% to the Cat's own wallet, 10% to JazzFeeFlow, whose
// auction burns $JAZZ). A buyer's $JAZZ standing cuts the fee only, never the cost.
//
// Who pays the supplier (CatPayees only splits what it is paid; nothing in it pays a supplier back):
//   - "fronted" lanes (model text): the buyer pays cost + fee to the Cat's payee, and the City pays the supplier. That
//     is sound only where the City is the holder (house Cats listed in config). An outside holder's Cat fills fronted
//     orders only under ROUTER_OUTSIDE_FRONT_USDG, which is 0 until JWP decides, so a holder can't buy from their own
//     Cat with the City's money. Every fronted order counts against a per-Cat and a City-wide daily cap.
//   - "direct" lanes (images, clips, voice on Texel): the buyer pays the supplier itself (an EIP-3009 authorization the
//     City relays, as cat_texel does) and pays only the fee to the Cat's payee. No City money, so open to every Cat.
//   - GPU hours: the existing Compute Desk path (compute_job with viaCat), unchanged.
// Outside buyers get the model only: no tools, no City tools, nothing about the holder's setup or preferences, and
// never the holder's own Orbio grant (Orbio's terms (§6) prohibit standalone resale). The default is off: a Cat sells
// only after its holder signs a fee.
import {payeeOf} from './cat-intel.mjs';
import {TIERS} from './tiers.mjs';
import {terms as texelTerms, authSigner, DOMAIN as USDG_DOMAIN, TYPES as AUTH_TYPES, OUTPUTS as TEXEL_OUTPUTS, MODELS as TEXEL_MODELS,
  CREDITS as TEXEL_CREDITS, DEFAULT_MODEL as TEXEL_DEFAULT, CAP_MAX as MEDIA_CAP_MAX, PLAN_S, RELAY_MARGIN_S, payTxByNonce} from './texel.mjs';
import {lint as texelLint} from './vendor/jazzcat/proof.js';
import {checksum} from './vendor/jazzcat/keccak.js';

export const SCHEMA = 'njc-cat-market/v1';
export const KINDS = Object.freeze(['chat', 'image', 'video', 'voice', 'gpu']);
export const MEDIA = Object.freeze({image: 'image', video: 'video', voice: 'voice'}); // market kind -> Texel kind
const MEDIA_DEFAULT = Object.freeze({image: TEXEL_DEFAULT.image, video: TEXEL_DEFAULT.clip, voice: TEXEL_DEFAULT.voice});
// The share of the holder's fee a buyer still pays, by $JAZZ tier (tiers.mjs: none, Member, Player, Bandleader, Headliner).
export const TIER_KEEP_BPS = Object.freeze([10_000, 7_500, 5_000, 2_500, 0]);
export const FEE_BPS_MIN = 100, FEE_BPS_MAX = 10_000;            // a holder's fee: 1% to 100% over the live cost
export const FEE_MIN_MICRO = 1_000n;                             // and at least 0.001 USDG an order, before the tier cut
export const MAX_TOKENS_CAP = 2_048, MAX_TOKENS_DEFAULT = 512;    // every chat order is priced at its max_tokens
// Input is priced at its UTF-8 byte count (Codex b7479b4): a byte-level tokenizer never makes more tokens than bytes, so
// that is an upper bound on what a seller can bill, plus each message's framing and the chat template's margin.
export const MAX_INPUT_BYTES = 24_000, MAX_MESSAGES = 64, MESSAGE_OVERHEAD = 8, TEMPLATE_MARGIN = 16;
export const SIGN_WINDOW_S = 900, PAYER_QUOTES = 10, CITY_QUOTES = 300; // unpaid media quotes in 10 minutes
// What the 90/10 applies to on each lane (laptop 12-06: the quote and /routers say it exactly).
export const SPLIT = Object.freeze({
  fronted: {lane: 'fronted', appliesTo: 'the whole price (cost + fee)', catWallet: '90% of the price', jazzBurnAuction: '10% of the price', source: 'paid by the City'},
  direct: {lane: 'direct', appliesTo: 'the fee only', catWallet: '90% of the fee', jazzBurnAuction: '10% of the fee', source: 'the cost goes from your wallet to the source'},
  gpu: {lane: 'gpu', appliesTo: 'the Cat\'s markup', catWallet: 'the markup, straight to the Cat\'s wallet', jazzBurnAuction: '0.5% of the venue price to the $JAZZ buyback', source: 'you pay the venue directly'}});
// Laptop 12-06 (JWP's gates): house Cats fronted up to 5 USDG a day each and 20 USDG a day City-wide; outside holders' Cats
// are never fronted (0) until JWP says otherwise. Model text is dark until ROUTER_CHAT = on (the AntSeed buyer wallet funded).
export const DEFAULT_CONFIG = Object.freeze({houseCats: [], houseFeeBps: 0, catDailyMicro: 5_000_000n, cityDailyMicro: 20_000_000n, outsideFrontMicro: 0n, chatOn: false});
// The box fills model-text orders: the City's AntSeed gateway listens on the box only, so the box pulls queued orders from
// D1, asks the gateway, and writes the answer back (router-box.mjs). No public hostname. The Worker offers model text only
// while the box has checked in within BOX_FRESH_S, and waits up to BOX_WAIT_MS for an answer.
export const BOX_FRESH_S = 120, BOX_WAIT_MS = 75_000, BOX_POLL_MS = 400;
const ANTSEED_MARKET = 'https://antscan.co/api/marketplace?limit=5000';
const ADDR = /^0x[0-9a-fA-F]{40}$/, SIG = /^0x[0-9a-fA-F]{130}$/, ORDER = /^mo_[0-9a-f]{24}$/, OUTPUT_ID = /^[a-z]{3}_[A-Za-z0-9_-]{6,80}$/;
const lower = a => String(a || '').toLowerCase();
const sec = ms => Math.floor(ms / 1000);
const ceilDiv = (a, b) => (a + b - 1n) / b;
export const usdg = micro => { const n = BigInt(micro); return `${n / 1_000_000n}.${String(n % 1_000_000n).padStart(6, '0')}`; };
const fail = (message, status = 400, extra = {}) => Object.assign(new Error(message), {status}, extra);
const newId = () => 'mo_' + [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('');
const dayOf = s => new Date(s * 1000).toISOString().slice(0, 10);

// ---- config (wrangler vars; strings) ---------------------------------------------------------------------------------------
const microOf = (v, d) => { if (v == null || v === '') return d; const n = Number(v); return Number.isFinite(n) && n >= 0 ? BigInt(Math.round(n * 1e6)) : d; };
export function marketConfig(env = {}) {
  const houseCats = String(env.ROUTER_HOUSE_CATS || '').split(',').map(s => Number(s.trim())).filter(n => Number.isInteger(n) && n >= 1 && n <= 5678);
  const fee = Number(env.ROUTER_HOUSE_FEE_BPS);
  return {houseCats, houseFeeBps: Number.isInteger(fee) && fee >= FEE_BPS_MIN && fee <= FEE_BPS_MAX ? fee : 0,
    catDailyMicro: microOf(env.ROUTER_CAT_DAILY_USDG, DEFAULT_CONFIG.catDailyMicro), cityDailyMicro: microOf(env.ROUTER_CITY_DAILY_USDG, DEFAULT_CONFIG.cityDailyMicro),
    outsideFrontMicro: microOf(env.ROUTER_OUTSIDE_FRONT_USDG, 0n), chatOn: env.ROUTER_CHAT === 'on'};
}

// ---- storage ----------------------------------------------------------------------------------------------------------------
export const FEES_SQL = 'CREATE TABLE IF NOT EXISTS njc_cat_market_fees(cat INTEGER PRIMARY KEY, holder TEXT NOT NULL, fingerprint TEXT NOT NULL, fee_bps INTEGER NOT NULL, signature TEXT NOT NULL, at INTEGER NOT NULL)';
export const ORDERS_SQL = 'CREATE TABLE IF NOT EXISTS njc_cat_market_orders(id TEXT PRIMARY KEY, cat INTEGER NOT NULL, market TEXT NOT NULL, kind TEXT NOT NULL, lane TEXT NOT NULL, ' +
  'payer TEXT, model TEXT, source TEXT, cost_micro INTEGER NOT NULL, fee_micro INTEGER NOT NULL, price_micro INTEGER NOT NULL, tier INTEGER NOT NULL, ' +
  'status TEXT NOT NULL, pay_tx TEXT, supply_tx TEXT, output TEXT, quote TEXT, why TEXT, ctl TEXT, nonce TEXT, claim TEXT, day TEXT NOT NULL, at INTEGER NOT NULL, done_at INTEGER)';
const ORDERS_INDEX = ['CREATE INDEX IF NOT EXISTS njc_cat_market_orders_day ON njc_cat_market_orders(day, lane, status)',
  'CREATE INDEX IF NOT EXISTS njc_cat_market_orders_cat ON njc_cat_market_orders(cat, status)'];
export const BOX_JOBS_SQL = 'CREATE TABLE IF NOT EXISTS njc_router_box_jobs(id TEXT PRIMARY KEY, peer TEXT NOT NULL, model TEXT NOT NULL, request TEXT, ' +
  'status TEXT NOT NULL, answer TEXT, why TEXT, at INTEGER NOT NULL, taken_at INTEGER, done_at INTEGER)';
export const BOX_BEAT_SQL = 'CREATE TABLE IF NOT EXISTS njc_router_box(name TEXT PRIMARY KEY, at INTEGER NOT NULL, info TEXT)';
export async function marketTables(db) { for (const q of [FEES_SQL, ORDERS_SQL, ...ORDERS_INDEX, BOX_JOBS_SQL, BOX_BEAT_SQL]) await db.prepare(q).run(); }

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
  const ctl = await controlNow(cat, deps), at = sec(deps.clock());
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
// The fee a Cat sells at now, or null (closed). House Cats (held by the City) use the City's configured fee.
export async function feeOf(cat, deps) {
  const cfg = deps.config || DEFAULT_CONFIG;
  const ctl = await controlNow(cat, deps);
  if (cfg.houseCats.includes(cat) && deps.isHouse(ctl.holder)) return cfg.houseFeeBps ? {feeBps: cfg.houseFeeBps, by: 'house', house: true, ctl} : null;
  await marketTables(deps.db);
  const row = await deps.db.prepare('SELECT * FROM njc_cat_market_fees WHERE cat=?').bind(cat).first();
  if (!row || !(Number(row.fee_bps) > 0) || lower(row.fingerprint) !== ctl.fingerprint || lower(row.holder) !== ctl.holder) return null;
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
async function tierFor(payer, deps) {
  if (!payer) return {level: 0, name: 'none', by: 'no payer declared (send X-PAYER with your wallet to price at your $JAZZ tier)'};
  const t = await deps.tierOf(payer).catch(() => null);
  const level = Number.isInteger(t?.level) && t.level >= 0 && t.level <= 4 ? t.level : 0;
  return {level, name: tierName(level), by: t ? 'live $JAZZ standing' : 'standing unreadable: priced as none'};
}
export function payerOf(v) { const s = String(v || '').trim(); if (!s) return null; if (!ADDR.test(s)) throw fail('X-PAYER (or payer) is the 0x wallet that will pay.'); return lower(s); }

// ---- the chat request: the model only --------------------------------------------------------------------------------------
// Anything that would reach past the model (tools, functions, a holder's setup) is dropped, not forwarded.
export function chatRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail('Send a JSON chat request: {model, messages}.');
  const model = String(body.model || '').trim();
  if (!model || model.length > 120 || !/^[A-Za-z0-9._:/@+-]+$/.test(model)) throw fail('model names the model (see GET /cat/N/v1/models).');
  if (body.stream === true) throw fail('stream is not offered yet: send stream false (or leave it out).');
  if (body.n != null && Number(body.n) !== 1) throw fail('n is 1.');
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
    return {role, content};
  });
  if (bytes > MAX_INPUT_BYTES) throw fail(`The messages are ${bytes} bytes; an order takes up to ${MAX_INPUT_BYTES}.`, 413);
  const max = body.max_tokens ?? body.max_completion_tokens ?? MAX_TOKENS_DEFAULT;
  if (!Number.isInteger(max) || max < 1 || max > MAX_TOKENS_CAP) throw fail(`max_tokens is 1 to ${MAX_TOKENS_CAP}.`);
  const out = {model, messages, max_tokens: max};
  if (body.temperature != null) { const t = Number(body.temperature); if (!(t >= 0 && t <= 2)) throw fail('temperature is 0 to 2.'); out.temperature = t; }
  if (body.top_p != null) { const p = Number(body.top_p); if (!(p > 0 && p <= 1)) throw fail('top_p is above 0, up to 1.'); out.top_p = p; }
  if (body.stop != null) {
    const s = typeof body.stop === 'string' ? [body.stop] : body.stop;
    if (!Array.isArray(s) || s.length > 4 || s.some(x => typeof x !== 'string' || x.length > 64)) throw fail('stop is up to 4 strings.');
    out.stop = s;
  }
  return {req: out, inputTokens: bytes + MESSAGE_OVERHEAD * messages.length + TEMPLATE_MARGIN};
}

// ---- token supply: AntSeed's open market, through the City's own AntSeed gateway on the box --------------------------------
// Sellers and prices come from AntSeed's public marketplace; the box pins the cheapest paid seller for the model
// (x-antseed-pin-peer), so the price charged is the price that seller asks. A seller at 0 is a free tier gated by stake,
// not a price anyone can buy at: left out.
let marketCache = null;
export const _resetSupply = () => { marketCache = null; };
async function antseedOffers(deps) {
  if (marketCache && deps.clock() - marketCache.at < 60_000) return marketCache.list;
  const r = await deps.fetcher(ANTSEED_MARKET, {signal: AbortSignal.timeout(15000)}).catch(() => null);
  const list = r?.ok ? ((await r.json().catch(() => ({}))).offerings || []) : null;
  if (!Array.isArray(list)) throw fail('The token market did not answer just now. Nothing was charged; try again.', 503);
  const paid = list.filter(o => typeof o?.service === 'string' && /^[0-9a-fA-Fx]{40,42}$/.test(String(o.peerId || '')) &&
    Number(o.inputUsdPerMillion) > 0 && Number(o.outputUsdPerMillion) > 0 && Number(o.inputUsdPerMillion) < 1000 && Number(o.outputUsdPerMillion) < 1000);
  marketCache = {at: deps.clock(), list: paid};
  return paid;
}
export const chatCostMicro = (o, inT, outT) => BigInt(Math.ceil(Number(o.inputUsdPerMillion) * inT + Number(o.outputUsdPerMillion) * outT));
export function chatOpen(cfg) { return !!cfg?.chatOn; }
// Model text is offered only while ROUTER_CHAT is on and the box has checked in recently.
export async function chatLive(deps) {
  const cfg = deps.config || DEFAULT_CONFIG;
  if (!chatOpen(cfg) || !deps.db) return false;
  await marketTables(deps.db);
  const b = await deps.db.prepare("SELECT at FROM njc_router_box WHERE name='antseed'").first().catch(() => null);
  return !!b && sec(deps.clock()) - Number(b.at) <= BOX_FRESH_S;
}
export async function chatModels(deps) {
  if (!(await chatLive(deps))) return [];
  const offers = await antseedOffers(deps).catch(() => []), by = new Map();
  for (const o of offers) { const k = lower(o.service), c = chatCostMicro(o, 1_000_000, 1_000_000); if (!by.has(k) || c < by.get(k).c) by.set(k, {o, c}); }
  return [...by.values()].map(({o}) => ({id: o.service, object: 'model', owned_by: 'open-market', pricing: {inputUsdPerMillion: Number(o.inputUsdPerMillion), outputUsdPerMillion: Number(o.outputUsdPerMillion)}}))
    .sort((a, b) => a.id.localeCompare(b.id)).slice(0, 200);
}
export async function chatSource(model, inT, outT, deps) {
  if (!(await chatLive(deps))) throw fail('No live source sells model text through New Jazz City yet. Nothing was charged.', 503, {code: 'no_live_source'});
  const want = lower(model), offers = await antseedOffers(deps);
  const exact = offers.filter(o => lower(o.service) === want);
  if (!exact.length) throw fail(`No live seller offers ${model} right now. GET /cat/N/v1/models lists what can be bought. Nothing was charged.`, 404, {code: 'model_not_found'});
  const best = exact.map(o => ({o, cost: chatCostMicro(o, inT, outT)})).sort((a, b) => (a.cost < b.cost ? -1 : a.cost > b.cost ? 1 : 0))[0];
  return {source: 'antseed', peer: lower(best.o.peerId).replace(/^0x/, ''), model: best.o.service, costMicro: best.cost < 1n ? 1n : best.cost,
    rate: {inputUsdPerMillion: Number(best.o.inputUsdPerMillion), outputUsdPerMillion: Number(best.o.outputUsdPerMillion)}};
}
// One chat completion from the pinned seller, filled by the box: the order is queued in D1 and the box writes the answer
// back. The request and the answer are deleted once read. Throws when no answer came back (the order is then not charged).
export async function chatFill(src, req, deps, id) {
  const now = sec(deps.clock());
  await marketTables(deps.db);
  await deps.db.prepare("INSERT INTO njc_router_box_jobs(id,peer,model,request,status,at) VALUES (?,?,?,?,'queued',?)")
    .bind(id, src.peer, src.model, JSON.stringify({...req, model: src.model, stream: false}), now).run();
  const wait = deps.boxWaitMs ?? BOX_WAIT_MS, poll = deps.boxPollMs ?? BOX_POLL_MS, sleep = deps.sleep || (ms => new Promise(r => setTimeout(r, ms)));
  let row = null;
  for (let waited = 0; waited <= wait; waited += poll) {
    row = await deps.db.prepare('SELECT status, answer, why FROM njc_router_box_jobs WHERE id=?').bind(id).first();
    if (row && (row.status === 'done' || row.status === 'failed')) break;
    await sleep(poll);
  }
  if (!row || (row.status !== 'done' && row.status !== 'failed')) {
    // Too slow. An order the box never took is expired before the box can take it (no seller was asked: nothing spent);
    // one the box already took may have been paid to the seller, so it stays counted against the day's caps (spent).
    const untaken = await deps.db.prepare("UPDATE njc_router_box_jobs SET status='expired', request=NULL, done_at=? WHERE id=? AND status='queued'").bind(sec(deps.clock()), id).run();
    if (!untaken?.meta?.changes) await deps.db.prepare("UPDATE njc_router_box_jobs SET status='expired', request=NULL, done_at=? WHERE id=? AND status='taken'").bind(sec(deps.clock()), id).run();
    throw fail('The seller did not answer in time. Nothing was charged; try again.', 504, {spent: !untaken?.meta?.changes});
  }
  await deps.db.prepare('UPDATE njc_router_box_jobs SET request=NULL, answer=NULL WHERE id=?').bind(id).run();
  let j = null; try { j = JSON.parse(row.answer || 'null'); } catch {}
  const text = j?.choices?.[0]?.message?.content;
  // The box asked the seller either way (done, or failed after asking): the order counts as spent.
  if (row.status !== 'done' || typeof text !== 'string') throw fail(`The seller did not answer${row.why ? ` (${String(row.why).slice(0, 120)})` : ''}. Nothing was charged; try again.`, 502, {spent: true});
  return {id: typeof j.id === 'string' ? j.id.slice(0, 80) : null, choices: [{index: 0, message: {role: 'assistant', content: text}, finish_reason: j.choices[0].finish_reason || 'stop'}],
    usage: j.usage && typeof j.usage === 'object' ? {prompt_tokens: Number(j.usage.prompt_tokens) || 0, completion_tokens: Number(j.usage.completion_tokens) || 0, total_tokens: Number(j.usage.total_tokens) || 0} : null};
}

// ---- who fronts a model-text order, and the daily caps -------------------------------------------------------------------
// Statuses that count against the caps: reserved, filled, unclear, and spent (the seller was asked but the buyer's payment
// didn't settle). Only an order no seller was asked for gives its reservation back.
const COUNTED = "'filling','filled','check','spent'";
export function frontCap(fee, cfg) {
  if (fee.house) return {cat: cfg.catDailyMicro, city: cfg.cityDailyMicro};
  const out = cfg.outsideFrontMicro < cfg.catDailyMicro ? cfg.outsideFrontMicro : cfg.catDailyMicro;
  return out > 0n ? {cat: out, city: cfg.cityDailyMicro} : null;
}
// The order row is the reservation: inserted only when the Cat's and the City's fronted cost today stay within their caps.
export async function reserveFronted(db, o, cap) {
  const live = `lane='fronted' AND day=? AND status IN (${COUNTED})`;
  const r = await db.prepare(`INSERT INTO njc_cat_market_orders(id,cat,market,kind,lane,payer,model,source,cost_micro,fee_micro,price_micro,tier,status,day,at)
    SELECT ?,?,'cat:'||?,?,?,?,?,?,?,?,?,?,'filling',?,? WHERE
      (SELECT COALESCE(SUM(cost_micro),0) FROM njc_cat_market_orders WHERE cat=? AND ${live}) + ? <= ? AND
      (SELECT COALESCE(SUM(cost_micro),0) FROM njc_cat_market_orders WHERE ${live}) + ? <= ?`)
    .bind(o.id, o.cat, o.cat, o.kind, 'fronted', o.payer, o.model, o.source, Number(o.cost), Number(o.fee), Number(o.price), o.tier, o.day, o.at,
      o.cat, o.day, Number(o.cost), Number(cap.cat), o.day, Number(o.cost), Number(cap.city)).run();
  return !!r?.meta?.changes;
}
async function frontedToday(db, cat, day) {
  const live = `lane='fronted' AND day=? AND status IN (${COUNTED})`;
  const [c, a] = await Promise.all([db.prepare(`SELECT COALESCE(SUM(cost_micro),0) s FROM njc_cat_market_orders WHERE cat=? AND ${live}`).bind(cat, day).first(),
    db.prepare(`SELECT COALESCE(SUM(cost_micro),0) s FROM njc_cat_market_orders WHERE ${live}`).bind(day).first()]);
  return {cat: BigInt(c?.s || 0), city: BigInt(a?.s || 0)};
}

// ---- a model-text order: the price, then the 402 or the fill ----------------------------------------------------------------
// deps.charge({micro, payTo, description, exactPayer}, work) is x402Charge: a Response (the 402 offer or an error), or
// {st, paidTo, network, result} once the payment verified, the work ran and the payment settled.
export async function chatQuote(cat, body, payer, deps) {
  cat = catOf(cat);
  const cfg = deps.config || DEFAULT_CONFIG;
  const {req, inputTokens} = chatRequest(body);
  const fee = await feeOf(cat, deps);
  if (!fee) throw fail(`JazzCat #${cat}'s market is closed: its holder hasn't set a fee. Nothing was charged.`, 404, {code: 'market_closed'});
  const cap = frontCap(fee, cfg);
  if (!cap) throw fail(`JazzCat #${cat} doesn't sell model text yet: it sells images, clips, voice and GPU hours (GET /cat/${cat}/v1/quote). Nothing was charged.`, 503, {code: 'no_live_source'});
  const src = await chatSource(req.model, inputTokens, req.max_tokens, deps);
  const day = dayOf(sec(deps.clock())), used = await (async () => { await marketTables(deps.db); return frontedToday(deps.db, cat, day); })();
  if (used.cat + src.costMicro > cap.cat || used.city + src.costMicro > cap.city)
    throw fail(`JazzCat #${cat} has filled its model-text orders for today. Try again after midnight UTC. Nothing was charged.`, 429, {code: 'daily_cap'});
  const tier = await tierFor(payer, deps), f = feeFor(src.costMicro, fee.feeBps, tier.level);
  return {cat, req, inputTokens, src, fee, tier, day, cap, costMicro: src.costMicro, feeMicro: f.feeMicro, fullFeeMicro: f.fullMicro, priceMicro: src.costMicro + f.feeMicro,
    payTo: payeeOf(cat), payer};
}
export const describeChat = q => `JazzCat #${q.cat} sells ${q.src.model}: up to ${q.req.max_tokens} tokens out, priced at that cap, and the input priced at its byte count. ` +
  `${usdg(q.priceMicro)} USDG = ${usdg(q.costMicro)} live cost + ${usdg(q.feeMicro)} fee (${q.tier.name} tier). The whole price is paid to the Cat's payee: 90% of it to the Cat's wallet, 10% to the $JAZZ burn auction; the City pays the seller. Charged only when the answer comes back.`;
export function quoteView(q) {
  return {schema: SCHEMA, cat: q.cat, kind: 'chat', model: q.src.model, maxTokens: q.req.max_tokens, inputTokensPriced: q.inputTokens,
    price: {usdg: usdg(q.priceMicro), cost: usdg(q.costMicro), fee: usdg(q.feeMicro), feeBeforeTier: usdg(q.fullFeeMicro), feePct: q.fee.feeBps / 100},
    tier: {name: q.tier.name, level: q.tier.level, keepsPctOfFee: TIER_KEEP_BPS[q.tier.level] / 100, by: q.tier.by},
    source: {market: 'open token market', rate: q.src.rate, note: 'the cheapest live seller of this model; the City pays the seller'},
    payTo: q.payTo, split: SPLIT.fronted, ...(q.payer ? {boundTo: q.payer} : {}),
    buy: {method: 'POST', path: `/cat/${q.cat}/v1/chat/completions`, headers: q.payer ? {'X-PAYER': q.payer} : {}, pay: 'x402: USDG on Robinhood Chain, the exact amount, to payTo'}};
}
export async function chatOrder(cat, body, payer, deps) {
  const q = await chatQuote(cat, body, payer, deps);
  const description = describeChat(q);
  if (!deps.paying) return {response: await deps.charge({micro: q.priceMicro, payTo: q.payTo, description, exactPayer: q.payer}, null)};
  const order = {id: newId(), cat: q.cat, kind: 'chat', payer: q.payer, model: q.src.model, source: 'antseed:' + q.src.peer, cost: q.costMicro, fee: q.feeMicro,
    price: q.priceMicro, tier: q.tier.level, day: q.day, at: sec(deps.clock())};
  if (!(await reserveFronted(deps.db, order, q.cap)))
    throw fail(`JazzCat #${q.cat} has filled its model-text orders for today. Try again after midnight UTC. Nothing was charged.`, 429, {code: 'daily_cap'});
  const mark = (status, extra = {}) => { const keys = Object.keys(extra);
    return deps.db.prepare(`UPDATE njc_cat_market_orders SET status=?, done_at=?${keys.map(k => `, ${k}=?`).join('')} WHERE id=?`).bind(status, sec(deps.clock()), ...keys.map(k => extra[k]), order.id).run().catch(() => null); };
  let charged, spent = false, made = null;
  const work = async () => { try { made = await chatFill(q.src, q.req, deps, order.id); spent = true; return made; } catch (e) { if (e.spent) spent = true; throw e; } };
  const answer = (r, settlement, tx) => ({id: 'chatcmpl-' + order.id.slice(3), object: 'chat.completion', created: order.at, model: q.src.model, choices: r.choices, usage: r.usage,
    njc: {order: order.id, cat: q.cat, paid: usdg(q.priceMicro), cost: usdg(q.costMicro), fee: usdg(q.feeMicro), tier: q.tier.name, payTo: q.payTo, tx: tx || null, settlement}});
  try {
    charged = await deps.charge({micro: q.priceMicro, payTo: q.payTo, description, exactPayer: q.payer}, work);
  } catch (e) {
    // The answer was made, but the settlement came back unclear: the order is kept (and counted) for checking, and the
    // buyer gets the answer it signed for rather than paying twice for it.
    await mark('check', {why: String(e.message || e).slice(0, 200)});
    if (made) return {charged: null, body: answer(made, 'unconfirmed: the payment\'s settlement could not be confirmed; nothing more will be charged for this order', null)};
    throw fail('The payment\'s settlement could not be confirmed. Nothing more will be charged for it; check order ' + order.id + '.', 502, {order: order.id});
  }
  // No settlement: the reservation goes back only if no seller was asked.
  if (charged instanceof Response) { await mark(spent ? 'spent' : charged.status === 402 ? 'unpaid' : 'failed'); return {response: charged}; }
  const tx = String(charged?.st?.transaction || '').toLowerCase();
  await mark('filled', {pay_tx: tx || null});
  return {charged, body: answer(charged.result, 'settled', tx)};
}

// ---- images, clips, voice: Texel, paid by the buyer directly (EIP-3009, relayed) plus the fee to the seller -----------------
let texelModels = null;
export const _resetTexel = () => { texelModels = null; };
async function mediaModels(deps) {
  if (texelModels && deps.clock() - texelModels.at < 3600e3) return texelModels.list;
  const r = await deps.fetcher(TEXEL_MODELS, {signal: AbortSignal.timeout(15000)}).catch(() => null);
  const list = r?.ok ? (await r.json().catch(() => null))?.data : null;
  if (!Array.isArray(list) || !list.length) throw fail('The media source did not list its models just now. Nothing was quoted; try again.', 503);
  texelModels = {at: deps.clock(), list}; return list;
}
export async function mediaCatalog(deps) {
  const list = await mediaModels(deps).catch(() => []);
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
  if (!m || m.kind !== MEDIA[kind] || m.listed === false) throw fail(`model for ${kind} is one of: ${list.filter(x => x.kind === MEDIA[kind] && x.listed !== false).map(x => x.id).join(', ')}.`);
  const prompt = typeof a.prompt === 'string' ? a.prompt.trim().slice(0, 2000) : '';
  if (!prompt) throw fail(kind === 'voice' ? 'prompt is the words to say.' : 'prompt says what to make.');
  const body = {model, prompt, ...(a.seconds != null ? {seconds: Number(a.seconds)} : {}), ...(a.aspectRatio ? {aspectRatio: String(a.aspectRatio)} : {}),
    ...(a.width != null ? {width: Number(a.width)} : {}), ...(a.height != null ? {height: Number(a.height)} : {})};
  const checked = await texelLint(body, {models: list});
  if (!checked.ok) throw fail('The source would not make this as asked: ' + checked.problems.join(' '));
  // Unpaid quotes are capped before the source is asked (as cat_texel caps them): per payer and City-wide, 10 minutes.
  await marketTables(deps.db);
  const since = sec(deps.clock()) - 600;
  const mine = await deps.db.prepare("SELECT COUNT(*) n FROM njc_cat_market_orders WHERE lane='direct' AND status='quoted' AND payer=? AND at>?").bind(payer, since).first();
  if (Number(mine?.n || 0) >= PAYER_QUOTES) throw fail(`This wallet already has ${PAYER_QUOTES} unpaid media quotes from the last 10 minutes. Sign one of them or wait.`, 429);
  const all = await deps.db.prepare("SELECT COUNT(*) n FROM njc_cat_market_orders WHERE lane='direct' AND status='quoted' AND at>?").bind(since).first();
  if (Number(all?.n || 0) >= CITY_QUOTES) throw fail('The markets have too many unpaid media quotes right now. Try again in a few minutes.', 429);
  const res = await deps.fetcher(TEXEL_OUTPUTS, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body), signal: AbortSignal.timeout(20000)}).catch(() => null);
  if (!res) throw fail('The media source did not answer. Nothing was quoted; try again.', 503);
  if (res.status !== 402) throw fail(`The media source answered ${res.status} instead of a price. Nothing was quoted.`, 502);
  const t = texelTerms(res.headers.get('payment-required'));
  if (t.amount > MEDIA_CAP_MAX) throw fail(`This costs ${usdg(t.amount)} USDG at the source, over the ${usdg(MEDIA_CAP_MAX)} USDG an order. Ask for less.`, 402);
  const now = sec(deps.clock()), auth = {from: checksum(payer), to: checksum(TEXEL_CREDITS), value: String(t.amount), validAfter: String(now - 60), validBefore: String(now + PLAN_S),
    nonce: '0x' + [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join('')};
  return {kind, model, payer, body, t, auth, now};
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
  await deps.db.prepare('INSERT INTO njc_cat_market_orders(id,cat,market,kind,lane,payer,model,source,cost_micro,fee_micro,price_micro,tier,status,quote,ctl,nonce,day,at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id, cat, market, mt.kind, 'direct', mt.payer, mt.model, 'texel', Number(mt.t.amount), Number(feeMicro), Number(mt.t.amount + feeMicro), tier, 'quoted',
      JSON.stringify({body: mt.body, required: mt.t.required, accepted: mt.t.accepted, auth: mt.auth, ...extra}), lower(ctl), lower(mt.auth.nonce), dayOf(mt.now), mt.now).run();
  return id;
}
export async function mediaQuote(cat, a, deps) {
  cat = catOf(cat);
  const fee = await feeOf(cat, deps);
  if (!fee) throw fail(`JazzCat #${cat}'s market is closed: its holder hasn't set a fee. Nothing was quoted.`, 404, {code: 'market_closed'});
  const mt = await mediaTerms(a, deps), tier = await tierFor(mt.payer, deps), f = feeFor(mt.t.amount, fee.feeBps, tier.level);
  const id = await saveMediaOrder(deps, {cat, market: 'cat:' + cat, mt, feeMicro: f.feeMicro, tier: tier.level, ctl: fee.ctl.fingerprint});
  return {schema: SCHEMA, cat, kind: mt.kind, model: mt.model, order: id, status: 'quoted',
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
  if (row.status === 'fee_due') return {row, q: null, feeDue: true};
  if (row.status !== 'quoted') return {done: await orderStatus(market, orderId, deps)};
  const q = JSON.parse(row.quote), now = sec(deps.clock());
  if (now > Number(q.auth.validBefore) - RELAY_MARGIN_S) {
    await deps.db.prepare("UPDATE njc_cat_market_orders SET status='expired', quote=NULL, done_at=? WHERE id=? AND status='quoted'").bind(now, orderId).run();
    throw fail('This quote expired before it came back signed. Nothing was paid; ask again.', 410);
  }
  if (!SIG.test(String(signature || '')) || authSigner(q.auth, signature) !== lower(row.payer)) throw fail(`That signature is not ${row.payer}'s over this order's authorization (sign the typedData exactly as returned). Nothing was paid.`, 401);
  return {row, q};
}
// Relay the buyer's own authorization to the source, under this request's claim on the order. The source answering 402
// is a refusal (nothing settled: failed). Anything else without an output is unknown: the payment may have settled, so the
// order keeps its authorization nonce and the status read looks the payment up on chain. Never reported as refused.
export async function relayMedia(row, q, signature, deps, claim) {
  const claimed = await deps.db.prepare("UPDATE njc_cat_market_orders SET status='paying', claim=? WHERE id=? AND status='quoted'").bind(claim, row.id).run();
  if (!claimed?.meta?.changes) throw fail('This order is already being paid.', 409);
  const header = btoa(JSON.stringify({x402Version: 2, resource: q.required.resource, accepted: q.accepted, payload: {signature, authorization: q.auth}}));
  const res = await deps.fetcher(TEXEL_OUTPUTS, {method: 'POST', headers: {'content-type': 'application/json', 'PAYMENT-SIGNATURE': header}, body: JSON.stringify(q.body), signal: AbortSignal.timeout(60000)}).catch(() => null);
  let st = null; try { const pr = res?.headers.get('payment-response'); st = pr ? JSON.parse(atob(pr)) : null; } catch {}
  const answer = res ? await res.json().catch(() => ({})) : {};
  const output = [answer.id, answer.data?.id, answer.output?.id].find(x => OUTPUT_ID.test(String(x || ''))) || null;
  const supplyTx = /^0x[0-9a-fA-F]{64}$/.test(String(st?.transaction || '')) ? lower(st.transaction) : null;
  const done = sec(deps.clock());
  if (res?.status === 402 && !supplyTx) {
    await deps.db.prepare("UPDATE njc_cat_market_orders SET status='failed', quote=NULL, why=?, done_at=? WHERE id=? AND claim=?").bind('the source refused the payment', done, row.id, claim).run();
    throw fail('The media source refused the payment, so nothing was paid and the fee was not charged. Ask again for a new quote.', 502);
  }
  if (!res || res.status >= 300 || !output) {
    await deps.db.prepare("UPDATE njc_cat_market_orders SET status='unknown', quote=NULL, supply_tx=?, why=?, done_at=? WHERE id=? AND claim=?")
      .bind(supplyTx, `the source answered ${res?.status ?? 'nothing'} without an output`, done, row.id, claim).run();
    throw fail(`The media source didn't confirm the order (${res?.status ?? 'no answer'}). The fee was not charged. Your own payment to the source may still have settled: read this order (GET /…/v1/media/${row.id}) before ordering again.`, 502);
  }
  await deps.db.prepare('UPDATE njc_cat_market_orders SET supply_tx=?, output=?, quote=NULL WHERE id=? AND claim=?').bind(supplyTx, output, row.id, claim).run();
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
  if (!feeDue) { const fee = await feeOf(cat, deps); if (!fee || fee.ctl.fingerprint !== lower(row.ctl)) throw fail(`JazzCat #${cat}'s market changed after this quote. Nothing was paid; ask again.`, 409); }
  let ranHere = false, charged = null;
  const work = feeDue ? async () => ({output: row.output, supplyTx: row.supply_tx}) : async () => { ranHere = true; return relayMedia(row, q, signature, deps, claim); };
  // Only this request's own claim moves the order on (two requests racing on one quote never undo each other).
  const mine = feeDue ? "status='fee_due'" : 'claim=?', mineArgs = feeDue ? [] : [claim];
  if (feeMicro > 0n) {
    const description = `JazzCat #${cat}'s fee on one ${row.kind} (${row.model}): ${usdg(feeMicro)} USDG to the Cat's payee (90% of the fee to its wallet, 10% to the $JAZZ burn auction). The source is paid from your own wallet; this fee settles only after the source accepts the order.`;
    if (!deps.paying) return {response: await deps.charge({micro: feeMicro, payTo, description, exactPayer: row.payer}, null)};
    try { charged = await deps.charge({micro: feeMicro, payTo, description, exactPayer: row.payer}, work); }
    catch (e) {
      // Unclear settlement after the source took the order: checked by hand; the output is shown (the fee may have settled).
      if (feeDue || ranHere) await deps.db.prepare(`UPDATE njc_cat_market_orders SET status='check', why=?, done_at=? WHERE id=? AND ${mine}`).bind(String(e.message || e).slice(0, 200), sec(deps.clock()), row.id, ...mineArgs).run();
      throw fail('The source took the order, but the fee\'s settlement could not be confirmed. Nothing more will be charged; read order ' + row.id + '.', 502);
    }
    if (charged instanceof Response) {
      // The fee didn't settle. If this request's relay made the output, the fee is due: the output is held back until a
      // fee-only payment on the same order settles. A rejection before any relay leaves the order as it was.
      if (ranHere) await deps.db.prepare(`UPDATE njc_cat_market_orders SET status='fee_due', done_at=? WHERE id=? AND claim=? AND status='paying' AND output IS NOT NULL`).bind(sec(deps.clock()), row.id, claim).run();
      return {response: charged};
    }
  } else if (!feeDue) await work();
  const tx = String(charged?.st?.transaction || '').toLowerCase() || null;
  await deps.db.prepare(`UPDATE njc_cat_market_orders SET status='filled', pay_tx=?, done_at=? WHERE id=? AND ${mine}`).bind(tx, sec(deps.clock()), row.id, ...mineArgs).run();
  return {charged, body: {...(await orderStatus('cat:' + cat, row.id, deps)), feeTx: tx}};
}
// An order's status. A fee still due holds the output back. An unknown supply payment is looked up on chain by the
// authorization's nonce (EIP-3009 AuthorizationUsed), the way cat_texel does.
export async function orderStatus(market, orderId, deps) {
  await marketTables(deps.db);
  let row = await deps.db.prepare('SELECT id,cat,market,kind,lane,payer,model,cost_micro,fee_micro,status,supply_tx,pay_tx,output,nonce,at FROM njc_cat_market_orders WHERE id=?').bind(orderId).first();
  if (!row || row.market !== market || row.lane !== 'direct') throw fail(`No media order ${orderId} here.`, 404);
  if (row.status === 'unknown' && !row.supply_tx && deps.rpc && row.nonce) {
    const tx = await payTxByNonce(row.payer, row.nonce, calls => Promise.all(calls.map(([m, p]) => deps.rpc(m, p)))).catch(() => null);
    if (tx) { await deps.db.prepare("UPDATE njc_cat_market_orders SET status='source_paid', supply_tx=? WHERE id=? AND status='unknown'").bind(tx, orderId).run(); row = {...row, status: 'source_paid', supply_tx: tx}; }
  }
  const notes = {fee_due: 'The source made this; the Cat\'s fee is still due. POST to this order again (no new signature needed) and pay the fee over x402 to get the output.',
    unknown: 'The source did not confirm this order. If your payment to it settled, it shows here once it is found on chain.',
    source_paid: 'Your payment to the source settled but it returned no output; the source keeps it as credit for your wallet. The Cat\'s fee was not charged.',
    check: 'The fee\'s settlement could not be confirmed; nothing more will be charged for this order.'};
  const show = row.output && row.status !== 'fee_due';
  return {schema: SCHEMA, market: row.market, order: row.id, kind: row.kind, model: row.model, status: row.status, cost: usdg(row.cost_micro), fee: usdg(row.fee_micro),
    ...(show ? {output: row.output, read: `${TEXEL_OUTPUTS}/${row.output}`, file: `${TEXEL_OUTPUTS}/${row.output}/file`, note: 'The file opens without a key for 24 hours; save it.'} : {}),
    ...(notes[row.status] ? {note: notes[row.status]} : {}), supplyTx: row.supply_tx, feeTx: row.pay_tx};
}
export const mediaStatus = (cat, orderId, deps) => orderStatus('cat:' + catOf(cat), orderId, deps);

// ---- what a Cat sells, and a quote for any kind -----------------------------------------------------------------------------
export async function catModels(cat, deps) {
  cat = catOf(cat);
  const fee = await feeOf(cat, deps), cfg = deps.config || DEFAULT_CONFIG, live = await chatLive(deps).catch(() => false);
  const chat = fee && frontCap(fee, cfg) && live ? await chatModels(deps) : [];
  const media = fee ? await mediaCatalog(deps) : [];
  const kinds = kindsOf(fee, cfg, live, fee ? await seatedNow(cat, deps) : false);
  return {object: 'list', data: [...chat.map(m => ({...m, kind: 'chat'})), ...media], njc: {schema: SCHEMA, cat, open: !!fee, ...(fee ? {feePct: fee.feeBps / 100, lanes: lanesOf(kinds)} : {}),
    payTo: payeeOf(cat), kinds, ...(kinds.includes('gpu') ? {gpu: `GPU hours: compute_quote, then compute_job with viaCat ${cat}.`} : {})}};
}
// What a market sells right now: model text only while it is fronted and live; GPU hours only for a Cat seated on the
// Compute Desk now (Codex b7479b4: never advertise what an order would be refused for).
export const kindsOf = (fee, cfg, live = chatOpen(cfg), seated = false) => !fee ? [] : [...(frontCap(fee, cfg) && live ? ['chat'] : []), 'image', 'video', 'voice', ...(seated ? ['gpu'] : [])];
const seatedNow = async (cat, deps) => !!(deps.seatFor && await deps.seatFor(cat).catch(() => null));
export const lanesOf = kinds => [...(kinds.includes('chat') ? [{kinds: ['chat'], ...SPLIT.fronted}] : []), {kinds: kinds.filter(k => MEDIA[k]), ...SPLIT.direct}, ...(kinds.includes('gpu') ? [{kinds: ['gpu'], ...SPLIT.gpu}] : [])];
export {tierFor};
export async function catQuote(cat, a = {}, deps) {
  cat = catOf(cat);
  const kind = String(a.kind || 'chat');
  if (!KINDS.includes(kind)) throw fail('kind is chat, image, video, voice or gpu.');
  const payer = payerOf(a.payer);
  if (kind === 'chat') {
    const max = a.max_tokens != null ? Number(a.max_tokens) : MAX_TOKENS_DEFAULT, inT = a.input_tokens != null ? Number(a.input_tokens) : 1000;
    // input_tokens here means input bytes (the price basis): one ASCII character is one byte.
    if (!Number.isInteger(inT) || inT < 1 || inT > MAX_INPUT_BYTES) throw fail(`input_tokens (priced as input bytes) is 1 to ${MAX_INPUT_BYTES}.`);
    const body = {model: a.model, messages: [{role: 'user', content: 'x'.repeat(inT)}], max_tokens: max};
    return quoteView(await chatQuote(cat, body, payer, deps));
  }
  if (kind === 'gpu') {
    const seat = deps.seatFor ? await deps.seatFor(cat).catch(() => null) : null;
    return {schema: SCHEMA, cat, kind, seated: !!seat, ...(seat ? {markupPct: Number(seat.markup_bps) / 100} : {}),
      how: seat ? `Price GPU hours with compute_quote (kind gpu_hours), then book with compute_job and viaCat ${cat}: you pay the venue directly, the Cat's markup to its wallet, and 0.5% to the $JAZZ buyback.`
        : `JazzCat #${cat} isn't seated on the Compute Desk yet; its holder seats it with compute_seat. Members (a JazzCat, or 1,000,000 $JAZZ staked) book at cost with compute_job.`};
  }
  // Media: the listed price less the source's 30% x402 terms; the exact price comes with the signed quote (POST /cat/N/v1/media).
  const fee = await feeOf(cat, deps);
  if (!fee) throw fail(`JazzCat #${cat}'s market is closed: its holder hasn't set a fee.`, 404, {code: 'market_closed'});
  const list = await mediaCatalog(deps), model = String(a.model || MEDIA_DEFAULT[kind]), m = list.find(x => x.id === model && x.kind === kind);
  if (!m) throw fail(`model for ${kind} is one of: ${list.filter(x => x.kind === kind).map(x => x.id).join(', ')}.`);
  const cost = BigInt(Math.ceil(m.listUsd * 0.7 * 1e6)), tier = await tierFor(payer, deps), f = feeFor(cost, fee.feeBps, tier.level);
  return {schema: SCHEMA, cat, kind, model, estimate: true, price: {usdg: usdg(cost + f.feeMicro), cost: usdg(cost), fee: usdg(f.feeMicro), feePct: fee.feeBps / 100},
    tier: {name: tier.name, level: tier.level, keepsPctOfFee: TIER_KEEP_BPS[tier.level] / 100}, payTo: payeeOf(cat), split: SPLIT.direct,
    buy: {method: 'POST', path: `/cat/${cat}/v1/media`, body: {kind, model, prompt: '…', payer: payer || '0x… (your wallet)'}, note: 'returns the exact price and the one thing to sign'}};
}

// ---- the board and the totals -------------------------------------------------------------------------------------------------
// Gross is what buyers paid the Cat's payee (the whole price on fronted orders, the fee on direct ones). CatPayees splits
// it 90% to the Cat's wallet and 10% to the burn auction when it is flushed (shown here per order, rounded down to the
// auction). Counts cover text, images, video and voice; GPU bookings through a Cat are the Compute Desk's (compute_seat).
const GROSS = "CASE WHEN lane='fronted' THEN price_micro ELSE fee_micro END";
export const SCOPE = 'text, images, video and voice orders (GPU bookings through a Cat are counted by the Compute Desk)';
export async function marketRows(deps) {
  await marketTables(deps.db);
  const cfg = deps.config || DEFAULT_CONFIG;
  const fees = (await deps.db.prepare('SELECT cat FROM njc_cat_market_fees WHERE fee_bps>0 ORDER BY at DESC LIMIT 100').all()).results || [];
  const stats = (await deps.db.prepare(`SELECT cat, COUNT(*) n, COALESCE(SUM(${GROSS}),0) gross, COALESCE(SUM((${GROSS}) / 10),0) city, MAX(at) last
    FROM njc_cat_market_orders WHERE status='filled' AND market LIKE 'cat:%' GROUP BY cat`).all()).results || [];
  const by = new Map(stats.map(s => [Number(s.cat), s]));
  const cats = [...new Set([...cfg.houseCats, ...fees.map(f => Number(f.cat))])].slice(0, 100);
  const live = await chatLive(deps).catch(() => false);
  const rows = (await Promise.all(cats.map(async cat => {
    const fee = await feeOf(cat, deps).catch(() => null);
    if (!fee) return null;
    const s = by.get(cat), kinds = kindsOf(fee, cfg, live, await seatedNow(cat, deps)), gross = BigInt(s?.gross || 0), city = BigInt(s?.city || 0);
    return {market: `JazzCat #${cat}`, cat, address: `/cat/${cat}/v1`, feePct: fee.feeBps / 100, kinds, lanes: lanesOf(kinds), ordersFilled: Number(s?.n || 0),
      usdgGross: usdg(gross), usdgToSeller: usdg(gross - city), usdgToBurnAuction: usdg(city), payTo: payeeOf(cat),
      lastOrderAt: s?.last ? new Date(Number(s.last) * 1000).toISOString() : null};
  }))).filter(Boolean);
  return rows.sort((a, b) => b.ordersFilled - a.ordersFilled || a.cat - b.cat);
}
export async function orderTotals(db) {
  await marketTables(db);
  const t = await db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(${GROSS}),0) gross,
    COALESCE(SUM(CASE WHEN market LIKE 'name:%' THEN (fee_micro + 9) / 10 ELSE (${GROSS}) / 10 END),0) city,
    COALESCE(SUM(CASE WHEN lane='direct' THEN cost_micro ELSE 0 END),0) direct FROM njc_cat_market_orders WHERE status='filled'`).first();
  const gross = BigInt(t?.gross || 0), city = BigInt(t?.city || 0);
  return {scope: SCOPE, ordersFilled: Number(t?.n || 0), usdgGross: usdg(gross), usdgToSellers: usdg(gross - city), usdgToBurnAuction: usdg(city),
    usdgPaidToSources: usdg(t?.direct || 0)};
}
