import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { SessionDirectoryIntentV1 } from '@happier-dev/protocol/sessions/creation/sessionDirectoryIntentV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { ScmRepositoryCloneSourceV1 } from '@happier-dev/protocol/scm/repositoryClone';
import type { OpenProjectInputV1 } from '@happier-dev/protocol/projects/openProjectV1';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { SESSION_PROJECT_FILES_OPEN_CHILDREN_V1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import type { SessionProjectFilesV1 } from '@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1';
import { openSandboxCopySource, prepareEnrolledSessionProjectFiles, resolveSessionProjectFiles } from './prepareEnrolledSessionProjectFiles';
import { computeWorkspaceSyncPolicyDigest } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';

const target = { serverId: 'home', machineId: 'remote' };
const source = { target: { serverId: 'home', machineId: 'original' }, directory: '/chosen/dirty-project' };
const sourceWorkspace = { serverId: 'home', workspaceId: 'original-workspace', machineId: 'original', rootPath: source.directory };
const targetWorkspace = { serverId: 'home', workspaceId: 'remote-workspace', machineId: 'remote', rootPath: '/remote/managed/new-session' };
const targetCloneWorkspace = { ...targetWorkspace, workspaceId: 'remote-checkout', rootPath: `${targetWorkspace.rootPath}/repository` };
const context: ActionExecutorContext = { authority: 'present_user', surface: 'ui', serverId: 'home',
  runtimeAccountId: 'owner', actionRequestId: 'copy-draft', actionCaller: { kind: 'host' }, bypassApprovals: true,
  actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }) };

const cloneSource = { source: { provider: { id: 'happier.scm.forge.github/github', kind: 'github' as const, displayName: 'GitHub', baseUrl: 'https://github.com' },
  repository: { nameWithOwner: 'owner/original' }, protocol: 'https' as const }, branch: 'feature/original' };

async function run(choice?: SessionProjectFilesV1, sourceRefusal?: string, facts: ScmRepositoryCloneSourceV1 = cloneSource, noRepository = false) {
  const requests: OpenProjectInputV1[] = [];
  const input = SessionSpawnNewInputV2Schema.parse({ executionTarget: target,
    directory: { kind: 'path', path: source.directory },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    sessionPlacement: { kind: 'machine', target, projectFilesSource: source, ...(choice ? { projectFiles: choice } : {}) },
  });
  const executor = createActionExecutor({
    // Machine Project Open dispatch is the network boundary. Reviewed child
    // declarations, authorization scope, normalization and Session orchestration stay real.
    projectsOpen: async request => {
      requests.push(request);
      if (request.machineId === source.target.machineId && sourceRefusal) return { kind: 'refused', code: sourceRefusal };
      const workspace = request.machineId === source.target.machineId ? sourceWorkspace
        : request.materialization.kind === 'clone' ? targetCloneWorkspace : targetWorkspace;
      return { kind: 'opened', workspace, directory: workspace.rootPath, setup: 'notRequired', ...(request.machineId === source.target.machineId && 'cloneSource' in request ? { cloneSource: facts } : {}),
        ...(noRepository && request.machineId === source.target.machineId ? { noRepository: true as const } : {}) };
    },
    sessionSpawnNew: async args => {
      if (!choice || choice.kind !== 'git_clone' || !choice.source || !choice.branch) {
        // Spawn authority on the remote Machine cannot substitute another source.
        const unauthorizedSource = await args.context!.hostReviewedChild!.invoke({
          ...SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.source,
          input: projectNativeJsonValueForTransport({ serverId: 'home', machineId: 'another-persons-machine',
            source: { kind: 'folder', path: source.directory }, materialization: { kind: 'attach' } }),
        });
        expect(unauthorizedSource).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
        for (const extra of [{ subdir: 'another-folder' }, { source: { kind: 'folder', path: '/another-folder' } }]) {
          expect(await args.context!.hostReviewedChild!.invoke({ ...SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.source,
            input: projectNativeJsonValueForTransport({ ...source.target, source: { kind: 'folder', path: source.directory },
              materialization: { kind: 'attach' }, cloneSource: true, ...extra }),
          })).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
        }
      }
      const prepared = await prepareEnrolledSessionProjectFiles({ placement: args.sessionPlacement,
        executionTarget: args.executionTarget, targetDirectory: targetWorkspace.rootPath,
        invokeReviewedChild: args.context!.hostReviewedChild!.invoke });
      if (!prepared.ok) return prepared;
      expect(prepared).toMatchObject({ directory: choice?.kind === 'git_clone'
        ? targetCloneWorkspace.rootPath : targetWorkspace.rootPath,
      workspace: choice?.kind === 'git_clone' ? targetCloneWorkspace : targetWorkspace });
      if (choice?.kind !== 'git_clone') expect(prepared.sourceWorkspace).toEqual(sourceWorkspace);
      if (choice?.kind === 'git_clone') expect(prepared).toMatchObject({ managedGitCheckout: {
        repository: { kind: 'github', repository: prepared.projectFiles?.kind === 'git_clone'
          ? prepared.projectFiles.source.repository.nameWithOwner.toLowerCase() : undefined }, targetWorkspace: targetCloneWorkspace,
        checkoutPath: targetCloneWorkspace.rootPath,
      } });
      return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
    },
  });
  return { result: await executor.execute('session.spawn_new', input, context), requests };
}

describe('enrolled remote Session Project files', () => {
  it('starts No folder in the allocated directory without requesting Project Open', async () => {
    const prepared = await prepareEnrolledSessionProjectFiles({
      placement: { kind: 'machine', target, projectFiles: { kind: 'none' }, projectFilesSource: source },
      executionTarget: target, targetDirectory: targetWorkspace.rootPath,
    });
    expect(prepared).toEqual({ ok: true, directory: targetWorkspace.rootPath });
  });
  it('starts without files when a computer clones the folder and nobody chose a folder', async () => {
    expect(await resolveSessionProjectFiles({ projectFiles: { kind: 'git_clone' },
      placement: { kind: 'preset', homeId: 'home', presetId: 'sandbox' } })).toEqual({ ok: true, projectFiles: { kind: 'none' } });
    const start = (directory: SessionDirectoryIntentV1) => resolveSessionProjectFiles({ projectFiles: { kind: 'git_clone' }, directory });
    for (const directory of [{ kind: 'managed' }, { kind: 'path', path: '~' }, { kind: 'path', path: homedir() }] as const) {
      expect(await start(directory)).toEqual({ ok: true, projectFiles: { kind: 'none' } });
    }
    // A named folder the clone can't be taken from is refused, never ignored.
    expect(await start({ kind: 'path', path: join(homedir(), 'project') })).toMatchObject({ ok: false, errorCode: 'source_unavailable' });
  });
  it.each(['copy_once', 'sync'] as const)('uses the selected Included policy through reviewed %s materialization', async kind => {
    const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: ['private/**'], extraIncludePatterns: ['build/result.txt'] };
    const contentPolicy = { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) };
    const choice: SessionProjectFilesV1 = kind === 'copy_once' ? { kind, contentPolicy }
      : { kind, mode: 'keep_both_in_sync', contentPolicy };
    const { result, requests } = await run(choice);
    expect(result).toMatchObject({ ok: true });
    expect(requests[1]).toMatchObject({ materialization: { kind: 'sync', workspaceAction: { contentPolicy } } });
  });
  it('drops inactive includes from a saved whole-folder policy sent for a Session copy', async () => {
    const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: ['.env.local'] };
    const contentPolicy = { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) };
    const copy = { kind: 'copy_once' as const, contentPolicy };
    const { result, requests } = await run(copy);
    expect(result).toMatchObject({ ok: true });
    const effective = { ...policy, extraIncludePatterns: [] };
    const expected = { ...effective, policyDigest: computeWorkspaceSyncPolicyDigest(effective) };
    expect(requests[1]).toMatchObject({ materialization: { workspaceAction: { contentPolicy: expected } } });

    const opened = await openSandboxCopySource({ projectFiles: copy,
      placement: { kind: 'machine', target, projectFilesSource: source },
      invokeReviewedChild: async () => ({ ok: true, result: { kind: 'opened', workspace: sourceWorkspace,
        directory: source.directory, setup: 'notRequired' } }) });
    expect(opened.projectFiles).toMatchObject({ kind: 'copy_once', contentPolicy: expected });
  });

  it('copies the captured source through Project Open and starts in the materialized target, without a persistent relationship', async () => {
    const { result, requests } = await run();
    expect(result).toMatchObject({ ok: true, result: { type: 'pending' } });
    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({ machineId: 'original', source: { kind: 'folder', path: source.directory },
      materialization: { kind: 'attach' } });
    expect(requests[1]).toMatchObject({ machineId: 'remote', source: { kind: 'workspace', checkout: sourceWorkspace },
      materialization: { kind: 'sync', targetPath: targetWorkspace.rootPath,
        workspaceAction: { kind: 'copy_once', contentPolicy: { selection: 'git_worktree' } } } });
  });

  it('copies all of a folder that belongs to no repository', async () => {
    const { result, requests } = await run(undefined, undefined, undefined, true);
    expect(result).toMatchObject({ ok: true });
    const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    expect(requests[1]).toMatchObject({ materialization: { workspaceAction: { kind: 'copy_once',
      contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) } } } });
  });

  it.each([true, false])('names what a sandbox on this computer copies (folder without a repository: %s)', async noRepository => {
    const opened = await openSandboxCopySource({ projectFiles: { kind: 'copy_once' },
      placement: { kind: 'machine', target, projectFilesSource: source },
      invokeReviewedChild: async () => ({ ok: true, result: { kind: 'opened', workspace: sourceWorkspace,
        directory: source.directory, setup: 'notRequired', ...(noRepository ? { noRepository: true } : {}) } }) });
    expect(opened).toMatchObject({ projectFilesSourceWorkspace: sourceWorkspace, projectFiles: { kind: 'copy_once' } });
    expect(opened.projectFiles).toEqual(noRepository
      ? { kind: 'copy_once', contentPolicy: expect.objectContaining({ selection: 'all_files' }) } : { kind: 'copy_once' });
  });

  it('materializes a guest copy on its controller and retains the guest for Bring changes back', async () => {
    const workspace = {
      v: 2, kind: 'managed', serverId: target.serverId, workspaceId: 'guest-ref', managedId: 'guest-id',
      controller: { machineId: target.machineId, installationId: 'guest-controller' },
      rootPath: targetWorkspace.rootPath,
    } as const;
    const input = SessionSpawnNewInputV2Schema.parse({
      executionTarget: target,
      directory: { kind: 'path', path: targetWorkspace.rootPath },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      sessionPlacement: {
        kind: 'machine', target, projectFilesSource: { kind: 'managed', workspace },
        projectFiles: { kind: 'copy_once' },
      },
    });
    const requests: OpenProjectInputV1[] = [];
    const executor = createActionExecutor({
      projectsOpen: async request => {
        requests.push(request);
        return {
          kind: 'opened', workspace: request.materialization.kind === 'attach' ? workspace : targetWorkspace,
          directory: targetWorkspace.rootPath, setup: 'notRequired',
        };
      },
      sessionSpawnNew: async args => {
        const prepared = await prepareEnrolledSessionProjectFiles({
          placement: args.sessionPlacement, executionTarget: args.executionTarget,
          targetDirectory: targetWorkspace.rootPath, invokeReviewedChild: args.context?.hostReviewedChild?.invoke,
        });
        if (!prepared.ok) return prepared;
        expect(prepared.projectFilesOrigin).toMatchObject({ sourceWorkspace: workspace, targetWorkspace });
        return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
      },
    });
    await expect(executor.execute('session.spawn_new', input, context)).resolves.toMatchObject({
      ok: true, result: { type: 'pending' },
    });
    expect(requests).toMatchObject([
      { ...target, source: { kind: 'workspace', workspaceId: workspace.workspaceId, checkout: workspace },
        materialization: { kind: 'attach' } },
      { ...target, source: { kind: 'workspace', workspaceId: workspace.workspaceId, checkout: workspace },
        materialization: { kind: 'sync', workspaceAction: { kind: 'copy_once' } } },
    ]);
  });

  it('stops before target materialization when the source Machine refuses admission', async () => {
    const { result, requests } = await run(undefined, 'machine_access_denied');
    expect(result).toMatchObject({ ok: false, errorCode: 'machine_access_denied' });
    expect(requests.map(request => request.machineId)).toEqual(['original']);
  });

  it.each(['keep_synced', 'keep_both_in_sync'] as const)('uses the incumbent persistent relationship for %s', async mode => {
    const { result, requests } = await run({ kind: 'sync', mode });
    expect(result).toMatchObject({ ok: true });
    expect(requests[1].materialization).toMatchObject({ kind: 'sync', workspaceAction: {
      kind: 'create_relationship', mode, flushBeforeCommit: true,
    } });
  });


  it.each(['both', 'repository', 'branch'] as const)('resolves deferred %s from the admitted original folder before cloning', async deferred => {
    const { result, requests } = await run({ kind: 'git_clone',
      ...(deferred === 'branch' ? { source: cloneSource.source } : {}),
      ...(deferred === 'repository' ? { branch: 'chosen/branch' } : {}),
    });
    expect(result).toMatchObject({ ok: true });
    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({ machineId: 'original', source: { kind: 'folder', path: source.directory },
      materialization: { kind: 'attach' }, cloneSource: true });
    expect(requests[1]).toMatchObject({ source: { kind: 'repository', selector: cloneSource.source },
      materialization: { initialCheckout: { branch: deferred === 'repository' ? 'chosen/branch' : cloneSource.branch } } });
  });

  it.each([
    { facts: { source: null, branch: 'main' }, code: 'project_files_clone_source_unavailable' },
    { facts: { source: cloneSource.source, branch: null }, code: 'ref_unavailable' },
  ])('refuses unavailable inherited clone facts with $code before target effects', async ({ facts, code }) => {
    const { result, requests } = await run({ kind: 'git_clone' }, undefined, facts);
    expect(result).toMatchObject({ ok: false, errorCode: code });
    expect(requests.map(request => request.machineId)).toEqual(['original']);
  });

  it('retains source refusal and never materializes a target for deferred clone', async () => {
    const { result, requests } = await run({ kind: 'git_clone' }, 'workspace_managed_target_required');
    expect(result).toMatchObject({ ok: false, errorCode: 'workspace_managed_target_required' });
    expect(requests.map(request => request.machineId)).toEqual(['original']);
  });

  it('clones the selected branch inside the target with connected Account authentication and no local source read', async () => {
    const gitAccount = { service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' }, accountId: 'work' };
    const { result, requests } = await run({ kind: 'git_clone', branch: 'feature/project-files', gitAccount, source: {
      provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'owner/project', cloneUrl: 'https://github.com/owner/project.git' }, protocol: 'ssh',
    } });
    expect(result).toMatchObject({ ok: true });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ machineId: 'remote', source: { kind: 'repository', selector: { protocol: 'https' } },
      materialization: { kind: 'clone', destinationParentPath: targetWorkspace.rootPath,
        destinationDirectoryName: 'repository', initialCheckout: { branch: 'feature/project-files' }, authentication: 'connected_account',
        managedSessionCheckout: true, gitAccount } });
  });

  it('carries the exact App installation and repository into the reviewed Project Open child', async () => {
    const gitHubApp = { installationId: 'installation-1', repositoryId: 42 };
    const { result, requests } = await run({ kind: 'git_clone', branch: 'main', gitHubApp, source: {
      provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'owner/project', cloneUrl: 'https://github.com/owner/project.git' }, protocol: 'https',
    } });
    expect(result).toMatchObject({ ok: true });
    expect(requests[0]).toMatchObject({ materialization: { kind: 'clone', gitHubApp } });
  });
});
