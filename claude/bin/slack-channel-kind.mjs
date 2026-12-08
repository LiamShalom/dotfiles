#!/usr/bin/env node
// Prints "team" for a channel of SideShift's own Slack that no outside party can read (not Slack
// Connect, no guests), else "shared". Unknown counts as shared. Cached 6 hours per channel, since
// slack-as-liam asks on every post. Any account's data may go in a team channel (Liam, 12-08).
import { readFileSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'

const CACHE = join(process.env.HOME, '.claude/state/slack-channel-kind.json')
const TTL = 6 * 3600_000

export async function channelKind(channel, { fresh = false } = {}) {
  if (!/^[CG][A-Z0-9]{6,}$/.test(String(channel))) return 'shared'
  let cache = {}
  try { cache = JSON.parse(readFileSync(CACHE, 'utf8')) } catch {}
  const hit = cache[channel]
  if (!fresh && hit && Date.now() - hit.at < TTL) return hit.kind
  let kind = 'shared'
  try {
    const token = execFileSync('security', ['find-generic-password', '-s', 'claude-slack-user-token', '-w'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    const get = async (method, query) => (await fetch(`https://slack.com/api/${method}?${new URLSearchParams(query)}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) })).json()
    const info = await get('conversations.info', { channel })
    const c = info.channel ?? {}
    if (info.ok && !c.is_ext_shared && !c.is_pending_ext_shared && !c.is_shared) {
      let guest = false, cursor = '', complete = false
      for (let page = 0; page < 20 && !guest; page++) {
        const m = await get('conversations.members', { channel, limit: '200', ...(cursor ? { cursor } : {}) })
        if (!m.ok) break
        for (const user of m.members ?? []) {
          const u = await get('users.info', { user })
          if (!u.ok || u.user?.is_restricted || u.user?.is_ultra_restricted || u.user?.is_stranger) { guest = true; break }
        }
        cursor = m.response_metadata?.next_cursor ?? ''
        if (!cursor) { complete = true; break }
      }
      if (complete && !guest) kind = 'team'
    }
  } catch { kind = 'shared' }
  cache[channel] = { kind, at: Date.now() }
  try { mkdirSync(dirname(CACHE), { recursive: true }); writeFileSync(CACHE, `${JSON.stringify(cache, null, 2)}\n`) } catch {}
  return kind
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.write(`${await channelKind(process.argv[2], { fresh: process.argv.includes('--fresh') })}\n`)
}
