import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'design-metrics.mjs');

function fixture(rows) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'design-metrics-'));
  rows.forEach(([label, date, round], i) => {
    const d = path.join(dir, `ex${i}`); fs.mkdirSync(d);
    fs.writeFileSync(path.join(d, 'label.json'), JSON.stringify({ label, date, round, words: 'w', kind: 'modal', platform: 'web', source: 's', screen: 's' }));
  });
  return dir;
}
const run = (dir, ...args) => spawnSync('node', [script, ...args], { env: { ...process.env, DESIGN_EXAMPLES_DIR: dir }, encoding: 'utf8' });

test('counts only round 1, overall and per month', () => {
  const dir = fixture([
    ['reject', '2026-11-03', 1], ['accept', '2026-11-04', 1], ['accept', '2026-11-05', 1],
    ['reject', '2026-12-01', 1], ['reject', '2026-12-02', 1],
    ['reject', '2026-12-03', 2], ['reject', '2026-12-04', 3],
  ]);
  const r = run(dir, '--since', '2026-01-01');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /all months: 60% \(3 reject \/ 5\)/);
  assert.match(r.stdout, /2026-11: 33% \(1 reject \/ 3\)/);
  assert.match(r.stdout, /2026-12: 100% \(2 reject \/ 2\)/);
});

test('--baseline prints baseline, target and current side by side', () => {
  const dir = fixture([['reject', '2026-12-01', 1], ['accept', '2026-12-02', 1]]);
  const r = run(dir, '--baseline', '0.66', '--since', '2026-01-01');
  assert.match(r.stdout, /baseline\s+target\s+current/);
  assert.match(r.stdout, /66%\s+33%\s+50%/);
});

test('an empty set prints n/a instead of crashing', () => {
  const r = run(fixture([['reject', '2026-12-03', 2]]));
  assert.equal(r.status, 0);
  assert.match(r.stdout, /n\/a/);
});

test('by default counts only reactions from launch on', () => {
  const dir = fixture([['accept', '2026-12-01', 1], ['reject', '2026-12-18', 1], ['accept', '2026-12-19', 1]]);
  const r = run(dir);
  assert.match(r.stdout, /from 2026-12-18/);
  assert.match(r.stdout, /all months: 50% \(1 reject \/ 2\)/);
});
