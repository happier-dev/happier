import { rm } from 'node:fs/promises';

import { expect, it, onTestFinished } from 'vitest';

import {
    createBareGitRemoteFixture,
    createLocalScmRepositoryFixture,
    runScmExecutable,
} from '@/testkit/scm/scmBackendContractFixtures';
import { runScmCommand } from './runtime';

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
