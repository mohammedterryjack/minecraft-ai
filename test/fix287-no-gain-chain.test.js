// fix287 — the no-gain chain (live icefox, 2 Jan 2027): goal obsidian:10 ran ~11 h / ~107 find
// attempts, every one ending "UNKNOWN INTERRUPTED by mode:self_preservation" or
// "mode:self_defense" with gained 0. Under fix274 each self_preservation cut CLEARED the
// 4x interrupt counter and each transient/explore interrupt was exempt, so neither the counter
// nor any backoff could ever fire — the ladder just re-offered the same action in the same
// hostile-dense spot. Fix: consecutive 0-gain mode interrupts (self_preservation,
// self_defense, unstuck) form a chain; NO_GAIN_PARK (5) in a row parks the goal so the ladder
// picks another goal/area. Self_preservation/self_defense stay fully enabled — the chain only
// says "this goal is not executable while the modes keep stealing the whole step budget".
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Harness, isStolenBudgetInterrupt, noGainKey } from '../src/harness/harness.js';
import { makeGameData } from '../src/harness/gamedata.js';

const require = createRequire(import.meta.url);
const Vec3 = require('vec3');
const reg = require('minecraft-data')('26.1');
const gd = makeGameData(reg);

// Rig clones fix248's huntSim: the hunt step is PRE-EMPTED mid-step by a survival mode every
// attempt (the live obsidian pattern), with mixed labels — under fix274 every
// self_preservation cut cleared the counter, so the mix could never park the goal.
function huntSim({ cuts = 99 } = {}) {
    const inv = {};
    let cutLeft = cuts;
    const bot = {
        registry: reg, entity: { position: new Vec3(0, 70, 0) }, entities: {}, food: 20, health: 20,
        time: { timeOfDay: 1000, age: 1000 }, game: { dimension: 'the_nether' },
        inventory: { emptySlotCount: () => 20 }, on() {},
    };
    const actions = {
        hunt: async () => ({ detail: 'abandoned after interrupt (200 ms grace)' }),
        kill: async (b, step) => { inv[step.item] = (inv[step.item] || 0) + step.count; return { detail: `killed ${step.entity}` }; },
        eat: async () => ({ detail: 'n/a' }), find: async () => ({ detail: 'nothing new' }),
        relocate: async (b, step) => { b.entity.position = b.entity.position.offset(step.dist || 120, 0, 0); return { detail: 'moved' }; },
        retreat: async () => ({ detail: 'ok' }), shelter: async () => ({ detail: 'ok' }),
    };
    // live log on 2 Jan: SP and SD cuts alternate over hours (never a clean 4x SD run), each
    // cutting the running step with 0 gain.
    const cutLabels = ['mode:self_preservation', 'mode:self_defense', 'mode:self_preservation', 'mode:self_preservation', 'mode:self_defense', 'mode:self_preservation', 'mode:self_defense'];
    let cutIdx = 0;
    const agent = {
        name: 'fix287', bot, isIdle: () => true, self_prompter: { isActive: () => false },
        fatal: (w, e) => { throw e; },
        actions: {
            runAction: async (label, fn) => {
                const cut = label.startsWith('harness:hunt blaze') && cutLeft > 0;
                if (cut) { cutLeft--; }
                const r = await fn();
                const by = cut ? cutLabels[cutIdx++ % cutLabels.length] : null;
                return { success: !cut, message: '', interrupted: cut, timedout: false, interruptedBy: by, result: r };
            },
            stop: async () => {},
        },
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fix287-'));
    const h = new Harness(agent, { actions, inventoryOf: () => ({ ...inv }), scan: async () => new Map(), dir, specials: {}, decision: 'planner' });
    h.gd = gd;
    return { h, inv };
}

test('fix287: 5 consecutive 0-gain mode cuts (mixed SP/SD) park the goal — under fix274 the mix could never park', async () => {
    const { h, inv } = huntSim();
    const g = { item: 'blaze_rod', count: 7, dim: 'the_nether', key: 'blaze_rod:7' };
    h.survivalStep = () => ({ goal: g, why: 'fix287 test' });
    for (let i = 0; i < 12; i++) await h.step();
    assert.ok(h.parked.has('blaze_rod:7'), 'a goal whose every step is cut with 0 gain must park (escape valve), not loop for 11 h');
    assert.ok((inv.blaze_rod || 0) === 0, 'nothing was gained in this sim');
    assert.ok(h.mem.data.notes.some(n => /interrupted by modes with no progress/.test(n.text)), 'the park must be recorded as a no-gain-chain park');
});

test('fix287: pure-function guards — stolen-budget labels join the chain; relocate stays an escape route', () => {
    assert.equal(isStolenBudgetInterrupt({ interruptedBy: { kind: 'preempt', by: 'mode:self_preservation' } }), true);
    assert.equal(isStolenBudgetInterrupt({ interruptedBy: { kind: 'preempt', by: 'mode:self_defense' } }), true);
    assert.equal(isStolenBudgetInterrupt({ interruptedBy: { kind: 'preempt', by: 'mode:unstuck' } }), true);
    assert.equal(isStolenBudgetInterrupt({ interruptedBy: { kind: 'preempt', by: 'mining' } }), false);
    assert.equal(isStolenBudgetInterrupt({}), false);
    assert.equal(noGainKey({ key: 'blaze_rod:7' }, { action: 'hunt' }), 'blaze_rod:7|hunt');
    assert.equal(noGainKey({ key: 'blaze_rod:7' }, { action: 'relocate' }), 'blaze_rod:7|explore', 'relocate shares the escape-route chain key, not its own');
});
