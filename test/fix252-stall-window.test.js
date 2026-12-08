/**
 * fix252 (idea-1 + idea-2): cross-step loop breakers in harness.js step().
 *  - STALL window: parks a goal that repeats one step label with no progress (replay of the live
 *    `relocate 120 blocks (explore)` chain, 7-8 Dec log), and parks single-goal idle wandering.
 *  - Stale-context guard: an action decided against a world that changed while deciding (death,
 *    dimension change, teleport-scale jump) is dropped and replanned, never executed.
 * The action map is STUBBED (every TIMEOUT_MIN label resolves — the dispatch fence is fix253's job);
 * these tests drive the harness LOOP, so the stubs only need to move the bot / return detail.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Harness, stepLabel, stepTarget } from '../src/harness/harness.js';
import { buildOptions } from '../src/harness/decide.js';
import { TIMEOUT_MIN } from '../src/harness/actions.js';
import { makeGameData } from '../src/harness/gamedata.js';

const require = createRequire(import.meta.url);
const Vec3 = require('vec3');
const reg = require('minecraft-data')('26.1');
const gd = makeGameData(reg);

// A registry where every emittable label resolves (the loop under test must not die on 'no action X').
function stubActions(overrides = {}) {
    const map = {};
    for (const a of Object.keys(TIMEOUT_MIN)) map[a] = async () => ({ detail: 'stub' });
    return { ...map, ...overrides };
}

// Mini world/bot stand-in, same loop-deep shape as harness-sim.test.js's sim() but with a stub action map.
function sim({ world = ['oak_log', 'stone', 'coal_ore'], food = 20, health = 20, ents = {}, model = null, actions = null } = {}) {
    const bot = {
        registry: reg, entity: { position: new Vec3(0, 64, 0), isInWater: false }, entities: {}, food, health,
        time: { timeOfDay: 1000, age: 1000 }, game: { dimension: 'overworld' },
        inventory: { emptySlotCount: () => 20, items: () => [] }, on() {}, blockAt: () => null,
        findBlocks: () => [], world: { getBlockStateId: () => 0, getBlock: () => null },
    };
    let i = 0;
    for (const [name, dist] of Object.entries(ents)) bot.entities[`e${i++}`] = { name, position: new Vec3(dist, 64, 0) };
    const blocks = () => {
        const m = new Map();
        for (const w of world) m.set(w, { pos: new Vec3(5, 60, 5), d2: 50 });
        return m;
    };
    const agent = {
        name: 'stall', bot, isIdle: () => true, self_prompter: { isActive: () => false }, fatal: (w, e) => { throw e; },
        actions: { runAction: async (label, fn) => { await fn(); return { success: true, message: '', interrupted: false, timedout: false }; }, stop: async () => {} },
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hstall-'));
    const h = new Harness(agent, {
        actions: stubActions(actions || undefined),
        inventoryOf: () => ({}), scan: async () => blocks(), dir, specials: {},
        decision: 'llm', model,
    });
    h.gd = gd;   // update() would do this on first tick; step() is driven directly here
    return { h, bot };
}

// Picks an id by regex against the prompt's LEGAL ACTIONS lines; falls back to the first option.
function pickId(regex) {
    return {
        model_name: 'scripted',
        async sendRequest(msgs) {
            const prompt = msgs[msgs.length - 1].content;
            for (const line of prompt.split('\n')) {
                const m = line.match(/^(\d+)\.\s/);
                if (m && regex.test(line)) return JSON.stringify({ id: Number(m[1]), reason: 'scripted pick' });
            }
            return JSON.stringify({ id: 1, reason: 'scripted fallback' });
        },
    };
}

// Replay of the live 7-8 Dec chain: the model kept choosing `relocate 120 blocks (explore)`; each hop verified TRUE
// (~41 blocks) yet the goal never advanced. STALL-A must park `explore` + block the label and say why.
test('fix252 STALL-A: four TRUE relocate hops with no goal progress park the explore goal', { timeout: 60000 }, async () => {
    let relocateRuns = 0;
    const s = sim({
        model: pickId(/relocate 120 blocks/),
        actions: {
            relocate: async (b, step) => {
                relocateRuns++;
                b.entity.position = b.entity.position.offset(step.dist + 1, 0, 0);   // ~41 blocks, TRUE per hop
                return { detail: 'moved' };
            },
        },
    });
    let steps = 0;
    while (steps < 12 && !s.h.parked.has('explore')) { await s.h.step(); steps++; }
    assert.ok(s.h.parked.has('explore'), `explore goal must be parked after the relocate chain (steps=${steps}, runs=${relocateRuns})`);
    assert.ok(s.h.stallBlock && /relocate 120 blocks/.test(s.h.stallBlock.label), 'the stalled label must be blocked');
    assert.equal(s.h.progressWindow.length, 0, 'window clears when it fires');
    assert.ok(/STALL/.test(s.h.mem.data.notes.map(n => n.text).join('\n')), 'stall reason must be recorded as a note (it feeds the next LLM prompt)');
    // and while blocked, buildOptions must not offer the stalled label again
    const state = await s.h.snapshot();
    const opts = buildOptions(s.h, state, null, { stepLabel, stepTarget });
    assert.ok(opts.length > 0, 'option list must still exist');
    assert.ok(!opts.some(o => o.label === s.h.stallBlock.label), 'a stalled label must vanish from the option list');
});

// Stale-context guard (idea-2 'epoch guard' adapted): a decided action is dropped when the world moved meanwhile.
test('fix252 stale-context: dead, died-while-deciding, dimension change and big jumps are caught; normal steps are not', { timeout: 30000 }, async () => {
    const s = sim();
    const h = s.h;
    const bot = s.bot;
    const state = (dim, x) => ({ dim, pos: new Vec3(x, 64, 0) });
    assert.equal(h._staleContext(bot, state('overworld', 0)), null, 'no change = fresh context');
    bot.entity = null;
    assert.match(h._staleContext(bot, state('overworld', 0)), /dead/);
    bot.entity = { position: new Vec3(0, 64, 0) };
    h.died = true;
    assert.match(h._staleContext(bot, state('overworld', 0)), /died/);
    h.died = false;
    bot.game.dimension = 'the_nether';
    assert.match(h._staleContext(bot, state('overworld', 0)), /dimension overworld -> the_nether/);
    bot.game.dimension = 'overworld';
    assert.match(h._staleContext(bot, state('overworld', 200)), /jumped/);

    // end-to-end: the world changes DURING deciding -> the decided action must be dropped, not executed
    let actionRan = false;
    const s2 = sim({
        model: {
            model_name: 'teleporter',
            async sendRequest() {
                s2.bot.game.dimension = 'the_nether';   // knocked through a portal / admin tp while thinking
                return JSON.stringify({ id: 1, reason: 'stale test' });
            },
        },
        actions: { collect: async () => { actionRan = true; return { detail: 'x' }; } },
    });
    await s2.h.step();
    assert.equal(actionRan, false, 'an action decided against the old dimension must never run');
});
