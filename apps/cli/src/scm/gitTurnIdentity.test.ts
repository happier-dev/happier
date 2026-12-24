import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { expect, it, vi } from 'vitest';

import { gitTurnIdentityFile, withGitTurnIdentity, writeGitTurnIdentity } from './gitTurnIdentity';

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

it.skipIf(process.platform !== 'linux')('keeps the turn of an isolated Agent in the folder only this computer user can write, whatever lies elsewhere', async () => {
  const session = `planted-${process.pid}-${Date.now()}`;
  const toolsRoot = mkdtempSync(join(tmpdir(), 'tools-root-'));
  const victim = join(mkdtempSync(join(tmpdir(), 'victim-')), 'notes');
  writeFileSync(victim, 'keep me');
  const inside = gitTurnIdentityFile(session);
  mkdirSync(dirname(inside), { recursive: true });
  symlinkSync(victim, inside);
  vi.stubEnv('HAPPIER_MANAGED_TOOLS_ROOT', toolsRoot);
  const umask = process.umask(0o077);
  try {
    const file = gitTurnIdentityFile(session);
    expect(file.startsWith(`${toolsRoot}/`)).toBe(true);
    await writeGitTurnIdentity(session, 'own', { isolated: true });
    await writeGitTurnIdentity(session, { person: { name: 'Turn Person', email: 'turn@example.test' } }, { isolated: true });
    expect(readFileSync(file, 'utf8')).toContain('Turn Person');
    expect(statSync(file).mode & 0o777).toBe(0o644);
    expect(statSync(dirname(file)).mode & 0o777).toBe(0o711);
    await writeGitTurnIdentity(session, 'own', { isolated: true });
    expect(readFileSync(file, 'utf8')).toBe('');
    expect(readFileSync(victim, 'utf8')).toBe('keep me');
  } finally { process.umask(umask); vi.unstubAllEnvs(); }
});

it("refuses only another person's turn where separate users were set up before that folder existed", async () => {
  const session = `earlier-setup-${process.pid}-${Date.now()}`;
  await expect(writeGitTurnIdentity(session, 'own', { isolated: true })).resolves.toBeUndefined();
  await expect(writeGitTurnIdentity(session, { person: null }, { isolated: true })).rejects.toMatchObject({ code: 'agent_isolation_unavailable' });
  await expect(writeGitTurnIdentity(session, { person: null }, { isolated: false })).resolves.toBeUndefined();
});
