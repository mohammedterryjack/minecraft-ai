import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { scanNearby } from '../src/harness/perception.js';
const require = createRequire(import.meta.url);
const Vec3 = require('vec3');
const reg = require('minecraft-data')('26.1');

test('harness perception: one raw-state scan finds the nearest block of each name, without findBlock', async () => {
    const log = reg.blocksByName.spruce_log.minStateId, stone = reg.blocksByName.stone.defaultState;
    let calls = 0;
    const bot = {
        registry: reg, game: { minY: -64 }, entity: { position: new Vec3(0.5, 70, 0.5) },
        findBlock() { throw new Error('findBlock must not be used'); },
        world: { getBlockStateId(p) { calls++; if (p.y < 66) return stone; if (p.x === 5 && p.z === 3 && p.y === 70) return log; if (p.x === 9 && p.z === 9 && p.y === 70) return log; return 0; } },
    };
    const t = Date.now();
    const m = await scanNearby(bot, { r: 24, dy: 12 });
    assert.ok(Date.now() - t < 3000, 'scan is fast');
    assert.deepEqual(m.get('spruce_log').pos.toArray(), [5, 70, 3]);
    assert.ok(m.has('stone'));
    assert.ok(!m.has('air'));
    assert.equal(calls, 49 * 49 * 25);
});

test('harness find family: any log satisfies a log find; ore matches its deepslate variant', async () => {
    const { familyOf } = await import('../src/harness/harness.js');
    const m = new Map([['birch_log', {}], ['stripped_oak_log', {}], ['stone', {}]]);
    assert.deepEqual(familyOf('spruce_log', m), ['birch_log']);
    assert.deepEqual(familyOf('iron_ore', m), ['iron_ore', 'deepslate_iron_ore']);
    assert.deepEqual(familyOf('cow', m), ['cow']);
});
