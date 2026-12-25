/**
 * fix272 (live icefox, 24 Dec 2026): 65 non-drowning deaths — 30 mob (mostly "Red Figure"),
 * 12 lava, 9 fire, 12 fall, 2 suffocation.
 *
 * Root causes:
 *  - harness retreat used a vanilla-name regex that never matched mannequins / custom hostiles;
 *  - isHostile ignored type=living (26.x mannequin) and unknown ViaProxy entities;
 *  - flee waited until health < 5, too late for high-damage hits;
 *  - defendSelf spent 12 s swinging at unhurtable attackers;
 *  - avoidEnemies paused self_preservation and attacked when the enemy closed in;
 *  - burn reflex ignored soul_fire and post-lava on-fire; no Overworld water-bucket douse;
 *  - pathfinder maxDropDown 4 plans damaging drops; no MLG; suffocation only for sand/gravel.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import Registry from 'prismarine-registry';
import Vec3 from 'vec3';
import pf from 'mineflayer-pathfinder';
import * as mc from '../src/utils/mcdata.js';
import { withHotAvoidance } from '../src/agent/library/world.js';
import { initModes, douseWithWater, mlgWater, resetModeRuntime } from '../src/agent/modes.js';
import { setMovementStore } from '../src/utils/movement_model.js';
import { _setVersionForTest } from '../src/utils/mcdata.js';

_setVersionForTest('1.21.4');
const registry = Registry('1.21.4');

describe('fix272: hostile detection is generic', () => {
    it('treats mannequin, living custom mobs, and unknown entities as hostile', () => {
        assert.equal(mc.isHostile({ name: 'mannequin', type: 'living', metadata: [] }), true);
        assert.equal(mc.isHostile({ name: 'zombie', type: 'hostile', metadata: [] }), true);
        assert.equal(mc.isHostile({ name: 'unknown', type: 'other', metadata: [] }), true);
        assert.equal(mc.isHostile({ name: 'magma_cube', type: 'mob', metadata: [] }), true);
        assert.equal(mc.isHostile({ name: 'cow', type: 'animal', metadata: [] }), false);
        assert.equal(mc.isHostile({ name: 'armor_stand', type: 'living', metadata: [] }), false);
        assert.equal(mc.isHostile({ name: 'iron_golem', type: 'mob', metadata: [] }), false);
        assert.equal(mc.isHostile({ name: 'allay', type: 'mob', metadata: [] }), false);
    });

    it('datapack custom names still match even when the entity looks like a player', () => {
        assert.equal(mc.isDatapackHostile({ type: 'player', username: 'fd' }), true);
        assert.equal(mc.isHostile({ type: 'player', username: 'Steve', customName: 'Red Figure', metadata: [] }), true);
    });
});

describe('fix272: disengage before a high-damage attacker finishes the bot', () => {
    it('flees when remaining health cannot absorb two hits of the last size', () => {
        const bot = { health: 12, lastDamageTaken: 8, lastDamageTime: Date.now() };
        assert.equal(mc.shouldDisengage(bot), true);
    });
    it('does not flee a healthy bot after a small hit', () => {
        const bot = { health: 20, lastDamageTaken: 2, lastDamageTime: Date.now() };
        assert.equal(mc.shouldDisengage(bot), false);
    });
    it('still flees the old dying cases (health < 5 or lethal last hit)', () => {
        assert.equal(mc.shouldDisengage({ health: 3, lastDamageTaken: 4, lastDamageTime: Date.now() }), true);
        assert.equal(mc.shouldDisengage({ health: 8, lastDamageTaken: 8, lastDamageTime: Date.now() }), true);
    });
    it('old damage does not force a flee', () => {
        assert.equal(mc.shouldDisengage({ health: 3, lastDamageTaken: 4, lastDamageTime: Date.now() - 10_000 }), false);
    });
});

describe('fix272: burning detection', () => {
    it('reads onFire and shared_flags bit 0', () => {
        assert.equal(mc.isBurning({ entity: { onFire: true } }), true);
        assert.equal(mc.isBurning({ entity: { metadata: [1] } }), true);
        assert.equal(mc.isBurning({ entity: { metadata: [0] } }), false);
        assert.equal(mc.isBurning({ entity: {} }), false);
    });
    it('water is usable outside the nether', () => {
        assert.equal(mc.waterWorksHere({ game: { dimension: 'overworld' } }), true);
        assert.equal(mc.waterWorksHere({ game: { dimension: 'the_nether' } }), false);
    });
});

describe('fix272: pathfinder drops cannot deal fall damage', () => {
    it('withHotAvoidance caps maxDropDown at 3', () => {
        const bot = {
            registry,
            entity: { position: Vec3(0.5, 64, 0.5), onGround: true, isInLava: false, width: 0.6, height: 1.8 },
            world: {},
            blockAt: () => null,
            game: { minY: -64 },
        };
        const m = withHotAvoidance(new pf.Movements(bot), bot);
        assert.equal(m.maxDropDown, 3);
    });
});

describe('fix272: harness retreat and combat source contracts', () => {
    it('survival retreat uses isHostile, not a vanilla-only name regex', () => {
        const src = readFileSync('src/harness/harness.js', 'utf8');
        assert.match(src, /mc\.isHostile\(e\)/);
        assert.doesNotMatch(src, /HOSTILE\.test\(e\.name\)/);
        assert.match(src, /mc\.shouldDisengage\(bot\)/);
    });
    it('defendSelf gives up on an unhurtable attacker in 4 s and uses shouldDisengage', () => {
        const src = readFileSync('src/agent/library/skills.js', 'utf8');
        assert.match(src, /const NO_HURT_MS = 4000/);
        assert.match(src, /if \(mc\.shouldDisengage\(bot\)\)/);
    });
    it('avoidEnemies neither pauses self_preservation nor swings when the enemy closes in', () => {
        const src = readFileSync('src/agent/library/skills.js', 'utf8');
        const fn = src.slice(src.indexOf('export async function avoidEnemies'), src.indexOf('export async function stay'));
        assert.doesNotMatch(fn, /pause\('self_preservation'\)/);
        assert.doesNotMatch(fn, /attackEntity/);
    });
});

function movementStoreFixture() {
    return {
        walk: { n: 5, max: 5000, cuts: 0 },
        swim: { n: 5, max: 2000, cuts: 0 },
        dig: { n: 5, max: 9000, cuts: 0 },
        build: { n: 5, max: 9000, cuts: 0 },
    };
}

function makeAgent({ dim, cellNames, hasBucket = false, onFire = false }) {
    const blockAt = (p) => {
        const key = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
        const spec = cellNames[key];
        if (!spec) return { name: 'air', position: p.floored(), boundingBox: 'empty', diggable: false };
        const [name, bb] = spec.split(':');
        return { name, position: p.floored(), boundingBox: bb, diggable: name !== 'bedrock' };
    };
    const bot = Object.assign(new EventEmitter(), {
        registry,
        output: '',
        food: 20,
        health: 20,
        lastDamageTime: 0,
        lastDamageTaken: 0,
        interrupt_code: false,
        game: { gameMode: 'survival', dimension: dim },
        entity: {
            position: Vec3(0.5, 64, 0.5), onGround: true, isInWater: false, isInLava: false,
            width: 0.6, height: 1.8, onFire, velocity: { x: 0, y: 0, z: 0 }, yaw: 0, metadata: [onFire ? 1 : 0],
        },
        restrict_to_inventory: false,
        inventory: {
            findInventoryItem: (n) => {
                if (hasBucket && n === 'water_bucket') return { name: 'water_bucket', count: 1 };
                if (hasBucket && n === 'bucket') return { name: 'bucket', count: 1 };
                return null;
            },
            items: () => [],
        },
        blockAt,
        findBlocks: () => [],
        canSeeBlock: () => true,
        time: { timeOfDay: 6000 },
        equip: async () => {},
        lookAt: async () => { bot._lookAtCalls.push(1); },
        look: async () => { bot._lookCalls = (bot._lookCalls || 0) + 1; },
        activateItem: async () => { bot._activated = (bot._activated || 0) + 1; },
        dig: async () => { bot._dug = (bot._dug || 0) + 1; },
        setControlState(k, v) { bot._states[k] = v; },
        clearControlStates() {},
        pathfinder: {
            setMovements() {},
            setGoal() {},
            stop() {},
            isMining: () => false,
            isBuilding: () => false,
            isMoving: () => false,
            async getPathTo() { return { status: 'noPath', path: [] }; },
            async goto() { throw new Error('No path found'); },
        },
        _lookAtCalls: [],
        _states: {},
        _activated: 0,
        _dug: 0,
    });
    const agent = {
        bot,
        shut_up: true,
        isIdle: () => true,
        openChat: () => {},
        self_prompter: { isActive: () => false, stopLoop() {} },
        actions: {
            currentActionLabel: 'harness:explore',
            resume_func: null,
            _pending: null,
            runAction(label, fn) {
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

describe('fix272: fire / lava / fall / suffocation reflexes', () => {
    it('Overworld fire + water_bucket douses instead of placing into the bot cell', async () => {
        setMovementStore(movementStoreFixture());
        const agent = makeAgent({
            dim: 'overworld',
            hasBucket: true,
            cellNames: {
                '0,63,0': 'stone:block', '0,64,0': 'fire:empty', '0,65,0': 'air:empty',
            },
        });
        await drain(agent);
        assert.ok(agent.bot._activated >= 1, 'must use the water bucket to douse Overworld fire');
        assert.ok(!String(agent.bot.output).includes('cannot place water_bucket'));
    });

    it('nether fire still flees and does not try to use water', async () => {
        setMovementStore(movementStoreFixture());
        const agent = makeAgent({
            dim: 'the_nether',
            hasBucket: true,
            cellNames: {
                '-23,86,3': 'netherrack:block', '-23,87,3': 'fire:empty', '-23,88,3': 'air:empty',
            },
        });
        agent.bot.entity.position = Vec3(-22.5, 87, 3.5);
        await drain(agent);
        assert.equal(agent.bot._activated, 0, 'nether water evaporates; do not douse');
    });

    it('soul_fire is treated as burning', async () => {
        setMovementStore(movementStoreFixture());
        const agent = makeAgent({
            dim: 'overworld',
            hasBucket: false,
            cellNames: {
                '0,63,0': 'soul_sand:block', '0,64,0': 'soul_fire:empty', '0,65,0': 'air:empty',
            },
        });
        await drain(agent);
        assert.ok(agent.bot.modes.behavior_log.includes("I'm on fire!"), 'soul_fire must trigger the burn reflex');
    });

    it('on-fire after leaving lava still triggers the burn reflex', async () => {
        setMovementStore(movementStoreFixture());
        const agent = makeAgent({
            dim: 'overworld',
            hasBucket: true,
            onFire: true,
            cellNames: {
                '0,63,0': 'stone:block', '0,64,0': 'air:empty', '0,65,0': 'air:empty',
            },
        });
        await drain(agent);
        assert.ok(agent.bot._activated >= 1, 'still burning on solid ground: douse with the bucket');
    });

    it('a hard fall with a water bucket MLGs in the Overworld', async () => {
        setMovementStore(movementStoreFixture());
        const agent = makeAgent({
            dim: 'overworld',
            hasBucket: true,
            cellNames: { '0,50,0': 'air:empty', '0,51,0': 'air:empty' },
        });
        await agent.bot.modes.update(); // record fallStartY on the ground first
        agent.bot.entity.onGround = false;
        agent.bot.entity.velocity = { x: 0, y: -1.2, z: 0 };
        agent.bot.entity.position = Vec3(0.5, 51, 0.5); // dropped from y=64
        await drain(agent);
        assert.ok(agent.bot._activated >= 1, 'falling hard must empty the water bucket');
    });

    it('head inside a solid block digs or moves (suffocation)', async () => {
        setMovementStore(movementStoreFixture());
        const agent = makeAgent({
            dim: 'overworld',
            cellNames: {
                '0,63,0': 'stone:block', '0,64,0': 'air:empty', '0,65,0': 'stone:block',
            },
        });
        await drain(agent);
        assert.ok(agent.bot._dug >= 1, 'suffocating head block must be dug');
    });
});

describe('fix272: douse and MLG helpers', () => {
    it('douseWithWater is a no-op in the nether', async () => {
        const bot = {
            game: { dimension: 'the_nether' },
            inventory: { findInventoryItem: () => ({ name: 'water_bucket' }) },
            entity: { position: Vec3(0, 64, 0) },
            blockAt: () => ({ name: 'netherrack', position: Vec3(0, 63, 0) }),
            activateItem: async () => { throw new Error('must not activate'); },
        };
        assert.equal(await douseWithWater(bot), false);
    });
    it('mlgWater is a no-op without a bucket', async () => {
        const bot = {
            game: { dimension: 'overworld' },
            inventory: { findInventoryItem: () => null },
        };
        assert.equal(await mlgWater(bot), false);
    });
});
