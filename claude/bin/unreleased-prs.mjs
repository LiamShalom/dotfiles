#!/usr/bin/env node
// Which pull requests behind a customer reply are not live yet: open, closed unmerged, or merged
// so recently that production may not serve them (a Vercel production build takes 15-30 minutes).
// A reply may describe only what works in production now (Liam 12-15: the Kate/BigMotion thread
// was told about Sidekick behaviour that was still an open PR).
//
//   unreleased-prs.mjs --text "<summary and reply>"   PRs the text names (#123, .../pull/123)
//   unreleased-prs.mjs --cwd <dir>                      the PR of the branch checked out in <dir>
// Prints a JSON array of { repo, number, why }; empty when everything named is live.
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const DEFAULT_REPO = 'SideShiftApp/sideshift-monorepo'
export const DEPLOY_GRACE_MS = 40 * 60_000

export function prRefs(text) {
  const refs = new Map()
  const s = String(text ?? '')
  for (const m of s.matchAll(/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g)) refs.set(`${m[1]}#${m[2]}`, { repo: m[1], number: Number(m[2]) })
  for (const m of s.matchAll(/(?<![\w/&])#(\d{3,6})\b/g)) {
    if (![...refs.values()].some((r) => r.number === Number(m[1]))) refs.set(`${DEFAULT_REPO}#${m[1]}`, { repo: DEFAULT_REPO, number: Number(m[1]) })
  }
  return [...refs.values()]
}

const ghPull = ({ repo, number }) => {
  const out = JSON.parse(execFileSync('gh', ['api', `repos/${repo}/pulls/${number}`, '--jq', '{state, merged_at}'], { encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'] }))
  return { state: out.state, mergedAt: out.merged_at }
}

// `lookup` returns { state: 'open' | 'closed', mergedAt: ISO | null }; a lookup that fails counts as
// not live, so the reply is checked rather than waved through.
export function unreleased(refs, lookup = ghPull, now = Date.now()) {
  const found = []
  for (const ref of refs) {
    let pr
    try { pr = lookup(ref) } catch { found.push({ ...ref, why: 'its state could not be read' }); continue }
    if (!pr.mergedAt) found.push({ ...ref, why: pr.state === 'open' ? 'it is not merged' : 'it was closed without merging' })
    else if (now - Date.parse(pr.mergedAt) < DEPLOY_GRACE_MS) found.push({ ...ref, why: 'it merged under 40 minutes ago and may not be deployed yet' })
  }
  return found
}

export function branchRef(cwd) {
  try {
    const out = JSON.parse(execFileSync('gh', ['pr', 'view', '--json', 'number,url'], { cwd, encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'] }))
    return prRefs(out.url)
  } catch {
    return []
  }
}

// Run through the ~/.claude/bin symlink, so compare real paths.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [flag, value] = process.argv.slice(2)
  const refs = flag === '--cwd' ? branchRef(value) : flag === '--text' ? prRefs(value) : null
  if (!refs) { console.error('usage: unreleased-prs.mjs --text <text> | --cwd <dir>'); process.exit(2) }
  console.log(JSON.stringify(unreleased(refs)))
}
