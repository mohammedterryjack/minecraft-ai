# fix248 — hunt chain: hunt mobs in their habitat, and never re-start a hunt from scratch

## Measured problem (live logs, before this change)
- ~74 h at 0 blaze rods. In one ~12k-line window alone: 101 deaths (41 overworld, 31 nether) and
  ~190 `find blaze` VERIFYs: **0 succeeded**, 145 INTERRUPTED (55 self_defense, 30 self_preservation,
  3 unstuck), 11 NO_TARGET, 2 DIED. `kill blaze` NEVER executed (0/158 plans containing it).
- Interrupted attempts ran 0.1–245 s and then **restarted from zero**: a preempted step returned
  UNKNOWN, `mem.record` fed that into the per-edge success stat (p=0.05 on find/kill blaze edges),
  and 2–3 of those UNKNOWNs banned the edge (10 min) and failed the goal (parked after 3).
- `find blaze` explored by fanning random 40–100 block hops around wherever it stood; blazes do
  not ambient-spawn — they live in nether-fortress spawner rooms (Minecraft: blaze_spawner rooms
  on fortress bridges). Basalt-delta landings rarely contain any fortress, so wandering near the
  landing can never "see" a blaze at 32 blocks.

## Root causes (generic, not per item)
1. **Blind hunt chain**: `find <mob>` treats "find the mob" as random wandering. For spawner-bound
   mobs (blaze → nether_fortress) that is a dead end by construction, so the chain never advances
   to `kill` and every nether trip ends in interrupted thrash + deaths (lava, magma cubes, ghasts).
2. **Interrupt starvation**: mode reflexes (self_defense/self_preservation) legitimately pre-empt
   goal steps in hostile-dense ground. But every pre-empt counted as a verified step FAILURE
   (edge ban + goal park) and restarted the step from zero, and polluted the p-stat + the LLM
   state ("Fighting magma_cube/creaking mannequin…" filled the memory window). Net: goal time in
   the Nether went to zero and the planner/LLM both re-picked the same doomed chain.

## Fix (one design: hunt = go where the mob spawns; interrupted = resumed)
1. `hunt <mob>` action (TIMEOUT_MIN 10 min) replaces `find <mob>` in kill chains (planner
   `_killOption`): pursue the mob's HABITAT — probe nether_brick-family marker blocks (fortress
   signature) r64 and path toward them (hot-cell-avoiding movements, fix245 discipline);
   otherwise follow a persistent straight bearing (bounce on impassable). A resumed hunt
   CONTINUES from `mem.data.hunt` (bearing + last known habitat pos), not from zero.
2. Interrupt bookkeeping (harness step loop): UNKNOWN-INTERRUPTED no longer feeds `mem.record`
   (p-stats + LLM state stay clean) and no longer counts toward the 2-failure edge ban;
   instead **4 consecutive mode interrupts on the same step park the goal 15 min** (keeps the
   escape from lethal ground; removes the freeze).
3. verify: `hunt` TRUE when the fresh entity scan sees the mob (= chain advances to `kill`);
   FALSE NO_TARGET otherwise (with "give up" also reporting NO_TARGET, never PATH_FAIL —
   classify() would misread "no path").

## Deliberately NOT done
- No per-mob/per-coordinate combat fallbacks; self_defense/defendSelf untouched (fix246 R3 +
  fix247 stand-scan already govern those handoffs; changing flee routing here is unmeasurable).
- No new timeouts/caps beyond hunt's own action budget; park/15-min + ban/10-min machinery reused.

## Verify after deploy (measure, don't assume)
- `kill blaze` executes at least once and/or hunt TRUEs appear (blaze seen) within ~2 h.
- Nether death/hour vs the 19:31→21:29 baseline window (7 deaths in ~2 h, all Red/Black Figure
  overworld; nether attempts previously ~190/24 h mostly UNKNOWN-INTERRUPTED).
- Interrupt-UNKNOWN spam: `find blaze … INTERRUPTED` rate per hour before/after.
