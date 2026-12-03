// fix226: a split whose rewritten main is rejected, or whose candidate is rolled back, must not leave its sub-skills live with
// no caller. Live (logs 29 Nov-3 Dec): "[gate] DUP verifyEscapeSuccess == generateRandomEscapeTarget ... no new file" then
// "[gate] REJECT escapeColdOceanStall: calls unknown skills verifyEscapeSuccess" then "split ...: 3 sub-skill(s) added";
// index 3 Dec: 393 of 972 live skills were split sub-skills that no live skill or candidate calls.
import { describe, it, before } from 'node:test';
import assert from 'node:assert';

let Voyager;
before(async () => { const mod = await import('../src/agent/voyager.js'); Voyager = mod.Voyager; mod._setVersionForTest('1.21.4'); });

const sk = (name, deps = [], extra = {}) => ({ name, deps, code: `async function ${name}(bot) {}`, description: name, effects: [], consumes: {}, stats: { success: 1, fail: 0, streakFail: 0, tasks: [] }, ...extra });

function mkV(skills, refactors) {
    const v = Object.create(Voyager.prototype);
    Object.assign(v, { skills, progress: { refactors }, dir: '/nonexistent', _saveSkills: () => {}, _saveProgress: () => {} });
    return v;
}

describe('fix226: rolled-back split retires sub-skills with no remaining caller', () => {
    it('retires uncalled subs, keeps a sub another skill still calls, records the rollback', () => {
        const skills = [sk('main', [], { candidate: { refactor: 'sp1', deps: ['subA', 'subB'] } }), sk('subA'), sk('subB'), sk('other', ['subB'])];
        const v = mkV(skills, { sp1: { main: 'main', subs: ['subA', 'subB'], kind: 'split', at: 0 } });
        v._rollbackRefactor('sp1', 'candidate rejected');
        const by = n => skills.find(s => s.name === n);
        assert.strictEqual(Object.hasOwn(by('main'), 'candidate'), false, 'the candidate is dropped first');
        assert.strictEqual(by('subA').demoted, true, 'no caller left: retired');
        assert.strictEqual(by('subB').demoted, undefined, 'still called by other: kept');
        assert.strictEqual(v.progress.refactors.sp1.rolledBack, 'candidate rejected');
    });
    it('a helper refactor (no subs) keeps the old helper rule', () => {
        const skills = [sk('helperX'), sk('user', ['helperX'])];
        const v = mkV(skills, { rf1: { helper: 'helperX' } });
        v._rollbackRefactor('rf1', 'x');
        assert.strictEqual(skills[0].demoted, undefined);
    });
});

describe('fix226: _split checks the rewritten main was saved', () => {
    it('a rejected main fails the split, records it, and rolls the subs back', async () => {
        const main = sk('bigSkill');
        main.code = 'async function bigSkill(bot) {\n' + '  await bot.waitForTicks(1);\n'.repeat(45) + '}';
        const skills = [main];
        const v = mkV(skills, {});
        const reply = '```javascript\nasync function subOne(bot) {}\n\nasync function subTwo(bot) {}\n\nasync function bigSkill(bot) { await subOne(bot); await subTwo(bot); }\n```';
        const rolled = [];
        Object.assign(v, {
            _splitDue: true, _splitHint: 'bigSkill', _splitBecause: null, _cursorLimited: () => false,
            scopedAPIList: () => '', _inferMeta: () => ({}), _ask: async () => reply,
            _libSrcSubset: () => '', _closure: () => [], _stageLintExec: async () => ({ lint: null }),
            saveSkill: async (n) => { if (n === 'bigSkill') return false; skills.push(sk(n)); return true; },
        });
        const realRollback = v._rollbackRefactor.bind(v);
        v._rollbackRefactor = (id, by) => { rolled.push({ id, by }); realRollback(id, by); };
        assert.strictEqual(await v._split(), false);
        assert.strictEqual(rolled.length, 1);
        assert.match(rolled[0].by, /rewritten bigSkill rejected by the save gate/);
        assert.deepStrictEqual(skills.filter(s => s.name.startsWith('sub')).map(s => s.demoted), [true, true]);
        assert.strictEqual(v._splitAlreadyFailed('bigSkill', main.code), true, 'the same code is not split again');
    });
});
