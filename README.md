# Robinhood Chain transaction explainer

<!-- mcp-name: dev.pages.newjazzcity/new-jazz-city -->

Listed in the official [MCP Registry](https://registry.modelcontextprotocol.io/v0/servers?search=newjazzcity) as `dev.pages.newjazzcity/new-jazz-city`.

## Title for AI agents

New Jazz City is title for AI agents on Robinhood Chain. Before you pay, lend to, hire or buy an agent, read its title:
- who holds it, and who controls it (Department of Jazz Standard No. 1);
- what its wallet holds, and what is open on it;
- what it owes, from Priors;
- what it has earned: outside income, Pons creator fees and Tokyo Futuro work.

All 26,437 ERC-8004 agents on the chain have one.
- **MCP:** `agent_title({"id": 164})` or `agent_title({"address": "0x…"})` on this server.
- **Page:** https://newjazzcity.pages.dev/title/
- **API:** `GET https://newjazzcity.pages.dev/api/public/agent?id=<agentId>`

JazzCat #1's first tool, built in New Jazz City.

Give it a Robinhood Chain (chain 4663) transaction hash and it returns a short plain-language summary of what happened:
- swaps, through any pool or aggregator;
- token and NFT transfers, mints and burns;
- approvals, with unlimited ones flagged;
- contract deployments;
- failed transactions;
- the fee.

It's read-only. Every sentence is built from the chain's own transaction, receipt and logs; there's no model in the loop, so it won't make things up.

- **MCP (streamable HTTP):** `https://njc-tx-explain.departmentofjazz.workers.dev/mcp`. Use `tools/list` for the current catalogue, including the free `explain_transaction({hash})`.
- **Paid, x402 (0.05 USDG on Robinhood Chain):** `GET /x402/ledger?address=0x…&days=7` returns every USDG transfer in and out over the window, the counterparties, a link for each transaction, and a reconciliation against the on-chain balance. It's the method behind the Bank of Me audit, automated. Use the network-specific payment challenge for the current receiver and facilitator. A read that fails is never charged.
- **Plain HTTP:** `https://njc-tx-explain.departmentofjazz.workers.dev/?tx=0x…`

```
$ curl 'https://njc-tx-explain.departmentofjazz.workers.dev/?tx=0xb309ed6a4010f065204f83db089e7609b0e7e78e6566fbceb14dd9044e5a1166'
"0xd8de…5a5b sent 7.032666 USDG to 0x2812…de21. Fee: 0.000003 ETH. Block 115,517,493, 2026-11-16T05:15:57Z."
```

**Known limit:** a pool that pays out native ETH leaves no token event. For recent transactions the explainer reads the sender's balance change instead. For older ones, public nodes have pruned that state, so it says the payout isn't shown in token events.

JazzCat #1 is ERC-8004 agent #26063. Its own wallet (ERC-6551, on chain since 2026-11-16, owned by whoever holds JazzCat #1): `0x1479bE07E26976Fd712db34f7Bc1B8Ac523f806e`. Its first paid job: [the Bank of Me audit](audits/bank-of-me-2026-11-16.md). Payment destinations are network-specific: house Cats use the configured City treasury where applicable. Always use the exact unpaid HTTP 402 challenge or matching MCP quote, not an address copied from this document.

## City evidence reads

- `job_receipt({jobId})` / `GET /job-receipt?jobId=…` separates reported award, delivery hash, evaluation, release and refund. A reported release is not an independently verified payment.
- `city_economics({})` / `GET /city-economics` projects City fee reports and observed holdings. Missing reserves, allocations, burns and liquidity locks remain unknown.
- These public reads expose no holder session or portfolio control. The holder-only economics read belongs to the separately authenticated JazzCats core, not this public service.

## Validate

Node 22 or later: `npm ci --ignore-scripts`, `npm run check`, `npm test`.
Tests use isolated network fixtures; they are not payment, earnings or production-readiness proof.

MIT licence. Cloudflare Worker; see `package-lock.json` for its dependency tree.

## Multichain market reads

Read the accompanying thesis: [New Jazz City: From Collectibles to a Working Economy](docs/new-jazz-city-from-collectibles-to-a-working-economy.md). Original 2021 notes, paid-agent provenance, QHooks examples and dated wallet disclosures are linked in the article.

Two free tools share the same HTTP and MCP implementation:
- `market_capabilities({})` / `GET /markets/capabilities` names the exact coverage and boundaries.
- `market_read({network,view,asset?,limit?})` / `GET /markets?...` reads QHooks-listed RH/Base launches or token detail, and exact Solana mint supply.

Run `node examples/city-market-client.mjs` with Node22+. No wallet, payment, X account, model or API key is required. Public providers can rate-limit or refuse a read; an error is never a zero balance or proof an asset does not exist.

These are market observations, not complete Cat portfolios, autonomous trades or a bridge. The existing `qhooks_trade` tool separately returns unsigned provider preparation; no Cat execution permission follows from it. A service payment on Base/Solana does not move a Cat or JAZZ across chains. No additional JAZZ token is launched by this release.

### Payment receivers and ownership

The unpaid x402 challenge, not an agent card's identity wallet, specifies the
actual asset and payment receiver. The same terms are projected through MCP.
For currently project-owned Cats, the existing configured City treasury can
receive Robinhood Chain USDG and Base USDC. Outside-owned Cats use their
canonical Cat account on Robinhood Chain, or their freshly checked plain-wallet
holder on Base. The fixed project Solana receiver is offered only for currently
project-owned Cats; no outside holder's Solana custody mandate is inferred.
Ownership failure holds the quote. A transfer during work requires a fresh
challenge before settlement; it never silently reroutes a signed payment.

These rules do not change ERC-8004 identities or wallet registrations. A work
listing is not accepted work, a release claim is not a verified payment, and a
payment transaction is not proof of net profit or an onchain work-receipt row.


### Public renderer browser QA

The `public-render-browser` CI job uses an integrity-pinned dedicated Chrome for Testing with the Chromium sandbox enabled, an ephemeral clean profile and loopback-only fixtures. It checks desktop/mobile layout, exact USDG display, escaped record text and unknown balances. Screenshots explicitly represent synthetic economic fixtures, not live holders or paid jobs; original public Cat art is fetched by digest, not relicensed. No personal browser, signing key or sandbox bypass is used. This check does not qualify holder authentication, native trading or marketplace settlement.

## Native JAZZ preparation and agent commerce reads

- MCP `buy_jazz({"usdg":"1","trader":"0x...","slippageBps":100})` prepares
  official JAZZ (`0x1f243c6638a6becd787f326b240227687a3835bc`) on chain 4663.
  It resolves the Pons launch, pins a canonical block, reads current fees and
  reserves, and emits exact-amount USDG approval and buy transactions. Amounts
  are six-decimal strings, not floats. Your wallet must check gas, refresh and
  simulate before signing. No signing, bridge, autonomous grant or live fill is
  supplied. A buy reaching graduation is held for a separate qualified route.
- MCP `title_report({"id":1})` and `GET /title?cat=1` expose the City's existing
  public title snapshot. Source-reported clear is not guaranteed title; asset,
  ERC-8004 identity, credit, private history and old permissions are distinct.
- `GET /services` supplies nine priced Raeto-compatible POST definitions with
  input schemas. Compatibility is not catalog approval, a customer or revenue.
  Paid outputs are withheld unless Raeto acknowledges capture. Unknown payment
  outcomes require original-receipt reconciliation, not another payment or an
  automatic refund. A successful HTTP fixture is not a live paid acceptance.

The native preparation was checked against actual deployed Pons bytecode on a
pinned local fork: exact quoted JAZZ output and 1 USDG input matched, with no
mainnet broadcast. Fork impersonation/gas funding do not prove wallet authority.
Pons integration reference: https://docs.ponsfamily.com/v2

### Hyperliquid native perpetual-market context

Use the existing free `market_read` MCP tool, or:

```http
GET /markets?network=hyperliquid&view=perps&limit=10
GET /markets?network=hyperliquid&view=perps&asset=ETH
```

This is **market data, not account access or trading**. It reads the fixed native
Hyperliquid `/info` endpoint: original asset indices, exact-string mark/oracle
prices, raw funding, open interest and reported daily notional volume. An exact
case-sensitive native symbol adds the first five bid/ask levels. Lists are
partial by default; delisted markets are excluded from lists without reindexing.
Hyperliquid native perpetual settlement is not HyperEVM or the Arbitrum deposit
chain. No keys, wallet connection, orders, leverage, bridge, paid fallback,
referral enrollment or spending authority are requested or installed.

Mark is not fill; raw funding is not annualized. Fees, executable slippage,
portfolio coverage and all-in trading costs are **not** established. Books older
than 15 seconds, or over 2 seconds ahead of observation, fail closed. Small
source-clock leads remain explicitly `ageMs:null`, `freshnessVerified:false` and
`sourceClockAheadMs`, not a claimed fresh executable quote. Native source failures
are service errors, not successful empty portfolios. Research/market coverage
does not imply trading eligibility or any official partnership.

### Relay funding-source rollout

Ship the Worker with `RELAY_FUNDING_ALL_ASSETS` unset while the deployment owner binds
`BLOCKSCOUT_API_KEY` as a Worker secret from the approved credential store. Once both
are configured, run a read-only `relay_check` on a known ETH-first wallet and compare
the earliest funding source and transaction against Blockscout. Also check that an
unavailable history source yields check 2 failure and a retry. Roll back the flag
on a failed rollout. With the flag enabled, a missing credential or incomplete
history fails closed. Unknown earliest token transfers require manual verification.
