#!/usr/bin/env node
// Leave-one-out calibration of the design-critic against the operator's labelled examples.
// For each example: run the critic in single mode on its shots (excluding itself from the few-shot set),
// map pass→accept and fail→reject, and compare with his label.
// Usage: design-critic-eval.mjs [--limit N] [--concurrency 3] [--out <file>]
// Prints agreement, a confusion table and the disagreements. Exit 0 always when it ran; 1 on setup errors.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const EXAMPLES = process.env.DESIGN_EXAMPLES_DIR || join(homedir(), 'sideshift-design-refs/examples')

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`)
  return i > -1 ? process.argv[i + 1] : dflt
}

export function score(rows) {
  const done = rows.filter((r) => r.predicted)
  const agree = done.filter((r) => r.predicted === r.label).length
  const cell = (l, p) => done.filter((r) => r.label === l && r.predicted === p).length
  return {
    n: done.length,
    failed: rows.length - done.length,
    agreement: done.length ? agree / done.length : 0,
    confusion: { acceptAsAccept: cell('accept', 'accept'), acceptAsReject: cell('accept', 'reject'), rejectAsReject: cell('reject', 'reject'), rejectAsAccept: cell('reject', 'accept') },
  }
}

// Deterministic test set: half accept, half reject, round-1 reactions first, spread across kinds.
export function balancedSample(examples, n) {
  const pick = (label, k) => {
    const pool = examples.filter((e) => e.label.label === label)
      .sort((a, b) => (a.label.round === 1 ? 0 : 1) - (b.label.round === 1 ? 0 : 1) || a.id.localeCompare(b.id))
    const out = []
    const seenKinds = new Set()
    for (const e of pool) if (out.length < k && !seenKinds.has(e.label.kind)) { out.push(e); seenKinds.add(e.label.kind) }
    for (const e of pool) if (out.length < k && !out.includes(e)) out.push(e)
    return out
  }
  const rejects = pick('reject', Math.floor(n / 2))
  return [...pick('accept', n - rejects.length), ...rejects]
}

function runOne(ex) {
  return new Promise((resolveP) => {
    const shots = readdirSync(ex.dir).filter((f) => /^shot-.*\.png$/.test(f)).map((f) => join(ex.dir, f))
    const child = spawn(process.execPath, [join(HERE, 'design-critic.mjs'), '--single', ...shots, '--screen', ex.label.screen || ex.id, '--kind', ex.label.kind || 'other', '--platform', ex.label.platform || 'web', '--exclude', ex.id], { env: process.env })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    child.on('close', (code) => {
      if (code !== 0) return resolveP({ id: ex.id, label: ex.label.label, error: err.trim().slice(0, 300) })
      try {
        const c = JSON.parse(out.trim().split('\n').pop())
        const verdict = c.directions[0].verdict
        resolveP({ id: ex.id, label: ex.label.label, predicted: verdict === 'pass' ? 'accept' : 'reject', words: ex.label.words, issues: c.directions[0].issues, costUsd: c.costUsd })
      } catch (e) {
        resolveP({ id: ex.id, label: ex.label.label, error: `unparseable: ${e.message}` })
      }
    })
  })
}

async function main() {
  if (!existsSync(join(EXAMPLES, 'index.json'))) { console.error(`no example set at ${EXAMPLES}`); process.exit(1) }
  const ids = readdirSync(EXAMPLES).filter((d) => existsSync(join(EXAMPLES, d, 'label.json'))).sort()
  let examples = ids.map((id) => ({ id, dir: join(EXAMPLES, id), label: JSON.parse(readFileSync(join(EXAMPLES, id, 'label.json'), 'utf8')) }))
  const balanced = Number(arg('balanced', 0))
  if (balanced) examples = balancedSample(examples, balanced)
  const limit = Number(arg('limit', 0))
  if (limit) examples = examples.slice(0, limit)
  const concurrency = Number(arg('concurrency', 3))
  const rows = []
  let next = 0
  async function worker() {
    while (next < examples.length) {
      const ex = examples[next++]
      const r = await runOne(ex)
      rows.push(r)
      console.error(`${rows.length}/${examples.length} ${r.id}: label ${r.label} · critic ${r.predicted ?? 'ERROR ' + r.error}`)
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker))
  const s = score(rows)
  const cost = rows.reduce((a, r) => a + (r.costUsd || 0), 0)
  const out = arg('out', join(EXAMPLES, '..', `critic-eval-${new Date().toISOString().slice(0, 10)}.json`))
  writeFileSync(out, JSON.stringify({ ...s, costUsd: cost, rows }, null, 2) + '\n')
  console.log(`agreement ${(s.agreement * 100).toFixed(1)}% on ${s.n} examples (${s.failed} failed runs) · cost $${cost.toFixed(2)}`)
  console.log(`accept→accept ${s.confusion.acceptAsAccept} · accept→reject ${s.confusion.acceptAsReject} · reject→reject ${s.confusion.rejectAsReject} · reject→accept ${s.confusion.rejectAsAccept}`)
  for (const r of rows.filter((x) => x.predicted && x.predicted !== x.label)) console.log(`DISAGREE ${r.id}: he said ${r.label} ("${r.words}"), critic ${r.predicted}: ${(r.issues || []).map((i) => `${i.category}/${i.severity}`).join(', ') || 'no issues'}`)
  console.log(`full results: ${out}`)
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main()
