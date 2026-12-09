// Tests for no-task-poll-loop.mjs and the shared parser in ../bin/poll-loop.mjs.
// Run: node --test no-task-poll-loop.test.mjs
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { evalBody, resolveDirVars, taskPollLoop } from "../bin/poll-loop.mjs";

const hook = join(dirname(fileURLToPath(import.meta.url)), "no-task-poll-loop.mjs");
const root = mkdtempSync(join(tmpdir(), "pollhook-"));
const T = join(root, "sess", "tasks");
mkdirSync(T, { recursive: true });
writeFileSync(join(T, "bdone.output"), "heavy: stopped\nfinished one\n\n[exited with code 143]\n");
writeFileSync(join(T, "bdone2.output"), "ok\n[exited with code 0]\n");
writeFileSync(join(T, "brun.output"), "building…\n");
writeFileSync(join(T, "bbin.output"), "DONE\0binary\n[exited with code 0]\n");
writeFileSync(join(T, "butf.output"), "build…done\n[exited with code 0]\n");
writeFileSync(join(T, "bheld.output"), "launched\n\n[exited with code 0]\n");
writeFileSync(join(T, "bcrlf.output"), "Server ready\r\nbye\r\n[exited with code 0]\n");
after(() => rmSync(root, { recursive: true, force: true }));

const exitOf = (command) => spawnSync(process.execPath, [hook], { input: JSON.stringify({ tool_name: "Bash", tool_input: { command } }) }).status;

test("blocks loops that can never end (live shapes, 2026-12-09)", () => {
	assert.equal(exitOf(`until grep -q "^exit=" ${T}/bdone.output; do sleep 30; done`), 2);
	assert.equal(exitOf(`T=${T}; until grep -q nope $T/bdone.output; do sleep 5; done`), 2); // dir variable
	assert.equal(exitOf(`while ! grep -qE "Merged|failed" ${T}/bdone.output\ndo\n  sleep 10\ndone`), 2);
	assert.equal(exitOf(`until grep -q x ${T}/bdone.output && grep -q y ${T}/bdone2.output; do sleep 5; done`), 2);
	assert.equal(exitOf(`until grep -q "^CI: " ${T}/bdone.output 2>/dev/null && ! grep -q x ${T}/bdone2.output; do sleep 5; done`), 2);
});

test("allows loops that can still end, and everything else", () => {
	const ok = [
		`until grep -q 'Ready in' ${T}/brun.output; do sleep 1; done`, // task still running
		`until grep -q x ${T}/brun.output && grep -q y ${T}/bdone.output; do sleep 5; done`, // E: waits on a running one too
		`until curl -sf http://localhost:3000 >/dev/null; do sleep 2; done; tail ${T}/bdone.output`, // F: file read after the loop
		`until grep -q 'exited with code' ${T}/bdone.output; do sleep 5; done`, // G: met now, ends at once
		`until grep -q finished ${T}/bdone.output; do sleep 5; done`, // met now
		`until [ -s ${T}/bdone.output ]; do sleep 5; done`, // met now
		`until grep -q nope ${T}/bdone.output || curl -sf x; do sleep 5; done`, // B: another way out
		`until [ -n "$(gh pr view 1 --json state)" ]; do sleep 30; done; tail -8 ${T}/bdone.output`, // A
		`i=0; while [ $i -lt 40 ] && ! grep -q nope ${T}/bdone.output; do i=$((i+1)); sleep 5; done`, // D: bounded
		`until [ -s ${T}/bmissing.output ]; do sleep 5; done`, // not ended
		`grep -q exit= ${T}/bdone.output`,
		`n=0; until grep -q nope ${T}/bdone.output; do n=$((n+1)); [ $n -gt 10 ] && break; sleep 5; done`,
		`until grep -q nope ${T}/bdone.output; do exit 0; sleep 5; done`,
		`until grep -q nope ${T}/bdone.output; do if curl -sf x; then break; fi; sleep 5; done`,
		`timeout 600 bash -c 'until grep -q nope ${T}/bdone.output; do sleep 5; done'`,
		`until grep -qE "finished a\\.b" ${T}/bdone.output; do sleep 5; done`,
		`printf '%s\\n' 'until grep -q nope ${T}/bdone.output; do sleep 5; done' > /tmp/x.sh`,
		`until grep -q nope ${T}/bdone.output; do sleep 5; done & npm run build`,
		`OUT="$(npm run build)"; until grep -q nope ${T}/bdone.output; do sleep 5; done`,
		`T=${root}/live; until grep -q nope $T/bdone.output; do sleep 5; done; echo "T=${T}"`,
		`while grep -q DONE ${T}/bbin.output; do sleep 5; done; npm run deploy`, // binary: the shell's grep differs
		`until grep -q "build.done" ${T}/butf.output; do sleep 5; done; echo next`, // not ASCII
		`until grep -q nope ${T}/bdone.output; do sleep 5; done > /tmp/l & npm run build`,
		`until grep -q nope ${T}/bdone.output; do sleep 5; done 2>&1 & npm run build`,
		`until grep -q 'ready$' ${T}/bcrlf.output; do sleep 5; done; echo up`, // CRLF: the greps differ on $
		`until grep -q nope ${T}/bdone.output; do sleep 5; done 2>&1 | tail -5 && npm run deploy`, // piped
		`until grep -q 'a\\d' ${T}/bdone.output; do sleep 5; done`, // backslash escape
		`until grep -q foo'bar' ${T}/bdone.output; do sleep 5; done`, // quotes glued to the pattern
		`until [ -s /tmp/out.json ]; do sleep 5; done`,
	];
	for (const c of ok) assert.equal(exitOf(c), 0, c);
});

test("a file a live process still holds open (a server started with &) is not final", () => {
	const file = join(T, "bheld.output");
	const holder = spawn("/bin/sh", ["-c", `exec 3>>"${file}"; exec sleep 20`], { stdio: "ignore" });
	try {
		spawnSync("/bin/sleep", ["0.5"]);
		assert.equal(exitOf(`until grep -q SERVER-READY ${file}; do sleep 2; done; echo up`), 0);
	} finally {
		holder.kill();
	}
	spawnSync("/bin/sleep", ["0.5"]);
	assert.equal(exitOf(`until grep -q SERVER-READY ${file}; do sleep 2; done; echo up`), 2);
});

test("parser: only an opening plain wait loop counts; eval bodies unwrap", () => {
	assert.equal(resolveDirVars(`T=/a/tasks; grep x $T/b1.output \${T}/b2.output`), `T=/a/tasks; grep x /a/tasks/b1.output /a/tasks/b2.output`);
	assert.equal(taskPollLoop(`until gh pr checks 1; do sleep 30; done; until grep -q x /a/tasks/b1.output; do sleep 5; done`), null);
	assert.deepEqual(taskPollLoop(`export T="/a/tasks"; until grep -q x $T/b1.output; do sleep 5; done; echo hi`)?.files, ["/a/tasks/b1.output"]);
	assert.equal(evalBody(`/bin/zsh -c source s && eval 'echo '\\''hi'\\''' < /dev/null && pwd -P`), `echo 'hi'`);
});
