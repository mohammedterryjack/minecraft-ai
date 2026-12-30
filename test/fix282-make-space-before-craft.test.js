// fix282: the harness verifies craft by counting the carried inventory. A full inventory makes
// craftRecipe fail before any space is freed, so the crafted item never reaches the carried slots and the
// goal ("equip shield ... it is in inventory") is never satisfied -> the edge gets banned and the bot idles.
// Root cause of the wasted craft: actCraft never made space (actCollect does, via the shared block). This test
// pins the make-space-then-craft ordering on actCraft, so a full inventory tosses junk BEFORE the craft is
// attempted and the crafted item lands in the carried slots.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import Registry from 'prismarine-registry';
import { actCraft } from '../src/harness/actions.js';
import * as mcdata from '../src/utils/mcdata.js';

const VER = '1.21.4';

before(async () => {
    mcdata._setVersionForTest(VER);
});

function makeBot(invCounts, { full = true } = {}) {
    const slots = new Array(46).fill(null);
    let i = 9;
    for (const [name, count] of Object.entries(invCounts)) {
        slots[i] = { name, count, type: { id: 0, name } };
        i += 1;
    }
    const order = [];
    const addSlot = (name, count) => {
        const idx = slots.findIndex(s => s === null);
        if (idx >= 0) slots[idx] = { name, count, type: { id: 0, name } };
    };
    // A 2x2-grid (no crafting-table) recipe: 2 oak_log -> 1 stick. bot.recipesFor returns it when table === null,
    // so craftRecipe takes the table-less path and calls bot.craft directly (the table branch is skipped).
    // Empty crafting slots are represented as { id: -1 } (prismarine-recipe convention).
    const oakId = mcdata.getItemId('oak_log');
    const recipe = { inShape: [[{ id: oakId, count: 1 }, { id: -1, count: 0 }], [{ id: oakId, count: 1 }, { id: -1, count: 0 }]] };
    return {
        registry: Registry(VER),
        entity: { position: new Vec3(0, 64, 0), yaw: 0 },
        output: '',
        inventory: {
            slots,
            inventoryStart: 9,
            inventoryEnd: 45,
            items: () => slots.filter(s => s !== null),
            emptySlotCount: () => (full ? 0 : 20),
            findInventoryItem: (name) => slots.find(s => s && s.name === name) || null,
        },
        recipesFor: (id, table) => (table === null ? [recipe] : []),
        craft: async (r, n, table) => { order.push('craft'); addSlot('stick', 1); return true; },
        toss: async (type) => {
            order.push('toss:' + type.name);
            const slot = slots.find(s => s && s.name === type.name);
            if (slot) { slot.count -= 64; if (slot.count <= 0) slots[slots.indexOf(slot)] = null; }
            return true;
        },
        blockAt: (p) => ({ name: 'air', position: p, boundingBox: 'block' }),
        findBlocks: () => [],
        equip: async () => {},
        nearestEntity: () => null,
        order,
    };
}

function countOf(bot, name) {
    return bot.inventory.items().filter(i => i.name === name).reduce((a, i) => a + i.count, 0);
}

test('actCraft makes space (tosses junk) before crafting when the inventory is full', async () => {
    const bot = makeBot({ dirt: 64, oak_log: 64, diamond: 3 }, { full: true });
    const res = await actCraft(bot, { item: 'stick', crafts: 1 });
    assert.match(res.detail, /craftRecipe\(stick, 1\) -> true/, `actCraft should succeed: ${res.detail}`);
    const tossIdx = bot.order.indexOf('toss:dirt');
    const craftIdx = bot.order.indexOf('craft');
    assert.ok(tossIdx >= 0, `toss:dirt should be attempted (order: ${bot.order.join(', ')})`);
    assert.ok(craftIdx >= 0, `craft should be called (order: ${bot.order.join(', ')})`);
    assert.ok(tossIdx < craftIdx, `toss:dirt must happen before craft (order: ${bot.order.join(', ')})`);
    assert.equal(countOf(bot, 'stick'), 1, 'the crafted stick should land in the carried slots');
});

test('actCraft does not toss when the inventory has space and crafts directly', async () => {
    const bot = makeBot({ oak_log: 64, diamond: 3 }, { full: false });
    const res = await actCraft(bot, { item: 'stick', crafts: 1 });
    assert.match(res.detail, /craftRecipe\(stick, 1\) -> true/, `actCraft should succeed: ${res.detail}`);
    assert.ok(!bot.order.includes('toss:dirt'), `no toss expected when not full (order: ${bot.order.join(', ')})`);
    assert.ok(bot.order.includes('craft'), `craft should be called (order: ${bot.order.join(', ')})`);
    assert.equal(countOf(bot, 'stick'), 1, 'the crafted stick should land in the carried slots');
});
