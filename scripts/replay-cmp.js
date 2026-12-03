'use strict';
// replay-cmp.js - runs as the unprivileged test user. Replays every recent cloud-test game (its ledger records) through
// epoch-sync twice - before (A = main at the tested base) and after the series (B) - and compares what settles:
// which match keys get processed and every account's resulting numbers, plus "watch" log lines that only B prints.
//   node replay-cmp.js <replay dir: tool/ in/<run>/> <esA> <esB> <out.json> [--cron-env=K=V[,K=V]] [--cron-env-a=...] [--cron-env-b=...] [--cron-env-allow=K[,K]]
// A settlement difference is a "change" (the gate holds it for the maintainer: honest games must keep settling the same);
// only-new watch lines are "notes" for the reviewer.
// O1158 (2026-12-01): rule switches for the cron of both sides (--cron-env), of one side only (--cron-env-a / -b; e.g. the
//   same series with a new switch off in A and on in B), and switches outside the tool's whitelist (--cron-env-allow) -- all
//   handed to cron-replay.js, which refuses the variables the replay sets itself. The switches used land in out.json (env).
//   What settles is compared by value (canon: object keys sorted), not by the JSON text: the same numbers written in another
//   board order are the same settlement (2 of 38 games came out "changed" on key order alone).
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const ARGS = process.argv.slice(2);
const [dir, esA, esB, outFile] = ARGS.filter((a) => !a.startsWith('--'));
const flag = (k) => { const a = ARGS.find((x) => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : ''; };
const envOf = (side) => [flag('cron-env'), flag('cron-env-' + side)].filter(Boolean).join(',');
const ENV = { a: envOf('a'), b: envOf('b'), allow: flag('cron-env-allow') };
const TOOL = path.join(dir, 'tool', 'cron-replay.js');
const WATCH = /not counted|start-split|roster contest|hold|held|wrote seat|suspect|inconsistent [1-9]|disagree/i;

function replay(cron, run, tag) {
  const out = path.join(dir, 'out', tag, run);
  const preset = run.split('-').slice(2).join('-');
  const extra = [ENV[tag.toLowerCase()] ? '--cron-env=' + ENV[tag.toLowerCase()] : '', ENV.allow ? '--cron-env-allow=' + ENV.allow : ''].filter(Boolean);
  cp.spawnSync(process.execPath, [TOOL, '--cron=' + cron, '--in=' + path.join(dir, 'in', run), '--out=' + out, '--preset=' + preset].concat(extra), { encoding: 'utf8', timeout: 600000 });
  try { return JSON.parse(fs.readFileSync(path.join(out, 'replay-result.json'), 'utf8')); } catch (e) { return null; }
}
// a value as text with every object's keys sorted (arrays keep their order) -- equal values, equal text
const canon = (x) => (Array.isArray(x) ? '[' + x.map(canon).join(',') + ']'
  : (x && typeof x === 'object' ? '{' + Object.keys(x).sort().map((k) => JSON.stringify(k) + ':' + canon(x[k])).join(',') + '}' : JSON.stringify(x === undefined ? null : x)));
const norm = (j) => j && canon({ v: j.verdict, keys: (j.keys || []).map((k) => k.key + ':' + k.processed).sort(), acc: (j.accounts || []).map(canon).sort(), problems: j.problems });
// Durations are blanked too (2026-10-13, B020 rehearsal): the replay clock was "tick time + real time spent inside the cron
// process", and the absent-seat grace is exactly one tick long, so whether a tick printed "grace 0s left, deferred" or had
// already settled depended on milliseconds of run time, not on the series. O1158 (2026-12-01) fixed the clock (every tick's
// "now" is the tick time); the blanking stays so a duration alone still makes no note.
const watchNorm = (l) => l.replace(/\d{6,}_\d+_\d+/g, 'KEY').replace(/\b\d+(?:\.\d+)?(ms|s|min|h)\b/g, 'N$1');
const watchLines = (j) => { const s = new Set(); if (j) for (const t of j.ticks || []) for (const l of t.lines || []) if (WATCH.test(l)) s.add(watchNorm(l)); return [...s]; };

const res = { runs: 0, same: 0, changes: [], notes: [], noResult: [], env: ENV };
for (const run of fs.readdirSync(path.join(dir, 'in')).sort()) {
  res.runs++;
  const a = replay(esA, run, 'A'), b = replay(esB, run, 'B');
  if (!a && !b) { res.noResult.push(run); continue; }
  const wa = watchLines(a), newW = watchLines(b).filter((l) => !wa.includes(l));
  if (norm(a) !== norm(b)) {
    const d = { run, a: a ? a.verdict + ' ' + a.reason : 'no result', b: b ? b.verdict + ' ' + b.reason : 'no result' };
    if (a && b) {
      const ka = (a.keys || []).map((k) => k.key + ':' + k.processed), kb = (b.keys || []).map((k) => k.key + ':' + k.processed);
      if (ka.join() !== kb.join()) d.keys = [ka, kb];
      const am = new Map((a.accounts || []).map((x) => [x.sid, canon(x)])), bm = new Map((b.accounts || []).map((x) => [x.sid, canon(x)]));
      d.accounts = [...new Set([...am.keys(), ...bm.keys()])].filter((k) => am.get(k) !== bm.get(k)).map((k) => [am.get(k) || '-', bm.get(k) || '-']);
    }
    res.changes.push(d);
  } else res.same++;
  if (newW.length) res.notes.push({ run, lines: newW.slice(0, 10) });
}
fs.writeFileSync(outFile, JSON.stringify(res, null, 2));
console.log('replay: ' + res.runs + ' run(s), ' + res.same + ' same, ' + res.changes.length + ' changed, ' + res.notes.length + ' with new watch lines, ' + res.noResult.length + ' without result');
