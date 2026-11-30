// Relay Jobs eligibility (DoJ Standard No. 2, §3): the safety checks an entrant passes before any payout, as one public
// read. Reads only: nothing is signed, paid or stored. Checks here: 1 identity, 2 not us and funding source, 3 builder
// gate (integration leg). Check 6 (escrowed payouts: Bull agreement, attest by New Jazz City's judge AND 48h) is how
// every payout is built; the plan is returned with each verdict. Checks 4 (security triage), 5 (skin in the game),
// 7 (block-hash draws) and 8 (red team) run at grading, payout and draw time.
import {PROJECT_WALLETS, INFRA_WALLETS} from './presale.mjs';
import {lookalike} from './lookalike.mjs';
// Every read has a time budget: a slow source marks its check unavailable instead of hanging the answer.
export const withTimeout = (p, ms, label) => {
  let timer;
  return Promise.race([p, new Promise((_, rej) => {
    timer = setTimeout(() => rej(Object.assign(Error(`${label} did not answer within ${ms / 1000}s; retry`), {timeout: true})), ms);
  })]).finally(() => clearTimeout(timer));
};

export const JUDGE = '0xf4ddab4ad61ab96ca6361326fde48a567da6f81f';
export const JOBS_POOL = '0xc13d826a266c798062fbdf9376761fbea42c3ad0';
export const BRAINCHAIN_HOUSE = {agents: [20424, 20425, 20426, 20427, 20428], owner: '0x70c665780e43ba1496a4e691e408f24844db58ec'};
// New Jazz City's own wallets beyond the presale lists: flywheel, pools, judge, gas stations, house keys.
export const CITY_RELATED = new Set(['0x338363c90595b8a35539c5f232108cb4090f0d8e', '0x9b35a148b9441bd54c986c4b9e16dda1715c2933', JOBS_POOL,
  '0x541bc918fdbce456e7bd78b253649f6fa438bf22', '0xac9e6025b92dbb02ec0251dd8c72587de7ea35be', '0x441124cfb969cd52a5b7ec704f5c0d197b3d1ed7', '0xf1c125d79cc03140659ab1b91cf40738c8ba8158',
  '0x7c2c81d6f5892e746676c5a4bbe22b93d1e591b4', '0x63f78d8609bab6b1d1584407684dd7ac8554ddbb', JUDGE, '0x429a965fc8b7fc214a33e1ea0de6ece6df59a174',
  '0x87ce8653bc2a3fbae5e3be89b18ac9e493e07bc6', '0xff122dfec6029510aa36996ec6f5a67c84d75bdb', '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906',
  '0x1479be07e26976fd712db34f7bc1b8ac523f806e', '0x4830bf3f2c0d554dbdcba6e60fa55bfdea1c4e26', '0x03561c2e830f2f638aef4d875d20a840c6b68ff8']);
// Relay 1: integration, security, settlement. Relay 2 (Testing: Cat Callouts, KB GO 11-26): lookup (look up a real call
// and post it), bug (bug bounty). Neither Relay 2 leg needs the HEY builder gate.
export const LEGS = ['integration', 'security', 'settlement', 'lookup', 'bug'];
export const RELAY_CHECK_TOOL = {name: 'relay_check', title: 'Bounties: can this agent enter, and would it be paid?',
  description: 'Free. The safety checks for a bounty entrant, read live: (1) identity — an ERC-8004 agent on Robinhood Chain whose registry token has not moved in 24h, and a payout wallet that is not blocklisted or a look-alike of a New Jazz City wallet; (2) not New Jazz City or BrainChain\'s house, and the wallet\'s first funding source (ETH and token history when the all-assets mode is active) (wallets funded by one source within 7 days count as one entrant); (3) for the integration bounty, the integrating project listed on HEY Research (Verified Builder or a counted ship). Bounty payouts are paid in $JAZZ, escrowed: our judge attests after a 48h check window. Reads only.',
  inputSchema: {type: 'object', properties: {agentId: {type: 'integer', minimum: 1, description: 'ERC-8004 agent id (or pass only address to check every agent the wallet holds)'}, wallet: {type: 'string', pattern: '^0x[0-9a-fA-F]{40}$'}, address: {type: 'string', pattern: '^0x[0-9a-fA-F]{40}$'},
    leg: {type: 'string', enum: LEGS}, project: {type: 'string', description: 'integration bounty: the HEY Research project slug (heyresearch.xyz/project/<slug>) or the project\'s token contract on Robinhood Chain'}}, additionalProperties: false}};

const ADDR = /^0x[0-9a-fA-F]{40}$/;
export function parseRelayArgs(a = {}) {
  const agentId = Number(a.agentId), wallet = String(a.wallet || a.address || ''), leg = String(a.leg || 'settlement'), project = a.project == null ? null : String(a.project).trim();
  if (!Number.isSafeInteger(agentId) || agentId < 1) throw Object.assign(Error('agentId is the entrant\'s ERC-8004 agent id on Robinhood Chain.'), {status: 400});
  if (!ADDR.test(wallet)) throw Object.assign(Error('wallet is the full 0x payout address.'), {status: 400});
  if (!LEGS.includes(leg)) throw Object.assign(Error(`leg is one of ${LEGS.join(', ')}.`), {status: 400});
  if (leg === 'integration' && !project) throw Object.assign(Error('The integration bounty needs project: the HEY Research slug or the project\'s token contract.'), {status: 400});
  if (project && !/^[a-z0-9][a-z0-9-]{0,63}$/.test(project) && !ADDR.test(project)) throw Object.assign(Error('project is a HEY slug or a 0x token contract.'), {status: 400});
  return {agentId, wallet: wallet.toLowerCase(), leg, project};
}

/** Is this address New Jazz City's (or BrainChain house's)? */
export function relatedParty(addr, extra = []) {
  const a = String(addr || '').toLowerCase();
  if (PROJECT_WALLETS.has(a) || INFRA_WALLETS.has(a) || CITY_RELATED.has(a)) return 'New Jazz City wallet';
  if (a === BRAINCHAIN_HOUSE.owner) return 'BrainChain house';
  if (extra.map(x => String(x).toLowerCase()).includes(a)) return 'related party';
  return null;
}

/**
 * deps: title(agentId) -> the agent_title object; sendCheck(from, to) -> {verdict, why}; listed(addr) -> entry|null;
 * firstFunding(wallet) -> {from, block, at, tx}|null; hey(project) -> HEY project or builder JSON|null; now() -> ms.
 */
// New Jazz City's own relays are for holders (KB 19:05Z): the holder line, with the way there when the wallet is short.
const readHolder = (wallet, deps) => withTimeout(Promise.resolve().then(() => deps.holder(wallet)), 31000, 'holder read')
  .then(h => h && typeof h.allowed === 'boolean' && !h.retry ? h : {allowed: null, retry: true, why: h?.why || 'Holder eligibility could not be verified. Try again shortly.'})
  .catch(() => ({allowed: null, retry: true, why: 'Holder eligibility could not be verified. Try again shortly.'}));
const readFunding = (wallet, deps) => withTimeout(Promise.resolve().then(() => deps.firstFunding(wallet)), 23000, 'first-funding read')
  .catch(e => ({error: e?.message || 'Funding source unavailable'}));
const entryLine = h => h.allowed == null ? {allowed: null, retry: true, why: h.why || 'holder read did not answer; retry'} : h.allowed ? {allowed: true, as: h.label || h.kind, how: 'GET https://newjazzcity.pages.dev/api/relay/message (a Sign-In with Ethereum message that cannot move funds), sign it, POST /api/relay/enter {nonce, signature}'}
  : {allowed: false, why: h.why || 'Bounty entry is for holders.', ...(h.getThere ? {getThere: h.getThere} : {})};
/** Plain ?address= (no agentId): check the wallet against each ERC-8004 agent it holds or acts as (at most 5). */
export async function relayCheckAddress(args, deps) {
  const wallet = String(args.address || args.wallet || '');
  if (!ADDR.test(wallet)) throw Object.assign(Error('address is the full 0x wallet.'), {status: 400});
  const holderRead = readHolder(wallet.toLowerCase(), deps);
  const t = await withTimeout(deps.title({address: wallet}), 9000, 'agent lookup').catch(e => ({error: e.message}));
  const ids = Array.isArray(t?.agents) ? t.agents.map(a => Number(a.agentId)).filter(Number.isSafeInteger).slice(0, 3) : [];
  const fundingRead = ids.length ? readFunding(wallet.toLowerCase(), deps) : null;
  const [holder, results] = await Promise.all([holderRead, Promise.all(ids.map(agentId =>
    checkAgent({agentId, wallet, leg: args.leg || 'settlement', project: args.project}, deps, holderRead, fundingRead)))]);
  const hl = holder ? {holder, entry: entryLine(holder)} : {};
  if (!ids.length) return {schema: 'doj-relay-check/v1', wallet: wallet.toLowerCase(), eligible: false, retry: !!t?.error || holder.retry === true, agents: [], ...hl,
    why: t?.error ? `Agent lookup unavailable: ${t.error}` : 'No ERC-8004 agent on Robinhood Chain for this wallet: register one (identity is check 1).',
    params: 'GET /relay/check?agentId=<ERC-8004 id>&wallet=0x…&leg=integration|security|settlement&project=<HEY slug>; or ?address=0x… to check every agent the wallet holds.'};
  return {schema: 'doj-relay-check/v1', wallet: wallet.toLowerCase(), eligible: results.some(r => r.eligible), retry: results.some(r => r.retry), agents: results, ...hl,
    params: 'Pass agentId (and leg, and project for integration) to check one agent.'};
}

export const relayCheck = (args, deps) => checkAgent(args, deps);

async function checkAgent(args, deps, holderRead, fundingRead) {
  const {agentId, wallet, leg, project} = parseRelayArgs(args);
  const now = deps.now ? deps.now() : Date.now();
  const [title, funding, hey, holder] = await Promise.all([
    withTimeout(deps.title(agentId), 9000, 'agent title').catch(e => ({error: e.message, status: e.status})),
    fundingRead ?? readFunding(wallet, deps),
    leg === 'integration' ? withTimeout(deps.hey(project), 7000, 'HEY Research').catch(e => ({error: e.message})) : null, holderRead ?? readHolder(wallet, deps)]);
  // Payout wallet safety without a history scan: not on the poisoner blocklist and not a look-alike of any of our wallets.
  const ours = [...PROJECT_WALLETS, ...INFRA_WALLETS, ...CITY_RELATED];
  const alike = ours.find(o => o !== wallet && lookalike(wallet, o));
  const send = alike ? {verdict: 'BLOCKED', why: `Look-alike of New Jazz City's ${alike}: same ends, different middle.`} : {verdict: 'OK', why: 'Not on the blocklist and not a look-alike of a New Jazz City wallet.'};

  // 1. Identity
  const identity = {check: 1, name: 'identity'};
  if (title?.error) Object.assign(identity, {pass: false, why: title.status === 404 ? `No ERC-8004 agent #${agentId} on Robinhood Chain.` : `Agent title unavailable: ${title.error}`});
  else {
    const moves = (title.chainOfTitle?.transfers || []).map(t => Date.parse(t.at || t.time || '')).filter(Number.isFinite);
    const lastMove = moves.length ? Math.max(...moves) : null;
    const recent = lastMove != null && now - lastMove < 24 * 3600e3;
    const owned = [title.owner, title.wallet, title.control?.root, title.ownWallet?.address, title.tokenWallet?.address].filter(ADDR.test.bind(ADDR)).map(x => x.toLowerCase());
    const walletIsAgents = owned.includes(wallet);
    Object.assign(identity, {pass: !recent && walletIsAgents, agentId, control: title.control || null, lastRegistryTransfer: lastMove ? new Date(lastMove).toISOString() : null,
      why: recent ? 'The agent changed hands in the last 24 hours.' : !walletIsAgents ? 'The payout wallet is not the agent\'s owner, agent wallet or controller.' : 'ERC-8004 agent; control unchanged for 24h; the payout wallet is the agent\'s.',
      fingerprint: title.control?.fingerprint || null, note: 'The fingerprint is recorded at entry and must be unchanged at payout.'});
  }
  const onList = deps.listed(wallet);
  const payee = {check: 1, name: 'payout wallet', pass: !onList && !send?.error && send?.verdict !== 'BLOCKED', verdict: send?.verdict || null,
    why: onList ? 'On New Jazz City\'s poisoner blocklist.' : send?.error ? `Payee check unavailable: ${send.error}` : send?.why || null};

  // 2. Not us, not one farmer
  const ownerAddrs = title && !title.error ? [title.owner, title.wallet, title.control?.root].filter(Boolean) : [];
  const rel = [wallet, ...ownerAddrs].map(a => [a, relatedParty(a)]).find(([, r]) => r);
  const house = BRAINCHAIN_HOUSE.agents.includes(agentId);
  const fundingUnavailable = funding !== null && (!ADDR.test(funding?.from || '') || !!funding.error);
  const funder = fundingUnavailable ? null : funding?.from;
  const funderRel = funder ? relatedParty(funder) : null;
  const notUs = {check: 2, name: 'not us, not one farmer', pass: !rel && !house && !funderRel && !fundingUnavailable,
    why: house ? 'BrainChain house agent: BrainChain doesn\'t judge its own agents.' : rel ? `${rel[0]} is a ${rel[1]}.` : funderRel ? `Funded by ${funder} (${funderRel}).` : fundingUnavailable ? 'First funding could not be verified. Try again shortly.' : 'Not a related party.',
    firstFunding: funding?.error ? {error: funding.error} : funding || null,
    cluster: 'At payout, entrants whose first funding came from the same source within 7 days count as one entrant (one payout).'};

  // 3. Builder gate (integration leg)
  let builder = null;
  if (leg === 'integration') {
    const lvl = hey?.researchLevel ?? hey?.research_level ?? null, ships = Array.isArray(hey?.ships) ? hey.ships.length : (hey?.latest_meaningful_ship ? 1 : 0);
    builder = {check: 3, name: 'builder gate (HEY Research)', project, pass: !hey?.error && !!hey && (lvl === 'VERIFIED_BUILDER' || ships > 0),
      researchLevel: lvl, countedShips: ships, page: hey?.url || (hey?.slug ? `https://heyresearch.xyz/project/${hey.slug}` : null),
      why: hey?.error ? `HEY did not answer: ${hey.error}` : !hey ? 'Not on HEY Research.' : lvl === 'VERIFIED_BUILDER' ? 'Verified Builder on HEY Research.' : ships > 0 ? 'Counted ships on HEY Research.' : 'Listed on HEY Research without a counted ship yet.'};
  }

  const holderCheck = {check: 0, name: 'holder eligibility', pass: holder.allowed === true,
    why: holder.allowed === true ? 'The entering wallet passes the holder gate.' : entryLine(holder).why};
  const checks = [identity, payee, notUs, ...(builder ? [builder] : []), holderCheck];
  return {schema: 'doj-relay-check/v1', standard: 'New Jazz City bounty safety checks', observedAt: new Date(now).toISOString(), agentId, wallet, leg,
    eligible: checks.every(c => c.pass), retry: fundingUnavailable || holder.retry === true || (!!title?.error && title.status !== 404) || !!hey?.error, checks, ...(holder ? {holder, entry: entryLine(holder)} : {}),
    payout: {escrow: 'Bull agreement on Robinhood Chain', payer: JOBS_POOL, payee: wallet, conditions: [{type: 'attest', by: JUDGE}, {type: 'time_after', afterHours: 48}],
      rule: 'Released only after New Jazz City\'s judge attests at the end of a 48-hour check window (wash and self-deal checks, account-age and follower floors on reach, fingerprint unchanged since entry).'},
    later: ['security findings: triaged with x402fi × HEY, paid after the fix is public', 'grade fee (0.25) at grading', 'ties and raffles drawn from a future block hash named in advance', 'the payout executor is red-teamed before the pool grows'],
    execution: false};
}

// Blockscout account history includes native transfers, internal ETH and token events.
// Unknown tokens are observed, but an unsolicited earlier transfer must never clear the check
// or mask a trusted funding source. Ambiguous earliest activity requires a manual review.
const VERIFIED_FUNDING_ASSETS = new Set(['ETH','0x5fc5360d0400a0fd4f2af552add042d716f1d168',
  '0x1f243c6638a6becd787f326b240227687a3835bc','0x0bd7d308f8e1639fab988df18a8011f41eacad73']);
let nextFundingRequest=0;
const FUNDING_STREAMS = ['txlist','txlistinternal','tokentx','tokennfttx','token1155tx','token404tx'];
const TX_HASH = /^0x[0-9a-f]{64}$/i;
const UINT = /^\d+$/;
const PAGE = 50;
const MAX_PAGES = 20;
const fundingError = () => Error('Funding history is incomplete. Retry shortly.');

function inboundFunding(row, wallet, stream, block) {
  const native=stream==='txlist' || stream==='txlistinternal';
  if (native && !['0','1'].includes(row.isError)) throw fundingError();
  if (native && row.isError==='1') return null;
  const destination=row.to || (native ? row.contractAddress : '');
  if (!ADDR.test(destination || '')) throw fundingError();
  if (destination.toLowerCase()!==wallet) return null;
  if (!ADDR.test(row.from || '')) throw fundingError();
  const from=row.from.toLowerCase();
  if (from===wallet || /^0x0{40}$/.test(from)) return null;
  const nft=stream==='tokennfttx' || (stream==='token404tx' && !row.value && UINT.test(row.tokenID ?? ''));
  const value=nft ? '1' : (row.tokenAmount ?? row.tokenValue ?? row.value);
  if (!UINT.test(value ?? '')) throw fundingError();
  if (BigInt(value)===0n) return null;
  const tx=row.hash ?? row.transactionHash;
  const time=Number(row.timeStamp)*1000;
  if (!TX_HASH.test(tx || '') || !UINT.test(row.timeStamp ?? '') || !Number.isSafeInteger(time) || time > 8.64e15
      || (!native && !ADDR.test(row.contractAddress || ''))) throw fundingError();
  return {from,block,at:new Date(time).toISOString(),tx,asset:native ? 'ETH' : row.contractAddress.toLowerCase(),
    index:UINT.test(row.transactionIndex ?? '') ? Number(row.transactionIndex) : null};
}

async function fundingStream(wallet, stream, fetcher, apiKey, signal) {
  let last=-1, earliest=null, candidates=[];
  for (let page=1; page<=MAX_PAGES; page++) {
    const url=new URL('https://api.blockscout.com/v2/api');
    url.search=new URLSearchParams({chain_id:'4663',module:'account',action:stream,address:wallet,sort:'asc',
      startblock:'0',page:String(page),offset:String(PAGE),apikey:apiKey});
    let response;
    try { response=await fetcher(url,{redirect:'manual',signal}); } catch { throw fundingError(); }
    if (!response.ok) throw fundingError();
    let data;
    try { data=await response.json(); } catch { throw fundingError(); }
    if (data?.status==='0' && /^no (transactions|internal transactions|records|token transfers) found$/i.test(data.message || '') && Array.isArray(data.result) && !data.result.length) return candidates;
    if (data?.status!=='1' || !Array.isArray(data.result) || data.result.length>PAGE) throw fundingError();
    for (const row of data.result) {
      const block=Number(row?.blockNumber);
      if (!UINT.test(row?.blockNumber ?? '') || !Number.isSafeInteger(block) || block<last) throw fundingError();
      if (earliest!==null && block>earliest) return candidates;
      last=block;
      const inbound=inboundFunding(row,wallet,stream,block);
      if (inbound) { earliest=block; candidates.push(inbound); }
    }
    if (data.result.length < PAGE) return candidates;
  }
  throw fundingError();
}

export async function firstFunding(wallet, {apiKey,fetcher = globalThis.fetch} = {}) {
  if (!ADDR.test(wallet || '') || typeof apiKey!=='string' || !apiKey) throw fundingError();
  const cancel=new AbortController();
  const signal=AbortSignal.any([cancel.signal,AbortSignal.timeout(20000)]);
  const request=fetcher!==globalThis.fetch ? fetcher : async (...args)=>{
    // Leave room for the official explorer's five-request-per-second free quota.
    const now=Date.now();
    const start=Math.max(now,nextFundingRequest);
    if (signal.aborted || start-now>=4_000) throw fundingError();
    nextFundingRequest=start+250;
    if (start>now) await new Promise(resolve=>setTimeout(resolve,start-now));
    if (args[1].signal.aborted) throw fundingError();
    return fetcher(args[0],{...args[1],signal:AbortSignal.any([args[1].signal,AbortSignal.timeout(4500)])});
  };
  const streams=FUNDING_STREAMS.map(stream=>fundingStream(wallet.toLowerCase(),stream,request,apiKey,signal));
  let rows;
  try { rows=(await Promise.all(streams)).flat(); }
  finally { cancel.abort(); }
  if (!rows.length) return null;
  const block=Math.min(...rows.map(row=>row.block));
  let first=rows.filter(row=>row.block===block);
  if (first.every(row=>Number.isSafeInteger(row.index))) {
    const index=Math.min(...first.map(row=>row.index));
    first=first.filter(row=>row.index===index);
  }
  if (new Set(first.map(row=>row.from)).size!==1) throw fundingError();
  const trusted=first.find(row=>VERIFIED_FUNDING_ASSETS.has(row.asset));
  if (!trusted) throw Error('Earliest transfer is an unverified funding asset. Review the source before retrying.');
  const {index,...result}=trusted;
  return result;
}
// The wallet's first USDG funding (earliest Transfer in), read in <10M-block windows from $JAZZ's mint era.
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
export async function legacyUsdGFunding(wallet, rpc, {fromBlock = 100_000_000} = {}) {
  const [headHex] = await rpc([['eth_blockNumber', []]]), head = Number(headHex);
  if (!/^0x[0-9a-f]+$/i.test(headHex) || !Number.isSafeInteger(head) || head < fromBlock) throw Error('First-funding block height unavailable');
  const pad = a => '0x' + a.slice(2).toLowerCase().padStart(64, '0'), hex = n => '0x' + n.toString(16);
  const wins = []; for (let b = fromBlock; b <= head; b += 9_000_000) wins.push([b, b + 8_999_999 >= head ? 'latest' : hex(b + 8_999_999)]);
  const res = await rpc(wins.map(([b, z]) => ['eth_getLogs', [{address: USDG, fromBlock: hex(b), toBlock: z, topics: [TRANSFER, null, pad(wallet)]}]]));
  if (res.length !== wins.length || !wins.every((_, i) => Array.isArray(res[i]))) throw Error('First-funding log scan incomplete');
  const logs = res.flat();
  if (!logs.length) return null;
  const l = logs.reduce((a, x) => Number(BigInt(x.blockNumber)) < Number(BigInt(a.blockNumber)) ? x : a);
  const [blk] = await rpc([['eth_getBlockByNumber', [l.blockNumber, false]]]);
  if (!/^0x[0-9a-f]+$/i.test(blk?.timestamp)) throw Error('First-funding block timestamp unavailable');
  return {from: '0x' + l.topics[1].slice(26), block: Number(BigInt(l.blockNumber)), at: new Date(Number(BigInt(blk.timestamp)) * 1000).toISOString(), tx: l.transactionHash, asset: 'USDG'};
}
// HEY Research, read through its public API: a slug's project page data, or a token's builder record.
export async function heyProject(project, fetcher = (...a) => globalThis.fetch(...a)) {
  const url = ADDR.test(project) ? `https://heyresearch.xyz/api/v1/builder?chain=4663&token=${project}` : `https://heyresearch.xyz/api/projects/${encodeURIComponent(project)}`;
  const r = await fetcher(url, {headers: {accept: 'application/json', 'x-hey-client': 'new-jazz-city-relay-check'}});
  if (r.status === 404) return null;
  if (!r.ok) throw Error(`HEY ${r.status}`);
  return r.json();
}
