import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const codexHook = fileURLToPath(new URL('../../../.codex/hooks/prevent-destructive-git.mjs', import.meta.url));
const patch = (operation, target, content = '+replacement') =>
  `*** Begin Patch\n*** ${operation} File: ${target}\n${content}\n*** End Patch`;

test('Codex rejects Add File over materialized tracked files using the target worktree', (t) => {
  const fixture = mkdtempSync(join(tmpdir(), 'happier-add-file-guard-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const primary = join(fixture, 'primary');
  const lane = join(fixture, 'lane');
  const relative = 'source with spaces.txt';
  const git = (...args) => execFileSync('git', args, { cwd: primary, stdio: 'pipe' });
  mkdirSync(join(primary, 'nested'), { recursive: true });
  git('init', '-q');
  for (const name of [relative, 'removed.txt']) writeFileSync(join(primary, name), 'current\n');
  git('add', '--', relative, 'removed.txt');
  git('-c', 'user.name=Hook Fixture', '-c', 'user.email=hook-fixture@example.invalid', 'commit', '-qm', 'Fixture');
  git('worktree', 'add', '--quiet', '--detach', lane);
  rmSync(join(primary, 'removed.txt'));
  writeFileSync(join(primary, 'untracked.txt'), 'scratch\n');

  function run(command, cwd, toolCwd) {
    const result = spawnSync(process.execPath, [codexHook], {
      cwd: fixture,
      input: JSON.stringify({ cwd, tool_name: 'apply_patch', tool_input: { command, cwd: toolCwd } }),
      encoding: 'utf8',
    });
    assert.ifError(result.error);
    return result;
  }

  for (const [command, cwd, toolCwd] of [
    [patch('Add', relative), primary],
    [patch('Add', relative).replace(`*** Add File: ${relative}`, ` *** Add File: ${relative}  `), primary],
    [patch('Add', `../${relative}`), fixture, join(primary, 'nested')],
    [patch('Add', relative), lane],
    [patch('Add', join(primary, relative)), lane],
  ]) {
    const result = run(command, cwd, toolCwd);
    assert.equal(result.status, 2, command);
    assert.match(result.stderr, /Add File.*tracked.*Update File/);
  }

  for (const command of [
    patch('Update', relative, '@@\n-current\n+edited'),
    patch('Update', 'untracked.txt', `@@\n *** Add File: ${relative}\n+edited`),
    patch('Add', 'new.txt'),
    patch('Add', 'removed.txt'),
    patch('Add', 'untracked.txt'),
    patch('Add', 'literal.txt', `+*** Add File: ${relative}`),
  ]) assert.equal(run(command, primary).status, 0, command);
});
