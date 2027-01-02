// icefox harness brain (settings.brain === 'harness'). Replaces the Voyager code-generation loop with:
//   perceive -> typed state -> goal (survival, then tech-tree ladder) -> deterministic plan -> ONE typed action
//   -> VERIFY (state diff) -> record (learning store) -> replan.
// Design: notes/HARNESS-PLAN-20261203.md (GITM / Plan4MC / Odyssey action+planner pattern; jev-agent VERIFY authority).
// decision 'llm' (default, settings.decision): the LLM chooses each typed action from the legal set (decide.js); the
// planner's step is only an annotated hint and the fallback. decision 'planner': the planner's step runs directly (rollback).
// Player chat is handled by the conversation layer; the harness pauses meanwhile.
import fs from 'node:fs';
import path from 'node:path';
import * as world from '../agent/library/world.js';
import { makeGameData } from './gamedata.js';
import { Planner } from './planner.js';
import { HarnessMemory } from './memory.js';
import { nextLadderGoal, ladderDone, LADDER, NIGHT, entryKey } from './curriculum.js';
import { ACTIONS, TIMEOUT_MIN, nearestBlock, nearestEntity, fluidSources, pourable, collectableCount } from './actions.js';
import { verify } from './verify.js';
import { buildOptions, decide, NO_EFFECT_MS, noEffectKey } from './decide.js';
import { setPortalSite, framePlaced } from './specials.js';
import settings from '../agent/settings.js';
import { scanNearby } from './perception.js';
import * as mc from '../utils/mcdata.js';
import { buildNetherPortal, usePortal, locateStronghold, activateEndPortal, fightDragon, SPECIAL_DONE } from './specials.js';

// Route between dimensions; null if there is no way from here (the end has no exit until the dragon dies).
export function travelSpecial(from, to) {
    if (from === to) return null;
    if (from === 'the_nether') return { special: 'go_overworld', to: 'overworld' };   // any target: back to the hub first
    if (from === 'overworld' && to === 'the_nether') return { special: 'enter_nether', to: 'the_nether' };
    if (from === 'overworld' && to === 'the_end') return { special: 'activate_end_portal', to: 'the_end' };
    return null;
}

// VERIFY for specials. Travel succeeds only in the destination dimension, and a refused landing
// is a failure even when flee failed and the bot is still standing in the target dimension.
export function specialVerified(goal, after, detail = '') {
    if (/landing in \S+ refused/.test(String(detail || ''))) return false;
    if (!goal || !after) return false;
    if (goal.travelTo) return after.dim === goal.travelTo;
    if (goal.special === 'enter_nether') return after.dim === 'the_nether';
    if (goal.special === 'go_overworld') return after.dim === 'overworld';
    return !!(after.specialDone && after.specialDone(goal.special));
}

// Multi-step endgame specials report progress before the completion predicate is true.
// Counting those as hard failures parked locate_stronghold after 3 eye throws and the dragon
// fight after 3 perch attempts.
export function specialInProgress(special, detail, after = {}) {
    const d = String(detail || '');
    if (special === 'locate_stronghold') return /followed eye|eye pointed down|stronghold found|end portal frame in sight/.test(d);
    if (special === 'activate_end_portal') return /placed [1-9]\d* eyes/.test(d);
    if (special === 'kill_ender_dragon') return after.dim === 'the_end' && /dragon still alive|no dragon in sight/.test(d);
    return false;
}

const MIN_STEP_MS = 1500;

// fix252 (idea-1/idea-2, adapted from gta6-xbox-mcp's stall checks + epoch guard): a rolling window of
// verified steps used to break CROSS-STEP loops (see the STALL block in step()). Per-step guards
// already existed (edge bans after 2-3 FALSEs, find-repeat, interrupt-park); those never fire on chains of
// TRUE-but-pointless steps, which is how the live bot burned hours repeating `relocate 120 blocks
// (explore)` (Dec 7-8 log: same label over and over, ~30-50 blocks moved each time, goal never advancing).
// STALL_WINDOW = window length (steps); STALL_REPEAT = identical labels inside it that prove a spin loop;
// STALE_JUMP = a position change larger than this DURING deciding means the world moved (teleport/knockback).
//
// fix270 (live 24 Dec: repeated `explore: STALL — repeated relocate 120 blocks 4x`): after a stall the
// persistent relocate heading is rotated so the next explore does not walk the same blocked line.
const STALL_WINDOW = 6, STALL_REPEAT = 4, STALE_JUMP = 64;

const SPECIALS = {
    build_nether_portal: { fn: buildNetherPortal, min: 6 },
    enter_nether: { fn: (bot, mem) => usePortal(bot, mem, 'nether_portal'), min: 3 },
    go_overworld: { fn: (bot, mem) => usePortal(bot, mem, 'nether_portal'), min: 10 },
    locate_stronghold: { fn: locateStronghold, min: 10 },
    activate_end_portal: { fn: activateEndPortal, min: 5 },
    kill_ender_dragon: { fn: fightDragon, min: 10 },
};
import { setBotApiDurationStore } from '../utils/bot_api_timing.js';
import { setCallDurationStore } from '../models/call_durations.js';
import { setMovementStore } from '../utils/movement_model.js';

const PLAYER_QUIET_MS = 90 * 1000;
const PARK_MS = 15 * 60 * 1000;
const BAN_MS = 10 * 60 * 1000;
// fix248 parks a goal after this many consecutive mode interrupts (hostile-dense escape valve).
export const MODE_INTERRUPT_PARK = 4;

// fix287: NO_GAIN_PARK is the ceiling for the NO-GAIN CHAIN — consecutive mode interrupts that
// all produced zero net gain (gained 0). Self_preservation/self_defense stay enabled (never
// disabled); the chain only says "this goal is not executable while its interruptions keep
// stealing the whole step budget", which is exactly the fix248 hostile-dense evidence, so it
// parks the GOAL (ladder picks another goal/area) rather than banning the label — a banned
// label returns after 10 min and restarts the same chain. Unlike MODE_INTERRUPT_PARK this chain
// is NOT cleared by a transient interrupt or an explore/relocate exemption (live 2 Jan: the
// exempt+clear rule let obsidian:10 loop ~107 find attempts over ~11 h, every interrupt exempt or
// counter-reset, so the 4x park could never fire).
export const NO_GAIN_PARK = 5;

// fix274: read the interrupt source recorded on the action result ({ kind, by }).
export function interruptByLabel(run) {
    const src = run && run.interruptedBy;
    if (!src) return '';
    if (typeof src === 'string') return src;
    return String(src.by || '');
}

// Transient survival pauses (self_preservation / unstuck) are not evidence the step cannot
// work and are not hostile-dense ground. They must not count toward the 4x park.
// fix287: they DO feed the no-gain chain — as CHAIN BREAKERS only when the pause actually
// achieved something (gained > 0: healed, reached safe ground and resumed); a 0-gain cut is
// pure stolen budget, not a rescue.
export function isTransientModeInterrupt(run) {
    return /^mode:(self_preservation|unstuck)$/.test(interruptByLabel(run));
}

// fix287: the per-step no-gain chain members. Every cut of a RUNNING step by a survival mode
// with no gain is stolen budget and feeds the chain (fix274's exempt labels included). A "mode
// took over while deciding" skip never reaches here — step() returns before verify (the step
// never ran), so it can neither feed nor clear the chain.
export function isStolenBudgetInterrupt(run) {
    const by = interruptByLabel(run);
    return !!by && /^mode:(self_preservation|self_defense|unstuck)$/.test(by);
}

// Relocate/explore is how the bot leaves a bad area; parking it after mode interrupts
// traps the bot (live 25 Dec: explore parked 15 min, then immediately re-picked).
export function isExploreRelocate(goal, step) {
    return !!(goal && goal.key === 'explore') || !!(step && step.action === 'relocate');
}

// fix287: the per-step no-gain key. Relocate is the escape route, not a stall target:
// relocates that keep getting interrupted with 0 gain mean the bot never leaves the bad area,
// so the goal that CHOSE the relocate is the thing that must change.
export function noGainKey(goal, step) {
    const base = goal ? goal.key : 'none';
    return (goal && goal.key === 'explore') || (step && step.action === 'relocate') ? `${base}|explore` : `${base}|${step ? step.action : 'none'}`;
}

// fix257: a special that fails may name a remedy (e.g. "walk far away (>=400 blocks)"); the harness runs it on the
// next step to escape the dead zone instead of re-picking the same failing special (live 13 Dec: build_nether_portal
// re-picked for hours with that message while the bot never moved). The cooldown caps how fast a relocate can be
// re-issued (the goal-parking logic then takes over), so an endlessly-bad area can't turn into a tight relocate loop.
const REMEDY_COOLDOWN_MS = 5 * 60 * 1000;
// fix269: deaths within this window after entering a hostile dimension (nether/end) are recorded in badLandings,
// even if the initial scanStandArea passed. This catches deaths from lava/fire the bot walked into post-entry.
const EARLY_DEATH_MS = 60 * 1000;
const BAD_FOOD = new Set(['rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish', 'suspicious_stew', 'chorus_fruit']);
const JUNK = new Set(['dirt', 'gravel', 'andesite', 'diorite', 'granite', 'tuff', 'cobbled_deepslate', 'rotten_flesh', 'wheat_seeds', 'netherrack', 'sand', 'red_sand', 'dandelion', 'poppy', 'short_grass', 'kelp', 'calcite', 'dripstone_block', 'pointed_dripstone', 'flint', 'sandstone', 'mud', 'clay_ball']);
const FOOD_ANIMALS = ['cow', 'pig', 'sheep', 'chicken', 'rabbit', 'mooshroom'];
const FOOD_OF = { cow: 'beef', pig: 'porkchop', sheep: 'mutton', chicken: 'chicken', rabbit: 'rabbit', mooshroom: 'beef' };
const FOOD_GOALS = ['sweet_berries', 'apple', 'carrot', 'potato', 'baked_potato', 'beetroot', 'melon_slice', 'dried_kelp', 'cooked_beef', 'cooked_porkchop', 'cooked_mutton', 'cooked_chicken', 'beef', 'porkchop', 'mutton', 'chicken', 'bread', 'cooked_cod', 'cooked_salmon', 'rotten_flesh'];
const REMEMBER = /(_log|_ore|crafting_table|furnace|chest|_bed|obsidian|lava|water|sand|gravel|clay|end_portal_frame|nether_portal|nether_bricks|soul_sand)$/;
// Hostile detection uses mc.isHostile (vanilla + datapack + unknown living), not a
// vanilla-name regex. Live 24 Dec: 30 mob deaths, mostly "Red Figure", which the
// regex never matched so retreat never fired.

function rotateLog(fp, max, keep) {
    try {
        if (!fs.existsSync(fp) || fs.statSync(fp).size < max) return;
        for (let i = keep; i >= 1; i--) { const src = i === 1 ? fp : `${fp}.${i - 1}`; if (fs.existsSync(src)) fs.copyFileSync(src, `${fp}.${i}`); }
        fs.truncateSync(fp, 0); console.log(`[log] rotated ${fp}`);
    } catch (e) { console.log('[log] rotation failed: ' + e.message); }
}

const VANILLA_DIMS = ['overworld', 'the_nether', 'the_end'];

// fix279: whether a pending dead-zone remedy should run this step. A complete escape waits out the
// cooldown so the pending remedy is kept (not lost) until the cooldown clears; an incomplete escape
// always chains so the escape never stalls mid-way.
export function remedyShouldRun(lastRemedy, remedyLast, now = Date.now()) {
    const incompleteEscape = lastRemedy && lastRemedy.completed === false;
    return Boolean(!remedyLast || now - remedyLast >= REMEDY_COOLDOWN_MS || incompleteEscape);
}

// fix279: whether a stalled step chain should park its goal. Relocate/equip chains park (they have no
// other loop breaker), but a dead-zone escape (remedy:*) may legitimately repeat its hops while the bot
// walks out of the dead zone — parking it would trap the escape.
export function stallShouldPark(step, goalKey, repeats) {
    return ['relocate', 'equip'].includes(step && step.action) && repeats >= STALL_REPEAT && !String(goalKey || '').startsWith('remedy:');
}

export class Harness {
    // opts (tests/simulation): { actions, inventoryOf(bot), scan(bot), dir }
    constructor(agent, opts = {}) {
        this.agent = agent;
        this.opts = opts;
        this.actions = opts.actions || ACTIONS;
        this.isHarness = true;
        this.skills = [];   // coder.js lists learned skill names; the harness has none (no code generation)
        this.running = false;
        this.lastPlayerMsg = 0;
        this.parked = new Map();   // goalKey -> until
        this.bans = new Map();     // "kind:target" -> until
        this.consecutive = new Map(); // stepKey -> consecutive FALSE count
        this.interrupts = new Map();  // fix248: stepKey -> consecutive mode-interrupt UNKNOWNs (hostile-dense area, not a dead end)
        this.noGain = new Map();     // fix287: noGainKey -> consecutive 0-gain mode interrupts (the no-gain chain)
        this.goalFails = new Map();
        this.progressWindow = [];  // fix252: rolling window of verified steps {goal, label, moved, gained} (STALL check in step())
        this.startedAt = Date.now();
        this.trace = [];           // verified steps toward the current goal (for macros)
        this.recent = [];          // last results shown to the LLM: { label, verdict, failure, secs, by }
        this.noEffect = [];        // fix260/fix281: { label, key, t } of steps verified NO_EFFECT in the last NO_EFFECT_MS (key = count-free label)
        this.lastBy = 'planner';
        this.decision = opts.decision || settings.decision || 'llm';
        this.status = { goal: null, plan: [], action: null, verdict: null, note: 'booting' };
        this.dir = opts.dir || `./bots/${agent.name}/harness`;
        this.mem = new HarnessMemory(this.dir);
        this.died = false;
        this.shelteredNight = -1;
        // The shared timing/movement models (action_manager, skills.js, models) need their stores attached; Voyager did
        // this from its progress file. The harness keeps them in its own memory file.
        for (const k of ['botApiDurations', 'callDurations', 'movement']) {
            const v = this.mem.data[k];
            if (!v || typeof v !== 'object' || Array.isArray(v)) this.mem.data[k] = {};
        }
        this._seedTimingFromLegacy(`./bots/${agent.name}/skills/progress.json`);
        setBotApiDurationStore(this.mem.data.botApiDurations);
        setCallDurationStore(this.mem.data.callDurations);
        setMovementStore(this.mem.data.movement);
        if (!globalThis.__voyagerGuard) {
            globalThis.__voyagerGuard = true;
            process.on('uncaughtException', (e) => this.agent.fatal('UNCAUGHT EXCEPTION', e));
            process.on('unhandledRejection', (e) => this.agent.fatal('UNHANDLED REJECTION', e));
        }
        if (!globalThis.__logRotate) { const t = setInterval(() => rotateLog('./logs/mindcraft.log', 25e6, 3), 60e3); t.unref(); globalThis.__logRotate = t; }
        console.log(`[harness] boot: brain=harness, memory ${this.dir}, ladder ${LADDER.length} entries, code generation off`);
    }

    // Movement / API timing bounds are calibration of this machine and server, not learned behaviour: a fresh store made
    // every walk over 0.7 s a "stall" (live 22:06, navigation stalled 738 ms > 674 ms learned). Seed from legacy once.
    _seedTimingFromLegacy(file) {
        try {
            if (!fs.existsSync(file)) return;
            const legacy = JSON.parse(fs.readFileSync(file, 'utf8'));
            let seeded = 0;
            for (const k of ['movement', 'botApiDurations', 'callDurations']) {
                const src = legacy[k]; const dst = this.mem.data[k];
                if (!src || typeof src !== 'object') continue;
                for (const [kind, v] of Object.entries(src)) {
                    const cur = dst[kind];
                    const n = cur && typeof cur.n === 'number' ? cur.n : 0;
                    if (!cur || (typeof v === 'object' && v && typeof v.n === 'number' && v.n > n && n < 1000)) { dst[kind] = JSON.parse(JSON.stringify(v)); seeded++; }
                }
            }
            if (seeded) console.log(`[harness] seeded ${seeded} timing/movement bound(s) from legacy progress`);
        } catch (e) { console.log(`[harness] legacy timing seed skipped: ${e.message}`); }
    }

    get enabled() { return this.mem.data.enabled !== false; }
    setEnabled(v) { this.mem.data.enabled = !!v; this.mem.save(); if (!v) this.agent.actions.stop({ kind: 'player', by: '!voyager off' }).catch(() => {}); }
    notePlayerMessage() { this.lastPlayerMsg = Date.now(); }
    interrupt() {}

    update() {
        if (!this.enabled || this.running) return;
        if (this.idleUntil && Date.now() < this.idleUntil) return;
        const bot = this.agent.bot;
        if (!bot || !bot.entity || !bot.registry) return;
        if (typeof bot.health === 'number' && bot.health <= 0) return;   // dead, awaiting respawn (live 04:22: "health 0/20, eat")
        if (Date.now() - this.lastPlayerMsg < PLAYER_QUIET_MS) return;
        if (!this.agent.isIdle() || this.agent.self_prompter.isActive()) return;
        if (!this.gd) {
            this.gd = makeGameData(bot.registry);
            // The harness owns night shelter (interruptible); the legacy mode's shelterNow ignored interrupts and got the
            // process killed (live 00:11 "refused stop" in mode:night_shelter).
            try { if (bot.modes && bot.modes.exists && bot.modes.exists('night_shelter')) bot.modes.setOn('night_shelter', false); } catch (e) {}
            // First harness boot: the earliest recorded milestone if older than now (stores from before this field).
            const earliest = Object.values(this.mem.data.done || {}).filter(v => typeof v === 'string').sort()[0];
            const fb = this.mem.data.firstBoot;
            if (!fb || (earliest && earliest < fb)) { this.mem.data.firstBoot = earliest && earliest < new Date().toISOString() ? earliest : (fb || new Date().toISOString()); this.mem.save(); }
            setPortalSite(this.mem.data.portalSite);
            bot.on('death', () => { this.died = true; this._recordDeath(bot); });
            bot.on('entityDead', (e) => { if (e && e.name === 'ender_dragon') { this.mem.data.dragonDead = new Date().toISOString(); this.mem.save(); console.log('[harness] MILESTONE ender_dragon killed'); } });
        }
        this.running = true;
        const t0 = Date.now();
        this.step().catch(e => {
            console.error(`!!! [harness] step error: ${e && e.stack ? e.stack : e}`);
            this.mem.logEvent('errors', { error: String(e && e.message || e) });
        }).finally(() => {
            this.running = false;
            // Instant steps (no-op finds, failed plans) must not spin: at most ~1 step/s (live 22:35: 30 steps/s).
            if (Date.now() - t0 < MIN_STEP_MS && !this.opts.noThrottle) this.idleUntil = Math.max(this.idleUntil || 0, t0 + MIN_STEP_MS);
        });
    }

    // After a death: where, when and what was lost (from the last inventory seen alive), so the ladder (which reads the
    // real inventory) and the LLM both know, and a recent drop pile within reach can be recovered.
    _recordDeath(bot) {
        const seen = this._lastSeen;
        // fix276: mineflayer emits 'death' while the entity is still at the death cell
        // (health.js: emit before respawn). _lastSeen is only refreshed by snapshot(), which
        // does not run while a mode/action is busy — live death 2 recorded y=43 from an
        // earlier idle snapshot while the bot actually drowned at y=13.
        const live = bot && bot.entity && bot.entity.position;
        const liveOk = !!(live && Number.isFinite(live.x) && Number.isFinite(live.y) && Number.isFinite(live.z));
        if (!liveOk && !seen) return;
        const pos = liveOk ? live : seen.pos;
        const dim = String((bot && bot.game && bot.game.dimension) || (seen && seen.dim) || 'overworld').replace('minecraft:', '');
        const inv = (seen && seen.inv) || {};
        let lava = false;
        try { const b = bot.blockAt(pos); lava = !!b && /lava/.test(b.name); } catch (e) {}
        this.mem.data.lastDeath = { t: Date.now(), pos: { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) }, dim, inv, lava };
        this.mem.markDeath(pos, dim);   // fix246 R2: cluster deaths per spot (kill-zone distrust, see memory.js)

        // fix269: if the bot died shortly after entering a hostile dimension (the_nether, the_end),
        // record the portal landing column in badLandings so the portal is avoided on rebuild.
        // This catches deaths that happen AFTER scanStandArea passed (e.g., the bot walked into lava
        // 18s after entry). "Shortly after" = within EARLY_DEATH_MS of the dimension visit timestamp.
        this._recordEarlyDimensionDeath(dim, pos);

        this.mem.save();
        console.log(`[harness] death recorded at ${this.mem.data.lastDeath.pos.x},${this.mem.data.lastDeath.pos.y},${this.mem.data.lastDeath.pos.z} (${dim})${lava ? ' in lava' : ''}`);
    }

    // fix269: record an early death in a hostile dimension as a bad landing (even if scanStandArea passed).
    _recordEarlyDimensionDeath(dim, pos) {
        if (dim !== 'the_nether' && dim !== 'the_end') return;
        const visited = this.mem.data.visited && this.mem.data.visited[dim];
        if (!visited) return;
        const entryTime = new Date(visited).getTime();
        const now = Date.now();
        if (now - entryTime > EARLY_DEATH_MS) return;
        // The death happened shortly after entering this dimension — the portal landing is hazardous.
        const landCol = world.normaliseLanding(pos, dim);
        if (!landCol) return;
        this.mem.data.badLandings = this.mem.data.badLandings || [];
        if (!this.mem.data.badLandings.some(b => b.dim === dim && Math.hypot(b.x - landCol.x, b.z - landCol.z) < 8)) {
            this.mem.data.badLandings.push({ x: landCol.x, z: landCol.z, dim });
            if (this.mem.data.badLandings.length > 12) this.mem.data.badLandings.splice(0, this.mem.data.badLandings.length - 12);
            console.log(`[harness] fix269: recorded bad landing at ${landCol.x},${landCol.z} (${dim}) — died ${Math.round((now - entryTime) / 1000)}s after entry`);
        }
    }

    // ---- perception -------------------------------------------------------------------------------------------
    // fix252 (idea-2 'epoch guard', adapted): returns a reason string when the world moved while an action was being
    // decided. `state` is the snapshot taken BEFORE deciding; compared against the live bot right before executing.
    // Cheap by design: reads live fields only (no scan), so it adds no LLM or perception load.
    _staleContext(bot, state) {
        if (!bot.entity) return 'bot is dead';
        if (this.died) return 'bot died while deciding';
        const dim = String(bot.game && bot.game.dimension || 'overworld').replace('minecraft:', '');
        if (state.dim && dim !== state.dim) return `dimension ${state.dim} -> ${dim}`;
        if (state.pos && bot.entity.position && bot.entity.position.distanceTo(state.pos) > STALE_JUMP) {
            return `position jumped more than ${STALE_JUMP} blocks while deciding`;
        }
        return null;
    }

    async snapshot() {
        const bot = this.agent.bot;
        const mem = this.mem;
        const dim = String(bot.game && bot.game.dimension || 'overworld').replace('minecraft:', '');
        const t0 = Date.now();
        const blocks = this.opts.scan ? await this.opts.scan(bot) : await scanNearby(bot, { r: 24, dy: 12 });
        const scanMs = Date.now() - t0;
        if (scanMs > 3000) console.log(`[harness] slow scan ${scanMs} ms`);
        const here = bot.entity.position;
        for (const [name, v] of blocks) if (REMEMBER.test(name)) mem.rememberBlock(name, v.pos, dim);
        const ents = new Map();
        for (const e of Object.values(bot.entities)) {
            if (!e || e === bot.entity || !e.name || !e.position) continue;
            const d = e.position.distanceTo(here);
            if (d <= 32 && (!ents.has(e.name) || d < ents.get(e.name))) ents.set(e.name, d);
        }
        const within = (name, rad) => { const v = blocks.get(name); return !!v && v.d2 <= rad * rad; };
        const withinFamily = (name, rad) => { for (const n of familyOf(name, blocks)) if (within(n, rad)) return true; return false; };
        const st = {
            inv: this.opts.inventoryOf ? this.opts.inventoryOf(bot) : world.getInventoryCounts(bot),
            pos: here.clone(),
            food: bot.food, health: bot.health,
            oxygen: typeof bot.oxygenLevel === 'number' ? bot.oxygenLevel : 20,
            headInWater: (() => { try { const eye = bot.blockAt(here.offset(0, 1.62, 0)); const head = bot.blockAt(here.offset(0, 1, 0)); const wet = (b) => !!b && (b.name === 'water' || b.name === 'bubble_column' || b.isWaterlogged === true || !!(b.getProperties && b.getProperties().waterlogged)); return wet(eye) || wet(head); } catch (e) { return false; } })(),
            time: bot.time ? bot.time.timeOfDay : 0,
            dim, scanMs,
            emptySlots: bot.inventory.emptySlotCount(),
            blocks, ents,
            present: (b) => within(b, 32),
            known: (b) => !!mem.knownBlock(b, here, 256, dim),
            stationNear: (name) => within(name, 12),
            entityNear: (name) => ents.has(name),
            // Logs: any species counts (the planner re-picks the species in sight). Everything else: the exact block the
            // planner asked for, else find says TRUE while the planner still lacks it (live 22:35: find deepslate_coal_ore loop).
            sees: (kind, target) => kind === 'entity' ? ents.has(target) : (/_log$/.test(target) ? withinFamily(target, 48) : within(target, 48)),
        };
        st.gearNext = (() => { try { return gearToEquip(bot); } catch (e) { return null; } })();
        // fix284: the ONLY way find/pour/collect count a block: cells that actCollect would refuse to mine
        // (portal frame, lava-bound, previously-failed) are not "collectable" and no longer verify TRUE.
        const collCache = new Map();
        st.collectable = (name, rad = 48) => {
            const k = `${name}@${rad}`;
            if (!collCache.has(k)) { let v; try { v = collectableCount(bot, name, rad); } catch (e) { v = -1; } collCache.set(k, v); }
            return collCache.get(k);
        };
        let pl = null;
        st.pourableLava = () => { if (pl === null) { try { pl = fluidSources(bot, 'lava', 32).some(b => pourable(bot, b)); } catch (e) { pl = true; } } return pl; };
        st.framePlaced = framePlaced(bot);
        st.death = deathInfo(this.mem.data.lastDeath, st);
        if (st.death) st.death.trust = this.mem.deathTrust(st.death.pos, st.death.dim);   // fix246 R2: kill-zone distrust
        if (!(typeof st.health === 'number' && st.health <= 0)) this._lastSeen = { inv: { ...st.inv }, pos: here.clone(), dim };
        st.specialDone = (name) => !!(SPECIAL_DONE[name] && SPECIAL_DONE[name](st, mem));
        st.everDone = (key) => !!(mem.data.done && mem.data.done[key]);
        return st;
    }

    _pushRecent(r) {
        r.t = Date.now(); this.recent.push(r); if (this.recent.length > 30) this.recent.shift();
        // Learning: which LLM choices worked (verified), next to the planner fallback's record.
        const L = this.mem.data.llm || (this.mem.data.llm = { llm: 0, fallback: 0, msSum: 0, msN: 0, ok: {}, fail: {} });
        const bucket = r.verdict === 'TRUE' ? L.ok : r.verdict === 'FALSE' ? L.fail : null;
        if (bucket) bucket[r.by] = (bucket[r.by] || 0) + 1;
    }
    _llmStat(d) {
        const L = this.mem.data.llm || (this.mem.data.llm = { llm: 0, fallback: 0, msSum: 0, msN: 0, ok: {}, fail: {} });
        L[d.by] = (L[d.by] || 0) + 1;
        L.msSum += d.ms || 0; L.msN += 1;
        if ((L.llm + L.fallback) % 10 === 0) console.log(`[harness] LLM stats: ${L.llm} chosen by LLM, ${L.fallback} fallback, avg ${Math.round(L.msSum / Math.max(1, L.msN))} ms; verified TRUE ${JSON.stringify(L.ok)} FALSE ${JSON.stringify(L.fail)}`);
    }

    _banned(kind, target) { const u = this.bans.get(`${kind}:${target}`); return u !== undefined && u > Date.now(); }
    _isParked(key) { const u = this.parked.get(key); return u !== undefined && u > Date.now(); }

    planner(state) {
        return new Planner({
            gd: this.gd, present: state.present, known: state.known, entityNear: state.entityNear,
            stationNear: state.stationNear, banned: (k, t) => this._banned(k, t),
            edgeCost: (k, t) => this.mem.edgeCost(k, t),
            pourable: state.pourableLava ? () => state.pourableLava() : undefined,
        });
    }

    // ---- goal policy: survival first, then the ladder -----------------------------------------------------------
    survivalStep(state) {
        const bot = this.agent.bot;
        // Datapack dimensions (A Breach Happened 'abh:void' etc.) are not part of the game ladder: nothing can be
        // mined or placed there (adventure mode, interaction range -1e6) and the floor is an invisible barrier
        // plane at y 32 — the "walking on air" Mo saw at 01:15. Leave first (abh:void exits on sneak).
        if (state.dim && !VANILLA_DIMS.includes(state.dim)) return { step: { action: 'leaveDim', target: state.dim }, why: `in datapack dimension ${state.dim}` };
        // Breath: head under water and air running down -> get out of the water before anything else (drowning was the
        // most common death on 3-4 Dec; the old reflex only fires at half air and harness steps could cut it).
        if (state.headInWater && state.oxygen < 18) return { step: { action: 'surface', target: 'air' }, why: `under water, air ${state.oxygen}/20` };
        const hostile = Object.values(bot.entities).find(e => e && mc.isHostile(e) && e.position && e.position.distanceTo(bot.entity.position) < 12);
        if (hostile && (state.health <= 10 || mc.shouldDisengage(bot))) return { step: { action: 'retreat', target: hostile.name || 'hostile' }, why: `health ${state.health}, ${hostile.name || 'hostile'} near` };
        // Health only regenerates with food >= 18: when hurt, top up food so health comes back (live 01:35: health 4,
        // food 15-16 for minutes, then died on a long trek).
        if (state.health <= 12 && state.food < 18) {
            const edible = this._bestFood(state.inv, state.food);
            if (edible) return { step: { action: 'eat', item: edible, target: edible }, why: `health ${state.health}, food ${state.food}/20: eat to regenerate` };
            // Badly hurt with nothing to eat: health cannot come back until food >= 18, so getting food comes first
            // (live 02:05: health 3.3, food 15, only raw kelp; the ladder kept going for obsidian).
            if (state.health <= 8) {
                const animal = FOOD_ANIMALS.find(a => state.entityNear(a) && !this._banned('kill', a));
                if (animal) return { step: { action: 'kill', entity: animal, item: FOOD_OF[animal], count: 1 }, why: `health ${state.health}, no food: ${animal} in sight` };
                // fix288: deep underground a food search (find carrots on a cave floor, hunt an
                // animal down a cave) keeps the bot in the lethal band that just killed it — no
                // regen at 4 HP, saturation 0. Climbing toward daylight (actSurface) ends the
                // trapped-in-a-cave loop: surface has food, mobs are visible far away, and the
                // health-regen rule (food >= 18) can be met there. Only runs while underground.
                const pos = bot.entity.position;
                if (pos.y < 62 && state.dim === 'overworld') return { step: { action: 'surface', target: 'air' }, why: `health ${state.health}, deep underground: climb to the surface before the food search` };
                const g = this._foodGoal(state);
                if (g) return { goal: g, why: `health ${state.health}, food ${state.food}/20, no food held: get food to regenerate` };
            }
        }
        if (state.food <= 14) {
            const edible = this._bestFood(state.inv, state.food);
            if (edible) return { step: { action: 'eat', item: edible, target: edible }, why: `food ${state.food}/20` };
            // An animal in sight is food now; otherwise only go looking when hunger is serious (<= 6), so a food
            // search in a barren biome does not starve the tech tree (live 21:40: food 8 -> "find cow" on a snowy beach).
            const animal = FOOD_ANIMALS.find(a => state.entityNear(a) && !this._banned('kill', a));
            if (state.food <= 12 && animal) {
                const item = FOOD_OF[animal];
                return { step: { action: 'kill', entity: animal, item, count: 1 }, why: `food ${state.food}/20, ${animal} in sight` };
            }
            if (state.food <= 6) {
                const g = this._foodGoal(state);
                if (g) return { goal: g, why: `food ${state.food}/20, no food held` };
                // Barren area (no food plan, every food search banned or parked): move on to fresh ground, once per 3 min.
                if (!this._lastRelocate || Date.now() - this._lastRelocate > 180000) {
                    this._lastRelocate = Date.now();
                    return { step: { action: 'relocate', target: 'food', dist: 120 }, why: `food ${state.food}/20, nothing to eat here` };
                }
            }
        }
        // Wear what we made: better armour into its slot, a shield into the off-hand (live 23:33: chestplate crafted,
        // carried, never worn; the bot died to a zombie minutes later).
        const gear = gearToEquip(bot);
        if (gear && !this._banned('equip', gear)) return { step: { action: 'equip', item: gear, target: gear }, why: `wear ${gear}` };
        if (state.dim === 'overworld' && NIGHT(state.time) && state.pos.y > 55) {
            const night = Math.floor(bot.time.age / 24000);
            if (this.shelteredNight !== night && (state.inv.cobblestone || 0) + (state.inv.dirt || 0) >= 0) {
                this.shelteredNight = night;
                return { step: { action: 'shelter', target: 'night' }, why: `night (time ${state.time})` };
            }
        }
        if (state.emptySlots <= 2 || this.forceToss) {
            // fix269: defer non-urgent housekeeping (tossJunk/depositChest) in hostile dimensions right after entry.
            // The bot should prioritize Nether/End survival (avoid lava, hunt blazes) over walking away to toss junk.
            // This window matches EARLY_DEATH_MS: if death would record a bad landing, it's too early for housekeeping.
            const inHostile = state.dim === 'the_nether' || state.dim === 'the_end';
            const visitedAt = this.mem.data.visited && this.mem.data.visited[state.dim];
            const entryAge = visitedAt ? Date.now() - new Date(visitedAt).getTime() : Infinity;
            if (inHostile && entryAge < EARLY_DEATH_MS) {
                // Recently entered a hostile dimension — skip housekeeping to let survival/progression take priority.
                this.forceToss = true;   // retry next step after the grace period
            } else {
                this.forceToss = false;
                // Toss a batch (hysteresis: up to >= 6 free slots), then walk away from the pile (live 22:50: tossing
                // one stack at the bot's feet re-collected it next step, dirt/diorite forever).
                const items = junkBatch(state.inv, Math.max(1, TOSS_TARGET_FREE - state.emptySlots));
                if (items.length) return { step: { action: 'tossJunk', item: items[0].item, count: items[0].count, items, target: 'junk' }, why: `inventory nearly full (${state.emptySlots} free)` };
                // fix264: no junk to toss — the inventory is full of kept items (ores, ingots, blocks). Deposit the
                // surplus kept items into the nearest chest instead of failing the collect with INVENTORY_FULL. When no
                // chest is within 32 blocks, keep the current behavior (the deposit step reports NO_TARGET) — never
                // silently toss kept items.
                // fix270 (live 24 Dec: 5/5 depositChest failed with "no chest within 32"): check chest
                // presence BEFORE proposing the action. The harness was proposing depositChest without
                // verifying a chest was reachable, wasting turns on guaranteed failures.
                if (state.emptySlots === 0) {
                    const dep = depositCandidates(state.inv, state.food, Object.keys(this.agent.bot.registry.foodsByName || {}));
                    if (dep.length && chestInReach(this.agent.bot, state, 32)) {
                        return { step: { action: 'depositChest', items: dep, target: 'chest' }, why: `inventory full of kept items (${state.emptySlots} free)` };
                    }
                }
            }
        }
        return null;
    }

    _bestFood(inv, food) {
        const foods = this.agent.bot.registry.foodsByName || {};
        let best = null, bp = -1;
        for (const [name, c] of Object.entries(inv)) {
            if (!c || !foods[name]) continue;
            if (BAD_FOOD.has(name) && food > 6) continue;
            const p = foods[name].foodPoints || 0;
            if (p > bp) { bp = p; best = name; }
        }
        return best;
    }

    _foodGoal(state) {
        const pl = this.planner(state);
        let best = null;
        for (const item of FOOD_GOALS) {
            if (this._isParked(`food:${item}`)) continue;
            const r = pl.plan({ item, count: 2 }, state.inv);
            if (r.ok && (!best || r.cost < best.cost)) best = { item, count: 2, key: `food:${item}`, cost: r.cost };
        }
        return best;
    }

    // ---- one step ------------------------------------------------------------------------------------------------
    async step() {
        const bot = this.agent.bot;
        // fix252: the per-step death flag must start clean or _staleContext would drop every action after
        // one death (VERIFY still sees a death DURING the run because this is reset before, not after, decide).
        this.died = false;
        const state = await this.snapshot();
        let goal = null, step = null, why = '';
        const surv = this.survivalStep(state);
        if (surv && surv.step) { step = surv.step; why = surv.why; goal = { key: `survive:${step.action}`, item: step.item || step.target }; }
        else if (surv && surv.goal) { goal = surv.goal; why = surv.why; }
        let forced = false;
        // fix257: a special that just failed named a remedy (e.g. "walk far away (>=400 blocks)"); run it on the next
        // step to escape the dead zone instead of re-picking the same failing special (live 13 Dec:
        // build_nether_portal re-picked for hours with that message while the bot never moved).
        if (!goal && this._pendingRemedy) {
            const rm = this._pendingRemedy;
            // Cooldown stops a completed escape from becoming a tight relocate loop. A partial or
            // interrupted escape is still in progress: chaining another remedy must not wait 300s
            // (live 24-25 Dec: relocate 400 moved 199, cooldown skipped the follow-up, portal parked).
            if (remedyShouldRun(this._lastRemedy, this._remedyLast)) {
                this._pendingRemedy = null; // consume only when the escape actually runs (fix279)
                this._remedyLast = Date.now();
                this._activeRemedy = rm;
                step = { action: rm.action, target: rm.target || 'explore', dist: rm.dist, avoid: rm.avoid };
                goal = { key: `remedy:${rm.action}`, item: rm.target };
                why = `remedy after failed special: ${rm.why || rm.action}`;
                forced = true;
                console.log(`[harness] REMEDY ${rm.action} ${rm.dist} blocks -> ${rm.target || 'explore'} (no LLM) — ${rm.why || rm.action}`);
            } else {
                // fix279: keep _pendingRemedy when the cooldown skips this step, so the dead-zone
                // escape is not silently lost; it is retried on the next step once the cooldown clears.
                console.log(`[harness] remedy for failed special skipped (cooldown < ${REMEDY_COOLDOWN_MS / 1000}s)`);
            }
        }
        if (!goal) {
            this._markMilestones(state);
            goal = nextLadderGoal(state, (k) => this._isParked(k));
            if (!goal) {
                // The Nether is not a place to idle: a parked pearl/eye goal used to return null
                // (later specials blocked) and the bot never walked back through the portal.
                if (state.dim === 'the_nether' && !this._isParked('special:go_overworld')) {
                    goal = { special: 'go_overworld', key: 'special:go_overworld', travelTo: 'overworld' };
                    why = 'ladder cannot proceed in the_nether: return to overworld';
                } else {
                    this._idle('ladder exhausted or all parked'); return;
                }
            } else why = 'tech tree';
        }
        if (goal.dim && goal.dim !== state.dim) {
            // Wrong dimension for this goal: travel first (overworld is the hub: nether and end portals both start there).
            const travel = travelSpecial(state.dim, goal.dim);
            if (!travel) {
                console.log(`[harness] goal ${goal.key} needs ${goal.dim} but no route from ${state.dim}; parked 15 min`);
                this.parked.set(goal.key, Date.now() + PARK_MS); return;
            }
            if (this._isParked(`special:${travel.special}`)) {
                // The travel step is parked: park the goal that needs it too, so the ladder moves on instead of
                // re-issuing the parked travel every cycle (live 01:30: enter_nether "parked" then retried at once).
                console.log(`[harness] goal ${goal.key} needs ${goal.dim} but special:${travel.special} is parked; parked 15 min`);
                this.parked.set(goal.key, Date.now() + PARK_MS); return;
            }
            why = `${goal.key} needs ${goal.dim}`;
            goal = { special: travel.special, key: `special:${travel.special}`, travelTo: travel.to };
        }
        let plan = [];
        if (!goal.special && !step) {
            const r = this.planner(state).plan({ item: goal.item, count: goal.count }, state.inv);
            if (!r.ok || r.steps.length === 0) {
                console.log(`[harness] no plan for ${goal.key}: ${r.reason || 'empty plan'}; parked 15 min`);
                this.mem.logEvent('failures', { goal: goal.key, failure: 'NO_PLAN', detail: r.reason });
                this.parked.set(goal.key, Date.now() + PARK_MS);
                this._status(goal, [], null, 'NO_PLAN', r.reason);
                return;
            }
            plan = r.steps; step = plan[0];
        }
        this.lastBy = 'planner';
        // Reflexes (out of air, about to die with a mob near) are not deliberated: a human just does them.
        const reflex = step && ['surface', 'retreat'].includes(step.action);
        if (reflex) console.log(`[harness] DECIDE reflex ${stepLabel(step)} — ${why} (0 ms, no LLM)`);
        if (this.decision === 'llm' && !reflex && !forced) {
            // The agent chooses: the planner's step (or survival step / special) is only the [hint] among legal actions.
            const hint = goal.special ? { special: goal.special, goalKey: goal.key, travelTo: goal.travelTo } : { step, goalKey: goal.key };
            const options = buildOptions(this, state, hint, { stepLabel, stepTarget });
            const goalLine = `${goal.key} (${why})${plan.length ? '; planner: ' + plan.slice(0, 6).map(stepLabel).join(' > ') : ''}`;
            this._status(goal, plan, 'thinking…', null, `choosing among ${options.length} actions`);
            const model = this.opts.model || (this.agent.prompter && this.agent.prompter.chat_model);
            const d = await decide(model, this, state, options, { recent: this.recent, goalLine, timeoutMs: this.opts.llmTimeoutMs });
            this._llmStat(d);
            const o = d.option;
            const reason = d.by === 'llm' ? d.reason : `fallback (${d.why})`;
            console.log(`[harness] DECIDE ${d.by} ${o.label} — ${reason} (${d.ms} ms, ${options.length} options${o.hint ? ', = hint' : ''})`);
            this.mem.logEvent('decisions', { by: d.by, label: o.label, hint: !!o.hint, reason, ms: d.ms, options: options.length });
            this.lastBy = d.by;
            this.lastReason = reason;
            if (!o.hint) {
                why = `chosen by LLM: ${reason}`;
                if (o.special) goal = { special: o.special, key: o.goalKey || `special:${o.special}`, travelTo: o.travelTo };
                else { step = o.step; plan = [step]; goal = { key: o.goalKey || `llm:${o.label}`, item: step.item || step.target }; }
            } else if (d.by === 'llm') why = `${why}; LLM: ${reason}`;
        }
        // A mode (self_preservation surfacing, self_defense, ...) may have started while the LLM was thinking; starting
        // the step now would interrupt it (live 03:18: "harness:fill bucket trying to interrupt mode:self_preservation"
        // while drowning, then death). Reflexes win: skip this step and decide again when idle.
        if (this.agent.isIdle && !this.agent.isIdle()) { console.log(`[harness] a mode took over while deciding; skipping ${goal.special ? 'special ' + goal.special : stepLabel(step)}`); return; }
        // fix252 (idea-2 'epoch guard', adapted): a decided action is STALE if the world it was decided against
        // changed while the LLM was thinking (died, respawned, changed dimension, or teleported far — knockback
        // into water/lava counts). Re-check before executing; drop the action and re-decide on the next tick.
        const stale = this._staleContext(bot, state);
        if (stale) { console.log(`[harness] context changed while deciding (${stale}); dropping ${goal.special ? 'special ' + goal.special : stepLabel(step)}, replanning`); return; }
        // fix274: parked goals/steps must not run even if the LLM (or a stale hint) named them.
        if (goal && this._isParked(goal.key)) {
            console.log(`[harness] goal ${goal.key} is parked; skipping ${goal.special ? 'special ' + goal.special : (step ? stepLabel(step) : 'step')}`);
            return;
        }
        if (goal.special) { await this._runSpecial(goal, state, why); return; }
        const label = stepLabel(step);
        console.log(`[harness] goal ${goal.key} (${why}); plan ${plan.length ? plan.map(stepLabel).join(' > ') : label}; doing ${label}`);
        this._status(goal, plan, label, null, why);
        const fn = this.actions[step.action];
        if (!fn) throw new Error(`[harness] no action ${step.action}`);
        this.died = false;
        const t0 = Date.now();
        let detail = '', ownOutput = '';
        const run = await this.agent.actions.runAction(`harness:${label}`, async () => {
            const r = await interruptible(bot, () => fn(bot, step, ['find', 'hunt', 'relocate', 'fill', 'pour'].includes(step.action) ? this.mem : this.gd));
            detail = r && r.detail || '';
            ownOutput = r && r.ownOutput || '';
        }, { timeout: TIMEOUT_MIN[step.action] || 2 });
        const secs = (Date.now() - t0) / 1000;
        if (!bot.entity) return;
        const after = await this.snapshot();
        const v = verify(step, state, after, { died: this.died, interrupted: run.interrupted, timedout: run.timedout, output: `${detail}\n${run.message || ''}`, ownOutput });
        const target = stepTarget(step);
        const learnable = !['shelter', 'retreat', 'relocate', 'equip'].includes(step.action);
        // fix248: mode-interrupt UNKNOWNs are not evidence an action cannot work (hostile-dense ground re-arms the
        // reflexes every few seconds) — feeding them into the stats drove find/kill-blaze p to 0.05 and filled the
        // LLM state with "Fighting magma_cube/creaking mannequin…" noise. Only verified FALSE (and TRUE) is learned.
        if (learnable && v.failure !== 'INTERRUPTED') this.mem.record(step.action, target, v.verdict, secs);
        const out = String(run.message || '').replace(/\s+/g, ' ').slice(-240);
        this._pushRecent({ label, verdict: v.verdict, failure: v.failure, secs: Math.round(secs), by: this.lastBy, detail: String(detail || '').slice(0, 90), pos: state.pos ? state.pos.clone() : null });
        console.log(`[harness] VERIFY ${label}: ${v.verdict}${v.failure ? ' ' + v.failure : ''}${run.interrupted && run.interruptedBy ? ' by ' + String(run.interruptedBy.by || run.interruptedBy.kind || run.interruptedBy) : ''} gained ${v.gained} in ${secs.toFixed(1)}s; p=${this.mem.successRate(step.action, target).toFixed(2)}; ${detail}`);
        this.mem.logEvent('actions', { goal: goal.key, action: step.action, target, verdict: v.verdict, failure: v.failure, gained: v.gained, secs: Math.round(secs), pos: fmtPos(state.pos), detail, out });
        this._recordRemedyOutcome(goal, step, state, after, run, v);
        // fix252 (idea-1 'stall check'): CROSS-STEP loop breaker for TRUE-but-pointless step chains. Per-step
        // breakers (edge ban after 2-3 FALSEs, find-repeat) only fire on FAILING chains; the live 7-8 Dec chain was
        // all-TRUE `relocate 120 blocks (explore)` hops (goal 'explore' repeating, ~30-50 blocks moved per hop, the
        // goal never advancing) and nothing counted those. Rule (tested by test/fix252-stall-window.test.js): if the
        // SAME step label ran >= STALL_REPEAT times inside the last STALL_WINDOW steps and the action feeds no stats
        // (relocate/equip have no other loop breaker), the goal is STALLED: park it 15 min, block re-offering that
        // label, and record WHY (the note reaches the next LLM prompt through the NOTES section in buildPrompt).
        // fix274: interrupted relocates are not a TRUE-but-pointless stall; counting them parked
        // explore after four mode:self_preservation cuts (live 25 Dec).
        if (v.failure !== 'INTERRUPTED') {
            this.progressWindow.push(label);
            if (this.progressWindow.length > STALL_WINDOW) this.progressWindow.shift();
            if (this.progressWindow.length >= STALL_REPEAT) {
                const w = this.progressWindow;
                const repeats = w.filter(l => l === label).length;
                // Only progress-chase chains park here — parking a survival reflex (retreat/shelter) would take
                // protection away from the bot; failing chains already end via the ban/goalFails breakers above.
                // fix279: a dead-zone escape (remedy:relocate) may legitimately repeat its hops while
                // the bot walks out of the dead zone; parking it would trap the escape, so exempt
                // remedy: goals from the stall parker.
                if (stallShouldPark(step, goal && goal.key, repeats)) {
                    this.parked.set(goal.key, Date.now() + PARK_MS);
                    this.progressWindow.length = 0;
                    // fix270: rotate the persistent relocate heading so the next explore after the
                    // park does not walk the same blocked line that just stalled.
                    if (step.action === 'relocate' && this.mem.data.relocateHeading != null) {
                        this.mem.data.relocateHeading = (this.mem.data.relocateHeading + Math.PI / 2) % (Math.PI * 2);
                    }
                    // the real escape lever: buildOptions hides this label while the stall block is active
                    const whyStall = `repeated ${label} ${repeats}x in ${w.length} steps (no progress toward any goal)`;
                    this.stallBlock = { label, reason: whyStall, until: Date.now() + PARK_MS };
                    this.mem.addNote(`${goal.key}: STALL — ${whyStall}; goal parked 15 min`);
                    console.log(`[harness] STALL ${goal.key}: ${whyStall}; goal parked 15 min`);
                    this.mem.logEvent('failures', { goal: goal.key, action: step.action, target, verdict: 'STALL', failure: 'NO_PROGRESS', pos: fmtPos(state.pos), detail: whyStall });
                }
            }
        }
        const sk = `${goal.key}|${label}`;
        if (v.verdict === 'TRUE' && step.action === 'find') {
            // A find that keeps succeeding while the plan never advances is a loop: ban that find after 3 in a row.
            const n = this.findRepeat && this.findRepeat.sk === sk ? this.findRepeat.n + 1 : 1;
            this.findRepeat = { sk, n };
            if (n >= 3) {
                this.bans.set(`find:${step.target}`, Date.now() + BAN_MS); this.findRepeat = null;
                console.log(`[harness] ${label} succeeded ${n}x with no progress; edge find:${step.target} banned 10 min`);
                this.mem.logEvent('failures', { goal: goal.key, action: 'find', target: step.target, verdict: 'LOOP', failure: 'NO_PROGRESS', pos: fmtPos(state.pos) });
            }
        } else if (v.verdict === 'TRUE') this.findRepeat = null;
        if (v.failure === 'INVENTORY_FULL') this.forceToss = true;
        if (v.verdict === 'NO_EFFECT') {
            // fix260: record the label so buildOptions hides it for NO_EFFECT_MS (eat dried_kelp 10x with food
            // stuck at 16: the mode interrupt cancelled each eat, verify saw no change, and the LLM kept
            // re-picking it). The option returns after the window so a recovered action can still be retried.
            // fix281: also store the count-free key so a re-planned step with a different count
            // ("toss 23 cobblestone" after "toss 22 cobblestone") is hidden too.
            this.noEffect.push({ label, key: noEffectKey(label), t: Date.now() });
            console.log(`[harness] ${label} verified NO_EFFECT — hidden from options for ${Math.round(NO_EFFECT_MS / 60000)} min`);
        }
        if (v.verdict === 'TRUE') {
            this.consecutive.delete(sk);
            this.interrupts.delete(sk);
            this.goalFails.delete(goal.key);
            this.trace.push(step);
        } else {
            // FALSE and UNKNOWN both count toward breaking a retry loop; only FALSE is learned (stats above).
            this.mem.logEvent('failures', { goal: goal.key, action: step.action, target, verdict: v.verdict, failure: v.failure, by: run.interruptedBy ? String(run.interruptedBy.by || run.interruptedBy.kind || run.interruptedBy) : null, pos: fmtPos(state.pos), detail, out });
            if (v.failure === 'INTERRUPTED') {
                // fix248: an UNKNOWN cut off by a survival mode is NOT a verified dead end. Hostile-dense ground
                // (nether fortress/basalt: ghasts, magma cubes) re-arms self_defense constantly, so counting these
                // froze the goal chain after 2-3 interrupts (live 7 Dec: find/hunt blaze ~145/190 attempts
                // INTERRUPTED, 0 blaze rods in ~74 h; the p-stat and the LLM state were polluted too).
                //
                // fix274 exempted transient (self_preservation/unstuck) + explore/relocate interrupts and cleared
                // both counters; fix287 removes the CLEAN-SLATE exemption (live 2 Jan: obsidian:10 looped ~11 h —
                // SP cuts cleared the counter, SD/explore cuts added 1, chain never reached 4). Self_preservation
                // and self_defense stay fully enabled: the chain only parks the GOAL after NO_GAIN_PARK
                // consecutive 0-gain cuts, so the ladder moves the bot to another goal/area instead of
                // re-offering an action that can never finish while the mode re-fires every few seconds.
                this.consecutive.delete(sk);
                const stolen = isStolenBudgetInterrupt(run);
                const nk = noGainKey(goal, step);
                if (stolen && v.gained === 0) {
                    const n = (this.noGain.get(nk) || 0) + 1;
                    if (n >= NO_GAIN_PARK) {
                        this.noGain.delete(nk);
                        this.interrupts.delete(sk);
                        if (isExploreRelocate(goal, step)) {
                            // Relocate/explore IS the escape route; parking it would trap the bot (25 Dec lesson).
                            // Hide this label for PARK_MS (buildOptions skips stallBlock labels) and rotate the
                            // persistent relocate heading so the next explore picks a DIFFERENT line, not the same
                            // blocked one the modes kept cutting.
                            this.stallBlock = { label, reason: `${NO_GAIN_PARK}x interrupted with no progress (hostile-dense ground)`, until: Date.now() + PARK_MS };
                            if (step.action === 'relocate' && this.mem.data.relocateHeading != null) {
                                this.mem.data.relocateHeading = (this.mem.data.relocateHeading + Math.PI / 2) % (Math.PI * 2);
                            }
                            this.mem.addNote(`${goal.key}: ${NO_GAIN_PARK}x interrupted by modes with no progress; ${label} hidden for 15 min, new heading chosen`);
                            console.log(`[harness] ${label} interrupted ${n}x by modes with no progress (hostile-dense ground — ${label} hidden 15 min, heading rotated)`);
                        } else {
                            this.parked.set(goal.key, Date.now() + PARK_MS);
                            this.mem.addNote(`${goal.key}: ${NO_GAIN_PARK}x interrupted by modes with no progress; goal parked 15 min (hostile-dense ground — leave the area)`);
                            console.log(`[harness] goal ${goal.key} interrupted ${n}x by modes with no progress; parked 15 min (hostile-dense ground — leave the area)`);
                        }
                    } else this.noGain.set(nk, n);
                } else {
                    // A cut that gained something (healed, reached safety) paid for itself — not stolen budget.
                    this.noGain.delete(nk);
                    const k = (this.interrupts.get(sk) || 0) + 1;
                    if (k >= MODE_INTERRUPT_PARK) {
                        this.interrupts.delete(sk);
                        this.parked.set(goal.key, Date.now() + PARK_MS);
                        console.log(`[harness] ${label} interrupted ${k}x by modes; goal ${goal.key} parked 15 min (hostile-dense ground — leave the area)`);
                    } else this.interrupts.set(sk, k);
                }
                this._status(goal, plan, label, `${v.verdict} ${v.failure}`, detail);
                this.mem.save();
                return;
            }
            const n = (this.consecutive.get(sk) || 0) + 1;
            this.consecutive.set(sk, n);
            this.interrupts.delete(sk);
            if (step.action === 'collect' && v.failure === 'NO_TARGET') this.mem.forgetBlockNear(step.block, state.pos, 48);
            if (step.action === 'recover' && v.verdict === 'FALSE' && step.pos) this.mem.markRecoverFail(step.pos, state.dim);   // fix246 R2
            if (n >= (v.verdict === 'UNKNOWN' ? 3 : 2)) {
                // Two verified failures of the same step: ban that edge for 10 min so the planner routes around it.
                const banKind = step.action === 'collect' ? 'collect' : step.action;
                const banTarget = stepTarget(step);
                this.bans.set(`${banKind}:${banTarget}`, Date.now() + BAN_MS);
                this.consecutive.delete(sk);
                const g = (this.goalFails.get(goal.key) || 0) + 1;
                this.goalFails.set(goal.key, g);
                console.log(`[harness] ${label} failed twice (${v.failure}); edge ${banKind}:${banTarget} banned 10 min (goal fails ${g})`);
                if (g >= 3) {
                    this.parked.set(goal.key, Date.now() + PARK_MS); this.goalFails.delete(goal.key);
                    this.mem.addNote(`${goal.key}: parked after repeated ${v.failure} on ${label}`);
                    console.log(`[harness] goal ${goal.key} parked 15 min`);
                }
            }
        }
        this._status(goal, plan, label, `${v.verdict}${v.failure ? ' ' + v.failure : ''}`, detail);
        this.mem.save();
    }

    // After a forced dead-zone remedy: record whether the escape finished. A relocate that
    // stopped short or was interrupted re-queues the remaining distance so the next step
    // continues the escape instead of retrying the failing special under the 300s cooldown.
    _recordRemedyOutcome(goal, step, state, after, run, v) {
        if (!goal || !String(goal.key || '').startsWith('remedy:')) return;
        const moved = (state && state.pos && after && after.pos) ? state.pos.distanceTo(after.pos) : 0;
        const want = step && step.dist || 0;
        const interrupted = !!(run && (run.interrupted || run.timedout));
        const relocateDone = step.action !== 'relocate' || moved >= Math.max(1, want * 0.9);
        const completed = !interrupted && v && v.verdict === 'TRUE' && relocateDone;
        this._lastRemedy = { completed, action: step.action, dist: want, moved, at: Date.now() };
        if (!completed && this._activeRemedy) {
            const remain = step.action === 'relocate' ? Math.max(80, Math.round((want || this._activeRemedy.dist || 400) - moved)) : (this._activeRemedy.dist || want);
            this._pendingRemedy = { ...this._activeRemedy, dist: remain };
            console.log(`[harness] remedy ${step.action} incomplete (moved ${Math.round(moved)}/${want || '?'}); chaining another escape (${remain} blocks)`);
        }
    }

    async _runSpecial(goal, state, why) {
        const bot = this.agent.bot;
        const sp = (this.opts.specials || SPECIALS)[goal.special];
        if (!sp) { this.parked.set(goal.key, Date.now() + PARK_MS * 4); console.log(`[harness] special ${goal.special} has no action; parked`); return; }
        const label = `special ${goal.special}`;
        console.log(`[harness] goal ${goal.key} (${why}); plan ${label}; doing ${label}`);
        this._status(goal, [label], label, null, why);
        const t0 = Date.now(); let detail = '', remedy = null;
        let forgotten = false;
        const run = await this.agent.actions.runAction(`harness:${label}`, async () => { const r = await interruptible(bot, () => sp.fn(bot, this.mem)); detail = r && r.detail || ''; remedy = r && r.remedy || null; forgotten = !!(r && r.forgotten); }, { timeout: sp.min });
        const secs = (Date.now() - t0) / 1000;
        if (!bot.entity) return;
        const after = await this.snapshot();
        // Travel is verified by the dimension reached; other specials by their own world-state predicate.
        // A refused landing is never success, even if flee failed and the bot is still in the target dim.
        const done = specialVerified(goal, after, detail);
        const verdict = done ? 'TRUE' : (run.interrupted && !run.timedout ? 'UNKNOWN' : 'FALSE');
        this.mem.record('special', goal.special, verdict, secs);
        this._pushRecent({ label, verdict, failure: null, secs: Math.round(secs), by: this.lastBy, detail: String(detail || '').slice(0, 90), pos: state && state.pos ? state.pos.clone() : null });
        console.log(`[harness] VERIFY ${label}: ${verdict} gained ${done ? 1 : 0} in ${secs.toFixed(1)}s; p=${this.mem.successRate('special', goal.special).toFixed(2)}; ${detail}`);
        this.mem.logEvent('actions', { goal: goal.key, action: 'special', target: goal.special, verdict, secs: Math.round(secs), pos: fmtPos(state.pos), detail });
        if (!done) {
            const n = (this.goalFails.get(goal.key) || 0) + 1; this.goalFails.set(goal.key, n);
            if (remedy) this._pendingRemedy = remedy;
            // Do not park the special while a dead-zone escape is still incomplete: the next
            // step must be allowed to chain another relocate instead of sitting 15 min in place.
            const escaping = this._lastRemedy && this._lastRemedy.completed === false;
            const progressing = specialInProgress(goal.special, detail, after);
            if (n >= 3 && !escaping && !progressing) { this.parked.set(goal.key, Date.now() + PARK_MS); this.goalFails.delete(goal.key); this.mem.addNote(`${goal.special}: 3 tries failed (${detail})`); console.log(`[harness] goal ${goal.key} parked 15 min`); }
            else if (n >= 3 && (escaping || progressing)) { this.goalFails.set(goal.key, 2); console.log(`[harness] ${goal.special} still in progress (${detail}); not parking`); }
            // fix286: the remembered location was just forgotten (3x not reached): unpark this special
            // and the portal builder so the ladder re-chooses a fresh plan instead of idling on parked
            // specials.
            if (forgotten) { this.parked.delete(goal.key); this.parked.delete('special:build_nether_portal'); this.goalFails.delete(goal.key); this.mem.addNote(`${goal.special}: remembered location forgotten after 3 not-reached; unparked`); console.log(`[harness] ${goal.special}: remembered location forgotten; unparked (ladder re-chooses)`); }
        } else this.goalFails.delete(goal.key);
        this._status(goal, [label], label, verdict, detail);
        this.mem.save();
    }

    _markMilestones(state) {
        for (const e of LADDER) {
            const k = entryKey(e);
            this.mem.data.done = this.mem.data.done || {};
            if (!this.mem.data.done[k] && ladderDone(e, state)) {
                this.mem.data.done[k] = new Date().toISOString();
                this.mem.milestone(k, (Date.now() - this.startedAt) / 1000);
                if (this.trace.length) this.mem.recordMacro(k, this.trace);
                this.trace = [];
                const sinceBoot = Math.round((Date.now() - this.startedAt) / 1000);
                const sinceFirst = Math.round((Date.now() - Date.parse(this.mem.data.firstBoot || new Date().toISOString())) / 1000);
                console.log(`[harness] MILESTONE ${k} at ${gmtClock()} GMT; ${fmtDur(sinceBoot)} after this boot, ${fmtDur(sinceFirst)} since harness first boot`);
                this.mem.logEvent('milestones', { milestone: k, gmt: gmtClock(), secsSinceBoot: sinceBoot, secsSinceFirstBoot: sinceFirst });
            }
        }
    }

    _idle(why) {
        this._status(null, [], null, null, why);
        this.idleUntil = Date.now() + 30000;
    }

    _status(goal, plan, action, verdict, note) {
        const bot = this.agent.bot;
        let inv = null;
        try { inv = this.opts.inventoryOf ? this.opts.inventoryOf(bot) : world.getInventoryCounts(bot); } catch (e) { inv = null; }
        this.status = { t: new Date().toISOString(), food: bot && bot.food, health: bot && bot.health, pos: bot && bot.entity ? fmtPos(bot.entity.position) : null, inv, goal: goal ? goal.key : null, plan: (plan || []).map(stepLabel).slice(0, 12), action, verdict: verdict || this.status.verdict, note: String(note || '').slice(0, 200), decidedBy: this.lastBy, reason: this.lastReason || null };
        try { fs.writeFileSync(path.join(this.dir, 'status.json'), JSON.stringify(this.status)); } catch (e) { /* status is for the overlay only */ }
    }
}

// Keep what the tech tree, survival or the dragon route can use; everything else is tossable, largest stack first.
const KEEP = /(_pickaxe|_axe|_sword|_shovel|shield|_helmet|_chestplate|_leggings|_boots|bucket|_log$|_planks$|^stick$|^cobblestone$|^coal$|charcoal|_ingot$|^raw_|diamond|torch|crafting_table|furnace|flint_and_steel|obsidian|ender_|blaze_|bread|beef|porkchop|mutton|chicken|^cod$|salmon|apple|carrot|potato|berries|melon_slice|kelp|_bed$|^string$|leather|^iron_nugget$|redstone|lapis|emerald|gold|^flint$|^bow$|^arrow$|^water_bucket$|^lava_bucket$)/;
// ---- gear ----
const ARMOUR_SLOT = { helmet: 5, chestplate: 6, leggings: 7, boots: 8 };
const ARMOUR_TIER = ['leather', 'golden', 'chainmail', 'copper', 'iron', 'diamond', 'netherite'];
const armourRank = (n) => { const m = /^([a-z]+)_(helmet|chestplate|leggings|boots)$/.exec(n || ''); return m ? ARMOUR_TIER.indexOf(m[1]) : -1; };
// The carried item to equip now (better armour than worn, or a shield with an empty off-hand), else null.
export function gearToEquip(bot) {
    const slots = (bot.inventory && bot.inventory.slots) || [];
    const carried = slots.filter((it, i) => it && i >= 9 && i < 45);
    for (const [part, si] of Object.entries(ARMOUR_SLOT)) {
        const worn = slots[si];
        let best = null;
        for (const it of carried) if (it.name.endsWith('_' + part) && armourRank(it.name) > armourRank(worn && worn.name) && (!best || armourRank(it.name) > armourRank(best))) best = it.name;
        if (best) return best;
    }
    if (!slots[45] && carried.some(it => it.name === 'shield')) return 'shield';
    return null;
}

export const TOSS_TARGET_FREE = 6;
// Junk stacks to toss, biggest first, enough to free `slots` slots (a stack of <= 64 is one slot).
export function junkBatch(inv, slots) {
    const out = []; const left = { ...inv };
    for (let i = 0; i < 64 && out.length < slots; i++) {
        const j = junkToToss(left); if (!j) break;
        out.push(j); delete left[j.item];
    }
    return out;
}
export function isJunk(name) { return !KEEP.test(name); }

// Building blocks kept for shelters/pillars/bridges: never toss cobblestone below this (rest is junk when full).
export const BUILD_RESERVE = 64;
export function junkToToss(inv) {
    let best = null;
    for (const [item, count] of Object.entries(inv)) {
        if (!count) continue;
        if (KEEP.test(item)) {
            if (item === 'cobblestone' && count > BUILD_RESERVE) { const c = count - BUILD_RESERVE; if (!best || c > best.count) best = { item, count: c }; }
            continue;
        }
        if (!best || count > best.count) best = { item, count };
    }
    return best;
}
// fix264: gear that never leaves the inventory: tools, weapons, armor, bucket, shield, flint_and_steel,
// obsidian, bow, arrow. Everything else in KEEP is depositable into a chest when the inventory is full of
// kept items (fix264).
const ESSENTIAL = /(_pickaxe|_axe|_sword|_shovel|shield|_helmet|_chestplate|_leggings|_boots|bucket|flint_and_steel|obsidian|^bow$|^arrow$)/;
export function isEssential(name) {
    return ESSENTIAL.test(name);
}
// fix264: kept items that can be deposited into a chest to free inventory space: ores, ingots, blocks, and
// food only when the bot is not hungry (the eat step triggers at food <= 14, so food at 15+ is safe to store).
// Cobblestone below BUILD_RESERVE is reserved, as with the junk toss. Returns the depositable stacks, largest
// count first, with counts already capped so nothing below the build reserve is deposited.
export function depositCandidates(inv, food, foodNames) {
    const foods = new Set(foodNames || []);
    const out = [];
    for (const [item, count] of Object.entries(inv)) {
        if (!count || !KEEP.test(item) || isEssential(item)) continue;
        if (foods.has(item) && food < 15) continue;
        const c = item === 'cobblestone' ? Math.max(0, count - BUILD_RESERVE) : count;
        if (!c) continue;
        out.push({ item, count: c });
    }
    out.sort((a, b) => b.count - a.count);
    return out;
}
// fix270: depositChest is only worth proposing when a chest is actually within the same range
// actDepositChest searches (32). Snapshot `present` covers the scan radius; a live findBlocks
// search covers the rest. Missing findBlocks (sim bots) falls back to present/known.
export function chestInReach(bot, state, range = 32) {
    if (state && typeof state.present === 'function' && state.present('chest')) return true;
    try {
        if (bot && typeof bot.findBlocks === 'function') return !!world.getNearestBlock(bot, 'chest', range);
    } catch (e) { return false; }
    if (state && typeof state.known === 'function' && state.known('chest') && state.blocks) {
        const v = state.blocks.get && state.blocks.get('chest');
        if (v && v.d2 <= range * range) return true;
    }
    return false;
}

export function stepTarget(step) { return ['collect', 'fill', 'pour'].includes(step.action) ? step.block : (step.entity || step.item || step.target); }
// Death summary for the state: only while recent (drops despawn after 5 min; the note matters for ~15 min).
export const DEATH_NOTE_MS = 15 * 60000, DROPS_MS = 280000;
export function deathInfo(d, st, now = Date.now()) {
    if (!d || !d.t || now - d.t > DEATH_NOTE_MS) return null;
    const lost = {};
    for (const [k, n] of Object.entries(d.inv || {})) { const m = n - ((st.inv && st.inv[k]) || 0); if (m > 0) lost[k] = m; }
    const dist = st.pos && d.dim === st.dim ? Math.round(Math.hypot(st.pos.x - d.pos.x, st.pos.y - d.pos.y, st.pos.z - d.pos.z)) : null;
    return { ago: Math.round((now - d.t) / 1000), pos: d.pos, dim: d.dim, dist, lava: !!d.lava, lost, dropsLikely: now - d.t < DROPS_MS && !d.lava };
}

export function stepLabel(step) {
    switch (step.action) {
        case 'collect': return `collect ${step.count} ${step.item}${step.block !== step.item ? ' from ' + step.block : ''}`;
        case 'craft': return `craft ${step.count} ${step.item}`;
        case 'smelt': return `smelt ${step.count} ${step.item}`;
        case 'kill': return `kill ${step.entity} for ${step.item}`;
        case 'find': return `find ${step.target}`;
        case 'hunt': return `hunt ${step.entity} (search where ${step.entity} spawns, then close in)`;
        case 'eat': return `eat ${step.item}`;
        case 'tossJunk': return step.items && step.items.length > 1 ? `toss ${step.items.map(i => `${i.count} ${i.item}`).join(', ')}` : `toss ${step.count} ${step.item}`;
        case 'depositChest': return `deposit ${step.items.map(i => `${i.count} ${i.item}`).join(', ')} in chest`;
        case 'equip': return `equip ${step.item}`;
        case 'fill': return `fill ${step.uses || 'bucket'} with ${step.block}`;
        case 'pour': return `pour water on lava for ${step.count} obsidian`;
        case 'relocate': return `relocate ${step.dist} blocks (${step.target})`;
        case 'cast': return 'cast 1 obsidian (lava bucket into a dug hole, water on top)';
        case 'recover': return `recover items at death point ${step.pos ? `${step.pos.x},${step.pos.y},${step.pos.z}` : ''}`.trim();
        default: return `${step.action} ${step.target || ''}`.trim();
    }
}
// Blocks that satisfy a find for `name`: any log for a log (the planner replans to the species found), and the
// deepslate/stone variant of an ore.
export function familyOf(name, blocks) {
    if (/_log$/.test(name)) return [...blocks.keys()].filter(n => /_log$/.test(n) && !/^stripped_/.test(n));
    const base = name.replace(/^deepslate_/, '');
    if (/_ore$/.test(base)) return [base, 'deepslate_' + base];
    return [name];
}
// A harness action must yield within mindcraft's 10 s stop limit, or the whole process is killed (live 23:07:
// "Code execution refused stop after 10 seconds" while collectBlock ignored a mode interrupt). On interrupt: stop
// pathing/digging/controls at once; if the primitive still has not returned after GRACE_MS, abandon it (resolve) so
// the action ends; the primitive's own interrupt checks then wind it down in the background.
export const GRACE_MS = 4000;
export function interruptible(bot, fn, { poll = 200, grace = GRACE_MS } = {}) {
    let timer = null;
    const work = Promise.resolve().then(fn);
    const watch = new Promise((resolve) => {
        let since = 0;
        timer = setInterval(() => {
            if (!bot.interrupt_code) { since = 0; return; }
            if (!since) {
                since = Date.now();
                try { bot.pathfinder && bot.pathfinder.stop(); } catch (e) {}
                // fix277: always stop the dig on interrupt/death. Skipping stopDigging
                // during surface recovery left bot.dig() pending past the 10 s stop kill.
                try { bot.stopDigging && bot.stopDigging(); } catch (e) {}
                try { bot.clearControlStates && bot.clearControlStates(); } catch (e) {}
            } else if (Date.now() - since >= grace) {
                work.catch(() => {});
                resolve({ detail: `abandoned after interrupt (${grace} ms grace)` });
            }
        }, poll);
    });
    return Promise.race([work, watch]).finally(() => clearInterval(timer));
}

function gmtClock(d = new Date()) { return d.toISOString().slice(11, 19); }
function fmtDur(s) { const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h ? `${h}h${String(m).padStart(2, '0')}m` : `${m}m${String(s % 60).padStart(2, '0')}s`; }
function fmtPos(p) { return p ? `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}` : null; }
