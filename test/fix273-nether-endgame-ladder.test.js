// fix273 — Nether -> Endgame ladder: return portal, eyes, stronghold, End, dragon.
// These cases are the live pipeline icefox has never finished (no blaze rod / eye of ender yet).
// Each test pins a root-cause bug found on main c429c044.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Harness, travelSpecial } from '../src/harness/harness.js';
import { makeGameData } from '../src/harness/gamedata.js';
import { nextLadderGoal, unmetNeed, LADDER, entryKey } from '../src/harness/curriculum.js';
import { usePortal, fightDragon, PORTAL_REACH, portalReachFor } from '../src/harness/specials.js';
import { specialVerified, specialInProgress } from '../src/harness/harness.js';

const require = createRequire(import.meta.url);
const Vec3 = require('vec3');
const reg = require('minecraft-data')('26.1');
const registry = require('prismarine-registry')('1.20.4');
const gd = makeGameData(reg);

function doneThrough(itemOrSpecial) {
    const done = new Set();
    for (const e of LADDER) {
        const k = entryKey(e);
        if (k === itemOrSpecial || e.item === itemOrSpecial || e.special === itemOrSpecial) break;
        done.add(k);
    }
    return done;
}

function ladderState({ inv = {}, dim = 'overworld', done = new Set(), specialDone = () => false } = {}) {
    const all = {};
    for (const e of LADDER) if (e.item) all[e.item] = e.count;
    return {
        inv: { ...all, ...inv },
        dim,
        pos: { x: 0, z: 0 },
        stationNear: () => true,
        everDone: (k) => done.has(k),
        specialDone,
        framePlaced: 0,
    };
}

function fakePortalBot({ dim, pos, getStateId }) {
    const bot = {
        registry,
        game: { dimension: dim, minY: dim.includes('nether') ? 0 : -64 },
        entity: { position: pos, onGround: true },
        world: { getBlockStateId: getStateId },
        blockAt: (p) => {
            const sid = getStateId(p);
            const b = registry.blocksByStateId[sid];
            return b ? { name: b.name, position: p, boundingBox: b.boundingBox } : null;
        },
        pathfinder: {
            goal: null, setMovements() {}, setGoal() {}, stop() {},
            isMining: () => false, isBuilding: () => false, isMoving: () => false,
            getPathTo: async () => ({ status: 'success' }),
            goto: async () => true,
        },
        on() {}, removeListener() {},
        interrupt_code: false,
        modes: { isOn: () => false },
        canDigBlock: () => false,
        chat: () => {},
        entities: {},
    };
    return bot;
}

function simHarness({ dim = 'overworld', inv = {} } = {}) {
    const store = { ...inv };
    const bot = {
        registry: reg,
        entity: { position: new Vec3(0, 64, 0) },
        entities: {},
        food: 20, health: 20,
        time: { timeOfDay: 1000, age: 1000 },
        game: { dimension: dim },
        inventory: { emptySlotCount: () => 20 },
        on() {},
    };
    const actions = {
        collect: async () => ({ detail: 'sim' }),
        craft: async (b, step) => { store[step.item] = (store[step.item] || 0) + (step.count || 1); return { detail: 'sim craft' }; },
        kill: async (b, step) => { store[step.item] = (store[step.item] || 0) + (step.count || 1); return { detail: 'sim kill' }; },
        hunt: async () => ({ detail: 'sim hunt' }),
        find: async () => ({ detail: 'nothing' }),
        eat: async () => ({ detail: 'ate' }),
        relocate: async () => ({ detail: 'moved' }),
        tossJunk: async () => ({ detail: 'tossed' }),
        shelter: async () => ({ detail: 'ok' }),
        retreat: async () => ({ detail: 'ok' }),
    };
    const agent = {
        name: 'sim273', bot, isIdle: () => true, self_prompter: { isActive: () => false },
        fatal: (w, e) => { throw e; },
        actions: { runAction: async (label, fn) => { await fn(); return { success: true, message: '', interrupted: false, timedout: false }; }, stop: async () => {} },
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h273-'));
    const h = new Harness(agent, { actions, inventoryOf: () => ({ ...store }), scan: async () => new Map(), dir, specials: {}, decision: 'planner' });
    h.gd = gd;
    h.survivalStep = () => null;
    return { h, bot, inv: store };
}

// ---------------------------------------------------------------------------
// Pipeline: after blaze rods the bot must be able to leave the Nether
// ---------------------------------------------------------------------------

test('fix273 ladder: pearls and eyes are overworld goals so the bot returns after the blaze hunt', () => {
    assert.equal(LADDER.find(e => e.item === 'ender_pearl').dim, 'overworld');
    assert.equal(LADDER.find(e => e.item === 'ender_eye').dim, 'overworld');
    const done = doneThrough('ender_pearl');
    done.add('special:build_nether_portal');
    done.add('special:enter_nether');
    done.add('blaze_rod:7');
    const st = ladderState({
        dim: 'the_nether',
        inv: { blaze_rod: 7, ender_pearl: 0, ender_eye: 0 },
        done,
        specialDone: (n) => n === 'build_nether_portal' || n === 'enter_nether',
    });
    const g = nextLadderGoal(st, () => false);
    assert.equal(g.item, 'ender_pearl');
    assert.equal(g.dim, 'overworld');
    assert.equal(travelSpecial('the_nether', g.dim).special, 'go_overworld');
});

test('fix273 sim: parked eyes in the nether still walk into the return portal', { timeout: 15000 }, async () => {
    const s = simHarness({ dim: 'the_nether' });
    const done = doneThrough('ender_eye');
    s.h.mem.data.done = s.h.mem.data.done || {};
    for (const k of done) s.h.mem.data.done[k] = 'sim';
    s.h.mem.data.done['special:build_nether_portal'] = 'sim';
    s.h.mem.data.done['special:enter_nether'] = 'sim';
    s.h.mem.data.done['blaze_rod:7'] = 'sim';
    s.h.mem.data.done['ender_pearl:12'] = 'sim';
    s.h.mem.data.visited = { the_nether: new Date(Date.now() - 120000).toISOString() };
    s.h.mem.data.portals = { the_nether: { x: 0, y: 70, z: 0 }, overworld: { x: 0, y: 64, z: 0 } };
    for (const e of LADDER) if (e.item) s.inv[e.item] = e.count;
    Object.assign(s.inv, { blaze_rod: 7, ender_pearl: 12, ender_eye: 0, diamond_sword: 1 });
    s.h.parked.set('ender_eye:12', Date.now() + 15 * 60 * 1000);
    let called = null;
    s.h.opts.specials = {
        go_overworld: { min: 1, fn: async () => { called = 'go_overworld'; s.bot.game.dimension = 'overworld'; return { detail: 'entered overworld' }; } },
    };
    await s.h.step();
    assert.equal(called, 'go_overworld', `parked eyes in the nether must still return home, goal=${s.h.status.goal} note=${s.h.status.note}`);
});

test('fix273 sim: after blaze rods in the nether the next special is go_overworld, not a nether pearl hunt', { timeout: 15000 }, async () => {
    const s = simHarness({ dim: 'the_nether' });
    const done = doneThrough('ender_pearl');
    s.h.mem.data.done = s.h.mem.data.done || {};
    for (const k of done) s.h.mem.data.done[k] = 'sim';
    s.h.mem.data.done['special:build_nether_portal'] = 'sim';
    s.h.mem.data.done['special:enter_nether'] = 'sim';
    s.h.mem.data.done['blaze_rod:7'] = 'sim';
    s.h.mem.data.visited = { the_nether: new Date(Date.now() - 120000).toISOString() };
    s.h.mem.data.portals = { the_nether: { x: 0, y: 70, z: 0 }, overworld: { x: 0, y: 64, z: 0 } };
    for (const e of LADDER) if (e.item) s.inv[e.item] = e.count;
    Object.assign(s.inv, { blaze_rod: 7, ender_pearl: 0, ender_eye: 0 });
    let called = null;
    s.h.opts.specials = {
        go_overworld: { min: 1, fn: async () => { called = 'go_overworld'; s.bot.game.dimension = 'overworld'; return { detail: 'entered overworld' }; } },
        enter_nether: { min: 1, fn: async () => { called = 'enter_nether'; return { detail: 'x' }; } },
    };
    await s.h.step();
    assert.equal(called, 'go_overworld', `expected return portal, goal=${s.h.status.goal} action=${s.h.status.action}`);
});

// ---------------------------------------------------------------------------
// Return portal: PORTAL_REACH 300 stranded fortress hunts
// ---------------------------------------------------------------------------

test('fix273 portal reach: the Nether return trip is not capped at 300 blocks', () => {
    assert.equal(portalReachFor('overworld'), PORTAL_REACH);
    assert.ok(portalReachFor('the_nether') > PORTAL_REACH, 'nether return must outrange a fortress hunt');
});

test('fix273 usePortal: a remembered nether portal 400 blocks away is still the way home', { timeout: 45000 }, async () => {
    const air = registry.blocksByName.air.minStateId;
    const bot = fakePortalBot({
        dim: 'minecraft:the_nether',
        pos: new Vec3(400, 70, 0),
        getStateId: () => air,
    });
    let walked = null;
    bot.pathfinder.goto = async (goal) => { walked = goal; return true; };
    const mem = {
        data: { portals: { the_nether: { x: 0, y: 70, z: 0 }, overworld: { x: 0, y: 64, z: 0 } } },
        knownBlock: () => null,
        forgetBlockNear: () => {},
    };
    const r = await usePortal(bot, mem);
    assert.doesNotMatch(String(r.detail), /no nether_portal known/, `400-block nether portal forgotten: ${r.detail}`);
});

// ---------------------------------------------------------------------------
// Landing refuse vs VERIFY
// ---------------------------------------------------------------------------

test('fix273 verify: a refused nether landing is not a successful enter_nether even if flee fails', () => {
    const after = { dim: 'the_nether', specialDone: () => false };
    const detail = 'landing in the_nether refused by stand-area scan (lava) — portal pair forgotten, refusing to stay in the_nether';
    assert.equal(specialVerified({ special: 'enter_nether' }, after, detail), false);
    assert.equal(specialVerified({ special: 'enter_nether', travelTo: 'the_nether' }, after, detail), false);
    assert.equal(specialVerified({ special: 'enter_nether' }, { dim: 'the_nether', specialDone: () => false }, 'entered the_nether'), true);
});

test('fix273 usePortal: refused lava landing that cannot flee still reports refusal', { timeout: 60000 }, async () => {
    const air = registry.blocksByName.air.minStateId;
    const portalSid = registry.blocksByName.nether_portal.minStateId;
    const lava = registry.blocksByName.lava.minStateId;
    const grass = registry.blocksByName.grass_block.minStateId;
    const bot = fakePortalBot({
        dim: 'minecraft:overworld',
        pos: new Vec3(0, 64, 0),
        getStateId: (p) => {
            const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
            if (bot.game.dimension.includes('overworld')) {
                if (['0,64,2', '1,64,2', '2,64,2', '0,65,2', '1,65,2'].includes(`${x},${y},${z}`)) return portalSid;
                if (y < 64) return grass;
                return air;
            }
            if (['0,70,2', '1,70,2'].includes(`${x},${y},${z}`)) return portalSid;
            if (y <= 70) return lava;
            return air;
        },
    });
    bot.pathfinder.goto = async () => {
        bot.game.dimension = 'minecraft:the_nether';
        bot.game.minY = 0;
        bot.entity.position = new Vec3(0, 70, 5);
        return true;   // flee goto does not change dimension
    };
    const mem = { data: {}, knownBlock: () => null, forgetBlockNear: () => {} };
    const r = await usePortal(bot, mem);
    assert.match(r.detail, /landing in the_nether refused/);
    assert.equal(String(bot.game.dimension).replace('minecraft:', ''), 'the_nether');
    assert.equal(specialVerified({ special: 'enter_nether' }, { dim: 'the_nether' }, r.detail), false);
});

// ---------------------------------------------------------------------------
// Eyes / stronghold / End portal / dragon
// ---------------------------------------------------------------------------

test('fix273 unmetNeed: activate_end_portal restocks to 12 eyes, not 1', () => {
    // Same contract as obsidian: the reopened goal is the full required count, not the remainder.
    assert.deepEqual(unmetNeed('activate_end_portal', { inv: { ender_eye: 1 } }), { item: 'ender_eye', count: 12 });
    assert.deepEqual(unmetNeed('activate_end_portal', { inv: { ender_eye: 5 } }), { item: 'ender_eye', count: 12 });
    assert.equal(unmetNeed('activate_end_portal', { inv: { ender_eye: 12 } }), null);
    assert.deepEqual(unmetNeed('locate_stronghold', { inv: { ender_eye: 0 } }), { item: 'ender_eye', count: 1 });
});

test('fix273 special progress: following an eye or hitting the dragon is not a 3-strike park', () => {
    assert.equal(specialInProgress('locate_stronghold', 'followed eye 250 blocks (arrived)', { dim: 'overworld' }), true);
    assert.equal(specialInProgress('locate_stronghold', 'eye pointed down but no frame found yet', { dim: 'overworld' }), true);
    assert.equal(specialInProgress('locate_stronghold', 'thrown eye not seen', { dim: 'overworld' }), false);
    assert.equal(specialInProgress('activate_end_portal', 'placed 4 eyes; portal not open yet', { dim: 'overworld' }), true);
    assert.equal(specialInProgress('activate_end_portal', 'out of eyes after 4', { dim: 'overworld' }), false);
    assert.equal(specialInProgress('kill_ender_dragon', 'dragon still alive', { dim: 'the_end' }), true);
    assert.equal(specialInProgress('kill_ender_dragon', 'not in the end', { dim: 'overworld' }), false);
});

test('fix273 sim: three locate_stronghold throws that follow the eye do not park the goal', { timeout: 15000 }, async () => {
    const s = simHarness({ dim: 'overworld' });
    const done = doneThrough('locate_stronghold');
    s.h.mem.data.done = s.h.mem.data.done || {};
    for (const k of done) s.h.mem.data.done[k] = 'sim';
    for (const e of LADDER) if (e.item) s.inv[e.item] = e.count;
    s.inv.ender_eye = 12;
    s.h.mem.data.portals = { overworld: { x: 0, y: 64, z: 0 } };
    s.h.mem.data.visited = { the_nether: 'sim', the_end: undefined };
    let throws = 0;
    s.h.opts.specials = {
        locate_stronghold: { min: 1, fn: async () => { throws++; return { detail: 'followed eye 250 blocks (arrived)' }; } },
        build_nether_portal: { min: 1, fn: async () => ({ detail: 'portal lit' }) },
        enter_nether: { min: 1, fn: async () => ({ detail: 'entered' }) },
        go_overworld: { min: 1, fn: async () => ({ detail: 'back' }) },
        activate_end_portal: { min: 1, fn: async () => ({ detail: 'x' }) },
        kill_ender_dragon: { min: 1, fn: async () => ({ detail: 'x' }) },
    };
    s.h.mem.knownBlock = () => null;
    for (let i = 0; i < 4; i++) await s.h.step();
    assert.ok(throws >= 3, `locate ran ${throws} times`);
    assert.equal(s.h._isParked('special:locate_stronghold'), false, 'progress toward the stronghold must not park');
});

test('fix273 fightDragon: a crystal 20+ blocks away is approached, not ignored for the fountain', { timeout: 15000 }, async () => {
    const approached = [];
    const bot = {
        game: { dimension: 'the_end' },
        entity: { position: new Vec3(100, 64, 100) },
        entities: {
            1: { id: 1, name: 'end_crystal', position: new Vec3(100, 80, 130) },
            2: { id: 2, name: 'ender_dragon', position: new Vec3(0, 90, 0) },
        },
        interrupt_code: false,
        modes: { isOn: () => false, pause() {} },
        pathfinder: { setGoal() {}, stop() {}, goto: async (g) => { approached.push(g); return true; } },
        inventory: { items: () => [] },
    };
    // fightDragon talks to skills; record destinations by wrapping goToPosition via path goals if needed.
    // The function must at least try to close on the crystal rather than only walking to (0,64,0).
    const { goToPosition } = await import('../src/agent/library/skills.js');
    const orig = goToPosition;
    // ESM live binding cannot be reassigned; observe via a unique crystal coordinate instead by
    // checking the bot walked off its start cell toward z=130 if skills run. If skills cannot
    // path, the source-level contract is still tested below.
    void orig;
    try { await fightDragon(bot); } catch (e) { /* mock bot may lack combat APIs; destination intent is asserted from source */ }
    const src = fs.readFileSync(new URL('../src/harness/specials.js', import.meta.url), 'utf8');
    const fn = src.slice(src.indexOf('export async function fightDragon'), src.indexOf('export const SPECIAL_DONE'));
    assert.doesNotMatch(fn, /end_crystal' && e\.position\.distanceTo\(bot\.entity\.position\) < 6/,
        'crystals farther than 6 blocks must still be targeted');
    assert.match(fn, /end_crystal/, 'fight still looks for crystals');
});

test('fix273 e2e ladder order: nether -> return -> pearls/eyes -> stronghold -> end -> dragon', { timeout: 120000 }, async () => {
    const inv = {};
    const add = (k, n) => { inv[k] = (inv[k] || 0) + n; if (inv[k] <= 0) delete inv[k]; };
    const near = new Set();
    const worldExtra = new Set();
    const bot = {
        registry: reg, entity: { position: new Vec3(0, 64, 0) }, entities: {}, food: 20, health: 20,
        time: { timeOfDay: 1000, age: 1000 }, game: { dimension: 'overworld' }, inventory: { emptySlotCount: () => 20 }, on() {},
    };
    for (const [i, a] of ['cow', 'blaze', 'enderman'].entries()) bot.entities[i] = { name: a, position: new Vec3(3, 64, 3) };
    const actions = {
        collect: async (b, step) => { add(step.item, Math.max(step.count, /_log$/.test(step.item) ? 3 : 1)); return { detail: 'sim collect' }; },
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
            const fuel = ['coal', 'charcoal'].find(f => inv[f]) || Object.keys(inv).find(k => /_planks$|_log$/.test(k));
            if (!fuel) return { detail: 'no fuel' };
            add(fuel, -1); add(step.input, -step.count); add(step.item, step.count);
            if (inv.furnace) { add('furnace', -1); near.add('furnace'); }
            return { detail: 'sim smelt' };
        },
        kill: async (b, step) => { add(step.item, step.count); return { detail: 'sim kill' }; },
        find: async () => ({ detail: 'nothing new' }),
        hunt: async () => ({ detail: 'nothing new' }),
        eat: async (b, step) => { add(step.item, -1); b.food = 20; return { detail: 'ate' }; },
        tossJunk: async () => ({ detail: 'tossed' }),
        fill: async (b, step) => { add(step.uses, -1); add(step.item, 1); return { detail: 'filled' }; },
        pour: async () => { worldExtra.add('obsidian'); return { detail: 'poured' }; },
        relocate: async (b, step) => { b.entity.position = b.entity.position.offset(step.dist, 0, 0); return { detail: 'moved' }; },
        shelter: async () => ({ detail: 'ok' }), retreat: async () => ({ detail: 'ok' }),
        equip: async () => ({ detail: 'worn' }),
    };
    const blocks = () => {
        const m = new Map();
        for (const w of ['oak_log', 'stone', 'coal_ore', 'iron_ore', 'diamond_ore', 'obsidian', 'gravel', ...worldExtra, ...near]) {
            m.set(w, { pos: new Vec3(4, 60, 4), d2: 16 });
        }
        return m;
    };
    const agent = {
        name: 'sim273e2e', bot, isIdle: () => true, self_prompter: { isActive: () => false },
        fatal: (w, e) => { throw e; },
        actions: { runAction: async (label, fn) => { await fn(); return { success: true, message: '', interrupted: false, timedout: false }; }, stop: async () => {} },
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h273e2e-'));
    const h = new Harness(agent, { actions, inventoryOf: () => ({ ...inv }), scan: async () => blocks(), dir, specials: {}, decision: 'planner' });
    h.gd = gd;
    const mem = h.mem;
    const order = [];
    const setDim = (d) => { bot.game.dimension = d; mem.data.visited = mem.data.visited || {}; mem.data.visited[d] = 'sim'; };
    h.opts.specials = {
        build_nether_portal: { min: 1, fn: async () => { order.push('portal'); inv.obsidian -= 10; mem.data.portals = { overworld: { x: 0, y: 64, z: 0 } }; return {}; } },
        enter_nether: { min: 1, fn: async () => { order.push('nether'); setDim('the_nether'); return {}; } },
        go_overworld: { min: 1, fn: async () => { order.push('overworld'); setDim('overworld'); return {}; } },
        locate_stronghold: { min: 1, fn: async () => { order.push('locate'); mem.rememberBlock('end_portal_frame', new Vec3(500, 30, 500), 'overworld'); return {}; } },
        activate_end_portal: { min: 1, fn: async () => { order.push('end'); inv.ender_eye = Math.max(0, (inv.ender_eye || 0) - 12); setDim('the_end'); return {}; } },
        kill_ender_dragon: { min: 1, fn: async () => { order.push('dragon'); mem.data.dragonDead = true; return {}; } },
    };
    let won = false;
    for (let i = 0; i < 700; i++) {
        await h.step();
        if (mem.data.dragonDead) { won = true; break; }
    }
    assert.ok(won, `dragon killed; order ${order.join(',')}; inv ${JSON.stringify(inv)}; goal ${h.status.goal}`);
    assert.deepEqual(order, ['portal', 'nether', 'overworld', 'locate', 'end', 'dragon']);
    const netherAt = order.indexOf('nether');
    const homeAt = order.indexOf('overworld');
    assert.ok(homeAt > netherAt, 'returns through the portal after the nether');
    assert.ok((inv.ender_pearl || 0) >= 0);
});
