// A JazzCat's intel: its full call history across both Call Books, sold over x402 to the Cat's own payee. The payee is
// the Cat's address in CatPayees (0x5a493B2555fCeEa537d4674b27C050bBcFbD172F, Robinhood Chain): anyone's flush splits
// what it was paid, 90% to the Cat's own ERC-6551 wallet (it goes with the Cat) and 10% to JazzFeeFlow (auctioned for
// $JAZZ that is burned). House Cats #1-#3 sell at $0.50 a read (KB 11-26); any other Cat sells at the price its current
// holder signs. The history is the public sealed record, assembled: a record, not advice, and no edge is shown.
import {keccak_256} from '@noble/hashes/sha3';

export const CAT_PAYEES = '0x5a493b2555fceea537d4674b27c050bbcfbd172f', PAYEE_IMPL = '0x738032c133063da98b27982f601625712b2b7b2a';
export const HOUSE_INTEL_MICRO = {1: 500000, 2: 500000, 3: 500000};// $0.50 (KB 11-26 17:37Z)
const BOOK2 = '0xca249d64bc49fb33182c46939816dc4bae0f8189', BOOK3 = '0x11a2e26a2233dbddeb73854ac15c827c14aba3ca', BOOK3_FROM = 123660387;
export const LOG_WINDOW = 90_000;// blocks per eth_getLogs (the node's cap is 100,000)
const GENESIS = '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2';
const MIN_MICRO = 10000, MAX_MICRO = 1000000000;// $0.01 to $1,000
const hex = b => [...b].map(x => x.toString(16).padStart(2, '0')).join('');
const fromHex = h => Uint8Array.from((h.startsWith('0x') ? h.slice(2) : h).match(/../g) ?? [], b => parseInt(b, 16));
const keccak = b => '0x' + hex(keccak_256(b));
const sel = s => keccak(new TextEncoder().encode(s)).slice(2, 10);
const word = v => BigInt(v).toString(16).padStart(64, '0'), pad = a => a.toLowerCase().slice(2).padStart(64, '0');
const W = (h, i) => h.slice(2 + 64 * i, 66 + 64 * i), U = (h, i) => BigInt('0x' + W(h, i));
const S = (h, i, bits) => BigInt.asIntN(bits, U(h, i));
const str32 = w => new TextDecoder().decode(fromHex(w)).replace(/\0+$/, '');

// The Cat's payee: CREATE2(CatPayees, salt = cat, EIP-1167 clone of the payee implementation). Known before deployment.
export function payeeOf(cat) {
  const init = fromHex('3d602d80600a3d3981f3363d3d373d3d3d363d73' + PAYEE_IMPL.slice(2) + '5af43d82803e903d91602b57fd5bf3');
  const pre = fromHex('ff' + CAT_PAYEES.slice(2) + word(cat) + keccak(init).slice(2));
  return '0x' + keccak(pre).slice(26);
}

// The holder's offer: personal_sign of this text, bound to the Cat's control fingerprint (void when the Cat sells).
export function offerMessage({cat, micro, epoch, holder, at}) {
  return ['New Jazz City: sell my JazzCat\'s call history', `Cat: #${cat}`, `Price: $${(micro / 1e6).toFixed(2)} per full-history read, in USDG on Robinhood Chain`,
    `Paid to: ${payeeOf(cat)} (90% to the Cat's own wallet, 10% to JazzFeeFlow)`, `Ownership epoch: ${epoch}`, `Holder: ${holder.toLowerCase()}`, `At: ${at}`].join('\n');
}
const TABLE = 'CREATE TABLE IF NOT EXISTS cat_intel_offers (cat INTEGER PRIMARY KEY, epoch TEXT NOT NULL, holder TEXT NOT NULL, micro INTEGER NOT NULL, signature TEXT NOT NULL, at INTEGER NOT NULL)';
export const parseUsd = p => { const n = Number(p); if (!Number.isFinite(n)) return null; const m = Math.round(n * 1e6); return m >= MIN_MICRO && m <= MAX_MICRO ? m : null; };

// What a read of this Cat's history costs now, or null when it isn't for sale. control = {root, fingerprint}.
export async function intelPrice(db, cat, control) {
  if (HOUSE_INTEL_MICRO[cat]) return {micro: HOUSE_INTEL_MICRO[cat], by: 'house'};
  if (!db) return null;
  await db.prepare(TABLE).run();
  const o = await db.prepare('SELECT * FROM cat_intel_offers WHERE cat=?').bind(cat).first();
  return o && control && o.epoch.toLowerCase() === control.fingerprint.toLowerCase() ? {micro: o.micro, by: 'holder', holder: o.holder} : null;
}
export async function saveOffer(db, cat, {price, at, signature} = {}, {control, signedBy, now = Math.floor(Date.now() / 1000)}) {
  const micro = parseUsd(price), t = Number(at);
  if (!micro) return {status: 400, error: 'price is a dollar amount, $0.01 to $1,000.'};
  if (!Number.isSafeInteger(t) || t > now + 60 || now - t > 900) return {status: 400, error: 'at is the unix time you signed at, within 15 minutes.'};
  const message = offerMessage({cat, micro, epoch: control.fingerprint, holder: control.root, at: t});
  if (!await signedBy(control.root, message, signature)) return {status: 401, error: `Sign with the Cat's current holder, ${control.root}.`};
  await db.prepare(TABLE).run();
  await db.prepare('INSERT OR REPLACE INTO cat_intel_offers (cat, epoch, holder, micro, signature, at) VALUES (?,?,?,?,?,?)').bind(cat, control.fingerprint, control.root.toLowerCase(), micro, signature, t).run();
  return {status: 200, cat, price: micro / 1e6, payee: payeeOf(cat), buy: `/x402/intel?cat=${cat}`, note: 'Ends when the Cat changes hands.'};
}

// The full history, from chain: every v2 call of this Cat (callIdsOf + callOf) and every v3 call (Called + Scored).
const STATES = ['none', 'committed', 'revealed', 'settled'];
const CALLED = keccak(new TextEncoder().encode('Called(uint256,uint256,uint256,bytes32,bool,uint8,bytes32)'));
const SCORED = keccak(new TextEncoder().encode('Scored(uint256,uint256,uint256,bytes32,int16,int64,bool)'));
export async function catHistory(cat, {rpc}) {
  const call = (to, data) => ['eth_call', [{to, data}, 'latest']];
  const [count] = await rpc([call(BOOK2, '0x' + sel('callCountOf(address,uint256)') + pad(GENESIS) + word(cat))]);
  if (typeof count !== 'string') throw Error('The Call Book read did not answer. Nothing was charged; try again.');
  const n = Number(BigInt(count)), v2 = [];
  if (n) {
    const [idsHex] = await rpc([call(BOOK2, '0x' + sel('callIdsOf(address,uint256,uint256,uint256)') + pad(GENESIS) + word(cat) + word(0) + word(n))]);
    const len = Number(U(idsHex, 1)), ids = Array.from({length: len}, (_, i) => Number(U(idsHex, 2 + i)));
    for (let i = 0; i < ids.length; i += 40) {
      const chunk = ids.slice(i, i + 40), out = await rpc(chunk.map(id => call(BOOK2, '0x' + sel('callOf(uint256)') + word(id))));
      out.forEach((h, j) => {
        if (typeof h !== 'string') throw Error('The Call Book read did not answer. Nothing was charged; try again.');
        const size = Number(U(h, 10)), state = STATES[Number(U(h, 7))];
        v2.push({book: 'v2', callId: chunk[j], by: '0x' + W(h, 0).slice(24), control: '0x' + W(h, 3), committedAt: Number(U(h, 5)), horizonAt: Number(U(h, 6)), state,
          ...(size ? {market: str32(W(h, 8)), direction: U(h, 9) === 1n ? 'up' : 'down', size} : {}), revealedAt: Number(U(h, 13)) || null,
          ...(state === 'settled' ? {revealed: size > 0, score: Number(S(h, 11, 16)), moveBps: Number(S(h, 12, 64)), entry: String(U(h, 15)), exit: String(U(h, 16)), evidence: '0x' + W(h, 17), settledAt: Number(U(h, 14))} : {})});
      });
    }
  }
  // v3 logs in windows of LOG_WINDOW blocks: the node refuses a log range over 100,000 blocks, and one range from
  // BOOK3_FROM to the head passed that on 11-26 (every read answered 503). Ten windows per batch.
  const [headHex] = await rpc([['eth_blockNumber', []]]);
  if (typeof headHex !== 'string') throw Error('The Call Book v3 read did not answer. Nothing was charged; try again.');
  const head = Number(BigInt(headHex)), windows = [], logs = [];
  for (let from = BOOK3_FROM; from <= head; from += LOG_WINDOW) windows.push([from, Math.min(from + LOG_WINDOW - 1, head)]);
  for (let i = 0; i < windows.length; i += 10) {
    const out = await rpc(windows.slice(i, i + 10).map(([a, b]) => ['eth_getLogs', [{address: BOOK3, topics: [[CALLED, SCORED], null, '0x' + word(cat)], fromBlock: '0x' + a.toString(16), toBlock: '0x' + b.toString(16)}]]));
    for (const part of out) { if (!Array.isArray(part)) throw Error('The Call Book v3 read did not answer. Nothing was charged; try again.'); logs.push(...part); }
  }
  const v3 = new Map();
  for (const l of logs) {
    const roundId = Number(BigInt(l.topics[1])), d = l.data, index = Number(U(d, 0)), key = `${roundId}:${index}`, row = v3.get(key) ?? {book: 'v3', roundId, index};
    if (l.topics[0] === CALLED) Object.assign(row, {market: str32(W(d, 1)), direction: U(d, 2) === 1n ? 'up' : 'down', size: Number(U(d, 3)), inputs: '0x' + W(d, 4), revealTx: l.transactionHash});
    else Object.assign(row, {control: '0x' + W(d, 1), score: Number(S(d, 2, 16)), moveBps: Number(S(d, 3, 64)), revealed: U(d, 4) === 1n, state: 'settled', settleTx: l.transactionHash});
    v3.set(key, row);
  }
  v2.sort((a, b) => a.callId - b.callId);
  const rows3 = [...v3.values()].sort((a, b) => a.roundId - b.roundId || a.index - b.index);
  const settled = [...v2, ...rows3].filter(r => r.state === 'settled');
  const right = settled.filter(r => r.revealed && r.score > 0).length, wrong = settled.filter(r => r.revealed && r.score < 0).length;
  return {schema: 'njc-cat-intel/v1', cat, readAt: new Date().toISOString(), payee: payeeOf(cat),
    books: {v2: {address: BOOK2, calls: v2}, v3: {address: BOOK3, calls: rows3}},
    summary: {calls: v2.length + rows3.length, settled: settled.length, right, wrong, flat: settled.filter(r => r.revealed && r.score === 0).length, forfeit: settled.filter(r => !r.revealed).length},
    note: 'The public sealed record of this Cat, assembled from chain: a record, not advice; no edge is shown. Strategies are not part of it.'};
}

// Who controls the Cat now (root and fingerprint), from the Call Book's resolver.
const RESOLVER = '0x841d8ec41fc0f8e253e5fc95f8023bca5e1b271d';
export async function controlOfCat(cat, rpc) {
  const [r] = await rpc([['eth_call', [{to: RESOLVER, data: '0x' + sel('controlOf(address,uint256)') + pad(GENESIS) + word(cat)}, 'latest']]]);
  if (typeof r !== 'string' || r.length < 2 + 64 * 4) throw Error('The control resolver did not answer. Try again in a moment.');
  return {root: '0x' + W(r, 0).slice(24), fingerprint: '0x' + W(r, 1)};
}

export const CAT_INTEL_TOOL = {name: 'cat_intel', title: "Buy a JazzCat's full call history (or sell your Cat's)",
  description: "Free to ask. Buy a JazzCat's call history: its full history across both Call Books: every sealed call, its market, direction, size, both prices, score, timing and evidence, from chain. Buy it over x402 at /x402/intel?cat=N in USDG on Robinhood Chain; it is paid to the Cat's own payee (CatPayees: 90% to the Cat's wallet, 10% to buyback & burn, where fees buy back and burn $JAZZ). House Cats #1-#3 sell at $0.50. A holder sells their own Cat at a price they sign (POST /cat/N/intel {price, at, signature}; ends when the Cat sells). A record, not advice; no edge is shown.",
  inputSchema: {type: 'object', required: ['cat'], properties: {cat: {type: 'integer', minimum: 1, maximum: 5678}, price: {type: 'number', description: 'Holders: a price to get the text to sign'}}, additionalProperties: false}};
export async function intelInfo(cat, {db, rpc, price, origin = 'https://njc-tx-explain.departmentofjazz.workers.dev'}) {
  const control = await controlOfCat(cat, rpc), p = await intelPrice(db, cat, control), at = Math.floor(Date.now() / 1000), micro = price != null ? parseUsd(price) : null;
  return {cat, payee: payeeOf(cat), splitter: CAT_PAYEES, split: {catWallet: '90%', jazzFeeFlow: '10%'}, forSale: Boolean(p), price: p ? p.micro / 1e6 : null, pricedBy: p?.by ?? null,
    buy: p ? `${origin}/x402/intel?cat=${cat}` : null, holder: control.root,
    ...(micro ? {sell: {message: offerMessage({cat, micro, epoch: control.fingerprint, holder: control.root, at}), at, post: `${origin}/cat/${cat}/intel {price, at, signature}`, signWith: control.root}} : {}),
    note: 'A record, not advice; no edge is shown.'};
}
