import fs from 'fs';
import minecraftData from 'minecraft-data';
import settings from '../agent/settings.js';
import rootSettings from '../../settings.js';
import { createBot } from 'mineflayer';
import prismarine_items from 'prismarine-item';
import { pathfinder } from 'mineflayer-pathfinder';
import { installCachedBestHarvestTool } from './harvest_tool_cache.js';
import { installInterruptibleWaitForTicks } from './interruptible_wait.js';
import { installPlaceOccupancyGuard } from './place_occupancy_guard.js';
import { installTickEndAfterMove, protocolHasTickEnd } from './tick_end.js';
import { plugin as pvp } from 'mineflayer-pvp';
import { plugin as collectblock } from 'mineflayer-collectblock';
import plugin from 'mineflayer-armor-manager';
const armorManager = plugin;
let mc_version = settings.minecraft_version;
let mcdata = null;
let Item = null;

/**
 * @typedef {string} ItemName
 * @typedef {string} BlockName
*/

export const WOOD_TYPES = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry'];
export const MATCHING_WOOD_BLOCKS = [
    'log',
    'planks',
    'sign',
    'boat',
    'fence_gate',
    'door',
    'fence',
    'slab',
    'stairs',
    'button',
    'pressure_plate',
    'trapdoor'
]
export const WOOL_COLORS = [
    'white',
    'orange',
    'magenta',
    'light_blue',
    'yellow',
    'lime',
    'pink',
    'gray',
    'light_gray',
    'cyan',
    'purple',
    'blue',
    'brown',
    'green',
    'red',
    'black'
]


function _loadVersion(version) {
    mc_version = version;
    mcdata = minecraftData(mc_version);
    Item = prismarine_items(mc_version);
}
// fix69: tests load the registry the way the login handler does, without a server connection
export function _setVersionForTest(version) { _loadVersion(version); }

export function initBot(username) {
    if (settings.minecraft_version && settings.minecraft_version !== "auto") mc_version = settings.minecraft_version;
    const options = {
        username: username,
        host: settings.host,
        port: settings.port,
        auth: settings.auth,
        version: mc_version,
    }
    if (!mc_version || mc_version === "auto") {
        delete options.version;
    }

    const bot = createBot(options);

    // fix108: movement wire guard. mineflayer physics already paces packets at the vanilla
    // 20/s and already drops non-finite position/position_look (physics.js sendPacketPosition/
    // sendPacketPositionAndLook). We keep an equivalent loud safety net here for any packet
    // written outside physics (library/skill code writing bot._client.write directly).
    // 'flying' is intentionally NOT coord-checked: on 1.20.4 mineflayer's flying keep-alive
    // carries only {onGround,flags}, no x/y/z (physics.js:198).
    const originalWrite = bot._client.write.bind(bot._client);
    const MOVE_DEBUG = process.env.MCDATA_MOVE_DEBUG;
    const moveLog = [];
    function logMove(name, data) {
        if (!MOVE_DEBUG) return;
        moveLog.push({ t: Date.now(), name, x: data && data.x, y: data && data.y, z: data && data.z, yaw: data && data.yaw, pitch: data && data.pitch });
        if (moveLog.length > 6000) moveLog.shift();
    }
    bot._client._mcdataMoveLog = moveLog;
    function dumpMove(tag, extra) {
        if (!MOVE_DEBUG) return;
        try { fs.writeFileSync(MOVE_DEBUG, JSON.stringify({ when: new Date().toISOString(), tag, extra, moves: moveLog })); } catch (e) { console.error('[mcdata] move dump failed', e.message); }
    }
    bot._client.write = function(name, data) {
        if ((name === "position" || name === "position_look") && data &&
            !(Number.isFinite(data.x) && Number.isFinite(data.y) && Number.isFinite(data.z))) {
            console.error(`[mcdata] REJECT ${name} with non-finite position x=${data.x} y=${data.y} z=${data.z}; restored last good position`);
            const e = bot.entity; if (e) { if (bot._lastGoodPos) e.position = bot._lastGoodPos.clone(); e.velocity.x = 0; e.velocity.y = 0; e.velocity.z = 0; }
            return;
        }
        // Vanilla ServerGamePacketListenerImpl.handleMovePlayer rejects non-finite yaw/pitch
        // with multiplayer.disconnect.invalid_player_movement; mineflayer physics guards
        // position (physics.js:104,130) but NOT rotation. Mirror mineflayer's own salvage
        // pattern (drop the corrupt component, keep the packet valid, log loudly): substitute
        // the last finite rotation so position sync continues and the server never sees NaN.
        if ((name === "look" || name === "position_look") && data &&
            !(Number.isFinite(data.yaw) && Number.isFinite(data.pitch))) {
            const rot = bot._mcLastGoodRot || { yaw: 0, pitch: 0 };
            const ee = bot.entity || {};
            console.error(`[mcdata] REPAIR ${name} non-finite rotation yaw=${data.yaw} pitch=${data.pitch} (entity.yaw=${ee.yaw} entity.pitch=${ee.pitch}) -> substituting last good yaw=${rot.yaw} pitch=${rot.pitch}`, new Error('look-caller').stack);
            data.yaw = rot.yaw; data.pitch = rot.pitch;
        }
        if ((name === "look" || name === "position_look") && data && Number.isFinite(data.yaw) && Number.isFinite(data.pitch)) {
            bot._mcLastGoodRot = { yaw: data.yaw, pitch: data.pitch };
        }
        if ((name === "position" || name === "position_look") && data && bot.entity) bot._lastGoodPos = bot.entity.position.clone();
        // fix108: write every packet through; a failed write is loud. Do NOT synthesize extra
        // packets here. The removed uncommitted 'tick_end' pair was fatal: serverbound Tick End
        // only exists from 1.21.3 on (minecraft-data defines packet_tick_end starting at 1.21.3),
        // so on the configured 1.20.4 protocol the name is unmapped and protodef emitted it as
        // packet id 0x00 — reserved on 1.20.3/1.20.4 for Accept Teleportation (VarInt teleportId).
        // ViaProxy's ViaBackwards v26_3to26_2 EntityPacketRewriter26_3 crashed on that empty body
        // ("ERROR IN Protocol26_3To26_2 IN REMAP OF ACCEPT_TELEPORTATION (0x00)",
        // IndexOutOfBoundsException) and kicked the bot ~1s after every login.
        logMove(name, data);
        if (name === 'position' || name === 'position_look' || name === 'look' || name === 'flying') {
            try {
                return originalWrite(name, data);
            } catch (err) {
                console.error(`[mcdata] write(${name}) failed: ${err && err.message ? err.message : err}`);
                throw err;
            }
        } else {
            return originalWrite(name, data);
        }
    };
    // fix136: on 1.21.2+ protocols (e.g. 26.1) append serverbound tick_end after each
    // position packet — vanilla allows one position packet per client tick and mineflayer
    // never sends tick_end (PrismarineJS/mineflayer#4189, ViaVersion/ViaBackwards#1362:
    // second move in a tick => multiplayer.disconnect.invalid_player_movement). Outside
    // 1.21.2 the packet does not exist, so the provider gates every send (fix108 guard:
    // an unmapped write on 1.20.4 = id 0x00 Accept Teleportation = ViaBackwards crash).
    let _tickEndAutoWarned = false;
    installTickEndAfterMove(bot._client, () => {
        if (!mc_version || mc_version === 'auto') {
            if (!_tickEndAutoWarned) {
                _tickEndAutoWarned = true;
                console.warn('[mcdata] fix136: minecraft_version "auto" — tick_end sender disabled; pin the version (26.1+) for native >=1.21.2 servers');
            }
            return false;
        }
        return protocolHasTickEnd(minecraftData(mc_version).protocol);
    });
    // Suppress PartialReadError for non-critical packets
    // Paper servers sometimes send packets that node-minecraft-protocol
    // can't fully parse (scoreboard, resource_pack, custom_payload, etc.)
    // These errors crash the bot but the packets aren't needed for gameplay
    const originalEmit = bot._client.emit.bind(bot._client);
    bot._client.emit = function(event, ...args) {
        if (event === 'error' && args[0]) {
            const err = args[0];
            const errStr = err instanceof Error ? err.message : String(err);
            if (errStr.includes('PartialReadError')) {
                console.warn('[mcdata] Suppressed PartialReadError:', errStr.substring(0, 120));
                return true; // Swallow the error
            }
        }
        return originalEmit(event, ...args);
    };

    bot.loadPlugin(pathfinder);
    // fix114: wrap the pathfinder's bestHarvestTool default in a per-(block name,
    // inventory, effects) cache. The default nbt-decodes every tool per inventory
    // item per A* node (mineflayer-pathfinder index.js:46); the world-exhaust
    // reachability searches (world.js pathToBlock) made that half the CPU and the
    // top allocator (965 MB -> 2.19 GB RSS in 6 h live). Same answers, computed once.
    // mineflayer defers plugin init to the spawn event (plugin_loader.js), and the
    // pathfinder default is assigned there (index.js:46) — install on spawn after it.
    bot.once('spawn', () => installCachedBestHarvestTool(bot));
    // fix120: bot.waitForTicks must end when an interrupt arrives, or the 10 s refused-stop
    // escalation kills the process for an uninterruptible tick wait (see interruptible_wait.js).
    // It is assigned by mineflayer's physics plugin (physics.js:456) during plugin injection, so
    // wrap it at inject_allowed — after the plugin, before gameplay.
    bot.once('inject_allowed', () => installInterruptibleWaitForTicks(bot));
    // fix149: refuse placements whose destination cell is inside the bot's own hitbox at the
    // mineflayer entry point (bot.placeBlock / bot._placeBlockWithOptions), with the reason —
    // learned and repaired skills call mineflayer directly and were eating the server's silent
    // rejection as "Server refused ... the block is still air" (see place_occupancy_guard.js).
    bot.once('inject_allowed', () => installPlaceOccupancyGuard(bot));
    // fix109: enforce the vanilla invariant "rotation is always finite" on bot.entity.
    // Root cause of the kick loop: a replayed skill calls bot.lookAt() on a Vec3 built with
    // Vec3.add(Vec3) (Vec3.add takes x,y,z numbers, so the result is NaN); mineflayer's
    // bot.look then does `bot.entity.yaw += yawChange` (physics.js:347) and the physics loop
    // does `lastSentYaw += clamp(-max, NaN, max)` (physics.js:169) — both permanently poison
    // rotation, every move packet then carries NaN yaw/pitch, and
    // ServerGamePacketListenerImpl.handleMovePlayer kicks with
    // multiplayer.disconnect.invalid_player_movement ("Invalid move player packet received").
    // Reject non-finite rotation writes at the entity, loudly, keeping the last finite value.
    bot.on('spawn', () => {
        const e = bot.entity; if (!e || e.__mcdataRotGuard) return;
        e.__mcdataRotGuard = true;
        let _yaw = e.yaw, _pitch = e.pitch;
        Object.defineProperty(e, 'yaw', {
            configurable: true,
            get: () => _yaw,
            set: (v) => {
                if (!Number.isFinite(v)) { console.error(`[mcdata] BLOCKED entity.yaw write of ${v} (kept ${_yaw})`, new Error('yaw-setter').stack); return; }
                _yaw = v;
            }
        });
        Object.defineProperty(e, 'pitch', {
            configurable: true,
            get: () => _pitch,
            set: (v) => {
                if (!Number.isFinite(v)) { console.error(`[mcdata] BLOCKED entity.pitch write of ${v} (kept ${_pitch})`, new Error('pitch-setter').stack); return; }
                _pitch = v;
            }
        });
    });
    // Reject non-finite inputs at the API boundary too, so bot.look()/lookAt() cannot hang:
    // a NaN look can never converge, and physics' lookingTask promise stayed pending forever,
    // wedging generated code until mindcraft's "Code execution refused stop after 10 seconds"
    // killed the process (action_manager.js:46).
    const _origLook = bot.look;
    bot.look = function (yaw, pitch, ...rest) {
        if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) {
            console.error(`[mcdata] bot.look() called with non-finite yaw=${yaw} pitch=${pitch}; ignored, keeping current rotation`, new Error('look-caller').stack);
            return Promise.resolve();
        }
        return _origLook.call(this, yaw, pitch, ...rest);
    };
    const _origLookAt = bot.lookAt;
    bot.lookAt = function (position, ...rest) {
        if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y) || !Number.isFinite(position.z)) {
            console.error(`[mcdata] bot.lookAt() called with non-finite position ${position}; ignored, keeping current rotation`, new Error('look-caller').stack);
            return Promise.resolve();
        }
        return _origLookAt.call(this, position, ...rest);
    };
    if (MOVE_DEBUG) {
        bot.once('kicked', (reason) => dumpMove('kicked', reason));
        bot.once('error', (e) => dumpMove('error', String(e && e.message)));
        bot.once('end', (r) => dumpMove('end', String(r)));
        bot.once('spawn', () => {
            // record incoming server teleports (physics.js sets entity rotation/position from them)
            bot._client.on('position', (p) => {
                moveLog.push({ t: Date.now(), dir: 'in', name: 'position', x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: p.pitch, teleportId: p.teleportId, flags: p.flags });
                if (!(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z) && Number.isFinite(p.yaw) && Number.isFinite(p.pitch))) {
                    console.error(`[mcdata] INBOUND position packet has non-finite field x=${p.x} y=${p.y} z=${p.z} yaw=${p.yaw} pitch=${p.pitch} teleportId=${p.teleportId}`);
                } else {
                    console.log(`[mcdata] inbound server teleport x=${p.x} y=${p.y} z=${p.z} yaw=${p.yaw} pitch=${p.pitch}`);
                }
            });
        });
    }
    bot.loadPlugin(pvp);
    bot.loadPlugin(collectblock);
    // fix70: mineflayer-auto-eat is not loaded. fix18 (a0009a1) made eating a learned skill and called autoEat.disable(), but
    // only in agent.js's spawn handler, after its 1 s wait: the plugin's 'health' listener ran first with its own defaults
    // (startAt 16, offhand: true) and, at food <= 16, equipped the best food to the OFF-HAND and ate from there. The stack
    // stayed in slot 45 (no old off-hand item to put back), outside the slots consume searched: 89 [vitals] warnings, hp 8,
    // 0 eats, death at 14:28Z. The restarts at food 15 show it (cooked_mutton 50 -> 49 -> 48 with no consume line).
    // fix27: mineflayer-armor-manager no longer loaded (auto-equip reflex); equipping armour is learned via skills.equip
    bot.once('resourcePack', () => {
        bot.acceptResourcePack();
    });

    bot.once('login', () => _loadVersion(bot.version));

    return bot;
}

export function isHuntable(mob) {
    if (!mob || !mob.name) return false;
    const animals = ['chicken', 'cow', 'llama', 'mooshroom', 'pig', 'rabbit', 'sheep'];
    return animals.includes(mob.name.toLowerCase()) && !mob.metadata[16]; // metadata 16 is not baby
}

// fix5: 'A Breach Happened' datapack hostiles. They are 26.x mannequins (player-like, profile name "fd",
// CustomName Black Figure / Red Figure / The Man, tags abh.black_figure_ai ...). Via ViaProxy they show up as
// player entities, so match the mannequin type, the "fd" profile, or the custom name anywhere in the metadata.
export const DATAPACK_HOSTILE_NAMES = /Black Figure|Red Figure|The Man\b|Shadowy Figure/i;
export function isDatapackHostile(e) {
    if (!e) return false;
    if (e.name === 'mannequin') return true;
    if (e.type === 'player' && (e.username === 'fd' || !e.username)) return true;
    const txt = [e.customName, e.displayName, e.username, e.nametag].map(x => typeof x === 'string' ? x : JSON.stringify(x ?? '')).join(' ');
    if (DATAPACK_HOSTILE_NAMES.test(txt)) return true;
    try { if (DATAPACK_HOSTILE_NAMES.test(JSON.stringify(e.metadata ?? []))) return true; } catch {}
    return false;
}
// fix223: enemies that took no damage from us for a while (invulnerable datapack mannequins, unreachable mobs) are
// ignored for a time, so self_defense stops re-engaging them every second (live 01:00: Fighting -> unstuck -> Fighting
// loop on a mannequin for minutes, blocking every harness step).
const IGNORED_ENEMIES = new Map();   // entity id -> until (ms)
export function ignoreEnemy(entity, ms = 10 * 60 * 1000) { if (entity && entity.id !== undefined) IGNORED_ENEMIES.set(entity.id, Date.now() + ms); }
export function isIgnoredEnemy(entity) {
    if (!entity || entity.id === undefined) return false;
    const until = IGNORED_ENEMIES.get(entity.id);
    if (until === undefined) return false;
    if (Date.now() > until) { IGNORED_ENEMIES.delete(entity.id); return false; }
    return true;
}
// Passive type=mob / type=living entities that must never trigger combat or retreat.
const PASSIVE_NAMES = new Set(['iron_golem', 'snow_golem', 'allay', 'copper_golem', 'armor_stand']);

export function isHostile(mob) {
    if (isIgnoredEnemy(mob)) return false;
    if (isDatapackHostile(mob)) return true;
    if (!mob || !mob.name) return false;
    if (PASSIVE_NAMES.has(mob.name)) return false;
    // ViaVersion shows 1.21.4+ creakings as wardens named vb.entity.creaking; hitting can't kill them
    if (JSON.stringify(mob.metadata?.[2] ?? '').includes('vb.entity.creaking')) return false;
    // type=living covers 26.x mannequins; name=unknown covers ViaProxy/custom datapack entities
    // whose registry entry did not decode (live 24 Dec: high-damage custom attackers).
    if (mob.name === 'unknown' || mob.type === 'living') return true;
    return (mob.type === 'mob' || mob.type === 'hostile');
}

// Recent damage that we cannot afford to keep taking. A high-damage hit (custom datapack
// attackers, magma cubes, piglin brutes) can kill in two swings even above the old
// "health < 5" line: flee when the last hit could finish us OR when remaining health
// cannot absorb two more hits of the same size.
export function shouldDisengage(bot) {
    if (!bot || !bot.lastDamageTime) return false;
    if (Date.now() - bot.lastDamageTime >= 3000) return false;
    const hp = Number(bot.health);
    const hit = Number(bot.lastDamageTaken) || 0;
    if (!Number.isFinite(hp)) return false;
    if (hp < 5 || hit >= hp) return true;
    if (hit > 0 && hp <= hit * 2) return true;
    return false;
}

// Entity is on fire: mineflayer sets entity.onFire, and shared_flags bit 0 is the vanilla
// on-fire flag (minecraft.wiki/w/Java_Edition_protocol/Entity_metadata#Entity). Standing
// on stone after leaving lava still burns; the old reflex only looked at lava/fire cells.
export function isBurning(bot) {
    const e = bot && bot.entity;
    if (!e) return false;
    if (e.onFire === true) return true;
    const flags = e.metadata == null ? undefined : e.metadata[0];
    return typeof flags === 'number' && (flags & 0x01) !== 0;
}

export function waterWorksHere(bot) {
    const dim = String((bot && bot.game && bot.game.dimension) || '');
    return !dim.includes('nether');
}

// blocks that don't work with collectBlock, need to be manually collected
export function mustCollectManually(blockName) {
    // all crops (that aren't normal blocks), torches, buttons, levers, redstone,
    const full_names = ['wheat', 'carrots', 'potatoes', 'beetroots', 'nether_wart', 'cocoa', 'sugar_cane', 'kelp', 'short_grass', 'fern', 'tall_grass', 'bamboo',
        'poppy', 'dandelion', 'blue_orchid', 'allium', 'azure_bluet', 'oxeye_daisy', 'cornflower', 'lilac', 'wither_rose', 'lily_of_the_valley', 'wither_rose',
        'lever', 'redstone_wire', 'lantern']
    const partial_names = ['sapling', 'torch', 'button', 'carpet', 'pressure_plate', 'mushroom', 'tulip', 'bush', 'vines', 'fern']
    return full_names.includes(blockName.toLowerCase()) || partial_names.some(partial => blockName.toLowerCase().includes(partial));
}

export function getItemId(itemName) {
    let item = mcdata.itemsByName[itemName];
    if (item) {
        return item.id;
    }
    return null;
}

export function getItemName(itemId) {
    let item = mcdata.items[itemId]
    if (item) {
        return item.name;
    }
    return null;
}

export function getBlockId(blockName) {
    let block = mcdata.blocksByName[blockName];
    if (block) {
        return block.id;
    }
    return null;
}

export function getBlockName(blockId) {
    let block = mcdata.blocks[blockId]
    if (block) {
        return block.name;
    }
    return null;
}

export function getEntityId(entityName) {
    let entity = mcdata.entitiesByName[entityName];
    if (entity) {
        return entity.id;
    }
    return null;
}

export function getAllItems(ignore) {
    if (!ignore) {
        ignore = [];
    }
    let items = []
    for (const itemId in mcdata.items) {
        const item = mcdata.items[itemId];
        if (!ignore.includes(item.name)) {
            items.push(item);
        }
    }
    return items;
}

export function getAllItemIds(ignore) {
    const items = getAllItems(ignore);
    let itemIds = [];
    for (const item of items) {
        itemIds.push(item.id);
    }
    return itemIds;
}

export function getAllBlocks(ignore) {
    if (!ignore) {
        ignore = [];
    }
    let blocks = []
    for (const blockId in mcdata.blocks) {
        const block = mcdata.blocks[blockId];
        if (!ignore.includes(block.name)) {
            blocks.push(block);
        }
    }
    return blocks;
}

export function getAllBlockIds(ignore) {
    const blocks = getAllBlocks(ignore);
    let blockIds = [];
    for (const block of blocks) {
        blockIds.push(block.id);
    }
    return blockIds;
}

export function getAllBiomes() {
    return mcdata.biomes;
}

export function getItemCraftingRecipes(itemName) {
    let itemId = getItemId(itemName);
    if (!mcdata.recipes[itemId]) {
        return null;
    }

    let recipes = [];
    for (let r of mcdata.recipes[itemId]) {
        let recipe = {};
        let ingredients = [];
        if (r.ingredients) {
            ingredients = r.ingredients;
        } else if (r.inShape) {
            ingredients = r.inShape.flat();
        }
        for (let ingredient of ingredients) {
            let ingredientName = getItemName(ingredient);
            if (ingredientName === null) continue;
            if (!recipe[ingredientName])
                recipe[ingredientName] = 0;
            recipe[ingredientName]++;
        }
        recipes.push([
            recipe,
            {craftedCount : r.result.count}
        ]);
    }
    // sort recipes by if their ingredients include common items
    const commonItems = ['oak_planks', 'oak_log', 'coal', 'cobblestone'];
    recipes.sort((a, b) => {
        let commonCountA = Object.keys(a[0]).filter(key => commonItems.includes(key)).reduce((acc, key) => acc + a[0][key], 0);
        let commonCountB = Object.keys(b[0]).filter(key => commonItems.includes(key)).reduce((acc, key) => acc + b[0][key], 0);
        return commonCountB - commonCountA;
    });

    return recipes;
}

export function isSmeltable(itemName) {
    const misc_smeltables = ['beef', 'chicken', 'cod', 'mutton', 'porkchop', 'rabbit', 'salmon', 'tropical_fish', 'potato', 'kelp', 'sand', 'cobblestone', 'clay_ball'];
    return itemName.includes('raw') || itemName.includes('log') || misc_smeltables.includes(itemName);
}

export function getSmeltingFuel(bot) {
    let fuel = bot.inventory.items().find(i => i.name === 'coal' || i.name === 'charcoal' || i.name === 'blaze_rod')
    if (fuel)
        return fuel;
    fuel = bot.inventory.items().find(i => i.name.includes('log') || i.name.includes('planks'))
    if (fuel)
        return fuel;
    return bot.inventory.items().find(i => i.name === 'coal_block' || i.name === 'lava_bucket');
}

export function getFuelSmeltOutput(fuelName) {
    if (fuelName === 'coal' || fuelName === 'charcoal')
        return 8;
    if (fuelName === 'blaze_rod')
        return 12;
    if (fuelName.includes('log') || fuelName.includes('planks'))
        return 1.5
    if (fuelName === 'coal_block')
        return 80;
    if (fuelName === 'lava_bucket')
        return 100;
    return 0;
}

export function getItemSmeltingIngredient(itemName) {
    return {    
        baked_potato: 'potato',
        steak: 'raw_beef',
        cooked_chicken: 'raw_chicken',
        cooked_cod: 'raw_cod',
        cooked_mutton: 'raw_mutton',
        cooked_porkchop: 'raw_porkchop',
        cooked_rabbit: 'raw_rabbit',
        cooked_salmon: 'raw_salmon',
        dried_kelp: 'kelp',
        iron_ingot: 'raw_iron',
        gold_ingot: 'raw_gold',
        copper_ingot: 'raw_copper',
        glass: 'sand'
    }[itemName];
}

export function getItemBlockSources(itemName) {
    let itemId = getItemId(itemName);
    let sources = [];
    for (let block of getAllBlocks()) {
        if (block.drops.includes(itemId)) {
            sources.push(block.name);
        }
    }
    return sources;
}

export function getItemAnimalSource(itemName) {
    return {    
        raw_beef: 'cow',
        raw_chicken: 'chicken',
        raw_cod: 'cod',
        raw_mutton: 'sheep',
        raw_porkchop: 'pig',
        raw_rabbit: 'rabbit',
        raw_salmon: 'salmon',
        leather: 'cow',
        wool: 'sheep'
    }[itemName];
}

export function getBlockTool(blockName) {
    let block = mcdata.blocksByName[blockName];
    if (!block || !block.harvestTools) {
        return null;
    }
    return getItemName(Object.keys(block.harvestTools)[0]);  // Double check first tool is always simplest
}

export function makeItem(name, amount=1) {
    return new Item(getItemId(name), amount);
}

/**
 * Returns the number of ingredients required to use the recipe once.
 * 
 * @param {Recipe} recipe
 * @returns {Object<mc.ItemName, number>} an object describing the number of each ingredient.
 */
export function ingredientsFromPrismarineRecipe(recipe) {
    let requiredIngedients = {};
    if (recipe.inShape)
        for (const ingredient of recipe.inShape.flat()) {
            if(ingredient.id<0) continue; //prismarine-recipe uses id -1 as an empty crafting slot
            const ingredientName = getItemName(ingredient.id);
            requiredIngedients[ingredientName] ??=0;
            requiredIngedients[ingredientName] += ingredient.count;
        }
    if (recipe.ingredients)
        for (const ingredient of recipe.ingredients) {
            if(ingredient.id<0) continue;
            const ingredientName = getItemName(ingredient.id);
            requiredIngedients[ingredientName] ??=0;
            requiredIngedients[ingredientName] -= ingredient.count;
            //Yes, the `-=` is intended.
            //prismarine-recipe uses positive numbers for the shaped ingredients but negative for unshaped.
            //Why this is the case is beyond my understanding.
        }
    return requiredIngedients;
}

/**
 * Calculates the number of times an action, such as a crafing recipe, can be completed before running out of resources.
 * @template T - doesn't have to be an item. This could be any resource.
 * @param {Object.<T, number>} availableItems - The resources available; e.g, `{'cobble_stone': 7, 'stick': 10}`
 * @param {Object.<T, number>} requiredItems - The resources required to complete the action once; e.g, `{'cobble_stone': 3, 'stick': 2}`
 * @param {boolean} discrete - Is the action discrete?
 * @returns {{num: number, limitingResource: (T | null)}} the number of times the action can be completed and the limmiting resource; e.g `{num: 2, limitingResource: 'cobble_stone'}`
 */
export function calculateLimitingResource(availableItems, requiredItems, discrete=true) {
    let limitingResource = null;
    let num = Infinity;
    for (const itemType in requiredItems) {
        if (availableItems[itemType] < requiredItems[itemType] * num) {
            limitingResource = itemType;
            num = availableItems[itemType] / requiredItems[itemType];
        }
    }
    if(discrete) num = Math.floor(num);
    return {num, limitingResource}
}

let loopingItems = new Set();

export function initializeLoopingItems() {

    loopingItems = new Set(['coal',
        'wheat',
        'bone_meal',
        'diamond',
        'emerald',
        'raw_iron',
        'raw_gold',
        'redstone',
        'blue_wool',
        'packed_mud',
        'raw_copper',
        'iron_ingot',
        'dried_kelp',
        'gold_ingot',
        'slime_ball',
        'black_wool',
        'quartz_slab',
        'copper_ingot',
        'lapis_lazuli',
        'honey_bottle',
        'rib_armor_trim_smithing_template',
        'eye_armor_trim_smithing_template',
        'vex_armor_trim_smithing_template',
        'dune_armor_trim_smithing_template',
        'host_armor_trim_smithing_template',
        'tide_armor_trim_smithing_template',
        'wild_armor_trim_smithing_template',
        'ward_armor_trim_smithing_template',
        'coast_armor_trim_smithing_template',
        'spire_armor_trim_smithing_template',
        'snout_armor_trim_smithing_template',
        'shaper_armor_trim_smithing_template',
        'netherite_upgrade_smithing_template',
        'raiser_armor_trim_smithing_template',
        'sentry_armor_trim_smithing_template',
        'silence_armor_trim_smithing_template',
        'wayfinder_armor_trim_smithing_template']);
}


/**
 * Gets a detailed plan for crafting an item considering current inventory
 */
export function getDetailedCraftingPlan(targetItem, count = 1, current_inventory = {}) {
    initializeLoopingItems();
    if (!targetItem || count <= 0 || !getItemId(targetItem)) {
        return "Invalid input. Please provide a valid item name and positive count.";
    }

    if (isBaseItem(targetItem)) {
        const available = current_inventory[targetItem] || 0;
        if (available >= count) return "You have all required items already in your inventory!";
        return `${targetItem} is a base item, you need to find ${count - available} more in the world`;
    }

    const inventory = { ...current_inventory };
    const leftovers = {};
    const plan = craftItem(targetItem, count, inventory, leftovers);
    return formatPlan(targetItem, plan);
}

function isBaseItem(item) {
    return loopingItems.has(item) || getItemCraftingRecipes(item) === null;
}

function craftItem(item, count, inventory, leftovers, crafted = { required: {}, steps: [], leftovers: {} }, path = []) {
    if (path.includes(item)) throw new Error(`[fix86] recipe cycle: ${[...path, item].join(' -> ')}`);
    // Check available inventory and leftovers first
    const availableInv = inventory[item] || 0;
    const availableLeft = leftovers[item] || 0;
    const totalAvailable = availableInv + availableLeft;

    if (totalAvailable >= count) {
        // Use leftovers first, then inventory
        const useFromLeft = Math.min(availableLeft, count);
        leftovers[item] = availableLeft - useFromLeft;
        
        const remainingNeeded = count - useFromLeft;
        if (remainingNeeded > 0) {
            inventory[item] = availableInv - remainingNeeded;
        }
        return crafted;
    }

    // Use whatever is available
    const stillNeeded = count - totalAvailable;
    if (availableLeft > 0) leftovers[item] = 0;
    if (availableInv > 0) inventory[item] = 0;

    if (isBaseItem(item)) {
        crafted.required[item] = (crafted.required[item] || 0) + stillNeeded;
        return crafted;
    }

    const recipe = getItemCraftingRecipes(item)?.[0];
    if (!recipe) {
        crafted.required[item] = stillNeeded;
        return crafted;
    }

    const [ingredients, result] = recipe;
    const craftedPerRecipe = result.craftedCount;
    const batchCount = Math.ceil(stillNeeded / craftedPerRecipe);
    const totalProduced = batchCount * craftedPerRecipe;

    // Add excess to leftovers
    if (totalProduced > stillNeeded) {
        leftovers[item] = (leftovers[item] || 0) + (totalProduced - stillNeeded);
    }

    // Process each ingredient
    for (const [ingredientName, ingredientCount] of Object.entries(ingredients)) {
        const totalIngredientNeeded = ingredientCount * batchCount;
        craftItem(ingredientName, totalIngredientNeeded, inventory, leftovers, crafted, [...path, item]);
    }

    // Add crafting step
    const stepIngredients = Object.entries(ingredients)
        .map(([name, amount]) => `${amount * batchCount} ${name}`)
        .join(' + ');
    crafted.steps.push(`Craft ${stepIngredients} -> ${totalProduced} ${item}`);

    return crafted;
}

function formatPlan(targetItem, { required, steps, leftovers }) {
    const lines = [];

    if (Object.keys(required).length > 0) {
        lines.push('You are missing the following items:');
        Object.entries(required).forEach(([item, count]) => 
            lines.push(`- ${count} ${item}`));
        lines.push('\nOnce you have these items, here\'s your crafting plan:');
    } else {
        lines.push('You have all items required to craft this item!');
        lines.push('Here\'s your crafting plan:');
    }

    lines.push('');
    lines.push(...steps);

    if (Object.keys(required).some(item => item.includes('oak')) && !targetItem.includes('oak')) {
        lines.push('Note: Any varient of wood can be used for this recipe.');
    }

    if (Object.keys(leftovers).length > 0) {
        lines.push('\nYou will have leftover:');
        Object.entries(leftovers).forEach(([item, count]) => 
            lines.push(`- ${count} ${item}`));
    }

    return lines.join('\n');
}
