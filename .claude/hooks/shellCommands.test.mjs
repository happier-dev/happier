import assert from 'node:assert/strict';
import test from 'node:test';
import { destructiveGitCommand, shellCommands } from './shellCommands.mjs';

// Treat each command as text. The guard must never execute these fixtures.
const destructiveCases = [
    ['bash -c "git reset --hard"', 'git reset'],
    ["sh -c 'git clean -fd'", 'git clean'],
    ['bash -lc "cd repo && git reset --hard"', 'git reset'],
    ["zsh -ec 'git stash'", 'git stash'],
    ['timeout 30 git reset --hard', 'git reset'],
    ['nohup git clean -fdx', 'git clean'],
    ['nice -n 5 git reset --hard', 'git reset'],
    ['sudo -u nobody -- git reset --hard', 'git reset'],
    ['exec git reset --hard', 'git reset'],
    ['xargs -n 1 git checkout -- < files.txt', 'git checkout'],
    [`timeout --signal=TERM 30 env FOO=1 bash -lc 'nice -n 5 git restore .'`, 'git restore'],
];
for (const [index, [source, expected]] of destructiveCases.entries()) {
  test(`recognizes ${expected} in wrapped command ${index + 1}`, () => {
    assert.equal(destructiveGitCommand(shellCommands(source)), expected, source);
  });
}

test('preserves harmless wrapped commands and quoted data', () => {
  const cases = [
    'bash -lc "git status"',
    'bash script.sh "git reset --hard"',
    'bash -c "echo ok" "git reset --hard"',
    'timeout 30 env FOO=1 git stash list',
    'sudo -l git reset --hard',
    'xargs -n 1 printf "%s" git checkout',
    `bash -c 'printf "%s" "git reset --hard"'`,
  ];
  for (const source of cases) {
    assert.equal(destructiveGitCommand(shellCommands(source)), '', source);
  }
});
