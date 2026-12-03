// fix230: planner evidence is per route. Live 3 Dec 2026 17:1x GMT: "Craft 2 stick" -> "Collect 2 birch_planks" ->
// "reach birch_planks" while the bot stood underground with no plank block anywhere: the collect option for planks
// counted as known because a CRAFT skill (craftItem) produces birch_planks, and proven(birch_planks) was true because
// "Craft 8 birch_planks" once succeeded. A known craft is not a known source block.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { obtainPlanner } from '../src/agent/recipe_plan.js';

const require = createRequire(import.meta.url);
const VER = '1.20.4';
const registry = require('prismarine-registry')(VER);
const { Recipe } = require('prismarine-recipe')(registry);

let Voyager, plannerRoute;
test.before(async () => {
    const mod = await import('../src/agent/voyager.js');
    mod._setVersionForTest(VER);
    Voyager = mod.Voyager;
    plannerRoute = mod.plannerRoute;
});

// the live log edge: oak_log collected in 2 of 37 runs (world-caused misses included), so its expected units are high
const planner = (known, proven) => obtainPlanner({
    registry, recipesOf: (id) => Recipe.find(id), known, proven, edgeSuccess: (item) => (item === 'oak_log' ? 3 / 39 : 1),
    smeltInputs: () => [], present: () => false, mobSighted: () => false,
});

test('fix230: goal verbs map onto the planner routes', () => {
    assert.equal(plannerRoute('Mine'), 'collect');
    assert.equal(plannerRoute('chop'), 'collect');
    assert.equal(plannerRoute('collect'), 'collect');
    assert.equal(plannerRoute('kill'), 'obtain');
    assert.equal(plannerRoute('get'), 'obtain');
    assert.equal(plannerRoute('craft'), 'craft');
    assert.equal(plannerRoute('cook'), 'smelt');
    assert.throws(() => plannerRoute(''), /\[fix230\]/);
});

test('fix230: a plank craft that is known does not make collecting plank blocks known (sticks plan from the log)', () => {
    // logs: collect proven; planks: only the craft is proven
    const edges = { oak_log: 'collect', oak_planks: 'craft' };
    const proven = (item, verb) => Object.hasOwn(edges, item) && (verb === null || verb === undefined || edges[item] === verb);
    const known = (item, src, verb) => proven(item, verb);
    const pre = planner(known, proven).prerequisites('stick', 2, {});
    const plan = pre.plan.join(' | ');
    assert.ok(!/Collect \d+ oak_planks/.test(plan), `planks are crafted, not collected from blocks nobody saw: ${plan}`);
    assert.ok(/Collect \d+ oak_log/.test(plan) && /Craft \d+ oak_planks/.test(plan), `the plan crafts planks from a collected log: ${plan}`);
});

test('fix230: Voyager evidence reads the edge route', () => {
    const v = Object.create(Voyager.prototype);
    v.progress = { recipeEdges: {
        birch_planks: { task: 'Craft 8 birch_planks', status: 'proven', runs: 9, fails: 8 },
        birch_log: { task: 'Collect 1 birch_log', status: 'proven', runs: 21, fails: 17 },
        iron_ore: { task: 'Mine 1 iron_ore', status: 'untried', runs: 2, fails: 2 },
    } };
    assert.equal(v._edgeProvenAs('birch_planks', 'collect'), false);
    assert.equal(v._edgeProvenAs('birch_planks', 'craft'), true);
    assert.equal(v._edgeProvenAs('birch_planks', null), true);
    assert.equal(v._edgeProvenAs('birch_log', 'collect'), true);
    assert.equal(v._edgeProvenAs('oak_log', 'collect'), false);
    // a Mine edge is a collect edge: its failures now lower the collect route's success
    assert.ok(v._edgeSuccess('iron_ore', 'collect') < 1);
    assert.equal(v._edgeSuccess('birch_planks', 'collect'), 1);
});
