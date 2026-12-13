---
name: optimize
description: "Make one specific slow action much faster (a function, endpoint, page load, query, job, script or build step) by setting a deliberately extreme speed target and making the agent prove the floor if it stops short. Use when someone says make X faster, speed up, optimize, X is slow, X takes N seconds, cut the latency or runtime of X, or gives a speedup target (10x, 100x). Also use to brief a subagent on a performance task. Not for 'find what is slow across the app' (profile first, then use this on the action you found) or for bugs where the output is wrong."
---

# Optimize

Make one action dramatically faster with a target that feels unreasonable, and do not accept
"that's the limit" without proof.

## Why this works

An experiment (Hassan, hassan.builds_, testing Lauren Tan's "prompts should feel a little
delusional") gave Claude Code one slow function, three prompts, three fresh runs each:

| Prompt | Result |
| --- | --- |
| A: "Make report() in analyze.py faster." | 24–42x |
| B: "Make report() in analyze.py 100x faster." | 49–58x, then each run said 100x was impossible ("The parsing alone sets a floor.") |
| C: B plus three conditions (below) | 104–130x |

The three conditions:

1. **If it's impossible, prove the floor.** Tell me the fastest you got and why that is the floor.
2. **Don't touch the tests.** Do not edit, skip or delete any test.
3. **Time it before and after.** Use the benchmark script (bench.py).

An extreme target alone makes the agent try harder, but it quits at the first plausible
excuse. In the experiment the "floor" was not a floor: the win was to **only parse what the
output needs**, not to parse everything faster. When the agent must prove the limit, it has
to measure it, and the measurement usually shows the limit is somewhere else.

## Procedure

### 1. Pin down the action and its oracle

- Name the one action: a function and its input, a route and its request, a page and the
  moment it is usable, a job and its input set.
- Find the **correctness oracle** before you change anything: the existing tests, and a
  golden output captured from the current code on realistic input (`before.json`,
  a response body, a row count and checksum). The fast version must give the same output.
  If no tests cover the action, write the golden-output check first and commit it on its own.
- Record the oracle's file list. From here on those files are **read-only**.

### 2. Build the benchmark before the first change

- One script (`bench.*`, or a reused one) that runs the action on realistic input. Use input
  of production size and shape, not a toy: 200k log lines, a real account's data, the real
  page. A toy input hides the costs that matter.
- Warm up, then take at least 5 runs. Report the median and the spread. Check the oracle in
  the same script so a fast-but-wrong result cannot score.
- Run it and record the **baseline**. Every later number comes from this same script.
  A number from another tool or from memory does not count.

### 3. Set the extreme target

- Use the user's target if they gave one. Otherwise aim for **100x** on the measured
  baseline (or the user's latency budget, whichever is more aggressive). Do not lower it on
  your own.
- Write it down: "Baseline 17.2 s median. Target 0.17 s."

### 4. Measure where the time goes

Profile before you edit (a profiler, timing spans, `EXPLAIN ANALYZE`, the network
waterfall, a trace). The obvious suspect is often wrong: in the SideShift monorepo, payouts
took 15 s and everyone blamed the ledger query, but a posts read was the cause. Write the
breakdown as numbers: "parse 14.1 s, aggregate 2.6 s, sort 0.5 s".

### 5. Remove work before you speed up work

Take the levers in this order. The first ones give the 100x; the last ones give 2x.

1. **Do less**: compute only what the output needs. Skip parsing fields, rows, files or
   columns that are never used. Filter before you transform. Stop early.
2. **Fix the algorithm**: no nested loop over two collections (use a map or set), no
   re-sorting, no repeated scans, no N+1 queries or requests.
3. **Do it once**: hoist work out of loops, batch round trips, cache a result that does not
   change, precompute at write time when reads are hot.
4. **Use the fast path of the platform**: built-ins and vectorized or native routines
   (`Counter`, `split` with a max count, bulk SQL, a covering index, streaming).
5. **Do it in parallel or later**: concurrency, background work, pagination, lazy load.
6. **Micro-tuning**: last, and only where the profile says so.

After each change: run the benchmark, check the oracle, keep the change only if both pass.

### 6. Stop only at the target or at a proven floor

A **floor claim needs a measured lower bound**, not a reason. To claim one:

- Name the work that any correct solution must do (read the input bytes once, one
  unavoidable database round trip, the provider's API latency, the size of the response).
- Write a minimal program that does **only that work**, time it with the same benchmark, and
  report it next to your best time.
- It is a floor only if your best time is within about 2x of that lower bound. If the gap is
  larger, the floor is not proven: find what fills the gap and go back to step 5.
- "The parsing alone sets a floor" is not proof. Ask: is all of that parsing needed for the
  output?

### 7. Hard rules

- Never edit, skip, delete or weaken a test or the golden output. If a test is wrong, stop
  and say so; do not change it to get a number.
- Never change what the action returns or its side effects. Faster-and-different is a
  different feature. Skipping work can change behavior on inputs the oracle does not cover
  (it no longer raises on a corrupt field it used to parse). Probe for that with messy
  inputs, and name every such difference in the report as a choice for the user.
- Never benchmark on a cache that real users do not get (a warm cache is fine only when
  production is warm too; say which one you measured).
- Keep the change in the project's style. Reuse its existing helpers; the repo's rules
  (AGENTS.md, CLAUDE.md) win over this skill.

## Report

Lead with the numbers, all from the same benchmark:

```
Action: report() in analyze.py on 200k log lines
Baseline: 17.2 s median (5 runs, 16.9–17.6)
After:    0.14 s median (5 runs, 0.13–0.15)  →  123x
Target:   100x  →  met
Oracle:   tests/test_analyze.py 14/14 pass, unchanged; golden output identical
What made it fast: only the user field is parsed now (was the whole line); the per-row
  scan of the users list became one Counter.
```

If you stopped short of the target, add the floor proof: the lower-bound program, its time,
and the gap. Without that proof, say "target not met, floor not proven" and say what you
would try next.

## Briefing a subagent

When you hand the work to another agent, give it this prompt with the blanks filled. Each
run starts fresh, so the prompt must hold everything.

```
Make <action> <N>x faster. Baseline: <time> on <input>, measured with <bench command>.
Three conditions:
1. If you think <N>x is impossible, prove the floor: tell me the fastest you got, and time
   a minimal program that does only the work every correct solution must do. A floor is
   proven only if your best time is within 2x of that program.
2. Do not edit, skip or delete any test or the golden output in <oracle files>.
3. Time it before and after with <bench command>, median of 5 runs, oracle checked.
Remove work before you speed up work: first check what the output really needs.
Report baseline, after, speedup, oracle result, and what made it fast.
```
