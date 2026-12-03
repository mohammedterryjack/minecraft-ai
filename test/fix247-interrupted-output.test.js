// fix247: an interrupted (stalled / mode-cut) run keeps its own log output; interruption is reported separately.
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { ActionManager } from '../src/agent/action_manager.js';

function mgr(interrupt_code, timedout = false) {
    const bot = { interrupt_code, output: 'collectBlock: walking to spruce_log at -26,66,22\n' };
    const m = Object.create(ActionManager.prototype);
    m.agent = { bot };
    m.timedout = timedout;
    return { m, bot };
}
describe('fix247: getBotOutputSummary', () => {
    for (const [label, ic, to] of [['interrupted', true, false], ['timed out', true, true], ['finished', false, false]]) {
        it(`${label}: returns the run's log lines and clears them`, () => {
            const { m, bot } = mgr(ic, to);
            const out = m.getBotOutputSummary();
            assert.ok(out.includes('collectBlock: walking to spruce_log at -26,66,22'), out);
            assert.strictEqual(bot.output, '');
        });
    }
});
