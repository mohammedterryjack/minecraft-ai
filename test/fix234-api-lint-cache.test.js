// fix234: a skill's clean API lint is keyed by the signatures of the API names it calls, not the whole-API hash.
// Live 3 Dec 18:17: fix233 added one world helper; every learned skill was re-linted in the first step (10+ min).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Voyager } from '../src/agent/voyager.js';
import { getBareAPI } from '../src/agent/coder.js';

const sigOf = n => getBareAPI().byName[n].sig;
function rig(skills) {
    const v = Object.create(Voyager.prototype);
    v.progress = {}; v._saveProgress = () => {};
    v.skills = skills;
    v.linted = [];
    v._apiLintOf = async e => { v.linted.push(e.name); return null; };
    return v;
}
const A = { name: 'walkHome', code: 'async function walkHome(bot) {\n    await goToPosition(bot, 0, 64, 0, 2);\n    return true;\n}', deps: [] };
const B = { name: 'peekLog', code: 'async function peekLog(bot) {\n    return !!getNearestBlock(bot, "oak_log", 16);\n}', deps: [] };

describe('fix234: API lint cache', () => {
    it('the use signature follows the called API signatures only', () => {
        const v = rig([]);
        assert.ok(sigOf('goToPosition'));
        const same = { name: 'x', code: 'async function x(bot) { await goToPosition(bot, 1, 2, 3, 4); }' };
        const other = { name: 'x', code: 'async function x(bot) { await goToPosition(bot, 1, 2, 3, 4); getNearestBlock(bot, "a", 2); }' };
        assert.equal(v._apiUseSignature({ name: 'x', code: 'async function x(bot) {\n  await goToPosition(bot, 9, 9, 9, 9);\n}' }), v._apiUseSignature(same));
        assert.notEqual(v._apiUseSignature(same), v._apiUseSignature(other));
        assert.throws(() => v._apiUseSignature({ name: 'y' }), /needs the skill code/);
    });
    it('a whole-API change that does not touch the called signatures re-lints nothing', async () => {
        const v = rig([A, B]);
        v._apiSignature = () => 'api-1';
        await v._queueApiLintRepairs();
        assert.deepEqual(v.linted, ['walkHome', 'peekLog']);
        v.linted = [];
        v._apiSignature = () => 'api-2';   // e.g. a new world helper
        await v._queueApiLintRepairs();
        assert.deepEqual(v.linted, []);
        assert.equal(v.progress.apiLint.api, 'api-2');
        assert.ok(v.progress.apiLint.clean.walkHome && v.progress.apiLint.uses.walkHome);
    });
    it('a changed skill or a changed called signature is re-linted', async () => {
        const v = rig([A, B]);
        v._apiSignature = () => 'api-1';
        await v._queueApiLintRepairs();
        v.linted = [];
        v.progress.apiLint.uses.peekLog = 'linted-under-another-getNearestBlock';
        v.skills = [{ ...A, code: A.code.replace('0, 64, 0', '1, 64, 1') }, B];
        await v._queueApiLintRepairs();
        assert.deepEqual(v.linted, ['walkHome', 'peekLog']);
    });
    it('an old cache entry (no use signature) holds only under the API it was linted under', () => {
        const v = rig([]);
        const h = v._skillHash(A);
        const prior = { api: 'api-1', clean: { walkHome: h } };
        assert.equal(v._apiLintStillClean(prior, 'api-1', A, h), true);
        assert.equal(v._apiLintStillClean(prior, 'api-2', A, h), false);
    });
});
