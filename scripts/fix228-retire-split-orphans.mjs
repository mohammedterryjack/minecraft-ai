#!/usr/bin/env node
// fix228 one-off: retire split sub-skills that nothing calls (demoted: true, kept on disk; no .js file is touched).
// A split sub-skill (task "split sp<id>", voyager._split) exists only to be called by the skill it was split from. fix226 retires
// them on rollback from now on; this applies the same rule to the ones left before fix226.
//   node retire_split_orphans.mjs [skillsDir]            dry run: counts + list, writes nothing
//   node retire_split_orphans.mjs [skillsDir] --apply    back up skillsDir to ~/MinecraftBot/backups/icefox2000-skills-<stamp>, then rewrite index.json
// --apply refuses to run while launchd job com.mo.icefox has a PID: the running bot keeps the library in memory and its next
// _flushSkills would overwrite index.json (and the edit would be lost or interleaved).
import { readFileSync, writeFileSync, renameSync, cpSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const dir = resolve(args.find(a => !a.startsWith('--')) || join(process.env.HOME, 'MinecraftBot/mindcraft/bots/icefox2000/skills'));
const indexFile = join(dir, 'index.json');
if (!existsSync(indexFile)) throw new Error(`no index.json in ${dir}`);
const skills = JSON.parse(readFileSync(indexFile, 'utf8'));
if (!Array.isArray(skills)) throw new Error(`${indexFile} is not an array`);

const isSplitSub = s => typeof s.task === 'string' && /^split sp\d+$/.test(s.task);
const live = s => !s.demoted && !s.mergedInto;
const depsOf = s => [...(Array.isArray(s.deps) ? s.deps : []), ...(s.candidate && Array.isArray(s.candidate.deps) ? s.candidate.deps : [])];
const byName = new Map(skills.map(s => [s.name, s]));

// Reachable = every skill a live non-split skill calls, transitively (deps and candidate deps). A sub called only by another
// orphaned sub is not reachable, so chains of orphans retire together.
const reachable = new Set();
const stack = skills.filter(s => live(s) && !isSplitSub(s)).map(s => s.name);
while (stack.length) {
    const n = stack.pop(); const s = byName.get(n);
    if (!s) continue;
    for (const d of depsOf(s)) if (!reachable.has(d)) { reachable.add(d); stack.push(d); }
}
const liveSubs = skills.filter(s => live(s) && isSplitSub(s));
const orphans = liveSubs.filter(s => !reachable.has(s.name));
// A sub that has succeeded on a real task of its own (stats.tasks records the task of each success) has shown standalone use:
// it is reported and kept, not retired.
const standalone = orphans.filter(s => Array.isArray(s.stats?.tasks) && s.stats.tasks.some(t => typeof t === 'string' && !/^split sp\d+$/.test(t)));
const retire = orphans.filter(s => !standalone.includes(s));

console.log(`index: ${indexFile}`);
console.log(`skills ${skills.length}; live ${skills.filter(live).length}; live split sub-skills ${liveSubs.length}`);
console.log(`live split sub-skills no live skill calls (transitively): ${orphans.length}`);
console.log(`  kept, succeeded on a task of their own: ${standalone.length}${standalone.length ? ` (${standalone.map(s => `${s.name}[${s.stats.tasks.slice(-1)[0]}]`).join(', ')})` : ''}`);
console.log(`  to retire: ${retire.length}`);
for (const s of retire) console.log(`    ${s.name}  ${s.task}  saved ${s.saved}  stats ${s.stats?.success ?? 0}/${(s.stats?.success ?? 0) + (s.stats?.fail ?? 0)}`);

if (!apply) { console.log('DRY RUN: nothing written (pass --apply with icefox stopped)'); process.exit(0); }

let pid = null;
try { const out = execFileSync('launchctl', ['list', 'com.mo.icefox'], { encoding: 'utf8' }); const m = out.match(/"PID"\s*=\s*(\d+)/); pid = m ? Number(m[1]) : null; }
catch { pid = null; }
if (pid !== null) { console.error(`REFUSED: com.mo.icefox is running (pid ${pid}); stop it first, or the bot's next save overwrites this edit`); process.exit(2); }

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backup = join(process.env.HOME, 'MinecraftBot/backups', `icefox2000-skills-${stamp}`);   // outside the repo checkout
cpSync(dir, backup, { recursive: true });
console.log(`backup: ${backup}`);
const at = new Date().toISOString();
for (const s of retire) { s.demoted = true; s.retired = { at, by: 'fix228 one-off: split sub-skill no live skill calls' }; }
const tmp = `${indexFile}.tmp-fix228`;
writeFileSync(tmp, JSON.stringify(skills, null, 2));
renameSync(tmp, indexFile);
console.log(`APPLIED: ${retire.length} split sub-skill(s) marked demoted (files kept). Restore with: cp ${backup}/index.json ${indexFile}`);
