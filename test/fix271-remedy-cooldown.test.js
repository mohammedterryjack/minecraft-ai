/**
 * fix271 Problem 2: a partial or interrupted dead-zone relocate must chain
 * another escape instead of sitting behind the 300s remedy cooldown and
 * parking build_nether_portal for 15 minutes.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Harness } from '../src/harness/harness.js';
import { LADDER, entryKey } from '../src/harness/curriculum.js';
import { TIMEOUT_MIN } from '../src/harness/actions.js';
import { makeGameData } from '../src/harness/gamedata.js';

const require = createRequire(import.meta.url);
const Vec3 = require('vec3');
const mcdata = require('minecraft-data')('26.1');
const gd = makeGameData(mcdata);

function stubActions(overrides = {}) {
    const map = {};
    for (const a of Object.keys(TIMEOUT_MIN)) map[a] = async () => ({ detail: 'stub' });
    return { ...map, ...overrides };
}

function portalReadyInv() {
    return {
        crafting_table: 1, wooden_pickaxe: 1, stone_pickaxe: 1, stone_sword: 1, stone_axe: 1,
        furnace: 1, coal: 8, torch: 8, iron_pickaxe: 1, iron_sword: 1, shield: 1, bucket: 1,
        iron_chestplate: 1, iron_leggings: 1, iron_helmet: 1, iron_boots: 1,
        diamond_pickaxe: 1, diamond_sword: 1, obsidian: 10, flint_and_steel: 1,
    };
}

function harnessSim({ relocateMove = 400, interruptRelocate = false } = {}) {
    const inv = portalReadyInv();
    const bot = {
        registry: mcdata, entity: { position: new Vec3(0, 64, 0), isInWater: false }, entities: {},
        food: 20, health: 20, time: { timeOfDay: 1000, age: 1000 }, game: { dimension: 'overworld' },
        inventory: { emptySlotCount: () => 20, items: () => [] }, on() {}, blockAt: () => null,
        findBlocks: () => [], world: { getBlockStateId: () => 0, getBlock: () => null },
    };
    const relocateCalls = [];
    const actions = stubActions({
        relocate: async (b, step) => {
            relocateCalls.push({ dist: step.dist, avoid: step.avoid });
            if (interruptRelocate) {
                b.interrupt_code = 'mode:self_defense';
                b.entity.position = b.entity.position.offset(40, 0, 0);
                return { detail: 'interrupted' };
            }
            b.entity.position = b.entity.position.offset(relocateMove, 0, 0);
            return { detail: `moved ${relocateMove} blocks` };
        },
    });
    let specialCalls = 0;
    const agent = {
        name: 'fix271', bot, isIdle: () => true, self_prompter: { isActive: () => false },
        fatal: (w, e) => { throw e; },
        actions: {
            runAction: async (label, fn) => {
                bot.interrupt_code = false;
                await fn();
                const interrupted = interruptRelocate && /relocate/.test(label);
                return { success: !interrupted, message: '', interrupted, timedout: false, interruptedBy: interrupted ? { by: 'mode:self_defense' } : null };
            },
            stop: async () => {},
        },
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h271-'));
    const h = new Harness(agent, {
        actions,
        inventoryOf: () => ({ ...inv }),
        scan: async () => new Map(),
        dir,
        decision: 'planner',
        specials: {
            build_nether_portal: {
                min: 1,
                fn: async () => {
                    specialCalls++;
                    return {
                        detail: 'every portal site in reach lands on a nether landing that failed the stand-area scan — walk far away (>=400 blocks) and build where the nether landing column was never tried',
                        remedy: { action: 'relocate', target: 'explore', dist: 400, why: 'portal site in dead zone: relocate far away before retrying', avoid: { x: bot.entity.position.x, z: bot.entity.position.z } },
                    };
                },
            },
        },
    });
    h.gd = gd;
    h.mem.data.done = h.mem.data.done || {};
    for (const e of LADDER) {
        if (e.special === 'build_nether_portal') break;
        h.mem.data.done[entryKey(e)] = new Date().toISOString();
    }
    return { h, bot, relocateCalls, specialCalls: () => specialCalls };
}

describe('fix271 Problem 2: remedy cooldown vs partial relocate', () => {
    test('a 199-block relocate of a 400-block remedy chains another escape and does not park the portal', { timeout: 20000 }, async () => {
        const s = harnessSim({ relocateMove: 199 });
        await s.h.step();
        assert.ok(s.h._pendingRemedy, 'dead-zone failure must queue a remedy');
        await s.h.step();
        assert.equal(s.relocateCalls.length, 1);
        assert.equal(s.h._lastRemedy && s.h._lastRemedy.completed, false, '199/400 is an incomplete escape');
        assert.ok(s.h._pendingRemedy, 'incomplete escape must re-queue the remedy');
        await s.h.step();
        assert.equal(s.relocateCalls.length, 2, 'partial relocate must chain another escape without waiting 300s');
        assert.equal(s.h.parked.has('special:build_nether_portal'), false, 'portal must not park during an incomplete escape');
        assert.equal(s.specialCalls(), 1, 'must not re-pick the portal between chained escapes');
    });

    test('an interrupted remedy relocate also chains another escape', { timeout: 20000 }, async () => {
        const s = harnessSim({ interruptRelocate: true });
        await s.h.step();
        await s.h.step();
        assert.equal(s.h._lastRemedy && s.h._lastRemedy.completed, false);
        assert.ok(s.h._pendingRemedy, 'interrupted escape must re-queue');
        s.bot.interrupt_code = false;
        await s.h.step();
        assert.equal(s.relocateCalls.length, 2, 'interrupted relocate must chain');
        assert.equal(s.h.parked.has('special:build_nether_portal'), false);
    });

    test('a completed 400-block remedy still honours the 300s cooldown', { timeout: 20000 }, async () => {
        const s = harnessSim({ relocateMove: 400 });
        await s.h.step();
        await s.h.step();
        assert.equal(s.h._lastRemedy && s.h._lastRemedy.completed, true);
        assert.equal(s.h._pendingRemedy, null, 'completed escape does not auto-chain');
        await s.h.step();
        assert.ok(s.h._pendingRemedy, 'special failure re-queues remedy');
        await s.h.step();
        assert.equal(s.relocateCalls.length, 1, 'completed remedy must not immediately relocate again');
    });

    test('three special failures after a completed escape still park the portal', { timeout: 20000 }, async () => {
        const s = harnessSim({ relocateMove: 400 });
        await s.h.step();
        await s.h.step();
        await s.h.step();
        await s.h.step();
        for (let i = 0; i < 4 && !s.h.parked.has('special:build_nether_portal'); i++) await s.h.step();
        assert.ok(s.h.parked.has('special:build_nether_portal'), 'completed-escape cooldown still lets repeated portal failures park');
    });
});
