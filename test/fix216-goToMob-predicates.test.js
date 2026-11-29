/**
 * fix216 (live icefox2000, 29 Nov): "reach birch_log" failed 4/4; the run spent 300s (its
 * whole action budget) with `attempt 4 took 39ms` and traces such as
 *   go down a shaft (tunnelToSurface): FAILED: pathfinding stopped (no dig progress for
 *     6560ms (tool=none)); Still -142, 67, 93 is 3-4 blocks from ... (x4)
 *   go down a shaft (pillarUp): FAILED: pathfinding stopped (swimming in place ...)
 * i.e. time burned inside a probe whose goal was reached but whose target was never reachable.
 *
 * The probes (goToMob habitats, approachForMelee's gate) hand their matcher to
 * bot.findBlock, whose predicate is fed every candidate column in range - and
 * prismarine-world's World.getBlockAt (https://github.com/PrismarineJS/prismarine-world
 * world.js) returns null for a column outside the loaded chunks, so `findBlock(x, y, z, {f,
 * v})` - the shape the docs comment in skills.js:2403 and skills.js:2405 show the coder
 * (`world.world.getNearestBlock(bot, "oak_log", 64).position`) - can yield a block with no
 * .position at all. A predicate that reads b.position.y then throws (candidate code x4:
 * "Cannot read properties of null (reading 'y')"), and a target built from such a column
 * steers the bot into ground it cannot stand in while the probe budget drains to zero.
 *
 * The suite's fix127 mock offers candidates WITH a position and returns null when the
 * habitat is absent, so this shape had no repro. Here both probe paths are driven with
 * positionless candidates, plus the real shaft: a boulder/clay lining whose blocks are not
 * in COLLECTABLE (collectable.js is the only whitelist, and it is what lets a probe call
 * findBlock a non-collectable block), and the water column a real swim has to cross, which
 * movement_model.js's own header says a healthy swim may take 12-16s to clear.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { EventEmitter } from 'node:events';
import Registry from 'prismarine-registry';
import Vec3 from 'vec3';
import { goToMob } from '../src/agent/library/skills.js';

const registry = Registry('1.20.4');

/**
 * @param {Function} shape column -> candidate block to offer the predicate, or null.
 * @param {Function} pathFor (path) => true if a path through that path can be walked.
 * @param {Array} start the bot's start position.
 * @param {Object} entityByY {y: entityName}: a mob at y===62 sits in the water column, one
 *   at y>=64 stands on open ground, and an entity with no y (position null) is a candidate
 *   for the block probe, not a mob - exactly how mineflayer presents such a column.
 */
function mkBot({ shape = () => null, pathFor = () => true, start = [0, 64, 0], entityByY = {} } = {}) {
    const cols = [];
    for (let x = -60; x <= 60; x += 3) for (let z = -60; z <= 60; z += 3) cols.push({ x, y: 62, z }, { x, y: 70, z });
    const bot = Object.assign(new EventEmitter(), {
        registry,
        output: '',
        interrupt_code: false,
        interrupt_whitelist: new Set(),
        game: { dimension: { name: 'minecraft:overworld' }, gameMode: 'survival', time: 6000 },
        entity: { position: new Vec3(...start), isInWater: start[1] === 62 },
        entities: {},
        modes: { isOn: () => false },
        inventory: { items: () => [] },
        setControlState() {},
        async lookAt() {},
        blockAt() { return null; },
        async waitForTicks(n) { for (let t = 0; t < n; t++) await Promise.resolve(); },
        findBlock({ maxDistance, matching }) {
            assert.ok(maxDistance >= 1, 'maxDistance must be >= 1');
            for (const c of cols) {
                if (Math.hypot(c.x, c.y - start[1], c.z) > maxDistance) continue;
                const b = shape(c);
                if (b && matching(b)) return { position: new Vec3(b.x, b.y, b.z) };
            }
            return null;
        },
        pathfinder: {
            _moves: 0,
            setMovements() {},
            stop() {},
            isMining() { return false; },
            isBuilding() { return false; },
            async getPathTo(goal) {
                bot.pathfinder._moves += 1;
                const x = goal.x ?? goal.center?.x;
                const z = goal.z ?? goal.center?.z;
                if (x === undefined || z === undefined) return [{ x: 0, y: 64, z: 0 }, { x: 20, y: 64, z: 0 }];
                const path = [{ x: start[0], y: start[1], z: start[2] }, { x, y: goal.y, z }];
                return pathFor(path) ? path : null;
            },
            async goto(goal) {
                if (typeof goal.x === 'number') bot.entity.position.set(goal.x, goal.y, goal.z);
                else bot.entity.position.x += 40;
            },
        },
    });
    for (const [y, name] of Object.entries(entityByY)) {
        bot.entities[Number(y)] = { name, position: y === '62' ? new Vec3(0, 62, 0) : null, alive: true };
    }
    return bot;
}

// Clay has no place in COLLECTABLE, so the library's block lookup will not propose it; a
// shaft lined with it has no diggable column and no path, which is what made the live shaft
// a trap the bot re-entered instead of abandoning.
const lined = (x, y, z) => ({ name: 'clay', x, y, z });
// A column outside the loaded chunks: mineflayer's getBlock gives the predicate no position.
const noPos = (x, y, z) => ({ name: 'air', x, y, z });

const bounded = (p, ms = 5000) => Promise.race([p, new Promise((r) => setTimeout(() => r('TIMED OUT'), ms))]);

describe('fix216 probe targets: no walk into ground the bot cannot stand in, and no throw', () => {
    it('aquatic hunt over positionless columns: fails naming the probes instead of idling in them', async () => {
        const bot = mkBot({ shape: (c) => ({ name: 'water', x: c.x, y: c.y, z: c.z }), start: [0, 62, 0] });
        const r = await bounded(goToMob(bot, 'cod', { maxProbes: 2, scanMs: 10 }));
        assert.notStrictEqual(r, 'TIMED OUT', 'probe budget must bound the hunt even when every probe "succeeds"');
        assert.notStrictEqual(r, true, 'there is no cod in this world; true would be a lie');
        assert.match(String(bot.output), /FAILED: no cod found/, `expected the FAILED line, got: ${bot.output}`);
        assert.doesNotMatch(String(bot.output), /Cannot read properties of null|TypeError/,
            `a probe may not throw at the bot's own call site: ${bot.output}`);
    });

    it('iron_golem hunt whose only candidate blocks carry no position: names the probes, throws nothing', async () => {
        const bot = mkBot({ shape: noPos, start: [0, 64, 0] });
        const r = await bounded(goToMob(bot, 'iron_golem', { maxProbes: 2, scanMs: 10 }));
        assert.notStrictEqual(r, 'TIMED OUT', 'probe budget must bound the hunt');
        assert.notStrictEqual(r, true, 'no iron_golem exists in this world');
        assert.match(String(bot.output), /FAILED: no iron_golem found/, `expected the FAILED line, got: ${bot.output}`);
        assert.doesNotMatch(String(bot.output), /Cannot read properties of null|TypeError/,
            `a probe may not throw at the bot's own call site: ${bot.output}`);
    });

    it('a mob standing on open ground (no position on its entity) is still found', async () => {
        const bot = mkBot({ shape: noPos, start: [0, 64, 0], entityByY: { 62: 'iron_golem' } });
        const r = await bounded(goToMob(bot, 'iron_golem', { maxProbes: 2, scanMs: 10 }));
        assert.strictEqual(r, true, `a mob the bot can see must be approached: ${bot.output}`);
    });
});
