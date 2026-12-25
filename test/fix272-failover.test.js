/**
 * fix272 (live icefox, 24 Dec 2026): 131 double-model timeouts (Dell :8090 + Bonsai :8081).
 *
 * Root causes:
 *  - GPT custom-URL clients used the SDK defaults (10 min timeout, 2 retries), so a hung
 *    primary never threw inside decide()'s 30 s race and failover never ran;
 *  - while on failover, every call re-probed the hung primary first, so each decision
 *    paid primary timeout + failover timeout;
 *  - the degraded probe wait (5 s) was shorter than a bounded client timeout, so even a
 *    healthy fallback could not answer before the decision fell back.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FailoverModel, PRIMARY_COOLDOWN_MS } from '../src/models/failover.js';
import { LLM_PROBE_MS, LLM_TIMEOUT_MS } from '../src/harness/decide.js';

if (process.env.OPENAI_API_KEY === undefined || process.env.OPENAI_API_KEY.length === 0) {
    process.env.OPENAI_API_KEY = 'test-key';
}
const { GPT } = await import('../src/models/gpt.js');

function fake(name, url, impl) {
    return {
        model_name: name,
        url,
        calls: 0,
        async sendRequest() {
            this.calls += 1;
            return impl();
        },
    };
}

function codeError(code) {
    return Object.assign(new Error(code), { code });
}

describe('fix272: GPT custom URL is bounded so failover can run', () => {
    it('sets a 12 s timeout and disables retries on a custom URL', () => {
        const gpt = new GPT('local-model', 'http://127.0.0.1:8090/v1', {});
        assert.equal(gpt.openai.timeout, 12000);
        assert.equal(gpt.openai.maxRetries, 0);
    });
    it('honours params.timeout_s and does not leak it as a request field', () => {
        const gpt = new GPT('local-model', 'http://127.0.0.1:8090/v1', { timeout_s: 8, chat_template_kwargs: { enable_thinking: false } });
        assert.equal(gpt.openai.timeout, 8000);
        assert.equal(gpt.params.timeout_s, 8);
    });
});

describe('fix272: circuit breaker keeps using the healthy fallback', () => {
    it('does not probe the primary again while the cooldown is active', async () => {
        const primary = fake('primary', 'http://primary.example/v1', () => { throw codeError('ETIMEDOUT'); });
        const failover = fake('failover', 'http://failover.example/v1', () => 'from-failover');
        const model = new FailoverModel(primary, failover);
        const first = await model.sendRequest([], 'sys');
        assert.equal(first, 'from-failover');
        assert.equal(primary.calls, 1);
        assert.equal(failover.calls, 1);
        assert.ok(model.cooldownUntil > Date.now());
        const second = await model.sendRequest([], 'sys');
        assert.equal(second, 'from-failover');
        assert.equal(primary.calls, 1, 'hung primary must not be probed during cooldown');
        assert.equal(failover.calls, 2);
    });

    it('probes the primary after the cooldown and recovers', async () => {
        let down = true;
        const primary = fake('primary', 'http://primary.example/v1', () => {
            if (down) throw codeError('ECONNREFUSED');
            return 'from-primary';
        });
        const failover = fake('failover', 'http://failover.example/v1', () => 'from-failover');
        const model = new FailoverModel(primary, failover, 20);
        await model.sendRequest([], 'sys');
        down = false;
        await new Promise(r => setTimeout(r, 30));
        const recovered = await model.sendRequest([], 'sys');
        assert.equal(recovered, 'from-primary');
        assert.equal(model.onFailover, false);
        assert.equal(failover.calls, 1);
    });

    it('PRIMARY_COOLDOWN_MS is a positive circuit-open window', () => {
        assert.ok(PRIMARY_COOLDOWN_MS >= 15000);
    });
});

describe('fix272: decision probe wait covers a bounded client timeout', () => {
    it('LLM_PROBE_MS is long enough for the 12 s custom-URL timeout', () => {
        assert.ok(LLM_PROBE_MS >= 12000, `probe ${LLM_PROBE_MS} must cover the 12 s client timeout`);
        assert.ok(LLM_PROBE_MS < LLM_TIMEOUT_MS, 'probe wait stays inside the normal decision budget');
    });
});
