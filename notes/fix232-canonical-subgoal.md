# fix232 — a need's subgoal is the canonical game-data goal (research #1, typed canonical goals)

## Symptom (live mindcraft.log, 3 Dec 2026 ~17:40 GMT, after fix230)
`Craft 1 wooden_pickaxe` -> DECOMPOSE (needs) -> `Collect 3 birch_planks` -> `reach birch_log` -> fail, and so on.
The planner (since fix230) plans planks as a craft from a log, but the subgoal was not the planner's.

## Root cause
`_subgoalForNeed` asked `_subgoalToObtainItem` first: Boltzmann over learned producers, returning the chosen
skill's own historical `task` text ("Collect 3 birch_planks" from a generated skill), with that skill's count and
verb. The queue therefore held free-text goals whose verb no route serves and whose count is not the need's.
Goal strings never recur, so per-goal stats never accumulate (audit: 3129 distinct goals in 9033 attempts).

## Fix
The subgoal for an item need is the planner's canonical task `<Verb> <need count> <item>`. The planner already
weighs learned evidence (fix230 route knowledge, observed edge success), and routing still replays the learned
skill for that canonical goal. Only when the game data has no acyclic way (`noAcyclicWay`) does the learned
producer's task stand in.

## Tests
fix81 "learned producer is preferred" -> canonical goal and its edge; fix51 planks need -> "Craft 2 oak_planks".
