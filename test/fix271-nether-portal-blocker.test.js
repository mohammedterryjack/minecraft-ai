/**
 * fix271 Problem 1: buildNetherPortal retries alternate stands and surfaces
 * the concrete placeBlock failure reason. Skills are mocked so a fake bot can
 * drive the builder without a live server.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import Vec3 from 'vec3';

register(new URL('./hooks/fix271-skills-mock.mjs', import.meta.url));

const skillsMock = await import('../src/agent/library/skills.js');
const { buildNetherPortal, portalLayout, portalStandSpots } = await import('../src/harness/specials.js');

function portalBot({ failKeys = [], failUntilY = 65 } = {}) {
    const world = new Map();
    const bot = {
        entity: { position: new Vec3(12.5, 64, 8.5) },
        game: { dimension: 'overworld' },
        inventory: {
            items: () => [
                { name: 'obsidian', count: 10 },
                { name: 'flint_and_steel', count: 1 },
                { name: 'cobblestone', count: 8 },
            ],
        },
        interrupt_code: false,
        output: '',
        __world: world,
        __failPlace: new Set(failKeys),
        __failUntilY: failUntilY,
        blockAt: (p) => {
            const k = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
            const name = world.get(k) || (Math.floor(p.y) <= 63 ? 'stone' : 'air');
            return { name, position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), boundingBox: name === 'air' ? 'empty' : 'block' };
        },
        equip: async () => {},
        lookAt: async () => {},
        activateBlock: async () => { world.set('11,65,10', 'nether_portal'); },
    };
    return bot;
}

describe('fix271 Problem 1: buildNetherPortal retries and reasons', () => {
    test('portalStandSpots includes the default stand, the far side, and an elevated frame stand', () => {
        const o = new Vec3(10, 64, 10);
        const spots = portalStandSpots(o, -2);
        assert.ok(spots.some(p => p.x === 11 && p.y === 64 && p.z === 8), 'default front stand');
        assert.ok(spots.some(p => p.z === 12), 'opposite side of the frame');
        assert.ok(spots.some(p => p.y === 65), 'elevated stand on the bottom row');
        assert.ok(spots.some(p => p.x === 13), 'stand beside the far pillar');
    });

    test('retries upper far-pillar cells from an alternate stand and finishes the frame', async () => {
        skillsMock.__places.length = 0;
        skillsMock.__stands.length = 0;
        const o = new Vec3(10, 64, 10);
        const failKeys = [`${o.x + 3},${o.y + 2},${o.z}`, `${o.x + 3},${o.y + 3},${o.z}`];
        const bot = portalBot({ failKeys, failUntilY: 65 });
        const mem = { data: { portalSite: { x: o.x, y: o.y, z: o.z, sz: -2, dim: 'overworld' } } };
        const r = await buildNetherPortal(bot, mem);
        assert.equal(r.detail, 'portal lit', r.detail);
        const L = portalLayout(o);
        for (const p of L.obs) {
            assert.equal(bot.blockAt(p).name, 'obsidian', `missing obsidian at ${p}`);
        }
        assert.ok(skillsMock.__stands.some(s => s.y >= 65), 'must retry from an elevated stand');
    });

    test('frame-incomplete detail includes the concrete placeBlock failure reason', async () => {
        skillsMock.__places.length = 0;
        const o = new Vec3(10, 64, 10);
        const failKeys = [`${o.x + 3},${o.y + 2},${o.z}`, `${o.x + 3},${o.y + 3},${o.z}`];
        const bot = portalBot({ failKeys, failUntilY: 999 });
        const mem = { data: { portalSite: { x: o.x, y: o.y, z: o.z, sz: -2, dim: 'overworld' } } };
        const r = await buildNetherPortal(bot, mem);
        assert.match(r.detail, /frame incomplete/);
        assert.match(r.detail, /2 obsidian missing/);
        assert.match(r.detail, /FAILED: placeBlock returned but obsidian/);
        assert.match(r.detail, new RegExp(`${o.x + 3},${o.y + 2},${o.z}`));
    });

    test('tries another stand when the first standing spot is unreachable', async () => {
        skillsMock.__stands.length = 0;
        const o = new Vec3(10, 64, 10);
        const bot = portalBot();
        bot.entity.position = new Vec3(100, 64, 100);
        bot.__failStand = true;
        const mem = { data: { portalSite: { x: o.x, y: o.y, z: o.z, sz: -2, dim: 'overworld' } } };
        const r = await buildNetherPortal(bot, mem);
        assert.match(r.detail, /NO_PATH: could not reach the portal site stand spot/);
        assert.ok(skillsMock.__stands.length >= 2, 'must try alternate stands before giving up');
    });
});
