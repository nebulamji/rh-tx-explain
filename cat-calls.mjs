// Cat calls in the Cat MCP. A JazzCat's calls live in JazzCatsCallBook on Robinhood Chain: sealed as a hash before the
// move, revealed, and scored at the horizon by an independent judge from public one-minute prices (Coinbase spot,
// Hyperliquid perps, Polymarket, Kalshi, memes). The score is the Cat's Chops: kept per owner, so a buyer never inherits
// a seller's record as their own. cat_calls reads it; cat_call_plan prepares a holder's own call as unsigned transactions.
// Calls are a public sealed record, not advice: the house Cats' rules have shown no edge, and nothing here says otherwise.
import {keccak_256} from '@noble/hashes/sha3';

export const CALL_BOOK = '0xca249d64bc49fb33182c46939816dc4bae0f8189', GENESIS = '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2';
// Call Book v3 (rounds): where calls go since 2026-11-26 16:50 UTC. v2 (CALL_BOOK) is retired for new calls and stays readable.
export const CALL_ROUNDS = '0x11a2e26a2233dbddeb73854ac15c827c14aba3ca';
const RESOLVER = '0x841d8ec41fc0f8e253e5fc95f8023bca5e1b271d';// the Call Book's own resolver (Standard No. 1, v1.1)
const CHOPS = 'https://newjazzcity.pages.dev/api/public/chops?network=mainnet';
const MIN_HORIZON = 3600, MAX_HORIZON = 2592000, MAX_SIZE = 5;
const hex = b => [...b].map(x => x.toString(16).padStart(2, '0')).join('');
const keccak = bytes => '0x' + hex(keccak_256(bytes));
const sel = sig => keccak(new TextEncoder().encode(sig)).slice(2, 10);
const word = v => BigInt(v).toString(16).padStart(64, '0'), pad = a => a.toLowerCase().slice(2).padStart(64, '0');
const fromHex = h => Uint8Array.from(h.slice(2).match(/../g) ?? [], b => parseInt(b, 16));
const SEL = {commit: sel('commit(address,uint256,bytes32,uint64)'), reveal: sel('reveal(uint256,bytes32,bool,uint8,bytes32)'), controlOf: sel('controlOf(address,uint256)'),
  commitRound: sel('commitRound(bytes32,uint256[],uint64,uint8)'), revealRound: sel('revealRound(uint256,uint256[],bytes32[],(bytes32,bool,uint8,bytes32,bytes32)[])')};
// The inputs manifest a v3 call commits to: its feeds and tools, never its rules. Canonical JSON (the runner's format):
// {"feeds":[...sorted],"tools":[...sorted],"v":1}; the leaf carries keccak256 of it.
export function inputsManifest({feeds = [], tools = []} = {}) {
  const clean = l => [...new Set((Array.isArray(l) ? l : []).map(String).filter(x => /^[a-z0-9]+:[A-Za-z0-9._:\-]{1,80}$/.test(x)))].sort();
  return JSON.stringify({feeds: clean(feeds), tools: clean(tools), v: 1});
}
// A v3 leaf: keccak256(abi.encode(uint256 index, uint256 tokenId, bytes32 asset, bool up, uint8 size, bytes32 salt, bytes32 inputs)).
export function leafOf(index, cat, code, up, size, salt, inputs) {
  return keccak(fromHex('0x' + word(index) + word(cat) + asset32(code).slice(2) + word(up ? 1 : 0) + word(size) + salt.slice(2) + inputs.slice(2)));
}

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
  {name: 'cat_calls', title: "A JazzCat's calls and track record, or the leaderboard",
    description: 'Free. Every JazzCat call is sealed on Robinhood Chain before the move and scored by an independent judge at its horizon. With cat: its track record under its current owner and over its life (wins, losses, forfeits, edge in bps), its calls with direction, size, market, prices and the tx. Without cat: the leaderboard (Cats and the agents calling for them) and recent calls. Calls are a public record, not advice; they have shown no edge.',
    inputSchema: {type: 'object', properties: {cat: {type: 'integer', minimum: 1, maximum: 5678}, call: {type: 'integer', minimum: 0}}, additionalProperties: false}},
  {name: 'cat_calls_method', title: 'How Cat calls are tested, and the full record',
    description: 'Free. How every JazzCat call is tested (sealed as a hash before the move, revealed, settled at the horizon by a judge that controls no Cat, priced from public one-minute candles, scored by the contract) and the live record rebuilt call by call from chain: right, wrong, flat and forfeit per Cat and per agent, lifetime and under the current owner, both hit rates with 95% ranges, late reveals and forfeits, and how to recompute it all with no API. Every call is PAPER (scored, no trade). A record, not advice.',
    inputSchema: {type: 'object', properties: {}, additionalProperties: false}},
  {name: 'cat_call_plan', title: "Make your Cat's call (unsigned)",
    description: "Free. For a Cat's current holder: prepares a call on Call Book v3 as unsigned transactions you send from your own wallet (you pay your own gas). Seal it now (a one-call round: only a hash goes on chain), then reveal it BEFORE the horizon: a round not revealed by its horizon is a forfeit at -5. Returns the salt and the reveal calldata: keep them. Markets: BTC, ETH, SOL, AVAX and Hyperliquid perps as HL:<COIN> (HL:BNB, HL:HYPE, HL:TAO; the judge prices these today). Size 1 to 5, horizon 1 hour to 30 days. inputs: the feeds and tools the call used (e.g. coinbase:ETH-USD:1m, orbio:web.search:<ledger id>), committed as a hash. Checks on chain that the wallet controls the Cat and that its path is guarded. A record, not advice.",
    inputSchema: {type: 'object', required: ['cat', 'market', 'direction'], properties: {cat: {type: 'integer', minimum: 1, maximum: 5678}, market: {type: 'string'},
      direction: {type: 'string', enum: ['up', 'down']}, size: {type: 'integer', minimum: 1, maximum: MAX_SIZE}, horizonSeconds: {type: 'integer', minimum: MIN_HORIZON, maximum: MAX_HORIZON},
      holder: {type: 'string', description: '0x wallet that controls the Cat'},
      inputs: {type: 'object', properties: {feeds: {type: 'array', items: {type: 'string'}}, tools: {type: 'array', items: {type: 'string'}}}, additionalProperties: false,
        description: 'What the call was made from: feeds (source:market:interval) and tools (orbio:<tool>:<ledger id>). Never your rule.'}}, additionalProperties: false}},
];

export async function catCalls({cat, call} = {}, {fetchImpl = fetch} = {}) {
  if (cat != null && (!Number.isSafeInteger(Number(cat)) || Number(cat) < 1 || Number(cat) > 5678))
    throw Object.assign(Error('Pass a JazzCat number from 1 to 5678.'), {status: 400});
  if (cat == null && call != null && (!Number.isSafeInteger(Number(call)) || Number(call) < 0))
    throw Object.assign(Error('Pass a nonnegative Call Book entry number.'), {status: 400});
  const q = cat != null ? `&cat=${Number(cat)}` : call != null ? `&call=${Number(call)}` : '&limit=20';
  const [d, all] = await Promise.all([
    fetchImpl(CHOPS + q, {signal: AbortSignal.timeout(20000)}).then(r => {
      if (r.status === 404) throw Object.assign(Error('The Call Book did not find that entry. Check its ID.'), {status: 404});
      if (!r.ok) throw Error('The Call Book read did not answer. Try again in a moment.');
      return r.json();
    }),
    fetchImpl(RECORD, {signal: AbortSignal.timeout(22000)}).then(r => r.ok ? r.json() : null).catch(() => null),
  ]);
  const allBooks = all ? (cat != null ? {books: all.books, readAt: all.readAt, ...(all.cats.find(c => c.cat === Number(cat)) ?? {cat: Number(cat), note: 'No settled calls yet.'})}
    : {books: all.books, readAt: all.readAt, total: all.total, chops: all.chops}) : null;
  const archiveComplete = !!allBooks && !all.indexing && all.books?.v3?.caughtUp === true;
  const out = {...d, ...(allBooks ? {allBooks: {...allBooks, indexing: all.indexing ?? null}} : {}), archiveComplete, callBook: CALL_BOOK, callRounds: CALL_ROUNDS, judge: 'independent of every Cat (Rule R); settles at the horizon from public one-minute prices',
    note: 'A public sealed record, not advice. The track record counts wins and losses by size; an unrevealed call is a full loss. The leaderboard fields above read Call Book v2 (retired for new calls 2026-11-26); allBooks sums v2 and v3.',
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
    {step: 'price', what: 'Spot BTC/ETH/SOL/AVAX: the Coinbase public one-minute close. Hyperliquid perps (HL:BNB, HL:HYPE, HL:TAO and any HL:<COIN>): Hyperliquid\'s public one-minute candle close. Entry = the close of the minute containing the seal block time; exit = the close of the minute containing the horizon; a minute with no trades falls back to the nearest earlier minute within 10 minutes. Stored x 10^8.',
      evidence: 'keccak256("coinbase:<PAIR>:1m-close:<entry minute>|coinbase:<PAIR>:1m-close:<exit minute>") is on chain as the call\'s evidence (Hyperliquid: "hyperliquid:<COIN>:1m-close:<minute>"; on Call Book v3 one hash covers every price in a post, in posting order, joined by "|"); an unrevealed call carries keccak256("unrevealed: full loss").'},
    {step: 'score', what: 'The contract scores: right +size, wrong -size (size 1 to 5), no move 0, never revealed -5 (a forfeit, the worst score), so hiding a loss never helps.'},
    {step: 'records', what: 'Each call keeps its own record; each Cat keeps a lifetime record and one per owner (control fingerprint, DoJ Standard No. 1: a buyer starts at zero); each agent keeps a record across every Cat it called for.'},
  ],
  hitRates: 'hitRate = right / (right + wrong), flat left out; hitRateForfeitsWrong counts every forfeit as wrong. Ranges are 95% confidence ranges: a range that includes 50% shows no edge.',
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

export async function callPlan({cat, market, direction, size = 1, horizonSeconds = MIN_HORIZON, holder, inputs} = {}, {rpc, salt} = {}) {
  if (!Number.isInteger(cat) || cat < 1 || cat > 5678) throw Error('cat is a JazzCat number, 1 to 5,678.');
  const code = marketCode(market);
  if (!code) throw Error('market is BTC, ETH, SOL, AVAX, HL:<coin>, HIP4:#<n>, PM:<id>, KS:<ticker>, MEME:<id> or NFT:<slug>.');
  if (direction !== 'up' && direction !== 'down') throw Error('direction is up or down.');
  if (!Number.isInteger(size) || size < 1 || size > MAX_SIZE) throw Error('size is 1 to 5.');
  if (!Number.isInteger(horizonSeconds) || horizonSeconds < MIN_HORIZON || horizonSeconds > MAX_HORIZON) throw Error('horizonSeconds is 3,600 (1 hour) to 2,592,000 (30 days).');
  const [r] = await rpc([['eth_call', [{to: RESOLVER, data: '0x' + SEL.controlOf + pad(GENESIS) + word(cat)}, 'latest']]]);
  if (typeof r !== 'string' || r.length < 2 + 64 * 4) throw Error('The control resolver did not answer. Try again in a moment.');
  const root = '0x' + r.slice(26, 66), control = '0x' + r.slice(66, 130), guarded = BigInt('0x' + r.slice(194, 258)) === 1n;
  const checks = {controller: root, control, guarded, holderControls: holder ? holder.toLowerCase() === root : null};
  const up = direction === 'up', s = salt ?? '0x' + hex(crypto.getRandomValues(new Uint8Array(32)));
  const manifest = inputsManifest(inputs), inputsHash = keccak(new TextEncoder().encode(manifest));
  // A one-call round: its Merkle root is the leaf itself.
  const leaf = leafOf(0, cat, code, up, size, s, inputsHash);
  const blockers = [];
  if (!guarded) blockers.push('The Cat\'s ownership path is not guarded, so the Call Book refuses the seal. Turn on the guard for the Cat\'s wallet first.');
  if (holder && !checks.holderControls) blockers.push(`That wallet does not control JazzCat #${cat}; ${root} does. Only the controller (or an agent it seats) can seal.`);
  if (!/^(BTC|ETH|SOL|AVAX)$|^HL:[A-Z0-9]{1,12}$/.test(code)) blockers.push(`The judge prices BTC, ETH, SOL, AVAX and Hyperliquid perps (HL:<COIN>, e.g. HL:HYPE) on Call Book v3 today; a ${code} call would score flat after 7 days unpriced.`);
  // commitRound(bytes32 root, uint256[] tokenIds, uint64 horizon, uint8 mode=PAPER): head 4 words, then the array.
  const sealData = '0x' + SEL.commitRound + leaf.slice(2) + word(128) + word(horizonSeconds) + word(0) + word(1) + word(cat);
  // revealRound(uint256 roundId, uint256[] tokenIds, bytes32[] controls, Call[] calls): head 4 words, three one-item arrays.
  const revealTail = word(128) + word(192) + word(256) + word(1) + word(cat) + word(1) + control.slice(2) + word(1)
    + asset32(code).slice(2) + word(up ? 1 : 0) + word(size) + s.slice(2) + inputsHash.slice(2);
  return {cat, market: code, direction, size, horizonSeconds, salt: s, leaf, inputs: manifest, inputsHash, checks, blockers, ready: blockers.length === 0,
    keepTheSalt: 'Store the salt and the reveal calldata now. Without them the round cannot be revealed and forfeits at -5.',
    book: CALL_ROUNDS,
    steps: [
      {step: 1, what: 'Seal the call (a one-call round)', chainId: 4663, from: root, to: CALL_ROUNDS, value: '0', data: sealData,
        after: 'Read roundId from the RoundCommitted event in the receipt (topic 1).'},
      {step: 2, what: 'Reveal it before the horizon (anyone holding this data can; a reveal at or after the horizon is refused)', chainId: 4663, to: CALL_ROUNDS, value: '0',
        dataTemplate: '0x' + SEL.revealRound + '{roundId as 32-byte hex}' + revealTail},
      {step: 3, what: 'The judge posts the prices and the round is scored after the horizon (anyone can trigger it); read it with cat_calls({cat}) or /api/public/calls'},
    ],
    note: 'A public sealed record, not advice. Your track record follows the Cat\'s owner: a buyer starts a new record.'};
}
