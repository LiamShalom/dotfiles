// node --test ~/dotfiles/claude/bin/design-brief-check.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { newestCritique, validateBrief, validateCritique } from "./design-brief-check.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "design-brief-check.mjs");

const ref = (product, source = "saasframe", extra = {}) => ({ product, source, link: `https://example.com/${product}`, does: "d", borrow: "b", avoid: "a", ...extra });
const largeBrief = (over = {}) => ({
	size: "large",
	platform: "web",
	user: "brand manager",
	job: "pick creators",
	hierarchy: ["a", "b", "c"],
	sibling: { route: "/discover", shots: ["design/shots/sibling-1280.png", "design/shots/sibling-390.png"] },
	reuse: [{ component: "components/ui/card", for: "tile" }],
	new_parts: [],
	references: [ref("linear"), ref("notion", "shadcn"), ref("stripe", "own"), ref("vercel", "carbon"), ref("github", "primer")],
	convention: "c",
	our_choice: "o",
	directions: [
		{ id: "A", structure: "list with inline expand", uses: [] },
		{ id: "B", structure: "split view", uses: [] },
	],
	missing_sources: [],
	...over,
});
const critique = (verdicts, issues = []) => ({ round: 1, directions: verdicts.map((v, i) => ({ id: "ABC"[i], verdict: v, issues })), pick: "A", why: "w", history: [] });

test("a complete large brief passes", () => {
	assert.deepEqual(validateBrief(largeBrief()), []);
});

test("four references fail", () => {
	const out = validateBrief(largeBrief({ references: largeBrief().references.slice(0, 4) }));
	assert.ok(out.some((l) => /references: 4 of at least 5/.test(l)), out.join("\n"));
});

test("fewer than 3 distinct products fail", () => {
	const refs = [ref("linear"), ref("Linear "), ref("notion"), ref("notion"), ref("linear")];
	assert.ok(validateBrief(largeBrief({ references: refs })).some((l) => /2 distinct product/.test(l)));
});

test("an unknown source is rejected", () => {
	const refs = largeBrief().references;
	refs[0] = ref("linear", "mobbin");
	assert.ok(validateBrief(largeBrief({ references: refs })).some((l) => /source "mobbin" is not one of/.test(l)));
});

test("vendor screenshot stores are rejected, page links to saasframe are fine", () => {
	const bad = [
		"https://mobbin.com/screens/abc",
		"https://cdn.dribbble.com/users/1/screenshots/2/x.png",
		"https://refero.design/s/1",
		"https://www.behance.net/gallery/1/x",
		"https://land-book.com/images/site-1.jpg",
		"https://images.saasframe.io/shots/linear-home.png",
		"https://www.saasframe.io/_next/image?url=%2Fx.png&w=1920",
		"/Users/me/sideshift-design-refs/mobbin/linear.png",
		"captures/saasframe-linear-1280.png",
	];
	for (const link of bad) {
		const refs = largeBrief().references;
		refs[1] = ref("notion", "saasframe", { link });
		assert.ok(validateBrief(largeBrief({ references: refs })).some((l) => /references\[1\]\.link/.test(l)), link);
	}
	for (const link of ["https://www.saasframe.io/examples/linear-home", "https://land-book.com/websites/1-linear", "/Users/me/sideshift-design-refs/captures/stripe/1280.png"]) {
		const refs = largeBrief().references;
		refs[1] = ref("notion", "saasframe", { link });
		assert.deepEqual(validateBrief(largeBrief({ references: refs })), [], link);
	}
});

test("a vendor path in a shot field or sibling.shots is rejected", () => {
	const refs = largeBrief().references;
	refs[2] = ref("stripe", "own", { shot: "design/shots/refero-stripe.png" });
	assert.ok(validateBrief(largeBrief({ references: refs })).some((l) => /references\[2\]\.shot/.test(l)));
	const out = validateBrief(largeBrief({ sibling: { route: "/x", shots: ["https://cdn.dribbble.com/a.png"] } }));
	assert.ok(out.some((l) => /sibling\.shots\[0\]/.test(l)));
});

test("duplicate structures are rejected, ignoring case and spacing", () => {
	const dirs = [
		{ id: "A", structure: "Split view" },
		{ id: "B", structure: "  split   VIEW " },
	];
	assert.ok(validateBrief(largeBrief({ directions: dirs })).some((l) => /same structure/.test(l)));
});

test("direction count and empty structure", () => {
	assert.ok(validateBrief(largeBrief({ directions: [{ id: "A", structure: "x" }] })).some((l) => /need 2 or 3/.test(l)));
	assert.ok(validateBrief(largeBrief({ directions: [{ id: "A", structure: "a" }, { id: "B", structure: "" }] })).some((l) => /structure is empty/.test(l)));
	const four = "abcd".split("").map((s) => ({ id: s, structure: s }));
	assert.ok(validateBrief(largeBrief({ directions: four })).some((l) => /need 2 or 3/.test(l)));
});

test("sibling.route and reuse/new_parts are required", () => {
	assert.ok(validateBrief(largeBrief({ sibling: { shots: [] } })).some((l) => /sibling\.route/.test(l)));
	assert.ok(validateBrief(largeBrief({ reuse: [], new_parts: [] })).some((l) => /reuse or new_parts/.test(l)));
	assert.deepEqual(validateBrief(largeBrief({ reuse: [], new_parts: [{ name: "x", why_no_existing: "y" }] })), []);
});

test("a small brief needs only size, platform and reuse or new_parts", () => {
	assert.deepEqual(validateBrief({ size: "small", platform: "ios", reuse: [{ component: "components/ui/x", for: "y" }] }), []);
	assert.ok(validateBrief({ size: "small", platform: "ios" }).some((l) => /reuse or new_parts/.test(l)));
	assert.ok(validateBrief({ size: "small", reuse: [{}] }).some((l) => /platform/.test(l)));
	assert.ok(validateBrief({ size: "medium", platform: "web", reuse: [{}] }).some((l) => /size must be/.test(l)));
});

test("kind is optional and must be in the list when set", () => {
	assert.deepEqual(validateBrief(largeBrief({ kind: "modal" })), []);
	assert.deepEqual(validateBrief(largeBrief({ kind: "other" })), []);
	assert.ok(validateBrief(largeBrief({ kind: "popup" })).some((l) => /kind "popup"/.test(l)));
});

test("critique: 2 passing directions for large, 1 for small, categories in the enum", () => {
	assert.deepEqual(validateCritique(critique(["pass", "pass", "fail"]), "large"), []);
	assert.ok(validateCritique(critique(["pass", "fail"]), "large").some((l) => /1 passing direction\(s\), need at least 2/.test(l)));
	assert.deepEqual(validateCritique(critique(["pass"]), "small"), []);
	assert.ok(validateCritique(critique(["pass", "pass"], [{ category: "vibes", severity: 1 }])).some((l) => /category "vibes"/.test(l)));
	assert.deepEqual(validateCritique(critique(["pass", "pass"], [{ category: "generic-tell", severity: 2, where: "w", fix: "f" }])), []);
	assert.ok(validateCritique(critique(["maybe", "pass"])).some((l) => /verdict must be/.test(l)));
});

function files(brief, crit) {
	const d = mkdtempSync(join(tmpdir(), "brief-check-"));
	writeFileSync(join(d, "brief.json"), JSON.stringify(brief));
	for (const [name, c] of Object.entries(crit ?? {})) writeFileSync(join(d, name), JSON.stringify(c));
	return d;
}
const run = (...args) => spawnSync("node", [CLI, ...args], { encoding: "utf8" });

test("CLI: exit 0 complete, 1 incomplete with one line per item, 2 on usage", () => {
	const d = files(largeBrief());
	const ok = run(join(d, "brief.json"));
	assert.equal(ok.status, 0);
	const bad = files(largeBrief({ references: [], directions: [] }));
	const r = run(join(bad, "brief.json"));
	assert.equal(r.status, 1);
	assert.ok(r.stdout.trim().split("\n").length >= 3, r.stdout);
	assert.equal(run().status, 2);
	assert.equal(run(join(d, "brief.json"), "--critique").status, 2);
	assert.equal(run(join(d, "missing.json")).status, 1);
});

test("CLI: --critique and --critique-dir (newest round wins)", () => {
	const d = files(largeBrief(), { "critique-1.json": critique(["pass", "pass"]), "critique-2.json": critique(["pass", "fail"]) });
	assert.equal(run(join(d, "brief.json"), "--critique", join(d, "critique-1.json")).status, 0);
	assert.equal(run(join(d, "brief.json"), "--critique", join(d, "critique-2.json")).status, 1);
	assert.equal(newestCritique(d), join(d, "critique-2.json"));
	const r = run(join(d, "brief.json"), "--critique-dir", d);
	assert.equal(r.status, 1);
	assert.match(r.stdout, /1 passing direction/);
	const empty = files(largeBrief());
	assert.match(run(join(empty, "brief.json"), "--critique-dir", empty).stdout, /no critique-\*\.json/);
});

test("CLI: a small brief needs one passing direction, read from the brief", () => {
	const small = { size: "small", platform: "web", reuse: [{ component: "components/ui/x", for: "y" }] };
	const d = files(small, { "critique-1.json": critique(["pass"]) });
	assert.equal(run(join(d, "brief.json"), "--critique", join(d, "critique-1.json")).status, 0);
});

test("a brief with a shipped twin needs one direction, no outside references, and one passing critique", async () => {
	const { validateBrief, validateCritique } = await import("./design-brief-check.mjs");
	const twinBrief = {
		size: "large", platform: "web", reuse: [{ component: "components/filters/sections/campaign-filter-section.tsx", for: "campaign field" }],
		sibling: { route: "/analytics", shots: ["design/shots/sibling-1280.png"] },
		twin: { file: "components/filters/sections/campaign-filter-section.tsx", route: "/analytics" },
		references: [], directions: [{ id: "A", structure: "the Analytics campaign field" }],
	};
	assert.deepEqual(validateBrief(twinBrief), []);
	assert.ok(validateBrief({ ...twinBrief, twin: { file: "x" } }).some((m) => m.includes("twin needs file and route")));
	const oneDir = { directions: [{ id: "A", verdict: "pass", issues: [] }] };
	assert.deepEqual(validateCritique(oneDir, "large", true), []);
	assert.ok(validateCritique(oneDir, "large", false).length > 0);
});

test("a large brief needs sibling shots", async () => {
	const { validateBrief } = await import("./design-brief-check.mjs");
	const msgs = validateBrief({ size: "large", platform: "web", reuse: [{ component: "x", for: "y" }], sibling: { route: "/x", shots: [] }, references: [], directions: [] });
	assert.ok(msgs.some((m) => m.includes("sibling.shots is empty")));
});
