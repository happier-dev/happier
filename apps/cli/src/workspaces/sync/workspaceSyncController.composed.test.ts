import { describe, expect, it, vi } from 'vitest';
import { WorkspaceSyncController } from './workspaceSyncController';
import { createWorkspaceSyncRelationshipOwner } from './workspaceSyncRelationshipOwner';
import { deriveWorkspaceSyncConflictAsidePaths } from '@happier-dev/protocol';
import { computeWorkspaceSyncPolicyDigest, type WorkspaceSyncRelationshipV1, type WorkspaceSyncStatusV1 } from './workspaceSyncTypes';
import { BrokerProtocolError, deriveWorkspaceSyncEndpointId, type MutagenControlCommandV1, type MutagenSessionSummaryV1 } from './transport/workspaceSyncBrokerProtocol';
import { access, mkdir, mkdtemp, open, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import * as fileSystem from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createHash } from 'node:crypto';
import { createWorkspaceRootOwnershipManager } from './workspaceSyncRootOwnership';
import { createWorkspaceSyncMutagenAdapter } from './workspaceSyncMutagenAdapter';
import { createMutagenChangeWaitBoundary, WorkspaceSyncBrokerClient } from './transport/workspaceSyncBrokerClient.testkit';
import { listenWorkspaceSyncBroker } from './transport/workspaceSyncBroker';
import { logger } from '@/ui/logger';
import { writeTransferPayloadSourceToFile } from '@/machines/transfer/transferPayloadFileSink';
import { createWorkspaceSyncTargetAuthority } from './workspaceSyncTargetAuthority';
import type { ActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { registerMachineWorkspaceSyncRpcHandlers } from '@/api/machine/rpcHandlers.workspaceSync';
import type { RpcHandler, RpcHandlerContext } from '@/api/rpc/types';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RpcError } from '@happier-dev/protocol/rpc/errors';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { assertWorkspaceSyncRpcSuccess } from '../../../../ui/sources/sync/ops/workspaceSync';
import { WorkspaceSyncStatusV1Schema } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { WorkspaceSyncStatusWatchResultV1Schema } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { parseProjectAccountSnapshotV1 } from '@happier-dev/protocol/projects/projectAccountSnapshotV1';
import { resolveWorkspaceRefById } from '@/workspaces/workspaceRefsV1';
import { createWorkspaceSyncConflictResolutionAuthorizer } from '@/daemon/startup/createProductionDaemonWorkspaceSyncRuntime';

const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
const definition = { v: 1 as const, relationshipId: 'r1', controllerMachineId: 'm1', alphaWorkspaceRefId: 'a', betaWorkspaceRefId: 'b', mode: 'keep_synced' as const, contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) }, enabled: true, createdAtMs: 1, updatedAtMs: 1 };
const gitWorktreePolicy = { v: 1 as const, selection: 'git_worktree' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
const gitWorktreeDefinition = { ...definition, contentPolicy: { ...gitWorktreePolicy, policyDigest: computeWorkspaceSyncPolicyDigest(gitWorktreePolicy) } };
const status: WorkspaceSyncStatusV1 = {
  relationshipId: 'r1', controllerMachineId: 'm1', state: 'watching', alphaPath: '/a', betaPath: '/b', mode: 'keep_synced',
  endpointStates: {
    alpha: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 },
    beta: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 },
  },
  conflictCount: 0, lastCycleObservedAtMs: null,
};

function ownedLocalAgent(stream = new PassThrough(), stop = vi.fn(async () => undefined)) {
  return { stream, stop };
}

function fixtureWorkspaceRef(id: string) {
  return {
    machineId: id === 'b' || /^b\d+$/u.test(id) || id.endsWith('-b') ? 'm2' : 'm1',
    rootPath: `/${id}`,
  };
}

describe('WorkspaceSyncController', () => {
  it.each(['keep_synced', 'keep_both_in_sync'] as const)('routes %s native endpoints through their admitted broker without host root access', async mode => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-native-'));
    const sourceRoot = join(fixture, 'source');
    await mkdir(sourceRoot);
    const native = { id: 'b', v: 2 as const, kind: 'managed' as const, serverId: 'home', managedId: 'guest',
      controller: { machineId: 'm1', installationId: 'installation' }, rootPath: '/guest-only/repo', createdAtMs: 1 };
    const current = { ...definition, mode };
    let nativeSession: MutagenSessionSummaryV1 = {
      identifier: 'native-r1', name: 'r1', labels: {},
      alpha: { protocol: 'external', host: deriveWorkspaceSyncEndpointId('r1', 'alpha'), path: '', state: status.endpointStates.alpha },
      beta: { protocol: 'external', host: deriveWorkspaceSyncEndpointId('r1', 'beta'), path: '', state: status.endpointStates.beta },
      mode: mode === 'keep_synced' ? 'one-way-safe' : 'two-way-safe', paused: false, status: 'watching', successfulCycles: 1, conflictCount: 0,
    };
    const stream = new PassThrough();
    const hostRoots: string[] = [];
    const resolveWorkspaceRef = (id: string) => id === 'a' ? { machineId: 'm1', serverId: 'home', rootPath: sourceRoot } : native;
    const openManagedWorkspaceAgentStream = vi.fn(async () => ownedLocalAgent(stream));
    const preview = { status: 'missing' as const };
    const readFileAtTarget = vi.fn(async () => preview);
    const commands: MutagenControlCommandV1[] = [];
    const admitRelationshipTransfer = vi.fn(async () => undefined);
    let brokerStream: unknown;
    const controller: WorkspaceSyncController = new WorkspaceSyncController({
      adapter: createWorkspaceSyncMutagenAdapter({ resolveWorkspaceRef, send: async command => {
        commands.push(command);
        if (command.t === 'list') return { sessions: [], nextCursor: null };
        if (command.t === 'terminate') return null;
        if (command.t === 'create') {
          brokerStream = await controller.openExternalStream({ endpointId: deriveWorkspaceSyncEndpointId('r1', 'beta') });
          nativeSession = { ...nativeSession, labels: command.session.labels };
          return nativeSession;
        }
        return nativeSession;
      } }),
      lifecycle: { start: async () => undefined, stop: async () => undefined }, localMachineId: 'm1',
      localServerId: 'home', resolveWorkspaceRef,
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      resolvePrivateWorkspaceRoot: async root => { hostRoots.push(root); return root; },
      prepareRelationshipTarget: async () => undefined,
      openManagedWorkspaceAgentStream, readFileAtTarget, admitRelationshipTransfer,
    });
    try {
      await controller.ensure(current);
      expect(commands.some(command => command.t === 'create')).toBe(true);
      expect(brokerStream).toBe(stream);
      expect(openManagedWorkspaceAgentStream).toHaveBeenCalledWith({ operationId: 'r1', role: 'beta', workspaceRefId: 'b', canonicalRoot: native.rootPath }, native, expect.any(Promise));
      expect(admitRelationshipTransfer).toHaveBeenCalledOnce();
      await controller.readFile({ relationshipId: 'r1', side: 'beta', path: 'file.txt', maxBytes: 100 });
      expect(readFileAtTarget).toHaveBeenCalledWith(expect.objectContaining({ targetMachineId: 'm1', targetWorkspaceRefId: 'b' }));
      expect(await controller.resolveLocalResolutionEndpoint('r1', 'b')).toBeNull();
      const inventory = await controller.listRelationships({ workspaceRefId: 'b' });
      expect(inventory.membership).toEqual({ workspaceRefId: 'b', found: true });
      expect(inventory.sets).toEqual([{ hubWorkspaceRefId: 'a', controllerMachineId: 'm1', relationshipIds: ['r1'] }]);
      expect(hostRoots).not.toContain(native.rootPath);
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });
  it('admits each cold or warm transfer once and refuses revoked warm work before native commands', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-transfer-admission-'));
    const sourceRoot = join(fixture, 'source');
    await mkdir(sourceRoot);
    const resolveWorkspaceRef = (id: string) => ({ machineId: id === 'a' ? 'm1' : 'm2', rootPath: id === 'a' ? sourceRoot : '/remote/b' });
    const native: MutagenSessionSummaryV1 = {
      identifier: 'native-r1', name: 'r1', labels: {
        'external.owner': 'happier-workspace-sync', 'external.relationship_id': 'r1',
        'external.endpoint_role': 'alpha|beta', 'external.schema': 'workspace-sync-v1',
        'external.policy_digest': definition.contentPolicy.policyDigest,
        'external.alpha_workspace_ref_id': 'a', 'external.beta_workspace_ref_id': 'b',
        'external.controller_machine_id': 'm1', 'external.operation_kind': 'relationship',
        'external.policy_selection': 'all_files',
      },
      alpha: { protocol: 'external', host: deriveWorkspaceSyncEndpointId('r1', 'alpha'), path: '', state: status.endpointStates.alpha },
      beta: { protocol: 'external', host: deriveWorkspaceSyncEndpointId('r1', 'beta'), path: '', state: status.endpointStates.beta },
      mode: 'one-way-safe', paused: false, status: 'watching', successfulCycles: 1, conflictCount: 0,
    };
    let current = true;
    let admissions = 0;
    const commands: string[] = [];
    const controller = new WorkspaceSyncController({
      adapter: createWorkspaceSyncMutagenAdapter({ resolveWorkspaceRef, send: async command => {
        // The native broker is the process boundary; controller and adapter stay real.
        commands.push(command.t);
        if (command.t === 'list') return { sessions: [native], nextCursor: null };
        if (command.t === 'terminate') return null;
        return native;
      } }),
      lifecycle: { start: async () => undefined, stop: async () => undefined },
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localMachineId: 'm1', resolveWorkspaceRef, resolveRelationshipDefinition: () => definition,
      admitRelationshipTransfer: async () => {
        admissions += 1;
        if (!current) throw Object.assign(new Error('Requester access was withdrawn'), { code: 'project_requester_authority_unavailable' });
      },
    });
    try {
      const manager = new RpcHandlerManager({ scopePrefix: 'm1', encryptionMode: 'plain', logger: () => {} });
      const unused = async (): Promise<never> => { throw new Error('Unexpected unrelated RPC'); };
      registerMachineWorkspaceSyncRpcHandlers({ rpcHandlerManager: manager, service: {
        controller, relationshipOwner: { setEnabled: unused, stop: unused, create: unused },
        prepareBetween: unused, readFileAtTarget: unused, observeEntryAtTarget: unused,
        preflightHandoffTargetReplacement: unused, prepareBootstrapAtTarget: unused,
        releaseBootstrapAtTarget: unused, inspectRetiredState: unused,
      } });
      const flush = () => manager.handleRequest({ method: `m1:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_FLUSH}`, params: { relationshipId: 'r1' } });
      const reply = await flush();
      assertWorkspaceSyncRpcSuccess(reply);
      expect(WorkspaceSyncStatusV1Schema.parse((reply as { status: unknown }).status)).toMatchObject({ relationshipId: 'r1', state: 'watching' });
      expect(admissions).toBe(1);
      await controller.flush('r1');
      expect(admissions).toBe(2);
      current = false;
      const before = commands.length;
      const refusal = await flush();
      expect(refusal).toMatchObject({ errorCode: 'project_requester_authority_unavailable', failureCause: expect.any(Object) });
      expect(() => assertWorkspaceSyncRpcSuccess(refusal)).toThrow(expect.objectContaining({ rpcErrorCode: 'project_requester_authority_unavailable' }));
      await expect(controller.flush('r1')).rejects.toMatchObject({ code: 'project_requester_authority_unavailable' });
      expect(commands).toHaveLength(before);
      await expect(controller.resume('r1')).rejects.toMatchObject({ code: 'project_requester_authority_unavailable' });
      expect(commands).toHaveLength(before);
      expect(admissions).toBe(5);
    } finally { await controller.shutdown(); await rm(fixture, { recursive: true, force: true }); }
  });
  it.each([
    RPC_METHODS.DAEMON_WORKSPACE_SYNC_FLUSH,
    RPC_METHODS.DAEMON_WORKSPACE_SYNC_RESUME,
  ])('preserves the folder refusal on the first %s with an online target and a replaced root', async method => {
    const fixture = await mkdtemp(join(tmpdir(), 'sync-target-root-'));
    const sourceRoot = join(fixture, 'source');
    const targetRoot = join(fixture, 'target');
    await Promise.all([mkdir(sourceRoot), mkdir(targetRoot)]);
    const relationship = { ...definition, mode: 'keep_both_in_sync' as const };
    const snapshot: ActiveProjectAccountRowsSnapshot = {
      source: 'network', graphRevision: 1, loadedAtMs: 1, organizations: [], rows: [], scopeKey: 'owner',
      workspaceRefs: [
        { id: 'a', serverId: 'home', machineId: 'm1', rootPath: sourceRoot, createdAtMs: 1 },
        { id: 'b', serverId: 'home', machineId: 'm2', rootPath: targetRoot, createdAtMs: 1 },
      ],
      relationships: [relationship],
    };
    const resolveWorkspaceRef = (id: string) => resolveWorkspaceRefById(snapshot.workspaceRefs, id, 'home');
    const target = createWorkspaceSyncTargetAuthority({
      localServerId: 'home', localMachineId: 'm2',
      getProjectSnapshot: () => snapshot,
      callMachineRpc: async () => { throw new Error('Unexpected machine RPC'); },
      bootstrap: {
        materializationDirectory: join(fixture, 'materializations'),
        rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'target-locks') }),
      },
    });
    const targetRequest = {
      v: 1 as const, bootstrapOperationId: relationship.relationshipId,
      owner: { kind: 'relationship' as const, relationshipId: relationship.relationshipId },
      targetWorkspaceRefId: 'b', targetMachineId: 'm2', endpointRole: 'beta' as const,
      policyDigest: relationship.contentPolicy.policyDigest, createIfMissing: true, seedRequestKey: 'a'.repeat(64),
    };
    const cap = '1'.repeat(64);
    const ingressRefusals: string[] = [];
    // The carrier closes its local stream when target admission refuses. The
    // target authority and the controller's broker on either side stay real.
    const carrier = createServer(socket => {
      socket.once('data', () => {
        void target.authorizeWorkspaceSyncMachineAgent({ operationId: relationship.relationshipId,
          sourceMachineId: 'm1', targetMachineId: 'm2' }).then(
          () => socket.end(),
          (error: unknown) => {
            if (error && typeof error === 'object' && 'code' in error) ingressRefusals.push(String(error.code));
            socket.resetAndDestroy();
          },
        );
      });
    });
    carrier.listen(0, '127.0.0.1');
    await once(carrier, 'listening');
    const address = carrier.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture carrier port');

    const socketPath = join(fixture, 'broker.sock');
    const launchSecret = Buffer.alloc(32, 1);
    const broker = await listenWorkspaceSyncBroker({ socketPath, launchSecret,
      openExternalStream: request => controller.openExternalStream(request) });
    const client = new WorkspaceSyncBrokerClient({ endpointPath: socketPath, brokerInstanceId: broker.brokerInstanceId,
      launchNonce: broker.launchNonce, launchSecret, sidecarPid: process.pid });
    let native: MutagenSessionSummaryV1 | null = null;
    client.onCommand(async command => {
      if (command.t === 'list') return { sessions: native ? [native] : [], nextCursor: null };
      if (command.t === 'create') {
        native = {
          identifier: 'native-r1', name: 'r1', labels: command.session.labels, mode: 'two-way-safe',
          alpha: { protocol: 'external', host: new URL(command.session.alpha).hostname, path: '', state: status.endpointStates.alpha },
          beta: { protocol: 'external', host: new URL(command.session.beta).hostname, path: '', state: status.endpointStates.beta },
          paused: false, status: 'watching', successfulCycles: 1, conflictCount: 0,
        };
        return native;
      }
      if (command.t === 'get') return native;
      if (command.t === 'flush' || command.t === 'resume') {
        // Native SendResult uses the same error frame whether stream setup
        // fails or a refusal ends the stream after attachment.
        try {
          const ingress = await client.openStream(deriveWorkspaceSyncEndpointId(relationship.relationshipId, 'beta'));
          await ingress.done;
        } catch {
          // The broker already owns the stream failure.
        }
        throw new BrokerProtocolError('engine_unavailable', 'Native command finished after a refused carrier');
      }
      throw new Error(`Unexpected native command: ${command.t}`);
    });
    const controller: WorkspaceSyncController = new WorkspaceSyncController({
      adapter: createWorkspaceSyncMutagenAdapter({ resolveWorkspaceRef,
        send: (command, signal, operationId) => broker.command(command, { signal, operationId }) }),
      lifecycle: lifecycle(), localServerId: 'home', localMachineId: 'm1', resolveWorkspaceRef,
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'source-locks') }),
      prepareRelationshipTarget: async () => {
        if (!carrier.listening) throw new BrokerProtocolError('peer_unavailable', 'Destination RPC is offline');
        await target.prepareBootstrapAtTarget(targetRequest);
      },
      openMachineCarrierTunnel: async () => ({
        localPort: address.port, localCapability: cap, observedPath: 'direct', close: async () => undefined,
      }),
    });
    try {
      await client.connectControl();
      await target.prepareBootstrapAtTarget({ ...targetRequest, transientRelationship: relationship, targetBootstrap: 'use_existing' });
      await target.releaseBootstrapAtTarget({ v: 1, bootstrapOperationId: relationship.relationshipId,
        targetWorkspaceRefId: 'b', targetMachineId: 'm2', reason: 'relationship_committed' });
      await controller.ensure(relationship);
      await rename(targetRoot, join(fixture, 'original-target'));
      await writeFile(targetRoot, 'replacement file');

      const manager = new RpcHandlerManager({ scopePrefix: 'm1', encryptionMode: 'plain', logger: () => {} });
      const unused = async (): Promise<never> => { throw new Error('Unexpected unrelated RPC'); };
      const relationshipOwner = createWorkspaceSyncRelationshipOwner({
        localMachineId: 'm1',
        readProjectSnapshot: async () => snapshot,
        mutateProjectSnapshot: unused, ensureRelationship: unused, flushRelationship: unused,
        resumeRelationship: controller.resume.bind(controller),
        commitRelationshipTarget: unused, terminateRelationshipRuntime: unused, waitForProjectReconciliation: unused,
      });
      registerMachineWorkspaceSyncRpcHandlers({ rpcHandlerManager: manager, service: {
        controller, relationshipOwner,
        prepareBetween: unused, readFileAtTarget: unused, observeEntryAtTarget: unused,
        preflightHandoffTargetReplacement: unused, prepareBootstrapAtTarget: unused,
        releaseBootstrapAtTarget: unused, inspectRetiredState: unused,
      } });
      const retry = () => manager.handleRequest({ method: `m1:${method}`, params: { relationshipId: relationship.relationshipId } });
      const result = await retry();
      expect({ result, ingressRefusals }).toMatchObject({
        result: { errorCode: 'workspace_root_unsafe' },
        ingressRefusals: ['root_changed'],
      });
      await expect(retry()).resolves.toMatchObject({ errorCode: 'workspace_root_unsafe' });
      await expect(readFile(targetRoot, 'utf8')).resolves.toBe('replacement file');
      await new Promise<void>((resolve, reject) => carrier.close(error => error ? reject(error) : resolve()));
      await expect(retry()).resolves.toMatchObject({ errorCode: 'peer_unavailable' });
    } finally {
      await controller.shutdown();
      await client.close();
      await broker.close();
      if (carrier.listening) await new Promise<void>((resolve, reject) => carrier.close(error => error ? reject(error) : resolve()));
      await target.releaseAllRetainedBootstraps();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('resolves each admitted endpoint fact once before staging a reviewed effect', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-resolution-facts-'));
    const sourceRoot = join(fixture, 'source');
    await mkdir(sourceRoot);
    await writeFile(join(sourceRoot, 'value.bin'), 'source');
    const snapshot = parseProjectAccountSnapshotV1({ workspaceRefs: [
      { id: 'a', serverId: 'home', machineId: 'm1', rootPath: sourceRoot, createdAtMs: 1 },
      { id: 'b', serverId: 'home', machineId: 'm2', rootPath: '/remote/b', createdAtMs: 1 },
    ], relationships: [definition] });
    let reads: string[] | undefined;
    let stagedReads: readonly string[] = [];
    const authorizations: string[] = [];
    const authorize = createWorkspaceSyncConflictResolutionAuthorizer();
    const resolveWorkspaceRef = (id: string) => {
      reads?.push(id);
      return resolveWorkspaceRefById(snapshot.workspaceRefs, id, 'home');
    };
    let native: MutagenSessionSummaryV1 = {
      identifier: 'native-r1', name: 'r1', labels: {
        'external.owner': 'happier-workspace-sync', 'external.relationship_id': 'r1',
        'external.endpoint_role': 'alpha|beta', 'external.schema': 'workspace-sync-v1',
        'external.policy_digest': definition.contentPolicy.policyDigest,
        'external.alpha_workspace_ref_id': 'a', 'external.beta_workspace_ref_id': 'b',
        'external.controller_machine_id': 'm1', 'external.operation_kind': 'relationship',
        'external.policy_selection': 'all_files',
      },
      alpha: { protocol: 'external', host: deriveWorkspaceSyncEndpointId('r1', 'alpha'), path: '', state: status.endpointStates.alpha },
      beta: { protocol: 'external', host: deriveWorkspaceSyncEndpointId('r1', 'beta'), path: '', state: status.endpointStates.beta },
      mode: 'one-way-safe', paused: false, status: 'watching', successfulCycles: 1, conflictCount: 0,
    };
    const controller = new WorkspaceSyncController({
      adapter: createWorkspaceSyncMutagenAdapter({ resolveWorkspaceRef, send: async command => {
        // Native broker commands are the process boundary; the adapter and
        // canonical row resolver both execute their real admission logic.
        if (command.t === 'list') return { sessions: [native], nextCursor: null };
        if (command.t === 'pause') native = { ...native, paused: true };
        if (command.t === 'resume') native = { ...native, paused: false };
        if (command.t === 'terminate') return null;
        return native;
      } }),
      lifecycle: { start: async () => undefined, stop: async () => undefined },
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localMachineId: 'm1', localServerId: 'home', resolveWorkspaceRef,
      resolveAllRelationshipDefinitions: () => snapshot.relationships,
      // Remote endpoint transport boundaries; admission and topology stay real.
      stageConflictResolutionAtTarget: async () => { stagedReads = reads ?? []; reads = undefined; },
      applyStagedConflictResolutionAtTarget: async () => ({ status: 'installed' }),
      assertConflictResolutionAuthorized: async (receipt, input) => {
        await authorize(receipt, input);
        authorizations.push(receipt);
      },
    });
    try {
      await controller.ensure(definition);
      reads = [];
      await expect(controller.resolveConflict({
        controllerMachineId: 'm1', hubWorkspaceRefId: 'a', path: 'value.bin',
        source: { workspaceRefId: 'a', expected: { kind: 'file', digest: createHash('sha1').update('source').digest('hex'), executable: false, size: 6 } },
        targets: [{ workspaceRefId: 'b', expected: { kind: 'missing' } }],
        relationshipIds: ['r1'], strategy: 'use_source',
      }, undefined, 'admitted-facts')).resolves.toMatchObject({ endpoints: [{ workspaceRefId: 'b', status: 'applied' }] });
      expect(new Set(stagedReads)).toEqual(new Set(['a', 'b']));
      expect(stagedReads).toEqual([...new Set(stagedReads)]);
      expect(authorizations).toEqual(['admitted-facts']);
    } finally { await controller.shutdown(); await rm(fixture, { recursive: true, force: true }); }
  });

  it.each([
    'setup', 'stage-and-cleanup', 'applied-and-cleanup', 'applied-and-capture-cleanup', 'stage-and-capture-cleanup',
  ] as const)('settles registered conflict Apply when %s fails', async failure => {
    const captureCleanupFails = failure === 'applied-and-capture-cleanup' || failure === 'stage-and-capture-cleanup';
    const applySucceeds = failure === 'applied-and-cleanup' || failure === 'applied-and-capture-cleanup';
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-apply-stage-'));
    const sourceRoot = join(fixture, 'source');
    const targetRoot = join(fixture, 'target');
    const materialDirectory = join(fixture, 'resolution');
    const path = 'value.bin';
    const targetPath = join(targetRoot, path);
    await Promise.all([mkdir(sourceRoot), mkdir(targetRoot)]);
    await Promise.all([writeFile(join(sourceRoot, path), 'source'), writeFile(targetPath, 'target')]);
    const snapshot: ActiveProjectAccountRowsSnapshot = {
      ...parseProjectAccountSnapshotV1({ workspaceRefs: [
        { id: 'a', serverId: 'home', machineId: 'm1', rootPath: sourceRoot, createdAtMs: 1 },
        { id: 'b', serverId: 'home', machineId: 'm1', rootPath: targetRoot, createdAtMs: 1 },
      ], relationships: [definition] }),
      source: 'network', accountMode: 'plain', graphRevision: 1, loadedAtMs: 1, organizations: [], rows: [], scopeKey: 'account-1',
    };
    const resolveWorkspaceRef = (id: string) => resolveWorkspaceRefById(snapshot.workspaceRefs, id, 'home');
    const authorize = createWorkspaceSyncConflictResolutionAuthorizer();
    const unused = async (): Promise<never> => { throw new Error('Unexpected unrelated RPC'); };
    const authority: ReturnType<typeof createWorkspaceSyncTargetAuthority> = createWorkspaceSyncTargetAuthority({
      localServerId: 'home', localMachineId: 'm1', getProjectSnapshot: () => snapshot,
      callMachineRpc: unused,
      resolutionMaterialDirectory: materialDirectory,
      resolveLocalResolutionEndpoint: async (relationshipId, ref) => controller.resolveLocalResolutionEndpoint(relationshipId, ref),
      assertConflictResolutionAuthorized: authorize,
      requestResolutionExport: async ({ signal: _signal, ...request }) => {
        if (failure === 'stage-and-cleanup') {
          throw Object.assign(new Error('Source Machine is offline'), { code: 'peer_unavailable' });
        }
        const exported = await authority.prepareConflictResolutionExport(request);
        return {
          requestPayload: async ({ transferId, destinationPath }) => {
            if (failure === 'stage-and-capture-cleanup') {
              throw Object.assign(new Error('Source Machine is offline'), { code: 'peer_unavailable' });
            }
            const payload = transferId === request.operationId
              ? exported.payloadSource
              : await exported.onDemandScope.resolvePayloadSourceOnOpen({ transferId, requestBody: {} });
            await writeTransferPayloadSourceToFile({ source: payload, destinationPath });
          },
          release: async () => { await exported.payloadSource.dispose?.(); },
        };
      },
    });
    let native: MutagenSessionSummaryV1 = {
      identifier: 'native-r1', name: 'r1', labels: {},
      alpha: { protocol: 'external', host: deriveWorkspaceSyncEndpointId('r1', 'alpha'), path: '', state: status.endpointStates.alpha },
      beta: { protocol: 'external', host: deriveWorkspaceSyncEndpointId('r1', 'beta'), path: '', state: status.endpointStates.beta },
      mode: 'one-way-safe', paused: false, status: 'watching', successfulCycles: 1, conflictCount: 0,
    };
    const controller: WorkspaceSyncController = new WorkspaceSyncController({
      // The Mutagen process and transfer carrier are the system boundaries.
      adapter: createWorkspaceSyncMutagenAdapter({ resolveWorkspaceRef, send: async command => {
        if (command.t === 'list') return { sessions: [], nextCursor: null };
        if (command.t === 'terminate') return null;
        if (command.t === 'create') native = { ...native, labels: command.session.labels };
        if (command.t === 'pause') native = { ...native, paused: true };
        if (command.t === 'resume') native = { ...native, paused: false };
        return native;
      } }),
      lifecycle: lifecycle(), localMachineId: 'm1', localServerId: 'home', resolveWorkspaceRef,
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      resolveAllRelationshipDefinitions: () => snapshot.relationships,
      assertConflictResolutionAuthorized: authorize,
      stageConflictResolutionAtTarget: authority.stageConflictResolutionAtTarget,
      applyStagedConflictResolutionAtTarget: authority.applyStagedConflictResolutionAtTarget,
      releaseConflictResolutionCaptureAtSource: authority.releaseConflictResolutionCaptureAtSource,
    });
    const manager = new RpcHandlerManager({ scopePrefix: 'm1', encryptionMode: 'plain', logger: () => {} });
    registerMachineWorkspaceSyncRpcHandlers({ rpcHandlerManager: manager, service: {
      controller, assertConflictResolutionAuthorized: authorize,
      relationshipOwner: { setEnabled: unused, stop: unused, create: unused },
      prepareBetween: unused, readFileAtTarget: unused, observeEntryAtTarget: unused,
      preflightHandoffTargetReplacement: unused, prepareBootstrapAtTarget: unused,
      releaseBootstrapAtTarget: unused, inspectRetiredState: unused,
    } });
    const expected = (bytes: string) => ({
      kind: 'file' as const, digest: createHash('sha1').update(bytes).digest('hex'), executable: false, size: bytes.length,
    });
    const actionInput = {
      controllerMachineId: 'm1', hubWorkspaceRefId: 'a', path,
      source: { workspaceRefId: 'a', expected: expected('source') },
      targets: [{ workspaceRefId: 'b', expected: expected('target') }],
      relationshipIds: ['r1'], strategy: 'use_source' as const,
    };
    const warn = vi.spyOn(logger, 'warnLocalFile');
    const remove = fileSystem.rm;
    const removeStage = vi.spyOn(fileSystem, 'rm').mockImplementation(async (file, options) => {
      const failingDirectoryPrefix = captureCleanupFails ? 'capture-' : 'stage-';
      if (failure !== 'setup' && String(file).startsWith(join(materialDirectory, failingDirectoryPrefix))) {
        throw Object.assign(new Error('Resolution material directory is busy'), { code: 'EBUSY' });
      }
      await remove(file, options);
    });
    try {
      await controller.ensure(definition);
      if (failure === 'setup') await writeFile(materialDirectory, 'blocks creation of the material directory');
      const reply = await manager.handleRequest({
        method: `m1:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE}`,
        params: { actionReceiptId: 'approved-stage', actionInput },
      });
      const endpoint = failure === 'setup'
        ? { status: 'failed', errorCode: 'conflict_stage_prepare_failed' }
        : { status: applySucceeds ? 'applied' : 'offline' };
      await expect(readFile(targetPath, 'utf8')).resolves.toBe(applySucceeds ? 'source' : 'target');
      expect(reply).toMatchObject({ endpoints: [{ workspaceRefId: 'b', ...endpoint }] });
      if (failure !== 'setup') {
        expect(warn).toHaveBeenCalledWith('[Workspace Sync] Conflict material cleanup failed', expect.objectContaining({
          operationId: captureCleanupFails ? 'approved-stage' : expect.any(String),
          resource: captureCleanupFails ? 'capture' : 'stage',
          failureCause: expect.objectContaining({ errorCode: 'EBUSY' }),
        }));
      }
    } finally {
      removeStage.mockRestore();
      warn.mockRestore();
      await controller.shutdown();
      await authority.releaseAllRetainedBootstraps();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it.each([false, true])('flushes its exact admitted definition and endpoints (warm=%s)', async warm => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-admitted-flush-'));
    const sourceRoot = join(fixture, 'source');
    await mkdir(sourceRoot);
    const controller = new WorkspaceSyncController({ adapter: completeAdapter(), lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }), localMachineId: 'm1', localServerId: 'home',
      resolveWorkspaceRef: id => ({ serverId: 'home', machineId: id === 'a' ? 'm1' : 'm2', rootPath: id === 'a' ? sourceRoot : '/b' }),
      resolveRelationshipDefinition: () => definition });
    try {
      if (warm) await controller.ensure(definition);
      await expect(controller.flush('r1', undefined, { relationship: definition, workspaceRefs: [
        { id: 'a', serverId: 'home', machineId: 'm1', rootPath: sourceRoot, createdAtMs: 0 },
        { id: 'b', serverId: 'home', machineId: 'm2', rootPath: '/b', createdAtMs: 0 },
      ] })).resolves.toEqual(status);
    } finally { await controller.shutdown(); await rm(fixture, { recursive: true, force: true }); }
  });

  it('skips redundant ensureWithinQueue on warm flush of an unchanged healthy relationship, while still ensuring changed or paused relationships', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-warm-flush-skip-'));
    const sourceRoot = join(fixture, 'source');
    await mkdir(sourceRoot);
    const ensureSpy = vi.fn(async () => status);
    const flushSpy = vi.fn(async () => status);
    const pauseSpy = vi.fn(async () => ({ ...status, state: 'paused' as const }));
    const prepareTargetSpy = vi.fn(async () => undefined);
    const recoverSpy = vi.fn(async () => ({ status: 'settled' as const }));
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({ ensure: ensureSpy, flush: flushSpy, pause: pauseSpy }),
      lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localMachineId: 'm1',
      localServerId: 'home',
      resolveWorkspaceRef: id => ({ serverId: 'home', machineId: id === 'a' ? 'm1' : 'm2', rootPath: id === 'a' ? sourceRoot : '/b' }),
      resolveRelationshipDefinition: () => definition,
      prepareRelationshipTarget: prepareTargetSpy,
      recoverConflictResolutionAtTarget: recoverSpy,
    });
    const expected = {
      relationship: definition,
      workspaceRefs: [
        { id: 'a', serverId: 'home', machineId: 'm1', rootPath: sourceRoot, createdAtMs: 0 },
        { id: 'b', serverId: 'home', machineId: 'm2', rootPath: '/b', createdAtMs: 0 },
      ],
    };
    try {
      await controller.ensure(definition);
      expect(ensureSpy).toHaveBeenCalledTimes(1);
      expect(prepareTargetSpy).toHaveBeenCalledTimes(1);
      recoverSpy.mockClear();

      // Warm flush on an unchanged healthy relationship skips ensureWithinQueue completely.
      await expect(controller.flush('r1', undefined, expected)).resolves.toEqual(status);
      expect(ensureSpy).toHaveBeenCalledTimes(1);
      expect(prepareTargetSpy).toHaveBeenCalledTimes(1);
      expect(flushSpy).toHaveBeenCalledTimes(1);
      // Only one recovery pass (alpha + beta = 2 calls), never doubled.
      expect(recoverSpy).toHaveBeenCalledTimes(2);

      // Changed definition still goes through ensureWithinQueue and fails closed with conflict.
      const changed = { ...definition, mode: 'mirror_exactly' as const };
      await expect(controller.flush('r1', undefined, { ...expected, relationship: changed }))
        .rejects.toMatchObject({ code: 'relationship_definition_conflict' });

      // Paused relationship is not healthy-watching, so flush runs ensureWithinQueue again.
      await controller.pause('r1');
      recoverSpy.mockClear();
      await expect(controller.flush('r1', undefined, expected)).resolves.toEqual(status);
      expect(ensureSpy).toHaveBeenCalledTimes(2);
      expect(prepareTargetSpy).toHaveBeenCalledTimes(2);
      expect(flushSpy).toHaveBeenCalledTimes(2);
      // Recovery runs once inside ensureWithinQueue (alpha + beta = 2 calls), not repeated after ensure.
      expect(recoverSpy).toHaveBeenCalledTimes(2);

      // Changed endpoint rootPath or machineId in expected.workspaceRefs must NOT skip ensureWithinQueue.
      await expect(controller.flush('r1', undefined, {
        ...expected,
        workspaceRefs: [
          expected.workspaceRefs[0]!,
          { ...expected.workspaceRefs[1]!, rootPath: '/b-changed' },
        ],
      })).resolves.toEqual(status);
      expect(ensureSpy).toHaveBeenCalledTimes(3);
      expect(prepareTargetSpy).toHaveBeenCalledTimes(3);

      // Restore original endpoint and verify transient definitions & status.errorCode also do NOT skip ensureWithinQueue.
      await expect(controller.flush('r1', undefined, expected)).resolves.toEqual(status);
      expect(ensureSpy).toHaveBeenCalledTimes(4);
      await controller.ensure(definition, undefined, { transient: true, targetBootstrap: 'use_existing' });
      expect(ensureSpy).toHaveBeenCalledTimes(5);
      await expect(controller.flush('r1', undefined, expected)).resolves.toEqual(status);
      expect(ensureSpy).toHaveBeenCalledTimes(6);

      // Promote back to non-transient, then publish a watching status with errorCode set.
      ensureSpy.mockResolvedValueOnce({ ...status, errorCode: 'partial_sync_warning' });
      await controller.ensure(definition);
      expect(ensureSpy).toHaveBeenCalledTimes(7);
      await expect(controller.flush('r1', undefined, expected)).resolves.toEqual(status);
      expect(ensureSpy).toHaveBeenCalledTimes(8);
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('skips recoverConflictResolutionForRelationship on healthy warm one-way worker_clean_copy flushes while keeping recovery for conflicted or paused relationships', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-oneway-recovery-skip-'));
    const sourceRoot = join(fixture, 'source');
    await mkdir(sourceRoot);
    const workerCopyDef = {
      ...definition,
      mode: 'keep_synced' as const,
      provenance: { kind: 'worker_clean_copy' as const, sourceWorkspaceRefId: 'a', targetWorkspaceRefId: 'b' },
    };
    let observedStatus: typeof status = { ...status, mode: 'keep_synced', conflictCount: 0 };
    const ensureSpy = vi.fn(async () => observedStatus);
    const flushSpy = vi.fn(async () => observedStatus);
    const pauseSpy = vi.fn(async () => ({ ...observedStatus, state: 'paused' as const }));
    const recoverSpy = vi.fn(async () => ({ status: 'settled' as const }));
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({ ensure: ensureSpy, flush: flushSpy, pause: pauseSpy }),
      lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localMachineId: 'm1',
      localServerId: 'home',
      resolveWorkspaceRef: id => ({ serverId: 'home', machineId: id === 'a' ? 'm1' : 'm2', rootPath: id === 'a' ? sourceRoot : '/b' }),
      resolveRelationshipDefinition: () => workerCopyDef,
      prepareRelationshipTarget: async () => undefined,
      recoverConflictResolutionAtTarget: recoverSpy,
    });
    const expected = {
      relationship: workerCopyDef,
      workspaceRefs: [
        { id: 'a', serverId: 'home', machineId: 'm1', rootPath: sourceRoot, createdAtMs: 0 },
        { id: 'b', serverId: 'home', machineId: 'm2', rootPath: '/b', createdAtMs: 0 },
      ],
    };
    try {
      await controller.ensure(workerCopyDef);
      expect(recoverSpy).toHaveBeenCalledTimes(2);
      recoverSpy.mockClear();

      // Warm healthy one-way worker_clean_copy flush with conflictCount === 0 keeps local alpha recovery (0 remote RPCs)
      // and skips only remote beta recovery.
      await expect(controller.flush('r1', undefined, expected)).resolves.toEqual(observedStatus);
      expect(flushSpy).toHaveBeenCalledTimes(1);
      expect(recoverSpy).toHaveBeenCalledTimes(1);
      expect(recoverSpy).toHaveBeenCalledWith(expect.objectContaining({
        relationshipId: 'r1',
        targetMachineId: 'm1',
        targetWorkspaceRefId: 'a',
      }));

      // Paused worker_clean_copy relationship is not healthy-warm -> runs recovery on both alpha and beta.
      recoverSpy.mockClear();
      await controller.pause('r1');
      await expect(controller.flush('r1', undefined, expected)).resolves.toEqual(observedStatus);
      expect(recoverSpy).toHaveBeenCalledTimes(2);

      // Conflicted worker_clean_copy relationship (conflictCount > 0) -> runs recovery again.
      recoverSpy.mockClear();
      observedStatus = { ...status, mode: 'keep_synced', conflictCount: 1 };
      await controller.ensure(workerCopyDef);
      recoverSpy.mockClear();
      await expect(controller.flush('r1', undefined, expected)).resolves.toEqual(observedStatus);
      expect(recoverSpy).toHaveBeenCalledTimes(2);
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it.each([
    { warm: false, change: 'definition' }, { warm: false, change: 'endpoint' },
    { warm: true, change: 'definition' }, { warm: true, change: 'endpoint' },
  ] as const)('executes captured endpoints after queued rows change ($change, warm=$warm)', async ({ warm, change }) => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-queued-admitted-flush-'));
    const sourceRoot = join(fixture, 'source');
    await mkdir(sourceRoot);
    let release!: () => void;
    let entered!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const changedDefinition = { ...definition, mode: 'mirror_exactly' as const };
    let selectedDefinition: WorkspaceSyncRelationshipV1 = definition;
    let alphaRoot = sourceRoot;
    const openedRoots: string[] = [];
    const hold = async () => { entered(); await pending; return status; };
    const adapter = completeAdapter({ pause: hold, flush: async () => {
      const stream = await controller.openExternalStream({ endpointId: deriveWorkspaceSyncEndpointId('r1', 'alpha') });
      stream.destroy();
      return status;
    } });
    const prepareTarget = vi.fn(async () => undefined);
    const controller = new WorkspaceSyncController({ adapter, lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localMachineId: 'm1', localServerId: 'home',
      resolveWorkspaceRef: id => id === 'a' ? { serverId: 'home', machineId: 'm1', rootPath: alphaRoot }
        : { serverId: 'home', machineId: 'm2', rootPath: '/b' },
      resolveRelationshipDefinition: () => selectedDefinition, prepareRelationshipTarget: prepareTarget,
      openLocalWorkspaceAgentStream: async input => {
        openedRoots.push(input.canonicalRoot);
        return { stream: new PassThrough(), stop: async () => undefined };
      } });
    const expected = { relationship: definition, workspaceRefs: [
      { id: 'a', serverId: 'home', machineId: 'm1', rootPath: sourceRoot, createdAtMs: 0 },
      { id: 'b', serverId: 'home', machineId: 'm2', rootPath: '/b', createdAtMs: 0 },
    ] };
    try {
      if (warm) await controller.ensure(definition);
      const preceding = controller.pause('r1');
      await started;
      const flushing = controller.flush('r1', undefined, expected);
      const completed = expect(flushing).resolves.toEqual(status);
      if (change === 'definition') selectedDefinition = changedDefinition;
      else alphaRoot = join(fixture, 'substituted');
      release();
      await preceding;
      await completed;
      expect(openedRoots).toEqual([await realpath(sourceRoot)]);
    } finally { release(); await controller.shutdown(); await rm(fixture, { recursive: true, force: true }); }
  });

  it('projects accepted Sync preparation and queued flush, settling a clean watcher without material custody', async () => {
    let startPreparation!: () => void;
    let finishPreparation!: () => void;
    let startFlush!: () => void;
    const preparationStarted = new Promise<void>(resolve => { startPreparation = resolve; });
    const preparation = new Promise<void>(resolve => { finishPreparation = resolve; });
    const flushStarted = new Promise<void>(resolve => { startFlush = resolve; });
    let release!: () => void;
    const completion = new Promise<void>(resolve => { release = resolve; });
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({
        ensure: async () => { startPreparation(); await preparation; return status; },
        flush: async () => { startFlush(); await completion; return status; },
      }),
      lifecycle: lifecycle(), rootOwnershipManager: rootOwnership(), localMachineId: 'm1',
      resolveWorkspaceRef: fixtureWorkspaceRef, resolveAllRelationshipDefinitions: () => [definition],
    });
    const edges: unknown[] = [];
    const unsubscribe = controller.activity.subscribe(() => edges.push(true));
    try {
      const preparing = controller.ensure(definition);
      await preparationStarted;
      expect(await controller.activity.read()).toMatchObject({ coverage: 'complete', items: expect.arrayContaining([
        expect.objectContaining({ category: 'sync', state: 'active' }),
      ]) });
      finishPreparation();
      await preparing;
      expect(await controller.activity.read()).toMatchObject({ coverage: 'complete', items: [
        { category: 'sync', ownerRef: 'r1', state: 'settled' },
      ] });
      const flushing = controller.flush('r1');
      await flushStarted;
      expect(await controller.activity.read()).toMatchObject({ items: [
        { category: 'sync', ownerRef: 'r1', state: 'active' },
      ] });
      release();
      await flushing;
      expect(await controller.activity.read()).toMatchObject({ items: [
        { category: 'sync', ownerRef: 'r1', state: 'settled' },
      ] });
      expect(edges.length).toBeGreaterThan(0);
      const edgesBeforeShutdown = edges.length;
      await controller.shutdown();
      expect(await controller.activity.read()).toMatchObject({ coverage: 'unknown' });
      expect(edges.length).toBeGreaterThan(edgesBeforeShutdown);
    } finally { finishPreparation(); release(); unsubscribe(); await controller.shutdown(); }
  });

  it('cannot prove Sync inactivity without its current relationship scope', async () => {
    const controller = new WorkspaceSyncController({ adapter: completeAdapter(), lifecycle: lifecycle(),
      rootOwnershipManager: rootOwnership(), localMachineId: 'm1', resolveWorkspaceRef: fixtureWorkspaceRef });
    try { expect(await controller.activity.read()).toEqual({ items: [], coverage: 'unknown' }); }
    finally { await controller.shutdown(); }
  });
  it.each(['machine', 'managed'] as const)('preserves the reviewed hub alternative before installing a selected %s spoke file', async endpointKind => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-resolution-keep-both-'));
    const hubRoot = join(fixture, 'hub');
    await mkdir(hubRoot);
    await writeFile(join(hubRoot, 'value.bin'), 'original');
    const original = { kind: 'file' as const, digest: createHash('sha1').update('original').digest('hex'), executable: false, size: 8 };
    const chosen = { kind: 'file' as const, digest: createHash('sha1').update('selected').digest('hex'), executable: false, size: 8 };
    const asidePath = deriveWorkspaceSyncConflictAsidePaths('value.bin', original)[0];
    const events: string[] = [];
    const releasedCaptures: string[] = [];
    const published: WorkspaceSyncStatusV1[] = [];
    let nativeSession: MutagenSessionSummaryV1 = {
      identifier: 'native-r1', name: 'r1',
      labels: {
        'external.owner': 'happier-workspace-sync', 'external.relationship_id': 'r1',
        'external.endpoint_role': 'alpha|beta', 'external.schema': 'workspace-sync-v1',
        'external.policy_digest': definition.contentPolicy.policyDigest,
        'external.alpha_workspace_ref_id': 'a', 'external.beta_workspace_ref_id': 'b',
        'external.controller_machine_id': 'm1', 'external.operation_kind': 'relationship', 'external.policy_selection': 'all_files',
      },
      alpha: { protocol: 'external', host: deriveWorkspaceSyncEndpointId('r1', 'alpha'), path: '', state: status.endpointStates.alpha },
      beta: { protocol: 'external', host: deriveWorkspaceSyncEndpointId('r1', 'beta'), path: '', state: status.endpointStates.beta },
      mode: 'one-way-safe', paused: false, status: 'watching', successfulCycles: 1, conflictCount: 0,
    };
    const controller = new WorkspaceSyncController({
      adapter: createWorkspaceSyncMutagenAdapter({
        resolveWorkspaceRef: id => ({ machineId: id === 'a' ? 'm1' : 'm2', rootPath: id === 'a' ? hubRoot : '/remote/b' }),
        // Replace only the native-command boundary; projection stays real.
        send: async command => {
          if (command.t === 'list') return { sessions: [nativeSession], nextCursor: null };
          if (command.t === 'get') return nativeSession;
          if (command.t === 'diagnose_selection') return { status: 'included' };
          if (command.t === 'pause') {
            events.push('pause');
            nativeSession = { ...nativeSession, paused: true };
            return nativeSession;
          }
          if (command.t === 'resume' || command.t === 'flush') {
            nativeSession = { ...nativeSession, paused: false };
            return nativeSession;
          }
          throw new Error(`Unexpected native command: ${command.t}`);
        },
      }),
      onStatusPublished: row => published.push(row),
      lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: hubRoot }
        : endpointKind === 'managed'
          ? { id: 'b', serverId: 'home', v: 2, kind: 'managed', managedId: 'guest',
              controller: { machineId: 'm1', installationId: 'install' }, rootPath: '/guest/b', createdAtMs: 1 }
          : { machineId: 'm2', rootPath: '/remote/b' },
      prepareRelationshipTarget: async () => undefined,
      assertConflictResolutionAuthorized: async () => undefined,
      observeEntryAtTarget: async () => chosen,
      stageConflictResolutionAtTarget: async ({ alternativeIndex }) => { events.push(`stage:${alternativeIndex ?? 'selected'}`); },
      releaseConflictResolutionCaptureAtSource: async ({ sourceWorkspaceRefId }) => { releasedCaptures.push(sourceWorkspaceRefId); },
      applyStagedConflictResolutionAtTarget: async ({ alternativeIndex }) => {
        events.push(`apply:${alternativeIndex ?? 'selected'}`);
        return { status: 'installed' };
      },
    });
    try {
      await controller.ensure(definition);
      published.length = 0;
      const result = await controller.resolveConflict({
        controllerMachineId: 'm1', hubWorkspaceRefId: 'a', path: 'value.bin',
        source: { workspaceRefId: 'b', expected: chosen },
        targets: [{ workspaceRefId: 'a', expected: original }],
        relationshipIds: ['r1'], strategy: 'keep_both',
        alternatives: [{
          source: { workspaceRefId: 'a', expected: original },
          destination: { workspaceRefId: 'a', path: asidePath, expected: { kind: 'missing' } },
          consequence: { propagatingToWorkspaceRefIds: ['b'] },
        }],
      }, undefined, 'approval-keep-both');
      expect(result).toEqual({
        endpoints: [{ workspaceRefId: 'a', status: 'applied' }],
        preserved: [{
          alternativeIndex: 0, sourceWorkspaceRefId: 'a', destinationWorkspaceRefId: 'a',
          path: asidePath, propagatingToWorkspaceRefIds: ['b'], outcome: { status: 'preserved' },
        }],
      });
      expect(events).toEqual(['stage:0', 'stage:selected', 'pause', 'apply:0', 'apply:selected']);
      expect(releasedCaptures).toEqual(['a', 'b']);
      expect(published).toContainEqual(expect.objectContaining({ state: 'paused' }));
      expect(published.at(-1)).toMatchObject({ state: 'watching', lastCleanSyncAtMs: expect.any(Number) });
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });
  it('does not install the selected entry when its approved upstream preservation cannot stage', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-resolution-unavailable-aside-'));
    const hubRoot = join(fixture, 'hub');
    await mkdir(hubRoot);
    await writeFile(join(hubRoot, 'value.bin'), 'original');
    const original = { kind: 'file' as const, digest: createHash('sha1').update('original').digest('hex'), executable: false, size: 8 };
    const chosen = { kind: 'file' as const, digest: createHash('sha1').update('selected').digest('hex'), executable: false, size: 8 };
    const asidePath = deriveWorkspaceSyncConflictAsidePaths('value.bin', original)[0];
    const stage = vi.fn(async ({ alternativeIndex }: Readonly<{ alternativeIndex: number | null }>) => {
      if (alternativeIndex === 0) throw Object.assign(new Error('upstream unavailable'), { code: 'peer_unavailable' });
    });
    const apply = vi.fn(async () => ({ status: 'installed' as const }));
    const pause = vi.fn(async () => ({ ...status, state: 'paused' as const }));
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({
        ensure: vi.fn(async () => status), get: vi.fn(async () => status), pause,
        diagnoseSelection: vi.fn(async () => ({ status: 'included' as const })),
      }),
      lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: hubRoot }
        : { machineId: 'm2', rootPath: '/remote/b' },
      prepareRelationshipTarget: async () => undefined,
      assertConflictResolutionAuthorized: async () => undefined,
      observeEntryAtTarget: async () => chosen,
      stageConflictResolutionAtTarget: stage,
      applyStagedConflictResolutionAtTarget: apply,
    });
    try {
      await controller.ensure(definition);
      const result = await controller.resolveConflict({
        controllerMachineId: 'm1', hubWorkspaceRefId: 'a', path: 'value.bin',
        source: { workspaceRefId: 'b', expected: chosen },
        targets: [{ workspaceRefId: 'a', expected: original }],
        relationshipIds: ['r1'], strategy: 'keep_both',
        alternatives: [{
          source: { workspaceRefId: 'a', expected: original },
          destination: { workspaceRefId: 'a', path: asidePath, expected: { kind: 'missing' } },
          consequence: { propagatingToWorkspaceRefIds: ['b'] },
        }],
      }, undefined, 'approval-unavailable-aside');
      expect(result).toMatchObject({
        endpoints: [{ workspaceRefId: 'a', status: 'failed', errorCode: 'preservation_unavailable' }],
        preserved: [{ outcome: { status: 'offline' } }],
      });
      expect(apply).not.toHaveBeenCalled();
      expect(pause).not.toHaveBeenCalled();
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });
  it('preserves on the hub when reviewed propagation becomes unverified after a touching engine pauses', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-resolution-paused-aside-'));
    const hubRoot = join(fixture, 'hub');
    await mkdir(hubRoot);
    await writeFile(join(hubRoot, 'value.bin'), 'original');
    const original = { kind: 'file' as const, digest: createHash('sha1').update('original').digest('hex'), executable: false, size: 8 };
    const chosen = { kind: 'file' as const, digest: createHash('sha1').update('selected').digest('hex'), executable: false, size: 8 };
    const asidePath = deriveWorkspaceSyncConflictAsidePaths('value.bin', original)[0];
    const paused = { ...status, state: 'paused' as const };
    const pause = vi.fn(async () => paused);
    const resume = vi.fn(async () => status);
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({
        ensure: vi.fn(async () => paused), get: vi.fn(async () => paused), pause, resume,
        diagnoseSelection: vi.fn(async () => ({ status: 'unknown' as const, reason: 'endpoint_unavailable' as const })),
      }),
      lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: hubRoot }
        : { machineId: 'm2', rootPath: '/remote/b' },
      prepareRelationshipTarget: async () => undefined,
      assertConflictResolutionAuthorized: async () => undefined,
      observeEntryAtTarget: async () => chosen,
      stageConflictResolutionAtTarget: async () => undefined,
      applyStagedConflictResolutionAtTarget: async () => ({ status: 'installed' }),
    });
    try {
      await controller.ensure(definition);
      const result = await controller.resolveConflict({
        controllerMachineId: 'm1', hubWorkspaceRefId: 'a', path: 'value.bin',
        source: { workspaceRefId: 'b', expected: chosen },
        targets: [{ workspaceRefId: 'a', expected: original }],
        relationshipIds: ['r1'], strategy: 'keep_both',
        alternatives: [{
          source: { workspaceRefId: 'a', expected: original },
          destination: { workspaceRefId: 'a', path: asidePath, expected: { kind: 'missing' } },
          consequence: { propagatingToWorkspaceRefIds: ['b'] },
        }],
      }, undefined, 'approval-paused-aside');
      expect(result).toEqual({
        endpoints: [{ workspaceRefId: 'a', status: 'applied_paused' }],
        preserved: [{
          alternativeIndex: 0, sourceWorkspaceRefId: 'a', destinationWorkspaceRefId: 'a', path: asidePath,
          propagatingToWorkspaceRefIds: [], unverifiedPropagationToWorkspaceRefIds: ['b'],
          outcome: { status: 'preserved' },
        }],
      });
      expect(pause).not.toHaveBeenCalled();
      expect(resume).not.toHaveBeenCalled();
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });
  it.each(['cached', 'cache-misses', 'missing-before-error', 'error-before-missing'] as const)(
    'resolves a reviewed spoke source through the linked set (%s)',
    async statusSource => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-resolution-spoke-'));
    const hubRoot = join(fixture, 'hub');
    await mkdir(hubRoot);
    const second = { ...definition, relationshipId: 'r2', betaWorkspaceRefId: 'c' };
    const chosen = { kind: 'file' as const, digest: createHash('sha1').update('from-c').digest('hex'), executable: false, size: 6 };
    const stages: Array<{ sourceRelationshipId: string; relationshipId: string; targetWorkspaceRefId: string }> = [];
    let readsInFlight = 0;
    let peakReadsInFlight = 0;
    const failure = new Error('status read failed');
    const get = vi.fn(async (id: string) => {
      peakReadsInFlight = Math.max(peakReadsInFlight, ++readsInFlight);
      await Promise.resolve();
      readsInFlight--;
      if (statusSource === 'missing-before-error' || statusSource === 'error-before-missing') {
        if (id === (statusSource === 'missing-before-error' ? 'r1' : 'r2')) return null;
        throw failure;
      }
      return { ...status, relationshipId: id };
    });
    const pause = vi.fn(async (id: string) => ({ ...status, relationshipId: id, state: 'paused' as const }));
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({
        ensure: vi.fn(async (item) => ({ ...status, relationshipId: item.relationshipId })),
        get, pause,
        resume: vi.fn(async (id) => ({ ...status, relationshipId: id })),
        flush: vi.fn(async (id) => ({ ...status, relationshipId: id })),
      }),
      lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: hubRoot }
        : { machineId: id === 'c' ? 'm3' : 'm2', rootPath: `/remote/${id}` },
      prepareRelationshipTarget: async () => undefined,
      assertConflictResolutionAuthorized: async () => undefined,
      observeEntryAtTarget: async () => chosen,
      stageConflictResolutionAtTarget: async ({ sourceRelationshipId, relationshipId, targetWorkspaceRefId }) => {
        stages.push({ sourceRelationshipId, relationshipId, targetWorkspaceRefId });
      },
      applyStagedConflictResolutionAtTarget: async () => ({ status: 'installed' }),
      resolveAllRelationshipDefinitions: async () => [definition, second],
    });
    try {
      if (statusSource === 'cached') {
        await controller.ensure(definition);
        await controller.ensure(second);
      }
      get.mockClear();
      peakReadsInFlight = 0;
      const resolution = controller.resolveConflict({
        controllerMachineId: 'm1', hubWorkspaceRefId: 'a', path: 'value.bin',
        source: { workspaceRefId: 'c', expected: chosen },
        targets: [{ workspaceRefId: 'a', expected: { kind: 'missing' } }, { workspaceRefId: 'b', expected: { kind: 'missing' } }],
        relationshipIds: ['r1', 'r2'], strategy: 'use_source',
      }, undefined, 'approval-spoke');
      const result = statusSource === 'error-before-missing'
        ? await expect(resolution).rejects.toBe(failure)
        : await resolution;
      if (statusSource === 'missing-before-error') {
        expect(result).toMatchObject({ endpoints: [
          { workspaceRefId: 'a', status: 'failed', errorCode: 'relationship_not_ready' },
          { workspaceRefId: 'b', status: 'failed', errorCode: 'relationship_not_ready' },
        ] });
      }
      expect(peakReadsInFlight).toBe(statusSource === 'cached' ? 0 : 2);
      expect(get.mock.calls).toEqual(statusSource === 'cached' ? [] : [['r1', undefined], ['r2', undefined]]);
      if (statusSource === 'error-before-missing' || statusSource === 'missing-before-error') {
        expect(pause).not.toHaveBeenCalled();
        return;
      }
      expect(pause.mock.calls).toEqual([['r1', undefined], ['r2', undefined]]);
      expect(stages).toEqual([
        { sourceRelationshipId: 'r2', relationshipId: 'r1', targetWorkspaceRefId: 'a' },
        { sourceRelationshipId: 'r2', relationshipId: 'r1', targetWorkspaceRefId: 'b' },
      ]);
      expect(result).toEqual({ endpoints: [
        { workspaceRefId: 'a', status: 'applied' },
        { workspaceRefId: 'b', status: 'applied' },
      ] });
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });
  it('stages every reviewed linked target before pausing all touching relationships', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-resolution-linked-'));
    const sourceRoot = join(fixture, 'source');
    await mkdir(sourceRoot);
    await writeFile(join(sourceRoot, 'value.bin'), 'chosen');
    const second = { ...definition, relationshipId: 'r2', betaWorkspaceRefId: 'c' };
    const events: string[] = [];
    const nativeOperationIds: string[] = [];
    const adapter = completeAdapter({
      ensure: vi.fn(async (item) => ({ ...status, relationshipId: item.relationshipId })),
      get: vi.fn(async (id) => ({ ...status, relationshipId: id })),
      pause: vi.fn(async (id) => { events.push(`pause:${id}`); return { ...status, relationshipId: id, state: 'paused' as const }; }),
      resume: vi.fn(async (id) => { events.push(`resume:${id}`); return { ...status, relationshipId: id }; }),
      flush: vi.fn(async (id) => { events.push(`flush:${id}`); return { ...status, relationshipId: id }; }),
    });
    const controller = new WorkspaceSyncController({
      adapter, lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: sourceRoot }
        : { machineId: 'm2', rootPath: `/remote/${id}` },
      prepareRelationshipTarget: async () => undefined,
      assertConflictResolutionAuthorized: async () => undefined,
      stageConflictResolutionAtTarget: async ({ targetWorkspaceRefId, operationId }) => {
        events.push(`stage:${targetWorkspaceRefId}`);
        nativeOperationIds.push(operationId);
      },
      applyStagedConflictResolutionAtTarget: async ({ targetWorkspaceRefId }) => {
        events.push(`apply:${targetWorkspaceRefId}`);
        return { status: 'installed' };
      },
    });
    try {
      await controller.ensure(definition);
      await controller.ensure(second);
      const source = { kind: 'file' as const, digest: createHash('sha1').update('chosen').digest('hex'), executable: false, size: 6 };
      const result = await controller.resolveConflict({
        controllerMachineId: 'm1', hubWorkspaceRefId: 'a', path: 'value.bin',
        source: { workspaceRefId: 'a', expected: source },
        targets: [
          { workspaceRefId: 'b', expected: { kind: 'missing' } },
          { workspaceRefId: 'c', expected: { kind: 'missing' } },
        ],
        relationshipIds: ['r1', 'r2'], strategy: 'use_source',
      }, undefined, 'approval-resolution-linked');
      expect(result).toEqual({ endpoints: [
        { workspaceRefId: 'b', status: 'applied' },
        { workspaceRefId: 'c', status: 'applied' },
      ] });
      expect(events.slice(0, 2)).toEqual(['stage:b', 'stage:c']);
      expect(nativeOperationIds).toHaveLength(2);
      expect(nativeOperationIds[0]).not.toBe(nativeOperationIds[1]);
      expect(nativeOperationIds.every((id) => /^[a-f0-9]{64}$/u.test(id))).toBe(true);
      expect(events.indexOf('apply:b')).toBeGreaterThan(events.indexOf('pause:r2'));
      expect(events.indexOf('apply:c')).toBeGreaterThan(events.indexOf('pause:r2'));
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });
  it('does not resume a clean sibling after an ambiguous hub install failure', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-resolution-hub-failure-'));
    const hubRoot = join(fixture, 'hub');
    await mkdir(hubRoot);
    const second = { ...definition, relationshipId: 'r2', betaWorkspaceRefId: 'c' };
    const chosen = { kind: 'file' as const, digest: createHash('sha1').update('from-b').digest('hex'), executable: false, size: 6 };
    const resume = vi.fn(async (id: string) => ({ ...status, relationshipId: id }));
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({
        ensure: vi.fn(async (item) => ({ ...status, relationshipId: item.relationshipId })),
        get: vi.fn(async (id) => ({ ...status, relationshipId: id })),
        pause: vi.fn(async (id) => ({ ...status, relationshipId: id, state: 'paused' as const })),
        resume,
      }),
      lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: hubRoot }
        : { machineId: 'm2', rootPath: `/remote/${id}` },
      prepareRelationshipTarget: async () => undefined,
      assertConflictResolutionAuthorized: async () => undefined,
      observeEntryAtTarget: async () => chosen,
      stageConflictResolutionAtTarget: async () => undefined,
      applyStagedConflictResolutionAtTarget: async ({ targetWorkspaceRefId }) => {
        if (targetWorkspaceRefId === 'a') throw Object.assign(new Error('install outcome unknown'), { code: 'indeterminate' });
        return { status: 'installed' };
      },
    });
    try {
      await controller.ensure(definition);
      await controller.ensure(second);
      const result = await controller.resolveConflict({
        controllerMachineId: 'm1', hubWorkspaceRefId: 'a', path: 'value.bin',
        source: { workspaceRefId: 'b', expected: chosen },
        targets: [{ workspaceRefId: 'a', expected: { kind: 'missing' } }],
        relationshipIds: ['r1', 'r2'], strategy: 'use_source',
      }, undefined, 'approval-hub-unknown');
      expect(result).toEqual({ endpoints: [{ workspaceRefId: 'a', status: 'failed', errorCode: 'indeterminate' }] });
      expect(resume).not.toHaveBeenCalled();
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });
  it('stages reviewed bytes before pausing and resumes only after a settled install', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-resolution-controller-'));
    const sourceRoot = join(fixture, 'source');
    await mkdir(sourceRoot);
    await writeFile(join(sourceRoot, 'value.bin'), 'source');
    const events: string[] = [];
    const adapter = completeAdapter({
      ensure: vi.fn(async () => status),
      get: vi.fn(async () => status),
      pause: vi.fn(async () => { events.push('pause'); return { ...status, state: 'paused' as const }; }),
      resume: vi.fn(async () => { events.push('resume'); return status; }),
      flush: vi.fn(async () => { events.push('flush'); return status; }),
    });
    const controller = new WorkspaceSyncController({
      adapter,
      lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: sourceRoot }
        : { machineId: 'm2', rootPath: '/remote/b' },
      prepareRelationshipTarget: async () => undefined,
      assertConflictResolutionAuthorized: async () => undefined,
      stageConflictResolutionAtTarget: async () => { events.push('stage'); },
      applyStagedConflictResolutionAtTarget: async () => { events.push('apply'); return { status: 'installed' }; },
    });
    try {
      await controller.ensure(definition);
      const source = { kind: 'file' as const, digest: createHash('sha1').update('source').digest('hex'), executable: false, size: 6 };
      const target = { kind: 'file' as const, digest: 'b'.repeat(40), executable: false, size: 3 };
      await expect(controller.resolveConflict({
        controllerMachineId: 'm1', hubWorkspaceRefId: 'a', path: 'value.bin',
        source: { workspaceRefId: 'a', expected: source },
        targets: [{ workspaceRefId: 'b', expected: target }],
        relationshipIds: ['r1'], strategy: 'use_source',
      }, undefined, 'approval-resolution-1')).resolves.toEqual({
        endpoints: [{ workspaceRefId: 'b', status: 'applied' }],
      });
      expect(events).toEqual(['stage', 'pause', 'apply', 'resume', 'flush']);
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('applies staged reviewed bytes after the live source changes', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-resolution-drift-'));
    const sourceRoot = join(fixture, 'source');
    await mkdir(sourceRoot);
    await writeFile(join(sourceRoot, 'value.bin'), 'source');
    const adapter = completeAdapter({ ensure: vi.fn(async () => status), pause: vi.fn(async () => status) });
    const apply = vi.fn(async () => ({ status: 'installed' as const }));
    const discard = vi.fn(async () => undefined);
    const releaseCapture = vi.fn(async () => undefined);
    const controller = new WorkspaceSyncController({
      adapter, lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: sourceRoot }
        : { machineId: 'm2', rootPath: '/remote/b' },
      prepareRelationshipTarget: async () => undefined,
      assertConflictResolutionAuthorized: async () => undefined,
      stageConflictResolutionAtTarget: async () => { await writeFile(join(sourceRoot, 'value.bin'), 'new source'); },
      applyStagedConflictResolutionAtTarget: apply,
      discardStagedConflictResolutionAtTarget: discard,
      releaseConflictResolutionCaptureAtSource: releaseCapture,
    });
    try {
      await controller.ensure(definition);
      await expect(controller.resolveConflict({
        controllerMachineId: 'm1', hubWorkspaceRefId: 'a', path: 'value.bin',
        source: { workspaceRefId: 'a', expected: {
          kind: 'file', digest: createHash('sha1').update('source').digest('hex'), executable: false, size: 6,
        } },
        targets: [{ workspaceRefId: 'b', expected: { kind: 'missing' } }],
        relationshipIds: ['r1'], strategy: 'use_source',
      }, undefined, 'approval-resolution-drift')).resolves.toEqual({
        endpoints: [{ workspaceRefId: 'b', status: 'applied' }],
      });
      expect(adapter.pause).toHaveBeenCalledOnce();
      expect(apply).toHaveBeenCalledOnce();
      expect(discard).not.toHaveBeenCalled();
      expect(releaseCapture).toHaveBeenCalledWith(expect.objectContaining({
        operationId: 'approval-resolution-drift', sourceWorkspaceRefId: 'a', sourceMachineId: 'm1',
      }));
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('keeps touching synchronization paused when replacement recovery remains', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-resolution-recovery-'));
    const sourceRoot = join(fixture, 'source');
    await mkdir(sourceRoot);
    await writeFile(join(sourceRoot, 'value.bin'), 'source');
    const adapter = completeAdapter({
      ensure: vi.fn(async () => status), get: vi.fn(async () => status),
      pause: vi.fn(async () => ({ ...status, state: 'paused' as const })),
      resume: vi.fn(async () => status),
    });
    const controller = new WorkspaceSyncController({
      adapter, lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a' ? { machineId: 'm1', rootPath: sourceRoot } : { machineId: 'm2', rootPath: '/remote/b' },
      prepareRelationshipTarget: async () => undefined,
      assertConflictResolutionAuthorized: async () => undefined,
      stageConflictResolutionAtTarget: async () => undefined,
      applyStagedConflictResolutionAtTarget: async () => ({ status: 'recovery_needed', recoveryPath: '/safe/recovery/value.bin' }),
    });
    try {
      await controller.ensure(definition);
      const source = { kind: 'file' as const, digest: createHash('sha1').update('source').digest('hex'), executable: false, size: 6 };
      await expect(controller.resolveConflict({
        controllerMachineId: 'm1', hubWorkspaceRefId: 'a', path: 'value.bin',
        source: { workspaceRefId: 'a', expected: source },
        targets: [{ workspaceRefId: 'b', expected: { ...source, digest: 'b'.repeat(40) } }],
        relationshipIds: ['r1'], strategy: 'use_source',
      }, undefined, 'approval-resolution-2')).resolves.toEqual({
        endpoints: [{ workspaceRefId: 'b', status: 'recovery_needed', recoveryPath: '/safe/recovery/value.bin' }],
      });
      expect(adapter.resume).not.toHaveBeenCalled();
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });
  it('does not report a restored destination as applied reviewed content', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-resolution-restored-'));
    const sourceRoot = join(fixture, 'source');
    await mkdir(sourceRoot);
    await writeFile(join(sourceRoot, 'value.bin'), 'source');
    const adapter = completeAdapter({
      ensure: vi.fn(async () => status), get: vi.fn(async () => status),
      pause: vi.fn(async () => ({ ...status, state: 'paused' as const })),
      resume: vi.fn(async () => status), flush: vi.fn(async () => status),
    });
    const controller = new WorkspaceSyncController({
      adapter, lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a' ? { machineId: 'm1', rootPath: sourceRoot } : { machineId: 'm2', rootPath: '/remote/b' },
      prepareRelationshipTarget: async () => undefined,
      assertConflictResolutionAuthorized: async () => undefined,
      stageConflictResolutionAtTarget: async () => undefined,
      applyStagedConflictResolutionAtTarget: async () => ({ status: 'restored' }),
    });
    try {
      await controller.ensure(definition);
      const source = { kind: 'file' as const, digest: createHash('sha1').update('source').digest('hex'), executable: false, size: 6 };
      await expect(controller.resolveConflict({
        controllerMachineId: 'm1', hubWorkspaceRefId: 'a', path: 'value.bin',
        source: { workspaceRefId: 'a', expected: source },
        targets: [{ workspaceRefId: 'b', expected: { ...source, digest: 'b'.repeat(40) } }],
        relationshipIds: ['r1'], strategy: 'use_source',
      }, undefined, 'approval-resolution-restored')).resolves.toEqual({
        endpoints: [{ workspaceRefId: 'b', status: 'changed' }],
      });
      expect(adapter.resume).toHaveBeenCalledOnce();
      expect(adapter.flush).not.toHaveBeenCalled();
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });
  it('does not resume when a changed apply result retains displaced recovery bytes', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-resolution-recovery-error-'));
    const sourceRoot = join(fixture, 'source');
    await mkdir(sourceRoot);
    await writeFile(join(sourceRoot, 'value.bin'), 'source');
    const adapter = completeAdapter({
      ensure: vi.fn(async () => status), get: vi.fn(async () => status),
      pause: vi.fn(async () => ({ ...status, state: 'paused' as const })),
      resume: vi.fn(async () => status),
    });
    const controller = new WorkspaceSyncController({
      adapter, lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: sourceRoot }
        : { machineId: 'm2', rootPath: '/remote/b' },
      prepareRelationshipTarget: async () => undefined,
      assertConflictResolutionAuthorized: async () => undefined,
      stageConflictResolutionAtTarget: async () => undefined,
      applyStagedConflictResolutionAtTarget: async () => {
        throw Object.assign(new Error('displaced entry needs recovery'), {
          code: 'conflict_changed', recoveryPath: '/safe/recovery/value.bin',
        });
      },
    });
    try {
      await controller.ensure(definition);
      const source = { kind: 'file' as const, digest: createHash('sha1').update('source').digest('hex'), executable: false, size: 6 };
      await expect(controller.resolveConflict({
        controllerMachineId: 'm1', hubWorkspaceRefId: 'a', path: 'value.bin',
        source: { workspaceRefId: 'a', expected: source },
        targets: [{ workspaceRefId: 'b', expected: { ...source, digest: 'b'.repeat(40) } }],
        relationshipIds: ['r1'], strategy: 'use_source',
      }, undefined, 'approval-resolution-3')).resolves.toEqual({
        endpoints: [{ workspaceRefId: 'b', status: 'recovery_needed', recoveryPath: '/safe/recovery/value.bin' }],
      });
      expect(adapter.resume).not.toHaveBeenCalled();
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });
  it.each(['settled', 'recovery_needed', 'peer_unavailable'] as const)(
    'retries an enabled recovery-held link through the public Resume route (%s)', async (onRetry) => {
    const params = { relationshipId: definition.relationshipId };
    let recovery: typeof onRetry = 'peer_unavailable';
    let engineStatus: WorkspaceSyncStatusV1 = { ...status, state: 'paused' };
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({
        rehydrate: async () => [engineStatus],
        get: async () => engineStatus,
        resume: async () => { engineStatus = status; return engineStatus; },
      }),
      lifecycle: lifecycle(), rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1', resolveWorkspaceRef: fixtureWorkspaceRef,
      recoverConflictResolutionAtTarget: async ({ targetMachineId }) => {
        if (targetMachineId === 'm1' || recovery === 'settled') return { status: 'settled' };
        if (recovery === 'peer_unavailable') throw new RpcError('Recovery peer is offline', recovery);
        return { status: 'recovery_needed', recoveryPath: '/safe/displaced' };
      },
    });
    let rows = parseProjectAccountSnapshotV1({
      relationships: [definition],
      workspaceRefs: ['a', 'b'].map(id => ({ id, serverId: 'home', createdAtMs: 1, ...fixtureWorkspaceRef(id) })),
    });
    const mutateProjectSnapshot = vi.fn<import('@/workspaces/projectAccountRows').ProjectAccountSnapshotMutation<typeof rows>>(
      async (mutate) => {
        rows = await mutate(rows);
        return { status: 'applied', version: 1, snapshot: rows };
      },
    );
    const unused = async (): Promise<never> => { throw new Error('Unexpected unrelated RPC'); };
    const owner = createWorkspaceSyncRelationshipOwner({
      resumeRelationship: controller.resume.bind(controller),
      localMachineId: 'm1', readProjectSnapshot: async () => rows, mutateProjectSnapshot,
      ensureRelationship: unused, flushRelationship: unused, commitRelationshipTarget: unused,
      terminateRelationshipRuntime: unused,
      waitForProjectReconciliation: async () => { await controller.rehydrateFromSettings(rows.relationships); },
    });
    const manager = new RpcHandlerManager({ scopePrefix: 'm1', encryptionMode: 'plain', logger: () => {} });
    registerMachineWorkspaceSyncRpcHandlers({ rpcHandlerManager: manager, service: {
      controller, relationshipOwner: { ...owner, create: unused },
      prepareBetween: unused, readFileAtTarget: unused, observeEntryAtTarget: unused,
      preflightHandoffTargetReplacement: unused, prepareBootstrapAtTarget: unused,
      releaseBootstrapAtTarget: unused, inspectRetiredState: unused,
    } });
    try {
      await expect(controller.rehydrateFromSettings([definition])).resolves.toMatchObject([
        { state: 'paused', errorCode: 'peer_unavailable' },
      ]);
      recovery = onRetry;
      const result = await manager.handleRequest({ method: `m1:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_RESUME}`, params });
      const observed = await manager.handleRequest({ method: `m1:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_GET}`, params });
      if (onRetry === 'settled') {
        expect(result).toMatchObject({ ok: true });
        expect(observed).toMatchObject({ status: { state: 'watching' } });
      } else {
        expect(result).toMatchObject({ error: expect.any(String),
          errorCode: onRetry === 'recovery_needed' ? 'workspace_sync_recovery_needed' : onRetry });
        expect(observed).toMatchObject({ status: { state: 'paused' } });
      }
      expect(mutateProjectSnapshot).not.toHaveBeenCalled();
    } finally {
      await controller.shutdown();
    }
  });

  it('blocks explicit resume while a target still has native replacement recovery', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-resolution-resume-'));
    const sourceRoot = join(fixture, 'source');
    await mkdir(sourceRoot);
    let recoveryNeeded = false;
    const adapter = completeAdapter({
      ensure: vi.fn(async () => status), get: vi.fn(async () => ({ ...status, state: 'paused' as const })),
      resume: vi.fn(async () => status),
    });
    const controller = new WorkspaceSyncController({
      adapter, lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: sourceRoot }
        : { machineId: 'm2', rootPath: '/remote/b' },
      prepareRelationshipTarget: async () => undefined,
      recoverConflictResolutionAtTarget: async () => recoveryNeeded
        ? { status: 'recovery_needed', recoveryPath: '/safe/recovery/value.bin' }
        : { status: 'settled' },
    });
    try {
      await controller.ensure(definition);
      recoveryNeeded = true;
      await expect(controller.resume(definition.relationshipId)).rejects.toMatchObject({ code: 'workspace_sync_recovery_needed' });
      expect(adapter.resume).not.toHaveBeenCalled();
      recoveryNeeded = false;
      await expect(controller.resume(definition.relationshipId)).resolves.toMatchObject({ state: 'watching' });
      expect(adapter.resume).toHaveBeenCalledOnce();
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });
  it.each(['workspace_sync_recovery_needed', 'peer_unavailable', 'agent_isolation_unavailable'])(
    'rehydrates an unrelated link while holding a recovery-affected link paused: %s', async (recoveryCode) => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-resolution-restart-'));
    const alphaRoot = join(fixture, 'alpha');
    const otherRoot = join(fixture, 'other');
    await Promise.all([mkdir(alphaRoot), mkdir(otherRoot)]);
    const other = { ...definition, relationshipId: 'r2', alphaWorkspaceRefId: 'c', betaWorkspaceRefId: 'd' };
    const paused = { ...status, state: 'paused' as const };
    const watching = { ...status, relationshipId: 'r2' };
    const adapter = completeAdapter({
      rehydrate: vi.fn(async (_definitions: readonly WorkspaceSyncRelationshipV1[], _signal?: AbortSignal, held?: ReadonlySet<string>) => {
        expect(held).toEqual(new Set(['r1']));
        return [paused, watching];
      }),
      ensure: vi.fn(async () => { throw new Error('rehydrate must not resume a recovery-held link'); }),
    });
    const controller = new WorkspaceSyncController({
      adapter, lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: alphaRoot }
        : id === 'c'
          ? { machineId: 'm1', rootPath: otherRoot }
          : { machineId: 'm2', rootPath: `/remote/${id}` },
      prepareRelationshipTarget: async () => undefined,
      recoverConflictResolutionAtTarget: async ({ relationshipId }) => {
        if (relationshipId !== 'r1') return { status: 'settled' };
        if (recoveryCode === 'workspace_sync_recovery_needed') return { status: 'recovery_needed', recoveryPath: '/safe/displaced' };
        // The remote RPC boundary returns RpcError, including pre-handler admission refusals.
        throw new RpcError('Recovery endpoint unavailable', recoveryCode);
      },
    });
    try {
      await expect(controller.rehydrateFromSettings([definition, other])).resolves.toEqual(expect.arrayContaining([
        expect.objectContaining({ relationshipId: 'r1', state: 'paused', errorCode: recoveryCode }),
        expect.objectContaining({ relationshipId: 'r2', state: 'watching' }),
      ]));
      expect(adapter.ensure).not.toHaveBeenCalled();
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });
  it.each(['cold', 'running', 'half-settled'])('keeps other links working while the server of a %s link is out of reach', async (previous) => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-server-away-'));
    const alphaRoot = join(fixture, 'alpha');
    const otherRoot = join(fixture, 'other');
    await Promise.all([mkdir(alphaRoot), mkdir(otherRoot)]);
    const other = { ...definition, relationshipId: 'r2', alphaWorkspaceRefId: 'c', betaWorkspaceRefId: 'd' };
    let reachable = previous !== 'cold';
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({
        rehydrate: vi.fn(async () => []),
        ensure: vi.fn(async (relationship) => ({ ...status, relationshipId: relationship.relationshipId })),
      }),
      lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: alphaRoot }
        : id === 'c'
          ? { machineId: 'm1', rootPath: otherRoot }
          : { machineId: 'm2', rootPath: `/remote/${id}` },
      prepareRelationshipTarget: async () => undefined,
      recoverConflictResolutionAtTarget: async ({ relationshipId }) => {
        if (relationshipId === 'r1' && !reachable) {
          throw Object.assign(new Error('The server this folder is on can’t be reached'), { code: 'workspace_target_unavailable' });
        }
        return { status: 'settled' };
      },
      stageConflictResolutionAtTarget: async () => undefined,
      applyStagedConflictResolutionAtTarget: async () => ({ status: 'installed' }),
      assertConflictResolutionAuthorized: async () => undefined,
    });
    try {
      if (previous !== 'cold') await controller.rehydrateFromSettings([definition]);
      reachable = false;
      if (previous === 'half-settled') {
        const entry = (digest: string) => ({ kind: 'file' as const, digest: digest.repeat(40), executable: false, size: 1 });
        await controller.resolveConflict({
          controllerMachineId: 'm1', hubWorkspaceRefId: 'a', path: 'value.txt',
          source: { workspaceRefId: 'a', expected: entry('1') }, targets: [{ workspaceRefId: 'b', expected: entry('2') }],
          relationshipIds: ['r1'], strategy: 'use_source',
        }, undefined, 'approval').catch(() => undefined);
      }
      await expect(controller.rehydrateFromSettings([definition, other])).resolves.toEqual(expect.arrayContaining([
        previous === 'running'
          ? expect.objectContaining({ relationshipId: 'r1', state: 'watching' })
          : expect.objectContaining({ relationshipId: 'r1', state: 'error', errorCode: 'workspace_target_unavailable' }),
        expect.objectContaining({ relationshipId: 'r2', state: 'watching' }),
      ]));
      reachable = true;
      await expect(controller.resume('r1')).resolves.toMatchObject({ state: 'watching' });
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });
  it('leaves a link that could not start waiting while a conflict of its neighbour is settled', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-neighbour-away-'));
    const hubRoot = join(fixture, 'hub');
    await mkdir(hubRoot);
    const away = { ...definition, relationshipId: 'r2', betaWorkspaceRefId: 'c' };
    const chosen = { kind: 'file' as const, digest: '1'.repeat(40), executable: false, size: 1 };
    const moved: string[] = [];
    const move = (state: 'paused' | 'watching') => vi.fn(async (id: string) => {
      moved.push(id);
      return { ...status, relationshipId: id, state };
    });
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({
        rehydrate: vi.fn(async () => []),
        ensure: vi.fn(async (relationship) => ({ ...status, relationshipId: relationship.relationshipId })),
        pause: move('paused'), resume: move('watching'), flush: move('watching'),
      }),
      lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a' ? { machineId: 'm1', rootPath: hubRoot } : { machineId: `m-${id}`, rootPath: `/remote/${id}` },
      prepareRelationshipTarget: async ({ relationshipId }) => {
        if (relationshipId === 'r2') throw Object.assign(new Error('The server this folder is on can’t be reached'), { code: 'workspace_target_unavailable' });
      },
      assertConflictResolutionAuthorized: async () => undefined,
      observeEntryAtTarget: async () => chosen,
      stageConflictResolutionAtTarget: async () => undefined,
      applyStagedConflictResolutionAtTarget: async () => ({ status: 'installed' }),
    });
    try {
      await controller.rehydrateFromSettings([definition, away]);
      await expect(controller.resolveConflict({
        controllerMachineId: 'm1', hubWorkspaceRefId: 'a', path: 'value.txt',
        source: { workspaceRefId: 'b', expected: chosen }, targets: [{ workspaceRefId: 'a', expected: { kind: 'missing' } }],
        relationshipIds: ['r1', 'r2'], strategy: 'use_source',
      }, undefined, 'approval')).resolves.toMatchObject({ endpoints: [{ workspaceRefId: 'a', status: expect.stringMatching(/^applied/) }] });
      expect(moved).toContain('r1');
      expect(moved).not.toContain('r2');
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });
  it('publishes pause, resume, and terminate status transitions through its canonical status callback', async () => {
    const published: WorkspaceSyncStatusV1[] = [];
    const adapter = completeAdapter({
      ensure: vi.fn(async () => status),
      pause: vi.fn(async () => ({ ...status, state: 'paused' as const })),
      resume: vi.fn(async () => status),
    });
    const controller = new WorkspaceSyncController({
      adapter,
      lifecycle: lifecycle(),
      rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1',
      resolveWorkspaceRef: fixtureWorkspaceRef,
      onStatusPublished: (next) => published.push(next),
    });

    await controller.ensure(definition);
    await controller.pause(definition.relationshipId);
    await controller.resume(definition.relationshipId);
    await controller.terminate(definition.relationshipId);

    expect(published.map((item) => item.state)).toEqual(['watching', 'paused', 'watching', 'stopped']);
  });

  it('serializes relationship commands, accepts metadata refresh, and rejects definition mutation', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const ensure = vi.fn(async () => { await gate; return status; });
    const controller = new WorkspaceSyncController({ adapter: completeAdapter({ ensure }), lifecycle: lifecycle(), rootOwnershipManager: rootOwnership(), localMachineId: 'm1', resolveWorkspaceRef: fixtureWorkspaceRef });
    const first = controller.ensure(definition);
    const second = controller.ensure({ ...definition, createdAtMs: 2, updatedAtMs: 3 });
    release();
    await Promise.all([first, second]);
    expect(ensure).toHaveBeenCalledTimes(2);
    await expect(controller.ensure({ ...definition, mode: 'mirror_exactly' })).rejects.toMatchObject({ code: 'relationship_definition_conflict' });
  });

  it('requires the fixed controller and never starts a target-side manager', async () => {
    const ensure = vi.fn(async () => status);
    const controller = new WorkspaceSyncController({ adapter: completeAdapter({ ensure }), lifecycle: lifecycle(), rootOwnershipManager: rootOwnership(), localMachineId: 'm2', resolveWorkspaceRef: () => null });
    await expect(controller.ensure(definition)).rejects.toMatchObject({ code: 'controller_unavailable' });
    expect(ensure).not.toHaveBeenCalled();
  });

  it('fences the controller-local source root before target preparation can read it', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-controller-source-fence-'));
    const sourceRoot = join(fixture, 'source');
    await mkdir(sourceRoot);
    const rootOwnershipManager = createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') });
    let sourceFencedDuringPreparation: boolean | null = null;
    const prepareRelationshipTarget = vi.fn(async () => {
      // Target preparation exports, packages and materializes these source
      // bytes, so the source fence must already be held when it runs.
      const probe = await rootOwnershipManager.tryAcquire({
        ownerId: 'seed-probe',
        canonicalRoot: await realpath(sourceRoot),
        operation: 'handoff',
      });
      sourceFencedDuringPreparation = 'kind' in probe;
      if (!('kind' in probe)) await probe.release();
    });
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter(),
      lifecycle: lifecycle(),
      rootOwnershipManager,
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: sourceRoot }
        : { machineId: 'm2', rootPath: '/remote/b' },
      prepareRelationshipTarget,
    });
    try {
      await controller.ensure(definition);
      expect(sourceFencedDuringPreparation).toBe(true);
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('rejects relationship source export when the local machine ref belongs to another Home', async () => {
    const prepareRelationshipTarget = vi.fn(async () => undefined);
    const adapter = completeAdapter();
    const controller = new WorkspaceSyncController({
      adapter,
      lifecycle: lifecycle(),
      rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1',
      localServerId: 'home-a',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { serverId: 'home-b', machineId: 'm1', rootPath: '/a' }
        : { serverId: 'home-a', machineId: 'm2', rootPath: '/b' },
      prepareRelationshipTarget,
    });

    await expect(controller.ensure(definition)).rejects.toMatchObject({
      code: 'workspace_sync_topology_invalid',
    });
    expect(prepareRelationshipTarget).not.toHaveBeenCalled();
    expect(adapter.ensure).not.toHaveBeenCalled();
  });

  it('rejects copy_once source access when the local machine ref belongs to another Home', async () => {
    const adapter = completeAdapter();
    const controller = new WorkspaceSyncController({
      adapter,
      lifecycle: lifecycle(),
      rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1',
      localServerId: 'home-a',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { serverId: 'home-b', machineId: 'm1', rootPath: '/a' }
        : { serverId: 'home-a', machineId: 'm2', rootPath: '/b' },
    });

    await expect(controller.copyOnce({
      v: 1,
      operationId: 'copy-other-home',
      controllerMachineId: 'm1',
      alphaWorkspaceRefId: 'a',
      betaWorkspaceRefId: 'b',
      contentPolicy: definition.contentPolicy,
    })).rejects.toMatchObject({ code: 'workspace_machine_not_enrolled' });
    expect(adapter.copyOnce).not.toHaveBeenCalled();
  });

  it('preserves a transient prepared relationship across unrelated Settings reconciliation', async () => {
    const prepareRelationshipTarget = vi.fn(async () => undefined);
    const rehydrate = vi.fn(async (definitions: readonly WorkspaceSyncRelationshipV1[]) => (
      definitions.map((item) => ({ ...status, relationshipId: item.relationshipId }))
    ));
    const adapter = completeAdapter({ rehydrate });
    const controller = new WorkspaceSyncController({
      adapter,
      lifecycle: lifecycle(),
      rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: '/a' }
        : { machineId: 'm2', rootPath: '/b' },
      prepareRelationshipTarget,
    });

    await controller.ensure(definition, undefined, {
      transient: true,
      targetBootstrap: 'use_existing',
    });
    await expect(controller.rehydrateFromSettings([])).resolves.toMatchObject([{ relationshipId: 'r1' }]);

    expect(rehydrate).toHaveBeenLastCalledWith([definition], undefined, new Set(), new Set());
    expect(adapter.terminate).not.toHaveBeenCalled();
    expect(prepareRelationshipTarget).toHaveBeenCalledTimes(1);

    await controller.rehydrateFromSettings([definition]);
    expect(prepareRelationshipTarget).toHaveBeenCalledTimes(1);
    await controller.shutdown();
  });

  it('keeps same-id live preparation authoritative over its persisted disabled intent', async () => {
    const disabled = { ...definition, enabled: false };
    const rehydrate = vi.fn(async (definitions: readonly WorkspaceSyncRelationshipV1[]) => (
      definitions.map((item) => ({ ...status, relationshipId: item.relationshipId }))
    ));
    const adapter = completeAdapter({ rehydrate });
    const controller = new WorkspaceSyncController({
      adapter,
      lifecycle: lifecycle(),
      rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: '/a' }
        : { machineId: 'm2', rootPath: '/b' },
      prepareRelationshipTarget: vi.fn(async () => undefined),
    });

    await controller.ensure(definition, undefined, {
      transient: true,
      targetBootstrap: 'use_existing',
    });
    await controller.rehydrateFromSettings([disabled]);

    expect(rehydrate).toHaveBeenLastCalledWith([definition], undefined, new Set(), new Set());
    expect(adapter.terminate).not.toHaveBeenCalled();
    await expect(controller.flush(definition.relationshipId)).resolves.toMatchObject({ relationshipId: 'r1' });
    await controller.shutdown();
  });

  it('reacquires released ownership before materializing a reconciled disabled relationship', async () => {
    const disabled = { ...definition, enabled: false };
    const ensure = vi.fn(async () => status);
    const prepareRelationshipTarget = vi.fn(async () => undefined);
    const ownership = rootOwnership();
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({
        ensure,
        rehydrate: vi.fn(async () => []),
      }),
      lifecycle: lifecycle(),
      rootOwnershipManager: ownership,
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: '/a' }
        : { machineId: 'm2', rootPath: '/b' },
      prepareRelationshipTarget,
    });

    await controller.rehydrateFromSettings([disabled]);
    ownership.tryAcquire.mockClear();

    await expect(controller.ensure({ ...disabled, enabled: true }, undefined, {
      transient: true,
      targetBootstrap: 'use_existing',
    })).resolves.toMatchObject({ relationshipId: 'r1' });

    expect(ownership.tryAcquire).toHaveBeenCalled();
    expect(prepareRelationshipTarget).toHaveBeenCalledOnce();
    expect(ensure).toHaveBeenCalledWith({ ...disabled, enabled: true }, undefined);
    await controller.shutdown();
  });

  it('serializes Settings reconciliation behind an active copy and never replays the copy', async () => {
    let releaseCopy!: () => void;
    const copyGate = new Promise<void>((resolve) => { releaseCopy = resolve; });
    let copyStarted!: () => void;
    const started = new Promise<void>((resolve) => { copyStarted = resolve; });
    const copyOnce = vi.fn(async () => {
      copyStarted();
      await copyGate;
      return { ...status, relationshipId: 'copy-1', mode: 'copy_once' as const };
    });
    const discoverCopyOnceRecoveries = vi.fn(async () => []);
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({ copyOnce, discoverCopyOnceRecoveries }),
      lifecycle: lifecycle(),
      rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: '/a' }
        : { machineId: 'm2', rootPath: '/b' },
    });
    const operation = {
      v: 1 as const,
      operationId: 'copy-1',
      controllerMachineId: 'm1',
      alphaWorkspaceRefId: 'a',
      betaWorkspaceRefId: 'b',
      contentPolicy: definition.contentPolicy,
    };

    const copying = controller.copyOnce(operation);
    await started;
    const reconciling = controller.rehydrateFromSettings([]);
    await Promise.resolve();
    expect(discoverCopyOnceRecoveries).not.toHaveBeenCalled();
    releaseCopy();
    await copying;
    await reconciling;

    expect(copyOnce).toHaveBeenCalledTimes(1);
    expect(discoverCopyOnceRecoveries).toHaveBeenCalledTimes(1);
    await controller.shutdown();
  });

  it('refuses relationship creation before target preparation when the source root is already owned', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-controller-source-busy-'));
    const sourceRoot = join(fixture, 'source');
    await mkdir(sourceRoot);
    const rootOwnershipManager = createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') });
    const held = await rootOwnershipManager.tryAcquire({
      ownerId: 'other-operation',
      canonicalRoot: await realpath(sourceRoot),
      operation: 'handoff',
    });
    expect('kind' in held).toBe(false);
    const prepareRelationshipTarget = vi.fn(async () => undefined);
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter(),
      lifecycle: lifecycle(),
      rootOwnershipManager,
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: sourceRoot }
        : { machineId: 'm2', rootPath: '/remote/b' },
      prepareRelationshipTarget,
    });
    try {
      await expect(controller.ensure(definition)).rejects.toMatchObject({ code: 'workspace_root_in_use' });
      expect(prepareRelationshipTarget).not.toHaveBeenCalled();
    } finally {
      await controller.shutdown();
      if (!('kind' in held)) await held.release();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('shares one physical hub fence across valid links and releases it only after the last member', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-controller-shared-hub-'));
    const roots = {
      hub: join(fixture, 'hub'),
      b: join(fixture, 'b'),
      c: join(fixture, 'c'),
    };
    await Promise.all(Object.values(roots).map(async (root) => await mkdir(root)));
    const rootOwnershipManager = createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') });
    const second = {
      ...definition,
      relationshipId: 'r2',
      betaWorkspaceRefId: 'c',
    };
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({
        ensure: vi.fn(async (next) => ({ ...status, relationshipId: next.relationshipId })),
        flush: vi.fn(async (id) => ({ ...status, relationshipId: id })),
      }),
      lifecycle: lifecycle(),
      rootOwnershipManager,
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: roots.hub }
        : { machineId: id === 'b' ? 'm2' : 'm3', rootPath: roots[id as 'b' | 'c'] },
      prepareRelationshipTarget: vi.fn(async () => undefined),
    });

    try {
      await Promise.all([controller.ensure(definition), controller.ensure(second)]);
      await controller.terminate(definition.relationshipId);

      const whileSecondActive = await rootOwnershipManager.tryAcquire({
        ownerId: 'probe-active',
        canonicalRoot: roots.hub,
        operation: 'handoff',
      });
      expect(whileSecondActive).toMatchObject({ kind: 'overlap' });
      await expect(controller.flush(second.relationshipId)).resolves.toMatchObject({ relationshipId: 'r2' });

      await controller.terminate(second.relationshipId);
      const afterLastMember = await rootOwnershipManager.tryAcquire({
        ownerId: 'probe-released',
        canonicalRoot: roots.hub,
        operation: 'handoff',
      });
      expect(afterLastMember).not.toHaveProperty('kind');
      if (!('kind' in afterLastMember)) await afterLastMember.release();
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('releases a newly acquired hub fence when the root changes before identity binding', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-controller-admission-loss-'));
    const hub = join(fixture, 'hub');
    const displaced = join(fixture, 'displaced');
    await mkdir(hub);
    const rootOwnershipManager = createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') });
    let replaceAfterAcquisition = true;
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter(),
      lifecycle: lifecycle(),
      rootOwnershipManager: {
        tryAcquire: async (request) => {
          const result = await rootOwnershipManager.tryAcquire(request);
          if (replaceAfterAcquisition && !('kind' in result) && request.canonicalRoot === hub) {
            replaceAfterAcquisition = false;
            await rename(hub, displaced);
            await mkdir(hub);
          }
          return result;
        },
      },
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: hub }
        : { machineId: 'm2', rootPath: '/remote/b' },
    });
    try {
      await expect(controller.ensure(definition)).rejects.toMatchObject({ code: 'workspace_root_ownership_lost' });
      const afterFailedAdmission = await rootOwnershipManager.tryAcquire({
        ownerId: 'probe-after-failed-admission',
        canonicalRoot: hub,
        operation: 'handoff',
      });
      expect(afterFailedAdmission).not.toHaveProperty('kind');
      if (!('kind' in afterFailedAdmission)) await afterFailedAdmission.release();
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('stops every shared-hub session when the one physical hub root is replaced', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-controller-shared-loss-'));
    const hub = join(fixture, 'hub');
    const displaced = join(fixture, 'displaced');
    await mkdir(hub);
    const second = { ...definition, relationshipId: 'r2', betaWorkspaceRefId: 'c' };
    const pause = vi.fn(async (id: string) => ({ ...status, relationshipId: id, state: 'paused' as const }));
    const flush = vi.fn(async (id: string) => ({ ...status, relationshipId: id }));
    const published: WorkspaceSyncStatusV1[] = [];
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({
        ensure: vi.fn(async (next) => ({ ...status, relationshipId: next.relationshipId })),
        pause,
        flush,
      }),
      lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: hub }
        : { machineId: id === 'b' ? 'm2' : 'm3', rootPath: `/remote/${id}` },
      prepareRelationshipTarget: async () => undefined,
      onStatusPublished: (next) => published.push(next),
    });
    try {
      await controller.ensure(definition);
      await controller.ensure(second);
      await rename(hub, displaced);
      await mkdir(hub);

      await expect(controller.flush('r1')).rejects.toMatchObject({ code: 'workspace_root_ownership_lost' });
      expect(published).toEqual(expect.arrayContaining([
        expect.objectContaining({ relationshipId: 'r1', state: 'paused', errorCode: 'workspace_root_ownership_lost' }),
        expect.objectContaining({ relationshipId: 'r2', state: 'paused', errorCode: 'workspace_root_ownership_lost' }),
      ]));
      expect(pause).toHaveBeenCalledWith('r1');
      expect(pause).toHaveBeenCalledWith('r2');
      await expect(controller.flush('r2')).rejects.toMatchObject({ code: 'workspace_root_ownership_lost' });
      expect(await controller.rehydrateFromSettings([definition, second])).toEqual(expect.arrayContaining([
        expect.objectContaining({ relationshipId: 'r1', state: 'paused', errorCode: 'workspace_root_ownership_lost' }),
        expect.objectContaining({ relationshipId: 'r2', state: 'paused', errorCode: 'workspace_root_ownership_lost' }),
      ]));
      expect(flush).not.toHaveBeenCalled();
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it.each(['completed', 'refused'] as const)('preserves a %s copy when source custody release fails', async outcome => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-copy-cleanup-'));
    const source = join(fixture, 'source');
    const target = join(fixture, 'target');
    await Promise.all([mkdir(source), mkdir(target)]);
    const roots = createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') });
    const retained = await roots.tryAcquire({ ownerId: 'linked-source', canonicalRoot: source, operation: 'bootstrap' });
    if ('kind' in retained) throw new Error('Expected source custody');
    const release = vi.fn(async () => {}).mockRejectedValueOnce(new Error('source custody release failed'));
    const refusal = Object.assign(new Error('target admission refused'), { code: 'workspace_root_in_use',
      requestId: 'copy-admission-request', effectAttempted: false,
      failureCause: { phase: 'workspace_sync.target.admission', errorClass: 'Error', errorCode: 'workspace_root_in_use' } });
    const operationId = 'copy-cleanup';
    const completed = { ...status, relationshipId: operationId, mode: 'copy_once' as const };
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({ copyOnce: async () => completed }),
      lifecycle: lifecycle(), localMachineId: 'm1',
      rootOwnershipManager: { tryAcquire: async input => {
        if (outcome === 'refused' && input.canonicalRoot === target) throw refusal;
        return await roots.tryAcquire(input);
      } },
      resolveWorkspaceRef: id => ({ machineId: 'm1', rootPath: id === 'a' ? source : target }),
      borrowLinkedSourceRoot: async () => ({ handle: retained, release }),
    });
    try {
      const copying = controller.copyOnce({ v: 1, operationId, controllerMachineId: 'm1',
        alphaWorkspaceRefId: 'a', betaWorkspaceRefId: 'b', contentPolicy: definition.contentPolicy });
      if (outcome === 'completed') await expect(copying).resolves.toMatchObject(completed);
      else await expect(copying).rejects.toBe(refusal);
      expect(release).toHaveBeenCalledOnce();
      await controller.shutdown();
      expect(release).toHaveBeenCalledTimes(2);
    } finally {
      await controller.shutdown().catch(() => undefined);
      await retained.release();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('borrows a retained spoke as a copy source without releasing its relationship fence', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-controller-spoke-copy-'));
    const root = join(fixture, 'spoke');
    await mkdir(root);
    const rootOwnershipManager = createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') });
    const retained = await rootOwnershipManager.tryAcquire({ ownerId: 'linked-spoke', canonicalRoot: root, operation: 'bootstrap' });
    if ('kind' in retained) throw new Error('Expected linked spoke custody');
    const releaseLoan = vi.fn(async () => undefined);
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({ copyOnce: vi.fn(async (operation) => ({ ...status, relationshipId: operation.operationId, mode: 'copy_once' })) }),
      lifecycle: lifecycle(),
      rootOwnershipManager,
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'spoke'
        ? { machineId: 'm1', rootPath: root }
        : { machineId: 'm2', rootPath: '/remote/target' },
      borrowLinkedSourceRoot: async () => ({ handle: retained, release: releaseLoan }),
    });
    try {
      await expect(controller.copyOnce({
        v: 1, operationId: 'copy-from-spoke', controllerMachineId: 'm1',
        alphaWorkspaceRefId: 'spoke', betaWorkspaceRefId: 'remote', contentPolicy: definition.contentPolicy,
      })).resolves.toMatchObject({ relationshipId: 'copy-from-spoke' });
      expect(releaseLoan).toHaveBeenCalledOnce();
      const overlap = await rootOwnershipManager.tryAcquire({ ownerId: 'other', canonicalRoot: root, operation: 'handoff' });
      expect(overlap).toMatchObject({ kind: 'overlap' });
    } finally {
      await controller.shutdown();
      await retained.release();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('drops borrowed hub participation when copy admission fails on its exclusive target', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-controller-copy-admission-'));
    const roots = { hub: join(fixture, 'hub'), relationshipTarget: join(fixture, 'b'), copyTarget: join(fixture, 'c') };
    await Promise.all(Object.values(roots).map(async (root) => await mkdir(root)));
    const rootOwnershipManager = createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') });
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter(),
      lifecycle: lifecycle(),
      rootOwnershipManager,
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: roots.hub }
        : { machineId: 'm1', rootPath: id === 'b' ? roots.relationshipTarget : roots.copyTarget },
      prepareRelationshipTarget: vi.fn(async () => undefined),
    });
    const heldTarget = await rootOwnershipManager.tryAcquire({
      ownerId: 'held-copy-target',
      canonicalRoot: roots.copyTarget,
      operation: 'handoff',
    });
    if ('kind' in heldTarget) throw new Error('copy target fixture unexpectedly overlapped');
    try {
      await controller.ensure(definition);
      await expect(controller.copyOnce({
        v: 1,
        operationId: 'copy-failed-admission',
        controllerMachineId: 'm1',
        alphaWorkspaceRefId: 'a',
        betaWorkspaceRefId: 'c',
        contentPolicy: definition.contentPolicy,
      })).rejects.toMatchObject({ code: 'workspace_root_in_use' });
      await controller.terminate(definition.relationshipId);

      const hubProbe = await rootOwnershipManager.tryAcquire({
        ownerId: 'hub-probe',
        canonicalRoot: roots.hub,
        operation: 'handoff',
      });
      expect(hubProbe).not.toHaveProperty('kind');
      if (!('kind' in hubProbe)) await hubProbe.release();
    } finally {
      await heldTarget.release();
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('exports a seed only for the exact active operation, source, policy, destination, and retained source fence', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-controller-seed-export-'));
    const sourceRoot = join(fixture, 'source');
    await mkdir(sourceRoot);
    const exportSource = vi.fn(async (canonicalSourcePath: string) => canonicalSourcePath);
    let sourceServerId = 'home-a';
    let controller!: WorkspaceSyncController;
    controller = new WorkspaceSyncController({
      adapter: completeAdapter(),
      lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localServerId: 'home-a',
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { serverId: sourceServerId, machineId: 'm1', rootPath: sourceRoot }
        : { serverId: 'home-a', machineId: 'm2', rootPath: '/remote/b' },
      prepareRelationshipTarget: async (_definition, _signal, _preparation, _admitted, seedRequestKey = '') => {
        // Only the value this copy's prepare carried opens its files; a request with another one is refused.
        await expect(controller.withAuthorizedSourceSeedExport({
          operationId: definition.relationshipId,
          sourceWorkspaceRefId: definition.alphaWorkspaceRefId,
          targetMachineId: 'm2',
          seedRequestKey: 'a'.repeat(64),
          contentPolicy: definition.contentPolicy,
        }, exportSource)).rejects.toMatchObject({ code: 'target_unavailable' });
        await expect(controller.withAuthorizedSourceSeedExport({
          operationId: definition.relationshipId,
          sourceWorkspaceRefId: definition.alphaWorkspaceRefId,
          targetMachineId: 'm2',
          seedRequestKey,
          contentPolicy: definition.contentPolicy,
        }, exportSource)).resolves.toBe(await realpath(sourceRoot));
        sourceServerId = 'home-b';
        await expect(controller.withAuthorizedSourceSeedExport({
          operationId: definition.relationshipId,
          sourceWorkspaceRefId: definition.alphaWorkspaceRefId,
          targetMachineId: 'm2',
          seedRequestKey,
          contentPolicy: definition.contentPolicy,
        }, exportSource)).rejects.toMatchObject({ code: 'workspace_machine_not_enrolled' });
        sourceServerId = 'home-a';
        await expect(controller.withAuthorizedSourceSeedExport({
          operationId: definition.relationshipId,
          sourceWorkspaceRefId: definition.alphaWorkspaceRefId,
          targetMachineId: 'wrong-machine',
          seedRequestKey,
          contentPolicy: definition.contentPolicy,
        }, exportSource)).rejects.toMatchObject({ code: 'target_unavailable' });
      },
    });
    try {
      await controller.ensure(definition, undefined, {
        transient: true,
        targetBootstrap: 'materialize_from_source_workspace',
      });
      expect(exportSource).toHaveBeenCalledOnce();
      await expect(controller.withAuthorizedSourceSeedExport({
        operationId: 'not-active',
        sourceWorkspaceRefId: definition.alphaWorkspaceRefId,
        targetMachineId: 'm2',
        seedRequestKey: 'a'.repeat(64),
        contentPolicy: definition.contentPolicy,
      }, exportSource)).rejects.toMatchObject({ code: 'relationship_not_ready' });
      expect(exportSource).toHaveBeenCalledOnce();
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('announces a remote handoff copy before scanning its admitted source', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-handoff-copy-progress-'));
    const rootOwnershipManager = createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') });
    const sourcePath = join(fixture, 'source');
    const operation = { v: 1 as const, operationId: 'handoff-copy', controllerMachineId: 'm1',
      alphaWorkspaceRefId: 'a', betaWorkspaceRefId: 'b', contentPolicy: definition.contentPolicy };
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter(), lifecycle: lifecycle(), localServerId: 'home-a', localMachineId: 'm1',
      resolveWorkspaceRef: id => id === 'a'
        ? { serverId: 'home-a', machineId: 'm1', rootPath: sourcePath }
        : { serverId: 'home-a', machineId: 'm2', rootPath: join(fixture, 'target') },
      rootOwnershipManager,
    });
    try {
      await mkdir(sourcePath);
      await writeFile(join(sourcePath, 'readme.txt'), 'workspace bytes');
      const sourceFence = await rootOwnershipManager.tryAcquire({ ownerId: operation.operationId,
        canonicalRoot: sourcePath, operation: 'handoff' });
      if ('kind' in sourceFence) throw new Error('Copy fixture could not acquire its source root');
      try {
        const transitions: string[] = [];
        const exportSource = async (root: string) => {
          transitions.push('source scan');
          return readFile(join(root, 'readme.txt'), 'utf8');
        };
        await controller.withSourceSeedAuthorization(operation, [sourceFence], async seedRequestKey => {
          const request = { operationId: operation.operationId, sourceWorkspaceRefId: 'a',
            targetMachineId: 'm2', seedRequestKey, contentPolicy: operation.contentPolicy };
          await expect(controller.withAuthorizedSourceSeedExport({ ...request, targetMachineId: 'm3' }, exportSource))
            .rejects.toMatchObject({ code: 'target_unavailable' });
          expect(transitions).toEqual([]);
          await expect(controller.withAuthorizedSourceSeedExport(request, exportSource)).resolves.toBe('workspace bytes');
          expect(transitions).toEqual(['copy started', 'source scan']);
        }, { onCopyStarted: () => { transitions.push('copy started'); } });
      } finally {
        await sourceFence.release();
      }
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('exports the admitted managed seed even when the same path exists on the controller', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-managed-seed-'));
    const visibleRoot = join(fixture, 'project');
    const guestRoot = join(fixture, 'guest', 'project');
    const controllerPayload = join(visibleRoot, 'seed.txt');
    const guestPayload = join(guestRoot, 'seed.txt');
    const source = { id: 'a', v: 2 as const, kind: 'managed' as const, serverId: 'home-a', managedId: 'sandbox',
      controller: { machineId: 'm1', installationId: 'installation' }, rootPath: visibleRoot, createdAtMs: 1 };
    const target = { serverId: 'home-a', machineId: 'm1', rootPath: join(fixture, 'copy') };
    const operation = { v: 1 as const, operationId: 'managed-seed', controllerMachineId: 'm1',
      alphaWorkspaceRefId: 'a', betaWorkspaceRefId: 'b', contentPolicy: definition.contentPolicy };
    const hostRootOwnership = createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'host-locks') });
    const guestRootOwnership = createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'guest-locks') });
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter(), lifecycle: lifecycle(), localServerId: 'home-a', localMachineId: 'm1',
      resolveWorkspaceRef: id => id === source.id ? source : target,
      rootOwnershipManager: hostRootOwnership,
    });
    try {
      await mkdir(visibleRoot);
      await mkdir(guestRoot, { recursive: true });
      await Promise.all([writeFile(controllerPayload, 'controller bytes'), writeFile(guestPayload, 'guest bytes')]);
      const guest = await guestRootOwnership.tryAcquire({ ownerId: operation.operationId, canonicalRoot: guestRoot, operation: 'handoff' });
      if ('kind' in guest) throw new Error('Guest fixture could not acquire its source root');
      const request = { operationId: operation.operationId, sourceWorkspaceRefId: source.id,
        targetMachineId: target.machineId, contentPolicy: operation.contentPolicy };
      try {
        await controller.withSourceSeedAuthorization(operation, [guest], async seedRequestKey => {
          const exportSource = (canonicalRoot: string) => readFile(join(canonicalRoot, 'seed.txt'), 'utf8');
          await expect(controller.withAuthorizedSourceSeedExport({ ...request, seedRequestKey }, exportSource)).resolves.toBe('guest bytes');
          await expect(controller.withAuthorizedSourceSeedExport({ ...request, seedRequestKey, sourceWorkspaceRefId: 'b' }, exportSource))
            .rejects.toMatchObject({ code: 'target_unavailable' });
        }, { managedSource: { workspace: source, ownership: guest } });
      } finally {
        await guest.release();
      }
      expect(await readFile(controllerPayload, 'utf8')).toBe('controller bytes');
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it.each(['keep_synced', 'keep_both_in_sync'] as const)('runs a lasting link whose first folder lives in a managed workspace (%s)', async mode => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-managed-link-'));
    const root = join(fixture, 'project');
    const guestDisk = join(fixture, 'guest');
    const source = { id: 'a', v: 2 as const, kind: 'managed' as const, serverId: 'home-a', managedId: 'server',
      controller: { machineId: 'm1', installationId: 'installation' }, rootPath: root, createdAtMs: 1 };
    const link = { ...definition, mode, controllerMachineId: 'm1' };
    const hostRoots = createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'host-locks') });
    const guestRoots = createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'guest-locks') });
    const opened: string[] = [];
    let controller!: WorkspaceSyncController;
    await Promise.all([mkdir(root), mkdir(guestDisk)]);
    await Promise.all([writeFile(join(root, 'seed.txt'), 'controller bytes'), writeFile(join(guestDisk, 'seed.txt'), 'guest bytes')]);
    let seeded: string | undefined;
    let saved = false;
    const recovered: string[] = [];
    controller = new WorkspaceSyncController({
      adapter: { ...completeAdapter(), ensure: async () => {
        for (const role of ['alpha', 'beta'] as const) {
          const stream = await controller.openExternalStream({ endpointId: deriveWorkspaceSyncEndpointId(link.relationshipId, role) });
          stream.destroy();
        }
        return { ...status, relationshipId: link.relationshipId };
      } },
      lifecycle: lifecycle(), localServerId: 'home-a', localMachineId: 'm1', rootOwnershipManager: hostRoots,
      resolveWorkspaceRef: id => id === source.id ? source : { serverId: 'home-a', machineId: 'm1', rootPath: root },
      prepareRelationshipTarget: async (_definition, _signal, _preparation, _admitted, seedRequestKey = '') => {
        const request = { operationId: link.relationshipId, sourceWorkspaceRefId: source.id, targetMachineId: 'm1', seedRequestKey, contentPolicy: link.contentPolicy };
        const read = (canonicalRoot: string) => readFile(join(canonicalRoot, 'seed.txt'), 'utf8');
        // Without the guest's own custody the controller's folder at the same path must never be read instead.
        await expect(controller.withAuthorizedSourceSeedExport(request, read)).rejects.toMatchObject({ code: 'workspace_machine_not_enrolled' });
        const ownership = await guestRoots.tryAcquire({ ownerId: link.relationshipId, canonicalRoot: guestDisk, operation: 'handoff' });
        if ('kind' in ownership) throw new Error('Guest fixture could not fence its root');
        try {
          seeded = await controller.withAuthorizedSourceSeedExport({ ...request, managedSource: { workspace: source, ownership } }, read);
        } finally { await ownership.release(); }
      },
      // Like the guest's own authority: only a saved link may be asked for an unfinished conflict there.
      recoverConflictResolutionAtTarget: async request => {
        if (request.targetWorkspaceRefId === source.id && !saved) {
          throw Object.assign(new Error('The guest holds nothing for this link yet'), { code: 'relationship_not_ready' });
        }
        recovered.push(request.targetWorkspaceRefId);
        return { status: 'settled' };
      },
      openManagedWorkspaceAgentStream: async (request, endpoint) => {
        expect(endpoint).toEqual(source);
        opened.push(`managed:${request.role}`);
        const stream = new PassThrough();
        return ownedLocalAgent(stream, vi.fn(async () => { stream.destroy(); }));
      },
      openLocalWorkspaceAgentStream: async request => {
        opened.push(`local:${request.role}`);
        const stream = new PassThrough();
        return ownedLocalAgent(stream, vi.fn(async () => { stream.destroy(); }));
      },
    });
    try {
      await controller.ensure({ ...link, enabled: true }, undefined, { transient: true, targetBootstrap: 'materialize_from_source_workspace' });
      await controller.flush(link.relationshipId);
      expect(seeded).toBe('guest bytes');
      expect(opened).toEqual(['managed:alpha', 'local:beta']);
      expect(recovered).not.toContain(source.id);
      saved = true;
      await controller.ensure({ ...link, enabled: true });
      expect(recovered).toContain(source.id);
      expect(await hostRoots.tryAcquire({ ownerId: 'contender', canonicalRoot: root, operation: 'sync' })).toMatchObject({ kind: 'overlap' });
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('keeps the managed copy source and a same-path controller target under their own root custody', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-managed-copy-'));
    const root = join(fixture, 'project');
    const guestDisk = join(fixture, 'guest');
    const source = { id: 'a', v: 2 as const, kind: 'managed' as const, serverId: 'home-a', managedId: 'sandbox',
      controller: { machineId: 'm1', installationId: 'installation' }, rootPath: root, createdAtMs: 1 };
    const target = { serverId: 'home-a', machineId: 'm1', rootPath: root };
    const operation = { v: 1 as const, operationId: 'managed-copy', controllerMachineId: 'm1',
      alphaWorkspaceRefId: 'a', betaWorkspaceRefId: 'b', contentPolicy: definition.contentPolicy };
    const hostRoots = createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'host-locks') });
    const guestRoots = createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'guest-locks') });
    const resolveWorkspaceRef = (id: string) => id === source.id ? source : target;
    let admission = true;
    let controller!: WorkspaceSyncController;
    let session: MutagenSessionSummaryV1 | null = null;
    let guestStream: PassThrough | undefined;
    const adapter = createWorkspaceSyncMutagenAdapter({ resolveWorkspaceRef, send: async command => {
      if (command.t === 'list') return { sessions: session ? [session] : [], nextCursor: null };
      if (command.t === 'terminate') { session = null; return null; }
      if (command.t === 'create') {
        const fromGuest = await controller.openExternalStream({ endpointId: new URL(command.session.alpha).hostname });
        expect(fromGuest).toBe(guestStream);
        const destination = await controller.openExternalStream({ endpointId: new URL(command.session.beta).hostname });
        expect(destination).not.toBe(guestStream);
        session = { identifier: 'native-managed-copy', name: command.session.name, labels: command.session.labels,
          alpha: { protocol: 'external', host: new URL(command.session.alpha).hostname, path: '', state: status.endpointStates.alpha },
          beta: { protocol: 'external', host: new URL(command.session.beta).hostname, path: '', state: status.endpointStates.beta },
          mode: command.session.mode, paused: true, status: 'watching', successfulCycles: 0, conflictCount: 0 };
      } else if (command.t === 'resume' && session) session = { ...session, paused: false };
      else if (command.t === 'flush' && session) session = { ...session, successfulCycles: 1 };
      else throw new Error(`Unexpected engine command ${command.t}`);
      return session;
    } });
    await mkdir(root);
    await mkdir(guestDisk);
    controller = new WorkspaceSyncController({
      adapter, lifecycle: lifecycle(), localServerId: 'home-a', localMachineId: 'm1',
      resolveWorkspaceRef, rootOwnershipManager: hostRoots,
      borrowLinkedSourceRoot: async (operationId, workspaceRefId) => {
        if (!admission || operationId !== operation.operationId || workspaceRefId !== source.id) return null;
        const custody = await guestRoots.tryAcquire({ ownerId: operationId, canonicalRoot: guestDisk, operation: 'handoff' });
        if ('kind' in custody) throw new Error('Guest fixture could not fence its root');
        return { handle: { ...custody, owner: { ...custody.owner, canonicalRoot: root } }, release: custody.release };
      },
      openManagedWorkspaceAgentStream: async (request, endpoint) => {
        expect(endpoint).toEqual(source);
        expect(request).toMatchObject({ operationId: operation.operationId, role: 'alpha', workspaceRefId: source.id });
        guestStream = new PassThrough();
        return ownedLocalAgent(guestStream, vi.fn(async () => { guestStream!.destroy(); }));
      },
      openLocalWorkspaceAgentStream: async request => {
        expect(request).toMatchObject({ operationId: operation.operationId, role: 'beta', workspaceRefId: 'b' });
        expect(await hostRoots.tryAcquire({ ownerId: 'contender', canonicalRoot: root, operation: 'sync' })).toMatchObject({ kind: 'overlap' });
        const stream = new PassThrough();
        return ownedLocalAgent(stream, vi.fn(async () => { stream.destroy(); }));
      },
    });
    try {
      await expect(controller.copyOnce(operation)).resolves.toMatchObject({ relationshipId: operation.operationId, conflictCount: 0 });
      expect(guestStream?.destroyed).toBe(true);
      const guestAfterCopy = await guestRoots.tryAcquire({ ownerId: 'after-copy', canonicalRoot: guestDisk, operation: 'handoff' });
      expect(guestAfterCopy).not.toHaveProperty('kind');
      if (!('kind' in guestAfterCopy)) await guestAfterCopy.release();
      admission = false;
      await expect(controller.copyOnce(operation)).rejects.toMatchObject({ code: 'workspace_machine_not_enrolled' });
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('releases all daemon-owned root custody even when sidecar shutdown fails', async () => {
    const lifecycleFailure = new Error('sidecar cleanup failed');
    const release = vi.fn(async () => undefined);
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter(),
      lifecycle: {
        start: vi.fn(async () => undefined),
        stop: vi.fn(async () => { throw lifecycleFailure; }),
      },
      rootOwnershipManager: { tryAcquire: vi.fn(async (owner) => ({
        owner: { ...owner, rootFingerprint: null },
        assertCurrentRootIdentity: async () => undefined,
        bindCurrentRootIdentity: vi.fn(async () => undefined),
        release,
      })) },
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: '/a' }
        : { machineId: 'm2', rootPath: '/b' },
    });

    await controller.ensure(definition);
    await expect(controller.shutdown()).rejects.toMatchObject({
      errors: [lifecycleFailure],
    });
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('settles every shutdown custody entry and retries only failed releases', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-controller-shutdown-custody-'));
    const hub = join(fixture, 'hub');
    const target = join(fixture, 'target');
    await Promise.all([mkdir(hub), mkdir(target)]);
    const rootOwnershipManager = createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') });
    const firstFailure = new Error('first root release failed');
    let rejectHubRelease = true;
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter(),
      lifecycle: lifecycle(),
      rootOwnershipManager: {
        tryAcquire: vi.fn(async (owner) => {
          const acquired = await rootOwnershipManager.tryAcquire(owner);
          if ('kind' in acquired || owner.canonicalRoot !== hub) return acquired;
          return {
            ...acquired,
            release: async () => {
              if (rejectHubRelease) {
                rejectHubRelease = false;
                throw firstFailure;
              }
              await acquired.release();
            },
          };
        }),
      },
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => ({ machineId: 'm1', rootPath: id === 'a' ? hub : target }),
    });
    try {
      await controller.ensure(definition);
      await expect(controller.shutdown()).rejects.toMatchObject({ errors: [firstFailure] });
      const targetAfterFailure = await rootOwnershipManager.tryAcquire({ ownerId: 'target-probe', canonicalRoot: target, operation: 'handoff' });
      expect(targetAfterFailure).not.toHaveProperty('kind');
      if (!('kind' in targetAfterFailure)) await targetAfterFailure.release();
      const hubBeforeRetry = await rootOwnershipManager.tryAcquire({ ownerId: 'hub-before-retry', canonicalRoot: hub, operation: 'handoff' });
      expect(hubBeforeRetry).toMatchObject({ kind: 'overlap' });

      await expect(controller.shutdown()).resolves.toBeUndefined();
      const hubAfterRetry = await rootOwnershipManager.tryAcquire({ ownerId: 'hub-after-retry', canonicalRoot: hub, operation: 'handoff' });
      expect(hubAfterRetry).not.toHaveProperty('kind');
      if (!('kind' in hubAfterRetry)) await hubAfterRetry.release();
    } finally {
      await controller.shutdown().catch(() => undefined);
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('retains relationship root custody when terminate cleanup fails and retries it on the next terminate', async () => {
    const cleanupFailure = new Error('relationship root release failed');
    const release = vi.fn()
      .mockRejectedValueOnce(cleanupFailure)
      .mockResolvedValueOnce(undefined);
    const adapter = completeAdapter();
    const controller = new WorkspaceSyncController({
      adapter,
      lifecycle: lifecycle(),
      rootOwnershipManager: {
        tryAcquire: vi.fn(async (owner) => ({
          owner: { ...owner, rootFingerprint: null },
          assertCurrentRootIdentity: async () => undefined,
          bindCurrentRootIdentity: vi.fn(async () => undefined),
          release,
        })),
      },
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: '/a' }
        : { machineId: 'm2', rootPath: '/b' },
    });
    await controller.ensure(definition);

    await expect(controller.terminate(definition.relationshipId)).rejects.toBe(cleanupFailure);
    await expect(controller.terminate(definition.relationshipId)).resolves.toBeUndefined();
    expect(release).toHaveBeenCalledTimes(2);
    expect(adapter.terminate).toHaveBeenCalledTimes(2);
  });

  it('reports the blocked endpoint and retains partial custody when root release also fails', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-controller-partial-root-'));
    const hub = join(fixture, 'hub');
    const target = join(fixture, 'target');
    await Promise.all([mkdir(hub), mkdir(target)]);
    const rootOwnershipManager = createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') });
    const cleanupFailure = new Error('partial root release failed');
    let rejectHubRelease = true;
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter(),
      lifecycle: lifecycle(),
      rootOwnershipManager: {
        tryAcquire: vi.fn(async (owner) => {
          if (owner.canonicalRoot === target) {
            return {
              kind: 'overlap' as const,
              existing: {
                ownerId: 'other',
                canonicalRoot: target,
                operation: 'sync' as const,
                rootFingerprint: null,
              },
            };
          }
          const result = await rootOwnershipManager.tryAcquire(owner);
          if ('kind' in result) return result;
          return {
            ...result,
            release: async () => {
              if (rejectHubRelease) {
                rejectHubRelease = false;
                throw cleanupFailure;
              }
              await result.release();
            },
          };
        }),
      },
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => ({ machineId: 'm1', rootPath: id === 'a' ? hub : target }),
    });
    try {
      await expect(controller.ensure(definition)).rejects.toMatchObject({ code: 'workspace_root_in_use', role: 'beta' });
      const beforeRetry = await rootOwnershipManager.tryAcquire({ ownerId: 'probe-before-retry', canonicalRoot: hub, operation: 'handoff' });
      expect(beforeRetry).toMatchObject({ kind: 'overlap' });
      await expect(controller.shutdown()).resolves.toBeUndefined();
      const afterRetry = await rootOwnershipManager.tryAcquire({ ownerId: 'probe-after-retry', canonicalRoot: hub, operation: 'handoff' });
      expect(afterRetry).not.toHaveProperty('kind');
      if (!('kind' in afterRetry)) await afterRetry.release();
    } finally {
      await controller.shutdown().catch(() => undefined);
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('rejects a git_worktree relationship with the canonical typed outcome when Git is unavailable', async () => {
    const ensure = vi.fn(async () => status);
    const prepareRelationshipTarget = vi.fn(async () => undefined);
    const managerLifecycle = lifecycle();
    const probeGitRuntimeDependency = vi.fn(async () => false);
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({ ensure }), lifecycle: managerLifecycle, rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1', resolveWorkspaceRef: fixtureWorkspaceRef,
      prepareRelationshipTarget, probeGitRuntimeDependency,
    });

    await expect(controller.ensure(gitWorktreeDefinition)).rejects.toMatchObject({ code: 'git_selection_unavailable' });
    await expect(controller.copyOnce({
      v: 1 as const,
      operationId: 'copy-git',
      controllerMachineId: 'm1',
      alphaWorkspaceRefId: 'a',
      betaWorkspaceRefId: 'b',
      contentPolicy: gitWorktreeDefinition.contentPolicy,
    })).rejects.toMatchObject({ code: 'git_selection_unavailable' });
    expect(probeGitRuntimeDependency).toHaveBeenCalledTimes(2);
    expect(prepareRelationshipTarget).not.toHaveBeenCalled();
    expect(managerLifecycle.start).not.toHaveBeenCalled();
    expect(ensure).not.toHaveBeenCalled();
  });

  it('rejects persisted git_worktree rehydration without target, root, or enabled runtime work', async () => {
    const prepareRelationshipTarget = vi.fn(async () => undefined);
    const managerLifecycle = lifecycle();
    const ownership = rootOwnership();
    const adapter = completeAdapter();
    const controller = new WorkspaceSyncController({
      adapter, lifecycle: managerLifecycle, rootOwnershipManager: ownership,
      localMachineId: 'm1', resolveWorkspaceRef: (id) => ({ machineId: 'm1', rootPath: `/${id}` }),
      prepareRelationshipTarget, probeGitRuntimeDependency: vi.fn(async () => false),
    });

    await expect(controller.rehydrateFromSettings([gitWorktreeDefinition])).rejects.toMatchObject({ code: 'git_selection_unavailable' });
    expect(prepareRelationshipTarget).not.toHaveBeenCalled();
    expect(ownership.tryAcquire).not.toHaveBeenCalled();
    expect(managerLifecycle.start).toHaveBeenCalledOnce();
    expect(adapter.rehydrate).toHaveBeenCalledWith([gitWorktreeDefinition], undefined, new Set(['r1']), new Set());
    expect(adapter.ensure).not.toHaveBeenCalled();
  });

  it('pauses an existing disabled runtime even when every enabled relationship requires unavailable Git', async () => {
    const disabled = {
      ...definition,
      relationshipId: 'disabled-persisted',
      enabled: false,
    };
    const enabledGit = {
      ...gitWorktreeDefinition,
      relationshipId: 'enabled-git',
      alphaWorkspaceRefId: 'git-a',
      betaWorkspaceRefId: 'git-b',
    };
    const commands: string[] = [];
    const persistedSession = (paused: boolean) => ({
      identifier: 'mutagen-disabled-persisted',
      name: disabled.relationshipId,
      labels: {
        'external.owner': 'happier-workspace-sync',
        'external.relationship_id': disabled.relationshipId,
        'external.endpoint_role': 'alpha|beta',
        'external.schema': 'workspace-sync-v1',
        'external.policy_digest': disabled.contentPolicy.policyDigest,
        'external.alpha_workspace_ref_id': disabled.alphaWorkspaceRefId,
        'external.beta_workspace_ref_id': disabled.betaWorkspaceRefId,
        'external.controller_machine_id': disabled.controllerMachineId,
        'external.operation_kind': 'relationship',
        'external.policy_selection': 'all_files',
      },
      alpha: { protocol: 'external', host: deriveWorkspaceSyncEndpointId(disabled.relationshipId, 'alpha'), path: '', state: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 } },
      beta: { protocol: 'external', host: deriveWorkspaceSyncEndpointId(disabled.relationshipId, 'beta'), path: '', state: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 } },
      mode: 'one-way-safe',
      paused,
      status: 'watching',
      successfulCycles: 1,
      conflictCount: 0,
    });
    const send = vi.fn(async (command: { t: string }) => {
      commands.push(command.t);
      if (command.t === 'list') return { sessions: [persistedSession(false)], nextCursor: null };
      if (command.t === 'pause') return persistedSession(true);
      throw new Error(`unexpected Mutagen command: ${command.t}`);
    });
    const adapter = createWorkspaceSyncMutagenAdapter({
      send,
      createRequestId: () => 'request-1',
      resolveWorkspaceRef: async (id) => fixtureWorkspaceRef(id),
    });
    const ownership = rootOwnership();
    const prepareRelationshipTarget = vi.fn(async () => undefined);
    const controller = new WorkspaceSyncController({
      adapter,
      lifecycle: lifecycle(),
      rootOwnershipManager: ownership,
      localMachineId: 'm1',
      resolveWorkspaceRef: fixtureWorkspaceRef,
      prepareRelationshipTarget,
      probeGitRuntimeDependency: vi.fn(async () => false),
    });

    await expect(controller.rehydrateFromSettings([disabled, enabledGit])).resolves.toEqual([
      expect.objectContaining({
        relationshipId: enabledGit.relationshipId,
        state: 'error',
        errorCode: 'git_selection_unavailable',
      }),
      expect.objectContaining({ relationshipId: disabled.relationshipId, state: 'paused' }),
    ]);
    expect(commands).toEqual(['list', 'list', 'pause']);
    expect(prepareRelationshipTarget).not.toHaveBeenCalled();
  });

  it('fences a disabled local root before runtime transition and publishes only after releasing it', async () => {
    const events: string[] = [];
    const disabled = { ...definition, relationshipId: 'disabled-ordered', enabled: false };
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({
        rehydrate: vi.fn(async () => { events.push('runtime-transition'); return []; }),
      }),
      lifecycle: lifecycle(),
      rootOwnershipManager: {
        tryAcquire: vi.fn(async (owner) => {
          events.push('fence');
          return {
            owner: { ...owner, rootFingerprint: null },
            assertCurrentRootIdentity: async () => undefined,
            bindCurrentRootIdentity: vi.fn(async () => undefined),
            release: vi.fn(async () => { events.push('release'); }),
          };
        }),
      },
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: '/a' }
        : { machineId: 'm2', rootPath: '/b' },
      onStatusPublished: () => { events.push('publish'); },
    });

    await expect(controller.rehydrateFromSettings([disabled])).resolves.toEqual([
      expect.objectContaining({ relationshipId: disabled.relationshipId, state: 'paused' }),
    ]);
    expect(events).toEqual(['fence', 'runtime-transition', 'release', 'publish']);
  });

  it('removes a stale persisted runtime before rejecting an all-Git settings snapshot when Git is unavailable', async () => {
    const commands: Array<{ t: string; sessionIdentifier?: string }> = [];
    const stale = {
      identifier: 'mutagen-removed',
      name: 'removed',
      labels: {
        'external.owner': 'happier-workspace-sync',
        'external.relationship_id': 'removed',
        'external.endpoint_role': 'alpha|beta',
        'external.schema': 'workspace-sync-v1',
        'external.policy_digest': definition.contentPolicy.policyDigest,
        'external.alpha_workspace_ref_id': definition.alphaWorkspaceRefId,
        'external.beta_workspace_ref_id': definition.betaWorkspaceRefId,
        'external.controller_machine_id': definition.controllerMachineId,
        'external.operation_kind': 'relationship',
        'external.policy_selection': 'all_files',
      },
      alpha: { protocol: 'external', host: deriveWorkspaceSyncEndpointId('removed', 'alpha'), path: '', state: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 } },
      beta: { protocol: 'external', host: deriveWorkspaceSyncEndpointId('removed', 'beta'), path: '', state: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 } },
      mode: 'one-way-safe',
      paused: false,
      status: 'watching',
      successfulCycles: 1,
      conflictCount: 0,
    };
    const send = vi.fn(async (command: { t: string; sessionIdentifier?: string }) => {
      commands.push(command);
      if (command.t === 'list') return { sessions: [stale], nextCursor: null };
      if (command.t === 'terminate') return null;
      throw new Error(`unexpected Mutagen command: ${command.t}`);
    });
    const adapter = createWorkspaceSyncMutagenAdapter({
      send,
      createRequestId: () => 'request-1',
      resolveWorkspaceRef: async (id) => fixtureWorkspaceRef(id),
    });
    const ownership = rootOwnership();
    const prepareRelationshipTarget = vi.fn(async () => undefined);
    const controller = new WorkspaceSyncController({
      adapter,
      lifecycle: lifecycle(),
      rootOwnershipManager: ownership,
      localMachineId: 'm1',
      resolveWorkspaceRef: fixtureWorkspaceRef,
      prepareRelationshipTarget,
      probeGitRuntimeDependency: vi.fn(async () => false),
    });

    await expect(controller.rehydrateFromSettings([gitWorktreeDefinition])).rejects.toMatchObject({
      code: 'git_selection_unavailable',
    });
    expect(commands.map(({ t, sessionIdentifier }) => [t, sessionIdentifier])).toEqual([
      ['list', undefined],
      ['list', undefined],
      ['terminate', stale.identifier],
    ]);
    expect(ownership.tryAcquire).not.toHaveBeenCalled();
    expect(prepareRelationshipTarget).not.toHaveBeenCalled();
  });

  it('rejects a recovered git_worktree copy operation before reacquiring roots or dispatching it', async () => {
    const operation = {
      v: 1 as const,
      operationId: 'copy-git-recovered',
      controllerMachineId: 'm1',
      alphaWorkspaceRefId: 'a',
      betaWorkspaceRefId: 'b',
      contentPolicy: gitWorktreeDefinition.contentPolicy,
    };
    const ownership = rootOwnership();
    const adapter = completeAdapter({
      discoverCopyOnceRecoveries: vi.fn(async () => [operation]),
      rehydrate: vi.fn(async () => []),
    });
    const recoverCopyOnceTarget = vi.fn(async () => ({ release: vi.fn(async () => undefined) }));
    const controller = new WorkspaceSyncController({
      adapter, lifecycle: lifecycle(), rootOwnershipManager: ownership, localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a' ? { machineId: 'm1', rootPath: '/a' } : { machineId: 'm2', rootPath: '/b' },
      recoverCopyOnceTarget, probeGitRuntimeDependency: vi.fn(async () => false),
    });

    await expect(controller.rehydrateFromSettings([])).rejects.toMatchObject({ code: 'git_selection_unavailable' });
    expect(ownership.tryAcquire).not.toHaveBeenCalled();
    expect(recoverCopyOnceTarget).not.toHaveBeenCalled();
    expect(adapter.copyOnce).not.toHaveBeenCalled();
  });

  it('keeps an all_files relationship usable while the Git runtime dependency is unavailable', async () => {
    const ensure = vi.fn(async () => status);
    const probeGitRuntimeDependency = vi.fn(async () => false);
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({ ensure }), lifecycle: lifecycle(), rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1', resolveWorkspaceRef: fixtureWorkspaceRef,
      probeGitRuntimeDependency,
    });

    await expect(controller.ensure(definition)).resolves.toMatchObject({ relationshipId: 'r1' });
    await expect(controller.rehydrateFromSettings([definition])).resolves.toMatchObject([{ relationshipId: 'r1' }]);
    expect(probeGitRuntimeDependency).not.toHaveBeenCalled();
    expect(ensure).toHaveBeenCalledTimes(1);
  });

  it('rehydrates all_files relationships while reporting only git_worktree as unavailable', async () => {
    const allFilesStatus = {
      ...status,
      relationshipId: 'all-files',
      alphaPath: '/all-files-a',
      betaPath: '/all-files-b',
    };
    const allFilesDefinition = {
      ...definition,
      relationshipId: 'all-files',
      alphaWorkspaceRefId: 'all-files-a',
      betaWorkspaceRefId: 'all-files-b',
    };
    const gitDefinition = {
      ...gitWorktreeDefinition,
      relationshipId: 'git-files',
      alphaWorkspaceRefId: 'git-files-a',
      betaWorkspaceRefId: 'git-files-b',
    };
    const rehydrate = vi.fn(async (relationships: readonly WorkspaceSyncRelationshipV1[]) => relationships.map((relationship) => ({
      ...status,
      relationshipId: relationship.relationshipId,
      alphaPath: `/${relationship.alphaWorkspaceRefId}`,
      betaPath: `/${relationship.betaWorkspaceRefId}`,
    })));
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({ rehydrate }), lifecycle: lifecycle(), rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1', resolveWorkspaceRef: fixtureWorkspaceRef,
      probeGitRuntimeDependency: vi.fn(async () => false),
    });

    await expect(controller.rehydrateFromSettings([allFilesDefinition, gitDefinition])).resolves.toEqual([
      allFilesStatus,
      expect.objectContaining({
        relationshipId: 'git-files',
        state: 'error',
        errorCode: 'git_selection_unavailable',
      }),
    ]);
    // The engine keeps the history of the link that waits for Git.
    expect(rehydrate).toHaveBeenCalledWith([allFilesDefinition, gitDefinition], undefined, new Set(['git-files']), new Set());
  });

  it('resolves the Git runtime dependency through the canonical SCM command owner by default', async () => {
    const ensure = vi.fn(async () => status);
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({ ensure }), lifecycle: lifecycle(), rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1', resolveWorkspaceRef: fixtureWorkspaceRef,
    });
    const originalPath = process.env.PATH;
    process.env.PATH = '';
    try {
      await expect(controller.ensure(gitWorktreeDefinition)).rejects.toMatchObject({ code: 'git_selection_unavailable' });
    } finally {
      process.env.PATH = originalPath;
    }
    expect(ensure).not.toHaveBeenCalled();
    await expect(controller.ensure(gitWorktreeDefinition)).resolves.toMatchObject({ relationshipId: 'r1' });
  });

  it('admits a 33rd valid relationship without an arbitrary controller count limit', async () => {
    const ensure = vi.fn(async (next: typeof definition) => ({ ...status, relationshipId: next.relationshipId }));
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({ ensure }), lifecycle: lifecycle(), rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1', resolveWorkspaceRef: fixtureWorkspaceRef,
    });
    const relationships = Array.from({ length: 33 }, (_, index) => ({
      ...definition,
      relationshipId: `r${index + 1}`,
      alphaWorkspaceRefId: `a${index + 1}`,
      betaWorkspaceRefId: `b${index + 1}`,
    }));

    const admitted: WorkspaceSyncStatusV1[] = [];
    for (const next of relationships) admitted.push(await controller.ensure(next));
    expect(admitted).toHaveLength(33);
    expect(ensure).toHaveBeenCalledTimes(33);
    await controller.shutdown();
  });

  it('pauses Mutagen and releases custody when a mutation detects lost root identity', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-controller-flush-loss-'));
    const rootPath = join(fixture, 'root');
    await mkdir(rootPath);
    const rootOwnershipManager = createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') });
    const pause = vi.fn(async () => ({ ...status, state: 'paused' as const }));
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({ pause }), lifecycle: lifecycle(), localMachineId: 'm1',
      rootOwnershipManager,
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath }
        : { machineId: 'm2', rootPath: '/remote/b' },
    });
    try {
      await controller.ensure(definition);
      await rename(rootPath, join(fixture, 'old-root'));
      await mkdir(rootPath);
      await expect(controller.flush('r1')).rejects.toMatchObject({ code: 'workspace_root_ownership_lost' });
      expect(pause).toHaveBeenCalledWith('r1');
      const replacement = await rootOwnershipManager.tryAcquire({ ownerId: 'replacement-probe', canonicalRoot: rootPath, operation: 'handoff' });
      expect(replacement).not.toHaveProperty('kind');
      if (!('kind' in replacement)) await replacement.release();
      await controller.terminate('r1');
    } finally {
      await controller.shutdown().catch(() => undefined);
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('serializes bind-detected loss behind an in-flight mutation, then reacquires through canonical ensure before resume', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-controller-queued-loss-'));
    const rootPath = join(fixture, 'root');
    await mkdir(rootPath);
    const rootOwnershipManager = createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') });
    const order: string[] = [];
    let finishFlush!: () => void;
    const flushGate = new Promise<void>((resolve) => { finishFlush = resolve; });
    let acquisition = 0;
    const tryAcquire = vi.fn(async (owner) => {
      acquisition += 1;
      const currentAcquisition = acquisition;
      const acquired = await rootOwnershipManager.tryAcquire(owner);
      if ('kind' in acquired) return acquired;
      return {
        ...acquired,
        release: async () => {
          order.push(currentAcquisition === 1 ? 'release-old' : 'release-fresh');
          await acquired.release();
        },
      };
    });
    const pause = vi.fn(async () => { order.push('pause'); return { ...status, state: 'paused' as const }; });
    const ensure = vi.fn(async () => { order.push('ensure'); return status; });
    const resume = vi.fn(async () => { order.push('resume-direct'); return status; });
    const flush = vi.fn(async () => {
      order.push('flush-start');
      await flushGate;
      order.push('flush-end');
      return status;
    });
    const prepareRelationshipTarget = vi.fn(async () => { order.push('prepare-target'); });
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({ pause, ensure, resume, flush }),
      lifecycle: lifecycle(),
      rootOwnershipManager: { tryAcquire },
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath }
        : { machineId: 'm2', rootPath: '/remote/b' },
      prepareRelationshipTarget,
    });
    try {
      await controller.ensure(definition);
      order.length = 0;
      const flushing = controller.flush('r1');
      await vi.waitFor(() => expect(order).toEqual(['flush-start']));
      expect(order).toEqual(['flush-start']);
      expect(pause).not.toHaveBeenCalled();

      await rename(rootPath, join(fixture, 'old-root'));
      await mkdir(rootPath);

      const losingFlush = controller.flush('r1');
      const losingFlushResult = expect(losingFlush).rejects.toMatchObject({ code: 'workspace_root_ownership_lost' });

      finishFlush();
      await flushing;
      await losingFlushResult;
      expect(order).toEqual(['flush-start', 'flush-end', 'pause', 'release-old']);

      await controller.resume('r1');
      expect(tryAcquire).toHaveBeenCalledTimes(2);
      expect(prepareRelationshipTarget).toHaveBeenCalledTimes(2);
      expect(ensure).toHaveBeenCalledTimes(2);
      expect(resume).not.toHaveBeenCalled();
      expect(order.slice(-2)).toEqual(['prepare-target', 'ensure']);
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('retains copy_once root authority after an indeterminate dispatch and releases it only after terminal retry', async () => {
    const release = vi.fn(async () => undefined);
    const tryAcquire = vi.fn(async (owner) => ({
      owner: { ...owner, rootFingerprint: null },
      assertCurrentRootIdentity: async () => undefined,
      bindCurrentRootIdentity: vi.fn(async () => undefined),
      release,
    }));
    const copyOnce = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('result lost'), { code: 'indeterminate' }))
      .mockResolvedValueOnce({ ...status, relationshipId: 'copy-1', mode: 'copy_once' as const });
    const get = vi.fn(async () => ({ ...status, relationshipId: 'copy-1', mode: 'copy_once' as const }));
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({ copyOnce, get }),
      lifecycle: lifecycle(),
      rootOwnershipManager: { tryAcquire },
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: `/tmp/controller-copy-${process.pid}` }
        : { machineId: 'm2', rootPath: '/remote/b' },
    });
    const operation = {
      v: 1 as const,
      operationId: 'copy-1',
      controllerMachineId: 'm1',
      alphaWorkspaceRefId: 'a',
      betaWorkspaceRefId: 'b',
      contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) },
    };

    await expect(controller.copyOnce(operation)).rejects.toMatchObject({ code: 'indeterminate' });
    expect(release).not.toHaveBeenCalled();
    await expect(controller.get('copy-1')).resolves.toMatchObject({ relationshipId: 'copy-1', mode: 'copy_once' });
    expect(release).not.toHaveBeenCalled();

    await expect(controller.copyOnce(operation)).resolves.toMatchObject({ relationshipId: 'copy-1', mode: 'copy_once' });
    expect(tryAcquire).toHaveBeenCalledOnce();
    expect(copyOnce).toHaveBeenCalledTimes(2);
    expect(release).toHaveBeenCalledOnce();
  });

  it.each(['Copy', 'link'] as const)('preserves the native %s refusal when the root ownership filesystem also refuses release', async operation => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-copy-release-'));
    const sourceRoot = join(fixture, 'source');
    const lockDirectory = join(fixture, 'locks');
    const parkedLocks = join(fixture, 'parked-locks');
    await mkdir(sourceRoot);
    const failureCause = { phase: 'workspace_sync.copy.native', errorClass: 'Error', errorCode: 'stream_limit', httpStatus: null };
    const refusal = Object.assign(new Error('Too many native streams'), { code: 'stream_limit', effectAttempted: false, failureCause });
    const resolveWorkspaceRef = (id: string) => id === 'a'
      ? { machineId: 'm1', rootPath: sourceRoot } : { machineId: 'm2', rootPath: '/remote/target' };
    let locksParked = false;
    const controller = new WorkspaceSyncController({ lifecycle: lifecycle(), localMachineId: 'm1', resolveWorkspaceRef,
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory }),
      adapter: createWorkspaceSyncMutagenAdapter({ resolveWorkspaceRef, send: async command => {
        if (command.t !== 'list') throw new Error('Refusal must precede native admission');
        if (locksParked) return { sessions: [], nextCursor: null };
        await rename(lockDirectory, parkedLocks);
        locksParked = true;
        await writeFile(lockDirectory, 'obstruct the next lock-directory access');
        throw refusal;
      } }),
    });
    try {
      const outcome = operation === 'Copy' ? controller.copyOnce({ v: 1, operationId: 'copy-refused', controllerMachineId: 'm1',
        alphaWorkspaceRefId: 'a', betaWorkspaceRefId: 'b', contentPolicy: definition.contentPolicy }) : controller.ensure(definition);
      await expect(outcome).rejects.toMatchObject({ code: 'stream_limit', effectAttempted: false, failureCause });
      if (operation === 'Copy') await expect(controller.rehydrateFromSettings([])).resolves.toEqual([]);
    } finally {
      if (locksParked) {
        await rm(lockDirectory, { force: true });
        await rename(parkedLocks, lockDirectory);
      }
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('retains copy_once runtime and root custody when the operation and required termination both fail', async () => {
    const operationError = Object.assign(new Error('flush failed'), { code: 'engine_error' });
    const cleanupError = Object.assign(new Error('termination acknowledgement unavailable'), { code: 'agent_unavailable' });
    const operationId = 'copy-dual-failure';
    let terminateAttempts = 0;
    const genericSession = (overrides: Record<string, unknown> = {}) => ({
      identifier: 'mutagen-copy-dual-failure',
      name: operationId,
      labels: {
        'external.owner': 'happier-workspace-sync',
        'external.relationship_id': operationId,
        'external.endpoint_role': 'alpha|beta',
        'external.schema': 'workspace-sync-v1',
        'external.policy_digest': computeWorkspaceSyncPolicyDigest(policy),
        'external.alpha_workspace_ref_id': 'a',
        'external.beta_workspace_ref_id': 'b',
        'external.controller_machine_id': 'm1',
        'external.operation_kind': 'copy_once',
        'external.policy_selection': 'all_files',
      },
      alpha: { protocol: 'external', host: deriveWorkspaceSyncEndpointId(operationId, 'alpha'), path: '', state: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 } },
      beta: { protocol: 'external', host: deriveWorkspaceSyncEndpointId(operationId, 'beta'), path: '', state: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 } },
      mode: 'one-way-safe',
      paused: false,
      status: 'watching',
      successfulCycles: 0,
      conflictCount: 0,
      ...overrides,
    });
    const send = vi.fn(async (command: { t: string }) => {
      if (command.t === 'list') return { sessions: [], nextCursor: null };
      if (command.t === 'create') return genericSession({ paused: true, status: 'disconnected' });
      if (command.t === 'flush') throw operationError;
      if (command.t === 'terminate') {
        terminateAttempts += 1;
        if (terminateAttempts === 1) throw cleanupError;
        return null;
      }
      return genericSession();
    });
    const adapter = createWorkspaceSyncMutagenAdapter({
      send,
      createRequestId: () => 'request-1',
      resolveWorkspaceRef: async (id) => ({ machineId: id === 'a' ? 'm1' : 'm2', rootPath: `/${id}` }),
    });
    const release = vi.fn(async () => undefined);
    const controller = new WorkspaceSyncController({
      adapter,
      lifecycle: lifecycle(),
      rootOwnershipManager: { tryAcquire: vi.fn(async (owner) => ({
        owner: { ...owner, rootFingerprint: null },
        assertCurrentRootIdentity: async () => undefined,
        bindCurrentRootIdentity: vi.fn(async () => undefined),
        release,
      })) },
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => ({ machineId: id === 'a' ? 'm1' : 'm2', rootPath: `/${id}` }),
    });
    const operation = {
      v: 1 as const,
      operationId,
      controllerMachineId: 'm1',
      alphaWorkspaceRefId: 'a',
      betaWorkspaceRefId: 'b',
      contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) },
    };

    const first = await controller.copyOnce(operation).catch((error: unknown) => error);
    expect(first).toMatchObject({ code: 'indeterminate', cause: operationError, cleanupError });
    expect(release).not.toHaveBeenCalled();

    await expect(controller.terminate(operationId)).resolves.toBeUndefined();
    expect(terminateAttempts).toBe(2);
    expect(release).toHaveBeenCalledOnce();
  });

  it('uses carried copy_once custody without reacquiring or releasing its exact root', async () => {
    const carriedRelease = vi.fn(async () => undefined);
    const carried = Object.freeze({
      owner: {
        ownerId: 'copy-carried',
        canonicalRoot: `/tmp/controller-copy-carried-${process.pid}`,
        operation: 'handoff' as const,
        rootFingerprint: null,
      },
      assertCurrentRootIdentity: async () => undefined,
      bindCurrentRootIdentity: vi.fn(async () => undefined),
      release: carriedRelease,
    });
    const tryAcquire = vi.fn(async () => ({
      kind: 'overlap' as const,
      existing: carried.owner,
    }));
    const copyOnce = vi.fn(async () => ({
      ...status,
      relationshipId: 'copy-carried',
      mode: 'copy_once' as const,
    }));
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({ copyOnce }),
      lifecycle: lifecycle(),
      rootOwnershipManager: { tryAcquire },
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: carried.owner.canonicalRoot }
        : { machineId: 'm2', rootPath: '/remote/b' },
    });
    const operation = {
      v: 1 as const,
      operationId: 'copy-carried',
      controllerMachineId: 'm1',
      alphaWorkspaceRefId: 'a',
      betaWorkspaceRefId: 'b',
      contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) },
    };

    await expect(controller.copyOnce(operation, undefined, [carried])).resolves.toMatchObject({
      relationshipId: 'copy-carried',
    });
    expect(tryAcquire).not.toHaveBeenCalled();
    expect(carried.bindCurrentRootIdentity).toHaveBeenCalledOnce();
    expect(carriedRelease).not.toHaveBeenCalled();
    await controller.shutdown();
    expect(carriedRelease).not.toHaveBeenCalled();
  });

  it('closes and denies endpoint ingress when admission detects lost root identity', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-controller-ingress-'));
    const rootPath = join(fixture, 'root');
    await mkdir(rootPath);
    const rootOwnershipManager = createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') });
    const agentStream = new PassThrough();
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({ pause: vi.fn(async () => ({ ...status, state: 'paused' as const })) }),
      lifecycle: lifecycle(),
      rootOwnershipManager,
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath }
        : { machineId: 'm2', rootPath: '/remote/b' },
      openLocalWorkspaceAgentStream: vi.fn(async () => ownedLocalAgent(agentStream)),
    });
    try {
      await controller.ensure(definition);
      await rename(rootPath, join(fixture, 'old-root'));
      await mkdir(rootPath);
      await expect(controller.openExternalStream({
        endpointId: deriveWorkspaceSyncEndpointId('r1', 'alpha'),
      })).rejects.toMatchObject({ code: 'workspace_root_ownership_lost' });
      expect(agentStream.destroyed).toBe(false);
      const replacement = await rootOwnershipManager.tryAcquire({ ownerId: 'replacement-probe', canonicalRoot: rootPath, operation: 'handoff' });
      expect(replacement).not.toHaveProperty('kind');
      if (!('kind' in replacement)) await replacement.release();
      await expect(controller.openExternalStream({
        endpointId: deriveWorkspaceSyncEndpointId('r1', 'alpha'),
      })).rejects.toMatchObject({ code: 'workspace_root_ownership_lost' });
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('rehydrates enabled relationships from settings without persisted Mutagen IDs', async () => {
    const events: string[] = [];
    const ensure = vi.fn(async () => status);
    const rehydrate = vi.fn(async () => { events.push('rehydrate'); return []; });
    const lifecycleOwner = lifecycle();
    lifecycleOwner.start.mockImplementation(async () => { events.push('start'); });
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({ ensure, rehydrate }), lifecycle: lifecycleOwner, localMachineId: 'm1',
      prepareRelationshipTarget: vi.fn(async () => { events.push('target'); }),
      rootOwnershipManager: {
        tryAcquire: vi.fn(async (owner) => {
          events.push('fence');
          return {
            owner: { ...owner, rootFingerprint: null },
            assertCurrentRootIdentity: async () => undefined,
            bindCurrentRootIdentity: vi.fn(async () => undefined),
            release: vi.fn(async () => undefined),
          };
        }),
      },
      resolveWorkspaceRef: (id) => ({ machineId: 'm1', rootPath: `/${id}` }),
    });
    await controller.rehydrateFromSettings([definition]);
    expect(events.slice(0, 5)).toEqual(['fence', 'target', 'fence', 'start', 'rehydrate']);
    expect(rehydrate).toHaveBeenCalledWith([definition], undefined, new Set(), new Set());
    expect(ensure).toHaveBeenCalledTimes(1);
    expect(ensure).toHaveBeenCalledWith(definition, undefined);
    await controller.shutdown();
  });

  it('keeps disabled intent paused across a cold restart while an enabled relationship bootstraps through target authority', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-controller-disabled-restart-'));
    const roots = {
      disabledAlpha: join(fixture, 'disabled-alpha'),
      disabledBeta: join(fixture, 'disabled-beta'),
      enabledAlpha: join(fixture, 'enabled-alpha'),
      enabledBeta: join(fixture, 'enabled-beta'),
    };
    await Promise.all([
      mkdir(roots.disabledAlpha),
      mkdir(roots.disabledBeta),
      mkdir(roots.enabledAlpha),
      mkdir(roots.enabledBeta),
    ]);
    const gitPolicyInput = {
      v: 1 as const,
      selection: 'git_worktree' as const,
      extraIgnorePatterns: [],
      extraIncludePatterns: [],
    };
    const disabled = {
      ...definition,
      relationshipId: 'disabled-restart',
      alphaWorkspaceRefId: 'disabled-alpha',
      betaWorkspaceRefId: 'disabled-beta',
      enabled: false,
      contentPolicy: { ...gitPolicyInput, policyDigest: computeWorkspaceSyncPolicyDigest(gitPolicyInput) },
    };
    const enabled = {
      ...definition,
      relationshipId: 'enabled-restart',
      alphaWorkspaceRefId: 'enabled-alpha',
      betaWorkspaceRefId: 'enabled-beta',
    };
    let disabledEnabled = false;
    let projectsReady = false;
    const projectSnapshot = (): ActiveProjectAccountRowsSnapshot => ({
      source: 'network',
      workspaceRefs: [
        { id: 'disabled-alpha', serverId: 'server-1', machineId: 'm1', rootPath: roots.disabledAlpha, createdAtMs: 1 },
        { id: 'disabled-beta', serverId: 'server-1', machineId: 'm2', rootPath: roots.disabledBeta, createdAtMs: 1 },
        { id: 'enabled-alpha', serverId: 'server-1', machineId: 'm1', rootPath: roots.enabledAlpha, createdAtMs: 1 },
        { id: 'enabled-beta', serverId: 'server-1', machineId: 'm2', rootPath: roots.enabledBeta, createdAtMs: 1 },
      ],
      relationships: projectsReady
        ? [{ ...disabled, enabled: disabledEnabled }, enabled]
        : [],

      graphRevision: disabledEnabled ? 2 : 1,
      loadedAtMs: 1,
      organizations: [], rows: [], scopeKey: 'account-1',
    });
    const targetLockDirectory = join(fixture, 'target-locks');
    const initialAuthority = createWorkspaceSyncTargetAuthority({
      localServerId: 'server-1',
      localMachineId: 'm2',
      getProjectSnapshot: projectSnapshot,
      callMachineRpc: async () => { throw new Error('unexpected machine RPC'); },
      bootstrap: {
        materializationDirectory: join(fixture, 'target-staging'),
        rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: targetLockDirectory }),
        prepareGitTarget: async ({ canonicalRoot }) => {
          await mkdir(canonicalRoot, { recursive: true });
        },
      },
    });
    await initialAuthority.prepareBootstrapAtTarget({
      v: 1,
      bootstrapOperationId: enabled.relationshipId,
      owner: { kind: 'relationship', relationshipId: enabled.relationshipId },
      transientRelationship: enabled,
      targetWorkspaceRefId: enabled.betaWorkspaceRefId,
      targetMachineId: 'm2',
      endpointRole: 'beta',
      policyDigest: enabled.contentPolicy.policyDigest,
      createIfMissing: true, seedRequestKey: 'a'.repeat(64),
      targetBootstrap: 'use_existing',
    });
    await initialAuthority.releaseBootstrapAtTarget({
      v: 1,
      bootstrapOperationId: enabled.relationshipId,
      targetWorkspaceRefId: enabled.betaWorkspaceRefId,
      targetMachineId: 'm2',
      reason: 'relationship_committed',
    });
    const initiallyEnabledDisabledRelationship = { ...disabled, enabled: true };
    await initialAuthority.prepareBootstrapAtTarget({
      v: 1,
      bootstrapOperationId: disabled.relationshipId,
      owner: { kind: 'relationship', relationshipId: disabled.relationshipId },
      transientRelationship: initiallyEnabledDisabledRelationship,
      targetWorkspaceRefId: disabled.betaWorkspaceRefId,
      targetMachineId: 'm2',
      endpointRole: 'beta',
      policyDigest: disabled.contentPolicy.policyDigest,
      createIfMissing: true, seedRequestKey: 'a'.repeat(64),
      targetBootstrap: 'use_existing',
    });
    await initialAuthority.releaseBootstrapAtTarget({
      v: 1,
      bootstrapOperationId: disabled.relationshipId,
      targetWorkspaceRefId: disabled.betaWorkspaceRefId,
      targetMachineId: 'm2',
      reason: 'relationship_committed',
    });
    projectsReady = true;
    await initialAuthority.releaseAllRetainedBootstraps();
    const targetRootOwnership = createWorkspaceRootOwnershipManager({ lockDirectory: targetLockDirectory });
    const authority = createWorkspaceSyncTargetAuthority({
      localServerId: 'server-1',
      localMachineId: 'm2',
      getProjectSnapshot: projectSnapshot,
      callMachineRpc: async () => { throw new Error('unexpected machine RPC'); },
      bootstrap: {
        materializationDirectory: join(fixture, 'target-staging'),
        rootOwnershipManager: targetRootOwnership,
        prepareGitTarget: async ({ canonicalRoot }) => {
          await mkdir(canonicalRoot, { recursive: true });
        },
      },
    });
    const prepareRelationshipTarget = vi.fn(async (relationship: WorkspaceSyncRelationshipV1) => (
      await authority.prepareBootstrapAtTarget({
        v: 1,
        bootstrapOperationId: relationship.relationshipId,
        owner: { kind: 'relationship', relationshipId: relationship.relationshipId },
        targetWorkspaceRefId: relationship.betaWorkspaceRefId,
        targetMachineId: 'm2',
        endpointRole: 'beta',
        policyDigest: relationship.contentPolicy.policyDigest,
        createIfMissing: true, seedRequestKey: 'a'.repeat(64),
      })
    ));
    const adapter = completeAdapter({
      rehydrate: vi.fn(async () => []),
      ensure: vi.fn(async (relationship: WorkspaceSyncRelationshipV1) => ({
        ...status,
        relationshipId: relationship.relationshipId,
        mode: relationship.mode,
      })),
    });
    let gitAvailable = false;
    const probeGitRuntimeDependency = vi.fn(async () => gitAvailable);
    const refs = new Map(projectSnapshot().workspaceRefs.map((ref) => [ref.id, ref]));
    const controllerRootOwnership = createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'controller-locks') });
    const tryAcquire = vi.fn(async (input: Parameters<typeof controllerRootOwnership.tryAcquire>[0]) => (
      await controllerRootOwnership.tryAcquire(input)
    ));
    const controller = new WorkspaceSyncController({
      adapter,
      lifecycle: lifecycle(),
      rootOwnershipManager: { tryAcquire },
      localMachineId: 'm1',
      localServerId: 'server-1',
      resolveWorkspaceRef: (id) => refs.get(id) ?? null,
      prepareRelationshipTarget,
      probeGitRuntimeDependency,
    });
    try {
      await expect(controller.rehydrateFromSettings([disabled, enabled])).resolves.toEqual(expect.arrayContaining([
        expect.objectContaining({ relationshipId: 'disabled-restart', state: 'paused' }),
        expect.objectContaining({ relationshipId: 'enabled-restart' }),
      ]));
      expect(prepareRelationshipTarget).toHaveBeenCalledTimes(1);
      expect(prepareRelationshipTarget).toHaveBeenCalledWith(enabled, undefined);
      expect(probeGitRuntimeDependency).not.toHaveBeenCalled();
      expect(tryAcquire).toHaveBeenCalledWith(expect.objectContaining({ ownerId: disabled.alphaWorkspaceRefId }));
      await expect(access(roots.disabledBeta)).resolves.toBeUndefined();

      disabledEnabled = true;
      gitAvailable = true;
      const resumed = { ...disabled, enabled: true };
      await expect(controller.rehydrateFromSettings([resumed, enabled])).resolves.toEqual(expect.arrayContaining([
        expect.objectContaining({ relationshipId: 'disabled-restart' }),
        expect.objectContaining({ relationshipId: 'enabled-restart' }),
      ]));
      expect(prepareRelationshipTarget).toHaveBeenCalledWith(resumed, undefined);
      expect(probeGitRuntimeDependency).toHaveBeenCalledOnce();
      expect(tryAcquire).toHaveBeenCalledWith(expect.objectContaining({ ownerId: disabled.alphaWorkspaceRefId }));
      await expect(access(roots.disabledBeta)).resolves.toBeUndefined();
    } finally {
      await controller.shutdown().catch(() => undefined);
      await authority.releaseAllRetainedBootstraps().catch(() => undefined);
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('rehydrates valid saved components while leaving an invalid saved component cold', async () => {
    const invalidSecond = {
      ...definition,
      relationshipId: 'invalid-second',
      betaWorkspaceRefId: 'c',
    };
    const invalidCycle = {
      ...definition,
      relationshipId: 'invalid-cycle',
      controllerMachineId: 'm2',
      alphaWorkspaceRefId: 'b',
      betaWorkspaceRefId: 'c',
    };
    const valid = {
      ...definition,
      relationshipId: 'valid-unrelated',
      alphaWorkspaceRefId: 'd',
      betaWorkspaceRefId: 'e',
    };
    const rehydrate = vi.fn(async (relationships: readonly WorkspaceSyncRelationshipV1[]) => (
      relationships.map((relationship) => ({ ...status, relationshipId: relationship.relationshipId }))
    ));
    const adapter = completeAdapter({ rehydrate });
    const controller = new WorkspaceSyncController({
      adapter,
      lifecycle: lifecycle(),
      rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => ({
        machineId: id === 'a' || id === 'd' ? 'm1' : id === 'b' ? 'm2' : id === 'c' ? 'm3' : 'm4',
        rootPath: `/${id}`,
      }),
      prepareRelationshipTarget: vi.fn(async () => undefined),
    });

    await controller.rehydrateFromSettings([definition, invalidSecond, invalidCycle, valid]);

    expect(rehydrate).toHaveBeenCalledWith([valid], undefined, new Set(), new Set());
    expect(adapter.ensure).not.toHaveBeenCalled();
    expect(adapter.terminate).not.toHaveBeenCalled();
    await controller.shutdown();
  });

  it('uses the canonical queued ensure before a handoff flush can start a newly-written relationship', async () => {
    const events: string[] = [];
    const ensure = vi.fn(async () => { events.push('ensure'); return status; });
    const flush = vi.fn(async () => { events.push('flush'); return status; });
    const lifecycleOwner = lifecycle();
    lifecycleOwner.start.mockImplementation(async () => { events.push('start'); });
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({ ensure, flush }),
      lifecycle: lifecycleOwner,
      localMachineId: 'm1',
      rootOwnershipManager: {
        tryAcquire: vi.fn(async (owner) => {
          events.push('fence');
          return {
            owner: { ...owner, rootFingerprint: null },
            assertCurrentRootIdentity: async () => undefined,
            bindCurrentRootIdentity: vi.fn(async () => undefined),
            release: vi.fn(async () => undefined),
          };
        }),
      },
      resolveWorkspaceRef: (id) => ({ machineId: 'm1', rootPath: `/${id}` }),
      resolveRelationshipDefinition: (relationshipId) => relationshipId === definition.relationshipId ? definition : null,
      prepareRelationshipTarget: vi.fn(async () => { events.push('target'); }),
    });

    await controller.flush(definition.relationshipId);

    expect(events).toEqual(['start', 'fence', 'target', 'fence', 'ensure', 'flush']);
    await controller.shutdown();
  });

  it('retains root ownership until rooted-agent cleanup succeeds when settings remove a relationship', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-controller-settings-removal-'));
    const roots = { a: join(fixture, 'a'), b: join(fixture, 'b') };
    await Promise.all([mkdir(roots.a), mkdir(roots.b)]);
    const releases: Array<ReturnType<typeof vi.fn>> = [];
    const cleanupFailure = new Error('removed relationship rooted-agent cleanup failed');
    let failStop = true;
    const stop = vi.fn(async () => {
      if (failStop) throw cleanupFailure;
    });
    const rootOwnershipManager = {
      tryAcquire: vi.fn(async (owner) => {
        const release = vi.fn(async () => undefined);
        releases.push(release);
        return {
          owner: { ...owner, rootFingerprint: null },
          assertCurrentRootIdentity: async () => undefined,
          bindCurrentRootIdentity: vi.fn(async () => undefined),
          release,
        };
      }),
    };
    const rehydrate = vi.fn().mockResolvedValue([])
      .mockResolvedValueOnce([status])
      .mockResolvedValueOnce([]);
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({ rehydrate }), lifecycle: lifecycle(), localMachineId: 'm1',
      rootOwnershipManager,
      openLocalWorkspaceAgentStream: vi.fn(async () => ownedLocalAgent(new PassThrough(), stop)),
      resolveWorkspaceRef: (id) => ({ machineId: 'm1', rootPath: roots[id as keyof typeof roots] }),
    });

    await controller.rehydrateFromSettings([definition]);
    await controller.openExternalStream({
      endpointId: deriveWorkspaceSyncEndpointId(definition.relationshipId, 'alpha'),
    });
    await expect(controller.rehydrateFromSettings([])).rejects.toBe(cleanupFailure);
    expect(releases.every((release) => release.mock.calls.length === 0)).toBe(true);

    failStop = false;
    await expect(controller.rehydrateFromSettings([])).resolves.toEqual([]);

    expect(rehydrate).toHaveBeenNthCalledWith(1, [definition], undefined, new Set(), new Set());
    expect(rehydrate).toHaveBeenNthCalledWith(2, [], undefined, new Set(), new Set());
    expect(rehydrate).toHaveBeenNthCalledWith(3, [], undefined, new Set(), new Set());
    expect(releases).toHaveLength(2);
    expect(releases.every((release) => release.mock.calls.length === 1)).toBe(true);
    expect(stop).toHaveBeenCalledTimes(2);
    await controller.shutdown();
    await rm(fixture, { recursive: true, force: true });
  });

  it.each(['machine', 'managed'] as const)('maps an opaque %s endpoint to the lifecycle-owned machine tunnel loopback port', async kind => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-native-carrier-'));
    const sourceRoot = join(fixture, 'source');
    await mkdir(sourceRoot);
    const applicationServer = createServer({ allowHalfOpen: true }, (socket) => {
      let admission = Buffer.alloc(0);
      const consumeCapability = (chunk: Buffer) => {
        admission = Buffer.concat([admission, chunk]);
        if (admission.length < 64) return;
        socket.off('data', consumeCapability);
        const payload = admission.subarray(64);
        if (payload.length > 0) socket.write(payload);
        socket.pipe(socket);
      };
      socket.on('data', consumeCapability);
    });
    applicationServer.listen({ host: '127.0.0.1', port: 0 });
    await once(applicationServer, 'listening');
    const applicationAddress = applicationServer.address();
    if (!applicationAddress || typeof applicationAddress === 'string') throw new Error('test application port unavailable');
    const close = vi.fn(async () => undefined);
    const openMachineCarrierTunnel = vi.fn(async () => ({
      localPort: applicationAddress.port,
      localCapability: 'a'.repeat(64),
      observedPath: 'direct' as const,
      close,
    }));
    const resolveWorkspaceRef = (id: string) => kind === 'managed' && id === 'b'
        ? { v: 2 as const, kind: 'managed' as const, id, serverId: 'home', managedId: 'remote-guest',
          controller: { machineId: 'm2', installationId: 'remote-installation' }, rootPath: '/guest-only/repo', createdAtMs: 1 }
        : { machineId: id === 'a' ? 'm1' : 'm2', rootPath: id === 'a' ? sourceRoot : '/remote/repo' };
    let nativeSession: MutagenSessionSummaryV1 = { identifier: 'native-r1', name: 'r1', labels: {},
      alpha: { protocol: 'external', host: deriveWorkspaceSyncEndpointId('r1', 'alpha'), path: '', state: status.endpointStates.alpha },
      beta: { protocol: 'external', host: deriveWorkspaceSyncEndpointId('r1', 'beta'), path: '', state: status.endpointStates.beta },
      mode: 'one-way-safe', paused: false, status: 'watching', successfulCycles: 1, conflictCount: 0 };
    const controller = new WorkspaceSyncController({
      adapter: createWorkspaceSyncMutagenAdapter({ resolveWorkspaceRef, send: async command => {
        // Native engine commands are the process boundary; endpoint routing remains real.
        if (command.t === 'list') return { sessions: [], nextCursor: null };
        if (command.t === 'terminate') return null;
        if (command.t === 'create') nativeSession = { ...nativeSession, labels: command.session.labels };
        return nativeSession;
      } }), lifecycle: lifecycle(), rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localMachineId: 'm1', openMachineCarrierTunnel, resolveWorkspaceRef,
      prepareRelationshipTarget: async () => kind === 'machine'
        ? { targetCustody: { machineId: 'm2', custodianAccountId: 'retained-owner' } }
        : undefined,
    });
    try {
      await controller.ensure(definition);
      const stream = await controller.openExternalStream({ endpointId: deriveWorkspaceSyncEndpointId('r1', 'beta') });
      expect(openMachineCarrierTunnel).toHaveBeenCalledWith(expect.objectContaining({
        operationId: 'r1', sourceMachineId: 'm1', targetMachineId: 'm2', flow: 'workspace_sync',
        ...(kind === 'machine' ? { targetCustodianAccountId: 'retained-owner' } : {}),
      }), undefined);
      const echoed = once(stream, 'data') as Promise<[Buffer]>;
      stream.write(Buffer.from('native-tunnel-loopback'));
      await expect(echoed).resolves.toEqual([Buffer.from('native-tunnel-loopback')]);
      stream.destroy();
      await once(stream, 'close');
      expect(close).toHaveBeenCalledOnce();
    } finally {
      await controller.shutdown();
      await new Promise<void>(resolve => applicationServer.close(() => resolve()));
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('awaits a delayed remote tunnel cleanup failure and retains it for shutdown retry', async () => {
    const applicationServer = createServer({ allowHalfOpen: true }, (socket) => {
      socket.once('data', () => socket.pipe(socket));
    });
    applicationServer.listen({ host: '127.0.0.1', port: 0 });
    await once(applicationServer, 'listening');
    const applicationAddress = applicationServer.address();
    if (!applicationAddress || typeof applicationAddress === 'string') throw new Error('test application port unavailable');
    const cleanupFailure = new Error('remote native tunnel cleanup failed');
    let rejectFirstCleanup!: (error: unknown) => void;
    const firstCleanup = new Promise<void>((_, reject) => { rejectFirstCleanup = reject; });
    const close = vi.fn()
      .mockReturnValueOnce(firstCleanup)
      .mockResolvedValueOnce(undefined);
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter(),
      lifecycle: lifecycle(),
      rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1',
      openMachineCarrierTunnel: vi.fn(async () => ({
        localPort: applicationAddress.port,
        localCapability: 'a'.repeat(64),
        observedPath: 'direct' as const,
        close,
      })),
      resolveWorkspaceRef: (id) => ({ machineId: id === 'a' ? 'm1' : 'm2', rootPath: `/${id}` }),
    });
    await controller.ensure(definition);
    const stream = await controller.openExternalStream({ endpointId: deriveWorkspaceSyncEndpointId('r1', 'beta') });

    stream.destroy();
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    const terminating = controller.terminate('r1');
    rejectFirstCleanup(cleanupFailure);
    await expect(terminating).rejects.toBe(cleanupFailure);
    await expect(controller.shutdown()).resolves.toBeUndefined();
    expect(close).toHaveBeenCalledTimes(2);
    applicationServer.close();
  });

  it('allows manager resume to re-enter the relationship through its external stream', async () => {
    const localRoot = await mkdtemp(join(tmpdir(), 'workspace-sync-reentrant-agent-'));
    const canonicalLocalRoot = await realpath(localRoot);
    const openLocalWorkspaceAgentStream = vi.fn(async () => ownedLocalAgent());
    let controller!: WorkspaceSyncController;
    const ensure = vi.fn(async () => {
      const stream = await controller.openExternalStream({
        endpointId: deriveWorkspaceSyncEndpointId('r1', 'alpha'),
      });
      stream.destroy();
      return status;
    });
    controller = new WorkspaceSyncController({
      adapter: completeAdapter({ ensure }),
      lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(localRoot, 'locks') }),
      localMachineId: 'm1',
      openLocalWorkspaceAgentStream,
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: canonicalLocalRoot }
        : { machineId: 'm2', rootPath: '/remote/b' },
    });

    const ensuring = controller.ensure(definition);
    await vi.waitFor(() => expect(openLocalWorkspaceAgentStream).toHaveBeenCalledOnce(), { timeout: 1_000 });
    await expect(ensuring).resolves.toEqual(status);
    await controller.shutdown();
    await rm(localRoot, { recursive: true, force: true });
  });

  it('publishes the desired relationship fence before manager rehydration opens its external stream', async () => {
    const localRoot = await mkdtemp(join(tmpdir(), 'workspace-sync-rehydrate-agent-'));
    const canonicalLocalRoot = await realpath(localRoot);
    const openLocalWorkspaceAgentStream = vi.fn(async () => ownedLocalAgent());
    let controller!: WorkspaceSyncController;
    const rehydrate = vi.fn(async () => {
      const stream = await controller.openExternalStream({
        endpointId: deriveWorkspaceSyncEndpointId('r1', 'alpha'),
      });
      stream.destroy();
      return [status];
    });
    controller = new WorkspaceSyncController({
      adapter: completeAdapter({ rehydrate }),
      lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(localRoot, 'locks') }),
      localMachineId: 'm1',
      openLocalWorkspaceAgentStream,
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: canonicalLocalRoot }
        : { machineId: 'm2', rootPath: '/remote/b' },
    });

    await expect(controller.rehydrateFromSettings([definition])).resolves.toEqual([status]);
    expect(openLocalWorkspaceAgentStream).toHaveBeenCalledOnce();
    await controller.shutdown();
    await rm(localRoot, { recursive: true, force: true });
  });

  it('rolls back provisioned relationship fences when manager rehydration fails', async () => {
    const localRoot = await mkdtemp(join(tmpdir(), 'workspace-sync-rehydrate-rollback-'));
    const canonicalLocalRoot = await realpath(localRoot);
    const opened = new PassThrough();
    const openLocalWorkspaceAgentStream = vi.fn(async () => ownedLocalAgent(opened));
    let controller!: WorkspaceSyncController;
    const rehydrate = vi.fn(async () => {
      await controller.openExternalStream({ endpointId: deriveWorkspaceSyncEndpointId('r1', 'alpha') });
      throw Object.assign(new Error('manager rehydrate failed'), { code: 'engine_unavailable' });
    });
    controller = new WorkspaceSyncController({
      adapter: completeAdapter({
        rehydrate,
      }),
      lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(localRoot, 'locks') }),
      localMachineId: 'm1',
      openLocalWorkspaceAgentStream,
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: canonicalLocalRoot }
        : { machineId: 'm2', rootPath: '/remote/b' },
    });

    await expect(controller.rehydrateFromSettings([definition])).rejects.toMatchObject({ code: 'engine_unavailable' });
    expect(opened.destroyed).toBe(true);
    await expect(controller.openExternalStream({
      endpointId: deriveWorkspaceSyncEndpointId('r1', 'alpha'),
    })).rejects.toMatchObject({ code: 'relationship_not_owned' });
    await controller.shutdown();
    await rm(localRoot, { recursive: true, force: true });
  });

  it('opens a local endpoint through the verified rooted agent seam, not machine carrier', async () => {
    const localRoot = await mkdtemp(join(tmpdir(), 'workspace-sync-local-agent-'));
    const canonicalLocalRoot = await realpath(localRoot);
    const openLocalWorkspaceAgentStream = vi.fn(async () => ownedLocalAgent());
    const openMachineCarrierTunnel = vi.fn();
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter(), lifecycle: lifecycle(), rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1', openLocalWorkspaceAgentStream, openMachineCarrierTunnel,
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: canonicalLocalRoot }
        : { machineId: 'm2', rootPath: '/remote/b' },
    });
    await controller.ensure(definition);

    const stream = await controller.openExternalStream({ endpointId: deriveWorkspaceSyncEndpointId('r1', 'alpha') });

    expect(openLocalWorkspaceAgentStream).toHaveBeenCalledWith({
      operationId: 'r1', role: 'alpha', workspaceRefId: 'a', canonicalRoot: await realpath(localRoot),
    });
    expect(openMachineCarrierTunnel).not.toHaveBeenCalled();
    stream.destroy();
    await controller.terminate('r1');
    await rm(localRoot, { recursive: true, force: true });
  });

  it('keeps admitted ingress live for graceful manager SHUTDOWN, then closes it while rejecting new ingress', async () => {
    const localRoot = await mkdtemp(join(tmpdir(), 'workspace-sync-shutdown-order-'));
    const canonicalLocalRoot = await realpath(localRoot);
    const stream = new PassThrough();
    const events: string[] = [];
    let releaseManagerShutdown!: () => void;
    const managerShutdown = new Promise<void>((resolve) => { releaseManagerShutdown = resolve; });
    const openLocalWorkspaceAgentStream = vi.fn(async () => ownedLocalAgent(stream, vi.fn(async () => {
      events.push('ingress-stop');
    })));
    const lifecycleOwner = {
      start: vi.fn(async () => undefined),
      stop: vi.fn(async () => {
        events.push('manager-shutdown');
        await managerShutdown;
      }),
    };
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter(), lifecycle: lifecycleOwner, rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1', openLocalWorkspaceAgentStream,
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: canonicalLocalRoot }
        : { machineId: 'm2', rootPath: '/remote/b' },
    });
    await controller.ensure(definition);
    await controller.openExternalStream({ endpointId: deriveWorkspaceSyncEndpointId('r1', 'alpha') });

    const shutdown = controller.shutdown();
    await vi.waitFor(() => expect(lifecycleOwner.stop).toHaveBeenCalledOnce());
    expect(stream.destroyed).toBe(false);
    await expect(controller.openExternalStream({
      endpointId: deriveWorkspaceSyncEndpointId('r1', 'alpha'),
    })).rejects.toMatchObject({ code: 'relationship_not_owned' });
    expect(openLocalWorkspaceAgentStream).toHaveBeenCalledOnce();

    releaseManagerShutdown();
    await shutdown;
    expect(events).toEqual(['manager-shutdown', 'ingress-stop']);
    await rm(localRoot, { recursive: true, force: true });
  });

  it('does not publish a late local ingress after its relationship terminates', async () => {
    const localRoot = await mkdtemp(join(tmpdir(), 'workspace-sync-local-agent-race-'));
    const canonicalLocalRoot = await realpath(localRoot);
    let resolveAgent!: (agent: ReturnType<typeof ownedLocalAgent>) => void;
    const pendingAgent = new Promise<ReturnType<typeof ownedLocalAgent>>((resolve) => {
      resolveAgent = resolve;
    });
    const stream = new PassThrough();
    const agent = ownedLocalAgent(stream);
    const openLocalWorkspaceAgentStream = vi.fn(async () => await pendingAgent);
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter(), lifecycle: lifecycle(), rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1',
      openLocalWorkspaceAgentStream,
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: canonicalLocalRoot }
        : { machineId: 'm2', rootPath: '/remote/b' },
    });
    await controller.ensure(definition);

    const opening = controller.openExternalStream({
      endpointId: deriveWorkspaceSyncEndpointId('r1', 'alpha'),
    });
    await vi.waitFor(() => expect(openLocalWorkspaceAgentStream).toHaveBeenCalledOnce());
    await controller.terminate('r1');
    resolveAgent(agent);

    await expect(opening).rejects.toMatchObject({ code: 'relationship_not_owned' });
    expect(agent.stop).toHaveBeenCalledOnce();
    expect(stream.destroyed).toBe(true);
    await controller.shutdown();
    await rm(localRoot, { recursive: true, force: true });
  });

  it('retains local agent process custody after close cleanup fails and retries it during shutdown', async () => {
    const localRoot = await mkdtemp(join(tmpdir(), 'workspace-sync-local-agent-retry-'));
    const canonicalLocalRoot = await realpath(localRoot);
    const cleanupFailure = new Error('local agent cleanup failed');
    const stop = vi.fn()
      .mockRejectedValueOnce(cleanupFailure)
      .mockResolvedValueOnce(undefined);
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter(),
      lifecycle: lifecycle(),
      rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1',
      openLocalWorkspaceAgentStream: vi.fn(async () => ownedLocalAgent(new PassThrough(), stop)),
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: canonicalLocalRoot }
        : { machineId: 'm2', rootPath: '/remote/b' },
    });
    await controller.ensure(definition);
    const stream = await controller.openExternalStream({
      endpointId: deriveWorkspaceSyncEndpointId('r1', 'alpha'),
    });

    stream.destroy();
    await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
    await expect(controller.shutdown()).resolves.toBeUndefined();
    expect(stop).toHaveBeenCalledTimes(2);
    await rm(localRoot, { recursive: true, force: true });
  });

  it('clears successful local agent custody after natural stream termination', async () => {
    const localRoot = await mkdtemp(join(tmpdir(), 'workspace-sync-local-agent-natural-'));
    const canonicalLocalRoot = await realpath(localRoot);
    const stream = new PassThrough();
    const stop = vi.fn(async () => undefined);
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter(),
      lifecycle: lifecycle(),
      rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1',
      openLocalWorkspaceAgentStream: vi.fn(async () => ownedLocalAgent(stream, stop)),
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: canonicalLocalRoot }
        : { machineId: 'm2', rootPath: '/remote/b' },
    });
    await controller.ensure(definition);
    await controller.openExternalStream({
      endpointId: deriveWorkspaceSyncEndpointId('r1', 'alpha'),
    });

    stream.destroy();
    await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
    await controller.shutdown();
    expect(stop).toHaveBeenCalledOnce();
    await rm(localRoot, { recursive: true, force: true });
  });

  it('reopens an endpoint after its closed carrier releases native ingress', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workspace-sync-ingress-reopen-'));
    const canonicalRoot = await realpath(root);
    let releaseIngress!: () => void;
    const released = new Promise<void>(resolve => { releaseIngress = resolve; });
    let occupied = false;
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter(),
      lifecycle: lifecycle(),
      rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1',
      resolveWorkspaceRef: id => id === 'a'
        ? { machineId: 'm1', rootPath: canonicalRoot }
        : { machineId: 'm2', rootPath: '/remote/b' },
      openPrivateLocalWorkspaceAgentStream: async () => {
        // The native worker owns ingress until stopping its previous agent finishes.
        if (occupied) throw Object.assign(new Error('Native ingress is still active'), { code: 'peer_unavailable' });
        occupied = true;
        return {
          stream: new PassThrough(),
          stop: async () => {
            await released;
            occupied = false;
          },
        };
      },
    });
    const endpointId = deriveWorkspaceSyncEndpointId('r1', 'alpha');
    try {
      await controller.ensure(definition);
      const first = await controller.openExternalStream({ endpointId });
      await expect(controller.openExternalStream({ endpointId })).rejects.toMatchObject({ code: 'peer_unavailable' });
      first.destroy();
      await once(first, 'close');
      // The private-worker opener can run in this turn. Its old agent is still stopping.
      const stopFinished = new Promise<void>(resolve => setImmediate(resolve)).then(releaseIngress);
      await Promise.all([
        expect(controller.openExternalStream({ endpointId })).resolves.toBeInstanceOf(PassThrough),
        stopFinished,
      ]);
    } finally {
      releaseIngress();
      await controller.shutdown();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('surfaces persistent local agent cleanup failure and keeps it retryable across shutdown attempts', async () => {
    const localRoot = await mkdtemp(join(tmpdir(), 'workspace-sync-local-agent-persistent-'));
    const canonicalLocalRoot = await realpath(localRoot);
    const cleanupFailure = new Error('persistent local agent cleanup failure');
    const stop = vi.fn(async () => { throw cleanupFailure; });
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter(),
      lifecycle: lifecycle(),
      rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1',
      openLocalWorkspaceAgentStream: vi.fn(async () => ownedLocalAgent(new PassThrough(), stop)),
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: canonicalLocalRoot }
        : { machineId: 'm2', rootPath: '/remote/b' },
    });
    await controller.ensure(definition);
    const stream = await controller.openExternalStream({
      endpointId: deriveWorkspaceSyncEndpointId('r1', 'alpha'),
    });
    stream.destroy();
    await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());

    await expect(controller.shutdown()).rejects.toMatchObject({ errors: [cleanupFailure] });
    await expect(controller.shutdown()).rejects.toMatchObject({ errors: [cleanupFailure] });
    expect(stop).toHaveBeenCalledTimes(3);
    await rm(localRoot, { recursive: true, force: true });
  });

  it('retains relationship root custody while rooted-agent shutdown keeps failing', async () => {
    const localRoot = await mkdtemp(join(tmpdir(), 'workspace-sync-controller-agent-fence-'));
    const canonicalLocalRoot = await realpath(localRoot);
    const cleanupFailure = new Error('rooted agent cleanup failed');
    let failStop = true;
    const stop = vi.fn(async () => {
      if (failStop) throw cleanupFailure;
    });
    const release = vi.fn(async () => undefined);
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter(),
      lifecycle: lifecycle(),
      rootOwnershipManager: {
        tryAcquire: vi.fn(async (owner) => ({
          owner: { ...owner, canonicalRoot: canonicalLocalRoot, rootFingerprint: null },
          assertCurrentRootIdentity: async () => undefined,
          bindCurrentRootIdentity: vi.fn(async () => undefined),
          renew: vi.fn(async () => undefined),
          release,
        })),
      },
      localMachineId: 'm1',
      openLocalWorkspaceAgentStream: vi.fn(async () => ownedLocalAgent(new PassThrough(), stop)),
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: canonicalLocalRoot }
        : { machineId: 'm2', rootPath: '/remote/b' },
    });
    await controller.ensure(definition);
    await controller.openExternalStream({
      endpointId: deriveWorkspaceSyncEndpointId('r1', 'alpha'),
    });

    await expect(controller.shutdown()).rejects.toMatchObject({ errors: [cleanupFailure] });
    expect(release).not.toHaveBeenCalled();

    failStop = false;
    await expect(controller.shutdown()).resolves.toBeUndefined();
    expect(stop).toHaveBeenCalledTimes(2);
    expect(release).toHaveBeenCalledOnce();
    await rm(localRoot, { recursive: true, force: true });
  });

  it('rejects a local endpoint when the filesystem object no longer matches its held fence', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-controller-root-'));
    const localRoot = join(fixture, 'workspace');
    await mkdir(localRoot);
    const openLocalWorkspaceAgentStream = vi.fn(async () => ownedLocalAgent());
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter(),
      lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localMachineId: 'm1',
      openLocalWorkspaceAgentStream,
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: localRoot }
        : { machineId: 'm2', rootPath: '/remote/b' },
    });
    await controller.ensure(definition);
    await rename(localRoot, `${localRoot}-old`);
    await mkdir(localRoot);

    await expect(controller.openExternalStream({
      endpointId: deriveWorkspaceSyncEndpointId('r1', 'alpha'),
    })).rejects.toMatchObject({ code: 'workspace_root_ownership_lost' });
    expect(openLocalWorkspaceAgentStream).not.toHaveBeenCalled();
    await controller.shutdown();
    await rm(fixture, { recursive: true, force: true });
  });

  it('rejects pending ingress from a replaced physical root after same-definition ensure reacquires custody', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-pending-root-recovery-'));
    const rootPath = join(fixture, 'root');
    await mkdir(rootPath);
    await writeFile(join(rootPath, 'payload.txt'), 'old physical root');
    let opened!: () => void;
    const openingBoundary = new Promise<void>(resolve => { opened = resolve; });
    let release!: () => void;
    const boundaryRelease = new Promise<void>(resolve => { release = resolve; });
    const staleStream = new PassThrough();
    let staleFile: Awaited<ReturnType<typeof open>> | undefined;
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter(), lifecycle: lifecycle(), localMachineId: 'm1',
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      resolveWorkspaceRef: id => id === 'a'
        ? { machineId: 'm1', rootPath }
        : { machineId: 'm2', rootPath: '/remote/b' },
      // The local process boundary retains the old file object while its ACK is held.
      openLocalWorkspaceAgentStream: async ({ canonicalRoot }) => {
        staleFile = await open(join(canonicalRoot, 'payload.txt'));
        opened();
        await boundaryRelease;
        staleStream.end(await staleFile.readFile('utf8'));
        return ownedLocalAgent(staleStream, async () => { await staleFile?.close(); });
      },
    });
    try {
      await controller.ensure(definition);
      const opening = controller.openExternalStream({ endpointId: deriveWorkspaceSyncEndpointId('r1', 'alpha') });
      await openingBoundary;
      await rename(rootPath, join(fixture, 'old-root'));
      await mkdir(rootPath);
      await writeFile(join(rootPath, 'payload.txt'), 'replacement physical root');
      await expect(controller.flush('r1')).rejects.toMatchObject({ code: 'workspace_root_ownership_lost' });
      await controller.ensure(definition);
      release();
      const outcome = await opening.then(async stream => {
        const chunks: Buffer[] = [];
        for await (const chunk of stream) chunks.push(Buffer.from(chunk));
        return { retainedBytes: Buffer.concat(chunks).toString('utf8') };
      }, error => ({ error }));
      expect(outcome).toMatchObject({ error: { code: 'relationship_not_owned' } });
      expect(staleStream.destroyed).toBe(true);
    } finally {
      release();
      await controller.shutdown();
      await staleFile?.close();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('wakes and closes a status subscription immediately when its signal aborts', async () => {
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter(),
      lifecycle: lifecycle(),
      rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1',
      resolveWorkspaceRef: () => null,
    });
    const abort = new AbortController();
    const iterator = controller.subscribe('r1', abort.signal)[Symbol.asyncIterator]();
    const waiting = iterator.next();
    abort.abort();

    await expect(Promise.race([
      waiting,
      new Promise((resolve) => setTimeout(() => resolve('still-waiting'), 100)),
    ])).resolves.toEqual({ done: true, value: undefined });
  });

  it('observes engine-only status changes while subscribed and stops observing after abort', async () => {
    let observedStatus = status;
    const list = vi.fn(async () => [observedStatus]);
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({ list }),
      lifecycle: lifecycle(),
      rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1',
      resolveWorkspaceRef: fixtureWorkspaceRef,
    });
    await controller.ensure(definition);

    const abort = new AbortController();
    const iterator = controller.subscribe('r1', abort.signal)[Symbol.asyncIterator]();
    observedStatus = { ...status, state: 'conflicted', conflictCount: 1 };

    await expect(Promise.race([
      iterator.next(),
      new Promise((resolve) => setTimeout(() => resolve('still-waiting'), 100)),
    ])).resolves.toEqual({
        done: false,
        value: { ...status, state: 'conflicted', conflictCount: 1 },
    });

    const waiting = iterator.next();
    abort.abort();
    await expect(waiting).resolves.toEqual({ done: true, value: undefined });
    const callsAfterAbort = list.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect(list).toHaveBeenCalledTimes(callsAfterAbort);
    await controller.shutdown();
  });

  it.each(['resume', 'create', 'list'] as const)('isolates a native session refusal during %s and preserves engine-wide failure', async (refusedCommand) => {
    const directory = await mkdtemp(join(tmpdir(), 'sync-refusal-'));
    const socketPath = join(directory, 'b.sock');
    const launchSecret = Buffer.alloc(32, 1);
    const broker = await listenWorkspaceSyncBroker({ socketPath, launchSecret, openExternalStream: async () => {
      throw new Error('Unexpected native stream');
    } });
    const client = new WorkspaceSyncBrokerClient({ endpointPath: socketPath, brokerInstanceId: broker.brokerInstanceId,
      launchNonce: broker.launchNonce, launchSecret, sidecarPid: process.pid });
    const second = { ...definition, relationshipId: 'r2', alphaWorkspaceRefId: 'a2', betaWorkspaceRefId: 'b2' };
    const paused: MutagenSessionSummaryV1 = {
      identifier: 'native-r1', name: 'r1',
      labels: {
        'external.owner': 'happier-workspace-sync', 'external.relationship_id': 'r1', 'external.schema': 'workspace-sync-v1',
        'external.endpoint_role': 'alpha|beta', 'external.policy_digest': definition.contentPolicy.policyDigest,
        'external.alpha_workspace_ref_id': 'a', 'external.beta_workspace_ref_id': 'b', 'external.controller_machine_id': 'm1',
        'external.operation_kind': 'relationship', 'external.policy_selection': 'all_files',
      },
      alpha: { protocol: 'external', host: deriveWorkspaceSyncEndpointId('r1', 'alpha'), path: '', state: status.endpointStates.alpha },
      beta: { protocol: 'external', host: deriveWorkspaceSyncEndpointId('r1', 'beta'), path: '', state: status.endpointStates.beta },
      mode: 'one-way-safe', paused: true, status: 'disconnected', successfulCycles: 1, conflictCount: 0,
    };
    const sessions = new Map(refusedCommand === 'resume' ? [['native-r1', paused]] : []);
    let lists = 0;
    let refuse = true;
    client.onCommand(command => {
      const decline = () => { throw new BrokerProtocolError('engine_unavailable', 'Native command refused'); };
      if (command.t === 'list') {
        // Discovery and adoption succeeded. Refuse the next inventory read during the final start.
        lists += 1;
        if (refusedCommand === 'list' && lists === 3) decline();
        return { sessions: [...sessions.values()], nextCursor: null };
      }
      if (command.t === 'get') return sessions.get(command.sessionIdentifier) ?? null;
      if (command.t === 'resume') {
        if (refuse && refusedCommand === 'resume') decline();
        const running: MutagenSessionSummaryV1 = { ...paused, paused: false, status: 'watching' };
        sessions.set(running.identifier, running);
        return running;
      }
      if (command.t === 'create') {
        const id = command.session.labels['external.relationship_id'];
        if (!id) throw new Error('Missing relationship identity on native create');
        if (refuse && refusedCommand === 'create' && id === 'r1') decline();
        const running = {
          ...paused, identifier: `native-${id}`, name: command.session.name, labels: command.session.labels,
          alpha: { ...paused.alpha, host: deriveWorkspaceSyncEndpointId(id, 'alpha') },
          beta: { ...paused.beta, host: deriveWorkspaceSyncEndpointId(id, 'beta') },
          paused: false, status: 'watching',
        };
        sessions.set(running.identifier, running);
        return running;
      }
      throw new Error(`Unexpected native command: ${command.t}`);
    });
    const controller = new WorkspaceSyncController({
      adapter: createWorkspaceSyncMutagenAdapter({ resolveWorkspaceRef: fixtureWorkspaceRef,
        send: (command, signal, operationId) => broker.command(command, { signal, operationId }) }),
      lifecycle: lifecycle(), rootOwnershipManager: rootOwnership(), localMachineId: 'm1', resolveWorkspaceRef: fixtureWorkspaceRef,
    });
    try {
      await client.connectControl();
      const rehydrate = controller.rehydrateFromSettings([definition, second]);
      if (refusedCommand === 'list') {
        await expect(rehydrate).rejects.toMatchObject({ code: 'workspace_sync_unavailable' });
        expect(sessions.size).toBe(0);
        return;
      }
      await expect(rehydrate).resolves.toMatchObject([
        { relationshipId: 'r1', state: 'error', errorCode: 'workspace_sync_unavailable' },
        { relationshipId: 'r2', state: 'watching' },
      ]);
      await expect(controller.get('r1')).resolves.toMatchObject({ state: 'error', errorCode: 'workspace_sync_unavailable' });
      await expect(controller.get('r2')).resolves.toMatchObject({ state: 'watching' });
      refuse = false;
      await expect(controller.resume('r1')).resolves.toMatchObject({ state: 'watching' });
    } finally {
      await controller.shutdown();
      await client.close();
      await broker.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('shares one native observer and bulk read across relationships, applying each cursor before rearming', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const definitions = Array.from({ length: 4 }, (_, index) => ({
      ...definition, relationshipId: `r${index}`, alphaWorkspaceRefId: `a${index}`, betaWorkspaceRefId: `b${index}`,
    }));
    let sessions: MutagenSessionSummaryV1[] = definitions.map(row => ({
      identifier: `native-${row.relationshipId}`, name: row.relationshipId,
      labels: {
        'external.owner': 'happier-workspace-sync', 'external.relationship_id': row.relationshipId,
        'external.endpoint_role': 'alpha|beta', 'external.schema': 'workspace-sync-v1',
        'external.policy_digest': row.contentPolicy.policyDigest,
        'external.alpha_workspace_ref_id': row.alphaWorkspaceRefId, 'external.beta_workspace_ref_id': row.betaWorkspaceRefId,
        'external.controller_machine_id': 'm1', 'external.operation_kind': 'relationship', 'external.policy_selection': 'all_files',
      },
      alpha: { protocol: 'external', host: deriveWorkspaceSyncEndpointId(row.relationshipId, 'alpha'), path: '', state: status.endpointStates.alpha },
      beta: { protocol: 'external', host: deriveWorkspaceSyncEndpointId(row.relationshipId, 'beta'), path: '', state: status.endpointStates.beta },
      mode: 'one-way-safe', paused: false, status: 'watching', successfulCycles: 1, conflictCount: 0,
    }));
    const changes = createMutagenChangeWaitBoundary();
    let pendingWaits = 0;
    let releaseList: (() => void) | undefined;
    let listGate: Promise<void> | undefined;
    const resolveWorkspaceRef = (id: string) => ({ machineId: id.startsWith('a') ? 'm1' : 'm2', rootPath: `/${id}` });
    const send = vi.fn(async (command: MutagenControlCommandV1, signal?: AbortSignal) => {
      // Only the native process boundary is replaced; controller and adapter are real.
      if (command.t === 'wait_for_change') {
        if (!signal) throw new Error('Missing native cancellation');
        pendingWaits += 1;
        try { return { stateIndex: await changes.waitForChange(command.previousStateIndex, signal) }; }
        finally { pendingWaits -= 1; }
      }
      if (command.t === 'list') {
        const captured = sessions;
        await listGate;
        return { sessions: captured, nextCursor: null };
      }
      if (command.t === 'get') return sessions.find(row => row.identifier === command.sessionIdentifier) ?? null;
      throw new Error(`Unexpected native command: ${command.t}`);
    });
    const published: WorkspaceSyncStatusV1[] = [];
    const controller = new WorkspaceSyncController({
      adapter: createWorkspaceSyncMutagenAdapter({ send, resolveWorkspaceRef }), lifecycle: lifecycle(),
      rootOwnershipManager: rootOwnership(), localMachineId: 'm1', resolveWorkspaceRef,
      onStatusPublished: row => published.push(row),
    });
    const abort = new AbortController();
    let observing: Promise<void> | undefined;
    try {
      for (const row of definitions) await controller.ensure(row);
      const first = await controller.watchStatuses({});
      if (!first.changed) throw new Error('Missing initial snapshot');
      let latest = first.snapshot;
      observing = (async () => {
        while (!abort.signal.aborted) {
          const reply = await controller.watchStatuses({ sinceRevision: latest.revision }, abort.signal);
          if (reply.changed) latest = reply.snapshot;
        }
      })();
      await vi.advanceTimersByTimeAsync(0);
      expect(pendingWaits).toBe(1);
      const unchanged = latest.statuses.find(row => row.relationshipId === 'r1');
      for (let advance = 1; advance <= 3; advance += 1) {
        send.mockClear();
        published.length = 0;
        listGate = new Promise<void>(resolve => { releaseList = resolve; });
        sessions = sessions.map(row => row.name === 'r0' ? { ...row, conflictCount: advance } : row);
        changes.change();
        await vi.advanceTimersByTimeAsync(0);
        expect(send.mock.calls.filter(([command]) => command.t === 'list')).toHaveLength(1);
        expect(send.mock.calls.filter(([command]) => command.t === 'get')).toHaveLength(0);
        expect(send.mock.calls.filter(([command]) => command.t === 'wait_for_change')).toHaveLength(0);
        expect(published).toHaveLength(0);
        listGate = undefined;
        releaseList?.();
        await vi.advanceTimersByTimeAsync(0);
        expect(latest.statuses.find(row => row.relationshipId === 'r0')).toMatchObject({ conflictCount: advance });
        expect(latest.statuses.find(row => row.relationshipId === 'r1')).toBe(unchanged);
        expect(published.map(row => row.relationshipId)).toEqual(['r0']);
        expect(send.mock.calls.filter(([command]) => command.t === 'list')).toHaveLength(1);
        // Watch renewal can cancel and replace a parked native wait. Every
        // replacement consumes the applied cursor without another bulk read.
        const waits = send.mock.calls.map(([command]) => command).filter(command => command.t === 'wait_for_change');
        expect(waits.length).toBeGreaterThan(0);
        expect(waits.every(command => command.previousStateIndex === String(advance + 1))).toBe(true);
        expect(pendingWaits).toBe(1);
      }
      send.mockClear();
      published.length = 0;
      listGate = new Promise<void>(resolve => { releaseList = resolve; });
      sessions = sessions.map(row => row.name === 'r0' ? { ...row, conflictCount: 9 } : row);
      changes.change();
      await vi.advanceTimersByTimeAsync(0);
      expect(send.mock.calls.filter(([command]) => command.t === 'list')).toHaveLength(1);
      abort.abort();
      await observing;
      listGate = undefined;
      releaseList?.();
      await vi.advanceTimersByTimeAsync(0);
      expect(published).toHaveLength(0);
      send.mockClear();
      const resumedAbort = new AbortController();
      try {
        const resumed = controller.watchStatuses({ sinceRevision: latest.revision }, resumedAbort.signal);
        await vi.advanceTimersByTimeAsync(0);
        // The cancelled list saw cursor 5 but never applied it; resume must
        // still consume cursor 4 or the changed row would remain invisible.
        expect(send.mock.calls.find(([command]) => command.t === 'wait_for_change')?.[0])
          .toMatchObject({ previousStateIndex: '4' });
        expect(await resumed).toMatchObject({ changed: true, snapshot: { statuses: expect.arrayContaining([
          expect.objectContaining({ relationshipId: 'r0', conflictCount: 9 }),
        ]) } });
      } finally { resumedAbort.abort(); }
      await vi.advanceTimersByTimeAsync(0);
      expect(pendingWaits).toBe(0);
      send.mockClear();
      changes.change();
      await vi.advanceTimersByTimeAsync(600_000);
      expect(send).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      releaseList?.();
      abort.abort();
      await observing;
      await controller.shutdown();
      vi.useRealTimers();
    }
  });

  it.each(['mid-list mutation freshness', 'skipped mutation-owned row publishes on completion without another native change'] as const)('%s', async scenario => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const definitions = Array.from({ length: 2 }, (_, index) => ({
      ...definition, relationshipId: `r${index}`, alphaWorkspaceRefId: `a${index}`, betaWorkspaceRefId: `b${index}`,
    }));
    let sessions: MutagenSessionSummaryV1[] = definitions.map(row => ({
      identifier: `native-${row.relationshipId}`, name: row.relationshipId,
      labels: {
        'external.owner': 'happier-workspace-sync', 'external.relationship_id': row.relationshipId,
        'external.endpoint_role': 'alpha|beta', 'external.schema': 'workspace-sync-v1',
        'external.policy_digest': row.contentPolicy.policyDigest,
        'external.alpha_workspace_ref_id': row.alphaWorkspaceRefId, 'external.beta_workspace_ref_id': row.betaWorkspaceRefId,
        'external.controller_machine_id': 'm1', 'external.operation_kind': 'relationship', 'external.policy_selection': 'all_files',
      },
      alpha: { protocol: 'external', host: deriveWorkspaceSyncEndpointId(row.relationshipId, 'alpha'), path: '', state: status.endpointStates.alpha },
      beta: { protocol: 'external', host: deriveWorkspaceSyncEndpointId(row.relationshipId, 'beta'), path: '', state: status.endpointStates.beta },
      mode: 'one-way-safe', paused: false, status: 'watching', successfulCycles: 1, conflictCount: 0,
    }));
    const changes = createMutagenChangeWaitBoundary();
    let listGate: Promise<void> | undefined;
    let releaseList: (() => void) | undefined;
    let mutationGate: Promise<void> | undefined;
    let releaseMutation: (() => void) | undefined;
    const resolveWorkspaceRef = (id: string) => ({ machineId: id.startsWith('a') ? 'm1' : 'm2', rootPath: `/${id}` });
    const send = vi.fn(async (command: MutagenControlCommandV1, signal?: AbortSignal) => {
      // The native process is the only replaced boundary.
      if (command.t === 'wait_for_change') {
        if (!signal) throw new Error('Missing native cancellation');
        return { stateIndex: await changes.waitForChange(command.previousStateIndex, signal) };
      }
      if (command.t === 'list') {
        const captured = sessions;
        await listGate;
        return { sessions: captured, nextCursor: null };
      }
      if (command.t === 'get') return sessions.find(row => row.identifier === command.sessionIdentifier) ?? null;
      if (command.t === 'resume') {
        await mutationGate;
        return sessions.find(row => row.identifier === command.sessionIdentifier);
      }
      throw new Error(`Unexpected native command: ${command.t}`);
    });
    const published: WorkspaceSyncStatusV1[] = [];
    const controller = new WorkspaceSyncController({
      adapter: createWorkspaceSyncMutagenAdapter({ send, resolveWorkspaceRef }), lifecycle: lifecycle(),
      rootOwnershipManager: rootOwnership(), localMachineId: 'm1', resolveWorkspaceRef,
      onStatusPublished: row => published.push(row),
    });
    const observationAbort = new AbortController();
    let observing: Promise<void> | undefined;
    let mutation: Promise<WorkspaceSyncStatusV1> | undefined;
    try {
      for (const row of definitions) await controller.ensure(row);
      // Establish an equal mutation result before observing; equality must not
      // make a later admitted mutation invisible to read ordering.
      await controller.resume('r0');
      const first = await controller.watchStatuses({});
      if (!first.changed) throw new Error('Missing initial snapshot');
      let latest = first.snapshot;
      observing = (async () => {
        while (!observationAbort.signal.aborted) {
          const reply = await controller.watchStatuses({ sinceRevision: latest.revision }, observationAbort.signal);
          if (reply.changed) latest = reply.snapshot;
        }
      })();
      await vi.advanceTimersByTimeAsync(0);
      published.length = 0;
      send.mockClear();
      if (scenario === 'mid-list mutation freshness') {
        sessions = sessions.map(row => ({ ...row, conflictCount: 3 }));
        listGate = new Promise<void>(resolve => { releaseList = resolve; });
        changes.change();
        await vi.advanceTimersByTimeAsync(0);
        expect(send.mock.calls.some(([command]) => command.t === 'list')).toBe(true);
        sessions = sessions.map(row => row.name === 'r0' ? { ...row, conflictCount: 0 } : row);
        expect(await controller.resume('r0')).toMatchObject({ conflictCount: 0 });
        releaseList?.();
        await vi.advanceTimersByTimeAsync(0);
        expect(published.filter(row => row.relationshipId === 'r0')).toEqual([]);
      } else {
        mutationGate = new Promise<void>(resolve => { releaseMutation = resolve; });
        mutation = controller.resume('r0');
        await vi.advanceTimersByTimeAsync(0);
        expect(send.mock.calls.some(([command]) => command.t === 'resume')).toBe(true);
        let mutationSettled = false;
        void mutation.then(() => { mutationSettled = true; });
        listGate = new Promise<void>(resolve => { releaseList = resolve; });
        sessions = sessions.map(row => ({ ...row, conflictCount: 3 }));
        changes.change();
        await vi.advanceTimersByTimeAsync(0);
        expect(send.mock.calls.filter(([command]) => command.t === 'list')).toHaveLength(1);
        expect(mutationSettled).toBe(false);
        releaseList?.();
        await vi.advanceTimersByTimeAsync(0);
        // The bulk result applies r1, skips mutation-owned r0, and checkpoints
        // cursor 2 before the command completes. It will not replay this list.
        expect(published.filter(row => row.relationshipId === 'r0')).toEqual([]);
        expect(latest.statuses.find(row => row.relationshipId === 'r0')).toMatchObject({ conflictCount: 0 });
        expect(latest.statuses.find(row => row.relationshipId === 'r1')).toMatchObject({ conflictCount: 3 });
        expect(send.mock.calls.map(([command]) => command).filter(command => command.t === 'wait_for_change').at(-1))
          .toMatchObject({ previousStateIndex: '2' });
        expect(mutationSettled).toBe(false);
        send.mockClear();
        // Complete with a distinct command result, deliberately without calling
        // changes.change(): only command publication can update the projection.
        sessions = sessions.map(row => row.name === 'r0' ? { ...row, conflictCount: 1 } : row);
        releaseMutation?.();
        expect(await mutation).toMatchObject({ relationshipId: 'r0', conflictCount: 1 });
        await vi.advanceTimersByTimeAsync(0);
        expect(latest.statuses.find(row => row.relationshipId === 'r0')).toMatchObject({ conflictCount: 1 });
        expect(published.filter(row => row.relationshipId === 'r0')).toEqual([
          expect.objectContaining({ conflictCount: 1 }),
        ]);
        expect(send.mock.calls.filter(([command]) => command.t === 'list' || command.t === 'get')).toHaveLength(0);
        expect(send.mock.calls.map(([command]) => command).filter(command => command.t === 'wait_for_change')
          .every(command => command.previousStateIndex === '2')).toBe(true);
      }
      expect(published.find(row => row.relationshipId === 'r1')).toMatchObject({ conflictCount: 3 });
    } finally {
      releaseList?.();
      releaseMutation?.();
      await mutation;
      observationAbort.abort();
      await observing;
      await controller.shutdown();
      vi.useRealTimers();
    }
  });

  it('does no status observation work for ten settled minutes without a subscriber, even with a publication callback', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    let engineSession: MutagenSessionSummaryV1 = {
      identifier: 'mutagen-r1', name: 'r1',
      labels: {
        'external.owner': 'happier-workspace-sync', 'external.relationship_id': 'r1',
        'external.endpoint_role': 'alpha|beta', 'external.schema': 'workspace-sync-v1',
        'external.policy_digest': definition.contentPolicy.policyDigest,
        'external.alpha_workspace_ref_id': 'a', 'external.beta_workspace_ref_id': 'b',
        'external.controller_machine_id': 'm1', 'external.operation_kind': 'relationship',
        'external.policy_selection': 'all_files',
      },
      alpha: { protocol: 'external', host: deriveWorkspaceSyncEndpointId('r1', 'alpha'), path: '', state: status.endpointStates.alpha },
      beta: { protocol: 'external', host: deriveWorkspaceSyncEndpointId('r1', 'beta'), path: '', state: status.endpointStates.beta },
      mode: 'one-way-safe', paused: false, status: 'watching', successfulCycles: 1, conflictCount: 0,
    };
    const nativeChanges = createMutagenChangeWaitBoundary();
    // Native broker commands and process/root handles are the system boundaries.
    const send = vi.fn(async (command: MutagenControlCommandV1, signal?: AbortSignal) => {
      if (command.t === 'wait_for_change') {
        if (!signal) throw new Error('Native wait needs cancellation');
        return { stateIndex: await nativeChanges.waitForChange(command.previousStateIndex, signal) };
      }
      if (command.t === 'list') return { sessions: [engineSession], nextCursor: null };
      if (command.t === 'get') return engineSession;
      if (command.t === 'pause') {
        engineSession = { ...engineSession, paused: true };
        nativeChanges.change();
        return engineSession;
      }
      throw new Error(`Unexpected broker command: ${command.t}`);
    });
    const published: WorkspaceSyncStatusV1[] = [];
    const managerLifecycle = lifecycle();
    const controller = new WorkspaceSyncController({
      adapter: createWorkspaceSyncMutagenAdapter({ send, resolveWorkspaceRef: fixtureWorkspaceRef }),
      lifecycle: managerLifecycle,
      rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1',
      resolveWorkspaceRef: fixtureWorkspaceRef,
      onStatusPublished: (next) => published.push(next),
    });
    try {
      await controller.ensure(definition);
      await vi.advanceTimersByTimeAsync(0);
      send.mockClear();
      managerLifecycle.start.mockClear();
      published.length = 0;

      engineSession = { ...engineSession, status: 'disconnected' };
      nativeChanges.change();
      await vi.advanceTimersByTimeAsync(600_000);
      expect(send.mock.calls.length).toBe(0);
      expect(managerLifecycle.start).not.toHaveBeenCalled();
      expect(published).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);

      const abort = new AbortController();
      const iterator = controller.subscribe('r1', abort.signal)[Symbol.asyncIterator]();
      await expect(iterator.next()).resolves.toMatchObject({ done: false, value: { state: 'disconnected' } });
      expect(send.mock.calls.filter(([command]) => command.t === 'get')).toHaveLength(0);
      expect(send.mock.calls.filter(([command]) => command.t === 'list')).toHaveLength(1);
      abort.abort();
      await iterator.next();
      send.mockClear();
      managerLifecycle.start.mockClear();
      await vi.advanceTimersByTimeAsync(600_000);
      expect(send.mock.calls.length).toBe(0);
      expect(managerLifecycle.start).not.toHaveBeenCalled();

      // Real Machine registration -> controller -> adapter -> native broker boundary.
      const handlers = new Map<string, (raw: unknown, context?: RpcHandlerContext) => Promise<unknown>>();
      registerMachineWorkspaceSyncRpcHandlers({
        rpcHandlerManager: { registerHandler<TRequest, TResponse>(method: string, handler: RpcHandler<TRequest, TResponse>) {
          handlers.set(method, (raw, context) => Promise.resolve(handler(raw as TRequest, context)));
        } },
        service: { controller, prepareBetween: vi.fn(), relationshipOwner: { setEnabled: vi.fn(), stop: vi.fn(), create: vi.fn() },
          readFileAtTarget: vi.fn(), observeEntryAtTarget: vi.fn(), preflightHandoffTargetReplacement: vi.fn(),
          prepareBootstrapAtTarget: vi.fn(), releaseBootstrapAtTarget: vi.fn(), inspectRetiredState: vi.fn() },
      });
      const watch = handlers.get(RPC_METHODS.DAEMON_WORKSPACE_SYNC_WATCH);
      if (!watch) throw new Error('Workspace Sync status watch is not registered');
      const first = WorkspaceSyncStatusWatchResultV1Schema.parse(await watch({}));
      expect(first).toMatchObject({ changed: true, snapshot: { statuses: [{ state: 'disconnected' }] } });
      if (!first.changed) throw new Error('Initial watch did not return fresh status');
      await expect(watch({ sinceRevision: first.snapshot.revision, rootPath: '/caller-controlled' })).rejects.toThrow();
      let revision = first.snapshot.revision;
      let latest = first.snapshot;
      let watchCalls = 0;
      const parkedAbort = new AbortController();
      const observing = (async () => {
        while (!parkedAbort.signal.aborted) {
          watchCalls += 1;
          const reply = WorkspaceSyncStatusWatchResultV1Schema.parse(await watch({ sinceRevision: revision }, { signal: parkedAbort.signal }));
          if (reply.changed) { latest = reply.snapshot; revision = reply.snapshot.revision; }
        }
      })();
      try {
        await vi.advanceTimersByTimeAsync(0);
        send.mockClear();
        published.length = 0;
        await vi.advanceTimersByTimeAsync(600_000);
        expect(watchCalls - 1).toBe(0);
        // Mounted demand must park on the native change index, not issue GETs
        // while nothing changes. The native broker owns the parked wait.
        expect.soft(send.mock.calls.filter(([command]) => command.t === 'get')).toHaveLength(0);
        expect(send.mock.calls.every(([command]) => command.t === 'get')).toBe(true);
        expect(published).toEqual([]);

        engineSession = { ...engineSession, status: 'watching' };
        nativeChanges.change();
        await vi.advanceTimersByTimeAsync(1_000);
        expect(latest.statuses[0]?.state).toBe('watching');
        expect(published).toHaveLength(1);
        send.mockRejectedValueOnce(new Error('engine temporarily unavailable'));
        engineSession = { ...engineSession, status: 'watching', conflictCount: 1 };
        nativeChanges.change();
        await vi.advanceTimersByTimeAsync(0);
        expect(latest.statuses[0]?.state).toBe('watching');
        // Follow the owner's jittered recovery timer, not a guessed delay.
        await vi.runOnlyPendingTimersAsync();
        expect(latest.statuses[0]).toMatchObject({ state: 'conflicted', conflictCount: 1 });
        const secondAbort = new AbortController();
        const secondWatch = watch({ sinceRevision: revision }, { signal: secondAbort.signal });
        try {
          parkedAbort.abort();
          await observing;
          engineSession = { ...engineSession, conflictCount: 3 };
          nativeChanges.change();
          await vi.advanceTimersByTimeAsync(1_000);
          expect(WorkspaceSyncStatusWatchResultV1Schema.parse(await secondWatch))
            .toMatchObject({ changed: true, snapshot: { statuses: [{ conflictCount: 3 }] } });
        } finally { secondAbort.abort(); }
      } finally {
        parkedAbort.abort();
        await observing;
      }
      send.mockClear();
      managerLifecycle.start.mockClear();
      await vi.advanceTimersByTimeAsync(600_000);
      expect(send).not.toHaveBeenCalled();
      expect(managerLifecycle.start).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      engineSession = { ...engineSession, status: 'disconnected', conflictCount: 0 };
      nativeChanges.change();
      expect(WorkspaceSyncStatusWatchResultV1Schema.parse(await watch({})))
        .toMatchObject({ changed: true, snapshot: { statuses: [{ state: 'disconnected' }] } });
      let releaseList!: () => void;
      let enteredList!: () => void;
      const listGate = new Promise<void>(resolve => { releaseList = resolve; });
      const listStarted = new Promise<void>(resolve => { enteredList = resolve; });
      send.mockImplementationOnce(async command => {
        if (command.t !== 'list') throw new Error('Expected a fresh watch read');
        const captured = engineSession;
        enteredList();
        await listGate;
        return { sessions: [captured], nextCursor: null };
      });
      const staleRead = watch({});
      await listStarted;
      engineSession = { ...engineSession, status: 'watching', conflictCount: 2 };
      nativeChanges.change();
      try { await controller.ensure(definition); } finally { releaseList(); }
      expect(WorkspaceSyncStatusWatchResultV1Schema.parse(await staleRead))
        .toMatchObject({ changed: true, snapshot: { statuses: [{ state: 'conflicted', conflictCount: 2 }] } });
      const baseline = WorkspaceSyncStatusWatchResultV1Schema.parse(await watch({}));
      if (!baseline.changed) throw new Error('Expected a status baseline');
      const mutationAbort = new AbortController();
      const duringWait = watch({ sinceRevision: baseline.snapshot.revision }, { signal: mutationAbort.signal });
      try {
        await vi.advanceTimersByTimeAsync(0);
        // Pause must reach the engine even while its status wait is parked.
        await expect(controller.pause('r1')).resolves.toMatchObject({ state: 'paused' });
        expect(WorkspaceSyncStatusWatchResultV1Schema.parse(await duringWait))
          .toMatchObject({ changed: true, snapshot: { statuses: [{ state: 'paused' }] } });
      } finally { mutationAbort.abort(); }
    } finally {
      await controller.shutdown();
      vi.useRealTimers();
    }
  });

  it('preserves the last known status across a transient observation failure and publishes recovery', async () => {
    const recovered = { ...status, state: 'conflicted' as const, conflictCount: 1 };
    const list = vi.fn()
      .mockRejectedValueOnce(new Error('manager temporarily unavailable'))
      .mockResolvedValue([recovered]);
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({ list }),
      lifecycle: lifecycle(),
      rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1',
      resolveWorkspaceRef: fixtureWorkspaceRef,
    });
    await controller.ensure(definition);

    const abort = new AbortController();
    const iterator = controller.subscribe('r1', abort.signal)[Symbol.asyncIterator]();
    await expect(iterator.next()).resolves.toEqual({ done: false, value: recovered });
    expect(list).toHaveBeenCalledTimes(2);

    abort.abort();
    await iterator.next();
    await controller.shutdown();
  });

  it('[p03redesign.I6] retries an unavailable engine on the shared connection backoff, not every second', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const waitForChange = vi.fn(async () => { throw new Error('manager unavailable'); });
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter({ waitForChange }),
      lifecycle: lifecycle(),
      rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1',
      resolveWorkspaceRef: fixtureWorkspaceRef,
    });
    const abort = new AbortController();
    try {
      await controller.ensure(definition);
      const iterator = controller.subscribe('r1', abort.signal)[Symbol.asyncIterator]();
      void iterator.next().catch(() => undefined);
      await vi.advanceTimersByTimeAsync(0);
      const first = waitForChange.mock.calls.length;
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect({ engineRetriesPerFiveMinutes: waitForChange.mock.calls.length - first })
        .toEqual({ engineRetriesPerFiveMinutes: 9 });
    } finally {
      abort.abort();
      random.mockRestore();
      await vi.advanceTimersByTimeAsync(0);
      vi.useRealTimers();
      await controller.shutdown();
    }
  });

  it('routes bounded file reads to the selected authenticated WorkspaceRef without sending a root path', async () => {
    const readFileAtTarget = vi.fn(async () => ({
      status: 'text' as const, text: 'hello', digest: 'd'.repeat(40), size: 5,
    }));
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter(), lifecycle: lifecycle(), rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1', readFileAtTarget,
      resolveWorkspaceRef: (id) => ({ machineId: id === 'a' ? 'm1' : 'm2', rootPath: `/${id}` }),
    });
    await controller.ensure(definition);

    await expect(controller.readFile({
      relationshipId: 'r1', side: 'beta', path: 'src/file.ts',
      expectedDigest: 'cccccccccccccccccccccccccccccccccccccccc', maxBytes: 1024,
    })).resolves.toMatchObject({ status: 'text', text: 'hello' });

    expect(readFileAtTarget).toHaveBeenCalledWith({
      relationshipId: 'r1', targetMachineId: 'm2', targetWorkspaceRefId: 'b',
      path: 'src/file.ts', expectedDigest: 'cccccccccccccccccccccccccccccccccccccccc', maxBytes: 1024, signal: undefined,
    });
    await controller.terminate('r1');
  });

  it('reads the fenced local source directly while the target preview remains on target authority', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-controller-source-preview-'));
    const sourceRoot = join(fixture, 'source');
    await mkdir(sourceRoot);
    await writeFile(join(sourceRoot, 'source.txt'), 'source bytes');
    const readFileAtTarget = vi.fn(async () => ({
      status: 'text' as const, text: 'target bytes', digest: 'target-digest', size: 12,
    }));
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter(),
      lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localMachineId: 'm1',
      readFileAtTarget,
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: sourceRoot }
        : { machineId: 'm2', rootPath: '/remote/b' },
    });
    try {
      await controller.ensure(definition);

      const [sourcePreview, targetPreview] = await Promise.all([
        controller.readFile({ relationshipId: 'r1', side: 'alpha', path: 'source.txt', maxBytes: 1024 }),
        controller.readFile({ relationshipId: 'r1', side: 'beta', path: 'target.txt', maxBytes: 1024 }),
      ]);

      expect(sourcePreview).toMatchObject({ status: 'text', text: 'source bytes' });
      expect(targetPreview).toMatchObject({ status: 'text', text: 'target bytes' });
      expect(readFileAtTarget).toHaveBeenCalledOnce();
      expect(readFileAtTarget).toHaveBeenCalledWith(expect.objectContaining({
        relationshipId: 'r1', targetMachineId: 'm2', targetWorkspaceRefId: 'b', path: 'target.txt',
      }));
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('reports an unfenced error-state relationship as recoverable and reacquires custody on resume', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-controller-unfenced-recovery-'));
    const sourceRoot = join(fixture, 'source');
    await mkdir(sourceRoot);
    await writeFile(join(sourceRoot, 'source.txt'), 'source bytes');
    let targetAvailable = false;
    const controller: WorkspaceSyncController = new WorkspaceSyncController({
      adapter: completeAdapter(),
      lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: sourceRoot }
        : { machineId: 'm2', rootPath: '/remote/b' },
      prepareRelationshipTarget: async () => {
        if (!targetAvailable) throw new RpcError('Target unavailable', 'peer_unavailable');
      },
      recoverConflictResolutionAtTarget: async ({ relationshipId, targetWorkspaceRefId }) => {
        if (targetWorkspaceRefId === 'a') {
          const endpoint = await controller.resolveLocalResolutionEndpoint(relationshipId, targetWorkspaceRefId);
          if (!endpoint) throw new Error('Missing local recovery endpoint');
          await endpoint.assertCurrentAuthority();
        }
        return { status: 'settled' };
      },
    });
    const readSource = () => controller.readFile({
      relationshipId: 'r1', side: 'alpha', path: 'source.txt', maxBytes: 1024,
    });
    try {
      await expect(controller.rehydrateFromSettings([definition])).resolves.toEqual([
        expect.objectContaining({ relationshipId: 'r1', state: 'error', errorCode: 'peer_unavailable' }),
      ]);
      await expect(readSource()).rejects.toMatchObject({ code: 'relationship_not_ready' });
      await expect(controller.resolveLocalResolutionEndpoint('r1', 'a')).rejects.toMatchObject({ code: 'relationship_not_ready' });

      targetAvailable = true;
      await expect(controller.resume('r1')).resolves.toMatchObject({ state: 'watching' });
      await expect(readSource()).resolves.toMatchObject({ status: 'text', text: 'source bytes' });
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('fails a local source preview closed when the fenced root object is replaced before access', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-controller-source-preview-fence-'));
    const sourceRoot = join(fixture, 'source');
    const retainedRoot = join(fixture, 'retained-source');
    await mkdir(sourceRoot);
    await writeFile(join(sourceRoot, 'source.txt'), 'retained bytes');
    const readFileAtTarget = vi.fn(async () => ({ status: 'missing' as const }));
    const controller = new WorkspaceSyncController({
      adapter: completeAdapter(),
      lifecycle: lifecycle(),
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      localMachineId: 'm1',
      readFileAtTarget,
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: sourceRoot }
        : { machineId: 'm2', rootPath: '/remote/b' },
    });
    try {
      await controller.ensure(definition);
      await rename(sourceRoot, retainedRoot);
      await mkdir(sourceRoot);
      await writeFile(join(sourceRoot, 'source.txt'), 'replacement bytes');

      await expect(controller.readFile({
        relationshipId: 'r1', side: 'alpha', path: 'source.txt', maxBytes: 1024,
      })).rejects.toMatchObject({ code: 'workspace_root_ownership_lost' });
      expect(readFileAtTarget).not.toHaveBeenCalled();
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });


});

describe('WorkspaceSyncController copy_once restart recovery', () => {
  it('does not commit recovered target custody from historical cycles when the finite result has problems', async () => {
    const operation = {
      v: 1 as const, operationId: 'copy-restart-problem', controllerMachineId: 'm1',
      alphaWorkspaceRefId: 'a', betaWorkspaceRefId: 'b',
      contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) },
    };
    let discoveryCount = 0;
    const adapter = completeAdapter({
      discoverCopyOnceRecoveries: vi.fn(async () => (++discoveryCount === 1 ? [operation] : [])),
      copyOnce: vi.fn(async () => ({
        ...status,
        relationshipId: operation.operationId,
        mode: 'copy_once' as const,
        state: 'error' as const,
        endpointStates: {
          ...status.endpointStates,
          beta: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 1 },
        },
      })),
      rehydrate: vi.fn(async () => []),
    });
    const releaseTarget = vi.fn(async () => undefined);
    const controller = new WorkspaceSyncController({
      adapter, lifecycle: lifecycle(), localMachineId: 'm1', rootOwnershipManager: rootOwnership(),
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: '/a' }
        : { machineId: 'm2', rootPath: '/b' },
      recoverCopyOnceTarget: vi.fn(async () => ({ release: releaseTarget })),
    });

    await expect(controller.rehydrateFromSettings([])).rejects.toMatchObject({ code: 'workspace_sync_not_clean' });
    expect(releaseTarget).toHaveBeenCalledWith('abort');
    expect(releaseTarget).not.toHaveBeenCalledWith('commit');
  });

  it('reacquires exact roots and target authority before settling the same persisted operation', async () => {
    const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const operation = {
      v: 1 as const,
      operationId: 'copy-restart-1',
      controllerMachineId: 'm1',
      alphaWorkspaceRefId: 'a',
      betaWorkspaceRefId: 'b',
      contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) },
    };
    const copyOnce = vi.fn(async () => ({
      ...status,
      relationshipId: operation.operationId,
      mode: 'copy_once' as const,
    }));
    let discoveryCount = 0;
    const adapter = completeAdapter({
      discoverCopyOnceRecoveries: vi.fn(async () => {
        discoveryCount += 1;
        return discoveryCount === 1 ? [operation] : [];
      }),
      copyOnce,
      rehydrate: vi.fn(async () => []),
    });
    const releaseTarget = vi.fn(async () => undefined);
    const recoverCopyOnceTarget = vi.fn(async () => ({ release: releaseTarget }));
    const ownership = rootOwnership();
    const controller = new WorkspaceSyncController({
      adapter,
      lifecycle: lifecycle(),
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: '/a' }
        : { machineId: 'm2', rootPath: '/b' },
      rootOwnershipManager: ownership,
      recoverCopyOnceTarget,
    });

    await expect(controller.rehydrateFromSettings([])).resolves.toEqual([]);

    expect(ownership.tryAcquire).toHaveBeenCalledWith({
      ownerId: operation.operationId,
      canonicalRoot: '/a',
      operation: 'sync',
    });
    expect(recoverCopyOnceTarget).toHaveBeenCalledWith(operation);
    expect(copyOnce).toHaveBeenCalledWith(operation);
    expect(releaseTarget).toHaveBeenCalledWith('commit');
    expect(adapter.terminate).not.toHaveBeenCalled();
    expect(adapter.rehydrate).toHaveBeenCalledWith([], undefined, new Set(), new Set());
  });

  it('retains recovered root and target fences until terminal cleanup succeeds', async () => {
    const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const operation = {
      v: 1 as const, operationId: 'copy-restart-pending', controllerMachineId: 'm1',
      alphaWorkspaceRefId: 'a', betaWorkspaceRefId: 'b',
      contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) },
    };
    let discoveryCount = 0;
    const adapter = completeAdapter({
      discoverCopyOnceRecoveries: vi.fn(async () => {
        discoveryCount += 1;
        return discoveryCount === 1 ? [operation] : [];
      }),
      copyOnce: vi.fn(async () => ({ ...status, relationshipId: operation.operationId, mode: 'copy_once' as const })),
      rehydrate: vi.fn(async () => []),
    });
    const releaseRoot = vi.fn(async () => undefined);
    const rootOwnershipManager = {
      tryAcquire: vi.fn(async (owner) => ({
        owner: { ...owner, rootFingerprint: null },
        assertCurrentRootIdentity: async () => undefined,
        bindCurrentRootIdentity: vi.fn(async () => undefined),
        release: releaseRoot,
      })),
    };
    let targetReleaseAttempts = 0;
    const releaseTarget = vi.fn(async () => {
      targetReleaseAttempts += 1;
      if (targetReleaseAttempts === 1) throw new Error('target release unavailable');
    });
    const recoverCopyOnceTarget = vi.fn(async () => ({ release: releaseTarget }));
    const controller = new WorkspaceSyncController({
      adapter, lifecycle: lifecycle(), localMachineId: 'm1', rootOwnershipManager,
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: '/a' }
        : { machineId: 'm2', rootPath: '/b' },
      recoverCopyOnceTarget,
    });

    await expect(controller.rehydrateFromSettings([])).rejects.toMatchObject({ code: 'indeterminate' });
    expect(releaseRoot).not.toHaveBeenCalled();
    await expect(controller.rehydrateFromSettings([])).resolves.toEqual([]);
    expect(recoverCopyOnceTarget).toHaveBeenCalledTimes(1);
    expect(releaseTarget).toHaveBeenCalledTimes(2);
    expect(releaseRoot).toHaveBeenCalledTimes(1);
  });

  it('retains a failed copy target shutdown release for a later shutdown retry', async () => {
    const operation = {
      v: 1 as const, operationId: 'copy-shutdown-pending', controllerMachineId: 'm1',
      alphaWorkspaceRefId: 'a', betaWorkspaceRefId: 'b',
      contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) },
    };
    const adapter = completeAdapter({
      discoverCopyOnceRecoveries: vi.fn(async () => [operation]),
      copyOnce: vi.fn(async () => {
        throw Object.assign(new Error('copy result unknown'), { code: 'indeterminate' });
      }),
      rehydrate: vi.fn(async () => []),
    });
    const targetFailure = new Error('target release unavailable');
    const releaseTarget = vi.fn()
      .mockRejectedValueOnce(targetFailure)
      .mockResolvedValueOnce(undefined);
    const releaseRoot = vi.fn(async () => undefined);
    const controller = new WorkspaceSyncController({
      adapter,
      lifecycle: lifecycle(),
      localMachineId: 'm1',
      rootOwnershipManager: { tryAcquire: vi.fn(async (owner) => ({
        owner: { ...owner, rootFingerprint: null },
        assertCurrentRootIdentity: async () => undefined,
        bindCurrentRootIdentity: vi.fn(async () => undefined),
        release: releaseRoot,
      })) },
      resolveWorkspaceRef: (id) => id === 'a'
        ? { machineId: 'm1', rootPath: '/a' }
        : { machineId: 'm2', rootPath: '/b' },
      recoverCopyOnceTarget: vi.fn(async () => ({ release: releaseTarget })),
    });

    await expect(controller.rehydrateFromSettings([])).rejects.toMatchObject({ code: 'indeterminate' });
    await expect(controller.shutdown()).rejects.toMatchObject({ errors: [targetFailure] });
    expect(releaseTarget).toHaveBeenCalledOnce();
    expect(releaseRoot).toHaveBeenCalledOnce();

    await expect(controller.shutdown()).resolves.toBeUndefined();
    expect(releaseTarget).toHaveBeenCalledTimes(2);
    expect(releaseRoot).toHaveBeenCalledOnce();
  });

  it('fails closed on flush, resume, and openExternalStream for disabled relationships without conflict recovery or stream open, and allows stream open during re-enable', async () => {
    const disabled = { ...definition, enabled: false };
    const disabledRemote = { ...definition, relationshipId: 'r2', alphaWorkspaceRefId: 'a2', betaWorkspaceRefId: 'b2', enabled: false };
    const pausedStatus = { ...status, state: 'paused' as const };
    const recoverConflictResolutionAtTarget = vi.fn(async () => ({ recovered: false as const }));
    const openLocalWorkspaceAgentStream = vi.fn(async () => ({ stream: new PassThrough(), stop: async () => undefined }));
    const openManagedWorkspaceAgentStream = vi.fn(async () => ({ stream: new PassThrough(), stop: async () => undefined }));
    const openPrivateLocalWorkspaceAgentStream = vi.fn(async () => ({ stream: new PassThrough(), stop: async () => undefined }));
    const openMachineCarrierTunnel = vi.fn(async () => { throw new Error('unexpected remote carrier open'); });
    let controller!: WorkspaceSyncController;
    let openDuringEnsureSucceeded = false;
    const adapter = completeAdapter({
      rehydrate: vi.fn(async () => [pausedStatus, { ...pausedStatus, relationshipId: 'r2' }]),
      ensure: vi.fn(async (rel: WorkspaceSyncRelationshipV1) => {
        const stream = await controller.openExternalStream({ endpointId: deriveWorkspaceSyncEndpointId(rel.relationshipId, 'beta') });
        stream.destroy();
        openDuringEnsureSucceeded = true;
        return status;
      }),
    });
    controller = new WorkspaceSyncController({
      adapter,
      lifecycle: lifecycle(),
      rootOwnershipManager: rootOwnership(),
      localMachineId: 'm1',
      resolveWorkspaceRef: (id) => {
        if (id === 'a') return { machineId: 'm1', rootPath: '/a' };
        if (id === 'b') return { v: 2 as const, kind: 'managed' as const, managedId: 'managed-b', controller: { machineId: 'm1', installationId: 'inst-1' }, rootPath: '/b' };
        if (id === 'a2') return { machineId: 'm1', rootPath: '/a2' };
        return { machineId: 'm2', rootPath: '/b2' };
      },
      recoverConflictResolutionAtTarget,
      openLocalWorkspaceAgentStream,
      openManagedWorkspaceAgentStream,
      openPrivateLocalWorkspaceAgentStream,
      openMachineCarrierTunnel,
    });

    await controller.rehydrateFromSettings([disabled, disabledRemote]);
    recoverConflictResolutionAtTarget.mockClear();
    adapter.flush.mockClear();
    adapter.resume.mockClear();

    await expect(controller.flush(disabled.relationshipId)).rejects.toMatchObject({ code: 'relationship_not_ready' });
    await expect(controller.resume(disabled.relationshipId)).rejects.toMatchObject({ code: 'relationship_not_ready' });
    expect(recoverConflictResolutionAtTarget).not.toHaveBeenCalled();
    expect(adapter.flush).not.toHaveBeenCalled();
    expect(adapter.resume).not.toHaveBeenCalled();

    // Refuse private-local (alpha), managed (beta), and remote (r2 beta) stream opens on disabled relationships.
    await expect(controller.openExternalStream({
      endpointId: deriveWorkspaceSyncEndpointId(disabled.relationshipId, 'alpha'),
    })).rejects.toMatchObject({ code: 'relationship_not_owned' });
    await expect(controller.openExternalStream({
      endpointId: deriveWorkspaceSyncEndpointId(disabled.relationshipId, 'beta'),
    })).rejects.toMatchObject({ code: 'relationship_not_owned' });
    await expect(controller.openExternalStream({
      endpointId: deriveWorkspaceSyncEndpointId(disabledRemote.relationshipId, 'beta'),
    })).rejects.toMatchObject({ code: 'relationship_not_owned' });
    expect(openLocalWorkspaceAgentStream).not.toHaveBeenCalled();
    expect(openManagedWorkspaceAgentStream).not.toHaveBeenCalled();
    expect(openPrivateLocalWorkspaceAgentStream).not.toHaveBeenCalled();
    expect(openMachineCarrierTunnel).not.toHaveBeenCalled();

    await expect(controller.ensure({ ...disabled, enabled: true }, undefined, {
      transient: true,
      targetBootstrap: 'use_existing',
    })).resolves.toMatchObject({ relationshipId: disabled.relationshipId, state: 'watching' });
    expect(openDuringEnsureSucceeded).toBe(true);
    expect(openManagedWorkspaceAgentStream).toHaveBeenCalledOnce();
  });
});

function completeAdapter(overrides: Record<string, unknown> = {}) {
  return {
    waitForChange: createMutagenChangeWaitBoundary().waitForChange,
    discoverCopyOnceRecoveries: vi.fn(async () => []), rehydrate: vi.fn(async () => [status]), ensure: vi.fn(async () => status), copyOnce: vi.fn(async () => status), get: vi.fn(async () => status),
    list: vi.fn(async () => [status]), flush: vi.fn(async () => status), pause: vi.fn(async () => status),
    resume: vi.fn(async () => status), terminate: vi.fn(async () => undefined),
    listConflicts: vi.fn(async () => ({ status: 'page' as const, relationshipId: 'r1', totalCount: 0, nextCursor: null, conflicts: [] })),
    diagnoseSelection: vi.fn(async () => ({ status: 'unknown' as const, reason: 'selection_unavailable' as const })),
    ...overrides,
  };
}

function lifecycle() { return { start: vi.fn(async () => undefined), stop: vi.fn(async () => undefined) }; }
function rootOwnership() {
  return { tryAcquire: vi.fn(async (owner) => ({
    owner: { ...owner, rootFingerprint: null },
    assertCurrentRootIdentity: async () => undefined,
    bindCurrentRootIdentity: vi.fn(async () => undefined),
    release: vi.fn(async () => undefined),
  })) };
}
