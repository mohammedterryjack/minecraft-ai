// Endgame special steps (P4): things the item planner cannot express. Each is a typed action with a completion
// predicate checked against fresh state (VERIFY). Route follows the standard any% order (Voyager/Odyssey task ladders,
// speedrun knowledge): portal -> nether (blaze rods, pearls) -> back -> eyes -> stronghold -> end portal -> dragon.
import * as skills from '../agent/library/skills.js';
import Vec3 from 'vec3';
import { scanNearby } from './perception.js';
import { scanStandArea, landingBadNear, normaliseLanding } from '../agent/library/world.js';
import { NOT_REACHED_FORGET } from './memory.js';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const dimOf = (bot) => String(bot.game && bot.game.dimension || 'overworld').replace('minecraft:', '');

// Corner-less 4x5 frame in the x-y plane at z: 10 obsidian, cobblestone corners as scaffolding.
export function portalLayout(o) {
    const obs = [], corners = [], interior = [];
    for (const dx of [1, 2]) { obs.push(o.offset(dx, 0, 0)); obs.push(o.offset(dx, 4, 0)); }
    for (const dx of [0, 3]) for (const dy of [1, 2, 3]) obs.push(o.offset(dx, dy, 0));
    for (const dx of [0, 3]) for (const dy of [0, 4]) corners.push(o.offset(dx, dy, 0));
    for (const dx of [1, 2]) for (const dy of [1, 2, 3]) interior.push(o.offset(dx, dy, 0));
    return { obs, corners, interior, light: o.offset(1, 0, 0) };
}

function lastPlaceReason(bot) {
    const lines = String(bot && bot.output || '').trim().split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].replace(/\s+\[food[^\]]*\]\s*$/, '').trim();
        if (/FAILED|Cannot place|Don't have|in the way|nothing to place|already at/i.test(line)) return line.slice(0, 180);
    }
    return '';
}

async function placeAt(bot, name, p) {
    const b = bot.blockAt(p);
    if (b && b.name === name) return { ok: true, reason: '' };
    if (b && b.name !== 'air' && b.name !== 'cave_air' && b.name !== 'water' && b.name !== 'lava') await skills.breakBlockAt(bot, p.x, p.y, p.z);
    const ok = await skills.placeBlock(bot, name, p.x, p.y, p.z, 'bottom');
    const now = bot.blockAt(p);
    if (ok || (now && now.name === name)) return { ok: true, reason: '' };
    return { ok: false, reason: lastPlaceReason(bot) || `placeBlock returned false for ${name} at ${p.x},${p.y},${p.z}` };
}

// Standing spots around a portal frame: default front, other side, beside each pillar, and on
// the bottom row (elevated) so upper-pillar faces sit below the eyes.
export function portalStandSpots(o, sz) {
    const spots = [
        o.offset(1, 0, sz),
        o.offset(2, 0, sz),
        o.offset(1, 0, -sz),
        o.offset(2, 0, -sz),
        o.offset(0, 0, sz),
        o.offset(3, 0, sz),
        o.offset(1, 1, 0),
        o.offset(2, 1, 0),
        o.offset(3, 0, 0),
        o.offset(0, 0, 0),
    ];
    const seen = new Set();
    return spots.filter(p => {
        const k = `${p.x},${p.y},${p.z}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
    });
}

async function reachStand(bot, stand) {
    await skills.goToPosition(bot, stand.x + 0.5, stand.y, stand.z + 0.5, 0.8).catch(() => false);
    return bot.entity.position.distanceTo(new Vec3(stand.x + 0.5, stand.y, stand.z + 0.5)) <= 3;
}

// The frame under construction (mem.data.portalSite): reused by the next attempt, and its obsidian is never mined back
// by collect (live 04:55: a failed build placed 2-3 obsidian, then "collect 1 obsidian" dug them out again, loop).
let SITE = null;
export const SITE_REUSE = 200;
export function setPortalSite(site) { SITE = site && typeof site.x === 'number' ? site : null; }
// Obsidian already placed in the frame in progress (counts toward the 10 the portal needs).
export function framePlaced(bot) {
    if (!SITE || !bot || !bot.blockAt) return 0;
    const q = bot.entity && bot.entity.position;
    if (q && (SITE.dim && SITE.dim !== dimOf(bot) || Math.hypot(SITE.x - q.x, SITE.z - q.z) > SITE_REUSE)) return 0;
    return portalLayout(new Vec3(SITE.x, SITE.y, SITE.z)).obs.filter(p => { const b = bot.blockAt(p); return b && b.name === 'obsidian'; }).length;
}
export function portalSiteCells() {
    if (!SITE) return [];
    const L = portalLayout(new Vec3(SITE.x, SITE.y, SITE.z));
    return [...L.obs, ...L.corners];
}

const AIRISH = /^(air|cave_air|short_grass|tall_grass|grass|fern|large_fern|snow|dead_bush|.*_flower|dandelion|poppy|vine|leaf_litter)$/;
const isSolid = (b) => !!b && b.boundingBox === 'block' && !/lava|water|leaves/.test(b.name);
// A place to build: a 4-wide solid floor, the 4x5 frame cells and the interior empty (or plants), and a 2-wide standing
// spot 2 blocks in front with a floor, so every frame cell is within reach (max ~4.1) from one spot.
export function findPortalSite(bot, r = 10, bad = null) {
    const p = bot.entity.position.floored();
    let best = null, bd = Infinity;
    for (let dy = -3; dy <= 3; dy++) for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
        const o = p.offset(dx, dy, dz);
        let ok = true;
        for (let i = 0; i < 4 && ok; i++) {
            if (!isSolid(bot.blockAt(o.offset(i, -1, 0)))) ok = false;
            for (let j = 0; j < 5 && ok; j++) { const b = bot.blockAt(o.offset(i, j, 0)); if (!b || !AIRISH.test(b.name)) ok = false; }
        }
        if (!ok) continue;
        if (bad && bad(o)) continue;   // fix247: sites whose nether landing column already failed the stand scan are refused
        for (const sz of [-2, 2]) {
            let st = true;
            for (const i of [1, 2]) {
                if (!isSolid(bot.blockAt(o.offset(i, -1, sz)))) st = false;
                for (const j of [0, 1]) { const b = bot.blockAt(o.offset(i, j, sz)); if (!b || !AIRISH.test(b.name)) st = false; }
                for (const j of [0, 1]) { const b = bot.blockAt(o.offset(i, j, sz / 2)); if (!b || !AIRISH.test(b.name)) st = false; }
            }
            if (!st) continue;
            const d = dx * dx + dz * dz + 4 * dy * dy;
            if (d < bd) { bd = d; best = { o, sz }; }
            break;
        }
    }
    return best;
}

export async function buildNetherPortal(bot, mem) {
    const inv = Object.fromEntries(bot.inventory.items().map(i => [i.name, 0]));
    for (const i of bot.inventory.items()) inv[i.name] += i.count;
    const prev = mem.data.portalSite;
    const here = bot.entity.position;
    let site = null;
    // Reuse the frame in progress from anywhere reasonable (its obsidian already counts toward the 10 in the ladder;
    // live 05:44 the bot was 54 blocks away, so a 32 limit would have demanded 10 more).
    if (prev && prev.dim === dimOf(bot) && Math.hypot(prev.x - here.x, prev.z - here.z) <= SITE_REUSE) site = { o: new Vec3(prev.x, prev.y, prev.z), sz: prev.sz || -2 };
    const L0 = site ? portalLayout(site.o) : null;
    const placedObs = L0 ? L0.obs.filter(p => { const b = bot.blockAt(p); return b && b.name === 'obsidian'; }).length : 0;
    if ((inv.obsidian || 0) + placedObs < 10 || !inv.flint_and_steel) return { detail: `need 10 obsidian + flint_and_steel (have ${inv.obsidian || 0}${placedObs ? ` + ${placedObs} in the frame` : ''})` };
    const fill = ['cobblestone', 'cobbled_deepslate', 'dirt', 'stone'].find(n => (inv[n] || 0) >= 4);
    if (!fill) return { detail: 'need 4 cobblestone/dirt for frame corners' };
    if (!site) site = findPortalSite(bot, 10, (o) => landingBadNear(mem.data.badLandings, o));
    // fix247 (Mo, 7 Dec): sites whose NETHER landing column already failed the stand scan are
    // refused (mem.data.badLandings, written by usePortal on a refused landing). Portals whose
    // columns overlap can generate the SAME lava pocket (exit searches the x/8, z/8 column,
    // https://minecraft.wiki/w/Portal#Mechanics) — so "somewhere else" must be far enough to
    // pick a different nether search column, not just a different overworld ledge.
    if (!site) { const dug = bot.entity.position.floored().offset(2, 0, 0);
        if (landingBadNear(mem.data.badLandings, dug)) return { detail: 'every portal site in reach lands on a nether landing that failed the stand-area scan — walk far away (>=400 blocks) and build where the nether landing column was never tried', remedy: { action: 'relocate', target: 'explore', dist: 400, why: 'portal site in dead zone: relocate far away before retrying', avoid: { x: bot.entity.position.x, z: bot.entity.position.z } } };
        site = { o: dug, sz: -2, dug: true };   // old behaviour: clear cells
    }
    const o = site.o, L = portalLayout(o);
    mem.data.portalSite = { x: o.x, y: o.y, z: o.z, sz: site.sz, dim: dimOf(bot) }; mem.save && mem.save();
    setPortalSite(mem.data.portalSite);
    const stands = portalStandSpots(o, site.sz);
    let stood = false;
    for (const stand of stands) {
        if (await reachStand(bot, stand)) { stood = true; break; }
        if (bot.interrupt_code) return { detail: 'interrupted' };
    }
    if (!stood) return { detail: `NO_PATH: could not reach the portal site stand spot ${stands[0]}` };
    if (bot.interrupt_code) return { detail: 'interrupted' };
    for (const p of L.interior) { const b = bot.blockAt(p); if (b && !/^(air|cave_air)$/.test(b.name)) await skills.breakBlockAt(bot, p.x, p.y, p.z); if (bot.interrupt_code) return { detail: 'interrupted' }; }
    // Bottom-up so every block has a support or neighbour to place against (a top corner placed first would float).
    const plan = [...L.corners.map(p => ({ p, name: fill })), ...L.obs.map(p => ({ p, name: 'obsidian' }))].sort((a, b) => a.p.y - b.p.y);
    // Several passes: a block that had nothing to build off in pass 1 often has a neighbour after it (live 05:20: top-left
    // corner failed, so the top obsidian next to it had no support and failed too; its right neighbour came later).
    // Corners are scaffolding only (a corner-less frame lights fine).
    const placePass = async (todo) => {
        const failed = [];
        const next = [];
        for (const it of todo) {
            const { p, name } = it;
            const r = await placeAt(bot, name, p).catch((e) => ({ ok: false, reason: String(e && e.message || e) }));
            const b = bot.blockAt(p);
            if (!r.ok && !(b && b.name === name)) { failed.push(`${name}@${p.x},${p.y},${p.z}${r.reason ? ` (${r.reason})` : ''}`); next.push(it); }
            if (bot.interrupt_code) return { interrupted: true, failed, next };
        }
        return { interrupted: false, failed, next };
    };
    let failed = [];
    let todo = plan;
    for (let pass = 0; pass < 3 && todo.length; pass++) {
        const r = await placePass(todo);
        failed = r.failed;
        if (r.interrupted) return { detail: `interrupted; failed ${failed.join(' ')}` };
        if (r.next.length === todo.length) break;   // no progress
        todo = r.next;
    }
    // Live 24-25 Dec: the far-pillar cells at y+2/y+3 stayed empty from the default stand (click
    // face above the eyes). Retry remaining cells from alternate stands, including an elevated
    // stand on the bottom row, before declaring the frame incomplete.
    let missing = L.obs.filter(p => { const b = bot.blockAt(p); return !b || b.name !== 'obsidian'; });
    if (missing.length) {
        for (const stand of stands.slice(1)) {
            if (bot.interrupt_code) return { detail: `interrupted; failed ${failed.slice(0, 4).join(' ')}` };
            if (!(await reachStand(bot, stand))) continue;
            const retry = missing.map(p => ({ p, name: 'obsidian' }));
            const r = await placePass(retry);
            failed = r.failed;
            if (r.interrupted) return { detail: `interrupted; failed ${failed.join(' ')}` };
            missing = L.obs.filter(p => { const b = bot.blockAt(p); return !b || b.name !== 'obsidian'; });
            if (!missing.length) break;
        }
    }
    missing = L.obs.filter(p => { const b = bot.blockAt(p); return !b || b.name !== 'obsidian'; });
    if (missing.length) return { detail: `frame incomplete at ${o}: ${missing.length} obsidian missing; failed ${failed.slice(0, 4).join(' ')}` };
    const fs = bot.inventory.items().find(i => i.name === 'flint_and_steel');
    await bot.equip(fs, 'hand');
    const base = bot.blockAt(L.light);
    await bot.lookAt(base.position.offset(0.5, 1, 0.5), true);
    await sleep(150);
    await bot.activateBlock(base, new Vec3(0, 1, 0));
    await sleep(1000);
    const lit = bot.blockAt(L.light.offset(0, 1, 0));
    if (lit && lit.name === 'nether_portal') {
        mem.data.portals = mem.data.portals || {};
        mem.data.portals.overworld = { x: L.light.x, y: L.light.y + 1, z: L.light.z };
        delete mem.data.portalSite; setPortalSite(null); mem.save && mem.save();
        return { detail: 'portal lit' };
    }
    return { detail: `portal not lit (${lit ? lit.name : 'unknown'}) at ${o}` };
}

// A remembered portal further than this is not worth the trek (live 01:35: 2,300 blocks away at night, health 4,
// drowned on the way); building a new one is cheaper. Same limit decides whether build_nether_portal is done.
export const PORTAL_REACH = 300;
// Overworld: a portal farther than PORTAL_REACH is cheaper to rebuild than to trek (live 01:35).
// Nether: the portal is the only exit. A fortress hunt walks well past 300 blocks, and forgetting
// the return portal stranded the bot with "no nether_portal known".
export const NETHER_PORTAL_REACH = 100000;
export function portalReachFor(dim) {
    return dim === 'the_nether' ? NETHER_PORTAL_REACH : PORTAL_REACH;
}
const portalNear = (mem, pos, dim) => {
    const q = mem.data.portals && mem.data.portals[dim];
    if (q && (!pos || Math.hypot(q.x - pos.x, q.z - pos.z) <= PORTAL_REACH)) return true;
    return !!(mem.knownBlock && mem.knownBlock('nether_portal', pos || null, PORTAL_REACH, dim));
};

// fix244 (live icefox2000, 5 Dec): landing guard. 45 successful enter_nether / ~116 deaths in 18 h —
// every death was the same loop: the portal delivered the bot into or next to lava (deaths at y 31-90
// in the_nether: swim-in-lava, burn, Magma Cube on magma), it burned/drowned, died, respawned and
// re-entered THE SAME portal forever. Generic rule: on arrival, if the cell the bot occupies or the
// cell under it is hot (lava/fire/soul_fire/magma/campfire — same hot class as modes.js HOT),
// the landing is refused: flee back through the portal, and forget the portal pair (memory + site)
// so the ladder reopens build_nether_portal and findPortalSite builds a portal at a safe site
// (its Nether exit then generates with obsidian floor / cleared lava instead of this lava pocket).
// fix247 (Mo): the 3-cell hotCell probe is REPLACED by world.scanStandArea — the same stand-area
// scan the hunt stand choice uses: on/in lava, ringed on >=2 sides, or no solid escape route.

// Walk into the nearest portal of `blockName` and wait for the dimension change.
export async function usePortal(bot, mem, blockName = 'nether_portal') {
    const from = dimOf(bot);
    let target = null;
    const m = await scanNearby(bot, { r: 24, dy: 12 });
    if (m.has(blockName)) target = m.get(blockName).pos;
    const p = bot.entity.position;
    const reach = portalReachFor(from);
    if (!target && mem.data.portals && mem.data.portals[from]) { const q = mem.data.portals[from]; if (Math.hypot(q.x - p.x, q.z - p.z) <= reach) target = new Vec3(q.x, q.y, q.z); }
    if (!target && mem.knownBlock) { const q = mem.knownBlock(blockName, p, reach, from); if (q) target = new Vec3(q.x, q.y, q.z); }
    if (!target) return { detail: `no ${blockName} known in ${from}` };
    await skills.goToPosition(bot, target.x + 0.5, target.y, target.z + 0.5, 0);
    // fix285: if the walk did not end next to the target while the bot is still in the same dimension,
    // the dimension change cannot happen here — report false instead of waiting ~20s for it (a remembered
    // portal 210-280 blocks away was never reached in one action, so the bot parked, drifted off, and
    // looped). If the dimension already changed, we are in the landing path below. The remembered
    // location stays valid: it is not forgotten, only the futile wait is dropped.
    if (dimOf(bot) === from && bot.entity.position.distanceTo(target) >= 4) {
        const forgot = mem.notReached && mem.notReached(blockName, target);
        if (forgot) {
            if (mem.data.portals) delete mem.data.portals[from];
            if (mem.save) mem.save();
            return { detail: `${blockName} at ${target} not reached ${NOT_REACHED_FORGET}x; forgotten`, forgotten: true };
        }
        return { detail: `still ${Math.round(bot.entity.position.distanceTo(target))} blocks from ${blockName} at ${target} — not reached` };
    }
    // Arrived at the remembered location (or the dimension changed): the target is reachable again,
    // so reset the not-reached count — a temporary blockage must not accumulate toward a forget.
    if (mem.resetNotReached) mem.resetNotReached(blockName, target);
    // Arrived next to the target: check the block at the remembered location is actually the portal;
    // if not, forget it so the ladder rebuilds/relights instead of retrying a broken location.
    const here = bot.blockAt(target);
    if (dimOf(bot) === from && !(here && here.name === blockName)) {
        if (mem.data.portals) delete mem.data.portals[from];
        if (mem.forgetBlockNear) mem.forgetBlockNear(blockName, target, 6);
        return { detail: `${blockName} at ${target} is gone; forgotten` };
    }
    for (let i = 0; i < 20 && dimOf(bot) === from; i++) { await sleep(1000); if (bot.interrupt_code) break; }
    const to = dimOf(bot);
    if (to !== from) {
        mem.data.portals = mem.data.portals || {};
        // fix247: one stand-area scan at the arrival cell (was the 3-cell landingHot probe).
        const badSpot = scanStandArea(bot, bot.entity.position);
        if (badSpot) {
            // fix244 landing guard, widened: try to flee back through this portal, then forget the
            // pair either way — a portal that lands you in lava must not stay "known" (live 4-5
            // Dec: the bot re-entered the SAME lava-lake portal ~45x).
            const landPos = bot.entity.position;
            const landCol = to === 'the_nether' ? normaliseLanding(landPos, to) : null;
            const m2 = await scanNearby(bot, { r: 24, dy: 12 });
            const back = m2.has(blockName) ? m2.get(blockName).pos : null;
            if (back) {
                await skills.goToPosition(bot, back.x + 0.5, back.y + 1, back.z + 0.5, 0).catch(() => {});
                for (let i = 0; i < 20 && dimOf(bot) === to; i++) { await sleep(1000); if (bot.interrupt_code) break; }
            }
            delete mem.data.portals[from]; delete mem.data.portals[to];
            delete mem.data.portalSite; setPortalSite(null);
            if (mem.forgetBlockNear) { mem.forgetBlockNear(blockName, target, 6); if (back) mem.forgetBlockNear(blockName, back, 6); }
            if (landCol) {
                // Remember WHERE the landing failed: buildNetherPortal refuses any new site whose
                // nether landing column lies within BAD_LANDING_R of this column, forcing the
                // rebuild far enough away to generate a DIFFERENT nether landing (Mo, 7 Dec).
                mem.data.badLandings = mem.data.badLandings || [];
                if (!mem.data.badLandings.some(b => b.dim === to && Math.hypot(b.x - landCol.x, b.z - landCol.z) < 8)) {
                    mem.data.badLandings.push({ x: landCol.x, z: landCol.z, dim: to });
                    if (mem.data.badLandings.length > 12) mem.data.badLandings.splice(0, mem.data.badLandings.length - 12);
                }
            }
            mem.save && mem.save();
            return { detail: `landing in ${to} refused by stand-area scan (${badSpot}) — portal pair forgotten, ${dimOf(bot) === from ? `fled back to ${from}` : `refusing to stay in ${to}`}` };
        }
        mem.data.portals[from] = { x: Math.floor(target.x), y: Math.floor(target.y), z: Math.floor(target.z) };   // the way back
        mem.data.portals[to] = { x: Math.floor(bot.entity.position.x), y: Math.floor(bot.entity.position.y), z: Math.floor(bot.entity.position.z) };
        mem.data.visited = mem.data.visited || {}; mem.data.visited[to] = new Date().toISOString();
        return { detail: `entered ${to}` };
    }
    return { detail: `still in ${from}` };
}

// Eye of ender triangulation: throw, read the eye's horizontal heading, travel along it; when the eye rises almost
// vertically the stronghold is underneath -> dig down until an end_portal_frame is in the scan.
export function eyeHeading(p1, p2) {
    const dx = p2.x - p1.x, dz = p2.z - p1.z, h = Math.hypot(dx, dz);
    return { dx: h ? dx / h : 0, dz: h ? dz / h : 0, horizontal: h, vertical: p2.y - p1.y };
}

export async function locateStronghold(bot, mem) {
    const m0 = await scanNearby(bot, { r: 24, dy: 24 });
    if (m0.has('end_portal_frame')) { mem.rememberBlock('end_portal_frame', m0.get('end_portal_frame').pos, dimOf(bot)); return { detail: 'end portal frame in sight' }; }
    const eye = bot.inventory.items().find(i => i.name === 'ender_eye');
    if (!eye) return { detail: 'no ender_eye' };
    await bot.equip(eye, 'hand');
    await bot.look(bot.entity.yaw, 0.3);
    bot.activateItem();
    await sleep(400);
    const find = () => Object.values(bot.entities).filter(e => e.name === 'eye_of_ender').sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0];
    const e1 = find(); if (!e1) return { detail: 'thrown eye not seen' };
    const p1 = e1.position.clone(); await sleep(1200);
    const e2 = find(); const p2 = (e2 || e1).position.clone();
    const h = eyeHeading(p1, p2);
    mem.data.stronghold = mem.data.stronghold || { throws: [] };
    mem.data.stronghold.throws.push({ at: { x: Math.floor(bot.entity.position.x), z: Math.floor(bot.entity.position.z) }, dx: h.dx, dz: h.dz, t: Date.now() });
    await sleep(2500);   // let the eye drop and pick it up (it shatters 20% of the time)
    await skills.pickupNearbyItems(bot).catch(() => {});
    if (h.horizontal < 0.3 && h.vertical > 0) {
        for (let i = 0; i < 8; i++) {
            await skills.digDown(bot, 8);
            const m = await scanNearby(bot, { r: 24, dy: 16 });
            if (m.has('end_portal_frame')) { mem.rememberBlock('end_portal_frame', m.get('end_portal_frame').pos, dimOf(bot)); return { detail: 'stronghold found below' }; }
            if (bot.interrupt_code) break;
        }
        return { detail: 'eye pointed down but no frame found yet' };
    }
    const p = bot.entity.position;
    const ok = await skills.travelTo(bot, Math.round(p.x + h.dx * 250), Math.round(p.y), Math.round(p.z + h.dz * 250), 20);
    return { detail: `followed eye 250 blocks (${ok ? 'arrived' : 'partial'})` };
}

export async function activateEndPortal(bot, mem) {
    let m = await scanNearby(bot, { r: 12, dy: 6 });
    if (!m.has('end_portal') && !m.has('end_portal_frame')) {
        // Go back to the remembered stronghold portal room (also the route back to the end after a death).
        const k = mem.knownBlock('end_portal_frame', bot.entity.position, 100000, dimOf(bot));
        if (!k) return { detail: 'no end_portal_frame known' };
        await skills.travelTo(bot, k.x, k.y, k.z, 40);
        m = await scanNearby(bot, { r: 12, dy: 6 });
    }
    if (m.has('end_portal')) return usePortal(bot, mem, 'end_portal');
    const frameId = bot.registry.blocksByName.end_portal_frame.id;
    const frames = bot.findBlocks({ matching: frameId, maxDistance: 16, count: 12 }).map(p => bot.blockAt(p)).filter(Boolean);
    if (!frames.length) return { detail: 'no end_portal_frame near' };
    let placed = 0;
    for (const f of frames) {
        const props = f.getProperties ? f.getProperties() : {};
        if (props.eye === true || props.eye === 'true') continue;
        const eye = bot.inventory.items().find(i => i.name === 'ender_eye');
        if (!eye) return { detail: `out of eyes after ${placed}` };
        await skills.goToPosition(bot, f.position.x, f.position.y + 1, f.position.z, 3);
        await bot.equip(eye, 'hand');
        await bot.lookAt(f.position.offset(0.5, 1, 0.5));
        await bot.activateBlock(f, new Vec3(0, 1, 0));
        placed++;
        await sleep(300);
        if (bot.interrupt_code) break;
    }
    await sleep(1000);
    const m2 = await scanNearby(bot, { r: 12, dy: 6 });
    if (m2.has('end_portal')) return usePortal(bot, mem, 'end_portal');
    return { detail: `placed ${placed} eyes; portal not open yet` };
}

// Best effort: shoot/strike reachable end crystals first, then hit the dragon when it perches at the fountain.
export async function fightDragon(bot) {
    if (dimOf(bot) !== 'the_end') return { detail: 'not in the end' };
    for (let i = 0; i < 10; i++) {
        // Crystals sit on obsidian pillars ~20-40 blocks from the fountain. A 6-block filter
        // never saw them, so the dragon kept healing and the fight could not finish.
        const crystals = Object.values(bot.entities).filter(e => e && e.name === 'end_crystal' && e.position);
        crystals.sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position));
        const crystal = crystals[0];
        if (crystal) {
            if (crystal.position.distanceTo(bot.entity.position) > 4) {
                await skills.goToPosition(bot, crystal.position.x, crystal.position.y, crystal.position.z, 3);
            }
            await skills.attackEntity(bot, crystal, true);
            continue;
        }
        const dragon = Object.values(bot.entities).find(e => e.name === 'ender_dragon');
        if (dragon && dragon.position.distanceTo(bot.entity.position) < 8) { await skills.attackEntity(bot, dragon, false); continue; }
        if (dragon) { await skills.goToPosition(bot, dragon.position.x, dragon.position.y, dragon.position.z, 4); continue; }
        await skills.goToPosition(bot, 0, 64, 0, 4);   // the fountain at (0, ~64, 0): the dragon perches here
        await sleep(2000);
        if (bot.interrupt_code) break;
    }
    const alive = Object.values(bot.entities).some(e => e.name === 'ender_dragon');
    return { detail: alive ? 'dragon still alive' : 'no dragon in sight' };
}

// Completion predicates (VERIFY for specials), over the harness snapshot + memory.
export const SPECIAL_DONE = {
    // A usable overworld portal is known (built, or found). Having visited the nether is not enough: the portal used
    // may have been broken since (live 00:32).
    build_nether_portal: (s, mem) => (s && s.dim && s.dim !== 'overworld') ? true : portalNear(mem, s && s.pos, 'overworld'),
    enter_nether: (s, mem) => !!(mem.data.visited && mem.data.visited.the_nether),
    locate_stronghold: (s, mem) => !!mem.knownBlock('end_portal_frame', s.pos, 100000, 'overworld') || s.dim === 'the_end',
    activate_end_portal: (s, mem) => s.dim === 'the_end' || !!(mem.data.visited && mem.data.visited.the_end),
    kill_ender_dragon: (s, mem) => !!mem.data.dragonDead,
};
