// Goal policy: survival first, then a fixed tech-tree ladder toward the Ender Dragon (Voyager tech-tree milestones,
// GITM/Odyssey task ladders, speedrun ordering). Player chat requests are handled by the conversation layer on top.
export const LADDER = [
    { item: 'crafting_table', count: 1, station: true },
    { item: 'wooden_pickaxe', count: 1 },
    { item: 'stone_pickaxe', count: 1 },
    { item: 'stone_sword', count: 1 },
    { item: 'stone_axe', count: 1 },
    { item: 'furnace', count: 1, station: true },
    { item: 'coal', count: 8 },
    { item: 'torch', count: 8 },
    { item: 'iron_pickaxe', count: 1 },
    { item: 'iron_sword', count: 1 },
    { item: 'shield', count: 1 },
    { item: 'bucket', count: 1 },
    { item: 'iron_chestplate', count: 1 },
    { item: 'iron_leggings', count: 1 },
    { item: 'iron_helmet', count: 1 },
    { item: 'iron_boots', count: 1 },
    { item: 'diamond_pickaxe', count: 1 },
    { item: 'diamond_sword', count: 1 },
    { item: 'obsidian', count: 10, consumable: true },
    { item: 'flint_and_steel', count: 1, consumable: true },
    { special: 'build_nether_portal', dim: 'overworld' },
    { special: 'enter_nether' },
    { item: 'blaze_rod', count: 7, dim: 'the_nether', consumable: true },
    // Pearls and eyes are overworld work: endermen are reliable at night, and a parked pearl/eye
    // goal in the Nether used to block locate_stronghold so the bot never walked home.
    { item: 'ender_pearl', count: 12, consumable: true, dim: 'overworld' },
    { item: 'ender_eye', count: 12, consumable: true, dim: 'overworld' },
    { special: 'locate_stronghold', dim: 'overworld' },
    { special: 'activate_end_portal', dim: 'overworld' },
    { special: 'kill_ender_dragon', dim: 'the_end' },
];

export const NIGHT = (t) => t >= 12800 && t <= 23200;

export function entryKey(e) { return e.special ? `special:${e.special}` : `${e.item}:${e.count}`; }

export function ladderDone(entry, state) {
    if (entry.special) return !!(state.specialDone && state.specialDone(entry.special));
    // Consumables (obsidian, rods, pearls, eyes) are used up by the next step: once reached they stay done.
    // Materials (count > 1: coal, torches, obsidian, rods...) are spent by later steps (coal as smelting fuel, live
    // 23:30: coal:8 came back as a goal after smelting). Once reached they stay done; tools/armour must be held.
    if ((entry.consumable || entry.count > 1) && state.everDone && state.everDone(entryKey(entry))) return true;
    if ((state.inv[entry.item] || 0) >= entry.count) return true;
    // A filled bucket is still the bucket (water_bucket is carried for obsidian).
    if (entry.item === 'bucket' && Object.keys(state.inv).some(k => /_bucket$/.test(k) && state.inv[k] > 0)) return true;
    if (entry.station && state.stationNear(entry.item)) return true;
    // A held better tool satisfies a lower tier (stone_pickaxe satisfies wooden_pickaxe).
    const m = /^(wooden|stone|iron|diamond)_(pickaxe|sword|axe|shovel)$/.exec(entry.item);
    if (m) {
        const tiers = ['wooden', 'stone', 'iron', 'diamond', 'netherite'];
        const i = tiers.indexOf(m[1]);
        return tiers.slice(i + 1).some(t => (state.inv[`${t}_${m[2]}`] || 0) > 0);
    }
    return false;
}

// What a special consumes. A consumable entry stays "done" once reached (it is used up later), so when a special
// still lacks its inputs (live 01:50: obsidian:10 done from an earlier 10, 9 held -> build_nether_portal failed 3x
// "have 9" and parked), the missing input becomes the goal again before the special.
export const SPECIAL_NEEDS = {
    build_nether_portal: { obsidian: 10, flint_and_steel: 1 },
    locate_stronghold: { ender_eye: 1 },
    // A stronghold portal has 12 frames. Requiring only 1 eye let locate_stronghold spend the
    // stock, then activate placed a handful and failed "out of eyes" without reopening the craft.
    activate_end_portal: { ender_eye: 12 },
};
export function unmetNeed(special, state) {
    const needs = SPECIAL_NEEDS[special];
    if (!needs) return null;
    for (const [item, count] of Object.entries(needs)) {
        // Obsidian already in the frame under construction counts (live 05:21: 9 placed, 1 held -> "collect 8 obsidian").
        const placed = item === 'obsidian' && special === 'build_nether_portal' ? (state.framePlaced || 0) : 0;
        if ((state.inv[item] || 0) + placed < count) return { item, count: count - placed };
    }
    return null;
}

// The next goal: first ladder entry not done and not parked.
export function nextLadderGoal(state, parked) {
    // Parked goals may be skipped for independent later items, but a special (portal, travel, stronghold, dragon)
    // needs everything before it: never jump past a parked/undone entry into a special or beyond it (live 00:10:
    // obsidian parked -> "enter_nether" attempted with no portal).
    let pending = false;
    for (const e of LADDER) {
        if (ladderDone(e, state)) continue;
        const key = entryKey(e);
        if (e.special && pending) return null;
        if (parked(key)) { pending = true; if (e.special) return null; continue; }
        if (e.special && (!e.dim || !state.dim || e.dim === state.dim)) {
            const need = unmetNeed(e.special, state);
            if (need) {
                const nk = `${need.item}:${need.count}`;
                if (parked(nk)) return null;
                return { item: need.item, count: need.count, key: nk, forSpecial: e.special };
            }
        }
        return { ...e, key };
    }
    return null;
}
