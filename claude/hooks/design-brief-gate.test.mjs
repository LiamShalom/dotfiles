// node --test ~/dotfiles/claude/hooks/design-brief-gate.test.mjs
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HOOK = join(dirname(fileURLToPath(import.meta.url)), "design-brief-gate.mjs");

const ref = (product, source = "saasframe") => ({ product, source, link: `https://example.com/${product}`, does: "d", borrow: "b", avoid: "a" });
const brief = (over = {}) => ({
	size: "large",
	platform: "web",
	sibling: { route: "/discover", shots: ["design/shots/sibling-1280.png"] },
	reuse: [{ component: "components/ui/card", for: "tile" }],
	references: [ref("linear"), ref("notion", "shadcn"), ref("stripe", "own"), ref("vercel", "carbon"), ref("github", "primer")],
	directions: [
		{ id: "A", structure: "list with inline expand" },
		{ id: "B", structure: "split view" },
	],
	...over,
});

const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "pipe", encoding: "utf8" });

// A git repo whose path contains `kind` ("sideshift-monorepo" or "sideshift-mobile"), on a feature branch.
function repo(kind = "sideshift-monorepo") {
	const root = mkdtempSync(join(tmpdir(), `${kind}-`));
	git(root, "init", "-q", "-b", "main");
	git(root, "config", "user.email", "t@example.com");
	git(root, "config", "user.name", "t");
	mkdirSync(join(root, "components/ui"), { recursive: true });
	writeFileSync(join(root, "components/ui/existing.tsx"), "export {};\n");
	git(root, "add", "-A");
	git(root, "commit", "-q", "-m", "init");
	return root;
}
const feature = (root) => git(root, "checkout", "-q", "-b", "feat/x");

function putBrief(root, b, name = "2026-12-17-x", ageDays = 0) {
	const p = join(root, "docs/features", name, "design/brief.json");
	mkdirSync(dirname(p), { recursive: true });
	writeFileSync(p, JSON.stringify(b));
	if (ageDays) utimesSync(p, new Date(Date.now() - ageDays * 864e5), new Date(Date.now() - ageDays * 864e5));
	return p;
}

function run(root, file, { logDir = mkdtempSync(join(tmpdir(), "gate-log-")), input } = {}) {
	const log = join(logDir, "gate.log");
	const stdin = input ?? JSON.stringify({ tool_name: "Write", tool_input: { file_path: join(root, file), content: "x" }, cwd: root, session_id: "sess-1" });
	const r = spawnSync("node", [HOOK], { input: stdin, encoding: "utf8", env: { ...process.env, DESIGN_BRIEF_GATE_LOG: log } });
	const out = r.stdout.trim() ? JSON.parse(r.stdout) : null;
	const logLines = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
	return { status: r.status, out, reason: out?.hookSpecificOutput?.permissionDecisionReason, decision: out?.hookSpecificOutput?.permissionDecision ?? "allow", log: logLines };
}

test("blocks a new component with no brief, with a message that says what to do", () => {
	const root = repo();
	feature(root);
	const r = run(root, "components/campaigns/NewPanel.tsx");
	assert.equal(r.status, 0);
	assert.equal(r.decision, "deny");
	assert.equal(r.out.hookSpecificOutput.hookEventName, "PreToolUse");
	assert.match(r.reason, /no design\/brief\.json/);
	assert.match(r.reason, /docs\/features\/\d{4}-\d\d-\d\d-<slug>\/design\/brief\.json/);
	assert.match(r.reason, /design skill stages 1-4/);
	assert.match(r.reason, /\.design-brief-skip/);
	assert.equal(r.log[0].decision, "block");
	assert.equal(r.log[0].session, "sess-1");
});

test("allows with a complete brief written on this branch", () => {
	const root = repo();
	feature(root);
	putBrief(root, brief());
	assert.equal(run(root, "components/campaigns/NewPanel.tsx").decision, "allow");
	assert.equal(run(root, "app/(app)/campaigns/new/page.tsx").decision, "allow");
});

test("blocks with an incomplete brief (4 references) and names the gap", () => {
	const root = repo();
	feature(root);
	putBrief(root, brief({ references: brief().references.slice(0, 4) }));
	const r = run(root, "components/campaigns/NewPanel.tsx");
	assert.equal(r.decision, "deny");
	assert.match(r.reason, /references: 4 of at least 5/);
	assert.deepEqual(r.log[0].missing.length > 0, true);
});

test("allows with a small brief", () => {
	const root = repo();
	feature(root);
	putBrief(root, { size: "small", platform: "web", reuse: [{ component: "components/ui/x", for: "y" }] });
	assert.equal(run(root, "components/campaigns/Tweak.tsx").decision, "allow");
});

test("a brief committed on the branch counts, an old brief from main does not", () => {
	const onMain = repo();
	putBrief(onMain, brief(), "2026-11-01-old", 30);
	git(onMain, "add", "-A");
	const old = new Date(Date.now() - 30 * 864e5).toISOString();
	execFileSync("git", ["commit", "-q", "-m", "old brief"], { cwd: onMain, env: { ...process.env, GIT_AUTHOR_DATE: old, GIT_COMMITTER_DATE: old } });
	feature(onMain);
	assert.equal(run(onMain, "components/a/New.tsx").decision, "deny");

	const onBranch = repo();
	feature(onBranch);
	putBrief(onBranch, brief(), "2026-11-02-branch", 30);
	git(onBranch, "add", "-A");
	git(onBranch, "commit", "-q", "-m", "brief");
	assert.equal(run(onBranch, "components/a/New.tsx").decision, "allow");
});

test("a recent brief merged for another feature does not open the gate for this branch", () => {
	const root = repo();
	putBrief(root, brief(), "2026-12-15-recent", 2);
	git(root, "add", "-A");
	git(root, "commit", "-q", "-m", "recent brief");
	feature(root);
	assert.equal(run(root, "components/a/New.tsx").decision, "deny");
});

test("outside git, a brief written in the last 7 days counts", () => {
	const root = mkdtempSync(join(tmpdir(), "sideshift-monorepo-nogit-"));
	mkdirSync(join(root, "components/ui"), { recursive: true });
	writeFileSync(join(root, "components/ui/existing.tsx"), "export const x = 1\n");
	putBrief(root, brief(), "2026-12-15-recent", 2);
	assert.equal(run(root, "components/a/New.tsx").decision, "allow");
});

test("editing an existing file is allowed", () => {
	const root = repo();
	feature(root);
	assert.equal(run(root, "components/ui/existing.tsx").decision, "allow");
});

test("non-UI paths are allowed", () => {
	const root = repo();
	feature(root);
	for (const f of [
		"lib/foo/new.ts",
		"components/foo/New.test.tsx",
		"components/foo/__tests__/New.tsx",
		"components/foo/helpers.ts",
		"app/api/campaigns/route.tsx",
		"docs/features/x/spec.md",
		"scripts/x.mjs",
	]) assert.equal(run(root, f).decision, "allow", f);
});

test("dev preview routes are allowed, other app pages are not", () => {
	const root = repo();
	feature(root);
	assert.equal(run(root, "app/dev-x-preview/page.tsx").decision, "allow");
	assert.equal(run(root, "app/dev-x-preview/Parts.tsx").decision, "allow");
	assert.equal(run(root, "app/campaigns/page.tsx").decision, "deny");
	assert.equal(run(root, "app/campaigns/layout.tsx").decision, "deny");
	assert.equal(run(root, "app/campaigns/Panel.tsx").decision, "deny");
});

test("mobile repo: a new SwiftUI view or Compose ui file is blocked, then allowed with a brief", () => {
	const root = repo("sideshift-mobile");
	feature(root);
	assert.equal(run(root, "SideShift/Features/Home/HomeView.swift").decision, "deny");
	assert.equal(run(root, "android/app/src/main/java/app/sideshift/ui/home/HomeScreen.kt").decision, "deny");
	assert.equal(run(root, "SideShift/Models/Campaign.swift").decision, "allow");
	assert.equal(run(root, "android/app/src/test/java/app/sideshift/ui/HomeTest.kt").decision, "allow");
	assert.equal(run(root, "android/app/src/main/java/app/sideshift/data/Repo.kt").decision, "allow");
	putBrief(root, brief({ platform: "ios" }));
	assert.equal(run(root, "SideShift/Features/Home/HomeView.swift").decision, "allow");
	assert.equal(run(root, "android/app/src/main/java/app/sideshift/ui/home/HomeScreen.kt").decision, "allow");
});

test("a repo that is neither the monorepo nor mobile is untouched", () => {
	const root = repo("other-project");
	feature(root);
	assert.equal(run(root, "components/a/New.tsx").decision, "allow");
});

test("a skip file with a reason allows and logs; an empty one does not", () => {
	const root = repo();
	feature(root);
	writeFileSync(join(root, ".design-brief-skip"), "\n");
	assert.equal(run(root, "components/a/Moved.tsx").decision, "deny");
	writeFileSync(join(root, ".design-brief-skip"), "moving a file, operator said so 12-17\n");
	const r = run(root, "components/a/Moved.tsx");
	assert.equal(r.decision, "allow");
	assert.equal(r.log.length, 1);
	assert.equal(r.log[0].decision, "skip");
	assert.equal(r.log[0].reason, "moving a file, operator said so 12-17");
	assert.equal(r.log[0].file, join(root, "components/a/Moved.tsx"));
	assert.equal(r.log[0].session, "sess-1");
	assert.ok(r.log[0].time);
});

test("other tools are ignored", () => {
	const root = repo();
	feature(root);
	const input = JSON.stringify({ tool_name: "Edit", tool_input: { file_path: join(root, "components/a/New.tsx") }, cwd: root });
	assert.equal(run(root, "", { input }).decision, "allow");
});

test("internal errors fail open and are logged", () => {
	const root = repo();
	const bad = run(root, "", { input: "not json" });
	assert.equal(bad.status, 0);
	assert.equal(bad.decision, "allow");
	assert.equal(bad.log[0].decision, "error-allowed");
	const noPath = run(root, "", { input: JSON.stringify({ tool_name: "Write", tool_input: { file_path: 42 }, cwd: root }) });
	assert.equal(noPath.status, 0);
	assert.equal(noPath.decision, "allow");
	assert.equal(noPath.log[0].decision, "error-allowed");
	assert.match(noPath.log[0].error, /no file_path/);
});

test("an old committed brief does not count just because a fresh checkout touched it", () => {
	const root = repo();
	putBrief(root, brief(), "2026-10-01-old");
	git(root, "add", "-A");
	const old = "2026-10-01T12:00:00Z";
	execFileSync("git", ["commit", "-q", "-m", "old brief"], { cwd: root, env: { ...process.env, GIT_AUTHOR_DATE: old, GIT_COMMITTER_DATE: old } });
	feature(root);
	// The file's mtime is now (as after a checkout); its commit is months old.
	assert.equal(run(root, "components/a/New.tsx").decision, "deny");
});
