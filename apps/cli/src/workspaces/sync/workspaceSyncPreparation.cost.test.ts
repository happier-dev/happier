import axios from 'axios';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { createProjectAccountRowsHttpBoundary } from '@/workspaces/projectAccountRows.testkit';
import * as syncTopology from '@happier-dev/protocol/workspaces/workspaceSyncTopology';
import * as machineRpcTransport from '@/session/transport/rpc/machineRpc';
import { computeWorkspaceSyncPolicyDigest, type WorkspaceRefV1, type WorkspaceSyncRelationshipV1 } from '@happier-dev/protocol';
import type { ProjectAccountRowV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { prepareProjectServiceMoveChildren } from '@/daemon/local/services/actions/projectServiceMoveChildren';

import {
  createWorkspaceSyncWorkerPreparation,
  prepareWorkspaceSyncBetween,
  readWorkspaceSyncWorkerTargetSnapshot,
  resolveWorkspaceSyncWorkerTarget,
} from './workspaceSyncPreparation';
import type { WorkspaceSyncStatusV1 } from './workspaceSyncTypes';

const basePolicy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
const contentPolicy = { ...basePolicy, policyDigest: computeWorkspaceSyncPolicyDigest(basePolicy) };

const relationship = (
  id: string,
  alpha: string,
  beta: string,
  mode: WorkspaceSyncRelationshipV1['mode'] = 'keep_both_in_sync',
): WorkspaceSyncRelationshipV1 => ({
  v: 1,
  relationshipId: id,
  controllerMachineId: 'ma',
  alphaWorkspaceRefId: alpha,
  betaWorkspaceRefId: beta,
  mode,
  contentPolicy,
  enabled: true,
  createdAtMs: 1,
  updatedAtMs: 1,
});

const workerCopy = (value: WorkspaceSyncRelationshipV1): WorkspaceSyncRelationshipV1 => ({
  ...value,
  provenance: {
    kind: 'worker_clean_copy',
    sourceWorkspaceRefId: value.alphaWorkspaceRefId,
    targetWorkspaceRefId: value.betaWorkspaceRefId,
  },
});

const status = (id: string): WorkspaceSyncStatusV1 => ({
  relationshipId: id,
  controllerMachineId: 'ma',
  state: 'watching',
  alphaPath: '/a',
  betaPath: '/b',
  mode: 'keep_both_in_sync',
  endpointStates: {
    alpha: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 },
    beta: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 },
  },
  conflictCount: 0,
  lastCycleObservedAtMs: null,
});

describe('workspaceSyncPreparation single-owner RPC early-exit and topology reuse', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('skips controller RPCs for unrelated machines or invalid topologies and reuses topology once across star-route dequeue and move-children prep', async () => {
    const topology = vi.spyOn(syncTopology, 'deriveWorkspaceSyncTopology');
    const dir = await mkdtemp(join(tmpdir(), 'ws-prep-cost-'));
    const targetDir = join(dir, 'target');
    await mkdir(targetDir, { recursive: true });
    try {
      const serverId = 'srv_prep_cost_v2';
      await seedTestServerProfile({ id: serverId, homeId: serverId, serverUrl: 'https://prep-cost-v2.invalid' });
      const credentials = { token: `h.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.s`, encryption: null };
      const hubRef: WorkspaceRefV1 = { id: 'hub', serverId, machineId: 'ma', rootPath: '/hub', projectKey: 'proj-1', createdAtMs: 1 };
      const sourceRef: WorkspaceRefV1 = { id: 'src', serverId, machineId: 'mc', rootPath: '/src', projectKey: 'proj-1', createdAtMs: 1 };
      const targetRef: WorkspaceRefV1 = { id: 'tgt', serverId, machineId: 'mb', rootPath: targetDir, projectKey: 'proj-1', createdAtMs: 1 };
      const unrelatedRef: WorkspaceRefV1 = { id: 'unrelated', serverId, machineId: 'md', rootPath: '/unrelated', projectKey: 'proj-1', createdAtMs: 1 };

      const relHubSrc = relationship('rel-hub-src', 'hub', 'src', 'keep_both_in_sync');
      const relHubTgt = workerCopy(relationship('rel-hub-tgt', 'hub', 'tgt', 'keep_synced'));
      const rows: ProjectAccountRowV1[] = [
        { key: { kind: 'workspace-ref', serverId, id: 'hub' }, revision: 1, content: { t: 'plain', v: { key: { kind: 'workspace-ref', serverId, id: 'hub' }, value: hubRef } } },
        { key: { kind: 'workspace-ref', serverId, id: 'src' }, revision: 1, content: { t: 'plain', v: { key: { kind: 'workspace-ref', serverId, id: 'src' }, value: sourceRef } } },
        { key: { kind: 'workspace-ref', serverId, id: 'tgt' }, revision: 1, content: { t: 'plain', v: { key: { kind: 'workspace-ref', serverId, id: 'tgt' }, value: targetRef } } },
        { key: { kind: 'workspace-ref', serverId, id: 'unrelated' }, revision: 1, content: { t: 'plain', v: { key: { kind: 'workspace-ref', serverId, id: 'unrelated' }, value: unrelatedRef } } },
        { key: { kind: 'relationship-graph' }, revision: 1, content: { t: 'plain', v: { key: { kind: 'relationship-graph' }, value: { relationships: [relHubSrc, relHubTgt] } } } },
      ];
      const http = createProjectAccountRowsHttpBoundary(rows);
      vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
        if (url.includes('/v1/machines/')) {
          const id = decodeURIComponent(url.slice(url.lastIndexOf('/') + 1));
          return { status: 200, data: { machine: { id, metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0, storageMode: 'plain', managedMachineRef: null } } };
        }
        return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      });
      vi.spyOn(axios, 'post').mockImplementation(async (url: string, body?: unknown) => await http(url, body));
      const rpcSpy = vi.spyOn(machineRpcTransport, 'callMachineRpc').mockResolvedValue({
        statuses: [status('rel-hub-src'), status('rel-hub-tgt')],
      });
      const signal = new AbortController().signal;

      // 1. Unrelated candidate machine md has no worker copy -> 0 controller RPCs, 1 topology derivation.
      const unrelatedSnapshot = await readWorkspaceSyncWorkerTargetSnapshot({
        serverId, serverHttpBaseUrl: 'https://prep-cost-v2.invalid',
        sourceWorkspaceRefId: sourceRef.id, targetMachineId: 'md', credentials, signal,
      });
      expect(rpcSpy).not.toHaveBeenCalled();
      expect(unrelatedSnapshot.relationshipStatuses).toEqual([]);
      expect(resolveWorkspaceSyncWorkerTarget({
        serverId, sourceWorkspaceRefId: sourceRef.id, targetMachineId: 'md',
        workspaceRefs: unrelatedSnapshot.workspaceRefs, relationships: unrelatedSnapshot.relationships,
        childMachines: unrelatedSnapshot.childMachines, relationshipStatuses: unrelatedSnapshot.relationshipStatuses,
      }, unrelatedSnapshot.topology)).toEqual({ ok: false, errorCode: 'worker_copy_missing' });
      expect(topology).toHaveBeenCalledTimes(1);

      // 2. Duplicate relationship invalidates source topology -> 0 controller RPCs, 1 topology derivation.
      topology.mockClear();
      rpcSpy.mockClear();
      rows[4] = { key: { kind: 'relationship-graph' }, revision: 2, content: { t: 'plain', v: {
        key: { kind: 'relationship-graph' }, value: { relationships: [relHubSrc, { ...relHubSrc, relationshipId: 'rel-dup' }, relHubTgt] },
      } } };
      const invalidSnapshot = await readWorkspaceSyncWorkerTargetSnapshot({
        serverId, serverHttpBaseUrl: 'https://prep-cost-v2.invalid',
        sourceWorkspaceRefId: sourceRef.id, targetMachineId: 'mb', credentials, signal,
      });
      expect(rpcSpy).not.toHaveBeenCalled();
      expect(resolveWorkspaceSyncWorkerTarget({
        serverId, sourceWorkspaceRefId: sourceRef.id, targetMachineId: 'mb',
        workspaceRefs: invalidSnapshot.workspaceRefs, relationships: invalidSnapshot.relationships,
        childMachines: invalidSnapshot.childMachines, relationshipStatuses: invalidSnapshot.relationshipStatuses,
      }, invalidSnapshot.topology)).toEqual({ ok: false, errorCode: 'topology_invalid' });
      expect(topology).toHaveBeenCalledTimes(1);

      // 3. Unqueued 2-hop star resolveWorkerTarget + prepareDequeue + prepareWorkspaceSyncBetween:
      // derives topology ONCE total (3 -> 1) and flushes hops in exact deterministic order ['rel-hub-src', 'rel-hub-tgt'].
      topology.mockClear();
      rpcSpy.mockClear();
      rows[4] = { key: { kind: 'relationship-graph' }, revision: 3, content: { t: 'plain', v: {
        key: { kind: 'relationship-graph' }, value: { relationships: [relHubSrc, relHubTgt] },
      } } };
      const flushed: string[] = [];
      let readCurrentCalls = 0;
      const preparation = createWorkspaceSyncWorkerPreparation({
        serverId, serverHttpBaseUrl: 'https://prep-cost-v2.invalid', targetMachineId: 'mb', credentials,
        prepareBetween: async (request, prepareSignal, admittedRoute) => await prepareWorkspaceSyncBetween({
          serverId,
          sourceWorkspaceRefId: request.sourceWorkspaceRefId,
          targetWorkspaceRefId: request.targetWorkspaceRefId,
          initial: admittedRoute,
          readCurrent: async () => { readCurrentCalls += 1; throw new Error('Should reuse admitted route'); },
          flush: async (id) => { flushed.push(id); return status(id); },
          signal: prepareSignal,
        }),
      });
      const choice = { kind: 'workers' as const, destination: { kind: 'machine' as const, machineId: 'mb' } };
      const basis = await preparation.resolveWorkerTarget({ source: sourceRef, signal });
      expect(rpcSpy).toHaveBeenCalledTimes(1);
      const prepared = await preparation.prepareDequeue({ workspace: sourceRef, choice, basis, signal });
      expect(prepared).toMatchObject({
        ok: true,
        traversed: [
          { relationshipId: 'rel-hub-src' },
          { relationshipId: 'rel-hub-tgt' },
        ],
      });
      expect(flushed).toEqual(['rel-hub-src', 'rel-hub-tgt']);
      expect(readCurrentCalls).toBe(0);
      expect(topology).toHaveBeenCalledTimes(1);
      expect(rpcSpy).toHaveBeenCalledTimes(1);

      // 4. prepareProjectServiceMoveChildren forwards snapshot.topology (2 -> 1 topology derivation).
      topology.mockClear();
      rpcSpy.mockClear();
      const moveResult = await prepareProjectServiceMoveChildren({
        request: {
          workspace: { serverId, refId: sourceRef.id },
          sourceMachineId: sourceRef.machineId,
          serviceName: 'worker',
          requestId: 'move-cost-1',
          currentTarget: {
            kind: 'managed_service',
            managedServiceId: 'svc-1',
            machineId: sourceRef.machineId,
            workspaceId: sourceRef.id,
            cwd: sourceRef.rootPath,
            declaration: { workspaceRefId: sourceRef.id, selection: { kind: 'manifest', name: 'worker' } },
          },
          desiredPlacement: {
            workspace: { serverId, refId: sourceRef.id },
            serviceName: 'worker',
            expectedRevision: 'absent',
            expected: { kind: 'absent' },
            value: { runsOn: { kind: 'workers', destination: { kind: 'machine', machineId: 'md' } }, unavailable: 'fail' },
          },
          destination: { kind: 'workers', destination: { kind: 'machine', machineId: 'md' } },
          selectedTarget: { machineId: 'md' },
        },
        context: { signal },
        credentials,
        serverBaseUrl: 'https://prep-cost-v2.invalid',
        inspectSetup: async () => ({}),
      });
      expect(moveResult).toEqual({ ok: false, errorCode: 'worker_copy_missing', error: 'worker_copy_missing' });
      expect(rpcSpy).not.toHaveBeenCalled();
      expect(topology).toHaveBeenCalledTimes(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('preserves controller RPC, honest typed refusals, and multi-hop partial-failure determinism', async () => {
    const topology = vi.spyOn(syncTopology, 'deriveWorkspaceSyncTopology');
    const dir = await mkdtemp(join(tmpdir(), 'ws-prep-refusals-'));
    const targetDir = join(dir, 'target');
    await mkdir(targetDir, { recursive: true });
    try {
      const serverId = 'srv_prep_refusals_v2';
      await seedTestServerProfile({ id: serverId, homeId: serverId, serverUrl: 'https://prep-refusals-v2.invalid' });
      const credentials = { token: `h.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.s`, encryption: null };
      const hubRef: WorkspaceRefV1 = { id: 'hub', serverId, machineId: 'ma', rootPath: '/hub', projectKey: 'proj-1', createdAtMs: 1 };
      const sourceRef: WorkspaceRefV1 = { id: 'src', serverId, machineId: 'mc', rootPath: '/src', projectKey: 'proj-1', createdAtMs: 1 };
      const targetRef: WorkspaceRefV1 = { id: 'tgt', serverId, machineId: 'mb', rootPath: targetDir, projectKey: 'proj-1', createdAtMs: 1 };
      const secondTargetRef: WorkspaceRefV1 = { id: 'tgt-2', serverId, machineId: 'mb', rootPath: '/tgt-2', projectKey: 'proj-1', createdAtMs: 1 };
      const relHubSrc = relationship('rel-hub-src', 'hub', 'src', 'keep_both_in_sync');
      const relHubTgt = workerCopy(relationship('rel-hub-tgt', 'hub', 'tgt', 'keep_synced'));
      const relHubTgt2 = workerCopy(relationship('rel-hub-tgt-2', 'hub', 'tgt-2', 'keep_synced'));
      const rows: ProjectAccountRowV1[] = [
        { key: { kind: 'workspace-ref', serverId, id: 'hub' }, revision: 1, content: { t: 'plain', v: { key: { kind: 'workspace-ref', serverId, id: 'hub' }, value: hubRef } } },
        { key: { kind: 'workspace-ref', serverId, id: 'src' }, revision: 1, content: { t: 'plain', v: { key: { kind: 'workspace-ref', serverId, id: 'src' }, value: sourceRef } } },
        { key: { kind: 'workspace-ref', serverId, id: 'tgt' }, revision: 1, content: { t: 'plain', v: { key: { kind: 'workspace-ref', serverId, id: 'tgt' }, value: targetRef } } },
        { key: { kind: 'workspace-ref', serverId, id: 'tgt-2' }, revision: 1, content: { t: 'plain', v: { key: { kind: 'workspace-ref', serverId, id: 'tgt-2' }, value: secondTargetRef } } },
        { key: { kind: 'relationship-graph' }, revision: 1, content: { t: 'plain', v: { key: { kind: 'relationship-graph' }, value: { relationships: [relHubSrc, relHubTgt] } } } },
      ];
      const http = createProjectAccountRowsHttpBoundary(rows);
      vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
        if (url.includes('/v1/machines/')) {
          const id = decodeURIComponent(url.slice(url.lastIndexOf('/') + 1));
          return { status: 200, data: { machine: { id, metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0, storageMode: 'plain', managedMachineRef: null } } };
        }
        return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      });
      vi.spyOn(axios, 'post').mockImplementation(async (url: string, body?: unknown) => await http(url, body));
      const rpcSpy = vi.spyOn(machineRpcTransport, 'callMachineRpc');
      const signal = new AbortController().signal;

      // Paused, conflicted, disabled, and ambiguous target copies still query controller and report exact typed codes.
      rpcSpy.mockResolvedValueOnce({ statuses: [status('rel-hub-src'), { ...status('rel-hub-tgt'), state: 'paused' }] });
      const pausedSnapshot = await readWorkspaceSyncWorkerTargetSnapshot({
        serverId, serverHttpBaseUrl: 'https://prep-refusals-v2.invalid',
        sourceWorkspaceRefId: sourceRef.id, targetMachineId: 'mb', credentials, signal,
      });
      expect(rpcSpy).toHaveBeenCalledTimes(1);
      expect(resolveWorkspaceSyncWorkerTarget({
        serverId, sourceWorkspaceRefId: sourceRef.id, targetMachineId: 'mb',
        workspaceRefs: pausedSnapshot.workspaceRefs, relationships: pausedSnapshot.relationships,
        childMachines: pausedSnapshot.childMachines, relationshipStatuses: pausedSnapshot.relationshipStatuses,
      }, pausedSnapshot.topology)).toEqual({ ok: false, errorCode: 'workspace_sync_paused' });
      expect(topology).toHaveBeenCalledTimes(1);

      topology.mockClear();
      rpcSpy.mockClear();
      rpcSpy.mockResolvedValueOnce({ statuses: [status('rel-hub-src'), { ...status('rel-hub-tgt'), state: 'conflicted', conflictCount: 1 }] });
      const conflictedSnapshot = await readWorkspaceSyncWorkerTargetSnapshot({
        serverId, serverHttpBaseUrl: 'https://prep-refusals-v2.invalid',
        sourceWorkspaceRefId: sourceRef.id, targetMachineId: 'mb', credentials, signal,
      });
      expect(rpcSpy).toHaveBeenCalledTimes(1);
      expect(resolveWorkspaceSyncWorkerTarget({
        serverId, sourceWorkspaceRefId: sourceRef.id, targetMachineId: 'mb',
        workspaceRefs: conflictedSnapshot.workspaceRefs, relationships: conflictedSnapshot.relationships,
        childMachines: conflictedSnapshot.childMachines, relationshipStatuses: conflictedSnapshot.relationshipStatuses,
      }, conflictedSnapshot.topology)).toEqual({ ok: false, errorCode: 'workspace_sync_conflicted' });
      expect(topology).toHaveBeenCalledTimes(1);

      topology.mockClear();
      rpcSpy.mockClear();
      rows[4] = { key: { kind: 'relationship-graph' }, revision: 2, content: { t: 'plain', v: {
        key: { kind: 'relationship-graph' }, value: { relationships: [relHubSrc, { ...relHubTgt, enabled: false }] },
      } } };
      rpcSpy.mockResolvedValueOnce({ statuses: [status('rel-hub-src'), { ...status('rel-hub-tgt'), state: 'paused' }] });
      const disabledSnapshot = await readWorkspaceSyncWorkerTargetSnapshot({
        serverId, serverHttpBaseUrl: 'https://prep-refusals-v2.invalid',
        sourceWorkspaceRefId: sourceRef.id, targetMachineId: 'mb', credentials, signal,
      });
      expect(rpcSpy).toHaveBeenCalledTimes(1);
      expect(resolveWorkspaceSyncWorkerTarget({
        serverId, sourceWorkspaceRefId: sourceRef.id, targetMachineId: 'mb',
        workspaceRefs: disabledSnapshot.workspaceRefs, relationships: disabledSnapshot.relationships,
        childMachines: disabledSnapshot.childMachines, relationshipStatuses: disabledSnapshot.relationshipStatuses,
      }, disabledSnapshot.topology)).toEqual({ ok: false, errorCode: 'workspace_sync_paused' });
      expect(topology).toHaveBeenCalledTimes(1);

      topology.mockClear();
      rpcSpy.mockClear();
      rows[4] = { key: { kind: 'relationship-graph' }, revision: 3, content: { t: 'plain', v: {
        key: { kind: 'relationship-graph' }, value: { relationships: [relHubSrc, relHubTgt, relHubTgt2] },
      } } };
      rpcSpy.mockResolvedValueOnce({ statuses: [status('rel-hub-src'), status('rel-hub-tgt'), status('rel-hub-tgt-2')] });
      const ambiguousSnapshot = await readWorkspaceSyncWorkerTargetSnapshot({
        serverId, serverHttpBaseUrl: 'https://prep-refusals-v2.invalid',
        sourceWorkspaceRefId: sourceRef.id, targetMachineId: 'mb', credentials, signal,
      });
      expect(rpcSpy).toHaveBeenCalledTimes(1);
      expect(resolveWorkspaceSyncWorkerTarget({
        serverId, sourceWorkspaceRefId: sourceRef.id, targetMachineId: 'mb',
        workspaceRefs: ambiguousSnapshot.workspaceRefs, relationships: ambiguousSnapshot.relationships,
        childMachines: ambiguousSnapshot.childMachines, relationshipStatuses: ambiguousSnapshot.relationshipStatuses,
      }, ambiguousSnapshot.topology)).toEqual({ ok: false, errorCode: 'workspace_sync_target_ambiguous', targetCount: 2 });
      expect(topology).toHaveBeenCalledTimes(1);

      // Partial failure on hop 2 of a 2-hop prepareDequeue returns typed error with hop 1 completed and single topology pass.
      topology.mockClear();
      rpcSpy.mockClear();
      rows[4] = { key: { kind: 'relationship-graph' }, revision: 4, content: { t: 'plain', v: {
        key: { kind: 'relationship-graph' }, value: { relationships: [relHubSrc, relHubTgt] },
      } } };
      rpcSpy.mockResolvedValueOnce({ statuses: [status('rel-hub-src'), status('rel-hub-tgt')] });
      let partialResult: unknown;
      const preparation = createWorkspaceSyncWorkerPreparation({
        serverId, serverHttpBaseUrl: 'https://prep-refusals-v2.invalid', targetMachineId: 'mb', credentials,
        prepareBetween: async (request, prepareSignal, admittedRoute) => {
          const result = await prepareWorkspaceSyncBetween({
            serverId,
            sourceWorkspaceRefId: request.sourceWorkspaceRefId,
            targetWorkspaceRefId: request.targetWorkspaceRefId,
            initial: admittedRoute,
            readCurrent: async () => { throw new Error('Should reuse admitted route'); },
            flush: async (id) => id === 'rel-hub-tgt'
              ? { ...status(id), state: 'conflicted', conflictCount: 1 }
              : status(id),
            signal: prepareSignal,
          });
          partialResult = result;
          return result;
        },
      });
      const choice = { kind: 'workers' as const, destination: { kind: 'machine' as const, machineId: 'mb' } };
      const basis = await preparation.resolveWorkerTarget({ source: sourceRef, signal });
      await expect(preparation.prepareDequeue({ workspace: sourceRef, choice, basis, signal }))
        .rejects.toMatchObject({ code: 'workspace_sync_not_clean' });
      expect(partialResult).toMatchObject({
        ok: false,
        errorCode: 'workspace_sync_not_clean',
        completed: [{ relationshipId: 'rel-hub-src' }],
        blockedRelationshipId: 'rel-hub-tgt',
      });
      expect(topology).toHaveBeenCalledTimes(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('honors pre-aborted and mid-flight AbortSignal cancellations with zero wasted RPCs or subsequent hop flushes', async () => {
    const serverId = 'srv_prep_abort_v2';
    await seedTestServerProfile({ id: serverId, homeId: serverId, serverUrl: 'https://prep-abort-v2.invalid' });
    const credentials = { token: `h.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.s`, encryption: null };
    const hubRef: WorkspaceRefV1 = { id: 'hub', serverId, machineId: 'ma', rootPath: '/hub', projectKey: 'proj-1', createdAtMs: 1 };
    const sourceRef: WorkspaceRefV1 = { id: 'src', serverId, machineId: 'mc', rootPath: '/src', projectKey: 'proj-1', createdAtMs: 1 };
    const targetRef: WorkspaceRefV1 = { id: 'tgt', serverId, machineId: 'mb', rootPath: '/tgt', projectKey: 'proj-1', createdAtMs: 1 };
    const relHubSrc = relationship('rel-hub-src', 'hub', 'src', 'keep_both_in_sync');
    const relHubTgt = workerCopy(relationship('rel-hub-tgt', 'hub', 'tgt', 'keep_synced'));
    const rows: ProjectAccountRowV1[] = [
      { key: { kind: 'workspace-ref', serverId, id: 'hub' }, revision: 1, content: { t: 'plain', v: { key: { kind: 'workspace-ref', serverId, id: 'hub' }, value: hubRef } } },
      { key: { kind: 'workspace-ref', serverId, id: 'src' }, revision: 1, content: { t: 'plain', v: { key: { kind: 'workspace-ref', serverId, id: 'src' }, value: sourceRef } } },
      { key: { kind: 'workspace-ref', serverId, id: 'tgt' }, revision: 1, content: { t: 'plain', v: { key: { kind: 'workspace-ref', serverId, id: 'tgt' }, value: targetRef } } },
      { key: { kind: 'relationship-graph' }, revision: 1, content: { t: 'plain', v: { key: { kind: 'relationship-graph' }, value: { relationships: [relHubSrc, relHubTgt] } } } },
    ];
    const http = createProjectAccountRowsHttpBoundary(rows);
    const midAbortController = new AbortController();
    let abortOnMachineRead = false;
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.includes('/v1/machines/')) {
        if (abortOnMachineRead) midAbortController.abort();
        const id = decodeURIComponent(url.slice(url.lastIndexOf('/') + 1));
        return { status: 200, data: { machine: { id, metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0, storageMode: 'plain', managedMachineRef: null } } };
      }
      return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url: string, body?: unknown) => await http(url, body));
    const rpcSpy = vi.spyOn(machineRpcTransport, 'callMachineRpc').mockResolvedValue({ statuses: [status('rel-hub-src'), status('rel-hub-tgt')] });

    // 1. Pre-aborted signal on resolveWorkerTarget executes 0 RPCs.
    const preAborted = new AbortController();
    preAborted.abort();
    const preparation = createWorkspaceSyncWorkerPreparation({
      serverId, serverHttpBaseUrl: 'https://prep-abort-v2.invalid', targetMachineId: 'mb', credentials,
      prepareBetween: async () => ({ ok: true, traversed: [] }),
    });
    await expect(preparation.resolveWorkerTarget({ source: sourceRef, signal: preAborted.signal })).rejects.toThrow();
    expect(rpcSpy).not.toHaveBeenCalled();

    // 2. Mid-flight abort before readStatuses executes 0 readRelationshipStatuses / controller RPC calls.
    abortOnMachineRead = true;
    let statusReadCalls = 0;
    await expect(readWorkspaceSyncWorkerTargetSnapshot({
      serverId, serverHttpBaseUrl: 'https://prep-abort-v2.invalid',
      sourceWorkspaceRefId: sourceRef.id, targetMachineId: 'mb', credentials,
      signal: midAbortController.signal,
      readRelationshipStatuses: async () => { statusReadCalls += 1; return [status('rel-hub-src'), status('rel-hub-tgt')]; },
    })).rejects.toThrow();
    expect(statusReadCalls).toBe(0);
    expect(rpcSpy).not.toHaveBeenCalled();

    // 3. Mid-flight abort after hop 1 flush in prepareWorkspaceSyncBetween never flushes hop 2.
    const betweenAbort = new AbortController();
    const flushed: string[] = [];
    await expect(prepareWorkspaceSyncBetween({
      serverId,
      sourceWorkspaceRefId: sourceRef.id,
      targetWorkspaceRefId: targetRef.id,
      initial: {
        workspaceRefs: [hubRef, sourceRef, targetRef],
        relationships: [relHubSrc, relHubTgt],
      },
      readCurrent: async () => { throw new Error('Should not re-read'); },
      flush: async (id) => {
        flushed.push(id);
        betweenAbort.abort();
        return status(id);
      },
      signal: betweenAbort.signal,
    })).rejects.toThrow();
    expect(flushed).toEqual(['rel-hub-src']);
  });
});
