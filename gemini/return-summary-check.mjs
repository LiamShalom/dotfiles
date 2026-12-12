// Deterministic Stop-hook check for Antigravity (agy) sessions: ensures substantive work turns
// end with a scannable, self-contained summary of changes + explicit Actions section, matching
// how Claude sessions hand back to Liam (even after finish-judge or background-task continuations).

export const RETURN_SUMMARY_TAG = '[return-summary]';

const MUTATING_TOOLS = new Set([
  'edit_file',
  'replace_file_content',
  'multi_replace_file_content',
  'write_file',
  'write_to_file',
  'invoke_subagent',
  'run_workflow',
]);

const WORK_COMMAND =
  /\b(git\s+(commit|push|merge|rebase|cherry-pick|worktree|checkout\s+-b|switch\s+-c)|gh\s+pr\s+(create|edit|merge|close|ready|comment|review)|gh-approve|agy-code-review|board-browser|board-canvas|ios-phone-push|slack-as-liam|slack-eyes|vercel|npm\s+(run|test|install|ci)|node\s+--test|vitest|jest|playwright|pytest|xcodebuild|gradlew|cargo\s+(test|build)|go\s+test|swift\s+test|agent-preflight|sideshift-setup|sync\.mjs|copy-sweep|mail-watch)\b/i;

const SUMMARY_LABEL =
  '(?:What\\s+(?:changed|shipped|happened|exists\\s+now|was\\s+(?:fixed|done|built|found|checked|updated))|Summary(?:\\s+of\\s+changes)?|Changes|Fixes|Findings|Root\\s+cause(?:\\s*&\\s*fix)?|Shipped)';

// Matches an explicit summary heading/label, never ordinary prose starting with "Changes ...".
const SUMMARY_HEADING = new RegExp(
  `^\\s*(?:(?:#{1,4}\\s+${SUMMARY_LABEL}\\b)|(?:(?:\\*\\*|__)${SUMMARY_LABEL}\\s*:(?:\\*\\*|__))|(?:(?:\\*\\*|__)${SUMMARY_LABEL}(?:\\*\\*|__)\\s*(?::|$))|(?:${SUMMARY_LABEL}\\s*:)|(?:${SUMMARY_LABEL}\\s*$))`,
  'im',
);

const ACTION_LABEL =
  '(?:Actions?(?:\\s+(?:needed|for\\s+you|required))?|Next\\s+steps?|What\\s+I\\s+need(?:\\s+from\\s+you)?|What\\s+waits\\s+on\\s+you|Your\\s+call|Decision(?:s)?\\s+needed|One\\s+decision\\s+needed|Waiting\\s+on\\s+you|To\\s+review|My\\s+pick)';

// Matches an explicit Actions/Next-step heading or label (markdown heading, bold/italic label
// ending with ':' or end-of-line, colon-delimited label, or standalone heading line), never an
// ordinary sentence starting with "Actions ..." or "**Actions** in the modal ...".
const ACTIONS_HEADING = new RegExp(
  `^\\s*(?:[-*•]\\s+)?(?:(?:#{1,4}\\s+${ACTION_LABEL}\\b)|(?:(?:\\*\\*|__)${ACTION_LABEL}\\s*:(?:\\*\\*|__))|(?:(?:\\*\\*|__)${ACTION_LABEL}(?:\\*\\*|__)\\s*(?::|$))|(?:${ACTION_LABEL}\\s*:)|(?:${ACTION_LABEL}\\s*$))`,
  'im',
);

const NO_ACTION_PHRASE =
  /\b(?:nothing\s+(?:left|else|more)\s+(?:for\s+you\s+to\s+do|waits\s+on\s+you)|nothing\s+waits\s+on\s+you|no\s+action(?:s)?\s+(?:needed|required)|no\s+further\s+action)\b/i;

const STATUS_LINE = /^\s*(?:\*\*|__)?Status:(?:\*\*|__)?\s+\S/im;

const LIST_ITEM = /^\s*(?:[-*•]|\d+[.)])\s+\S/gm;
const TABLE_BLOCK = /^\|.+\|\s*\n\|[\s:|-]+\|/m;

function unwrapString(v) {
  if (typeof v !== 'string') return '';
  if (v.startsWith('"') && v.endsWith('"')) {
    try { return String(JSON.parse(v)); } catch {}
  }
  return v;
}

export function isSubstantiveTurn(turnSteps) {
  let toolCount = 0;
  for (const s of turnSteps) {
    if (s.type !== 'PLANNER_RESPONSE' || !Array.isArray(s.tool_calls)) continue;
    for (const tc of s.tool_calls) {
      toolCount += 1;
      if (MUTATING_TOOLS.has(tc.name)) return true;
      if (tc.name === 'run_command') {
        const cmd = unwrapString(tc.args?.CommandLine ?? '');
        if (WORK_COMMAND.test(cmd)) return true;
      }
    }
  }
  return toolCount >= 3;
}

export function checkSummaryFormat(text) {
  const raw = String(text ?? '').trim();
  const body = raw.replace(/```[\s\S]*?```/g, '');
  const hasActions = ACTIONS_HEADING.test(body) || NO_ACTION_PHRASE.test(body) || STATUS_LINE.test(body);

  // Measure changes formatting outside the Actions section so an Actions-only list (whether
  // trailing or starting at line 1) never passes as a summary of changes. If a real summary
  // heading follows an upfront Actions block (e.g. /ketchup), inspect that summary block too.
  const actionMatch = ACTIONS_HEADING.exec(body);
  let changesPart = body;
  if (actionMatch) {
    const before = body.slice(0, actionMatch.index);
    const after = body.slice(actionMatch.index + actionMatch[0].length);
    const afterSummary = SUMMARY_HEADING.exec(after);
    changesPart = afterSummary ? `${before}\n${after.slice(afterSummary.index)}` : before;
  }
  const listCount = (changesPart.match(LIST_ITEM) ?? []).length;
  const hasTable = TABLE_BLOCK.test(changesPart);
  const hasSummaryHeading = SUMMARY_HEADING.test(changesPart);
  const hasStructuredChanges = listCount >= 2 || hasTable || (hasSummaryHeading && listCount >= 1);

  const missing = [];
  if (!hasStructuredChanges) missing.push('a formatted summary of changes');
  if (!hasActions) missing.push('an Actions section');
  return { ok: missing.length === 0, missing };
}

function isTaskCompletion(step) {
  return step.type === 'SYSTEM_MESSAGE' && /finished with result:|Task id "/.test(String(step.content ?? ''));
}

export function checkReturnSummary(steps, lastMessage) {
  const msg = String(lastMessage ?? '').trim();
  if (!msg || /^API Error|^Please run \/login/.test(msg)) return null;
  if (/```conductor-result\b/.test(msg)) return null;

  let anchorIdx = -1;
  for (let i = steps.length - 1; i >= 0; i--) {
    if (steps[i].type === 'USER_INPUT' && steps[i].source === 'USER_EXPLICIT') {
      anchorIdx = i;
      break;
    }
  }
  if (anchorIdx < 0) return null;
  if (String(steps[anchorIdx].content ?? '').includes('Conductor Worker Protocol')) return null;

  const turnSteps = steps.slice(anchorIdx + 1);
  if (!isSubstantiveTurn(turnSteps)) return null;

  let lastRespIdx = -1;
  for (let i = turnSteps.length - 1; i >= 0; i--) {
    if (turnSteps[i].type === 'PLANNER_RESPONSE' && turnSteps[i].content) {
      lastRespIdx = i;
      break;
    }
  }
  if (lastRespIdx < 0) return null;

  // Anti-loop guard: at most once after the latest tool call or background-task wake-up, and
  // hard-capped at 2 prompts per user turn.
  let totalPrompts = 0;
  let lastPromptIdx = -1;
  let lastWorkIdx = -1;
  for (let i = 0; i < turnSteps.length; i++) {
    const s = turnSteps[i];
    if (s.type === 'SYSTEM_MESSAGE' && String(s.content ?? '').includes(RETURN_SUMMARY_TAG)) {
      totalPrompts += 1;
      lastPromptIdx = i;
    }
    if ((s.type === 'PLANNER_RESPONSE' && Array.isArray(s.tool_calls) && s.tool_calls.length > 0) || isTaskCompletion(s)) {
      lastWorkIdx = i;
    }
  }
  if (totalPrompts >= 2 || (lastPromptIdx >= 0 && lastPromptIdx > lastWorkIdx)) return null;

  const check = checkSummaryFormat(msg);
  if (check.ok) return null;

  return (
    `${RETURN_SUMMARY_TAG} Your final reply is missing ${check.missing.join(' and ')}. ` +
    'Rewrite it as a concise, self-contained return summary (under ~180 words, plain English — no file paths, symbol names, commit SHAs, or raw test counts unless asked, and no `---` horizontal rules) with:\n' +
    '1. A 1-sentence plain-English outcome lead.\n' +
    '2. **What changed** (or **What happened** if read-only) as 2–5 short bold-labeled bullets with PR, preview, or Session Board pane links.\n' +
    '3. **What I need from you** (numbered/bulleted calls only Liam can take, using `Your call:` or `I\'d pick ...` and where to click) — or **Actions:** None — <final status> if nothing needs him (never say "waiting on you" when nothing is needed).'
  );
}
