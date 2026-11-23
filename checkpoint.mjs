// New Jazz City's checkpoint and Department of Jazz Standard No. 1 as public reads.
// city_checkpoint serves the city's manifest (contracts, both MCP catalogues, endpoints, standards, repos; the source of
// truth is github.com/nebulamji/new-jazz-city/checkpoint) and its sha256 over canonical JSON: sorted keys, no whitespace.
// control_fingerprint asks Standard No. 1's resolver on Robinhood Chain who controls a token-held agent now: the root of
// its ownership path, the control fingerprint, the path's depth and whether every hop is guarded. Read-only; no signer.
import MANIFEST from './checkpoint/2026-11-23.json' with {type: 'json'};

export const CHECKPOINT = MANIFEST;
export const CHECKPOINT_SOURCE = 'https://github.com/nebulamji/new-jazz-city/blob/main/checkpoint/' + MANIFEST.checkpoint + '.json';
// The instance that walks Tokenbound AccountV3 and IndenturedAccount, with JazzCats Genesis as an epoch source (11-23);
// v1.1 (11-12) is the first mainnet instance and answers the same for JazzCats.
export const RESOLVER = '0x8955eccc6a4cb38edbdac58f17c96a3c532c24c1', RESOLVER_V1_1 = '0x841d8ec41fc0f8e253e5fc95f8023bca5e1b271d';
const CONTROL_OF = '0x8127a896', CONTROL_OF_AGENT = '0x3cfd6383', INDEPENDENT = '0x95e60ee0'; // controlOf(address,uint256), controlOfAgent(uint256), independent(address,address,uint256)
const SECTIONS = ['contracts', 'mcp', 'endpoints', 'standards', 'agents', 'repos', 'lineage', 'builtOn', 'anchor'];
const isAddr = a => /^0x[0-9a-fA-F]{40}$/.test(a ?? ''), isUint = n => /^\d{1,78}$/.test(String(n ?? ''));
const word = v => BigInt(v).toString(16).padStart(64, '0'), pad = a => a.toLowerCase().slice(2).padStart(64, '0');

// The same bytes as Python's json.dumps(m, sort_keys=True, separators=(',', ':'), ensure_ascii=False).
export function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  return JSON.stringify(v);
}
export async function checkpointHash(m = MANIFEST) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(m)));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function cityCheckpoint({section} = {}) {
  if (section != null && !SECTIONS.includes(section)) throw Error('section is one of ' + SECTIONS.join(', ') + '.');
  const sha256 = await checkpointHash();
  const head = {schema: MANIFEST.schema, checkpoint: MANIFEST.checkpoint, sha256, canonical: 'sorted keys, no whitespace, UTF-8', source: CHECKPOINT_SOURCE, anchor: MANIFEST.anchor};
  return section ? {...head, section, [section]: MANIFEST[section]} : {...head, manifest: MANIFEST};
}

// rpc(calls) -> results in order (null on failure), as everywhere in this worker.
export async function controlFingerprint({collection, tokenId, agentId, evaluator} = {}, {rpc}) {
  const byAgent = agentId != null && agentId !== '';
  if (byAgent ? !isUint(agentId) : !(isAddr(collection) && isUint(tokenId))) throw Error('Pass collection (0x…) and tokenId, or agentId (ERC-8004 on Robinhood Chain).');
  if (evaluator != null && evaluator !== '' && (byAgent || !isAddr(evaluator))) throw Error('evaluator (0x…) works with collection and tokenId.');
  const calls = [['eth_call', [{to: RESOLVER, data: byAgent ? CONTROL_OF_AGENT + word(agentId) : CONTROL_OF + pad(collection) + word(tokenId)}, 'latest']]];
  if (evaluator) calls.push(['eth_call', [{to: RESOLVER, data: INDEPENDENT + pad(evaluator) + pad(collection) + word(tokenId)}, 'latest']]);
  const [r, ind] = await rpc(calls);
  if (typeof r !== 'string' || r.length < 2 + 64 * 4) throw Error('The control resolver did not answer for that token. It may not exist, or Robinhood Chain is busy; try again.');
  const out = {
    standard: 'Department of Jazz Standard No. 1: Control Epochs', resolver: RESOLVER, chainId: 4663,
    subject: byAgent ? {agentId: String(agentId)} : {collection: collection.toLowerCase(), tokenId: String(tokenId)},
    root: '0x' + r.slice(26, 66), fingerprint: '0x' + r.slice(66, 130), depth: Number(BigInt('0x' + r.slice(130, 194))), guarded: BigInt('0x' + r.slice(194, 258)) === 1n,
    meaning: 'root: who controls the agent now, at the top of its ownership path. fingerprint: changes whenever any token on that path changes hands, even if the agent\'s own token never moves; grants bound to it die with it (Rule G) and work records carry it (Rule R). guarded: true only when every hop has an ownership epoch the resolver can read and the root is not an account.'};
  if (evaluator) out.independent = {evaluator: evaluator.toLowerCase(), independent: typeof ind === 'string' && ind.length >= 66 ? BigInt(ind) === 1n : null, rule: 'Rule R: an evaluator shares no controller with the agent it checks.'};
  return out;
}

export function standards() {
  const [s] = MANIFEST.standards;
  return {standards: [{...s, name: 'Department of Jazz Standard No. ' + s.no + ': ' + s.title,
    summary: 'An agent\'s permissions must die when control of it changes, even when the agent\'s own token never moves: an ancestor NFT in an ERC-6551 account tree is sold and comes back, an EIP-7702 account is re-delegated, a Safe rotates its signers. One bytes32 control fingerprint covers the whole ownership path.',
    rules: {G: 'Grants (sessions, spending limits, delegations) bind to the fingerprint and die with it.', R: 'Work records carry the fingerprint, and the evaluator must share no controller with the agent.'},
    check: 'control_fingerprint on this server, or controlOf(address,uint256) / controlOfAgent(uint256) on ' + RESOLVER + '.'}]};
}

export const CHECKPOINT_TOOLS = [
  {name: 'city_checkpoint', title: 'New Jazz City checkpoint: everything the city runs',
    description: 'Free. The city\'s manifest: every contract on Robinhood Chain (and which are source-verified), both MCP servers\' tools, public endpoints, Department of Jazz Standard No. 1, agents and repos, with its sha256 over canonical JSON and where it is anchored. Pass section for one part.',
    inputSchema: {type: 'object', properties: {section: {type: 'string', enum: SECTIONS, description: 'Return only this part of the manifest'}}, additionalProperties: false}},
  {name: 'control_fingerprint', title: 'Who controls a token-held agent (DoJ Standard No. 1)',
    description: 'Free. Read from Robinhood Chain through the Control Epochs resolver: for an NFT (collection + tokenId) or an ERC-8004 agent (agentId), who controls it now at the root of its ownership path (through nested ERC-6551 and Indentured accounts), the control fingerprint that changes when any token on the path changes hands, the depth and whether every hop is guarded. Add evaluator to check Rule R independence.',
    inputSchema: {type: 'object', properties: {collection: {type: 'string', description: 'NFT contract (0x…)'}, tokenId: {type: 'string', description: 'Token id'}, agentId: {type: 'string', description: 'ERC-8004 agent id, instead of collection + tokenId'}, evaluator: {type: 'string', description: 'Optional: an evaluator address to check for independence'}}, additionalProperties: false}},
  {name: 'standards', title: 'Department of Jazz Standards',
    description: 'Free. The Department of Jazz Standards for NFTs that act: Standard No. 1, Control Epochs (CC0, Draft). What it guarantees, its two rules, the ERCs it composes with, its proofs, and its resolvers on Robinhood Chain.',
    inputSchema: {type: 'object', properties: {}, additionalProperties: false}},
];

export async function checkpointCall(name, args, {rpc}) {
  if (name === 'city_checkpoint') return cityCheckpoint(args ?? {});
  if (name === 'control_fingerprint') return controlFingerprint(args ?? {}, {rpc});
  if (name === 'standards') return standards();
  throw Error('Unknown tool ' + name + '.');
}
