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
