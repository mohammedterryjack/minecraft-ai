/**
 * fix236: a queued prerequisite is re-derived from the state it is popped in (same pipeline that made it). Plans made
 * under older evidence are dropped and the goal they served plans again. Several goals/items, no item names in code.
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
const PICKS = ['wooden_pickaxe', 'stone_pickaxe', 'iron_pickaxe', 'diamond_pickaxe'];
const CASES = [
    { goal: 'Mine 3 cobblestone', need: { anyOf: PICKS, count: 1, reason: 'tool', source: 'reported' }, a: { iron_ingot: 3, stick: 2 }, b: { oak_planks: 3, stick: 2 } },
    { goal: 'Craft 1 furnace', need: { item: 'cobblestone', count: 8, reason: 'ingredients', source: 'reported' }, a: {}, b: { cobblestone: 1 } },
    { goal: 'Craft 1 torch', need: { anyOf: ['coal', 'charcoal'], count: 1, reason: 'ingredients', source: 'reported' }, a: { coal_ore: 0 }, b: { oak_log: 2, coal: 0 } },
];

describe('fix236: queued prerequisites are re-derived from the current state', () => {
    for (const c of CASES) {
        it(`${c.goal}: the entry carries its need; unchanged state keeps it`, () => {
            const v = mkV(c.a);
            assert.strictEqual(v._chainNeeds(c.goal, [c.need], v.observe()), true);
            const head = v.progress.subgoals[0];
            assert.ok(head.plan && head.plan.for === c.goal, JSON.stringify(head));
            assert.deepStrictEqual(head.plan.need, c.need, 'the need as reported, before the choice of item');
            assert.strictEqual(v._replannedSubgoal(head, v.observe()), null);
            const retry = v.progress.subgoals.at(-1);
            assert.strictEqual(retry.retry, true);
        });
        it(`${c.goal}: a different state re-plans it; stale iff the planner's answer changed`, () => {
            const v = mkV(c.a);
            v._chainNeeds(c.goal, [c.need], v.observe());
            const head = v.progress.subgoals[0];
            v.inv = c.b;
            const fresh = mkV(c.b);
            fresh._chainNeeds(c.goal, [c.need], fresh.observe());
            const nowTask = fresh.progress.subgoals[0]?.task;
            const why = v._replannedSubgoal(head, v.observe());
            if (nowTask === head.task) assert.strictEqual(why, null);
            else assert.ok(why !== null, `${head.task} -> ${nowTask} should be stale`);
        });
    }
    it('the tool case really changes with what is held (iron vs planks)', () => {
        const v = mkV(CASES[0].a);
        v._chainNeeds(CASES[0].goal, [CASES[0].need], v.observe());
        const head = v.progress.subgoals[0];
        assert.strictEqual(head.task, 'Craft 1 iron_pickaxe');
        v.inv = CASES[0].b;
        assert.match(v._replannedSubgoal(head, v.observe()), /now serves this need of "Mine 3 cobblestone" with "Craft 1 wooden_pickaxe"/);
    });
    it('a backchain prerequisite with no recorded need is stale; curriculum decompositions and top goals are not', () => {
        const v = mkV({});
        assert.match(v._replannedSubgoal({ task: 'Kill 2 iron_golem', retry: true, prereq: true, depth: 2, chain: ['stone', 'iron_pickaxe'] }, v.observe()), /no recorded need/);
        assert.match(v._replannedSubgoal({ task: 'Craft 1 stick', parent: 'Craft 1 wooden_pickaxe', depth: 1, chain: ['wooden_pickaxe'], edge: 'stick' }, v.observe()), /no recorded need/);
        assert.strictEqual(v._replannedSubgoal({ task: 'Mine 10 stone', retry: true, prereq: true, depth: 0, chain: [] }, v.observe()), null);
        assert.strictEqual(v._replannedSubgoal({ task: 'Build a shelter', parent: 'Survive the night', depth: 1 }, v.observe()), null);
        assert.strictEqual(v._replannedSubgoal({ task: 'approach pig', retry: true, depth: 2 }, v.observe()), null);
    });
    it('dropping a stale prerequisite makes the goal it served plan again instead of giving up', () => {
        const v = mkV(CASES[0].a);
        v._chainNeeds(CASES[0].goal, [CASES[0].need], v.observe());
        v.inv = CASES[0].b;
        const head = v.progress.subgoals[0];
        v._dropSubgoal(head, v._replannedSubgoal(head, v.observe()));
        const retry = v.progress.subgoals.find(e => e.retry === true && e.task === CASES[0].goal);
        assert.strictEqual(retry.replan, true);
        v.progress.subgoals = [];
        v._curSub = retry;
        assert.strictEqual(v._chainNeeds(CASES[0].goal, [CASES[0].need], v.observe()), true);
        assert.strictEqual(v.progress.subgoals[0].task, 'Craft 1 wooden_pickaxe');
    });
});
