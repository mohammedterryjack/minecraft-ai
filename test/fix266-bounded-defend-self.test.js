/**
 * fix266 (live icefox2000, 22 Dec): self_defense stalled 76m / 63m / 176m / 23m because
 * skills.defendSelf had no absolute wall-clock bound and its interrupt (interrupt_code) was
 * only checked after an unbounded pathfinder.goto await. An unresolvable goal (e.g. an inverted
 * "stay 2 blocks away" goal while a mob keeps hugging the bot) held the event loop until the
 * mob or the bot died.
 *
 * Fix (skills.js): defendSelf is bounded by an absolute deadline; every goto is raced against a
 * bounded timer + interrupt poll and cancels the pathfinder (setGoal(null)) on timeout/interrupt;
 * interrupt_code/deadline are checked at the top AND bottom of the loop so an interrupt ends the
 * mode within seconds. This test drives the "goto never resolves" case and verifies the mode
 * still returns within the bound, with the pathfinder stopped.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { EventEmitter } from 'node:events';
import Registry from 'prismarine-registry';
import Vec3 from 'vec3';
import { defendSelf } from '../src/agent/library/skills.js';

const registry = Registry('1.20.4');

function mkBot({ gotoNeverResolves = true }) {
    let pendingReject = null;
    const bot = Object.assign(new EventEmitter(), {
        registry,
        health: 20,
        food: 20,
        lastDamageTime: Date.now() - 60000, // old damage -> no disengage
        lastDamageTaken: 1,
        interrupt_code: false,
        entity: { position: new Vec3(0, 64, 0) },
        entities: { '7': { name: 'zombie', type: 'mob', position: new Vec3(6, 64, 0), id: 7n, alive: true } },
        modes: { pause() {}, isOn: () => false },
        nearestEntity(pred) {
            let best = null, bestD = Infinity;
            for (const e of Object.values(bot.entities)) {
                const d = bot.entity.position.distanceTo(e.position);
                if (pred(e) && d < bestD) { best = e; bestD = d; }
            }
            return best;
        },
        inventory: { items: () => [] },
        chat() {},
        on() {},
        setControlState() {},
        async lookAt() {},
        async waitForTicks(n) { for (let t = 0; t < n; t++) await Promise.resolve(); },
        pathfinder: {
            setGoalCalls: [],
            setMovements() {},
            stop() {},
            isMoving() { return false; },
            isMining() { return false; },
            isBuilding() { return false; },
            async getPathTo() { return { status: 'success' }; },
            setGoal(goal) {
                bot.pathfinder.setGoalCalls.push(goal);
                if (goal === null && pendingReject) pendingReject(new Error('GoalChanged'));
            },
            async goto(goal) {
                if (gotoNeverResolves) {
                    return new Promise((resolve, reject) => { pendingReject = reject; });
                }
                bot.entity.position.set(goal.x, goal.y, goal.z);
            },
        },
        pvp: { attacked: [], attack(e) { bot.pvp.attacked.push(e.name); }, stop() { bot.pvp.attacked.push('stop'); } },
    });
    bot.on('error', () => {});
    return bot;
}

async function race(promise, ms) {
    const start = Date.now();
    const result = await Promise.race([
        promise,
        new Promise((resolve) => setTimeout(() => resolve({ __timeout: true }), ms)),
    ]);
    return { result, elapsed: Date.now() - start, timedOut: !!result && result.__timeout === true };
}

describe('fix266 bounded defendSelf', () => {
    it('interrupt ends the mode within the bound when the goto never resolves', async () => {
        const bot = mkBot({ gotoNeverResolves: true });
        // Simulate another mode interrupting self_defense after 100ms.
        setTimeout(() => { bot.interrupt_code = true; }, 100);
        const { result, elapsed, timedOut } = await race(defendSelf(bot, 8, 60000), 3000);
        assert.strictEqual(timedOut, false, `defendSelf should return within 3s, took ${elapsed}ms`);
        assert.strictEqual(result, false, 'interrupted defense should return false');
        assert.ok(bot.pathfinder.setGoalCalls.includes(null), 'pathfinder must be stopped (setGoal(null))');
        assert.ok(elapsed < 3000, `elapsed ${elapsed}ms should be well under the 60s bound`);
    });

    it('unresolvable goto with no interrupt returns at the absolute deadline', async () => {
        const bot = mkBot({ gotoNeverResolves: true });
        const { result, elapsed, timedOut } = await race(defendSelf(bot, 8, 1000), 5000);
        assert.strictEqual(timedOut, false, `defendSelf should return within 5s, took ${elapsed}ms`);
        assert.strictEqual(result, false, 'deadline defense should return false');
        assert.ok(bot.pathfinder.setGoalCalls.includes(null), 'pathfinder must be stopped (setGoal(null))');
        assert.ok(elapsed < 5000, `elapsed ${elapsed}ms should be near the 1000ms bound, not hung`);
    });
});
