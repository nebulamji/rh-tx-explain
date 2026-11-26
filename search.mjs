// One small ranker for New Jazz City's own lookups (find_tool, tao_subnets). No model and no network: words, a light
// stem, prefix matches ("unlock" finds "unlocks", "code" finds "codebases"), and IDF weights, so a rare word in the ask
// ("solana", "rag") counts for more than a common one ("agent", "ai").
const STOP = new Set(('a an the for to of in on and or my me i im you your we our with from by is are am be can could do does ' +
  'what which that this it its as at use using want need get how there please some any one all just like').split(' '));
export const stem = w => w.length > 4 ? w.replace(/(ies)$/, 'y').replace(/(ing|ed|es|s)$/, '') : w;
export const tokens = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').split(' ')
  .filter(w => w.length > 1 && !STOP.has(w)).map(stem);
// A longer word in the text matches the ask ("unlock" → "unlocks"); a longer ask word matches only a near-whole text word
// ("natively" → "native"), so "jazzcat" does not match every "jazz".
const match = (q, h) => q === h || (q.length >= 4 && h.startsWith(q)) || (h.length >= 5 && q.startsWith(h) && q.length - h.length <= 2);
// docs: [{id, name, text}]. Returns [{id, score, coverage, nameHit}] for docs that match at least one query word, best first.
export function rank(query, docs) {
  const q = [...new Set(tokens(query))]; if (!q.length) return [];
  const toks = docs.map(d => ({id: d.id, name: tokens(String(d.name || '').replaceAll('_', ' ')), all: new Set([...tokens(String(d.name || '').replaceAll('_', ' ')), ...tokens(d.text)])}));
  const df = w => toks.filter(t => [...t.all].some(h => match(w, h))).length;
  const idf = Object.fromEntries(q.map(w => [w, Math.log(1 + docs.length / (1 + df(w)))])), total = q.reduce((s, w) => s + idf[w], 0) || 1;
  return toks.map(t => {
    const hit = q.filter(w => [...t.all].some(h => match(w, h))), inName = q.filter(w => t.name.some(h => match(w, h)));
    const coverage = hit.reduce((s, w) => s + idf[w], 0) / total, nameCoverage = inName.reduce((s, w) => s + idf[w], 0) / total;
    // The name bonus grows with how much of the ask (by weight) the name itself covers, so a word every name shares
    // ("city") adds little and the one that sets a tool apart ("chains") adds most.
    return {id: t.id, coverage, nameHit: inName.length > 0, score: coverage + 0.5 * nameCoverage};
  }).filter(x => x.coverage > 0).sort((a, b) => b.score - a.score);
}
