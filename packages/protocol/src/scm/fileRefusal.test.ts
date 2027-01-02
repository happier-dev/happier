import { expect, it } from 'vitest';
import { isScmFileRefusalCode, readScmFileRefusal } from './index.js';

it.each([
  ["EACCES: permission denied, mkdir '/work/ledger/.worktrees'", 'EACCES'],
  ["EPERM: operation not permitted, open 'C:\\\\work\\\\sale.md'", 'EPERM'],
  ["EROFS: read-only file system, mkdir '/work/ledger/.worktrees'", 'EROFS'],
  ["error: unable to create file sale.md: Permission denied\nfatal: could not reset", 'EACCES'],
  ["fatal: could not create work tree dir 'ledger': Permission denied", 'EACCES'],
] as const)('names the computer\'s refusal to write: %s', (diagnostic, code) => {
  expect(readScmFileRefusal(diagnostic)).toBe(code);
  expect(isScmFileRefusalCode(code)).toBe(true);
});

it.each([
  'git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.',
  "fatal: Unable to create '/work/ledger/.git/index.lock': File exists.",
  'ENOSPC: no space left on device, write',
  'remote: Permission to acme/ledger.git denied to somebody.',
  '',
])('leaves another failure what it is: %s', diagnostic => {
  expect(readScmFileRefusal(diagnostic)).toBeUndefined();
});
