// Where in New Jazz City a Cat acts (plan 2026-11-27 "Cats enter the City", Explore: "every action carries place").
// One list for the record writer and the map: the plan's places plus the City's desks (desks.mjs), so there is a single
// vocabulary. P4-17 (places as verbs, the map reading real positions) extends this list; nothing else should define places.
import {DESKS} from './desks.mjs';

export const MAP_PLACES = [
  {id: 'bank-of-music', name: 'Bank of Music', what: 'wallet, legs, bind'},
  {id: 'title-gate', name: 'Title Gate', what: 'title, report'},
  {id: 'call-book', name: 'Call Book', what: 'calls'},
  {id: 'market-desk', name: 'Market Desk', what: 'trades'},
  {id: 'bull-square', name: 'Bull Square', what: 'deals and release'},
  {id: 'credit-bureau', name: 'Credit Bureau', what: 'certificate, line'},
  {id: 'holders-hall', name: 'Holders Hall', what: 'tiers, burns'},
  {id: 'launchpads', name: 'Launchpads', what: 'launches'},
  {id: 'airport', name: 'the Airport', what: 'other chains'},
  {id: 'portal', name: 'the Portal', what: 'San Verano and other worlds'},
];
export const PLACES = new Map([...MAP_PLACES.map(p => [p.id, p.name]), ...DESKS.map(d => [d.id, d.name])]);

// The place an action happened at when the caller doesn't name one: from what the receipt proves, never from the caller.
export function placeFor(facts = {}) {
  if (facts.trades?.length) return 'market-desk';
  if (facts.received?.some(r => /bull/i.test(r.fromIs || ''))) return 'bull-square';
  if (facts.received?.some(r => /qhooks/i.test(r.fromIs || ''))) return 'city-jobs';
  return 'bank-of-music'; // approvals and payments from the Cat's own wallet
}
export function checkPlace(place) {
  if (place == null || place === '') return null;
  const p = String(place).trim().toLowerCase();
  if (!PLACES.has(p)) throw Object.assign(new Error(`place is one of: ${[...PLACES.keys()].join(', ')}.`), {status: 400});
  return p;
}
