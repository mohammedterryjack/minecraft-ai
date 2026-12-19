// fix264: a survival inventory that is full of kept items (ores, ingots, blocks) has no empty slot
// and no junk to toss. The bot must deposit the surplus kept items into the nearest chest (32 blocks)
// while spares essential gear, and when no chest is within 32 blocks it must keep the items (NO_TARGET)
// rather than silently tossing kept items.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import * as actions from '../src/harness/actions.js';
import { depositCandidates, isEssential, BUILD_RESERVE } from '../src/harness/harness.js';
import { _setVersionForTest } from '../src/utils/mcdata.js';
// getNearestBlock -> getBlockId needs the registry loaded (the login handler does this at boot).
_setVersionForTest('26.1');

// A fake bot whose inventory / nearest-block search / chest interaction match the real code paths used
// by actDepositChest -> skills.putInChest (getNearestBlock, _reachBlock/canReachBlock, outOfReach,
// openContainer/deposit/close). The bot stands adjacent to the chest so canReachBlock succeeds without
// any pathfinding.
function makeBot({ chestAt, slots, food = 10, pos = [1, 64, 0] }) {
    const chestPos = chestAt ? new Vec3(chestAt[0], chestAt[1], chestAt[2]) : null;
    const inventory = slots.map(({ name, count }) => ({ name, count, type: { id: 0, name } }));
    return {
        entity: { position: new Vec3(pos[0], pos[1], pos[2]), eyeHeight: 1.62 },
        game: { gameMode: 'survival' },
        food,
        inventory: {
            items: () => inventory,
            findInventoryItem: (name) => inventory.find((s) => s.name === name) || null,
            emptySlotCount: () => inventory.filter((s) => s.count === 0).length,
        },
        world: {
            raycast: () => (chestPos ? { position: chestPos.clone(), distance: 1 } : null),
        },
        findBlocks: () => (chestPos ? [chestPos.clone()] : []),
        blockAt: (p) => (chestPos && p.equals(chestPos) ? { position: chestPos.clone(), name: 'chest' } : null),
        openContainer: () => ({
            deposit: (type, slot, count) => {
                const s = inventory.find((x) => x.name === type.name);
                if (s) s.count = Math.max(0, s.count - count);
                return Promise.resolve();
            },
            close: () => Promise.resolve(),
        }),
    };
}

function invOf(bot) {
    const inv = {};
    for (const s of bot.inventory.items()) inv[s.name] = s.count;
    return inv;
}

const FOODS = ['bread', 'beef', 'porkchop', 'chicken'];

describe('fix264: depositCandidates selection', () => {
    it('spares essential gear and deposits non-essential kept items', () => {
        const inv = {
            iron_pickaxe: 1,      // essential (tool)
            diamond_sword: 1,     // essential (weapon)
            iron_chestplate: 1,   // essential (armor)
            shield: 1,            // essential
            iron_ingot: 8,        // depositable (ingot)
            raw_iron: 10,         // depositable (raw ore)
            cobblestone: 100,     // depositable (block, above build reserve)
            bread: 20,            // food, held back while hungry
        };
        const dep = depositCandidates(inv, 10, FOODS);
        for (const e of ['iron_pickaxe', 'diamond_sword', 'iron_chestplate', 'shield']) {
            assert.ok(!dep.some((d) => d.item === e), `should not deposit essential ${e}`);
        }
        assert.ok(!dep.some((d) => d.item === 'bread'), 'should not deposit food while food < 15');
        assert.equal(dep.find((d) => d.item === 'iron_ingot').count, 8);
        assert.equal(dep.find((d) => d.item === 'raw_iron').count, 10);
        assert.equal(dep.find((d) => d.item === 'cobblestone').count, 100 - BUILD_RESERVE);
    });

    it('releases food only when food >= 15', () => {
        const inv = { bread: 20, iron_ingot: 4 };
        assert.ok(!depositCandidates(inv, 14, FOODS).some((d) => d.item === 'bread'), 'no food deposit below 15');
        assert.equal(depositCandidates(inv, 15, FOODS).find((d) => d.item === 'bread').count, 20);
    });

    it('reserves cobblestone below BUILD_RESERVE', () => {
        assert.deepEqual(depositCandidates({ cobblestone: 64 }, 10, FOODS), []);
        assert.equal(depositCandidates({ cobblestone: 65 }, 10, FOODS).find((d) => d.item === 'cobblestone').count, 1);
    });

    it('isEssential is true for gear and false for ores/blocks/food', () => {
        for (const n of ['diamond_pickaxe', 'iron_sword', 'shield', 'bucket', 'flint_and_steel', 'obsidian', 'bow', 'arrow']) {
            assert.equal(isEssential(n), true, `${n} is essential`);
        }
        for (const n of ['iron_ingot', 'cobblestone', 'bread', 'raw_iron']) {
            assert.equal(isEssential(n), false, `${n} is not essential`);
        }
    });
});

describe('fix264: actDepositChest', () => {
    it('deposits non-essential kept items and spares essential gear when a chest is within 32', async () => {
        const slots = [
            { name: 'iron_pickaxe', count: 1 },  // essential
            { name: 'diamond_sword', count: 1 }, // essential
            { name: 'iron_ingot', count: 8 },    // depositable
            { name: 'raw_iron', count: 10 },     // depositable
        ];
        const bot = makeBot({ chestAt: [0, 64, 0], slots, food: 10 });
        const inv = {};
        for (const s of slots) inv[s.name] = s.count;
        const dep = depositCandidates(inv, 10, FOODS);
        assert.equal(dep.length, 2, 'only the two non-essential kept items are candidates');

        const r = await actions.actDepositChest(bot, { items: dep, target: 'chest' });
        assert.ok(r.detail.includes('putInChest'), 'expected a putInChest detail, got: ' + r.detail);

        const after = invOf(bot);
        assert.equal(after.iron_ingot, 0, 'ingot deposited into chest');
        assert.equal(after.raw_iron, 0, 'raw ore deposited into chest');
        assert.equal(after.iron_pickaxe, 1, 'essential tool spared');
        assert.equal(after.diamond_sword, 1, 'essential weapon spared');
    });

    it('keeps kept items (NO_TARGET, nothing tossed) when no chest is within 32', async () => {
        const slots = [
            { name: 'iron_pickaxe', count: 1 },  // essential
            { name: 'diamond_sword', count: 1 }, // essential
            { name: 'iron_ingot', count: 8 },    // depositable
            { name: 'raw_iron', count: 10 },     // depositable
        ];
        const bot = makeBot({ chestAt: null, slots, food: 10 });
        const inv = {};
        for (const s of slots) inv[s.name] = s.count;
        const dep = depositCandidates(inv, 10, FOODS);
        assert.equal(dep.length, 2, 'deposit candidates are computed even without a chest');

        const r = await actions.actDepositChest(bot, { items: dep, target: 'chest' });
        assert.ok(r.detail.includes('no chest within 32'), 'expected NO_TARGET detail, got: ' + r.detail);

        const after = invOf(bot);
        assert.equal(after.iron_ingot, 8, 'ingot preserved (no toss)');
        assert.equal(after.raw_iron, 10, 'raw ore preserved (no toss)');
        assert.equal(after.iron_pickaxe, 1, 'essential tool preserved');
        assert.equal(after.diamond_sword, 1, 'essential weapon preserved');
    });
});
