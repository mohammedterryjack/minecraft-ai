# fix240: a swallowed full-inventory report becomes the free-space step (3 Dec 2026)

Live 19:12 GMT, "Craft torches ...": `pickupNearbyItems` reported "PREREQUISITE FAILED: no free slot for 1 coal"
(a structured slot need) inside a mining helper that returned normally; `craftRecipe("torch")` then failed for lack
of coal/charcoal. fix85/fix92 promote a nested need only when its failure propagates to the root frame, so the report
was discarded ("a nested call's need is that call's"), the critic said "free up inventory space" in text, and 4
attempts ran with 1-2 empty slots. The fix92 slot machinery (`_slotAction` -> tossClutter / slot-freeing craft) never
saw it.

Root: propagation is the wrong test for a capacity shortage. If any frame of the failed run could not hold an item and
the live inventory still cannot (`emptySlotsToFit` > 0), the same run hits it again: freeing space is a precondition of
re-running, whichever frame noticed. `_unfitSlotNeed(trace)` finds it (deepest frame wins), `_failureNeeds` chains it
as a slot need after the root/propagating checks and before the fix85 discard. A shortage that has passed (the item now
fits) is not chained.

Tests: test/fix240-slot-need.test.js (coal, raw_iron, oak_log, wheat; full vs one free slot; malformed need is loud).
