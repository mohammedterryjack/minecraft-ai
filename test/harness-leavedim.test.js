import test from 'node:test';
import assert from 'node:assert/strict';
import { actLeaveDim, ACTIONS } from '../src/harness/actions.js';
import { verify } from '../src/harness/verify.js';

test('harness leaveDim: sneaks until the datapack dimension is left, then releases sneak', async () => {
    const ctl = [];
    const bot = { game: { dimension: 'abh:void' }, setControlState: (k, v) => { ctl.push([k, v]); if (v) setTimeout(() => { bot.game.dimension = 'minecraft:overworld'; }, 600); } };
    const r = await actLeaveDim(bot, { action: 'leaveDim', target: 'abh:void' });
    assert.match(r.detail, /now overworld/);
    assert.deepEqual(ctl, [['sneak', true], ['sneak', false]]);
    assert.equal(ACTIONS.leaveDim, actLeaveDim);
});

test('harness leaveDim verdict is the dimension reached', () => {
    const v1 = verify({ action: 'leaveDim', target: 'abh:void' }, { inv: {}, dim: 'abh:void', health: 20 }, { inv: {}, dim: 'overworld', health: 20 }, { output: '' });
    const v2 = verify({ action: 'leaveDim', target: 'abh:void' }, { inv: {}, dim: 'abh:void', health: 20 }, { inv: {}, dim: 'abh:void', health: 20 }, { output: '' });
    assert.equal(v1.verdict, 'TRUE');
    assert.notEqual(v2.verdict, 'TRUE');
});
