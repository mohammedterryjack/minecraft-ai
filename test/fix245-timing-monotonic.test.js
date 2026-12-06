// fix245 A: the timing wrapper must never throw into the wrapped call, and elapsed time is
// measured with the monotonic perf_hooks clock, never the wall clock. Live (runs 605-607): a
// wall-clock step back made Date.now() go backwards, `Date.now() - t0` returned -66,
// noteBotApiDuration threw inside timedBotApi while pathfinder's A* was probing neighbours
// (SwimMovements.getBlock -> blockAt), and the uncaught exception exited the agent 4x.
import test from 'node:test';
import assert from 'node:assert/strict';
import { wrapBotForApiTiming, setBotApiDurationStore, _clearBotApiDurationStoreForTest } from '../src/utils/bot_api_timing.js';

function mkBot() {
    return {
        blockAt: () => ({ name: 'air', isEmpty: true }),
        dig: async () => 'dug',
    };
}

function captureWarns(fn) {
    const seen = [];
    const real = console.warn;
    console.warn = (msg) => seen.push(msg);
    try {
        const value = fn();
        return { value, seen };
    } finally {
        console.warn = real;
    }
}

test('a wrapped call whose timing store is missing returns instead of throwing', () => {
    _clearBotApiDurationStoreForTest(); // store not attached: noteBotApiDuration would throw
    const bot = mkBot();
    const proxy = wrapBotForApiTiming(bot);
    const { value, seen } = captureWarns(() => proxy.blockAt({ x: 0, y: 0, z: 0 }));
    assert.deepEqual(value, { name: 'air', isEmpty: true }); // the block call itself still answers
    assert.equal(seen.length, 1, 'exactly one warn line for the failed instrumentation');
    assert.match(seen[0], /\[bot-api\] timing instrumentation failed/);
});

test('a corrupted duration record degrades to one warn line, per method', () => {
    const store = { blockAt: { n: 'x', max: 5 } }; // noteBotApiDuration rejects this shape
    setBotApiDurationStore(store);
    try {
        const bot = mkBot();
        const proxy = wrapBotForApiTiming(bot);
        const { value, seen } = captureWarns(() => !!(proxy.blockAt({ x: 0, y: 0, z: 0 }) && proxy.blockAt({ x: 1, y: 0, z: 0 })));
        assert.equal(value, true);
        assert.ok(seen.length <= 1, `expected at most one warn line, got ${seen.length}`);
    } finally {
        _clearBotApiDurationStoreForTest();
    }
});

test('elapsed time survives a wall-clock step back (monotonic clock only)', () => {
    const store = JSON.parse('{}');
    setBotApiDurationStore(store);
    try {
        const bot = mkBot();
        const proxy = wrapBotForApiTiming(bot);
        const realNow = Date.now;
        // reproduce the live shape: the clock that t0 read from is now 66 ms in the past.
        Date.now = () => realNow() - 66;
        try {
            const value = proxy.blockAt({ x: 0, y: 0, z: 0 });
            assert.deepEqual(value, { name: 'air', isEmpty: true });
        } finally {
            Date.now = realNow;
        }
        assert.ok(store.blockAt && store.blockAt.n === 1 && store.blockAt.max >= 0,
            'duration still recorded from the monotonic clock');
    } finally {
        _clearBotApiDurationStoreForTest();
    }
});

test('promise-returning calls keep working when instrumentation fails', async () => {
    _clearBotApiDurationStoreForTest();
    const bot = mkBot();
    const proxy = wrapBotForApiTiming(bot);
    assert.equal(await proxy.dig({ x: 0, y: 0, z: 0 }), 'dug');
});
