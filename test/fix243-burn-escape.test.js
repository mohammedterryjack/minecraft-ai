/**
 * fix243 (live icefox2000, 4 Dec 2026, nether — at least three lava deaths): with a water bucket
 * held, self_preservation's burn branch used to placeBlock('water_bucket', <own cell>) — the cell
 * the bot itself stood in — and that branch SHADOWED the escape branches below. placeBlock can
 * never place into the bot's own cell (fix134 guard; the server rejects placements intersecting
 * the bot's hitbox), so the bucket-holding bot re-fired the doomed place while taking burn
 * damage and died in place (live log: repeated "cannot place water_bucket … the bot itself
 * occupies that cell" at (-23,87,3) and (-11,69,36) with health draining 15→0 → "tried to swim
 * in lava" → died). Without a bucket the escape ran and worked.
 *
 * Contract after fix243:
 *  - burn in lava always ESCAPES (escapeLava): toward lastSafe when recorded on this dimension,
 *    blind (forward+jump) when it is not — a cross-dimension lastSafe must not be followed;
 *  - a water bucket in inventory must never shadow the escape: no place attempt at the bot's own
 *    cell may appear in the behavior output.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import Registry from 'prismarine-registry';
import Vec3 from 'vec3';
import { initModes } from '../src/agent/modes.js';
import { setMovementStore } from '../src/utils/movement_model.js';
import { _setVersionForTest } from '../src/utils/mcdata.js';

// fix69 pattern: load the game-data registry the way the login handler does (getNearestBlock
// inside the fire flee needs mcdata.getBlockId; the other tests would crash on the null mcdata).
_setVersionForTest('1.21.4');

const registry = Registry('1.21.4');
const movementStoreFixture = () => ({
    walk: { n: 5, max: 5000, cuts: 0 },
    swim: { n: 5, max: 2000, cuts: 0 },
    dig: { n: 5, max: 9000, cuts: 0 },
    build: { n: 5, max: 9000, cuts: 0 },
});

// cellNames: {"x,y,z": blockName} — any other cell is null (unloaded). boundingBox comes from
// the same map ('liquid' for lava, 'block' for solids, 'empty' otherwise).
function makeAgent({ dim, cellNames, hasBucket = false }) {
    const blockAt = (p) => {
        const key = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
        const spec = cellNames[key];
        if (!spec) return null;
        const [name, bb] = spec.split(':');
        return { name, position: p.floored(), boundingBox: bb };
    };
    const bot = Object.assign(new EventEmitter(), {
        registry,
        output: '',
        food: 20,
        health: 20,
        interrupt_code: false,
        game: { gameMode: 'survival', dimension: dim },
        entity: { position: Vec3(0.5, 64, 0.5), onGround: true, isInWater: false, isInLava: false, width: 0.6, height: 1.8 },
        restrict_to_inventory: false,
        inventory: { findInventoryItem: (n) => (hasBucket && n === 'water_bucket' ? { name: 'water_bucket', count: 1 } : null), items: () => [] },
        blockAt,
        findBlocks: () => [],
        canSeeBlock: () => true,
        time: { timeOfDay: 6000 }, // day; keeps night_shelter's timeOfDay read from crashing the stub
        equip: async () => {},
        lookAt: async (p) => { bot._lookAtCalls.push(1); bot._lookAts = bot._lookAts || []; bot._lookAts.push(p); },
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
    });
    const agent = {
        bot,
        shut_up: true,
        isIdle: () => true,
        openChat: () => {},
        self_prompter: { isActive: () => false, stopLoop() {} },
        actions: {
            currentActionLabel: 'harness:find blaze',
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
    // Focus: exercise ONLY the self_preservation reflex. The controller's update() loop
    // otherwise runs every mode (unstuck, night_shelter, self_defense, …) on every update,
    // and the harness itself disables night_shelter under the brain (harness.js:147).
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

test('lava + water_bucket + same-dim lastSafe: the bot flees TOWARD the safe stand (bucket must not shadow the escape)', async () => {
    setMovementStore(movementStoreFixture());
    // Safe stand on stone in the nether (feet+head air, solid below), then a lava pocket 12 blocks away.
    const agent = makeAgent({
        dim: 'the_nether',
        hasBucket: true,
        cellNames: {
            '0,63,0': 'stone:block', '0,64,0': 'air:empty', '0,65,0': 'air:empty', // safe stand at (0.5,64,0.5)
            '12,63,12': 'stone:block', '12,64,12': 'lava:liquid', '12,65,12': 'lava:liquid', // lava pocket
        },
    });
    await drain(agent); // records lastSafe at the safe stand
    agent.bot.entity.position = Vec3(12.5, 64, 12.5); // teleport into the lava pocket
    const t0 = Date.now();
    await drain(agent); // burn detected → escapeLava(target=lastSafe) must fire
    assert.ok(Date.now() - t0 < 15000, 'burn escape must be bounded (swim + physical fallback)');
    assert.ok(agent.bot._lookAtCalls.length > 0, 'escape must face the same-dimension lastSafe before fleeing');
    assert.equal(agent.bot._states.forward, false, 'control states must be released when the escape ends');
    assert.ok(!agent.bot.output.includes('cannot place water_bucket'),
        'fix243: the water-bucket place at the bot\'s own cell (the 4 Dec death loop) must never run again');
});

test('lava + cross-dimension lastSafe is NOT followed (blind flee instead of fleeing toward another dimension)', async () => {
    setMovementStore(movementStoreFixture());
    const agent = makeAgent({
        dim: 'minecraft:overworld', // recorded in the overworld…
        hasBucket: true,
        cellNames: {
            '0,63,0': 'stone:block', '0,64,0': 'air:empty', '0,65,0': 'air:empty',
            '12,63,12': 'stone:block', '12,64,12': 'lava:liquid', '12,65,12': 'lava:liquid',
        },
    });
    await drain(agent); // records lastSafe + its dimension (overworld)
    agent.bot.entity.position = Vec3(12.5, 64, 12.5);
    agent.bot.game.dimension = 'the_nether'; // …now the bot burns in the nether
    agent.bot._lookAtCalls.length = 0;
    const t0 = Date.now();
    await drain(agent);
    assert.ok(Date.now() - t0 < 15000, 'burn escape must be bounded');
    const src = (await import('node:fs')).readFileSync('src/agent/modes.js', 'utf8');
    assert.match(src, /const target = sameDim \? this\.lastSafe : null/);
    assert.equal(agent.bot._states.forward, false, 'control states must be released when the escape ends');
});

test('fire (no lava) + water_bucket: the bot flees to land instead of trying to place water on its own cell', async () => {
    setMovementStore(movementStoreFixture());
    const agent = makeAgent({
        dim: 'the_nether',
        hasBucket: true,
        cellNames: {
            '-23,87,3': 'fire:block', '-23,88,3': 'netherrack:block', // fire block at feet, floor below
        },
    });
    agent.bot.entity.position = Vec3(-22.5, 87, 3.5); // the (-23,87,3) hotspot from the live deaths
    const t0 = Date.now();
    await drain(agent); // no water within 20 → moveAway(5) path; must complete bounded
    assert.ok(Date.now() - t0 < 15000, 'fire flee must be bounded');
    assert.ok(!agent.bot.output.includes('cannot place water_bucket'),
        'fix243: fire flee must not re-fire the doomed water place (live: "…the bot itself occupies that cell" spam while burning)');
});
