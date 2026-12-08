/**
 * fix253 — action-dispatch fence. Root cause (Dec 8): #248 shipped the hunt action (actHunt + TIMEOUT_MIN.hunt +
 * planner chain hunt>kill + decide option) but NOT the ACTIONS registry entry, so every emitted `hunt` step died at
 * `this.actions[step.action]` with '[harness] no action hunt' — 538 step errors, 0 executed hunts, ~3 h at 0 progress
 * (live log 139330+). Two fences here: (test 2) every option label buildOptions offers must resolve in ACTIONS;
 * (test 3) the same step loop must REJECT while a handler is missing and DISPATCH it once present — a future
 * un-wired action type therefore fails npm test instead of idling the live bot.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Harness, stepLabel, stepTarget } from '../src/harness/harness.js';
import { ACTIONS, TIMEOUT_MIN } from '../src/harness/actions.js';
import { buildOptions } from '../src/harness/decide.js';
import { makeGameData } from '../src/harness/gamedata.js';

const require = createRequire(import.meta.url);
const Vec3 = require('vec3');
const reg = require('minecraft-data')('26.1');
const gd = makeGameData(reg);

// Minimal world/bot stand-in, same shape as harness-sim.test.js (real harness loop, stub world).
function makeSim({ food = 20, health = 20, ents = {}, world = ['oak_log', 'stone'], actions = null } = {}) {
    const bot = {
        registry: reg, entity: { position: new Vec3(0, 64, 0), isInWater: false }, entities: {}, food, health,
        time: { timeOfDay: 1000, age: 1000 }, game: { dimension: 'overworld' },
        inventory: { emptySlotCount: () => 20, items: () => [] }, on() {}, blockAt: () => null,
        world: { getBlockStateId: () => 0, getBlock: () => null },   // actFind's seenAsync re-scan (perception.js)
    };
    let i = 0;
    for (const [name, dist] of Object.entries(ents)) bot.entities[`e${i++}`] = { name, position: new Vec3(dist, 64, 0) };
    const blocks = () => {
        const m = new Map();
        for (const w of world) m.set(w, { pos: new Vec3(5, 60, 5), d2: 50 });
        return m;
    };
    const agent = {
        name: 'fence', bot, isIdle: () => true, self_prompter: { isActive: () => false }, fatal: (w, e) => { throw e; },
        actions: { runAction: async (label, fn) => { await fn(); return { success: true, message: '', interrupted: false, timedout: false }; }, stop: async () => {} },
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hfence-'));
    const opts = { inventoryOf: () => ({}), scan: async () => blocks(), dir, specials: {} };
    if (actions) opts.actions = actions;
    const h = new Harness(agent, opts);
    h.gd = gd;
    return { h, bot };
}

// A live-shaped state: hurt (6.3/20), hungry (food 4), NOTHING edible in the empty inventory, a cow far away (60
// blocks -> not "in sight", so the food chain must START with hunt, exactly like the live `hunt cow` chain).
function liveShaped(opts = {}) { return makeSim({ food: 4, health: 6.3, ents: { cow: 60 }, ...opts }); }

// 1) every action label with a timeout budget (= emittable set: stepEffect + planner chains + decide options)
//    must have a handler in ACTIONS. hunt shipped in #248 through all three layers and this assertion catches that.
test('fix253: every action label with a timeout budget has a dispatchable handler in ACTIONS', () => {
    for (const action of Object.keys(TIMEOUT_MIN)) {
        assert.equal(typeof ACTIONS[action], 'function',
            `action '${action}' is emittable (TIMEOUT_MIN + stepEffect + planner chains) but NOT in ACTIONS`);
    }
});

// 2) every option buildOptions can offer on the live-shaped state must resolve in the registry.
test('fix253: every option label buildOptions can offer on the live-shaped state resolves in ACTIONS', async () => {
    const { h } = liveShaped();
    const state = await h.snapshot();
    const opts = buildOptions(h, state, null, { stepLabel, stepTarget });
    const stepOpts = opts.filter(o => o.step);
    assert.ok(stepOpts.length > 0, 'the live-shaped state must offer step options');
    for (const o of stepOpts) {
        assert.equal(typeof h.actions[o.step.action], 'function',
            `option '${o.label}' would throw '[harness] no action ${o.step.action}' at execution`);
    }
});

// 3) the loop itself: with hunt STRIPPED from the registry (main's state before fix253) the live-shaped chain
//    rejects loudly on 'no action hunt'; with the fixed registry the same chain DISPATCHES hunt (spy counts calls).
test('fix253: hunt is emitted by the live-shaped chain, missing handlers reject loudly, wired handlers dispatch', async () => {
    const broken = { ...ACTIONS };
    delete broken.hunt;   // reproduce the state of main before fix253
    const s = liveShaped({ actions: broken });
    let rejected = null;
    for (let i = 0; i < 24 && !rejected; i++) {
        try { await s.h.step(); } catch (e) { rejected = String(e && e.message); }
    }
    assert.match(rejected || '', /no action/, 'a step label missing from the registry must REJECT step() loudly');
    assert.match(rejected || '', /hunt/, 'the live-shaped chain must actually emit hunt here, else this fence proves nothing');

    let huntCalls = 0;
    const spy = { ...ACTIONS, hunt: async () => { huntCalls++; return { detail: 'spotted cow (spy)' }; } };
    const good = liveShaped({ actions: spy });
    for (let i = 0; i < 12; i++) await good.h.step();   // any rejected step() (incl. 'no action X') throws here
    assert.ok(huntCalls > 0, `hunt must dispatch through the action registry (0 dispatches in 12 steps)`);
});
