import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateCritique } from './design-critic.mjs'
import { score } from './design-critic-eval.mjs'

const BIN = join(dirname(fileURLToPath(import.meta.url)), 'design-critic.mjs')

function fixture(fakeClaudeBody) {
  const root = mkdtempSync(join(tmpdir(), 'critic-'))
  const examples = join(root, 'examples')
  for (const [id, label] of [['2026-12-01-a', 'accept'], ['2026-12-02-b', 'reject']]) {
    mkdirSync(join(examples, id), { recursive: true })
    writeFileSync(join(examples, id, 'shot-1280.png'), 'png')
    writeFileSync(join(examples, id, 'label.json'), JSON.stringify({ label, words: 'x', kind: 'modal', date: '2026-12-01', platform: 'web', source: 't', screen: 's', round: 1 }))
  }
  writeFileSync(join(examples, 'index.json'), '[]')
  const design = join(root, 'design')
  mkdirSync(join(design, 'shots'), { recursive: true })
  writeFileSync(join(design, 'shots', 'A-1280.png'), 'png')
  writeFileSync(join(design, 'shots', 'B-1280.png'), 'png')
  writeFileSync(join(design, 'brief.json'), JSON.stringify({ size: 'large', platform: 'web', kind: 'modal', directions: [{ id: 'A', structure: 'list' }, { id: 'B', structure: 'grid' }], sibling: { route: '/x', shots: [] } }))
  const fake = join(root, 'fake-claude')
  writeFileSync(fake, `#!/bin/sh\n${fakeClaudeBody}\n`)
  chmodSync(fake, 0o755)
  const env = { ...process.env, DESIGN_EXAMPLES_DIR: examples, DESIGN_CRITIC_CLAUDE: fake, DESIGN_LANGUAGE_FILE: join(root, 'lang.md') }
  writeFileSync(join(root, 'lang.md'), '# lang')
  return { design, env }
}

test('critic process failure exits 1 and writes no critique', () => {
  const { design, env } = fixture('echo boom >&2; exit 3')
  const r = spawnSync(process.execPath, [BIN, '--dir', design, '--round', '1'], { env, encoding: 'utf8' })
  assert.equal(r.status, 1, r.stderr)
  assert.match(r.stderr, /No critique was written/)
  assert.equal(existsSync(join(design, 'critique-1.json')), false)
})

test('invalid critic output exits 1 and writes no critique', () => {
  const out = JSON.stringify({ structured_output: { directions: [{ id: 'A', verdict: 'pass', issues: [{ category: 'reuse', severity: 3, where: 'x', fix: 'y' }] }], pick: 'A', why: 'w' } })
  const { design, env } = fixture(`echo '${out}'`)
  const r = spawnSync(process.execPath, [BIN, '--dir', design, '--round', '1'], { env, encoding: 'utf8' })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /pass despite blocking issues/)
  assert.equal(existsSync(join(design, 'critique-1.json')), false)
})

test('valid critic output writes critique-1.json', () => {
  const out = JSON.stringify({ structured_output: { directions: [{ id: 'A', verdict: 'pass', issues: [] }, { id: 'B', verdict: 'fail', issues: [{ category: 'structure', severity: 3, where: 'B', fix: 'z' }] }], pick: 'A', why: 'w' }, total_cost_usd: 0.1 })
  const { design, env } = fixture(`echo '${out}'`)
  const r = spawnSync(process.execPath, [BIN, '--dir', design, '--round', '1'], { env, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /pass A · pick A/)
  assert.equal(existsSync(join(design, 'critique-1.json')), true)
})

test('a pick given as {id, why} is read as that direction', () => {
  const out = JSON.stringify({ structured_output: { directions: [{ id: 'A', verdict: 'pass', issues: [] }, { id: 'B', verdict: 'pass', issues: [] }], pick: { id: 'B', why: 'w' } }, total_cost_usd: 0.1 })
  const { design, env } = fixture(`echo '${out}'`)
  const r = spawnSync(process.execPath, [BIN, '--dir', design, '--round', '1'], { env, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /pick B/)
})

test('validateCritique catches bad categories and a pick that is not a direction', () => {
  const p = validateCritique({ directions: [{ id: 'A', verdict: 'fail', issues: [{ category: 'vibes', severity: 2 }] }], pick: 'Z', why: '' })
  assert.ok(p.some((x) => x.includes('bad category')))
  assert.ok(p.some((x) => x.includes('pick is not')))
})

test('score computes agreement and confusion', () => {
  const s = score([{ label: 'accept', predicted: 'accept' }, { label: 'reject', predicted: 'accept' }, { label: 'reject', predicted: 'reject' }, { label: 'reject', error: 'x' }])
  assert.equal(s.n, 3)
  assert.equal(s.failed, 1)
  assert.equal(Math.round(s.agreement * 100), 67)
  assert.equal(s.confusion.rejectAsAccept, 1)
})

test('parseJsonText reads fenced and bare JSON', async () => {
  const { parseJsonText } = await import('./design-critic.mjs')
  assert.deepEqual(parseJsonText('```json\n{"a":1}\n```'), { a: 1 })
  assert.deepEqual(parseJsonText('Here it is: {"a":{"b":2}}'), { a: { b: 2 } })
  assert.throws(() => parseJsonText('no json'))
})

test('balancedSample splits labels evenly and spreads kinds', async () => {
  const { balancedSample } = await import('./design-critic-eval.mjs')
  const ex = []
  for (let i = 0; i < 10; i++) ex.push({ id: `a${i}`, label: { label: 'accept', kind: i < 5 ? 'modal' : 'settings', round: 1 } })
  for (let i = 0; i < 4; i++) ex.push({ id: `r${i}`, label: { label: 'reject', kind: 'modal', round: 2 } })
  const s = balancedSample(ex, 6)
  assert.equal(s.filter((e) => e.label.label === 'reject').length, 3)
  assert.equal(s.filter((e) => e.label.label === 'accept').length, 3)
  assert.ok(new Set(s.filter((e) => e.label.label === 'accept').map((e) => e.label.kind)).size === 2)
})

test('sourceKey groups examples by canvas', async () => {
  const { sourceKey } = await import('./design-critic.mjs')
  assert.equal(sourceKey('canvas 221fc493 (Workflow runs) round 1, frame "B"'), 'canvas:221fc493')
  assert.equal(sourceKey('canvas 221fc493 (Workflow runs) round 2, frame "A"'), 'canvas:221fc493')
  assert.equal(sourceKey('add'), 'add')
})

test('DESIGN_CRITIC_HOLDOUT keeps a canvas out of the few-shot examples', async () => {
  const root = mkdtempSync(join(tmpdir(), 'holdout-'))
  for (const [id, label, canvas] of [['e1', 'accept', 'aaa'], ['e2', 'reject', 'aaa'], ['e3', 'accept', 'bbb'], ['e4', 'reject', 'bbb']]) {
    mkdirSync(join(root, id), { recursive: true })
    writeFileSync(join(root, id, 'shot-1280.png'), 'png')
    writeFileSync(join(root, id, 'label.json'), JSON.stringify({ label, words: 'x', kind: 'modal', date: '2026-12-01', platform: 'web', source: `canvas ${canvas} (X) round 1`, screen: 's', round: 1 }))
  }
  writeFileSync(join(root, 'index.json'), '[]')
  process.env.DESIGN_EXAMPLES_DIR = root
  process.env.DESIGN_CRITIC_HOLDOUT = 'canvas:aaa'
  const { pickExamples } = await import('./design-critic.mjs')
  const got = pickExamples({ kind: 'modal', n: 8 }).map((e) => e.id).sort()
  delete process.env.DESIGN_CRITIC_HOLDOUT
  assert.deepEqual(got, ['e3', 'e4'])
})

test('a gateway that no longer serves the alias model falls back to the default once', () => {
  const out = JSON.stringify({ structured_output: { directions: [{ id: 'A', verdict: 'pass', issues: [] }, { id: 'B', verdict: 'pass', issues: [] }], pick: 'A', why: 'w' } })
  const body = `case "$*" in *--model*) echo "There's an issue with the selected model (claude-opus-5-5)." >&2; exit 1;; esac\necho '${out}'`
  const { design, env } = fixture(body)
  const r = spawnSync(process.execPath, [BIN, '--dir', design, '--round', '1'], { env, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(existsSync(join(design, 'critique-1.json')), true)
})

test('a gateway that refuses the opus alias falls back to the default model once', () => {
  const out = JSON.stringify({ structured_output: { directions: [{ id: 'A', verdict: 'pass', issues: [] }, { id: 'B', verdict: 'pass', issues: [] }], pick: 'A', why: 'w' } })
  const body = `case "$*" in *--model*) echo 'API Error: 403 Provider is not allowed for this API key: claude' >&2; exit 1;; esac\necho '${out}'`
  const { design, env } = fixture(body)
  const r = spawnSync(process.execPath, [BIN, '--dir', design, '--round', '1'], { env, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(existsSync(join(design, 'critique-1.json')), true)
})
