import { createPlainProjectAccountRowsSnapshotFixture } from '@/workspaces/projectAccountRowsFixture.testkit';
import { describe, expect, it } from 'vitest';
import { access, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseProjectAccountSnapshotV1 } from '@happier-dev/protocol/projects/projectAccountSnapshotV1';
import { isManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { createWorkspaceSyncHandoffAdapter, materializeWorkspaceSyncForOpen, type PrepareWorkspaceSyncHandoffInput, type WorkspaceSyncPrivateWorkspaceResolution } from './workspaceSyncHandoffAdapter';
import { createWorkspaceSyncRelationshipOwner, WorkspaceSyncPreparationRefusal } from './workspaceSyncRelationshipOwner';
import { WorkspaceSyncController } from './workspaceSyncController';
import { createWorkspaceSyncMutagenAdapter } from './workspaceSyncMutagenAdapter';
import { createWorkspaceRootOwnershipManager } from './workspaceSyncRootOwnership';
import { computeWorkspaceSyncPolicyDigest } from './workspaceSyncTypes';
import { deriveWorkspaceSyncEndpointId, type MutagenControlCommandV1, type MutagenSessionSummaryV1 } from './transport/workspaceSyncBrokerProtocol';
import type { ActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';

describe('native Workspace Sync handoff', () => {
  it('resolves SOURCE rows only in their retained operation and refuses missing rows in that Account', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'workspace-sync-source-scope-'));
    const controller = new WorkspaceSyncController({
      adapter: createWorkspaceSyncMutagenAdapter({ resolveWorkspaceRef: () => null, send: async () => {
        throw new Error('Resolving captured rows must not start the native process');
      } }), lifecycle: { start: async () => undefined, stop: async () => undefined },
      localMachineId: 'controller', localServerId: 'home', resolveWorkspaceRef: () => null,
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(directory, 'locks') }),
    });
    const adapter = createWorkspaceSyncHandoffAdapter({ sync: controller, bootstrap: async () => {
      throw new Error('Resolving captured rows must not bootstrap a checkout');
    } });
    const resolveSource: (workspaceRefId: string, serverId: string, operationId?: string) =>
      WorkspaceSyncPrivateWorkspaceResolution = adapter.resolvePrivateWorkspaceRef!;
    const source = { id: 'same-row', serverId: 'home', machineId: 'controller', rootPath: join(directory, 'source'), createdAtMs: 1 };
    const other = { ...source, rootPath: join(directory, 'other-account') };
    const otherOnly = { ...other, id: 'other-account-only' };
    for (const [operationId, accountId, workspace] of [['source-copy', 'source-owner', source],
      ['other-copy', 'other-owner', other]] as const) {
      const workspaceRefs = accountId === 'other-owner' ? [workspace, otherOnly] : [workspace];
      const snapshot: ActiveProjectAccountRowsSnapshot = createPlainProjectAccountRowsSnapshotFixture({ workspaceRefs, relationships: [],
        organizations: [], rows: [], graphRevision: 'absent', loadedAtMs: 1, scopeKey: accountId });
      adapter.retainPrivateExecution!({ input: { operationId, action: { kind: 'none' }, sourceMachineId: 'controller',
        sourceRootPath: workspace.rootPath, targetMachineId: 'controller', targetRootPath: workspace.rootPath }, execution: {
        credentials: { token: accountId, encryption: null }, accountRowsCustody: { serverId: 'home', accountId,
          serverHttpBaseUrl: 'https://home.invalid', isCurrent: async () => true }, getSnapshot: () => snapshot,
        assertTransferCurrent: async () => undefined, release: async () => undefined,
      } });
    }
    try {
      expect(resolveSource('same-row', 'home')).toEqual({ kind: 'unavailable' });
      expect(resolveSource('same-row', 'home', 'source-copy')).toEqual({ kind: 'resolved', workspace: source });
      expect(resolveSource('same-row', 'home', 'other-copy')).toEqual({ kind: 'resolved', workspace: other });
      expect(resolveSource('missing-row', 'home', 'source-copy')).toEqual({ kind: 'unavailable' });
      expect(resolveSource('other-account-only', 'home', 'source-copy')).toEqual({ kind: 'unavailable' });
      expect(resolveSource('other-account-only', 'home', 'other-copy')).toEqual({ kind: 'resolved', workspace: otherOnly });
      expect(resolveSource('same-row', 'home', 'unknown-operation')).toEqual({ kind: 'unowned' });
      await adapter.bindPrivateExecutionRelationship!('source-copy', 'retained-link');
      expect(resolveSource('same-row', 'home', 'retained-link')).toEqual({ kind: 'resolved', workspace: source });
      await adapter.bindPrivateExecutionRelationship!('other-copy', 'retained-link');
      expect(resolveSource('same-row', 'home', 'retained-link')).toEqual({ kind: 'unavailable' });
      expect(resolveSource('other-account-only', 'home', 'retained-link')).toEqual({ kind: 'unavailable' });
    } finally {
      await adapter.releaseAllPrivateExecutions!();
      await controller.shutdown();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it('preserves the link refusal when releasing the retained private execution also fails', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'workspace-sync-refused-release-'));
    const sourceRootPath = join(directory, 'source');
    const destination = join(directory, 'destination');
    const workspaceRefs = [
      { id: 'source-ref', serverId: 'home', machineId: 'source', rootPath: sourceRootPath, createdAtMs: 1 },
      { id: 'target-ref', serverId: 'home', machineId: 'target', rootPath: destination, createdAtMs: 1 },
    ];
    let snapshot = parseProjectAccountSnapshotV1({ workspaceRefs });
    const refusal = Object.assign(new Error('Target refused writer admission'), { code: 'forbidden', effectAttempted: false });
    const nativeEffect = async (): Promise<never> => { throw new Error('Refusal must precede native effects'); };
    const resolveWorkspaceRef = (id: string) => snapshot.workspaceRefs.find(ref => ref.id === id) ?? null;
    const controller = new WorkspaceSyncController({
      adapter: createWorkspaceSyncMutagenAdapter({ resolveWorkspaceRef, send: nativeEffect }),
      lifecycle: { start: nativeEffect, stop: async () => undefined }, localMachineId: 'source', localServerId: 'home',
      resolveWorkspaceRef, rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(directory, 'locks') }),
    });
    const owner = createWorkspaceSyncRelationshipOwner({ localMachineId: 'source', readProjectSnapshot: async () => snapshot,
      mutateProjectSnapshot: async mutate => {
        snapshot = parseProjectAccountSnapshotV1(await mutate(snapshot));
        return { status: 'applied', snapshot, version: 1 };
      },
      waitForProjectReconciliation: async () => undefined,
      ensureRelationship: async () => { throw refusal; }, flushRelationship: nativeEffect,
      terminateRelationshipRuntime: async () => undefined, commitRelationshipTarget: nativeEffect,
    });
    const adapter = createWorkspaceSyncHandoffAdapter({ sync: controller, relationshipOwner: owner,
      localMachineId: 'source', bootstrap: nativeEffect });
    const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const input: PrepareWorkspaceSyncHandoffInput = { operationId: 'refused-release', accountServerId: 'home', sourceMachineId: 'source',
      sourceRootPath, targetMachineId: 'target', targetRootPath: destination, action: { kind: 'create_relationship',
        mode: 'keep_synced', contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) }, flushBeforeCommit: true } };
    let refuseRelease = true;
    adapter.retainPrivateExecution!({ input, execution: { credentials: { token: 'owner', encryption: null },
      accountRowsCustody: { serverId: 'home', serverHttpBaseUrl: 'https://home.invalid', accountId: 'owner', isCurrent: async () => true },
      assertTransferCurrent: async () => undefined,
      release: async () => { if (refuseRelease) throw Object.assign(new Error('Native release refused'), { code: 'EBUSY' }); },
    } });
    try {
      const result = adapter.prepare(input);
      await expect(result).rejects.toBeInstanceOf(WorkspaceSyncPreparationRefusal);
      await expect(result).rejects.toMatchObject({ code: 'forbidden', cause: refusal });
      expect(snapshot.relationships).toEqual([]);
    } finally {
      refuseRelease = false;
      await adapter.releaseAllPrivateExecutions!();
      await controller.shutdown();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it('carries the native link refusal across failed TARGET custody release', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'workspace-sync-target-release-'));
    const sourceRootPath = join(directory, 'source');
    const targetRootPath = join(directory, 'target');
    await mkdir(sourceRootPath);
    const workspaceRefs = [
      { id: 'source-ref', serverId: 'home', machineId: 'source', rootPath: sourceRootPath, createdAtMs: 1 },
      { id: 'target-ref', serverId: 'home', machineId: 'target', rootPath: targetRootPath, createdAtMs: 1 },
    ];
    const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const relationship = { v: 1 as const, relationshipId: 'retained-link', controllerMachineId: 'source',
      alphaWorkspaceRefId: 'source-ref', betaWorkspaceRefId: 'target-ref', mode: 'keep_synced' as const,
      contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) }, enabled: true, createdAtMs: 1, updatedAtMs: 1 };
    const resolveWorkspaceRef = (id: string) => workspaceRefs.find(ref => ref.id === id) ?? null;
    const failureCause = { phase: 'workspace_sync.target.admit', errorClass: 'Error', errorCode: 'stream_limit', httpStatus: null };
    const refusal = Object.assign(new Error('TARGET has reached its stream limit'), { code: 'stream_limit', failureCause });
    const controller = new WorkspaceSyncController({
      adapter: createWorkspaceSyncMutagenAdapter({ resolveWorkspaceRef, send: async () => { throw refusal; } }),
      lifecycle: { start: async () => undefined, stop: async () => undefined },
      localMachineId: 'source', localServerId: 'home', resolveWorkspaceRef, resolveRelationshipDefinition: () => relationship,
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(directory, 'locks') }),
    });
    const adapter = createWorkspaceSyncHandoffAdapter({ sync: controller, bootstrap: async () => ({
      release: async () => {
        // The installed TARGET loses its connection as SOURCE aborts its prepare.
        throw Object.assign(new Error('TARGET disconnected'), { code: 'peer_unavailable' });
      },
    }) });
    try {
      const prepared = adapter.prepare({ operationId: 'transfer', action: { kind: 'relationship',
        relationshipId: relationship.relationshipId, flushBeforeCommit: true }, sourceMachineId: 'source', targetMachineId: 'target',
        sourceWorkspaceRefId: 'source-ref', targetWorkspaceRefId: 'target-ref', sourceRootPath, targetRootPath });
      await expect(prepared).rejects.toMatchObject({ code: 'stream_limit', failureCause });
    } finally {
      await controller.shutdown();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it.each(['managedId', 'machineId', 'installationId'] as const)('preserves ambiguity when a retained managed %s changes', async field => {
    const directory = await mkdtemp(join(tmpdir(), 'workspace-sync-native-identity-'));
    const controller = new WorkspaceSyncController({
      adapter: createWorkspaceSyncMutagenAdapter({ resolveWorkspaceRef: () => null, send: async () => {
        throw new Error('Resolving private refs must not start the native engine');
      } }), lifecycle: { start: async () => undefined, stop: async () => undefined },
      localMachineId: 'controller', localServerId: 'home', resolveWorkspaceRef: () => null,
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(directory, 'locks') }),
    });
    const adapter = createWorkspaceSyncHandoffAdapter({ sync: controller, bootstrap: async () => {
      throw new Error('Resolving retained Workspace identity must not bootstrap a checkout');
    } });
    const workspace = { v: 2 as const, kind: 'managed' as const, id: 'native', serverId: 'home', managedId: 'guest',
      controller: { machineId: 'controller', installationId: 'installation' }, rootPath: '/same/root', createdAtMs: 1 };
    const retain = (operationId: string, ref: typeof workspace) => {
      const snapshot: ActiveProjectAccountRowsSnapshot = createPlainProjectAccountRowsSnapshotFixture({ workspaceRefs: [ref], relationships: [],
        organizations: [], rows: [], graphRevision: 'absent', loadedAtMs: 1, scopeKey: 'reader' });
      adapter.retainPrivateExecution!({ input: { operationId, action: { kind: 'none' }, sourceMachineId: 'controller',
        sourceRootPath: ref.rootPath, targetMachineId: 'controller', targetRootPath: ref.rootPath }, execution: {
        credentials: { token: 'reader', encryption: null }, accountRowsCustody: { serverId: 'home', accountId: 'reader',
          serverHttpBaseUrl: 'https://home.invalid', isCurrent: async () => true }, getSnapshot: () => snapshot,
        assertTransferCurrent: async () => undefined, release: async () => undefined,
      } });
    };
    try {
      retain('first', workspace);
      retain('identical', { ...workspace });
      expect(adapter.resolvePrivateWorkspaceRef!('native', 'home')).toEqual({ kind: 'resolved', workspace });
      retain('changed', field === 'managedId' ? { ...workspace, managedId: 'other' }
        : { ...workspace, controller: { ...workspace.controller, [field]: 'other' } });
      expect(adapter.resolvePrivateWorkspaceRef!('native', 'home')).toEqual({ kind: 'unavailable' });
    } finally {
      await adapter.releaseAllPrivateExecutions!();
      await controller.shutdown();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it.each(['commit', 'abort', 'failed'] as const)('moves captured return bytes into the finite source lifetime before retiring the capture (%s)', async settlement => {
    const directory = await mkdtemp(join(tmpdir(), 'workspace-sync-return-capture-'));
    const stageRoot = join(directory, 'stage');
    await mkdir(stageRoot);
    const controller = new WorkspaceSyncController({
      adapter: createWorkspaceSyncMutagenAdapter({ resolveWorkspaceRef: () => null, send: async () => {
        throw new Error('Capturing source custody must not start the native engine');
      } }), lifecycle: { start: async () => undefined, stop: async () => undefined },
      localMachineId: 'controller', localServerId: 'home', resolveWorkspaceRef: () => null,
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(directory, 'locks') }),
    });
    const adapter = createWorkspaceSyncHandoffAdapter({ sync: controller, bootstrap: async () => {
      throw new Error('The remote target is unavailable');
    } });
    const captureInput: PrepareWorkspaceSyncHandoffInput = { operationId: 'capture', accountServerId: 'home',
      action: { kind: 'none' }, sourceMachineId: 'controller', sourceWorkspaceRefId: 'captured-source',
      sourceRootPath: stageRoot, targetMachineId: 'controller', targetRootPath: stageRoot };
    adapter.retainPrivateExecution!({ input: captureInput, execution: {
      credentials: { token: 'requester', encryption: null },
      ephemeralSource: { sessionId: 'session', workspace: { id: 'captured-source', serverId: 'home',
        machineId: 'controller', rootPath: stageRoot, createdAtMs: 1 } },
      accountRowsCustody: { serverId: 'home', accountId: 'reader', serverHttpBaseUrl: 'https://home.invalid',
        isCurrent: async () => true }, assertTransferCurrent: async () => undefined,
      release: async () => { await rm(stageRoot, { recursive: true, force: true }); },
    } });
    try {
      const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
      const copyInput: PrepareWorkspaceSyncHandoffInput = { ...captureInput, operationId: 'finite-copy',
        targetWorkspaceRefId: settlement === 'failed' ? 'target' : captureInput.sourceWorkspaceRefId,
        ...(settlement === 'failed' ? { targetMachineId: 'original', targetRootPath: '/private/return-stage' } : {}),
        action: { kind: 'copy_once', contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) } } };
      adapter.transferPrivateExecution!('capture', copyInput);
      await adapter.releasePrivateExecution!('capture');
      await expect(access(stageRoot)).resolves.toBeUndefined();
      expect(adapter.resolvePrivateExecution!({ operationId: 'capture' })).toBeNull();
      expect(adapter.resolvePrivateExecution!({ operationId: 'finite-copy' })?.execution.accountRowsCustody.accountId).toBe('reader');
      if (settlement === 'commit') await materializeWorkspaceSyncForOpen(adapter, copyInput);
      else if (settlement === 'failed') await expect(materializeWorkspaceSyncForOpen(adapter, copyInput)).rejects.toThrow('The remote target is unavailable');
      else await adapter.abort({ operationId: 'finite-copy' });
      await expect(access(stageRoot)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await adapter.releaseAllPrivateExecutions!();
      await controller.shutdown();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it.each(['accepted', 'refused'] as const)('settles a native Copy without traversing the guest root (%s)', async outcome => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-native-open-'));
    const hostRootPath = join(fixture, 'original');
    await mkdir(hostRootPath);
    const managed = { managedId: 'guest', controller: { machineId: 'controller', installationId: 'installed-controller' } };
    const sourceRootPath = hostRootPath;
    let snapshot = parseProjectAccountSnapshotV1({ workspaceRefs: [{ id: 'original', serverId: 'home',
      machineId: 'source',
      rootPath: sourceRootPath, createdAtMs: 1, projectKey: 'accepted-project' }] });
    const commands: MutagenControlCommandV1[] = [];
    const hostRoots: string[] = [];
    const released: string[] = [];
    const resolveWorkspaceRef = (id: string) => snapshot.workspaceRefs.find(ref => ref.id === id) ?? null;
    const endpointState = { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 };
    let session: MutagenSessionSummaryV1 = { identifier: 'native-copy', name: 'native-copy', labels: {},
      alpha: { protocol: 'external', host: deriveWorkspaceSyncEndpointId('native-copy', 'alpha'), path: '', state: endpointState },
      beta: { protocol: 'external', host: deriveWorkspaceSyncEndpointId('native-copy', 'beta'), path: '', state: endpointState },
      mode: 'one-way-safe', paused: false, status: 'watching', successfulCycles: 1, conflictCount: 0 };
    const sourceSync = new WorkspaceSyncController({
      adapter: createWorkspaceSyncMutagenAdapter({ resolveWorkspaceRef, send: async command => {
        // The native engine process is the boundary; adapters and graph owners stay real.
        commands.push(command);
        if (command.t === 'list') return { sessions: [], nextCursor: null };
        if (command.t === 'terminate') return null;
        if (command.t === 'create') session = { ...session, labels: command.session.labels };
        return session;
      } }),
      lifecycle: { start: async () => undefined, stop: async () => undefined },
      localMachineId: 'source', localServerId: 'home', resolveWorkspaceRef,
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      resolvePrivateWorkspaceRoot: async root => { hostRoots.push(root); return root; },
    });
    const unusedRelationshipEffect = async (): Promise<never> => { throw new Error('copy must not create a relationship'); };
    const relationshipOwner = createWorkspaceSyncRelationshipOwner({ localMachineId: 'source',
      readProjectSnapshot: async () => snapshot,
      mutateProjectSnapshot: async mutate => {
        snapshot = parseProjectAccountSnapshotV1(await mutate(snapshot));
        return { status: 'applied', version: 1, snapshot };
      },
      waitForProjectReconciliation: async () => undefined,
      ensureRelationship: unusedRelationshipEffect, flushRelationship: unusedRelationshipEffect,
      terminateRelationshipRuntime: unusedRelationshipEffect, commitRelationshipTarget: unusedRelationshipEffect,
      createId: () => 'native-target', nowMs: () => 2,
    });
    const source = createWorkspaceSyncHandoffAdapter({ sync: sourceSync, relationshipOwner, localMachineId: 'source',
      bootstrap: async input => {
        // Signed TARGET transport is the boundary. Its retained receiver resolves the native ref.
        expect(input.targetManaged).toEqual(managed);
        const targetWorkspace = resolveWorkspaceRef(input.targetWorkspaceRefId!);
        if (!targetWorkspace || !isManagedWorkspaceRefV2(targetWorkspace)) throw new Error('receiver locator was lost');
        if (outcome === 'refused') {
          throw Object.assign(new Error('Target refused the copy'), { code: 'workspace_root_in_use', effectAttempted: false });
        }
        return { targetWorkspace, release: async reason => { released.push(reason); } };
      },
    });
    const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const input: PrepareWorkspaceSyncHandoffInput = { operationId: 'native-copy', accountServerId: 'home',
      action: { kind: 'copy_once', contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) } },
      sourceMachineId: 'source', sourceWorkspaceRefId: 'original', sourceRootPath,
      targetMachineId: 'controller', targetRootPath: '/guest-only/repo', targetManaged: managed,
    };
    try {
      if (outcome === 'refused') {
        await expect(materializeWorkspaceSyncForOpen(source, input)).rejects.toMatchObject({ code: 'workspace_root_in_use' });
        expect(snapshot.workspaceRefs.map(ref => ref.id)).toEqual(['original']);
        expect(commands).toEqual([]);
        return;
      }
      await source.prepare(input);
      await expect(source.prepare({ ...input, targetManaged: { ...managed, managedId: 'another-guest' } }))
        .rejects.toMatchObject({ code: 'workspace_sync_operation_conflict' });
      await materializeWorkspaceSyncForOpen(source, input);
      expect(snapshot.workspaceRefs).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'native-target',
        kind: 'managed', managedId: 'guest', rootPath: '/guest-only/repo',
        projectKey: 'accepted-project' })]));
      expect(snapshot.workspaceRefs).toHaveLength(2);
      expect(commands.find(command => command.t === 'create')).toBeDefined();
      expect(released).toEqual(['commit']);
      expect(hostRoots).not.toContain('/guest-only/repo');
    } finally {
      await source.abort({ operationId: input.operationId });
      await sourceSync.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });
});
