// Harness learning store. Written ONLY from verified outcomes (see harness.js _record): no LLM text changes numbers.
//  - stats:    Beta(a, b) per "action:target" (+ mean seconds); decays toward the prior each day; drives planner costs.
//  - world:    remembered block / station sightings with position and time; drives find/goto and planner "known".
//  - failures: typed failure log (jsonl, rotated by day).
//  - macros:   verified step sequences per goal (admitted after >= 2 verified successes).
//  - notes:    reflection notes (advisory, shown in prompts only).
import fs from 'node:fs';
import path from 'node:path';

export const HARNESS_VERSION = 1;
const DECAY_PER_DAY = 0.98;
const MAX_POS_PER_BLOCK = 20;
// Evidence cap: a+b never exceeds this, so recent outcomes always move p and no loop can pin an edge at p~1
// (live 22:35: thousands of no-progress TRUE finds made find:deepslate_coal_ore look certain).
export const MAX_EVIDENCE = 40;
// fix286: a remembered target that the bot cannot reach in one action is retried forever (live 09:00:
// portal at (230,-23,322) never reached -> enter_nether parked -> ladder idle). After this many
// consecutive not-reacheds the location is forgotten and the dependent special is unparked.
export const NOT_REACHED_FORGET = 3;

export function capEvidence(s) {
    const tot = s.a + s.b;
    if (tot > MAX_EVIDENCE) { const f = (MAX_EVIDENCE - 2) / (tot - 2); s.a = 1 + (s.a - 1) * f; s.b = 1 + (s.b - 1) * f; }
    return s;
}

export class HarnessMemory {
    constructor(dir, { now = () => Date.now() } = {}) {
        this.dir = dir; this.now = now;
        fs.mkdirSync(dir, { recursive: true });
        this.file = path.join(dir, 'memory.json');
        this.data = { version: HARNESS_VERSION, stats: {}, world: {}, macros: {}, notes: [], milestones: {} };
        if (fs.existsSync(this.file)) {
            const d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
            if (d && typeof d === 'object') this.data = Object.assign(this.data, d);
            if (d.version !== HARNESS_VERSION) this._discount(0.5);   // a new harness version halves old evidence
            this.data.version = HARNESS_VERSION;
            for (const st of Object.values(this.data.stats)) capEvidence(st);
        }
    }
    save() {
        const tmp = this.file + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(this.data));
        fs.renameSync(tmp, this.file);
    }
    _discount(f) {
        for (const s of Object.values(this.data.stats)) { s.a = 1 + (s.a - 1) * f; s.b = 1 + (s.b - 1) * f; }
    }
    _stat(key) {
        let s = this.data.stats[key];
        if (!s) s = this.data.stats[key] = { a: 1, b: 1, n: 0, secs: 0, t: this.now() };
        const days = (this.now() - (s.t || this.now())) / 86400000;
        if (days > 0.01) { const f = Math.pow(DECAY_PER_DAY, days); s.a = 1 + (s.a - 1) * f; s.b = 1 + (s.b - 1) * f; s.t = this.now(); }
        return s;
    }
    record(action, target, verdict, secs) {
        if (verdict !== 'TRUE' && verdict !== 'FALSE') return;   // UNKNOWN never counts
        const s = this._stat(`${action}:${target}`);
        if (verdict === 'TRUE') s.a += 1; else s.b += 1;
        capEvidence(s);
        s.n += 1; s.secs = s.secs ? s.secs * 0.8 + secs * 0.2 : secs;
    }
    successRate(action, target) { const s = this._stat(`${action}:${target}`); return s.a / (s.a + s.b); }
    // Planner multiplier: 1/p, clamped so one bad stretch cannot remove a route entirely.
    edgeCost(action, target) {
        const s = this.data.stats[`${action}:${target}`];
        if (!s) return 1;
        const p = s.a / (s.a + s.b);
        return Math.min(6, Math.max(1, 0.5 / Math.max(p, 0.05) + 0.5));
    }
    rememberBlock(name, pos, dim = 'overworld') {
        if (!pos) return;
        const list = this.data.world[name] || (this.data.world[name] = []);
        const p = { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z), dim, t: this.now() };
        const i = list.findIndex(q => Math.abs(q.x - p.x) + Math.abs(q.y - p.y) + Math.abs(q.z - p.z) < 6 && q.dim === dim);
        if (i >= 0) list[i] = p; else list.push(p);
        list.sort((a, b) => b.t - a.t);
        if (list.length > MAX_POS_PER_BLOCK) list.length = MAX_POS_PER_BLOCK;
    }
    forgetBlockNear(name, pos, radius = 8) {
        const list = this.data.world[name]; if (!list || !pos) return;
        this.data.world[name] = list.filter(q => Math.abs(q.x - pos.x) + Math.abs(q.z - pos.z) > radius);
    }
    // fix286: per-remembered-location "not reached" counter. The caller (usePortal) reports each walk
    // that ended far from the target; after NOT_REACHED_FORGET consecutive misses the location is
    // forgotten (any block type) and true is returned so the caller can unpark the special that
    // depended on it. resetNotReached clears the count when the location is actually reached.
    notReached(name, pos) {
        if (!pos) return false;
        const key = `${name}@${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`;
        const c = this.data.notReached || (this.data.notReached = {});
        const n = (c[key] || 0) + 1;
        if (n < NOT_REACHED_FORGET) { c[key] = n; return false; }
        delete c[key];
        this.forgetBlockNear(name, pos, 8);
        return true;
    }
    resetNotReached(name, pos) {
        if (!pos) return;
        const c = this.data.notReached || (this.data.notReached = {});
        delete c[`${name}@${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`];
    }
    knownBlock(name, from, maxDist = 256, dim = 'overworld') {
        const list = this.data.world[name]; if (!list || !list.length) return null;
        let best = null, bd = Infinity;
        for (const q of list) {
            if (q.dim !== dim) continue;
            const d = from ? Math.hypot(q.x - from.x, q.z - from.z) : 0;
            if (d < bd && d <= maxDist) { bd = d; best = q; }
        }
        return best;
    }
    recordMacro(goalKey, steps) {
        const sig = steps.map(s => `${s.action}:${s.item || s.target || s.block}`).join('>');
        const m = this.data.macros[goalKey] || (this.data.macros[goalKey] = {});
        m[sig] = (m[sig] || 0) + 1;
    }
    milestone(item, secsSinceStart) {
        const m = this.data.milestones[item] || (this.data.milestones[item] = { first: null, times: [] });
        if (m.first === null) m.first = this.now();
        m.times.push(Math.round(secsSinceStart));
        if (m.times.length > 20) m.times.shift();
    }
    addNote(text) {
        if (typeof text !== 'string' || !text.trim()) return;
        this.data.notes.push({ t: this.now(), text: text.slice(0, 200) });
        if (this.data.notes.length > 50) this.data.notes.shift();
    }
    // fix246 R2: kill-zone distrust. Death points cluster (a lake, a lava shelf, a mob camp): every death within
    // 24 manhattan of the last stays ONE spot record {dim,x,y,z,n,fails,t}. n = deaths at/around the spot,
    // fails = recoveries that verified FALSE there (NO_PATH stop or empty spot). buildOptions stops offering the
    // recover walk-back once n>=2 or fails>=2, and deathLine says why. This is a hint with decay, not a ban:
    // the cap is 8 spots, entries are replaced by newer death clusters, and a NEW death point resets the focus.
    deathTrust(pos, dim = 'overworld') {
        if (!pos) return null;
        const s = (this.data.deathSpots || []).find(s => s.dim === dim
            && Math.abs(s.x - Math.round(pos.x)) + Math.abs(s.y - Math.round(pos.y)) + Math.abs(s.z - Math.round(pos.z)) <= 24);
        if (!s) return null;
        return { n: s.n, fails: s.fails || 0 };
    }
    markDeath(pos, dim = 'overworld') {
        if (!pos) return;
        const sp = this.data.deathSpots || (this.data.deathSpots = []);
        const x = Math.round(pos.x), y = Math.round(pos.y), z = Math.round(pos.z);
        const s = sp.find(s => s.dim === dim && Math.abs(s.x - x) + Math.abs(s.y - y) + Math.abs(s.z - z) <= 24);
        if (s) { s.n += 1; s.fails = 0; s.t = this.now(); }
        else {
            sp.push({ dim, x, y, z, n: 1, fails: 0, t: this.now() });
            if (sp.length > 8) sp.shift();   // bounded: nothing is banned forever
        }
    }
    markRecoverFail(pos, dim = 'overworld') {
        if (!pos) return;
        const s = (this.data.deathSpots || []).find(s => s.dim === dim
            && Math.abs(s.x - Math.round(pos.x)) + Math.abs(s.y - Math.round(pos.y)) + Math.abs(s.z - Math.round(pos.z)) <= 24);
        if (s) { s.fails = (s.fails || 0) + 1; s.t = this.now(); }
    }
    logEvent(kind, row) {
        const day = new Date(this.now()).toISOString().slice(0, 10);
        fs.appendFileSync(path.join(this.dir, `${kind}-${day}.jsonl`), JSON.stringify({ t: new Date(this.now()).toISOString(), v: HARNESS_VERSION, ...row }) + '\n');
    }
}
