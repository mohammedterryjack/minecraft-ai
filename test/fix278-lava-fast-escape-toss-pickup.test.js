/**
 * fix278 (live icefox, 25 Dec 2026, main baf2d9b2):
 *  1. Burn escape at (-150.44, -52.82, 105.35) during collect 4 obsidian logged
 *     "Path not found, but attempting to navigate anyway using destructive movements"
 *     at HP 18/20 and burned to death in 8.06 s. goToGoal treated a timeout/partial
 *     as a reason to run destructive A* instead of returning noPath to the fast
 *     physical fire/lava escape.
 *  2. toss 1 cobbled_deepslate verified FALSE NO_EFFECT 3/3: the drop bounced back
 *     into the pickup hitbox (wall / look / nearby same-type drops) so the count
 *     never stayed down.
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import Registry from 'prismarine-registry';
import Vec3 from 'vec3';
import pf from 'mineflayer-pathfinder';
import {
    goToGoal, discard, EMERGENCY_GOTO,
} from '../src/agent/library/skills.js';
import {
    escapeBurnHazard, escapeLava, resetUnreachableEscapeCells, resetModeRuntime,
} from '../src/agent/modes.js';
import { actTossJunk } from '../src/harness/actions.js';
import { verify } from '../src/harness/verify.js';
import { setMovementStore } from '../src/utils/movement_model.js';
import { _setVersionForTest } from '../src/utils/mcdata.js';

_setVersionForTest('1.21.4');
const registry = Registry('1.21.4');

setMovementStore({
    walk: { n: 5, max: 5000, cuts: 0 },
    swim: { n: 5, max: 2000, cuts: 0 },
    dig: { n: 5, max: 9000, cuts: 0 },
    build: { n: 5, max: 9000, cuts: 0 },
});

function cellMapBot({
    pos = Vec3(0.5, 64, 0.5),
    cells = {},
    items = [],
    isInLava = false,
    onFire = false,
    pathStatus = 'timeout',
    gotoHangMs = 0,
} = {}) {
    const world = { ...cells };
    const key = (p) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
    const stacks = items.map((it) => ({
        ...it,
        type: it.type ?? registry.itemsByName[it.name]?.id,
    }));
    const bot = Object.assign(new EventEmitter(), {
        registry,
        output: '',
        health: 18,
        food: 17,
        interrupt_code: false,
        game: { dimension: 'overworld', gameMode: 'survival' },
        modes: { isOn: () => false },
        entity: {
            position: pos, onGround: true, isInWater: false, isInLava, onFire,
            width: 0.6, height: 1.8, yaw: 0, pitch: 0, eyeHeight: 1.62,
        },
        inventory: {
            items: () => stacks.filter((s) => s.count > 0),
            findInventoryItem: (n) => stacks.find((s) => s.name === n && s.count > 0) || null,
        },
        blockAt(p) {
            const spec = world[key(p)];
            if (!spec) return { name: 'air', position: p.floored ? p.floored() : p, boundingBox: 'empty', diggable: false };
            const [name, bb] = spec.split(':');
            return {
                name,
                position: Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
                boundingBox: bb || (name === 'air' ? 'empty' : 'block'),
                diggable: name !== 'bedrock' && name !== 'lava',
            };
        },
        pathfinder: {
            goal: null,
            thinkTimeout: 10000,
            tickTimeout: 40,
            setGoal(g) { bot.pathfinder.goal = g; },
            setMovements() {},
            stop() { bot._stopped = (bot._stopped || 0) + 1; },
            isMining: () => false,
            isBuilding: () => false,
            isMoving: () => false,
            async getPathTo(_m, _g, timeout) {
                bot._pathCalls = (bot._pathCalls || 0) + 1;
                bot._pathTimeouts = bot._pathTimeouts || [];
                bot._pathTimeouts.push(timeout);
                return { status: pathStatus, path: [] };
            },
            async goto() {
                bot._gotoCalls = (bot._gotoCalls || 0) + 1;
                if (gotoHangMs > 0) await new Promise((r) => setTimeout(r, gotoHangMs));
                throw new Error('No path found');
            },
        },
        lookAt: async (p) => {
            bot._looks = bot._looks || [];
            bot._looks.push(p);
            const dx = p.x - bot.entity.position.x;
            const dz = p.z - bot.entity.position.z;
            bot.entity.yaw = Math.atan2(-dx, -dz);
        },
        look: async (yaw, pitch) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch; },
        setControlState(k, v) { bot._states[k] = v; },
        clearControlStates() { bot._states = {}; },
        dig: async (block) => {
            bot._dug = bot._dug || [];
            bot._dug.push(block.position);
            world[key(block.position)] = 'air:empty';
        },
        equip: async () => {},
        tossed: [],
        async toss(type, _meta, n) {
            const st = stacks.find((s) => s.type === type && s.count > 0);
            if (!st) throw new Error(`toss missed type ${type}`);
            st.count -= n;
            bot.tossed.push({ name: st.name, n, yaw: bot.entity.yaw, pitch: bot.entity.pitch });
        },
        _states: {},
        _world: world,
        _stacks: stacks,
    });
    return bot;
}

function fireEdgeCells() {
    // Standing on stone next to lava/fire at (1,64,0). Dry ledge at (0,64,-2).
    return {
        '0,63,0': 'stone:block', '0,64,0': 'air:empty', '0,65,0': 'air:empty',
        '1,63,0': 'lava:empty', '1,64,0': 'fire:empty', '1,65,0': 'air:empty',
        '0,63,-2': 'stone:block', '0,64,-2': 'air:empty', '0,65,-2': 'air:empty',
        '-2,63,0': 'stone:block', '-2,64,0': 'air:empty', '-2,65,0': 'air:empty',
    };
}

beforeEach(() => {
    resetUnreachableEscapeCells();
    resetModeRuntime();
});

describe('fix278: emergency fire/lava escape skips destructive pathfinding', () => {
    it('goToGoal emergency option returns immediately on timeout and never starts destructive goto', async () => {
        const bot = cellMapBot({ pathStatus: 'timeout', gotoHangMs: 8000 });
        const t0 = Date.now();
        const ok = await goToGoal(bot, new pf.goals.GoalNear(4, 64, 0, 0), EMERGENCY_GOTO);
        const elapsed = Date.now() - t0;
        assert.equal(ok, false);
        assert.ok(elapsed < 1500, `emergency path must fail fast, took ${elapsed}ms`);
        assert.equal(bot._pathCalls, 1, 'only the non-destructive search may run');
        assert.equal(bot._gotoCalls || 0, 0, 'destructive goto fallback must not start');
        assert.equal(bot._pathTimeouts[0], 1800);
        assert.doesNotMatch(bot.output, /attempting to navigate anyway using destructive movements/);
        assert.match(bot.output, /no non-destructive path/);
    });

    it('default goToGoal still uses the destructive fallback on timeout (non-emergency travel)', async () => {
        const bot = cellMapBot({ pathStatus: 'timeout' });
        const ok = await goToGoal(bot, new pf.goals.GoalNear(4, 64, 0, 0));
        assert.equal(ok, false);
        assert.ok((bot._pathCalls || 0) >= 2, 'normal travel still tries destructive search');
        assert.match(bot.output, /attempting to navigate anyway using destructive movements/);
    });

    it('escapeBurnHazard on a lava/fire edge does not spend 8s in destructive pathfinding', async () => {
        const bot = cellMapBot({
            cells: fireEdgeCells(),
            onFire: true,
            pathStatus: 'timeout',
            gotoHangMs: 8000,
        });
        bot.entity.onFire = true;
        const t0 = Date.now();
        await escapeBurnHazard(bot, Vec3(-2.5, 64, 0.5), 'overworld');
        const elapsed = Date.now() - t0;
        assert.ok(elapsed < 5000, `fire escape must not burn for 8s in pathfinder, took ${elapsed}ms`);
        assert.equal(bot._gotoCalls || 0, 0, 'emergency escape must not enter destructive goto');
        assert.doesNotMatch(bot.output, /attempting to navigate anyway using destructive movements/);
        assert.ok((bot._looks || []).length > 0, 'physical climb must look toward a dry ledge');
        assert.equal(bot._states.jump, false);
        assert.equal(bot._states.forward, false);
    });

    it('escapeLava after leaving lava still uses physical escape while adjacent fire remains', async () => {
        const bot = cellMapBot({
            cells: fireEdgeCells(),
            isInLava: false,
            onFire: true,
            pathStatus: 'timeout',
            gotoHangMs: 8000,
        });
        // Swim loop exits immediately because the mock is not in lava; the bot is
        // still on fire beside lava, which is the live "burned to death" case.
        const t0 = Date.now();
        await escapeLava(bot, Vec3(-2.5, 64, 0.5));
        const elapsed = Date.now() - t0;
        assert.ok(elapsed < 5000, `adjacent-fire escape must stay fast, took ${elapsed}ms`);
        assert.equal(bot._gotoCalls || 0, 0);
        assert.ok((bot._looks || []).length > 0, 'physical escape must run for fire, not only inLava');
    });

    it('source uses emergency non-destructive pathing for both lava and burn escape', () => {
        const modes = readFileSync('src/agent/modes.js', 'utf8');
        const skills = readFileSync('src/agent/library/skills.js', 'utf8');
        assert.match(skills, /EMERGENCY_GOTO/);
        assert.match(skills, /allowDestructive/);
        assert.match(modes, /EMERGENCY_PATH/);
        assert.match(modes, /stillEscapingHazard\(bot\)/);
        const emergency = modes.indexOf('EMERGENCY_PATH');
        const burn = modes.indexOf('export async function escapeBurnHazard');
        assert.ok(emergency > 0 && burn > 0);
    });
});

describe('fix278: toss 1 cobbled_deepslate must not bounce back into inventory', () => {
    it('discard looks into an open direction, tosses amount 1, and steps back', async () => {
        const bot = cellMapBot({
            items: [{ name: 'cobbled_deepslate', count: 1 }],
            cells: {
                '0,63,0': 'stone:block', '0,64,0': 'air:empty', '0,65,0': 'air:empty',
                '1,64,0': 'deepslate:block', '1,65,0': 'deepslate:block',
                '0,64,-1': 'air:empty', '0,65,-1': 'air:empty',
            },
        });
        const t0 = Date.now();
        const ok = await discard(bot, 'cobbled_deepslate', 1);
        assert.equal(ok, true);
        assert.deepEqual(bot.tossed, [{ name: 'cobbled_deepslate', n: 1, yaw: bot.tossed[0].yaw, pitch: bot.tossed[0].pitch }]);
        assert.equal(bot.tossed[0].n, 1);
        assert.equal(bot.inventory.findInventoryItem('cobbled_deepslate'), null);
        assert.ok((bot._looks || []).length >= 1, 'must look before tossing');
        const look = bot._looks[0];
        assert.ok(look.y > bot.entity.position.y + 1.6, 'pitch slightly up so the drop clears the feet');
        // East is a wall; toss should face an open yaw (south / -Z is open).
        assert.ok(Math.abs(look.x - bot.entity.position.x) < 0.2, `must not toss into the east wall, looked at ${look}`);
        assert.equal(bot._states.back, false);
        assert.ok(Date.now() - t0 >= 300, 'must step back after the toss');
        assert.match(bot.output, /Discarded 1 cobbled_deepslate/);
    });

    it('actTossJunk leaves cobbled_deepslate count down so verify is TRUE, not NO_EFFECT', async () => {
        const bot = cellMapBot({
            items: [{ name: 'cobbled_deepslate', count: 1 }],
            cells: {
                '0,63,0': 'stone:block', '0,64,0': 'air:empty', '0,65,0': 'air:empty',
                '1,64,0': 'stone:block', '1,65,0': 'stone:block',
            },
        });
        bot.pathfinder.goto = async () => { bot._gotoCalls = (bot._gotoCalls || 0) + 1; };
        bot.pathfinder.getPathTo = async () => ({ status: 'success', path: [{}] });
        const beforeCount = 1;
        const result = await actTossJunk(bot, { action: 'tossJunk', item: 'cobbled_deepslate', count: 1 });
        const afterCount = bot.inventory.items().filter((i) => i.name === 'cobbled_deepslate').reduce((a, i) => a + i.count, 0);
        assert.equal(afterCount, 0, `toss 1 must leave the stack gone, still holding ${afterCount}`);
        const verdict = verify(
            { action: 'tossJunk', item: 'cobbled_deepslate', count: 1 },
            { inv: { cobbled_deepslate: beforeCount } },
            { inv: afterCount ? { cobbled_deepslate: afterCount } : {} },
            { output: result.detail, ownOutput: result.ownOutput },
        );
        assert.equal(verdict.verdict, 'TRUE');
        assert.match(result.ownOutput, /Discarded 1 cobbled_deepslate/);
    });

    it('giveToPlayer keeps the look-at-player toss (tossAway: false)', async () => {
        const src = readFileSync('src/agent/library/skills.js', 'utf8');
        assert.match(src, /discard\(bot, itemType, num, \{ tossAway: false \}\)/);
        const bot = cellMapBot({ items: [{ name: 'cobbled_deepslate', count: 1 }] });
        bot._looks = [];
        await discard(bot, 'cobbled_deepslate', 1, { tossAway: false });
        assert.equal((bot._looks || []).length, 0, 'giveToPlayer must not re-aim the toss');
        assert.equal(bot.tossed[0].n, 1);
    });
});
