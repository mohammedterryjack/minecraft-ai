# fix255 — decision LLM fail-fast + Nether chain awareness (11 Dec, ~45-min session)

## Evidence (2026-12-11)
### Problem 1 — timeout storm / no progress
- 582 `fallback (timeout)` in the full log (295 in last 20k lines); 295 in the
  window 24:00→09:10 are all `fallback (timeout)` at ~120000 ms.
- Decision timeout budget = LLM_TIMEOUT_MS = 120000 ms (decide.js), raced against
  model.sendRequest. The race never aborts the pending sendRequest; FailoverModel
  (failover.js) switches to ollama only on THROWN connection errors, so a hanging
  primary never triggers failover → every step burned 120 s on the same hang.
- Probe at 12:2x: `POST :8090/v1/chat/completions` with the configured model + no
  key → `{"error": {"message": "A valid API key is required", "code": "invalid_api_key"}}`
  (fast). Ollama :215:11434 replies in ~0.5 s (qwen3-8b etc. loaded). So by the
  time of this check-in the primary endpoint had degraded (47–107 s replies live,
  120 s hangs before), not just died. **Mo's decision: the primary :8090 endpoint
  is degraded and outside our control — either restart/fix it (API key config) or
  repoint the profile (ollama qwen3-8b is healthy).**
- 12 h no progress: bot hunted `find obsidian` (FALSE NO_TARGET ×many) and
  `hunt enderman/zombie_horse` (cross-dim targets, never executed; 334/462
  VERIFY interrupted). Bot respawned at (203,7,-44) inside the flooded Red-Figure
  pocket → self_preservation flee loops → died there repeatedly.

### Problem 2 — watchdog MAIN THREAD BLOCKED SIGKILLs (24→35+ runs)
- Every 02:24–02:51 kill: client loop starved (heartbeat age 22–29 s) AND server
  log shows `Can't keep up! … 227–696 ticks behind` in the same windows (server
  tick starvation too). `bot_api_call="(no bot API call in progress)"` +
  inspector `processTicksAndRejections@:95` = event loop draining a promise/micro-
  task chain, not one sync call.
- Candidate loop-starvers under kill/hunt phases (NOT yet proven individually):
  actHunt `probeHabitat` (findBlocks r64 per loop hop), `isClearPath`
  getPathTo(…,100) per mode restart, defendSelf/attackEntity chase windows.

## Fixes in this PR
1. decide.js: decision timeout 120 s → 30 000 ms (tie to the keep-alive kick
   bound 15000×2 — a decision wait must never eat the whole kick window), and a
   degraded latch: after 2 consecutive timeouts the harness stops waiting (hint
   with a 5 s probe; probe success clears the latch). No failover routing (that
   stays fix107/failover.js territory) — this is the fail-fast half.
2. actHunt: probeHabitat runs at most once per 2 s of wall time per hunt
   (bounds the r64 findBlocks scan rate inside the 9-min hunt loop).

## Verification
- (filled in by test+deploy runs)
