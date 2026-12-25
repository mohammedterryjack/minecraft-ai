/**
 * fix270 (live icefox, 24 Dec 2026): every depositChest attempt (5/5) failed immediately with
 * "no chest within 32". survivalStep proposed the action whenever the inventory was full of kept
 * items, without checking that a chest was actually in range.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Harness, chestInReach, depositCandidates } from '../src/harness/harness.js';
import { _setVersionForTest } from '../src/utils/mcdata.js';

_setVersionForTest('26.1');
const require = createRequire(import.meta.url);
const Vec3 = require('vec3');
const reg = require('minecraft-data')('26.1');

function makeHarness({ chestAt = null } = {}) {
    const chestPos = chestAt ? new Vec3(chestAt[0], chestAt[1], chestAt[2]) : null;
    const bot = {
        registry: reg,
        entity: { position: new Vec3(0, 64, 0) },
        entities: {},
        food: 20,
        health: 20,
        time: { timeOfDay: 1000, age: 1000 },
        game: { dimension: 'overworld' },
        inventory: { emptySlotCount: () => 0, items: () => [] },
        on() {},
        findBlocks: () => (chestPos ? [chestPos.clone()] : []),
        blockAt: (p) => (chestPos && p.equals(chestPos) ? { position: chestPos.clone(), name: 'chest' } : { name: 'air', position: p }),
    };
    const agent = {
        name: 'fix270-chest', bot, isIdle: () => true, self_prompter: { isActive: () => false },
        fatal: (w, e) => { throw e; },
        actions: { runAction: async () => ({ success: true }), stop: async () => {} },
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hchest-'));
    const h = new Harness(agent, { dir, scan: async () => new Map(), inventoryOf: () => ({}) });
    return { h, bot };
}

const FULL_KEPT = { iron_ingot: 16, raw_iron: 12, oak_log: 32 };

describe('fix270: depositChest is only proposed when a chest is in range', () => {
    it('chestInReach is false when findBlocks finds no chest', () => {
        const { bot } = makeHarness({ chestAt: null });
        assert.equal(chestInReach(bot, { present: () => false, known: () => false }, 32), false);
    });

    it('chestInReach is true when a chest is within 32', () => {
        const { bot } = makeHarness({ chestAt: [4, 64, 0] });
        assert.equal(chestInReach(bot, { present: () => false, known: () => false }, 32), true);
    });

    it('survivalStep does not propose depositChest when the inventory is full and no chest is near', () => {
        const { h } = makeHarness({ chestAt: null });
        const state = {
            dim: 'overworld', health: 20, food: 20, oxygen: 20, headInWater: false,
            time: 1000, emptySlots: 0, inv: FULL_KEPT, pos: new Vec3(0, 64, 0),
            entityNear: () => false, present: () => false, known: () => false, blocks: new Map(),
        };
        const step = h.survivalStep(state);
        assert.equal(step, null, 'no chest -> do not waste a turn on depositChest');
        assert.ok(depositCandidates(FULL_KEPT, 20, []).length > 0, 'there were depositable kept items');
    });

    it('survivalStep proposes depositChest when a chest is within 32', () => {
        const { h } = makeHarness({ chestAt: [3, 64, 1] });
        const state = {
            dim: 'overworld', health: 20, food: 20, oxygen: 20, headInWater: false,
            time: 1000, emptySlots: 0, inv: FULL_KEPT, pos: new Vec3(0, 64, 0),
            entityNear: () => false, present: (b) => b === 'chest', known: () => false, blocks: new Map(),
        };
        const step = h.survivalStep(state);
        assert.ok(step && step.step && step.step.action === 'depositChest', JSON.stringify(step));
    });
});
