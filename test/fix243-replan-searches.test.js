/**
 * fix243: the queued-subgoal re-plan (fix236/fix237) runs under _withChosenSearches: an unsearched perceived source
 * is searched and the check runs again instead of killing the step (live 3 Dec 20:13 GMT, two fatal exits).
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
describe('fix243: stale checks search unsearched sources', () => {
    for (const block of ['dark_oak_planks', 'oak_log', 'wheat']) {
        it(`${block}: first check hits an unsearched source; it is searched and the head is taken`, async () => {
            const v = mkV({});
            v._contextBlockReason = () => null;
            v._goalStateBackedOff = () => null;
            v._goalAlreadySatisfied = () => ({ satisfied: false });
            const searched = [];
            v._judgeTargets = async (state, blocks) => { for (const b of blocks) { searched.push(b); (state._reach ||= {})[b] = 'noPath'; } };
            const real = v._staleSubgoal.bind(v);
            v._staleSubgoal = (it, state) => {
                if (!state._reach || !state._reach[block]) { const e = new Error(`[fix97] ${block} is nearby and has not been searched.`); e.unsearchedBlock = block; throw e; }
                return real(it, state);
            };
            v.progress.subgoals = [{ task: 'Craft 1 crafting_table', retry: true, depth: 0 }];
            const st = v.observe();
            const taken = await v._nextSubgoal(st);
            assert.strictEqual(taken.task, 'Craft 1 crafting_table');
            assert.deepStrictEqual(searched, [block]);
        });
    }
});
