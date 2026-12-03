/**
 * fix240: a slot need reported inside a failed run, whose item still does not fit, is chained as a free-space step
 * even when the frame that noticed it was swallowed by its caller. Several items; no item names in voyager code.
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { _setVersionForTest as setMcVersion } from '../src/utils/mcdata.js';

const require = createRequire(import.meta.url);
const VER = '1.20.4';
const registry = require('prismarine-registry')(VER);
const { Recipe } = require('prismarine-recipe')(registry);

let Voyager;
before(async () => {
    const mod = await import('../src/agent/voyager.js');
    Voyager = mod.Voyager;
    mod._setVersionForTest(VER);
    setMcVersion(VER);
});

function mkV(inventory) {
    const v = Object.create(Voyager.prototype);
    v.agent = { bot: { version: VER, registry, recipesAll: id => Recipe.find(id), inventory: { emptySlotCount: () => 30 } } };
    v.skills = [];
    v.progress = { subgoals: [], decomposed: {}, failed: [], completedAt: {}, completed: [], blockers: [], recipeEdges: {}, goalStats: {} };
    v._saveProgress = () => {};
    v._curSub = null;
    v._maturity = () => ({ V: 1 });
    v._boltzmann = xs => xs[0];
    v.inv = inventory;
    v.observe = () => ({ inventory: { ...v.inv }, nearby_blocks: [], nearby_entities: [], empty_inventory_slots: 30 });
    return v;
}
// a full stackable window: 36 stacks of distinct items, none of them `except`
function fullInventory(bot, except, freeSlots) {
    const names = registry.itemsArray.filter(i => i.stackSize === 64 && !except.includes(i.name)).slice(0, 36 - freeSlots).map(i => i.name);
    bot.inventory.slots = new Array(46).fill(null);
    bot.inventory.inventoryStart = 9; bot.inventory.inventoryEnd = 45;
    names.forEach((n, k) => { bot.inventory.slots[9 + k] = { name: n, count: 64 }; });
}
// root task frame (ok=false), a mining helper that swallowed its failed pickup (ok=true), the pickup (slot need), a later failure
function trace(item) {
    return [
        { name: 'taskSkill', parent: -1, depth: 0, ok: false, fail: true, ownFail: ['missing ingredients'] },
        { name: 'mineSomething', parent: 0, depth: 1, ok: true },
        { name: 'pickupNearbyItems', parent: 1, depth: 2, ok: false, fail: true, reportedNeed: { item, count: 1, reason: 'slot' }, ownFail: [`PREREQUISITE FAILED: no free slot for 1 ${item}`] },
        { name: 'craftRecipe', parent: 0, depth: 1, ok: false, fail: true, ownFail: ['Cannot craft: missing ingredients'] },
    ];
}
describe('fix240: a swallowed slot need that still holds becomes the free-space step', () => {
    for (const item of ['coal', 'raw_iron', 'oak_log', 'wheat']) {
        it(`${item}: full inventory -> slot need owned by the frame that noticed it`, () => {
            const v = mkV({});
            fullInventory(v.agent.bot, [item], 0);
            const u = v._unfitSlotNeed(trace(item));
            assert.deepStrictEqual({ item: u.item, count: u.count, owner: u.owner }, { item, count: 1, owner: 'pickupNearbyItems' });
            const needs = v._failureNeeds('Craft 1 torch', null, trace(item), v.observe());
            assert.strictEqual(needs.length, 1);
            assert.strictEqual(needs[0].reason, 'slot');
            assert.strictEqual(needs[0].owner, 'pickupNearbyItems');
        });
        it(`${item}: a free slot now -> no slot need (the shortage passed)`, () => {
            const v = mkV({});
            fullInventory(v.agent.bot, [item], 1);
            assert.strictEqual(v._unfitSlotNeed(trace(item)), null);
        });
    }
    it('a malformed slot need is loud', () => {
        const v = mkV({});
        fullInventory(v.agent.bot, [], 0);
        assert.throws(() => v._unfitSlotNeed([{ name: 'x', parent: -1, depth: 0, reportedNeed: { item: 'coal', reason: 'slot' } }]), /fix240/);
    });
});
