// proc-list.mjs: every process of this Mac as { pid, ppid, rssKB, ageSec, cmd }, without waiting on ps.
//
// ps and pgrep read the whole process table with one sysctl that waits on the kernel lock every
// process start and exit also takes. With ~2,000 processes and ~100 agents (2026-12-08) one ps took
// up to 7 minutes, so a job that relied on it went blind exactly when the Mac was slow. Session
// Board ships a helper (native/procs.c) that reads each process on its own and skips that lock;
// `procs --long` adds memory and start time. ps is the fallback when the helper is missing or old.
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const PROCS_HELPER = process.env.PROCS_HELPER || "/Applications/Session Board.app/Contents/Resources/procs";
// A copy built from Session Board's main (`proc-list.mjs --build`), for while the installed board is
// older than procs --long.
export const OWN_HELPER = join(homedir(), ".cache", "proc-list", "procs");

// `procs --long`: "pid ppid rss-kb start-epoch-seconds command". An old helper ignores --long and
// prints "pid ppid command": its first line (launchd, pid 1) then has no 10-digit start time.
export function parseLong(text, nowSec = Date.now() / 1000) {
	const lines = text.split("\n").filter(Boolean);
	if (!lines.some((line) => /^\d+ \d+ \d+ \d{9,} /.test(line))) return null;
	const out = [];
	for (const line of lines) {
		const m = line.match(/^(\d+) (\d+) (\d+) (\d+) (.*)$/);
		if (m) out.push({ pid: +m[1], ppid: +m[2], rssKB: +m[3], ageSec: +m[4] ? Math.max(0, Math.round(nowSec - +m[4])) : 0, cmd: m[5] });
	}
	return out;
}

// ps's etime: [[dd-]hh:]mm:ss
export function etimeSeconds(s) {
	const [days, rest] = s.includes("-") ? s.split("-") : ["0", s];
	const p = rest.split(":").map(Number);
	while (p.length < 3) p.unshift(0);
	return Number(days) * 86400 + p[0] * 3600 + p[1] * 60 + p[2];
}

export function parsePs(text) {
	const out = [];
	for (const line of text.split("\n")) {
		const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);
		if (m) out.push({ pid: +m[1], ppid: +m[2], rssKB: +m[3], ageSec: etimeSeconds(m[4]), cmd: m[5] });
	}
	return out;
}

// Throws when neither source answers in time. Never returns a short list: a cut-off list reads as
// "that process is gone" to a caller that cleans up.
// The helper gets longer than ps: it does not hold the lock ps takes, so waiting on it slows no one,
// and at peak load (12-08, load 600+) one read took 65 s.
export function listProcesses({ timeoutMs = 15000, helperTimeoutMs = 60000, helper = PROCS_HELPER, ps = process.env.PROC_LIST_PS || "/bin/ps" } = {}) {
	const read = (file, args, timeout = timeoutMs) => execFileSync(file, args, { encoding: "utf8", maxBuffer: 64 << 20, timeout, stdio: ["ignore", "pipe", "ignore"] });
	let procs = null;
	for (const file of helper === PROCS_HELPER ? [helper, OWN_HELPER] : [helper]) {
		try {
			procs = parseLong(read(file, ["--long"], Math.max(timeoutMs, helperTimeoutMs)));
		} catch {
			// missing, old or timed out: the next one, then ps
		}
		if (procs) break;
	}
	if (!procs) procs = parsePs(read(ps, ["-axww", "-o", "pid=,ppid=,rss=,etime=,command="]));
	if (procs.length < 20) throw new Error(`the process list came back with ${procs.length} processes`);
	return procs;
}

// The program's name: "/usr/bin/find ~ -name x" → "find", "(bash)" → "bash".
export function programName(cmd) {
	const first = cmd.replace(/^\((.*)\)$/, "$1").split(" ")[0];
	return first.slice(first.lastIndexOf("/") + 1);
}

// Builds OWN_HELPER from native/procs.c on Session Board's origin/main.
export function buildHelper(repo = join(homedir(), "session-board")) {
	const source = execFileSync("git", ["-C", repo, "show", "origin/main:native/procs.c"], { encoding: "utf8" });
	const file = join(tmpdir(), `procs-${process.pid}.c`);
	writeFileSync(file, source);
	mkdirSync(join(homedir(), ".cache", "proc-list"), { recursive: true });
	execFileSync("/usr/bin/xcrun", ["clang", "-O2", "-mmacosx-version-min=14.0", "-o", `${OWN_HELPER}.new`, file]);
	renameSync(`${OWN_HELPER}.new`, OWN_HELPER);
	return OWN_HELPER;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes("--build")) {
	console.log(`built ${buildHelper()}`);
}
