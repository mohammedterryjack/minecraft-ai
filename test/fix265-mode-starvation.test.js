import test from 'node:test';
import assert from 'node:assert/strict';
import {
    execute,
    isSuppressed,
    NO_PROGRESS_LIMIT,
} from '../src/agent/modes.js';

// fix265: exercise execute() end-to-end with a mock agent so we can assert that a mode run
// which is INTERRUPTED by another mode is still judged for progress. This is the root cause
// of the live abh:void lock: self_defense was interrupted by unstuck every ~20s and was never
// judged, so it never accumulated fruitlessCount and never got suppressed, starving the
// harness's decided action (leaveDim) forever.
//
// No bot.nearestEntity on the mock → snapshotState degrades to position + health only, which
// is enough to drive madeProgress(). The target-health progress branch is already covered by
// fix261's judgeFruitless tests.

// A position object with the clone()/distanceTo() surface that snapshotState() relies on.
// clone() must return the CURRENT coordinates (like the real bot's position.clone()), so that
// mutations made during the run are visible to the "after" snapshot.
const posObj = (x, y, z) => ({
    x, y, z,
    clone() { return posObj(this.x, this.y, this.z); },
    distanceTo(p) { return Math.hypot(this.x - p.x, this.y - p.y, this.z - p.z); },
});

// A minimal bot: position + health.
const makeBot = (x, y, z, health) => ({
    health,
    entity: { position: posObj(x, y, z) },
    entities: [],
});

// A minimal agent: self_prompter off, no current action (so the reprompt branch is skipped),
// and runAction that runs the mode func and returns the given code_return.
const makeAgent = (bot, codeReturn) => ({
    self_prompter: { isActive: () => false, stopLoop: () => {} },
    actions: {
        currentActionLabel: null,
        resume_func: null,
        runAction: async (label, fn) => { await fn(); return codeReturn; },
    },
    bot,
});

// The exact live shape: the mode ran, made zero progress, and was interrupted by unstuck.
const interruptedNoProgress = () => ({ message: 'interrupted', interrupted: true, status: 'success' });

// fix265 core: an interrupted no-progress run must still accumulate fruitlessCount and, after
// NO_PROGRESS_LIMIT such runs, suppress the mode so the harness gets a turn.
test('fix265: interrupted no-progress runs are judged and suppress the mode (root cause)', async () => {
    const mode = { name: 'self_defense', fruitlessCount: 0 };
    const bot = makeBot(0, 32, 2, 20);
    const agent = makeAgent(bot, interruptedNoProgress());
    for (let i = 1; i < NO_PROGRESS_LIMIT; i++) {
        await execute(mode, agent, async () => {});
        assert.equal(mode.fruitlessCount, i, `interrupted no-progress run ${i} must be counted fruitless`);
        assert.equal(isSuppressed(mode), false, `run ${i} must not suppress before the limit`);
    }
    await execute(mode, agent, async () => {});
    assert.equal(mode.fruitlessCount, 0, 'counter resets on suppression');
    assert.ok(isSuppressed(mode), 'after 3 interrupted no-progress runs the mode must be suppressed');
});

// fix265: an interrupted run that DID move the bot is progress and must not be counted fruitless.
test('fix265: interrupted run with movement is progress and resets the counter', async () => {
    const mode = { name: 'self_defense', fruitlessCount: NO_PROGRESS_LIMIT - 1 };
    const bot = makeBot(10, 64, 10, 20);
    const agent = makeAgent(bot, interruptedNoProgress());
    await execute(mode, agent, async () => {
        bot.entity.position.x = 12; // moved 2 blocks during the run (real progress)
    });
    assert.equal(mode.fruitlessCount, 0, 'movement during the run is progress even if interrupted');
    assert.equal(isSuppressed(mode), false, 'a progress run must not suppress');
});

// fix265: an interrupted run in which the bot's health changed (took damage) is progress.
test('fix265: interrupted run with a health change is progress (not fruitless)', async () => {
    const mode = { name: 'self_defense', fruitlessCount: NO_PROGRESS_LIMIT - 1 };
    const bot = makeBot(10, 64, 10, 20);
    const agent = makeAgent(bot, interruptedNoProgress());
    await execute(mode, agent, async () => {
        bot.health = 15; // bot took damage during the run (state changed)
    });
    assert.equal(mode.fruitlessCount, 0, 'a health change during the run is progress even if interrupted');
    assert.equal(isSuppressed(mode), false, 'a progress run must not suppress');
});

// fix265: a run that completes normally (not interrupted) must still be judged exactly as
// before — a no-progress completion is fruitless. Guards against the fix regressing the
// original fix261 path.
test('fix265: non-interrupted no-progress run is still judged fruitless (no regression)', async () => {
    const mode = { name: 'unstuck', fruitlessCount: 0 };
    const bot = makeBot(0, 32, 2, 20);
    const agent = makeAgent(bot, { message: 'done', interrupted: false, status: 'success' });
    for (let i = 1; i <= NO_PROGRESS_LIMIT; i++) {
        await execute(mode, agent, async () => {});
        assert.equal(mode.fruitlessCount, i === NO_PROGRESS_LIMIT ? 0 : i, `completion run ${i} judged as before`);
    }
    assert.ok(isSuppressed(mode), 'non-interrupted no-progress runs still suppress');
});
