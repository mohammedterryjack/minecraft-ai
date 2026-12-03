# fix225: the get/obtain verb route to obtainItem needs learned evidence (audit item #5, part 1)

## Verified (live index.json + logs, 3 Dec)
- obtainItem: 0 success / 115 fail, streakFail 115, effects [] (primitive: exempt from DEMOTE, voyager.js _recordRun).
- `_structuredReplay` routed every "Get/Obtain N <item>" to obtainItem via `_routeProducesFit`, which returns true when produces is
  empty (fix86: "empty produces is no evidence"). obtainItem has never produced anything, so produces is empty forever and the
  route never closes. Live: `REPLAY skill obtainItem for "Obtain 1 egg"` -> `[route] ... no learned evidence it produces [egg]`
  -> craftItem fallthrough -> `replay obtainItem: failed (+0 egg)`.
- The craft precheck (fix100) refuses the same reroute for the same lack of evidence (108x `obtainItem has no learned evidence`
  in the log window), so the two gates answered the same question oppositely.

## Fix
The verb route uses `_routeFit` (measured effects, candidate effects, NeedsProducesGraph confirmed produces), the fix100 rule.
Without evidence the goal continues to the learned/code-model path like any unrouted goal.

## Found, not changed here (needs a design decision): effect evidence is only updated on successful runs
`_replay` calls `_learnEffects` only when ok; `verifiedEffects` keeps an item iff gained === runs (consume_evidence.js).
A failed run whose goal item was a claimed effect never counts against it. Live: collectLogs effects = [birch_planks, cobblestone]
(birch_planks from ONE run, 1/1) while oak_log (6/8) is not an effect; the backchain picks collectLogs as a birch_planks producer
("plan for "Collect 2 birch_planks": collectLogs(+birch_planks)") — 9 of ~25 collectLogs replays in the window were such misroutes
and failed. Recording counted failures as effect evidence fixes the asymmetry, but under gained === runs one failure then removes
an effect permanently (also for real conditional effects such as craftItem -> furnace), so the verification rule needs choosing too.
