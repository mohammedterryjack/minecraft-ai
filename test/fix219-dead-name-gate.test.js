// fix219: the API gate must reject a block/item/entity name that does not exist in THIS version's registry
// when it sits in a name-lookup position (getNearestBlocks/getNearestBlocksWhere/collectBlock args, top-level
// literal or array element). Live evidence (mindcraft.log, 1 Dec 2026, live pid window): moveToWater threw
// `getNearestBlocks: "flowing_water" is not a block in the game data` repeatedly while the bot was trapped in a
// water column — the dead id is not typo-like (lev>2 to any real name), so the old near-miss rule passed the
// code, the runner threw, and the trapped bot got no escape route. A name that cannot match is now a lint
// failure before the runner, with the registry-correct hint in the message (fix217-style generator teaching).
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { Coder } from '../src/agent/coder.js';

function mkCoder() {
    // minimal live-bot stand-in (fix155 pattern): a registry with the REAL 26.1 fact that matters — water exists, flowing_water does not
    const blocks = { water: {}, cobblestone: {}, dirt: {}, stone: {}, deepslate: {}, ice: {}, grass_block: {} };
    const items = { stick: {}, cooked_cod: {}, dried_kelp: {} };
    const entities = { cod: {}, zombie: {} };
    return new Coder({
        name: 'test',
        bot: { registry: { itemsByName: items, blocksByName: blocks, entitiesByName: entities } },
        voyager: { skills: [] },
    });
}

describe('fix219: dead names in lookup positions are a lint blocker, not a runtime throw', () => {
    it('rejects getNearestBlocks(bot, "flowing_water", 32) — the live moveToWater failure', () => {
        const gate = mkCoder()._apiGate(`async function moveToWater(bot) {
    const w = await getNearestBlocks(bot, 'flowing_water', 32);
    return w.length > 0;
}`);
        assert.ok(gate, 'gate must block the dead id');
        assert.ok(gate.includes("'flowing_water'"), 'error names the dead id: ' + gate);
        assert.ok(gate.includes("'water'"), 'error names the registry-correct id: ' + gate);
    });

    it('rejects an array of names with a dead member (collectBlock anyOf shape)', () => {
        const gate = mkCoder()._apiGate(`async function mineSome(bot) {
    return await collectBlock(bot, ['deepslate_diorite', 'granite'], 1, 1);
}`);
        assert.ok(gate, 'gate must block');
        assert.ok(gate.includes("'deepslate_diorite'"), 'error names the dead id: ' + gate);
    });

    it('rejects getNearestBlocksWhere given a name array (predicate slot)', () => {
        const gate = mkCoder()._apiGate(`async function f(bot) {
    return await getNearestBlocksWhere(bot, ['flowing_water'], 16, 10);
}`);
        assert.ok(gate && gate.includes("'flowing_water'"), 'error names the dead id: ' + gate);
    });

    it('passes names that exist in the registry (water, cobblestone)', () => {
        const coder = mkCoder();
        assert.strictEqual(coder._apiGate(`async function f(bot) {
    return await getNearestBlocks(bot, 'water', 32);
}`), null, 'water is a real block here');
        assert.strictEqual(coder._apiGate(`async function f(bot) {
    return await collectBlock(bot, ['cobblestone', 'dirt'], 1, 1);
}`), null, 'cobblestone and dirt are real blocks here');
    });
});
