import axios from 'axios';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { getMachineFinitePolicyV1 } from '@happier-dev/protocol/machines/machineFinitePolicyV1';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { createProjectWorkerAdmission, type ProjectWorkerMemoryObservation } from './projectWorkerAdmission';
import { createProjectWorkerAction } from './projectWorkerAction';
import { createProjectAccountSnapshotMutation, readProjectAccountRows } from '@/workspaces/projectAccountRows';
import { createWorkspaceSyncRelationshipOwner } from '@/workspaces/sync/workspaceSyncRelationshipOwner';
import { computeWorkspaceSyncPolicyDigest, type ProjectWorkerStatusInputV1,
  type WorkspaceSyncRelationshipV1, type WorkspaceSyncStatusV1 } from '@happier-dev/protocol';
import { ProjectAccountRowMutationRequestV1Schema, ProjectAccountRowMutationResponseV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import * as machineRpcTransport from '@/session/transport/rpc/machineRpc';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { updateSettings } from '@/persistence';
import { configuration, reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { assertActionOutputContract } from '@/testkit/actionOutputContract';
import { projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { createEncryptedRpcTestClient } from '@/rpc/handlers/encryptedRpc.testkit';
import { readMachineActionRpcResult } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

afterEach(() => vi.restoreAllMocks());

// Current Home HTTP facts are a network boundary; route and admission owners stay real.
function workerHomeGetData(url: string) {
  if (url.endsWith('/v2/account/settings')) return { content: { t: 'plain', v: {} }, version: 0 };
  if (url.includes('/v1/machines/')) {
    const id = url.slice(url.lastIndexOf('/') + 1);
    return { machine: { id, active: true, installationId: `${id}-installation`, devcontainerChild: null,
      dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, metadataVersion: 1, daemonStateVersion: 0, daemonState: null,
      metadata: encodePlainMachineStoredContent({ host: id, platform: 'linux', homeDir: '/home/coder', username: 'coder',
        happyCliVersion: 'test', happyHomeDir: '/home/coder/.happier' }) } };
  }
  return { mode: 'plain', updatedAt: 0 };
}

function workerControllerStatus(relationship: Pick<WorkspaceSyncRelationshipV1, 'relationshipId' | 'controllerMachineId' | 'mode'>): WorkspaceSyncStatusV1 {
  return { relationshipId: relationship.relationshipId, controllerMachineId: relationship.controllerMachineId,
    state: 'watching', alphaPath: '/source', betaPath: '/target', mode: relationship.mode, conflictCount: 0,
    lastCycleObservedAtMs: null, endpointStates: {
      alpha: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 },
      beta: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 } } };
}

describe('exact target worker status Action', () => {
  it.each(['paused', 'unavailable', 'watching'] as const)(
    'uses native copy readiness at the standalone status Action when the retained copy is %s', async retained => {
      await withTempDir('worker-usable-copy-', async rootPath => {
        const credentials = { token: 'worker-usable-copy-owner', encryption: null };
        const source = { id: 'source', serverId: 'home', machineId: 'source', rootPath: '/source', createdAtMs: 1 };
        const fresh = { ...source, id: 'fresh', machineId: 'target', rootPath };
        const old = { ...fresh, id: 'retained', rootPath: join(rootPath, 'retained') };
        const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
        const relationships = [fresh, old].map(target => ({ v: 1 as const, relationshipId: target.id,
          controllerMachineId: source.machineId, alphaWorkspaceRefId: source.id, betaWorkspaceRefId: target.id,
          mode: 'keep_synced' as const, enabled: true, createdAtMs: 1, updatedAtMs: 1,
          contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) },
          provenance: { kind: 'worker_clean_copy' as const, sourceWorkspaceRefId: source.id, targetWorkspaceRefId: target.id } }));
        const graphKey = { kind: 'relationship-graph' };
        vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200, data: workerHomeGetData(url) }));
        vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { status: 'listed', coverage: 'complete', rows: [
          ...[source, fresh, old].map(value => { const key = { kind: 'workspace-ref', serverId: 'home', id: value.id };
            return { key, revision: 0, content: { t: 'plain', v: { key, value } } }; }),
          { key: graphKey, revision: 0, content: { t: 'plain', v: { key: graphKey, value: { relationships } } } },
        ] } });
        const status = (id: string, state: 'watching' | 'paused') => ({ relationshipId: id,
          controllerMachineId: source.machineId, state, alphaPath: source.rootPath, betaPath: rootPath,
          mode: 'keep_synced', conflictCount: 0, lastCycleObservedAtMs: 1, lastCleanSyncAtMs: null,
          endpointStates: { alpha: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 },
            beta: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 } } });
        // Authenticated controller RPC is the network boundary; all selection and admission stay real.
        const controller = vi.spyOn(machineRpcTransport, 'callMachineRpc').mockImplementation(async request => {
          expect(request.machineId).toBe(source.machineId);
          if (request.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_LIST) return { statuses: [status(fresh.id, 'watching'),
            ...(retained === 'unavailable' ? [] : [status(old.id, retained)])] };
          expect(request.method).toBe(RPC_METHODS.DAEMON_WORKSPACE_SYNC_GET);
          expect(request.request).toEqual({ relationshipId: fresh.id });
          return { status: status(fresh.id, 'watching') };
        });
        const admission = createProjectWorkerAdmission({ machineId: fresh.machineId, admissionDrain: createDaemonAdmissionDrain(),
          readPolicy: async () => ({ status: 'ready', policy: { accepting: true, runAtMost: 1 }, source: 'stored', metadataVersion: 1 }),
          readMemory: () => ({ totalBytes: 100, availableBytes: 100 }) });
        const executor = createCliActionExecutorFromCredentials({ credentials, serverId: 'home', serverApiUrl: 'https://home.invalid',
          pluginActionExecutionOwner: 'current_process', projectWorkerAction: createProjectWorkerAction({ machineId: fresh.machineId,
            serverId: 'home', serverHttpBaseUrl: 'https://home.invalid', credentials, admission, isFiniteExecutionLive: () => true }) });
        const result = await executor.execute('projects.worker.status', { workspace: { serverId: 'home', refId: source.id },
          destination: { kind: 'machine', machineId: fresh.machineId }, purpose: 'finite' },
        { surface: 'cli', authority: 'account_automation', serverId: 'home' });
        expect(result).toMatchObject(retained === 'watching'
          ? { ok: false, errorCode: 'workspace_sync_target_ambiguous', details: { targetCount: 2 },
              failureCause: { errorCode: 'workspace_sync_target_ambiguous', phase: 'worker_status.topology' } }
          : { ok: true, result: { eligible: true, explanation: 'eligible' } });
        // One current native observation per real controller, independent of candidate count.
        expect(controller.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_LIST)).toHaveLength(1);
        expect(admission.dependencies()).toEqual([]);
      });
    });
  it.each(['eligible', 'memory_insufficient', 'policy_unavailable', 'worker_copy_missing'] as const)(
    'emits the registered status contract from real row/placement/admission owners (%s)', async observation => {
    await withTempDir('worker-output-contract-', async rootPath => {
      const credentials = { token: `worker-contract-${observation}`, encryption: null };
      const source = { id: 'source-世界', serverId: 'home', machineId: 'source', rootPath: '/source/世界', createdAtMs: 1 };
      const target = { ...source, id: 'copy-世界', machineId: 'target', rootPath };
      const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
      const relationship = { v: 1 as const, relationshipId: 'source-copy', controllerMachineId: 'source',
        alphaWorkspaceRefId: source.id, betaWorkspaceRefId: target.id, mode: 'keep_synced' as const, enabled: true,
        contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) }, createdAtMs: 1, updatedAtMs: 1,
        provenance: { kind: 'worker_clean_copy', sourceWorkspaceRefId: source.id, targetWorkspaceRefId: target.id } };
      const rows = (observation === 'worker_copy_missing' ? [source] : [source, target]).map(value => {
        const key = { kind: 'workspace-ref', serverId: 'home', id: value.id };
        return { key, revision: 0, content: { t: 'plain', v: { key, value } } };
      });
      const graphKey = { kind: 'relationship-graph' };
      vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200, data: workerHomeGetData(url) }));
      vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { status: 'listed', coverage: 'complete', rows: [
        ...rows, { key: graphKey, revision: 0, content: { t: 'plain', v: {
          key: graphKey, value: { relationships: observation === 'worker_copy_missing' ? [] : [relationship] },
        } } },
      ] } });
      // Native usability and an absent optional clean timestamp are independent.
      vi.spyOn(machineRpcTransport, 'callMachineRpc').mockResolvedValue({ statuses: [workerControllerStatus(relationship)] });
      const admission = createProjectWorkerAdmission({ machineId: 'target', admissionDrain: createDaemonAdmissionDrain(),
        readPolicy: async () => observation === 'policy_unavailable' ? { status: 'unavailable' }
          : { status: 'ready', policy: { accepting: true, runAtMost: 1 }, source: 'stored', metadataVersion: 1 },
        readMemory: () => ({ totalBytes: 100, availableBytes: observation === 'memory_insufficient' ? 5 : 100 }),
      });
      const producer = createProjectWorkerAction({ machineId: 'target', serverId: 'home',
        serverHttpBaseUrl: 'https://home.invalid', credentials, admission, isFiniteExecutionLive: () => true });
      const output = await producer({ actionId: 'projects.worker.status', input: {
        workspace: { serverId: 'home', refId: source.id }, destination: { kind: 'machine', machineId: 'target' },
        purpose: 'finite', memoryDemand: { bytes: observation === 'memory_insufficient' ? 101 : 10, basis: { kind: 'declared' } },
      }, context: { serverId: 'home' } });
      assertActionOutputContract('projects.worker.status', output);
      expect(output).toMatchObject({ eligible: observation === 'eligible', explanation: observation });
      expect(output).not.toHaveProperty('lastCleanSyncAtMs');
      expect(admission.dependencies()).toEqual([]);
    });
  });
  it('admits portable Home worker Status at the installed host without widening requester or lost Home bindings', async () => {
    await withTempDir('worker-portable-home-', async home => {
      const scope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID']);
      const profileId = 'worker-local-profile';
      const serverId = 'srv_portableWorker';
      try {
        scope.patch({ HAPPIER_HOME_DIR: home, HAPPIER_ACTIVE_SERVER_ID: profileId });
        reloadConfiguration();
        const serverUrl = 'https://worker-home.test';
        const profile = { id: profileId, name: 'Workers', serverUrl, webappUrl: serverUrl,
          createdAt: 1, updatedAt: 1, lastUsedAt: 1, homeConnectionDescriptorAuthority: 'exact' as const,
          homeConnectionDescriptor: HomeConnectionDescriptorV1Schema.parse({ v: 1, homeServerIdentityId: serverId,
            canonicalServerUrl: serverUrl, revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] }) };
        await updateSettings(settings => ({ ...settings, activeServerId: profileId, servers: { [profileId]: profile } }));
        const credentials = { token: 'portable-worker-owner', encryption: null };
        const source = { id: 'portable-source', serverId, machineId: 'source', rootPath: '/source', createdAtMs: 1 };
        const key = { kind: 'workspace-ref', serverId, id: source.id };
        vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200, data: workerHomeGetData(url) }));
        const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { status: 'listed', coverage: 'complete',
          rows: [{ key, revision: 0, content: { t: 'plain', v: { key, value: source } } }] } });
        const admission = createProjectWorkerAdmission({ machineId: 'target', admissionDrain: createDaemonAdmissionDrain(),
          readPolicy: async () => ({ status: 'ready', policy: { accepting: true, runAtMost: null }, source: 'stored', metadataVersion: 1 }) });
        const worker = createProjectWorkerAction({ machineId: 'target', serverId: profileId, serverHttpBaseUrl: serverUrl,
          credentials, accountId: 'owner', admission, isFiniteExecutionLive: () => true });
        const input = { workspace: { serverId, refId: source.id }, destination: { kind: 'machine' as const, machineId: 'target' }, purpose: 'finite' as const };
        const context = { surface: 'rpc' as const, runtimeAccountId: 'owner', serverId };
        const read = () => worker({ actionId: 'projects.worker.status', input, context });
        expect(await read()).toMatchObject({ eligible: false, explanation: 'worker_copy_missing',
          workerCopy: { serverId, sourceWorkspaceRefId: source.id, sourceMachineId: 'source', targetMachineId: 'target' } });
        const localSource = { ...source, id: 'portable-local-source', machineId: 'target', rootPath: home };
        const localKey = { ...key, id: localSource.id };
        post.mockResolvedValue({ status: 200, data: { status: 'listed', coverage: 'complete',
          rows: [{ key: localKey, revision: 0, content: { t: 'plain', v: { key: localKey, value: localSource } } }] } });
        expect(await worker({ actionId: 'projects.worker.status', input: { ...input, workspace: { serverId, refId: localSource.id } }, context }))
          .toMatchObject({ eligible: true, candidate: { serverId, machineId: 'target' } });
        expect(await worker({ actionId: 'projects.worker.status', input, context: { ...context, runtimeAccountId: 'other' } }))
          .toMatchObject({ ok: false, errorCode: 'project_worker_access_denied' });
        const reads = post.mock.calls.length;
        for (const scenario of ['wrong', 'ambiguous', 'retired'] as const) {
          await updateSettings(settings => {
            const servers: NonNullable<typeof settings.servers> = scenario === 'wrong' ? { [profileId]: profile }
              : scenario === 'ambiguous' ? { [profileId]: profile, duplicate: { ...profile, id: 'duplicate' } }
                : { [profileId]: { ...profile, homeConnectionDescriptor: undefined } };
            return { ...settings, servers };
          });
          const rejectedHome = scenario === 'wrong' ? 'srv_otherWorker' : serverId;
          expect(await worker({ actionId: 'projects.worker.status', input: { ...input, workspace: { ...input.workspace, serverId: rejectedHome } },
            context: { ...context, serverId: rejectedHome } })).toMatchObject({ ok: false, errorCode: 'project_worker_access_denied' });
        }
        expect(post.mock.calls).toHaveLength(reads);
        expect(admission.dependencies()).toEqual([]);
        expect(configuration.activeServerId).toBe(profileId);
      } finally { scope.restore(); reloadConfiguration(); }
    });
  });
  it.each(['machine', 'managed'] as const)('publishes copy-missing source and Machine facts through the existing passive status Action without acceptance (%s source)', async sourceKind => {
    const credentials = { token: 'missing-copy-owner', encryption: null };
    // A managed source has no Machine of its own; its controller Machine executes Sync for it.
    const source = sourceKind === 'managed'
      ? { v: 2 as const, kind: 'managed' as const, id: 'source-ref', serverId: 'home', rootPath: '/source', createdAtMs: 1,
        managedId: 'managed-source', controller: { machineId: 'controller', installationId: 'controller-installation' } }
      : { id: 'source-ref', serverId: 'home', machineId: 'source', rootPath: '/source', createdAtMs: 1 };
    const sourceMachineId = sourceKind === 'managed' ? 'controller' : 'source';
    const key = { kind: 'workspace-ref', serverId: 'home', id: source.id };
    vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200,
      data: workerHomeGetData(url) }));
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { status: 'listed', coverage: 'complete',
      rows: [{ key, revision: 0, content: { t: 'plain', v: { key, value: source } } }] } });
    const admission = createProjectWorkerAdmission({ machineId: 'target', admissionDrain: createDaemonAdmissionDrain(),
      readPolicy: async () => ({ status: 'ready', policy: { accepting: true, runAtMost: null }, source: 'stored', metadataVersion: 1 }) });
    const executor = createCliActionExecutorFromCredentials({ credentials, serverId: 'home', serverApiUrl: 'https://home.invalid',
      pluginActionExecutionOwner: 'current_process', projectWorkerAction: createProjectWorkerAction({ machineId: 'target',
        serverId: 'home', serverHttpBaseUrl: 'https://home.invalid', credentials, admission, isFiniteExecutionLive: () => true }) });
    expect(await executor.execute('projects.worker.status', { workspace: { serverId: 'home', refId: source.id },
      destination: { kind: 'machine', machineId: 'target' }, purpose: 'finite' },
    { surface: 'cli', authority: 'account_automation', serverId: 'home' })).toMatchObject({ ok: true, result: {
      eligible: false, explanation: 'worker_copy_missing', workerCopy: { serverId: 'home', sourceWorkspaceRefId: source.id,
        sourceMachineId, targetMachineId: 'target' },
    } });
    expect(admission.dependencies()).toEqual([]);
    expect(post.mock.calls.every(([url]) => url.endsWith('/list'))).toBe(true);
  });
  it.each(['ordinary', 'unknown_provenance'] as const)('refuses unproven Sync worker retirement before Home graph or target effects (%s)', async kind => {
    const credentials = { token: 'ordinary-sync-owner', encryption: null, credentialProvenance: 'stored_session' as const };
    const source = { id: 'ordinary-source', serverId: 'home', machineId: 'controller', rootPath: '/source', createdAtMs: 1 };
    const target = { ...source, id: 'ordinary-target', machineId: 'target', rootPath: '/target' };
    const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const relationship = { v: 1 as const, relationshipId: 'ordinary-sync', controllerMachineId: 'controller',
      alphaWorkspaceRefId: source.id, betaWorkspaceRefId: target.id, mode: 'mirror_exactly' as const,
      contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) },
      enabled: true, createdAtMs: 1, updatedAtMs: 1 };
    const storedRelationship = kind === 'ordinary' ? relationship : { ...relationship,
      provenance: { kind: 'future_copy', sourceWorkspaceRefId: source.id, targetWorkspaceRefId: target.id } };
    const graphKey = { kind: 'relationship-graph' };
    const rows = [...[source, target].map(value => {
      const key = { kind: 'workspace-ref', serverId: 'home', id: value.id };
      return { key, revision: 0, content: { t: 'plain', v: { key, value } } };
    }), { key: graphKey, revision: 0,
      content: { t: 'plain', v: { key: graphKey, value: { relationships: [storedRelationship] } } } }];
    vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200,
      data: url.endsWith('/v2/account/settings') ? { content: { t: 'plain', v: {} }, version: 0 } : { mode: 'plain', updatedAt: 0 } }));
    let writes = 0;
    vi.spyOn(axios, 'post').mockImplementation(async (url, raw) => {
      if (url.endsWith('/list') || url.endsWith('/read')) return projectAccountRowsReadHttpResponse(rows, url, raw);
      writes++;
      const mutation = ProjectAccountRowMutationRequestV1Schema.parse(raw);
      return { status: 200, data: ProjectAccountRowMutationResponseV1Schema.parse({ status: 'updated', cursor: 1,
        rows: mutation.mutations.map(row => ({ key: row.key,
          revision: row.expectedRevision === 'absent' ? 0 : row.expectedRevision + 1, content: row.content })) }) };
    });
    const admission = createProjectWorkerAdmission({ machineId: 'controller', admissionDrain: createDaemonAdmissionDrain(),
      readPolicy: async () => ({ status: 'unavailable' }) });
    const unused = async (): Promise<never> => { throw new Error('Unproven retirement must not touch target effects'); };
    const owner = createWorkspaceSyncRelationshipOwner({ localMachineId: 'controller',
      mutateProjectSnapshot: createProjectAccountSnapshotMutation(credentials),
      readProjectSnapshot: () => readProjectAccountRows({ credentials, serverId: 'home',
        selection: { kinds: ['workspace-ref', 'relationship-graph'] } }),
      readRelationshipDependencies: async () => ({ dependencies: admission.dependencies() }),
      ensureRelationship: unused, resumeRelationship: unused, flushRelationship: unused, commitRelationshipTarget: unused,
      terminateRelationshipRuntime: unused, waitForProjectReconciliation: async () => undefined });
    const executor = createCliActionExecutorFromCredentials({ credentials, serverId: 'home', serverApiUrl: 'https://home.invalid', machineId: 'controller',
      pluginActionExecutionOwner: 'current_process', projectWorkerAction: createProjectWorkerAction({
        machineId: 'controller', serverId: 'home', serverHttpBaseUrl: 'https://home.invalid', credentials,
        admission, workspaceSync: { relationshipOwner: owner }, isFiniteExecutionLive: () => true }) });
    const result = await executor.execute('projects.worker.copy.retire', {
      workspace: { serverId: 'home', refId: target.id }, machineId: 'controller', expectedRelationship: relationship,
    }, { surface: 'cli', authority: 'present_user', serverId: 'home',
      presentUserConfirmation: { actionId: 'projects.worker.copy.retire' } });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'workspace_copy_not_worker' });
    expect(writes).toBe(0);
    expect((await readProjectAccountRows({ credentials, serverId: 'home',
      selection: { kinds: ['workspace-ref', 'relationship-graph'] } })).relationships).toHaveLength(1);
  });

  it('reads only the actual target-edge clean timestamp without flushing or starting accepted work', async () => {
    const rootPath = await mkdtemp(join(tmpdir(), 'worker-clean-status-'));
    const credentials = { token: 'worker-clean-status-owner', encryption: null };
    const target = { id: 'clean-target', serverId: 'home', machineId: 'target', rootPath, createdAtMs: 1 };
    const source = { ...target, id: 'clean-source', machineId: 'source', rootPath: '/source' };
    const hub = { ...target, id: 'clean-hub', machineId: 'controller', rootPath: '/hub' };
    const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const relationships = [{ v: 1 as const, relationshipId: 'source-hub', controllerMachineId: hub.machineId,
      alphaWorkspaceRefId: hub.id, betaWorkspaceRefId: source.id, mode: 'keep_both_in_sync' as const,
      contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) },
      enabled: true, createdAtMs: 1, updatedAtMs: 1 },
    { v: 1 as const, relationshipId: 'hub-target', controllerMachineId: hub.machineId,
      alphaWorkspaceRefId: hub.id, betaWorkspaceRefId: target.id, mode: 'keep_synced' as const,
      provenance: { kind: 'worker_clean_copy' as const, sourceWorkspaceRefId: hub.id, targetWorkspaceRefId: target.id },
      contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) },
      enabled: true, createdAtMs: 1, updatedAtMs: 1 }];
    const graphKey = { kind: 'relationship-graph' };
    vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200,
      data: workerHomeGetData(url),
    }));
    vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { status: 'listed', coverage: 'complete', rows: [
      ...[source, hub, target].map(value => {
        const key = { kind: 'workspace-ref', serverId: 'home', id: value.id };
        return { key, revision: 0, content: { t: 'plain', v: { key, value } } };
      }), { key: graphKey, revision: 0, content: { t: 'plain', v: { key: graphKey, value: { relationships } } } },
    ] } });
    let cleanAt: number | null = null;
    // The authenticated controller Machine RPC is the external network boundary.
    const controllerRead = vi.spyOn(machineRpcTransport, 'callMachineRpc').mockImplementation(async request => {
      expect(request).toMatchObject({ credentials, machineId: hub.machineId, serverUrl: 'https://home.invalid',
        method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_LIST, request: {} });
      return { statuses: [workerControllerStatus(relationships[0]!), { relationshipId: 'hub-target', controllerMachineId: hub.machineId, state: 'watching',
        alphaPath: hub.rootPath, betaPath: target.rootPath, mode: 'keep_synced',
        endpointStates: {
          alpha: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 },
          beta: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 },
        }, conflictCount: 0, lastCycleObservedAtMs: 999, lastCleanSyncAtMs: cleanAt }] };
    });
    let availableBytes = 0;
    const admission = createProjectWorkerAdmission({ machineId: target.machineId, admissionDrain: createDaemonAdmissionDrain(),
      readPolicy: async () => ({ status: 'ready', policy: { accepting: true, runAtMost: 1 }, source: 'stored', metadataVersion: 1 }),
      readMemory: () => ({ totalBytes: 100, availableBytes }),
    });
    const queuedAbort = new AbortController();
    let accepted!: () => void;
    const acceptance = new Promise<void>(resolve => { accepted = resolve; });
    let launched = false;
    const completion = admission.execute({ operationId: 'queued-clean-work', workspaceRefId: target.id,
      memoryDemand: { bytes: 10, basis: { kind: 'declared' } }, signal: queuedAbort.signal, accept: accepted,
      run: async () => { launched = true; return { kind: 'no_launch', result: { ok: true, result: null } }; } });
    await acceptance;
    // Acceptance precedes the admission owner's asynchronous policy/telemetry
    // pump. Finish that real blocked attempt before changing the OS boundary.
    await admission.notifyChanged();
    expect(admission.dependencies()).toMatchObject([{ operationId: 'queued-clean-work', state: 'queued' }]);
    expect(launched).toBe(false);
    availableBytes = 100;
    const executor = createCliActionExecutorFromCredentials({ credentials, serverId: 'home', serverApiUrl: 'https://home.invalid',
      pluginActionExecutionOwner: 'current_process', projectWorkerAction: createProjectWorkerAction({ machineId: target.machineId,
        serverId: 'home', serverHttpBaseUrl: 'https://home.invalid', credentials, admission, isFiniteExecutionLive: () => true }) });
    const input = { workspace: { serverId: 'home', refId: source.id }, destination: { kind: 'machine', machineId: target.machineId },
      purpose: 'finite' } satisfies ProjectWorkerStatusInputV1;
    try {
      const context = { surface: 'cli' as const, authority: 'account_automation' as const, serverId: 'home' };
      expect.soft(await executor.execute('projects.worker.status', input, context)).toMatchObject({ ok: true,
        result: { eligible: true, lastCleanSyncAtMs: null, load: { kind: 'known', running: 0, queued: 1 } } });
      cleanAt = 450;
      expect(await executor.execute('projects.worker.status', input, context)).toMatchObject({ ok: true,
        result: { eligible: true, lastCleanSyncAtMs: 450, load: { kind: 'known', running: 0, queued: 1 } } });
      controllerRead.mockResolvedValueOnce({ statuses: [{ relationshipId: 'source-hub', controllerMachineId: hub.machineId,
        state: 'watching', alphaPath: hub.rootPath, betaPath: source.rootPath, mode: 'keep_both_in_sync',
        endpointStates: {
          alpha: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 },
          beta: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 },
        }, conflictCount: 0, lastCycleObservedAtMs: 999, lastCleanSyncAtMs: 222 }] });
      const wrongEdge = await executor.execute('projects.worker.status', input, context);
      expect(wrongEdge).toMatchObject({ ok: true,
        result: { eligible: false, explanation: 'worker_copy_missing' } });
      expect(wrongEdge).not.toHaveProperty('result.lastCleanSyncAtMs');
      controllerRead.mockRejectedValueOnce(new Error('External controller observation unavailable'));
      const unavailable = await executor.execute('projects.worker.status', input, context);
      // A failed controller read cannot establish that the copy is missing.
      expect(unavailable).toMatchObject({ ok: true,
        result: { eligible: false, explanation: 'unavailable' } });
      expect(unavailable).not.toHaveProperty('result.lastCleanSyncAtMs');
      expect(launched).toBe(false);
      expect(admission.dependencies()).toMatchObject([{ operationId: 'queued-clean-work', state: 'queued' }]);
    } finally {
      queuedAbort.abort();
      await completion;
      await rm(rootPath, { recursive: true, force: true });
    }
  });

  it.each(['retired', 'confirmed', 'lost_ack', 'native_rpc', 'native_rpc_unknown', 'dependent_work'] as const)('emits registered retirement or truthful unknown settlement through the real graph owner (%s)', async settlement => {
    const credentials = { token: `worker-owner-token-${settlement}`, encryption: null, credentialProvenance: 'stored_session' as const };
    const ref = { id: 'worker-copy', serverId: 'home', machineId: 'target', rootPath: '/worker-copy', createdAtMs: 1 };
    const source = { ...ref, id: 'source', machineId: 'controller', rootPath: '/source' };
    const unrelated = { ...ref, id: 'unrelated', rootPath: '/unrelated' };
    const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const relationship = { v: 1 as const, relationshipId: 'relationship', controllerMachineId: 'controller',
      alphaWorkspaceRefId: source.id, betaWorkspaceRefId: ref.id, mode: 'mirror_exactly' as const,
      contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) },
      provenance: { kind: 'worker_clean_copy' as const, sourceWorkspaceRefId: source.id, targetWorkspaceRefId: ref.id },
      enabled: true, createdAtMs: 1, updatedAtMs: 1 };
    const rows = [source, ref, unrelated].map(value => {
      const key = { kind: 'workspace-ref', serverId: 'home', id: value.id };
      return { key, revision: 0, content: { t: 'plain', v: { key, value } } };
    });
    const graphKey = { kind: 'relationship-graph' };
    let networkRows: unknown[] = [...rows, { key: graphKey, revision: 0,
      content: { t: 'plain', v: { key: graphKey, value: { relationships: [relationship] } } } },
      ...Array.from({ length: 1024 }, (_, index) => {
        const key = { kind: 'project-organization', serverId: 'home', projectKey: `unrelated-${index}` };
        return { key, revision: 0, content: { t: 'plain', v: { key, value: {} } } };
      })];
    vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200,
      data: url.endsWith('/v2/account/settings')
        ? { content: { t: 'plain', v: {} }, version: 0 }
        : { mode: 'plain', updatedAt: 0 },
    }));
    let writes = 0;
    let graphRetired = false;
    const readDemands: unknown[] = [];
    vi.spyOn(axios, 'post').mockImplementation(async (url, raw) => {
      if (graphRetired && (settlement === 'confirmed' || settlement === 'lost_ack')) return { status: 503, data: { status: 'unavailable' } };
      if (url.endsWith('/list') || url.endsWith('/read')) {
        const response = projectAccountRowsReadHttpResponse(networkRows, url, raw);
        readDemands.push(raw);
        return response;
      }
      writes++;
      const mutation = ProjectAccountRowMutationRequestV1Schema.parse(raw);
      graphRetired = true;
      if (settlement === 'lost_ack') throw new Error('Home mutation acknowledgement lost');
      const changed = mutation.mutations.map(row => ({ key: row.key,
        revision: row.expectedRevision === 'absent' ? 0 : row.expectedRevision + 1, content: row.content }));
      networkRows = [...rows, ...changed];
      return { status: 200, data: ProjectAccountRowMutationResponseV1Schema.parse({ status: 'updated', cursor: 1, rows: changed }) };
    });
    const admission = createProjectWorkerAdmission({ machineId: 'controller', admissionDrain: createDaemonAdmissionDrain(),
      readPolicy: async () => settlement === 'dependent_work'
        ? { status: 'ready', policy: { accepting: true, runAtMost: 1 }, source: 'stored', metadataVersion: 1 }
        : { status: 'unavailable' },
      readMemory: () => ({ totalBytes: 100, availableBytes: 0 }) });
    const unused = async (): Promise<never> => { throw new Error('Retirement must not launch or bootstrap'); };
    const recoveryCause = projectActionFailureCauseV1(new TypeError('Remote recovery failed'), 'rpc.handler');
    const nativeRpcCode = settlement === 'native_rpc_unknown' ? 'project_account_row_outcome_unknown' : 'agent_isolation_unavailable';
    // The remote daemon is the boundary; its codec, exception envelope and receiver remain real.
    const reconciliationRpc = createEncryptedRpcTestClient({ scopePrefix: 'target', registerHandlers(manager) {
      manager.registerHandler(RPC_METHODS.DAEMON_WORKSPACE_SYNC_FLUSH, async () => {
        throw new RpcError(nativeRpcCode, nativeRpcCode, recoveryCause);
      });
    } });
    const owner = createWorkspaceSyncRelationshipOwner({ localMachineId: 'controller',
      mutateProjectSnapshot: createProjectAccountSnapshotMutation(credentials),
      readProjectSnapshot: () => readProjectAccountRows({ credentials, serverId: 'home',
        selection: { kinds: ['workspace-ref', 'relationship-graph'] } }),
      readRelationshipDependencies: async () => ({ dependencies: admission.dependencies() }),
      ensureRelationship: unused, resumeRelationship: unused, flushRelationship: unused, commitRelationshipTarget: unused,
      // The external Sync process has no running handle in this fixture.
      terminateRelationshipRuntime: async () => {},
      waitForProjectReconciliation: async () => {
        if (settlement === 'native_rpc' || settlement === 'native_rpc_unknown') {
          readMachineActionRpcResult(await reconciliationRpc.call(RPC_METHODS.DAEMON_WORKSPACE_SYNC_FLUSH,
            { relationshipId: relationship.relationshipId }));
          return;
        }
        await readProjectAccountRows({ credentials, serverId: 'home',
        selection: { kinds: ['workspace-ref', 'relationship-graph'] } }); } });
    const executor = createCliActionExecutorFromCredentials({ credentials, serverId: 'home', serverApiUrl: 'https://home.invalid', machineId: 'controller',
      pluginActionExecutionOwner: 'current_process', projectWorkerAction: createProjectWorkerAction({
        machineId: 'controller', serverId: 'home', serverHttpBaseUrl: 'https://home.invalid', credentials,
        admission, workspaceSync: { relationshipOwner: owner }, isFiniteExecutionLive: () => true,
      }) });
    const result = await executor.execute('projects.worker.copy.retire', {
      workspace: { serverId: 'home', refId: unrelated.id }, machineId: 'controller', expectedRelationship: relationship,
    }, { surface: 'cli', authority: 'present_user', serverId: 'home',
      presentUserConfirmation: { actionId: 'projects.worker.copy.retire' } });
    expect(result).toMatchObject({ ok: false, errorCode: 'workspace_unavailable' });
    expect(writes).toBe(0);
    const queuedAbort = new AbortController();
    let completion: Promise<unknown> | undefined;
    if (settlement === 'dependent_work') {
      let accepted!: () => void;
      const acceptance = new Promise<void>(resolve => { accepted = resolve; });
      completion = admission.execute({ operationId: 'retirement-dependent-work', workspaceRefId: ref.id,
        memoryDemand: { bytes: 10, basis: { kind: 'declared' } }, signal: queuedAbort.signal, accept: accepted,
        run: unused });
      await acceptance;
    }
    const settledDefinition = await executor.execute('projects.worker.copy.retire', {
      workspace: { serverId: 'home', refId: ref.id }, machineId: 'controller', expectedRelationship: relationship,
    }, { surface: 'cli', authority: 'present_user', serverId: 'home',
      presentUserConfirmation: { actionId: 'projects.worker.copy.retire' } }).finally(async () => {
        queuedAbort.abort();
        await completion;
      });
    if (settlement === 'dependent_work') {
      expect(graphRetired).toBe(false);
      expect(writes).toBe(0);
      expect(settledDefinition).toMatchObject({ ok: false, errorCode: 'workspace_sync_relationship_in_use',
        details: { dependencies: [{ operationId: 'retirement-dependent-work', state: 'queued' }] } });
      return;
    }
    if (settlement === 'native_rpc' || settlement === 'native_rpc_unknown') {
      expect(graphRetired).toBe(true);
      expect(writes).toBe(1);
      expect(settledDefinition).toMatchObject({ ok: false, errorCode: nativeRpcCode,
        failureCause: recoveryCause, details: { kind: 'outcomeUnknown' } });
      return;
    }
    expect(graphRetired).toBe(true);
    expect(writes).toBe(1);
    if (settlement === 'retired') {
      expect(settledDefinition).toMatchObject({ ok: true, result: { status: 'retired' },
        automationNotices: [expect.objectContaining({ code: 'action_automations_not_checked' })] });
      if (!settledDefinition.ok) throw new Error('Retirement did not settle');
      assertActionOutputContract('projects.worker.copy.retire', settledDefinition.result);
    } else {
      // The post-commit reconciliation read is refused with HTTP 503. Its typed
      // Project-row failure code reaches the Action with the confirmed-retirement marker.
      expect(settledDefinition).toMatchObject({ ok: false, errorCode: settlement === 'confirmed' ? 'project_account_rows_unavailable' : 'indeterminate',
        details: { kind: 'outcomeUnknown' } });
    }
    // The graph owner validates both endpoint refs before its CAS. Retirement
    // must not spend a second Account metadata purpose in the host adapter.
    expect(readDemands[0]).toEqual({ kinds: ['workspace-ref', 'relationship-graph'] });
    expect(readDemands).not.toContainEqual({ key: { kind: 'workspace-ref', serverId: 'home', id: ref.id } });
  });

  it('observes the actual queue without starting its accepted work, rejects pools and current missing roots', async () => {
    const rootPath = await mkdtemp(join(tmpdir(), 'worker-status-'));
    const credentials = { token: 'worker-owner-token', encryption: null };
    const ref = { id: 'worker-copy', serverId: 'home', machineId: 'target', rootPath, createdAtMs: 1 };
    const key = { kind: 'workspace-ref', serverId: 'home', id: ref.id };
    const source = { ...ref, id: 'source-copy', machineId: 'source-machine', rootPath: '/source-not-local' };
    const sourceKey = { kind: 'workspace-ref', serverId: 'home', id: source.id };
    const graphKey = { kind: 'relationship-graph' };
    const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const relationship = { v: 1 as const, relationshipId: 'source-worker', controllerMachineId: source.machineId,
      alphaWorkspaceRefId: source.id, betaWorkspaceRefId: ref.id, mode: 'keep_synced' as const,
      contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) },
      enabled: true, createdAtMs: 1, updatedAtMs: 1,
      provenance: { kind: 'worker_clean_copy' as const, sourceWorkspaceRefId: source.id, targetWorkspaceRefId: ref.id } };
    // Home HTTP and telemetry are the system boundaries; row opening, policy,
    // admission, Action parsing and filesystem identity are real owners.
    vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200,
      data: workerHomeGetData(url),
    }));
    vi.spyOn(machineRpcTransport, 'callMachineRpc').mockResolvedValue({ statuses: [workerControllerStatus(relationship)] });
    let rowsAvailable = true;
    vi.spyOn(axios, 'post').mockImplementation(async () => {
      if (!rowsAvailable) throw new Error('Home row observation unavailable');
      return { status: 200, data: { status: 'listed', coverage: 'complete',
      rows: [{ key, revision: 0, content: { t: 'plain', v: { key, value: ref } } },
        { key: sourceKey, revision: 0, content: { t: 'plain', v: { key: sourceKey, value: source } } },
        { key: graphKey, revision: 0, content: { t: 'plain', v: { key: graphKey, value: { relationships: [relationship] } } } }] } };
    });
    let memory: ProjectWorkerMemoryObservation | null = { totalBytes: 100, availableBytes: 1 };
    let followingMemory: ProjectWorkerMemoryObservation | undefined;
    let finiteAccepting = true;
    let serviceLive = true;
    let finiteLive = true;
    const drain = createDaemonAdmissionDrain();
    const admission = createProjectWorkerAdmission({ machineId: 'target', admissionDrain: drain,
      readPolicy: () => getMachineFinitePolicyV1({ read: async () => ({ status: 'ready',
        metadata: { finitePolicyV1: { accepting: finiteAccepting, runAtMost: 1 } }, metadataVersion: 1 }),
        compareAndSwap: async () => ({ status: 'unavailable' }) }),
      readMemory: () => {
        const observation = memory;
        if (followingMemory) { memory = followingMemory; followingMemory = undefined; }
        return observation;
      },
    });
    const executor = createCliActionExecutorFromCredentials({ credentials, serverId: 'home',
      serverApiUrl: 'https://home.invalid', pluginActionExecutionOwner: 'current_process',
      projectWorkerAction: createProjectWorkerAction({
      machineId: 'target', serverId: 'home', serverHttpBaseUrl: 'https://home.invalid', credentials, admission,
      isFiniteExecutionLive: () => finiteLive,
      isServiceExecutionLive: () => serviceLive,
    }) });
    const input = { workspace: { serverId: 'home', refId: source.id }, destination: { kind: 'machine', machineId: 'target' },
      purpose: 'finite', memoryDemand: { bytes: 20, basis: { kind: 'declared' } } } satisfies ProjectWorkerStatusInputV1;
    const context = { surface: 'cli' as const, authority: 'account_automation' as const, serverId: 'home' };
    const controller = new AbortController();
    let launched = false;
    let accepted!: () => void;
    const queued = new Promise<void>(resolve => { accepted = resolve; });
    const completion = admission.execute({ operationId: 'already-accepted', workspaceRefId: ref.id,
      memoryDemand: input.memoryDemand, signal: controller.signal, accept: () => accepted(),
      run: async () => { launched = true; return { kind: 'no_launch', result: { ok: true, result: null } }; } });
    await queued;
    await admission.notifyChanged();
    // That notification can hand its pass to the next one; the load answers once the queue has settled.
    await admission.load();
    // A current-memory recovery must not turn this read-only Action into the
    // queue's execution-notification owner.
    memory = { totalBytes: 100, availableBytes: 100 };
    try {
      const result = await executor.execute('projects.worker.status', input, context);
      expect(result.ok ? undefined : result).toBeUndefined();
      expect(result).toMatchObject({ ok: true,
        result: { eligible: true, candidate: { serverId: 'home', machineId: 'target' },
          load: { kind: 'known', running: 0, queued: 1 }, explanation: 'eligible' } });
      expect(await executor.execute('projects.worker.status', { ...input, destination: { kind: 'pool', poolId: 'pool', selection: 'automatic' } }, context))
        .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
      expect(await executor.execute('projects.worker.status', { ...input, memoryDemand: { ...input.memoryDemand, bytes: 101 } }, context))
        .toMatchObject({ ok: true, result: { eligible: false, explanation: 'memory_insufficient' } });
      const gibibyte = 1024 ** 3;
      const declaredDemand = { bytes: 8 * gibibyte, basis: { kind: 'declared' } } as const;
      for (const purpose of ['finite', 'service-start'] as const) {
        const observedMemory = { totalBytes: 4 * gibibyte, availableBytes: gibibyte };
        memory = observedMemory;
        // Telemetry can change after the admission observation. Status must
        // carry that same observation, not probe again to explain its refusal.
        followingMemory = { totalBytes: 16 * gibibyte, availableBytes: 12 * gibibyte };
        const tooSmall = await executor.execute('projects.worker.status', {
          ...input, purpose, memoryDemand: declaredDemand,
        }, context);
        expect(tooSmall).toMatchObject({ ok: true, result: { eligible: false,
          candidate: null, explanation: 'memory_insufficient', observedMemory } });
        memory = null;
        followingMemory = undefined;
        const unavailable = await executor.execute('projects.worker.status', {
          ...input, purpose, memoryDemand: declaredDemand,
        }, context);
        expect(unavailable).toMatchObject({ ok: true, result: { eligible: false,
          candidate: null, explanation: 'memory_unavailable' } });
        expect(unavailable.ok ? unavailable.result : unavailable).not.toHaveProperty('observedMemory');
      }
      memory = { totalBytes: 100, availableBytes: 100 };
      finiteAccepting = false;
      finiteLive = false;
      const service = { ...input, purpose: 'service-start' as const };
      expect(await executor.execute('projects.worker.status', service, context)).toMatchObject({ ok: true,
        result: { eligible: true, candidate: { serverId: 'home', machineId: 'target' },
          load: { kind: 'known', running: 0, queued: 1, accepting: false }, explanation: 'eligible' } });
      serviceLive = false;
      expect(await executor.execute('projects.worker.status', service, context))
        .toMatchObject({ ok: true, result: { eligible: false, explanation: 'unsupported' } });
      serviceLive = true;
      const releaseDrain = drain.beginTemporaryDrain();
      expect(await executor.execute('projects.worker.status', service, context))
        .toMatchObject({ ok: true, result: { eligible: false, explanation: 'draining' } });
      releaseDrain();
      rowsAvailable = false;
      expect(await executor.execute('projects.worker.status', service, context))
        .toMatchObject({ ok: true, result: { eligible: false, explanation: 'unavailable' } });
      rowsAvailable = true;
      await rm(rootPath, { recursive: true });
      expect(await executor.execute('projects.worker.status', service, context))
        .toMatchObject({ ok: true, result: { eligible: false, explanation: 'workspace_unavailable' } });
      expect(launched).toBe(false);
      expect(admission.dependencies()).toMatchObject([{ operationId: 'already-accepted', state: 'queued' }]);
    } finally {
      controller.abort();
      await completion;
      await rm(rootPath, { recursive: true, force: true });
    }
  });

  it('surfaces workspace_sync_paused and workspace_sync_conflicted without workerCopy creation guidance', async () => {
    for (const mode of ['paused_disabled', 'conflicted'] as const) {
      await withTempDir(`worker-sync-refusal-${mode}-`, async rootPath => {
        const credentials = { token: `worker-sync-refusal-${mode}`, encryption: null };
        const source = { id: 'source', serverId: 'home', machineId: 'source', rootPath: '/source', createdAtMs: 1 };
        const target = { ...source, id: 'copy', machineId: 'target', rootPath };
        const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
        const relationship = { v: 1 as const, relationshipId: 'source-copy', controllerMachineId: 'source',
          alphaWorkspaceRefId: source.id, betaWorkspaceRefId: target.id, mode: 'keep_both_in_sync' as const,
          enabled: mode !== 'paused_disabled',
          contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) }, createdAtMs: 1, updatedAtMs: 1,
          provenance: { kind: 'worker_clean_copy' as const, sourceWorkspaceRefId: source.id, targetWorkspaceRefId: target.id } };
        const graphKey = { kind: 'relationship-graph' };
        vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200, data: workerHomeGetData(url) }));
        vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { status: 'listed', coverage: 'complete', rows: [
          ...[source, target].map(value => { const key = { kind: 'workspace-ref', serverId: 'home', id: value.id };
            return { key, revision: 0, content: { t: 'plain', v: { key, value } } }; }),
          { key: graphKey, revision: 0, content: { t: 'plain', v: { key: graphKey, value: { relationships: [relationship] } } } },
        ] } });
        vi.spyOn(machineRpcTransport, 'callMachineRpc').mockResolvedValue({
          statuses: [{
            ...workerControllerStatus(relationship),
            state: mode === 'conflicted' ? 'conflicted' : 'paused',
            conflictCount: mode === 'conflicted' ? 1 : 0,
          }],
        });
        const admission = createProjectWorkerAdmission({ machineId: 'target', admissionDrain: createDaemonAdmissionDrain(),
          readPolicy: async () => ({ status: 'ready', policy: { accepting: true, runAtMost: 1 }, source: 'stored', metadataVersion: 1 }),
          readMemory: () => ({ totalBytes: 8 * 1024 ** 3, availableBytes: 4 * 1024 ** 3 }) });
        const producer = createProjectWorkerAction({ machineId: 'target', serverId: 'home',
          serverHttpBaseUrl: 'https://home.invalid', credentials, admission, isFiniteExecutionLive: () => true });
        const output = await producer({ actionId: 'projects.worker.status', input: {
          workspace: { serverId: 'home', refId: source.id }, destination: { kind: 'machine', machineId: 'target' },
          purpose: 'finite',
        }, context: { serverId: 'home' } });
        assertActionOutputContract('projects.worker.status', output);
        expect(output).toMatchObject({
          eligible: false,
          explanation: mode === 'conflicted' ? 'workspace_sync_conflicted' : 'workspace_sync_paused',
        });
        expect(output).not.toHaveProperty('workerCopy');
      });
    }
  });

  it.each(['memory tiebreak', 'declared memory', 'skip standby tier', 'use standby tier'] as const)('places a pool job using the real worker status (%s)', async mode => {
    const { resolveMachinePoolWorkerCandidateV1 } = await import('@happier-dev/protocol/machines/pools/machinePoolWorkerPlacement');
    await withTempDir('worker-observed-memory-', async rootPath => {
      const gib = 1024 ** 3;
      const credentials = { token: 'worker-observed-memory-owner', encryption: null };
      const source = { id: 'source', serverId: 'home', machineId: 'source', rootPath: '/source', createdAtMs: 1 };
      const copyLow = { ...source, id: 'copy-low', machineId: 'worker-low', rootPath };
      const copyHigh = { ...source, id: 'copy-high', machineId: 'worker-high', rootPath };
      const copyStandby = { ...source, id: 'copy-standby', machineId: 'worker-standby', rootPath };
      const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
      const makeRel = (id: string, targetId: string) => ({ v: 1 as const, relationshipId: id, controllerMachineId: 'source',
        alphaWorkspaceRefId: source.id, betaWorkspaceRefId: targetId, mode: 'keep_synced' as const, enabled: true,
        contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) }, createdAtMs: 1, updatedAtMs: 1,
        provenance: { kind: 'worker_clean_copy' as const, sourceWorkspaceRefId: source.id, targetWorkspaceRefId: targetId } });
      const rels = [makeRel('rel-low', copyLow.id), makeRel('rel-high', copyHigh.id), makeRel('rel-standby', copyStandby.id)];
      const graphKey = { kind: 'relationship-graph' };
      vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200, data: workerHomeGetData(url) }));
      vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { status: 'listed', coverage: 'complete', rows: [
        ...[source, copyLow, copyHigh, copyStandby].map(value => { const key = { kind: 'workspace-ref', serverId: 'home', id: value.id };
          return { key, revision: 0, content: { t: 'plain', v: { key, value } } }; }),
        { key: graphKey, revision: 0, content: { t: 'plain', v: { key: graphKey, value: { relationships: rels } } } },
      ] } });
      vi.spyOn(machineRpcTransport, 'callMachineRpc').mockResolvedValue({
        statuses: rels.map(rel => workerControllerStatus(rel)),
      });
      let primaryAccepting = true;
      const makeAdmission = (machineId: string, memory: ProjectWorkerMemoryObservation) => createProjectWorkerAdmission({
        machineId, admissionDrain: createDaemonAdmissionDrain(),
        readPolicy: async () => ({ status: 'ready', policy: { accepting: primaryAccepting || machineId === 'worker-standby', runAtMost: 2 }, source: 'stored', metadataVersion: 1 }),
        readMemory: () => memory,
      });
      const makeProducer = (machineId: string, admission: ReturnType<typeof makeAdmission>) => createProjectWorkerAction({
        machineId, serverId: 'home', serverHttpBaseUrl: 'https://home.invalid', credentials, isFiniteExecutionLive: () => true, admission,
      });
      const lowMemory = { totalBytes: 8 * gib, availableBytes: 2 * gib };
      const highMemory = { totalBytes: 16 * gib, availableBytes: 12 * gib };
      const highAdmission = makeAdmission('worker-high', highMemory);
      const producers = new Map([
        ['worker-low', makeProducer('worker-low', makeAdmission('worker-low', lowMemory))],
        ['worker-high', makeProducer('worker-high', highAdmission)],
        ['worker-standby', makeProducer('worker-standby', makeAdmission('worker-standby', highMemory))],
      ]);

      const highStatus = await producers.get('worker-high')!({ actionId: 'projects.worker.status', input: {
        workspace: { serverId: 'home', refId: source.id }, destination: { kind: 'machine', machineId: 'worker-high' }, purpose: 'finite',
      }, context: { serverId: 'home' } });
      assertActionOutputContract('projects.worker.status', highStatus);
      expect(highStatus).toMatchObject({ eligible: true, explanation: 'eligible', observedMemory: highMemory });

      const releaseBusyWorker = Promise.withResolvers<void>();
      const busyWorker = mode === 'declared memory' ? highAdmission.execute({
        operationId: 'running-worker', workspaceRefId: copyHigh.id, signal: new AbortController().signal,
        accept() {},
        run: async () => {
          await releaseBusyWorker.promise;
          return { kind: 'process_settled', result: { ok: true, result: null } };
        },
      }) : undefined;
      try {
        if (busyWorker) await expect.poll(() => highAdmission.load()).toMatchObject({ running: 1 });
        primaryAccepting = mode !== 'use standby tier';
        const poolId = '4e9648b6-6b2d-47dc-9e3f-d927a430102d';
        const probes: string[] = [];
        const members = [
          { machineId: 'worker-low', priorityTier: 0, enabled: true, state: 'connected' },
          { machineId: 'worker-high', priorityTier: 0, enabled: true, state: 'connected' },
          ...(mode === 'skip standby tier' || mode === 'use standby tier'
            ? [{ machineId: 'worker-standby', priorityTier: 1, enabled: true, state: 'connected' } as const] : []),
        ] as const;
        const selected = await resolveMachinePoolWorkerCandidateV1({
          request: { poolId, requestKey: 'pool-job', purpose: 'finite', workspace: { serverId: 'home', refId: source.id },
            ...(mode === 'declared memory' ? { memoryDemand: { bytes: 4 * gib, basis: { kind: 'declared' } } } : {}) },
          pool: {
            pool: { id: poolId, members: [...members] },
            availability: { state: 'known', connectedCount: members.length, enabledCount: members.length },
          },
          status: async req => {
            probes.push(req.destination.machineId);
            return { ok: true, result: await producers.get(req.destination.machineId)!({
              actionId: 'projects.worker.status', input: req, context: { serverId: 'home' },
            }) };
          },
        });
        expect(selected).toEqual({ kind: 'resolved', poolId, ...(primaryAccepting
          ? { machineId: 'worker-high', priorityTier: 0 } : { machineId: 'worker-standby', priorityTier: 1 }) });
        if (mode === 'skip standby tier') expect(probes).toEqual(['worker-low', 'worker-high']);
        if (mode === 'use standby tier') expect(probes).toEqual(['worker-low', 'worker-high', 'worker-standby']);
      } finally {
        releaseBusyWorker.resolve();
        await busyWorker;
      }
    });
  });

  it('starts host eligibility observation in parallel with workspace snapshot reads inside projects.worker.status (F3)', async () => {
    await withTempDir('worker-parallel-status-', async rootPath => {
      const credentials = { token: 'worker-parallel-owner', encryption: null };
      const source = { id: 'source', serverId: 'home', machineId: 'target', rootPath, createdAtMs: 1 };
      const key = { kind: 'workspace-ref', serverId: 'home', id: source.id };
      let releaseProjectRows!: () => void;
      const projectRowsHeld = new Promise<void>(resolve => { releaseProjectRows = resolve; });
      let policyStarted = false;
      vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200, data: workerHomeGetData(url) }));
      vi.spyOn(axios, 'post').mockImplementation(async () => {
        await projectRowsHeld;
        return { status: 200, data: { status: 'listed', coverage: 'complete',
          rows: [{ key, revision: 0, content: { t: 'plain', v: { key, value: source } } }] } };
      });
      const admission = createProjectWorkerAdmission({
        machineId: 'target',
        admissionDrain: createDaemonAdmissionDrain(),
        readPolicy: async () => {
          policyStarted = true;
          return { status: 'ready', policy: { accepting: true, runAtMost: 1 }, source: 'stored', metadataVersion: 1 };
        },
        readMemory: () => ({ totalBytes: 100, availableBytes: 100 }),
      });
      const producer = createProjectWorkerAction({
        machineId: 'target', serverId: 'home', serverHttpBaseUrl: 'https://home.invalid',
        credentials, admission, isFiniteExecutionLive: () => true,
      });
      const pending = producer({
        actionId: 'projects.worker.status',
        input: { workspace: { serverId: 'home', refId: source.id }, destination: { kind: 'machine', machineId: 'target' }, purpose: 'finite' },
        context: { serverId: 'home' },
      });
      try {
        await vi.waitFor(() => expect(policyStarted).toBe(true));
      } finally {
        releaseProjectRows();
      }
      expect(await pending).toMatchObject({ eligible: true, explanation: 'eligible' });
    });
  });
});
