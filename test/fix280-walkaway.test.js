import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import { walkAway } from '../src/harness/actions.js';

// fix280: the old walkAway tried a single direction (behind the facing) with one pathfind, so any
// blocked heading made it return false every time and the bot re-picked its own drop, looped in
// tossJunk. Now it tries the four compass points at `dist`; the first one that actually moves the
// bot >=4 blocks from where it started wins. `goToGoal` is injectable so tests drive the
// per-direction outcome.

function makeBot(x, z) {
    return { entity: { position: new Vec3(x, 64, z), yaw: 0 } };
}

// results: per call, false (pathfail) | 'move' (arrived at the goal) | 'nomove' (reported ok but
// the bot did not get there). Returns { fn, calls } where calls records the goal of each attempt.
function mockGoToGoal(results) {
    const calls = [];
    const fn = async (bot, goal) => {
        calls.push(goal);
        const r = results.shift();
        if (r === 'move') bot.entity.position = new Vec3(goal.x, bot.entity.position.y, goal.z);
        return r === 'move';
    };
    return { fn, calls };
}

test('fix280: walkAway tries multiple directions, wins when a later one moves the bot', async () => {
    const bot = makeBot(0, 0);
    const { fn, calls } = mockGoToGoal([false, 'move', 'move']);
    const ok = await walkAway(bot, 10, fn);
    assert.equal(ok, true);
    assert.equal(calls.length, 2, 'must stop at the first successful direction');
    // directions tried in order: +z, -z, +x, -x (dist 10 from origin)
    assert.equal(calls[0].x, 0);
    assert.equal(calls[0].z, 10);
    assert.equal(calls[1].x, 0);
    assert.equal(calls[1].z, -10);
    assert.equal(bot.entity.position.x, 0);
    assert.equal(bot.entity.position.z, -10);
});

test('fix280: walkAway returns false when every direction fails', async () => {
    const bot = makeBot(5, 5);
    const { fn, calls } = mockGoToGoal([false, false, false, false]);
    const ok = await walkAway(bot, 10, fn);
    assert.equal(ok, false);
    assert.equal(calls.length, 4, 'must try all four compass directions');
    assert.equal(bot.entity.position.x, 5);
    assert.equal(bot.entity.position.z, 5);
});

test('fix280: walkAway rejects a "success" that did not move the bot >=4 blocks', async () => {
    const bot = makeBot(0, 0);
    const { fn, calls } = mockGoToGoal(['nomove', 'nomove', 'move', 'move']);
    const ok = await walkAway(bot, 10, fn);
    assert.equal(ok, true);
    assert.equal(calls.length, 3);
    assert.equal(bot.entity.position.x, 10);
    assert.equal(bot.entity.position.z, 0);
});

test('fix280: walkAway returns false when every direction reports ok but never moves the bot', async () => {
    const bot = makeBot(0, 0);
    const { fn, calls } = mockGoToGoal(['nomove', 'nomove', 'nomove', 'nomove']);
    const ok = await walkAway(bot, 10, fn);
    assert.equal(ok, false);
    assert.equal(calls.length, 4);
    assert.equal(bot.entity.position.x, 0);
    assert.equal(bot.entity.position.z, 0);
});
