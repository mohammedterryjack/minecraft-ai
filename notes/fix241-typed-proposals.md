# fix241: model proposals enter the queue only as typed goals (3 Dec 2026)

Live 3 Dec: the queue was led by model text ("Construct a temporary vertical enclosure ...", "Craft torches using coal
and sticks to illuminate the area ...", "Escape underground ..."). An open goal has no game-data plan and no
inventory verdict (only the LLM critic, 2/95 true in the trace), and when it fails the model decomposes it into more
text: five levels deep, ahead of the recipe-derived goals.

Change (voyager.js `_typedProposal`, used by `_acceptPlannerTask` for curriculum proposals and by `_decompose` for the
model's subgoals): a typed goal (item / smelt / grow / ensure / reach / approach / skill name) is kept as written. Free
text that names an item (`parseVerboseGoal`, registry names) is mapped to the planner's canonical task for that item
from the current state (e.g. "Craft 1 torch"). Free text naming no item, or an item with no way from here, is rejected
with the goal grammar; the curriculum is asked once more (fix90), a decomposition drops that subgoal.

Tests: test/fix241-typed-proposals.test.js (typed kept; torch, oak_planks, furnace mapped; enclosure/escape rejected;
planner intake runs the mapped goal; a second free-text proposal is skipped).
