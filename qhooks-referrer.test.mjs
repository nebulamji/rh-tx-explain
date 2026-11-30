import test from 'node:test';
import assert from 'node:assert/strict';
const {default: worker} = await import('./worker.mjs');
// QHooks refuses the City's EVM referrer on Solana ("Invalid referrer"): Solana plans go without it, EVM plans keep it.
test('qhooks_trade: the City referrer goes on EVM chains, never on Solana', async () => {
  const sent = [], checks = [], real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://qhooks.com/mcp')) { const p = JSON.parse(init.body).params; (p.name === 'prepare_trade' ? sent : checks).push(p.arguments);
      return new Response('data: ' + JSON.stringify({jsonrpc: '2.0', id: 1, result: {structuredContent: {ok: true}, content: [{type: 'text', text: '{}'}]}}) + '\n'); }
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
  } finally { globalThis.fetch = real; }
});
