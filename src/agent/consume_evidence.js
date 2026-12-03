// fix70: what a skill consumes is learned WITH its evidence, so a wrong record can be outvoted by real runs.
//   skill.consumeEvidence = { runs, items: { <item>: { runs, max } } }
//     runs       - successful runs of the skill whose inventory was measured over that run alone (before -> after)
//     items[k]   - in how many of those runs k went down, and the most it went down by
// skill.consumes is DERIVED from it: the items spent in every measured run, at the largest amount seen. An item that went
// down once because something else was acting in the window drops out at the next run that does not spend it.
// A consumes map with no evidence beside it (recorded before fix70, over the task window: eatCookedMutton's
// {cobblestone, dirt, andesite, raw_copper}) has never been re-verified, so verifiedConsumes reports nothing for it.
// an inventory map lists only items held: an item absent from it is held 0 times
export const count = (inv, k) => Object.hasOwn(inv, k) ? inv[k] : 0;

export function recordConsumeEvidence(skill, inv0, inv1, discarded) {
    if (!inv0 || !inv1 || typeof inv0 !== 'object' || typeof inv1 !== 'object') throw new Error(`recordConsumeEvidence(${skill?.name}): before/after inventories are required`);
    // fix182: items the run itself threw away (skills.discard / putInChest — see tallyDisposal)
    // left the inventory by disposal, not by being spent as an input. Their toss skills' own
    // tossing reserved granite 64 / leaf_litter 74 forever ("keeping all 19 granite: 64
    // reserved", mindcraft.log 69905/72688): a disposal says nothing about needing the item.
    // The tally only credits disposal UP TO the observed drop — a drop larger than the tally
    // (e.g. 50 dropped, 30 tossed) still records the 20 the run really spent.
    const disposal = discarded instanceof Map ? discarded : new Map();
    const ev = Object.hasOwn(skill, 'consumeEvidence') ? skill.consumeEvidence : { runs: 0, items: {} };
    // fix190: evidence is only trustworthy for a disposing skill if the run accounted for disposal; a run that
    // measured without a tally (or any evidence recorded before fix182) is marked unaccounted (see verifiedConsumes).
    if (discarded instanceof Map) ev.accounted = true; else delete ev.accounted;
    ev.runs++;
    for (const k of Object.keys(inv0)) {
        const spent = count(inv0, k) - count(inv1, k) - (disposal.get(k) ?? 0);
        if (spent <= 0) continue;
        const it = Object.hasOwn(ev.items, k) ? ev.items[k] : (ev.items[k] = { runs: 0, max: 0 });
        it.runs++;
        it.max = Math.max(it.max, spent);
    }
    skill.consumeEvidence = ev;
    skill.consumes = verifiedConsumes(skill);
    return skill.consumes;
}

// fix190: consumption evidence recorded by a skill that can dispose of items is unverifiable unless the run
// accounted for disposal. fix182 subtracts the disposal tally at measurement time, but evidence recorded before
// the tally existed (or by a run without one) cannot tell "spent as input" from "thrown away": the toss skills'
// own tossing became the keep floor ("keeping all 12 dirt: 33 reserved", "keeping all 9 granite: 64 reserved",
// mindcraft.log 25 Nov — cleanupInventory granite x64, discardBulkLitter leaf_litter x74, goHoglin diorite x44
// are each their own or a child skill's tossing), and the floor blocks discard() BEFORE the skill runs, so fix182's
// "next measured run outvotes it" could never fire. Same stance as fix70's header comment: evidence that has never
// been re-verified reports nothing — the next measured run (which fix190 now taps at every disposal path) re-earns it.
export function annotateMayDispose(skills) {
    // A skill can dispose when its code calls a disposal primitive, transitively through other skills' code.
    const DISPOSAL_CALL = /\b(?:discard|tossItem|tossStack|toss|putInChest|depositToChest|_freeInventory)\s*\(/;
    const dispose = new Set();
    for (const s of skills) if (typeof s.code === 'string' && DISPOSAL_CALL.test(s.code)) dispose.add(s.name);
    let changed = true;
    while (changed) {
        changed = false;
        for (const s of skills) {
            if (dispose.has(s.name) || typeof s.code !== 'string') continue;
            for (const m of s.code.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) {
                if (dispose.has(m[1])) { dispose.add(s.name); changed = true; break; }
            }
        }
    }
    for (const s of skills) if (dispose.has(s.name)) s.mayDispose = true;
    return dispose.size;
}

export function verifiedConsumes(skill) {
    if (!Object.hasOwn(skill, 'consumeEvidence')) return {};
    const ev = skill.consumeEvidence, out = {};
    if (!ev.accounted && skill.mayDispose) return {};
    for (const [k, it] of Object.entries(ev.items)) if (it.runs === ev.runs) out[k] = it.max;
    return out;
}

// fix74: what a skill PRODUCES is learned the same way. Before, skill.effects was a union of every item that went up in any
// success window and could never shrink (voyager _learnEffects, fix32 d1ea48e; the window was the whole task until fix70
// 5d378f9). travelWestAvoidDeathHotspot was saved at 2026-11-06T02:47:40Z after code-model call #94, during which idle practice
// ran craftOneIronPickaxe x3, pickupNearbyItems, equipBestPickaxeForMining and findIronOreNearby; the task window's gains became
// its effects [crafting_table, cobblestone] (a westward walk produces neither), and every one of its practice runs (311 by 2026-11-06 15:47 GMT) then read
// "NOT SUCCESS: no gain for effects [crafting_table,cobblestone]".
//   skill.effectEvidence = { runs, items: { <item>: { runs, gained } } }
//     runs          - successful runs of the skill whose inventory was measured over that run alone (before -> after)
//     items[k].runs - of those, the runs since k was first seen gained in which k could count (no goal hint, or k in the goal)
//     items[k].gained - in how many of them k went up
// skill.effects is DERIVED from it. A goal hint (fix44) only says which ups count in that run, so a skill that makes two items
// is not outvoted on one by a run whose goal was the other.
// fix227: effects are the items the skill has been OBSERVED to produce (gained >= 1), and how often it produces each is the
//   per-item rate productRate = (gained+1)/(runs+2) (posterior mean, uniform prior: the rule voyager._posteriorMean uses).
//   Before, an item was an effect iff gained === runs, and evidence was recorded on successful runs only. So one lucky run made a
//   product for good (collectLogs: birch_planks 1/1; mineToSurface: iron_pickaxe 1/1), a real product dropped out after one
//   non-gaining run (collectLogs: oak_log 6/8 was NOT an effect), and a failed run whose goal was the claimed product never
//   counted against it. Counted failed runs now record evidence for their goal items (voyager _replay), which lowers the rate
//   instead of deleting the product, and the backchain chooses producers by this rate.
//   items[k].runs now counts measured runs (successful, or failed and counted against the skill) in which k could count.
// Effects with no evidence beside them (recorded before fix74) have never been re-verified: verifiedEffects reports none.
export function recordEffectEvidence(skill, inv0, inv1, goalItems) {
    if (!inv0 || !inv1 || typeof inv0 !== 'object' || typeof inv1 !== 'object') throw new Error(`recordEffectEvidence(${skill?.name}): before/after inventories are required`);
    if (goalItems !== null && !Array.isArray(goalItems)) throw new Error(`recordEffectEvidence(${skill?.name}): goalItems must be an array or null (no goal hint), got ${JSON.stringify(goalItems)}`);
    const counts = k => goalItems === null || goalItems.includes(k);
    const ev = Object.hasOwn(skill, 'effectEvidence') ? skill.effectEvidence : { runs: 0, items: {} };
    ev.runs++;
    for (const k of Object.keys(inv1)) {
        if (count(inv1, k) > count(inv0, k) && counts(k) && !Object.hasOwn(ev.items, k)) ev.items[k] = { runs: 0, gained: 0 };
    }
    for (const [k, it] of Object.entries(ev.items)) {
        if (!counts(k)) continue;
        it.runs++;
        if (count(inv1, k) > count(inv0, k)) it.gained++;
    }
    skill.effectEvidence = ev;
    skill.effects = verifiedEffects(skill);
    return skill.effects;
}

export function verifiedEffects(skill) {
    if (!Object.hasOwn(skill, 'effectEvidence')) return [];
    return Object.entries(skill.effectEvidence.items).filter(([, it]) => it.gained >= 1).map(([k]) => k);
}

// fix227: how often this skill produced `item` in the measured runs where it could count; null when it never has (no evidence).
export function productRate(skill, item) {
    if (!Object.hasOwn(skill, 'effectEvidence') || !Object.hasOwn(skill.effectEvidence.items, item)) return null;
    const it = skill.effectEvidence.items[item];
    if (it.gained < 1) return null;
    return posteriorRate(it.gained, it.runs);
}
// posterior mean of a success rate with a uniform prior (Laplace): (successes + 1) / (trials + 2)
export function posteriorRate(successes, trials) { return (successes + 1) / (trials + 2); }
