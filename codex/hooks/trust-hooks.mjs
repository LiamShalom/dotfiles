#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

// The hooks this script may trust, each reviewed by hand: option -> the one user hook it names.
const reviewed = {
  '--trust-finish-gate': { eventName: 'stop', command: 'node "$HOME/.codex/hooks/finish-gate.mjs"', what: 'finish gate' },
  '--trust-phone-review': { eventName: 'userPromptSubmit', command: 'bash "$HOME/.claude/hooks/phone-build-reviewed.sh"', what: 'iPhone build review hook' },
  '--trust-review-merge-gate': { eventName: 'preToolUse', command: 'bash "$HOME/.claude/hooks/review-merge-gate.sh" --codex', what: 'review-before-merge gate' },
};
const codexHome = realpathSync(resolve(process.env.CODEX_HOME || join(homedir(), '.codex')));
const desktopBinary = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
const binary = process.env.CODEX_HOOK_CLI || (existsSync(desktopBinary) ? desktopBinary : 'codex');

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== '--list' && !reviewed[args[0]])) {
    throw new Error(`Usage: trust-hooks.mjs [--list | ${Object.keys(reviewed).join(' | ')}]`);
  }
  const child = spawn(binary, ['app-server', '--stdio'], { stdio: ['pipe', 'pipe', 'ignore'] });
  const lines = createInterface({ input: child.stdout });
  const pending = new Map();
  let id = 0;
  let exited = false;
  const rejectPending = (error) => {
    for (const request of pending.values()) request.reject(error);
  };
  child.on('error', rejectPending);
  child.on('close', () => {
    exited = true;
    rejectPending(new Error('Codex app-server exited before replying.'));
  });
  lines.on('line', (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    const request = pending.get(message.id);
    if (!request) return;
    if (message.error) request.reject(new Error(String(message.error.message).slice(0, 300)));
    else request.resolve(message.result);
  });
  const request = async (method, params) => {
    const requestId = ++id;
    let timer;
    try {
      return await new Promise((resolveRequest, reject) => {
        pending.set(requestId, { resolve: resolveRequest, reject });
        timer = setTimeout(() => reject(new Error(`Timed out waiting for ${method}.`)), 15_000);
        child.stdin.write(`${JSON.stringify({ id: requestId, method, params })}\n`, (error) => {
          if (error) reject(error);
        });
      });
    } finally {
      clearTimeout(timer);
      pending.delete(requestId);
    }
  };
  const list = async () => {
    const result = await request('hooks/list', { cwds: [process.cwd()] });
    for (const entry of result.data) {
      if (entry.errors?.length || entry.warnings?.length) {
        throw new Error('Hook discovery returned warnings or errors; review /hooks before trusting.');
      }
    }
    return result.data.flatMap((entry) => entry.hooks);
  };
  try {
    await request('initialize', {
      clientInfo: { name: 'reviewed_finish_gate_trust', version: '1.0' },
      capabilities: { experimentalApi: true },
    });
    child.stdin.write('{"method":"initialized"}\n');
    let hooks = await list();
    const target = reviewed[args[0]];
    if (target) {
      const matches = hooks.filter((hook) =>
        hook.eventName === target.eventName && hook.handlerType === 'command' &&
        hook.command === target.command && hook.source === 'user' &&
        hook.sourcePath === join(codexHome, 'hooks.json') && !hook.isManaged && hook.enabled);
      if (matches.length !== 1) throw new Error(`Expected exactly one reviewed ${target.what} in user hooks.json.`);
      const hook = matches[0];
      if (!/^sha256:[a-f0-9]{64}$/.test(hook.currentHash)) throw new Error('Codex returned an invalid hook hash.');
      await request('config/batchWrite', {
        edits: [{
          keyPath: `hooks.state.${JSON.stringify(hook.key)}.trusted_hash`,
          value: hook.currentHash,
          mergeStrategy: 'upsert',
        }],
        reloadUserConfig: true,
      });
      hooks = await list();
      if (!hooks.some((entry) => entry.key === hook.key && entry.currentHash === hook.currentHash && entry.trustStatus === 'trusted')) {
        throw new Error(`Codex did not confirm trust for the reviewed ${target.what}.`);
      }
    }
    console.log(JSON.stringify(hooks.map(({ key, eventName, enabled, currentHash, trustStatus }) =>
      ({ key, eventName, enabled, currentHash, trustStatus })), null, 2));
  } finally {
    lines.close();
    child.stdin.end();
    if (!exited) {
      await new Promise((done) => {
        const timer = setTimeout(() => child.kill('SIGKILL'), 1_000);
        child.once('close', () => { clearTimeout(timer); done(); });
        child.kill('SIGTERM');
      });
    }
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
