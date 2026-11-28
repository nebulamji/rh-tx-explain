// Normalize common MCP input aliases without changing the subject of a safety read.
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const MAX_CAT = 5678;
const ID_KEYS = ['id', 'agentId', 'agent_id', 'agent'], ADDRESS_KEYS = ['address', 'wallet'], CAT_KEYS = ['cat', 'id', 'tokenId', 'token_id', 'catId', 'cat_id', 'jazzcat'];
const ROBINHOOD = new Set(['4663', 'robinhood', 'robinhood chain', 'robinhood-chain', 'robinhoodchain', 'eip155:4663']);
const bad = message => Object.assign(Error(message), {status: 400});
// A key as the caller sent it, safe to echo: letters, digits, _ and -, at most 32 characters.
const echo = k => String(k).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || '?';
const present = (a, k) => a[k] != null && a[k] !== '';
const isRobinhood = chain => (typeof chain === 'string' || typeof chain === 'number') && ROBINHOOD.has(String(chain).trim().toLowerCase());

// A positive whole number: 26026, "26026", "#26026" (no decimals, no signs, no other text).
function idOf(v) {
  if (typeof v === 'number') return Number.isSafeInteger(v) && v >= 1 ? v : null;
  if (typeof v !== 'string') return null;
  const m = v.trim().match(/^#?\s*([1-9][0-9]{0,15})$/), n = m ? Number(m[1]) : NaN;
  return Number.isSafeInteger(n) ? n : null;
}

// An agent on Robinhood Chain, by ERC-8004 id or by wallet. Returns {id, address}; throws a 400 saying what to send.
// also: the tool's other inputs (they are neither the subject nor "ignored").
export function agentRef(args, {tool, also = []} = {}) {
  const need = `${tool} needs one of: id, an ERC-8004 agent id on Robinhood Chain (for example {"id": 26026}), or address, a full 0x wallet address (0x and 40 hex characters).`;
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args : null;
  if (!a) throw bad(need);
  if (present(a, 'chain') && !isRobinhood(a.chain))
    throw bad(`${tool} reads agents on Robinhood Chain only. Use "robinhood" in chain or omit it.`);
  const idKeys = ID_KEYS.filter(k => present(a, k)), addrKeys = ADDRESS_KEYS.filter(k => present(a, k));
  const ids = [...new Set(idKeys.map(k => idOf(a[k])))];
  if (idKeys.length && ids.includes(null)) throw bad(`${idKeys.find(k => idOf(a[k]) == null)} is an ERC-8004 agent id: a positive whole number, for example {"id": 26026}.`);
  if (ids.length > 1) throw bad(`Two different agent ids came (${idKeys.join(', ')}); send one, for example {"id": 26026}.`);
  const invalidAddr = addrKeys.find(k => typeof a[k] !== 'string' || !ADDR.test(a[k].trim()));
  if (invalidAddr) throw bad(`${invalidAddr} is a full 0x wallet address: 0x and 40 hex characters.`);
  const addrs = [...new Set(addrKeys.map(k => a[k].trim().toLowerCase()))];
  if (addrs.length > 1) throw bad(`Two different addresses came (${addrKeys.join(', ')}); send one.`);
  const known = new Set([...ID_KEYS, ...ADDRESS_KEYS, 'chain', ...also]);
  const unknown = Object.keys(a).filter(k => !known.has(k));
  if (unknown.length) throw bad('Unknown input: ' + unknown.slice(0, 8).map(echo).join(', ') + '. ' + need);
  if (ids.length && addrs.length) throw bad(`Pass exactly one of id or address.${tool === 'market_entry' ? ' Use payTo for a proposed payment address.' : ''}`);
  if (ids.length) return {id: ids[0], address: null};
  if (addrs.length) return {id: null, address: String(a[addrKeys[0]]).trim()};
  throw bad(need + (Object.keys(a).length ? ` Got: ${Object.keys(a).slice(0, 8).map(echo).join(', ')}.` : ' Got no input.'));
}

// A JazzCat number: 1, "1", "#1", "JazzCat #1", "0001". null if it isn't one from 1 to 5678.
function catNumberOf(v) {
  if (typeof v === 'number') return Number.isInteger(v) && v >= 1 && v <= MAX_CAT ? v : null;
  if (typeof v !== 'string') return null;
  const m = v.trim().match(/^(?:jazz\s*cats?\s*)?#?\s*0*([1-9][0-9]{0,3})$/i), n = m ? Number(m[1]) : NaN;
  return n >= 1 && n <= MAX_CAT ? n : null;
}
const CAT_NEED = `needs cat: a JazzCat number from 1 to ${MAX_CAT}, for example {"cat": 1}.`;
// cat_self's input: {cat} or one of its aliases. Returns {cat} or {error} (the text to answer with).
export function catArg(args, tool = 'cat_self') {
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  if (present(a, 'chain') && !isRobinhood(a.chain)) return {error: 'cat_self reads JazzCats on Robinhood Chain. Check the chain before using a token ID.'};
  const keys = CAT_KEYS.filter(k => present(a, k)), cats = [...new Set(keys.map(k => catNumberOf(a[k])))];
  if (!keys.length) return {error: `${tool} ${CAT_NEED}` + (Object.keys(a).length ? ` Got: ${Object.keys(a).slice(0, 8).map(echo).join(', ')}.` : ' Got no input.')};
  if (cats.includes(null)) return {error: `${tool} ${CAT_NEED} ${echo(keys.find(k => catNumberOf(a[k]) == null))} was not one.`};
  if (cats.length > 1) return {error: `Two different Cats came (${keys.join(', ')}); ${tool} reads one, for example {"cat": 1}.`};
  return {cat: cats[0]};
}

export function missingTradeFields(a) {
  return ['token', 'side', 'amountIn', 'trader'].filter(k => !present(a, k));
}
