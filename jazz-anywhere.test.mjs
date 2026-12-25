// One-step $JAZZ from Base or Solana (jazz-anywhere.mjs): real Relay quotes read 2026-11-28, saved as fixtures, then
// tampered one field at a time. Every tampered step must be refused; nothing is ever posted to Relay but /quote.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {jazzFromAnywhere, creatorTaxBps, parseUnits, RELAY} from './jazz-anywhere.mjs';
import {orderId} from './relay-order.mjs';

const fx = n => JSON.parse(readFileSync(new URL(`./fixtures/relay-quote-${n}.json`, import.meta.url)));
const Q = {permit: fx('base-usdc-permit'), eth: fx('base-eth'), susdc: fx('sol-usdc'), ssol: fx('sol-sol')};
const T = '0xabababababababababababababababababababab', S = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const VALID_BEFORE = Q_PERMIT_VALID_BEFORE(), NOW = (VALID_BEFORE - 300) * 1000, clock = () => NOW;   // inside the saved authorization's window
function Q_PERMIT_VALID_BEFORE() { return Number(JSON.parse(readFileSync(new URL('./fixtures/relay-quote-base-usdc-permit.json', import.meta.url))).steps[0].items[0].data.sign.value.validBefore); }
const ARGS = {permit: {from: 'base', usdc: '5', trader: T}, eth: {from: 'base', eth: '0.002', trader: T},
  susdc: {from: 'solana', usdc: '5', trader: S, recipient: T}, ssol: {from: 'solana', sol: '0.03', trader: S, recipient: T}};
// Relay's GET /chains (read-only; the depository pin re-checks it at quote time) and each chain's real depository code
// (saved 12-01: its keccak is the hash pinned in EVM_ORIGINS, so the code check runs for real here).
const CHAINS = JSON.parse(readFileSync(new URL('./fixtures/relay-chains-20261202.json', import.meta.url)));
const DEPO = '0x4cd00e387622c35bddb9b4c962c136462338bc31', DEPO_CODE = c => readFileSync(new URL(`./fixtures/relay-depository-code-${c}.hex`, import.meta.url), 'utf8').trim();
const rpcFor = (chain, over = {}) => async (m, p) => over[m] ? over[m](p) : m === 'eth_getCode' ? (String(p[0]).toLowerCase() === DEPO ? DEPO_CODE(chain) : '0x') : m === 'eth_call' ? '0x' : null;
function relay(q, mut, seen = [], chains = CHAINS) {
  return async (url, init) => { if (String(url).endsWith('/chains')) { seen.push({url}); return new Response(JSON.stringify(chains), {status: 200}); }
    seen.push({url, body: JSON.parse(init.body)}); const c = structuredClone(q); mut?.(c); return new Response(JSON.stringify(c), {status: 200}); };
}
const run = (k, mut, deps = {}, args = ARGS[k]) => jazzFromAnywhere(args, {fetcher: relay(Q[k], mut), clock, ...(args?.from === 'base' ? {baseRpc: rpcFor('base')} : {}), ...deps});
const item = q => q.steps[0].items[0];
// After a deliberate change to the order terms: recompute the order id the way Relay does and carry it into the step,
// so the test reaches the one check it is about (slippage, deadline) instead of the order-id commitment.
function rebind(q) {
  const id = orderId(q.protocol.v2.orderData); q.protocol.v2.orderId = id; const it = item(q).data;
  if (typeof it.data === 'string' && it.data.startsWith('0x49290c1c')) it.data = it.data.slice(0, 74) + id.slice(2);
  if (it.instructions) it.instructions[0].data = it.instructions[0].data.slice(0, 32) + id.slice(2);
}

test('each origin becomes ONE unsigned step; only /quote (and, for a native deposit, the read-only GET /chains) is called', async () => {
  for (const [k, kind] of [['permit', 'signature'], ['eth', 'transaction'], ['susdc', 'solanaTransaction'], ['ssol', 'solanaTransaction']]) {
    const seen = [], r = await jazzFromAnywhere(ARGS[k], {fetcher: relay(Q[k], null, seen), clock, ...(ARGS[k].from === 'base' ? {baseRpc: rpcFor('base')} : {})});
    assert.equal(r.oneStep, true); assert.equal(r.stepCount, 1); assert.equal(r.step.kind, kind, k);
    assert.equal(r.receive.chainId, 4663); assert.equal(r.receive.token, '0x1f243c6638a6becd787f326b240227687a3835bc'); assert.equal(r.receive.recipient, T);
    assert.ok(BigInt(r.receive.minimum) > 0n && BigInt(r.receive.minimum) < BigInt(r.receive.expected));
    assert.equal(r.signed, false); assert.equal(r.broadcast, false); assert.match(r.custody, /never holds/);
    // /quote, plus (for a native deposit only) the read-only GET /chains that re-checks the pinned depository
    assert.equal(seen.length, kind === 'transaction' ? 2 : 1); assert.equal(seen[0].url, 'https://api.relay.link/quote');
    if (kind === 'transaction') { assert.equal(seen[1].url, 'https://api.relay.link/chains'); assert.equal(r.depository.codehash, '0x77df38a47ee0c4453bc1bdc5f322712f0104ba1d97c4798dd49f16d4ed2e6256'); }
    assert.equal(seen[0].body.destinationChainId, 4663); assert.equal(seen[0].body.recipient, T);
    assert.equal(seen[0].body.usePermit, k === 'permit' ? true : undefined);
  }
});

test('base + usdc: the one signature is a USDC ReceiveWithAuthorization to Relay, and the agent submits it', async () => {
  const r = await run('permit');
  assert.equal(r.step.sign.primaryType, 'ReceiveWithAuthorization'); assert.equal(r.step.sign.domain.verifyingContract, '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913');
  assert.ok(RELAY.baseApprovalProxies.has(r.step.sign.message.to)); assert.equal(r.step.sign.message.value, '5000000');
  assert.match(r.step.submit.url, /^https:\/\/api\.relay\.link\/execute\/permits\?signature=/); assert.match(r.step.submit.how, /New Jazz City does not/);
  assert.equal(r.step.expiresAt, new Date(VALID_BEFORE * 1000).toISOString()); assert.equal(r.expiresAt, r.step.expiresAt); assert.equal(r.transactions, undefined);
  assert.ok(r.notChecked.some(x => /link from request to order is Relay's/.test(x)));
  // a complete eth_signTypedData_v4 payload: the standard domain type is included even though Relay leaves it out
  assert.equal(Q.permit.steps[0].items[0].data.sign.types.EIP712Domain, undefined);
  assert.deepEqual(r.step.sign.types.EIP712Domain.map(f => f.name + ':' + f.type), ['name:string', 'version:string', 'chainId:uint256', 'verifyingContract:address']);
  assert.deepEqual(r.step.sign.domain, {name: 'USD Coin', version: '2', chainId: 8453, verifyingContract: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'});
  assert.match(r.step.status, /^https:\/\/api\.relay\.link\/intents\/status\?requestId=0x/);
});

test('every tampered Base USDC authorization is refused', async () => {
  const s = q => item(q).data.sign, cases = [
    q => { s(q).domain.chainId = 1; }, q => { s(q).domain.verifyingContract = '0x' + '1'.repeat(40); }, q => { s(q).domain.name = 'USDC'; },
    q => { s(q).primaryType = 'TransferWithAuthorization'; s(q).types.TransferWithAuthorization = s(q).types.ReceiveWithAuthorization; delete s(q).types.ReceiveWithAuthorization; },
    q => { s(q).types.Extra = [{name: 'x', type: 'uint256'}]; }, q => { s(q).types.ReceiveWithAuthorization[1].name = 'spender'; },
    q => { s(q).value.from = '0x' + '2'.repeat(40); }, q => { s(q).value.to = '0x' + '3'.repeat(40); }, q => { s(q).value.value = '5000001'; },
    q => { s(q).value.nonce = '0x1234'; }, q => { s(q).value.validBefore = VALID_BEFORE + 7200; }, q => { s(q).value.validBefore = NOW / 1000 - 1; },
    q => { s(q).value.validAfter = NOW / 1000 + 60; }, q => { item(q).data.post.endpoint = '/execute/anything'; }, q => { item(q).data.post.body.kind = 'permit2'; },
    q => { s(q).signatureKind = 'eip191'; }, q => { item(q).data.post.body.requestId = '0x' + 'e'.repeat(64); },
    q => { s(q).domain.salt = '0x' + '1'.repeat(64); }, q => { s(q).types.EIP712Domain = [{name: 'name', type: 'string'}]; },
  ];
  for (const [i, mut] of cases.entries()) await assert.rejects(run('permit', mut), /refused/, 'case ' + i);
});

test('base + eth: one deposit to Relay\'s Base depository, exactly the amount, from the trader; tampering refused', async () => {
  const r = await run('eth');
  assert.equal(r.step.transaction.to, RELAY.baseDepository); assert.equal(r.step.transaction.value, '2000000000000000');
  assert.deepEqual(r.transactions, [r.step.transaction]); assert.equal(r.simulation.ran, true, 'the origin-chain rpc the depository pin needs also simulates');
  const d = q => item(q).data, cases = [
    q => { d(q).to = '0x' + '4'.repeat(40); }, q => { d(q).value = '2000000000000001'; }, q => { d(q).chainId = 1; }, q => { d(q).from = '0x' + '5'.repeat(40); },
    q => { d(q).data = d(q).data.slice(0, 34) + '6'.repeat(40) + d(q).data.slice(74); }, q => { d(q).data = '0xa9059cbb' + d(q).data.slice(10); }, q => { d(q).data += '00'; },
    q => { d(q).data = d(q).data.slice(0, 74) + 'f'.repeat(64); },   // a deposit for another order
  ];
  for (const [i, mut] of cases.entries()) await assert.rejects(run('eth', mut), /refused/, 'case ' + i);
});

test('solana: only Relay\'s depository program, the trader the only signer, the vault, the asset and the exact amount', async () => {
  for (const k of ['susdc', 'ssol']) {
    const r = await run(k); assert.equal(r.step.feePayer, S); assert.ok(r.step.instructions.every(i => i.programId === RELAY.solProgram));
    assert.match(r.simulation.why, /your wallet simulates/);
  }
  const ins = q => item(q).data.instructions, cases = [
    q => { ins(q).push({programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', keys: [], data: ''}); },
    q => { ins(q)[0].programId = '11111111111111111111111111111111'; },
    q => { ins(q)[0].keys.push({pubkey: 'F7p3dFrjRTbtRp8FRF6qHLomXbKRBzpvBLjtQcfcgmNe', isSigner: true, isWritable: true}); },
    q => { ins(q)[0].keys = ins(q)[0].keys.filter(k => k.pubkey !== RELAY.solVault); },
    q => { ins(q)[0].keys = ins(q)[0].keys.filter(k => k.pubkey !== 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'); },
    q => { ins(q)[0].data = '00'.repeat(8) + ins(q)[0].data.slice(16); },
    q => { const h = ins(q)[0].data; ins(q)[0].data = h.slice(0, 16) + '414b4c0000000000' + h.slice(32); },
    q => { ins(q).push(structuredClone(ins(q)[0])); },
    q => { ins(q)[0].data = ins(q)[0].data.slice(0, 32) + 'f'.repeat(64); },   // a deposit for another order
    q => { ins(q).unshift({programId: 'ComputeBudget111111111111111111111111111111', keys: [], data: '03' + 'ff'.repeat(8)}); },   // a priority fee the trader would pay
    q => { ins(q)[0].keys[5].pubkey = 'F7p3dFrjRTbtRp8FRF6qHLomXbKRBzpvBLjtQcfcgmNe'; },   // someone else's token account as the source
    q => { ins(q)[0].keys[6].pubkey = 'F7p3dFrjRTbtRp8FRF6qHLomXbKRBzpvBLjtQcfcgmNe'; },   // a destination that is not Relay's vault account
    q => { ins(q)[0].keys[2].pubkey = 'F7p3dFrjRTbtRp8FRF6qHLomXbKRBzpvBLjtQcfcgmNe'; },   // credited to another depositor
    q => { ins(q)[0].keys[0].pubkey = 'F7p3dFrjRTbtRp8FRF6qHLomXbKRBzpvBLjtQcfcgmNe'; },   // not Relay's depository account
    q => { ins(q)[0].keys[6].isWritable = false; }, q => { ins(q)[0].keys[2].isSigner = true; },
    q => { const k = ins(q)[0].keys; [k[3], k[4]] = [k[4], k[3]]; },   // right accounts, wrong order
  ];
  for (const [i, mut] of cases.entries()) await assert.rejects(run('susdc', mut), /refused/, 'case ' + i);
  // a SOL deposit instruction offered for a USDC plan (and back) is refused by its discriminator
  await assert.rejects(jazzFromAnywhere(ARGS.susdc, {fetcher: relay(Q.ssol, q => { q.details.currencyIn = structuredClone(Q.susdc.details.currencyIn); }), clock}), /refused/);
});

test('every origin: wrong output, chain, recipient, input, minimum, app fee or a huge impact is refused; impact over 10% warns', async () => {
  const cases = [
    q => { q.details.currencyOut.currency.address = '0x' + '7'.repeat(40); }, q => { q.details.currencyOut.currency.chainId = 8453; },
    q => { q.details.recipient = '0x' + '8'.repeat(40); }, q => { q.details.currencyIn.amount = '1'; }, q => { q.details.currencyIn.currency.chainId = 1; },
    q => { delete q.details.currencyOut.minimumAmount; }, q => { q.details.currencyOut.minimumAmount = '0'; },
    q => { q.fees.app = {amount: '1000', amountUsd: '0.10'}; }, q => { q.details.totalImpact = {percent: '-30'}; },
  ];
  for (const k of Object.keys(Q)) for (const [i, mut] of cases.entries()) await assert.rejects(run(k, mut), /refused/, k + ' case ' + i);
  const r = await run('eth', q => { q.details.totalImpact = {percent: '-12.5'}; }); assert.match(r.impactWarning, /12\.5%/);
  assert.equal((await run('eth')).impactWarning, undefined);
});

test('more than one step, or a USDC answer that is not one signature, comes back as NOT_ONE_STEP (the worker falls back to two Base transactions)', async () => {
  await assert.rejects(run('permit', q => { q.steps.push(structuredClone(q.steps[0])); }), e => e.code === 'NOT_ONE_STEP');
  await assert.rejects(run('permit', q => { q.steps[0].kind = 'transaction'; }), e => e.code === 'NOT_ONE_STEP');
  await assert.rejects(run('permit', q => { q.steps[0].items.push(structuredClone(q.steps[0].items[0])); }), e => e.code === 'NOT_ONE_STEP');
});

test('the order Relay fills must be the one shown: payment, refunds, output, no calls or fee legs, same request', async () => {
  const od = q => q.protocol.v2.orderData, cases = [
    q => { delete q.protocol; }, q => { q.protocol.v2.orderId = '0x12'; }, q => { q.requestId = '0x' + 'd'.repeat(64); }, q => { q.steps[0].requestId = '0x' + 'd'.repeat(64); },
    q => { od(q).inputs[0].payment.amount = '1'; }, q => { od(q).inputs[0].payment.chainId = 'ethereum'; }, q => { od(q).inputs.push(structuredClone(od(q).inputs[0])); },
    q => { od(q).inputs[0].refunds[0].recipient = '0x' + 'c'.repeat(40); }, q => { od(q).inputs[0].refunds[1].recipient = '0x' + 'c'.repeat(40); },
    q => { od(q).output.payments[0].recipient = '0x' + 'c'.repeat(40); }, q => { od(q).output.payments[0].minimumAmount = '1'; },
    q => { od(q).output.payments[0].currency = '0x' + 'c'.repeat(40); }, q => { od(q).output.payments.push(structuredClone(od(q).output.payments[0])); },
    q => { od(q).output.calls = [{to: '0x' + 'c'.repeat(40), data: '0x'}]; }, q => { od(q).fees = [{recipient: '0x' + 'c'.repeat(40), amount: '1'}]; },
  ];
  for (const k of Object.keys(Q)) for (const [i, mut] of cases.entries()) await assert.rejects(run(k, mut), /refused/, k + ' case ' + i);
  const r = await run('eth'); assert.equal(r.orderId, Q.eth.protocol.v2.orderId); assert.match(r.status, /requestId=0x/);
  assert.equal(r.orderDeadline, new Date(Q.eth.protocol.v2.orderData.output.deadline * 1000).toISOString());
});

test('the order id must commit to the terms (recomputed as Relay does); minimum within slippage; order still open', async () => {
  for (const k of Object.keys(Q)) {
    assert.equal(orderId(Q[k].protocol.v2.orderData), Q[k].protocol.v2.orderId, k + ' fixture commits');
    await assert.rejects(run(k, q => { q.protocol.v2.orderData.salt = '1'; }), /does not commit/, k);   // terms changed, id kept
    await assert.rejects(run(k, q => { q.protocol.v2.orderData.output.payments[0].expectedAmount = '1'; rebind(q); }), /expected output/, k);
    const low = q => { const m = (BigInt(q.details.currencyOut.amount) * 9000n / 10000n).toString(); q.details.currencyOut.minimumAmount = m; q.protocol.v2.orderData.output.payments[0].minimumAmount = m; rebind(q); };
    await assert.rejects(run(k, low), /below your 200 bps slippage/, k);
    await assert.rejects(run(k, q => { q.protocol.v2.orderData.output.deadline = Math.floor(NOW / 1000) + 30; rebind(q); }), /expired/, k);
    assert.equal((await run(k, q => rebind(q))).oneStep, true, k + ' rebind alone changes nothing');
  }
});

test('inputs: origin and asset, exactly one amount, bounds, Solana needs a 0x recipient, a contract wallet must name one', async () => {
  const bad = [[{from: 'polygon', usdc: '5', trader: T}, /from must be/], [{from: 'bnb', usdc: '5', trader: T}, /no one-step authorization/], [{from: 'base', sol: '1', trader: T}, /from must be/],
    [{from: 'base', usdc: '5', eth: '0.01', trader: T}, /exactly one amount/], [{from: 'base', trader: T}, /exactly one amount/],
    [{from: 'base', usdc: '0.5', trader: T}, /at least 1/], [{from: 'base', eth: '5', trader: T}, /cap/], [{from: 'solana', sol: '0.001', trader: S, recipient: T}, /minimum/],
    [{from: 'solana', usdc: '5', trader: S}, /recipient/], [{from: 'solana', usdc: '5', trader: T, recipient: T}, /Solana wallet/], [{from: 'base', usdc: '5', trader: S}, /trader/],
    [{from: 'base', usdc: '5', trader: T, slippageBps: 900}, /slippageBps/],
    [{from: 'solana', usdc: '5', trader: S, recipient: '0x' + '0'.repeat(40)}, /zero address/], [{from: 'base', eth: '0.002', trader: T, recipient: '0x' + '0'.repeat(40)}, /zero address/]];
  for (const [a, re] of bad) await assert.rejects(jazzFromAnywhere(a, {fetcher: relay(Q.permit), clock}), re, JSON.stringify(a));
  const code = c => async (m, p) => m === 'eth_getCode' ? (String(p?.[0]).toLowerCase() === DEPO ? DEPO_CODE('base') : c) : '0x';
  await assert.rejects(run('eth', null, {baseRpc: code('0x6080604052')}), /contract: pass recipient/);
  await assert.rejects(run('permit', null, {baseRpc: code('0x6080604052')}, {...ARGS.permit, recipient: T}), e => e.code === 'NOT_ONE_STEP');
  // conflicting amounts are refused before the wallet check, so a contract wallet never falls back with them
  await assert.rejects(run('permit', null, {baseRpc: code('0x6080604052')}, {...ARGS.permit, recipient: T, usdg: '5'}), e => e.code !== 'NOT_ONE_STEP' && /exactly one amount/.test(e.message));
  assert.equal((await run('permit', null, {baseRpc: code('0xef0100' + '9'.repeat(40))})).oneStep, true);   // EIP-7702 EOA
  const down = async () => { throw new Error('rpc down'); };   // an unknown wallet type never defaults the recipient
  await assert.rejects(run('eth', null, {baseRpc: down}), /could not check your Base wallet/);
  // with the origin chain unreadable, a native deposit can't have its depository checked (shell's pin 1): refused, fail closed
  await assert.rejects(run('eth', null, {baseRpc: down}, {...ARGS.eth, recipient: T}), /could not read the depository's code on Base/);
  assert.equal((await run('permit', null, {baseRpc: down}, {...ARGS.permit, recipient: T})).oneStep, true, 'a USDC authorization goes to Relay\'s proxy, not the depository');
  assert.equal(parseUnits('0.03', 9, {min: 1n, max: 10n ** 12n, name: 'sol'}), 30_000_000n);
});

test('the creator tax is read live and named; a failed read still names it and says so', async () => {
  const rec = '0x' + ('1f243c6638a6becd787f326b240227687a3835bc'.padStart(64, '0')) + '0'.repeat(64 * 7) + (330).toString(16).padStart(64, '0') + '0'.repeat(64 * 6);
  const rhRpc = async (m, p) => { assert.equal(m, 'eth_call'); assert.equal(p[0].data.slice(0, 10), '0x3cf28b5a'); return rec; };
  assert.equal(await creatorTaxBps(rhRpc), 330);
  const r = await run('permit', null, {rhRpc}); assert.equal(r.fees.creatorTaxBps, 330); assert.match(r.fees.creatorTax, /^3\.3% creator tax/); assert.match(r.fees.creatorTax, /inside the expected and minimum/);
  const f = await run('permit', null, {rhRpc: async () => { throw new Error('down'); }}); assert.equal(f.fees.creatorTaxBps, null); assert.match(f.fees.creatorTax, /3\.3% at launch; the live read failed/);
  await assert.rejects(creatorTaxBps(async () => '0x' + '0'.repeat(64 * 15)), /did not answer/);
});

test('base + eth is simulated with eth_call and a balance override; a revert is reported, not hidden', async () => {
  const calls = [], ok = async (m, p) => { calls.push([m, p]); return m === 'eth_getCode' ? (String(p[0]).toLowerCase() === DEPO ? DEPO_CODE('base') : '0x') : '0x'; };
  const r = await run('eth', null, {baseRpc: ok}); assert.deepEqual(r.simulation, {ran: true, ok: true, how: 'eth_call on the origin chain with the trader\'s balance overridden'});
  const sim = calls.find(c => c[0] === 'eth_call')[1]; assert.equal(sim[0].to, RELAY.baseDepository); assert.ok(BigInt(sim[2][T].balance) > BigInt(sim[0].value));
  const bad = async (m, p) => { if (m === 'eth_getCode') return String(p[0]).toLowerCase() === DEPO ? DEPO_CODE('base') : '0x'; throw new Error('execution reverted'); };
  const f = await run('eth', null, {baseRpc: bad}); assert.equal(f.simulation.ok, false); assert.match(f.simulation.error, /reverted/);
});

// Airport, arrive from every EVM chain Relay quotes (12-01 grid: tg/drafts/AIRPORT-GRID-20261202.md). Live Relay quotes
// for the test trader, saved 12-01; each chain's real depository code; Relay's /chains as read 12-01.
const QX = {'ethereum-usdc': fx('ethereum-usdc'), 'ethereum-eth': fx('ethereum-eth'), 'arbitrum-usdc': fx('arbitrum-usdc'), 'arbitrum-eth': fx('arbitrum-eth'), 'bnb-bnb': fx('bnb-bnb')};
const AX = {'ethereum-usdc': [{from: 'ethereum', usdc: '5', trader: T}, 'ethereum'], 'ethereum-eth': [{from: 'ethereum', eth: '0.002', trader: T}, 'ethereum'],
  'arbitrum-usdc': [{from: 'arbitrum', usdc: '5', trader: T}, 'arbitrum'], 'arbitrum-eth': [{from: 'arbitrum', eth: '0.002', trader: T}, 'arbitrum'], 'bnb-bnb': [{from: 'bnb', bnb: '0.01', trader: T}, 'bnb']};
const atPermit = k => () => (Number(QX[k].steps[0].items[0].data.sign.value.validBefore) - 300) * 1000;
const runX = (k, {mut, chains, rpc, seen = []} = {}) => { const [args, chain] = AX[k], permit = k.endsWith('usdc');
  return jazzFromAnywhere(args, {fetcher: relay(QX[k], mut, seen, chains), clock: permit ? atPermit(k) : () => (Number(QX[k].protocol.v2.orderData.inputs[0].refunds[0].deadline) - 3600) * 1000, baseRpc: rpc || rpcFor(chain)}); };

test('Airport: arrive from Ethereum, Arbitrum and BNB in one step, each checked for its own chain', async () => {
  for (const [k, chainId, asset] of [['ethereum-usdc', 1, 'USDC on Ethereum'], ['ethereum-eth', 1, 'ETH on Ethereum'], ['arbitrum-usdc', 42161, 'USDC on Arbitrum'], ['arbitrum-eth', 42161, 'ETH on Arbitrum'], ['bnb-bnb', 56, 'BNB on BNB Chain']]) {
    const seen = [], r = await runX(k, {seen});
    assert.equal(r.oneStep, true, k); assert.equal(r.spend.chainId, chainId); assert.equal(r.spend.asset, asset);
    assert.equal(r.receive.chainId, 4663); assert.equal(r.receive.token, '0x1f243c6638a6becd787f326b240227687a3835bc'); assert.equal(r.receive.recipient, T);
    assert.ok(BigInt(r.receive.minimum) > 0n && BigInt(r.receive.minimum) < BigInt(r.receive.expected));
    if (k.endsWith('usdc')) {
      assert.equal(r.step.kind, 'signature'); assert.equal(r.step.chainId, chainId); assert.equal(r.step.sign.domain.chainId, chainId);
      assert.equal(r.step.sign.domain.verifyingContract, chainId === 1 ? '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' : '0xaf88d065e77c8cc2239327c5edb3a432268e5831');
      assert.equal(seen.length, 1, 'an authorization needs no depository read');
    } else {
      assert.equal(r.step.kind, 'transaction'); assert.equal(r.step.transaction.chainId, chainId); assert.equal(r.step.transaction.to, RELAY.baseDepository);
      assert.equal(r.depository.codehash, {1: '0x27fed69438cf2a1e69f053e52d5ee6f9637963c44da6035fb9241063240c799e', 42161: '0x849d623d81c9334b401ae365455e32b0e248dc6af4e3a75b081b3d22114c24af', 56: '0xd3424b0a939bfc09770ae1c33b5e2c86ae295a4dde4c8d21f2aabf2d8674aeaf'}[chainId]);
      assert.equal(seen[1].url, 'https://api.relay.link/chains');
    }
  }
});

test("Airport: shell's pin 1, the depository is Relay's by address (GET /chains, now) and by code (pinned hash); each chain its own", async () => {
  // another chain's depository code (a different hash) on Arbitrum: refused
  await assert.rejects(runX('arbitrum-eth', {rpc: rpcFor('ethereum')}), /depository's code on Arbitrum is not the pinned code/);
  // Relay's /chains naming another depository for BNB: refused
  const moved = structuredClone(CHAINS); moved.chains.find(c => c.id === 56).protocol.v2.depository = '0x' + '7'.repeat(40);
  await assert.rejects(runX('bnb-bnb', {chains: moved}), /published depository on BNB Chain is not the pinned one/);
  // /chains without the chain: refused (fail closed)
  await assert.rejects(runX('ethereum-eth', {chains: {chains: []}}), /could not read Relay's published contracts for Ethereum/);
  // a quote whose deposit targets another chain id, or another address, is refused before any of that
  await assert.rejects(runX('ethereum-eth', {mut: q => { q.steps[0].items[0].data.chainId = 8453; }}), /not on Ethereum from the trader/);
  await assert.rejects(runX('bnb-bnb', {mut: q => { q.steps[0].items[0].data.to = '0x' + '4'.repeat(40); }}), /not Relay's published depository on BNB Chain/);
  // a USDC authorization for Base's USDC offered on Ethereum: refused
  await assert.rejects(runX('ethereum-usdc', {mut: q => { q.steps[0].items[0].data.sign.domain.verifyingContract = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'; }}), /not for USDC on Ethereum/);
  // BNB: USDC has no one-step authorization, so the route is BNB only, said in plain words
  await assert.rejects(jazzFromAnywhere({from: 'bnb', usdc: '5', trader: T}, {fetcher: relay(QX['bnb-bnb']), clock}), /no one-step authorization/);
});
