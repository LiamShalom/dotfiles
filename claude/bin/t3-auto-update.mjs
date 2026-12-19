#!/usr/bin/env node
// Keeps the T3 Code background service (the `t3` CLI and `t3 serve`) on the newest stable release.
// The desktop app updates itself; the service only moves when `t3 update` runs, and restarting it
// cuts off an agent mid-turn. So this runs hourly (launchd): when a newer release is out it installs
// it without a restart (`t3 update` with no terminal and no --yes leaves the service on its old
// version); between 02:00 and 06:00 it checks again that no thread in any project is working, and
// only then restarts the service. A restart skipped because threads were busy happens on a later run.
// Every run also starts the service when it is installed but not running, so a failed restart cannot
// leave slack-eyes without T3 for more than an hour.
//
//   t3-auto-update.mjs            update if newer, restart only at night and only when idle
//   t3-auto-update.mjs --now      same, but restart at any hour (still only when idle)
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
const SERVICE_PLIST = join(homedir(), 'Library/LaunchAgents', `${SERVICE_LABEL}.plist`)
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

// The version the background service is running now, or null when no server is running.
// Throws when a server that is not the background service (the desktop app's own) owns ~/.t3.
function serviceVersion() {
  if (!existsSync(RUNTIME)) return null
  const record = JSON.parse(readFileSync(RUNTIME, 'utf8'))
  try {
    process.kill(record.pid, 0)
  } catch {
    return null
  }
  if (record.serviceManaged !== true) throw new Error(`the server on port ${record.port} (pid ${record.pid}) is not the background service`)
  return semver(record.serverVersion)
}

// Loads the service's LaunchAgent if it is not loaded, then starts it if it is not running.
// Without -k, kickstart does nothing to a service that is already running.
// Never throws: each step is tried even when the one before failed (bootstrap answers error 5 or 37
// while a bootout is still finishing, and kickstart may still work then).
function startService() {
  const target = `gui/${process.getuid()}/${SERVICE_LABEL}`
  try {
    run('launchctl', ['print', target])
  } catch {
    try {
      run('launchctl', ['bootstrap', `gui/${process.getuid()}`, SERVICE_PLIST])
    } catch (error) {
      log(`launchctl bootstrap failed: ${error.message.trim()}`)
    }
  }
  try {
    run('launchctl', ['kickstart', target])
  } catch (error) {
    log(`launchctl kickstart failed: ${error.message.trim()}`)
  }
}

// Starts the service and polls for up to a minute until it runs `want` (or any version when `want`
// is null), trying the start again every 10 seconds.
async function startAndWait(want) {
  let running = null
  for (let i = 0; i < 30; i++) {
    if (i % 5 === 0) startService()
    await sleep(2000)
    try {
      running = serviceVersion()
    } catch {}
    if (running && (!want || running === want)) break
  }
  return running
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
  // By id, not folder: a project whose folder moved would otherwise fail this read on every run.
  const ids = run('sqlite3', ['-readonly', `file:${DB}?mode=ro`, 'select project_id from projection_projects where deleted_at is null'])
    .split('\n').map((s) => s.trim()).filter(Boolean)
  const busy = []
  for (const id of ids) {
    const threads = JSON.parse(run(T3, ['thread', 'list', '--project', id, '--json']))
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
  if (!existsSync(SERVICE_PLIST)) return log('no T3 background service installed; nothing to update')
  let have = serviceVersion()
  if (!have) {
    if (checkOnly) return log('the service is not running; a real run would start it')
    log('the service is not running; starting it')
    have = await startAndWait(null)
    if (!have) throw new Error('the service did not start within a minute')
    log(`started: the service runs ${have}`)
  }
  // T3_AUTO_UPDATE_PRETEND_LATEST lets a --check run act as if that release were out (for testing).
  const pretend = checkOnly && process.env.T3_AUTO_UPDATE_PRETEND_LATEST
  const latest = pretend ? semver(pretend) : await latestVersion()
  if (!newer(latest, have)) return log(`up to date (service on ${have})`)
  const installed = installedVersion()
  // While a restart onto an installed version is still pending, install nothing newer: `t3 update`
  // prunes old versions, and could remove the one the running service was started from.
  const pending = installed !== have && newer(installed, have)
  const want = pending ? installed : latest
  // Restarts happen at night (02:00-05:59) unless --now; installing and starting a stopped service do not wait.
  const hour = new Date().getHours()
  const restartWindow = process.argv.includes('--now') || (hour >= 2 && hour < 6)
  if (checkOnly) {
    const why = whyNotRestart()
    const install = pending || installed === want ? '' : `install ${want}, then `
    const when = !restartWindow ? 'at night' : why ? `once idle (now ${why})` : 'now (no thread working)'
    return log(`would ${install}restart the service ${have} -> ${want} ${when}${pending && latest !== want ? `, then go on to ${latest}` : ''}`)
  }
  if (installed !== want) {
    // No terminal and no --yes: t3 installs the new version but leaves the service on the old one.
    log(`installing ${want} (service on ${have})`)
    process.stdout.write(run(T3, ['update', want], 10 * 60_000))
    const now = installedVersion()
    if (now !== want) throw new Error(`t3 update ran but t3 reports ${now}, expected ${want}`)
  }
  if (!restartWindow) return log(`${want} installed; the service (on ${have}) restarts at night`)
  // Checked right before the restart, after the download, so a thread that started meanwhile is not cut off.
  const why = whyNotRestart()
  if (why) return log(`${want} installed; the service (on ${have}) restarts on a later run: ${why}`)
  log(`restarting the service ${have} -> ${want}`)
  let restartError = null
  try {
    process.stdout.write(run(T3, ['service', 'restart'], 2 * 60_000))
  } catch (error) {
    restartError = error
  }
  // Always, even when the restart failed or timed out: `t3 service restart` can leave the LaunchAgent
  // unloaded, or loaded but pending ("speculative spawn", seen 2026-12-18: down until kickstarted).
  const running = await startAndWait(want)
  const restartNote = restartError ? ` (t3 service restart failed: ${restartError.message})` : ''
  if (running !== want) throw new Error(`after the restart the service runs ${running ?? 'nothing'}, expected ${want}${restartNote}`)
  log(`updated: the service runs ${want}${restartNote}`)
}

main().catch((error) => {
  log(`failed: ${error.message}`)
  process.exitCode = 1
})
