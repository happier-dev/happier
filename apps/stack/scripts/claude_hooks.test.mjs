import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const packageRoot = dirname(scriptsDir);
const repoRoot = resolve(packageRoot, '../..');

function runHook(scriptPath, command, env = {}) {
  return spawnSync('bash', [scriptPath], {
    input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }),
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

const hookScripts = [
  ['repo root hook', join(repoRoot, '.claude/hooks/prevent-destructive-git.sh')],
  ['stack hook', join(packageRoot, '.claude/hooks/prevent-destructive-git.sh')],
];

for (const [label, scriptPath] of hookScripts) {
  test(`${label}: destructive-git guard blocks destructive git commands`, () => {
    const result = runHook(scriptPath, 'git reset --hard HEAD');

    assert.equal(result.status, 2);
    assert.match(result.stderr, /destructive git command/i);
    assert.match(result.stderr, /git reset/);
  });

  test(`${label}: destructive-git guard blocks branch checkout commands`, () => {
    const result = runHook(scriptPath, 'git checkout main');

    assert.equal(result.status, 2);
    assert.match(result.stderr, /git checkout/);
  });

  test(`${label}: destructive-git guard allows safe git inspection commands`, () => {
    const result = runHook(scriptPath, 'git status --porcelain');

    assert.equal(result.status, 0);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
  });

  test(`${label}: destructive-git guard ignores non-Bash tools`, () => {
    const result = spawnSync('bash', [scriptPath], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: 'git reset' } }),
      encoding: 'utf8',
    });

    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
  });

  test(`${label}: destructive-git guard honors explicit override env`, () => {
    const result = runHook(scriptPath, 'git clean -xfd', { ALLOW_DESTRUCTIVE_GIT: '1' });

    assert.equal(result.status, 0);
    assert.equal(result.stdout, '');
  });
}
