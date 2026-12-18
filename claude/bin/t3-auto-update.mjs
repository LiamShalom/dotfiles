#!/usr/bin/env node
// Keeps the T3 Code background service (the `t3` CLI and `t3 serve`) on the newest stable release.
// The desktop app updates itself; the service only moves when `t3 update` runs, and restarting it
// cuts off an agent mid-turn. So this runs a few times a night (launchd): when a newer release is out
// it installs it without a restart (`t3 update` with no terminal and no --yes leaves the service on
// its old version), checks again that no thread in any project is working, and only then restarts
// the service. A restart skipped because threads were busy happens on a later run.
//
//   t3-auto-update.mjs            update if newer, restart only when idle
//   t3-auto-update.mjs --check    print what it would do, change nothing
//                                 (with T3_AUTO_UPDATE_PRETEND_LATEST=x.y.z, act as if x.y.z were out)
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const T3 = join(homedir(), '.local/bin/t3')
const DB = join(homedir(), '.t3/userdata/statev2.sqlite')
// Written by the running server: the version it is actually running, not just the one installed.
const RUNTIME = join(homedir(), '.t3/userdata/server-runtime.json')
const SERVICE_LABEL = 'com.t3tools.t3code.service' // the LaunchAgent `t3 service install` creates
// States in which a thread has nothing running (from the CLI's own idle set, plus `idle`).
const IDLE = new Set(['idle', 'completed', 'failed', 'cancelled', 'interrupted', 'rolled_back'])
const checkOnly = process.argv.includes('--check')

const log = (msg) => console.log(`${new Date().toISOString()} ${msg}`)
const run = (cmd, args, timeout = 60_000) => execFileSync(cmd, args, { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'] })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// `t3 --version` prints "t3 v0.1.16".
const semver = (text) => {
  const match = String(text).match(/\d+\.\d+\.\d+(?:-[\w.]+)?/)
  if (!match) throw new Error(`no version in "${String(text).trim()}"`)
  return match[0]
}

// The version the `t3` command runs (the newest installed one).
function installedVersion() {
  return semver(run(T3, ['--version']))
}

// The version the background service is running now. Throws when no running service owns ~/.t3.
function serviceVersion() {
  const record = JSON.parse(readFileSync(RUNTIME, 'utf8'))
  if (record.serviceManaged !== true) throw new Error(`the server on port ${record.port} is not the background service`)
  try {
    process.kill(record.pid, 0)
  } catch {
    throw new Error(`the background service (pid ${record.pid}) is not running`)
  }
  return semver(record.serverVersion)
}

async function latestVersion() {
  const res = await fetch('https://api.github.com/repos/pingdotgg/t3code/releases/latest', {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 't3-auto-update' },
    signal: AbortSignal.timeout(20_000),
  })
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`)
  return semver((await res.json()).tag_name)
}

// Whether release a is newer than b. A stable release is newer than a prerelease of the same number.
const newer = (a, b) => {
  const [na, preA] = a.split('-', 2), [nb, preB] = b.split('-', 2)
  const pa = na.split('.').map(Number), pb = nb.split('.').map(Number)
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] > pb[i]
  return !preA && Boolean(preB)
}

// Every working thread the service knows, across projects.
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

// Why the service must not restart now, or null when every thread is idle. A failed read counts as busy.
function whyNotRestart() {
  try {
    const busy = busyThreads()
    return busy.length ? `${busy.length} thread(s) working: ${busy.slice(0, 5).join('; ')}` : null
  } catch (error) {
    return `could not read thread states: ${error.message}`
  }
}

async function main() {
  if (!existsSync(T3)) return log('no t3 command installed; nothing to update')
  const have = serviceVersion()
  // T3_AUTO_UPDATE_PRETEND_LATEST lets a --check run act as if that release were out (for testing).
  const pretend = checkOnly && process.env.T3_AUTO_UPDATE_PRETEND_LATEST
  const want = pretend ? semver(pretend) : await latestVersion()
  if (!newer(want, have)) return log(`up to date (service on ${have})`)
  const installed = installedVersion()
  if (checkOnly) {
    const why = whyNotRestart()
    const install = installed === want ? '' : `install ${want}, then `
    return log(`would ${install}restart the service ${have} -> ${want} ${why ? `once idle (now ${why})` : 'now (no thread working)'}`)
  }
  if (installed !== want) {
    // No terminal and no --yes: t3 installs the new version but leaves the service on the old one.
    log(`installing ${want} (service on ${have})`)
    process.stdout.write(run(T3, ['update', want], 10 * 60_000))
    const now = installedVersion()
    if (now !== want) throw new Error(`t3 update ran but t3 reports ${now}, expected ${want}`)
  }
  // Checked right before the restart, after the download, so a thread that started meanwhile is not cut off.
  const why = whyNotRestart()
  if (why) return log(`${want} installed; the service (on ${have}) restarts on a later run: ${why}`)
  log(`restarting the service ${have} -> ${want}`)
  process.stdout.write(run(T3, ['service', 'restart'], 2 * 60_000))
  // `t3 service restart` reloads the LaunchAgent, but launchd can leave it pending ("speculative
  // spawn") instead of starting it: seen on 2026-12-18, the service stayed down until kickstarted.
  // Without -k, kickstart does nothing to a service that is already running.
  run('launchctl', ['kickstart', `gui/${process.getuid()}/${SERVICE_LABEL}`])
  let running = null
  for (let i = 0; i < 30 && running !== want; i++) {
    await sleep(2000)
    try {
      running = serviceVersion()
    } catch {}
  }
  if (running !== want) throw new Error(`service restarted but runs ${running ?? 'nothing'}, expected ${want}`)
  log(`updated: the service runs ${want}`)
}

main().catch((error) => {
  log(`failed: ${error.message}`)
  process.exitCode = 1
})
