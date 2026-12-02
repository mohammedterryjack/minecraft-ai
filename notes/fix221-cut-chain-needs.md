# fix221 — cut-chain-needs: the structural needs channel is dead on cut-off runs

Design kept from the pre-run log; implemented in this run. No re-derivation.

## Live failure shape (mindcraft.log, 2 Dec)

- `equipToolForBlock`/`gatherUntil` keep failing with
  `FAILED: no inventory tool can harvest stone|cobblestone; the registry requires one of: wooden_pickaxe, ...`
  while the bot holds no pickaxe — the run burns its whole time budget re-attempting the dig
  and ends cut off (stuck/died), never crafting the tool its own failure line names.
- Trace also shows `gatherUntil(...) -> false FAIL ... (x3)` then
  `FAILED: stuck at 0/20 cobblestone after 3 attempts without progress` — a cut-off/stalled
  shape, not a plain failed run.

## Root cause: two gates make `_chainNeeds` unreachable on exactly that shape

1. **Replay path** (`_replay`, src/agent/voyager.js ~4835):
   `if (!ok && !libFault && !cut && !misrouted) { needs = _failureNeeds(...) }` — the `!cut`
   conjunct means a cut-off replay never computes `needs`, so `rp.needs === null` and the
   task-step chain `if (rp && !rp.ok && Array.isArray(rp.needs))` (~9098) never fires.
2. **Task step** (~9437): `if (!anyCut) { peek marker; clear marker; _failureNeeds; _chainNeeds }` —
   when ANY attempt was cut off (`anyCut` truthy), the whole structured-needs channel is
   skipped: no chained `Craft 1 wooden_pickaxe`/`Craft 1 stone_pickaxe` subgoal, no retry
   anchor, and — worse — the precondition-unmet marker written by the last run is never
   read nor cleared, so a stale marker can blame the NEXT task (violates fix85
   last-write-wins: the marker belongs to the run that wrote it).

With both gates removed, a cut-off run that names a missing tool (marker, violated
contract read, or game-data prerequisite — the three `_failureNeeds` sources) chains the
tool-craft subgoal + retry anchor instead of re-writing dig code that dies the same way.

## Fix

- ~4835: drop `!cut` from the `_replay` needs gate. Keep reading `reported` before the
  marker is cleared (comment ~4825: fix85 last-write-wins rule); with the gate gone a
  cut-off replay's marker/contract evidence still reaches `_failureNeeds`.
- ~9437: drop the `!anyCut` wrapper. Marker peek+clear now run on cut too (that is the
  "clear the marker on cut" half of the design); `_failureNeeds`/`_chainNeeds` then chain
  the tool subgoal + retry anchor. Chain wins over decompose (both were `return true`
  candidates; chain-first was already the design for the non-cut path — fix81 comment).

## Implementation status (2 Dec run): APPLIED + VERIFIED IN CODE

Both gates are confirmed removed in src/agent/voyager.js: the `_replay` needs gate now
reads `if (!ok && !libFault && !misrouted)` (comment `fix221: !cut removed`), and the
task-step `!anyCut` wrapper is gone (`fix221: the !anyCut wrapper removed`). Remaining
work is the small unit test pinning (a) cut-off replay computes needs and chains the
tool subgoal + retry anchor, and (b) the precondition marker is peeked+cleared on cut.
Test harness note (2 Dec): do NOT stub the fix81 replay harness end to end (that rabbit
hole killed two runs); extract the pure gate predicate and pin it directly, or drive
_replay with a minimal fake task whose run is cut off.

- `this.abort` stays untouched: an abort is player/mode interrupt, a different channel.

## Test

- Harness: test/fix81-backchain-tools.test.js (extend, don't replace).
- Pin: (a) `_failureNeeds` still returns the tool need when the run was cut off —
  marker `{ item:'stone_pickaxe'|anyOf pickaxes, reason:'tool' }` present + `cut` truthy;
  (b) the marker is cleared after the chain (no stale marker for the next task);
  (c) a chained cut-off task gets `Craft ...` subgoal + `{retry,prereq}` anchor in
  `progress.subgoals` rather than falling to decompose/retry-dig.

## Verification after deploy (fix221 marker = `[fix221]`)

- `grep 'no inventory tool can harvest' logs/mindcraft.log` — new occurrences must be
  followed within one step by a `Craft ...pickaxe` subgoal or a chained need, not a
  re-attempt of the same dig.
