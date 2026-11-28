// fix208: carried-slot readers enforce the bot-first contract at the shared boundary.
//
// Live failures (28 Nov): model-composed survival tasks ("Prepare/Consume food to recover health",
// "Equip protective armor", craft/collect chains) embedded helper calls that omitted the bot
// (getInventoryCounts() zero-arg; collectBlock-style ("iron_ore",12,[...]) mis-threads). The blind
// `bot.inventory.slots` dereference in carriedSlots then threw the anonymous
// "TypeError: Cannot read properties of undefined (reading 'inventory')" from inside the staged eval -
// uncountable, unattributable, and mis-read by critics as "no eating commands despite having food".
//
// This test locks the replacement contract:
//   1. every mis-shaped first argument throws a NAMED TypeError at the boundary (name + bad arg);
//   2. correct calls (plain bot, bot behind the api-timing proxy) return correct counts.
import test from 'node:test';
import assert from 'node:assert';
import { carriedSlots, findCarried } from '../src/utils/carried.js';
import { getInventoryCounts } from '../src/agent/library/world.js';
import { wrapBotForApiTiming } from '../src/utils/bot_api_timing.js';

function makeBot() {
    const slots = new Array(46).fill(null);
    slots[44] = { name: 'cooked_beef', count: 3 };// last main-inventory slot
    slots[45] = { name: 'cooked_beef', count: 2 };// off-hand
    return { inventory: { slots }, health: 20 };
}

test('fix208: missing bot throws the named contract error, not an anonymous TypeError', () => {
    const bot = makeBot();
    for (const bad of [undefined, null, 'iron_ore', {}, ['iron_ore', 12]]) {
        assert.throws(() => carriedSlots(bad), (e) => {
            assert.ok(e instanceof TypeError, `TypeError required for arg ${JSON.stringify(bad)}`);
            assert.match(e.message, /carriedSlots: the bot with its inventory must be the first argument/);
            return true;
        });
        assert.throws(() => getInventoryCounts(bad), /carriedSlots: the bot with its inventory must be the first argument/);
    }
});

test('fix208: correct calls still count - plain bot and bot behind the api-timing proxy', () => {
    const bot = makeBot();
    assert.deepStrictEqual(getInventoryCounts(bot), { cooked_beef: 5 });
    const wrapped = wrapBotForApiTiming(bot);
    assert.deepStrictEqual(getInventoryCounts(wrapped), { cooked_beef: 5 });
    assert.deepStrictEqual(findCarried(bot, 'cooked_beef'), { name: 'cooked_beef', count: 3 });
});

test('fix208: the skills-endowment arity guard precedent still holds for world helpers used bare in staged code', async () => {
    // The staged sandbox injects world functions raw (no arity guard). A zero-arg
    // getInventoryCounts() inside a staged bundle used to crash as "reading 'inventory'".
    // With the boundary contract it now fails loud at the first bad call - the bundle
    // throws the named contract error instead, so it stays countable and attributable.
    const bot = { inventory: undefined, interrupt_code: false };
    assert.throws(() => getInventoryCounts(bot), /carriedSlots: the bot with its inventory must be the first argument/);
});
