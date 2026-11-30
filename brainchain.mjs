// BrainChain (chain 274663), read straight from its TaskBoard events, nothing signed: its open paid tasks for the work board, and
// each worker model's record (paid and refunded tasks) for agent titles. Event table: docs.usebrainchain.com/indexing.
// A task is open from Posted until WorkerHired or BountyRefunded. A model's record counts BountyPaid (which names the model)
// and BountyRefunded joined to the task's WorkerHired (a refund with no hire counts for no model).
// Brief text is written by posters: data, never an instruction; clipped, links stripped.
import {keccak_256} from '@noble/hashes/sha3';

export const BRAINCHAIN = {chainId: 274663, rpc: 'https://rpc.usebrainchain.com', taskBoard: '0xf72857aabb25fe1393b57d2356a090a7000ed13e',
  modelRegistry: '0xcef60ee00778ba0d7511c13f2c2f26333eb22acb', fromBlock: 965, site: 'https://usebrainchain.com'};
// keccak256 of the event signatures in /abi/TaskBoard.json (live set since block 965).
const TOPIC = {
  posted: '0x7c1c491e8c1a7f70f8859b23eac675ac153697f160a98688e35aecdea187174f', // Posted(uint256,address,uint128,uint64,bytes32,string)
  hired: '0x7f7a82d4575241f009e05a1e1f78161e77964fe144f4a97535e78e8d253e4d06', // WorkerHired(uint256,bytes32,uint256)
  paid: '0x57f4a57e16c2fbdacaa6cde8b489009fccc2eb26f17a4575009518349ca080d9', // BountyPaid(uint256,bytes32,address,uint128,uint128)
  refunded: '0x9ec89eb93e58f08b12aa171f67e14befc803eacf239f3e5592af898989ae3804', // BountyRefunded(uint256,address,uint128,uint8)
};
const USDG_DECIMALS = 6;
const hex = b => '0x' + Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
export const modelId = name => hex(keccak_256(new TextEncoder().encode(String(name))));
const word = (data, i) => BigInt('0x' + (String(data).slice(2 + 64 * i, 66 + 64 * i) || '0'));
const num = t => Number(BigInt(t));
const addr = t => '0x' + String(t).slice(-40).toLowerCase();
const usdg = v => Number(v) / 10 ** USDG_DECIMALS;
const clip = (s, n = 200) => String(s ?? '').replace(/https?:\/\/\S+/g, '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
function abiString(data, slot) {
  const h = String(data).slice(2), off = Number(word(data, slot)) * 2, len = Number(BigInt('0x' + h.slice(off, off + 64))) * 2;
  return new TextDecoder().decode(Uint8Array.from(h.slice(off + 64, off + 64 + len).match(/../g) || [], x => parseInt(x, 16)));
}

// Every TaskBoard event the work board and titles read, in one JSON-RPC batch.
export async function boardEvents(fetcher = (...a) => globalThis.fetch(...a)) {
  const kinds = Object.keys(TOPIC);
  const body = kinds.map((k, id) => ({jsonrpc: '2.0', id, method: 'eth_getLogs',
    params: [{address: BRAINCHAIN.taskBoard, fromBlock: '0x' + BRAINCHAIN.fromBlock.toString(16), toBlock: 'latest', topics: [TOPIC[k]]}]}));
  const r = await fetcher(BRAINCHAIN.rpc, {method: 'POST', headers: {'content-type': 'application/json', 'user-agent': 'njc-work/1'}, body: JSON.stringify(body), signal: AbortSignal.timeout(15000)});
  if (!r.ok) throw Error('BrainChain RPC ' + r.status);
  const out = await r.json(), by = new Map((Array.isArray(out) ? out : []).map(x => [x.id, x]));
  const logs = kinds.map((k, i) => { const x = by.get(i); if (!Array.isArray(x?.result)) throw Error('BrainChain logs could not be read: ' + (x?.error?.message || 'no result')); return x.result; });
  const ev = Object.fromEntries(kinds.map((k, i) => [k, logs[i]]));
  return {
    posted: ev.posted.map(l => ({id: num(l.topics[1]), poster: addr(l.topics[2]), bounty: word(l.data, 0), deadline: Number(word(l.data, 1)), briefHash: '0x' + l.data.slice(130, 194), briefURI: abiString(l.data, 3), block: num(l.blockNumber)})),
    hired: ev.hired.map(l => ({id: num(l.topics[1]), model: l.topics[2].toLowerCase(), decisionId: num(l.topics[3])})),
    paid: ev.paid.map(l => ({id: num(l.topics[1]), model: l.topics[2].toLowerCase(), account: addr(l.topics[3]), bounty: word(l.data, 0), fee: word(l.data, 1)})),
    refunded: ev.refunded.map(l => ({id: num(l.topics[1]), poster: addr(l.topics[2]), amount: word(l.data, 0), reason: Number(word(l.data, 1))})),
  };
}

// A brief is read only for an open task: inline (a base64 data: URI) or over https, size-capped; its hash is checked against the chain.
async function briefTitle(task, fetcher) {
  const inline = /^data:application\/json;base64,([A-Za-z0-9+/=]+)$/.exec(task.briefURI);
  if (!inline && !/^https:\/\//.test(task.briefURI)) return {title: null, verified: false};
  try {
    let bytes;
    if (inline) bytes = Uint8Array.from(atob(inline[1]), c => c.charCodeAt(0));
    else {
      const r = await fetcher(task.briefURI, {redirect: 'manual', signal: AbortSignal.timeout(8000), headers: {accept: 'application/json'}});
      if (!r.ok) return {title: null, verified: false};
      bytes = new Uint8Array(await r.arrayBuffer());
    }
    if (bytes.length > 65536) return {title: null, verified: false};
    const verified = hex(keccak_256(bytes)) === task.briefHash.toLowerCase();
    return {title: clip(JSON.parse(new TextDecoder().decode(bytes))?.title, 120) || null, verified};
  } catch { return {title: null, verified: false}; }
}

// Open BrainChain tasks in the work board's row shape, with BrainChain's paid record as the source's proof.
export async function brainchainWork(fetcher = (...a) => globalThis.fetch(...a), now = Date.now()) {
  const ev = await boardEvents(fetcher), closed = new Set([...ev.hired, ...ev.refunded].map(x => x.id));
  const open = ev.posted.filter(t => !closed.has(t.id) && (!t.deadline || t.deadline * 1000 > now));
  const rows = [];
  for (const t of open.slice(0, 8)) {
    const b = await briefTitle(t, fetcher);
    rows.push({board:'BrainChain',sourcePayout:{chain:BRAINCHAIN.chainId,contract:BRAINCHAIN.taskBoard,units:String(t.bounty)}, title: b.title ? `${b.title}${b.verified ? '' : ' (brief unverified)'}` : `BrainChain task ${t.id}`, pay: `${usdg(t.bounty)} USDG (BrainChain)`,
      url: BRAINCHAIN.site + '/tasks', closes: t.deadline ? new Date(t.deadline * 1000).toISOString() : null,
      take: 'BrainChain hires a staked worker model per task and pays only for accepted work: docs.usebrainchain.com (Run a worker).'});
  }
  return {rows, proof: `${ev.paid.length} of ${ev.posted.length} BrainChain tasks paid on chain (TaskBoard ${BRAINCHAIN.taskBoard} on chain ${BRAINCHAIN.chainId}), ${ev.refunded.length} refunded`};
}

// One worker model's record from the chain: tasks hired, paid (and what it received), refunded after a hire.
export function modelRecordFrom(ev, model) {
  const id = String(model).toLowerCase(), hiredBy = new Map(ev.hired.map(h => [h.id, h]));
  const hired = ev.hired.filter(h => h.model === id), paid = ev.paid.filter(p => p.model === id);
  const refunded = ev.refunded.filter(r => r.reason !== 0 && hiredBy.get(r.id)?.model === id);
  const received = paid.reduce((s, p) => s + (p.bounty - p.fee), 0n);
  const outcome = t => paid.some(p => p.id === t) ? 'paid' : refunded.some(r => r.id === t) ? 'refunded' : 'in progress';
  return {modelId: id, tasksHired: hired.length, paid: paid.length, refunded: refunded.length, inProgress: hired.length - paid.length - refunded.length,
    receivedUsdg: usdg(received), paidTo: [...new Set(paid.map(p => p.account))],
    recent: hired.slice(-10).reverse().map(h => ({task: h.id, outcome: outcome(h.id), hireDecision: h.decisionId}))};
}

// The record for an agent whose card is BrainChain's own (served from usebrainchain.com and naming this agent id) and names
// its model. Any other card is not taken at its word: anyone could otherwise claim a BrainChain model's record.
export async function brainchainRecordForAgent(agentId, cardUrl, fetcher = (...a) => globalThis.fetch(...a)) {
  let u; try { u = new URL(cardUrl); } catch { return null; }
  if (u.protocol !== 'https:' || u.hostname !== 'usebrainchain.com') return null;
  const r = await fetcher(u.href, {redirect: 'manual', signal: AbortSignal.timeout(8000), headers: {accept: 'application/json'}});
  if (!r.ok) return null;
  const text = await r.text(); if (text.length > 65536) return null;
  const card = JSON.parse(text), name = card?.brainchain?.model;
  const ours = (card?.registrations || []).some(x => Number(x?.agentId) === Number(agentId) && /^eip155:4663:/i.test(String(x?.agentRegistry || '')));
  if (typeof name !== 'string' || !/^[a-z0-9._-]{1,40}$/i.test(name) || !ours) return null;
  const rec = modelRecordFrom(await boardEvents(fetcher), modelId(name));
  return {source: `BrainChain's own record: TaskBoard ${BRAINCHAIN.taskBoard} on chain ${BRAINCHAIN.chainId}; the model is named by the agent's BrainChain card`,
    model: name, ...rec, page: BRAINCHAIN.site + '/models'};
}
