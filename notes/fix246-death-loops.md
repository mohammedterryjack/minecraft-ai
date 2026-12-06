# fix246 — death loops & the lying recover (task: why 10 deaths/h; memory drift; nether)

## Evidence (mindcraft.log, runs 608-611, Dec 5-6)
- Red/Black Figure = Datapack "A Breach Happened" hostiles = 26.x MANNEQUINS disguised as
  player-entities (26.1 registry id 83, type "living"; fix5 fixed their detection: they show as
  players "fd"/customName). They are INVULNERABLE to the bot ("Fighting mannequin" -> 12s no
  damage -> gave up/ignored; died during fight anyway). "slain by Red/Black Figure" x44 in log.
- MagmaCube deaths: bot ENGAGES cubes standing in/on lava (defendSelf chases onto lava;
  self_defense re-engages while burning). "swim in lava to escape Magma Cube" x2; "burned to
  a crisp while fighting Magma Cube"; flee chains then fail: "Path not found... navigate anyway"
  -> "navigation cancelled (interrupted)" -> "no traversable route away" -> dead at same spot
  (3,23,55 drowned x2; -30,27,116/-27,27,112 slain x2; -25,-60,25 died twice).
- recover VERIFY lied: `ok = gained>0` (incidental pickups) -> TRUE with
  "NO_PATH: stopped 95 blocks from death point; picked up 0 stacks" -> p(recover) stayed
  0.58-0.59, edge-ban/park machinery (built for exactly this, fix121/124/168) never fired,
  LLM re-picked recover into the kill zone (reason "Recover dropped iron_helmet ... to restart
  craft ladder") -> died there again. This is the death->recover->die loop.

## Root causes fixed (generic, not per-mob)
R1 verify.recover honest: TRUE only if AT death point (<=8) AND gained>0. Not arrived ->
   FALSE PATH_FAIL; arrived+empty -> FALSE NO_TARGET. Failures now feed p + edge ban + park.
R2 kill-zone distrust (state-based, decays): harness tracks lastDeath.spot {dim,x,y,z,n} —
   n++ each death within 24 manhattan in same dim (cap 8); + lastDeath.fails per death point
   (recover verify-fails at that point, reset with the record). recover option offered only
   when spot not distrusted (n>=2 deaths there OR fails>=2); deathLine says so in the prompt.
   No permanent ban: a NEW death point resets; distrust is per-spot and dies with the record.
R3 unwinnable-fight rule (modes.js self_defense + skills.defendSelf): when the last hit taken
   can kill (health<5 or lastDamageTaken>=health, <3s ago) or the enemy took no damage from
   us for NO_HURT_MS (cannot hurt it), do NOT fight/stand: flee (escapeLava rule reused:
   nearest water when burning; else up-and-forward / moveAway(20)). "Fight->Stuck->Free" and
   "fight on lava while burning" loops stop generically — no mob names.

## Task 2 — memory drift verdict
The drifted memory (bots/icefox2000/memory.json, written by promptMemSaving, fed to $MEMORY in
CODING prompts) is DORMANT under brain=harness: buildOptions/decide never pass memory; DECIDE
prompt carries state facts only (verify.js header: verification stays state-based). So memory
did NOT block the ladder via prompts — the block was the recover lie (R1/R2) + park loop:
"blaze_rod needs the_nether but special:enter_nether is parked" parks the whole nether half
of the ladder 15 min/loop. R1+R2 fix the feedback so failures get learned+parked+escaped.

## Task 3 — why enter_nether keeps failing/avoided (NOTE, for Mo)
(a) enter_nether special has NO action under harness brain ("special enter_nether has no
action; parked" path parks goal x4) unless portal build chain completed; (b) park chain:
enter_nether parked -> blaze_rod parked 15 min -> re-tier in overworld (iron_helmet chains);
(c) landing guard #244 refuses lava/fire landing and FORGETS the portal pair (per design) ->
each re-entry starts from scratch and dies at y74-84 basalt-delta/lava-ledge landings — the
known nether-safety design question (choose/verify nether-side exit cell) stays OPEN for Mo;
(d) memory's "avoid Nether Y>50" was never read by decisions (see Task 2).

## Tests
test/fix246-death-loops.test.js: recover verify (arrived+gained TRUE; NO_PATH FALSE; empty
FALSE; distrust flag), deathInfo trust decay (2 deaths same spot -> distrust; new point ok),
self_defense flee rule (dying+cannot hurt -> no pvp.attack, flee path taken). Full npm test
after merge per SOP.
