# fix227: products are confirmed by observed per-item rate; failed runs count; backchain weighs producers by that rate

## Evidence (live index.json + mindcraft.log*, 3 Dec)
- Old rule (fix74): item is an effect iff gained === runs, and effect evidence was recorded only on successful runs.
- collectLogs effectEvidence: oak_log 6/8 (NOT an effect), birch_log 3/8, birch_planks 1/1 (an effect). Backchain:
  `plan for "Collect 2 birch_planks": collectLogs(+birch_planks)`; 9 collectLogs replays for birch_planks goals failed
  (`replay collectLogs: failed (+0 birch_planks)`), and none of them counted against birch_planks.
- mineToSurface effectEvidence iron_pickaxe 1/1 vs craftItem 6/6. `iron_pickaxe x1: 2 producer(s) [mineToSurface V=0.56,
  craftItem V=0.55] -> Boltzmann picked mineToSurface` 8 of 11 times: producers were weighed by overall skill maturity, not by
  evidence for the item.
- Live library: 85 effects under the old rule, 137 items observed gained at least once.

## Fix
- consume_evidence.js: effects = items observed gained (gained >= 1). productRate(skill, item) = (gained+1)/(runs+2), the
  uniform-prior posterior mean already used by voyager._posteriorMean / goal backoff. No new constants.
- voyager._replay: a failed run that is counted against the skill (the same predicate as _recordRun: not unverified, library
  fault, unmet precondition or misroute) records effect evidence for its goal items, so it lowers the claimed product's rate.
- voyager._producers: each producer is weighed by productRate for the item (merged producers by the variant whose runs measured
  it; an NeedsProducesGraph-only producer has no per-item runs: posterior with no data). The Boltzmann pick (T unchanged) then
  favours the producer that actually makes the item, and a failing producer decays instead of being deleted.
- Boot re-derives effects from evidence so stored lists follow the rule.

## Not changed
- Practice failures do not yet record effect evidence (practice verdicts were just cleaned up in fix224; add once that is live).
