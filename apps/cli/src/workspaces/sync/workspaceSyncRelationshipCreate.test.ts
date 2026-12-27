import { describe, expect, it, vi } from 'vitest';

import {
  computeWorkspaceSyncPolicyDigest,
  type WorkspaceSyncPersistentModeV1,
  type WorkspaceSyncRelationshipV1,
  type WorkspaceSyncStatusV1,
} from '@happier-dev/protocol';

import { parseProjectAccountSnapshotV1 } from '@happier-dev/protocol/projects/projectAccountSnapshotV1';
import type { ProjectAccountSnapshotMutationResult } from '@/workspaces/projectAccountRows';
import { createWorkspaceSyncRelationshipOwner, type ProjectAccountSnapshotMutation } from './workspaceSyncRelationshipOwner';
import { createWorkspaceSyncRelationshipForProject } from './workspaceSyncRelationshipCreate';

const policy = Object.freeze({
  v: 1 as const,
  selection: 'all_files' as const,
  extraIgnorePatterns: Object.freeze([]),
  extraIncludePatterns: Object.freeze([]),
  policyDigest: computeWorkspaceSyncPolicyDigest({
    v: 1,
    selection: 'all_files',
    extraIgnorePatterns: [],
    extraIncludePatterns: [],
  }),
});

function status(
  relationshipId: string,
  overrides: Partial<WorkspaceSyncStatusV1> = {},
): WorkspaceSyncStatusV1 {
  return {
    relationshipId,
    controllerMachineId: 'machine_source',
    state: 'watching',
    alphaPath: '/source',
    betaPath: '/target',
    mode: 'keep_both_in_sync',
    endpointStates: {
      alpha: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 },
      beta: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 },
    },
    conflictCount: 0,
    lastCycleObservedAtMs: 1,
    ...overrides,
  };
}

type EnsurePreparation = Readonly<{
  transient: true;
  targetBootstrap: 'use_existing' | 'materialize_from_source_workspace';
}>;

function createHarness(options: Readonly<{
  /** Engine facts the first completed cycle reports for the new link. */
  preparedStatus?: (relationshipId: string) => WorkspaceSyncStatusV1;
  existingRelationships?: readonly WorkspaceSyncRelationshipV1[];
  freshTarget?: boolean;
  targetCopy?: 'present' | 'absent' | 'unavailable';
  managedSource?: boolean;
}> = {}) {
  let failReadAfterNextWrite = false;
  let failRead = false;
  let snapshot = parseProjectAccountSnapshotV1({
    workspaceRefs: [
      options.managedSource
        ? { v: 2, kind: 'managed', id: 'source_ref', serverId: 'server_a', managedId: 'managed_source',
          controller: { machineId: 'machine_source', installationId: 'installation_source' }, rootPath: '/source', createdAtMs: 1 }
        : { id: 'source_ref', serverId: 'server_a', machineId: 'machine_source', rootPath: '/source', createdAtMs: 1 },
      ...(options.freshTarget ? [] : [{ id: 'target_ref', serverId: 'server_a', machineId: 'machine_target', rootPath: '/target', createdAtMs: 1 }]),
    ],
    relationships: options.existingRelationships ?? [],
  });
  const mutateProjectSnapshot: ProjectAccountSnapshotMutation = vi.fn(async mutate => {
    snapshot = await mutate(snapshot);
    if (failReadAfterNextWrite) {
      failReadAfterNextWrite = false;
      failRead = true;
      return { status: 'outcomeUnknown', lastKnownVersion: 1 } satisfies ProjectAccountSnapshotMutationResult;
    }
    return { status: 'applied', version: 1, snapshot } satisfies ProjectAccountSnapshotMutationResult;
  });
  const ensurePreparations: (EnsurePreparation | undefined)[] = [];
  const ensureRelationship = vi.fn(async (
    definition: WorkspaceSyncRelationshipV1,
    _signal?: AbortSignal,
    preparation?: EnsurePreparation,
  ) => {
    ensurePreparations.push(preparation);
    return status(definition.relationshipId);
  });
  const flushRelationship = vi.fn(async (relationshipId: string) => (
    options.preparedStatus?.(relationshipId) ?? status(relationshipId)
  ));
  const terminateRelationshipRuntime = vi.fn(async () => undefined);
  const commitRelationshipTarget = vi.fn(async () => undefined);
  const owner = createWorkspaceSyncRelationshipOwner({
    localMachineId: 'machine_source',
    mutateProjectSnapshot,
    readProjectSnapshot: async () => {
      if (failRead) {
        failRead = false;
        throw new Error('Home read unavailable');
      }
      return snapshot;
    },
    ensureRelationship,
    resumeRelationship: async relationshipId => status(relationshipId),
    flushRelationship,
    terminateRelationshipRuntime,
    commitRelationshipTarget,
    waitForProjectReconciliation: async () => undefined,
    createId: (() => {
      const values = ['unexpected_source', 'unexpected_target'];
      return () => values.shift() ?? 'unexpected_id';
    })(),
    deriveRelationshipId: (operationId) => `relationship_${operationId}`,
    nowMs: () => 100,
    observeRelationshipTarget: async () => {
      if (options.targetCopy === 'unavailable') throw new Error('Target offline');
      return options.targetCopy ?? 'present';
    },
  });
  return {
    dependencies: {
      localServerId: 'server_a',
      localMachineId: 'machine_source',
      resolveWorkspaceRef: (workspaceRefId: string) => {
        return snapshot.workspaceRefs.find(ref => ref.id === workspaceRefId) ?? null;
      },
      relationshipOwner: owner,
    },
    loseNextWriteAcknowledgement: () => { failReadAfterNextWrite = true; },
    ensurePreparations,
    ensureRelationship,
    terminateRelationshipRuntime,
    commitRelationshipTarget,
    owner,
    readRelationships: () => snapshot.relationships,
    readRefs: () => snapshot.workspaceRefs,
  };
}

function request(overrides: Readonly<{
  mode?: WorkspaceSyncPersistentModeV1;
  destinationIntent?: 'use_existing' | 'materialize_from_source_workspace';
  operationId?: string;
  sourceWorkspaceRefId?: string;
}> = {}) {
  return {
    v: 1 as const,
    operationId: overrides.operationId ?? 'link_1',
    actionInput: {
      v: 1 as const,
      sourceWorkspaceRefId: overrides.sourceWorkspaceRefId ?? 'source_ref',
      targetMachineId: 'machine_target',
      targetPath: '/target',
      mode: overrides.mode ?? ('keep_both_in_sync' as const),
      contentPolicy: policy,
      destinationIntent: overrides.destinationIntent ?? ('use_existing' as const),
    },
  };
}

describe('createWorkspaceSyncRelationshipForProject', () => {
  it('explicitly replaces immutable mode while preserving the endpoint refs and attached folder intent', async () => {
    const h = createHarness();
    const initial = await createWorkspaceSyncRelationshipForProject(h.dependencies, request());
    const refs = h.readRefs();
    const replacement = request({ operationId: 'replace_1', mode: 'keep_synced' });
    const result = await createWorkspaceSyncRelationshipForProject(h.dependencies, {
      ...replacement, actionInput: { ...replacement.actionInput, replaceRelationshipId: initial.relationshipId },
    });
    expect(result.relationshipId).toBe('relationship_replace_1');
    expect(h.readRelationships()).toMatchObject([{ relationshipId: result.relationshipId, mode: 'keep_synced' }]);
    expect(h.readRelationships()).toHaveLength(1);
    expect(h.readRefs()).toEqual(refs);
    expect(h.ensurePreparations.at(-1)).toMatchObject({ targetBootstrap: 'use_existing' });
    const replay = await createWorkspaceSyncRelationshipForProject(h.dependencies, {
      ...replacement, actionInput: { ...replacement.actionInput, replaceRelationshipId: initial.relationshipId },
    });
    expect(replay).toMatchObject({ relationshipId: result.relationshipId, created: false });
  });

  it('refuses replacement aimed at another endpoint before retiring the selected link', async () => {
    const h = createHarness();
    const initial = await createWorkspaceSyncRelationshipForProject(h.dependencies, request());
    const replacement = request({ operationId: 'replace_wrong_target', mode: 'keep_synced' });
    await expect(createWorkspaceSyncRelationshipForProject(h.dependencies, {
      ...replacement, actionInput: { ...replacement.actionInput, targetPath: '/different', replaceRelationshipId: initial.relationshipId },
    })).rejects.toMatchObject({ code: 'relationship_definition_conflict' });
    expect(h.readRelationships()).toMatchObject([{ relationshipId: initial.relationshipId, mode: 'keep_both_in_sync' }]);
    expect(h.readRelationships()).toHaveLength(1);
  });
  it('refuses replacement that reuses the selected link identity', async () => {
    const h = createHarness();
    const initial = await createWorkspaceSyncRelationshipForProject(h.dependencies, request());
    const replacement = request({ mode: 'keep_synced' });
    await expect(createWorkspaceSyncRelationshipForProject(h.dependencies, {
      ...replacement, actionInput: { ...replacement.actionInput, replaceRelationshipId: initial.relationshipId },
    })).rejects.toMatchObject({ code: 'relationship_definition_conflict' });
    expect(h.readRelationships()).toMatchObject([{ relationshipId: initial.relationshipId, mode: 'keep_both_in_sync' }]);
    expect(h.terminateRelationshipRuntime).not.toHaveBeenCalled();
  });
  it('keeps the selected worker link when its target no longer belongs to the source Project', async () => {
    const previous: WorkspaceSyncRelationshipV1 = { v: 1, relationshipId: 'worker', controllerMachineId: 'machine_source',
      alphaWorkspaceRefId: 'source_ref', betaWorkspaceRefId: 'target_ref', mode: 'keep_synced', contentPolicy: policy,
      provenance: { kind: 'worker_clean_copy', sourceWorkspaceRefId: 'source_ref', targetWorkspaceRefId: 'target_ref' },
      committedAtMs: 1, enabled: true, createdAtMs: 1, updatedAtMs: 1 };
    const h = createHarness({ existingRelationships: [previous] });
    const raw = request({ operationId: 'replace_worker', mode: 'keep_synced' });
    await expect(createWorkspaceSyncRelationshipForProject(h.dependencies, {
      ...raw, actionInput: { ...raw.actionInput, purpose: 'worker_clean_copy', replaceRelationshipId: previous.relationshipId },
    })).rejects.toMatchObject({ code: 'project_workspace_changed' });
    expect(h.readRelationships()).toEqual([previous]);
    expect(h.terminateRelationshipRuntime).not.toHaveBeenCalled();
  });
  it('keeps a committed copy when Home loses the write acknowledgement and readback is unavailable', async () => {
    const h = createHarness({ freshTarget: true, targetCopy: 'present' });
    h.commitRelationshipTarget.mockImplementationOnce(async () => { h.loseNextWriteAcknowledgement(); });
    const raw = request({ mode: 'keep_synced', destinationIntent: 'materialize_from_source_workspace' });
    const worker = { ...raw, actionInput: { ...raw.actionInput, purpose: 'worker_clean_copy' as const } };
    await expect(createWorkspaceSyncRelationshipForProject(h.dependencies, worker)).rejects.toMatchObject({ code: 'indeterminate' });
    expect(h.readRelationships()).toEqual([expect.objectContaining({ enabled: true, committedAtMs: expect.any(Number) })]);
    await expect(h.owner.observeCreation({ ...worker, serverId: 'server_a' })).resolves.toMatchObject({ outcome: 'succeeded' });
  });

  it('observes an interrupted admission without preparing another copy and distinguishes committed, absent and offline targets', async () => {
    const raw = request({ mode: 'keep_synced', destinationIntent: 'materialize_from_source_workspace' });
    const worker = { ...raw, actionInput: { ...raw.actionInput, purpose: 'worker_clean_copy' as const } };
    for (const targetCopy of ['present', 'absent', 'unavailable'] as const) {
      const h = createHarness({ targetCopy, freshTarget: true });
      await createWorkspaceSyncRelationshipForProject(h.dependencies, worker);
      const effects = h.ensureRelationship.mock.calls.length;
      const observation = await h.owner.observeCreation({ ...worker, serverId: 'server_a' });
      expect(observation).toMatchObject(targetCopy === 'present'
        ? { outcome: 'succeeded', relationshipId: 'relationship_link_1', targetWorkspaceRefId: 'unexpected_source' }
        : targetCopy === 'absent' ? { outcome: 'failed', errorCode: 'workspace_sync_copy_absent' }
          : { outcome: 'unknown' });
      expect(h.ensureRelationship.mock.calls).toHaveLength(effects);
    }
    const h = createHarness();
    await expect(h.owner.observeCreation({ ...worker, serverId: 'server_a' })).resolves.toEqual({
      outcome: 'failed', errorCode: 'workspace_sync_relationship_not_committed',
    });
    expect(h.ensureRelationship).not.toHaveBeenCalled();
  });

  it.each([null, undefined])('does not observe an uncommitted copy as created (timestamp=%s)', async committedAtMs => {
    const raw = request({ mode: 'keep_synced', destinationIntent: 'materialize_from_source_workspace' });
    const worker = { ...raw, actionInput: { ...raw.actionInput, purpose: 'worker_clean_copy' as const } };
    const h = createHarness({ existingRelationships: [{ v: 1, relationshipId: 'relationship_link_1',
      controllerMachineId: 'machine_source', alphaWorkspaceRefId: 'source_ref', betaWorkspaceRefId: 'target_ref',
      mode: 'keep_synced', contentPolicy: policy, enabled: true, createdAtMs: 1, updatedAtMs: 1,
      ...(committedAtMs === null ? { committedAtMs } : {}),
      provenance: { kind: 'worker_clean_copy', sourceWorkspaceRefId: 'source_ref', targetWorkspaceRefId: 'target_ref' } }] });
    await expect(h.owner.observeCreation({ ...worker, serverId: 'server_a' })).resolves.toEqual({
      outcome: 'failed', errorCode: 'workspace_sync_relationship_not_committed',
    });
    expect(h.readRelationships()).toHaveLength(1);
  });

  it('keeps an admitted creation unknown while its original effect is still active', async () => {
    const h = createHarness({ freshTarget: true, targetCopy: 'absent' });
    const requested = request({ mode: 'keep_synced', destinationIntent: 'materialize_from_source_workspace' });
    const raw = { ...requested, actionInput: { ...requested.actionInput, purpose: 'worker_clean_copy' as const } };
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const pending = new Promise<void>(resolve => { release = resolve; });
    h.ensureRelationship.mockImplementationOnce(async definition => { entered(); await pending; return status(definition.relationshipId); });
    const creation = createWorkspaceSyncRelationshipForProject(h.dependencies, raw);
    await started;
    try {
      await expect(h.owner.observeCreation({ ...raw, serverId: 'server_a' })).resolves.toEqual({ outcome: 'unknown' });
    } finally { release(); await creation; }
  });

  it('creates a dedicated copy at the explicitly chosen root with provenance before bootstrap and preserves it on retry', async () => {
    const h = createHarness({ freshTarget: true });
    const raw = request({ mode: 'keep_synced', destinationIntent: 'materialize_from_source_workspace' });
    const worker = { ...raw, actionInput: { ...raw.actionInput, purpose: 'worker_clean_copy' } };
    let firstBootstrap = true;
    h.ensureRelationship.mockImplementation(async definition => {
      if (firstBootstrap) expect(h.readRelationships()[0]).toMatchObject({ enabled: false, committedAtMs: null, provenance: {
        kind: 'worker_clean_copy', sourceWorkspaceRefId: 'source_ref', targetWorkspaceRefId: 'unexpected_source',
      } });
      firstBootstrap = false;
      return status(definition.relationshipId);
    });
    const first = await createWorkspaceSyncRelationshipForProject(h.dependencies, worker);
    expect(h.readRefs().find(ref => ref.id === first.targetWorkspaceRefId)).toMatchObject({
      rootPath: '/target', machineId: 'machine_target', projectKey: 'source_ref',
    });
    expect(h.readRelationships()[0]).toMatchObject({ enabled: true, committedAtMs: 100, provenance: {
      kind: 'worker_clean_copy', sourceWorkspaceRefId: 'source_ref', targetWorkspaceRefId: first.targetWorkspaceRefId,
    } });
    await expect(createWorkspaceSyncRelationshipForProject(h.dependencies, worker)).resolves.toMatchObject({ created: false });
    expect(h.readRelationships()).toHaveLength(1);
    await h.owner.setEnabled(first.relationshipId, false);
    expect(h.readRelationships()[0]).toMatchObject({ enabled: false, committedAtMs: 100 });
    await h.owner.setEnabled(first.relationshipId, true);
    expect(h.readRelationships()[0]).toMatchObject({ enabled: true, committedAtMs: 100 });
  });

  it('never upgrades an ordinary existing relationship into a worker copy', async () => {
    const ordinary: WorkspaceSyncRelationshipV1 = { v: 1, relationshipId: 'ordinary', controllerMachineId: 'machine_source',
      alphaWorkspaceRefId: 'source_ref', betaWorkspaceRefId: 'target_ref', mode: 'keep_synced', contentPolicy: policy,
      enabled: true, createdAtMs: 1, updatedAtMs: 1 };
    const h = createHarness({ existingRelationships: [ordinary] });
    const raw = request({ mode: 'keep_synced', destinationIntent: 'materialize_from_source_workspace' });
    await expect(createWorkspaceSyncRelationshipForProject(h.dependencies,
      { ...raw, actionInput: { ...raw.actionInput, purpose: 'worker_clean_copy' } }))
      .rejects.toMatchObject({ code: 'relationship_provenance_conflict' });
    expect(h.readRelationships()).toEqual([ordinary]);
    expect(h.ensureRelationship).not.toHaveBeenCalled();
  });
  it('refuses a worker folder already admitted to a different Project without rebinding or bootstrapping it', async () => {
    const h = createHarness();
    const before = h.readRefs();
    const raw = request({ mode: 'keep_synced', destinationIntent: 'materialize_from_source_workspace' });
    await expect(createWorkspaceSyncRelationshipForProject(h.dependencies,
      { ...raw, actionInput: { ...raw.actionInput, purpose: 'worker_clean_copy' } }))
      .rejects.toMatchObject({ code: 'project_workspace_changed' });
    expect(h.readRefs().map(ref => [ref.id, ref.projectKey ?? ref.id])).toEqual(before.map(ref => [ref.id, ref.projectKey ?? ref.id]));
    expect(h.readRelationships()).toEqual([]);
    expect(h.ensureRelationship).not.toHaveBeenCalled();
  });
  it('attaches a divergent existing checkout without reseeding it, commits one definition, and reports the conflict', async () => {
    // The whole point of "Use existing folder": both machines already hold work
    // and the person keeps both. Reseeding here would destroy the target's.
    const harness = createHarness({
      preparedStatus: (relationshipId) => status(relationshipId, { state: 'conflicted', conflictCount: 3 }),
    });

    const result = await createWorkspaceSyncRelationshipForProject(
      harness.dependencies,
      request({ destinationIntent: 'use_existing' }),
    );

    expect(harness.ensurePreparations).toEqual([
      expect.objectContaining({ transient: true, targetBootstrap: 'use_existing' }),
    ]);
    expect(harness.readRelationships()).toEqual([
      expect.objectContaining({
        relationshipId: 'relationship_link_1',
        alphaWorkspaceRefId: 'source_ref',
        betaWorkspaceRefId: 'target_ref',
        mode: 'keep_both_in_sync',
        enabled: true,
      }),
    ]);
    expect(harness.commitRelationshipTarget).toHaveBeenCalledOnce();
    expect(harness.terminateRelationshipRuntime).not.toHaveBeenCalled();
    // Initial conflicts are a successful link that needs attention, so the
    // caller receives the committed relationship and the real engine facts.
    expect(result).toEqual(expect.objectContaining({
      v: 1,
      relationshipId: 'relationship_link_1',
      created: true,
      controllerMachineId: 'machine_source',
      sourceWorkspaceRefId: 'source_ref',
      targetWorkspaceRefId: 'target_ref',
    }));
    expect(result.status).toEqual(expect.objectContaining({ state: 'conflicted', conflictCount: 3 }));
  });

  it('carries an explicit source-materialization intent to the bootstrap owner', async () => {
    const harness = createHarness();

    await createWorkspaceSyncRelationshipForProject(
      harness.dependencies,
      request({ destinationIntent: 'materialize_from_source_workspace' }),
    );

    expect(harness.ensurePreparations).toEqual([
      expect.objectContaining({ targetBootstrap: 'materialize_from_source_workspace' }),
    ]);
  });

  it('does not alias a new operation identity to an existing endpoint pair', async () => {
    const existing: WorkspaceSyncRelationshipV1 = {
      v: 1,
      relationshipId: 'relationship_existing',
      controllerMachineId: 'machine_source',
      alphaWorkspaceRefId: 'source_ref',
      betaWorkspaceRefId: 'target_ref',
      mode: 'keep_both_in_sync',
      contentPolicy: policy,
      enabled: true,
      createdAtMs: 1,
      updatedAtMs: 1,
    };
    const harness = createHarness({ existingRelationships: [existing] });

    await expect(createWorkspaceSyncRelationshipForProject(
      harness.dependencies,
      request({ operationId: 'link_2' }),
    )).rejects.toMatchObject({ code: 'relationship_replacement_required' });

    expect(harness.readRelationships()).toHaveLength(1);
    expect(harness.ensureRelationship).not.toHaveBeenCalled();
  });

  it('retries the same admitted operation without creating a second relationship', async () => {
    const harness = createHarness();
    const first = await createWorkspaceSyncRelationshipForProject(harness.dependencies, request());
    const retry = await createWorkspaceSyncRelationshipForProject(harness.dependencies, request());

    expect(first.created).toBe(true);
    expect(retry).toMatchObject({ relationshipId: first.relationshipId, created: false });
    expect(harness.readRelationships()).toHaveLength(1);
  });

  it('refuses a selection whose workspace is hosted by another machine before touching files', async () => {
    const harness = createHarness();

    await expect(createWorkspaceSyncRelationshipForProject(
      harness.dependencies,
      request({ sourceWorkspaceRefId: 'target_ref' }),
    )).rejects.toMatchObject({ code: 'workspace_sync_controller_mismatch' });
    expect(harness.ensureRelationship).not.toHaveBeenCalled();
    expect(harness.readRelationships()).toEqual([]);
  });

  it('links a managed source to a controller folder while retaining its guest namespace', async () => {
    const harness = createHarness({ managedSource: true });
    const refs = harness.readRefs();

    await expect(createWorkspaceSyncRelationshipForProject(
      harness.dependencies,
      request(),
    )).resolves.toMatchObject({ created: true, sourceWorkspaceRefId: 'source_ref', targetWorkspaceRefId: 'target_ref' });

    expect(harness.readRelationships()).toEqual([expect.objectContaining({
      alphaWorkspaceRefId: 'source_ref', betaWorkspaceRefId: 'target_ref',
    })]);
    expect(harness.readRefs()).toEqual([
      refs[0],
      expect.objectContaining({ id: 'target_ref', machineId: 'machine_target', rootPath: '/target' }),
    ]);
  });

  it('refuses a selection that is not present in current settings', async () => {
    const harness = createHarness();

    await expect(createWorkspaceSyncRelationshipForProject(
      harness.dependencies,
      request({ sourceWorkspaceRefId: 'removed_ref' }),
    )).rejects.toMatchObject({ code: 'workspace_ref_not_ready' });
    expect(harness.ensureRelationship).not.toHaveBeenCalled();
  });

  it('cancels after preparation without publishing a relationship or a duplicate attempt', async () => {
    const harness = createHarness();
    const controller = new AbortController();
    harness.ensureRelationship.mockImplementationOnce(async (definition) => {
      controller.abort();
      return status(definition.relationshipId);
    });

    await expect(createWorkspaceSyncRelationshipForProject(
      harness.dependencies,
      request({ operationId: 'link_3' }),
      controller.signal,
    )).rejects.toThrow();

    // Staged disabled intent is rolled back and the transient runtime is
    // terminated exactly once; nothing durable advertises a half-made link.
    expect(harness.readRelationships()).toEqual([]);
    expect(harness.terminateRelationshipRuntime).toHaveBeenCalledOnce();
    expect(harness.commitRelationshipTarget).not.toHaveBeenCalled();
  });
});
