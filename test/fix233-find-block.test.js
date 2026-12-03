// fix233: "reach <block>" is the Finding primitive findBlock (Plan4MC Finding: explore to locate, then approach).
import test from 'node:test';
import assert from 'node:assert/strict';
import { markPreconditionUnmet, peekPreconditionUnmet } from '../src/agent/precondition.js';
import { getLoadedRadius } from '../src/agent/library/world.js';

let Voyager;
test.before(async () => {
    const mod = await import('../src/agent/voyager.js');
    mod._setVersionForTest('1.20.4');
    Voyager = mod.Voyager;
});

const vec = (x, y, z) => ({ x, y, z, distanceTo(o) { return Math.hypot(o.x - x, o.y - y, o.z - z); }, toString() { return `(${x}, ${y}, ${z})`; } });

function harness({ blockAfterLegs, travelOk = true }) {
    const calls = { travel: [], goTo: [], radius: [] };
    let legs = 0;
    const bot = {
        registry: { blocksByName: { oak_log: {} } },
        entity: { position: vec(0, 15, 0) },
        world: { getColumns: () => [{ chunkX: '0', chunkZ: '0' }, { chunkX: '5', chunkZ: '0' }, { chunkX: '-5', chunkZ: '0' }] },
    };
    const getNearestBlock = (b, name, r) => { calls.radius.push(r); return legs >= blockAfterLegs ? { position: vec(40, 70, 3) } : null; };
    const goToPosition = async (b, x, y, z) => { calls.goTo.push([x, y, z]); bot.entity.position = vec(x, y, z - 2); };
    const travelTo = async (b, x, y, z) => { calls.travel.push([x, z]); legs++; if (travelOk) bot.entity.position = vec(x, y, z); return travelOk; };
    const getNearbyBlockTypes = () => (bot.entity.position.y === 70 ? ['oak_log', 'dirt'] : ['stone']);
    const src = Voyager.SEEDED_PRIMITIVES.find(p => p.name === 'findBlock').code;
    const fn = new Function('log', 'getLoadedRadius', 'getNearestBlock', 'goToPosition', 'travelTo', 'getNearbyBlockTypes', '__mcPreconditionUnmet__', `${src}\nreturn findBlock;`)(
        () => {}, getLoadedRadius, getNearestBlock, goToPosition, travelTo, getNearbyBlockTypes, markPreconditionUnmet);
    return { bot, fn, calls };
}

test('fix233: a block in the loaded world is walked to, searching the loaded radius (not a constant)', async () => {
    const h = harness({ blockAfterLegs: 0 });
    assert.equal(await h.fn(h.bot, 'oak_log'), true);
    assert.deepStrictEqual(h.calls.travel, []);
    assert.deepStrictEqual(h.calls.goTo, [[40, 70, 3]]);
    assert.equal(h.calls.radius[0], Math.floor(Math.hypot(5 * 16 + 8, 8)), 'radius = farthest loaded column');
});

test('fix233: an unloaded block is searched by an expanding square, rescanning after each leg', async () => {
    const h = harness({ blockAfterLegs: 2 });
    assert.equal(await h.fn(h.bot, 'oak_log'), true);
    assert.equal(h.calls.travel.length, 2);
    assert.ok(h.calls.travel[0][0] > 0 && h.calls.travel[0][1] === 0, 'first leg east');
    assert.ok(h.calls.travel[1][1] > 0, 'second leg south');
});

test('fix233: a leg that cannot be travelled ends with the reach need', async () => {
    const h = harness({ blockAfterLegs: 99, travelOk: false });
    assert.equal(await h.fn(h.bot, 'oak_log'), false);
    assert.deepStrictEqual(peekPreconditionUnmet(h.bot).need, { item: 'oak_log', count: 1, reason: 'reach' });
});

test('fix233: a non-block name throws', async () => {
    const h = harness({ blockAfterLegs: 0 });
    await assert.rejects(() => h.fn(h.bot, 'diamond_sword'), /not a block in the game data/);
});

test('fix233: "reach <block>" routes to findBlock', () => {
    const v = Object.create(Voyager.prototype);
    v.skills = [{ name: 'findBlock', code: Voyager.SEEDED_PRIMITIVES.find(p => p.name === 'findBlock').code, demoted: false }];
    const r = v._structuredReplay('reach oak_log');
    assert.equal(r.name, 'findBlock');
    assert.equal(r.call, 'await findBlock(bot, "oak_log");');
});

test('fix233: getLoadedRadius throws with no loaded columns', () => {
    assert.throws(() => getLoadedRadius({ entity: { position: vec(0, 0, 0) }, world: { getColumns: () => [] } }), /no loaded chunk columns/);
});
