# fix233: "reach <block>" is the Finding primitive `findBlock`

## Evidence (live, 3 Dec 2026, after the fix231 deploy)
- Every wood chain ended in `reach <log>`: `reach birch_log` replayed `collectLogs`, `reach wheat` replayed
  `equipWheatSeedsForLuring` (lexical matches), and both failed. No reach goal succeeded in the log.
- The bot is underground (y≈15). `collectLogs`/`goToNearestBlock` search 64 blocks, a constant, and give up.

## Root cause
There was no primitive for locating a block. Plan4MC splits skills into Finding, Manipulation and Crafting and
Finding is what makes the others runnable (Yuan et al. 2023, arXiv:2303.16563 §3.1). Voyager has the same
"explore until found" pattern (exploreUntil, Wang et al. 2023, arXiv:2305.16291 App. A.4).

## Fix
- Seeded primitive `findBlock(bot, blockName)`:
  - search radius = farthest loaded chunk column from the bot (the server's view distance), not a constant;
  - walk to the nearest one and return whether it is in sight (`getNearbyBlockTypes`, the same scan the reach
    verdict uses);
  - if none is loaded, explore an expanding square (legs of one loaded radius, growing every second leg) and
    rescan after each leg; a leg that cannot be travelled stamps the `reach` need and returns false.
- `_structuredReplay`: `reach <block>` routes to `findBlock`.

## Tests
`test/fix233-find-block.test.js`: loaded-radius search, expanding square, untravellable leg → reach need,
non-block throws, routing.
