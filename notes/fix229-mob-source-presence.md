# fix229 — a mob is a loot source only while it is perceived (audit #1, fix223 design)

## Symptom (live, ~/MinecraftBot/mindcraft/logs/mindcraft.log, 3 Dec 2026 16:2x GMT, main e5a000ab)
- `Craft stone pickaxe ...` -> DECOMPOSE (needs) -> `Craft 1 iron_pickaxe` -> `Kill 2 iron_golem; lacks 2 iron_ingot
  (ingredients, game data)` -> `approach iron_golem` -> `approachIronGolemBot: failed`, while the bot stood at
  y=15 (surface y=78) holding 2 raw_iron and 1 iron_ingot.
- Audit (learning-audit-20261202.md #1): approach iron_golem 226 attempts / 1 success.

## Root cause
`obtainPlanner.mobSighted` and the hunger serve's `entityDroppersFor` read `this.mobSightings`: a permanent set of
mob names ever seen (mob_sightings.json has names only: no position, no time). A golem seen once anywhere stayed
a producer of iron_ingot forever, while a block source counts only when reachable now (recipe_plan.js
`reachableCollect`). Iron golems spawn only around villages or when built (https://minecraft.wiki/w/Iron_Golem#Spawning),
so a past sighting is no evidence of one reachable now.

## Fix
- `mobPresent(state, name)` (voyager.js): the mob is in the current observation's `nearby_entities`; the same list
  `_approachHolds` verifies an approach against. Re-read on every call: no decay timer, no radius of ours.
- `Voyager._mobPresent` is the one place the planner (`mobSighted`) and the hunger serve (`entityDroppersFor`) ask.
- `mobSightings` stays what fix172 made it: the proposal gate's "never sighted in this world" fact and a prompt hint.
- A state without `nearby_entities` throws (no silent empty list).

## Tests
- test/fix229-mob-source-presence.test.js: mobPresent reads the observation; golem not perceived -> no Kill task;
  perceived -> Kill; voyager wires both callers to presence.
- Fixtures that meant "every mob is a source" (`mobSightings = { has: () => true }`) now also set
  `_mobPresent = () => true`; fix183's state carries `nearby_entities: []`.

## Not in this fix
- fix223 part B (kill edges in recipeEdges): edges are keyed by item with one task each (iron_ingot already holds the
  smelt edge), so a kill edge needs per-(item, verb) edges; separate change.
