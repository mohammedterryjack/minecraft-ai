import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { HarnessMemory } from '../src/harness/memory.js';
import { usePortal } from '../src/harness/specials.js';
const require = createRequire(import.meta.url);
const Vec3 = require('vec3');

// fix286: a remembered location that the bot cannot reach in one action is retried forever
// (live 09:00: portal at (230,-23,322) never reached -> enter_nether parked -> ladder idle).
// After 3 consecutive not-reacheds the location must be forgotten so the ladder can re-choose.

test('fix286: not-reached counter is per-location, forgets on the 3rd miss, resets on reach', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fix286-'));
    const mem = new HarnessMemory(dir);
    const target = new Vec3(230, -23, 322);
    mem.rememberBlock('nether_portal', target, 'overworld');
    assert.equal(mem.notReached('nether_portal', target), false, '1st miss: remember');
    assert.equal(mem.notReached('nether_portal', target), false, '2nd miss: remember');
    assert.ok(mem.knownBlock('nether_portal', null), 'still remembered after 2 misses');
    assert.equal(mem.notReached('nether_portal', target), true, '3rd miss: forget');
    assert.ok(!mem.knownBlock('nether_portal', null), 'location forgotten after 3 not-reached');
    // a re-remembered location starts over
    mem.rememberBlock('nether_portal', target, 'overworld');
    assert.equal(mem.notReached('nether_portal', target), false, 're-remembered starts at 1');
    // reaching the location resets the count (consecutive, not cumulative)
    mem.notReached('nether_portal', target);
    mem.resetNotReached('nether_portal', target);
    assert.equal(mem.notReached('nether_portal', target), false, 'reset after reach');
    assert.equal(mem.notReached('nether_portal', target), false, 'count is back to 1 again');
    // independent location keeps its own counter
    const other = new Vec3(10, 10, 10);
    mem.rememberBlock('nether_portal', other, 'overworld');
    assert.equal(mem.notReached('nether_portal', other), false, 'different location is independent');
});

test('fix286: usePortal forgets a remembered portal after 3 not-reached and flags forgotten', async () => {
    const makeBot = (pos) => ({
        entity: { position: pos },
        game: { dimension: 'overworld', minY: -64 },
        world: { getBlockStateId: () => null },
        registry: { blocksByStateId: {} },
        modes: { isOn: () => true },
        chat: () => {},
        output: '',
        food: 20,
        blockAt: () => null,
        interrupt_code: null,
    });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fix286-'));
    const mem = new HarnessMemory(dir);
    // portal within PORTAL_REACH of the bot (so it resolves as the target), but 50 blocks away —
    // not reachable in one walk, same shape as the live (230,-23,322) portal the bot kept failing
    const portal = new Vec3(50, 70, 0);
    mem.rememberBlock('nether_portal', portal, 'overworld');
    mem.data.portals = { overworld: { x: 50, y: 70, z: 0 } };
    const bot = makeBot(new Vec3(0, 70, 0));
    for (let i = 0; i < 3; i++) {
        const res = await usePortal(bot, mem);
        assert.ok(res.detail.includes('not reached'), `attempt ${i + 1}: ${res.detail}`);
        assert.equal(!!res.forgotten, i === 2, `attempt ${i + 1}: forgotten flag only on the 3rd miss`);
    }
    assert.ok(!mem.data.portals.overworld, 'portal position forgotten');
    assert.ok(!mem.knownBlock('nether_portal', null), 'block memory forgotten');
});

test('fix286: a memory without notReached (plain object) keeps the old not-reached behaviour', async () => {
    const makeBot = (pos, blockAt) => ({
        entity: { position: pos },
        game: { dimension: 'overworld', minY: -64 },
        world: { getBlockStateId: () => null },
        registry: { blocksByStateId: {} },
        modes: { isOn: () => true },
        chat: () => {},
        output: '',
        food: 20,
        blockAt: () => blockAt,
        interrupt_code: null,
    });
    const portal = { x: 210, y: 70, z: 0 };
    const bot = makeBot(new Vec3(0, 70, 0), null);
    const mem = { data: { portals: { overworld: portal } }, knownBlock: () => null, forgetBlockNear: () => {}, save: () => {} };
    const res = await usePortal(bot, mem);
    assert.ok(res.detail.includes('not reached'), `expected not-reached, got: ${res.detail}`);
    assert.ok(mem.data.portals.overworld, 'an un-reached but valid portal must not be forgotten');
});
