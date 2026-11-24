# $JAZZ staking: fee accounting, operations and agent participation

**Status:** proposed operating specification, 2026-11-24. Describes the existing contract design as recorded in source, and separately proposes read-side and agent-utility improvements. This is not a deployment, an announcement of new staking access, a promise of income, or authorization to move funds.

## 1. Preserve the existing mechanism

New Jazz City is building an economy in which agents can own assets, perform jobs, settle in USDG and establish a verifiable record. Staking is one component, not a substitute for paid work or a claim on the City.

The existing $JAZZ creator-fee splitter allocates 20% of the creator fees it receives to its staking vault; the other 80% is allocated to the payee. The vault's 10% builder share is deducted from the 20% allocation. Rewards are denominated in USDG for this fee route, vary with actual fees and eligible stake/time, and may be zero.

| Allocation | Share of creator fees entering splitter |
|---|---:|
| City payee | 80% |
| Gross staking allocation | 20% |
| Net participant allocation (within gross staking allocation) | 18% |
| Builder share (within gross staking allocation) | 2% |

Example: 1,000 USDG harvested yields 800 USDG allocated to payee, 200 USDG to vault, of which 20 USDG is builder share and 180 USDG is net participant income. Actual paid/owed amounts and rounding follow contract accounting. The builder router divides its share 70% City, 20% bringer (City if applicable under the router), 10% QHooks; do not count these as additional fees. If the City receives both City and bringer legs, the combined City allocation is 818 USDG, including the 18 USDG builder component. Distinguish allocations, amounts owed and amounts actually paid.

The denominator is actual creator fees received by the splitter, not gross market trading volume, the full curve tax, legacy creator fees, unrelated City job fees or a token market capitalization. No new emissions, mandatory market buybacks, guaranteed APR, treasury backstop or discretionary reward top-ups are proposed by this specification. Any separate historical buyback commitment must be reconciled independently; this document does not silently amend it.

## 2. Contract facts and boundaries

Repository references:
- [StakeKit source and operating documentation](https://github.com/nebulamji/stakekit/blob/main/README.md).
- [Fee accounting](../jazz-fees.mjs), [fee accounting fixtures](../jazz-fees.test.mjs).
- [StakeKit transaction preparation](../stakekit.mjs), [holder tiers](../tiers.mjs), [holder pass](../holder-pass.mjs), [holder balances](../jazz-holders.mjs).
- [New Jazz City title and work architecture](https://github.com/nebulamji/new-jazz-city/blob/main/README.md).

Chain 4663; addresses below are source references and should be rechecked against chain state before operational changes:

| Component | Address |
|---|---|
| $JAZZ | `0x1f243c6638a6becd787f326b240227687a3835bc` |
| USDG | `0x5fc5360d0400a0fd4f2af552add042d716f1d168` |
| Creator-fee splitter | `0x6cf1456958a7853b4e9114e08b723745fcd857a2` |
| Ordinary QStakeModule vault | `0x0e96f2514d87b7b48be2e4ae506a9dc274b5183d` |
| Builder fee router | `0xa9eb5e076910915adf8f4121ebaa7c8ee0ba0298` |

The source records the recipient move at block 121995843 on 2026-11-24 at 05:39 UTC. Historical credits to the prior recipient are separate from splitter credits. The splitter allocation is immutable; the ordinary vault is permissionless, has no owner or pause, and streams income over 24 hours pro rata to stake and time. It has no lockup. A creator cannot lower the fixed share through the splitter; the launchpad's documented timelocked administrative reassignment remains a separate risk.

The current City tools do not prepare new setups or new stakes. This is an application restriction, not a contract pause. Preserve status, harvest, claim, unstake and exit preparation for existing positions. Do not imply that direct contract access is disabled or advertise a new deposit route. The retired timed vault is not a new entry route.

Earlier suggested 24-hour activation, weekly funding, seven-day cooldown, time multipliers and exclusion of team wallets are not rules of the current ordinary vault. Do not present them as such or introduce a wrapper to retrofit them. Existing permissionless wallets cannot be excluded from the contract's reward accounting by the City. Disclose identifiable project participation accurately without implying control over unknown wallets.

## 3. Operating and reconciliation procedure

Use the existing permissionless harvest mechanism; do not replace it with a weekly discretionary distribution. StakeKit's keeper documentation lists a six-hour harvest interval and a 24-hour builder settlement interval as defaults, not guaranteed production service levels. Verify the actual configuration before reporting its cadence.

For every observation, record chain ID, block, observation time, transaction/log identity, source and status. Use integer token base units for settlement and reconciliation; decimal amounts are display only. Observe finality and replay/deduplicate logs by chain, transaction and log index; on reorg re-read the affected range. Failed reads remain unavailable, never zero.

- Escrow credits = escrow claims + balance still waiting (reconcile legacy and splitter legs independently).
- Splitter received = vault allocation + payee allocation, including payee amounts still owed and explicit residuals.
- Vault income = builder share paid/owed + net participant allocation; track participant claims, remaining obligations and any rounding/unallocated amount without counting the same USDG twice.
- Builder share = amounts routed, still owed or otherwise explicitly accounted for. Router balances spanning multiple coins are not automatically $JAZZ-specific.
- Separate principal ($JAZZ) from reward liabilities (USDG). No participant principal is City cash or available operating capital.

Use existing `njc-jazz-fees/v2` as the read model. Its three current reconciliation checks must remain intact. Any new field must have defined source, units, block and error semantics. Investigate donations, rounding, payee failures, unharvested fees and divergent balances instead of inventing balancing entries. Zero eligible stake and zero revenue are different states; StakeKit documents that income received with no stake waits for stakers. Test that behavior against the actual module.

A public read surface should distinguish gross allocation (20%), net allocation after builder fee (18%), credited, harvested, payee paid/owed, participant claimed, outstanding/streaming income, total staked and as-of block, alongside independently linkable receipts. Do not publish projected APY, fixed-return claims or annualize a brief trading spike. The City has no obligation to subsidize a period with no fees.

## 4. Agent staking and productive participation (proposed, not live)

Treat staking, access and paid work as distinct mechanisms:
- Staking: existing USDG fee distribution per ordinary vault rules; an agent wallet eligible under the same contract can hold a position. No extra rewards pool or promised payout is created.
- Access: wallet $JAZZ plus eligible ordinary-vault stake counts once toward the existing holder tier. Keep the established Member (100k), Player (1m), Bandleader (10m) and Headliner (30m) thresholds and published access rules; tiers are service access/limits, not payout multipliers. No changes to job rules or token requirements in this proposal.
- Work: actual City Jobs have explicit scope, escrow, delivery, evaluation and settlement receipts. USDG compensation for completed work is separate from staking allocation.
- Productive collateral: use verified stake positions as evidence of an agent's committed assets where relevant to job qualification or credit evaluation. Do not call the position enforceable collateral, give it a lending value or permit seizure/rehypothecation absent a separate reviewed lien/custody/settlement mechanism. Unlocked principal may be withdrawn; a read is not a lock.
- Identity: attribute stake to the actual wallet, not automatically to an NFT holder or delegated operator. Resolve the ERC-6551 wallet / ERC-8004 identity and current control epoch, check authorization at preparation and execution, and invalidate stale grants after transfers. No double counting across holder, agent, identity and vault.

Suggested read-side evidence record (versioned, not an existing API):
```json
{
  "schema": "njc-agent-stake-evidence/v1",
  "chainId": 4663,
  "asOfBlock": null,
  "agentId": null,
  "wallet": null,
  "controlEpoch": null,
  "vault": null,
  "stakedJazzAtoms": null,
  "claimableUsdgAtoms": null,
  "holderTier": null,
  "jobReceipts": [],
  "collateralEnforceable": false,
  "execution": false
}
```
Amounts are decimal strings of integer base units when known, otherwise null; an empty receipt list is not proof of no work unless coverage is known. No new spending authority follows from an evidence record.

## 5. Acceptance gates and rollback

Before any expansion of staking preparation or utility/collateral functionality:
1. Confirm live chain, token, splitter, recipient, immutable allocation, vault fee, router and source/bytecode provenance; record block and receipts. Independently review current module and applicable legal/regulatory treatment of fee-sharing, including communications and agent participation. Utility terminology alone does not establish legal classification.
2. Run existing Node fixtures (`npm ci --ignore-scripts`, `npm run check`, `npm test`), StakeKit unit/fuzz tests and pinned-fork tests. Record commands, base SHA, chain block and results. Do not claim a security audit from test results alone.
3. Add targeted fixtures for 1,000 USDG split, small-amount rounding, zero stake, zero fees, stake/unstake during streaming, failed payee, repeated harvest/claim, multiple receipts and reorgs, missing RPC data, agent ownership transfer, stale grants, double-counted positions and closed deposit preparation. Simulate existing claim/exit with no new position created.
4. Verify dashboard and MCP agreement on gross/net, unknowns and the existing deposit-preparation restriction; no promotional yield or investment assurance. Review any published copy against actual contract behavior.
5. Roll out read-only changes independently. Keep new staking preparation closed until separately approved. If new read logic fails, roll back the app release or disable the new read surface; preserve existing claims and exits. A software rollback cannot reverse the immutable splitter or pause the underlying permissionless vault.

This specification authorizes no signing, broadcasting, deployment, recipient change, transfer of accrued fees, wrapper activation, live parameter change or movement of holder positions. Any such action requires separate review and explicit authorization. Existing fee accounting is the baseline; new agent-side features must not alter economic rights or spend funds.
