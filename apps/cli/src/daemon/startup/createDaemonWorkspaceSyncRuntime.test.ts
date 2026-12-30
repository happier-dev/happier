import { createPlainProjectAccountRowsSnapshotFixture } from '@/workspaces/projectAccountRowsFixture.testkit';
import { MUTAGEN_ENGINE_VERSION } from '@happier-dev/cli-common/firstPartyRuntime';
import type { ActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { MachineWorkSummaryV1Schema } from '@happier-dev/protocol/machines/machineWorkSummaryV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { registerMachineWorkspaceSyncRpcHandlers } from '@/api/machine/rpcHandlers.workspaceSync';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import { access, mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import { deriveWorkspaceSyncEndpointId } from '@/workspaces/sync/transport/workspaceSyncBrokerProtocol';
import { computeWorkspaceSyncPolicyDigest } from '@/workspaces/sync/workspaceSyncTypes';
import type { WorkspaceSyncRelationshipV1 } from '@/workspaces/sync/workspaceSyncTypes';
import { createManagedActivityInventory } from '@/daemon/lifecycle/managedActivity';
import { projectMachineWorkSummary } from '@/daemon/machines/machineWorkSummary';
import {
  createDaemonWorkspaceSyncRuntime,
  type DaemonWorkspaceSyncRuntimeDependencies,
} from './createDaemonWorkspaceSyncRuntime';

const accountSocket = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('@/api/session/sockets', async importOriginal => ({
  ...await importOriginal<typeof import('@/api/session/sockets')>(),
  createUserScopedSocketConnection: accountSocket.open,
}));

const policyInput = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
const relationship = {
  v: 1 as const,
  relationshipId: 'relationship-1',
  controllerMachineId: 'machine-1',
  alphaWorkspaceRefId: 'alpha-ref',
  betaWorkspaceRefId: 'beta-ref',
  mode: 'keep_synced' as const,
  contentPolicy: { ...policyInput, policyDigest: computeWorkspaceSyncPolicyDigest(policyInput) },
  enabled: true,
  createdAtMs: 1,
  updatedAtMs: 1,
};

function session(overrides: Readonly<Record<string, unknown>> = {}) {
  return {
    identifier: 'mutagen-1', name: relationship.relationshipId,
    labels: {
      'external.owner': 'happier-workspace-sync',
      'external.relationship_id': relationship.relationshipId,
      'external.endpoint_role': 'alpha|beta',
      'external.schema': 'workspace-sync-v1',
      'external.policy_digest': relationship.contentPolicy.policyDigest,
      'external.alpha_workspace_ref_id': relationship.alphaWorkspaceRefId,
      'external.beta_workspace_ref_id': relationship.betaWorkspaceRefId,
      'external.controller_machine_id': relationship.controllerMachineId,
      'external.operation_kind': 'relationship',
      'external.policy_selection': relationship.contentPolicy.selection,
    },
    alpha: { protocol: 'external', host: deriveWorkspaceSyncEndpointId(relationship.relationshipId, 'alpha'), path: '', state: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 } },
    beta: { protocol: 'external', host: deriveWorkspaceSyncEndpointId(relationship.relationshipId, 'beta'), path: '', state: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 } },
    mode: 'one-way-safe', paused: false, status: 'watching', successfulCycles: 1, conflictCount: 0,
    ...overrides,
  };
}

function snapshot(
  relationships: WorkspaceSyncRelationshipV1[] = [relationship],
  graphRevision: number | 'absent' = 1,
): ActiveProjectAccountRowsSnapshot {
  return createPlainProjectAccountRowsSnapshotFixture({
    workspaceRefs: [
        { id: 'alpha-ref', serverId: 'server-1', machineId: 'machine-1', rootPath: '/canonical/alpha', createdAtMs: 1 },
        { id: 'beta-ref', serverId: 'server-1', machineId: 'machine-2', rootPath: '/canonical/beta', createdAtMs: 1 },
    ],
    relationships,
    graphRevision,
    organizations: [],
    rows: [],
    loadedAtMs: 1,
    scopeKey: 'account-1',
  });
}

function boundaries(options: Readonly<{
  artifactFailure?: Error;
  artifactFailureCount?: number;
  spawnFailure?: Error;
}> = {}) {
  let remainingArtifactFailures = options.artifactFailureCount ?? (options.artifactFailure ? Number.POSITIVE_INFINITY : 0);
  let activeRelationships = false;
  let relationshipPaused = false;
  let currentProjectSnapshot: ActiveProjectAccountRowsSnapshot | null = snapshot([]);
  let listener: ((previous: ReturnType<typeof snapshot> | null, next: ReturnType<typeof snapshot> | null) => void) | undefined;
  let terminateActiveSidecar: ((event: { type: 'exited'; code: number }) => void) | null = null;
  const command = vi.fn(async (input: Readonly<{ t: string }>) => {
    if (input.t === 'shutdown') {
      terminateActiveSidecar?.({ type: 'exited', code: 0 });
      return [];
    }
    if (!activeRelationships && input.t === 'create') {
      activeRelationships = true;
      relationshipPaused = true;
      return session({ paused: true, status: 'disconnected' });
    }
    if (!activeRelationships) return input.t === 'list' ? { sessions: [], nextCursor: null } : [];
    if (input.t === 'terminate') {
      activeRelationships = false;
      return null;
    }
    if (input.t === 'pause') relationshipPaused = true;
    if (input.t === 'resume') relationshipPaused = false;
    if (input.t === 'list') return { sessions: [session({ paused: relationshipPaused })], nextCursor: null };
    if (input.t === 'get' || input.t === 'flush' || input.t === 'pause' || input.t === 'resume') {
      return session({ paused: relationshipPaused });
    }
    return [];
  });
  const closeBroker = vi.fn(async () => undefined);
  const stopSidecar = vi.fn(async () => terminateActiveSidecar?.({ type: 'exited', code: 0 }));
  const spawnSidecar = vi.fn<DaemonWorkspaceSyncRuntimeDependencies['spawnSidecar']>(async () => {
    if (options.spawnFailure) throw options.spawnFailure;
    const termination = new Promise<{ type: 'exited'; code: number }>((resolve) => {
      terminateActiveSidecar = resolve;
    });
    return { pid: 42, waitForTermination: async () => await termination, stop: stopSidecar };
  });
  const brokerBootstrapDescriptor = new Uint8Array([1, 2, 3]);
  const createBroker = vi.fn<DaemonWorkspaceSyncRuntimeDependencies['createBroker']>(async () => ({ bootstrapDescriptor: brokerBootstrapDescriptor, waitForReady: async () => undefined, command, close: closeBroker }));
  const readFileAtTarget = vi.fn(async () => ({ status: 'missing' as const }));
  const resolveInstalledComponentPaths = vi.fn(() => ({ currentPath: '/installed/current', resolvedCurrentPath: '/installed/version' }));
  const resolveArtifactPaths = vi.fn((_payloadRoot: string, targetTriple: 'darwin-arm64' | 'darwin-amd64' | 'linux-amd64' | 'linux-arm64' | 'windows-amd64') => {
    const suffix = targetTriple === 'windows-amd64' ? '.exe' : '';
    return {
      managerPath: `/installed/version/bin/happier-mutagen${suffix}`,
      agentPath: `/installed/version/bin/happier-mutagen-agent${suffix}`,
    };
  });
  const assertArtifactPayload = vi.fn(() => {
    if (remainingArtifactFailures > 0) {
      remainingArtifactFailures -= 1;
      throw options.artifactFailure ?? new Error('invalid signed payload');
    }
    return { engineVersion: '0.18.1', protocolEpoch: 'external-stream-v1' };
  });
  const ensureInstalledComponent = vi.fn(async (input: Readonly<{ validatePayload(payloadRoot: string): unknown }>) => {
    const result = await input.validatePayload('/installed/version');
    return { currentPath: '/installed/current', resolvedCurrentPath: '/installed/version',
      validatedPayload: { root: '/installed/version', result } } as any;
  });
  const resolveDataLayout = vi.fn(() => ({ rootDir: '/daemon/workspace-sync/mutagen', dataDir: '/daemon/workspace-sync/mutagen/data', brokerDir: '/daemon/workspace-sync/mutagen/broker' }));
  const unsubscribeProjects = vi.fn();
  const prepareRelationshipTarget = vi.fn(async () => undefined);
  return {
    deps: {
      daemonDataRoot: '/daemon', localServerId: 'server-1', localMachineId: 'machine-1', releaseChannel: 'publicdev' as const,
      resolveWorkspaceRef: (id: string) => id === 'alpha-ref'
        ? { serverId: 'server-1', machineId: 'machine-1', rootPath: '/canonical/alpha' }
        : { serverId: 'server-1', machineId: 'machine-2', rootPath: '/canonical/beta' },
      rootOwnershipManager: {
        tryAcquire: vi.fn(async (owner) => ({
          owner: { ...owner, rootFingerprint: null },
          assertCurrentRootIdentity: async () => undefined,
          bindCurrentRootIdentity: async () => undefined,
          renew: async () => undefined,
          release: async () => undefined,
        })),
      },
      prepareRelationshipTarget,
      bootstrap: vi.fn(async () => ({ release: async () => undefined })),
      readFileAtTarget,
      createBroker, spawnSidecar,
      launchLocalAgent: vi.fn(async () => {
        const stream = new PassThrough();
        return { stream, stop: async () => undefined };
      }),
      ensurePrivateDirectory: vi.fn(async () => undefined),
      randomBytes: () => new Uint8Array(32).fill(7), randomId: () => 'opaque-id',
      getProjectSnapshot: () => currentProjectSnapshot,
      subscribeProjectSnapshot: (nextListener: typeof listener) => { listener = nextListener; return unsubscribeProjects; },
      resolveInstalledComponentPaths, ensureInstalledComponent, resolveArtifactPaths, assertArtifactPayload, resolveDataLayout,
    } satisfies DaemonWorkspaceSyncRuntimeDependencies,
    activateRelationships: () => {
      activeRelationships = true;
      relationshipPaused = false;
      const previous = currentProjectSnapshot;
      currentProjectSnapshot = snapshot();
      listener?.(previous, currentProjectSnapshot);
    },
    publishSnapshot: (next: ReturnType<typeof snapshot> | null) => {
      const previous = currentProjectSnapshot;
      currentProjectSnapshot = next;
      listener?.(previous, next);
    },
    command, closeBroker, stopSidecar, spawnSidecar, createBroker, unsubscribeProjects,
    exitSidecar: () => terminateActiveSidecar?.({ type: 'exited', code: 1 }),
    resolveInstalledComponentPaths, ensureInstalledComponent, resolveArtifactPaths, assertArtifactPayload, resolveDataLayout,
    readFileAtTarget, brokerBootstrapDescriptor,
    prepareRelationshipTarget,
  };
}

describe('createDaemonWorkspaceSyncRuntime', () => {
  it('resumes a saved link when its unavailable target comes back online', async () => {
    const harness = boundaries();
    const socket = createApiSessionSocketStub({ connected: true });
    accountSocket.open.mockReturnValue({ socket, transport: createSocketTransportAdapter(socket) });
    const observation = acquireRequesterAccountEncryptionCurrentness({
      accountId: 'account-1', token: 'sync-account-token', serverBaseUrl: 'http://home.test',
    });
    harness.prepareRelationshipTarget.mockRejectedValueOnce(
      Object.assign(new Error('The target Machine is unavailable'), { code: 'target_unavailable' }),
    );
    harness.publishSnapshot(snapshot());
    const dependencies = {
      ...harness.deps,
      subscribeMachineAvailable: (listener: (machineId: string) => void) => observation.subscribeMachineAvailable(listener),
    };
    const runtime = createDaemonWorkspaceSyncRuntime(dependencies);
    try {
      await runtime.start();
      await expect(runtime.managedWorkspaceSync.get(relationship.relationshipId))
        .resolves.toMatchObject({ state: 'error', errorCode: 'target_unavailable' });
      await vi.waitFor(() => expect(accountSocket.open).toHaveBeenCalled());
      socket.trigger('connect');

      socket.trigger('ephemeral', { type: 'machine-activity', id: 'machine-3', active: true, activeAt: 1, reconnected: true });
      socket.trigger('ephemeral', { type: 'machine-activity', id: 'machine-2', active: false, activeAt: 1 });
      await runtime.whenProjectsSettled();
      expect(harness.prepareRelationshipTarget).toHaveBeenCalledTimes(1);

      socket.trigger('ephemeral', { type: 'machine-activity', id: 'machine-2', active: true, activeAt: 2, reconnected: true });
      await runtime.whenProjectsSettled();
      await expect(runtime.managedWorkspaceSync.get(relationship.relationshipId)).resolves.toMatchObject({ state: 'watching' });
      expect(harness.prepareRelationshipTarget).toHaveBeenCalledTimes(2);
    } finally {
      await runtime.stop();
      await observation.dispose();
    }
  });

  it('recovers a saved link when the peer publishes its address after coming online', async () => {
    const harness = boundaries();
    const socket = createApiSessionSocketStub({ connected: true });
    accountSocket.open.mockReturnValue({ socket, transport: createSocketTransportAdapter(socket) });
    const observation = acquireRequesterAccountEncryptionCurrentness({
      accountId: 'account-1', token: 'sync-account-token', serverBaseUrl: 'http://home.test',
    });
    let targetAddressPublished = false;
    harness.prepareRelationshipTarget.mockImplementation(async () => {
      if (!targetAddressPublished) {
        throw Object.assign(new Error('The peer address has not been published'), { code: 'peer_unavailable' });
      }
    });
    harness.publishSnapshot(snapshot());
    const runtime = createDaemonWorkspaceSyncRuntime({
      ...harness.deps,
      subscribeMachineAvailable: listener => observation.subscribeMachineAvailable(listener),
    });
    try {
      await runtime.start();
      await vi.waitFor(() => expect(accountSocket.open).toHaveBeenCalled());
      socket.trigger('connect');
      socket.trigger('ephemeral', { type: 'machine-activity', id: 'machine-2', active: true, activeAt: 1, reconnected: true });
      await runtime.whenProjectsSettled();
      await expect(runtime.managedWorkspaceSync.get(relationship.relationshipId))
        .resolves.toMatchObject({ state: 'error', errorCode: 'peer_unavailable' });

      targetAddressPublished = true;
      // Home sends this update after committing the peer's daemon state.
      // An already-online peer does not send another presence edge on that write.
      const publishDaemonState = (id: string, seq: number) => socket.trigger('update', {
        id: `machine-change-${seq}`, seq, createdAt: seq,
        body: { t: 'update-machine', machineId: id, daemonState: { value: 'YWJjZA==', version: 1 } },
      });
      publishDaemonState('machine-3', 2);
      await runtime.whenProjectsSettled();
      await expect(runtime.managedWorkspaceSync.get(relationship.relationshipId))
        .resolves.toMatchObject({ state: 'error', errorCode: 'peer_unavailable' });

      publishDaemonState('machine-2', 3);
      await runtime.whenProjectsSettled();
      await expect(runtime.managedWorkspaceSync.get(relationship.relationshipId))
        .resolves.toMatchObject({ state: 'watching' });
    } finally {
      await runtime.stop();
      await observation.dispose();
    }
  });

  it('holds recovery-paused links across unchanged Project snapshots and retries once after desired state changes', async () => {
    const harness = boundaries();
    harness.activateRelationships();
    await harness.command({ t: 'pause' });
    // The remote recovery RPC is the process boundary; runtime, controller and
    // native adapter reconciliation remain real beneath Project publication.
    const recover = vi.fn<NonNullable<DaemonWorkspaceSyncRuntimeDependencies['recoverConflictResolutionAtTarget']>>(async request => {
      if (request.targetMachineId === 'machine-2') {
        throw Object.assign(new Error('Restored caller has no isolated agent'), { code: 'agent_isolation_unavailable' });
      }
      return { status: 'settled' };
    });
    const runtime = createDaemonWorkspaceSyncRuntime({ ...harness.deps, recoverConflictResolutionAtTarget: recover });
    try {
      await runtime.start();
      expect(recover.mock.calls.filter(([request]) => request.targetMachineId === 'machine-2')).toHaveLength(1);
      recover.mockClear();
      await runtime.managedWorkspaceSync.pause(relationship.relationshipId);
      for (let revision = 2; revision <= 4; revision += 1) {
        // A status viewer must not erase a controller-owned hold with the
        // native engine's paused projection, which has no refusal code.
        await runtime.managedWorkspaceSync.watchStatuses({});
        harness.publishSnapshot({ ...snapshot([{ ...relationship, updatedAtMs: revision }], revision), loadedAtMs: revision });
        await runtime.whenProjectsSettled({ graphRevision: revision, scopeKey: 'account-1' });
      }
      expect(recover).not.toHaveBeenCalled();

      // The old native session has been removed before replacing its runtime
      // definition; recovery still refuses, so no new session may start.
      await harness.command({ t: 'terminate' });
      harness.publishSnapshot(snapshot([{ ...relationship, mode: 'mirror_exactly', updatedAtMs: 5 }], 5));
      await runtime.whenProjectsSettled({ graphRevision: 5, scopeKey: 'account-1' });
      expect(recover.mock.calls.filter(([request]) => request.targetMachineId === 'machine-2')).toHaveLength(1);

      recover.mockClear();
      harness.publishSnapshot(snapshot([{ ...relationship, mode: 'mirror_exactly', enabled: false, updatedAtMs: 6 }], 6));
      await runtime.whenProjectsSettled({ graphRevision: 6, scopeKey: 'account-1' });
      expect(recover).not.toHaveBeenCalled();
      harness.publishSnapshot(snapshot([{ ...relationship, mode: 'mirror_exactly', updatedAtMs: 7 }], 7));
      await runtime.whenProjectsSettled({ graphRevision: 7, scopeKey: 'account-1' });
      expect(recover.mock.calls.filter(([request]) => request.targetMachineId === 'machine-2')).toHaveLength(1);
    } finally {
      await runtime.stop();
    }
  });

  it('preserves the idle interval across equal Project refreshes without local relationships', async () => {
    const harness = boundaries();
    const foreignRelationships = [{ ...relationship, controllerMachineId: 'machine-2' }];
    harness.publishSnapshot(snapshot(foreignRelationships));
    const runtime = createDaemonWorkspaceSyncRuntime(harness.deps);
    let now = 100;
    const inventory = createManagedActivityInventory({ producers: [runtime.managedWorkspaceSync.activity!], now: () => now });
    try {
      await runtime.start();
      expect(await inventory.readDecision()).toEqual({ kind: 'idle', since: 100 });
      harness.command.mockClear();
      now = 200;
      harness.publishSnapshot({ ...snapshot(foreignRelationships), loadedAtMs: 2 });
      harness.publishSnapshot({ ...snapshot(foreignRelationships, 2), loadedAtMs: 3 });
      await runtime.whenProjectsSettled({ graphRevision: 2, scopeKey: 'account-1' });
      expect(await inventory.readDecision()).toEqual({ kind: 'idle', since: 100 });
      expect(harness.command).not.toHaveBeenCalled();
    } finally {
      inventory.dispose();
      await runtime.stop();
    }
  });

  it('does not advance equal Project settlement past active native Sync work', async () => {
    const harness = boundaries();
    harness.publishSnapshot(snapshot());
    const runtime = createDaemonWorkspaceSyncRuntime(harness.deps);
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void;
    const entering = new Promise<void>(resolve => { entered = resolve; });
    let flushing: Promise<unknown> | undefined;
    let settling: Promise<void> | undefined;
    try {
      await runtime.start();
      const command = harness.command.getMockImplementation()!;
      harness.command.mockImplementation(async input => {
        if (input.t === 'flush') { entered(); await blocked; }
        return await command(input);
      });
      flushing = runtime.managedWorkspaceSync.flush(relationship.relationshipId);
      await entering;
      harness.publishSnapshot(snapshot(undefined, 2));
      let settled = false;
      settling = runtime.whenProjectsSettled({ graphRevision: 2, scopeKey: 'account-1' })
        .then(() => { settled = true; });
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(settled).toBe(false);
      release();
      await flushing;
      await settling;
      expect(settled).toBe(true);
    } finally {
      release();
      await Promise.allSettled([flushing, settling]);
      await runtime.stop();
    }
  });

  it('marks a changed relationship busy until native reconciliation settles', async () => {
    const harness = boundaries();
    harness.publishSnapshot(snapshot());
    const runtime = createDaemonWorkspaceSyncRuntime(harness.deps);
    const inventory = createManagedActivityInventory({ producers: [runtime.managedWorkspaceSync.activity!] });
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void;
    const entering = new Promise<void>(resolve => { entered = resolve; });
    try {
      await runtime.start();
      expect(await inventory.readDecision()).toMatchObject({ kind: 'idle' });
      const command = harness.command.getMockImplementation()!;
      harness.command.mockImplementation(async input => {
        if (input.t === 'list') { entered(); await blocked; }
        return await command(input);
      });
      harness.publishSnapshot(snapshot([{ ...relationship, enabled: false, updatedAtMs: 2 }], 2));
      await entering;
      expect(await inventory.readDecision()).toEqual({ kind: 'busy', reasons: ['sync'] });
      release();
      await runtime.whenProjectsSettled({ graphRevision: 2, scopeKey: 'account-1' });
      expect(await runtime.managedWorkspaceSync.get(relationship.relationshipId))
        .toMatchObject({ relationshipId: relationship.relationshipId, state: 'paused' });
      expect(await inventory.readDecision()).toMatchObject({ kind: 'idle' });
    } finally {
      release();
      inventory.dispose();
      await runtime.stop();
    }
  });

  it('retries unchanged Project inputs after a failed native reconciliation', async () => {
    const harness = boundaries();
    harness.publishSnapshot(snapshot());
    const runtime = createDaemonWorkspaceSyncRuntime(harness.deps);
    try {
      await runtime.start();
      const command = harness.command.getMockImplementation()!;
      let fail = true;
      harness.command.mockImplementation(async input => {
        if (input.t === 'list' && fail) { fail = false; throw new Error('native read unavailable'); }
        return await command(input);
      });
      const changed = snapshot([{ ...relationship, enabled: false, updatedAtMs: 2 }], 2);
      harness.publishSnapshot(changed);
      await expect(runtime.whenProjectsSettled()).rejects.toThrow('native read unavailable');
      harness.publishSnapshot({ ...changed, loadedAtMs: 3 });
      await runtime.whenProjectsSettled({ graphRevision: 2, scopeKey: 'account-1' });
      expect(await runtime.managedWorkspaceSync.get(relationship.relationshipId))
        .toMatchObject({ relationshipId: relationship.relationshipId, state: 'paused' });
    } finally {
      await runtime.stop();
    }
  });

  it('retries equal Project inputs after reconciliation returns an engine error', async () => {
    const harness = boundaries();
    harness.activateRelationships();
    const command = harness.command.getMockImplementation()!;
    let unavailable = true;
    harness.command.mockImplementation(async input => {
      if (unavailable && input.t === 'list') return { sessions: [session({ lastError: 'native unavailable' })], nextCursor: null };
      if (unavailable && input.t === 'get') return session({ lastError: 'native unavailable' });
      return await command(input);
    });
    const runtime = createDaemonWorkspaceSyncRuntime(harness.deps);
    const inventory = createManagedActivityInventory({ producers: [runtime.managedWorkspaceSync.activity!] });
    try {
      await runtime.start();
      expect(await inventory.readDecision()).toEqual({ kind: 'unknown', reasons: ['sync'] });
      unavailable = false;
      harness.publishSnapshot(snapshot());
      await runtime.whenProjectsSettled();
      expect(await inventory.readDecision()).toMatchObject({ kind: 'idle' });
    } finally {
      inventory.dispose();
      await runtime.stop();
    }
  });

  it('composes the live relationship reader into work summary before graph creation, during withdrawal and after recovery', async () => {
    const harness = boundaries();
    harness.publishSnapshot(snapshot([], 'absent'));
    const runtime = createDaemonWorkspaceSyncRuntime(harness.deps);
    const inventory = createManagedActivityInventory({ producers: [runtime.managedWorkspaceSync.activity!] });
    const readSummary = async () => MachineWorkSummaryV1Schema.parse(projectMachineWorkSummary({ inventory: await inventory.read(),
      target: { serverId: 'server-1', machineId: 'machine-1', installationId: 'installation' },
      custodianAccountId: 'alice', requesterIdentities: new Map() }));
    try {
      await runtime.start();
      await runtime.whenProjectsSettled({ graphRevision: 'absent', scopeKey: 'account-1' });
      expect(await readSummary()).toEqual({ kind: 'current', requesters: [] });
      harness.publishSnapshot(null);
      expect(await readSummary()).toEqual({ kind: 'unavailable' });
      harness.publishSnapshot(snapshot([], 'absent'));
      await runtime.whenProjectsSettled({ graphRevision: 'absent', scopeKey: 'account-1' });
      expect(await readSummary()).toEqual({ kind: 'current', requesters: [] });
      expect(harness.command).not.toHaveBeenCalledWith(expect.objectContaining({ t: 'create' }), expect.anything());
      harness.activateRelationships();
      await runtime.whenProjectsSettled({ graphRevision: 1, scopeKey: 'account-1' });
      expect(await runtime.managedWorkspaceSync.get(relationship.relationshipId)).toMatchObject({ state: 'watching' });
      // Sync work is retention-only; its real presence must not invent requester task counts.
      expect(await readSummary()).toEqual({ kind: 'current', requesters: [] });
      harness.publishSnapshot(null);
      expect(await readSummary()).toEqual({ kind: 'unavailable' });
      harness.publishSnapshot(snapshot());
      await runtime.whenProjectsSettled({ graphRevision: 1, scopeKey: 'account-1' });
      expect(await readSummary()).toEqual({ kind: 'current', requesters: [] });
    } finally {
      inventory.dispose();
      await runtime.stop();
    }
  });

  it('refuses an unavailable Project snapshot before starting the engine', async () => {
    const harness = boundaries();
    const runtime = createDaemonWorkspaceSyncRuntime({
      ...harness.deps,
      getProjectSnapshot: () => null,
    });
    await expect(runtime.start()).rejects.toMatchObject({ code: 'project_account_rows_unavailable' });
    expect(harness.spawnSidecar).not.toHaveBeenCalled();
    await runtime.stop();
  });

  it('preserves accepted relationships while the Project snapshot is unavailable', async () => {
    const harness = boundaries();
    const runtime = createDaemonWorkspaceSyncRuntime(harness.deps);
    await runtime.start();
    harness.activateRelationships();
    await runtime.whenProjectsSettled();
    harness.command.mockClear();

    harness.publishSnapshot(null);
    await expect(runtime.whenProjectsSettled()).rejects.toMatchObject({ code: 'project_account_rows_unavailable' });
    await expect(runtime.whenProjectsSettled({ graphRevision: 1, scopeKey: 'account-1' }))
      .rejects.toMatchObject({ code: 'project_account_rows_unavailable' });
    expect(harness.command).not.toHaveBeenCalledWith(expect.objectContaining({ t: 'terminate' }), expect.anything());
    await expect(runtime.managedWorkspaceSync.get(relationship.relationshipId)).resolves.toMatchObject({
      relationshipId: relationship.relationshipId,
    });
    await runtime.stop();
  });

  it('applies the canonical protected ACL after creating both Windows runtime directories', async () => {
    const harness = boundaries();
    const root = await mkdtemp(join(tmpdir(), 'workspace-sync-private-windows-'));
    const dataDir = join(root, 'data');
    const brokerDir = join(root, 'broker');
    const applyAndVerify = vi.fn(async ({ path }: { path: string }) => {
      expect((await stat(path)).isDirectory()).toBe(true);
    });
    const verify = vi.fn(async ({ path }: { path: string }) => {
      expect((await stat(path)).isDirectory()).toBe(true);
    });
    const { ensurePrivateDirectory: _testOverride, ...productionDefaults } = harness.deps;
    const runtime = createDaemonWorkspaceSyncRuntime({
      ...productionDefaults,
      platform: 'win32',
      windowsAclBoundary: { applyAndVerify, verify },
      resolveDataLayout: () => ({ rootDir: root, dataDir, brokerDir }),
    });

    try {
      await runtime.start();
      expect(applyAndVerify.mock.calls.map(([input]) => input)).toEqual([
        { path: dataDir, kind: 'directory' },
        { path: brokerDir, kind: 'directory' },
      ]);
      expect(verify.mock.calls.map(([input]) => input)).toEqual([
        { path: dataDir, kind: 'directory' },
        { path: brokerDir, kind: 'directory' },
      ]);
    } finally {
      await runtime.stop();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('fails closed before broker bind or spawn when the Windows protected ACL cannot be verified', async () => {
    const harness = boundaries();
    const root = await mkdtemp(join(tmpdir(), 'workspace-sync-private-windows-failure-'));
    const dataDir = join(root, 'data');
    const brokerDir = join(root, 'broker');
    const applyAndVerify = vi.fn(async () => {
      throw new Error('unsafe inherited ACL');
    });
    const verify = vi.fn(async () => undefined);
    const { ensurePrivateDirectory: _testOverride, ...productionDefaults } = harness.deps;
    const runtime = createDaemonWorkspaceSyncRuntime({
      ...productionDefaults,
      platform: 'win32',
      windowsAclBoundary: { applyAndVerify, verify },
      resolveDataLayout: () => ({ rootDir: root, dataDir, brokerDir }),
    });

    try {
      await expect(runtime.start()).rejects.toMatchObject({ code: 'engine_unavailable' });
      expect(harness.createBroker).not.toHaveBeenCalled();
      expect(harness.spawnSidecar).not.toHaveBeenCalled();
    } finally {
      await runtime.stop();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps POSIX runtime data and broker directories owner-only', async () => {
    if (process.platform === 'win32') return;
    const harness = boundaries();
    const root = await mkdtemp(join(tmpdir(), 'workspace-sync-private-posix-'));
    const dataDir = join(root, 'data');
    const brokerDir = join(root, 'broker');
    const { ensurePrivateDirectory: _testOverride, ...productionDefaults } = harness.deps;
    const runtime = createDaemonWorkspaceSyncRuntime({
      ...productionDefaults,
      platform: 'linux',
      resolveDataLayout: () => ({ rootDir: root, dataDir, brokerDir }),
    });

    try {
      await runtime.start();
      expect((await stat(dataDir)).mode & 0o777).toBe(0o700);
      expect((await stat(brokerDir)).mode & 0o777).toBe(0o700);
    } finally {
      await runtime.stop();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('pauses disabled Project relationships, resumes them on enable, and terminates them on removal', async () => {
    const harness = boundaries();
    const runtime = createDaemonWorkspaceSyncRuntime(harness.deps);
    await runtime.start();
    harness.activateRelationships();
    await runtime.whenProjectsSettled();
    harness.command.mockClear();

    harness.publishSnapshot(snapshot([{ ...relationship, enabled: false, updatedAtMs: 2 }], 2));
    await runtime.whenProjectsSettled({ graphRevision: 2, scopeKey: 'account-1' });
    await expect(runtime.managedWorkspaceSync.list()).resolves.toEqual([
      expect.objectContaining({ relationshipId: relationship.relationshipId, state: 'paused' }),
    ]);
    await expect(runtime.managedWorkspaceSync.get(relationship.relationshipId))
      .resolves.toMatchObject({ relationshipId: relationship.relationshipId, state: 'paused' });
    expect(harness.command).toHaveBeenCalledWith(expect.objectContaining({ t: 'pause' }), undefined, relationship.relationshipId);
    expect(harness.command).not.toHaveBeenCalledWith(expect.objectContaining({ t: 'terminate' }), expect.anything());

    harness.command.mockClear();
    harness.publishSnapshot(snapshot([{ ...relationship, updatedAtMs: 3 }], 3));
    await runtime.whenProjectsSettled({ graphRevision: 3, scopeKey: 'account-1' });
    await expect(runtime.managedWorkspaceSync.get(relationship.relationshipId))
      .resolves.toMatchObject({ state: 'watching' });
    expect(harness.command).toHaveBeenCalledWith(expect.objectContaining({ t: 'resume' }), undefined, relationship.relationshipId);
    expect(harness.command).not.toHaveBeenCalledWith(expect.objectContaining({ t: 'create' }), expect.anything(), expect.anything());

    harness.command.mockClear();
    harness.publishSnapshot(snapshot([], 4));
    await runtime.whenProjectsSettled({ graphRevision: 4, scopeKey: 'account-1' });
    await expect(runtime.managedWorkspaceSync.list()).resolves.toEqual([]);
    expect(harness.command).toHaveBeenCalledWith(expect.objectContaining({ t: 'terminate' }), undefined, undefined);
    await runtime.stop();
  });

  it('keeps a guest link that could not be read at start, paused, until it is read or gone', async () => {
    const harness = boundaries();
    const waiting = new Set([relationship.relationshipId]);
    const runtime = createDaemonWorkspaceSyncRuntime({ ...harness.deps,
      isPrivateLinkWaiting: relationshipId => waiting.has(relationshipId) });
    await runtime.start();
    harness.activateRelationships();
    await runtime.whenProjectsSettled();
    harness.command.mockClear();

    harness.publishSnapshot(snapshot([], 2));
    await runtime.whenProjectsSettled({ graphRevision: 2, scopeKey: 'account-1' });
    expect(harness.command.mock.calls.map(([command]) => command.t).filter(t => t !== 'list')).toEqual(['pause']);
    await expect(runtime.managedWorkspaceSync.list()).resolves.toEqual([]);

    waiting.clear();
    harness.command.mockClear();
    const elsewhere = { ...relationship, relationshipId: 'elsewhere', controllerMachineId: 'machine-2' };
    harness.publishSnapshot(snapshot([elsewhere], 3));
    await runtime.whenProjectsSettled({ graphRevision: 3, scopeKey: 'account-1' });
    expect(harness.command.mock.calls.map(([command]) => command.t)).toContain('terminate');
    await runtime.stop();
  });

  it('keeps a saved link whose folders are not known yet and resumes the same session', async () => {
    const harness = boundaries();
    let foldersKnown = false;
    const runtime = createDaemonWorkspaceSyncRuntime({ ...harness.deps,
      resolveWorkspaceRef: id => foldersKnown ? harness.deps.resolveWorkspaceRef(id) : null });
    harness.activateRelationships();
    await runtime.start();
    expect(harness.command.mock.calls.map(([command]) => command.t).filter(t => t !== 'list')).toEqual(['pause']);

    foldersKnown = true;
    harness.command.mockClear();
    harness.publishSnapshot(snapshot([relationship], 2));
    await runtime.whenProjectsSettled({ graphRevision: 2, scopeKey: 'account-1' });
    const sent = harness.command.mock.calls.map(([command]) => command.t);
    expect(sent).toContain('resume');
    expect(sent).not.toContain('create');
    await runtime.stop();
  });

  it('keeps the Account links while only a guest link could be read', async () => {
    const harness = boundaries();
    const runtime = createDaemonWorkspaceSyncRuntime({ ...harness.deps, resolveWorkspaceRef: id => id.startsWith('guest-')
      ? { serverId: 'server-1', machineId: id === 'guest-alpha' ? 'machine-1' : 'machine-2', rootPath: `/guest/${id}` }
      : harness.deps.resolveWorkspaceRef(id) });
    await runtime.start();
    harness.activateRelationships();
    await runtime.whenProjectsSettled();
    const guest = { ...relationship, relationshipId: 'guest-link', controllerMachineId: 'machine-2',
      alphaWorkspaceRefId: 'guest-alpha', betaWorkspaceRefId: 'guest-beta' };
    const guestSnapshot = snapshot([guest]);
    runtime.handoffAdapter.retainPrivateExecution?.({ phase: 'relationship',
      input: { operationId: guest.relationshipId, accountServerId: 'server-1',
        action: { kind: 'relationship', relationshipId: guest.relationshipId, flushBeforeCommit: false },
        sourceMachineId: 'machine-1', targetMachineId: 'machine-2', sourceWorkspaceRefId: 'guest-alpha', targetWorkspaceRefId: 'guest-beta',
        sourceRootPath: '/guest/guest-alpha', targetRootPath: '/guest/guest-beta' },
      execution: { credentials: { token: 'guest', encryption: null }, assertTransferCurrent: async () => undefined,
        accountRowsCustody: { serverId: 'server-1', accountId: 'guest', serverHttpBaseUrl: 'https://home.test', isCurrent: async () => true },
        getSnapshot: () => guestSnapshot, replaceSnapshot: async () => undefined, release: async () => undefined } });
    await runtime.handoffAdapter.bindPrivateExecutionRelationship?.(guest.relationshipId, guest.relationshipId);
    harness.command.mockClear();

    harness.publishSnapshot(null);
    await runtime.whenProjectsSettled();
    expect(harness.command.mock.calls.map(([command]) => command.t).filter(t => t !== 'list')).toEqual(['pause']);

    harness.publishSnapshot(snapshot([relationship], 2));
    await runtime.whenProjectsSettled({ graphRevision: 2, scopeKey: 'account-1' });
    expect(harness.command.mock.calls.map(([command]) => command.t)).not.toContain('create');
    await expect(runtime.managedWorkspaceSync.get(relationship.relationshipId)).resolves.toMatchObject({ state: 'watching' });
    await runtime.stop();
  });

  it('waits for the requested graph revision even when its subscription callback is queued later', async () => {
    const harness = boundaries();
    const runtime = createDaemonWorkspaceSyncRuntime(harness.deps);
    await runtime.start();

    let settled = false;
    const waiting = runtime.whenProjectsSettled({ graphRevision: 2, scopeKey: 'account-1' })
      .then(() => { settled = true; });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);

    harness.publishSnapshot(snapshot([], 2));
    await waiting;
    expect(settled).toBe(true);
    await runtime.stop();
  });

  it('does not recreate a missing session for a disabled restart record', async () => {
    const harness = boundaries();
    const disabledSnapshot = snapshot([{ ...relationship, enabled: false, updatedAtMs: 2 }], 2);
    const runtime = createDaemonWorkspaceSyncRuntime({
      ...harness.deps,
      getProjectSnapshot: () => disabledSnapshot,
    });

    await runtime.start();
    expect(harness.command).not.toHaveBeenCalledWith(expect.objectContaining({ t: 'create' }), expect.anything());
    expect(harness.command).not.toHaveBeenCalledWith(expect.objectContaining({ t: 'resume' }), expect.anything());
    await expect(runtime.managedWorkspaceSync.get(relationship.relationshipId)).resolves.toBeNull();
    await runtime.stop();
  });

  it('composes one shared lifecycle/controller/adapter, applies Project row updates, and stops once', async () => {
    const harness = boundaries();
    const runtime = createDaemonWorkspaceSyncRuntime(harness.deps);

    await Promise.all([runtime.start(), runtime.start()]);
    expect(harness.spawnSidecar).toHaveBeenCalledTimes(1);
    expect(harness.spawnSidecar).toHaveBeenCalledWith({
      executablePath: '/installed/version/bin/happier-mutagen',
      args: ['--daemon', '--data-directory', '/daemon/workspace-sync/mutagen/data', '--broker-descriptor', '3'],
      inheritedBrokerDescriptor: harness.brokerBootstrapDescriptor,
      onSpawned: expect.any(Function),
    });
    expect(harness.spawnSidecar.mock.calls[0]?.[0].environment).toBeUndefined();
    harness.activateRelationships();
    await runtime.whenProjectsSettled();
    expect(harness.prepareRelationshipTarget).toHaveBeenCalledWith(relationship, undefined);
    expect(await runtime.managedWorkspaceSync.get(relationship.relationshipId)).toMatchObject({ relationshipId: relationship.relationshipId });

    await Promise.all([runtime.stop(), runtime.stop()]);
    expect(harness.stopSidecar).not.toHaveBeenCalled();
    expect(harness.closeBroker).toHaveBeenCalledTimes(1);
    expect(harness.unsubscribeProjects).toHaveBeenCalledTimes(1);
  });

  it('keeps admission closed but retries a failed runtime cleanup on a later stop', async () => {
    const harness = boundaries();
    const cleanupFailure = new Error('broker cleanup failed');
    harness.closeBroker.mockRejectedValueOnce(cleanupFailure);
    const runtime = createDaemonWorkspaceSyncRuntime(harness.deps);
    await runtime.start();

    await expect(runtime.stop()).rejects.toBeInstanceOf(AggregateError);
    await expect(runtime.stop()).resolves.toBeUndefined();
    await expect(runtime.start()).rejects.toThrow('stopped');
    expect(harness.closeBroker).toHaveBeenCalledTimes(2);
  });

  it('retries retained local agent cleanup after shutdown reports a process cleanup failure', async () => {
    const harness = boundaries();
    const cleanupFailure = new Error('retained local agent cleanup failed');
    const stopRetainedNativeProcesses = vi.fn()
      .mockRejectedValueOnce(cleanupFailure)
      .mockResolvedValueOnce(undefined);
    const runtime = createDaemonWorkspaceSyncRuntime({
      ...harness.deps,
      stopRetainedNativeProcesses,
    });
    await runtime.start();

    await expect(runtime.stop()).rejects.toBe(cleanupFailure);
    await expect(runtime.stop()).resolves.toBeUndefined();
    expect(stopRetainedNativeProcesses).toHaveBeenCalledTimes(2);
  });

  it('carries bootstrap root custody into the production controller without reacquiring the exact root', async () => {
    const harness = boundaries();
    const active = new Map<string, Readonly<{
      owner: { ownerId: string; canonicalRoot: string; operation: 'sync' | 'bootstrap' | 'handoff'; rootFingerprint: null };
      bindCurrentRootIdentity(): Promise<void>;
      release(): Promise<void>;
    }>>();
    const releases = new Map<string, ReturnType<typeof vi.fn>>();
    const tryAcquire = vi.fn(async (request: { ownerId: string; canonicalRoot: string; operation: 'sync' | 'bootstrap' | 'handoff' }) => {
      const existing = active.get(request.canonicalRoot);
      if (existing) return { kind: 'overlap' as const, existing: existing.owner };
      const release = vi.fn(async () => { active.delete(request.canonicalRoot); });
      releases.set(request.canonicalRoot, release);
      const handle = Object.freeze({
        owner: { ...request, rootFingerprint: null as null },
        assertCurrentRootIdentity: async () => undefined,
        bindCurrentRootIdentity: async () => undefined,
        release,
      });
      active.set(request.canonicalRoot, handle);
      return handle;
    });
    const rootOwnershipManager = { tryAcquire };
    const prepareRelationshipTarget = vi.fn(async () => {
      const target = await rootOwnershipManager.tryAcquire({
        ownerId: relationship.relationshipId,
        canonicalRoot: '/canonical/beta',
        operation: 'bootstrap',
      });
      if ('kind' in target) throw new Error('target bootstrap unexpectedly overlapped');
      return { ownershipHandles: [target] };
    });
    const runtime = createDaemonWorkspaceSyncRuntime({
      ...harness.deps,
      resolveWorkspaceRef: (id) => ({
        serverId: 'server-1',
        machineId: 'machine-1',
        rootPath: id === 'alpha-ref' ? '/canonical/alpha' : '/canonical/beta',
      }),
      rootOwnershipManager,
      prepareRelationshipTarget,
    });

    await runtime.start();
    harness.activateRelationships();
    await runtime.whenProjectsSettled();

    expect(tryAcquire.mock.calls.map(([request]) => [request.canonicalRoot, request.operation])).toEqual([
      ['/canonical/alpha', 'sync'],
      ['/canonical/beta', 'bootstrap'],
    ]);
    await runtime.stop();
    expect(releases.get('/canonical/alpha')).toHaveBeenCalledTimes(1);
    expect(releases.get('/canonical/beta')).not.toHaveBeenCalled();
    await active.get('/canonical/beta')?.release();
    expect(releases.get('/canonical/beta')).toHaveBeenCalledTimes(1);
  });

  it('does not issue a Mutagen list/create command for a settings relationship before target preparation finishes', async () => {
    const harness = boundaries();
    let releaseTarget!: () => void;
    let markTargetStarted!: () => void;
    const targetReady = new Promise<void>((resolve) => { releaseTarget = resolve; });
    const targetStarted = new Promise<void>((resolve) => { markTargetStarted = resolve; });
    harness.prepareRelationshipTarget.mockImplementationOnce(async () => {
      markTargetStarted();
      await targetReady;
    });
    const runtime = createDaemonWorkspaceSyncRuntime(harness.deps);
    await runtime.start();
    const commandsBeforeUpdate = harness.command.mock.calls.length;

    harness.activateRelationships();
    await targetStarted;
    expect(harness.prepareRelationshipTarget).toHaveBeenCalledWith(relationship, undefined);
    expect(harness.command.mock.calls).toHaveLength(commandsBeforeUpdate);

    releaseTarget();
    await runtime.whenProjectsSettled();
    expect(harness.command.mock.calls.length).toBeGreaterThan(commandsBeforeUpdate);
    await runtime.stop();
  });

  it('verifies the canonical installed payload before creating a broker or process', async () => {
    const harness = boundaries({ artifactFailure: new Error('invalid signed payload') });
    const runtime = createDaemonWorkspaceSyncRuntime(harness.deps);

    await expect(runtime.start()).rejects.toMatchObject({ code: 'engine_unavailable' });
    expect(harness.resolveInstalledComponentPaths).toHaveBeenCalledWith({ componentId: 'mutagen-engine', channel: 'publicdev' });
    expect(harness.ensureInstalledComponent).toHaveBeenCalledTimes(1);
    expect(harness.assertArtifactPayload).toHaveBeenCalledWith(expect.objectContaining({
      payloadRoot: '/installed/version',
      engineVersion: MUTAGEN_ENGINE_VERSION,
    }));
    expect(harness.resolveArtifactPaths).not.toHaveBeenCalled();
    expect(harness.createBroker).not.toHaveBeenCalled();
    expect(harness.spawnSidecar).not.toHaveBeenCalled();
    await runtime.stop();
    expect(harness.unsubscribeProjects).toHaveBeenCalledTimes(1);
  });

  it('acquires and validates a transiently missing artifact before starting', async () => {
    const harness = boundaries({ artifactFailureCount: 1 });
    const runtime = createDaemonWorkspaceSyncRuntime({
      ...harness.deps,
      resolveArtifactTarget: () => 'windows-amd64',
    });

    await expect(runtime.start()).resolves.toBeUndefined();
    expect(harness.ensureInstalledComponent).toHaveBeenCalledTimes(1);
    expect(harness.resolveArtifactPaths).toHaveBeenCalledWith('/installed/version', 'windows-amd64');
    expect(harness.spawnSidecar).toHaveBeenCalledWith(expect.objectContaining({
      executablePath: '/installed/version/bin/happier-mutagen.exe',
    }));

    await runtime.stop();
    expect(harness.unsubscribeProjects).toHaveBeenCalledTimes(1);
  });

  it('closes a partial broker start while retaining the one recoverable settings subscription', async () => {
    const harness = boundaries({ spawnFailure: new Error('spawn refused') });
    const runtime = createDaemonWorkspaceSyncRuntime(harness.deps);

    await expect(runtime.start()).rejects.toMatchObject({ code: 'engine_unavailable' });
    expect(harness.createBroker).toHaveBeenCalledTimes(1);
    expect(harness.closeBroker).toHaveBeenCalledTimes(1);
    expect(harness.unsubscribeProjects).not.toHaveBeenCalled();
    await runtime.stop();
    expect(harness.unsubscribeProjects).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('reconciles settings after a supervised sidecar restart (changed inputs: %s)', async (changeInputs) => {
    vi.useFakeTimers();
    const harness = boundaries();
    // Recovery must reconcile both changed and unchanged successful Project inputs.
    let currentSnapshot = changeInputs ? { ...snapshot(), relationships: [] } : snapshot();
    const exits: Array<(event: { type: 'exited'; code: number }) => void> = [];
    const brokerEvents: string[] = [];
    const brokerCommands: Array<ReturnType<typeof vi.fn>> = [];
    let activeSidecars = 0;
    let maximumActiveSidecars = 0;
    const spawnSidecar = vi.fn<DaemonWorkspaceSyncRuntimeDependencies['spawnSidecar']>(async (input) => {
      activeSidecars += 1;
      maximumActiveSidecars = Math.max(maximumActiveSidecars, activeSidecars);
      const generation = exits.length + 1;
      input.onSpawned?.(40 + generation);
      let settled = false;
      let resolveTermination!: (event: { type: 'exited'; code: number }) => void;
      const termination = new Promise<{ type: 'exited'; code: number }>((resolve) => {
        resolveTermination = resolve;
      });
      const terminate = (event: { type: 'exited'; code: number }) => {
        if (settled) return;
        settled = true;
        activeSidecars -= 1;
        resolveTermination(event);
      };
      exits.push(terminate);
      return {
        pid: 40 + generation,
        waitForTermination: async () => await termination,
        stop: async () => terminate({ type: 'exited', code: 0 }),
      };
    });
    const createBroker = vi.fn<DaemonWorkspaceSyncRuntimeDependencies['createBroker']>(async () => {
      const generation = brokerCommands.length + 1;
      const command = vi.fn(async (input: Readonly<{ t: string }>) => {
        brokerEvents.push(`${generation}:${input.t}`);
        if (input.t === 'shutdown') {
          exits[generation - 1]?.({ type: 'exited', code: 0 });
          return [];
        }
        if (input.t === 'create' || input.t === 'resume') return session();
        return input.t === 'list' ? { sessions: [], nextCursor: null } : [];
      });
      brokerCommands.push(command);
      return {
        bootstrapDescriptor: new Uint8Array([generation]),
        waitForReady: async () => { brokerEvents.push(`${generation}:ready`); },
        command,
        close: async () => undefined,
      };
    });
    const runtime = createDaemonWorkspaceSyncRuntime({
      ...harness.deps,
      getProjectSnapshot: () => currentSnapshot,
      spawnSidecar,
      createBroker,
    });
    let restartReconciled = false;

    try {
      await runtime.start();
      expect(spawnSidecar).toHaveBeenCalledTimes(1);
      expect(harness.resolveInstalledComponentPaths).toHaveBeenCalledTimes(1);
      expect(brokerEvents.includes('1:create')).toBe(!changeInputs);

      exits[0]?.({ type: 'exited', code: 1 });
      if (changeInputs) {
        currentSnapshot = snapshot();
        harness.activateRelationships();
      }
      const settingsSettled = runtime.whenProjectsSettled();
      await vi.advanceTimersByTimeAsync(20_000);

      expect(spawnSidecar).toHaveBeenCalledTimes(2);
      expect(harness.resolveInstalledComponentPaths).toHaveBeenCalledTimes(2);
      expect(maximumActiveSidecars).toBe(1);
      await settingsSettled;
      expect(brokerEvents.indexOf('2:ready')).toBeLessThan(brokerEvents.indexOf('2:create'));
      restartReconciled = true;
    } finally {
      if (restartReconciled) await runtime.stop();
      else void runtime.stop();
      vi.useRealTimers();
    }
  });

  it.each(['restarting', 'lost after admission'] as const)('settles Sync now when the sidecar is %s', async (state) => {
    vi.useFakeTimers();
    const harness = boundaries();
    harness.activateRelationships();
    let authenticateReplacement!: () => void;
    const authentication = new Promise<void>(resolve => { authenticateReplacement = resolve; });
    const createBroker = harness.createBroker.getMockImplementation()!;
    harness.createBroker.mockImplementation(async input => {
      const broker = await createBroker(input);
      return harness.createBroker.mock.calls.length === 1 ? broker : { ...broker, waitForReady: () => authentication };
    });
    let admit!: () => void;
    const admission = new Promise<void>(resolve => { admit = resolve; });
    const runtime = createDaemonWorkspaceSyncRuntime({
      ...harness.deps,
      admitRelationshipTransfer: async () => { if (state === 'lost after admission') await admission; },
    });
    const rpc = new RpcHandlerManager({ scopePrefix: 'machine-1', encryptionMode: 'plain', logger: () => {} });
    const unused = async (): Promise<never> => { throw new Error('Unexpected RPC'); };
    registerMachineWorkspaceSyncRpcHandlers({ rpcHandlerManager: rpc, service: {
      controller: runtime.managedWorkspaceSync,
      relationshipOwner: { create: unused, setEnabled: unused, stop: unused },
      prepareBetween: unused, readFileAtTarget: unused, observeEntryAtTarget: unused,
      preflightHandoffTargetReplacement: unused, prepareBootstrapAtTarget: unused,
      releaseBootstrapAtTarget: unused, inspectRetiredState: unused,
    } });

    let settled = false;
    try {
      await runtime.start();
      if (state === 'restarting') {
        harness.exitSidecar();
        await vi.advanceTimersByTimeAsync(600);
        expect(harness.spawnSidecar).toHaveBeenCalledTimes(2);
      }
      const request = rpc.handleRequest({ method: `machine-1:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_FLUSH}`,
        params: { relationshipId: relationship.relationshipId } });
      let response: unknown;
      void request.then(result => { response = result; });
      await vi.advanceTimersByTimeAsync(0);
      if (state === 'lost after admission') {
        harness.exitSidecar();
        await vi.advanceTimersByTimeAsync(0);
        admit();
        await vi.advanceTimersByTimeAsync(0);
        expect(response).toMatchObject({ errorCode: 'engine_unavailable' });
        await vi.advanceTimersByTimeAsync(600);
      }
      authenticateReplacement();
      await vi.advanceTimersByTimeAsync(0);
      if (state === 'restarting') {
        expect(response).toMatchObject({ status: { relationshipId: relationship.relationshipId } });
      }
      await runtime.whenProjectsSettled();
      settled = true;
    } finally {
      admit();
      authenticateReplacement();
      if (settled) await runtime.stop();
      else void runtime.stop().catch(() => undefined);
      vi.useRealTimers();
    }
  });

  it('launches local agents from the verified artifact with an explicit canonical root', async () => {
    const harness = boundaries();
    const root = await mkdtemp(join(tmpdir(), 'daemon-workspace-sync-runtime-'));
    try {
      const runtime = createDaemonWorkspaceSyncRuntime({
        ...harness.deps,
        resolveWorkspaceRef: (id: string) => id === 'alpha-ref'
          ? { serverId: 'server-1', machineId: 'machine-1', rootPath: root }
          : { serverId: 'server-1', machineId: 'machine-2', rootPath: '/canonical/beta' },
      });
      await runtime.start();
      harness.activateRelationships();
      await runtime.whenProjectsSettled();

      await runtime.openExternalStream({ endpointId: deriveWorkspaceSyncEndpointId(relationship.relationshipId, 'alpha') });
      const canonicalRoot = await realpath(root);
      expect(harness.deps.launchLocalAgent).toHaveBeenCalledWith({
        executablePath: '/installed/version/bin/happier-mutagen-agent',
        args: ['synchronizer', '--external', '--root', canonicalRoot],
        dataDirectory: '/daemon/workspace-sync/mutagen/data',
      });
      await runtime.stop();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('opens a captured member endpoint without traversing its root as the daemon', async () => {
    const harness = boundaries();
    const stream = new PassThrough();
    // Native process boundary owns root verification and the rooted child.
    const openPrivateLocalWorkspaceAgentStream = vi.fn(async () => ({ stream, stop: async () => undefined }));
    const runtime = createDaemonWorkspaceSyncRuntime({
      ...harness.deps,
      openPrivateLocalWorkspaceAgentStream,
    });
    try {
      await runtime.start();
      harness.activateRelationships();
      await runtime.whenProjectsSettled();
      await expect(runtime.openExternalStream({ endpointId: deriveWorkspaceSyncEndpointId(relationship.relationshipId, 'alpha') }))
        .resolves.toBe(stream);
      expect(harness.deps.launchLocalAgent).not.toHaveBeenCalled();
    } finally {
      await runtime.stop();
    }
  });

  it('forwards broker open cancellation into the controller machine-carrier path', async () => {
    const harness = boundaries();
    const stopped = Object.assign(new Error('test transport stopped'), { code: 'cancelled' });
    let transportSignal: AbortSignal | undefined;
    const openMachineCarrierTunnel = async (input: Readonly<{ signal?: AbortSignal }>) => {
      transportSignal = input.signal;
      throw stopped;
    };
    const runtime = createDaemonWorkspaceSyncRuntime({
      ...harness.deps,
      openMachineCarrierTunnel,
    });
    await runtime.start();
    harness.activateRelationships();
    await runtime.whenProjectsSettled();
    const brokerConfig = harness.createBroker.mock.calls[0]?.[0];
    if (!brokerConfig) throw new Error('broker was not created');
    const abort = new AbortController();

    await expect(brokerConfig.openExternalStream({
      endpointId: deriveWorkspaceSyncEndpointId(relationship.relationshipId, 'beta'),
      requestId: 'request-cancel-1',
      expiresAtMs: Date.now() + 1_000,
      signal: abort.signal,
    })).rejects.toBe(stopped);
    expect(transportSignal).toBe(abort.signal);
    await runtime.stop();
  });

  it('uses the daemon target authority for root-free remote previews', async () => {
    const harness = boundaries();
    const runtime = createDaemonWorkspaceSyncRuntime(harness.deps);
    await runtime.start();
    harness.activateRelationships();
    await runtime.whenProjectsSettled();

    await expect(runtime.managedWorkspaceSync.readFile({
      relationshipId: relationship.relationshipId,
      side: 'beta',
      path: 'src/index.ts',
      maxBytes: 1024,
    })).resolves.toEqual({ status: 'missing' });
    expect(harness.readFileAtTarget).toHaveBeenCalledWith({
      relationshipId: relationship.relationshipId,
      targetMachineId: 'machine-2',
      targetWorkspaceRefId: 'beta-ref',
      path: 'src/index.ts',
      maxBytes: 1024,
      signal: undefined,
    });
    await runtime.stop();
  });

});
