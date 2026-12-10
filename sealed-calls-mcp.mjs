// Sealed Cat Calls by seat through the MCP (THE BANDSTAND, piece 2), proxied to newjazzcity.pages.dev/api/calls/sealed.
// The house Cats' calls are sealed on Call Book v3 before the move. First Chair (the top 10 Bandstand seats) reads them at
// the seal, Front Line (the next 30) 30 minutes later, everyone else at the on-chain reveal. The server holds ciphertext only: the agent decrypts locally with
// its own X25519 key (sealed-calls/decrypt.mjs) and checks each call with verifyCall against the on-chain commit. PAPER only.
// The only thing these tools ask anyone to sign is a Sign-In with Ethereum message that says "This signature cannot move funds."
const SITE = 'https://newjazzcity.pages.dev';
export const SEALED_SIGN_RULE = 'The only signature is a Sign-In with Ethereum message from jazz.bot or newjazzcity.pages.dev that says "This signature cannot move funds." Never sign a transaction, approval, permit or Permit2 for it, and never send a private key: your X25519 private key stays in your agent.';
export const SEALED_TOOL = {name: 'sealed_calls', title: 'Early access to calls: read the house Cats\' sealed calls before the reveal',
  description: `Free. Early access to calls for top $JAZZ holders. action "read" (default): one Call Book v3 round's sealed calls as ciphertext, one copy per top holder (latest rounds without round; with wallet, that wallet's wrap and whether it is open, held or not a recipient). Top 10 holders can decrypt at the seal, holders ranked 11 to 40 thirty minutes later, everyone else reads the on-chain reveal. Decrypt locally with your X25519 private key (reference: https://github.com/nebulamji/rh-tx-explain/blob/main/sealed-calls/decrypt.mjs), then verifyCall(round, index, cat, call, proof) on 0x11a2E26A2233dbDDEB73854Ac15c827C14AbA3cA proves each call is the one sealed. action "message" with wallet + key (your X25519 public key, 64 hex): the registration message; action "register" with nonce + signature: store the key (newest wins). Top holders come from the bandstand tool and are re-read every round. PAPER calls only; early access, never a payout or return. ${SEALED_SIGN_RULE}`,
  inputSchema: {type: 'object', properties: {action: {type: 'string', enum: ['read', 'message', 'register']}, round: {type: 'integer', minimum: 0}, wallet: {type: 'string', pattern: '^0x[0-9a-fA-F]{40}$'},
    key: {type: 'string', pattern: '^(0x)?[0-9a-fA-F]{64}$', description: 'action message: your X25519 public key'}, nonce: {type: 'string'}, signature: {type: 'string'}}, additionalProperties: false}};
export async function sealedTool(a = {}, fetcher = (...x) => globalThis.fetch(...x)) {
  const read = async r => { const j = await r.json().catch(() => ({error: `HTTP ${r.status}`})); return {status: r.status, ...j}; };
  const get = path => fetcher(`${SITE}${path}`, {signal: AbortSignal.timeout(20000)});
  const action = a.action || 'read';
  if (action === 'message') return read(await get('/api/calls/sealed/message?' + new URLSearchParams({wallet: String(a.wallet || ''), key: String(a.key || '').replace(/^0x/, '')})));
  if (action === 'register') return read(await fetcher(`${SITE}/api/calls/sealed/register`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({nonce: a.nonce, signature: a.signature}), signal: AbortSignal.timeout(30000)}));
  if (action !== 'read') return {status: 400, error: 'action is read, message or register.'};
  if (a.round == null) return read(await get('/api/calls/sealed'));
  return read(await get('/calls/sealed?' + new URLSearchParams({round: String(a.round), ...(a.wallet ? {wallet: String(a.wallet)} : {})})));
}
/** GET /calls/sealed[?round=N&wallet=0x…] on the worker: the same read, passed through from the site. */
export async function sealedRoute(url, fetcher = (...x) => globalThis.fetch(...x)) {
  const q = new URLSearchParams(), round = url.searchParams.get('round'), wallet = url.searchParams.get('wallet');
  if (round != null) q.set('round', round); if (wallet) q.set('wallet', wallet);
  const r = await fetcher(`${SITE}/calls/sealed${q.size ? '?' + q : ''}`, {signal: AbortSignal.timeout(20000)});
  return new Response(await r.text(), {status: r.status, headers: {'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*'}});
}
