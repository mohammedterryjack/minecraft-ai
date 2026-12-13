# fix256 status — NOT coherent as shipped (13 Dec 2026)

## Verdict
The uncommitted fix256 work (deadHere latch + memory clearAbsent on dimension
change) is **not coherent as shipped**. It was reverted; only this note was
committed. The design is sound but the diff references undefined identifiers and
is missing its harness wiring, so the feature does nothing and would throw if
reached.

## Files that were changed (now reverted)
- src/harness/memory.js  — new `markAbsent`/`isAbsent`/`clearAbsent`/`absentKeys`
- src/harness/planner.js — `deadHere` ctx default + block/entity dead-here filters
- src/harness/decide.js  — "portal exit" option block

## Concrete defects found (why it is not coherent)
1. **planner.js:285** — `noHabitat = (e) => !habitatName(e)` but `habitatName`
   is only imported/defined in `gamedata.js:136`; planner.js imports only
   `tierRank` from gamedata.js. ReferenceError if the hunt path runs.
2. **decide.js:132** — the portal-exit block calls `h._portalKnown(state)`;
   `_portalKnown` is defined **nowhere** in the codebase (dead code, always
   false). It also calls `travelSpecial(state.dim, 'overworld')` but
   `travelSpecial` (exported from harness.js:24) is **not imported** in
   decide.js → ReferenceError if reached.
3. **harness.js wiring is entirely absent** — no `deadHere` passed into the
   planner ctx (should be `(n) => this.mem.isAbsent(state.dim, n)`), no
   `markAbsent(...)` call when a find/hunt/collect exhausts its search budget,
   and no `clearAbsent(prevDim)` on dimension change. Without these, the latch
   never fills and the planner never sees it.

## The design (preserved for a future run — it is good)
- `memory.js`: per-dimension set of "proven absent" names; `markAbsent(dim, name)`,
  `isAbsent(dim, name)`, `clearAbsent(dim)`, `absentKeys()`.
- `planner.js`: a source block that a full-budget search never saw in this dim
  (and is not in sight) is not a source here; the item's chain dies. Mobs are
  only "dead here" if BOTH proven absent AND no habitat structure in this dim
  (habitat mobs like blaze stay legal so the marker probe is kept).
- `decide.js`: when in the nether and no ladder chain is live here and the
  return portal is known, offer "go home" as an option.

## Recommended next steps (do NOT start in this run — time-boxed)
1. Import `habitatName` into planner.js (from gamedata.js).
2. Import `travelSpecial` into decide.js (from harness.js) and replace
   `h._portalKnown(state)` with a real "return portal known" check
   (e.g. `mem.portal` / `state` data) — or drop the block if no such signal exists.
3. Wire harness.js: `deadHere` into planner ctx, `markAbsent` on
   find/hunt/collect budget-exhausted failures (TIMEOUT/NO_TARGET, not
   INTERRUPTED), `clearAbsent` on dimension change.
4. Add sim tests; run full `npm test`; then PR + merge + deploy.

## Note on the live bug (separate from fix256)
The live loop the bot is actually stuck in is the **build_nether_portal special**
re-picking with "every portal site in reach lands on a nether landing that
failed the stand-area scan — walk far away (>=400 blocks)". That is a different,
special-level loop and is addressed by a separate generic fix (remedy), not by
fix256. See the fix that ships with this run.
