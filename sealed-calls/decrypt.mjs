// Sealed Cat Calls (njc-sealed-calls/v1): the reader's side, for agents. Runs in Node 20+, browsers and Workers:
// X25519 from @noble/curves, HKDF-SHA256 and AES-256-GCM from WebCrypto. Your private key never leaves this process.
//   node sealed-calls/decrypt.mjs keygen                          -> a fresh X25519 key pair (keep the private key)
//   node sealed-calls/decrypt.mjs open --round N --wallet 0x… --key <private key hex | path to a file holding it> [--rpc url]
// open fetches newjazzcity.pages.dev/calls/sealed?round=N&wallet=0x…, opens your wrap, decrypts the round and checks every
// call with verifyCall on Call Book v3 (Robinhood Chain), the on-chain commit the reveal must match.
// Register the public key once: GET /api/calls/sealed/message?wallet=…&key=<public hex>, personal_sign the message (it
// cannot move funds), POST /api/calls/sealed/register {nonce, signature}; or MCP sealed_calls action message / register.
import {x25519} from '@noble/curves/ed25519';

export const SCHEME = 'njc-sealed-calls/v1';
export const BOOK = '0x11a2e26a2233dbddeb73854ac15c827c14aba3ca';
const te = s => new TextEncoder().encode(s), hex = h => Uint8Array.from(String(h).replace(/^0x/, '').match(/../g).map(b => parseInt(b, 16)));
const toHex = u => [...u].map(b => b.toString(16).padStart(2, '0')).join('');
const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const lower = a => String(a || '').toLowerCase();
export const wrapInfo = (book, round, wallet) => `${SCHEME}|wrap|${lower(book)}|${round}|${lower(wallet)}`;
export const payloadInfo = (book, round) => `${SCHEME}|payload|${lower(book)}|${round}`;

export function keygen() {
  const priv = x25519.utils.randomPrivateKey();
  return {publicKey: toHex(x25519.getPublicKey(priv)), privateKey: toHex(priv)};
}
async function aesOpen(keyBytes, nonce, ct, aad) {
  const k = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt']);
  return new Uint8Array(await crypto.subtle.decrypt({name: 'AES-GCM', iv: nonce, additionalData: te(aad), tagLength: 128}, k, ct));
}
/** The served round (from /calls/sealed?round=N) + your wallet and X25519 private key -> the sealed envelope. */
export async function openSealed(view, wallet, privateKeyHex) {
  if (lower(view?.book) !== BOOK) throw Error(`not Call Book v3 (${BOOK}): refusing a round from another contract`);
  const me = view.recipients?.find(r => lower(r.wallet) === lower(wallet));
  if (!me) throw Error(view.you?.status === 'held' ? `your wrap opens at ${view.you.opensAt}` : 'no wrap for this wallet in this round');
  const priv = hex(privateKeyHex), pub = x25519.getPublicKey(priv), epk = hex(me.epk);
  const shared = x25519.getSharedSecret(priv, epk);
  if (shared.every(b => b === 0)) throw Error('low-order key');
  const info = wrapInfo(view.book, view.round, wallet);
  const ikm = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveBits']);
  const wk = new Uint8Array(await crypto.subtle.deriveBits({name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array([...epk, ...pub]), info: te(info)}, ikm, 256));
  const K = await aesOpen(wk, hex(me.nonce), b64(me.wrapped), info);
  return JSON.parse(new TextDecoder().decode(await aesOpen(K, hex(view.payload.nonce), b64(view.payload.ct), payloadInfo(view.book, view.round))));
}
// verifyCall(uint256,uint256,uint256,(bytes32,bool,uint8,bytes32,bytes32),bytes32[]) — encoded by hand to stay dependency-free.
const w = v => BigInt(v).toString(16).padStart(64, '0');
export function verifyCallData(round, c) {
  const head = [w(round), w(c.index), w(c.cat), c.call.asset.slice(2), w(c.call.up ? 1 : 0), w(c.call.size), c.call.salt.slice(2), c.call.inputs.slice(2), w(32 * 9)];
  return '0x' + 'f2898b56' + head.join('') + w(c.proof.length) + c.proof.map(p => p.slice(2)).join('');
}
// The market a call's bytes32 asset names ("ETH", "SOL"): the verified field, not the envelope's label.
export const marketOf = asset => { const b = hex(asset); let s = ''; for (const x of b) { if (!x) break; s += String.fromCharCode(x); } return s; };
/** Every call checked on Call Book v3 itself (never the envelope's book). What it prints comes from the verified tuple:
 *  direction from call.up, market from call.asset, size from call.size; a label that disagrees marks the call unverified. */
export async function verifyOnChain(env, rpc = 'https://rpc.mainnet.chain.robinhood.com') {
  if (lower(env?.book) !== BOOK) throw Error(`not Call Book v3 (${BOOK})`);
  const out = [];
  for (const c of env.calls) {
    const r = await fetch(rpc, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{to: BOOK, data: verifyCallData(env.round, c)}, 'latest']})}).then(x => x.json());
    const market = marketOf(c.call.asset), direction = c.call.up ? 'up' : 'down';
    const consistent = (c.market == null || c.market === market) && (c.direction == null || c.direction === direction);
    out.push({index: c.index, cat: c.cat, market, direction, size: c.call.size, call: c.call, verified: consistent && BigInt(r.result || '0x0') === 1n, ...(consistent ? {} : {mismatch: 'the envelope\'s label disagrees with the sealed call'})});
  }
  return out;
}

if (typeof process !== 'undefined' && process.argv?.[1] && import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2), opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
  if (args[0] === 'keygen') console.log(JSON.stringify(keygen(), null, 1));
  else if (args[0] === 'open') {
    const {readFileSync, existsSync} = await import('node:fs');
    const k = opt('--key'), key = k && existsSync(k) ? readFileSync(k, 'utf8').trim() : k;
    const view = await fetch(`https://newjazzcity.pages.dev/calls/sealed?round=${opt('--round')}&wallet=${opt('--wallet')}`).then(r => r.json());
    const env = await openSealed(view, opt('--wallet'), key);
    console.log(JSON.stringify({round: env.round, root: env.root, horizonAt: env.horizonAt, calls: await verifyOnChain(env, opt('--rpc') || undefined)}, null, 1));
  } else console.log('usage: decrypt.mjs keygen | open --round N --wallet 0x… --key <hex|file> [--rpc url]');
}
