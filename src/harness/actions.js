// Typed actions. Each wraps existing skills.js primitives and returns a raw result; VERIFY (verify.js) judges the
// declared effect from a before/after state diff. Actions never throw past the harness.
import * as skills from '../agent/library/skills.js';
import * as world from '../agent/library/world.js';
import pf from 'mineflayer-pathfinder';

export const TIMEOUT_MIN = { collect: 4, craft: 1.5, smelt: 4, find: 4, kill: 2.5, eat: 0.5, shelter: 9, retreat: 1, tossJunk: 1 };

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

async function exploreHop(bot, mem, hop = 40) {
    // Walk to a not-recently-visited direction on the surface (Plan4MC "Finding"; Voyager exploreUntil).
    const p = bot.entity.position;
    mem.data.explore = mem.data.explore || { dir: Math.floor(Math.random() * 8) };
    const dir = mem.data.explore.dir;
    mem.data.explore.dir = (dir + 3) % 8;   // rotate so successive hops fan out
    const ang = dir * Math.PI / 4;
    const x = Math.round(p.x + Math.cos(ang) * hop), z = Math.round(p.z + Math.sin(ang) * hop);
    return skills.goToGoal(bot, new pf.goals.GoalNearXZ(x, z, 6));
}

export async function actFind(bot, step, mem) {
    const isEntity = step.kind === 'entity';
    const seen = () => isEntity ? nearestEntity(bot, step.target, 32) : nearestBlock(bot, step.target, 48);
    if (seen()) return { detail: 'already in sight' };
    if (!isEntity) {
        const known = mem.knownBlock(step.target, bot.entity.position, 256);
        if (known) {
            await skills.goToGoal(bot, new pf.goals.GoalNear(known.x, known.y, known.z, 3));
            if (seen()) return { detail: `went to remembered ${step.target} at ${known.x},${known.y},${known.z}` };
            mem.forgetBlockNear(step.target, known);   // verified empty visit -> depleted
        }
        const oreY = ORE_Y[step.target];
        if (oreY !== undefined && bot.entity.position.y > oreY + 4) {
            for (let i = 0; i < 6 && !seen() && bot.entity.position.y > oreY; i++) {
                const ok = await skills.digDown(bot, 8);
                if (bot.interrupt_code) break;
                if (!ok) break;
            }
            if (seen()) return { detail: `dug down to y ${Math.floor(bot.entity.position.y)}` };
        }
    }
    for (let i = 0; i < 4 && !seen(); i++) {
        await exploreHop(bot, mem);
        if (bot.interrupt_code) break;
    }
    return { detail: seen() ? 'found' : 'not found after exploring' };
}

export async function actCollect(bot, step, gd) {
    // A non-block item (raw_iron, diamond, coal) is collected from its loot blocks by collectBlock itself.
    const target = gd.isBlock(step.item) ? step.block : step.item;
    let n = step.count;
    if (/_log$/.test(step.item)) n = Math.max(n, 3);   // logs: collect a few at once (each tree trip is costly)
    if (step.item === 'cobblestone') n = Math.max(n, 3);
    const ok = await skills.collectBlock(bot, target, Math.min(n, 16));
    await skills.pickupNearbyItems(bot).catch(() => {});
    return { detail: `collectBlock(${target}, ${Math.min(n, 16)}) -> ${ok}` };
}

export async function actCraft(bot, step) {
    const ok = await skills.craftRecipe(bot, step.item, step.crafts || 1);
    return { detail: `craftRecipe(${step.item}, ${step.crafts || 1}) -> ${ok}` };
}

export async function actSmelt(bot, step) {
    const ok = await skills.smeltItem(bot, step.input, step.count);
    return { detail: `smeltItem(${step.input}, ${step.count}) -> ${ok}` };
}

export async function actKill(bot, step) {
    const ok = await skills.attackNearest(bot, step.entity, true);
    await skills.pickupNearbyItems(bot).catch(() => {});
    return { detail: `attackNearest(${step.entity}) -> ${ok}` };
}

export async function actEat(bot, step) {
    const ok = await skills.consume(bot, step.item);
    return { detail: `consume(${step.item}) -> ${ok}` };
}

export async function actShelter(bot) {
    const ok = await skills.shelterNow(bot);
    return { detail: `shelterNow -> ${ok}` };
}

export async function actRetreat(bot) {
    const ok = await skills.avoidEnemies(bot, 16);
    return { detail: `avoidEnemies -> ${ok}` };
}

export async function actTossJunk(bot, step) {
    const ok = await skills.discard(bot, step.item, step.count);
    return { detail: `discard(${step.item}, ${step.count}) -> ${ok}` };
}

export const ACTIONS = { find: actFind, collect: actCollect, craft: actCraft, smelt: actSmelt, kill: actKill, eat: actEat, shelter: actShelter, retreat: actRetreat, tossJunk: actTossJunk };
