/**
 * fix237: work queued for a plan that is now stale (an ancestor re-plans differently, its need is met, or it has no recorded
 * need) is dropped with that plan, not run first. Several goals and items; no item names in voyager code.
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
// each case: a goal, its need, a state in which the plan is made (a) and one in which the planner answers differently (b)
const CASES = [
    { goal: 'Mine 3 cobblestone', need: { anyOf: PICKS, count: 1, reason: 'tool', source: 'reported' }, a: { iron_ingot: 3, stick: 2 }, b: { oak_planks: 3, stick: 2 } },
    { goal: 'Craft 1 furnace', need: { item: 'cobblestone', count: 8, reason: 'ingredients', source: 'reported' }, a: {}, b: { cobblestone: 8 } },
    { goal: 'Craft 4 torch', need: { item: 'stick', count: 1, reason: 'ingredients', source: 'reported' }, a: { oak_log: 1 }, b: { stick: 1 } },
];
// a decomposition of the prerequisite (free text, as the curriculum-decompose model writes them) in front of it
function decomposeHead(v, kids) {
    const q = v.progress.subgoals, head = q[0];
    v.progress.decomposed[head.task] = { subs: kids, skills: [], at: Date.now() };
    q.unshift(...kids.map(t => ({ task: t, parent: head.task, depth: head.depth + 1 })), { task: head.task, retry: true, depth: head.depth, plan: head.plan, ...(head.atLeast ? { atLeast: head.atLeast } : {}) });
    q.splice(kids.length + 1, 1);
}
function stubGates(v) {
    v._contextBlockReason = () => null;
    v._goalStateBackedOff = () => null;
    v._goalAlreadySatisfied = () => ({ satisfied: false });
}

describe('fix237: a subgoal serving a stale plan is stale', () => {
    for (const c of CASES) {
        it(`${c.goal}: children of its prerequisite run while the plan holds and drop when it changes`, () => {
            const v = mkV(c.a);
            assert.strictEqual(v._chainNeeds(c.goal, [c.need], v.observe()), true);
            decomposeHead(v, ['Walk to a clearing', 'Look around for materials']);
            assert.strictEqual(v._staleAncestor(v.progress.subgoals, v.observe()), null);
            v.inv = c.b;
            const why = v._staleAncestor(v.progress.subgoals, v.observe());
            assert.ok(why !== null, `plan for ${c.goal} changed with ${JSON.stringify(c.b)}; its subtree should be stale`);
            assert.match(why, /^it serves ".+", which is stale: /);
        });
    }
    it('live 3 Dec queue: every entry serving a legacy prerequisite drops; the top goal is taken next', async () => {
        const v = mkV({});
        stubGates(v);
        const mk = (task, parent) => { v.progress.decomposed[parent] = { subs: [...(v.progress.decomposed[parent]?.subs || []), task], skills: [], at: Date.now() }; };
        const q = [
            { task: 'Build a vertical pillar of cobblestone', parent: 'Construct a temporary vertical enclosure', depth: 5 },
            { task: 'Construct a temporary vertical enclosure', retry: true, depth: 4 },
            { task: 'Mine vertically upward to reach the surface', retry: true, depth: 3 },
            { task: 'Explore adjacent surface areas to find pigs', parent: 'approach pig', depth: 3 },
            { task: 'approach pig', retry: true, depth: 2 },
            { task: 'Kill 1 pig', retry: true, prereq: true, depth: 1, chain: [] },
            { task: 'Escape underground to surface level', parent: 'approach iron_golem', depth: 4 },
            { task: 'approach iron_golem', retry: true, depth: 3 },
            { task: 'Kill 2 iron_golem', retry: true, prereq: true, depth: 2, chain: ['stone', 'iron_pickaxe'] },
            { task: 'Craft 1 iron_pickaxe', retry: true, prereq: true, depth: 1, chain: ['stone'] },
            { task: 'Mine 10 stone', retry: true, prereq: true, depth: 0, chain: [] },
        ];
        for (const e of q) if (e.parent) mk(e.task, e.parent);
        const tasks = q.map(e => e.task);
        v.progress.subgoals = q;
        const taken = await v._nextSubgoal(v.observe());
        assert.strictEqual(taken.task, 'Mine 10 stone');
        assert.strictEqual(v.progress.subgoals.length, 0);
        const dropped = v.progress.failed.map(f => f.replace(/ \(stale: .*/, ''));
        assert.deepStrictEqual(dropped, tasks.slice(0, -1));
        assert.ok(v.progress.failed[0].includes('it serves "Kill 1 pig", which is stale'), v.progress.failed[0]);
    });
    it('the decompose retry entry keeps the plan and atLeast of the prerequisite it retries', async () => {
        const v = mkV(CASES[1].a);
        v._chainNeeds(CASES[1].goal, [CASES[1].need], v.observe());
        const head = { ...v.progress.subgoals.shift(), task: 'Find a safe way down to the caves' };   // a free-text task: the model decomposes it
        v._curSub = head;
        v._askLocal = async () => JSON.stringify({ subgoals: ['Walk to a cave entrance', 'Dig into exposed stone'] });
        v._inferMeta = () => ({});
        v.retrieveSkills = async () => [];
        v._deathHotspots = () => 'none';
        v._stateText = () => '';
        v._resolveGoal = () => ({ kind: 'invalid', why: 'free text' });
        const ok = await v._decompose('Walk to a cave entrance first', 'failed');
        assert.strictEqual(ok, true);
        assert.strictEqual(v.progress.subgoals.find(e => e.retry === true && e.task === 'Walk to a cave entrance first').plan, undefined, 'a decomposed goal that is not the current entry carries nothing');
        v.progress.subgoals = [];
        v._curSub = head;
        await v._decompose(head.task, 'failed');
        const retry = v.progress.subgoals.find(e => e.retry === true && e.task === head.task);
        assert.deepStrictEqual(retry.plan, head.plan);
        assert.deepStrictEqual(retry.atLeast, head.atLeast);
    });
    it('a backed-off or top-level goal keeps its children: only the re-plan cascades', () => {
        const v = mkV({});
        const q = [
            { task: 'Build a shelter', parent: 'Survive the night', depth: 1 },
            { task: 'Survive the night', retry: true, depth: 0 },
        ];
        assert.strictEqual(v._staleAncestor(q, v.observe()), null);
        assert.strictEqual(v._staleAncestor([{ task: 'Mine 10 stone', retry: true, prereq: true, depth: 0, chain: [] }], v.observe()), null);
    });
    it('an entry with no depth is a corrupt queue, not a guess', () => {
        const v = mkV({});
        assert.throws(() => v._staleAncestor([{ task: 'Build a shelter', depth: 1 }, { task: 'Survive the night', retry: true }], v.observe()), /fix237/);
    });
});
