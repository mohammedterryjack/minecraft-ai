# fix245 — capacity rejection chains the goal's slot need (no "Free up inventory space" loop)

## Evidence (live 19:49-20:25 GMT, 3 Dec)
`Free up inventory space` ran x18. fix126 queued that open goal whenever a taken subgoal was rejected with
"inventory cannot hold". It was served by `freeInventorySpace`, whose contract post is `free > pre.free`:
it tossed one dirt slot and passed. The rejected goal still did not fit (it needed room for *its* item, not
one free cell), so the pair repeated forever. Meanwhile the capacityPlan slot machinery
(`[slot] candidate … keep=0`) correctly picked junk and `tossClutter` succeeded at 20:16:25 when reached via
the fix85 slot need.

## Root
Two routes for one need. fix126 bypassed the typed slot need (item, count, reason 'slot') that already
knows what must fit and plans removals with slot_room.js.

## Fix
fix126 block in `_step`: on a capacity rejection, resolve the goal (must be an item goal), build
`_checkNeed({item,count,reason:'slot'})` owned by the task and `_chainNeeds` it (under `_withChosenSearches`).
The slot action is a contract-verified toss sized to the goal; the goal is retried after it.

Also: retry anchors made by `_chainNeeds` for a goal with no recorded plan now carry `plan: null`
("serves no need of another goal"). `_replannedSubgoal` treats null as nothing-to-re-derive; only a
*missing* plan (pre-fix236 entries) is legacy. Without this, fix237's ancestor cascade dropped the toss
together with its own anchor.

## Test
test/fix126-full-inventory-space-maker.test.js rewritten (old behaviour was the bug): expects
`tossClutter` with slotRequest cod ahead of the retry `Obtain 1 cod`, no `Free up inventory space`, and the
next step runs the toss.
