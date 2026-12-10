#!/usr/bin/env node
// The /code-review step for agents that are not Claude Code (Gemini in Antigravity). Before a monorepo
// PR merges, ~/.claude/hooks/review-merge-gate.sh wants a code review of it on record. Claude Code
// records one when its /code-review skill runs; other agents cannot run that skill. This runs it in a
// headless Claude Code (Opus) on the PR, prints the findings, and records the review for that PR in
// ~/.cache/claude-code-review/pr-<n>, which the gate accepts from any session.
//
// When the folder is on the PR's branch, the review runs with --fix and its fixes land in this
// working tree: read them, commit and push. Otherwise it only reports, and you fix the findings.
//
// Usage (from a sideshift-monorepo checkout): node ~/dotfiles/gemini/agy-code-review.mjs <pr number | pull URL>
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

export function prNumber(arg) {
  const m = String(arg ?? '').match(/^#?(\d+)$/) ?? String(arg ?? '').match(/\/pull\/(\d+)/);
  return m ? m[1] : null;
}

function out(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

function main() {
  const pr = prNumber(process.argv[2]);
  if (!pr) {
    console.error('Usage: node ~/dotfiles/gemini/agy-code-review.mjs <pr number | pull URL>');
    process.exit(2);
  }
  const view = out('gh', ['pr', 'view', pr, '--json', 'number,headRefName,state,url']);
  if (!view) {
    console.error(`agy-code-review: gh cannot read PR #${pr} from this folder.`);
    process.exit(1);
  }
  const info = JSON.parse(view);
  if (!/\/sideshift-monorepo\/pull\/\d+$/.test(info.url)) {
    console.error(`agy-code-review: ${info.url} is not a sideshift-monorepo PR; run this from the monorepo.`);
    process.exit(1);
  }
  if (info.state !== 'OPEN') {
    console.error(`agy-code-review: PR #${pr} is ${info.state}, not open.`);
    process.exit(1);
  }
  const fix = out('git', ['rev-parse', '--abbrev-ref', 'HEAD']) === info.headRefName;
  const prompt = `/code-review high ${pr}${fix ? ' --fix' : ''}`;
  console.log(`agy-code-review: running "${prompt}" in headless Claude Code (Opus) on ${info.url}. This takes several minutes.`);
  if (!fix) console.log(`agy-code-review: this folder is not on ${info.headRefName}, so the review only reports. Fix the findings on that branch.`);

  const r = spawnSync('claude', ['-p', prompt, '--model', 'opus', '--permission-mode', 'bypassPermissions'], {
    stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...process.env, USER: process.env.USER || 'liamshalom' },
  });
  if (r.status !== 0) {
    console.error(`agy-code-review: the review failed (exit ${r.status ?? r.signal}). No review is recorded; run it again.`);
    process.exit(1);
  }
  const dir = join(homedir(), '.cache', 'claude-code-review');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `pr-${pr}`), `${new Date().toISOString()} ${info.url}\n`);
  console.log(`\nagy-code-review: review of PR #${pr} recorded. Next: fix every real finding above${fix ? ' (or check the fixes it made here)' : ''}, check the diff against what was asked, push, let CI finish, then run .claude/skills/pr-approve/scripts/gh-approve ${pr} --merge.`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
