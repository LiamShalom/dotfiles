// node --test ~/dotfiles/gemini/merge-gate.test.mjs
// The monorepo merge gate (claude/hooks/review-merge-gate.sh) with a per-PR review record from
// agy-code-review.mjs: a record lets exactly that PR merge, never another one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const gate = join(dirname(fileURLToPath(import.meta.url)), '..', 'claude', 'hooks', 'review-merge-gate.sh');
const home = mkdtempSync(join(tmpdir(), 'merge-gate-'));
const marks = join(home, '.cache', 'claude-code-review');
mkdirSync(marks, { recursive: true });
writeFileSync(join(marks, 'pr-1001'), '');
writeFileSync(join(marks, 'claude-sess'), '');

const ga = '.claude/skills/pr-approve/scripts/gh-approve';
function decide(command, session = 'agy-conv') {
  const input = JSON.stringify({ session_id: session, cwd: '/Users/x/sideshift-monorepo', tool_name: 'Bash', tool_input: { command } });
  const r = spawnSync('bash', [gate], { input, encoding: 'utf8', env: { ...process.env, HOME: home } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.includes('"deny"') ? 'deny' : 'allow';
}

test('a recorded review lets that PR merge, in every way of naming it', () => {
  assert.equal(decide(`${ga} 1001 --merge`), 'allow');
  assert.equal(decide(`${ga} '#1001' --merge`), 'allow');
  assert.equal(decide(`${ga} https://github.com/SideShiftApp/sideshift-monorepo/pull/1001 --merge`), 'allow');
  assert.equal(decide(`${ga} https://github.com/SideShiftApp/sideshift-monorepo/pull/1001/files --merge`), 'allow');
  assert.equal(decide(`${ga} -R SideShiftApp/sideshift-monorepo --merge 1001`), 'allow');
});

test('a recorded review never covers another PR', () => {
  assert.equal(decide(`${ga} 1002 --merge`), 'deny');
  assert.equal(decide(`${ga} 10012 --merge`), 'deny');
  assert.equal(decide(`${ga} 1001\n${ga} 1002 --merge`), 'deny');
  assert.equal(decide(`# reviewed ${ga} 1001\n${ga} 1002 --merge`), 'deny');
  assert.equal(decide(`${ga} 1001 1002 --merge`), 'deny');
  assert.equal(decide(`${ga} 1001 && ${ga} 1002 --merge`), 'deny');
  assert.equal(decide(`${ga} 1001 --merge; ${ga} 1002 --merge`), 'deny');
  assert.equal(decide(`${ga} --merge`), 'deny');
});

test('the agy refusal names the review script; Claude keeps its own', () => {
  const input = (s) => JSON.stringify({ session_id: s, cwd: '/Users/x/sideshift-monorepo', tool_name: 'Bash', tool_input: { command: `${ga} 1002 --merge` } });
  const out = (s) => spawnSync('bash', [gate], { input: input(s), encoding: 'utf8', env: { ...process.env, HOME: home } }).stdout;
  assert.match(out('agy-conv'), /agy-code-review\.mjs/);
  assert.match(out('claude-other'), /has not run \/code-review yet/);
});

test('Claude sessions behave as before', () => {
  assert.equal(decide(`${ga} 1002 --merge`, 'claude-sess'), 'allow');
  assert.equal(decide(`gh pr merge 1001`, 'claude-sess'), 'deny');
  assert.equal(decide(`gh api repos/SideShiftApp/sideshift-monorepo/pulls/1001/merge -X PUT`, 'claude-sess'), 'deny');
  assert.equal(decide(`git status`), 'allow');
});
