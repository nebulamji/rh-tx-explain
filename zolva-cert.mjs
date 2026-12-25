// A trading agent's certificate (KB 12-04: "Zolva is where people trade… picks and shovels for agents that trade on those").
// Any published Zolva agent (any owner, not only Cats) gets a dated file New Jazz City read from Zolva's public API, signed
// with the City's certificate key (EIP-712, credit-cert.mjs): its results next to holding, Zolva's own hour-by-hour replay
// check (/verify, Zolva's open-source engine), its strategy fingerprint (a hash of its rules, never the rules), its last
// actions, and the wallet it names on Robinhood Chain, with the JazzCat that wallet belongs to when it is a Cat's own wallet.
// A desk, a copy-trader or another agent can check it without trusting a screenshot. 0.10 USD over x402.
export const AGENT_CERT_PRICE_MICRO = 100000;
const API = 'https://zolvaagent.app/api/public/v1', JAZZCATS = '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const low = a => String(a || '').toLowerCase();

export function zolvaSubject(q) {
  const id = low(q.get('zolva'));
  if (!UUID.test(id)) throw Error('Pass ?zolva=<a Zolva agent id> (from zolvaagent.app/agents/<id>).');
  return {kind: 'zolva-agent', id: BigInt('0x' + id.replace(/-/g, '')), agentId: id};
}

/// rpc(calls) -> eth_call results; reads the named wallet's ERC-6551 token() to tell a Cat's wallet from any other.
export async function fetchZolvaAgentFile(subject, {fetcher = fetch, rpc, now = Date.now()} = {}) {
  const get = path => fetcher(API + path, {headers: {accept: 'application/json', 'user-agent': 'NewJazzCity/1'}, signal: AbortSignal.timeout(8000)}).then(r => r.ok ? r.json() : null).catch(() => null);
  const [j, v] = await Promise.all([get(`/agents/${subject.agentId}/compact`), get(`/agents/${subject.agentId}/verify`)]);
  const a = j?.agent;
  if (!a || low(a.id) !== subject.agentId) throw Error('Zolva did not return this agent (it must be published on Zolva); nothing was charged.');
  const acct = a.palisecAccount && /^0x[0-9a-fA-F]{40}$/.test(a.palisecAccount.address || '') ? {chainId: a.palisecAccount.chainId ?? null, address: low(a.palisecAccount.address)} : null;
  let jazzCat = null;
  if (acct && Number(acct.chainId) === 4663 && rpc) {
    const [t] = await rpc([['eth_call', [{to: acct.address, data: '0xfc0c546a'}, 'latest']]]).catch(() => [null]);   // token() on a Tokenbound account
    if (typeof t === 'string' && t.length >= 2 + 192 && BigInt('0x' + t.slice(2, 66)) === 4663n && low('0x' + t.slice(90, 130)) === JAZZCATS) jazzCat = Number(BigInt('0x' + t.slice(130, 194)));
  }
  return {schema: 'njc-trading-agent-file/v1', readAt: new Date(now).toISOString(),
    source: {agent: `${API}/agents/${subject.agentId}`, verify: `${API}/agents/${subject.agentId}/verify`, engine: 'Zolva (zolvaagent.app), open source'},
    agent: {id: a.id, name: a.userText?.name ?? a.name ?? null, strategy: a.strategyName ?? a.strategy ?? null, markets: a.markets ?? [], venue: a.venue ?? null,
      paper: a.paper !== false, status: a.status ?? null, startCapitalUsd: a.startCapitalUsd ?? null, valueUsd: a.valueUsd ?? null, returnPct: a.returnPct ?? null,
      holdingReturnPct: a.holdingReturnPct ?? null, vsHoldingPts: a.vsHoldingPts ?? null, maxDrawdownPct: a.maxDrawdownPct ?? null, trades: a.trades ?? null,
      hoursRun: a.hoursRun ?? null, createdAt: a.createdAt ?? null, fingerprint: a.fingerprint?.sha256 ?? null, fingerprintVersion: a.fingerprint?.version ?? null},
    verify: v ? {status: v.status ?? null, method: v.method ?? null, hoursReplayed: v.hoursReplayed ?? null, hoursVerified: v.hoursVerified ?? null,
      hoursDiffering: v.hoursDiffering ?? null, trades: v.trades ?? null, firstHour: v.firstHour ?? null, lastHour: v.lastHour ?? null} : {status: 'unavailable'},
    lastActions: (j.decisions || []).slice(-6).map(d => ({at: d.at, market: d.market, action: d.action})),
    wallet: acct ? {...acct, jazzCat} : null,
    note: a.paper === false ? 'Real-money results as Zolva reports them.' : 'Paper trading with virtual money, as Zolva reports it. Past results do not predict future results. Not investment advice.'};
}
