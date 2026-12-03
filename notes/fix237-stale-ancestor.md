# fix237: work serving a stale plan is stale (3 Dec 2026)

Root (live 19:10-19:16 GMT after fix236): fix236 re-plans a queued prerequisite only when it reaches the head. The
queue is a depth-first stack, so the prerequisite's own subtree (needs subgoals and free-text model decompositions)
sits in front of it. Live queue: "Kill 1 pig" and "Kill 2 iron_golem" (legacy, no recorded need, stale) were behind
seven free-text subgoals made for them ("approach pig", "Construct a temporary vertical enclosure ...", "Escape
underground ..."), each minutes of code-model work with an LLM critic (2/95 true), so dead plans kept running and the
top goal "Mine 10 stone" never came up.

Changes (voyager.js):
- `_staleAncestor(q, state)`: the entry a head serves is the first entry behind it at a smaller depth, then the next,
  down to depth 0. If any of them is stale by the fix236 re-plan (`_replannedSubgoal`), the head is stale
  ("it serves X, which is stale: ..."). Only the re-plan cascades; a backed-off parent retry still keeps its
  children (fix91). An entry with no depth throws (corrupt queue).
- `_replannedSubgoal`: a need's count is a shortfall against what was held at plan time (fix83); the entry's
  `atLeast` (absolute target) is checked against today's inventory first, so a now-held need is met.
- `_decompose`: the retry entry of a decomposed prerequisite keeps its `plan` and `atLeast`, so it (and the
  subgoals in front of it) are still re-planned. Before, an LLM-decomposed prerequisite became a plain goal forever.

Tests: test/fix237-stale-ancestor.test.js (pickaxe anyOf, cobblestone for furnace, stick for torch; the live 3 Dec
queue drains to "Mine 10 stone"; backed-off/top-level parents keep children; decompose retry keeps plan/atLeast).
