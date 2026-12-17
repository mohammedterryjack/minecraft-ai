import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import { actCollect } from '../src/harness/actions.js';
import { junkBatch, TOSS_TARGET_FREE } from '../src/harness/harness.js';

// fix260: a collect step used to fail INVENTORY_FULL when the inventory was full, then only toss on the next
// step and walk away (live: 39x "collect diamond FALSE INVENTORY_FULL" then relocate, then died at night).
// The root cause is that collect never made space. The fix frees a junk batch BEFORE collecting (same hysteresis
// as the "nearly full" survival step), and only when the inventory is full. When there is no junk, it does not
// toss (never throw keep items) and still attempts the collect.
//
// The fake bot carries a full inventory (emptySlotCount() === 0) and runs the REAL getInventoryCounts +
// skills.discard + walkAway path. We observe the toss via bot.toss and the collect via bot.dig, and record the
// action order to prove toss happens before collect.

function makeBot(invCounts, { full = true } = {}) {
    const slots = Array(46).fill(null);
    let i = 5;
    for (const [name, count] of Object.entries(invCounts)) {
        slots[i] = { name, count, type: { id: 0, name } };
        i += 1;
    }
    const items = () => slots.filter(s => s !== null);
    const order = [];
    const addSlot = (name, count) => {
        const idx = slots.findIndex(s => s === null);
        if (idx >= 0) slots[idx] = { name, count, type: { id: 0, name } };
    };
    return {
        registry: { blocksByName: { obsidian: { id: 5 }, nether_portal: { id: 6 }, end_portal: { id: 7 } } },
        entity: { position: new Vec3(0, 64, 0), yaw: 0 },
        output: '',
        inventory: {
            slots,
            items,
            emptySlotCount: () => (full ? 0 : 20),
            findInventoryItem: (name) => slots.find(s => s && s.name === name) || null,
        },
        toss: async (type) => {
            order.push('toss:' + type.name);
            const slot = slots.find(s => s && s.name === type.name);
            if (slot) { slot.count -= 64; if (slot.count <= 0) slots[slots.indexOf(slot)] = null; }
            return true;
        },
        dig: async () => { order.push('dig'); addSlot('obsidian', 1); },
        canDigBlock: () => true,
        findBlocks: (o) => (o.matching === 5 ? [new Vec3(2, 64, 0)] : []),
        blockAt: (p) => ({ name: p.x === 2 ? 'obsidian' : 'air', position: p, boundingBox: 'block' }),
        equip: async () => {},
        nearestEntity: () => null,
        order,
    };
}

test('fix260: junkBatch selects the junk stack, empty when the inventory holds only keep items', () => {
    assert.deepEqual(junkBatch({ dirt: 64, oak_log: 64, diamond: 3 }, TOSS_TARGET_FREE), [{ item: 'dirt', count: 64 }]);
    assert.deepEqual(junkBatch({ oak_log: 64, diamond: 3, torch: 64 }, TOSS_TARGET_FREE), []);
});

test('fix260: full inventory with junk -> toss the junk BEFORE collecting', async () => {
    const bot = makeBot({ dirt: 64, oak_log: 64, diamond: 3 }, { full: true });
    const r = await actCollect(bot, { action: 'collect', block: 'obsidian', item: 'obsidian', count: 1 }, { harvestTools: () => null });
    assert.match(r.detail, /dug obsidian in reach/);
    assert.equal(bot.order.indexOf('toss:dirt'), 0);
    assert.ok(bot.order.indexOf('dig') > bot.order.indexOf('toss:dirt'), 'toss must happen before the collect dig');
});

test('fix260: full inventory with no junk -> no toss, collect still attempted', async () => {
    const bot = makeBot({ oak_log: 64, diamond: 3, torch: 64 }, { full: true });
    const r = await actCollect(bot, { action: 'collect', block: 'obsidian', item: 'obsidian', count: 1 }, { harvestTools: () => null });
    assert.match(r.detail, /dug obsidian in reach/);
    assert.equal(bot.order.length, 1);
    assert.equal(bot.order[0], 'dig');
});

test('fix260: not full -> never toss, collect proceeds directly', async () => {
    const bot = makeBot({ dirt: 64, oak_log: 64, diamond: 3 }, { full: false });
    const r = await actCollect(bot, { action: 'collect', block: 'obsidian', item: 'obsidian', count: 1 }, { harvestTools: () => null });
    assert.match(r.detail, /dug obsidian in reach/);
    assert.equal(bot.order.length, 1);
    assert.equal(bot.order[0], 'dig');
});
