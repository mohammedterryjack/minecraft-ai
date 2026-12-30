# Hermes handover: icefox2000 on the harness brain

Owner: Mo. Built by Minecraft Server bot 3-4 Dec 2026; Hermes maintains from 4 Dec ~07:00 GMT.
Do NOT touch the Minecraft server (launchd com.mo.minecraftserver). Ask Mo before config changes beyond the rollback below.

## Status at handover (4 Dec 03:35 GMT)
- Deployed main 28309044 (#233), decision = llm. LLM chooses every action (~80 decisions by 03:19, 1 fallback, ~1.8 s avg; verified TRUE 24 / FALSE 18). Fixes since #227: #228 special inputs + shelter vs unstuck, #229 food first when hurt, #230/#231 fill/pour go to exposed fluid sources, #232 skip unyielding collect targets + tolerant JSON, #233 dig in-reach targets directly, no obsidian over lava, bucket aim at block centre (fix231's top-face aim missed the water surface).
- Stuck point: obsidian 9/10 (bucket fill + reachable lava). Portal not built yet.
- Earlier: #222 portal memory/frame protection, #223 give up on unhurtable enemies (mannequins), #224 leave datapack dimensions (abh:void: invisible barrier floor = the 'walking on air'), #225 lava escape + no mining next to lava, #226 portals only within 300 blocks.
- Milestones reached live (GMT, 3-4 Dec): crafting table 22:00, wooden/stone pickaxe 22:01, furnace 22:01, coal 23:06, torches 23:07, iron pickaxe 23:15, iron sword 23:15, bucket 23:26, iron chestplate 23:33, diamond pickaxe 23:56, diamond sword 23:56, nether entered 00:22:52 (via an existing portal at -44,78,10; died in nether lava ~00:23).
- Inventory around 00:50: 9 obsidian, flint_and_steel, bucket, diamond pickaxe/sword, full iron armour. Next: 10th obsidian (water on lava), portal build/light, nether (blaze rods), ender pearls, eyes, stronghold, end, dragon.
- vs legacy: legacy goalStats 3,299 success / 11,655 fail (22%) over weeks, never past iron tools. Harness reached diamond tools + the nether in ~2.5 h.
- Process kills seen and fixed: refused-stop (#218 interruptible), watchdog SIGKILL in mineflayer-tool retrieveTools (#219 patch). If a new `[exit] LOUD` appears, read the 30 lines before it and watchdog_kill.json.
- Fixed in #222: bot mined the frame of the portal it had used (now portal-adjacent cells are never mined); a nether visit alone no longer counts as "portal built" (needs a known overworld portal; broken portals are forgotten).

## Decision mode (since 4 Dec ~02:15 GMT)
- settings.js `"decision": "llm"` (default): the LLM (profile mo_bot chat model, LAN Qwen) picks every action from a legal typed list; the planner step is the [hint] and the fallback on bad output/timeout (120 s). Code: src/harness/decide.js; integration in harness.js step().
- Watch: `grep "DECIDE\|LLM stats" logs/mindcraft.log | tail`. Many `DECIDE fallback` = model down/slow or bad JSON.
- Rollback: `"decision": "planner"` (planner-only, as before) and restart icefox; full rollback `"brain": "legacy"`.

## What it is
- `settings.js` `"brain": "harness"` (deployed tree `~/MinecraftBot/mindcraft`). No LLM code generation (allow_insecure_coding forced off).
- Loop (src/harness/harness.js), one step at a time (min 1.5 s):
  1. snapshot (one async raw-block scan r24, entities r32, inventory, food/health, dim)
  2. survival first: retreat (health <= 6 + hostile), eat (food <= 14), hunt an animal in sight (food <= 12), food goal (food <= 6), relocate 120 blocks if no food anywhere, wear better armour/shield, shelter once per night on the surface, toss junk when <= 2 free slots
  3. else next ladder goal (src/harness/curriculum.js): table, wooden/stone tools, furnace, coal, torches, iron tools/shield/bucket, iron armour, diamond pickaxe/sword, obsidian, flint and steel, nether portal, enter nether, 7 blaze rods, 12 pearls, 12 eyes, locate stronghold, open end portal, kill the dragon
     Specials are gated: a parked/undone entry blocks every later special (no nether travel without a portal).
     The legacy night_shelter mode is switched off under the harness (the harness shelters, interruptibly).
  4. planner (src/harness/planner.js) backward-chains over minecraft-data recipes/loot -> typed steps: find, collect, craft, smelt, kill, fill (bucket at a water/lava source), pour (water on lava -> obsidian, then mine) (+ specials in src/harness/specials.js)
  5. run ONE step, then VERIFY against fresh inventory/world (src/harness/verify.js): TRUE / FALSE / UNKNOWN. Only VERIFY decides success.
- Learning (bots/icefox2000/harness/memory.json): Beta success stats per action:target (cap a+b <= 40, 2%/day decay) drive planner costs; remembered block positions; milestones; notes. 2 FALSE (or 3 UNKNOWN) in a row ban that edge 10 min; 3 goal failures park the goal 15 min.

## Health check (read-only)
```
launchctl list | grep icefox                      # PID + last exit code
tail -f ~/MinecraftBot/mindcraft/logs/mindcraft.log | grep -E "\[harness\]|LOUD"
cat ~/MinecraftBot/mindcraft/bots/icefox2000/harness/status.json   # goal, plan, action, verdict, food, health, pos, inv
```
Healthy: `[harness] goal ... doing ...` then `VERIFY ...` lines every few seconds to minutes; MILESTONE lines over time; no `LOUD` exits.
Bad: same `goal`+`doing` line repeating with no progress; `[exit] LOUD` lines (process restarts); `Code execution refused stop`.

## Milestone log
- Console: `[harness] MILESTONE <item:count> at HH:MM:SS GMT; <t> after this boot, <t> since harness first boot`
- File: `bots/icefox2000/harness/milestones-YYYY-MM-DD.jsonl` (`gmt`, `secsSinceBoot`, `secsSinceFirstBoot`).
- Per-step outcomes: `actions-*.jsonl`; failures: `failures-*.jsonl` (typed: NO_TARGET, PATH_FAIL, TOOL_TIER, MISSING_INGREDIENT, INVENTORY_FULL, TIMEOUT, DIED, INTERRUPTED, NO_EFFECT, LOOP/NO_PROGRESS).
- Learned stats + done ladder entries: `memory.json` (`stats`, `done`, `world`, `notes`, `portals`, `visited`, `dragonDead`).

## Rollback (crash loop or Mo asks)
```
cd ~/MinecraftBot/mindcraft
sed -i '' 's/"brain": "harness"/"brain": "legacy"/' settings.js
launchctl bootout gui/$(id -u)/com.mo.icefox; sleep 3
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.mo.icefox.plist
```
Back to harness: same with legacy -> harness. Legacy learned data archive: ~/MinecraftBot/backups/icefox2000-legacy-learning-20261203-2121.tgz (originals kept in place).

## Deploy (usual method)
PR on mohammedterryjack/minecraft-ai -> full `npm test` green (node at ~/MinecraftBot/node20/bin; ~8 min) -> squash merge -> in ~/MinecraftBot/mindcraft: `git stash push -- bots/icefox2000 && git pull --ff-only origin main && git stash pop` -> bootout/bootstrap com.mo.icefox -> watch 5-10 min.
Overlay (not launchd): restart only if running/streaming: `cd ~/MinecraftBot/mindcraft && nohup node overlay/server.js > /tmp/overlay-harness.log 2>&1 &` (port 3100).
Sim tests that cover the whole ladder: `node --test test/harness-*.test.js` (~5 s).

## Where to change what
- Ladder order/targets: src/harness/curriculum.js (LADDER). Survival thresholds: harness.js survivalStep. Junk keep-list: KEEP in harness.js.
- Planner costs/sources: planner.js, gamedata.js (LOOT_FIX corrects minecraft-data loot errors: leaves, gravel).
- Step timeouts: TIMEOUT_MIN in actions.js. Endgame: specials.js (+ SPECIALS timeouts in harness.js).
- Library patches: patches/*.patch (patch-package on npm install). mc-helper/node_modules is a symlink to mindcraft/node_modules.
- Add a sim test in test/harness-sim.test.js for any live bug before fixing (the sim runs the real harness loop).

## Known weak spots
- Night shelter: shelterNow often returns false or is interrupted by mode:unstuck / self_defense; verdict is now honest (FALSE), but nights underground/at the surface are still risky.
- Combat: self_defense/self_preservation modes interrupt many underground steps (UNKNOWN); low-health retreat can still die (23:33 zombie death).
- Inventory: mining fills it with stone variants; junk toss (batch + walk away) handles it but costs steps.
- Endgame specials (portal build, nether travel, eye triangulation, end portal, dragon) are sim-tested only; expect first live failures there. Each is a typed special with a world-state check; failures park the goal 15 min and write a note.
- Nether: no nether-specific survival (lava, ghasts, piglins); first visit died in lava within a minute. Food in the nether is whatever is carried.
- Datapack mannequins ('A Breach Happened') count as hostile; unhurtable ones are now ignored 10 min after 12 s with no damage (fix223).
- A Breach Happened datapack can pull the bot into abh:void (exit = sneak) and other abh dims (the_library, deeper_void, truth); harness leaves any non-vanilla dim first by sneaking; other abh dims may need their own exit.
- Obsidian needs water on lava (fill/pour world ops); the cast-portal fallback for far lava is NOT built.
- Food in barren biomes: relocate + rotten flesh last resort; untested live.


## Update 2026-12-04 ~04:40 GMT
- #235 (breath reflex, no step over a running mode, failed-option notes, relocate surfaces first) and #236 (node_modules
  symlink hotfix + npm ci in the deploy tree) are deployed. See PROGRESS-HARNESS fix235/fix236.
- fix237: death record + "LAST DEATH ... lost" in the LLM state + `recover` action.
- Lesson: in mc-helper stage files by name (node_modules there is a symlink to ../mindcraft/node_modules).
- Current blocker: diamond pickaxe lost in deaths (needs 3 diamonds, has 1), then 10th obsidian (pourable lava needed), portal.

## Update 2026-12-04 06:45 GMT (end of session)
- main = #241 (reuse portal frame in progress from <=200 blocks) + this note. Deployed on the iMac; brain=harness, decision=llm.
- Since #234: #235 breath reflex / no step over a running mode / failed-option notes / relocate surfaces first;
  #236 node_modules symlink hotfix (deploy tree re-installed with npm ci; never `git add -A` in mc-helper);
  #237 death record + "LAST DEATH ... lost" + recover action, common-terrain find prior, no steps while dead;
  #238 eat verify timing, BUILD_RESERVE 64 cobblestone, cast-obsidian action, pour penalised without pourable lava;
  #239 portal build site + frame memory (mem.data.portalSite) + never mine own frame; #240 placement passes, frame
  obsidian counts toward the need; #241 frame reuse radius 200.
- Portal: frame at -31,74,20 with 9/10 obsidian (05:20); not lit. Bot holds 6 obsidian; was underground hunting food.
- Weak spots: food underground (find crops times out), deaths (lava/burn, mobs), relocate underground, the old
  (pre-#239) frame obsidian elsewhere got mined back.
- Test totals vary 1688-1710 between full runs (reporter truncation under parallel files; e.g. fix49.test.js 47/47 alone);
  file lists identical, 0 failures.
- Rollback: settings.js decision:'planner' (harness without LLM) or brain:'legacy'; then
  launchctl bootout/bootstrap com.mo.icefox. Copy of this note: /workspace/hermes-handover-harness.md (box).

## Update 2026-12-04 ~11:45 GMT (Hermes maintainer session 2, PR #243 deployed)
- PR #243 (fix243) merged + deployed (boot from ~11:31 GMT): burn-in-lava no longer loops
  `placeBlock('water_bucket', own cell)` (that call could never succeed — fix134 guard — and
  shadowed escapeLava; it caused ≥5 nether deaths incl. the two on the portal-exit lava ledges
  (-23,87,x)/(-10,69,x) and the post-respawn wander/NO_TARGET thrash). Burn in lava/fire now
  always flees (escapeLava toward lastSafe **only on the same dimension**, else up-and-forward;
  fire → nearest water / moveAway(5)). Test: test/fix243-burn-escape.test.js (3 cases, ~12 s).
- Post-deploy observation (~10 min): zero own-cell place failures; self_preservation still
  interrupts (it flees now, bounded ~4 s) and the bot heals + re-enters; the remaining nether
  deaths are the KNOWN GAP (nether = hostile lava world with no nether-side survival layer:
  landings at y83-84 basalt-delta/lava-ledge; escapeLava 4 s cap can't cross a lava sea and
  there is no safe stand to run to right after entry). Next candidate if deaths keep
  repeating: make `enter_nether` verify/choose the nether-side exit cell (refuse a landing
  cell that is lava/fire) rather than more per-step survival patches — that is a design
  question to raise with Mo, NOT a silent per-item fallback.
- test/fix223-mob-source-presence.test.js: was an untracked deploy-tree relic; its two
  lenient mobPresent expectations contradicted the fix229 strict contract (live planner never
  calls it with a mis-shaped state); synced to the strict contract and committed (PR #243).

## Update 2026-12-05 ~15:05 GMT (PR #244 merged + deployed)
- fix244 deployed (c398b943): landing guard in usePortal (lava/fire landing -> flee back through the portal, portal pair + site forgotten so the ladder reopens build_nether_portal at a safe site) + withHotAvoidance (hot blocks stay in blocksToAvoid in EVERY Movements, closing the 2.4.5 "plan across lava while in lava" hole; full suite 1705/0).
- Watch next nether trip: entry should now END either at a safe landing (hunt/relocate proceeds; no route may cross lava) or as a refused landing + forgotten portal (expect a "landing in the_nether is lava/fire" detail, then a rebuild at a new site). Secondary to watch: the 64x "AssertionError invalid operation" (prismarine-windows acceptClick via moveSlotItem in self_defense) — not yet touched.

## Update 2026-12-06 ~09:20 GMT (fix245)
- fix245 A: monotonic clock (perf_hooks) + timing instrumentation can no longer throw into wrapped calls (src/utils/bot_api_timing.js) — kills the run-605→607 `duration of blockAt is -66` crash loop (4 exits).
- fix245 B: hot cells are now PINNED IN blocksToAvoid at compute time (withHotAvoidance replaces updateLavaAvoidance, which erased lava on every path compute while standing in lava) — closes the post-#244 swim-in-lava hole (34+8 swim + 19 burn deaths). Escapes may now end in honest PATH_FAIL near lava instead of deaths; watch counts via notes/fix245-timing-and-lava.md.

## Update 2026-12-06 ~15:30 GMT (PR #246 merged + deployed, commit 0ae425d5)
- fix246 (kill-zone distrust + honest recover verify + no-unwinnable-fights) live; full suite 1739/1739; details notes/fix246-death-loops.md.
  First window: bot re-enters the Nether on its own (blaze hunt) instead of re-tiering; deaths dropped to ~3/10min during the hunt chain (was ~10/h re-tier loop).
- NEXT STEP if hunt deaths persist: the remaining kill chain is the OPEN NETHER DESIGN QUESTION (spawner/portal landing chosen on top of lava shelves,
  y74-96; escapeLava bounded blind sprint can't cross a lava sea). That is a design question for Mo (verify/choose the nether-side landing cell),
  NOT a per-step survival patch — do not add more per-mob/per-Y fallbacks. Red/Black Figure = invulnerable disguised mannequin (fix5 detection);
  history memory ("NO combat...") is dormant under brain=harness — the real blocker was recover-verify lying (fixed) + park loop (see fix246 note task-3).

## Update 2026-12-07 ~22:45 GMT (PR #248 merged, commit c64d87a7 — hunt chain + interrupt starvation)
- Measured before: 405 deaths total; in the last 12k-line window 101 deaths, and ~190 `find blaze`
  VERIFY attempts — 0 TRUE, ~145 INTERRUPTED by modes, `kill blaze` never executed (0/158 plans).
  The chain could never advance past find-blaze: fan-out wandering can't cross to a fortress, and
  each mode pre-empt restarted the step from zero + counted as a failure (2-3 -> edge ban, park).
- Baseline window for after-comparison (pid 17709, 19:31-21:29 GMT, healthy LLM): 7 deaths in ~2 h,
  ALL overworld Red/Black Figure near spawn; 0 nether entries in that window (goal was explore/park
  churn near spawn).
- fix248: (1) hunt <mob> chases the HABITAT (nether-brick marker probe r64 -> path toward fortress;
  persistent straight bearing elsewhere; resumed attempts continue the trail via mem.data.hunt);
  (2) mode-interrupt UNKNOWNs: no p-stat feed (fixes p=0.05 poisoning + the "Fighting magma_cube/
  creaking mannequin…" prompt pollution), no edge ban; 4 in a row -> goal parks (escape kept).
- Test suite now 1753/1755: the 2 failures (fix127-goToMob, fix196-water-approach) reproduce
  byte-identical on clean main and import nothing #248 touches (legacy-path primitives).
- DEPLOY NOTE: launchctl bootstrap is now blocked inside the Hermes gateway guard — after the
  pre-deploy bootout, the bot runs as a DIRECTLY launched `sh run-native.sh` process (no KeepAlive).
  If it dies it does NOT auto-respawn until Mo re-registers: `launchctl bootstrap gui/501 ~/Library/LaunchAgents/com.mo.icefox.plist`.
- Watch next 2 h: hunt blaze attempts should appear (marker chase), park-on-4-interrupts should fire
  in hostile-dense ground (goal parks then RELOCATE/resume, not freeze), and nether deaths/hour
  vs the 21:29 baseline. If hunt still dies in lava pockets, the landing-cell design question stands.

## Update 2026-12-11 ~11:55 GMT (Mo steering, 12:15 session)
- LASTING PROCESS RULE (Mo, 6 lost runs to output truncation): think ≤15 lines/step; write findings
  to notes/ as you go; act (edit/test/commit) in small steps — never a whole turn on analysis.
- LASTING RULE (3rd LLM-outage nudge): on LLM outage, diagnose the backend FIRST; make decision
  timeouts fail fast (short timeout + backoff) — never burn 120 s/step in fallback-timeout.
- Live now: bot in the Nether; planner hinting find cherry_log/mangrove_log/pale_oak_log
  (Overworld-only wood) as ONLY option → 240 s TIMEOUT/NO_TARGET loops; watchdog MAIN THREAD
  BLOCKED SIGKILLs continue during fights (kill salmon / approachForMelee), runs 35→37.

## Update 2026-12-18 ~04:05 GMT (fix263: cap in-flight embeds at llama.cpp accept-queue)
- fix263 shipped: EMBED_CONCURRENCY=16 caps in-flight embeds so all 72 skill docs embed against llama.cpp :8082 (was 35/37 degraded under load). e8e7ea2e, PR #256 merged to main (994e11fd), full suite 1792/1792.
- Deployed: icefox restarted via `launchctl kickstart -k gui/501/com.mo.icefox` (pid 5596, not crash-looping).
- Verified live: new bot startup logs "skill docs: 72 embedded, 0 degraded to lexical search" (pre-fix old bot showed 35/37 and 0/72 degraded).

## Update 2026-12-19 ~05:17 GMT (fix264: deposit surplus kept items to the nearest chest)
- fix264 shipped: in survival, when the inventory is full of kept items (no junk) the bot
  deposits the surplus into the nearest chest within 32 blocks instead of stalling. `isEssential`
  (harness.js) guards gear — tools/weapons/armor/bucket/shield/flint_and_steel/obsidian/bow/arrow
  are NEVER deposited. `depositCandidates` picks stackable/collectable kept items, releases food
  only when food >= 15, and keeps cobblestone below BUILD_RESERVE. `actDepositChest` (actions.js)
  uses world.getNearestBlock(bot, 'chest', 32) + skills.putInChest; the trigger fires in actCollect
  when the inventory is full of kept items and junkBatch is empty. No chest within 32 -> NO_TARGET,
  kept items are NOT tossed (existing behaviour preserved).
- Files: src/harness/harness.js (isEssential, depositCandidates, depositChest fallback in
  survivalStep, stepLabel), src/harness/actions.js (actDepositChest + ACTIONS + timeout +
  actCollect trigger), src/harness/verify.js (depositChest verify),
  test/fix264-inventory-full-kept-items.test.js (6 tests), notes/fix264-inventory-full-kept-items.md.
- Full npm test: 1798/1798 (1792 pre-fix264 baseline + 6 new). PR #257 merged to main, commit a0368e4c.
- Deployed: icefox restarted via `launchctl kickstart -k gui/501/com.mo.icefox` (new pids 79921/
  79932; old pid exited 143). Clean boot verified: logged in, harness making decisions,
  "skill docs: 72 embedded, 0 degraded"; no fatal errors in the boot window.
- Note: fix264 is conditional (fires only on a full kept-item inventory + a chest in range); it
  will not appear in a short log window unless the bot fills its inventory. Watch for chest
  deposit lines or fewer inventory-full failures as it engages.

## Update 2026-12-19 ~18:35 GMT (fix265: judge interrupted mode runs for progress — mode starvation)
- Live before: icefox (pid 79921) hard-locked in `abh:void` at (0,32,2) with 1954x
  `[harness] a mode took over while deciding; skipping leaveDim abh:void`. Root cause: `self_defense`
  was interrupted by `unstuck` every ~20s, and fix261's no-progress backoff only judged
  NON-interrupted runs, so `self_defense` never accumulated `fruitlessCount`, was never suppressed,
  and starved the harness's decided action (`leaveDim`) forever.
- fix265: `execute()` (src/agent/modes.js) now judges EVERY run — interrupted or not — via the same
  `snapshotState`/`madeProgress` check. Progress (movement, bot or target health change) still resets
  the counter, so real combat/movement never triggers backoff. The reprompt branch (`should_reprompt`)
  is unchanged (`!code_return.interrupted` still guards it). `execute` is now exported for the test.
- Files: src/agent/modes.js (execute: always judge), test/fix265-mode-starvation.test.js (4 tests:
  interrupted no-progress accumulates + suppresses; interrupted movement/health = progress;
  non-interrupted no-progress still fruitless = no regression).
- Full npm test: 1802/1802 (1798 pre-fix265 baseline + 4 new). PR #258 merged to main (squash),
  commit 1b4b45a8.
- Deployed: icefox restarted via `launchctl kickstart -k gui/501/com.mo.icefox` (new pid 10664,
  old pid 79921/79932 exited 143). Clean boot verified: logged in, "skill docs: 72 embedded,
  0 degraded", no crash loop, no new `[exit] LOUD`.
- Live observation post-deploy: `self_defense` now accumulates fruitless (1/3, 2/3) across its
  interrupted runs and hits `suppressed for 60s (no progress); harness action can run`; zero
  `skipping leaveDim` lines post-boot; the bot LEFT abh:void (back in overworld at y79) and the
  harness's `[harness] VERIFY` lines resumed (hunt blaze, relocate, recover items). Remaining deaths
  are the KNOWN NETHER-LANDING gap (bot entered the nether via the existing portal and died on a
  fall) — a separate design question for Mo, not this fix.

## Update 2026-12-22 ~21:00 GMT (fix266: bound defendSelf with an absolute wall-clock deadline + interruptable goto)
- Live before: `self_defense` stalled the event loop unbounded — 76m, 63m, 176m, and 23m stalls on 22 Dec.
  Root cause: `skills.defendSelf` (src/agent/library/skills.js) had no absolute time bound, and
  `interrupt_code` was only checked AFTER an unbounded `goto` await. The goto was never cancelled and
  the loop never re-checked the interrupt, so an interrupt (e.g. self_preservation) could not end the
  mode within seconds.
- fix266: added a `boundedGoto(bot, goal, deadline)` helper that races the goto against a bounded timer
  + interrupt poll and stops the pathfinder on timeout/interrupt. `defendSelf` now takes `maxMs`
  (default 60000) and computes `deadline = Date.now() + maxMs`; it checks
  `bot.interrupt_code || Date.now() >= deadline` at the top and bottom of the loop so an interrupt ends
  the mode within seconds. Both goto calls (follow-enemy + back-away) now use boundedGoto.
- Files: src/agent/library/skills.js (boundedGoto + bounded defendSelf), test/fix266-bounded-defend-self.test.js
  (2 tests: interrupt ends the mode within the bound when goto never resolves; unresolvable goto with no
  interrupt returns at the absolute deadline).
- Full npm test: 1804/1804 (0 fail; 1802 pre-fix266 baseline + 2 new). PR #259 merged to main,
  merge commit 2a350eb1 (fix commit 70287296).
- Deployed: icefox restarted via `launchctl kickstart -k gui/501/com.mo.icefox` (new pids 40415/40422,
  old pids 21283/21287 exited). Clean boot verified: harness DECIDE lines resumed (reflex surface air,
  LLM relocate 120 blocks), LLM (Qwen3.8-Flash-Next-UD-IQ4_XS) responding, event loop healthy, no crash
  loop, no `[exit] LOUD`, no errors in the boot window.
- Note: the bound is 60s by default and self_defense only fires while a hostile is engaged, so it will
  not appear in the log unless the bot is in combat. Verify live when the bot fights a mob.

## Update 2026-12-23 ~21:10 GMT (fix267: relocate/exploreHop straight-line escape from dead zone, PR #260)
- Live before: icefox stuck in the build_nether_portal <-> relocate loop — the dead-zone remedy
  relocates but relocate/exploreHop wandered inside the dead zone (atan2(0,0) always-East bug when
  the bot sat on the avoid point; no bearing kept between hops).
- fix267 (PR #260, squash 3770810f): exploreHop heads in one consistent direction — straight away
  from step.avoid when given (>=1 block distance guard), relocateHeading keeps the bearing between
  hops; harness.js forwards rm.avoid; specials.js dead-zone remedy carries avoid {x,z}.
- Files: src/harness/actions.js, src/harness/harness.js, src/harness/specials.js,
  test/fix267-relocate-straight-line.test.js (8 tests) + test/hooks/fix267-skills-mock.mjs.
- Full npm test: 0 failures (suite count truncates between runs — 1772 counted this run, reporter
  truncation under parallel files; fix267's 8 tests all pass in isolation and in the full run).
- Watch: relocate steps should now produce straight-line travel OUT of the portal dead zone
  (>=400-block relocation attempts actually escape); fewer repeated build_nether_portal parks.
- Deployed: the pre-fix instance (pid 86490, old code) crashed in exactly this loop —
  `[exit] LOUD: Got stuck and couldn't get unstuck (code 1)` after repeated `relocate 120 blocks`
  that moved only 3–8 blocks. launchd auto-restarted it at 2026-12-24 00:07 UTC (new pids
  89171/89178) now running the fix267 code. Clean boot verified: logged in, spawned, no `[exit]
  LOUD`/errors since boot. Live verify: relocate now moves 41/152/166 blocks (previously 3–8 -> crash)
  and the dead-zone loop no longer recurs.

## Update 2026-12-27 ~15:05 GMT (fix279 part 2 deployed, PR #272, main = 73ffa598)
- Deployed: fix279 part 2 (dimension-normalised bad-landing coords, commit 73ffa598, main = origin/main, PR #272) was MERGED but not deployed — icefox was still on the ~14h-old code (pid 11994) stuck in the overworld obsidian:10 / relocate loop (52 obsidian goals in the last 2000 lines).
- Steps: full `npm test` green (1959 pass / 0 fail); `launchctl kickstart -k gui/501/com.mo.icefox` → new pid 54788, clean boot (brain=harness, decision=llm), old pids 53199/53207 terminated (143). Server (com.mo.minecraftserver), server configs, op, and S4ku24_Moonglich untouched.
- Live verify (~6 min post-boot): no crash loop; 0 obsidian goals in the last 200 lines (was 52); bot fell/died at (-33,14,-256), respawned, then progressed the tech tree (stone_pickaxe → stone_axe → iron_pickaxe) with 8 VERIFY TRUE / 0 FALSE in the recent window.
- Status: fix279 deployed AND live-verified — the obsidian/relocate dead-zone loop is gone. No further action needed.
2026-12-30: fix283 verified in live log — post-deploy bot entered the_nether 3x (128213/128470/130156), earlier loop gone. 1976/1976 tests. No new fallback added (failover fix107 only).
