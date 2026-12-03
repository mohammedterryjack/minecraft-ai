import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Harness } from '../src/harness/harness.js';
import { noteBotApiDuration, _clearBotApiDurationStoreForTest } from '../src/utils/bot_api_timing.js';

test('harness boot attaches the bot-api / call / movement stores (live crash 3 Dec 21:29: "duration store is not attached")', () => {
    _clearBotApiDurationStoreForTest();
    const cwd = process.cwd();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hboot-'));
    process.chdir(dir);
    try {
        const h = new Harness({ name: 'bootbot', fatal: () => {} });
        assert.doesNotThrow(() => noteBotApiDuration('findBlock', 5));
        assert.ok(h.mem.data.botApiDurations && typeof h.mem.data.botApiDurations === 'object');
    } finally { process.chdir(cwd); }
});
