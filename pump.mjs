// pump_launch: an unsigned coin launch on pump.fun (Solana) for the caller's own wallet. PumpPortal's local-transaction API
// builds the create transaction (https://pumpportal.fun/creation); New Jazz City checks it before returning it: a v0
// transaction that needs exactly two signatures, the creator's (fee payer) and the new mint's, and calls the pump program.
// The caller generates the mint keypair, hosts the metadata, signs with both keys and sends. Nothing is signed or held here.
import {copycatRefusal} from './ticker-guard.mjs';
export const PUMP_PROGRAM = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
export const PUMPPORTAL = 'https://pumpportal.fun/api/trade-local';
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function b58encode(bytes) {
  let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b);
  let s = ''; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b === 0) s = '1' + s; else break; }
  return s;
}
export function b58decode(s) {
  let n = 0n; for (const c of s) { const i = B58.indexOf(c); if (i < 0) return null; n = n * 58n + BigInt(i); }
  const out = []; while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; }
  for (const c of s) { if (c === '1') out.unshift(0); else break; }
  return Uint8Array.from(out);
}
export const isSolAddress = a => typeof a === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a) && b58decode(a)?.length === 32;

// A Solana transaction's wire form: compact-u16 signature count, the signatures, then the message. Only what the check needs.
function compact(b, i) { let v = 0, s = 0, x; do { x = b[i++]; v |= (x & 0x7f) << s; s += 7; } while (x & 0x80); return [v, i]; }
export function parseTx(bytes) {
  let [nsig, i] = compact(bytes, 0); i += 64 * nsig;
  const versioned = (bytes[i] & 0x80) !== 0, version = versioned ? bytes[i++] & 0x7f : 'legacy';
  const header = {required: bytes[i], readonlySigned: bytes[i + 1], readonlyUnsigned: bytes[i + 2]}; i += 3;
  let nkeys; [nkeys, i] = compact(bytes, i);
  const keys = []; for (let k = 0; k < nkeys; k++) { keys.push(b58encode(bytes.slice(i, i + 32))); i += 32; }
  i += 32; // recent blockhash
  let nix; [nix, i] = compact(bytes, i);
  const programs = [];
  for (let k = 0; k < nix; k++) {
    programs.push(keys[bytes[i++]] ?? null);
    let na; [na, i] = compact(bytes, i); i += na;
    let nd; [nd, i] = compact(bytes, i); i += nd;
  }
  return {signatures: nsig, version, header, keys, programs};
}

const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
const refuse = (error, code = 'bad-input') => ({schema: 'njc-pump-launch/v1', status: 'refused', code, error, execution: false, custody: false});
const b64 = bytes => { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); };

export async function pumpLaunch(args = {}, {fetcher = fetch} = {}) {
  const creator = String(args.creator || '').trim(), mint = String(args.mint || '').trim();
  if (!isSolAddress(creator)) return refuse('creator is the Solana wallet (base58) that signs, pays and becomes the coin\'s creator.');
  if (!isSolAddress(mint) || mint === creator) return refuse('mint is the public key of a new keypair you generated for this coin; you sign with it too.');
  const name = clean(args.name, 32), symbol = clean(args.symbol, 10).toUpperCase().replace(/^\$/, '');
  if (!name) return refuse('name is the coin\'s name (1-32 characters).');
  if (!/^[A-Z0-9]{1,10}$/.test(symbol)) return refuse('symbol is 1-10 letters or digits.');
  { const c = copycatRefusal({symbol, name: args.name, description: args.description}); if (c) return refuse(c, 'copycat'); }   // as pons_launch: never a copycat ticker, on any chain (12-09)
  const uri = clean(args.metadataUri, 200);
  if (!uri) {
    return {schema: 'njc-pump-launch/v1', status: 'needs-metadata', chain: 'solana', venue: 'pump.fun',
      why: 'A pump.fun coin points at one metadata document, fixed at launch. PumpPortal says pump.fun\'s own upload endpoint is no longer supported, so host it yourself (IPFS or your own https URL) and call again with metadataUri.',
      document: {name, symbol, description: '…', image: 'https:// or ipfs:// link to the picture', twitter: '…', telegram: '…', website: '…', showName: true},
      docs: 'https://pumpportal.fun/creation', execution: false, custody: false};
  }
  if (!/^(https:\/\/|ipfs:\/\/)\S+$/.test(uri)) return refuse('metadataUri is an https:// or ipfs:// link to the metadata document.');
  const devBuySol = Number(args.devBuySol ?? 0);
  if (!(devBuySol >= 0 && devBuySol <= 5)) return refuse('devBuySol is 0 to 5 (SOL); 0 launches with no buy.');
  const body = {publicKey: creator, action: 'create', tokenMetadata: {name, symbol, uri}, mint, denominatedInSol: 'true', amount: devBuySol,
    slippage: 10, priorityFee: Number(args.priorityFeeSol ?? 0.00005), pool: 'pump'};
  let bytes;
  try {
    const r = await fetcher(PUMPPORTAL, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body), signal: AbortSignal.timeout(15000)});
    if (r.status !== 200) return refuse(`PumpPortal answered ${r.status}: ${String(await r.text()).slice(0, 160)}`, 'upstream');
    bytes = new Uint8Array(await r.arrayBuffer());
  } catch (e) { return refuse('PumpPortal did not answer: ' + String(e.message).slice(0, 120), 'upstream'); }
  let tx; try { tx = parseTx(bytes); } catch { return refuse('PumpPortal returned something that is not a transaction.', 'upstream'); }
  const checks = {twoSigners: tx.signatures === 2 && tx.header.required === 2, creatorPays: tx.keys[0] === creator, mintSigns: tx.keys[1] === mint,
    callsPump: tx.programs.includes(PUMP_PROGRAM), v0: tx.version === 0};
  if (Object.values(checks).some(v => !v)) return refuse('The transaction PumpPortal built did not pass New Jazz City\'s checks: ' + JSON.stringify(checks), 'check-failed');
  return {schema: 'njc-pump-launch/v1', status: 'ready', chain: 'solana', venue: 'pump.fun',
    transaction: {encoding: 'base64', serialized: b64(bytes), signers: [creator, mint], builtBy: 'PumpPortal local transaction (pumpportal.fun/api/trade-local)'},
    coin: {name, symbol, mint, metadataUri: uri, devBuySol}, checks,
    youGet: 'Your wallet is the coin\'s creator on pump.fun: creator fees on every trade accrue to it (claim them with PumpPortal\'s collectCreatorFee).',
    notes: ['Sign with both keypairs (the mint keypair and your wallet), then send to any Solana RPC. A blockhash expires in about a minute: build, sign and send together.',
      'pump.fun launches on its bonding curve; the coin moves to its AMM when the curve fills.', 'New Jazz City never signs or holds funds.'],
    execution: false, custody: false};
}

export const PUMP_TOOL = {name: 'pump_launch', title: 'Launch a coin on pump.fun, Solana (unsigned plan)',
  description: 'Free. Prepares a coin launch on pump.fun (Solana) for your own wallet: PumpPortal builds the create transaction and New Jazz City checks it (two signers: your wallet and the new mint; it calls the pump program) before returning it unsigned. You generate the mint keypair, host the metadata document, sign with both and send. Without metadataUri it returns the document to host first. No dev buy unless you ask for one. New Jazz City never signs or holds funds.',
  inputSchema: {type: 'object', properties: {
    creator: {type: 'string', description: 'your Solana wallet (base58): signs, pays and becomes the creator'},
    mint: {type: 'string', description: 'public key of a new keypair you generated for this coin'},
    name: {type: 'string'}, symbol: {type: 'string'},
    metadataUri: {type: 'string', description: 'https:// or ipfs:// link to the metadata document {name, symbol, description, image, twitter, telegram, website, showName}'},
    devBuySol: {type: 'number', description: 'optional buy at launch, in SOL; default 0'}}, required: ['creator', 'mint', 'name', 'symbol']}};
