// Typed actions. Each wraps existing skills.js primitives and returns a raw result; VERIFY (verify.js) judges the
// declared effect from a before/after state diff. Actions never throw past the harness.
import * as skills from '../agent/library/skills.js';
import * as world from '../agent/library/world.js';
import { depositCandidates, familyOf, isJunk, junkBatch, TOSS_TARGET_FREE } from './harness.js';
import pf from 'mineflayer-pathfinder';

export const TIMEOUT_MIN = { collect: 4, craft: 1.5, smelt: 4, find: 4, hunt: 10, kill: 2.5, eat: 0.5, shelter: 9, retreat: 1, tossJunk: 1.5, depositChest: 3, relocate: 5, leaveDim: 0.5, surface: 0.75, recover: 2, cast: 2, equip: 0.5, fill: 2, pour: 2 };

// Ores live underground: a "find" for them digs down toward their band instead of walking the surface.
const ORE_Y = { coal_ore: 40, iron_ore: 16, deepslate_iron_ore: 0, copper_ore: 40, gold_ore: -10, deepslate_gold_ore: -16, redstone_ore: -40, deepslate_redstone_ore: -50, diamond_ore: -54, deepslate_diamond_ore: -54, lapis_ore: 0, deepslate_lapis_ore: -20, deepslate_coal_ore: 0 };

export function nearestBlock(bot, name, range = 48) {
    const id = bot.registry.blocksByName[name] ? bot.registry.blocksByName[name].id : null;
    if (id === null) return null;
    return bot.findBlock({ matching: id, maxDistance: range });
}
export function nearestEntity(bot, name, range = 32) {
    let best = null, bd = Infinity;
    for (const e of Object.values(bot.entities)) {
        if (!e || e === bot.entity || e.name !== name || !e.position) continue;
        const d = e.position.distanceTo(bot.entity.position);
        if (d < bd && d <= range) { bd = d; best = e; }
    }
    return best;
}

export async function exploreHop(bot, mem, hop = 40, heading = null) {
    // Walk to a not-recently-visited direction on the surface (Plan4MC "Finding"; Voyager exploreUntil).
    // With an explicit heading the hop is a straight line in that direction (fix267 relocate); without one,
    // successive hops fan out by rotating +135° each.
    const p = bot.entity.position;
    let ang = heading;
    if (ang == null) {
        mem.data.explore = mem.data.explore || { dir: Math.floor(Math.random() * 8) };
        mem.data.explore.dir = (mem.data.explore.dir + 3) % 8;   // rotate so successive hops fan out
        ang = mem.data.explore.dir * Math.PI / 4;
    }
    const x = Math.round(p.x + Math.cos(ang) * hop), z = Math.round(p.z + Math.sin(ang) * hop);
    return skills.goToGoal(bot, new pf.goals.GoalNearXZ(x, z, 6));
}

import { scanNearby } from './perception.js';
import { tierRank, habitatBlocks } from './gamedata.js';
import { portalSiteCells } from './specials.js';

const dimOf = (bot) => String(bot.game && bot.game.dimension || 'overworld').replace('minecraft:', '');

export async function actFind(bot, step, mem) {
    const dim = dimOf(bot);
    const isEntity = step.kind === 'entity';
    let lastSeen = null;
    const seenAsync = async () => {
        if (isEntity) return nearestEntity(bot, step.target, 32);
        const m = await scanNearby(bot, { r: 24, dy: 12 });
        lastSeen = null;
        for (const n of (/_log$/.test(step.target) ? familyOf(step.target, m) : [step.target])) { const v = m.get(n); if (v && (!lastSeen || v.d2 < lastSeen.d2)) lastSeen = v; }
        if (lastSeen) mem.rememberBlock(step.target, lastSeen.pos, dim);
        return lastSeen;
    };
    if (await seenAsync()) return { detail: 'already in sight' };
    if (isEntity && dim === 'overworld' && bot.entity.position.y < 58) {   // nether/end have no "surface" to climb to
        // Animals live on the surface: come up first (live 22:06 the bot hunted pigs from y 27).
        await skills.goToSurface(bot);
        if (await seenAsync()) return { detail: 'found after surfacing' };
    }
    if (!isEntity) {
        const known = mem.knownBlock(step.target, bot.entity.position, 256, dim);
        if (known) {
            await skills.goToGoal(bot, new pf.goals.GoalNear(known.x, known.y, known.z, 3));
            if (await seenAsync()) return { detail: `went to remembered ${step.target} at ${known.x},${known.y},${known.z}` };
            // fix285: only forget a remembered location once actually reached and empty (depleted). An
            // unreachable remembered target (bot still far away) must not be forgotten, or the bot would
            // drop its only lead and stop exploring the right area.
            if (Math.hypot(bot.entity.position.x - known.x, bot.entity.position.z - known.z) < 4) {
                mem.forgetBlockNear(step.target, known);   // verified empty visit -> depleted
            }
        }
        const oreY = dim === 'overworld' ? ORE_Y[step.target] : undefined;
        // fix288: digging down blind at critical health is a death sentence — under sea level the
        // first shaft below the bot is often a lava lake or a flooded cave and a 4-HP bot has no
        // regeneration margin. The lateral fan-out below still runs; only the descent is skipped.
        if (oreY !== undefined && bot.entity.position.y > oreY + 4 && bot.health > 8) {
            for (let i = 0; i < 6 && !(await seenAsync()) && bot.entity.position.y > oreY; i++) {
                const ok = await skills.digDown(bot, 8);
                if (bot.interrupt_code) break;
                if (!ok) break;
            }
            if (await seenAsync()) return { detail: `dug down to y ${Math.floor(bot.entity.position.y)}` };
        }
    }
    // Fan out with growing hops (40, 60, 80, 100) so a blocked or barren direction does not end the search early.
    // fix270: bound each hop so a stuck walk cannot burn the 4-minute find budget (live 24 Dec: 21 timeouts).
    // fix275: abort a hop that makes negligible progress instead of waiting out the hard cap.
    for (let i = 0; i < 4 && !(await seenAsync()); i++) {
        const before = bot.entity.position.clone();
        await progressBounded(bot, exploreHop(bot, mem, 40 + 20 * i), 40000).catch(() => false);
        if (bot.interrupt_code) break;
        // A hop that did not leave the starting cell is a stuck move: skip the remaining longer hops
        // on this search rather than retrying the same blocked ground until the action timeout.
        if (bot.entity.position.distanceTo(before) < 4 && i >= 1) break;
    }
    return { detail: (await seenAsync()) ? 'found' : 'not found after exploring' };
}

// fix248: hunt = go WHERE the mob spawns, then look. A mob with no ambient spawn egg (blaze lives only in
// nether_fortress blaze-spawner rooms, https://minecraft.wiki/w/Blaze#Spawning) cannot be found by wandering:
// live 7 Dec — ~190 `find blaze` attempts over ~74 h, 0 succeeded, and kill blaze never ran because self_defense
// kept pre-empting the explore step (notes/fix248-hunt.md). Hunt chases the habitat's marker blocks (same
// "probe the world, then approach" rule as ores; nether bricks are fortress-unique) or follows a persistent
// straight bearing, bouncing +-45 deg around impassable ground. The trail (bearing + aim point + last marker cell)
// persists in mem.data.hunt, so an attempt pre-empted mid-way or timed out CONTINUES the same line on its next
// attempt instead of restarting exploration from zero.
const HUNT_MS = 9 * 60 * 1000;   // action budget is TIMEOUT_MIN.hunt = 10 min; stop with 1 min spare to re-decide
function huntAimFrom(H, x, z, dist) {   // next point on the current hunt bearing (a line, not a random fan)
    H.ax = Math.round(x + Math.cos(H.bearing) * dist);
    H.az = Math.round(z + Math.sin(H.bearing) * dist);
}
function probeHabitat(bot, markerNames) {
    if (!bot.findBlocks || !bot.registry) return null;
    const ids = markerNames.map(n => bot.registry.blocksByName[n]).filter(Boolean).map(b => b.id);
    if (!ids.length) return null;
    const c = bot.findBlocks({ matching: ids, maxDistance: 64, count: 1 });
    return c && c.length ? c[0] : null;
}
export async function actHunt(bot, step, mem) {
    const mob = step.entity;
    const seen = () => nearestEntity(bot, mob, 32);   // same radius as find-verify and attackNearest
    const distXZ = (p, q) => Math.hypot(p.x - q.x, p.z - q.z);
    const dist3 = (p, q) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
    const e0 = seen();
    if (e0) return { detail: `spotted ${mob} ${Math.round(bot.entity.position.distanceTo(e0.position))} blocks away` };
    const dim = String(bot.game && bot.game.dimension || 'overworld').replace('minecraft:', '');
    const markers = habitatBlocks(mob);
    let H = mem.data.hunt;
    if (!H || H.mob !== mob || H.dim !== dim) {   // new hunt: start a straight trail from where we stand (portal landing)
        H = mem.data.hunt = { mob, dim, bearing: Math.random() * Math.PI * 2, ax: 0, az: 0, marker: null };
        huntAimFrom(H, bot.entity.position.x, bot.entity.position.z, 120);
    }
    const end = Date.now() + HUNT_MS;
    let blockedHops = 0;
    while (Date.now() < end && !bot.interrupt_code) {
        const probe = probeHabitat(bot, markers);   // nearest marker block within 64 (loaded chunks only)
        if (probe) H.marker = { x: Math.floor(probe.x), y: Math.floor(probe.y), z: Math.floor(probe.z) };
        const p = bot.entity.position;
        let goal;
        if (blockedHops >= 4) break;   // untraversable ground here: give up (the park then re-enters elsewhere)
        if (H.marker && dist3(p, H.marker) > 10) {
            goal = new pf.goals.GoalNear(H.marker.x, H.marker.y, H.marker.z, 8);   // cross the fortress: bridges + rooms
        } else if (distXZ(p, { x: H.ax, z: H.az }) > 12) {
            goal = new pf.goals.GoalNearXZ(H.ax, H.az, 6);                          // keep walking the persistent line
        } else {
            H.bearing += 0.1257;                                                     // line reached its end: continue ~7 deg right
            huntAimFrom(H, p.x, p.z, 120);
            goal = new pf.goals.GoalNearXZ(H.ax, H.az, 6);
        }
        const ok = (await skills.goToGoal(bot, goal)) === true;
        if (ok) blockedHops = 0;
        else {
            blockedHops++;
            H.bearing += blockedHops % 2 ? 0.7854 : -0.7854;   // bounce +-45 deg off blocked ground
            huntAimFrom(H, bot.entity.position.x, bot.entity.position.z, 120);
        }
        const e = seen();
        if (e) return { detail: `spotted ${mob} ${Math.round(bot.entity.position.distanceTo(e.position))} blocks away` };
    }
    return { detail: `no ${mob} found within the hunt budget (${blockedHops >= 4 ? 'blocked ground' : 'habitat or straight line explored'})` };
}

// Never mine a portal's frame (live 00:32: the obsidian "found" at -43,77,10 was the frame of the portal the bot had
// used at 00:22; mining it destroyed the way to the nether). Cells next to portal blocks are excluded.
export function portalFrameCells(bot, blockName) {
    if (!/obsidian|end_portal_frame/.test(blockName) || !bot.findBlocks || !bot.registry) return null;
    const ids = ['nether_portal', 'end_portal'].map(n => bot.registry.blocksByName[n]).filter(Boolean).map(b => b.id);
    const portal = bot.findBlocks({ matching: ids, maxDistance: 24, count: 64 });
    if (!portal.length) return null;
    const out = [];
    for (const p of portal) for (const [dx, dy, dz] of [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1],[1,1,0],[-1,1,0],[1,-1,0],[-1,-1,0],[0,1,1],[0,1,-1],[0,-1,1],[0,-1,-1]]) out.push(p.offset(dx, dy, dz));
    return out;
}

// fix225: never mine a block with lava above or beside it: breaking it lets lava flow onto the bot (3 lava deaths
// 3-4 Dec, two while mining obsidian at lava lakes). Same rule as pathfinder's dontCreateFlow, for collect targets.
export function lavaSideCells(bot, blockName) {
    if (!bot.findBlocks || !bot.registry || !bot.blockAt) return [];
    const b = bot.registry.blocksByName[blockName];
    if (!b) return [];
    const out = [];
    for (const p of bot.findBlocks({ matching: b.id, maxDistance: 32, count: 128 })) {
        // fix233: lava BELOW too: the drop falls into it and burns (live 03:10: obsidian made by pouring sat on lava).
        for (const [dx, dy, dz] of [[0,1,0],[1,0,0],[-1,0,0],[0,0,1],[0,0,-1],[0,-1,0]]) {
            const n = bot.blockAt(p.offset(dx, dy, dz));
            if (n && (n.name === 'lava' || n.name === 'flowing_lava')) { out.push(p); break; }
        }
    }
    return out;
}

const UNREACHABLE = new Map();   // "block@x,y,z" -> until
export function markUnreachable(block, pos, ms = 10 * 60 * 1000) { UNREACHABLE.set(`${block}@${pos.x},${pos.y},${pos.z}`, { pos, until: Date.now() + ms }); }
// fix284: ONE shared notion of "collectable <block>". collectExcludedCells is the exact set actCollect refuses to
// mine (portal frame — never mine own frame; lava-side/lava-under — drop burns or lava floods; already-failed cells);
// collectableCells = findBlocks minus that set. find/VERIFY counted ALL nearby blocks while collect could target none
// of them (live 30 Dec: 20+ TRUE "pour water on lava ... 13 obsidian within 6" at a spot where every obsidian block
// was frame/deep-lava-bound; goal obsidian:10 looped). Counting and collecting must agree, or VERIFY's TRUE is a lie.
export function collectExcludedCells(bot, blockName) {
    return [...(portalFrameCells(bot, blockName) || []), ...lavaSideCells(bot, blockName), ...unreachableCells(blockName)];
}
export function collectableCells(bot, blockName, radius = 64) {
    if (!bot.findBlocks || !bot.registry || !bot.blockAt) return null;   // filter unavailable (mock worlds / no scan)
    const b = bot.registry.blocksByName[blockName];
    if (!b) return null;
    const ex = new Set(collectExcludedCells(bot, blockName).map(p => `${p.x},${p.y},${p.z}`));
    return bot.findBlocks({ matching: b.id, maxDistance: radius, count: 128 }).filter(p => !ex.has(`${p.x},${p.y},${p.z}`));
}
// -1 for fluids (never mined by collect; presence is enough) or when the scan/filter is unavailable; else the count.
export function collectableCount(bot, blockName, radius = 64) {
    if (blockName === 'water' || blockName === 'lava') return -1;
    const c = collectableCells(bot, blockName, radius);
    return c === null ? -1 : c.length;
}
export function unreachableCells(block) {
    const out = [];
    for (const [k, v] of UNREACHABLE) {
        if (v.until < Date.now()) { UNREACHABLE.delete(k); continue; }
        if (k.startsWith(block + '@')) out.push(v.pos);
    }
    return out;
}
function nearestNotExcluded(bot, block, exclude) {
    if (!bot.findBlocks || !bot.registry) return null;
    const b = bot.registry.blocksByName[block]; if (!b) return null;
    const ex = new Set(exclude.map(p => `${p.x},${p.y},${p.z}`));
    return bot.findBlocks({ matching: b.id, maxDistance: 64, count: 64 }).find(p => !ex.has(`${p.x},${p.y},${p.z}`)) || null;
}

export async function actCollect(bot, step, gd) {
    // fix260: if the inventory is full, make space before collecting (the collect would otherwise fail INVENTORY_FULL and
    // only toss on the next step). Toss a junk batch with the same hysteresis as the "nearly full" survival step.
    // fix264: if the inventory is full of kept items (no junk to toss), deposit the surplus into the nearest
    // chest to make space. If no chest is within 32 blocks, keep the current behaviour (the collect fails
    // INVENTORY_FULL; kept items are never silently tossed).
    if (bot.inventory && bot.inventory.emptySlotCount && bot.inventory.emptySlotCount() === 0) {
        let inv = null;
        try { inv = world.getInventoryCounts(bot); } catch (e) { inv = null; }
        if (inv) {
            const items = junkBatch(inv, TOSS_TARGET_FREE);
            if (items.length) await actTossJunk(bot, { items, item: items[0].item, count: items[0].count, target: 'junk' }).catch(() => {});
            if (bot.inventory.emptySlotCount() === 0) {
                const dep = depositCandidates(inv, bot.food, Object.keys(bot.registry.foodsByName || {}));
                // fix270: skip the deposit attempt when no chest is in range (it would fail NO_TARGET).
                let chest = null;
                try { chest = world.getNearestBlock(bot, 'chest', 32); } catch (e) { chest = null; }
                if (dep.length && chest) await actDepositChest(bot, { items: dep, target: 'chest' }).catch(() => {});
            }
        }
    }
    // A chance drop (gravel -> flint) is collected by digging the block itself, enough times to expect the count.
    // Always the block the planner chose (exact variant, e.g. deepslate_coal_ore), never the item name.
    const target = step.block;
    // The planned tool can break mid-plan: no harvest tool held -> fail fast and typed (re-plan crafts a new one)
    // instead of calling into collectBlock's tool search.
    const tools = gd.harvestTools ? gd.harvestTools(target) : null;
    if (tools && tools.length) {
        const held = new Set(bot.inventory.items().map(i => i.name));
        if (!tools.some(t => held.has(t))) return { detail: `TOOL_TIER: no harvest tool for ${target} (needs one of ${tools.slice(0, 3).join(', ')})` };
        // Hold the best harvest tool before digging (live 00:35: obsidian took ~50 s/block and mode:unstuck cut the
        // step; with a diamond pickaxe it is ~9 s).
        const best = tools.filter(t => held.has(t)).sort((a, b) => tierRank(b) - tierRank(a))[0];
        const it = bot.inventory.items().find(i => i.name === best);
        if (it && bot.equip) await bot.equip(it, 'hand').catch(() => {});
    }
    let n = step.chance ? Math.ceil(step.count / step.chance) + 1 : step.count;
    if (/_log$/.test(step.item)) n = Math.max(n, 3);   // logs: collect a few at once (each tree trip is costly)
    if (step.item === 'cobblestone') n = Math.max(n, 3);
    // fix284: the exclude list and actFind/VERIFY's "N collectable obsidian" count come from ONE filter
    // (collectExcludedCells): what find/pour can count is exactly what collect may mine.
    const exclude = [...collectExcludedCells(bot, target), ...portalSiteCells()];
    // The block collectBlock will go for (nearest not excluded): if the step gains nothing, that block is skipped for
    // 10 min (live 02:45-02:52: "collect 1 obsidian" 4x on the same unreachable block, 90-100 s each, cut by unstuck).
    const first = nearestNotExcluded(bot, target, exclude);
    const countOf = () => bot.inventory.items().filter(i => i.name === step.item).reduce((a, i) => a + i.count, 0);
    const before = countOf();
    let ok = false;
    // fix233: a target already in reach is dug where it is, without pathfinding (live 03:00-03:12: obsidian 4-5
    // blocks away across a lava pool; collectBlock's path search ran 90 s each time until unstuck cut it).
    const blk = first && bot.blockAt ? bot.blockAt(first) : null;
    if (blk && bot.dig && bot.canDigBlock && bot.entity.position.offset(0, 1.62, 0).distanceTo(first.offset(0.5, 0.5, 0.5)) <= 4.5 && bot.canDigBlock(blk)) {
        try { await bot.dig(blk, true); ok = true; } catch (e) { ok = false; }
        await pickupUseful(bot, step.item).catch(() => {});
        if (countOf() > before || n <= 1) { if (countOf() <= before) markUnreachable(target, first); return { detail: `dug ${target} in reach at ${first} -> ${countOf() > before}` }; }
    }
    try { ok = await skills.collectBlock(bot, target, Math.min(n, 16), exclude.length ? exclude : null); }
    finally { if (first && countOf() <= before) markUnreachable(target, first); }
    await pickupUseful(bot, step.item).catch(() => {});
    return { detail: `collectBlock(${target}, ${Math.min(n, 16)}) -> ${ok}${first && countOf() <= before ? `; skipping ${target} at ${first} for 10 min` : ''}` };
}

export async function actCraft(bot, step) {
    // fix282: if the inventory is full, make space before crafting — otherwise mineflayer drops the crafted result on
    // the ground (putSelectedItemRange -> tossLeftover). The harness reports success (craftRecipe -> true) but the item
    // never lands in the inventory (gained 0 -> NO_EFFECT) and the materials are wasted (no source for X; parked). The
    // craftRecipe capacity plan (bot.__capacityPlan) is set by the voyager planner, not the harness, so it is empty in
    // harness mode and never frees a slot. Same "make space" pattern as actCollect (fix260/fix264).
    if (bot.inventory && bot.inventory.emptySlotCount && bot.inventory.emptySlotCount() === 0) {
        let inv = null;
        try { inv = world.getInventoryCounts(bot); } catch (e) { inv = null; }
        if (inv) {
            const items = junkBatch(inv, TOSS_TARGET_FREE);
            if (items.length) await actTossJunk(bot, { items, item: items[0].item, count: items[0].count, target: 'junk' }).catch(() => {});
            if (bot.inventory.emptySlotCount() === 0) {
                const dep = depositCandidates(inv, bot.food, Object.keys(bot.registry.foodsByName || {}));
                // fix270: skip the deposit attempt when no chest is in range (it would fail NO_TARGET).
                let chest = null;
                try { chest = world.getNearestBlock(bot, 'chest', 32); } catch (e) { chest = null; }
                if (dep.length && chest) await actDepositChest(bot, { items: dep, target: 'chest' }).catch(() => {});
            }
        }
    }
    const ok = await skills.craftRecipe(bot, step.item, step.crafts || 1);
    return { detail: `craftRecipe(${step.item}, ${step.crafts || 1}) -> ${ok}` };
}

export async function actSmelt(bot, step) {
    const ok = await skills.smeltItem(bot, step.input, step.count);
    return { detail: `smeltItem(${step.input}, ${step.count}) -> ${ok}` };
}

export async function actKill(bot, step) {
    const ok = await skills.attackNearest(bot, step.entity, true);
    await pickupUseful(bot, step.item).catch(() => {});
    return { detail: `attackNearest(${step.entity}) -> ${ok}` };
}

export async function actEat(bot, step) {
    const food0 = bot.food, n0 = countOf(bot, step.item);
    const ok = await skills.consume(bot, step.item);
    // The food stat / inventory update arrives after consume() resolves (live 04:41: "consume -> true" verified
    // NO_EFFECT 0.1 s later). Wait for either before the step is verified.
    for (let i = 0; i < 20 && bot.food <= food0 && countOf(bot, step.item) >= n0; i++) await sleepMs(100);
    return { detail: `consume(${step.item}) -> ${ok}; food ${food0} -> ${bot.food}` };
}

function countOf(bot, name) { return bot.inventory.items().filter(i => i.name === name).reduce((a, i) => a + i.count, 0); }

export async function actShelter(bot) {
    const ok = await skills.shelterNow(bot);
    return { detail: `shelterNow -> ${ok}` };
}

export async function actRetreat(bot) {
    const ok = await skills.avoidEnemies(bot, 16);
    return { detail: `avoidEnemies -> ${ok}` };
}

export async function actTossJunk(bot, step) {
    const items = step.items || [{ item: step.item, count: step.count }];
    const before = {};
    for (const i of items) before[i.item] = countOf(bot, i.item);
    const res = [];
    // Capture the discard's own output separately from the walk-away (a side effect), so VERIFY can
    // classify a failed toss on the action's own lines only (fix258: the walk-away's "Path not found"
    // was misread as NO_TARGET by classify()).
    const outAt = bot.output || '';
    for (const i of items) { res.push(`${i.item}:${await skills.discard(bot, i.item, i.count)}`); if (bot.interrupt_code) break; }
    const ownOutput = (bot.output || '').slice(outAt.length);
    // discard() already looks into an open cell, tosses, and steps back. Wait only for the
    // inventory packet — a 2 s stand-still let the drop (and nearby same-type drops from
    // mining) re-enter the pickup hitbox, so toss 1 cobbled_deepslate verified NO_EFFECT.
    for (let i = 0; i < 8; i++) {
        if (items.every(it => countOf(bot, it.item) < before[it.item] || before[it.item] === 0)) break;
        if (bot.interrupt_code) break;
        await sleepMs(50);
    }
    // Walk away from the pile before the 2 s pickup delay ends, so it is not re-collected.
    let moved = await bounded(bot, walkAway(bot, 10), 15000);
    if (!moved) {
        // fix280 fallback: boxed in (all four 10-block directions failed) — step 3 blocks behind the facing
        // (the pile is in front, since the toss goes forward). Left as failed so the existing NO_EFFECT hide +
        // 10-min edge ban keeps the harness from re-picking the same discard.
        const p = bot.entity.position;
        const ang = (bot.entity.yaw || 0) + Math.PI;
        const fx = Math.round(p.x - Math.sin(ang) * 3), fz = Math.round(p.z - Math.cos(ang) * 3);
        moved = await bounded(bot, skills.goToGoal(bot, new pf.goals.GoalNearXZ(fx, fz, 2)), 5000);
    }
    return { detail: `discard ${res.join(' ')}; walked away ${moved}`, ownOutput };
}

// fix264: the inventory is full of kept items (no junk to toss). Deposit the surplus into the nearest chest
// to make space for the next collect. Essential gear is never deposited (the candidates are pre-filtered).
// If no chest is within 32 blocks, keep the current behaviour: report NO_TARGET and never silently toss kept
// items (the collect fails INVENTORY_FULL as before).
export async function actDepositChest(bot, step) {
    const items = step.items || [];
    if (!items.length) return { detail: 'NO_TARGET: nothing to deposit' };
    const chest = world.getNearestBlock(bot, 'chest', 32);
    if (!chest) return { detail: 'NO_TARGET: no chest within 32' };
    const before = {};
    for (const i of items) before[i.item] = countOf(bot, i.item);
    const res = [];
    const deposited = [];
    for (const i of items) {
        const ok = await skills.putInChest(bot, i.item, i.count);
        res.push(`${i.item}:${ok}`);
        if (ok) deposited.push(i);
        if (!ok || bot.interrupt_code) break;
    }
    // The inventory update arrives after the deposit resolves (server round-trip). Wait for the removal to be
    // reflected so the after-snapshot sees it (fix258: a stale after-snapshot made every toss look failed).
    for (let i = 0; i < 20 && deposited.length; i++) {
        if (deposited.every(it => countOf(bot, it.item) < before[it.item] || before[it.item] === 0)) break;
        if (bot.interrupt_code) break;
        await sleepMs(100);
    }
    return { detail: `putInChest ${res.join(' ')} at ${chest.position}` };
}

// Bound a movement so a helper move (walk away, item pickup) cannot eat the whole action budget (live 23:35: a
// walk-away hung 90 s until the action timeout).
export async function bounded(bot, promise, ms) {
    let t = null;
    const r = await Promise.race([promise.catch(() => false), new Promise(res => { t = setTimeout(() => res('timeout'), ms); })]);
    clearTimeout(t);
    if (r === 'timeout') { try { bot.pathfinder && bot.pathfinder.stop(); } catch (e) {} }
    return r;
}

// fix275 (live 25 Dec: explore/relocate spent 96s underground moving only 2 blocks): abort a hop
// that gains < minProgress blocks over stallMs, instead of burning the 45–90 s hard cap.
export const HOP_STALL_MS = 18000;
export const HOP_MIN_PROGRESS = 3;
export async function progressBounded(bot, promise, ms, stallMs = HOP_STALL_MS, minProgress = HOP_MIN_PROGRESS) {
    const start = bot && bot.entity && bot.entity.position && typeof bot.entity.position.clone === 'function'
        ? bot.entity.position.clone() : null;
    const t0 = Date.now();
    let stallTimer = null;
    const stall = new Promise((resolve) => {
        if (!start) return;
        stallTimer = setInterval(() => {
            if (!bot.entity || !bot.entity.position) return;
            const moved = bot.entity.position.distanceTo(start);
            if (Date.now() - t0 >= stallMs && moved < minProgress) {
                try { bot.pathfinder && bot.pathfinder.stop(); } catch (e) {}
                resolve('stall');
            }
        }, 400);
    });
    try {
        const r = await Promise.race([bounded(bot, promise, ms), stall]);
        if (r === 'stall') {
            try { bot.pathfinder && bot.pathfinder.stop(); } catch (e) {}
        }
        return r;
    } finally {
        clearInterval(stallTimer);
    }
}

// fix280: the old walk-away tried a single direction (behind the facing) with one pathfind, so any blocked
// heading made it return false every time — the bot re-picked its own drop and tossJunk looped. Try the four
// compass points at `dist`; the first one that actually moves the bot >=4 blocks from where it started wins.
// `goToGoal` is injectable so tests can drive the per-direction outcome. No geometry cleverness.
export async function walkAway(bot, dist, goToGoal = skills.goToGoal) {
    const p = bot.entity.position;
    const startX = p.x, startZ = p.z;
    const dirs = [{ dx: 0, dz: 1 }, { dx: 0, dz: -1 }, { dx: 1, dz: 0 }, { dx: -1, dz: 0 }];
    for (const d of dirs) {
        const x = Math.round(p.x + d.dx * dist);
        const z = Math.round(p.z + d.dz * dist);
        const ok = await goToGoal(bot, new pf.goals.GoalXZ(x, z));
        if (ok && Math.hypot(bot.entity.position.x - startX, bot.entity.position.z - startZ) >= 4) return true;
    }
    return false;
}

// ---- fluids: fill a bucket at a source; pour water on lava sources (-> obsidian) ----
const sleepMs = (ms) => new Promise(r => setTimeout(r, ms));
export function fluidSources(bot, name, r = 5) {
    const def = bot.registry.blocksByName[name]; if (!def) return [];
    return bot.findBlocks({ matching: def.id, maxDistance: r, count: r > 8 ? 400 : 40 })
        .map(p => bot.blockAt(p)).filter(b => b && b.metadata === 0)
        .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position));
}
async function approachFluid(bot, name, mem) {
    // Go to a SOURCE block, not just the nearest fluid: the nearest water is often flowing, and filling/pouring needs
    // a source within reach (live 02:10: water 2 m away, "no water source within 5", 3x).
    const all = fluidSources(bot, name, 32);
    // An exposed source can be filled/poured on (fix232); for lava, one the pour step will accept (fix234: live
    // 03:33 the bot walked to lava that pour then rejected, "no open lava source within 5" x2).
    const src = name === 'lava' ? (all.find(b => pourable(bot, b)) || all.find(b => openAbove(bot, b)) || all[0]) : (all.find(b => openAbove(bot, b)) || all[0]);
    if (src) { await bounded(bot, skills.goToGoal(bot, new pf.goals.GoalNear(src.position.x, src.position.y, src.position.z, name === 'lava' ? 3 : 2)), 60000); return true; }
    const m = await scanNearby(bot, { r: 24, dy: 12 });
    const v = m.get(name);
    const p = v ? v.pos : (mem && mem.knownBlock(name, bot.entity.position, 256, dimOf(bot)));
    if (!p) return false;
    // stand 2-3 blocks off (the pathfinder never paths through lava)
    await bounded(bot, skills.goToGoal(bot, new pf.goals.GoalNear(p.x, p.y, p.z, 3)), 60000);
    return true;
}
export function fillCandidates(bot, name) {
    return fluidSources(bot, name, 5).filter(b => openAbove(bot, b) && b.position.offset(0.5, 1, 0.5).distanceTo(bot.entity.position.offset(0, 1.62, 0)) <= 4.5);
}
// A lava source worth pouring on: open above, solid (not lava) below, so the obsidian can be mined and its drop kept.
export function pourable(bot, b) { const dn = bot.blockAt(b.position.offset(0, -1, 0)); return openAbove(bot, b) && !(dn && /lava/.test(dn.name)); }
function openAbove(bot, b) { const up = bot.blockAt(b.position.offset(0, 1, 0)); return !!up && (up.name === 'air' || up.name === 'cave_air' || up.boundingBox === 'empty'); }

async function useBucketOn(bot, bucketName, target, aimTop = true) {
    const it = bot.inventory.items().find(i => i.name === bucketName);
    if (!it) return false;
    await bot.equip(it, 'hand');
    await bot.lookAt(target.position.offset(0.5, aimTop ? 1 : 0.5, 0.5), true);
    await sleepMs(150);   // let the look reach the server before the use (the server raycasts from its own view)
    bot.activateItem();
    await sleepMs(600);
    return true;
}

export async function actFill(bot, step, mem) {
    if (!(await approachFluid(bot, step.block, mem))) return { detail: `NO_TARGET: no ${step.block} known` };
    // A bucket only fills on a source whose top face the bot can see (live 02:35: source at -2,68,100 under a
    // block, "fill" 2x with no effect). Try exposed sources in reach, nearest first, until the bucket fills.
    const uses = step.uses || 'bucket';
    const filled = () => bot.inventory.items().some(i => i.name === step.item);
    const srcs = fillCandidates(bot, step.block);
    if (!srcs.length) return { detail: `NO_TARGET: no exposed ${step.block} source in reach` };
    let tried = 0;
    for (const src of srcs.slice(0, 4)) {
        tried++;
        // Aim at the block centre (as before fix231; aiming at the top face filled nothing live 03:18 x4).
        if (!(await useBucketOn(bot, uses, src, false))) return { detail: `MISSING_INGREDIENT: no ${uses}` };
        if (filled()) return { detail: `filled ${step.item} at ${src.position}` };
    }
    return { detail: `NO_EFFECT: bucket did not fill on ${tried} source(s)` };
}

// Pour water onto a lava source: the water converts the lava sources it reaches into obsidian; then take the water back.
export async function actPour(bot, step, mem) {
    if (!(await approachFluid(bot, 'lava', mem))) return { detail: 'NO_TARGET: no lava known' };
    // Open above, and not lava below (fix233): obsidian made over deeper lava cannot be mined without its drop
    // falling into the lava, so pour where the source sits on solid ground (pool edges, shallow parts).
    const lava = fluidSources(bot, 'lava', 5).filter(b => pourable(bot, b));
    if (!lava.length) return { detail: 'NO_TARGET: no open lava source within 5' };
    const target = lava[0];
    if (!(await useBucketOn(bot, 'water_bucket', target, true))) return { detail: 'MISSING_INGREDIENT: no water_bucket' };
    await sleepMs(2500);   // let the water flow and convert
    // take the water back (bucket on the water source we placed)
    const water = fluidSources(bot, 'water', 5)[0];
    if (water) await useBucketOn(bot, 'bucket', water, false).catch(() => false);
    await sleepMs(500);
    const obs = collectableCount(bot, 'obsidian', 6);   // fix284: count only obsidian collect could actually mine
    return { detail: `poured water on lava at ${target.position}; ${obs} collectable obsidian within 6${obs === 0 ? ' (none collectable — pour made no mineable progress)' : ''}` };
}

// A floor cell for casting: 2-3 blocks away on the bot's floor level, diggable, walled on 4 sides and floored with
// solid non-fluid blocks, open above. Lava emptied into it cannot spread; water poured on top turns it to obsidian.
export function castSite(bot) {
    const p = bot.entity.position.floored();
    const solid = (b) => !!b && b.boundingBox === 'block' && !/lava|water|ore|obsidian|chest|furnace|crafting|bedrock/.test(b.name);
    const cands = [];
    for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) {
        const r = Math.max(Math.abs(dx), Math.abs(dz));
        if (r < 2) continue;
        const f = p.offset(dx, -1, dz);
        const F = bot.blockAt(f), up = bot.blockAt(f.offset(0, 1, 0)), up2 = bot.blockAt(f.offset(0, 2, 0)), dn = bot.blockAt(f.offset(0, -1, 0));
        if (!solid(F) || F.diggable === false || !solid(dn) || !up || up.boundingBox !== 'empty' || /lava|water/.test(up.name) || !up2 || up2.boundingBox !== 'empty') continue;
        if (![[1, 0], [-1, 0], [0, 1], [0, -1]].every(([a, c]) => solid(bot.blockAt(f.offset(a, 0, c))))) continue;
        cands.push({ F, d: dx * dx + dz * dz });
    }
    cands.sort((a, b) => a.d - b.d);
    return cands.length ? cands[0].F : null;
}
export async function actCast(bot) {
    const has = (n) => bot.inventory.items().some(i => i.name === n);
    if (!has('lava_bucket')) return { detail: 'MISSING_INGREDIENT: no lava_bucket' };
    if (!has('water_bucket')) return { detail: 'MISSING_INGREDIENT: no water_bucket' };
    const F = castSite(bot);
    if (!F) return { detail: 'NO_TARGET: no walled floor cell 2-3 blocks away to cast in' };
    const pos = F.position.clone();
    try { await skills.breakBlockAt(bot, pos.x, pos.y, pos.z); } catch (e) {}
    const hole = bot.blockAt(pos);
    if (!hole || hole.boundingBox !== 'empty') return { detail: `NO_EFFECT: could not dig cast hole at ${pos}` };
    await useBucketOn(bot, 'lava_bucket', bot.blockAt(pos.offset(0, -1, 0)), true);
    const lava = bot.blockAt(pos);
    if (!lava || lava.name !== 'lava') return { detail: `NO_EFFECT: lava not placed at ${pos} (${lava && lava.name})` };
    await useBucketOn(bot, 'water_bucket', lava, true);
    await sleepMs(1500);
    const water = fluidSources(bot, 'water', 5)[0];
    if (water && has('bucket')) await useBucketOn(bot, 'bucket', water, false).catch(() => false);
    await sleepMs(400);
    const out = bot.blockAt(pos);
    return { detail: `${out && out.name === 'obsidian' ? 'cast obsidian' : 'NO_EFFECT: ' + (out && out.name)} at ${pos}` };
}

export async function actEquip(bot, step) {
    const ok = await skills.equip(bot, step.item);
    return { detail: `equip(${step.item}) -> ${ok}` };
}

// Leave a datapack dimension. abh:void (A Breach Happened) returns the player to the overworld on sneak
// (advancement abh:void/leave: location in abh:void + is_sneaking). Unknown dims get the same attempt.
const DIM_EXIT = { 'abh:void': 'sneak' };
// Get out of the water: swim up until the head is in air, then walk to the nearest dry standing cell (solid below,
// two air/non-water cells above) within 12 blocks.
export function headUnderWater(bot) {
    const b = bot.blockAt(bot.entity.position.offset(0, 1.62, 0));
    if (b && (b.name === 'water' || b.name === 'bubble_column' || b.isWaterlogged === true
        || !!(b.getProperties && b.getProperties().waterlogged))) return true;
    const head = bot.blockAt(bot.entity.position.offset(0, 1, 0));
    return !!(head && (head.name === 'water' || head.name === 'bubble_column' || head.isWaterlogged === true
        || !!(head.getProperties && head.getProperties().waterlogged)));
}
export function nearestDryCell(bot, r = 12) {
    // fix288 (live Dec 24-26: ~40 drown/burn/fall deaths, e.g. the escape that drowned again at
    // (57,-57,237)): a dry cell LOWER than the bot is often another drown or lava pocket, and a
    // trapped bot escaped laterally into one and then died inside it. Height-biased pick: while
    // the bot is below sea level a candidate at/above sea level beats every sub-sea candidate,
    // and each block lower than the bot's own floor costs extra, so a lateral escape can never
    // silently be a descent into deeper, lethal terrain.
    const p = bot.entity.position.floored();
    const belowSea = p.y < 62;
    let best = null, bs = Infinity;
    for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) for (let dy = -3; dy <= 8; dy++) {
        const c = p.offset(dx, dy, dz);
        const below = bot.blockAt(c.offset(0, -1, 0)), feet = bot.blockAt(c), head = bot.blockAt(c.offset(0, 1, 0));
        if (!below || !feet || !head) continue;
        if (below.boundingBox !== 'block' || /water|lava|magma/.test(below.name)) continue;
        if (feet.boundingBox !== 'empty' || head.boundingBox !== 'empty' || /water|lava/.test(feet.name + head.name)) continue;
        const down = Math.max(0, -dy) * 1000;                   // any descent is a last resort (see note above)
        const toSurface = belowSea && p.y + dy >= 62 ? -4000 : 0; // climbing to sea level always wins
        const s = dx * dx + dz * dz + down + toSurface;
        if (s < bs) { bs = s; best = c; }
    }
    return best;
}
export async function actSurface(bot) {
    // fix270: jump-only surfacing failed under ceilings and in sealed columns (live 24 Dec drownings).
    // swimToSurface jumps and digs out; the jump loop then finishes any remaining submersion.
    bot._surfaceRecovery = true;
    try {
        try { await skills.swimToSurface(bot); } catch (e) { /* jump loop below still runs */ }
        const end = Date.now() + 8000;
        try {
            while (Date.now() < end && headUnderWater(bot) && !bot.interrupt_code) { bot.setControlState('jump', true); await sleepMs(150); }
        } finally { bot.setControlState('jump', false); }
        const dry = nearestDryCell(bot);
        if (dry) await bounded(bot, skills.goToGoal(bot, new pf.goals.GoalBlock(dry.x, dry.y, dry.z)), 30000);
        return { detail: `head ${headUnderWater(bot) ? 'still under water' : 'in air'}; ${dry ? 'went to dry cell ' + dry : 'no dry cell within 12'}` };
    } finally {
        bot._surfaceRecovery = false;
    }
}

// Walk back to the death point and pick up the dropped items still lying there (they despawn 5 min after death).
export async function actRecover(bot, step) {
    const p = step.pos;
    if (!p) return { detail: 'NO_TARGET: no death point' };
    await bounded(bot, skills.goToGoal(bot, new pf.goals.GoalNear(p.x, p.y, p.z, 2)), 100000);
    const q = bot.entity.position, d = Math.round(Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z));
    const got = d <= 6 ? await pickupUseful(bot, null) : 0;
    return { detail: `${d <= 6 ? 'at' : 'NO_PATH: stopped ' + d + ' blocks from'} death point; picked up ${got} stacks` };
}

export async function actLeaveDim(bot, step) {
    const how = DIM_EXIT[step.target] || 'sneak';
    const dimNow = () => String(bot.game && bot.game.dimension || '').replace('minecraft:', '');
    bot.setControlState('sneak', true);
    try {
        for (let i = 0; i < 20 && dimNow() === step.target && !bot.interrupt_code; i++) await new Promise(r => setTimeout(r, 500));
    } finally { bot.setControlState('sneak', false); }
    return { detail: `${how} in ${step.target} -> now ${dimNow()}` };
}

// Solid roof cells straight above the bot (up to 64): >= 3 means a cave/underground, where exploreHop only manages
// ~25 blocks a hop (live 4 Dec: six 'relocate 120' in a row moved 21-30 blocks at y 17-26).
export function roofCount(bot, up = 64) {
    const p = bot.entity.position.floored(); let n = 0;
    for (let dy = 2; dy <= up; dy++) { const b = bot.blockAt(p.offset(0, dy, 0)); if (!b) break; if (b.boundingBox === 'block' && !/leaves|log/.test(b.name)) n++; }
    return n;
}
export async function actRelocate(bot, step, mem) {
    const from = bot.entity.position.clone();
    const dim = String(bot.game && bot.game.dimension || '').replace('minecraft:', '');
    const underground = dim === 'overworld' && roofCount(bot) >= 3;
    // fix275: a deep-cave surface walk used to sit on a 90 s bound (live: 96 s, 2 blocks, y=-55).
    // Abort early on negligible progress; a later blocked-hop path retries the climb.
    if (underground) { await progressBounded(bot, skills.goToSurface(bot), 30000).catch(() => false); }
    // fix267: travel in one consistent direction — away from the avoid point when given (dead-zone
    // remedy), otherwise a persistent outward heading — so net displacement approaches step.dist
    // (the old 3-hop fan-out cancelled to ~20-35% of the requested distance).
    const p = bot.entity.position;
    const avoid = step.avoid && step.avoid.x != null && step.avoid.z != null ? step.avoid : null;
    let heading;
    if (avoid && Math.hypot(p.x - avoid.x, p.z - avoid.z) >= 1) {
        heading = Math.atan2(p.z - avoid.z, p.x - avoid.x);   // straight away from the dead zone
    } else {
        // No avoid point, or the bot sits on top of it (atan2(0,0) === 0 would always pick East):
        // fall back to the persistent heading so the step still walks one consistent straight line.
        heading = mem.data.relocateHeading == null ? (mem.data.relocateHeading = Math.random() * Math.PI * 2) : mem.data.relocateHeading;
    }
    const want = step.dist || 120;
    const hop = Math.round(want / 2);
    const startHeading = heading;
    let blockedHops = 0;
    for (let i = 0; i < 3 && bot.entity.position.distanceTo(from) < want; i++) {
        const before = bot.entity.position.clone();
        // fix270: bound each hop so a stuck path cannot burn the relocate budget, and rotate the
        // heading after a hop that barely moved so the next hop (and the next relocate) does not
        // repeat the same blocked 120-block line (live 24 Dec: STALL — repeated relocate 120 4x).
        // fix275: progressBounded keeps the 45000 ms hard cap and cuts a hop that stays under 3
        // blocks of 3D progress for ~18 s.
        await progressBounded(bot, exploreHop(bot, mem, hop, heading), 45000).catch(() => false);
        if (bot.interrupt_code) break;
        if (bot.entity.position.distanceTo(before) < 8) {
            blockedHops++;
            heading = (heading + Math.PI / 2) % (Math.PI * 2);
            if (!avoid) mem.data.relocateHeading = heading;
            // Repeated blocked horizontal hops deep underground: try climbing out instead of
            // burning the remaining hops on the same cave walls.
            if (underground && blockedHops >= 2 && dim === 'overworld') {
                await progressBounded(bot, skills.goToSurface(bot), 30000).catch(() => false);
            }
        }
    }
    const moved = bot.entity.position.distanceTo(from);
    // If every hop made progress but the net move is still short, rotate once so the next
    // relocate does not retry the same line. Hop-level rotations already changed the heading.
    if (!avoid && moved < want / 2 && heading === startHeading) {
        mem.data.relocateHeading = (startHeading + Math.PI / 2) % (Math.PI * 2);
    }
    return { detail: `moved ${Math.round(moved)} blocks` };
}

// Pick up only useful drops near the bot (the step's own item or anything the harness keeps); junk stays on the floor.
export async function pickupUseful(bot, want = null) {
    let got = 0;
    for (let i = 0; i < 8; i++) {
        const e = bot.nearestEntity(x => x.name === 'item' && x.isValid && x.position.distanceTo(bot.entity.position) < 8 && (() => {
            const d = typeof x.getDroppedItem === 'function' ? x.getDroppedItem() : null;
            return d && d.name && (d.name === want || !isJunk(d.name));
        })());
        if (!e) break;
        await bounded(bot, skills.goToGoal(bot, new pf.goals.GoalNear(e.position.x, e.position.y, e.position.z, 0.5)), 6000);
        await new Promise(r => setTimeout(r, 250));
        got++;
        if (bot.interrupt_code) break;
    }
    return got;
}

// fix253: `hunt` shipped in #248 (planner chain, decide options, TIMEOUT_MIN, actHunt itself) but was NEVER in this
// map — every hunt step (538x over ~3 h, 0 executed) threw '[harness] no action hunt' and the bot idled at 0 progress.
// Any action label the planner/decide can emit must exist here (guarded by test/fix253-action-registry.test.js):
// TIMEOUT_MIN keys = emittable labels, ACTIONS keys = dispatchable handlers; the first must be a subset of the second.
export const ACTIONS = { find: actFind, collect: actCollect, craft: actCraft, smelt: actSmelt, kill: actKill, eat: actEat, shelter: actShelter, retreat: actRetreat, tossJunk: actTossJunk, depositChest: actDepositChest, relocate: actRelocate, equip: actEquip, fill: actFill, pour: actPour, leaveDim: actLeaveDim, surface: actSurface, recover: actRecover, cast: actCast, hunt: actHunt };
