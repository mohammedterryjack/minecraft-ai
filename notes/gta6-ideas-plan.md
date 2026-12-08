# gta6-ideas plan (2026-12-08, Hermes session, approved by Mo)

Borrowed from gta6-xbox-mcp: cheap state checks, wait primitive, epoch guard, replay tests.
Worktree ~/MinecraftBot/wt-gta6ideas, branch gta6-ideas. Rebase on origin/main before each merge.

## fix251 — embedding boot-crash (item 0) — ROOT CAUSE FOUND, fix in progress
- Crash-loop cause (95× in log): prompter.initExamples re-throws when the ollama
  embedding service (192.168.1.215:11434) is unreachable → agent boot dies → launchd
  respawns → loop. Two latent friends found on the same path:
  (a) Promise.all with one rejection handler at the top leaves the SIBLING embed
      promises unhandled when more than one embed fails → process.on('unhandledRejection')
      in harness.js treats it as FATAL (agent.fatal). Same crash even if a future
      change stopped the re-throw.
  (b) Examples.getRelevant does cosineSimilarity(embedding, this.embeddings[key]) with
      no undefined guard → a partial embedding set crashes at runtime on every prompt,
      not just at boot.
- Verified 2026-12-08: Dell 192.168.1.148:8090 (MLX server) hosts ONLY the two chat
  models; /v1/models says "embeddings": false for both and /v1/embeddings answers
  "this model does not produce embeddings" (with and without the key from keys.json).
  → It cannot serve embeddings today, so per Mo's rule the fallback is DEGRADE:
  lexical token-overlap scoring (lexicalSimilarity in math.js) instead of embedding
  cosine; service-down never kills the process. No 8090 embedding failover chain is
  added (it would be a dead chain: +latency +error noise for zero coverage).
- Ollama's /api/embeddings (legacy) answers 500 and ollama.js already uses /api/embed
  (fix14/fix96) — no endpoint change needed; the mini box came back ~09:13 and the
  live /api/embed works (verified with a real embedding response).

## fix252 — stall window + stale-context (epoch) guard (items 1+2) — design after 251
- Stall: cross-step loop breaker in harness.js step loop; window of last N steps;
  if displacement < D and every step is TRUE-without-progress or same-label-fail,
  park the goal + blacklist its plan (generalizes findRepeat and the portal/relocate
  "relocate 120 blocks (explore)" repeat seen 08 Dec ~10:20).
- Stale guard: bump state.epoch on dim change / respawn / >8s+big-jump teleport; a
  plan decided before an epoch bump is re-planned before its next step runs.

## fix253 — wait typed action (item 3) — under review
- Actions already block inside one action call (smelt waits for furnace etc.); the
  gap is between-step idle (regen wait, mob-gone wait). Decide scope after reading
  actions.js TIMEOUT paths; do not wrap existing primitives twice.

## fix254 — replay/sim tests (item 4): add harness-sim scenario tests for the
- 25k-line live window failures (find-blaze interrupt storm, portal landing refusals).

## fix255 — player override (item 5): PLAYER_QUIET_MS + isIdle pause exists;
- check chat commands actually PAUSE the harness and resume afterwards; fix the gap
  only if one exists.
