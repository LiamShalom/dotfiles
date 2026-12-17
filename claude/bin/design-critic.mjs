#!/usr/bin/env node
// Runs the design-critic agent (Opus, read-only) on a design folder and writes critique-<round>.json.
// Usage:
//   design-critic.mjs --dir <feature>/design --round <n>
//   design-critic.mjs --single <png...> --screen "<name>" --kind <kind> [--platform web|ios] [--exclude <example-id>] [--json]
// Exit: 0 = critique written (or printed), 1 = critic failed / invalid output (nothing written), 2 = bad usage.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const LANGUAGE = process.env.DESIGN_LANGUAGE_FILE || join(homedir(), 'dotfiles/claude/references/design-language.md')
const CATEGORIES = ['reuse', 'sibling-fit', 'hierarchy', 'generic-tell', 'density', 'form-factor', 'intent', 'structure']

export const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['directions', 'pick', 'why'],
  properties: {
    directions: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'verdict', 'issues'],
        properties: {
          id: { type: 'string' },
          verdict: { enum: ['pass', 'fail'] },
          issues: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['category', 'severity', 'where', 'fix'],
              properties: {
                category: { enum: CATEGORIES },
                severity: { enum: [1, 2, 3] },
                where: { type: 'string' },
                fix: { type: 'string' },
              },
            },
          },
        },
      },
    },
    pick: { type: ['string', 'null'] },
    why: { type: 'string' },
  },
}

export function parseArgs(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) { out._.push(a); continue }
    const key = a.slice(2)
    if (key === 'json') { out.json = true; continue }
    if (key === 'single') {
      out.single = []
      while (argv[i + 1] && !argv[i + 1].startsWith('--')) out.single.push(argv[++i])
      continue
    }
    out[key] = argv[++i]
  }
  return out
}

// Validates the critic's output against the contract; returns a list of problems (empty = valid).
export function validateCritique(c) {
  const problems = []
  if (!c || typeof c !== 'object') return ['not an object']
  if (!Array.isArray(c.directions) || c.directions.length === 0) problems.push('no directions')
  for (const d of c.directions || []) {
    if (!d.id) problems.push('direction without id')
    if (!['pass', 'fail'].includes(d.verdict)) problems.push(`direction ${d.id}: bad verdict`)
    for (const i of d.issues || []) {
      if (!CATEGORIES.includes(i.category)) problems.push(`direction ${d.id}: bad category ${i.category}`)
      if (![1, 2, 3].includes(i.severity)) problems.push(`direction ${d.id}: bad severity`)
    }
    const sev3 = (d.issues || []).filter((i) => i.severity === 3).length
    if (d.verdict === 'pass' && sev3 > 0) problems.push(`direction ${d.id}: pass despite blocking issues`)
  }
  if (c.pick != null && !(c.directions || []).some((d) => d.id === c.pick)) problems.push('pick is not a direction')
  return problems
}

// DESIGN_CRITIC_HOLDOUT: comma-separated source keys (e.g. "canvas:829519747d3775eb") never shown to the
// critic, so a pilot or calibration run cannot read the operator's verdict on the screen it is judging.
export function holdout() {
  return new Set(String(process.env.DESIGN_CRITIC_HOLDOUT || '').split(',').map((s) => s.trim()).filter(Boolean))
}

export function pickExamples({ kind, platform, exclude, n = 8 }) {
  const held = holdout()
  if (!held.size) return pickExamplesRaw({ kind, platform, exclude, n })
  const pool = pickExamplesRaw({ kind, platform, exclude, n: n + 20 }).filter((e) => !held.has(sourceKey(e.source)))
  const accept = pool.filter((e) => e.label === 'accept').slice(0, Math.ceil(n / 2))
  const reject = pool.filter((e) => e.label === 'reject').slice(0, Math.floor(n / 2))
  return [...accept, ...reject, ...pool.filter((e) => !accept.includes(e) && !reject.includes(e))].slice(0, n)
}

function pickExamplesRaw({ kind, platform, exclude, n = 8 }) {
  const args = [join(HERE, 'design-examples.mjs'), '--kind', kind || 'other', '--n', String(n)]
  if (platform) args.push('--platform', platform)
  if (exclude) args.push('--exclude', exclude)
  const r = spawnSync(process.execPath, args, { encoding: 'utf8', env: process.env })
  if (r.status !== 0) throw new Error(`design-examples failed: ${r.stderr || r.stdout}`)
  return JSON.parse(r.stdout)
}

function describeExamples(examples) {
  const lines = []
  for (const ex of examples) {
    lines.push(`- ${ex.label.toUpperCase()} · ${ex.kind} · ${ex.platform} · "${ex.screen}" · his words: "${ex.words}"\n  shots: ${ex.shots.join(', ')}`)
  }
  return lines.join('\n')
}

function pngs(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((f) => f.endsWith('.png')).map((f) => join(dir, f)).sort()
}

export function buildDirPrompt(dir, round) {
  const brief = JSON.parse(readFileSync(join(dir, 'brief.json'), 'utf8'))
  const shots = pngs(join(dir, 'shots'))
  const siblingShots = (brief.sibling?.shots || []).map((p) => resolve(dir, p))
  const directionShots = shots.filter((s) => !siblingShots.includes(s))
  const earlier = []
  for (let r = 1; r < round; r++) {
    const f = join(dir, `critique-${r}.json`)
    if (existsSync(f)) earlier.push(f)
  }
  const refs = join(dir, 'references.md')
  const examples = pickExamples({ kind: brief.kind, platform: brief.platform === 'ios' ? 'ios' : 'web' })
  return {
    brief,
    prompt: [
      `MODE: directions · ROUND ${round}`,
      `Design language (read first): ${LANGUAGE}`,
      `Labelled examples of the operator's past reactions (read every shot):\n${describeExamples(examples)}`,
      `Brief: ${join(dir, 'brief.json')}`,
      existsSync(refs) ? `References notes: ${refs}` : 'References notes: none',
      `Sibling screenshots: ${siblingShots.join(', ') || 'none given'}`,
      `Direction screenshots (file names start with the direction id, e.g. A-1280.png): ${directionShots.join(', ')}`,
      earlier.length ? `Earlier critique rounds (history): ${earlier.join(', ')}` : 'Earlier rounds: none',
      `Directions to judge: ${(brief.directions || []).map((d) => `${d.id} = ${d.structure}`).join('; ') || 'A'}`,
    ].join('\n\n'),
  }
}

// The canvas (or other source) an example came from, so calibration can hold out its siblings.
export function sourceKey(source = '') {
  const canvas = String(source).match(/canvas\s+([0-9a-f]+)/)
  return canvas ? `canvas:${canvas[1]}` : String(source).split(/\s+round\s+/)[0]
}

export function buildSinglePrompt({ shots, screen, kind, platform, exclude }) {
  let examples = pickExamples({ kind, platform, exclude, n: exclude ? 20 : 8 })
  if (exclude) {
    // Hold out every example from the same canvas as the one being judged: its sibling options carry his verdict.
    const dir = process.env.DESIGN_EXAMPLES_DIR || join(homedir(), 'sideshift-design-refs/examples')
    const held = sourceKey(JSON.parse(readFileSync(join(dir, exclude, 'label.json'), 'utf8')).source)
    const kept = examples.filter((e) => sourceKey(e.source) !== held)
    const accept = kept.filter((e) => e.label === 'accept').slice(0, 4)
    const reject = kept.filter((e) => e.label === 'reject').slice(0, 4)
    examples = [...accept, ...reject, ...kept.filter((e) => !accept.includes(e) && !reject.includes(e))].slice(0, 8)
  }
  return [
    'MODE: single',
    `Design language (read first): ${LANGUAGE}`,
    `Labelled examples of the operator's past reactions (read every shot):\n${describeExamples(examples)}`,
    `Screen "A": ${screen} · kind ${kind} · platform ${platform || 'web'}`,
    `Screenshots of A: ${shots.map((s) => resolve(s)).join(', ')}`,
  ].join('\n\n')
}

// The agent sometimes wraps its JSON in a ```json fence or adds a line around it.
export function parseJsonText(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/)
  const body = fenced ? fenced[1] : text
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end < start) throw new Error(`critic output has no JSON object: ${text.slice(0, 200)}`)
  return JSON.parse(body.slice(start, end + 1))
}

export function runCritic(prompt, { addDirs = [] } = {}) {
  const claude = process.env.DESIGN_CRITIC_CLAUDE || 'claude'
  const run = (model) => {
    const args = ['-p', '--agent', 'design-critic', ...(model ? ['--model', model] : []), '--output-format', 'json',
      '--json-schema', JSON.stringify(SCHEMA), '--tools', 'Read,Glob', '--no-session-persistence']
    for (const d of addDirs) args.push('--add-dir', d)
    args.push('--', prompt)
    return spawnSync(claude, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 15 * 60 * 1000, env: { ...process.env, DESIGN_CRITIC_RUN: '1' } })
  }
  let r = run(process.env.DESIGN_CRITIC_MODEL || 'opus')
  // An account gateway can refuse the plain `opus` alias, either outright ("Provider is not allowed for this
  // API key") or because the alias names a model it no longer serves ("issue with the selected model",
  // model_not_found), while its own default model is Opus under another name. Retry once on that default.
  const refusedAlias = /Provider is not allowed|issue with the selected model|model_not_found/i;
  if (r.status !== 0 && refusedAlias.test(`${r.stderr}${r.stdout}`)) r = run(null)
  if (r.status !== 0) throw new Error(`critic process failed (exit ${r.status}): ${(r.stderr || r.stdout || '').slice(0, 500)}`)
  let envelope
  try { envelope = JSON.parse(r.stdout) } catch { throw new Error(`critic output is not JSON: ${r.stdout.slice(0, 300)}`) }
  if (envelope.is_error) throw new Error(`critic reported an error: ${String(envelope.result).slice(0, 300)}`)
  const out = envelope.structured_output ?? (typeof envelope.result === 'string' ? parseJsonText(envelope.result) : envelope.result)
  // The critic sometimes writes "none", "null", "a" or "Direction A" for its pick. Map it onto a direction id.
  if (out && Array.isArray(out.directions) && out.pick != null) {
    // …or an object with the id and its reason.
    if (typeof out.pick === 'object' && out.pick.id != null) {
      if (out.pick.why && !out.why) out.why = out.pick.why
      out.pick = out.pick.id
    }
    const ids = out.directions.map((d) => d.id)
    const passing = out.directions.filter((d) => d.verdict === 'pass').map((d) => d.id)
    if (!ids.includes(out.pick)) {
      const loose = ids.find((id) => String(out.pick).trim().toLowerCase().replace(/^direction\s+/, '') === String(id).toLowerCase())
      out.pick = loose ?? (passing.length === 1 ? passing[0] : passing.length === 0 ? null : out.pick)
    }
  }
  if (process.env.DESIGN_CRITIC_DEBUG) console.error(JSON.stringify(out))
  const problems = validateCritique(out)
  if (problems.length) throw new Error(`critic output invalid: ${problems.join('; ')}`)
  return { critique: out, costUsd: envelope.total_cost_usd }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const refsRoot = join(homedir(), 'sideshift-design-refs')
  try {
    if (args.single) {
      if (!args.single.length || !args.screen || !args.kind) { console.error('usage: --single <png...> --screen <name> --kind <kind>'); process.exit(2) }
      const prompt = buildSinglePrompt({ shots: args.single, screen: args.screen, kind: args.kind, platform: args.platform, exclude: args.exclude })
      const { critique, costUsd } = runCritic(prompt, { addDirs: [refsRoot, dirname(LANGUAGE), ...args.single.map((s) => dirname(resolve(s)))] })
      console.log(JSON.stringify({ ...critique, costUsd }))
      return
    }
    if (!args.dir || !args.round) { console.error('usage: --dir <design dir> --round <n>'); process.exit(2) }
    const dir = resolve(args.dir)
    const round = Number(args.round)
    const { prompt } = buildDirPrompt(dir, round)
    const { critique, costUsd } = runCritic(prompt, { addDirs: [dir, refsRoot, dirname(LANGUAGE)] })
    const history = []
    for (let r = 1; r < round; r++) {
      const f = join(dir, `critique-${r}.json`)
      if (existsSync(f)) history.push(...(JSON.parse(readFileSync(f, 'utf8')).directions || []).flatMap((d) => d.issues.map((i) => `r${r} ${d.id} ${i.category}: ${i.fix}`)))
    }
    const file = join(dir, `critique-${round}.json`)
    writeFileSync(file, JSON.stringify({ round, ...critique, history }, null, 2) + '\n')
    const passing = critique.directions.filter((d) => d.verdict === 'pass').map((d) => d.id)
    console.log(`${basename(file)}: pass ${passing.join(', ') || 'none'} · pick ${critique.pick ?? 'none'} · $${(costUsd ?? 0).toFixed(2)}`)
    if (args.json) console.log(JSON.stringify(critique, null, 2))
  } catch (err) {
    console.error(`design-critic: ${err.message}`)
    console.error('No critique was written. Do not show unreviewed directions to the operator.')
    process.exit(1)
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main()
