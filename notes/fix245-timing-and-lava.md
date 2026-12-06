# fix245 — timing crash (A) + lava-path pin (B)

## A — "[bot-api] duration of blockAt is -66" killed the agent (runs 605-607)
- Crash chain: wall-clock `Date.now()` went backwards (NTP step back) while pathfinder A* was
  probing neighbours (SwimMovements.getBlock -> timedBotApi), so `Date.now() - t0` = -66;
  `noteBotApiDuration` rejects a negative duration by throwing, `done()` let it escape, and the
  uncaught exception inside monitorMovement/A* exited the agent (4x in mindcraft.log, lines
  105115-105159; each exit respawned and re-died).
- Root-cause fix (src/utils/bot_api_timing.js):
  1. elapsed time now measured with `performance.now()` from `node:perf_hooks` — the monotonic
     high-resolution timer Node documents for elapsed measurement; Date.now() is wall clock and
     may jump (see Node 20 perf_hooks docs).
  2. every instrumentation call (noteBotApiDuration + noteMainThreadCall open/close) is wrapped:
     an instrumentation failure now logs one `[bot-api] timing instrumentation failed ...` warn
     (deduped per message) and the wrapped call proceeds. Instrumentation may be wrong; it may
     not kill the bot.
- Test: test/fix245-timing-monotonic.test.js (4 cases: missing store, corrupted record + dedupe,
  wall-clock step back replay, promise-returning call) + existing fix148 file kept green.

## B — lava/fire deaths CONTINUED after fix244 (34 swim-in-lava + 8 escape-Magma-Cube + 19 burn since run 605)
- Why 244 did not hold: `withHotAvoidance` added the hot ids only when the Movements instance
  was BUILT. mineflayer-pathfinder 2.4.5 calls `movements.updateLavaAvoidance()` before EVERY
  path compute (index.js getPathTo wrapper, lines 64-71), and that method DELETES lava from
  blocksToAvoid while `bot.entity.isInLava` is true (movements.js 745-757). mindcraft's
  goToGoal, moveAway and findSafeBlock all plan through that wrapper, so a bot standing in a
  lava pocket re-opened the gap on its own escape/flee path — the "swim in lava to escape
  Magma Cube" deaths (self_defense/self_preservation interrupt -> flee or chase path) and the
  post-244 burn deaths (e.g. log lines 110468, 111519, 112050).
- Root-cause fix (src/agent/library/world.js withHotAvoidance): the pin is now EFFECTIVE AT
  COMPUTE TIME — after adding the ids it replaces `m.updateLavaAvoidance` with a function that
  re-adds them and never erases. `blocksToAvoid` is what Movements.getBlock consults live for
  the `safe` flag, so every later compute (initial goto plan, replans, moveAway precheck
  getPathTo(…,10000), findSafeBlock, SwimMovements swim/water-exit moves) refuses to traverse
  or land in lava/fire/magma/campfire cells for the instance's lifetime. No per-item special
  case: one guarantee, all wrapped Movements.
- Behaviour changes to watch post-deploy:
  * escapeLava's blind forward+sprint (<4 s) stays — no A* route may cross the lava sea, the
    reflex is bounded and only fires when ALREADY in lava;
  * goals whose only route crosses lava now FAIL honestly (PATH_FAIL/no route) instead of
    walking the bot into it; expect more "no traversable route" lines and fewer hot deaths;
  * watch for a bot parking at a lava shore edge unable to reach an obsidian/lava source
    target — if that recurs, the gap is target selection (which source is offered), not the
    traversal pin; do not widen hot-avoidance further, gate the target instead.

## Post-deploy watch (10 min after kickstart)
- `grep "blockAt is -" logs/mindcraft.log` — new count must stay 0 (was 4 at restart).
- deaths: `grep "tried to swim in lava\|burned to death" logs/mindcraft.log` count frozen vs
  pre-deploy (compare `wc -l` of the same pattern before/after).
- if the agent crash-loops (>=3 exits in ~5 min): rollback settings.js decision:'planner', kickstart, then re-diagnose.

## Post-deploy window (10 min after kickstart, deploy 220ec223)
- Clean on all markers: 0 process exits, 0 new `blockAt is -` (total stayed 4), 0 AssertionError,
  0 DECIDE fallbacks; deaths 1 in 10 min (deepslate flee burn at -113,-9,55 during self_preservation
  flee at 5->0 HP) vs ~31 in the previous ~3.7 h; 2 x "no traversable route" = PATH_FAIL working.
- NEXT STEP if a burn/swim death recurs: reproduce via the goToGoal blind fallback
  ("Path not found, but attempting to navigate anyway using destructive movements", skills.js ~1930) —
  prove a blind hop crossed a hot cell before patching; the pinned set covers A* plans, not
  straightLineTo blind walking.
- Chat-model latency: some DECIDE calls now 90-113 s (was ~1.8 s avg) with 0 fallbacks — watch; if it
  starves the loop, raise it with Mo (model host latency, not code).
