# fix244: collect mines a column bottom-up so drops land on the floor (3 Dec 2026)

collectLogs (learned) -> mineBlocks -> seeded collectBlock. Live failures today: "+0 spruce_log" with the logs dug.
Trace 20:0x GMT: bot at y 75, `goToPosition(-14,77,29,4)` then dig, `goToPosition(-14,78,29,4)` then dig,
`pickupNearbyItems -> goToGoal(item@-13.5,77,29.3) STALLED`. The seeded collectBlock took the nearest block (by
distance from the bot), which in a trunk is the log at eye level or above, not the lowest. A broken block's drop falls
onto the block below it, i.e. onto the next log of the trunk, out of pickup reach; the run broke logs and gained none.

Change (seeded collectBlock, rehealed into the library on boot): after choosing the nearest matching block, walk down
its column while the block below is the same kind (and not excluded) and mine that lowest one first. Its drop lands on
the floor the bot stands on; the next one then falls to the floor too. Applies to any stacked kind (logs, sand, ...).
Tests: test/fix244-collect-bottom-first.test.js (spruce/oak/birch log, sand columns 4/4, digs bottom-up; without the
fix 1/5 pass). Other collectLogs failures seen today (pillar-up refused, path stopped) are navigation, not this.
