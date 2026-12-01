import test from 'node:test';
import assert from 'node:assert/strict';
import {secp256k1} from '@noble/curves/secp256k1';
import {ed25519} from '@noble/curves/ed25519';
import {keccak_256} from '@noble/hashes/sha3';
import {getAddressDecoder} from '@solana/addresses';
import {catLegs, bindLeg, registerTx, personalHash, recoverSigner, legMessage, arcRaetoLeg, LEG_CHAINS} from './legs.mjs';
import {EVM, CHAIN_KEYS} from './chains.mjs';

const hex = b => '0x' + Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
const CAT1 = '0x1479be07e26976fd712db34f7bc1b8ac523f806e', CITY = '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906', SOLPAY = 'BifYmwXuP9jBY4YZSACwcNAhcNabKcxzgkMxCUJZq8gL';
const DELEGATED = '0xef010063c0c19a282a1b52b07dd5a65b58948a07dae32b';
// Fake per-chain RPC: code[address] (default plain '0x'), owners[agentId].
function chainFetcher({code = {}, owners = {}, simulate} = {}) {
  return async (url, init) => {
    const calls = JSON.parse(init.body);
    return new Response(JSON.stringify(calls.map(c => {
      if (c.method === 'eth_getCode') return {jsonrpc: '2.0', id: c.id, result: code[c.params[0].toLowerCase()] ?? '0x'};
      if (c.method === 'eth_call' && c.params[0].data.startsWith('0x6352211e')) { const id = BigInt('0x' + c.params[0].data.slice(10)).toString(); return owners[id] ? {jsonrpc: '2.0', id: c.id, result: '0x' + owners[id].slice(2).padStart(64, '0')} : {jsonrpc: '2.0', id: c.id, error: {code: 3, message: 'revert'}}; }
      if (c.method === 'eth_call' && c.params[0].data.startsWith('0xf2c298be')) return {jsonrpc: '2.0', id: c.id, result: simulate ?? '0x' + (1225847).toString(16).padStart(64, '0')};
      return {jsonrpc: '2.0', id: c.id, error: {code: 3, message: 'revert'}};
    })), {headers: {'content-type': 'application/json'}});
  };
}
function evmKey() { const priv = secp256k1.utils.randomPrivateKey(); const pub = secp256k1.getPublicKey(priv, false); return {priv, address: hex(keccak_256(pub.slice(1)).slice(12))}; }
function sign(priv, message) { const s = secp256k1.sign(personalHash(message), priv); return hex(new Uint8Array([...s.toCompactRawBytes(), 27 + s.recovery])); }
const house = {cat: '1', owner: CITY, holderEOA: CITY, epoch: '2', rhWallet: CAT1, projectOwned: true, agentId: 26063};
const leg = (r, n) => r.legs.find(l => l.network === n);

test('house Cat: RH pays the City, other EVM chains pay the City wallet, the Cat wallet is never quoted off Robinhood Chain', async () => {
  const r = await catLegs(house, {cityWallet: CITY, solPayTo: SOLPAY, fetcher: chainFetcher({code: {[CITY]: DELEGATED}})});
  assert.deepEqual(r.legs.map(l => l.network), ['rh', 'base', 'bnb', 'eth', 'arb', 'solana', 'arc']);
  assert.equal(leg(r, 'rh').payee, CITY);
  for (const n of ['base', 'bnb', 'eth', 'arb']) { assert.equal(leg(r, n).payee, CITY); assert.notEqual(leg(r, n).payee, CAT1); assert.match(leg(r, n).catWalletHere, /^not deployed/); }
  assert.equal(leg(r, 'solana').payee, SOLPAY);
  assert.deepEqual(r.registrations, [{agentId: 26063, agentRegistry: 'eip155:4663:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432'}]);
});
test('holder Cat: plain-wallet holder is paid on every EVM chain; no Solana payee until bound', async () => {
  const h = evmKey();
  const r = await catLegs({...house, cat: '569', owner: h.address, holderEOA: h.address, projectOwned: false, agentId: null, rhWallet: '0x' + '9'.repeat(40)}, {cityWallet: CITY, solPayTo: SOLPAY, fetcher: chainFetcher()});
  assert.equal(leg(r, 'rh').payee, '0x' + '9'.repeat(40));
  for (const n of ['base', 'bnb', 'eth', 'arb']) assert.equal(leg(r, n).payee, h.address);
  assert.equal(leg(r, 'solana').payee, null); assert.match(leg(r, 'solana').refusal, /binds one/);
});
test('contract holder or a foreign contract at the address: no payee is quoted', async () => {
  const safe = '0x' + 'a'.repeat(40);
  const r = await catLegs({...house, owner: safe, holderEOA: null, projectOwned: false}, {cityWallet: CITY, fetcher: chainFetcher()});
  for (const n of ['base', 'bnb', 'eth', 'arb']) assert.equal(leg(r, n).payee, null);
  const h = evmKey();
  const r2 = await catLegs({...house, owner: h.address, holderEOA: h.address, projectOwned: false}, {cityWallet: CITY, fetcher: chainFetcher({code: {[h.address]: '0x6080604052'}})});
  assert.equal(leg(r2, 'base').payee, null); assert.match(leg(r2, 'base').refusal, /contract/);
});
test('bound legs follow the ownership epoch: a sale, or a sell-and-buy-back, leaves them stale', async () => {
  const a = evmKey(), acct = evmKey();
  const row = {chain: 'base', account: acct.address, epoch: '2', holder: a.address, agent_id: null};
  const facts = {...house, cat: '7', owner: a.address, holderEOA: a.address, projectOwned: false};
  const live = await catLegs(facts, {rows: [row], fetcher: chainFetcher()});
  assert.equal(leg(live, 'base').payee, acct.address); assert.equal(leg(live, 'base').source, 'bound');
  const back = await catLegs({...facts, epoch: '4'}, {rows: [row], fetcher: chainFetcher()}); // A sold to B, then bought back: same address, new epoch
  assert.equal(leg(back, 'base').payee, a.address); assert.equal(leg(back, 'base').source, 'holder-wallet');
  assert.deepEqual(back.stale.map(s => s.network), ['base']);
});
test('a bound agent appears in registrations only when that chain\'s registry says the account holds it', async () => {
  const a = evmKey(), acct = evmKey();
  const row = {chain: 'bnb', account: acct.address, epoch: '2', holder: a.address, agent_id: '421098'};
  const facts = {...house, cat: '7', owner: a.address, holderEOA: a.address, projectOwned: false, agentId: null};
  const ok = await catLegs(facts, {rows: [row], fetcher: chainFetcher({owners: {'421098': acct.address}})});
  assert.deepEqual(ok.registrations, [{agentId: 421098, agentRegistry: 'eip155:56:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432'}]);
  const bad = await catLegs(facts, {rows: [row], fetcher: chainFetcher({owners: {'421098': a.address}})});
  assert.deepEqual(bad.registrations, []); assert.equal(leg(bad, 'bnb').agent.verified, false);
});
test('bind: message first, then holder plus account signatures; wrong signer, Cat wallet and stale time are refused', async () => {
  const h = evmKey(), acct = evmKey(), now = 1795400000000, at = 1795400000;
  const facts = {...house, cat: '7', owner: h.address, holderEOA: h.address, projectOwned: false};
  const first = await bindLeg({chain: 'base', account: acct.address}, facts, {now});
  assert.equal(first.at, at); assert.match(first.sign, /Ownership epoch: 2/); assert.equal(first.signers.length, 2);
  const msg = first.sign;
  const done = await bindLeg({chain: 'base', account: acct.address, at, holderSignature: sign(h.priv, msg), accountSignature: sign(acct.priv, msg)}, facts, {now, fetcher: chainFetcher()});
  assert.equal(done.row.account, acct.address); assert.equal(done.row.epoch, '2'); assert.equal(done.row.holder, h.address);
  await assert.rejects(bindLeg({chain: 'base', account: acct.address, at, holderSignature: sign(acct.priv, msg), accountSignature: sign(acct.priv, msg)}, facts, {now, fetcher: chainFetcher()}), /current holder/);
  await assert.rejects(bindLeg({chain: 'base', account: acct.address, at, holderSignature: sign(h.priv, msg), accountSignature: sign(h.priv, msg)}, facts, {now, fetcher: chainFetcher()}), /control/);
  await assert.rejects(bindLeg({chain: 'base', account: CAT1}, facts, {now}), /Robinhood Chain only/);
  await assert.rejects(bindLeg({chain: 'rh', account: acct.address}, facts, {now}), /Robinhood Chain uses/);
  await assert.rejects(bindLeg({chain: 'base', account: acct.address, at: at - 3600}, facts, {now}), /stale/);
  const self = await bindLeg({chain: 'arb', account: h.address, at, holderSignature: sign(h.priv, legMessage({cat: '7', chain: 'arb', account: h.address, epoch: '2', holder: h.address, at}))}, facts, {now, fetcher: chainFetcher()});
  assert.equal(self.row.account, h.address);
});
test('bind Solana: Ed25519 signature from the Solana key over the same message', async () => {
  const h = evmKey(), sk = ed25519.utils.randomPrivateKey(), pub = ed25519.getPublicKey(sk), account = getAddressDecoder().decode(pub);
  const facts = {...house, cat: '7', owner: h.address, holderEOA: h.address, projectOwned: false}, now = 1795400000000, at = 1795400000;
  const {sign: msg} = await bindLeg({chain: 'solana', account}, facts, {now});
  const solSig = hex(ed25519.sign(new TextEncoder().encode(msg), sk));
  const done = await bindLeg({chain: 'solana', account, at, holderSignature: sign(h.priv, msg), accountSignature: solSig}, facts, {now, fetcher: chainFetcher()});
  assert.equal(done.row.account, account);
  await assert.rejects(bindLeg({chain: 'solana', account, at, holderSignature: sign(h.priv, msg), accountSignature: hex(ed25519.sign(new TextEncoder().encode(msg + 'x'), sk))}, facts, {now, fetcher: chainFetcher()}), /control/);
});
test('register tx: unsigned ERC-8004 register(string) on the chain\'s registry, simulated, never sent', async () => {
  const a = evmKey(), uri = 'https://njc-tx-explain.departmentofjazz.workers.dev/agents/cat/7.json';
  const t = await registerTx({chain: 'base', account: a.address, uri}, {fetcher: chainFetcher()});
  assert.equal(t.chainId, 8453); assert.equal(t.to, '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432'); assert.ok(t.data.startsWith('0xf2c298be'));
  assert.ok(new TextDecoder().decode(Uint8Array.from(t.data.slice(138).match(/../g).map(b => parseInt(b, 16)))).startsWith(uri));
  assert.equal(t.simulatedAgentId, '1225847'); assert.equal(t.signed, false); assert.equal(t.sent, false);
  await assert.rejects(registerTx({chain: 'rh', account: a.address, uri}), /base, bnb/);
});
test('signature recovery round-trips', () => { const k = evmKey(); assert.equal(recoverSigner('hi', sign(k.priv, 'hi')), k.address); assert.equal(recoverSigner('hi', '0x12'), null); });

// Raeto on Arc, slice 2a (journey 12-01): the Cat's Arc presence is its Raeto account, never an on-chain payee.
test('Arc: a Raeto account entry, never an on-chain payee or account, and Arc stays out of the EVM chains', async () => {
  const r = await catLegs(house, {cityWallet: CITY, solPayTo: SOLPAY, fetcher: chainFetcher({code: {[CITY]: DELEGATED}})});
  const arc = leg(r, 'arc');
  assert.equal(arc.chain, 'eip155:5042');
  assert.equal(arc.kind, 'raeto-account');
  assert.equal(arc.payee, null, 'no raw transfer is ever quoted on Arc');
  assert.equal(arc.account, null, 'the Cat address is not presented as an Arc account');
  assert.equal(arc.raeto.account, CAT1, 'the Raeto account is the Cat wallet address, lowercase');
  assert.match(arc.refusal, /never be moved/);
  assert.match(arc.raeto.payVia, /Raeto Pay/);
  assert.equal(EVM.arc, undefined); assert.ok(!CHAIN_KEYS.includes('arc')); assert.ok(!LEG_CHAINS.includes('arc'));
  for (const l of r.legs) if (l.network !== 'rh') assert.notEqual(l.payee, CAT1, `the Cat wallet is never a payee on ${l.network}`);
});

test('Arc: the entry needs no chain read (it answers the same when every RPC is down)', async () => {
  const down = async () => { throw Error('rpc down'); };
  const r = await catLegs(house, {cityWallet: CITY, solPayTo: SOLPAY, fetcher: down});
  assert.deepEqual(leg(r, 'arc'), arcRaetoLeg(house));
  assert.equal(leg(r, 'rh').payee, CITY, 'the Robinhood Chain leg is unchanged');
});

test('Arc cannot be bound as a leg', async () => {
  const h = evmKey();
  await assert.rejects(bindLeg({chain: 'arc', account: h.address}, {...house, owner: h.address, projectOwned: false}), /Arc is not a bindable leg/);
  await assert.rejects(bindLeg({chain: 'arc', account: CAT1}, house), /not a bindable leg/);
});
