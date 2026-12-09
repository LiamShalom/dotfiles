#!/usr/bin/env node
//
// mcp-keepwarm.mjs — keeps the remote MCP logins signed in, and says so at once when one is not.
//
// Some providers (Jam, Vercel, Slack, Ramp, PostHog) refuse a token refresh after a few quiet hours
// (invalid_grant). Claude Code then deletes the login, and every session skips that server until
// someone runs /mcp. launchd runs this every 20 minutes (launchd/com.sideshift.mcp-keepwarm.plist).
// It runs `claude mcp list`, which connects to every server, so Claude Code's own refresh (and its
// lock) renews any token near expiry; this script never touches the login store.
//
// It then reads each server's status. When a remote server goes from connected to anything else,
// it sends one macOS notification; it stays quiet until that server is connected again. Every run
// is one line in ~/.claude/logs/mcp-keepwarm.log. Spec:
// claude/features/2026-12-09-mcp-always-authed/spec.md
//
// Test hooks: MCP_KEEPWARM_INPUT=<file> reads that file instead of running claude;
// MCP_KEEPWARM_NOTIFY=print prints alerts instead of showing them; MCP_KEEPWARM_STATE and
// MCP_KEEPWARM_LOG move the state and log files.
import { execFile, execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname } from "node:path";

const HOME = homedir();
const STATE = process.env.MCP_KEEPWARM_STATE || `${HOME}/.claude/state/mcp-keepwarm.json`;
const LOG = process.env.MCP_KEEPWARM_LOG || `${HOME}/.claude/logs/mcp-keepwarm.log`;
const LOCK = `${STATE}.lock`;
const TIMEOUT_MS = 120_000;
const FAILS_BEFORE_ALERT = 3;

// "name: https://host/path (HTTP) - ✔ Connected"
export function parse(text) {
	const servers = {};
	for (const line of text.split("\n")) {
		const m = line.match(/^(.+?): (https?:\/\/\S+)(?: \([A-Z]+\))? - (.+)$/);
		if (!m) continue;
		const [, name, url, status] = m;
		if (/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) continue; // shared local bridges, no OAuth
		if (name.startsWith("claude.ai ")) continue; // signed in through claude.ai, not here
		servers[name] = { ok: /✔\s*Connected/.test(status), status: status.trim() };
	}
	return servers;
}

// Pure: old state + this run's servers → new state + alerts to send.
export function decide(state, servers, now) {
	const next = { failRuns: 0, alertedRunFail: false, servers: { ...state.servers } };
	const alerts = [];
	for (const [name, s] of Object.entries(servers)) {
		const prev = state.servers?.[name];
		if (s.ok) {
			next.servers[name] = { ok: true, since: prev?.ok ? prev.since : now, alerted: false };
			continue;
		}
		const alerted = prev && !prev.ok ? prev.alerted : false;
		next.servers[name] = { ok: false, since: prev && !prev.ok ? prev.since : now, alerted: true, status: s.status };
		if (!alerted) alerts.push({ name, status: s.status });
	}
	return { next, alerts };
}

function notify(title, body) {
	if (process.env.MCP_KEEPWARM_NOTIFY === "print") return console.log(`ALERT ${title}: ${body}`);
	const q = (s) => JSON.stringify(s);
	execFileSync("osascript", ["-e", `display notification ${q(body)} with title ${q(title)} sound name "Submarine"`]);
}

function readState() {
	try {
		return JSON.parse(readFileSync(STATE, "utf8"));
	} catch {
		return { failRuns: 0, alertedRunFail: false, servers: {} };
	}
}

function writeState(s) {
	writeFileSync(`${STATE}.tmp`, `${JSON.stringify(s, null, 2)}\n`);
	renameSync(`${STATE}.tmp`, STATE);
}

const log = (text) => appendFileSync(LOG, `${new Date().toISOString()} ${text}\n`);

function listServers() {
	if (process.env.MCP_KEEPWARM_INPUT) return Promise.resolve(readFileSync(process.env.MCP_KEEPWARM_INPUT, "utf8"));
	return new Promise((resolve, reject) => {
		// Claude Code finds its Keychain logins by user name; launchd may not set USER, and without it
		// every server reads as signed out (and is marked so for every session).
		const user = userInfo().username;
		const env = { ...process.env, USER: user, LOGNAME: user };
		execFile("claude", ["mcp", "list"], { cwd: HOME, env, timeout: TIMEOUT_MS, maxBuffer: 4 << 20 }, (err, stdout, stderr) =>
			err && !stdout ? reject(err) : resolve(`${stdout}\n${stderr}`),
		);
	});
}

async function main() {
	mkdirSync(dirname(STATE), { recursive: true });
	mkdirSync(dirname(LOG), { recursive: true });
	try {
		openSync(LOCK, "wx"); // one run at a time; a lock older than 10 min is a crashed run
	} catch {
		try {
			const age = Date.now() - Number(readFileSync(LOCK, "utf8") || 0);
			if (age < 600_000) return log("skip: previous run still going");
		} catch {}
	}
	writeFileSync(LOCK, String(Date.now()));
	try {
		const state = readState();
		let servers;
		try {
			const raw = await listServers();
			servers = parse(raw);
			const n = Object.keys(servers).length;
			if (!n) throw new Error(`no remote servers in output: ${raw.replace(/\s+/g, " ").slice(0, 300)}`);
			// Every login gone at once is this run failing to read them, not 14 real sign-outs.
			if (n > 3 && Object.values(servers).every((s) => !s.ok)) throw new Error("every server reads as signed out");
		} catch (err) {
			const failRuns = (state.failRuns || 0) + 1;
			log(`run failed (${failRuns} in a row): ${String(err.message || err).slice(0, 400)}`);
			const alert = failRuns >= FAILS_BEFORE_ALERT && !state.alertedRunFail;
			if (alert) notify("MCP keep-warm is failing", `claude mcp list failed ${failRuns} runs in a row. See ~/.claude/logs/mcp-keepwarm.log`);
			writeState({ ...state, failRuns, alertedRunFail: state.alertedRunFail || alert });
			return;
		}
		const { next, alerts } = decide(state, servers, new Date().toISOString());
		for (const a of alerts) notify(`${a.name} MCP is signed out`, `Run /mcp in Claude Code and sign in to ${a.name}. (${a.status})`);
		writeState(next);
		const down = Object.entries(servers).filter(([, s]) => !s.ok).map(([n]) => n);
		log(`ok=${Object.keys(servers).length - down.length} down=[${down.join(",")}]${alerts.length ? ` alerted=[${alerts.map((a) => a.name).join(",")}]` : ""}`);
	} finally {
		rmSync(LOCK, { force: true });
	}
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("mcp-keepwarm.mjs")) {
	main().catch((err) => {
		log(`crash: ${err.stack || err}`);
		process.exit(1);
	});
}
