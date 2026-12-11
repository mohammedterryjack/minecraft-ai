# fix255 — decision LLM fail-fast + bounded chase loop (11 Dec session)

## Evidence (2026-12-11)
### Problem 1 — timeout storm / no progress
- 582 `fallback (timeout)` in the full log (295 in last 20k lines, 09:00 window);
  the earlier ~190 `find blaze` era entries were healthy; the overnight storm was
  ALL `fallback (timeout)` at ~120000 ms, avg decision latency 17.8 s and climbing.
- Decision timeout budget = LLM_TIMEOUT_MS = 120000 ms (decide.js), raced against
  model.sendRequest. The race never aborted the pending request and FailoverModel
  (failover.js) switches to ollama only on THROWN connection errors, so a hanging
  primary never triggered failover → every step burned 120 s on the same hang.
- Probe at 12:2x: `POST :8090/v1/chat/completions` with the configured model + no
  key → `{"error": {"message": "A valid API key is required", "code": "invalid_api_key"}}`
  (fast). Ollama :215:11434 replied in ~0.5 s (qwen3-8b loaded, healthy). So by
  the 11:55 check-in the primary endpoint was DEGRADED (47–107 s replies live,
  120 s hangs before), not dead. **Mo's decision: the primary :8090 endpoint is
  degraded and outside our control — either restart/fix it (API-key config on
  :8090) or repoint the profile (ollama qwen3-8b is healthy and <1 s).**
- 12 h no progress: bot hunted `find obsidian` (FALSE NO_TARGET ×many) and
  `hunt enderman/zombie_horse` (cross-dim targets, never executed; 334/462
  VERIFY interrupted). Bot respawned at (203,7,-44) inside the flooded
  Red-Figure pocket → self_preservation flee loops → died there repeatedly.

### Problem 2 — watchdog MAIN THREAD BLOCKED SIGKILLs (24→35+ runs)
- Every 02:24–02:51 kill: client loop starved (heartbeat age 22–29 s) AND server
  log shows `Can't keep up! … 227–696 ticks behind` in the same windows (server
  tick starvation too). `bot_api_call="(no bot API call in progress)"` +
  inspector `processTicksAndRejections@:95` = event loop draining a promise/micro-
  task chain, not one sync call.
- PROVEN loop-starver: the fix197 water chase loop in approachForMelee
  (skills.js): `while (dist > 3.5 && !bot.interrupt_code)` with NO time bound and
  NO water guard; swimTowards on land returns {reached:true} instantly (its
  deadline check sits below that early return) → endless instantly-resolving
  promise chain → keep-alive reads starved → watchdog SIGKILL + connection death.
  Exactly the kill-salmon + kill-blaze-era pattern (42 kill-salmon attempts).
- Candidate co-starvers (NOT proven; instrument before patching): `isClearPath`
  getPathTo(…,100) runs per self_defense/hunting restart, ~1 s each on complex
  ground and unthrottled across the 50 ms mode tick.

## Fixes in this PR (branch fix255-dim-aware → squash 1a82efdf)
1. decide.js: decision timeout 120 s → 30 000 ms (tied to the keep-alive kick
   bound 15000×2 — a decision wait must never eat the whole kick window), and a
   degraded latch: after 2 consecutive timeout-class decisions the wait drops to
   a 5 s probe (hint runs meanwhile; a probe reply clears the latch and full
   wait returns). No failover routing (that stays failover.js/fail107 territory)
   — this is the fail-fast half.
2. skills.js approachForMelee: chase loop now also requires `bot.entity.isInWater`
   and `Date.now() < chaseDeadline` — out of the water the attempt ends honestly
   (FAILED: could not reach …) instead of spinning; inside water it honours the
   15 s window its own comment always promised.

## Verification (post-deploy, 15:28+ GMT)
- fix255-decision-failfast.test.js 3/3; full suite 1733/1735 (2 fail =
  pre-existing fix127-goToMob + fix196-water-approach, repro on clean main).
- Deployed via launchctl kickstart -k gui/501/com.mo.icefox (launchd entry back
  since ~09:58 — Mo had re-registered it; no run-native.sh workaround needed).
- Post-deploy log: timeout fallbacks now 30 001 ms (was 120 002); decision
  latency back to ~1.2–1.4 s; 0 MAIN-THREAD-BLOCKED windows since deploy (the
  09:58 pair predates it). Bot moved off the flooded pocket into explore/relocate.

## Still open (next maintainer)
- (a) CROSS-DIM CHAIN GAP (the 12 h problem's root): in the Nether the only
  legal chain (find mangrove/cherry/pale_oak_log; hunt enderman/zombie_horse)
  is dimension-impossible. The LLM now NAMES that ("must return to Overworld")
  but there is no go_overworld option when no portal is known, and no in-dim
  substitute (blackstone is NOT a pickaxe source in 26.1 recipes; sticks also
  need planks → wood; cast/pour need carryable water which the Nether lacks
  naturally). Fix idea: make hunt/found-sources dimension-valid (biome-based,
  via a scanNearby-style probe, NOT a hardcoded block list) + portal-exit
  fallback when the chain is cross-dim and a portal is known; park-on-no-source
  already works (fix254) but re-parks forever → the escape path is missing.
- (b) SERVER-SIDE STALL CO-FACTOR: every client kill window coincided with
  "Can't keep up! … 227–696 ticks behind" in the server log — server lag on
  this iMac starves keep-alives too (the client's own 30 s keepalive timer then
  disconnects BEFORE the watchdog). If MAIN-THREAD-BLOCKED returns after fix255,
  suspect server tick starvation first (Mo's layer), then isClearPath throttling.
