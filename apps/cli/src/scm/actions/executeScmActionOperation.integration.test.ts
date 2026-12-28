import { afterAll, afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { CallToolResultSchema } from "@modelcontextprotocol/core";
import { McpServer, InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { z } from 'zod/mini';
import axios from 'axios';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, AccountProfileSchema, AccountSettingsV2GetResponseSchema, ApprovalRequestSchema, createActionExecutor, FeaturesResponseSchema, RPC_METHODS } from '@happier-dev/protocol';
import type { RpcHandler } from '@/api/rpc/types';
import { registerScmHandlers } from '@/rpc/handlers/scm';
import { createBlockingApprovalCoordinator } from '@happier-dev/protocol/actions';
import { ScmChangeDiscardResponseSchema, ScmDiffFileResponseSchema } from '@happier-dev/protocol/scm';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';

import { configuration } from '@/configuration';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createDaemonApprovalExecutionOriginCurrentnessFromCredentials } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createScmBackendRegistry } from '@/scm/registry';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createGitScmBackendRuntimeRegistration } from '../../../../../packages/plugins/scm-git/src/backend';
import { createScmHostingProviderRuntimeServicesForTest } from '../../../../../packages/plugins/scm-git/src/testkit/scmRuntime.test-support';
import { createBareGitRemoteFixture, createLocalScmRepositoryFixture, createUnsupportedScmBackendMethodFixture, runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { executeScmActionOperation } from './executeScmActionOperation';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { registerHappierMcpBuiltInTools } from '@/mcp/server/registerHappierMcpBuiltInTools';
import { callMcpToolWithResolvedTimeout } from '@/mcp/mcpToolCallRequestOptions';

describe('SCM Action execution at the Git backend', () => {
  const registration = createGitScmBackendRuntimeRegistration();
  const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
    definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.backend.git/git',
    executableDefinition: registration.runtime!, registration,
    hostingProviderRuntimeServices: createScmHostingProviderRuntimeServicesForTest(),
  })]);
  const repositories: string[] = [];

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetActiveAccountSettingsSnapshotForTests();
  });

  afterAll(async () => {
    await Promise.all(repositories.map((path) => rm(path, { recursive: true, force: true })));
  });

  it('refuses to capture Working tree changes outside a Git repository', async () => {
    const { rootPath } = createUnsupportedScmBackendMethodFixture('happier-scm-nonrepo-');
    repositories.push(rootPath);
    await writeFile(join(rootPath, 'notes.txt'), 'Reviewable notes in a plain folder\n');

    const response = await runWithScmAccountScope('comparison-reviewer', () => executeScmActionOperation({
      actionId: 'scm.diffSummary.capture',
      input: { cwd: rootPath, source: { kind: 'workingTree' } },
      registry,
      workingDirectory: rootPath,
    }));
    expect(response).toMatchObject({
      success: false,
      errorCode: 'DIFF_UNAVAILABLE',
      failureCause: { errorCode: 'NOT_REPOSITORY' },
    });
  });

  it('retains a 300 KiB Discard Undo receipt inside the actual socket reply limit', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-scm-undo-reply-' });
    repositories.push(fixture.rootPath);
    const file = join(fixture.rootPath, fixture.trackedPath);
    const baseline = await readFile(file);
    const edited = Buffer.from('é😀'.repeat(55_000));
    await writeFile(file, edited);
    const response = ScmChangeDiscardResponseSchema.parse(await executeScmActionOperation({ actionId: 'scm.change.discard',
      input: { cwd: fixture.rootPath, entries: [{ path: fixture.trackedPath, kind: 'comparison',
        against: { source: { kind: 'workingTree' } }, includeUndo: true }] },
      registry, workingDirectory: fixture.rootPath,
    }));
    expect(response).toMatchObject({ success: true, entries: [{ status: 'restored' }] });
    const previous = response.entries?.[0]?.previous;
    expect(previous && 'inlineBase64' in previous && Buffer.from(previous.inlineBase64, 'base64').equals(edited)).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(response))).toBeGreaterThan(300 * 1024);
    expect(await readFile(file)).toEqual(baseline);
  });

  it.each(['cli', 'agent', 'ui'] as const)('discards everything a repository has pending for a caller on %s, from one list made before it runs', async surface => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-scm-discard-all-' });
    repositories.push(fixture.rootPath);
    const git = (...args: string[]) => runScmExecutable(fixture.rootPath, 'git', args);
    const write = (path: string, text: string) => writeFile(join(fixture.rootPath, path), text);
    for (const path of ['staged.txt', 'moved.txt', 'both.txt', 'gone.txt']) await write(path, `${path}\n`.repeat(8));
    git('add', '.'); git('commit', '-m', 'base');
    git('checkout', '-b', 'other'); await write('both.txt', 'theirs\n'); git('commit', '-am', 'theirs');
    git('checkout', '-'); await write('both.txt', 'ours\n'); git('commit', '-am', 'ours');
    const clean = git('ls-tree', '-r', '--name-only', 'HEAD');
    await write(fixture.trackedPath, 'unstaged\n');
    await write('staged.txt', 'staged\n'); await write('added.txt', 'added\n'); git('add', 'staged.txt', 'added.txt');
    git('mv', 'moved.txt', 'renamed.txt'); git('rm', '-q', 'gone.txt');
    await write('untracked.txt', 'untracked\n');

    const discards: unknown[] = [];
    const executor = createActionExecutor({
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'scm.change.discard': ['cli', 'agent'] } }),
      presentUserActionConfirmation: async () => true,
      scmActionExecute: async ({ actionId, input }) => {
        if (actionId === 'scm.change.discard') discards.push(input);
        return await executeScmActionOperation({ actionId, input, registry, workingDirectory: fixture.rootPath });
      },
    } as Partial<ActionExecutorDeps> as ActionExecutorDeps);
    const discardAll = () => executor.execute('scm.change.discard', { cwd: fixture.rootPath, scope: { kind: 'all-pending' } },
      { surface, authority: surface === 'agent' ? 'account_automation' : 'present_user', actionCaller: { kind: 'host' } });
    const result = await discardAll();
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { success: true } });
    expect(git('status', '--porcelain')).toBe('');
    expect(git('ls-files')).toBe(clean);
    expect(discards).toHaveLength(1);
    expect(discards[0]).not.toHaveProperty('scope');
    expect(await discardAll()).toMatchObject({ ok: false, error: 'There are no changes to discard.' });
    // Discarding would leave these open, and the next commit would drop the other side without a word.
    for (const [command, sentence] of [['merge', 'A merge is in progress.'], ['cherry-pick', 'A cherry-pick is in progress.']] as const) {
      try { git(command, 'other'); } catch { /* It stops at the conflict this case needs. */ }
      expect(git('status', '--porcelain')).toContain('UU both.txt');
      expect(await discardAll()).toMatchObject({ ok: false, errorCode: 'BRANCH_OPERATION_IN_PROGRESS', error: `${sentence} Finish or cancel it first.` });
      expect(git('status', '--porcelain')).toContain('UU both.txt');
      git(command, '--abort');
    }
    expect(discards).toHaveLength(1);
  });

  it.each(['discard everything', 'discard named files', 'commit named files', 'stage and unstage named files'])('counts paths from the repository for a Session in a folder inside it: %s', async act => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-scm-subfolder-' });
    repositories.push(fixture.rootPath);
    const git = (...args: string[]) => runScmExecutable(fixture.rootPath, 'git', args);
    const write = (path: string, text: string) => writeFile(join(fixture.rootPath, path), text);
    const workingDirectory = join(fixture.rootPath, 'packages', 'x');
    await mkdir(workingDirectory, { recursive: true });
    await write('packages/x/changed.txt', 'base\n'); await write('outside.txt', 'base\n');
    git('add', '.'); git('commit', '-m', 'base');
    await write('packages/x/changed.txt', 'mine\n'); await write('packages/x/new.txt', 'new\n'); await write('outside.txt', 'mine\n');
    // The App and every Session leave the folder to the Session.
    const run = (actionId: 'scm.change.discard' | 'scm.commit.create' | 'scm.change.include' | 'scm.change.exclude', input: unknown) =>
      executeScmActionOperation({ actionId, input, registry, workingDirectory });
    const paths = ['packages/x/changed.txt', 'packages/x/new.txt'];
    if (act === 'discard everything') {
      const executor = createActionExecutor({
        readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'scm.change.discard': ['cli'] } }),
        scmActionExecute: async ({ actionId, input }) => await executeScmActionOperation({ actionId, input: { ...input as object, cwd: undefined }, registry, workingDirectory }),
      } as Partial<ActionExecutorDeps> as ActionExecutorDeps);
      const result = await executor.execute('scm.change.discard', { scope: { kind: 'all-pending' } },
        { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { success: true } });
      // The question names the repository, so all of it is meant.
      expect(git('status', '--porcelain', '-uall')).toBe('');
      return;
    }
    if (act === 'discard named files') {
      expect(await run('scm.change.discard', { entries: [{ path: paths[0], kind: 'modified' }, { path: paths[1], kind: 'untracked' }] })).toMatchObject({ success: true });
      expect(git('status', '--porcelain', '-uall').trim()).toBe('M outside.txt');
      expect(await run('scm.change.discard', { entries: [{ path: 'packages/x/absent.txt', kind: 'untracked' }] }))
        .toMatchObject({ success: false, errorCode: 'not_found' });
      return;
    }
    if (act === 'commit named files') {
      expect(await run('scm.commit.create', { message: 'x', scope: { kind: 'paths', include: paths } })).toMatchObject({ success: true });
      expect(git('show', '--name-only', '--format=').trim().split('\n')).toEqual(paths);
      return;
    }
    expect(await run('scm.change.include', { paths })).toMatchObject({ success: true });
    expect(git('diff', '--cached', '--name-only').trim().split('\n')).toEqual(paths);
    expect(await run('scm.change.exclude', { paths })).toMatchObject({ success: true });
    expect(git('diff', '--cached', '--name-only')).toBe('');
  });

  it('never discards on a guess when a path was counted from the folder of the Session', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-scm-misread-' });
    repositories.push(fixture.rootPath);
    const git = (...args: string[]) => runScmExecutable(fixture.rootPath, 'git', args);
    const write = (path: string, text: string) => writeFile(join(fixture.rootPath, path), text);
    const workingDirectory = join(fixture.rootPath, 'packages', 'x');
    await mkdir(workingDirectory, { recursive: true });
    await write('package.json', 'root\n'); await write('packages/x/package.json', 'inner\n');
    git('add', '.'); git('commit', '-m', 'base');
    await write('packages/x/package.json', 'mine\n'); await write('packages/x/new.txt', 'new\n');
    const discard = (path: string, kind: 'modified' | 'untracked' = 'modified') => executeScmActionOperation({ actionId: 'scm.change.discard',
      input: { entries: [{ path, kind }] }, registry, workingDirectory });
    for (const [path, kind] of [['package.json', 'modified'], ['new.txt', 'untracked']] as const) {
      expect(await discard(path, kind)).toMatchObject({ success: false, errorCode: 'not_found',
        error: `Paths count from the repository's folder, and ${path} has no changes there. packages/x/${path} has.` });
    }
    expect(git('status', '--porcelain', '-uall').trim().split('\n').map(line => line.trim())).toEqual(['M packages/x/package.json', '?? packages/x/new.txt']);
    // With changes in both, the path means what the list of changes calls by that name.
    await write('package.json', 'mine\n');
    expect(await discard('package.json')).toMatchObject({ success: true });
    expect(await readFile(join(fixture.rootPath, 'package.json'), 'utf8')).toBe('root\n');
    expect(await readFile(join(workingDirectory, 'package.json'), 'utf8')).toBe('mine\n');
  });

  it.each(['everything', 'what is staged', 'a named file', 'a patch', 'a rename out of the folder'])('for a caller that may only write in its own folder: %s', async act => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-scm-restricted-' });
    repositories.push(fixture.rootPath);
    const git = (...args: string[]) => runScmExecutable(fixture.rootPath, 'git', args);
    const workingDirectory = join(fixture.rootPath, 'packages', 'x');
    await mkdir(workingDirectory, { recursive: true });
    await writeFile(join(fixture.rootPath, 'outside.txt'), 'base\n'.repeat(8)); await writeFile(join(workingDirectory, 'inside.txt'), 'base\n');
    git('add', '.'); git('commit', '-m', 'base');
    const run = (actionId: 'scm.change.discard' | 'scm.commit.create' | 'scm.change.include', input: unknown) => executeScmActionOperation({ actionId,
      input, registry, workingDirectory, accessPolicy: { kind: 'restrictedRoots', roots: [workingDirectory] } });
    if (act === 'a rename out of the folder') {
      git('mv', 'outside.txt', 'packages/x/moved.txt');
      expect(await run('scm.change.discard', { entries: [{ path: 'packages/x/moved.txt', kind: 'renamed' }, { path: 'outside.txt', kind: 'deleted' }] }))
        .toMatchObject({ success: false, errorCode: 'INVALID_PATH' });
      expect(git('status', '--porcelain').trim()).toBe('R  outside.txt -> packages/x/moved.txt');
      return;
    }
    await writeFile(join(fixture.rootPath, 'outside.txt'), 'mine\n'); await writeFile(join(workingDirectory, 'inside.txt'), 'mine\n');
    if (act === 'a named file' || act === 'a patch') {
      const patch = git('diff', '--', 'outside.txt');
      expect(await (act === 'a patch' ? run('scm.change.include', { patch })
        : run('scm.commit.create', { message: 'x', scope: { kind: 'paths', include: ['outside.txt'] } }))).toMatchObject({ success: false, errorCode: 'INVALID_PATH' });
      expect(git('diff', '--cached', '--name-only')).toBe('');
      return;
    }
    // Neither names a file. Both have always taken in the whole repository, whatever the folder is.
    if (act === 'what is staged') git('add', '.');
    expect(await run('scm.commit.create', { message: 'x', ...(act === 'everything' ? { scope: { kind: 'all-pending' } } : {}) })).toMatchObject({ success: true });
    expect(git('show', '--name-only', '--format=').trim().split('\n')).toEqual(['outside.txt', 'packages/x/inside.txt']);
  });

  it('keeps what changed after the list of everything was made, and discards the rest of it', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-scm-discard-newer-' });
    repositories.push(fixture.rootPath);
    const git = (...args: string[]) => runScmExecutable(fixture.rootPath, 'git', args);
    const at = (path: string) => join(fixture.rootPath, path);
    const tracked = ['edited.txt', 'replaced.txt', 'back.txt', 'gone.txt', 'left.txt', 'moved.txt'];
    for (const path of tracked) await writeFile(at(path), `${path}\n`.repeat(8));
    git('add', '.'); git('commit', '-m', 'base');
    for (const path of ['edited.txt', 'replaced.txt', 'gone.txt', 'left.txt', 'new.txt', 'new-left.txt', 'new-gone.txt']) await writeFile(at(path), 'mine\n');
    await rm(at('back.txt')); git('mv', 'moved.txt', 'renamed.txt');
    const executor = createActionExecutor({
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'scm.change.discard': ['cli'] } }),
      scmActionExecute: async ({ actionId, input }) => {
        if (actionId === 'scm.change.discard') {
          // An Agent keeps working while the person is asked.
          for (const path of ['edited.txt', 'new.txt', 'back.txt', 'renamed.txt']) await writeFile(at(path), 'newer\n');
          await writeFile(at('replaced.tmp'), 'newer\n'); await rename(at('replaced.tmp'), at('replaced.txt'));
          await rm(at('gone.txt')); await rm(at('new-gone.txt'));
        }
        return await executeScmActionOperation({ actionId, input, registry, workingDirectory: fixture.rootPath });
      },
    } as Partial<ActionExecutorDeps> as ActionExecutorDeps);
    const result = await executor.execute('scm.change.discard', { scope: { kind: 'all-pending' } },
      { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } });
    const kept = ['back.txt', 'edited.txt', 'moved.txt', 'new.txt', 'renamed.txt', 'replaced.txt'];
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { success: true,
      outcome: { kind: 'succeeded', message: '5 files changed after they were listed and were kept.' } } });
    const { entries } = ScmChangeDiscardResponseSchema.parse(result.ok ? result.result : null);
    expect(entries?.map(entry => [entry.path, entry.status]).sort()).toEqual(kept.map(path => [path, 'kept_edited']));
    expect(git('status', '--porcelain', '-uall').split('\n').map(line => line.trim().replace(/^\S+\s+/, '')).filter(Boolean).sort())
      .toEqual(['back.txt', 'edited.txt', 'moved.txt -> renamed.txt', 'new.txt', 'replaced.txt']);
    for (const path of ['edited.txt', 'new.txt', 'back.txt', 'renamed.txt', 'replaced.txt']) expect(await readFile(at(path), 'utf8')).toBe('newer\n');
  });

  it('refuses a discard whose list nobody made', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-scm-discard-unlisted-' });
    repositories.push(fixture.rootPath);
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'kept\n');
    expect(await executeScmActionOperation({ actionId: 'scm.change.discard', input: { cwd: fixture.rootPath, scope: { kind: 'all-pending' } },
      registry, workingDirectory: fixture.rootPath })).toMatchObject({ success: false, errorCode: 'INVALID_REQUEST' });
    expect(await readFile(join(fixture.rootPath, fixture.trackedPath), 'utf8')).toBe('kept\n');
  });

  it('emits one HEAD discard note only for files changed before the successful Action', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-scm-head-note-' });
    repositories.push(fixture.rootPath);
    const notes: unknown[] = [];
    const execute = () => executeScmActionOperation({ actionId: 'scm.change.discard',
      input: { cwd: fixture.rootPath, entries: [{ path: fixture.trackedPath, kind: 'modified' }] },
      registry, workingDirectory: fixture.rootPath, sessionId: 'review-session',
      emitFileReviewNote: async note => { notes.push(note); } });
    expect(await execute()).toMatchObject({ success: true });
    expect(notes).toEqual([]);
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'changed before discard\n');
    expect(await execute()).toMatchObject({ success: true, noteDelivery: { status: 'queued' } });
    expect(notes).toEqual([{ sessionId: 'review-session', action: 'discard', paths: [fixture.trackedPath] }]);
    expect(await execute()).toMatchObject({ success: true });
    expect(notes).toHaveLength(1);
  });

  it('preserves a completed HEAD discard while reporting unavailable note evidence or delivery', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-scm-head-note-failure-' });
    repositories.push(fixture.rootPath);
    const registered = createGitScmBackendRuntimeRegistration();
    // A real contribution without status support exercises the adapter's ordinary
    // unsupported result; no domain service or state machine is mocked.
    const noStatus = { ...registered, handlers: { ...registered.handlers,
      read: { ...registered.handlers.read, statusSnapshot: undefined } } };
    const noStatusRegistry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
      definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.backend.git/git',
      executableDefinition: registered.runtime!, registration: noStatus,
      hostingProviderRuntimeServices: createScmHostingProviderRuntimeServicesForTest(),
    })]);
    const input = { cwd: fixture.rootPath, entries: [{ path: fixture.trackedPath, kind: 'modified' }] };
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'discard without status evidence\n');
    const notes: unknown[] = [];
    expect(await executeScmActionOperation({ actionId: 'scm.change.discard', input, registry: noStatusRegistry,
      workingDirectory: fixture.rootPath, sessionId: 'review-session', emitFileReviewNote: async note => { notes.push(note); } }))
      .toMatchObject({ success: true, noteDelivery: { status: 'failed' } });
    expect(notes).toEqual([]);
    expect(runScmExecutable(fixture.rootPath, 'git', ['diff', '--name-only'])).toBe('');
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'discard with unavailable Home\n');
    expect(await executeScmActionOperation({ actionId: 'scm.change.discard', input, registry,
      workingDirectory: fixture.rootPath, sessionId: 'review-session', emitFileReviewNote: async () => { throw new Error('Home unavailable'); } }))
      .toMatchObject({ success: true, noteDelivery: { status: 'failed' } });
    expect(runScmExecutable(fixture.rootPath, 'git', ['diff', '--name-only'])).toBe('');
  });

  it('returns blame ranges through the registered RPC and canonical Action, and refuses unsupported leaves', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-scm-blame-action-' });
    repositories.push(fixture.rootPath);
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'uncommitted line\n');
    const handlers = new Map<string, RpcHandler>();
    const executor = createActionExecutor({ ...createCliActionDeps({ token: 'blame-ingress-token', sessionId: '', mode: 'plain', ctx: null }),
      scmActionExecute: async ({ actionId, input }) => executeScmActionOperation({ actionId, input, registry, workingDirectory: fixture.rootPath }),
    });
    registerScmHandlers({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, fixture.rootPath,
      { registry, machineId: 'blame-machine', actionExecutor: executor });
    const handler = handlers.get('scm.blame.file');
    expect(handler, 'Blame RPC must reach the canonical SCM Action dispatcher').toBeTypeOf('function');
    const input = { cwd: fixture.rootPath, path: fixture.trackedPath };
    const action = await executeScmActionOperation({ actionId: 'scm.blame.get', input, registry, workingDirectory: fixture.rootPath });
    expect(action).toMatchObject({ success: true, ranges: [{ startLine: 1, lineCount: 1, commitIndex: null }], commits: [] });
    expect(await handler!(input)).toEqual(action);
    expect(await handler!({ ...input, expectedHash: '0'.repeat(64) })).toMatchObject({ success: false, errorCode: 'stale_file' });
    expect(await handler!({ ...input, unknownAuthority: true })).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    const registered = createGitScmBackendRuntimeRegistration();
    const noBlameRegistration = { ...registered,
      handlers: { ...registered.handlers, read: { ...registered.handlers.read, blameFile: undefined } },
    };
    const unsupportedRegistry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
      definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.backend.git/git',
      executableDefinition: noBlameRegistration.runtime!, registration: noBlameRegistration,
      hostingProviderRuntimeServices: createScmHostingProviderRuntimeServicesForTest(),
    })]);
    expect(await executeScmActionOperation({ actionId: 'scm.blame.get', input, registry: unsupportedRegistry, workingDirectory: fixture.rootPath }))
      .toMatchObject({ success: false, errorCode: 'FEATURE_UNSUPPORTED' });
  });

  it('returns a typed invalid-request response at raw RPC ingress before any Git effect', async () => {
    await expect(executeScmActionOperation({
      actionId: 'scm.change.include', input: { paths: ['../outside'] },
      registry, workingDirectory: '/not-used', rpcCompatibility: true,
    })).resolves.toMatchObject({ success: false, errorCode: 'INVALID_REQUEST' });
  });

  it('undoes an observed commit through the registered semantic Action and refuses replay on newer HEAD', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-scm-undo-action-' });
    repositories.push(fixture.rootPath);
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'undo through Action\n');
    runScmExecutable(fixture.rootPath, 'git', ['commit', '-am', 'undo through Action']);
    const expectedHeadOid = runScmExecutable(fixture.rootPath, 'git', ['rev-parse', 'HEAD']);
    await expect(executeScmActionOperation({
      actionId: 'scm.commit.undoLast', input: { cwd: fixture.rootPath, expectedHeadOid },
      registry, workingDirectory: fixture.rootPath,
    })).resolves.toMatchObject({ success: true, undoneCommitSha: expectedHeadOid, headOid: fixture.headCommit, outcome: { kind: 'succeeded' } });
    expect(runScmExecutable(fixture.rootPath, 'git', ['rev-parse', 'HEAD'])).toBe(fixture.headCommit);
    expect(runScmExecutable(fixture.rootPath, 'git', ['diff', '--cached', '--name-only'])).toBe(fixture.trackedPath);
    await expect(executeScmActionOperation({
      actionId: 'scm.commit.undoLast', input: { cwd: fixture.rootPath, expectedHeadOid },
      registry, workingDirectory: fixture.rootPath,
    })).resolves.toMatchObject({ success: false, errorCode: 'COMMIT_UNDO_HEAD_CHANGED', outcome: { kind: 'needs_input' } });
  });

  it('admits advanced pull and expected-OID lease Actions from the Git contribution', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-scm-policy-action-' });
    const remote = createBareGitRemoteFixture('happier-scm-policy-action-remote-');
    repositories.push(fixture.rootPath, remote.remotePath);
    runScmExecutable(fixture.rootPath, 'git', ['remote', 'add', 'origin', remote.remotePath]);
    runScmExecutable(fixture.rootPath, 'git', ['push', '-u', 'origin', fixture.branchName]);
    await writeFile(join(fixture.rootPath, 'local.txt'), 'preserved local work\n');

    await expect(executeScmActionOperation({
      actionId: 'scm.remote.pull',
      input: { cwd: fixture.rootPath, dirtyPolicy: 'autostash', reconcile: 'rebase' },
      registry, workingDirectory: fixture.rootPath,
    })).resolves.toMatchObject({ success: true, outcome: { kind: 'succeeded' } });
    expect(runScmExecutable(fixture.rootPath, 'git', ['status', '--porcelain'])).toBe('?? local.txt');
    expect(runScmExecutable(fixture.rootPath, 'git', ['stash', 'list'])).toBe('');

    await expect(executeScmActionOperation({
      actionId: 'scm.remote.push',
      input: {
        cwd: fixture.rootPath, remote: 'origin', branch: fixture.branchName,
        pushMode: 'force_with_lease', expectedRemoteOid: fixture.headCommit,
      },
      registry, workingDirectory: fixture.rootPath,
    })).resolves.toMatchObject({ success: true, outcome: { kind: 'succeeded' } });
    expect(runScmExecutable(remote.remotePath, 'git', ['rev-parse', `refs/heads/${fixture.branchName}`])).toBe(fixture.headCommit);
  });

  it.each([
    { surface: 'agent', actionId: 'scm.change.include', moved: false },
    { surface: 'agent', actionId: 'scm.change.discard', moved: false },
    { surface: 'mcp', actionId: 'scm.change.discard', moved: false },
    { surface: 'agent', actionId: 'scm.change.discard', moved: true },
  ] as const)('waits for delayed $surface approval of $actionId (moved=$moved) and settles its real Git result', async ({ surface, actionId, moved }) => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-scm-action-' });
    repositories.push(fixture.rootPath);
    const file = join(fixture.rootPath, fixture.trackedPath);
    const before = Array.from({ length: 40 }, (_, index) => `line ${index + 1}\n`).join('');
    await writeFile(file, before);
    runScmExecutable(fixture.rootPath, 'git', ['commit', '-am', 'discovery base']);
    const changed = before.replace('line 3\n', 'person change\n').replace('line 30\n', 'own change\n');
    await writeFile(file, changed);
    const sessionId = 'c111111111111111111111111';
    const machineId = 'machine-action-test';
    const serverApiUrl = 'https://scm-action-approval.test';
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'account-action-test' })).toString('base64url')}.signature`, encryption: null };
    const session = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadataLayoutVersion: 1, share: null,
      metadata: JSON.stringify({ v: 1, agentPresentation: { agentId: 'codex' } }),
      ownerMetadata: { t: 'plain', v: { v: 1, workspace: { path: fixture.rootPath, machineId } } } });
    // Replace only Home HTTP transport; replay identity, Account eligibility,
    // Session locality and the blocking approval coordinator remain real.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.origin === serverApiUrl && url.pathname === '/v1/features') {
        return Response.json(FeaturesResponseSchema.parse({ features: {},
          capabilities: { serverIdentity: { serverIdentityId: 'srv_scm_action_approval' } } }));
      }
      throw new Error(`Unexpected Home HTTP request: ${url}`);
    });
    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      if (String(url) === `${serverApiUrl}/v1/account/profile`) {
        return { status: 200, data: AccountProfileSchema.parse({ id: 'account-action-test' }) };
      }
      if (String(url) === `${serverApiUrl}/v1/account/encryption/currentness`) {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
      }
      if (String(url) === `${serverApiUrl}/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
      if (String(url) === `${serverApiUrl}/v2/account/settings`) {
        return { status: 200, data: AccountSettingsV2GetResponseSchema.parse({ content: { t: 'plain', v: {} }, version: 1 }) };
      }
      throw new Error(`Unexpected Home HTTP request: ${String(url)}`);
    });
    vi.spyOn(axios, 'request').mockImplementation(async (config) => {
      if (config.method === 'POST' && String(config.url) === `${serverApiUrl}${ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1}`) {
        return { status: 200, data: { tokens: [] } };
      }
      throw new Error(`Unexpected Home HTTP request: ${String(config.url)}`);
    });
    // The running host has loaded its Account policy before accepting Actions.
    await runWithServerHttpBaseUrl(serverApiUrl, () => bootstrapAccountSettingsContext({
      credentials, mode: 'blocking', refresh: 'force',
    }));
    const isApprovalExecutionOriginCurrent = createDaemonApprovalExecutionOriginCurrentnessFromCredentials({
      credentials, machineId, serverId: configuration.activeServerId, serverApiUrl,
    });
    expect(isApprovalExecutionOriginCurrent).toBeDefined();
    let approved = false;
    let requestedAction: string | undefined;
    const approvalCoordinator = createBlockingApprovalCoordinator();
    let ready!: (value: Parameters<typeof approvalCoordinator.resolveBlockingDecision>[0]) => void;
    const waiting = new Promise<Parameters<typeof approvalCoordinator.resolveBlockingDecision>[0]>(resolve => { ready = resolve; });
    const unused = async (): Promise<never> => { throw new Error('Unrelated Action dependency was invoked'); };
    const operation = new AbortController();
    const executor = createActionExecutor({
      executionRunStart: unused, executionRunList: unused, executionRunGet: unused,
      detachedExecutionRunSend: unused, executionRunStop: unused, executionRunAction: unused, executionRunWait: unused,
      sessionOpen: unused, sessionFork: unused, sessionRollback: unused, sessionSpawnNew: unused,
      pathsListRecent: unused, machinesList: unused, serversList: unused, reviewEnginesList: unused,
      agentsBackendsList: unused, agentsModelsList: unused, sessionSendMessage: unused,
      sessionPermissionRespond: unused, sessionUserActionAnswer: unused, sessionTargetPrimarySet: unused,
      sessionTargetTrackedSet: unused, sessionList: unused, sessionActivityGet: unused,
      resetGlobalVoiceAgent: unused,
      sessionModeSet: unused, sessionModesList: unused,
      daemonMemorySearch: unused, daemonMemoryGetWindow: unused, daemonMemoryEnsureUpToDate: unused,
      isApprovalExecutionOriginCurrent,
      // The daemon keeps its own running operation alive while the person decides; an Agent's Session request returns at once.
      hostActionApprovalLifetime: { operationId: 'scm-operation', signal: operation.signal },
      // These are durable-artifact and human-decision transport boundaries.
      // The Action admission and live blocking coordinator remain real.
      approvalsCreate: async ({ request }) => {
        requestedAction = request.actionId;
        expect(runScmExecutable(fixture.rootPath, 'git', ['diff', '--cached', '--name-only'])).toBe('');
        return { artifactId: 'git-action-approval' };
      },
      approvalsUpdate: async () => ({ ok: true }),
      approvalsWaitForDecision: async ({ artifactId, request, signal }) => {
        const pending = approvalCoordinator.waitForDecision({ artifactId, request, ...(signal ? { signal } : {}) });
        ready({ artifactId, request: { ...request, status: 'approved', decision: { kind: 'approve', decidedAtMs: Date.now() } }, decision: 'approve' });
        const decision = await pending;
        if (!('actionId' in decision.request)) throw new Error('Expected a canonical Action approval decision');
        return { ...decision, request: ApprovalRequestSchema.parse(decision.request) };
      },
      scmActionExecute: async ({ actionId, input }) => {
        if (actionId !== 'scm.diff.file') expect(approved).toBe(true);
        return executeScmActionOperation({ actionId, input, registry, workingDirectory: fixture.rootPath });
      },
    });

    const context = { surface, authority: 'account_automation' as const, serverId: configuration.activeServerId,
      actionRequestId: 'scm-include-action-test',
      defaultSessionId: sessionId, defaultSessionMachineId: machineId };
    const bridge = createActionToolExecutorBridge({ surface, executor: {
      execute: (id, input, toolContext) => executor.execute(id, input, { ...context, ...toolContext, signal: operation.signal,
        actionCaller: { kind: 'host' }, operationAcceptance: { operationId: 'scm-operation', actionId: id, accept() {} } }),
    } });
    const server = new McpServer({ name: 'happier', version: '1' });
    registerHappierMcpBuiltInTools(server, { sessionId, sessionMachineId: machineId, workingDirectory: fixture.rootPath, surface,
      deps: { ...bridge, changeTitle: unused, resolveActionOptions: args => bridge.resolveActionOptions(args, sessionId) } });
    // Replace only the Agent process connection; MCP dispatch, approval, SCM
    // registration, content-key projection and Git operations all remain real.
    const client = new Client({ name: 'scm-discovery-agent', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    onTestFinished(async () => { await client.close(); await server.close(); approvalCoordinator.dispose(); });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const execute = async (id: string, input: unknown): Promise<unknown> => {
      const result = CallToolResultSchema.parse(await callMcpToolWithResolvedTimeout({ client, toolName: 'action_execute', args: { actionId: id, input } }));
      const content = result.content.find(item => item.type === 'text');
      if (!content || content.type !== 'text') throw new Error('Missing MCP Action result');
      const value: unknown = JSON.parse(content.text);
      expect(result.isError).not.toBe(true);
      return value;
    };
    const diff = ScmDiffFileResponseSchema.parse(await execute('scm.diff.file', { cwd: fixture.rootPath, path: fixture.trackedPath, area: 'both' }));
    expect(diff).toMatchObject({ success: true, reviewUnits: expect.any(Array) });
    // Read the proposed projection as a consumer without a cast or requiring
    // the producer type to exist before this regression earns its first RED.
    const { reviewUnits } = z.object({ reviewUnits: z.array(z.object({ key: z.string() })) }).parse(diff);
    expect(reviewUnits).toHaveLength(2);
    if (actionId === 'scm.change.include') {
      const pending = ScmDiffFileResponseSchema.parse(await execute('scm.diff.file', { cwd: fixture.rootPath, path: fixture.trackedPath }));
      expect(pending.success).toBe(true);
      expect(pending).not.toHaveProperty('reviewUnits');
    }
    const ownKey = reviewUnits[1]!.key;
    const input = actionId === 'scm.change.include' ? { cwd: fixture.rootPath, paths: [fixture.trackedPath] }
      : { cwd: fixture.rootPath, entries: [{ path: fixture.trackedPath, kind: 'comparison',
        against: { source: { kind: 'workingTree' } }, changeKeys: [ownKey], includeUndo: true }] };
    let settled = false;
    const execution = execute(actionId, input).then(result => { settled = true; return result; });
    const decision = await Promise.race([waiting, execution.then(() => { throw new Error('Action returned before approval'); })]);
    expect(await readFile(file, 'utf8')).toBe(changed);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(settled).toBe(false);
    expect(approvalCoordinator.getLiveWaiterCount(decision.artifactId)).toBe(1);
    vi.useRealTimers();
    if (moved) await writeFile(file, changed.replace('own change\n', 'changed again\n'));
    approved = true;
    expect(await approvalCoordinator.resolveBlockingDecision(decision)).toEqual({ resolved: true });
    const result = await execution;

    expect(requestedAction).toBe(actionId);
    if (moved) {
      expect(ScmChangeDiscardResponseSchema.parse(result)).toMatchObject({ success: false, errorCode: 'CHANGE_MOVED_ON' });
      expect(await readFile(file, 'utf8')).toBe(changed.replace('own change\n', 'changed again\n'));
    } else if (actionId === 'scm.change.include') {
      expect(result).toMatchObject({ success: true });
      expect(runScmExecutable(fixture.rootPath, 'git', ['diff', '--cached', '--name-only'])).toBe(fixture.trackedPath);
    } else {
      expect(result).toMatchObject({ success: true, entries: [{ status: 'reverted' }] });
      expect(await readFile(file, 'utf8')).toBe(before.replace('line 3\n', 'person change\n'));
      expect(runScmExecutable(fixture.rootPath, 'git', ['diff', '--cached', '--name-only'])).toBe('');
    }
  });

  it('projects only the legacy RPC outer failure code while retaining the canonical outcome', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-scm-compat-' });
    repositories.push(fixture.rootPath);
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'Requires signing\n');
    runScmExecutable(fixture.rootPath, 'git', ['add', fixture.trackedPath]);
    runScmExecutable(fixture.rootPath, 'git', ['config', 'commit.gpgSign', 'true']);
    runScmExecutable(fixture.rootPath, 'git', ['config', 'gpg.program', 'happier-test-signing-program-that-does-not-exist']);
    const request = { cwd: fixture.rootPath, message: 'Signing fails' };
    const base = { actionId: 'scm.commit.create' as const, registry, workingDirectory: fixture.rootPath };
    await expect(executeScmActionOperation({ ...base, input: request, rpcCompatibility: true })).resolves.toMatchObject({
      success: false, errorCode: 'COMMAND_FAILED', outcome: { kind: 'failed', errorCode: 'COMMIT_SIGNING_FAILED' },
    });
    for (const input of [request, { ...request, outcomeVersion: 1 }]) {
      await expect(executeScmActionOperation({ ...base, input, ...(input === request ? {} : { rpcCompatibility: true as const }) })).resolves.toMatchObject({
        success: false, errorCode: 'COMMIT_SIGNING_FAILED', outcome: { kind: 'failed', errorCode: 'COMMIT_SIGNING_FAILED' },
      });
    }
  });

  it('projects a new operation kind only on the legacy outer RPC state', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-scm-state-compat-' });
    repositories.push(fixture.rootPath);
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'middle\n');
    runScmExecutable(fixture.rootPath, 'git', ['commit', '-am', 'middle']);
    const middle = runScmExecutable(fixture.rootPath, 'git', ['rev-parse', 'HEAD']);
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'last\n');
    runScmExecutable(fixture.rootPath, 'git', ['commit', '-am', 'last']);
    expect(() => runScmExecutable(fixture.rootPath, 'git', ['revert', '--no-edit', middle])).toThrow();
    const handlers = new Map<string, RpcHandler>();
    registerScmHandlers({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, fixture.rootPath, { registry });
    const status = handlers.get(RPC_METHODS.SCM_STATUS_SNAPSHOT);
    if (!status) throw new Error('Status handler was not registered');
    const [legacyStatus, richStatus] = await Promise.all([
      status({ cwd: fixture.rootPath }),
      status({ cwd: fixture.rootPath, operationStateVersion: 1, outcomeVersion: 1 }),
    ]);
    expect(legacyStatus).toMatchObject({ snapshot: { operationState: null } });
    expect(richStatus).toMatchObject({ snapshot: { operationState: { kind: 'revert' } } });
    await expect(status({ cwd: fixture.rootPath })).resolves.toMatchObject({ snapshot: { operationState: null } });
    await expect(status({ cwd: fixture.rootPath, operationStateVersion: 1, outcomeVersion: 1 })).resolves.toMatchObject({ snapshot: { operationState: { kind: 'revert' } } });
    const base = { actionId: 'scm.branch.operation.continue' as const, registry, workingDirectory: fixture.rootPath, rpcCompatibility: true as const };
    const input = { cwd: fixture.rootPath, operation: 'revert' };
    await expect(executeScmActionOperation({ ...base, input })).resolves.toMatchObject({
      success: false, operationState: null, outcome: { repositoryState: { operation: { kind: 'revert' } } },
    });
    await expect(executeScmActionOperation({ ...base, input: { ...input, outcomeVersion: 1 } })).resolves.toMatchObject({
      success: false, operationState: { kind: 'revert' }, outcome: { repositoryState: { operation: { kind: 'revert' } } },
    });
  });
});
