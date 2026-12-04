// VERIFY: the only success authority. Compares declared effects with a fresh state; TRUE / FALSE / UNKNOWN.
export function invDiff(before, after) {
    const d = {};
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
        const v = (after[k] || 0) - (before[k] || 0);
        if (v !== 0) d[k] = v;
    }
    return d;
}

// Failure classes (typed): NO_TARGET, PATH_FAIL, TOOL_TIER, MISSING_INGREDIENT, INVENTORY_FULL, INTERRUPTED, TIMEOUT,
// DIED, PRIMITIVE_ERROR, NO_EFFECT.
export function classify(output) {
    const o = String(output || '');
    if (/inventory is full|no free slot|no room|not enough space|free up/i.test(o)) return 'INVENTORY_FULL';
    if (/no .* (nearby|found|within)|could not find|not found|none (nearby|found)|is either not an item/i.test(o)) return 'NO_TARGET';
    if (/path|unreachable|cannot reach|can't reach|no path|stuck/i.test(o)) return 'PATH_FAIL';
    if (/need a .*pickaxe|can(no|')t harvest|harvest .*tool|requires one of/i.test(o)) return 'TOOL_TIER';
    if (/missing|do not have enough|don't have enough|not enough|no fuel/i.test(o)) return 'MISSING_INGREDIENT';
    return 'NO_EFFECT';
}

export function verify(step, before, after, run) {
    if (run && run.died) return { verdict: 'FALSE', failure: 'DIED', gained: 0 };
    const d = invDiff(before.inv, after.inv);
    const gain = (item) => d[item] || 0;
    let ok = false, gained = 0;
    switch (step.action) {
        case 'collect': case 'kill': case 'craft': case 'smelt': case 'fill':
            gained = gain(step.item); ok = gained > 0; break;
        case 'find':
            ok = !!after.sees(step.kind, step.target); gained = ok ? 1 : 0; break;
        case 'eat':
            ok = after.food > before.food || gain(step.item) < 0; break;
        case 'tossJunk':
            // Verified after the walk-away: the tossed items must still be gone (not re-collected).
            ok = (step.items || [{ item: step.item }]).every(i => gain(i.item) < 0); break;
        case 'cast':
        case 'pour':
            ok = !!(after.sees && after.sees('block', 'obsidian')); gained = ok ? 1 : 0; break;
        case 'equip':
            // Verified by the slot, not the text: the item is no longer in gearToEquip's list (worn).
            ok = !!(after.gearNext !== undefined && after.gearNext !== step.item); break;
        case 'recover':
            gained = Object.values(d).reduce((a, n) => a + (n > 0 ? n : 0), 0); ok = gained > 0; break;
        case 'surface':
            ok = !after.headInWater; gained = ok ? 1 : 0; break;
        case 'leaveDim':
            ok = after.dim !== step.target; gained = ok ? 1 : 0; break;
        case 'relocate':
            ok = !!(before.pos && after.pos && before.pos.distanceTo(after.pos) >= (step.dist || 100) / 3); gained = ok ? 1 : 0; break;
        case 'shelter':
            // shelterNow reports whether it enclosed the bot; a false return or lost health is a real failure.
            ok = /shelterNow -> true/.test((run && run.output) || '') && after.health >= before.health; break;   // abandoned = not sheltered
        case 'retreat':
            ok = true; break;   // reflex: the effect is distance from danger, not learned from
        default:
            return { verdict: 'UNKNOWN', failure: 'PRIMITIVE_ERROR', gained: 0 };
    }
    if (ok) return { verdict: 'TRUE', failure: null, gained, partial: (step.action !== 'find' && gained < (step.count || 1)) };
    if (run && run.timedout) return { verdict: 'FALSE', failure: 'TIMEOUT', gained: 0 };
    if (run && run.interrupted) return { verdict: 'UNKNOWN', failure: 'INTERRUPTED', gained: 0 };
    return { verdict: 'FALSE', failure: classify(run && run.output), gained: 0 };
}
