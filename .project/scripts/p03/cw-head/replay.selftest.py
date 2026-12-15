"""Exercise the real shell writer, private Git index, gate, flock and CAS."""
import json
import os
from pathlib import Path
import subprocess
import shutil
import sys
import tempfile

WRAPPER = Path(__file__).resolve().with_name("commit-partial.sh")


def capture_index_paths(repo, env):
    fixture_bin = repo / "bin"
    fixture_bin.mkdir()
    index_path_log = repo / "indexes"
    git_shim = fixture_bin / "git"
    git_shim.write_text(
        '#!/bin/sh\n'
        '[ -z "${GIT_INDEX_FILE:-}" ] || printf "%s\\n" "$GIT_INDEX_FILE" >> "$FIXTURE_INDEX_LOG"\n'
        'exec "$FIXTURE_GIT" "$@"\n'
    )
    git_shim.chmod(0o700)
    env.update(PATH=f"{fixture_bin}:{env['PATH']}", FIXTURE_GIT=shutil.which("git"),
               FIXTURE_INDEX_LOG=str(index_path_log))

    return index_path_log


def assert_packet_cleanup(repo, index_path_log):
    index_paths = {Path(line) for line in index_path_log.read_text().splitlines()}
    assert index_paths
    for path in index_paths:
        assert not path.exists() and not Path(f"{path}.lock").exists(), path
        assert path.parent == repo / ".git" or not path.parent.exists(), path


def run_case(kind):
    with tempfile.TemporaryDirectory(prefix="p03-writer-fixture-") as temp:
        repo = Path(temp)
        env = {**os.environ, "P03_GATE_CACHE": str(repo / "cache"), "P03_COMMIT_KICK": "true"}

        index_path_log = capture_index_paths(repo, env)

        def git(*args, **kwargs):
            return subprocess.run(["git", *args], cwd=repo, env=env, text=True,
                                  capture_output=True, check=True, **kwargs).stdout

        git("init", "-qb", "main")
        git("config", "user.name", "Fixture")
        git("config", "user.email", "fixture@example.invalid")
        tracked = repo / "packet.txt"
        spacer = "a\nb\nc\nd\ne\nf\ng\nh\n" if kind == "conflict" else ""
        old_tail = spacer + "old tail\n" if spacer else ""
        new_tail = spacer + "landed tail\n" if spacer else ""
        tracked.write_text("base\nkeep\nmore\nlast\n" + old_tail)
        peer = repo / "peer.txt"
        peer.write_text("before\n")
        git("add", "--", "packet.txt", "peer.txt")
        git("commit", "-qm", "fixture base")
        base = git("rev-parse", "HEAD").strip()
        tracked.write_text("landed\nkeep\nmore\nlast\n" + new_tail)
        patch = repo / "own.patch"
        peer.write_text("after\n")
        patch.write_text(git("diff", "--binary", "--full-index", "HEAD", "--", "packet.txt", "peer.txt"))
        peer.write_text("before\n")
        msg = repo / "message"
        msg.write_text("fix: fixture packet\n\nLane: FIXTURE-WRITER\n")
        board = repo / ".project/plans/2026-10-26-implementation/BOARD.md"
        board.parent.mkdir(parents=True)
        board.write_text("# Fixture board\n")
        if kind == "clean":
            tracked.write_text("base\nkeep\nmore\nlast\n")
        if kind == "foreign":
            tracked.write_text("base\nkeep\nmore\nforeign\n")
        if kind == "materialized":
            tracked.write_text("landed\nkeep\nmore\nforeign\n")
        if kind == "conflict":
            tracked.write_text("overlapping foreign edit\nkeep\nmore\nlast\n" + new_tail)
        if kind == "dry":
            env["DRY"] = "1"
        result = subprocess.run(["bash", str(WRAPPER), str(msg), "-", str(patch)],
                                cwd=repo, env=env, capture_output=True, text=True)
        details = result.stdout + result.stderr
        assert result.returncode == 0, details
        assert_packet_cleanup(repo, index_path_log)
        if kind == "dry":
            assert "DRY candidate " in details and git("rev-parse", "HEAD").strip() == base, details
        else:
            assert git("rev-parse", "HEAD^").strip() == base, details
            assert git("show", "HEAD:packet.txt") == "landed\nkeep\nmore\nlast\n" + new_tail, details
            assert git("show", "HEAD:peer.txt") == "after\n", details
            if kind == "conflict":
                assert tracked.read_text() == "overlapping foreign edit\nkeep\nmore\nlast\n" + new_tail, details
                # The shared writer records dirty overlaps locally. Only a
                # proven missing addition escalates to the board.
                drift = json.loads((repo / ".git/checkout-drift.jsonl").read_text())
                assert drift["commit"] == git("rev-parse", "HEAD").strip(), details
                assert (drift["path"], drift["reason"], drift["count"]) == ("packet.txt", "unproven-preimage", 1), drift
                assert board.read_text() == "# Fixture board\n", details
            else:
                last = "foreign" if kind in ("foreign", "materialized") else "last"
                assert tracked.read_text() == f"landed\nkeep\nmore\n{last}\n", details
                assert "WARNING HSTACK_COMMITTED_CHECKOUT_DRIFT" not in details, details
                assert board.read_text() == "# Fixture board\n", details
            assert peer.read_text() == "after\n", details
        print(f"PASS {kind}")


def test_missing_patch_headers():
    with tempfile.TemporaryDirectory(prefix="p03-writer-header-") as temp:
        repo = Path(temp)
        env = {**os.environ, "P03_GATE_CACHE": str(repo / "cache")}
        env.pop("P03_CP_FROZEN", None)

        def git(*args):
            return subprocess.check_output(["git", *args], cwd=repo, env=env, text=True)

        git("init", "-qb", "main")
        git("config", "user.name", "Fixture")
        git("config", "user.email", "fixture@example.invalid")
        tracked = repo / "packet.txt"
        tracked.write_text("before\n")
        git("add", "packet.txt")
        git("commit", "-qm", "base")
        base = git("rev-parse", "HEAD")
        (repo / "message").write_text("fix: headerless patch fixture\n")
        patch = repo / "plain.patch"
        patch.write_text("--- a/packet.txt\n+++ b/packet.txt\n@@ -1 +1 @@\n-before\n+after\n")
        for args, invocation_env in (
            (["plain.patch"], env),
            ([], {**env, "P03_CP_FROZEN": str(patch)}),
        ):
            result = subprocess.run(["bash", str(WRAPPER), "message", "-", *args],
                                    cwd=repo, env=invocation_env, capture_output=True, text=True)
            assert result.returncode == 1, result
            assert "patch has no `diff --git` header; generate it with `git diff`" in result.stderr, result
            assert not (repo / ".git/p03-commit-partial.lock.writers").exists(), result
            assert git("rev-parse", "HEAD") == base, result
        print("PASS headerless direct and frozen patch diagnostics")


test_missing_patch_headers()
if sys.argv[1:] == ["--patch-headers"]:
    sys.exit(0)


if len(sys.argv) > 1 and sys.argv[1] == "--replay-case":
    run_case(sys.argv[2])
    sys.exit(0)

for case in ("clean", "foreign", "materialized", "conflict", "dry"):
    run_case(case)

def test_closed_stdout_during_index_publication():
    with tempfile.TemporaryDirectory(prefix="p03-closed-writer-pipe-") as temp:
        repo = Path(temp)
        env = {**os.environ, "P03_GATE_CACHE": str(repo / "cache"), "P03_COMMIT_KICK": "touch kicked"}
        index_path_log = capture_index_paths(repo, env)

        def git(*args):
            return subprocess.check_output(["git", *args], cwd=repo, env=env, text=True)

        git("init", "-qb", "main")
        git("config", "user.name", "Fixture")
        git("config", "user.email", "fixture@example.invalid")
        tracked = repo / "packet.txt"
        tracked.write_text("base\n")
        git("add", "packet.txt")
        git("commit", "-qm", "base")
        base = git("rev-parse", "HEAD").strip()
        tracked.write_text("landed\n")
        (repo / "foreign").write_text("staged by another lane\n")
        git("add", "foreign")
        (repo / "own.patch").write_text(git("diff", "--binary", "HEAD", "--", "packet.txt"))
        (repo / "message").write_text("fix: closed stdout fixture\n")
        lock = repo / ".git/index.lock"
        lock.touch(exist_ok=False)
        details = []
        with subprocess.Popen(["bash", str(WRAPPER), "message", "-", "own.patch"], cwd=repo, env=env,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as writer:
            try:
                for line in writer.stderr:
                    details.append(line)
                    if "Waiting for shared index lock" in line:
                        break
                else:
                    raise AssertionError("wrapper did not reach index publication: " + "".join(details))
                assert git("rev-parse", "HEAD^").strip() == base
                writer.stdout.close()
            finally:
                lock.unlink()
            assert writer.wait(timeout=15) == 0, "".join(details) + writer.stderr.read()
        assert not lock.exists()
        assert git("show", ":packet.txt") == "landed\n"
        assert git("show", ":foreign") == "staged by another lane\n"
        assert (repo / "kicked").exists()
        assert_packet_cleanup(repo, index_path_log)
        print("PASS closed stdout during index publication")


test_closed_stdout_during_index_publication()

if sys.argv[1:] == ["--checkout-sync"]:
    sys.exit(0)
