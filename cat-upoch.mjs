// cat_upoch (KB 12-03: "the City gives Cats work"). A holder with 15 JazzCats put their own agent on Upoch by
// themselves. Upoch (upoch.tech) records an agent's checkpoints on Robinhood Chain and lets its owner recover it.
// This ties one of a holder's Upoch agents to one of their Cats:
//   read: cat_upoch({cat}) lists the Upoch agents the Cat's current holder owns, and the one the holder tied to this Cat.
//         Until the holder ties one, those agents are the holder's, never "this Cat's".
//   tie:  cat_bind_upoch({cat, workflow}) returns the text to sign. The current holder signs it (personal_sign, an EIP-7702
//         account, or EIP-1271), the City reads on chain that the Upoch agent's owner is that holder, and stores the tie.
// A tie follows the ownership epoch: a sale or buy-back voids it, and so does handing the Upoch agent to another owner.
// The City holds no Upoch key and runs nothing on Upoch: checkpoints, rules, guardians and recovery stay the owner's.
import {sel, encode} from './montra.mjs';
import {UPOCH} from './upoch.mjs';
import {signedBy} from './legs.mjs';

export const GUIDE = 'https://newjazzcity.pages.dev/upoch/';
export const MAX_SCAN = 400;              // newest workflows read per call (24 exist on 12-03)
const WINDOW_MS = 15 * 60 * 1000;         // a signature is good for 15 minutes after its "At"
const lower = a => String(a || '').toLowerCase();
const isAddr = a => /^0x[0-9a-f]{40}$/i.test(String(a || ''));
const call = (sig, types, values) => ['eth_call', [{to: UPOCH, data: '0x' + sel(sig) + encode({tuple: types}, values)}, 'latest']];
const words = hex => typeof hex === 'string' && /^0x(?:[0-9a-f]{64})+$/i.test(hex) ? hex.slice(2).toLowerCase().match(/.{64}/g) : null;
const num = w => Number(BigInt('0x' + w));
const addr = w => '0x' + w.slice(24);
const fail = m => Object.assign(Error(m), {code: 400});

function decodeWorkflow(raw) {
  const w = words(raw);
  if (!w || w.length < 16 || num(w[0]) !== 32) return null;
  let name = null;
  try {
    const at = 1 + num(w[14]) / 32, len = num(w[at]);
    const hex = w.slice(at + 1).join('').slice(0, len * 2);
    const uri = new TextDecoder().decode(Uint8Array.from(hex.match(/../g) || [], b => parseInt(b, 16)));
    const m = /^data:application\/json;base64,(.+)$/.exec(uri);
    if (m) name = String(JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(m[1]), c => c.charCodeAt(0)))).name || '').slice(0, 60) || null;
  } catch {}
  return {owner: addr(w[1]), pendingOwner: num(w[2].slice(24)) ? addr(w[2]) : null, paused: num(w[3]) === 1,
    checkpoints: num(w[10]), timelockSeconds: num(w[7]), name};
}

// 12-09 (feature audit: cat_upoch failed 2 of 2 with "Rate limit exceeded" once Upoch passed 40 agents; 50 on 12-09): the City's
// keyed relay takes a batch of 1 to 40 calls. A bigger batch was refused there (and rested it), so every read fell to the free
// nodes, which rate-limit Cloudflare. Reads now go in batches of at most BATCH calls, one after another, and each answer is
// put back at its own position, so a short answer can never shift a workflow onto another id.
// Review f1dfa05: a reply the node never sent is not "no such agent" (that would read as "the holder no longer owns it"),
// so a missing reply fails the read; a reverted call (null) is the call's own answer. The batches share one deadline, so
// the whole read ends well inside an MCP client's minute.
export const BATCH = 40, READ_MS = 30_000;
const incomplete = () => Error('Upoch\'s read on Robinhood Chain came back incomplete; try again shortly.');
async function inBatches(rpc, calls, deadline, now) {
  const out = new Array(calls.length).fill(null);
  for (let i = 0; i < calls.length; i += BATCH) {
    if (now() > deadline) throw Error('Upoch\'s read on Robinhood Chain is slow right now; try again shortly.');
    const got = await rpc(calls.slice(i, i + BATCH));
    for (let k = 0; k < Math.min(BATCH, calls.length - i); k++) { if (got?.[k] === undefined) throw incomplete(); out[i + k] = got[k]; }
  }
  return out;
}

const countOf = raw => { const w = words(raw); return w ? num(w[0]) : null; };
const listLen = raw => { const w = words(raw); return w && w.length >= 2 ? num(w[1]) : null; };

/** Every Upoch agent (workflow) owned by `owner` (one address or a list), newest first, with what the chain shows about its seatbelt. */
export async function upochAgentsOf(owner, rpc, {now = Date.now} = {}) {
  const owners = new Set([].concat(owner).filter(isAddr).map(lower)), deadline = now() + READ_MS;
  const [rawCount] = await rpc([call('workflowCount()', [], [])]);
  const count = countOf(rawCount);
  if (count == null) throw Error('Upoch did not answer on Robinhood Chain; try again shortly.');
  const ids = [];
  for (let id = count; id >= 1 && ids.length < MAX_SCAN; id--) ids.push(id);
  const raws = ids.length ? await inBatches(rpc, ids.map(id => call('getWorkflow(uint256)', ['uint'], [id])), deadline, now) : [];
  const mine = ids.map((id, i) => ({id, wf: decodeWorkflow(raws[i])})).filter(x => x.wf && owners.has(lower(x.wf.owner)));
  if (!mine.length) return [];
  const extra = await inBatches(rpc, mine.flatMap(({id}) => [call('getGuardians(uint256)', ['uint'], [id]), call('rollbackCount(uint256)', ['uint'], [id])]), deadline, now);
  return mine.map(({id, wf}, i) => describe(id, wf, listLen(extra[2 * i]), countOf(extra[2 * i + 1])));
}

function describe(id, wf, guardians, rollbacks) {
  return {workflow: id, name: wf.name, owner: wf.owner, paused: wf.paused, checkpoints: wf.checkpoints, guardians, rollbacks,
    page: `https://upoch.tech/app/agents/${id}`,
    seatbelt: {
      registered: true,
      checkpoint: wf.checkpoints > 0,
      rollback: rollbacks > 0,
      guardian: guardians > 0,
      rulesAndBlockedPayment: 'kept by the owner\'s Upoch Guard, off chain: Upoch\'s agent page shows them',
    },
    ownerSteps: [
      ...(guardians > 0 ? [] : ['Add a guardian: a second wallet you control (Upoch "protect", on your agent\'s Upoch page or in your own terminal).']),
      ...(rollbacks > 0 ? [] : ['Show one rollback to a good checkpoint (your agent, through Upoch Guard).']),
      'Set payment rules so the agent pays only wallets you approve ("upoch rules", in your own terminal).',
    ]};
}

export function upochMessage({cat, workflow, epoch, holder, at}) {
  return ['New Jazz City: tie an Upoch agent to a JazzCat', `JazzCat: ${cat}`, `Upoch agent: ${workflow} (Robinhood Chain, ${UPOCH})`,
    `Ownership epoch: ${epoch}`, `Holder: ${lower(holder)}`, `At: ${at}`].join('\n');
}

/** facts: {cat, owner, epoch} from the City's live read of the Cat. Without a signature, returns the text to sign. */
export async function bindUpoch(args, facts, {rpc, now = Date.now(), verify = (account, message, signature) => signedBy('rh', account, message, signature)} = {}) {
  const workflow = Number(args?.workflow);
  if (!Number.isSafeInteger(workflow) || workflow < 1) throw fail('workflow is the Upoch agent number, as on upoch.tech/app/agents/<number>.');
  if (!isAddr(facts?.owner)) throw fail('This Cat\'s holder could not be read; try again shortly.');
  const [raw] = await rpc([call('getWorkflow(uint256)', ['uint'], [workflow])]);
  const wf = decodeWorkflow(raw);
  if (!wf) throw fail(`Upoch agent ${workflow} could not be read on Robinhood Chain.`);
  if (lower(wf.owner) !== lower(facts.owner))
    throw fail(`Upoch agent ${workflow} is owned by ${wf.owner}, not by this Cat's holder ${lower(facts.owner)}. Hand it to the holder's wallet on Upoch first.`);
  const at = args.at == null ? now : Number(args.at);
  if (!Number.isSafeInteger(at) || at > now + 60_000 || now - at > WINDOW_MS) throw fail('at is the time you were given to sign (milliseconds), within the last 15 minutes.');
  const message = upochMessage({cat: facts.cat, workflow, epoch: facts.epoch, holder: facts.owner, at});
  if (!args.holderSignature) return {sign: message, at, signer: 'the Cat\'s current holder (personal_sign)',
    next: `Sign "sign" with the wallet that holds JazzCat #${facts.cat}, then call again with the same workflow, at=${at} and holderSignature.`};
  if (!await verify(facts.owner, message, args.holderSignature)) throw fail('holderSignature is not from this Cat\'s current holder.');
  return {row: {cat: Number(facts.cat), workflow, epoch: String(facts.epoch), holder: lower(facts.owner), at, message, holder_sig: args.holderSignature}};
}

/** The read: the tie (valid only for the current holder and epoch, and while the holder still owns the Upoch agent),
 * plus every Upoch agent the holder owns. */
export async function catUpoch(facts, {rpc, row = null} = {}) {
  // An Upoch agent owned by the Cat's own wallet (ERC-6551) is the Cat's by construction and moves with it on a sale:
  // no tie is needed. One owned by the holder is the holder's until they tie it.
  const all = await upochAgentsOf([facts?.owner, facts?.rhWallet], rpc);
  const own = isAddr(facts?.rhWallet) ? all.filter(a => lower(a.owner) === lower(facts.rhWallet)) : [];
  const agents = all.filter(a => lower(a.owner) === lower(facts?.owner));
  let tied = null, stale = null;
  if (row) {
    const agent = agents.find(a => a.workflow === Number(row.workflow));
    if (String(row.epoch) !== String(facts.epoch) || lower(row.holder) !== lower(facts.owner))
      stale = {workflow: Number(row.workflow), reason: 'The Cat changed hands since this tie was signed; the new holder ties their own.'};
    else if (!agent) stale = {workflow: Number(row.workflow), reason: 'The holder no longer owns this Upoch agent.'};
    else tied = {...agent, tiedAt: Number(row.at)};
  }
  return {schema: 'njc-cat-upoch/v1', cat: Number(facts.cat), holder: lower(facts.owner), ownershipEpoch: String(facts.epoch),
    own, tied, ...(stale ? {stale} : {}),
    holderAgents: agents.filter(a => !tied || a.workflow !== tied.workflow),
    note: own.length ? `JazzCat #${facts.cat} owns Upoch agent ${own.map(a => a.workflow).join(', ')} through its own wallet: it moves with the Cat if it is sold.`
      : tied ? `Upoch agent ${tied.workflow} is tied to JazzCat #${facts.cat} by its holder. It ends if the Cat changes hands.`
      : agents.length ? 'These Upoch agents belong to this Cat\'s holder. None is tied to this Cat until the holder ties one (cat_bind_upoch).'
      : 'This Cat\'s holder owns no Upoch agent yet.',
    guide: GUIDE, rule: 'The City holds no Upoch key. Checkpoints, rules, guardians and recovery stay with the agent\'s owner.'};
}

export const UPOCH_SQL = `CREATE TABLE IF NOT EXISTS njc_cat_upoch(cat INTEGER PRIMARY KEY, workflow INTEGER NOT NULL, epoch TEXT NOT NULL,
  holder TEXT NOT NULL, at INTEGER NOT NULL, message TEXT NOT NULL, holder_sig TEXT NOT NULL)`;
export async function loadUpoch(db, cat) {
  if (!db) return null;
  try { return await db.prepare('SELECT cat,workflow,epoch,holder,at FROM njc_cat_upoch WHERE cat=?').bind(Number(cat)).first(); }
  catch { return null; }
}
export async function saveUpoch(db, row) {
  if (!db) throw Error('The City could not store the tie right now; try again shortly.');
  await db.prepare(UPOCH_SQL).run();
  await db.prepare(`INSERT INTO njc_cat_upoch(cat,workflow,epoch,holder,at,message,holder_sig) VALUES (?,?,?,?,?,?,?)
   ON CONFLICT(cat) DO UPDATE SET workflow=excluded.workflow,epoch=excluded.epoch,holder=excluded.holder,at=excluded.at,message=excluded.message,holder_sig=excluded.holder_sig`)
    .bind(row.cat, row.workflow, row.epoch, row.holder, row.at, row.message, row.holder_sig).run();
}

const CAT_ID = {type: 'integer', minimum: 1, maximum: 5678, description: 'JazzCat number'};
export const CAT_UPOCH_TOOLS = [
  {name: 'cat_upoch', title: "A JazzCat's Upoch agent: checkpoints, guardians and what's left to guard it",
    description: 'Free. For any JazzCat: the Upoch agents its current holder owns on Robinhood Chain, the one the holder tied to this Cat (if any), and for each what the chain shows (checkpoints, guardians, rollbacks) plus the steps only the owner can take. Upoch records an agent\'s checkpoints so it can recover after a crash or a bad instruction. Guide: ' + GUIDE,
    inputSchema: {type: 'object', required: ['cat'], properties: {cat: CAT_ID}, additionalProperties: false}},
  {name: 'cat_bind_upoch', title: 'Tie an Upoch agent to a JazzCat',
    description: "Free. The Cat's current holder ties one Upoch agent they own to this Cat. Call once for the text to sign; sign it with the wallet that holds the Cat; call again with at and holderSignature. The City checks on chain that the holder owns that Upoch agent. The tie ends if the Cat changes hands.",
    inputSchema: {type: 'object', required: ['cat', 'workflow'], properties: {cat: CAT_ID, workflow: {type: 'integer', minimum: 1, description: 'Upoch agent number (upoch.tech/app/agents/<number>)'},
      at: {type: 'integer'}, holderSignature: {type: 'string'}}, additionalProperties: false}},
];
