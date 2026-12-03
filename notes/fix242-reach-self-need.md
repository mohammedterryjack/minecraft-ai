# fix242: a reach goal does not chain its own reach need (3 Dec 2026)

Live 19:58 GMT: hunger -> "Craft 1 bread" -> "Collect 3 wheat" -> (fix239) "reach wheat" -> findBlock explored, found no
wheat and reported need {wheat, reason: reach}; `_chainNeeds("reach wheat", ...)` queued "reach wheat" under itself and
fix81 threw "subgoal cycle bread -> wheat -> reach wheat -> reach wheat" (step failed). fix141 already treats this for
approach goals (the search's own miss is recorded, not re-chained). Same rule now covers reach goals. Tests:
test/fix242-reach-self-need.test.js (wheat, oak_log, iron_ore, sand; a different need such as a tool still chains).
