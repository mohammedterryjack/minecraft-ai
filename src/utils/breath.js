// Shared breath / submersion checks. Harness survival, swim recovery, and
// self_preservation must agree on whether the bot can breathe: live 25 Dec
// icefox drowned twice because harness started `surface air` from eye-level
// water while modes only inspected the block at feet+1 named 'water'.

export function blockHoldsBreath(block) {
    if (!block) return false;
    if (block.name === 'water' || block.name === 'bubble_column') return true;
    if (block.isWaterlogged === true) return true;
    try {
        const props = typeof block.getProperties === 'function' ? block.getProperties() : null;
        if (props && (props.waterlogged === true || props.waterlogged === 'true')) return true;
    } catch (e) { /* unloaded / mock blocks */ }
    return false;
}

function sampleOffsets(bot) {
    const eye = bot && bot.entity && typeof bot.entity.eyeHeight === 'number' && Number.isFinite(bot.entity.eyeHeight)
        ? bot.entity.eyeHeight
        : 1.62;
    // Head cell and eye. Feet-in-water with the head and eyes in air is wading,
    // not drowning. Sampling the swim-belly (~0.4) marked that wade as submerged
    // and hung swimToSurface on the fix124 "head already out" case.
    const ys = [1, 1.62, eye];
    return [...new Set(ys.map(y => Math.round(y * 100) / 100))];
}

// True when any cell the body/eyes occupy holds water (plain, bubble column, waterlogged).
export function headUnderwaterNow(bot) {
    if (!bot || !bot.entity || !bot.entity.position || typeof bot.blockAt !== 'function') return false;
    const p = bot.entity.position;
    if (typeof p.offset !== 'function') return false;
    for (const dy of sampleOffsets(bot)) {
        try {
            if (blockHoldsBreath(bot.blockAt(p.offset(0, dy, 0)))) return true;
        } catch (e) { /* unloaded cell */ }
    }
    return false;
}

export function inLavaOrFire(bot) {
    if (!bot || !bot.entity) return false;
    if (bot.entity.isInLava || bot.entity.onFire) return true;
    if (typeof bot.blockAt !== 'function' || !bot.entity.position || typeof bot.entity.position.offset !== 'function') return false;
    try {
        const feet = bot.blockAt(bot.entity.position);
        const head = bot.blockAt(bot.entity.position.offset(0, 1, 0));
        const hot = (b) => !!(b && /^(lava|fire|soul_fire)$/.test(b.name));
        return hot(feet) || hot(head);
    } catch (e) {
        return false;
    }
}
