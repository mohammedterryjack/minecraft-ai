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
