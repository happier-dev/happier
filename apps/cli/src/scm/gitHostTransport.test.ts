import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { expect, it, onTestFinished, vi } from 'vitest';

import {
    createBareGitRemoteFixture,
    createLocalScmRepositoryFixture,
    runScmExecutable,
} from '@/testkit/scm/scmBackendContractFixtures';
import { runWithScmCommandOperation } from './commandOperation';
import { runScmCommand, ScmExecutionRefusedError } from './runtime';

it('pushes with nonbreaking spaces in branch and tracking references', async () => {
    const repo = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-git-refs-' });
    const remote = createBareGitRemoteFixture('happier-git-refs-remote-');
    onTestFinished(async () => {
        await rm(repo.rootPath, { recursive: true, force: true });
        await rm(remote.remotePath, { recursive: true, force: true });
    });
    const git = (...args: string[]) => runScmExecutable(repo.rootPath, 'git', args);
    const branch = 'topic\u00a0';
    git('branch', 'other\u00a0topic');
    git('branch', branch);
    git('symbolic-ref', 'HEAD', `refs/heads/${branch}`);
    git('remote', 'add', 'origin', remote.remotePath);

    const mainPush = await runScmCommand({ bin: 'git', cwd: repo.rootPath, args: ['push', 'origin', repo.branchName] });
    expect(mainPush, mainPush.stderr).toMatchObject({ success: true });
    const topicPush = await runScmCommand({ bin: 'git', cwd: repo.rootPath, args: ['push', '-u', 'origin', 'HEAD'] });
    expect(topicPush, topicPush.stderr).toMatchObject({ success: true });
    expect(git('config', '--get-regexp', '^branch\\..*\\.remote$')).toContain(`branch.${branch}.remote origin`);
    expect(git('rev-parse', '--verify', `refs/remotes/origin/${branch}`)).toBe(repo.headCommit);
    expect(runScmExecutable(remote.remotePath, 'git', ['rev-parse', '--verify', `refs/heads/${branch}`])).toBe(repo.headCommit);
});

it('pushes to the address its own command rewrites the remote to', async () => {
    const repo = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-git-rewrite-' });
    const remote = createBareGitRemoteFixture('happier-git-rewrite-remote-');
    onTestFinished(async () => {
        await rm(repo.rootPath, { recursive: true, force: true });
        await rm(remote.remotePath, { recursive: true, force: true });
    });
    const address = 'https://shop.invalid/letters.git';
    runScmExecutable(repo.rootPath, 'git', ['remote', 'add', 'origin', address]);

    const push = await runScmCommand({ bin: 'git', cwd: repo.rootPath,
        args: ['-c', `url.${pathToFileURL(remote.remotePath).href}.insteadOf=${address}`, 'push', 'origin', repo.branchName] });
    expect(push, push.stderr).toMatchObject({ success: true });
    expect(runScmExecutable(remote.remotePath, 'git', ['rev-parse', '--verify', `refs/heads/${repo.branchName}`])).toBe(repo.headCommit);
    expect(runScmExecutable(repo.rootPath, 'git', ['rev-parse', '--verify', `refs/remotes/origin/${repo.branchName}`])).toBe(repo.headCommit);
});

it('says that a push never started when this computer has no place for its private view', async () => {
    const repo = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-git-unstarted-' });
    const remote = createBareGitRemoteFixture('happier-git-unstarted-remote-');
    onTestFinished(async () => {
        vi.unstubAllEnvs();
        await rm(repo.rootPath, { recursive: true, force: true });
        await rm(remote.remotePath, { recursive: true, force: true });
    });
    runScmExecutable(repo.rootPath, 'git', ['remote', 'add', 'origin', remote.remotePath]);
    // A file where the temporary folder should be: the view can't be created, whoever runs the test.
    for (const name of ['TMPDIR', 'TMP', 'TEMP']) vi.stubEnv(name, join(repo.rootPath, '.git', 'HEAD'));

    await expect(runWithScmCommandOperation(undefined, () => runScmCommand({
        bin: 'git', cwd: repo.rootPath, args: ['push', 'origin', repo.branchName],
    }))).rejects.toBeInstanceOf(ScmExecutionRefusedError);
    expect(runScmExecutable(remote.remotePath, 'git', ['for-each-ref'])).toBe('');
});
