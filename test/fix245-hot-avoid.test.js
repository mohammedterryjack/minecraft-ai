// fix245 B: hot cells (lava/fire/magma/campfire) must stay in blocksToAvoid for the WHOLE life
// of a Movements instance, not just at construction.
//
// Live 6 Dec (after #244): 34x "tried to swim in lava" + 8x "swim in lava to escape Magma Cube"
// + 19x "burned to death". Root cause in mineflayer-pathfinder 2.4.5 as vendored:
// bot.pathfinder.getPathTo runs movements.updateLavaAvoidance() before EVERY path compute
// (index.js:64-71), and that method DELETES lava from blocksToAvoid while bot.entity.isInLava
// is true (movements.js:745-757). mindcraft's goToGoal, moveAway and findSafeBlock plan through
// getPathTo, so a bot standing in a lava pocket re-opened the gap on its own escape path and
// re-planned routes across the lava sea (the magma-cube flight died that way). #244 added the
// ids only at construction; compute-time erasure survived the deploy.
import test from 'node:test';
import assert from 'node:assert/strict';
import pf from 'mineflayer-pathfinder';
import Registry from 'prismarine-registry';
import Vec3 from 'vec3';
import { withHotAvoidance } from '../src/agent/library/world.js';
import { SwimMovements } from '../src/agent/library/skills.js';

const registry = Registry('1.21.4');

function mkBot(inLava) {
    return {
        registry,
        entity: { position: Vec3(0.5, 64, 0.5), onGround: true, isInLava: inLava, width: 0.6, height: 1.8 },
        world: {},
        blockAt: () => null,
        game: { minY: -64 },
    };
}

const HOT_NAMES = ['lava', 'fire', 'soul_fire', 'magma_block', 'campfire', 'soul_campfire'];
const hotIds = (r) => HOT_NAMES.map(n => r.blocksByName[n].id);

test('the constructor gap (planning while inside lava) is closed by the pin', () => {
    // A Movements built while the bot stands IN lava would not carry lava in blocksToAvoid at
    // all (2.4.5 ctor condition). withHotAvoidance must add it regardless of bot state.
    const bot = mkBot(true);
    const m = withHotAvoidance(new pf.Movements(bot), bot);
    for (const id of hotIds(registry)) {
        assert.ok(m.blocksToAvoid.has(id), `hot block ${id} missing right after withHotAvoidance`);
    }
});

test('updateLavaAvoidance re-adds the hot ids instead of erasing them (compute-time pin)', () => {
    // Start NOT in lava: the ctor adds lava, like the library would. Then the bot steps into
    // lava: every later path compute calls updateLavaAvoidance() through getPathTo. The
    // unpatched method deleted lava there (isInLava branch) — the pinned method must keep every
    // hot id in the set, repeatedly, for as long as the instance lives.
    const bot = mkBot(false);
    const m = withHotAvoidance(new pf.Movements(bot), bot);
    const ids = hotIds(registry);
    for (const id of ids) assert.ok(m.blocksToAvoid.has(id), 'hot blocks present before entering lava');

    bot.entity.isInLava = true; // standing in a lava layer: the old code path deleted lava here
    m.updateLavaAvoidance();
    assert.ok(m.blocksToAvoid.has(registry.blocksByName.lava.id), 'lava erased on first compute-in-lava');

    // simulate an erasure by any future library code plus another compute: the pin is a
    // guarantee, not one call.
    m.blocksToAvoid.delete(registry.blocksByName.lava.id);
    m.updateLavaAvoidance();
    assert.ok(m.blocksToAvoid.has(registry.blocksByName.lava.id), 'lava erased despite the pin');

    // consumer contract: with the ids pinned, getBlock marks hot cells NOT safe, which is how
    // getMoveDropDown/getMoveTo/jumpFrom refuse to cross or land in hot cells. Feed a lava-shaped
    // cell through the real getBlock (same check path A* reads on every neighbour expansion).
    bot.blockAt = (pos) => pos && pos.x === 10 && pos.y === 64 && pos.z === 10
        ? { name: 'lava', type: registry.blocksByName.lava.id, boundingBox: 'empty', shapes: [], position: pos }
        : null;
    m.updateLavaAvoidance();
    const b = m.getBlock(new Vec3(10, 64, 10), 0, 0, 0);
    assert.equal(b.safe, false, 'a hot cell must not be safe while the pin holds');
});

test('SwimMovements (the escape/flee movements class) carries the same pin', () => {
    const bot = mkBot(true);
    const m = withHotAvoidance(new SwimMovements(bot), bot);
    m.updateLavaAvoidance();
    const lavaId = registry.blocksByName.lava.id;
    assert.ok(m.blocksToAvoid.has(lavaId), 'SwimMovements lost lava from the avoid set while in lava');
});
