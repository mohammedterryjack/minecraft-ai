# fix231 — the boot library check is one graph (128 s boot stall -> crash)

## Symptom (live mindcraft.log, 3 Dec 2026)
- 17:16 GMT deploy: `[loop-stall] event loop blocked ~214649ms` at boot, then `MindServer socket disconnected;
  reason: ping timeout` and `agent child icefox2000 exited code=1 ... (crash)`; launchd restarted it.
- Each boot since: 111 s, 139 s, 147 s, 138 s stalls (the log attributes them to the last lines, lilo).

## Root cause (cpu profile of the constructor on a copy of bots/icefox2000)
128.5 s of the 135 s constructor was inside `_relink` -> `_libraryViolations`, in skill_graph.js stripStrings /
stripComments / depsOf. `_libraryViolations` called `installViolations(skill, library)` once per skill, and each
call re-derives EVERY skill's edges with depsOf: N^2 parses for about 1500 skills.

## Fix
`libraryViolations(skills)` (skill_graph.js): one graph (non-seeded edges from code, seeded from stored deps; the
same graph each per-candidate call built, since every candidate is already in the library and `_relink` just
set stored deps = depsOf(code)), self-forwards per skill, one cycle search. `_libraryViolations` keeps its
canonical-rotation dedupe. `saveSkill`'s per-candidate `installViolations` is unchanged (one candidate, N parses).
Measured on the same copy: constructor 135 s -> 3.9 s.

## Tests
test/fix231-library-violations.test.js: clean library, a cycle, a self-forward, seeded stored edges, and
`_libraryViolations` no longer calls installViolations.
