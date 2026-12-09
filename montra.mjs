import {gated, withKeyed, keyed, keyedFailed, keyedOk, KEYED_LIMITS} from './read-proxy.mjs';
// montra_launch: an unsigned plan to launch a coin on Montra, the launchpad on Elysium (chain 99901), for the caller's own
// wallet to sign. New Jazz City never signs, never holds funds and never sends the transaction. Everything that matters is
// read live from Montra's registry on chain (factory, menu rows, launch fee), because Montra switches rows on and off.
// Sends go through Montra's RPC, which forwards Montra's own transactions into Elysium's inbox (direct sequencer access
// is limited to a few parties). Docs: https://montramarkets.xyz/llms-full.txt
import {keccak_256} from '@noble/hashes/sha3';
import {listed} from './blocklist.mjs';
import {copycatRefusal} from './ticker-guard.mjs';
import {utf8ToBytes, bytesToHex} from '@noble/hashes/utils';

export const MONTRA_RPC = 'https://rpc.montramarkets.xyz';
export const MONTRA_API = 'https://api.montramarkets.xyz';
export const MONTRA_REGISTRY = '0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7';
export const ELYSIUM_CHAIN_ID = 99901;
export const LAUNCH_SIG = 'launch((string,string,string,(string,string,(string,string,string,string,string)),uint256,uint256,bytes32,address[],uint16[],uint256,uint256,(uint256,uint8,bytes32,bytes32)))';
const TIERS = [1, 2, 3, 5, 10];                    // percent of every trade
const WINDOWS = [0, 5, 10, 30, 60, 300, 900, 1800]; // anti-snipe seconds Montra's form offers today
const MENU_SCAN = 48;                              // HYPE rows sit at the front of the menu; one batch (Montra's cap is 50)
const MENU_KEY = 'montra:menu:v2', MENU_TTL = 10 * 60 * 1000, CHUNK = 16;
const ERC8021_MARKER = '80218021802180218021802180218021';

export const sel = s => bytesToHex(keccak_256(utf8ToBytes(s))).slice(0, 8);
const hex = b => bytesToHex(b);
const word = n => BigInt(n).toString(16).padStart(64, '0');
const addrWord = a => a.toLowerCase().replace(/^0x/, '').padStart(64, '0');

// A small ABI encoder for exactly the shapes LaunchParams uses: uint, address, bytes32, string, static-element arrays,
// and nested tuples. Specs: 'uint' | 'address' | 'bytes32' | 'string' | {array: spec} | {tuple: [spec, ...]}.
const dynamic = s => s === 'string' || !!s.array || (!!s.tuple && s.tuple.some(dynamic));
export function encode(spec, v) {
  if (spec === 'uint') return word(v);
  if (spec === 'address') return addrWord(v);
  if (spec === 'bytes32') { const h = String(v).replace(/^0x/, ''); if (!/^[0-9a-fA-F]{64}$/.test(h)) throw Error('bytes32 needs 64 hex characters'); return h.toLowerCase(); }
  if (spec === 'string') { const b = hex(utf8ToBytes(String(v))); return word(b.length / 2) + b.padEnd(Math.ceil(b.length / 64) * 64, '0'); }
  if (spec.array) return word(v.length) + encodeTuple(v.map(() => spec.array), v);
  if (spec.tuple) return encodeTuple(spec.tuple, v);
  throw Error('unknown ABI spec');
}
function encodeTuple(specs, vals) {
  const heads = [], tails = []; let headLen = specs.reduce((n, s) => n + (dynamic(s) ? 32 : encode(s, zeroOf(s)).length / 2), 0);
  specs.forEach((s, i) => {
    if (dynamic(s)) { heads.push(word(headLen + tails.join('').length / 2)); tails.push(encode(s, vals[i])); }
    else heads.push(encode(s, vals[i]));
  });
  return heads.join('') + tails.join('');
}
function zeroOf(s) { return s === 'bytes32' ? '0'.repeat(64) : s === 'address' ? '0x' + '0'.repeat(40) : s === 'string' ? '' : s.array ? [] : s.tuple ? s.tuple.map(zeroOf) : 0; }

const SOCIALS = {tuple: ['string', 'string', 'string', 'string', 'string']};
const PROFILE = {tuple: ['string', 'string', SOCIALS]};
const PERMIT = {tuple: ['uint', 'uint', 'bytes32', 'bytes32']};
const PARAMS = {tuple: ['string', 'string', 'string', PROFILE, 'uint', 'uint', 'bytes32', {array: 'address'}, {array: 'uint'}, 'uint', 'uint', PERMIT]};

// LaunchFactory.launch calldata. A single dynamic tuple argument: its offset, then the tuple.
export function launchCalldata(p) {
  const v = [p.name, p.symbol, p.metadataURI, [p.logo, p.description, [p.telegram, p.twitter, p.discord, p.website, p.extra]],
    p.configId, p.supply, p.salt, p.feeRecipients || [], p.feeShares || [], p.firstBuyAmount, p.firstBuyMinOut, [0, 0, '0'.repeat(64), '0'.repeat(64)]];
  return '0x' + sel(LAUNCH_SIG) + word(32) + encode(PARAMS, v);
}

// An ERC-8021 attribution suffix for one builder code: the code's ASCII, its length in a byte, schema 0, the marker.
export function attributionSuffix(code) {
  if (!/^[a-z0-9][a-z0-9-]{2,31}$/.test(code)) throw Error('a builder code is 3-32 of a-z, 0-9 and dashes');
  const ascii = hex(utf8ToBytes(code));
  return ascii + (ascii.length / 2).toString(16).padStart(2, '0') + '00' + ERC8021_MARKER;
}

// Reads: Montra's RPC first, then Kinetiq's; an answer one RPC failed to give is asked of the next. Only sends need
// Montra's RPC (it forwards Montra transactions into Elysium's inbox); any Elysium node answers a read. 11-26: Montra's
// RPC answered the Worker "busy" (a shared egress address), so a read never depends on it alone.
export const READ_RPCS = [MONTRA_RPC, 'https://rpc.elysium.kinetiq.xyz'];
async function rpcOnce(fetcher, u, calls) {
  const r = await fetcher(u, {method: 'POST', signal: AbortSignal.timeout(12000), headers: {'content-type': 'application/json'},
    body: JSON.stringify(calls.map(([method, params], id) => ({jsonrpc: '2.0', id, method, params})))});
  if (!r.ok) throw Object.assign(Error(`${new URL(u).host} answered HTTP ${r.status}`), {code: r.status === 429 ? 'busy' : 'http'});
  const j = await r.json(); if (!Array.isArray(j)) throw Error(`${new URL(u).host} did not answer the batch`);
  const out = calls.map(() => ({error: 'no answer'}));
  for (const x of j) if (Number.isSafeInteger(x?.id) && x.id < out.length) out[x.id] = x.error ? {error: x.error} : {result: x.result};
  return out;
}
async function rpc(fetcher, calls) {
  let out = calls.map(() => ({error: 'no answer'})), last = null;
  for (const u of READ_RPCS) {
    const need = out.map((o, i) => o.result === undefined ? i : -1).filter(i => i >= 0); if (!need.length) break;
    try { const got = await rpcOnce(fetcher, u, need.map(i => calls[i])); need.forEach((i, k) => { if (got[k].result !== undefined || out[i].error === 'no answer') out[i] = got[k]; }); }
    catch (e) { last = e; }
  }
  if (out.every(o => o.result === undefined) && last) throw Object.assign(Error('Elysium\'s RPCs are busy: try again in a minute.'), {code: 'busy'});
  return out;
}
const ethCall = (to, data) => ['eth_call', [{to, data: '0x' + data}, 'latest']];

// The factory's address and its HYPE-quoted menu rows, cached ten minutes.
export async function montraMenu({fetcher = fetch, kv = null, now = Date.now()} = {}) {
  if (kv) { try { const c = await kv.get(MENU_KEY, 'json'); if (c && now - c.at < MENU_TTL) return c; } catch {} }
  const [key] = await rpc(fetcher, [ethCall(MONTRA_REGISTRY, sel('FACTORY()'))]);
  if (!key.result) throw Error('Montra\'s registry did not answer');
  const [fac] = await rpc(fetcher, [ethCall(MONTRA_REGISTRY, sel('get(bytes32)') + key.result.slice(2))]);
  const factory = '0x' + String(fac.result || '').slice(26);
  if (!/^0x[0-9a-f]{40}$/.test(factory) || /^0x0+$/.test(factory)) throw Error('Montra\'s registry names no factory');
  const head = await rpc(fetcher, [ethCall(factory, sel('launchEnabled()')), ethCall(factory, sel('launchFee()')), ethCall(factory, sel('configCount()'))]);
  const count = Number(BigInt(head[2].result || '0x0')), n = Math.min(count, MENU_SCAN);
  // Batches of 16, and a row a busy node failed is asked once more on its own (11-26: the Worker got part of a 48-row
  // batch and cached a menu missing the row it needed). A menu with any row unread is never cached.
  const rowCall = i => ethCall(factory, sel('getConfig(uint256)') + word(i));
  let rows = [];
  for (let i = 0; i < n; i += CHUNK) rows = rows.concat(await rpc(fetcher, Array.from({length: Math.min(CHUNK, n - i)}, (_, k) => rowCall(i + k))));
  for (let i = 0; i < rows.length; i++) if (!rows[i].result) { try { [rows[i]] = await rpc(fetcher, [rowCall(i)]); } catch {} }
  const unread = rows.filter(r => !r.result).length;
  const menu = [];
  rows.forEach((r, id) => {
    const d = String(r.result || '').slice(2); if (d.length < 64 * 20) return;
    const w = k => BigInt('0x' + d.slice(64 * k, 64 * k + 64));
    const quote = '0x' + d.slice(64 + 24, 128);
    if (!/^0x0{40}$/.test(quote) || w(18) !== 1n || w(19) !== 1n) return; // HYPE-quoted, enabled, exists
    menu.push({configId: id, feePips: Number(w(7)), antiSnipeSeconds: w(11) > 0n ? Number(w(12)) : 0, baseSupply: String(w(2))});
  });
  if (head.some(h => !h.result)) throw Object.assign(Error('Montra\'s RPC is busy: try again in a minute.'), {code: 'busy'});
  const out = {at: now, factory, launchEnabled: BigInt(head[0].result) === 1n, launchFee: String(BigInt(head[1].result)), menu, unread};
  if (kv && !unread) { try { await kv.put(MENU_KEY, JSON.stringify(out), {expirationTtl: 900}); } catch {} }
  return out;
}

// Fee recipients (11-27): a Montra pool pays its fee stream on Elysium, and only the recipient can claim it there. A contract
// that exists on Robinhood Chain but has no code on Elysium (every JazzCat's own ERC-6551 wallet today) could never claim, so
// it is refused; so is an address on the City's poisoner blocklist. A contract on Elysium is allowed with a warning: it must
// make the claim call itself. Delegated EOAs (EIP-7702 code 0xef0100…) count as wallets. Unanswered reads only warn.
const RH_READS = ['https://rpc.mainnet.chain.robinhood.com', 'https://robinhood-rpc.publicnode.com', 'https://4663.rpc.thirdweb.com'];
const isContract = c => typeof c === 'string' && c.length > 2 && !c.toLowerCase().startsWith('0xef0100');
// The City's keyed relay first, as pons.mjs (12-09: the public nodes refuse Cloudflare's egress, so the JazzCat holder check never
// answered and every launch was refused as busy). A relay that fails rests, and the public nodes are still asked.
async function rhBatch(fetcher, calls) {
  const got = calls.map(() => null);
  for (const u of withKeyed(RH_READS)) {
    const want = calls.map((c, i) => i).filter(i => got[i] === null); if (!want.length) break;
    const isKeyed = keyed().includes(u), before = want.length;
    try {
      const r = await gated(fetcher)(u, {method: 'POST', signal: AbortSignal.timeout(isKeyed ? KEYED_LIMITS.attemptMs : 8000), headers: {'content-type': 'application/json', 'user-agent': 'newjazzcity-mcp/1.0'},
        body: JSON.stringify(want.map(i => ({jsonrpc: '2.0', id: i, method: calls[i][0], params: calls[i][1]})))});
      if (isKeyed && (r.status === 429 || r.status >= 500)) throw Error('busy');
      const j = await r.json(); if (!Array.isArray(j)) { if (isKeyed) throw Error('refused'); continue; }
      for (const x of j) if (Number.isSafeInteger(x?.id) && typeof x.result === 'string' && got[x.id] === null) got[x.id] = x.result;
      if (isKeyed) { if (calls.filter((c, i) => got[i] === null).length === before) throw Error('answered nothing'); keyedOk(u); }
    } catch { if (isKeyed) keyedFailed(u); }
  }
  return got;
}
const rhCodes = (fetcher, addrs) => rhBatch(fetcher, addrs.map(a => ['eth_getCode', [a, 'latest']]));

// The City's terms (KB 11-26/27): a coin launched through New Jazz City sends part of its creator fee stream to the City's
// Elysium wallet (box-held; its fees are claimed, bridged to Robinhood Chain and split into the City's jobs, burn and ops):
// 20% when the creator or the fee recipient holds a JazzCat on Robinhood Chain, 50% otherwise. The City's own wallets launch
// on their own terms. A Montra split is fixed for good, so a holder read that can't be made refuses rather than guesses.
export const CITY_ELYSIUM = '0x8761224f8Da75728810aE0BB386A9aA59A5D27bB';
const CITY_WALLETS = new Set([CITY_ELYSIUM, '0xFf122DFEC6029510aA36996ec6f5A67c84d75bDB', '0x0C0B48Beba6c89CE591b0092B1F5EA83481D2906'].map(a => a.toLowerCase()));
const JAZZCATS = '0xB3D33Af2cE8cE0792942B487E2213ac665DD83E2';
export const CITY_BPS = {holder: 2000, other: 5000};
async function holdsJazzCat(fetcher, addrs) {
  const r = await rhBatch(fetcher, addrs.map(a => ['eth_call', [{to: JAZZCATS, data: '0x' + sel('balanceOf(address)') + addrWord(a)}, 'latest']]));
  if (r.some(x => x === null || x.length < 66)) return null;
  return r.some(x => BigInt(x.slice(0, 66)) > 0n);
}
export async function cityTermsFor(fetcher, {creator, recipients, shares}) {
  const all = [creator, ...recipients].map(a => a.toLowerCase());
  // the City's own launch: a City wallet signs, or every fee recipient is a City wallet (a 1% slot to the City exempts nothing)
  if (CITY_WALLETS.has(creator.toLowerCase()) || (recipients.length && recipients.every(a => CITY_WALLETS.has(a.toLowerCase())))) return {own: true};
  const holder = await holdsJazzCat(fetcher, [...new Set(all)]);
  if (holder === null) return {refusal: refuse('Robinhood Chain did not answer the JazzCat holder check, and the City\'s share is fixed for good at launch: try again in a minute.', 'busy')};
  const cityBps = holder ? CITY_BPS.holder : CITY_BPS.other;
  let to = recipients.length ? recipients : [creator], bps = recipients.length ? shares : [10000];
  const cityAt = to.findIndex(a => a.toLowerCase() === CITY_ELYSIUM.toLowerCase());
  if (cityAt >= 0 && bps[cityAt] >= cityBps) return {holder, cityBps: bps[cityAt], to, bps};
  if (cityAt >= 0) { to = to.filter((_, i) => i !== cityAt); bps = bps.filter((_, i) => i !== cityAt); }
  if (to.length > 3) return {refusal: refuse('Leave one of the 4 split slots for the City\'s share: give at most 3 recipients.', 'bad-input')};
  const rest = 10000 - cityBps, sum = bps.reduce((n, x) => n + x, 0);
  const scaled = bps.map(x => Math.floor(x * rest / sum)); scaled[0] += rest - scaled.reduce((n, x) => n + x, 0);
  return {holder, cityBps, to: [...to, CITY_ELYSIUM], bps: [...scaled, cityBps]};
}

export async function checkFeeRecipients(fetcher, addrs) {
  const warnings = [];
  for (const a of addrs) { const l = listed(a); if (l) return {refusal: refuse(`${a} is on New Jazz City's poisoner blocklist (${l.kind}). Pick another fee recipient.`, 'blocklisted')}; }
  let ely = null; try { ely = (await rpc(fetcher, addrs.map(a => ['eth_getCode', [a, 'latest']]))).map(x => typeof x.result === 'string' ? x.result : null); } catch {}
  const rh = await rhCodes(fetcher, addrs);
  for (const [i, a] of addrs.entries()) {
    const e = ely?.[i] ?? null, r = rh[i];
    if (e !== null && !isContract(e) && isContract(r))
      return {refusal: refuse(`${a} is a contract on Robinhood Chain with no code on Elysium (a JazzCat's own wallet is one today), so nobody could ever claim the fees sent there. Use the holder's own wallet address.`, 'recipient-not-on-elysium')};
    if (isContract(e)) warnings.push(`${a} is a contract on Elysium: it must call the Montra hook's claim itself, or its fees stay in the pool.`);
    if (e === null || r === null) warnings.push(`${a} could not be checked on ${e === null ? 'Elysium' : 'Robinhood Chain'} just now. Use a wallet you control, never a contract from another chain.`);
  }
  return {warnings};
}

const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/g, '').trim().slice(0, max);
const url = (s, max = 300) => { const v = clean(s, max); return !v || /^(https:\/\/|ipfs:\/\/)[^\s]+$/.test(v) ? v : null; };

export async function montraLaunch(args = {}, {fetcher = fetch, kv = null, builderCode = '', now = Date.now(), cityTerms = false} = {}) {
  const creator = String(args.creator || '').trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(creator)) return refuse('creator is the 0x wallet that will sign and send the launch.');
  const name = clean(args.name, 40), symbol = clean(args.symbol, 12).toUpperCase().replace(/^\$/, '');
  if (!name) return refuse('name is the coin\'s name (1-40 characters).');
  if (!/^[A-Z0-9]{1,12}$/.test(symbol)) return refuse('symbol is 1-12 letters or digits.');
  { const c = copycatRefusal({symbol, name: args.name, description: args.description}); if (c) return refuse(c, 'copycat'); }   // as pons_launch: never a copycat ticker, on any chain (12-09)
  const tier = Number(args.feeTierPct ?? 3); // 3%: the highest tier Montra's top fee pools trade at (11-26 measure)
  if (!TIERS.includes(tier)) return refuse(`feeTierPct is one of ${TIERS.join(', ')} (percent of every trade).`);
  const window = Number(args.antiSnipeSeconds ?? 30);
  if (!WINDOWS.includes(window)) return refuse(`antiSnipeSeconds is one of ${WINDOWS.join(', ')}.`);
  const metadataURI = url(args.metadataURI), logo = url(args.logo);
  if (metadataURI === null || logo === null) return refuse('metadataURI and logo are https:// or ipfs:// links.');
  const socials = {telegram: clean(args.telegram, 100), twitter: clean(args.twitter, 100), discord: clean(args.discord, 100), website: url(args.website, 200) ?? '', extra: ''};
  const description = clean(args.description, 500);
  // Who the pool's fee stream pays (fork-tested 11-27 on Elysium): nobody named = the creator; one address = feeShares [10000]
  // (it keeps the right to lower the fee); 2-4 addresses on fixed basis-point shares summing to 10000 = a Montra splitter (fee fixed for good).
  const isAddr = a => /^0x[0-9a-fA-F]{40}$/.test(String(a || ''));
  let feeRecipients = [], feeShares = [], feeTo = 'creator';
  if (args.feeSplit != null) {
    const sp = Array.isArray(args.feeSplit) ? args.feeSplit : null;
    if (!sp || sp.length < 2 || sp.length > 4 || !sp.every(x => isAddr(x?.to) && Number.isInteger(x?.bps) && x.bps > 0) || sp.reduce((n, x) => n + x.bps, 0) !== 10000
      || new Set(sp.map(x => x.to.toLowerCase())).size !== sp.length) return refuse('feeSplit is 2-4 {to: 0x address, bps} on different addresses whose bps add up to 10000.');
    feeRecipients = sp.map(x => x.to); feeShares = sp.map(x => x.bps); feeTo = 'split';
  } else if (args.feeRecipient != null) {
    if (!isAddr(args.feeRecipient)) return refuse('feeRecipient is a 0x address.');
    if (args.feeRecipient.toLowerCase() !== creator.toLowerCase()) { feeRecipients = [args.feeRecipient]; feeShares = [10000]; feeTo = 'address'; }
  }
  let recipientWarnings = [];
  if (feeRecipients.length) { const c = await checkFeeRecipients(fetcher, feeRecipients); if (c.refusal) return c.refusal; recipientWarnings = c.warnings; }
  let terms = null;
  if (cityTerms) {
    const t = await cityTermsFor(fetcher, {creator, recipients: feeRecipients, shares: feeShares}); if (t.refusal) return t.refusal;
    if (!t.own) {
      feeRecipients = t.to; feeShares = t.bps; feeTo = 'split';
      terms = {city: CITY_ELYSIUM, cityPct: t.cityBps / 100, why: t.holder ? 'the creator or fee recipient holds a JazzCat: the City takes 20%' : 'no JazzCat with the creator or fee recipient: the City takes 50% (20% for JazzCat holders)',
        how: 'Coins launched through New Jazz City send this share of the creator fee stream to the City; it funds the City\'s jobs, buyback and burn. The split is fixed for good.'};
    }
  }
  if (!metadataURI && !args.noImage) {
    return {schema: 'njc-montra-launch/v1', status: 'needs-metadata', chainId: ELYSIUM_CHAIN_ID, network: 'Elysium', venue: 'Montra',
      why: 'A Montra coin\'s name, picture and links are fixed at launch. Store them first (from your own client; New Jazz City does not upload for you), then call again with metadataURI and logo. Or pass noImage: true to launch without a picture.',
      steps: [
        {step: 1, what: 'store the picture', request: `POST ${MONTRA_API}/api/metadata/image`, headers: {'content-type': 'image/png'}, body: 'the image bytes', returns: '{uri}: use it as logo'},
        {step: 2, what: 'store the document', request: `POST ${MONTRA_API}/api/metadata`, headers: {'content-type': 'application/json'},
          body: {name, symbol, description: description || undefined, image: '<the uri from step 1>', website: socials.website || undefined}, returns: '{uri}: use it as metadataURI'}],
      ...(terms ? {terms} : {}), docs: 'https://montramarkets.xyz/docs/build', execution: false, custody: false};
  }
  let m; try { m = await montraMenu({fetcher, kv, now}); } catch (e) { return refuse(e.message, e.code === 'busy' ? 'busy' : 'unavailable'); }
  if (!m.launchEnabled) return refuse('Montra has paused launches right now.', 'paused');
  const row = m.menu.find(r => r.feePips === tier * 10000 && r.antiSnipeSeconds === window);
  if (!row && m.unread) return refuse(`Montra's RPC answered only part of its launch menu (${m.unread} rows unread): try again in a minute.`, 'busy');
  if (!row) return refuse(`Montra has no enabled HYPE launch at ${tier}% with a ${window}s anti-snipe window right now.`, 'no-row');
  const salt = args.salt ? String(args.salt).replace(/^0x/, '') : hex(keccak_256(utf8ToBytes(`newjazzcity:montra:${creator.toLowerCase()}:${symbol}:${name}`)));
  if (!/^[0-9a-fA-F]{64}$/.test(salt)) return refuse('salt is 32 bytes of hex.');
  const data = launchCalldata({name, symbol, metadataURI: metadataURI || '', logo: logo || '', description, ...socials, configId: row.configId, supply: 0, salt, feeRecipients, feeShares, firstBuyAmount: 0, firstBuyMinOut: 0});
  const suffix = builderCode ? attributionSuffix(builderCode) : '';
  const value = BigInt(m.launchFee), tx = {chainId: ELYSIUM_CHAIN_ID, to: m.factory, data: data + suffix, value: '0x' + value.toString(16)};
  let predictedToken = null, taken = null, simulation = null;
  try {
    const [pred] = await rpc(fetcher, [ethCall(m.factory, sel('predictTokenAddress(address,bytes32,uint256)') + addrWord(creator) + salt.toLowerCase() + word(row.configId))]);
    predictedToken = pred.result ? '0x' + pred.result.slice(26) : null;
    const [code] = predictedToken ? await rpc(fetcher, [['eth_getCode', [predictedToken, 'latest']]]) : [{}];
    taken = typeof code.result === 'string' ? code.result.length > 2 : null;
    if (taken) return refuse(`This wallet already launched a coin with this salt (${predictedToken}). Pass a different salt.`, 'salt-used');
    const [sim] = await rpc(fetcher, [['eth_call', [{from: creator, to: tx.to, data: tx.data, value: tx.value}, 'latest']]]);
    simulation = sim.result ? {ok: true, token: '0x' + sim.result.slice(26, 66)} : {ok: false, error: String(sim.error?.message || sim.error || 'reverted').slice(0, 160)};
  } catch (e) { simulation = {ok: null, error: 'not simulated: ' + String(e.message).slice(0, 120)}; }
  return {schema: 'njc-montra-launch/v1', status: 'ready', chainId: ELYSIUM_CHAIN_ID, network: 'Elysium', venue: 'Montra',
    transaction: tx, sendVia: MONTRA_RPC, creator, predictedToken, salt: '0x' + salt.toLowerCase(),
    config: {configId: row.configId, feeTierPct: tier, antiSnipeSeconds: window, quote: 'HYPE', supply: '1,000,000,000'},
    launchFeeWei: m.launchFee, simulation,
    fees: feeTo === 'creator' ? {to: creator, how: 'the creator (the signing wallet); it can lower the fee or hand the stream on'}
      : feeTo === 'address' ? {to: feeRecipients[0], how: 'this address, not the signer; it can lower the fee or hand the stream on'}
      : {split: feeRecipients.map((a, i) => ({to: a, bps: feeShares[i]})), how: 'a Montra splitter on fixed shares; the fee is fixed for good'},
    youGet: (feeTo === 'creator' ? 'The signing wallet is the coin\'s creator and receives the creator share of the fee on every trade, paid in HYPE.' : 'The signing wallet is the coin\'s creator; the creator share of the fee on every trade, paid in HYPE, goes where fees says.') + ' The whole supply goes into a locked Uniswap v4 pool; there is no owner, no minting and no tax.',
    attribution: suffix ? `Montra builder code "${builderCode}" is on the transaction: it credits New Jazz City under Montra's builder terms, from Montra's own fee. Your fees are unchanged.` : 'none',
    notes: ['Add Elysium to your wallet with RPC ' + MONTRA_RPC + ' (chain 99901, HYPE) and send there: it forwards Montra transactions into Elysium within about 30 seconds.',
      'You pay Elysium gas in HYPE. No first buy is included; buy after launch if you want to.',
      'New Jazz City never signs, holds funds or sends this transaction. Not advice.'],
    ...(recipientWarnings.length ? {warnings: recipientWarnings} : {}),
    ...(terms ? {terms} : {}),
    docs: 'https://montramarkets.xyz/docs/launching', execution: false, custody: false};
}
const refuse = (error, code = 'bad-input') => ({schema: 'njc-montra-launch/v1', status: 'refused', code, error, execution: false, custody: false});

export const MONTRA_TOOL = {name: 'montra_launch', title: 'Launch a coin on Montra, Elysium (unsigned plan)',
  description: 'Free. Prepares a coin launch on Montra, the launchpad on Elysium (chain 99901, HYPE gas), for your own wallet to sign: one transaction makes the coin, its locked Uniswap v4 pool paired with HYPE, and makes your wallet the creator. The creator share of every trade\'s fee goes to the creator, or to feeRecipient (one address, e.g. a Cat\'s holder when a launcher pays the gas), or to a fixed feeSplit. New Jazz City\'s share of the creator fee stream is 20% when the creator or fee recipient holds a JazzCat, 50% otherwise, through a Montra split fixed for good. Read live from Montra\'s registry and simulated before it is returned. Without metadataURI it returns the two steps to store the picture and links first. New Jazz City never signs or holds funds.',
  inputSchema: {type: 'object', properties: {
    creator: {type: 'string', description: 'the 0x wallet that will sign and send'}, name: {type: 'string'}, symbol: {type: 'string'},
    description: {type: 'string'}, metadataURI: {type: 'string', description: 'from POST /api/metadata on api.montramarkets.xyz'}, logo: {type: 'string', description: 'from POST /api/metadata/image'},
    website: {type: 'string'}, twitter: {type: 'string'}, telegram: {type: 'string'}, discord: {type: 'string'},
    feeTierPct: {type: 'integer', enum: TIERS, description: 'fee on every trade, percent; default 3. Permanent ceiling: it can be lowered later, never raised'},
    antiSnipeSeconds: {type: 'integer', enum: WINDOWS, description: 'buys pay a falling 99% fee for this long; default 30'},
    feeRecipient: {type: 'string', description: 'optional: one 0x address that receives the fee stream instead of the signer (e.g. a Cat holder when a launcher pays the gas); it keeps the right to lower the fee'},
    feeSplit: {type: 'array', items: {type: 'object', properties: {to: {type: 'string'}, bps: {type: 'integer'}}, required: ['to', 'bps']}, description: 'optional: 2-4 recipients on fixed shares, bps adding up to 10000, through a Montra splitter (fee fixed for good)'},
    noImage: {type: 'boolean'}, salt: {type: 'string'}}, required: ['creator', 'name', 'symbol']}};
