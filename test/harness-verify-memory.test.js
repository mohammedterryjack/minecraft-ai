import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verify, invDiff, classify } from '../src/harness/verify.js';
import { HarnessMemory } from '../src/harness/memory.js';
import { nextLadderGoal, ladderDone, LADDER } from '../src/harness/curriculum.js';
import { stepLabel } from '../src/harness/harness.js';

const st = (inv, extra = {}) => ({ inv, food: 20, sees: () => false, stationNear: () => false, ...extra });

test('harness verify: TRUE only when the declared item was gained', () => {
    const step = { action: 'collect', item: 'spruce_log', block: 'spruce_log', count: 3 };
    assert.equal(verify(step, st({}), st({ spruce_log: 3 }), {}).verdict, 'TRUE');
    assert.equal(verify(step, st({}), st({ birch_log: 3 }), { output: 'Collected 3 birch_log' }).verdict, 'FALSE');
    const partial = verify(step, st({}), st({ spruce_log: 1 }), {});
    assert.equal(partial.verdict, 'TRUE'); assert.equal(partial.partial, true);
});

test('harness verify: interruption is UNKNOWN, timeout and death are FALSE', () => {
    const step = { action: 'craft', item: 'stick', count: 4 };
    assert.equal(verify(step, st({}), st({}), { interrupted: true }).verdict, 'UNKNOWN');
    assert.equal(verify(step, st({}), st({}), { interrupted: true, timedout: true }).failure, 'TIMEOUT');
    assert.equal(verify(step, st({}), st({ stick: 4 }), { died: true }).failure, 'DIED');
});

test('harness verify: failure classes', () => {
    assert.equal(classify('No spruce_log nearby'), 'NO_TARGET');
    assert.equal(classify('You do not have enough oak_planks'), 'MISSING_INGREDIENT');
    assert.equal(classify('ok'), 'NO_EFFECT');
    assert.deepEqual(invDiff({ a: 1, b: 2 }, { a: 3, c: 1 }), { a: 2, b: -2, c: 1 });
});

test('harness memory: only TRUE/FALSE count; costs rise with failures; persists; version discount', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hmem-'));
    const m = new HarnessMemory(dir);
    m.record('collect', 'oak_log', 'UNKNOWN', 3);
    assert.equal(m.edgeCost('collect', 'oak_log'), 1);
    for (let i = 0; i < 5; i++) m.record('collect', 'oak_log', 'FALSE', 3);
    assert.ok(m.edgeCost('collect', 'oak_log') > 2);
    for (let i = 0; i < 20; i++) m.record('collect', 'stone', 'TRUE', 3);
    assert.ok(m.edgeCost('collect', 'stone') < 1.05);
    m.rememberBlock('iron_ore', { x: 10, y: 12, z: 5 });
    assert.ok(m.knownBlock('iron_ore', { x: 0, y: 60, z: 0 }));
    m.forgetBlockNear('iron_ore', { x: 10, y: 12, z: 5 });
    assert.equal(m.knownBlock('iron_ore', { x: 0, y: 60, z: 0 }), null);
    m.save();
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'memory.json'), 'utf8'));
    raw.version = 0; fs.writeFileSync(path.join(dir, 'memory.json'), JSON.stringify(raw));
    const m2 = new HarnessMemory(dir);
    assert.ok(m2.data.stats['collect:oak_log'].b < 6, 'old-version evidence discounted');
});

test('harness curriculum: ladder order, tier satisfaction, stations', () => {
    const s = (inv, near = []) => ({ inv, stationNear: n => near.includes(n) });
    assert.equal(nextLadderGoal(s({}), () => false).item, 'crafting_table');
    assert.equal(nextLadderGoal(s({}, ['crafting_table']), () => false).item, 'wooden_pickaxe');
    assert.ok(ladderDone({ item: 'wooden_pickaxe', count: 1 }, s({ stone_pickaxe: 1 })));
    assert.equal(nextLadderGoal(s({}), k => k === 'crafting_table:1').item, 'wooden_pickaxe');
    assert.ok(LADDER.some(e => e.special === 'kill_ender_dragon'));
    assert.equal(stepLabel({ action: 'collect', item: 'cobblestone', block: 'stone', count: 3 }), 'collect 3 cobblestone from stone');
});

test('harness junk policy: tools, fuel, food and ore are kept; the largest other stack is tossed', async () => {
    const { junkToToss } = await import('../src/harness/harness.js');
    assert.deepEqual(junkToToss({ stone_pickaxe: 1, coal: 5, dirt: 40, wheat_seeds: 12, raw_iron: 3 }), { item: 'dirt', count: 40 });
    assert.deepEqual(junkToToss({ cobblestone: 100, oak_log: 9 }), { item: 'cobblestone', count: 36 });
    assert.equal(junkToToss({ iron_pickaxe: 1, bread: 3 }), null);
});

test('harness verify: shelter verdict follows shelterNow and health', async () => {
    const { verify } = await import('../src/harness/verify.js');
    const b = { inv: {}, health: 20 }, a = { inv: {}, health: 20 };
    assert.equal(verify({ action: 'shelter' }, b, a, { output: 'shelterNow -> true' }).verdict, 'TRUE');
    assert.equal(verify({ action: 'shelter' }, b, a, { output: 'shelterNow -> false' }).verdict, 'FALSE');
    assert.equal(verify({ action: 'shelter' }, b, { inv: {}, health: 12 }, { output: 'shelterNow -> true' }).verdict, 'FALSE');
});

test('harness interruptible: a primitive that ignores the interrupt is abandoned within the grace, well under 10 s', async () => {
    const { interruptible } = await import('../src/harness/harness.js');
    let stopped = 0;
    const bot = { interrupt_code: false, pathfinder: { stop: () => stopped++ }, stopDigging: () => stopped++, clearControlStates: () => stopped++ };
    const t0 = Date.now();
    setTimeout(() => { bot.interrupt_code = true; }, 100);
    const r = await interruptible(bot, () => new Promise(() => {}), { poll: 20, grace: 300 });
    assert.match(r.detail, /abandoned/);
    assert.ok(Date.now() - t0 < 2000);
    assert.equal(stopped, 3);
    // a normal primitive returns its own result
    bot.interrupt_code = false;
    assert.deepEqual(await interruptible(bot, async () => ({ detail: 'ok' }), { poll: 20 }), { detail: 'ok' });
});

test('harness gear: better armour and a shield are worn; worse armour is not', async () => {
    const { gearToEquip } = await import('../src/harness/harness.js');
    const slots = new Array(46).fill(null);
    slots[20] = { name: 'iron_chestplate' }; slots[21] = { name: 'shield' };
    const bot = { inventory: { slots } };
    assert.equal(gearToEquip(bot), 'iron_chestplate');
    slots[6] = { name: 'iron_chestplate' }; slots[20] = { name: 'leather_chestplate' };
    assert.equal(gearToEquip(bot), 'shield');
    slots[45] = { name: 'shield' };
    assert.equal(gearToEquip(bot), null);
    slots[22] = { name: 'diamond_helmet' };
    assert.equal(gearToEquip(bot), 'diamond_helmet');
});

test('harness collect: no harvest tool held fails fast as TOOL_TIER (never enters collectBlock tool search)', async () => {
    const { actCollect } = await import('../src/harness/actions.js');
    const { classify } = await import('../src/harness/verify.js');
    const { makeGameData } = await import('../src/harness/gamedata.js');
    const { createRequire } = await import('node:module');
    const gd = makeGameData(createRequire(import.meta.url)('minecraft-data')('26.1'));
    const bot = { inventory: { items: () => [{ name: 'wooden_pickaxe', count: 1 }] } };
    const r = await actCollect(bot, { action: 'collect', block: 'iron_ore', item: 'raw_iron', count: 2 }, gd);
    assert.match(r.detail, /TOOL_TIER/);
    assert.equal(classify(r.detail), 'TOOL_TIER');
});

test('harness bounded: a hung move is cut at the bound and the pathfinder stopped', async () => {
    const { bounded } = await import('../src/harness/actions.js');
    let stopped = false;
    const r = await bounded({ pathfinder: { stop: () => { stopped = true; } } }, new Promise(() => {}), 50);
    assert.equal(r, 'timeout'); assert.ok(stopped);
});
