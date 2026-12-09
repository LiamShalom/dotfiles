#!/usr/bin/env node
// Refuses a Bash call that starts a loop which can never end: its condition only tests Claude Code
// background-task output files, those tasks have already exited (the file ends "[exited with code N]"
// and will not change), and the condition still says "keep looping". On 2026-12-09 one chat had
// re-armed such a loop 12 times; they ran for 29 hours, each starting a grep and a sleep every 30 s, on
// a Mac whose limit is how fast it can start processes. A loop on a still-running task is allowed: it is
// the documented way to wait for one line. agent-reaper.mjs kills a loop whose task ends without it.
// Registered with `"if": "Bash(*sleep*)"`, so most Bash calls never start this process.
import { readFileSync } from "node:fs";
import { neverEnds, taskPollLoops } from "../bin/poll-loop.mjs";

let cmd = "";
try {
	cmd = JSON.parse(readFileSync(0, "utf8"))?.tool_input?.command ?? "";
} catch {
	process.exit(0);
}
if (!cmd.includes("sleep") || !cmd.includes(".output")) process.exit(0);
const loop = taskPollLoops(cmd).find((l) => neverEnds(l));
if (!loop) process.exit(0);
const file = loop.files[0];
process.stderr.write(
	`Blocked: this loop can never end. It waits on ${loop.files.join(", ")}, but that background task has already exited, so the file will not change and the condition is not met. Read it now (tail -n 40 "${file}") and act on what it says.\n`,
);
process.exit(2);
