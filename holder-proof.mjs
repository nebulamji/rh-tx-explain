// Holder proof without wallet verification (JWP 12-06: holders like GZ won't connect or sign anything to prove their Cats).
// A member sends an exact tiny amount of ETH FROM their wallet TO the same wallet on Robinhood Chain: nothing connects,
// nothing is signed on any site, no approval is given, and the money never leaves their wallet. The amount is unique to
// the name they claim (a Telegram or Discord username), so one person's proof can't be reused for another name.
// GET /v1/proof?name=@gz             → the exact amount to send to yourself
// GET /v1/proof?name=@gz&tx=0x…      → checks the transaction (a self-send of exactly that amount, recent, confirmed) and
//                                      reads what that wallet holds now: JazzCats and $JAZZ. Reads only; moves nothing.
export const PROOF_BASE_WEI = 10n ** 13n;        // 0.00001 ETH: holders with little ETH can still do it
export const PROOF_STEP_WEI = 10n ** 9n;         // codes step in 1 gwei, so wallets show them in full
export const PROOF_CODES = 100_000n;             // 0.00001 to 0.00011 ETH
export const PROOF_MAX_AGE_S = 7 * 86400;
const JAZZCATS = '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2', JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc';
const fail = (message, status = 400) => Object.assign(new Error(message), {status});

/// The claimed name, normalized: a Telegram @username or a Discord username (lowercase letters, digits, _ and .).
export function normName(n) {
  const s = String(n ?? '').trim().replace(/^@/, '').toLowerCase();
  if (!/^[a-z0-9_.]{2,32}$/.test(s)) throw fail('name is your Telegram @username or Discord username.');
  return s;
}
async function code(name) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('njc-holder-proof-v1:' + name)));
  return d.slice(0, 8).reduce((a, b) => (a << 8n) | BigInt(b), 0n) % PROOF_CODES;
}
/// The exact amount, in wei and as ETH text, a name sends to itself.
export async function proofAmount(name) {
  const wei = PROOF_BASE_WEI + (await code(name)) * PROOF_STEP_WEI;
  const whole = wei / 10n ** 18n, frac = (wei % 10n ** 18n).toString().padStart(18, '0').replace(/0+$/, '');
  return {wei, eth: `${whole}.${frac}`};
}

/// rpc(calls) → results, the City's chain reader (keyed nodes first). now in seconds.
export async function holderProof({name, tx}, {rpc, now = Math.floor(Date.now() / 1000)}) {
  const who = normName(name), amount = await proofAmount(who);
  const how = {send: `${amount.eth} ETH`, from: 'your wallet', to: 'the same wallet (yourself)', chain: 'Robinhood Chain',
    then: 'paste the transaction hash or link here', note: 'Nothing connects and nothing is signed on any site. The ETH goes to yourself, so it never leaves your wallet; only a fraction of a cent of gas is spent.'};
  if (tx == null || tx === '') return {schema: 'njc-holder-proof/v1', name: '@' + who, amount: amount.eth, how};
  const hash = String(tx).match(/0x[0-9a-fA-F]{64}/)?.[0];
  if (!hash) throw fail('tx is the transaction hash (0x + 64 characters) or its explorer link.');
  const [t, r] = await rpc([['eth_getTransactionByHash', [hash]], ['eth_getTransactionReceipt', [hash]]]);
  if (!t || !r) throw fail('That transaction is not on Robinhood Chain yet. If you just sent it, wait a few seconds and try again.', 404);
  const from = String(t.from || '').toLowerCase(), to = String(t.to || '').toLowerCase();
  const problems = [];
  if (r.status !== '0x1') problems.push('the transaction failed');
  if (!from || from !== to) problems.push('it was not sent from a wallet to itself');
  if (BigInt(t.value || '0x0') !== amount.wei) problems.push(`the amount is not ${amount.eth} ETH, the amount for @${who}`);
  if (t.input && t.input !== '0x') problems.push('it carries data; send plain ETH');
  const [block] = await rpc([['eth_getBlockByNumber', [r.blockNumber, false]]]);
  const at = block ? Number(BigInt(block.timestamp)) : null;
  if (at != null && now - at > PROOF_MAX_AGE_S) problems.push('it is older than 7 days; send a fresh one');
  if (problems.length) return {schema: 'njc-holder-proof/v1', name: '@' + who, ok: false, why: problems.join('; ') + '.', amount: amount.eth, how};
  const pad = '0x70a08231' + from.slice(2).padStart(64, '0');
  const [cats, jazz] = await rpc([['eth_call', [{to: JAZZCATS, data: pad}, 'latest']], ['eth_call', [{to: JAZZ, data: pad}, 'latest']]]);
  const nCats = cats && cats !== '0x' ? Number(BigInt(cats)) : null, nJazz = jazz && jazz !== '0x' ? Number(BigInt(jazz) / 10n ** 18n) : null;
  return {schema: 'njc-holder-proof/v1', name: '@' + who, ok: true, wallet: from, tx: hash, provedAt: at ? new Date(at * 1000).toISOString() : null,
    holds: {jazzCats: nCats, jazz: nJazz, readAt: new Date(now * 1000).toISOString()},
    says: `@${who} controls ${from} (sent ${amount.eth} ETH to itself). It holds ${nCats ?? '?'} JazzCat${nCats === 1 ? '' : 's'} and ${nJazz == null ? '?' : nJazz.toLocaleString('en-US')} $JAZZ right now.`,
    note: 'Holdings are read live each time this is opened. A proof shows the wallet, not that the name owns it anywhere else.'};
}
