#!/usr/bin/env node
// heavy-remote.mjs — run one queued heavy job on the Mac Studio instead of on
// the MacBook. bin/heavy calls it before it takes a local slot, and again while
// it waits for one (pools `slot` and `xcode`); the agent sees the same output,
// exit code and files.
//
// When the Studio is down or full and the job has already waited here for
// HEAVY_CLOUD_AFTER_SECS, a monorepo `slot` job goes to the Nebius cloud VM
// instead (bin/heavy-cloud.mjs; Linux, started on demand, stops itself when idle).
//
//   node heavy-remote.mjs --started F --queued F --skip F --max-secs N --waited SECS -- <command...>
//
// The job ran remotely only when F(--started) exists afterwards; then the exit
// code is the job's. Otherwise nothing ran and heavy keeps waiting locally.
// --skip is written when this job can never run remotely (a local-only path,
// secrets, devices), so heavy stops asking.
//
// Steps: plan (pure, see planJob) → probe the Studio → push the commit to its
// mirror → stream uncommitted files + inputs → run under a remote slot → copy
// back the files the job wrote. The Studio side is heavy-remote-helper.sh.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOST_KEY_ALIAS, cloudTarget, readConfig as readCloudConfig } from './heavy-cloud.mjs';
import { MODAL_REMOTE_PATHS, readModalConfig } from './heavy-modal.mjs';

const HOME = os.homedir();
const HERE = path.dirname(fs.realpathSync(fileURLToPath(import.meta.url)));
const HELPER = path.join(HERE, 'heavy-remote-helper.sh');
const NODE_VERSION = 'v24.22.1'; // the Studio's ~/heavy-remote.noindex/node24
const START_MARK = '\x01HEAVY-REMOTE-START';
const LOG = path.join(HOME, '.claude', 'logs', 'heavy-remote.log');
const MAX_UPLOAD = 200 * 1024 * 1024;
const MAX_COPY_BACK_DELETES = 200;
// A job's install, checkout and builds take about 5 GB; the floor keeps the
// Studio's own user from running out of disk.
const MIN_DISK_GB = Number(process.env.HEAVY_REMOTE_MIN_DISK_GB || 10);
// The cloud VM costs money while it runs: use it only for a job that has
// already waited this long for a local slot or memory.
const CLOUD_AFTER_SECS = Number(process.env.HEAVY_CLOUD_AFTER_SECS || 60);

const SHELLS = new Set(['/bin/zsh', '/bin/bash', '/bin/sh', 'zsh', 'bash', 'sh']);
// Anything that needs this Mac, its secrets or an outside account stays local.
const LOCAL_ONLY = [
  [/(^|[^\w/.-])~\//, 'uses ~/'],
  [/\$\{?HOME\b/, 'uses $HOME'],
  [/with-test-secrets|\bop\s+(run|read|inject)\b/, 'uses secrets'],
  [/\b(vercel|gcloud|firebase|cloud-sql-proxy|psql|docker|colima|gh|ssh|scp|rsync|curl|wget|open)\b/, 'uses a local tool or account'],
  [/\bgit\s+(push|pull|fetch|worktree|stash|checkout|switch|reset|commit|merge|rebase)\b/, 'changes git state'],
  [/\b(simctl|devicectl|adb|emulator|playwright)\b/, 'needs a device or browser'],
  [/\bnext\s+(dev|build|start)\b|\bnpm\s+(run\s+)?(dev|start)\b/, 'starts a server or build'],
  // Gradle tests, lint and screenshot records run there; an app this Mac installs, or a device run, does not.
  [/\bgradlew?\b(?:[^;&|]|>&|&>)*\s:?([\w-]+:)*(assemble|install|bundle|package|publish|build|uninstall|connected|deviceCheck|run)\w*\b/, 'builds or installs an app this Mac needs'],
  [/\bnpm\s+(ci|install|i|add|uninstall|update)\b|sideshift-setup/, 'installs packages'],
  // Build output is git-ignored; a whole app build or a bare tsup/tsc -b is needed here. The workspace
  // package build (`npm run build:packages`) may run remotely: copy-back returns its dist/ files.
  [/\bnpm\s+run\s+(-s\s+)?build\b(?!:packages(?![\w:-]))|\btsup\b|\btsc\b[^|;&]*\s(-b|--build)\b/, 'builds files this Mac needs'],
  [/localhost|127\.0\.0\.1|0\.0\.0\.0/, 'talks to a local server'],
  // Firebase emulators, the local Postgres, and repo scripts (backfills,
  // reconciles) that read secrets. The preflight and CI checks are fine.
  [/\bnpm\s+(run\s+)?(-s\s+)?test:(integration|repos|local-pg|e2e|firestore|storage|[\w-]*rules)/, 'needs local emulators or Postgres'],
  [/\b(tsx|ts-node|node|bun)\s+(\.\/)?scripts\/(?!agent-preflight\.mjs\b|ci\/)/, 'runs a repo script that may need secrets'],
  [/(^|[\s;&|(/])heavy(\s|$)/, 'nests heavy'],
];
// Passed to the Studio so tools format output as they do here (vitest reads
// CLAUDECODE). Any other variable of this shell that the job names keeps it local.
export const ENV_PASS = ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'AI_AGENT', 'CODEX_SANDBOX', 'CI', 'TZ', 'NO_COLOR', 'FORCE_COLOR', 'TERM', 'COLUMNS', 'LANG', 'LC_ALL'];
const SHELL_VARS = new Set(['PWD', 'OLDPWD', 'SHLVL', '_']);
// Also at the same path on the Studio: Xcode (DEVELOPER_DIR=... xcodebuild), Java 21
// and the Android SDK (JAVA_HOME=..., ANDROID_HOME=... ./gradlew).
const SYSTEM_PATHS = [
  '/bin/', '/usr/bin/', '/usr/sbin/', '/sbin/', '/dev/null', '/dev/stdout', '/dev/stderr', '/dev/fd/',
  '/Applications/Xcode.app/', '/opt/homebrew/opt/openjdk@21/', '/opt/homebrew/share/android-commandlinetools/',
];
const NODE24 = '/opt/homebrew/opt/node@24/bin/';
// An absolute path token: starts after a shell separator, quote, = or redirect.
const PATH_TOKEN = /(?<=^|[\s'"=<>(:,;|&])\/[^\s'"`;|&<>(),]*/g;

export const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/**
 * Decide whether a job can run on the Studio and rewrite its paths.
 * root: the job's git worktree; home: this Mac's home; remote: {wd, out, node}
 * absolute Studio paths. Returns {ok:false, reason} or
 * {ok:true, script, subdir, outputs: [local paths], uploads: [local files]}.
 * `stat` is injectable for tests.
 */
export function planJob(argv, { cwd, root, home, remote, pool = 'slot', linux = false, stat = statOrNull, env = process.env, rootDirExists = (d) => fs.existsSync('/' + d) }) {
  let script;
  if (argv.length === 3 && SHELLS.has(argv[0]) && argv[1] === '-c') script = argv[2];
  else if (SHELLS.has(argv[0])) return { ok: false, reason: 'unusual shell invocation' };
  else script = argv.map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : shq(a))).join(' ');

  const subdir = path.relative(root, cwd);
  if (subdir.startsWith('..') || path.isAbsolute(subdir)) return { ok: false, reason: 'runs outside its worktree' };
  for (const [re, reason] of LOCAL_ONLY) if (re.test(script)) return { ok: false, reason };
  // The cloud VM is Linux: Node jobs only, no Xcode, Java or Android SDK.
  if (linux && (!['slot', 'quick'].includes(pool) || /\b(xcodebuild|xcrun|gradlew?)\b/.test(script))) return { ok: false, reason: 'needs macOS tools' };
  const systemPaths = linux ? SYSTEM_PATHS.filter((s) => !/^\/(Applications|opt\/homebrew)\//.test(s)) : SYSTEM_PATHS;
  // iOS (pool xcode): simulator builds and tests only. The MacBook's simulators
  // are named by id; the Studio maps each to one of its own.
  let sims = [];
  if (pool === 'xcode') {
    if (!/\bxcodebuild\b/.test(script)) return { ok: false, reason: 'not an xcodebuild job' };
    if (/\barchive\b|-exportArchive|-allowProvisioning\w*|\binstall\b|\bcodesign\b/.test(script)) {
      return { ok: false, reason: 'archives or signs' };
    }
    // A result bundle inside the worktree comes back with the worktree's other new files.
    for (const [, bundle] of script.matchAll(/-resultBundlePath\s+['"]?([^\s'";&|<>()]+)/g)) {
      if (path.posix.normalize(bundle) !== bundle || !bundle.startsWith(root + '/')) return { ok: false, reason: 'writes a result bundle outside its worktree' };
    }
    const platforms = [...script.matchAll(/platform=([^,'"]*)/g)].map((m) => m[1]);
    const ids = [...script.matchAll(/\bid=([0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12})\b/g)].map((m) => m[1]);
    // `-destination id=<udid>` alone is fine: main() checks it is an iOS simulator on this Mac.
    if ((!platforms.length && !ids.length) || platforms.some((p) => p !== 'iOS Simulator')) return { ok: false, reason: 'not an iOS Simulator destination' };
    // A destination by name (name=iPhone 17) would need that simulator on the Studio.
    if (ids.length < platforms.length || /-destination\s+['"]?[^'"\s]*\bname=/.test(script)) return { ok: false, reason: 'names a simulator by name, not id' };
    sims = [...new Set(ids)];
    // A relative DerivedData folder would sit in the Studio worktree and come back as worktree files.
    if (/-(derivedDataPath|clonedSourcePackagesDirPath)\s+['"]?[^/\s'"]/.test(script)) return { ok: false, reason: 'uses a relative build folder' };
  } else if (/\bxcodebuild\b/.test(script)) return { ok: false, reason: 'needs a device or browser' };
  // Build caches stay on the Studio (kept per worktree), never copied back.
  const caches = [];
  for (const [flag, sub] of [['-derivedDataPath', ''], ['-clonedSourcePackagesDirPath', '-spm']]) {
    const m = script.match(new RegExp(`${flag}\\s+['"]?(/[^\\s'";&|<>()]+)`));
    if (m && remote.dd) caches.push([m[1].replace(/\/+$/, ''), remote.dd + sub]);
  }
  // A job's own Gradle home becomes one shared Gradle home there (Gradle locks it for concurrent builds).
  const gh = script.match(/\bGRADLE_USER_HOME=['"]?(\/[^\s'";&|<>()]+)/);
  if (gh && remote.gradle) caches.push([gh[1].replace(/\/+$/, ''), remote.gradle]);
  // Expand $CLAUDE_JOB_DIR/<path> before env-var checks when it points into
  // ~/.claude/jobs/, so preflight logs redirected there map to remote.out and
  // copy back instead of disqualifying the job.
  const jobDir = env.CLAUDE_JOB_DIR?.replace(/\/+$/, '');
  const jobsRoot = path.join(home, '.claude', 'jobs') + '/';
  if (jobDir && jobDir.startsWith(jobsRoot) && path.posix.normalize(jobDir) === jobDir && !/[\s'"`$&|;<>()]/.test(jobDir)) {
    script = script.replace(/(?<!\\)(?:\$\{CLAUDE_JOB_DIR\}|\$CLAUDE_JOB_DIR)(?=\/)/g, jobDir);
  }
  for (const [, name] of script.matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)/g)) {
    if (env[name] !== undefined && !ENV_PASS.includes(name) && !SHELL_VARS.has(name)) {
      return { ok: false, reason: `uses $${name} from this Mac's environment` };
    }
  }

  const outRoots = [path.join(home, '.claude', 'jobs') + '/', path.join(home, '.cache') + '/', '/tmp/', '/private/tmp/'];
  const outputs = new Set();
  const uploads = new Set();
  let reason = null;
  const rewritten = script.replace(PATH_TOKEN, (p) => {
    // `//` starts a URL's host (https://x) or a code comment, not a path.
    if (reason || p.startsWith('//')) return p;
    // A path starts with a folder that exists at / (Users, tmp, opt...); text like
    // sed's '/summary/,$p' or a regex does not.
    const first = p.split('/')[1];
    if (!first || !rootDirExists(first)) return p;
    const clean = p.length > 1 ? p.replace(/\/+$/, '') : p;
    for (const [local, there] of caches) if (clean === local || clean.startsWith(local + '/')) return there + clean.slice(local.length);
    if (clean === root || clean.startsWith(root + '/')) {
      // <root>/../x would reach outside the Studio worktree.
      if (path.posix.normalize(clean) !== clean) {
        reason = `names a path with .. (${clean})`;
        return p;
      }
      return remote.wd + clean.slice(root.length);
    }
    if (p.startsWith(NODE24)) return remote.node + '/' + p.slice(NODE24.length);
    if (systemPaths.some((s) => p === s.replace(/\/$/, '') || p.startsWith(s))) return p;
    if (outRoots.some((r) => clean.startsWith(r))) {
      const st = stat(clean);
      if (st?.isDirectory()) {
        reason = `names a local directory (${clean})`;
        return p;
      }
      if (st?.isFile()) {
        if (st.size > 5 * 1024 * 1024) {
          reason = `reads a large local file (${clean})`;
          return p;
        }
        uploads.add(clean);
      }
      outputs.add(clean);
      return remote.out + clean;
    }
    reason = `names a path that only exists here (${clean})`;
    return p;
  });
  if (reason) return { ok: false, reason };
  // The preflight diffs against --base <ref>; the Studio's mirror must have it.
  const refs = [...script.matchAll(/--base[\s=]+([^\s'";|&<>]+)/g)].map((m) => m[1]);
  const exports = ENV_PASS.filter((k) => env[k] !== undefined).map((k) => `export ${k}=${shq(env[k])}`);
  return {
    ok: true,
    script: exports.length ? `${exports.join('; ')}; ${rewritten}` : rewritten,
    subdir,
    outputs: [...outputs],
    uploads: [...uploads],
    refs,
    sims,
    caches,
  };
}

/**
 * Rewrite path prefixes in a byte stream. Whole lines are rewritten as they
 * arrive; a partial line (a progress bar) is written after 200 ms, so output
 * never stalls behind a missing newline.
 */
export function pathRewriter(pairs, emit) {
  let held = '';
  let timer = null;
  const decoder = new TextDecoder();
  const rewrite = (s) => pairs.reduce((acc, [from, to]) => acc.split(from).join(to), s);
  const flush = () => {
    clearTimeout(timer);
    timer = null;
    if (held) emit(rewrite(held));
    held = '';
  };
  return {
    write(buf) {
      held += decoder.decode(buf, { stream: true });
      const nl = held.lastIndexOf('\n');
      if (nl >= 0) {
        emit(rewrite(held.slice(0, nl + 1)));
        held = held.slice(nl + 1);
      }
      clearTimeout(timer);
      timer = held ? setTimeout(flush, 200) : null;
    },
    flush,
  };
}

/**
 * Where a file the Studio sent back may be written on this Mac, or null.
 * abs/<path>: only an output path the job's command named, in a folder that
 * really is under /tmp or ~/.claude/jobs. wd-changed/<path>: inside the
 * worktree, never under .git, never through a symlink. Creates the parent
 * folders inside the worktree unless mkdir is false.
 */
export function copyDestination(kind, rel, { root, outputs, home, mkdir = true }) {
  const lst = (p) => {
    try {
      return fs.lstatSync(p);
    } catch {
      return null;
    }
  };
  const real = (p) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return null;
    }
  };
  if (path.isAbsolute(rel) || rel.split('/').includes('..')) return null;
  if (kind === 'abs') {
    const to = '/' + rel;
    // A named path, or a file inside one (a folder the job created, such as a proof dir).
    if (!outputs.some((o) => to === o || to.startsWith(o + '/'))) return null;
    // The deepest folder that exists must resolve under an output root.
    let existing = path.dirname(to);
    while (!lst(existing)) existing = path.dirname(existing);
    const parent = real(existing);
    const roots = ['/private/tmp', real(path.join(home, '.claude', 'jobs')), real(path.join(home, '.cache'))].filter(Boolean);
    if (!parent || !roots.some((r) => parent === r || parent.startsWith(r + '/'))) return null;
    if (lst(to)?.isSymbolicLink()) return null;
    if (mkdir) fs.mkdirSync(path.dirname(to), { recursive: true });
    return to;
  }
  // macOS names are case- and normalization-insensitive: .GIT is .git.
  if (kind !== 'wd-changed' || rel.split('/').some((s) => s.normalize('NFC').toLowerCase() === '.git')) return null;
  const realRoot = real(root);
  const to = path.join(root, rel);
  // The deepest folder that exists must resolve inside the worktree.
  let existing = path.dirname(to);
  while (!lst(existing)) existing = path.dirname(existing);
  const r = real(existing);
  if (!realRoot || !r || (r !== realRoot && !r.startsWith(realRoot + '/'))) return null;
  if (lst(to)?.isSymbolicLink()) return null;
  if (mkdir) fs.mkdirSync(path.dirname(to), { recursive: true });
  return to;
}

function statOrNull(p) {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
}

function log(line) {
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    fs.appendFileSync(LOG, `${new Date().toISOString()} ${process.pid} ${line}\n`);
  } catch {}
}

function connection() {
  const file = path.join(HOME, '.config', 'sideshift-pool', 'connection');
  const vars = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^(\w+)=(.*)$/);
    if (m) vars[m[1]] = m[2].trim();
  }
  return {
    name: 'studio',
    label: 'the Mac Studio',
    host: process.env.HEAVY_REMOTE_HOST || vars.POOL_HOST,
    user: vars.POOL_USER,
    identity: vars.POOL_IDENTITY,
    knownHosts: vars.POOL_KNOWN_HOSTS,
    home: `/Users/${vars.POOL_USER}`,
    linux: false,
  };
}

function sshOptions(c, { shared = true } = {}) {
  fs.mkdirSync(path.join(HOME, '.ssh'), { recursive: true });
  return [
    // The key's passphrase lives in the data-protection keychain, which refuses
    // reads while the screen is locked; a copy in ssh-agent keeps working.
    '-i', c.identity, '-o', 'IdentitiesOnly=yes', '-o', 'UseKeychain=yes', '-o', 'AddKeysToAgent=yes', '-o', 'BatchMode=yes',
    '-o', `UserKnownHostsFile=${c.knownHosts}`, '-o', 'ConnectTimeout=4',
    // The cloud VM's address can change when it restarts; its key is filed under one name.
    ...(c.alias ? ['-o', `HostKeyAlias=${c.alias}`] : []),
    ...(c.port ? ['-o', `Port=${c.port}`] : []),
    // The job itself runs on a connection of its own: when this side dies, even
    // by SIGKILL, the Studio's session ends and the helper stops the job.
    ...(shared ? ['-o', 'ControlMaster=auto', '-o', `ControlPath=${HOME}/.ssh/cm-heavy-%C`, '-o', 'ControlPersist=600'] : ['-o', 'ControlMaster=no', '-o', 'ControlPath=none']),
    '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4',
  ];
}

const sha256 = (...parts) => {
  const h = createHash('sha256');
  for (const p of parts) h.update(p);
  return h.digest('hex');
};

function git(root, args, opts = {}) {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: opts.encoding ?? 'utf8', maxBuffer: 256 * 1024 * 1024, env: opts.env ?? process.env });
  return r.status === 0 ? r.stdout : null;
}

const STUDIO_BUSY_DIR = path.join('/tmp', `agent-heavy-${process.getuid?.() ?? 501}`);
const STUDIO_BUSY_TTL_MS = Number(process.env.HEAVY_STUDIO_BUSY_TTL_MS ?? 30_000);

function studioBusyPath(pool) {
  return path.join(STUDIO_BUSY_DIR, `studio-busy-${pool}.json`);
}

function readStudioBusyCache(pool, host) {
  if (!(STUDIO_BUSY_TTL_MS > 0)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(studioBusyPath(pool), 'utf8'));
    if (data && data.host === host && typeof data.until === 'number' && data.until > Date.now() && typeof data.reason === 'string') {
      return data.reason;
    }
  } catch {}
  return null;
}

function writeStudioBusyCache(pool, host, reason) {
  if (!(STUDIO_BUSY_TTL_MS > 0)) return;
  try {
    fs.mkdirSync(STUDIO_BUSY_DIR, { recursive: true });
    fs.writeFileSync(studioBusyPath(pool), JSON.stringify({ host, until: Date.now() + STUDIO_BUSY_TTL_MS, reason }));
  } catch {}
}

function parseArgs(argv) {
  const opts = {};
  let i = 0;
  for (; i < argv.length; i++) {
    if (argv[i] === '--') break;
    opts[argv[i].replace(/^--/, '')] = argv[++i];
  }
  return { opts, command: argv.slice(i + 1) };
}

async function main() {
  const { opts, command } = parseArgs(process.argv.slice(2));
  const started = Date.now();
  const skip = (reason) => {
    log(`local: ${reason} :: ${command.join(' ').slice(0, 200)}`);
    if (opts.skip) fs.writeFileSync(opts.skip, reason + '\n');
    return 0;
  };
  if (process.env.HEAVY_REMOTE === '0' || !command.length) return skip('disabled');

  const pool = opts.pool || 'slot';
  let cwd = fs.realpathSync(process.cwd());
  // Agents often start with `cd <worktree> &&` or name `-project <path>`: that
  // names the repo, whatever directory the agent's shell is in.
  const text = command.length === 3 && SHELLS.has(command[0]) ? command[2] : command.join(' ');
  const hint = text.match(/^\s*cd\s+['"]?(\/[^\s'";&|]+)/)?.[1] ?? (pool === 'xcode' ? text.match(/-(?:project|workspace)\s+['"]?(\/[^\s'";&|]+)/)?.[1] : undefined);
  const base = hint ? (statOrNull(hint)?.isDirectory() ? hint : path.dirname(hint)) : cwd;
  const top = statOrNull(base) ? git(base, ['rev-parse', '--show-toplevel']) : null;
  if (!top) return skip('not in a git checkout');
  const root = fs.realpathSync(top.trim());
  const repo = (git(root, ['config', 'remote.origin.url']) ?? '').trim().match(/([^/:]+?)(\.git)?$/)?.[1];
  if (!['sideshift-monorepo', 'sideshift-mobile'].includes(repo)) return skip('not a sideshift-monorepo or sideshift-mobile checkout');
  // The agent's own folder counts only when it is in the same checkout: a worktree
  // nested inside the main checkout is a different repo root.
  if (hint) {
    const own = git(cwd, ['rev-parse', '--show-toplevel'])?.trim();
    if (!own || fs.realpathSync(own) !== root) cwd = root;
  }
  const mirror = repo === 'sideshift-monorepo' ? 'mirror.git' : `mirrors/${repo}.git`;

  const forceModal = process.env.HEAVY_MODAL_FORCE === '1';
  const forceCloud = process.env.HEAVY_CLOUD_FORCE === '1';
  const hasModalOverride = Boolean(process.env.HEAVY_MODAL_DIR || process.env.HEAVY_MODAL_STATE);
  const cloudBackend = process.env.HEAVY_CLOUD_BACKEND || (process.env.HEAVY_CLOUD_CONFIG && !hasModalOverride && !forceModal ? 'nebius' : 'auto');
  let studioConn = null;
  let cachedStudioBusy = null;
  let r;
  if (forceModal || forceCloud) {
    r = { busy: `skipped (${forceModal ? 'HEAVY_MODAL_FORCE' : 'HEAVY_CLOUD_FORCE'}=1)` };
  } else {
    try {
      studioConn = connection();
    } catch {
      studioConn = null;
    }
    if (!studioConn) {
      r = { busy: 'no studio connection config' };
    } else {
      cachedStudioBusy = readStudioBusyCache(pool, studioConn.host);
      r = cachedStudioBusy ? { busy: `${cachedStudioBusy} (cached)` } : await attempt(studioConn);
    }
  }
  if (typeof r === 'number') return r;
  if (r.skip) return skip(r.skip);
  if (studioConn && !cachedStudioBusy && r.busy) writeStudioBusyCache(pool, studioConn.host, r.busy);
  log(`busy: ${r.busy}`);
  // iOS jobs have no cloud fallback: say once per job why the Studio did not take it, so a
  // Studio that cannot run iOS jobs at all is not reported as "the Mac is busy".
  if (pool === 'xcode' && opts.queued && !fs.existsSync(`${opts.queued}.told`)) {
    try { fs.writeFileSync(`${opts.queued}.told`, ''); } catch {}
    process.stderr.write(`heavy: the Mac Studio did not take this iOS job (${r.busy.replace(/ \(cached\)$/, '')}); it runs on this MacBook\n`);
  }
  if (process.env.HEAVY_CLOUD === '0' || !['slot', 'quick'].includes(pool) || repo !== 'sideshift-monorepo') return 0;
  const quick = opts.quick === '1';

  // Modal microVM overflow (preferred when configured & authenticated): 0.2s boot,
  // warm pool + unlimited ephemeral spill. Falls back to Nebius if unavailable.
  if (cloudBackend !== 'nebius') {
    const modal = readModalConfig();
    if (modal) {
      const modalFirst = process.env.HEAVY_MODAL_FIRST !== '0' && process.env.HEAVY_REMOTE_FIRST !== '0';
      const mayRunModal = forceModal || (!forceCloud && (quick || modalFirst || Number(opts.waited || 0) >= modal.waitAfterSecs));
      if (mayRunModal) {
        r = await attemptModal(modal);
        if (typeof r === 'number') return r;
        log(`modal busy: ${r.busy ?? r.skip}`);
      } else if (!forceCloud) {
        log(`modal busy: waiting ${modal.waitAfterSecs}s before Modal overflow`);
        return 0;
      }
    }
    if (cloudBackend === 'modal' || forceModal) return 0;
  }

  // The Nebius cloud VM: if it is already running, use it right away (no 60s wait);
  // if it is stopped, only start it once this job has waited CLOUD_AFTER_SECS.
  const cloud = readCloudConfig();
  if (!cloud) return 0;
  const mayStart = forceCloud || (!quick && Number(opts.waited || 0) >= CLOUD_AFTER_SECS);
  // Before cloudTarget, which may start a stopped VM: a job the VM cannot take must not touch it.
  const fit = planJob(command, { cwd, root, home: HOME, pool, linux: true, remote: { wd: '/w', out: '/o', node: '/n' } });
  if (!fit.ok) return log(`cloud busy: cannot run there: ${fit.reason}`), 0;
  const t = cloudTarget(cloud, { start: mayStart });
  if (!t.ok) return log(`cloud busy: ${t.reason}`), 0;
  r = await attempt({
    name: 'cloud', label: 'the cloud VM', host: t.host, user: cloud.user, identity: cloud.identity,
    knownHosts: cloud.knownHosts, port: cloud.port, alias: HOST_KEY_ALIAS, home: `/home/${cloud.user}`, linux: true,
  });
  if (typeof r === 'number') return r;
  log(`cloud busy: ${r.busy ?? r.skip}`);
  return 0;

  function applyCopyBack(back, rcIn, { plan, pairs, code, cancelled, label }) {
    let rc = rcIn;
    let copied = 0;
    const jobRc = statOrNull(path.join(back, '.rc')) ? Number(fs.readFileSync(path.join(back, '.rc'), 'utf8').trim()) : null;
    if (!cancelled) {
      if (Number.isInteger(jobRc)) rc = jobRc;
      else if (code === 255) process.stderr.write(`heavy: lost the connection to ${label} while the job ran\n`);
    }
    const walk = (dir, fn) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full, fn);
        else if (e.isFile()) fn(full);
      }
    };
    for (const kind of ['abs', 'wd-changed']) {
      const base = path.join(back, kind);
      if (!fs.existsSync(base)) continue;
      walk(base, (f) => {
        const to = copyDestination(kind, path.relative(base, f), { root, outputs: plan.outputs, home: HOME });
        if (!to) return void log(`refused copy-back of ${kind}/${path.relative(base, f)}`);
        const data = fs.readFileSync(f);
        const text =
          data.length < 64 * 1024 * 1024 && !data.subarray(0, 8192).includes(0) && pairs.some(([from]) => data.includes(from));
        if (text) {
          let rewritten = '';
          const w = pathRewriter(pairs, (s) => (rewritten += s));
          w.write(data);
          w.flush();
          fs.writeFileSync(to, rewritten);
        } else fs.writeFileSync(to, data);
        copied++;
      });
    }
    const deletedFile = path.join(back, 'wd-deleted');
    if (statOrNull(deletedFile)) {
      const deleted = fs.readFileSync(deletedFile, 'utf8').split('\0').filter(Boolean);
      // A job deletes a handful of files at most. A long list means the remote checkout was
      // incomplete, and acting on it once wiped 44,313 files from a worktree (2026-12-17).
      if (deleted.length > MAX_COPY_BACK_DELETES) {
        log(`refused copy-back of ${deleted.length} deletions (over ${MAX_COPY_BACK_DELETES}); first: ${deleted.slice(0, 3).join(', ')}`);
        process.stderr.write(`heavy: the remote run reported ${deleted.length} deleted files; none were deleted here\n`);
        return { rc, copied };
      }
      for (const f of deleted) {
        const target2 = copyDestination('wd-changed', f, { root, outputs: [], home: HOME, mkdir: false });
        if (target2) fs.rmSync(target2, { force: true });
      }
    }
    return { rc, copied };
  }

  async function attemptModal(modal) {
    const plan = planJob(command, { cwd, root, home: HOME, remote: MODAL_REMOTE_PATHS, pool, linux: true });
    if (!plan.ok) return { busy: `cannot run there: ${plan.reason}` };

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'heavy-modal-'));
    const uploadsDir = path.join(tmp, 'uploads');
    const uploadsTar = path.join(tmp, 'uploads.tar');
    const collectDir = path.join(tmp, 'collect');
    const cleanup = () => fs.rmSync(tmp, { recursive: true, force: true });
    let hasUploads = false;
    try {
      for (const f of plan.uploads) {
        const dest = path.join(uploadsDir, 'abs', f);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(f, dest, fs.constants.COPYFILE_FICLONE);
        hasUploads = true;
      }
      for (const f of plan.outputs) {
        if (statOrNull(path.dirname(f))?.isDirectory()) {
          fs.mkdirSync(path.join(uploadsDir, 'abs', path.dirname(f)), { recursive: true });
          hasUploads = true;
        }
      }
      if (hasUploads) {
        const tr = spawnSync('tar', ['-cf', uploadsTar, '-C', uploadsDir, '.'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
        if (tr.status !== 0) {
          cleanup();
          return { busy: 'could not tar Modal uploads' };
        }
      }
    } catch (e) {
      cleanup();
      return { busy: `could not stage Modal uploads: ${e.message}` };
    }

    const maxSecs = Number(opts['max-secs'] || 2700);
    const envFile = path.join(root, '.env.local');
    const runnerArgs = [
      modal.runner,
      '--root', root,
      '--subdir', plan.subdir || '.',
      '--script', plan.script,
      '--collect-dir', collectDir,
      '--start-mark', START_MARK,
      '--max-secs', String(maxSecs),
      ...(hasUploads ? ['--uploads-tar', uploadsTar] : []),
      ...(plan.refs.length ? ['--refs', plan.refs.join(',')] : []),
      ...(statOrNull(envFile)?.isFile() ? ['--env-file', envFile] : []),
    ];

    const child = spawn(modal.python, runnerArgs, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, MODAL_PROFILE: modal.profile, HEAVY_MODAL_STATE: modal.statePath },
    });

    const pairs = [[MODAL_REMOTE_PATHS.out, ''], [MODAL_REMOTE_PATHS.wd, root]].sort((a, b) => b[0].length - a[0].length);
    const out = pathRewriter(pairs, (s) => process.stdout.write(s));
    const err = pathRewriter(pairs, (s) => process.stderr.write(s));
    child.stdout.on('data', (buf) => out.write(buf));
    let seen = false;
    let pre = '';
    child.stderr.on('data', (buf) => {
      if (seen) return void err.write(buf);
      pre += buf.toString('utf8');
      const i = pre.indexOf(START_MARK);
      if (i < 0) return;
      seen = true;
      fs.writeFileSync(opts.started, '');
      if (opts.queued) fs.rmSync(opts.queued, { force: true });
      if (opts.pinwait) fs.rmSync(opts.pinwait, { force: true });
      log(`modal remote: started after ${((Date.now() - started) / 1000).toFixed(1)}s :: ${command.join(' ').slice(0, 200)}`);
      const rest = pre.slice(i + START_MARK.length).replace(/^\n/, '');
      if (rest) err.write(Buffer.from(rest));
    });
    let cancelled = null;
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      process.on(sig, () => {
        cancelled = sig;
        child.kill('SIGTERM');
      });
    }
    const [code, signal] = await new Promise((resolve) => child.on('close', (c2, s) => resolve([c2, s])));
    out.flush();
    err.flush();
    if (!seen) {
      cleanup();
      if (cancelled) return 130;
      const tail = pre.trim().split('\n').filter(Boolean).pop() ?? `exit ${code}`;
      return { busy: `not started (${tail})` };
    }
    let rc = code ?? 128 + (os.constants.signals[signal] ?? 15);
    if (cancelled) rc = cancelled === 'SIGINT' ? 130 : 143;

    let copied = 0;
    try {
      if (fs.existsSync(collectDir)) {
        const res = applyCopyBack(collectDir, rc, { plan, pairs, code, cancelled, label: 'Modal' });
        rc = res.rc;
        copied = res.copied;
      }
    } catch (e) {
      process.stderr.write(`heavy: could not copy the job's output files back from Modal (${e.message})\n`);
      if (rc === 0) rc = 1;
    }
    cleanup();
    log(`modal remote: finished rc=${rc} in ${((Date.now() - started) / 1000).toFixed(1)}s, ${copied} files back`);
    return rc;
  }

  // One remote host: the job's exit code when it ran there, else {busy} (try
  // again later) or {skip} (it can never run remotely).
  async function attempt(c) {
  const where = c.name === 'cloud' ? 'cloud ' : '';
  const busy = (m) => ({ busy: m });
  // Only the Studio's answer decides that a job is local-only: the cloud VM refuses more.
  const noRun = (m) => (c.name === 'studio' ? { skip: m } : { busy: `cannot run there: ${m}` });
  const job = `${Date.now()}-${process.pid}`;
  const key = `${path.basename(root).replace(/[^\w.-]/g, '_').slice(0, 40)}-${sha256(root).slice(0, 8)}`;
  // The real path, not the ~/heavy-remote symlink: Xcode prints real paths (see the helper).
  const rhome = `${c.home}/heavy-remote.noindex`;
  const remote = { wd: `${rhome}/work/${key}`, out: `${rhome}/out/${job}/abs`, node: `${rhome}/node24/bin`, dd: `${rhome}/dd/${key}`, gradle: `${rhome}/gradle-home` };
  const plan = planJob(command, { cwd, root, home: HOME, remote, pool, linux: c.linux });
  if (!plan.ok) return noRun(plan.reason);
  // Each MacBook simulator the job names: its device type and runtime, so the
  // Studio can use one of the same kind.
  let sims = '';
  if (plan.sims.length) {
    const list = JSON.parse(spawnSync('xcrun', ['simctl', 'list', 'devices', '-j'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).stdout || '{}');
    const specs = [];
    for (const udid of plan.sims) {
      const found = Object.entries(list.devices ?? {}).flatMap(([rt, ds]) => ds.map((d) => ({ ...d, rt }))).find((d) => d.udid === udid);
      if (!found) return noRun(`simulator ${udid} is not on this Mac`);
      if (!/\.iOS-/.test(found.rt)) return noRun(`simulator ${udid} is not an iOS simulator`);
      specs.push([udid, found.name, found.deviceTypeIdentifier, found.rt].join('|'));
    }
    sims = specs.join(';');
  }

  const read = (f) => statOrNull(path.join(root, f)) ? fs.readFileSync(path.join(root, f)) : Buffer.alloc(0);
  const depkey = statOrNull(path.join(root, 'package-lock.json')) ? sha256(read('package-lock.json'), read('.npmrc'), NODE_VERSION).slice(0, 20) : 'none';
  const ssh = sshOptions(c);
  const target = `${c.user}@${c.host}`;
  const helperHash = sha256(fs.readFileSync(HELPER)).slice(0, 12);
  const helper = `${rhome}/bin/helper-${helperHash}.sh`;
  const remoteCall = (args, input) =>
    spawnSync('ssh', [...ssh, target, args], { input, encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });

  const cloudSlotsEnv = c.name === 'cloud' ? `HEAVY_REMOTE_SLOTS=${Number(process.env.HEAVY_CLOUD_SLOTS || 8)} ` : '';
  // 1. Probe: is the Studio up, with a free slot, disk and memory?
  let probe = remoteCall(`${cloudSlotsEnv}${helper} probe ${depkey} ${pool}`);
  if (probe.status === 127 || /No such file/.test(probe.stderr ?? '')) {
    const up = remoteCall(`mkdir -p ${rhome}/bin && cat > ${helper}.tmp && chmod +x ${helper}.tmp && mv ${helper}.tmp ${helper}`, fs.readFileSync(HELPER));
    if (up.status !== 0) return busy(`helper upload failed: ${up.stderr?.trim()}`);
    probe = remoteCall(`${cloudSlotsEnv}${helper} probe ${depkey} ${pool}`);
  }
  if (probe.status !== 0) return busy(`${c.name} unreachable (${(probe.stderr || '').trim().split('\n').pop()})`);
  const p = Object.fromEntries(probe.stdout.trim().split(/\s+/).map((kv) => kv.split('=')));
  if (Number(p.slots) < 1) return busy(`no free ${c.name} slot`);
  // The helper's own floor: an iOS build's DerivedData is about 9 GB.
  const minDisk = pool === 'xcode' ? Math.max(MIN_DISK_GB, Number(process.env.HEAVY_REMOTE_XCODE_MIN_DISK_GB || 30)) : MIN_DISK_GB;
  if (Number(p.disk_gb) < minDisk) return busy(`${c.name} disk ${p.disk_gb} GB`);
  if (Number(p.mem) < 15) return busy(`${c.name} memory ${p.mem}%`);
  if (p.install === 'building') return busy(`${c.name} install building`);
  // Keep the Studio's copy of this worktree's .env.local current (owner-only).
  const envFile = path.join(root, '.env.local');
  const envData = statOrNull(envFile)?.isFile() ? fs.readFileSync(envFile) : null;
  if (envData && sha256(envData).slice(0, 12) !== p.env) {
    const up = remoteCall(`umask 077 && mkdir -p ${rhome}/secrets && cat > ${rhome}/secrets/env.local.tmp && mv ${rhome}/secrets/env.local.tmp ${rhome}/secrets/env.local`, envData);
    if (up.status !== 0) return busy('env upload failed');
    log(`synced .env.local to ${c.label}`);
  }

  // A repo's first job creates its mirror, filled from GitHub so the push is small.
  if (mirror !== 'mirror.git') {
    const init = spawnSync('ssh', [...ssh, target, `${helper} init-mirror ${mirror} ${repo}`], { encoding: 'utf8', timeout: 900_000 });
    if (init.status !== 0) return busy(`mirror init failed: ${(init.stderr || '').trim().split('\n').pop()}`);
  }
  const tProbe = Date.now();
  // 2. Code: push HEAD (and origin/main, the preflight's base) to the mirror.
  const sha = git(root, ['rev-parse', 'HEAD'])?.trim();
  if (!sha) return noRun('no HEAD commit');
  const sshCmd = ['ssh', ...ssh].map(shq).join(' ');
  const refspecs = [`+${sha}:refs/heavy/${key}`];
  if (git(root, ['rev-parse', '-q', '--verify', 'refs/remotes/origin/main'])) refspecs.push('+refs/remotes/origin/main:refs/remotes/origin/main');
  for (const ref of plan.refs) {
    const full = git(root, ['rev-parse', '--symbolic-full-name', ref])?.trim();
    // `--base origin/main` names a ref already pushed above; a push that names a ref twice is refused.
    if (full?.startsWith('refs/')) { if (!refspecs.includes(`+${full}:${full}`)) refspecs.push(`+${full}:${full}`); }
    else {
      const commit = git(root, ['rev-parse', '-q', '--verify', `${ref}^{commit}`])?.trim();
      if (!commit) return noRun(`--base ${ref} does not resolve here`);
      refspecs.push(`+${commit}:refs/heavy-base/${key}`);
    }
  }
  const push = spawnSync('git', ['-C', root, 'push', '-q', '--no-verify', `${target}:heavy-remote.noindex/${mirror}`, ...refspecs], {
    encoding: 'utf8',
    env: { ...process.env, GIT_SSH_COMMAND: sshCmd },
    timeout: 300_000,
  });
  // git's last line is always "failed to push some refs"; the cause is in the lines before it.
  if (push.status !== 0) return busy(`push failed: ${(push.stderr || '').trim().split('\n').slice(-3).join(' | ')}`);

  const tPush = Date.now();
  // 3. Stage uncommitted files (wd/), deletions and input files (abs/) as APFS clones.
  const z = (args) => (git(root, args) ?? '').split('\0').filter(Boolean);
  const changed = new Set([...z(['diff', '--name-only', '-z', 'HEAD']), ...z(['ls-files', '-o', '--exclude-standard', '-z'])]);
  const deleted = z(['diff', '--name-only', '-z', '--diff-filter=D', 'HEAD']);
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'heavy-remote-'));
  const cleanup = () => fs.rmSync(stage, { recursive: true, force: true });
  let bytes = 0;
  const put = (src, dest) => {
    const st = fs.lstatSync(src);
    bytes += st.size;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (st.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(src), dest);
    else fs.copyFileSync(src, dest, fs.constants.COPYFILE_FICLONE);
  };
  try {
    for (const f of changed) {
      const src = path.join(root, f);
      const st = statOrNull(src);
      if (st && !st.isDirectory()) put(src, path.join(stage, 'wd', f));
    }
    if (deleted.length) fs.writeFileSync(path.join(stage, 'wd.deleted'), deleted.join('\n') + '\n');
    for (const f of plan.uploads) put(f, path.join(stage, 'abs', f));
    // Only where the folder exists here: a missing folder must fail there too.
    for (const f of plan.outputs) {
      if (statOrNull(path.dirname(f))?.isDirectory()) fs.mkdirSync(path.join(stage, 'abs', path.dirname(f)), { recursive: true });
    }
  } catch (e) {
    cleanup();
    return noRun(`could not stage files: ${e.message}`);
  }
  if (bytes > MAX_UPLOAD) {
    cleanup();
    return noRun(`uncommitted files total ${Math.round(bytes / 1e6)} MB`);
  }

  const tStage = Date.now();
  // 4. Run. stdout streams straight through; stderr is held until the start
  // mark, so a job that never starts leaves no trace in the agent's output.
  const maxSecs = Number(opts['max-secs'] || 2700);
  const remoteCmd = `${cloudSlotsEnv}HEAVY_REMOTE_SUBDIR=${shq(plan.subdir || '.')} HEAVY_REMOTE_POOL=${pool} HEAVY_REMOTE_MIRROR=${shq(mirror)} HEAVY_REMOTE_SIMS=${shq(sims)} ${helper} run ${key} ${sha} ${depkey} ${job} ${maxSecs} ${shq(plan.script)}`;
  // COPYFILE_DISABLE: macOS tar would add ._ metadata files, which Linux unpacks as real files.
  const tar = spawn('tar', ['-cf', '-', '-C', stage, '.'], { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, COPYFILE_DISABLE: '1' } });
  const child = spawn('ssh', [...sshOptions(c, { shared: false }), target, remoteCmd], { stdio: ['pipe', 'pipe', 'pipe'] });
  tar.stdout.pipe(child.stdin);
  child.stdin.on('error', () => {});
  // Studio paths in the output (ESLint, tsc, pwd) read as this Mac's paths.
  // Longest first, so dd/<key>-spm is not read as dd/<key> + "-spm". Simulator
  // ids and their Studio folders are added when the helper reports them.
  const pairs = [[remote.out, ''], ...plan.caches.map(([local, there]) => [there, local]), [remote.wd, root]];
  const sortPairs = () => pairs.sort((a, b) => b[0].length - a[0].length);
  sortPairs();
  const out = pathRewriter(pairs, (s) => process.stdout.write(s));
  const err = pathRewriter(pairs, (s) => process.stderr.write(s));
  child.stdout.on('data', (buf) => out.write(buf));
  let seen = false;
  let pre = '';
  child.stderr.on('data', (buf) => {
    if (seen) return void err.write(buf);
    pre += buf.toString('utf8');
    const i = pre.indexOf(START_MARK);
    if (i < 0) return;
    seen = true;
    fs.writeFileSync(opts.started, '');
    // As a local slot does: the job no longer waits, and a pinned job no longer
    // holds other sessions' jobs back.
    if (opts.queued) fs.rmSync(opts.queued, { force: true });
    if (opts.pinwait) fs.rmSync(opts.pinwait, { force: true });
    const secs = (a, b) => ((b - a) / 1000).toFixed(1);
    const studio = pre.match(/heavy-remote: timing (.*)/)?.[1] ?? '';
    for (const [, studioId, macId] of (pre.match(/heavy-remote: sims (.*)/)?.[1] ?? '').matchAll(/([0-9A-F-]{36})=([0-9A-F-]{36})/g)) {
      pairs.push([`${c.home}/Library/Developer/CoreSimulator/Devices/${studioId}`, `${HOME}/Library/Developer/CoreSimulator/Devices/${macId}`], [studioId, macId]);
    }
    sortPairs();
    log(`${where}remote: started ${key} after ${secs(started, Date.now())}s (probe ${secs(started, tProbe)}s, push ${secs(tProbe, tPush)}s, stage ${secs(tPush, tStage)}s, studio ${studio}) :: ${command.join(' ').slice(0, 200)}`);
    const rest = pre.slice(i + START_MARK.length).replace(/^\n/, '');
    if (rest) err.write(Buffer.from(rest));
  });
  let cancelled = null;
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(sig, () => {
      cancelled = sig;
      // Before the start mark arrives the job may already run; killing the
      // connection stops it there as well (the helper watches its session).
      if (seen) remoteCall(`${helper} kill ${key}`);
      child.kill('SIGTERM');
    });
  }
  const [code, signal] = await new Promise((resolve) => child.on('close', (c2, s) => resolve([c2, s])));
  out.flush();
  err.flush();
  cleanup();
  if (!seen) {
    // Cancelled before it started: nothing ran, and heavy is exiting anyway.
    if (cancelled) return 130;
    return busy(`not started (${pre.trim().split('\n').filter((l) => l.startsWith('heavy-remote:')).pop() ?? `exit ${code}`})`);
  }
  let rc = code ?? 128 + (os.constants.signals[signal] ?? 15);
  if (cancelled) rc = cancelled === 'SIGINT' ? 130 : 143;

  // 5. Copy back what the job wrote: /tmp and ~/.claude/jobs outputs, worktree
  // files (snapshots, --fix, coverage/) and worktree deletions. A failure here
  // is reported but keeps the job's own exit code.
  const back = fs.mkdtempSync(path.join(os.tmpdir(), 'heavy-remote-back-'));
  let copied = 0;
  try {
    rc = copyBack();
  } catch (e) {
    process.stderr.write(`heavy: could not copy the job's output files back from ${c.label} (${e.message})\n`);
    if (rc === 0) rc = 1;
  }
  fs.rmSync(back, { recursive: true, force: true });
  log(`${where}remote: finished ${key} rc=${rc} in ${((Date.now() - started) / 1000).toFixed(1)}s, ${copied} files back`);
  return rc;

  function copyBack() {
    const collected = spawnSync('sh', ['-c', `ssh ${ssh.map(shq).join(' ')} ${shq(target)} ${shq(`${helper} collect ${job}`)} | tar -xf - -C ${shq(back)}`], { timeout: 300_000 });
    if (collected.status !== 0) throw new Error(`collect exited ${collected.status}`);
    const res = applyCopyBack(back, rc, { plan, pairs, code, cancelled, label: c.label });
    copied = res.copied;
    return res.rc;
  }
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts0 = parseArgs(process.argv.slice(2)).opts;
  main().then(
    // Exit only after piped output has drained, or its tail is lost.
    (rc) => process.stdout.write('', () => process.stderr.write('', () => process.exit(rc ?? 0))),
    (e) => {
      log(`error: ${e.stack || e}`);
      // Before the start nothing ran and heavy queues locally; after it, the
      // job's result is unknown, which must not read as success.
      const ranRemotely = opts0.started && statOrNull(opts0.started);
      if (ranRemotely) process.stderr.write(`heavy: the remote run failed: ${e.message}\n`);
      process.exit(ranRemotely ? 1 : 0);
    },
  );
}
