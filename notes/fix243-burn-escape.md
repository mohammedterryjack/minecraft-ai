# fix243 — burn-in-lava escape (self_preservation burn branch)

## Live evidence (4 Dec, nether, pid uptime ~2 h)
- The bot entered the Nether fine (portal lit, `enter_nether` VERIFY TRUE seven times),
  but every stay in the Nether ended the same way: stand in lava →
  `self_preservation` fired `placeBlock('water_bucket', <own cell>)` ~10x (health 15→0,
  each attempt ~20-77 s, "FAILED: cannot place water_bucket at (-23,87,3)/(−11,69,36):
  the bot itself occupies that cell") → "tried to swim in lava" → died, respawned in the
  overworld, wandered (find enderman NO_TARGET / relocate NO_TARGET) until park timers
  expired, then re-entered and died again. Hours of thrash, no ladder progress.
- After respawn the bot was also "afraid of the portal" (LLM reasons: "cannot fix
  portal", "avoid re-entering") — the deaths, not the portal itself, were the blocker.

## Root cause (modes.js self_preservation burn branch)
`block = bot.blockAt(bot.entity.position)` is by definition the cell the bot occupies.
1. placeBlock refuses the bot's own cell (fix134 guard — a placement cannot intersect
   the bot's own hitbox; the server rejects it). So `placeBlock('water_bucket',
   block.position…)` could NEVER succeed when standing IN lava/fire.
2. With a bucket held, that branch shadowed the escape branches below it (fix225
   escapeLava, nearestWater flee, moveAway). The bot always carries a water bucket,
   so the working escape (fix225, written after 3 lava deaths on 3-4 Dec) never ran.

## Fix (generic, not per item)
- Burn in lava/fire now ALWAYS flees: in lava → escapeLava; fire-only → nearest water
  within 20, else moveAway(5). No "place water while standing in it" dead branch left.
- escapeLava's `target` (lastSafe) is now only used when it was recorded on the SAME
  dimension (mode state `lastSafeDim`, written with the cell, compared on read).
  A cross-dim lastSafe (overworld memory while burning in the nether) used to make
  escapeLava face a meaningless way and burn out; it is now treated as unknown →
  blind forward+jump flee (escapeLava's documented fallback).

## Test
test/fix243-burn-escape.test.js (node --test, ~12 s):
1. lava + water_bucket + same-dim lastSafe → must flee TOWARD the safe stand, bounded
   (4 s cap), controls released, NO "cannot place water_bucket" output (the old loop);
2. cross-dim lastSafe → must NOT be followed (no lookAt toward it);
3. fire-only + bucket on the live (-23,87,3) hotspot geometry → flees, no place loop.
All 3 green with the fix; each fails on the old code (the place loop was unbounded and
never set the flee controls).

## Not changed (deliberate)
- Harness park/ban timers (10/15 min) — working as designed; the fix just stops the
  bot from dying during the park windows.
- find-blaze/finder interrupts: with the burn loop gone, a step that gets interrupted
  by self_preservation now interrupts into an ACTUAL escape (bounded 4 s), not a spin.
