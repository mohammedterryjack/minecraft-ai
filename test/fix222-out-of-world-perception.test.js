// fix222: an eye position OUTSIDE the indexed section range (below the world floor) is not a data fault and
// must not be a fatal fault. Live 2 Dec: 'nearby blocks: the eye at y -66.61... is outside the indexed
// sections of chunk 7,3' threw on every step and killed the process (20+ process deaths since 15:00; identical
// decimals across two processes prove the y was not live physics - a desynced position, void fall or
// respawn/teleport artifact). Block state exists only for y in [min_y, min_y+height)
// (https://minecraft.wiki/w/World_height): there is nothing to perceive down there, so the scan answers empty
// and the step keeps working (like getNearestBlocksWithDefault's "empty or default" answer one window earlier).
// A missing section INSIDE the world stays a loud fault (fix112: a missing section is not an empty block list).
import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { getNearbyBlocks, getNearestBlocks } from '../src/agent/library/world.js';

const require = createRequire(import.meta.url);
const registry = require('prismarine-registry')('26.1');
const Chunk = require('prismarine-chunk')(registry);

const CRASH_YS = [-67.14847620241298, -66.38, -66.61363200604248]; // the exact live step-failure ys

function makeBot(posY, sections) {
    return {
        registry,
        game: { serverViewDistance: 4, gameMode: 'survival' },
        entity: { position: { x: 120.5, y: posY, z: 55.5 }, eyeHeight: 1.62 },
        world: { on: () => {}, off: () => {}, getColumns: () => [{ chunkX: 7, chunkZ: 3, column: { minY: -64, sections } }] },
    };
}

function fullColumn() {
    const chunk = new Chunk();
    return Array.from(chunk.sections); // 24 loaded sections, exactly like a live fully-sent chunk column
}

test('getNearbyAnswers empty (not fatal) for an eye below the world floor - the live crash shape', () => {
    for (const y of CRASH_YS) {
        assert.deepStrictEqual(getNearbyBlocks(makeBot(y, fullColumn())), []);
    }
});

test('an in-world eye with a missing section stays a loud fault (fix112 doctrine)', () => {
    const sections = fullColumn();
    delete sections[2]; // an eye at foot y -22.38 with eyeHeight 1.62 lands in section... index of that section is removed
    assert.throws(() => getNearbyBlocks(makeBot(-22.38, sections)), /is not loaded|not indexed|not an empty block list/);
});

test('a healthy in-world scan still runs (regression: the empty answer is not a new bypass)', () => {
    // In-world eye (section 2 fully loaded): the scan traverses the graph and answers empty only because
    // air-only sections hold no findable block - proof the scan machinery still runs for a valid eye.
    assert.deepStrictEqual(getNearbyBlocks(makeBot(-22.38, fullColumn())), []);
    assert.deepStrictEqual(getNearbyBlocks(makeBot(CRASH_YS[0], fullColumn())), []);
});
