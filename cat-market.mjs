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
  CREDITS as TEXEL_CREDITS, DEFAULT_MODEL as TEXEL_DEFAULT, CAP_MAX as MEDIA_CAP_MAX, PLAN_S, RELAY_MARGIN_S} from './texel.mjs';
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
export const MAX_INPUT_CHARS = 24_000, MAX_MESSAGES = 64, CHARS_PER_TOKEN = 3; // input priced at 1 token per 3 characters (generous)
export const SIGN_WINDOW_S = 900;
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
  'status TEXT NOT NULL, pay_tx TEXT, supply_tx TEXT, output TEXT, quote TEXT, why TEXT, day TEXT NOT NULL, at INTEGER NOT NULL, done_at INTEGER)';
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
  const ctl = await controlNow(cat, deps), now = sec(deps.clock()), t = Number(at);
  if (!Number.isSafeInteger(t) || t > now + 60 || now - t > SIGN_WINDOW_S) throw fail('at is the unix time in the text you signed, within the last 15 minutes.', 401);
  await marketTables(deps.db);
  if (close) {
    if (!(await deps.signedBy(ctl.holder, closeMessage({cat, ...ctl, at: t}), signature))) throw fail(`Sign the close text with the Cat's current holder, ${ctl.holder}.`, 401);
    const r = await deps.db.prepare('DELETE FROM njc_cat_market_fees WHERE cat=?').bind(cat).run();
    return {schema: SCHEMA, cat, closed: true, removed: !!r?.meta?.changes};
  }
  const feeBps = feeBpsOf(fee);
  if (!(await deps.signedBy(ctl.holder, feeMessage({cat, feeBps, ...ctl, at: t}), signature))) throw fail(`Sign the fee text from GET /cat/${cat}/market?fee=${feeBps / 100} with the Cat's current holder, ${ctl.holder}.`, 401);
  await deps.db.prepare(`INSERT INTO njc_cat_market_fees(cat,holder,fingerprint,fee_bps,signature,at) VALUES (?,?,?,?,?,?)
    ON CONFLICT(cat) DO UPDATE SET holder=excluded.holder,fingerprint=excluded.fingerprint,fee_bps=excluded.fee_bps,signature=excluded.signature,at=excluded.at WHERE excluded.at>=njc_cat_market_fees.at`)
    .bind(cat, ctl.holder, ctl.fingerprint, feeBps, signature, t).run();
  return {schema: SCHEMA, cat, open: true, feePct: feeBps / 100, payee: payeeOf(cat), address: `/cat/${cat}/v1`,
    note: 'Your Cat now sells to anyone at the live cost plus your fee. Buyers pay its payee: 90% to the Cat\'s wallet, 10% to the $JAZZ burn auction. It ends when the Cat changes hands.'};
}
// The fee a Cat sells at now, or null (closed). House Cats (held by the City) use the City's configured fee.
export async function feeOf(cat, deps) {
  const cfg = deps.config || DEFAULT_CONFIG;
  const ctl = await controlNow(cat, deps);
  if (cfg.houseCats.includes(cat) && deps.isHouse(ctl.holder)) return cfg.houseFeeBps ? {feeBps: cfg.houseFeeBps, by: 'house', house: true, ctl} : null;
  await marketTables(deps.db);
  const row = await deps.db.prepare('SELECT * FROM njc_cat_market_fees WHERE cat=?').bind(cat).first();
  if (!row || lower(row.fingerprint) !== ctl.fingerprint || lower(row.holder) !== ctl.holder) return null;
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
  let chars = 0;
  const messages = body.messages.map(m => {
    const role = String(m?.role || '');
    if (!['system', 'user', 'assistant'].includes(role)) throw fail('Each message role is system, user or assistant. Tools are not offered here.');
    const parts = typeof m.content === 'string' ? [m.content] : Array.isArray(m.content) ? m.content.map(p => {
      if (p?.type !== 'text' || typeof p.text !== 'string') throw fail('Message content is text only.');
      return p.text;
    }) : null;
    if (!parts) throw fail('Each message has text content.');
    const content = parts.join('\n');
    chars += content.length;
    return {role, content};
  });
  if (chars > MAX_INPUT_CHARS) throw fail(`The messages are ${chars} characters; an order takes up to ${MAX_INPUT_CHARS}.`, 413);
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
  return {req: out, inputTokens: Math.ceil(chars / CHARS_PER_TOKEN) + 8 * messages.length};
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
    // Too slow: the box skips an expired job; if it already asked the seller, the City paid and the buyer pays nothing.
    await deps.db.prepare("UPDATE njc_router_box_jobs SET status='expired', request=NULL, done_at=? WHERE id=? AND status IN ('queued','taken')").bind(sec(deps.clock()), id).run();
    throw fail('The seller did not answer in time. Nothing was charged; try again.', 504);
  }
  await deps.db.prepare('UPDATE njc_router_box_jobs SET request=NULL, answer=NULL WHERE id=?').bind(id).run();
  let j = null; try { j = JSON.parse(row.answer || 'null'); } catch {}
  const text = j?.choices?.[0]?.message?.content;
  if (row.status !== 'done' || typeof text !== 'string') throw fail(`The seller did not answer${row.why ? ` (${String(row.why).slice(0, 120)})` : ''}. Nothing was charged; try again.`, 502);
  return {id: typeof j.id === 'string' ? j.id.slice(0, 80) : null, choices: [{index: 0, message: {role: 'assistant', content: text}, finish_reason: j.choices[0].finish_reason || 'stop'}],
    usage: j.usage && typeof j.usage === 'object' ? {prompt_tokens: Number(j.usage.prompt_tokens) || 0, completion_tokens: Number(j.usage.completion_tokens) || 0, total_tokens: Number(j.usage.total_tokens) || 0} : null};
}

// ---- who fronts a model-text order, and the daily caps -------------------------------------------------------------------
export function frontCap(fee, cfg) {
  if (fee.house) return {cat: cfg.catDailyMicro, city: cfg.cityDailyMicro};
  const out = cfg.outsideFrontMicro < cfg.catDailyMicro ? cfg.outsideFrontMicro : cfg.catDailyMicro;
  return out > 0n ? {cat: out, city: cfg.cityDailyMicro} : null;
}
// The order row is the reservation: inserted only when the Cat's and the City's fronted cost today stay within their caps.
export async function reserveFronted(db, o, cap) {
  const live = "lane='fronted' AND day=? AND status IN ('filling','filled','check')";
  const r = await db.prepare(`INSERT INTO njc_cat_market_orders(id,cat,market,kind,lane,payer,model,source,cost_micro,fee_micro,price_micro,tier,status,day,at)
    SELECT ?,?,'cat:'||?,?,?,?,?,?,?,?,?,?,'filling',?,? WHERE
      (SELECT COALESCE(SUM(cost_micro),0) FROM njc_cat_market_orders WHERE cat=? AND ${live}) + ? <= ? AND
      (SELECT COALESCE(SUM(cost_micro),0) FROM njc_cat_market_orders WHERE ${live}) + ? <= ?`)
    .bind(o.id, o.cat, o.cat, o.kind, 'fronted', o.payer, o.model, o.source, Number(o.cost), Number(o.fee), Number(o.price), o.tier, o.day, o.at,
      o.cat, o.day, Number(o.cost), Number(cap.cat), o.day, Number(o.cost), Number(cap.city)).run();
  return !!r?.meta?.changes;
}
async function frontedToday(db, cat, day) {
  const live = "lane='fronted' AND day=? AND status IN ('filling','filled','check')";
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
export const describeChat = q => `JazzCat #${q.cat} sells ${q.src.model}: up to ${q.req.max_tokens} tokens out, priced at that cap. ` +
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
  let charged;
  try {
    charged = await deps.charge({micro: q.priceMicro, payTo: q.payTo, description, exactPayer: q.payer}, async () => chatFill(q.src, q.req, deps, order.id));
  } catch (e) {
    // Paid work ran but the settlement came back unclear: the order is kept (and counted) for checking, never charged twice.
    await mark('check', {why: String(e.message || e).slice(0, 200)});
    throw fail('The answer was made, but the payment\'s settlement could not be confirmed. Nothing more will be charged for it; check order ' + order.id + '.', 502, {order: order.id});
  }
  if (charged instanceof Response) { await mark(charged.status === 402 ? 'unpaid' : 'failed'); return {response: charged}; }
  const tx = String(charged?.st?.transaction || '').toLowerCase();
  await mark('filled', {pay_tx: tx || null});
  const r = charged.result;
  return {charged, body: {id: 'chatcmpl-' + order.id.slice(3), object: 'chat.completion', created: order.at, model: q.src.model, choices: r.choices, usage: r.usage,
    njc: {order: order.id, cat: q.cat, paid: usdg(q.priceMicro), cost: usdg(q.costMicro), fee: usdg(q.feeMicro), tier: q.tier.name, payTo: q.payTo, tx: tx || null}}};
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
// Store a quoted media order. market is 'cat:N' or 'name:<market>'.
export async function saveMediaOrder(deps, {cat, market, mt, feeMicro, tier, extra = {}}) {
  const id = newId();
  await marketTables(deps.db);
  await deps.db.prepare('INSERT INTO njc_cat_market_orders(id,cat,market,kind,lane,payer,model,source,cost_micro,fee_micro,price_micro,tier,status,quote,day,at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id, cat, market, mt.kind, 'direct', mt.payer, mt.model, 'texel', Number(mt.t.amount), Number(feeMicro), Number(mt.t.amount + feeMicro), tier, 'quoted',
      JSON.stringify({body: mt.body, required: mt.t.required, accepted: mt.t.accepted, auth: mt.auth, ...extra}), dayOf(mt.now), mt.now).run();
  return id;
}
export async function mediaQuote(cat, a, deps) {
  cat = catOf(cat);
  const fee = await feeOf(cat, deps);
  if (!fee) throw fail(`JazzCat #${cat}'s market is closed: its holder hasn't set a fee. Nothing was quoted.`, 404, {code: 'market_closed'});
  const mt = await mediaTerms(a, deps), tier = await tierFor(mt.payer, deps), f = feeFor(mt.t.amount, fee.feeBps, tier.level);
  const id = await saveMediaOrder(deps, {cat, market: 'cat:' + cat, mt, feeMicro: f.feeMicro, tier: tier.level});
  return {schema: SCHEMA, cat, kind: mt.kind, model: mt.model, order: id, status: 'quoted',
    price: {usdg: usdg(mt.t.amount + f.feeMicro), cost: usdg(mt.t.amount), fee: usdg(f.feeMicro), feeBeforeTier: usdg(f.fullMicro), feePct: fee.feeBps / 100},
    tier: {name: tier.name, level: tier.level, keepsPctOfFee: TIER_KEEP_BPS[tier.level] / 100, by: tier.by},
    payTo: payeeOf(cat), split: SPLIT.direct, sign: signView(mt.payer, mt.t.amount, mt.auth),
    expiresAt: new Date((mt.now + PLAN_S) * 1000).toISOString(),
    next: `Sign the typedData with ${mt.payer}, then POST {signature} to /cat/${cat}/v1/media/${id} within ${PLAN_S - RELAY_MARGIN_S} seconds` +
      (f.feeMicro > 0n ? `, paying the ${usdg(f.feeMicro)} USDG fee over x402 (the first POST answers 402 with the exact terms).` : '. Your tier pays no fee.') +
      ' The cost goes to the source from your wallet; the fee goes to the Cat\'s payee and settles only after the source accepts the order.'};
}
// A quoted order, checked: still quoted, in time, signed by its payer. Returns {row, q} or a status body when it's past quoting.
export async function quotedOrder(market, orderId, signature, deps) {
  if (!ORDER.test(String(orderId || ''))) throw fail('order is the id the media quote returned (mo_…).');
  await marketTables(deps.db);
  const row = await deps.db.prepare('SELECT * FROM njc_cat_market_orders WHERE id=?').bind(orderId).first();
  if (!row || row.market !== market || row.lane !== 'direct') throw fail(`No media order ${orderId} here.`, 404);
  if (row.status !== 'quoted') return {done: await orderStatus(market, orderId, deps)};
  const q = JSON.parse(row.quote), now = sec(deps.clock());
  if (now > Number(q.auth.validBefore) - RELAY_MARGIN_S) {
    await deps.db.prepare("UPDATE njc_cat_market_orders SET status='expired', done_at=? WHERE id=? AND status='quoted'").bind(now, orderId).run();
    throw fail('This quote expired before it came back signed. Nothing was paid; ask again.', 410);
  }
  if (!SIG.test(String(signature || '')) || authSigner(q.auth, signature) !== lower(row.payer)) throw fail(`That signature is not ${row.payer}'s over this order's authorization (sign the typedData exactly as returned). Nothing was paid.`, 401);
  return {row, q};
}
// Relay the buyer's own authorization to the source. Throws (after marking the order failed) when no output comes back.
export async function relayMedia(row, q, signature, deps) {
  const claimed = await deps.db.prepare("UPDATE njc_cat_market_orders SET status='paying' WHERE id=? AND status='quoted'").bind(row.id).run();
  if (!claimed?.meta?.changes) throw fail('This order is already being paid.', 409);
  const header = btoa(JSON.stringify({x402Version: 2, resource: q.required.resource, accepted: q.accepted, payload: {signature, authorization: q.auth}}));
  const res = await deps.fetcher(TEXEL_OUTPUTS, {method: 'POST', headers: {'content-type': 'application/json', 'PAYMENT-SIGNATURE': header}, body: JSON.stringify(q.body), signal: AbortSignal.timeout(60000)}).catch(() => null);
  let st = null; try { const pr = res?.headers.get('payment-response'); st = pr ? JSON.parse(atob(pr)) : null; } catch {}
  const answer = res ? await res.json().catch(() => ({})) : {};
  const output = [answer.id, answer.data?.id, answer.output?.id].find(x => OUTPUT_ID.test(String(x || ''))) || null;
  const supplyTx = /^0x[0-9a-fA-F]{64}$/.test(String(st?.transaction || '')) ? lower(st.transaction) : null;
  if (!res || res.status >= 300 || !output) {
    await deps.db.prepare("UPDATE njc_cat_market_orders SET status='failed', supply_tx=?, why=?, done_at=? WHERE id=?")
      .bind(supplyTx, `the source answered ${res?.status ?? 'nothing'} without an output`, sec(deps.clock()), row.id).run();
    throw fail(`The media source did not take the order (${res?.status ?? 'no answer'}). The fee was not charged.${supplyTx ? ` Its own payment did settle (${supplyTx}); the source keeps it as credit for your wallet.` : ''}`, 502);
  }
  await deps.db.prepare('UPDATE njc_cat_market_orders SET supply_tx=?, output=? WHERE id=?').bind(supplyTx, output, row.id).run();
  return {output, supplyTx};
}
export async function mediaOrder(cat, orderId, {signature} = {}, deps) {
  cat = catOf(cat);
  const got = await quotedOrder('cat:' + cat, orderId, signature, deps);
  if (got.done) return {body: got.done};
  const {row, q} = got;
  // The Cat's market is still open (the same holder) at payment time.
  if (!(await feeOf(cat, deps))) throw fail(`JazzCat #${cat}'s market closed after this quote. Nothing was paid.`, 409);
  const feeMicro = BigInt(row.fee_micro), payTo = payeeOf(cat);
  let charged = null;
  if (feeMicro > 0n) {
    const description = `JazzCat #${cat}'s fee on one ${row.kind} (${row.model}): ${usdg(feeMicro)} USDG to the Cat's payee (90% of the fee to its wallet, 10% to the $JAZZ burn auction). The source is paid from your own wallet; this fee settles only after the source accepts the order.`;
    if (!deps.paying) return {response: await deps.charge({micro: feeMicro, payTo, description, exactPayer: row.payer}, null)};
    try { charged = await deps.charge({micro: feeMicro, payTo, description, exactPayer: row.payer}, () => relayMedia(row, q, signature, deps)); }
    catch (e) {
      await deps.db.prepare("UPDATE njc_cat_market_orders SET status='check', why=?, done_at=? WHERE id=? AND status='paying'").bind(String(e.message || e).slice(0, 200), sec(deps.clock()), row.id).run();
      throw fail('The source took the order, but the fee\'s settlement could not be confirmed. Check order ' + row.id + '.', 502);
    }
    if (charged instanceof Response) {
      // A fee that didn't settle: before the relay the order is still quoted; after it, the output stands and it's checked.
      const r = await deps.db.prepare('SELECT status, output FROM njc_cat_market_orders WHERE id=?').bind(row.id).first();
      if (r?.status === 'paying') await deps.db.prepare('UPDATE njc_cat_market_orders SET status=?, done_at=? WHERE id=?').bind(r.output ? 'check' : 'quoted', sec(deps.clock()), row.id).run();
      return {response: charged};
    }
  } else await relayMedia(row, q, signature, deps);
  const tx = String(charged?.st?.transaction || '').toLowerCase() || null;
  await deps.db.prepare("UPDATE njc_cat_market_orders SET status='filled', pay_tx=?, done_at=? WHERE id=?").bind(tx, sec(deps.clock()), row.id).run();
  return {charged, body: {...(await orderStatus('cat:' + cat, row.id, deps)), feeTx: tx}};
}
export async function orderStatus(market, orderId, deps) {
  await marketTables(deps.db);
  const row = await deps.db.prepare('SELECT id,cat,market,kind,lane,model,cost_micro,fee_micro,status,supply_tx,pay_tx,output,at FROM njc_cat_market_orders WHERE id=?').bind(orderId).first();
  if (!row || row.market !== market || row.lane !== 'direct') throw fail(`No media order ${orderId} here.`, 404);
  return {schema: SCHEMA, market: row.market, order: row.id, kind: row.kind, model: row.model, status: row.status, cost: usdg(row.cost_micro), fee: usdg(row.fee_micro),
    ...(row.output ? {output: row.output, read: `${TEXEL_OUTPUTS}/${row.output}`, file: `${TEXEL_OUTPUTS}/${row.output}/file`, note: 'The file opens without a key for 24 hours; save it.'} : {}),
    supplyTx: row.supply_tx, feeTx: row.pay_tx};
}
export const mediaStatus = (cat, orderId, deps) => orderStatus('cat:' + catOf(cat), orderId, deps);

// ---- what a Cat sells, and a quote for any kind -----------------------------------------------------------------------------
export async function catModels(cat, deps) {
  cat = catOf(cat);
  const fee = await feeOf(cat, deps), cfg = deps.config || DEFAULT_CONFIG, live = await chatLive(deps).catch(() => false);
  const chat = fee && frontCap(fee, cfg) && live ? await chatModels(deps) : [];
  const media = fee ? await mediaCatalog(deps) : [];
  const kinds = kindsOf(fee, cfg, live);
  return {object: 'list', data: [...chat.map(m => ({...m, kind: 'chat'})), ...media], njc: {schema: SCHEMA, cat, open: !!fee, ...(fee ? {feePct: fee.feeBps / 100, lanes: lanesOf(kinds)} : {}),
    payTo: payeeOf(cat), kinds, gpu: `GPU hours: compute_quote, then compute_job with viaCat ${cat} once the Cat is seated (compute_seat).`}};
}
export const kindsOf = (fee, cfg, live = chatOpen(cfg)) => !fee ? [] : [...(frontCap(fee, cfg) && live ? ['chat'] : []), 'image', 'video', 'voice', 'gpu'];
export const lanesOf = kinds => [...(kinds.includes('chat') ? [{kinds: ['chat'], ...SPLIT.fronted}] : []), {kinds: kinds.filter(k => MEDIA[k]), ...SPLIT.direct}, {kinds: ['gpu'], ...SPLIT.gpu}];
export {tierFor};
export async function catQuote(cat, a = {}, deps) {
  cat = catOf(cat);
  const kind = String(a.kind || 'chat');
  if (!KINDS.includes(kind)) throw fail('kind is chat, image, video, voice or gpu.');
  const payer = payerOf(a.payer);
  if (kind === 'chat') {
    const max = a.max_tokens != null ? Number(a.max_tokens) : MAX_TOKENS_DEFAULT, inT = a.input_tokens != null ? Number(a.input_tokens) : 1000;
    if (!Number.isInteger(inT) || inT < 1 || inT > Math.ceil(MAX_INPUT_CHARS / CHARS_PER_TOKEN)) throw fail(`input_tokens is 1 to ${Math.ceil(MAX_INPUT_CHARS / CHARS_PER_TOKEN)}.`);
    const body = {model: a.model, messages: [{role: 'user', content: 'x'.repeat(Math.max(1, (inT - 8) * CHARS_PER_TOKEN))}], max_tokens: max};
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
export async function marketRows(deps) {
  await marketTables(deps.db);
  const cfg = deps.config || DEFAULT_CONFIG;
  const fees = (await deps.db.prepare('SELECT cat FROM njc_cat_market_fees ORDER BY at DESC LIMIT 100').all()).results || [];
  const stats = (await deps.db.prepare(`SELECT cat, COUNT(*) n, COALESCE(SUM(CASE WHEN lane='fronted' THEN price_micro ELSE fee_micro END),0) earned, MAX(at) last
    FROM njc_cat_market_orders WHERE status='filled' GROUP BY cat`).all()).results || [];
  const by = new Map(stats.map(s => [Number(s.cat), s]));
  const cats = [...new Set([...cfg.houseCats, ...fees.map(f => Number(f.cat))])].slice(0, 100);
  const live = await chatLive(deps).catch(() => false);
  const rows = (await Promise.all(cats.map(async cat => {
    const fee = await feeOf(cat, deps).catch(() => null);
    if (!fee) return null;
    const s = by.get(cat), kinds = kindsOf(fee, cfg, live);
    return {market: `JazzCat #${cat}`, cat, address: `/cat/${cat}/v1`, feePct: fee.feeBps / 100, kinds, lanes: lanesOf(kinds), ordersFilled: Number(s?.n || 0),
      usdgEarned: usdg(s?.earned || 0), payTo: payeeOf(cat), lastOrderAt: s?.last ? new Date(Number(s.last) * 1000).toISOString() : null};
  }))).filter(Boolean);
  return rows.sort((a, b) => b.ordersFilled - a.ordersFilled || a.cat - b.cat);
}
export async function orderTotals(db) {
  await marketTables(db);
  const t = await db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(CASE WHEN lane='fronted' THEN price_micro ELSE fee_micro END),0) paid,
    COALESCE(SUM(CASE WHEN lane='direct' THEN cost_micro ELSE 0 END),0) direct FROM njc_cat_market_orders WHERE status='filled'`).first();
  return {ordersFilled: Number(t?.n || 0), usdgPaidToCats: usdg(t?.paid || 0), usdgPaidToSources: usdg(t?.direct || 0)};
}
