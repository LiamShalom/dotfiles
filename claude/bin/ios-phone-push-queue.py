"""The phone slot and the build queue behind it, for ios-phone-push.

The phone holds one SideShift build. A build a chat put there stays until Liam replies in that chat
(the phone-build-reviewed hook then moves hold.json to reviewed/). A later push from another chat waits
in queue/ and goes on the phone in order once the slot is free. A chat may always replace its own build.

    python3 -I ios-phone-push-queue.py owner                       the pushing chat, as JSON
    python3 -I ios-phone-push-queue.py mine <dir> <owner>          "yes" if the unreviewed build is this chat's
    python3 -I ios-phone-push-queue.py enqueue <dir> <owner> <app> <meta-json>   prints the entry folder
    python3 -I ios-phone-push-queue.py drop <dir> <owner>          remove this chat's queued builds
    python3 -I ios-phone-push-queue.py next <dir>                  the entry to deliver now, or nothing
    python3 -I ios-phone-push-queue.py hold <dir> <meta-json>      record what is now on the phone
    python3 -I ios-phone-push-queue.py release <dir>               mark the build on the phone reviewed
    python3 -I ios-phone-push-queue.py field <json> <key>          one field of a meta JSON string
    python3 -I ios-phone-push-queue.py waiting <dir> <entry>       why an entry still waits, in one line
    python3 -I ios-phone-push-queue.py status <dir>

<dir>/hold.json exists only while the build on the phone has not been reviewed. An owner is
{"pid", "startedAt", "sessions": [...]}; two owners are the same chat when they share a session id
or the same claude process (pid and start time). A recompact or /clear gives a chat a new session
id, and the claude process's registry file (~/.claude/sessions/<pid>.json) follows it.
"""
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

REGISTRY = Path(os.environ.get("IOS_PHONE_PUSH_REGISTRY", Path.home() / ".claude" / "sessions"))


def owner():
    found, ids, pid = {}, [], os.getppid()
    for _ in range(15):
        if pid <= 1:
            break
        try:
            row = json.loads((REGISTRY / f"{pid}.json").read_text())
            if row.get("sessionId"):
                found = {"pid": pid, "startedAt": row.get("startedAt"), "name": row.get("name") or ""}
                ids.append(row["sessionId"])
                break
        except (OSError, ValueError):
            pass
        try:
            pid = int(subprocess.run(["/bin/ps", "-o", "ppid=", "-p", str(pid)],
                                     capture_output=True, text=True).stdout.strip() or 0)
        except ValueError:
            break
    for name in ("CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID"):
        value = os.environ.get(name)
        if value and value not in ids:
            ids.append(value)
    return {**found, "sessions": ids}


def same(a, b):
    if not a or not b:
        return False
    if set(a.get("sessions") or []) & set(b.get("sessions") or []):
        return True
    return bool(a.get("pid")) and a.get("pid") == b.get("pid") and a.get("startedAt") == b.get("startedAt")


def read(path):
    try:
        return json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return None


def write(path, data):
    tmp = Path(f"{path}.new")
    tmp.write_text(json.dumps(data) + "\n")
    tmp.replace(path)


def entries(d):
    q = Path(d) / "queue"
    return sorted(p for p in q.iterdir() if (p / "meta.json").is_file()) if q.is_dir() else []


def describe(meta):
    return f"{meta.get('label', '?')} build {meta.get('number', '?')}"


def chat(owner):
    owner = owner or {}
    ids = ", ".join(owner.get("sessions") or []) or "(unnamed)"
    return f'"{owner["name"]}" ({ids})' if owner.get("name") else ids


def main():
    cmd, args = sys.argv[1], sys.argv[2:]
    if cmd == "owner":
        print(json.dumps(owner()))
    elif cmd == "mine":
        hold = read(Path(args[0]) / "hold.json")
        print("yes" if hold and same(hold.get("owner"), json.loads(args[1])) else "no")
    elif cmd == "enqueue":
        d, me, app, meta = Path(args[0]), json.loads(args[1]), args[2], json.loads(args[3])
        # A chat's newer build takes the place of its older queued one, so it keeps its turn.
        slot = None
        for e in entries(d):
            if same((read(e / "meta.json") or {}).get("owner"), me):
                slot = slot or e.name
                shutil.rmtree(e)
        entry = d / "queue" / (slot or f"{time.time_ns()}-{os.getpid()}")
        entry.mkdir(parents=True)
        subprocess.run(["cp", "-cR", app, str(entry / "SideShift.app")], check=True)
        write(entry / "meta.json", {**meta, "owner": me, "queuedAt": int(time.time())})
        print(entry)
    elif cmd == "drop":
        me = json.loads(args[1])
        for e in entries(args[0]):
            if same((read(e / "meta.json") or {}).get("owner"), me):
                shutil.rmtree(e)
    elif cmd == "next":
        d = Path(args[0])
        queue = entries(d)
        if not queue:
            return
        hold = read(d / "hold.json")
        head = queue[0]
        if hold is None or same(hold.get("owner"), (read(head / "meta.json") or {}).get("owner")):
            print(head)
    elif cmd == "hold":
        d, meta = Path(args[0]), json.loads(args[1])
        # A build from a chat that cannot be named (no session id) cannot be reviewed by a reply, so it
        # holds nothing: the next build in the queue may replace it.
        if (meta.get("owner") or {}).get("sessions"):
            write(d / "hold.json", {**meta, "deliveredAt": int(time.time())})
        else:
            (d / "hold.json").unlink(missing_ok=True)
    elif cmd == "release":
        d = Path(args[0])
        (d / "reviewed").mkdir(exist_ok=True)
        try:
            (d / "hold.json").replace(d / "reviewed" / f"{time.time_ns()}.json")
        except FileNotFoundError:
            pass
    elif cmd == "field":
        value = json.loads(args[0]).get(args[1], "")
        print(value if isinstance(value, str) else json.dumps(value))
    elif cmd == "waiting":
        d, entry = Path(args[0]), Path(args[1])
        hold = read(d / "hold.json")
        ahead = [read(e / "meta.json") or {} for e in entries(d) if e.name < entry.name]
        parts = []
        if hold:
            parts.append(f"{describe(hold)} is on the phone and Liam has not replied in its chat {chat(hold.get('owner'))} yet")
        if ahead:
            parts.append(f"{len(ahead)} queued before it: " + "; ".join(describe(m) for m in ahead))
        print(". ".join(parts) or "nothing")
    elif cmd == "status":
        d = Path(args[0])
        hold = read(d / "hold.json")
        if hold:
            print(f"On the phone, waiting for Liam's reply: {describe(hold)} ({hold.get('sha', '')[:9]}, "
                  f"{hold.get('via', '')}, {time.strftime('%b %d %H:%M', time.localtime(hold.get('deliveredAt', 0)))}), chat {chat(hold.get('owner'))}")
        else:
            print("On the phone: nothing waiting for review; the next build installs at once")
        queue = entries(d)
        print(f"Queued: {len(queue)}")
        for e in queue:
            m = read(e / "meta.json") or {}
            print(f"  {describe(m)} ({m.get('sha', '')[:9]}), queued {time.strftime('%b %d %H:%M', time.localtime(m.get('queuedAt', 0)))}, "
                  f"chat {chat(m.get('owner'))}")
    else:
        sys.exit(f"unknown command {cmd}")


main()
