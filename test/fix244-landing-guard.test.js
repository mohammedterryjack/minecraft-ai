/**
 * fix244 (2): the portal landing guard. Live 4-5 Dec: the bot entered the SAME nether portal ~45x and
 * died ~116x (24 swim-in-lava, 7 burned) at y 31-90 in the_nether — a landing in a lava lake was
 * retried forever. Three checks:
 * 1. withHotAvoidance keeps lava/fire/magma avoided EVEN while the bot stands in lava (the raw
 *    pf.Movements ctor drops lava from blocksToAvoid when isInLava, which let escape/chase paths
 *    plan straight through a lava lake — "tried to swim in lava").
 * 2. usePortal with a lava landing: refuses (never reports entered), flees back through the portal,
 *    and forgets the portal pair so the ladder rebuilds a portal at a safe site.
 * 3. usePortal with a safe (netherrack) landing: still reports `entered the_nether` (no regression).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const registry = require('prismarine-registry')('1.20.4');
const { Vec3 } = require('vec3');
const pf = require('mineflayer-pathfinder');

const skills = await import('../src/agent/library/skills.js');
const world = await import('../src/agent/library/world.js');
const { usePortal } = await import('../src/harness/specials.js');

// world layout helper: portal column x 0..2 / y 40..41 / z=2; the column at (0..1, 39..40, 5) is `floorName`.
// A nether_portal state anywhere at y=40 z=2 is reported to scanNearby as nether_portal.
function fakeWorld(floorName, floorAt = [[0, 39, 5], [1, 39, 5], [0, 40, 5], [1, 40, 5], [0, 40, 6], [0, 40, 4]]) {
    const PORTAL = ['0,40,2', '1,40,2', '2,40,2', '0,41,2', '1,41,2', '2,41,2'];
    const floor = new Set(floorAt.map(([x, y, z]) => `${x},${y},${z}`));
    const air = registry.blocksByName['air'].minStateId;
    const portalSid = registry.blocksByName['nether_portal'].minStateId;
    const floorSid = registry.blocksByName[floorName] ? registry.blocksByName[floorName].minStateId : air;
    return (p) => {
        const k = `${p.x},${p.y},${p.z}`;
        if (PORTAL.includes(k)) return portalSid;
        if (floor.has(k)) return floorSid;
        return air;
    };
}

function blockAtWorld(getStateId) {
    const air = registry.blocksByName['air'].minStateId;
    return (p) => {
        const sid = getStateId(p);
        if (sid === air || sid === undefined || sid === null) return null;
        const b = registry.blocksByStateId[sid];
        return b ? { name: b.name, position: p, boundingBox: b.boundingBox } : null;
    };
}

function fakeBot(getStateId, pos) {
    const blockAt = blockAtWorld(getStateId);
    return {
        registry,
        game: { dimension: 'minecraft:overworld', minY: -64 },
        entity: { position: pos || new Vec3(0, 40, 0), onGround: true },
        world: { getBlockStateId: getStateId },
        blockAt,
        pathfinder: {
            goal: null, setMovements() {}, setGoal() {}, stop() {},
            isMining: () => false, isBuilding: () => false, isMoving: () => false,
            getPathTo: async () => ({ status: 'success' }),
            goto: async () => true,
        },
        on() {}, removeListener() {},
        interrupt_code: false,
        modes: { isOn: () => false },
        canDigBlock: () => false,
        chat: () => {},
    };
}

describe('fix244-2 hot avoidance', () => {
    it('pins hot blocks while standing IN lava (raw ctor drops them)', () => {
        const inLava = fakeBot(fakeWorld('netherrack'));
        inLava.entity.isInLava = true;
        const raw = new pf.Movements(inLava);
        assert(!raw.blocksToAvoid.has(registry.blocksByName.lava.id), 'precondition: raw ctor skips lava while in lava');
        const pinned = world.withHotAvoidance(new pf.Movements(inLava), inLava);
        for (const n of ['lava', 'fire', 'soul_fire', 'magma_block']) {
            assert(pinned.blocksToAvoid.has(registry.blocksByName[n].id), `${n} must stay avoided`);
        }
        assert(skills.goToPosition, 'skills still exports goToPosition');
    });
});

describe('fix244-2 landing guard', () => {
    it('refuses a lava landing, flees back, and forgets the portal pair', async () => {
        // lava lake at (x -5..1, y 39..40, z -1..6): bot lands INSIDE it (feet cell lava).
        const getStateId = (p) => {
            const k = `${p.x},${p.y},${p.z}`;
            if (['0,40,2', '1,40,2', '2,40,2', '0,41,2', '1,41,2', '2,41,2'].includes(k)) return registry.blocksByName['nether_portal'].minStateId;
            if (p.y >= 39 && p.y <= 40 && p.x >= -5 && p.x <= 1 && p.z >= -1 && p.z <= 6) return registry.blocksByName['lava'].minStateId;
            return registry.blocksByName['air'].minStateId;
        };
        const bot = fakeBot(getStateId, new Vec3(0, 40, 0));
        let hops = 0;
        bot.pathfinder.goto = async () => {
            hops++;
            if (hops === 1) { bot.game.dimension = 'minecraft:the_nether'; bot.entity.position = new Vec3(0, 40, 5); }
            else { bot.game.dimension = 'minecraft:overworld'; bot.entity.position = new Vec3(2, 40, 2); }
            return true;
        };
        const mem = { data: {}, knownBlock: () => null, rememberBlock: () => {}, forgetBlockNear: () => {} };
        const r = await usePortal(bot, mem);
        assert.match(r.detail, /landing in the_nether refused by stand-area scan/);
        assert.match(r.detail, /fled back to overworld/);
        assert.strictEqual(bot.game.dimension, 'minecraft:overworld', 'must flee back');
        assert.deepStrictEqual(mem.data.portals, {}, 'both portal entries forgotten — no re-entry, rebuild elsewhere');
    }, { timeout: 120000 });

    it('still enters a safe landing', async () => {
        // same portal column; landing column is NETHERRACK (safe) this time
        const getStateId = (p) => {
            const k = `${p.x},${p.y},${p.z}`;
            if (['0,40,2', '1,40,2', '2,40,2', '0,41,2', '1,41,2', '2,41,2'].includes(k)) return registry.blocksByName['nether_portal'].minStateId;
            if (p.z >= 4 && p.z <= 6 && p.x <= 1 && p.y <= 40 && p.y >= 39) return registry.blocksByName['netherrack'].minStateId;
            return registry.blocksByName['air'].minStateId;
        };
        const bot = fakeBot(getStateId, new Vec3(0, 40, 0));
        let hops = 0;
        bot.pathfinder.goto = async () => {
            hops++;
            if (hops === 1) { bot.game.dimension = 'minecraft:the_nether'; bot.entity.position = new Vec3(0, 40, 5); }
            else { bot.game.dimension = 'minecraft:overworld'; bot.entity.position = new Vec3(2, 40, 2); }
            return true;
        };
        const mem = { data: {}, knownBlock: () => null, rememberBlock: () => {}, forgetBlockNear: () => {} };
        const r = await usePortal(bot, mem);
        assert.match(r.detail, /entered the_nether/);
        assert(mem.data.portals && mem.data.portals.the_nether, 'safe landing keeps the return portal remembered');
    }, { timeout: 120000 });
});
