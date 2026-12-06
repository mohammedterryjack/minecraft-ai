/**
 * fix57: settings_spec.json must JSON.parse the way mindserver.js loads it.
 *
 * Root cause: PR #44 removed check_timeout_interval_ms / event_loop_stall_poll_interval_ms /
 * world_scan_stall_warn_distance from settings_spec.json but left a trailing comma before the
 * final `}`, so mindserver.js:20 JSON.parse threw at startup and icefox crash-looped.
 * No prior test loaded this file, so npm test stayed green.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { performance } from 'node:perf_hooks';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import settings from '../settings.js';
import { wrapBotForApiTiming, setBotApiDurationStore, _clearBotApiDurationStoreForTest } from '../src/utils/bot_api_timing.js';

const REMOVED_KEYS = [
    'check_timeout_interval_ms',
    'event_loop_stall_poll_interval_ms',
    'world_scan_stall_warn_distance',
];

/** Same path resolution mindserver.js uses (dirname of mindserver.js + public/settings_spec.json). */
function loadSettingsSpecLikeMindserver() {
    const mindserverDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/mindcraft');
    return JSON.parse(readFileSync(path.join(mindserverDir, 'public/settings_spec.json'), 'utf8'));
}

function runtimeType(v) {
    if (v === null) return 'null';
    if (Array.isArray(v)) return 'array';
    return typeof v;
}

describe('fix57: settings_spec.json (mindserver load path)', () => {
    it('JSON.parse succeeds (no trailing comma)', () => {
        const settings_spec = loadSettingsSpecLikeMindserver();
        assert.equal(typeof settings_spec, 'object');
        assert.ok(settings_spec !== null);
        assert.ok('spawn_timeout' in settings_spec);
    });

    it('every settings.js key that appears in the spec has a matching runtime type', () => {
        const settings_spec = loadSettingsSpecLikeMindserver();
        const mismatches = [];
        for (const key of Object.keys(settings)) {
            if (!(key in settings_spec)) continue;
            const want = settings_spec[key].type;
            const got = runtimeType(settings[key]);
            // Spec type "object" allows null (task/profile defaults); otherwise types must match.
            if (want === 'object' && (got === 'object' || got === 'null')) continue;
            if (got !== want) {
                mismatches.push(`${key}: settings.js is ${got}, spec type is ${want}`);
            }
        }
        assert.deepStrictEqual(mismatches, []);
    });

    it('removed stall-setting keys appear in neither settings.js nor the spec', () => {
        const settings_spec = loadSettingsSpecLikeMindserver();
        for (const key of REMOVED_KEYS) {
            assert.ok(!(key in settings), `settings.js must not define ${key}`);
            assert.ok(!(key in settings_spec), `settings_spec.json must not define ${key}`);
        }
    });
});

describe('fix57: bot_api_timing logs only past the recorded durations of that method (fix245 A: monotonic clock, instrumentation never throws)', () => {
    // fix245 A: elapsed time is measured with perf_hooks performance.now (monotonic), and the
    // wrapper must never throw into the wrapped call (the live crash was an instrumentation throw
    // escaping into pathfinder A*). These cases drive the SAME clock object the wrapper reads.
    const withClock = (reads, fn) => {
        const real = performance.now;
        const seq = reads.slice();
        performance.now = () => (seq.length ? seq.shift() : real());
        try { return fn(); } finally { performance.now = real; }
    };
    it('rejects a non-object store, and a missing store degrades to a warn instead of killing the call', () => {
        assert.throws(() => setBotApiDurationStore(null), /duration store must be an object/);
        assert.throws(() => setBotApiDurationStore([]), /duration store must be an object/);
        _clearBotApiDurationStoreForTest();
        const bot = { blockAt() { return null; } };
        const timed = wrapBotForApiTiming(bot);
        const warns = [];
        const warn = console.warn;
        console.warn = (...a) => warns.push(a.map(String).join(' '));
        let result;
        try { result = timed.blockAt(); } finally { console.warn = warn; }
        assert.strictEqual(result, null, 'the call itself must still answer');
        assert.equal(warns.length, 1, 'the instrumentation failure is loud exactly once');
        assert.match(warns[0], /\[bot-api\] timing instrumentation failed/);
    });

    it('the first call is recorded and does not log, and a later call within that maximum does not log', () => {
        const store = {};
        setBotApiDurationStore(store);
        const logs = [];
        const orig = console.log;
        console.log = (...a) => logs.push(a.map(String).join(' '));
        const bot = { blockAt() { return null; } };
        try {
            const timed = wrapBotForApiTiming(bot);
            withClock([0, 4, 10, 14], () => {
                timed.blockAt(); // 4 ms, first call of blockAt: recorded, no log (fix148)
                timed.blockAt(); // 4 ms again: not past the recorded maximum -> no log
            });
        } finally {
            console.log = orig;
        }
        assert.deepStrictEqual(logs.filter((l) => l.includes('[bot-api]')), []);
        assert.strictEqual(store.blockAt.n, 2);
        assert.strictEqual(store.blockAt.max, 4);
    });

    it('a call longer than every recorded call of that method logs the recorded maximum', () => {
        const store = {};
        setBotApiDurationStore(store);
        const logs = [];
        const orig = console.log;
        console.log = (...a) => logs.push(a.map(String).join(' '));
        const bot = { blockAt() { return null; } };
        try {
            const timed = wrapBotForApiTiming(bot);
            withClock([0, 4, 10, 19], () => {
                timed.blockAt(); // 4 ms recorded
                timed.blockAt(); // 9 ms: past the recorded 4 ms
            });
        } finally {
            console.log = orig;
        }
        const apiLogs = logs.filter((l) => l.includes('[bot-api]'));
        assert.equal(apiLogs.length, 1);
        assert.match(apiLogs[0], /blockAt 9ms exceeds the longest recorded blockAt call \(4ms across 1 call/);
        assert.doesNotMatch(apiLogs[0], /keep-alive|30000/);
    });
});
