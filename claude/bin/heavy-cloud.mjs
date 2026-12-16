#!/usr/bin/env node
// heavy-cloud.mjs — the Nebius VM that takes heavy jobs when the Mac Studio is
// down or full and the MacBook's own slots are full too. heavy-remote.mjs
// imports cloudTarget(); the commands below are for setup and checks.
//
//   heavy-cloud setup [--profile heavy-remote] [--preset 32vcpu-128gb] [--disk-gb 100] [--slots 4]
//                     create the VM, record its host key, seed the mirror
//   heavy-cloud status   print {state, ip}
//   heavy-cloud start    start the VM and wait until SSH answers
//   heavy-cloud stop     stop it (it also stops itself after 20 idle minutes)
//   heavy-cloud ssh [cmd]
//
// The VM runs only while it has work: heavy-remote starts it when a job would
// otherwise wait, and the VM powers itself off after HEAVY_CLOUD_IDLE_MIN idle
// minutes. It is created with recovery policy FAIL, so that power-off leaves it
// STOPPED (only its disk is billed) instead of being restarted.
//
// Before setup (once): a Nebius account with billing, the CLI
// (curl -sSL https://storage.eu-north1.nebius.cloud/cli/install.sh | bash), a
// browser-login profile (`nebius profile create`), then a service account in
// the editors group with its own profile, so start/stop never needs a browser:
//   SA=$(nebius iam service-account create --name heavy-remote --format jsonpath='{.metadata.id}')
//   nebius iam group-membership create --parent-id <editors group id> --member-id $SA
//   nebius iam auth-public-key generate --service-account-id $SA --output ~/.nebius/heavy-remote.json
//   nebius profile create --endpoint api.nebius.cloud --service-account-file ~/.nebius/heavy-remote.json \
//     --parent-id <project id> --profile heavy-remote
// Cost (2026-12 list prices, cpu-d3 AMD Genoa): 32 vCPU / 128 GiB is about
// $1.06 per running hour; stopped, only the 100 GiB disk is billed (~$7/month).
//
// Config: ~/.config/sideshift-pool/cloud (written by setup):
//   CLOUD_PROFILE=heavy-remote      Nebius CLI profile (a service account)
//   CLOUD_INSTANCE_ID=computeinstance-...
//   CLOUD_USER=heavy
//   CLOUD_IDENTITY=~/.config/sideshift-pool/cloud_ed25519
//   CLOUD_KNOWN_HOSTS=~/.config/sideshift-pool/known_hosts   (host key under alias heavy-cloud)
//   CLOUD_HOST=1.2.3.4              optional fixed address; else read from Nebius
//   CLOUD_PORT=22                   optional SSH port
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOME = os.homedir();
const CONFIG = process.env.HEAVY_CLOUD_CONFIG || path.join(HOME, '.config', 'sideshift-pool', 'cloud');
const CACHE = path.join(HOME, '.cache', 'heavy-cloud');
const LOG = path.join(HOME, '.claude', 'logs', 'heavy-remote.log');
export const HOST_KEY_ALIAS = 'heavy-cloud';
const NODE_VERSION = 'v24.22.1';
const NEBIUS = process.env.NEBIUS_BIN || [path.join(HOME, '.nebius', 'bin', 'nebius'), '/opt/homebrew/bin/nebius'].find((p) => fs.existsSync(p)) || 'nebius';

function log(line) {
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    fs.appendFileSync(LOG, `${new Date().toISOString()} ${process.pid} cloud: ${line}\n`);
  } catch {}
}

export function readConfig(file = CONFIG) {
  if (!fs.existsSync(file)) return null;
  const v = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^(\w+)=(.*)$/);
    if (m) v[m[1]] = m[2].trim().replace(/^~(?=\/)/, HOME);
  }
  if (!v.CLOUD_INSTANCE_ID && !v.CLOUD_HOST) return null;
  return {
    profile: v.CLOUD_PROFILE || 'heavy-remote',
    instanceId: v.CLOUD_INSTANCE_ID,
    user: v.CLOUD_USER || 'heavy',
    identity: v.CLOUD_IDENTITY,
    knownHosts: v.CLOUD_KNOWN_HOSTS,
    host: v.CLOUD_HOST || null,
    port: v.CLOUD_PORT || null,
  };
}

function nebius(cfg, args, timeout = 30_000) {
  const r = spawnSync(NEBIUS, [...args, '-p', cfg.profile, '--format', 'json', '--no-check-update', '--no-progress'], { encoding: 'utf8', timeout });
  // The first "Error:" line carries the cause; the last line is only a trace id.
  if (r.status !== 0) throw new Error((r.stderr || '').split('\n').find((l) => /^Error:/.test(l))?.slice(7) || r.error?.message || `nebius exited ${r.status}`);
  return r.stdout.trim() ? JSON.parse(r.stdout) : {};
}

/** {state: RUNNING|STOPPED|STARTING|..., ip} from Nebius. */
export function instanceStatus(cfg) {
  const j = nebius(cfg, ['compute', 'instance', 'get', '--id', cfg.instanceId]);
  const st = j.status ?? {};
  const ip = (st.network_interfaces ?? st.networkInterfaces ?? [])[0];
  const pub = ip?.public_ip_address ?? ip?.publicIpAddress;
  return { state: st.state ?? 'UNKNOWN', ip: (pub?.address ?? '').replace(/\/\d+$/, '') || null };
}

/**
 * Where heavy-remote can send a job now: {ok:true, host} when the VM runs, or
 * {ok:false, reason}. A stopped VM is started in the background, so the caller
 * keeps its place in the local queue and asks again on its next retry. A
 * RUNNING answer is cached for 60 s: every waiting job asks every 30 s.
 */
export function cloudTarget(cfg, { start = true } = {}) {
  if (cfg.host && !cfg.instanceId) return { ok: true, host: cfg.host };
  const cacheFile = path.join(CACHE, 'status.json');
  try {
    const c = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (Date.now() - c.at < 60_000) {
      if (c.state === 'RUNNING' && (cfg.host || c.ip)) return { ok: true, host: cfg.host || c.ip };
      if (!start && c.state === 'STOPPED') return { ok: false, reason: 'cloud VM is stopped (cached)' };
    }
  } catch {}
  let s;
  try {
    s = instanceStatus(cfg);
  } catch (e) {
    return { ok: false, reason: `nebius status failed (${e.message})` };
  }
  fs.mkdirSync(CACHE, { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify({ ...s, at: Date.now() }));
  if (s.state === 'RUNNING' && (cfg.host || s.ip)) return { ok: true, host: cfg.host || s.ip };
  if (s.state === 'STOPPED') {
    if (!start) return { ok: false, reason: 'cloud VM is stopped (not started for a quick job)' };
    startInBackground();
    return { ok: false, reason: 'cloud VM was stopped; starting it' };
  }
  return { ok: false, reason: `cloud VM is ${s.state}` };
}

// One starter at a time across every waiting job: the lock file names its pid.
function startInBackground() {
  fs.mkdirSync(CACHE, { recursive: true });
  const lock = path.join(CACHE, 'starting.pid');
  try {
    const pid = Number(fs.readFileSync(lock, 'utf8'));
    if (pid && isAlive(pid)) return;
  } catch {}
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'start'], { detached: true, stdio: 'ignore' });
  fs.writeFileSync(lock, String(child.pid));
  child.unref();
  log(`starting the VM (pid ${child.pid})`);
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function sshArgs(cfg, host) {
  return [
    '-i', cfg.identity, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', `UserKnownHostsFile=${cfg.knownHosts}`,
    '-o', `HostKeyAlias=${HOST_KEY_ALIAS}`, '-o', 'ConnectTimeout=6', ...(cfg.port ? ['-o', `Port=${cfg.port}`] : []), `${cfg.user}@${host}`,
  ];
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(cfg, want, secs) {
  const end = Date.now() + secs * 1000;
  for (;;) {
    const s = instanceStatus(cfg);
    if (s.state === want && (want !== 'RUNNING' || s.ip)) return s;
    if (Date.now() > end) throw new Error(`VM still ${s.state} after ${secs}s`);
    await sleep(5000);
  }
}

async function waitForSsh(cfg, host, secs) {
  const end = Date.now() + secs * 1000;
  for (;;) {
    if (spawnSync('ssh', [...sshArgs(cfg, host), 'true'], { timeout: 15_000 }).status === 0) return;
    if (Date.now() > end) throw new Error(`no SSH answer from ${host} after ${secs}s`);
    await sleep(5000);
  }
}

async function start(cfg) {
  let s = instanceStatus(cfg);
  if (s.state === 'STOPPED') {
    log('nebius compute instance start');
    nebius(cfg, ['compute', 'instance', 'start', '--id', cfg.instanceId], 300_000);
  }
  s = await waitFor(cfg, 'RUNNING', 300);
  await waitForSsh(cfg, cfg.host || s.ip, 180);
  fs.mkdirSync(CACHE, { recursive: true });
  fs.writeFileSync(path.join(CACHE, 'status.json'), JSON.stringify({ ...s, at: Date.now() }));
  log(`VM running at ${s.ip}`);
  return s;
}

// The VM side: packages, the official Node build heavy-remote expects, the
// mirror repo, and a timer that powers it off after IDLE_MIN minutes with no
// job holding a slot. Taking every slot lock first means no job starts while
// it shuts down. It runs as the job user, not root (jobs can replace these files
// with symlinks); sudoers lets that user run only the power-off.
export function cloudInit({ user, pubkey, hostKey, idleMin = 20, slots = 4, maxHours = 8 }) {
  const R = `/home/${user}/heavy-remote.noindex`;
  const idle = `#!/bin/bash
R=${R}
stamp=$R/state/last-busy
mkdir -p $R/slots $R/state
[ -e $stamp ] || touch $stamp
poweroff_now() {
  logger "heavy-idle: $1, powering off"
  sudo -n /usr/bin/systemctl poweroff --no-block
  # Hold the slots until the power-off ends this script.
  sleep 300
  exit 0
}
# Backstop: after ${maxHours} h up, take each slot as its job ends (a hung job
# or set-up gets at most 45 min more), then power off, busy or not.
if awk '{ exit !($1 > ${maxHours} * 3600) }' /proc/uptime; then
  for f in $R/slots/slot.*; do
    [ -f "$f" ] && [ ! -L "$f" ] || continue
    exec {fd}>"$f"
    flock -w 2700 $fd
  done
  poweroff_now "up ${maxHours} h"
fi
for f in $R/slots/slot.*; do
  [ -f "$f" ] && [ ! -L "$f" ] || continue
  flock -n "$f" true || { touch $stamp; exit 0; }
done
# Any job set-up still running (an install, a checkout) counts as busy too.
pgrep -u ${user} -f 'helper-.*\\.sh (run|build-install)' >/dev/null && { touch $stamp; exit 0; }
[ -n "$(find $stamp -mmin -${idleMin})" ] && exit 0
awk '{ exit ($1 < ${idleMin} * 60) }' /proc/uptime || exit 0
for f in $R/slots/slot.*; do
  [ -f "$f" ] && [ ! -L "$f" ] || continue
  exec {fd}>"$f"
  flock -n $fd || exit 0
done
poweroff_now "no job for ${idleMin} min"
`;
  const ind = (s, n) => s.split('\n').map((l) => ' '.repeat(n) + l).join('\n');
  return `#cloud-config
users:
  - name: ${user}
    shell: /bin/bash
    ssh_authorized_keys:
      - ${pubkey}
ssh_pwauth: false
disable_root: true
# The host key comes from setup on the MacBook, so it is pinned before first contact.
ssh_keys:
  ed25519_private: |
${ind(hostKey.priv.trim(), 4)}
  ed25519_public: ${hostKey.pub.trim()}
package_update: true
packages: [zsh, git, perl, build-essential, python3, curl, xz-utils, ca-certificates]
write_files:
  - path: /usr/local/bin/heavy-idle
    permissions: '0755'
    content: |
${ind(idle, 6)}
  - path: /etc/systemd/system/heavy-idle.service
    content: |
      [Service]
      Type=oneshot
      User=${user}
      ExecStart=/usr/local/bin/heavy-idle
  - path: /etc/sudoers.d/heavy-idle
    permissions: '0440'
    content: |
      ${user} ALL=(root) NOPASSWD: /usr/bin/systemctl poweroff --no-block
  - path: /etc/systemd/system/heavy-idle.timer
    content: |
      [Timer]
      OnBootSec=5min
      OnUnitActiveSec=1min
      [Install]
      WantedBy=timers.target
  - path: /etc/ssh/sshd_config.d/50-heavy.conf
    content: |
      PasswordAuthentication no
      KbdInteractiveAuthentication no
      MaxStartups 100:30:200
      MaxSessions 100
runcmd:
  - [sh, -c, "mkdir -p ${R}/node24 ${R}/bin ${R}/slots ${R}/state && curl -fsSL https://nodejs.org/dist/${NODE_VERSION}/node-${NODE_VERSION}-linux-x64.tar.xz | tar -xJ --strip-components=1 -C ${R}/node24"]
  - [sh, -c, "git init -q --bare ${R}/mirror.git && for i in $(seq 1 ${slots}); do : > ${R}/slots/slot.$i; done && chown -R ${user}:${user} /home/${user}"]
  - [sh, -c, "echo HEAVY_REMOTE_SLOTS=${slots} >> /etc/environment"]
  - [systemctl, restart, ssh]
  - [systemctl, enable, --now, heavy-idle.timer]
`;
}

async function setup(args) {
  const opt = (name, def) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : def;
  };
  const profile = opt('profile', 'heavy-remote');
  const preset = opt('preset', '32vcpu-128gb');
  const diskGb = opt('disk-gb', '100');
  const slots = Number(opt('slots', '8'));
  const user = 'heavy';
  const dir = path.join(HOME, '.config', 'sideshift-pool');
  const identity = path.join(dir, 'cloud_ed25519');
  const knownHosts = path.join(dir, 'known_hosts');
  const cfg = { profile, user, identity, knownHosts };
  if (!fs.existsSync(identity)) spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'heavy-cloud', '-f', identity], { stdio: 'inherit' });
  const pubkey = fs.readFileSync(identity + '.pub', 'utf8').trim();
  const step = (m) => console.log(`heavy-cloud: ${m}`);
  const known = () => (fs.existsSync(knownHosts) ? fs.readFileSync(knownHosts, 'utf8').split('\n').filter(Boolean) : []);

  let subnet = (nebius(cfg, ['vpc', 'subnet', 'list']).items ?? [])[0]?.metadata?.id;
  // A new project can come without a network: make one with the default address pools.
  if (!subnet) {
    const net = (nebius(cfg, ['vpc', 'network', 'list']).items ?? [])[0]?.metadata?.id ?? nebius(cfg, ['vpc', 'network', 'create', '--name', 'heavy-remote'], 300_000).metadata?.id;
    subnet = nebius(cfg, ['vpc', 'subnet', 'create', '--name', 'heavy-remote', '--network-id', net], 300_000).metadata?.id;
  }
  if (!subnet) throw new Error('could not find or create a VPC subnet');
  step(`subnet ${subnet}`);
  const existing = (nebius(cfg, ['compute', 'instance', 'list']).items ?? []).find((i) => i.metadata?.name === 'heavy-remote');
  let id = existing?.metadata?.id;
  if (!id) {
    // The VM's SSH host key, made here and pinned (under the alias) before the VM
    // exists, so its first answer is checked like every later one.
    const kdir = fs.mkdtempSync(path.join(os.tmpdir(), 'heavy-cloud-hostkey-'));
    spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', HOST_KEY_ALIAS, '-f', path.join(kdir, 'k')]);
    const hostKey = { priv: fs.readFileSync(path.join(kdir, 'k'), 'utf8'), pub: fs.readFileSync(path.join(kdir, 'k.pub'), 'utf8') };
    fs.rmSync(kdir, { recursive: true, force: true });
    const pin = `${HOST_KEY_ALIAS} ${hostKey.pub.trim().split(' ').slice(0, 2).join(' ')}`;
    fs.writeFileSync(knownHosts, [...known().filter((l) => !l.startsWith(HOST_KEY_ALIAS + ' ')), pin].join('\n') + '\n');
    // A failed earlier run may have left the boot disk: reuse it rather than leave it billing.
    const disk = (nebius(cfg, ['compute', 'disk', 'list']).items ?? []).find((d) => d.metadata?.name === 'heavy-remote-boot') ??
      nebius(cfg, ['compute', 'disk', 'create', '--name', 'heavy-remote-boot', '--size-gibibytes', diskGb, '--type', 'network_ssd',
        '--source-image-family-image-family', 'ubuntu24.04-driverless', '--block-size-bytes', '4096'], 600_000);
    const diskId = disk.metadata?.id ?? disk.resource_id;
    step(`boot disk ${diskId} (${diskGb} GiB)`);
    const inst = nebius(cfg, ['compute', 'instance', 'create', '--name', 'heavy-remote',
      '--resources-platform', 'cpu-d3', '--resources-preset', preset,
      '--boot-disk-existing-disk-id', diskId, '--boot-disk-attach-mode', 'read_write', '--boot-disk-device-id', 'boot-disk',
      '--recovery-policy', 'fail',
      '--network-interfaces', JSON.stringify([{ name: 'eth0', subnet_id: subnet, ip_address: {}, public_ip_address: {} }]),
      '--cloud-init-user-data', cloudInit({ user, pubkey, hostKey, slots })], 600_000);
    id = inst.metadata?.id ?? inst.resource_id;
    step(`instance ${id} (cpu-d3 ${preset})`);
  } else {
    step(`instance ${id} already exists`);
    if (!known().some((l) => l.startsWith(HOST_KEY_ALIAS + ' '))) throw new Error(`no pinned host key for ${HOST_KEY_ALIAS} in ${knownHosts}; delete the instance and its disk, then run setup again`);
  }
  cfg.instanceId = id;
  const s = await waitFor(cfg, 'RUNNING', 600);
  step(`running at ${s.ip}`);
  await waitForSsh(cfg, s.ip, 600);
  step('waiting for cloud-init (packages, Node)');
  spawnSync('ssh', [...sshArgs(cfg, s.ip), 'cloud-init status --wait >/dev/null; cloud-init status'], { stdio: 'inherit', timeout: 900_000 });
  fs.writeFileSync(CONFIG, [`CLOUD_PROFILE=${profile}`, `CLOUD_INSTANCE_ID=${id}`, `CLOUD_USER=${user}`, `CLOUD_IDENTITY=${identity}`, `CLOUD_KNOWN_HOSTS=${knownHosts}`].join('\n') + '\n');
  step(`wrote ${CONFIG}`);
  // The first push carries the whole history (~2 GB); jobs then push only new commits.
  step('seeding the mirror with origin/main (one-time, ~2 GB)');
  const repo = path.join(HOME, 'sideshift-monorepo');
  const r = spawnSync('git', ['-C', repo, 'push', '-q', '--no-verify', `${user}@${s.ip}:heavy-remote.noindex/mirror.git`, '+refs/remotes/origin/main:refs/remotes/origin/main'], {
    stdio: 'inherit',
    env: { ...process.env, GIT_SSH_COMMAND: ['ssh', ...sshArgs(cfg, s.ip).slice(0, -1)].join(' ') },
  });
  if (r.status !== 0) throw new Error('mirror seed push failed');
  step('done. Try it: HEAVY_CLOUD_FORCE=1 ~/.claude/bin/heavy node scripts/agent-preflight.mjs (from a monorepo worktree)');
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'setup') return setup(rest);
  const cfg = readConfig();
  if (!cfg) throw new Error(`no cloud VM configured (${CONFIG}); run heavy-cloud setup`);
  if (cmd === 'status') return console.log(JSON.stringify(instanceStatus(cfg)));
  if (cmd === 'start') {
    try {
      return console.log(JSON.stringify(await start(cfg)));
    } finally {
      fs.rmSync(path.join(CACHE, 'starting.pid'), { force: true });
    }
  }
  if (cmd === 'stop') {
    nebius(cfg, ['compute', 'instance', 'stop', '--id', cfg.instanceId], 300_000);
    fs.rmSync(path.join(CACHE, 'status.json'), { force: true });
    return console.log(JSON.stringify(instanceStatus(cfg)));
  }
  if (cmd === 'ssh') {
    const host = cfg.host || instanceStatus(cfg).ip;
    return void spawnSync('ssh', [...sshArgs(cfg, host), ...rest], { stdio: 'inherit' });
  }
  throw new Error('usage: heavy-cloud setup|status|start|stop|ssh');
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    log(`error: ${e.message}`);
    console.error(`heavy-cloud: ${e.message}`);
    process.exit(1);
  });
}
