import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOptions, noEffectKey } from '../src/harness/decide.js';
import { stepLabel, stepTarget } from '../src/harness/harness.js';

// fix281: NO_EFFECT hiding must not depend on the count in the label. "toss 22 cobblestone" verified
// NO_EFFECT, then the bot re-dropped with a different count ("toss 23 cobblestone") — the old exact-label
// match (fix260) never hid it (live 29 Dec: 261 of the last 460 VERIFY lines were toss steps).
const makeH = (noEffect) => ({
    noEffect,
    stallBlock: null,
    mem: { successRate: () => 0.5 },
    _bestFood: null,
    _foodGoal: null,
    _isParked: () => false,
    planner: () => ({ plan: () => ({ ok: false, steps: [] }) }),
});

const state = {
    inv: {}, pos: { x: 0, y: 64, z: 0 }, dim: 'overworld',
    blocks: new Map(), ents: new Map(), death: null, food: 20, health: 20, oxygen: 20,
    specialDone: () => false, stationNear: () => false, everDone: () => false,
};

test('fix281: noEffectKey strips count tokens and keeps verb + item/target', () => {
    assert.equal(noEffectKey('toss 22 cobblestone'), 'toss cobblestone');
    assert.equal(noEffectKey('toss 23 cobblestone'), 'toss cobblestone');
    assert.equal(noEffectKey('toss 5 diorite'), 'toss diorite');
    assert.equal(noEffectKey('collect 8 cobblestone from stone'), 'collect cobblestone from stone');
});

test('fix281: NO_EFFECT on "toss 22 cobblestone" hides "toss 5 cobblestone"', () => {
    const recorded = stepLabel({ action: 'tossJunk', count: 22, item: 'cobblestone' });
    assert.equal(recorded, 'toss 22 cobblestone');
    const h = makeH([{ label: recorded, key: noEffectKey(recorded), t: Date.now() }]);
    const hint = { step: { action: 'tossJunk', count: 5, item: 'cobblestone' }, goalKey: 'survive:toss' };
    const options = buildOptions(h, state, hint, { stepLabel, stepTarget });
    assert.ok(!options.some(o => o.label === 'toss 5 cobblestone'),
        `the "toss 5 cobblestone" option should be hidden: ${JSON.stringify(options.map(o => o.label))}`);
});

test('fix281: NO_EFFECT on "toss 22 cobblestone" does not hide "toss 5 diorite"', () => {
    const recorded = stepLabel({ action: 'tossJunk', count: 22, item: 'cobblestone' });
    const h = makeH([{ label: recorded, key: noEffectKey(recorded), t: Date.now() }]);
    const hint = { step: { action: 'tossJunk', count: 5, item: 'diorite' }, goalKey: 'survive:toss' };
    const options = buildOptions(h, state, hint, { stepLabel, stepTarget });
    assert.ok(options.some(o => o.label === 'toss 5 diorite'),
        `the "toss 5 diorite" option should still be offered: ${JSON.stringify(options.map(o => o.label))}`);
});

test('fix281: NO_EFFECT key returns after the window (count-free, like the label)', () => {
    const recorded = stepLabel({ action: 'tossJunk', count: 22, item: 'cobblestone' });
    const h = makeH([{ label: recorded, key: noEffectKey(recorded), t: Date.now() - 6 * 60 * 1000 }]);
    const hint = { step: { action: 'tossJunk', count: 5, item: 'cobblestone' }, goalKey: 'survive:toss' };
    const options = buildOptions(h, state, hint, { stepLabel, stepTarget });
    assert.ok(options.some(o => o.label === 'toss 5 cobblestone'),
        `the "toss 5 cobblestone" option should be back after the window: ${JSON.stringify(options.map(o => o.label))}`);
});
