// halt_check copy names what its 402 takes (ticket halt-check-copy-usdc, 12-28). The ticket read only the body's accepts
// (Base and Solana USDC); the same 402 also offers USDG on Robinhood Chain in acceptsRobinhood and the v2 PAYMENT-REQUIRED
// header. The rails expected here are read from the worker's own 402, every field of it, with the chain stubbed (Cat #1 held
// by the City, as live). Every place that prices halt_check must name exactly those currencies on those networks.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker, {PAID_TOOLS, railsCopy} from './worker.mjs';

const CITY = '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906', O = 'https://njc.example';
const env = {CITY_WALLET: CITY}, ctx = {waitUntil() {}};
const word = a => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
// The chain as the 402 reads it: Cat #1's holder is the City (the house Cat), nothing else.
globalThis.fetch = async (u, init = {}) => {
  let body = null; try { body = JSON.parse(typeof init.body === 'string' ? init.body : 'null'); } catch {}
  const one = c => ({jsonrpc: '2.0', id: c.id, result: c.method === 'eth_call' ? (String(c.params?.[0]?.data || '').startsWith('0x6352211e') ? word(CITY) : '0x' + '0'.repeat(64))
    : c.method === 'eth_getCode' ? '0x' : c.method === 'eth_getLogs' ? [] : c.method === 'eth_chainId' ? '0x1237'
    : c.method === 'eth_getBlockByNumber' ? {number: '0x10', timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16), hash: '0x' + 'ab'.repeat(32)} : '0x1'});
  if (Array.isArray(body)) return Response.json(body.map(one));
  if (body?.jsonrpc) return Response.json(one(body));
  return new Response('{}', {status: 404});
};

// Asset and network to the words a payer reads. Anything else in the 402 fails the test (a rail the copy can't name).
const CURRENCY = {'0x5fc5360d0400a0fd4f2af552add042d716f1d168': 'USDG', '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913': 'USDC', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v': 'USDC'};
const NETWORK = {robinhood: 'Robinhood Chain', 'eip155:4663': 'Robinhood Chain', base: 'Base', 'eip155:8453': 'Base', solana: 'Solana', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp': 'Solana'};
const railOf = a => {
  const cur = CURRENCY[a.asset] ?? CURRENCY[String(a.asset).toLowerCase()], net = NETWORK[a.network];
  assert.ok(cur && net, `a rail the copy can't name: ${a.network} ${a.asset}`);
  return {rail: `${cur} on ${net}`, usd: Number(a.amount ?? a.maxAmountRequired) / 1e6};
};
async function haltRails() {
  const res = await worker.fetch(new Request(O + '/x402/halt-check?symbol=AAPL'), env, ctx);
  assert.equal(res.status, 402);
  const body = await res.json(), v2 = JSON.parse(Buffer.from(res.headers.get('payment-required'), 'base64').toString());
  const all = [...(body.accepts || []), ...(body.acceptsRobinhood || []), ...(v2.accepts || [])].map(railOf);
  assert.deepEqual([...new Set(all.map(r => r.usd))], [0.25], 'one price on every rail');
  return {rails: [...new Set(all.map(r => r.rail))].sort(), usd: all[0].usd, v1: (body.accepts || []).map(railOf).map(r => r.rail)};
}
// "0.25 USDG on Robinhood Chain, or 0.25 USDC on Base or Solana" -> the rails it names, and the prices it gives.
function railsNamed(text) {
  const rails = [], prices = new Set();
  for (const part of text.split(/, or |, /)) {
    const m = /^(?:(\d+(?:\.\d+)?) )?(USDG|USDC|\$JAZZ|USDT|ETH) on (.+)$/.exec(part.trim());
    assert.ok(m, `a payment clause the copy uses: "${part}"`);
    if (m[1]) prices.add(Number(m[1]));
    for (const net of m[3].split(' or ')) rails.push(`${m[2]} on ${net.trim()}`);
  }
  return {rails: [...new Set(rails)].sort(), prices: [...prices]};
}

test('the 402 itself: USDG on Robinhood Chain, USDC on Base and on Solana, 0.25 each; the body\'s accepts alone omits USDG', async () => {
  const {rails, usd, v1} = await haltRails();
  assert.deepEqual(rails, ['USDC on Base', 'USDC on Solana', 'USDG on Robinhood Chain']);
  assert.equal(usd, 0.25);
  assert.deepEqual(v1.sort(), ['USDC on Base', 'USDC on Solana'], 'the part the ticket read; USDG sits in acceptsRobinhood and the v2 header');
});

test('railsCopy names exactly the 402\'s rails at its price', async () => {
  const {rails, usd} = await haltRails(), t = PAID_TOOLS.find(x => x.route === 'halt-check');
  assert.equal(t.pays, railsCopy(t.price)); assert.equal(Number(t.price), usd);
  assert.deepEqual(railsNamed(t.pays), {rails, prices: [usd]});
});

test('every place that prices halt_check names the 402\'s currencies and networks, and no other', async () => {
  const {rails, usd} = await haltRails();
  const same = (where, clause) => { const n = railsNamed(clause); assert.deepEqual(n.rails, rails, where); for (const p of n.prices) assert.equal(p, usd, where); };
  const clauseOf = (where, text, re) => { const m = re.exec(text); assert.ok(m, `${where}: names a price`); return m[1]; };
  // MCP: the tool list (full) and find_tool, which hand agents the description.
  const mcp = async (method, params) => (await (await worker.fetch(new Request(O + '/mcp?full=1', {method: 'POST', headers: {'content-type': 'application/json', accept: 'application/json, text/event-stream'},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})}), env, ctx)).json()).result;
  const listed = (await mcp('tools/list', {})).tools.find(t => t.name === 'halt_check');
  same('MCP tools/list', clauseOf('MCP tools/list', listed.description, /^Paid, (.+?), over x402:/));
  const found = JSON.stringify(await mcp('tools/call', {name: 'find_tool', arguments: {query: 'is AAPL halted'}}));
  assert.ok(found.includes(listed.description.slice(0, 60)), 'find_tool returns the same description');
  // llms.txt: the halt-check line.
  const llms = await (await worker.fetch(new Request(O + '/llms.txt'), env, ctx)).text();
  const line = llms.split('\n').find(l => l.includes('/x402/halt-check?'));
  same('llms.txt', clauseOf('llms.txt', line, /\): (.+?)(?: · |$)/));
  // openapi: the read's description.
  const api = await (await worker.fetch(new Request(O + '/openapi.json'), env, ctx)).json();
  same('openapi', clauseOf('openapi', api.paths['/x402/halt-check'].get.description, /^Paid, (.+?), over x402:/));
  // The agent cards: JazzCat #1's names the halt check's price, Jazz.Bot's names the rails every read takes.
  const cat1 = await (await worker.fetch(new Request(O + '/agents/cat1.json'), env, ctx)).json();
  same('JazzCat #1 card', clauseOf('JazzCat #1 card', cat1.description, /Halt check for Stock Tokens against the exchanges own lists \((.+?)\)/));
  const njc = await (await worker.fetch(new Request(O + '/agents/njc.json'), env, ctx)).json();
  same('Jazz.Bot card', clauseOf('Jazz.Bot card', njc.description, /chain reads over x402 \((.+?)\):/));
  assert.match(njc.description, /Stock Token halt check 0\.25,/);
  // No place says the halt check is USDG only.
  for (const [where, text] of [['MCP', listed.description], ['llms.txt', line], ['JazzCat #1 card', cat1.description]])
    assert.doesNotMatch(text, /0\.25 USDG(?! on Robinhood Chain)/, where);
});
