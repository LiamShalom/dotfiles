#!/usr/bin/env node
// perf-guard.mjs: notices when this Mac gets slow, records why, and fixes what is safe to fix.
//
// On 2026-12-08 Session Board froze for 4 to 68 s at a time all morning. The Mac had CPU and memory
// to spare (half idle, 22 GB free), but starting any process took seconds to over a minute: ~2,000
// processes, ~100 agent sessions starting ~50 processes a second, load average 500-600, and dozens
// of ps/pgrep calls and whole-disk finds holding the kernel's process and file locks. Nothing
// noticed, and the cleanup job went blind because it waited on ps.
//
// Every 30 s this times the start of /usr/bin/true. That one number is what every app, terminal
// and agent waits on. Two slow checks in a row open an incident:
//   - it writes an evidence file to ~/.claude/logs/perf-incidents/: who starts the most processes
//     (new processes over 10 s, by parent), the most common programs, and what it stopped;
//   - it stops what is safe to stop: whole-disk walkers (find, bfs, fd, rg, ugrep, mdfind) running
//     over 10 min, and process-table readers (ps, pgrep, pkill, lsof) stuck over 3 min. Their callers
//     have long since timed out, and each one still holds or waits on the locks everyone needs;
//   - it notifies Liam once, and again when the Mac is back to normal.
// It only reads the process list through proc-list.mjs, which does not wait on that lock.
// launchd keeps it running (launchd/com.sideshift.perf-guard.plist); log ~/.claude/logs/perf-guard.log.
//
// Usage:  perf-guard.mjs            run forever
//         perf-guard.mjs --once     one check and, if slow, one incident pass (no notification)
//         perf-guard.mjs --status   the last checks and incidents
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, loadavg } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { listProcesses, programName } from "./proc-list.mjs";

const EVERY_MS = 30_000;
// A start of /usr/bin/true takes 2-10 ms on an idle Mac.
export const SLOW_MS = 1500;
const MEASURE_CAP_MS = 30_000;
const OPEN_AFTER = 2;
const CLOSE_AFTER = 3;
const REPEAT_EVIDENCE_MS = 10 * 60_000;
export const WALKER_MAX_S = 10 * 60;
export const READER_MAX_S = 3 * 60;
const WALKERS = new Set(["find", "bfs", "fd", "rg", "ugrep", "mdfind"]);
const READERS = new Set(["ps", "pgrep", "pkill", "lsof"]);
const LOGS = join(homedir(), ".claude", "logs");
const LOG = join(LOGS, "perf-guard.log");
const INCIDENTS = join(LOGS, "perf-incidents");
const LOG_MAX = 2 * 1024 * 1024;
const KEEP_INCIDENTS = 50;
// Every 10 checks (5 min) stop stuck readers and walkers even when no incident is open.
const SWEEP_EVERY = 10;

const stamp = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 19).replace("T", " ");

function log(line) {
	mkdirSync(LOGS, { recursive: true });
	try {
		if (statSync(LOG).size > LOG_MAX) renameSync(LOG, `${LOG}.1`);
	} catch {
		// no log yet
	}
	appendFileSync(LOG, `${stamp()} ${line}\n`);
}

// Milliseconds from asking for /usr/bin/true until it has exited; MEASURE_CAP_MS when it has not.
export function launchLatency(capMs = MEASURE_CAP_MS) {
	return new Promise((resolve) => {
		const start = performance.now();
		const done = () => resolve(Math.round(performance.now() - start));
		const timer = setTimeout(() => resolve(capMs), capMs);
		try {
			const child = spawn("/usr/bin/true", [], { stdio: "ignore" });
			child.on("exit", () => (clearTimeout(timer), done()));
			child.on("error", () => (clearTimeout(timer), done()));
		} catch {
			clearTimeout(timer);
			done();
		}
	});
}

// What is safe to stop: whole-disk walkers and stuck process-table readers, never this guard's own.
export function culprits(procs, { self = process.pid } = {}) {
	const out = [];
	for (const p of procs) {
		if (p.pid === self || p.ppid === self || p.pid <= 1) continue;
		const name = programName(p.cmd);
		// Meant to run for a long time: lsof's repeat mode and a live mdfind query.
		if ((name === "lsof" && /\s\+?-r\b/.test(p.cmd)) || (name === "mdfind" && /\s-live\b/.test(p.cmd))) continue;
		if (WALKERS.has(name) && p.ageSec > WALKER_MAX_S) out.push({ ...p, name, why: `${name} running ${Math.round(p.ageSec / 60)} min` });
		else if (READERS.has(name) && p.ageSec > READER_MAX_S) out.push({ ...p, name, why: `${name} stuck ${Math.round(p.ageSec / 60)} min` });
	}
	return out;
}

const short = (cmd, n = 110) => (cmd.length > n ? `${cmd.slice(0, n - 1)}…` : cmd);

// Who started the most processes between two lists: new pids grouped by their parent's command.
export function starters(before, after, top = 10) {
	const seen = new Set(before.map((p) => p.pid));
	const byPid = new Map(after.map((p) => [p.pid, p]));
	const counts = new Map();
	for (const p of after) {
		if (seen.has(p.pid)) continue;
		const parent = byPid.get(p.ppid);
		const key = parent ? short(parent.cmd, 90) : `(gone) pid ${p.ppid}`;
		const row = counts.get(key) ?? { parent: key, count: 0, examples: new Set() };
		row.count++;
		if (row.examples.size < 3) row.examples.add(programName(p.cmd));
		counts.set(key, row);
	}
	return [...counts.values()].sort((a, b) => b.count - a.count).slice(0, top);
}

export function programs(procs, top = 15) {
	const counts = new Map();
	for (const p of procs) counts.set(programName(p.cmd), (counts.get(programName(p.cmd)) ?? 0) + 1);
	return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, top);
}

// SIGTERM now; SIGKILL 5 s later only if the same process (same command, same start) still runs, so
// a pid the system reused in between is never hit.
function stop(p, list) {
	try {
		process.kill(p.pid, "SIGTERM");
	} catch {
		return false;
	}
	const started = Date.now() / 1000 - p.ageSec;
	setTimeout(() => {
		try {
			process.kill(p.pid, 0);
			const same = list({ timeoutMs: 20_000 }).find((q) => q.pid === p.pid);
			if (same && same.cmd === p.cmd && Math.abs(Date.now() / 1000 - same.ageSec - started) < 5) process.kill(p.pid, "SIGKILL");
		} catch {
			// gone, or the list did not answer: leave it
		}
	}, 5000).unref();
	return true;
}

// One stop pass outside an incident. Returns a log line, or null when nothing was stopped.
export function sweep({ list = listProcesses, self = process.pid } = {}) {
	let procs;
	try {
		procs = list();
	} catch {
		return null;
	}
	const stopped = culprits(procs, { self }).filter((p) => stop(p, list));
	return stopped.length ? `swept ${stopped.length}: ${programs(stopped).map(([n, c]) => `${n}×${c}`).join(" ")}` : null;
}

function notify(title, text) {
	const quote = (s) => `"${s.replace(/[\\"]/g, "\\$&")}"`;
	try {
		spawn("/usr/bin/osascript", ["-e", `display notification ${quote(text)} with title ${quote(title)}`], { stdio: "ignore", detached: true }).unref();
	} catch {
		// notifications are a courtesy
	}
}

function pruneIncidents() {
	try {
		const files = readdirSync(INCIDENTS).filter((f) => f.endsWith(".txt")).sort();
		for (const f of files.slice(0, Math.max(0, files.length - KEEP_INCIDENTS))) rmSync(join(INCIDENTS, f), { force: true });
	} catch {
		// no folder yet
	}
}

// One pass while slow: evidence, then the safe fixes. Returns a one-line summary.
export async function incidentPass(latencyMs, { kill = true, wait = (ms) => new Promise((r) => setTimeout(r, ms)), list = listProcesses } = {}) {
	const lines = [`Slow process start: ${latencyMs} ms (normal: under 20 ms). Load average ${loadavg().map((n) => n.toFixed(0)).join(" ")}.`];
	let before;
	let after;
	try {
		before = list({ timeoutMs: 60_000 });
		await wait(10_000);
		after = list({ timeoutMs: 60_000 });
	} catch (err) {
		lines.push(`The process list did not answer: ${err.message}`);
		return { summary: lines[0], text: lines.join("\n"), stopped: [] };
	}
	const found = culprits(after);
	const stopped = kill ? found.filter((p) => stop(p, list)) : [];
	const refused = kill ? found.filter((p) => !stopped.includes(p)) : [];
	lines.push("", `${after.length} processes.`, "", "Started in the last 10 s, by parent:");
	for (const s of starters(before, after)) lines.push(`  ${String(s.count).padStart(4)}  ${s.parent}  (${[...s.examples].join(", ")})`);
	lines.push("", "Most common programs:");
	for (const [name, n] of programs(after)) lines.push(`  ${String(n).padStart(5)}  ${name}`);
	lines.push("", kill ? "Stopped:" : "Would stop:");
	for (const p of kill ? stopped : found) lines.push(`  ${p.pid}  ${p.why}  ${short(p.cmd, 160)}`);
	if (!found.length) lines.push("  nothing: no runaway walker or stuck ps/pgrep");
	if (refused.length) {
		lines.push("", "Could not stop (another user's, or already gone):");
		for (const p of refused) lines.push(`  ${p.pid}  ${p.why}  ${short(p.cmd, 160)}`);
	}
	const top = starters(before, after, 1)[0];
	const summary = `${latencyMs} ms to start a process; ${after.length} processes; top starter: ${top ? `${top.count} from ${short(top.parent, 60)}` : "none"}; ${kill ? `stopped ${stopped.length}${refused.length ? `, could not stop ${refused.length}` : ""}` : `would stop ${found.length}`}`;
	return { summary, text: lines.join("\n"), stopped };
}

function writeIncident(text) {
	mkdirSync(INCIDENTS, { recursive: true });
	const file = join(INCIDENTS, `${stamp().replace(/[: ]/g, "-")}.txt`);
	writeFileSync(file, `${stamp()}\n${text}\n`);
	pruneIncidents();
	return file;
}

// The open/close rule: OPEN_AFTER slow checks in a row open an incident, CLOSE_AFTER normal ones close it.
export function nextState(state, latencyMs, now = Date.now()) {
	const slow = latencyMs >= SLOW_MS;
	const s = { ...state, slowRun: slow ? state.slowRun + 1 : 0, okRun: slow ? 0 : state.okRun + 1 };
	let event = null;
	if (!s.openSince && s.slowRun >= OPEN_AFTER) {
		s.openSince = now;
		s.lastEvidence = null;
		s.worst = latencyMs;
		event = "open";
	} else if (s.openSince && s.okRun >= CLOSE_AFTER) {
		event = "close";
	}
	if (s.openSince) s.worst = Math.max(s.worst ?? 0, latencyMs);
	return { state: s, event, evidenceDue: Boolean(s.openSince) && slow && (s.lastEvidence == null || now - s.lastEvidence >= REPEAT_EVIDENCE_MS) };
}

async function forever() {
	log(`start pid ${process.pid}`);
	let state = { slowRun: 0, okRun: 0, openSince: 0 };
	let checks = 0;
	for (;;) {
		const ms = await launchLatency();
		const { state: next, event, evidenceDue } = nextState(state, ms);
		state = next;
		checks++;
		if (ms >= SLOW_MS || event || checks % 120 === 1) log(`check ${ms} ms load ${loadavg()[0].toFixed(0)}${state.openSince ? " (incident open)" : ""}`);
		if (event === "open") notify("Mac is slow", `Starting a process takes ${(ms / 1000).toFixed(1)} s. perf-guard is collecting evidence and stopping runaway work.`);
		if (evidenceDue) {
			state.lastEvidence = Date.now();
			const pass = await incidentPass(ms);
			const file = writeIncident(pass.text);
			log(`incident ${pass.summary} → ${file}`);
		}
		// Stuck readers pile up below SLOW_MS too (12-08: 46 hung ps and 30 greps behind them at 450 ms
		// per start; clearing them brought starts back to 5 ms), so sweep them outside incidents as well.
		else if (checks % SWEEP_EVERY === 0) {
			const swept = sweep();
			if (swept) log(swept);
		}
		if (event === "close") {
			const minutes = Math.round((Date.now() - state.openSince) / 60_000);
			log(`incident closed after ${minutes} min, worst ${state.worst} ms`);
			notify("Mac is back to normal", `It was slow for ${minutes} min (worst start ${(state.worst / 1000).toFixed(1)} s). Evidence: ~/.claude/logs/perf-incidents`);
			state = { slowRun: 0, okRun: 0, openSince: 0 };
		}
		await new Promise((r) => setTimeout(r, EVERY_MS));
	}
}

async function main() {
	const args = process.argv.slice(2);
	if (args.includes("--status")) {
		try {
			console.log(readFileSync(LOG, "utf8").trim().split("\n").slice(-25).join("\n"));
		} catch {
			console.log("perf-guard has not logged anything yet");
		}
		return;
	}
	if (args.includes("--once")) {
		const ms = await launchLatency();
		console.log(`process start: ${ms} ms (slow from ${SLOW_MS} ms), load ${loadavg()[0].toFixed(0)}`);
		if (ms >= SLOW_MS || args.includes("--evidence")) {
			const pass = await incidentPass(ms, { kill: !args.includes("--dry-run") });
			console.log(pass.text);
		}
		return;
	}
	await forever();
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
