// A JazzCat's autoportfolio (KB 12-03: "registration routing for holders instead of managing through the City"). The
// holder runs their own Zolva agent from their own Zolva account and wallet; the City ties it to their Cat and shows it.
// Zolva publishes no owner wallet, so the tie proves both sides:
//   1. the agent's owner renames it on zolvaagent.app to include the code the City gives ("JazzCat #N njc-xxxxxx");
//      only its owner can rename it;
//   2. the Cat's current holder signs the tie (personal_sign, an EIP-7702 account, or EIP-1271).
// The tie follows the ownership epoch: a sale voids it. The City holds no Zolva key and runs nothing on Zolva.
import {signedBy} from './legs.mjs';

const API = 'https://zolvaagent.app/api/public/v1';
const ID = /^[0-9a-f-]{36}$/, ADDR = /^0x[0-9a-f]{40}$/i;
const lower = a => String(a || '').toLowerCase();
const fail = m => Object.assign(Error(m), {code: 400});
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
export async function zolvaCode({cat, agentId, holder, epoch}) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${cat}|${agentId}|${lower(holder)}|${epoch}`));
  return 'njc-' + hex(d).slice(0, 6);
}
export const zolvaMessage = ({cat, agentId, code, epoch, holder, at}) => ['New Jazz City: tie a Zolva agent to a JazzCat', `JazzCat: ${cat}`,
  `Zolva agent: ${agentId} (renamed to include ${code})`, `Ownership epoch: ${epoch}`, `Holder: ${lower(holder)}`, `At: ${at}`].join('\n');

async function zolvaAgent(id, fetcher) {
  const r = await fetcher(`${API}/agents/${id}`, {headers: {accept: 'application/json', 'user-agent': 'NewJazzCity/1'}});
  if (r.status === 404) return null;
  if (!r.ok) throw Error('Zolva did not answer right now; try again in a minute.');
  const j = await r.json(); return j.agent || j;
}
const summary = a => a && ({id: a.id, name: a.userText?.name ?? a.name, strategy: a.strategyName ?? a.strategy, markets: a.markets, paper: a.paper,
  status: a.status, returnPct: a.returnPct, holdingReturnPct: a.holdingReturnPct, vsHoldingPts: a.vsHoldingPts, maxDrawdownPct: a.maxDrawdownPct,
  trades: a.trades, hoursRun: a.hoursRun, howItTrades: a.howItTrades, url: a.url || `https://zolvaagent.app/agents/${a.id}`});

/** facts: {cat, owner, epoch} from the City's live read of the Cat. Without a signature, returns the code and the text to sign. */
export async function bindZolva(a, facts, {fetcher = fetch, now = Date.now(), verify = (acct, msg, sig) => signedBy('rh', acct, msg, sig)} = {}) {
  const agentId = lower(a?.agentId);
  if (!ID.test(agentId)) throw fail('agentId is your Zolva agent id (from its page on zolvaagent.app/agents/<id>)');
  if (!ADDR.test(facts?.owner || '')) throw fail('This Cat\'s holder could not be read; try again shortly.');
  const code = await zolvaCode({cat: facts.cat, agentId, holder: facts.owner, epoch: facts.epoch});
  const at = a.at == null ? now : Number(a.at);
  if (!Number.isSafeInteger(at) || at > now + 60_000 || now - at > 30 * 60_000) throw fail('at is the time you were given to sign, within the last 30 minutes');
  const message = zolvaMessage({cat: facts.cat, agentId, code, epoch: facts.epoch, holder: facts.owner, at});
  if (!a.holderSignature) return {code, sign: message, at,
    next: `1) On zolvaagent.app, rename your agent so its name includes "JazzCat #${facts.cat} ${code}". 2) Sign "sign" with the wallet that holds JazzCat #${facts.cat}. 3) Call again with agentId, at=${at} and holderSignature.`};
  const agent = await zolvaAgent(agentId, fetcher);
  if (!agent) throw fail('That Zolva agent is not public. Publish it on Zolva (after 24 paper hours) so the City can read it.');
  if (!String(agent.userText?.name ?? agent.name ?? '').includes(code)) throw fail(`Rename the agent on Zolva to include "JazzCat #${facts.cat} ${code}" first; its name is "${agent.userText?.name ?? agent.name}".`);
  if (!await verify(facts.owner, message, a.holderSignature)) throw fail('holderSignature is not from this Cat\'s current holder.');
  return {row: {cat: Number(facts.cat), agent_id: agentId, epoch: String(facts.epoch), holder: lower(facts.owner), at, message, holder_sig: a.holderSignature}};
}

export async function catZolva(facts, {row = null, fetcher = fetch} = {}) {
  const base = {schema: 'njc-cat-zolva/v1', cat: Number(facts.cat), holder: lower(facts.owner), ownershipEpoch: String(facts.epoch),
    note: 'Paper results are simulated. Past results do not predict future results. Not investment advice.'};
  if (!row) return {...base, autoportfolio: null, next: 'The holder ties their own Zolva agent to this Cat with cat_zolva action "bind".'};
  if (String(row.epoch) !== String(facts.epoch) || lower(row.holder) !== lower(facts.owner))
    return {...base, autoportfolio: null, stale: {agentId: row.agent_id, reason: 'The Cat changed hands since this tie; the new holder ties their own.'}};
  const agent = await zolvaAgent(row.agent_id, fetcher).catch(() => null);
  return {...base, autoportfolio: summary(agent) || {id: row.agent_id, unavailable: 'Zolva did not return this agent right now.'}, tiedAt: Number(row.at)};
}

export const ZOLVA_SQL = `CREATE TABLE IF NOT EXISTS njc_cat_zolva(cat INTEGER PRIMARY KEY, agent_id TEXT NOT NULL, epoch TEXT NOT NULL,
  holder TEXT NOT NULL, at INTEGER NOT NULL, message TEXT NOT NULL, holder_sig TEXT NOT NULL)`;
export async function loadZolva(db, cat) {
  if (!db) return null;
  try { return await db.prepare('SELECT cat,agent_id,epoch,holder,at FROM njc_cat_zolva WHERE cat=?').bind(Number(cat)).first(); } catch { return null; }
}
export async function saveZolva(db, row) {
  if (!db) throw Error('The City could not store the tie right now; try again shortly.');
  await db.prepare(ZOLVA_SQL).run();
  await db.prepare(`INSERT INTO njc_cat_zolva(cat,agent_id,epoch,holder,at,message,holder_sig) VALUES (?,?,?,?,?,?,?)
   ON CONFLICT(cat) DO UPDATE SET agent_id=excluded.agent_id,epoch=excluded.epoch,holder=excluded.holder,at=excluded.at,message=excluded.message,holder_sig=excluded.holder_sig`)
    .bind(row.cat, row.agent_id, row.epoch, row.holder, row.at, row.message, row.holder_sig).run();
}

const CAT_ID = {type: 'integer', minimum: 1, maximum: 5678};
export const CAT_ZOLVA_TOOL = {name: 'cat_zolva', title: 'A JazzCat\'s autoportfolio: its holder\'s own Zolva trading agent',
  description: 'Free. "read": the Zolva trading agent tied to this JazzCat and its live record (return, versus holding, drawdown, trades). "bind": the Cat\'s holder ties their own Zolva agent to the Cat: call once for a code and the text to sign, rename the agent on Zolva to include the code, sign with the wallet that holds the Cat, then call again. The tie ends if the Cat changes hands. Paper results are simulated, not investment advice.',
  inputSchema: {type: 'object', additionalProperties: false, required: ['action', 'cat'], properties: {
    action: {type: 'string', enum: ['read', 'bind']}, cat: CAT_ID,
    agentId: {type: 'string', description: 'your Zolva agent id'}, at: {type: 'integer'}, holderSignature: {type: 'string'}}}};
