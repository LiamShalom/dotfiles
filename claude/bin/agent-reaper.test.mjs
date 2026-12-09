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
  for (const lib of ['proc-list.mjs', 'poll-loop.mjs']) copyFileSync(fileURLToPath(new URL(`./${lib}`, import.meta.url)), join(dir, lib))
  // Neither the lock-free helper nor ps answers.
  execFileSync(process.execPath, [copy], { env: { ...process.env, HOME: dir, PROCS_HELPER: ps, PROC_LIST_PS: ps }, stdio: 'ignore', timeout: 60e3 })
  assert.equal(existsSync(join(dir, '.cache/agent-reaper/state.json')), false)
  assert.match(readFileSync(join(dir, '.claude/logs/agent-reaper.log'), 'utf8'), /SKIP pass: the process list is unavailable/)
})

test('deadPollers: kills only a first loop that tests ended task files and can never end', async () => {
  const { deadPollers } = await import('./agent-reaper.mjs')
  const shell = '/bin/zsh -c source /Users/x/.claude/shell-snapshots/snapshot-zsh-1-a.sh && eval '
  const T = '/private/tmp/claude-501/-Users-x/sess/tasks'
  const proc = (pid, body, over = {}) => ({ pid, ppid: 5, ageSec: 3600, cmd: `${shell}'${body}' < /dev/null`, ...over })
  const procs = [
    proc(10, `until grep -q "^exit=" ${T}/bended.output; do sleep 30; done`),
    { pid: 11, ppid: 10, ageSec: 20, cmd: 'sleep 30' },
    proc(20, `until grep -q "^exit=" ${T}/brunning.output; do sleep 30; done`), // task still running
    proc(30, `until grep -q "^exit=" ${T}/bjustended.output; do sleep 30; done`), // ended 2 min ago
    proc(40, `until grep -q "^exit=" ${T}/bended.output; do sleep 30; done`, { ageSec: 120 }), // too young
    proc(50, `until grep -q "^exit=" ${T}/bended.output; do sleep 30; done`, { ppid: 1 }), // orphan rule's
    proc(60, `until [ -n "$(gh pr view 1)" ]; do sleep 30; done; tail -8 ${T}/bended.output`), // waits on gh
    proc(70, `until grep -q met ${T}/bended.output; do sleep 30; done`), // condition met: will end
    proc(80, `T=${T}; until grep -q finished $T/bended.output; do sleep 5; done`), // dir variable
    proc(90, `until curl -sf x; do sleep 2; done; until grep -q y ${T}/bended.output; do sleep 5; done`), // not first loop
  ]
  // each shell (but 10, which has one) sleeps in its loop right now
  for (const p of procs.filter((p) => p.pid % 10 === 0 && p.pid !== 10)) procs.push({ pid: p.pid + 1, ppid: p.pid, ageSec: 5, cmd: `sleep ${p.cmd.match(/do sleep (\d+)/)[1]}` })
  const ends = {
    [`${T}/bended.output`]: { tail: 'met\n\n[exited with code 143]\n', mtimeMs: now - 60 * MIN },
    [`${T}/brunning.output`]: { tail: 'still going\n', mtimeMs: now - 60 * MIN },
    [`${T}/bjustended.output`]: { tail: '[exited with code 0]', mtimeMs: now - 2 * MIN },
  }
  const run = (t) => (t.not ? !(t.pattern === 'met') : t.pattern === 'met')
  const out = deadPollers(procs, now, (f) => ends[f] ?? null, 10 * MIN, run, () => true, () => true)
  assert.deepEqual(out.map((d) => d.pid).sort((a, b) => a - b), [10, 80])
  assert.deepEqual(out.find((d) => d.pid === 10).tree.map((q) => q.pid).sort(), [10, 11])
  // a file some process still has open (a server the task started with &) is not final
  assert.deepEqual(deadPollers(procs, now, (f) => ends[f] ?? null, 10 * MIN, run, () => true, () => false), [])
  // a shell with no child, or one sleeping for another length, is not provably in the loop
  const bare = [proc(10, `until grep -q "^exit=" ${T}/bended.output; do sleep 30; done`)]
  assert.deepEqual(deadPollers(bare, now, (f) => ends[f] ?? null, 10 * MIN, run, () => true, () => true), [])
  bare.push({ pid: 11, ppid: 10, ageSec: 5, cmd: 'sleep 900' })
  assert.deepEqual(deadPollers(bare, now, (f) => ends[f] ?? null, 10 * MIN, run, () => true, () => true), [])
})

test('deadPollers leaves loops that can still end: break, exit, counters, timeout, a command first', async () => {
  const { deadPollers } = await import('./agent-reaper.mjs')
  const shell = '/bin/zsh -c source /Users/x/.claude/shell-snapshots/snapshot-zsh-1-a.sh && eval '
  const T = '/private/tmp/claude-501/-Users-x/sess/tasks'
  const wrap = (body) => `${shell}'${body.replace(/'/g, "'\\''")}' < /dev/null && pwd -P >| /tmp/x`
  const bodies = [
    `n=0; until grep -q nope ${T}/bended.output; do n=$((n+1)); [ $n -gt 10 ] && break; sleep 5; done`,
    `until grep -q nope ${T}/bended.output; do exit 0; sleep 5; done`,
    `until grep -q nope ${T}/bended.output; do if curl -sf x; then break; fi; sleep 5; done`,
    `timeout 600 bash -c 'until grep -q nope ${T}/bended.output; do sleep 5; done'`,
    `gh run watch 99 --exit-status || exit 1; until grep -q nope ${T}/bended.output; do sleep 5; done`,
    `until grep -qE "nope a\\.b" ${T}/bended.output; do sleep 5; done`,
    `printf '%s\\n' 'until grep -q nope ${T}/bended.output; do sleep 5; done' > /tmp/x.sh`,
    `until grep -q nope ${T}/bended.output; do sleep 5; done & npm run build`, // loop in the background
    `OUT="$(npm run build)"; until grep -q nope ${T}/bended.output; do sleep 5; done`, // runs first
    'R=`make`; until grep -q nope ' + T + '/bended.output; do sleep 5; done',
    `T=/live/tasks; until grep -q nope $T/bended.output; do sleep 5; done; echo "T=${T}"`, // T after the loop
    `until grep -q nope ${T}/bended.output; do sleep 5; done > /tmp/l & npm run build`, // background after a redirect
    `until grep -q nope ${T}/bended.output; do sleep 5; done 2>&1 & npm run build`,
    `while grep -q nope ${T}/bended.output; do sleep 5; done; sleep 5; npm run deploy`, // a sleep after the loop
    `until grep -q "build.done" ${T}/bended.output; do sleep 5; done`.replace('build.done', 'café'), // not ASCII
  ]
  const procs = bodies.map((b, i) => ({ pid: 100 + i, ppid: 5, ageSec: 3600, cmd: wrap(b) }))
  for (const p of [...procs]) procs.push({ pid: p.pid + 1000, ppid: p.pid, ageSec: 5, cmd: 'sleep 5' })
  // a piped loop: zsh forks a subshell with the same command line, which sleeps; the parent runs tee
  const piped = wrap(`until grep -q nope ${T}/bended.output; do sleep 7; done | tee /tmp/l; npm run deploy`)
  const looped = wrap(`until grep -q nope ${T}/bended.output; do sleep 7; done`) // same text, as if the parser missed the pipe
  procs.push({ pid: 400, ppid: 5, ageSec: 3600, cmd: piped }, { pid: 401, ppid: 400, ageSec: 3600, cmd: piped }, { pid: 402, ppid: 401, ageSec: 3, cmd: 'sleep 7' }, { pid: 403, ppid: 400, ageSec: 3600, cmd: 'tee /tmp/l' })
  procs.push({ pid: 500, ppid: 5, ageSec: 3600, cmd: looped }, { pid: 501, ppid: 500, ageSec: 3600, cmd: looped }, { pid: 502, ppid: 501, ageSec: 3, cmd: 'sleep 7' }, { pid: 503, ppid: 500, ageSec: 3600, cmd: 'tee /tmp/l' })
  procs.push({ pid: 200, ppid: 5, ageSec: 3600, cmd: wrap(`cd /tmp && T=${T}; until grep -q nope $T/bended.output; do sleep 30; done`) })
  procs.push({ pid: 201, ppid: 200, ageSec: 5, cmd: '/bin/sleep 30' })
  // the right loop, but the shell has a child other than sleep: it is not inside the loop now
  procs.push({ pid: 300, ppid: 5, ageSec: 3600, cmd: wrap(`until grep -q nope ${T}/bended.output; do sleep 30; done`) })
  procs.push({ pid: 301, ppid: 300, ageSec: 60, cmd: 'npm run deploy' })
  const ends = { [`${T}/bended.output`]: { tail: '[exited with code 1]\n', mtimeMs: now - 60 * MIN } }
  const out = deadPollers(procs, now, (f) => ends[f] ?? null, 10 * MIN, () => false, () => true, () => true)
  assert.deepEqual(out.map((d) => d.pid), [200])
  // a task file that is not plain ASCII text is never judged
  assert.deepEqual(deadPollers(procs, now, (f) => ends[f] ?? null, 10 * MIN, () => false, () => false, () => true), [])
})

test('appSimWhy: kept while its chat runs; goes an hour after the chat was first seen ended', async () => {
  const { appSimWhy } = await import('./agent-reaper.mjs')
  const H = 60 * MIN
  assert.equal(appSimWhy(true, 10 * H, undefined, now, H), false)
  assert.equal(appSimWhy(false, 3 * H, now - 5 * MIN, now, H), false) // handed off 3 h ago, chat just ended
  assert.match(appSimWhy(false, 3 * H, now - 61 * MIN, now, H), /chat ended/)
  assert.equal(appSimWhy(null, 3 * H, undefined, now, H), false) // unknown: old 4 h limit
  assert.match(appSimWhy(null, 5 * H, undefined, now, H), /app has sat open/)
})
