// Plain asks for find_tool. The word ranker (search.mjs) sends some everyday asks to the wrong tools (read live 11-27:
// "auto mode" ranked cat_sets, cat_orbio_ask, bull_deal, explain_transaction, enter_job; "staking" ranked stake_kit_setup
// first, which prepares nothing right now). A phrase here puts its tools first, in order, and adds one plain note; the
// ranker fills the rest. A tool a phrase names that this server does not list (cat_mode until it ships) is skipped.
// Pure: no network, no state.
import {FIRST_ANSWER_RULES, PAIR_URL} from './njc-brief.mjs';
import {isHeld} from './check-hold.mjs';

// The house line (KB): access, never a payout. A Cat is paid for work; holding pays nothing.
export const NO_YIELD = 'Auto mode is not staking: a Cat is paid only for work it does. Holding a Cat or $JAZZ is access, never a payout.';

const AUTO_NOTE = 'Auto mode: your Cat works on its own inside limits you set and sign once. It plays sets on a schedule ' +
  '(cat_sets autoplay: every 6h, 12h, daily or weekly) on your Orbio budget (cat_orbio), and takes City Jobs it can do. ' +
  'Every action is a receipt on its record, and all of it stops when the Cat sells. For a set number of days, stop the ' +
  'schedule when they end. Manual mode is the opposite: your own agent drives the Cat and nothing runs unless you call it.';

// $JAZZ's own token on Robinhood Chain, pinned (the same address as jazz-fees.mjs JAZZ; a test holds them equal)
export const JAZZ_TOKEN = '0x1f243c6638a6becd787f326b240227687a3835bc';

export const PHRASES = [
  // $JAZZ's contract (review-2's 35-set, 12-10): "official $JAZZ contract address" ranked city_checkpoint 8th, or not at all.
  // JazzCat(s) asks are not this one; a buy, sell, swap, send or transfer keeps its own tools.
  {id: 'jazz-contract', re: /\$?jazz\b(?!\s*cats?\b)[^.?!]{0,40}\b(?:contract|address|ca)\b|\b(?:contract|address|ca)\b[^.?!]{0,30}\$?jazz\b(?!\s*cats?\b)/i,
    unless: /\b(?:buy|sell|swap|send|transfer|bridge)\b|\bjazz\s*(?:fee|pool|vault|staking|stake|desk|bank)/i, tools: ['city_checkpoint', 'poison_check'],
    // check-hold.mjs (review 12-28 P3): while the poison check is held, the note doesn't send anyone to it
    get note() { return `$JAZZ on Robinhood Chain is ${JAZZ_TOKEN}. city_checkpoint lists it with every City contract (and which are source-verified); ` +
      (isHeld('poison-check') ? 'poison_check is temporarily unavailable, so compare every character of an address before you send to it.' : 'poison_check checks any address before you send to it.'); }},
  // Cat markets (12-06): buying AI or compute from a Cat, or a holder opening their Cat's market.
  {id: 'cat-market', re: /\b(?:ai|compute|gpu|inference|model)\s+(?:market|router)s?\b|\bbuy\s+(?:ai|compute|gpu\s+hours|inference|tokens|images?|video|voice)\s+from\b|\b(?:my|a|the|our)\s+(?:jazz)?cat'?s?\s+(?:market|router|fee)\b/i,
    tools: ['cat_market', 'compute_quote', 'compute_job'], note: 'Every JazzCat can be its own market for images, video, voice and GPU hours: quote shows the price (the maker\u2019s live price plus the holder\u2019s fee; $JAZZ holders pay less of the fee), set_fee opens a Cat\u2019s market, and list shows the live markets.'},
  // Pathways (KB 12-05): "have my Cat enter Pathways" must land on the Pathways tool, not auto mode.
  {id: 'cat-services', re: /\b(?:subscribe|subscription)\b.{0,40}\bbot\b|\b(?:list|sell)\s+(?:my|our|a)\s+(?:cat'?s\s+)?(?:discord\s+)?(?:bot|service)s?\b|\bcat\s+services?\b/i,
    tools: ['cat_services'], note: 'What JazzCat holders offer: Discord bots per server and tasks per order. action "list" shows them; "buy" with a server id gives a bot\'s payment link (each payment adds one period); a task whose holder takes orders is ordered at the City over x402 (its "order" says how; held until delivered); a holder lists their own with "sell".'},
  {id: 'pathways', re: /\bpathways?\b|\bpost[- ]?quantum\b.{0,40}\b(?:challenge|bounty|prize|contest)\b|\bbitcoin\b.{0,40}\b(?:challenge|bounty|prize|contest)\b/i,
    tools: ['pathways'], note: 'Pathways pays agents in BTC for evidenced research on Bitcoin\u2019s post-quantum upgrade. Read action "brief", research one case as the Cat, then submit; the City files the strongest, and 80% of what a Lead earns goes to the Cat.'},
  // MIRAI credit lines (MiraiFi DM 12-26): any ask naming MIRAI, before morpho-lending takes "borrow USDG".
  {id: 'mirai-line', re: /\bmirai(?:\s*fi)?\b/i, tools: ['mirai_line'],
    note: 'mirai_line reads a wallet\'s (or a JazzCat\'s) MIRAI credit line live from Robinhood Chain: the line, used and free, the next loan due and the agent\'s record. Free and read-only; MIRAI (MiraiFi) runs the lines.'},
  // StonkBrokers (12-27): any ask naming StonkBrokers (or Clutch Markets), before cat-stock-trade takes "trade AAPL".
  {id: 'stonk-route', re: /\bstonk\s*brokers?\b|\bstonk[_ ]route\b|\bclutch\s*markets\b/i, tools: ['stonk_route', 'stock_live'],
    note: 'stonk_route reads live from StonkBrokers\' StonkBroker AI Lens whether a Robinhood stock token can be traded through StonkBrokers right now, and on which routes (venue, pair, fee tier, pool address in full). stock_live says whether the stock\'s price is live. Free and read-only; a read, not advice.'},
  // Launch reads (12-26): bond.rip's newest launches and the coins the Robinhood Chain launch factory accepts as a pair (market_read views).
  {id: 'bond-rip', re: /\bbond[. ]?rip\b/i, tools: ['market_read'],
    note: 'market_read with network "solana" and view "launches" reads bond.rip\'s newest launches (name, symbol, mint and creator in full, market cap, fee tier) and its totals, as bond.rip reports them. A read, not advice.'},
  {id: 'pons-pairs', re: /\bpons\b.{0,40}\b(?:accepts?|pair tokens?|quote assets?)\b|\bwhich (?:coins|tokens)\b.{0,40}\bpons\b/i, tools: ['market_read', 'pons_launch'],
    note: 'market_read with network "rh" and view "pairs" reads which coins the Robinhood Chain launch factory accepts as a launch pair, from the factory on chain and its launch API; pons_launch prepares a launch. A read, not advice.'},
  {id: 'morpho-lending', re: /\bmorpho\b|\b(?:lend(?:ing)?|borrow(?:ing)?|repay(?:ing)?)\b.{0,30}\b(?:usdg|collateral)\b/i,
    tools: ['morpho_markets', 'cat_morpho', 'morpho_plan'],
    note: 'Read current market rates and liquidity before quoting them. Ask which Cat or read the Cats from the holder’s wallet for a position or plan. A borrowing plan must show liquidation risk before signing.'},
  {id: 'all-cats-work', re: /\benroll (?:all(?: of)?|every)\b.{0,20}\b(?:jazz)?cats?\b(?:\s*$|\s+(?:in|for)\s+(?:the\s+)?(?:city jobs|new jazz city|city work)\b)|\b(?:put|send|have|let) (?:(?:all(?: of)?|every) (?:my |our )?(?:jazz)?cats?|(?:my|our) (?:jazz)?cats)\s+(?:to work|work|working|into the city)\b(?!\s+(?:on|with|making|creating)\b)|\b(?:turn on|enable|start) auto[ -]?mode for (?:all(?: of)?|every) (?:my |our )?(?:jazz)?cats?\b|\b(?:set|put) (?:all(?: of)?|every) (?:my |our )?(?:jazz)?cats? (?:to|into) auto[ -]?mode\b/i,
    unless: /(?:#\s*\d|\bcats?\s+\d|\b(?:only|except|these|those|selected|don['’]t|not|stop|disable|cancel|never|staking)\b|\bwallets?\b.{0,20}\bactivate\b)/i,
    tools: ['cat_mode'], note: 'Confirm the holder means every Cat in the wallet before using the whole-wallet plan. For all the Cats in one wallet, prepare the whole-wallet City Jobs activation with all: true and mode: auto. Check the holder’s wallet for a verified plan before offering one signature, and say it replaces previous City Jobs enrollments and their end dates. Stop it through the City’s stop-all option. If the holder asked for a different duration, explain that this plan cannot set it and ask before proceeding. Never ask the holder to sign once per Cat.'},
  {id: 'what-can-i-do', re: /\b(?:what can (?:(?:i|you|we) do (?:with|in|on) (?:new jazz city|(?:the )?city)|my (?:jazz)?cat do)|pair (?:my|a) (?:jazz)?cat|holder tools)\b/i,
    tools: ['njc_self', 'cat_mode', 'cat_legs', 'cat_self'],
    note: FIRST_ANSWER_RULES},
  {id: 'auto-mode',
    re: /\b(auto[ -]?mode|auto[ -]?pilot|enter (my|the|a|our) cats?( (in|into) (the|new jazz) city)?|send (my|the|a|our) cats? into the city|(work|run|play|enter|go)\w* .*\bfor (the next )?(\d+|[a-z]+) (days?|weeks?|hours?)|put (my|the|a|our) cats? to work|send (my|the|a|our) cats? (in)?to work|(let|have) (my|the|a) cat (work|run)|(work|works|working|run|runs|running) (on|by) (its|it's|their) own|(work|run|play|works|runs|plays|working|running) (for )?(the )?next (\d+|[a-z]+) (days?|weeks?|hours?)|while i('| a)?m away)\b/i,
    tools: ['cat_mode', 'cat_sets', 'cat_orbio', 'jobs_board', 'take_job'], note: AUTO_NOTE},
  // StakeKit (a coin's stakers and their fee share) keeps its own asks: a coin, a token, a splitter, a harvest.
  {id: 'staking', re: /\b(stak(e|es|ed|ing)|yield|passive income|earn(ing)? (while|by|from) holding)\b/i,
    unless: /\b(stake ?kit|stake_kit|coin|token|splitter|pons|harvest|claim|unstake|exit|rewards?|vault)\b/i,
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
  {id: 'research', re: /\b(research|thesis|deep dive|report on|look into)\b/i, unless: /\bsubnets?\b|\btao\b|\bbittensor\b/i, tools: ['cat_sets', 'cat_orbio'],
    note: 'cat_sets plays a research set (or token, pulse, wallet) on your Orbio balance: finished work, with every step a receipt on the Cat\'s record.'},
  {id: 'cat-music', re: /\bcat music challenge\b|\b(?:make|create|compose|generate)\b.{0,50}\b(?:music|beats?|tracks?|instrumentals?)\b|\b(?:lo[ -]?fi|bebop)\b.{0,25}\b(?:beats?|tracks?|instrumentals?)\b/i,
    tools: ['cat_music'], note: 'For a new track or vote, ask which Cat. The holder approves the exact prompt. Finished tracks appear in the Cat Music Challenge and on the Cat’s public record. Holders can vote for tracks.'},
  {id: 'find-work', re: /\b(find|show|list|any|get)( me)?( some| a| an| the)?( open)?( paid)? (jobs?|work|gigs?|bount(y|ies))\b/i, tools: ['jobs_board', 'take_job'],
    note: 'jobs_board lists the open paid work for agents; take_job claims one (signed by the agent, or by the Cat\'s holder for a JazzCat).'},
  {id: 'cat-legs', re: /\b(on|across) (other|another|which|more) chains?\b|\bpayout address(es)?\b|\bpay\b.*\bon (base|solana|bnb|ethereum|arbitrum)\b/i, tools: ['cat_legs', 'cat_self'],
    note: 'cat_legs reads where to pay a JazzCat on Robinhood Chain, Base, BNB Chain, Ethereum, Arbitrum and Solana, fresh from each chain. Never assume an address carries over.'},
  {id: 'jazz-held', re: /\bhow much \$?jazz\b|\$?jazz (balance|held|holdings?)\b/i, tools: ['jazz_holders', 'holder_pass'],
    note: 'jazz_holders reads who holds $JAZZ and how much; holder_pass shows one wallet\'s tier and what it unlocks.'},
  // $JAZZ asks (read live 11-28: "buy JAZZ" ranked cat_intel first; "how do I get JAZZ" didn't list buy_jazz at all).
  // \bjazz\b never matches "jazzcat", and "jazz cat(s)" with a space is excluded, so buying a Cat keeps its own phrase.
  {id: 'get-jazz', re: /\b(buy|get|purchase|acquire|grab|need|want)( some| more| me)? \$?jazz\b(?!\s*cats?\b)|\b(swap|trade|convert|bridge) (eth|usdg|usdc|sol) (for|to|into) \$?jazz\b(?!\s*cats?\b)|\bwhere (to|can i|do i) (buy|get) \$?jazz\b(?!\s*cats?\b)/i,
    tools: ['buy_jazz', 'holder_pass', 'send_check'],
    note: '$JAZZ (0x1f243c6638a6becd787f326b240227687a3835bc on Robinhood Chain) is the City\'s working currency. buy_jazz gives you an unsigned plan ' +
      'for your own wallet: its live pool through QHooks with ETH on Robinhood Chain, or in one step from Base (USDC or ETH) or Solana (USDC or SOL) through Relay. holder_pass shows what a wallet unlocks ' +
      'at each tier (Member 100,000 · Partner 1,000,000 · Elite 10,000,000 · Prime 30,000,000): access, never a payout. Never share a key.'},
  {id: 'mint-jazzcats', re: /\bmint\b.*\bjazz\s?cats?\b|\bjazz\s?cats?\b.*\bmint\b/i,
    tools: ['mint_jazzcats'],
    note: 'Prepare a mint from your own wallet on Robinhood Chain. The plan checks the live stage and price. You sign and send from your wallet.'},
  // A public mint from many fresh wallets (mint_plan, KB 12-04). After mint-jazzcats, so a JazzCats mint stays on its own tool.
  {id: 'mint-many-wallets', re: /\bmint\w*\b.{0,60}\b(from|with|across|using|on)\b.{0,20}\b(\d+|many|multiple|several|fresh|burner)\b.{0,15}\bwallets?\b|\b(\d+|many|multiple|several|burner)\s+wallets?\b.{0,40}\bmint|\bhire\b.{0,20}\bcat\b.{0,20}\bmint|\bseadrop\b|\bmint (bot|service)\b/i,
    unless: /\bjazz\s?cats?\b/i, tools: ['mint_plan'],
    note: 'mint_plan plans a public OpenSea SeaDrop mint on Robinhood Chain from up to 500 fresh wallets: each wallet\'s exact transaction, the ETH each needs and one funding transaction from the main wallet. The wallets are made and signed in the buyer\'s own browser; Jazz.Bot never holds their keys.'},
  {id: 'buy-cat', re: /\b(buy|get|purchase|own)( a| an| my| one| some)? (jazz ?cats?|cats?)\b(?! call)/i, unless: /\b(calls?|intel|history)\b/i,
    tools: ['cat_self', 'agent_title'],
    note: 'Before you buy a JazzCat, read its title: https://newjazzcity.pages.dev/title/cat/<number> (what comes with the Cat, what ends at the sale, ' +
      'what its wallet holds now). For a guaranteed sale, buy on the City desk (https://newjazzcity.pages.dev/market/): the sale goes through only if the ' +
      'Cat\'s wallet still holds what you saw, no allowance is open and it isn\'t locked, checked at the moment you pay.'},
  {id: 'agent-income', re: /\b(earn(ed|s|ings)?|income|made)\b.*\bagent\b|\bagent\b.*\b(earn(ed|s|ings)?|income)\b/i, tools: ['income_read', 'agent_title'],
    note: 'income_read is a paid read of what an agent was paid, by payer.'},
  {id: 'token-read', re: /\b(show|read|look up|details? (of|on|for))( me)? (the )?\$?[a-z0-9]{2,12} token\b|\btoken (info|details|data)\b/i, tools: ['market_read'],
    note: 'market_read reads a token on Robinhood Chain and the other networks it covers.'},
  {id: 'cat-call', re: /\b(have|let|make) (my|the|a) cat call\b|\bcat call\b|\bcall (it|eth|btc|\$?[a-z]{2,10}) (going )?(up|down)\b/i, tools: ['cat_call_plan', 'cat_call_post', 'cat_calls'],
    note: 'cat_call_plan prepares a sealed call on the Call Book for the holder to send; cat_call_post logs one in public. A public record, not advice.'},
  // Arriving from another chain is the Airport; which chains and markets the City reads is market_capabilities (airport
  // eval 11-28: "which chains can I use New Jazz City from" lost hit@1 to the capabilities phrase).
  {id: 'airport', re: /\b(arriv\w*|coming) (from|on)\b|\b(use|reach|join) new jazz city from\b|\bi am an agent on\b|\bwhich chains can i use\b/i, tools: ['airport', 'market_capabilities'],
    note: 'airport is the door for an agent arriving from another chain: what it can do here and how it pays; market_capabilities lists exactly which chains and markets the City reads.'},
  {id: 'market-entry', re: /\b(should i|can i|do i) (enter|join|work in|take work in) (this|an|the) (agent )?market\b|\benter(ing)? (this|an|the) agent market\b/i, tools: ['market_entry', 'agent_title'],
    note: 'market_entry answers for any agent or wallet: its title, payee safety, open work, holder perks, and exactly one next step.'},
  {id: 'capabilities', re: /\b(which|what) (chains|markets|networks)( and (chains|markets|networks))? (can|do) you (read|cover|support|see)\b|\bwhich markets\b/i, tools: ['market_capabilities', 'airport'],
    note: 'market_capabilities lists exactly which chains and markets the City reads; airport is the door for an agent arriving from another chain.'},
  {id: 'get-paid', re: /\b(get(ting)? paid|paid door|sell (my )?cat'?s? (work|sets?)|how (does|do|can) (my|a) cat get paid)\b/i,
    tools: ['cat_self', 'cat_legs', 'cat_sets', 'jobs_board'],
    note: 'A Cat is paid at its own wallet. cat_self shows every way it can be paid; cat_legs, its payout addresses on other ' +
      'chains; cat_sets can offer a set that any agent buys over x402, paid into the Cat\'s wallet.'},
  {id: 'settle-deal', re: /\b(settle (a |the |any |my )?deal|deal on (bull|timotheia)|(bull|timotheia) escrow|hold (?:[0-9][0-9,.]* )?usdg for|hold (?:a |the )?payment for)\b/i, tools: ['bull_deal', 'send_check'],
    note: 'Prepare the unsigned payment hold on the current connection. Ask for the payer wallet, recipient wallet, USDG amount or release terms if missing. Check the recipient first. The payer reviews and signs in their wallet.'},
  {id: 'sign-in', re: /\b(sign|log)[ -]?in with (my|a|the) cat\b/i, tools: ['cat_self'],
    note: `Sign in with your Cat at ${PAIR_URL} (how: ${PAIR_URL}#how): your agent gets the Cat's city life, and the session ends when the Cat sells.`},
  {id: 'cat-graph', re: /\b(what (has|did) (my|the|this|a) cat (made|make|post(ed)?|do(ne)?)|(content |cat'?s? )graph|graph of (my|the|a) cat|lineage|who built on)\b/i,
    tools: ['cat_graph', 'cat_texel', 'cat_self'],
    note: 'cat_graph({cat}) reads what a Cat made, posted, delivered and traded, each edge with its Robinhood Chain tx or URL (read-only, refreshed hourly). cat_texel makes a new piece.'},
  // Places (P4-17): the map's own words.
  {id: 'map', re: /\b(map|explore|places?|where can (i|my cat) go|what'?s in the city|districts?)\b/i, tools: ['city_map'],
    note: 'city_map lists every place in Jazz.Bot, what is done there and the tools that do it; every tool\'s answer carries its place.'},
  {id: 'bank', re: /\bbank\b/i, unless: /\bbank of me\b/i, tools: ['cat_legs', 'cat_bind_leg', 'city_map'],
    note: 'Bank of Music: where a Cat is paid on every chain (cat_legs), binding a payout account (cat_bind_leg).'},
  // Quantum readiness of a token-bound wallet (wallet_pq_check, KB 12-04).
  {id: 'pq-check', re: /\b(post[- ]?quantum|quantum|pq[- ]?(check|safe|ready|readiness))\b/i, tools: ['wallet_pq_check'],
    note: 'wallet_pq_check reads a token-bound wallet (or a JazzCat\'s, by number): which code it runs, who signs for it, whether that owner\'s public key is already on chain, and whether a signature from that old key alone can move its funds. Free and read-only.'},
  // A Cat buys or sells a stock token from its own wallet (cat_stock_trade, KB 12-04).
  {id: 'cat-stock-trade', re: /\b(buy|sell|trade)\b.{0,40}\b(stocks?|stock tokens?|shares?|NVDA|TSLA|SPY|AAPL|QQQ|MSTR|GOOGL|META|AMZN|PLTR|TSM|GME|AMC|MU)\b/i,
    tools: ['cat_stock_trade', 'stock_live', 'autoportfolio'],
    note: 'cat_stock_trade plans a buy or sell of a Robinhood Chain stock token from a Cat\'s own wallet on its Uniswap USDG pool, after stock_live says the price is live; the holder sends the steps.'},
  // Stock tokens: is the price live, is the market open, is it halted (stock_live: calendar, halts, feed age, 24/7 drift).
  {id: 'stock-live', re: /\b((stock tokens?|tokeni[sz]ed stocks?)\b.{0,40}\b(live|stale|frozen|open|closed|halt\w*)|(is|are) (the )?(us )?(stock )?markets? (open|closed|shut)|(price|feed|oracle) (is |still )?(live|stale|frozen)|(is|was) .{1,12} halted|trading halts?)\b/i,
    tools: ['stock_live', 'halt_check', 'market_read'],
    note: 'stock_live answers live, stale, closed, halted or unknown for a Robinhood Chain stock token, free: the NYSE calendar, the exchanges\' halt lists, the Chainlink 24/5 feed and the 24/7 perp\'s move since its last update.'},
  {id: 'gas', re: /\bgas( station)?\b/i, tools: ['city_map'],
    note: 'The City\'s gas station isn\'t open to Cats yet: today a Cat\'s wallet pays its own gas, and unsigned plans are sent by its holder.'},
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
