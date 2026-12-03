/**
 * fix241: model proposals (curriculum, decomposition) enter the queue only as typed goals: kept, mapped to the
 * planner canonical task for the item they name, or rejected. Several items; no item names in voyager code.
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
function mkP(inv) {
    const v = mkV(inv);
    v.agent.bot.version = VER;
    v._withChosenSearches = async (state, fn) => fn(() => v._obtainPlanner(state));
    v.observe = () => ({ inventory: { ...v.inv }, nearby_blocks: [], perceived_at: {}, nearby_entities: [], empty_inventory_slots: 30 });
    return v;
}
describe('fix241: proposals become typed goals or are rejected', () => {
    for (const [text, inv, expected] of [
        ['Craft 1 wooden_pickaxe', {}, 'Craft 1 wooden_pickaxe'],
        ['reach oak_log', {}, 'reach oak_log'],
        ['Craft torches using coal and sticks to illuminate the area', { coal: 1, stick: 1 }, /^Craft \d+ torch$/],
        ['Gather some oak planks for building a shelter', { oak_log: 2 }, /^Craft \d+ oak_planks$/],
        ['Make a furnace to smelt ores', { cobblestone: 8 }, /^Craft \d+ furnace$/],
    ]) {
        it(`"${text}" -> ${expected}`, async () => {
            const m = await mkP(inv)._typedProposal(text);
            assert.ok(m.task !== null, m.why);
            if (expected instanceof RegExp) assert.match(m.task, expected); else assert.strictEqual(m.task, expected);
            assert.notStrictEqual(mkP(inv)._resolveGoal(m.task).kind, 'open');
        });
    }
    for (const text of ['Construct a temporary vertical enclosure around the final ascent position', 'Escape underground to resolve vertical misalignment']) {
        it(`"${text}" names no item: rejected with the grammar`, async () => {
            const m = await mkP({})._typedProposal(text);
            assert.strictEqual(m.task, null);
            assert.match(m.why, /propose a typed goal/);
        });
    }
    it('the planner intake runs the mapped typed goal', async () => {
        const v = mkP({ oak_log: 2 });
        v._rejectTask = () => null;
        const r = await v._acceptPlannerTask({ task: 'Gather some oak planks for building a shelter', context: '' }, v.observe());
        assert.match(r.task, /^Craft \d+ oak_planks$/);
        assert.strictEqual(r.proposal.task, r.task);
    });
    it('a free-text proposal with no item is fed back once, then skipped', async () => {
        const v = mkP({});
        v._rejectTask = () => null;
        const notes = [];
        v.proposeTask = async (st) => { notes.push(st.note); return { task: 'Build a cozy hut near the river', context: '' }; };
        const r = await v._acceptPlannerTask({ task: 'Escape underground to resolve vertical misalignment', context: '' }, v.observe());
        assert.strictEqual(r, null);
        assert.match(notes[0], /propose a typed goal/);
    });
});
