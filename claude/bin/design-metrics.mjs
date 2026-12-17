#!/usr/bin/env node
// First-round reject share from the design example set (examples whose label.json has "round": 1).
// Usage: design-metrics.mjs [--baseline 0.66] [--target 0.33] [--since YYYY-MM-DD]
// DESIGN_EXAMPLES_DIR overrides the default ~/sideshift-design-refs/examples.
import { realpathSync } from 'node:fs';
import { scan } from './design-examples.mjs';

// The seeded examples (dated before LAUNCH) over-represent accepts, so tracking counts only
// reactions recorded from launch on. Pass since = '0000' to count everything.
export const LAUNCH = '2026-12-18';

export function firstRoundStats(dir, since = LAUNCH) {
  const rows = scan(dir).filter((i) => i.label && i.label.round === 1 && i.label.date >= since && ['accept', 'reject'].includes(i.label.label));
  const bucket = () => ({ accept: 0, reject: 0 });
  const overall = bucket(); const months = {};
  for (const r of rows) {
    const m = r.label.date.slice(0, 7);
    months[m] ??= bucket();
    months[m][r.label.label]++; overall[r.label.label]++;
  }
  const share = (b) => (b.accept + b.reject ? b.reject / (b.accept + b.reject) : null);
  return { overall: { ...overall, share: share(overall) }, months: Object.fromEntries(Object.keys(months).sort().map((m) => [m, { ...months[m], share: share(months[m]) }])) };
}

const pct = (x) => (x === null ? 'n/a' : `${Math.round(x * 100)}%`);

function main() {
  const argv = process.argv.slice(2);
  const get = (f) => { const i = argv.indexOf(f); return i >= 0 ? Number(argv[i + 1]) : undefined; };
  const baseline = get('--baseline'); const target = get('--target') ?? 0.33;
  const sinceIdx = argv.indexOf('--since');
  const since = sinceIdx >= 0 ? argv[sinceIdx + 1] : LAUNCH;
  const s = firstRoundStats(undefined, since);
  console.log(`Counting first-round reactions from ${since}.`);
  console.log(`First-round reject share, all months: ${pct(s.overall.share)} (${s.overall.reject} reject / ${s.overall.accept + s.overall.reject})`);
  for (const [m, b] of Object.entries(s.months)) console.log(`  ${m}: ${pct(b.share)} (${b.reject} reject / ${b.accept + b.reject})`);
  if (baseline !== undefined) {
    console.log(`\n${'baseline'.padEnd(10)}${'target'.padEnd(10)}current`);
    console.log(`${pct(baseline).padEnd(10)}${pct(target).padEnd(10)}${pct(s.overall.share)}`);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === new URL(import.meta.url).pathname) main();
