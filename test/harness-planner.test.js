import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { makeGameData } from '../src/harness/gamedata.js';
import { Planner } from '../src/harness/planner.js';
const require = createRequire(import.meta.url);
const gd = makeGameData(require('minecraft-data')('26.1'));
const labels = (r) => r.steps.map(s => `${s.action}:${s.item || s.target}`);
const mk = (present = [], extra = {}) => new Planner({ gd, present: b => present.includes(b), ...extra });

test('harness planner: wooden pickaxe from nothing uses the wood species in sight', () => {
    const r = mk(['spruce_log']).plan({ item: 'wooden_pickaxe', count: 1 }, {});
    assert.ok(r.ok);
    const l = labels(r);
    assert.equal(l[0], 'collect:spruce_log');
    assert.ok(l.includes('craft:crafting_table'));
    assert.equal(l.at(-1), 'craft:wooden_pickaxe');
    assert.ok(!l.some(x => x.startsWith('find:')), 'no find when a log is in sight');
});

test('harness planner: held logs are crafted, not collected again (the fix232 case)', () => {
    const r = mk([]).plan({ item: 'wooden_pickaxe', count: 1 }, { spruce_log: 10, stick: 4 });
    assert.ok(r.ok);
    assert.deepEqual(labels(r).filter(x => x.startsWith('collect') || x.startsWith('find')), []);
    assert.ok(labels(r).includes('craft:spruce_planks'));
});

test('harness planner: a crafted block is never a "find" source (no find crafting_table)', () => {
    const r = mk([]).plan({ item: 'crafting_table', count: 1 }, {});
    assert.ok(r.ok);
    assert.ok(!labels(r).includes('find:crafting_table'));
    assert.ok(labels(r).some(x => /^find:.*_log$/.test(x)), 'an unseen tree is a find step');
});

test('harness planner: stone pickaxe chains wooden pickaxe then cobblestone from stone', () => {
    const r = mk(['oak_log', 'stone']).plan({ item: 'stone_pickaxe', count: 1 }, {});
    assert.ok(r.ok);
    const l = labels(r);
    assert.ok(l.indexOf('craft:wooden_pickaxe') < l.indexOf('collect:cobblestone'));
    const c = r.steps.find(s => s.action === 'collect' && s.item === 'cobblestone');
    assert.equal(c.block, 'stone');
    assert.equal(c.tool, 'wooden_pickaxe');
});

test('harness planner: iron pickaxe mines raw iron with a stone pickaxe and smelts it', () => {
    const r = mk(['oak_log', 'stone', 'coal_ore', 'iron_ore']).plan({ item: 'iron_pickaxe', count: 1 }, { stone_pickaxe: 1, crafting_table: 1 });
    assert.ok(r.ok);
    const l = labels(r);
    assert.ok(l.includes('collect:raw_iron'));
    assert.ok(l.includes('smelt:iron_ingot'));
    assert.ok(!l.some(x => x.startsWith('kill:')), 'iron never comes from killing a mob');
    assert.ok(!l.includes('craft:stone_pickaxe'), 'the held stone pickaxe is used');
});

test('harness planner: mobs that are not farmable are never sources', () => {
    const r = mk([]).plan({ item: 'iron_ingot', count: 3 }, {});
    assert.ok(!labels(r).some(x => /iron_golem|husk|zombie/.test(x)));
});

test('harness planner: food from a visible cow', () => {
    const r = mk([], { entityNear: e => e === 'cow' }).plan({ item: 'beef', count: 2 }, {});
    assert.ok(r.ok);
    assert.deepEqual(labels(r), ['kill:beef']);
});

test('harness planner: banned edge is routed around', () => {
    const r = mk(['oak_log', 'birch_log'], { banned: (k, t) => k === 'collect' && t === 'birch_log' }).plan({ item: 'oak_planks', count: 4 }, {});
    assert.ok(r.ok);
    assert.ok(!r.steps.some(s => s.block === 'birch_log'));
});

test('harness planner: learned edge cost changes the choice', () => {
    const base = mk(['stone', 'cobblestone']).plan({ item: 'cobblestone', count: 3 }, { wooden_pickaxe: 1 });
    const pick = base.steps.find(s => s.action === 'collect').block;
    const other = pick === 'stone' ? 'cobblestone' : 'stone';
    const r = mk(['stone', 'cobblestone'], { edgeCost: (k, t) => (k === 'collect' && t === pick ? 6 : 1) }).plan({ item: 'cobblestone', count: 3 }, { wooden_pickaxe: 1 });
    assert.equal(r.steps.find(s => s.action === 'collect').block, other);
});

test('harness planner: eyes of ender chain to pearls and blaze rods', () => {
    const r = mk([]).plan({ item: 'ender_eye', count: 12 }, {});
    assert.ok(r.ok);
    assert.ok(labels(r).includes('kill:ender_pearl'));
    assert.ok(labels(r).includes('kill:blaze_rod'));
});

test('harness planner: planks blocks in sight (a village house) are not a planks source', () => {
    const r = mk(['oak_planks', 'birch_planks', 'spruce_log', 'crafting_table']).plan({ item: 'crafting_table', count: 1 }, {});
    assert.ok(r.ok);
    assert.ok(!r.steps.some(s => s.action === 'collect' && /_planks$|crafting_table/.test(s.block)));
    assert.equal(r.steps[0].block, 'spruce_log');
});

test('harness gamedata: rare loot drops (leaves -> stick) are not sources; gravel -> flint is', async () => {
    const { makeGameData } = await import('../src/harness/gamedata.js');
    const { createRequire } = await import('node:module');
    const gd = makeGameData(createRequire(import.meta.url)('minecraft-data')('26.1'));
    assert.ok(!gd.sourceBlocks('stick').some(b => /leaves/.test(b)), gd.sourceBlocks('stick').join(','));
    assert.ok(gd.sourceBlocks('flint').includes('gravel'));
    assert.ok(gd.sourceBlocks('coal').includes('coal_ore'));
});

test('harness planner: never unpacks the target to repack it (ingot -> nuggets -> ingot)', async () => {
    const { makeGameData } = await import('../src/harness/gamedata.js');
    const { Planner } = await import('../src/harness/planner.js');
    const { createRequire } = await import('node:module');
    const gd = makeGameData(createRequire(import.meta.url)('minecraft-data')('26.1'));
    const w = new Set(['iron_ore', 'crafting_table', 'furnace', 'stone']);
    const p = new Planner({ gd, present: b => w.has(b), known: () => false, entityNear: () => false, stationNear: s => w.has(s), edgeCost: () => 1, banned: () => false });
    const r = p.plan({ item: 'iron_pickaxe', count: 1 }, { iron_ingot: 1, raw_iron: 1, stone_pickaxe: 1, coal: 8, stick: 2 });
    assert.ok(r.ok, r.reason);
    assert.ok(!r.steps.some(s => s.item === 'iron_nugget'), r.steps.map(s => s.action + ' ' + s.item).join(' > '));
    // held nuggets are still packed
    const r2 = p.plan({ item: 'iron_ingot', count: 1 }, { iron_nugget: 9 });
    assert.ok(r2.ok && r2.steps.length === 1 && r2.steps[0].action === 'craft');
});

test('harness gamedata: ore drops are certain without silk touch; flint from gravel is 10%', async () => {
    const { makeGameData } = await import('../src/harness/gamedata.js');
    const { createRequire } = await import('node:module');
    const gd = makeGameData(createRequire(import.meta.url)('minecraft-data')('26.1'));
    assert.equal(gd.dropChance('coal', 'deepslate_coal_ore'), 1);
    assert.equal(gd.dropChance('raw_iron', 'iron_ore'), 1);
    assert.equal(gd.dropChance('cobblestone', 'stone'), 1);
    assert.equal(gd.dropChance('flint', 'gravel'), 0.1);
});

test('harness planner: obsidian from water on lava when none is in sight (fill bucket at water, pour, mine)', async () => {
    const { makeGameData } = await import('../src/harness/gamedata.js');
    const { Planner } = await import('../src/harness/planner.js');
    const { createRequire } = await import('node:module');
    const gd = makeGameData(createRequire(import.meta.url)('minecraft-data')('26.1'));
    const w = new Set(['lava', 'water', 'crafting_table']);
    const banned = (k, t) => k === 'find' && t === 'obsidian';
    const p = new Planner({ gd, present: b => w.has(b), known: () => false, entityNear: () => false, stationNear: s => w.has(s), edgeCost: () => 1, banned });
    const r = p.plan({ item: 'obsidian', count: 10 }, { bucket: 1, diamond_pickaxe: 1 });
    assert.ok(r.ok, r.reason);
    assert.deepEqual(r.steps.map(s => s.action), ['fill', 'pour', 'collect']);
    assert.equal(r.steps[2].tool, 'diamond_pickaxe');
});

test('fix237: unseen common terrain (logs) is cheaper to find than rare blocks (dead_bush, bamboo)', async () => {
    const { findCost } = await import('../src/harness/planner.js');
    assert.ok(findCost('oak_log', false) < findCost('dead_bush', false));
    assert.ok(findCost('oak_log', false) < findCost('bamboo', false));
    assert.equal(findCost('bamboo', true), 8);
});

test('fix238: no pourable lava in sight -> the 10th obsidian is cast (craft bucket, fill lava, cast, mine)', async () => {
    const { makeGameData } = await import('../src/harness/gamedata.js');
    const { Planner } = await import('../src/harness/planner.js');
    const { createRequire } = await import('node:module');
    const gd = makeGameData(createRequire(import.meta.url)('minecraft-data')('26.1'));
    const w = new Set(['lava', 'water', 'crafting_table']);
    const banned = (k, t) => k === 'find' && t === 'obsidian';
    const mkp = (pourable) => new Planner({ gd, present: b => w.has(b), known: () => false, entityNear: () => false, stationNear: s => w.has(s), edgeCost: () => 1, banned, pourable: () => pourable });
    const inv = { water_bucket: 1, iron_ingot: 3, diamond_pickaxe: 1, obsidian: 9 };
    const r = mkp(false).plan({ item: 'obsidian', count: 10 }, inv);
    assert.ok(r.ok, r.reason);
    assert.deepEqual(r.steps.map(s => s.action), ['craft', 'fill', 'cast', 'collect']);
    assert.equal(r.steps[1].item, 'lava_bucket');
    const r2 = mkp(true).plan({ item: 'obsidian', count: 10 }, inv);
    assert.deepEqual(r2.steps.map(s => s.action), ['pour', 'collect']);
});

test('fix238: cobblestone reserve is kept when tossing', async () => {
    const { junkToToss, BUILD_RESERVE } = await import('../src/harness/harness.js');
    assert.ok(BUILD_RESERVE >= 32);
    assert.equal(junkToToss({ cobblestone: 50 }), null);
    assert.deepEqual(junkToToss({ cobblestone: 100 }), { item: 'cobblestone', count: 100 - BUILD_RESERVE });
});
