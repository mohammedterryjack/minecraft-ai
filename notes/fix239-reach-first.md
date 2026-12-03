# fix239: game-data needs before code-model attempts (3 Dec 2026)

Live 19:35 GMT: "Collect 3 wheat" (no wheat in range) ran 4 code-model attempts with 4 critic calls (~100 s) and only
then the failure path (`_failureNeeds`) turned it into "reach wheat". The state already said so before the first attempt.

Change (voyager.js `_pursueProposedTask`): after replay/backchain and before code generation, an item goal (not smelt)
runs the same `_failureNeeds(task, null, null, state)` game-data check. A missing source in range (reach), tool or
ingredient is chained now (`_chainNeeds`), with the goal retried behind it. A goal whose plan holds still goes to code.

Tests: test/fix239-reach-first.test.js (wheat and oak_log out of range -> reach/source subgoal; cobblestone with stone
in range -> pickaxe; a craftable wooden_pickaxe still reaches code generation).
