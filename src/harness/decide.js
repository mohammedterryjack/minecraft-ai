// LLM decision layer (decision = 'llm', default under brain = 'harness'). Mo, 4 Dec 01:43 GMT: icefox must be a real
// agent that chooses each action itself, like a human playing; speed does not matter.
//
// Each step the LLM sees a compact typed state and a list of LEGAL typed actions (each with its expected effect and
// learned success rate). The planner's next step is one of them, marked [hint]. The LLM returns strict JSON
// {"id": n, "reason": "..."}; anything else, or no answer within LLM_TIMEOUT_MS, falls back to the hint.
// Verification stays state-based (verify.js); only verified outcomes change the learned numbers.
import { LADDER, entryKey, ladderDone, NIGHT, unmetNeed } from './curriculum.js';

// fix255 (11 Dec): 120 s was a quarter of the 8-minute action budget and ate the whole
// keep-alive window — a decision wait approaching 2×15000 ms starves the connection (the server
// kicks the client, and the main-thread watchdog can fire; live 9-10 Dec: 295 decisions burned
// 120 s each while :8090 hung, 0 failover because the race never let the request reject).
// 30000 ms = the vanilla keep-alive kick bound (15000 ms × 2, same bound as the watchdog).
export const LLM_TIMEOUT_MS = 30000;
// While the endpoint is degraded (DEGRADE_AFTER timeouts in a row) each decision waits only this
// long for a probe reply; a reply under the probe wait clears the latch (Mo, 11 Dec: fail fast,
// do not burn 120 s/step). No failover routing here — that is failover.js/fail107 territory.
// Probe wait must cover a bounded custom-URL timeout (12 s) plus a failover reply.
// 5 s was shorter than the client timeout, so a degraded latch made every decision
// fall back even when the failover model was healthy.
export const LLM_PROBE_MS = 16000;
export const DEGRADE_AFTER = 2;
export const MAX_OPTIONS = 16;
// fix260: a step verified NO_EFFECT (no observable change — e.g. eat cancelled mid-interrupt) is hidden from the
// options for this long, so the LLM cannot keep re-picking the same dead action (live 16 Dec 20:00-21:00:
// "eat dried_kelp" 10x, food stuck at 16).
export const NO_EFFECT_MS = 5 * 60 * 1000;
const PROMPT_CHAR_BUDGET = 12000;   // ~3-4k tokens: leaves room in the 8192-token context for the answer

export const SYSTEM_PROMPT = [
    'You are icefox2000, playing Minecraft Java survival like a careful human player.',
    'Aims, in order: stay alive; progress the tech tree; finally kill the Ender Dragon.',
    'Each turn choose exactly ONE action from LEGAL ACTIONS (by its number).',
    'The [hint] is a planner suggestion toward the current goal; take it unless you have a better reason.',
    'Use RECENT RESULTS and NOTES: do not repeat an action that just failed the same way; prefer actions with a higher p (learned success rate).',
    'Reply with JSON only, no other text: {"id": <number>, "reason": "<one short line>"}',
].join('\n');

export function stepEffect(step) {
    switch (step.action) {
        case 'find': return `explore until a ${step.target} is in sight`;
        case 'hunt': return `hunt toward where a ${step.entity} spawns (structure or straight line) until one is in sight`;
        case 'collect': return `mine ${step.block} for +${step.count} ${step.item}`;
        case 'craft': return `craft +${step.count} ${step.item}`;
        case 'smelt': return `smelt ${step.input || ''} into +${step.count} ${step.item}`;
        case 'kill': return `kill a ${step.entity} for ${step.item}`;
        case 'eat': return `eat ${step.item} (food and then health go up)`;
        case 'fill': return `fill a bucket at ${step.block}`;
        case 'pour': return `pour water on lava to make obsidian`;
        case 'relocate': return `travel ~${step.dist || 120} blocks to a new area`;
        case 'shelter': return 'dig in and wait out the night';
        case 'retreat': return `run away from ${step.target}`;
        case 'tossJunk': return 'drop junk to free inventory slots';
        case 'equip': return `wear/hold ${step.item}`;
        case 'leaveDim': return `leave dimension ${step.target}`;
        case 'surface': return 'swim up for air and get onto dry land';
        case 'cast': return 'make 1 obsidian safely: empty the lava bucket into a dug hole, pour water on it, take the water back';
        case 'recover': return 'walk back to where you died and pick up the dropped items (they vanish ~5 min after death)';
        default: return step.action;
    }
}

const SPECIAL_EFFECT = {
    build_nether_portal: 'build and light a nether portal here (needs 10 obsidian + flint_and_steel)',
    enter_nether: 'walk into the nether portal', go_overworld: 'walk into a portal back to the overworld',
    locate_stronghold: 'throw eyes of ender to find the stronghold', activate_end_portal: 'fill the end portal frame and enter the end',
    kill_ender_dragon: 'fight the ender dragon', enter_end: 'enter the end portal',
};

// fix281: NO_EFFECT labels carry counts ("toss 22 cobblestone"); when the step is re-planned with a
// different count the label is new, so the exact-label guard (fix260) never hid it again (live 29 Dec:
// 261 of the last 460 VERIFY lines were toss steps). Match on a count-free key (action verb +
// item/target) so the same action is hidden regardless of the count; the label stays for logging.
export function noEffectKey(label) {
    return label.split(/\s+/).filter(t => !/^\d+$/.test(t)).join(' ');
}

// Options: [{ id, label, effect, p, hint, step } | { id, label, effect, p, hint, special, travelTo }], hint first.
export function buildOptions(h, state, hint, { stepLabel, stepTarget }) {
    const out = [];
    const seen = new Set();
    const mem = h.mem;
    const add = (o) => {
        if (!o || seen.has(o.label) || out.length >= MAX_OPTIONS) return;
        // fix274: a parked goal must not be re-offered. Live 25 Dec: `explore` parked 15 min after
        // 4 mode:self_preservation interrupts, then the LLM immediately picked `relocate 120 blocks
        // (explore)` again because this always-on option ignored parked keys.
        if (o.goalKey && h._isParked && h._isParked(o.goalKey)) return;
        // fix252 STALL window: while a STALL block is active, the stalled label is HIDDEN from the option list
        // (the 7-8 Dec loop was the model re-picking `relocate 120 blocks (explore)` every step; with the label
        // hidden it must re-aim, and in planner mode the hint path skips parked goals instead of idling on them).
        if (h.stallBlock && h.stallBlock.label === o.label && h.stallBlock.until > Date.now()) return;
        // fix260: skip labels verified NO_EFFECT in the last 5 min (the LLM keeps re-picking the same dead
        // action; after the window the option returns and can be retried).
        // fix281: match by the count-free key, not the raw label, so "toss 22 cobblestone" also hides
        // "toss 23 cobblestone".
        if (h.noEffect && h.noEffect.some(e => e.key === noEffectKey(o.label) && Date.now() - e.t < NO_EFFECT_MS)) return;
        seen.add(o.label);
        out.push({ ...o, id: out.length + 1 });
    };
    const stepOpt = (step, goalKey, isHint = false) => step && ({
        label: stepLabel(step), effect: stepEffect(step), step, goalKey, hint: isHint,
        p: mem.successRate ? mem.successRate(step.action, stepTarget(step)) : 0.5,
    });
    const specialOpt = (special, goalKey, travelTo, isHint = false) => ({
        label: `special ${special}`, effect: SPECIAL_EFFECT[special] || special, special, travelTo, goalKey, hint: isHint,
        p: mem.successRate ? mem.successRate('special', special) : 0.5,
    });
    if (hint) add(hint.special ? specialOpt(hint.special, hint.goalKey, hint.travelTo, true) : stepOpt(hint.step, hint.goalKey, true));

    // Survival choices, always offered when they make sense.
    const edible = h._bestFood ? h._bestFood(state.inv, state.food) : null;
    if (edible && state.food < 20) add(stepOpt({ action: 'eat', item: edible, target: edible }, 'survive:eat'));
    else if (!edible && state.food < 18 && h._foodGoal) {
        // Nothing to eat: offer the first step toward food (health only regenerates at food >= 18).
        try {
            const g = h._foodGoal(state);
            if (g) { const r = h.planner(state).plan({ item: g.item, count: g.count }, state.inv); if (r.ok && r.steps.length) add({ ...stepOpt(r.steps[0], g.key), effect: `${stepEffect(r.steps[0])} (toward food: ${g.item})` }); }
        } catch (err) { /* no food option */ }
    }
    if (state.gearNext) add(stepOpt({ action: 'equip', item: state.gearNext, target: state.gearNext }, 'survive:equip'));
    if (state.dim === 'overworld' && NIGHT(state.time)) add(stepOpt({ action: 'shelter', target: 'night' }, 'survive:shelter'));

    // Ladder goals: the first step of the planner's plan for each of the next few undone entries in this dimension.
    let pendingBefore = false, items = 0;
    for (const e of LADDER) {
        if (out.length >= MAX_OPTIONS - 2) break;
        if (ladderDone(e, state)) continue;
        const key = entryKey(e);
        if (h._isParked && h._isParked(key)) { pendingBefore = true; continue; }
        if (e.special) {
            if (!pendingBefore && (!e.dim || e.dim === state.dim)) {
                const need = unmetNeed(e.special, state);
                if (!need) add(specialOpt(e.special, key));
                else try {
                    const r = h.planner(state).plan({ item: need.item, count: need.count }, state.inv);
                    if (r.ok && r.steps.length) add(stepOpt(r.steps[0], `${need.item}:${need.count}`));
                } catch (err) { /* no option */ }
            }
            break;   // nothing past an undone special is reachable yet
        }
        if (e.dim && e.dim !== state.dim) { pendingBefore = true; continue; }
        if (items >= 4) { pendingBefore = true; continue; }
        try {
            const r = h.planner(state).plan({ item: e.item, count: e.count }, state.inv);
            if (r.ok && r.steps.length) { add(stepOpt(r.steps[0], key)); items++; }
        } catch (err) { /* a planner error drops the option */ }
        pendingBefore = true;
    }

    // Visible logs are always useful; exploring is always possible.
    for (const [name, v] of state.blocks || []) {
        if (out.length >= MAX_OPTIONS - 1) break;
        if (/_log$/.test(name) && v.d2 <= 24 * 24) { add(stepOpt({ action: 'collect', block: name, item: name, count: 4 }, `${name}:4`)); break; }
    }
    const dt = state.death;
    // fix246 R2: do not offer a walk back into a KILL ZONE — a spot that already killed the bot 2+ times, or where
    // 2+ recoveries verified FALSE (NO_PATH stop / empty spot). The old gate verified nothing: the same death point
    // ate the bot twice at (3,23,55), -30,27,116 and -25,-60,25 in run 611 (the walk back = where it dies again).
    const distrust = dt && dt.trust && (dt.trust.n >= 2 || (dt.trust.fails || 0) >= 2);
    if (dt && dt.dropsLikely && dt.dist != null && dt.dist <= 160 && Object.keys(dt.lost).length && !distrust) add(stepOpt({ action: 'recover', pos: dt.pos, target: 'death' }, 'recover'));
    add(stepOpt({ action: 'relocate', dist: 120, target: 'explore' }, 'explore'));
    return out;
}

const fmt = (n) => (typeof n === 'number' ? Math.round(n * 10) / 10 : n);

// Tell the model when an option already failed recently near here (the 21 failed LLM choices on 4 Dec were mostly the
// same option retried after "no open lava source within 5" / "no water source" with nothing changed).
export function lastFailNote(o, recent = [], state = {}) {
    const now = Date.now();
    const fails = recent.filter(r => r.label === o.label && r.verdict === 'FALSE' && (!r.t || now - r.t < 10 * 60000)
        && (!r.pos || !state.pos || !state.pos.distanceTo || state.pos.distanceTo(r.pos) < 24));
    if (!fails.length) return '';
    const r = fails[fails.length - 1];
    return ` [FAILED ${fails.length}x near here in last 10 min${r.detail ? ': ' + r.detail : ''}]`;
}

export function deathLine(dt) {
    if (!dt) return '';
    const lost = Object.entries(dt.lost || {}).map(([k, n]) => `${k} ${n}`).join(', ') || 'nothing';
    const distrust = dt.trust && (dt.trust.n >= 2 || (dt.trust.fails || 0) >= 2);
    const zone = distrust ? ` THIS SPOT KILLED YOU ${dt.trust.n}x${(dt.trust.fails || 0) >= 2 ? ` and ${dt.trust.fails} recoveries there found nothing or went NO_PATH` : ''} — do NOT walk back to it; re-make and re-equip here instead.` : '';
    return `LAST DEATH: ${Math.round(dt.ago / 60)} min ago at ${dt.pos.x},${dt.pos.y},${dt.pos.z} (${dt.dim}${dt.dist != null ? `, ${dt.dist} blocks away` : ''})${dt.lava ? ' in lava (drops burned)' : ''}; lost: ${lost}. Lost tools/armour must be re-made (the ladder re-opens them)${dt.dropsLikely ? '; drops may still be there' : ''}.${zone}`;
}

export function buildPrompt(h, state, options, { recent = [], goalLine = '' } = {}) {
    const p = state.pos || { x: 0, y: 0, z: 0 };
    const inv = Object.entries(state.inv || {}).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ');
    const blocks = [...(state.blocks || [])].sort((a, b) => a[1].d2 - b[1].d2).slice(0, 20).map(([k, v]) => `${k} ${Math.round(Math.sqrt(v.d2))}m`).join(', ');
    const mobs = [...(state.ents || [])].sort((a, b) => a[1] - b[1]).slice(0, 10).map(([k, d]) => `${k} ${Math.round(d)}m`).join(', ');
    const done = LADDER.filter(e => ladderDone(e, state)).length;
    const next = LADDER.filter(e => !ladderDone(e, state)).slice(0, 4).map(entryKey).join(', ');
    const notes = ((h.mem.data && h.mem.data.notes) || []).slice(-5).map(n => `- ${n.text}`).join('\n');
    const lines = [
        `STATE: dim ${state.dim}, pos ${Math.round(p.x)},${Math.round(p.y)},${Math.round(p.z)}, time ${state.time}${NIGHT(state.time) ? ' (night)' : ' (day)'}, health ${fmt(state.health)}/20, food ${state.food}/20, air ${state.oxygen ?? 20}/20${state.headInWater ? ' (HEAD UNDER WATER)' : ''}, free slots ${state.emptySlots}`,
        `INVENTORY: ${inv || 'empty'}`,
        `NEARBY BLOCKS: ${blocks || 'none'}`,
        `NEARBY MOBS: ${mobs || 'none'}`,
        deathLine(state.death),
        `DRAGON LADDER: ${done}/${LADDER.length} done; next: ${next || 'nothing'}`,
        goalLine ? `CURRENT GOAL: ${goalLine}` : '',
        `RECENT RESULTS:\n${recent.slice(-5).map(r => `- ${r.label}: ${r.verdict}${r.failure ? ' ' + r.failure : ''} (${r.secs}s, chosen by ${r.by})${r.detail ? ' — ' + r.detail : ''}`).join('\n') || '- none yet'}`,
        notes ? `NOTES:\n${notes}` : '',
        `LEGAL ACTIONS:\n${options.map(o => `${o.id}. ${o.hint ? '[hint] ' : ''}${o.label} — ${o.effect} (p=${o.p.toFixed(2)})${lastFailNote(o, recent, state)}`).join('\n')}`,
        'Reply with JSON only: {"id": <number>, "reason": "<one short line>"}',
    ].filter(Boolean);
    let text = lines.join('\n');
    if (text.length > PROMPT_CHAR_BUDGET) text = text.slice(text.length - PROMPT_CHAR_BUDGET);   // keep the actions (end)
    return text;
}

// Strict: one JSON object with an integer id from the legal list. Returns { option, reason } or { error }.
export function parseChoice(text, options) {
    const s = String(text || '').replace(/<think>[\s\S]*?<\/think>/g, '');
    const m = s.match(/\{[^{}]*\}/);
    let j;
    if (m) { try { j = JSON.parse(m[0]); } catch (e) { j = null; } }
    if (!j) {
        // A reply cut off mid-reason (live 02:46: '{"id": 1, "reason": "Water is 2m away; ...' with no closing brace)
        // still names a legal id up front; take the id, keep what there is of the reason.
        const t = s.match(/\{\s*"id"\s*:\s*(\d+)\s*(?:,\s*"reason"\s*:\s*"([^"]*))?/);
        if (!t) return { error: m ? 'bad JSON' : 'no JSON object' };
        j = { id: Number(t[1]), reason: (t[2] || '') + ' …' };
    }
    const id = Number(j.id);
    if (!Number.isInteger(id)) return { error: 'id not an integer' };
    const option = options.find(o => o.id === id);
    if (!option) return { error: `id ${id} not legal` };
    return { option, reason: String(j.reason || '').replace(/\s+/g, ' ').slice(0, 160) };
}

// Ask the model; never throws. Falls back to the hint on timeout, error or invalid output.
// fix255: the wait is bounded so a degraded endpoint cannot stall every step. h._llmStreak
// counts timeout-class decisions in a row; from DEGRADE_AFTER on, the wait drops to
// LLM_PROBE_MS (probe) — steps keep running on the hint, and a probe reply clears the latch.
export async function decide(model, h, state, options, ctx = {}) {
    const hint = options.find(o => o.hint) || options[0];
    const t0 = Date.now();
    if (!model || typeof model.sendRequest !== 'function') return { option: hint, by: 'fallback', why: 'no model', ms: 0 };
    const degraded = (h._llmStreak || 0) >= DEGRADE_AFTER;
    if (degraded) console.log(`[harness] LLM endpoint degraded (${h._llmStreak} timeouts in a row): probing at ${LLM_PROBE_MS} ms, hint until it recovers`);
    const waitMs = degraded ? LLM_PROBE_MS : (ctx.timeoutMs || LLM_TIMEOUT_MS);
    const prompt = buildPrompt(h, state, options, ctx);
    let timer;
    try {
        const reply = await Promise.race([
            model.sendRequest([{ role: 'user', content: prompt }], SYSTEM_PROMPT),
            new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timeout')), waitMs); }),
        ]);
        const ms = Date.now() - t0;
        h._llmStreak = 0;
        if (degraded) console.log(`[harness] LLM endpoint recovered (probe reply in ${ms} ms)`);
        const c = parseChoice(reply, options);
        if (c.error) return { option: hint, by: 'fallback', why: `invalid: ${c.error}; reply ${String(reply).replace(/\s+/g, ' ').slice(0, 80)}`, ms };
        return { option: c.option, by: 'llm', reason: c.reason, ms };
    } catch (e) {
        h._llmStreak = (h._llmStreak || 0) + 1;
        return { option: hint, by: 'fallback', why: String(e && e.message || e).slice(0, 80), ms: Date.now() - t0 };
    } finally { clearTimeout(timer); }
}
