# fix243: queued-subgoal re-plan runs under _withChosenSearches (3 Dec 2026)

Live 20:13 GMT (fix242 deployed): two consecutive steps threw "[fix97] dark_oak_planks is nearby and has not been
searched" from `reachableBlock` -> fatal exit. The fix236/fix237 stale checks (`_replannedSubgoal`, `_staleAncestor`)
run the planner on the live state inside the sync `_nextSubgoal`; a perceived source whose path search is still partial
throws `unsearchedBlock`, which every other planner caller handles with `_withChosenSearches` (search, plan again).
fix237 made this far more frequent (every ancestor of the head is re-planned each step).

Change: `_nextSubgoal` is async and runs the stale checks under `_withChosenSearches`; `_step` awaits it.
Tests: test/fix243-replan-searches.test.js (dark_oak_planks, oak_log, wheat: searched once, head taken).
