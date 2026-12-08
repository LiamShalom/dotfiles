import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import test from 'node:test'
import { READER_MAX_S, SLOW_MS, WALKER_MAX_S, culprits, incidentPass, launchLatency, nextState, programs, starters, sweep } from './perf-guard.mjs'
import { etimeSeconds, parseLong, parsePs, programName } from './proc-list.mjs'

const proc = (pid, ppid, cmd, ageSec = 5) => ({ pid, ppid, rssKB: 1000, ageSec, cmd })

test('the 12-08 whole-home find and a stuck ps are stopped; young or ordinary work is not', () => {
  const procs = [
    proc(28350, 28343, 'bfs -S dfs /Users/liamshalom /private/tmp /tmp -name string-index.json -mmin -30', 2 * 3600 + 45 * 60),
    proc(2, 1, '/bin/ps -axww -o pid=,ppid=,command=', READER_MAX_S + 60),
    proc(3, 1, 'pgrep -f xcodebuild.*-derivedDataPath', READER_MAX_S + 1),
    proc(4, 1, 'ugrep -G --ignore-files --hidden -r foo .', 70),
    proc(5, 1, 'find . -name x', WALKER_MAX_S - 1),
    proc(6, 1, 'node /x/next dev', 99999),
    proc(7, 1, 'ps -o pid= -p 1', 10),
    proc(8, process.pid, 'find / -name x', 99999),
    proc(9, 1, 'lsof -r 5 -i', 99999),
    proc(10, 1, 'mdfind -live kind:pdf', 99999),
  ]
  assert.deepEqual(culprits(procs).map((p) => [p.pid, p.name]), [[28350, 'bfs'], [2, 'ps'], [3, 'pgrep']])
})

test('two slow checks open an incident, three normal ones close it, evidence repeats at most every 10 min', () => {
  let s = { slowRun: 0, okRun: 0, openSince: 0 }
  let r = nextState(s, SLOW_MS + 1, 1000)
  assert.equal(r.event, null)
  assert.equal(r.evidenceDue, false)
  r = nextState(r.state, 40_000, 31_000)
  assert.equal(r.event, 'open')
  assert.equal(r.evidenceDue, true)
  r.state.lastEvidence = 31_000
  r = nextState(r.state, 5000, 61_000)
  assert.equal(r.evidenceDue, false)
  assert.equal(r.state.worst, 40_000)
  r = nextState(r.state, 5000, 31_000 + 10 * 60_000)
  assert.equal(r.evidenceDue, true)
  for (const t of [1, 2]) {
    r = nextState(r.state, 4, 700_000 + t)
    assert.equal(r.event, null)
  }
  r = nextState(r.state, 4, 800_000)
  assert.equal(r.event, 'close')
  // One slow check between normal ones opens nothing.
  r = nextState({ slowRun: 0, okRun: 5, openSince: 0 }, SLOW_MS, 0)
  r = nextState(r.state, 3, 1)
  assert.equal(r.state.openSince, 0)
})

test('starters groups the processes that appeared by their parent', () => {
  const before = [proc(1, 0, 'launchd'), proc(10, 1, '/bin/zsh -c statusline')]
  const after = [...before, proc(11, 10, 'recompact statusline'), proc(12, 10, 'sed -n s/x/y/'), proc(13, 10, 'uname -m'), proc(20, 1, 'gh pr checks 1')]
  const rows = starters(before, after)
  assert.equal(rows[0].parent, '/bin/zsh -c statusline')
  assert.equal(rows[0].count, 3)
  assert.deepEqual([...rows[0].examples], ['recompact', 'sed', 'uname'])
  assert.equal(rows[1].count, 1)
  assert.deepEqual(programs(after, 2), [['launchd', 1], ['zsh', 1]])
})

test('an incident pass writes evidence and, in a dry run, stops nothing', async () => {
  const lists = [
    [proc(1, 0, 'launchd'), proc(50, 1, 'find /Users/me -name x', WALKER_MAX_S + 1)],
    [proc(1, 0, 'launchd'), proc(50, 1, 'find /Users/me -name x', WALKER_MAX_S + 11), proc(51, 1, 'sleep 10')],
  ]
  const pass = await incidentPass(9000, { kill: false, wait: async () => {}, list: () => lists.shift() })
  assert.match(pass.summary, /^9000 ms to start a process; 3 processes; top starter: 1 from launchd; would stop 1$/)
  assert.match(pass.text, /Would stop:\n {2}50 {2}find running 10 min/)
  assert.deepEqual(pass.stopped, [])
})

test('an incident pass stops a real runaway walker', async () => {
  const child = spawn('/bin/sleep', ['60'])
  const list = () => [proc(1, 0, 'launchd'), proc(child.pid, 1, '/usr/bin/find /Users/me -name x', WALKER_MAX_S + 60)]
  const exited = new Promise((resolve) => child.on('exit', (_code, signal) => resolve(signal)))
  const pass = await incidentPass(5000, { wait: async () => {}, list })
  assert.equal(pass.stopped.length, 1)
  assert.equal(await exited, 'SIGTERM')
})

test('a sweep outside an incident stops a real stuck ps and leaves young work alone', async () => {
  const child = spawn('/bin/sleep', ['60'])
  const young = spawn('/bin/sleep', ['60'])
  const list = () => [proc(1, 0, 'launchd'), proc(child.pid, 1, '/bin/ps -axww', READER_MAX_S + 60), proc(young.pid, 1, '/bin/ps -axww', 10)]
  const exited = new Promise((resolve) => child.on('exit', (_code, signal) => resolve(signal)))
  assert.equal(sweep({ list }), 'swept 1: ps×1')
  assert.equal(await exited, 'SIGTERM')
  assert.equal(young.exitCode, null)
  young.kill()
  assert.equal(sweep({ list: () => [proc(1, 0, 'launchd')] }), null)
  assert.equal(sweep({ list: () => { throw new Error('ETIMEDOUT') } }), null)
})

test('a process it cannot signal is reported as not stopped', async () => {
  const list = () => [proc(1, 0, 'launchd'), proc(4999999, 1, 'find / -name x', WALKER_MAX_S + 60)]
  const pass = await incidentPass(5000, { wait: async () => {}, list })
  assert.deepEqual(pass.stopped, [])
  assert.match(pass.summary, /stopped 0, could not stop 1$/)
  assert.match(pass.text, /Stopped:\n\nCould not stop[^\n]*\n {2}4999999 {2}find running/)
})

test('a process list that does not answer gives a note instead of a crash', async () => {
  const pass = await incidentPass(5000, { wait: async () => {}, list: () => { throw new Error('ETIMEDOUT') } })
  assert.match(pass.text, /The process list did not answer: ETIMEDOUT/)
})

test('launchLatency times a real process start', async () => {
  const ms = await launchLatency()
  assert.ok(ms >= 0 && ms < 30_000)
})

test('proc-list reads the helper --long form, rejects the old form, and reads ps', () => {
  const now = 1_800_000_000
  const long = parseLong(`1 0 0 ${now - 3600} /sbin/launchd\n42 1 2048 ${now - 90} find / -name x\n43 1 0 0 (bash)\n`, now)
  assert.deepEqual(long, [
    { pid: 1, ppid: 0, rssKB: 0, ageSec: 3600, cmd: '/sbin/launchd' },
    { pid: 42, ppid: 1, rssKB: 2048, ageSec: 90, cmd: 'find / -name x' },
    { pid: 43, ppid: 1, rssKB: 0, ageSec: 0, cmd: '(bash)' },
  ])
  assert.equal(parseLong('1 0 /sbin/launchd\n42 1 find / -name x\n'), null)
  assert.deepEqual(parsePs('  42     1  2048 01-02:03:04 find / -name x\n'), [{ pid: 42, ppid: 1, rssKB: 2048, ageSec: 93784, cmd: 'find / -name x' }])
  assert.equal(etimeSeconds('05:06'), 306)
  assert.equal(programName('/usr/bin/find ~ -name x'), 'find')
  assert.equal(programName('(bash)'), 'bash')
})
