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
- **City round:** a job naming a held read isn't delivered; the job stays open. The site refuses new jobs that name one (newjazzcity-site, same branch name).

Two requests pass a held route:
1. **A payment from before the hold.** A request whose x402 payment was already claimed and queued before the hold collects that answer, or is told it is still settling. Nothing new is verified or settled.
2. **A token transfer already sent.** A request with `X-PAYMENT-TX` (a $FLOW, $RCPT or any-coin transfer already sent) is redeemed as before, so money already moved can still buy its read.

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
