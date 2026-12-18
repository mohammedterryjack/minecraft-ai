import { test } from 'node:test';
import assert from 'node:assert';
import { runWithConcurrency, EMBED_CONCURRENCY } from '../src/utils/concurrency.js';

// fix263: the llama.cpp embed server's accept queue overflows under unbounded concurrency, so the init
// sites (skill_library, examples) cap in-flight embeds. This test pins the helper: the limit is actually
// enforced and results come back in input order.
test('runWithConcurrency enforces the concurrency limit and preserves order', async () => {
    let inFlight = 0, maxInFlight = 0;
    const items = Array.from({ length: 32 }, (_, i) => i);
    const results = await runWithConcurrency(items, 4, async (item, idx) => {
        inFlight++;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise(r => setTimeout(r, 5));
        inFlight--;
        return [idx, item];
    });
    assert.equal(maxInFlight, 4, `expected at most 4 in flight, got ${maxInFlight}`);
    assert.equal(inFlight, 0, 'no in-flight work left behind');
    assert.equal(results.length, items.length);
    for (let i = 0; i < items.length; i++) assert.deepEqual(results[i], [i, items[i]]);
});

test('runWithConcurrency handles empty input and a limit larger than the input', async () => {
    assert.deepEqual(await runWithConcurrency([], 4, async (x) => x), []);
    assert.deepEqual(await runWithConcurrency(['a', 'b'], 10, async (x) => x.toUpperCase()), ['A', 'B']);
});

test('EMBED_CONCURRENCY is a sane in-flight cap', () => {
    assert.equal(typeof EMBED_CONCURRENCY, 'number');
    assert.ok(EMBED_CONCURRENCY >= 1 && EMBED_CONCURRENCY <= 32, `EMBED_CONCURRENCY=${EMBED_CONCURRENCY}`);
});
