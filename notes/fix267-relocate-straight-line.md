# fix267: relocate travels in one consistent direction (straight-line progress)

## Symptom (live, 2026-12-23)
icefox (pid 40415, runs 50) stuck in `build_nether_portal <-> relocate` dead-zone loop,
0 ladder progress. Every "relocate 120/400" moved only ~20-35% of the requested distance,
so verify (`distanceTo >= dist/3`) and the dead-zone escape both failed.

## Root cause (verified in code)
1. `exploreHop` (src/harness/actions.js:80-89) rotates `mem.data.explore.dir` by +3 (135°) on
   every call. `actRelocate` (actions.js:545-554) calls it 3x (hops of dist/2): three hops in
   three different directions cancel — net displacement ~20-35% of the requested distance.
2. Neither `actRelocate` nor the dead-zone remedy (specials.js:100, `buildNetherPortal`) carries
   an "away from" point, so the bot oscillates near the badLandings dead zone.

## Fix (generic, minimal — no harness redesign)
1. `exploreHop(bot, mem, hop, heading)`: new optional `heading` param. When given, the hop is a
   straight line in that direction (no fan-out, `mem.data.explore.dir` untouched). When omitted,
   the existing fan-out is preserved (actFind keeps working unchanged).
2. `actRelocate`: one consistent heading per call —
   - `step.avoid` given (dead-zone remedy): heading = atan2 away from the avoid point;
   - else: persistent random heading in `mem.data.relocateHeading` (initialized once), so
     repeated "relocate 120" steps walk a consistent outward line instead of a random walk.
   The 3-hop loop is unchanged; with a fixed heading the hops add up to ~step.dist.
3. `buildNetherPortal` dead-zone remedy (specials.js:100): add
   `avoid: { x: bot.entity.position.x, z: bot.entity.position.z }` — walk away from the
   current position (the dead zone, i.e. the failed portal site column).
4. harness.js remedy-step construction: pass `avoid: rm.avoid` through to the step.

## Tests (test/fix267-relocate-straight-line.test.js)
- exploreHop with explicit heading: goal = start + heading*hop, mem.data.explore untouched.
- exploreHop without heading: fan-out preserved (dir +3, goal along dir*π/4).
- actRelocate with avoid: net displacement ≈ dist, direction away from avoid (goals collinear,
  final z past the avoid point).
- actRelocate without avoid: net displacement ≈ dist; consecutive hops in the same direction
  (collinear); heading persists in mem across calls (second call keeps walking the same line).
- actRelocate with failing navigation: bounded (3 hops), no hang, detail "moved 0 blocks".
- buildNetherPortal dead zone: remedy { action: 'relocate', target: 'explore', dist: 400,
  avoid: <bot's current x,z> }.

## Ship
commit -> push -u origin -> PR (REST, Bearer $GITHUB_TOKEN_MOHAMMEDTERRYJACK) -> merge ->
checkout main + pull -> kickstart gui/501/com.mo.icefox -> verify live log (relocate "moved
~120 blocks", verify passes, dead-zone escape).
