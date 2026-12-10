import test from 'node:test';
import assert from 'node:assert/strict';
import {pumpLaunch, parseTx, b58decode, b58encode, PUMP_PROGRAM, PUMPPORTAL} from './pump.mjs';
import {ponsLaunch, PONS_FACTORY, RH_RPC, PAIRS} from './pons.mjs';
import {setKeyed} from './read-proxy.mjs';
import {coinRoute, JAZZCAT_RESULT, JAZZCAT_RESULT_HASH} from './coins.mjs';
import {keccak_256} from '@noble/hashes/sha3.js';
import {sel} from './montra.mjs';

const CREATOR = 'DURr6wSAiKTTNWNevt3DjxyczSm8WtaVzAtVmWroyFkw', MINT = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
// A minimal v0 transaction: 2 empty signatures; keys [payer, mint, program]; one instruction calling the program.
function fakeTx(payer = CREATOR, mint = MINT, program = PUMP_PROGRAM, sigs = 2) {
  const k = [payer, mint, program].map(b58decode);
  return Uint8Array.from([sigs, ...new Array(64 * sigs).fill(0), 0x80, sigs, 0, 1, 3, ...k[0], ...k[1], ...k[2], ...new Array(32).fill(7), 1, 2, 0, 0, 0]);
}
const pumpFetch = tx => async (u, init) => { assert.equal(u, PUMPPORTAL); const b = JSON.parse(init.body); assert.equal(b.action, 'create'); assert.equal(b.amount, 0); return new Response(tx, {status: 200}); };

test('base58 round trip and v0 parse', () => {
  assert.equal(b58encode(b58decode(CREATOR)), CREATOR);
  const p = parseTx(fakeTx()); assert.equal(p.signatures, 2); assert.equal(p.version, 0); assert.deepEqual(p.keys, [CREATOR, MINT, PUMP_PROGRAM]); assert.deepEqual(p.programs, [PUMP_PROGRAM]);
});

test('pump_launch: returns the checked, unsigned create transaction; refuses one that fails the checks', async () => {
  const args = {creator: CREATOR, mint: MINT, name: 'Downbeat', symbol: '$meow', metadataUri: 'https://w.example/coins/jazzcat.json'};
  const r = await pumpLaunch(args, {fetcher: pumpFetch(fakeTx())});
  assert.equal(r.status, 'ready'); assert.deepEqual(r.transaction.signers, [CREATOR, MINT]); assert.equal(r.coin.symbol, 'MEOW'); assert.equal(r.execution, false);
  assert.equal(Buffer.from(r.transaction.serialized, 'base64').length, fakeTx().length);
  for (const bad of [fakeTx(MINT, CREATOR), fakeTx(CREATOR, MINT, '11111111111111111111111111111111'), fakeTx(CREATOR, MINT, PUMP_PROGRAM, 1)])
    assert.equal((await pumpLaunch(args, {fetcher: pumpFetch(bad)})).code, 'check-failed');
  assert.equal((await pumpLaunch({...args, metadataUri: undefined}, {fetcher: () => { throw Error('no'); }})).status, 'needs-metadata');
  for (const bad of [{symbol: 'JAZZ'}, {symbol: '$jazzcat'}, {symbol: 'U5DG'}, {name: 'New Jazz City'}]) {   // 12-09: never a copycat, as pons_launch
    const r2 = await pumpLaunch({...args, ...bad}, {fetcher: () => { throw Error('no'); }}); assert.equal(r2.code, 'copycat', JSON.stringify(bad));
  }
  for (const a of [{...args, creator: '0xabc'}, {...args, mint: CREATOR}, {...args, symbol: 'TOO-LONG-SYMBOL'}, {...args, metadataUri: 'http://x'}, {...args, devBuySol: 9}])
    assert.equal((await pumpLaunch(a, {fetcher: () => { throw Error('no'); }})).status, 'refused');
});

// A fake Robinhood Chain RPC for the Pons factory reads and the simulation.
const CAT = '0x1479be07e26976fd712db34f7bc1b8ac523f806e', OWNER = '0xff122dfec6029510aa36996ec6f5a67c84d75bdb', TOKEN = 'cc'.repeat(20);
const w = x => BigInt(x).toString(16).padStart(64, '0');
function rhFetch({catWallet = false} = {}) {
  return async (u, init) => {
    assert.equal(u, RH_RPC);
    const calls = JSON.parse(init.body);
    return new Response(JSON.stringify(calls.map(c => {
      const p = c.params[0] || {}, d = p.data || '', to = String(p.to || c.params[0]).toLowerCase();
      let result = '0x';
      if (c.method === 'eth_getCode') result = catWallet ? '0x6080' : '0x';
      else if (d === '0x' + sel('launchFee()')) result = '0x' + w(500000000000000n);
      else if (d.startsWith('0x' + sel('previewLaunchEconomics(uint256,address)'))) result = '0x' + 'ee'.repeat(32);
      else if (d.startsWith('0x' + sel('approvedPairTokens(address)'))) result = '0x' + w(d.endsWith(PAIRS.JAZZ.slice(2).toLowerCase()) ? 0 : 1);
      else if (d === '0x' + sel('owner()')) result = catWallet ? '0x' + w(OWNER) : '0x';
      else if (d.startsWith('0x' + sel('execute(address,uint256,bytes,uint8)'))) result = '0x' + w(32) + w(32) + '0'.repeat(24) + TOKEN;
      else if (to === PONS_FACTORY.toLowerCase()) result = '0x' + '0'.repeat(24) + TOKEN;
      return {jsonrpc: '2.0', id: c.id, result};
    })), {status: 200});
  };
}
const base = {name: 'Downbeat', symbol: 'MEOW', logo: 'https://w.example/coins/jazzcat.jpg', twitter: 'https://x.com/JAZZCAT1_NFA'};   // not JAZZCAT: the copycat guard refuses it (shell 1:10 AM ET 12-02)

test('pons_launch: plain wallet sends launchToken with the fee; a Cat wallet is the deployer through execute(); $JAZZ refused until approved', async () => {
  const eoa = await ponsLaunch({...base, deployer: OWNER}, {fetcher: rhFetch()});
  assert.equal(eoa.status, 'ready'); assert.equal(eoa.transaction.to, PONS_FACTORY); assert.equal(BigInt(eoa.transaction.value), 500000000000000n);
  assert.ok(eoa.transaction.data.startsWith('0x' + sel('launchToken((string,string,string,string,(string,string,string,string,string),address,uint16,bool,bytes32,bytes32),uint256,address)')));
  assert.equal(eoa.pair, 'ETH'); assert.equal(eoa.predictedToken, '0x' + TOKEN); assert.equal(eoa.fees.to, OWNER);
  const cat = await ponsLaunch({...base, deployer: CAT}, {fetcher: rhFetch({catWallet: true})});
  assert.equal(cat.status, 'ready'); assert.equal(cat.transaction.from, OWNER); assert.equal(cat.transaction.to, CAT); assert.equal(cat.transaction.value, '0x0');
  assert.ok(cat.transaction.data.startsWith('0x' + sel('execute(address,uint256,bytes,uint8)') + PONS_FACTORY.slice(2).toLowerCase().padStart(64, '0') + w(500000000000000n)));
  assert.equal(cat.predictedToken, '0x' + TOKEN); assert.match(cat.via, /ERC-6551/);
  const jz = await ponsLaunch({...base, deployer: CAT, pair: '$JAZZ'}, {fetcher: rhFetch({catWallet: true})});
  assert.equal(jz.status, 'refused'); assert.equal(jz.code, 'pair-not-approved');
  for (const a of [{...base, deployer: 'nope'}, {...base, deployer: OWNER, logo: 'http://x'}, {...base, deployer: OWNER, pair: 'DOGE'}, {...base, deployer: OWNER, creatorTaxBps: 2000}])
    assert.equal((await ponsLaunch(a, {fetcher: rhFetch()})).status, 'refused');
});

test('coins: metadata document and picture for the City\'s own coins', async () => {
  const j = await coinRoute('/coins/jazzcat.json', 'https://w.example').json();
  assert.equal(j.symbol, 'JAZZCAT'); assert.equal(j.image, 'https://w.example/coins/jazzcat.jpg'); assert.match(j.description, /separate from \$JAZZ/);
  const img = coinRoute('/coins/jazzcat.jpg', 'https://w.example'); assert.equal(img.headers.get('content-type'), 'image/jpeg');
  assert.equal(coinRoute('/coins/nope.json', 'x').status, 404); assert.equal(coinRoute('/cat/1', 'x'), null);
});

test('coins: HEAD answers like GET with no body; the delivered job document hashes to the job\'s resultHash', async () => {
  const head = coinRoute('/coins/jazzcat.jpg', 'https://w.example', 'HEAD');
  assert.equal(head.status, 200); assert.equal(head.headers.get('content-type'), 'image/jpeg'); assert.equal(head.body, null);
  assert.equal(coinRoute('/coins/nope.jpg', 'x', 'HEAD').status, 404);
  const r = coinRoute('/coins/jazzcat/result.json', 'https://w.example'), body = await r.text();
  assert.equal(body, JAZZCAT_RESULT);
  const hex = '0x' + Array.from(keccak_256(new TextEncoder().encode(body)), b => b.toString(16).padStart(2, '0')).join('');
  assert.equal(hex, JAZZCAT_RESULT_HASH); assert.equal(hex, '0x97ffe96bcd017a42a2ed860744c82c2b922b3aa119c6443ef75f437e9486c3db');
  assert.equal(r.headers.get('x-result-hash'), JAZZCAT_RESULT_HASH);
  const doc = JSON.parse(body); assert.equal(doc.job, '56f7e3ad02f8'); assert.ok(doc.flaws.length >= 8);
  assert.equal(doc.launches.length, 3);
});

test('pons_launch: when the official node refuses the batch, the next node answers', async () => {
  let tries = 0; const inner = rhFetch();
  const f = async (u, init) => { if (u === RH_RPC) { tries++; return new Response('{"error":"batch refused"}', {status: 429}); } return inner(RH_RPC, init); };
  const r = await ponsLaunch({...base, deployer: OWNER}, {fetcher: f});
  assert.equal(r.status, 'ready'); assert.ok(tries >= 1); assert.equal(r.predictedToken, '0x' + TOKEN);
});

// 12-09 (feature audit): from Cloudflare the free nodes refused 2 of 3 live reads, so the City's keyed relay goes first; a relay
// that fails rests and the free nodes answer; the relay's URL (its token is in the path) never reaches the answer.
test('pons_launch: the keyed relay answers first; a failing relay rests, the free nodes answer, its URL is never shown', async () => {
  const K = 'https://relay.example/tok-abcdef0123456789abcdef', inner = rhFetch();
  setKeyed({RPC_KEYED: K});
  try {
    const seen = [];
    const ok = await ponsLaunch({...base, deployer: OWNER}, {fetcher: async (u, init) => { seen.push(u);
      if (u === K) return inner(RH_RPC, init);
      return new Response('You are using a public node: rate limited', {status: 429}); }});
    assert.equal(ok.status, 'ready'); assert.equal(ok.predictedToken, '0x' + TOKEN);
    assert.deepEqual([...new Set(seen)], [K]);   // both reads (factory batch, simulation) on the relay; no free node asked

    // review 7cd01e8 P3: the free nodes answer an empty list (no usable answer, no error), so the relay's own error is the one shown
    const down = async u => { throw Error(`connect ECONNREFUSED ${u}`); };
    const r1 = await ponsLaunch({...base, deployer: OWNER}, {fetcher: async (u, init) => u === K ? down(u) : new Response('[]', {status: 200})});
    assert.equal(r1.status, 'refused'); assert.equal(r1.code, 'unavailable');
    assert.match(r1.error, /ECONNREFUSED \[keyed node\]/);
    assert.ok(!JSON.stringify(r1).includes('tok-abcdef'), 'the relay token never reaches the answer');

    const seen2 = [];   // the relay is resting now: the free nodes alone are asked, and the official one answers
    const r2 = await ponsLaunch({...base, deployer: OWNER}, {fetcher: async (u, init) => { seen2.push(u); return u === K ? down(u) : inner(RH_RPC, init); }});
    assert.equal(r2.status, 'ready'); assert.ok(!seen2.includes(K));
  } finally { setKeyed({}); }
});

// review 7cd01e8: a relay that answers part of the batch hands the rest to the next node under their original ids (a Cat wallet
// still gets its owner's execute() plan); a busy relay (429 with a JSON list of errors) is not marked healthy and rests.
test('pons_launch: a partial relay answer is completed by the next node; a busy relay rests', async () => {
  const K = 'https://relay.example/tok-abcdef0123456789abcdef', inner = rhFetch({catWallet: true});
  setKeyed({RPC_KEYED: K});
  try {
    const partial = async (u, init) => {
      const res = await (await inner(RH_RPC, init)).json();
      if (u !== K) return new Response(JSON.stringify(res), {status: 200});
      // the relay drops both eth_getCode answers (ids 3 and 5 of the factory batch)
      return new Response(JSON.stringify(res.map(x => [3, 5].includes(x.id) ? {jsonrpc: '2.0', id: x.id, error: {code: -32005, message: 'limit'}} : x)), {status: 200});
    };
    const r = await ponsLaunch({...base, deployer: CAT}, {fetcher: partial});
    assert.equal(r.status, 'ready'); assert.equal(r.transaction.from.toLowerCase(), OWNER); assert.equal(r.transaction.to.toLowerCase(), CAT);

    setKeyed({}); setKeyed({RPC_KEYED: K});   // a fresh rest table
    const asked = [];
    const busy = async (u, init) => { asked.push(u); if (u === K) return new Response(JSON.stringify(JSON.parse(init.body).map(c => ({jsonrpc: '2.0', id: c.id, error: {code: -32005, message: 'rate limited'}}))), {status: 429});
      return inner(RH_RPC, init); };
    assert.equal((await ponsLaunch({...base, deployer: OWNER}, {fetcher: busy})).status, 'ready');
    const first = asked.length; assert.equal(asked.filter(u => u === K).length, 1);   // the simulation skipped the resting relay
    assert.equal((await ponsLaunch({...base, deployer: OWNER}, {fetcher: busy})).status, 'ready');
    assert.ok(!asked.slice(first).includes(K), 'a busy relay rests');
  } finally { setKeyed({}); }
});

// 11-27: a contract fee recipient that can't make the claim and transfer calls strands Pons fees (the $JAZZ splitter, 11-24).
test('pons_launch: warns when creatorFeeRecipient is a contract with no owner; refuses a blocklisted recipient', async () => {
  const SPLITTER = '0x6cf1456958a7853b4e9114e08b723745fcd857a2';
  const inner = rhFetch();
  const f = async (u, init) => {
    const calls = JSON.parse(init.body), res = await (await inner(u, init)).json();
    return new Response(JSON.stringify(res.map((x, i) => calls[i].method === 'eth_getCode' && String(calls[i].params[0]).toLowerCase() === SPLITTER ? {...x, result: '0x6080'} : x)), {status: 200});
  };
  const r = await ponsLaunch({...base, deployer: OWNER, creatorFeeRecipient: SPLITTER}, {fetcher: f});
  assert.equal(r.status, 'ready'); assert.match(r.warnings.join(' '), /stuck until the launch operator/);
  const plain = await ponsLaunch({...base, deployer: OWNER}, {fetcher: rhFetch()});
  assert.equal(plain.warnings, undefined);
  const bad = await ponsLaunch({...base, deployer: OWNER, creatorFeeRecipient: '0x14791c5aa6232334056f66ec273ee1e26fe6806e'}, {fetcher: rhFetch()});
  assert.equal(bad.status, 'refused'); assert.equal(bad.code, 'blocklisted');
});
