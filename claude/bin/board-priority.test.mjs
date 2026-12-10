import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clampedDaemon, toDemote, toNice, toPromote, unclampDaemon } from './board-priority.mjs'

const slotArgs = 'lockf -s -t 0 /tmp/agent-heavy-501/slot.2 /bin/sh -c : > "$1"; exec "$@" sh /tmp/agent-heavy-501/started.1 /tmp/agent-heavy-501/queued.1 npm run build:packages'
const rows = [
  { pid: 10, ppid: 1, name: 'claude', args: 'claude' },
  { pid: 11, ppid: 10, name: 'zsh', args: 'zsh -c heavy npm run build:packages' },
  { pid: 12, ppid: 11, name: 'bash', args: '/bin/bash /Users/x/.claude/bin/heavy npm run build:packages' },
  { pid: 13, ppid: 12, name: 'lockf', args: slotArgs },
  { pid: 14, ppid: 13, name: 'npm', args: 'npm run build:packages' },
  { pid: 15, ppid: 14, name: 'node', args: 'node tsc -b' },
  { pid: 20, ppid: 10, name: 'zsh', args: 'zsh -c npx vitest run a.test.ts' },
]
const pids = (list) => list.map((row) => row.pid).sort((a, b) => a - b)

test('a job holding a heavy slot runs at normal priority, with everything under it', () => {
  assert.deepEqual(pids(toPromote(rows)), [13, 14, 15])
})

test('other session work gets the lower CPU priority; the queued waiter keeps normal so its slot job starts there', () => {
  assert.deepEqual(pids(toNice(rows)), [11, 20])
})

test('a lockf that is not a heavy slot is not promoted', () => {
  const other = [{ pid: 30, ppid: 10, name: 'lockf', args: 'lockf /tmp/something.lock make' }, rows[0]]
  assert.deepEqual(pids(toPromote(other)), [])
  assert.deepEqual(pids(toNice(other)), [30])
})

test('a targeted test run or type check runs at normal priority, with its workers', () => {
  const runs = [
    rows[0],
    { pid: 40, ppid: 10, name: 'zsh', args: 'zsh -c npx vitest run a.test.ts' },
    { pid: 41, ppid: 40, name: 'npm', args: 'npm exec vitest run a.test.ts' },
    { pid: 42, ppid: 41, name: 'node', args: 'node /w/node_modules/.bin/vitest run a.test.ts' },
    { pid: 43, ppid: 42, name: 'node', args: '/opt/homebrew/bin/node --require /w/node_modules/vitest/suppress-warnings.cjs /w/node_modules/vitest/dist/workers/forks.js' },
    { pid: 50, ppid: 10, name: 'tsc', args: '/w/node_modules/@typescript/typescript-darwin-arm64/lib/tsc -p tsconfig.json --noEmit' },
    { pid: 51, ppid: 10, name: 'node', args: 'node /w/node_modules/.bin/playwright test e2e/a.spec.ts' },
    { pid: 60, ppid: 10, name: 'tsc', args: '/w/node_modules/@typescript/typescript-darwin-arm64/lib/tsc --lsp --stdio' },
  ]
  assert.deepEqual(pids(toPromote(runs)), [42, 43, 50, 51])
  assert.deepEqual(pids(toNice(runs)), [40, 60])
})

test('all work of a pinned session runs at normal priority; other sessions get the lower CPU priority', () => {
  const two = [
    ...rows,
    { pid: 70, ppid: 1, name: 'claude', args: 'claude bg-spare' },
    { pid: 71, ppid: 70, name: 'zsh', args: 'zsh -c npm run build' },
    { pid: 72, ppid: 71, name: 'node', args: 'node next-server' },
  ]
  const pinned = new Set([70])
  assert.deepEqual(pids(toPromote(two, pinned)), [13, 14, 15, 71, 72])
  assert.deepEqual(pids(toNice(two, pinned)), [11, 20])
  assert.deepEqual(pids(toNice(two)), [11, 20, 71, 72])
})

test('a Claude daemon in the background band is reported', () => {
  const daemon = { pid: 80, ppid: 1, name: 'claude', args: '/u/.local/bin/claude daemon run --origin transient', pri: 4 }
  assert.equal(clampedDaemon([rows[0], daemon])?.pid, 80)
  assert.equal(clampedDaemon([rows[0], { ...daemon, pri: 31 }]), undefined)
})

const io = (over = {}) => ({ stop: async () => {}, alive: () => false, start: async () => {}, daemon: async () => ({ pid: 90, pri: 31 }), sleep: async () => {}, ...over })

test('a clamped daemon restarts at normal priority', async () => {
  assert.match(await unclampDaemon(80, io()), /^restarted .* as 90 at normal priority/)
})

test('a stop that errors still restarts when the old daemon is gone', async () => {
  let started = false
  const result = await unclampDaemon(80, io({ stop: async () => { throw new Error('timeout') }, start: async () => { started = true } }))
  assert.equal(started, true)
  assert.match(result, /^restarted/)
})

test('no new daemon starts while the old one still runs', async () => {
  let started = false
  const result = await unclampDaemon(80, io({ alive: () => true, waitMs: 300, start: async () => { started = true } }))
  assert.equal(started, false)
  assert.match(result, /^WARNING .*did not stop/)
})

test('a failed start rejects instead of crashing, and a daemon that is missing or still throttled is reported', async () => {
  await assert.rejects(unclampDaemon(80, io({ start: async () => { throw new Error('ENOENT') } })), /ENOENT/)
  assert.match(await unclampDaemon(80, io({ daemon: async () => undefined })), /^WARNING .*no daemon runs/)
  assert.match(await unclampDaemon(80, io({ daemon: async () => ({ pid: 91, pri: 4 }) })), /^WARNING .*background priority/)
})

test('a job sent to the Mac Studio runs its staging and copy-back at normal priority', () => {
  const remote = [
    rows[0],
    { pid: 80, ppid: 10, name: 'bash', args: '/bin/bash /Users/x/.claude/bin/heavy --pool xcode xcodebuild test' },
    { pid: 81, ppid: 80, name: 'node', args: 'node /Users/x/dotfiles/claude/bin/heavy-remote.mjs --pool xcode --started /tmp/agent-heavy-501/started.80 -- xcodebuild test' },
    { pid: 82, ppid: 81, name: 'sh', args: "sh -c ssh studio helper collect 1 | tar -xf - -C /tmp/back" },
    { pid: 83, ppid: 82, name: 'tar', args: 'tar -xf - -C /tmp/back' },
  ]
  assert.deepEqual(pids(toPromote(remote)), [81, 82, 83])
  assert.deepEqual(pids(toNice(remote)), [])
})

test("a new worktree's checkout runs at normal priority; other git work gets the lower CPU priority", () => {
  const add = '/opt/homebrew/bin/git -c core.fsmonitor= -c core.hooksPath=/dev/null -c checkout.workers=16 worktree add -B worktree-fix+x /Users/x/repo/.claude/worktrees/fix+x origin/main'
  const checkout = [
    { pid: 10, ppid: 1, name: 'claude', args: 'claude bg-spare --bg-spare /tmp/cc-daemon-501/x/spare/a.claim.sock' },
    { pid: 80, ppid: 10, name: 'git', args: add },
    { pid: 81, ppid: 80, name: 'git', args: '/opt/homebrew/opt/git/libexec/git-core/git reset --hard --no-recurse-submodules' },
    { pid: 82, ppid: 81, name: 'git', args: '/opt/homebrew/opt/git/libexec/git-core/git checkout--worker' },
    // An orphan left by a failed EnterWorktree: launchd is its parent.
    { pid: 83, ppid: 1, name: 'git', args: '/opt/homebrew/opt/git/libexec/git-core/git reset --hard --no-recurse-submodules' },
    { pid: 90, ppid: 10, name: 'zsh', args: 'zsh -c git status' },
    { pid: 91, ppid: 90, name: 'git', args: 'git status --short' },
    { pid: 92, ppid: 90, name: 'git', args: 'git -C /Users/x/repo grep -n worktree add origin/main' },
  ]
  assert.deepEqual(pids(toPromote(checkout)), [80, 81, 82, 83])
  assert.deepEqual(pids(toNice(checkout)), [90, 91, 92])
})

test('session work is never moved to the background band; simulators, the Docker VM and detached Gradle are', () => {
  const mixed = [
    ...rows,
    { pid: 100, ppid: 1, name: 'launchd_sim', args: '/Library/Developer/CoreSimulator/launchd_sim /x' },
    { pid: 101, ppid: 100, name: 'SpringBoard', args: 'SpringBoard' },
    { pid: 110, ppid: 1, name: 'com.apple.Virtualization.VirtualMachine', args: 'com.apple.Virtualization.VirtualMachine' },
    { pid: 120, ppid: 1, name: 'java', args: 'java org.gradle.launcher.daemon.bootstrap.GradleDaemon 8.9' },
    { pid: 130, ppid: 1, name: 'Google Chrome', args: '/Applications/Google Chrome.app/x --user-data-dir=/Users/x/.cache/agent-chrome/profile' },
    { pid: 131, ppid: 130, name: 'Google Chrome Helper', args: 'helper --user-data-dir=/Users/x/.cache/agent-chrome/profile' },
  ]
  assert.deepEqual(pids(toDemote(mixed)), [100, 101, 110, 120])
  assert.deepEqual(pids(toNice(mixed)), [11, 20, 130, 131])
})

test('a heavy-queue waiter and a package runner starting tests are never niced, so their jobs start at normal priority', () => {
  const waiting = [
    rows[0],
    { pid: 140, ppid: 10, name: 'zsh', args: 'zsh -c heavy npm run build:packages' },
    { pid: 141, ppid: 140, name: 'bash', args: '/bin/bash /Users/x/.claude/bin/heavy npm run build:packages' },
    { pid: 142, ppid: 141, name: 'sleep', args: 'sleep 5' },
    { pid: 150, ppid: 10, name: 'zsh', args: 'zsh -c npx vitest run a.test.ts' },
    { pid: 151, ppid: 150, name: 'npm', args: 'npm exec vitest run a.test.ts' },
    { pid: 160, ppid: 10, name: 'npm', args: 'npm run lint' },
    { pid: 170, ppid: 10, name: 'npm', args: 'npm run test:run' },
    { pid: 171, ppid: 10, name: 'npm', args: 'npm run typecheck:tests' },
  ]
  assert.deepEqual(pids(toNice(waiting)), [140, 150, 160])
  assert.deepEqual(pids(toDemote(waiting)), [])
})
