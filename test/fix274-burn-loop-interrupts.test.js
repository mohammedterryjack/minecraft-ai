/**
 * fix274 (live icefox, 25 Dec 2026, after a planned server restart on 9766721d):
 *  1. On-fire self_preservation fired moveAway(5) ~11 times, ping-ponging until burn death.
 *  2. mode:self_preservation interrupted harness:surface air while the head was still underwater.
 *  3. Four mode:self_preservation interrupts parked explore for 15 min, then relocate was re-picked.
 *  4. A 30s spawn timeout logged two crashes during a normal 64s server boot.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import Registry from 'prismarine-registry';
import Vec3 from 'vec3';
import {
    initModes, resetModeRuntime, nearBurnHazard, onDryNonBurningGround,
    isSurfaceRecoveryAction, WATER_SEEK_RANGE, nearestDrySafeCell,
} from '../src/agent/modes.js';
import { setMovementStore } from '../src/utils/movement_model.js';
import { _setVersionForTest } from '../src/utils/mcdata.js';
import {
    Harness, stepLabel, stepTarget, isTransientModeInterrupt, isExploreRelocate, interruptByLabel,
} from '../src/harness/harness.js';
import { buildOptions } from '../src/harness/decide.js';
import { TIMEOUT_MIN } from '../src/harness/actions.js';
import { makeGameData } from '../src/harness/gamedata.js';
import settings from '../settings.js';
import { resolveSpawnTimeoutSeconds, DEFAULT_SPAWN_TIMEOUT_S } from '../src/agent/agent.js';

_setVersionForTest('1.21.4');

const registry = Registry('1.21.4');
const require = createRequire(import.meta.url);
const mcReg = require('minecraft-data')('26.1');
const gd = makeGameData(mcReg);

const movementStoreFixture = () => ({
    walk: { n: 5, max: 5000, cuts: 0 },
    swim: { n: 5, max: 2000, cuts: 0 },
    dig: { n: 5, max: 9000, cuts: 0 },
    build: { n: 5, max: 9000, cuts: 0 },
});

function makeAgent({
    dim = 'overworld', cellNames = {}, hasBucket = false, onFire = false,
    currentActionLabel = 'harness:relocate 120 blocks (explore)',
    oxygenLevel, waterAt = null,
} = {}) {
    const blockAt = (p) => {
        const key = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
        const spec = cellNames[key];
        if (!spec) return { name: 'air', position: p.floored(), boundingBox: 'empty', diggable: false };
        const [name, bb] = spec.split(':');
        return { name, position: p.floored(), boundingBox: bb || 'empty', diggable: name !== 'bedrock' };
    };
    const bot = Object.assign(new EventEmitter(), {
        registry,
        output: '',
        food: 20,
        health: 19,
        oxygenLevel,
        lastDamageTime: 0,
        lastDamageTaken: 0,
        interrupt_code: false,
        game: { gameMode: 'survival', dimension: dim },
        entity: {
            position: Vec3(0.5, 64, 0.5), onGround: true, isInWater: false, isInLava: false,
            width: 0.6, height: 1.8, onFire, velocity: { x: 0, y: 0, z: 0 }, yaw: 0, metadata: [onFire ? 1 : 0],
        },
        inventory: {
            findInventoryItem: (n) => (hasBucket && n === 'water_bucket' ? { name: 'water_bucket', count: 1 } : null),
            items: () => [],
        },
        blockAt,
        findBlocks: ({ matching, maxDistance }) => {
            bot._findBlocksCalls.push({ matching, maxDistance });
            if (!waterAt) return [];
            const id = registry.blocksByName.water && registry.blocksByName.water.id;
            if (matching === id || (Array.isArray(matching) && matching.includes(id))) return [Vec3(waterAt.x, waterAt.y, waterAt.z)];
            return [];
        },
        canSeeBlock: () => true,
        world: { getColumns: () => [], getBlockStateId: () => 0, getBlock: () => null },
        time: { timeOfDay: 6000 },
        equip: async () => {},
        lookAt: async () => {},
        look: async () => {},
        activateItem: async () => { bot._activated = (bot._activated || 0) + 1; },
        setControlState(k, v) { bot._states[k] = v; },
        clearControlStates() {},
        waitForTicks: async () => { bot.interrupt_code = true; },
        pathfinder: {
            goal: null,
            setMovements() {},
            setGoal(g) { bot.pathfinder.goal = g; },
            stop() {},
            isMining: () => false,
            isBuilding: () => false,
            isMoving: () => false,
            async getPathTo() { return { status: 'noPath', path: [] }; },
            async goto() {
                bot._gotoCalls = (bot._gotoCalls || 0) + 1;
                throw new Error('No path found');
            },
        },
        _states: {},
        _activated: 0,
        _gotoCalls: 0,
        _findBlocksCalls: [],
    });
    const agent = {
        bot,
        shut_up: true,
        isIdle: () => !agent.actions.currentActionLabel,
        openChat: () => {},
        self_prompter: { isActive: () => false, stopLoop() {} },
        actions: {
            currentActionLabel,
            resume_func: null,
            _pending: null,
            runAction(label, fn) {
                agent.actions._started = (agent.actions._started || 0) + 1;
                agent.actions._lastLabel = label;
                const p = fn().then((r) => ({ message: String(r), interrupted: false }));
                this._pending = p;
                return p;
            },
        },
        prompter: { getInitModes: () => null },
        task: { restrict_to_inventory: false },
    };
    initModes(agent);
    resetModeRuntime();
    for (const name of ['unstuck', 'night_shelter', 'cowardice', 'self_defense', 'hunting',
        'item_collecting', 'torch_placing', 'elbow_room', 'idle_staring', 'cheat']) {
        agent.bot.modes.setOn(name, false);
    }
    return agent;
}

const drain = async (agent) => {
    await agent.bot.modes.update();
    if (agent.actions._pending) await agent.actions._pending;
};

function stubActions(overrides = {}) {
    const map = {};
    for (const a of Object.keys(TIMEOUT_MIN)) map[a] = async () => ({ detail: 'stub' });
    return { ...map, ...overrides };
}

function harnessSim({ interruptBy = null, interruptTimes = 0, decision = 'llm', model = null } = {}) {
    const bot = {
        registry: mcReg, entity: { position: new Vec3(0, 64, 0), isInWater: false }, entities: {},
        food: 20, health: 20, time: { timeOfDay: 1000, age: 1000 }, game: { dimension: 'overworld' },
        inventory: { emptySlotCount: () => 20, items: () => [] }, on() {}, blockAt: () => null,
        findBlocks: () => [], world: { getBlockStateId: () => 0, getBlock: () => null },
    };
    let cutsLeft = interruptTimes;
    const agent = {
        name: 'fix274', bot, isIdle: () => true, self_prompter: { isActive: () => false },
        fatal: (w, e) => { throw e; },
        actions: {
            runAction: async (label, fn) => {
                const cut = cutsLeft > 0 && /^harness:/.test(label);
                if (cut) cutsLeft--;
                // Interrupted steps must not complete their world effect, or VERIFY reports TRUE
                // (relocate checks distance) and the interrupt path is never exercised.
                const r = cut ? { detail: 'abandoned after interrupt' } : await fn();
                return {
                    success: !cut, message: '', interrupted: cut, timedout: false, result: r,
                    interruptedBy: cut && interruptBy ? { kind: 'preempt', by: interruptBy } : null,
                };
            },
            stop: async () => {},
        },
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fix274-'));
    const h = new Harness(agent, {
        actions: stubActions({
            relocate: async (b, step) => {
                b.entity.position = b.entity.position.offset(step.dist || 120, 0, 0);
                return { detail: 'moved' };
            },
        }),
        inventoryOf: () => ({}), scan: async () => new Map(), dir, specials: {},
        decision, model,
    });
    h.gd = gd;
    return { h, bot, cutsLeft: () => cutsLeft };
}

function pickRelocate() {
    return {
        model_name: 'scripted',
        async sendRequest(msgs) {
            const prompt = msgs[msgs.length - 1].content;
            for (const line of prompt.split('\n')) {
                const m = line.match(/^(\d+)\.\s/);
                if (m && /relocate 120 blocks/.test(line)) return JSON.stringify({ id: Number(m[1]), reason: 'explore' });
            }
            return JSON.stringify({ id: 1, reason: 'fallback' });
        },
    };
}

describe('fix274: on-fire retreat must not ping-pong', () => {
    it('detects fire/lava/magma/campfire under or beside the bot', () => {
        const agent = makeAgent({
            cellNames: {
                '0,63,0': 'stone:block', '0,64,0': 'air:empty', '0,65,0': 'air:empty',
                '1,64,0': 'campfire:block',
            },
        });
        assert.equal(nearBurnHazard(agent.bot), true);
        assert.equal(onDryNonBurningGround(agent.bot), false);
        const dry = makeAgent({
            cellNames: { '0,63,0': 'stone:block', '0,64,0': 'air:empty', '0,65,0': 'air:empty' },
        });
        dry.bot.entity.onFire = true;
        assert.equal(nearBurnHazard(dry.bot), false);
        assert.equal(onDryNonBurningGround(dry.bot), true);
    });

    it('residual afterburn on dry ground with an empty bucket does not keep calling moveAway', async () => {
        setMovementStore(movementStoreFixture());
        const agent = makeAgent({
            onFire: true,
            hasBucket: false,
            currentActionLabel: '',
            cellNames: { '0,63,0': 'stone:block', '0,64,0': 'air:empty', '0,65,0': 'air:empty' },
        });
        agent.bot.entity.position = Vec3(-8.5, -54, -3.5);
        // rebuild floor under the live bounce cell
        agent.bot.blockAt = (p) => {
            const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
            if (y === -55) return { name: 'stone', position: p.floored(), boundingBox: 'block' };
            return { name: 'air', position: p.floored(), boundingBox: 'empty' };
        };
        for (let i = 0; i < 6; i++) await drain(agent);
        assert.equal(agent.bot._gotoCalls, 0, 'afterburn on dry ground must not path/moveAway');
        assert.equal(agent.actions._started || 0, 0, 'afterburn on dry ground must not start a self_preservation action');
    });

    it('standing in fire with no bucket seeks nearby water before retreating', async () => {
        setMovementStore(movementStoreFixture());
        const agent = makeAgent({
            hasBucket: false,
            currentActionLabel: '',
            waterAt: { x: 4, y: 64, z: 0 },
            cellNames: {
                '0,63,0': 'stone:block', '0,64,0': 'fire:empty', '0,65,0': 'air:empty',
                '4,63,0': 'stone:block', '4,64,0': 'water:empty', '4,65,0': 'air:empty',
            },
        });
        await drain(agent);
        assert.ok(agent.bot._findBlocksCalls.some(c => c.maxDistance === WATER_SEEK_RANGE),
            `must search water within ${WATER_SEEK_RANGE}: ${JSON.stringify(agent.bot._findBlocksCalls)}`);
        assert.ok((agent.actions._started || 0) >= 1, 'must start a burn response that seeks the nearby water');
        assert.match(String(agent.bot.output || ''), /water|path|reach|4, 64, 0/i,
            `seek/escape output should mention the water attempt: ${agent.bot.output}`);
    });

    it('standing in fire with no water escapes toward dry ground instead of only bouncing', async () => {
        setMovementStore(movementStoreFixture());
        const cells = {
            '0,63,0': 'stone:block', '0,64,0': 'fire:empty', '0,65,0': 'air:empty',
            '3,63,0': 'stone:block', '3,64,0': 'air:empty', '3,65,0': 'air:empty',
        };
        const agent = makeAgent({ hasBucket: false, currentActionLabel: '', cellNames: cells });
        const dry = nearestDrySafeCell(agent.bot, 12);
        assert.ok(dry, 'a dry safe cell must be found beside the fire');
        assert.equal(dry.x, 3);
        await drain(agent);
        assert.ok((agent.actions._started || 0) >= 1, 'in-fire must still trigger an escape action');
        assert.match(String(agent.bot.output || ''), /path|reach|move|3, 64, 0|away/i,
            `escape must attempt to leave the fire: ${agent.bot.output}`);
    });
});

describe('fix274: self_preservation must not interrupt surface air underwater', () => {
    it('recognises harness surface-air labels', () => {
        assert.equal(isSurfaceRecoveryAction('harness:surface air'), true);
        assert.equal(isSurfaceRecoveryAction('harness:relocate 120 blocks (explore)'), false);
    });

    it('does not start a self_preservation action while surface air is running underwater', async () => {
        setMovementStore(movementStoreFixture());
        const agent = makeAgent({
            currentActionLabel: 'harness:surface air',
            oxygenLevel: 10,
            cellNames: {
                '0,63,0': 'water:empty', '0,64,0': 'water:empty', '0,65,0': 'water:empty',
            },
        });
        agent.bot.entity.isInWater = true;
        await agent.bot.modes.update();
        assert.equal(agent.actions._started || 0, 0,
            'self_preservation must not interrupt harness:surface air while the head is underwater');
        assert.equal(agent.bot._states.jump, true, 'passive jump assist may still help the ongoing surface');
    });

    it('still runs emergency surfacing when no surface-air action is active', async () => {
        setMovementStore(movementStoreFixture());
        const agent = makeAgent({
            currentActionLabel: 'harness:relocate 120 blocks (explore)',
            oxygenLevel: 10,
            cellNames: {
                '0,63,0': 'water:empty', '0,64,0': 'water:empty', '0,65,0': 'water:empty',
            },
        });
        agent.bot.entity.isInWater = true;
        await drain(agent);
        assert.ok((agent.actions._started || 0) >= 1, 'drowning with no surface action must still interrupt');
        assert.equal(agent.actions._lastLabel, 'mode:self_preservation');
    });
});

describe('fix274: mode interrupts must not park or re-offer explore', () => {
    it('classifies self_preservation interrupts as transient', () => {
        assert.equal(interruptByLabel({ interruptedBy: { kind: 'preempt', by: 'mode:self_preservation' } }), 'mode:self_preservation');
        assert.equal(isTransientModeInterrupt({ interruptedBy: { kind: 'preempt', by: 'mode:self_preservation' } }), true);
        assert.equal(isTransientModeInterrupt({ interruptedBy: { kind: 'preempt', by: 'mode:self_defense' } }), false);
        assert.equal(isExploreRelocate({ key: 'explore' }, { action: 'relocate' }), true);
        assert.equal(isExploreRelocate({ key: 'blaze_rod:7' }, { action: 'hunt' }), false);
    });

    it('four self_preservation interrupts of relocate do not park explore', { timeout: 30000 }, async () => {
        const s = harnessSim({
            interruptBy: 'mode:self_preservation',
            interruptTimes: 8,
            model: pickRelocate(),
        });
        s.h.survivalStep = () => ({
            step: { action: 'relocate', dist: 120, target: 'explore' },
            why: 'fix274 explore',
        });
        for (let i = 0; i < 6; i++) await s.h.step();
        assert.equal(s.h.parked.has('explore'), false, 'transient self_preservation cuts must not park explore');
        assert.equal(s.h.parked.has('survive:relocate'), false, 'relocate must stay available after survival pauses');
    });

    it('parked explore is filtered from options and not executed if selected', { timeout: 30000 }, async () => {
        const s = harnessSim({ decision: 'llm', model: pickRelocate() });
        s.h.parked.set('explore', Date.now() + 15 * 60 * 1000);
        const state = await s.h.snapshot();
        const opts = buildOptions(s.h, state, null, { stepLabel, stepTarget });
        assert.ok(!opts.some(o => o.goalKey === 'explore' || /relocate 120 blocks \(explore\)/.test(o.label)),
            `parked explore must vanish from options: ${JSON.stringify(opts.map(o => o.label))}`);

        let relocateRuns = 0;
        s.h.actions.relocate = async () => { relocateRuns++; return { detail: 'moved' }; };
        s.h.survivalStep = () => null;
        // Force the decide path to return a parked explore step even if options were filtered.
        const orig = s.h.opts.model;
        s.h.opts.model = {
            async sendRequest() { return JSON.stringify({ id: 1, reason: 'force parked' }); },
        };
        // Hint path: if ladder offers something else, parked explore still must not run as a chosen parked goal.
        s.h.decision = 'planner';
        s.h.survivalStep = () => ({
            step: { action: 'relocate', dist: 120, target: 'explore' },
            why: 'parked explore replay',
        });
        // survivalStep sets goal key survive:relocate, so park that key too and confirm skip.
        s.h.parked.set('survive:relocate', Date.now() + 15 * 60 * 1000);
        await s.h.step();
        assert.equal(relocateRuns, 0, 'a parked goal must not execute');
        s.h.opts.model = orig;
    });
});

describe('fix274: spawn timeout covers a normal server boot', () => {
    it('defaults to 90s (within 75–90) so a 64s boot does not crash-loop', () => {
        assert.equal(DEFAULT_SPAWN_TIMEOUT_S, 90);
        assert.ok(settings.spawn_timeout >= 75 && settings.spawn_timeout <= 90,
            `settings.spawn_timeout should be 75–90, got ${settings.spawn_timeout}`);
        assert.ok(settings.spawn_timeout > 64, 'must outlast the live 64s server restart');
        const spec = JSON.parse(readFileSync('src/mindcraft/public/settings_spec.json', 'utf8'));
        assert.equal(spec.spawn_timeout.default, 90);
    });

    it('SPAWN_TIMEOUT overrides the configured value; invalid values fall back', () => {
        assert.equal(resolveSpawnTimeoutSeconds(90, '120'), 120);
        assert.equal(resolveSpawnTimeoutSeconds(90, ''), 90);
        assert.equal(resolveSpawnTimeoutSeconds(undefined, undefined), 90);
        assert.equal(resolveSpawnTimeoutSeconds(30, undefined), 30, 'an explicit settings value is still honoured');
        const src = readFileSync('src/agent/agent.js', 'utf8');
        assert.match(src, /resolveSpawnTimeoutSeconds\(settings\.spawn_timeout\)/);
        assert.match(src, /SPAWN_TIMEOUT/);
    });
});
