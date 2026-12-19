#!/usr/bin/env node
// Antigravity (agy) hook adapter: runs the Claude Code hooks in ~/.claude/hooks for an agy event.
// agy sends camelCase JSON (toolCall.name run_command, args.CommandLine) and reads its own output shapes;
// the Claude hooks read Claude's input (tool_name Bash, tool_input.command) and print Claude's output.
// This turns one into the other, so the hooks themselves stay the single copy.
//
// Usage (hooks.json): node ~/dotfiles/gemini/claude-hook.mjs session-start|prompt|pre-tool|post-invocation|stop
// Fails open: an adapter error never blocks agy. A pre-tool call it has nothing to say about answers
// "ask", which is agy's normal permission flow (agy denies the call when a pre-tool hook prints {}).
import { readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { checkReturnSummary } from './return-summary-check.mjs';

const HOOKS = process.env.CLAUDE_HOOKS_DIR ?? join(homedir(), '.claude', 'hooks');

// The Claude hooks each agy event runs, in the order Claude Code runs them (~/.claude/settings.json).
export const PLAN = {
  'session-start': [['bash', 'worktree-env-local.sh'], ['bash', 'session-start-off-main.sh']],
  'pre-tool:Bash': [
    ['bash', 'bash-gate.sh'],
    ['bash', 'prod-change-none-check.sh', /\bgh pr (create|edit)\b/],
    ['node', 'open-to-pane.mjs', /(?:^|\s)open\s|\bboard-browser\b/],
  ],
  'pre-tool:Edit': [['bash', 'config-intent-check.sh'], ['bash', 'no-tiktok-oembed-liveness.sh']],
  'post-invocation:Bash': [
    ['bash', 'push-preview-reminder.sh', /(^|[;&|\s])git( -C \S+)? push\b/],
    ['node', 'open-to-pane.mjs', /\bnode\s+\S*board-browser\.mjs(\s|$)/],
  ],
  stop: [['bash', 'ask-check.sh'], ['bash', 'test-before-reply.sh'], ['bash', 'finish-judge.sh']],
};

// agy tool call -> Claude tool name and input, for the tools a Claude hook checks.
export function claudeTool(call) {
  const a = call?.args ?? {};
  switch (call?.name) {
    case 'run_command': return { tool_name: 'Bash', tool_input: { command: a.CommandLine ?? '' } };
    case 'write_file': case 'write_to_file':
      return { tool_name: 'Write', tool_input: { file_path: a.Path ?? a.TargetFile ?? '', content: a.Content ?? a.CodeContent ?? '' } };
    case 'edit_file': case 'replace_file_content':
      return { tool_name: 'Edit', tool_input: { file_path: a.Path ?? a.TargetFile ?? '', old_string: a.Target ?? a.TargetContent ?? '', new_string: a.Replacement ?? a.ReplacementContent ?? '' } };
    default: return null;
  }
}

export function isT3Session(env = process.env) {
  if (env.T3CODE_THREAD_ID) return true;
  const geminiHome = env.GEMINI_HOME ?? '';
  return /(?:^|[\\/])\.t3[\\/]userdata[\\/]providers[\\/]antigravity(?:[\\/]|$)/.test(geminiHome);
}

function run([bin, file], input) {
  const t3Env = isT3Session() ? { T3CODE_THREAD_ID: process.env.T3CODE_THREAD_ID || 't3-antigravity' } : {};
  const res = spawnSync(bin, [join(HOOKS, file)], {
    input: JSON.stringify(input), encoding: 'utf8', timeout: 170_000, maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, ...t3Env, CLAUDE_CODE_ENTRYPOINT: process.env.CLAUDE_CODE_ENTRYPOINT || 'cli', AGY_HOOK: '1' },
  });
  let json = null;
  try { json = res.stdout?.trim() ? JSON.parse(res.stdout) : null; } catch {}
  return { code: res.status, stderr: String(res.stderr ?? '').trim(), json };
}

// Unwraps JSON-encoded string arg values that agy writes into transcript.jsonl (e.g. "\"ls\"").
function unwrapArgs(args) {
  if (!args || typeof args !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(args)) {
    if (typeof v === 'string' && ((v.startsWith('"') && v.endsWith('"')) || v.startsWith('{') || v.startsWith('['))) {
      try { out[k] = JSON.parse(v); continue; } catch {}
    }
    out[k] = v;
  }
  return out;
}

// Translates agy transcript.jsonl entries into Claude Code's JSONL transcript format so
// finish-judge.mjs can evaluate agy turns without duplicating the judge.
export function agyToClaudeTranscript(steps) {
  const out = [];
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (s.type === 'USER_INPUT' && s.source === 'USER_EXPLICIT') {
      const raw = String(s.content ?? '');
      const m = raw.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
      const text = (m ? m[1] : raw.replace(/<(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>[\s\S]*?<\/(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>/g, '')).trim();
      if (text) out.push({ type: 'user', uuid: String(s.step_index ?? i), message: { role: 'user', content: text } });
    } else if (s.type === 'PLANNER_RESPONSE') {
      const content = [];
      if (s.content) content.push({ type: 'text', text: String(s.content) });
      for (const tc of s.tool_calls ?? []) {
        const args = unwrapArgs(tc.args);
        const mapped = claudeTool({ name: tc.name, args });
        content.push(mapped
          ? { type: 'tool_use', name: mapped.tool_name, input: mapped.tool_input }
          : { type: 'tool_use', name: tc.name ?? 'tool', input: args });
      }
      if (content.length) out.push({ type: 'assistant', message: { role: 'assistant', content } });
    } else if (s.type === 'GENERIC') {
      out.push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: String(s.content ?? ''), is_error: s.status === 'ERROR' }] } });
    }
  }
  return out;
}

// Claude's notes for the model: additionalContext, systemMessage, and a block's reason.
const notesOf = (j) => [j?.hookSpecificOutput?.additionalContext, j?.systemMessage].filter(Boolean);
const system = (text) => ({ systemMessage: { systemMessage: text } });

// Session Board reads agy's last reply block alone for replySummary() and askIn(), so echoing
// only the last line after ask-check.sh would lose the lead and drop asks from Needs you.
export function adaptAskCheckForAgy(text) {
  return String(text ?? '').replace(
    /repeat the last line of your message(?:\s*\([^)]*\))?\s*word for word and nothing else/gi,
    'repeat your concise summary + actions (Lead, What changed, What I need from you / Actions: None) cleanly — never a bare single line',
  );
}

export function handle(mode, input) {
  const base = { session_id: `agy-${input.conversationId ?? 'unknown'}`, cwd: input.cwd, transcript_path: input.transcriptPath };

  if (mode === 'session-start') {
    const notes = PLAN[mode].flatMap((h) => notesOf(run(h, { ...base, hook_event_name: 'SessionStart', source: 'startup' }).json));
    return notes.length ? { injectSteps: notes.map(system) } : {};
  }

  if (mode === 'pre-tool') {
    const tool = claudeTool(input.toolCall);
    const steps = tool && PLAN[`pre-tool:${tool.tool_name === 'Write' ? 'Edit' : tool.tool_name}`];
    if (!steps) return { decision: 'ask' };
    let toolInput = tool.tool_input;
    const reasons = [];
    for (const h of steps) {
      if (h[2] && tool.tool_name === 'Bash' && !h[2].test(toolInput.command ?? '')) continue;
      const cwd = tool.tool_name === 'Bash' ? input.toolCall?.args?.Cwd || base.cwd : base.cwd;
      const r = run(h, { ...base, cwd, hook_event_name: 'PreToolUse', tool_name: tool.tool_name, tool_input: toolInput });
      const o = r.json?.hookSpecificOutput ?? {};
      if (r.code === 2 || o.permissionDecision === 'deny' || r.json?.decision === 'block') {
        return { decision: 'deny', reason: o.permissionDecisionReason || r.json?.reason || r.stderr || 'Refused by a Claude harness hook.' };
      }
      if (o.updatedInput) toolInput = { ...toolInput, ...o.updatedInput };
      reasons.push(...notesOf(r.json), o.permissionDecisionReason ?? '');
    }
    const reason = reasons.filter(Boolean).join('\n');
    if (tool.tool_name === 'Bash' && toolInput.command !== tool.tool_input.command) {
      return { decision: 'ask', overwrite: { CommandLine: toolInput.command }, ...(reason && { reason }) };
    }
    return { decision: 'ask', ...(reason && { reason }) };
  }

  if (mode === 'post-invocation') {
    if (!input.transcriptPath || !existsSync(input.transcriptPath)) return {};
    const lines = readFileSync(input.transcriptPath, 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const start = typeof input.initialNumSteps === 'number' ? input.initialNumSteps : 0;
    const recent = lines.filter((s, idx) => (s.step_index ?? idx) >= start);
    const notes = [];
    for (let i = 0; i < recent.length; i++) {
      const s = recent[i];
      if (s.type !== 'PLANNER_RESPONSE' || !Array.isArray(s.tool_calls) || !s.tool_calls.length) continue;
      const results = [];
      for (let j = i + 1; j < recent.length && recent[j].type === 'GENERIC'; j++) results.push(recent[j]);
      for (let k = 0; k < s.tool_calls.length; k++) {
        const tc = s.tool_calls[k];
        const args = unwrapArgs(tc.args);
        const tool = claudeTool({ name: tc.name, args });
        if (!tool || tool.tool_name !== 'Bash') continue;
        const res = results[k];
        if (res?.status === 'ERROR') continue;
        const cwd = args.Cwd || base.cwd;
        const outText = String(res?.content ?? '');
        for (const h of PLAN['post-invocation:Bash']) {
          if (h[2] && !h[2].test(tool.tool_input.command ?? '')) continue;
          const r = run(h, { ...base, cwd, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: tool.tool_input, tool_response: { stdout: outText, stderr: '' } });
          if (r.json?.hookSpecificOutput?.permissionDecision === 'deny') continue;
          notes.push(...notesOf(r.json));
        }
      }
    }
    return notes.length ? { injectSteps: notes.map(system) } : {};
  }

  if (mode === 'stop') {
    if (input.terminationReason && input.terminationReason !== 'NO_TOOL_CALL') return {};
    if (input.fullyIdle === false) return {};
    if (!input.transcriptPath || !existsSync(input.transcriptPath)) return {};
    const lines = readFileSync(input.transcriptPath, 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const last = [...lines].reverse().find((s) => s.type === 'PLANNER_RESPONSE' && s.content);
    const tmpTranscript = join(tmpdir(), `agy-claude-transcript-${randomUUID()}.jsonl`);
    writeFileSync(tmpTranscript, agyToClaudeTranscript(lines).map((e) => JSON.stringify(e)).join('\n') + '\n');
    try {
      const stopInput = {
        ...base,
        transcript_path: tmpTranscript,
        hook_event_name: 'Stop',
        stop_hook_active: Boolean(input.continuationActive),
        last_assistant_message: String(last?.content ?? ''),
        background_tasks: input.fullyIdle === false ? ['running'] : [],
      };
      for (const h of PLAN.stop) {
        const r = run(h, stopInput);
        let context = notesOf(r.json).join('\n');
        if (h[1] === 'ask-check.sh' && context) context = adaptAskCheckForAgy(context);
        if (r.json?.decision === 'block' || r.code === 2 || context) return { decision: 'continue', reason: r.json?.reason || context || r.stderr };
      }
      const summaryReason = checkReturnSummary(lines, stopInput.last_assistant_message);
      if (summaryReason) return { decision: 'continue', reason: summaryReason };
      return {};
    } finally {
      rmSync(tmpTranscript, { force: true });
    }
  }
  return {};
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const mode = process.argv[2];
  let out = mode === 'pre-tool' ? { decision: 'ask' } : {};
  try { out = handle(mode, JSON.parse(readFileSync(0, 'utf8'))); } catch (e) { process.stderr.write(`claude-hook: ${e?.message ?? e}\n`); }
  process.stdout.write(JSON.stringify(out));
}
