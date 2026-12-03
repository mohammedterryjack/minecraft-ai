# fix238: hunger planning plans travel when no food is doable here (3 Dec 2026)

Live 19:24 GMT after fix237: the legacy food plan "Kill 1 pig" (no recorded need) was dropped, hunger was served again
from scratch underground (food 15, no mob or crop in sight) and `planFoodAcquisition` threw
"[fix205] LOUD: none of the 44 edible items can close a 5-food-point deficit" on two steps in a row -> fatal -> launchd
restart -> same throw (crash loop, 4 exits by 19:28).

Root: the food ranking used `planner.cost(..., feasible=true)` only, i.e. only foods obtainable from the inventory,
perceived blocks and perceived mobs (fix229). Being away from every food source is a world state, not a contract error.
Item goals already handle it: the game-data plan's collect/obtain step chains a reach/approach need that sends the bot to
a source (fix87, fix233 findBlock). Food now ranks the same way: `foodCostHereThenAway(planner)` gives
`[0, ...feasibleCost]` for what is doable here and `[1, ...gameDataCost]` for what needs travel; null only when the game
data has no way at all. Tests: test/fix238-food-away.test.js (nothing in reach plans a food; cow, pig, wheat in reach
rank doable-here first).
