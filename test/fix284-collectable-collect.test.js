// fix284: one shared notion of "collectable <block>" (find/pour/VERIFY count == what collect may mine) and honest
// pour/find verification. Live 30 Dec 2026: 20+ "VERIFY pour water on lava ... TRUE gained 1 ... 13 obsidian within 6"
// at one spot, then "collect 10 obsidian: FALSE NO_TARGET" — the counted obsidian were portal-frame and lava/water-bound
// blocks that actCollect (by design) never mines, so the obsidian:10 goal looped forever without ever parking.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { collectableCells, collectableCount, markUnreachable } from '../src/harness/actions.js';
import { verify } from '../src/harness/verify.js';

const require = createRequire(import.meta.url);
const Vec3 = require('vec3');

const IDS = { obsidian: 49, lava: 10, water: 8, nether_portal: 90, end_portal: 120 };
const registry = { blocksByName: Object.fromEntries(Object.entries(IDS).map(([n, id]) => [n, { id }])) };

// Fake world: `at` maps "x,y,z" -> block name; findBlocks behaves like mineflayer's (ids + radius + count).
function fakeBot(at, botPos = [0, 64, 0]) {
    const nameAt = (p) => at[`${p.x},${p.y},${p.z}`];
    const here = new Vec3(...botPos);
    return {
        registry,
        entity: { position: here },
        findBlocks: ({ matching, maxDistance = 32, count = 32 }) => {
            const ids = Array.isArray(matching) ? matching : [matching];
            const out = [];
            for (const k of Object.keys(at)) {
                if (!ids.includes(IDS[at[k]])) continue;
                const [x, y, z] = k.split(',').map(Number);
                const p = new Vec3(x, y, z);
                if (p.offset(0.5, 0.5, 0.5).distanceTo(here.offset(0, 1.62, 0)) <= maxDistance) out.push(p);
            }
            return out.slice(0, count);
        },
        blockAt: (p) => { const n = nameAt(p); return n ? { name: n, boundingBox: 'block' } : null; },
    };
}

test('fix284 collectableCells: portal-frame, lava-side and unreachable obsidian are NOT collectable', () => {
    const at = {
        '0,64,10': 'obsidian',                       // plain, mineable -> collectable
        '0,64,20': 'obsidian', '1,64,20': 'nether_portal',  // portal frame -> never mineable (fix222/240)
        '0,64,30': 'obsidian', '0,64,31': 'lava',     // lava-side -> drop falls into lava (fix225/233)
        '0,64,40': 'obsidian',                        // already marked unreachable (10-min skip list)
    };
    markUnreachable('obsidian', new Vec3(0, 64, 40));
    const bot = fakeBot(at, [0, 64, 20]);
    const cells = collectableCells(bot, 'obsidian', 64);
    assert.deepEqual(cells.map(p => `${p.x},${p.y},${p.z}`), ['0,64,10']);
    assert.equal(collectableCount(bot, 'obsidian', 64), 1);
    assert.equal(collectableCount(bot, 'lava', 6), -1);              // fluids: presence rule kept, not a collect check
    assert.equal(collectableCount({ registry }, 'obsidian', 6), -1); // no findBlocks -> unavailable (-1), not 0
});

test('fix284 verify pour: TRUE only when the COLLECTABLE obsidian count rises; flat count = NO_EFFECT; interrupt stays UNKNOWN', () => {
    const step = { action: 'pour', block: 'lava', item: 'obsidian', uses: 'water_bucket', count: 10 };
    const st = (c) => ({ inv: {}, pos: new Vec3(0, 64, 0), sees: () => true, collectable: (n, r) => (n === 'obsidian' && r === 6 ? c : -1) });
    const flat = verify(step, st(13), st(13), { output: 'poured water on lava at (0, 64, 0); 13 collectable obsidian within 6' });
    assert.equal(flat.verdict, 'FALSE');
    assert.equal(flat.failure, 'NO_EFFECT');                          // feeds the edge-ban counter (2x -> pour:lava banned)
    const cut = verify(step, st(13), st(13), { interrupted: true, interruptedBy: 'mode:self_defense' });
    assert.equal(cut.failure, 'INTERRUPTED');                         // fix248 semantics preserved (not learned as NO_EFFECT)
    const gained = verify(step, st(13), st(14), {});
    assert.equal(gained.verdict, 'TRUE');
    assert.equal(gained.gained, 1);
    const legacy = verify(step, { inv: {}, sees: () => false }, { inv: {}, sees: () => false }, {});
    assert.equal(legacy.verdict, 'FALSE');                            // count unavailable -> old sees-rule kept
});

test('fix284 verify find: visible-but-uncollectable target is FALSE (live obsidian:10 loop), collectable target TRUE', () => {
    const step = { action: 'find', kind: 'block', target: 'obsidian' };
    const st = (c) => ({ inv: {}, pos: new Vec3(0, 64, 0), sees: () => true, collectable: (n, r) => (n === 'obsidian' && r === 48 ? c : -1) });
    const loop = verify(step, st(0), st(0), { output: 'went to remembered obsidian at -42,30,155' });
    assert.equal(loop.verdict, 'FALSE');                              // used to verify TRUE ~20x with zero progress
    assert.equal(verify(step, st(0), st(2), {}).verdict, 'TRUE');     // real collectable obsidian found
    const fluid = verify({ action: 'find', kind: 'block', target: 'lava' }, st(-1), st(-1), {});
    assert.equal(fluid.verdict, 'TRUE');                              // presence rule kept for fluids
});
