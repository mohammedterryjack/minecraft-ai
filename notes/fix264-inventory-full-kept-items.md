# fix264: INVENTORY_FULL loop when the inventory is full of KEPT items

## Status
ROOT CAUSE CONFIRMED (evidence below). NOT YET IMPLEMENTED.
Branch: main (no code changes made this run — investigation only).
WARNING: `git status` shows modified `bots/icefox2000/*` files (home.json,
skills/*.js, skills/index.json). Those are the bot's own runtime data — the bot
rewrites them as it runs. Do NOT edit, commit, or stash them. Only add notes.

## Symptom (live mindcraft.log, 17-18 Dec, ~3000-line window)
- `collect 3 raw_iron from deepslate_iron_ore / iron_ore: FALSE INVENTORY_FULL gained 0` — repeated (~55x).
- `edge collect:iron_ore / deepslate_iron_ore banned 10 min` (goal fails) — repeated.
- LLM reasoning: "Dropping items is not an available action";
  "Must use bucket or discard items to fix INVENTORY_FULL, but bucket is not in list."
- Inventory at 0 free slots consistently; bot stuck (no traversable route),
  health 0/20, deaths (~11x).

## Root cause
The ONLY space-making mechanism is `junkBatch` (harness.js:680), which tosses
only items NOT in the KEEP regex (harness.js:659-666). The KEEP regex includes
`^raw_` and `_ingot$`, so raw ores (raw_iron) and ingots are NEVER tossed.

When the bot is mining iron (collecting raw_iron), the inventory fills entirely
with KEPT items. `junkBatch` then returns empty, so:
1. pre-collect toss (actions.js:201-210, fix260) does nothing,
2. survival "nearly full" step (harness.js:344-350) does nothing,
3. the collect fails INVENTORY_FULL,
4. the LLM has no toss/drop option in its option list,
5. the bot keeps retrying -> fails forever -> stuck -> death.

The deposit-to-chest mechanism EXISTS but is NOT triggered in this path:
- `skills.putInChest` (library/skills.js:1588-1603) uses
  `world.getNearestBlock(bot, 'chest', 32)`.
- `depositToChest` primitive (voyager.js:10120-10162).
- voyager.js:7925 already tells the LLM: "free space first: propose
  tossClutter or depositToChest" when it can't hold an item.
BUT the automatic space-making (survival step + pre-collect toss) only calls
`junkBatch` — it never calls `putInChest`/`depositToChest`. So when the
inventory is full of kept items, nothing frees space.

## Intended fix (next run)
In BOTH space-making sites — survival step (harness.js:344-350) AND pre-collect
toss (actions.js:201-210): when the inventory is full (`emptySlotCount() === 0`)
AND `junkBatch` returns empty (no junk to toss), deposit the collectable kept
items to the nearest chest to free space.

- Use `skills.putInChest` / `world.getNearestBlock(bot, 'chest', 32)`.
- SELECTIVE: deposit collected/stackable items (raw ores, ingots, blocks, food)
  — NOT essential gear (tools, armor, bucket, shield). Prefer depositing the
  collected item type(s) that fill the inventory.
- If no chest is within range, keep current behavior (let the LLM see the error)
  — do NOT silently toss kept items (wasteful / "special case" per bot rules).

## Verification
After fix: `INVENTORY_FULL` count in a fresh 3000-line window should drop to ~0;
the bot deposits to a chest when full and continues mining. Record before/after
counts in the handover note (per keep-going rule: verify the targeted failure
rate actually dropped).

## Related
- fix260 (e07ca398): "make space before collect — toss junk when inventory full."
  Only works when junk is present.
- fix263 (merged to main, deployed, verified live): embed concurrency cap.
  Unrelated to this issue.
