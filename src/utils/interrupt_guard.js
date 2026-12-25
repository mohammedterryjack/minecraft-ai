// Shared abort / interrupt helpers for survival loops.
// Death and action_manager.stop() set bot.interrupt_code and emit interrupt_code_set.
// Helpers that sleep, dig, look, or wait on pathfinder must unwind from that signal
// in well under a second; otherwise stop() escalates to "Code execution refused stop
// after 10 seconds" and kills the process.

export const SELF_PRESERVATION_MAX_MS = 28000;
export const SWIM_SURFACE_MAX_MS = 12000;
export const SURFACE_STALL_MS = 4000;

export function botAborted(bot) {
    if (!bot) return true;
    if (bot.interrupt_code) return true;
    if (typeof bot.health === 'number' && bot.health <= 0) return true;
    if (typeof bot._actionDeadline === 'number' && Date.now() >= bot._actionDeadline) return true;
    return false;
}

export function abortBotMotion(bot) {
    if (!bot) return;
    try { if (bot.pathfinder && typeof bot.pathfinder.stop === 'function') bot.pathfinder.stop(); } catch (e) { /* mock bots */ }
    try { if (bot.pathfinder && typeof bot.pathfinder.setGoal === 'function') bot.pathfinder.setGoal(null); } catch (e) { /* mock bots */ }
    try { if (typeof bot.stopDigging === 'function') bot.stopDigging(); } catch (e) { /* mock bots */ }
    try { if (typeof bot.clearControlStates === 'function') bot.clearControlStates(); } catch (e) { /* mock bots */ }
    try {
        if (typeof bot.setControlState === 'function') {
            bot.setControlState('jump', false);
            bot.setControlState('forward', false);
            bot.setControlState('sprint', false);
            bot.setControlState('back', false);
            bot.setControlState('left', false);
            bot.setControlState('right', false);
        }
    } catch (e) { /* mock bots */ }
}

export function interruptibleSleep(bot, ms) {
    if (botAborted(bot)) return Promise.resolve();
    const wait = Math.max(0, Number(ms) || 0);
    return new Promise((resolve) => {
        let done = false;
        const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            clearInterval(poll);
            try { if (bot && typeof bot.removeListener === 'function') bot.removeListener('interrupt_code_set', finish); } catch (e) { /* mock bots */ }
            resolve();
        };
        const timer = setTimeout(finish, wait);
        const poll = setInterval(() => { if (botAborted(bot)) finish(); }, 40);
        try { if (bot && typeof bot.on === 'function') bot.on('interrupt_code_set', finish); } catch (e) { /* mock bots */ }
    });
}

export async function raceAbort(bot, promise) {
    if (botAborted(bot)) {
        abortBotMotion(bot);
        return { aborted: true, value: undefined };
    }
    let onInterrupt;
    let poll;
    const aborted = new Promise((resolve) => {
        const check = () => {
            if (!botAborted(bot)) return;
            abortBotMotion(bot);
            resolve({ aborted: true, value: undefined });
        };
        onInterrupt = check;
        poll = setInterval(check, 40);
        try { if (bot && typeof bot.on === 'function') bot.on('interrupt_code_set', onInterrupt); } catch (e) { /* mock bots */ }
    });
    try {
        const winner = await Promise.race([
            Promise.resolve(promise).then((value) => ({ aborted: false, value }), (err) => ({ aborted: false, error: err })),
            aborted,
        ]);
        if (winner.aborted) return winner;
        if (winner.error) throw winner.error;
        return winner;
    } finally {
        clearInterval(poll);
        try { if (bot && typeof bot.removeListener === 'function' && onInterrupt) bot.removeListener('interrupt_code_set', onInterrupt); } catch (e) { /* mock bots */ }
    }
}

export async function interruptibleDig(bot, block, forceLook = true) {
    if (botAborted(bot)) {
        abortBotMotion(bot);
        throw new Error('Digging aborted');
    }
    const raced = await raceAbort(bot, Promise.resolve().then(() => bot.dig(block, forceLook)));
    if (raced.aborted || botAborted(bot)) {
        abortBotMotion(bot);
        throw new Error('Digging aborted');
    }
    return raced.value;
}

export async function interruptibleWaitTicks(bot, ticks) {
    if (botAborted(bot)) return;
    if (!bot || typeof bot.waitForTicks !== 'function') {
        await interruptibleSleep(bot, Math.max(0, Number(ticks) || 0) * 50);
        return;
    }
    await raceAbort(bot, bot.waitForTicks(ticks));
}
