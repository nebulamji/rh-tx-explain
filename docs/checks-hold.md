# Held paid checks: what the hold does and how a check comes back

P0 reliability, section 2 (laptop 12-27, `tg/drafts/build-tickets/P0-reliability.md`). The paid wallet-history checks fail cold since Alchemy's monthly cap on 12-19, so they are held. halt-check stays on sale.

## The switch (one per check, default held)

| Check | Route | MCP / Raeto tool | Variable |
|---|---|---|---|
| poison check | `/x402/poison-check` | `poison_check`, `/raeto/poison_check` | `HOLD_POISON_CHECK` |
| send check | `/x402/send-check` | `send_check` | `HOLD_SEND_CHECK` |
| full check | `/x402/full-check` | `full_check`, `/raeto/full_check` | `HOLD_FULL_CHECK` |

- A check is held unless its own variable reads exactly `off` (`check-hold.mjs`). Unset, empty, `OFF`, `false` or anything else: held.
- The switch lives in `wrangler.toml` `[vars]`, through a reviewed PR. Don't set it only in the dashboard: the next `wrangler deploy` drops it and the check goes back on hold (fail closed).
- Each check comes back alone: one variable, one PR.

## What a held check does

Every surface answers before any payment request or signature:
- **HTTP** `/x402/<check>`: `503`, `Retry-After: 3600`, `cache-control: no-store`, body `{check, held: true, error: "temporarily unavailable", reason, paid: false}`. There's no 402, no `PAYMENT-REQUIRED` header, no quote and no any-coin offer. No chain read, facilitator call, claim or settlement happens. The send check's 402 prewarm doesn't run.
- **MCP:** the tool stays listed by name, and its description starts `Temporarily unavailable:`. A call (direct or through `run_tool`) answers `isError` with the held body. It has no x402 structure and no `_meta["x402/payment-required"]`, and a payment in `_meta` is never verified or settled. The free `send_check` contract-evidence form (`chain` plus `swapToken`, no wallet history, never paid) still answers.
- **Raeto:** `/raeto/poison_check` and `/raeto/full_check` answer the same 503 with no Raeto price. `/services` lists them under `held` and not under `tools`.
- **Discovery and docs:** these leave the held checks out of what is for sale:
  - `/.well-known/x402`: they're under `held`, with no price or accepts.
  - `openapi.json`: no path, and they're listed in `info["x-held"]`.
  - The agent card: they're not in `skills`, and they're listed under `held`.
  - `/agents/cat1.json` and `/agents/njc.json`: no service, and no price in the description.
  - `/buy` and the A2A menu.
  - `llms.txt`: a "Temporarily unavailable" line instead of the paid link, and the Guard line.
  - The brief (MCP instructions, `/brief.md`, `njc_self`): says to verify the payee yourself.
  - `/`, `cat_self`'s guard, the `bull_deal` guard and `market_entry`.
- **City round:** a job naming a held read isn't taken or delivered; the job stays open. The site refuses new jobs that name one (newjazzcity-site, same branch name).

Only one request gets past a held route: one whose x402 payment was already claimed and queued, with its prepared answer, before the hold. It collects that answer, or is told it is still settling. A new request has no queued row, so it gets the held answer and nothing is written.

Everything else gets the held answer, including any `X-PAYMENT-TX` (a token transfer) and any `X-PAY-TOKEN` (an any-coin quote). Nothing is redeemed, claimed or queued.

## Refunds for token transfers sent just before the hold

A token transfer sent against a quote issued before the hold can't be redeemed once the hold is live (a quote lasts 30 minutes, a transfer redeems for 60). Right after the release that turns the hold on, list them:

`node scripts/held-token-transfers.mjs --live <ISO time the release went live>`

- It reads every ERC-20 Transfer into the City wallet and Cat #1's wallet on Robinhood Chain in the 3600 s before go-live, plus the time since. It's read-only, paced, and uses the official RPC.
- It marks each row x402 (an EIP-3009 authorization, settled by us) or direct (a plain transfer, so possibly a token payment), and names the known house payers.
- The laptop hands each direct row from an outside payer to KB as a possible refund: payer, token, amount, tx, time ET.
- Base ($RCPT) isn't scanned by this script; check the City wallet on Base for the same window.

## The store switch (`CHECKS_STORE`, `checks-store.mjs`)

The fix for step 1 below. With `CHECKS_STORE = "on"` in `[vars]`, the three checks read a wallet's transfers from the box's transfer store (`njc_transfers` on the relay entry of `RPC_KEYED`). From the chain they read only the tail: from 64 blocks below the store's tip to the head, in 100-block searches, at most 3 calls a request, through the relay alone, waiting out its 429s. drpc's free plan, the relay's fallback when the official node is throttled, takes exactly that size. Unset (the default) they read the chain as before.

- **Windows the store must cover** (below the tail; a store more than 2,000 blocks behind refuses):
  - poison check and send check: the 14-day payee window (about 9.6M blocks at 8 blocks/s);
  - full check: the 30-day income window, a fixed 24.6M blocks (about 36 days at 8 blocks/s).
- **Holes, dirty topics, malformed transfers, legacy blocks** (store 8e3867f):
  - Holes come only from unfinished reads. Up to `CHECKS_STORE_HOLE_MAX` (default 3, at most 20) hole blocks per check are read on chain for the wallet, each block once, then merged in. Past the cap the read refuses unpaid, and so does the unpaid offer.
  - Every chain read of a store-mode check shares one budget. It is derived from the paid deadline: the read cut-off (`CHECK_DEADLINE_MS` − `CHECK_RECHECK_RESERVE_MS`, 6.5 s) less 500 ms, so 6 s today.
  - So the store path refuses unpaid on its own, before the paid path's timeout. `CHECKS_STORE_READ_MS` can only lower it, to 2 s at least.
  - Live on the relay, about 2–3 single-block reads fit a paid deadline.
  - A Transfer with a dirty address topic comes back with its raw topic (`from_topic` / `to_topic`). It is decoded exactly as the chain path decodes it.
  - A dirty side without that topic refuses.
  - A malformed Transfer (odd data length or topic count) comes back as `amount: null` with its raw `data`. It is rebuilt as the chain's own log and treated exactly as the chain path treats it; its amount is never computed.
  - If its data was cut (`data_len` over 1 KB) and it has 3 topics (so the chain path reads its data), its block is read on chain like a hole and counts toward the cap. A cut 2-topic one is never read.
  - Any `legacy_ranges` in the window (blocks from store releases before 890b695) refuses the read and the unpaid offer, and is logged.
- **Refusals.** Any other unread block, a store that is down, busy (a 429 after one retry), unreachable or odd, or a store more than the tail behind:
  - the read fails before any verdict, so a signed call answers 503 and settles nothing;
  - the unpaid 402 and the MCP challenge are not offered: a 503 "temporarily unavailable" with `why`.
- **Still on chain:**
  - poison and send: the head, the payee window's block times, token symbols and transaction senders, through the relay in batches of 3 or fewer;
  - with the flag on, the send check starts no 402 prewarm and no MCP background read; Raeto's poison and full checks take the same coverage probe before any Raeto payment call;
  - full: the USDG balance, the income senders (batches of 40), the Morpho loan logs (9M-block windows: bulk at the relay) and a token's money trail (its whole history).
- The switch never releases a hold: a held check answers held, flag on or off.
- **Known limit (fails safe; re-review 8dd0cfb, not built).**
  - The unpaid coverage probe can't see cut malformed rows: they are per wallet, and the probe reads coverage only.
  - So 4 or more cut 3-topic malformed logs naming one wallet, in 4 or more blocks, still make that wallet's signed checks refuse after the 402 was offered. That's past `CHECKS_STORE_HOLE_MAX`, default 3.
  - The refusal is a 503 with nothing charged: the read fails before any verdict, and the payment is never settled.

## Re-enable checklist (per check)

The ticket's rule: a held check comes back only after **20 of 20 cold signed runs in each of 3 separate clock hours**.

1. **Fix first.** The check must read through a rail that admits a whole history read. Today none does: see `tg/drafts/build-tickets/P0-paid-checks-measurement-20261228.md`, and section 1 of the ticket (the transfer store).
2. **Lab only.** Deploy the candidate to the lab Worker `njc-tx-explain-lab.departmentofjazz.workers.dev`:
   - It needs its own empty D1, no crons, `LAB_PAID=on`, and the paid-lab facility (`paid-lab.mjs`, branch `fix/paid-checks-finish`).
   - Set `HOLD_<CHECK>="off"` in the lab's own vars only.
   - Never production.
3. **Run the bar.** In each of 3 separate clock hours, run:
   `node scripts/check-release-runs.mjs run --check <check> --args <k=0x…[,k=0x…]> --runs 20 --log <file>`
   - Every run is cold (`x-lab-cold: 1`) and signed by a fresh throwaway key with no USDG.
   - Settlement is the lab stub.
   - The harness refuses any host but the lab, and stops before it signs if an answer lacks `x-lab-trace`.
   - Use the wallets from the measurement: MiraiFi's pair for send-check, Octio's wallet for poison and full, plus the three heavier wallets for send-check.
   - Space the hours apart. The lab shares the production relay's budget, so don't run it in a quiet window.
4. **Judge it.** Run `node scripts/check-release-runs.mjs verdict --log <file> --check <check>`.
   - It must say `release: true`: 3 passing hours, each with at least 20 runs and every run whole.
   - A failed run fails its hour; it is never averaged away.
5. **Review.** Open a PR that adds `HOLD_<CHECK> = "off"` to `wrangler.toml` `[vars]`. It carries the verdict JSON and the log, and gets an independent review.
6. **Release.** Release through the release train, from a fresh clone with `HEAD == main`.
7. **Read back live.** Check all three:
   - The route's unpaid call answers 402 again.
   - `/.well-known/x402` lists it, with `held` no longer naming it.
   - The MCP description is back.
   - Then one outside-paid run, logged with its tx.
8. **Restore the site copy.** On newjazzcity-site, take the check out of `HELD_READS` (`functions/_lib/city-db.js`) and restore its lines in `public/docs/`, `public/llms.txt`, `public/learn/reviewed-reads/` and `public/integrations/nomad.md`.
