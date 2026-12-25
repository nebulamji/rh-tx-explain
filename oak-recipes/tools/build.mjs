// Builds New Jazz City's oak-recipe/v1 files from the contracts' exact ABIs (viem parseAbi), with EIP-55 addresses.
// The package itself is data only: recipes/*.recipe.json, package.json, README.md, LICENSE. Run: node oak-recipes/tools/build.mjs
import {writeFileSync, mkdirSync, readdirSync, rmSync} from 'node:fs';
// viem from the environment (VIEM=/path/to/viem/_esm/index.js) or the normal resolution.
const {parseAbi, getAddress} = await import(process.env.VIEM || 'viem');

const OUT = new URL('../recipes/', import.meta.url);
const A = {
  feeFlow: getAddress('0x338363c90595b8a35539c5F232108Cb4090f0d8e'),
  jazz: getAddress('0x1f243c6638a6becd787f326b240227687a3835bc'),
  payees: getAddress('0x5a493b2555fceea537d4674b27c050bbcfbd172f'),
  rounds: getAddress('0x11a2e26a2233dbddeb73854ac15c827c14aba3ca'),
  control: getAddress('0x8955eccc6a4cb38edbdac58f17c96a3c532c24c1'),
};
const CALL = '(bytes32 asset, bool up, uint8 size, bytes32 salt, bytes32 inputs)';
const fn = sig => parseAbi([sig])[0];
const R = [
  {name: 'fee-flow-price', contract: A.feeFlow, kind: 'read', function: fn('function getPrice() view returns (uint256)'),
    description: 'Buyback & burn (JazzFeeFlow): the $JAZZ price of the whole fee basket right now (18 decimals). The price falls through each epoch to a floor.', inputs: []},
  {name: 'fee-flow-epoch', contract: A.feeFlow, kind: 'read', function: fn('function getSlot0() view returns (uint16 epochId, uint256 initPrice, uint256 startTime)'),
    description: 'Buyback & burn (JazzFeeFlow): the current epoch (pass epochId to fee-flow-buy), its start price and start time.', inputs: []},
  {name: 'fee-flow-buy', contract: A.feeFlow, kind: 'tx', approve: {token: A.jazz, amountFromInput: 'maxPayment'},
    function: fn('function buy(address[] assets, address assetsReceiver, uint16 epochId, uint256 deadline, uint256 maxPayment) returns (uint256 paid)'),
    description: 'Buyback & burn (JazzFeeFlow): take the whole fee basket (the named tokens) for the current price in $JAZZ, which is burned from your wallet. Approves exactly maxPayment $JAZZ to JazzFeeFlow first. No owner, no withdraw path.',
    inputs: [
      {name: 'assets', type: 'address[]', description: 'Tokens to take, their whole balances in JazzFeeFlow (0x0000000000000000000000000000000000000000 = ETH). $JAZZ is never for sale.'},
      {name: 'assetsReceiver', type: 'address', description: 'Where the basket goes (usually your own wallet).'},
      {name: 'epochId', type: 'uint16', description: 'The epoch you priced, from fee-flow-epoch: a bid never lands in a later epoch.'},
      {name: 'deadline', type: 'uint256', description: 'Last unix second the bid is valid.'},
      {name: 'maxPayment', type: 'uint256', description: 'The most $JAZZ you will burn, in base units (18 decimals). Exactly this much is approved.'}]},
  {name: 'fee-flow-burn-held', contract: A.feeFlow, kind: 'tx', function: fn('function burnHeld() returns (uint256 burned)'),
    description: 'Buyback & burn (JazzFeeFlow): burn every $JAZZ the contract holds (fees paid in $JAZZ, such as Cat call fees). Anyone can call it; it reverts when there is nothing to burn. Moves none of your funds.', inputs: []},
  {name: 'cat-payee-of', contract: A.payees, kind: 'read', function: fn('function payeeOf(uint256 cat) view returns (address)'),
    description: "CatPayees: the address a JazzCat's Cat market sales are paid to, split 90% to the Cat's own wallet and 10% to buyback & burn (known before it is deployed). Jobs and direct payments don't go here: read a Cat's pay address from New Jazz City's MCP tool cat_self first.",
    inputs: [{name: 'cat', type: 'uint256', description: 'JazzCat number, 1 to 5678.'}]},
  {name: 'cat-wallet-of', contract: A.payees, kind: 'read', function: fn('function walletOf(uint256 cat) view returns (address)'),
    description: "CatPayees: a JazzCat's own ERC-6551 wallet on Robinhood Chain (it goes with the Cat when it sells).",
    inputs: [{name: 'cat', type: 'uint256', description: 'JazzCat number, 1 to 5678.'}]},
  {name: 'cat-payee-flush', contract: A.payees, kind: 'tx', function: fn('function flush(uint256 cat, address token) returns (uint256 toCat, uint256 toCity)'),
    description: "CatPayees: split a JazzCat payee's whole balance of one token: 90% to the Cat's own wallet, 10% to buyback & burn (JazzFeeFlow). Anyone can call it; funds only ever go to those two addresses. Moves none of your funds.",
    inputs: [{name: 'cat', type: 'uint256', description: 'JazzCat number, 1 to 5678.'},
      {name: 'token', type: 'address', description: 'Token to split (0x0000000000000000000000000000000000000000 = ETH).'}]},
  {name: 'call-rounds-commit', contract: A.rounds, kind: 'tx', function: fn('function commitRound(bytes32 root, uint256[] tokenIds, uint64 horizon, uint8 mode) returns (uint256 roundId)'),
    description: "Call Book v3: seal a round of calls for Cats you control (only the root goes on chain). Get the root, salt and reveal data from New Jazz City's MCP tool cat_call_plan, and keep them: reveal before the horizon or every call in the round is a forfeit.",
    inputs: [{name: 'root', type: 'bytes32', description: "The round's Merkle root (cat_call_plan's leaf, for a one-call round)."},
      {name: 'tokenIds', type: 'uint256[]', description: 'The Cat for each call, in order.'},
      {name: 'horizon', type: 'uint64', description: 'Seconds until the calls are scored: 3600 to 2592000.'},
      {name: 'mode', type: 'uint8', description: '0 = PAPER (scored only). 1 = LIVE (also traded; you link the trade).'}]},
  {name: 'call-rounds-reveal', contract: A.rounds, kind: 'tx', function: fn(`function revealRound(uint256 roundId, uint256[] tokenIds, bytes32[] controls, ${CALL}[] calls)`),
    description: 'Call Book v3: reveal a whole round before its horizon. The contract rebuilds the root and refuses anything that does not match. Anyone holding the round data can send it.',
    inputs: [{name: 'roundId', type: 'uint256', description: 'From the RoundCommitted event of the seal.'},
      {name: 'tokenIds', type: 'uint256[]', description: 'The same Cats, in the same order, as the seal.'},
      {name: 'controls', type: 'bytes32[]', description: "Each Cat's control fingerprint at the seal (cat_call_plan checks.control)."},
      {name: 'calls', type: 'tuple[]', description: 'Each call: asset (bytes32 market code, e.g. ETH), up, size (1-5), salt, inputs (hash of the inputs manifest).'}]},
  {name: 'call-rounds-settle', contract: A.rounds, kind: 'tx', function: fn(`function settleRound(uint256 roundId, uint256[] tokenIds, bytes32[] controls, ${CALL}[] calls)`),
    description: "Call Book v3: score a round after its horizon from the judge's posted prices (an unrevealed round scores every call as a forfeit; pass an empty calls list). Anyone can call it. Moves no funds.",
    inputs: [{name: 'roundId', type: 'uint256', description: 'The round to score.'},
      {name: 'tokenIds', type: 'uint256[]', description: 'The Cats, as sealed.'},
      {name: 'controls', type: 'bytes32[]', description: 'The control fingerprints, as sealed.'},
      {name: 'calls', type: 'tuple[]', description: 'The revealed calls, exactly as revealed (empty for an unrevealed round).'}]},
  {name: 'call-rounds-unseat', contract: A.rounds, kind: 'tx', function: fn('function unseat(uint256 tokenId, address agent)'),
    description: "Call Book v3: end an agent's seat on your Cat, so it can no longer make calls for it. Only the Cat's current controller can.",
    inputs: [{name: 'tokenId', type: 'uint256', description: 'Your JazzCat number.'}, {name: 'agent', type: 'address', description: 'The agent to unseat.'}]},
  {name: 'call-rounds-round-of', contract: A.rounds, kind: 'read', function: fn('function roundOf(uint256 roundId) view returns ((address by, uint64 committedAt, uint16 count, uint8 mode, uint8 state, uint64 horizonAt, bytes32 root, bytes32 catsHash, bytes32 callsHash))'),
    description: 'Call Book v3: one round: who sealed it, when, how many calls, PAPER or LIVE, its state (1 sealed, 2 revealed, 3 scored) and its horizon.',
    inputs: [{name: 'roundId', type: 'uint256', description: 'Round number.'}]},
  {name: 'call-rounds-stats-of', contract: A.rounds, kind: 'read', function: fn('function statsOf(uint256 tokenId, uint8 mode) view returns ((int32 chops, uint32 settled, uint32 wins, uint32 losses, uint32 flat, uint32 forfeits, int64 edgeBps) current, (int32 chops, uint32 settled, uint32 wins, uint32 losses, uint32 flat, uint32 forfeits, int64 edgeBps) lifetime, bytes32 control)'),
    description: "Call Book v3: a JazzCat's record under its current owner and over its life (right, wrong, flat, forfeit, and its track record score in the chops field). A record, not advice.",
    inputs: [{name: 'tokenId', type: 'uint256', description: 'JazzCat number.'}, {name: 'mode', type: 'uint8', description: '0 = PAPER, 1 = LIVE.'}]},
  {name: 'agent-control-of', contract: A.control, kind: 'read', function: fn('function controlOfAgent(uint256 agentId) view returns ((address root, bytes32 fingerprint, uint8 depth, bool guarded))'),
    description: 'Before you pay an agent: who really controls it (root), and whether permissions its earlier holders gave end when it changes hands (guarded). One check of four: the whole grade, free, is https://newjazzcity.pages.dev/grade/<agent number>.json (pass, check or fail).',
    inputs: [{name: 'agentId', type: 'uint256', description: 'ERC-8004 agent number on Robinhood Chain, e.g. 26026.'}]},
];
mkdirSync(OUT, {recursive: true});
for (const f of readdirSync(OUT)) if (f.endsWith('.recipe.json')) rmSync(new URL(f, OUT));
for (const r of R) {
  // inputs must match function.inputs by position and type
  r.function.inputs.forEach((p, i) => { if (!r.inputs[i] || r.inputs[i].type !== p.type) throw Error(`${r.name}: input ${i} ${r.inputs[i]?.type} != ${p.type}`); });
  if (r.inputs.length !== r.function.inputs.length) throw Error(`${r.name}: input count`);
  const out = {schema: 'oak-recipe/v1', project: 'new-jazz-city', name: r.name, description: r.description, chainId: 4663, contract: r.contract,
    function: {type: 'function', name: r.function.name, stateMutability: r.function.stateMutability, inputs: r.function.inputs, outputs: r.function.outputs},
    inputs: r.inputs, kind: r.kind, ...(r.approve ? {approve: r.approve} : {})};
  writeFileSync(new URL(`${r.name}.recipe.json`, OUT), JSON.stringify(out, null, 2) + '\n');
}
console.log(`${R.length} recipes written`);
