# fix230 — planner evidence is per route (collect / craft / smelt / obtain / grow)

## Symptom (live mindcraft.log, 3 Dec 2026 17:1x GMT, after fix229)
`Craft 2 stick` -> DECOMPOSE (needs) -> `Collect 2 birch_planks; lacks 2 birch_planks (ingredients, game data)` ->
`reach birch_planks` -> fail, repeated. The bot was underground; no plank block exists anywhere near it.
Audit: birch_planks 0/141.

## Root cause
The obtain planner (recipe_plan.js) asks `known(item)` and `proven(item)` without saying which route. Voyager
answered them from any route:
- `known(item)`: a source block perceived, or ANY learned producer (`craftItem` produces birch_planks).
- `proven(item)`: `recipeEdges[item].status === 'proven'`, and for birch_planks that edge is "Craft 8 birch_planks".

So the COLLECT option for planks (plank blocks drop themselves in the game data) cost [0, 0 unknown, 2 units],
while crafting from a log cost 1 / P(log collect) units (oak_log collect 2 of 37 runs: ~13 units). The planner
chose to collect plank blocks nobody had seen. `_edgeSuccess` compared exact verbs, so "Mine 1 iron_ore" failures
never lowered the collect route either.

## Fix
- `plannerRoute(verb)` maps the goal grammar's verbs (countGoal / smeltGoal / growGoal / Kill route) onto the
  planner's step verbs: mine / collect / gather / chop -> collect; get / obtain / kill -> obtain; cook -> smelt.
- Voyager `_edgeRoute`, `_edgeProvenAs(item, route)`: an edge proves the item only on its own route.
- Planner: `known(item, src, route)` and `proven(item, route)`. `reachableCollect` and the collect option ask for
  'collect'; entity / opaque obtains ask for 'obtain'; the tie-break counts a step untried unless proven on its
  own verb; `failing` stays route-agnostic (null).
- `_edgeSuccess(item, verb)` compares routes, so Mine edges count for collect.

## Tests
test/fix230-route-evidence.test.js: with the live numbers (log collect 3/39, plank craft proven), the old answer
was `Collect 2 oak_planks | Craft 2 stick` (reproduced); now sticks plan from a collected log through a plank craft.
