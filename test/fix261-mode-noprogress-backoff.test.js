import test from 'node:test';
import assert from 'node:assert/strict';
import {
    NO_PROGRESS_LIMIT,
    NO_PROGRESS_SUPPRESS_MS,
    NO_PROGRESS_EPSILON,
    madeProgress,
    judgeFruitless,
    isSuppressed,
    snapshotState,
} from '../src/agent/modes.js';

// Helper: build a state snapshot the way snapshotState() does, so we can drive the
// judge helpers with hand-crafted before/after pairs (no live bot needed).
const snap = (pos, health, targetHealth = null) => ({
    pos: pos ? { x: pos[0], y: pos[1], z: pos[2], clone() { return this.clone && this; }, distanceTo(p) {
        const dx = this.x - p.x, dy = this.y - p.y, dz = this.z - p.z;
        return Math.sqrt(dx * dx + dy * dy + dz * dz);
    } } : null,
    health,
    targetHealth,
});

// A snapshot where nothing changed: no move, bot health identical, no target health change.
const noChange = () => ({ pos: { x: 10, y: 64, z: 10, clone() { return this; }, distanceTo(p) { return Math.hypot(this.x - p.x, this.y - p.y, this.z - p.z); } }, health: 20, targetHealth: null });

// fix261 core: judgeFruitless must count fruitless runs and suppress after NO_PROGRESS_LIMIT.
test('fix261: N consecutive fruitless runs suppress the mode (backoff)', () => {
    const mode = { name: 'self_defense', fruitlessCount: 0 };
    for (let i = 1; i < NO_PROGRESS_LIMIT; i++) {
        const r = judgeFruitless(mode, noChange(), noChange());
        assert.equal(r.fruitless, true, `run ${i} should be judged fruitless`);
        assert.equal(r.suppressed, false, `run ${i} must not suppress before the limit`);
    }
    const last = judgeFruitless(mode, noChange(), noChange());
    assert.equal(last.fruitless, true, 'the limit-th run is fruitless');
    assert.equal(last.suppressed, true, `the ${NO_PROGRESS_LIMIT}th fruitless run must suppress the mode`);
    assert.ok(isSuppressed(mode), 'right after triggering, the mode is inside the suppression window');
    assert.equal(mode.fruitlessCount, 0, 'the counter resets on suppression so the mode gets a fresh chance later');
});

// fix261: a run that moved the bot, or changed bot/target health, is NOT fruitless → counter resets.
test('fix261: real combat (damage dealt/taken) or movement counts as progress and resets the counter', () => {
    const mode = { name: 'self_defense', fruitlessCount: 0 };
    // two fruitless runs first to raise the counter
    judgeFruitless(mode, noChange(), noChange());
    judgeFruitless(mode, noChange(), noChange());
    // a run that dealt damage to the target (target health dropped) — real combat, must NOT be counted
    const before = { pos: { x: 10, y: 64, z: 10, clone() { return this; }, distanceTo(p) { return Math.hypot(this.x - p.x, this.y - p.y, this.z - p.z); } }, health: 20, targetHealth: 20 };
    const afterDamage = { pos: { x: 10.1, y: 64, z: 10, clone() { return this; }, distanceTo(p) { return Math.hypot(this.x - p.x, this.y - p.y, this.z - p.z); } }, health: 20, targetHealth: 12 };
    const r = judgeFruitless(mode, before, afterDamage);
    assert.equal(r.fruitless, false, 'dealing damage is progress, not a fruitless run');
    assert.equal(mode.fruitlessCount, 0, 'a progress run must reset the fruitless counter to 0');
});

// fix261: the harness is starved only when modes run forever; once suppressed they must stop
// being consulted, and after the window they come back.
test('fix261: isSuppressed gates the mode until the window passes, then releases it', () => {
    const mode = { name: 'unstuck', fruitlessCount: 0 };
    assert.equal(isSuppressed(mode), false, 'a fresh mode is not suppressed');
    // drive to suppression
    for (let i = 0; i < NO_PROGRESS_LIMIT; i++) judgeFruitless(mode, noChange(), noChange());
    assert.ok(isSuppressed(mode), 'after the limit the mode is suppressed (update loop skips it)');
    // advance time past the window without mutating Date.now globally
    mode.suppressedUntil = Date.now() - 1;
    assert.equal(isSuppressed(mode), false, 'after the suppression window the mode is consultable again');
});

// fix261: snapshotState must tolerate a null bot.entity (bot dead/respawning) without throwing.
test('fix261: snapshotState tolerates a missing bot.entity (returns null pos, no crash)', () => {
    const s = snapshotState({ health: 20, entity: null, entities: [], nearestEntity() { return null; } });
    assert.equal(s.pos, null, 'pos must be null when bot.entity is missing');
    assert.equal(s.health, 20);
    assert.equal(s.targetHealth, null, 'no nearby hostile -> null target health');
});

// Sanity: epsilon guard treats sub-epsilon drift as "no movement".
test('fix261: movement below NO_PROGRESS_EPSILON is treated as no-progress', () => {
    const base = noChange();
    const tinyMove = { pos: { x: 10 + NO_PROGRESS_EPSILON / 10, y: 64, z: 10, clone() { return this; }, distanceTo(p) { return Math.hypot(this.x - p.x, this.y - p.y, this.z - p.z); } }, health: 20, targetHealth: null };
    assert.equal(madeProgress(base, tinyMove), false, 'sub-epsilon drift is not progress');
    const realMove = { pos: { x: 10 + NO_PROGRESS_EPSILON * 4, y: 64, z: 10, clone() { return this; }, distanceTo(p) { return Math.hypot(this.x - p.x, this.y - p.y, this.z - p.z); } }, health: 20, targetHealth: null };
    assert.equal(madeProgress(base, realMove), true, 'movement beyond epsilon IS progress');
});

// Guard against a wrong window length constant creeping in (the whole point is a ~60s gap).
test('fix261: suppression window is ~60s', () => {
    assert.equal(NO_PROGRESS_SUPPRESS_MS, 60000, 'suppression window should be 60s');
});
