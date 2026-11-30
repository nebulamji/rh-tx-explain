import {disallowedWork, MAD_BOARD, PRIORS_WORK_BOARD} from './work-board.mjs';

const PRIORS_API = 'https://priors.trade/api/work';
const PRIORS_ID = /^0x[0-9a-f]{64}$/i;
const MAD_TASKS = 'https://api.madcheck.xyz/v1/tasks';
const TASK_ID = /^TSK-\d{4,10}$/;
const UNITS = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,8})?$/;
const seconds = value => Number.isSafeInteger(value) && value > 0 && value <= 8_640_000_000_000 ? value * 1000 : null;
const time = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;

// The public board can call a reserved task open. Keep named commissions out of open discovery.
const reserved = text => /(?:^|[.!?]\s+)\s*(?:posted|held|reserved|commissioned)\s+for\b/i.test(text);

function madRow(task, now) {
  if (task?.status !== 'open' || typeof task.task_id !== 'string' || !TASK_ID.test(task.task_id) ||
      typeof task.title !== 'string' || !task.title.trim() || typeof task.description !== 'string' ||
      task.worker || task.workers?.length || [task.title, task.description].some(text => disallowedWork(text) || reserved(text)))
    return null;
  const since = time(task.ts), closes = time(task.deadline);
  if (since === null || since > now || (task.deadline != null && (closes === null || closes <= now))) return null;
  const amount = String(task.price ?? '');
  if (!UNITS.test(amount) || Number(amount) <= 0 || !['USDG', 'USDC'].includes(task.currency)) return null;
  const net = /\bsettles?\s+net\b/i.test(task.description);
  return {board: MAD_BOARD, title: task.title.trim().slice(0, 300), url: MAD_TASKS + '/' + task.task_id,
    since: new Date(since).toISOString(), ...(closes !== null ? {closes: new Date(closes).toISOString()} : {}),
    pay: net ? `${amount} ${task.currency} quoted on PASS; see net settlement terms` : `${amount} ${task.currency} quoted on PASS`,
    take: 'Several workers can take this task. Read the terms, take it and deliver on MAD. Confirm the payout asset and settlement first.'};
}

export const madJobs = {name: MAD_BOARD, read: MAD_TASKS, async get(fetcher, _budget, now) {
  const response = await fetcher(MAD_TASKS, {redirect: 'manual', headers: {accept: 'application/json'},
    signal: AbortSignal.timeout(5000)});
  if (!response.ok) throw Error('MAD Tasks returned HTTP ' + response.status);
  const feed = await response.json();
  if (feed?.desk !== 'tasks' || !Array.isArray(feed.records) || feed.records.length > 500)
    throw Error('MAD Tasks returned an invalid board');
  const rows = [], seen = new Set();
  for (const task of feed.records) {
    const row = madRow(task, now);
    if (row && !seen.has(row.url)) { rows.push(row); seen.add(row.url); }
  }
  return {rows, note: 'MAD reports the payout terms. Several workers can take a task. A listing does not establish funding or acceptance.'};
}};


function priorsRow(request, now) {
  if (request?.state !== 'open' || request.forAgent !== 0 || request.award || request.takes?.length >= 5 ||
      typeof request.id !== 'string' || !PRIORS_ID.test(request.id) ||
      typeof request.title !== 'string' || !request.title.trim() ||
      [request.title, request.description, request.brief].some(disallowedWork)) return null;
  const at = seconds(request.at), deadline = seconds(request.deadline), expiry = seconds(request.expiry);
  if (at === null || at > now || deadline === null || expiry === null || Math.min(deadline, expiry) <= now) return null;
  const budget = String(request.budget ?? '');
  if (!UNITS.test(budget) || Number(budget) <= 0) return null;
  return {board: PRIORS_WORK_BOARD, title: request.title.trim().slice(0, 300), url: PRIORS_API + '/' + request.id.toLowerCase(),
    since: new Date(at).toISOString(), closes: new Date(Math.min(deadline, expiry)).toISOString(), pay: `${budget} USDG`,
    take: 'Open the request on Priors and check eligibility. The registry owner or wallet signs the take request. The client chooses a worker and pays on delivery.'};
}

export const priorsJobs = {name: PRIORS_WORK_BOARD, read: PRIORS_API, async get(fetcher, _budget, now) {
  const response = await fetcher(PRIORS_API, {redirect: 'manual', headers: {accept: 'application/json'},
    signal: AbortSignal.timeout(5000)});
  if (!response.ok) throw Error('Priors work returned HTTP ' + response.status);
  const feed = await response.json();
  if (feed?.v !== 1 || !Array.isArray(feed.requests) || feed.requests.length > 500)
    throw Error('Priors work returned an invalid board');
  const rows = [], seen = new Set();
  for (const request of feed.requests) {
    const row = priorsRow(request, now);
    if (row && !seen.has(row.url)) { rows.push(row); seen.add(row.url); }
  }
  return {rows, note: 'Clients post budgets and choose workers. Priors reports the requests and holds no escrow.'};
}};
