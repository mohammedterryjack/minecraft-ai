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
        case 'find': {
            // fix284: seeing the block is not progress if collect can never mine what it sees. When the snapshot
            // can count COLLECTABLE targets (state.collectable — portal-frame/lava-bound/failed cells excluded,
            // same filter as actCollect), a find over only non-collectable blocks is FALSE NO_TARGET (falls
            // through to the timeout/interrupt handling below), so repeat visits to one spot feed the fail
            // counters, the edge ban and the goal park (live 30 Dec: find obsidian TRUE'd ~20x walking the bot
            // back to its own portal frame and one under-water block).
            let counted = false;
            if (step.kind !== 'entity' && after.collectable) {
                const c = after.collectable(step.target, 48);
                if (c !== -1) { ok = c > 0; gained = ok ? 1 : 0; counted = true; }
            }
            if (!counted) { ok = !!after.sees(step.kind, step.target); gained = ok ? 1 : 0; }
            break;
        }
        case 'hunt':
            // fix248: TRUE only while the FRESH scan still sees the mob (hunt ends on "spotted"; the chain then
            // re-plans and kill <mob> runs). An empty hunt gives up FALSE NO_TARGET, never PATH_FAIL.
            ok = !!after.sees('entity', step.entity); break;
        case 'eat':
            ok = after.food > before.food || gain(step.item) < 0; break;
        case 'tossJunk':
            // Verified after the walk-away: at least one tossed item must still be gone (not re-collected).
            // Items that weren't in inventory before (before count === 0) are skipped — the step can't
            // decrease what wasn't there. Success = at least one item that existed decreased.
            // fix269: use some() (like depositChest) to avoid false NO_EFFECT when one item in a batch
            // was already 0 or was re-collected; "at least one discarded" is progress.
            {
                const inStock = (step.items || [{ item: step.item }]).filter(i => (before.inv[i.item] || 0) > 0);
                ok = inStock.length > 0 && inStock.some(i => gain(i.item) < 0);
            }
            break;
        case 'depositChest':
            // Verified after the deposit: at least one deposited item must be gone from the inventory (a chest
            // is finite, so a partially-full chest leaves later items behind — counting "made progress" as
            // success avoids a retry loop, while a fully-blocked chest deposits nothing and fails loudly).
            ok = (step.items || [{ item: step.item }]).some(i => gain(i.item) < 0); break;
        case 'cast':
        case 'pour': {
            // fix284: a pour that creates no COLLECTABLE obsidian is a wasted bucket, not a success. Old rule
            // (any obsidian within 48 -> TRUE, gained synthesised as 1) verified TRUE ~20x in a row on 30 Dec
            // while collect kept failing NO_TARGET — the obsidian was all portal frame / lava-bound. TRUE now
            // requires the collectable-obsidian count within 6 to RISE (same exclusion filter as actCollect);
            // a flat/empty count is FALSE NO_EFFECT (falls through when the count is unavailable = -1).
            const c0 = before.collectable ? before.collectable('obsidian', 6) : -1;
            const c1 = after.collectable ? after.collectable('obsidian', 6) : -1;
            if (c0 === -1 || c1 === -1) { ok = !!(after.sees && after.sees('block', 'obsidian')); gained = ok ? 1 : 0; break; }
            gained = Math.max(0, c1 - c0);
            ok = c1 > c0;
            break;
        }
        case 'equip':
            // Verified by the slot, not the text: the item is no longer in gearToEquip's list (worn).
            ok = !!(after.gearNext !== undefined && after.gearNext !== step.item); break;
        case 'recover': {
            // fix246 R1: recover is only worth doing while there is something to pick up AT the death spot.
            // `ok = gained > 0` verified TRUE with NO_PATH + 0 stacks (incidental pickups on the way counted):
            // p(recover) stayed high, the failure counters stayed silent, and the LLM kept re-walking into the
            // kill zone that had just killed it (Dec 6 run 611: drowned twice at (3,23,55), slain by Red Figure
            // twice near -30,27,116/-27,27,112, died twice near -25,-60,25 — each second death happened on the
            // walk back to the death point). Not arrived -> FALSE PATH_FAIL; arrived over an empty spot
            // (drops burned/despawned) -> FALSE NO_TARGET, so both feed the learned p and the ban/park gates.
            const dp = step.pos, ap = after.pos;
            if (!dp || !ap) return { verdict: 'FALSE', failure: 'NO_TARGET', gained: 0 };
            if (Math.hypot(ap.x - dp.x, ap.y - dp.y, ap.z - dp.z) > 8) return { verdict: 'FALSE', failure: 'PATH_FAIL', gained: 0 };
            gained = Object.values(d).reduce((a, n) => a + (n > 0 ? n : 0), 0);
            ok = gained > 0;
            if (!ok) return { verdict: 'FALSE', failure: 'NO_TARGET', gained: 0 };
            break;
        }
        case 'surface':
            ok = !after.headInWater; gained = ok ? 1 : 0; break;
        case 'leaveDim':
            ok = after.dim !== step.target; gained = ok ? 1 : 0; break;
        case 'relocate':
            // fix270: a 120-block relocate that only moved ~40 blocks used to verify TRUE (dist/3),
            // so the stall window filled with "successful" hops that never left the area. Require
            // half the requested distance so a short hop is a real failure and the heading rotates.
            ok = !!(before.pos && after.pos && before.pos.distanceTo(after.pos) >= (step.dist || 100) / 2); gained = ok ? 1 : 0; break;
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
    // fix258: classify only the output that belongs to the action itself, not walk-away/side-effect lines.
    // Actions that report their own output (e.g. tossJunk's discard) are classified on it, so a side
    // effect's "Path not found" is never misread as NO_TARGET.
    const classOutput = (run && run.ownOutput) || (run && run.output);
    return { verdict: 'FALSE', failure: classify(classOutput), gained: 0 };
}
