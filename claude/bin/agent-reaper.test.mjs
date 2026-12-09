import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { carryNudged, chatStatuses, nudgeText, orphans, paneTabIds, stalledChats } from './agent-reaper.mjs'

const MIN = 60e3
const now = Date.parse('2026-11-19T22:30:00Z')
const chat = (over) => ({ id: 'aaaa1111', pid: 1, name: 'chat', status: 'shell', statusAt: now - 50 * MIN, jobState: 'working', jobAt: now - 50 * MIN, ...over })

test('a chat parked on its own shell, still Working, quiet past the limit, is stalled', () => {
  assert.deepEqual(stalledChats([chat()], now, 45 * MIN).map((c) => c.id), ['aaaa1111'])
})

test('busy, idle, blocked, recent or freshly updated chats are not stalled', () => {
  const chats = [
    chat({ id: 'busy', status: 'busy' }),
    chat({ id: 'idle', status: 'idle' }),
    chat({ id: 'blocked', jobState: 'blocked' }),
    chat({ id: 'recent', statusAt: now - 20 * MIN, jobAt: now - 20 * MIN }),
    // its job state moved on (a subagent reported) after the turn ended
    chat({ id: 'jobmoved', jobAt: now - 5 * MIN }),
  ]
  assert.deepEqual(stalledChats(chats, now, 45 * MIN), [])
})

test('one nudge per stretch: the same statusAt is not nudged twice, a new stretch is', () => {
  const c = chat()
  assert.deepEqual(stalledChats([c], now, 45 * MIN, { aaaa1111: c.statusAt }), [])
  const later = chat({ statusAt: now - 46 * MIN, jobAt: now - 46 * MIN })
  assert.equal(stalledChats([later], now, 45 * MIN, { aaaa1111: c.statusAt }).length, 1)
})

test('a run that misses the chat does not lead to a second nudge for the same stretch', () => {
  const c = chat()
  let memory = { aaaa1111: c.statusAt }
  memory = carryNudged(memory, [], now) // ps failed: no chats seen
  assert.deepEqual(stalledChats([c], now + 5 * MIN, 45 * MIN, memory), [])
  // a new stretch drops the old entry, and an entry over a week old goes
  assert.deepEqual(carryNudged(memory, [chat({ statusAt: now })], now), {})
  assert.deepEqual(carryNudged(memory, [], now + 8 * 86400e3), {})
})

test('chatStatuses joins live registry entries with their job state', () => {
  const dir = mkdtempSync(join(tmpdir(), 'reaper-'))
  const reg = join(dir, 'sessions')
  const jobs = join(dir, 'jobs')
  mkdirSync(reg)
  mkdirSync(join(jobs, 'aaaa1111'), { recursive: true })
  writeFileSync(join(reg, '10.json'), JSON.stringify({ pid: 10, jobId: 'aaaa1111', name: 'melaxin', status: 'shell', statusUpdatedAt: 5, cwd: '/x' }))
  writeFileSync(join(reg, '11.json'), JSON.stringify({ pid: 11, jobId: 'dead', status: 'shell', statusUpdatedAt: 5 }))
  writeFileSync(join(reg, '12.json'), JSON.stringify({ pid: 12, status: 'busy' }))
  writeFileSync(join(reg, 'bad.json'), '{')
  writeFileSync(join(jobs, 'aaaa1111', 'state.json'), JSON.stringify({ state: 'working', updatedAt: '2026-11-19T14:18:28.760Z' }))
  const out = chatStatuses(new Set([10, 12]), reg, jobs)
  assert.deepEqual(out, [{ id: 'aaaa1111', pid: 10, name: 'melaxin', status: 'shell', statusAt: 5, jobState: 'working', jobAt: Date.parse('2026-11-19T14:18:28.760Z') }])
})

test('the nudge names the minutes and the conflicted-PR trap', () => {
  const t = nudgeText(50)
  assert.match(t, /50 min ago/)
  assert.match(t, /mergeStateStatus/)
})

test('the pane tabs are read from Session Board pane.json; a missing or broken file spares nothing', () => {
	const dir = mkdtempSync(join(tmpdir(), 'reaper-pane-'))
	const file = join(dir, 'pane.json')
	writeFileSync(file, JSON.stringify({ open: true, tabs: [{ id: 'AAA', owner: 'c1' }, { id: 'BBB', owner: null }, { owner: 'x' }] }))
	assert.deepEqual([...paneTabIds(file)], ['AAA', 'BBB'])
	writeFileSync(file, 'not json')
	assert.equal(paneTabIds(file).size, 0)
	assert.equal(paneTabIds(join(dir, 'missing.json')).size, 0)
})

test('a read-only Vercel CLI call left under launchd is an orphan; one with a live parent or vercel dev is not', () => {
	const native = '/opt/homebrew/lib/node_modules/vercel/node_modules/@vercel/vc-native-darwin-arm64/bin/vercel'
	const procs = [
		{ pid: 999901, ppid: 1, ageSec: 7200, cmd: `${native} inspect sideshift-web-git-x-side-shift.vercel.app --scope side-shift` },
		{ pid: 999902, ppid: 1, ageSec: 7200, cmd: 'node /opt/homebrew/bin/vercel logs https://x.vercel.app' },
		{ pid: 999903, ppid: 4242, ageSec: 7200, cmd: `${native} inspect x.vercel.app` },
		{ pid: 999904, ppid: 1, ageSec: 7200, cmd: 'node /opt/homebrew/bin/vercel dev' },
	]
	const found = orphans(procs)
	assert.deepEqual(found.map((o) => [o.pid, o.kind]), [[999901, 'vercel'], [999902, 'vercel']])
})

test('a pass whose ps fails is skipped: no state written, one SKIP line logged', async () => {
  const { copyFileSync, existsSync, readFileSync, chmodSync } = await import('node:fs')
  const { execFileSync } = await import('node:child_process')
  const { fileURLToPath } = await import('node:url')
  const dir = mkdtempSync(join(tmpdir(), 'reaper-ps-'))
  const ps = join(dir, 'ps')
  writeFileSync(ps, '#!/bin/sh\nexit 1\n')
  chmodSync(ps, 0o755)
  const src = readFileSync(fileURLToPath(new URL('./agent-reaper.mjs', import.meta.url)), 'utf8')
  const copy = join(dir, 'agent-reaper.mjs')
  writeFileSync(copy, src)
  copyFileSync(fileURLToPath(new URL('./proc-list.mjs', import.meta.url)), join(dir, 'proc-list.mjs'))
  // Neither the lock-free helper nor ps answers.
  execFileSync(process.execPath, [copy], { env: { ...process.env, HOME: dir, PROCS_HELPER: ps, PROC_LIST_PS: ps }, stdio: 'ignore', timeout: 60e3 })
  assert.equal(existsSync(join(dir, '.cache/agent-reaper/state.json')), false)
  assert.match(readFileSync(join(dir, '.claude/logs/agent-reaper.log'), 'utf8'), /SKIP pass: the process list is unavailable/)
})

test('deadPollers: a loop on task outputs that all ended 10+ min ago is dead; anything else stays', async () => {
  const { deadPollers } = await import('./agent-reaper.mjs')
  const shell = '/bin/zsh -c source /Users/x/.claude/shell-snapshots/snapshot-zsh-1-a.sh && setopt NO_EXTENDED_GLOB 2>/dev/null || true && eval '
  const T = '/private/tmp/claude-501/-Users-x/sess/tasks'
  const loop = (file) => `${shell}'until grep -q "^exit=" ${T}/${file}.output; do sleep 30; done' < /dev/null`
  const procs = [
    { pid: 10, ppid: 5, ageSec: 3600, cmd: loop('bended') },
    { pid: 11, ppid: 10, ageSec: 20, cmd: 'sleep 30' },
    { pid: 20, ppid: 5, ageSec: 3600, cmd: loop('brunning') },
    { pid: 30, ppid: 5, ageSec: 3600, cmd: loop('bjustended') },
    { pid: 40, ppid: 5, ageSec: 120, cmd: loop('bended') }, // too young
    { pid: 50, ppid: 1, ageSec: 3600, cmd: loop('bended') }, // orphan: the orphan rule's
    { pid: 60, ppid: 5, ageSec: 3600, cmd: `${shell}'until grep -q done ${T}/bended.output && grep -q done ${T}/brunning.output; do sleep 5; done'` },
    { pid: 70, ppid: 5, ageSec: 3600, cmd: `${shell}'grep -q x ${T}/bended.output'` }, // not a loop
    { pid: 80, ppid: 5, ageSec: 3600, cmd: `${shell}'until [ -s /tmp/out.json ]; do sleep 5; done'` }, // no task output
  ]
  const ends = {
    [`${T}/bended.output`]: { tail: 'heavy: stopped\n\n[exited with code 143]\n', mtimeMs: now - 60 * MIN },
    [`${T}/brunning.output`]: { tail: 'still going\n', mtimeMs: now - 60 * MIN },
    [`${T}/bjustended.output`]: { tail: '[exited with code 0]', mtimeMs: now - 2 * MIN },
  }
  const out = deadPollers(procs, now, (f) => ends[f] ?? null, 10 * MIN)
  assert.deepEqual(out.map((d) => d.pid), [10])
  assert.deepEqual(out[0].tree.map((q) => q.pid).sort(), [10, 11])
  assert.deepEqual(out[0].files, [`${T}/bended.output`])
})
