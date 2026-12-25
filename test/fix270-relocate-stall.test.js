/**
 * fix270 (live icefox, 24 Dec 2026): repeated `explore: STALL — repeated relocate 120 blocks 4x`
 * and 4-minute action timeouts. Root causes:
 *  - relocate verified TRUE after moving only dist/3, so short hops counted as success;
 *  - a blocked persistent heading was reused on the next relocate;
 *  - find/relocate hops were unbounded, so a stuck walk burned the whole action budget.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import Vec3 from 'vec3';
import { verify } from '../src/harness/verify.js';

register(new URL('./hooks/fix267-skills-mock.mjs', import.meta.url));

let skillsMock, actRelocate;
test.before(async () => {
    skillsMock = await import('../src/agent/library/skills.js');
    ({ actRelocate } = await import('../src/harness/actions.js'));
});

function makeBot(x, z, opts = {}) {
    return {
        entity: { position: new Vec3(x, 64, z) },
        game: { dimension: 'overworld' },
        blockAt: (p) => ({ name: 'air', boundingBox: 'empty', position: p }),
        interrupt_code: false,
        pathfinder: { stop() {} },
        __failNavigate: opts.failNavigate === true,
    };
}

test('fix270: relocate verifies TRUE only after moving at least half the requested distance', () => {
    const step = { action: 'relocate', dist: 120, target: 'explore' };
    const before = { pos: new Vec3(0, 64, 0), inv: {} };
    const short = { pos: new Vec3(40, 64, 0), inv: {} };   // old dist/3 threshold
    const half = { pos: new Vec3(60, 64, 0), inv: {} };
    assert.equal(verify(step, before, short, {}).verdict, 'FALSE');
    assert.equal(verify(step, before, half, {}).verdict, 'TRUE');
});

test('fix270: a relocate that barely moves rotates the persistent heading', async () => {
    skillsMock.__goals.length = 0;
    const bot = makeBot(0, 0, { failNavigate: true });
    const mem = { data: { relocateHeading: 0 } };   // East
    const r = await actRelocate(bot, { action: 'relocate', target: 'explore', dist: 120 }, mem);
    assert.match(r.detail, /moved 0 blocks/);
    assert.notEqual(mem.data.relocateHeading, 0, 'blocked heading must rotate so the next relocate tries a new line');
    assert.ok(skillsMock.__goals.length >= 1 && skillsMock.__goals.length <= 3);
});

test('fix270: a successful 120-block relocate keeps the persistent heading', async () => {
    skillsMock.__goals.length = 0;
    const bot = makeBot(0, 0);
    const mem = { data: { relocateHeading: Math.PI / 2 } };   // +Z
    await actRelocate(bot, { action: 'relocate', target: 'explore', dist: 120 }, mem);
    assert.equal(mem.data.relocateHeading, Math.PI / 2);
    assert.ok(bot.entity.position.distanceTo(new Vec3(0, 64, 0)) >= 60);
});

test('fix270: find and relocate bound each hop so a stuck walk cannot burn the action timeout', () => {
    const src = readFileSync('src/harness/actions.js', 'utf8');
    assert.match(src, /progressBounded\(bot, exploreHop\(bot, mem, 40 \+ 20 \* i\), 40000\)/);
    assert.match(src, /progressBounded\(bot, exploreHop\(bot, mem, hop, heading\), 45000\)/);
});
