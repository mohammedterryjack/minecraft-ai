// fix248 — the hunt chain: hunt a mob in its habitat, and never let mode pre-empts freeze the goal.
// Evidence (live, 7 Dec): ~190 `find blaze` VERIFYs over ~74 h — 0 succeeded, ~145 INTERRUPTED by modes,
// and `kill blaze` never executed once. Root causes: blind fan-out wandering (blazes are spawner-bound),
// interrupted steps restarting from zero, and interrupt-UNKNOWNs counted as step failures (edge ban + park).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Harness } from '../src/harness/harness.js';
import { makeGameData } from '../src/harness/gamedata.js';
import { Planner } from '../src/harness/planner.js';
import { verify } from '../src/harness/verify.js';
const require = createRequire(import.meta.url);
const Vec3 = require('vec3');
const reg = require('minecraft-data')('26.1');
const gd = makeGameData(reg);

const ctx = (extra = {}) => new Planner(Object.assign({ gd, present: () => false, known: () => false, entityNear: () => false, stationNear: () => false, edgeCost: () => 1, banned: () => false }, extra));

test('fix248 planner: the blaze chain is hunt blaze THEN kill blaze (hunt is habitat-seeking, not wandering)', () => {
    const r = ctx().plan({ item: 'blaze_rod', count: 7 }, {});
    assert.ok(r.ok, `blaze chain must exist: ${r.reason}`);
    assert.equal(r.steps[0].action, 'hunt');
    assert.equal(r.steps[0].entity, 'blaze');
    assert.equal(r.steps[1].action, 'kill');
});

test('fix248 planner: a banned hunt:blaze edge removes the chain (dead-end escape kept)', () => {
    const r = ctx({ banned: (k, t) => k === 'hunt' && t === 'blaze' }).plan({ item: 'blaze_rod', count: 7 }, {});
    assert.ok(!r.ok || !r.steps.some(s => s.action === 'hunt'), 'banned hunt edge must not keep a hunt step in the plan');
});

test('fix248 verify: hunt TRUE only while the mob is still seen; an empty hunt is FALSE NO_TARGET (never PATH_FAIL)', () => {
    const step = { action: 'hunt', entity: 'blaze', item: 'blaze_rod', count: 7 };
    const state = (seenBlaze) => ({ inv: {}, sees: (k, t) => k === 'entity' && t === 'blaze' && seenBlaze });
    assert.equal(verify(step, state(false), state(true), {}).verdict, 'TRUE');
    const empty = verify(step, state(true), state(false), { died: false, interrupted: false, timedout: false, output: 'no blaze found within the hunt budget (blocked ground)' });
    assert.equal(empty.verdict, 'FALSE');
    assert.equal(empty.failure, 'NO_TARGET');
});

// ---- live-loop rig: real Harness + Planner + verify over a simulated world. `cutHunts` = how many hunt
// attempts are PRE-EMPTED mid-step by the self_defense mode (what hostile-dense ground did in the live log). ----
function huntSim({ cutHunts = 0, maxSteps = 25 } = {}) {
    const inv = {};
    let huntCalls = 0, cutLeft = cutHunts;
    const bot = { registry: reg, entity: { position: new Vec3(0, 70, 0) }, entities: {}, food: 20, health: 20,
        time: { timeOfDay: 1000, age: 1000 }, game: { dimension: 'the_nether' }, inventory: { emptySlotCount: () => 20 }, on() {} };
    const actions = {
        hunt: async (b, step, mem) => {
            huntCalls++;
            // the trail must RESUME, not restart (actHunt persists it in mem.data.hunt)
            if (!mem.data.hunt) mem.data.hunt = { mob: step.entity, dim: 'the_nether', bearing: 1, ax: 0, az: 0, marker: null };
            if (cutLeft > 0) { cutLeft--; return { detail: 'abandoned after interrupt (200 ms grace)' }; }
            b.entities = { 9: { name: 'blaze', position: b.entity.position.offset(4, 0, 4) } };   // hunt reached the mob
            return { detail: 'spotted blaze (4 blocks)' };
        },
        kill: async (b, step) => {
            if (!Object.values(b.entities).some(e => e.name === step.entity)) return { detail: `no ${step.entity} nearby` };
            inv[step.item] = (inv[step.item] || 0) + step.count;
            return { detail: `killed ${step.entity}` };
        },
        eat: async () => ({ detail: 'n/a' }),
        find: async () => ({ detail: 'nothing new' }),
        relocate: async (b, step) => { b.entity.position = b.entity.position.offset(step.dist || 120, 0, 0); return { detail: 'moved' }; },
        retreat: async () => ({ detail: 'ok' }), shelter: async () => ({ detail: 'ok' }),
    };
    const agent = { name: 'fix248', bot, isIdle: () => true, self_prompter: { isActive: () => false }, fatal: (w, e) => { throw e; },
        actions: {
            runAction: async (label, fn) => {
                const cut = label.startsWith('harness:hunt blaze') && cutLeft > 0;   // self_defense pre-empts the hop
                if (cut) cutLeft--;
                const r = await fn();
                return { success: !cut, message: '', interrupted: cut, timedout: false, result: r };
            },
            stop: async () => {},
        } };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fix248-'));
    const h = new Harness(agent, { actions, inventoryOf: () => ({ ...inv }), scan: async () => new Map(), dir, specials: {} });
    h.gd = gd;
    return { h, inv, bot, calls: () => huntCalls };
}

test('fix248 loop: the hunt chain COMPLETES — hunt reaches the mob and kill blaze runs (0/158 in 74 h before)', async () => {
    const s = huntSim();
    const g = { item: 'blaze_rod', count: 7, dim: 'the_nether', key: 'blaze_rod:7' };
    s.h.survivalStep = () => ({ goal: g, why: 'fix248 test' });
    let steps = 0;
    for (let i = 0; i < 8; i++) { steps++; await s.h.step(); if ((s.inv.blaze_rod || 0) >= 7) break; }
    assert.ok((s.inv.blaze_rod || 0) >= 7, `blaze chain completed in ${steps} steps; inv ${JSON.stringify(s.inv)}; hunt calls ${s.calls()}`);
    assert.ok(!s.h.bans.has('hunt:blaze'), 'the working chain must never be edge-banned');
});

test('fix248 loop: a step interrupted 4x in a row by modes parks the goal (escape the kill zone; no 2/3-fail freeze)', async () => {
    const s = huntSim({ cutHunts: 99 });   // hostile-dense ground: every hunt attempt is pre-empted
    const g = { item: 'blaze_rod', count: 7, dim: 'the_nether', key: 'blaze_rod:7' };
    s.h.survivalStep = () => ({ goal: g, why: 'fix248 test 2' });
    for (let i = 0; i < 12; i++) await s.h.step();
    assert.ok(s.h.parked.has('blaze_rod:7'), 'an always-interrupted goal must park (escape valve), not freeze');
    assert.ok(!s.h.bans.has('hunt:blaze'), 'mode interrupts must not ban the hunt edge (that ban, plus its p-poisoning, was the 74 h freeze)');
    const st = s.h.mem.data.stats['hunt:blaze'];
    assert.ok(!st || st.n === 0, `interrupt-only UNKNOWNs must not feed the p-stat at all (n = evidence count): ${JSON.stringify(st)}`);
});
