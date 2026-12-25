/**
 * fix276 (live icefox, 25 Dec 2026, main 81cc2c8b):
 *  1. mode:self_preservation still interrupted harness:surface air within 0.1s while the
 *     head was underwater. fix274 only matched feet+1 named 'water' / isWaterlogged;
 *     harness starts surface from the eye cell (and bubble columns). When those disagreed,
 *     shouldDisengage → moveAway pre-empted the recovery.
 *  2. Blocked swim dug overhead deepslate, then "Digging aborted"; moveAway underwater
 *     gave up with "no traversable route" and the bot drowned.
 *  3. Death coords came from a stale _lastSeen snapshot (y=43) instead of the live
 *     death cell (y=13).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Registry from 'prismarine-registry';
import Vec3 from 'vec3';
import {
    initModes, resetModeRuntime, isSurfaceRecoveryAction,     headUnderwaterNow, submergedHead,
} from '../src/agent/modes.js';
import { setMovementStore } from '../src/utils/movement_model.js';
import { _setVersionForTest } from '../src/utils/mcdata.js';
import * as skills from '../src/agent/library/skills.js';
import { Harness } from '../src/harness/harness.js';
import { headUnderWater } from '../src/harness/actions.js';

_setVersionForTest('1.21.4');
const registry = Registry('1.21.4');

setMovementStore({
    walk: { n: 5, max: 5000, cuts: 0 },
    swim: { n: 5, max: 2000, cuts: 0 },
    dig: { n: 5, max: 9000, cuts: 0 },
    build: { n: 5, max: 9000, cuts: 0 },
});

function waterlog(name) {
    return { name, isWaterlogged: true, getProperties: () => ({ waterlogged: true }) };
}

function makeBot({
    pos = Vec3(0.5, 64, 0.5),
    cells = {},
    oxygenLevel = 10,
    health = 19,
    lastDamageTime = 0,
    lastDamageTaken = 0,
    isInWater = true,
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
            position: pos, onGround: false, isInWater, isInLava: false,
            width: 0.6, height: 1.8, eyeHeight: 1.62, onFire: false,
            velocity: { x: 0, y: 0, z: 0 }, yaw: 0, metadata: [0],
        },
        inventory: { findInventoryItem: () => null, items: () => [], emptySlotCount: () => 20 },
        blockAt(p) {
            const key = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
            const spec = cells[key];
            const position = Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
            if (!spec) return { name: 'air', position, boundingBox: 'empty', diggable: false };
            if (typeof spec === 'object') {
                return { position, boundingBox: spec.boundingBox || 'empty', diggable: spec.diggable !== false, hardness: spec.hardness, ...spec };
            }
            const [name, bb] = spec.split(':');
            return {
                name, position, boundingBox: bb || 'empty',
                diggable: name !== 'bedrock' && name !== 'air',
                hardness: name === 'deepslate' ? 3 : name === 'obsidian' ? 50 : name === 'dirt' ? 0.5 : 1.5,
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
        clearControlStates() {},
        waitForTicks: async () => {},
        stopDigging() { bot._stoppedDig = (bot._stoppedDig || 0) + 1; },
        collectBlock: { cancelTask() {} },
        pvp: { stop() {} },
        pathfinder: {
            goal: null,
            setMovements() {},
            setGoal(g) { bot.pathfinder.goal = g; },
            stop() {},
            isMining: () => false,
            isBuilding: () => false,
            isMoving: () => false,
            async getPathTo() { return { status: 'noPath', path: [] }; },
            async goto() { throw new Error('No path found'); },
        },
        dig: async (b) => { bot._dug = bot._dug || []; bot._dug.push(b.name); },
        _states: {},
        _dug: [],
    });
    return bot;
}

function floodUnknown(bot) {
    const inner = bot.blockAt.bind(bot);
    bot.blockAt = (p) => {
        const b = inner(p);
        if (b && b.name === 'air') {
            const key = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
            if (!bot._cells || !bot._cells[key]) {
                return { name: 'water', position: b.position, boundingBox: 'empty', diggable: false };
            }
        }
        return b;
    };
    return bot;
}

function makeAgent(bot, currentActionLabel = 'harness:surface air') {
    const agent = {
        name: 'fix276',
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
                const p = Promise.resolve().then(fn).then((r) => ({ message: String(r), interrupted: false }));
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

describe('fix276: head-in-water detection matches harness and modes', () => {
    it('treats bubble columns and waterlogged eye cells as submerged', () => {
        assert.equal(submergedHead({ name: 'bubble_column' }), true);
        assert.equal(submergedHead(waterlog('stone_slab')), true);
        const bot = makeBot({
            pos: Vec3(0.5, 64.5, 0.5),
            cells: {
                '0,64,0': 'water:empty',
                '0,65,0': 'air:empty',
                '0,66,0': 'water:empty',
            },
        });
        assert.equal(headUnderWater(bot), true, 'harness eye cell is water');
        assert.equal(headUnderwaterNow(bot), true, 'modes must see the same eye-level water');
    });
});

describe('fix276: self_preservation must not interrupt surface air underwater', () => {
    it('recognises the live harness:surface air label', () => {
        assert.equal(isSurfaceRecoveryAction('harness:surface air'), true);
    });

    it('does not interrupt harness:surface air when eye-level water disagrees with feet+1', async () => {
        const bot = makeBot({
            pos: Vec3(0.5, 64.5, 0.5),
            oxygenLevel: 10,
            health: 4,
            lastDamageTime: Date.now(),
            lastDamageTaken: 2,
            cells: {
                '0,64,0': 'water:empty',
                '0,65,0': 'air:empty',
                '0,66,0': 'water:empty',
            },
        });
        const agent = makeAgent(bot, 'harness:surface air');
        await agent.bot.modes.update();
        if (agent.actions._pending) await agent.actions._pending;
        assert.equal(agent.actions._started || 0, 0,
            'fix274 missed this bypass: modes saw air at +1 while the eye was in water');
        assert.equal(agent.bot._states.jump, true, 'passive jump assist may still help the ongoing surface');
    });

    it('does not interrupt harness:surface air when the head is in a bubble column', async () => {
        const bot = makeBot({
            oxygenLevel: 8,
            health: 4,
            lastDamageTime: Date.now(),
            lastDamageTaken: 2,
            cells: {
                '0,63,0': 'water:empty',
                '0,64,0': 'water:empty',
                '0,65,0': { name: 'bubble_column' },
            },
        });
        const agent = makeAgent(bot, 'harness:surface air');
        await agent.bot.modes.update();
        if (agent.actions._pending) await agent.actions._pending;
        assert.equal(agent.actions._started || 0, 0, 'bubble-column heads must keep surface air running');
    });

    it('still emergency-surfaces when no surface-air action is running', async () => {
        const bot = makeBot({
            oxygenLevel: 10,
            cells: {
                '0,63,0': 'water:empty',
                '0,64,0': 'water:empty',
                '0,65,0': 'water:empty',
            },
        });
        const agent = makeAgent(bot, 'harness:relocate 120 blocks (explore)');
        agent.bot.waitForTicks = async () => { agent.bot.interrupt_code = true; };
        await agent.bot.modes.update();
        if (agent.actions._pending) await agent.actions._pending;
        assert.ok((agent.actions._started || 0) >= 1, 'drowning with no surface action must still interrupt');
        assert.equal(agent.actions._lastLabel, 'mode:self_preservation');
    });
});

describe('fix276: blocked underwater swim carves a cheaper pocket', () => {
    it('prefers a soft adjacent wall over overhead deepslate', async () => {
        const cells = {
            '0,64,0': 'water:empty',
            '0,65,0': 'water:empty',
            '0,66,0': { name: 'deepslate', boundingBox: 'block', diggable: true, hardness: 3 },
            '0,67,0': { name: 'deepslate', boundingBox: 'block', diggable: true, hardness: 3 },
            '1,64,0': { name: 'dirt', boundingBox: 'block', diggable: true, hardness: 0.5 },
            '1,65,0': { name: 'dirt', boundingBox: 'block', diggable: true, hardness: 0.5 },
        };
        const bot = floodUnknown(makeBot({ pos: Vec3(0.5, 64.5, 0.5), cells, isInWater: true }));
        bot._cells = cells;
        bot.waitForTicks = async () => { await new Promise(r => setTimeout(r, 1)); };
        bot.dig = async (b) => {
            bot._dug.push(b.name);
            // Opening the dirt wall lets the swim finish.
            bot.entity.isInWater = false;
            cells['0,64,0'] = 'air:empty';
            cells['0,65,0'] = 'air:empty';
            cells['0,66,0'] = 'air:empty';
        };
        const res = await skills.swimToSurface(bot);
        assert.ok(bot._dug.length >= 1, `must dig out: ${bot.output}`);
        assert.equal(bot._dug[0], 'dirt', `must carve the soft wall first, dug ${bot._dug.join(',')}; log:\n${bot.output}`);
        assert.equal(res.reached, true);
    });

    it('retries an aborted escape dig once when the interrupt flag is clear', async () => {
        const cells = {
            '0,64,0': 'water:empty',
            '0,65,0': 'water:empty',
            '0,66,0': { name: 'dirt', boundingBox: 'block', diggable: true, hardness: 0.5 },
        };
        const bot = floodUnknown(makeBot({ pos: Vec3(0.5, 64.2, 0.5), cells }));
        bot._cells = cells;
        bot.waitForTicks = async () => { await new Promise(r => setTimeout(r, 1)); };
        let attempts = 0;
        bot.dig = async (b) => {
            attempts++;
            bot._dug.push(b.name);
            if (attempts === 1) throw new Error('Digging aborted');
            bot.entity.isInWater = false;
            cells['0,64,0'] = 'air:empty';
            cells['0,65,0'] = 'air:empty';
            cells['0,66,0'] = 'air:empty';
        };
        const res = await skills.swimToSurface(bot);
        assert.equal(attempts, 2, 'aborted escape dig must be retried once');
        assert.equal(res.reached, true);
    });

    it('seeks a nearby air pocket when the ceiling is hard and no soft wall opens', async () => {
        const cells = {
            '0,64,0': 'water:empty',
            '0,65,0': 'water:empty',
            '0,66,0': { name: 'deepslate', boundingBox: 'block', diggable: true, hardness: 3 },
            '0,67,0': { name: 'obsidian', boundingBox: 'block', diggable: true, hardness: 50 },
            '2,64,0': 'air:empty',
            '2,65,0': 'air:empty',
        };
        const bot = floodUnknown(makeBot({ pos: Vec3(0.5, 64.2, 0.5), cells }));
        bot._cells = cells;
        bot.waitForTicks = async () => {
            if (bot._states.forward && bot.entity.position.x < 2.2) {
                bot.entity.position = Vec3(bot.entity.position.x + 0.4, bot.entity.position.y, bot.entity.position.z);
            }
            if (bot.entity.position.x >= 1.8) bot.entity.isInWater = false;
            await new Promise(r => setTimeout(r, 1));
        };
        bot.dig = async (b) => { bot._dug.push(b.name); };
        const air = skills.nearestBreathableColumn(bot, 4);
        assert.ok(air, 'must find the nearby air pocket');
        assert.equal(Math.floor(air.x), 2);
        const res = await skills.swimToSurface(bot);
        assert.equal(res.reached, true, `should reach the nearby air pocket; log:\n${bot.output}`);
    });
});

describe('fix276: underwater moveAway falls back to swimming up', () => {
    it('does not sit underwater after pathfinder reports no route', async () => {
        const cells = {
            '-13,12,87': 'water:empty',
            '-13,13,87': 'water:empty',
            '-13,14,87': 'water:empty',
            '-13,15,87': 'air:empty',
        };
        const bot = makeBot({
            pos: Vec3(-12.7, 13.0, 87.5),
            cells,
            isInWater: true,
        });
        bot.modes = { isOn: () => false };
        let rose = false;
        bot.waitForTicks = async () => {
            if (!bot._states.jump) return;
            bot.entity.position = Vec3(bot.entity.position.x, bot.entity.position.y + 0.6, bot.entity.position.z);
            if (bot.entity.position.y >= 14.2) {
                bot.entity.isInWater = false;
                cells['-13,14,87'] = 'air:empty';
                rose = true;
            }
        };
        const moved = await skills.moveAway(bot, 20);
        assert.equal(moved, false, 'retreat itself still failed');
        assert.match(bot.output, /no traversable route|Swam .* water surface|swimming up for air/);
        assert.equal(rose, true, 'must hold jump / swim toward air instead of sitting still');
    });
});

describe('fix276: death coordinates use the live death cell', () => {
    it('records the live position, not a stale idle snapshot', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fix276-'));
        const bot = makeBot({
            pos: Vec3(-12.7, 13.0, 87.5),
            cells: { '-13,13,87': 'water:empty' },
            health: 0,
        });
        const agent = {
            name: 'fix276',
            bot,
            isIdle: () => true,
            actions: { stop: async () => {} },
        };
        const h = new Harness(agent, { dir, scan: async () => new Map(), inventoryOf: () => ({ dirt: 3 }) });
        h._lastSeen = { inv: { dirt: 3 }, pos: Vec3(-12.7, 43.0, 87.5), dim: 'overworld' };
        h._recordDeath(bot);
        assert.equal(h.mem.data.lastDeath.pos.y, 13, `death y must be the live cell, got ${JSON.stringify(h.mem.data.lastDeath.pos)}`);
        assert.equal(h.mem.data.lastDeath.pos.x, -13);
        assert.equal(h.mem.data.lastDeath.pos.z, 88);
        assert.deepEqual(h.mem.data.lastDeath.inv, { dirt: 3 });
    });
});
