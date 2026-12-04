import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import { isSafeStand, escapeLava } from '../src/agent/modes.js';
import { lavaSideCells } from '../src/harness/actions.js';

const blk = (name, bb = name === 'air' || name === 'lava' ? 'empty' : 'block') => ({ name, boundingBox: bb });

test('fix225: safe stand needs ground, no lava/fire at feet/head, solid non-hot floor', () => {
    const mk = (below, onGround = true) => ({ entity: { onGround, position: new Vec3(0, 64, 0) }, blockAt: () => blk(below) });
    assert.equal(isSafeStand(mk('stone'), blk('air'), blk('air')), true);
    assert.equal(isSafeStand(mk('magma_block'), blk('air'), blk('air')), false);
    assert.equal(isSafeStand(mk('stone'), blk('lava'), blk('air')), false);
    assert.equal(isSafeStand(mk('stone', false), blk('air'), blk('air')), false);
});

test('fix225: escapeLava swims toward the last safe cell and releases controls', async () => {
    let pos = new Vec3(0, 64, 0), ticks = 0;
    const ctl = {};
    const bot = {
        health: 20, entity: { get position() { return pos; } },
        pathfinder: { setGoal() {} },
        blockAt: () => blk(ticks++ < 5 ? 'lava' : 'air'),
        lookAt: async () => {}, setControlState: (k, v) => { ctl[k] = v; },
    };
    const ok = await escapeLava(bot, new Vec3(0.5, 64, 1.5));
    assert.equal(ok, true);
    assert.deepEqual(ctl, { forward: false, sprint: false, jump: false });
});

test('fix225: collect targets with lava above/beside are excluded', () => {
    const at = { '0,64,0': 'obsidian', '1,64,0': 'lava', '5,64,5': 'obsidian' };
    const bot = { registry: { blocksByName: { obsidian: { id: 7 } } },
        findBlocks: () => [new Vec3(0, 64, 0), new Vec3(5, 64, 5)],
        blockAt: (p) => blk(at[`${p.x},${p.y},${p.z}`] || 'stone') };
    const ex = lavaSideCells(bot, 'obsidian');
    assert.equal(ex.length, 1);
    assert.ok(ex[0].equals(new Vec3(0, 64, 0)));
});
