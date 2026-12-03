// One cheap block scan per step: nearest position of every block name within a box around the bot.
// Live 3 Dec 21:39: per-name bot.findBlock calls build a full Block (with Biome) for every position, ~1 s each, and the
// planner asked dozens of names -> 21 s event-loop stall (watchdog SIGKILLs at 30 s). This reads raw state ids from
// the sync world (no Block objects) and yields to the event loop between x-slices.
import Vec3 from 'vec3';

const SKIP = new Set(['air', 'cave_air', 'void_air']);

export async function scanNearby(bot, { r = 24, dy = 12 } = {}) {
    const world = bot.world;
    const reg = bot.registry;
    if (!world || typeof world.getBlockStateId !== 'function') throw new Error('[harness] scanNearby: bot.world.getBlockStateId missing');
    const c = bot.entity.position.floored();
    const nameOf = new Map();
    const best = new Map();   // name -> { pos, d2 }
    const p = new Vec3(0, 0, 0);
    const minY = Math.max(c.y - dy, bot.game && Number.isInteger(bot.game.minY) ? bot.game.minY : -64);
    const maxY = c.y + dy;
    let t = Date.now();
    for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
            p.x = c.x + dx; p.z = c.z + dz;
            for (let y = minY; y <= maxY; y++) {
                p.y = y;
                let sid;
                try { sid = world.getBlockStateId(p); } catch (e) { sid = null; }
                if (sid === null || sid === undefined) continue;
                let name = nameOf.get(sid);
                if (name === undefined) { const b = reg.blocksByStateId[sid]; name = b ? b.name : null; nameOf.set(sid, name); }
                if (!name || SKIP.has(name)) continue;
                const d2 = dx * dx + dz * dz + (y - c.y) * (y - c.y);
                const cur = best.get(name);
                if (!cur || d2 < cur.d2) best.set(name, { pos: new Vec3(p.x, y, p.z), d2 });
            }
        }
        if (Date.now() - t > 30) { await new Promise(res => setImmediate(res)); t = Date.now(); }
    }
    return best;
}
