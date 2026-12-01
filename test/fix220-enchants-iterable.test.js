/**
 * fix220: "TypeError: enchantments is not iterable" killed the agent process (uncaughtException → exit 1)
 * on every mineflayer dig while an enchanted item was held in the main hand — via bot.dig → digging.js
 * digTime and via the watchPathing stall-watcher's bot.digTime call in movement_model.js, so the bot
 * crash-looped (launchd runs 1470→1474, 1 Dec 2026).
 *
 * Root cause: since the 1.20.5 item-component format, enchantments live in the `minecraft:enchantments`
 * data component. prismarine-item's `enchants` getter returned that component's raw decoded payload
 * (26.1 wire: {enchantments:[{id, level}]}; 1.21.2+: {layers:{...}}), while the getter's own pre-2025
 * branches and every consumer expect a normalized [{lvl, name}] array — prismarine-block's
 * getEnchantmentLevel iterates it (`for (const enchInfo of enchantments)`), mineflayer's digging.js
 * concatenates onto it. Iterating a non-iterable threw; a raw [{id, level}] array would have silently
 * matched nothing and ignored Efficiency (mineflayer issues #3589 "digTime does not take into account
 * the enchantment on the item [1.20.5+]" and #3717 "Bot.dig fails with Don't know how to get the
 * enchants from an item" on 1.21.5 — same component-path defect class).
 *
 * Fix (patches/prismarine-item+1.18.0.patch): normalize every accepted wire shape into [{lvl, name}]
 * inside the getter, so all consumers get the shape their loops already implement and Efficiency
 * actually shortens digTime again.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const registry = require('prismarine-registry')('26.1');
const Item = require('prismarine-item')(registry);
const Block = require('prismarine-block')(registry);

const IRON_PICKAXE = Object.values(registry.items).find(i => i.name === 'iron_pickaxe');
const STONE = registry.blocksByName.stone;
const EFFICIENCY_ID = Object.values(registry.enchantments).find(e => e.name === 'efficiency').id;

// Shapes the protocol decoder can deliver as the component `data` (minecraft-data
// data/pc/26.1/protocol.json SlotComponent + vanilla JSON component formats).
const WIRE_SHAPES = {
  '26.1 wire array of [id, level] pairs': [{ type: 'enchantments', data: [{ id: EFFICIENCY_ID, level: 5 }] }],
  '26.1 wire {enchantments:[{id, level}]} wrapper': [{ type: 'enchantments', data: { enchantments: [{ id: EFFICIENCY_ID, level: 5 }] } }],
  '1.21.2+ layers object': [{ type: 'enchantments', data: { layers: { weapon: { 'minecraft:efficiency': 5 } } } }]
};

function itemWith (components) {
  return Item.fromNotch({ present: true, itemCount: 1, itemId: IRON_PICKAXE.id, components }, 1);
}

// Exact replay of mineflayer/lib/plugins/digging.js digTime(): takes heldItem.enchants
// (then concatenates the helmet's) and hands it to Block#digTime — the pre-fix throw site.
function digTimeLikeMineflayer (block, heldItem, helmet) {
  let type = null;
  let enchantments = [];
  if (heldItem) {
    type = heldItem.type;
    enchantments = heldItem.enchants;
  }
  if (helmet) {
    enchantments = enchantments.concat(helmet.enchants);
  }
  return block.digTime(type, false, false, false, enchantments, {});
}

const stoneBlock = () => Block.fromStateId(STONE.minStateId ?? 1, 0);

describe('fix220: Item#enchants stays a [{lvl, name}] array on the item-component wire format', () => {
  for (const [shapeName, components] of Object.entries(WIRE_SHAPES)) {
    it(`normalizes ${shapeName} to [{lvl, name}] and never throws in the digTime chain`, () => {
      const pick = itemWith(components);
      const enchants = pick.enchants;
      assert.ok(Array.isArray(enchants), `enchants must be an array, got ${JSON.stringify(enchants)}`);
      assert.deepStrictEqual(enchants, [{ lvl: 5, name: 'efficiency' }]);
      const t = digTimeLikeMineflayer(stoneBlock(), itemWith(components), null);
      assert.ok(Number.isFinite(t) && t > 0, `digTime must be a finite positive number, got ${t}`);
    });

    it(`applies Efficiency in digTime for ${shapeName} (mineflayer #3589 regression)`, () => {
      const enchanted = digTimeLikeMineflayer(stoneBlock(), itemWith(components), null);
      const bareHand = digTimeLikeMineflayer(stoneBlock(), null, null);
      assert.ok(enchanted < bareHand,
        `Efficiency V pickaxe must dig faster than bare hand: ${enchanted} vs ${bareHand}`);
    });
  }

  it('keeps the helmet concatenation path working (enchanted helmet, empty main hand)', () => {
    const helmet = Item.fromNotch(
      { present: true, itemCount: 1, itemId: IRON_PICKAXE.id, components: WIRE_SHAPES['26.1 wire array of [id, level] pairs'] },
      2
    );
    assert.doesNotThrow(() => digTimeLikeMineflayer(stoneBlock(), null, helmet));
  });

  it('returns an empty array for a tool without the enchantments component', () => {
    const plain = Item.fromNotch({ present: true, itemCount: 1, itemId: IRON_PICKAXE.id, components: [] }, 3);
    assert.deepStrictEqual(plain.enchants, []);
  });
});
