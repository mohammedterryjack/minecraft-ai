# Learning-loop trace, 3 Dec 2026 (live data, GMT)

Data: logs/mindcraft.log.2, .1, current (06:54-18:46 GMT, 499 steps, 10.2 h), progress.json (goalFailStates,
subgoals, recipeEdges), skills/index.json, critic_cases.jsonl. Scripts: scratch-local/trace.py, steps.py.

## Loop stages for the last 100 goals
goal chosen -> route (structured replay / learned replay / code model) -> lint -> run -> verdict -> stats/skill

| stage | what happened (last 100 goals) |
|---|---|
| goal source | 33 "PSN: retry after decomposition"; ~45 PSN subgoals of chains rooted in iron_golem / iron_pickaxe / mutton / pig / birch_planks; rest curriculum |
| route | 19 replay only, 29 replay then code model, 21 code model only, 31 no run (chain/precondition) |
| code model | 50 generations, **37 lint failures** (11 "'return' outside of function", 6 not one top-level function, 4 unterminated template, API-gate misses) |
| run | replays: collectLogs 0/11, mineOre 0/11, approachIronGolem* 0/15, craftItem 3/5 passed (sticks) |
| verdict | critic 93 false / 2 true; 13 goals stalled (40 stalled attempts, "no progress for 16 s") |
| outcome | **11 succeeded**, 42 failed after 4 attempts, 45 ended in chain/precondition/abandon, 2 already satisfied |
| time | 82% of step time is in goal steps; 15% repair-only steps |

## The basics chain, stage by stage (wood -> planks -> wooden_pickaxe -> cobblestone)
1. "Mine/Collect cobblestone" -> mineOre: "need a wooden_pickaxe or better" (all 11 mineOre replays failed; 0 stone).
2. Tool need -> "Craft 1 wooden_pickaxe" -> precheck "missing ingredients for wooden_pickaxe" (23 of the last 150
   goalFailStates are missing ingredients for planks/stick/wooden/stone_pickaxe) **while holding 10 spruce_log**.
3. Planks need -> subgoal text came from a learned skill, not the game data:
   `[backchain] found producer for birch_planks via mergedInto: craftBirchPlanks -> craftItem` (311x), task
   "Collect 2/3 birch_planks" (0/18 since 16:05) -> lexically routed to collectLogs -> it collects birch_log
   ("Collected N birch_log") but the verdict is "+0 birch_planks" -> failed x4 -> "still lacks ... not re-queued".
4. "reach birch_log" (location need) had no finding primitive -> collectLogs / equipWheatSeedsForLuring -> 0/10.
So the bot never turned held logs into planks, never made the pickaxe, never mined stone.

## Dominant blocker
**Need -> subgoal translation**: the subgoal for a missing ingredient was a learned skill's stale task text (wrong
verb and wrong wood species) instead of the game-data recipe step for what the bot holds. Every basic chain ran
through it. Code: voyager.js `_subgoalForNeed` (prior to fix232). The live planner, given the same inventories,
answers correctly: {spruce_log:10, stick:4} -> "Craft 3 spruce_planks", "Craft 1 wooden_pickaxe".

Fixes: fix232 (#198) canonical planner subgoal; fix233 (#199) findBlock for reach goals; fix234 (#200) removed the
20+ min first-step re-lint that froze the bot after the 18:17 deploy (so fix232/233 could not act until 18:41).
Secondary, measured above: code-model lint failures (37/50), stale persisted subgoal chains from pre-fix plans
(iron_golem, iron_pickaxe for "Mine 10 stone"), food goals (18/52 since 16:05).

## After the 18:41 deploy (fix234 live)
- First step 75 s ("[api-lint] linted 0 learned skill(s)"), was 20+ min. Bot steps again.
- 18:42-18:56: two steps were whole code-model repairs (pickupNearbyItems 432 s, harvestCrop 409 s). Single
  code-model calls took 412 s and 405 s (median over the day 10 s, p90 47 s; 892 calls = 5.5 h of the 10.2 h).
  The code model and Hermes share http://192.168.1.148:8090/v1; Hermes has been idle for 1 h, so the slowdown is
  on the model server side, not visible from the iMac.
- 18:56: first goal is still the persisted pre-fix queue: "Construct a temporary vertical enclosure..." (LLM
  decomposition of "Mine vertically upward..."), then approach pig / Kill 1 pig, approach iron_golem /
  Kill 2 iron_golem / Craft 1 iron_pickaxe / Mine 10 stone (11 entries in progress.subgoals). These plans were made
  by the code fixed in fix229/fix232 and are re-run as `retry` entries; `_staleSubgoal` never re-derives a prereq
  chain from the current planner, so they outlive the fixes.
