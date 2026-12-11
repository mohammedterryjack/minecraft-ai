import test from 'node:test';
import assert from 'node:assert/strict';
import { decide, LLM_PROBE_MS, DEGRADE_AFTER } from '../src/harness/decide.js';

// fix255: a degraded LLM endpoint must fail FAST. Before this fix every decision burned the
// full 120 s timeout (live 9-11 Dec: 295 timeouts in 20k log lines, average decision time
// 17.8 s and climbing) because nothing bounded the wait and nothing backed off.

const opts = [{ id: 1, label: 'craft 1 stick', hint: true, p: 0.5, effect: 'x' }, { id: 2, label: 'relocate 120', p: 0.5, effect: 'y' }];
const st = () => ({ inv: {}, pos: { x: 0, y: 64, z: 0 }, time: 0, dim: 'the_nether', blocks: new Map(), ents: new Map(), specialDone: () => false, everDone: () => false, stationNear: () => false });

const hang = (ms = 60000) => ({ sendRequest: () => new Promise(res => setTimeout(() => res('{"id": 2}'), ms)) });

test('fix255: timeout-class decisions latch the endpoint after DEGRADE_AFTER timeouts', async () => {
    const h = { mem: { data: { notes: [] } } };
    for (let i = 0; i < DEGRADE_AFTER; i++) {
        const r = await decide(hang(30000), h, st(), opts, { timeoutMs: 40 });
        assert.equal(r.by, 'fallback');
        assert.match(r.why, /timeout/);
    }
    assert.equal(h._llmStreak, DEGRADE_AFTER);
    // While latched the decision must not wait for the hang: it returns after at most the
    // probe window — proof it is bounded, not that it burned 120 s or the 30 s full wait.
    const t0 = Date.now();
    const r = await decide(hang(30000), h, st(), opts, { timeoutMs: 40 });
    const waited = Date.now() - t0;
    assert.equal(r.by, 'fallback');
    assert.ok(waited <= LLM_PROBE_MS + 1500, `degraded decision waited ${waited} ms (probe ${LLM_PROBE_MS})`);
    assert.ok(waited >= LLM_PROBE_MS - 100, `degraded decision did not probe (${waited} ms)`);
});

test('fix255: a fast reply clears the degraded latch and full wait returns', async () => {
    const h = { mem: { data: { notes: [] } }, _llmStreak: DEGRADE_AFTER };
    const r = await decide({ sendRequest: async () => '{"id": 2, "reason": "probe ok"}' }, h, st(), opts, { timeoutMs: 1000 });
    assert.equal(r.by, 'llm');
    assert.equal(r.option.id, 2);
    assert.equal(h._llmStreak, 0);
});

test('fix255: an instant bad-JSON reply is not a timeout (streak only counts waits that expired)', async () => {
    const h = { mem: { data: { notes: [] } } };
    const r = await decide({ sendRequest: async () => 'total nonsense' }, h, st(), opts, { timeoutMs: 5000 });
    assert.equal(r.by, 'fallback');
    assert.match(r.why, /invalid/);
});
