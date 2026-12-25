// A JazzCat's Zolva autoportfolio on its City record (KB 12-04: "Zolva is where people trade… integrate our explorer and our
// cats trading… with Zolva"). The Cat's own wallet names a Zolva agent on Palisec AgentLinks (cat_zolva "link") and the agent
// names the Cat's wallet back (its Palisec account): then the record shows that agent's results, Zolva's own hour-by-hour
// replay check (/verify: each hour re-run on Zolva's open-source engine and compared with what it recorded), and its last
// actions (market and buy/sell/hold, never the rules behind them). Paper agents trade virtual money; the record says so.
import {onchainZolva} from './cat-zolva.mjs';

const API = 'https://zolvaagent.app/api/public/v1', ID = /^[0-9a-f-]{36}$/;
const get = (fetcher, path) => fetcher(API + path, {headers: {accept: 'application/json', 'user-agent': 'NewJazzCity/1'}, signal: AbortSignal.timeout(6000)})
  .then(r => r.ok ? r.json() : null).catch(() => null);
const low = a => String(a || '').toLowerCase();

/// rpc(method, params) -> result; fetcher like fetch. null when the Cat has no on-chain Zolva link.
export async function zolvaRecord(wallet, {rpc, fetcher = fetch} = {}) {
  const id = await onchainZolva(low(wallet), rpc).catch(() => null);
  if (!ID.test(id || '')) return null;
  const [j, v] = await Promise.all([get(fetcher, `/agents/${id}/compact`), get(fetcher, `/agents/${id}/verify`)]);
  const a = j?.agent;
  if (!a) return {agentId: id, error: 'Zolva did not answer for this agent right now.'};
  const both = low(a.palisecAccount?.address) === low(wallet);
  return {source: 'Zolva (zolvaagent.app, open source): the trading agent this Cat\'s own wallet names on Palisec AgentLinks, read from Zolva\'s public API',
    linked: both ? 'both ways: the Cat\'s wallet names the agent on chain and the agent names the Cat\'s wallet; the link goes with the Cat if it is sold'
      : 'half: the Cat\'s wallet names this agent, but the agent does not name the Cat\'s wallet yet',
    agent: {id: a.id, name: a.userText?.name ?? a.name, strategy: a.strategyName ?? a.strategy, markets: a.markets, venue: a.venue, paper: a.paper !== false,
      status: a.status, valueUsd: a.valueUsd, returnPct: a.returnPct, holdingReturnPct: a.holdingReturnPct, vsHoldingPts: a.vsHoldingPts,
      maxDrawdownPct: a.maxDrawdownPct, trades: a.trades, hoursRun: a.hoursRun, url: a.url || `https://zolvaagent.app/agents/${a.id}`},
    verify: v ? {status: v.status, hoursReplayed: v.hoursReplayed, hoursVerified: v.hoursVerified, hoursDiffering: v.hoursDiffering, trades: v.trades,
      check: `${API}/agents/${id}/verify`} : {status: 'unavailable'},
    fingerprint: a.fingerprint?.sha256 ?? null,
    lastActions: (j.decisions || []).slice(-6).map(d => ({at: d.at, market: d.market, action: d.action})),
    note: a.paper === false ? 'Real-money results from Zolva. Past results do not predict future results. Not investment advice.'
      : 'Paper trading with virtual money (Zolva). Past results do not predict future results. Not investment advice.'};
}
