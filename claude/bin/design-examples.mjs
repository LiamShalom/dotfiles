#!/usr/bin/env node
// Labelled UI examples (real screenshots + the operator's first reaction) for the design critic.
// Usage:
//   design-examples.mjs --verify
//   design-examples.mjs --kind <kind> [--n 8] [--exclude <id>] [--platform web|ios]
//   design-examples.mjs add --label accept|reject --words "..." --kind <kind> --platform web|ios
//                           --screen "..." --shots <png...> [--date YYYY-MM-DD] [--round N] [--source "..."]
// DESIGN_EXAMPLES_DIR overrides the default ~/sideshift-design-refs/examples.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const KINDS = ['modal', 'settings', 'table-list', 'dashboard-chart', 'form-wizard-step', 'card-tile', 'picker-filter', 'navigation', 'onboarding', 'empty-loading', 'detail-page', 'other'];
export const LABELS = ['accept', 'reject'];
export const PLATFORMS = ['web', 'ios'];
const MIN_TOTAL = 25;
const MIN_PER_LABEL = 8;

export const examplesDir = () => process.env.DESIGN_EXAMPLES_DIR || path.join(os.homedir(), 'sideshift-design-refs', 'examples');

export function validateLabel(l) {
  const errs = [];
  if (!l || typeof l !== 'object') return ['label.json is not an object'];
  if (!LABELS.includes(l.label)) errs.push(`label must be one of ${LABELS.join('|')}`);
  if (typeof l.words !== 'string' || !l.words.trim()) errs.push('words must be a non-empty string');
  if (!KINDS.includes(l.kind)) errs.push(`kind must be one of ${KINDS.join(', ')}`);
  if (typeof l.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(l.date)) errs.push('date must be YYYY-MM-DD');
  if (!PLATFORMS.includes(l.platform)) errs.push(`platform must be one of ${PLATFORMS.join('|')}`);
  if (typeof l.source !== 'string' || !l.source.trim()) errs.push('source must be a non-empty string');
  if (typeof l.screen !== 'string' || !l.screen.trim()) errs.push('screen must be a non-empty string');
  if (!Number.isInteger(l.round) || l.round < 1) errs.push('round must be an integer >= 1');
  return errs;
}

const shotsOf = (dir) => fs.readdirSync(dir).filter((f) => /^shot-.*\.png$/.test(f)).sort();

// Every example folder on disk, with its parsed label.json (or a parse error).
export function scan(dir = examplesDir()) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => {
    const folder = path.join(dir, d.name);
    const lp = path.join(folder, 'label.json');
    let label = null; let error = null;
    if (!fs.existsSync(lp)) error = 'missing label.json';
    else { try { label = JSON.parse(fs.readFileSync(lp, 'utf8')); } catch (e) { error = `label.json is not valid JSON: ${e.message}`; } }
    return { id: d.name, folder, label, error, shots: shotsOf(folder) };
  }).sort((a, b) => a.id.localeCompare(b.id));
}

export function readIndex(dir = examplesDir()) {
  const p = path.join(dir, 'index.json');
  if (!fs.existsSync(p)) return [];
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

export function writeIndex(entries, dir = examplesDir()) {
  const sorted = [...entries].sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(sorted, null, 2) + '\n');
}

export function verify(dir = examplesDir()) {
  const problems = [];
  const items = scan(dir);
  const counts = { accept: 0, reject: 0 };
  for (const it of items) {
    if (it.error) { problems.push(`${it.id}: ${it.error}`); continue; }
    for (const e of validateLabel(it.label)) problems.push(`${it.id}: ${e}`);
    if (!it.shots.length) problems.push(`${it.id}: no shot-*.png`);
    if (LABELS.includes(it.label.label)) counts[it.label.label]++;
  }
  let index = [];
  try { index = readIndex(dir); } catch (e) { problems.push(`index.json: ${e.message}`); }
  const ids = new Set(items.map((i) => i.id));
  for (const e of index) {
    if (!ids.has(e.id)) problems.push(`index.json lists ${e.id} but its folder is missing`);
    else for (const s of e.shots || []) if (!fs.existsSync(path.join(dir, e.id, s))) problems.push(`${e.id}: indexed shot ${s} does not exist`);
  }
  const indexed = new Set(index.map((e) => e.id));
  for (const id of ids) if (!indexed.has(id)) problems.push(`${id}: folder is not listed in index.json`);
  if (items.length < MIN_TOTAL) problems.push(`only ${items.length} examples, need at least ${MIN_TOTAL}`);
  for (const l of LABELS) if (counts[l] < MIN_PER_LABEL) problems.push(`only ${counts[l]} ${l} examples, need at least ${MIN_PER_LABEL}`);
  return { ok: problems.length === 0, total: items.length, counts, problems };
}

export function select({ kind, n = 8, exclude, platform }, dir = examplesDir()) {
  let pool = scan(dir).filter((i) => !i.error && validateLabel(i.label).length === 0 && i.shots.length);
  if (exclude) pool = pool.filter((i) => i.id !== exclude);
  if (platform) pool = pool.filter((i) => i.label.platform === platform);
  const rank = (i) => (i.label.kind === kind ? 0 : 1);
  pool.sort((a, b) => rank(a) - rank(b) || b.label.date.localeCompare(a.label.date) || a.id.localeCompare(b.id));
  const by = { accept: pool.filter((i) => i.label.label === 'accept'), reject: pool.filter((i) => i.label.label === 'reject') };
  const want = { accept: Math.ceil(n / 2), reject: Math.floor(n / 2) };
  const take = { accept: Math.min(want.accept, by.accept.length), reject: Math.min(want.reject, by.reject.length) };
  // One side ran short: fill from the other.
  let missing = n - take.accept - take.reject;
  for (const l of ['accept', 'reject']) {
    const extra = Math.min(missing, by[l].length - take[l]);
    take[l] += extra; missing -= extra;
  }
  const chosen = [...by.accept.slice(0, take.accept), ...by.reject.slice(0, take.reject)];
  chosen.sort((a, b) => rank(a) - rank(b) || b.label.date.localeCompare(a.label.date) || a.id.localeCompare(b.id));
  return chosen.map((i) => ({ id: i.id, folder: i.folder, ...i.label, shots: i.shots.map((s) => path.join(i.folder, s)) }));
}

// Width from the PNG IHDR chunk, so `add` needs no image library.
export function pngWidth(file) {
  const b = fs.readFileSync(file);
  if (b.length < 24 || b.toString('ascii', 1, 4) !== 'PNG') throw new Error(`${file} is not a PNG`);
  return b.readUInt32BE(16);
}

const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'example';

export function add(opts, dir = examplesDir()) {
  const shots = opts.shots || [];
  if (!shots.length) throw new Error('add needs --shots <png...>');
  const today = new Date().toISOString().slice(0, 10);
  const label = {
    label: opts.label, words: opts.words, kind: opts.kind, date: opts.date || today, platform: opts.platform,
    source: opts.source || 'added by agent after operator reaction', screen: opts.screen, round: opts.round ? Number(opts.round) : 1,
  };
  const errs = validateLabel(label);
  if (errs.length) throw new Error(`invalid label: ${errs.join('; ')}`);
  for (const s of shots) if (!fs.existsSync(s)) throw new Error(`shot not found: ${s}`);
  fs.mkdirSync(dir, { recursive: true });
  const base = `${label.date}-${slugify(label.screen)}-${label.label}`;
  let id = base; for (let n = 2; fs.existsSync(path.join(dir, id)); n++) id = `${base}-${n}`;
  const folder = path.join(dir, id);
  fs.mkdirSync(folder);
  const names = []; let d = 0; let m = 0;
  for (const s of shots) {
    const wide = label.platform === 'web' && pngWidth(s) >= 1000;
    const k = wide ? d++ : m++;
    const name = wide ? (k ? `shot-1280-${k + 1}.png` : 'shot-1280.png') : (k ? `shot-390-${k + 1}.png` : 'shot-390.png');
    fs.copyFileSync(s, path.join(folder, name)); names.push(name);
  }
  fs.writeFileSync(path.join(folder, 'label.json'), JSON.stringify(label, null, 2) + '\n');
  writeIndex([...readIndex(dir), { id, ...label, shots: names }], dir);
  return id;
}

function parseArgs(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--shots') { o.shots = []; while (argv[i + 1] && !argv[i + 1].startsWith('--')) o.shots.push(argv[++i]); }
    else if (a === '--verify') o.verify = true;
    else if (a.startsWith('--')) o[a.slice(2)] = argv[++i];
    else o._.push(a);
  }
  return o;
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  try {
    if (o.verify) {
      const r = verify();
      if (!r.ok) { console.error(`FAIL: ${r.problems.length} problem(s)\n${r.problems.map((p) => `  - ${p}`).join('\n')}`); process.exit(1); }
      console.log(`OK: ${r.total} examples (${r.counts.accept} accept, ${r.counts.reject} reject)`);
    } else if (o._[0] === 'add') {
      console.log(add(o));
    } else if (o.kind) {
      if (!KINDS.includes(o.kind)) throw new Error(`unknown kind ${o.kind}; use one of ${KINDS.join(', ')}`);
      if (o.platform && !PLATFORMS.includes(o.platform)) throw new Error('platform must be web or ios');
      console.log(JSON.stringify(select({ kind: o.kind, n: o.n ? Number(o.n) : 8, exclude: o.exclude, platform: o.platform }), null, 2));
    } else {
      throw new Error('usage: --verify | --kind <kind> [--n 8] [--exclude id] [--platform web|ios] | add --label ... --shots ...');
    }
  } catch (e) { console.error(`error: ${e.message}`); process.exit(1); }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === new URL(import.meta.url).pathname) main();
