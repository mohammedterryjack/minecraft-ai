# fix254 — collectBlock dead-cell fail-fast (2026-12-10, Hermes maintainer session)

## Measured BEFORE (full-file counts, not windows)
- Source: mindcraft/logs/mindcraft.log (rotated file, 183,114 lines) + bots/icefox2000/harness/actions-2026-12-*.jsonl (11,594 step records since 3 Dec).
- Today (10 Dec, ~17:53 GMT): 503 harness steps; **186 of them `collect` UNKNOWN (160 iron_ore, 15 deepslate_iron_ore, 11 oak_log) + 5+5 FALSE collects**. Each interrupted collect burned ~91-93 s (`gained 0 in ~92.6s` x N).
- ~4.1 h of today's ~17 h of running were burned on `collect 8 raw_iron` UNKNOWN steps alone; shelter TIMEOUTs (4 x 540.9 s) add ~36 min.
- `INTERRUPTED` steps total since 3 Dec: **1,327** of 11,594 steps (11%), concentrated in the last 2 days near the iron/oak strip x -111..-97, y ~68-76, z 78..95.
- `enter_nether` FALSE "still in overworld": ~20 s per attempt, re-chosen every park-expiry; **0 blaze rods in 74 h+** (chain never passed find-blaze).

## Root cause (two links, both generic)
1. **collectBlock retried provably-dead walks.** `bot.collectBlock.collect(block)` (mineflayer-collectblock, `ignoreNoPath` default false) rejects immediately when the pathfinder search exhausts the reachable set. The harness `collect` loop then `continue`d and re-ran the SAME exhausted search for the next candidate — up to 8 identical doomed searches per step — until mode:unstuck's 90 s collect-threshold cut the step (~92.6 s). Per fix121 (and goToGoal's own dead-end rule, skills.js goToGoal `noPath` branch), an exhausted search from cell C proves every other walk from C dead; re-running it is pure burn. fix254 cuts the loop on the same proof: attempt failed + bot moved <1 block since the attempt began (fix139's honest-moveAway yardstick) -> FAILED log + return, step ends in ~15-20 s instead of ~92.6 s, and (no longer INTERRUPTED) the failure feeds p-stats + edge bans so the chain actually re-routes instead of parking-and-resuming in place.
2. **Why mode:unstuck "fires during collectBlock" at all:** it never "fixes" anything from a sealed/dead cell — moveAway(5) is pathfinder-only and needs a traversable route; when the cell has none it fails in ~2.6 s and the step dies UNKNOWN. Its 90 s collect threshold (raised in fix248-era code because obsidian/collect steps dig in place) means a TRAPPED position converts every step into ~92 s of burn + one park that resumes at the same spot. Days of "no ladder progress" = park/unpark rotation over unreachable targets, not mob pressure.

## Deploy state / after-metric (fill in after deploy)
- Deploy: PR #250 (branch fix254-collect-unreachable), squash-merged into main, redeployed to ~/MinecraftBot/mindcraft, bot restarted (see session log for kickstart/run-native outcome — launchd bootstrap blocked in-gateway since 7 Dec).
- AFTER check (next session): count `UNKNOWN INTERRUPTED by mode:unstuck` + collect-step duration distribution in the post-deploy window (was ~72% of VERIFY lines in Mo's 151-line window; collect steps ~92.6 s). Expect: fewer/shorter UNKNOWNs; the dead cell should now surface as fast FALSE/PATH_FAIL steps and the bot should either relocate successfully or starve/idle-loop — the latter proves link 2 below.

## Queued next unit (needs Mo only if the bot turns out SEALED)
If the log AFTER this fix shows collect/relocate failing fast with "cannot move 1 block away" for hours (no relocation wins), the cell is physically sealed and walking can NEVER help: the missing generic primitive is a **dig-out escape action** (mine until the pathfinder can expand the reachable set again; precedents: fix124/fix151 swim-out for water; pathfinder `canDig` only allows dig-through shortcuts INSIDE a found path, which is why exhausted-search != sealed-cell is FALSE in deepslate — a sealed pocket has no path to dig through). Test gap to write then: mock-bot unit test driving library `collectBlock` against a noPath-rejecting pathfinder + a test for the escape primitive.

## Files
- src/agent/library/skills.js — collectBlock: per-attempt start position + dead-cell break (`distanceTo < 1.0` on attempt failure -> FAILED + abandon).
- No new test this run (time-boxed per Mo's 2 h rule; suite green before merge — see session log; coverage gap noted above).
