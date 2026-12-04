// Vendored from github.com/newjazzcity/stock-token-live @ 49b72b9 (MIT, New Jazz City). Change it there, then copy here.
// Is this stock token's price live? One answer, from four sources, for Robinhood Chain stock tokens:
//   1. the exchange calendar (NYSE holidays, early closes and session hours)      src/calendar.mjs
//   2. trading halts (NYSE's and Nasdaq Trader's public halt lists)               src/halts.mjs
//   3. the Chainlink 24/5 feed on Robinhood Chain: its age, heartbeat and 0.5% deviation trigger
//   4. the 24/7 Hyperliquid equity perp: how far the stock has moved since that feed last updated
// Verdicts: live | stale | closed | halted | unknown. It fails closed: an input it can't read is never "live".
import {session, et} from './calendar.mjs';
import {HALTS_URL, NYSE_HALTS_URL, parseHalts, parseNyse, haltFor} from './halts.mjs';
import {directory, feedsFor, readFeed, perpDrift, tokenOf, perpName} from './sources.mjs';

export const SCHEMA = 'stock-token-live/v1';
// A feed that tracks the market updates whenever the price moves by its deviation threshold (0.5% on these feeds). If the 24/7
// perp has moved more than STALE_FACTOR times that since the feed's last update, and the feed is older than MIN_AGE_S, the
// feed is not tracking right now. Two times the threshold leaves room for the perp's own basis to the stock.
export const STALE_FACTOR = 2, MIN_AGE_S = 300, HEARTBEAT_GRACE_S = 600;

const pct = x => (x == null ? null : Math.round(x * 100) / 100);
const ago = s => (s < 120 ? `${Math.round(s)} s` : s < 7200 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);
const usd = x => (x == null ? '?' : '$' + (x >= 100 ? x.toFixed(2) : x.toPrecision(5)));

export async function check(input, {fetch = globalThis.fetch, now = Date.now()} = {}) {
  const at = new Date(now).toISOString(), raw = String(input ?? '').trim(), out = {schema: SCHEMA, input: raw, at};
  const answer = (verdict, why, extra = {}) => ({...out, ...extra, verdict, live: verdict === 'live', why});
  let symbol = raw.toUpperCase(), token = null;
  if (/^0x[0-9a-fA-F]{40}$/.test(raw)) {
    try { token = await tokenOf(fetch, raw); } catch (e) { return answer('unknown', `could not read token ${raw}: ${e.message}`); }
    if (!token.verified) return answer('unknown', `${raw} is not a Robinhood stock token (it does not use Robinhood's token beacon), so its price is not checked`, {token});
    symbol = String(token.symbol || '').toUpperCase();
  } else if (!/^[A-Z][A-Z0-9.]{0,9}$/.test(symbol)) return answer('unknown', 'give a stock symbol (TSLA) or a Robinhood Chain token address (0x...)');
  out.symbol = symbol; if (token) out.token = token;

  const sess = session(now); out.session = sess;
  let dir; try { dir = await directory(fetch); } catch (e) { return answer('unknown', `Chainlink's feed directory is unreadable: ${e.message}`); }
  const {f245, f247} = feedsFor(dir, symbol);
  if (!f245) return answer('unknown', `no Chainlink 24/5 feed for ${symbol} on Robinhood Chain`, {feed: null});
  let feed; try { feed = await readFeed(fetch, f245); } catch (e) { return answer('unknown', `the ${symbol} feed is unreadable: ${e.message}`); }
  const ageS = Math.max(0, (now - feed.updatedAtMs) / 1000);
  out.feed = {name: feed.name, proxy: feed.proxy, description: feed.description, price: feed.price, updatedAt: feed.updatedAt, ageS: Math.round(ageS),
    heartbeatS: feed.heartbeatS, deviationPct: feed.deviationPct};
  if (f247) { try { const g = await readFeed(fetch, f247); out.feed247 = {name: g.name, proxy: g.proxy, price: g.price, updatedAt: g.updatedAt, ageS: Math.round((now - g.updatedAtMs) / 1000)}; } catch { out.feed247 = {name: f247.name, proxy: f247.proxy, error: 'unreadable'}; } }

  let perp = null; try { perp = await perpDrift(fetch, symbol, feed.updatedAtMs, now); } catch (e) { perp = {market: perpName(symbol), error: e.message}; }
  if (perp && perp.driftPct != null) perp.fair = feed.price * (perp.mark / perp.atUpdate);
  out.perp = perp ? {...perp, driftPct: pct(perp.driftPct)} : {market: null, note: `no 24/7 perp for ${symbol} on Hyperliquid's xyz market: no 24/7 reference`};
  const drift = perp?.driftPct ?? null, moved = drift == null ? '' : `; the 24/7 perp has moved ${drift >= 0 ? '+' : ''}${pct(drift)}% since then (fair now ≈ ${usd(perp.fair)})`;
  const last = `Chainlink's 24/5 price ${usd(feed.price)} was last updated ${ago(ageS)} ago`;

  if (sess.state === 'unknown') return answer('unknown', sess.why);
  if (sess.state === 'closed') return answer('closed', `market closed (${sess.why}). ${last}${moved}. Next regular session: ${sess.nextRegularOpen || 'not in this calendar'}.`);

  // Market hours: a halt freezes the stock while the feed's market status still reads open (Chainlink: halts are not flagged).
  const t = et(now);
  const read = async (url, parse, asText) => { const r = await fetch(url, {headers: {'user-agent': 'Mozilla/5.0 (stock-token-live/1)'}, signal: AbortSignal.timeout(15000)});
    if (!r.ok) throw Error('answered ' + r.status); return parse(asText ? await r.text() : await r.json()); };
  const [ny, nq] = await Promise.allSettled([read(NYSE_HALTS_URL, parseNyse, false), read(HALTS_URL, parseHalts, true)]);
  const lists = {nyse: ny.status === 'fulfilled' ? 'read' : String(ny.reason?.message || ny.reason), nasdaqTrader: nq.status === 'fulfilled' ? 'read' : String(nq.reason?.message || nq.reason)};
  if (ny.status !== 'fulfilled' && nq.status !== 'fulfilled')
    return answer('unknown', `neither halt list could be read (NYSE: ${lists.nyse}; Nasdaq Trader: ${lists.nasdaqTrader}), so a halt can't be ruled out. ${last}${moved}.`, {halt: {error: 'both lists unreadable', lists}});
  const halt = {...haltFor([...(ny.value || []), ...(nq.value || [])], symbol, t.date, t.clockS), lists};
  out.halt = halt;
  const partial = ny.status !== 'fulfilled' || nq.status !== 'fulfilled' ? ` (only ${ny.status === 'fulfilled' ? "NYSE's" : "Nasdaq Trader's"} halt list could be read)` : '';
  if (halt.active) return answer('halted', `${symbol} is halted: ${halt.reason}, since ${halt.since}${halt.resumes ? `, resuming ${halt.resumes}` : ', no resumption listed yet'}. ${last}${moved}.`);

  const where = sess.state === 'regular' ? 'core session' : sess.state === 'extended' ? sess.why : `off-hours (${sess.why}; overnight venues are thin and their hours aren't published)`;
  // A symbol with a 24/7 perp whose price can't be read: the drift check can't run, so it can't be called live (Codex #264).
  // A symbol with no perp at all keeps the age-only answer below.
  if (perp && (perp.error || perp.driftPct == null) && ageS <= feed.heartbeatS + HEARTBEAT_GRACE_S)
    return answer('unknown', `${where}: the 24/7 perp reference (${perp.market}) couldn't be read (${perp.error || 'no price'}), so the feed can't be cross-checked. ${last}.`);
  if (ageS > feed.heartbeatS + HEARTBEAT_GRACE_S) return answer('stale', `${where}, but ${last}: past its ${ago(feed.heartbeatS)} heartbeat${moved}.`);
  if (drift != null && Math.abs(drift) > STALE_FACTOR * feed.deviationPct && ageS > MIN_AGE_S)
    return answer('stale', `${where}, but the feed isn't tracking: ${last}${moved}, more than ${STALE_FACTOR}x its ${feed.deviationPct}% update trigger.`);
  if (drift == null) return answer('live', `${where}; ${last}, within its ${ago(feed.heartbeatS)} heartbeat (no 24/7 perp to cross-check the move); no halt listed${partial}.`);
  return answer('live', `${where}; ${last}${moved}, inside its ${feed.deviationPct}% update trigger; no halt listed${partial}.`);
}
