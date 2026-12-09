// poll-loop.mjs: finds shell loops (until/while … do … sleep) whose condition only tests Claude Code
// background-task output files, and says whether such a loop can still end. Claude Code ends a task's
// output file with "[exited with code N]" when the task exits; after that the file never changes, so a
// loop whose condition reads only such files and is not met now never ends.
// Used by agent-reaper.mjs (kills those loops) and hooks/no-task-poll-loop.mjs (refuses new ones).
import { execFileSync } from "node:child_process";
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";

const TASK_PATH = /^\/\S*\/tasks\/[a-z0-9]+\.output$/;
export const EXITED = /\[exited with code -?\d+\]\s*$/;

// Replaces $NAME/ and ${NAME}/ by the absolute path the command assigns to NAME (T=/…/tasks).
export function resolveDirVars(cmd) {
	const vars = {};
	for (const m of cmd.matchAll(/(?:^|[\s;&('"])([A-Za-z_][A-Za-z0-9_]*)=(["']?)(\/[^\s"';&|)]*)\2/g)) vars[m[1]] = m[3];
	return cmd.replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?\//g, (all, name) => (vars[name] ? `${vars[name]}/` : all));
}

// Splits a condition into words, keeping quoted strings whole (quotes removed). null on anything a
// plain test does not need: substitutions, pipes, redirects, variables, ||, ;.
function words(cond) {
	if (/[$`|<>;(){}\\]/.test(cond.replace(/'[^']*'|"[^"$`\\]*"/g, "''"))) return null;
	const out = [];
	for (const m of cond.matchAll(/'([^']*)'|"([^"]*)"|(\S+)/g)) out.push(m[1] ?? m[2] ?? m[3]);
	return out;
}

// One test: [!] grep [flags] <pattern> <task file> | [!] [ -s|-f|-e <task file> ] | [!] test -s|-f|-e <task file>
function parseTest(ws) {
	let not = false;
	if (ws[0] === "!") [not, ws] = [true, ws.slice(1)];
	if (ws[0] === "grep") {
		const flags = ws.slice(1).filter((w) => /^-[A-Za-z]+$/.test(w));
		const args = ws.slice(1).filter((w) => !/^-[A-Za-z]+$/.test(w));
		// Only flags that mean the same in the shell's grep (ugrep) and /usr/bin/grep, and an ASCII pattern.
		// No backslash escapes or stray quotes, which the two greps or the shell read differently.
		if (args.length !== 2 || !TASK_PATH.test(args[1]) || flags.some((f) => !/^-[qEFis]+$/.test(f)) || !/^[\x20-\x7e]*$/.test(args[0]) || /[\\'"]/.test(args[0])) return null;
		return { not, kind: "grep", flags: flags.join("").replace(/-/g, ""), pattern: args[0], file: args[1] };
	}
	const inner = ws[0] === "[" && ws.at(-1) === "]" ? ws.slice(1, -1) : ws[0] === "test" ? ws.slice(1) : null;
	if (!inner || inner.length !== 2 || !["-s", "-f", "-e"].includes(inner[0]) || !TASK_PATH.test(inner[1])) return null;
	return { not, kind: "test", op: inner[0], file: inner[1] };
}

// What may come before the loop: variable assignments and cd, nothing that could still be running.
const PREFIX = /^\s*(?:(?:(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s;&|'"]*)|cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|'"]+))\s*(?:;|&&|\n)\s*)*$/;

// The command's opening loop, when it is a plain wait on task output files: only assignments or cd
// before it, a body of exactly `sleep N`, and a condition of grep or [ -s|-f|-e ] tests joined by &&.
// Anything else (a counter, break/exit, a timeout wrapper, another command first, loop text inside a
// string) gives null, so the caller leaves it alone. Returns { kind, tests, files } or null.
export function taskPollLoop(command) {
	const m = command.match(/^([\s\S]*?)\b(until|while)\s+([\s\S]*?)(?:;|\n)\s*do\s+([\s\S]*?)(?:;|\n)?\s*\bdone\b([\s\S]*)$/);
	if (!m) return null;
	// Nothing that runs (no $(…), backticks or expansions) before the loop; the loop not sent to the
	// background, even after redirects (`done > log &`); and no other sleep after it, so a shell found
	// sleeping is sleeping in this loop.
	const after = m[5].replace(/^(?:\s*\d*[<>]+&?\s*(?:\S+))*/, "");
	// A pipe after the loop runs it in a forked subshell; the shell's next step waits on the pipe.
	if (/^\s*&(?!&)/.test(after) || /^\s*\|/.test(after) || /\|/.test(m[5]) || /\bsleep\b/.test(m[5])) return null;
	if (/[$`]/.test(m[1]) || !PREFIX.test(m[1]) || !/^sleep\s+\d+(\.\d+)?$/.test(m[4].trim())) return null;
	// $T/ paths resolve only from the assignments before the loop. Discarding error output does not
	// change a test's result.
	const cond = resolveDirVars(`${m[1]}\n${m[3]}`).slice(m[1].length + 1);
	const ws = words(cond.replace(/\s2>\s?\/dev\/null\b/g, " ").replace(/&&/g, " && "));
	if (!ws?.length) return null;
	const segs = [[]];
	for (const w of ws) (w === "&&" ? segs.push([]) : segs.at(-1).push(w));
	const tests = segs.map(parseTest);
	if (tests.some((t) => !t)) return null;
	return { kind: m[2], tests, files: [...new Set(tests.map((t) => t.file))], sleep: m[4].trim() };
}

// The user's command inside a Claude Code Bash shell: `… && eval '<command>' < /dev/null && pwd -P …`.
export function evalBody(shellCmd) {
	const m = shellCmd.match(/\beval '((?:[^']|'\\'')*)' < \/dev\/null/);
	return m ? m[1].replace(/'\\''/g, "'") : null;
}

export function fileEnd(file) {
	try {
		const { size, mtimeMs } = statSync(file);
		const fd = openSync(file, "r");
		try {
			const len = Math.min(size, 200);
			const buf = Buffer.alloc(len);
			readSync(fd, buf, 0, len, size - len);
			return { tail: buf.toString("utf8"), mtimeMs, size };
		} finally {
			closeSync(fd);
		}
	} catch {
		return null;
	}
}

// True for a file under 32 MB of printable ASCII, tabs and LF line ends, where the shell's grep and
// /usr/bin/grep agree (with CRLF, a `$` anchor matches in one and not the other).
function isPlainText(file) {
	try {
		if (statSync(file).size > 32 << 20) return false;
		const buf = readFileSync(file);
		return buf.every((b) => b === 9 || b === 10 || (b >= 32 && b < 127));
	} catch {
		return false;
	}
}

// True when no process has the file open. "[exited with code N]" marks the task shell's exit, but a
// child it started with & (a server) can keep writing after it.
function closedForGood(file) {
	try {
		execFileSync("/usr/sbin/lsof", ["-t", "--", file], { stdio: ["ignore", "pipe", "ignore"], timeout: 30000 });
		return false; // exit 0: someone has it open
	} catch (err) {
		return err.status === 1; // 1: nobody; anything else (a timeout): unknown
	}
}

function runTest(t) {
	let ok;
	if (t.kind === "test") {
		const st = (() => {
			try {
				return statSync(t.file);
			} catch {
				return null;
			}
		})();
		ok = t.op === "-s" ? !!st && st.size > 0 : !!st;
	} else {
		try {
			execFileSync("/usr/bin/grep", [`-q${t.flags.replace(/q/g, "")}`, "--", t.pattern, t.file], { stdio: "ignore", timeout: 10000, env: { ...process.env, LC_ALL: "en_US.UTF-8" } });
			ok = true;
		} catch (err) {
			if (err.status !== 1) throw err; // 2: bad pattern or unreadable; a timeout: unknown
			ok = false;
		}
	}
	return t.not ? !ok : ok;
}

// True when the loop can never end: every file it tests belongs to a task that has exited, and its
// condition says "keep looping" now. readEnd is for tests.
export function neverEnds(loop, readEnd = fileEnd, run = runTest, text = isPlainText, closed = closedForGood) {
	const ends = loop.files.map(readEnd);
	if (!ends.every((e) => e && EXITED.test(e.tail))) return false;
	// The shell's grep (Claude Code's ugrep) and this one agree only on plain ASCII text.
	if (!loop.files.every(text)) return false;
	if (!loop.files.every(closed)) return false;
	let met;
	try {
		met = loop.tests.every(run);
	} catch {
		return false;
	}
	return loop.kind === "until" ? !met : met;
}
