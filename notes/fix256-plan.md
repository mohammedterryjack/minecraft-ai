# fix256 — cross-dimension dead chains (design, 12 Dec)

Rule (generic, no per-item table):
1. Evidence: a find/hunt/collect step whose target is NEVER in sight after a full-budget
   search (VERIFY FALSE TIMEOUT/NO_TARGET) marks that target "deadHere" for the CURRENT
   dimension (count++, latches at 2 — same threshold as the edge ban).
2. Planner: options (collect sources, kill/hunt entities) whose target is deadHere in
   state.dim are filtered out, like fix254's exhausted-walk abandon. All options dead =>
   plan fails with reason "dead here".
3. Goal policy: a goal with no live chain in this dim is DROPPED (droppedByDim, not
   parked 15 min — parking forever was the 12 h Nether loop: find mangrove/pale_oak/
   cherry_log -> TIMEOUT -> park -> re-park) and the ladder moves to the next goal.
4. Portal exit: if the next goal's chain is cross-dim (needs overworld-only sources) and a
   portal pair is known, offer travelSpecial back to the hub (go_overworld). In the
   Nether prefer real nether goals: blaze hunt/kill (habitat chain) stays legal —
   deadHere only latches on SEARCH-EMPTY evidence, and hunt blaze probes the fortress.
5. deadHere is dim-scoped and persists in memory.json (new version halves evidence via
   HARNESS_VERSION bump? NO — keep version, add data.deadHere map). Leaving the dim
   clears its entries (the chain may be perfectly fine in the overworld).

Test: sim run with dim=the_nether and an obsidian/log chain must stop re-offering the
same dead find after the 2nd FALSE and move on / offer portal exit.
