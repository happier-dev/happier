import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));
const settings = JSON.parse(readFileSync(new URL('../../.claude/settings.json', import.meta.url), 'utf8'));

function preToolUse(toolName, input) {
  return (settings.hooks?.PreToolUse ?? [])
    .filter(({ matcher }) => !matcher || matcher === '*' || new RegExp(`^(?:${matcher})$`).test(toolName))
    .flatMap(({ hooks }) => hooks)
    .map(({ command }) => {
      const result = spawnSync('bash', ['-c', command], {
        cwd: root,
        input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: toolName, tool_input: input }),
        encoding: 'utf8',
        env: {
          ...process.env,
          CLAUDE_PROJECT_DIR: root,
          ALLOW_DESTRUCTIVE_GIT: '0',
          HAPPIER_DEPENDENCY_APPLIER: '0',
        },
      });
      assert.ifError(result.error);
      assert.ok([0, 2].includes(result.status), result.stderr);
      return result;
    });
}

test('the configured Bash hook allows Git inspection', () => {
  const results = preToolUse('Bash', { command: 'git status' });
  assert.ok(results.length > 0, 'No PreToolUse hook matched Bash');
  assert.ok(results.every(({ status }) => status === 0));
});

for (const command of [
  'git reset --hard',
  'git restore -- tracked.txt',
  'git checkout -- tracked.txt',
  'git switch main',
  'git stash',
  'git clean -fd',
]) {
  test(`the configured Bash hook blocks ${command}`, () => {
    const refusal = preToolUse('Bash', { command }).find(({ status }) => status === 2);
    assert.ok(refusal?.stderr, 'Expected a blocking exit and a reason on stderr');
  });
}

test('the configured Edit hook protects shared dependency patches', () => {
  const refusal = preToolUse('Edit', { file_path: 'patches/fixture.patch' }).find(({ status }) => status === 2);
  assert.match(refusal?.stderr ?? '', /dependency patch/);
});
