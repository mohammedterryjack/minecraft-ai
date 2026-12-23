// Loader hook for test/fix267-relocate-straight-line.test.js: replaces the real skills module with a
// lightweight mock so actRelocate / exploreHop / buildNetherPortal can be unit-tested with a fake bot.
// goToGoal becomes a recorded teleport (goals observed via skillsMock.__goals); everything else is a no-op.
export function resolve(specifier, context, nextResolve) {
    return nextResolve(specifier, context);
}
const SOURCE = `
import Vec3 from 'vec3';

export const __goals = [];

export async function goToGoal(bot, goal) {
    __goals.push({ x: goal.x, z: goal.z });
    if (bot && bot.__failNavigate) return false;
    if (bot && bot.entity && bot.entity.position) {
        bot.entity.position = new Vec3(goal.x, bot.entity.position.y, goal.z);
    }
    return true;
}

export async function goToSurface(bot) {
    if (bot && bot.entity && bot.entity.position) bot.entity.position = new Vec3(bot.entity.position.x, 64, bot.entity.position.z);
    return true;
}

const noop = async () => false;
export const attackNearest = noop, avoidEnemies = noop, attackEntity = noop, breakBlockAt = noop,
    collectBlock = noop, consume = noop, craftRecipe = noop, digDown = noop, discard = noop,
    equip = noop, goToPosition = noop, pickupNearbyItems = noop, placeBlock = noop,
    putInChest = noop, shelterNow = noop, smeltItem = noop, travelTo = noop;
`;
export function load(url, context, nextLoad) {
    if (url.endsWith('agent/library/skills.js')) {
        return { format: 'module', source: SOURCE, shortCircuit: true };
    }
    return nextLoad(url, context);
}
