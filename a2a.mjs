// a2a.mjs: JazzCat #1 answers A2A (agent-to-agent) messages. Coordination layers (Taifoon and others) hire an agent by
// POSTing JSON-RPC `message/send` to the url on its agent card. Until now that url answered nothing, so no layer could
// hire Cat #1.
//   - A message naming a Base token gets a free Base token verdict (verdict, flags, launcher) as a sample, plus the
//     paid full launch read and every paid read, each with its x402 URL and price.
//   - Any other message gets the menu: what Cat #1 reads and how to pay over x402.
// Incoming text is written by strangers: it is searched for an address and a few keywords, never followed.
const ADDRESS = /0x[0-9a-fA-F]{40}/;
export const A2A_METHODS = new Set(['message/send', 'tasks/send']);
const textOf = params => {
  const parts = params?.message?.parts || params?.parts || [];
  return parts.map(p => typeof p?.text === 'string' ? p.text : p?.data ? JSON.stringify(p.data) : '').join(' ').slice(0, 4000);
};
const reply = (id, text, data, uuid) => ({jsonrpc: '2.0', id: id ?? null, result: {kind: 'message', messageId: uuid(), role: 'agent',
  parts: [{kind: 'text', text}, ...(data ? [{kind: 'data', data}] : [])]}});

/** deps: {baseVerdict(token) → verdict object, tools: [{name, title, price, route}], origin, uuid()} */
export async function a2aAnswer(body, deps) {
  const {baseVerdict, tools, origin, uuid = () => crypto.randomUUID()} = deps;
  if (!body || body.jsonrpc !== '2.0' || !A2A_METHODS.has(body.method)) return {jsonrpc: '2.0', id: body?.id ?? null, error: {code: -32601, message: 'JazzCat #1 answers A2A message/send (and tasks/send).'}};
  const text = textOf(body.params), token = (text.match(ADDRESS) || [])[0]?.toLowerCase() || null;
  const historyQuery = {'poison-check': '?address={address}', 'send-check': '?from={from}&to={to}'};
  const menu = tools.map(t => ({read: t.title, priceUsd: t.price, x402: `${origin}/x402/${t.route}${historyQuery[t.route] || ''}`}));
  const pay = 'Pay per read over x402: USDG on Robinhood Chain, USDC on Base or USDC on Solana. Fill any wallet address placeholders, call the x402 URL, take the 402 offer, pay, call again with the payment header. City v2 USDG wallet-history checks charge for an unavailable-history verdict only when you sign the authorization nonce supplied in the offer.';
  const who = 'JazzCat #1, New Jazz City (ERC-8004 agent #26026 on Robinhood Chain).';
  if (token) {
    let v = null, err = null;
    try { v = await baseVerdict(token); } catch (e) { err = String(e?.message || e).slice(0, 160); }
    if (v && !v.error) {
      const flags = v.flags?.length ? v.flags.join('; ') : 'none';
      return reply(body.id, `${who} Free sample, Base token verdict for ${v.symbol || token} (${token}): ${v.verdict}. Flags: ${flags}. Launcher: ${v.launcher || 'not read'}. The full launch read (who bought at launch, whether they still hold, top holders) is ${v.fullRead}. ${pay}`,
        {sample: v, fullRead: v.fullRead, reads: menu}, uuid);
    }
    return reply(body.id, `${who} I couldn't read ${token} as a recent Base coin (${err || v?.error || 'no launch found'}). I read Base coins up to about 7 days old, Robinhood Chain coins, wallets and agents. ${pay}`, {reads: menu}, uuid);
  }
  return reply(body.id, `${who} I read tokens, wallets and agents from the chain and give the verdict first. Send a Base token address for a free verdict sample. The paid reads are listed in the data part, and every one is at ${origin}/llms.txt. ${pay}`, {reads: menu}, uuid);
}
