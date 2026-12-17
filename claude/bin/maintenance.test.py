import os, pathlib, subprocess, tempfile, time

bin_dir = pathlib.Path(__file__).resolve().parent
with tempfile.TemporaryDirectory(dir=os.environ.get("TMPDIR")) as tmp:
    home = pathlib.Path(tmp)
    repo = home / "repo"
    def git(*args):
        return subprocess.check_output(["/usr/bin/git", "-C", str(repo), *args], text=True, stderr=subprocess.STDOUT)
    repo.mkdir()
    git("init", "-q")
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Fixture", "--allow-empty")
    (repo / ".gitignore").write_text(".next/\nnode_modules/\n.worktrees/\n")
    git("add", ".gitignore")
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Ignore caches")
    roots = {}
    for name in ("active", "idle", "tracked", "recent"):
        root = roots[name] = repo / ".worktrees" / name
        git("worktree", "add", "-qb", name, str(root))
        for cache in (".next", "node_modules"):
            (root / cache).mkdir()
            (root / cache / "generated").write_text("cache")
        if name == "tracked":
            git("-C", str(root), "add", "-f", ".next/generated", "node_modules/generated")
        note = root / "local-notes.txt"
        note.write_text("valuable local work")
        old = time.time() - 3 * 86400
        dated = [note, root / ".gitignore"]
        if name != "recent":
            dated += [root / ".next", root / ".next/generated"]
        for item in dated:
            os.utime(item, (old, old))
    repos_file = home / "repos.txt"
    repos_file.write_text("repo https://github.com/fixture/never-used.git\n")
    logs = home / ".claude/logs"
    logs.mkdir(parents=True)
    (logs / ".worktree-janitor.lock").mkdir()
    chrome_reaper = home / ".claude/bin/chrome-reaper.sh"
    chrome_reaper.parent.mkdir()
    chrome_reaper.write_text('#!/bin/sh\ntouch "$HOME/chrome-reaper-ran"\n')
    chrome_reaper.chmod(0o700)
    cwd_holder = subprocess.Popen(["/bin/bash", "-c", "exec -a 'next dev' /bin/sleep 60"], cwd=roots["active"])
    try:
        time.sleep(0.3)
        env = dict(os.environ, HOME=tmp, REPOS_FILE=str(repos_file), TRIGGER_GB="1000000")
        for mode in ("1", "0"):
            subprocess.run(["/bin/bash", str(bin_dir / "maintenance.sh"), "pressure"], env=dict(env, DRY_RUN=mode), check=True, timeout=50)
            assert roots["active"].joinpath(".next", "generated").is_file()
            assert roots["active"].joinpath("node_modules", "generated").is_file(), (home / ".claude/logs/worktree-janitor.log").read_text()
            for cache in (".next", "node_modules"):
                assert roots["idle"].joinpath(cache).exists() == (mode == "1"), (mode, cache)
            for cache in (".next", "node_modules"):
                assert roots["tracked"].joinpath(cache, "generated").is_file()
            assert roots["recent"].joinpath(".next", "generated").is_file()
            for root in roots.values():
                assert root.joinpath("local-notes.txt").read_text() == "valuable local work"
        subprocess.run(["/bin/bash", str(bin_dir / "maintenance.sh"), "sweep"], env=dict(env, DRY_RUN="1"), check=True, timeout=50)
        assert (home / "chrome-reaper-ran").is_file()
        assert "another worktree janitor is already running" in (logs / "worktree-janitor.log").read_text()
        assert "offline cache cleanup" in (home / ".claude/logs/maintenance.log").read_text()
        assert "mode merged" not in (home / ".claude/logs/worktree-janitor.log").read_text()
        print("PASS: dry run changes nothing; pressure ignores the remote janitor lock and deletes only idle generated caches and preserves live caches, worktrees and untracked files")
    finally:
        cwd_holder.terminate()
        cwd_holder.wait()
