import test from 'node:test';
import assert from 'node:assert/strict';
import { verify, classify } from '../src/harness/verify.js';

// fix258: a failed tossJunk (removal) verdict must be judged on the inventory change and classified
// on the action's OWN output only. The walk-away's "Path not found" is a side effect — it must not be
// misread as NO_TARGET.
//
// Root cause: actTossJunk returned right after bot.toss() resolved, but the inventory update arrives on a
// later server event, so the harness "after" snapshot was stale. The inventory check then read gain === 0,
// fell through to classify() on the FULL output (which includes the walk-away), and "Path not found" was
// classified as NO_TARGET.

const st = (inv, extra = {}) => ({ inv, food: 20, sees: () => false, stationNear: () => false, ...extra });

test('fix258: the classifier vulnerability — a walk-away line alone is read as NO_TARGET', () => {
    // Documents why the old code misclassified: the full output (with the walk-away) matches NO_TARGET.
    const fullOutput = 'discard dirt:false; walked away true\nAction output:\nPath not found\nFAILED: navigation cancelled';
    assert.equal(classify(fullOutput), 'NO_TARGET');
});

test('fix258: a failed tossJunk with a stale snapshot is classified on ownOutput, not the walk-away', () => {
    const step = { action: 'tossJunk', item: 'dirt', count: 40 };
    // Stale after-snapshot: inventory did not change (removal not yet reflected).
    const before = st({ dirt: 40 });
    const after = st({ dirt: 40 });
    const fullOutput = 'discard dirt:false; walked away true\nAction output:\nPath not found\nFAILED: navigation cancelled';
    const ownOutput = 'You do not have any dirt to discard.';
    const r = verify(step, before, after, { output: fullOutput, ownOutput });
    assert.equal(r.verdict, 'FALSE');
    // The walk-away's "Path not found" must NOT be misread as NO_TARGET.
    assert.notEqual(r.failure, 'NO_TARGET');
    // It must be classified purely on the action's own output.
    assert.equal(r.failure, classify(ownOutput));
    assert.equal(r.failure, 'NO_EFFECT');
});

test('fix258: a successful tossJunk (inventory decreased) is TRUE even when the walk-away output is noisy', () => {
    const step = { action: 'tossJunk', item: 'dirt', count: 30 };
    const before = st({ dirt: 40 });
    const after = st({ dirt: 10 });
    const r = verify(step, before, after, {
        output: 'discard dirt:true; walked away true\nAction output:\nPath not found\nFAILED: navigation cancelled',
        ownOutput: 'Discarded 30 dirt.',
    });
    assert.equal(r.verdict, 'TRUE');
    assert.equal(r.failure, null);
});

test('fix258: multi-item tossJunk requires every item to decrease; a failure classifies on ownOutput', () => {
    const step = { action: 'tossJunk', items: [{ item: 'dirt', count: 10 }, { item: 'cobblestone', count: 10 }] };
    const before = st({ dirt: 40, cobblestone: 40 });
    const after = st({ dirt: 30, cobblestone: 40 }); // cobblestone did not decrease
    const r = verify(step, before, after, {
        output: 'discard dirt:true cobblestone:false; walked away true\nAction output:\nPath not found',
        ownOutput: 'Discarded 10 dirt.',
    });
    assert.equal(r.verdict, 'FALSE');
    assert.notEqual(r.failure, 'NO_TARGET');
    assert.equal(r.failure, classify('Discarded 10 dirt.'));
});

test('fix258: without ownOutput (legacy actions) verify still classifies on the full output', () => {
    const step = { action: 'tossJunk', item: 'dirt', count: 40 };
    const before = st({ dirt: 40 });
    const after = st({ dirt: 40 });
    const fullOutput = 'discard dirt:false; walked away true\nAction output:\nPath not found';
    const r = verify(step, before, after, { output: fullOutput });
    // No ownOutput -> falls back to the full output (unchanged behavior for other actions).
    assert.equal(r.failure, classify(fullOutput));
    assert.equal(r.failure, 'NO_TARGET');
});
