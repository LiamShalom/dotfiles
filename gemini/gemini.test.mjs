// node --test ~/dotfiles/gemini/gemini.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, mkdirSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { splitRules, partitionClaudeRules, agyTools, syncT3Profiles } from './sync.mjs';
import { checkReturnSummary, checkSummaryFormat, RETURN_SUMMARY_TAG } from './return-summary-check.mjs';

// The adapter reads CLAUDE_HOOKS_DIR at import, so point it at stand-in hooks first.
const hooks = mkdtempSync(join(tmpdir(), 'agy-hooks-'));
process.env.CLAUDE_HOOKS_DIR = hooks;
const hook = (name, script) => { writeFileSync(join(hooks, name), script); chmodSync(join(hooks, name), 0o755); };
const { handle, claudeTool, agyToClaudeTranscript, adaptAskCheckForAgy, isT3Session } = await import('./claude-hook.mjs');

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
  const context7Md = readFileSync(join(process.env.HOME, '.claude', 'rules', 'context7.md'), 'utf8');
  const chunks = splitRules(alwaysOnText);
  const frontmatterBytes = Buffer.byteLength('---\ntrigger: always_on\n---\n\n\n');
  const totalAlwaysOn =
    Buffer.byteLength(geminiMd) +
    chunks.reduce((sum, c) => sum + Buffer.byteLength(c.trimEnd()) + frontmatterBytes, 0) +
    Buffer.byteLength(context7Md.trimEnd()) +
    frontmatterBytes;
  // agy's 20,000-token rules budget (~55-58 KB total including ~21 KB sideshift-monorepo/AGENTS.md)
  // leaves ~35 KB for plugin always-on rules (including frontmatter and 20-context7.md).
  assert.ok(totalAlwaysOn <= 35_000, `plugin always-on rules (${totalAlwaysOn} B) exceed 35,000 B budget`);
  assert.match(alwaysOnText, /## Browsers: one shared agent Chrome/);
  assert.match(alwaysOnText, /## Merging PRs/);
  assert.match(geminiMd, /## End-of-turn summary/);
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

test('return-summary-check: catches real 2026-12-12 Gemini failures and passes clean summaries', () => {
  // 1. Real fbfa5253 failure: bare post-finish-judge confirmation after earlier summary + tool calls.
  const fbfaSteps = [
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>\nmerge\n</USER_REQUEST>' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: '".claude/skills/pr-approve/scripts/gh-approve 15813 --merge"' } }] },
    { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', content: 'Approved' },
    { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'PR #15813 merged.\n\n**What changed**\n- **Paid-ads exports:** Added Submission ID column.\n\n**Actions:** None — merged to main.' },
    { step_index: 4, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: 'Task id "fbfa/task-270" finished with result: Command exited with code 0.' },
    { step_index: 5, source: 'MODEL', type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: '"gh pr view 15813 --json state"' } }] },
    { step_index: 6, source: 'MODEL', type: 'GENERIC', status: 'DONE', content: '{"state":"MERGED"}' },
    { step_index: 7, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'Confirmed via `gh pr view 15813`: **MERGED** at `2026-12-11T22:35:00Z`, and the worktree has been removed. All done.' },
  ];
  const fbfaReason = checkReturnSummary(fbfaSteps, fbfaSteps[7].content);
  assert.ok(fbfaReason && fbfaReason.includes(RETURN_SUMMARY_TAG));
  assert.match(fbfaReason, /formatted summary of changes and an Actions section/);

  // 2. Real 907e86a3 / 78b18e42 failure: bullets present, missing Actions section.
  const noActionsReply =
    'Built and verified Slice 2:\n\n- **Use cases:** Added workflow routes.\n- **MCP tools:** Added consolidated namespace.\n\nAll 3 slices are committed locally — ready for review or PR push when you want.';
  assert.deepEqual(checkSummaryFormat(noActionsReply), { ok: false, missing: ['an Actions section'] });

  // 3. Real 4caf79f7 failure: single paragraph, missing both summary bullets and Actions.
  const proseOnly =
    'Session Board installed and restarted cleanly on the new build (pid 83774). Gemini sessions now show their real reply summaries, asks, and picker states live on the board.';
  assert.deepEqual(checkSummaryFormat(proseOnly), { ok: false, missing: ['a formatted summary of changes', 'an Actions section'] });

  // 4. Actions-only lists (trailing, starting at line 1, or with trailing prose starting with "Changes")
  // fail; prose starting with "Actions" or "**Actions** in..." does not count as an Actions section.
  assert.deepEqual(checkSummaryFormat('Done.\n\n**Actions needed**\n1. Merge PR #123\n2. Check preview'), {
    ok: false,
    missing: ['a formatted summary of changes'],
  });
  assert.deepEqual(checkSummaryFormat('**Actions needed**\n1. Merge PR #123\n2. Check preview'), {
    ok: false,
    missing: ['a formatted summary of changes'],
  });
  assert.deepEqual(checkSummaryFormat('**What I need from you**\n1. Approve UI\n2. Merge PR #123'), {
    ok: false,
    missing: ['a formatted summary of changes'],
  });
  assert.deepEqual(checkSummaryFormat('**What I need from you**\n1. Approve UI\n2. Merge PR #123\n\nChanges are minimal.'), {
    ok: false,
    missing: ['a formatted summary of changes'],
  });
  assert.deepEqual(checkSummaryFormat('- **Modal:** Updated click handler.\n- **Tests:** Added coverage.\n\nActions in the modal no longer fire twice.'), {
    ok: false,
    missing: ['an Actions section'],
  });
  assert.deepEqual(checkSummaryFormat('- **Modal:** Updated click handler.\n- **Tests:** Added coverage.\n\n**Actions** in the modal no longer fire twice.'), {
    ok: false,
    missing: ['an Actions section'],
  });
  // "Nothing needs your" is NOT accepted (it triggers ask-check.sh's `needs? your` check).
  assert.deepEqual(checkSummaryFormat('Fixed.\n\n**What changed**\n- **Bug:** Fixed it.\n\nNothing needs your input.'), {
    ok: false,
    missing: ['an Actions section'],
  });

  // 5. Passing formatted replies: Done, Needs action, Claude-style, and /ketchup (including upfront Actions).
  const goodDone = [
    'Added the Submission ID column to both paid-ads CSV exports and merged PR #15813.',
    '',
    '**What changed**',
    '- **Paid-ads exports:** Appended Submission ID to both the Analytics paid export and `/ads` Export Data.',
    '- **Download race fix:** Deferred blob URL cleanup and added an Export Complete toast.',
    '',
    '**Actions:** None — PR #15813 is merged to `main` and the worktree is removed.',
  ].join('\n');
  assert.deepEqual(checkSummaryFormat(goodDone), { ok: true, missing: [] });

  const goodNeeds = [
    'Built the custom ad naming templates preview for PR #15764.',
    '',
    '**What changed**',
    '- **Ad Settings:** Added reusable template management with brace-token chips.',
    '- **Launch Builder:** Added live per-ad rendered name previews with locked tracking suffixes.',
    '',
    '**What I need from you**',
    '1. **Review the UI** in Session Board under "Canva partial: Custom ad name templates".',
    '2. **Your call:** approve merging schema PR #15763 first — I\'d pick merging now (additive nullable column).',
  ].join('\n');
  assert.deepEqual(checkSummaryFormat(goodNeeds), { ok: true, missing: [] });

  const goodKetchup = 'Nothing waits on you.\n\n**What happened**\n- Built Phase 1 locally.\n- Fixed two verifier findings.';
  assert.deepEqual(checkSummaryFormat(goodKetchup), { ok: true, missing: [] });

  const goodKetchupUpfrontAsk =
    '**What waits on you**\n- Approve PR #123 (I\'d pick merging now).\n\n**What happened**\n- Built Phase 1 locally.\n- Fixed two verifier findings.';
  assert.deepEqual(checkSummaryFormat(goodKetchupUpfrontAsk), { ok: true, missing: [] });

  const goodSingleBulletWithHeading =
    'Fixed the mobile login button.\n\n**What changed**\n- **Sign-in tap target:** Restored click handling at narrow widths (PR #999).\n\n**Actions:** None — merged and live.';
  assert.deepEqual(checkSummaryFormat(goodSingleBulletWithHeading), { ok: true, missing: [] });
});

test('return-summary-check: skips Q&A, subagents, Conductor, enforces full summary after ask-check, and caps loops', () => {
  // Quick Q&A with 1 read-only command is skipped.
  const qaSteps = [
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>\nwhat branch am I on?\n</USER_REQUEST>' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: '"git branch --show-current"' } }] },
    { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', content: 'main' },
    { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'You are on `main`.' },
  ];
  assert.equal(checkReturnSummary(qaSteps, qaSteps[3].content), null);

  // Subagent (no USER_EXPLICIT) and Conductor worker are skipped.
  const subSteps = [
    { step_index: 0, source: 'MODEL', type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'edit_file', args: { Path: '/a' } }] },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'Report sent via send_message.' },
  ];
  assert.equal(checkReturnSummary(subSteps, subSteps[1].content), null);

  const conductorSteps = [
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Do X\n--- Conductor Worker Protocol:' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'edit_file', args: { Path: '/a' } }] },
    { step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'Done.\n```conductor-result\n{"status":"done"}\n```' },
  ];
  assert.equal(checkReturnSummary(conductorSteps, conductorSteps[2].content), null);

  // adaptAskCheckForAgy rewrites ask-check.sh's single-line echo into a full summary+actions repeat
  // so Session Board's agy parseScreen keeps both the Lead and the Needs-you ask.
  const adapted = adaptAskCheckForAgy('All pass: repeat the last line of your message (its status line, if it has one) word for word and nothing else. Otherwise rewrite only what fails.');
  assert.doesNotMatch(adapted, /repeat the last line/i);
  assert.match(adapted, /never a bare single line/i);

  // Bare single-line echo or unformatted rewrite after ask-check is caught.
  const bareEchoAfterAskCheck = [
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>\nfix it\n</USER_REQUEST>' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'edit_file', args: { Path: '/a' } }] },
    { step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'Fixed X.\n\n**What changed**\n- **Card:** Fixed total.\n\n**Status:** Needs your review · PR #123 · merged: no' },
    { step_index: 3, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: 'Stop hook blocked termination: Before you stop, check each ask...' },
    { step_index: 4, source: 'MODEL', type: 'PLANNER_RESPONSE', content: '**Status:** Needs your review · PR #123 · merged: no' },
  ];
  const echoReason = checkReturnSummary(bareEchoAfterAskCheck, bareEchoAfterAskCheck[4].content);
  assert.ok(echoReason && echoReason.includes(RETURN_SUMMARY_TAG));

  // Anti-loop: never prompts a second time after already prompting since the last tool call.
  const alreadyPrompted = [
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>\nfix it\n</USER_REQUEST>' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'edit_file', args: { Path: '/a' } }] },
    { step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'Fixed.' },
    { step_index: 3, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: `Stop hook blocked termination: ${RETURN_SUMMARY_TAG} Rewrite it.` },
    { step_index: 4, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'Still brief.' },
  ];
  assert.equal(checkReturnSummary(alreadyPrompted, alreadyPrompted[4].content), null);
});

test('stop: adapts ask-check.sh single-line echo and enforces return-summary-check after finish-judge', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-rs-'));
  const path = join(dir, 'transcript_full.jsonl');
  writeFileSync(path, agyTranscript.map((l) => JSON.stringify(l)).join('\n'));
  hook('ask-check.sh', `cat >/dev/null; echo '{"hookSpecificOutput":{"hookEventName":"Stop","additionalContext":"All pass: repeat the last line of your message (its status line, if it has one) word for word and nothing else."}}'`);
  hook('test-before-reply.sh', 'cat >/dev/null; exit 0');
  hook('finish-judge.sh', 'cat >/dev/null; exit 0');

  // ask-check.sh continuation is adapted so agy never emits a bare single line.
  const askRes = handle('stop', { conversationId: 'c2', transcriptPath: path, fullyIdle: true, terminationReason: 'NO_TOOL_CALL' });
  assert.equal(askRes.decision, 'continue');
  assert.doesNotMatch(askRes.reason, /repeat the last line/i);
  assert.match(askRes.reason, /never a bare single line/i);

  // Unformatted reply after `npm test` gets bounced by return-summary-check once ask-check passes.
  hook('ask-check.sh', 'cat >/dev/null; exit 0');
  const bounced = handle('stop', { conversationId: 'c2', transcriptPath: path, fullyIdle: true, terminationReason: 'NO_TOOL_CALL' });
  assert.equal(bounced.decision, 'continue');
  assert.ok(bounced.reason.includes(RETURN_SUMMARY_TAG));

  // Formatted reply passes cleanly.
  const goodTranscript = [
    ...agyTranscript.slice(0, 3),
    {
      step_index: 3,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      content: 'Fixed the bug and verified tests pass.\n\n**What changed**\n- **Handler:** Fixed null edge case.\n\n**Actions:** None — ready to go.',
    },
  ];
  writeFileSync(path, goodTranscript.map((l) => JSON.stringify(l)).join('\n'));
  assert.deepEqual(handle('stop', { conversationId: 'c2', transcriptPath: path, fullyIdle: true, terminationReason: 'NO_TOOL_CALL' }), {});
});

test('syncT3Profiles links claude-harness into every T3 Antigravity profile idempotently', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-t3-'));
  const pluginDir = join(dir, '.gemini', 'config', 'plugins', 'claude-harness');
  mkdirSync(pluginDir, { recursive: true });
  const profileA = join(dir, '.t3', 'userdata', 'providers', 'antigravity', 'aaaa1111');
  const profileB = join(dir, '.t3', 'userdata', 'providers', 'antigravity', 'bbbb2222');
  mkdirSync(join(profileA, 'config'), { recursive: true });
  mkdirSync(join(profileB, 'config'), { recursive: true });

  const log1 = [];
  const linked = syncT3Profiles({ home: dir, out: pluginDir, t3Home: join(dir, '.t3'), dryRun: false, log: log1 });
  assert.equal(linked.length, 2);
  assert.equal(log1.length, 2);
  assert.equal(readlinkSync(join(profileA, 'config', 'plugins', 'claude-harness')), pluginDir);
  assert.equal(readlinkSync(join(profileB, 'config', 'plugins', 'claude-harness')), pluginDir);

  const log2 = [];
  syncT3Profiles({ home: dir, out: pluginDir, t3Home: join(dir, '.t3'), dryRun: false, log: log2 });
  assert.deepEqual(log2, []);
});

test('isT3Session detects T3CODE_THREAD_ID and T3 Antigravity GEMINI_HOME', () => {
  assert.equal(isT3Session({}), false);
  assert.equal(isT3Session({ GEMINI_HOME: '/Users/x/.gemini' }), false);
  assert.equal(isT3Session({ T3CODE_THREAD_ID: 'mcp:1234' }), true);
  assert.equal(isT3Session({ GEMINI_HOME: '/Users/x/.t3/userdata/providers/antigravity/abc123' }), true);
});

test('open-to-pane gives Antigravity t3-code MCP instructions inside T3 Code', () => {
  const openToPane = new URL('../claude/hooks/open-to-pane.mjs', import.meta.url).pathname;
  const payload = JSON.stringify({ tool_input: { command: 'node ~/session-board/scripts/board-browser.mjs https://example.com "check"' } });
  const agyRes = spawnSync(process.execPath, [openToPane], {
    input: payload, encoding: 'utf8',
    env: { ...process.env, T3CODE_THREAD_ID: 'mcp:test', AGY_HOOK: '1' },
  });
  const agyOut = JSON.parse(agyRes.stdout);
  assert.equal(agyOut.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(agyOut.hookSpecificOutput.permissionDecisionReason, /call_mcp_tool/);
  assert.match(agyOut.hookSpecificOutput.permissionDecisionReason, /tool_call/);
  assert.doesNotMatch(agyOut.hookSpecificOutput.permissionDecisionReason, /ToolSearch/);

  const claudeRes = spawnSync(process.execPath, [openToPane], {
    input: payload, encoding: 'utf8',
    env: { ...process.env, T3CODE_THREAD_ID: 'mcp:test', AGY_HOOK: '' },
  });
  const claudeOut = JSON.parse(claudeRes.stdout);
  assert.equal(claudeOut.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(claudeOut.hookSpecificOutput.permissionDecisionReason, /ToolSearch/);
});

test('push-preview-reminder points T3 Code chats at T3 preview instead of board-browser', () => {
  const script = new URL('../claude/hooks/push-preview-reminder.sh', import.meta.url).pathname;
  const payload = JSON.stringify({
    cwd: '/Users/liamshalom/sideshift-monorepo',
    tool_input: { command: 'git push origin feat/ui' },
    tool_response: { stdout: '', stderr: '' },
  });
  const agyRes = spawnSync('bash', [script], {
    input: payload, encoding: 'utf8',
    env: { ...process.env, T3CODE_THREAD_ID: 'mcp:test', AGY_HOOK: '1', CLAUDE_CODE_ENTRYPOINT: 'cli' },
  });
  const agyMsg = JSON.parse(agyRes.stdout).hookSpecificOutput.additionalContext;
  assert.match(agyMsg, /T3 Code's preview/);
  assert.match(agyMsg, /tool_call preview_open/);
  assert.doesNotMatch(agyMsg, /board-browser/);

  const claudeRes = spawnSync('bash', [script], {
    input: payload, encoding: 'utf8',
    env: { ...process.env, T3CODE_THREAD_ID: 'mcp:test', AGY_HOOK: '', CLAUDE_CODE_ENTRYPOINT: 'cli' },
  });
  const claudeMsg = JSON.parse(claudeRes.stdout).hookSpecificOutput.additionalContext;
  assert.match(claudeMsg, /mcp__t3-code__preview_open/);
  assert.doesNotMatch(claudeMsg, /board-browser/);
});

test('postgres MCP server key stays short enough for Antigravity 64-char tool name limit', () => {
  const mcpPath = join(process.env.HOME, '.gemini', 'config', 'plugins', 'claude-harness', 'mcp_config.json');
  const { mcpServers } = JSON.parse(readFileSync(mcpPath, 'utf8'));
  assert.ok(mcpServers['postgres-ro'], 'expected postgres-ro MCP server');
  assert.equal(mcpServers['cloud-sql-postgres-read-replica'], undefined);
  const toolsYaml = readFileSync(join(process.env.HOME, 'sideshift-monorepo', 'mcp', 'cloud-sql-postgres', 'read-replica.tools.yaml'), 'utf8');
  const toolNames = [...toolsYaml.matchAll(/^kind:\s*tool\r?\nname:\s*([a-z0-9_]+)\s*$/gm)].map((m) => m[1]);
  assert.ok(toolNames.length >= 9, `expected >= 9 Postgres tools, got ${toolNames.length}`);
  for (const name of toolNames) {
    const full = `mcp_claude-harness_postgres-ro_${name}`;
    assert.ok(full.length <= 64, `${full} (${full.length} chars) exceeds 64-char Antigravity limit`);
  }
});
