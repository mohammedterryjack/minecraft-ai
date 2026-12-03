/**
 * fix238: hunger planning ranks what is doable here first and a game-data plan that needs travel after it, instead of
 * throwing when nothing edible is reachable from here (live 3 Dec 19:24 GMT crash loop underground).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { obtainPlanner } from '../src/agent/recipe_plan.js';
import { planFoodAcquisition, foodCostHereThenAway, edibleNames, entityDroppers } from '../src/agent/food_backchain.js';

const require = createRequire(import.meta.url);
const registry = require('prismarine-registry')('1.20.4');
const { Recipe } = require('prismarine-recipe')(registry);

function mkPlanner({ near = [], mobs = [] } = {}) {
    return obtainPlanner({ registry, recipesOf: id => Recipe.find(id), known: (item, src) => src.some(b => near.includes(b)), proven: () => false,
        edgeSuccess: () => 1, smeltInputs: () => [], present: b => near.includes(b), mobSighted: m => mobs.includes(m) });
}
function plan(planner, inventory, deficitPoints, costOf) {
    const foodValue = item => registry.foodsByName[item].foodPoints;
    return planFoodAcquisition({ edibles: edibleNames(registry), inventory, deficitPoints, foodValue, costOf,
        prerequisites: (item, count, inv) => planner.prerequisites(item, count, inv), entityDroppersFor: item => entityDroppers(registry, item) });
}

describe('fix238: food from here first, else a game-data plan that travels', () => {
    it('nothing reachable here: feasible-only ranking throws; here-then-away plans a food', () => {
        const p = mkPlanner();
        assert.throws(() => plan(p, { cobblestone: 20 }, 5, (i, c, inv) => p.cost(i, c, inv, true)), /none of the \d+ edible items/);
        const r = plan(p, { cobblestone: 20 }, 5, foodCostHereThenAway(p));
        assert.strictEqual(r.executable, false);
        assert.ok(typeof r.task === 'string' && r.task.length > 0, JSON.stringify(r));
    });
    for (const [what, opts, inv, expectItem] of [
        ['a cow in sight', { mobs: ['cow'] }, {}, 'beef'],
        ['a pig in sight', { mobs: ['pig'] }, {}, 'porkchop'],
        ['wheat in reach and some held', { near: ['wheat'] }, { wheat: 2 }, 'bread'],
    ]) {
        it(`${what}: a food doable here beats any food that needs travel`, () => {
            const p = mkPlanner(opts);
            const cost = foodCostHereThenAway(p);
            const r = plan(p, inv, 5, cost);
            assert.strictEqual(cost(r.item, r.units, inv)[0], 0, `${r.item} should be doable here`);
            assert.ok([expectItem, 'cooked_' + expectItem].includes(r.item) || cost(r.item, r.units, inv)[0] === 0, r.item);
        });
    }
    it('a planner without cost is a contract error', () => {
        assert.throws(() => foodCostHereThenAway({}), /fix238/);
    });
});
