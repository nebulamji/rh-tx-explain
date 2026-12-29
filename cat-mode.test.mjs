// cat_mode: read a Cat's mode; auto and manual return the holder's signing steps (each an existing endpoint's own text) and
// one City link; bad input is refused; the MCP lists it and plain asks ("auto mode") find it first.
import test from 'node:test';
import assert from 'node:assert/strict';
import {catMode, cleanChange, CAT_MODE_TOOL, V0, DEFAULT_LANES, WORK_PAGE, etWhen, SITE} from './cat-mode.mjs';

const HOLDER = '0xFf122DFEC6029510aA36996ec6f5A67c84d75bDB', EPOCH = '0x' + 'd7'.repeat(32), ORIGIN = 'https://fixture.example';
// A stand-in City: the site's modes, cats and enroll, and the worker's sets, budget and autoplay texts. Records each GET.
const dig = a => 'd:' + JSON.stringify(Object.keys(a).sort().reduce((o, k) => (o[k] = a[k], o), {}));
function city({enrolled = false, oldHolder = false, modes = null, schedules = [], setsFail = false, stopFail = false, catsFail = false} = {}) {
  const seen = [];
  const site = async p => { seen.push('site ' + p); const u = new URL('https://s' + p);
    if (u.pathname === '/api/city/modes' && u.searchParams.get('sign')) { const params = JSON.parse(u.searchParams.get('params')); return {cat: 1, params, at: 1795820000, message: `New Jazz City modes\n\nCat: JazzCat #1\nParams hash: 0xabc\nAt: 1795820000`, signWith: HOLDER}; }
    if (u.pathname === '/api/city/modes') return {cat: 1, holder: HOLDER, epoch: EPOCH, modes};
    if (u.pathname === '/api/city/cats') return catsFail ? {error: 'timeout'} : {cats: enrolled || oldHolder ? [{cat: 1, holder: oldHolder ? '0xb7E5…f60b' : '0xFf12…5bDB', active: !oldHolder, until: new Date(Date.now() + 86400e3).toISOString()}] : []};
    if (u.pathname === '/api/city/enroll') return {cat: 1, holder: HOLDER, sign: {domain: {name: 'JazzCats CallBook'}, types: {}, primaryType: 'AgentGrant', message: {tokenId: '1', holder: HOLDER}}};
    throw Error('unexpected site ' + p); };
  const worker = async p => { seen.push('worker ' + p); const u = new URL(ORIGIN + p);
    if (u.pathname === '/cat/1/sets') return setsFail ? {error: 'D1 busy'} : {autoplay: schedules};
    if (u.pathname === '/cat/1/orbio/budget' && u.searchParams.get('daily')) return {sign: 'budget text', at: 1795820001};
    if (u.pathname === '/cat/1/orbio/budget') return {current: {daily: '1.00', monthly: '10.00', perCall: '0.25', left: {today: '1.00'}}};
    if (u.pathname === '/cat/1/sets/autoplay' && u.searchParams.get('stop')) return stopFail ? {error: 'no such schedule'} : {stop: u.searchParams.get('stop'), sign: 'stop text', at: 1795820003};
    if (u.pathname === '/cat/1/sets/autoplay') { const args = JSON.parse(u.searchParams.get('args')); return {set: u.searchParams.get('set'), every: u.searchParams.get('every'), args, argsDigest: dig(args), sign: 'schedule text', at: 1795820002}; }
    throw Error('unexpected worker ' + p); };
  return {deps: {site, worker, origin: ORIGIN}, seen};
}

test('read: manual when not enrolled, auto when enrolled with lanes or a schedule, and an old holder\'s enrollment never counts', async () => {
  let r = await catMode({cat: 1}, city().deps);
  assert.equal(r.now.mode, 'manual'); assert.equal(r.now.holder, HOLDER); assert.equal(r.change, undefined); assert.match(r.limits, /never spends from the Cat's wallet/);
  r = await catMode({cat: 1}, city({enrolled: true, modes: {work: ['qa']}}).deps);
  assert.equal(r.now.mode, 'auto'); assert.deepEqual(r.now.jobs.lanes, ['qa']);
  r = await catMode({cat: 1}, city({enrolled: true, modes: {work: []}}).deps);
  assert.equal(r.now.mode, 'manual', 'every lane off is manual');
  r = await catMode({cat: 1}, city({schedules: [{id: 's1', set: 'pulse', every: 'daily'}]}).deps);
  assert.equal(r.now.mode, 'auto'); assert.equal(r.now.sets[0].set, 'pulse');
  r = await catMode({cat: 1}, city({oldHolder: true}).deps);
  assert.equal(r.now.mode, 'manual'); assert.equal(r.now.jobs.enrolled, false); assert.match(r.now.jobs.note, /current holder/);
});

test('auto: modes (lanes), enroll when needed, budget, one step per new schedule, the City link; other modes kept', async () => {
  const c = city({modes: {kittens: 'weekly', work: ['reads']}, schedules: [{id: 's1', set: 'research', every: 'weekly', argsDigest: dig({})}]});
  const r = await catMode({cat: 1, mode: 'auto', lanes: ['qa', 'reads', 'qa'], budget: {daily: 1, monthly: 10, perCall: 0.25},
    sets: [{set: 'pulse', every: 'daily', args: {query: 'JAZZ'}}, {set: 'research', every: 'weekly'}]}, c.deps);
  assert.deepEqual(r.change.steps.map(s => s.id), ['modes', 'enroll', 'budget', 'autoplay:pulse']);
  const [modes, enroll, budget, play] = r.change.steps;
  assert.deepEqual(modes.post.body.params, {kittens: 'weekly', work: ['qa', 'reads']}); assert.equal(modes.post.url, 'https://newjazzcity.pages.dev/api/city/modes');
  assert.equal(modes.sign, 'personal_sign'); assert.equal(modes.post.body.signature, '<signature>');
  assert.equal(enroll.sign, 'eth_signTypedData_v4'); assert.equal(enroll.typedData.primaryType, 'AgentGrant'); assert.deepEqual(enroll.post.body.message, enroll.typedData.message);
  assert.equal(budget.post.url, ORIGIN + '/cat/1/orbio/budget'); assert.deepEqual({...budget.post.body, at: 0}, {daily: 1, monthly: 10, perCall: 0.25, at: 0, signature: '<signature>'});
  assert.equal(play.post.url, ORIGIN + '/cat/1/sets/autoplay'); assert.deepEqual(play.post.body.args, {query: 'JAZZ'});
  assert.equal(r.change.signer, HOLDER); assert.equal(r.next.wall, 'no-grant');
  assert.equal(r.next.link, null, 'schedules and a budget are not signed on the page');
  assert.equal(r.execution, false); assert.equal(r.custody, false);
  // Already enrolled: no enroll step. Defaults: reads + qa, no budget, no sets.
  const d = await catMode({cat: 1, mode: 'auto'}, city({enrolled: true}).deps);
  assert.deepEqual(d.change.steps.map(s => s.id), ['modes']); assert.deepEqual(d.change.steps[0].post.body.params.work, [...DEFAULT_LANES].sort());
});

test('manual: every lane off and a stop for each schedule; the enrollment itself stays (it takes nothing)', async () => {
  const r = await catMode({cat: 1, mode: 'manual'}, city({enrolled: true, modes: {work: ['qa'], calls: 'on'}, schedules: [{id: 's1', set: 'pulse', every: 'daily'}, {id: 's2', set: 'token', every: '12h'}]}).deps);
  assert.deepEqual(r.change.steps.map(s => s.id), ['modes', 'stop:s1', 'stop:s2']);
  assert.deepEqual(r.change.steps[0].post.body.params, {work: [], calls: 'on'});
  assert.deepEqual(r.change.steps[1].post.body, {stop: 's1', at: 1795820003, signature: '<signature>'});
  assert.match(r.next.link, /need=grant&cat=1&mode=manual/);
});

test('bad input is refused, never trimmed', () => {
  for (const [a, re] of [[{mode: 'turbo'}, /auto or manual/], [{mode: 'auto', lanes: ['trading']}, /lanes/], [{mode: 'auto', lanes: 'qa'}, /lanes/],
    [{mode: 'auto', sets: [{set: 'trade', every: 'daily'}]}, /set is one of/], [{mode: 'auto', sets: [{set: 'pulse', every: 'hourly'}]}, /every/],
    [{mode: 'auto', sets: Array(V0.sets + 1).fill({set: 'pulse', every: 'daily'})}, /at most/], [{mode: 'auto', sets: [{set: 'pulse', every: 'daily', args: 'x'}]}, /args/],
    [{mode: 'auto', budget: {daily: 6, monthly: 10, perCall: 0.25}}, /budget.daily/], [{mode: 'auto', budget: {daily: 1, monthly: 10, perCall: 0.5}}, /budget.perCall/],
    [{mode: 'auto', budget: {daily: 2, monthly: 1, perCall: 0.1}}, /perCall ≤ daily ≤ monthly/]])
    assert.throws(() => cleanChange(a), re, JSON.stringify(a));
  return assert.rejects(catMode({cat: 0}, city().deps), /cat is a JazzCat number/);
});

test('the words: no return talk, and it says it never trades or spends the Cat\'s wallet', async () => {
  const r = await catMode({cat: 1, mode: 'auto'}, city().deps), text = JSON.stringify({d: CAT_MODE_TOOL.description, l: r.limits, n: {...r.next, link: ''}, s: r.change.steps.map(s => s.what)});
  assert.doesNotMatch(text, /\b(apy|apr|yield|returns?|profit|guarantee|passive income)\b/i);
  assert.match(CAT_MODE_TOOL.description, /never trades/); assert.match(CAT_MODE_TOOL.description, /not staking/);
});

test('through the MCP: listed in the full list, found first for plain asks, refuses a bad cat', async () => {
  const {default: worker} = await import('./worker.mjs');
  const mcp = body => worker.fetch(new Request('https://fixture.example/mcp' + (body.q || ''), {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, ...body.m})}), {}, {}).then(r => r.json());
  const full = (await mcp({q: '?full=1', m: {method: 'tools/list'}})).result.tools;
  assert.ok(full.some(t => t.name === 'cat_mode'));
  assert.ok((await mcp({m: {method: 'tools/list'}})).result.tools.length <= 15, 'the everyday list stays short');
  for (const q of ['auto mode', 'put my cat to work', 'manual mode', 'staking']) {
    const f = (await mcp({m: {method: 'tools/call', params: {name: 'find_tool', arguments: {query: q}}}})).result.structuredContent;
    assert.equal(f.tools[0].name, 'cat_mode', q);
  }
  const bad = (await mcp({m: {method: 'tools/call', params: {name: 'run_tool', arguments: {name: 'cat_mode', arguments: {cat: 99999}}}}})).result;
  assert.equal(bad.isError, true); assert.match(bad.content[0].text, /JazzCat number/);
});

test('review round 1: a failed schedule read is never "no schedules"; a stop that fails is loud; same set+cadence with other args is a new schedule', async () => {
  await assert.rejects(catMode({cat: 1, mode: 'manual'}, city({setsFail: true}).deps), /can't be prepared safely/);
  await assert.rejects(catMode({cat: 1, mode: 'auto', sets: [{set: 'pulse', every: 'daily', args: {query: 'x'}}]}, city({setsFail: true}).deps), /can't be prepared safely/);
  const lanesOnly = await catMode({cat: 1, mode: 'auto'}, city({setsFail: true, enrolled: true}).deps);
  assert.deepEqual(lanesOnly.change.steps.map(s => s.id), ['modes'], 'lanes only needs no schedule read');
  const read = await catMode({cat: 1}, city({setsFail: true}).deps);
  assert.equal(read.now.sets, null); assert.match(read.now.setsNote, /Could not read/);
  assert.equal(read.now.mode, 'unknown', 'no lanes and unreadable schedules is unknown, never manual');
  assert.equal((await catMode({cat: 1}, city({setsFail: true, enrolled: true, modes: {work: ['qa']}}).deps)).now.mode, 'auto', 'a lane on is auto either way');
  await assert.rejects(catMode({cat: 1, mode: 'manual'}, city({stopFail: true, schedules: [{id: 's1', set: 'pulse', every: 'daily', argsDigest: dig({query: 'a'})}]}).deps), /stop text/);
  const running = [{id: 's1', set: 'pulse', every: 'daily', argsDigest: dig({query: 'JAZZ'})}];
  const other = await catMode({cat: 1, mode: 'auto', sets: [{set: 'pulse', every: 'daily', args: {query: 'ETH'}}]}, city({enrolled: true, schedules: running}).deps);
  assert.deepEqual(other.change.steps.map(s => s.id), ['modes', 'autoplay:pulse'], 'a pulse on another query is its own schedule');
  const sameOne = await catMode({cat: 1, mode: 'auto', sets: [{set: 'pulse', every: 'daily', args: {query: 'JAZZ'}}]}, city({enrolled: true, schedules: running}).deps);
  assert.deepEqual(sameOne.change.steps.map(s => s.id), ['modes'], 'the same set, cadence and args is already running');
});

test('P1-6: cat_mode signs the daily cap into the modes; out-of-range caps are refused; now shows the ledger', async () => {
  assert.throws(() => cleanChange({mode: 'auto', cap: 26}), /cap is the daily cap/);
  assert.throws(() => cleanChange({mode: 'auto', cap: -1}), /cap is the daily cap/);
  const r = await catMode({cat: 1, mode: 'auto', cap: 2}, city({enrolled: true}).deps);
  assert.equal(r.change.steps[0].post.body.params.maxSpendUsdgPerDay, 2); assert.match(r.change.steps[0].what, /Daily cap across every spend: \$2/);
  const c = city(); const w = c.deps.worker;
  c.deps.worker = async p => p === '/cat/1/spend' ? {day: '2026-11-28', cap: '2.00', spent: {orbio: '0.50', other: '0.25', total: '0.75'}, left: '1.25', rule: 'x'} : w(p);
  const now = await catMode({cat: 1}, c.deps);
  assert.deepEqual(now.now.spend.spent, {orbio: '0.50', other: '0.25', total: '0.75'}); assert.equal(now.now.spend.left, '1.25');
});

test('review round 2: the City link carries exactly what the page can sign (mode, lanes, cap); schedules or a budget get none', async () => {
  const a = await catMode({cat: 1, mode: 'auto', lanes: ['qa']}, city({enrolled: true}).deps);
  assert.equal(a.next.link, 'https://jazz.bot/get/?need=grant&cat=1&mode=auto&lanes=qa&return=agent');
  const d = await catMode({cat: 1, mode: 'auto'}, city({enrolled: true}).deps);
  assert.match(d.next.link, /lanes=qa%2Creads|lanes=qa,reads/);
  const m = await catMode({cat: 1, mode: 'manual'}, city({enrolled: true}).deps);
  assert.equal(m.next.link, 'https://jazz.bot/get/?need=grant&cat=1&mode=manual&return=agent');
  const s = await catMode({cat: 1, mode: 'auto', sets: [{set: 'pulse', every: 'daily', args: {query: 'x'}}]}, city({enrolled: true}).deps);
  assert.equal(s.next.link, null); assert.ok(!s.next.options.some(o => /City page/.test(o.do)));
});

test('P1-6 + round 2: a signed cap rides in the City link', async () => {
  const a = await catMode({cat: 1, mode: 'auto', lanes: ['qa'], cap: 2}, city({enrolled: true}).deps);
  assert.equal(a.next.link, 'https://jazz.bot/get/?need=grant&cat=1&mode=auto&lanes=qa&cap=2&return=agent');
});

test('review round 4: an unreadable enrollment list is unknown, never manual; schedules must fit under the limit or none is prepared', async () => {
  const r = await catMode({cat: 1}, city({catsFail: true}).deps);
  assert.equal(r.now.mode, 'unknown'); assert.equal(r.now.jobs.enrolled, null); assert.match(r.now.jobs.note, /Could not read/);
  assert.equal((await catMode({cat: 1}, city({catsFail: true, modes: {work: []}}).deps)).now.mode, 'manual', 'every lane off is manual even unread');
  await assert.rejects(catMode({cat: 1, mode: 'auto'}, city({catsFail: true}).deps), /can't be prepared safely/);
  const three = ['a', 'b', 'c'].map((q, i) => ({id: 's' + i, set: 'pulse', every: 'daily', argsDigest: dig({query: q})}));
  await assert.rejects(catMode({cat: 1, mode: 'auto', sets: [{set: 'pulse', every: 'daily', args: {query: 'd'}}]}, city({enrolled: true, schedules: three}).deps),
    e => e.code === 409 && /limit of 3/.test(e.message));
  const two = three.slice(0, 2);
  await assert.rejects(catMode({cat: 1, mode: 'auto', sets: [{set: 'pulse', every: 'daily', args: {query: 'x'}}, {set: 'token', every: 'weekly', args: {}}]}, city({enrolled: true, schedules: two}).deps), /limit of 3/);
  const ok = await catMode({cat: 1, mode: 'auto', sets: [{set: 'pulse', every: 'daily', args: {query: 'a'}}, {set: 'token', every: 'weekly', args: {}}]}, city({enrolled: true, schedules: two}).deps);
  assert.deepEqual(ok.change.steps.map(x => x.id), ['modes', 'autoplay:token'], 'one already running, one new: fits');
});

test('all Cats mode uses one wallet signature and never loops through per-Cat endpoints', async () => {
  const {isActionCall} = await import('./worker.mjs');
  assert.equal(isActionCall('cat_mode', {all: true, mode: 'auto'}), true);
  const issuedAt = new Date().toISOString(), deadline = new Date(Date.parse(issuedAt) + 120_000).toISOString();
  const until = new Date(Date.parse(issuedAt) + 30 * 86400e3).toISOString(), nonce = '0b1c2d3e-0000-4000-8000-000000000000';
  const et = new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',hour12:true});
  const display = et.format(new Date(until)) + ' ET';
  const urls = [], deps = {site: async url => {
    urls.push(url);
    const catIds = Array.from({length: 15}, (_, index) => index + 1);
    return {holder: HOLDER, cats: 15, catIds, planVersion: 2,
      message: ['New Jazz City activation','','Site: https://newjazzcity.pages.dev',`Holder: ${HOLDER}`,'Network: Robinhood Chain',
        `Put these JazzCats to work: ${catIds.map(id => '#'+id).join(', ')}.`,
        `The City can match them to jobs they can do and deliver that work until ${display}.`,
        'This replaces existing City Jobs enrollments and their end dates. Any work limits you already set still apply. Use the City’s stop-all option to end this enrollment early. Pay lands in each Cat’s own wallet when released.',
        'This signature cannot move funds, approve a token or spend from any wallet. There is no gas charge.', `Nonce: ${nonce}`].join('\n'),
      issuedAt, until, signBefore: deadline, nonce};
  }};
  const link = await catMode({all: true, mode: 'auto'}, deps);
  assert.equal(link.signatures, undefined);
  assert.equal(link.link, undefined);
  assert.match(link.next, /Which wallet/);
  assert.equal(urls.length, 0);
  const plan = await catMode({all: true, mode: 'auto', holder: HOLDER}, deps);
  assert.equal(plan.cats, 15);
  assert.equal(plan.signatures, 1);
  assert.match(plan.untilDisplay, / ET$/);
  assert.equal(plan.sign, undefined, 'only the Pages wallet interface builds the signing request');
  assert.match(plan.next, /sign once/i);
  // the plan, then the City's one enrollment list for the Cats' current end dates (12-29): never a per-Cat endpoint
  assert.deepEqual(urls, ['/api/city/activate?holder=' + HOLDER, '/api/city/cats']);
  await assert.rejects(catMode({all: true, cat: 1, mode: 'auto'}, deps), /without an individual Cat/);
  const phrase = (await import('./find-phrases.mjs')).PHRASES.find(p => p.re.test('Put all my Cats to work'));
  assert.equal(phrase.id, 'all-cats-work');
  assert.ok(phrase.re.test('Put all of my Cats to work'));
  assert.equal(phrase.re.test('Put all my Cats to work on a portrait'), false);
  const legacy = await catMode({all: true, mode: 'auto', holder: HOLDER}, {site: async () => ({cats: 15, message: 'old'})});
  assert.match(legacy.error, /Cat list could not be verified/);
  assert.equal(legacy.sign, undefined);
  assert.equal(legacy.link, undefined);
  const expired = await catMode({all: true, mode: 'auto', holder: HOLDER}, {site: async () => ({...await deps.site('expired'), signBefore: '2026-01-01'})});
  assert.match(expired.error, /deadline has passed/);
  assert.equal(phrase.re.test('Set all my Cats to manual mode'), false);
  assert.equal(phrase.re.test('Activate all my Cats’ wallets'), false);
  assert.ok(phrase.unless.test('Put my Cats #1 and #2 to work'));
  assert.ok(phrase.unless.test('Put all my Cats except one to work'));
  assert.ok(phrase.unless.test('Don’t put all my Cats to work'));
  assert.ok(phrase.unless.test('Stop sending my Cats to work'));
  assert.equal(phrase.re.test('Enroll all my Cats in staking'), false);
  assert.equal(phrase.re.test('Enroll all my Cats in City Guard'), false);
  const partial = {site: async () => ({...await deps.site('partial'), message:'Put these JazzCats to work: #1.'})};
  await assert.rejects(catMode({all:true,mode:'auto',holder:HOLDER},partial), /unfamiliar consent text/);
  assert.ok(phrase.re.test('Turn on auto mode for all my Cats'));
  assert.ok(phrase.re.test('Set all my Cats to auto mode'));
  assert.ok(phrase.re.test('Put all my Cats into auto mode'));
  await assert.rejects(catMode({all: true, mode: 'auto', until: 'tomorrow'}, deps), /duration/);
  const empty = await catMode({all: true, mode: 'auto', holder: HOLDER}, {site: async () => ({cats: 0})});
  assert.match(empty.error, /wallet holds no eligible JazzCats/);
});

test('whole-wallet discovery stays off until Pages serves the exact-list plan', async () => {
  const {default: worker} = await import('./worker.mjs');
  const real = globalThis.fetch;
  let version;
  globalThis.fetch = async url => {
    assert.equal(String(url), 'https://newjazzcity.pages.dev/api/city');
    return Response.json({wholeWalletActivationVersion: version});
  };
  const find = async () => {
    const request = new Request('https://fixture.example/mcp', {method: 'POST',
      body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: {name: 'find_tool', arguments: {query: 'Put all of my Cats to work'}}})});
    const response = await worker.fetch(request, {}, {waitUntil() {}});
    return (await response.json()).result.structuredContent;
  };
  try {
    const old = await find();
    assert.deepEqual(old.tools, []);
    assert.match(old.next, /unavailable/);
    version = 2;
    const current = await find();
    assert.equal(current.tools[0].name, 'cat_mode');
    assert.match(current.note, /one signature/);
  } finally { globalThis.fetch = real; }
});

// Renewal readback 12-29: holder Cats stop Fri, Jan 1, 4:59 PM ET. cat_mode linked newjazzcity.pages.dev/work/, which bounces
// a holder to the app home (their sign-in is on jazz.bot), and never said when the Cats stop. The work link is
// https://jazz.bot/work/; a known end date is said in plain words, ET, with "one free signature keeps all your Cats working
// 30 more days". The consent text and what is signed are unchanged.
const wholeWallet = ({ids = [1, 2, 3], rows = null, catsFail = false} = {}) => {
  const issuedAt = new Date().toISOString(), until = new Date(Date.parse(issuedAt) + 30 * 86400e3).toISOString(), nonce = '0b1c2d3e-0000-4000-8000-000000000000';
  const display = new Intl.DateTimeFormat('en-US', {timeZone: 'America/New_York', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true}).format(new Date(until)) + ' ET';
  const message = ['New Jazz City activation', '', 'Site: https://newjazzcity.pages.dev', `Holder: ${HOLDER}`, 'Network: Robinhood Chain',
    `Put these JazzCats to work: ${ids.map(id => '#' + id).join(', ')}.`, `The City can match them to jobs they can do and deliver that work until ${display}.`,
    'This replaces existing City Jobs enrollments and their end dates. Any work limits you already set still apply. Use the City’s stop-all option to end this enrollment early. Pay lands in each Cat’s own wallet when released.',
    'This signature cannot move funds, approve a token or spend from any wallet. There is no gas charge.', `Nonce: ${nonce}`].join('\n');
  const plan = {holder: HOLDER, cats: ids.length, catIds: ids, planVersion: 2, message, issuedAt, until, signBefore: new Date(Date.parse(issuedAt) + 120_000).toISOString(), nonce};
  const seen = [];
  return {plan, seen, deps: {site: async p => { seen.push(p);
    if (p.startsWith('/api/city/activate')) return plan;
    if (p === '/api/city/cats') { if (catsFail) throw Error('timeout'); return {cats: rows ?? []}; }
    throw Error('unexpected site ' + p); }}};
};

test('etWhen: a Cat\'s end date in plain words, New York time', () => {
  assert.equal(etWhen(Date.parse('2027-01-01T21:59:00Z')), 'Fri, Jan 1, 4:59 PM ET');
  assert.equal(etWhen(Date.parse('2027-01-03T04:12:00Z')), 'Sat, Jan 2, 11:12 PM ET', 'the ET day, not the UTC one');
  assert.doesNotMatch(etWhen(Date.now()), /[^\x20-\x7E]/, 'plain spaces only');
});

test('every holder-facing work link is https://jazz.bot/work/; the consent text still names the site it always did', async () => {
  assert.equal(WORK_PAGE, 'https://jazz.bot/work/');
  assert.equal(SITE, 'https://newjazzcity.pages.dev', 'the consent text and API urls are unchanged');
  const w = wholeWallet(), plan = await catMode({all: true, mode: 'auto', holder: HOLDER}, w.deps);
  assert.equal(plan.link, WORK_PAGE); assert.ok(plan.next.includes(WORK_PAGE));
  assert.equal(plan.signatures, 1); assert.equal(plan.sign, undefined, 'still nothing signed here');
  const closed = await catMode({all: true, mode: 'auto', holder: HOLDER}, {site: async () => ({cats: 0})});
  const failed = await catMode({all: true, mode: 'auto', holder: HOLDER}, {site: async () => ({error: 'busy'})});
  assert.equal(closed.link, WORK_PAGE); assert.equal(failed.link, WORK_PAGE);
  await assert.rejects(catMode({all: true, mode: 'auto', holder: HOLDER}, {site: async () => ({...w.plan, message: 'other'})}), e => e.message.includes(WORK_PAGE));
  const read = await catMode({cat: 1}, city({enrolled: true, modes: {work: ['qa']}}).deps);
  for (const r of [plan, closed, failed, read]) assert.doesNotMatch(JSON.stringify(r), /pages\.dev\/work/);
});

test('whole wallet: the Cats\' end date in plain words ET, and one free signature keeps them working 30 more days', async () => {
  const soon = Date.now() + 3 * 86400e3, later = soon + 30 * 3600e3, renewed = Date.now() + 30 * 86400e3;
  const row = (cat, until, holder = '0xFf12…5bDB', active = true) => ({cat, holder, active, until: new Date(until).toISOString()});
  // every Cat stops at the same time (the readback: 12 of 13 Cats, Fri, Jan 1, 4:59 PM ET)
  let w = wholeWallet({rows: [row(1, soon), row(2, soon), row(3, soon), row(9, soon - 3600e3)]});
  let p = await catMode({all: true, mode: 'auto', holder: HOLDER}, w.deps);
  assert.equal(p.workingUntilDisplay, etWhen(soon)); assert.equal(p.workingUntil, new Date(soon).toISOString());
  assert.equal(p.renew, `One free signature keeps all 3 of your Cats working 30 more days, until ${etWhen(Date.parse(w.plan.until))}.`);
  assert.equal(p.next, `Your Cats are working until ${etWhen(soon)}. ${p.renew} Open https://jazz.bot/work/, check the full wallet address, Cats and end date on the fresh plan, and sign once in your own wallet.`);
  assert.ok(Math.abs(Date.parse(w.plan.until) - renewed) < 60e3);
  // different end dates: the first to stop is named
  w = wholeWallet({rows: [row(1, soon), row(2, later), row(3, later)]});
  p = await catMode({all: true, mode: 'auto', holder: HOLDER}, w.deps);
  assert.ok(p.next.startsWith(`Your Cats are working; the first stops ${etWhen(soon)}. One free signature keeps all 3 of your Cats working 30 more days`), p.next);
  // some Cats aren't working, or a row is another holder's, inactive or already over: never counted as working
  w = wholeWallet({rows: [row(1, soon), row(2, later, '0xb7E5…f60b'), row(3, later, '0xFf12…5bDB', false), row(4, soon)]});
  p = await catMode({all: true, mode: 'auto', holder: HOLDER}, w.deps);
  assert.ok(p.next.startsWith(`1 of your 3 Cats are working; the first stops ${etWhen(soon)}.`), p.next);
  // one Cat
  w = wholeWallet({ids: [5], rows: [row(5, soon)]});
  p = await catMode({all: true, mode: 'auto', holder: HOLDER}, w.deps);
  assert.equal(p.renew, `One free signature keeps your Cat working 30 more days, until ${etWhen(Date.parse(w.plan.until))}.`);
  assert.ok(p.next.startsWith(`Your Cat is working until ${etWhen(soon)}. ${p.renew}`), p.next);
  // the end dates can't be read, or none is working: no end-date sentence, the same plan and renewal
  for (const opts of [{catsFail: true}, {rows: []}, {rows: [row(1, Date.now() - 1000)]}]) {
    w = wholeWallet(opts); p = await catMode({all: true, mode: 'auto', holder: HOLDER}, w.deps);
    assert.equal(p.workingUntil, undefined); assert.ok(p.next.startsWith('One free signature keeps all 3 of your Cats working 30 more days'), p.next);
    assert.equal(p.signatures, 1); assert.equal(p.cats, 3);
  }
});

test('one Cat: when it works City Jobs, its end date in plain words ET and the one-signature renewal', async () => {
  const r = await catMode({cat: 1}, city({enrolled: true, modes: {work: ['qa']}}).deps);
  const until = Date.parse(r.now.jobs.until);
  assert.equal(r.now.jobs.untilDisplay, etWhen(until));
  assert.deepEqual(r.renew, {say: `JazzCat #1 is working until ${etWhen(until)}. One free signature keeps all your Cats working 30 more days.`,
    link: 'https://jazz.bot/work/', then: {tool: 'cat_mode', arguments: {all: true, holder: HOLDER, mode: 'auto'}}});
  assert.equal((await catMode({cat: 1}, city().deps)).renew, undefined, 'not enrolled: no end date to say');
  assert.equal((await catMode({cat: 1}, city({enrolled: true, modes: {work: []}}).deps)).renew, undefined, 'every lane off: not working');
  assert.equal((await catMode({cat: 1}, city({oldHolder: true}).deps)).renew, undefined, 'an old holder\'s enrollment: not working');
  assert.equal((await catMode({cat: 1}, city({catsFail: true}).deps)).renew, undefined, 'unread enrollments: no claim');
});
