Set up "SideShift Eyes" for me, or update it if this folder already has it. When I put the :eyes: emoji on a Slack message, you investigate it with the SideShift connector and leave me a reply draft in my own voice. Do every step yourself. Ask me only when a step below says so. Do not post anything in Slack during setup.

## Step 1: Check the two connectors

1. Slack: search my own messages (`from:me`, newest first, 1 result). If no Slack tool exists, stop and tell me: "Open Customize → Connectors, connect Slack, then paste this prompt again."
   Note my Slack user id and display name from that result.
2. SideShift: look for the tools `whoami`, `list_playbooks` and `get_eyes_instructions`. Call `whoami`, then `get_eyes_instructions`.
   - If they are not there: create the file `.mcp.json` in this folder with exactly
     `{"mcpServers":{"sideshift":{"type":"http","url":"https://sideshifters.vercel.app/mcp"}}}`
     Then stop and tell me: "Type /mcp, pick sideshift, click Authenticate, sign in with your @sideshift.app Google account, then paste this prompt again."
   - If `whoami` refuses me: stop and tell me that my dashboard account needs to be turned on by a dashboard admin, and quote the refusal.
   - If `whoami` works but `get_eyes_instructions` is missing: stop and tell me to start a new session in this folder (the connector's tool list loads at the start) and paste this prompt again.

## Step 2: Learn my voice

If `voice.md` already exists in this folder, keep it and skip this step.
Otherwise search my own Slack messages (`from:<@my id>`), newest first, and page through until you have about 300 messages, or there are no more.
Skip messages that are not my own words: posts that start with "Alert desk", bot-like reports, pasted code, long bullet lists, and text with heavy formatting.
Write `voice.md` in this folder: how I open and close messages, how long they are, my capitals and punctuation, emoji, words and phrases I use a lot, how I say "looking into it", "fixed", "need more info" and "sorry", what I never do. Add 15 short real examples (no email addresses, phone numbers or customer money amounts).

## Step 3: Write the run files

- `handled.txt`: if it exists, keep it. Otherwise create it: search Slack for messages I already reacted :eyes: to in the last 3 days (filters `hasmy::eyes: after:<date 3 days ago>`) and write one line per message: `<channel id>:<message ts>`. Those are old; only new :eyes: should get a draft.
- `followup.txt`: if it does not exist, create it empty.
- `EYES.md`: write (or overwrite) it with the text between the two `=====` lines below, with `<MY_ID>` and `<MY_NAME>` replaced by my Slack user id and name.

=====
# SideShift Eyes

You run on a schedule for <MY_NAME> (Slack user <MY_ID>). Their own DM is channel id <MY_ID>.

Call the SideShift connector tool `get_eyes_instructions` and follow the instructions it returns exactly, for <MY_NAME>. If that tool is missing or fails, stop and do nothing else.
=====

## Step 4: Lock it down

Claude asks me before it writes into the `.claude` folder. That is expected: tell me to click Allow for these two files.

Create (or overwrite) `.claude/only-self-dm.sh` in this folder with this text (replace `<MY_ID>`):

```bash
#!/bin/bash
# Lets the Slack send tool post only to my own DM.
input=$(cat)
ch=$(printf '%s' "$input" | grep -o '"channel_id" *: *"[^"]*"' | head -1 | sed 's/.*"\([^"]*\)"$/\1/')
if [ "$ch" = "<MY_ID>" ]; then exit 0; fi
echo "Blocked: SideShift Eyes may only send a message to your own DM (channel_id <MY_ID>)." >&2
exit 2
```

Create (or overwrite) `.claude/settings.json` in this folder. Use the exact tool and server names you have in this session:
- `permissions.defaultMode`: `"acceptEdits"`
- `permissions.allow`: the Slack tools that search, read a thread, read a channel, read a user profile, read a file, and create a message draft; the Slack send-message tool; and the whole SideShift connector as one server-level rule (`mcp__<its server name>`), so tools added to it later work too.
- `permissions.deny`: `Bash`, `WebFetch`, the SideShift tools that run or preview a dashboard action or change team members, and every other Slack tool that posts, schedules, reacts, uploads, or creates or changes a channel, canvas or list.
- `hooks.PreToolUse`: one entry whose `matcher` is the exact name of the Slack send-message tool, running `bash "$CLAUDE_PROJECT_DIR/.claude/only-self-dm.sh"`.

Then test the lock: pipe `{"tool_input":{"channel_id":"C000TEST"}}` into the script and confirm it prints "Blocked"; pipe `{"tool_input":{"channel_id":"<MY_ID>"}}` and confirm it exits 0. You may need to ask me to allow that one test command.

## Step 5: Schedule it

If a scheduled task named `sideshift-eyes` already exists, keep it and make sure its instructions are `Follow EYES.md in this folder exactly.` Otherwise create a local scheduled task (on this computer, in this folder):
- name: `sideshift-eyes`
- instructions: `Follow EYES.md in this folder exactly.`
- schedule: every 5 minutes from 8am to 8pm, every day (cron `*/5 8-20 * * *`)
- model: Sonnet
If you cannot create scheduled tasks here, tell me: "Click Scheduled in the sidebar → New task, turn on Only on this computer, pick this folder, paste: Follow EYES.md in this folder exactly. Then ask Claude in a new session here: set sideshift-eyes to run every 5 minutes from 8am to 8pm."

## Step 6: Finish

Follow EYES.md once now, so the first run happens while I watch (it should find nothing new). Then tell me in 5 lines: that it is on, to leave the #eyes-drafts Slack channel now if I am in it (that was the old version on Liam's computer; staying in it gets me two drafts), to try it by putting :eyes: on a customer message and checking my own Slack DM within 10 minutes, that the Claude app must stay open and the computer awake for it to run, and that I can pause it under Scheduled.
