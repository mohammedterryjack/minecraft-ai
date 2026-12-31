import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { portalLayout, eyeHeading, SPECIAL_DONE } from '../src/harness/specials.js';
import { nextLadderGoal, ladderDone, LADDER } from '../src/harness/curriculum.js';
const require = createRequire(import.meta.url);
const Vec3 = require('vec3');

test('harness portal layout: 10 obsidian, 4 corners, 2x3 interior, light on the bottom row', () => {
    const L = portalLayout(new Vec3(0, 64, 0));
    assert.equal(L.obs.length, 10);
    assert.equal(new Set(L.obs.map(p => p.toString())).size, 10);
    assert.equal(L.corners.length, 4);
    assert.equal(L.interior.length, 6);
    assert.ok(L.obs.some(p => p.equals(L.light)));
    for (const p of L.interior) assert.ok(!L.obs.some(q => q.equals(p)));
});

test('harness eye heading: horizontal direction normalised; vertical rise means stronghold below', () => {
    const h = eyeHeading({ x: 0, y: 70, z: 0 }, { x: 3, y: 71, z: 4 });
    assert.ok(Math.abs(h.dx - 0.6) < 1e-9 && Math.abs(h.dz - 0.8) < 1e-9);
    const up = eyeHeading({ x: 0, y: 70, z: 0 }, { x: 0.1, y: 72, z: 0 });
    assert.ok(up.horizontal < 0.3 && up.vertical > 0);
});

test('harness ladder: specials in order to the dragon; consumables stay done; dims declared', () => {
    const names = LADDER.filter(e => e.special).map(e => e.special);
    assert.deepEqual(names, ['build_nether_portal', 'enter_nether', 'locate_stronghold', 'activate_end_portal', 'kill_ender_dragon']);
    assert.equal(LADDER.find(e => e.item === 'blaze_rod').dim, 'the_nether');
    const done = new Set(['obsidian:10']);
    const st = { inv: {}, stationNear: () => false, everDone: k => done.has(k), specialDone: () => false };
    assert.ok(ladderDone(LADDER.find(e => e.item === 'obsidian'), st));
    assert.ok(!ladderDone(LADDER.find(e => e.item === 'iron_pickaxe'), st));
    // everything item-wise held -> the first special is next
    const all = {}; for (const e of LADDER) if (e.item) all[e.item] = e.count;
    const g = nextLadderGoal({ inv: all, stationNear: () => true, everDone: () => false, specialDone: () => false }, () => false);
    assert.equal(g.special, 'build_nether_portal');
});

test('harness special predicates read memory, not text', () => {
    const mem = { data: { visited: { the_nether: 'x' } }, knownBlock: () => null };
    assert.ok(SPECIAL_DONE.enter_nether({}, mem));
    assert.ok(!SPECIAL_DONE.build_nether_portal({}, mem), 'visited alone is not a usable portal (live 00:32)');
    assert.ok(SPECIAL_DONE.build_nether_portal({}, { data: {}, knownBlock: (n, f, d, dim) => (n === 'nether_portal' && dim === 'overworld' ? { x: 1 } : null) }));
    assert.ok(!SPECIAL_DONE.kill_ender_dragon({}, mem));
    assert.ok(SPECIAL_DONE.activate_end_portal({ dim: 'the_end' }, { data: {} }));
});

test('harness ladder: materials stay done once reached (coal spent as fuel); tools must be held', () => {
    const done = new Set(['coal:8', 'iron_pickaxe:1']);
    const st = { inv: { coal: 3 }, stationNear: () => false, everDone: k => done.has(k), specialDone: () => false };
    assert.ok(ladderDone(LADDER.find(e => e.item === 'coal'), st));
    assert.ok(!ladderDone(LADDER.find(e => e.item === 'iron_pickaxe'), st));
});

test('harness ladder: a parked entry blocks every later special (no enter_nether without the portal)', () => {
    const all = {}; for (const e of LADDER) if (e.item && e.item !== 'obsidian') all[e.item] = e.count;
    const st = { inv: all, stationNear: () => true, everDone: () => false, specialDone: () => false };
    st.inv.blaze_rod = 0; st.inv.ender_pearl = 0; st.inv.ender_eye = 0;
    const g = nextLadderGoal(st, k => k === 'obsidian:10');
    assert.equal(g, null);
    // independent items after a parked item are still allowed before the next special
    const st2 = { inv: { ...all, flint_and_steel: 0 }, stationNear: () => true, everDone: () => false, specialDone: () => false };
    assert.equal(nextLadderGoal(st2, k => k === 'obsidian:10').item, 'flint_and_steel');
});

test('harness collect: portal frame cells are excluded from obsidian mining', async () => {
    const { portalFrameCells } = await import('../src/harness/actions.js');
    const Vec3 = (await import('vec3')).default;
    const bot = { registry: { blocksByName: { nether_portal: { id: 1 }, end_portal: { id: 2 } } }, findBlocks: () => [new Vec3(0, 65, 0)] };
    const ex = portalFrameCells(bot, 'obsidian');
    assert.ok(ex.some(p => p.equals(new Vec3(0, 64, 0))) && ex.some(p => p.equals(new Vec3(1, 65, 0))));
    assert.equal(portalFrameCells(bot, 'stone'), null);
});

test('fix226: a remembered portal beyond PORTAL_REACH does not count as built', async () => {
    const { SPECIAL_DONE, PORTAL_REACH } = await import('../src/harness/specials.js');
    const { HarnessMemory } = await import('../src/harness/memory.js');
    const mem = Object.create(HarnessMemory.prototype);
    mem.data = { world: { nether_portal: [{ x: -44, y: 78, z: 10, dim: 'overworld' }] }, portals: { overworld: { x: -44, y: 78, z: 10 } } };
    assert.equal(SPECIAL_DONE.build_nether_portal({ dim: 'overworld', pos: { x: -650, z: 2290 } }, mem), false);
    assert.equal(SPECIAL_DONE.build_nether_portal({ dim: 'overworld', pos: { x: -40, z: 10 + PORTAL_REACH - 5 } }, mem), true);
    assert.equal(SPECIAL_DONE.build_nether_portal({ dim: 'the_nether', pos: { x: 0, z: 0 } }, mem), true);
});

test('fix228: a special lacking its inputs re-opens the consumed material as the goal', async () => {
    const { nextLadderGoal, LADDER, entryKey } = await import('../src/harness/curriculum.js');
    const done = {};
    for (const e of LADDER) { if (e.special === 'build_nether_portal') break; if (!e.special) done[entryKey(e)] = true; }
    const inv = { obsidian: 9, flint_and_steel: 1, diamond_pickaxe: 1, diamond_sword: 1, iron_chestplate: 1, iron_leggings: 1, iron_helmet: 1, iron_boots: 1, shield: 1, bucket: 1, iron_sword: 1, stone_axe: 1, stone_sword: 1, crafting_table: 1, furnace: 1 };
    const st = { inv, dim: 'overworld', everDone: (k) => !!done[k], stationNear: () => false, specialDone: () => false };
    const g = nextLadderGoal(st, () => false);
    assert.equal(g.key, 'obsidian:10'); assert.equal(g.forSpecial, 'build_nether_portal');
    st.inv.obsidian = 10;
    assert.equal(nextLadderGoal(st, () => false).special, 'build_nether_portal');
});

test('fix285: usePortal reports not-reached without waiting, and forgets a portal that is gone on arrival', async () => {
    const { usePortal } = await import('../src/harness/specials.js');
    const Vec3 = (await import('vec3')).default;
    // cheat mode makes goToPosition a no-op (it only chats /tp), so the bot stays where we put it;
    // getBlockStateId -> null makes scanNearby return nothing, so the target must come from memory.
    const makeBot = (pos, blockAt) => ({
        entity: { position: pos },
        game: { dimension: 'overworld', minY: -64 },
        world: { getBlockStateId: () => null },
        registry: { blocksByStateId: {} },
        modes: { isOn: () => true },
        chat: () => {},
        output: '',
        food: 20,
        blockAt: () => blockAt,
        interrupt_code: null,
    });

    // (a) remembered portal 210 blocks away, unreachable in one walk: no dimension wait, and the
    //     remembered location is NOT forgotten (it is still valid, just far).
    {
        const portal = { x: 210, y: 70, z: 0 };
        const bot = makeBot(new Vec3(0, 70, 0), null);
        const mem = { data: { portals: { overworld: portal } }, knownBlock: () => null, forgetBlockNear: () => {}, save: () => {} };
        const t0 = Date.now();
        const res = await usePortal(bot, mem);
        const ms = Date.now() - t0;
        assert.ok(res.detail.includes('not reached'), `expected not-reached, got: ${res.detail}`);
        assert.ok(mem.data.portals.overworld, 'an un-reached but valid portal must not be forgotten');
        assert.ok(ms < 5000, `should not wait ~20s for the dimension; took ${ms}ms`);
    }

    // (b) arrived next to the remembered portal but the block is gone: forget the portal so the ladder
    //     rebuilds/relights instead of retrying the broken location.
    {
        const portal = { x: 210, y: 70, z: 0 };
        const bot = makeBot(new Vec3(211, 70, 0), null);   // 1 block away; blockAt -> null (portal removed)
        const forgotten = [];
        const mem = { data: { portals: { overworld: portal } }, knownBlock: () => null, forgetBlockNear: (n) => forgotten.push(n), save: () => {} };
        const res = await usePortal(bot, mem);
        assert.ok(res.detail.includes('gone'), `expected forgotten, got: ${res.detail}`);
        assert.ok(!mem.data.portals.overworld, 'the broken portal must be forgotten');
        assert.equal(forgotten[0], 'nether_portal');
    }
});
