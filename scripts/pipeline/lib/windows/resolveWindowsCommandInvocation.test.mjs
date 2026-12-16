import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { resolveWindowsCommandOnPath, resolveWindowsCommandPath } from './resolveWindowsCommandInvocation.mjs';

// VsDevCmd puts Team Explorer (which holds a `git` folder) ahead of Git's own bin on PATH.
test('a directory named like the command is never resolved as the command', () => {
  const root = mkdtempSync(join(tmpdir(), 'win-resolve-'));
  const teamExplorer = join(root, 'Team Explorer');
  const gitBin = join(root, 'Git', 'cmd');
  mkdirSync(join(teamExplorer, 'git'), { recursive: true });
  mkdirSync(gitBin, { recursive: true });
  writeFileSync(join(gitBin, 'git.EXE'), '');
  const env = { PATH: [teamExplorer, gitBin].join(delimiter), PATHEXT: '.EXE;.CMD' };
  assert.equal(resolveWindowsCommandOnPath('git', env), join(gitBin, 'git.EXE'));
  assert.equal(resolveWindowsCommandPath(join(teamExplorer, 'git'), env), null);
});
