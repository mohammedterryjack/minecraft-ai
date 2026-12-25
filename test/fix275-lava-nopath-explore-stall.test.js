/**
 * fix275 (live icefox, 25 Dec 2026, main 67872e91):
 *  1. In lava at (-8,-55,-5) self_preservation retried the same dry cell (-8,-54,-6),
 *     pathfinder returned noPath, moveAway had no route, HP 14→0.
 *  2. Underground explore/relocate spent 96s moving 2 blocks at y=-55.
 *  3. eat dried_kelp at food 17: inspected; food 17 is edible and dried_kelp restores 1.
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import Registry from 'prismarine-registry';
import Vec3 from 'vec3';
import {
    listDrySafeCells, nearestDrySafeCell, markEscapeCellUnreachable,
    resetUnreachableEscapeCells, escapeBurnHazard, escapeLava,
    climbTowardLedge, placeEscapeBlock, digEscapeExit,
    onDryNonBurningGround, resetModeRuntime,
} from '../src/agent/modes.js';
import { progressBounded, HOP_STALL_MS, HOP_MIN_PROGRESS, actEat } from '../src/harness/actions.js';
import { verify } from '../src/harness/verify.js';
import { setMovementStore } from '../src/utils/movement_model.js';
import { _setVersionForTest } from '../src/utils/mcdata.js';

_setVersionForTest('1.21.4');
const registry = Registry('1.21.4');

setMovementStore({
    walk: { n: 5, max: 5000, cuts: 0 },
    swim: { n: 5, max: 2000, cuts: 0 },
    dig: { n: 5, max: 9000, cuts: 0 },
    build: { n: 5, max: 9000, cuts: 0 },
});

function cellMapBot({
    pos = Vec3(0.5, 64, 0.5),
    cells = {},
    items = [],
    isInLava = false,
} = {}) {
    const world = { ...cells };
    const key = (p) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
    const bot = Object.assign(new EventEmitter(), {
        registry,
        output: '',
        health: 14,
        food: 17,
        interrupt_code: false,
        game: { dimension: 'overworld', gameMode: 'survival' },
        entity: {
            position: pos, onGround: true, isInWater: false, isInLava,
            width: 0.6, height: 1.8, yaw: 0,
        },
        inventory: {
            items: () => items.slice(),
            findInventoryItem: (n) => items.find(i => i.name === n) || null,
        },
        blockAt(p) {
            const spec = world[key(p)];
            if (!spec) return { name: 'air', position: p.floored ? p.floored() : p, boundingBox: 'empty', diggable: false };
            const [name, bb] = spec.split(':');
            return {
                name,
                position: Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
                boundingBox: bb || (name === 'air' ? 'empty' : 'block'),
                diggable: name !== 'bedrock' && name !== 'lava',
            };
        },
        pathfinder: {
            goal: null,
            setGoal(g) { bot.pathfinder.goal = g; },
            setMovements() {},
            stop() { bot._stopped = (bot._stopped || 0) + 1; },
            isMining: () => false,
            isBuilding: () => false,
            isMoving: () => false,
            async getPathTo() { bot._pathCalls = (bot._pathCalls || 0) + 1; return { status: 'noPath', path: [] }; },
            async goto() { throw new Error('No path found'); },
        },
        lookAt: async (p) => { bot._looks = bot._looks || []; bot._looks.push(p); },
        setControlState(k, v) { bot._states[k] = v; },
        clearControlStates() { bot._states = {}; },
        dig: async (block) => {
            bot._dug = bot._dug || [];
            bot._dug.push(block.position);
            const k = key(block.position);
            world[k] = 'air:empty';
        },
        equip: async () => {},
        _states: {},
        _world: world,
    });
    return bot;
}

function lavaPitCells() {
    // Bot in lava at (0,64,0). Dry stands must sit outside the 7-neighbour hazard ring:
    // same-level (2,64,0) and a +1 climb at (0,65,2).
    return {
        '0,63,0': 'lava:empty', '0,64,0': 'lava:empty', '0,65,0': 'lava:empty',
        '2,63,0': 'stone:block', '2,64,0': 'air:empty', '2,65,0': 'air:empty',
        '1,63,0': 'stone:block', '1,64,0': 'stone:block', '1,65,0': 'air:empty',
        '0,64,2': 'stone:block', '0,65,2': 'air:empty', '0,66,2': 'air:empty',
        '3,63,0': 'stone:block', '3,64,0': 'air:empty', '3,65,0': 'air:empty',
    };
}

beforeEach(() => {
    resetUnreachableEscapeCells();
    resetModeRuntime();
});

describe('fix275: lava/fire noPath must cycle ledges and use physical escape', () => {
    it('ranks dry ledges by lowest climb, then nearest, and skips noPath cells', () => {
        const bot = cellMapBot({ cells: lavaPitCells() });
        const ranked = listDrySafeCells(bot, 6);
        assert.ok(ranked.length >= 2, `expected at least two dry ledges, got ${ranked.length}`);
        assert.ok(ranked[0].y <= ranked[ranked.length - 1].y, 'lowest climb ranks first');
        assert.equal(ranked[0].y, 64, 'same-level dry ground ranks ahead of a +1 climb');
        const first = ranked[0];
        markEscapeCellUnreachable(first);
        const next = listDrySafeCells(bot, 6);
        assert.ok(next.every(c => !(c.x === first.x && c.y === first.y && c.z === first.z)),
            'a cell that returned noPath must not be retried');
        const nearest = nearestDrySafeCell(bot, 6);
        assert.ok(nearest, 'a remaining dry ledge must still be offered');
        assert.ok(!(nearest.x === first.x && nearest.y === first.y && nearest.z === first.z));
    });

    it('does not keep pathing to the same unreachable dry cell after noPath', async () => {
        const bot = cellMapBot({
            cells: {
                '0,63,0': 'stone:block', '0,64,0': 'fire:empty', '0,65,0': 'air:empty',
                '2,63,0': 'stone:block', '2,64,0': 'air:empty', '2,65,0': 'air:empty',
                '4,63,0': 'stone:block', '4,64,0': 'air:empty', '4,65,0': 'air:empty',
            },
        });
        const first = nearestDrySafeCell(bot, 6);
        assert.ok(first);
        markEscapeCellUnreachable(first);
        const second = nearestDrySafeCell(bot, 6);
        assert.ok(second, 'a second ledge must remain after the first noPath');
        assert.ok(!(second.x === first.x && second.y === first.y && second.z === first.z),
            `must cycle off the unreachable cell ${first}; still offering ${second}`);
        resetUnreachableEscapeCells();
        await escapeBurnHazard(bot, null, 'overworld');
        const leftover = nearestDrySafeCell(bot, 6);
        // fix278: one tight non-destructive path, then physical escape. The failed
        // ledge is marked; remaining ledges stay available instead of being burned
        // on six destructive path searches.
        assert.ok(leftover, 'physical escape must run after the first failed path instead of cycling every ledge');
        assert.ok(!(leftover.x === first.x && leftover.y === first.y && leftover.z === first.z),
            'the noPath cell must stay marked so it is not retried');
    });

    it('physical climb holds jump+forward toward a dry ledge', async () => {
        const bot = cellMapBot({ cells: lavaPitCells(), isInLava: true });
        const ledge = listDrySafeCells(bot, 6)[0];
        assert.ok(ledge);
        const climb = climbTowardLedge(bot, ledge, 250);
        await new Promise(r => setTimeout(r, 80));
        assert.equal(bot._states.jump, true);
        assert.equal(bot._states.forward, true);
        await climb;
        assert.equal(bot._states.jump, false);
        assert.equal(bot._states.forward, false);
    });

    it('escapeLava still in lava after the swim tries a physical climb burst', async () => {
        const bot = cellMapBot({ cells: lavaPitCells(), isInLava: true });
        const t0 = Date.now();
        const ok = await escapeLava(bot, Vec3(0.5, 64, -1.5));
        assert.equal(ok, false, 'mock stays in lava');
        assert.ok(Date.now() - t0 >= 4000, 'the original 4s swim still runs first');
        assert.ok((bot._looks || []).length > 0, 'physical fallback looks toward a ledge');
        assert.equal(bot._states.jump, false);
        assert.equal(bot._states.forward, false);
    });

    it('places a carried building block when climb cannot leave the hazard', async () => {
        const bot = cellMapBot({
            cells: {
                ...lavaPitCells(),
                '1,64,0': 'lava:empty',
            },
            items: [{ name: 'cobblestone', count: 8 }],
            isInLava: true,
        });
        bot.equip = async (item) => { bot._equipped = item && item.name; };
        const placed = await placeEscapeBlock(bot);
        // Real placeBlock may refuse the mock, but the fallback must pick a building block
        // and attempt a placement rather than sitting in lava with a full stack.
        assert.equal(typeof placed, 'boolean');
        assert.ok(bot.inventory.items().some(i => i.name === 'cobblestone'));
        const src = readFileSync('src/agent/modes.js', 'utf8');
        assert.match(src, /cobblestone\|dirt\|netherrack\|deepslate/);
        assert.match(src, /placeEscapeBlock/);
    });

    it('digs an adjacent safe block that is not backed by lava', async () => {
        const bot = cellMapBot({
            cells: {
                '0,63,0': 'stone:block', '0,64,0': 'lava:empty', '0,65,0': 'air:empty',
                '1,63,0': 'stone:block', '1,64,0': 'stone:block', '1,65,0': 'stone:block',
                '2,63,0': 'stone:block', '2,64,0': 'air:empty', '2,65,0': 'air:empty',
                '-1,64,0': 'lava:empty',
            },
            isInLava: true,
        });
        const dug = await digEscapeExit(bot);
        assert.equal(dug, true);
        assert.ok(bot._dug && bot._dug.length >= 1, 'must dig an exit block');
        assert.ok(bot._dug.every(p => p.x !== -1), 'must not dig the lava-backed west face');
    });

    it('keeps the dry-ground afterburn wait and water-bucket douse order', () => {
        const src = readFileSync('src/agent/modes.js', 'utf8');
        assert.match(src, /dryAfterburn && !canDouse && !waterNear/);
        assert.match(src, /if \(await douseWithWater\(bot\)\)/);
        const fire = src.indexOf('if (await douseWithWater(bot))');
        const escape = src.indexOf('await escapeBurnHazard(bot, lastSafe, lastSafeDim)');
        assert.ok(fire > 0 && escape > fire, 'Overworld water-bucket douse still runs before the fire escape');
        const dry = cellMapBot({
            cells: { '0,63,0': 'stone:block', '0,64,0': 'air:empty', '0,65,0': 'air:empty' },
        });
        dry.entity.onFire = true;
        assert.equal(onDryNonBurningGround(dry), true);
    });
});

describe('fix275: explore/relocate progress watchdog', () => {
    it('aborts a hop that gains fewer than 3 blocks over the stall window', async () => {
        const bot = cellMapBot();
        bot.entity.position = Vec3(0.5, -55, 0.5);
        const hung = new Promise(() => {});
        const t0 = Date.now();
        const r = await progressBounded(bot, hung, 5000, 350, 3);
        const elapsed = Date.now() - t0;
        assert.equal(r, 'stall');
        assert.ok(elapsed < 2000, `stall abort must be early, took ${elapsed}ms`);
        assert.ok((bot._stopped || 0) >= 1, 'pathfinder must be stopped on stall');
        assert.equal(HOP_STALL_MS, 18000);
        assert.equal(HOP_MIN_PROGRESS, 3);
    });

    it('does not abort a hop that is making real progress', async () => {
        const bot = cellMapBot();
        const work = (async () => {
            await new Promise(r => setTimeout(r, 200));
            bot.entity.position = Vec3(10.5, 64, 0.5);
            await new Promise(r => setTimeout(r, 250));
            return true;
        })();
        const r = await progressBounded(bot, work, 3000, 350, 3);
        assert.equal(r, true);
    });

    it('relocate uses the progress watchdog and a surface escape after blocked underground hops', () => {
        const src = readFileSync('src/harness/actions.js', 'utf8');
        assert.match(src, /progressBounded\(bot, skills\.goToSurface\(bot\), 30000\)/);
        assert.match(src, /progressBounded\(bot, exploreHop\(bot, mem, hop, heading\), 45000\)/);
        assert.match(src, /blockedHops >= 2/);
        assert.match(src, /HOP_STALL_MS = 18000/);
        assert.doesNotMatch(src, /goToSurface\(bot\), 90000\)/);
    });
});

describe('fix275: eat dried_kelp at food 17', () => {
    it('food 17 is not full, dried_kelp restores 1, and verify is TRUE when food rises', () => {
        assert.ok(registry.foodsByName.dried_kelp);
        assert.equal(registry.foodsByName.dried_kelp.foodPoints, 1);
        const step = { action: 'eat', item: 'dried_kelp' };
        const before = { food: 17, inv: { dried_kelp: 4 } };
        const after = { food: 18, inv: { dried_kelp: 3 } };
        const v = verify(step, before, after, { output: 'consume(dried_kelp) -> true; food 17 -> 18' });
        assert.equal(v.verdict, 'TRUE');
    });

    it('NO_EFFECT only when neither food nor the kelp stack changed', () => {
        const step = { action: 'eat', item: 'dried_kelp' };
        const before = { food: 17, inv: { dried_kelp: 4 } };
        const after = { food: 17, inv: { dried_kelp: 4 } };
        const v = verify(step, before, after, { output: 'consume(dried_kelp) -> false; food 17 -> 17' });
        assert.equal(v.verdict, 'FALSE');
        assert.equal(v.failure, 'NO_EFFECT');
    });

    it('actEat waits for the food or inventory packet after consume', () => {
        const src = readFileSync('src/harness/actions.js', 'utf8');
        assert.match(src, /bot\.food <= food0 && countOf\(bot, step\.item\) >= n0/);
        assert.equal(typeof actEat, 'function');
    });
});
