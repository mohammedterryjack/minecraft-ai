// fix231: the boot-time library check is one graph, not installViolations per skill (N^2 depsOf: 128 s synchronous
// at ~1500 skills, live 3 Dec 2026, which starved the MindServer ping and crashed a boot).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { libraryViolations, installViolations } from '../src/agent/skill_graph.js';

const sk = (name, body, extra = {}) => ({ name, code: `async function ${name}(bot) {\n${body}\n}`, deps: [], ...extra });

test('fix231: a clean library has no violations', () => {
    const lib = [sk('a', 'await b(bot);'), sk('b', 'return 1;'), sk('c', 'await a(bot); await b(bot);')];
    assert.deepStrictEqual(libraryViolations(lib), { self: [], cycles: [] });
});

test('fix231: a cycle is found, the same one installViolations reports for its members', () => {
    const lib = [sk('a', 'await b(bot);'), sk('b', 'await a(bot);'), sk('c', 'return 2;')];
    const { self, cycles } = libraryViolations(lib);
    assert.deepStrictEqual(self, []);
    assert.equal(cycles.length, 1);
    assert.deepStrictEqual(new Set(cycles[0]), new Set(['a', 'b']));
    const per = installViolations({ name: 'a', code: lib[0].code, deps: ['b'] }, lib).filter(v => v.kind === 'cycle');
    assert.ok(per.length >= 1, 'the per-skill check agrees there is a cycle');
});

test('fix231: an unconditional self-forward is reported by name', () => {
    const lib = [sk('loop', 'return await loop(bot);'), sk('ok', 'return 1;')];
    assert.deepStrictEqual(libraryViolations(lib).self, ['loop']);
});

test('fix231: seeded skills keep their stored edges', () => {
    const lib = [sk('seed', 'await other(bot);', { seeded: true, deps: [] }), sk('other', 'await seed(bot);')];
    assert.deepStrictEqual(libraryViolations(lib).cycles, [], 'the seeded skill stored no edge to other, so no cycle');
});

test('fix231: _libraryViolations uses the one-graph check', () => {
    const src = readFileSync(new URL('../src/agent/voyager.js', import.meta.url), 'utf8');
    const body = src.slice(src.indexOf('    _libraryViolations() {'), src.indexOf('    // PolySkill-style'));
    assert.ok(body.includes('libraryViolations(this.skills)'));
    assert.ok(!body.includes('installViolations('), 'no per-skill re-derivation of the whole library');
});
