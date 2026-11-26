# Airport eval results

`evals/airport-eval.mjs` measures whether this open MCP gets an agent where it wants to go. It's read-only and runs against production. Anyone can reproduce it:

```
node evals/airport-eval.mjs                                   # production
node evals/serve-local.mjs & EVAL_BASE=http://127.0.0.1:8788 node evals/airport-eval.mjs   # a branch
```

| Layer | What it checks |
|---|---|
| routing | 20 plain-English asks → `find_tool` puts the tool that answers it first (hit@1) or in the top 3 (hit@3) |
| discovery | 12 tasks → `tao_subnets` returns a subnet a Bittensor user would expect, in the top 8 |
| held-out | 22 asks paraphrased from each subnet's own registry description, in different words; the ranker was not tuned on these |
| real work | for the 30 healthiest subnets, call the first no-key, live GET service the way an agent would |

Expectations only include subnets the Metagraphed registry lists as callable.

## 2026-11-26

| | before (rh-tx-explain #111) | after #112–#114 |
|---|---|---|
| routing hit@1 | 65% | 95% |
| routing hit@3 | 85% | 100% |
| discovery recall@8 | 67% | 83% |
| held-out recall@8 | 86% | 90% |
| no-key services answering a real call | 97% (28/29) | 97% (28/29) |

**Cold agents (same day).**
- **Setup:** four fresh Claude agents, each with only this MCP. No other tools, no memory, no prior context.
- **Tasks:**
  1. Find a no-key LLM inference subnet.
  2. List what a Solana agent can do here.
  3. Find a video subnet and say how to call SN117.
  4. Prepare an Elysium buy.
- **Result:** all four answered correctly, in 2 to 17 turns, for $0.04 to $0.20 each.
- **What they found:** two real gaps, both fixed in #113:
  - QHooks trades on Solana;
  - the Solana signature format for City Jobs.

**Misses we left as they are:**
- "website hosting", "coding agents", "dna analysis", "research report on a topic": the registry descriptions use other words.
- No hand-written synonyms were added to make these pass.

**What the evals showed about the market:** every Bittensor inference subnet in the registry needs its own account and key, and none answers x402. An agent can find TAO compute here but can't yet pay for it per call.
