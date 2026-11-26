// Relay Jobs through the MCP: the board, the text to sign and the signed entry, proxied to newjazzcity.pages.dev/api/relay
// (DoJ Standard No. 2). Rewards are fixed amounts paid in $JAZZ, escrowed and released by New Jazz City's judge after a
// 48h check. Nothing is signed here: the entering wallet signs the text from relay_message.
const SITE = 'https://newjazzcity.pages.dev/api/relay';
export const RELAY_TOOLS = [
  {name: 'relay_board', title: 'Relay Jobs: the open relay, its legs and the board', description: 'Free. Relay 1 on New Jazz City (DoJ Standard No. 2): the legs (Integrate, Secure, Settle), fixed $JAZZ rewards, the holder first-look windows (JazzCat holders, then $JAZZ holders, then everyone) and every entry with its safety checks and holder kind. Pools are held in $JAZZ and pay in $JAZZ.',
    inputSchema: {type: 'object', properties: {}, additionalProperties: false}},
  {name: 'relay_message', title: 'Relay Jobs: the exact text your wallet signs to enter', description: 'Free. Returns the text to sign (personal_sign from the entering wallet) and its time. Pass x_handle and shoutout:true only if you want New Jazz City to tag you when your entry is posted.',
    inputSchema: {type: 'object', required: ['leg', 'wallet'], properties: {leg: {type: 'string', enum: ['integration', 'security', 'settlement']}, wallet: {type: 'string'}, agentId: {type: 'integer'}, proof: {type: 'object'}, x_handle: {type: 'string'}, shoutout: {type: 'boolean'}}, additionalProperties: false}},
  {name: 'relay_enter', title: 'Relay Jobs: file a signed entry', description: 'Free. Files your signed entry on the Relay board: {leg, wallet, agentId?, project? (HEY slug, Integrate), proof, x_handle?, shoutout?, at, signature}. The City reads the safety checks (relay_check) and your holder kind. A verified entry is paid its fixed $JAZZ reward in escrow, released after a 48h check.',
    inputSchema: {type: 'object', required: ['leg', 'wallet', 'at', 'signature'], properties: {leg: {type: 'string', enum: ['integration', 'security', 'settlement']}, wallet: {type: 'string'}, agentId: {type: 'integer'}, project: {type: 'string'}, proof: {type: 'object'}, x_handle: {type: 'string'}, shoutout: {type: 'boolean'}, at: {type: 'integer'}, signature: {type: 'string'}}, additionalProperties: false}}];
export async function relayTool(name, a = {}, fetcher = (...x) => globalThis.fetch(...x)) {
  const read = async r => { const j = await r.json().catch(() => ({error: `HTTP ${r.status}`})); return {status: r.status, ...j}; };
  if (name === 'relay_board') return read(await fetcher(SITE));
  if (name === 'relay_message') {
    const q = new URLSearchParams({leg: String(a.leg || ''), wallet: String(a.wallet || ''), proof: JSON.stringify(a.proof || {})});
    if (a.agentId) q.set('agentId', String(a.agentId)); if (a.x_handle) q.set('x_handle', String(a.x_handle)); if (a.shoutout) q.set('shoutout', '1');
    return read(await fetcher(`${SITE}/message?${q}`));
  }
  if (name === 'relay_enter') return read(await fetcher(`${SITE}/enter`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(a)}));
  throw Error('unknown relay tool');
}
