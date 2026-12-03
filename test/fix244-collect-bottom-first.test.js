/**
 * fix244: the seeded collectBlock mines the lowest block of a column of the same kind first, so the drop lands on the
 * floor (a drop rests on the block below it) instead of up in a trunk/stack out of pickup reach. Several block kinds.
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const registry = require('prismarine-registry')('1.20.4');
const { Vec3 } = require('vec3');
let Voyager;
before(async () => { Voyager = (await import('../src/agent/voyager.js')).Voyager; });

// a world of named blocks; dig removes the block; a drop lands on the first non-air block below and is picked up only
// if it rests at the floor level the bot stands on (y0)
function world(blocks, y0) {
    const at = new Map(blocks.map(([n, x, y, z]) => [`${x},${y},${z}`, n]));
    const inv = {};
    const dug = [];
    const blockAt = p => { const n = at.get(`${p.x},${p.y},${p.z}`); return n ? { name: n, position: new Vec3(p.x, p.y, p.z), canHarvest: () => true } : null; };
    const bot = { registry, interrupt_code: false, heldItem: null, entity: { position: new Vec3(0, y0, 0) }, blockAt };
    bot.dig = async b => {
        at.delete(`${b.position.x},${b.position.y},${b.position.z}`);
        dug.push(b.position.y);
        let y = b.position.y; while (y > y0 && !at.get(`${b.position.x},${y - 1},${b.position.z}`)) y--;
        if (y === y0) inv[b.name] = (inv[b.name] || 0) + 1;   // reachable drop
    };
    const nearest = (bot, pred) => {
        const all = [...at.entries()].map(([k, n]) => { const [x, y, z] = k.split(',').map(Number); return { name: n, position: new Vec3(x, y, z), canHarvest: () => true }; }).filter(b => pred(b));
        all.sort((a, b) => a.position.distanceTo(bot.entity.position.offset(0, 1.6, 0)) - b.position.distanceTo(bot.entity.position.offset(0, 1.6, 0)));
        return all.slice(0, 1);
    };
    return { bot, inv, dug, nearest };
}
function seeded(w) {
    const code = Voyager.SEEDED_PRIMITIVES.find(p => p.name === 'collectBlock').code;
    const f = new Function('getNearestBlocksWhere', 'equipToolForBlock', 'goToPosition', 'pickupNearbyItems', 'roomForItem', 'getInventoryCounts', 'log', '__mcPreconditionUnmet__',
        `${code}\nreturn collectBlock;`);
    return f(w.nearest, async b => { b.canHarvest = () => true; }, async () => true, async () => true, () => 64, () => ({ ...w.inv }), () => {}, () => {});
}
describe('fix244: collect mines a column bottom-up so drops land on the floor', () => {
    for (const kind of ['spruce_log', 'oak_log', 'birch_log', 'sand']) {
        it(`${kind}: a 4-high column next to the bot (nearest block at eye level) yields 4 of 4`, async () => {
            // floor at y=64; column at x=2 from y=64..67; the bot's eye (65.6) is nearest the y=66 block
            const w = world([[kind, 2, 64, 0], [kind, 2, 65, 0], [kind, 2, 66, 0], [kind, 2, 67, 0]], 64);
            const ok = await seeded(w)(w.bot, kind, 4);
            assert.strictEqual(ok, true);
            assert.deepStrictEqual(w.dug, [64, 65, 66, 67], 'dug bottom-up');
            assert.strictEqual(w.inv[kind], 4);
        });
    }
    it('a single block (no column) is mined as before', async () => {
        const w = world([['oak_log', 1, 64, 1]], 64);
        assert.strictEqual(await seeded(w)(w.bot, 'oak_log', 1), true);
        assert.deepStrictEqual(w.dug, [64]);
    });
});
