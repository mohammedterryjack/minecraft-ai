/**
 * fix246 — death loops & the lying recover (Dec 6, 2026).
 * R1: verify(recover) must be honest — TRUE only when the bot ARRIVES at the death spot and
 *     picks something up. The old `gained > 0` verified TRUE with NO_PATH + 0 stacks, kept
 *     p(recover) high and made the LLM re-walk into the kill zone that had just killed it.
 * R2: kill-zone distrust — deathSpots cluster per spot in HarnessMemory; a spot with >=2 deaths
 *     or >=2 failed recoveries is no longer offered and the prompt says why.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verify } from '../src/harness/verify.js';
import { HarnessMemory } from '../src/harness/memory.js';
import { buildOptions, deathLine } from '../src/harness/decide.js';
import { stepLabel, stepTarget } from '../src/harness/harness.js';

const st = (inv, extra = {}) => ({ inv, food: 20, sees: () => false, stationNear: () => false, ...extra });

test('fix246 R1: recover that stopped far from the death point is FALSE PATH_FAIL, even with incidental pickups', () => {
    const step = { action: 'recover', pos: { x: -25, y: -60, z: 25 }, target: 'death' };
    // live run 611: stopped 95 blocks short, picked up nothing there; the walk gathered 3 kelp on the way
    const before = st({ iron_sword: 1 }, { pos: { x: 3, y: 23, z: 55, distanceTo(p) { return Math.hypot(this.x - p.x, this.y - p.y, this.z - p.z); } } });
    const after = st({ iron_sword: 1, kelp: 3 }, { pos: { x: 30, y: 20, z: 55, distanceTo(p) { return Math.hypot(this.x - p.x, this.y - p.y, this.z - p.z); } } });
    const v = verify(step, before, after, {});
    assert.equal(v.verdict, 'FALSE');
    assert.equal(v.failure, 'PATH_FAIL');
});

test('fix246 R1: recover that arrives over an empty (burned/expired) drop spot is FALSE NO_TARGET', () => {
    const step = { action: 'recover', pos: { x: -25, y: -60, z: 25 }, target: 'death' };
    const v = verify(step, st({}, { pos: { x: 30, y: 20, z: 55 } }), st({}, { pos: { x: -25, y: -60, z: 25 } }), {});
    assert.equal(v.verdict, 'FALSE');
    assert.equal(v.failure, 'NO_TARGET');
});

test('fix246 R1: a real recovery (arrived, gained) still verifies TRUE', () => {
    const step = { action: 'recover', pos: { x: -25, y: -60, z: 25 }, target: 'death' };
    const v = verify(step, st({}, { pos: { x: 30, y: 20, z: 55 } }), st({ raw_iron: 4 }, { pos: { x: -25, y: -60, z: 25 } }), {});
    assert.equal(v.verdict, 'TRUE');
    assert.equal(v.gained, 4);
});

test('fix246 R2: death spots cluster; deaths/recoveries at one spot make it distrusted; cap keeps it finite', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h246-'));
    const m = new HarnessMemory(dir);
    m.markDeath({ x: 3, y: 23, z: 55 }, 'overworld');
    m.markDeath({ x: 3, y: 23, z: 52 }, 'overworld');   // same lake, 3 blocks apart
    assert.deepEqual(m.deathTrust({ x: 3, y: 23, z: 55 }, 'overworld'), { n: 2, fails: 0 });
    assert.equal(m.deathTrust({ x: 100, y: 23, z: 55 }, 'overworld'), null);   // >24 manhattan = different ground
    m.markRecoverFail({ x: 3, y: 23, z: 55 }, 'overworld');
    m.markRecoverFail({ x: 4, y: 23, z: 55 }, 'overworld');
    assert.deepEqual(m.deathTrust({ x: 3, y: 23, z: 55 }, 'overworld'), { n: 2, fails: 2 });
    m.save();
    const m2 = new HarnessMemory(dir);                    // persists across restarts
    assert.deepEqual(m2.deathTrust({ x: 3, y: 23, z: 55 }, 'overworld'), { n: 2, fails: 2 });
    for (let i = 0; i < 20; i++) m2.markDeath({ x: 500 + i * 100, y: 10, z: 10 }, 'overworld');
    assert.ok(m2.data.deathSpots.length <= 8, 'death-spot memory must stay bounded (hint with decay, not a ban)');
});

test('fix246 R2: the recover option is not offered into a kill zone but is offered for a fresh death spot', () => {
    const h = { mem: {} };   // no learned stats
    const state = (trust) => st({ gold_ingot: 2 }, {
        dim: 'overworld', time: 6000,
        pos: { x: 3, y: 23, z: 55, distanceTo() { return 40; } },
        death: { ago: 60, pos: { x: 3, y: 24, z: 55 }, dim: 'overworld', dist: 40, lava: false, lost: { iron_pickaxe: 1 }, dropsLikely: true, trust: trust },
    });
    const opts = buildOptions(h, state(null), null, { stepLabel, stepTarget });
    assert.ok(opts.some(o => /recover items at death point/.test(o.label)), 'fresh death point: recovery must stay offered');
    const killed = buildOptions(h, state({ n: 2, fails: 0 }), null, { stepLabel, stepTarget });
    assert.ok(!killed.some(o => /recover/.test(o.label)), 'spot that killed us twice: walk-back must NOT be offered');
    const empty = buildOptions(h, state({ n: 1, fails: 2 }), null, { stepLabel, stepTarget });
    assert.ok(!empty.some(o => /recover/.test(o.label)), 'spot where recoveries kept failing: must NOT be re-offered');
});

test('fix246 R2: the prompt death line names the kill zone instead of nudging the bot back into it', () => {
    const trust = { n: 2, fails: 2 };
    const line = deathLine({ ago: 120, pos: { x: 3, y: 23, z: 55 }, dim: 'overworld', dist: 40, lava: false, lost: { iron_pickaxe: 1 }, dropsLikely: true, trust });
    assert.match(line, /THIS SPOT KILLED YOU 2x/);
    assert.match(line, /do NOT walk back/);
    const plain = deathLine({ ago: 120, pos: { x: 3, y: 23, z: 55 }, dim: 'overworld', dist: 40, lava: false, lost: { iron_pickaxe: 1 }, dropsLikely: true });
    assert.match(plain, /LAST DEATH/);
    assert.ok(!/do NOT walk back/.test(plain), 'a fresh death spot must not be flagged as a kill zone');
});
