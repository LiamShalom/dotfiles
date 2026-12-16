// node --test claude/bin/heavy-cloud.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cloudInit, readConfig } from './heavy-cloud.mjs';

test('no config file means no cloud VM', () => {
  assert.equal(readConfig('/nonexistent/cloud'), null);
});

test('config is read with ~ expanded and defaults', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hc-')), 'cloud');
  fs.writeFileSync(f, 'CLOUD_INSTANCE_ID=computeinstance-abc\nCLOUD_IDENTITY=~/.config/k\n');
  const c = readConfig(f);
  assert.equal(c.instanceId, 'computeinstance-abc');
  assert.equal(c.profile, 'heavy-remote');
  assert.equal(c.user, 'heavy');
  assert.equal(c.identity, path.join(os.homedir(), '.config/k'));
});

test('cloud-init installs Node, the mirror, slots and the idle power-off', () => {
  const y = cloudInit({ user: 'heavy', pubkey: 'ssh-ed25519 AAAA test', hostKey: { priv: '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n', pub: 'ssh-ed25519 HOSTKEY heavy-cloud\n' }, idleMin: 20, slots: 4 });
  assert.match(y, /^#cloud-config\n/);
  assert.match(y, /node-v24\.22\.1-linux-x64\.tar\.xz/);
  assert.match(y, /git init -q --bare \/home\/heavy\/heavy-remote\.noindex\/mirror\.git/);
  assert.match(y, /seq 1 4/);
  assert.match(y, /HEAVY_REMOTE_SLOTS=4/);
  assert.match(y, /systemctl poweroff --no-block/);
  assert.match(y, /-mmin -20/);
  assert.match(y, /ssh-ed25519 AAAA test/);
  assert.match(y, /ed25519_public: ssh-ed25519 HOSTKEY/);
  assert.match(y, /User=heavy/);
  assert.doesNotMatch(y, /install -d -o/);
});

// heavy-remote's cloud gating, end to end with a stub Nebius CLI and an
// unreachable Studio. Needs a sideshift-monorepo checkout.
const repo = process.env.HEAVY_TEST_MONOREPO || path.join(os.homedir(), 'sideshift-monorepo');
test('only a job the VM can take asks Nebius, and it is not started before waiting', { skip: !fs.existsSync(path.join(repo, '.git')) && 'no monorepo checkout' }, async () => {
  const { spawnSync } = await import('node:child_process');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-gate-'));
  const calls = path.join(tmp, 'calls');
  const stub = path.join(tmp, 'nebius');
  fs.writeFileSync(stub, `#!/bin/sh\necho "$*" >> ${calls}\necho '{"status":{"state":"STOPPED"}}'\n`, { mode: 0o755 });
  const conf = path.join(tmp, 'cloud');
  fs.writeFileSync(conf, `CLOUD_INSTANCE_ID=computeinstance-test\nCLOUD_IDENTITY=${tmp}/k\nCLOUD_KNOWN_HOSTS=${tmp}/kh\n`);
  const here = path.dirname(new URL(import.meta.url).pathname);
  const run = (script, waited, clearCache = true) => {
    if (clearCache) fs.rmSync(path.join(os.homedir(), '.cache', 'heavy-cloud', 'status.json'), { force: true });
    return spawnSync(process.execPath, [path.join(here, 'heavy-remote.mjs'), '--started', path.join(tmp, 's'), '--skip', path.join(tmp, 'skip'), '--waited', String(waited), '--', '/bin/zsh', '-c', `cd ${repo} && ${script}`], {
      env: { ...process.env, HEAVY_REMOTE_HOST: '192.0.2.1', HEAVY_CLOUD_CONFIG: conf, NEBIUS_BIN: stub },
      encoding: 'utf8',
      timeout: 60_000,
    });
  };
  const lines = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n') : []);
  try {
    assert.equal(run('cd android && ./gradlew testDebugUnitTest', 600).status, 0);
    assert.equal(lines().length, 0, 'a Gradle job never touches the VM');
    assert.equal(run('npx vitest run lib/x.test.ts', 5).status, 0);
    assert.equal(lines().length, 1, 'checks if VM is already running');
    assert.ok(!lines().some((l) => /instance start/.test(l)), 'does not start a stopped VM before wait threshold');
    assert.equal(run('npx vitest run lib/x.test.ts', 5, false).status, 0);
    assert.equal(lines().length, 1, 'STOPPED status is cached for 60s');
    assert.ok(!fs.existsSync(path.join(tmp, 's')), 'nothing ran: the VM is stopped');
  } finally {
    fs.rmSync(path.join(os.homedir(), '.cache', 'heavy-cloud', 'status.json'), { force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
