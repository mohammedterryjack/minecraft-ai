/**
 * fix271: placeBlock must try every adjacent face, look at the click face, and jump
 * when that face sits above the eyes. Live 24-25 Dec portal builds left the upper
 * far-pillar obsidian unplaced after a single bottom-face attempt.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { EventEmitter } from 'node:events';
import Vec3 from 'vec3';
import Registry from 'prismarine-registry';
import { placeBlock } from '../src/agent/library/skills.js';

const registry = Registry('1.20.4');

function makeBot({ airCells, botPos, item = 'obsidian' }) {
    const key = (p) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
    const world = new Map();
    for (const k of airCells) world.set(k, 'air');
    const at = (p) => {
        const k = key(p);
        const name = world.has(k) ? world.get(k) : 'stone';
        return {
            name,
            position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
            diggable: true,
            drops: name === 'air' ? [] : [1],
            boundingBox: name === 'air' ? 'empty' : 'block',
        };
    };
    const bot = Object.assign(new EventEmitter(), {
        registry,
        game: { gameMode: 'survival' },
        modes: { isOn: () => false, pause() {} },
        restrict_to_inventory: false,
        entity: { position: botPos.clone(), width: 0.6, height: 1.8, eyeHeight: 1.62 },
        inventory: { findInventoryItem: (n) => (n === item ? { name: n, count: 8 } : null), items: () => [] },
        blockAt: at,
        canSeeBlock: () => true,
        equip: async () => {},
        lookAt: async (p) => { bot.__looks.push({ x: p.x, y: p.y, z: p.z }); },
        heldItem: { name: item },
        pathfinder: { setMovements() {}, async goto() {} },
        output: '',
        interrupt_code: false,
        __looks: [],
        __places: [],
        __jumps: [],
        __world: world,
        setControlState(k, v) { if (k === 'jump') bot.__jumps.push(v); },
        getControlState: () => false,
        waitForTicks: async () => {
            // Hold a jump apex so placeBlock can place while the face is reachable.
            if (bot.__jumps[bot.__jumps.length - 1] === true) {
                bot.entity.position = new Vec3(botPos.x, botPos.y + 1.25, botPos.z);
            }
        },
    });
    return bot;
}

describe('fix271 placeBlock multi-face fallback', () => {
    it('retries a second adjacent face when the first placement does not stick', async () => {
        const bot = makeBot({
            airCells: new Set(['-7,19,39']),
            botPos: new Vec3(-7.5, 19, 40.5),
            item: 'furnace',
        });
        bot.inventory.findInventoryItem = (n) => (n === 'furnace' ? { name: 'furnace', count: 1 } : null);
        let calls = 0;
        bot.placeBlock = async (ref, face) => {
            calls++;
            bot.__places.push({ ref: ref.position.clone(), face: face.clone() });
            if (calls === 1) return;   // first face: server leaves air
            bot.__world.set('-7,19,39', 'furnace');
        };
        const ok = await placeBlock(bot, 'furnace', -7, 19, 39);
        assert.equal(ok, true, 'second face must succeed: ' + bot.output);
        assert.ok(calls >= 2, `expected a fallback face, got ${calls} place attempts`);
        assert.match(bot.output, /retrying furnace/);
    });

    it('looks at the click-face centre, not only the neighbour block centre', async () => {
        const bot = makeBot({
            airCells: new Set(['-7,19,39']),
            botPos: new Vec3(-7.5, 19, 40.5),
            item: 'furnace',
        });
        bot.inventory.findInventoryItem = (n) => (n === 'furnace' ? { name: 'furnace', count: 1 } : null);
        bot.placeBlock = async () => { bot.__world.set('-7,19,39', 'furnace'); };
        const ok = await placeBlock(bot, 'furnace', -7, 19, 39);
        assert.equal(ok, true, bot.output);
        assert.ok(bot.__looks.length >= 1, 'must look at the placement face');
        const look = bot.__looks[0];
        // Preferred bottom face of the cell below (-7,18,39): face centre y = 19.0, not the block centre 18.5.
        assert.ok(Math.abs(look.y - 19.0) < 0.01, `look y should be the top-face centre 19.0, got ${look.y}`);
    });

    it('jumps when the click face is above the eyes, then places', async () => {
        // Feet y=64, eyes 65.62. Target (0,66,0) sits on the block at (0,65,0); top face y=66 > eyes.
        const bot = makeBot({
            airCells: new Set(['0,66,0', '0,65,1', '0,64,1']),
            botPos: new Vec3(0.5, 64, 1.5),
            item: 'obsidian',
        });
        bot.placeBlock = async () => { bot.__world.set('0,66,0', 'obsidian'); };
        const ok = await placeBlock(bot, 'obsidian', 0, 66, 0);
        assert.equal(ok, true, bot.output);
        assert.ok(bot.__jumps.includes(true), 'must jump to bring the eyes above the click face');
        assert.equal(bot.__jumps[bot.__jumps.length - 1], false, 'must release jump after the attempt');
    });

    it('does not jump to place a lid against a side face above the bot', async () => {
        // Shelter lid: dest (0,66,0) sits above the bot at y=64; neighbours are side supports.
        // Jumping would put the hitbox into the lid cell. Side-face clicks must stay grounded.
        const bot = makeBot({
            airCells: new Set(['0,65,0', '0,66,0']),
            botPos: new Vec3(0.5, 64, 0.5),
            item: 'dirt',
        });
        bot.inventory.findInventoryItem = (n) => (n === 'dirt' ? { name: 'dirt', count: 8 } : null);
        bot.__world.set('1,66,0', 'stone');
        bot.placeBlock = async () => { bot.__world.set('0,66,0', 'dirt'); };
        const ok = await placeBlock(bot, 'dirt', 0, 66, 0, 'side');
        assert.equal(ok, true, bot.output);
        assert.ok(!bot.__jumps.includes(true), 'lid placement against a side face must not jump');
    });

    it('does not jump when the click face is already below the eyes', async () => {
        const bot = makeBot({
            airCells: new Set(['-7,19,39']),
            botPos: new Vec3(-7.5, 19, 40.5),
            item: 'furnace',
        });
        bot.inventory.findInventoryItem = (n) => (n === 'furnace' ? { name: 'furnace', count: 1 } : null);
        bot.placeBlock = async () => { bot.__world.set('-7,19,39', 'furnace'); };
        const ok = await placeBlock(bot, 'furnace', -7, 19, 39);
        assert.equal(ok, true, bot.output);
        assert.ok(!bot.__jumps.includes(true), 'ground-level face below the eyes must not jump');
    });

    it('fails loud with the last face reason when every adjacent click fails', async () => {
        const bot = makeBot({
            airCells: new Set(['-7,19,39']),
            botPos: new Vec3(-7.5, 19, 40.5),
            item: 'furnace',
        });
        bot.inventory.findInventoryItem = (n) => (n === 'furnace' ? { name: 'furnace', count: 1 } : null);
        bot.placeBlock = async () => { throw new Error('Server refused to place furnace: the block is still air'); };
        const ok = await placeBlock(bot, 'furnace', -7, 19, 39);
        assert.equal(ok, false);
        assert.match(bot.output, /could not place furnace/);
        assert.match(bot.output, /Server refused/);
    });
});
