#!/usr/bin/env python3
"""Run a planned heavy-remote job on a warm 32-core Modal Linux microVM pool.

Closes the four parity gaps vs the Nebius SSH backend:
  1. File copy-back: collects files written to /tmp/heavy-out/abs, changed
     worktree files, worktree deletions, and .rc into --collect-dir.
  2. Git history for agent-preflight / --base: bundles commits from base_sha to
     HEAD + origin/main + any --base refs and fetches them into /workspace.
  3. Lockfile and packages/ drift: detects package-lock.json or packages/
     changes relative to the snapshot and runs npm ci / build:packages first
     inside an ephemeral microVM so warm slots stay untainted.
  4. Path rewriting and input uploads: accepts pre-planned scripts and staged
     input tarballs from heavy-remote.mjs so remote paths map cleanly back to
     the MacBook worktree and output roots.

The snapshot is this Mac's own (heavy-modal build-snapshot, rebuilt on a timer) and holds
main's full history, so git-history jobs from a branch of any age can run.
The delta also carries the git index (added and removed tracked paths), so
`git ls-files` in the VM matches the worktree.
"""

from __future__ import annotations

import argparse
import fcntl
import hashlib
import io
import json
import os
import re
import shlex
import signal
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
from pathlib import Path

BASE_DIR = Path(
    os.environ.get(
        "HEAVY_MODAL_DIR",
        str(Path.home() / ".config/sideshift/modal-overflow"),
    )
)
STATE_PATH = Path(os.environ.get("HEAVY_MODAL_STATE", str(BASE_DIR / "state.json")))
LOCKS_DIR = BASE_DIR / "locks"
MAX_FILE_BYTES = 25 * 1024 * 1024
# A branch cut from an older main differs from the snapshot in every file main changed since:
# a few days behind is ~5k files / ~80 MB raw, weeks behind ~26k files / ~180 MB raw (46 MB gzipped).
# Sandbox writes have no size limit, so these caps only stop pathological worktrees.
MAX_DELTA_FILES = int(os.environ.get("MODAL_MAX_DELTA_FILES", "60000"))
MAX_DELTA_BYTES = int(os.environ.get("MODAL_MAX_DELTA_BYTES", str(768 * 1024 * 1024)))
DEFAULT_POOL_SIZE = int(os.environ.get("MODAL_WARM_POOL_SIZE", "8"))
DEFAULT_IDLE_TIMEOUT = int(os.environ.get("MODAL_IDLE_TIMEOUT", "300"))
DEFAULT_MAX_CPU = float(os.environ.get("MODAL_MAX_CPU", "32.0"))
DEFAULT_MAX_MEM = int(os.environ.get("MODAL_MAX_MEM", "65536"))

REMOTE_WD = "/workspace"
REMOTE_OUT = "/tmp/heavy-out"
START_STAMP = "/tmp/heavy-start-stamp"
COLLECT_TAR = "/tmp/heavy-collect.tar.gz"


def remote_node_options(local: str | None) -> str:
    """NODE_OPTIONS for the sandbox: the local value minus preloads (--require/-r/--import),
    which name files on this Mac that the sandbox does not have."""
    tokens = shlex.split(local or "")
    kept: list[str] = []
    skip_next = False
    for tok in tokens:
        if skip_next:
            skip_next = False
            continue
        if tok in ("--require", "-r", "--import"):
            skip_next = True
            continue
        if tok.startswith(("--require=", "--import=")):
            continue
        kept.append(tok)
    if not any(t.startswith("--max-old-space-size") for t in kept):
        kept.append("--max-old-space-size=12288")
    return " ".join(shlex.quote(t) for t in kept)


def load_state(path: Path = STATE_PATH) -> dict:
    """This Mac's snapshot state (heavy-modal build-snapshot writes it atomically)."""
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        raise SystemExit(f"No Modal snapshot state at {path}. Run `heavy-modal build-snapshot`.")


def snapshot_has_commit(root: Path, state: dict, sha: str) -> bool:
    """True when the snapshot's /workspace already holds commit sha: with full history, exactly the
    ancestors of base_sha; a shallow snapshot only reliably holds base_sha itself."""
    base_sha = state.get("base_sha", "")
    if not base_sha:
        return False
    if sha == base_sha:
        return True
    if state.get("history") != "full":
        return False
    return subprocess.run(
        ["git", "-C", str(root), "merge-base", "--is-ancestor", sha, base_sha],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    ).returncode == 0


def check_bundle_fits_snapshot(
    root: Path, state: dict, bundle_bytes: bytes, bundle_refs: list[tuple[str, str]], cut: list[str] | None = None
) -> None:
    """The bundle carries only commits the snapshot lacks: each of its prerequisites, and each ref
    it does not carry, must already be in the snapshot. Raise before a VM boots, so heavy-remote
    falls back at once instead of failing inside it."""
    base_sha = state.get("base_sha", "")
    header = bundle_bytes.split(b"\n\n", 1)[0].decode("utf-8", "replace").splitlines()
    missing = [ln[1:41] for ln in header if ln.startswith("-") and not snapshot_has_commit(root, state, ln[1:41])]
    if missing:
        raise RuntimeError(
            f"git history bundle needs {len(missing)} commit(s) the snapshot lacks "
            f"(e.g. {missing[0][:10]}); run this history job on the Studio or locally"
        )
    listed = [ln[:40] for ln in header[1:] if re.match(r"^[0-9a-f]{40} ", ln)]
    prereqs = [ln[1:41] for ln in header if ln.startswith("-")]
    if cut is None:
        cut = bundle_cut(root, base_sha)
    # Commits the pack really holds: exactly what git bundle create walked, the listed refs minus the
    # cut. A bundle can have no prerequisite lines (only a tag object above the cut), so the header
    # alone does not bound the walk; a listed sha can be a tag whose commit sits below the cut.
    carried: set[str] = set()
    peeled: list[str] = []
    if listed:
        peeled = subprocess.run(
            ["git", "-C", str(root), "rev-parse", *[f"{sha}^{{commit}}" for sha in listed]],
            capture_output=True,
            text=True,
            check=True,
        ).stdout.split()
        carried = set(
            subprocess.run(
                ["git", "-C", str(root), "rev-list", "--stdin"],
                input="\n".join([*listed, *[f"^{p}" for p in prereqs], *cut]) + "\n",
                capture_output=True,
                text=True,
                check=True,
            ).stdout.split()
        )
    # The VM's refs/* fetch fails outright if any listed ref's commit is missing there.
    targets = [("bundle ref", sha) for sha in peeled] + [(ref, sha) for ref, sha in bundle_refs]
    for ref_name, commit_sha in targets:
        if commit_sha not in carried and not snapshot_has_commit(root, state, commit_sha):
            raise RuntimeError(
                f"{ref_name.rsplit('/', 1)[-1]} ({commit_sha[:10]}) is neither in the bundle nor in the "
                f"snapshot (base {base_sha[:10]}); run this history job on the Studio or locally"
            )


def needs_git_history(script: str, extra_refs: list[str]) -> bool:
    """True when the command needs real git commits/refs (e.g. agent-preflight)."""
    if extra_refs:
        return True
    return bool(re.search(r"\bagent-preflight\b|\bgit\s+(diff|log|merge-base|rev-parse|rev-list|status|show)\b", script))


def classify_drift(
    packed_paths: list[str],
    deleted_paths: list[str],
    script: str,
    git_history: bool,
    force_ephemeral: bool,
) -> dict[str, bool]:
    """Decide whether the job needs npm ci, build:packages, or an ephemeral VM."""
    touched = set(packed_paths) | set(deleted_paths)
    lock_changed = "package-lock.json" in touched or ".npmrc" in touched
    packages_changed = any(p.startswith("packages/") for p in touched)
    runs_build_packages = bool(re.search(r"\bbuild:packages\b", script))
    needs_install = lock_changed
    needs_build_packages = (packages_changed or lock_changed) and not runs_build_packages
    ephemeral = force_ephemeral or git_history or lock_changed or packages_changed or runs_build_packages
    return {
        "needs_install": needs_install,
        "needs_build_packages": needs_build_packages,
        "ephemeral": ephemeral,
    }


def build_delta_tar(
    root: Path, base_sha: str, env_file: Path | None = None
) -> tuple[bytes, list[str], list[str], list[str], list[str], str]:
    """Pack files changed relative to base_sha (HEAD when base_sha is empty), plus the git-index
    delta (index_add, index_del) so `git ls-files` in the VM matches this worktree.

    A base_sha this checkout does not have fails closed: diffing against HEAD instead would
    silently run on whatever the snapshot has for every file changed between the two.
    """
    diff_ref = "HEAD"
    if base_sha:
        chk = subprocess.run(
            ["git", "-C", str(root), "cat-file", "-e", f"{base_sha}^{{commit}}"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        if chk.returncode != 0:
            raise RuntimeError(
                f"snapshot base {base_sha[:12]} is not in this checkout's history; run `git fetch origin main`"
            )
        diff_ref = base_sha

    changed: set[str] = set()
    deleted: list[str] = []

    diff_out = subprocess.check_output(
        ["git", "-C", str(root), "diff", "--name-status", "-z", diff_ref],
        stderr=subprocess.DEVNULL,
    )
    tokens = diff_out.split(b"\0")
    i = 0
    while i < len(tokens) and tokens[i]:
        status = tokens[i].decode("utf-8", errors="replace")
        i += 1
        if status.startswith(("R", "C")):
            old_p = tokens[i].decode("utf-8", errors="replace")
            new_p = tokens[i + 1].decode("utf-8", errors="replace")
            i += 2
            deleted.append(old_p)
            changed.add(new_p)
        else:
            p = tokens[i].decode("utf-8", errors="replace")
            i += 1
            if status == "D":
                deleted.append(p)
            else:
                changed.add(p)

    def _names(args: list[str]) -> set[str]:
        out = subprocess.check_output(["git", "-C", str(root), *args], stderr=subprocess.DEVNULL)
        return {raw.decode("utf-8", errors="replace") for raw in out.split(b"\0") if raw}

    base_tracked = _names(["ls-tree", "-r", "--name-only", "-z", diff_ref])
    local_tracked = _names(["ls-files", "-z"])
    index_add = sorted(local_tracked - base_tracked)
    index_del = sorted(base_tracked - local_tracked)
    for p in index_add:
        if (root / p).is_file():
            changed.add(p)

    changed |= _names(["ls-files", "--others", "--exclude-standard", "-z"])

    if env_file and env_file.is_file():
        changed.add(".env.local")

    if len(changed) + len(deleted) > MAX_DELTA_FILES:
        raise RuntimeError(
            f"delta too large for Modal snapshot ({len(changed) + len(deleted)} files > {MAX_DELTA_FILES})"
        )
    tracked = base_tracked | local_tracked

    buf = io.BytesIO()
    packed_paths: list[str] = []
    total_raw = 0
    h = hashlib.sha256()
    for tag, names in ((b"D:", sorted(deleted)), (b"IA:", index_add), (b"ID:", index_del)):
        for n in names:
            h.update(tag + n.encode("utf-8") + b"\0")

    with tarfile.open(fileobj=buf, mode="w:gz", compresslevel=4) as tf:
        for rel in sorted(changed):
            if os.path.basename(rel).startswith("._"):
                continue
            full = env_file if (rel == ".env.local" and env_file) else (root / rel)
            if not full.is_file() or full.is_symlink():
                continue
            try:
                st = full.stat()
            except OSError:
                continue
            if st.st_size > MAX_FILE_BYTES:
                # Skipping a tracked file would leave the snapshot's stale copy in place.
                if rel in tracked:
                    raise RuntimeError(
                        f"delta too large for Modal snapshot ({rel} is {st.st_size // (1024 * 1024)} MB > {MAX_FILE_BYTES // (1024 * 1024)} MB)"
                    )
                continue
            data = full.read_bytes()
            total_raw += len(data)
            if total_raw > MAX_DELTA_BYTES:
                raise RuntimeError(
                    f"delta too large for Modal snapshot ({total_raw // (1024 * 1024)} MB > {MAX_DELTA_BYTES // (1024 * 1024)} MB)"
                )
            h.update(b"F:")
            h.update(rel.encode("utf-8"))
            h.update(b":")
            h.update(oct(st.st_mode & 0o777).encode())
            h.update(b":")
            h.update(hashlib.sha256(data).digest())
            info = tarfile.TarInfo(name=rel)
            info.size = len(data)
            info.mode = st.st_mode & 0o777
            info.mtime = int(st.st_mtime)
            tf.addfile(info, io.BytesIO(data))
            packed_paths.append(rel)

    tar_bytes = buf.getvalue() if packed_paths else b""
    # "v2": slots synced before the index delta existed must not count as a digest match.
    digest = f"v2:{h.hexdigest()[:16]}" if (packed_paths or deleted or index_add or index_del) else "v2:clean"
    return tar_bytes, packed_paths, sorted(deleted), index_add, index_del, digest


TEMP_REF_PREFIX = "refs/heavy-bundle/"


def _prune_dead_temp_refs(root: Path) -> None:
    """Delete temporary bundle refs left by a job that was killed mid-bundle (named <pid>-...)."""
    out = subprocess.run(
        ["git", "-C", str(root), "for-each-ref", "--format=%(refname)", TEMP_REF_PREFIX],
        capture_output=True,
        text=True,
    ).stdout.split()
    for ref in out:
        try:
            pid = int(ref[len(TEMP_REF_PREFIX):].split("-", 1)[0])
            os.kill(pid, 0)
            continue
        except ProcessLookupError:
            pass
        except (ValueError, PermissionError):
            continue
        subprocess.run(["git", "-C", str(root), "update-ref", "-d", ref], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def bundle_cut(root: Path, base_sha: str) -> list[str]:
    """The negative revs the bundle is cut at: what it leaves out because the snapshot has it."""
    if base_sha and subprocess.run(
        ["git", "-C", str(root), "cat-file", "-e", f"{base_sha}^{{commit}}"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    ).returncode == 0:
        return [f"^{base_sha}"]
    # Snapshot is slightly ahead of local origin/main; keep a shallow window around origin/main.
    chk = subprocess.run(
        ["git", "-C", str(root), "rev-parse", "-q", "--verify", "refs/remotes/origin/main~20^{commit}"],
        capture_output=True,
        text=True,
    )
    if chk.returncode == 0 and chk.stdout.strip():
        return [f"^{chk.stdout.strip()}"]
    return []


def build_git_bundle(
    root: Path, base_sha: str, extra_refs: list[str], cut: list[str] | None = None
) -> tuple[bytes, str, list[tuple[str, str]]]:
    """Create a small git bundle carrying HEAD, origin/main, and --base refs above base_sha.

    Returns (bundle_bytes, head_sha, [(ref_name, commit_sha), ...]).
    """
    head_sha = subprocess.check_output(
        ["git", "-C", str(root), "rev-parse", "HEAD"], text=True, stderr=subprocess.DEVNULL
    ).strip()

    refs: list[tuple[str, str]] = [("refs/heavy/head", head_sha)]
    want_args: list[str] = ["HEAD"]
    # git bundle lists only named refs, and the VM keeps what its fetch of the listed refs needs. A
    # --base given as a raw sha or HEAD~N gets a temporary local ref, so the bundle lists everything
    # it carries and check_bundle_fits_snapshot can trust its header.
    temp_refs: list[str] = []
    _prune_dead_temp_refs(root)

    def symbolic(expr: str) -> str:
        r = subprocess.run(
            ["git", "-C", str(root), "rev-parse", "--symbolic-full-name", expr],
            capture_output=True,
            text=True,
        )
        out = r.stdout.strip()
        return out if r.returncode == 0 and out.startswith("refs/") and "\n" not in out else ""

    def add_ref(local_expr: str, remote_ref: str, named: bool) -> None:
        r = subprocess.run(
            ["git", "-C", str(root), "rev-parse", "-q", "--verify", f"{local_expr}^{{commit}}"],
            capture_output=True,
            text=True,
        )
        if r.returncode == 0 and r.stdout.strip():
            sha = r.stdout.strip()
            refs.append((remote_ref, sha))
            if named:
                want_args.append(local_expr)
                return
            temp = f"{TEMP_REF_PREFIX}{os.getpid()}-{len(temp_refs)}-{hashlib.sha256(os.urandom(8)).hexdigest()[:8]}"
            temp_refs.append(temp)
            subprocess.run(["git", "-C", str(root), "update-ref", temp, sha], check=True)
            want_args.append(temp)

    with tempfile.NamedTemporaryFile(suffix=".bundle", delete=False) as tf:
        bundle_path = Path(tf.name)
    try:
        add_ref("refs/remotes/origin/main", "refs/remotes/origin/main", True)
        for ref in extra_refs:
            if "@{" in ref:
                # The VM has no reflog, so main@{1} would name a different commit there.
                raise RuntimeError(f"--base {ref} uses a reflog the Modal VM lacks; run this job on the Studio or locally")
            full = symbolic(ref)
            if full:
                add_ref(full, full, True)
                continue
            # main~2 resolves against the VM's own main: send that ref too, so it matches this checkout.
            lead = re.match(r"[^~^:]+", ref)
            lead_full = symbolic(lead.group(0)) if lead and lead.group(0) != "HEAD" else ""
            if lead_full:
                add_ref(lead_full, lead_full, True)
            add_ref(ref, f"refs/heavy/base-{hashlib.sha256(ref.encode()).hexdigest()[:8]}", False)

        neg_args = bundle_cut(root, base_sha) if cut is None else cut

        # Build explicit bundle refs so remote fetch can map them deterministically.
        cmd = ["git", "-C", str(root), "bundle", "create", str(bundle_path), *want_args, *neg_args]
        r = subprocess.run(cmd, capture_output=True, text=True)
        if r.returncode != 0:
            # Empty bundle (HEAD == base_sha and origin/main == base_sha) is fine!
            if "empty bundle" in (r.stderr or "").lower():
                return b"", head_sha, refs
            raise RuntimeError(f"git bundle create failed: {r.stderr.strip()}")
        return bundle_path.read_bytes(), head_sha, refs
    finally:
        bundle_path.unlink(missing_ok=True)
        for temp in temp_refs:
            subprocess.run(["git", "-C", str(root), "update-ref", "-d", temp], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def reset_dirty_paths(sb, dirty_paths: list[str]) -> None:
    """Restore only the exact paths (working tree and git index) touched by the previous run."""
    if not dirty_paths:
        return
    sb.filesystem.write_bytes(json.dumps(dirty_paths).encode("utf-8"), "/tmp/heavy-reset.json")
    # Tracked-ness comes from HEAD, not the index: the previous run may have `git add`ed paths.
    py_reset = (
        "import json, os, shutil, subprocess\n"
        "paths = json.loads(open('/tmp/heavy-reset.json').read())\n"
        "os.unlink('/tmp/heavy-reset.json')\n"
        "os.chdir('/workspace')\n"
        "C = 500\n"
        "head = set()\n"
        "for i in range(0, len(paths), C):\n"
        "  subprocess.run(['git', 'reset', '-q', 'HEAD', '--', *paths[i:i+C]], check=True)\n"
        "  out = subprocess.check_output(['git', 'ls-tree', '-r', '--name-only', '-z', 'HEAD', '--', *paths[i:i+C]])\n"
        "  head.update(p for p in out.decode('utf-8', 'replace').split('\\0') if p)\n"
        "for p in paths:\n"
        "  if p not in head and os.path.lexists(p):\n"
        "    if os.path.isdir(p) and not os.path.islink(p):\n"
        "      shutil.rmtree(p)\n"
        "    else:\n"
        "      os.unlink(p)\n"
        "  if p not in head:\n"
        "    d = os.path.dirname(p)\n"
        "    while d:\n"
        "      try:\n"
        "        os.rmdir(d)\n"
        "      except OSError:\n"
        "        break\n"
        "      d = os.path.dirname(d)\n"
        "to_restore = [p for p in paths if p in head]\n"
        "for i in range(0, len(to_restore), C):\n"
        "  subprocess.run(['git', 'checkout', '-q', 'HEAD', '--', *to_restore[i:i+C]], check=True)\n"
    )
    proc = sb.exec("python3", "-c", py_reset, env={"GIT_LITERAL_PATHSPECS": "1"})
    rc = proc.wait()
    if rc != 0:
        err = proc.stderr.read()
        raise RuntimeError(f"Workspace reset failed (exit {rc}): {err}")


def acquire_warm_slot(pool_size: int) -> tuple[int | None, object | None, Path | None]:
    LOCKS_DIR.mkdir(parents=True, exist_ok=True)
    for idx in range(pool_size):
        lock_path = LOCKS_DIR / f"slot-{idx}.lock"
        meta_path = LOCKS_DIR / f"slot-{idx}.json"
        fd = open(lock_path, "a+")
        try:
            fcntl.flock(fd.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            return idx, fd, meta_path
        except BlockingIOError:
            fd.close()
    return None, None, None


def create_microvm(app, snap_id: str, max_cpu: float, max_mem: int, timeout: int, idle_timeout: int | None):
    import modal

    min_cpu = 0.25 if max_cpu > 16 else 0.125
    min_mem = 1024 if max_cpu > 16 else 512
    kwargs = dict(
        app=app,
        image=modal.Image.from_id(snap_id),
        runtime="vm",
        cpu=(min_cpu, max_cpu),
        memory=(min_mem, max_mem),
        timeout=timeout,
    )
    if idle_timeout is not None:
        kwargs["idle_timeout"] = idle_timeout
    return modal.Sandbox.create(**kwargs)


def cmd_status() -> None:
    state = load_state()
    os.environ.setdefault("MODAL_PROFILE", state.get("profile", "sideshift"))
    import modal

    print(f"Profile:      {state.get('profile', 'sideshift')}")
    print(f"Environment:  {state['environment']}")
    print(f"Snapshot ID:  {state['snapshot_image_id']}")
    print(f"Base SHA:     {state.get('base_sha', '?')[:12]}")
    print(f"Built at:     {state.get('created_at', '?')} ({state.get('build_seconds', '?')}s)")
    print(f"Warm pool:    {DEFAULT_POOL_SIZE} slots (idle timeout {DEFAULT_IDLE_TIMEOUT}s, max {int(DEFAULT_MAX_CPU)}c)")
    print()
    alive_count = 0
    if LOCKS_DIR.exists():
        for idx in range(DEFAULT_POOL_SIZE):
            meta_path = LOCKS_DIR / f"slot-{idx}.json"
            if not meta_path.exists():
                continue
            try:
                meta = json.loads(meta_path.read_text())
                sid = meta.get("sandbox_id")
                sb = modal.Sandbox.from_id(sid)
                alive = sb.poll() is None
            except Exception:
                alive = False
                sid = "?"
            if alive:
                alive_count += 1
            print(f"  slot-{idx}: {sid}  {'WARM' if alive else 'stopped'}  digest={meta.get('last_digest', '-')}")
    if alive_count == 0:
        print("  (no warm microVMs running right now — $0/hr idle)")


def cmd_stop_pool() -> None:
    state = load_state()
    os.environ.setdefault("MODAL_PROFILE", state.get("profile", "sideshift"))
    import modal

    stopped = 0
    if LOCKS_DIR.exists():
        for meta_path in sorted(LOCKS_DIR.glob("slot-*.json")):
            try:
                meta = json.loads(meta_path.read_text())
                sid = meta.get("sandbox_id")
                if sid:
                    sb = modal.Sandbox.from_id(sid)
                    if sb.poll() is None:
                        sb.terminate()
                        stopped += 1
                        print(f"Terminated {sid} ({meta_path.stem})")
            except Exception:
                pass
            try:
                meta_path.unlink()
            except OSError:
                pass
    print(f"Stopped {stopped} warm microVM(s).")


def build_remote_exec_script(subdir: str, script: str, start_mark: str, collect: bool) -> str:
    """Build the wrapper executed inside the microVM.

    Records untracked files and a start timestamp, emits start_mark on stderr,
    runs the user command in zsh (falling back to bash if zsh is absent),
    records .rc, and optionally packs changed files + outputs into COLLECT_TAR.
    """
    q_subdir = shlex.quote(subdir or ".")
    q_script = shlex.quote(script)
    q_mark = shlex.quote(start_mark)
    collect_block = ""
    if collect:
        collect_block = f"""
mkdir -p {REMOTE_OUT}/wd-changed {REMOTE_OUT}/abs
echo "$rc" > {REMOTE_OUT}/.rc
cd {REMOTE_WD} || exit "$rc"
find . \\( -name node_modules -o -name .git -o -name .next -o -name .turbo -o -name .gradle -o -name .kotlin \\) -prune -o -type f -newer {START_STAMP} -print0 2>/dev/null | while IFS= read -r -d '' f; do
  f="${{f#./}}"
  [ "$f" = ".env.local" ] && continue
  mkdir -p "{REMOTE_OUT}/wd-changed/$(dirname "$f")"
  cp -P "$f" "{REMOTE_OUT}/wd-changed/$f" 2>/dev/null || true
done
{{
  touch /tmp/heavy-deleted.before
  git ls-files -d -z 2>/dev/null | perl -0ne 'BEGIN {{ open my $b, "<", shift or die; local $/ = "\\0"; $before{{$_}} = 1 while <$b> }} print unless $before{{$_}}' /tmp/heavy-deleted.before || true
  if [ -f /tmp/heavy-untracked.before ]; then
    while IFS= read -r -d '' f; do
      [ -e "$f" ] || printf '%s\\0' "$f"
    done < /tmp/heavy-untracked.before
  fi
}} > {REMOTE_OUT}/wd-deleted
(cd {REMOTE_OUT} && find . \\( -name .rc -o -name wd-deleted -o -path './wd-changed/*' -o \\( -path './abs/*' -newer {START_STAMP} \\) \\) -type f -print0 | tar -czf {COLLECT_TAR} --null -T -) 2>/dev/null || true
"""
    return f"""set -uo pipefail
cd {REMOTE_WD}
git ls-files -o --exclude-standard -z > /tmp/heavy-untracked.before 2>/dev/null || true
# Tracked files already missing before the job are not its deletions (see the collect step).
git ls-files -d -z > /tmp/heavy-deleted.before 2>/dev/null || true
touch {START_STAMP}
printf '%s\\n' {q_mark} >&2
cd {REMOTE_WD}/{q_subdir} || exit 1
if command -v zsh >/dev/null 2>&1; then
  zsh -c {q_script} </dev/null
else
  bash -c {q_script} </dev/null
fi
rc=$?
{collect_block}
exit "$rc"
"""


def run_job(args: argparse.Namespace) -> int:
    state = load_state()
    os.environ.setdefault("MODAL_PROFILE", state.get("profile", "sideshift"))
    import modal

    env_name = state["environment"]
    app_name = state["app"]
    snap_id = state["snapshot_image_id"]
    base_sha = state.get("base_sha", "")
    root = Path(args.root).resolve()
    env_file = Path(args.env_file).resolve() if args.env_file and Path(args.env_file).is_file() else None
    extra_refs = [r for r in (args.refs.split(",") if args.refs else []) if r]
    script = args.script

    t_total = time.monotonic()

    # 1. Compute local working-tree delta relative to snapshot base_sha (or HEAD).
    t_diff = time.monotonic()
    git_hist = needs_git_history(script, extra_refs)
    bundle_bytes = b""
    head_sha = ""
    bundle_refs: list[tuple[str, str]] = []
    if base_sha and subprocess.run(
        ["git", "-C", str(root), "cat-file", "-e", f"{base_sha}^{{commit}}"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    ).returncode != 0:
        # The hourly snapshot can be newer than this checkout's last fetch. If the fetch fails, the
        # bundle and delta steps below refuse the job and heavy-remote falls back.
        try:
            subprocess.run(
                ["git", "-C", str(root), "fetch", "-q", "origin", "main"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=120,
            )
        except subprocess.TimeoutExpired:
            pass
    if git_hist:
        cut = bundle_cut(root, base_sha)
        bundle_bytes, head_sha, bundle_refs = build_git_bundle(root, base_sha, extra_refs, cut)
        check_bundle_fits_snapshot(root, state, bundle_bytes, bundle_refs, cut)
        # When git history is synced to HEAD, delta is uncommitted files relative to HEAD.
        # Keep .env.local out of the code delta so warm slots can reuse last_digest after scrubbing it.
        delta = build_delta_tar(root, "", None)
    else:
        delta = build_delta_tar(root, base_sha, None)
    tar_bytes, packed_paths, deleted_paths, index_add, index_del, digest = delta
    diff_s = time.monotonic() - t_diff

    # Also check lockfile/packages drift against base_sha even when git_hist=True.
    drift_packed = list(packed_paths)
    drift_deleted = list(deleted_paths)
    if git_hist and base_sha:
        chk = subprocess.run(
            ["git", "-C", str(root), "cat-file", "-e", f"{base_sha}^{{commit}}"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        if chk.returncode == 0:
            committed = subprocess.check_output(
                ["git", "-C", str(root), "diff", "--name-only", "-z", base_sha, "HEAD"],
                stderr=subprocess.DEVNULL,
            ).split(b"\0")
            for raw in committed:
                if raw:
                    drift_packed.append(raw.decode("utf-8", errors="replace"))

    drift = classify_drift(drift_packed, drift_deleted, script, git_hist, args.ephemeral)

    slot_idx: int | None = None
    lock_fd = None
    meta_path: Path | None = None
    meta: dict = {}
    if not drift["ephemeral"] and DEFAULT_POOL_SIZE > 0:
        slot_idx, lock_fd, meta_path = acquire_warm_slot(DEFAULT_POOL_SIZE)

    ephemeral = slot_idx is None
    app = modal.App.lookup(app_name, create_if_missing=True, environment_name=env_name)

    sb = None
    warm_hit = False
    t_boot = time.monotonic()
    if not ephemeral and meta_path and meta_path.exists():
        try:
            meta = json.loads(meta_path.read_text())
            if (
                meta.get("snapshot_image_id") == snap_id
                and float(meta.get("max_cpu", 0)) == float(args.max_cpu)
                and meta.get("sandbox_id")
            ):
                cand = modal.Sandbox.from_id(meta["sandbox_id"])
                if cand.poll() is None:
                    sb = cand
                    warm_hit = True
        except Exception:
            meta = {}

    if sb is None:
        sb = create_microvm(
            app=app,
            snap_id=snap_id,
            max_cpu=args.max_cpu,
            max_mem=args.max_mem,
            timeout=args.max_secs if ephemeral else max(args.max_secs, 7200),
            idle_timeout=None if ephemeral else args.idle_timeout,
        )
        meta = {
            "sandbox_id": sb.object_id,
            "snapshot_image_id": snap_id,
            "max_cpu": args.max_cpu,
            "dirty_paths": [],
            "last_digest": "v2:clean",
        }
    boot_s = time.monotonic() - t_boot

    cancelled = False

    def handle_signal(signum, _frame):
        nonlocal cancelled
        cancelled = True
        if sb is not None:
            try:
                sb.terminate()
            except Exception:
                pass
            if not ephemeral and meta_path:
                try:
                    meta_path.unlink(missing_ok=True)
                except Exception:
                    pass
        sys.exit(130 if signum == signal.SIGINT else 143)

    signal.signal(signal.SIGINT, handle_signal)
    signal.signal(signal.SIGTERM, handle_signal)

    rc = 1
    try:
        # 2. Prepare remote workspace & outputs dir.
        same_state = warm_hit and (meta.get("last_digest") == digest) and not git_hist
        if not same_state:
            # Invalidate last_digest before mutating a warm slot so a mid-sync failure
            # cannot trick the next run into thinking the slot is still at the old digest.
            # Record this run's paths as dirty too, so a sync that fails partway is still undone.
            if not ephemeral and meta_path:
                meta["last_digest"] = None
                meta["dirty_paths"] = sorted(
                    set(meta.get("dirty_paths") or []) | set(packed_paths + deleted_paths + index_add + index_del)
                )
                meta_path.write_text(json.dumps(meta, indent=2) + "\n")
            if warm_hit and meta.get("dirty_paths"):
                reset_dirty_paths(sb, meta["dirty_paths"])

            setup_parts = [f"rm -rf {REMOTE_OUT} {COLLECT_TAR}", f"mkdir -p {REMOTE_OUT}/abs", f"cd {REMOTE_WD}"]

            if git_hist:
                if bundle_bytes:
                    sb.filesystem.write_bytes(bundle_bytes, "/tmp/delta.bundle")
                    setup_parts.append("git fetch -q --no-tags /tmp/delta.bundle 'refs/*:refs/heavy-fetch/*' 2>/dev/null || true")
                    setup_parts.append("git fetch -q --no-tags /tmp/delta.bundle HEAD:refs/heavy/head 2>/dev/null || true")
                for ref_name, commit_sha in bundle_refs:
                    if ref_name != "refs/heavy/head":
                        setup_parts.append(f"git update-ref {shlex.quote(ref_name)} {shlex.quote(commit_sha)} 2>/dev/null || true")
                if head_sha:
                    setup_parts.append(f"git checkout -q -f --detach {shlex.quote(head_sha)}")
                setup_parts.append("rm -f /tmp/delta.bundle")

            if deleted_paths:
                sb.filesystem.write_bytes(("\0".join(deleted_paths) + "\0").encode("utf-8"), "/tmp/heavy-deleted.z")
                # Prune parents left empty, so a file that replaced a directory can land.
                setup_parts.append("python3 -c " + shlex.quote(
                    "import os\n"
                    "for p in open('/tmp/heavy-deleted.z', 'rb').read().decode('utf-8', 'replace').split('\\0'):\n"
                    "  if not p:\n"
                    "    continue\n"
                    "  if os.path.lexists(p) and not (os.path.isdir(p) and not os.path.islink(p)):\n"
                    "    os.unlink(p)\n"
                    "  d = os.path.dirname(p)\n"
                    "  while d:\n"
                    "    try:\n"
                    "      os.rmdir(d)\n"
                    "    except OSError:\n"
                    "      break\n"
                    "    d = os.path.dirname(d)\n"
                    "os.unlink('/tmp/heavy-deleted.z')\n"
                ))
            if packed_paths:
                sb.filesystem.write_bytes(tar_bytes, "/tmp/delta.tar.gz")
                setup_parts.append(f"tar --overwrite -xzf /tmp/delta.tar.gz -C {REMOTE_WD} && rm -f /tmp/delta.tar.gz")
            if index_add or index_del:
                sb.filesystem.write_bytes(
                    json.dumps({"add": index_add, "del": index_del}).encode("utf-8"), "/tmp/heavy-index.json"
                )
                # Literal pathspecs: Next.js route paths like app/[id]/page.tsx are not globs.
                setup_parts.append("GIT_LITERAL_PATHSPECS=1 python3 -c " + shlex.quote(
                    "import json, os, subprocess\n"
                    "ops = json.load(open('/tmp/heavy-index.json'))\n"
                    "os.unlink('/tmp/heavy-index.json')\n"
                    "C = 500\n"
                    "d = ops['del']\n"
                    "for i in range(0, len(d), C):\n"
                    "  subprocess.run(['git', 'rm', '-q', '--cached', '--ignore-unmatch', '--', *d[i:i+C]], check=True)\n"
                    "a = [p for p in ops['add'] if os.path.lexists(p)]\n"
                    "for i in range(0, len(a), C):\n"
                    "  subprocess.run(['git', 'add', '-f', '--', *a[i:i+C]], check=True)\n"
                ))

            if drift["needs_install"]:
                setup_parts.append("npm ci --no-audit --no-fund >&2")
            if drift["needs_build_packages"]:
                setup_parts.append("npm run -s build:packages >&2")

            setup_script = "set -euo pipefail\n" + "\n".join(setup_parts) + "\n"
            sb.filesystem.write_bytes(setup_script.encode("utf-8"), "/tmp/heavy-setup.sh")
            p_sync = sb.exec(
                "bash",
                "/tmp/heavy-setup.sh",
                env={"NODE_OPTIONS": "--max-old-space-size=12288", "CI": "true"},
            )
            sync_rc = p_sync.wait()
            if sync_rc != 0:
                sync_err = p_sync.stderr.read()
                sys.stderr.write(sync_err)
                err_tail = next((line.strip() for line in reversed(sync_err.splitlines()) if line.strip()), "")
                detail = f": {err_tail[:180]}" if err_tail else ""
                raise RuntimeError(f"Modal workspace sync failed with exit {sync_rc}{detail}")

            if not ephemeral:
                meta["dirty_paths"] = sorted(set(packed_paths + deleted_paths + index_add + index_del))
                meta["last_digest"] = digest
                if meta_path:
                    meta_path.write_text(json.dumps(meta, indent=2) + "\n")
        else:
            sb.exec("bash", "-c", f"rm -rf {REMOTE_OUT} {COLLECT_TAR} && mkdir -p {REMOTE_OUT}/abs").wait()

        # Write ephemeral .env.local separately so warm slots keep their code digest across runs.
        # When no env_file is supplied on a warm slot, clear any leftover .env.local defensively.
        if env_file:
            sb.filesystem.write_bytes(env_file.read_bytes(), f"{REMOTE_WD}/.env.local")
        elif warm_hit:
            sb.exec("rm", "-f", f"{REMOTE_WD}/.env.local").wait()

        # Upload staged input files + output parent directories (abs/) if provided.
        if args.uploads_tar and Path(args.uploads_tar).is_file():
            sb.filesystem.write_bytes(Path(args.uploads_tar).read_bytes(), "/tmp/uploads.tar")
            p_up = sb.exec("bash", "-euo", "pipefail", "-c", f"tar -xf /tmp/uploads.tar -C {REMOTE_OUT} && rm -f /tmp/uploads.tar")
            if p_up.wait() != 0:
                sys.stderr.write(p_up.stderr.read())
                raise RuntimeError("Modal uploads unpack failed")

        # 3. Execute command with live streaming and copy-back collection.
        collect_dir = Path(args.collect_dir) if args.collect_dir else None
        remote_wrapper = build_remote_exec_script(args.subdir, script, args.start_mark, collect=bool(collect_dir))
        sb.filesystem.write_bytes(remote_wrapper.encode("utf-8"), "/tmp/heavy-run.sh")
        run_env = {
            "NODE_OPTIONS": remote_node_options(os.environ.get("NODE_OPTIONS")),
        }
        proc = sb.exec("bash", "/tmp/heavy-run.sh", env=run_env)

        def pump(src, dst):
            for chunk in src:
                dst.write(chunk)
                dst.flush()

        t_out = threading.Thread(target=pump, args=(proc.stdout, sys.stdout), daemon=True)
        t_err = threading.Thread(target=pump, args=(proc.stderr, sys.stderr), daemon=True)
        t_out.start()
        t_err.start()
        rc = proc.wait()
        t_out.join()
        t_err.join()

        # 4. Download collected outputs & changed worktree files into --collect-dir.
        if collect_dir and not cancelled:
            collect_dir.mkdir(parents=True, exist_ok=True)
            try:
                data = sb.filesystem.read_bytes(COLLECT_TAR)
                if data:
                    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tf:
                        tf.extractall(collect_dir, filter="data")
            except Exception as e:
                sys.stderr.write(f"heavy-modal: collect download failed: {e}\n")
    finally:
        # Scrub ephemeral .env.local from warm slots without invalidating the code digest.
        # If scrubbing fails, terminate and discard the slot so secrets cannot leak to a later job.
        if env_file and not ephemeral and sb is not None and not cancelled:
            scrub_ok = False
            try:
                scrub_ok = sb.exec("rm", "-f", f"{REMOTE_WD}/.env.local").wait() == 0
            except Exception:
                scrub_ok = False
            if not scrub_ok:
                try:
                    sb.terminate()
                except Exception:
                    pass
                if meta_path:
                    try:
                        meta_path.unlink(missing_ok=True)
                    except Exception:
                        pass
        if ephemeral and sb is not None:
            try:
                sb.terminate()
            except Exception:
                pass
        if lock_fd is not None:
            try:
                fcntl.flock(lock_fd.fileno(), fcntl.LOCK_UN)
                lock_fd.close()
            except Exception:
                pass

    total_s = time.monotonic() - t_total
    mode = f"warm-slot-{slot_idx}" if warm_hit else (f"new-slot-{slot_idx}" if not ephemeral else "ephemeral")
    if not args.quiet_meta:
        sys.stderr.write(
            f"heavy-remote: timing modal={mode} boot={boot_s:.2f}s diff={diff_s:.2f}s total={total_s:.2f}s\n"
        )
    return rc


def parse_args(argv: list[str]) -> argparse.Namespace:
    p = argparse.ArgumentParser(prog="heavy-modal-run", description="Modal microVM runner for heavy-remote.")
    p.add_argument("--status", action="store_true")
    p.add_argument("--stop-pool", action="store_true")
    p.add_argument("--root", default=".")
    p.add_argument("--subdir", default=".")
    p.add_argument("--script", default="")
    p.add_argument("--uploads-tar", default="")
    p.add_argument("--collect-dir", default="")
    p.add_argument("--refs", default="")
    p.add_argument("--env-file", default="")
    p.add_argument("--start-mark", default="\x01HEAVY-REMOTE-START")
    p.add_argument("--max-secs", type=int, default=2700)
    p.add_argument("--ephemeral", action="store_true")
    p.add_argument("--max-cpu", type=float, default=DEFAULT_MAX_CPU)
    p.add_argument("--max-mem", type=int, default=DEFAULT_MAX_MEM)
    p.add_argument("--idle-timeout", type=int, default=DEFAULT_IDLE_TIMEOUT)
    p.add_argument("--quiet-meta", action="store_true")
    return p.parse_args(argv)


def main() -> None:
    args = parse_args(sys.argv[1:])
    if args.status:
        cmd_status()
        return
    if args.stop_pool:
        cmd_stop_pool()
        return
    if not args.script:
        raise SystemExit("Usage: heavy-modal-run --root <dir> --script <cmd>")
    sys.exit(run_job(args))


if __name__ == "__main__":
    main()
