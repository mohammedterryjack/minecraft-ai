# fix247 — spot safety scan (scanStandArea) + bad-landing portal memory

Mo decision (7 Dec): check the spot, refuse lava shelves, rebuild the portal somewhere else.
Generic root-cause fix in the harness/action layer — ONE scanStandArea helper reused by
usePortal arrival and the blaze-hunt stand choice. No per-mob / per-Y patches.

## Shape (from the 6 Dec 23:20 dead run + this run)
- world.js `scanStandArea(bot, p)` -> `false` (safe) or a one-line reason (unsafe):
  (a) stand on/inside a hot cell (lava/fire/soul_fire/magma/campfire — HOT_AVOID_BLOCKS),
  (b) hot on >=2 of the 8 ring columns at r=3 (shelf over a lava sea),
  (c) no solid floor + 2 dry clear cells above it within r=5 (sealed lava/water pocket = no
      escape route). Water counts as unsafe floor (drowning hotspots were water pockets).
- Reuse sites (all scan BEFORE committing):
  1. `usePortal` arrival: replaced the fix244 3-cell landingHot with scanStandArea at the
     arrival cell. Refused landing -> flee back through the portal, forget the portal pair,
     AND push the nether landing column into `mem.data.badLandings` (dedup).
  2. `approachForMelee` (the one stand-spot chokepoint — both attackEntity kill branches
     call it): scan the mob column area before approaching a non-aquatic mob; unsafe ->
     honest FAILED log + return false (no fight, same contract as fix246's no-unwinnable-
     fights rule; the hunt goal parks instead of feeding deaths).
  3. `buildNetherPortal`/`findPortalSite`: candidate sites whose nether landing column
     (x/8, z/8 search column, minecraft.wiki Portal#Mechanics) lies within BAD_LANDING_R=48
     of a remembered bad landing are refused -> forces a rebuild far enough to land on a
     different nether spot.

## Why "far enough" is x/8 column mapping
Nether portals search a horizontal column of x/8, z/8 +-~4 (wiki Portal#Mechanics), so two
sites <48 overworld blocks apart can share one landing column. BAD_LANDING_R=48 guarantees
the rebuilt portal's landing column cannot overlap the lava pocket that killed the last visit.

## Tests
test/fix247-spot-check.test.js — synthetic blockAt maps (safe shelf, lava shelf, ring >=2,
sealed pocket, water pocket) + portalColumnLanding/landingBadNear geometry. Full npm test run.

## Status
- [ ] scanStandArea + portalColumnLanding + landingBadNear in world.js (draft ported from
      /private/tmp/wt248 uncommitted diff; `p.z + p.z*0 + dz` typo fixed)
- [ ] usePortal arrival -> scanStandArea + badLandings memory
- [ ] approachForMelee stand scan
- [ ] buildNetherPortal bad-landing filter
- [ ] unit tests + full npm test
