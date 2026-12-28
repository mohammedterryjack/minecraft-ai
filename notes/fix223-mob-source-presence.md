# fix223 — a sighted-once mob is not a live source (audit #1, live until 3 Dec)

Symptom (live mindcraft.log 3 Dec, after fix221): `Kill 2 iron_golem` decompositions ×23,
`approach iron_golem` 213×, `goToMob("iron_golem",0,128) -> undefined FAIL` and
`FAILED: no entity of type 'iron_golem' within 64 blocks` while the bot holds no way to
find a golem (snowy_beach/water; golems spawn in villages — minecraft.wiki/w/Iron_Golem).
226 attempts/1 success on approach iron_golem (audit, 27 Nov–2 Dec).

Root cause (audit #1, confirmed in code):
1. `mobSightings` is a permanent ever-seen Set (voyager.js:696-698, file
   bots/icefox2000/mob_sightings.json, no position, no time). recipe_plan.js
   `entityDropsOf` (122) admits an entity as a producer edge iff `mobSighted(e.entity)`,
   while ore (collect) requires `present(block)` (174, reachableCollect). Asymmetric:
   an iron_golem sighted once anywhere, weeks ago, outranks iron_ore that is not
   currently in range → the planner's "cheapest" iron chain is Kill iron_golem,
   and `approach iron_golem` loops for days.
2. Every golem miss is classified UNMET PRECONDITION and "not counted against stats or
   gate" (voyager.js:4824), and `_noteEdgePlanTasks`/countGoal cannot parse "Kill N mob"
   (verb regex has no `kill`, recipe_plan countGoal:335) — so recipeEdges[iron_ingot]
   never exists, `edgeSuccess` answers 1 (voyager.js:5351 "1 when there is no edge")
   and `failing` (recipe_plan:326) can never flip. The cost signal that already exists
   (observed edge success → expected units) is structurally blind to kill chains.

Fix (one root cause: source presence is a perceived world fact, and a failed producer
edge must be able to become expensive):
A. `mobSighted` → perceived-present: the mob is nearby NOW (observe().nearby_entities),
   not "ever sighted". Same rule as `present(block)` for ores; no decay timer, no magic
   distance (a mob that wandered off yesterday is not killable today). Consumers:
   obtainPlanner.mobSighted (voyager.js:5304) and entityDroppersFor (voyager.js:3277).
   The mobSightings Set stays for the task gate (fix172) and prompt hints — unchanged.
   Effect on the live shape: "Kill 2 iron_golem" is only planned while golems are
   perceived nearby; otherwise obtain-from-mob yields no option and the iron chain
   falls to the furnace path (smelt raw_iron), whose collect step either has ore
   present or raises the fix183 search-for-block chain — explore, not kill.
B. Kill chains get a cost signal. `_resolveGoal('Kill N mob')`/countGoal now parse
   `kill <n> <mob>` with verb `kill` and the mob's loot items as goal items (verified
   by loot gain, like collect), and `_noteEdgePlanTasks` registers an edge keyed by
   each looted item (task = the Kill task, verb kill). A kill-chain miss therefore
   counts as an edge failure → edgeSuccess drops → expected units rise → the chain
   stops winning the cheapest-plan comparison without a timer or retry cap (audit:
   "an edge that keeps failing becomes expensive by itself — no new backoff timer or
   retry cap"; fix96's `failing` predicate is exactly this mechanism, blind so far).

Citations: minecraft.wiki/w/Mob_spawning (mobs are patchy, golems village-only);
arXiv:2305.16414 Voyager §Skills retrieval (executed-skill failures inform skill/plan
selection — the analogue here is the producer-edge posterior); recipe_plan fix96 header
(dropChance is not a probability — the observed edge is the measure).

Test: test/fix223-mob-source-presence.test.js —
(1) countGoal('Kill 2 iron_golem') → {verb:'kill', items:[iron_ingot]};
(2) obtainPlanner with mobSighted=false everywhere yields no 'obtain' step for
    iron_ingot and takes the smelt chain (ore present → smelt, ore absent → explore);
(3) edgeSuccess(keyed kill edge) drops after registered fails → expected units rise.
