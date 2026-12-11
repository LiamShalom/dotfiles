#!/usr/bin/env node
// Runs `agy -p …` for the slack-eyes watcher and prints agy's JSON result, like agy itself.
//
// `agy -p` does not exit while a background task it started is alive (a dev server, a test
// run, a script that never closes its database pool), so a finished run could hang for hours
// and lose its answer. This wrapper watches the run's transcript instead:
// - once the model calls `finish`, it waits FINISH_GRACE_MS for agy to exit, then stops it and
//   prints the finish call's arguments as `structured_output`;
// - when the transcript has not changed for --idle-ms, it stops agy and reports IDLE_TIMEOUT;
// - it writes the conversation id to --id-file as soon as it knows it, so a stopped run can
//   still be resumed.
//
// Usage: agy-run.mjs --timeout-ms N --idle-ms N --id-file F -- <agy> <agy args…>
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const BRAIN = process.env.AGY_BRAIN_DIR || join(homedir(), '.gemini/antigravity-cli/brain')
const FINISH_GRACE_MS = Number(process.env.AGY_RUN_FINISH_GRACE_MS || 60_000)
const POLL_MS = Number(process.env.AGY_RUN_POLL_MS || 5_000)

const transcriptOf = (brain, id) => join(brain, id, '.system_generated/logs/transcript_full.jsonl')

/** The steps of a transcript, skipping lines that are not JSON yet (a line being written). */
export function readSteps(file) {
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split('\n').flatMap((line) => {
    try { return line ? [JSON.parse(line)] : [] } catch { return [] }
  })
}

/**
 * A new conversation, started at or after `since`, whose first message contains the whole
 * prompt. The watcher's prompts share long fixed openings, so a prefix can match another job's
 * run; the claim file stops two wrappers with the same prompt from taking one conversation.
 */
export function findConversation(brain, prompt, since, owner = String(process.pid)) {
  let dirs = []
  try { dirs = readdirSync(brain) } catch { return null }
  for (const id of dirs) {
    try { if (statSync(join(brain, id)).birthtimeMs < since - 5_000) continue } catch { continue }
    const first = readSteps(transcriptOf(brain, id))[0]
    if (!first || !String(first.content ?? '').includes(prompt)) continue
    const claim = join(brain, id, '.agy-run-claim')
    try { writeFileSync(claim, owner, { flag: 'wx' }); return id } catch {}
    try { if (readFileSync(claim, 'utf8') === owner) return id } catch {}
  }
  return null
}

/** The arguments of the first `finish` call made at or after `since`, or null. */
export function finishArgs(steps, since) {
  for (const step of steps) {
    if (Date.parse(step.created_at ?? '') < since - 1_000) continue
    const call = (step.tool_calls ?? []).find((c) => c?.name === 'finish')
    if (call?.args && typeof call.args === 'object') return call.args
  }
  return null
}

/** Every process below `root` as [pid, command], read from `ps`. */
export function descendants(root, table = execFileSync('/bin/ps', ['-A', '-o', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })) {
  const children = new Map()
  for (const line of table.split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)
    if (m) children.set(Number(m[2]), [...(children.get(Number(m[2])) ?? []), [Number(m[1]), m[3]]])
  }
  const out = []
  const walk = (pid) => { for (const c of children.get(pid) ?? []) { out.push(c); walk(c[0]) } }
  walk(root)
  return out
}

function parseArgs(argv) {
  const sep = argv.indexOf('--')
  const own = argv.slice(0, sep)
  const opt = (name, fallback) => { const i = own.indexOf(name); return i >= 0 ? own[i + 1] : fallback }
  return {
    timeoutMs: Number(opt('--timeout-ms', 4 * 3_600_000)),
    idleMs: Number(opt('--idle-ms', 30 * 60_000)),
    idFile: opt('--id-file', null),
    command: argv.slice(sep + 1),
  }
}

async function main() {
  const { timeoutMs, idleMs, idFile, command } = parseArgs(process.argv.slice(2))
  const [bin, ...args] = command
  const promptAt = args.indexOf('-p')
  const marker = promptAt >= 0 ? String(args[promptAt + 1] ?? '') : ''
  const resumeAt = args.indexOf('--resume')
  const started = Date.now()
  let conversationId = resumeAt >= 0 ? args[resumeAt + 1] : null
  if (conversationId && idFile) writeFileSync(idFile, conversationId)

  const child = spawn(bin, args, { detached: true, stdio: ['ignore', 'pipe', 'inherit'], env: process.env })
  let stdout = ''
  child.stdout.on('data', (chunk) => { stdout += chunk })
  const exited = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })))

  // agy starts background tasks in process groups of their own, and some outlive the shell that
  // started them (their parent becomes launchd), so every descendant seen is remembered with its
  // command and stopped only if that pid still runs the same command.
  const seen = new Map()
  const remember = () => { try { for (const [pid, command] of descendants(child.pid)) seen.set(pid, command) } catch {} }
  const stillSame = (pid) => { try { return execFileSync('/bin/ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).trim() === seen.get(pid) } catch { return false } }
  const stop = async () => {
    remember()
    try { process.kill(-child.pid, 'SIGTERM') } catch {}
    for (const pid of seen.keys()) if (stillSame(pid)) try { process.kill(pid, 'SIGTERM') } catch {}
    await Promise.race([exited, new Promise((r) => setTimeout(r, 10_000))])
    try { process.kill(-child.pid, 'SIGKILL') } catch {}
    for (const pid of seen.keys()) if (stillSame(pid)) {
      try { process.kill(-pid, 'SIGKILL') } catch {}
      try { process.kill(pid, 'SIGKILL') } catch {}
    }
  }
  const report = (result) => { process.stdout.write(JSON.stringify({ conversation_id: conversationId, ...result })); process.exit(0) }

  // A crash here must not leave agy running on its own.
  process.on('uncaughtException', (error) => { try { process.kill(-child.pid, 'SIGKILL') } catch {}; console.error(error); process.exit(1) })
  process.on('unhandledRejection', (error) => { try { process.kill(-child.pid, 'SIGKILL') } catch {}; console.error(error); process.exit(1) })
  let finishedAt = null
  let finish = null
  let lastChange = started
  let lastSize = -1
  for (;;) {
    const done = await Promise.race([exited, new Promise((r) => setTimeout(() => r(null), POLL_MS))])
    if (done) {
      // agy exited on its own: pass its own output through.
      if (stdout.trim()) { process.stdout.write(stdout); process.exit(done.code ?? 0) }
      if (finish) report({ status: 'SUCCESS', structured_output: finish, recovered: 'finish_without_output' })
      process.exit(done.code ?? 1)
    }
    const now = Date.now()
    remember()
    if (!conversationId && marker) {
      conversationId = findConversation(BRAIN, marker, started)
      if (conversationId && idFile) writeFileSync(idFile, conversationId)
    }
    if (conversationId) {
      const file = transcriptOf(BRAIN, conversationId)
      const size = existsSync(file) ? statSync(file).size : 0
      if (size !== lastSize) { lastSize = size; lastChange = now }
      if (!finish) {
        finish = finishArgs(readSteps(file), started)
        if (finish) finishedAt = now
      }
    }
    if (finish && now - finishedAt > FINISH_GRACE_MS) {
      await stop()
      report({ status: 'SUCCESS', structured_output: finish, recovered: 'stopped_after_finish' })
    }
    if (conversationId && now - lastChange > idleMs) {
      await stop()
      report({ status: 'IDLE_TIMEOUT', error: `agy made no progress for ${Math.round(idleMs / 60_000)} minutes` })
    }
    if (now - started > timeoutMs) {
      await stop()
      report({ status: 'TIMEOUT', error: `it ran past ${timeoutMs / 3_600_000} hours` })
    }
  }
}

const isMain = (() => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)) } catch { return false } })()
if (isMain) main()
