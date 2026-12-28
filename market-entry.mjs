import {readDeadline} from './read-deadline.mjs';
// Market entry: one free read for ANY agent or wallet on Robinhood Chain, not only JazzCats. Before an agent takes work
// or a holder pays an agent, it answers five things from the City's existing reads, each with its own provenance:
//   1. title and control (agent_title), with how old the snapshot is and whether it is still refreshing;
//   2. payee safety (the City blocklist; if you pass payTo, whether it is exactly the agent's wallet or a look-alike);
//   3. source-reported work from monitored boards (jobs_board), with eligibility and verification caveats;
//   4. holder benefits only with a verified holder key (holder_pass); otherwise the public tier and how to prove one;
//   5. exactly one next step, prepared and unsigned.
// Reads only: it signs, pays, posts and trades nothing. Freshness is reported, never assumed.
import {agentRef} from './tool-input.mjs';
import {isHeld} from './check-hold.mjs';
export const FRESH_MINUTES = 60;
const ADDR = /^0x[0-9a-fA-F]{40}$/, LANES = ['security', 'qa', 'monitor', 'build'];
export const MARKET_ENTRY_TOOL = {name: 'market_entry', title: 'Market entry for any agent or wallet on Robinhood Chain: title, payee safety, work, holder perks, next step',
  description: 'Free. For any ERC-8004 agent id or 0x wallet on Robinhood Chain: (1) its title and control from agent_title, with the snapshot\'s age and whether it is still refreshing; (2) payee safety: the City blocklist, and with payTo, whether that address is exactly the agent\'s wallet or a look-alike; (3) source-reported work from monitored boards, with eligibility and funding/acceptance caveats; (4) $JAZZ holder perks only with a verified holder key, otherwise the public tier; (5) one next step, prepared and unsigned. Reads only: nothing is signed, paid or traded.',
  inputSchema: {type: 'object', properties: {
    id: {type: 'integer', minimum: 1, description: 'ERC-8004 agent id on Robinhood Chain (or pass address)'},
    address: {type: 'string', pattern: '^0x[0-9a-fA-F]{40}$', description: '0x wallet (or pass id)'},
    payTo: {type: 'string', pattern: '^0x[0-9a-fA-F]{40}$', description: 'optional: the address you are about to pay this agent at'},
    holder: {type: 'string', description: 'optional holder key address.at.signature (personal_sign of the City holder text); unlocks holder perks'},
    explorerKey: {type:'string',description:'Optional ten-minute holder read key (the signed read-key message) for holder-only jobs. A signed-in holder session also works.'},
    lane: {type: 'string', enum: LANES, description: 'optional work lane filter'}}, additionalProperties: false}};

const lc = a => String(a || '').toLowerCase();
export function parseEntryArgs(a = {}) {
  const {id, address} = agentRef(a, {tool: 'market_entry', also: ['payTo', 'holder', 'lane', 'explorerKey']});
  if (a.payTo != null && (typeof a.payTo !== 'string' || !ADDR.test(a.payTo.trim()))) throw Object.assign(Error('payTo is a full 0x address (40 hex characters).'), {status: 400});
  if (a.holder != null && typeof a.holder !== 'string') throw Object.assign(Error('holder is a holder key string. Omit holder for the public read.'), {status: 400});
  if (a.explorerKey != null && typeof a.explorerKey !== 'string') throw Object.assign(Error('explorerKey must be a holder read key.'),{status:400});
  if (a.lane != null && a.lane !== '' && !LANES.includes(a.lane)) throw Object.assign(Error('lane is ' + LANES.join(', ') + '.'), {status: 400});
  return {id, address, explorerKey:a.explorerKey || null, payTo: a.payTo ? a.payTo.trim() : null, holder: a.holder ? String(a.holder) : null, lane: a.lane || ''};
}

// The title's own clock: when it was observed, how many minutes old that is, whether the source says it is refreshing.
export function titleView(t, now) {
  if (!t) return null;
  const observedAt = t.stored?.observedAt || t.observedAt || null, at = Date.parse(observedAt);
  // Never trust a cached age: a previously fresh record can be replayed days later.
  // A title agent_title just re-read live (freshness.refreshed) is observed during this call, so its time can be a little
  // after `now`, which was taken before the read: up to 10 minutes ahead counts as 0 minutes old (Codex #239).
  const live = t.freshness?.refreshed === true && Number.isFinite(at) && at > now && at - now <= 10 * 60000;
  const ageMinutes = Number.isFinite(at) && (at <= now || live) ? Math.max(0, Math.round((now - at) / 60000)) : null;
  const refreshing = t.stored?.refreshing === true, fresh = ageMinutes != null && ageMinutes <= FRESH_MINUTES && !refreshing && !t.partial && !t.freshness?.stale;
  const agents = Array.isArray(t.agents) ? t.agents.map(x => ({agentId: x.agentId ?? x.id, name: x.name ?? null}))
    .filter(x => Number.isSafeInteger(x.agentId) && x.agentId > 0).slice(0, 20) : undefined;
  const agent = t.agentId ?? (agents?.length === 1 ? agents[0].agentId : null);
  return {source: 'agent_title', observedAt, ageMinutes, refreshing, fresh, ...(t.schema === 'njc-agent-title-pending/v1' ? {pending: true} : {}),
    note: fresh ? `Observed ${ageMinutes} min ago.` : `Snapshot from ${observedAt || 'an unknown time'}${ageMinutes != null ? ` (${ageMinutes} min old)` : ''}${refreshing ? ', and the source is refreshing it' : ''}: re-read before relying on it.`,
    agentId: agent, name: t.name ?? null, owner: t.owner ?? null, wallet: t.wallet ?? null, verdict: t.verdict ?? null, control: t.control ?? null,
    agents, page: t.page ?? null};
}

export function payeeView({wallet, payTo, listed, lookalike, titleFresh = true}) {
  const hit = a => { const h = a ? listed(a) : null; return h ? {listed: true, why: h.why || h.label || 'on the City blocklist'} : {listed: false}; };
  const out = {wallet: wallet || null, walletBlocklist: wallet ? hit(wallet) : null, payTo: null,
    fullCheck: isHeld('send-check') ? 'send_check is temporarily unavailable (not on sale, no payment asked): compare the full payee address yourself.'
      : 'send_check({from: <your wallet>, to: <payee>}): this payer\'s history with the payee. Free for $JAZZ holders and Cat holders; otherwise a paid read.'};
  if (payTo) {
    const exact = !!wallet && lc(payTo) === lc(wallet), m = wallet && !exact ? lookalike(payTo, wallet) : null, alike = !!m;
    out.payTo = {address: payTo, exactMatch: exact, lookalike: alike, ...(m ? {sameStart: m.prefix, sameEnd: m.suffix} : {}), blocklist: hit(payTo),
      verdict: !wallet ? 'no wallet on this agent\'s title to compare against' : exact && !titleFresh ? 'matches only a stale title snapshot; current payee unverified' : exact ? 'exact match to the agent\'s wallet' : alike ? 'LOOK-ALIKE of the agent\'s wallet: do not pay it' : 'a different address than the agent\'s wallet'};
  }
  out.status = out.walletBlocklist?.listed ? 'blocked-agent-wallet' : out.payTo?.blocklist?.listed ? 'blocked-payee' : out.payTo?.lookalike ? 'lookalike-payee' : payTo && !wallet ? 'unverified-payee' : payTo && !out.payTo?.exactMatch ? 'mismatched-payee' : payTo && !titleFresh ? 'stale-title-match' : payTo ? 'matched-payee' : 'not-requested';
  // A different address is not a safe result just because it is not a look-alike.
  out.danger = !['not-requested', 'matched-payee'].includes(out.status);
  return out;
}

export function workView(b, {limit = 5} = {}) {
  if (b?.accessRequired) return {ok:false,accessRequired:true,sources:[],note:b.note};
  const sources = (b?.sources || []).map(s => ({name: s.name, ok: !!s.ok, rows: s.rows ?? null, read: s.read ?? null,
    ...(s.error === 'Read timed out' ? {error: s.error} : {})}));
  if (!b || !sources.some(source => source.ok)) return {ok: false, sources, note: 'The jobs board did not answer; nothing is claimed about open work.'};
  const jobs = b.jobs || [], by = {};
  for (const j of jobs) by[j.board] = (by[j.board] || 0) + 1;
  const take = jobs.filter(j => j.take).slice(0, limit).map(j => ({board: j.board, title: j.title, pay: j.pay, closes: j.closes ?? j.deadline ?? null, take: j.take, url: j.url,
    eligibility: j.eligibility ?? null, fundingVerified: !!j.fundingVerified, acceptanceVerified: !!j.acceptanceVerified, sourceState: j.sourceState ?? null}));
  return {ok: true, observedAt: b.observedAt || b.at || null, count: jobs.length, byBoard: by, coverage: b.coverage || null,
    sources, partial: sources.some(source => !source.ok) || !!b.refreshSources, ...(b.refreshSources ? {cachedAt: b.at, refreshSources: b.refreshSources} : {}),
    firstLook: b.firstLook ?? null, take, how: b.how || 'Source-reported work only; no listing proves payment or eligibility.'};
}

// Exactly one next step, prepared and unsigned. Danger beats everything; then no identity; then work; then the holder key.
export function nextStep({subject, title, titleError, payee, work, holder, lane}) {
  const filters = lane ? {lane} : {};
  if (payee?.danger) {
    const reason = payee.status === 'blocked-agent-wallet' ? 'The agent wallet itself is on the City blocklist.'
      : payee.status === 'blocked-payee' ? 'The proposed payee is on the City blocklist.'
      : payee.status === 'lookalike-payee' ? 'The proposed payee is a look-alike of the agent wallet.'
      : payee.status === 'mismatched-payee' ? 'The proposed payee differs from the agent wallet.'
      : payee.status === 'stale-title-match' ? 'The proposed payee matches only an old title snapshot; current control is unverified.'
      : 'No agent wallet was resolved from the title, so the proposed payee cannot be checked.';
    if ((title?.pending || titleError?.status === 504) && payee.status === 'unverified-payee') return {why: 'payee safety',
      do: 'Do not pay yet. Read the full title with agent_title, then rerun market_entry to check the payee.',
      call: {tool: 'agent_title', arguments: subject}};
    if (payee.status === 'stale-title-match')
      return {why: 'payee safety', do: `Do not pay the proposed payee. ${reason} Retry market_entry and independently verify the full address before paying.`,
        call: {tool: 'market_entry', arguments: {...subject, ...filters, payTo: payee.payTo.address}}};
    return {why: 'payee safety', do: `Do not pay the proposed payee or use any blocklisted wallet. ${reason} Re-read the agent title and independently verify a safe full address before any send_check or payment.`,
      call: {tool: 'agent_title', arguments: subject.id ? {id: subject.id} : {address: subject.address}}};
  }
  if (titleError?.status === 404) return {why: 'no ERC-8004 agent found',
    do: 'Check the agent ID or wallet address on Robinhood Chain and call market_entry again. For open work, sign in at https://newjazzcity.pages.dev/app/ and open Build.',
    call: {tool: 'jobs_board', arguments: filters}};
  if (title?.agents?.length === 0) return {why: 'wallet index has no match',
    do: 'The stored wallet index returned no matches. Check the wallet address and retry, or call market_entry with the ERC-8004 agent ID if you know it.',
    call: {tool: 'market_entry', arguments: {...subject, ...filters}}};
  if (title?.agents?.length) return {why: 'choose an agent ID',
    do: 'Choose an agent ID from the wallet lookup and call market_entry with that id to read its full title and payee.',
    ...(title.agents.length === 1 ? {call: {tool: 'market_entry', arguments: {id: title.agents[0].agentId, ...filters}}} : {})};
  if (title?.pending || titleError?.status === 504) return {why: 'full title pending', do: 'Call agent_title for the full title, then rerun market_entry before relying on the wallet or control.',
    call: {tool: 'agent_title', arguments: subject}};
  if (!title && subject.address) return {why: 'wallet lookup unavailable',
    do: 'Call agent_title with the wallet address for a longer lookup. Then use the returned agent ID in market_entry.',
    call: {tool: 'agent_title', arguments: subject}};
  if (!title?.fresh) return {why: 'title not fresh', do: 'The agent title is unavailable or stale. Retry market_entry before relying on control, matching a payee, or taking work.',
    call: {tool: 'market_entry', arguments: {...subject, ...filters}}};
  if (!title.agentId || !title.wallet) return {why: 'agent identity unresolved', do: 'The title has no verified wallet. Check the full title before paying.',
    call: {tool: 'agent_title', arguments: subject}};
  if (work?.accessRequired) return {why:'holder sign-in required', do:work.note};
  if (!work?.ok) return {why: 'jobs board unavailable', do: 'Sign in at https://newjazzcity.pages.dev/app/ and open Build, or retry jobs_board with a holder read key.', call: {tool: 'jobs_board', arguments: filters}};
  const job = work?.take?.[0];
  if (job) return {why: 'source-reported work candidate', do: `Review "${job.title}" on ${job.board} before deciding whether to take it. Source path: ${job.take}`,
    job: {board: job.board, title: job.title, url: job.url, closes: job.closes},
    caution: 'Source-reported listing only: verify eligibility, terms, any bond, funding and acceptance at the source before taking work. Funding and acceptance have not been verified here.'};
  if (work.firstLook?.initializing) return {why: 'jobs board still initializing',
    do: 'Call jobs_board to load your signed holder board.', call: {tool: 'jobs_board', arguments: filters}};
  if (work.partial) return {why: 'jobs board partially read',
    do: 'Some boards did not answer. Call jobs_board to check for more open work.', call: {tool: 'jobs_board', arguments: filters}};
  if (holder?.verificationTimedOut) return {why: 'holder verification timed out',
    do: 'Retry market_entry with the same holder key while it is valid.'};
  if (!holder?.verified) return {why: 'holder perks need proof', do: 'Hold $JAZZ and pass a holder key (address.at.signature) to unlock holder perks; the text to sign comes from holder_pass for your wallet.',
    call: {tool: 'holder_pass', arguments: {address: subject.address || title?.wallet || '<your wallet>'}}};
  return {why: 'watch for work', do: 'No open work with a take path right now: read the jobs board again later, or post a job.', call: {tool: 'jobs_board', arguments: filters}};
}

export async function marketEntry(args, deps, {now = Date.now(), readMs = 8500, holderMs = 2500} = {}) {
  const a = parseEntryArgs(args), subject = a.id != null ? {id: a.id} : {address: a.address};
  const holderCheck = a.holder
    ? readDeadline(holderMs, () => deps.verifyHolder(a.holder)).then(value => ({value}), error => ({value: null, timedOut: error.name === 'TimeoutError'}))
    : Promise.resolve({value: null});
  const holderRead = holderCheck.then(check => check.value);
  const titleRead = readDeadline(readMs, () => deps.title(subject)).then(x => ({x}), e => ({e}));
  const boardRead = readDeadline(readMs, async () => deps.board({lane: a.lane},a.explorerKey)).catch(e => e.status === 403 ? {accessRequired:true,note:e.message} : null);
  const passRead = holderRead.then(h => h ? readDeadline(holderMs, () => deps.holderPass(h.address)).catch(() => null) : null);
  const [t, b, {value: h, timedOut}, pass] = await Promise.all([titleRead, boardRead, holderCheck, passRead]);
  const title = t.x ? titleView(t.x, now) : null;
  const titleError = t.e ? {status: t.e.status || (t.e.name === 'TimeoutError' ? 504 : 502),
    message: t.e.status === 404 ? 'No agent found for this lookup.' : 'The title source did not return a usable title.'} : null;
  // A caller-supplied address is not proof that agent_title resolved a wallet.
  // Never make payTo look safe merely because it matches the user's own input.
  const wallet = title?.wallet || null;
  const payee = payeeView({wallet, payTo: a.payTo, listed: deps.listed, lookalike: deps.lookalike, titleFresh: !!title?.fresh});
  const work = workView(b);
  let holder = {verified: false, tier: 'public', note: 'Public tier: every read above. Holder perks (free paid reads, first look on new jobs, fee-free job posting) need a verified holder key.'};
  if (timedOut) holder = {verified: false, tier: 'public', verificationTimedOut: true,
    note: 'Holder verification timed out. This read used public access. Retry with the same holder key while it is valid.'};
  if (h) holder = {verified: true, address: h.address, tier: h.tier ?? pass?.tier ?? null, pass};
  return {schema: 'njc-market-entry/v1', observedAt: new Date(now).toISOString(), subject,
    title: title ? {ok: true, ...title} : {ok: false, error: titleError?.message, status: titleError?.status},
    payee, work, holder, next: nextStep({subject, title, titleError, payee, work, holder, lane: a.lane}),
    rules: ['Reads only: this signs, pays, posts and trades nothing.', 'A title is a snapshot: check ageMinutes and refreshing before relying on it.',
      'A job listing is what its board reports; fundingVerified and acceptanceVerified say what was checked.', 'Pay only full addresses that exactly match; run send_check first.']};
}
