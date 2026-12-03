// fix225: "Obtain/Get N <item>" routes to the generic obtainItem skill only with learned evidence that it produces the item,
// the same rule fix100 applies before rerouting a failed craft to it. Live index (3 Dec 2026): obtainItem 0 success / 115 fail,
// effects []; "Obtain 1 egg" was routed to it on the verb alone and failed (+0 egg).
import { describe, it, before } from 'node:test';
import assert from 'node:assert';

let Voyager;
before(async () => { const mod = await import('../src/agent/voyager.js'); Voyager = mod.Voyager; mod._setVersionForTest('1.21.4'); });

function routeVoyager(obtainEffects, confirmed = []) {
    const v = Object.create(Voyager.prototype);
    v.skills = [{ name: 'obtainItem', effects: obtainEffects, demoted: false, deps: [], code: 'async function obtainItem(bot, item, count) { return false; }' }];
    v.npGraph = { confirmedProduces: name => (name === 'obtainItem' ? confirmed : []) };
    return v;
}

describe('fix225: obtain verb route needs learned evidence', () => {
    it('no learned produces (the live obtainItem): "Obtain 1 egg" is not routed to obtainItem', () => {
        assert.strictEqual(routeVoyager([])._structuredReplay('Obtain 1 egg'), null);
    });
    it('effects that do not include the item: not routed', () => {
        assert.strictEqual(routeVoyager(['iron_ingot'])._structuredReplay('Obtain 1 egg'), null);
    });
    it('measured effects include the item: routed with the item and count', () => {
        assert.deepStrictEqual(routeVoyager(['iron_ingot'])._structuredReplay('Obtain 2 iron_ingot'),
            { name: 'obtainItem', call: 'await obtainItem(bot, "iron_ingot", 2);' });
    });
    it('confirmed produces (NeedsProducesGraph) count as evidence too', () => {
        assert.strictEqual(routeVoyager([], ['egg'])._structuredReplay('Get 1 egg').name, 'obtainItem');
    });
});
