// fix218: keep/toss floors must know what the LIVE goal chain still demands.
// Live evidence (mindcraft.log 30 Nov, ~35000+ lines): kelp(5 above 1) stayed on the
// safe-to-toss list while "Consume remaining kelp items..." / "Collect kelp from water"
// were still pending -> the script discarded kelp to 0 mid-chain and the chain re-pushed.
// "keeping all 14 leaf_litter: 49 reserved by consumption evidence or pending goals"
// (x22) and "keeping all 12 leaf_litter: 49 reserved" (x3) blocked every slot-clearing
// attempt: the only goal naming leaf_litter asks to DISCARD it, yet its evidence ceiling
// (49, from pre-tally discard leakage) still reserved it, so freeInventorySpace could
// never satisfy its own postcondition.
import test from 'node:test';
import assert from 'node:assert/strict';
import { goalDemand, surplusFromConsumption } from '../src/agent/slot_room.js';

const md = {
    itemsByName: {
        kelp: {}, cooked_cod: {}, cooked_mutton: {}, leaf_litter: {}, granite: {},
        cobblestone: {}, diorite: {}, andesite: {}, tuff: {}, stick: {},
        birch_planks: {}, iron_pickaxe: {}, stone: {}, dirt: {}, deepslate: {},
        cobbled_deepslate: {}, raw_iron: {},
    },
    blocksByName: { stone: {}, deepslate: {}, cobbled_deepslate: {} },
};

test('goalDemand: count-less collect names the item as demand (live kelp hole)', () => {
    const d = goalDemand('Gather raw food sources (hunt passive mobs or collect kelp from water)', md);
    assert.equal(d.demand.kelp, null); // demanded, amount unknown -> protect all held
    assert.equal(d.discard, false);
});

test('goalDemand: consume-verb sentences with a parenthetical item list protect the list', () => {
    const d = goalDemand('Consume remaining kelp items (or any cooked food) from the hotbar to replenish hunger', md);
    assert.equal(d.demand.kelp, null);
    assert.equal(d.demand.cooked_cod, null);
});

test('goalDemand: discard-verb goals request NO demand - their only "use" is disposal', () => {
    const d = goalDemand('Discard low-value bulk items (leaf_litter, gravel, and excess stone)', md);
    assert.equal(d.discard, true);
    assert.ok(!('leaf_litter' in d.demand));
    assert.ok(!('stone' in d.demand));
});

test('goalDemand: "Collect Dirt (or cobblestone/granite/...)" protects the alternatives too', () => {
    const d = goalDemand('Collect Dirt (or cobblestone/granite/andesite/tuff or any dirt-block item)', md);
    assert.equal(d.demand.dirt, null);
    assert.equal(d.demand.cobblestone, null);
    assert.equal(d.demand.granite, null);
    assert.equal(d.demand.andesite, null);
    assert.equal(d.demand.tuff, null);
    assert.equal(d.discard, false);
});

test('goalDemand: "Collect 6 birch planks" still yields count 6 (countGoal parity)', () => {
    const d = goalDemand('Collect 6 birch planks (or any plank type)', md);
    assert.equal(d.demand.birch_planks, 6);
});

test('surplusFromConsumption: an item a live goal still demands is never surplus', () => {
    // live shape: kelp keep-ceiling 1 (cook-fuel evidence), 6 held, kelp chain still pending
    const skills = [{ name: 'smeltWithFuel', consumeEvidence: { runs: 2, accounted: true, items: { kelp: { runs: 2, max: 1 }, leaf_litter: { runs: 2, max: 49 } } } }];
    const counts = { kelp: 6, leaf_litter: 14 };
    const withDemand = surplusFromConsumption(skills, counts, goalDemand('Consume remaining kelp items from the hotbar to replenish hunger', md).demand);
    assert.deepEqual(withDemand, []); // kelp demanded by the chain -> protected; leaf_litter held(14) <= ceiling(49) -> not surplus anyway
    const noDemand = surplusFromConsumption(skills, counts, {});
    const kelp = noDemand.find(s => s.item === 'kelp');
    assert.ok(kelp && kelp.count === 5 && kelp.keep === 1); // unchanged behaviour when no goal names kelp
});

test('surplusFromConsumption: demand above the evidence ceiling raises the floor', () => {
    const skills = [{ name: 'cook', consumeEvidence: { runs: 1, accounted: true, items: { cooked_cod: { runs: 1, max: 2 } } } }];
    const counts = { cooked_cod: 5 };
    const d = goalDemand('Keep 5 cooked cod in the hotbar', md);
    assert.equal(d.demand.cooked_cod, 5);
    assert.deepEqual(surplusFromConsumption(skills, counts, d.demand), []);
});
