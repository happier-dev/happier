import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';

import { prepareRunToolPolicy, readToolPermissionFacts, sessionGrantCountsNow } from './immediatePolicy';

it('judges a read-only Run\'s Git reads from the Run\'s own folder when an earlier Session answer covers the shell', () => {
  const runFolder = process.cwd();
  const facts = readToolPermissionFacts({
    toolName: 'Bash',
    currentMode: 'default',
    run: prepareRunToolPolicy({ permissionMode: 'read-only', cwd: runFolder }),
    readMcpToolContext: () => null,
  });
  const counts = (input: Readonly<{ command: string; cwd?: string }>) => sessionGrantCountsNow(facts, 'Bash', input);

  expect(counts({ command: 'git status', cwd: runFolder })).toBe(true);
  expect(counts({ command: 'git status', cwd: tmpdir() })).toBe(false);
  expect(counts({ command: 'git commit -m change' })).toBe(false);
});
