// fix279: dead-zone escape — pending remedy not lost to the cooldown, not parked by the stall parker.
// These exercise the two inline branches in Harness.step() via the small exported helpers they call,
// so the tests pin the real decision logic (not a copy) without driving the full step() loop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { remedyShouldRun, stallShouldPark } from '../src/harness/harness.js';

test('fix279: pending remedy is kept when the cooldown skips the step', () => {
    // Cooldown active (fresh remedyLast) + a completed escape -> the step is skipped, so the pending
    // remedy must be kept for the next step instead of being silently dropped.
    assert.equal(remedyShouldRun({ completed: true }, Date.now()), false, 'completed escape within cooldown is skipped');
    assert.equal(remedyShouldRun({ completed: true }, Date.now() - 1000), false, 'completed escape just after cooldown is skipped');

    // An incomplete escape always chains, so the escape never stalls mid-way while the cooldown runs.
    assert.equal(remedyShouldRun({ completed: false }, Date.now()), true, 'incomplete escape chains immediately');

    // Once the cooldown clears, the completed escape runs again (and is consumed).
    assert.equal(remedyShouldRun({ completed: true }, Date.now() - 5 * 60 * 1000 - 1), true, 'completed escape runs once the cooldown clears');
    assert.equal(remedyShouldRun(null, null), true, 'no prior remedy runs');
});

test('fix279: remedy: goal is not parked by the STALL parker', () => {
    const step = { action: 'relocate' };
    // A dead-zone escape (remedy:*) may legitimately repeat its hops while the bot walks out of the
    // dead zone; parking it would trap the escape, even after the stall threshold is reached.
    assert.equal(stallShouldPark(step, 'remedy:relocate', 4), false, 'remedy: goal is exempt at the stall threshold');
    assert.equal(stallShouldPark(step, 'remedy:relocate', 10), false, 'remedy: goal stays exempt past the threshold');
    assert.equal(stallShouldPark(step, 'remedy:equip', 4), false, 'remedy: equip goal is exempt too');

    // Non-remedy relocate/equip chains still park once they stall (the original loop breaker).
    assert.equal(stallShouldPark(step, 'explore', 4), true, 'non-remedy relocate parks at the threshold');
    assert.equal(stallShouldPark({ action: 'equip' }, 'gear', 4), true, 'non-remedy equip parks at the threshold');
    assert.equal(stallShouldPark(step, 'explore', 3), false, 'below the threshold nothing parks');
    assert.equal(stallShouldPark({ action: 'collect' }, 'explore', 4), false, 'other actions never stall-park');
});
