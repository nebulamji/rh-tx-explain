// Read-only by default (slime's review, P0-2b): every tool is annotated (readOnlyHint, destructiveHint); action tools are
// listed only with ?actions=on (or x-njc-actions: on); a named action call without it runs with a notice (MCP_ACTIONS=warn,
// the default) or is refused (MCP_ACTIONS=enforce); run_tool honours the same rule; find_tool marks what needs the opt-in.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker, {ACTIONS, ACTION_MODES, isAction, annotate, isActionTool} from './worker.mjs';
const ctx = {waitUntil: () => {}}, base = {JAZZ_TOKEN: '0x1f243c6638a6becd787f326b240227687a3835bc', USAGE: {get: async () => null, put: async () => {}}, QDB: {prepare: () => ({bind: () => ({first: async () => null, run: async () => ({}), all: async () => ({results: []})}), all: async () => ({results: []})})}};
const rpc = (env, body, q = '', headers = {}) => worker.fetch(new Request('https://example.com/mcp' + q, {method: 'POST', headers, body: JSON.stringify({jsonrpc: '2.0', id: 1, ...body})}), env, ctx).then(r => r.json());
test('every action name is a real tool, and every listed tool is annotated', async () => {
  const all = (await rpc(base, {method: 'tools/list', params: {}}, '?full=1&actions=on')).result.tools, names = new Set(all.map(t => t.name));
  for (const n of Object.keys(ACTIONS)) assert.ok(names.has(n), `ACTIONS names a tool that doesn't exist: ${n}`);
  for (const n of Object.keys(ACTION_MODES)) assert.ok(names.has(n), `ACTION_MODES names a tool that doesn't exist: ${n}`);
  // Tools that declare readOnlyHint false themselves (the Lab's writes, record_action) are actions without an ACTIONS entry.
  const DECLARED = ['lab_enter', 'lab_submit', 'record_action'];
  for (const n of DECLARED) assert.equal(all.find(t => t.name === n)?.annotations.readOnlyHint, false, n + ' declares itself an action');
  for (const t of all) { assert.equal(typeof t.annotations?.readOnlyHint, 'boolean', t.name); assert.equal(t.annotations.readOnlyHint, !isAction(t.name) && !ACTION_MODES[t.name] && t.name !== 'run_tool' && !DECLARED.includes(t.name), t.name); }
  const plain = (await rpc(base, {method: 'tools/list'}, '?full=1')).result.tools;
  for (const name of ['bull_deal', 'bull_release', 'buy_jazz', 'mint_jazzcats', 'cat_trade', 'qhooks_trade',
    'qhooks_launch', 'montra_launch', 'pump_launch', 'pons_launch', 'morpho_plan', 'upoch_plan',
    'stake_kit_setup', 'stake_kit_tx', 'cat_register_tx', 'cat_call_plan']) {
    assert.equal(plain.find(t => t.name === name)?.annotations.readOnlyHint, true, name);
    assert.equal(plain.find(t => t.name === name)?.annotations.destructiveHint, false, name);
  }
  assert.equal(all.find(t => t.name === 'take_job').annotations.destructiveHint, false);
  assert.equal(all.find(t => t.name === 'cat_self').annotations.readOnlyHint, true);
});
test('read-only by default: action tools are listed only with the opt-in', async () => {
  for (const q of ['', '?full=1']) { const ts = (await rpc(base, {method: 'tools/list', params: {}}, q)).result.tools; assert.ok(ts.length > 0); assert.ok(!ts.some(t => isAction(t.name)), q); }
  const on = (await rpc(base, {method: 'tools/list', params: {}}, '', {'x-njc-actions': 'on'})).result.tools; assert.ok(on.some(t => isAction(t.name)), 'the header opts in too');
});
test('a named action call without the opt-in: a notice (warn) or a refusal (enforce); run_tool the same', async () => {
  const args = {poster: '0x' + '1'.repeat(40), title: 't', spec: 's', amount: '1'};
  const real = globalThis.fetch; globalThis.fetch = async () => Response.json({message: 'New Jazz City job', at: 1});
  try {
    const warn = await rpc(base, {method: 'tools/call', params: {name: 'post_job', arguments: args}});
    assert.match(warn.result._meta['newjazzcity/notice'], /off by default.*It ran this time/); assert.match(warn.result.content.at(-1).text, /^Notice: post_job prepares/);
    const enforce = await rpc({...base, MCP_ACTIONS: 'enforce'}, {method: 'tools/call', params: {name: 'post_job', arguments: args}});
    assert.equal(enforce.result.isError, true); assert.match(enforce.result.content[0].text, /to enable actions, connect with \?actions=on.*Nothing was prepared/);
    const viaRun = await rpc({...base, MCP_ACTIONS: 'enforce'}, {method: 'tools/call', params: {name: 'run_tool', arguments: {name: 'post_job', arguments: args}}});
    assert.equal(viaRun.result.isError, true, 'run_tool honours it');
    const opted = await rpc({...base, MCP_ACTIONS: 'enforce'}, {method: 'tools/call', params: {name: 'post_job', arguments: args}}, '?actions=on');
    assert.ok(!opted.result.isError && !opted.result._meta?.['newjazzcity/notice'], 'with the opt-in it runs, no notice');
    const read = await rpc({...base, MCP_ACTIONS: 'enforce'}, {method: 'tools/call', params: {name: 'find_tool', arguments: {query: 'trade a coin'}}});
    const found = read.result.structuredContent.tools; assert.ok(found.every(t => t.annotations), 'find_tool annotates');
    assert.ok(found.filter(t => isAction(t.name)).every(t => /actions=on/.test(t.needsActions)));
  } finally { globalThis.fetch = real; }
});

test('Codex #242: a tool whose argument selects an acting mode is gated on that mode; run_tool is annotated conservatively', async () => {
  const enforce = {...base, MCP_ACTIONS: 'enforce'};
  const ro = (await rpc(base, {method: 'tools/list', params: {}}, '?full=1')).result.tools, by = n => ro.find(t => t.name === n);
  assert.ok(by('sealed_calls') && by('cat_mode'), 'listed on a read-only connection for their read');
  assert.equal(by('sealed_calls').annotations.readOnlyHint, false); assert.equal(by('cat_mode').annotations.destructiveHint, true);
  assert.deepEqual(by('run_tool').annotations, {title: by('run_tool').title || 'run_tool', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true});
  assert.equal(by('find_tool').annotations.readOnlyHint, true);
  assert.ok(!by('relay_message'), 'relay_message prepares a signature: an action');
  const refused = r => r.result?.isError === true && /to enable actions, connect with \?actions=on/.test(r.result.content[0].text);
  for (const action of ['register', 'message']) assert.ok(refused(await rpc(enforce, {method: 'tools/call', params: {name: 'sealed_calls', arguments: {action, wallet: '0x' + '1'.repeat(40)}}})), action);
  assert.ok(refused(await rpc(enforce, {method: 'tools/call', params: {name: 'cat_mode', arguments: {cat: 1, mode: 'auto'}}})));
  assert.ok(refused(await rpc(enforce, {method: 'tools/call', params: {name: 'cat_intel', arguments: {cat: 4, price: 1}}})), 'cat_intel with a price prepares a sale offer (Codex #242)');
  assert.ok(refused(await rpc(enforce, {method: 'tools/call', params: {name: 'run_tool', arguments: {name: 'cat_mode', arguments: {cat: 1, mode: 'manual'}}}})), 'through run_tool too');
  const real = globalThis.fetch; globalThis.fetch = async () => Response.json({error: 'offline'});
  try {
    for (const [name, args] of [['sealed_calls', {action: 'read'}], ['sealed_calls', {}], ['cat_mode', {cat: 1}], ['cat_intel', {cat: 4}]]) assert.ok(!refused(await rpc(enforce, {method: 'tools/call', params: {name, arguments: args}})), `${name} ${JSON.stringify(args)} reads`);
    const found = (await rpc(base, {method: 'tools/call', params: {name: 'find_tool', arguments: {query: 'sealed calls early access'}}})).result.structuredContent.tools;
    assert.match(found.find(t => t.name === 'sealed_calls')?.needsActions || '', /register.*needs \?actions=on; reading it doesn't/);
  } finally { globalThis.fetch = real; }
});

test('a tool that declares readOnlyHint false is an action; a declaration only makes a tool stricter', () => {
  const lab = {name: 'lab_enter', title: 'Enter the Lab', annotations: {readOnlyHint: false, destructiveHint: false}};
  assert.equal(isActionTool(lab), true); assert.equal(annotate(lab).annotations.readOnlyHint, false);
  const spender = {name: 'x_spend', annotations: {readOnlyHint: false, destructiveHint: true}};
  assert.equal(annotate(spender).annotations.destructiveHint, true);
  const claimsRead = {name: 'award_job', annotations: {readOnlyHint: true, destructiveHint: false}};
  assert.equal(annotate(claimsRead).annotations.readOnlyHint, false, 'ACTIONS wins over a looser declaration');
  assert.equal(annotate(claimsRead).annotations.destructiveHint, true);
  assert.equal(isActionTool({name: 'lab_board', annotations: {readOnlyHint: true}}), false);
});

// Rebased onto main 11-28 (tools added after #242): bull_release prepares a Bull release (money moves once signed), so it
// is a destructive action; the Lab tools and record_action declare readOnlyHint false themselves; city_map only reads.
test('unsigned release steps are public and record writes still require actions', async () => {
  const {default: worker, ACTIONS} = await import('./worker.mjs');
  assert.equal(ACTIONS.bull_release, undefined);
  const list = async q => (await (await worker.fetch(new Request('https://x.example/mcp' + q, {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/list'})}), {}, {})).json()).result.tools;
  const ro = await list('?full=1'), all = await list('?full=1&actions=on');
  for (const n of ['lab_enter', 'lab_submit', 'record_action']) assert.ok(!ro.some(t => t.name === n) && all.some(t => t.name === n), n + ' is listed only with actions on');
  const br = all.find(t => t.name === 'bull_release');
  assert.equal(br.annotations.readOnlyHint, true); assert.equal(br.annotations.destructiveHint, false);
  assert.ok(ro.some(t => t.name === br.name));
  for (const n of ['city_map', 'lab_status', 'lab_board']) { const t = ro.find(x => x.name === n); assert.ok(t, n + ' listed read-only'); assert.equal(t.annotations.readOnlyHint, true); }
});

// Codex #242 (02:37Z): holder_pass's holder-key text and meow-link text are signature preparation. On a read-only
// connection under enforce they're left out (signFrom still points at the site); with the opt-in they're included.
test('holder_pass: signing texts only with the opt-in under enforce; the read itself always works', async () => {
  const {holderPassReadOnly, hasSignTexts} = await import('./worker.mjs');
  const full = {tier: 'Member', next_steps: [{do: 'buy $JAZZ', call: {tool: 'buy_jazz'}}, {do: 'use the holder key', sign: 'text', at: 1, signFrom: 'https://s/api/city/holder?address=0xa', send: 'header'}, {do: 'get paid for meows', post: '/meows/link', sign: 'link'}]};
  assert.equal(hasSignTexts(full), true);
  const ro = holderPassReadOnly(full);
  assert.equal(hasSignTexts(ro), false); assert.equal(ro.tier, 'Member');
  assert.equal(ro.next_steps[1].signFrom, 'https://s/api/city/holder?address=0xa'); assert.match(ro.next_steps[1].needsActions, /actions=on.*signFrom/);
  assert.equal(ro.next_steps[1].at, undefined); assert.deepEqual(ro.next_steps[0], full.next_steps[0]);
  assert.equal(hasSignTexts({next_steps: [{do: 'x'}]}), false);
});

// Codex #242 (06:17Z): cat_orbio's credit mode prepares USDG approvals and an Exchange buyAndActivate that spends the
// holder's funds, so the tool is destructive.
test('cat_orbio is a destructive action (its credit mode spends the holder\'s USDG)', async () => {
  const {ACTIONS} = await import('./worker.mjs');
  assert.equal(ACTIONS.cat_orbio, true);
});

// Merged with main 11-28: the tools main added since #242. cat_name acts (signature + an unsigned $JAZZ burn transfer)
// only with name, clear or tx; agent_flow, agent_flow_full (a paid read) and cat_graph only read.
test('main\'s new tools: cat_name is a destructive action (it has no read); agent_flow, agent_flow_full and cat_graph read', async () => {
  const {isActionCall, ACTION_MODES} = await import('./worker.mjs');
  // Codex on #242 (journey): every cat_name call prepares a naming or clearing signature and an unsigned $JAZZ burn.
  assert.equal(ACTIONS.cat_name, true); assert.equal(ACTION_MODES.cat_name, undefined, 'not a mode: there is no read branch');
  for (const a of [{cat: 1}, {cat: 1, name: 'Bird'}, {cat: 1, clear: true}, {cat: 1, tx: '0x' + 'a'.repeat(64)}]) assert.equal(isActionCall('cat_name', a), true, JSON.stringify(a));
  assert.equal(annotate({name: 'cat_name', title: 'x'}).annotations.destructiveHint, true);
  for (const n of ['agent_flow', 'agent_flow_full', 'cat_graph']) assert.equal(isActionCall(n, {}), false, n);
});

test('Codex on #242 (journey): the brief says what warn and enforce do; the full list includes actions; market_entry gates its holder pass', async () => {
  const env = {}, ctx = {waitUntil() {}};
  const brief = await (await worker.fetch(new Request('https://x.example/llms.txt'), env, ctx)).text();
  assert.match(brief, /listed only when you opt in/); assert.match(brief, /In warn mode a direct action call still runs with a notice. In enforce mode it is refused without the opt-in/);
  const self = await (await worker.fetch(new Request('https://x.example/mcp', {method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 2, method: 'tools/call', params: {name: 'njc_self', arguments: {}}})}), env, ctx)).json();
  const ep = self.result.structuredContent.endpoints;
  assert.equal(ep.fullToolList, 'https://x.example/mcp?full=1&actions=on'); assert.equal(ep.readOnlyToolList, 'https://x.example/mcp?full=1');
  const {holderPassReadOnly} = await import('./worker.mjs');
  const pass = {next_steps: [{do: 'sign the holder key', sign: 'New Jazz City holder key …', at: 1}, {do: 'read'}]};
  const ro = holderPassReadOnly(pass);
  assert.ok(ro.next_steps.every(x => !('sign' in x)), 'no signing text'); assert.match(ro.next_steps[0].needsActions, /actions=on/);
  const src = (await import('node:fs')).readFileSync(new URL('./worker.mjs', import.meta.url), 'utf8');
  assert.match(src, /const r = env\.MCP_ACTIONS === 'enforce' && !actionsOn && Array\.isArray\(r0\?\.holder\?\.pass\?\.next_steps\) \? \{\.\.\.r0, holder: \{\.\.\.r0\.holder, pass: holderPassReadOnly\(r0\.holder\.pass\)\}\} : r0;/, 'market_entry applies the same gate to its holder pass');
});

test('Codex on #242 round 2 (journey): cat_portal reads without the opt-in, walk/enter are actions; market_entry warns like holder_pass; the brief names forwarded requests', async () => {
  const {isActionCall} = await import('./worker.mjs');
  assert.equal(isActionCall('cat_portal', {cat: 1}), false, 'where a Cat lives: a read');
  assert.equal(isActionCall('cat_portal', {cat: 1, walk: true}), true); assert.equal(isActionCall('cat_portal', {cat: 1, enter: {msg: 'm', sig: '0x'}}), true);
  assert.equal(ACTIONS.cat_portal, undefined);
  const src = (await import('node:fs')).readFileSync(new URL('./worker.mjs', import.meta.url), 'utf8');
  assert.match(src, /if \(!actionsOn && r === r0 && Array\.isArray\(r0\?\.holder\?\.pass\?\.next_steps\) && r0\.holder\.pass\.next_steps\.some\(x => x\?\.sign != null\)\)\n {10}actionNotice \|\|=/, 'market_entry warns in warn mode');
  const reference = await (await worker.fetch(new Request('https://x.example/llms.txt'), {}, {waitUntil() {}})).text();
  assert.match(reference, /pass on a request you signed yourself/);
});


test('unchecked QHooks Solana signing steps require action opt-in', async () => {
  const blocked = await rpc({...base, MCP_ACTIONS: 'enforce'}, {
    method: 'tools/call', params: {name: 'qhooks_trade', arguments: {chain: 'solana'}}
  });
  assert.equal(blocked.result.isError, true);
  assert.match(blocked.result.content[0].text, /unchecked signing steps/);
});
