# fix218 — goalDemand + demand-aware surplus/keeps

Live evidence (mindcraft.log, last 4000 lines, 2026-12-01):
- "Consume available food items..." goal stayed unsatisfiable: kelp/dried_kelp were
  dropped to 0 mid-chain (kelp was on __safeToToss while "Collect kelp"/"Smelt kelp"
  goals were still pending), and leaf_litter was frozen: keep-ceiling 49 >= held 14,
  yet the ONLY goal naming leaf_litter (Discard-verb decompose) asks to THROW IT AWAY.
- "keeping all N item: keep reserved" freeze + "not yet satisfied: hold 0 dried_kelp"
  are the same bug seen from the protect side and the free-up side.

Rule (Mo): items a live goal NAMES are never throw-away surplus (collect/consume/smelt
verbs) and are never wrongly reserved by an old evidence ceiling when the goal naming
them DISCARDS them (discard verbs).

Design (all in src/agent/slot_room.js, pure, registry-driven — no name lists):
- goalDemand(text, registry): registry-name scan, like countGoal/parseVerboseGoal.
  * discard-verb sentence (discard|drop|toss|throw away|throw out|delete|remove|clear
    at sentence start) -> {discard:true, discardItems:[named names], demand:{}}.
  * otherwise {discard:false, discard:{name: count|null}}:
    - counted prefix `^(mine|collect|gather|craft|smelt|obtain|get|chop|cook|keep|hold|eat|consume|use) N <name>` -> count (number or number-word, longest-run registry match, singular/es tries).
    - every contiguous token run of 1-4 tokens (spaces/-/_// are boundaries, case-ins.,
      singular/es tries) that is a registry item name -> protected, count null (= protect all held).
    - "any X ..." alternatives (inside parentheses or after `or any`): token len>=5 ->
      expands to registry names starting with token+'_' (cooked -> cooked_cod, cooked_mutton).
- surplusFromConsumption(skills, counts, demand={}): an item present as a key in
  demand is never surplus. No demand arg = old behaviour.

Call-site wiring (voyager.js):
- _computeTossAndDepositLists: pass merged demand from live pending-goal texts into
  surplusFromConsumption -> demanded items leave __safeToToss.
- _publishItemKeeps: for each pending/failed goal text run goalDemand; discard goal ->
  delete keeps for its discardItems (disposal goal reserves nothing); demand entries ->
  bump keep (count, or held count when null).
- _buildCapacityPlan: capacityPlan gets the merged demand map; reserved-if-demanded
  (null -> protect all held, count -> max(count, ...)); discardItems -> reservation 0.

Tests: test/fix218-goal-demand.test.js (8 cases, written pre-impl from live log).
Verify after deploy: "[toss] learned surplus" must not list kelp while the kelp chain
is pending; "keeping all ... reserved" for leaf_litter must stop; smelt/consume chains
complete instead of backing off at 0/1.
