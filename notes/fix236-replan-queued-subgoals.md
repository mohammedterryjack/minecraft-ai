# fix236: queued prerequisites are re-planned from the state they are popped in

## Evidence (live, 3 Dec 2026)
- After the 18:41 deploy the first goal was still an old queued plan; progress.subgoals held 11 entries made before
  fix229/fix232: "Kill 2 iron_golem" (prereq of "Craft 1 iron_pickaxe"), "Craft 1 iron_pickaxe" (prereq of
  "Mine 10 stone", which needs any pickaxe), "Kill 1 pig", plus LLM decompositions. Of the last 100 goals ~45 were
  subgoals of such chains (notes/learning-trace-20261203.md).
- `_staleSubgoal` only checked that a decomposition parent still listed the child and the retry back-off. A
  backchain prerequisite was never compared with what the planner derives now, so a plan outlived the evidence
  (a mob sighting, a learned skill's task text, the inventory) and the code that produced it.

## Mechanism change
- `_resolveChainedNeed` keeps the need as reported (`from`, before this state's choice among anyOf).
- Each backchain entry records `plan: { for, need, below }`; its retry anchor inherits the plan of the entry it was.
- `_replannedSubgoal` (called from `_staleSubgoal` at pop time) runs the same pipeline on the current state
  (`_resolveChainedNeed` -> `_subgoalForNeed`). A different task, a met need, or no acyclic way -> stale.
  A backchain prerequisite with no recorded need cannot be re-derived -> stale (same rule).
- `_dropSubgoal` marks the retry of the goal it served `replan`; `_chainNeeds` then plans again instead of the
  "prerequisites already ran; not re-queued" give-up (they never ran).
No item names in code. Tests cover tool anyOf (pickaxes), ingredient (cobblestone for furnace), fuel anyOf
(coal/charcoal for torch), legacy entries, and the replan of the served goal.
