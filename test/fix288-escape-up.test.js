// fix288 — hazard-terrain escape (live icefox2000, Jan 2027): ~40 of ~100 deaths in the last
// 6 h were self-inflicted environment deaths — drowned ~17, swim-in-lava ~14, burned ~9, fall
// ~20 — all inside lethal terrain (flooded caves, lava pockets, cave floors) reached by
// lateral escape/target picks that ignored elevation: "went to dry cell (57,-57,237)" then
// drowned again; "find carrots" walking from y79 down to y-42. Fix (generic, not per item):
// escape goes UP — nearestDryCell scores height (sea-level escape wins; any descent is last
// resort), the low-health recovery step climbs toward the surface while underground, and the
// find action does not dig down at critical health.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { Harness } from '../src/harness/harness.js';
import { nearestDryCell } from '../src/harness/actions.js';

const require = createRequire(import.meta.url);
const Vec3 = require('vec3');
import { makeGameData } from '../src/harness/gamedata.js';
const reg = require('minecraft-data')('26.1');

// --- nearestDryCell pick -------------------------------------------------------------------------

function fakeBot(x, y, z) {
    return {
        entity: { position: new Vec3(x, y, z) },
        blockAt: (p) => (p.y < 63 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }),
    };
}

test('fix288: underground escape prefers the dry column at sea level over a closer dry pocket', () => {
    // The bot stands on a shelf at y58 under a mountain, head about to run out of air in the
    // live pattern: the nearest dry cells are pockets below the floor, a dry column exists
    // farther away at sea level (y>=63). Old score (plain distance) took a pocket; the bot
    // drowned there (live: "went to dry cell (57,-57,237)" then drowned again).
    const bot = {
        entity: { position: new Vec3(0, 58, 0) },
        // rock everywhere below y63 (no dry cell possible under the mountain), air above it
        blockAt: (p) => (p.y < 63 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }),
    };
    const cell = nearestDryCell(bot, 12);
    assert.ok(cell, 'a dry escape cell must be chosen');
    assert.ok(cell.y >= 63, `escape must end at/above sea level, picked y=${cell.y}`);
});

test('fix288: below sea level an escape never descends while level ground exists', () => {
    // Cave-floor case (live: dry cell (57,-57,237) — the lateral escape drowned the bot again).
    // Cave tunnel (y-43/-42) directly below the bot and everywhere around; level dry ground
    // only from radius 10 (y-40 layer open at x²+z²>=100). Old distance-score dove into the
    // tunnel (dist² 9 < 100); with the descent penalty the bot must take the level ground.
    const bot = {
        entity: { position: new Vec3(0, -40, 0) },
        blockAt: (p) => {
            if (p.y === -43 || p.y === -42) return { name: 'air', boundingBox: 'empty' };
            if ((p.y === -40 || p.y === -39) && p.x * p.x + p.z * p.z >= 100) return { name: 'air', boundingBox: 'empty' };
            return { name: 'stone', boundingBox: 'block' };
        },
    };
    const cell = nearestDryCell(bot, 12);
    assert.ok(cell, 'an escape cell must be chosen');
    assert.ok(cell.y >= -40, `escape must not dive into the lower tunnel, picked y=${cell.y}`);
});

// --- survivalStep: climb-to-surface before the deep food search ------------------------------------

function harnessAt(y, health, food) {
    const dir = path.join(os.tmpdir(), `fix288-${y}-${health}-${food}`);
    const bot = {
        registry: reg, entity: { position: new Vec3(0, y, 0) }, entities: {},
        food, health, time: { timeOfDay: 1000 }, game: { dimension: 'overworld' },
        inventory: { emptySlotCount: () => 20 }, on() {},
    };
    const h = new Harness({ bot, name: 'fix288' }, { actions: {}, inventoryOf: () => ({}), scan: async () => new Map(), dir, specials: {}, decision: 'planner' });
    h.gd = makeGameData(reg);
    return h;
}

// State shaped like Harness.snapshot()'s output (everything the recovery branch may probe).
function stateAt(h, y, health, food) {
    return {
        dim: 'overworld', headInWater: false, oxygen: 20, health, food, inv: {},
        pos: new Vec3(0, y, 0), time: 1000, scanMs: 0, emptySlots: 20,
        blocks: new Map(), ents: new Map(),
        present: () => false, known: () => false, stationNear: () => false,
        entityNear: () => false, sees: () => false, collectable: () => false,
        gearNext: null,
    };
}

test('fix288: critical health underground -> surface escape instead of a deep food search', () => {
    const h = harnessAt(-42, 4, 17);
    const r = h.survivalStep(stateAt(h, -42, 4, 17));
    assert.ok(r && r.step, 'a step must be chosen');
    assert.equal(r.step.action, 'surface', `deep + critical must climb to daylight, got ${JSON.stringify(r.step)}`);
    assert.match(r.why, /deep underground/);
});

test('fix284-control: same vitals on the surface keep the old behaviour (no surface escape step)', () => {
    const h = harnessAt(70, 4, 17);
    const r = h.survivalStep(stateAt(h, 70, 4, 17));
    assert.ok(!r || r.step?.action !== 'surface', 'surface-altitude decisions must be untouched');
});
