/**
 * fix251: the embedding service (Mac mini ollama, the only embedding endpoint) being DOWN used to
 * crash bot boot: prompter.initExamples re-threw and Examples.getRelevant crashed on
 * cosineSimilarity(v, undefined). Service-down now DEGRADES to lexical token-overlap ranking
 * (lexialSimilarity in math.js) — at boot and at runtime. A missing embedding MODEL config must
 * still fail loudly. Unhandled rejections stay handled: brain=harness treats them as FATAL.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { Examples } = await import('../src/utils/examples.js');
const { SkillLibrary } = await import('../src/agent/library/skill_library.js');

// Deterministic stand-ins for the embedding model.
function vectorEmbed(text) {
    const v = new Array(8).fill(0);
    for (const c of String(text)) v[c.charCodeAt(0) % 8] += (c.charCodeAt(1) || 1) % 3;
    return v;
}
function modelDown() {
    return { model_name: 'fake-down', async embed() { throw new Error('fetch failed'); } };
}
function modelFlaky(failAfter) {
    let n = 0;
    return {
        model_name: 'fake-flaky',
        async embed(text) {
            if (++n > failAfter) throw new Error('fetch failed');
            return vectorEmbed(text);
        }
    };
}

const EXAMPLES_FIXTURE = [
    [{ role: 'user', content: 'user: chop the tree near you' }, { role: 'assistant', content: 'Action: !call("collectBlock", "oak_log")' }],
    [{ role: 'user', content: 'user: eat something, you are hungry' }, { role: 'assistant', content: 'Action: !eat("cooked_beef")' }],
    [{ role: 'user', content: 'user: dig straight down for iron' }, { role: 'assistant', content: 'Action: !goto("iron_ore")' }],
];

describe('fix251 Examples degrade path', () => {
    let unhandled = [];
    const onUnhandled = (reason) => unhandled.push(reason);

    it('boot with a DOWN embedding service: load() must not throw and must not leave unhandled rejections', async () => {
        process.on('unhandledRejection', onUnhandled);
        const ex = new Examples(modelDown(), 2);
        await ex.load(EXAMPLES_FIXTURE);                    // used to throw: '[examples] embedding failed (no fallback)'
        assert.equal(ex.degraded, true, 'service-down at load must mark the class degraded');
        assert.equal(Object.keys(ex.embeddings).length, 0);
        process.off('unhandledRejection', onUnhandled);
        assert.deepEqual(unhandled, [], 'no unhandled rejections may escape (FATAL under brain=harness)');
    });

    it('degraded getRelevant/createExampleMessage answer from lexical scores, never throw', async () => {
        const ex = new Examples(modelDown(), 2);
        await ex.load(EXAMPLES_FIXTURE);
        const selected = await ex.getRelevant([{ role: 'user', content: 'user: I am hungry, eat something' }]);
        assert.equal(selected.length, 2);
        // the two chosen examples must be distinct examples of the fixture (deep copies)
        assert.notDeepEqual(selected[0], selected[1]);
        const msg = await ex.createExampleMessage([{ role: 'user', content: 'user: chop the tree' }]);
        assert.ok(msg.includes('Examples of how to respond:'));
    });

    it('healthy embedding path still works (regression for the cosine path)', async () => {
        const ex = new Examples({ model_name: 'fake-ok', async embed(t) { return vectorEmbed(t); } }, 2);
        await ex.load(EXAMPLES_FIXTURE);
        assert.equal(ex.degraded, false);
        assert.equal(Object.keys(ex.embeddings).length, EXAMPLES_FIXTURE.length);
        const selected = await ex.getRelevant([{ role: 'user', content: 'user: chop the tree near you' }]);
        assert.equal(selected.length, 2);
    });

    it('service going DOWN mid-run (after a healthy boot) degrades per call instead of throwing', async () => {
        const ex = new Examples(modelFlaky(100), 2);   // boot embeds succeed (3 + 3 examples < 100)
        await ex.load(EXAMPLES_FIXTURE);
        assert.equal(ex.degraded, false);
        const flaky = modelFlaky(0);                    // next embed call (runtime) already fails
        ex.model = flaky;
        const selected = await ex.getRelevant([{ role: 'user', content: 'user: eat something' }]);
        assert.equal(selected.length, 2, 'runtime service-down still selects examples lexically');
        assert.equal(ex.degraded, true, 'runtime failure flips degraded');
        const again = await ex.getRelevant([{ role: 'user', content: 'user: dig for iron' }]);
        assert.equal(again.length, 2, 'degraded mode skips further embed calls and keeps answering');
    });
});

describe('fix251 SkillLibrary degrade path', () => {
    it('initSkillLibrary with a down service must not throw; getRelevantSkillDocs still returns docs', async () => {
        const lib = new SkillLibrary(null, modelDown());
        await lib.initSkillLibrary();
        assert.equal(lib.degraded, true);
        const docs = await lib.getRelevantSkillDocs('mine iron ore with a diamond pickaxe', 5);
        assert.ok(docs.includes('RELEVANT CODE DOCS'));
        assert.ok(docs.includes('skills.placeBlock'), 'always-show docs must still be included');
        assert.ok(docs.includes('### '), 'degraded ranking must still SELECT docs, not return an empty block');
    });

    it('healthy init embeds every doc; select_num=-1 returns all docs including embed-less ones', async () => {
        const lib = new SkillLibrary(null, { model_name: 'fake-ok', async embed(t) { return vectorEmbed(t); } });
        await lib.initSkillLibrary();
        assert.equal(lib.degraded, false);
        const all = await lib.getRelevantSkillDocs('anything', -1);
        const nDocs = (all.match(/\n### /g) || []).length + 1;
        assert.equal(nDocs, lib.skill_docs.length, 'select_num=-1 must include every doc');
    });
});
