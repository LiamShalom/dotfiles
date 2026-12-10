#!/usr/bin/env node
// Antigravity (agy) hook adapter: runs the Claude Code hooks in ~/.claude/hooks for an agy event.
// agy sends camelCase JSON (toolCall.name run_command, args.CommandLine) and reads its own output shapes;
// the Claude hooks read Claude's input (tool_name Bash, tool_input.command) and print Claude's output.
// This turns one into the other, so the hooks themselves stay the single copy.
//
// Usage (hooks.json): node ~/dotfiles/gemini/claude-hook.mjs session-start|prompt|pre-tool|stop
// Fails open: an adapter error never blocks agy. A pre-tool call it has nothing to say about answers
// "ask", which is agy's normal permission flow (agy denies the call when a pre-tool hook prints {}).
import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { homedir } from 'node:os';

const HOOKS = process.env.CLAUDE_HOOKS_DIR ?? join(homedir(), '.claude', 'hooks');

// The Claude hooks each agy event runs, in the order Claude Code runs them (~/.claude/settings.json).
export const PLAN = {
  'session-start': [['bash', 'worktree-env-local.sh'], ['bash', 'session-start-off-main.sh']],
  'pre-tool:Bash': [['bash', 'bash-gate.sh']],
  'pre-tool:Edit': [['bash', 'config-intent-check.sh'], ['bash', 'no-tiktok-oembed-liveness.sh']],
  stop: [['bash', 'ask-check.sh'], ['bash', 'test-before-reply.sh']],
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

function run([bin, file], input) {
  const res = spawnSync(bin, [join(HOOKS, file)], {
    input: JSON.stringify(input), encoding: 'utf8', timeout: 170_000, maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: process.env.CLAUDE_CODE_ENTRYPOINT || 'cli', AGY_HOOK: '1' },
  });
  let json = null;
  try { json = res.stdout?.trim() ? JSON.parse(res.stdout) : null; } catch {}
  return { code: res.status, stderr: String(res.stderr ?? '').trim(), json };
}

// Claude's notes for the model: additionalContext, systemMessage, and a block's reason.
const notesOf = (j) => [j?.hookSpecificOutput?.additionalContext, j?.systemMessage].filter(Boolean);
const system = (text) => ({ systemMessage: { systemMessage: text } });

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

  if (mode === 'stop') {
    if (!input.transcriptPath || !existsSync(input.transcriptPath)) return {};
    const lines = readFileSync(input.transcriptPath, 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const last = [...lines].reverse().find((s) => s.type === 'PLANNER_RESPONSE' && s.content);
    const stopInput = { hook_event_name: 'Stop', stop_hook_active: Boolean(input.continuationActive), last_assistant_message: String(last?.content ?? '') };
    for (const h of PLAN.stop) {
      const r = run(h, stopInput);
      const context = notesOf(r.json).join('\n');
      if (r.json?.decision === 'block' || r.code === 2 || context) return { decision: 'continue', reason: r.json?.reason || context || r.stderr };
    }
    return {};
  }
  return {};
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const mode = process.argv[2];
  let out = mode === 'pre-tool' ? { decision: 'ask' } : {};
  try { out = handle(mode, JSON.parse(readFileSync(0, 'utf8'))); } catch (e) { process.stderr.write(`claude-hook: ${e?.message ?? e}\n`); }
  process.stdout.write(JSON.stringify(out));
}
