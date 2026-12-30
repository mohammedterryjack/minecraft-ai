// fix279 part 2: dead-zone escape — overworld/Nether landings compared in one coordinate space.
// The Nether is 8x compressed relative to the overworld, so a Nether position must NOT be divided
// by 8 again when recording a bad landing; only an overworld portal site maps to its Nether
// landing column (x/8, z/8). These tests pin normaliseLanding + landingBadNear so the store sites
// and the check site all live in the same (Nether) coordinate space.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normaliseLanding, landingBadNear, BAD_LANDING_R } from '../src/agent/library/world.js';

test('fix279 part 2: normaliseLanding maps every dimension into Nether coordinates', () => {
    // A position already in the Nether is the canonical record (floored, not divided by 8).
    assert.deepEqual(normaliseLanding({ x: 123.7, z: -56.2 }, 'the_nether'), { x: 123, z: -57 });
    // An overworld portal site maps to its portal landing column (x/8, z/8), floored.
    assert.deepEqual(normaliseLanding({ x: 64, z: -48 }, 'overworld'), { x: 8, z: -6 });
    // A null position yields null (callers guard with `if (!landCol) return`).
    assert.equal(normaliseLanding(null, 'the_nether'), null);
});

test('fix279 part 2: landingBadNear flags a site whose nether landing column is a known bad landing', () => {
    // The bot died in the Nether at (100, 200). An overworld portal site at (800, 1600) has Nether
    // landing column (800/8, 1600/8) = (100, 200) — the exact same landing, so it must be refused.
    const badList = [{ x: 100, z: 200, dim: 'the_nether' }];
    assert.equal(landingBadNear(badList, { x: 800, z: 1600 }), true, 'same nether landing column is flagged');

    // A site whose Nether landing column is far away (distance ~55.9 > BAD_LANDING_R=24) is fine.
    assert.equal(landingBadNear(badList, { x: 1000, z: 2000 }), false, 'distant nether landing column is allowed');
    assert.ok(BAD_LANDING_R === 24, 'fix283: exclusion radius shrunk 48 -> 24 (Nether units)');
});

test('fix279 part 2: landingBadNear ignores non-nether records and empty lists', () => {
    // Only the_nether records participate in the check.
    assert.equal(landingBadNear([{ x: 100, z: 200, dim: 'the_end' }], { x: 800, z: 1600 }), false, 'the_end record is ignored');
    assert.equal(landingBadNear([], { x: 800, z: 1600 }), false, 'empty list is not bad');
    assert.equal(landingBadNear(null, { x: 800, z: 1600 }), false, 'null list is not bad');
    assert.equal(landingBadNear([{ x: 100, z: 200, dim: 'the_nether' }], null), false, 'null position is not bad');
});
