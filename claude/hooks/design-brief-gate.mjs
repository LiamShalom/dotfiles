#!/usr/bin/env node
// PreToolUse (Write): refuse a NEW UI file until the branch's feature folder has a complete design brief
// (docs/features/<name>/design/brief.json, checked by bin/design-brief-check.mjs). The brief is the design
// harness's "frame, look inside, look outside, diverge" stage; operator rejections come mostly from decisions
// made before any code (docs/features/2026-12-16-design-harness/spec.md).
//
// Applies only when the file does not exist yet and is a UI file:
//   sideshift-monorepo: components/**/*.tsx (not tests), app/**/*.tsx (not app/api, not dev-*-preview routes)
//   sideshift-mobile:   SideShift/**/*View.swift, android/**/ui/**/*.kt
// Skip: a line of reason in <repo>/.design-brief-skip (logged). Fails open on its own errors (logged).
// Log: ~/.claude/logs/design-brief-gate.log (override with DESIGN_BRIEF_GATE_LOG).
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkFiles, findActiveBrief, repoRootOf } from "../bin/design-brief-check.mjs";

const LOG = process.env.DESIGN_BRIEF_GATE_LOG || join(homedir(), ".claude/logs/design-brief-gate.log");

function log(entry) {
	try {
		mkdirSync(dirname(LOG), { recursive: true });
		appendFileSync(LOG, `${JSON.stringify({ time: new Date().toISOString(), ...entry })}\n`);
	} catch {}
}

// "web" | "mobile" | null for a path that is a new-UI-file candidate, judged on the path inside the repo.
export function uiKind(file, root) {
	const rel = relative(root, file).split("\\").join("/");
	if (rel.startsWith("..") || rel.startsWith(".claude/")) return null;
	const isMobile = /sideshift-mobile/.test(file) && !/sideshift-monorepo/.test(file);
	if (/sideshift-monorepo/.test(file) && !isMobile) {
		if (/(^|\/)__tests__\//.test(rel) || /\.(test|spec)\.tsx$/.test(rel)) return null;
		if (/^components\/.+\.tsx$/.test(rel)) return "web";
		if (/^app\/.+\.tsx$/.test(rel)) {
			if (/^app\/api\//.test(rel) || rel.split("/").some((s) => /^dev-.*-preview$/.test(s))) return null;
			return "web";
		}
		return null;
	}
	if (isMobile) {
		if (/^SideShift\/.+View\.swift$/.test(rel)) return "mobile";
		if (/^android\/.+\.kt$/.test(rel) && /\/ui\//.test(rel) && !/\/(test|androidTest|build)\//.test(rel)) return "mobile";
	}
	return null;
}

function message(rel, root, missing) {
	const date = new Date().toISOString().slice(0, 10);
	const where = `${root}/docs/features/${date}-<slug>/design/brief.json`;
	return [
		`Blocked: ${rel} is a new UI file and the design brief is not complete.`,
		"Missing:",
		...missing.map((m) => `  - ${m}`),
		`A large UI change (new screen, flow, modal or component, or a visible layout change) needs docs/features/<date>-<slug>/design/brief.json before any new UI file. Write it at ${where} (or update the feature's existing one).`,
		"Run the design skill stages 1-4 first: Frame (user, job, hierarchy, sibling route plus 1280 and 390 shots), Look inside (components/ui search), Look outside (5+ references from 3+ products, free sources only), Diverge (2-3 directions with different structures). Check it with: node ~/.claude/bin/design-brief-check.mjs <brief.json>",
		`Small change (copy, spacing, one state, a restored look)? Write {"size":"small","platform":"web","reuse":[{"component":"components/ui/...","for":"..."}]} as the brief.`,
		`Skip only when the operator said so (for example a file move): write the reason on one line into ${root}/.design-brief-skip and retry. The skip is logged; delete the file when the change is done.`,
	].join("\n");
}

export function decide(input) {
	if (input?.tool_name !== "Write") return null;
	const file = input?.tool_input?.file_path;
	if (typeof file !== "string" || !file) throw new Error(`no file_path in tool_input (${typeof file})`);
	const abs = resolve(input.cwd || process.cwd(), file);
	if (existsSync(abs)) return null;
	const root = repoRootOf(dirname(abs));
	if (!root) return null;
	if (!uiKind(abs, root)) return null;
	const skipFile = join(root, ".design-brief-skip");
	if (existsSync(skipFile)) {
		const reason = readFileSync(skipFile, "utf8").split("\n").map((l) => l.trim()).find(Boolean);
		if (reason) {
			log({ decision: "skip", file: abs, reason, session: input.session_id ?? null });
			return null;
		}
	}
	const rel = relative(root, abs);
	const active = findActiveBrief(root);
	const missing = active ? checkFiles(active.path) : [`no design/brief.json in a feature folder that this branch changed (or any written in the last 7 days) under ${root}/docs/features`];
	if (active && !missing.length) return null;
	log({ decision: "block", file: abs, brief: active?.path ?? null, missing, session: input.session_id ?? null });
	return message(rel, root, missing);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		const input = JSON.parse(readFileSync(0, "utf8"));
		const reason = decide(input);
		if (reason) {
			process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } })}\n`);
		}
	} catch (e) {
		log({ decision: "error-allowed", error: String(e?.stack ?? e).split("\n").slice(0, 3).join(" | ") });
	}
}
