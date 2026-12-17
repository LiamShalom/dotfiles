#!/usr/bin/env node
// design-brief-check.mjs: validates a design brief (and its critique) against the contract in
// docs/features/2026-12-16-design-harness/plan.md ("Shared contracts"). One validator for every caller:
// hooks/design-brief-gate.mjs (blocks a new UI file), hooks/ask-check.sh (blocks a direction ask), the
// design skill, and the critic runner.
//
//   design-brief-check.mjs <brief.json> [--critique <file> | --critique-dir <dir>]
//   design-brief-check.mjs --ask-gate          (hook input JSON on stdin; prints a message or nothing)
//
// Exit 0 complete, 1 incomplete (one line per missing item on stdout), 2 usage error.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SOURCES = ["saasframe", "shadcn", "carbon", "primer", "atlassian", "polaris", "component.gallery", "figma-community", "competitor-capture", "own"];
export const CATEGORIES = ["reuse", "sibling-fit", "hierarchy", "generic-tell", "density", "form-factor", "intent", "structure"];
const PLATFORMS = ["web", "ios", "both"];
const SIZES = ["large", "small"];
export const KINDS = ["modal", "settings", "table-list", "dashboard-chart", "form-wizard-step", "card-tile", "picker-filter", "navigation", "onboarding", "empty-loading", "detail-page", "other"];

const str = (v) => (typeof v === "string" ? v.trim() : "");
const norm = (v) => str(v).toLowerCase().replace(/\s+/g, "");
const nonEmptyArray = (v) => Array.isArray(v) && v.length > 0;

// Vendors whose screenshots we may not keep (spec decision 8). A page link to saasframe or land-book is fine;
// an image URL or a local file path that carries a vendor name is not.
const ALWAYS_BAD_HOST = /(^|\.)(mobbin\.com|refero\.design|dribbble\.com|behance\.net)$/i;
const PAGE_OK_HOST = /saasframe|(^|\.)land-book\.com$/i;
const VENDOR_NAME = /mobbin|refero|saasframe|dribbble|behance|land-?book/i;
const IMAGE_URL = /\.(png|jpe?g|webp|gif|avif|svg)$/i;
const IMAGE_PATH = /\/(images?|img|screenshots?|shots?|media|assets|cdn|_next\/image|cdn-cgi\/image)\//i;
const IMAGE_HOST = /^(cdn|images?|img|media|static|assets)[.-]/i;

// Returns a reason string when `value` points at a vendor screenshot store, else "".
export function vendorImageReason(value) {
	const v = str(value);
	if (!v) return "";
	if (/^https?:\/\//i.test(v)) {
		let u;
		try {
			u = new URL(v);
		} catch {
			return "";
		}
		if (ALWAYS_BAD_HOST.test(u.hostname)) return `${u.hostname} is a vendor screenshot store we may not keep`;
		if (PAGE_OK_HOST.test(u.hostname) || VENDOR_NAME.test(u.hostname)) {
			if (IMAGE_URL.test(u.pathname) || IMAGE_PATH.test(u.pathname) || IMAGE_HOST.test(u.hostname) || /[?&](w|width|format|fm)=/i.test(u.search)) {
				return `${u.hostname} image URL: keep a link to the page, not the screenshot`;
			}
		}
		return "";
	}
	if (VENDOR_NAME.test(v)) return "a local path with a vendor name means a kept vendor screenshot";
	return "";
}

function checkPaths(label, value, out) {
	const r = vendorImageReason(value);
	if (r) out.push(`${label} ${JSON.stringify(str(value))}: ${r}`);
}

// Missing items for a brief, one line each. Empty array = complete.
export function validateBrief(brief) {
	const out = [];
	if (!brief || typeof brief !== "object" || Array.isArray(brief)) return ["brief is not a JSON object"];
	const size = str(brief.size);
	if (!SIZES.includes(size)) out.push(`size must be "large" or "small" (got ${JSON.stringify(brief.size ?? null)})`);
	if (!PLATFORMS.includes(str(brief.platform))) out.push(`platform must be one of ${PLATFORMS.join(", ")} (got ${JSON.stringify(brief.platform ?? null)})`);
	if (brief.kind != null &&!KINDS.includes(str(brief.kind))) out.push(`kind ${JSON.stringify(brief.kind)} is not one of ${KINDS.join("|")} (kind is optional)`);
	if (!nonEmptyArray(brief.reuse) && !nonEmptyArray(brief.new_parts)) out.push("reuse or new_parts needs at least one entry (look inside: components/ui search)");
	if (size !== "large") return out;

	const sibling = brief.sibling && typeof brief.sibling === "object" ? brief.sibling : {};
	if (!str(sibling.route)) out.push("sibling.route is not set (the nearest shipped screen)");
	if (!nonEmptyArray(sibling.shots)) out.push("sibling.shots is empty (screenshots of the sibling at 1280 and 390)");
	for (const [i, s] of (Array.isArray(sibling.shots) ? sibling.shots : []).entries()) checkPaths(`sibling.shots[${i}]`, s, out);

	// A shipped twin (a screen that already does this job) ends the search: one direction, the twin, no outside references.
	const twin = hasTwin(brief);
	if (brief.twin != null && !twin) out.push("twin needs file and route (the shipped screen or component that already does this job)");

	const refs = Array.isArray(brief.references) ? brief.references : [];
	if (!twin && refs.length < 5) out.push(`references: ${refs.length} of at least 5`);
	const products = new Set();
	for (const [i, r] of refs.entries()) {
		const ref = r && typeof r === "object" ? r : {};
		const p = norm(ref.product);
		if (!p) out.push(`references[${i}].product is empty`);
		else products.add(p);
		if (!SOURCES.includes(str(ref.source))) out.push(`references[${i}].source ${JSON.stringify(ref.source ?? null)} is not one of ${SOURCES.join("|")}`);
		if (!str(ref.link)) out.push(`references[${i}].link is empty`);
		checkPaths(`references[${i}].link`, ref.link, out);
		for (const [k, v] of Object.entries(ref)) {
			if (k !== "link" && /shot|image|img|screenshot|path|file/i.test(k) && typeof v === "string") checkPaths(`references[${i}].${k}`, v, out);
			if (k !== "link" && Array.isArray(v) && /shot|image|img|screenshot|path|file/i.test(k)) for (const [j, x] of v.entries()) checkPaths(`references[${i}].${k}[${j}]`, x, out);
		}
	}
	if (!twin && products.size < 3) out.push(`references come from ${products.size} distinct product(s), need at least 3`);

	const dirs = Array.isArray(brief.directions) ? brief.directions : [];
	if (twin ? dirs.length < 1 || dirs.length > 3 : dirs.length < 2 || dirs.length > 3) out.push(`directions: ${dirs.length}, need ${twin ? "1 (the twin) to 3" : "2 or 3"}`);
	const seen = new Map();
	for (const [i, d] of dirs.entries()) {
		const s = norm(d?.structure);
		if (!s) {
			out.push(`directions[${i}].structure is empty`);
			continue;
		}
		if (seen.has(s)) out.push(`directions[${i}] and directions[${seen.get(s)}] have the same structure (${JSON.stringify(str(d.structure))}); each direction needs a different structure`);
		else seen.set(s, i);
	}
	return out;
}

export function hasTwin(brief) {
	const t = brief && typeof brief.twin === "object" && brief.twin ? brief.twin : null;
	return !!(t && str(t.file) && str(t.route));
}

// Missing items for a critique round. `size` comes from the brief; a small change or a brief with a
// shipped twin needs one passing direction, a large one two.
export function validateCritique(critique, size = "large", twin = false) {
	const out = [];
	if (!critique || typeof critique !== "object" || !Array.isArray(critique.directions)) return ["critique has no directions array"];
	let passing = 0;
	for (const [i, d] of critique.directions.entries()) {
		const verdict = str(d?.verdict);
		if (verdict !== "pass" && verdict !== "fail") out.push(`critique directions[${i}].verdict must be "pass" or "fail" (got ${JSON.stringify(d?.verdict ?? null)})`);
		if (verdict === "pass") passing++;
		for (const [j, is] of (Array.isArray(d?.issues) ? d.issues : []).entries()) {
			if (!CATEGORIES.includes(str(is?.category))) out.push(`critique directions[${i}].issues[${j}].category ${JSON.stringify(is?.category ?? null)} is not one of ${CATEGORIES.join("|")}`);
		}
	}
	const need = size === "small" || twin ? 1 : 2;
	if (passing < need) out.push(`critique has ${passing} passing direction(s), need at least ${need}`);
	return out;
}

// Newest critique-<round>.json in dir (highest round, then newest mtime), or null.
export function newestCritique(dir) {
	let files;
	try {
		files = readdirSync(dir).filter((f) => /^critique-.*\.json$/.test(f));
	} catch {
		return null;
	}
	const rank = (f) => [Number(f.match(/^critique-(\d+)/)?.[1] ?? -1), statSync(join(dir, f)).mtimeMs];
	files.sort((a, b) => {
		const [ra, ma] = rank(a);
		const [rb, mb] = rank(b);
		return rb - ra || mb - ma;
	});
	return files.length ? join(dir, files[0]) : null;
}

function readJson(path) {
	try {
		return { value: JSON.parse(readFileSync(path, "utf8")) };
	} catch (e) {
		return { error: `${path}: ${e.code === "ENOENT" ? "file not found" : "invalid JSON"}` };
	}
}

// All missing items for a brief file, plus its critique when asked.
export function checkFiles(briefPath, { critique, critiqueDir } = {}) {
	const b = readJson(briefPath);
	if (b.error) return [b.error];
	const out = validateBrief(b.value);
	const size = str(b.value?.size) === "small" ? "small" : "large";
	let cpath = critique;
	if (!cpath && critiqueDir) {
		cpath = newestCritique(critiqueDir);
		if (!cpath) return [...out, `no critique-*.json in ${critiqueDir}`];
	}
	if (cpath) {
		const c = readJson(cpath);
		if (c.error) out.push(c.error);
		else out.push(...validateCritique(c.value, size));
	}
	return out;
}

export function repoRootOf(path) {
	let dir = resolve(path);
	for (;;) {
		if (existsSync(join(dir, ".git"))) return dir;
		const up = dirname(dir);
		if (up === dir) return null;
		dir = up;
	}
}

function git(root, args) {
	return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 });
}

// Feature folders (docs/features/<name>) changed on this branch or in the working tree.
function branchFeatures(root) {
	const names = new Set();
	const add = (lines) => {
		for (const l of lines.split("\n")) {
			const m = l.match(/docs\/features\/([^/]+)\//);
			if (m) names.add(m[1]);
		}
	};
	for (const base of ["origin/main", "main", "master"]) {
		try {
			add(git(root, ["diff", "--name-only", `${base}...HEAD`]));
			break;
		} catch {}
	}
	try {
		add(git(root, ["status", "--porcelain", "-uall", "--", "docs/features"]));
	} catch {}
	return names;
}

const UI_FILE = /^(components|app)\/.*\.tsx$|\.swift$|\/ui\/.*\.kt$/;

// Whether this branch (committed or not) changed a UI source file.
function branchChangedUi(root) {
	const files = [];
	for (const base of ["origin/main", "main", "master"]) {
		try {
			files.push(...git(root, ["diff", "--name-only", `${base}...HEAD`]).split("\n"));
			break;
		} catch {}
	}
	try {
		files.push(...git(root, ["status", "--porcelain", "-uall"]).split("\n").map((l) => l.slice(3)));
	} catch {}
	return files.some((f) => UI_FILE.test(f.trim()));
}

// The brief the current work belongs to: the newest design/brief.json in a feature folder that this branch
// changed or has uncommitted; outside git, the newest one written in the last 7 days. Returns { path, dir } or null.
export function findActiveBrief(root, now = Date.now()) {
	const base = join(root, "docs/features");
	let names;
	try {
		names = readdirSync(base);
	} catch {
		return null;
	}
	const briefs = [];
	for (const n of names) {
		const p = join(base, n, "design/brief.json");
		try {
			briefs.push({ name: n, path: p, dir: dirname(p), mtime: statSync(p).mtimeMs });
		} catch {}
	}
	if (!briefs.length) return null;
	briefs.sort((a, b) => b.mtime - a.mtime);
	const onBranch = branchFeatures(root);
	const own = briefs.find((b) => onBranch.has(b.name));
	if (own) return own;
	// In a git repo only this branch's own briefs count: a brief merged to main for another feature must not
	// open the gate for every branch. Outside git there is no branch, so a brief written in the last 7 days counts.
	let inGit = true;
	try {
		git(root, ["rev-parse", "--is-inside-work-tree"]);
	} catch {
		inGit = false;
	}
	if (inGit) return null;
	return briefs.find((b) => now - b.mtime <= 7 * 864e5) ?? null;
}

const DIRECTION_ASK = /\b(pick|choose|select|approve|approval|which (one|direction|option|design)|your (call|pick|choice))\b[^.\n]{0,120}\b(directions?|options?|designs?|variants?|layouts?)\b|\b(directions?|options?|designs?|variants?|layouts?)\b[^.\n]{0,120}\b(pick|choose|select|approve|approval|which)\b/i;

// Stop-hook helper for ask-check.sh. Prints a message when the reply asks the operator to pick a design
// direction while the active large brief has no passing critique. Prints nothing otherwise.
export function askGate(input) {
	if (input?.stop_hook_active) return "";
	const msg = String(input?.last_assistant_message ?? "");
	if (!DIRECTION_ASK.test(msg)) return "";
	const root = input?.cwd ? repoRootOf(input.cwd) : null;
	if (!root) return "";
	const active = findActiveBrief(root);
	if (!active) {
		// A redesign of an existing page edits files, so the new-file gate never saw it. Ask for a brief when this
		// branch changed UI code but wrote none.
		if (!branchChangedUi(root)) return "";
		return [
			"You ask the operator to pick or approve a design direction, but this branch changed UI code and has no design/brief.json.",
			"Run the design skill (stages 1-7): write docs/features/<date>-<slug>/design/brief.json, critique the directions, then ask with the ones that passed. A small change needs only a small brief.",
			"If this ask is not about a design direction, repeat the last line of your message word for word and nothing else.",
		].join("\n");
	}
	const b = readJson(active.path);
	if (b.error || str(b.value?.size) !== "large") return "";
	const cpath = newestCritique(active.dir);
	const problems = cpath ? (() => { const c = readJson(cpath); return c.error ? [c.error] : validateCritique(c.value, "large", hasTwin(b.value)); })() : [`no design/critique-*.json in ${active.dir}`];
	if (!problems.length) return "";
	return [
		`You ask the operator to pick or approve a design direction, but the large brief ${active.path} has no passing critique round (${problems.join("; ")}).`,
		"The operator sees only directions that a design-critic round passed: at least 2 passing directions in design/critique-<round>.json (1 when the brief names a shipped twin). Run the critic (design skill, stage 7), fix the top issue per round (3 rounds at most), write the critique file, and ask again with the passing directions.",
		"If this ask is not about this brief's directions, repeat the last line of your message word for word and nothing else.",
	].join("\n");
}

function main(argv) {
	if (argv[0] === "--ask-gate") {
		let input = {};
		try {
			input = JSON.parse(readFileSync(0, "utf8"));
		} catch {
			return 0;
		}
		try {
			const m = askGate(input);
			if (m) process.stdout.write(m);
		} catch {}
		return 0;
	}
	let brief = null;
	let critique;
	let critiqueDir;
	let bad = false;
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === "--critique" || argv[i] === "--critique-dir") {
			const v = argv[++i];
			if (!v) bad = true;
			else if (argv[i - 1] === "--critique") critique = v;
			else critiqueDir = v;
		} else if (brief === null) brief = argv[i];
		else bad = true;
	}
	if (bad || !brief) {
		process.stderr.write("usage: design-brief-check.mjs <brief.json> [--critique <file> | --critique-dir <dir>]\n");
		return 2;
	}
	const missing = checkFiles(brief, { critique, critiqueDir });
	if (missing.length) {
		process.stdout.write(`${missing.join("\n")}\n`);
		return 1;
	}
	process.stdout.write("complete\n");
	return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
