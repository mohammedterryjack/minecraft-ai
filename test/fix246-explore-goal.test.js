/**
 * fix246: "explore <biome>" is a typed goal (fixed parameterised primitive), so a location breakdown such as
 * "Travel to the nearest ocean biome" has a typed form fix241 keeps; verified by the biome the bot stands in and
 * served by the seeded exploreBiome primitive. Every prompt and rejection names the same grammar (GOAL_GRAMMAR).
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const VER = '1.20.4';
const registry = require('prismarine-registry')(VER);
const { Vec3 } = require('vec3');
let Voyager, GOAL_GRAMMAR;
before(async () => {
    const mod = await import('../src/agent/voyager.js');
    Voyager = mod.Voyager; GOAL_GRAMMAR = mod.GOAL_GRAMMAR;
    mod._setVersionForTest(VER);
    (await import('../src/utils/mcdata.js'))._setVersionForTest(VER);
});
function mk() {
    const v = Object.create(Voyager.prototype);
    v.skills = [];
    v.progress = { completedAt: {}, completed: [], failed: [], subgoals: [], decomposed: {} };
    v._curSub = null;
    v.agent = { bot: { version: VER, registry } };
    return v;
}
describe('fix246: explore <biome> goal', () => {
    it('resolves for any biome in the game data, not for non-biomes', () => {
        const v = mk();
        for (const b of ['ocean', 'desert', 'plains', 'jungle']) assert.deepStrictEqual(v._resolveGoal(`explore ${b}`), { kind: 'explore', count: 1, item: b, items: [b], verb: 'explore' });
        assert.notStrictEqual(v._resolveGoal('explore cobblestone').kind, 'explore');
        assert.strictEqual(v._resolveGoal('Explore for iron ore deposit').kind, 'open');
    });
    it('holds exactly when the bot stands in the biome', () => {
        const v = mk();
        const g = v._resolveGoal('explore ocean');
        assert.strictEqual(v._exploreHolds(g, { biome: 'ocean' }), true);
        assert.strictEqual(v._exploreHolds(g, { biome: 'plains' }), false);
        assert.throws(() => v._exploreHolds(g, {}), /state.biome/);
        assert.strictEqual(v._goalAlreadySatisfied('explore ocean', { biome: 'ocean', inventory: {} }).satisfied, true);
        assert.strictEqual(v._goalAlreadySatisfied('explore ocean', { biome: 'plains', inventory: {} }).satisfied, false);
    });
    it('is kept as written by proposal intake (fix241) and its rejections name the grammar', async () => {
        const v = mk();
        assert.deepStrictEqual(await v._typedProposal('explore ocean'), { task: 'explore ocean', why: null });
        v.observe = () => ({ inventory: {}, nearby_blocks: [] });
        const r = await v._typedProposal('Travel to the nearest coast');
        assert.strictEqual(r.task, null);
        assert.ok(r.why.includes('explore <biome>') && r.why.includes(GOAL_GRAMMAR), r.why);
    });
    it('an explore goal replays the seeded exploreBiome primitive', () => {
        const v = mk();
        v.skills = [{ name: 'exploreBiome', code: '', deps: [] }];
        const r = v._structuredReplay('explore ocean');
        assert.strictEqual(r.name, 'exploreBiome');
        assert.strictEqual(r.call, 'await exploreBiome(bot, "ocean");');
    });
    it('the seeded exploreBiome walks expanding legs until it stands in the biome', async () => {
        const code = Voyager.SEEDED_PRIMITIVES.find(p => p.name === 'exploreBiome').code;
        const legs = [];
        const bot = { registry, interrupt_code: false, entity: { position: new Vec3(0, 64, 0) } };
        // ocean begins east of x = 100
        const getBiomeName = b => (b.entity.position.x > 100 ? 'ocean' : 'plains');
        const travelTo = async (b, x, y, z) => { legs.push([x, z]); b.entity.position = new Vec3(x, y, z); return true; };
        const f = new Function('getBiomeName', 'getLoadedRadius', 'travelTo', 'log', `${code}\nreturn exploreBiome;`);
        const exploreBiome = f(getBiomeName, () => 64, travelTo, () => {});
        assert.strictEqual(await exploreBiome(bot, 'ocean'), true);
        assert.ok(legs.length >= 1 && bot.entity.position.x > 100, JSON.stringify(legs));
        await assert.rejects(exploreBiome(bot, 'cobblestone'), /not a biome/);
        const stuck = new Function('getBiomeName', 'getLoadedRadius', 'travelTo', 'log', `${code}\nreturn exploreBiome;`)(() => 'plains', () => 64, async () => false, () => {});
        assert.strictEqual(await stuck({ ...bot, entity: { position: new Vec3(0, 64, 0) } }, 'desert'), false);
    });
    it('the curriculum and decomposition prompts name the typed grammar, not free text', async () => {
        const src = (await import('node:fs')).readFileSync(new URL('../src/agent/voyager.js', import.meta.url), 'utf8');
        assert.ok(!src.includes('or a short free-text task'), 'proposeTask no longer invites free text');
        assert.ok((src.match(/\$\{GOAL_GRAMMAR\}/g) || []).length >= 4, 'proposeTask, decompose, _typedProposal and _resolveGoal name GOAL_GRAMMAR');
    });
});
