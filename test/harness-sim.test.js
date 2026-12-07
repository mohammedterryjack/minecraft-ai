// End-to-end simulation: the real Harness loop (goal policy, planner, VERIFY, learning store) over a simulated world
// whose actions change a simulated inventory by game-data rules. Catches loops and dead ends before going live.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Harness } from '../src/harness/harness.js';
import { makeGameData } from '../src/harness/gamedata.js';
const require = createRequire(import.meta.url);
const Vec3 = require('vec3');
const reg = require('minecraft-data')('26.1');
const gd = makeGameData(reg);

function sim({ world = ['oak_log', 'stone', 'coal_ore', 'iron_ore', 'diamond_ore', 'obsidian', 'gravel'], animals = ['cow'], failFirst = {} } = {}) {
    const inv = {};
    const near = new Set();   // stations placed
    const worldExtra = new Set();   // blocks created in the world (obsidian from pour)
    const add = (k, n) => { inv[k] = (inv[k] || 0) + n; if (inv[k] <= 0) delete inv[k]; };
    const fails = { ...failFirst };
    const maybeFail = (key) => { if (fails[key] > 0) { fails[key]--; return true; } return false; };
    const bot = { registry: reg, entity: { position: new Vec3(0, 64, 0) }, entities: {}, food: 20, health: 20,
        time: { timeOfDay: 1000, age: 1000 }, game: { dimension: 'overworld' }, inventory: { emptySlotCount: () => 20 }, on() {} };
    for (const [i, a] of animals.entries()) bot.entities[i] = { name: a, position: new Vec3(3, 64, 3) };
    const actions = {
        collect: async (b, step) => {
            if (maybeFail(`collect:${step.block}`)) return { detail: 'sim fail' };
            if (step.tool && !inv[step.tool]) return { detail: 'no tool' };
            const tools = gd.harvestTools(step.block);
            if (tools && !tools.some(t => inv[t])) return { detail: 'need a pickaxe' };
            add(step.item, Math.max(step.count, /_log$/.test(step.item) ? 3 : 1));
            return { detail: 'sim collect' };
        },
        craft: async (b, step) => {
            const recipes = gd.recipesFor(step.item);
            for (const r of recipes) {
                if (r.needsTable && !inv.crafting_table && !near.has('crafting_table')) continue;
                const crafts = step.crafts || 1;
                if (!Object.entries(r.ingredients).every(([k, c]) => (inv[k] || 0) >= c * crafts)) continue;
                for (const [k, c] of Object.entries(r.ingredients)) add(k, -c * crafts);
                add(step.item, r.yield * crafts);
                if (r.needsTable && inv.crafting_table) { add('crafting_table', -1); near.add('crafting_table'); }
                return { detail: 'sim craft' };
            }
            return { detail: 'missing ingredients' };
        },
        smelt: async (b, step) => {
            if (!inv.furnace && !near.has('furnace')) return { detail: 'no furnace' };
            if ((inv[step.input] || 0) < step.count) return { detail: 'do not have enough' };
            const fuel = ['coal', 'charcoal'].find(f => inv[f]) || Object.keys(inv).find(k => /_planks$|_log$/.test(k));
            if (!fuel) return { detail: 'no fuel' };
            if (inv.furnace) { add('furnace', -1); near.add('furnace'); }
            add(fuel, -Math.ceil(step.count / (/coal/.test(fuel) ? 8 : 1.5))); add(step.input, -step.count); add(step.item, step.count);
            return { detail: 'sim smelt' };
        },
        kill: async (b, step) => { add(step.item, step.count); return { detail: 'sim kill' }; },
        find: async () => ({ detail: 'nothing new' }),
        hunt: async () => ({ detail: 'nothing new' }),
        eat: async (b, step) => { add(step.item, -1); b.food = 20; return { detail: 'ate' }; },
        tossJunk: async (b, step) => { for (const i of (step.items || [step])) add(i.item, -i.count); return { detail: 'tossed' }; },
        fill: async (b, step) => { add(step.uses, -1); add(step.item, 1); return { detail: 'filled' }; },
        pour: async (b, step) => { worldExtra.add('obsidian'); return { detail: 'poured' }; },
        relocate: async (b, step) => { b.entity.position = b.entity.position.offset(step.dist, 0, 0); return { detail: 'moved' }; },
        shelter: async () => ({ detail: 'ok' }), retreat: async () => ({ detail: 'ok' }),
    };
    const blocks = () => {
        const m = new Map();
        for (const w of worldExtra) m.set(w, { pos: new Vec3(4, 60, 4), d2: 40 });
        for (const w of world) m.set(w, { pos: new Vec3(5, 60, 5), d2: 50 });
        for (const st of near) m.set(st, { pos: new Vec3(1, 64, 1), d2: 2 });
        return m;
    };
    const agent = { name: 'sim', bot, isIdle: () => true, self_prompter: { isActive: () => false }, fatal: (w, e) => { throw e; },
        actions: { runAction: async (label, fn) => { await fn(); return { success: true, message: '', interrupted: false, timedout: false }; }, stop: async () => {} } };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hsim-'));
    const h = new Harness(agent, { actions, inventoryOf: () => ({ ...inv }), scan: async () => blocks(), dir, specials: {} });
    h.gd = gd;
    return { h, inv, bot, near };
}

async function runUntil(s, pred, maxSteps) {
    for (let i = 0; i < maxSteps; i++) {
        await s.h.step();
        if (pred()) return i + 1;
    }
    return null;
}

test('harness sim: empty inventory -> crafting table, wooden/stone pickaxe, furnace, iron pickaxe, diamond pickaxe', { timeout: 60000 }, async () => {
    const s = sim();
    const toStone = await runUntil(s, () => s.inv.stone_pickaxe > 0, 60);
    assert.ok(toStone, 'stone pickaxe reached');
    const toIron = await runUntil(s, () => s.inv.iron_pickaxe > 0, 150);
    assert.ok(toIron, 'iron pickaxe reached');
    const toDiamond = await runUntil(s, () => s.inv.diamond_pickaxe > 0, 200);
    assert.ok(toDiamond, 'diamond pickaxe reached');
    // on to the endgame items: obsidian, flint and steel, then the first special (portal)
    let special = null;
    s.h.opts.specials = { build_nether_portal: { fn: async () => { special = 'build_nether_portal'; return { detail: 'sim' }; }, min: 1 } };
    const toPortal = await runUntil(s, () => special, 120);
    assert.ok(toPortal, 'reached the portal special');
    assert.ok(s.inv.obsidian >= 10 && s.inv.flint_and_steel > 0, `holds portal kit: ${JSON.stringify(s.inv)}`);
    const done = Object.keys(s.h.mem.data.done);
    for (const k of ['crafting_table:1', 'wooden_pickaxe:1', 'stone_pickaxe:1', 'furnace:1', 'iron_pickaxe:1', 'diamond_pickaxe:1']) assert.ok(done.includes(k), `milestone ${k}`);
    const stats = s.h.mem.data.stats;
    assert.ok(stats['craft:wooden_pickaxe'].a > 1, 'verified successes are learned');
});

test('harness sim: a failing tree is retried twice, banned, and another species is used (learning by verified failure)', { timeout: 30000 }, async () => {
    const s = sim({ world: ['oak_log', 'birch_log', 'stone'], failFirst: { 'collect:birch_log': 99, 'collect:oak_log': 99 } });
    // whichever log the planner tries first keeps failing; after 2 FALSE it must switch
    const tried = new Set();
    for (let i = 0; i < 8; i++) { await s.h.step(); for (const k of Object.keys(s.h.mem.data.stats)) if (k.startsWith('collect:')) tried.add(k); }
    assert.ok(tried.has('collect:oak_log') && tried.has('collect:birch_log'), `both species tried: ${[...tried]}`);
    assert.ok(s.h.mem.edgeCost('collect', 'oak_log') > 1);
});

test('harness sim: hunger with an animal in sight hunts it, then eats', { timeout: 30000 }, async () => {
    const s = sim();
    s.bot.food = 9;
    await s.h.step();
    assert.ok(s.inv.beef > 0, 'killed the cow for beef');
    await s.h.step();
    assert.equal(s.bot.food, 20, 'ate');
});

test('harness sim: inventory nearly full tosses junk, not tools', { timeout: 30000 }, async () => {
    const s = sim();
    s.inv.dirt = 50; s.inv.stone_pickaxe = 1;
    s.bot.inventory.emptySlotCount = () => 1;
    await s.h.step();
    assert.equal(s.inv.dirt, undefined);
    assert.equal(s.inv.stone_pickaxe, 1);
});

test('harness sim: wrong dimension for a goal routes to the portal special', { timeout: 30000 }, async () => {
    const s = sim();
    let called = null;
    s.h.opts.specials = { enter_nether: { fn: async () => { called = 'enter_nether'; return { detail: 'x' }; }, min: 1 } };
    // everything up to the blaze rods is done
    s.h.mem.data.portals = { overworld: { x: 0, y: 64, z: 0 } };
    s.h.mem.data.visited = {};
    const st = { inv: {} };
    const g = { item: 'blaze_rod', count: 7, dim: 'the_nether', key: 'blaze_rod:7' };
    s.h._isParked = () => false;
    const orig = (await import('../src/harness/curriculum.js'));
    // drive step() with a forced goal
    s.h.survivalStep = () => ({ goal: g, why: 'test' });
    await s.h.step();
    assert.equal(called, 'enter_nether');
});

test('harness sim: full ladder to the Ender Dragon (specials stubbed by dimension/world effects)', { timeout: 120000 }, async () => {
    const s = sim({ world: ['oak_log', 'stone', 'coal_ore', 'iron_ore', 'diamond_ore', 'obsidian', 'gravel'], animals: ['cow', 'blaze', 'enderman'] });
    const mem = s.h.mem; const bot = s.bot;
    const order = [];
    const setDim = (d) => { bot.game.dimension = d; mem.data.visited = mem.data.visited || {}; mem.data.visited[d] = 'sim'; };
    s.h.opts.specials = {
        build_nether_portal: { min: 1, fn: async () => { order.push('portal'); s.inv.obsidian -= 10; mem.data.portals = { overworld: { x: 0, y: 64, z: 0 } }; return {}; } },
        enter_nether: { min: 1, fn: async () => { order.push('nether'); setDim('the_nether'); return {}; } },
        go_overworld: { min: 1, fn: async () => { order.push('overworld'); setDim('overworld'); return {}; } },
        locate_stronghold: { min: 1, fn: async () => { order.push('locate'); mem.rememberBlock('end_portal_frame', new Vec3(500, 30, 500), 'overworld'); return {}; } },
        activate_end_portal: { min: 1, fn: async () => { order.push('end'); s.inv.ender_eye -= 12; setDim('the_end'); return {}; } },
        kill_ender_dragon: { min: 1, fn: async () => { order.push('dragon'); mem.data.dragonDead = true; return {}; } },
    };
    const won = await runUntil(s, () => mem.data.dragonDead, 600);
    assert.ok(won, `dragon killed; order ${order.join(',')}; inv ${JSON.stringify(s.inv)}`);
    assert.deepEqual(order, ['portal', 'nether', 'overworld', 'locate', 'end', 'dragon']);
    await s.h.step();
    assert.ok(mem.data.done['special:kill_ender_dragon'], 'win milestone recorded');
});

test('harness travel routes: overworld is the hub; no exit from the end', async () => {
    const { travelSpecial } = await import('../src/harness/harness.js');
    assert.equal(travelSpecial('overworld', 'the_nether').special, 'enter_nether');
    assert.equal(travelSpecial('the_nether', 'the_end').special, 'go_overworld');
    assert.equal(travelSpecial('overworld', 'the_end').special, 'activate_end_portal');
    assert.equal(travelSpecial('the_end', 'overworld'), null);
});

test('harness sim: live 22:35 loop - ore seen only as the other variant does not spin find forever', { timeout: 30000 }, async () => {
    const s = sim({ world: ['oak_log', 'stone', 'coal_ore', 'crafting_table', 'furnace'], failFirst: { 'collect:coal_ore': 99 } });
    Object.assign(s.inv, { stone_pickaxe: 1, wooden_pickaxe: 1, stone_sword: 1, stone_axe: 1, furnace: 1, crafting_table: 1 });
    s.h.mem.rememberBlock('deepslate_coal_ore', new Vec3(100, -10, 100), 'overworld');
    const labels = [];
    const log = console.log; console.log = (m, ...r) => { if (String(m).includes('doing find deepslate_coal_ore')) labels.push(m); };
    try { for (let i = 0; i < 20; i++) await s.h.step(); } finally { console.log = log; }
    assert.ok(labels.length <= 4, `find deepslate_coal_ore attempted ${labels.length}x`);
});

test('harness sim: INVENTORY_FULL failure forces a junk toss on the next step', { timeout: 30000 }, async () => {
    const s = sim();
    s.inv.dirt = 30;
    s.h.actions.collect = async () => ({ detail: 'PREREQUISITE FAILED: no free slot for oak_log' });
    await s.h.step();
    assert.equal(s.h.forceToss, true);
    await s.h.step();
    assert.equal(s.inv.dirt, undefined, 'dirt tossed');
});

test('harness sim: toss is a batch of junk stacks up to 6 free slots, keeps tools/food/fuel', { timeout: 30000 }, async () => {
    const s = sim();
    Object.assign(s.inv, { dirt: 40, diorite: 12, music_disc_11: 1, lead: 1, stone_pickaxe: 1, coal: 5, beef: 3, cobblestone: 20 });
    s.bot.inventory.emptySlotCount = () => 2;
    await s.h.step();
    for (const k of ['dirt', 'diorite', 'music_disc_11', 'lead']) assert.equal(s.inv[k], undefined, `${k} tossed`);
    for (const k of ['stone_pickaxe', 'coal', 'beef', 'cobblestone']) assert.ok(s.inv[k] > 0, `${k} kept`);
});

test('harness sim: barren area at food 5 with no food plan relocates (once per 3 min)', { timeout: 30000 }, async () => {
    const s = sim({ world: ['stone'], animals: [] });
    s.bot.food = 5;
    const p0 = s.bot.entity.position.clone();
    s.h._foodGoal = () => null;
    await s.h.step();
    assert.ok(s.bot.entity.position.distanceTo(p0) >= 100, 'moved to fresh ground');
    assert.ok(s.h._lastRelocate);
});

test('harness memory: evidence is capped so a loop cannot pin p near 1', async () => {
    const { HarnessMemory, MAX_EVIDENCE } = await import('../src/harness/memory.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hcap-'));
    const m = new HarnessMemory(dir);
    for (let i = 0; i < 3000; i++) m.record('find', 'x', 'TRUE', 0);
    const st = m.data.stats['find:x'];
    assert.ok(st.a + st.b <= MAX_EVIDENCE + 1e-9);
    m.record('find', 'x', 'FALSE', 1); m.record('find', 'x', 'FALSE', 1); m.record('find', 'x', 'FALSE', 1);
    assert.ok(m.successRate('find', 'x') < 0.95, `p=${m.successRate('find', 'x')}`);
    // an old inflated store is capped on load
    m.data.stats['find:y'] = { a: 3000, b: 2, n: 3000, secs: 0, t: Date.now() }; m.save();
    const m2 = new HarnessMemory(dir);
    assert.ok(m2.data.stats['find:y'].a + m2.data.stats['find:y'].b <= MAX_EVIDENCE + 1e-9);
});

test('harness sim: no natural obsidian -> bucket of water poured on lava, obsidian mined, portal next', { timeout: 60000 }, async () => {
    const s = sim({ world: ['oak_log', 'stone', 'coal_ore', 'iron_ore', 'diamond_ore', 'gravel', 'lava', 'water'] });
    let special = null;
    s.h.opts.specials = { build_nether_portal: { min: 1, fn: async () => { special = 'portal'; return {}; } } };
    const ok = await runUntil(s, () => special, 400);
    assert.ok(ok, `portal reached; inv ${JSON.stringify(s.inv)}`);
    assert.ok(s.inv.obsidian >= 10);
});

test('harness llm: the LLM-chosen legal action runs; its reason is logged; invalid output and timeouts fall back to the hint', { timeout: 60000 }, async () => {
    const s = sim();
    const prompts = [];
    // 1) the model picks a non-hint legal action (explore) -> relocate runs
    s.h.opts.model = { sendRequest: async (turns, sys) => { prompts.push(turns[0].content); const m = turns[0].content.match(/^(\d+)\. relocate/m); return `{"id": ${m[1]}, "reason": "look for a better area"}`; } };
    const x0 = s.bot.entity.position.x;
    await s.h.step();
    assert.ok(s.bot.entity.position.x > x0, 'relocate chosen by the LLM ran');
    assert.match(prompts[0], /LEGAL ACTIONS:/); assert.match(prompts[0], /\[hint\]/); assert.match(prompts[0], /DRAGON LADDER:/);
    assert.ok(prompts[0].length < 12500, 'prompt fits the context budget');
    assert.equal(s.h.lastBy, 'llm');
    assert.equal(s.h.recent.at(-1).by, 'llm');
    // 2) invalid id -> fallback to the hint (planner step), which makes progress
    s.h.opts.model = { sendRequest: async () => '{"id": 999, "reason": "x"}' };
    await s.h.step();
    assert.equal(s.h.lastBy, 'fallback');
    // 3) timeout -> fallback
    s.h.opts.model = { sendRequest: () => new Promise(() => {}) };
    s.h.opts.llmTimeoutMs = 50;
    await s.h.step();
    assert.equal(s.h.lastBy, 'fallback');
    const L = s.h.mem.data.llm;
    assert.equal(L.llm, 1); assert.equal(L.fallback, 2);
});

test('harness llm: a model that always takes the hint still climbs the ladder', { timeout: 60000 }, async () => {
    const s = sim();
    s.h.opts.model = { sendRequest: async (turns) => { const m = turns[0].content.match(/^(\d+)\. \[hint\]/m); return `ok {"id": ${m[1]}, "reason": "follow plan"}`; } };
    const n = await runUntil(s, () => s.inv.stone_pickaxe > 0, 60);
    assert.ok(n, 'stone pickaxe reached with LLM decisions');
    assert.ok(s.h.mem.data.llm.llm >= n);
});

test('fix229: badly hurt with no food -> food comes before the ladder', { timeout: 30000 }, async () => {
    const s = sim();
    s.bot.health = 3; s.bot.food = 15;
    await s.h.step();
    assert.ok(s.inv.beef > 0, `hunted the cow in sight: ${JSON.stringify(s.inv)}`);
});

test('fix235: head under water with air running down -> surface first, as a reflex (no LLM call)', { timeout: 30000 }, async () => {
    const s = sim();
    let asked = 0, surfaced = 0;
    s.h.opts.model = { sendRequest: async () => { asked++; return '{"id": 1, "reason": "x"}'; } };
    s.h.actions.surface = async () => { surfaced++; return { detail: 'up' }; };
    s.bot.oxygenLevel = 8;
    s.bot.blockAt = (p) => ({ name: p.y > 65 ? 'water' : 'stone', boundingBox: 'block', position: p });
    await s.h.step();
    assert.equal(surfaced, 1); assert.equal(asked, 0);
});

test('fix235: a mode that starts while the LLM decides is not interrupted by the step', { timeout: 30000 }, async () => {
    const s = sim();
    let idle = true, ran = 0;
    s.h.agent.isIdle = () => idle;
    s.h.opts.model = { sendRequest: async () => { idle = false; return '{"id": 1, "reason": "x"}'; } };
    const orig = s.h.agent.actions.runAction;
    s.h.agent.actions.runAction = async (...a) => { ran++; return orig(...a); };
    await s.h.step();
    assert.equal(ran, 0, 'step skipped because a mode took over');
});
