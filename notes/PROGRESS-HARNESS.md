# Harness build progress (started 2026-12-03 21:15 GMT)
Plan: notes/HARNESS-PLAN-20261203.md. Branch harness-p1 (from origin/main 46382acf).
- 21:15 wiring found: agent.js constructs Voyager, update() calls voyager.update(); harness will replace via settings.brain.
- 21:20 gamedata.js + planner.js written; planner smoke OK (wood->iron->diamond->eyes)
- 21:21 memory/curriculum/actions/verify/harness.js written
- 21:22 legacy data archived: ~/MinecraftBot/backups/icefox2000-legacy-learning-20261203-2121.tgz (66 MB, 7103 entries = 7103 files, verified); originals kept. Harness tests 15/15; full npm test running
- 21:24 PR #211 opened (harness-p1 c060c73f); mock smoke of Harness.step OK; waiting full npm test
- 21:28 merged #211 (84f7a679, tests 1625/1625); deployed (prev 46382acf); icefox restarted
- 21:30 LIVE: 21:28 deploy crash-looped (3 exits: [bot-api] duration store not attached, Voyager used to attach it). Rolled back 21:30 (deployed settings.js brain=legacy, local edit). Fix on branch harness-p1b + boot test; full suite running
- 21:39 merged #212 (34dd2078, 1641/1641); redeployed brain=harness
- 21:43 LIVE 21:39-21:45: harness booted, chose food goal (food 8) -> find cow; planner stationNear/present findBlock scans stalled event loop 21 s (watchdog 30 s). Rolled back to legacy 21:45 (local settings edit) to fix perception caching.
- 21:46 branch harness-p1c: perception scan (raw state ids, async) + food policy; suite running
- 21:54 merged #213 (cac12ede, 1634/1634); redeployed brain=harness
- 21:54 LIVE harness (cac12ede) up, no crash/stall since. Seen: night shelter (shelterNow false), crafting_table goal planned
  "collect crafting_table/planks" from village builds -> interrupted by mode:unstuck (UNKNOWN, not counted -> looped);
  find spruce_log 4 hops 37 s NO_TARGET. Food 7, pos ~(90,63,58).
- 21:58 branch harness-p1d (pushed): crafted blocks never sources; UNKNOWN counts toward loop-break (3x) but not stats;
  find accepts any log / deepslate ore; interruptedBy logged. harness tests 19/19; full suite running (/tmp/harness-fulltest4.log).
NEXT: merge p1d -> deploy -> watch wood->table->pickaxe->cobble. Then P2 (smelt/food/shelter tune), P3 iron+learning, P4 overlay.
RESUME: cd ~/MinecraftBot/mc-helper; deploy = PR via cursor-github, pull in ~/MinecraftBot/mindcraft (git checkout -- settings.js first if brain was flipped), bootout/bootstrap com.mo.icefox.
- 22:06 LIVE MILESTONES (cac12ede, GMT): crafting_table 22:00:02, wooden_pickaxe 22:01:14, stone_pickaxe 22:01:16, stone_sword 22:01:16, furnace 22:01:19 (cobblestone already held; logs: collect oak_log x3 66 s). coal collect PATH_FAIL/NO_EFFECT. Merged #214 (0c790675, 1629/1629), redeployed.
- 22:09 live 22:06-22:08: food 6, hunting pig/sheep/chicken from y 27 underground (had dug for coal), explore hops cut by fresh movement bounds (stall 738 ms > 674 ms); collect coal failed 'no free slot'. Branch harness-p2a: timing seed from legacy progress, keep-list junk tossing (<=2 free), surface before hunting, more foods, status inv. Suite running.
- 22:10 Mo t642u: build ALL phases first, sim-test, deploy only at end; icefox stays on deployed 0c790675 meanwhile. Branch harness-p2a holds P2a + overlay panel (unmerged).

## 2026-12-03 22:18 GMT — P3/P4 built (branch harness-p2a, 5f491509 + polish)
- Endgame ladder: obsidian 10, flint_and_steel -> build_nether_portal -> enter_nether -> blaze_rod 7 (nether) -> ender_pearl 12 -> ender_eye 12 -> locate_stronghold -> activate_end_portal -> kill_ender_dragon (win).
- specials.js: portal build+light, usePortal (records portals/visited per dim), eye triangulation, end-portal fill/enter (returns to remembered frame), dragon fight (crystals then perch).
- Dimension routing travelSpecial(): overworld is hub; travel verified by dimension reached.
- Chance drops from blockLoot (gravel->flint 1/3): planner cost /chance, collect digs ceil(n/p)+1.
- Shelter verdict now real (shelterNow result + health). find is dimension-aware; explore hops grow 40..100.
- Harness made injectable (opts.actions/inventoryOf/scan/specials) -> test/harness-sim.test.js: full ladder from empty inventory to dragon in sim, ban/switch species, hunt+eat, toss junk, routing. Harness tests 32/32.
- Next: full npm test, PR+merge, deploy, live watch.

## 2026-12-03 22:52 GMT — deployed
- #215 (f0d34406) merged + deployed 22:34: P2a + P3/P4 endgame + sim tests + overlay panel. Full suite 1654/0.
- Live 22:35: find-loop spin (find deepslate_coal_ore TRUE via coal_ore family, ~30 steps/s). Root cause fixed in #216 (0a4dee02, suite 1618/0): exact ore find, no-progress find ban, planner skips banned finds, INVENTORY_FULL -> toss, 1.5 s min step. Deployed 22:46; no spin; find now real (98 s explore, FALSE NO_TARGET -> ban path).
- Overlay restarted from deployed tree 22:51 (PID 48430, log /tmp/overlay-harness.log).
- Known: find:deepslate_coal_ore stat inflated by the loop (self-corrects via ban); inventory full of legacy junk (tossed at <=2 free).

## 2026-12-03 23:00 GMT — live-test round 1 (branch harness-fix217)
- Seen live 22:50-22:55: toss/pickup loop (toss 8 dirt / 5 diorite at feet, re-collected; stats tossJunk:dirt 18:1), find:deepslate_coal_ore a=5295 from the 22:35 loop, "collect 1 stick from cherry_leaves" (minecraft-data lists leaves->stick at chance 1).
- Fixes: batch toss to >=6 free + walk 10 blocks away + pickupUseful (junk stays on floor); toss verified after walk-away; evidence cap a+b<=40 (applied on load too); leaves loot corrected, <10% drops never sources; food: rotten_flesh last resort, relocate 120 blocks when no food plan at food<=6 (every 3 min); milestone log line with GMT clock + time since this boot/first boot.
- Deploy step: reset inflated entries with ~/MinecraftBot/backups/reset-loop-stats.py (backs up memory.json) while icefox is booted out.

## 2026-12-03 23:30 GMT — live-test round 1 results
- #217 (61590b5e) deployed 23:04 with loop-stat reset (backup memory.json.bak-*). Toss loop gone (batch toss + walk away).
- Milestones (GMT): coal:8 23:06:40, torch:8 23:06:57, iron_pickaxe 23:15:48, iron_sword 23:15:51; shield + bucket done; now on iron armour (chestplate, smelting 8 ingots 23:29).
- Two process kills 23:07, 23:13: "Code execution refused stop after 10 seconds" (collectBlock ignoring a mode interrupt). Fixed in #218 (b7920ad2, suite 1668/0): interruptible() stops path/dig/controls and abandons after 4 s grace. Also: no ingot->nugget->ingot cycles; minecraft-data silk/no-silk dropChance renormalised (coal_ore 0.5 -> 1, was mining 16 ores for 8 coal); gravel flint 10%; collect targets the planned block; first-boot clock from earliest milestone.
- #218 deployed 23:24; 5 min clean (no kill, iron collected 6, smelting).
- Open: shelterNow returns false at night (interrupted by unstuck/self_defense); self_preservation/self_defense interrupts many steps underground.

## 2026-12-04 00:01 GMT — #219 deployed
- #219 (a0a7a7b3, suite 1677/0) deployed 23:55: auto-wear armour/shield (chestplate, leggings, boots, shield worn on boot), materials stay done, no-harvest-tool fail-fast, mineflayer-tool no-chest patch (23:37 watchdog kill), bounded helper moves, Hermes handover note.
- Milestones: diamond_pickaxe 23:56:01 GMT, diamond_sword 23:56:05 GMT (2h01m since first harness boot). Next goal obsidian:10: find obsidian FALSE NO_TARGET (natural obsidian rare) -> next fix: make obsidian from lava + water bucket.

## 2026-12-04 00:25 GMT — #220 deployed, fix221 in progress
- #220 (a986f20c, 1684/0) deployed 00:12: world ops fill/pour (obsidian from water on lava). Live: fill FALSE (died / no water source within 5), then find obsidian TRUE, collecting.
- 00:11 refused-stop kill inside legacy mode:night_shelter (shelterNow ignores interrupts) -> fix221 turns that mode off under the harness.
- obsidian parked -> ladder skipped to special:enter_nether ("no nether_portal known") -> fix221 gates specials behind every earlier entry.

## 2026-12-04 00:38 GMT — #221 deployed 00:32
- Gate + night_shelter mode off live; no kills since. obsidian 6/10 (natural obsidian found at -43,77,10; ~90 s per collect step, unstuck interrupts).
- fix222 (pending): shelter verdict TRUE only on "shelterNow -> true" (an abandoned shelter was TRUE).

## 2026-12-04 00:58 GMT — first nether visit + portal memory fixes (fix222)
- Live 00:22:52 GMT: special enter_nether TRUE ("entered the_nether") through an existing portal at -44,78,10; searched for blazes; died in the nether (-12,91,-2) ~00:23, respawned overworld.
- 00:32: harness then mined that portal's obsidian frame ("remembered obsidian at -43,77,10") -> portal gone; build_nether_portal counted done because the nether was visited -> enter_nether "no nether_portal known" loop.
- Fixes: obsidian/frame mining excludes cells next to portal blocks; usePortal records the portal it used as the way back and falls back to remembered nether_portal blocks, forgets a portal that is gone; build_nether_portal done only with a known overworld portal; best harvest tool held before digging; unstuck waits 90 s on harness dig steps; portal frame placed bottom-up and checked before lighting; no "surface" climb in nether/end; shelter verdict needs shelterNow -> true.

## 2026-12-04 01:05 GMT — fix223: stop fighting enemies we cannot hurt
- Live after #222 deploy: self_defense fought a datapack mannequin for ~21 s, unstuck interrupted, self_defense re-engaged — every harness step was interrupted in 0.1 s.
- Root cause: defendSelf only stops on kill/interrupt; an invulnerable/unreachable target never dies.
- Fix: defendSelf gives up on an enemy with no entityHurt for 12 s and mc.ignoreEnemy() hides it from isHostile for 10 min (all callers, incl. harness retreat).

## 2026-12-04 01:20 GMT — fix224: "walking on air" = datapack void dimension
- Mo saw icefox walking on air. Cause: the 'A Breach Happened' datapack moved it into dimension abh:void (noise default_block = minecraft:barrier, floor at y 32; barriers are invisible, so it looks like air in game and in Bot View). The datapack also sets adventure mode and interaction range -1e6 there, so nothing can be mined/placed: every find/collect failed and goals parked ("no route from abh:void").
- Not flight: no creative/fly ability, no fly kicks in the server log (only 2x "moved wrongly" 00:04 and 1x "moved too quickly" 00:39 GMT, normal corrections).
- Fix: survivalStep's first rule leaves any non-vanilla dimension (leaveDim step: sneak; abh:void/leave advancement = in abh:void + sneaking), verified by dimension change.

## 2026-12-04 01:50 GMT — fix225: lava deaths (generic)
- 3 deaths "tried to swim in lava" (3-4 Dec): two while mining obsidian at lava lakes, one in the nether at 00:23 GMT (magma cubes + knockback; self_preservation's moveAway(5) from inside lava found "no traversable route" and the bot burned at health 9 -> 0).
- Escape: self_preservation remembers the last safe standing cell (on solid non-hot ground, no lava/fire at feet/head) and, in lava without a water bucket, faces it and sprint-jump-swims for up to 4 s, then paths there. Replaces the random moveAway.
- Prevention: harness collect never mines a target with lava above or beside it (same rule as pathfinder dontCreateFlow, which only guarded path digging).
- Risk: obsidian made by pouring water may still have lava beside it and be skipped; the plan then re-pours or picks other obsidian.

## 2026-12-04 01:55 GMT — fix226: no 2,300-block portal treks; parked travel parks its goal; eat to regenerate
- Live 01:30-01:39: after leaving abh:void the bot was at -650,2290; enter_nether walked toward the remembered portal at -44,78,10 at night, health 4, and drowned. "parked 15 min" then retried at once, because the travel special is re-derived from blaze_rod each cycle.
- Fixes: remembered portals count (and are used) only within 300 blocks (PORTAL_REACH), otherwise build a new one; if the travel special is parked, the goal needing it is parked too; when health <= 12 and food < 18, eat (health regenerates only at food >= 18).

## 2026-12-04 01:50 GMT — harness decision = 'llm' (Mo: icefox must choose its own actions, like a human)
- New src/harness/decide.js. Each step: the harness still derives survival step / ladder goal / planner plan, but only as the [hint]. buildOptions lists up to 16 LEGAL typed actions (hint; eat best food; equip; night shelter; first planner step for each of the next 4 undone ladder items in this dimension; the next reachable special; collect a visible log; explore 120 blocks), each with expected effect and learned p.
- Prompt (<= 12k chars, fits 8192 tokens): state (dim, pos, time, health, food, slots), inventory, nearby blocks/mobs, dragon-ladder status, current goal + planner, last 5 results (verdict, chosen by llm/fallback), last 5 reflection notes, legal actions. Reply strict JSON {"id","reason"}.
- Invalid JSON / illegal id / error / 120 s timeout -> planner hint (logged as fallback). Verification unchanged (state-based).
- Log: `[harness] DECIDE llm|fallback <action> — <reason> (<ms> ms ...)`; every 10 decisions `[harness] LLM stats: ...`; decisions-*.jsonl; memory.json `llm` counters (chosen/fallback, latency, verified TRUE/FALSE by chooser).
- Overlay: Decision panel + feed line with chosen action and reason.
- Rollback to planner-only: settings.js "decision": "planner" + restart icefox. Full rollback: "brain": "legacy".

## 2026-12-04 02:00 GMT — #227 live; fix228: special inputs
- #227 deployed 01:55 GMT: first live LLM decision "shelter night — Night is dangerous with low health..." (2.9 s, = hint).
- fix228: obsidian:10 stayed "done" (consumable) with 9 held, so build_nether_portal failed "have 9" and parked. SPECIAL_NEEDS (portal: obsidian 10 + flint_and_steel; stronghold/end portal: ender_eye) re-open the missing input as the goal before the special; the LLM option list does the same.
- Also: unstuck treated the harness shelter step (waiting in place) as stuck and cut it every ~22 s (5x live 01:56-02:00); harness:shelter now gets the same 600 s as night_shelter.

## 2026-12-04 02:15 GMT — fix229: hurt with no food -> get food first
- Live 02:05: health 3.3, food 15, only raw kelp; health cannot regenerate below food 18, and the hint stayed on the ladder (obsidian). Now health <= 8 with no edible food -> hunt an animal in sight or the food goal; the LLM option list also offers the first step toward food whenever there is nothing to eat.

## 2026-12-04 02:20 GMT — fix230: fill/pour approach a fluid SOURCE
- Live 02:10: "fill bucket with water: NO_TARGET no water source within 5" 3x with water 2 m away: approachFluid walked to the nearest water block (flowing), and no source was within 5 of it. Now it walks to the nearest source block within 32 (metadata 0), falling back to the old scan/memory.

## 2026-12-04 02:45 GMT — #230 deployed 02:40; fix231: bucket fill only on exposed sources
- Live 02:35: LLM-chosen pour made obsidian (TRUE x2), then "fill bucket with water" failed 2x at a source covered by a block. Fill now tries exposed sources (air above) within 4.5 of the eyes, aiming at the top face, up to 4, and checks the bucket actually filled.
- LLM stats at 02:30: 60 decisions, 0 fallback, avg ~1.9 s; verified TRUE 22 / FALSE 11.

## 2026-12-04 02:55 GMT — fix232: skip collect targets that yield nothing; tolerate cut-off LLM JSON
- Live 02:45-02:52: LLM chose "collect 1 obsidian" (the hint) 4x; each ran 90-100 s on the same unreachable block and was cut by unstuck. actCollect now notes the block collectBlock goes for and, if the step gains nothing, excludes it for 10 min, so the next try goes elsewhere.
- One fallback at 02:46: the model's JSON was cut mid-reason. parseChoice now accepts a leading {"id": n, "reason": "... when n is legal.
- approachFluid prefers an exposed source (air above) as well (live 02:57: walked to a covered source, then 'no exposed water source in reach').

## 2026-12-04 03:20 GMT — fix233: dig in-reach targets directly; no obsidian over lava
- Live 03:00-03:12: collect obsidian ran 90 s x3 (collectBlock path search across a lava pool, "GoalChanged" when unstuck cut it); the obsidian was poured on lava with lava under it, so its drop would burn anyway.
- actCollect digs a target within reach (4.5) directly; collect targets with lava below are excluded too; pour only on lava sources with solid ground below.
- fill aimed at the top face filled nothing on 4 sources (live 03:18): back to aiming at the block centre, with a 150 ms pause after the look before using the bucket.

## 2026-12-04 03:40 GMT — #233 verified live; fix234: approach lava the pour step accepts
- #233 deployed 03:26: "fill bucket with water: TRUE ... filled water_bucket at (4, 62, 55)" (root cause of NO_EFFECT: fix231 aimed at y+1, above the water surface; the server's fluid raycast missed).
- Then pour failed "no open lava source within 5" x2: approachFluid walked to lava that pour's filter (open above, not lava below) rejected. Both now use pourable().

## fix235 (#235, deployed 03:58 GMT 4 Dec) — drowning root cause, LLM informedness
- Root cause: harness steps chosen during the 1-2 s LLM call started via runAction and interrupted mode:self_preservation
  while it was surfacing ("harness:fill bucket trying to interrupt mode:self_preservation", then drowned). step() now skips
  the chosen step if a mode took over while deciding.
- State has oxygen + headInWater (prompt: "air N/20 (HEAD UNDER WATER)"); survival reflex: head under water and air<16 ->
  surface (swim up, walk to nearest dry cell); surface/retreat are reflexes (no LLM call).
- LEGAL ACTIONS flag options that FAILED near here in the last 10 min with the reason (most of the 21 failed LLM choices were
  pour/fill retried after NO_TARGET); RECENT RESULTS include the detail.
- relocate from underground goes to the surface first (six relocates moved only 21-30 blocks at y 17-26).

## fix236 (#236, hotfix 04:05 GMT) — node_modules symlink incident
- #235 was committed with `git add -A` and included mc-helper's node_modules symlink (.gitignore "node_modules/" does not
  match a symlink). Pulling it deleted the deploy tree's real node_modules: icefox down ~03:58-04:18 (ERR_MODULE_NOT_FOUND yargs).
- Fix: untrack + ignore "node_modules"; `npm ci` in ~/MinecraftBot/mindcraft from the lockfile (gl's build needs `python`
  on PATH: wrapper /tmp/pyshim/python -> exec /usr/bin/python3). minecraft-data now 3.119.0 (26.1 OK).
- Rule: stage files by name in mc-helper; never `git add -A`.

## fix237 — deaths: what was lost, recover drops
- Ladder already reads tools/armour from the real inventory (only consumables/materials stay done); confirmed live: after
  losing the iron/diamond pickaxe the goal went back to iron_pickaxe.
- On death the harness records pos/dim/last-alive inventory (mem.data.lastDeath, lava flag). State gets `death`
  {ago, dist, lost, dropsLikely}; prompt line "LAST DEATH: ... lost: ...".
- New action `recover` (offered while drops likely survive: <280 s, not lava, same dim, <=160 blocks): walk back and pick up
  non-junk drops; verified by any inventory gain.

## fix238 — eat verify timing, cobblestone reserve, obsidian casting
- actEat waits up to 2 s for the food stat or item count to change before verification (live 04:41: consume -> true,
  verified NO_EFFECT 0.1 s later).
- BUILD_RESERVE = 64 cobblestone is never tossed (named constant; was an inline 64). The "churn" seen live is auto-pickup
  while digging through stone, not re-collecting the tossed pile (toss already walks away).
- New `cast` action + planner option for obsidian (deficit <= 3): dig a walled 1-deep hole 2-3 blocks away, empty a lava
  bucket into it, pour water on it, take the water back, mine. Works with any exposed lava (incl. over deep lava) and keeps
  the drop on solid floor. Needs water_bucket + lava_bucket (planner crafts a 2nd bucket from 3 iron and fills it at lava).
- Planner: pour costs +30 when no pourable lava (solid below, open top) is within 32 (state.pourableLava), so it picks
  cast/explore instead of failing pour 6x.

## fix239 — portal build site + no mining of own frame
- Live 04:55-04:59: with 11 obsidian, build_nether_portal placed 2-3 blocks then "frame incomplete: 8 missing", and the next
  "collect 1 obsidian" dug them back out of the frame (find went to the "remembered obsidian" = the frame), loop.
- findPortalSite: 4-wide solid floor, 4x5 frame + interior clear (air/plants), 2-wide standing spot 2 blocks in front with
  floor (all cells within ~4.1 reach). Bot walks to the stand spot first; fallback = old clear-cells behaviour.
- mem.data.portalSite: the frame in progress is reused by the next attempt (counts obsidian already placed) and its cells
  are excluded from collect obsidian. Cleared when the portal is lit. Failure detail lists the failed placements.

## fix240 — portal placement passes, frame obsidian counts
- Live 05:20 (first #239 build at -31,74,20): 9/10 placed; the top-left corner (scaffolding) failed, so the top obsidian next
  to it had nothing to build off. Placement now runs up to 3 passes until no progress (the block gets its neighbour).
- Then the ladder asked "collect 8 obsidian" (9 in the frame, 1 held). unmetNeed(build_nether_portal) now counts
  state.framePlaced (obsidian in mem.data.portalSite's frame).

## fix241 — reuse the frame in progress from up to 200 blocks
- Live 05:44: frame at -31,74,20, bot 54 blocks away underground; the 32-block reuse limit would have started a new frame
  needing 10 more obsidian while the ladder (counting frame obsidian) thought fewer were needed. Reuse limit SITE_REUSE=200
  (same limit for framePlaced), and the build reports NO_PATH if the stand spot is not reached.
