# fix247 — an interrupted run keeps its output

## Evidence
Live 3 Dec 20:41 and 20:45 GMT: `collectLogs` (via collectBlock("spruce_log",4)) stalled twice at -30..-32,64,23..28
("no progress … for 16253ms") and the log says `replay collectLogs output: (none)`. The trace names collectBlock as
the running call but nothing says which step (path, dig, pickup) hung.

## Root
`ActionManager.getBotOutputSummary` returned `''` whenever `bot.interrupt_code` was set (upstream mindcraft
behaviour). Every stalled / mode-interrupted run therefore reached the learner, critic, blame and repair prompt
with no output: the evidence was dropped exactly for the runs that failed. Interruption is already reported
separately (`res.interrupted`, `interruptedBy`, the voyager `cut` reason).

## Fix
Always return (and clear) the run's output. Test: test/fix247-interrupted-output.test.js (fails 1/3 without).
