# fix246 — typed "explore <biome>" goal + one goal grammar for every prompt (completes fix241)

## Why
fix241 makes model proposals enter the queue only as typed goals. Location breakdowns had no typed form for a
biome target: "approach cod" decomposed to "Travel to the nearest ocean biome" (fix187 test), which fix241
rejected, leaving 0 subgoals. Also the curriculum prompt still invited "a short free-text task" and the decompose
prompt named no grammar at all, so the model kept writing text that intake then rejected.

## Change (fixed, parameterised primitives: craft/mine/smelt items, reach block, approach mob, explore biome, ensure, toss)
- `exploreGoal`: `explore <biome>`, biome validated against game data (`biomesByName`). Kind `explore`.
- Verified by observation: `_exploreHolds` = `state.biome === biome` (replay verdict, code-gen verdict, already-satisfied).
- Goal key `explore X`; no game-data needs (nothing says where a biome is); keyed on the chain.
- Seeded primitive `exploreBiome(bot, biome)`: same expanding-square search as findBlock, one loaded radius per leg,
  returns true when standing in the biome, false if travel fails. `_structuredReplay` routes explore goals to it.
- `GOAL_GRAMMAR` (exported): one string used by proposeTask, decompose prompt, `_typedProposal` rejection and
  `_resolveGoal` invalid message.

## Failing tests after fix241 — review
| test | verdict |
|---|---|
| fix187 approach-not-item-plan | stub LLM returned free text; now returns typed `explore ocean`, `reach sand` (old acceptance was the bug) |
| fix56 open-goal-verify | open goals no longer come from the curriculum; the open goal now comes from a queued pre-fix241 entry (still routed by embedding, never lexical) |
| fix78 trial-journal-closure | rig forces the codegen path with `_resolveGoal`→open; proposal intake is not under test (stubbed like `_rejectTask`) |
| fix80 urgent-need | same: codegen path under need:hunger is under test, intake stubbed |
| fix90 kind-need | second proposal was the untyped scan "Look around the hut" (the bug); now `Collect 1 oak_log`; test loads mcdata version |
| fix91 subgoal-dequeue | same: `Collect 1 dirt` |
No code change was needed for those: each failure was the test relying on free-text acceptance.
