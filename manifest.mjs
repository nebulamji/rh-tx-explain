import {JAZZ, DEAD, ZERO, GENESIS, EXCLUDED} from './jazz-burns.mjs';
import {keyControlled, personalHash, recoverSigner} from './legs.mjs';
import {EVM} from './chains.mjs';

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const MINIMUM = 1_000_000n * 10n ** 18n;
const TTL = 600;
const PDF = 'manifest.pdf';
// These addresses also appear in the historical project exclusions. A sale moves control
// of the same wallet, so check the collection owner rather than keeping them blocked.
const CAT_WALLETS = new Map([
  ['0x1479be07e26976fd712db34f7bc1b8ac523f806e', 1n],
  ['0xe954b56c13aa94fb60f6b3b38657eb82be74cd82', 2n],
  ['0x9601d2d736f3e5e7295fce258314392fc65139fd', 3n],
]);
const address = value => typeof value === 'string' && /^0x[0-9a-f]{40}$/i.test(value);
const word = value => typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value);
const quantity = value => typeof value === 'string' && /^0x(?:0|[1-9a-f][0-9a-f]*)$/i.test(value);
const onRobinhood = id => quantity(id) && BigInt(id) === BigInt(EVM.rh.chainId);
const lower = value => typeof value === 'string' ? value.toLowerCase() : '';
const topic = wallet => '0x' + '0'.repeat(24) + wallet.slice(2);
const uint = value => BigInt(value).toString(16).padStart(64, '0');
const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
const hashNonce = async nonce => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(nonce))));
const apiMethods = new Map([['/manifest', 'GET'], ['/manifest/challenge', 'POST'], ['/manifest/unlock', 'POST']]);
const cors = {'access-control-allow-origin': '*'};
const headers = {'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff'};
const result = (body, status = 200) => Response.json(body, {status, headers: {...headers, ...cors}});
const fail = (error, status) => result({error}, status);
const unpublished = () => fail('Manifest not published yet.', 404);

// JazzFeeFlow auctions call JAZZ.burnFrom(buyer, amount), so the same Transfer from the buyer
// proves the burn. Counting the auction event too would double it. burnHeld burns the flow's
// own balance, so neither the event caller nor an earlier payer receives credit.
export function manifestBurn(receipt, wallet, tx, startBlock) {
  if (receipt?.status !== '0x1' || lower(receipt.transactionHash) !== tx ||
      !word(receipt.blockHash) || !quantity(receipt.blockNumber) ||
      BigInt(receipt.blockNumber) <= BigInt(startBlock) || !Array.isArray(receipt.logs)) return null;
  let burned = 0n;
  const seen = new Set();
  for (const log of receipt.logs) {
    const topics = log?.topics;
    if (lower(log?.address) !== JAZZ || !Array.isArray(topics) || topics.length !== 3 ||
        lower(topics[0]) !== TRANSFER || lower(topics[1]) !== topic(wallet) ||
        ![topic(ZERO), topic(DEAD)].includes(lower(topics[2])) || !word(log.data) ||
        !quantity(log.logIndex) || log.removed === true ||
        lower(log.transactionHash) !== tx || lower(log.blockHash) !== lower(receipt.blockHash)) continue;
    const index = BigInt(log.logIndex);
    if (seen.has(index)) return null;
    seen.add(index);
    burned += BigInt(log.data);
  }
  return burned >= MINIMUM ? burned : null;
}

async function verifyBurn(rpc, wallet, tx, startBlock) {
  const [receipt, finalized, chainId] = await rpc([
    ['eth_getTransactionReceipt', [tx]], ['eth_getBlockByNumber', ['finalized', false]], ['eth_chainId', []],
  ]);
  if (!onRobinhood(chainId)) return null;
  const burned = manifestBurn(receipt, wallet, tx, startBlock);
  if (burned === null || !quantity(finalized?.number) || BigInt(receipt.blockNumber) > BigInt(finalized.number)) return null;
  const number = Number(BigInt(receipt.blockNumber));
  if (!Number.isSafeInteger(number)) return null;
  const [block] = await rpc([['eth_getBlockByNumber', [receipt.blockNumber, false]]]);
  if (!word(block?.hash) || !quantity(block.number) || BigInt(block.number) !== BigInt(receipt.blockNumber) || lower(block.hash) !== lower(receipt.blockHash)) return null;
  return {block: number, burned: burned.toString()};
}

async function walletSigned(rpc, wallet, text, signature, excluded) {
  const [block, chainId] = await rpc([['eth_blockNumber', []], ['eth_chainId', []]]);
  if (!quantity(block) || !onRobinhood(chainId)) throw Error('Missing Robinhood Chain signature check block.');
  const [code] = await rpc([['eth_getCode', [wallet, block]]]);
  if (typeof code !== 'string' || !/^0x(?:[0-9a-f]{2})*$/i.test(code)) throw Error('Missing wallet code.');
  const direct = keyControlled(code) && recoverSigner(text, signature) === wallet;
  if (code === '0x') return direct && !CAT_WALLETS.has(wallet);
  const bytes = signature.slice(2);
  const magic = '1626ba7e';
  const data = '0x' + magic + hex(personalHash(text)) + uint(64) + uint(bytes.length / 2) +
    bytes.padEnd(Math.ceil(bytes.length / 64) * 64, '0');
  const [verified, token] = await rpc([
    ['eth_call', [{to: wallet, data}, block]], ['eth_call', [{to: wallet, data: '0xfc0c546a'}, block]],
  ]);
  if (!direct && !['0x' + magic, '0x' + magic.padEnd(64, '0')].includes(lower(verified))) return false;
  let cat = CAT_WALLETS.get(wallet);
  if (typeof token === 'string' && /^0x[0-9a-f]{192}$/i.test(token) &&
      token.slice(2, 66) === uint(EVM.rh.chainId) && lower('0x' + token.slice(66, 130)) === topic(GENESIS)) {
    cat ??= BigInt('0x' + token.slice(130));
  }
  if (cat == null) return true;
  const [owner] = await rpc([['eth_call', [{to: GENESIS, data: '0x6352211e' + uint(cat)}, block]]]);
  if (!/^0x0{24}[0-9a-f]{40}$/i.test(owner || '')) throw Error('Missing current Cat holder.');
  const holder = lower('0x' + owner.slice(26));
  return holder !== ZERO && !excluded(holder);
}

function downloadURL(origin, nonce) {
  return origin + '/manifest/download?ticket=' + nonce;
}
function message(origin, {wallet, tx_hash, expires_at}, nonce) {
  return ['New Jazz City Manifest download', 'Network: Robinhood Chain', 'Wallet: ' + wallet,
    'Burn transaction: ' + tx_hash, 'Nonce: ' + nonce, 'Expires at Unix time: ' + expires_at,
    'Download: ' + downloadURL(origin, nonce),
    'This signature authorizes a ten-minute download after acceptance.'].join('\n');
}

async function readBody(req) {
  const reader = req.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let bytes = 0, text = '';
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > 12_000) { await reader.cancel(); return null; }
    text += decoder.decode(value, {stream: true});
  }
  try { return JSON.parse(text + decoder.decode()); } catch { return null; }
}

export async function manifestRoute(req, env, {rpc, now = () => Math.floor(Date.now() / 1000)} = {}) {
  const {pathname, origin, searchParams} = new URL(req.url);
  if (env.MANIFEST_GATE !== 'on' || !env.MANIFEST_PDF || !env.QDB) return unpublished();
  try {
    const apiMethod = apiMethods.get(pathname);
    const download = pathname === '/manifest/download' && req.method === 'GET';
    if (apiMethod && req.method === 'OPTIONS') {
      return new Response(null, {status: 204, headers: {
        ...headers, ...cors, 'access-control-allow-methods': apiMethod, 'access-control-allow-headers': 'content-type',
      }});
    }
    if (!download && apiMethod !== req.method) return fail('Manifest route not found.', 404);
    if (env.MCP_LIMIT && !(await env.MCP_LIMIT.limit({key: 'manifest:' + (req.headers.get('cf-connecting-ip') || 'unknown')})).success) {
      return fail('Too many requests. Try again shortly.', 429);
    }
    const linkTicket = download ? searchParams.get('ticket') : null;
    if (download && !/^[0-9a-f]{64}$/.test(linkTicket || '')) return fail('Download link is invalid or expired.', 403);
    const body = apiMethod === 'POST' ? await readBody(req) : null;
    if (apiMethod === 'POST' && (!address(body?.wallet) || !word(body?.txHash))) {
      return fail('Give the full wallet address and burn transaction hash.', 400);
    }
    const {nonce, signature} = body || {};
    if (pathname === '/manifest/unlock' && (typeof nonce !== 'string' || !/^[0-9a-f]{64}$/.test(nonce) ||
        typeof signature !== 'string' || !/^0x(?:[0-9a-f]{2}){1,4096}$/i.test(signature))) {
      return fail('Give a valid challenge nonce and wallet signature.', 400);
    }
    if (!await env.MANIFEST_PDF.head(PDF)) return unpublished();
    const db = env.QDB;
    const gate = await db.prepare('SELECT start_block FROM manifest_gate WHERE id = 1').first();
    if (!Number.isSafeInteger(gate?.start_block) || gate.start_block <= 0) return unpublished();
    if (pathname === '/manifest') return result({
      message: 'Burn 1,000,000 $JAZZ from your wallet to unlock the Manifest PDF.',
      network: 'Robinhood Chain', token: JAZZ, startBlock: gate.start_block,
      warning: 'Check token addresses in full. Fake tokens, including fake USDG, exist.',
      challenge: '/manifest/challenge', unlock: '/manifest/unlock',
    });
    if (download) {
      const ticket = await db.prepare(`SELECT 1 FROM manifest_tickets t JOIN manifest_unlocks u
        ON u.wallet = t.wallet AND u.tx_hash = t.tx_hash WHERE t.nonce_hash = ? AND t.origin = ? AND t.download_until > ?`)
        .bind(await hashNonce(linkTicket), origin, now()).first();
      if (!ticket) return fail('Download link is invalid or expired.', 403);
      const pdf = await env.MANIFEST_PDF.get(PDF);
      if (!pdf) return unpublished();
      return new Response(pdf.body, {headers: {...headers, 'content-type': 'application/pdf',
        'content-disposition': 'attachment; filename="manifest.pdf"'}});
    }
    const wallet = lower(body.wallet), tx = lower(body.txHash);
    const excluded = a => EXCLUDED.has(a) || a === lower(env.CITY_WALLET);
    if (excluded(wallet) && !CAT_WALLETS.has(wallet)) return fail('This wallet cannot unlock the Manifest.', 403);
    const existing = await db.prepare('SELECT tx_hash FROM manifest_unlocks WHERE wallet = ?').bind(wallet).first();
    if (existing && existing.tx_hash !== tx) return fail('Use the burn transaction already registered to this wallet.', 409);
    if (pathname === '/manifest/challenge') {
      const nonce = hex(crypto.getRandomValues(new Uint8Array(32)));
      const expires_at = now() + TTL;
      const nonceHash = await hashNonce(nonce);
      await db.batch([
        db.prepare(`DELETE FROM manifest_tickets WHERE nonce_hash IN
          (SELECT nonce_hash FROM manifest_tickets WHERE expires_at <= ? AND
            (download_until IS NULL OR download_until <= ?) ORDER BY expires_at LIMIT 100)`).bind(now(), now()),
        db.prepare('INSERT INTO manifest_tickets (nonce_hash, wallet, tx_hash, origin, expires_at) VALUES (?, ?, ?, ?, ?)')
          .bind(nonceHash, wallet, tx, origin, expires_at),
      ]);
      return result({nonce, expiresAt: expires_at, message: message(origin, {wallet, tx_hash: tx, expires_at}, nonce)});
    }
    const nonceHash = await hashNonce(nonce);
    const ticket = await db.prepare(`SELECT wallet, tx_hash, expires_at FROM manifest_tickets
      WHERE nonce_hash = ? AND wallet = ? AND tx_hash = ? AND origin = ? AND expires_at > ? AND download_until IS NULL`)
      .bind(nonceHash, wallet, tx, origin, now()).first();
    if (!ticket) return fail('Challenge is invalid, used or expired.', 403);
    if (!await walletSigned(rpc, wallet, message(origin, ticket, nonce), signature.toLowerCase(), excluded)) return fail('The wallet signature did not verify.', 403);
    const burn = existing ? null : await verifyBurn(rpc, wallet, tx, gate.start_block);
    if (!existing && !burn) return fail('Could not verify a qualifying finalized burn from this wallet after the gate opened.', 422);
    const acceptedAt = now(), downloadUntil = acceptedAt + TTL;
    const statements = [];
    if (burn) statements.push(db.prepare(`INSERT INTO manifest_unlocks (wallet, tx_hash, burn_block, burned_raw, unlocked_at)
      SELECT wallet, tx_hash, ?, ?, ? FROM manifest_tickets WHERE nonce_hash = ? AND expires_at > ? AND download_until IS NULL
      ON CONFLICT DO NOTHING`).bind(burn.block, burn.burned, acceptedAt, nonceHash, acceptedAt));
    statements.push(db.prepare(`UPDATE manifest_tickets SET download_until = ?
      WHERE nonce_hash = ? AND expires_at > ? AND download_until IS NULL
      AND EXISTS (SELECT 1 FROM manifest_unlocks u WHERE u.wallet = manifest_tickets.wallet AND u.tx_hash = manifest_tickets.tx_hash)`)
      .bind(downloadUntil, nonceHash, acceptedAt));
    const writes = await db.batch(statements);
    if (writes.at(-1)?.meta?.changes !== 1) return fail('The challenge expired or the wallet or transaction is already registered. Start with a fresh challenge.', 409);
    return result({download: downloadURL(origin, nonce), expiresAt: downloadUntil});
  } catch {
    return fail('Manifest service is temporarily unavailable.', 503);
  }
}
