// bull_release (plan 11-27 "Cats enter the City" P1-8, Bull Square): the step that pays out of a Bull agreement on Robinhood
// Chain: a City Job's USDG into the Cat's own wallet, or any Bull deal into its payee. Plans only; nothing is sent.
//
// Bull often settles a deal itself (its relayer 0x5857… released agreements #1 and #2 and refunded others); this covers the
// deals it hasn't. Once every condition is met, ANYONE can send release(id) and the pay goes to the payee the agreement already
// names, so the release is a plain transaction any wallet can send. This module never trusts a returned `to`: it builds every
// transaction itself on the pinned agreements contract, reads the agreement's status from the chain, and simulates the release
// with a mainnet eth_call (a revert means not ready yet; Bull's own list of conditions says what is still open). An attest the
// payer or arbiter owes is built the same way and, when the attester is a JazzCat's own wallet, wrapped in the wallet's
// execute() for its holder to send. After expiry with the pay still held, the refund step (anyone can send it; the payer gets
// the money back). $JAZZ City Jobs are in qHooks escrow instead: their release is qHooks' own agreement_release.
import {BULL_API} from './bull-deal.mjs';
import {REGISTRY, createAccountCalldata} from './cat-trade.mjs';

// Bull's agreements contracts on Robinhood Chain, newest first. Agreement ids start again at 1 on each one, so an id alone can
// name several deals: the caller names the contract (a City Job shows its agreement contract), or the id must be on exactly one.
// v5 0x68EA…78Ed: GET bull.family/api/v1/trust, read 11-30 (previous: v4). v4 0x7AB5…3DA6: agreements/contract, read 11-27.
// 0x84C6…3999: Bull's API answer for agreements #1–#12, read 11-30. Each has release, refund, attest and agreements(id) in its code.
export const BULL_RH_AGREEMENTS = ['0x68ea365b103f98392b1e5be9f38d4ad47b5178ed', '0x7ab58faae65efcf0037635382caa546eac233da6', '0x84c6d5daf99bc65ed3a1d26ca88ffa834d143999'];
export const BULL_AGREEMENTS_RH = BULL_RH_AGREEMENTS[0];
export const SEL = {release: '0x37bdc99b', refund: '0x278ecde1', attest: '0xa3bb24cc', status: '0xd5a7420d', execute: '0x51945447'};
// release(uint256), refund(uint256), attest(uint256,uint256): checked against Bull's live transactions on Robinhood Chain (11-27);
// 0xd5a7420d is the agreement read city.mjs settles jobs from: word 5 is the status.
export const STATUS = {1: 'held', 2: 'released', 3: 'refunded'};
const ADDR = /^0x[0-9a-f]{40}$/, low = a => String(a || '').toLowerCase();
const word = v => BigInt(v).toString(16).padStart(64, '0');
const fail = (m, status = 400) => Object.assign(new Error(m), {status});

export const BULL_RELEASE_TOOL = {name: 'bull_release', title: 'Get paid out of a Timotheia (formerly Bull) agreement: the release step (or the attest it waits on, or the refund)',
  description: 'Free, plans only. For a Timotheia (formerly Bull) agreement on Robinhood Chain (a City Job paid in USDG, or any Timotheia deal): reads it on chain and from Timotheia, and returns the next step. Ready: release(id), a transaction ANY wallet can send; the pay goes to the payee the agreement names (a JazzCat\'s own wallet when a Cat did the job). Waiting on an attest: the attest step for the payer or arbiter, wrapped in the Cat wallet\'s execute() when the attester is a JazzCat (pass cat). Expired and still held: the refund step (the payer gets the money back). Every transaction is built by Jazz.Bot on Timotheia\'s pinned agreements contract and the release is simulated on chain first. Timotheia often releases deals itself; this covers the ones it hasn\'t. $JAZZ City Jobs are in qHooks escrow: use qHooks\' agreement_release.',
  inputSchema: {type: 'object', required: ['id'], additionalProperties: false, properties: {
    id: {type: ['string', 'integer'], description: 'the Timotheia agreement id on Robinhood Chain (a City Job shows it as its agreement)'},
    contract: {type: 'string', description: 'optional: the Timotheia agreements contract the deal is on (a City Job shows it). Ids start again on each of Timotheia\'s contracts; without it the id must be on exactly one.'},
    cat: {type: 'integer', minimum: 1, maximum: 5678, description: 'optional: the JazzCat that is the attester (its holder sends the attest through the Cat\'s wallet)'}}},
  annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true}};

// execute(address to, uint256 value, bytes data, uint8 operation) on a Tokenbound v3 account, operation 0 (call)
export function executeData(to, data, value = 0n) {
  const body = String(data).replace(/^0x/, ''), len = body.length / 2;
  return SEL.execute + word(BigInt(to)) + word(value) + word(0x80) + word(0) + word(len) + body.padEnd(Math.ceil(len / 32) * 64, '0');
}
export const releaseTx = (id, contract = BULL_AGREEMENTS_RH) => ({chainId: 4663, to: contract, value: '0', data: SEL.release + word(id)});
export const refundTx = (id, contract = BULL_AGREEMENTS_RH) => ({chainId: 4663, to: contract, value: '0', data: SEL.refund + word(id)});
export const attestData = (id, index) => SEL.attest + word(id) + word(index);
export const statusOf = raw => typeof raw === 'string' && raw.length >= 2 + 64 * 6 ? Number(BigInt('0x' + raw.slice(2 + 64 * 5, 2 + 64 * 6))) : null;

// deps: {fetch, rpc(calls) -> results (null for a revert), catWallet(n), catHolder(n), now}
export async function bullRelease(args = {}, {fetch: f = globalThis.fetch, rpc, catWallet, catHolder, now = Date.now()} = {}) {
  const id = String(args.id ?? '').trim();
  if (!/^[1-9]\d{0,15}$/.test(id)) throw fail('id is the Bull agreement id on Robinhood Chain (a whole number).');
  const cat = args.cat == null ? null : Number(args.cat);
  if (cat !== null && !(Number.isInteger(cat) && cat >= 1 && cat <= 5678)) throw fail('cat, when given, is a JazzCat number from 1 to 5678.');
  const asked = args.contract == null || args.contract === '' ? null : low(String(args.contract).trim());
  if (asked !== null && !BULL_RH_AGREEMENTS.includes(asked)) throw fail(`contract, when given, is one of Bull's agreements contracts on Robinhood Chain: ${BULL_RH_AGREEMENTS.join(', ')}.`);
  const tried = asked ? [asked] : BULL_RH_AGREEMENTS;
  const raws = await rpc(tried.map(c => ['eth_call', [{to: c, data: SEL.status + word(id)}, 'latest']]));
  const found = tried.map((c, i) => ({contract: c, st: statusOf(raws[i])})).filter(x => x.st !== null && x.st !== 0);
  if (!found.length) throw fail(asked ? `Bull agreement #${id} isn't on Bull's agreements contract ${asked} on Robinhood Chain.`
    : `Bull agreement #${id} isn't on any of Bull's agreements contracts on Robinhood Chain (${BULL_RH_AGREEMENTS.join(', ')}).`, 404);
  if (found.length > 1) throw fail(`Bull agreement #${id} is on ${found.length} of Bull's agreements contracts (${found.map(x => `${x.contract}: ${STATUS[x.st] || `status ${x.st}`}`).join('; ')}). Ids start again on each contract, so send contract too (a City Job shows its agreement contract).`, 409);
  const {contract, st} = found[0];
  const bull = await f(`${BULL_API}/agreements/${id}?chain=robinhood&contract=${contract}`, {headers: {accept: 'application/json', 'user-agent': 'newjazzcity-bull-release/1'}, signal: AbortSignal.timeout(15000)})
    .then(r => r.ok ? r.json() : null).catch(() => null);
  if (bull && low(bull.contract || bull.agreement) && low(bull.contract || bull.agreement) !== contract) throw fail('Bull answered for a different agreements contract; nothing to sign.', 502);
  const base = {schema: 'njc-bull-release/v1', chain: 'Robinhood Chain', chainId: 4663, id, contract, status: STATUS[st] || `status ${st}`,
    payer: bull?.payer ? low(bull.payer) : null, payee: bull?.payee ? low(bull.payee) : null, amount: bull?.amount ?? null, asset: bull?.symbol ?? null,
    expiresAt: bull?.expiresAt ? new Date(Number(bull.expiresAt) * 1000).toISOString() : null, page: bull?.page || `https://www.bull.family/agreement/${id}`,
    conditions: Array.isArray(bull?.conditions) ? bull.conditions.map(c => ({index: c.index, type: c.type, met: !!c.met, by: ADDR.test(low(c.target)) ? low(c.target) : null})) : null,
    custody: false, execution: false,
    note: 'Timotheia (formerly Bull) often releases a deal itself; this step is for the ones it hasn\'t. Every transaction here is built by Jazz.Bot on Timotheia\'s agreements contract; send it from your own wallet.'};
  if (st === 2) return {...base, next: 'done', line: `Timotheia agreement #${id} is already released: the payee has the pay.`,
    ...(contract === BULL_RH_AGREEMENTS[0] ? {owedNote: `Timotheia's v5 contract sends the pay on release; if that send failed it holds it for the payee as owed (an Owed event on ${contract}), and the payee claims it there.`} : {})};
  if (st === 3) return {...base, next: 'done', line: `Timotheia agreement #${id} was refunded to the payer.`};
  if (st !== 1) return {...base, next: 'unknown', line: `Timotheia agreement #${id} has status ${st}; nothing to send.`};
  // Held. Ready to release? Simulate it on chain: a revert means a condition is still open.
  const rel = releaseTx(id, contract), expired = bull?.expiresAt ? now / 1000 > Number(bull.expiresAt) : false;
  const [sim] = await rpc([['eth_call', [{to: rel.to, data: rel.data}, 'latest']]]);
  if (sim !== null && sim !== undefined) return {...base, next: 'release', ready: true, transaction: rel, sendFrom: 'any wallet (release is permissionless); the pay goes to the payee',
    line: `Ready: send release(${id}) to ${contract}. It pays ${base.amount ?? 'the amount'} ${base.asset ?? ''} to ${base.payee ?? 'the payee'}.`.replace(/\s+\./, '.')};
  // Codex #236: without Bull's expiry (its API down) the refund is still tried on chain; refund(id) reverts until it's allowed.
  if (expired || !bull?.expiresAt) { const ref = refundTx(id, contract); const [rs] = await rpc([['eth_call', [{to: ref.to, data: ref.data}, 'latest']]]);
    if (rs !== null && rs !== undefined) return {...base, next: 'refund', ready: false, refund: ref, sendFrom: 'any wallet; the payer gets the money back',
      line: `Agreement #${id} expired with its conditions unmet: the refund step returns the pay to the payer.`}; }
  // Waiting: the attests still owed, built here; a Cat attester's step goes through its wallet's execute(), sent by its holder.
  const attests = [];
  const catW = cat !== null && catWallet ? low(await catWallet(String(cat)).catch(() => null)) : null, holder = catW && catHolder ? low(await catHolder(String(cat)).catch(() => null)) : null;
  for (const c of base.conditions || []) {
    if (c.met || c.type !== 'attest' || !c.by) continue;
    const data = attestData(id, c.index), mine = catW && c.by === catW;
    if (mine) {
      // Codex #236: a Cat wallet that was never used has no code, and execute() to it would do nothing; create it first (the
      // registry's permissionless createAccount, as cat_trade does), in the same ordered steps.
      const [code] = await rpc([['eth_getCode', [catW, 'latest']]]), deploy = !code || code === '0x';
      const steps = [...(deploy ? [{chainId: 4663, from: holder || undefined, to: REGISTRY, value: '0', data: createAccountCalldata(cat), purpose: 'create the Cat\'s wallet (it has never been used)'}] : []),
        {chainId: 4663, from: holder || undefined, to: catW, value: '0', data: executeData(contract, data), purpose: 'the Cat\'s wallet attests'}];
      attests.push({index: c.index, by: c.by, cat, sendFrom: holder || 'the Cat\'s holder', transaction: steps.at(-1), steps, walletCreatedHere: deploy,
        note: `JazzCat #${cat}'s wallet attests through execute(); its holder sends ${deploy ? 'both steps, in order' : 'it'}.`});
    } else attests.push({index: c.index, by: c.by, sendFrom: c.by, transaction: {chainId: 4663, from: c.by, to: contract, value: '0', data}});
  }
  const open = (base.conditions || []).filter(c => !c.met);
  return {...base, next: attests.length ? 'attest' : 'wait', ready: false, attests,
    line: attests.length ? `Not ready: ${attests.length} attest${attests.length > 1 ? 's' : ''} owed (${attests.map(a => a.by).join(', ')}). After that, anyone can release.`
      : open.length ? `Not ready: waiting on ${open.map(c => c.type).join(', ')}${expired ? '' : base.expiresAt ? `; it expires ${base.expiresAt}` : ''}.` : 'Not ready yet: the release simulation reverted; ask again shortly.'};
}
export const bullReleaseLine = () => `- bull_release({id, contract?, cat?}): the next step on a Timotheia agreement on Robinhood Chain: release(id) when it's ready (any wallet can send it; the pay goes to the payee, a Cat's own wallet for a City Job), the attest it waits on (wrapped for a Cat's holder), or the refund after expiry. Built on Timotheia's pinned agreements contract and simulated first.`;
