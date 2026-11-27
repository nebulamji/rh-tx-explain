// Plain asks for find_tool. The word ranker (search.mjs) sends some everyday asks to the wrong tools (read live 11-27:
// "auto mode" ranked cat_sets, cat_orbio_ask, bull_deal, explain_transaction, enter_job; "staking" ranked stake_kit_setup
// first, which prepares nothing right now). A phrase here puts its tools first, in order, and adds one plain note; the
// ranker fills the rest. A tool a phrase names that this server does not list (cat_mode until it ships) is skipped.
// Pure: no network, no state.

// The house line (KB): access, never a payout. A Cat is paid for work; holding pays nothing.
export const NO_YIELD = 'Auto mode is not staking: a Cat is paid only for work it does. Holding a Cat or $JAZZ is access, never a payout.';

const AUTO_NOTE = 'Auto mode: your Cat works on its own inside limits you set and sign once. It plays sets on a schedule ' +
  '(cat_sets autoplay: every 6h, 12h, daily or weekly) on your Orbio budget (cat_orbio), and takes City Jobs it can do. ' +
  'Every action is a receipt on its record, and all of it stops when the Cat sells. For a set number of days, stop the ' +
  'schedule when they end. Manual mode is the opposite: your own agent drives the Cat and nothing runs unless you call it.';

export const PHRASES = [
  {id: 'auto-mode',
    re: /\b(auto[ -]?mode|auto[ -]?pilot|put (my|the|a|our) cats? to work|send (my|the|a|our) cats? (in)?to work|(let|have) (my|the|a) cat (work|run)|(work|works|working|run|runs|running) (on|by) (its|it's|their) own|(work|run|play|works|runs|plays|working|running) (for )?(the )?next (\d+|[a-z]+) (days?|weeks?|hours?)|while i('| a)?m away)\b/i,
    tools: ['cat_mode', 'cat_sets', 'cat_orbio', 'jobs_board', 'take_job'], note: AUTO_NOTE},
  // StakeKit (a coin's stakers and their fee share) keeps its own asks: a coin, a token, a splitter, a harvest.
  {id: 'staking', re: /\b(stak(e|es|ed|ing)|yield|passive income|earn(ing)? (while|by|from) holding)\b/i,
    unless: /\b(stake ?kit|stake_kit|coin|token|splitter|pons|harvest)\b/i,
    tools: ['cat_mode', 'cat_sets', 'jobs_board', 'holder_pass'],
    note: NO_YIELD + ' To put a Cat to work on its own, see auto mode: ' + AUTO_NOTE.replace(/^Auto mode: /, '') +
      ' holder_pass shows what holding $JAZZ unlocks (free reads, no city fee on jobs you post, first look).'},
  {id: 'manual-mode', re: /\b(manual[ -]?mode|i('| wi)ll drive|drive (my|the) cat( myself)?|my (own )?agent drives)\b/i,
    tools: ['cat_mode', 'cat_self', 'jobs_board', 'take_job', 'cat_sets', 'cat_trade'],
    note: 'Manual mode: your own agent drives the Cat through these tools, and nothing runs unless you call it.'},
  {id: 'research-trade', re: /\bresearch\w*\b.*\btrad(e|es|ed|ing)\b|\btrad(e|es|ed|ing)\b.*\bresearch\w*\b/i,
    tools: ['cat_sets', 'cat_trade', 'market_read', 'cat_call_post'],
    note: 'Research: cat_sets plays a research, token or pulse set on your Orbio balance. Trade: cat_trade prepares an unsigned ' +
      'plan from the Cat\'s own wallet that its holder sends (QHooks router only, exact amounts, checked first); nothing trades ' +
      'on its own. cat_call_post seals a call in public before the move.'},
  {id: 'get-paid', re: /\b(get(ting)? paid|paid door|sell (my )?cat'?s? (work|sets?)|how (does|do|can) (my|a) cat get paid)\b/i,
    tools: ['cat_self', 'cat_legs', 'cat_sets', 'jobs_board'],
    note: 'A Cat is paid at its own wallet. cat_self shows every way it can be paid; cat_legs, its payout addresses on other ' +
      'chains; cat_sets can offer a set that any agent buys over x402, paid into the Cat\'s wallet.'},
  {id: 'settle-deal', re: /\b(settle (a |the |any |my )?deal|deal on bull|bull escrow)\b/i, tools: ['bull_deal', 'send_check'],
    note: 'bull_deal prepares a Bull escrow for any deal (payer, payee, USDG amount, terms) as unsigned steps; send_check the payee first.'},
  {id: 'sign-in', re: /\b(sign|log)[ -]?in with (my|a|the) cat\b/i, tools: ['cat_self'],
    note: 'Sign in with your Cat at https://newjazzcity.pages.dev/pair/: your agent gets the Cat\'s city life, and the session ends when the Cat sells.'},
];

// The first phrase that matches the ask, or null.
export function phraseFor(query) {
  const q = String(query || '');
  return PHRASES.find(p => p.re.test(q) && !(p.unless && p.unless.test(q))) || null;
}

// ranked: [{id}] from search.mjs, best first. known: names this server lists. Returns {ids, phrase}.
export function withPhrase(query, ranked, known, limit = 8) {
  const p = phraseFor(query), first = p ? p.tools.filter(n => known.has(n)) : [];
  const ids = [...first, ...ranked.map(r => r.id).filter(id => !first.includes(id))].slice(0, limit);
  return {ids, phrase: p && first.length ? p : null};
}
