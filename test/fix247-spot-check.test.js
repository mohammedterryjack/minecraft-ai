/**
 * fix247 (1): scanStandArea — the spot check that runs BEFORE icefox commits to a stand area
 * (nether portal landing, hunt stand spot). Refuses lava shelves: standing on/in lava or fire,
 * a shelf with lava on >=2 sides, or an area with no solid ground and no escape route within
 * 5 blocks (sealed lava/water pocket). Also pins portalColumnLanding/landingBadNear: a rebuilt
 * portal must land in a DIFFERENT nether search column (x/8, z/8 +-4,
 * https://minecraft.wiki/w/Portal#Mechanics) from a landing the bot already failed to survive.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const registry = require('prismarine-registry')('1.20.4');
const { Vec3 } = require('vec3');

const world = await import('../src/agent/library/world.js');

// blockAt over an explicit cell map; everything else is air.
function blockAtWorld(cells) {
    const m = new Map(Object.entries(cells));
    return (p) => {
        const n = m.get(`${p.x},${p.y},${p.z}`);
        return n ? registry.blocksByName[n] : registry.blocksByName['air'];
    };
}
const botAt = (pos, cells) => ({ blockAt: blockAtWorld(cells), entity: { position: new Vec3(...pos) } });

describe('scanStandArea', () => {
    it('accepts a flat solid floor with air above (overworld and nether walkway)', () => {
        const floor = {};
        for (let x = -6; x <= 6; x++) for (let z = -6; z <= 6; z++) floor[`${x},62,${z}`] = 'stone';
        assert.strictEqual(world.scanStandArea(botAt([0, 63, 0], floor), new Vec3(0, 63, 0)), false);
        const shelf = {};
        for (let x = -6; x <= 6; x++) for (let z = -6; z <= 6; z++) shelf[`${x},74,${z}`] = 'netherrack';
        assert.strictEqual(world.scanStandArea(botAt([0, 75, 0], shelf), new Vec3(0, 75, 0)), false);
    });

    it('refuses standing on or inside lava/fire', () => {
        const lavaLake = {};
        for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) lavaLake[`${x},62,${z}`] = 'lava';
        assert.match(world.scanStandArea(botAt([0, 63, 0], lavaLake), new Vec3(0, 63, 0)), /stand on or inside lava\/fire/);
        const firePocket = {};
        for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) { firePocket[`${x},62,${z}`] = 'netherrack'; firePocket[`${x},63,${z}`] = 'fire'; }
        assert.match(world.scanStandArea(botAt([0, 63, 0], firePocket), new Vec3(0, 63, 0)), /stand on or inside lava\/fire/);
    });

    it('refuses a shelf with lava on >=2 sides (portal-exit ledge, live 4-5 Dec deaths)', () => {
        // narrow 2-wide stone shelf at x 0..1, z -1..1 with a full lava sea at y 62 around it
        const shelf = {};
        for (let x = 0; x <= 1; x++) for (let z = -1; z <= 1; z++) shelf[`${x},62,${z}`] = 'stone';
        for (let x = -6; x <= 6; x++) for (let z = -6; z <= 6; z++) if (!shelf[`${x},62,${z}`]) shelf[`${x},62,${z}`] = 'lava';
        assert.match(world.scanStandArea(botAt([0, 63, 0], shelf), new Vec3(0, 63, 0)), /at least 2 sides/);
    });

    it('refuses sealed pockets with no escape: full lava ring and water-only pocket', () => {
        // obsidian pillar top with lava all around at stand level (would pass (b) only if <2 sides;
        // a FULL lava ring also fails the escape scan, so assert one of the two honest refusals)
        const pillar = {};
        for (let x = -6; x <= 6; x++) for (let z = -6; z <= 6; z++) pillar[`${x},62,${z}`] = 'lava';
        for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) pillar[`${x},63,${z}`] = 'obsidian';
        assert.match(world.scanStandArea(botAt([0, 64, 0], pillar), new Vec3(0, 64, 0)), /lava\/fire|no escape route/);
        // dry shelf surrounded by a water ring: no dry escape floor within reach
        const pocket = {};
        for (let x = -6; x <= 6; x++) for (let z = -6; z <= 6; z++) {
            if (Math.abs(x) <= 1 && Math.abs(z) <= 1) pocket[`${x},62,${z}`] = 'netherrack';
            else pocket[`${x},62,${z}`] = 'water';
        }
        assert.match(world.scanStandArea(botAt([0, 63, 0], pocket), new Vec3(0, 63, 0)), /no solid ground[\s\S]*no escape route/);
    });

    it('tolerates missing world data (never throws; unknown/air-only areas refuse conservatively)', () => {
        // empty world (all-air / unloaded chunks): no escape floor anywhere -> conservative refusal,
        // never a false 'safe' (a landing whose area we cannot read is a landing we cannot escape).
        assert.match(world.scanStandArea({ blockAt: () => undefined }, new Vec3(0, 63, 0)), /no escape route/);
        assert.match(world.scanStandArea({ blockAt: () => { throw new Error('out of chunk'); } }, new Vec3(0, 63, 0)), /no escape route/);
        assert.strictEqual(world.scanStandArea(null, new Vec3(0, 63, 0)), false);
        assert.strictEqual(world.scanStandArea({ blockAt: () => undefined }, null), false);
    });
});

describe('portal landing column memory (BAD_LANDING_R)', () => {
    it('maps an overworld site to its nether search column (wiki Portal#Mechanics)', () => {
        const c = world.portalColumnLanding({ x: 240, y: 60, z: 160 });
        assert.deepStrictEqual(c, { x: 30, z: 20 });                   // x/8, z/8 column centre
        const n = world.portalColumnLanding({ x: -240, y: 60, z: -160 });
        assert.deepStrictEqual(n, { x: -30, z: -20 });                 // negatives mirror (floor division)
    });

    it('refuses sites whose landing column is within 48 of a bad landing; far sites pass', () => {
        const bad = [{ x: 30, z: 20, dim: 'the_nether' }];
        assert.strictEqual(world.landingBadNear(bad, { x: 240, y: 60, z: 160 }), true);   // same search column as the dead landing (distance 0 ≤ 48)
        assert.strictEqual(world.landingBadNear(bad, { x: 1200, y: 60, z: 1200 }), false); // ~200 blocks away: safe rebuild site
        assert.strictEqual(world.landingBadNear([{ x: 30, z: 20, dim: 'the_end' }], { x: 240, y: 60, z: 160 }), false); // dim mismatch never matches
        assert.strictEqual(world.landingBadNear([], { x: 240, y: 60, z: 160 }), false);
        assert.strictEqual(world.landingBadNear(undefined, { x: 240, y: 60, z: 160 }), false);
    });
});
