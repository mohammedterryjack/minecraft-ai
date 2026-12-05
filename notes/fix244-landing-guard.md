# fix244 (b): landing guard + safe movement near lava (5 Dec 2026)

## Live failure (18 h, 0 blaze rods)
Since 4 Dec 15:05: ~45 successful enter_nether, ~116 deaths (24x "tried to swim in lava",
7x burned, 6x Magma Cube, 5x fall). Loop: enter Nether -> land on/near lava (exits landed at
y 83-90 = lava-lake level; deaths at 0,90,-3 / 17,85,13 / -53,61,50 / -57,31,3) -> burn or
panic-flee into lava -> die -> respawn overworld -> re-enter same portal (L2M p stays ~0.64,
never parks) -> die again. self_defense/self_preservation interrupts chased/fled THROUGH lava.

## Root causes (generic, not per item)
1. Pathfinder Movements treats lava/fire as traversable while the bot is in lava:
   mineflayer-pathfinder 2.4.5 Movements ctor adds lava to blocksToAvoid ONLY if
   `!bot.entity.isInLava` (movements.js:54-57) and updateLavaAvoidance() re-deletes lava
   while in lava — nothing calls it, but the ctor exception already fires: every
   `new pf.Movements(bot)` made while standing in/on lava (chase 675/681, collect 925,
   fill/pour/goalNear 1109/1313/2694/2759/2807/2826/3009/3185, world.js 1844, plus
   _survivalMovements/SwimMovements ctor) plans routes ACROSS lava -> swim-in-lava deaths.
2. usePortal accepts any landing: a portal whose Nether exit sits in a lava lake is
   retried forever — nothing marks it bad, so the ladder never reopens build_nether_portal.

## Fix
A. skills.js: export `lavaSafeMovements(bot)` — a Movements factory that keeps
   lava|fire|soul_fire|magma_block|campfire|soul_campfire OUT of traversable space always
   (blocksToAvoid + treat hot floor blocks as unsafe to walk onto). Replace ALL ad-hoc
   `new pf.Movements(bot)` / `new SwimMovements(bot)` with the factory (same behaviour for
   water from fix188/244-a; only hot cells become non-traversable). modes.js escapeLava
   flees toward a same-dim safe stand chosen by the same hot-cell predicate (unchanged
   contract, fed by factory).
B. specials.js usePortal: on dim change, before `return { detail: 'entered ...' }`, guard the
   landing: if the block under the bot (or its feet/head cell) is hot (same hot predicate),
   the landing is refused: turn back, pathfinder back through the portal into the overworld
   (bounded 20 s, interruptible); on success DELETE both portal memories (portals[from],
   portals[to], forgetBlockNear both sides) and setPortalSite(null) so the ladder reopens
   build_nether_portal -> findPortalSite picks a safe site -> new portal's Nether exit
   spawns via the portal-escape generator (clears lava) instead of a lava-lake pocket.
   On failure to flee back (trapped, or lava too deep) the portal is still forgotten and
   the step ends FALSE with detail — no infinite re-entry through a lethal portal pair.
   enter_nether/go_overworld VERIFY semantics unchanged (TRUE only if in target dim).

## Why "portal forgotten -> rebuild" is the right loop-breaker
MC 1.21+ portal link: new portal = linked portal within 128 (scaled) of the linked point,
else fresh portal whose Nether exit clears lava/water and places an obsidian floor
(portal "safe landing" generation). Forgetting the lethal pair gives a NEW linked exit
after the rebuild; if that one is also hot, the landing guard refuses it too — so the loop
cannot stall: Nether travel parks (goal parked 15 min by the existing park rule after 3
FALSEs) and the bot keeps overworld progress instead of cycling deaths.

## Tests
test/fix244-landing-guard.test.js:
1. factory keeps hot blocks out of traversable space while bot stands in lava (replica of
   the 2.4.5 ctor hole): movements built via lavaSafeMovements never accept a lava-floor
   step (compare with raw pf.Movements which does).
2. usePortal: portal whose landing is lava -> step detail says landing refused, both
   portals[] entries removed, bot routed back overworld.
3. usePortal: safe landing unchanged (still `entered the_nether`).
Run: node --test test/fix244-landing-guard.test.js, then FULL npm test.

## Plan (5 Dec 11:58, 5 lines)
1. skills.js: export withHotAvoidance(m) — pins lava/fire/soul_fire/magma_block/campfire/soul_campfire ids into m.blocksToAvoid; apply at every `new pf.Movements`/SwimMovements site (one edit per file).
2. specials.js usePortal: after dim change, if landing cell pair + floor below are hot -> flee back through portal, then forget both portal pairs + portalSite so the ladder rebuilds a portal at a safe site.
3. Export hotCell(bot) helper from modes.js (HOT regex) and reuse in specials.js landing guard.
4. Unit tests: hot-avoidance keeps lava out of traversable space; usePortal refuses a lava landing and forgets the portal; safe landing unchanged.
5. node --check every edited file, FULL npm test, PR, merge, redeploy icefox only, watch log 10 min.
