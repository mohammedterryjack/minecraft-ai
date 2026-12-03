// fix227: what a skill produces is the items it was observed to gain (gained >= 1), weighted by its observed per-item rate;
// counted failed runs lower the rate of their goal items instead of never counting. Live index 3 Dec: collectLogs effectEvidence
// { oak_log 6/8, birch_planks 1/1 } made birch_planks an effect and oak_log not; mineToSurface { iron_pickaxe 1/1 } was picked
// over craftItem { iron_pickaxe 6/6 } 8 of 11 times by overall skill maturity V.
import { describe, it, before } from 'node:test';
import assert from 'node:assert';
import { recordEffectEvidence, verifiedEffects, productRate, posteriorRate } from '../src/agent/consume_evidence.js';

let Voyager;
before(async () => { const mod = await import('../src/agent/voyager.js'); Voyager = mod.Voyager; mod._setVersionForTest('1.21.4'); });

const withEvidence = (name, items, extra = {}) => ({ name, task: `${name} task`, code: `async function ${name}(bot) {}`, deps: [], consumes: {}, stats: { success: 1, fail: 0, streakFail: 0, tasks: [] },
    effectEvidence: { runs: Math.max(...Object.values(items).map(i => i.runs)), items }, effects: Object.entries(items).filter(([, i]) => i.gained >= 1).map(([k]) => k), ...extra });

describe('fix227: product evidence', () => {
    it('the live collectLogs evidence: oak_log is a product (6/8), and birch_planks (1/1) rates below it after its failed runs are counted', () => {
        const s = withEvidence('collectLogs', { oak_log: { runs: 8, gained: 6 }, birch_planks: { runs: 1, gained: 1 } });
        assert.deepStrictEqual(verifiedEffects(s).sort(), ['birch_planks', 'oak_log']);
        // live logs: 9 failed collectLogs replays for "Collect N birch_planks" (+0 birch_planks)
        for (let i = 0; i < 9; i++) recordEffectEvidence(s, { birch_planks: 0 }, { birch_planks: 0, oak_log: 1 }, ['birch_planks']);
        assert.deepStrictEqual(s.effectEvidence.items.birch_planks, { runs: 10, gained: 1 });
        assert.deepStrictEqual(s.effectEvidence.items.oak_log, { runs: 8, gained: 6 }, 'a goal hint keeps other items out of the count');
        assert.strictEqual(productRate(s, 'birch_planks'), posteriorRate(1, 10));
        assert.ok(productRate(s, 'birch_planks') < productRate(s, 'oak_log'));
        assert.ok(s.effects.includes('birch_planks'), 'a failure lowers the rate; it does not delete the observation');
    });
    it('no observed gain: no product and no rate', () => {
        const s = { name: 'x' };
        recordEffectEvidence(s, { dirt: 0 }, { dirt: 0 }, ['dirt']);
        assert.deepStrictEqual(verifiedEffects(s), []);
        assert.strictEqual(productRate(s, 'dirt'), null);
    });
});

describe('fix227: backchain weighs producers by their rate for the item', () => {
    function mkV(skills) {
        const v = Object.create(Voyager.prototype);
        Object.assign(v, { skills, npGraph: null });
        return v;
    }
    it('mineToSurface (iron_pickaxe 1/1) weighs less than craftItem-like evidence (6/6), whatever their overall maturity', () => {
        const mine = withEvidence('mineToSurface', { iron_pickaxe: { runs: 1, gained: 1 } }, { stats: { success: 2, fail: 0, streakFail: 0, tasks: [] } });
        const craft = withEvidence('craftIronPickaxeNow', { iron_pickaxe: { runs: 6, gained: 6 } }, { stats: { success: 7, fail: 6, streakFail: 0, tasks: [] } });
        const c = mkV([mine, craft])._producers('iron_pickaxe');
        const V = Object.fromEntries(c.map(x => [x.s.name, x.V]));
        assert.strictEqual(V.mineToSurface, posteriorRate(1, 1));
        assert.strictEqual(V.craftIronPickaxeNow, posteriorRate(6, 6));
        assert.ok(V.craftIronPickaxeNow > V.mineToSurface);
    });
    it('a mergedInto producer is weighed by the variant whose runs measured the item', () => {
        const target = withEvidence('craftThing', { stick: { runs: 1, gained: 1 } });
        const variant = withEvidence('craftBirchPlanks', { birch_planks: { runs: 13, gained: 13 } }, { mergedInto: 'craftThing' });
        const c = mkV([target, variant])._producers('birch_planks');
        assert.strictEqual(c.length, 1);
        assert.strictEqual(c[0].V, posteriorRate(13, 13));
    });
});
