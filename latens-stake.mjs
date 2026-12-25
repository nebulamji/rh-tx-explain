// A JazzCat holds and stakes $LTNS in its own wallet (KB 12-03: "what about $LTNS"). Latens counts a wallet's $LTNS, held plus
// staked in LatensStakingRewards, for its level: a lower fee and more room on every GPU rental the Cat makes through Latens.
// The City prepares the steps; the holder sends them through the Cat's wallet (execute), so the $LTNS stays in the Cat's
// wallet or Latens's staking contract and goes with the Cat if it is sold. Staking has no lockup on Latens's side.
import {executeCalldata} from './cat-trade.mjs';
import {PARTNER_TOKENS} from './partner-tokens.mjs';

const L = PARTNER_TOKENS.LTNS;
const LEVELS = [[0n, 'Open Access', 100], [100_000n, 'Verified Holder', 75], [1_000_000n, 'Priority', 50], [5_000_000n, 'Institutional', 0]];
const ONE = 10n ** 18n;
const low = a => String(a).toLowerCase();
const word = v => BigInt(v).toString(16).padStart(64, '0');
const aw = a => low(a).replace(/^0x/, '').padStart(64, '0');
const fail = m => Object.assign(Error(m), {code: 400});
const fmt = wei => { const w = BigInt(wei), s = (w % ONE).toString().padStart(18, '0').slice(0, 2).replace(/0+$/, ''); return (w / ONE).toLocaleString('en-US') + (s ? '.' + s : ''); };
const levelOf = wei => { let at = LEVELS[0]; for (const l of LEVELS) if (BigInt(wei) >= l[0] * ONE) at = l; return `${at[1]} (Latens fee ${(at[2] / 100).toFixed(2)}%)`; };
export function parseLtns(text) {
  const m = /^(\d{1,12})(?:\.(\d{1,18}))?$/.exec(String(text ?? '').trim());
  if (!m) throw fail('amount is $LTNS, for example 100000 or 2500.5');
  const wei = BigInt(m[1]) * ONE + BigInt((m[2] || '').padEnd(18, '0') || 0);
  if (wei <= 0n) throw fail('amount must be more than 0');
  return wei;
}

export const LATENS_STAKE_TOOL = {name: 'latens_stake', title: 'Hold and stake $LTNS in your Cat\'s wallet (Latens level)',
  description: 'For a JazzCat\'s own wallet and Latens (GPU rentals). action "read": $LTNS held and staked, the Latens level that gives (fee and limits), and staking rewards waiting. "stake" (amount): approve and stake from the Cat\'s wallet into Latens\'s staking contract, no lockup; staked $LTNS still counts for the level. "withdraw" (amount), "claim" (rewards), "exit" (withdraw all and claim). Returns the steps for the holder to send through the Cat\'s wallet; the City never holds the $LTNS. To get $LTNS into the Cat\'s wallet first, buy it with cat_trade.',
  inputSchema: {type: 'object', additionalProperties: false, required: ['action', 'cat'], properties: {
    action: {type: 'string', enum: ['read', 'stake', 'withdraw', 'claim', 'exit']},
    cat: {type: 'integer', minimum: 1, maximum: 5678},
    amount: {type: 'string', description: '$LTNS for stake or withdraw, for example 100000'}}}};

/// facts: {cat, owner, rhWallet} (worker catFacts); rpc(calls) -> eth_call results
export async function latensStake(a = {}, {facts, rpc} = {}) {
  if (!['read', 'stake', 'withdraw', 'claim', 'exit'].includes(a.action)) throw fail('action is read, stake, withdraw, claim or exit');
  const wallet = low(facts.rhWallet), holder = low(facts.owner);
  const [held, staked, earned] = (await rpc([
    ['eth_call', [{to: L.token, data: '0x70a08231' + aw(wallet)}, 'latest']],
    ['eth_call', [{to: L.staking, data: '0x' + L.stakedSel + aw(wallet)}, 'latest']],
    ['eth_call', [{to: L.staking, data: '0x008cc262' + aw(wallet)}, 'latest']]])).map(r => {
    if (typeof r !== 'string' || !/^0x[0-9a-f]+$/i.test(r)) throw Error('Robinhood Chain did not answer the $LTNS read; try again');
    return BigInt(r); });
  const now = {held: fmt(held), staked: fmt(staked), rewardsWaiting: fmt(earned), level: levelOf(held + staked)};
  const base = {schema: 'njc-latens-stake/v1', cat: `JazzCat #${facts.cat}`, catWallet: wallet, token: L.token, stakingContract: L.staking, now};
  if (a.action === 'read') {
    const next = LEVELS.find(l => held + staked < l[0] * ONE);
    return {...base, next: next ? `${fmt(next[0] * ONE - held - staked)} more $LTNS (held or staked) reaches ${next[1]} (Latens fee ${(next[2] / 100).toFixed(2)}%).` : 'Top Latens level.',
      buy: held === 0n ? 'Get $LTNS into the Cat\'s wallet: cat_trade, or https://ponsfamily.com/launchpad/' + L.token : undefined};
  }
  const step = (to, data, what) => ({chainId: 4663, from: holder, to: wallet, value: '0', data: executeCalldata(to, 0n, data), what});
  let steps, after = held + staked;
  if (a.action === 'stake') {
    const amount = parseLtns(a.amount);
    if (amount > held) throw fail(`the Cat's wallet holds ${fmt(held)} $LTNS; buy more into the Cat's wallet first (cat_trade, or https://ponsfamily.com/launchpad/${L.token})`);
    steps = [step(L.token, '0x095ea7b3' + aw(L.staking) + word(amount), `let Latens's staking contract take ${fmt(amount)} $LTNS from the Cat's wallet`),
      step(L.staking, '0xa694fc3a' + word(amount), `stake ${fmt(amount)} $LTNS`)];
  } else if (a.action === 'withdraw') {
    const amount = parseLtns(a.amount);
    if (amount > staked) throw fail(`the Cat has ${fmt(staked)} $LTNS staked`);
    steps = [step(L.staking, '0x2e1a7d4d' + word(amount), `withdraw ${fmt(amount)} $LTNS back to the Cat's wallet`)];
  } else if (a.action === 'claim') {
    if (earned === 0n) throw fail('no staking rewards are waiting');
    steps = [step(L.staking, '0x3d18b912', `claim ${fmt(earned)} $LTNS of rewards into the Cat's wallet`)];
  } else {
    if (staked === 0n && earned === 0n) throw fail('nothing is staked');
    steps = [step(L.staking, '0xe9fad8ee', `withdraw all ${fmt(staked)} staked $LTNS and claim ${fmt(earned)} of rewards`)];
    after = held + staked + earned;
  }
  if (a.action === 'claim') after = held + staked + earned;
  return {...base, steps, levelAfter: levelOf(after),
    next: 'The holder sends each step in order from the wallet that holds the Cat (each runs through the Cat\'s wallet). Then latens_stake "read" shows the new level.'};
}
