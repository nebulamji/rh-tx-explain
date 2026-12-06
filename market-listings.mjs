// Burn to list (JWP 12-06, laptop gates 12-06): anyone who isn't selling through a JazzCat runs a market of their own by
// burning $JAZZ worth a fixed USDG amount at the live price, once per season (25 USDG per 90 days, config). A JazzCat
// holder lists free (ownerOf, read live). The City checks the burn on chain the way compute_job checks a member's burn:
// a JAZZ Transfer from the lister to the zero address, at least the USDG amount at the lower of the last trade and the
// hour's median, recent, and used once. No contract, no custody, nothing paid back: a listing fee, not a stake.
// A named market sells what a Cat's direct lanes sell (images, clips, voice): the buyer pays the source from its own
// wallet, and pays the lister's fee as two unsigned transfers it sends itself, 90% to the lister and 10% to JazzFeeFlow
// (the $JAZZ burn auction), checked on chain before the order goes to the source (as compute_job checks a seat's markup).
// Model text stays with house Cats: nothing fronts a named market's supply.
import {jazzForFee, jazzTrades, JAZZ, JAZZ_FEE_FLOW, JAZZ_BUFFER_BPS} from './compute-exchange.mjs';
import {moved} from './compute-job.mjs';
import {SCHEMA, SPLIT, TIER_KEEP_BPS, MEDIA, feeBpsOf, feeFor, tierFor, mediaTerms, saveMediaOrder, signView, quotedOrder, relayMedia, orderStatus,
  marketTables, mediaCatalog, usdg, claimToken} from './cat-market.mjs';
import {PLAN_S, RELAY_MARGIN_S} from './texel.mjs';
import {BURN_CLAIMS_SQL, burnTakenBefore} from './burn-claims.mjs';

export const LIST_DEFAULTS = Object.freeze({listMicro: 25_000_000n, seasonDays: 90});
export const BURN_FRESH_S = 86_400, FEE_TX_FRESH_S = 1_800, SIGN_WINDOW_S = 900, CITY_SHARE_BPS = 1_000n;
const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', ZERO = '0x0000000000000000000000000000000000000000';
const ADDR = /^0x[0-9a-fA-F]{40}$/, HASH = /^0x[0-9a-fA-F]{64}$/, NAME = /^[a-z0-9][a-z0-9-]{2,31}$/;
const lower = a => String(a || '').toLowerCase();
const sec = ms => Math.floor(ms / 1000);
const ceilDiv = (a, b) => (a + b - 1n) / b;
const fail = (message, status = 400, extra = {}) => Object.assign(new Error(message), {status}, extra);
const word = n => BigInt(n).toString(16).padStart(64, '0');
const jazz = wei => (Number(BigInt(wei) / 10n ** 14n) / 1e4).toLocaleString('en-US', {maximumFractionDigits: 4});

export function listConfig(env = {}) {
  const usd = Number(env.ROUTER_LIST_USDG), days = Number(env.ROUTER_SEASON_DAYS);
  return {listMicro: Number.isFinite(usd) && usd > 0 ? BigInt(Math.round(usd * 1e6)) : LIST_DEFAULTS.listMicro,
    seasonDays: Number.isInteger(days) && days >= 1 && days <= 366 ? days : LIST_DEFAULTS.seasonDays};
}

// A listing's time is two clocks (Codex b7479b4): paid_until, which only burns extend (MAX(paid_until, now) + a season, in
// SQL, so two renewals at once each add a season), and free_until, the holder exemption, which a listing by a JazzCat
// holder sets to now + a season (a replayed request never stacks seasons) and which counts only while the lister still
// holds that Cat. The burn and the extension are written in one D1 batch (one transaction).
export const LISTINGS_SQL = 'CREATE TABLE IF NOT EXISTS njc_router_listings(name TEXT PRIMARY KEY, lister TEXT NOT NULL, fee_bps INTEGER NOT NULL, cat INTEGER, ' +
  'paid_until INTEGER NOT NULL, free_until INTEGER NOT NULL, starts INTEGER NOT NULL, signature TEXT NOT NULL, at INTEGER NOT NULL)';
export const FEE_CLAIMS_SQL = 'CREATE TABLE IF NOT EXISTS njc_router_fee_claims(tx TEXT PRIMARY KEY, order_id TEXT NOT NULL, at INTEGER NOT NULL)';
export async function listingTables(db) { await marketTables(db); for (const q of [LISTINGS_SQL, FEE_CLAIMS_SQL, BURN_CLAIMS_SQL]) await db.prepare(q).run(); }
// D1 runs a batch as one transaction; a binding without batch (tests) runs the statements in order.
const batch = async (db, stmts) => typeof db.batch === 'function' ? db.batch(stmts) : (async () => { const out = []; for (const st of stmts) out.push(await st.run()); return out; })();
// Held by someone else: listed (paid or free) by another wallet until later than now.
const HELD_BY_OTHER = 'EXISTS (SELECT 1 FROM njc_router_listings WHERE name=? AND lister<>? AND (paid_until>? OR free_until>?))';

export const listMessage = ({name, lister, feeBps, burnTx, cat, at}) => ['New Jazz City: list my market', `Market: ${name}`,
  `Fee: ${(feeBps / 100).toFixed(2)}% over the live cost of each order`, `Paid to: ${lower(lister)} (90% of each fee) and JazzFeeFlow ${JAZZ_FEE_FLOW} (10%)`,
  `Lister: ${lower(lister)}`, cat != null ? `By: JazzCat #${cat}, held by this wallet` : burnTx ? `By: $JAZZ burned in ${lower(burnTx)}` : 'By: fee change only', `At: ${at}`].join('\n');

// What listing costs right now, and the one transaction to send: JAZZ.burn from the lister's own wallet.
// Markets of your own open with ROUTER_NAMED_MARKETS = on (Codex 009fcaa: their orders need a review round of their own).
// Until then nothing here takes a burn, a listing or an order, so nobody burns $JAZZ for a market that can't sell yet.
export const NOT_OPEN = () => fail('Markets of your own are not open yet: nothing was listed, burned or charged.', 503, {code: 'not_open'});
const open = deps => { if (!deps.namedOn) throw NOT_OPEN(); };
export async function listQuote(deps, {lister} = {}) {
  open(deps);
  const cfg = deps.listConfig || LIST_DEFAULTS;
  let priced = null; try { priced = jazzForFee(cfg.listMicro, await jazzTrades(deps.rpc)); } catch {}
  return {schema: 'njc-router-listing/v1', price: {usdg: usdg(cfg.listMicro), seasonDays: cfg.seasonDays, ...(priced ? {jazz: jazz(priced.wei), wei: priced.wei.toString()} : {})},
    holders: 'A JazzCat holder lists free: name the Cat (cat) and sign from the wallet that holds it.',
    ...(priced && ADDR.test(String(lister || '')) ? {step: {chainId: 4663, from: lower(lister), to: JAZZ, value: '0', data: '0x42966c68' + word(priced.wei)}} : {}),
    how: 'Burn the $JAZZ (JAZZ.burn, from your own wallet; priced at the lower of the last trade and the hour\'s median, plus 5%), then sign the listing text and send it with burnTx within a day. One burn lists one season; a burn while listed adds a season.',
    ...(priced ? {} : {note: 'No recent $JAZZ trade to price the burn from right now; try again in a minute.'})};
}

const fresh = async (deps, now, t) => { const n = sec(deps.clock()), x = Number(t); if (!Number.isSafeInteger(x) || x > n + 60 || n - x > SIGN_WINDOW_S) throw fail('at is the unix time in the text you signed, within the last 15 minutes.', 401); return x; };
// The burn, checked on chain: $JAZZ (not another token) from the lister to the zero address, at least the listing price
// at today's price (the 5% buffer the quote adds is not required), and recent.
export async function checkBurn(burnTx, lister, deps) {
  if (!HASH.test(String(burnTx || ''))) throw fail('burnTx is the transaction that burned the $JAZZ (0x + 64 hex).');
  const rc = await deps.rpc('eth_getTransactionReceipt', [burnTx]).catch(() => null);
  if (!rc) throw fail('That burn isn\'t on chain yet; wait a moment and send it again.', 409);
  if (rc.status !== '0x1') throw fail('That burn transaction failed on chain.');
  const burned = moved(rc, JAZZ, lister, ZERO);
  if (burned <= 0n) throw fail(`No $JAZZ (${JAZZ}) was burned from ${lower(lister)} in that transaction. Burn $JAZZ itself, from the listing wallet.`);
  const block = await deps.rpc('eth_getBlockByNumber', [rc.blockNumber, false]).catch(() => null);
  const t = block?.timestamp ? Number(BigInt(block.timestamp)) : NaN;
  // Only a block time read from chain can make a burn stale (Codex 009fcaa); an unread one is a retry with the same burn.
  if (!Number.isFinite(t)) throw fail('The burn\'s time could not be read just now. Send the same burnTx again in a moment; don\'t burn again.', 503);
  if (sec(deps.clock()) - t > BURN_FRESH_S) throw fail('That burn is more than a day old. List with a burn from the last 24 hours.');
  const cfg = deps.listConfig || LIST_DEFAULTS;
  let need; try { need = jazzForFee(cfg.listMicro, await jazzTrades(deps.rpc)).wei * 10_000n / JAZZ_BUFFER_BPS; }
  catch { throw fail('No recent $JAZZ trade to price the listing from right now; send it again in a minute.', 503); }
  if (burned < need) throw fail(`That burn is ${jazz(burned)} $JAZZ; a listing needs at least ${jazz(need)} $JAZZ (${usdg(cfg.listMicro)} USDG) at today's price.`);
  return {wei: burned, at: t};
}

export async function listMarket(a = {}, deps) {
  open(deps);
  const name = String(a.name || '').toLowerCase();
  if (!NAME.test(name)) throw fail('name is 3 to 32 characters: a-z, 0-9 and dashes.');
  if (!ADDR.test(String(a.lister || ''))) throw fail('lister is the 0x wallet that lists (and is paid 90% of each fee).');
  const lister = lower(a.lister), feeBps = feeBpsOf(a.fee), at = await fresh(deps, null, a.at);
  const cat = a.cat != null ? Number(a.cat) : null;
  if (cat != null && !(Number.isInteger(cat) && cat >= 1 && cat <= 5678)) throw fail('cat is a JazzCat number, 1 to 5678.');
  const burnTx = cat == null && a.burnTx ? lower(a.burnTx) : null;
  if (!(await deps.signedBy(lister, listMessage({name, lister, feeBps, burnTx, cat, at}), a.signature))) throw fail('Sign the listing text with the lister wallet.', 401);
  await listingTables(deps.db);
  const now = sec(deps.clock()), cfg = deps.listConfig || LIST_DEFAULTS, season = cfg.seasonDays * 86_400, db = deps.db, sig = String(a.signature);
  const row = () => db.prepare('SELECT * FROM njc_router_listings WHERE name=?').bind(name).first();
  const taken = r => r && r.lister !== lister && (Number(r.paid_until) > now || Number(r.free_until) > now);
  const out = r => ({schema: 'njc-router-listing/v1', name, lister, feePct: Number(r.fee_bps) / 100, ...(r.cat != null ? {cat: Number(r.cat)} : {}),
    paidUntil: Number(r.paid_until) ? new Date(Number(r.paid_until) * 1000).toISOString() : null, freeUntil: Number(r.free_until) ? new Date(Number(r.free_until) * 1000).toISOString() : null,
    address: `/market/${name}/v1`, split: splitNamed(), note: `Buyers pay the media maker from their own wallet and your fee as two transfers: 90% to you, 10% to the $JAZZ burn auction.`});
  if (cat == null && !burnTx) {
    // A fee change: only for the wallet that holds the listing now, applied in signed order.
    const r = await db.prepare(`UPDATE njc_router_listings SET fee_bps=?, signature=?, at=? WHERE name=? AND lister=? AND at<=? AND (paid_until>? OR free_until>?)`)
      .bind(feeBps, sig, at, name, lister, at, now, now).run();
    if (!r?.meta?.changes) {
      const cur = await row();
      if (cur && cur.lister === lister && (Number(cur.paid_until) > now || Number(cur.free_until) > now)) return {...out(cur), changed: 'nothing', note: 'A newer signed change is already in place.'};
      throw fail('To list, burn $JAZZ (burnTx) or name a JazzCat this wallet holds (cat).', 402);
    }
    return {...out(await row()), changed: 'fee'};
  }
  if (cat != null) {
    const owner = lower(await deps.ownerOf(cat).catch(() => ''));
    if (!ADDR.test(owner)) throw fail(`JazzCat #${cat}'s holder could not be read just now; try again.`, 503);
    if (owner !== lister) throw fail(`JazzCat #${cat} isn't held by ${lister}, so this listing isn't free. Burn $JAZZ to list (burnTx).`, 403);
    const r = await db.prepare(`INSERT INTO njc_router_listings(name,lister,fee_bps,cat,paid_until,free_until,starts,signature,at)
      SELECT ?,?,?,?,0,?,?,?,? WHERE NOT ${HELD_BY_OTHER}
      ON CONFLICT(name) DO UPDATE SET
        paid_until = CASE WHEN njc_router_listings.lister = excluded.lister THEN njc_router_listings.paid_until ELSE 0 END,
        starts = CASE WHEN njc_router_listings.lister = excluded.lister THEN njc_router_listings.starts ELSE excluded.starts END,
        lister = excluded.lister, cat = excluded.cat, free_until = excluded.free_until, fee_bps = excluded.fee_bps, signature = excluded.signature, at = excluded.at
      WHERE njc_router_listings.lister <> excluded.lister OR excluded.at >= njc_router_listings.at`)
      .bind(name, lister, feeBps, cat, now + season, now, sig, at, name, lister, now, now).run();
    const cur = await row();
    if (!r?.meta?.changes && taken(cur)) throw fail(`The market name ${name} is listed by another wallet.`, 409);
    return {...out(cur), via: 'cat'};
  }
  const b = await checkBurn(burnTx, lister, deps), use = 'listing:' + name;
  // One transaction: the burn is claimed across the City (burn-claims.mjs) only while the name isn't held by another
  // wallet, and the listing is extended only if that claim went in.
  if (await burnTakenBefore(db, burnTx)) throw fail('That burn already paid for something else in the City.', 409);
  try {
    await batch(db, [
      db.prepare(`INSERT INTO njc_burn_claims(tx,use,who,wei,usdg_micro,at) SELECT ?,?,?,?,?,? WHERE NOT ${HELD_BY_OTHER}`)
        .bind(burnTx, use, lister, b.wei.toString(), Number(cfg.listMicro), now, name, lister, now, now),
      db.prepare(`INSERT INTO njc_router_listings(name,lister,fee_bps,cat,paid_until,free_until,starts,signature,at)
        SELECT ?,?,?,NULL,?,0,?,?,? WHERE EXISTS (SELECT 1 FROM njc_burn_claims WHERE tx=? AND use=? AND at=?)
        ON CONFLICT(name) DO UPDATE SET
          paid_until = CASE WHEN njc_router_listings.lister = excluded.lister THEN MAX(njc_router_listings.paid_until, ?) + ? ELSE excluded.paid_until END,
          free_until = CASE WHEN njc_router_listings.lister = excluded.lister THEN njc_router_listings.free_until ELSE 0 END,
          cat = CASE WHEN njc_router_listings.lister = excluded.lister THEN njc_router_listings.cat ELSE NULL END,
          starts = CASE WHEN njc_router_listings.lister = excluded.lister THEN njc_router_listings.starts ELSE excluded.starts END,
          lister = excluded.lister, fee_bps = excluded.fee_bps, signature = excluded.signature, at = excluded.at`)
        .bind(name, lister, feeBps, now + season, now, sig, at, burnTx, use, now, now, season)]);
  } catch (e) {
    if (/UNIQUE|constraint/i.test(String(e?.message || e))) throw fail('That burn already paid for something else in the City.', 409);
    throw fail('The listing could not be saved; the burn was not used. Send it again.', 503);
  }
  const claimed = await db.prepare('SELECT use FROM njc_burn_claims WHERE tx=?').bind(burnTx).first();
  if (claimed?.use !== use) throw fail(`The market name ${name} is listed by another wallet. The burn was not used.`, 409);
  return {...out(await row()), via: 'burn', burned: jazz(b.wei), burnTx};
}
export const splitNamed = () => ({lane: 'direct', appliesTo: 'the fee only', lister: '90% of the fee, sent by the buyer to the lister', jazzBurnAuction: '10% of the fee, sent by the buyer to JazzFeeFlow', source: 'the cost goes from the buyer\'s wallet to the source'});

const activeNow = async (r, now, deps) => Number(r.paid_until) > now || (Number(r.free_until) > now && r.cat != null && lower(await deps.ownerOf(Number(r.cat)).catch(() => '')) === r.lister);
// Who holds a name now (the lister of an unexpired listing, paid or free), or null. Throws when it can't be read.
export async function nameHolder(name, deps) {
  await listingTables(deps.db);
  const r = await deps.db.prepare('SELECT lister, paid_until, free_until FROM njc_router_listings WHERE name=?').bind(lower(name)).first();
  const now = sec(deps.clock());
  return r && (Number(r.paid_until) > now || Number(r.free_until) > now) ? r.lister : null;
}
export async function listingOf(name, deps) {
  await listingTables(deps.db);
  const r = await deps.db.prepare('SELECT * FROM njc_router_listings WHERE name=?').bind(lower(name)).first();
  return r && await activeNow(r, sec(deps.clock()), deps) ? r : null;
}
// Gross is what buyers paid in fees; the lister gets 90% of it and JazzFeeFlow 10% (rounded up), as the two transfers send it.
export async function listingRows(deps) {
  if (!deps.namedOn) return [];
  await listingTables(deps.db);
  const now = sec(deps.clock());
  const rows = (await deps.db.prepare('SELECT * FROM njc_router_listings WHERE paid_until>? OR free_until>? ORDER BY at DESC LIMIT 100').bind(now, now).all()).results || [];
  const stats = (await deps.db.prepare("SELECT market, COUNT(*) n, COALESCE(SUM(fee_micro),0) gross, COALESCE(SUM((fee_micro + 9) / 10),0) city FROM njc_cat_market_orders WHERE status='filled' AND market LIKE 'name:%' GROUP BY market").all()).results || [];
  const burns = (await deps.db.prepare("SELECT use, wei FROM njc_burn_claims WHERE use LIKE 'listing:%'").all()).results || [];
  const by = new Map(stats.map(s => [s.market, s]));
  const live = await Promise.all(rows.map(r => activeNow(r, now, deps)));
  return rows.filter((r, i) => live[i]).map(r => { const s = by.get('name:' + r.name), gross = BigInt(s?.gross || 0), city = BigInt(s?.city || 0);
    const burned = burns.filter(b => b.use === 'listing:' + r.name).reduce((t, b) => t + BigInt(b.wei || '0'), 0n);
    return {market: r.name, address: `/market/${r.name}/v1`, lister: r.lister, feePct: Number(r.fee_bps) / 100,
      via: Number(r.paid_until) > now ? '$JAZZ burned' : `JazzCat #${r.cat} holder (free)`, burned: jazz(burned),
      kinds: Object.keys(MEDIA), lanes: [{kinds: Object.keys(MEDIA), ...splitNamed()}], ordersFilled: Number(s?.n || 0),
      usdgGross: usdg(gross), usdgToSeller: usdg(gross - city), usdgToBurnAuction: usdg(city),
      until: new Date(Math.max(Number(r.paid_until), Number(r.free_until)) * 1000).toISOString()}; });
}
export async function listingTotals(db) {
  await listingTables(db);
  const rows = (await db.prepare("SELECT wei FROM njc_burn_claims WHERE use LIKE 'listing:%'").all()).results || [];
  return {listingBurns: rows.length, jazzBurnedToList: jazz(rows.reduce((s, r) => s + BigInt(r.wei || '0'), 0n))};
}

// ---- a named market's orders (images, clips, voice) -------------------------------------------------------------------------
const transfer = (from, to, amount) => ({chainId: 4663, from, to: USDG, value: '0', data: '0xa9059cbb' + lower(to).slice(2).padStart(64, '0') + word(amount)});
export const shares = feeMicro => { const city = ceilDiv(BigInt(feeMicro) * CITY_SHARE_BPS, 10_000n); return {city, lister: BigInt(feeMicro) - city}; };
export async function namedQuote(name, a, deps) {
  open(deps);
  const l = await listingOf(name, deps);
  if (!l) throw fail(`No market named ${lower(name)} is listed right now.`, 404);
  const mt = await mediaTerms(a, deps), tier = await tierFor(mt.payer, deps), f = feeFor(mt.t.amount, Number(l.fee_bps), tier.level), sh = shares(f.feeMicro);
  const id = await saveMediaOrder(deps, {cat: 0, market: 'name:' + l.name, mt, feeMicro: f.feeMicro, tier: tier.level, ctl: l.lister});
  const steps = f.feeMicro > 0n ? [transfer(mt.payer, l.lister, sh.lister), transfer(mt.payer, JAZZ_FEE_FLOW, sh.city)] : [];
  return {schema: SCHEMA, market: l.name, kind: mt.kind, model: mt.model, order: id, status: 'quoted',
    price: {usdg: usdg(mt.t.amount + f.feeMicro), cost: usdg(mt.t.amount), fee: usdg(f.feeMicro), feeBeforeTier: usdg(f.fullMicro), feePct: Number(l.fee_bps) / 100},
    tier: {name: tier.name, level: tier.level, keepsPctOfFee: TIER_KEEP_BPS[tier.level] / 100, by: tier.by}, split: splitNamed(),
    feeSteps: steps, sign: signView(mt.payer, mt.t.amount, mt.auth), expiresAt: new Date((mt.now + PLAN_S) * 1000).toISOString(),
    next: (steps.length ? `Send both fee transfers from ${mt.payer} (${usdg(sh.lister)} USDG to the lister, ${usdg(sh.city)} USDG to JazzFeeFlow), then ` : '') +
      `sign the typedData and POST {signature${steps.length ? ', feeTxs: [tx, tx]' : ''}} to /market/${l.name}/v1/media/${id} within ${PLAN_S - RELAY_MARGIN_S} seconds. ` +
      'The City checks the fee on chain before the order goes to the source; if the source then refuses it, the same fee transactions pay for a new quote within 30 minutes.'};
}
export async function namedOrder(name, orderId, {signature, feeTxs} = {}, deps) {
  open(deps);
  const market = 'name:' + lower(name), got = await quotedOrder(market, orderId, signature, deps);
  if (got.done) return {body: got.done};
  // The quote is honored while it is valid (quotedOrder checks its expiry), paid to the lister it named (Codex a89e838):
  // a listing that lapses or changes hands after the quote doesn't void fees the buyer already sent as instructed.
  const {row, q} = got, claim = claimToken(), l = {lister: lower(row.ctl)};
  if (!q) throw fail('This order is not waiting for a payment.', 409);
  const feeMicro = BigInt(row.fee_micro), sh = shares(feeMicro), txs = [...new Set((Array.isArray(feeTxs) ? feeTxs : feeTxs ? [feeTxs] : []).map(lower))];
  const now = sec(deps.clock());
  if (feeMicro > 0n) {
    if (!txs.length || txs.length > 2 || !txs.every(t => HASH.test(t))) throw fail('feeTxs is the one or two transactions that sent the fee (0x + 64 hex each).');
    const rcs = await Promise.all(txs.map(t => deps.rpc('eth_getTransactionReceipt', [t]).catch(() => null)));
    if (rcs.some(r => r?.status !== '0x1')) throw fail('A fee transaction isn\'t confirmed on chain yet; wait a moment and send it again.', 409);
    const blocks = await Promise.all(rcs.map(r => deps.rpc('eth_getBlockByNumber', [r.blockNumber, false]).catch(() => null)));
    // Only a block time read from chain can say a fee is stale; an unread one is a retry, never "send it again".
    if (blocks.some(b => !b?.timestamp)) throw fail('The fee transactions\' times could not be read just now. Nothing was used; send the same request again in a moment.', 503);
    if (blocks.some(b => now - Number(BigInt(b.timestamp)) > FEE_TX_FRESH_S)) throw fail('A fee transaction is more than 30 minutes old. Send the fee again for this quote.');
    const toLister = rcs.reduce((s, r) => s + moved(r, USDG, row.payer, l.lister), 0n), toCity = rcs.reduce((s, r) => s + moved(r, USDG, row.payer, JAZZ_FEE_FLOW), 0n);
    if (toLister < sh.lister) throw fail(`The fee sent to the lister is ${usdg(toLister)} USDG; this order needs ${usdg(sh.lister)}.`);
    if (toCity < sh.city) throw fail(`The fee sent to JazzFeeFlow is ${usdg(toCity)} USDG; this order needs ${usdg(sh.city)}.`);
    // Each fee transaction pays for one order: claimed now, given back if the source refuses the order.
    const claimed = [];
    for (const t of txs) {
      const c = await deps.db.prepare('INSERT OR IGNORE INTO njc_router_fee_claims(tx,order_id,at) VALUES (?,?,?)').bind(t, row.id, now).run();
      if (!c?.meta?.changes) { for (const x of claimed) await deps.db.prepare('DELETE FROM njc_router_fee_claims WHERE tx=?').bind(x).run().catch(() => null);
        throw fail('That fee transaction already paid for an order.', 409); }
      claimed.push(t);
    }
    try { await relayMedia(row, q, signature, deps, claim); }
    catch (e) { for (const x of claimed) await deps.db.prepare('DELETE FROM njc_router_fee_claims WHERE tx=?').bind(x).run().catch(() => null); throw e; }
  } else await relayMedia(row, q, signature, deps, claim);
  await deps.db.prepare("UPDATE njc_cat_market_orders SET status='filled', pay_tx=?, done_at=? WHERE id=? AND claim=?").bind(txs.join(',') || null, sec(deps.clock()), row.id, claim).run();
  return {body: {...(await orderStatus(market, row.id, deps)), feeTxs: txs}};
}
export const namedStatus = (name, orderId, deps) => orderStatus('name:' + lower(name), orderId, deps);
export async function namedModels(name, deps) {
  open(deps);
  const l = await listingOf(name, deps);
  if (!l) throw fail(`No market named ${lower(name)} is listed right now.`, 404);
  return {object: 'list', data: await mediaCatalog(deps), njc: {schema: SCHEMA, market: l.name, feePct: Number(l.fee_bps) / 100, kinds: Object.keys(MEDIA), lanes: [{kinds: Object.keys(MEDIA), ...splitNamed()}]}};
}
