import { describe, expect, it, vi } from 'vitest';

import { resolveGitIdentity, resolveGitIdentityProcessEnvironment } from './gitIdentity';

describe('resolveGitIdentityProcessEnvironment', () => {
  it('returns an empty process environment without spawning git for custodian launches with no person override', async () => {
    const run = vi.fn(async () => ({
      success: true,
      stdout: 'Host Person <host@example.test> 1700000000 +0000\n',
      stderr: '',
      exitCode: 0,
    }));

    const env = await resolveGitIdentityProcessEnvironment({
      isCustodian: true,
      person: null,
      cwd: '/tmp/workspace',
      run,
    });

    expect(env).toEqual({});
    expect(run).not.toHaveBeenCalled();
  });

  it('matches resolveGitIdentity processEnvironment for custodian person overrides and guest launches', async () => {
    const makeRun = (stdout: string) =>
      vi.fn(async () => ({ success: true, stdout, stderr: '', exitCode: 0 }));

    // Custodian with person override, no repository identity -> person env applied
    const run1a = makeRun('');
    const run1b = makeRun('');
    const env1 = await resolveGitIdentityProcessEnvironment({
      isCustodian: true,
      person: { name: 'Ada', email: 'ada@example.test' },
      cwd: '/tmp/workspace',
      run: run1a,
    });
    const full1 = await resolveGitIdentity({
      isCustodian: true,
      person: { name: 'Ada', email: 'ada@example.test' },
      cwd: '/tmp/workspace',
      run: run1b,
    });
    expect(env1).toEqual(full1.processEnvironment);
    expect(env1).toEqual({
      GIT_AUTHOR_NAME: 'Ada',
      GIT_AUTHOR_EMAIL: 'ada@example.test',
      GIT_COMMITTER_NAME: 'Ada',
      GIT_COMMITTER_EMAIL: 'ada@example.test',
    });
    expect(run1a).toHaveBeenCalledTimes(1);

    // Guest with no person override, no repository identity -> empty-string override blocks machine fallback
    const run2 = makeRun('');
    const env2 = await resolveGitIdentityProcessEnvironment({
      isCustodian: false,
      person: null,
      cwd: '/tmp/workspace',
      run: run2,
    });
    expect(env2).toEqual({
      GIT_AUTHOR_NAME: '',
      GIT_AUTHOR_EMAIL: '',
      GIT_COMMITTER_NAME: '',
      GIT_COMMITTER_EMAIL: '',
    });
    expect(run2).toHaveBeenCalledTimes(1);
  });
});
