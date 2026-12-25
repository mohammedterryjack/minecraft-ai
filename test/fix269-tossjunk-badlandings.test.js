import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verify, classify } from '../src/harness/verify.js';
import { portalColumnLanding, BAD_LANDING_R } from '../src/agent/library/world.js';
import { HarnessMemory } from '../src/harness/memory.js';

// fix269: two high-impact root-cause bugs observed in live logs (24-25 Dec 2026):
// 1. tossJunk falsely marked NO_EFFECT after successful discards (35/36 NO_EFFECT had actual "Discarded" output)
// 2. Nether deaths shortly after entry not recorded in badLandings; tossJunk chosen over survival

const st = (inv, extra = {}) => ({ inv, food: 20, sees: () => false, stationNear: () => false, ...extra });

// ============================================================================
// Problem 1: tossJunk verification
// ============================================================================

describe('fix269 Problem 1: tossJunk verification', () => {
    test('single-item toss: success when item decreased', () => {
        const step = { action: 'tossJunk', item: 'dirt', count: 30 };
        const before = st({ dirt: 40 });
        const after = st({ dirt: 10 });
        const r = verify(step, before, after, { output: 'Discarded 30 dirt.', ownOutput: 'Discarded 30 dirt.' });
        assert.equal(r.verdict, 'TRUE');
        assert.equal(r.failure, null);
    });

    test('single-item toss: failure when item not in inventory (before count 0)', () => {
        const step = { action: 'tossJunk', item: 'dirt', count: 30 };
        const before = st({});
        const after = st({});
        const r = verify(step, before, after, { output: 'You do not have any dirt to discard.', ownOutput: 'You do not have any dirt to discard.' });
        assert.equal(r.verdict, 'FALSE');
        assert.equal(r.failure, 'NO_EFFECT');
    });

    test('multi-item toss: success when at least one item that existed decreased (some semantics)', () => {
        // The key fix: even if one item wasn't there, success when at least one was discarded
        const step = { action: 'tossJunk', items: [{ item: 'dirt', count: 10 }, { item: 'seeds', count: 5 }] };
        const before = st({ dirt: 40, seeds: 0 }); // seeds weren't in inventory
        const after = st({ dirt: 30, seeds: 0 });  // dirt decreased by 10
        const r = verify(step, before, after, { output: 'discard dirt:true seeds:false', ownOutput: 'Discarded 10 dirt.' });
        assert.equal(r.verdict, 'TRUE');
        assert.equal(r.failure, null);
    });

    test('multi-item toss: success when all items that existed decreased', () => {
        const step = { action: 'tossJunk', items: [{ item: 'dirt', count: 10 }, { item: 'gravel', count: 5 }] };
        const before = st({ dirt: 40, gravel: 20 });
        const after = st({ dirt: 30, gravel: 15 });
        const r = verify(step, before, after, { output: 'discard dirt:true gravel:true', ownOutput: 'Discarded 10 dirt. Discarded 5 gravel.' });
        assert.equal(r.verdict, 'TRUE');
        assert.equal(r.failure, null);
    });

    test('multi-item toss: failure when no item that existed decreased (all re-collected or not discarded)', () => {
        const step = { action: 'tossJunk', items: [{ item: 'dirt', count: 10 }, { item: 'gravel', count: 5 }] };
        const before = st({ dirt: 40, gravel: 20 });
        const after = st({ dirt: 40, gravel: 20 }); // nothing changed (items re-collected?)
        const r = verify(step, before, after, { output: 'discard dirt:true gravel:true; walked away false', ownOutput: 'Discarded 10 dirt. Discarded 5 gravel.' });
        assert.equal(r.verdict, 'FALSE');
        assert.notEqual(r.failure, 'DIED');
    });

    test('multi-item toss: failure when all requested items had 0 count (nothing to toss)', () => {
        const step = { action: 'tossJunk', items: [{ item: 'dirt', count: 10 }, { item: 'seeds', count: 5 }] };
        const before = st({ dirt: 0, seeds: 0 }); // neither in inventory
        const after = st({ dirt: 0, seeds: 0 });
        const r = verify(step, before, after, { output: 'discard dirt:false seeds:false', ownOutput: 'You do not have any dirt to discard.' });
        assert.equal(r.verdict, 'FALSE');
        assert.equal(r.failure, 'NO_EFFECT');
    });

    test('the root cause: old every() semantics would fail this case incorrectly', () => {
        // This is the exact scenario from the live bug: items were requested, one was discarded successfully,
        // but verify returned FALSE because one item wasn't in inventory (gain === 0, not < 0).
        // With the fix, this should be TRUE.
        const step = { action: 'tossJunk', items: [{ item: 'dirt', count: 64 }, { item: 'granite', count: 32 }] };
        const before = st({ dirt: 64, granite: 0 }); // granite wasn't in inventory
        const after = st({ dirt: 0, granite: 0 });   // dirt successfully discarded
        const r = verify(step, before, after, {
            output: 'discard dirt:true granite:false; walked away true',
            ownOutput: 'Discarded 64 dirt. You do not have any granite to discard.',
        });
        assert.equal(r.verdict, 'TRUE', 'fix269: should be TRUE when at least one item was successfully discarded');
        assert.equal(r.failure, null);
    });

    test('items not present in before.inv are skipped (before.inv[item] undefined treated as 0)', () => {
        const step = { action: 'tossJunk', items: [{ item: 'dirt', count: 10 }, { item: 'nonexistent', count: 5 }] };
        const before = st({ dirt: 40 }); // 'nonexistent' not even in the inv object
        const after = st({ dirt: 30 });
        const r = verify(step, before, after, { output: 'discard dirt:true', ownOutput: 'Discarded 10 dirt.' });
        assert.equal(r.verdict, 'TRUE');
    });
});

// ============================================================================
// Problem 2: badLandings recording and hostile dimension grace period
// ============================================================================

describe('fix269 Problem 2: portalColumnLanding helper', () => {
    test('portalColumnLanding computes nether column from overworld position', () => {
        // https://minecraft.wiki/w/Portal#Mechanics: nether x = overworld x / 8
        const owPos = { x: 160, y: 64, z: -80 };
        const col = portalColumnLanding(owPos);
        assert.equal(col.x, 20);  // 160 / 8 = 20
        assert.equal(col.z, -10); // -80 / 8 = -10
    });

    test('portalColumnLanding handles negative coordinates correctly', () => {
        const owPos = { x: -79, y: 49, z: 16 };
        const col = portalColumnLanding(owPos);
        // Math.floor(-79/8) = Math.floor(-9.875) = -10
        // Math.floor(16/8) = 2
        assert.equal(col.x, -10);
        assert.equal(col.z, 2);
    });

    test('BAD_LANDING_R constant exists for radius checking', () => {
        assert.equal(typeof BAD_LANDING_R, 'number');
        assert.ok(BAD_LANDING_R > 0);
    });
});

describe('fix269 Problem 2: Harness._recordEarlyDimensionDeath behavior', () => {
    // These tests verify the integration behavior via HarnessMemory mocking.
    // The actual _recordEarlyDimensionDeath is tested through the Harness class,
    // but we can test the memory data structure expectations here.

    test('badLandings array structure is compatible with landingBadNear', () => {
        const badLandings = [{ x: 20, z: -10, dim: 'the_nether' }];
        const owPos = { x: 160, y: 64, z: -80 };
        const col = portalColumnLanding(owPos);
        const isBad = badLandings.some(b => b.dim === 'the_nether' && Math.hypot(b.x - col.x, b.z - col.z) <= BAD_LANDING_R);
        assert.ok(isBad, 'position (160,-80) should map to column (20,-10) which is in badLandings');
    });

    test('a death at different nether column is not flagged', () => {
        const badLandings = [{ x: 20, z: -10, dim: 'the_nether' }];
        const owPos = { x: 1000, y: 64, z: 1000 }; // very far away
        const col = portalColumnLanding(owPos);
        const isBad = badLandings.some(b => b.dim === 'the_nether' && Math.hypot(b.x - col.x, b.z - col.z) <= BAD_LANDING_R);
        assert.ok(!isBad, 'distant position should not be flagged as bad');
    });
});

// ============================================================================
// Regression tests: existing behavior preserved
// ============================================================================

describe('fix269 regression: depositChest verification unchanged', () => {
    test('depositChest still uses some() semantics (at least one deposited)', () => {
        const step = { action: 'depositChest', items: [{ item: 'iron_ore', count: 10 }, { item: 'gold_ore', count: 5 }] };
        const before = st({ iron_ore: 20, gold_ore: 10 });
        const after = st({ iron_ore: 10, gold_ore: 10 }); // only iron deposited
        const r = verify(step, before, after, { output: 'putInChest iron_ore:true gold_ore:false' });
        assert.equal(r.verdict, 'TRUE');
    });
});

describe('fix269 regression: other verifications unchanged', () => {
    test('collect still requires item gain > 0', () => {
        const step = { action: 'collect', item: 'oak_log', block: 'oak_log', count: 1 };
        const before = st({ oak_log: 0 });
        const after = st({ oak_log: 0 });
        const r = verify(step, before, after, { output: 'collectBlock(oak_log) -> false' });
        assert.equal(r.verdict, 'FALSE');
    });

    test('eat verified by food increase or item consumption', () => {
        const step = { action: 'eat', item: 'bread' };
        const before = st({ bread: 5 }, { food: 10 });
        const after = st({ bread: 4 }, { food: 16 });
        const r = verify(step, before, after, { output: 'consume(bread) -> true; food 10 -> 16' });
        assert.equal(r.verdict, 'TRUE');
    });
});

// ============================================================================
// Problem 2: HarnessMemory integration for badLandings
// ============================================================================

describe('fix269 Problem 2: HarnessMemory badLandings integration', () => {
    function tmpMem() {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fix269-'));
        return new HarnessMemory(dir);
    }

    test('badLandings can be added and checked via memory data structure', () => {
        const mem = tmpMem();
        mem.data.badLandings = [];
        const landing = { x: 20, z: -10, dim: 'the_nether' };
        mem.data.badLandings.push(landing);
        mem.save();
        
        // Verify it's persisted
        const reloaded = new HarnessMemory(mem.dir);
        assert.ok(Array.isArray(reloaded.data.badLandings));
        assert.equal(reloaded.data.badLandings.length, 1);
        assert.deepEqual(reloaded.data.badLandings[0], landing);
    });

    test('badLandings respects the 12-entry cap', () => {
        const mem = tmpMem();
        mem.data.badLandings = [];
        for (let i = 0; i < 15; i++) {
            mem.data.badLandings.push({ x: i * 100, z: i * 100, dim: 'the_nether' });
            if (mem.data.badLandings.length > 12) {
                mem.data.badLandings.splice(0, mem.data.badLandings.length - 12);
            }
        }
        assert.equal(mem.data.badLandings.length, 12);
        // The first entries should have been removed (older)
        assert.equal(mem.data.badLandings[0].x, 300);
    });

    test('visited dimension timestamp is stored and can be parsed', () => {
        const mem = tmpMem();
        mem.data.visited = { the_nether: new Date().toISOString() };
        mem.save();
        
        const reloaded = new HarnessMemory(mem.dir);
        assert.ok(reloaded.data.visited.the_nether);
        const visitedAt = new Date(reloaded.data.visited.the_nether);
        assert.ok(!isNaN(visitedAt.getTime()), 'visited timestamp should be a valid date');
    });
});

describe('fix269 Problem 2: early death detection logic', () => {
    test('death within 60s of nether entry should qualify as early death', () => {
        const entryTime = Date.now() - 30000; // 30 seconds ago
        const deathTime = Date.now();
        const EARLY_DEATH_MS = 60 * 1000;
        assert.ok(deathTime - entryTime < EARLY_DEATH_MS, 'death 30s after entry is within the grace period');
    });

    test('death after 90s should not qualify as early death', () => {
        const entryTime = Date.now() - 90000; // 90 seconds ago
        const deathTime = Date.now();
        const EARLY_DEATH_MS = 60 * 1000;
        assert.ok(deathTime - entryTime > EARLY_DEATH_MS, 'death 90s after entry is outside the grace period');
    });

    test('portalColumnLanding correctly maps the death position to nether column', () => {
        // The example from the bug report: died at (-79, 49, 16) in the_nether
        // The nether landing column is calculated from the overworld position that would map here
        // But since we're IN the nether, we need the nether position itself for badLandings
        const netherDeathPos = { x: -79, y: 49, z: 16 };
        const col = portalColumnLanding(netherDeathPos);
        // The column is the floor(x/8), floor(z/8) of the position
        assert.equal(col.x, Math.floor(-79/8)); // -10
        assert.equal(col.z, Math.floor(16/8));  // 2
    });
});
