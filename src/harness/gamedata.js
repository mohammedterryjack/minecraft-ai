// Harness game data: recipes, block sources, harvest tools and furnace inputs, read from minecraft-data only.
// Nothing here is learned or LLM-written; this is the fixed "knowledge" layer of the GITM/Plan4MC design.
import { furnaceInputsOf } from '../agent/furnace_recipes.js';

const BAD_SOURCE = /^(infested_|budding_|spawner$|bedrock$|reinforced_deepslate$|end_portal|nether_portal|.*_wall_sign$|.*_sign$|.*_bed$|.*_door$|.*_shulker_box$|chest$|barrel$|.*potted_)/;

// Corrections where minecraft-data's blockLoot disagrees with the vanilla loot tables (it lists leaves -> stick and
// apple at chance 1; vanilla is 2% and 0.5%). Data fixes only; behaviour stays generic.
const LOOT_FIX = [
    { block: /_leaves$/, item: 'stick', chance: 0.02 },
    { block: /_leaves$/, item: 'apple', chance: 0.005 },
    { block: /^gravel$/, item: 'flint', chance: 0.1 },
];

export function makeGameData(registry) {
    if (!registry || !registry.itemsByName || !registry.blocksByName) throw new Error('[harness] makeGameData: registry required');
    const itemName = (id) => (registry.items[id] ? registry.items[id].name : null);
    const recipeCache = new Map();
    function recipesFor(name) {
        if (recipeCache.has(name)) return recipeCache.get(name);
        const item = registry.itemsByName[name];
        const raw = item && registry.recipes ? (registry.recipes[item.id] || []) : [];
        const seen = new Set();
        const out = [];
        for (const r of raw) {
            const ing = {};
            let needsTable = false;
            if (Array.isArray(r.inShape)) {
                if (r.inShape.length > 2 || r.inShape.some(row => row.length > 2)) needsTable = true;
                for (const row of r.inShape) for (const cell of row) {
                    const id = cell && typeof cell === 'object' ? cell.id : cell;
                    if (id === null || id === undefined || id < 0) continue;
                    const n = itemName(id); if (!n) continue;
                    ing[n] = (ing[n] || 0) + 1;
                }
            } else if (Array.isArray(r.ingredients)) {
                if (r.ingredients.length > 4) needsTable = true;
                for (const cell of r.ingredients) {
                    const id = cell && typeof cell === 'object' ? cell.id : cell;
                    const n = itemName(id); if (!n) continue;
                    ing[n] = (ing[n] || 0) + 1;
                }
            } else continue;
            if (Object.keys(ing).length === 0) continue;
            const yieldN = r.result && r.result.count ? r.result.count : 1;
            const key = JSON.stringify([Object.entries(ing).sort(), yieldN, needsTable]);
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({ ingredients: ing, yield: yieldN, needsTable });
        }
        recipeCache.set(name, out);
        return out;
    }
    const sourceIndex = new Map();   // item name -> [block names whose drops include it]
    for (const b of Object.values(registry.blocksByName)) {
        if (!Array.isArray(b.drops) || b.drops.length === 0) continue;
        if (BAD_SOURCE.test(b.name)) continue;
        if (b.diggable === false || b.hardness === null || b.hardness < 0) continue;
        for (const d of b.drops) {
            const id = d && typeof d === 'object' ? (d.drop && typeof d.drop === 'object' ? d.drop.id : d.drop ?? d.id) : d;
            const n = itemName(id); if (!n) continue;
            if (!sourceIndex.has(n)) sourceIndex.set(n, []);
            const list = sourceIndex.get(n);
            if (!list.includes(b.name)) list.push(b.name);
        }
    }
    // Chance drops from block loot tables (gravel -> flint 1/3). Silk-touch-only and rare (<10%) drops are not plans.
    const chanceOf = new Map();   // `${item}<${block}` -> drop chance
    const rare = new Set();       // `${item}<${block}` with chance < 10% (leaves -> stick 2%): never a plan source
    if (registry.blockLoot) for (const [bname, loot] of Object.entries(registry.blockLoot)) {
        const b = registry.blocksByName[bname];
        if (!b || BAD_SOURCE.test(bname) || b.diggable === false || b.hardness === null || b.hardness < 0) continue;
        // minecraft-data splits dropChance evenly over the silk-touch / no-silk-touch alternatives (coal_ore -> coal 0.5,
        // live 23:05: "collectBlock(deepslate_coal_ore, 16)" for 8 coal). Without silk touch only the noSilkTouch
        // entries apply: renormalise over them.
        const drops = (loot && loot.drops) || [];
        const split = drops.some(d => d && d.silkTouch);
        const noSilkSum = drops.filter(d => d && !d.silkTouch && d.noSilkTouch).reduce((t, d) => t + (typeof d.dropChance === 'number' ? d.dropChance : 1), 0);
        for (const d of drops) {
            if (!d || !d.item || d.silkTouch || d.item === bname) continue;
            const fix = LOOT_FIX.find(f => f.block.test(bname) && f.item === d.item);
            const raw = typeof d.dropChance === 'number' ? d.dropChance : 1;
            const c = fix ? fix.chance : (split && d.noSilkTouch && noSilkSum > 0 ? Math.min(1, raw / noSilkSum) : raw);
            if (!registry.itemsByName[d.item]) continue;
            if (c < 0.1) { rare.add(`${d.item}<${bname}`); continue; }
            if (!sourceIndex.has(d.item)) sourceIndex.set(d.item, []);
            const list = sourceIndex.get(d.item);
            if (!list.includes(bname)) list.push(bname);
            if (c < 1) chanceOf.set(`${d.item}<${bname}`, Math.max(chanceOf.get(`${d.item}<${bname}`) || 0, c));
        }
    }
    // A rare loot-table drop is not a source even when the block's plain drop list names it (live 22:54: "collect 1
    // stick from cherry_leaves" planned instead of crafting sticks from planks).
    for (const key of rare) {
        if (chanceOf.has(key)) continue;   // some other drop entry of the same item is not rare
        const [item, b] = key.split('<');
        const list = sourceIndex.get(item);
        if (list) { const i = list.indexOf(b); if (i >= 0) list.splice(i, 1); if (!list.length) sourceIndex.delete(item); }
    }
    function dropChance(item, block) { return chanceOf.get(`${item}<${block}`) ?? 1; }
    for (const list of sourceIndex.values()) list.sort();
    function sourceBlocks(name) { return sourceIndex.get(name) || []; }
    function harvestTools(blockName) {
        const b = registry.blocksByName[blockName];
        if (!b || !b.harvestTools) return null;
        return Object.keys(b.harvestTools).map(id => itemName(Number(id))).filter(Boolean);
    }
    function smeltInputs(name) {
        try { return furnaceInputsOf(name); } catch (e) { return []; }
    }
    const entityDrops = new Map();   // item -> [entity names]
    if (registry.entityLoot) for (const [ent, loot] of Object.entries(registry.entityLoot)) {
        const drops = loot && Array.isArray(loot.drops) ? loot.drops : [];
        for (const d of drops) {
            const n = d && d.item; if (!n) continue;
            if (typeof d.dropChance === 'number' && d.dropChance < 0.3) continue;   // rare drops are not a plan
            if (!entityDrops.has(n)) entityDrops.set(n, []);
            entityDrops.get(n).push(loot.entity || ent);
        }
    }
    function entitySources(name) { return entityDrops.get(name) || []; }
    const isItem = (name) => Object.hasOwn(registry.itemsByName, name);
    const isBlock = (name) => Object.hasOwn(registry.blocksByName, name);
    return { registry, itemName, recipesFor, sourceBlocks, dropChance, harvestTools, smeltInputs, entitySources, isItem, isBlock };
}

// fix248: mobs that do NOT ambient-spawn — they exist only at their structure (spawner rooms/bridges).
// Wandering for them is a dead end (live 7 Dec: ~190 `find blaze` attempts over ~74 h, 0 succeeded —
// basalt-delta landings contain no fortress; blazes only sit in nether_fortress blaze-spawner rooms,
// https://minecraft.wiki/w/Blaze#Spawning and /w/Nether_Fortress#Generation). hunt <mob> (actions.js)
// chases these marker blocks instead of wandering; marker blocks are the structure's signature blocks
// (nether bricks are unique to the fortress — the same "probe the world, then approach" rule as ores).
const MOB_HABITATS = {
    blaze: { structure: 'nether_fortress', markers: ['nether_bricks', 'red_nether_bricks', 'nether_brick_fence', 'nether_brick_stairs', 'red_nether_brick_stairs', 'nether_brick_wall', 'red_nether_brick_wall'] },
};
export function habitatName(mob) { const h = MOB_HABITATS[mob]; return h ? h.structure : null; }
export function habitatBlocks(mob) { const h = MOB_HABITATS[mob]; return h ? h.markers : []; }

// Tool preference: cheapest tier first (copper and gold are skipped by default; they are not on the tech-tree path).
export const TIER_ORDER = ['wooden', 'stone', 'iron', 'diamond', 'netherite', 'copper', 'golden'];
export function tierRank(toolName) {
    const t = TIER_ORDER.findIndex(p => toolName.startsWith(p + '_'));
    return t < 0 ? TIER_ORDER.length : t;
}
