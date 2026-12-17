import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'design-examples.mjs');

function png(width) {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'ascii'); b.writeUInt32BE(width, 16); b.writeUInt32BE(100, 20);
  return b;
}

const KINDS = ['modal', 'settings', 'table-list', 'dashboard-chart', 'card-tile'];

function fixture({ n = 30, skip } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'design-ex-'));
  const index = [];
  for (let i = 0; i < n; i++) {
    const id = `2026-12-${String((i % 27) + 1).padStart(2, '0')}-ex${i}`;
    const label = { label: i % 2 ? 'reject' : 'accept', words: `words ${i}`, kind: KINDS[i % KINDS.length], date: id.slice(0, 10), platform: i % 10 === 0 ? 'ios' : 'web', source: 'test', screen: `screen ${i}`, round: 1 };
    fs.mkdirSync(path.join(dir, id));
    fs.writeFileSync(path.join(dir, id, 'label.json'), JSON.stringify(label));
    fs.writeFileSync(path.join(dir, id, 'shot-1280.png'), png(1280));
    index.push({ id, ...label, shots: ['shot-1280.png'] });
  }
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index));
  if (skip) skip(dir);
  return dir;
}

const run = (dir, ...args) => spawnSync('node', [script, ...args], { env: { ...process.env, DESIGN_EXAMPLES_DIR: dir }, encoding: 'utf8' });

test('--verify passes on a good set', () => {
  const r = run(fixture(), '--verify');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /OK: 30 examples \(15 accept, 15 reject\)/);
});

test('--verify fails with too few examples', () => {
  const r = run(fixture({ n: 10 }), '--verify');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /only 10 examples/);
});

test('--verify fails when one label is under 8', () => {
  const dir = fixture();
  for (const e of fs.readdirSync(dir)) {
    const p = path.join(dir, e, 'label.json');
    if (fs.existsSync(p)) { const l = JSON.parse(fs.readFileSync(p)); l.label = 'accept'; fs.writeFileSync(p, JSON.stringify(l)); }
  }
  const r = run(dir, '--verify');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /only 0 reject examples/);
});

test('--verify fails on a missing shot and an invalid label', () => {
  const dir = fixture();
  fs.rmSync(path.join(dir, '2026-12-01-ex0', 'shot-1280.png'));
  const p = path.join(dir, '2026-12-02-ex1', 'label.json');
  const l = JSON.parse(fs.readFileSync(p)); l.kind = 'bogus'; delete l.words; fs.writeFileSync(p, JSON.stringify(l));
  const r = run(dir, '--verify');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /ex0: no shot-\*\.png/);
  assert.match(r.stderr, /ex1: kind must be/);
  assert.match(r.stderr, /ex1: words must be/);
});

test('--kind returns same kind first, balanced, newest first, honours exclude and platform', () => {
  const dir = fixture();
  const out = JSON.parse(run(dir, '--kind', 'modal', '--n', '8').stdout);
  assert.equal(out.length, 8);
  assert.equal(out.filter((e) => e.label === 'accept').length, 4);
  assert.equal(out.filter((e) => e.label === 'reject').length, 4);
  const firstOther = out.findIndex((e) => e.kind !== 'modal');
  assert.ok(out.slice(0, firstOther).every((e) => e.kind === 'modal'));
  assert.ok(out.slice(firstOther).every((e) => e.kind !== 'modal'));
  const sameKind = out.filter((e) => e.kind === 'modal');
  assert.deepEqual(sameKind.map((e) => e.date), [...sameKind.map((e) => e.date)].sort().reverse());
  assert.ok(path.isAbsolute(out[0].shots[0]) && fs.existsSync(out[0].shots[0]));
  const ex = JSON.parse(run(dir, '--kind', 'modal', '--n', '8', '--exclude', out[0].id).stdout);
  assert.ok(!ex.some((e) => e.id === out[0].id));
  const ios = JSON.parse(run(dir, '--kind', 'modal', '--n', '8', '--platform', 'ios').stdout);
  assert.ok(ios.length > 0 && ios.every((e) => e.platform === 'ios'));
});

test('--kind fills from the other label when one runs short', () => {
  const dir = fixture();
  const out = JSON.parse(run(dir, '--kind', 'modal', '--n', '30').stdout);
  assert.equal(out.length, 30);
});

test('add creates a folder, copies shots by width and updates index.json', () => {
  const dir = fixture();
  const wide = path.join(dir, 'in-wide.png'); const narrow = path.join(dir, 'in-narrow.png');
  fs.writeFileSync(wide, png(2560)); fs.writeFileSync(narrow, png(780));
  const r = run(dir, 'add', '--label', 'reject', '--words', 'this is awful', '--kind', 'modal', '--platform', 'web', '--screen', 'Test modal', '--date', '2027-01-05', '--round', '2', '--shots', wide, narrow);
  assert.equal(r.status, 0, r.stderr);
  const id = r.stdout.trim();
  assert.equal(id, '2027-01-05-test-modal-reject');
  assert.deepEqual(fs.readdirSync(path.join(dir, id)).sort(), ['label.json', 'shot-1280.png', 'shot-390.png']);
  const label = JSON.parse(fs.readFileSync(path.join(dir, id, 'label.json')));
  assert.equal(label.round, 2);
  const index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json')));
  assert.equal(index.length, 31);
  assert.equal(index[0].id, id);
  assert.equal(run(dir, '--verify').status, 0);
});

test('add rejects bad input and leaves nothing behind', () => {
  const dir = fixture();
  const r = run(dir, 'add', '--label', 'maybe', '--words', 'x', '--kind', 'modal', '--platform', 'web', '--screen', 's', '--shots', path.join(dir, 'nope.png'));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /invalid label/);
  assert.equal(fs.readdirSync(dir).length, 31);
});
