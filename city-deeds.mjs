// city-deeds.mjs: the City's real-estate auction (department-of-jazz-standards CityDeeds), read live from chain and planned
// unsigned (KB 11-30: the first place sells by an auction in $JAZZ; 80% of the price is burned, 20% goes to the City; the
// winner gets the place as an NFT deed; whatever is built there is approved by the City first).
// Dark until CITY_DEEDS names the deployed contract: the tool isn't listed and GET /city/auction says it opens soon.
// Plans only: every step is a transaction for the bidder's own wallet to sign. A JazzCat bids from its own wallet, the
// steps wrapped in the wallet's execute() for its holder to send. This Worker holds no keys and moves nothing.
import {executeData} from './bull-release.mjs';

export const JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc';
const SEL = {activeDeed: '0xcd00dc23', reserve: '0xcd3293de', endsAt: '0x0a09284a', highBidder: '0x3ce123dc', highBid: '0xb6cc986f', minBid: '0x3e109a19',
  places: '0xe557bb4e', pending: '0x5eebea20', totalBurned: '0xd89135cd', totalToCity: '0x9fe9b465', sales: '0xaace52fe', paused: '0x5c975abb', city: '0xfd0160fe',
  bid: '0x454a2ab3', settle: '0x11da60b4', withdraw: '0x3ccfd60b', approve: '0x095ea7b3', allowance: '0xdd62ed3e', balanceOf: '0x70a08231'};
export const TOPICS = {bid: '0xa97c713bf38300f289622283dddce748d4a53960953ea2d4f9e9d2a799665ffc', settled: '0xb2790cfbb501cb5d139a6d2e6b8157f1e9fc7043f1354b6645d9accfa9d95582',
  started: '0xe20c7ed03b77b6bb73d1bf52d4e9c4eef09619d937947bd2e0313c7d13626e76'};
const ADDR = /^0x[0-9a-f]{40}$/, low = a => String(a || '').toLowerCase(), word = v => BigInt(v).toString(16).padStart(64, '0'), aw = a => low(a).slice(2).padStart(64, '0');
const big = h => (h && h !== '0x' ? BigInt(h) : 0n), addrOf = h => (h && h.length >= 66 ? '0x' + h.slice(-40).toLowerCase() : null);
// New Jazz City's own wallets never bid in its auctions (shell 11:51 P2: the City bidding would read as fake demand).
// The site's functions/_lib/ours.js OURS, plus the pools, gas station, judge, 2906 session key and the Bull partner ref
// (lab.mjs OURS). A Cat held by any of these (house Cats #1-#3 and every Cat in 2906) can't bid either.
export const OURS = new Set(['0x0c0b48beba6c89ce591b0092b1f5ea83481d2906', '0xff122dfec6029510aa36996ec6f5a67c84d75bdb', '0xb7e507034618e122aef4a032d1678453b3c9f60b',
  '0x4830bf3f2c0d554dbdcba6e60fa55bfdea1c4e26', '0xdffe0cbe05cff4978b781da5f19ccf1ff0afc3c1',
  '0x1479be07e26976fd712db34f7bc1b8ac523f806e', '0xe954b56c13aa94fb60f6b3b38657eb82be74cd82', '0x9601d2d736f3e5e7295fce258314392fc65139fd',
  '0x03561c2e830f2f638aef4d875d20a840c6b68ff8', '0x505ab3fc875aae304da9468349ffcc8e066c6a30', '0xba7605d3195d14692526b4759cf6b8100caef201',
  '0xc59db4f1ddd6da876847dc1b647276f4908d3c65', '0x9bb0bb14538c2ca006f46d23dda2f5f480d81429', '0x91eadf9b308b85458d652109981fc260c6bff5ba',
  '0xc13d826a266c798062fbdf9376761fbea42c3ad0', '0x9b35a148b9441bd54c986c4b9e16dda1715c2933', '0x429a965fc8b7fc214a33e1ea0de6ece6df59a174',
  '0xf4ddab4ad61ab96ca6361326fde48a567da6f81f', '0xfa088bee40d03261d5a42428c54543830ddd1ca7', '0x338363c90595b8a35539c5f232108cb4090f0d8e']);
export const deedsAddress = env => (ADDR.test(low(env?.CITY_DEEDS)) ? low(env.CITY_DEEDS) : null);
// $JAZZ has 18 decimals. Amounts come in as whole or decimal $JAZZ ("25000", "1250.5").
export const units = s => { const m = /^(\d{1,12})(?:\.(\d{1,18}))?$/.exec(String(s ?? '').trim()); if (!m) return null; return BigInt(m[1]) * 10n ** 18n + BigInt((m[2] || '').padEnd(18, '0') || '0'); };
export const jazzOf = v => { const s = BigInt(v).toString().padStart(19, '0'); return (s.slice(0, -18) + '.' + s.slice(-18)).replace(/\.?0+$/, ''); };
// places(uint256) returns (string placeId, string name, bytes32 terms).
export function decodePlace(hex) {
  const d = String(hex || '').replace(/^0x/, ''); if (d.length < 192) return null;
  const at = i => Number(BigInt('0x' + d.slice(i * 2, i * 2 + 64))), str = off => { const n = at(off); return Buffer.from(d.slice((off + 32) * 2, (off + 32 + n) * 2), 'hex').toString('utf8'); };
  try { return {placeId: str(at(0)), name: str(at(32)), terms: '0x' + d.slice(128, 192)}; } catch { return null; }
}

/// The auction now, read from chain. rpc(calls) -> results (null for a revert).
export async function deedRead(deeds, rpc, now = Date.now()) {
  const keys = ['activeDeed', 'reserve', 'endsAt', 'highBidder', 'highBid', 'minBid', 'totalBurned', 'totalToCity', 'sales', 'paused', 'city'];
  const r = await rpc(keys.map(k => ['eth_call', [{to: deeds, data: SEL[k]}, 'latest']]));
  if (r.some(x => x == null)) throw Object.assign(Error('The auction contract could not be read; try again.'), {status: 503});
  const v = Object.fromEntries(keys.map((k, i) => [k, r[i]])), active = Number(big(v.activeDeed)), endsAt = Number(big(v.endsAt));
  let place = null;
  if (active) { const [p] = await rpc([['eth_call', [{to: deeds, data: SEL.places + word(active)}, 'latest']]]); place = decodePlace(p); }
  const highBidder = addrOf(v.highBidder);
  return {schema: 'njc-deed-auction/v1', contract: deeds, chain: 'Robinhood Chain', chainId: 4663, token: JAZZ,
    open: !!active && now / 1000 < endsAt, deed: active || null, place, endsAt: active ? new Date(endsAt * 1000).toISOString() : null,
    reserve: active ? jazzOf(big(v.reserve)) : null, highBid: big(v.highBid) ? jazzOf(big(v.highBid)) : null,
    highBidder: highBidder && highBidder !== '0x' + '0'.repeat(40) ? highBidder : null, minBid: active ? jazzOf(big(v.minBid)) : null,
    readyToSettle: !!active && now / 1000 >= endsAt, sales: Number(big(v.sales)), burned: jazzOf(big(v.totalBurned)), toCity: jazzOf(big(v.totalToCity)),
    city: addrOf(v.city), paused: big(v.paused) === 1n, rule: '80% of each price is burned and 20% goes to the City. The winner gets the place as an NFT deed. Whatever is built on it is approved by the City first.'};
}

export const DEEDS_TOOL = {name: 'deed_auction', title: "Bid on a place in New Jazz City",
  description: "Free, plans only. The City's real-estate auction in $JAZZ: see the place up for auction, its high bid and when it ends (action read); get the steps to bid from your wallet or your JazzCat's wallet (action bid, with amount in $JAZZ); end it after the clock runs out (settle, anyone); or take back an outbid bid (withdraw). 80% of each price is burned and 20% goes to the City; the winner gets the place as an NFT deed, and whatever is built on it is approved by the City first. You sign every step yourself.",
  inputSchema: {type: 'object', additionalProperties: false, properties: {
    action: {type: 'string', enum: ['read', 'bid', 'settle', 'withdraw']},
    amount: {type: 'string', description: 'bid: the $JAZZ to bid, e.g. "25000" (at least the minimum bid)'},
    cat: {type: 'integer', minimum: 1, maximum: 5678, description: "bid/withdraw from this JazzCat's own wallet (its holder sends the steps)"},
    from: {type: 'string', description: 'bid/withdraw from this wallet (full address), when not a Cat'}}},
  annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true}};

const fail = text => ({content: [{type: 'text', text}], isError: true});
const done = out => ({content: [{type: 'text', text: JSON.stringify(out)}], structuredContent: out});

/// deps: {env, rpc, catWallet(n), catHolder(n), now}
export async function deedAuction(a = {}, deps) {
  const deeds = deedsAddress(deps.env);
  if (!deeds) return fail("The City's first real-estate auction opens soon.");
  const action = a.action || 'read';
  if (!['read', 'bid', 'settle', 'withdraw'].includes(action)) return fail('action is read, bid, settle or withdraw.');
  let s; try { s = await deedRead(deeds, deps.rpc, deps.now?.() ?? Date.now()); } catch (e) { return fail(e.message); }
  if (action === 'read') return done({...s, line: s.open ? `${s.place?.name || 'A place'} is up for auction until ${s.endsAt}: ${s.highBid ? `high bid ${s.highBid} $JAZZ` : `opening bid ${s.reserve} $JAZZ`}; the next bid is at least ${s.minBid} $JAZZ.`
    : s.readyToSettle ? 'The auction has ended; anyone can settle it now (action settle).' : 'No place is up for auction right now.'});
  if (action === 'settle') {
    if (!s.readyToSettle) return fail(s.open ? `The auction runs until ${s.endsAt}; it can be settled after that.` : 'No auction to settle.');
    return done({...s, next: 'settle', transaction: {chainId: 4663, to: deeds, value: '0', data: SEL.settle}, sendFrom: 'any wallet', line: 'Send settle() from any wallet: it burns 80% of the price, sends 20% to the City and gives the winner the deed.'});
  }
  // bid / withdraw: whose wallet
  let wallet, holder = null, cat = null;
  if (a.cat != null) {
    cat = Number(a.cat); if (!Number.isInteger(cat) || cat < 1 || cat > 5678) return fail('cat is a JazzCat number, 1 to 5678.');
    try { [wallet, holder] = (await Promise.all([deps.catWallet(String(cat)), deps.catHolder(String(cat))])).map(low); } catch { return fail('The Cat could not be read; try again.'); }
    if (!ADDR.test(wallet) || !ADDR.test(holder)) return fail('The Cat could not be read; try again.');
  } else if (ADDR.test(low(a.from))) wallet = low(a.from);
  else return fail('Say which wallet: cat (your JazzCat) or from (a full wallet address).');
  const wrap = (to, data, purpose) => cat ? {chainId: 4663, from: holder, to: wallet, value: '0', data: executeData(to, data), purpose: `JazzCat #${cat}'s wallet: ${purpose}`}
    : {chainId: 4663, from: wallet, to, value: '0', data, purpose};
  if (action === 'withdraw') {
    const [p] = await deps.rpc([['eth_call', [{to: deeds, data: SEL.pending + aw(wallet)}, 'latest']]]);
    if (!big(p)) return fail(`Nothing to take back for ${wallet}.`);
    return done({...s, next: 'withdraw', wallet, refund: jazzOf(big(p)), steps: [wrap(deeds, SEL.withdraw, `take back ${jazzOf(big(p))} $JAZZ`)], sendFrom: cat ? holder : wallet});
  }
  if (OURS.has(wallet) || (holder && OURS.has(holder))) return fail("New Jazz City's own wallets don't bid in its auctions.");
  if (!s.open) return fail(s.readyToSettle ? 'The auction has ended; it can be settled now.' : 'No place is up for auction right now.');
  const amt = units(a.amount); if (!amt) return fail('amount is the $JAZZ to bid, e.g. "25000".');
  const min = units(s.minBid); if (amt < min) return fail(`The next bid is at least ${s.minBid} $JAZZ.`);
  const [bal, allow] = await deps.rpc([['eth_call', [{to: JAZZ, data: SEL.balanceOf + aw(wallet)}, 'latest']], ['eth_call', [{to: JAZZ, data: SEL.allowance + aw(wallet) + aw(deeds)}, 'latest']]]);
  if (big(bal) < amt) return fail(`${cat ? `JazzCat #${cat}'s wallet` : 'That wallet'} ${wallet} holds ${jazzOf(big(bal))} $JAZZ; the bid needs ${jazzOf(amt)}.`);
  const steps = [...(big(allow) < amt ? [wrap(JAZZ, SEL.approve + aw(deeds) + word(amt), `let the auction take exactly ${jazzOf(amt)} $JAZZ`)] : []),
    wrap(deeds, SEL.bid + word(amt), `bid ${jazzOf(amt)} $JAZZ on ${s.place?.name || 'the place'}`)];
  return done({...s, next: 'bid', wallet, amount: jazzOf(amt), steps, sendFrom: cat ? holder : wallet,
    note: 'If you are outbid, your $JAZZ is credited back: take it with action withdraw. A bid in the last 15 minutes extends the clock to 15 minutes.'});
}

/// GET /city/auction: the auction now plus its recent bids (for City Live).
export async function auctionView(env, rpc, {now = Date.now(), fromBlock = null} = {}) {
  const deeds = deedsAddress(env);
  if (!deeds) return {schema: 'njc-deed-auction/v1', open: false, opensSoon: true, line: "The City's first real-estate auction opens soon."};
  const s = await deedRead(deeds, rpc, now);
  let bids = [];
  try {
    const from = fromBlock ?? (Number(env?.CITY_DEEDS_FROM) > 0 ? '0x' + Number(env.CITY_DEEDS_FROM).toString(16) : 'earliest');
    const [logs] = await rpc([['eth_getLogs', [{address: deeds, topics: [TOPICS.bid], fromBlock: from, toBlock: 'latest'}]]]);
    bids = (logs || []).slice(-50).reverse().map(l => ({deed: Number(BigInt(l.topics[1])), bidder: '0x' + l.topics[2].slice(26), amount: jazzOf(BigInt('0x' + l.data.slice(2, 66))), tx: l.transactionHash, block: Number(BigInt(l.blockNumber))}));
  } catch { bids = null; }
  return {...s, bids};
}
