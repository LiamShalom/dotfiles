#!/usr/bin/env python3
"""Build or register a pre-baked SideShift Modal Filesystem Snapshot.

Adapted for heavy-remote:
  - Clones main's full history by default, so git-history jobs (agent-preflight, --base) from a
    branch of any age find every commit their bundle builds on (--depth N for a shallow clone)
  - Installs zsh alongside bash so heavy-remote commands run in the same shell
  - Records lockfile and packages/ hashes so heavy-modal-run knows when to rebuild
  - Supports --use-existing <im-...> to adopt a shared snapshot from dev-overflow
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
import time
from pathlib import Path

ENV_NAME = os.environ.get("MODAL_OVERFLOW_ENV", "dev-overflow")
APP_NAME = os.environ.get("MODAL_OVERFLOW_APP", "sideshift-dev-overflow")
PROFILE = os.environ.get("MODAL_PROFILE", "sideshift")
STATE_PATH = Path(
    os.environ.get(
        "HEAVY_MODAL_STATE",
        str(Path.home() / ".config/sideshift/modal-overflow/state.json"),
    )
)
REPO = "SideShiftApp/sideshift-monorepo"


def get_gh_token() -> str:
    tok = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
    if tok:
        return tok.strip()
    out = subprocess.check_output(["gh", "auth", "token"], text=True).strip()
    if not out:
        raise RuntimeError("No GitHub token found via `gh auth token` or GH_TOKEN")
    return out


def stream_exec(sb, cmd: str, label: str, env: dict[str, str] | None = None) -> None:
    t0 = time.monotonic()
    print(f"[snapshot] -> {label}...", flush=True)
    proc = sb.exec("bash", "-euo", "pipefail", "-c", cmd, env=env or {})
    for line in proc.stdout:
        sys.stdout.write(f"  {line}")
        sys.stdout.flush()
    err_lines = list(proc.stderr)
    rc = proc.wait()
    dt = time.monotonic() - t0
    if rc != 0:
        for line in err_lines[-40:]:
            sys.stderr.write(f"  [stderr] {line}")
        raise RuntimeError(f"{label} failed (exit {rc}) after {dt:.1f}s")
    print(f"[snapshot] <- {label} done in {dt:.1f}s", flush=True)


def save_state(state: dict) -> None:
    STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
    # Jobs read the state while a timed rebuild replaces it: never let them see a partial file.
    tmp = STATE_PATH.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(state, indent=2) + "\n")
    os.replace(tmp, STATE_PATH)
    print(f"[snapshot] Saved state to {STATE_PATH}")
    print(json.dumps(state, indent=2))


def use_existing(snapshot_id: str, base_sha: str, env_name: str, app_name: str, profile: str) -> None:
    state = {
        "profile": profile,
        "environment": env_name,
        "app": app_name,
        "repo": REPO,
        "snapshot_image_id": snapshot_id,
        "base_sha": base_sha,
        "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "build_seconds": 0.0,
    }
    save_state(state)


def build_snapshot(env_name: str, app_name: str, profile: str, depth: int) -> None:
    os.environ.setdefault("MODAL_PROFILE", profile)
    import modal

    base_image = (
        modal.Image.from_registry("node:24-bookworm")
        .entrypoint([])
        .apt_install(
            "zsh",
            "git",
            "ripgrep",
            "zstd",
            "python3",
            "python-is-python3",
            "ca-certificates",
            "curl",
            "build-essential",
        )
    )

    t_start = time.monotonic()
    gh_token = get_gh_token()
    app = modal.App.lookup(app_name, create_if_missing=True, environment_name=env_name)

    print(f"[snapshot] Starting 32-core microVM build sandbox in {env_name}...", flush=True)
    sb = modal.Sandbox.create(
        app=app,
        image=base_image,
        runtime="vm",
        cpu=(1.0, 32.0),
        memory=(2048, 65536),
        timeout=1800,
    )
    depth_arg = f"--depth={depth} " if depth > 0 else ""
    history = f"depth-{depth}" if depth > 0 else "full"
    try:
        stream_exec(
            sb,
            f"""
            git clone {depth_arg}--no-tags --single-branch --branch main \
              "https://x-access-token:${{GH_BUILD_TOKEN}}@github.com/{REPO}.git" /workspace
            cd /workspace
            git remote set-url origin "https://github.com/{REPO}.git"
            git update-ref refs/remotes/origin/main HEAD
            git rev-parse HEAD > /workspace/.git/modal-base-sha
            echo "Cloned SHA: $(cat /workspace/.git/modal-base-sha)"
            """,
            f"Clone sideshift-monorepo (main, {history} history)",
            env={"GH_BUILD_TOKEN": gh_token},
        )

        stream_exec(
            sb,
            """
            cd /workspace
            npm ci --no-audit --no-fund
            npm run build:packages
            npx tsc --noEmit -p tsconfig.json || true
            ls -lh .next/cache/tsconfig.tsbuildinfo || true
            sha256sum package-lock.json .npmrc 2>/dev/null | sha256sum | cut -c1-20 > /workspace/.git/modal-lock-hash
            git ls-files -s packages | sha256sum | cut -c1-20 > /workspace/.git/modal-packages-hash
            rm -rf /root/.npm /tmp/*
            """,
            "npm ci + build:packages + pre-bake TS7 cache",
            env={"NODE_OPTIONS": "--max-old-space-size=12288", "CI": "true"},
        )

        base_sha = sb.exec("cat", "/workspace/.git/modal-base-sha").stdout.read().strip()
        lock_hash = sb.exec("cat", "/workspace/.git/modal-lock-hash").stdout.read().strip()
        packages_hash = sb.exec("cat", "/workspace/.git/modal-packages-hash").stdout.read().strip()

        t_snap = time.monotonic()
        print("[snapshot] Taking Modal Filesystem Snapshot...", flush=True)
        snap_image = sb.snapshot_filesystem(timeout=300, ttl=7 * 24 * 3600)
        snap_id = snap_image.object_id
        print(f"[snapshot] Snapshot ready: {snap_id} in {time.monotonic() - t_snap:.1f}s", flush=True)

        save_state(
            {
                "profile": profile,
                "environment": env_name,
                "app": app_name,
                "repo": REPO,
                "snapshot_image_id": snap_id,
                "base_sha": base_sha,
                "lock_hash": lock_hash,
                "packages_hash": packages_hash,
                "history": history,
                "built_by": "heavy-modal-build",
                "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "created_epoch": time.time(),
                "build_seconds": round(time.monotonic() - t_start, 1),
            }
        )
    finally:
        try:
            sb.terminate()
        except Exception:
            pass


def main() -> None:
    p = argparse.ArgumentParser(description="Build or register a SideShift Modal snapshot.")
    p.add_argument("--use-existing", help="Adopt an existing snapshot image ID (im-...)")
    p.add_argument("--base-sha", default="", help="Base commit SHA for --use-existing")
    p.add_argument("--env", default=ENV_NAME, help="Modal environment name (default: dev-overflow)")
    p.add_argument("--app", default=APP_NAME, help="Modal app name (default: sideshift-dev-overflow)")
    p.add_argument("--profile", default=PROFILE, help="Modal profile name (default: sideshift)")
    p.add_argument("--depth", type=int, default=0, help="Git clone depth; 0 (default) clones main's full history")
    args = p.parse_args()

    if args.use_existing:
        use_existing(args.use_existing, args.base_sha, args.env, args.app, args.profile)
    else:
        build_snapshot(args.env, args.app, args.profile, args.depth)


if __name__ == "__main__":
    main()
