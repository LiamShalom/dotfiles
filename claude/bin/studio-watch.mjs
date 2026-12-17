#!/usr/bin/env node
// Pings Liam in Slack when the Mac Studio stops answering, and again when it is back.
// launchd (com.sideshift.studio-watch) runs it every 5 minutes on the MacBook.
//
// Probe: the Studio's SSH port on its Tailscale address must answer with an SSH banner. This is the
// same path heavy-remote uses, so "down" here means heavy jobs cannot reach it either. It needs no
// key, so a locked MacBook (key passphrase refused) is not reported as an outage.
// Alert: a Slackbot reminder from Liam's user token. A message he sends himself does not notify him;
// a reminder does.
//
//   studio-watch.mjs            one check (what launchd runs)
//   studio-watch.mjs --status   print the saved state
//   studio-watch.mjs --test     send a test ping
//   studio-watch.mjs --xcode    check now that the Studio has the MacBook's Xcode and iOS simulator
// Pause: touch ~/.claude/state/studio-watch.PAUSED
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const HOST = process.env.STUDIO_HOST || '100.87.245.47';
const PORT = 22;
const FAILS_TO_ALERT = 3; // 3 checks, 5 minutes apart: a reboot or short blip stays quiet
const REALERT_MS = 12 * 60 * 60 * 1000;
const HOME = os.homedir();
const STATE = path.join(HOME, '.claude/state/studio-watch.json');
const PAUSED = path.join(HOME, '.claude/state/studio-watch.PAUSED');
const LOG = path.join(HOME, '.claude/logs/studio-watch.log');

const log = (msg) => {
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  fs.appendFileSync(LOG, `${new Date().toISOString()} ${msg}\n`);
};

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return { status: 'up', fails: 0 }; }
}
function writeState(s) {
  fs.mkdirSync(path.dirname(STATE), { recursive: true });
  fs.writeFileSync(STATE, JSON.stringify(s, null, 2));
}

function probe(host, port, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    let buf = '';
    const done = (ok, why) => { sock.destroy(); resolve({ ok, why }); };
    sock.setTimeout(timeoutMs, () => done(false, 'timeout'));
    sock.on('data', (d) => { buf += d; if (buf.startsWith('SSH-')) done(true, buf.split('\r\n')[0]); });
    sock.on('error', (e) => done(false, e.code || e.message));
  });
}

// When the MacBook itself is offline, every probe fails; that is not a Studio outage.
function macbookOnline() {
  return new Promise((resolve) => {
      const s = net.connect({ host: 'slack.com', port: 443 });
      s.setTimeout(5000, () => { s.destroy(); resolve(false); });
      s.on('connect', () => { s.destroy(); resolve(true); });
      s.on('error', () => resolve(false));
    });
}

async function ping(text) {
  if (process.env.STUDIO_WATCH_DRY === '1') { log(`DRY ping: ${text}`); return 'dry'; }
  const token = execFileSync('security', ['find-generic-password', '-s', 'claude-slack-user-token', '-a', 'liam', '-w'],
    { encoding: 'utf8' }).trim();
  const body = new URLSearchParams({ text, time: 'in 1 minute' });
  const res = await fetch('https://slack.com/api/reminders.add', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const json = await res.json();
  if (!json.ok) throw new Error(`reminders.add: ${json.error}`);
  return json.reminder?.id;
}

const fmt = (ms) => new Date(ms).toLocaleString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit', month: 'short', day: 'numeric' }) + ' ET';
const mins = (ms) => { const m = Math.round(ms / 60000); return m < 120 ? `${m} min` : `${(m / 60).toFixed(1)} h`; };

// iOS jobs go to the Studio only when it can make the same simulator the MacBook uses. After the
// MacBook moved to Xcode 27.2 (2026-12-15) the Studio stayed on 26.6 without the iOS 27.2 runtime:
// every iOS job came back with "Invalid runtime" and ran on the MacBook's two slots for two days,
// while agents only saw "all slots are busy".
const XCODE_EVERY_MS = 60 * 60 * 1000;

function xcodeInfo(sh) {
  const out = sh('xcodebuild -version | tr "\\n" " "; echo; xcrun simctl list runtimes -j');
  const [version, ...rest] = out.split('\n');
  const ios = JSON.parse(rest.join('\n')).runtimes
    .filter((r) => r.isAvailable && r.platform === 'iOS')
    .map((r) => ({ id: r.identifier, version: r.version }));
  return { xcode: version.trim().replace(/\s+/g, ' '), ios };
}

function studioSh(cmd) {
  const vars = Object.fromEntries(fs.readFileSync(path.join(HOME, '.config/sideshift-pool/connection'), 'utf8')
    .split('\n').map((l) => l.match(/^(\w+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2].trim()]));
  return execFileSync('ssh', ['-i', vars.POOL_IDENTITY, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes',
    '-o', `UserKnownHostsFile=${vars.POOL_KNOWN_HOSTS}`, '-o', 'ConnectTimeout=8',
    `${vars.POOL_USER}@${process.env.STUDIO_HOST || vars.POOL_HOST}`, cmd], { encoding: 'utf8', timeout: 30_000 });
}

function xcodeMismatch(mac, studio) {
  const newest = [...mac.ios].sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))[0];
  const problems = [];
  if (mac.xcode !== studio.xcode) problems.push(`the Studio has ${studio.xcode || 'no Xcode'}, the MacBook ${mac.xcode}`);
  if (newest && !studio.ios.some((r) => r.id === newest.id)) problems.push(`the Studio lacks the iOS ${newest.version} simulator`);
  return problems.join('; ');
}

async function checkXcode(next, now) {
  if (now - (next.xcodeCheckedAt ?? 0) < XCODE_EVERY_MS) return;
  let problem;
  try {
    const local = (cmd) => execFileSync('/bin/sh', ['-c', cmd], { encoding: 'utf8', timeout: 30_000 });
    problem = xcodeMismatch(xcodeInfo(local), xcodeInfo(studioSh));
  } catch (e) {
    // A locked key or a slow Studio is not a mismatch; try again next run.
    log(`xcode check skipped: ${String(e.message).split('\n')[0]}`);
    return;
  }
  next.xcodeCheckedAt = now;
  if (!problem) {
    if (next.xcodeProblem) {
      try { await ping('Mac Studio Xcode matches the MacBook again: iOS jobs can run there.'); } catch (e) { log(`ping failed: ${e.message}`); }
      log('xcode back in sync');
    }
    delete next.xcodeProblem; delete next.xcodeAlert;
    return;
  }
  log(`xcode mismatch: ${problem}`);
  if (next.xcodeProblem === problem && now - (next.xcodeAlert ?? 0) < REALERT_MS) return;
  try {
    await ping(`Mac Studio cannot take iOS jobs: ${problem}. Every iOS build and test runs on the MacBook until they match. Fix: update the Studio's macOS if Xcode needs it, then Xcode (App Store), then \`xcodebuild -downloadPlatform iOS\` on the Studio.`);
    Object.assign(next, { xcodeProblem: problem, xcodeAlert: now });
    log('pinged Liam about xcode');
  } catch (e) { log(`ping failed: ${e.message}`); }
}

async function main() {
  const arg = process.argv[2];
  if (arg === '--status') { console.log(JSON.stringify(readState(), null, 2)); return; }
  if (arg === '--xcode') { const s = readState(); s.xcodeCheckedAt = 0; await checkXcode(s, Date.now()); writeState(s); console.log(s.xcodeProblem || 'Xcode matches'); return; }
  if (arg === '--test') { const id = await ping('Test from studio-watch: Mac Studio pings will look like this.'); console.log(`sent ${id}`); return; }
  if (fs.existsSync(PAUSED)) return;

  const now = Date.now();
  const s = readState();
  let r = await probe(HOST, PORT);
  if (!r.ok) { await new Promise((ok) => setTimeout(ok, 5000)); r = await probe(HOST, PORT); }

  if (r.ok) {
    if (s.status === 'down') {
      const since = s.downSince ?? s.firstFail ?? now;
      try {
        await ping(`Mac Studio is back: SSH answers again at ${HOST} (it was down about ${mins(now - since)}).`);
        log(`UP again after ${mins(now - since)}; pinged`);
      } catch (e) { log(`UP again; ping failed: ${e.message}`); return; } // keep "down" so the next run retries
    }
    const next = { ...s, status: 'up', fails: 0, lastOk: now };
    delete next.firstFail; delete next.downSince; delete next.lastWhy;
    await checkXcode(next, now);
    writeState(next);
    return;
  }

  if (!(await macbookOnline())) { log(`probe failed (${r.why}) but the MacBook is offline; not counted`); return; }

  const fails = (s.fails ?? 0) + 1;
  const firstFail = s.firstFail ?? now;
  const next = { ...s, fails, firstFail, lastWhy: r.why };
  log(`probe failed (${r.why}), ${fails} in a row`);

  const due = fails >= FAILS_TO_ALERT && (s.status !== 'down' || now - (s.lastAlert ?? 0) >= REALERT_MS);
  if (due) {
    const lead = s.status === 'down' ? 'Mac Studio is STILL unreachable' : 'Mac Studio is unreachable';
    try {
      await ping(`${lead}: SSH at ${HOST} has not answered since ${fmt(firstFail)} (${r.why}). Heavy jobs fall back to the MacBook until it is back. Recovery steps: memory note mac-studio-host-facts.`);
      Object.assign(next, { status: 'down', downSince: s.downSince ?? firstFail, lastAlert: now });
      log('pinged Liam');
    } catch (e) { log(`ping failed: ${e.message}`); }
  }
  writeState(next);
}

setTimeout(() => { log('error: run took over 60 s; gave up'); process.exit(1); }, 60_000).unref();
main().catch((e) => { log(`error: ${e.stack || e}`); process.exit(1); });
