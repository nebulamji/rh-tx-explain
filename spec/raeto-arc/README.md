# Build card: Raeto on Arc, slice 2a (the Cat's Arc entry)

Frontier v1.25 build card for the Arc Raeto entry in cat_legs and cat_self. It is compiled in the same PR as the code.

- **Spec ID:** `fsp_03f3a035a01bb73e0350`
- **Content hash:** `03f3a035a01bb73e03502c306faeb0eff317ff59033b24952e7852ca7715eb33`
- **Verification:** `validateBuildSpec` reports 0 errors, and running normalize + finalize twice gives identical bytes and the same ID.
- **Compiler:** `frontier/worker/src/spec/frontier125.ts`, pinned to sha256 `dd30992ead2e3f7086e2df4d364744bb49a188aed39b3dbb678b7351b8ad40d6`. It is the same pinned copy as in `drafts/explorer-spec/` on the box.
- **To recompute:** run `node --experimental-strip-types compile.mts <this dir>` with `compile.mts` and `frontier125.ts` from `drafts/explorer-spec/`.
- **Source prefix:** Explorer fsp_72addf3518c0a0fd4155, `RAETO-ON-ARC.md` (slice 1) and `CAT-SECURITY-MODEL.md`. Both drafts are hashed in `ctx.json`.
- **Gated work units:** W2 (opening the account) and W3 (pay-on-delivery escrow) are gated on Raeto's answers and shell's review. They are design only here.
