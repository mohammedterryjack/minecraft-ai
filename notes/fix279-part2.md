fix279 part 2 — dead-zone escape: raw-Nether landing coords
- DONE (this run): `normaliseLanding(pos, dimension)` in src/agent/library/world.js maps every landing into
  Nether coordinates (overworld portal site -> x/8,z/8 landing column; a position already in the Nether is
  used as-is). Used by harness.js badLandings v:2, specials.js usePortal, and landingBadNear so the store
  sites and the check site share one coordinate space (generic, not per-site).
- DONE (this run): test/fix279-part2.test.js pins normaliseLanding + landingBadNear (3 tests). Full npm test
  green (1963 pass, 0 fail).
- Next: actRelocate avoid-projection still projects onto the wrong block when the target is in the Nether;
  make it dimension-aware. (NOT implemented this run.)
- Verify live: after deploying, confirm drown/dead-zone deaths drop in the tail of logs/mindcraft.log and
  record before/after counts.
- Part 1 (remedy not lost/parked) is merged as PR #271; re-test with test/fix279-dead-zone-escape.test.js
  after part 2.
