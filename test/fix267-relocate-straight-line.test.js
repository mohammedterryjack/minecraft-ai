import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import Vec3 from 'vec3';

// fix267: actRelocate (and exploreHop) now walk a straight line — either directly away from the
// dead-zone avoid point, or along a persistent heading (mem.data.relocateHeading) — instead of a
// 3-hop fan-out whose legs cancelled out to ~20-35% of the requested distance.
//
// The loader hook below replaces the real skills module with a mock so we can drive actRelocate /
// exploreHop / buildNetherPortal with a fake bot: goToGoal becomes a recorded teleport, observable
// through skillsMock.__goals.
register(new URL('./hooks/fix267-skills-mock.mjs', import.meta.url));

const skillsMock = await import('../src/agent/library/skills.js');
const { actRelocate, exploreHop } = await import('../src/harness/actions.js');
const { buildNetherPortal } = await import('../src/harness/specials.js');
const world = await import('../src/agent/library/world.js');

test.before(() => { skillsMock.__goals.length = 0; });   // fresh goal list per test (test.before is file-level in node 20, so tests reset it too)

function resetGoals() { skillsMock.__goals.length = 0; }

function makeBot(x, z, y = 64, opts = {}) {
    return {
        entity: { position: new Vec3(x, y, z) },
        game: { dimension: opts.dimension ?? 'overworld' },
        blockAt: (p) => ({ name: 'air', boundingBox: 'empty', position: p }),
        interrupt_code: false,
        __failNavigate: opts.failNavigate === true,
    };
}

function movedBlocks(detail) {
    const m = detail.match(/moved (\d+) blocks/);
    assert.ok(m, 'detail should contain "moved N blocks": ' + detail);
    return Number(m[1]);
}

test('exploreHop with explicit heading: straight-line hop, explore.dir untouched', async () => {
    resetGoals();
    const bot = makeBot(0, 0);
    const mem = { data: { explore: { dir: 1 } } };
    const heading = Math.PI / 2;
    await exploreHop(bot, mem, 40, heading);
    assert.equal(skillsMock.__goals.length, 1);
    const g = skillsMock.__goals[0];
    assert.ok(Math.abs(g.x - Math.round(Math.cos(heading) * 40)) < 1e-9, `got x=${g.x}`);
    assert.ok(Math.abs(g.z - Math.round(Math.sin(heading) * 40)) < 1e-9, `got z=${g.z}`);
    assert.deepEqual(mem.data.explore, { dir: 1 }, 'fan-out dir must be untouched with an explicit heading');
    assert.equal(bot.entity.position.z, 40, 'bot teleported (mock) to the goal');
});

test('exploreHop without heading: fan-out preserved (dir +3, hop along dir*PI/4)', async () => {
    resetGoals();
    const bot = makeBot(0, 0);
    const mem = { data: { explore: { dir: 0 } } };
    await exploreHop(bot, mem, 40);
    assert.equal(mem.data.explore.dir, 3, 'dir rotated by +3 (135 degrees)');
    const g = skillsMock.__goals[0];
    const ang = 3 * Math.PI / 4;
    assert.ok(Math.abs(g.x - Math.round(Math.cos(ang) * 40)) < 1e-9, `got x=${g.x}`);
    assert.ok(Math.abs(g.z - Math.round(Math.sin(ang) * 40)) < 1e-9, `got z=${g.z}`);
});

test('actRelocate with avoid: walks straight away from the avoid point', async () => {
    resetGoals();
    const bot = makeBot(10, 10);
    const mem = { data: {} };
    const step = { action: 'relocate', target: 'explore', dist: 400, avoid: { x: 0, z: 0 } };
    const r = await actRelocate(bot, step, mem);
    const moved = movedBlocks(r.detail);
    // up to 3 hops of dist/2: net displacement in [~dist, ~1.5*dist]
    assert.ok(moved >= 0.9 * step.dist && moved <= 1.5 * step.dist + 2, `moved ${moved} for requested ${step.dist}`);
    for (const g of skillsMock.__goals) {
        assert.ok(Math.abs(g.x - g.z) < 1, `goal (${g.x}, ${g.z}) off the straight line away from avoid`);
    }
    assert.ok(bot.entity.position.x > 10 && bot.entity.position.z > 10, 'must move away from avoid');
});

test('actRelocate with avoid on the x-axis: heading is atan2(p - avoid), not always East', async () => {
    resetGoals();
    const bot = makeBot(0, 0);
    const mem = { data: {} };
    const step = { action: 'relocate', target: 'explore', dist: 120, avoid: { x: 10, z: 0 } };
    const r = await actRelocate(bot, step, mem);
    const moved = movedBlocks(r.detail);
    assert.ok(moved >= 0.9 * step.dist && moved <= 1.5 * step.dist + 2, `moved ${moved} for requested ${step.dist}`);
    assert.ok(bot.entity.position.x < 0, `bot should walk West (away from x=10), got x=${bot.entity.position.x}`);
    assert.ok(Math.abs(bot.entity.position.z) < 2, `no z-drift for a purely x-axis avoid, got z=${bot.entity.position.z}`);
});

test('actRelocate without avoid: persistent heading, repeated steps walk the same line', async () => {
    resetGoals();
    const bot = makeBot(0, 0);
    const mem = { data: {} };
    const step = { action: 'relocate', target: 'explore', dist: 120 };
    await actRelocate(bot, step, mem);
    const heading = mem.data.relocateHeading;
    assert.ok(heading != null && heading >= 0 && heading < Math.PI * 2, 'persistent heading recorded');
    await actRelocate(bot, step, mem);
    for (const g of skillsMock.__goals) {
        const d = Math.hypot(g.x, g.z);
        if (d > 1) {
            // goals are integer-rounded, so the tolerance must beat the rounding error (~0.009 at 60-block hops)
            assert.ok(Math.abs(g.x / d - Math.cos(heading)) < 0.03, `goal (${g.x}, ${g.z}) off the persistent heading`);
            assert.ok(Math.abs(g.z / d - Math.sin(heading)) < 0.03, `goal (${g.x}, ${g.z}) off the persistent heading`);
        }
    }
    assert.ok(bot.entity.position.distanceTo(new Vec3(0, 64, 0)) > 120, 'two 120-block steps should add up');
});

test('actRelocate with zero-distance avoid: falls back to persistent heading, not always East', async () => {
    resetGoals();
    const bot = makeBot(5, 5, 64);
    const mem = { data: { relocateHeading: Math.PI } };   // West
    const step = { action: 'relocate', target: 'explore', dist: 120, avoid: { x: 5, z: 5 } };
    const r = await actRelocate(bot, step, mem);
    const moved = movedBlocks(r.detail);
    assert.ok(moved >= 0.9 * step.dist && moved <= 1.5 * step.dist + 2, `moved ${moved} for requested ${step.dist}`);
    assert.ok(bot.entity.position.x < 5, `must follow the persistent heading (West), not always East; got x=${bot.entity.position.x}`);
    assert.ok(Math.abs(bot.entity.position.z - 5) < 2, 'no z drift for a purely x heading');
});

test('actRelocate with failing navigation: bounded to 3 hops, no hang', async () => {
    resetGoals();
    const bot = makeBot(0, 0, 64, { failNavigate: true });
    const mem = { data: {} };
    const r = await actRelocate(bot, { action: 'relocate', target: 'explore', dist: 120 }, mem);
    assert.equal(movedBlocks(r.detail), 0, 'no movement when navigation fails');
    assert.equal(skillsMock.__goals.length, 3, 'exactly 3 hops, then stop');
});

test('buildNetherPortal dead zone: remedy is a relocate 400 away from the bot position', async () => {
    const bot = {
        entity: { position: new Vec3(100, 64, 100) },
        game: { dimension: 'overworld' },
        blockAt: () => ({ name: 'air', boundingBox: 'empty', position: null }),
        inventory: { items: () => [
            { name: 'obsidian', count: 10 },
            { name: 'flint_and_steel', count: 1 },
            { name: 'cobblestone', count: 4 },
        ] },
    };
    const dug = bot.entity.position.floored().offset(2, 0, 0);
    const col = world.portalColumnLanding(dug);
    const mem = { data: { badLandings: [{ x: col.x, z: col.z, dim: 'the_nether' }] } };
    const r = await buildNetherPortal(bot, mem);
    assert.match(r.detail, /walk far away/, 'should be the dead-zone remedy: ' + r.detail);
    assert.equal(r.remedy.action, 'relocate');
    assert.equal(r.remedy.dist, 400);
    assert.deepEqual(r.remedy.avoid, { x: 100, z: 100 }, 'avoid = the bot position (the dead zone)');
});
