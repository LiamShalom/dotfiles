// node --test ~/dotfiles/gemini/gemini.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { splitRules, partitionClaudeRules, agyTools } from './sync.mjs';

// The adapter reads CLAUDE_HOOKS_DIR at import, so point it at stand-in hooks first.
const hooks = mkdtempSync(join(tmpdir(), 'agy-hooks-'));
process.env.CLAUDE_HOOKS_DIR = hooks;
const hook = (name, script) => { writeFileSync(join(hooks, name), script); chmodSync(join(hooks, name), 0o755); };
const { handle, claudeTool, agyToClaudeTranscript } = await import('./claude-hook.mjs');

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

test('partitionClaudeRules strips Codex/Claude-desktop sections and moves situational ones on-demand', () => {
  const sample = [
    '# Claude Code — Global Config',
    '## #2 Rule: keep going until it\'s done\nKeep going.',
    '## Long runs and independent review\nUse skeptical-verifier.\n### Codex execution\nCodex only.',
    '## iOS changes: simulator for UI rounds, my phone for the final check\nUse ios-phone-push.',
    '## Browsers: one shared agent Chrome\nUse agent Chrome.\n### In the Claude desktop app\nDesktop only.',
    '## Codex session names and browser use\nCodex browser only.',
    '## Merging PRs\nMerge safe PRs.',
  ].join('\n\n');
  const { alwaysOnText, onDemand } = partitionClaudeRules(sample);
  assert.match(alwaysOnText, /#2 Rule: keep going/);
  assert.match(alwaysOnText, /Merging PRs/);
  assert.match(alwaysOnText, /Long runs and independent review/);
  assert.match(alwaysOnText, /shared agent Chrome/);
  assert.doesNotMatch(alwaysOnText, /Codex execution/);
  assert.doesNotMatch(alwaysOnText, /Codex session names/);
  assert.doesNotMatch(alwaysOnText, /In the Claude desktop app/);
  assert.doesNotMatch(alwaysOnText, /iOS changes/);
  assert.equal(onDemand.length, 1);
  assert.deepEqual(onDemand.map((d) => d.file), ['30-ios-changes.md']);
});

test('always-on rules from real CLAUDE.md stay within agy inline budget alongside AGENTS.md', () => {
  const claudeMd = join(process.env.HOME, '.claude', 'CLAUDE.md');
  const { alwaysOnText } = partitionClaudeRules(readFileSync(claudeMd, 'utf8'));
  const geminiMd = readFileSync(new URL('./gemini.md', import.meta.url), 'utf8');
  const totalAlwaysOn = Buffer.byteLength(alwaysOnText) + Buffer.byteLength(geminiMd);
  // agy's 20,000-token rules budget (~55-58 KB total including ~21 KB sideshift-monorepo/AGENTS.md)
  // leaves ~35 KB for plugin always-on rules.
  assert.ok(totalAlwaysOn <= 35_000, `plugin always-on rules (${totalAlwaysOn} B) exceed 35,000 B budget`);
  assert.match(alwaysOnText, /## Browsers: one shared agent Chrome/);
  assert.match(alwaysOnText, /## Merging PRs/);
});

test('agyToClaudeTranscript converts agy steps to Claude JSONL entries', () => {
  const converted = agyToClaudeTranscript([
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>\nfix it\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: '"npm test"' } }] },
    { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', content: 'Command exited with code 0.' },
    { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'Fixed and tested.' },
  ]);
  assert.equal(converted[0].type, 'user');
  assert.equal(converted[0].message.content, 'fix it');
  assert.equal(converted[1].type, 'assistant');
  assert.deepEqual(converted[1].message.content[0], { type: 'tool_use', name: 'Bash', input: { command: 'npm test' } });
  assert.equal(converted[2].type, 'user');
  assert.deepEqual(converted[2].message.content[0], { type: 'tool_result', content: 'Command exited with code 0.', is_error: false });
  assert.equal(converted[3].type, 'assistant');
  assert.deepEqual(converted[3].message.content[0], { type: 'text', text: 'Fixed and tested.' });
});

test('stop: runs ask-check, test-before-reply, and finish-judge with converted transcript', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-t-'));
  const path = join(dir, 'transcript_full.jsonl');
  writeFileSync(path, agyTranscript.map((l) => JSON.stringify(l)).join('\n'));
  hook('ask-check.sh', `cat > ${join(dir, 'stop-input.json')}; exit 0`);
  hook('test-before-reply.sh', `cat >/dev/null; echo '{"decision":"block","reason":"run the tests"}'`);
  hook('finish-judge.sh', `cat >/dev/null; exit 0`);
  hook('ask-check.sh', `cat > ${join(dir, 'stop-input.json')}; echo '{"hookSpecificOutput":{"additionalContext":"Shorten the reply."}}'`);
  assert.deepEqual(handle('stop', { conversationId: 'c1', transcriptPath: path }), { decision: 'continue', reason: 'Shorten the reply.' });
  hook('ask-check.sh', `cat > ${join(dir, 'stop-input.json')}; exit 0`);
  assert.deepEqual(handle('stop', { conversationId: 'c1', transcriptPath: path, continuationActive: false }), { decision: 'continue', reason: 'run the tests' });
  const seen = JSON.parse(readFileSync(join(dir, 'stop-input.json'), 'utf8'));
  assert.equal(seen.last_assistant_message, 'Fixed and tested.');
  assert.equal(seen.stop_hook_active, false);

  // When local checks pass, finish-judge receives a readable Claude-format transcript and can block.
  hook('test-before-reply.sh', `cat >/dev/null; exit 0`);
  hook('finish-judge.sh', `node -e 'const fs=require("fs"); const i=JSON.parse(fs.readFileSync(0,"utf8")); fs.writeFileSync(${JSON.stringify(join(dir, 'judge-transcript.jsonl'))}, fs.readFileSync(i.transcript_path,"utf8")); fs.writeFileSync(${JSON.stringify(join(dir, 'judge-input.json'))}, JSON.stringify(i)); console.log(JSON.stringify({decision:"block",reason:"Finish check: close the last gap"}));'`);
  assert.deepEqual(handle('stop', { conversationId: 'c1', transcriptPath: path, fullyIdle: true, terminationReason: 'NO_TOOL_CALL' }),
    { decision: 'continue', reason: 'Finish check: close the last gap' });
  const judgeIn = JSON.parse(readFileSync(join(dir, 'judge-input.json'), 'utf8'));
  assert.deepEqual(judgeIn.background_tasks, []);
  const judgeLines = readFileSync(join(dir, 'judge-transcript.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(judgeLines[0].message.content, 'fix it');
  // Pausing for background tasks / timers (fullyIdle: false) skips Stop hooks so finish-judge's send-back cap stays intact for the real finish.
  assert.deepEqual(handle('stop', { conversationId: 'c1', transcriptPath: path, fullyIdle: false, terminationReason: 'NO_TOOL_CALL' }), {});
  // Non-NO_TOOL_CALL stops (e.g. user cancel) never trigger Stop hooks.
  assert.deepEqual(handle('stop', { conversationId: 'c1', transcriptPath: path, terminationReason: 'USER_CANCELED' }), {});
});

test('post-invocation: injects push-preview-reminder and board-browser verification notes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-post-'));
  const path = join(dir, 'transcript.jsonl');
  const steps = [
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'push and show' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', tool_calls: [
      { name: 'run_command', args: { CommandLine: '"git push origin feat/ui"' } },
      { name: 'run_command', args: { CommandLine: '"node ~/session-board/scripts/board-browser.mjs https://example.vercel.app \\"check UI\\""' } },
    ] },
    { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', content: 'abc1234..def5678  HEAD -> feat/ui' },
    { step_index: 3, source: 'MODEL', type: 'GENERIC', status: 'DONE', content: 'Opened https://example.vercel.app in Session Board' },
  ];
  writeFileSync(path, steps.map((l) => JSON.stringify(l)).join('\n'));
  hook('push-preview-reminder.sh', `cat >/dev/null; echo '{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"Build preview and open with board-browser.mjs"}}'`);
  hook('open-to-pane.mjs', `console.log(JSON.stringify({hookSpecificOutput:{hookEventName:"PreToolUse",additionalContext:"Screenshot the pane tab before telling the operator."}}));`);
  const res = handle('post-invocation', { conversationId: 'c1', cwd: '/Users/x/sideshift-monorepo', transcriptPath: path, initialNumSteps: 1 });
  assert.deepEqual(res, {
    injectSteps: [
      { systemMessage: { systemMessage: 'Build preview and open with board-browser.mjs' } },
      { systemMessage: { systemMessage: 'Screenshot the pane tab before telling the operator.' } },
    ],
  });
  // Older steps before initialNumSteps are ignored.
  assert.deepEqual(handle('post-invocation', { conversationId: 'c1', cwd: '/Users/x/sideshift-monorepo', transcriptPath: path, initialNumSteps: 4 }), {});
});
