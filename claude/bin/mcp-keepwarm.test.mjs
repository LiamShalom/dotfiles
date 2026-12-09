import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { decide, parse } from "./mcp-keepwarm.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "mcp-keepwarm.mjs");

const out = (jam) => `Checking MCP server health…

claude.ai Gmail: https://gmailmcp.googleapis.com/mcp/v1 - ✔ Connected
linear: https://mcp.linear.app/mcp (HTTP) - ✔ Connected
Jam: https://mcp.jam.dev/mcp (HTTP) - ${jam}
vercel: https://mcp.vercel.com (HTTP) - ✔ Connected
chrome-devtools: /Users/x/.claude/bin/chrome-devtools-mcp.sh - - Not checked (folder not trusted)
sideshift-firestore: http://127.0.0.1:47802/mcp (HTTP) - ✗ Failed to connect
`;

test("parse keeps remote OAuth servers only", () => {
	const s = parse(out("! Needs authentication"));
	assert.deepEqual(Object.keys(s).sort(), ["Jam", "linear", "vercel"]);
	assert.equal(s.Jam.ok, false);
	assert.equal(s.linear.ok, true);
});

test("decide alerts once per sign-out and again after recovery", () => {
	let state = { servers: {} };
	const run = (jam) => {
		const r = decide(state, parse(out(jam)), "t");
		state = r.next;
		return r.alerts.map((a) => a.name);
	};
	assert.deepEqual(run("✔ Connected"), []);
	assert.deepEqual(run("! Needs authentication"), ["Jam"]);
	assert.deepEqual(run("! Needs authentication"), []);
	assert.deepEqual(run("✔ Connected"), []);
	assert.deepEqual(run("! Needs authentication"), ["Jam"]);
});

test("script end to end: one alert, quiet repeat, log lines", () => {
	const dir = mkdtempSync(join(tmpdir(), "keepwarm-"));
	const env = { ...process.env, MCP_KEEPWARM_NOTIFY: "print", MCP_KEEPWARM_STATE: join(dir, "s.json"), MCP_KEEPWARM_LOG: join(dir, "l.log") };
	const runWith = (jam) => {
		writeFileSync(join(dir, "in.txt"), out(jam));
		return execFileSync("node", [SCRIPT], { env: { ...env, MCP_KEEPWARM_INPUT: join(dir, "in.txt") } }).toString();
	};
	assert.equal(runWith("✔ Connected"), "");
	assert.match(runWith("! Needs authentication"), /ALERT Jam MCP is signed out/);
	assert.equal(runWith("! Needs authentication"), "");
	const log = readFileSync(join(dir, "l.log"), "utf8").trim().split("\n");
	assert.equal(log.length, 3);
	assert.match(log[1], /down=\[Jam\] alerted=\[Jam\]/);
});

test("every server down at once is a failed run, not per-server alerts", () => {
	const dir = mkdtempSync(join(tmpdir(), "keepwarm-"));
	const lines = ["a", "b", "c", "d"].map((n) => `${n}: https://${n}.example/mcp (HTTP) - ! Needs authentication`).join("\n");
	writeFileSync(join(dir, "in.txt"), lines);
	const env = { ...process.env, MCP_KEEPWARM_NOTIFY: "print", MCP_KEEPWARM_STATE: join(dir, "s.json"), MCP_KEEPWARM_LOG: join(dir, "l.log"), MCP_KEEPWARM_INPUT: join(dir, "in.txt") };
	assert.equal(execFileSync("node", [SCRIPT], { env }).toString(), "");
	assert.match(readFileSync(join(dir, "l.log"), "utf8"), /every server reads as signed out/);
});

test("script alerts once after three failed runs", () => {
	const dir = mkdtempSync(join(tmpdir(), "keepwarm-"));
	writeFileSync(join(dir, "in.txt"), "garbage\n");
	const env = { ...process.env, MCP_KEEPWARM_NOTIFY: "print", MCP_KEEPWARM_STATE: join(dir, "s.json"), MCP_KEEPWARM_LOG: join(dir, "l.log"), MCP_KEEPWARM_INPUT: join(dir, "in.txt") };
	const outs = [1, 2, 3, 4].map(() => execFileSync("node", [SCRIPT], { env }).toString());
	assert.deepEqual(outs.map((o) => /ALERT/.test(o)), [false, false, true, false]);
});
