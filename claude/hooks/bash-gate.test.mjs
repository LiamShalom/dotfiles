// Checks that bash-gate.sh answers exactly as the separate Bash hooks would, on crafted commands that
// trigger each hook and on recent real commands from this Mac's transcripts.
// Run: node --test bash-gate.test.mjs   (BASH_GATE_COST=1 also prints processes started per call)
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const gate = join(here, "bash-gate.sh");
// The reference: the hooks as they were before bash-gate (BASH_GATE_REF, default 343683f), so a later
// change that narrows a hook's own check is caught too.
const ref = mkdtempSync(join(tmpdir(), "bash-gate-ref-"));
for (const f of ["no-printed-tokens.sh", "heavy-gate.sh", "op-secrets-gate.sh", "merge-reach-check.sh", "review-merge-gate.sh", "iphone-only-sim.sh", "no-tiktok-oembed-liveness.sh", "real-account-signin-gate.sh", "real-account-lookup.mjs"])
	writeFileSync(join(ref, f), execFileSync("git", ["-C", here, "show", `${process.env.BASH_GATE_REF ?? "343683f"}:claude/hooks/${f}`]));
const HOOKS = ["no-printed-tokens", "heavy-gate", "op-secrets-gate", "merge-reach-check", "review-merge-gate", "iphone-only-sim", "no-tiktok-oembed-liveness", "real-account-signin-gate"];
const locks = mkdtempSync(join(tmpdir(), "bash-gate-locks-"));
after(() => {
	rmSync(locks, { recursive: true, force: true });
	rmSync(ref, { recursive: true, force: true });
	rmSync(sims, { recursive: true, force: true });
	// merge-reach-check's "asked once" marks for this run's test chat ids
	const marks = join(homedir(), ".cache/claude-merge-reach");
	if (existsSync(marks)) for (const f of readdirSync(marks)) if (f.startsWith(`bash-gate-test-${process.pid}-`)) rmSync(join(marks, f), { force: true });
});
// heavy-gate records which chat used a simulator; keep the test's fake chats out of the real record.
const sims = mkdtempSync(join(tmpdir(), "bash-gate-sims-"));
const env = { ...process.env, REAL_ACCOUNT_LOCK_DIR: locks, SESSION_BOARD_SIM_USERS: sims };

const run = (file, json) => {
	const r = spawnSync("bash", [file], { input: json, env, encoding: "utf8", timeout: 30000 });
	return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};

// What Claude Code makes of the separate hooks: the first block wins (a hook's exit 2, then a deny);
// otherwise the JSON answers together.
function separately(json) {
	const results = HOOKS.map((h) => run(join(ref, `${h}.sh`), json));
	const isDeny = (r) => r.code === 0 && r.out.includes('"permissionDecision"') && /"deny"/.test(r.out);
	const blocks = results.filter((r) => r.code === 2).map((r) => r.err);
	const denies = results.filter(isDeny).map((r) => JSON.parse(r.out).hookSpecificOutput.permissionDecisionReason);
	if (blocks.length) return { block: "exit2", texts: [...blocks, ...denies] };
	if (denies.length) return { block: "deny", texts: denies };
	const answers = results.filter((r) => r.code === 0 && r.out).map((r) => JSON.parse(r.out).hookSpecificOutput);
	return { block: null, updated: answers.map((a) => a.updatedInput?.command).filter(Boolean).at(-1) ?? null, context: answers.map((a) => a.additionalContext).filter(Boolean).join("\n\n") || null };
}

function together(json) {
	const r = run(gate, json);
	if (r.code === 2) return { block: "exit2", text: r.err };
	if (!r.out) return { block: null, updated: null, context: null };
	const h = JSON.parse(r.out).hookSpecificOutput;
	if (h.permissionDecision === "deny") return { block: "deny", text: h.permissionDecisionReason };
	return { block: null, updated: h.updatedInput?.command ?? null, context: h.additionalContext ?? null };
}

// Each side gets its own chat id: some hooks remember per chat that they already asked.
function same(make, label) {
	const want = separately(make());
	const got = together(make());
	if (!want.block) return assert.deepEqual(got, want, label);
	assert.equal(got.block, want.block, label);
	for (const t of want.texts) assert.ok(got.text.includes(t.trim()), `${label}: missing reason ${t.slice(0, 80)}`);
}

let n = 0;
const input = (command, over = {}) =>
	// Shaped as Claude Code sends it, tool_use_id included.
	JSON.stringify({ session_id: `bash-gate-test-${process.pid}-${n++}`, transcript_path: "/dev/null", cwd: join(homedir(), "sideshift-monorepo"), permission_mode: "bypassPermissions", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command, description: "test" }, tool_use_id: `toolu_01${Math.random().toString(36).slice(2, 14)}AbCdEfGhIjKl`, ...over });

const crafted = [
	"gcloud auth print-access-token",
	"npm ci",
	"npx playwright test e2e/foo.spec.ts",
	"op item get 'Vercel' --format json",
	"op read op://vault/item/password",
	'"op" read op://x/y/z',
	'"o"p read op://x/y/z',
	"o''p read op://x/y/z",
	"echo a\fop read op://x/y/z",
	"op\fread op://x/y/z",
	"op\vread op://x/y/z",
	"cd /tmp && op\tread op://tab/x/y",
	"echo start\nop read op://x/y/z",
	"(op item get x --format json)",
	"echo loop; ls /opt; npm run optimize",
	".claude/skills/pr-approve/scripts/gh-approve 123 --merge",
	"gh pr merge 123 --squash",
	"xcrun simctl boot 'iPad Pro 13-inch (M4)'",
	"curl https://www.tiktok.com/oembed?url=https://www.tiktok.com/@a/video/1",
	"node -e \"admin.auth().createCustomToken('abcdefghijklmnopqrstuvwx')\"",
	"git log --oneline -3 3b84a25a0e1f2c3d4e5f60718293a4b5c6d7e8f9",
	"echo hello",
	"ls -la",
];

test("a hung hook is stopped at its own limit and another hook's block still comes through", () => {
	const dir = mkdtempSync(join(tmpdir(), "bash-gate-hung-"));
	try {
		writeFileSync(join(dir, "no-printed-tokens.sh"), "sleep 60\n");
		writeFileSync(join(dir, "review-merge-gate.sh"), `echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"fake merge block"}}'\n`);
		const t = Date.now();
		const r = spawnSync("bash", [gate], { input: input("gcloud auth print-access-token; gh pr merge 1"), env: { ...env, BASH_GATE_HOOKS: dir }, encoding: "utf8", timeout: 30000 });
		const secs = (Date.now() - t) / 1000;
		assert.equal(r.status, 0);
		assert.match(r.stdout, /fake merge block/);
		assert.ok(secs < 9, `took ${secs} s`);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// Each case ends in a command a hook blocks or asks about, after tens of KB of other lines.
test("long commands get the same answer, fast", () => {
	const lines = (n) => `echo ${"x".repeat(70)}\n`.repeat(n);
	const cases = [
		["token print, 100 KB", lines(1400) + ["gcloud auth", "print-access-token"].join(" ")],
		["mint, 50 KB", lines(700) + `node -e "admin.auth().${"createCustom"}Token('abcdefghijklmnopqrstuvwx')"`],
		["merge, 45 KB", lines(600) + [".claude/skills/pr-approve/scripts/gh-approve", "88", "--mer" + "ge"].join(" ")],
	];
	for (const [label, c] of cases) {
		same(() => input(c), label);
		const t = Date.now();
		together(input(c));
		const secs = (Date.now() - t) / 1000;
		assert.ok(secs < 5, `${label}: bash-gate took ${secs} s`);
	}
	// The old op-secrets-gate started ~8 processes per line and ran past its 5 s limit on this, so it let
	// the command through; it must be blocked, fast.
	const c = lines(800) + ["op", "read", "op://vault/item/password"].join(" ");
	const t = Date.now();
	assert.equal(together(input(c)).block, "deny");
	assert.ok((Date.now() - t) / 1000 < 5, "op read, 60 KB: too slow");
});

// Settings start the gate with the first `bash` on PATH, which can be macOS's bash 3.2. With a newer
// bash installed the gate moves to it; without one (BASH_GATE_REEXEC=1 stands in for that) it must
// still answer within its limits, as the separate hooks did.
test("under bash 3.2, long commands get the same answer within the limits", () => {
	const shim = mkdtempSync(join(tmpdir(), "bash-gate-bash32-"));
	try {
		symlinkSync("/bin/bash", join(shim, "bash"));
		const line = `test -f "a b.txt" && grep -q 'x' f.txt | sort -u; echo "done $i" > /dev/null\n`;
		const tail = { mint: `node -e "admin.auth().${"createCustom"}Token('abc123defghijklmnopqrst4')"`, merge: ["gh pr", "mer" + "ge 123 --squash"].join(" "), token: ["gcloud auth", "print-access-token"].join(" ") };
		const lookup = join(shim, "lookup.sh");
		writeFileSync(lookup, '#!/bin/sh\nfor u in "$@"; do echo "$u owner@example.com real"; done\n', { mode: 0o755 });
		for (const [mode, extra] of [["newer bash found", {}], ["no newer bash", { BASH_GATE_REEXEC: "1" }]]) {
			const e = { ...env, PATH: `${shim}:${process.env.PATH}`, REAL_ACCOUNT_LOOKUP: lookup, ...extra };
			for (const [label, end] of Object.entries(tail)) {
				const json = input(line.repeat(1200) + end);
				const old = HOOKS.map((h) => spawnSync("/bin/bash", [join(ref, `${h}.sh`)], { input: json, env: e, encoding: "utf8", timeout: 30000 }));
				const refBlocks = old.some((r) => r.status === 2 || /"deny"/.test(r.stdout));
				const t = Date.now();
				const r = spawnSync("/bin/bash", [gate], { input: json, env: e, encoding: "utf8", timeout: 30000 });
				const secs = (Date.now() - t) / 1000;
				const blocks = r.status === 2 || /"deny"/.test(r.stdout);
				// (Under 3.2 the old merge check does not block a 100 KB merge either; only "same" is asked there.)
				if (label !== "merge") assert.ok(refBlocks, `${mode}, ${label}: the separate hooks should block this`);
				assert.equal(blocks, refBlocks, `${mode}, ${label}: gate ${blocks ? "blocks" : "allows"}, hooks ${refBlocks ? "block" : "allow"}`);
				assert.ok(secs < 20, `${mode}, ${label}: took ${secs} s`);
			}
		}
	} finally {
		rmSync(shim, { recursive: true, force: true });
	}
});

test("same answer as the separate hooks on commands that trigger each one", () => {
	for (const c of crafted) same(() => input(c), c);
});

test("same answer as the separate hooks on recent real commands", () => {
	const files = execFileSync("/usr/bin/find", [join(homedir(), ".claude/projects"), "-name", "*.jsonl", "-mmin", "-120"], { encoding: "utf8" }).split("\n").filter(Boolean);
	const cmds = [];
	for (const f of files) {
		for (const line of readFileSync(f, "utf8").split("\n")) {
			if (!line.includes('"name":"Bash"')) continue;
			let o;
			try { o = JSON.parse(line); } catch { continue; }
			for (const c of o.message?.content ?? []) if (c.type === "tool_use" && c.name === "Bash" && typeof c.input?.command === "string") cmds.push(c.input);
		}
	}
	const sample = cmds.sort(() => Math.random() - 0.5).slice(0, Number(process.env.BASH_GATE_SAMPLE ?? 60));
	assert.ok(sample.length >= 20, `only ${sample.length} real commands found`);
	for (const ti of sample) {
		same(() => input(ti.command, { tool_input: ti }), ti.command.slice(0, 200));
	}
	if (process.env.BASH_GATE_COST) {
		const pid = () => spawnSync("/usr/bin/true").pid;
		const rate = () => { const a = pid(); spawnSync("/bin/sleep", ["3"]); return ((pid() - a + 99999) % 99999 - 1) / 3; };
		const cost = (fn) => {
			const bg1 = rate(); const t = Date.now(); const a = pid();
			for (const ti of sample) fn(input(ti.command, { tool_input: ti }));
			const used = (pid() - a + 99999) % 99999; const secs = (Date.now() - t) / 1000; const bg2 = rate();
			return { perCall: ((used - ((bg1 + bg2) / 2) * secs) / sample.length).toFixed(1), ms: ((secs * 1000) / sample.length).toFixed(0) };
		};
		const old = cost((json) => HOOKS.forEach((h) => spawnSync("bash", [join(here, `${h}.sh`)], { input: json, env })));
		const now = cost((json) => spawnSync("bash", [gate], { input: json, env }));
		console.log(`separate hooks: ${old.perCall} processes, ${old.ms} ms per call; bash-gate: ${now.perCall} processes, ${now.ms} ms per call`);
	}
});
