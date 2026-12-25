// StakeKit reads and unsigned transactions, shaped on the live factory (0xec87…90f5) and SIRIUS's Pons record as read 2026-11-24.
import test from 'node:test'; import assert from 'node:assert/strict';
import {stakeKitSetup, stakeKitStatus, stakeKitTx, STAKEKIT, STAKEKIT_V2, STAKEKIT_V3, STAKE_ROUTER, CITY_WALLET, PONS_FACTORY, RIPPLES_HOOKS, FOBO_HOOK, JAZZ_TIMED_VAULT, JAZZ_DIRECT_VAULT, JAZZ_STAKING_CLOSED, STAKEKIT_NEW_CLOSED, JAZZ_FEE_NOTE, COIN_VAULT_NOTE, COIN_NOT_BOUND, STAKEKIT_PARTNER_ONLY} from './stakekit.mjs';
const u = n => BigInt(n).toString(16).padStart(64, '0'), a = x => x.slice(2).toLowerCase().padStart(64, '0');
const str = s => '0x' + u(32) + u(s.length) + Buffer.from(s).toString('hex').padEnd(64, '0');
const COIN = '0x3b4a0048a00787a644932cd648faa043410c163e', USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
const CREATOR = '0xcfc25a43386398f88a343f1cee82fae528476912', OTHER = '0x' + 'b'.repeat(40);
const SPLITTER = '0x7a613a8c134008ca71d1b0446818480c76a0fb3a', VAULT = '0xac85aef2a94735be4d1192a10ac251d8f262f91b';
const RCOIN = '0x' + 'e'.repeat(40), FCOIN = '0x' + 'f'.repeat(40), PID = '0x' + '12'.repeat(32);
const chain = ({splitters = [], recipient = CREATOR, allowance = 0n, balance = 10n ** 24n, foboReversed = false} = {}) => async calls => calls.map(([m, p]) => {
  if (m !== 'eth_call') return null;
  const {to, data} = p[0], s = data.slice(0, 10);
  if (to === PONS_FACTORY && s === '0x3cf28b5a') return data.endsWith(a(COIN)) ? '0x' + a(COIN) + a(OTHER) + a(CREATOR) + a(recipient) + a(USDG) + u(8090000000) + u(0) + u(200) + u(100) + u(0) + u(2) + u(0) + u(0) + u(0) + u(1) : '0x';
  if (to === STAKEKIT_V3 && s === '0x82e51c7f') return '0x' + a(SPLITTER) + a(VAULT);
  if (to === STAKE_ROUTER && s === '0x652b9b41') return '0x' + u(data.endsWith(a(VAULT)) ? 1 : 0);
  if (to === STAKEKIT && s === '0x699cbd85') return '0x' + u(splitters.length);
  if ((to === STAKEKIT_V2 || to === STAKEKIT_V3) && s === '0x699cbd85') return '0x' + u(0);
  if (to === STAKEKIT && s === '0x48807bbb') return '0x' + a(splitters[Number(BigInt('0x' + data.slice(10)))]);
  if (RIPPLES_HOOKS.includes(to) && s === '0x65d7b483') return to === RIPPLES_HOOKS[0] && data.endsWith(a(RCOIN)) ? PID : '0x' + u(0);
  if (to === RIPPLES_HOOKS[0] && s === '0x6ef61607') return '0x' + a(RCOIN) + a('0x' + '0'.repeat(40)) + [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map(() => u(0)).join('') + a(CREATOR) + u(0);
  if (to === FOBO_HOOK && s === '0x0b0b2359') return '0x' + (foboReversed ? data.slice(74, 138) + data.slice(10, 74) : data.slice(10, 74) + data.slice(74, 138)) + u(0) + u(60) + a(FOBO_HOOK);
  if (to === FOBO_HOOK && s === '0xb5217bb4') return data === FOBO_POOL ? '0x' + a(FCOIN) + a(CREATOR) + [0,0,0,0,0,0,0,0,0,0,0,0,0].map(u).join('') : '0x' + u(0).repeat(15);
  if (to === COIN || to === USDG) {
    if (s === '0x95d89b41') return str(to === COIN ? 'SIRIUS' : 'USDG');
    if (s === '0x313ce567') return '0x' + u(to === COIN ? 18 : 6);
    if (s === '0xdd62ed3e') return '0x' + u(allowance);
    if (s === '0x70a08231') return '0x' + u(balance);
  }
  if (to === SPLITTER) return {'0x11df9995': '0x' + a(COIN), '0x999b93af': '0x' + a(USDG), '0xfbfa77cf': '0x' + a(VAULT), '0xe2fdcc17': '0x' + a('0xd3afeb2a57f70ef218aa82451c51b2fb0416ac9e'),
    '0x918570c8': '0x' + u(3000), '0xae90b213': '0x' + a(CREATOR), '0xe20ccec3': '0x' + u(0) + u(0) + u(16_574681) + u(0), '0xdf0cb934': '0x' + u(100_000000), '0x03015fe3': '0x' + u(30_000000)}[s] ?? null;
  if (to === VAULT) return {'0x817b1cd2': '0x' + u(10n ** 24n), '0x2d94d8b5': '0x' + u((27_000000n * 10n ** 18n) / 86400n) + u(1795600000) + u(27_000000) + u(0), '0x82a981ee': '0x' + u(0) + u(3_000000),
    '0xfc0c546a': '0x' + a(COIN), '0x98807d84': '0x' + u(5n * 10n ** 23n), '0x008cc262': '0x' + u(0) + u(1_250000)}[s] ?? null;
  return null;
});

import {keccak_256} from '@noble/hashes/sha3';
const FOBO_KEY = a('0x' + '0'.repeat(40)) + a(FCOIN) + u(0) + u(60) + a(FOBO_HOOK);
const FOBO_POOL = '0xb5217bb4' + Array.from(keccak_256(Uint8Array.from(FOBO_KEY.match(/../g), x => parseInt(x, 16))), b => b.toString(16).padStart(2, '0')).join('');
test('setup on a Pons coin: create, then the current recipient points the fees at the splitter', async () => {
  const r = await stakeKitSetup({open: true, rpc: chain(), coin: COIN, from: CREATOR, holderBps: 2500});
  assert.equal(r.launchpad, 'pons'); assert.equal(r.splitter, SPLITTER); assert.equal(r.vault, VAULT); assert.equal(r.quoteSymbol, 'USDG');
  assert.equal(r.transactions.length, 2);
  assert.equal(r.transactions[0].to, STAKEKIT_V3);
  assert.equal(r.transactions[0].data, '0x82e51c7f' + a(COIN) + a(USDG) + u(2500) + a(CREATOR) + u(1) + a('0xd3afeb2a57f70ef218aa82451c51b2fb0416ac9e') + a('0x' + '0'.repeat(40)));
  assert.equal(r.bringer, null); assert.match(r.bringerNote, /No bringer named/);
  const b = await stakeKitSetup({open: true, rpc: chain(), coin: COIN, from: CREATOR, holderBps: 2500, bringer: OTHER});
  assert.equal(b.transactions[0].data.slice(-64), a(OTHER));
  assert.equal(r.transactions[1].to, PONS_FACTORY); assert.equal(r.transactions[1].from, CREATOR);
  assert.equal(r.transactions[1].data, '0x2931861b' + a(COIN) + a(SPLITTER));
  assert.match(r.transactions[1].purpose, /One way/);
  assert.equal(r.buy.tool, 'qhooks_trade'); assert.equal(r.execution, false);
});
test('setup names the real recipient when someone else asks; bad inputs are refused', async () => {
  const r = await stakeKitSetup({open: true, rpc: chain({recipient: OTHER}), coin: COIN, from: CREATOR, holderBps: 1000});
  assert.equal(r.transactions[1].from, OTHER); assert.match(r.signers, /current fee recipient/);
  await assert.rejects(stakeKitSetup({open: true, rpc: chain(), coin: COIN, from: CREATOR, holderBps: 0}), /holderBps/);
  await assert.rejects(stakeKitSetup({open: true, rpc: chain(), coin: COIN, from: CREATOR, holderBps: 10001}), /holderBps/);
  await assert.rejects(stakeKitSetup({open: true, rpc: chain(), coin: OTHER, from: CREATOR, holderBps: 2500}), /No launch record.*pass quote/);
  const push = await stakeKitSetup({open: true, rpc: chain(), coin: OTHER, from: CREATOR, holderBps: 2500, quote: USDG});
  assert.equal(push.launchpad, 'push'); assert.equal(push.transactions.length, 1); assert.ok(push.push);
  assert.equal(push.transactions[0].data.slice(-192, -64), u(0) + u(0));
});
test('setup finds a Ripples ETH market and a FOBO ETH pool, and names the right recipient move', async () => {
  const r = await stakeKitSetup({open: true, rpc: chain(), coin: RCOIN, from: CREATOR, holderBps: 2000});
  assert.equal(r.launchpad, 'ripples'); assert.equal(r.quote, '0x' + '0'.repeat(40)); assert.equal(r.quoteSymbol, 'ETH'); assert.ok(r.eth);
  assert.equal(r.transactions[0].data.slice(-192, -64), u(2) + a(RIPPLES_HOOKS[0]));
  assert.equal(r.transactions[1].to, RIPPLES_HOOKS[0]); assert.equal(r.transactions[1].data, '0xed8ef7a3' + PID.slice(2) + a(SPLITTER));
  const f = await stakeKitSetup({open: true, rpc: chain(), coin: FCOIN, from: CREATOR, holderBps: 2000});
  assert.equal(f.launchpad, 'fobo'); assert.equal(f.quoteSymbol, 'ETH');
  assert.equal(f.transactions[0].data.slice(-192, -64), u(3) + a(FOBO_HOOK));
  assert.equal(f.transactions[1].to, FOBO_HOOK); assert.equal(f.transactions[1].data, '0xd4b3aef0' + FOBO_KEY + a(SPLITTER));
  assert.match(f.before, /claim them first/);
});
test('status reads every splitter: live, staked, fees to stakers, streaming per day, waiting to harvest', async () => {
  const r = await stakeKitStatus({rpc: chain({splitters: [SPLITTER], recipient: SPLITTER})});
  assert.equal(r.splitters, 1);
  const [x] = r.rows;
  assert.equal(x.live, true); assert.equal(x.holderBps, 3000); assert.equal(x.coinSymbol, 'SIRIUS');
  assert.equal(x.totalStaked, 1_000_000); assert.equal(x.receivedQuote, 100); assert.equal(x.toStakersQuote, 30);
  assert.ok(Math.abs(x.streamingQuotePerDay - 27) < 1e-6); assert.equal(x.waitingToHarvest.quote, 16.574681); assert.equal(x.builderPendingQuote, 3);
  assert.equal((await stakeKitStatus({rpc: chain({splitters: [SPLITTER], recipient: OTHER})})).rows[0].live, false);
  assert.equal((await stakeKitStatus({rpc: chain({splitters: [SPLITTER]}), coin: OTHER})).splitters, 0);
});
test('stake approves exactly the amount when needed; claim, exit, harvest and claim_builder are one call each', async () => {
  const s = await stakeKitTx({open: true, rpc: chain(), action: 'stake', from: CREATOR, vault: VAULT, amount: '1000'});
  assert.deepEqual(s.transactions.map(t => t.data.slice(0, 10)), ['0x095ea7b3', '0xa694fc3a']);
  assert.equal(s.transactions[0].data, '0x095ea7b3' + a(VAULT) + u(1000));
  assert.equal(s.position.staked, (5n * 10n ** 23n).toString()); assert.deepEqual(s.position.earned, ['0', '1250000']);
  const s2 = await stakeKitTx({open: true, rpc: chain({allowance: 10n ** 30n}), action: 'stake', from: CREATOR, vault: VAULT, amount: '1000'});
  assert.equal(s2.transactions.length, 1);
  await assert.rejects(stakeKitTx({open: true, rpc: chain({balance: 1n}), action: 'stake', from: CREATOR, vault: VAULT, amount: '1000'}), /qhooks_trade/);
  for (const [action, sel] of [['claim', '0x4e71d92d'], ['exit', '0xe9fad8ee']])
    assert.equal((await stakeKitTx({rpc: chain(), action, from: CREATOR, vault: VAULT})).transactions[0].data, sel);
  assert.equal((await stakeKitTx({rpc: chain(), action: 'harvest', from: OTHER, splitter: SPLITTER})).transactions[0].data, '0x4641257d');
  await assert.rejects(stakeKitTx({open: true, rpc: chain(), action: 'stake', from: CREATOR, vault: VAULT, amount: '0'}), /amount/);
  await assert.rejects(stakeKitTx({rpc: chain(), action: 'nope', from: CREATOR, vault: VAULT}), /action is one of/);
});
test('stake_kit_tx refuses a contract that only looks like a vault', async () => {
  const FAKE = '0x' + 'd'.repeat(40);
  const dressed = async calls => (await chain()(calls)).map((r, i) => calls[i][1][0].to === FAKE && calls[i][1][0].data.startsWith('0xfc0c546a') ? '0x' + a(COIN) : r);
  await assert.rejects(stakeKitTx({open: true, rpc: dressed, action: 'stake', from: CREATOR, vault: FAKE, amount: '1000'}), /not a StakeKit vault/);
  await assert.rejects(stakeKitTx({rpc: dressed, action: 'claim', from: CREATOR, vault: FAKE}), /not a StakeKit vault/);
  const v1 = await stakeKitTx({rpc: async calls => (await chain({splitters: [SPLITTER]})(calls)).map((r, i) => calls[i][1][0].to === STAKE_ROUTER ? '0x' + u(0) : r), action: 'claim', from: CREATOR, vault: VAULT});
  assert.equal(v1.transactions[0].data, '0x4e71d92d'); // a V1/V2 vault is found through its factory's splitter
});
test('$JAZZ stakes are closed before any read: neither the retired timed vault nor its StakeKit vault ever gets deposit calldata', async () => {
  const noRpc = async () => { throw Error('no read should happen'); };
  for (const vault of [JAZZ_TIMED_VAULT, JAZZ_DIRECT_VAULT])
    await assert.rejects(stakeKitTx({open: true, rpc: noRpc, action: 'stake', from: CREATOR, vault, amount: '1000'}), e => e.message === JAZZ_STAKING_CLOSED);
});
test('an existing $JAZZ staker is never stuck: unstake, claim and exit are prepared against its StakeKit vault, and the refusal says the vault cannot be paused', async () => {
  const JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc', S = 54_867n * 10n ** 18n;
  const live = async calls => calls.map(([, p]) => {
    const {to, data} = p[0];
    if (to === STAKE_ROUTER) return '0x' + u(1);                              // isVault: the V3 router registered it
    if (data.startsWith('0xfc0c546a')) return '0x' + a(JAZZ);                 // token()
    if (data.startsWith('0x98807d84')) return '0x' + u(S);                    // staked(from)
    if (data.startsWith('0x008cc262')) return '0x' + u(0) + u(726768);        // earned(from)
    return '0x' + u(0);
  });
  const un = await stakeKitTx({rpc: live, action: 'unstake', from: OTHER, vault: JAZZ_DIRECT_VAULT, amount: String(S)});
  assert.equal(un.transactions.length, 1); assert.equal(un.transactions[0].to, JAZZ_DIRECT_VAULT); assert.ok(un.transactions[0].data.startsWith('0x2e17de78'));
  const cl = await stakeKitTx({rpc: live, action: 'claim', from: OTHER, vault: JAZZ_DIRECT_VAULT});
  assert.equal(cl.transactions[0].data, '0x4e71d92d'); assert.deepEqual(cl.position.earned, ['0', '726768']);
  const ex = await stakeKitTx({rpc: live, action: 'exit', from: OTHER, vault: JAZZ_DIRECT_VAULT});
  assert.equal(ex.transactions[0].data, '0xe9fad8ee');
  for (const r of [un, cl, ex]) { assert.equal(r.execution, false); assert.equal(r.buy, undefined); }
  assert.match(JAZZ_STAKING_CLOSED, /no owner and no pause/); assert.match(JAZZ_STAKING_CLOSED, /unstake, claim and exit/);
  assert.doesNotMatch(JAZZ_STAKING_CLOSED, /soon|reopen|730|paused until/i);
  assert.match(JAZZ_STAKING_CLOSED, /^Jazz\.Bot's tools /);
});
test('the retired timed vault still lets anyone harvest and members leave or claim', async () => {
  const JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc';
  const empty = async calls => calls.map(([, p]) => p[0].data.startsWith('0x11df9995') ? '0x' + a(JAZZ) : '0x' + u(32) + u(0));
  const h = await stakeKitTx({rpc: empty, action: 'harvest', from: OTHER, vault: JAZZ_TIMED_VAULT});
  assert.equal(h.transactions[0].to, JAZZ_TIMED_VAULT); assert.equal(h.transactions[0].data, '0x4641257d');
  await assert.rejects(stakeKitTx({rpc: empty, action: 'claim', from: OTHER, vault: JAZZ_TIMED_VAULT}), /No \$JAZZ staking positions/);
  await assert.rejects(stakeKitTx({rpc: empty, action: 'unstake', from: OTHER, vault: JAZZ_TIMED_VAULT}), /unstake needs position/);
});
test('new setups and new stakes are not prepared for any coin by default, before any read; status, harvest, unstake, claim and exit still are', async () => {
  const noRpc = async () => { throw Error('no read should happen'); };
  // 12-03: a new setup for a partner coin needs the partner tier (1M $JAZZ on the signer); a failed or short read refuses it.
  await assert.rejects(stakeKitSetup({rpc: noRpc, coin: COIN, from: CREATOR, holderBps: 2500}), e => e.message === STAKEKIT_PARTNER_ONLY);
  await assert.rejects(stakeKitSetup({rpc: async () => ['0x' + (10n ** 18n).toString(16).padStart(64, '0')], coin: COIN, from: CREATOR, holderBps: 2500}), e => e.message === STAKEKIT_PARTNER_ONLY);
  await assert.rejects(stakeKitSetup({rpc: noRpc, coin: '0x1f243c6638a6becd787f326b240227687a3835bc', from: CREATOR, holderBps: 2500}), e => e.message === STAKEKIT_NEW_CLOSED);
  await assert.rejects(stakeKitTx({rpc: noRpc, action: 'stake', from: CREATOR, vault: VAULT, amount: '1000'}), e => e.message === STAKEKIT_NEW_CLOSED);
  const h = await stakeKitTx({rpc: noRpc, action: 'harvest', from: OTHER, splitter: SPLITTER});
  assert.equal(h.transactions[0].data, '0x4641257d');
  for (const action of ['claim', 'exit']) assert.ok((await stakeKitTx({rpc: chain(), action, from: CREATOR, vault: VAULT})).transactions.length);
  assert.ok((await stakeKitTx({rpc: chain(), action: 'unstake', from: CREATOR, vault: VAULT, amount: '1000'})).transactions.length);
  assert.doesNotMatch(STAKEKIT_NEW_CLOSED, /soon|reopen/i);
});
test('no splitters yet reads as an empty list without an empty RPC batch', async () => {
  const r = await stakeKitStatus({rpc: async calls => { assert.ok(calls.length > 0, 'never an empty batch'); return chain()(calls); }});
  assert.equal(r.splitters, 0); assert.deepEqual(r.rows, []);
});
test('a failed read is an error, never an empty list', async () => {
  await assert.rejects(stakeKitStatus({rpc: async calls => calls.map(() => null)}), /could not be read/);
});
test('claim_builder on a V3 vault settles through the fee router; a V2 vault claims directly', async () => {
  const withBuilder = builder => async calls => (await chain()(calls)).map((r, i) => calls[i][1][0].data === '0xd7e84fbf' ? '0x' + a(builder) : r);
  const v3 = await stakeKitTx({rpc: withBuilder(STAKE_ROUTER), action: 'claim_builder', from: CREATOR, vault: VAULT});
  assert.equal(v3.transactions[0].to, STAKE_ROUTER); assert.equal(v3.transactions[0].data, '0x6a256b29' + a(VAULT));
  const v2 = await stakeKitTx({rpc: withBuilder(CITY_WALLET), action: 'claim_builder', from: CREATOR, vault: VAULT});
  assert.equal(v2.transactions[0].to, VAULT); assert.equal(v2.transactions[0].data, '0x625f69f7');
});

test('every Ripples hook is a full 20-byte address', () => {
  for (const h of RIPPLES_HOOKS) assert.match(h, /^0x[0-9a-f]{40}$/);
});
test('a FOBO key that does not pair (quote, coin) is never used: no splitter, no fee move', async () => {
  await assert.rejects(stakeKitSetup({open: true, rpc: chain({foboReversed: true}), coin: FCOIN, from: CREATOR, holderBps: 2000}), /No launch record/);
});
test('one unreadable splitter is reported, never breaks the status of the others', async () => {
  const BAD = '0x' + '9'.repeat(40), base = chain({splitters: [SPLITTER, BAD], recipient: SPLITTER});
  const rpc = async calls => (await base(calls)).map((r, i) => calls[i][1]?.[0]?.to === BAD ? null : r);
  const r = await stakeKitStatus({rpc});
  assert.equal(r.splitters, 1);
  assert.deepEqual(r.unreadable, [BAD]);
});

test('$JAZZ stakes, dark path (journey 12-02, KB-held): only jazzOpen === true opens it, only for the StakeKit vault; exact approve, then stake, with the fee said', async () => {
  const JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc', AMT = 5_000n * 10n ** 18n;
  const live = ({allowance = 0n, balance = 10n ** 24n, token = JAZZ, bringer = CITY_WALLET} = {}) => async calls => calls.map(([, p]) => {
    const {to, data} = p[0];
    if (to === STAKE_ROUTER && data.startsWith('0x85bbfa4a')) { if (bringer === 'fail') throw Error('rpc'); return '0x' + a(bringer); } // bringerOf(vault)
    if (to === STAKE_ROUTER) return '0x' + u(1);                              // isVault: the V3 router registered it
    if (data.startsWith('0xfc0c546a')) return '0x' + a(token);                // token()
    if (data.startsWith('0x98807d84') || data.startsWith('0x008cc262')) return '0x' + u(0) + u(0);
    if (to === JAZZ && data.startsWith('0xdd62ed3e')) return '0x' + u(allowance);
    if (to === JAZZ && data.startsWith('0x70a08231')) return '0x' + u(balance);
    return '0x' + u(0);
  });
  const noRpc = async () => { throw Error('no read should happen'); };
  // dark by default, and nothing but a strict true opens it
  for (const jazzOpen of [undefined, false, 'true', 1, 'on'])
    await assert.rejects(stakeKitTx({rpc: noRpc, action: 'stake', from: OTHER, vault: JAZZ_DIRECT_VAULT, amount: String(AMT), jazzOpen}), e => e.message === JAZZ_STAKING_CLOSED);
  // the retired timed vault stays shut even when open
  await assert.rejects(stakeKitTx({rpc: noRpc, action: 'stake', from: OTHER, vault: JAZZ_TIMED_VAULT, amount: String(AMT), jazzOpen: true}), e => e.message === JAZZ_STAKING_CLOSED);
  // it opens no other coin's stakes
  await assert.rejects(stakeKitTx({rpc: chain(), action: 'stake', from: CREATOR, vault: VAULT, amount: '1000', jazzOpen: true}), e => e.message === STAKEKIT_NEW_CLOSED);
  // open: approve exactly the amount on $JAZZ to the vault, then stake; even with a large earlier approval (it is replaced)
  for (const allowance of [0n, 10n ** 30n, AMT]) {
    const r = await stakeKitTx({rpc: live({allowance}), action: 'stake', from: OTHER, vault: JAZZ_DIRECT_VAULT, amount: String(AMT), jazzOpen: true});
    assert.equal(r.transactions.length, 2);
    assert.deepEqual(r.transactions.map(t => [t.to, t.data, t.value]), [[JAZZ, '0x095ea7b3' + a(JAZZ_DIRECT_VAULT) + u(AMT), '0x0'], [JAZZ_DIRECT_VAULT, '0xa694fc3a' + u(AMT), '0x0']]);
    assert.ok(r.transactions[1].purpose.includes(JAZZ_FEE_NOTE) && r.fee === JAZZ_FEE_NOTE);
    assert.equal(r.buy, undefined, 'no buy suggestion next to a $JAZZ stake');
    for (const t of r.transactions) assert.ok(!/\b(earn\w*|yield\w*|apr|apy|returns?|passive|rebate\w*|profit\w*|interest)\b/i.test(t.purpose), t.purpose);
  }
  // review-2's P3-1 on ac99a71: the note follows the vault's bringer, read live; a stake fails closed if it can't be read
  const BR = '0x' + '7e'.repeat(20);
  const other = await stakeKitTx({rpc: live({bringer: BR}), action: 'stake', from: OTHER, vault: JAZZ_DIRECT_VAULT, amount: String(AMT), jazzOpen: true});
  assert.ok(!other.fee.includes('9 of those 10') && other.fee.includes('7 of those 10 points go to New Jazz City, 2 to the wallet that brought the vault (' + BR + ')'), other.fee);
  assert.ok(other.transactions[1].purpose.includes(other.fee));
  await assert.rejects(stakeKitTx({rpc: live({bringer: 'fail'}), action: 'stake', from: OTHER, vault: JAZZ_DIRECT_VAULT, amount: String(AMT), jazzOpen: true}), /fee split could not be read/);
  // a claim or withdraw carries the same live note, and never waits on it
  const clm = await stakeKitTx({rpc: live(), action: 'claim', from: OTHER, vault: JAZZ_DIRECT_VAULT});
  assert.equal(clm.fee, JAZZ_FEE_NOTE);
  const ex2 = await stakeKitTx({rpc: live({bringer: 'fail'}), action: 'exit', from: OTHER, vault: JAZZ_DIRECT_VAULT});
  assert.equal(ex2.fee, undefined); assert.equal(ex2.transactions.length, 1, 'the exit is still prepared');
  assert.match(JAZZ_FEE_NOTE, /10%/); assert.match(JAZZ_FEE_NOTE, /9 of those 10 points go to New Jazz City/);
  // refusals: not enough $JAZZ, a vault that doesn't answer $JAZZ, a zero amount
  await assert.rejects(stakeKitTx({rpc: live({balance: 1n}), action: 'stake', from: OTHER, vault: JAZZ_DIRECT_VAULT, amount: String(AMT), jazzOpen: true}), /does not hold that much \$JAZZ/);
  await assert.rejects(stakeKitTx({rpc: live({token: COIN}), action: 'stake', from: OTHER, vault: JAZZ_DIRECT_VAULT, amount: String(AMT), jazzOpen: true}), /did not answer with \$JAZZ/);
  await assert.rejects(stakeKitTx({rpc: live(), action: 'stake', from: OTHER, vault: JAZZ_DIRECT_VAULT, amount: '0', jazzOpen: true}), /amount/);
});

test('a Cat coin\'s stakers\' vault (S6): recognized only through the City\'s CatCoinVaults; claim/exit always, new stakes only with coinOpen', async () => {
  const FACTORY = '0x' + '7c'.repeat(20), CVAULT = '0x' + '5a'.repeat(20), CCOIN = '0x' + 'c0'.repeat(20), AMT = 4_000n * 10n ** 18n;
  const reads = [];
  const SPLITTERS = '0x' + '5f'.repeat(20), SPL = '0x' + '51'.repeat(20);
  const live = ({isVault = true, token = CCOIN, allowance = 0n, balance = 10n ** 24n, bind = {recipient: SPL, isSplitter: true, vault: CVAULT, coin: CCOIN}} = {}) => async calls => calls.map(([, p]) => {
    const {to, data} = p[0]; reads.push([to, data.slice(0, 10)]);
    if (to === FACTORY && data.startsWith('0x44556bce')) return '0x' + u(isVault && data === '0x44556bce' + a(CVAULT) + a(token) + a(USDG) ? 1 : 0);
    if (to === STAKE_ROUTER) return '0x' + u(0);                              // not in the StakeKit V3 router
    if (to === CVAULT && data.startsWith('0xfc0c546a')) return '0x' + a(token); // token()
    if (to === CVAULT && data.startsWith('0x999b93af')) return '0x' + a(USDG);  // quote()
    if (to === CVAULT && (data.startsWith('0x98807d84') || data.startsWith('0x008cc262'))) return '0x' + u(0) + u(0);
    if (to === token && data.startsWith('0xdd62ed3e')) return '0x' + u(allowance);
    if (to === token && data.startsWith('0x70a08231')) return '0x' + u(balance);
    if (to === STAKEKIT || to === STAKEKIT_V2) return '0x' + u(0);              // no V1/V2 splitters
    if (to === PONS_FACTORY && data.startsWith('0x3cf28b5a')) return data.endsWith(a(token)) ? '0x' + a(token) + a(OTHER) + a(OTHER) + a(bind.recipient) + a(USDG) + u(8090000000) + u(0) + u(200) + u(100) + u(0) + u(2) + u(0) + u(0) + u(0) + u(1) : '0x';
    if (to === SPLITTERS && data.startsWith('0xa4c597d1')) return '0x' + u(bind.isSplitter && data.endsWith(a(SPL)) ? 1 : 0);
    if (to === SPL && data.startsWith('0xfbfa77cf')) return '0x' + a(bind.vault);
    if (to === SPL && data.startsWith('0x11df9995')) return '0x' + a(bind.coin);
    return '0x' + u(0);
  });
  // without the factory named, it is not a StakeKit vault at all
  await assert.rejects(stakeKitTx({rpc: live(), action: 'claim', from: OTHER, vault: CVAULT}), /not a StakeKit vault/);
  // named: claim, exit and unstake are prepared, one call each, to the vault
  for (const [action, sel] of [['claim', '0x4e71d92d'], ['exit', '0xe9fad8ee']]) {
    const r = await stakeKitTx({rpc: live(), action, from: OTHER, vault: CVAULT, coinVaults: FACTORY});
    assert.equal(r.catCoinVault, true); assert.equal(r.transactions.length, 1); assert.deepEqual([r.transactions[0].to, r.transactions[0].data], [CVAULT, sel]);
  }
  // new stakes: closed without coinOpen (before or after the read), even with the factory named
  const noRpc = async () => { throw Error('no read should happen'); };
  await assert.rejects(stakeKitTx({rpc: noRpc, action: 'stake', from: OTHER, vault: CVAULT, amount: String(AMT), coinVaults: FACTORY}), e => e.message === STAKEKIT_NEW_CLOSED);
  for (const coinOpen of [undefined, false, 'true', 1, 'on'])
    await assert.rejects(stakeKitTx({rpc: noRpc, action: 'stake', from: OTHER, vault: CVAULT, amount: String(AMT), coinVaults: FACTORY, coinOpen}), e => e.message === STAKEKIT_NEW_CLOSED);
  // open: exact approve of the coin to its vault (always), then stake; the note says the vault keeps no fee; no buy suggestion
  for (const allowance of [0n, 10n ** 30n]) {
    const r = await stakeKitTx({rpc: live({allowance}), action: 'stake', from: OTHER, vault: CVAULT, amount: String(AMT), coinVaults: FACTORY, coinOpen: true, coinSplitters: SPLITTERS});
    assert.deepEqual(r.transactions.map(t => [t.to, t.data]), [[CCOIN, '0x095ea7b3' + a(CVAULT) + u(AMT)], [CVAULT, '0xa694fc3a' + u(AMT)]]);
    assert.equal(r.fee, COIN_VAULT_NOTE); assert.equal(r.buy, undefined); assert.ok(r.transactions[1].purpose.includes('keeps no fee'));
    for (const t of r.transactions) assert.ok(!/\b(earn\w*|yield\w*|apr|apy|returns?|passive|rebate\w*|profit\w*|interest)\b/i.test(t.purpose), t.purpose);
  }
  // a vault the factory doesn't vouch for is refused, even with coinOpen; its stake answer is the closed one
  await assert.rejects(stakeKitTx({rpc: live({isVault: false}), action: 'stake', from: OTHER, vault: CVAULT, amount: String(AMT), coinVaults: FACTORY, coinOpen: true}), e => e.message === STAKEKIT_NEW_CLOSED);
  await assert.rejects(stakeKitTx({rpc: live({isVault: false}), action: 'claim', from: OTHER, vault: CVAULT, coinVaults: FACTORY}), /not a StakeKit vault/);
  await assert.rejects(stakeKitTx({rpc: live({balance: 1n}), action: 'stake', from: OTHER, vault: CVAULT, amount: String(AMT), coinVaults: FACTORY, coinOpen: true, coinSplitters: SPLITTERS}), /does not hold that much of the coin/);
  // shell 2:14: a new stake needs the Cat-coin binding (the coin's Pons fee recipient = a City splitter paying this vault, for this coin)
  const stakeWith = (bind, coinSplitters = SPLITTERS) => stakeKitTx({rpc: live({bind}), action: 'stake', from: OTHER, vault: CVAULT, amount: String(AMT), coinVaults: FACTORY, coinOpen: true, coinSplitters});
  const B = {recipient: SPL, isSplitter: true, vault: CVAULT, coin: CCOIN};
  for (const [why, bind, sp] of [['no splitter factory named', B, null], ['the fee recipient is not a City splitter', {...B, isSplitter: false}],
    ['the fees go somewhere else', {...B, recipient: OTHER}], ['the splitter pays another vault', {...B, vault: '0x' + '6b'.repeat(20)}], ['the splitter is bound to another coin', {...B, coin: '0x' + 'c1'.repeat(20)}]])
    await assert.rejects(stakeWith(bind, sp === undefined ? SPLITTERS : sp), e => e.message === COIN_NOT_BOUND, why);
  // claim and exit never need the binding
  assert.equal((await stakeKitTx({rpc: live({bind: {...B, isSplitter: false}}), action: 'exit', from: OTHER, vault: CVAULT, coinVaults: FACTORY})).transactions[0].data, '0xe9fad8ee');
  // $JAZZ's vaults never count as coin vaults: coinOpen opens nothing there
  for (const vault of [JAZZ_TIMED_VAULT, JAZZ_DIRECT_VAULT])
    await assert.rejects(stakeKitTx({rpc: noRpc, action: 'stake', from: OTHER, vault, amount: String(AMT), coinVaults: FACTORY, coinOpen: true}), e => e.message === JAZZ_STAKING_CLOSED);
  // other StakeKit coins stay closed with coinOpen (only the factory's vaults open)
  await assert.rejects(stakeKitTx({rpc: chain(), action: 'stake', from: CREATOR, vault: VAULT, amount: '1000', coinVaults: FACTORY, coinOpen: true}), e => e.message === STAKEKIT_NEW_CLOSED);
});
