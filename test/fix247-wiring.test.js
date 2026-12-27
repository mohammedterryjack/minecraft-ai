/**
 * fix247 (2): the wiring. The ONE scanStandArea helper, reused:
 * 1. usePortal arrival: a lava-shelf landing is refused by the AREA scan (not just the old
 *    3-cell probe), the bot flees back, and the nether landing column is remembered in
 *    mem.data.badLandings — the portal pair is forgotten (fix244 contract preserved).
 * 2. findPortalSite with the bad-landing filter (used by buildNetherPortal): sites whose
 *    nether landing column is within BAD_LANDING_R of a remembered bad landing are refused,
 *    so a rebuild lands on a DIFFERENT nether column.
 * 3. approachForMelee (via attackEntity kill=true): refuses to chase a land mob whose stand
 *    area fails the scan (the blaze-on-a-lava-ledge case); a land mob on safe ground is
 *    still chased (the fix196 rig covers the same proof end-to-end).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const registry = require('prismarine-registry')('1.20.4');
const { Vec3 } = require('vec3');

const skills = await import('../src/agent/library/skills.js');
const world = await import('../src/agent/library/world.js');
const { usePortal, findPortalSite } = await import('../src/harness/specials.js');

// blockAt over a name map (cells are 'x,y,z' keys); everything else is air.
const nameAt = (map) => (p) => registry.blocksByName[map.get(`${p.x},${p.y},${p.z}`) || 'air'];
const sidAt = (map) => (p) => registry.blocksByName[map.get(`${p.x},${p.y},${p.z}`) || 'air'].minStateId;

describe('fix247 usePortal arrival wiring', () => {
    it('refuses a lava-shelf landing, flees, and remembers the bad landing column', async () => {
        // lava slab (y39..40) with the bot landing INSIDE it; portal blocks both sides.
        const nameAt_ = new Map();
        for (let x = -4; x <= 5; x++) for (let z = 0; z <= 7; z++) { nameAt_.set(`${x},39,${z}`, 'lava'); nameAt_.set(`${x},40,${z}`, 'lava'); }
        for (const x of [0, 1, 2]) for (const y of [40, 41]) nameAt_.set(`${x},${y},2`, 'nether_portal'); // the RETURN portal (seen from nether)
        const bot = {
            registry,
            game: { dimension: 'minecraft:overworld', minY: -64 },
            entity: { position: new Vec3(0, 40, 0), onGround: true },
            world: { getBlockStateId: sidAt(nameAt_) },
            blockAt: nameAt(nameAt_),
            pathfinder: {
                goal: null, setMovements() {}, setGoal() {}, stop() {},
                isMining: () => false, isBuilding: () => false, isMoving: () => false,
                getPathTo: async () => ({ status: 'success' }), goto: async () => true,
            },
            on() {}, removeListener() {}, interrupt_code: false,
            modes: { isOn: () => false }, canDigBlock: () => false, chat: () => {},
        };
        // first hop = through the portal (lands inside the lava slab); second = flee back
        bot.pathfinder.goto = async () => {
            if (bot.game.dimension === 'minecraft:overworld') { bot.game.dimension = 'minecraft:the_nether'; bot.entity.position = new Vec3(0.5, 40.5, 4.5); }
            else { bot.game.dimension = 'minecraft:overworld'; bot.entity.position = new Vec3(2, 40, 2); }
            return true;
        };
        const mem = { data: {}, knownBlock: () => null, rememberBlock: () => {}, forgetBlockNear: () => {} };
        const r = await usePortal(bot, mem);
        assert.match(r.detail, /refused by stand-area scan/, `expected refusal, got: ${r.detail}`);
        assert.match(r.detail, /fled back to overworld/, `expected flee, got: ${r.detail}`);
        assert.strictEqual(bot.game.dimension, 'minecraft:overworld', 'must flee back');
        assert.deepStrictEqual(mem.data.portals, {}, 'both portal entries forgotten — no re-entry');
        assert(mem.data.badLandings?.length === 1, `bad landing remembered: ${JSON.stringify(mem.data.badLandings)}`);
        // fix279 part 2: the landing is remembered in Nether coordinates (the position the bot
        // actually landed on), not the overworld->nether column (position/8) — the same space the
        // overworld-site check (landingBadNear) compares against.
        const col = world.normaliseLanding({ x: 0.5, y: 40.5, z: 4.5 }, 'the_nether');
        assert.deepStrictEqual({ x: mem.data.badLandings[0].x, z: mem.data.badLandings[0].z }, col, 'remembered as the nether landing position');
        assert.strictEqual(mem.data.badLandings[0].dim, 'the_nether');
    }, { timeout: 120000 });
});

describe('fix247 rebuild-site filter (findPortalSite + badLandings)', () => {
    // flat stone floor at y62 under the bot (21x21), clear headroom: candidate sites exist
    const floorMap = new Map();
    for (let x = -1; x <= 21; x++) for (let z = -1; z <= 21; z++) floorMap.set(`${x},62,${z}`, 'stone');
    const siteBot = () => ({
        entity: { position: new Vec3(10, 63, 10) },
        blockAt: nameAt(floorMap),
    });
    it('takes the best site when nothing is remembered as bad', () => {
        const s = findPortalSite(siteBot(), 4, (o) => world.landingBadNear([], o));
        assert(s, `a site must exist with no bad memory (floor+clearance at x10,z10)`);
    });
    it('refuses sites whose nether landing column was a bad landing; far/other-dim do not block', () => {
        const c = world.portalColumnLanding({ x: 10, y: 63, z: 10 });   // col (1,1)
        assert.strictEqual(findPortalSite(siteBot(), 4, (o) => world.landingBadNear([{ x: c.x, z: c.z, dim: 'the_nether' }], o)), null,
            'every site in r=4 shares the dead landing column -> refused');
        assert(findPortalSite(siteBot(), 4, (o) => world.landingBadNear([{ x: c.x + 200, z: c.z + 200, dim: 'the_nether' }], o)), 'far bad landing does not block the rebuild');
        assert(findPortalSite(siteBot(), 4, (o) => world.landingBadNear([{ x: c.x, z: c.z, dim: 'the_end' }], o)), 'bad landings are per-dimension');
    });
});

describe('fix247 hunt/stand wiring (approachForMelee via attackEntity)', () => {
    // rig shape = fix196's proven rig (pathfinder.getPathTo+goto, pvp.attack removes the mob,
    // waitForTicks advances game time). Scene adds real terrain around the fight.
    const mkBot = (nameAt_, mobName, mobPos, botPos) => {
        const bot = {
            registry,
            game: { dimension: 'minecraft:the_nether', minY: -64 },
            entity: { position: new Vec3(...botPos), onGround: true },
            world: { getBlockStateId: sidAt(nameAt_) },
            blockAt: nameAt(nameAt_),
            entities: {},
            inventory: { items: () => [] },
            controls: {},
            setControlState() {},
            async lookAt() {},
            nearestEntity: () => null,
            modes: { isOn: () => false },
            pathfinder: {
                pathCalls: 0, setMovements() {}, stop() {}, setGoal() {},
                async goto() { bot.entity.position = new Vec3(mobPos[0] - 1, mobPos[1], mobPos[2]); return true; },
                async getPathTo() { bot.pathfinder.pathCalls++; return { status: 'success' }; },
            },
            pvp: {
                attacks: 0,
                attack() { bot.pvp.attacks++; setTimeout(() => { delete bot.entities[7]; }, 10); },
                stop() {},
            },
            equip: async () => true,
            async equipItem() { return true; },
            heldItems: [],
            async waitForTicks(n) { await new Promise((r) => setTimeout(r, Math.min(n, 10))); },
            chat: () => {},
        };
        bot.entities = { 7: { id: 7, name: mobName, position: new Vec3(...mobPos), alive: true } };
        return bot;
    };

    it('refuses to chase a land mob ringed by lava — the stand area fails the scan', async () => {
        // netherrack ledge (x 2..6, z -4..4, y39) ringed by a lava sea; mob on the ledge.
        const m = new Map();
        for (let x = -14; x <= 14; x++) for (let z = -6; z <= 6; z++) m.set(`${x},39,${z}`, 'air');
        for (let x = 2; x <= 6; x++) for (let z = -4; z <= 4; z++) m.set(`${x},39,${z}`, 'netherrack');
        for (let x = -14; x <= 1; x++) for (const z of [-6, 6]) if (m.get(`${x},39,${z}`) === 'air') m.set(`${x},39,${z}`, 'lava');
        for (const x of [7, 8, 9]) for (let z = -4; z <= 4; z++) m.set(`${x},39,${z}`, 'lava');
        const bot = mkBot(m, 'blaze', [4, 40.5, 0], [-12, 40, 0]);
        const out0 = { attacks: bot.pvp.attacks };
        const reached = await skills.attackEntity(bot, bot.entities[7], true);
        assert.strictEqual(reached, false, 'lava-shelf stand area must be refused');
        assert.strictEqual(bot.pvp.attacks, out0.attacks, 'no attack may start on a refused stand area');
        assert.match(bot.output ?? '', /refusing to fight blaze/, `refusal must be logged honestly, got: ${bot.output}`);
    });

    // non-regression proof (safe-ground fight still chased to attack) lives in
    // fix196-water-approach.test.js — its land rigs now stand on real ground (fix247 note).
});
