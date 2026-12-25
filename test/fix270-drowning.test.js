/**
 * fix270 (live icefox, 24 Dec 2026): 23 drowning deaths in one day. Root causes:
 *  - the emergency reflex waited until half air (10/20) while pathfinder held the bot under;
 *  - jump-only surfacing could not open a sealed / waterlogged column;
 *  - swimTowards treated waterlogged heads as free and returned immediately when isInWater was false;
 *  - attackNearest paused self_preservation for aquatic hunts, disabling the drowning reflex.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Vec3 } from 'vec3';
import { drowningEmergency, drowningCritical, AIR_EMERGENCY, AIR_CRITICAL, AIR_SUPPLY_MAX } from '../src/agent/modes.js';
import * as skills from '../src/agent/library/skills.js';

describe('fix270: drowning emergency fires before half air', () => {
    it('raises the emergency line to 14/20 and adds a critical line at 8/20', () => {
        assert.equal(AIR_SUPPLY_MAX, 20);
        assert.equal(AIR_EMERGENCY, 14);
        assert.equal(AIR_CRITICAL, 8);
        assert.equal(drowningEmergency({ oxygenLevel: 15 }), false);
        assert.equal(drowningEmergency({ oxygenLevel: 14 }), true);
        assert.equal(drowningCritical({ oxygenLevel: 9 }), false);
        assert.equal(drowningCritical({ oxygenLevel: 8 }), true);
        assert.equal(drowningEmergency({}), false);
    });

    it('emergency surfacing cancels the path, swims up, and keeps jumping until the head is free', () => {
        const src = readFileSync('src/agent/modes.js', 'utf8');
        assert.match(src, /if \(drowningEmergency\(bot\) \|\| needsEmergencySurface\(bot\)/);
        assert.match(src, /surfaceForAir\(bot\)/);
        assert.match(src, /await skills\.swimToSurface\(bot\)/);
        assert.match(src, /while \(bot\.health > 0 && !bot\.interrupt_code && !botAborted\(bot\)\) \{/);
        assert.doesNotMatch(src, /ticks < maxTicks/);
    });

    it('aquatic hunts no longer pause the drowning reflex', () => {
        const src = readFileSync('src/agent/library/skills.js', 'utf8');
        assert.match(src, /fix270: do not pause self_preservation for aquatic hunts/);
        assert.doesNotMatch(src, /if \(AQUATIC_MOBS\.includes\(mobType\)\)\s*\n\s*bot\.modes\.pause\('self_preservation'\)/);
    });
});

describe('fix270: swimTowards treats waterlogged / bubble-column heads as submerged', () => {
    function mkBot({ head }) {
        const held = {};
        return {
            interrupt_code: false,
            entity: { position: new Vec3(0.5, 40, 0.5), isInWater: false },
            blockAt: (p) => (Math.floor(p.y) === 41 ? head : { name: 'air' }),
            setControlState(name, value) { held[name] = value; },
            _held: held,
            async waitForTicks() { this.interrupt_code = true; },
        };
    }

    it('does not return immediately when the head is in a waterlogged block', async () => {
        const bot = mkBot({ head: { name: 'stone_slab', isWaterlogged: true } });
        const res = await skills.swimTowards(bot);
        assert.equal(res.reached, false);
        assert.equal(res.interrupted, true);
        assert.equal(bot._held.jump, false);
    });

    it('does not return immediately when the head is in a bubble column', async () => {
        const bot = mkBot({ head: { name: 'bubble_column' } });
        const res = await skills.swimTowards(bot);
        assert.equal(res.reached, false);
        assert.equal(res.interrupted, true);
    });

    it('still returns immediately on dry land with an air head', async () => {
        const bot = mkBot({ head: { name: 'air' } });
        const res = await skills.swimTowards(bot);
        assert.equal(res.reached, true);
        assert.equal(res.rose, 0);
    });
});

describe('fix270: harness surfaces earlier and uses swimToSurface', () => {
    it('survival surfaces while the head is under and air is below 18', () => {
        const src = readFileSync('src/harness/harness.js', 'utf8');
        assert.match(src, /state\.headInWater && state\.oxygen < 18/);
    });
    it('actSurface swims to the surface instead of jump-only', () => {
        const src = readFileSync('src/harness/actions.js', 'utf8');
        assert.match(src, /await skills\.swimToSurface\(bot\)/);
    });
});
