// fix229 (audit #1): a mob is a loot source only while it is perceived present. Live 3 Dec 2026: the bot, underground
// with 2 raw_iron, planned "Craft 1 iron_pickaxe" -> "Kill 2 iron_golem" -> "approach iron_golem" because a golem seen
// once (mob_sightings.json) counted as a source forever; approach iron_golem had 1 success in 226 attempts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { obtainPlanner } from '../src/agent/recipe_plan.js';

const VER = '1.20.4';
// A synthetic registry (the fix175 pattern): only the entity loot this fix is about. The game's iron_golem drops
// 3-5 iron_ingot (minecraft.wiki/w/Iron_Golem#Drops).
const itemDefs = ['iron_ingot', 'iron_golem'];
const registry = {
    items: itemDefs.map((name, i) => ({ id: i, name })),
    itemsByName: Object.fromEntries(itemDefs.map((name, i) => [name, { id: i, name }])),
    blocksByName: {},
    blockLoot: {},
    entityLoot: [{ entity: 'iron_golem', drops: [{ item: 'iron_ingot', dropChance: 1, stackSizeRange: [3, 5] }] }],
};

let mobPresent;
test.before(async () => {
    const mod = await import('../src/agent/voyager.js');
    mod._setVersionForTest(VER);
    mobPresent = mod.mobPresent;
});

const planner = (state) => obtainPlanner({
    registry,
    recipesOf: () => [],
    known: () => false,
    proven: () => false,
    edgeSuccess: () => 1,
    smeltInputs: () => [],
    present: () => false,
    mobSighted: (name) => mobPresent(state, name),
});

test('fix229: mobPresent reads the current observation only', () => {
    assert.equal(mobPresent({ nearby_entities: ['pig', 'iron_golem'] }, 'iron_golem'), true);
    assert.equal(mobPresent({ nearby_entities: ['pig'] }, 'iron_golem'), false);
    assert.throws(() => mobPresent({}, 'pig'), /\[fix229\]/);
    assert.throws(() => mobPresent(null, 'pig'), /\[fix229\]/);
});

test('fix229: a golem seen once but not perceived now is no source: no Kill task', () => {
    // In this registry the golem is the only source, so with it absent nothing yields iron_ingot: the planner
    // says so (loud), it does not send the bot after a golem that is not there.
    assert.throws(() => planner({ nearby_entities: ['bat', 'zombie'] }).prerequisites('iron_ingot', 2, {}),
        /no acyclic way to obtain 2 iron_ingot/);
});

test('fix229: a golem perceived right now is a source (presence is re-read each call, no timer)', () => {
    const pre = planner({ nearby_entities: ['iron_golem'] }).prerequisites('iron_ingot', 2, {});
    assert.strictEqual(pre.task, 'Kill 2 iron_golem');
    assert.deepStrictEqual(pre.from, ['iron_golem']);
});

test('fix229: the planner and the hunger serve read presence, not the permanent sightings memory', () => {
    const src = readFileSync(new URL('../src/agent/voyager.js', import.meta.url), 'utf8');
    assert.ok(src.includes('mobSighted: (name) => this._mobPresent(state, name)'), 'obtainPlanner source presence is mobPresent');
    assert.ok(src.includes('return mobPresent(state, name);'), '_mobPresent reads the observation');
    assert.ok(src.includes('.filter((m) => this._mobPresent(before, m))'), 'hunger droppers are mobs perceived now');
    assert.ok(!/mobSighted: \(name\) => this\.mobSightings\.has/.test(src), 'the sightings memory is no longer a planner source');
});
