// fix223 (redo on main, 3 Dec 2026): mob source = perceived presence, audit-20261202 #1.
// The permanent mobSightings memory (bots/icefox2000/mob_sightings.json: no position, no time)
// kept iron_golem as a permanent iron source: "Craft 1 iron_sword" decomposed to
// "Kill 2 iron_golem" -> "approach iron_golem" forever on a golem-less coast (226 attempts,
// 1 success). Presence is now read from the live observation (observe().nearby_entities), the
// same list _approachHolds verifies against — asymmetric no more with reachableCollect,
// which already required a block to be present.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mobPresent } from '../src/agent/voyager.js';
import { obtainPlanner } from '../src/agent/recipe_plan.js';

// registry shape as in test/fix175: hoglin drops 1-3 raw porkchop, pig drops 1-2 (hoglin = higher yield)
const itemDefs = ['porkchop', 'hoglin', 'pig'];
const registry = {
    items: itemDefs.map((name, i) => ({ id: i, name })),
    itemsByName: Object.fromEntries(itemDefs.map((name, i) => [name, { id: i, name }])),
    blocksByName: {},
    blockLoot: {},
    entityLoot: [
        { entity: 'hoglin', drops: [{ item: 'porkchop', dropChance: 1, stackSizeRange: [1, 3] }] },
        { entity: 'pig', drops: [{ item: 'porkchop', dropChance: 1, stackSizeRange: [1, 2] }] },
    ],
};

test('fix223: mobPresent reads presence from the live observation, not from memory', () => {
    assert.strictEqual(mobPresent({ nearby_entities: ['pig', 'zombie'] }, 'pig'), true);
    assert.strictEqual(mobPresent({ nearby_entities: ['zombie'] }, 'pig'), false);
    assert.strictEqual(mobPresent({ entities: ['pig'] }, 'pig'), true,   // state.entities fallback, as _approachHolds
        'state.entities is the same fact for older-shaped states');
    // fix243: the fix229 strict contract (voyager.js mobPresent throws on a state with no
    // perception array) is the live contract — a mis-shaped state is a mis-threaded call
    // site and must fail loudly, naming itself. These two lines predate that change.
    assert.throws(() => mobPresent({}, 'pig'), /state\.nearby_entities \(array\) is required/,
        'no perception array = wrong-shaped state, not "no presence"');
    assert.throws(() => mobPresent(undefined, 'pig'), /an observed state is required/);
    // the regression itself: ever-seen-but-absent is NOT present
    assert.strictEqual(mobPresent({ nearby_entities: ['wolf', 'salmon'] }, 'iron_golem'), false,
        'iron_golem sighted weeks ago and not nearby now must not be a source');
});

const plannerWith = (state) => obtainPlanner({
    registry,
    recipesOf: () => [],
    known: () => false,
    proven: () => false,
    edgeSuccess: () => 1,
    smeltInputs: () => [],
    present: () => false,
    // the exact wiring the voyager.js seams use (obtainPlanner mobSighted + food entityDroppersFor)
    mobSighted: (name) => mobPresent(state, name),
});

test('fix223: a mob that is not perceived present is not a source: no Kill task for an absent hoglin/pig', () => {
    // the live shape: bot on a coast, entity scan sees wolf/salmon, memory says hoglin was ever seen
    const pre = plannerWith({ nearby_entities: ['wolf', 'happy_ghast', 'salmon', 'cod'] }).prerequisites('porkchop', 1, {});
    assert.strictEqual(pre.how, 'obtain');
    assert.ok(!/^Kill /.test(pre.task), `absent mob must not be tasked: ${pre.task}`);
    assert.strictEqual(pre.task, 'Obtain 1 porkchop', 'the obtain stays opaque instead of naming an absent mob');
    assert.deepStrictEqual(pre.from, []);
});

test('fix223: a mob perceived present right now IS a source (presence is not blanket refusal)', () => {
    const pre = plannerWith({ nearby_entities: ['pig'] }).prerequisites('porkchop', 1, {});
    assert.strictEqual(pre.task, 'Kill 1 pig', 'only the present dropper is offered');
    assert.deepStrictEqual(pre.from, ['pig']);
    const both = plannerWith({ nearby_entities: ['pig', 'hoglin'] }).prerequisites('porkchop', 1, {});
    assert.strictEqual(both.task, 'Kill 1 hoglin', 'with both present, the higher-yield dropper is named (fix142 order)');
});
