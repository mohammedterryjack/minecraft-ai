# fix284 — one shared notion of "collectable <block>"; honest pour/find verify

## Live evidence (2026-12-30, log from ~127069, loop at 131000-133140)
- `VERIFY pour water on lava for 10 obsidian: TRUE gained 1 ... poured water on lava at (-42, 30, 154); 13 obsidian within 6`
  x20+ at the same spot, count stuck at 13 (one jump to 17 also verified TRUE with zero inventory gain).
- Every `collect 10 obsidian: FALSE NO_TARGET ... collectBlock(obsidian, 10) -> false` happened within seconds at the
  SAME spot where pour had just verified TRUE — collect saw no target while pour claimed 13-17 blocks nearby.
- Goal obsidian:10 re-picked 58/264 times since boot; the pour→collect→pour cycle never parked because
  `verify.js` returns TRUE for pour/find whenever ANY obsidian block is within 48 (gained is synthesised, not counted).

## Root cause (two coupled mismatches)
1. Counting mismatch: find/pour/VERIFY counted *all* nearby obsidian (raw findBlocks / snapshot `sees`), while
   `actCollect` excludes portal-frame cells (`portalFrameCells`, fix222/239/240), lava-side/lava-under cells
   (`lavaSideCells`, fix225/233) and `markUnreachable` cells from BOTH the in-reach dig and `collectBlock`.
   With every candidate excluded, collect legitimately had "NO_TARGET" while pour still verified TRUE.
2. Loop breaker hole: `consecutive` (2 FALSE → edge ban, goalFails → park) only counts FALSE/UNKNOWN.
   A no-effect pour verified TRUE → counter reset → loop never accumulated a failure, never banned.

## Fix (generic, not per-item)
- `actions.js`: new `collectableCells(bot, blockName, radius)` = findBlocks minus the SAME exclusion sets used by
  `actCollect` (portal frame ∪ lava-side ∪ unreachable). `collectableCount()` = -1 for fluids/unavailable scan,
  else `collectableCells().length`. `actCollect` now derives its exclude list from `collectableCells` (same filter)
  and fails fast with typed `NO_TARGET: no collectable <block> within 64` when it is empty.
- `harness.js` snapshot: `st.collectable(name, rad)` = collectableCount (per-snapshot cache).
- `verify.js`: `find` (block kind) TRUE only if `after.collectable(target,48) > 0` — a vein that is visible but not
  collectable (own portal frame, under/next to lava) verifies FALSE NO_TARGET, so repeat visits feed the counters;
  `pour`/`cast` TRUE only if the COLLECTABLE obsidian count inside 6 rose (before/after via snapshot), else
  FALSE NO_EFFECT → 2x → edge `pour:lava`/`cast:obsidian` banned 10 min and goalFails→park fires (fix252 stall
  window also catches TRUE-but-pointless pours). Fluids return -1 → old presence behaviour preserved.

## Tests
test/fix284-collectable-collect.test.js — collectableCells exclusion (portal frame, lava-side, unreachable; plain
obsidian kept), collectableCount fluids/scan-unavailable → -1, actCollect no-target fast fail detail + exclusion
pass-through, verify pour TRUE only on collectable-count increase / FALSE NO_EFFECT on flat count (old path kept),
verify find FALSE NO_TARGET when collectable()==0, TRUE when >0, no-collectable fallback keeps old `sees` verdict
(sim mock bots keep working — no collectable() → old behaviour).
