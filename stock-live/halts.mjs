// Vendored from github.com/newjazzcity/stock-token-live @ 49b72b9 (MIT, New Jazz City). Change it there, then copy here.
// Trading halts, from the exchanges' own public lists, read together:
//   - NYSE's current trade halts (JSON): https://www.nyse.com/api/trade-halts/current (NYSE, NYSE American and Nasdaq names;
//     "current" halts only, with the resumption time once known);
//   - Nasdaq Trader's halts list (RSS): https://www.nasdaqtrader.com/rss.aspx?feed=tradehalts (rows for NASDAQ, NYSE, NYSE Arca,
//     AMEX, with reason codes: https://www.nasdaqtrader.com/Trader.aspx?id=TradeHaltCodes; it keeps old rows too).
// Coverage, stated plainly: two exchange lists, not a consolidated tape. If only one can be read the answer says so.
// Why it matters: Chainlink's 24/5 guide says halts are not flagged in its market status ("Trading Halts Are Not Explicitly
// Flagged", https://docs.chain.link/data-streams/rwa-streams/24-5-us-equities-user-guide).

export const HALTS_URL = 'https://www.nasdaqtrader.com/rss.aspx?feed=tradehalts', NYSE_HALTS_URL = 'https://www.nyse.com/api/trade-halts/current';
export const CODES = {
  T1: 'news pending', T2: 'news released', T3: 'news and resumption times', T5: 'single-stock trading pause', T6: 'extraordinary market activity',
  T7: 'single-stock pause / quotation-only period', T8: 'exchange-traded fund halt', T12: 'additional information requested by Nasdaq',
  H4: 'non-compliance', H9: 'not current', H10: 'SEC trading suspension', H11: 'regulatory concern', LUDP: 'volatility trading pause',
  LUDS: 'volatility trading pause (straddle condition)', M: 'volatility trading pause', MWC1: 'market-wide circuit breaker, level 1',
  MWC2: 'market-wide circuit breaker, level 2', MWC3: 'market-wide circuit breaker, level 3', O1: 'operations halt', D: 'security deletion',
  IPO1: 'IPO not yet trading',
};
// Codes that stay in force until a regulator or the exchange lifts them: an older row with no resumption is still reported.
const STANDING = new Set(['H4', 'H9', 'H10', 'H11', 'T12']);

const tag = (s, name) => { const m = new RegExp(`<ndaq:${name}>([^<]*)</ndaq:${name}>`).exec(s); return m ? m[1].trim() : ''; };
const iso = mdy => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(mdy || ''); return m ? `${m[3]}-${m[1]}-${m[2]}` : null; };

// The rows of the RSS, oldest-format-safe (no XML library: the feed is flat).
export function parseHalts(xml) {
  if (typeof xml !== 'string' || !xml.includes('<ndaq:IssueSymbol>')) {
    if (typeof xml === 'string' && /<channel>/.test(xml) && /<ndaq:numItems>0</.test(xml)) return [];
    throw Error('not a Nasdaq Trader halts feed');
  }
  return xml.split('<item>').slice(1).map(it => ({
    symbol: tag(it, 'IssueSymbol').toUpperCase(), name: tag(it, 'IssueName'), market: tag(it, 'Market'), code: tag(it, 'ReasonCode'),
    haltDate: iso(tag(it, 'HaltDate')), haltTime: tag(it, 'HaltTime').slice(0, 8), resumeDate: iso(tag(it, 'ResumptionDate')),
    resumeTradeTime: tag(it, 'ResumptionTradeTime').slice(0, 8),
    source: 'Nasdaq Trader',
  })).filter(r => r.symbol);
}
// NYSE's current halts: every row is a halt in force unless its resumption time has passed.
export function parseNyse(j) {
  const list = j?.results?.tradeHalts;
  if (!Array.isArray(list)) throw Error('not NYSE\'s trade-halts answer');
  return list.map(h => ({symbol: String(h.symbol || '').toUpperCase(), name: h.issuerName || '', market: h.sourceExchange || '', code: null, reasonText: h.reason || '',
    haltDate: h.formatedHaltDate || null, haltTime: String(h.formatedHaltTime || '').slice(0, 8), resumeDate: h.formatedResumptionDate || null,
    resumeTradeTime: String(h.formatedResumptionTime || '').slice(0, 8), current: true, source: 'NYSE'})).filter(r => r.symbol);
}

// Is `symbol` halted at ET date/time `today`/`clock` ("HH:MM:SS"; "HH:MM" reads as :00)? Active when:
//   - a row from today (or one of NYSE's current halts) has no resumption trade time yet, or a resumption later than now; or
//   - an older row with a standing code (SEC suspension, regulatory concern, ...) has no resumption at all.
// A halt is superseded by any resumption, on either list, that came after it and has already passed (Codex #264).
export function haltFor(rows, symbol, today, clock) {
  const mine = rows.filter(r => r.symbol === String(symbol).toUpperCase());
  const pad = t => (t || '00:00:00').length === 5 ? t + ':00' : (t || '00:00:00').slice(0, 8);
  const at = (d, t) => `${d} ${pad(t)}`, now = at(today, clock);
  const resumedAt = r => r.resumeTradeTime ? at(r.resumeDate || r.haltDate, r.resumeTradeTime) : null;
  const lastResume = mine.map(resumedAt).filter(x => x && x <= now).sort().at(-1) || null;
  for (const r of mine.sort((a, b) => at(b.haltDate, b.haltTime).localeCompare(at(a.haltDate, a.haltTime)))) {
    const resumed = resumedAt(r) && resumedAt(r) <= now;
    if (lastResume && at(r.haltDate, r.haltTime) < lastResume) continue; // trading resumed after this halt
    const label = r.code ? `${r.code}${CODES[r.code] ? ` (${CODES[r.code]})` : ''}` : (r.reasonText || 'halt');
    if (r.current && !resumed && at(r.haltDate, r.haltTime) <= now)
      return {active: true, since: `${r.haltDate} ${r.haltTime} ET`, code: r.code, reason: label, market: r.market, source: r.source,
        resumes: r.resumeTradeTime ? `${r.resumeDate || r.haltDate} ${r.resumeTradeTime} ET` : null, ...(r.haltDate < today ? {standing: true} : {})};
    if (r.current) continue;
    if (r.haltDate === today && at(r.haltDate, r.haltTime) <= now && !resumed)
      return {active: true, since: `${r.haltDate} ${r.haltTime} ET`, code: r.code, reason: label, market: r.market, source: r.source,
        resumes: r.resumeTradeTime ? `${r.resumeDate || r.haltDate} ${r.resumeTradeTime} ET` : null};
    if (r.haltDate && r.haltDate < today && STANDING.has(r.code) && !r.resumeTradeTime)
      return {active: true, since: `${r.haltDate} ${r.haltTime} ET`, code: r.code, reason: label, market: r.market, source: r.source, resumes: null, standing: true};
  }
  const last = mine[0];
  return {active: false, lastListed: last ? {since: `${last.haltDate} ${last.haltTime} ET`, code: last.code, resumed: last.resumeTradeTime ? `${last.resumeDate || last.haltDate} ${last.resumeTradeTime} ET` : null} : null};
}
