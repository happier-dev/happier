import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const claude = fileURLToPath(new URL('./prevent-destructive-git.sh', import.meta.url));

for (const [ingress, hook] of [
  ['root', claude],
  ['stack', fileURLToPath(new URL('../../apps/stack/.claude/hooks/prevent-destructive-git.sh', import.meta.url))],
]) {
  const cases = [
    [0, "cat <<'EOF'\ngit reset; git checkout; git stash\nEOF"],
    [0, 'cat <<-EOF\n\tgit clean -fd\n\tEOF'],
    [0, "printf '%s' 'git switch; $(git reset)'"],
    [0, 'echo "git reset"'],
    [0, "grep 'git checkout'"],
    [0, 'git log --grep="git restore"'],
    [0, 'git commit -m "mention git stash and git update-ref HEAD abc"'],
    [0, 'git checkout-index --temp file'],
    [0, 'git stash list | grep stash; git stash show'],
    [0, 'echo ok # git clean -fd'],
    [0, 'git clean -nfd'],
    [0, 'words=(git reset)'],
    [0, '[[ "git reset" =~ (git[[:space:]]reset) ]]'],
    [2, 'words=("$(git stash)")'],
    [2, 'a && git reset --hard'],
    [2, 'cd x; git checkout -- f'],
    [2, 'git -C path restore f'],
    [2, 'env X=1 git clean -fd'],
    [2, 'printf "%s" "$(git stash)"'],
    [2, 'printf "%s" `git stash`'],
    [2, "(git --git-dir '.git' -c core.foo=bar switch main)"],
    [2, "cat <<'EOF'\nordinary text\nEOF\ngit clean -fd"],
    [2, 'cat <<EOF\n$(git stash)\nEOF'],
  ];
  for (const [status, command] of cases) {
    test(`${ingress} literal Git detection (${status}): ${JSON.stringify(command)}`, () => {
      const result = spawnSync('bash', [hook], {
        input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }),
        encoding: 'utf8',
        cwd: fileURLToPath(new URL('../../', import.meta.url)),
        env: { ...process.env, ALLOW_DESTRUCTIVE_GIT: '' },
      });
      assert.ifError(result.error);
      assert.equal(result.status, status);
      assert.equal(result.stdout, '');
      if (status === 2) assert.match(result.stderr, /BLOCKED/);
    });
  }
}
