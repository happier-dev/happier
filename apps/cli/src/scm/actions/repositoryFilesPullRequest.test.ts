import { createHash } from 'node:crypto';
import { SCM_COMMIT_CREATE_FOR_FILES_ACTION_ID_V1, SCM_PULL_REQUEST_OPEN_FOR_FILES_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ScmRepositoryFilesCurrentBranchResultV1Schema, ScmRepositoryFilesPullRequestActionResultV1Schema, ScmRepositoryFilesPullRequestPartialV1Schema, ScmRepositoryFilesPullRequestResultV1Schema } from '@happier-dev/protocol/scm/repositoryFilesPullRequest';
import { describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { chmod, mkdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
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
import { registerScmHandlers } from '@/rpc/handlers/scm';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import type { RpcHandler, RpcHandlerRegistrar } from '@/api/rpc/types';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { projectSettledApprovalExecution } from '../../../../../packages/protocol/src/actions/executor/approvalResults';
import { readApprovalExecutionFailure } from '../../../../../packages/protocol/src/approvals/approvalExecutionFailure';
import { ApprovalRequestV2Schema, StoredApprovalRequestSchema } from '../../../../../packages/protocol/src/approvals/approvalRequestV1';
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

// The superuser may write everywhere, so nothing would be refused for it.
it.skipIf(process.platform === 'win32' || process.getuid?.() === 0).each(['commit', 'pull request'] as const)(
  'says by its system code that a read-only project folder can’t be written (%s)', async way => {
    const git = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'map-read-only-' });
    const run = (...args: string[]) => runScmExecutable(git.rootPath, 'git', args);
    const folder = join(git.rootPath, '.happier/app');
    const before = 'What was saved\n';
    try {
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, 'sale.md'), before);
      run('add', '.happier/app/sale.md');
      run('commit', '-m', 'Describe the app');
      const baseCommit = run('rev-parse', 'HEAD');
      await chmod(folder, 0o555);
      await chmod(git.rootPath, 0o555);
      const file = { path: '.happier/app/sale.md', content: 'What was typed\n' };
      const request = { cwd: git.rootPath, baseCommit, baseBranch: git.branchName, title: 'Describe the app' };
      const input = way === 'commit'
        ? { ...request, files: [{ ...file, expectedHash: createHash('sha256').update(before).digest('hex') }] }
        : { ...request, branchName: 'app-map', files: [file] };
      const result = ScmRepositoryFilesPullRequestPartialV1Schema.parse(await executeScmActionOperation({
        actionId: way === 'commit' ? SCM_COMMIT_CREATE_FOR_FILES_ACTION_ID_V1 : SCM_PULL_REQUEST_OPEN_FOR_FILES_ACTION_ID_V1,
        input, registry: createDeploymentGitRegistry(), workingDirectory: git.rootPath,
      }));
      expect(result.errorCode).toBe('EACCES');
      expect(result.writtenPaths ?? []).toEqual([]);
      expect(result.headCommit).toBeUndefined();
      expect(await readFile(join(folder, 'sale.md'), 'utf8')).toBe(before);
      expect(run('rev-parse', 'HEAD')).toBe(baseCommit);
    } finally {
      await chmod(git.rootPath, 0o755);
      await chmod(folder, 0o755);
      await rm(git.rootPath, { recursive: true, force: true });
    }
  },
);

const coverPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgAB48ohvAAAAABJRU5ErkJggg==';

it.each(['fresh', 'retry', 'edited', 'approved hook retry', 'unchanged'] as const)('publishes checkout-normalized files from an owned worktree (%s)', async mode => {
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
    const request = { cwd: git.rootPath, baseCommit,
      baseBranch: git.branchName, branchName: 'happier/export-crlf', title: 'Export definition',
      files: mode === 'unchanged' ? [{ path: git.trackedPath, content: 'old\n' }]
        : [{ path: git.trackedPath, content: 'updated\n' }, { path: 'added.conf', content: 'new\n' }] };
    const review = await prepareRepositoryFilesPullRequest(request, host);
    expect(review.files[0]?.before).toBe('old\n');
    let result;
    if (mode === 'fresh' || mode === 'unchanged') {
      result = await openRepositoryFilesPullRequest(review, host);
    } else if (mode === 'approved hook retry') {
      const hook = join(git.rootPath, '.git/hooks/pre-commit');
      await writeFile(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
      const actionId = SCM_PULL_REQUEST_OPEN_FOR_FILES_ACTION_ID_V1;
      const approval = ApprovalRequestV2Schema.parse({
        v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'cli' }, requestedSurface: 'cli',
        actionId, actionArgs: request, summary: 'Export definition',
        executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
          serverId: 'home', accountId: 'account', machineId: 'machine', actionId, requestId: 'request' },
      });
      const partial = ScmRepositoryFilesPullRequestPartialV1Schema.parse(
        await executeScmActionOperation({ actionId, input: approval.actionArgs, registry, workingDirectory: git.rootPath }),
      );
      ownedWorktree = partial.worktree?.path;
      expect(partial).toMatchObject({ stage: 'commit', errorCode: 'COMMIT_HOOK_FAILED' });
      expect(runScmExecutable(ownedWorktree!, 'git', ['rev-parse', 'HEAD'])).toBe(baseCommit);
      const settled = projectSettledApprovalExecution({ request: approval, actionId, exec: { ok: true, result: partial },
        dispatchEffectAttempted: true, executedAtMs: 3 });
      const stored = StoredApprovalRequestSchema.parse(JSON.parse(JSON.stringify({
        ...settled.request, decision: { kind: 'approve', decidedAtMs: 2 },
      })));
      expect(stored.status).toBe('failed');
      const failure = readApprovalExecutionFailure(stored);
      expect(failure).toMatchObject({ ok: false, errorCode: 'COMMIT_HOOK_FAILED',
        details: { writtenPaths: expect.arrayContaining([git.trackedPath, 'added.conf']) } });
      await writeFile(hook, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const resumed = await executeScmActionOperation({ actionId,
        input: { ...request, continuation: failure?.details }, registry, workingDirectory: git.rootPath });
      expect(resumed).toMatchObject({ kind: 'pullRequest', branchName: request.branchName });
      expect(settled.exec).toMatchObject({ ok: false, details: { worktree: partial.worktree } });
      result = ScmRepositoryFilesPullRequestResultV1Schema.parse(resumed);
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
    if (mode === 'unchanged') {
      expect(result).toMatchObject({ kind: 'partial', stage: 'commit', errorCode: 'COMMIT_REQUIRED' });
      expect(runScmExecutable(ownedWorktree!, 'git', ['rev-parse', 'HEAD'])).toBe(baseCommit);
      return;
    }
    if (mode === 'edited') {
      expect(result).toMatchObject({ kind: 'partial', stage: 'write', errorCode: 'FILE_CHANGED', worktree: { path: ownedWorktree } });
      expect(await readFile(join(ownedWorktree!, git.trackedPath), 'utf8')).toBe('personal edit\r\n');
      return;
    }
    if (result.kind !== 'pullRequest') throw new Error(`Expected the published pull request, got ${result.stage}: ${result.errorCode}`);
    expect(result).toMatchObject({ pullRequest: { number: 4, title: review.title } });
    expect(runScmExecutable(remote.remotePath, 'git', ['rev-parse', `refs/heads/${result.branchName}`])).toBe(result.headCommit);
    expect(runScmExecutable(remote.remotePath, 'git', ['show', `${result.headCommit}:${git.trackedPath}`])).toBe('updated');
    expect(runScmExecutable(remote.remotePath, 'git', ['show', `${result.headCommit}:added.conf`])).toBe('new');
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
    await writeFile(join(git.rootPath, 'old-cover.png'), Buffer.from(coverPng, 'base64'));
    runScmExecutable(git.rootPath, 'git', ['add', 'old-cover.png']);
    runScmExecutable(git.rootPath, 'git', ['commit', '-m', 'Previous cover']);
    const baseCommit = runScmExecutable(git.rootPath, 'git', ['rev-parse', 'HEAD']);
    runScmExecutable(git.rootPath, 'git', ['remote', 'add', 'origin', url]);
    runScmExecutable(git.rootPath, 'git', ['push', remote.remotePath, `${git.branchName}:${git.branchName}`]);
    runScmExecutable(git.rootPath, 'git', ['symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${git.branchName}`]);
    const request = { cwd: git.rootPath, baseCommit, baseBranch: git.branchName,
      branchName: 'happier/move-denied', title: 'Move definition',
      files: [{ path: git.trackedPath, content: 'services: {app: {image: nginx}}\n' }] };
    const actionRequest = { ...request, files: [...request.files,
      { path: 'cover.png', content: { base64: coverPng } }, { path: 'old-cover.png', content: null }] };
    const runAction = async (input: unknown) => ScmRepositoryFilesPullRequestActionResultV1Schema.parse(
      await executeScmActionOperation({ actionId: SCM_PULL_REQUEST_OPEN_FOR_FILES_ACTION_ID_V1, input, registry, workingDirectory: git.rootPath }));
    const host = createAdmittedCheckoutRepositoryFiles({ root: git.rootPath, context: {}, registry });
    const result = mode === 'action'
      ? await runAction(actionRequest)
      : await openRepositoryFilesPullRequest(await prepareRepositoryFilesPullRequest(request, host), host);
    expect(deniedRequests).toBeGreaterThan(0);
    expect(result).toMatchObject({ kind: 'partial', stage: 'pullRequest', errorCode: 'REMOTE_AUTH_REQUIRED',
      headCommit: expect.stringMatching(/^[a-f0-9]{40,64}$/) });
    if (mode === 'action' && result.kind === 'partial') {
      const partial = ScmRepositoryFilesPullRequestPartialV1Schema.parse(result);
      const worktreePath = partial.worktree!.path;
      expect(runScmExecutable(worktreePath, 'git', ['rev-parse', `${result.headCommit}:cover.png`]))
        .toBe(runScmExecutable(worktreePath, 'git', ['hash-object', 'cover.png']));
      expect(await readFile(join(worktreePath, 'cover.png'))).toEqual(Buffer.from(coverPng, 'base64'));
      expect(runScmExecutable(worktreePath, 'git', ['ls-tree', '--name-only', partial.headCommit!, 'old-cover.png'])).toBe('');
      const resumed = await runAction({ ...actionRequest, continuation: result });
      expect(resumed).toMatchObject({ kind: 'partial', stage: 'pullRequest', errorCode: 'REMOTE_AUTH_REQUIRED',
        headCommit: result.headCommit, worktree: result.worktree });
    }
    expect(runScmExecutable(git.rootPath, 'git', ['rev-parse', 'HEAD'])).toBe(baseCommit);
    expect(runScmExecutable(remote.remotePath, 'git', ['for-each-ref', '--format=%(refname)', 'refs/heads/happier/'])).toBe('');
  } finally {
    vi.unstubAllEnvs();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await hostConfig.cleanup();
    await rm(git.rootPath, { recursive: true, force: true });
    await rm(remote.remotePath, { recursive: true, force: true });
  }
});

it.each(['committed', 'stale', 'hook refused', 'untracked removal', 'dirty removal', 'missing name', 'reviewed replacement'] as const)(
  'saves the reviewed map on the current checkout (%s)',
  async mode => {
    const git = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'map-save-' });
    const run = (...args: string[]) => runScmExecutable(git.rootPath, 'git', args);
    const path = (name: string) => join(git.rootPath, name);
    const hash = (bytes: string) => createHash('sha256').update(bytes).digest('hex');
    try {
      await writeFile(path('obsolete.md'), 'reviewed');
      await writeFile(path('personal.txt'), 'original');
      run('add', 'personal.txt', ...(mode === 'untracked removal' ? [] : ['obsolete.md']));
      run('commit', '-m', 'Initial map');
      const baseCommit = run('rev-parse', 'HEAD');
      await writeFile(path('personal.txt'), 'staged');
      run('add', 'personal.txt');
      await writeFile(path('personal.txt'), 'unstaged');
      if (mode === 'dirty removal') await writeFile(path('obsolete.md'), 'personal changes');
      if (mode === 'reviewed replacement') await writeFile(path(git.trackedPath), 'reviewed open changes');
      if (mode === 'missing name' || mode === 'reviewed replacement') {
        run('config', '--unset', 'user.name');
        run('config', '--unset', 'user.email');
        run('config', 'user.useConfigOnly', 'true');
        vi.stubEnv('GIT_CONFIG_GLOBAL', path('nonexistent-git-config'));
        vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
        for (const key of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL']) {
          vi.stubEnv(key, undefined);
        }
      }
      const before = await readFile(path(git.trackedPath), 'utf8');
      if (mode === 'stale') await writeFile(path('obsolete.md'), 'changed since review');
      if (mode === 'hook refused') {
        await writeFile(path('.git/hooks/pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
      }
      const result = ScmRepositoryFilesCurrentBranchResultV1Schema.parse(await executeScmActionOperation({
        actionId: SCM_COMMIT_CREATE_FOR_FILES_ACTION_ID_V1,
        registry: createDeploymentGitRegistry(),
        workingDirectory: git.rootPath,
        input: {
          cwd: git.rootPath, baseCommit, baseBranch: git.branchName, title: 'Update app map',
          ...(mode === 'reviewed replacement' ? { gitIdentity: { name: 'Map Author', email: 'map@example.invalid' } } : {}),
          files: [
            { path: git.trackedPath, content: 'new page\n', expectedHash: hash(before) },
            { path: 'cover.png', content: { base64: coverPng }, expectedHash: null },
            { path: 'obsolete.md', content: null, expectedHash: hash(mode === 'dirty removal' ? 'personal changes' : 'reviewed') },
          ],
        },
      }));
      expect(run('branch', '--show-current')).toBe(git.branchName);
      expect(run('show', ':personal.txt')).toBe('staged');
      expect(await readFile(path('personal.txt'), 'utf8')).toBe('unstaged');
      if (mode === 'stale') {
        expect(result).toMatchObject({ kind: 'partial', stage: 'write', errorCode: 'hash_mismatch', writtenPaths: [] });
        expect(run('rev-parse', 'HEAD')).toBe(baseCommit);
        expect(await readFile(path(git.trackedPath), 'utf8')).toBe(before);
        expect(await readFile(path('obsolete.md'), 'utf8')).toBe('changed since review');
        await expect(readFile(path('cover.png'))).rejects.toMatchObject({ code: 'ENOENT' });
        return;
      }
      if (mode === 'dirty removal' || mode === 'untracked removal' || mode === 'missing name') {
        expect(await readFile(path('obsolete.md'), 'utf8')).toBe(mode === 'dirty removal' ? 'personal changes' : 'reviewed');
        expect(await readFile(path(git.trackedPath), 'utf8')).toBe(before);
        await expect(readFile(path('cover.png'))).rejects.toMatchObject({ code: 'ENOENT' });
        expect(run('rev-parse', 'HEAD')).toBe(baseCommit);
        expect(result).toMatchObject({ kind: 'partial', stage: mode === 'missing name' ? 'commit' : 'write',
          errorCode: mode === 'missing name' ? 'COMMIT_IDENTITY_REQUIRED' : 'FILE_CHANGED', writtenPaths: [] });
        return;
      }
      expect(await readFile(path('cover.png'))).toEqual(Buffer.from(coverPng, 'base64'));
      expect(await readFile(path(git.trackedPath), 'utf8')).toBe('new page\n');
      await expect(readFile(path('obsolete.md'))).rejects.toMatchObject({ code: 'ENOENT' });
      if (mode === 'hook refused') {
        expect(result).toMatchObject({ kind: 'partial', stage: 'commit', errorCode: 'COMMIT_HOOK_FAILED', writtenPaths: [git.trackedPath, 'cover.png', 'obsolete.md'] });
        expect(run('rev-parse', 'HEAD')).toBe(baseCommit);
        return;
      }
      expect(result).toMatchObject({ kind: 'commit', branchName: git.branchName, headCommit: run('rev-parse', 'HEAD') });
      if (mode === 'reviewed replacement') {
        expect(run('log', '-1', '--format=%an <%ae>%n%cn <%ce>')).toBe('Map Author <map@example.invalid>\nMap Author <map@example.invalid>');
      }
      expect(run('rev-parse', 'HEAD^')).toBe(baseCommit);
      expect(run('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD').split('\n').sort())
        .toEqual([git.trackedPath, 'cover.png', 'obsolete.md'].sort());
      expect(run('rev-parse', 'HEAD:cover.png')).toBe(run('hash-object', 'cover.png'));
    } finally {
      vi.unstubAllEnvs();
      await rm(git.rootPath, { recursive: true, force: true });
    }
  },
);

it('reports the published commit in the approved failure after the post-commit hook refuses', async () => {
  const git = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'map-published-commit-' });
  try {
    const content = 'reviewed map update\n';
    const before = await readFile(join(git.rootPath, git.trackedPath));
    const actionId = SCM_COMMIT_CREATE_FOR_FILES_ACTION_ID_V1;
    const approval = ApprovalRequestV2Schema.parse({
      v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'cli' }, requestedSurface: 'cli',
      actionId, summary: 'Update map',
      actionArgs: { cwd: git.rootPath, baseCommit: git.headCommit, baseBranch: git.branchName, title: 'Update map',
        files: [{ path: git.trackedPath, content, expectedHash: createHash('sha256').update(before).digest('hex') }] },
      executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
        serverId: 'home', accountId: 'account', machineId: 'machine', actionId, requestId: 'request' },
    });
    await writeFile(join(git.rootPath, '.git/hooks/post-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const result = ScmRepositoryFilesPullRequestPartialV1Schema.parse(await executeScmActionOperation({
      actionId, input: approval.actionArgs, registry: createDeploymentGitRegistry(), workingDirectory: git.rootPath,
    }));
    const headCommit = runScmExecutable(git.rootPath, 'git', ['rev-parse', 'HEAD']);
    expect(headCommit).not.toBe(git.headCommit);
    expect(runScmExecutable(git.rootPath, 'git', ['show', `HEAD:${git.trackedPath}`])).toBe(content.trimEnd());
    expect(result).toMatchObject({ stage: 'commit', errorCode: 'COMMIT_HOOK_FAILED', headCommit });
    const settled = projectSettledApprovalExecution({ request: approval, actionId, exec: { ok: true, result },
      dispatchEffectAttempted: true, executedAtMs: 3 });
    const stored = StoredApprovalRequestSchema.parse(JSON.parse(JSON.stringify({
      ...settled.request, decision: { kind: 'approve', decidedAtMs: 2 },
    })));
    expect(stored.status).toBe('failed');
    const failure = { ok: false, errorCode: 'COMMIT_HOOK_FAILED', details: { headCommit, writtenPaths: [git.trackedPath] } };
    expect(settled.exec).toMatchObject(failure);
    expect(readApprovalExecutionFailure(stored)).toMatchObject(failure);
  } finally {
    await rm(git.rootPath, { recursive: true, force: true });
  }
});

it.each(['already written', 'retry after hook refusal', 'unchanged'] as const)(
  'selects reviewed paths against the Git base (%s)',
  async mode => {
    const git = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'map-git-selection-' });
    const run = (...args: string[]) => runScmExecutable(git.rootPath, 'git', args);
    try {
      const baseCommit = run('rev-parse', 'HEAD');
      const tracked = join(git.rootPath, git.trackedPath);
      const before = await readFile(tracked);
      const added = join(git.rootPath, 'added.md');
      const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
      const registry = createDeploymentGitRegistry();
      const request = { cwd: git.rootPath, baseCommit, baseBranch: git.branchName, title: 'Update map' };
      const save = async (files: Array<{ path: string; content: string; expectedHash: string | null }>) =>
        ScmRepositoryFilesCurrentBranchResultV1Schema.parse(await executeScmActionOperation({
          actionId: SCM_COMMIT_CREATE_FOR_FILES_ACTION_ID_V1, registry, workingDirectory: git.rootPath, input: { ...request, files },
        }));
      if (mode === 'unchanged') {
        expect(await save([{ path: git.trackedPath, content: before.toString(), expectedHash: hash(before) }]))
          .toMatchObject({ kind: 'partial', stage: 'commit', errorCode: 'COMMIT_EMPTY', writtenPaths: [] });
        expect(run('rev-parse', 'HEAD')).toBe(baseCommit);
        return;
      }
      const updated = 'reviewed update\n';
      const addition = 'new map page\n';
      if (mode === 'already written') {
        await writeFile(tracked, updated);
        await writeFile(added, addition);
      } else {
        const hook = join(git.rootPath, '.git/hooks/pre-commit');
        await writeFile(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
        expect(await save([
          { path: git.trackedPath, content: updated, expectedHash: hash(before) },
          { path: 'added.md', content: addition, expectedHash: null },
        ])).toMatchObject({ kind: 'partial', stage: 'commit', errorCode: 'COMMIT_HOOK_FAILED',
          writtenPaths: [git.trackedPath, 'added.md'] });
        expect(run('rev-parse', 'HEAD')).toBe(baseCommit);
        await writeFile(hook, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      }
      expect(await readFile(tracked, 'utf8')).toBe(updated);
      expect(await readFile(added, 'utf8')).toBe(addition);
      const lastModified = new Date('2020-01-01T00:00:00Z');
      await utimes(tracked, lastModified, lastModified);
      await utimes(added, lastModified, lastModified);
      const result = await save([
        { path: git.trackedPath, content: updated, expectedHash: hash(updated) },
        { path: 'added.md', content: addition, expectedHash: hash(addition) },
        ...(mode === 'already written' ? [{ path: 'other.md', content: 'other new page', expectedHash: null }] : []),
      ]);
      expect(result).toMatchObject({ kind: 'commit', headCommit: run('rev-parse', 'HEAD') });
      expect(run('rev-parse', 'HEAD^')).toBe(baseCommit);
      expect(run('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD').split('\n').sort())
        .toEqual([git.trackedPath, 'added.md', ...(mode === 'already written' ? ['other.md'] : [])].sort());
      expect(run('show', `HEAD:${git.trackedPath}`)).toBe(updated.trimEnd());
      expect(run('show', 'HEAD:added.md')).toBe(addition.trimEnd());
      expect((await stat(tracked)).mtimeMs).toBe(lastModified.getTime());
      expect((await stat(added)).mtimeMs).toBe(lastModified.getTime());
    } finally {
      await rm(git.rootPath, { recursive: true, force: true });
    }
  },
);

it('refuses Git administrative files through the daemon registration without an explicit registry', async () => {
  const git = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'map-save-admin-' });
  let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
  try {
    runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: ['happier.scm.backend.git'] } });
    const handlers = new Map<string, RpcHandler>();
    registerScmHandlers({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, git.rootPath);
    const save = handlers.get(SCM_COMMIT_CREATE_FOR_FILES_ACTION_ID_V1)!;
    const baseCommit = runScmExecutable(git.rootPath, 'git', ['rev-parse', 'HEAD']);
    const path = '.git/hooks/pre-commit';
    const before = '#!/bin/sh\nexit 0\n';
    await writeFile(join(git.rootPath, path), before, { mode: 0o755 });
    const result = await save({ cwd: git.rootPath, baseCommit, baseBranch: git.branchName, title: 'Update map',
      files: [{ path, content: '#!/bin/sh\nexit 1\n',
        expectedHash: createHash('sha256').update(before).digest('hex') }] });
    expect(await readFile(join(git.rootPath, path), 'utf8')).toBe(before);
    expect(result).toMatchObject({ kind: 'partial', stage: 'write', errorCode: 'INVALID_PATH' });
  } finally {
    await runtime?.dispose();
    await rm(git.rootPath, { recursive: true, force: true });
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
