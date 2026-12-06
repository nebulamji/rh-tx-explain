// cat_market (tg/briefs/monday-router.md step 4): one MCP tool for the Cat markets. quote, buy, set_fee and list, over the
// same functions as the HTTP routes (cat-market.mjs, market-listings.mjs). The MCP can't carry an x402 payment, so "buy"
// returns the exact HTTP request for a Cat's x402 orders; a named market's order (paid by transfers) completes here.
import {catQuote, mediaQuote, feeText, setFee, mediaStatus} from './cat-market.mjs';
import {listQuote, listMarket, listMessage, nameHolder, namedQuote, namedOrder, namedStatus, NOT_OPEN} from './market-listings.mjs';

export const CAT_MARKET_TOOL = {name: 'cat_market', title: 'Buy from a JazzCat\'s AI and compute market, or run your own',
  description: 'Every JazzCat can be its own market for AI and compute. Anyone buys from it: images, video clips and voice at the maker\'s live price, and GPU hours through a Cat seated on the Compute Desk. ' +
    'The Cat adds its holder\'s fee; a JazzCat or $JAZZ from 100,000 up cuts that fee, never the cost. ' +
    'action "quote": the price for one order (cat or market, kind, model; payer = your wallet to price at your $JAZZ tier). Add prompt and payer to get the exact price and the one payment to sign. ' +
    'action "buy": how to pay and receive the result. ' +
    'action "set_fee": a holder opens or changes their Cat\'s market (fee in percent), or closes it; without a signature it returns the text to sign. ' +
    'action "list": the live markets.',
  inputSchema: {type: 'object', additionalProperties: false, required: ['action'], properties: {
    action: {type: 'string', enum: ['quote', 'buy', 'set_fee', 'list']},
    cat: {type: 'integer', minimum: 1, maximum: 5678, description: 'the JazzCat whose market (quote, buy, set_fee), or the Cat a holder lists with for free (list)'},
    market: {type: 'string', description: 'a named market (from list) instead of a Cat'},
    kind: {type: 'string', enum: ['image', 'video', 'voice', 'gpu']},
    model: {type: 'string'}, prompt: {type: 'string', description: 'what to make (voice: the words)'},
    payer: {type: 'string', description: 'the 0x wallet that will pay'},
    order: {type: 'string', description: 'buy: the order id a media quote returned (mo_…)'},
    signature: {type: 'string'}, feeTxs: {type: 'array', items: {type: 'string'}, maxItems: 2},
    fee: {type: 'number', description: 'set_fee / list: the fee in percent over the live cost, 1 to 100'},
    close: {type: 'boolean'}, at: {type: 'integer'},
    name: {type: 'string', description: 'list: the market name, 3 to 32 of a-z, 0-9 and dashes'}, lister: {type: 'string'}, burnTx: {type: 'string'}}}};

const ORIGIN = 'https://njc-tx-explain.departmentofjazz.workers.dev';
export async function catMarket(a = {}, deps, {origin = ORIGIN, board} = {}) {
  const fail = m => Object.assign(Error(m), {status: 400});
  if (a.action === 'quote') {
    if (a.market) return namedQuote(a.market, a, deps);
    if (a.cat == null) throw fail('quote needs cat (or market).');
    if (['image', 'video', 'voice'].includes(a.kind) && a.prompt && a.payer) return mediaQuote(a.cat, a, deps);
    return catQuote(a.cat, a, deps);
  }
  if (a.action === 'buy') {
    if (a.market && a.order) return a.signature ? (await namedOrder(a.market, a.order, a, deps)).body : namedStatus(a.market, a.order, deps);
    if (a.cat == null) throw fail('buy needs cat (or market).');
    if (a.order && !a.signature) return mediaStatus(a.cat, a.order, deps);
    if (a.order) {
      // Built from the order's own fee (Codex c9a9b50): with no fee, the first POST is the purchase itself, not a price check.
      const st = await mediaStatus(a.cat, a.order, deps);
      const free = st.fee === '0.000000';
      return {schema: 'njc-cat-market/v1', cat: a.cat, order: a.order, fee: st.fee,
        pay: free ? 'This order has no fee at your tier. The POST below is the purchase: it sends your signed payment to the maker at once, and the answer carries the output.'
          : 'x402 (USDG on Robinhood Chain) on this request: the first POST answers 402 with the exact fee and the Cat\'s payee; pay it and POST again. Your signed payment to the maker is sent only with the paid POST.',
        request: {method: 'POST', url: `${origin}/cat/${a.cat}/v1/media/${a.order}`, body: {signature: a.signature}}};
    }
    const kind = a.kind || 'image';
    if (kind === 'gpu') return catQuote(a.cat, {kind: 'gpu'}, deps);
    if (kind === 'chat') throw Object.assign(Error('No live source sells model text through New Jazz City yet.'), {status: 503});
    return {schema: 'njc-cat-market/v1', cat: a.cat, kind, steps: ['quote with prompt and payer (action "quote") for the exact price and the payment to sign', 'sign it, then buy with order and signature'],
      request: {method: 'POST', url: `${origin}/cat/${a.cat}/v1/media`, body: {kind, model: a.model, prompt: a.prompt || '…', payer: a.payer || '0x… (your wallet)'}}};
  }
  if (a.action === 'set_fee') {
    if (a.market) {
      if (!deps.namedOn) throw NOT_OPEN();
      if (!a.signature) return {sign: listMessage({name: String(a.market).toLowerCase(), lister: String(a.lister || ''), feeBps: Math.round(Number(a.fee) * 100), at: a.at || Math.floor(deps.clock() / 1000)}),
        post: 'set_fee again with market, lister, fee, at and signature'};
      return listMarket({name: a.market, lister: a.lister, fee: a.fee, at: a.at, signature: a.signature}, deps);
    }
    if (a.cat == null) throw fail('set_fee needs cat (or market).');
    return a.signature ? setFee(a.cat, a, deps) : feeText(a.cat, {fee: a.fee, close: a.close}, deps);
  }
  if (a.action === 'list') {
    // No name: the board and the listing price (no wallet-specific transaction on a read; Codex a89e838).
    if (!a.name) return {...(board ? await board() : {}), ...(deps.namedOn ? {list: await listQuote(deps)} : {})};
    if (!deps.namedOn) throw NOT_OPEN();
    if (!a.signature) {
      const at = Math.floor(deps.clock() / 1000), feeBps = Math.round(Number(a.fee) * 100), name = String(a.name).toLowerCase();
      if (!/^[a-z0-9][a-z0-9-]{2,31}$/.test(name)) throw fail('name is 3 to 32 characters: a-z, 0-9 and dashes.');
      if (!(feeBps >= 100 && feeBps <= 10_000)) throw fail('fee is a percent over the live cost, 1 to 100.');
      if (!/^0x[0-9a-fA-F]{40}$/.test(String(a.lister || ''))) throw fail('lister is the 0x wallet that lists.');
      const lister = String(a.lister).toLowerCase();
      // Before a burn is suggested, the name must be free or the lister's own (Codex a89e838): a name held by another
      // wallet is refused, and a failed read refuses too, since a burn can't be undone.
      let held; try { held = await nameHolder(name, deps); } catch { throw Object.assign(Error('The market name could not be checked just now; try again before burning anything.'), {status: 503}); }
      if (held && held !== lister) throw Object.assign(Error(`The market name ${name} is listed by another wallet. Pick another name; nothing was prepared.`), {status: 409});
      // A new non-holder listing burns first: the text to sign names the burn, so it comes once burnTx is known (Codex b7479b4).
      if (a.cat == null && !a.burnTx && !held)
        return {burn: await listQuote(deps, {lister}), next: 'Send the burn from the lister wallet, then call list again with name, lister, fee and burnTx to get the text to sign.'};
      return {sign: listMessage({name, lister: a.lister, feeBps, burnTx: a.cat == null ? a.burnTx : null, cat: a.cat ?? null, at}), at, signWith: String(a.lister).toLowerCase(),
        next: 'list again with the same fields plus at and signature'};
    }
    return listMarket(a, deps);
  }
  throw fail('action is quote, buy, set_fee or list.');
}
