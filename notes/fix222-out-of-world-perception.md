# fix222 — out-of-world eye: reach/perceive answers empty instead of killing the process

## Live failure (2 Dec, mindcraft.log)

`[fatal] the same step error on two consecutive steps (Error: nearby blocks: the eye at y -66.61363200604248
is outside the indexed sections of chunk 7,3 ...)` and the same `step failed` shape with y -67.14847620241298 /
-66.38 — 174 failing steps today, spread over 20+ process deaths (launchd relaunch churn) since ~15:00, in BOTH
processes that ran (the exact same decimals -66.61363200604248 appear in two different processes).
The live server log for the same window contains NO void death for icefox2000 between 15:00 and 18:12
(one `fell out of the world` at 04:34 and one `fell from a high place` at 17:55 — neither inside the crash
clusters), so the bot was NOT parked in the void for minutes: the out-of-world y is a client-side position
desync (or a transient fall through the floor) that mineflayer kept serving as `bot.entity.position`.

## Root cause

`reachedSections` treated EVERY out-of-section-index eye as a fatal data fault: `si < 0 || si >= sections.length`
(eye below the world floor / above the ceiling — where block state cannot exist at all, per
https://minecraft.wiki/w/World_height and the dimension_type data: the abh dimensions on this server,
like `abh:void`/`abh:deeper_void`, are `height:64, min_y:0` — y -66 is outside every dimension on this server)
was conflated with "the section under the eye exists in range but was never loaded". The second case must stay
loud (fix112: a missing section is not an empty block list) — a dead-desync eye, however, has NOTHING to
perceive, whatever the reason for the desync (void fall, respawn/teleport artifact, a TP into a void pocket).
The scan can answer that honestly and empty, like `stateAt` (out-of-range → null) and
`getNearestBlocksWithDefault` (the log lines one window earlier answered exactly this with "empty or default").

## Fix

`src/agent/library/world.js` `reachedSections`: split the conjoined throw —
- eye outside the section index range → `return []` (the step proceeds; the emptiness IS the correct answer);
- malformed column (no minY / no sections) and an in-range-but-unloaded section under the eye → still throw
  (loud by design, and now with a distinct message so the two conditions are distinguishable in the log).

Unit test: test/fix222-out-of-world-perception.test.js — the exact three crash y-values pinned to return []
through the real `getNearbyBlocks` path (real prismarine-chunk columns), plus the fix112 doctrine kept
(in-world eye + missing section still throws) and a healthy-scan regression guard. Full suite 1521/1521.
