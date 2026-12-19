#!/usr/bin/env node
// heavy-modal.mjs — Modal microVM cloud overflow backend for heavy-remote.mjs.
//
// Commands:
//   heavy-modal auth                            authenticate the sideshift Modal profile
//   heavy-modal use-snapshot <im-...> [sha]     adopt an existing snapshot in dev-overflow
//   heavy-modal build-snapshot [--depth N]      build a fresh snapshot (full main history unless --depth)
//   heavy-modal status                          show snapshot + warm pool state
//   heavy-modal stop-pool                       terminate all warm microVMs now
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOME = os.homedir();
const HERE = path.dirname(fs.realpathSync(fileURLToPath(import.meta.url)));

export const MODAL_REMOTE_PATHS = {
  wd: '/workspace',
  out: '/tmp/heavy-out/abs',
  node: '/usr/local/bin',
};

export function readModalConfig({
  dir = process.env.HEAVY_MODAL_DIR || path.join(HOME, '.config', 'sideshift', 'modal-overflow'),
  statePath = process.env.HEAVY_MODAL_STATE || path.join(dir, 'state.json'),
  modalToml = process.env.MODAL_CONFIG_PATH || path.join(HOME, '.modal.toml'),
  env = process.env,
} = {}) {
  const python = env.HEAVY_MODAL_PYTHON || path.join(dir, '.venv', 'bin', 'python');
  const runner = env.HEAVY_MODAL_RUNNER || path.join(HERE, 'heavy-modal-run.py');
  const builder = env.HEAVY_MODAL_BUILDER || path.join(HERE, 'heavy-modal-build.py');

  if (!fs.existsSync(python) || !fs.existsSync(runner) || !fs.existsSync(statePath)) return null;
  const hasAuth = fs.existsSync(modalToml) || Boolean(env.MODAL_TOKEN_ID && env.MODAL_TOKEN_SECRET);
  if (!hasAuth) return null;

  let state;
  try {
    state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  } catch {
    return null;
  }
  if (!state?.snapshot_image_id) return null;

  return {
    dir,
    python,
    runner,
    builder,
    statePath,
    profile: state.profile || env.MODAL_PROFILE || 'sideshift',
    snapshotId: state.snapshot_image_id,
    waitAfterSecs: Number(env.HEAVY_MODAL_AFTER_SECS ?? 5),
  };
}

function defaultPaths() {
  const dir = process.env.HEAVY_MODAL_DIR || path.join(HOME, '.config', 'sideshift', 'modal-overflow');
  return {
    dir,
    python: process.env.HEAVY_MODAL_PYTHON || path.join(dir, '.venv', 'bin', 'python'),
    modalBin: path.join(dir, '.venv', 'bin', 'modal'),
    runner: path.join(HERE, 'heavy-modal-run.py'),
    builder: path.join(HERE, 'heavy-modal-build.py'),
  };
}

function run(bin, args) {
  const r = spawnSync(bin, args, { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const p = defaultPaths();
  if (cmd === 'auth') {
    const profile = rest[0] || process.env.MODAL_PROFILE || 'sideshift';
    return run(p.modalBin, ['token', 'new', '--profile', profile]);
  }
  if (cmd === 'use-snapshot') {
    const [snapId, baseSha = ''] = rest;
    if (!snapId) throw new Error('usage: heavy-modal use-snapshot <snapshot-id> [base-sha]');
    return run(p.python, [p.builder, '--use-existing', snapId, ...(baseSha ? ['--base-sha', baseSha] : [])]);
  }
  if (cmd === 'build-snapshot') {
    return run(p.python, [p.builder, ...rest]);
  }
  if (cmd === 'status') {
    return run(p.python, [p.runner, '--status']);
  }
  if (cmd === 'stop-pool') {
    return run(p.python, [p.runner, '--stop-pool']);
  }
  throw new Error('usage: heavy-modal auth|use-snapshot|build-snapshot|status|stop-pool');
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (e) {
    console.error(`heavy-modal: ${e.message}`);
    process.exit(1);
  }
}
