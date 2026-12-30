import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { landingBadNear, BAD_LANDING_R } from '../src/agent/library/world.js';

// fix283: the nether-portal build stalled because BAD_LANDING_R (Nether units) was ~5x the
// real danger size. Each bad landing excluded a circle of BAD_LANDING_R * 8 OVERWORLD blocks;
// at 48 that was ~384 blocks, and 12 accumulated bad landings covered the whole area, so no
// portal site ever qualified and the bot looped "walk far away (>=400 blocks)" forever.

describe('fix283 nether-portal bad-landing exclusion', () => {
    test('exclusion radius is escapable by the existing relocate remedy', () => {
        // The relocate remedy walks up to 400 overworld blocks; the exclusion zone must be
        // strictly smaller than that so the bot can actually get out of it.
        assert.ok(
            BAD_LANDING_R * 8 < 400,
            `overworld exclusion radius ${BAD_LANDING_R * 8} must be < 400 (relocate max)`
        );
        // And it must be smaller than the old inescapable 384-block radius.
        assert.ok(
            BAD_LANDING_R * 8 < 384,
            `overworld exclusion radius ${BAD_LANDING_R * 8} must be < old inescapable 384`
        );
    });

    test('a site near a bad landing is still refused', () => {
        const badLandings = [{ x: 0, z: 0, dim: 'the_nether' }];
        // 100 overworld blocks -> Nether column (12, 0), within the radius -> bad.
        assert.ok(landingBadNear(badLandings, { x: 100, z: 0 }), 'near site must be bad');
    });

    test('a site far from the bad landing is no longer refused (regression)', () => {
        const badLandings = [{ x: 0, z: 0, dim: 'the_nether' }];
        // 300 overworld blocks -> Nether column (37, 0), beyond the radius.
        // Before the fix (radius 48) this was refused; after (radius 24) it is not.
        assert.ok(
            !landingBadNear(badLandings, { x: 300, z: 0 }),
            'far site must no longer be refused'
        );
    });
});
