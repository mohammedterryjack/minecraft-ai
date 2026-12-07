// Deterministic backward-chaining planner (Plan4MC skill graph / GITM tech tree / Odyssey obtainItem pattern).
// Input: a typed goal {item, count}, current inventory counts and world facts. Output: an ordered list of typed steps.
// The harness executes only steps[0], verifies it, and replans from fresh state (no persistent queue).
import { tierRank } from './gamedata.js';

const NO_KILL = new Set(['villager', 'iron_golem', 'wandering_trader', 'player', 'snow_golem', 'allay', 'ender_dragon', 'wither', 'warden', 'elder_guardian', 'cat', 'wolf', 'parrot', 'horse', 'donkey', 'mule', 'llama', 'trader_llama', 'axolotl', 'fox', 'panda', 'piglin', 'zombified_piglin', 'bee', 'dolphin', 'turtle', 'sniffer', 'armadillo', 'camel', 'frog', 'goat', 'strider']);
const FUEL_BASE = ['coal', 'charcoal'];
const BUDGET = 40000;
// Prior for finding a block never seen: common terrain is found quickly, other blocks are a long search (live 04:20: a
// stick was planned from dead_bush / bamboo underground, 161 s of fruitless exploring, instead of logs -> planks -> sticks).
export const COMMON_BLOCK = /(_log|_leaves|^stone|^cobblestone|^deepslate$|^dirt|^grass_block|^sand$|^gravel|^water|^andesite|^diorite|^granite|^coal_ore|^deepslate_coal_ore|^iron_ore|^deepslate_iron_ore|^copper_ore|^tuff)$|_log$/;
export function findCost(block, known) { return known ? 8 : (COMMON_BLOCK.test(block) ? 15 : 40); }

function replaceInto(dst, src) {
    if (dst === src) return;
    for (const k of Object.keys(dst)) delete dst[k];
    Object.assign(dst, src);
}

export function itemsHeld(inv, name) { return inv[name] || 0; }

export const WORLD_OPS = [
    { item: 'water_bucket', action: 'fill', uses: 'bucket', block: 'water' },
    { item: 'lava_bucket', action: 'fill', uses: 'bucket', block: 'lava' },
    { item: 'obsidian', action: 'pour', uses: 'water_bucket', block: 'lava' },
];

export class Planner {
    // ctx: { gd, present(block)->bool, known(block)->bool, entityNear(name)->bool, stationNear(name)->bool,
    //        edgeCost(kind, target)->number>=1 (learned 1/p), banned(kind,target)->bool }
    constructor(ctx) {
        if (!ctx || !ctx.gd) throw new Error('[harness] Planner: ctx.gd required');
        this.ctx = Object.assign({ present: () => false, known: () => false, entityNear: () => false, stationNear: () => false, edgeCost: () => 1, banned: () => false }, ctx);
    }

    plan(goal, inventory) {
        if (!goal || typeof goal.item !== 'string' || !(goal.count > 0)) throw new Error(`[harness] plan: bad goal ${JSON.stringify(goal)}`);
        this.nodes = 0;
        const sim = { ...inventory };
        const r = this._need(goal.item, goal.count, sim, [], 0);
        if (!r) return { ok: false, steps: [], reason: this.lastReason || `no route to ${goal.item}` };
        return { ok: true, steps: r.steps, cost: r.cost };
    }

    _need(item, count, sim, stack, depth) {
        const have = sim[item] || 0;
        if (have >= count) return { cost: 0, steps: [], sim };
        if (++this.nodes > BUDGET) { this.lastReason = 'planner budget exceeded'; return null; }
        if (depth > 12) { this.lastReason = `too deep at ${item}`; return null; }
        if (stack.includes(item)) return null;
        const deficit = count - have;
        const st = stack.concat([item]);
        const options = [];
        const craft = this._craftOption(item, deficit, sim, st, depth); if (craft) options.push(craft);
        const mine = this._mineOption(item, deficit, sim, st, depth); if (mine) options.push(mine);
        const smelt = this._smeltOption(item, deficit, sim, st, depth); if (smelt) options.push(smelt);
        const kill = this._killOption(item, deficit, sim, st, depth); if (kill) options.push(kill);
        const wop = this._worldOption(item, deficit, sim, st, depth); if (wop) options.push(wop);
        const cast = this._castOption(item, deficit, sim, st, depth); if (cast) options.push(cast);
        if (options.length === 0) { if (!this.lastReason) this.lastReason = `no source for ${item}`; return null; }
        options.sort((a, b) => a.cost - b.cost);
        const best = options[0];
        replaceInto(sim, best.sim);
        return best;
    }

    _craftOption(item, deficit, sim0, stack, depth) {
        const recipes = this.ctx.gd.recipesFor(item);
        if (recipes.length === 0) return null;
        if (this.ctx.banned('craft', item)) return null;
        let best = null;
        // Prefer recipes whose ingredients are held or nearby (keeps search small and picks the held/near wood species).
        const scored = recipes.map(r => ({ r, held: Object.keys(r.ingredients).reduce((s, n) => s + this._avail(n, sim0, 0), 0) }))
            .sort((a, b) => b.held - a.held);
        for (const { r } of scored.slice(0, 6)) {
            const sim = { ...sim0 };
            const crafts = Math.ceil(deficit / r.yield);
            // Reversible pairs (ingot <-> nugget, ingot <-> block): use the packing recipe only with the ingredient
            // already held, never by first unpacking the target itself (live 23:08: "craft 9 iron_nugget > craft 1
            // iron_ingot" turned an ingot into nuggets and back).
            if (Object.entries(r.ingredients).some(([ing, c]) => (sim[ing] || 0) < c * crafts
                && this.ctx.gd.recipesFor(ing).some(rr => rr.ingredients[item]))) continue;
            let cost = 0; const steps = []; let ok = true;
            if (r.needsTable && !(sim.crafting_table > 0) && !this.ctx.stationNear('crafting_table')) {
                const t = this._need('crafting_table', 1, sim, stack, depth + 1);
                if (!t) ok = false; else { cost += t.cost; steps.push(...t.steps); }
            }
            for (const [ing, c] of Object.entries(r.ingredients)) {
                if (!ok) break;
                const n = this._need(ing, c * crafts, sim, stack, depth + 1);
                if (!n) { ok = false; break; }
                cost += n.cost; steps.push(...n.steps);
            }
            if (!ok) continue;
            for (const [ing, c] of Object.entries(r.ingredients)) sim[ing] = (sim[ing] || 0) - c * crafts;
            sim[item] = (sim[item] || 0) + r.yield * crafts;
            cost += 1 * this.ctx.edgeCost('craft', item);
            steps.push({ action: 'craft', item, count: r.yield * crafts, crafts, needsTable: r.needsTable });
            if (!best || cost < best.cost) best = { cost, steps, sim };
            if (best && best.cost <= 2) break;
        }
        return best;
    }

    // Cheap availability score for recipe ordering: held 3, source block present 2, craftable from available 1.
    _avail(name, sim, d) {
        if ((sim[name] || 0) > 0) return 3;
        if (this.ctx.gd.sourceBlocks(name).some(b => this.ctx.present(b))) return 2;
        if (d < 2 && this.ctx.gd.recipesFor(name).some(r => Object.keys(r.ingredients).every(n => this._avail(n, sim, d + 1) > 0))) return 1;
        return 0;
    }

    _toolFor(blockName, sim, stack, depth) {
        const tools = this.ctx.gd.harvestTools(blockName);
        if (!tools || tools.length === 0) return { cost: 0, steps: [], sim, tool: null };
        const held = tools.filter(t => (sim[t] || 0) > 0);
        if (held.length) return { cost: 0, steps: [], sim, tool: held.sort((a, b) => tierRank(a) - tierRank(b))[0] };
        const cands = tools.filter(t => !/^(copper|golden)_/.test(t)).sort((a, b) => tierRank(a) - tierRank(b));
        let best = null; let tried = 0;
        for (const t of cands) {
            if (stack.includes(t)) continue;
            const s = { ...sim };
            const r = this._need(t, 1, s, stack, depth + 1);
            if (!r) continue;
            if (!best || r.cost < best.cost) best = { ...r, tool: t };
            if (++tried >= 2) break;
        }
        return best;
    }

    _mineOption(item, deficit, sim0, stack, depth) {
                // A crafted block (planks, crafting_table, diamond_block) is never a source: in the world those are builds
        // (village houses, our own table); live 21:55 the bot tried to strip village planks instead of chopping a tree.
        const blocks = this.ctx.gd.sourceBlocks(item).filter(b => !this.ctx.banned('collect', b) && this.ctx.gd.recipesFor(b).length === 0);
        if (blocks.length === 0) return null;
        // Self-dropping blocks first (oak_log -> oak_log), then present ones; others (ores) after.
        let best = null;
        const ordered = blocks.map(b => ({ b, present: this.ctx.present(b), known: this.ctx.known(b) }))
            .sort((x, y) => (y.present - x.present) || (y.known - x.known) || ((x.b === item ? 0 : 1) - (y.b === item ? 0 : 1)) || x.b.localeCompare(y.b));
        for (const { b, present, known } of ordered.filter(o => o.present || !this.ctx.banned('find', o.b)).slice(0, 4)) {
            const sim = { ...sim0 };
            const tool = this._toolFor(b, sim, stack, depth);
            if (!tool) continue;
            replaceInto(sim, tool.sim);
            const steps = [...tool.steps];
            let cost = tool.cost;
            const chance = this.ctx.gd.dropChance ? this.ctx.gd.dropChance(item, b) : 1;
            const per = 2 * this.ctx.edgeCost('collect', b) / chance;
            if (!present) {
                cost += findCost(b, known) * this.ctx.edgeCost('find', b);
                steps.push({ action: 'find', kind: 'block', target: b });
            }
            cost += per * deficit;
            const st = { action: 'collect', block: b, item, count: deficit, tool: tool.tool };
            if (chance < 1) st.chance = chance;
            steps.push(st);
            sim[item] = (sim[item] || 0) + deficit;
            if (!best || cost < best.cost) best = { cost, steps, sim };
        }
        return best;
    }

    _fuelFor(units, sim, stack, depth) {
        const cands = [...FUEL_BASE];
        for (const [k, v] of Object.entries(sim)) if (v > 0 && /_(planks|log)$/.test(k)) cands.push(k);
        let best = null;
        for (const f of cands) {
            if (stack.includes(f)) continue;
            const per = FUEL_BASE.includes(f) ? 8 : 1.5;
            const need = Math.ceil(units / per);
            const s = { ...sim };
            const r = this._need(f, need, s, stack, depth + 1);
            if (!r) continue;
            if (!best || r.cost < best.cost) best = { ...r, fuel: f, fuelCount: need };
        }
        return best;
    }

    _smeltOption(item, deficit, sim0, stack, depth) {
        const inputs = this.ctx.gd.smeltInputs(item);
        if (!inputs.length || this.ctx.banned('smelt', item)) return null;
        let best = null;
        for (const input of inputs.slice(0, 4)) {
            if (stack.includes(input)) continue;
            const sim = { ...sim0 };
            let cost = 0; const steps = [];
            if (!(sim.furnace > 0) && !this.ctx.stationNear('furnace')) {
                const f = this._need('furnace', 1, sim, stack, depth + 1);
                if (!f) continue; cost += f.cost; steps.push(...f.steps);
            }
            const i = this._need(input, deficit, sim, stack, depth + 1);
            if (!i) continue; cost += i.cost; steps.push(...i.steps);
            const fuel = this._fuelFor(deficit, sim, stack.concat([input]), depth);
            if (!fuel) continue;
            replaceInto(sim, fuel.sim);
            cost += fuel.cost; steps.push(...fuel.steps);
            sim[input] -= deficit; sim[fuel.fuel] -= fuel.fuelCount;
            sim[item] = (sim[item] || 0) + deficit;
            cost += (3 + deficit) * this.ctx.edgeCost('smelt', item);
            steps.push({ action: 'smelt', item, count: deficit, input, fuel: fuel.fuel });
            if (!best || cost < best.cost) best = { cost, steps, sim };
        }
        return best;
    }

    // World interactions that make an item from blocks in the world (vanilla mechanics, not recipes):
    //  fill: an empty bucket on a fluid source -> filled bucket; pour: water on lava sources -> obsidian blocks, then mine.
    _worldOption(item, deficit, sim0, stack, depth) {
        const op = WORLD_OPS.find(o => o.item === item);
        if (!op || this.ctx.banned(op.action, op.block)) return null;
        const sim = { ...sim0 };
        const steps = []; let cost = 0;
        const t = this._need(op.uses, 1, sim, stack, depth + 1);
        if (!t) return null;
        replaceInto(sim, t.sim); steps.push(...t.steps); cost += t.cost;
        if (!this.ctx.present(op.block)) {
            if (this.ctx.banned('find', op.block)) return null;
            cost += findCost(op.block, this.ctx.known(op.block)) * this.ctx.edgeCost('find', op.block);
            steps.push({ action: 'find', kind: 'block', target: op.block });
        }
        if (op.action === 'fill') {
            const n = Math.min(deficit, 1);
            cost += 3 * this.ctx.edgeCost('fill', op.block);
            steps.push({ action: 'fill', block: op.block, item, count: n, uses: op.uses });
            sim[op.uses] = (sim[op.uses] || 0) - 1; sim[item] = (sim[item] || 0) + n;
            if (n < deficit) return null;   // one bucket per fill; more need more buckets (planned by the caller's count)
            return { cost, steps, sim };
        }
        // pour: water stays usable (picked back up); each pour converts several lava sources; then mine them.
        const tool = this._toolFor(item, sim, stack, depth);
        if (!tool) return null;
        replaceInto(sim, tool.sim); steps.push(...tool.steps); cost += tool.cost;
        cost += 6 * this.ctx.edgeCost('pour', op.block) + 4 * deficit;
        // No lava in sight that a pour would accept (solid floor, open top): pouring here only fails (live 03:45 x6).
        if (this.ctx.pourable && !this.ctx.pourable()) cost += 30;
        steps.push({ action: 'pour', block: op.block, item, uses: op.uses, count: deficit });
        steps.push({ action: 'collect', block: item, item, count: deficit, tool: tool.tool });
        sim[item] = (sim[item] || 0) + deficit;
        return { cost, steps, sim };
    }

    // Cast obsidian at a safe site: dig a 1-deep hole in the floor, empty a lava bucket into it, pour water on it, take the
    // water back, mine the obsidian. Works with any exposed lava (even over deep lava) and keeps the drop on solid
    // ground. One obsidian per cast; the harness replans after each step, so a small deficit is enough.
    _castOption(item, deficit, sim0, stack, depth) {
        if (item !== 'obsidian' || deficit > 3 || this.ctx.banned('cast', 'obsidian')) return null;
        const sim = { ...sim0 };
        const steps = []; let cost = 0;
        for (const need of ['water_bucket', 'lava_bucket']) {
            const t = this._need(need, 1, sim, stack, depth + 1);
            if (!t) return null;
            replaceInto(sim, t.sim); steps.push(...t.steps); cost += t.cost;
        }
        const tool = this._toolFor(item, sim, stack, depth);
        if (!tool) return null;
        replaceInto(sim, tool.sim); steps.push(...tool.steps); cost += tool.cost;
        cost += 10 * this.ctx.edgeCost('cast', 'obsidian') + 4;
        steps.push({ action: 'cast', block: 'lava', item, count: 1 });
        steps.push({ action: 'collect', block: item, item, count: 1, tool: tool.tool });
        sim.lava_bucket = (sim.lava_bucket || 0) - 1; sim.bucket = (sim.bucket || 0) + 1;
        sim[item] = (sim[item] || 0) + deficit;
        return { cost, steps, sim };
    }

    _killOption(item, deficit, sim0, stack, depth) {
        // fix248: chain = hunt <mob> > kill <mob>. `find <mob>` (random fan-out wander, 4-min budget) could never
        // reach a spawner-bound mob — 0/715 VERIFYs succeeded for blaze over ~74 h — and every mode pre-empt restarted
        // it from zero. hunt chases the mob's HABITAT (nether_fortress marker blocks for blaze) or a persistent
        // straight line, and RESUMES from mem.data.hunt. Actions without habitat (enderman) get the straight line.
        const ents = this.ctx.gd.entitySources(item).filter(e => !NO_KILL.has(e) && !this.ctx.banned('kill', e) && (this.ctx.entityNear(e) || !this.ctx.banned('hunt', e)));
        if (!ents.length) return null;
        let best = null;
        for (const e of ents) {
            const sim = { ...sim0 };
            const near = this.ctx.entityNear(e);
            const steps = [];
            let cost = 6 * deficit * this.ctx.edgeCost('kill', e);
            if (!near) { cost += 60 * this.ctx.edgeCost('hunt', e); steps.push({ action: 'hunt', entity: e, item, count: deficit }); }
            steps.push({ action: 'kill', entity: e, item, count: deficit });
            sim[item] = (sim[item] || 0) + deficit;
            if (!best || cost < best.cost) best = { cost, steps, sim };
        }
        return best;
    }
}
