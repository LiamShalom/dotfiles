#!/usr/bin/env node
// board-priority.mjs: keeps Session Board fast when agents load the Mac.
//
// With ~30 agents the Mac runs 4-5 times more work than it has cores (load average 80 on 18
// cores, 11-12). macOS then gives the board's typing and scrolling the same turn as an agent's
// build. This moves agent work to macOS background priority (taskpolicy -b, as Time Machine
// runs): it runs on the slower cores and waits whenever a foreground app such as the board needs
// the CPU. Agents use the CPU you leave idle; builds and emulators run slower while you work.
//
// Lower CPU priority only (nice, see SESSION_NICE): every process a Claude or Codex session starts
// (shells, builds, tests, dev servers, MCP servers, hooks) and the agents' shared services
// (headless agent Chrome, MCP bridges). Background: iOS simulators, the Docker VM, and heavy tools
// that run detached from any terminal (a Gradle daemon, the Android emulator). Untouched: the session processes themselves (they draw the
// terminal you type into), the board, what you start yourself from a terminal, and all the work
// of a session you pinned in Session Board. Also in the
// background: every iOS simulator and any Gradle daemon, whoever started them.
// Children inherit background priority, so a process is changed once. launchd keeps this running
// (launchd/com.sideshift.board-priority.plist).
//
// Usage:  board-priority.mjs           run forever
//         board-priority.mjs --once    one pass, print what it changed
import { execFile, spawn } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, watch } from 'node:fs'
import { getPriority, homedir, setPriority } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { pinnedSessionPids } from './pinned-sessions.mjs'
import { listProcesses } from './proc-list.mjs'

const run = promisify(execFile)
const EVERY_MS = 5000
const CALL_TIMEOUT_MS = 10_000
// Younger processes are left alone: most agent commands end within seconds, and changing each one
// would start a process for nothing. Long work is caught on the next pass.
const MIN_AGE_S = 5
// taskpolicy calls run this many at a time.
const PARALLEL = 8
const LOG = join(homedir(), '.claude', 'logs', 'board-priority.log')
const LOG_MAX = 1024 * 1024

// A Claude or Codex session: Claude Code's binary (claude, or its versioned name like 2.1.322,
// wherever it is installed), its daemon's helpers ("claude bg-pty-host" carries what you type to a
// background session) and the Codex binary.
export function isSession(row) {
  return /^(claude|codex)( |$)/.test(row.name) || /^\d+\.\d+\.\d+$/.test(row.name)
}

// Machines that serve agents but are not started inside a session's process tree: simulators and
// the Docker VM. They stay in the background band.
export function isAgentMachine(row) {
  return row.name === 'launchd_sim' || row.name === 'limactl' || row.name === 'com.apple.Virtualization.VirtualMachine'
}

// The simulator or emulator on screen in Session Board's pane (the board writes this file as you
// switch). It runs at normal priority, with everything under it, while you look at it; the rest stay
// in the band. In the band on a loaded Mac (12-14, load ~235) a simulator in the pane answered a
// swipe after a median 7,036 ms and lost 4 swipes in 10 (60 ms at normal priority), and an emulator
// stayed half-booted for 25 min and could not report its screen size (booted 15 s after a lift; a
// swipe then took 92 ms).
export const SHOWN_FILE = process.env.BOARD_PRIORITY_SHOWN || join(homedir(), '.cache', 'session-board', 'shown-devices.json')
const NONE_SHOWN = { ios: [], android: [] }

// `alive`: whether the board that wrote the list still runs, so a board that crashed or was
// force-quit does not leave its last device lifted until it starts again.
export function readShown(file = SHOWN_FILE, alive = pidAlive) {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8'))
    if (!Number.isInteger(value?.pid) || value.pid <= 1 || !alive(value.pid)) return NONE_SHOWN
    const ios = Array.isArray(value?.ios) ? value.ios.filter((id) => /^[0-9A-F-]{36}$/i.test(id)).map((id) => id.toUpperCase()) : []
    const android = Array.isArray(value?.android) ? value.android.filter((d) => d && typeof d.serial === 'string').map((d) => ({ serial: d.serial, avd: typeof d.avd === 'string' ? d.avd : '' })) : []
    return { ios, android }
  } catch {
    return NONE_SHOWN
  }
}

// A simulator's launchd_sim names its device folder (…/Devices/<UDID>/…); an emulator's qemu has
// its console port (emulator-5554 is -port 5554) and its AVD in its arguments.
export function isShownMachine(row, shown = NONE_SHOWN) {
  if (row.name === 'launchd_sim') return shown.ios.some((udid) => row.args.toUpperCase().includes(udid))
  if (!/^qemu-system-/.test(row.name)) return false
  const port = /(?:^| )-port (\d+)(?: |$)/.exec(row.args)?.[1]
  const avd = /(?:^| )-avd (\S+)/.exec(row.args)?.[1]
  return shown.android.some((d) => (port && d.serial === `emulator-${port}`) || (avd && d.avd === avd))
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

const onScreen = (row, chain, shown) => isShownMachine(row, shown) || chain.some((up) => isShownMachine(up, shown))

// Services an agent's tool calls wait on (headless agent Chrome, MCP bridges): lowered like session work.
export function isAgentService(row) {
  return /agent-chrome\/profile/.test(row.args) || /\/mcp-http-bridge\.mjs/.test(row.args)
}

// Session work gets a lower CPU priority only (nice), not the background band. The background band
// also throttles disk reads, and with ~50 chats the disk is never idle, so a throttled command waits
// on every read: 12-10, `node -e 0` took 63-321 s and `git status` 296 s in the band, 1.0-1.4 s and
// 2-5 s at nice 15, 0.4-0.7 s and 1-2.5 s at normal. Every agent command that ran past 5 s was moved
// there, which made the average Bash call 5x longer between 11-09 and 12-07 while model steps got
// faster. Nice keeps the board ahead on the CPU without the disk throttle.
export const SESSION_NICE = 15

// Heavy tools. Demoted only when they run detached from any terminal or app (a Gradle daemon, an
// emulator): the same tool started from your own shell stays at full speed.
export function isHeavy(row) {
  // Java only as a build daemon: an IDE such as Android Studio also runs as java.
  if (row.name === 'java') return /GradleDaemon|KotlinCompileDaemon|org\.gradle\./.test(row.args)
  // tsc and Next run as node: match them by their arguments.
  if (row.name === 'node') return /\/tsc( |$)|next-server|\/next (dev|start)/.test(row.args)
  return /^(qemu-system-[\w-]+|emulator|gradle)$/.test(row.name)
}

// Xcode's asset catalog compiler and its simulator helper. In the background band on a busy Mac
// they never finish (11-16: FrostedUI's 5,670-icon catalog ran past 30 minutes and hung every iOS
// build; at normal priority it took 3 minutes). They inherit background from xcodebuild, so they
// are moved back to normal priority. Each runs for a few minutes per build.
export function isAssetCompiler(row) {
  return /^(actool|ibtool|ibtoold|AssetCatalogSimulatorAgent)$/.test(row.name)
}

// The checkout of a new worktree: Claude Code's EnterWorktree runs `git -c checkout.workers=16
// worktree add`, which runs `git reset --hard --no-recurse-submodules` and 16 checkout--worker
// processes that write the repo's ~41k files. In the background band the disk throttle holds them
// for 10+ minutes while they hold file-system locks, and with several at once every process start
// on the Mac waits (12-10: `claude attach` took 10-40 s, /usr/bin/true up to 17 s). Moved to normal
// priority, 7 checkouts that had run 7-9 minutes finished in 8 s and starts fell to ~1 s.
export function isWorktreeCheckout(row) {
  if (row.name !== 'git') return false
  // git starts these itself, by its internal path, so a command that only mentions them (a
  // `git grep "reset --hard"`) never matches.
  if (/^\S*\/git-core\/git (checkout--worker|reset --hard --no-recurse-submodules)( |$)/.test(row.args)) return true
  // Claude Code's own `worktree add`: kept at normal priority so its workers start there.
  return / -c checkout\.workers=\d+ /.test(row.args) && / worktree add /.test(row.args)
}

// A job that holds a heavy-queue slot (~/.claude/bin/heavy runs it under `lockf <slot file>`).
// At most five run at once (2 general, 1 build, 2 iOS), and every other queued job waits on
// them. In the background band the disk throttle stretched them 30-100x (11-17: a 1-minute
// package build took 88 minutes), so 25 jobs waited up to 6 hours behind two slots. They run at
// normal priority instead, with everything they start.
export function isSlotHolder(row) {
  return row.name === 'lockf' && /\/agent-heavy-\d+\/\w+\.\d+ /.test(row.args)
}

// A heavy job sent to the Mac Studio (heavy-remote.mjs) holds no local slot, but its staging (git
// diff, file clones) and copy-back (tar of the job's files) run here. In the background band they
// took 11 min each for an iOS test that ran 1 min on the Studio (11-23; 6 s at normal priority).
export function isRemoteJob(row) {
  return row.name === 'node' && /\/heavy-remote\.mjs --pool /.test(row.args)
}

// A test run or type check. Targeted runs skip the heavy queue on purpose, so the slot exemption
// above never reached them, and in the background band the disk throttle stretched them the same
// way (11-18: one small test file took 18 s at normal priority and was still running after 52 min
// in the background). They run at normal priority, with their workers. The editor's tsc --lsp
// helper stays in the background.
export function isTestRun(row) {
  if (/(^|\s)--lsp(\s|$)/.test(row.args)) return false
  if (row.name === 'vitest' || row.name === 'jest' || row.name === 'tsc') return true
  return /\/vitest(\/dist\/workers\/|\.mjs| |$)|\/\.bin\/(vitest|jest|tsc)( |$)|\/lib\/tsc( |$)|\/playwright test( |$)|\/\.bin\/playwright test( |$)/.test(row.args)
}

function ancestorsIn(rows) {
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  return (row) => {
    const chain = []
    const seen = new Set([row.pid])
    for (let up = byPid.get(row.ppid); up && !seen.has(up.pid); up = byPid.get(up.ppid)) {
      seen.add(up.pid)
      chain.push(up)
    }
    return chain
  }
}

// Work of a session you pinned in Session Board (pinned-sessions.mjs gives their pids). You pin
// the sessions you are waiting on, so their builds and tests get the CPU first (11-18).
function inPinned(chain, pinned) {
  return chain.some((up) => pinned.has(up.pid))
}

function inSlot(row, chain) {
  return isSlotHolder(row) || chain.some(isSlotHolder) || isRemoteJob(row) || chain.some(isRemoteJob) || isTestRun(row) || chain.some(isTestRun)
}

// Which processes to move back to normal priority. `pinned`: pids of pinned sessions; `shown`: the
// device in Session Board's pane (readShown).
export function toPromote(rows, pinned = new Set(), shown = NONE_SHOWN) {
  const ancestors = ancestorsIn(rows)
  return rows.filter((row) => {
    if (isAssetCompiler(row) || isWorktreeCheckout(row)) return true
    const chain = ancestors(row)
    return inSlot(row, chain) || inPinned(chain, pinned) || onScreen(row, chain, shown)
  })
}

// Which processes to move to the background: rows of { pid, ppid, name, args }.
export function toDemote(rows, pinned = new Set(), shown = NONE_SHOWN) {
  const ancestors = ancestorsIn(rows)
  return rows.filter((row) => {
    if (isSession(row) || isAssetCompiler(row) || isWorktreeCheckout(row)) return false
    const chain = ancestors(row)
    if (inSlot(row, chain) || inPinned(chain, pinned) || onScreen(row, chain, shown)) return false
    if (isAgentMachine(row) || chain.some(isAgentMachine)) return true
    if (chain.some((up) => isSession(up) || isAgentService(up)) || isAgentService(row)) return false
    // Detached: every process above it is another heavy tool (the emulator above its qemu). Rows
    // of other users and launchd itself are not listed, so a chain ends there. What such a tool
    // starts goes with it (the emulator's netsimd under its qemu), so one lifted while it was on
    // screen goes back too.
    return [row, ...chain].some((tool, i) => isHeavy(tool) && chain.slice(i).every(isHeavy))
  })
}

// A parent whose children must start at normal priority: the heavy-queue waiter (its slot job starts
// when the slot frees) and a package runner starting a test run. Nice is inherited and only root can
// lower it again, so a niced parent would leave the slot job or test run at nice 15 for good.
export function startsExemptWork(row) {
  if (/\/(\.claude|dotfiles\/claude)\/bin\/heavy( |$)/.test(row.args)) return true
  return /^(npm|npx|pnpm|yarn|bun)$/.test(row.name) && /(^| )(test(:\S+)?|typecheck(:\S+)?|vitest|jest|tsc|playwright)( |$)/.test(row.args)
}

// Which processes get the lower CPU priority (SESSION_NICE): every other process a session starts,
// and the agent services. Work of a session pinned later keeps the nice it already has; its new
// commands start at normal priority.
export function toNice(rows, pinned = new Set(), shown = NONE_SHOWN) {
  const ancestors = ancestorsIn(rows)
  return rows.filter((row) => {
    if (isSession(row) || isAssetCompiler(row) || isWorktreeCheckout(row)) return false
    const chain = ancestors(row)
    if (inSlot(row, chain) || inPinned(chain, pinned) || onScreen(row, chain, shown)) return false
    if (startsExemptWork(row) || chain.some(startsExemptWork)) return false
    if (isAgentMachine(row) || chain.some(isAgentMachine)) return false
    return isAgentService(row) || chain.some((up) => isSession(up) || isAgentService(up))
  })
}

// Lift the background band (a process moved there before this change, or one that inherited it),
// then lower its CPU priority. A raise of nice needs no privilege; os.setPriority starts no process.
async function niceOne(pid) {
  try {
    await run('/usr/sbin/taskpolicy', ['-B', '-p', String(pid)], { timeout: CALL_TIMEOUT_MS })
  } catch (error) {
    if (/not permitted/i.test(String(error?.stderr ?? ''))) return 'refused'
    return 'failed'
  }
  try {
    if (getPriority(pid) < SESSION_NICE) setPriority(pid, SESSION_NICE)
    return 'ok'
  } catch {
    return 'failed'
  }
}

// ps elapsed time, [[dd-]hh:]mm:ss, in seconds.
export function seconds(etime) {
  const [days, clock] = etime.includes('-') ? etime.split('-') : ['0', etime]
  return Number(days) * 86400 + clock.split(':').reduce((total, part) => total * 60 + Number(part), 0)
}

// The program name from a process's arguments: the base name of its first word, or the name in
// parentheses that the helper shows when it cannot read the arguments. A path with a space (an app
// bundle) gives a wrong name, but none of the names this file looks for has one.
export function nameOf(cmd) {
  const paren = /^\((.*)\)$/.exec(cmd)
  return paren ? paren[1] : basename(cmd.split(' ')[0])
}

// Every process, from Session Board's lock-free helper (proc-list.mjs) instead of two whole-table ps
// runs every 5 s: ps waits on the kernel lock that every process start and exit takes, which is what
// makes this Mac slow under load (12-08, 12-09). launchd (pid 1) is left out so a detached tool's chain
// ends there, as it did when ps listed only this user's processes. pri is read for the Claude daemon
// only (daemonPri).
async function processes() {
  return listProcesses()
    .filter((p) => p.pid > 1)
    .map((p) => ({ pid: p.pid, ppid: p.ppid, ageS: p.ageSec, pri: null, name: nameOf(p.cmd), args: p.cmd }))
}

// The scheduling priority of one process (ps -p reads that process alone), or null.
async function daemonPri(pid) {
  try {
    const { stdout } = await run('/bin/ps', ['-o', 'pri=', '-p', String(pid)], { timeout: CALL_TIMEOUT_MS })
    const pri = Number(stdout.trim())
    return Number.isFinite(pri) && stdout.trim() ? pri : null
  } catch {
    return null
  }
}

// The daemon row with its pri filled in, checked at most once a minute (only that row needs pri).
let priCheckedAt = 0
async function withDaemonPri(rows, force = false) {
  const daemon = clampedOrRunningDaemon(rows)
  if (!daemon || (!force && Date.now() - priCheckedAt < 60_000)) return rows
  priCheckedAt = Date.now()
  daemon.pri = await daemonPri(daemon.pid)
  return rows
}

function log(line) {
  try {
    mkdirSync(join(homedir(), '.claude', 'logs'), { recursive: true })
    if (statSync(LOG, { throwIfNoEntry: false })?.size > LOG_MAX) renameSync(LOG, `${LOG}.1`)
    appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`)
  } catch {
    // a lost log line never stops the work
  }
}

// The Claude daemon, which starts every background session, in the background band. That happens
// when a launchd ProcessType=Background job started it (11-18: slack-eyes did). Its sessions inherit
// a throttle that taskpolicy -B cannot lift, so no promotion here takes effect until the daemon
// restarts from a normal process. The daemon's self-restart on a Claude Code upgrade keeps the
// throttle (11-18: 18:10 clamp survived the 20:17 upgrade).
export function clampedDaemon(rows) {
  return rows.find((row) => isSession(row) && / daemon run( |$)/.test(row.args) && row.pri !== null && row.pri <= 4)
}

// Restart a clamped daemon from this (normal priority) process. --keep-workers leaves every
// session running; the new daemon adopts them. Sessions it starts from then on, and the spares new
// sessions claim, run at normal priority. Sessions that already run keep the throttle until they
// end or retire, then resume unthrottled.
const CLAUDE = join(homedir(), '.local', 'bin', 'claude')
function isAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export async function unclampDaemon(pid, io = {}) {
  const {
    stop = () => run(CLAUDE, ['daemon', 'stop', '--any', '--keep-workers'], { timeout: 30_000 }),
    alive = isAlive,
    start = () =>
      new Promise((resolve, reject) => {
        const child = spawn(CLAUDE, ['daemon', 'run', '--origin', 'transient'], { detached: true, stdio: 'ignore' })
        child.once('error', reject)
        child.once('spawn', () => {
          child.unref()
          resolve()
        })
      }),
    daemon = async () => clampedOrRunningDaemon(await withDaemonPri(await processes(), true)),
    sleep = wait,
    waitMs = 30_000,
    settleMs = 3_000,
  } = io
  // A stop that errors may still have stopped it: the pid check below decides.
  await stop().catch(() => {})
  // stop returns before the old daemon exits, and a new one refuses to start while it runs.
  for (let waited = 0; alive(pid) && waited < waitMs; waited += 100) await sleep(100)
  if (alive(pid)) return `WARNING Claude daemon ${pid} runs at background priority and did not stop`
  // Start it here at once: `claude agents --json` does not start it, and the next client to start
  // it on demand may be a throttled session, which would clamp it again.
  await start()
  await sleep(settleMs)
  const now = await daemon()
  if (!now) return `WARNING restarted clamped Claude daemon ${pid}, but no daemon runs now`
  if (now.pri !== null && now.pri <= 4) return `WARNING restarted clamped Claude daemon ${pid}, but daemon ${now.pid} is at background priority`
  return `restarted clamped Claude daemon ${pid} as ${now.pid} at normal priority (sessions kept)`
}

function clampedOrRunningDaemon(rows) {
  return rows.find((row) => isSession(row) && / daemon run( |$)/.test(row.args))
}

// The wait between passes: `every` ms, or until the board's list changes. A change seen during a
// pass (after it read the list) is kept, so the next pass starts at once instead of after `every`.
export function shownWaiter(every, settleMs = 100) {
  let pending = false
  let wake = null
  return {
    changed() {
      pending = true
      wake?.()
    },
    passStarts() {
      pending = false
    },
    wait() {
      return new Promise((resolve) => {
        const timer = setTimeout(done, pending ? 0 : every)
        // The board writes under another name, then renames: let it land.
        wake = () => {
          clearTimeout(timer)
          wake = null
          setTimeout(resolve, settleMs)
        }
        if (pending) wake()
        function done() {
          wake = null
          resolve()
        }
      })
    },
  }
}

let clampFixedAt = 0

// Processes already moved, by pid: the flag used and their arguments (to tell a reused pid apart).
const moved = new Map()

async function pass() {
  const rows = await withDaemonPri(await processes())
  const pinned = pinnedSessionPids()
  const shown = readShown()
  const clamped = clampedDaemon(rows)
  if (clamped && Date.now() - clampFixedAt > 600_000) {
    clampFixedAt = Date.now()
    log(await unclampDaemon(clamped.pid).catch((error) => `WARNING Claude daemon ${clamped.pid} runs at background priority; restart failed: ${error.message}`))
  }
  const live = new Set(rows.map((row) => row.pid))
  for (const pid of moved.keys()) if (!live.has(pid)) moved.delete(pid)
  const changed = []
  const promoted = []
  const niced = []
  const ancestors = ancestorsIn(rows)
  const shownTree = new Set(rows.filter((row) => onScreen(row, ancestors(row), shown)).map((row) => row.pid))
  const lifts = (row) => shownTree.has(row.pid)
  // The device you just put on screen first: a pass after a simulator boots demotes ~100 of its
  // processes, and the lift used to wait behind them (12-14: seconds on a loaded Mac).
  const plan = [
    ...toPromote(rows, pinned, shown).filter(lifts).map((row) => [row, '-B', promoted]),
    ...toDemote(rows, pinned, shown).map((row) => [row, '-b', changed]),
    ...toNice(rows, pinned, shown).map((row) => [row, 'nice', niced]),
    ...toPromote(rows, pinned, shown).filter((row) => !lifts(row)).map((row) => [row, '-B', promoted]),
  ].filter(([row, flag]) => {
    // The device you just put on screen changes at once, however young its processes are.
    if (row.ageS < MIN_AGE_S && !(flag === '-B' && lifts(row))) return false
    // Keyed with the flag: a job demoted before it took a heavy slot must still be promoted.
    return moved.get(row.pid) !== `${flag} ${row.args}`
  })
  const apply = async ([row, flag, list]) => {
    // Another user's process (the list holds every user's) is refused with "not permitted": it is
    // remembered, so it is not tried every pass. Any other failure (a timeout on a loaded Mac, a
    // process that ended) is tried again next pass.
    const result =
      flag === 'nice'
        ? await niceOne(row.pid)
        : await run('/usr/sbin/taskpolicy', [flag, '-p', String(row.pid)], { timeout: CALL_TIMEOUT_MS }).then(
            () => 'ok',
            (error) => (/not permitted/i.test(String(error?.stderr ?? '')) ? 'refused' : 'failed'),
          )
    if (result !== 'failed') moved.set(row.pid, `${flag} ${row.args}`)
    if (result === 'ok') list.push(row.name)
  }
  // A few at a time, in plan order: one after another, ~100 calls took seconds on a loaded Mac.
  for (let i = 0; i < plan.length; i += PARALLEL) await Promise.all(plan.slice(i, i + PARALLEL).map(apply))
  const summary = (names) => {
    const counts = new Map()
    for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
    return `${names.length}: ${[...counts].map(([name, n]) => `${name}×${n}`).join(' ')}`
  }
  if (changed.length) log(`background ${summary(changed)}`)
  if (niced.length) log(`nice ${summary(niced)}`)
  if (promoted.length) log(`normal ${summary(promoted)}`)
  return [...changed, ...niced.map((name) => `${name} (nice)`), ...promoted.map((name) => `${name} (normal)`)]
}

if (process.argv[1] && import.meta.url.endsWith(basename(process.argv[1]))) {
  if (process.argv.includes('--once')) {
    console.log((await pass()).join('\n') || 'nothing to change')
  } else {
    log('start')
    // A pass every 5 s, and one at once when Session Board puts another device on screen, so the
    // one you look at is lifted (and the one you left goes back to the band) without the wait.
    const waiter = shownWaiter(EVERY_MS)
    try {
      mkdirSync(dirname(SHOWN_FILE), { recursive: true })
      // Any change in the folder: the board writes <file>.<pid>.tmp and renames it, and macOS may
      // report that rename under the temporary name only.
      watch(dirname(SHOWN_FILE), (_event, file) => {
        if (!file || String(file).startsWith(basename(SHOWN_FILE))) waiter.changed()
      }).on('error', () => undefined)
    } catch (error) {
      log(`cannot watch ${SHOWN_FILE}: ${error.message}`)
    }
    for (;;) {
      waiter.passStarts()
      await pass().catch((error) => log(`pass failed: ${error.message}`))
      await waiter.wait()
    }
  }
}
