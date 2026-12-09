// floor.mjs: FLOOR (floor.supply) on Robinhood Chain, the fifth launchpad (group-lab, KB 12-08 night: "i'm meeting with Floor
// tomorrow… show them what we built"; tg/briefs/brief-floor.md). FLOOR is one program per chain (FloorAmm): a launch trades
// directly against it, and the money the program holds buys back every sell, so each launch has a floor price.
//   floor_read    a launch's live state, read from the chain at one block: price, floor, stage, tokens sold; or the newest
//                 launches; or a JazzCat's own launches (creator = the Cat's wallet).
//   floor_quote   a buy or sell quote from FloorAmm's own quoteBuy/quoteSell, with the unsigned plan: from the caller's wallet,
//                 or from a Cat's wallet as one executeBatch its holder signs.
//   floor_launch  a JazzCat's coin on FLOOR as ONE unsigned transaction for its holder: the Cat's wallet (tokenbound AccountV3
//                 executeBatch) calls createLaunch, so the Cat's wallet is the creator of record. Simulated from the holder.
// Guards, in code: FloorAmm's proxy and implementation are pinned by codehash (an upgrade waits out FLOOR's timelock; until
// these pins move with a review, every plan refuses); only two quotes (ETH and the real USDG), never the registry's ~200;
// no creator buy; refused while creates are paused; the ticker guard; exact approvals; every batch op is a CALL.
// New Jazz City never signs, sends or holds funds. FLOOR's partner API needs a key; nothing here uses it.
import {keccak_256} from '@noble/hashes/sha3.js';
import {bytesToHex, utf8ToBytes} from '@noble/hashes/utils.js';
import {sel, encode} from './montra.mjs';
import {copycatRefusal} from './ticker-guard.mjs';
import {listed} from './blocklist.mjs';
import {delegatedHolder, executeBatchData} from './cat-coin.mjs';

export const FLOOR_AMM = '0xf10000bd05c2c01793c6d55f027346469683d225';
// Read 12-09 05:1xZ at block ~133,637,925 (group-lab): the UUPS proxy's runtime and its EIP-1967 implementation.
export const PINS = Object.freeze({
  proxyCodehash: '0x46a010df31eb642b47284650e80051e8f6239a0c995003d230b437810bc4b9b4',
  implementation: '0x3cefe1d03ba20a8b3db9a321b5612594e1eb664a',
  implementationCodehash: '0x24b2d3d214577d58834906cf480483f3fe0f411ae8997e479a7c6544b5e0c194',
});
const IMPL_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
export const QUOTES = Object.freeze({
  ETH: {address: '0x0000000000000000000000000000000000000000', decimals: 18, symbol: 'ETH'},
  USDG: {address: '0x5fc5360d0400a0fd4f2af552add042d716f1d168', decimals: 6, symbol: 'USDG'},
});
// Preset 3: the launch type FLOOR's own launches use ($FLOOR, "Floor Cat"), the one that pays its team a Team Share from
// graduation. With no Team Slot members the creator, here the Cat's wallet, receives the whole Team Share (FLOOR glossary).
export const PRESET = 3, SLOT_RATE_BPS = 6000;
// FloorAmm trades tokens in math units: a sell is a whole multiple of 10^12 base units (the SDK's sellCall rounds down the same way).
export const TOKEN_SCALE = 10n ** 12n;
export const MAX_LIST = 25, DEADLINE_S = 20 * 60, DEFAULT_SLIPPAGE_BPS = 100, MAX_SLIPPAGE_BPS = 1000;
const TOKEN_SCALE_NOTE = 'Prices are read from FloorAmm (Q64.64, quote base units per token base unit) at the block shown.';

const SIG = {
  createLaunch: 'createLaunch((uint8,address,string,string,uint256,uint256,bool,bytes32,uint256,uint16))',
  buy: 'buy(uint256,uint256,uint256,address,uint256)', sell: 'sell(uint256,uint256,uint256,address,uint256)',
  quoteBuy: 'quoteBuy(uint256,uint256,address)', quoteSell: 'quoteSell(uint256,uint256,address)',
  launchState: 'launchState(uint256)', launchCount: 'launchCount()', launchOf: 'launchOf(address)', createPaused: 'createPaused()',
  quoteEntry: 'quoteEntry(address)', approve: 'approve(address,uint256)',
  name: 'name()', symbol: 'symbol()', decimals: 'decimals()', balanceOf: 'balanceOf(address)', owner: 'owner()',
};
const word = n => BigInt(n).toString(16).padStart(64, '0');
const addrWord = a => String(a).toLowerCase().replace(/^0x/, '').padStart(64, '0');
const isAddr = a => /^0x[0-9a-fA-F]{40}$/.test(String(a || ''));
const low = a => String(a || '').toLowerCase();
const zero = a => /^0x0{40}$/.test(String(a || ''));
const call = (to, data, extra = {}) => ['eth_call', [{to, data: '0x' + data, ...extra.tx}, extra.block ?? 'latest', ...(extra.override ? [extra.override] : [])]];
const words = r => (typeof r === 'string' && /^0x([0-9a-fA-F]{64})+$/.test(r) ? r.slice(2).match(/.{64}/g) : null);
const uintAt = (w, i) => (w && w[i] != null ? BigInt('0x' + w[i]) : null);
const addrAt = (w, i) => (w && w[i] != null ? '0x' + w[i].slice(24).toLowerCase() : null);
const asUint = r => (typeof r === 'string' && /^0x[0-9a-fA-F]+$/.test(r) && r.length <= 66 ? BigInt(r) : uintAt(words(r), 0));
const hexOf = n => '0x' + BigInt(n).toString(16);
function asString(r) {
  const w = words(r); if (!w || w.length < 2) return null;
  const off = Number(uintAt(w, 0)) / 32, len = Number(uintAt(w, off));
  if (!Number.isSafeInteger(len) || len > 256) return null;
  const hex = w.slice(off + 1).join('').slice(0, len * 2);
  try { return new TextDecoder('utf-8', {fatal: true}).decode(Uint8Array.from(hex.match(/.{2}/g) ?? [], h => parseInt(h, 16))); } catch { return null; }
}
/// The last element of an ABI-encoded bytes[] (executeBatch's return), as 0x hex; null if it isn't one.
export function lastOfBytesArray(r) {
  const w = words(r); if (!w) return null;
  const off = Number(uintAt(w, 0)) / 32, n = Number(uintAt(w, off));
  if (!Number.isSafeInteger(off) || !Number.isSafeInteger(n) || n < 1 || n > 16) return null;
  const at = off + 1 + Number(uintAt(w, off + n)) / 32, len = Number(uintAt(w, at));
  if (!Number.isSafeInteger(at) || !Number.isSafeInteger(len) || len < 0 || len > 4096) return null;
  const hex = w.slice(at + 1).join('').slice(0, len * 2);
  return hex.length === len * 2 ? '0x' + hex : null;
}
const refuse = (schema, error, code = 'bad-input') => ({schema, status: 'refused', code, error, execution: false, custody: false});

/// A decimal string of n / 10^d, trimmed, at most `sig` significant digits after the leading zeros.
export function decimal(n, d, sig = 6) {
  const neg = n < 0n, a = neg ? -n : n, s = a.toString().padStart(d + 1, '0');
  let int = s.slice(0, s.length - d), frac = s.slice(s.length - d);
  const lead = frac.match(/^0*/)[0].length;
  frac = int !== '0' ? frac.slice(0, Math.max(0, sig - int.length)) : frac.slice(0, lead + sig);
  frac = frac.replace(/0+$/, '');
  return (neg ? '-' : '') + int + (frac ? '.' + frac : '');
}
/// A Q64.64 price (quote base units per token base unit) as quote per whole token, a decimal string.
export const priceOf = (x64, tokenDecimals, quoteDecimals) => decimal((BigInt(x64) * 10n ** BigInt(tokenDecimals) * 10n ** 18n) >> 64n, quoteDecimals + 18);

// launchState(uint256): a static tuple of 19 words.
const STATE_FIELDS = ['token', 'quote', 'creator', 'presetId', 'presetVersion', 'presetHash', 'graduated', 'createdAt', 'createdBlock', 'creatorUnlockAt',
  'supply', 'sOut', 'creatorLocked', 'floor', 'cushion', 'p0X64', 'priceX64', 'floorX64', 'slotRateBps'];
export function decodeState(r) {
  const w = words(r);
  if (!w || w.length !== STATE_FIELDS.length) return null;
  const v = Object.fromEntries(STATE_FIELDS.map((k, i) => [k, ['token', 'quote', 'creator'].includes(k) ? addrAt(w, i) : k === 'presetHash' ? '0x' + w[i] : uintAt(w, i)]));
  v.graduated = v.graduated === 1n;
  return zero(v.token) ? null : v;
}

/// The pins, checked in one batch with the reads that need them: [proxy code, implementation slot]. Returns null or the reason.
export const pinCalls = () => [['eth_getCode', [FLOOR_AMM, 'latest']], ['eth_getStorageAt', [FLOOR_AMM, IMPL_SLOT, 'latest']]];
export async function pinProblem(rpc, [code, slot], pins = PINS) {   // pins: tests pass their own; the worker never does
  const codeOf = a => rpc([['eth_getCode', [a, 'latest']]]).then(r => r[0]);
  if (typeof code !== 'string' || code.length <= 2) return 'FloorAmm has no code on this chain';
  if (hash(code) !== pins.proxyCodehash) return 'FloorAmm\'s proxy code changed since it was reviewed';
  const impl = addrAt(words(slot), 0);
  if (impl !== pins.implementation) return `FloorAmm now runs a different implementation (${impl}) than the one reviewed`;
  const ic = await codeOf(impl);
  if (typeof ic !== 'string' || hash(ic) !== pins.implementationCodehash) return 'FloorAmm\'s implementation code changed since it was reviewed';
  return null;
}
const hash = hex => '0x' + bytesToHex(keccak_256(Uint8Array.from(String(hex).slice(2).match(/.{2}/g) ?? [], h => parseInt(h, 16))));
const quoteOf = a => Object.values(QUOTES).find(q => q.address === low(a)) ?? null;

// ---- calldata ----
/// createLaunch((presetId, quote, name, symbol, creatorBuy, creatorBuyMinTokens, sameAddressEverywhere, creatorSalt,
/// quoteUsdCentsX64, teamSlotRateBps)) for a listed quote: no creator buy, no declared price, this chain only.
export function createLaunchData({quote, name, symbol, salt, presetId = PRESET, slotRateBps = SLOT_RATE_BPS}) {
  const tuple = {tuple: ['uint', 'address', 'string', 'string', 'uint', 'uint', 'uint', 'bytes32', 'uint', 'uint']};
  return sel(SIG.createLaunch) + word(32) + encode(tuple, [presetId, quote, name, symbol, 0, 0, 0, salt, 0, slotRateBps]);
}
export const buyData = ({launchId, amountIn, minOut, to, deadline}) => sel(SIG.buy) + word(launchId) + word(amountIn) + word(minOut) + addrWord(to) + word(deadline);
export const sellData = ({launchId, tokensIn, minOut, to, deadline}) => sel(SIG.sell) + word(launchId) + word(tokensIn) + word(minOut) + addrWord(to) + word(deadline);
export const approveData = (spender, amount) => sel(SIG.approve) + addrWord(spender) + word(amount);

// ---- one launch, read at one block ----
async function readLaunches(rpc, ids, block) {
  const states = await rpc(ids.map(id => call(FLOOR_AMM, sel(SIG.launchState) + word(id), {block})));
  const live = ids.map((id, i) => [id, decodeState(states[i])]).filter(([, s]) => s);
  const meta = await rpc(live.flatMap(([, s]) => [call(s.token, sel(SIG.name), {block}), call(s.token, sel(SIG.symbol), {block}), call(s.token, sel(SIG.decimals), {block})]));
  return live.map(([id, s], i) => {
    const q = quoteOf(s.quote), dec = Number(asUint(meta[i * 3 + 2]) ?? 18n);
    const qd = q?.decimals ?? null;
    return {launchId: Number(id), token: s.token, name: asString(meta[i * 3]), symbol: asString(meta[i * 3 + 1]), decimals: dec,
      quote: q ? {symbol: q.symbol, address: q.address} : {symbol: null, address: s.quote, note: 'a quote this City reads but does not plan trades in'},
      creator: s.creator, presetId: Number(s.presetId), stage: s.graduated ? 'graduated' : 'bonding',
      price: qd == null ? null : priceOf(s.priceX64, dec, qd), floor: qd == null ? null : s.floorX64 > 0n ? priceOf(s.floorX64, dec, qd) : '0',
      sold: decimal(s.sOut, dec), supply: decimal(s.supply, dec), createdAt: new Date(Number(s.createdAt) * 1000).toISOString(), createdBlock: Number(s.createdBlock),
      raw: {priceX64: s.priceX64.toString(), floorX64: s.floorX64.toString(), sOut: s.sOut.toString()}};
  });
}

/// floor_read: {launch} | {token} | {cat} | {} (the newest launches). deps: rpc(calls), walletOf(cat), fetcher (FLOOR's open feed).
export async function floorRead(args = {}, {rpc, walletOf, fetcher = fetch, pins = PINS} = {}) {
  const S = 'njc-floor-read/v1';
  let head;
  try { head = await rpc([['eth_chainId', []], ['eth_blockNumber', []], call(FLOOR_AMM, sel(SIG.launchCount)), call(FLOOR_AMM, sel(SIG.createPaused)), ...pinCalls()]); }
  catch (e) { return refuse(S, 'Robinhood Chain did not answer: ' + String(e.message).slice(0, 120), 'unavailable'); }
  const [chainR, blockR, countR, pausedR, ...pinR] = head;
  if (typeof chainR !== 'string' || BigInt(chainR) !== 4663n || typeof blockR !== 'string') return refuse(S, 'Robinhood Chain did not answer.', 'unavailable');
  const count = asUint(countR);
  if (count == null) return refuse(S, 'FloorAmm did not answer on Robinhood Chain.', 'unavailable');
  let problem; try { problem = await pinProblem(rpc, pinR, pins); } catch { problem = 'its code could not be checked right now'; }
  let ids, cat = null, catWallet = null;
  if (args.launch != null) {
    const id = Number(args.launch);
    if (!Number.isInteger(id) || id < 1 || BigInt(id) > count) return refuse(S, `launch is a FLOOR launch id on Robinhood Chain (1-${count}).`);
    ids = [BigInt(id)];
  } else if (args.token != null) {
    if (!isAddr(args.token)) return refuse(S, 'token is a full 0x address.');
    let r; try { [r] = await rpc([call(FLOOR_AMM, sel(SIG.launchOf) + addrWord(args.token), {block: blockR})]); } catch { return refuse(S, 'Robinhood Chain did not answer.', 'unavailable'); }
    const id = asUint(r);
    if (!id) return refuse(S, `${args.token} is not a FLOOR launch on Robinhood Chain.`, 'not-found');
    ids = [id];
  } else {
    const n = Number(count), from = args.cat != null ? 1 : Math.max(1, n - MAX_LIST + 1);
    ids = []; for (let i = n; i >= from && ids.length < (args.cat != null ? 200 : MAX_LIST); i--) ids.push(BigInt(i));
    if (args.cat != null) {
      cat = Number(args.cat);
      if (!Number.isInteger(cat) || cat < 1 || cat > 5678) return refuse(S, 'cat is a JazzCat id (1-5678).');
      try { catWallet = low(await walletOf(String(cat))); } catch { catWallet = null; }
      if (!isAddr(catWallet)) return refuse(S, `Could not read JazzCat #${cat}'s wallet right now.`, 'unavailable');
    }
  }
  let launches;
  try { launches = ids.length ? await readLaunches(rpc, ids, blockR) : []; } catch (e) { return refuse(S, 'Robinhood Chain did not answer: ' + String(e.message).slice(0, 120), 'unavailable'); }
  // A Cat's own launches: the ones its wallet created (the creator of record FloorAmm stores).
  if (catWallet) launches = launches.filter(l => low(l.creator) === catWallet);
  // One launch: its holder count from FLOOR's open DEX feed (no key), best effort.
  if (launches.length === 1 && (args.launch != null || args.token != null)) {
    try {
      const r = await fetcher(`https://floor.supply/api/dex/rh/asset/holders?id=${launches[0].token}`, {signal: AbortSignal.timeout(6000)});
      const j = r.ok ? await r.json() : null, n = j?.asset?.totalHoldersCount;
      if (Number.isSafeInteger(n) && n >= 0) launches[0].holders = {count: n, source: 'floor.supply/api/dex (FLOOR\'s open feed)'};
    } catch {}
  }
  return {schema: S, chain: 'Robinhood Chain', chainId: 4663, block: Number(BigInt(blockR)), floorAmm: FLOOR_AMM, launchCount: Number(count),
    createsOpen: asUint(pausedR) === 0n, reviewed: !problem, ...(problem ? {warning: `${problem}: reads are shown, plans are refused until it is reviewed again.`} : {}),
    ...(cat ? {cat, catWallet} : {}), launches, note: TOKEN_SCALE_NOTE, execution: false, custody: false};
}

// ---- the holder of a Cat, and its wallet answering to it ----
async function catSigner(cat, {rpc, walletOf, holderOf}) {
  let wallet, holder;
  try { [wallet, holder] = await Promise.all([walletOf(String(cat)), holderOf(String(cat))]); } catch { return {error: 'Could not read the Cat right now.', code: 'unavailable'}; }
  wallet = low(wallet); holder = holder == null ? null : low(holder);
  let delegated = null;
  if (holder === null) { const d = await delegatedHolder(cat, rpc); if (d.error) return d; ({holder, delegated} = d); }
  if (!isAddr(wallet) || !isAddr(holder) || zero(holder)) return {error: 'Could not read the Cat\'s wallet or holder right now.', code: 'unavailable'};
  { const l = listed(holder); if (l) return {error: `The Cat's holder ${holder} is on New Jazz City's poisoner blocklist (${l.kind}).`, code: 'blocklisted'}; }
  let code, ownerR;
  try { [code, ownerR] = await rpc([['eth_getCode', [wallet, 'latest']], call(wallet, sel(SIG.owner))]); } catch { return {error: 'Robinhood Chain did not answer.', code: 'unavailable'}; }
  if (typeof code !== 'string' || code.length <= 2) return {error: `JazzCat #${cat}'s wallet ${wallet} isn't deployed yet: turn the Cat on first.`, code: 'no-wallet'};
  if (addrAt(words(ownerR), 0) !== holder) return {error: `JazzCat #${cat}'s wallet doesn't answer to its holder right now.`, code: 'unavailable'};
  return {wallet, holder, delegated};
}

/// floor_launch: {cat, name, symbol, quote: 'ETH' | 'USDG' (default ETH)}. deps: rpc, walletOf, holderOf.
export async function floorLaunch(args = {}, deps = {}) {
  const S = 'njc-floor-launch/v1', {rpc} = deps;
  const cat = Number(args.cat);
  if (!Number.isInteger(cat) || cat < 1 || cat > 5678) return refuse(S, 'cat is a JazzCat id (1-5678).');
  const name = String(args.name ?? '').trim(), symbol = String(args.symbol ?? '').trim().toUpperCase().replace(/^\$/, '');
  const nameBytes = utf8ToBytes(name).length;
  if (!nameBytes || nameBytes > 32 || /[\u0000-\u001f\u007f]/.test(name)) return refuse(S, 'name is 1 to 32 bytes, no control characters (FLOOR\'s limit).');
  if (!/^[A-Z0-9]{1,10}$/.test(symbol)) return refuse(S, 'symbol is 1 to 10 letters or digits (FLOOR\'s limit).');
  { const c = copycatRefusal({symbol, name, description: ''}); if (c) return refuse(S, c, 'copycat'); }
  const qName = String(args.quote ?? 'ETH').toUpperCase();
  const Q = QUOTES[qName];
  if (!Q) return refuse(S, 'quote is ETH or USDG.');
  const who = await catSigner(cat, deps);
  if (who.error) return refuse(S, who.error, who.code);
  const {wallet, holder, delegated} = who;

  let r;
  try { r = await rpc([['eth_blockNumber', []], call(FLOOR_AMM, sel(SIG.createPaused)), call(FLOOR_AMM, sel(SIG.quoteEntry) + addrWord(Q.address)), call(FLOOR_AMM, sel(SIG.launchCount)),
    ...(Q.address === QUOTES.ETH.address ? [] : [call(Q.address, sel(SIG.balanceOf) + addrWord(wallet))]), ...pinCalls()]); }
  catch (e) { return refuse(S, 'Robinhood Chain did not answer: ' + String(e.message).slice(0, 120), 'unavailable'); }
  const eth = Q.address === QUOTES.ETH.address;
  const [blockR, pausedR, entryR, countR, ...rest] = r, balR = eth ? null : rest.shift();
  let problem; try { problem = await pinProblem(rpc, rest, deps.pins); } catch { problem = 'its code could not be checked right now'; }
  if (problem) return refuse(S, `${problem}. Nothing to sign until it is reviewed again.`, 'unpinned');
  if (asUint(pausedR) !== 0n) return refuse(S, 'FLOOR has paused new launches on Robinhood Chain right now.', 'paused');
  const e = words(entryR);   // quoteEntry: listed, enabled, decimals, createFee, usdCentsX64, launches, updatedAt
  if (!e || uintAt(e, 0) !== 1n || uintAt(e, 1) !== 1n || Number(uintAt(e, 2)) !== Q.decimals) return refuse(S, `FLOOR doesn't list ${Q.symbol} as a quote on Robinhood Chain right now.`, 'quote-not-listed');
  const fee = uintAt(e, 3), count = asUint(countR);
  if (fee == null || fee <= 0n || count == null) return refuse(S, 'FloorAmm did not answer.', 'unavailable');
  if (!eth) { const bal = asUint(balR); if (bal == null || bal < fee) return refuse(S, `JazzCat #${cat}'s wallet needs ${decimal(fee, Q.decimals)} USDG for FLOOR's launch fee and holds ${bal == null ? 'an unknown amount' : decimal(bal, Q.decimals)}. Send it the USDG first, or launch with quote ETH (the fee then comes with your transaction).`, 'fee-short'); }

  // a stable salt per (Cat, symbol, launch count): asked twice in a row, the same plan and the same coin address
  const salt = bytesToHex(keccak_256(utf8ToBytes(`newjazzcity:floor:${cat}:${symbol}:${count}`)));
  const createData = createLaunchData({quote: Q.address, name, symbol, salt});
  const ops = eth ? [{to: FLOOR_AMM, value: fee, data: createData, operation: 0}]
    : [{to: Q.address, value: 0n, data: approveData(FLOOR_AMM, fee), operation: 0}, {to: FLOOR_AMM, value: 0n, data: createData, operation: 0}];
  const data = executeBatchData(ops), value = eth ? fee : 0n;
  const tx = {chainId: 4663, from: holder, to: wallet, value: hexOf(value), data};
  // The whole transaction simulated from the holder: createLaunch's own return (launchId, token, creatorTokens) names the coin
  // (FloorAmm's predictToken() is not the address a launch gets: fork proof 12-09).
  let sim;
  try { [sim] = await rpc([['eth_call', [{from: holder, to: wallet, data, value: tx.value}, blockR, {[holder]: {balance: hexOf(value + 10n ** 16n)}}]]]); }
  catch { return refuse(S, 'Could not simulate the launch right now: nothing to sign. Try again in a minute.', 'unavailable'); }
  if (typeof sim !== 'string' || sim.length <= 2) return refuse(S, 'The launch does not simulate from the Cat\'s wallet right now (FloorAmm refused it): nothing to sign.', 'simulation-failed');
  const created = words(lastOfBytesArray(sim)), coin = addrAt(created, 1), launchId = uintAt(created, 0);
  if (!isAddr(coin) || zero(coin) || !launchId) return refuse(S, 'The simulation did not name the new coin: nothing to sign.', 'simulation-failed');

  const feeShown = `${decimal(fee, Q.decimals)} ${Q.symbol}`;
  return {schema: S, status: 'ready', chain: 'Robinhood Chain', chainId: 4663, block: Number(BigInt(blockR)), cat, catWallet: wallet, holder,
    coin: {name, symbol, quote: Q.symbol, expected: {token: coin, launchId: Number(launchId), note: 'as simulated at the block shown; a launch by anyone else first moves both'}, presetId: PRESET}, floorAmm: FLOOR_AMM, createFee: {raw: fee.toString(), shown: feeShown},
    transaction: tx, simulation: {ok: true, how: 'eth_call of the whole transaction from the holder at the block shown'},
    steps: [...(eth ? [] : [`approve exactly ${feeShown} from the Cat's wallet to FloorAmm (the launch fee)`]),
      `create ${symbol} on FLOOR from the Cat's wallet (the creator of record), ${feeShown} launch fee, no opening buy`],
    checks: ['FloorAmm\'s proxy and implementation match the reviewed code', 'creates are open', `${Q.symbol} is a listed quote`, 'the Cat\'s wallet answers to its holder',
      'the ticker is not an official or partner coin\'s', 'the whole transaction simulates from the holder'],
    ...(delegated ? {holderDelegation: {standard: 'EIP-7702', delegate: delegated.delegate, contract: delegated.name}} : {}),
    notes: [`Send it from the Cat's holder wallet ${holder}${eth ? `, with ${feeShown} (FLOOR's launch fee)` : ''}. One transaction; if a step fails, nothing happens.`,
      'The Cat\'s wallet is the creator of record. While the coin\'s team slot has no members, the creator receives the launch\'s whole team share once it graduates (FLOOR\'s rules for this launch type).',
      'Name and symbol are on chain and cannot be changed. The picture and links are set on floor.supply.', 'New Jazz City never signs or holds funds.'],
    execution: false, custody: false};
}

/// floor_quote: {launch | token, side: buy|sell, amountIn (raw base units), trader | cat, slippageBps}. deps: rpc, walletOf, holderOf.
export async function floorQuote(args = {}, deps = {}) {
  const S = 'njc-floor-quote/v1', {rpc} = deps, now = deps.now ?? Date.now;
  const side = String(args.side ?? '').toLowerCase();
  if (side !== 'buy' && side !== 'sell') return refuse(S, 'side is buy or sell.');
  let amount = /^[1-9][0-9]{0,40}$/.test(String(args.amountIn ?? '')) ? BigInt(args.amountIn) : null;
  if (amount == null) return refuse(S, 'amountIn is a positive whole number of base units (a buy: of the quote; a sell: of the token).');
  if (side === 'sell') { amount -= amount % TOKEN_SCALE; if (amount <= 0n) return refuse(S, 'A sell is at least 10^12 base units of the token (FLOOR trades whole math units).'); }
  const slip = args.slippageBps == null ? DEFAULT_SLIPPAGE_BPS : Number(args.slippageBps);
  if (!Number.isInteger(slip) || slip < 0 || slip > MAX_SLIPPAGE_BPS) return refuse(S, `slippageBps is 0 to ${MAX_SLIPPAGE_BPS}.`);
  let who = null, trader;
  if (args.cat != null) {
    const cat = Number(args.cat);
    if (!Number.isInteger(cat) || cat < 1 || cat > 5678) return refuse(S, 'cat is a JazzCat id (1-5678).');
    who = await catSigner(cat, deps); if (who.error) return refuse(S, who.error, who.code);
    who.cat = cat; trader = who.wallet;
  } else {
    if (!isAddr(args.trader)) return refuse(S, 'trader is the full 0x address that signs, or pass cat to trade from a JazzCat\'s wallet.');
    trader = low(args.trader);
    { const l = listed(trader); if (l) return refuse(S, `${trader} is on New Jazz City's poisoner blocklist (${l.kind}).`, 'blocklisted'); }
  }
  let id;
  if (args.launch != null) { id = Number(args.launch); if (!Number.isInteger(id) || id < 1) return refuse(S, 'launch is a FLOOR launch id.'); id = BigInt(id); }
  else if (isAddr(args.token)) {
    try { const [r] = await rpc([call(FLOOR_AMM, sel(SIG.launchOf) + addrWord(args.token))]); id = asUint(r); } catch { return refuse(S, 'Robinhood Chain did not answer.', 'unavailable'); }
    if (!id) return refuse(S, `${args.token} is not a FLOOR launch on Robinhood Chain.`, 'not-found');
  } else return refuse(S, 'Name the launch (its id) or its token (a full 0x address).');

  let r;
  try { r = await rpc([['eth_blockNumber', []], call(FLOOR_AMM, sel(SIG.launchState) + word(id)), ...pinCalls()]); } catch (e) { return refuse(S, 'Robinhood Chain did not answer: ' + String(e.message).slice(0, 120), 'unavailable'); }
  const [blockR, stateR, ...pinR] = r, st = decodeState(stateR);
  let problem; try { problem = await pinProblem(rpc, pinR, deps.pins); } catch { problem = 'its code could not be checked right now'; }
  if (problem) return refuse(S, `${problem}. Nothing to sign until it is reviewed again.`, 'unpinned');
  if (!st) return refuse(S, `Launch ${id} doesn't exist on FLOOR on Robinhood Chain.`, 'not-found');
  const Q = quoteOf(st.quote);
  if (!Q) return refuse(S, 'This launch trades against a quote New Jazz City doesn\'t plan trades in (only ETH and USDG).', 'quote-not-supported');
  let qr, tdec;
  try { [qr, tdec] = await rpc([call(FLOOR_AMM, sel(side === 'buy' ? SIG.quoteBuy : SIG.quoteSell) + word(id) + word(amount) + addrWord(trader), {block: blockR}), call(st.token, sel(SIG.decimals), {block: blockR})]); }
  catch { return refuse(S, 'FloorAmm did not quote it right now.', 'unavailable'); }
  const q = words(qr), dec = Number(asUint(tdec) ?? 18n);
  if (!q) return refuse(S, side === 'sell' ? 'FloorAmm would not quote this sell (the bid may not take it, or nothing has been bought yet).' : 'FloorAmm would not quote this buy.', 'no-quote');
  const deadline = BigInt(Math.floor(now() / 1000) + DEADLINE_S), eth = Q.address === QUOTES.ETH.address;
  let ops, out, quote;
  if (side === 'buy') {
    const tokensOut = uintAt(q, 0), spent = uintAt(q, 1), refund = uintAt(q, 2);
    if (!tokensOut) return refuse(S, 'This buy would take no tokens (the launch may be sold out).', 'no-quote');
    const minOut = tokensOut * BigInt(10_000 - slip) / 10_000n;
    if (minOut <= 0n) return refuse(S, 'This buy is too small to set a minimum out.', 'too-small');
    ops = [...(eth ? [] : [{to: Q.address, value: 0n, data: approveData(FLOOR_AMM, amount), operation: 0}]),
      {to: FLOOR_AMM, value: eth ? amount : 0n, data: buyData({launchId: id, amountIn: amount, minOut, to: trader, deadline}), operation: 0}];
    out = {tokensOut: decimal(tokensOut, dec), minTokensOut: decimal(minOut, dec), spent: decimal(spent, Q.decimals), refund: decimal(refund, Q.decimals), graduatesNow: uintAt(q, 4) === 1n};
    quote = {pay: `${decimal(amount, Q.decimals)} ${Q.symbol}`, get: `${out.tokensOut} tokens`};
  } else {
    const quoteOut = uintAt(q, 0);
    if (!quoteOut) return refuse(S, 'This sell would return nothing.', 'no-quote');
    const minOut = quoteOut * BigInt(10_000 - slip) / 10_000n;
    if (minOut <= 0n) return refuse(S, 'This sell is too small to set a minimum out.', 'too-small');
    ops = [{to: st.token, value: 0n, data: approveData(FLOOR_AMM, amount), operation: 0},
      {to: FLOOR_AMM, value: 0n, data: sellData({launchId: id, tokensIn: amount, minOut, to: trader, deadline}), operation: 0}];
    out = {quoteOut: decimal(quoteOut, Q.decimals), minQuoteOut: decimal(minOut, Q.decimals)};
    quote = {pay: `${decimal(amount, dec)} tokens`, get: `${out.quoteOut} ${Q.symbol}`};
  }
  const value = ops.reduce((a, o) => a + o.value, 0n);
  const transactions = who
    ? [{chainId: 4663, from: who.holder, to: who.wallet, value: hexOf(value), data: executeBatchData(ops)}]
    : ops.map(o => ({chainId: 4663, from: trader, to: o.to, value: hexOf(o.value), data: '0x' + o.data}));
  return {schema: S, status: 'ready', chain: 'Robinhood Chain', chainId: 4663, block: Number(BigInt(blockR)), launchId: Number(id), token: st.token,
    quoteToken: {symbol: Q.symbol, address: Q.address}, side, trader, ...(who ? {cat: who.cat, catWallet: who.wallet, holder: who.holder} : {}),
    quote, ...out, slippageBps: slip, deadline: Number(deadline), transactions,
    steps: who ? [`one transaction from the holder: the Cat's wallet ${side === 'buy' ? (eth ? 'buys with the ETH you send' : 'approves exactly the USDG and buys') : 'approves exactly the tokens and sells'}`]
      : transactions.map(t => t.to === FLOOR_AMM ? `${side} on FloorAmm, with the minimum out` : 'approve exactly this amount to FloorAmm'),
    notes: ['Quoted by FloorAmm itself (quoteBuy/quoteSell) at the block shown; the trade reverts if it would get less than the minimum out.',
      'A buy that the launch can\'t fill in full fills what it can and refunds the rest.', 'New Jazz City never signs or holds funds.'],
    execution: false, custody: false};
}

const CAT = {type: 'integer', minimum: 1, maximum: 5678};
export const FLOOR_READ_TOOL = {name: 'floor_read', title: 'Read a FLOOR launch on Robinhood Chain',
  description: 'Free, read-only. FLOOR (floor.supply) launches on Robinhood Chain, read from FloorAmm at one block: price, floor (0 until graduation), stage, tokens sold, creator. Pass launch (id) or token for one launch (with its holder count), cat for a JazzCat\'s own launches, or nothing for the newest.',
  inputSchema: {type: 'object', properties: {launch: {type: 'integer', minimum: 1}, token: {type: 'string'}, cat: CAT}, additionalProperties: false}};
export const FLOOR_QUOTE_TOOL = {name: 'floor_quote', title: 'Quote a FLOOR buy or sell (unsigned plan)',
  description: 'Free, plans only. A buy or sell on a FLOOR launch on Robinhood Chain, quoted by FloorAmm itself, with the unsigned transactions: from trader\'s own wallet, or from a JazzCat\'s wallet as one transaction its holder signs (pass cat). Exact approvals, a minimum out and a 20-minute deadline. ETH and USDG launches only.',
  inputSchema: {type: 'object', properties: {launch: {type: 'integer', minimum: 1}, token: {type: 'string'}, side: {type: 'string', enum: ['buy', 'sell']},
    amountIn: {type: 'string', description: 'base units: of the quote for a buy, of the token for a sell'}, trader: {type: 'string'}, cat: CAT,
    slippageBps: {type: 'integer', minimum: 0, maximum: MAX_SLIPPAGE_BPS}}, required: ['side', 'amountIn'], additionalProperties: false}};
export const FLOOR_LAUNCH_TOOL = {name: 'floor_launch', title: 'Launch a JazzCat\'s coin on FLOOR (unsigned plan)',
  description: 'Free, plans only. A JazzCat\'s own coin on FLOOR (floor.supply) on Robinhood Chain as ONE unsigned transaction for the Cat\'s holder: the Cat\'s wallet creates the launch, so it is the creator of record. FLOOR\'s launch fee in ETH (sent with the transaction) or USDG (from the Cat\'s wallet); no opening buy. Simulated before it is returned. New Jazz City never signs or holds funds.',
  inputSchema: {type: 'object', properties: {cat: CAT, name: {type: 'string', description: '1-32 bytes'}, symbol: {type: 'string', description: '1-10 letters or digits'},
    quote: {type: 'string', enum: ['ETH', 'USDG'], description: 'default ETH'}}, required: ['cat', 'name', 'symbol'], additionalProperties: false}};
export const FLOOR_TOOLS = [FLOOR_READ_TOOL, FLOOR_QUOTE_TOOL, FLOOR_LAUNCH_TOOL];
