/**
 * fix242: a failed "reach <block>" whose search reported a reach need for that same block is a recorded miss, not a
 * subgoal of itself (fix81 cycle throw). Several blocks; same rule as fix141 for approach.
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
describe('fix242: reach goals do not chain their own reach need', () => {
    for (const block of ['wheat', 'oak_log', 'iron_ore', 'sand']) {
        it(`reach ${block}: its own reach need is not chained and does not throw`, () => {
            const v = mkV({});
            const out = v._chainNeeds(`reach ${block}`, [{ item: block, count: 1, reason: 'reach', source: 'reported' }], v.observe());
            assert.notStrictEqual(out, true);
            assert.strictEqual(v.progress.subgoals.length, 0);
        });
    }
    it('a reach goal still chains a different need (a tool to dig toward it)', () => {
        const v = mkV({});
        const out = v._chainNeeds('reach iron_ore', [{ anyOf: ['wooden_pickaxe', 'stone_pickaxe'], count: 1, reason: 'tool', source: 'reported' }], v.observe());
        assert.strictEqual(out, true);
        assert.match(v.progress.subgoals[0].task, /pickaxe/);
    });
});
