// Loader hook for test/fix271-nether-portal-blocker.test.js: fake skills so
// buildNetherPortal can be driven with a fake bot. goToPosition teleports;
// placeBlock writes the named block unless the test marks the cell as failing
// until the bot stands at y >= failUntilY.
export function resolve(specifier, context, nextResolve) {
    return nextResolve(specifier, context);
}
const SOURCE = `
import Vec3 from 'vec3';

export const __places = [];
export const __stands = [];

export async function goToPosition(bot, x, y, z) {
    __stands.push({ x, y, z });
    if (bot && bot.__failStand) return false;
    if (bot && bot.entity && bot.entity.position) {
        bot.entity.position = new Vec3(x, y, z);
    }
    return true;
}

export async function goToGoal(bot, goal) {
    if (bot && bot.entity && bot.entity.position && goal) {
        bot.entity.position = new Vec3(goal.x ?? bot.entity.position.x, bot.entity.position.y, goal.z ?? bot.entity.position.z);
    }
    return true;
}

export async function breakBlockAt() { return true; }

export async function placeBlock(bot, name, x, y, z) {
    __places.push({ name, x, y, z, standY: bot.entity.position.y });
    const key = x + ',' + y + ',' + z;
    const blocked = bot.__failPlace && bot.__failPlace.has(key) && bot.entity.position.y < (bot.__failUntilY ?? Infinity);
    if (blocked) {
        bot.output = (bot.output || '') + 'FAILED: placeBlock returned but ' + name + ' not at (' + key + ') (found air; face 0,1,0)\\n';
        return false;
    }
    if (bot.__world) bot.__world.set(key, name);
    bot.output = (bot.output || '') + 'Placed ' + name + ' at (' + key + ').\\n';
    return true;
}

const noop = async () => false;
export const attackNearest = noop, avoidEnemies = noop, attackEntity = noop,
    collectBlock = noop, consume = noop, craftRecipe = noop, digDown = noop, discard = noop,
    equip = noop, pickupNearbyItems = noop, putInChest = noop, shelterNow = noop,
    smeltItem = noop, travelTo = noop, goToSurface = noop;
`;
export function load(url, context, nextLoad) {
    if (url.endsWith('agent/library/skills.js')) {
        return { format: 'module', source: SOURCE, shortCircuit: true };
    }
    return nextLoad(url, context);
}
