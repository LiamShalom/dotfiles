import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { finishArgs } from './agy-run.mjs'

const RUN = join(dirname(fileURLToPath(import.meta.url)), 'agy-run.mjs')

// A stand-in for agy: writes a transcript for its prompt, optionally a finish call, then hangs
// the way agy does while a background task it started is still alive.
function fakeAgy(dir, { finish, exitAfter, stubborn, reply = 'fixed', delay = 300 }) {
  const bin = join(dir, `fake-agy-${reply}.mjs`)
  writeFileSync(bin, `
import { mkdirSync, appendFileSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
const prompt = process.argv[process.argv.indexOf('-p') + 1]
const conv = process.env.FAKE_CONV || 'conv-1'
const logs = join(process.env.AGY_BRAIN_DIR, conv, '.system_generated', 'logs')
mkdirSync(logs, { recursive: true })
const file = join(logs, 'transcript_full.jsonl')
const now = () => new Date().toISOString()
appendFileSync(file, JSON.stringify({ step_index: 0, created_at: now(), content: '<USER_REQUEST>\\n' + prompt }) + '\\n')
${finish ? `setTimeout(() => appendFileSync(file, JSON.stringify({ step_index: 1, created_at: now(), tool_calls: [{ name: 'finish', args: { status: 'done', reply: '${reply}' } }] }) + '\\n'), ${delay})` : ''}
${stubborn ? `const c = spawn('/bin/sh', ['-c', 'trap "" TERM; echo $$ > ' + JSON.stringify(process.env.FAKE_PIDFILE) + '; while :; do sleep 1; done'], { detached: true, stdio: 'ignore' }); c.unref()` : ''}
${exitAfter ? `setTimeout(() => { process.stdout.write(JSON.stringify({ status: 'SUCCESS', conversation_id: 'conv-1', structured_output: { status: 'done', reply: 'own' } })); process.exit(0) }, ${exitAfter})` : 'setInterval(() => {}, 1000)'}
`)
  chmodSync(bin, 0o755)
  return bin
}

function run(dir, bin, { idleMs = 60_000, timeoutMs = 60_000, prompt = 'Liam put :eyes: on job-42', env = {} } = {}) {
  const idFile = join(dir, 'id')
  const r = spawnSync(process.execPath, [RUN, '--timeout-ms', String(timeoutMs), '--idle-ms', String(idleMs), '--id-file', idFile, '--', process.execPath, bin, '-p', prompt], {
    encoding: 'utf8', timeout: 30_000,
    env: { ...process.env, AGY_BRAIN_DIR: join(dir, 'brain'), AGY_RUN_FINISH_GRACE_MS: '500', AGY_RUN_POLL_MS: '200', ...env },
  })
  return { out: JSON.parse(r.stdout), id: readFileSync(idFile, 'utf8'), ms: r }
}

test('returns the finish call when agy hangs after finishing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-run-'))
  const { out, id } = run(dir, fakeAgy(dir, { finish: true }))
  assert.equal(out.status, 'SUCCESS')
  assert.deepEqual(out.structured_output, { status: 'done', reply: 'fixed' })
  assert.equal(out.conversation_id, 'conv-1')
  assert.equal(id, 'conv-1')
})

test('stops a run that makes no progress and keeps its conversation id', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-run-'))
  const { out, id } = run(dir, fakeAgy(dir, { finish: false }), { idleMs: 1_500 })
  assert.equal(out.status, 'IDLE_TIMEOUT')
  assert.equal(out.conversation_id, 'conv-1')
  assert.equal(id, 'conv-1')
})

test('passes agy own output through when it exits on its own', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-run-'))
  const { out } = run(dir, fakeAgy(dir, { finish: false, exitAfter: 400 }))
  assert.deepEqual(out.structured_output, { status: 'done', reply: 'own' })
})

test('ignores a finish call from an earlier turn of a resumed conversation', () => {
  const since = Date.parse('2026-12-11T18:00:00Z')
  const steps = [
    { created_at: '2026-12-11T17:00:00Z', tool_calls: [{ name: 'finish', args: { status: 'old' } }] },
    { created_at: '2026-12-11T18:05:00Z', tool_calls: [{ name: 'run_command', args: {} }] },
  ]
  assert.equal(finishArgs(steps, since), null)
  steps.push({ created_at: '2026-12-11T18:06:00Z', tool_calls: [{ name: 'finish', args: { status: 'new' } }] })
  assert.deepEqual(finishArgs(steps, since), { status: 'new' })
})

test('two runs whose prompts share a long opening each get their own result', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-run-'))
  const shared = 'x'.repeat(400)
  const start = (job, delay) => new Promise((resolve) => {
    const child = spawn(process.execPath, [RUN, '--timeout-ms', '60000', '--idle-ms', '60000', '--', process.execPath, fakeAgy(dir, { finish: true, reply: job, delay }), '-p', `${shared} job ${job}`], {
      env: { ...process.env, AGY_BRAIN_DIR: join(dir, 'brain'), AGY_RUN_FINISH_GRACE_MS: '500', AGY_RUN_POLL_MS: '200', FAKE_CONV: `conv-${job}` },
    })
    let out = ''
    child.stdout.on('data', (d) => { out += d })
    child.on('close', () => resolve(JSON.parse(out)))
  })
  const [a, z] = await Promise.all([start('A', 2_000), start('Z', 200)])
  assert.equal(a.conversation_id, 'conv-A')
  assert.equal(a.structured_output.reply, 'A')
  assert.equal(z.conversation_id, 'conv-Z')
  assert.equal(z.structured_output.reply, 'Z')
})

test('stops a background task that ignores SIGTERM and outlives agy', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-run-'))
  const pidFile = join(dir, 'stubborn.pid')
  const { out } = run(dir, fakeAgy(dir, { finish: true, stubborn: true }), { env: { FAKE_PIDFILE: pidFile } })
  assert.equal(out.status, 'SUCCESS')
  const pid = Number(readFileSync(pidFile, 'utf8'))
  let alive = true
  try { process.kill(pid, 0) } catch { alive = false }
  if (alive) try { process.kill(pid, 'SIGKILL') } catch {}
  assert.equal(alive, false)
})
