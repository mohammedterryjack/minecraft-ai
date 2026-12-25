/**
 * fix277 (live icefox, 25 Dec 2026, main 5e04ad9d):
 *  1. Right after drowning at (-175,-31,93) the process died with
 *     "Code execution refused stop after 10 seconds".
 *  2. A single self_preservation run near (-143,-55,85) lasted 477 s.
 *  3. self_preservation interrupted a swimming relocate underwater and
 *     surface air never fired.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import Registry from 'prismarine-registry';
import Vec3 from 'vec3';
import {
    initModes, resetModeRuntime, escapeLava, surfaceForAir,
} from '../src/agent/modes.js';
import { setMovementStore } from '../src/utils/movement_model.js';
import { _setVersionForTest } from '../src/utils/mcdata.js';
import * as skills from '../src/agent/library/skills.js';
import { Agent } from '../src/agent/agent.js';
import {
    botAborted, interruptibleDig, interruptibleSleep, SELF_PRESERVATION_MAX_MS,
} from '../src/utils/interrupt_guard.js';

_setVersionForTest('1.21.4');
const registry = Registry('1.21.4');

setMovementStore({
    walk: { n: 5, max: 5000, cuts: 0 },
    swim: { n: 5, max: 2000, cuts: 0 },
    dig: { n: 5, max: 9000, cuts: 0 },
    build: { n: 5, max: 9000, cuts: 0 },
});

function hang() {
    return new Promise(() => {});
}

async function raceMs(promise, ms) {
    const start = Date.now();
    let timedOut = false;
    const result = await Promise.race([
        promise.then((value) => ({ value }), (error) => ({ error })),
        new Promise((resolve) => setTimeout(() => { timedOut = true; resolve({ timedOut: true }); }, ms)),
    ]);
    return { ...result, elapsed: Date.now() - start, timedOut: timedOut || !!result.timedOut };
}

function makeBot({
    pos = Vec3(0.5, 64, 0.5),
    cells = {},
    oxygenLevel = 10,
    health = 19,
    lastDamageTime = 0,
    lastDamageTaken = 0,
    isInWater = true,
    isInLava = false,
} = {}) {
    const bot = Object.assign(new EventEmitter(), {
        registry,
        output: '',
        food: 20,
        health,
        oxygenLevel,
        lastDamageTime,
        lastDamageTaken,
        interrupt_code: false,
        game: { gameMode: 'survival', dimension: 'overworld' },
        entity: {
            position: pos, onGround: false, isInWater, isInLava,
            width: 0.6, height: 1.8, eyeHeight: 1.62, onFire: false,
            velocity: { x: 0, y: 0, z: 0 }, yaw: 0, metadata: [0],
        },
        inventory: { findInventoryItem: () => null, items: () => [], emptySlotCount: () => 20 },
        blockAt(p) {
            const key = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
            const spec = cells[key];
            const position = Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
            if (!spec) return { name: isInWater ? 'water' : 'air', position, boundingBox: 'empty', diggable: false };
            if (typeof spec === 'object') {
                return { position, boundingBox: spec.boundingBox || 'empty', diggable: spec.diggable !== false, hardness: spec.hardness, ...spec };
            }
            const [name, bb] = spec.split(':');
            return {
                name, position, boundingBox: bb || 'empty',
                diggable: name !== 'bedrock' && name !== 'air' && name !== 'water',
                hardness: name === 'deepslate' ? 3 : 0.5,
            };
        },
        findBlocks: () => [],
        nearestEntity: () => null,
        canSeeBlock: () => true,
        world: { getColumns: () => [], getBlockStateId: () => 0, getBlock: () => null },
        time: { timeOfDay: 6000, age: 1000 },
        entities: {},
        equip: async () => {},
        lookAt: async () => {},
        look: async () => {},
        activateItem: async () => {},
        setControlState(k, v) { bot._states[k] = v; },
        clearControlStates() { bot._cleared = (bot._cleared || 0) + 1; },
        waitForTicks: async () => {},
        stopDigging() { bot._stoppedDig = (bot._stoppedDig || 0) + 1; },
        collectBlock: { cancelTask() {} },
        pvp: { stop() {} },
        pathfinder: {
            goal: { x: 1 },
            setMovements() {},
            setGoal(g) { bot.pathfinder.goal = g; },
            stop() { bot._pfStop = (bot._pfStop || 0) + 1; },
            isMining: () => false,
            isBuilding: () => false,
            isMoving: () => false,
            async getPathTo() { return { status: 'noPath', path: [] }; },
            async goto() { bot._goto = (bot._goto || 0) + 1; throw new Error('No path found'); },
        },
        dig: async (b) => { bot._dug = bot._dug || []; bot._dug.push(b && b.name); },
        _states: {},
        _dug: [],
        modes: { isOn: () => false },
    });
    return bot;
}

function makeAgent(bot, currentActionLabel = 'harness:relocate 120 blocks (explore)') {
    const agent = {
        name: 'fix277',
        bot,
        shut_up: true,
        isIdle: () => !agent.actions.currentActionLabel,
        openChat() {},
        self_prompter: { isActive: () => false, stopLoop() {} },
        fatal(w, e) { throw e; },
        actions: {
            currentActionLabel,
            resume_func: null,
            _pending: null,
            runAction(label, fn) {
                agent.actions._started = (agent.actions._started || 0) + 1;
                agent.actions._lastLabel = label;
                const p = Promise.resolve().then(fn).then((r) => ({ message: String(r), interrupted: !!bot.interrupt_code }));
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

function waterColumn(y0 = 64) {
    return {
        [`0,${y0 - 1},0`]: 'water:empty',
        [`0,${y0},0`]: 'water:empty',
        [`0,${y0 + 1},0`]: 'water:empty',
        [`0,${y0 + 2},0`]: 'water:empty',
    };
}

describe('fix277: interrupt / death abort within 1s', () => {
    it('requestInterrupt always stopDigging even during surface recovery', () => {
        const bot = makeBot();
        bot._surfaceRecovery = true;
        bot._escapeDigging = true;
        const agent = {
            bot,
            actions: { noteInterrupt() {} },
        };
        Agent.prototype.requestInterrupt.call(agent, { kind: 'death', by: 'bot death event' });
        assert.equal(bot.interrupt_code, true);
        assert.ok(bot._stoppedDig >= 1, 'death/stop must abort the in-flight dig');
    });

    it('swimToSurface returns within 1s when waitForTicks hangs and interrupt fires', async () => {
        const bot = makeBot({ cells: waterColumn() });
        bot.waitForTicks = hang;
        const pending = skills.swimToSurface(bot);
        setTimeout(() => {
            bot.interrupt_code = true;
            bot.emit('interrupt_code_set');
        }, 40);
        const raced = await raceMs(pending, 1000);
        assert.equal(raced.timedOut, false, `swimToSurface hung ${raced.elapsed}ms after interrupt`);
        assert.ok(raced.elapsed < 1000);
        assert.equal(raced.value.interrupted, true);
    });

    it('underwater escape dig returns within 1s on death even if bot.dig never resolves', async () => {
        const cells = {
            ...waterColumn(),
            '0,66,0': { name: 'dirt', boundingBox: 'block', diggable: true, hardness: 0.5 },
        };
        const bot = makeBot({ cells });
        bot.waitForTicks = async () => {};
        bot.dig = () => { bot._digStarted = true; return hang(); };
        const pending = skills.swimToSurface(bot);
        const digWaitStart = Date.now();
        while (!bot._digStarted && Date.now() - digWaitStart < 2000) {
            await new Promise(r => setTimeout(r, 10));
        }
        assert.equal(bot._digStarted, true, 'sealed column must start an escape dig');
        bot.health = 0;
        bot.interrupt_code = true;
        bot.emit('interrupt_code_set');
        const raced = await raceMs(pending, 1000);
        assert.equal(raced.timedOut, false, `escape dig hung ${raced.elapsed}ms after death`);
        assert.ok(bot._stoppedDig >= 1, 'death must stopDigging');
    });

    it('interruptibleDig aborts a hung dig on interrupt_code', async () => {
        const bot = makeBot();
        bot.dig = hang;
        const pending = interruptibleDig(bot, { name: 'dirt' }, true);
        setTimeout(() => {
            bot.interrupt_code = true;
            bot.emit('interrupt_code_set');
        }, 30);
        const raced = await raceMs(pending, 1000);
        assert.equal(raced.timedOut, false);
        assert.ok(raced.error, 'hung dig must reject on interrupt');
        assert.match(String(raced.error.message || raced.error), /aborted/i);
    });

    it('escapeLava returns within 1s when interrupt fires during a hung lookAt', async () => {
        const bot = makeBot({
            isInWater: false,
            isInLava: true,
            cells: { '0,64,0': 'lava:empty', '0,65,0': 'lava:empty' },
        });
        bot.lookAt = hang;
        const pending = escapeLava(bot, Vec3(4, 64, 0));
        setTimeout(() => {
            bot.interrupt_code = true;
            bot.emit('interrupt_code_set');
        }, 40);
        const raced = await raceMs(pending, 1000);
        assert.equal(raced.timedOut, false, `escapeLava hung ${raced.elapsed}ms after interrupt`);
        assert.ok(raced.elapsed < 1000);
    });

    it('self_preservation drowning action unwinds within 1s of death', async () => {
        const bot = makeBot({ cells: waterColumn(), oxygenLevel: 8 });
        bot.waitForTicks = hang;
        bot._selfPreservationMaxMs = 5000;
        const agent = makeAgent(bot, 'harness:relocate 120 blocks (explore)');
        await agent.bot.modes.update();
        assert.ok(agent.actions._pending, 'drowning must start self_preservation');
        setTimeout(() => {
            bot.health = 0;
            bot.interrupt_code = true;
            bot.emit('interrupt_code_set');
        }, 40);
        const raced = await raceMs(agent.actions._pending, 1000);
        assert.equal(raced.timedOut, false, `self_preservation hung ${raced.elapsed}ms after death`);
        assert.ok((bot._cleared || 0) + (bot._pfStop || 0) >= 0);
    });

    it('interruptibleSleep resolves immediately once interrupt_code is set', async () => {
        const bot = makeBot();
        const pending = interruptibleSleep(bot, 5000);
        setTimeout(() => {
            bot.interrupt_code = true;
            bot.emit('interrupt_code_set');
        }, 20);
        const raced = await raceMs(pending, 500);
        assert.equal(raced.timedOut, false);
        assert.equal(botAborted(bot), true);
    });
});

describe('fix277: self_preservation wall-clock bound', () => {
    it('exports a hard cap well under the live 477s hang', () => {
        assert.ok(SELF_PRESERVATION_MAX_MS <= 30000);
        assert.ok(SELF_PRESERVATION_MAX_MS >= 20000);
    });

    it('a hung self_preservation run yields at the cap instead of running for minutes', async () => {
        const bot = makeBot({ cells: waterColumn(), oxygenLevel: 8 });
        bot.waitForTicks = hang;
        bot._selfPreservationMaxMs = 350;
        const agent = makeAgent(bot);
        const start = Date.now();
        await agent.bot.modes.update();
        assert.ok(agent.actions._pending, 'must start self_preservation');
        const raced = await raceMs(agent.actions._pending, 2000);
        assert.equal(raced.timedOut, false, `self_preservation exceeded the test bound (${Date.now() - start}ms)`);
        assert.ok(Date.now() - start < 2000, 'must yield near the configured cap, never 477s');
        assert.equal(bot.interrupt_code, false, 'cap yield is not a death/interrupt crash path');
    });

    it('swimToSurface itself cannot wander for 477s', async () => {
        const bot = makeBot({ cells: waterColumn() });
        bot._swimSurfaceMaxMs = 400;
        let n = 0;
        bot.waitForTicks = async () => {
            n += 1;
            bot.entity.position = Vec3(bot.entity.position.x + 1, bot.entity.position.y, bot.entity.position.z);
        };
        const raced = await raceMs(skills.swimToSurface(bot), 2000);
        assert.equal(raced.timedOut, false, 'swimToSurface must honor its own deadline');
        assert.equal(raced.value.reached, false);
        assert.ok(n > 0);
    });
});

describe('fix277: self_preservation surfaces when interrupting underwater relocate', () => {
    it('drowning interrupt of relocate swims up instead of moveAway', async () => {
        const cells = {
            '-175,-32,93': 'water:empty',
            '-175,-31,93': 'water:empty',
            '-175,-30,93': 'water:empty',
            '-175,-29,93': 'air:empty',
            '-175,-28,93': 'air:empty',
        };
        const bot = makeBot({
            pos: Vec3(-174.5, -31, 93.5),
            oxygenLevel: 10,
            cells,
        });
        bot.blockAt = (p) => {
            const key = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
            const spec = cells[key];
            const position = Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
            if (!spec) return { name: 'air', position, boundingBox: 'empty', diggable: false };
            const [name, bb] = spec.split(':');
            return { name, position, boundingBox: bb || 'empty', diggable: false };
        };
        bot.waitForTicks = async () => {
            if (bot._states.jump) {
                bot.entity.position = Vec3(bot.entity.position.x, bot.entity.position.y + 0.7, bot.entity.position.z);
                if (bot.entity.position.y >= -29.4) bot.entity.isInWater = false;
            }
        };
        const agent = makeAgent(bot, 'harness:relocate 120 blocks (explore)');
        await agent.bot.modes.update();
        if (agent.actions._pending) await agent.actions._pending;
        assert.ok((agent.actions._started || 0) >= 1, 'must interrupt the swimming relocate');
        assert.equal(agent.actions._lastLabel, 'mode:self_preservation');
        assert.equal(bot._goto || 0, 0, 'must not pathfind a dry retreat while the head is underwater');
        assert.ok(bot._states.jump === true || bot.entity.isInWater === false || bot.entity.position.y > -31,
            'must jump/swim toward air');
    });

    it('low-health interrupt underwater still surfaces before any retreat', async () => {
        const bot = makeBot({
            oxygenLevel: 19,
            health: 4,
            lastDamageTime: Date.now(),
            lastDamageTaken: 3,
            cells: waterColumn(),
        });
        let jumped = false;
        bot.setControlState = (k, v) => { bot._states[k] = v; if (k === 'jump' && v) jumped = true; };
        bot.waitForTicks = async () => { bot.interrupt_code = true; };
        const agent = makeAgent(bot, 'harness:relocate 120 blocks (explore)');
        await agent.bot.modes.update();
        if (agent.actions._pending) await agent.actions._pending;
        assert.ok((agent.actions._started || 0) >= 1);
        assert.equal(agent.actions._lastLabel, 'mode:self_preservation');
        assert.equal(bot._goto || 0, 0, 'shouldDisengage underwater must not call pathfinder retreat first');
        assert.equal(jumped, true, 'must jump/swim for air instead of retreating');
    });

    it('surfaceForAir yields when surfacing makes no progress', async () => {
        const bot = makeBot({ cells: waterColumn(), oxygenLevel: 6 });
        bot.waitForTicks = async () => {};
        const raced = await raceMs(surfaceForAir(bot), 8000);
        assert.equal(raced.timedOut, false, 'stalled surfacing must yield so the harness can act');
    });
});
