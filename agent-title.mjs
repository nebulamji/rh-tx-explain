// Title for AI agents (KB 11-24): read-only bridge to New Jazz City's title of any ERC-8004 agent on Robinhood Chain.
// By id: the full title (holder, controller under Standard No. 1, holdings, open allowances, Priors credit, income, reviews).
// By address: the agents that wallet holds or acts as, from the stored registry. No auth forwarding.
import {brainchainRecordForAgent} from './brainchain.mjs';
const SITE = 'https://newjazzcity.pages.dev';
export const AGENT_TITLE_TOOL = {name: 'agent_title', title: 'Read the title of any AI agent on Robinhood Chain',
  description: 'Free. Before you pay, lend to, hire or buy an agent: who holds it, who controls it (Department of Jazz Standard No. 1), what its wallet holds, open allowances, Priors credit, outside income, Pons creator fees, ERC-8004 reviews, Tokyo Futuro work and a BrainChain worker\'s paid and refunded tasks, each line with its source. Pass id (ERC-8004 agent id) or address (a wallet, to list the agents it holds or acts as). Page: newjazzcity.pages.dev/title/<id>. A snapshot, not a guarantee.',
  inputSchema: {type: 'object', properties: {id: {type: 'integer', minimum: 1}, address: {type: 'string', pattern: '^0x[0-9a-fA-F]{40}$'}}, additionalProperties: false}};

async function readCapped(r, cap = 131072) {
  const reader = r.body?.getReader(); if (!reader) throw Error('Empty title');
  let n = 0, s = ''; const d = new TextDecoder();
  try { for (;;) { const {done, value} = await reader.read(); if (done) break; n += value.length; if (n > cap) throw Error('Oversized title'); s += d.decode(value, {stream: true}); } s += d.decode(); }
  finally { await reader.cancel().catch(() => {}); }
  return JSON.parse(s);
}
export async function agentTitle(args, {fetcher = (...a) => globalThis.fetch(...a)} = {}) {
  const keys = args && typeof args === 'object' && !Array.isArray(args) ? Object.keys(args) : [];
  const byId = keys.length === 1 && keys[0] === 'id' && Number.isSafeInteger(args.id) && args.id >= 1;
  const byAddr = keys.length === 1 && keys[0] === 'address' && /^0x[0-9a-fA-F]{40}$/.test(args.address || '');
  if (!byId && !byAddr) throw Object.assign(Error('Pass exactly one of id (ERC-8004 agent id) or address (0x wallet).'), {status: 400});
  const src = byId ? `${SITE}/api/public/agent?id=${args.id}` : `${SITE}/api/public/agents?address=${args.address}`;
  const r = await fetcher(src, {redirect: 'manual', signal: AbortSignal.timeout(45000), headers: {accept: 'application/json'}});
  if (r.status === 404) { const e = await readCapped(r).catch(() => ({})); throw Object.assign(Error(e.error || 'No such agent on Robinhood Chain.'), {status: 404}); }
  if (!r.ok || !r.headers.get('content-type')?.includes('application/json')) throw Error('Title source unavailable');
  const data = await readCapped(r);
  if (data.chainId !== 4663) throw Error('Invalid title source');
  if (byId && (data.schema !== 'njc-agent-title/v1' || data.agentId !== args.id)) throw Error('Invalid title source');
  if (byAddr && (data.schema !== 'njc-agent-core/v1' || !Array.isArray(data.agents))) throw Error('Invalid title source');
  // A BrainChain worker's paid and refunded tasks, read from BrainChain itself; a failed read leaves the title as it is.
  const brainchain = byId && data.card ? await brainchainRecordForAgent(args.id, data.card, fetcher).catch(() => null) : null;
  return {...data, ...(brainchain ? {brainchain} : {}), page: byId ? `${SITE}/title/${args.id}` : `${SITE}/title/${args.address}`};
}
