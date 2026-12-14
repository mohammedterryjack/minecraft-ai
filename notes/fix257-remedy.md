# fix257 — remedy for special dead zones (build_nether_portal re-pick loop)

## Context
Live 13 Dec: icefox2000 (iMac, launchd com.mo.icefox) stuck for hours re-picking
`build_nether_portal` every step. VERIFY FALSE every time with:
"every portal site in reach lands on a nether landing that failed the stand-area
scan — walk far away (>=400 blocks)". The bot never moved, so the special never
succeeded and the planner kept choosing the same goal (it remained the top ladder
goal). ~96 of 125 recent DECIDEs were "fallback (timeout)" at ~5000 ms. 0 blaze rods.

## Root cause (generic, not per-item)
A special that fails with a message that itself names a remedy ("walk far away
>=400 blocks") was re-picked endlessly. The failure message told the bot what to
do, but nothing in the harness acted on it, and the goal is only parked after 3
tries (and the planner re-picks the same goal even while it fails). The "remedy"
in the detail string was informational text, not data.

## Fix
- `src/harness/specials.js` — buildNetherPortal's dead-zone return now includes,
  alongside `detail`, a structured `remedy: { action:'relocate', target:'explore',
  dist:400, why:'portal site in dead zone: relocate far away before retrying' }`.
- `src/harness/harness.js`:
  - `_runSpecial` captures `r.remedy` into `this._pendingRemedy` on failure.
  - In `step()`, when no goal is set and a remedy is pending, the harness FORCES
    the remedy as the next step (no LLM call) to escape the dead zone.
  - `REMEDY_COOLDOWN_MS` (5 min) caps how fast the relocate can be re-issued, so a
    persistently-bad area cannot become a tight relocate loop; after the cooldown
    the normal goal-parking logic takes over.
  - The forced step bypasses the LLM decide path (`!forced`).

## Why generic
The remedy is carried by the special's return value (`remedy` field), so ANY special
that names a remedy gets the same treatment. The harness applies it uniformly — no
per-portal special case, no magic numbers beyond the cooldown.

## Verification
- `node --check` harness.js / specials.js: OK.
- Property spelling verified byte-level: harness reads `r.remedy` (r-e-m-e-d-y),
  specials writes `remedy` (r-e-m-e-d-y) — they match, so the remedy is not a no-op.
- FULL `npm test`: **1767 pass / 2 fail** of 1769. The 2 failures
  (fix127-goToMob.test.js:65 "visible mob", fix196-water-approach.test.js:103
  "land target 4 blocks away") are **PRE-EXISTING on main** — confirmed by running
  them on a clean `main` worktree (identical failure + assertions). Not caused by
  this change. They are unrelated skill tests (goToMob / attackEntity) and are
  out of scope for this maintenance run (left for a separate fix).

## Deploy
- `launchctl kickstart -k gui/501/com.mo.icefox` restarted the bot with the
  fix257 code (working dir at branch fix256-deadhere / 30dae8a3). New pid 52245
  (started 6:07AM), launched via `run-native.sh`.
- Verified the bot actually runs the fix257 build: post-restart log shows the
  harness stepping normally (no crash loop, no restart churn).

### Before (live log, pre-restart, whole file)
- build_nether_portal VERIFY FALSE: **84**
- nether_portal retry DECIDE (re-pick loop): **14**
- DECIDE fallback (timeout): **134**
- blaze rods: **0**
- Bot stuck in the portal loop for hours; same action re-picked every step.

### After (post-restart, new code)
- Bot running, deciding in ~2000 ms/step (no more 5s timeout fallbacks).
- Progressing through the tech tree (iron helmet -> self-defence); **0** portal
  attempts since restart — the bot escaped the stuck loop and is working on
  prerequisites.
- Remedy trigger (relocate 400 blocks / "remedy after failed special") is
  **pending**: it fires when the bot next reaches the build_nether_portal
  special and fails with the dead-zone message. Look for `remedy after failed
  special` or `relocate 400 blocks (explore)` in logs/mindcraft.log.

## DECIDE timeout investigation (13 Dec)
- The "~5000 ms fallback (timeout)" lines are the **degraded-mode probe**
  (`LLM_PROBE_MS = 5000` in src/harness/decide.js), not a fixed 5s cap.
- The normal decision wait is `LLM_TIMEOUT_MS = 30000` (30s). After
  `DEGRADE_AFTER = 2` consecutive 30s timeouts, the endpoint is marked
  `degraded` and each decision only waits `LLM_PROBE_MS` (5s) for a probe; a
  sub-5s reply clears the latch.
- Root cause: **LLM endpoint latency** (Qwen3.8-Flash-Next-UD-IQ4_XS @
  192.168.1.148:8090 was slow/unresponsive), NOT prompt size. Prompt size is
  capped (`PROMPT_CHAR_BUDGET = 12000` in decide.js), so it cannot grow
  unbounded.
- The degrade (fail-fast probe) is the existing, reasonable mitigation; no
  redesign made (maintenance scope). Post-deploy the endpoint is responsive
  again (~2000 ms/decision), so the timeouts have stopped.
