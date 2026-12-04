import test from 'node:test';
import assert from 'node:assert/strict';
import * as mc from '../src/utils/mcdata.js';

test('fix223: an ignored enemy is not hostile until the ignore expires', () => {
    const m = { id: 4242, name: 'mannequin', type: 'mob', metadata: [] };
    assert.equal(mc.isHostile(m), true);
    mc.ignoreEnemy(m, 50);
    assert.equal(mc.isHostile(m), false);
    const until = Date.now() + 80; while (Date.now() < until) {}
    assert.equal(mc.isHostile(m), true);
});
