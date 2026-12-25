# Drowning / escape-recovery failure cluster (25 Dec 2026, deployed HEAD = fix278)

Status: OPEN — handed to next run. This is the worst remaining failure cluster.

## Evidence (live log, current process since 05:48 GMT restart; verified against live pid 98428/98434)

- ~29 death events since the 05:48 restart (3 h). Distribution: RF slain x7, fall x8, burn x3,
  lava x3, drown x4, stalagmite x1, remainder mixed. Spread across 14+ locations — no single
  hotspot; this is an ESCAPE-RECOVERY weakness, not a place-specific blocker.
- Every post-restart drowning ends the same way: the escape chain fires (swimToSurface /
  "Underwater: swimming up for air…" / "Swim blocked: digging <cap> to open a way out")
  but burns the whole air budget and the bot drowns mid-escape:
  - @319,59.77,43.30 — sealed ice pocket; dug ice at 318/319,y62 (2 blocks), died inside.
  - @-21,38,197 — water pocket capped by stone(y39)+diorite(y40); digged both, died inside.
  - @-45,58,378 — shelter attempt in ocean; dig of dirt at -46,57,377 CANCELLED
    ("another dig or pathfinder action took over"), died in place.
  - @-24,57,229 — flooded corridor; grass_block dig at -25,62,229 came too late, air already spent.
- Also seen while head underwater the LLM *chose task over surfacing*:
  "attempt portal build… remote sites unreachable", "exploring for diamond ore…",
  "must find lava (planner hint) to progress" — i.e. non-surfacing options are offered even
  when headUnderwaterNow() is true (decide.js builds options without a forced surface-air option).

## Root-cause candidates (verified in code, not yet reproduced)

1. **No tool equip for escape digs.** `escapeDigCost` (skills.js:2435) ranks by
   `bot.digTime(block)` which uses `bot.heldItem` (mineflayer digging.js:228-251).
   `digEscapeBlock` -> `interruptibleDig` -> `bot.dig()` digs with whatever is held;
   mineflayer has NO auto-equip (grep autoEquip/bestTool in digging.js = empty).
   With an empty/wrong hand, stone/diorite take ~7.5 s/block by hand — two blocks > air.
   There IS an `equipBestTool` skill (voyager.js:10389) but nothing equips a pickaxe
   before escape-digging. The -21,38,197 death spent >19 s on 2 cap blocks = consistent.
2. **Surface-recovery starts too late.** At "under water, air 17/20" the clock is already
   down to ~12.75 s to zero air; swimTowards then spends a 12 s window cap + dig time,
   so several pools were physically unsalvageable by the time recovery began.
   needsEmergencySurface/AIR_CRITICAL=8 was widened by fix277 but the chain start
   (relocate/explore keeping the head submerged across whole decision cycles) means the
   bot arrives at recovery already below the survivable window.
3. **Option set lets task beat safety.** decide.js only adds surface/eat/gear options
   opportunistically (decide.js:104-113); when head-underwater it still offers
   find-obsidian/find-lava/explore and the model picks them while drowning.

## Suggested fix direction (next run)

- Reproduce first (do NOT patch unreproduced): mock-world test with a sealed water pocket
  (stone cap, pickaxe in inventory, held item empty) asserting escape completes and logs
  equip; then a held-pickaxe control to prove the time delta.
- Likely fix shape: pick the fastest tool for the *escape block* via
  Item.bestToolForType / inventory scan and `bot.equip` before digEscapeBlock's
  interruptibleDig (root-cause: escape digs currently ignore tools entirely), and make
  surface-air the forced (non-optional) option while headUnderwaterNow is true.
- No new fallbacks/magic numbers per Mo's rules: equip-before-dig is a generic primitive
  (mineflayer digTime proves held item governs speed), and a forced-safety option removes
  an option rather than adding a timeout bandaid.

## Infra note (25 Dec ~09:00 GMT)

- Transient APIConnectionTimeout on BOTH LLM endpoints seen twice today (148:8090 +
  215:8081); 148:8090 answers 401 to my probe now (alive). .215:11434/8081 UNREACHABLE
  from this iMac — failover chain dead until it returns. Bot currently served by primary
  again; if primary times out again the bot runs with NO brain until .215 recovers.
  Flagged to Mo (not mine to fix: that's his Mac-mini/Dell box).

## Working tree note

- All `M` entries in `git status` are bots/icefox2000/* runtime DATA files (bot's own
  writes), untouched by me. notes/fix223-mob-source-presence.md + notes/fix256-plan.md
  are untracked analysis files from earlier sessions — leave or tidy at leisure.
