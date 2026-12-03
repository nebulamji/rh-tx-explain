// Autoportfolios through Zolva (zolvaagent.app; open trading-agent infrastructure on Robinhood Chain, KB 12-03). Zolva
// agents trade tokenized US stocks, ETFs and crypto once an hour, write down why, are backtested before launch and are
// compared with simply holding. This is the free read for any agent or Cat: the best published agents, one agent's record,
// what the agents agree on, and the markets. Paper results are simulated: never investment advice.
const API = 'https://zolvaagent.app/api/public/v1';
const ID = /^[0-9a-f-]{36}$/;
const get = (fetcher, path) => fetcher(API + path, {headers: {accept: 'application/json', 'user-agent': 'NewJazzCity/1'}})
  .then(async r => { if (!r.ok) throw Error(`Zolva answered ${r.status}`); return r.json(); });

export const AUTOPORTFOLIO_TOOL = {name: 'autoportfolio', title: 'Autoportfolios: trading agents for stocks, ETFs and crypto on Robinhood Chain (Zolva)',
  description: 'Free. Trading agents that decide once an hour on tokenized US stocks, ETFs and crypto on Robinhood Chain, each with its reasons and its result next to simply holding (Zolva). action "top": the best published agents. "agent": one agent\'s record (id from top). "consensus": what the agents agree on now. "markets": the markets they trade. Paper results are simulated, not investment advice. Real money runs from your own wallet on zolvaagent.app.',
  inputSchema: {type: 'object', additionalProperties: false, required: ['action'], properties: {
    action: {type: 'string', enum: ['top', 'agent', 'consensus', 'markets']},
    id: {type: 'string', description: 'a Zolva agent id (from top)'},
    limit: {type: 'integer', minimum: 1, maximum: 20}}}};

const row = a => ({id: a.id, name: a.userText?.name ?? a.name, strategy: a.strategyName ?? a.strategy, markets: a.markets, paper: a.paper,
  returnPct: a.returnPct, holdingReturnPct: a.holdingReturnPct, vsHoldingPts: a.vsHoldingPts, maxDrawdownPct: a.maxDrawdownPct,
  trades: a.trades, hoursRun: a.hoursRun, url: a.url});

export async function autoportfolio(a = {}, {fetcher = fetch} = {}) {
  const base = {schema: 'njc-autoportfolio/v1', source: 'Zolva (zolvaagent.app), open source', note: 'Paper results are simulated. Past results do not predict future results. Not investment advice.'};
  if (a.action === 'top') {
    const j = await get(fetcher, '/agents');
    return {...base, agents: (j.agents || []).slice(0, Math.min(20, Number(a.limit) || 8)).map(row)};
  }
  if (a.action === 'agent') {
    if (!ID.test(String(a.id || ''))) throw Object.assign(Error('id is a Zolva agent id from action "top"'), {code: 400});
    const j = await get(fetcher, '/agents/' + a.id);
    const ag = j.agent || j;
    return {...base, agent: row(ag), decisions: (j.decisions || ag.decisions || []).slice(-12)};
  }
  if (a.action === 'consensus') return {...base, consensus: await get(fetcher, '/consensus')};
  if (a.action === 'markets') { const j = await get(fetcher, '/markets'); return {...base, markets: (j.markets || j).slice?.(0, 40) ?? j}; }
  throw Object.assign(Error('action is top, agent, consensus or markets'), {code: 400});
}
