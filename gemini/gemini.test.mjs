// node --test ~/dotfiles/gemini/gemini.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { splitRules, agyTools } from './sync.mjs';

// The adapter reads CLAUDE_HOOKS_DIR at import, so point it at stand-in hooks first.
const hooks = mkdtempSync(join(tmpdir(), 'agy-hooks-'));
process.env.CLAUDE_HOOKS_DIR = hooks;
const hook = (name, script) => { writeFileSync(join(hooks, name), script); chmodSync(join(hooks, name), 0o755); };
const { handle, claudeTool } = await import('./claude-hook.mjs');

test('splitRules keeps every byte under the cap and loses nothing', () => {
  const text = ['# Top', ...Array.from({ length: 30 }, (_, i) => `## Section ${i}\n${'word '.repeat(300)}`)].join('\n');
  const chunks = splitRules(text, 5000);
  assert.ok(chunks.length > 1);
  for (const c of chunks) assert.ok(Buffer.byteLength(c) <= 5000);
  assert.equal(chunks.join('\n').replace(/\n+/g, '\n'), text.replace(/\n+/g, '\n'));
});

test('agyTools maps Claude grants', () => {
  assert.deepEqual(agyTools('Read, Grep, Glob, Bash'), ['read_file', 'run_command', 'manage_task']);
});

test('claudeTool maps agy file and shell tools', () => {
  assert.deepEqual(claudeTool({ name: 'run_command', args: { CommandLine: 'ls' } }), { tool_name: 'Bash', tool_input: { command: 'ls' } });
  assert.deepEqual(claudeTool({ name: 'edit_file', args: { Path: '/a', Target: 'x', Replacement: 'y' } }),
    { tool_name: 'Edit', tool_input: { file_path: '/a', old_string: 'x', new_string: 'y' } });
  assert.equal(claudeTool({ name: 'read_file', args: {} }), null);
});

test('pre-tool: a tool no hook checks gets agy\'s normal flow', () => {
  assert.deepEqual(handle('pre-tool', { toolCall: { name: 'read_file', args: {} } }), { decision: 'ask' });
});

test('pre-tool: a Claude deny (exit 2) becomes an agy deny with the reason', () => {
  hook('bash-gate.sh', 'cat >/dev/null; echo "no tokens in output" >&2; exit 2');
  assert.deepEqual(handle('pre-tool', { toolCall: { name: 'run_command', args: { CommandLine: 'gcloud auth print-access-token' } } }),
    { decision: 'deny', reason: 'no tokens in output' });
});

test('pre-tool: a Claude rewrite becomes an agy overwrite', () => {
  hook('bash-gate.sh', `cat >/dev/null; echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","updatedInput":{"command":"heavy npm test"}}}'`);
  assert.deepEqual(handle('pre-tool', { toolCall: { name: 'run_command', args: { CommandLine: 'npm test' } } }),
    { decision: 'ask', overwrite: { CommandLine: 'heavy npm test' } });
});

test('pre-tool: a hook that says nothing leaves agy\'s normal flow', () => {
  hook('bash-gate.sh', 'cat >/dev/null; exit 0');
  assert.deepEqual(handle('pre-tool', { toolCall: { name: 'run_command', args: { CommandLine: 'ls' } } }), { decision: 'ask' });
});

test('session-start: additionalContext becomes an injected system message', () => {
  hook('worktree-env-local.sh', 'cat >/dev/null; exit 0');
  hook('session-start-off-main.sh', `cat >/dev/null; echo '{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"use a branch"}}'`);
  assert.deepEqual(handle('session-start', { cwd: '/tmp' }), { injectSteps: [{ systemMessage: { systemMessage: 'use a branch' } }] });
});

const agyTranscript = [
  { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>\nfix it\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>' },
  { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test' } }] },
  { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', content: 'Command exited with code 0.' },
  { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'Fixed and tested.' },
];

test('stop: a Claude block becomes agy continue, with Claude stop input', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-t-'));
  const path = join(dir, 'transcript_full.jsonl');
  writeFileSync(path, agyTranscript.map((l) => JSON.stringify(l)).join('\n'));
  hook('ask-check.sh', `cat > ${join(dir, 'stop-input.json')}; exit 0`);
  hook('test-before-reply.sh', `cat >/dev/null; echo '{"decision":"block","reason":"run the tests"}'`);
  hook('ask-check.sh', `cat > ${join(dir, 'stop-input.json')}; echo '{"hookSpecificOutput":{"additionalContext":"Shorten the reply."}}'`);
  assert.deepEqual(handle('stop', { conversationId: 'c1', transcriptPath: path }), { decision: 'continue', reason: 'Shorten the reply.' });
  hook('ask-check.sh', `cat > ${join(dir, 'stop-input.json')}; exit 0`);
  assert.deepEqual(handle('stop', { conversationId: 'c1', transcriptPath: path, continuationActive: false }), { decision: 'continue', reason: 'run the tests' });
  const seen = JSON.parse(readFileSync(join(dir, 'stop-input.json'), 'utf8'));
  assert.equal(seen.last_assistant_message, 'Fixed and tested.');
  assert.equal(seen.stop_hook_active, false);
});
