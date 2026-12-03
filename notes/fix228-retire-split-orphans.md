# fix228 one-off: retire split sub-skills no live skill calls

Script: scripts/fix228-retire-split-orphans.mjs (dry run by default; --apply refuses while com.mo.icefox has a PID).
Rule: a live sub-skill with task 'split sp<id>' that no live non-split skill reaches through deps or candidate deps (transitively) is marked demoted (kept on disk, .js untouched). Subs that succeeded on a task of their own are kept and listed.
Backup: whole skills dir copied to ~/MinecraftBot/backups/icefox2000-skills-<stamp> (outside the repo) before index.json is rewritten atomically; restore = copy back index.json. The skills dir is also tracked in git.
Apply at the next deploy: stop icefox -> run with --apply -> start icefox (Hermes's deploy step; needs Mo's ok for the restart as usual).

## Dry run, live index, 03 Dec 15:53 GMT
```
index: /Users/mohammedterry-jack/MinecraftBot/mindcraft/bots/icefox2000/skills/index.json
skills 1519; live 972; live split sub-skills 457
live split sub-skills no live skill calls (transitively): 415
  kept, succeeded on a task of their own: 7 (performPathfindingProbe[Use `performPathfindingProbeAtCurrentWrapper(bot)` to check current mobility and pathfinding locks without relying on block data lookups], breakBlockBelow[breakBlockBelow], clearBlockAbove[clearBlockAbove], advanceVerticalLevel[Use advanceVerticalLevel(bot, 27) to mine upwards to surface level (Y=74) to escape underground obstacles and clear pathfinding blockers.], mineVerticalStep[Mine vertically upward through stone and deepslate layers while placing torches to maintain safe illumination as height increases], hasBuildBlocks[hasBuildBlocks], equipStoneSword[navigate away from high-risk death hotspots while scanning for an iron golem to establish a safe combat position])
  to retire: 408
    digToDepth  split sp1794861104780  saved 2026-11-16T20:32:27.976Z  stats 1/1
... (408 skills listed)
```
