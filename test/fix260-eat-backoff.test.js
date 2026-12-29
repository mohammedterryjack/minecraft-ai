import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOptions, noEffectKey } from '../src/harness/decide.js';
import { stepLabel, stepTarget } from '../src/harness/harness.js';

// Minimal harness-shaped object: buildOptions only needs h.noEffect for the fix260 guard (h.noEffect is
// undefined on the old harness objects — see harness-decide.test.js — so the guard must tolerate it).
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

const eatStep = { action: 'eat', item: 'dried_kelp' };
const eatLabel = stepLabel(eatStep);
const eatHint = { step: eatStep, goalKey: 'survive:eat' };

test('fix260: buildOptions hides labels verified NO_EFFECT within NO_EFFECT_MS', () => {
    const h = makeH([{ label: eatLabel, key: noEffectKey(eatLabel), t: Date.now() }]);
    const options = buildOptions(h, state, eatHint, { stepLabel, stepTarget });
    assert.ok(!options.some(o => o.label === eatLabel), `the eat option should be hidden within the window: ${JSON.stringify(options.map(o => o.label))}`);
});

test('fix260: NO_EFFECT labels return after the 5 min window', () => {
    const h = makeH([{ label: eatLabel, key: noEffectKey(eatLabel), t: Date.now() - 6 * 60 * 1000 }]);
    const options = buildOptions(h, state, eatHint, { stepLabel, stepTarget });
    assert.ok(options.some(o => o.label === eatLabel), `the eat option should be back after the window: ${JSON.stringify(options.map(o => o.label))}`);
});

test('fix260: buildOptions works when h.noEffect is undefined (existing harness objects)', () => {
    const h = makeH(undefined);
    const options = buildOptions(h, state, eatHint, { stepLabel, stepTarget });
    assert.ok(options.some(o => o.label === eatLabel), `should not crash on undefined noEffect: ${JSON.stringify(options.map(o => o.label))}`);
});
