import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { withGitTurnIdentity } from './gitTurnIdentity';

it("reads the turn's file from a path with a space and an apostrophe, after settings the process already has", () => {
  const directory = mkdtempSync(join(tmpdir(), "it's a turn "));
  const file = join(directory, 'turn.gitconfig');
  writeFileSync(file, '[user]\nname = Turn\n');
  const environment = withGitTurnIdentity({ GIT_CONFIG_PARAMETERS: "'user.name=Before' 'core.pager=less'" }, file);
  const read = (key: string) => execFileSync('git', ['config', key], { cwd: directory, encoding: 'utf8',
    env: { ...environment, PATH: process.env.PATH } }).trim();
  expect(read('user.name')).toBe('Turn');
  expect(read('core.pager')).toBe('less');
});

it("keeps a name the computer's shell exports for the Session person, and lets the turn's file win over it", () => {
  const directory = mkdtempSync(join(tmpdir(), 'turn-'));
  const file = join(directory, 'turn.gitconfig');
  const environment = withGitTurnIdentity({ GIT_AUTHOR_NAME: 'Shell Person', GIT_AUTHOR_EMAIL: 'shell@example.test',
    GIT_COMMITTER_NAME: 'Shell Person', GIT_COMMITTER_EMAIL: 'shell@example.test' }, file);
  const author = () => execFileSync('git', ['var', 'GIT_AUTHOR_IDENT'], { cwd: directory, encoding: 'utf8', stdio: 'pipe',
    env: { ...environment, PATH: process.env.PATH } });
  expect(author()).toContain('Shell Person <shell@example.test>');
  writeFileSync(file, '[author]\nname =\nemail =\n[user]\nname =\nemail =\nuseConfigOnly = true\n');
  expect(author).toThrow(/tell me who you are/i);
});

it('gives Git a Windows path without backslashes, which it would read as escapes', () => {
  expect(withGitTurnIdentity({}, String.raw`C:\Users\Ana Fern\.happier\tmp\turn.gitconfig`).GIT_CONFIG_PARAMETERS)
    .toBe("'include.path=C:/Users/Ana Fern/.happier/tmp/turn.gitconfig'");
});
