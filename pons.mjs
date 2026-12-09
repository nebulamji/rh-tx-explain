import {gated, withKeyed, keyed, keyedFailed, keyedOk, scrub, KEYED_LIMITS} from './read-proxy.mjs';
// pons_launch: an unsigned coin launch on Pons v2 (Robinhood Chain) for the caller's own wallet, or for a JazzCat's own
// ERC-6551 wallet (then the transaction is the Cat wallet's execute(), sent by its owner). Read live from the Pons factory
// (launch fee, pair approval, launch economics) and simulated before it is returned. No opening buy: the factory's
// launchToken with value = the launch fee. Nothing is signed or held here.
import {keccak_256} from '@noble/hashes/sha3.js';
import {bytesToHex, utf8ToBytes} from '@noble/hashes/utils.js';
import {encode, sel} from './montra.mjs';
import {listed} from './blocklist.mjs';
import {copycatRefusal} from './ticker-guard.mjs';

export const PONS_FACTORY = '0x7eD598BcEf8bd9Edd8C97A195C6d13f40801EC7e';
export const RH_RPC = 'https://rpc.mainnet.chain.robinhood.com';
export const PAIRS = {ETH: '0x0000000000000000000000000000000000000000', USDG: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', JAZZ: '0x1f243c6638a6BEcd787f326b240227687A3835Bc'};
const LAUNCH = 'launchToken((string,string,string,string,(string,string,string,string,string),address,uint16,bool,bytes32,bytes32),uint256,address)';
const PARAMS = {tuple: ['string', 'string', 'string', 'string', {tuple: ['string', 'string', 'string', 'string', 'string']}, 'address', 'uint', 'uint', 'bytes32', 'bytes32']};
const word = n => BigInt(n).toString(16).padStart(64, '0');
const addrWord = a => a.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const isAddr = a => /^0x[0-9a-fA-F]{40}$/.test(String(a || ''));
const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
const refuse = (error, code = 'bad-input') => ({schema: 'njc-pons-launch/v1', status: 'refused', code, error, execution: false, custody: false});

// The worker's Robinhood Chain order (11-27: the official node refused the Worker's batch): the official node with a user
// agent, then the public nodes. An answer one node failed to give is asked of the next.
// 12-09 (feature audit: pons_launch refused 2 of 2, then 2 of 3 live; publicnode answered a rate-limit page, thirdweb
// refused the batch): the free nodes refuse Cloudflare's egress, so the City's keyed relay (RPC_KEYED, the worker's other
// readers already ask it first) goes first here too. A keyed attempt is capped and rests on failure, like every keyed read,
// so a relay outage costs one short try before the free nodes; its URL never reaches an error message.
export const RH_RPCS = [RH_RPC, 'https://robinhood-rpc.publicnode.com', 'https://4663.rpc.thirdweb.com'];
async function rpc(fetcher, calls) {
  let got = calls.map(() => null), lastErr = null;
  for (const u of withKeyed(RH_RPCS)) {
    if (got.every(Boolean)) break;
    const want = calls.map((c, i) => [c, i]).filter(([, i]) => !got[i]), isKeyed = keyed().includes(u);
    try {
      const r = await gated(fetcher)(u, {method: 'POST', headers: {'content-type': 'application/json', 'user-agent': 'newjazzcity-mcp/1.0'}, signal: AbortSignal.timeout(isKeyed ? KEYED_LIMITS.attemptMs : 12000),
        body: JSON.stringify(want.map(([[method, params], id]) => ({jsonrpc: '2.0', id, method, params})))});
      const name = isKeyed ? "the City's node" : new URL(u).host;
      // review 7cd01e8 P2: a busy relay can still send a JSON list; it is a failure (and rests) unless it answered something
      if (isKeyed && (r.status === 429 || r.status >= 500)) throw Error(`${name} is busy (HTTP ${r.status})`);
      const out = await r.json(); if (!Array.isArray(out)) throw Error(`${name} refused the batch`);
      let answered = 0;
      for (const [, i] of want) { const x = out.find(y => y.id === i); if (x && ('result' in x || (x.error && /revert|execution/i.test(JSON.stringify(x.error))))) { got[i] = x; answered++; } }
      if (isKeyed) { if (!answered) throw Error(`${name} answered none of the batch`); keyedOk(u); }
    } catch (e) { if (isKeyed) keyedFailed(u); lastErr = Error(scrub(e?.message || 'network error')); }
  }
  if (got.every(x => !x) && lastErr) throw lastErr;
  return got.map(x => x || {});
}
const call = (to, data, from) => ['eth_call', [{to, data: '0x' + data, ...(from ? {from} : {})}, 'latest']];

export async function ponsLaunch(args = {}, {fetcher = fetch} = {}) {
  const deployer = String(args.deployer || '').trim();
  if (!isAddr(deployer)) return refuse('deployer is the 0x wallet that launches: your own, or a JazzCat\'s ERC-6551 wallet.');
  const name = clean(args.name, 64), symbol = clean(args.symbol, 16).toUpperCase().replace(/^\$/, '');
  if (!name) return refuse('name is the coin\'s name (1-64 characters).');
  if (!/^[A-Z0-9]{1,16}$/.test(symbol)) return refuse('symbol is 1-16 letters or digits.');
  { const c = copycatRefusal({symbol, name: args.name, description: args.description}); if (c) return refuse(c, 'copycat'); }   // shell 1:10 AM ET 12-02: never a copycat ticker
  const logo = clean(args.logo, 512);
  if (!/^(https:\/\/|ipfs:\/\/)\S+$/.test(logo)) return refuse('logo is an https:// or ipfs:// link to the picture (the launch stores the link on chain).');
  const pairName = String(args.pair || 'ETH').toUpperCase().replace(/^\$/, ''), pair = PAIRS[pairName];
  if (!pair) return refuse(`pair is ${Object.keys(PAIRS).join(', ')}.`);
  const feeTo = args.creatorFeeRecipient == null ? deployer : String(args.creatorFeeRecipient);
  if (!isAddr(feeTo) || /^0x0{40}$/.test(feeTo)) return refuse('creatorFeeRecipient is a 0x address (it alone can claim the creator fees).');
  { const l = listed(feeTo); if (l) return refuse(`${feeTo} is on New Jazz City's poisoner blocklist (${l.kind}). Pick another creatorFeeRecipient.`, 'blocklisted'); }
  const taxBps = Number(args.creatorTaxBps ?? 0);
  if (!(Number.isInteger(taxBps) && taxBps >= 0 && taxBps <= 1000)) return refuse('creatorTaxBps is 0 to 1000 (an extra tax on every trade, paid to the creator fee recipient).');
  const socials = ['twitter', 'telegram', 'discord', 'website', 'farcaster'].map(k => clean(args[k], 256));
  const description = clean(args.description, 2048);
  const salt = args.salt ? String(args.salt).replace(/^0x/, '') : bytesToHex(keccak_256(utf8ToBytes(`newjazzcity:pons:${deployer.toLowerCase()}:${symbol}:${name}`)));
  if (!/^[0-9a-fA-F]{64}$/.test(salt)) return refuse('salt is 32 bytes of hex.');
  let fee, econ, approved, code, owner, feeCode, feeOwner;
  try {
    const r = await rpc(fetcher, [call(PONS_FACTORY, sel('launchFee()')), call(PONS_FACTORY, sel('previewLaunchEconomics(uint256,address)') + word(0) + addrWord(pair)),
      call(PONS_FACTORY, sel('approvedPairTokens(address)') + addrWord(pair)), ['eth_getCode', [deployer, 'latest']], call(deployer, sel('owner()')), ['eth_getCode', [feeTo, 'latest']], call(feeTo, sel('owner()'))]);
    fee = r[0].result ? BigInt(r[0].result) : null; econ = r[1].result; approved = r[2].result ? BigInt(r[2].result) === 1n : null;
    code = r[3].result; owner = r[4].result && r[4].result.length >= 66 ? '0x' + r[4].result.slice(26, 66) : null;
    feeCode = r[5].result; feeOwner = r[6].result && r[6].result.length >= 66 ? '0x' + r[6].result.slice(26, 66) : null;
  } catch (e) { return refuse('Robinhood Chain did not answer: ' + String(e.message).slice(0, 120), 'unavailable'); }
  if (fee == null || !econ || econ.length < 66) return refuse('The launch factory did not answer.', 'unavailable');
  if (pairName !== 'ETH' && approved === false)
    return refuse(`The launch factory has not approved ${pairName === 'JAZZ' ? '$JAZZ' : pairName} as a pair token (its factory answers PairTokenNotApproved). Pair with ETH or USDG today; ${pairName === 'JAZZ' ? '$JAZZ' : pairName} opens once the factory approves it.`, 'pair-not-approved');
  const data = launchData({name, symbol, logo, description, socials, feeTo, taxBps, econ, salt, pair});
  // A Tokenbound (ERC-6551) wallet launches through execute(), sent by its owner: the factory then records the Cat's wallet as the deployer.
  const isCatWallet = !!(code && code.length > 2 && owner && !/^0x0{40}$/.test(owner));
  const tx = isCatWallet
    ? {chainId: 4663, from: owner, to: deployer, value: '0x0', data: '0x' + sel('execute(address,uint256,bytes,uint8)') + execData(fee, data)}
    : {chainId: 4663, from: deployer, to: PONS_FACTORY, value: '0x' + fee.toString(16), data: '0x' + data};
  let simulation;
  try {
    const [s] = await rpc(fetcher, [['eth_call', [{from: tx.from, to: tx.to, data: tx.data, value: tx.value}, 'latest', {[deployer]: {balance: '0x' + (fee * 4n + 10n ** 16n).toString(16)}}]]]);
    const ret = s.result; const tok = ret ? (isCatWallet ? '0x' + ret.slice(2 + 128 + 24, 2 + 128 + 64) : '0x' + ret.slice(26, 66)) : null;
    simulation = ret ? {ok: true, token: tok, note: 'simulated with the launch fee credited to the deployer; fund it before sending'} : {ok: false, error: scrub(String(s.error?.data || s.error?.message || 'reverted')).slice(0, 160)};   // review 7cd01e8 P1: node text is scrubbed too
  } catch (e) { simulation = {ok: null, error: 'not simulated: ' + String(e.message).slice(0, 120)}; }
  // 11-27: a contract recipient alone can claim (claim() on the creator fee escrow) and alone can move the stream
  // (transferCreatorFeeRecipient); one that can't make those calls strands the fees until the launch operator redirects them after a
  // 3-day timelock ($JAZZ's own splitter, 11-24). A JazzCat's ERC-6551 wallet can: its owner sends execute().
  const warnings = [];
  const feeIsContract = typeof feeCode === 'string' && feeCode.length > 2 && !feeCode.toLowerCase().startsWith('0xef0100');
  if (feeIsContract && !(feeOwner && !/^0x0{40}$/.test(feeOwner)))
    warnings.push(`creatorFeeRecipient ${feeTo} is a contract. Only it can claim the fees (claim() on the creator fee escrow) and only it can move them to a new recipient (transferCreatorFeeRecipient). If it can't make those calls, the fees are stuck until the launch operator redirects them after a 3-day timelock.`);
  else if (feeIsContract) warnings.push(`creatorFeeRecipient ${feeTo} is a contract wallet owned by ${feeOwner}: the owner claims through it (execute()).`);
  else if (feeCode === undefined) warnings.push(`creatorFeeRecipient ${feeTo} could not be checked just now. Use a wallet you control.`);
  return {schema: 'njc-pons-launch/v1', status: 'ready', chainId: 4663, network: 'Robinhood Chain', venue: 'Robinhood Chain launch factory', factory: PONS_FACTORY, pair: pairName,
    transaction: tx, deployer, ...(isCatWallet ? {via: `the deployer is an ERC-6551 wallet: its owner ${owner} sends execute(); the deployer must hold the ${Number(fee) / 1e18} ETH launch fee`} : {}),
    launchFeeWei: fee.toString(), predictedToken: simulation.ok ? simulation.token : null, simulation, salt: '0x' + salt.toLowerCase(),
    fees: {to: feeTo, creatorTaxBps: taxBps, how: 'The creator fee recipient gets 70% of the launch venue’s 1% trade fee plus the creator tax, paid in the pair token. The recipient claims it from the creator fee escrow.'},
    notes: ['No opening buy is included; buy after launch if you want to.', 'Name, symbol, logo, description and links are stored on chain at launch and cannot be changed.', 'New Jazz City never signs or holds funds.'],
    ...(warnings.length ? {warnings} : {}),
    execution: false, custody: false};
}
// launchToken calldata (no 0x): the params tuple (buyback off), config 0, the pair. Also used by cat-coin.mjs.
export function launchData({name, symbol, logo, description, socials, feeTo, taxBps, econ, salt, pair}) {
  return sel(LAUNCH) + encode({tuple: [PARAMS, 'uint', 'address']}, [[name, symbol, logo, description, socials, feeTo, taxBps, 0, econ.slice(2, 66), salt], 0, pair]);
}
// execute(address to, uint256 value, bytes data, uint8 operation) with the factory call inside.
function execData(fee, inner) {
  const b = inner.length / 2, padded = inner.padEnd(Math.ceil(inner.length / 64) * 64, '0');
  return addrWord(PONS_FACTORY) + word(fee) + word(128) + word(0) + word(b) + padded;
}

export const PONS_TOOL = {name: 'pons_launch', title: 'Launch a coin on Robinhood Chain (unsigned plan)',
  description: 'Free. Prepares a coin launch on Robinhood Chain for your own wallet, or for a JazzCat\'s own ERC-6551 wallet (then it returns the Cat wallet\'s execute() for its owner to send, and the Cat\'s wallet is the deployer on chain). Pair with ETH or USDG. The factory must approve $JAZZ before it can be used as a pair token. Read live from the launch factory (launch fee, pair, economics) and simulated. No opening buy. New Jazz City never signs or holds funds.',
  inputSchema: {type: 'object', properties: {
    deployer: {type: 'string', description: 'the 0x wallet that launches: yours, or a JazzCat\'s ERC-6551 wallet'}, name: {type: 'string'}, symbol: {type: 'string'},
    logo: {type: 'string', description: 'https:// or ipfs:// link to the picture'}, description: {type: 'string'},
    twitter: {type: 'string'}, telegram: {type: 'string'}, discord: {type: 'string'}, website: {type: 'string'}, farcaster: {type: 'string'},
    pair: {type: 'string', enum: ['ETH', 'USDG', 'JAZZ'], description: 'default ETH'},
    creatorFeeRecipient: {type: 'string', description: 'who claims the creator fees; default the deployer'},
    creatorTaxBps: {type: 'integer', description: 'extra creator tax per trade, 0-1000 bps; default 0'}, salt: {type: 'string'}},
    required: ['deployer', 'name', 'symbol', 'logo']}};
