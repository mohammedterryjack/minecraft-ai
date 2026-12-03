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
