import test from 'node:test';
import assert from 'node:assert/strict';
const {default: worker} = await import('./worker.mjs');
// QHooks refuses the City's EVM referrer on Solana ("Invalid referrer"): Solana plans go without it, EVM plans keep it.
test('qhooks_trade: the City referrer goes on EVM chains, never on Solana', async () => {
  const sent = [], checks = [], gated = [], real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://qhooks.com/mcp')) { const p = JSON.parse(init.body).params; (p.name === 'prepare_trade' ? sent : checks).push(p.arguments);
      return new Response('data: ' + JSON.stringify({jsonrpc: '2.0', id: 1, result: {structuredContent: {ok: true}, content: [{type: 'text', text: '{}'}]}}) + '\n'); }
    // R1's gates answer clean here (goplus-gate.test.mjs covers their refusals): GoPlus on EVM, RugCheck on Solana
    if (String(url).startsWith('https://api.gopluslabs.io/')) { gated.push('goplus'); const t = new URL(url).searchParams.get('contract_addresses'); return Response.json({code: 1, result: {[t]: {is_honeypot: '0', buy_tax: '0', sell_tax: '0', is_open_source: '1'}}}); }
    if (String(url).startsWith('https://api.rugcheck.xyz/')) { gated.push('rugcheck'); return Response.json({score: 1, risks: []}); }
    return real(url, init);
  };
  try {
    const call = args => worker.fetch(new Request('https://w.example/mcp' + (args.chain === 'solana' ? '?actions=on' : ''), {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'qhooks_trade', arguments: args}})}), {}, {waitUntil: () => {}});
    await call({chain: 'solana', token: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', side: 'buy', amountIn: '1000000', trader: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'});
    await call({chain: '8453', token: '0x6d082feb98559525f3999751c3289f398b33cbc7', side: 'buy', amountIn: '1', trader: '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906'});
    assert.equal(sent.length, 2);
    assert.ok(!('referrer' in sent[0]), 'no referrer on Solana');
    assert.match(String(sent[1].referrer), /^0x[0-9a-fA-F]{40}$/, 'the City referrer on EVM');
    assert.deepEqual(checks, [{chain: '8453', token: '0x6d082feb98559525f3999751c3289f398b33cbc7', request: false}], 'QProof (stored evidence only) before the EVM buy; none on Solana');
    assert.deepEqual(gated, ['rugcheck', 'goplus'], 'R1: RugCheck before the Solana buy, GoPlus before the EVM buy');
  } finally { globalThis.fetch = real; }
});

// shell + review-2 12-09: the launch link went out for a fake $JAZZ too, with the City as its referrer.
test('qhooks_launch: never a copycat\'s link; an ordinary coin still gets one', async () => {
  const asked = [], real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://qhooks.com/mcp')) { const p = JSON.parse(init.body).params; asked.push(p);
      return new Response('data: ' + JSON.stringify({jsonrpc: '2.0', id: 1, result: {structuredContent: {link: 'https://qhooks.com/create'}, content: [{type: 'text', text: '{}'}]}}) + '\n'); }
    return real(url, init);
  };
  try {
    const call = args => worker.fetch(new Request('https://w.example/mcp', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'qhooks_launch', arguments: args}})}), {}, {waitUntil() {}}).then(r => r.json());
    for (const bad of [{name: 'Downbeat', ticker: 'JAZZ'}, {name: 'Downbeat', ticker: 'JA2Z'}, {name: 'Downbeat', ticker: 'QH00KS'}, {name: 'New Jazz City', ticker: 'BEAT'}, {name: 'Official $JAZZ', ticker: 'BEAT'}, {name: 'Downbeat', ticker: 'JАZZ'}, {name: 'Downbeat'}, {}]) {
      const r = await call(bad); assert.equal(r.result.isError, true, JSON.stringify(bad)); assert.equal(asked.length, 0, 'QHooks was not asked'); }
    const fine = await call({name: 'Downbeat', ticker: 'BEAT'}); assert.ok(!fine.result.isError); assert.deepEqual([asked.length, asked[0].name, asked[0].arguments.ticker], [1, 'prepare_launch', 'BEAT']);
  } finally { globalThis.fetch = real; }
});

test('R1: a GoPlus honeypot buy is refused before QHooks is asked for a plan; a sell of it still gets one', async () => {
  const sent = [], real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://qhooks.com/mcp')) { const p = JSON.parse(init.body).params; if (p.name === 'prepare_trade') sent.push(p.arguments);
      return new Response('data: ' + JSON.stringify({jsonrpc: '2.0', id: 1, result: {structuredContent: {ok: true}, content: [{type: 'text', text: '{}'}]}}) + '\n'); }
    if (String(url).startsWith('https://api.gopluslabs.io/')) { const t = new URL(url).searchParams.get('contract_addresses'); return Response.json({code: 1, result: {[t]: {is_honeypot: '1', sell_tax: '1'}}}); }
    return real(url, init);
  };
  try {
    const call = side => worker.fetch(new Request('https://w.example/mcp', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
      name: 'qhooks_trade', arguments: {chain: '8453', token: '0x6d082feb98559525f3999751c3289f398b33cbc7', side, amountIn: '1', trader: '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906'}}})}), {}, {waitUntil() {}}).then(r => r.json());
    const buy = await call('buy');
    assert.equal(buy.result.isError, true); assert.match(JSON.stringify(buy.result), /honeypot/); assert.equal(sent.length, 0, 'no plan asked for');
    await call('sell'); assert.equal(sent.length, 1, 'a sell is never gated');
  } finally { globalThis.fetch = real; }
});
