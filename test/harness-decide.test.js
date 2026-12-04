import test from 'node:test';
import assert from 'node:assert/strict';
import { parseChoice, decide } from '../src/harness/decide.js';

const opts = [{ id: 1, label: 'craft 1 stick', hint: true, p: 0.5, effect: 'x' }, { id: 2, label: 'relocate 120', p: 0.5, effect: 'y' }];

test('decide: strict JSON parsing against the legal set', () => {
    assert.equal(parseChoice('{"id": 2, "reason": "explore"}', opts).option.id, 2);
    assert.equal(parseChoice('<think>hmm {"id":1}</think> {"id": 1, "reason": "plan"}', opts).option.id, 1);
    assert.ok(parseChoice('{"id": 3}', opts).error);
    const cut = parseChoice('{"id": 2, "reason": "Water is 2m away; retry fill bucket (p=0.20) to generate mo', opts);
    assert.equal(cut.option.id, 2); assert.match(cut.reason, /Water is 2m away/);
    assert.ok(parseChoice('{"id": 7, "reason": "cut', opts).error);
    assert.ok(parseChoice('take 2', opts).error);
    assert.ok(parseChoice('{"id": "two"}', opts).error);
});

test('decide: model errors fall back to the hint and never throw', async () => {
    const h = { mem: { data: { notes: [] } } };
    const st = { inv: {}, pos: { x: 0, y: 64, z: 0 }, time: 0, dim: 'overworld', blocks: new Map(), ents: new Map(), specialDone: () => false, everDone: () => false, stationNear: () => false };
    const r = await decide({ sendRequest: async () => { throw new Error('ECONNREFUSED'); } }, h, st, opts, {});
    assert.equal(r.by, 'fallback'); assert.equal(r.option.id, 1);
    const r2 = await decide({ sendRequest: async () => '{"id": 2, "reason": "explore"}' }, h, st, opts, {});
    assert.equal(r2.by, 'llm'); assert.equal(r2.option.id, 2); assert.equal(r2.reason, 'explore');
});

test('fix235: options that failed recently near here are flagged with the reason', async () => {
    const { lastFailNote } = await import('../src/harness/decide.js');
    const recent = [{ label: 'pour water on lava for 1 obsidian', verdict: 'FALSE', t: Date.now(), detail: 'NO_TARGET: no open lava source within 5' }];
    assert.match(lastFailNote({ label: 'pour water on lava for 1 obsidian' }, recent, {}), /FAILED 1x.*no open lava/);
    assert.equal(lastFailNote({ label: 'relocate 120 blocks (explore)' }, recent, {}), '');
    assert.equal(lastFailNote({ label: 'pour water on lava for 1 obsidian' }, [{ ...recent[0], t: Date.now() - 11 * 60000 }], {}), '');
});

test('fix237: death info lists what was lost from the last inventory seen alive; prompt says it; recover offered while drops last', async () => {
    const { deathInfo } = await import('../src/harness/harness.js');
    const { deathLine, buildOptions } = await import('../src/harness/decide.js');
    const now = Date.now();
    const d = { t: now - 60000, pos: { x: 10, y: 64, z: 10 }, dim: 'overworld', inv: { diamond_pickaxe: 1, cobblestone: 40, obsidian: 9 }, lava: false };
    const st = { inv: { obsidian: 9 }, pos: { x: 20, y: 64, z: 10 }, dim: 'overworld' };
    const dt = deathInfo(d, st, now);
    assert.deepEqual(dt.lost, { diamond_pickaxe: 1, cobblestone: 40 });
    assert.equal(dt.dist, 10); assert.equal(dt.dropsLikely, true);
    assert.match(deathLine(dt), /lost: diamond_pickaxe 1, cobblestone 40/);
    assert.equal(deathInfo({ ...d, lava: true }, st, now).dropsLikely, false);
    assert.equal(deathInfo({ ...d, t: now - 20 * 60000 }, st, now), null);
    const h = { planner: () => ({ plan: () => ({ ok: false, steps: [] }) }), mem: { successRate: () => 0.5 }, parked: () => false };
    const { stepLabel } = await import("../src/harness/harness.js"); const opts = buildOptions(h, { ...st, death: dt, blocks: new Map(), specialDone: () => false, stationNear: () => false, everDone: () => false }, null, { stepLabel, stepTarget: (s) => s.item || s.target });
    assert.ok(opts.some(o => o.step && o.step.action === 'recover'), JSON.stringify(opts.map(o => o.label)));
});
