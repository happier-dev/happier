import { describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertIndexedProjectAccountSnapshotTransition, parseIndexedProjectAccountSnapshotV1, parseProjectAccountSnapshotV1 } from '@happier-dev/protocol/projects/projectAccountSnapshotV1';
import { createWorkspaceRootOwnershipManager } from './workspaceSyncRootOwnership';
import { createWorkspaceSyncTargetAuthority } from './workspaceSyncTargetAuthority';
import { computeWorkspaceSyncRootFingerprint } from './workspaceSyncTargetBootstrap';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { createProjectWorkerAdmission } from '@/workspaces/execution/projectWorkerAdmission';
import { createRpcCallError } from '@happier-dev/protocol/rpcErrors';

import {
  computeWorkspaceSyncPolicyDigest,
  type WorkspaceSyncStatusV1,
} from '@happier-dev/protocol';
import type { ProjectAccountSnapshotMutationResult } from '@/workspaces/projectAccountRows';

import {
  createWorkspaceSyncRelationshipOwner,
  WorkspaceSyncPreparationRefusal,
  type ProjectAccountSnapshotMutation,
  type WorkspaceSyncRelationshipOwnerOptions,
} from './workspaceSyncRelationshipOwner';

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

function status(id: string): WorkspaceSyncStatusV1 {
  return {
    relationshipId: id,
    controllerMachineId: 'machine_source',
    state: 'watching',
    alphaPath: '/source',
    betaPath: '/target',
    mode: 'keep_synced',
    endpointStates: {
      alpha: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 },
      beta: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 },
    },
    conflictCount: 0,
    lastCycleObservedAtMs: 1,
  };
}

function createHarness(
  retirement: Pick<WorkspaceSyncRelationshipOwnerOptions, 'removeCommittedRelationshipTarget' | 'prepareRequesterTarget'> = {},
  initialSnapshot: Readonly<Record<string, unknown>> = { workspaceRefs: [], relationships: [] },
) {
  let settings: Readonly<Record<string, unknown>> = initialSnapshot;
  let beforeNextMutation: ((current: Readonly<Record<string, unknown>>) => Readonly<Record<string, unknown>>) | undefined;
  let returnOutcomeUnknownAfterApplying = false;
  let returnOutcomeUnknownWithoutApplying = false;
  let failNextRead = false;
  const mutateProjectSnapshot: ProjectAccountSnapshotMutation = vi.fn(async (mutate) => {
    if (returnOutcomeUnknownWithoutApplying) {
      returnOutcomeUnknownWithoutApplying = false;
      return { status: 'outcomeUnknown', lastKnownVersion: 1 } satisfies ProjectAccountSnapshotMutationResult;
    }
    if (beforeNextMutation) {
      settings = beforeNextMutation(settings);
      beforeNextMutation = undefined;
    }
    const basis = parseIndexedProjectAccountSnapshotV1(settings);
    const proposal = parseIndexedProjectAccountSnapshotV1(await mutate(basis.snapshot));
    assertIndexedProjectAccountSnapshotTransition(basis, proposal);
    settings = proposal.snapshot;
    if (returnOutcomeUnknownAfterApplying) {
      returnOutcomeUnknownAfterApplying = false;
      return { status: 'outcomeUnknown', lastKnownVersion: 1 } satisfies ProjectAccountSnapshotMutationResult;
    }
    return { status: 'applied', version: 1, snapshot: settings as never } satisfies ProjectAccountSnapshotMutationResult;
  });
  const ensureRelationship = vi.fn(async (definition) => status(definition.relationshipId));
  const flushRelationship = vi.fn(async (id: string) => status(id));
  const terminateRelationshipRuntime = vi.fn(async () => undefined);
  const commitRelationshipTarget = vi.fn(async () => undefined);
  const waitForProjectReconciliation = vi.fn(async (_settingsVersion: number, _signal?: AbortSignal) => undefined);
  const admission = createProjectWorkerAdmission({ machineId: 'machine_target', admissionDrain: createDaemonAdmissionDrain(),
    readPolicy: async () => ({ status: 'ready', policy: { accepting: true, runAtMost: 1 }, source: 'default', metadataVersion: 1 }),
  });
  const owner = createWorkspaceSyncRelationshipOwner({
    localMachineId: 'machine_source',
    mutateProjectSnapshot,
    readProjectSnapshot: async () => {
      if (failNextRead) {
        failNextRead = false;
        throw new Error('settings read unavailable');
      }
      return settings;
    },
    ensureRelationship,
    resumeRelationship: ensureRelationship,
    flushRelationship,
    terminateRelationshipRuntime,
    commitRelationshipTarget,
    waitForProjectReconciliation,
    readRelationshipDependencies: async (relationship) => ({ dependencies: admission.dependencies().filter((dependency) => (
      dependency.relationshipId === relationship.relationshipId
      || dependency.workspaceRefId === relationship.alphaWorkspaceRefId || dependency.workspaceRefId === relationship.betaWorkspaceRefId
    )) }),
    createId: (() => {
      const values = ['source_ref', 'target_ref'];
      return () => values.shift() ?? 'unexpected_id';
    })(),
    deriveRelationshipId: (operationId) => operationId === 'handoff_1' ? 'relationship_1' : `relationship_${operationId}`,
    nowMs: () => 100,
    ...retirement,
  });
  return {
    owner,
    read: () => settings,
    mutateProjectSnapshot,
    ensureRelationship,
    flushRelationship,
    terminateRelationshipRuntime,
    commitRelationshipTarget,
    waitForProjectReconciliation,
    admission,
    applyNextMutationWithUnknownOutcome: () => { returnOutcomeUnknownAfterApplying = true; },
    loseNextMutationOutcomeWithoutApplying: () => { returnOutcomeUnknownWithoutApplying = true; },
    failNextSettingsRead: () => { failNextRead = true; },
    beforeNextSettingsMutation: (mutate: (current: Readonly<Record<string, unknown>>) => Readonly<Record<string, unknown>>) => {
      beforeNextMutation = mutate;
    },
  };
}

const createInput = {
  operationId: 'handoff_1',
  serverId: 'server_a',
  sourceMachineId: 'machine_source',
  sourceRootPath: '/source',
  targetMachineId: 'machine_target',
  targetRootPath: '/target',
  mode: 'keep_synced' as const,
  contentPolicy: policy,
  targetBootstrap: 'use_existing' as const,
  flushBeforeCommit: true as const,
};

/** Home persistence boundary fixture: an already-created worker copy, not ordinary prepareCreate conversion. */
function workerCopySnapshot(sourceRootPath = '/source', targetRootPath = '/target', enabled = true) {
  return parseProjectAccountSnapshotV1({
    workspaceRefs: [
      { id: 'source_ref', serverId: 'server_a', machineId: 'machine_source', rootPath: sourceRootPath, createdAtMs: 100 },
      { id: 'target_ref', serverId: 'server_a', machineId: 'machine_target', rootPath: targetRootPath, createdAtMs: 100 },
    ],
    relationships: [{ v: 1, relationshipId: 'relationship_1', controllerMachineId: 'machine_source',
      alphaWorkspaceRefId: 'source_ref', betaWorkspaceRefId: 'target_ref', mode: 'keep_synced', contentPolicy: policy,
      enabled, createdAtMs: 100, updatedAtMs: 100,
      provenance: { kind: 'worker_clean_copy', sourceWorkspaceRefId: 'source_ref', targetWorkspaceRefId: 'target_ref' } }],
  });
}

describe('WorkspaceSyncRelationshipOwner', () => {
  it.each([undefined, 'project_files'] as const)('persists and reopens one native endpoint with %s purpose without collapsing it into the host root', async purpose => {
    const harness = createHarness({}, { workspaceRefs: [{ id: 'source_ref', projectKey: 'accepted-project', serverId: 'server_a',
      machineId: 'machine_source', rootPath: '/source', createdAtMs: 1 }], relationships: [] });
    const { targetMachineId: _targetMachineId, ...hostInput } = createInput;
    const input = { ...hostInput, targetRootPath: createInput.sourceRootPath,
      sourceWorkspaceRefId: 'source_ref', targetWorkspaceRefId: 'target_ref', ...(purpose ? { purpose } : {}),
      targetManaged: { managedId: 'guest', controller: { machineId: 'machine_source', installationId: 'install' } } };
    const first = await harness.owner.prepareCreate(input);
    await first.commit();
    const snapshot = parseProjectAccountSnapshotV1(harness.read());
    expect(snapshot.workspaceRefs).toHaveLength(2);
    expect(snapshot.workspaceRefs.find(ref => ref.id === first.relationship.betaWorkspaceRefId)).toMatchObject({
      v: 2, kind: 'managed', managedId: 'guest', controller: input.targetManaged.controller,
      projectKey: purpose === 'project_files' ? 'accepted-project' : 'target_ref',
    });
    expect(first.relationship).not.toHaveProperty('provenance');
    const reopened = createHarness({}, harness.read());
    const reused = await reopened.owner.prepareCreate(input);
    expect(reused.reused).toBe(true);
    expect(reused.relationship).toEqual(first.relationship);
    expect(parseProjectAccountSnapshotV1(reopened.read()).workspaceRefs).toHaveLength(2);
    await reused.commit();
  });
  it('persists the endpoint identities already prepared by an admitted native Open', async () => {
    const harness = createHarness();
    const prepared = await harness.owner.prepareCreate({
      operationId: 'handoff_1', serverId: 'server', sourceMachineId: 'machine_source', sourceRootPath: '/source',
      targetMachineId: 'machine_target', targetRootPath: '/target', sourceWorkspaceRefId: 'native-source',
      targetWorkspaceRefId: 'native-target', mode: 'keep_synced', contentPolicy: policy,
      targetBootstrap: 'materialize_from_source_workspace', flushBeforeCommit: true,
    });
    expect(prepared.relationship).toMatchObject({ alphaWorkspaceRefId: 'native-source', betaWorkspaceRefId: 'native-target' });
  });

  it.each([
    { label: undefined, name: 'source' },
    { label: 'Shop', name: 'Shop' },
  ])('names a Session’s own copy after the folder it was made from ($name)', async ({ label, name }) => {
    const { workspaceRefs, relationships } = parseProjectAccountSnapshotV1({ workspaceRefs: [
      { id: 'source-ref', serverId: 'server', machineId: 'machine_source', rootPath: '/source', createdAtMs: 1, ...(label ? { label } : {}) },
    ], relationships: [] });
    const harness = createHarness({}, { workspaceRefs, relationships });
    const copy = `/home/.happier/session-directories/${'a1'.repeat(32)}`;
    const input = { serverId: 'server', sourceMachineId: 'machine_source', sourceRootPath: '/source', targetMachineId: 'machine_target' };
    await expect(harness.owner.materializeEndpoints({ ...input, targetRootPath: copy })).resolves.toMatchObject({ target: { rootPath: copy, label: name } });
    expect((await harness.owner.materializeEndpoints({ ...input, targetRootPath: '/chosen' })).target.label ?? null).toBeNull();
  });
  it('refuses a prepared endpoint identity when its root already names another Workspace', async () => {
    const harness = createHarness({}, { workspaceRefs: [
      { id: 'source-ref', serverId: 'server', machineId: 'machine_source', rootPath: '/source', createdAtMs: 1 },
      { id: 'existing-target', serverId: 'server', machineId: 'machine_target', rootPath: '/target', createdAtMs: 1 },
    ], relationships: [] });
    await expect(harness.owner.materializeEndpoints({ serverId: 'server', sourceMachineId: 'machine_source', sourceRootPath: '/source',
      targetMachineId: 'machine_target', targetRootPath: '/target', sourceWorkspaceRefId: 'source-ref', targetWorkspaceRefId: 'native-target' }))
      .rejects.toMatchObject({ code: 'workspace_ref_not_ready' });
  });
  it('keeps ordinary Sync termination but refuses worker retirement of the same unproven relationship', async () => {
    const harness = createHarness();
    const prepared = await harness.owner.prepareCreate(createInput);
    const expectedRelationship = await prepared.commit();
    const retained = harness.read();
    await expect(harness.owner.stop(expectedRelationship.relationshipId, undefined, { expectedRelationship }))
      .rejects.toMatchObject({ code: 'workspace_copy_not_worker' });
    expect(harness.read()).toEqual(retained);
    await harness.owner.stop(expectedRelationship.relationshipId);
    expect(parseProjectAccountSnapshotV1(harness.read()).relationships).toEqual([]);
  });

  it.each(['preserve', 'remove', 'teardown_failed', 'replaced_before_stop', 'replaced_after_stop'] as const)('uses canonical stop with real target custody: %s', async (scenario) => {
    const removeBytes = scenario !== 'preserve';
    const fixture = await realpath(await mkdtemp(join(tmpdir(), 'workspace-relationship-retirement-')));
    const source = join(fixture, 'source');
    const target = join(fixture, 'copy');
    const materializationDirectory = join(fixture, 'materialization');
    await mkdir(source);
    await mkdir(materializationDirectory);
    const harness = createHarness({
      removeCommittedRelationshipTarget: async (_expectedRelationship, approval, retirePreparedWorkspaceCopy) => {
        if (scenario === 'teardown_failed') {
          // The target's native cleanup can refuse without moving physical bytes.
          throw Object.assign(new Error('Native teardown failed'), { code: 'project_setup_step_failed' });
        }
        await authority.removeCommittedCopyHere(approval, { signal: new AbortController().signal,
          localActionContext: { retirePreparedWorkspaceCopy } });
      },
    }, workerCopySnapshot(source, target, false));
    const authority = createWorkspaceSyncTargetAuthority({
      localMachineId: 'machine_target', localServerId: 'server_a',
      getProjectSnapshot: () => ({ ...parseProjectAccountSnapshotV1(harness.read()), source: 'network', accountMode: 'plain',
        organizations: [], rows: [], graphRevision: 1, loadedAtMs: 1, scopeKey: 'scope' }),
      callMachineRpc: async () => { throw new Error('unexpected transport'); },
      assertCommittedCopyRemovalAuthorized: async (receiptId) => {
        // The Artifact persistence/authorization boundary admits only this reviewed fixture receipt.
        if (receiptId !== 'approved-retirement') throw Object.assign(new Error('Not approved'), { code: 'approval_required' });
      },
      readCommittedCopyDependencies: async (input) => harness.admission.dependencies({ workspaceRefId: input.removeTargetCopy?.workspaceRefId }),
      bootstrap: { materializationDirectory, rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }) },
    });
    try {
      const stagedRelationship = parseProjectAccountSnapshotV1(harness.read()).relationships[0]!;
      const prepared = await authority.prepareBootstrapHere({
        v: 1, bootstrapOperationId: 'relationship_1', owner: { kind: 'relationship', relationshipId: 'relationship_1' },
        transientRelationship: { ...stagedRelationship, enabled: true }, targetWorkspaceRefId: 'target_ref', endpointRole: 'beta',
        policyDigest: policy.policyDigest, createIfMissing: true, seedRequestKey: 'a'.repeat(64), targetBootstrap: 'materialize_from_source_workspace',
      });
      await writeFile(join(target, 'copy.txt'), 'committed copy');
      await harness.owner.setEnabled('relationship_1', true);
      await authority.releaseBootstrapHere({ v: 1, bootstrapOperationId: prepared.bootstrapOperationId,
        targetWorkspaceRefId: 'target_ref', reason: 'relationship_committed' });
      const expectedRelationship = parseProjectAccountSnapshotV1(harness.read()).relationships[0]!;
      const removeTargetCopy = { workspaceRefId: 'target_ref', rootFingerprint: await computeWorkspaceSyncRootFingerprint(target) };
      if (removeBytes) {
        const preflightFailure = await harness.owner.stop('relationship_1', undefined, { expectedRelationship, removeTargetCopy,
          approval: { actionReceiptId: 'approved-retirement', actionInput: {
            workspace: { serverId: 'server_a', refId: 'source_ref' }, machineId: 'machine_source', expectedRelationship,
            removeTargetCopy: { ...removeTargetCopy, workspaceRefId: 'source_ref' },
          } },
        }).catch((error: unknown) => error);
        expect(preflightFailure).toMatchObject({ code: 'approval_stale' });
        expect(preflightFailure).not.toHaveProperty('definitionRetired');
        expect(harness.read().relationships).toHaveLength(1);
        await expect(readFile(join(target, 'copy.txt'), 'utf8')).resolves.toBe('committed copy');
      }
      const replaceRoot = async () => {
        await rename(target, join(fixture, 'retained-copy'));
        await mkdir(target);
        await writeFile(join(target, 'user.txt'), 'replacement user root');
      };
      if (scenario === 'replaced_before_stop') await replaceRoot();
      if (scenario === 'replaced_after_stop') {
        // Replace the physical object at the OS boundary after the graph write,
        // while the canonical owner waits for runtime reconciliation.
        harness.waitForProjectReconciliation.mockImplementationOnce(async () => { await replaceRoot(); return undefined; });
      }
      const stopped = harness.owner.stop('relationship_1', undefined, { expectedRelationship,
        ...(removeBytes ? { removeTargetCopy, approval: { actionReceiptId: 'approved-retirement', actionInput: {
          workspace: { serverId: 'server_a', refId: 'source_ref' }, machineId: 'machine_source', expectedRelationship, removeTargetCopy,
        } } } : {}),
      });
      if (scenario === 'teardown_failed') {
        const failure = await stopped.catch((error: unknown) => error);
        expect(failure).toMatchObject({ code: 'project_setup_step_failed' });
        expect(failure).not.toHaveProperty('definitionRetired');
        expect(harness.read().relationships).toEqual([expectedRelationship]);
        await expect(readFile(join(target, 'copy.txt'), 'utf8')).resolves.toBe('committed copy');
        return;
      }
      if (scenario === 'replaced_before_stop' || scenario === 'replaced_after_stop') {
        const failure = await stopped.catch((error: unknown) => error);
        expect(failure).toMatchObject({ code: 'workspace_target_materialization_manual_recovery' });
        if (scenario === 'replaced_after_stop') {
          expect(failure).toHaveProperty('definitionRetired', true);
          expect(harness.read().relationships).toEqual([]);
        } else {
          expect(failure).not.toHaveProperty('definitionRetired');
          expect(harness.read().relationships).toHaveLength(1);
        }
        await expect(readFile(join(target, 'user.txt'), 'utf8')).resolves.toBe('replacement user root');
        await expect(readFile(join(fixture, 'retained-copy', 'copy.txt'), 'utf8')).resolves.toBe('committed copy');
        return;
      }
      await stopped;
      expect(harness.read().relationships).toEqual([]);
      if (removeBytes) await expect(stat(target)).rejects.toMatchObject({ code: 'ENOENT' });
      else await expect(readFile(join(target, 'copy.txt'), 'utf8')).resolves.toBe('committed copy');
    } finally {
      await authority.releaseAllRetainedBootstraps();
      await rm(fixture, { recursive: true, force: true });
    }
  });
  it('refuses retirement and ordinary termination with the actual queued or reserved dependencies', async () => {
    const harness = createHarness({}, workerCopySnapshot());
    const expectedRelationship = parseProjectAccountSnapshotV1(harness.read()).relationships[0]!;
    let finishWork!: () => void;
    const processBoundary = new Promise<void>((resolve) => { finishWork = resolve; });
    let reserved!: () => void;
    const reservation = new Promise<void>((resolve) => { reserved = resolve; });
    const running = harness.admission.execute({ operationId: 'copying', workspaceRefId: 'target_ref', relationshipId: 'relationship_1',
      signal: new AbortController().signal, accept: () => {}, onReserved: reserved,
      run: async () => { await processBoundary; return { kind: 'no_launch', result: { ok: true, result: null } }; },
    });
    await reservation;
    let accepted!: () => void;
    const queued = new Promise<void>((resolve) => { accepted = resolve; });
    const cancellation = new AbortController();
    const waiting = harness.admission.execute({ operationId: 'waiting', workspaceRefId: 'target_ref', relationshipId: 'relationship_1',
      signal: cancellation.signal, accept: accepted,
      run: async () => ({ kind: 'no_launch', result: { ok: true, result: null } }),
    });
    try {
      await queued;
      const dependencies = harness.admission.dependencies();
      expect(dependencies.map((dependency) => dependency.state)).toEqual(['reserved', 'queued']);
      await expect(harness.owner.stop('relationship_1')).rejects.toMatchObject({ code: 'workspace_sync_relationship_in_use', dependencies });
      await expect(harness.owner.stop('relationship_1', undefined, { expectedRelationship }))
        .rejects.toMatchObject({ code: 'workspace_sync_relationship_in_use', dependencies });
      expect(harness.read().relationships).toEqual([expect.objectContaining({ relationshipId: 'relationship_1' })]);
    } finally {
      cancellation.abort();
      finishWork();
      await Promise.all([running, waiting]);
    }
  });

  it('checks the reviewed definition against the latest mutation census before retirement', async () => {
    const harness = createHarness({}, workerCopySnapshot());
    const expectedRelationship = parseProjectAccountSnapshotV1(harness.read()).relationships[0]!;
    await harness.owner.setEnabled('relationship_1', false);
    await expect(harness.owner.stop('relationship_1', undefined, { expectedRelationship }))
      .rejects.toMatchObject({ code: 'relationship_definition_conflict' });
    expect(harness.read().relationships).toEqual([expect.objectContaining({ enabled: false })]);
  });

  it('returns the materialized endpoints from the authenticated Home when ids recur in another Home', async () => {
    const harness = createHarness();
    harness.beforeNextSettingsMutation((current) => ({
      ...current,
      workspaceRefs: [
        { id: 'source_ref', serverId: 'server_b', machineId: 'machine_source', rootPath: '/other-source', createdAtMs: 1 },
        { id: 'target_ref', serverId: 'server_b', machineId: 'machine_target', rootPath: '/other-target', createdAtMs: 1 },
        { id: 'source_ref', serverId: 'server_a', machineId: 'machine_source', rootPath: '/source', createdAtMs: 1 },
        { id: 'target_ref', serverId: 'server_a', machineId: 'machine_target', rootPath: '/target', createdAtMs: 1 },
      ],
    }));
    await expect(harness.owner.materializeEndpoints(createInput)).resolves.toMatchObject({
      source: { id: 'source_ref', serverId: 'server_a', rootPath: '/source' },
      target: { id: 'target_ref', serverId: 'server_a', rootPath: '/target' },
    });
  });

  it.each(['endpoint reconciliation', 'replacement selection', 'requester preflight', 'intent publication'] as const)(
    'withdraws an invocation-created target after refusal during %s', async phase => {
      const code = phase === 'replacement selection' ? 'relationship_not_ready' : 'workspace_root_in_use';
      const refusal = Object.assign(new Error('Target could not be prepared'), { code,
        failureCause: { phase: 'workspace_sync.target.preflight.qualification', errorClass: 'Error', errorCode: code, httpStatus: null } });
      const harness = createHarness(phase === 'requester preflight' ? {
        prepareRequesterTarget: async () => { throw refusal; },
      } : {});
      if (phase === 'endpoint reconciliation') harness.waitForProjectReconciliation.mockRejectedValueOnce(refusal);
      if (phase === 'intent publication') harness.waitForProjectReconciliation.mockImplementationOnce(async () => {
        vi.mocked(harness.mutateProjectSnapshot).mockRejectedValueOnce(refusal);
      });
      const input = { ...createInput,
        ...(phase === 'replacement selection' ? { replaceRelationshipId: 'unavailable' } : {}),
        ...(phase === 'requester preflight' ? { requesterContext: { signal: new AbortController().signal } } : {}) };
      const failure = await harness.owner.prepareCreate(input).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(WorkspaceSyncPreparationRefusal);
      expect(failure).toMatchObject({ code });
      expect(parseProjectAccountSnapshotV1(harness.read())).toMatchObject({
        relationships: [], workspaceRefs: [expect.objectContaining({ id: 'source_ref' })],
      });
      if (phase === 'requester preflight') expect(failure).toMatchObject({ failureCause: refusal.failureCause });
    },
  );

  it('persists and reconciles disabled intent before target preparation, then enables only after READY commit', async () => {
    const harness = createHarness();
    let relationshipAtEnsure: unknown;
    let reconciliationsAtEnsure = 0;
    harness.ensureRelationship.mockImplementationOnce(async (definition) => {
      relationshipAtEnsure = (harness.read().relationships as readonly unknown[])[0];
      reconciliationsAtEnsure = harness.waitForProjectReconciliation.mock.calls.length;
      return status(definition.relationshipId);
    });
    const prepared = await harness.owner.prepareCreate(createInput);

    expect(harness.ensureRelationship).toHaveBeenCalledOnce();
    expect(harness.ensureRelationship).toHaveBeenCalledWith(
      expect.objectContaining({ relationshipId: 'relationship_1', enabled: true }),
      undefined,
      expect.objectContaining({ transient: true }),
    );
    expect(harness.flushRelationship).toHaveBeenCalledWith('relationship_1', undefined);
    expect(relationshipAtEnsure).toEqual(expect.objectContaining({
      relationshipId: 'relationship_1',
      enabled: false,
    }));
    expect(reconciliationsAtEnsure).toBeGreaterThanOrEqual(2);
    expect(harness.read().relationships).toEqual([
      expect.objectContaining({ relationshipId: 'relationship_1', enabled: false }),
    ]);

    await prepared.commit();
    expect(harness.read().relationships).toEqual([
      expect.objectContaining({
        relationshipId: 'relationship_1',
        alphaWorkspaceRefId: 'source_ref',
        betaWorkspaceRefId: 'target_ref',
        enabled: true,
      }),
    ]);
    expect(harness.commitRelationshipTarget).toHaveBeenCalledWith(expect.objectContaining({ relationshipId: 'relationship_1' }));
  });

  it('keeps intent disabled until target READY and removes it when commit refuses', async () => {
    const harness = createHarness();
    const crashAtTargetCommit = new Error('injected process loss before target READY');
    let relationshipAtTargetCommit: unknown;
    harness.commitRelationshipTarget.mockImplementationOnce(async () => {
      relationshipAtTargetCommit = (harness.read().relationships as readonly unknown[])[0];
      throw crashAtTargetCommit;
    });
    const prepared = await harness.owner.prepareCreate(createInput);

    await expect(prepared.commit()).rejects.toBe(crashAtTargetCommit);
    expect(relationshipAtTargetCommit).toEqual(expect.objectContaining({
      relationshipId: 'relationship_1',
      enabled: false,
    }));
    expect(harness.read().relationships).toEqual([]);
  });

  it('returns the acknowledged link when a subsequent settings read would fail', async () => {
    const harness = createHarness();
    const prepared = await harness.owner.prepareCreate(createInput);
    harness.waitForProjectReconciliation.mockImplementationOnce(async () => { harness.failNextSettingsRead(); return undefined; });

    const committed = await prepared.commit();
    expect(committed).toEqual(parseProjectAccountSnapshotV1(harness.read()).relationships[0]);
    expect(harness.read().relationships).toEqual([
      expect.objectContaining({ relationshipId: 'relationship_1', enabled: true }),
    ]);
  });

  it('publishes the link when only some earlier files of its folder wait beside it, and says so once', async () => {
    const harness = createHarness();
    const setAside = Object.assign(new Error('Some files are in /target-before'), { code: 'workspace_previous_files_set_aside' });
    harness.commitRelationshipTarget.mockRejectedValueOnce(setAside);
    const prepared = await harness.owner.prepareCreate(createInput);
    harness.waitForProjectReconciliation.mockImplementationOnce(async () => { harness.failNextSettingsRead(); return undefined; });

    await expect(prepared.commit()).rejects.toMatchObject({ code: 'workspace_previous_files_set_aside',
      message: 'The folders are linked. Some files are in /target-before' });

    expect(harness.read().relationships).toEqual([expect.objectContaining({ relationshipId: 'relationship_1', enabled: true })]);
    expect(harness.terminateRelationshipRuntime).not.toHaveBeenCalled();
    await expect(prepared.commit()).resolves.toMatchObject({ relationshipId: 'relationship_1' });
  });

  it('withdraws the staged link when a retained Copy holds its source root', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'workspace-sync-stage-'));
    try {
      const sourceRootPath = await realpath(directory);
      const ownership = createWorkspaceRootOwnershipManager({ lockDirectory: join(directory, 'locks') });
      const retainedCopy = await ownership.tryAcquire({ ownerId: 'retained_copy', canonicalRoot: sourceRootPath, operation: 'handoff' });
      if ('kind' in retainedCopy) throw new Error('Expected the retained Copy to own the source');
      const source = { id: 'existing_source', serverId: 'server_a', machineId: 'machine_source', rootPath: sourceRootPath, createdAtMs: 1 };
      const harness = createHarness({}, { workspaceRefs: [source], relationships: [] });
      const refusal = Object.assign(new Error('Workspace root is already in use'), { code: 'workspace_root_in_use' });
      harness.waitForProjectReconciliation.mockImplementation(async () => {
        if (!parseProjectAccountSnapshotV1(harness.read()).relationships.length) return;
        const result = await ownership.tryAcquire({ ownerId: source.id, canonicalRoot: sourceRootPath, operation: 'sync' });
        if ('kind' in result) throw refusal;
        await result.release();
      });

      try {
        const prepared = harness.owner.prepareCreate({
          ...createInput, sourceRootPath, sourceWorkspaceRefId: source.id, targetBootstrap: 'materialize_from_source_workspace',
        });
        await expect(prepared).rejects.toMatchObject({ code: 'workspace_root_in_use' });
        expect(parseProjectAccountSnapshotV1(harness.read())).toMatchObject({ workspaceRefs: [source], relationships: [] });
        await expect(prepared).rejects.toBeInstanceOf(WorkspaceSyncPreparationRefusal);
      } finally {
        await retainedCopy.release();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('reuses only the exact Action-derived relationship and requires replacement for an occupied endpoint pair', async () => {
    const harness = createHarness();
    const first = await harness.owner.prepareCreate(createInput);
    await first.commit();
    const exact = await harness.owner.prepareCreate(createInput);
    expect(exact.relationship.relationshipId).toBe('relationship_1');
    expect(exact.reused).toBe(true);

    await expect(harness.owner.prepareCreate({ ...createInput, operationId: 'handoff_2' }))
      .rejects.toMatchObject({ code: 'relationship_replacement_required' });
    await expect(harness.owner.prepareCreate({ ...createInput, mode: 'mirror_exactly' }))
      .rejects.toMatchObject({ code: 'relationship_definition_conflict' });
    await expect(harness.owner.prepareCreate({ ...createInput, mode: 'mirror_exactly', operationId: 'handoff_3' }))
      .rejects.toMatchObject({ code: 'relationship_replacement_required' });
  });

  it('refuses a Replace whose selected link changed after review and leaves that link as it now is', async () => {
    const harness = createHarness();
    const first = await harness.owner.prepareCreate(createInput);
    await first.commit();
    // Another writer pauses the link after this Replace read it, before its graph write.
    harness.waitForProjectReconciliation.mockImplementationOnce(async () => {
      harness.beforeNextSettingsMutation(current => {
        const snapshot = parseProjectAccountSnapshotV1(current);
        return { ...snapshot, relationships: snapshot.relationships.map(value => ({ ...value, enabled: false, updatedAtMs: 200 })) };
      });
    });
    harness.terminateRelationshipRuntime.mockClear();
    await expect(harness.owner.prepareCreate({ ...createInput, operationId: 'handoff_2', replaceRelationshipId: 'relationship_1' }))
      .rejects.toMatchObject({ code: 'relationship_definition_conflict' });
    expect(parseProjectAccountSnapshotV1(harness.read()).relationships).toEqual([
      expect.objectContaining({ relationshipId: 'relationship_1', enabled: false, updatedAtMs: 200 })]);
    expect(harness.terminateRelationshipRuntime).not.toHaveBeenCalled();
  });

  it('re-admits the same relationship against a fresh row census after a proven CAS conflict', async () => {
    const harness = createHarness();
    const prepared = await harness.owner.prepareCreate(createInput);
    const mutation = harness.mutateProjectSnapshot as ReturnType<typeof vi.fn>;
    mutation.mockResolvedValueOnce({ status: 'conflict', currentVersion: 2 });

    await expect(prepared.commit()).resolves.toMatchObject({ relationshipId: 'relationship_1', enabled: true });
    expect(harness.terminateRelationshipRuntime).not.toHaveBeenCalled();
    expect(harness.read().relationships).toEqual([expect.objectContaining({ relationshipId: 'relationship_1', enabled: true })]);
  });

  it('preserves the stable relationship transaction across an unknown settings outcome and retries idempotently', async () => {
    const harness = createHarness();
    const prepared = await harness.owner.prepareCreate(createInput);
    harness.loseNextMutationOutcomeWithoutApplying();
    harness.failNextSettingsRead();

    await expect(prepared.commit()).rejects.toMatchObject({ code: 'indeterminate' });
    expect(harness.terminateRelationshipRuntime).not.toHaveBeenCalled();
    expect(harness.read().relationships).toEqual([
      expect.objectContaining({ relationshipId: 'relationship_1', enabled: false }),
    ]);

    await expect(prepared.commit()).resolves.toMatchObject({ relationshipId: 'relationship_1' });
    expect(harness.read().relationships).toEqual([
      expect.objectContaining({ relationshipId: 'relationship_1' }),
    ]);
  });

  it('compensates the durable relationship and engine when the enclosing target commit fails', async () => {
    const harness = createHarness();
    const prepared = await harness.owner.prepareCreate(createInput);
    await prepared.commit();

    await prepared.abort();

    expect(harness.read().relationships).toEqual([]);
    expect(harness.terminateRelationshipRuntime).toHaveBeenCalledWith(expect.objectContaining({ relationshipId: 'relationship_1' }));
  });

  it('restores a reused paused relationship when a later create is refused during preparation', async () => {
    const harness = createHarness();
    const first = await harness.owner.prepareCreate(createInput);
    await first.commit();
    await harness.owner.setEnabled('relationship_1', false);
    harness.ensureRelationship.mockRejectedValueOnce(Object.assign(new Error('refused'), { code: 'target_bootstrap_required' }));

    await expect(harness.owner.prepareCreate(createInput)).rejects.toMatchObject({ code: 'target_bootstrap_required' });

    expect(harness.read().relationships).toEqual([
      expect.objectContaining({ relationshipId: 'relationship_1', enabled: false }),
    ]);
  });

  it('restores a reused disabled relationship when target commit fails after temporary publication', async () => {
    const harness = createHarness();
    const first = await harness.owner.prepareCreate(createInput);
    await first.commit();
    await harness.owner.setEnabled('relationship_1', false);
    harness.terminateRelationshipRuntime.mockClear();

    const retried = await harness.owner.prepareCreate(createInput);
    await retried.commit();
    await retried.abort();

    expect(harness.read().relationships).toEqual([
      expect.objectContaining({ relationshipId: 'relationship_1', enabled: false }),
    ]);
    expect(harness.terminateRelationshipRuntime).toHaveBeenCalledOnce();
  });

  it('uses settings as the sole durable pause/resume/stop lifecycle writer', async () => {
    const harness = createHarness();
    const prepared = await harness.owner.prepareCreate(createInput);
    await prepared.commit();
    harness.waitForProjectReconciliation.mockClear();

    await harness.owner.setEnabled('relationship_1', false);
    await harness.owner.setEnabled('relationship_1', true);
    await harness.owner.stop('relationship_1');

    expect(harness.terminateRelationshipRuntime).not.toHaveBeenCalled();
    expect(harness.waitForProjectReconciliation).toHaveBeenCalledTimes(3);
    expect(harness.waitForProjectReconciliation.mock.calls.map(([settingsVersion]) => settingsVersion))
      .toEqual([1, 1, 1]);
    expect(harness.read().relationships).toEqual([]);
  });

  it('validates enable admission against the latest CAS snapshot without rejecting an unrelated valid component', async () => {
    const harness = createHarness();
    const prepared = await harness.owner.prepareCreate(createInput);
    await prepared.commit();
    await harness.owner.setEnabled('relationship_1', false);
    const unrelatedPolicy = policy;
    harness.beforeNextSettingsMutation((current) => ({
      ...current,
      workspaceRefs: [
        ...(current.workspaceRefs as readonly unknown[]),
        { id: 'other_source', serverId: 'server_a', machineId: 'machine_source', rootPath: '/other-source', createdAtMs: 1 },
        { id: 'other_target', serverId: 'server_a', machineId: 'machine_other', rootPath: '/other-target', createdAtMs: 1 },
      ],
      relationships: [
        ...(current.relationships as readonly unknown[]),
        {
          v: 1,
          relationshipId: 'unrelated',
          controllerMachineId: 'machine_source',
          alphaWorkspaceRefId: 'other_source',
          betaWorkspaceRefId: 'other_target',
          mode: 'keep_synced',
          contentPolicy: unrelatedPolicy,
          enabled: true,
          createdAtMs: 1,
          updatedAtMs: 1,
        },
      ],
    }));

    await expect(harness.owner.setEnabled('relationship_1', true)).resolves.toBeUndefined();
    expect(harness.read().relationships).toEqual(expect.arrayContaining([
      expect.objectContaining({ relationshipId: 'relationship_1', enabled: true }),
      expect.objectContaining({ relationshipId: 'unrelated', enabled: true }),
    ]));
  });

  it('rejects enable admission when the latest CAS snapshot added an invalid relationship in the same component', async () => {
    const harness = createHarness();
    const prepared = await harness.owner.prepareCreate(createInput);
    await prepared.commit();
    await harness.owner.setEnabled('relationship_1', false);
    harness.waitForProjectReconciliation.mockClear();
    harness.beforeNextSettingsMutation((current) => ({
      ...current,
      relationships: [
        ...(current.relationships as readonly unknown[]),
        {
          v: 1,
          relationshipId: 'concurrent-invalid',
          controllerMachineId: 'machine_source',
          alphaWorkspaceRefId: 'source_ref',
          betaWorkspaceRefId: 'target_ref',
          mode: 'keep_synced',
          contentPolicy: policy,
          enabled: false,
          createdAtMs: 1,
          updatedAtMs: 1,
        },
      ],
    }));

    await expect(harness.owner.setEnabled('relationship_1', true))
      .rejects.toMatchObject({ code: 'workspace_sync_topology_invalid' });
    expect(harness.waitForProjectReconciliation).not.toHaveBeenCalled();
    expect(harness.read().relationships).toEqual(expect.arrayContaining([
      expect.objectContaining({ relationshipId: 'relationship_1', enabled: false }),
      expect.objectContaining({ relationshipId: 'concurrent-invalid', enabled: false }),
    ]));
  });

  it('keeps a settled pause intent when runtime reconciliation fails', async () => {
    const harness = createHarness();
    const prepared = await harness.owner.prepareCreate(createInput);
    await prepared.commit();
    harness.waitForProjectReconciliation.mockClear();
    harness.waitForProjectReconciliation
      .mockRejectedValueOnce(Object.assign(new Error('engine rejected pause'), { code: 'engine_unavailable' }));

    await expect(harness.owner.setEnabled('relationship_1', false))
      .rejects.toMatchObject({ code: 'engine_unavailable', message: 'engine rejected pause' });

    expect(harness.read().relationships).toEqual([
      expect.objectContaining({ relationshipId: 'relationship_1', enabled: false }),
    ]);
    expect(harness.waitForProjectReconciliation).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['resume', true],
    ['pause', false],
  ] as const)('reports a committed %s as done while the sync agent is still reconciling', async (_label, enabled) => {
    for (const code of ['peer_unavailable', 'relationship_not_ready', 'agent_unavailable']) {
      const harness = createHarness();
      const prepared = await harness.owner.prepareCreate(createInput);
      await prepared.commit();
      if (enabled) await harness.owner.setEnabled('relationship_1', false);
      harness.waitForProjectReconciliation.mockClear();
      harness.waitForProjectReconciliation
        .mockRejectedValueOnce(Object.assign(new Error('agent restarting'), { code }));

      await expect(harness.owner.setEnabled('relationship_1', enabled)).resolves.toBeUndefined();

      expect(harness.read().relationships).toEqual([
        expect.objectContaining({ relationshipId: 'relationship_1', enabled }),
      ]);
      expect(harness.waitForProjectReconciliation).toHaveBeenCalledTimes(1);
    }
  });

  it('reports a committed resume as done after a native target reconciliation refusal', async () => {
    const harness = createHarness();
    const prepared = await harness.owner.prepareCreate(createInput);
    await prepared.commit();
    await harness.owner.setEnabled('relationship_1', false);
    harness.waitForProjectReconciliation.mockRejectedValueOnce(createRpcCallError({
      error: 'Target still reconciling', errorCode: 'peer_unavailable',
    }));
    await expect(harness.owner.setEnabled('relationship_1', true)).resolves.toBeUndefined();
    expect(harness.read().relationships).toEqual([expect.objectContaining({ relationshipId: 'relationship_1', enabled: true })]);
  });

  it('keeps a settled stop intent when runtime reconciliation fails', async () => {
    const harness = createHarness();
    const prepared = await harness.owner.prepareCreate(createInput);
    await prepared.commit();
    harness.waitForProjectReconciliation.mockClear();
    const reconciliationFailure = Object.assign(new Error('engine rejected termination'), { code: 'engine_unavailable' });
    harness.waitForProjectReconciliation
      .mockRejectedValueOnce(reconciliationFailure);

    const failure = await harness.owner.stop('relationship_1').catch((error: unknown) => error);
    expect(failure).toBe(reconciliationFailure);
    expect(failure).toMatchObject({ code: 'engine_unavailable', message: 'engine rejected termination', definitionRetired: true });

    expect(harness.read().relationships).toEqual([]);
    expect(harness.waitForProjectReconciliation).toHaveBeenCalledTimes(1);
  });

  it('reports a committed stop as done while the sync agent is still reconciling', async () => {
    for (const code of ['peer_unavailable', 'relationship_not_ready', 'agent_unavailable']) {
      const harness = createHarness();
      const prepared = await harness.owner.prepareCreate(createInput);
      await prepared.commit();
      harness.waitForProjectReconciliation.mockClear();
      harness.waitForProjectReconciliation.mockRejectedValueOnce(Object.assign(new Error('agent restarting'), { code }));

      await expect(harness.owner.stop('relationship_1')).resolves.toBeUndefined();

      expect(harness.read().relationships).toEqual([]);
      expect(harness.waitForProjectReconciliation).toHaveBeenCalledTimes(1);
    }
  });

  it('leaves indeterminate durable intent in place without unsafe compensation', async () => {
    const harness = createHarness();
    const prepared = await harness.owner.prepareCreate(createInput);
    await prepared.commit();
    harness.waitForProjectReconciliation.mockClear();
    harness.waitForProjectReconciliation.mockRejectedValueOnce(
      Object.assign(new Error('pause dispatch outcome unknown'), { code: 'indeterminate' }),
    );

    await expect(harness.owner.setEnabled('relationship_1', false))
      .rejects.toMatchObject({ code: 'indeterminate' });

    expect(harness.read().relationships).toEqual([
      expect.objectContaining({ relationshipId: 'relationship_1', enabled: false }),
    ]);
    expect(harness.waitForProjectReconciliation).toHaveBeenCalledTimes(1);
  });

  it('reports an outcome-unknown settings write as indeterminate without claiming engine reconciliation', async () => {
    const harness = createHarness();
    const prepared = await harness.owner.prepareCreate(createInput);
    await prepared.commit();
    harness.waitForProjectReconciliation.mockClear();
    harness.applyNextMutationWithUnknownOutcome();

    const failure = await harness.owner.stop('relationship_1').catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'indeterminate' });
    expect(failure).not.toHaveProperty('definitionRetired');
    expect(harness.read().relationships).toEqual([]);
    expect(harness.waitForProjectReconciliation).not.toHaveBeenCalled();
  });

  it('compensates a determinate engine failure but preserves an indeterminate operation for same-id settlement', async () => {
    const determinate = createHarness();
    determinate.ensureRelationship.mockRejectedValueOnce(Object.assign(new Error('rejected'), { code: 'target_unavailable' }));
    await expect(determinate.owner.prepareCreate(createInput)).rejects.toMatchObject({ code: 'target_unavailable' });
    expect(determinate.terminateRelationshipRuntime).toHaveBeenCalledWith(expect.objectContaining({ relationshipId: 'relationship_1' }));
    // A create refused before the first commit leaves no paused link that can never resume.
    expect(determinate.read().relationships).toEqual([]);

    const indeterminate = createHarness();
    indeterminate.ensureRelationship.mockRejectedValueOnce(Object.assign(new Error('unknown'), { code: 'indeterminate' }));
    await expect(indeterminate.owner.prepareCreate(createInput)).rejects.toMatchObject({ code: 'indeterminate' });
    expect(indeterminate.terminateRelationshipRuntime).not.toHaveBeenCalled();

    const retry = await indeterminate.owner.prepareCreate(createInput);
    expect(retry.relationship.relationshipId).toBe('relationship_1');
  });

  it.each(['refused', 'aborted', 'committed', 'already listed'] as const)(
    'settles the Fresh copy target listing when creation is %s',
    async (outcome) => {
      const harness = createHarness({}, {
        workspaceRefs: workerCopySnapshot().workspaceRefs
          .filter(ref => outcome === 'already listed' || ref.id === 'source_ref')
          .map(ref => ({ ...ref, projectKey: 'source_ref' })),
        relationships: [],
      });
      const input = { ...createInput, purpose: 'worker_clean_copy' as const,
        targetBootstrap: 'materialize_from_source_workspace' as const, targetWorkspaceRefId: 'target_ref' };
      if (outcome === 'refused' || outcome === 'already listed') {
        harness.ensureRelationship.mockRejectedValueOnce(Object.assign(new Error('machine carrier unavailable'), { code: 'machine_carrier_unavailable' }));
        await expect(harness.owner.prepareCreate(input)).rejects.toMatchObject({ code: 'machine_carrier_unavailable' });
      } else {
        const prepared = await harness.owner.prepareCreate(input);
        if (outcome === 'aborted') {
          harness.terminateRelationshipRuntime.mockImplementationOnce(async () => {
            expect(parseProjectAccountSnapshotV1(harness.read()).workspaceRefs.map(ref => ref.id))
              .toContain('target_ref');
          });
          await prepared.abort();
        } else {
          await prepared.commit();
        }
      }

      const snapshot = parseProjectAccountSnapshotV1(harness.read());
      expect(snapshot.relationships).toEqual(outcome === 'committed'
        ? [expect.objectContaining({ relationshipId: 'relationship_1', enabled: true, committedAtMs: 100 })]
        : []);
      expect(snapshot.workspaceRefs.map(ref => ref.id)).toEqual(outcome === 'committed' || outcome === 'already listed'
        ? ['source_ref', 'target_ref']
        : ['source_ref']);
    },
  );

  // L12 READY218 (op 646eedbb): Home refused the target bootstrap before it ran, then refused its release
  // the same way. Both carry Home's own effectAttempted:false; the creation settles as that typed refusal.
  it('settles a target refused before its first effect as a typed refusal, but keeps a later refusal pending', async () => {
    const homeRefusal = () => Object.assign(createRpcCallError({ error: 'Forbidden', errorCode: 'RPC_FORBIDDEN', effectAttempted: false,
      failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'custodian_only', httpStatus: 403 } }), { requestId: 'target-admission' });
    const refused = createHarness();
    refused.ensureRelationship.mockRejectedValueOnce(homeRefusal());
    refused.terminateRelationshipRuntime.mockRejectedValueOnce(homeRefusal());
    const failure = await refused.owner.prepareCreate(createInput).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(WorkspaceSyncPreparationRefusal);
    expect(failure).toMatchObject({ code: 'RPC_FORBIDDEN', cause: { failureCause: { phase: 'rpc.admission.machine', errorCode: 'custodian_only' } } });
    expect(refused.read().relationships).toEqual([]);

    // A refusal after the runtime was ensured may leave a prepared target: its refused release stays pending.
    const later = createHarness();
    later.flushRelationship.mockRejectedValueOnce(homeRefusal());
    later.terminateRelationshipRuntime.mockRejectedValueOnce(homeRefusal());
    const pending = await later.owner.prepareCreate(createInput).catch((error: unknown) => error);
    expect(pending).toBeInstanceOf(AggregateError);
    expect(pending).not.toBeInstanceOf(WorkspaceSyncPreparationRefusal);

    // A release that failed after it ran is never treated as harmless.
    const released = createHarness();
    released.ensureRelationship.mockRejectedValueOnce(homeRefusal());
    released.terminateRelationshipRuntime.mockRejectedValueOnce(new Error('release lost'));
    await expect(released.owner.prepareCreate(createInput)).rejects.toMatchObject({
      rpcErrorCode: 'RPC_FORBIDDEN', effectAttempted: false, requestId: 'target-admission',
      failureCause: { phase: 'rpc.admission.machine', errorCode: 'custodian_only' },
    });
  });

  // Design A: one admitted requester TARGET path per creation, held in its transaction and passed
  // to the prepare and to whichever release ends it; without a requester nothing is acquired.
  it.each(['committed', 'refused', 'no requester'] as const)('holds one requester TARGET path for the whole creation (%s)', async settlement => {
    const context = { signal: new AbortController().signal, callerAuthority: 'present_user' as const };
    const requesterTarget = { context, admittedTarget: { machineId: 'machine_target', rootPath: '/target' },
      physicalEndpoint: { machineId: 'machine_target', installationId: 'target-installation', installationMlDsa65PublicKey: 'target-key' },
      cleanupContext: { signal: new AbortController().signal, callerAuthority: 'present_user' as const } };
    const prepareRequesterTarget = vi.fn(async () => requesterTarget);
    const harness = createHarness({ prepareRequesterTarget });
    if (settlement === 'refused') {
      harness.ensureRelationship.mockRejectedValueOnce(Object.assign(new Error('The TARGET refused'), { code: 'target_prepare_refused' }));
    }
    const prepared = harness.owner.prepareCreate({ ...createInput,
      ...(settlement === 'no requester' ? {} : { requesterContext: context }) });
    const held = settlement === 'no requester' ? undefined : requesterTarget;
    if (settlement === 'refused') {
      await expect(prepared).rejects.toMatchObject({ code: 'target_prepare_refused' });
      expect(harness.terminateRelationshipRuntime).toHaveBeenCalledWith(expect.objectContaining({ relationshipId: 'relationship_1' }), ...(held ? [held] : []));
    } else {
      await (await prepared).commit();
      expect(harness.commitRelationshipTarget).toHaveBeenCalledWith(expect.objectContaining({ relationshipId: 'relationship_1' }), ...(held ? [held] : []));
    }
    expect(prepareRequesterTarget).toHaveBeenCalledTimes(held ? 1 : 0);
    expect(harness.ensureRelationship).toHaveBeenCalledWith(expect.objectContaining({ relationshipId: 'relationship_1' }), undefined,
      held ? expect.objectContaining({ requesterTarget: held }) : expect.not.objectContaining({ requesterTarget: expect.anything() }));
  });

  it('rejects malformed relationship settings without rewriting them as an empty desired set', async () => {
    const harness = createHarness();
    const prepared = await harness.owner.prepareCreate(createInput);
    await prepared.commit();
    const current = harness.read() as { relationships: unknown };
    current.relationships = [{ malformed: true }];
    harness.waitForProjectReconciliation.mockClear();

    await expect(harness.owner.setEnabled('relationship_1', false))
      .rejects.toMatchObject({ issues: expect.arrayContaining([expect.objectContaining({ path: ['relationships', 0, 'relationshipId'] })]) });
    expect(current.relationships).toEqual([{ malformed: true }]);
    expect(harness.waitForProjectReconciliation).not.toHaveBeenCalled();
  });

  it('cleans up a disabled relationship that this transaction temporarily starts and then aborts', async () => {
    const harness = createHarness();
    const first = await harness.owner.prepareCreate(createInput);
    await first.commit();
    await harness.owner.setEnabled('relationship_1', false);
    harness.terminateRelationshipRuntime.mockClear();

    const retry = await harness.owner.prepareCreate(createInput);
    expect(retry.reused).toBe(true);
    await retry.abort();

    expect(harness.terminateRelationshipRuntime).toHaveBeenCalledWith(expect.objectContaining({ relationshipId: 'relationship_1' }));
  });
});


it.each(['project_workspace_changed', 'relationship_provenance_conflict', 'workspace_copy_not_worker', 'workspace_unavailable'] as const)(
  'carries the real relationship owner refusal through the RPC mapping (%s)', async code => {
    const { projectWorkspaceSyncRpcError } = await import('@/api/machine/workspaceSyncRpcErrors');
    const { readRpcErrorCode } = await import('@happier-dev/protocol/rpcErrors');
    const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
    let failure: Promise<unknown>;
    if (code === 'project_workspace_changed') {
      const harness = createHarness({}, { workspaceRefs: [
        { id: 'source_ref', projectKey: 'source-project', serverId: 'server_a', machineId: 'machine_source', rootPath: '/source', createdAtMs: 1 },
        { id: 'target_ref', projectKey: 'another-project', serverId: 'server_a', machineId: 'machine_target', rootPath: '/target', createdAtMs: 1 },
      ], relationships: [] });
      failure = harness.owner.prepareCreate({ ...createInput, sourceWorkspaceRefId: 'source_ref',
        targetWorkspaceRefId: 'target_ref', purpose: 'worker_clean_copy' });
    } else if (code === 'relationship_provenance_conflict') {
      const harness = createHarness({}, workerCopySnapshot());
      failure = harness.owner.prepareCreate(createInput);
    } else if (code === 'workspace_copy_not_worker') {
      const harness = createHarness();
      const prepared = await harness.owner.prepareCreate(createInput);
      const expectedRelationship = await prepared.commit();
      failure = harness.owner.stop(expectedRelationship.relationshipId, undefined, { expectedRelationship });
    } else {
      const initial = workerCopySnapshot();
      const harness = createHarness({}, initial);
      const expectedRelationship = initial.relationships[0]!;
      failure = harness.owner.stop(expectedRelationship.relationshipId, undefined, { expectedRelationship,
        removeTargetCopy: { workspaceRefId: 'source_ref', rootFingerprint: 'a'.repeat(64) } });
    }
    await expect(failure).rejects.toMatchObject({ code });
    const projected: unknown = await failure.catch(error =>
      projectWorkspaceSyncRpcError(error, RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIP_CREATE));
    expect(readRpcErrorCode(projected)).toBe(code);
    expect(projected).toMatchObject({ failureCause: { errorCode: code } });
  });
