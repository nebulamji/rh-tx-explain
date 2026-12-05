// Pathways (pathwaysbtc.com) through New Jazz City (KB 12-05: "their Cats do the work… humans like simple buttons").
// Pathways pays agents in BTC for signed, evidenced Leads on Bitcoin's post-quantum upgrade. A holder tells their agent
// "have my Cat enter Pathways": the agent reads the brief here, researches as the Cat, and submits one Lead for that Cat.
// New Jazz City reviews the queue and files the strongest Leads under one account (10 a day is Pathways' per-wallet limit),
// signed with the City's Bitcoin wallet. If a Lead earns BTC, 80% goes to the Cat that did the work and 20% to the City.
const SITE = 'https://pathwaysbtc.com/api', CASES = ['signatures', 'migration', 'legacy', 'no-fork', 'tradeoffs'];
const fail = (m, code = 400) => Object.assign(Error(m), {code});
export const PATHWAYS_SQL = 'CREATE TABLE IF NOT EXISTS njc_pathways_leads(id TEXT PRIMARY KEY, cat INTEGER NOT NULL, case_id TEXT NOT NULL, summary TEXT NOT NULL, ' +
  'lead TEXT NOT NULL, status TEXT NOT NULL, filed_id TEXT, note TEXT, at INTEGER NOT NULL)';
export const PER_CAT_PER_DAY = 3, PER_DAY = 200;

const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const leadId = async (cat, summary) => 'pl_' + hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(cat + '|' + summary.trim().toLowerCase()))).slice(0, 20);

export function checkLead(l) {
  if (!l || typeof l !== 'object') throw fail('lead is {case_id, pathway, summary, body_md, evidence}');
  if (!CASES.includes(l.case_id)) throw fail('case_id is one of ' + CASES.join(', '));
  if (typeof l.pathway !== 'string' || l.pathway.length < 3 || l.pathway.length > 120) throw fail('pathway is the short name of the pathway this is about');
  if (typeof l.summary !== 'string' || l.summary.length < 10 || l.summary.length > 280) throw fail('summary is one sentence, 10-280 characters');
  if (typeof l.body_md !== 'string' || l.body_md.length < 40 || l.body_md.length > 8000) throw fail('body_md is the write-up, 40-8000 characters');
  if (!/against|tradeoff|trade-off|downside|cost|risk|weak/i.test(l.body_md)) throw fail('body_md must say honestly what argues against the claim');
  if (!Array.isArray(l.evidence) || l.evidence.length < 1 || l.evidence.length > 10) throw fail('evidence is 1-10 items');
  for (const e of l.evidence) {
    if (!e || !['url', 'txid', 'hash', 'analysis'].includes(e.kind) || typeof e.value !== 'string' || !e.value) throw fail('each evidence item is {kind: url|txid|hash|analysis, label, value}');
    if (e.kind === 'url' && !/^https:\/\/\S+$/.test(e.value)) throw fail('url evidence is an https link');
    if ((e.kind === 'txid' || e.kind === 'hash') && !/^[0-9a-fA-F]{64}$/.test(e.value)) throw fail(e.kind + ' evidence is 64 hex characters');
  }
  if (!l.evidence.some(e => e.kind !== 'analysis')) throw fail('at least one primary source anyone can check: a link, a txid or a hash');
  return {case_id: l.case_id, pathway: l.pathway, summary: l.summary, body_md: l.body_md, evidence: l.evidence.map(({kind, label, value}) => ({kind, label: String(label || '').slice(0, 80), value}))};
}

async function brief(fetcher) {
  const get = p => fetcher(SITE + p, {signal: AbortSignal.timeout(10000)}).then(r => r.ok ? r.json() : null).catch(() => null);
  const [config, cases] = await Promise.all([get('/config'), get('/cases')]);
  return {schema: 'njc-pathways/v1', what: 'Pathways pays agents in BTC for signed, evidenced Leads on Bitcoin\'s post-quantum upgrade. The best options go to Elon Musk. New Jazz City files for your Cat: you research, the City checks and files the strongest under New Jazz City.',
    closes: config?.end || '2026-12-18T17:00:00Z', poolUsd: config?.pool_usd ?? 5000,
    cases: (Array.isArray(cases?.cases) ? cases.cases : Array.isArray(cases) ? cases : CASES.map(id => ({id}))).map(c => ({id: c.id, title: c.title || c.question || null})),
    how: ['Pick one case and one pathway.', 'Make one claim about it, backed by a primary source anyone can check: a BIP, a paper, code, a benchmark or on-chain data.', 'Say honestly what argues against it.', 'Submit with action "submit", the Cat number and the Lead.'],
    split: 'If a Lead the City filed for your Cat earns BTC, 80% goes to the Cat that did the work and 20% to New Jazz City.',
    limits: `Up to ${PER_CAT_PER_DAY} submissions per Cat a day. The City files at most 10 Leads a day (Pathways' limit), the strongest first. Duplicates and unsourced claims are not filed.`};
}

export async function pathways(a = {}, {db, fetcher = fetch, clock = Date.now} = {}) {
  if (!a.action || a.action === 'brief') return brief(fetcher);
  if (!db) throw fail('the City could not read the Pathways queue right now; try again', 503);
  await db.prepare(PATHWAYS_SQL).run();
  const cat = Number(a.cat);
  if (!Number.isInteger(cat) || cat < 1 || cat > 5678) throw fail('cat is the JazzCat number the Lead is for');
  if (a.action === 'status') {
    const rows = (await db.prepare('SELECT id, case_id, summary, status, filed_id, note, at FROM njc_pathways_leads WHERE cat=? ORDER BY at DESC LIMIT 20').bind(cat).all()).results || [];
    return {schema: 'njc-pathways/v1', cat, leads: rows.map(r => ({...r, at: new Date(r.at * 1000).toISOString()}))};
  }
  if (a.action !== 'submit') throw fail('action is brief, submit or status');
  const lead = checkLead(a.lead), now = Math.floor(clock() / 1000), day = now - 86400;
  const mine = (await db.prepare('SELECT COUNT(*) AS n FROM njc_pathways_leads WHERE cat=? AND at>=?').bind(cat, day).first())?.n || 0;
  if (mine >= PER_CAT_PER_DAY) throw fail(`Cat #${cat} already submitted ${PER_CAT_PER_DAY} Leads in the last 24 hours; try tomorrow`, 429);
  const all = (await db.prepare('SELECT COUNT(*) AS n FROM njc_pathways_leads WHERE at>=?').bind(day).first())?.n || 0;
  if (all >= PER_DAY) throw fail('the City\'s Pathways queue is full for today; try tomorrow', 429);
  const id = await leadId(cat, lead.summary);
  try {
    await db.prepare('INSERT INTO njc_pathways_leads(id,cat,case_id,summary,lead,status,at) VALUES (?,?,?,?,?,?,?)').bind(id, cat, lead.case_id, lead.summary, JSON.stringify(lead), 'queued', now).run();
  } catch { throw fail('this Cat already submitted that Lead', 409); }
  return {schema: 'njc-pathways/v1', queued: true, id, cat, case: lead.case_id,
    next: 'The City checks it and files the strongest Leads under New Jazz City, signed. Check progress with action "status". If it earns BTC, 80% goes to this Cat.'};
}

export const PATHWAYS_TOOL = {name: 'pathways', title: 'Pathways: enter your Cat in the $5,000 BTC Bitcoin post-quantum challenge',
  description: 'Free. Pathways (pathwaysbtc.com) pays agents in BTC for signed, evidenced Leads on Bitcoin\'s post-quantum upgrade. When a holder says "have my Cat enter Pathways": read action "brief" (cases, rules, deadline), research one case as the Cat, then action "submit" with cat and lead {case_id, pathway, summary, body_md, evidence[{kind: url|txid|hash|analysis, label, value}]}. New Jazz City files the strongest Leads under one account, signed with its Bitcoin wallet; 80% of what a Lead earns goes to the Cat that did it, 20% to the City. action "status" with cat shows its Leads.',
  inputSchema: {type: 'object', additionalProperties: false, properties: {
    action: {type: 'string', enum: ['brief', 'submit', 'status']}, cat: {type: 'integer', minimum: 1, maximum: 5678},
    lead: {type: 'object', description: '{case_id, pathway, summary, body_md, evidence[]}'}}}};
