# icefox2000 harness rewrite: design plan (3 Dec 2026, ~21:40 GMT)

Status: PLAN ONLY. Nothing implemented or deployed. The live bot, the server and Hermes were not touched.
Reference clones (read-only): ~/MinecraftBot/ref/{Odyssey, mindcraft, minecraft-jev-agent, Plan4MC}.

## One-page summary

**Why rewrite.** The current brain is a Voyager design (the LLM invents goals, writes JS skills and judges its own
success) running on a small local model (Qwen3.8-Flash IQ4_XS, 8k context). Voyager's own paper says this needs a
GPT-4-class model. The measured result: attempt success fell from 24.5% to 9.9% over two weeks, there are 943 live
skills with 42% ever reused, 37 of 50 code generations failed lint, and 440 MB of learned data is mostly noise.
Fixes 224-247 kept moving logic into typed code. The rewrite finishes that move instead of patching voyager.js
(10.5k lines).

**Recommended base (confidence: medium-high).** Keep the body: **mindcraft-bots/mindcraft upstream e1c1fc3
(MIT)**. That means its mineflayer connection, its 41 typed `!commands`, `skills.js` primitives and `modes.js`
reflexes, plus our fork's fixes to them. Build a new brain, `src/harness/`, copying the **GITM / Plan4MC / Odyssey
pattern**: a fixed set of parameterised actions, a backward-chaining tech-tree planner from game data, and
verification by inventory and world diff. Borrow **minecraft-jev-agent's discipline** (MIT, 2026): only the
verifier can declare success, and the LLM is called only for exceptions. jev-agent passed logs → table → wooden
pickaxe → cobblestone with zero LLM calls, which shows the approach works on mineflayer 4.39.0, the same version
we run. Drop the Voyager layer: code generation, the LLM critic, the JS skill library, idle practice and the
repair loop.

**Learning that is real.** The learner is fed only by verified outcomes:
1. World memory: where resources, stations and hazards were seen, with ages that decay.
2. Per-action success statistics, kept as Beta posteriors keyed by action, target and context. The planner uses
   them as costs.
3. Typed failure memory: why an action failed, and where.
4. Macros: verified action sequences, admitted only after 2 or more verified successes.
5. Short LLM reflection notes. These are advisory and never change the statistics.

Learning is measured with milestone times and per-action success curves, logged daily.

**The LLM's role is small.** It picks the next goal from a menu of feasible typed goals, it handles chat requests
(converting them to a typed goal), and it writes a reflection after repeated failure. All outputs are JSON
validated against a schema. The bot must play M1 with the LLM switched off. Slowness then barely matters.

**Cheaper alternative (about 1 day, confidence: medium-low).** Keep the fork and set a `planner_only` mode:
`allow_insecure_coding=false`, no critic, curriculum = tech-tree frontier from `recipe_plan.obtainPlanner`,
seeded primitives only. This is a fast test of the idea, but it stays tangled in voyager.js state (stale queues,
goalStats, skills), which is what has bitten us for weeks.

**Effort.** About 5-7 working days of crew time to M2 (iron pickaxe), done in phases behind a `brain:
"harness" | "legacy"` switch. Rollback is to flip the setting and restart icefox.

**Decisions for Mo** (section 7): approve the base and design; turn code generation fully off in v1 (I recommend
yes); archive, not delete, the legacy learned data; whether we may run a second, local test server; the goal
policy; overlay changes; who implements.

---

## 1. Survey (what exists, what it teaches)

| System | Body / action space | Planner | Verification | Memory / learning | Reported reliability | Fits us? | Licence |
|---|---|---|---|---|---|---|---|
| **Voyager** (MineDojo/Voyager, 2023) | mineflayer. The LLM writes JS over control primitives | LLM curriculum | GPT-4 self-critic | JS skill library with embedding retrieval | GPT-4: wooden tools in about 6, stone 11, iron 21 iterations; diamond in 1 of 3 runs. Paper: GPT-3.5 and open models fail | **No.** This is our current design, and it fails on a small model | MIT |
| **Mindcraft** upstream (mindcraft-bots, active, Oct 2026) | mineflayer, **41 typed `!commands`** (collectBlocks, craftRecipe, smeltItem, searchForBlock, goToCoordinates, consume, equip, attack, chest ops, digDown...) plus an optional `!newAction` code path | LLM chat-driven command calls | none (the LLM reads the output) | memory.json places, optional skill RAG | Mindcraft paper (2025, arXiv 2504.17950) mostly on collaboration tasks; small fine-tuned Andy-4 runs it | **Body: yes.** No planner or verifier | MIT |
| **GITM** (OpenGVLab, 2023) | text interface, **9 structured actions** (explore, approach, mine, craft, smelt, equip, place, ...) | LLM decomposer → planner, with an item tech tree as knowledge | action feedback and inventory | **text memory of plans that succeeded**, keyed by goal (raised diamond 35% → 67.5%) | ObtainDiamond 67.5% (privileged info, GPT-3.5 class) | **Design: yes.** Code was never fully released | none |
| **Plan4MC** (PKU-RL, 2023) | RL skills split into Finding / Manipulation / Crafting | **skill graph searched backward** (consume / require / obtain), replanning after each skill | task-specific checks | graph built offline by an LLM, then fixed | 40 tasks; best on long-horizon chains | **Design: yes** (Finding as a first-class step). The RL skills are pixel-based, so no | MIT |
| **DEPS** (2023) | MineDojo controllers | LLM plan, **Describe/Explain failure → replan**; Selector ranks feasible goals by predicted steps | state description | none persistent | ~70 tasks; good on short ones, low on diamond | **Ideas**: failure explanation and a feasibility selector | MIT (MC-Planner, no licence file) |
| **JARVIS-1** (CraftJarvis, 2023) | pixel policy (STEVE-1 / VPT) | multimodal LLM plus memory-augmented planning | VLM | **multimodal memory of successful plans by situation** | 200+ tasks; diamond pickaxe ~6% | memory idea yes; pixels no | none |
| **Odyssey** (zju-vipa, MIT, last push Oct 2025) | mineflayer (Voyager env, mineflayer 4.8), **40 primitives + 183 compositional skills** (`obtainItem` dispatches craft/mine/smelt/kill) | LLM planner/actor/critic, fine-tuned LLaMA-3-8B "MineMA" | inventory checks for standard tasks | fixed skill library, LLM selects | good with GPT-4o; **open 7B models 0-2/5 on basic tasks** | **Pattern yes.** Code is thin (our fork already outgrew it: our `obtainItem` derives from it and went 0/114) | MIT |
| **MP5, Optimus-1/2/3, STEVE-1, JARVIS-VLA, MineStudio, MineDojo** | pixels with VPT/VLA policies, GPU training | MLLM | VLM | Optimus-1 "hybrid multimodal memory" (knowledge graph + experience pool) | Optimus-1 is SOTA among pixel agents on tech tree tasks | **No**: needs GPU and pixels. Optimus's split of an experience pool from a knowledge graph is worth copying conceptually | MineStudio MIT |
| **minecraft-jev-agent** (souta-lab, MIT, Nov 2026) | stock mineflayer 4.39.0. Sensor → **grounded enabled transitions** → a typed decision model picks; Kernel; **VERIFY is the only success authority** | sparse LLM "System 2" | world-fact verify (TRUE / FALSE / UNKNOWN) | failureMemory, decision log | **M1 PASS (logs → table → wooden pickaxe → cobblestone) with 0 LLM calls**; Nether gate rehearsed | **Discipline: yes. Code: no.** 145k lines of TS, Bun-only, 1.21.11, peaceful forest seed, external typed-model API, heavy governance tooling | MIT |
| Clotho/Onyxz, minecraft-laya-training (2026 hobby) | mineflayer, **13 typed intents**; laya: code filters valid options, a model chooses | LLM goals every 15-45 s | target/actual delta | world location DB; decisions.jsonl | none published | confirms the same pattern | various |

**Consistent lesson.** Every reliable non-pixel system has (a) a small fixed action set with arguments, (b) game data
deciding what is craftable or obtainable, (c) success decided by state, not by the LLM, and (d) memory of *verified*
plans and locations. None of them relies on a small model writing code.

## 2. Recommendation

- **Adopt:** upstream Mindcraft's body (MIT, e1c1fc3, already our parent) plus our fork's hardened primitives.
  **Copy the design**, not the code, from GITM, Plan4MC and Odyssey (action set, backward planner, Finding step) and
  from jev-agent (verify authority, grounded candidates, milestone ladder M0/M1/M2, run-scoped evidence).
- **Do not adopt jev-agent wholesale.** It runs on a different runtime (Bun/TS), a different MC version (1.21.11, and
  we need ViaProxy to 26.3), it has 145k lines to own, and it was tuned on peaceful mode with a forest seed. Porting
  its ideas costs less than owning it.
- **Do not adopt Odyssey's code.** It is Python plus an old Voyager env, and its primitives are thinner than ours.
- **Confidence: medium-high** that M1 (wood → stone) becomes reliable, given that jev-agent and GITM both show it.
  **Medium** for M2 (iron), because survival on a normal-difficulty server with hostile mobs, caves and night is the
  real risk. **Low-medium** for open-ended play beyond iron without code generation (that can be phase 6).
- **Honest risks.**
  1. The primitives themselves (collectBlock, pathfinder) are flaky on 26.3 through ViaProxy. The harness exposes
     that rather than fixing it, so budget time for primitive hardening.
  2. mineflayer and minecraft-data only know 26.1, and 26.3 blocks are remapped by ViaProxy.
  3. Hostile mobs and night are handled by reflex modes, not the planner.
  4. The model server is slow. That is tolerable because the LLM is off the critical path.
  5. Scope creep back toward free-form goals.

## 3. Design

### 3.1 Loop
```
perceive → state (typed) → goal (curriculum frontier or chat request) → plan (deterministic) →
execute one action (timeout) → VERIFY (diff) → record outcome → replan
                         ↘ reflexes (modes.js: eat, flee, fight, unstuck, pickup) can pre-empt any action
```
One action at a time, replanning after each (Plan4MC). There is no persistent free-text queue. The plan is always
re-derived from the current state, which removes the stale-subgoal bug class (fixes 236/237) by construction.

### 3.2 Typed action set (v1: 14 actions)
Each action has args, preconditions and a declared effect, and the verifier checks the declared effect.

| Action(args) | Preconditions (checked before run) | Declared effect (verified) |
|---|---|---|
| `find(block\|entity\|biome, radius)` | none | target in loaded range; position recorded in world memory |
| `goto(pos\|memoryRef)` | path exists (pathfinder) | distance ≤ 3 |
| `collect(block, n)` | target present or known; required tool tier held (from game data) | inventory[drop(block)] +n (column bottom-up, fix244) |
| `mine(block, n)` | same as collect, plus tool | inventory[drop] +n |
| `craft(item, n)` | ingredients held; table within 4 if 3×3 | inventory[item] +n×yield |
| `smelt(item, n, fuel)` | furnace near or held; inputs and fuel | inventory[item] +n |
| `place(block, near)` | block held | world block at pos == block |
| `equip(item, slot)` | held | slot holds item |
| `eat(item)` | edible held, food < 20 | food up |
| `attack(entity)` | entity within 16; weapon optional | entity gone and drops picked up |
| `toss(item, n)` / `store(item, n, chest)` | held | inventory −n |
| `sleep()` | bed near, night | time skips |
| `explore(direction, distance)` | none | new chunks seen; position moved |
| `retreat()` / `shelter()` | none | no hostiles within 8 / enclosed |

Implementations wrap the existing `skills.js` functions, so nothing is rewritten from zero. Each wrapper returns
`{ok, failureClass, detail}` and never throws past the harness.

### 3.3 Deterministic planner
- **Reuse** `recipe_plan.obtainPlanner` (game-data backward chaining with the `edgeSuccess`, `present` and `known`
  hooks), plus `furnace_recipes.js`, `slot_room.js` (inventory capacity, `capacityPlan`) and `food_backchain.js`.
  Remove `mobSighted` as a permanent source. Mobs become world-memory facts with age and distance.
- Plan = the cheapest action tree that reaches the goal item.
  **Cost = expected seconds ÷ P(success)**, both taken from learned statistics (priors are hand-set constants for
  the first run).
  A missing source becomes a `find`/`explore` node with its own learned cost. It is never a "kill a golem I saw
  once" step.
- **Curriculum = the tech-tree frontier.** That is the cheapest feasible milestone not yet held:
  log → planks → table → wooden_pickaxe → cobblestone → stone_pickaxe → furnace → coal/charcoal → iron_ingot →
  iron_pickaxe → bed / shield / iron armour → ...
  Survival needs (food < 14, night, low health) pre-empt it.

### 3.4 State tracker and verifier
- Typed state: inventory counts, equipment, vitals, position and dimension, time, nearby blocks and entities (a
  summary), and the world-memory nearest of each known resource.
- **VERIFY is the only thing that writes outcomes.** It takes an inventory and world diff over the declared
  effect, with pickup settle time. The result is `TRUE`, `FALSE(failureClass)` or `UNKNOWN`. UNKNOWN (for example,
  interrupted by a reflex) is never counted as success or as failure.
- **Failure classes:**
  - NO_TARGET_IN_RANGE
  - PATH_FAIL
  - TOOL_TIER
  - MISSING_INGREDIENT
  - INVENTORY_FULL
  - INTERRUPTED (reflex or mob)
  - TIMEOUT
  - DIED
  - PRIMITIVE_ERROR

  Each class is attributed to a specific planner edge. For example, NO_TARGET raises the cost of the
  `find`/`present` edge, not of `collect`.

### 3.5 Retry and fallback policy
Same action and same target: at most 2 retries (if PATH_FAIL, blacklist that block position for 10 minutes and pick
the next target). Then replan with the failed edge's cost raised. After 3 replans for the same goal, park the goal
for 15 game minutes, ask the LLM for a reflection (optional), and move on to the next frontier goal. Everything here
is counted, so there are no silent loops. Watchdog: per-action timeout scaled to the declared distance and count.

### 3.6 LLM use (minimal, schema-checked, optional)
- **Goal choice**: only when the frontier has more than one feasible option, or on player chat. The prompt is the
  state summary plus a menu of typed goals (under 1.5k tokens, within 8k context). The output is
  `{"goal":{"verb","item","n"},"why"}`, validated, with a deterministic fallback on timeout (60 s) or invalid output.
- **Chat**: a player request becomes a typed goal, or the bot replies conversationally. Player requests outrank the
  curriculum.
- **Reflection**: after a parked goal, the LLM gets its failure records and returns at most 3 short notes plus an
  optional suggested parameter (for example, "search radius 64 in snowy biomes"). Notes are shown in later prompts.
  A suggestion is tried as a variant with its own statistics, and is adopted only if it verifies better.
- No code generation in v1. Phase 6 (optional): the LLM may compose a *macro* of typed actions for a novel goal. It
  is still verified, and it is never JS.

### 3.7 The learning mechanism (true learning, poison-proof)

| Store | Content | Written by | Used by |
|---|---|---|---|
| `world.json` | resource / station / hazard sightings: {kind, pos, dim, seenAt, lastConfirmed, depleted?} | perception + VERIFY | `find`/`goto` targets; planner `present`/`known`, with decay (confidence half-life ~1 game day; depleted after a verified empty visit) |
| `stats.json` | Beta(α, β) and a time histogram per **(action, target, context)**. Context = tool tier × biome group × day/night | VERIFY only | planner costs; curriculum feasibility |
| `failures.jsonl` | typed failure, edge, position, harness version | VERIFY | blacklists; edge costs; reflection input |
| `macros.json` | sequences of typed actions that reached a goal, keyed by (goal, start-state signature) | admitted after **≥ 2 verified successes** | the planner tries the macro first if its Beta lower bound beats the fresh plan |
| `notes.json` | reflection notes (≤ 50, least-recently-useful evicted) | LLM | prompts only. Never statistics |
| `metrics/YYYY-MM-DD.jsonl` | one compact row per action and per milestone | harness | measurement |

**Anti-poisoning rules.**
1. Only VERIFY writes statistics, macros and depletion. Neither the LLM nor the critic ever does.
2. UNKNOWN outcomes are dropped.
3. World-caused failures are charged to the world edge, not to the skill.
4. Every record carries `harnessVersion`. Statistics from older versions are discounted ×0.5 on a version bump, so
   bugs we fix do not linger.
5. Exponential forgetting (each observation weight 0.98/day) lets the bot recover from bad stretches.
6. Bounded sizes: about 500 world entries per kind, about 100 macros, 50 notes, with retirement when a macro's
   posterior mean falls below 0.5 after ≥ 4 runs.
7. No free text in keys. Goals are always `{verb, item, n}`, so the same goal recurs and its statistics accumulate.

**How learning is measured.**
- Milestone time from a fixed starting condition (respawn or fresh inventory) for log, table, wooden pickaxe,
  cobblestone, stone pickaxe, furnace, iron ingot and iron pickaxe.
- Per-(action, target) success rate by day.
- Wasted time = share of action-seconds with a FALSE verdict.
- Learning is proven when, over ≥ 3 runs in different start areas, milestone times fall and wasted time falls.
  An ablation run with learning stores frozen should be worse.

## 4. What is reused from the current repo

- **Keep:**
  - mineflayer 4.39.0 plus our patch, and the ViaProxy settings (127.0.0.1:25568 → 26.3)
  - `agent.js` connection, MindServer registration (the overlay reads its socket and mindcraft.log)
  - `modes.js` reflexes, `skills.js`/`world.js` primitives with fixes (fix233 findBlock, fix244 column collect,
    fix246 exploreBiome)
  - watchdog (`main_thread_watchdog*`, `event_loop_guard`, `bot_api_timing`), logging, `prompt_cut` (context fitting)
  - `recipe_plan.js`, `furnace_recipes.js`, `slot_room.js`, `slot_effects.js`, `food_backchain.js`, `vitals_model.js`
  - the test harness (mocked bot), and launchd com.mo.icefox unchanged
- **Drop (stays on the legacy brain, untouched):** voyager.js, coder.js, skill_graph.js, needs_produces.js,
  repair_attempt/repair_memory.js, idle_practice.js, practice_rank.js, the critic, `action-code/` and `skills/`.
- **State:** the harness writes `bots/icefox2000/harness/` only. It imports `home.json` and memory.json places
  once. mob_sightings has no positions, so it is ignored. Legacy data (action-code 197 MB, skills 123 MB,
  critic_cases 117 MB, violated_contracts 10 MB) is **archived to a tgz with Mo's OK**, not deleted.
- **Overlay:** add a `harness_state` event (goal, plan, current action, last verdict, top failure, milestone
  timer) next to the existing feed. This is a small server.js change.

## 5. Migration plan

| Phase | Work | Exit test (live unless noted) | Est. |
|---|---|---|---|
| P0 | Freeze: tag `legacy-voyager-final`. Add a `settings.brain` switch (default legacy). Harness skeleton, typed state, action wrappers with `{ok, failureClass}` | unit tests with a mocked bot; legacy unchanged | 0.5 d |
| P1 | VERIFY + failure classes + metrics file; actions find / goto / collect / craft / mine / place / equip / eat / toss | **M0**: harness live, LLM off: 1 verified log collect in ≤ 5 min; overlay shows the action | 1-1.5 d |
| P2 | Planner (obtainPlanner reuse, costs, frontier curriculum), retry/park policy, world memory | **M1**, LLM calls = 0: log ×3 → planks → table → wooden_pickaxe → cobblestone ×3 in **≤ 15 min** from a fresh inventory, 3 of 3 runs, no crash | 1.5 d |
| P3 | smelt, furnace, coal/charcoal, iron; hunger, night and shelter integrated | **M2**: stone_pickaxe → furnace → 3 iron_ingot → iron_pickaxe in **≤ 60 min**, ≥ 2 of 3 runs, food never at 0 | 1.5-2 d |
| P4 | Learning stores: Beta costs, macros, decay, version discount | **Learning test**: 3 M2 runs in different areas; the run-3 median milestone time is ≥ 25% below run 1 and wasted time falls; a frozen-store ablation is slower | 1 d + soak |
| P5 | LLM goal choice + chat + reflection (schema-checked, 60 s timeout, fallback) | 24 h soak: no crash loop; chat requests become typed goals; LLM failures never stall the bot | 1 d |
| P6 (optional) | LLM-composed typed macros for novel goals; iron armour, bed, diamonds | later milestone | later |

**Deploy and rollback.** Each phase merges as a PR and deploys with the usual method (bootout, then bootstrap of
com.mo.icefox, keeping bot-state diffs). Switching to the harness = `settings.brain="harness"` plus an icefox
restart (with Mo's OK). **Rollback = set "legacy" and restart**, a 1-minute job: the legacy code and its state are
untouched. Watch logs for 10 minutes after each deploy and roll back on a crash loop. Hermes stays maintenance-only.

**Total:** about 5-7 working days to M2 plus the learning test. M1 should be visible within about 3 days.

## 6. Risks and mitigations
- Primitive flakiness through ViaProxy: the metrics file shows which action and failure class dominates, so we fix
  primitives by evidence.
- Hostile mobs and night: reflexes first, and P3 adds shelter/sleep to the planner. Deaths are logged as DIED with
  position (world-memory hazard).
- Learning fails to show gains: the ablation exposes it early, so stores can be tuned without touching the planner.
- Testing on the live world spends Mo's world resources. A local test server would isolate that (decision D3).

## 7. Open decisions for Mo
1. **Approve the base and design**: Mindcraft body plus a new typed harness (GITM/Plan4MC/Odyssey pattern, with
   jev-agent's verify discipline). Or the 1-day `planner_only` experiment first?
2. **Code generation off in v1?** Recommended yes. Typed macros come back in P6.
3. **Legacy learned data**: archive about 450 MB to a tgz and stop loading it (recommended), or leave it on disk.
4. **Test server**: may we run a second vanilla 26.3 server locally (another port, normal difficulty, its own
   world) for repeatable M1/M2 runs? This is an install/config change, so it needs his OK. Otherwise all acceptance
   runs happen on the live world.
5. **Goal policy**: a fixed tech-tree curriculum, with the LLM choosing only among feasible goals and chat requests
   on top. Any must-have goals (for example, building, or helping players)?
6. **Overlay**: OK to add the harness panel (goal / plan / action / verdict / milestone timer)?
7. **Who builds it**: the Minecraft Research executor implements and I review and deploy per phase, with Hermes
   paused until P2 passes. Fixes 241/246/247 and the remaining legacy fixes would then stop (no more legacy work
   except crash fixes).
