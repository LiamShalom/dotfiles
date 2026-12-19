// node --test claude/bin/heavy-modal.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readModalConfig } from './heavy-modal.mjs';

const here = path.dirname(new URL(import.meta.url).pathname);
const repo = process.env.HEAVY_TEST_MONOREPO || path.join(os.homedir(), 'sideshift-monorepo');

test('readModalConfig returns null when auth or state is missing, and config when present', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-cfg-'));
  const venvPy = path.join(tmp, '.venv', 'bin', 'python');
  const statePath = path.join(tmp, 'state.json');
  const toml = path.join(tmp, 'modal.toml');
  fs.mkdirSync(path.dirname(venvPy), { recursive: true });
  fs.writeFileSync(venvPy, '#!/bin/sh\n', { mode: 0o755 });
  try {
    assert.equal(readModalConfig({ dir: tmp, statePath, modalToml: toml, env: {} }), null, 'no state or auth');
    fs.writeFileSync(statePath, JSON.stringify({ snapshot_image_id: 'im-123', profile: 'sideshift' }));
    assert.equal(readModalConfig({ dir: tmp, statePath, modalToml: toml, env: {} }), null, 'still no auth');
    fs.writeFileSync(toml, '[sideshift]\ntoken_id = "ak-test"\n');
    const cfg = readModalConfig({ dir: tmp, statePath, modalToml: toml, env: {} });
    assert.ok(cfg);
    assert.equal(cfg.snapshotId, 'im-123');
    assert.equal(cfg.profile, 'sideshift');
    assert.equal(cfg.waitAfterSecs, 5);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('heavy-modal-run.py helpers: drift detection, git history detection, and git bundle creation', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-py-'));
  const gitRepo = path.join(tmp, 'repo');
  fs.mkdirSync(gitRepo, { recursive: true });
  const g = (...args) => spawnSync('git', ['-C', gitRepo, ...args], { encoding: 'utf8' });
  g('init', '-b', 'main');
  g('config', 'user.email', 'test@sideshift.app');
  g('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(gitRepo, 'a.txt'), 'v1\n');
  g('add', 'a.txt');
  g('commit', '-m', 'base');
  const baseSha = g('rev-parse', 'HEAD').stdout.trim();
  g('update-ref', 'refs/remotes/origin/main', baseSha);
  fs.writeFileSync(path.join(gitRepo, 'a.txt'), 'v2\n');
  g('commit', '-am', 'branch commit');

  const pyScript = `
import json, subprocess, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(here)})
import importlib.util
spec = importlib.util.spec_from_file_location("hmr", ${JSON.stringify(path.join(here, 'heavy-modal-run.py'))})
hmr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hmr)

assert hmr.needs_git_history("node scripts/agent-preflight.mjs", []) is True
assert hmr.needs_git_history("npx vitest run a.test.ts", []) is False
assert hmr.needs_git_history("npx vitest run a.test.ts", ["origin/feat"]) is True

d1 = hmr.classify_drift(["lib/a.ts"], [], "npx vitest run", False, False)
assert d1 == {"needs_install": False, "needs_build_packages": False, "ephemeral": False}, d1

d2 = hmr.classify_drift(["packages/data-repos/src/x.ts"], [], "npx vitest run", False, False)
assert d2 == {"needs_install": False, "needs_build_packages": True, "ephemeral": True}, d2

d3 = hmr.classify_drift(["package-lock.json"], [], "npx vitest run", False, False)
assert d3 == {"needs_install": True, "needs_build_packages": True, "ephemeral": True}, d3

d4 = hmr.classify_drift(["packages/data-repos/src/x.ts"], [], "npm run build:packages", False, False)
assert d4 == {"needs_install": False, "needs_build_packages": False, "ephemeral": True}, d4

root = Path(${JSON.stringify(gitRepo)})
tip = subprocess.check_output(["git", "-C", str(root), "rev-parse", "HEAD"], text=True).strip()
full = {"base_sha": tip, "history": "full"}
assert hmr.snapshot_has_commit(root, full, ${JSON.stringify(baseSha)}) is True, "full history holds base's ancestors"
assert hmr.snapshot_has_commit(root, full, tip) is True
shallow = {"base_sha": tip}
assert hmr.snapshot_has_commit(root, shallow, tip) is True
assert hmr.snapshot_has_commit(root, shallow, ${JSON.stringify(baseSha)}) is False, "shallow holds only base_sha"
old = {"base_sha": ${JSON.stringify(baseSha)}, "history": "full"}
assert hmr.snapshot_has_commit(root, old, tip) is False, "a descendant of base is not in the snapshot"

bundle, head_sha, refs = hmr.build_git_bundle(Path(${JSON.stringify(gitRepo)}), ${JSON.stringify(baseSha)}, [])
assert len(bundle) > 0, "expected non-empty bundle for commit above base_sha"
assert head_sha != ${JSON.stringify(baseSha)}
assert any(r[0] == "refs/remotes/origin/main" for r in refs)
print("OK")
`;
  try {
    const r = spawnSync('python3', ['-c', pyScript], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.equal(r.stdout.trim(), 'OK');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('history gate: a branch behind base runs on a full-history snapshot, and its bundle checks out there', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-gate-'));
  const gitRepo = path.join(tmp, 'repo');
  fs.mkdirSync(gitRepo, { recursive: true });
  const g = (...args) => {
    const r = spawnSync('git', ['-C', gitRepo, ...args], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  g('init', '-b', 'main');
  g('config', 'user.email', 'test@sideshift.app');
  g('config', 'user.name', 'Test');
  const commit = (file, msg) => {
    fs.writeFileSync(path.join(gitRepo, file), `${msg}\n`);
    g('add', file);
    g('commit', '-m', msg);
    return g('rev-parse', 'HEAD');
  };
  commit('a.txt', 'm1');
  const m2 = commit('a.txt', 'm2');
  commit('a.txt', 'm3');
  const base = commit('b.txt', 'm4 snapshot base');
  g('update-ref', 'refs/remotes/origin/main', base);
  // A branch cut from m2, two commits of its own, then main merged in at m3: far behind base.
  g('checkout', '-q', '-b', 'feat', m2);
  commit('c.txt', 'b1');
  g('merge', '-q', '--no-edit', `${base}~1`);
  const head = commit('c.txt', 'b2');
  // A raw-sha --base that descends from base is packed but not listed as a ref.
  g('checkout', '-q', '-b', 'ahead', base);
  const ahead = commit('d.txt', 'a1');
  g('checkout', '-q', 'feat');
  // The VM: a full-history clone of main at base.
  const vm = path.join(tmp, 'vm');
  spawnSync('git', ['clone', '-q', '--no-local', '--single-branch', '--branch', 'main', gitRepo, vm]);
  spawnSync('git', ['-C', vm, 'reset', '-q', '--hard', base]);

  const pyScript = `
import importlib.util, subprocess
from pathlib import Path
spec = importlib.util.spec_from_file_location("hmr", ${JSON.stringify(path.join(here, 'heavy-modal-run.py'))})
hmr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hmr)
root = Path(${JSON.stringify(gitRepo)})
full = {"base_sha": ${JSON.stringify(base)}, "history": "full"}
shallow = {"base_sha": ${JSON.stringify(base)}}

bundle, head_sha, refs = hmr.build_git_bundle(root, ${JSON.stringify(base)}, [])
assert head_sha == ${JSON.stringify(head)}
hmr.check_bundle_fits_snapshot(root, full, bundle, refs)
try:
    hmr.check_bundle_fits_snapshot(root, shallow, bundle, refs)
    raise SystemExit("a shallow snapshot must refuse a branch behind base")
except RuntimeError as e:
    assert "snapshot lacks" in str(e), e

vm = ${JSON.stringify(vm)}
Path(vm, "delta.bundle").write_bytes(bundle)
# The runner's VM setup: both fetches, then the detached checkout.
subprocess.run(["git", "-C", vm, "fetch", "-q", "--no-tags", "delta.bundle", "refs/*:refs/heavy-fetch/*"], check=True)
subprocess.run(["git", "-C", vm, "fetch", "-q", "--no-tags", "delta.bundle", "HEAD:refs/heavy/head"], check=True)
subprocess.run(["git", "-C", vm, "checkout", "-q", "-f", "--detach", head_sha], check=True)
tree = lambda d, rev: subprocess.check_output(["git", "-C", str(d), "rev-parse", rev + "^{tree}"], text=True).strip()
assert tree(vm, "HEAD") == tree(root, "HEAD"), "VM checked out a different tree"
mb = lambda d: subprocess.check_output(["git", "-C", str(d), "merge-base", "HEAD", ${JSON.stringify(base)}], text=True).strip()
assert mb(vm) == mb(root)

# A raw-sha --base the listed refs reach (HEAD~1, the merge) arrives with HEAD: accepted.
parent = subprocess.check_output(["git", "-C", str(root), "rev-parse", "HEAD~1"], text=True).strip()
bundle2, _, refs2 = hmr.build_git_bundle(root, ${JSON.stringify(base)}, [parent])
assert any(sha == parent for _, sha in refs2)
hmr.check_bundle_fits_snapshot(root, full, bundle2, refs2)
# A raw-sha --base on another branch is packed but no listed ref reaches it, so the VM never keeps it: refused.
bundle3, _, refs3 = hmr.build_git_bundle(root, ${JSON.stringify(base)}, [${JSON.stringify(ahead)}])
try:
    hmr.check_bundle_fits_snapshot(root, full, bundle3, refs3)
    raise SystemExit("an unreachable raw-sha ref must be refused")
except RuntimeError as e:
    assert "neither in the bundle nor in the snapshot" in str(e), e
Path(vm, "delta3.bundle").write_bytes(bundle3)
subprocess.run(["git", "-C", vm, "fetch", "-q", "--no-tags", "delta3.bundle", "refs/*:refs/heavy-fetch3/*"], check=True)
subprocess.run(["git", "-C", vm, "fetch", "-q", "--no-tags", "delta3.bundle", "HEAD:refs/heavy/head3"], check=True)
has = subprocess.run(["git", "-C", vm, "cat-file", "-e", ${JSON.stringify(ahead)} + "^{commit}"]).returncode == 0
assert not has, "the refusal is needed: the VM does not keep an unlisted, unreachable commit"
print("OK")
`;
  try {
    const r = spawnSync('python3', ['-c', pyScript], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.equal(r.stdout.trim(), 'OK');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('build_delta_tar packs a large delta and fails closed on an oversized tracked file', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-delta-'));
  const gitRepo = path.join(tmp, 'repo');
  fs.mkdirSync(path.join(gitRepo, 'many'), { recursive: true });
  const g = (...args) => spawnSync('git', ['-C', gitRepo, ...args], { encoding: 'utf8' });
  g('init', '-b', 'main');
  g('config', 'user.email', 'test@sideshift.app');
  g('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(gitRepo, 'big.bin'), 'small\n');
  g('add', '-A');
  g('commit', '-m', 'base');
  const baseSha = g('rev-parse', 'HEAD').stdout.trim();
  // A branch behind main differs from the snapshot in thousands of files: well over the old 1500 cap.
  for (let i = 0; i < 3000; i++) fs.writeFileSync(path.join(gitRepo, 'many', `f${i}.ts`), `export const v = ${i};\n`);
  g('add', '-A');
  g('commit', '-m', 'many files');

  const pyScript = `
import importlib.util, io, os, tarfile
from pathlib import Path
spec = importlib.util.spec_from_file_location("hmr", ${JSON.stringify(path.join(here, 'heavy-modal-run.py'))})
hmr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hmr)
root = Path(${JSON.stringify(gitRepo)})

tar_bytes, packed, deleted, ia, idel, digest = hmr.build_delta_tar(root, ${JSON.stringify(baseSha)}, None)
assert len(packed) == 3000, len(packed)
with tarfile.open(fileobj=io.BytesIO(tar_bytes), mode="r:gz") as tf:
    names = tf.getnames()
    assert len(names) == 3000, len(names)
    assert tf.extractfile("many/f2999.ts").read() == b"export const v = 2999;\\n"

hmr.MAX_FILE_BYTES = 1024
(root / "untracked.bin").write_bytes(b"x" * 4096)
_, packed, *_ = hmr.build_delta_tar(root, ${JSON.stringify(baseSha)}, None)
assert "untracked.bin" not in packed and len(packed) == 3000, len(packed)

(root / "big.bin").write_bytes(b"x" * 4096)
try:
    hmr.build_delta_tar(root, ${JSON.stringify(baseSha)}, None)
    raise SystemExit("expected oversized tracked file to fail closed")
except RuntimeError as e:
    assert "delta too large" in str(e) and "big.bin" in str(e), e

hmr.MAX_DELTA_FILES = 100
try:
    hmr.build_delta_tar(root, ${JSON.stringify(baseSha)}, None)
    raise SystemExit("expected file cap to refuse")
except RuntimeError as e:
    assert "delta too large" in str(e), e
print("OK")
`;
  try {
    const r = spawnSync('python3', ['-c', pyScript], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.equal(r.stdout.trim(), 'OK');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test(
  'heavy-remote routes to Modal, rewrites paths, uploads inputs, and copies outputs back',
  { skip: !fs.existsSync(path.join(repo, '.git')) && 'no monorepo checkout' },
  () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join('/tmp', 'hm-e2e-')));
    const outFile = path.join(tmp, 'preflight.log');
    const inFile = path.join(tmp, 'input.json');
    fs.writeFileSync(inFile, '{"ok":true}\n');
    const statePath = path.join(tmp, 'state.json');
    fs.writeFileSync(statePath, JSON.stringify({ snapshot_image_id: 'im-test', profile: 'sideshift' }));
    const modalToml = path.join(tmp, 'modal.toml');
    fs.writeFileSync(modalToml, '[sideshift]\ntoken_id = "ak-test"\n');

    // Stub runner simulating Modal microVM: verifies args, unpacks uploads, writes output + stdout with /workspace paths.
    const stubRunner = path.join(tmp, 'stub-modal-run.py');
    fs.writeFileSync(
      stubRunner,
      `#!/usr/bin/env python3
import argparse, os, sys, tarfile
from pathlib import Path
p = argparse.ArgumentParser()
p.add_argument("--root")
p.add_argument("--subdir")
p.add_argument("--script")
p.add_argument("--uploads-tar", default="")
p.add_argument("--collect-dir")
p.add_argument("--refs", default="")
p.add_argument("--env-file", default="")
p.add_argument("--start-mark")
p.add_argument("--max-secs")
a = p.parse_args()
# Emit start mark
sys.stderr.write(a.start_mark + "\\n")
sys.stderr.flush()
# Verify path rewriting happened before Modal was called
assert "/tmp/heavy-out/abs" in a.script, f"expected rewritten out path in {a.script}"
assert a.uploads_tar and Path(a.uploads_tar).is_file(), "expected uploads tar"
# Print /workspace path on stdout to verify pathRewriter maps it back to local repo
print("/workspace/lib/example.ts:1:1 ok")
# Write collected output file under collect_dir/abs/...
out_rel = ${JSON.stringify(outFile)}.lstrip("/")
dest = Path(a.collect_dir) / "abs" / out_rel
dest.parent.mkdir(parents=True, exist_ok=True)
dest.write_text("from /workspace/lib/example.ts\\n")
(Path(a.collect_dir) / ".rc").write_text("0\\n")
`,
      { mode: 0o755 },
    );

    const startedFile = path.join(tmp, 'started');
    try {
      const r = spawnSync(
        process.execPath,
        [
          path.join(here, 'heavy-remote.mjs'),
          '--started',
          startedFile,
          '--skip',
          path.join(tmp, 'skip'),
          '--waited',
          '10',
          '--',
          '/bin/zsh',
          '-c',
          `cd ${repo} && node -e "console.log('${inFile}')" > ${outFile} 2>&1`,
        ],
        {
          env: {
            ...process.env,
            HEAVY_MODAL_FORCE: '1',
            HEAVY_MODAL_DIR: tmp,
            HEAVY_MODAL_STATE: statePath,
            HEAVY_MODAL_PYTHON: '/usr/bin/python3',
            HEAVY_MODAL_RUNNER: stubRunner,
            MODAL_CONFIG_PATH: modalToml,
          },
          encoding: 'utf8',
          timeout: 30_000,
        },
      );
      assert.equal(r.status, 0, r.stderr);
      assert.ok(fs.existsSync(startedFile), 'started marker written');
      assert.match(r.stdout, new RegExp(`${repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/lib/example\\.ts:1:1 ok`));
      assert.ok(fs.existsSync(outFile), 'output file copied back');
      assert.equal(fs.readFileSync(outFile, 'utf8'), `from ${repo}/lib/example.ts\n`, 'copied-back file paths rewritten');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
);
