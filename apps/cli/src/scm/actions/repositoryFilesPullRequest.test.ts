import { SCM_PULL_REQUEST_OPEN_FOR_FILES_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ScmRepositoryFilesPullRequestActionResultV1Schema } from '@happier-dev/protocol/scm/repositoryFilesPullRequest';
import { describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createLocalScmRepositoryFixture, runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { createScmBackendRegistry } from '@/scm/registry';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createGitScmBackendRuntimeRegistration } from '../../../../../packages/plugins/scm-git/src/backend';
import { createScmHostingProviderRuntimeServicesForTest } from '../../../../../packages/plugins/scm-git/src/testkit/scmRuntime.test-support';
import { commitGuardedFileReplace } from '@/rpc/handlers/fileSystem/commitGuardedFileReplace';
import { executeScmActionOperation } from './executeScmActionOperation';
import { prepareRepositoryFilesPullRequest, openRepositoryFilesPullRequest } from './repositoryFilesPullRequest';
import { createAdmittedCheckoutRepositoryFiles } from '@/deployments/admittedCheckoutRepositoryFiles';
import { createDeploymentGitRegistry } from '@/deployments/targets/ownServer/exactCommitRelease.testkit';
import { createGithubForgeHttpFixture } from '@/testkit/scm/githubForgeHttp';
import { createLocalGitForgeHostConfig, createLocalGitForgeTransport } from '@/testkit/scm/localGitForgeTransport';
import { createBareGitRemoteFixture } from '@/testkit/scm/scmBackendContractFixtures';
import { logger } from '@/ui/logger';
import type { RpcHandler, RpcHandlerRegistrar } from '@/api/rpc/types';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { repositoryFilesPullRequestGitIdentity, repositoryFilesPullRequestProposal } from '../../../../../packages/protocol/src/scm/repositoryFilesPullRequest.testkit';

it('opens the pull request from the App wire request through the registered SCM handler', async () => {
  const git = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'app-files-pr-' });
  const remote = createBareGitRemoteFixture('app-files-pr-remote-');
  const url = 'https://github.com/acme/ledger.git';
  const forge = createGithubForgeHttpFixture({ nameWithOwner: 'acme/ledger', cloneUrl: url });
  const hostConfig = await createLocalGitForgeHostConfig({ url, remotePath: remote.remotePath });
  vi.stubEnv('GIT_CONFIG_GLOBAL', hostConfig.path);
  const registry = createDeploymentGitRegistry({ resolveScmHostingProviderRegistry: async () => forge.hosting },
    createLocalGitForgeTransport({ url, remotePath: remote.remotePath }));
  try {
    runScmExecutable(git.rootPath, 'git', ['remote', 'add', 'origin', url]);
    runScmExecutable(git.rootPath, 'git', ['push', remote.remotePath, `${git.branchName}:${git.branchName}`]);
    runScmExecutable(git.rootPath, 'git', ['symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${git.branchName}`]);
    // Keep Git's repository-specified author precedence out of this requester-identity case.
    runScmExecutable(git.rootPath, 'git', ['config', '--local', '--unset', 'user.name']);
    runScmExecutable(git.rootPath, 'git', ['config', '--local', '--unset', 'user.email']);
    const handlers = new Map<string, RpcHandler>();
    const registrar: RpcHandlerRegistrar = { registerHandler(method, handler) { handlers.set(method, handler); } };
    const { registerScmHandlers } = await import('@/rpc/handlers/scm');
    registerScmHandlers(registrar, git.rootPath, { registry });
    const handle = handlers.get(RPC_METHODS.SCM_PULL_REQUEST_OPEN_FOR_FILES)!;
    const result = await handle({
      ...repositoryFilesPullRequestProposal, cwd: git.rootPath, baseCommit: git.headCommit, baseBranch: git.branchName,
      gitIdentity: repositoryFilesPullRequestGitIdentity, outcomeVersion: 1,
    });
    expect(result).toMatchObject({ kind: 'pullRequest', branchName: repositoryFilesPullRequestProposal.branchName });
    const ref = `refs/heads/${repositoryFilesPullRequestProposal.branchName}`;
    expect(runScmExecutable(remote.remotePath, 'git', ['log', '-1', '--format=%an <%ae>', ref]))
      .toBe(`${repositoryFilesPullRequestGitIdentity.name} <${repositoryFilesPullRequestGitIdentity.email}>`);
    const file = repositoryFilesPullRequestProposal.files[0]!;
    expect(runScmExecutable(remote.remotePath, 'git', ['show', `${ref}:${file.path}`])).toBe(file.content.trimEnd());
    expect(runScmExecutable(git.rootPath, 'git', ['rev-parse', 'HEAD'])).toBe(git.headCommit);
  } finally {
    vi.unstubAllEnvs();
    await hostConfig.cleanup();
    await rm(git.rootPath, { recursive: true, force: true });
    await rm(remote.remotePath, { recursive: true, force: true });
  }
});

it.each(['fresh', 'retry', 'edited'] as const)('publishes checkout-normalized files from an owned worktree (%s)', async mode => {
  const git = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'definition-pr-crlf-' });
  const remote = createBareGitRemoteFixture('definition-pr-crlf-remote-');
  const url = 'https://github.com/octocat/Hello-World.git';
  const forge = createGithubForgeHttpFixture({ nameWithOwner: 'octocat/Hello-World', cloneUrl: url });
  const hostConfig = await createLocalGitForgeHostConfig({ url, remotePath: remote.remotePath });
  vi.stubEnv('GIT_CONFIG_GLOBAL', hostConfig.path);
  const registry = createDeploymentGitRegistry({ resolveScmHostingProviderRegistry: async () => forge.hosting },
    createLocalGitForgeTransport({ url, remotePath: remote.remotePath }));
  let ownedWorktree: string | undefined;
  try {
    await writeFile(join(git.rootPath, '.gitattributes'), 'tracked.txt text eol=crlf\n');
    await writeFile(join(git.rootPath, git.trackedPath), 'old\n');
    runScmExecutable(git.rootPath, 'git', ['add', '.gitattributes', git.trackedPath]);
    runScmExecutable(git.rootPath, 'git', ['commit', '-m', 'Normalize checkout line endings']);
    const baseCommit = runScmExecutable(git.rootPath, 'git', ['rev-parse', 'HEAD']);
    runScmExecutable(git.rootPath, 'git', ['remote', 'add', 'origin', url]);
    runScmExecutable(git.rootPath, 'git', ['push', remote.remotePath, `${git.branchName}:${git.branchName}`]);
    runScmExecutable(git.rootPath, 'git', ['symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${git.branchName}`]);
    const host = createAdmittedCheckoutRepositoryFiles({ root: git.rootPath, context: {}, registry });
    const review = await prepareRepositoryFilesPullRequest({ cwd: git.rootPath, baseCommit,
      baseBranch: git.branchName, branchName: 'happier/export-crlf', title: 'Export definition',
      files: [{ path: git.trackedPath, content: 'updated\n' }, { path: 'added.conf', content: 'new\n' }] }, host);
    expect(review.files[0]?.before).toBe('old\n');
    let result;
    if (mode === 'fresh') {
      result = await openRepositoryFilesPullRequest(review, host);
    } else {
      const partial = await openRepositoryFilesPullRequest(review, {
        ...host,
        writeFile: input => input.path === git.trackedPath
          ? Promise.resolve({ success: false, errorCode: 'file_replace_failed', error: 'Injected filesystem refusal' })
          : host.writeFile(input),
      });
      if (partial.kind !== 'partial') throw new Error('Expected the injected write refusal');
      ownedWorktree = partial.worktree?.path;
      expect(partial).toMatchObject({ stage: 'write', errorCode: 'file_replace_failed', writtenPaths: ['added.conf'] });
      expect(await readFile(join(ownedWorktree!, git.trackedPath), 'utf8')).toBe('old\r\n');
      if (mode === 'edited') await writeFile(join(ownedWorktree!, git.trackedPath), 'personal edit\r\n');
      result = await openRepositoryFilesPullRequest(review, host, partial);
    }
    if (result.kind === 'partial') ownedWorktree ??= result.worktree?.path;
    if (mode === 'edited') {
      expect(result).toMatchObject({ kind: 'partial', stage: 'write', errorCode: 'FILE_CHANGED', worktree: { path: ownedWorktree } });
      expect(await readFile(join(ownedWorktree!, git.trackedPath), 'utf8')).toBe('personal edit\r\n');
      return;
    }
    if (result.kind !== 'pullRequest') throw new Error(`Expected the published pull request, got ${result.stage}: ${result.errorCode}`);
    expect(result).toMatchObject({ pullRequest: { number: 4, title: review.title } });
    expect(runScmExecutable(remote.remotePath, 'git', ['rev-parse', `refs/heads/${result.branchName}`])).toBe(result.headCommit);
    expect(runScmExecutable(remote.remotePath, 'git', ['show', `${result.headCommit}:${git.trackedPath}`])).toBe('updated');
  } finally {
    vi.unstubAllEnvs();
    await hostConfig.cleanup();
    if (ownedWorktree) await rm(ownedWorktree, { recursive: true, force: true });
    await rm(git.rootPath, { recursive: true, force: true });
    await rm(remote.remotePath, { recursive: true, force: true });
  }
});

it.each(['deployment', 'action'] as const)('retains a typed HTTPS push refusal after committing the reviewed files (%s)', async mode => {
  const git = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'definition-pr-denied-' });
  const remote = createBareGitRemoteFixture('definition-pr-denied-remote-');
  const url = 'https://github.com/octocat/Hello-World.git';
  const forge = createGithubForgeHttpFixture({ nameWithOwner: 'octocat/Hello-World', cloneUrl: url });
  let deniedRequests = 0;
  // Native credential custody launches Git outside the injected workspace runner.
  // Redirect that OS transport too, to a real local HTTP denial boundary.
  const server = createServer((_request, response) => {
    deniedRequests += 1;
    response.writeHead(403); response.end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing HTTP boundary address');
  const hostConfig = await createLocalGitForgeHostConfig({ url, remotePath: `http://127.0.0.1:${address.port}/repo.git` });
  vi.stubEnv('GIT_CONFIG_GLOBAL', hostConfig.path);
  const transport = createLocalGitForgeTransport({ url, remotePath: remote.remotePath });
  const registry = createDeploymentGitRegistry({ resolveScmHostingProviderRegistry: async () => forge.hosting }, transport);
  try {
    runScmExecutable(git.rootPath, 'git', ['remote', 'add', 'origin', url]);
    runScmExecutable(git.rootPath, 'git', ['push', remote.remotePath, `${git.branchName}:${git.branchName}`]);
    runScmExecutable(git.rootPath, 'git', ['symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${git.branchName}`]);
    const request = { cwd: git.rootPath, baseCommit: git.headCommit, baseBranch: git.branchName,
      branchName: 'happier/move-denied', title: 'Move definition',
      files: [{ path: git.trackedPath, content: 'services: {app: {image: nginx}}\n' }] };
    const runAction = async (input: unknown) => ScmRepositoryFilesPullRequestActionResultV1Schema.parse(
      await executeScmActionOperation({ actionId: SCM_PULL_REQUEST_OPEN_FOR_FILES_ACTION_ID_V1, input, registry, workingDirectory: git.rootPath }));
    const host = createAdmittedCheckoutRepositoryFiles({ root: git.rootPath, context: {}, registry });
    const result = mode === 'action'
      ? await runAction(request)
      : await openRepositoryFilesPullRequest(await prepareRepositoryFilesPullRequest(request, host), host);
    expect(deniedRequests).toBeGreaterThan(0);
    expect(result).toMatchObject({ kind: 'partial', stage: 'pullRequest', errorCode: 'REMOTE_AUTH_REQUIRED',
      headCommit: expect.stringMatching(/^[a-f0-9]{40,64}$/) });
    if (mode === 'action' && 'kind' in result && result.kind === 'partial') {
      const resumed = await runAction({ ...request, continuation: result });
      expect(resumed).toMatchObject({ kind: 'partial', stage: 'pullRequest', errorCode: 'REMOTE_AUTH_REQUIRED',
        headCommit: result.headCommit, worktree: result.worktree });
    }
    expect(runScmExecutable(git.rootPath, 'git', ['rev-parse', 'HEAD'])).toBe(git.headCommit);
    expect(runScmExecutable(remote.remotePath, 'git', ['for-each-ref', '--format=%(refname)', 'refs/heads/happier/'])).toBe('');
  } finally {
    vi.unstubAllEnvs();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await hostConfig.cleanup();
    await rm(git.rootPath, { recursive: true, force: true });
    await rm(remote.remotePath, { recursive: true, force: true });
  }
});

describe('repository definition pull request composition', () => {
  it.each([false, true])('commits the exact reviewed files and removals on its own worktree (remove=%s)', async remove => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'definition-pr-' });
    const registration = createGitScmBackendRuntimeRegistration();
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({ definition: { id: 'git', kind: 'git' },
      qualifiedId: 'happier.scm.backend.git/git', executableDefinition: registration.runtime!, registration,
      hostingProviderRuntimeServices: createScmHostingProviderRuntimeServicesForTest() })]);
    const tracked = await readFile(join(fixture.rootPath, fixture.trackedPath), 'utf8');
    if (remove) {
      await writeFile(join(fixture.rootPath, 'obsolete.conf'), 'old setting');
      runScmExecutable(fixture.rootPath, 'git', ['add', 'obsolete.conf']);
      runScmExecutable(fixture.rootPath, 'git', ['commit', '-m', 'Original public file']);
    }
    const baseCommit = runScmExecutable(fixture.rootPath, 'git', ['rev-parse', 'HEAD']);
    // The missing Forge is a real external capability failure. Native work up to
    // that boundary must be recoverable without changing the person's checkout.
    const host = {
      executeScm: (actionId: Parameters<typeof executeScmActionOperation>[0]['actionId'], input: unknown) =>
        executeScmActionOperation({ actionId, input, registry, workingDirectory: fixture.rootPath }),
      writeFile: (input: { rootPath: string; path: string; content: string; expectedHash?: string | null | undefined }) =>
        commitGuardedFileReplace({ destPath: join(input.rootPath, input.path), expectation: input.expectedHash,
          source: { kind: 'bytes', bytes: Buffer.from(input.content, 'base64') } }),
      deleteFile: async (input: { rootPath: string; path: string; recursive: false }) => {
        await rm(join(input.rootPath, input.path));
        return { success: true as const };
      },
    };
    let ownedWorktree: string | undefined;
    try {
      const review = await prepareRepositoryFilesPullRequest({ cwd: fixture.rootPath, baseCommit,
        baseBranch: fixture.branchName, branchName: 'definition-export', title: 'Export definition',
        files: [{ path: fixture.trackedPath, content: 'services:\n  app:\n    image: nginx\n' },
          ...(remove ? [{ path: 'obsolete.conf', content: null }] : [])] }, host);
      expect(review.files[0]).toMatchObject({ before: tracked, content: 'services:\n  app:\n    image: nginx\n' });
      await writeFile(join(fixture.rootPath, 'personal.txt'), 'Uncommitted personal work');
      const result = await openRepositoryFilesPullRequest(review, host);
      expect(result.kind).toBe('partial');
      if (result.kind !== 'partial') throw new Error('The fixture has no Forge');
      ownedWorktree = result.worktree?.path;
      expect(result.stage).toBe('pullRequest');
      expect(result.errorCode).toBe('FEATURE_UNSUPPORTED');
      expect(ownedWorktree).toBeTruthy();
      expect(result.headCommit).toMatch(/^[a-f0-9]{40,64}$/);
      expect(runScmExecutable(fixture.rootPath, 'git', ['rev-parse', 'HEAD'])).toBe(baseCommit);
      expect(await readFile(join(fixture.rootPath, fixture.trackedPath), 'utf8')).toBe(tracked);
      expect(await readFile(join(fixture.rootPath, 'personal.txt'), 'utf8')).toBe('Uncommitted personal work');
      expect(runScmExecutable(fixture.rootPath, 'git', ['show', `${result.headCommit}:${fixture.trackedPath}`]))
        .toBe('services:\n  app:\n    image: nginx');
      expect(runScmExecutable(fixture.rootPath, 'git', ['diff-tree', '--no-commit-id', '--name-only', '-r', result.headCommit!]).split('\n').sort())
        .toEqual([fixture.trackedPath, ...(remove ? ['obsolete.conf'] : [])].sort());
      if (remove) {
        expect(runScmExecutable(fixture.rootPath, 'git', ['ls-tree', '--name-only', result.headCommit!, 'obsolete.conf'])).toBe('');
        expect(await readFile(join(fixture.rootPath, 'obsolete.conf'), 'utf8')).toBe('old setting');
      }
      // Retrying the existing PR step keeps the same branch/commit; no new export.
      const resumed = await openRepositoryFilesPullRequest(review, host, result);
      expect(resumed).toMatchObject({ kind: 'partial', stage: 'pullRequest', headCommit: result.headCommit,
        worktree: result.worktree });
    } finally {
      if (ownedWorktree) await rm(ownedWorktree, { recursive: true, force: true });
      await rm(fixture.rootPath, { recursive: true, force: true });
    }
  });

  it.each(['unsuccessful', 'throws'] as const)(
    'preserves opened pullRequest when scm.worktree.remove fails (%s) and logs warning',
    async mode => {
      const warnLocalFile = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
      const pullRequest = {
        provider: {
          id: 'happier.scm.forge.github/github',
          kind: 'github' as const,
          displayName: 'GitHub',
          baseUrl: 'https://github.com',
          nameWithOwner: 'owner/repo',
          urlSafety: { allowedSchemes: ['https:'] },
        },
        number: 42,
        title: 'Move definition',
        url: 'https://github.com/owner/repo/pull/42',
        headBranch: 'happier/move-1',
        baseBranch: 'main',
        state: 'open' as const,
      };
      const host = {
        async executeScm(actionId: string) {
          if (actionId === 'scm.worktree.create') {
            return { success: true, reused: false, worktreePath: '/repo/.worktrees/move-1', branchName: 'happier/move-1' };
          }
          if (actionId === 'scm.commit.create') {
            return {
              success: true,
              publication: {
                state: 'published',
                expectedHeadOid: 'a'.repeat(40),
                expectedRef: 'refs/heads/happier/move-1',
                candidateOid: 'b'.repeat(40),
                indexReconciliation: 'reconciled',
              },
            };
          }
          if (actionId === 'scm.pullRequest.openOrReuse') {
            return { success: true, pullRequest, nextAction: { kind: 'none' } };
          }
          if (actionId === 'scm.worktree.remove') {
            if (mode === 'throws') throw new Error('worktree_remove_boom');
            return { success: false, errorCode: 'COMMAND_FAILED', error: 'worktree locked' };
          }
          throw new Error(`Unexpected SCM action: ${actionId}`);
        },
        writeFile: async () => ({ success: true, hash: 'a'.repeat(64) }),
        deleteFile: async () => ({ success: true }),
      };

      try {
        const result = await openRepositoryFilesPullRequest({
          cwd: '/repo',
          baseCommit: 'a'.repeat(40),
          baseBranch: 'main',
          branchName: 'happier/move-1',
          title: 'Move definition',
          files: [{ path: 'compose.yaml', before: null, content: 'services: {}\n', expectedHash: null }],
        }, host as never);

        expect(result).toEqual({
          kind: 'pullRequest',
          pullRequest,
          headCommit: 'b'.repeat(40),
          branchName: 'happier/move-1',
        });
        expect(warnLocalFile).toHaveBeenCalledWith(
          expect.stringContaining('worktree cleanup failed'),
          expect.objectContaining({
            step: 'scm_worktree_remove',
            failureCause: expect.objectContaining({ phase: 'scm.pull_request.cleanup' }),
          }),
        );
      } finally {
        warnLocalFile.mockRestore();
      }
    },
  );
});
