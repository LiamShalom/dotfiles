#!/usr/bin/env node
// Builds the Antigravity (agy) plugin `claude-harness` from Liam's Claude Code setup, so Gemini in agy
// works under the same rules, skills, subagent and hooks. Claude's files stay the only copy:
// rules are split copies (agy truncates a rule file at 24 KB; CLAUDE.md is larger), skills are symlinks,
// and Claude connector credentials are not imported. Run again after any change; the agy SessionStart
// hook also runs it, so the next agy chat picks changes up. Writes only files whose content changed.
//
// Usage: node ~/dotfiles/gemini/sync.mjs [--check]   (--check: print what would change, write nothing)
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, lstatSync, statSync, readlinkSync, symlinkSync, rmSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';

const HOME = process.env.SYNC_HOME ?? homedir();
const CLAUDE = join(HOME, '.claude');
const HERE = dirname(new URL(import.meta.url).pathname);
const OUT = process.env.AGY_PLUGIN_DIR ?? join(HOME, '.gemini', 'config', 'plugins', 'claude-harness');
const RULE_CAP = 23_000; // agy's cap is 24,000 bytes per rule file, frontmatter included
const check = process.argv.includes('--check');
// Synced claude.ai skills that only work inside Claude's own apps or connectors.
const CLAUDE_ONLY = new Set(['built-in-browser', 'chrome-browser', 'computer-use', 'docs', 'morning', 'import-memory', 'google-workspace']);
const changes = [];

function put(rel, content, mode = 0o644) {
  const file = join(OUT, rel);
  if (existsSync(file) && !lstatSync(file).isSymbolicLink() && readFileSync(file, 'utf8') === content) return;
  changes.push(`write ${rel}`);
  if (check) return;
  mkdirSync(dirname(file), { recursive: true });
  rmSync(file, { force: true });
  writeFileSync(file, content, { mode });
}
function linkAt(file, target, label = file, dryRun = check, log = changes) {
  try { if (lstatSync(file).isSymbolicLink() && readlinkSync(file) === target) return false; } catch {}
  log.push(`link ${label} -> ${target}`);
  if (dryRun) return true;
  mkdirSync(dirname(file), { recursive: true });
  rmSync(file, { recursive: true, force: true });
  symlinkSync(target, file);
  return true;
}
function link(rel, target) {
  linkAt(join(OUT, rel), target, rel);
}

// T3 Code runs Antigravity with GEMINI_HOME set to ~/.t3/userdata/providers/antigravity/<hash> and
// symlinks skills/AGENTS.md/mcp_config.json from ~/.gemini, but not config/plugins. Link the
// generated claude-harness plugin into every T3 Antigravity profile so T3 chats get the same
// rules, skills, subagents, MCP servers, and hooks (and T3's UI discovers its skills).
export function syncT3Profiles({ home = HOME, out = OUT, t3Home = process.env.T3CODE_HOME ?? join(home, '.t3'), dryRun = check, log = changes } = {}) {
  const root = join(t3Home, 'userdata', 'providers', 'antigravity');
  if (!existsSync(root)) return [];
  const linked = [];
  for (const name of readdirSync(root).sort()) {
    if (name.startsWith('.')) continue;
    const profileDir = join(root, name);
    try { if (!statSync(profileDir).isDirectory()) continue; } catch { continue; }
    const dest = join(profileDir, 'config', 'plugins', 'claude-harness');
    linkAt(dest, out, `t3/${name.slice(0, 12)}/config/plugins/claude-harness`, dryRun, log);
    linked.push(dest);
  }
  return linked;
}
function prune(relDir, keep) {
  const dir = join(OUT, relDir);
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) if (!keep.has(name)) {
    changes.push(`remove ${relDir}/${name}`);
    if (!check) rmSync(join(dir, name), { recursive: true, force: true });
  }
}
const frontmatter = (text) => {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return { fields: {}, body: text };
  const fields = {};
  for (const line of m[1].split('\n')) { const kv = line.match(/^(\w[\w-]*):\s*(.*)$/); if (kv) fields[kv[1]] = kv[2]; }
  return { fields, body: text.slice(m[0].length) };
};

// Splits markdown at "## " headings into pieces under `cap` bytes; a single oversize section is split by lines.
export function splitRules(text, cap = RULE_CAP) {
  const sections = text.split(/\n(?=## )/);
  const chunks = [];
  let cur = '';
  const flush = () => { if (cur.trim()) chunks.push(cur); cur = ''; };
  for (const s of sections) {
    const piece = (cur ? '\n' : '') + s;
    if (Buffer.byteLength(cur + piece) <= cap) { cur += piece; continue; }
    flush();
    if (Buffer.byteLength(s) <= cap) { cur = s; continue; }
    for (const line of s.split('\n')) {
      if (Buffer.byteLength(cur + line + '\n') > cap) flush();
      cur += line + '\n';
    }
  }
  flush();
  return chunks;
}

// Sections in CLAUDE.md that only apply to Codex or the Claude desktop app.
const STRIP_H2 = [/^## Codex session names and browser use\b/];
const STRIP_H3 = [/^### Codex execution\b/, /^### In the Claude desktop app\b/];

// Situational sections moved to `trigger: model_decision` so core always-on rules
// (autonomy, verification, merging, testing, Session Board & shared agent Chrome)
// never exceed agy's 20,000-token rules budget alongside repo AGENTS.md.
const ON_DEMAND_H2 = [
  {
    match: /^## iOS changes:/,
    file: '30-ios-changes.md',
    description: 'Rules for iOS app changes: simulator for UI rounds, ios-phone-push for final check on Liam\'s phone, TestFlight rules.',
  },
  {
    match: /^## Several agents on one area at once\b/,
    file: '30-several-agents.md',
    description: 'Rules for when multiple agents iterate on the same surface or share a single feature branch.',
  },
  {
    match: /^## Working in worktrees\b/,
    file: '30-worktrees.md',
    description: 'Rules for working in git worktrees: symlinking .env.local, sideshift-setup, squashing commits, merging branches, and worktree cleanup.',
  },
  {
    match: /^## Heavy commands and shared resources\b/,
    file: '30-heavy-commands.md',
    description: 'Rules for heavy commands (builds, full test suites, dev servers, Docker/Colima), resource queues, disk-guard, and cleaning up started processes.',
  },
  {
    match: /^## SideShift test credentials\b/,
    file: '30-test-credentials.md',
    description: 'Rules for SideShift test credentials via .codex/with-test-secrets, 1Password Agent-Test vault, and Keychain.',
  },
  {
    match: /^## Testing: no permission needed\b/,
    file: '30-testing.md',
    description: 'Rules for testing, creating/changing test data in production, spending up to $10, prod-pg-write, and never using personal accounts.',
  },
  {
    match: /^## Materials I give you: full autonomy\b/,
    file: '30-materials.md',
    description: 'Standing permission to open links, files, artifacts or docs the operator shares without asking.',
  },
  {
    match: /^## Managing your own context\b/,
    file: '30-context.md',
    description: 'Rules for managing context across compaction and multi-step work.',
  },
  {
    match: /^## Learning from my corrections\b/,
    file: '30-corrections.md',
    description: 'Rules for learning from operator corrections with the correct skill and logging to learning/ledger.md.',
  },
];

// Filters CLAUDE.md for Antigravity: strips Codex/Claude-desktop sections and splits out
// situational sections as model_decision rules so core always-on rules stay within budget.
export function partitionClaudeRules(text) {
  const alwaysOn = [];
  const onDemand = [];
  for (const rawSection of text.split(/\n(?=## )/)) {
    const firstLine = rawSection.split('\n', 1)[0];
    if (STRIP_H2.some((re) => re.test(firstLine))) continue;
    const cleaned = rawSection
      .split(/\n(?=### )/)
      .filter((sub) => !STRIP_H3.some((re) => re.test(sub.split('\n', 1)[0])))
      .join('\n')
      .trimEnd();
    if (!cleaned.trim()) continue;
    const demand = ON_DEMAND_H2.find((d) => d.match.test(firstLine));
    if (demand) onDemand.push({ file: demand.file, description: demand.description, body: cleaned });
    else alwaysOn.push(cleaned);
  }
  return { alwaysOnText: alwaysOn.join('\n\n'), onDemand };
}

// Claude subagent tools -> agy tool names. No tools line means every tool.
export function agyTools(claudeTools) {
  if (!claudeTools) return ['read_file', 'edit_file', 'write_file', 'run_command', 'manage_task', 'search_web'];
  const map = { Read: ['read_file'], Glob: ['read_file'], Grep: ['read_file'], Edit: ['edit_file'], MultiEdit: ['edit_file'],
    Write: ['write_file'], Bash: ['run_command', 'manage_task'], WebSearch: ['search_web'], WebFetch: ['search_web'] };
  return [...new Set(claudeTools.split(',').map((t) => t.trim()).flatMap((t) => map[t] ?? []))];
}

function main() {
  put('plugin.json', JSON.stringify({ name: 'claude-harness', displayName: 'Claude harness', version: '1.0.0',
    description: "Liam's Claude Code rules, skills, subagent and hooks, generated by ~/dotfiles/gemini/sync.mjs." }, null, 2) + '\n');

  // Rules: the bridge first, then CLAUDE.md always-on chunks, then ~/.claude/rules, then on-demand CLAUDE.md sections.
  const rules = new Set();
  const rule = (name, body, header = 'trigger: always_on') => { rules.add(name); put(join('rules', name), `---\n${header}\n---\n\n${body.trimEnd()}\n`); };
  rules.add('00-gemini.md'); link(join('rules', '00-gemini.md'), join(HERE, 'gemini.md'));
  const { alwaysOnText, onDemand } = partitionClaudeRules(readFileSync(join(CLAUDE, 'CLAUDE.md'), 'utf8'));
  splitRules(alwaysOnText).forEach((c, i) => rule(`10-claude-${i + 1}.md`, c));
  const ruleDir = join(CLAUDE, 'rules');
  if (existsSync(ruleDir)) for (const f of readdirSync(ruleDir).filter((f) => f.endsWith('.md')).sort()) rule(`20-${f}`, readFileSync(join(ruleDir, f), 'utf8'));
  for (const { file, description, body } of onDemand) rule(file, body, `trigger: model_decision\ndescription: ${JSON.stringify(description)}`);
  prune('rules', rules);

  // Skills: ~/.claude/skills/<name>, then the portable synced claude.ai skills (a top-level skill wins a name clash).
  const skills = new Map();
  const addSkills = (dir, skip) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir).sort()) {
      const skill = join(dir, name, 'SKILL.md');
      if (skip.has(name) || skills.has(name) || !existsSync(skill)) continue;
      const { fields } = frontmatter(readFileSync(skill, 'utf8'));
      if (fields.name !== name || !fields.description) { console.error(`skip skill ${name}: SKILL.md needs name: ${name} and a description`); continue; }
      skills.set(name, realpathSync(join(dir, name)));
    }
  };
  const settingsPath = join(CLAUDE, 'settings.json');
  const overrides = existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, 'utf8')).skillOverrides : {};
  const off = Object.keys(overrides ?? {}).filter((name) => overrides[name] === 'off');
  addSkills(join(CLAUDE, 'skills'), new Set(['synced', 'git-guardrails-claude-code', ...off]));
  const synced = join(CLAUDE, 'skills', 'synced');
  if (existsSync(synced)) for (const d of readdirSync(synced)) if (lstatSync(join(synced, d)).isDirectory()) addSkills(join(synced, d), new Set([...CLAUDE_ONLY, ...off]));
  for (const [name, target] of skills) link(join('skills', name), target);
  prune('skills', new Set(skills.keys()));

  // Subagents.
  const agents = new Set();
  const agentDir = join(CLAUDE, 'agents');
  if (existsSync(agentDir)) for (const f of readdirSync(agentDir).filter((f) => f.endsWith('.md'))) {
    const { fields, body } = frontmatter(readFileSync(join(agentDir, f), 'utf8'));
    const name = fields.name || f.replace(/\.md$/, '');
    if (!fields.description) { console.error(`skip agent ${name}: no description`); continue; }
    agents.add(`${name}.md`);
    put(join('agents', `${name}.md`), `---\nname: ${name}\ndescription: ${fields.description}\nsubagent: true\nmainAgent: false\ntools: [${agyTools(fields.tools).join(', ')}]\n---\n${body}`);
  }
  prune('agents', agents);

  // Claude's connector credentials and tool approval policies do not transfer to agy.
  // Register local credential-free MCP servers: chrome-devtools, sideshift-firestore, and read-replica Postgres.
  const mcpServers = {};
  const chromeMcp = join(CLAUDE, 'bin', 'chrome-devtools-mcp.sh');
  if (existsSync(chromeMcp)) {
    mcpServers['chrome-devtools'] = { command: chromeMcp, args: [] };
  }
  const monorepo = join(HOME, 'sideshift-monorepo');
  const firestoreMcp = join(monorepo, 'mcp', 'sideshift-firestore', 'start.sh');
  if (existsSync(firestoreMcp)) {
    mcpServers['sideshift-firestore'] = { command: 'bash', args: [firestoreMcp] };
  }
  const readReplicaCfg = join(monorepo, 'mcp', 'cloud-sql-postgres', 'read-replica.tools.yaml');
  if (existsSync(readReplicaCfg) && existsSync('/opt/homebrew/bin/toolbox')) {
    // Keep the server key short: agy prefixes plugin MCP tools with `mcp_<plugin>_<server>_<tool>`
    // and rejects names over 64 chars (longest Postgres tool is `list_installed_extensions`, 25 chars).
    mcpServers['postgres-ro'] = {
      command: 'bash',
      args: ['-c', `unset GOOGLE_APPLICATION_CREDENTIALS && exec /opt/homebrew/bin/toolbox --config ${readReplicaCfg} --disable-reload --stdio`],
      env: {
        CLOUD_SQL_POSTGRES_PROJECT: 'sideshift-d84ee',
        CLOUD_SQL_POSTGRES_REGION: 'us-east4',
        CLOUD_SQL_POSTGRES_INSTANCE: 'sideshift-sql-east4-ro',
        CLOUD_SQL_POSTGRES_DATABASE: 'sideshift',
      },
    };
  }
  put('mcp_config.json', JSON.stringify({ mcpServers }, null, 2) + '\n', 0o600);

  // Hooks: every event goes through the adapter, which runs the Claude hooks themselves.
  const adapter = (mode, timeout) => [{ type: 'command', command: `node ${join(HERE, 'claude-hook.mjs')} ${mode}`, timeout }];
  put('hooks.json', JSON.stringify({
    'claude-harness': {
      SessionStart: [{ type: 'command', command: `node ${join(HERE, 'sync.mjs')}`, timeout: 20 }, ...adapter('session-start', 30)],
      PreToolUse: [{ matcher: 'run_command|write_file|write_to_file|edit_file|replace_file_content', hooks: adapter('pre-tool', 120) }],
      PostInvocation: adapter('post-invocation', 30),
      Stop: adapter('stop', 200),
    },
  }, null, 2) + '\n');

  syncT3Profiles();

  if (check) console.log(changes.length ? changes.join('\n') : 'up to date');
  else if (process.stdout.isTTY) console.log(changes.length ? changes.join('\n') : 'up to date');
  else process.stdout.write('{}'); // run as an agy SessionStart hook, which reads JSON
}

if (import.meta.url === `file://${process.argv[1]}`) main();
