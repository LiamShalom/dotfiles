#!/usr/bin/env node
// Keeps the T3 Code background service (the `t3` CLI and `t3 serve`) on the newest stable release.
// The desktop app updates itself; the service only moves when `t3 update` runs, and that restarts it,
// which would cut off an agent mid-turn. So this runs a few times a night (launchd) and updates only
// when a newer release exists and no thread in any project is working.
//
//   t3-auto-update.mjs            update if newer and idle
//   t3-auto-update.mjs --check    print what it would do, change nothing
//                                 (with T3_AUTO_UPDATE_PRETEND_LATEST=x.y.z, act as if x.y.z were out)
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const T3 = join(homedir(), '.local/bin/t3')
const DB = join(homedir(), '.t3/userdata/statev2.sqlite')
// States in which a thread has nothing running (from the CLI's own idle set, plus `idle`).
const IDLE = new Set(['idle', 'completed', 'failed', 'cancelled', 'interrupted', 'rolled_back'])
const checkOnly = process.argv.includes('--check')

const log = (msg) => console.log(`${new Date().toISOString()} ${msg}`)
const run = (cmd, args, timeout = 60_000) => execFileSync(cmd, args, { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'] })

// `t3 --version` prints "t3 v0.1.16".
const semver = (text) => {
  const match = String(text).match(/\d+\.\d+\.\d+(?:-[\w.]+)?/)
  if (!match) throw new Error(`no version in "${String(text).trim()}"`)
  return match[0]
}

function installedVersion() {
  return semver(run(T3, ['--version']))
}

async function latestVersion() {
  const res = await fetch('https://api.github.com/repos/pingdotgg/t3code/releases/latest', {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 't3-auto-update' },
    signal: AbortSignal.timeout(20_000),
  })
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`)
  return semver((await res.json()).tag_name)
}

const newer = (a, b) => {
  const pa = a.split(/[.-]/).map(Number), pb = b.split(/[.-]/).map(Number)
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0)
  return false
}

// Every thread the service knows, across projects. Any failure to read counts as busy.
function busyThreads() {
  const roots = run('sqlite3', ['-readonly', `file:${DB}?mode=ro`, 'select workspace_root from projection_projects where deleted_at is null'])
    .split('\n').map((s) => s.trim()).filter(Boolean)
  const busy = []
  for (const root of roots) {
    const threads = JSON.parse(run(T3, ['thread', 'list', '--project', root, '--json']))
    for (const t of threads) {
      if (!IDLE.has(t.status) || (t.pendingBackgroundTasks ?? []).length > 0) busy.push(`${t.title} (${t.status})`)
    }
  }
  return busy
}

async function main() {
  if (!existsSync(T3)) return log('no t3 command installed; nothing to update')
  const have = installedVersion()
  // T3_AUTO_UPDATE_PRETEND_LATEST lets a --check run act as if that release were out (for testing).
  const pretend = checkOnly && process.env.T3_AUTO_UPDATE_PRETEND_LATEST
  const want = pretend ? semver(pretend) : await latestVersion()
  if (!newer(want, have)) return log(`up to date (${have})`)
  let busy
  try {
    busy = busyThreads()
  } catch (error) {
    return log(`newer release ${want} (have ${have}), but could not read thread states, so not updating: ${error.message}`)
  }
  if (busy.length) return log(`newer release ${want} (have ${have}); waiting, ${busy.length} thread(s) working: ${busy.slice(0, 5).join('; ')}`)
  if (checkOnly) return log(`would update ${have} -> ${want} now (no thread working)`)
  log(`updating ${have} -> ${want}`)
  process.stdout.write(run(T3, ['update', '--yes'], 10 * 60_000))
  const now = installedVersion()
  log(now === want ? `updated to ${now}` : `update ran but t3 reports ${now}, expected ${want}`)
  if (now !== want) process.exitCode = 1
}

main().catch((error) => {
  log(`failed: ${error.message}`)
  process.exitCode = 1
})
