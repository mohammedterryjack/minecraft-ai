# fix224: idle practice no longer cuts a run at its learned duration and calls it a failure

Audit item #4 (learning-audit-20261202.md: 91% of demoted skills were practised; 374 demoted with exactly 1 success then 3 fails).

## Evidence (mindcraft.log.1-.3 + mindcraft.log, 29 Nov - 3 Dec)
- 63 practice runs ended NOT SUCCESS with stats recorded: 31 "cut at its learned bound", 25 "learned post does not hold", 7 "no gain for verified effects".
- The bounds were the max of tiny samples: `TIMEOUT collectDioriteTask: still running after 1ms, the longest it has returned in (n=1)`,
  `escapeWaterIfStuck ... 1ms (n=1)`, `calculateEscapePoints ... 23ms (n=1)`, `restoreHungerAndHealth ... 78ms (n=3)`, each followed by `[gate] DEMOTE`.
- 25 DEMOTE lines in the window; 11 were directly preceded by a practice TIMEOUT of the same skill.

## Root cause
fix74 capped a practice run at `runMs.max` (the longest the skill had returned in) and recorded the cut as `ok: false`.
For exchangeable run durations, the next run is the longest of n+1 with probability 1/(n+1) (order statistics), so a healthy
skill with n=1 is cut ~50% of the time. A cut run is not a duration sample, so the bound never grew: the skill was cut again
until streakFail >= 3 demoted it.

## Fix
No duration cap in practice: a run ends when the skill returns (verdict + duration sample) or when the code-model call
completes (abort: no verdict, requestInterrupt still stops the skill and its pathfinder goal; fix70/74/75 unchanged).
This is the rule fix74 already used for skills with no observed run. `_practiceBound` removed; `_learnRunDurations` unchanged.

## Not changed (verified)
- Pre at selection time already gates practice (fix119 `_practicePreHolds`), so "pre false" practice failures are mostly excluded already.
- The streak-of-3 demotion rule itself (voyager.js `_recordRun`) is unchanged here; worth revisiting once practice verdicts are clean.
