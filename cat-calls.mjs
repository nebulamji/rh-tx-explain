// Cat calls in the Cat MCP. A JazzCat's calls live in JazzCatsCallBook on Robinhood Chain: sealed as a hash before the
// move, revealed, and scored at the horizon by an independent judge from public one-minute prices (Coinbase spot,
// Hyperliquid perps, Polymarket, Kalshi, memes). The score is the Cat's Chops: kept per owner, so a buyer never inherits
// a seller's record as their own. cat_calls reads it; cat_call_plan prepares a holder's own call as unsigned transactions.
// Calls are a public sealed record, not advice: the house Cats' rules have shown no edge, and nothing here says otherwise.
import {keccak_256} from '@noble/hashes/sha3';

export const CALL_BOOK = '0xca249d64bc49fb33182c46939816dc4bae0f8189', GENESIS = '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2';
const RESOLVER = '0x841d8ec41fc0f8e253e5fc95f8023bca5e1b271d';// the Call Book's own resolver (Standard No. 1, v1.1)
const CHOPS = 'https://newjazzcity.pages.dev/api/public/chops?network=mainnet';
const MIN_HORIZON = 3600, MAX_HORIZON = 2592000, MAX_SIZE = 5;
const hex = b => [...b].map(x => x.toString(16).padStart(2, '0')).join('');
const keccak = bytes => '0x' + hex(keccak_256(bytes));
const sel = sig => keccak(new TextEncoder().encode(sig)).slice(2, 10);
const word = v => BigInt(v).toString(16).padStart(64, '0'), pad = a => a.toLowerCase().slice(2).padStart(64, '0');
const fromHex = h => Uint8Array.from(h.slice(2).match(/../g) ?? [], b => parseInt(b, 16));
const SEL = {commit: sel('commit(address,uint256,bytes32,uint64)'), reveal: sel('reveal(uint256,bytes32,bool,uint8,bytes32)'), controlOf: sel('controlOf(address,uint256)')};

// A market code is what the Call Book stores (32 bytes) and what the judge prices: spot BTC/ETH/SOL/AVAX, HL:<coin>
// (Hyperliquid perps), HIP4:#<n>, PM:<id> (Polymarket), KS:<ticker> (Kalshi), MEME:<id>, NFT:<slug>.
const MARKET = [/^(BTC|ETH|SOL|AVAX)$/, /^HL:[A-Z0-9]{1,12}$/, /^HIP4:#\d{2,12}$/, /^PM:\d{1,12}$/, /^KS:[A-Z0-9][A-Z0-9.\-]{2,28}$/, /^MEME:[a-z0-9-]{2,26}$/, /^NFT:[a-z0-9-]{2,28}$/];
export function marketCode(input) {
  const s = String(input ?? '').trim(), up = /^[a-z]{3,4}$/.test(s) ? s.toUpperCase() : s;
  return new TextEncoder().encode(up).length <= 32 && MARKET.some(r => r.test(up)) ? up : null;
}
const asset32 = code => { const b = new TextEncoder().encode(code), out = new Uint8Array(32); out.set(b); return '0x' + hex(out); };
// keccak256(abi.encode(bytes32 asset, bool up, uint8 size, bytes32 salt)): the Call Book's commitmentOf.
export function commitmentOf(code, up, size, salt) {
  return keccak(fromHex('0x' + asset32(code).slice(2) + word(up ? 1 : 0) + word(size) + salt.slice(2)));
}

// The house Cats, by personality only. Their strategies are for the Cats and their holders, never a public surface.
export const HOUSE_CATS = {1: 'the contrarian', 2: 'the chaser', 3: 'the hothead'};

export const CAT_CALLS_TOOLS = [
  {name: 'cat_calls', title: "A JazzCat's calls and Chops, or the board",
    description: 'Free. Every JazzCat call is sealed on Robinhood Chain before the move and scored by an independent judge at its horizon. With cat: its Chops under its current owner and over its life (wins, losses, forfeits, edge in bps), its calls with direction, size, market, prices and the tx. Without cat: the board (Cats and the agents calling for them) and recent calls. Calls are a public record, not advice; they have shown no edge.',
    inputSchema: {type: 'object', properties: {cat: {type: 'integer', minimum: 1, maximum: 5678}, call: {type: 'integer', minimum: 0}}, additionalProperties: false}},
  {name: 'cat_calls_method', title: 'How Cat Calls are tested, and the full record',
    description: 'Free. How every JazzCat call is tested (sealed as a hash before the move, revealed, settled at the horizon by a judge that controls no Cat, priced from public one-minute candles, scored by the contract) and the live record rebuilt call by call from chain: right, wrong, flat and forfeit per Cat and per agent, lifetime and under the current owner, both hit rates with 95% ranges, late reveals and forfeits, and how to recompute it all with no API. Every call is PAPER (scored, no trade). A record, not advice.',
    inputSchema: {type: 'object', properties: {}, additionalProperties: false}},
  {name: 'cat_call_plan', title: "Make your Cat's call (unsigned)",
    description: "Free. For a Cat's current holder: prepares a call as unsigned transactions. Seal it now (commit: a hash, so nobody sees the call until you reveal it), then reveal it (any time before the judge settles at the horizon). Returns the salt: keep it, because a call that is never revealed settles as a full loss at its size. Markets: BTC, ETH, SOL, AVAX, HL:<coin> (Hyperliquid perps), PM:<id> (Polymarket), KS:<ticker> (Kalshi). Size 1 to 5, horizon 1 hour to 30 days. Checks on chain that the wallet controls the Cat and that its path is guarded.",
    inputSchema: {type: 'object', required: ['cat', 'market', 'direction'], properties: {cat: {type: 'integer', minimum: 1, maximum: 5678}, market: {type: 'string'},
      direction: {type: 'string', enum: ['up', 'down']}, size: {type: 'integer', minimum: 1, maximum: MAX_SIZE}, horizonSeconds: {type: 'integer', minimum: MIN_HORIZON, maximum: MAX_HORIZON},
      holder: {type: 'string', description: '0x wallet that controls the Cat'}}, additionalProperties: false}},
];

export async function catCalls({cat, call} = {}, {fetchImpl = fetch} = {}) {
  const q = cat != null ? `&cat=${Number(cat)}` : call != null ? `&call=${Number(call)}` : '&limit=20';
  const r = await fetchImpl(CHOPS + q, {signal: AbortSignal.timeout(20000)});
  if (!r.ok) throw Error('The Call Book read did not answer. Try again in a moment.');
  const d = await r.json();
  const out = {...d, callBook: CALL_BOOK, judge: 'independent of every Cat (Rule R); settles at the horizon from public one-minute prices',
    note: 'A public sealed record, not advice. Chops count wins and losses by size; an unrevealed call is a full loss.',
    board: 'https://newjazzcity.pages.dev/api/public/chops?network=mainnet'};
  if (cat != null && HOUSE_CATS[cat]) out.houseCat = HOUSE_CATS[cat];
  return out;
}

// How a call is tested, as data an agent can follow step by step. The record itself is rebuilt live by the site's
// /api/public/calls from the Call Book; scripts/calls-recompute.mjs does the same rebuild with no API at all.
export const CALLS_METHOD = {
  mode: 'PAPER: every call on the Call Book is sealed, revealed and scored with no trade behind it. LIVE calls (traded inside limits the holder signs) will be labelled LIVE.',
  steps: [
    {step: 'seal', what: 'The Cat\'s controller, or an agent holding the holder\'s signed grant (commitAsAgent), commits keccak256(abi.encode(bytes32 asset, bool up, uint8 size, bytes32 salt)) with a horizon. Only the hash and the block time go on chain.'},
    {step: 'reveal', what: 'Anyone holding the plaintext reveals it; the contract recomputes the hash and refuses a mismatch. House Cats reveal 30 to 50 minutes after the seal.'},
    {step: 'settle', what: 'The judge settles at or after the horizon (1 hour for house calls; 1 hour to 30 days allowed). The contract refuses an early settle and checks on every settle that the judge shares no controller with the Cat (Rule R).'},
    {step: 'price', what: 'Spot BTC/ETH/SOL/AVAX: the Coinbase public one-minute close. Entry = the close of the minute containing the seal block time; exit = the close of the minute containing the horizon; a minute with no trades falls back to the nearest earlier minute within 10 minutes. Stored x 10^8.',
      evidence: 'keccak256("coinbase:<PAIR>:1m-close:<entry minute>|coinbase:<PAIR>:1m-close:<exit minute>") is on chain as the call\'s evidence; an unrevealed call carries keccak256("unrevealed: full loss").'},
    {step: 'score', what: 'The contract scores: right +size, wrong -size (size 1 to 5), no move 0, never revealed -5 (a forfeit, the worst score), so hiding a loss never helps.'},
    {step: 'records', what: 'Each call keeps its own record; each Cat keeps a lifetime record and one per owner (control fingerprint, DoJ Standard No. 1: a buyer starts at zero); each agent keeps a record across every Cat it called for.'},
  ],
  hitRates: 'hitRate = right / (right + wrong), flat left out; hitRateForfeitsWrong counts every forfeit as wrong. Ranges are Wilson 95% intervals: a range that includes 50% shows no edge.',
  recompute: {script: 'https://github.com/nebulamji/rh-tx-explain/blob/main/scripts/calls-recompute.mjs', run: 'node scripts/calls-recompute.mjs [--prices]',
    byHand: 'callCount(), callOf(id) for each id, then statsOf(Genesis, cat) and statsOfAgent(agent) on the Call Book; compare.'},
  page: 'https://newjazzcity.pages.dev/calls/method/',
};
const RECORD = 'https://newjazzcity.pages.dev/api/public/calls?network=mainnet';

export async function callsMethod({fetchImpl = fetch} = {}) {
  const out = {callBook: CALL_BOOK, genesis: GENESIS, chainId: 4663, method: CALLS_METHOD};
  try {
    const r = await fetchImpl(RECORD, {signal: AbortSignal.timeout(25000)});
    if (!r.ok) throw Error(String(r.status));
    const d = await r.json();
    return {...out, readAt: d.readAt, judge: d.judge, calls: d.calls, settled: d.settled, open: d.open, total: d.total, cats: d.cats, agents: d.agents,
      checks: d.checks, note: d.note, record: RECORD};
  } catch {
    return {...out, record: RECORD, recordError: 'The live record did not answer; the method stands, and the record can be rebuilt from chain with the recompute script.',
      note: 'A public sealed record, not advice.'};
  }
}

export async function callPlan({cat, market, direction, size = 1, horizonSeconds = MIN_HORIZON, holder} = {}, {rpc, salt} = {}) {
  if (!Number.isInteger(cat) || cat < 1 || cat > 5678) throw Error('cat is a JazzCat number, 1 to 5,678.');
  const code = marketCode(market);
  if (!code) throw Error('market is BTC, ETH, SOL, AVAX, HL:<coin>, HIP4:#<n>, PM:<id>, KS:<ticker>, MEME:<id> or NFT:<slug>.');
  if (direction !== 'up' && direction !== 'down') throw Error('direction is up or down.');
  if (!Number.isInteger(size) || size < 1 || size > MAX_SIZE) throw Error('size is 1 to 5.');
  if (!Number.isInteger(horizonSeconds) || horizonSeconds < MIN_HORIZON || horizonSeconds > MAX_HORIZON) throw Error('horizonSeconds is 3,600 (1 hour) to 2,592,000 (30 days).');
  const [r] = await rpc([['eth_call', [{to: RESOLVER, data: '0x' + SEL.controlOf + pad(GENESIS) + word(cat)}, 'latest']]]);
  if (typeof r !== 'string' || r.length < 2 + 64 * 4) throw Error('The control resolver did not answer. Try again in a moment.');
  const root = '0x' + r.slice(26, 66), guarded = BigInt('0x' + r.slice(194, 258)) === 1n;
  const checks = {controller: root, guarded, holderControls: holder ? holder.toLowerCase() === root : null};
  const up = direction === 'up', s = salt ?? '0x' + hex(crypto.getRandomValues(new Uint8Array(32))), commitment = commitmentOf(code, up, size, s);
  const blockers = [];
  if (!guarded) blockers.push('The Cat\'s ownership path is not guarded, so the Call Book refuses the seal. Turn on the guard for the Cat\'s wallet first.');
  if (holder && !checks.holderControls) blockers.push(`That wallet does not control JazzCat #${cat}; ${root} does. Only the controller (or an agent it grants) can seal.`);
  return {cat, market: code, direction, size, horizonSeconds, salt: s, commitment, checks, blockers, ready: blockers.length === 0,
    keepTheSalt: 'Store the salt now. Without it the call cannot be revealed and settles as a full loss at size ' + size + '.',
    steps: [
      {step: 1, what: 'Seal the call', chainId: 4663, from: root, to: CALL_BOOK, value: '0', data: '0x' + SEL.commit + pad(GENESIS) + word(cat) + commitment.slice(2) + word(horizonSeconds),
        after: 'Read callId from the Committed event in the receipt (topic 1).'},
      {step: 2, what: 'Reveal it (any time before the horizon; anyone holding the salt can)', chainId: 4663, to: CALL_BOOK, value: '0',
        dataTemplate: '0x' + SEL.reveal + '{callId as 32-byte hex}' + asset32(code).slice(2) + word(up ? 1 : 0) + word(size) + s.slice(2)},
      {step: 3, what: 'The judge settles it at the horizon; read the score with cat_calls({cat})'},
    ],
    note: 'A public sealed record, not advice. Your Chops follow the Cat\'s owner: a buyer starts a new record.'};
}
