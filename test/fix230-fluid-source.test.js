import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import { fluidSources } from '../src/harness/actions.js';

test('fix230: only source blocks (metadata 0) count, nearest first, searched wide', () => {
    const cells = { '1,64,0': 3, '10,64,0': 0, '20,64,0': 0 };
    let asked = null;
    const bot = { entity: { position: new Vec3(0, 64, 0) }, registry: { blocksByName: { water: { id: 9 } } },
        findBlocks: (o) => { asked = o; return Object.keys(cells).map(k => new Vec3(...k.split(',').map(Number))); },
        blockAt: (p) => ({ name: 'water', position: p, metadata: cells[`${p.x},${p.y},${p.z}`] }) };
    const s = fluidSources(bot, 'water', 32);
    assert.equal(asked.maxDistance, 32);
    assert.deepEqual(s.map(b => b.position.x), [10, 20]);
});

test('fix231: fill targets only exposed sources within reach', async () => {
    const { fillCandidates } = await import('../src/harness/actions.js');
    const cells = { '1,63,0': ['water', 0], '1,64,0': ['obsidian'], '2,63,1': ['water', 0], '2,64,1': ['air'], '9,63,0': ['water', 0], '9,64,0': ['air'] };
    const bot = { entity: { position: new Vec3(0, 64, 0) }, registry: { blocksByName: { water: { id: 9 } } },
        findBlocks: () => ['1,63,0', '2,63,1', '9,63,0'].map(k => new Vec3(...k.split(',').map(Number))),
        blockAt: (p) => { const c = cells[`${p.x},${p.y},${p.z}`] || ['stone']; return { name: c[0], position: p, metadata: c[1], boundingBox: c[0] === 'air' ? 'empty' : 'block' }; } };
    assert.deepEqual(fillCandidates(bot, 'water').map(b => `${b.position.x},${b.position.z}`), ['2,1']);
});

test('fix232: a block the collect step could not get is skipped for a while', async () => {
    const { markUnreachable, unreachableCells } = await import('../src/harness/actions.js');
    markUnreachable('obsidian', new Vec3(1, 2, 3), 60);
    assert.equal(unreachableCells('obsidian').length, 1);
    assert.equal(unreachableCells('stone').length, 0);
    await new Promise(r => setTimeout(r, 80));
    assert.equal(unreachableCells('obsidian').length, 0);
});

test('fix233: a collect target in reach is dug directly (no pathfinding); lava below excludes a target', async () => {
    const { actCollect, lavaSideCells } = await import('../src/harness/actions.js');
    const inv = [];
    const at = { '2,64,0': 'obsidian', '2,63,0': 'stone', '9,64,0': 'obsidian', '9,63,0': 'lava' };
    const blockAt = (p) => ({ name: at[`${p.x},${p.y},${p.z}`] || 'air', position: p, boundingBox: 'block' });
    const bot = { entity: { position: new Vec3(0, 64, 0) }, registry: { blocksByName: { obsidian: { id: 5 }, nether_portal: { id: 6 }, end_portal: { id: 7 } } },
        findBlocks: (o) => (o.matching === 5 ? [new Vec3(2, 64, 0), new Vec3(9, 64, 0)] : []), blockAt,
        inventory: { items: () => inv }, canDigBlock: () => true, dig: async () => { inv.push({ name: 'obsidian', count: 1 }); }, equip: async () => {} };
    assert.deepEqual(lavaSideCells(bot, 'obsidian').map(p => p.x), [9]);
    const r = await actCollect(bot, { action: 'collect', block: 'obsidian', item: 'obsidian', count: 1 }, { harvestTools: () => null });
    assert.match(r.detail, /dug obsidian in reach at \(2, 64, 0\) -> true/);
});

test('fix234: pourable lava = open above and not lava below', async () => {
    const { pourable } = await import('../src/harness/actions.js');
    const at = { '0,65,0': 'air', '0,63,0': 'stone', '1,65,0': 'air', '1,63,0': 'lava', '2,65,0': 'stone', '2,63,0': 'stone' };
    const bot = { blockAt: (p) => ({ name: at[`${p.x},${p.y},${p.z}`] || 'stone', boundingBox: (at[`${p.x},${p.y},${p.z}`] || 'stone') === 'air' ? 'empty' : 'block' }) };
    const b = (x) => ({ position: new Vec3(x, 64, 0) });
    assert.deepEqual([0, 1, 2].map(x => pourable(bot, b(x))), [true, false, false]);
});
