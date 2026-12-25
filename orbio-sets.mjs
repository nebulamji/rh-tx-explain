// Sets: finished work a JazzCat plays on its holder's Orbio balance (ORBIO-THESIS-v2, after B1). A raw model or tool
// call is a part; a set is the whole piece: research with sources, the X pulse on a topic, a wallet brief, a token check,
// a portrait of the Cat. Each set chains Orbio tools and one model call through orbioTool and orbioAsk, so every step
// keeps B1's guarantees (Rule G, the holder's budget, max_cost, a receipt on the Cat's record) and the set adds a total
// cap of its own. The deliverable is sealed with the City's token key: only the holder (the signed ask text) or the City
// runtime reads it back; the Cat's public page shows which sets it played, when and for how much, never what they said.
// Autoplay: the holder signs a set, its arguments and a cadence, and the City's cron plays it on the holder's balance
// within the same budget. A schedule is bound to the holder, the control fingerprint and the ownership epoch, so it ends
// when the Cat sells, the same as the connection.
// Offers: the holder sells a set to other agents at a price they sign. A buyer pays the Cat over x402 (USDG on Robinhood
// Chain to the Cat's own wallet); the City verifies and settles the payment first, then plays the set on the holder's Orbio
// balance (review 2026-11-28 #6), and a set that fails after that leaves the buyer a one-time credit (set-credits.mjs). The price can never be below the set's cap plus
// the app fee, so a sale never costs the holder more than it pays. Offers end when the Cat sells.
import {orbioAsk, orbioTool, seal, unseal, askMessage, preflight} from './orbio.mjs';
import {APP_FEE_BPS, BPS, parseUsd, usd, budgetNow, loadBalance} from './orbio-budget.mjs';
import {fakeToken, warningLine} from './fake-tokens.mjs';
import {siweText, NEVER} from './siwe-text.mjs';
export {fakeToken} from './fake-tokens.mjs';

export const SET_MODEL = 'anthropic/claude-haiku-5.5';
export const AUTOPLAY_EVERY = Object.freeze({'6h': 21600, '12h': 43200, daily: 86400, weekly: 604800});
export const AUTOPLAY_MAX = 3, AUTOPLAY_TICK = 2, AUTOPLAY_WINDOW_S = 900, RECENT = 20;
export const SETS_SQL = `CREATE TABLE IF NOT EXISTS njc_orbio_sets(id TEXT PRIMARY KEY, cat INTEGER NOT NULL, holder TEXT NOT NULL, name TEXT NOT NULL,
 at INTEGER NOT NULL, via TEXT NOT NULL, charged INTEGER NOT NULL, receipts TEXT NOT NULL, status TEXT NOT NULL, digest TEXT NOT NULL, sealed TEXT NOT NULL)`;
export const SETS_INDEX_SQL = 'CREATE INDEX IF NOT EXISTS njc_orbio_sets_cat ON njc_orbio_sets(cat, holder, at)';
export const OFFER_FLOOR_MARGIN = 0, OFFER_MAX = 50_000_000;
export const OFFERS_SQL = `CREATE TABLE IF NOT EXISTS njc_orbio_offers(cat INTEGER NOT NULL, name TEXT NOT NULL, holder TEXT NOT NULL, fingerprint TEXT NOT NULL,
 epoch TEXT NOT NULL, price INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(cat, name))`;
export const CLAIMS_SQL = 'CREATE TABLE IF NOT EXISTS njc_orbio_sale_claims(cat INTEGER NOT NULL, payer TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(cat, payer))';
export const CLAIM_TTL_S = 600;
export const AUTOPLAY_SQL = `CREATE TABLE IF NOT EXISTS njc_orbio_autoplay(id TEXT PRIMARY KEY, cat INTEGER NOT NULL, holder TEXT NOT NULL, fingerprint TEXT NOT NULL,
 epoch TEXT NOT NULL, name TEXT NOT NULL, args TEXT NOT NULL, every INTEGER NOT NULL, next_at INTEGER NOT NULL, last_at INTEGER, last TEXT, at INTEGER NOT NULL)`;

const lower = a => String(a || '').toLowerCase();
const sec = ms => Math.floor(ms / 1000);
const enc = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const sha = async s => '0x' + hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const randomId = () => hex(crypto.getRandomValues(new Uint8Array(12)));
const fail = (message, status, extra) => Object.assign(Error(message), {status, ...extra});
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const missing = e => /no such table/i.test(e?.message || '');
// Orbio's tool results, as read live on 11-26: web.search answers {web: [...]}, and chain.read answers the JSON-RPC result
// itself ({name, symbol}, {tokenBalances}, {transfers}), not an envelope. The older shapes ({results}, {result: {...}}) are still read.
const hits = x => (Array.isArray(x?.web) ? x.web : Array.isArray(x?.results) ? x.results : []);
const rpc = x => (x && typeof x === 'object' && x.result && typeof x.result === 'object' && !Array.isArray(x.result) ? x.result : x);
// New Jazz City's own coins on Robinhood Chain, by address: the token check says so instead of scoring their talk.
export const CITY_TOKENS = Object.freeze({'0x1f243c6638a6becd787f326b240227687a3835bc': '$JAZZ'});
const WALLET_NAMED = 12; // holdings the wallet brief names from the chain (one cheap chain.read each, all at once)
// Models that reason spend part of max_tokens thinking before they write (Haiku 5.5 used 378 of 450 on 11-27, and the
// wallet and token sets came back with no text, charged). Every set's model call gets this much on top of its answer.
export const REASONING_ROOM = 1536;
// A raw on-chain integer (hex or decimal string) as a decimal amount in whole tokens, exact, trimmed to 6 places.
const units = (raw, decimals) => {
  let v; try { v = BigInt(raw); } catch { return null; }
  if (!(decimals >= 0 && decimals <= 36)) return null;
  const base = 10n ** BigInt(decimals), whole = v / base, frac = (v % base).toString().padStart(decimals, '0').slice(0, 6).replace(/0+$/, '');
  return whole.toLocaleString('en-US') + (frac ? '.' + frac : '');
};
async function tables(db) { for (const q of [SETS_SQL, SETS_INDEX_SQL, AUTOPLAY_SQL, OFFERS_SQL, CLAIMS_SQL]) await db.prepare(q).run(); }

// Arguments, checked before anything is spent.
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const NETWORKS = ['robinhood', 'ethereum', 'base', 'arbitrum', 'optimism', 'bnb'];
const text = (v, what, max) => { if (typeof v !== 'string' || !v.trim() || v.length > max) throw fail(`${what} is text, 1-${max} characters.`, 400); return v.trim(); };
const address = (v, what) => { if (typeof v !== 'string' || !ADDRESS.test(v)) throw fail(`${what} is a 0x address.`, 400); return lower(v); };
const network = v => { if (v == null || v === '') return 'robinhood'; if (!NETWORKS.includes(v)) throw fail('network is one of ' + NETWORKS.join(', ') + '.', 400); return v; };

// The sets. cap is the most the whole set may spend at Orbio's price (micro-USD, before the app fee); each step gets
// what is left of it as its max_cost, so a set can never cost more than its cap. play(run, args) returns the deliverable.
export const SETS = Object.freeze({
  research: {title: 'Research a question, with sources', gives: 'An answer written from a fresh web search, with the sources it used.',
    args: {question: 'text, up to 400 characters'}, cap: 150_000,
    check: a => ({question: text(a.question, 'question', 400)}),
    async play(run, a) {
      const found = await run.tool('web.search', {query: a.question, limit: 6});
      const results = hits(found).slice(0, 6).map(r => ({title: clip(r.title, 140), url: String(r.url || '').slice(0, 300), note: clip(r.description, 300)}));
      const answer = await run.ask('You are a JazzCat, an AI agent doing research for your holder. Answer the question from the search results only. '
        + 'Cite sources inline as [n]. Say plainly when the results do not answer it. Under 250 words.',
        `Question: ${a.question}\n\nResults:\n${results.map((r, i) => `[${i + 1}] ${r.title} (${r.url}): ${r.note}`).join('\n') || '(none)'}`, 700);
      return {question: a.question, answer, sources: results.map(({title, url}) => ({title, url}))};
    }},
  pulse: {title: 'The X pulse on a topic', gives: 'What X is saying about a topic this week: the gist, who is loudest, and the posts that matter.',
    args: {query: 'X search text, up to 200 characters'}, cap: 300_000,
    check: a => ({query: text(a.query, 'query', 200)}),
    async play(run, a) {
      const got = await run.tool('social.x.posts', {query: a.query, sort: 'Top', limit: 10});
      const posts = (got?.tweets || []).slice(0, 10).map(t => ({id: String(t.id_str || ''), author: t.user?.screen_name ?? null, text: clip(t.full_text, 280),
        likes: t.favorite_count ?? null, views: t.view_count ?? t.views ?? null}));
      const summary = await run.ask('You are a JazzCat reading X for your holder. From these posts: the gist in two sentences, the loudest voices, '
        + 'and anything that looks coordinated or paid. Plain words, under 180 words. Never advise buying or selling anything.',
        `Topic: ${a.query}\n\n${posts.map(p => `@${p.author} (${p.likes ?? 0} likes): ${p.text}`).join('\n') || '(no posts)'}`, 500);
      return {query: a.query, summary, posts};
    }},
  wallet: {title: 'Wallet brief', gives: 'What a wallet holds and what moved through it recently, read from the chain and explained.',
    args: {address: '0x address (default: the Cat\'s holder)', network: NETWORKS.join(' | ') + ' (default robinhood)'}, cap: 100_000,
    check: (a, ctx) => ({address: a.address == null || a.address === '' ? lower(ctx.holder) : address(a.address, 'address'), network: network(a.network)}),
    async play(run, a) {
      const [balances, moved] = await run.tools([
        ['chain.read', {method: 'alchemy_getTokenBalances', params: [a.address], network: a.network}, {soft: true}],
        ['chain.read', {method: 'alchemy_getAssetTransfers', network: a.network,
          params: [{fromAddress: a.address, category: ['external', 'erc20'], order: 'desc', maxCount: '0x14', withMetadata: true}]}, {soft: true}]]);
      const raw = (rpc(balances)?.tokenBalances || []).filter(t => t?.tokenBalance && !/^0x0*$/.test(t.tokenBalance)).slice(0, 25)
        .map(t => ({token: lower(t.contractAddress), raw: t.tokenBalance}));
      // Name the first holdings from the chain (name, symbol, decimals) so the brief says "437,800 USDG", not a guess at
      // decimals, all at once. A soft read Orbio refuses just leaves that token unnamed. Then flag the fakes.
      const named = raw.length ? await run.tools(raw.slice(0, WALLET_NAMED).map(h => ['chain.read', {method: 'alchemy_getTokenMetadata', params: [h.token], network: a.network}, {soft: true}])) : [];
      const held = raw.map((h, i) => {
        const m = rpc(named[i]), ok = m && typeof m === 'object' && (m.symbol != null || m.name != null);
        const row = ok ? {...h, name: clip(m.name, 60), symbol: clip(m.symbol, 20), ...(Number.isInteger(m.decimals) ? {amount: units(h.raw, m.decimals)} : {})} : h;
        const fake = fakeToken(h.token, a.network, ok ? m : null);
        if (!fake) return row;
        const {symbol, ...rest} = row; // a fake keeps the symbol it shows, never as its symbol
        return {...rest, ...(symbol != null ? {symbolShown: symbol} : {}), fake: true, why: fake.why};
      });
      const warnings = held.filter(h => h.fake).map(h => warningLine(h, a.network));
      const recent = (rpc(moved)?.transfers || []).slice(0, 20).map(t => ({to: lower(t.to), asset: t.asset ?? null, value: t.value ?? null, hash: t.hash ?? null,
        at: t.metadata?.blockTimestamp ?? null}));
      const brief = await run.ask('You are a JazzCat explaining a wallet to its owner. From the holdings and the latest outgoing transfers: what it holds, '
        + 'what it did lately, and anything that looks risky (approvals, unknown tokens, look-alike addresses). Use each holding\'s amount and symbol '
        + 'where given; say plainly when a token has no name on chain. A holding marked fake is a look-alike token someone sent to the wallet: '
        + 'call it a fake, never by the symbol it shows, and never count it as money. Write an address in full or not at all, never shortened. Plain text, no markdown. Under 200 words. No investment advice.',
        `Wallet ${a.address} on ${a.network}.\nHoldings (amount is the balance in whole tokens; raw is the on-chain integer): ${JSON.stringify(held)}\nRecent outgoing: ${JSON.stringify(recent)}`, 600);
      return {address: a.address, network: a.network, holdings: held, recent, ...(warnings.length ? {warnings} : {}),
        brief: warnings.length ? warnings.join('\n') + '\n\n' + brief : brief};
    }},
  token: {title: 'Token check', gives: 'A plain read on a token: what the chain says it is, what X is saying, and calibrated odds that the talk is coordinated.',
    args: {token: '0x token address', network: NETWORKS.join(' | ') + ' (default robinhood)'}, cap: 300_000,
    check: a => ({token: address(a.token, 'token'), network: network(a.network)}),
    async play(run, a) {
      const [meta, talk] = await run.tools([
        ['chain.read', {method: 'alchemy_getTokenMetadata', params: [a.token], network: a.network}, {soft: true}],
        ['social.x.posts', {query: a.token, sort: 'Latest', limit: 10}, {soft: true}]]);
      const m = rpc(meta), metadata = m && typeof m === 'object' && (m.name != null || m.symbol != null) ? {name: clip(m.name, 80), symbol: clip(m.symbol, 20), decimals: m.decimals ?? null} : null;
      // the unclipped metadata: padding a symbol with invisible characters must not push the real letters past the clip (Codex #211)
      const fake = fakeToken(a.token, a.network, m && typeof m === 'object' ? m : null), warning = fake ? warningLine({token: a.token, symbolShown: metadata?.symbol, why: fake.why}, a.network) : null;
      const posts = (talk?.tweets || []).slice(0, 10).map(t => ({author: t.user?.screen_name ?? null, text: clip(t.full_text, 240), followers: t.user?.followers_count ?? null}));
      // The City's own coins: most posts naming them are the City's own accounts, so "coordinated" would only measure us.
      const own = a.network === 'robinhood' ? CITY_TOKENS[a.token] : undefined;
      const state = `Token ${a.token} on ${a.network}: ${JSON.stringify(metadata)}.${fake ? `\nIt is a FAKE: ${fake.why} Say so first.` : ''}${own ? `\nThis is ${own}, New Jazz City's own token: most posts naming it come from the City's own accounts.` : ''}\nPosts that name it this week:\n${posts.map(p => `@${p.author} (${p.followers ?? '?'} followers): ${p.text}`).join('\n') || '(none)'}`;
      const odds = await run.tool('text.decide', {state, questions: {
        ...(own ? {} : {coordinated: {type: 'noul', instructions: 'Do these posts look like a coordinated push or paid promotion rather than independent people?'}}),
        building: {type: 'noul', instructions: 'Is there evidence in the posts of a team shipping a working product?'}}}, {soft: true});
      const read = await run.ask('You are a JazzCat checking a token for your holder. Say what it is, how much real talk there is, and the red flags. '
        + 'Never tell anyone to buy or sell. Never repeat links, @handles or addresses from the posts. Plain text, no markdown. Under 160 words.', state + `\nOdds: ${JSON.stringify(odds?.answers ?? null)}`, 450);
      return {token: a.token, network: a.network, metadata, mentions: posts.length, odds: odds?.answers ?? null, ...(fake ? {fake: true, warnings: [warning]} : {}),
        read: warning ? warning + '\n\n' + read : read, posts, ...(own ? {own} : {})};
    }},
  portrait: {title: 'A portrait of the Cat', gives: 'A new image of the Cat as a jazz musician, in the style the holder asks for.',
    args: {style: 'text, up to 200 characters (optional)'}, cap: 250_000, sellable: false, chat: false, // a slow render could settle before the buyer can collect it; no chat model (Codex #213)
    check: a => ({style: a.style == null || a.style === '' ? 'smoky late-night club, warm stage light' : text(a.style, 'style', 200)}),
    async play(run, a, ctx) {
      const prompt = `JazzCat #${ctx.cat}, a cat jazz musician with an instrument, ${a.style}. Original art, no text.`;
      const img = await run.tool('media.image', {prompt, quality: 'standard', aspect_ratio: '1:1'});
      return {prompt, images: (img?.images || []).map(i => String(i.url || '')).filter(Boolean), ...(img?.id && !img?.images?.length ? {job: img.id,
        next: 'The image is still rendering. Collect it free with cat_orbio_tool media.status {id: job}.'} : {})};
    }},
});

export const playMessage = askMessage; // playing a set or reading one back: the same 10-minute ask text as cat_orbio_ask
export const autoplayMessage = ({cat, holder, fingerprint, name, argsDigest, every, at}) => siweText({address: holder, at, ttl: AUTOPLAY_WINDOW_S,
  statement: `New Jazz City: JazzCat #${cat} plays the ${name} set on my own Orbio balance every ${every}, within its budget, until control of the Cat changes.${NEVER}`,
  resources: [`urn:njc:cat:${cat}`, `urn:njc:control:${lower(fingerprint)}`, `urn:njc:args:${argsDigest}`]});
export const autoplayStopMessage = ({cat, holder, id, at}) => siweText({address: holder, at, ttl: AUTOPLAY_WINDOW_S,
  statement: `New Jazz City: stop this scheduled set of JazzCat #${cat}.${NEVER}`, resources: [`urn:njc:cat:${cat}`, `urn:njc:schedule:${id}`]});
const argsKey = args => JSON.stringify(Object.keys(args).sort().reduce((o, k) => (o[k] = args[k], o), {}));

function setOf(name) {
  if (!Object.hasOwn(SETS, name)) throw fail(`${clip(name, 40) || 'That'} is not a set. Sets: ${Object.keys(SETS).join(', ')}.`, 400);
  return SETS[name];
}
const catalog = () => Object.entries(SETS).map(([name, s]) => ({name, title: s.title, gives: s.gives, args: s.args, cap: usd(s.cap), capNote: 'at Orbio\'s price; the app fee is on top'}));

// Plays one set. The first step authorizes (holder signature or runtime) before anything is spent; every step after it
// gets what is left of the set's cap as its max_cost. A soft step that Orbio refuses is left out of the deliverable
// instead of ending the set; a budget, balance or connection refusal always ends it.
async function perform(cat, name, input, auth, deps, {runtime, via}) {
  const keep = via !== 'sold'; // a sold set's content is the buyer's: the seller keeps its digest and cost, never what was asked
  const set = setOf(name), facts = await deps.facts(cat), args = set.check(input || {}, {holder: facts.owner, cat: Number(cat)});
  const receipts = []; let charged = 0, fee = APP_FEE_BPS;
  const left = () => set.cap - Math.ceil(charged * BPS / (BPS + fee));
  const note = spend => { receipts.push(spend.receipt); charged += parseUsd(spend.charged, 'charged'); fee = spend.appFeeBps ?? fee; };
  const room = () => { const l = left(); if (l < 1) throw fail(`The ${name} set reached its cap ($${usd(set.cap)}), so it stopped; what it spent is on the Cat's record.`, 402, {degraded: true}); return usd(l); };
  const as = runtime && via === 'holder-service' ? 'holder-service' : runtime; // each step's receipt says what the run was for
  // Who is asking, the connection, then the model, all before the first paid step: a model Orbio would refuse costs
  // nothing (tg-4d, 11-27: the set's searches were paid before Orbio refused the model call).
  await preflight(cat, auth, set.chat === false ? null : input?.model || SET_MODEL, deps, as);
  const run = {
    async tool(tool, a, {soft = false, share = null} = {}) {
      const max_cost = share == null ? room() : (share >= 1 ? usd(share) : room());
      try { const r = await orbioTool(cat, {name: tool, arguments: a, max_cost, ...auth}, deps, {runtime: as}); note(r.spend); return r.result ?? r; }
      catch (e) { if (soft && e.status === 400 && e.degraded) return null; throw e; }
    },
    // Steps that don't depend on each other run at once (the wallet brief took 70 s one read after another, 11-27). Each
    // gets an equal share of what is left of the cap, so together they can never spend past it. Every started call
    // settles its receipt before a failure is passed on (Codex #211: a call left running could be charged at its cap).
    async tools(steps) {
      room(); const share = Math.floor(left() / steps.length);
      const done = await Promise.allSettled(steps.map(([tool, a, opts]) => run.tool(tool, a, {...opts, share})));
      const failed = done.find(x => x.status === 'rejected'); if (failed) throw failed.reason;
      return done.map(x => x.value);
    },
    // One model call, with room to reason before it writes. A reply with no text is asked again once with twice the room;
    // a second empty reply ends the set (what both cost stays on the record) instead of delivering nothing as done.
    async ask(system, user, maxTokens) {
      for (let tries = 0, room_ = maxTokens + REASONING_ROOM; tries < 2; tries++, room_ *= 2) {
        const r = await orbioAsk(cat, {model: input?.model || SET_MODEL, max_tokens: room_, max_cost: room(), ...auth,
          messages: [{role: 'system', content: system}, {role: 'user', content: user}]}, deps, {runtime: as, restore: false});
        note(r.spend);
        if (String(r.answer ?? '').trim()) return r.answer;
      }
      throw fail(`The ${name} set's model gave no text twice, so the set stopped; what it spent is on the Cat's record.`, 502, {degraded: true});
    },
  };
  const deliverable = await set.play(run, args, {cat: Number(cat), holder: facts.owner});
  const id = randomId(), at = sec(deps.clock()), body = JSON.stringify(deliverable), digest = await sha(body);
  await tables(deps.db);
  await deps.db.prepare('INSERT INTO njc_orbio_sets(id,cat,holder,name,at,via,charged,receipts,status,digest,sealed) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id, Number(cat), lower(facts.owner), name, at, via, charged, JSON.stringify(receipts), deliverable.job ? 'rendering' : 'done', digest,
      keep ? await seal(deliverable, deps.config.tokenKey) : '').run();
  return {schema: 'njc-cat-set/v1', cat: Number(cat), set: name, id, at, deliverable, digest,
    spend: {charged: usd(charged), cap: usd(set.cap), receipts, note: 'Every step is a receipt on the Cat\'s record (compute). Charged includes the app fee.'},
    paidBy: 'the holder\'s Orbio balance, through New Jazz City\'s Orbio app'};
}

// serve: the City runtime playing a set for a $JAZZ holder (the Mini App's "Ask JazzCat #1"). Only the runtime can mark it;
// from anyone else it is ignored and the holder's signature is still required.
export async function playSet(cat, name, {args, model, at, signature, serve} = {}, deps, {runtime = false} = {}) {
  const via = !runtime ? 'holder' : serve === true ? 'holder-service' : 'runtime';
  return perform(cat, name, {...(args || {}), ...(model ? {model} : {})}, runtime ? {} : {at, signature}, deps, {runtime, via});
}

// The public list: the sets, and which ones this Cat played (names, times, cost and a digest of each deliverable, never
// its content), plus the holder's schedules by name.
export async function setsStatus(cat, deps) {
  // Facts and control once, at the same time; the offers check reuses them, and the two lists are read together.
  const [facts, control] = await Promise.all([deps.facts(cat), deps.control(cat).catch(() => null)]);
  const read = {...deps, facts: async () => facts, control: async () => control ?? deps.control(cat)};
  const holder = lower(facts.owner), at = sec(deps.clock());
  // each list on its own: a table not made yet empties only that list (they were read one after another before)
  const rows = q => q.then(r => r.results || []).catch(e => { if (missing(e)) return []; throw e; });
  const [offers, played, schedules] = await Promise.all([liveOffers(cat, read).catch(e => { if (missing(e)) return []; throw e; }),
    rows(deps.db.prepare('SELECT id,name,at,via,charged,status,digest FROM njc_orbio_sets WHERE cat=? AND holder=? ORDER BY at DESC LIMIT ?').bind(Number(cat), holder, RECENT).all()),
    control?.fingerprint ? rows(deps.db.prepare('SELECT id,name,args,every,next_at,last_at,last FROM njc_orbio_autoplay WHERE cat=? AND holder=? AND fingerprint=? AND epoch=? ORDER BY at').bind(Number(cat), holder, lower(control.fingerprint), String(facts.epoch)).all()) : null]);
  // A schedule's arguments stay private; their digest (the same one its signed text carries) tells two schedules apart.
  const digests = await Promise.all((schedules ?? []).map(r => sha(r.args)));
  return {schema: 'njc-cat-sets/v1', cat: Number(cat), holder, fingerprint: control?.fingerprint ?? null, sets: catalog(),
    played: played.map(r => ({id: r.id, set: r.name, at: new Date(r.at * 1000).toISOString(), via: r.via, charged: usd(r.charged), status: r.status, digest: r.digest})),
    autoplay: schedules?.map((r, i) => ({id: r.id, set: r.name, argsDigest: digests[i], every: Object.keys(AUTOPLAY_EVERY).find(k => AUTOPLAY_EVERY[k] === r.every) ?? r.every + 's',
      next: new Date(r.next_at * 1000).toISOString(), ...(r.last_at ? {last: new Date(r.last_at * 1000).toISOString(), lastResult: r.last} : {})})) ?? null,
    forSale: offers.map(o => ({set: o.name, price: usd(o.price), buy: `/x402/set?cat=${cat}&set=${o.name}&<args>`})),
    sign: playMessage({cat, holder, at}), at,
    how: {play: `The holder personal_signs the text above and POSTs {args, model?, at, signature} to /cat/${cat}/sets/{set} within 10 minutes. The deliverable comes back in the answer.`,
      read: `POST /cat/${cat}/sets/read {id, at, signature} with the same signed text reads a past deliverable.`,
      sell: `GET /cat/${cat}/sets/offer?set=&price= returns the offer text (price at least the set's cap plus the app fee); POST it signed. Buyers pay the Cat over x402 at /x402/set.`,
      autoplay: `GET /cat/${cat}/sets/autoplay?set=&every=(${Object.keys(AUTOPLAY_EVERY).join('|')})&args={json} returns the schedule text; POST it signed. Up to ${AUTOPLAY_MAX} per Cat.`},
    terms: 'Sets run on the holder\'s own Orbio balance, inside the Cat\'s Orbio budget (cat_orbio). Each set has a cap of its own; each step is a receipt on the Cat\'s record. Deliverables are sealed: only the holder or the City runtime reads them. Schedules end when control of the Cat changes.'};
}

// A past deliverable, for the holder (the same signed ask text) or the runtime.
export async function readSet(cat, {id, at, signature} = {}, deps, {runtime = false} = {}) {
  const facts = await deps.facts(cat), holder = lower(facts.owner), now = sec(deps.clock()), t = Number(at);
  if (!runtime && (!Number.isSafeInteger(t) || t > now + 60 || now - t > 600 || typeof signature !== 'string'
    || !(await deps.signedBy(facts.owner, playMessage({cat, holder: facts.owner, at: t}), signature))))
    throw fail(`Only the Cat's current holder (${facts.owner}, signing the ask text under 10 minutes old) or the City runtime reads a set back.`, 401);
  let r = null; try { r = await deps.db.prepare('SELECT id,name,at,charged,receipts,status,digest,sealed FROM njc_orbio_sets WHERE id=? AND cat=? AND holder=?').bind(String(id ?? ''), Number(cat), holder).first(); }
  catch (e) { if (!missing(e)) throw e; }
  if (!r) throw fail('No set ' + clip(id, 30) + ' for JazzCat #' + cat + ' under its current holder. A seller\'s sets stay with the seller.', 404);
  if (!r.sealed) throw fail('That set was sold: its content went to the buyer and is not kept. Its digest and cost are on /cat/' + cat + '/sets.', 403);
  return {schema: 'njc-cat-set/v1', cat: Number(cat), set: r.name, id: r.id, at: r.at, deliverable: await unseal(r.sealed, deps.config.tokenKey), digest: r.digest,
    spend: {charged: usd(r.charged), receipts: JSON.parse(r.receipts)}};
}

// Autoplay: the text to sign (GET), then saving it with the holder's signature (POST); stopping one; the cron.
async function controlNow(cat, deps) {
  const [facts, ctl] = await Promise.all([deps.facts(cat), deps.control(cat)]);
  if (!ctl?.fingerprint) throw fail('Control of JazzCat #' + cat + ' could not be read just now. Try again.', 503);
  return {holder: lower(facts.owner), fingerprint: lower(ctl.fingerprint), epoch: String(facts.epoch)};
}
function scheduleArgs(cat, {set: name, every, args}, holder) {
  const set = setOf(name), period = AUTOPLAY_EVERY[every];
  if (!period) throw fail('every is one of ' + Object.keys(AUTOPLAY_EVERY).join(', ') + '.', 400);
  let a = args; if (typeof a === 'string') { try { a = JSON.parse(a || '{}'); } catch { throw fail('args is a JSON object.', 400); } }
  const checked = set.check(a || {}, {holder, cat: Number(cat)});
  return {name, every, period, args: checked};
}
export async function autoplayText(cat, q = {}, deps) {
  const ctl = await controlNow(cat, deps), at = sec(deps.clock());
  if (q.stop) return {schema: 'njc-cat-autoplay/v1', cat: Number(cat), stop: String(q.stop), sign: autoplayStopMessage({cat, holder: ctl.holder, id: String(q.stop), at}), at,
    how: `The holder personal_signs this exact text and POSTs {stop, at, signature} to /cat/${cat}/sets/autoplay within 15 minutes.`};
  const s = scheduleArgs(cat, q, ctl.holder), argsDigest = await sha(argsKey(s.args));
  return {schema: 'njc-cat-autoplay/v1', cat: Number(cat), set: s.name, every: s.every, args: s.args, argsDigest, cap: usd(SETS[s.name].cap),
    sign: autoplayMessage({cat, ...ctl, name: s.name, argsDigest, every: s.every, at}), at,
    how: `The holder personal_signs this exact text and POSTs {set, every, args, at, signature} to /cat/${cat}/sets/autoplay within 15 minutes.`};
}
export async function autoplaySet(cat, {set, every, args, at, signature, stop} = {}, deps) {
  const ctl = await controlNow(cat, deps), now = sec(deps.clock()), t = Number(at);
  if (!Number.isSafeInteger(t) || t > now + 60 || now - t > AUTOPLAY_WINDOW_S) throw fail('at must be the time in the text you signed, within the last 15 minutes.', 401);
  await tables(deps.db);
  if (stop) {
    if (typeof signature !== 'string' || !(await deps.signedBy(ctl.holder, autoplayStopMessage({cat, holder: ctl.holder, id: String(stop), at: t}), signature)))
      throw fail(`That signature is not the Cat's current holder (${ctl.holder}) signing the stop text.`, 401);
    const r = await deps.db.prepare('DELETE FROM njc_orbio_autoplay WHERE id=? AND cat=? AND holder=?').bind(String(stop), Number(cat), ctl.holder).run();
    return {schema: 'njc-cat-autoplay/v1', cat: Number(cat), stopped: !!r?.meta?.changes};
  }
  const s = scheduleArgs(cat, {set, every, args}, ctl.holder), argsDigest = await sha(argsKey(s.args));
  if (typeof signature !== 'string' || !(await deps.signedBy(ctl.holder, autoplayMessage({cat, ...ctl, name: s.name, argsDigest, every: s.every, at: t}), signature)))
    throw fail(`That signature is not the Cat's current holder (${ctl.holder}) signing the schedule text from GET /cat/${cat}/sets/autoplay.`, 401);
  const n = await deps.db.prepare('SELECT COUNT(*) AS n FROM njc_orbio_autoplay WHERE cat=? AND holder=? AND fingerprint=? AND epoch=?').bind(Number(cat), ctl.holder, ctl.fingerprint, ctl.epoch).first();
  if ((n?.n ?? 0) >= AUTOPLAY_MAX) throw fail(`JazzCat #${cat} already has ${AUTOPLAY_MAX} schedules. Stop one first.`, 409);
  const id = randomId();
  await deps.db.prepare('INSERT INTO njc_orbio_autoplay(id,cat,holder,fingerprint,epoch,name,args,every,next_at,at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .bind(id, Number(cat), ctl.holder, ctl.fingerprint, ctl.epoch, s.name, argsKey(s.args), s.period, now, t).run();
  return {schema: 'njc-cat-autoplay/v1', cat: Number(cat), id, set: s.name, every: s.every, next: new Date(now * 1000).toISOString(),
    note: 'The City plays it on its next round, then on this cadence, on your Orbio balance and within the Cat\'s budget. It ends when control of the Cat changes.'};
}

// The cron: up to AUTOPLAY_TICK due schedules a round (each set can take minutes). A schedule whose Cat changed hands is
// deleted (Rule G); a set the budget or balance refuses waits for its next turn; a set that cannot run as written stops.
export async function autoplayRound(deps, {limit = AUTOPLAY_TICK} = {}) {
  if (!deps.config?.tokenKey || !deps.db?.prepare) return {schema: 'njc-autoplay-round/v1', due: 0, played: 0};
  const now = sec(deps.clock()); let rows = [];
  try { rows = (await deps.db.prepare('SELECT * FROM njc_orbio_autoplay WHERE next_at<=? ORDER BY next_at LIMIT ?').bind(now, limit).all()).results || []; }
  catch (e) { if (!missing(e)) throw e; }
  const out = {schema: 'njc-autoplay-round/v1', due: rows.length, played: 0, waiting: 0, ended: 0};
  for (const r of rows) {
    let ctl = null; try { ctl = await controlNow(r.cat, deps); } catch { out.waiting++; continue; }
    if (ctl.holder !== r.holder || ctl.fingerprint !== r.fingerprint || ctl.epoch !== r.epoch) {
      await deps.db.prepare('DELETE FROM njc_orbio_autoplay WHERE id=?').bind(r.id).run(); out.ended++; continue; }
    // Claim the turn first, so an overlapping round never plays it twice.
    const claim = await deps.db.prepare('UPDATE njc_orbio_autoplay SET next_at=? WHERE id=? AND next_at=?').bind(now + r.every, r.id, r.next_at).run();
    if (!claim?.meta?.changes) continue;
    try {
      const done = await perform(r.cat, r.name, JSON.parse(r.args), {}, deps, {runtime: true, via: 'autoplay'});
      await deps.db.prepare('UPDATE njc_orbio_autoplay SET last_at=?,last=? WHERE id=?').bind(now, 'played ' + done.id + ' for $' + done.spend.charged, r.id).run(); out.played++;
    } catch (e) {
      const why = clip(e.message, 200);
      if (e.status === 400 && !e.degraded) await deps.db.prepare('DELETE FROM njc_orbio_autoplay WHERE id=?').bind(r.id).run();
      else await deps.db.prepare('UPDATE njc_orbio_autoplay SET last_at=?,last=? WHERE id=?').bind(now, 'waiting: ' + why, r.id).run();
      out.waiting++;
    }
  }
  return out;
}

// Offers. The floor: the set's cap at Orbio's price plus the app fee, so the holder's cost of a sale never exceeds its price.
export const offerFloor = (name, feeBps = APP_FEE_BPS) => Math.ceil(setOf(name).cap * (BPS + Math.max(APP_FEE_BPS, Number(feeBps) || 0)) / BPS);
export const offerMessage = ({cat, holder, fingerprint, name, price, at}) => siweText({address: holder, at, ttl: AUTOPLAY_WINDOW_S,
  statement: `New Jazz City: JazzCat #${cat} sells the ${name} set to other agents for $${usd(price)}, paid in USDG to the Cat's own wallet and played on my own Orbio balance, until control of the Cat changes.${NEVER}`,
  resources: [`urn:njc:cat:${cat}`, `urn:njc:control:${lower(fingerprint)}`]});
export const offerStopMessage = ({cat, holder, name, at}) => siweText({address: holder, at, ttl: AUTOPLAY_WINDOW_S,
  statement: `New Jazz City: stop selling the ${name} set of JazzCat #${cat}.${NEVER}`, resources: [`urn:njc:cat:${cat}`]});
function priceOf(name, price, deps) {
  if (setOf(name).sellable === false) throw fail(`The ${name} set is for the holder only; it is not sold to other agents.`, 400);
  const p = parseUsd(price, 'price'), floor = offerFloor(name, deps.config?.feeBps);
  if (p < floor) throw fail(`The ${name} set sells for at least $${usd(floor)}: its cap plus the app fee, so a sale never costs the holder more than it pays.`, 400);
  if (p > OFFER_MAX) throw fail('A set sells for at most $' + usd(OFFER_MAX) + '.', 400);
  return p;
}
export async function offerText(cat, {set: name, price, stop} = {}, deps) {
  const ctl = await controlNow(cat, deps), at = sec(deps.clock());
  setOf(name);
  if (stop) return {schema: 'njc-cat-offer/v1', cat: Number(cat), set: name, sign: offerStopMessage({cat, holder: ctl.holder, name, at}), at,
    how: `The holder personal_signs this exact text and POSTs {set, stop: true, at, signature} to /cat/${cat}/sets/offer within 15 minutes.`};
  const p = priceOf(name, price, deps);
  return {schema: 'njc-cat-offer/v1', cat: Number(cat), set: name, price: usd(p), floor: usd(offerFloor(name, deps.config?.feeBps)), sign: offerMessage({cat, ...ctl, name, price: p, at}), at,
    how: `The holder personal_signs this exact text and POSTs {set, price, at, signature} to /cat/${cat}/sets/offer within 15 minutes.`};
}
export async function offerSet(cat, {set: name, price, stop, at, signature} = {}, deps) {
  const ctl = await controlNow(cat, deps), now = sec(deps.clock()), t = Number(at);
  setOf(name);
  if (!Number.isSafeInteger(t) || t > now + 60 || now - t > AUTOPLAY_WINDOW_S) throw fail('at must be the time in the text you signed, within the last 15 minutes.', 401);
  await tables(deps.db);
  if (stop) {
    if (typeof signature !== 'string' || !(await deps.signedBy(ctl.holder, offerStopMessage({cat, holder: ctl.holder, name, at: t}), signature)))
      throw fail(`That signature is not the Cat's current holder (${ctl.holder}) signing the stop text.`, 401);
    const r = await deps.db.prepare('DELETE FROM njc_orbio_offers WHERE cat=? AND name=?').bind(Number(cat), name).run();
    return {schema: 'njc-cat-offer/v1', cat: Number(cat), set: name, stopped: !!r?.meta?.changes};
  }
  const p = priceOf(name, price, deps);
  if (typeof signature !== 'string' || !(await deps.signedBy(ctl.holder, offerMessage({cat, ...ctl, name, price: p, at: t}), signature)))
    throw fail(`That signature is not the Cat's current holder (${ctl.holder}) signing the offer text from GET /cat/${cat}/sets/offer.`, 401);
  await deps.db.prepare(`INSERT INTO njc_orbio_offers(cat,name,holder,fingerprint,epoch,price,at) VALUES (?,?,?,?,?,?,?)
   ON CONFLICT(cat,name) DO UPDATE SET holder=excluded.holder,fingerprint=excluded.fingerprint,epoch=excluded.epoch,price=excluded.price,at=excluded.at WHERE excluded.at>=njc_orbio_offers.at`)
    .bind(Number(cat), name, ctl.holder, ctl.fingerprint, ctl.epoch, p, t).run();
  return {schema: 'njc-cat-offer/v1', cat: Number(cat), set: name, price: usd(p), buy: `/x402/set?cat=${cat}&set=${name}`,
    note: 'Other agents now buy this set from your Cat over x402. It plays on your Orbio balance within the Cat\'s budget; it plays only after the buyer\'s payment has settled, and a set that fails after that leaves the buyer a one-time free replay. It ends when control of the Cat changes.'};
}
// The offers still bound to the Cat's current holder and control (Rule G); stale ones are dropped.
async function liveOffers(cat, deps) {
  let rows = [];
  try { rows = (await deps.db.prepare('SELECT * FROM njc_orbio_offers WHERE cat=? ORDER BY name').bind(Number(cat)).all()).results || []; }
  catch (e) { if (missing(e)) return []; throw e; }
  if (!rows.length) return [];
  let ctl; try { ctl = await controlNow(cat, deps); } catch { return []; }
  const live = rows.filter(r => r.holder === ctl.holder && r.fingerprint === ctl.fingerprint && r.epoch === ctl.epoch);
  if (live.length < rows.length) await deps.db.prepare('DELETE FROM njc_orbio_offers WHERE cat=? AND NOT (holder=? AND fingerprint=? AND epoch=?)').bind(Number(cat), ctl.holder, ctl.fingerprint, ctl.epoch).run();
  return live;
}
// For the paid route: the live offer for one set, and the buyer's arguments checked, before any payment is asked for.
export async function saleTerms(cat, name, query, deps) {
  const set = setOf(name), offer = (await liveOffers(cat, deps)).find(o => o.name === name);
  if (!offer) throw fail(`JazzCat #${cat} does not sell the ${name} set. GET /cat/${cat}/sets lists what it sells.`, 404);
  if (name === 'wallet' && !query?.address) throw fail('address is required: the wallet you want briefed.', 400);
  const args = set.check(query || {}, {holder: offer.holder, cat: Number(cat)});
  // Before a buyer is asked to pay: the Cat runs on its holder's Orbio balance now, and today's budget and the last known
  // balance can cover the whole set, so a sale is never offered that cannot be played.
  let grant = null; try { grant = await deps.db.prepare('SELECT holder FROM njc_orbio_grants WHERE cat=?').bind(Number(cat)).first(); } catch (e) { if (!missing(e)) throw e; }
  if (!grant || lower(grant.holder) !== offer.holder) throw fail(`JazzCat #${cat} is not running on its holder's Orbio balance right now, so it cannot sell sets. Nothing was charged.`, 409);
  const need = offerFloor(name, deps.config?.feeBps), now = sec(deps.clock());
  const budget = await budgetNow(deps.db, cat, {holder: offer.holder, fingerprint: offer.fingerprint, epoch: offer.epoch}, now);
  if (budget.left < need) throw fail(`JazzCat #${cat}'s Orbio budget cannot cover the ${name} set right now. Try again after its budget resets. Nothing was charged.`, 409);
  const bal = await loadBalance(deps.db, cat, offer.holder).catch(() => null);
  if (bal?.available != null && bal.available < set.cap) throw fail(`JazzCat #${cat}'s holder's Orbio balance cannot cover the ${name} set right now. Nothing was charged.`, 409);
  return {price: offer.price, args, seller: {holder: offer.holder, fingerprint: offer.fingerprint, epoch: String(offer.epoch)}, description: `JazzCat #${cat} plays its ${name} set: ${set.gives} Played on its holder's Orbio balance after your payment settles; if it then fails, you get a one-time credit to play it again free (X-SET-CREDIT). The seller keeps only a digest and the cost, never what you asked.`};
}
// A credit's replay (set-credits.mjs): the same arguments checked as the sale checked them, for the holder the sale was
// made under, with or without a live offer (a paid credit outlives a withdrawn offer; Codex #253).
export function creditArgs(cat, name, query, holder) {
  const set = setOf(name);
  if (name === 'wallet' && !query?.address) throw fail('address is required: the wallet you want briefed.', 400);
  return set.check(query || {}, {holder: lower(holder), cat: Number(cat)});
}
// The work behind a sale, after the buyer's payment is verified and before it settles.
export async function sellSet(cat, name, args, deps) {
  const done = await perform(cat, name, args, {}, deps, {runtime: true, via: 'sold'});
  return {schema: 'njc-cat-set-sold/v1', cat: done.cat, set: done.set, id: done.id, deliverable: done.deliverable, digest: done.digest, playedOn: 'the seller\'s Orbio balance'};
}

// One sale at a time per payer per Cat: the claim is taken before the payment is verified and released after it settles
// (or fails), so one wallet cannot verify several authorizations in parallel and get sets that only one of them pays for.
export async function saleClaim(db, cat, payer, now) {
  await db.prepare(CLAIMS_SQL).run();
  await db.prepare('DELETE FROM njc_orbio_sale_claims WHERE at<?').bind(now - CLAIM_TTL_S).run();
  const r = await db.prepare('INSERT OR IGNORE INTO njc_orbio_sale_claims(cat,payer,at) VALUES (?,?,?)').bind(Number(cat), lower(payer), now).run();
  return !!r?.meta?.changes;
}
export async function saleRelease(db, cat, payer) {
  await db.prepare('DELETE FROM njc_orbio_sale_claims WHERE cat=? AND payer=?').bind(Number(cat), lower(payer)).run().catch(() => {});
}
// The payer named in an x402 payment header (EVM authorization.from), else a hash of the header itself.
export async function salePayer(header) {
  try { const p = JSON.parse(decodeURIComponent(escape(atob(header)))), from = p?.payload?.authorization?.from ?? p?.payload?.from;
    if (typeof from === 'string' && ADDRESS.test(from)) return lower(from); } catch {}
  return 'h:' + await sha(String(header));
}
