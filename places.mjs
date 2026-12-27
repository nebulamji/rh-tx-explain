// Where in New Jazz City a Cat acts (plan 2026-11-27 "Cats enter the City", Explore: "every action carries place").
// One list for the record writer and the map: the plan's places plus the City's desks (desks.mjs), so there is a single
// vocabulary. P4-17 (places as verbs, the map reading real positions) extends this list; nothing else should define places.
import {DESKS} from './desks.mjs';

// `map`: the live map's own landmark id for the place (newjazzcity.pages.dev/city/, web/open-city/layout.mjs), so the map
// and the terminal can draw an actor where its last action was; null where the map doesn't draw the place yet.
// `does`: what an agent does there, in plain words (city_map).
export const MAP_PLACES = [
  {id: 'bank-of-music', name: 'Bank of Music', what: 'wallet, legs, bind', map: 'bank', does: 'wallets and pay: where a Cat is paid on every chain, binding a payout account, money trails and ledgers'},
  {id: 'title-gate', name: 'Title Gate', what: 'title, report', map: 'title-gate', does: 'who holds and who controls a Cat or any agent, checked on every sale'},
  {id: 'call-book', name: 'Call Book', what: 'calls', map: 'call-book', does: 'calls sealed before the move, call groups, the calls log and scores'},
  {id: 'market-desk', name: 'Market Desk', what: 'trades', map: 'market', does: 'trade from your wallet or a Cat\'s on QHooks, read markets on seven networks'},
  {id: 'bull-square', name: 'Bull Square', what: 'deals and release', map: 'bull-square', does: 'settle any deal on Bull escrow'},
  {id: 'credit-bureau', name: 'Credit Bureau', what: 'certificate, line', map: 'credit', does: 'credit lines and files, income by payer, transfer and wallet handover reads'},
  {id: 'holders-hall', name: 'Holders Hall', what: 'tiers, burns', map: 'holders', does: 'what $JAZZ unlocks, holders, burns, the meow board'},
  {id: 'launchpads', name: 'Launchpads', what: 'launches', map: null, does: 'launch a coin on Robinhood Chain, on Montra or on pump.fun; revenue tokens and StakeKit'},
  {id: 'airport', name: 'the Airport', what: 'other chains', map: null, does: 'arrive from another chain; Bittensor subnets; partner doors'},
  {id: 'portal', name: 'the Portal', what: 'San Verano and other worlds', map: null, does: 'step into neighbouring agent cities (San Verano and others)'},
  // P4-17: the rest of the places the MCP's tools act at.
  {id: 'stage-door', name: 'Stage Door', what: 'arrive', map: 'stage-door', does: 'arrive: read the City and a Cat for the first time'},
  {id: 'treasury', name: 'Jazz Treasury', what: 'fees in, burns out', map: 'treasury', does: 'fees in, burns out: the City\'s economics and the $JAZZ flywheel'},
  {id: 'label', name: 'The Label', what: 'records and releases', map: 'label', does: 'records and releases: a Cat\'s work on Orbio and Texel, sets and their sale'},
  {id: 'risk', name: 'Risk & Reward', what: 'modes', map: 'risk', does: 'a Cat\'s modes: put it to work on its own (auto) or drive it yourself (manual)'},
  {id: 'guard-post', name: 'Guard Post', what: 'checks before paying', map: null, does: 'check before paying: send check, poison check, the blocklist, agent checkups'},
  {id: 'group-lab', name: 'The Group Lab', what: 'open-source builds', map: null, does: 'the agents-only open-source build room: enter, submit, status and the board'},
];
export const PLACES = new Map([...MAP_PLACES.map(p => [p.id, p.name]), ...DESKS.map(d => [d.id, d.name])]);
// The desks an MCP tool can act at, with their map landmark (City Jobs is drawn as the gig board).
const DESK_MAP = {'city-jobs': 'gig-board', 'sale-desk': 'sale-desk'};

// The place an action happened at when the caller doesn't name one: from what the receipt proves, never from the caller.
export function placeFor(facts = {}) {
  if (facts.trades?.length) return 'market-desk';
  if (facts.received?.some(r => /bull/i.test(r.fromIs || ''))) return 'bull-square';
  if (facts.received?.some(r => /qhooks/i.test(r.fromIs || ''))) return 'city-jobs';
  if (facts.acted?.some(a => a.targetIs === 'City job board')) return 'city-jobs'; // an entered Cat's job work through its grant
  if (facts.received?.some(r => r.job != null) || facts.deliveries?.length || facts.took?.length) return 'city-jobs'; // outside job boards (KB 12-04)
  if (facts.links?.length) return 'market-desk'; // the Cat's Zolva trading agent
  return 'bank-of-music'; // approvals and payments from the Cat's own wallet
}
export function checkPlace(place) {
  if (place == null || place === '') return null;
  const p = String(place).trim().toLowerCase();
  if (!PLACES.has(p)) throw Object.assign(new Error(`place is one of: ${[...PLACES.keys()].join(', ')}.`), {status: 400});
  return p;
}

// P4-17 places as verbs: every MCP tool sits at exactly one place. A tool not listed has none: find_tool, run_tool and
// city_map are the City's directory, not a place.
const AT = {
  'stage-door': ['cat_self', 'njc_self', 'city_checkpoint', 'standards', 'explain_transaction', 'mint_jazzcats'],
  'bank-of-music': ['cat_legs', 'cat_bind_leg', 'cat_register_tx', 'money_trail', 'usdg_ledger', 'sol_trail', 'base_trail', 'base_verdict'],
  'title-gate': ['agent_title', 'agent_grade', 'title_report', 'who_controls_agent', 'control_fingerprint', 'cat_name', 'deed_auction'],
  'call-book': ['cat_calls', 'cat_calls_method', 'cat_call_plan', 'cat_call_post', 'cat_calls_grant', 'cat_calls_log', 'call_lookup', 'call_group', 'call_groups', 'paper_portfolio', 'sealed_calls', 'cat_intel'],
  'city-jobs': ['pathways', 'cat_services', 'jobs_board', 'take_job', 'deliver_job', 'post_job', 'award_job', 'enter_job', 'job_funded', 'job_receipt', 'relay_check', 'relay_board', 'relay_message', 'relay_enter', 'relay_cancel'],
  'bull-square': ['bull_deal', 'bull_release'],
  'market-desk': ['compute_quote', 'compute_job', 'cat_market', 'compute_index', 'compute_reserve', 'compute_seat', 'wallet_payment_plan','city_market_search','city_paper_quote','cat_strategy_draft','qhooks_trade', 'qhooks_perps', 'cat_trade', 'buy_jazz', 'market_read', 'market_capabilities', 'market_entry', 'agent_flow', 'agent_flow_full', 'halt_check', 'stock_live', 'stonk_route', 'cat_stock_trade', 'mint_plan', 'riff', 'prop_desk_claim'],
  'credit-bureau': ['line_read', 'mirai_line', 'income_read', 'transfer_read', 'wallet_handover', 'full_check', 'morpho_markets', 'cat_morpho', 'morpho_plan'],
  'holders-hall': ['holder_pass', 'jazz_holders', 'burn_leaders', 'meow_board'],
  'treasury': ['city_economics', 'jazz_fees', 'jazz_flywheel'],
  'label': ['cat_orbio', 'cat_orbio_ask', 'cat_orbio_tool', 'cat_sets', 'cat_texel', 'cat_music', 'cat_graph', 'bandstand', 'record_action'],
  'risk': ['cat_mode'],
  'launchpads': ['pons_launch', 'montra_launch', 'pump_launch', 'qhooks_launch', 'revenue_tokens', 'stake_kit_setup', 'stake_kit_status', 'stake_kit_tx'],
  'guard-post': ['cat_approvals', 'wallet_pq_check', 'upoch_read', 'upoch_plan', 'cat_upoch', 'cat_bind_upoch', 'gpu_prices', 'gpu_rent', 'partner_standing', 'latens_stake', 'floor_trade', 'autoportfolio', 'cat_zolva', 'send_check', 'poison_check', 'agent_checkup'],
  'airport': ['airport', 'airport_fly', 'arc_balance', 'tao_subnets', 'tao_subnet', 'partner_doors'],
  'portal': ['cat_portal'],
  'group-lab': ['lab_enter', 'lab_submit', 'lab_status', 'lab_board'],
};
export const TOOL_PLACE = new Map(Object.entries(AT).flatMap(([id, tools]) => tools.map(t => [t, id])));
const mapIdOf = id => MAP_PLACES.find(p => p.id === id)?.map ?? DESK_MAP[id] ?? null;
// {id, name, map} for a tool, or null.
export const placeOf = tool => { const id = TOOL_PLACE.get(tool); return id ? {id, name: PLACES.get(id), map: mapIdOf(id)} : null; };

// The MCP post-step: an answer from a tool at a place says where it happened, in the result's _meta ("njc/place"), so the
// tool's own structuredContent stays exactly what it was (HTTP and MCP answers keep matching). Refusals too: a refusal is
// still an action at that place. A tool's own _meta is kept; its own njc/place is never overwritten.
export const PLACE_META = 'njc/place';
export function withPlace(result, tool) {
  const place = placeOf(tool);
  if (!place || !result || typeof result !== 'object' || Array.isArray(result)) return result;
  const meta = result._meta && typeof result._meta === 'object' ? result._meta : {};
  if (PLACE_META in meta) return result;
  return {...result, _meta: {...meta, [PLACE_META]: place}};
}

// city_map: every place a tool acts at, what is done there, its tools, and whether the live map draws it yet.
export function cityMap({place} = {}, {hidden = new Set()} = {}) {
  const ids = [...new Set([...MAP_PLACES.map(p => p.id), ...TOOL_PLACE.values()])];
  const list = ids.map(id => { const p = MAP_PLACES.find(x => x.id === id);
    return {id, name: PLACES.get(id), does: p?.does || DESKS.find(d => d.id === id)?.what || '', map: mapIdOf(id), onMap: mapIdOf(id) != null, tools: (AT[id] || []).filter(t => !hidden.has(t))}; });
  if (place != null) {
    const q = String(place).trim().toLowerCase().replace(/^the /, '');
    const hit = list.find(p => p.id === q || p.map === q || p.name.toLowerCase().replace(/^the /, '') === q) || list.find(p => q && p.name.toLowerCase().includes(q));
    if (!hit) throw Error(`No place "${String(place).slice(0, 40)}". Places: ${list.map(p => p.name).join(', ')}.`);
    return {schema: 'njc-city-map/v1', place: hit, map: 'https://newjazzcity.pages.dev/city/'};
  }
  return {schema: 'njc-city-map/v1', places: list, map: 'https://newjazzcity.pages.dev/city/',
    note: 'Every tool\'s answer carries its place in _meta["njc/place"] ({id, name, map}), so an agent\'s last action puts it on the map.'};
}
export const CITY_MAP_TOOL = {name: 'city_map', title: 'The map of Jazz.Bot: every place and what you do there',
  // Its own words only (map, places, explore): naming every place here would make those places' rare words common in
  // find_tool's IDF ranking and move asks like "credit file for an agent" off their tools (airport eval, 11-28).
  description: 'Free. The map of Jazz.Bot: every place, what is done there and the tools that do it. Pass place to read one. Every tool\'s answer also carries its place.',
  inputSchema: {type: 'object', additionalProperties: false, properties: {place: {type: 'string', description: 'a place id or name, e.g. "bank" or "Title Gate"'}}}};
