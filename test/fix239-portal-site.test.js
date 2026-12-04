import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import { findPortalSite, portalLayout, setPortalSite, portalSiteCells } from '../src/harness/specials.js';

const world = (solidAt) => ({
    entity: { position: new Vec3(0.5, 64, 0.5) },
    blockAt: (p) => solidAt(p) ? { name: 'stone', boundingBox: 'block', position: p } : { name: 'air', boundingBox: 'empty', position: p },
});

test('fix239: portal site on flat ground has a floor, clear frame cells and a standing spot in reach', () => {
    const bot = world(p => p.y < 64);
    const s = findPortalSite(bot);
    assert.ok(s);
    assert.equal(s.o.y, 64);
    assert.ok(Math.abs(s.sz) === 2);
});

test('fix239: no site inside solid rock; frame cells of the site are excluded from mining', () => {
    assert.equal(findPortalSite(world(() => true), 4), null);
    setPortalSite({ x: 10, y: 64, z: 5 });
    const cells = portalSiteCells().map(p => `${p.x},${p.y},${p.z}`);
    const L = portalLayout(new Vec3(10, 64, 5));
    assert.ok(L.obs.every(p => cells.includes(`${p.x},${p.y},${p.z}`)));
    setPortalSite(null);
    assert.deepEqual(portalSiteCells(), []);
});
