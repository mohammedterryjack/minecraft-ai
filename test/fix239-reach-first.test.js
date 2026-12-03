/**
 * fix239: an item goal whose game-data plan lacks something the state can tell is chained before any code-model attempt.
 * Several goals: raw resources out of range (reach), a block that needs a tool (tool). No item names in voyager code.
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
function mkPursue(inv, seen) {
    const v = mkV(inv);
    v.observe = () => ({ inventory: { ...v.inv }, nearby_blocks: Object.keys(seen), perceived_at: seen, _reach: Object.fromEntries(Object.keys(seen).map(b => [b, 'success'])), nearby_entities: [], empty_inventory_slots: 30 });
    v._prefetchPlan = () => {};
    v._goalAlreadySatisfied = () => ({ satisfied: false, reason: 'not held' });
    v._findReplay = () => null;
    v._embedReplay = async () => null;
    v._backchain = async () => null;
    v._judgeItems = async () => {};
    v._withChosenSearches = async (state, fn) => fn(() => v._obtainPlanner(state));
    v._cursorLimited = () => { throw new Error('code model reached'); };
    v.agent.bot.blockAt = () => null;
    return v;
}
const CASES = [
    { task: 'Collect 3 wheat', inv: {}, seen: {}, expect: /^(reach wheat|Collect 1 hay_block)$/ },
    { task: 'Collect 2 oak_log', inv: {}, seen: {}, expect: /^reach / },
    { task: 'Collect 3 cobblestone', inv: {}, seen: { stone: { x: 1, y: 64, z: 0 } }, expect: /pickaxe/ },
];
describe('fix239: game-data needs are chained before any code-model attempt', () => {
    for (const c of CASES) {
        it(`${c.task} with ${JSON.stringify(c.inv)} and ${Object.keys(c.seen).join(', ') || 'no source'} in range`, async () => {
            const v = mkPursue(c.inv, c.seen);
            const out = await v._pursueProposedTask(c.task, { task: c.task, context: '' }, v.observe());
            assert.strictEqual(out, true);
            const head = v.progress.subgoals[0];
            assert.match(head.task, c.expect, JSON.stringify(v.progress.subgoals));
            assert.strictEqual(v.progress.subgoals.at(-1).task, c.task, 'the goal itself is retried after its need');
        });
    }
    it('a goal whose plan holds in this state still reaches code generation', async () => {
        const v = mkPursue({ oak_planks: 3, stick: 2 }, {});
        v.agent.bot.inventory.items = () => [];
        await assert.rejects(() => v._pursueProposedTask('Craft 1 wooden_pickaxe', { task: 'Craft 1 wooden_pickaxe', context: '' }, v.observe()), /code model reached/);
    });
});
