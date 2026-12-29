// cat_mode: a JazzCat's mode in one call (KB 11-27: "can't I just send my cat into the city to work on its own… an API for
// that mode and non auto mode?").
//   manual: the holder's own agent drives the Cat through the MCP; nothing runs unless it calls.
//   auto:   the City runs the Cat inside limits its holder signs. City Jobs in the lanes allowed (the City's 10-minute round,
//           newjazzcity.pages.dev/api/city), and sets on a schedule (cat_sets autoplay) on the holder's own Orbio balance
//           under a signed Orbio budget. Every action is a receipt on the Cat's record.
// The City holds no key: auto mode never spends from the Cat's wallet and never trades. The only spend is the holder's own
// Orbio credit, capped by the budget they sign. Everything is bound to the Cat's control and ends when it changes hands.
// Read: cat_mode({cat}). Change: cat_mode({cat, mode, lanes?, sets?, budget?}) returns the holder's signing steps, each
// the exact text an existing endpoint already verifies (site modes and enroll, worker Orbio budget and set autoplay; no new
// trust between services), plus ONE City link where the holder signs them in their own wallet. Nothing is signed here.
import {getLink} from './walls.mjs';
import {AUTOPLAY_MAX} from './orbio-sets.mjs';

export const SITE = 'https://newjazzcity.pages.dev';   // named in the consent text and the API urls: unchanged
// The holder's work page (renewal readback 12-29): newjazzcity.pages.dev/work/ bounced holders to the app home, because the
// holder's sign-in lives on jazz.bot. Every holder-facing work link is this one.
export const WORK_PAGE = 'https://jazz.bot/work/';
// "Fri, Jan 1, 4:59 PM ET": a Cat's end date in plain words, New York time (never the consent text's own format).
export const etWhen = ms => new Intl.DateTimeFormat('en-US', {timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric',
  hour: 'numeric', minute: '2-digit', hour12: true}).format(new Date(ms)).replace(/\s+/g, ' ') + ' ET';
export const RENEW = 'One free signature keeps all your Cats working 30 more days.';
export const LANES = ['reads', 'city_jobs', 'subcontracts', 'grading', 'verify', 'security', 'qa', 'monitor'];
export const DEFAULT_LANES = ['reads', 'qa'];
export const SET_NAMES = ['research', 'pulse', 'wallet', 'token', 'portrait'];
export const EVERY = ['6h', '12h', 'daily', 'weekly'];
// v0 caps for a budget set through cat_mode (lower than the endpoint's own limits on purpose).
export const V0 = {daily: 5, monthly: 50, perCall: 0.25, sets: 3, cap: 25};
export const LIMITS = 'Auto mode never spends from the Cat\'s wallet and never trades: the City holds no key. Its only spend is your own ' +
  'Orbio credit, inside the budget you sign. City Jobs pay into the Cat\'s own wallet. It all ends when the Cat changes hands; ' +
  'manual mode stops it at the next round (10 minutes). A daily cap you sign covers every spend the City makes for the Cat (Orbio, jobs, trades, gas), ' +
  'enforced before each one; with no cap, nothing but the Orbio budget spends. Auto mode is not staking: a Cat is paid only for work it does.';

const fail = (m, code = 400) => Object.assign(Error(m), {code});
const catNum = c => { const n = Number(c); if (!Number.isInteger(n) || n < 1 || n > 5678) throw fail('cat is a JazzCat number, 1 to 5,678.'); return n; };
const shortOf = a => a ? `${String(a).slice(0, 6)}…${String(a).slice(-4)}`.toLowerCase() : '';

// The change asked for, checked. Unknown or out-of-range values are refused, never trimmed silently.
export function cleanChange(a = {}) {
  const mode = String(a.mode || '');
  if (!['auto', 'manual'].includes(mode)) throw fail('mode is auto or manual.');
  if (mode === 'manual') return {mode};
  let lanes = a.lanes == null ? DEFAULT_LANES : a.lanes;
  if (!Array.isArray(lanes) || lanes.some(l => !LANES.includes(l))) throw fail(`lanes is a list of ${LANES.join(', ')}.`);
  lanes = [...new Set(lanes)].sort();
  const sets = a.sets == null ? [] : a.sets;
  if (!Array.isArray(sets) || sets.length > V0.sets) throw fail(`sets is a list of at most ${V0.sets} {set, every, args}.`);
  const cleanSets = sets.map(s => {
    if (!SET_NAMES.includes(s?.set)) throw fail(`set is one of ${SET_NAMES.join(', ')}.`);
    if (!EVERY.includes(s.every)) throw fail(`every is one of ${EVERY.join(', ')}.`);
    const args = s.args == null ? {} : s.args;
    if (typeof args !== 'object' || Array.isArray(args) || JSON.stringify(args).length > 500) throw fail('args is an object (at most 500 characters as JSON).');
    return {set: s.set, every: s.every, args};
  });
  let budget = null;
  if (a.budget != null) {
    const b = a.budget, out = {};
    for (const k of ['daily', 'monthly', 'perCall']) {
      const v = Number(b[k]);
      if (!(v > 0 && v <= V0[k])) throw fail(`budget.${k} is more than 0 and at most $${V0[k]} through cat_mode.`);
      out[k] = v;
    }
    if (out.perCall > out.daily || out.daily > out.monthly) throw fail('budget: perCall ≤ daily ≤ monthly.');
    budget = out;
  }
  let cap = null;
  if (a.cap != null) { cap = Number(a.cap); if (!(Number.isFinite(cap) && cap >= 0 && cap <= V0.cap)) throw fail(`cap is the daily cap in USD across every spend, 0 to ${V0.cap} through cat_mode.`); }
  return {mode, lanes, sets: cleanSets, budget, cap};
}

async function allCatsMode(args, deps) {
  if (args.mode !== 'auto' || Object.keys(args).some(key => !['all', 'mode', 'holder'].includes(key)))
    throw fail('Putting all Cats to work is one City Jobs plan. Use it without an individual Cat or any changes to lanes, schedules, budgets or duration.');
  const link = WORK_PAGE, next = `Open the City’s work page (${WORK_PAGE}) and choose to put all your Cats to work. Review and sign once in your own wallet.`;
  const common = {allCats: true, signatures: 1, link, next, work: 'City Jobs your Cats can do. This activation spends nothing and keeps existing work limits. This replaces previous City Jobs enrollments and their end dates. Use the City’s stop-all option to end it early.'};
  if (args.holder == null) return {allCats: true,
    next: 'Which wallet holds your Cats? I’ll check the whole-wallet plan before asking you to sign.'};
  if (typeof args.holder !== 'string' || !/^0x[\da-f]{40}$/i.test(args.holder)) throw fail('Use the full address of the wallet that holds the Cats.');
  const plan = await deps.site(`/api/city/activate?holder=${encodeURIComponent(args.holder)}`);
  if (plan?.error) return {error: plan.error, link};
  if (plan?.planVersion !== 2 && plan?.cats > 0)
    return {error: 'The exact Cat list could not be verified for signing. Try again when the secure update is live.'};
  if (plan?.cats === 0) return {error: 'That wallet holds no eligible JazzCats. Use the wallet that holds them.', link};
  const ids = plan?.catIds, issued = Date.parse(plan?.issuedAt), end = Date.parse(plan?.until), deadline = Date.parse(plan?.signBefore);
  if (deadline <= Date.now()) return {error: 'The signing deadline has passed. Ask for a fresh activation plan.'};
  if (!plan || !Number.isSafeInteger(plan.cats) || plan.cats < 1 || typeof plan.message !== 'string' ||
      typeof plan.holder !== 'string' || plan.holder.toLowerCase() !== args.holder.toLowerCase() ||
      !/^[0-9a-f-]{36}$/i.test(plan.nonce || '') || !(end > issued && end-issued <= 30 * 86400e3) ||
      !(deadline > issued && deadline-issued <= 300000) ||
      !Array.isArray(ids) || ids.length !== plan.cats || new Set(ids).size !== plan.cats ||
      ids.some(id => !Number.isSafeInteger(id) || id < 1 || id > 5678))
    throw fail(`The City could not confirm the wallet’s Cats. Open the work page (${WORK_PAGE}) or try again.`, 503);
  // The signing page rebuilds this same v2 consent message before it opens the wallet.
  const untilDisplay = new Intl.DateTimeFormat('en-US', {timeZone:'America/New_York', year:'numeric', month:'short',
    day:'numeric', hour:'numeric', minute:'2-digit', hour12:true}).format(new Date(end)) + ' ET';
  const expected = ['New Jazz City activation','',`Site: ${SITE}`,`Holder: ${plan.holder}`,'Network: Robinhood Chain',
    `Put these JazzCats to work: ${ids.map(id => '#'+id).join(', ')}.`,
    `The City can match them to jobs they can do and deliver that work until ${untilDisplay}.`,
    'This replaces existing City Jobs enrollments and their end dates. Any work limits you already set still apply. Use the City’s stop-all option to end this enrollment early. Pay lands in each Cat’s own wallet when released.',
    'This signature cannot move funds, approve a token or spend from any wallet. There is no gas charge.',
    `Nonce: ${plan.nonce}`].join('\n');
  if (plan.message !== expected) throw fail(`The City returned unfamiliar consent text. Start a fresh plan on the work page (${WORK_PAGE}).`,503);
  // When the Cats' current end dates can be read (the City's enrollment list, matched to this plan's Cats and holder), the
  // answer says when they stop now. A failed read only leaves that sentence out; the plan is the same either way.
  const listed = await deps.site('/api/city/cats').catch(() => null);
  const mine = Array.isArray(listed?.cats) ? listed.cats.filter(c => ids.includes(Number(c.cat)) && c.active &&
    shortOf(c.holder) === shortOf(plan.holder) && Date.parse(c.until) > Date.now()) : [];
  const ends = mine.map(c => Date.parse(c.until)), working = new Set(mine.map(c => Number(c.cat))).size;
  const first = ends.length ? Math.min(...ends) : null;
  const nowLine = first == null ? '' : working < plan.cats ? `${working} of your ${plan.cats} Cats are working; the first stops ${etWhen(first)}. `
    : new Set(ends).size > 1 ? `Your Cats are working; the first stops ${etWhen(first)}. ` : `Your ${plan.cats === 1 ? 'Cat is' : 'Cats are'} working until ${etWhen(first)}. `;
  const renew = `One free signature keeps ${plan.cats === 1 ? 'your Cat' : `all ${plan.cats} of your Cats`} working 30 more days, until ${etWhen(end)}.`;
  return {...common, cats: plan.cats, until: plan.until, untilDisplay, ...(first != null ? {workingUntil: new Date(first).toISOString(), workingUntilDisplay: etWhen(first)} : {}), renew,
    next: `${nowLine}${renew} Open ${WORK_PAGE}, check the full wallet address, Cats and end date on the fresh plan, and sign once in your own wallet.`};
}

// deps: {site(path) → JSON (newjazzcity.pages.dev), worker(path) → JSON (this worker's own routes), origin}. GET only.
export async function catMode(args = {}, deps) {
  if (args.all === true) return allCatsMode(args, deps);
  if (args.holder != null) throw fail('Choose whether to put all your Cats to work, or ask about one Cat.');
  const cat = catNum(args.cat);
  const change = args.mode == null ? null : cleanChange(args);
  const [modesNow, cats, sets, budget, spend] = await Promise.all([
    deps.site(`/api/city/modes?cat=${cat}`), deps.site('/api/city/cats').catch(() => null),
    deps.worker(`/cat/${cat}/sets`).catch(() => null), deps.worker(`/cat/${cat}/orbio/budget`).catch(() => null),
    deps.worker(`/cat/${cat}/spend`).catch(() => null)]);
  if (!modesNow?.holder) throw fail(modesNow?.error || 'Could not read who controls this Cat right now.', 503);
  // A failed enrollment read is never "not enrolled": the round reads its own table, so lanes could still be on.
  const catsKnown = !!cats && !cats.error && Array.isArray(cats.cats);
  const holder = modesNow.holder, row = catsKnown ? cats.cats.find(c => Number(c.cat) === cat) : null;
  const enrolled = !!(row && row.active && shortOf(row.holder) === shortOf(holder) && Date.parse(row.until) > Date.now());
  const lanes = Array.isArray(modesNow.modes?.work) ? modesNow.modes.work : null;   // null: every lane
  // The schedule list must be read to know what runs; a failed read is never taken as "no schedules".
  const setsKnown = !!sets && !sets.error && Array.isArray(sets.autoplay);
  const schedules = setsKnown ? sets.autoplay.map(s => ({id: s.id, set: s.set, every: s.every, argsDigest: s.argsDigest ?? null})) : [];
  const jobsOn = enrolled && (lanes == null || lanes.length > 0);
  // Unknown, not manual, when the schedules could not be read and no lane is on: a schedule may still be running.
  const lanesOn = lanes == null || lanes.length > 0;
  const mode = jobsOn || schedules.length ? 'auto' : (!setsKnown || (!catsKnown && lanesOn)) ? 'unknown' : 'manual';
  const now = {mode, holder, epoch: modesNow.epoch,
    jobs: catsKnown ? {enrolled, until: enrolled ? row.until : null, ...(enrolled ? {untilDisplay: etWhen(Date.parse(row.until))} : {}), lanes: jobsOn ? (lanes ?? 'every lane') : [], ...(row && !enrolled ? {note: 'An earlier enrollment does not hold for the current holder (or has ended).'} : {})}
      : {enrolled: null, lanes: lanesOn ? (lanes ?? 'every lane') : [], note: 'Could not read the City\'s enrollments just now.'},
    sets: setsKnown ? schedules : null, ...(setsKnown ? {} : {setsNote: 'Could not read the Cat\'s set schedules just now.'}), orbio: budget?.current ? {daily: budget.current.daily, monthly: budget.current.monthly, perCall: budget.current.perCall, left: budget.current.left} : null,
    spend: spend && !spend.error ? {day: spend.day, cap: spend.cap, spent: spend.spent, left: spend.left, rule: spend.rule} : null};
  // The end date is known: say it, and that one free signature (the whole-wallet plan) keeps every Cat working 30 more days.
  const renew = jobsOn ? {say: `JazzCat #${cat} is working until ${etWhen(Date.parse(row.until))}. ${RENEW}`, link: WORK_PAGE,
    then: {tool: 'cat_mode', arguments: {all: true, holder, mode: 'auto'}}} : null;
  const out = {schema: 'njc-cat-mode/v1', cat, now, ...(renew ? {renew} : {}), limits: LIMITS, execution: false, custody: false};
  if (!change) return {...out, readCoverage: {enrollments: catsKnown, schedules: setsKnown, budget: !!budget && !budget.error, spend: !!spend && !spend.error}, how: `Change it with cat_mode({cat: ${cat}, mode: "auto" | "manual"}): it returns the texts the holder (${holder}) signs, and one City link to sign them in their own wallet.`};

  const o = deps.origin || 'https://njc-tx-explain.departmentofjazz.workers.dev';
  if (change.mode === 'auto' && !catsKnown)
    throw fail(`Could not read the City's enrollments for JazzCat #${cat}, so auto mode can't be prepared safely (the grant step depends on it). Try again in a minute.`, 503);
  if (!setsKnown && (change.mode === 'manual' || change.sets.length))
    throw fail(`Could not read JazzCat #${cat}'s set schedules, so this change can't be prepared safely (a running schedule could be missed). Try again in a minute.`, 503);
  const steps = [], keep = modesNow.modes && typeof modesNow.modes === 'object' ? modesNow.modes : {};
  const params = {...keep, work: change.mode === 'manual' ? [] : change.lanes, ...(change.cap != null ? {maxSpendUsdgPerDay: change.cap} : {})};
  const m = await deps.site(`/api/city/modes?cat=${cat}&sign=1&params=${encodeURIComponent(JSON.stringify(params))}`);
  if (!m?.message) throw fail('The City did not return the modes text: ' + (m?.error || 'no answer'), 503);
  steps.push({id: 'modes', what: change.mode === 'manual' ? 'The City takes no City Jobs for this Cat (every lane off).' : `City Jobs in these lanes only: ${change.lanes.join(', ')}.`,
    sign: 'personal_sign', message: m.message, post: {url: `${SITE}/api/city/modes`, body: {cat, params: m.params, at: m.at, signature: '<signature>'}}});
  if (change.cap != null) steps[0].what += ` Daily cap across every spend: $${change.cap}.`;
  if (change.mode === 'auto') {
    if (!enrolled) {
      const e = await deps.site(`/api/city/enroll?cat=${cat}`);
      if (!e?.sign?.message) throw fail('The City did not return the enrollment grant: ' + (e?.error || 'no answer'), 503);
      steps.push({id: 'enroll', what: 'Let the City take City Jobs for this Cat each round (up to 90 days; it ends at a sale). No key, no right to move funds.',
        sign: 'eth_signTypedData_v4', typedData: e.sign, post: {url: `${SITE}/api/city/enroll`, body: {message: e.sign.message, signature: '<signature>'}}});
    }
    if (change.budget) {
      const b = await deps.worker(`/cat/${cat}/orbio/budget?daily=${change.budget.daily}&monthly=${change.budget.monthly}&perCall=${change.budget.perCall}`);
      if (!b?.sign) throw fail('The Orbio budget text did not come back: ' + (b?.error || 'no answer'), 503);
      steps.push({id: 'budget', what: `Orbio budget: $${change.budget.daily} a day, $${change.budget.monthly} a month, $${change.budget.perCall} a call, from your own Orbio balance.`,
        sign: 'personal_sign', message: b.sign, post: {url: `${o}/cat/${cat}/orbio/budget`, body: {...change.budget, at: b.at, signature: '<signature>'}}});
    }
    // Every new schedule must fit under the per-Cat limit with the ones already running, or none is prepared:
    // a configuration is never half applied.
    const fresh = [];
    for (const s of change.sets) {
      const q = new URLSearchParams({set: s.set, every: s.every, args: JSON.stringify(s.args)});
      const t = await deps.worker(`/cat/${cat}/sets/autoplay?${q}`);
      if (!t?.sign) throw fail(`The ${s.set} schedule text did not come back: ` + (t?.error || 'no answer'), 400);
      // Already running only if the same set, cadence and arguments (by digest) are scheduled.
      if (t.argsDigest && schedules.some(x => x.set === s.set && x.every === s.every && x.argsDigest === t.argsDigest)) continue;
      fresh.push([s, t]);
    }
    if (schedules.length + fresh.length > AUTOPLAY_MAX)
      throw fail(`JazzCat #${cat} already runs ${schedules.length} schedule(s); ${fresh.length} more would pass the limit of ${AUTOPLAY_MAX}. Stop one first (manual mode stops them all).`, 409);
    for (const [s, t] of fresh) {
      steps.push({id: 'autoplay:' + s.set, what: `Play the ${s.set} set ${s.every === 'daily' || s.every === 'weekly' ? s.every : 'every ' + s.every}, inside the Orbio budget.`,
        sign: 'personal_sign', message: t.sign, post: {url: `${o}/cat/${cat}/sets/autoplay`, body: {set: t.set, every: t.every, args: t.args, at: t.at, signature: '<signature>'}}});
    }
  } else {
    for (const s of schedules) {
      const t = await deps.worker(`/cat/${cat}/sets/autoplay?stop=${encodeURIComponent(s.id)}`);
      if (!t?.sign) throw fail(`The stop text for the ${s.set} schedule did not come back, so manual mode can't be prepared in full: ` + (t?.error || 'no answer'), 503);
      steps.push({id: 'stop:' + s.id, what: `Stop the ${s.set} schedule.`, sign: 'personal_sign', message: t.sign,
        post: {url: `${o}/cat/${cat}/sets/autoplay`, body: {stop: s.id, at: t.at, signature: '<signature>'}}});
    }
  }
  return {...out, change: {mode: change.mode, signer: holder, steps, window: 'Each text is valid for about 15 minutes after it was made: sign them together.',
    how: `The holder ${holder} signs each step's text (personal_sign, or eth_signTypedData_v4 for the enrollment) and POSTs its body with the signature to its url. Or open the City link and sign them there in their own wallet.`},
    next: modeNext(cat, change)};
}
// The City page prepares exactly what the link says: the mode, the lanes and the daily cap. Schedules and an Orbio budget
// it cannot sign faithfully, so a change that asks for them gets no page link: the holder's own agent signs the steps.
function modeNext(cat, change) {
  const page = change.mode === 'manual' || (!change.sets?.length && !change.budget);
  const extra = {cat, mode: change.mode, ...(change.mode === 'auto' ? {lanes: change.lanes.join(',')} : {}), ...(change.cap != null ? {cap: String(change.cap)} : {})};
  return {wall: 'no-grant', why: `Turning JazzCat #${cat} ${change.mode === 'auto' ? 'to auto' : 'to manual'} needs its holder's signatures.`,
    options: [...(page ? [{do: 'Sign on the City page', how: 'Open the link in a browser with the holder wallet; the page prepares the same steps (mode, lanes, daily cap) and your wallet signs each one.'}] : []),
      {do: 'Sign from your own agent', how: page ? 'If your agent holds the holder wallet, sign each step and POST it to its url.'
        : 'This change includes set schedules or an Orbio budget, which only the steps above carry: sign each with the holder wallet and POST it to its url.'}],
    link: page ? getLink('grant', extra) : null, then: {tool: 'cat_mode', arguments: {cat}},
    say: page ? 'Sign on Jazz.Bot\'s page in your own wallet, then tell me and I\'ll check the mode again.' : 'Sign the steps with the holder wallet, then tell me and I\'ll check the mode again.'};
}

export const CAT_MODE_TOOL = {name: 'cat_mode', title: 'Put your JazzCat in auto mode or manual mode (and read which it is in)',
  description: 'Free. Read a JazzCat\'s mode, or change it. Manual: your own agent drives the Cat and nothing runs unless you call. Auto: the City runs it inside limits you sign once: City Jobs in the lanes you allow (every 10 minutes), sets on a schedule (research, pulse, wallet, token, portrait) on your own Orbio balance under a signed budget. ' +
    LIMITS + ' For all Cats, select all with auto mode: one signature for City Jobs, never one per Cat. It gives the exact texts the holder signs and one City link to sign them in their own wallet; nothing is signed here.',
  inputSchema: {type: 'object', additionalProperties: false, properties: {
    all: {type: 'boolean', description: 'With auto mode, prepare one City Jobs activation for all the Cats the wallet holds.'},
    holder: {type: 'string', description: 'Wallet that holds the Cats. If omitted, ask which wallet before preparing a plan.'},
    cat: {type: 'integer', minimum: 1, maximum: 5678},
    mode: {type: 'string', enum: ['auto', 'manual'], description: 'leave out to read the mode'},
    lanes: {type: 'array', items: {type: 'string', enum: LANES}, description: `auto: City Job lanes (default ${DEFAULT_LANES.join(', ')})`},
    sets: {type: 'array', maxItems: V0.sets, items: {type: 'object', required: ['set', 'every'], properties: {set: {type: 'string', enum: SET_NAMES}, every: {type: 'string', enum: EVERY}, args: {type: 'object'}}}, description: 'auto: sets to play on a schedule'},
    budget: {type: 'object', properties: {daily: {type: 'number'}, monthly: {type: 'number'}, perCall: {type: 'number'}}, description: `auto: Orbio budget in USD (at most $${V0.daily}/day, $${V0.monthly}/month, $${V0.perCall}/call here)`},
    cap: {type: 'number', minimum: 0, maximum: V0.cap, description: `auto: the daily cap in USD across every spend the City makes for the Cat (Orbio, jobs, trades, gas), at most $${V0.cap} here`}}}};
