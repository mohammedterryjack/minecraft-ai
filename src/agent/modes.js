import * as skills from './library/skills.js';
import * as world from './library/world.js';
import * as mc from '../utils/mcdata.js';
import { blockHoldsBreath, headUnderwaterNow, inLavaOrFire } from '../utils/breath.js';
import {
    abortBotMotion, botAborted, interruptibleDig, interruptibleSleep, interruptibleWaitTicks,
    raceAbort, SELF_PRESERVATION_MAX_MS, SURFACE_STALL_MS,
} from '../utils/interrupt_guard.js';
import settings from './settings.js'
import convoManager from './conversation.js';

const HOT = /^(lava|fire|soul_fire|magma_block|campfire|soul_campfire)$/;
// fix225: standing safely = on the ground, feet and head cells not lava/fire, the block below solid and not hot.
export function isSafeStand(bot, block, blockAbove) {
    if (!bot.entity || !bot.entity.onGround) return false;
    if (HOT.test(block.name) || HOT.test(blockAbove.name) || block.name === 'water') return false;
    const below = bot.blockAt(bot.entity.position.offset(0, -1, 0));
    return !!below && below.boundingBox === 'block' && !HOT.test(below.name);
}

const BUILDING_BLOCK = /^(cobblestone|dirt|netherrack|deepslate|cobbled_deepslate|andesite|diorite|granite|tuff|stone|blackstone|basalt|.+_planks)$/;
const ESCAPE_DIRS = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];
const CLIMB_BURST_MS = 800;
const unreachableEscapeCells = new Set();

function escapeCellKey(c) {
    return `${Math.floor(c.x)},${Math.floor(c.y)},${Math.floor(c.z)}`;
}

export function resetUnreachableEscapeCells() {
    unreachableEscapeCells.clear();
}

export function markEscapeCellUnreachable(c) {
    if (c) unreachableEscapeCells.add(escapeCellKey(c));
}

function botInLava(bot) {
    if (!bot || !bot.entity) return false;
    if (bot.entity.isInLava) return true;
    if (typeof bot.blockAt !== 'function') return false;
    const a = bot.blockAt(bot.entity.position);
    const b = bot.blockAt(bot.entity.position.offset(0, 1, 0));
    return (a && a.name === 'lava') || (b && b.name === 'lava');
}

function stillEscapingHazard(bot) {
    return botInLava(bot) || nearBurnHazard(bot);
}

function canPathfind(bot) {
    return !!(bot && bot.pathfinder && typeof bot.pathfinder.getPathTo === 'function' && skills.goToPosition);
}

// Ranked dry ledges: lowest climb first, then nearest. 2-block headroom is already required
// by cellIsDrySafe. Cells that previously returned noPath are skipped so escape cycles.
export function listDrySafeCells(bot, r = 12) {
    if (!bot || !bot.entity || typeof bot.blockAt !== 'function') return [];
    const p = bot.entity.position.floored();
    const out = [];
    for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) for (let dy = -2; dy <= 2; dy++) {
        if (dx === 0 && dy === 0 && dz === 0) continue;
        const c = p.offset(dx, dy, dz);
        if (!cellIsDrySafe(bot, c)) continue;
        if (unreachableEscapeCells.has(escapeCellKey(c))) continue;
        const climb = Math.max(0, dy);
        const dist = dx * dx + dz * dz + dy * dy;
        out.push({ cell: c, climb, dist });
    }
    out.sort((a, b) => a.climb - b.climb || a.dist - b.dist);
    return out.map(x => x.cell);
}

function nextEscapeLedge(bot, lastSafe, lastSafeDim) {
    const ranked = listDrySafeCells(bot, 12);
    if (ranked.length) return ranked[0];
    const sameDim = lastSafeDim == null || lastSafeDim === (bot.game && bot.game.dimension);
    if (sameDim && lastSafe && !unreachableEscapeCells.has(escapeCellKey(lastSafe))) return lastSafe;
    return null;
}

export async function climbTowardLedge(bot, target, ms = CLIMB_BURST_MS) {
    if (!bot || typeof bot.setControlState !== 'function') return !stillEscapingHazard(bot);
    if (bot.pathfinder && typeof bot.pathfinder.setGoal === 'function') bot.pathfinder.setGoal(null);
    const end = Date.now() + ms;
    try {
        while (Date.now() < end && bot.health > 0 && stillEscapingHazard(bot) && !botAborted(bot)) {
            if (target && typeof bot.lookAt === 'function') {
                const aim = typeof target.offset === 'function' ? target.offset(0, 1.6, 0) : target;
                try { await raceAbort(bot, bot.lookAt(aim, true)); } catch (e) { /* keep swimming */ }
            }
            if (botAborted(bot)) break;
            bot.setControlState('forward', true);
            bot.setControlState('sprint', true);
            bot.setControlState('jump', true);
            await interruptibleSleep(bot, 100);
        }
    } finally {
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
        bot.setControlState('jump', false);
    }
    return !stillEscapingHazard(bot);
}

function heldBuildingBlock(bot) {
    if (!bot || !bot.inventory) return null;
    const items = typeof bot.inventory.items === 'function' ? bot.inventory.items() : [];
    return items.find(it => it && BUILDING_BLOCK.test(it.name)) || null;
}

export async function placeEscapeBlock(bot) {
    const item = heldBuildingBlock(bot);
    if (!item || typeof skills.placeBlock !== 'function') return false;
    const p = bot.entity.position.floored();
    const tryPlace = async (x, y, z, face) => {
        try { return !!(await skills.placeBlock(bot, item.name, x, y, z, face)); }
        catch (e) { return false; }
    };
    // Overwrite an adjacent lava cell / plant a step against a neighbouring wall.
    for (const [dx, , dz] of ESCAPE_DIRS) {
        const adj = p.offset(dx, 0, dz);
        const block = bot.blockAt(adj);
        if (!block) continue;
        if (block.name === 'lava' || block.name === 'air' || block.name === 'cave_air' || block.boundingBox === 'empty') {
            if (await tryPlace(adj.x, adj.y, adj.z, 'side')) return true;
        }
    }
    // Pillar: jump so the feet cell is free, then place under the bot if the floor is solid.
    const below = bot.blockAt(p.offset(0, -1, 0));
    if (below && below.boundingBox === 'block' && typeof bot.setControlState === 'function') {
        bot.setControlState('jump', true);
        await interruptibleSleep(bot, 250);
        if (botAborted(bot)) {
            bot.setControlState('jump', false);
            return false;
        }
        const placed = await tryPlace(p.x, p.y, p.z, 'bottom');
        bot.setControlState('jump', false);
        if (placed) return true;
    }
    return false;
}

function lavaBehind(bot, cell, dx, dz) {
    const beyond = cell.offset(dx, 0, dz);
    const names = [
        bot.blockAt(beyond),
        bot.blockAt(beyond.offset(0, -1, 0)),
        bot.blockAt(beyond.offset(0, 1, 0)),
    ];
    return names.some(b => b && (b.name === 'lava' || b.name === 'fire' || b.name === 'soul_fire'));
}

export async function digEscapeExit(bot) {
    if (typeof skills.breakBlockAt !== 'function' && typeof bot.dig !== 'function') return false;
    const p = bot.entity.position.floored();
    for (const [dx, , dz] of ESCAPE_DIRS) {
        for (const dy of [0, 1]) {
            const cell = p.offset(dx, dy, dz);
            const block = bot.blockAt(cell);
            if (!block || block.boundingBox !== 'block' || block.diggable === false) continue;
            if (/lava|fire|bedrock/.test(block.name)) continue;
            if (lavaBehind(bot, cell, dx, dz)) continue;
            try {
                // Direct dig: emergency escape cannot wait on pathfinder/equip (lava kills in seconds).
                if (typeof bot.dig === 'function') {
                    if (botAborted(bot)) return false;
                    await interruptibleDig(bot, block, true);
                    return true;
                }
                if (typeof skills.breakBlockAt === 'function') {
                    if (await skills.breakBlockAt(bot, cell.x, cell.y, cell.z)) return true;
                }
            } catch (e) { /* try the next face */ }
        }
    }
    return false;
}

// fix278: emergency escape uses a tight non-destructive path only. A timeout/partial
// must return immediately so physical climb/place/douse can run before burn death.
const EMERGENCY_PATH = skills.EMERGENCY_GOTO || { emergency: true, allowDestructive: false, pathfindTimeout: 1800 };

async function tryPathToLedge(bot, cell) {
    if (!cell || !canPathfind(bot) || botAborted(bot)) return false;
    try {
        const ok = await skills.goToPosition(bot, cell.x, cell.y, cell.z, 0, EMERGENCY_PATH);
        if (ok && !stillEscapingHazard(bot)) return true;
        markEscapeCellUnreachable(cell);
        return false;
    } catch (e) {
        markEscapeCellUnreachable(cell);
        return false;
    }
}

async function physicalHazardEscape(bot, lastSafe, lastSafeDim) {
    if (botAborted(bot)) return false;
    const ledge = nextEscapeLedge(bot, lastSafe, lastSafeDim);
    if (await climbTowardLedge(bot, ledge, CLIMB_BURST_MS)) return true;
    // Cycle remaining ledges with short climb bursts instead of retrying one cell.
    for (const cell of listDrySafeCells(bot, 12).slice(0, 3)) {
        if (botAborted(bot)) return false;
        if (ledge && escapeCellKey(cell) === escapeCellKey(ledge)) continue;
        if (await climbTowardLedge(bot, cell, CLIMB_BURST_MS)) return true;
    }
    if (!stillEscapingHazard(bot)) return true;
    if (botAborted(bot)) return false;
    if (await placeEscapeBlock(bot)) {
        const after = nextEscapeLedge(bot, lastSafe, lastSafeDim);
        if (await climbTowardLedge(bot, after, CLIMB_BURST_MS)) return true;
    }
    if (!stillEscapingHazard(bot)) return true;
    if (botAborted(bot)) return false;
    if (await digEscapeExit(bot)) {
        const after = nextEscapeLedge(bot, lastSafe, lastSafeDim);
        if (await climbTowardLedge(bot, after, CLIMB_BURST_MS)) return true;
    }
    return !stillEscapingHazard(bot);
}

// fix225: get out of lava toward the last safe cell: face it, sprint-jump-swim for up to 4 s (lava kills in ~5-8 s;
// pathfinding from inside lava often finds no route). Without a known safe cell, swim up and forward.
// fix275: cycle dry ledges and, when still in lava after the swim, use the physical climb/place/dig fallback.
export async function escapeLava(bot, target) {
    if (bot.pathfinder && typeof bot.pathfinder.setGoal === 'function') bot.pathfinder.setGoal(null);
    const inLava = () => botInLava(bot);
    const end = Date.now() + 4000;
    try {
        while (Date.now() < end && bot.health > 0 && inLava() && !botAborted(bot)) {
            if (target && typeof bot.lookAt === 'function') {
                const look = typeof target.offset === 'function' ? target.offset(0, 1.6, 0) : target;
                try { await raceAbort(bot, bot.lookAt(look, true)); } catch (e) { /* keep swimming */ }
            }
            if (botAborted(bot)) break;
            bot.setControlState('forward', true);
            bot.setControlState('sprint', true);
            bot.setControlState('jump', true);
            await interruptibleSleep(bot, 100);
        }
    } finally {
        bot.setControlState('forward', false); bot.setControlState('sprint', false); bot.setControlState('jump', false);
    }
    // Pathfinder often returns noPath from inside lava even when a ledge is one jump away.
    if (botAborted(bot)) {
        abortBotMotion(bot);
        return !inLava();
    }
    // Physical climb/place/douse applies to lava AND fire/magma edges. Live 25 Dec the
    // bot burned to death adjacent to lava (not tagged inLava) while goToPosition dug.
    if (inLava() || stillEscapingHazard(bot)) await physicalHazardEscape(bot, target, bot.game && bot.game.dimension);
    const dest = target || nextEscapeLedge(bot, target, bot.game && bot.game.dimension);
    if (!botAborted(bot) && dest && bot.entity.position.distanceTo(dest) > 1.5 && !inLava() && !stillEscapingHazard(bot)) {
        try { await skills.goToPosition(bot, dest.x, dest.y, dest.z, 0, EMERGENCY_PATH); } catch {}
    }
    if (!inLava() && !stillEscapingHazard(bot)) resetUnreachableEscapeCells();
    return !inLava() && !stillEscapingHazard(bot);
}

const HOT_CELL = /^(lava|fire|soul_fire)$/;
// fix274: magma/campfire burn too; treat them as hazards when escaping, not only lava/fire cells.
const BURN_HAZARD = /^(lava|fire|soul_fire|magma_block|campfire|soul_campfire)$/;
export const WATER_SEEK_RANGE = 16;
const BURN_NEIGHBORS = [[0, 0, 0], [0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];

function cellIsHot(block) {
    return !!(block && HOT_CELL.test(block.name));
}

function cellIsBurnHazard(block) {
    return !!(block && BURN_HAZARD.test(block.name));
}

// True when the bot occupies or stands next to fire/lava/magma/campfire.
export function nearBurnHazard(bot) {
    if (!bot || !bot.entity || typeof bot.blockAt !== 'function') return false;
    const p = bot.entity.position;
    for (const [dx, dy, dz] of BURN_NEIGHBORS) {
        if (cellIsBurnHazard(bot.blockAt(p.offset(dx, dy, dz)))) return true;
    }
    return false;
}

// Dry solid stand whose feet/head/floor are not burning and that is not next to a hazard.
export function onDryNonBurningGround(bot) {
    if (!bot || !bot.entity) return false;
    const block = bot.blockAt(bot.entity.position);
    const blockAbove = bot.blockAt(bot.entity.position.offset(0, 1, 0));
    if (!block || !blockAbove) return false;
    return isSafeStand(bot, block, blockAbove) && !nearBurnHazard(bot);
}

function hasWaterBucket(bot) {
    return !!(bot.inventory && bot.inventory.findInventoryItem && bot.inventory.findInventoryItem('water_bucket'));
}

function nearestWater(bot, range = WATER_SEEK_RANGE) {
    if (!mc.waterWorksHere(bot)) return null;
    try {
        return world.getNearestBlock(bot, 'water', range);
    } catch (e) {
        return null;
    }
}

function cellIsDrySafe(bot, c) {
    const below = bot.blockAt(c.offset(0, -1, 0));
    const feet = bot.blockAt(c);
    const head = bot.blockAt(c.offset(0, 1, 0));
    if (!below || !feet || !head) return false;
    if (below.boundingBox !== 'block' || BURN_HAZARD.test(below.name) || below.name === 'water') return false;
    if (BURN_HAZARD.test(feet.name) || BURN_HAZARD.test(head.name) || feet.name === 'water' || head.name === 'water') return false;
    if (feet.boundingBox === 'block' || head.boundingBox === 'block') return false;
    for (const [dx, dy, dz] of BURN_NEIGHBORS) {
        if (cellIsBurnHazard(bot.blockAt(c.offset(dx, dy, dz)))) return false;
    }
    return true;
}

// Nearest dry non-burning stand away from the current cell (used to leave fire/magma).
export function nearestDrySafeCell(bot, r = 12) {
    if (!bot || !bot.entity || typeof bot.blockAt !== 'function') return null;
    const p = bot.entity.position.floored();
    let best = null, bd = Infinity;
    for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) for (let dy = -2; dy <= 2; dy++) {
        if (dx === 0 && dy === 0 && dz === 0) continue;
        const c = p.offset(dx, dy, dz);
        if (!cellIsDrySafe(bot, c)) continue;
        if (unreachableEscapeCells.has(escapeCellKey(c))) continue;
        const d = dx * dx + dz * dz + dy * dy;
        if (d < bd) { bd = d; best = c; }
    }
    return best;
}

// Leave a burn hazard onto dry ground: cycle nearby safe ledges (never retry a noPath cell),
// then lastSafe, then physical climb/place/dig, then a bounded moveAway.
// Never used for residual afterburn on already-safe ground (that ping-ponged).
export async function escapeBurnHazard(bot, lastSafe, lastSafeDim) {
    const candidates = listDrySafeCells(bot, 12);
    // One tight non-destructive attempt. Cycling destructive searches burned the
    // live bot (HP 18→0 in 8 s) before physical escape could run.
    const first = candidates[0] || null;
    if (botAborted(bot)) return false;
    if (first && await tryPathToLedge(bot, first)) {
        resetUnreachableEscapeCells();
        return true;
    }
    if (!stillEscapingHazard(bot) && onDryNonBurningGround(bot)) {
        resetUnreachableEscapeCells();
        return true;
    }
    const sameDim = lastSafeDim === (bot.game && bot.game.dimension);
    if (!first && sameDim && lastSafe && bot.entity.position.distanceTo(lastSafe) > 1.5) {
        if (await tryPathToLedge(bot, lastSafe)) {
            resetUnreachableEscapeCells();
            return true;
        }
    }
    if (stillEscapingHazard(bot) || botInLava(bot) || mc.isBurning(bot)) {
        if (await physicalHazardEscape(bot, lastSafe, lastSafeDim)) {
            resetUnreachableEscapeCells();
            return true;
        }
    }
    if (!botAborted(bot)) {
        try { await skills.moveAway(bot, 8, EMERGENCY_PATH); } catch (e) { /* report via return */ }
    }
    const safe = onDryNonBurningGround(bot);
    if (safe) resetUnreachableEscapeCells();
    return safe;
}

export async function seekNearbyWater(bot, range = WATER_SEEK_RANGE) {
    if (botAborted(bot)) return false;
    const water = nearestWater(bot, range);
    if (!water || !water.position) return false;
    const pos = water.position;
    try {
        return !!(await skills.goToPosition(bot, pos.x, pos.y, pos.z, 0.2, EMERGENCY_PATH));
    } catch (e) {
        return false;
    }
}

// True when a running self_preservation action must surface instead of retreating.
export function underwaterNeedsAir(bot) {
    if (!bot || inLavaOrFire(bot)) return false;
    return headUnderwaterNow(bot) || !!(bot.entity && bot.entity.isInWater && drowningEmergency(bot));
}

// Head underwater with air already dropping / low: interrupt and surface.
export function needsEmergencySurface(bot) {
    if (!underwaterNeedsAir(bot) && !(bot && bot.entity && bot.entity.isInWater)) return false;
    if (inLavaOrFire(bot)) return false;
    if (!(headUnderwaterNow(bot) || (bot.entity && bot.entity.isInWater))) return false;
    if (drowningEmergency(bot)) return true;
    return typeof bot.oxygenLevel === 'number' && bot.oxygenLevel < 18;
}

export async function surfaceForAir(bot) {
    if (!bot) return false;
    try { if (bot.pathfinder && typeof bot.pathfinder.setGoal === 'function') bot.pathfinder.setGoal(null); } catch (e) { /* mock */ }
    const startY = bot.entity && bot.entity.position ? bot.entity.position.y : 0;
    const startAir = typeof bot.oxygenLevel === 'number' ? bot.oxygenLevel : null;
    let lastProgress = Date.now();
    let lastY = startY;
    try {
        await skills.swimToSurface(bot);
    } catch (e) { /* jump loop below still runs */ }
    while (bot.health > 0 && !bot.interrupt_code && !botAborted(bot)) {
        if (!headUnderwaterNow(bot) && !(bot.entity && bot.entity.isInWater && typeof bot.oxygenLevel === 'number' && bot.oxygenLevel < 18)) break;
        const y = bot.entity && bot.entity.position ? bot.entity.position.y : lastY;
        const air = typeof bot.oxygenLevel === 'number' ? bot.oxygenLevel : startAir;
        if (y > lastY + 0.2 || (startAir != null && air != null && air > startAir)) {
            lastProgress = Date.now();
            lastY = y;
        }
        if (Date.now() - lastProgress >= SURFACE_STALL_MS) break;
        try { bot.setControlState('jump', true); } catch (e) { /* mock */ }
        await interruptibleWaitTicks(bot, 5);
        await interruptibleSleep(bot, 50);
    }
    try { bot.setControlState('jump', false); } catch (e) { /* mock */ }
    if (botAborted(bot)) abortBotMotion(bot);
    return !headUnderwaterNow(bot);
}

// harness:surface air / drowning recovery — self_preservation must not cancel these underwater.
export function isSurfaceRecoveryAction(label) {
    const s = String(label || '');
    return /(?:^|:)surface(?:\s+air)?$/i.test(s) || /surface air/i.test(s) || /swimToSurface/i.test(s);
}

export function isSurfaceRecoveryRunning(agent) {
    const bot = agent && agent.bot;
    const label = String(agent && agent.actions && agent.actions.currentActionLabel || '');
    return isSurfaceRecoveryAction(label) || !!(bot && bot._surfaceRecovery);
}

// fix276: jump-assist and refuse to interrupt while a surface/drown recovery is in flight.
export function shouldHoldSurfaceRecovery(agent) {
    const bot = agent && agent.bot;
    if (!bot || !isSurfaceRecoveryRunning(agent)) return false;
    if (inLavaOrFire(bot) || mc.isBurning(bot)) return false;
    return headUnderwaterNow(bot);
}

// Place water at the feet by using the bucket on the block below (the bot's own cell
// cannot be targeted — fix134). Nether water evaporates, so this is Overworld/End only.
export async function douseWithWater(bot) {
    if (!mc.waterWorksHere(bot)) return false;
    const item = bot.inventory && bot.inventory.findInventoryItem && bot.inventory.findInventoryItem('water_bucket');
    if (!item) return false;
    const below = bot.blockAt(bot.entity.position.offset(0, -1, 0));
    if (!below || !below.position) return false;
    try {
        if (bot.equip) await bot.equip(item, 'hand');
        if (bot.lookAt) await bot.lookAt(below.position.offset(0.5, 1, 0.5), true);
        if (bot.activateItem) await bot.activateItem();
        await interruptibleSleep(bot, 250);
        if (botAborted(bot)) return false;
        const empty = bot.inventory.findInventoryItem && bot.inventory.findInventoryItem('bucket');
        if (empty && bot.equip && bot.activateItem) {
            await bot.equip(empty, 'hand');
            const water = bot.blockAt(bot.entity.position);
            if (water && water.name === 'water' && bot.lookAt) await bot.lookAt(water.position.offset(0.5, 0.5, 0.5), true);
            await bot.activateItem();
        }
        return true;
    } catch (e) {
        return false;
    }
}

// Emergency water MLG: look straight down and empty the bucket before landing.
export async function mlgWater(bot) {
    if (!mc.waterWorksHere(bot)) return false;
    const item = bot.inventory && bot.inventory.findInventoryItem && bot.inventory.findInventoryItem('water_bucket');
    if (!item) return false;
    try {
        if (bot.equip) await bot.equip(item, 'hand');
        if (bot.look) await bot.look(bot.entity.yaw || 0, -1.5, true);
        if (bot.activateItem) await bot.activateItem();
        return true;
    } catch (e) {
        return false;
    }
}

function fallingHard(bot, fallStartY) {
    const e = bot.entity;
    if (!e || e.onGround) return false;
    const vy = e.velocity && typeof e.velocity.y === 'number' ? e.velocity.y : 0;
    const dropped = typeof fallStartY === 'number' ? fallStartY - e.position.y : 0;
    // Fall damage starts at 4 blocks. A normal jump never drops that far, so MLG
    // must not fire on every hop (that would empty the water bucket constantly).
    return dropped >= 4 && vy < -0.5;
}

const SUFFOCATE_SKIP = /leaves|glass|_slab|_stairs|fence|_wall|pane|carpet|torch|button|pressure_plate|sign|banner|sapling|flower|mushroom/;

// fix120: when to fight for air. bot.oxygenLevel is the air supply in breath units, max 20
// (mineflayer breath.js: Math.round(air / 15)); the game spends it over 300 ticks (~15 s) and
// deals drowning damage at 0 (minecraft.wiki/w/Drowning#Air_supplies). It is undefined until the
// first air-supply metadata packet (never submerged), which is not an emergency.
//
// fix270: live 24 Dec — 23 drowning deaths in 22 hours. The old threshold (half supply, 10/20)
// was too late: by the time the emergency triggered, pathfinder navigation was holding the bot
// underwater and the jump-swim climb couldn't complete in time. Raising the threshold to 14/20
// (70% air remaining) gives ~10.5 s to escape — enough for deeper water and blocked shore exits.
// A critical threshold at 8/20 triggers more aggressive surfacing (see below).
export const AIR_SUPPLY_MAX = 20;
export const AIR_EMERGENCY = 14;        // fix270: raised from 10 to 14 (70% air)
export const AIR_CRITICAL = 8;          // fix270: last-resort threshold, more aggressive surfacing
export function drowningEmergency(bot) {
    return typeof bot.oxygenLevel === 'number' && bot.oxygenLevel <= AIR_EMERGENCY;
}
export function drowningCritical(bot) {
    return typeof bot.oxygenLevel === 'number' && bot.oxygenLevel <= AIR_CRITICAL;
}

// fix206 (live icefox2000, 27 Nov 2026): drownings at the shore hotspot -173,4x,10x while the
// dried_kelp food chain worked the coast. fix120's reflex (emergency jump-surfacing at half air
// plus the passive jump assist) only matched a head block named 'water'. A head inside a
// WATERLOGGED block — slab, stairs, fence, pane, wall, e.g. the flooded ruins and seabed
// structures on that shore — is also filled with water: waterlogging keeps water in the block's
// space (minecraft.wiki/w/Waterlogging) and air drains whenever the head block contains water
// (minecraft.wiki/w/Drowning#Air_supplies). minecraft-data 3.x marks exactly these blocks with a
// waterlogged state (probe: stone_slab/stone_stairs/oak_fence/glass_pane/cobblestone_wall all
// carry it), and prismarine-block exposes it as block.isWaterlogged
// (prismarine-block/index.js:197). With such a block over the head fix120 was dead code.
// (Kelp is NOT in that class: its blockstate has no waterlogged property — kelp cells replace
// the water block, so the kelp deaths were plain-water submersion.)
export function submergedHead(block) {
    return blockHoldsBreath(block);
}

export { headUnderwaterNow, blockHoldsBreath };

async function say(agent, message) {
    agent.bot.modes.behavior_log += message + '\n';
    if (agent.shut_up || !settings.narrate_behavior) return;
    agent.openChat(message);
}

// a mode is a function that is called every tick to respond immediately to the world
// it has the following fields:
// on: whether 'update' is called every tick
// active: whether an action has been triggered by the mode and hasn't yet finished
// paused: whether the mode is paused by another action that overrides the behavior (eg followplayer implements its own self defense)
// update: the function that is called every tick (if on is true)
// when a mode is active, it will trigger an action to be performed but won't wait for it to return output

// the order of this list matters! first modes will be prioritized
// while update functions are async, they should *not* be awaited longer than ~100ms as it will block the update loop
// to perform longer actions, use the execute function which won't block the update loop
const modes_list = [
    {
        name: 'self_preservation',
        description: 'Respond to drowning, burning, and damage at low health. Interrupts all actions.',
        interrupts: ['all'],
        on: true,
        active: false,
        lastSafe: null, // fix243: filled by update(); null until a safe stand is recorded
        lastSafeDim: null, // fix243: dimension of lastSafe — a safe cell is only a destination in its own dimension
        lastBurnFleeFrom: null, // fix274: origin of the last hazard flee, used to refuse a bounce-back
        fallStartY: null,
        fall_blocks: ['sand', 'gravel', 'concrete_powder'], // includes matching substrings like 'sandstone' and 'red_sand'
        update: async function (agent) {
            const bot = agent.bot;
            const block = bot.blockAt(bot.entity.position);
            const blockAbove = bot.blockAt(bot.entity.position.offset(0, 1, 0));
            // fix65: an unloaded cell is unknown, not air (dc520a9 faked air to stop a null crash): water, falling blocks and
            // fire are judged only on loaded cells; the damage branch below needs no block and always runs
            const cellsKnown = !!block && !!blockAbove;
            // fix225: remember the last cell where the bot stood safely (on solid ground, no lava/fire at feet or
            // head), so a lava escape heads back there instead of a random moveAway (3 lava deaths on 3-4 Dec,
            // last at 00:23 GMT in the nether: "could not move away ... no traversable route").
            // fix243: remember the DIMENSION with the cell — a safe stand in the overworld is not a direction to
            // run to once the bot stands in nether lava (a cross-dim lastSafe made escapeLava face a meaningless
            // way and burn out; live 4 Dec, nether).
            if (cellsKnown && isSafeStand(bot, block, blockAbove)) {
                this.lastSafe = bot.entity.position.clone();
                this.lastSafeDim = bot.game && bot.game.dimension;
            }
            if (bot.entity.onGround) this.fallStartY = bot.entity.position.y;
            else if (this.fallStartY == null) this.fallStartY = bot.entity.position.y;
            // fix274/fix276: an active surface-air / drowning-recovery step must finish while the
            // head is underwater. Interrupting it (live: VERIFY surface air INTERRUPTED by
            // mode:self_preservation in 0.1s, head still under water) cancelled the only action
            // that was getting air back. Detect submersion the same way the harness does
            // (eye cell, bubble columns, waterlogged) — feet+1 named 'water' missed live heads.
            if (shouldHoldSurfaceRecovery(agent)) {
                // Jumping mid-dig walks the escape target out of reach and aborts bot.dig().
                if (!bot._escapeDigging && (!bot.pathfinder || !bot.pathfinder.goal || (typeof bot.oxygenLevel === 'number' && bot.oxygenLevel < 16))) {
                    bot.setControlState('jump', true);
                }
                return;
            }
            if (headUnderwaterNow(bot) || (cellsKnown && submergedHead(blockAbove))) {
                // fix120: emergency surfacing. The old assist below only helped when no path was
                // running, so a pathfinder route across open water stayed submerged and drowned the
                // bot (live 15 Nov 2026: death at -174,51,106 during a replayed goToNearestBlock,
                // oxygen 4 -> -1; self_preservation's interrupt could not unwind the raw tick wait
                // until fix120 made waitForTicks interruptible). bot.oxygenLevel is the air supply
                // in breath units, max 20 (mineflayer breath.js: metadata air / 15); Minecraft
                // spends it over 300 ticks (~15 s) and deals drowning damage at 0
                // (minecraft.wiki/w/Drowning#Air_supplies).
                //
                // fix270 (live 24 Dec: 23 drowning deaths): AIR_EMERGENCY (14/20) interrupts
                // pathfinder early so a route cannot pin the bot underwater. Surfacing uses
                // swimToSurface (jump + dig out of a sealed column) and then keeps jumping until
                // the head is in air — a tick cap would abort while still submerged.
                // fix277: interrupt and surface whenever the head is under and air is
                // dropping / already low — not only at the old 14/20 line. A swimming
                // relocate at oxygen 16-17 was otherwise left to drown after a later
                // self_preservation interrupt ran moveAway instead of swimToSurface.
                if (drowningEmergency(bot) || needsEmergencySurface(bot)
                    || (headUnderwaterNow(bot) && mc.shouldDisengage(bot))) {
                    execute(this, agent, async () => {
                        await surfaceForAir(bot);
                    });
                }
                // Passive jump assist: no path running, or air already dropping while a path
                // holds the bot under (pathfinder cannot swim). Does not interrupt the action.
                else if (!bot.pathfinder.goal || (typeof bot.oxygenLevel === 'number' && bot.oxygenLevel < 16)) {
                    bot.setControlState('jump', true);
                }
            }
            else if (cellsKnown && this.fall_blocks.some(name => blockAbove.name.includes(name))) {
                execute(this, agent, async () => {
                    if (underwaterNeedsAir(bot)) { await surfaceForAir(bot); return; }
                    await skills.moveAway(bot, 2);
                });
            }
            else if (cellsKnown && blockAbove.boundingBox === 'block' && blockAbove.name !== 'air' && !SUFFOCATE_SKIP.test(blockAbove.name)) {
                // Suffocation: head inside a solid cell (gravel already handled above). Dig out
                // or step away; standing still drains health (2 suffocation deaths on 24 Dec).
                execute(this, agent, async () => {
                    if (underwaterNeedsAir(bot)) { await surfaceForAir(bot); return; }
                    try { if (bot.dig && blockAbove.diggable !== false) await interruptibleDig(bot, blockAbove, true); } catch (e) { /* move away still runs */ }
                    if (!botAborted(bot)) await skills.moveAway(bot, 2);
                });
            }
            else if (fallingHard(bot, this.fallStartY)) {
                execute(this, agent, async () => { await mlgWater(bot); });
            }
            else if ((cellsKnown && (cellIsHot(block) || cellIsHot(blockAbove) || nearBurnHazard(bot))) || mc.isBurning(bot)) {
                // fix243 (live icefox2000, 4 Dec, nether — ≥3 lava deaths, health drained 15→0 each time):
                // with a water bucket held this branch used to place water into the cell the bot itself
                // occupied — and that place can never succeed: placeBlock refuses the bot's own cell (fix134;
                // the server rejects placements intersecting the bot's hitbox). It also SHADOWED the escape
                // branches below, so the bot re-fired the doomed place every tick and burned to death in
                // place (live log 4 Dec: repeated "cannot place water_bucket … the bot itself occupies that
                // cell" at (-23,87,3) and (-11,69,36), health 15→0, "tried to swim in lava", died; without a
                // bucket the escape below ran and worked). Water cannot fix being INSIDE lava/fire; leaving
                // can. So burn in lava now always flees: escapeLava toward lastSafe when one is known ON THIS
                // DIMENSION (a cross-dim lastSafe points to a meaningless way), else up-and-forward.
                // After leaving lava the bot can still be on fire on solid ground — douse then.
                //
                // fix274 (live 25 Dec, icefox burn death 03:10:49 GMT): on-fire with an empty bucket
                // fired moveAway(5) ~11 times (~every 1.3s), bouncing (-8,-54,-4) <-> (-13,-54,-3)
                // until HP 19→0. Residual afterburn on dry ground kept matching isBurning, and
                // moveAway inverted back toward the previous cell. Seek reachable water first;
                // escape onto dry ground only while still in/adjacent to the hazard; once already
                // on dry non-burning ground with no water nearby, wait the afterburn out.
                const inLava = (cellsKnown && (block.name === 'lava' || blockAbove.name === 'lava'))
                    || !!(bot.entity && bot.entity.isInLava);
                if (inLava) {
                    say(agent, 'I\'m on fire!');
                    const sameDim = this.lastSafeDim === (bot.game && bot.game.dimension);
                    const target = sameDim ? this.lastSafe : null;
                    execute(this, agent, async () => {
                        if (underwaterNeedsAir(bot) && !inLavaOrFire(bot)) { await surfaceForAir(bot); return; }
                        await escapeLava(bot, target);
                        if (!botAborted(bot) && mc.isBurning(bot)) await douseWithWater(bot);
                    });
                }
                else {
                    const inHazard = cellsKnown && (cellIsHot(block) || cellIsHot(blockAbove) || nearBurnHazard(bot));
                    const dryAfterburn = !inHazard && onDryNonBurningGround(bot) && mc.isBurning(bot);
                    const canDouse = hasWaterBucket(bot) && mc.waterWorksHere(bot);
                    const waterNear = dryAfterburn && !canDouse ? nearestWater(bot, WATER_SEEK_RANGE) : null;
                    // Residual afterburn on dry ground, empty bucket, no reachable water: do not
                    // interrupt and do not moveAway — that was the ping-pong death loop.
                    if (dryAfterburn && !canDouse && !waterNear) {
                        return;
                    }
                    say(agent, 'I\'m on fire!');
                    const lastSafe = this.lastSafe;
                    const lastSafeDim = this.lastSafeDim;
                    const fleeFrom = this.lastBurnFleeFrom;
                    execute(this, agent, async () => {
                        if (underwaterNeedsAir(bot)) { await surfaceForAir(bot); return; }
                        if (await douseWithWater(bot)) {
                            say(agent, 'Doused the fire with a water bucket.');
                            return;
                        }
                        if (await seekNearbyWater(bot, WATER_SEEK_RANGE)) {
                            say(agent, 'Found some water, ahhhh that\'s better!');
                            return;
                        }
                        // Still in or next to the hazard: leave onto dry ground. Already safe: stop.
                        if (!nearBurnHazard(bot) && onDryNonBurningGround(bot)) return;
                        const origin = bot.entity.position.clone();
                        await escapeBurnHazard(bot, lastSafe, lastSafeDim);
                        // Anti-oscillation: if the flee landed back on the previous origin, step
                        // farther once instead of bouncing between the same two cells.
                        if (!botAborted(bot) && fleeFrom && bot.entity.position.distanceTo(fleeFrom) < 2
                            && origin.distanceTo(bot.entity.position) >= 1
                            && nearBurnHazard(bot)) {
                            try { await skills.moveAway(bot, 12); } catch (e) { /* bounded */ }
                        }
                        this.lastBurnFleeFrom = origin;
                    });
                }
            }
            else if (mc.shouldDisengage(bot)) {
                say(agent, 'I\'m dying!');
                execute(this, agent, async () => {
                    // fix276/fix277: pathfinder has no liquid moves. Underwater, moveAway
                    // reports "no traversable route" and the bot sits until it drowns.
                    // Surfacing must win over generic retreat whenever the head is wet
                    // or air is dropping (live: self_preservation interrupted a swimming
                    // relocate at (-175,-31,93) and surface air never ran).
                    if (underwaterNeedsAir(bot) || headUnderwaterNow(bot)) {
                        await surfaceForAir(bot);
                        return;
                    }
                    await skills.moveAway(bot, 20);
                });
            }
            else if (agent.isIdle()) {
                bot.clearControlStates(); // clear jump if not in danger or doing anything else
            }
        }
    },
    {
        name: 'unstuck',
        description: 'Attempt to get unstuck when in the same place for a while. Interrupts some actions.',
        interrupts: ['all'],
        on: true,
        active: false,
        prev_location: null,
        distance: 2,
        stuck_time: 0,
        last_time: Date.now(),
        max_stuck_time: 20,
        prev_dig_block: null,
        update: async function (agent) {
            if (agent.isIdle()) { 
                this.prev_location = null;
                this.stuck_time = 0;
                return; // don't get stuck when idle
            }
            const bot = agent.bot;
            const cur_dig_block = bot.targetDigBlock;
            if (cur_dig_block && !this.prev_dig_block) {
                this.prev_dig_block = cur_dig_block;
            }
            if (this.prev_location && this.prev_location.distanceTo(bot.entity.position) < this.distance && cur_dig_block == this.prev_dig_block) {
                this.stuck_time += (Date.now() - this.last_time) / 1000;
            }
            else {
                this.prev_location = bot.entity.position.clone();
                this.stuck_time = 0;
                this.prev_dig_block = null;
            }
            const label = agent.actions?.currentActionLabel || '';
            const storing = /Store items|deposit|toss|clutter|chest|housekeeping/i.test(label);   // fix3: storage work stands still on purpose
            // fix189: shelterNow stands still inside a sealed pocket waiting for morning, then
            // breaks out itself; interrupting it with moveAway cannot work (the pathfinder plans
            // routes, never mines) and left icefox entombed at (-36, 77, 118) on 25 Nov.
            // fix228: the harness shelter step (label "harness:shelter night") waits in place the same way.
            const sheltering = /night_shelter|^harness:shelter/i.test(label);
            let max_stuck_time = cur_dig_block?.name === 'obsidian' ? this.max_stuck_time * 2 : this.max_stuck_time;
            if (storing) max_stuck_time = Math.max(max_stuck_time, 120);
            // MC night spans at most 10000 ticks = 500 s (bot.time docs; the 13000-23000 window in
            // modes.js) plus the break-out, so 600 s covers the whole shelter protocol.
            if (sheltering) max_stuck_time = Math.max(max_stuck_time, 600);
            // harness collect/pour steps dig in place on purpose (obsidian ~9 s/block, several blocks per step); the
            // harness bounds them itself (step timeouts + interruptible), so unstuck waits longer before cutting them.
            if (/^harness:(collect|pour|fill|special)/.test(label)) max_stuck_time = Math.max(max_stuck_time, 90);
            if (storing && this.stuck_time > this.max_stuck_time && !this._warnedStoring) { console.log(`[unstuck] not interrupting storage action "${label}" until ${max_stuck_time}s`); this._warnedStoring = true; }
            if (!storing) this._warnedStoring = false;
            if (this.stuck_time > max_stuck_time) {
                say(agent, 'I\'m stuck!');
                this.stuck_time = 0;
                execute(this, agent, async () => {
                    // fix74: no fixed 10 s stop. b2e2338 added it (with the kill raised 10 s -> 30 s) before moveAway's walk had any
                    // no-progress check; since fix66 moveAway -> goToGoal -> watchPathing stops a step that runs longer than every
                    // completed step of its kind (learned, utils/movement_model.js), so a moveAway that is not getting anywhere is
                    // already stopped on learned evidence, and one that is getting somewhere is no longer cut at an arbitrary 10 s
                    const crashTimeout = setTimeout(() => { agent.cleanKill("Got stuck and couldn't get unstuck") }, 30000);
                    try { await skills.moveAway(bot, 5); }
                    finally { clearTimeout(crashTimeout); }
                    if (bot.interrupt_code) { say(agent, 'Still stuck, giving up on unsticking for now.'); return; }
                    say(agent, 'I\'m free.');
                });
            }
            this.last_time = Date.now();
        },
        unpause: function () {
            this.prev_location = null;
            this.stuck_time = 0;
            this.prev_dig_block = null;
        }
    },
    {
        name: 'night_shelter',
        description: 'When idle at night outdoors with a hostile mob within 24 blocks, take shelter (bed or wall in).',
        interrupts: [],
        on: true,
        active: false,
        last: 0,
        update: async function (agent) {
            const t = agent.bot.time.timeOfDay;
            if (t < 13000 || t > 23000 || Date.now() - this.last < 60000) return;
            const enemy = world.getNearestEntityWhere(agent.bot, entity => mc.isHostile(entity), 24);
            if (!enemy) return;
            this.last = Date.now();
            say(agent, `Night and a ${enemy.name} nearby, taking shelter.`);
            execute(this, agent, async () => { await skills.shelterNow(agent.bot); });
        }
    },
    {
        name: 'cowardice',
        description: 'Run away from enemies. Interrupts all actions.',
        interrupts: ['all'],
        on: true,
        active: false,
        update: async function (agent) {
            const enemy = world.getNearestEntityWhere(agent.bot, entity => mc.isHostile(entity), 16);
            if (enemy && await world.isClearPath(agent.bot, enemy)) {
                say(agent, `Aaa! A ${enemy.name.replace("_", " ")}!`);
                execute(this, agent, async () => {
                    await skills.avoidEnemies(agent.bot, 24);
                });
            }
        }
    },
    {
        name: 'self_defense',
        description: 'Attack nearby enemies. Interrupts all actions.',
        interrupts: ['all'],
        on: true,
        active: false,
        update: async function (agent) {
            const bot = agent.bot;
            // fix246 R3: do not START a fight we cannot win. Same one-shot-kill rule as self_preservation's
            // dying branch and defendSelf's disengage: if a mob that can end us is actively hitting us
            // (Magma Cubes on lava, the invulnerable disguised "Figures"), flee (moveAway 20) instead of
            // chasing with a shielded/off-hand-less bot — the fight-then-flee handoff was exactly where
            // run 611 died (health 3->0 while a mode handoff waited on defendSelf).
            if (mc.shouldDisengage(bot)) {
                say(agent, 'Too strong for me right now — running.');
                execute(this, agent, async () => {
                    await skills.moveAway(bot, 20);
                });
                return;
            }
            const enemy = world.getNearestEntityWhere(agent.bot, entity => mc.isHostile(entity), 12);
            if (!enemy) return;
            // High-damage / custom threats: if we are already hurt, flee instead of closing
            // to melee. Clear-path is not required to run — waiting on A* while a Figure
            // hits is how the 24 Dec deaths happened.
            if (bot.health <= 10 && bot.lastDamageTime && Date.now() - bot.lastDamageTime < 4000) {
                say(agent, `Too dangerous to fight ${enemy.name} — running.`);
                execute(this, agent, async () => {
                    await skills.moveAway(bot, 20);
                });
                return;
            }
            if (await world.isClearPath(agent.bot, enemy)) {
                say(agent, `Fighting ${enemy.name}!`);
                execute(this, agent, async () => {
                    await skills.defendSelf(agent.bot, 12);
                });
            }
        }
    },
    {
        name: 'hunting',
        description: 'Hunt nearby animals when idle.',
        interrupts: ['action:followPlayer'],
        on: true,
        active: false,
        update: async function (agent) {
            const huntable = world.getNearestEntityWhere(agent.bot, entity => mc.isHuntable(entity), 8);
            if (huntable && await world.isClearPath(agent.bot, huntable)) {
                execute(this, agent, async () => {
                    say(agent, `Hunting ${huntable.name}!`);
                    await skills.attackEntity(agent.bot, huntable);
                });
            }
        }
    },
    {
        name: 'item_collecting',
        description: 'Collect nearby items when idle.',
        interrupts: ['action:followPlayer'],
        on: true,
        active: false,

        wait: 2, // number of seconds to wait after noticing an item to pick it up
        prev_item: null,
        noticed_at: -1,
        update: async function (agent) {
            let item = world.getNearestEntityWhere(agent.bot, entity => entity.name === 'item', 8);
            let empty_inv_slots = agent.bot.inventory.emptySlotCount();
            if (item && item !== this.prev_item && await world.isClearPath(agent.bot, item) && empty_inv_slots > 1) {
                if (this.noticed_at === -1) {
                    this.noticed_at = Date.now();
                }
                if (Date.now() - this.noticed_at > this.wait * 1000) {
                    say(agent, `Picking up item!`);
                    this.prev_item = item;
                    execute(this, agent, async () => {
                        await skills.pickupNearbyItems(agent.bot);
                    });
                    this.noticed_at = -1;
                }
            }
            else {
                this.noticed_at = -1;
            }
        }
    },
    {
        name: 'torch_placing',
        description: 'Place torches when idle and there are no torches nearby.',
        interrupts: ['action:followPlayer'],
        on: true,
        active: false,
        cooldown: 5,
        last_place: Date.now(),
        update: function (agent) {
            if (world.shouldPlaceTorch(agent.bot)) {
                if (Date.now() - this.last_place < this.cooldown * 1000) return;
                execute(this, agent, async () => {
                    const pos = agent.bot.entity.position;
                    await skills.placeBlock(agent.bot, 'torch', pos.x, pos.y, pos.z, 'bottom', true);
                });
                this.last_place = Date.now();
            }
        }
    },
    {
        name: 'elbow_room',
        description: 'Move away from nearby players when idle.',
        interrupts: ['action:followPlayer'],
        on: true,
        active: false,
        distance: 0.5,
        update: async function (agent) {
            const player = world.getNearestEntityWhere(agent.bot, entity => entity.type === 'player', this.distance);
            if (player) {
                execute(this, agent, async () => {
                    // wait a random amount of time to avoid identical movements with other bots
                    const wait_time = Math.random() * 1000;
                    await new Promise(resolve => setTimeout(resolve, wait_time));
                    if (player.position.distanceTo(agent.bot.entity.position) < this.distance) {
                        await skills.moveAwayFromEntity(agent.bot, player, this.distance);
                    }
                });
            }
        }
    },
    {
        name: 'idle_staring',
        description: 'Animation to look around at entities when idle.',
        interrupts: [],
        on: true,
        active: false,

        staring: false,
        last_entity: null,
        next_change: 0,
        update: function (agent) {
            const entity = agent.bot.nearestEntity();
            let entity_in_view = entity && entity.position.distanceTo(agent.bot.entity.position) < 10 && entity.name !== 'enderman';
            if (entity_in_view && entity !== this.last_entity) {
                this.staring = true;
                this.last_entity = entity;
                this.next_change = Date.now() + Math.random() * 1000 + 4000;
            }
            if (entity_in_view && this.staring) {
                let isbaby = entity.type !== 'player' && entity.metadata[16];
                let height = isbaby ? entity.height/2 : entity.height;
                agent.bot.lookAt(entity.position.offset(0, height, 0));
            }
            if (!entity_in_view)
                this.last_entity = null;
            if (Date.now() > this.next_change) {
                // look in random direction
                this.staring = Math.random() < 0.3;
                if (!this.staring) {
                    const yaw = Math.random() * Math.PI * 2;
                    const pitch = (Math.random() * Math.PI/2) - Math.PI/4;
                    agent.bot.look(yaw, pitch, false);
                }
                this.next_change = Date.now() + Math.random() * 10000 + 2000;
            }
        }
    },
    {
        name: 'cheat',
        description: 'Use cheats to instantly place blocks and teleport.',
        interrupts: [],
        on: false,
        active: false,
        update: function (agent) { /* do nothing */ }
    }
];

// fix261: no-progress backoff for modes. Live 17 Dec (icefox at (0,32,3) in abh:void since
// ~yesterday evening): mode:self_defense (vs an unhurtable mannequin, ~21 s each) and
// mode:unstuck ("no traversable route") kept interrupting the harness's decided action
// (leaveDim sneak) forever, so leaveDim never ran and the bot never left the dimension.
//
// A mode run that ends without moving (beyond NO_PROGRESS_EPSILON), without any health
// change (bot or target), is fruitless: it cannot be improving world state. After
// NO_PROGRESS_LIMIT consecutive fruitless runs, that mode is suppressed for
// NO_PROGRESS_SUPPRESS_MS so the harness's decided action can run. Any progress (movement,
// damage dealt or taken) resets the counter — real combat always counts as progress, so a
// fight is never suppressed.
export const NO_PROGRESS_EPSILON = 0.5;     // blocks: less movement than this over a whole run = not moving
export const NO_PROGRESS_LIMIT = 3;         // consecutive fruitless runs before suppression
export const NO_PROGRESS_SUPPRESS_MS = 60000; // suppression duration (~60 s)

// fix261: snapshot the state a mode run is judged on (position, bot health, target health).
// The target-health read is best-effort: it only exists to count "damage dealt" as progress,
// and it requires the bot to support an entity scan (bot.nearestEntity). A bot without that
// capability (e.g. the minimal test mocks) degrades to position + health only. A measurement
// must never abort a mode run — guarding it the same way as the optional bot.entity below.
export function snapshotState(bot) {
    let targetHealth = null;
    if (typeof bot.nearestEntity === 'function') {
        const target = world.getNearestEntityWhere(bot, entity => mc.isHostile(entity), 12);
        if (target) targetHealth = target.health;
    }
    return {
        pos: bot.entity ? bot.entity.position.clone() : null,
        health: bot.health,
        targetHealth
    };
}

// fix261: true when the mode run moved the bot, changed the bot's health, or changed the
// target's health — i.e. the run did something real (combat damage dealt or taken included)
export function madeProgress(before, after) {
    if (before.pos && after.pos && before.pos.distanceTo(after.pos) > NO_PROGRESS_EPSILON) return true;
    if (before.health !== after.health) return true;
    return before.targetHealth !== after.targetHealth;
}

// fix261: a mode is suppressed (no update, no execute) until suppressedUntil passes
export function isSuppressed(mode) {
    return !!(mode.suppressedUntil && Date.now() < mode.suppressedUntil);
}

// fix261: judge a completed (non-interrupted) mode run. A run that made no progress increments
// the per-mode fruitless counter; once the counter reaches NO_PROGRESS_LIMIT the mode is
// suppressed for NO_PROGRESS_SUPPRESS_MS (counter resets). Any progress (movement, damage
// dealt/taken) resets the counter, so real combat or forward movement never triggers backoff.
// Returns { fruitless, suppressed }.
export function judgeFruitless(mode, before, after) {
    if (madeProgress(before, after)) {
        mode.fruitlessCount = 0;
        return { fruitless: false, suppressed: false };
    }
    mode.fruitlessCount = (mode.fruitlessCount || 0) + 1;
    if (mode.fruitlessCount >= NO_PROGRESS_LIMIT) {
        mode.fruitlessCount = 0;
        mode.suppressedUntil = Date.now() + NO_PROGRESS_SUPPRESS_MS;
        return { fruitless: true, suppressed: true };
    }
    return { fruitless: true, suppressed: false };
}

export async function execute(mode, agent, func, timeout=-1) {
    // fix276: no mode may preempt surface-air / drown recovery while the head is underwater
    // (unless burning/lava, which cannot happen with the head in water). The update() guard
    // alone was not enough: a later branch (shouldDisengage → moveAway) still called execute.
    if (shouldHoldSurfaceRecovery(agent)) {
        return;
    }
    if (agent.self_prompter.isActive())
        agent.self_prompter.stopLoop();
    let interrupted_action = agent.actions.currentActionLabel;
    mode.active = true;
    const before = snapshotState(agent.bot); // fix261: snapshot before the run
    const bot = agent.bot;
    const capMs = mode.name === 'self_preservation'
        ? (Number(bot._selfPreservationMaxMs) > 0 ? Number(bot._selfPreservationMaxMs) : SELF_PRESERVATION_MAX_MS)
        : 0;
    let code_return = await agent.actions.runAction(`mode:${mode.name}`, async () => {
        if (capMs > 0) bot._actionDeadline = Date.now() + capMs;
        let capTimer = null;
        try {
            if (capMs > 0) {
                capTimer = setTimeout(() => {
                    // Yield the harness: abort motion and mark the deadline so every
                    // helper loop returns. Do not wait on a hung swim/dig/path.
                    bot._actionDeadline = Date.now();
                    abortBotMotion(bot);
                }, capMs);
            }
            await func();
        } finally {
            if (capTimer) clearTimeout(capTimer);
            if (capMs > 0) {
                abortBotMotion(bot);
                delete bot._actionDeadline;
            }
        }
    }, { timeout });
    mode.active = false;
    console.log(`Mode ${mode.name} finished executing, code_return: ${code_return.message}`);
    // fix261: judge the run. fix265: judge interrupted runs too — the progress check
    // (movement, bot health, target health) is measurable whether the run finished or was
    // cut short by another mode (e.g. unstuck interrupting self_defense every ~20s).
    // Previously interrupted runs were never judged, so a mode making no real progress
    // (e.g. fighting an unkillable target that never takes damage while the bot stays
    // put) never accumulated fruitlessCount, was never suppressed, and starved the
    // harness's decided action of its turn (live 19 Dec: icefox hard-locked in abh:void,
    // 155x "a mode took over while deciding; skipping leaveDim").
    const after = snapshotState(agent.bot);
    const { fruitless, suppressed } = judgeFruitless(mode, before, after);
    if (fruitless) {
        if (suppressed) {
            console.log(`[modes] ${mode.name} suppressed for ${NO_PROGRESS_SUPPRESS_MS / 1000}s (no progress); harness action can run`);
        } else {
            console.log(`[modes] ${mode.name} fruitless (no progress) ${mode.fruitlessCount}/${NO_PROGRESS_LIMIT}`);
        }
    }

    let should_reprompt = 
        interrupted_action && // it interrupted a previous action
        !String(interrupted_action).startsWith("voyager:") && !String(interrupted_action).startsWith("harness:") && // fix9: the voyager loop resumes its own actions; an LLM reprompt here made qwen reply "Hello world" in chat
        !agent.actions.resume_func && // there is no resume function
        !agent.self_prompter.isActive() && // self prompting is not on
        !code_return.interrupted; // this mode action was not interrupted by something else

    if (should_reprompt) {
        // auto prompt to respond to the interruption
        let role = convoManager.inConversation() ? agent.last_sender : 'system';
        let logs = agent.bot.modes.flushBehaviorLog();
        agent.handleMessage(role, `(AUTO MESSAGE)Your previous action '${interrupted_action}' was interrupted by ${mode.name}.
        Your behavior log: ${logs}\nRespond accordingly.`);
    }
}

let _agent = null;
const modes_map = {};
for (let mode of modes_list) {
    modes_map[mode.name] = mode;
}

class ModeController {
    /*
    SECURITY WARNING:
    ModesController must be reference isolated. Do not store references to external objects like `agent`.
    This object is accessible by LLM generated code, so any stored references are also accessible.
    This can be used to expose sensitive information by malicious prompters.
    */
    constructor() {
        this.behavior_log = '';
    }

    exists(mode_name) {
        return modes_map[mode_name] != null;
    }

    setOn(mode_name, on) {
        modes_map[mode_name].on = on;
    }

    isOn(mode_name) {
        return modes_map[mode_name].on;
    }

    pause(mode_name) {
        modes_map[mode_name].paused = true;
    }

    unpause(mode_name) {
        const mode = modes_map[mode_name];
        //if  unpause func is defined and mode is currently paused
        if (mode.unpause && mode.paused) {
            mode.unpause();
        }
        mode.paused = false;
    }

    unPauseAll() {
        for (let mode of modes_list) {
            if (mode.paused) console.log(`Unpausing mode ${mode.name}`);
            this.unpause(mode.name);
        }
    }

    getMiniDocs() { // no descriptions
        let res = 'Agent Modes:';
        for (let mode of modes_list) {
            let on = mode.on ? 'ON' : 'OFF';
            res += `\n- ${mode.name}(${on})`;
        }
        return res;
    }

    getDocs() {
        let res = 'Agent Modes:';
        for (let mode of modes_list) {
            let on = mode.on ? 'ON' : 'OFF';
            res += `\n- ${mode.name}(${on}): ${mode.description}`;
        }
        return res;
    }

    async update() {
        if (_agent.isIdle()) {
            this.unPauseAll();
        }
        for (let mode of modes_list) {
            let interruptible = mode.interrupts.some(i => i === 'all') || mode.interrupts.some(i => i === _agent.actions.currentActionLabel);
            if (mode.on && !mode.paused && !mode.active && !isSuppressed(mode) && (_agent.isIdle() || interruptible)) {
                await mode.update(_agent);
            }
            if (mode.active) break;
        }
    }

    flushBehaviorLog() {
        const log = this.behavior_log;
        this.behavior_log = '';
        return log;
    }

    getJson() {
        let res = {};
        for (let mode of modes_list) {
            res[mode.name] = mode.on;
        }
        return res;
    }

    loadJson(json) {
        for (let mode of modes_list) {
            if (json[mode.name] != undefined) {
                mode.on = json[mode.name];
            }
        }
    }
}

export function resetModeRuntime() {
    for (const mode of modes_list) {
        mode.fruitlessCount = 0;
        mode.suppressedUntil = 0;
        mode.active = false;
        if ('fallStartY' in mode) mode.fallStartY = null;
        if ('lastBurnFleeFrom' in mode) mode.lastBurnFleeFrom = null;
    }
    resetUnreachableEscapeCells();
}

export function initModes(agent) {
    _agent = agent;
    // the mode controller is added to the bot object so it is accessible from anywhere the bot is used
    agent.bot.modes = new ModeController();
    if (agent.task) {
        agent.bot.restrict_to_inventory = agent.task.restrict_to_inventory;
    }
    let modes_json = agent.prompter.getInitModes();
    if (modes_json) {
        agent.bot.modes.loadJson(modes_json);
    }
}
