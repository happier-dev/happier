import { describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { deriveWorkspaceSyncRelationshipId } from '@happier-dev/protocol/workspaces/workspaceSyncAdmissionV1';
import { SessionHandoffWorkspaceEndpointsHandbackV1Schema, type WorkspaceSyncRelationshipV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { buildWorkspaceSyncRelationshipV1 } from '@happier-dev/protocol/workspaces/workspaceSyncRequestRowsV1';
import { materializeWorkspaceSyncEndpointsV1 } from '@happier-dev/protocol/workspaces/workspaceRefMaterializationV1';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { createSocketRpcContinuation, socketRpcCodec } from '@happier-dev/sync-client';
import { decodeBase64, decrypt, encodeBase64, encrypt } from '@/api/encryption';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerMachineSessionHandoffRpcHandlers } from '@/api/machine/sessionHandoff/handlers';
import { createScmBackendRegistry } from '@/scm/registry';
import { createDeferred } from '@/testkit/async/deferred';
import { withTempDir } from '@/testkit/fs/tempDir';
import { computeWorkspaceSyncPolicyDigest } from '@/workspaces/sync/workspaceSyncTypes';
import { createPlainProjectAccountRowsSnapshotFixture } from '@/workspaces/projectAccountRowsFixture.testkit';
import { createWorkspaceSyncTargetAuthority } from '@/workspaces/sync/workspaceSyncTargetAuthority';
import { createWorkspaceRootOwnershipManager } from '@/workspaces/sync/workspaceSyncRootOwnership';
import { materializeLocalWorkspaceSyncSeed, materializeWorkspaceSyncSeedExport, resolveWorkspaceSyncSeedTransfer } from '@/workspaces/sync/workspaceSyncSeedTransfer';
import type { WorkspaceSyncHandoffAdapter } from '@/workspaces/sync/workspaceSyncHandoffAdapter';
import { createProductionDaemonWorkspaceSyncRuntime, createWorkspaceDestinationApprovalAuthorizer } from '@/daemon/startup/createProductionDaemonWorkspaceSyncRuntime';
import { createDaemonWorkspaceSyncRuntime, type DaemonWorkspaceSyncRuntimeDependencies } from '@/daemon/startup/createDaemonWorkspaceSyncRuntime';
import { readOrCreateInstallationIdentitySync } from '@/daemon/identity/store';
import { createHostActionOperationRuntime } from './createHostActionOperationRuntime';
import { createActionOperationStore } from './actionOperationStore';
import { prepareProjectOpenReceiptPersistence } from './projectOpenReceiptPersistence';
import { createTrackedSessionHandoffCoordinator } from './createTrackedSessionHandoffCoordinator';

type MachineCallInput = Parameters<NonNullable<Parameters<typeof createTrackedSessionHandoffCoordinator>[0]['callMachine']>>[0];
type Listener = (...args: unknown[]) => void;

const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
const keepSynced = { kind: 'create_relationship' as const, mode: 'keep_synced' as const, flushBeforeCommit: true as const,
  contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) } };
const copyOnce = { kind: 'copy_once' as const, contentPolicy: keepSynced.contentPolicy };

/**
 * The App Action executor, source daemon RPC ingress and coordinator, and
 * receiving Machine's replacement authority stay real. The relay is in-process.
 * Local copies exercise target materialization and stop before the source export.
 * The App half commits through the same shared paired materializer its Account
 * row owner uses (that owner is proven in projectAccountRowsSync.test.ts).
 */
async function runJourney(
  scenario: 'keep_synced' | 'app_leaves' | 'copy_once',
  replacement?: { mode: 'plain' | 'e2ee'; yes: boolean; changeActionId?: true; local?: true; changeRoot?: true; stopDuringCopy?: true; waitForCopy?: true; caller?: 'guest' | 'program'; omitTargetAuthority?: true },
) {
  return await withTempDir('handoff-endpoints-', async activeServerDir => {
    const order: string[] = [];
    const accountRows: WorkspaceRefV1[] = [];
    const captures: Array<Readonly<{ release?: true }>> = [];
    const sessionId = `c${'e'.repeat(24)}`;
    const daemonListeners = new Map<string, Set<Listener>>();
    const appListeners = new Map<string, Set<Listener>>();
    const daemonRequestId = `rpc_${randomUUID()}`;
    const appRequestId = `rpc_${randomUUID()}`;
    const targetPath = replacement ? join(activeServerDir, 'existing') : '/members/requester/workspace';
    const targetMachineId = replacement?.local ? 'source' : 'target';
    const sourcePath = replacement?.local ? join(activeServerDir, 'source') : '/source/workspace';
    const encryptionMode = replacement?.mode ?? 'plain';
    const encryptionKey = new Uint8Array(32).fill(37);
    const encryptionVariant = 'dataKey' as const;
    const content = encryptionMode === 'e2ee' ? { mode: 'e2ee' as const, cipher: {
      encryptRaw: async (value: unknown, version?: 1) => encodeBase64(encrypt(encryptionKey, encryptionVariant, value, version)),
      decryptRaw: async (value: string) => decrypt(encryptionKey, encryptionVariant, decodeBase64(value)),
    } } : { mode: 'plain' as const };
    if (replacement) {
      await mkdir(targetPath);
      await writeFile(join(targetPath, 'destination-only.txt'), 'keep this file');
    }
    if (replacement?.local) {
      await mkdir(sourcePath);
      await writeFile(join(sourcePath, 'source-only.txt'), 'copy this file');
    }
    const relationships: WorkspaceSyncRelationshipV1[] = [];
    const getProjectSnapshot = () => createPlainProjectAccountRowsSnapshotFixture({
        workspaceRefs: replacement?.local ? [
          { id: 'source-ref', serverId: 'home-1', machineId: 'source', rootPath: sourcePath, createdAtMs: 1 },
          { id: 'target-ref', serverId: 'home-1', machineId: targetMachineId, rootPath: targetPath, createdAtMs: 1 },
        ] : [],
        relationships, organizations: [], rows: [],
        graphRevision: 1, loadedAtMs: 1, scopeKey: 'account-1',
    });
    const target = createWorkspaceSyncTargetAuthority({
      localServerId: 'home-1', localMachineId: targetMachineId, localAccountId: 'account-1', getProjectSnapshot,
      callMachineRpc: async () => { throw new Error('Unexpected outbound target RPC'); },
      assertTargetReplacementAuthorized: createWorkspaceDestinationApprovalAuthorizer(),
      bootstrap: { materializationDirectory: join(activeServerDir, 'staging'),
        rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(activeServerDir, 'locks') }),
        materializeLocalSeed: async ({ operationId, sourcePath, canonicalRoot, contentPolicy, materializationReceiptPath,
          originalTargetExists, targetFence }) => materializeLocalWorkspaceSyncSeed({
          operationId, sourcePath, targetPath: canonicalRoot, activeServerDir, materializationReceiptPath,
          originalTargetExists, targetFence, workspaceTransfer: resolveWorkspaceSyncSeedTransfer(contentPolicy),
          registry: createScmBackendRegistry([]),
        }),
      },
    });
    const listen = (map: Map<string, Set<Listener>>) => ({
      on(event: string, listener: Listener) { const set = map.get(event) ?? new Set(); set.add(listener); map.set(event, set); },
      off(event: string, listener: Listener) { map.get(event)?.delete(listener); },
    });
    const deliver = (map: Map<string, Set<Listener>>, event: string, value: unknown) => {
      for (const listener of [...map.get(event) ?? []]) listener(value);
    };
    // Home relay: continuation frames cross between the two live requests only.
    const daemonSocket = { connected: true, id: 'daemon-socket', ...listen(daemonListeners),
      emit(event: string, ...args: unknown[]) {
        if (event !== SOCKET_RPC_EVENTS.CONTINUATION) return;
        const frame = args[0] as { params: unknown; callId: string; reply?: true; notification?: true };
        deliver(appListeners, event, { requestId: appRequestId, senderSocketId: 'daemon-socket', params: frame.params,
          callId: frame.callId, ...(frame.reply ? { reply: true } : {}), ...(frame.notification ? { notification: true } : {}) });
      } };
    const appSocket = { connected: true, ...listen(appListeners),
      emit(event: string, ...args: unknown[]) {
        if (event !== SOCKET_RPC_EVENTS.CONTINUATION) return;
        const frame = args[0] as { params: unknown; callId: string; reply?: true };
        deliver(daemonListeners, event, { requestId: daemonRequestId, senderSocketId: 'app-socket', params: frame.params,
          callId: frame.callId, ...(frame.reply ? { reply: true } : {}) });
      } };
    const appLeaves = new AbortController();
    const app = createSocketRpcContinuation({ socket: appSocket as never, requestId: appRequestId,
      method: `source:${RPC_METHODS.DAEMON_SESSION_HANDOFF_START_V3}`, content, signal: appLeaves.signal,
      onRequest: async value => {
        const handback = SessionHandoffWorkspaceEndpointsHandbackV1Schema.parse(value);
        order.push('app_handback');
        if (scenario === 'app_leaves') {
          // The person closes the App while the operation waits; the relay cancels its request.
          appLeaves.abort();
          deliver(daemonListeners, SOCKET_RPC_EVENTS.CANCEL, { requestId: daemonRequestId });
          return await new Promise(() => {});
        }
        const pair = materializeWorkspaceSyncEndpointsV1(accountRows, handback, { nowMs: () => 1, createId: () => randomUUID() });
        accountRows.splice(0, accountRows.length, ...pair.workspaceRefs);
        order.push('app_rows_committed');
        return { sourceWorkspaceRefId: pair.source.id, targetWorkspaceRefId: pair.target.id };
      } });
    deliver(appListeners, SOCKET_RPC_EVENTS.CONTINUATION, { requestId: appRequestId, selectedSocketId: 'daemon-socket' });

    const callMachine = vi.fn(async (input: MachineCallInput) => {
      if (input.method === RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V3_GET) {
        return { protocolVersion: 3, atomicTargetResume: false, targetCleanup: false };
      }
      if (input.method === RPC_METHODS.DAEMON_SESSION_HANDOFF_WORKSPACE_CAPTURE_V3) {
        const request = (input.request as { input: { release?: true } }).input;
        captures.push(request);
        if (request.release) return { ok: true, capture: 'released' };
        order.push('target_capture');
        if (replacement?.local) return { ok: true, capture: 'not_required' };
        return { ok: true, capture: 'member', sourceWorkspaceRefId: 'source-ref',
          targetRootPath: targetPath, targetWorkspaceRefId: 'target-ref' };
      }
      throw Object.assign(new Error('RPC method not available'), { rpcErrorCode: 'RPC_METHOD_NOT_AVAILABLE' });
    });
    const copyStarted = createDeferred<string>();
    const releaseCopy = createDeferred();
    const openReceipts = () => prepareProjectOpenReceiptPersistence({ directory: join(activeServerDir, 'operations'),
      keyPath: join(activeServerDir, 'key.json'), accountId: 'account-1', machineId: 'source' });
    const runtime = createHostActionOperationRuntime({ machineId: 'source', resolveAccountId: async () => 'account-1',
      ...(replacement?.stopDuringCopy ? { projectOpenReceiptPersistence: await openReceipts() } : {}),
      supportsCoreCancellation: actionId => actionId === 'session.handoff' });
    let selectRelationshipOwner: DaemonWorkspaceSyncRuntimeDependencies['resolveHandoffRelationshipOwner'];
    let sourceRuntime: Awaited<ReturnType<typeof createProductionDaemonWorkspaceSyncRuntime>> | undefined;
    let installationId: string | undefined;
    const prepare = vi.fn<WorkspaceSyncHandoffAdapter['prepare']>(async (input, _authority, context) => {
      order.push('sync_prepare');
      if (replacement?.waitForCopy) {
        input.onCopyStarted?.();
        copyStarted.resolve(targetPath);
        await releaseCopy.promise;
      }
      if (replacement?.stopDuringCopy) {
        input.onCopyStarted?.();
        await materializeWorkspaceSyncSeedExport({
          operationId: input.operationId, targetPath, signal: input.signal,
          requestPayload: async ({ destinationPath, signal }) => {
            await writeFile(destinationPath, 'partial transfer');
            copyStarted.resolve(destinationPath);
            const onStop = () => releaseCopy.resolve();
            signal.addEventListener('abort', onStop, { once: true });
            try {
              if (signal.aborted) return;
              await releaseCopy.promise;
            } finally { signal.removeEventListener('abort', onStop); }
          },
          materializeWorkspaceExportArtifacts: async () => { throw new Error('Unexpected target publication'); },
        });
      }
      if (replacement?.local) {
        if (!selectRelationshipOwner) throw new Error('Missing production Workspace Sync relationship owner');
        await selectRelationshipOwner(input, context);
        const sync = scenario === 'keep_synced';
        const relationshipId = deriveWorkspaceSyncRelationshipId(input.operationId);
        const refs = getProjectSnapshot().workspaceRefs;
        const relationship = sync ? buildWorkspaceSyncRelationshipV1({
          relationshipId, controllerMachineId: 'source', source: refs[0]!, target: refs[1]!,
          purpose: 'project_files', mode: keepSynced.mode, contentPolicy: keepSynced.contentPolicy, enabled: true, nowMs: 1,
        }) : undefined;
        // The relay's Account-row boundary exposes the disabled intent staged before target preparation.
        if (relationship) relationships.push({ ...relationship, enabled: false });
        const bootstrapOperationId = sync ? relationshipId : input.operationId;
        // The relay can deliver installed Machine admission without attaching a caller authority.
        const targetContext = replacement.omitTargetAuthority ? { ...context, callerAuthority: undefined } : context;
        await target.prepareBootstrapAtTarget({
          v: 1, bootstrapOperationId, endpointRole: 'beta', targetWorkspaceRefId: 'target-ref',
          targetMachineId, policyDigest: copyOnce.contentPolicy.policyDigest, createIfMissing: true, seedRequestKey: 'a'.repeat(64),
          ...(relationship ? { transientRelationship: relationship } : {}),
          owner: sync ? { kind: 'relationship', relationshipId } : { kind: 'copy_once', operation: { v: 1, operationId: input.operationId,
            controllerMachineId: 'source', alphaWorkspaceRefId: 'source-ref', betaWorkspaceRefId: 'target-ref',
            contentPolicy: copyOnce.contentPolicy } },
          targetBootstrap: 'materialize_from_source_workspace',
          targetReplacementApproval: input.targetReplacementApproval,
          targetReplacementApprovalActionInput: input.targetReplacementApprovalActionInput,
        }, targetContext);
        await target.releaseBootstrapAtTarget({
          v: 1, bootstrapOperationId, targetWorkspaceRefId: 'target-ref',
          targetMachineId, reason: sync ? 'relationship_committed' : 'copy_committed',
        }, context);
      }
      // The Sync owner reads both endpoint rows from the Account here.
      if (scenario === 'keep_synced' && !replacement?.local) {
        expect(accountRows.map(ref => ref.id).sort()).toEqual([input.sourceWorkspaceRefId, input.targetWorkspaceRefId].sort());
      }
      throw Object.assign(new Error('Sync preparation reached'), { code: 'workspace_preparation_reached' });
    });
    const sourceStop = vi.fn(async () => { order.push('source_stop'); return 'stopped' as const; });
    const coordinate = createTrackedSessionHandoffCoordinator({ expectedAccountServerId: 'home-1',
      readCredentials: async () => ({ token: 'token', encryption: null }), callMachine,
      resolveSource: async () => ({ ok: true, sourceMachineId: 'source', sourceRootPath: sourcePath, sessionStorageMode: 'persisted' }),
      workspaceSyncAdapter: { prepareBetween: vi.fn(), prepare, finalize: vi.fn(), commit: vi.fn(), abort: vi.fn(async () => undefined) },
    });
    const daemon = new RpcHandlerManager({ scopePrefix: 'source', localMachineId: 'source', encryptionMode, encryptionKey, encryptionVariant,
      authorizeRequest: async () => ({ ok: true }), logger: () => undefined });
    registerMachineSessionHandoffRpcHandlers({
      rpcHandlerManager: daemon, localMachineId: 'source', runtimeConfig: { activeServerDir },
      coordinateSessionHandoff: coordinate,
      ...(replacement?.stopDuringCopy || replacement?.waitForCopy ? { observeExecution: runtime.observeExecution } : {}),
      loadSessionMetadata: async () => ({ machineId: 'source', path: sourcePath }),
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
        features: { sessions: { enabled: true, handoff: { enabled: true } }, machines: { enabled: true, transfer: { enabled: true, directPeer: { enabled: true } } } },
        capabilities: {},
      }) }),
      stopSessionForHandoff: sourceStop,
      exportSessionBundle: async () => ({ targetPath,
        agentBundle: { agentId: 'claude', remoteSessionId: 'native-session', transcriptBase64: 'e30K' } }),
    });
    daemon.onSocketConnect(daemonSocket as never);
    const method = `source:${RPC_METHODS.DAEMON_SESSION_HANDOFF_START_V3}`;
    const actionInput = {
      sessionId, targetMachineId, targetPath,
      workspaceAction: scenario === 'copy_once' ? copyOnce : keepSynced,
    };
    const relayStart = vi.fn(async (input: unknown) => {
      const callId = randomUUID().replaceAll('-', '');
      const params = await socketRpcCodec.encodeParams(content, input, { method, callId });
      // Home substitutes a relay-local request ID. The original Action ID
      // remains in the payload, which Home cannot read for an encrypted Account.
      const raw = await daemon.handleRequest({ method, params, requestId: daemonRequestId,
        callerAuthority: replacement?.caller === 'program' ? 'account_automation' : 'present_user',
        ...(replacement?.local ? { machineAdmission: {
          actorAccountId: replacement.caller === 'guest' ? 'guest-account' : 'account-1', custodianAccountId: 'account-1',
          installationId: installationId!, machineId: 'source', role: 'manage', encryptionMode } } : {}),
        ...(replacement && scenario === 'copy_once' ? {} : { continuation: true, continuationReturn: { socketId: 'app-socket', requestId: appRequestId } }) });
      return await socketRpcCodec.decodeResult(content, { ok: true, result: raw }, callId);
    });
    const confirm = vi.fn<NonNullable<ActionExecutorDeps['presentUserActionConfirmation']>>(async () => {
      if (replacement?.changeRoot) {
        await mkdir(join(activeServerDir, 'replacement'));
        await rename(targetPath, join(activeServerDir, 'reviewed'));
        await rename(join(activeServerDir, 'replacement'), targetPath);
        await writeFile(join(targetPath, 'destination-only.txt'), 'keep this file');
      }
      return replacement?.yes === true;
    });
    const previousHome = process.env.HAPPIER_HOME_DIR;
    try {
      if (replacement?.local) {
        process.env.HAPPIER_HOME_DIR = activeServerDir;
        ({ installationId } = readOrCreateInstallationIdentitySync());
        const tokenBody = Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url');
        sourceRuntime = await createProductionDaemonWorkspaceSyncRuntime({
          releaseChannel: 'publicdev',
          happyHomeDir: activeServerDir,
          activeServerDir,
          activeServerId: 'home-1',
          localMachineId: 'source',
          credentials: { token: `fixture.${tokenBody}.fixture`, encryption: null },
        }, {
          getProjectSnapshot,
          subscribeProjectSnapshot: () => () => undefined,
          createDaemonRuntime: dependencies => {
            selectRelationshipOwner = dependencies.resolveHandoffRelationshipOwner;
            return createDaemonWorkspaceSyncRuntime(dependencies);
          },
        });
      }
      const pending = replacement ? createActionExecutor({
        sessionHandoffTargetReplacementApprovalPreflight: async ({ targetMachineId, targetPath, operationId, serverId, signal }) =>
          target.preflightHandoffTargetReplacementHere({
            v: 1, machineId: targetMachineId, targetPath: targetPath!, operationId, serverId: serverId!,
          }, signal),
        presentUserActionConfirmation: confirm,
        sessionHandoffStart: async ({ serverId, signal: _signal, ...input }) =>
          await relayStart({ ...input, accountServerId: serverId,
            ...(replacement.stopDuringCopy ? { observeAdmission: true } : {}),
            ...(replacement.changeActionId ? { actionRequestId: `rpc_${randomUUID()}` } : {}) }),
      }).execute('session.handoff', actionInput, {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: 'home-1', actionRequestId: appRequestId,
      }) : relayStart({ ...actionInput, accountServerId: 'home-1' }).catch((error: unknown) => error);
      if (replacement?.waitForCopy) {
        let replied = false;
        void pending.then(() => { replied = true; });
        try {
          await Promise.race([copyStarted.promise, pending.then(() => { throw new Error('CLI replied before the copy'); })]);
          await new Promise<void>(resolve => setImmediate(resolve));
          expect(replied).toBe(false);
        } finally {
          releaseCopy.resolve();
          await pending;
        }
      }
      if (replacement?.stopDuringCopy) {
        let reply: unknown;
        void pending.then(result => { reply = result; });
        try {
          const stagingPath = await Promise.race([
            copyStarted.promise,
            pending.then(result => {
              if (!result || typeof result !== 'object' || !('ok' in result) || result.ok !== true) {
                throw new Error(`The copy was never held: ${JSON.stringify(result)}`);
              }
              return copyStarted.promise;
            }),
          ]);
          expect(order).toEqual(['target_capture', 'sync_prepare']);
          expect(confirm).toHaveBeenCalledOnce();
          // The file transport remains held until the existing operation receives Stop.
          await vi.waitFor(() => expect(reply).toMatchObject({
            ok: true, result: { status: 'accepted', machineId: 'source', operationId: expect.any(String) },
          }));
          const accepted = reply as { result: { operationId: string } };
          const { operationId } = accepted.result;
          appLeaves.abort();
          daemon.cancelTransportRequest(daemonRequestId);
          const reopened = await runtime.handlers.getV2({ operationId });
          expect(reopened).toMatchObject({ kind: 'found', operation: {
            state: 'running', requestId: appRequestId, cancellation: 'supported', progress: { phase: 'workspace_copy' },
          } });
          await expect(stat(stagingPath)).resolves.toBeDefined();
          const restarted = createActionOperationStore({ projectOpenReceiptPersistence: await openReceipts() });
          expect(restarted.get({ accountId: 'account-1', machineId: 'source' }, operationId))
            .toMatchObject({ state: 'failed', error: { errorCode: 'action_outcome_unknown' } });
          await expect(runtime.handlers.cancel({ operationId })).resolves.toEqual({ kind: 'requested' });
          await expect(runtime.handlers.getV2({ operationId, waitForTerminal: true })).resolves.toMatchObject({
            kind: 'found', operation: { state: 'cancelled' },
          });
          await expect(stat(stagingPath)).rejects.toMatchObject({ code: 'ENOENT' });
          expect(await readFile(join(targetPath, 'destination-only.txt'), 'utf8')).toBe('keep this file');
          expect(sourceStop).not.toHaveBeenCalled();
        } finally {
          releaseCopy.resolve();
          await pending;
        }
      }
      const result = await pending;
      const destinationFile = replacement ? await readFile(join(targetPath, 'destination-only.txt'), 'utf8') : null;
      const copiedFile = replacement?.local
        ? await readFile(join(targetPath, 'source-only.txt'), 'utf8').catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return null;
          throw error;
        }) : null;
      return { result, order, accountRows, captures, prepare, sourceStop, actionInput, confirm, appRequestId,
        relayStart, destinationFile, copiedFile };
    } finally {
      if (replacement?.local) {
        if (previousHome === undefined) delete process.env.HAPPIER_HOME_DIR;
        else process.env.HAPPIER_HOME_DIR = previousHome;
      }
      app.dispose();
      await target.releaseAllRetainedBootstraps();
      await sourceRuntime?.stop();
    }
  });
}

describe('App-issued kept-synced Handoff endpoints', () => {
  it('starts preparing Keep updated after the person confirms the unchanged occupied destination', async () => {
    const run = await runJourney('keep_synced', { mode: 'e2ee', yes: true, local: true });
    expect(run.confirm).toHaveBeenCalledTimes(1);
    expect(run.result, JSON.stringify(run.result)).toMatchObject({ ok: false, errorCode: 'workspace_preparation_reached' });
    expect(run.copiedFile).toBe('copy this file');
    expect(run.destinationFile).toBe('keep this file');
  });

  it('refuses the reviewed input when the target has Machine admission without caller authority', async () => {
    const run = await runJourney('keep_synced', { mode: 'e2ee', yes: true, local: true, omitTargetAuthority: true });
    expect(run.confirm).toHaveBeenCalledOnce();
    expect(run.result).toMatchObject({ ok: false, errorCode: 'approval_stale' });
    expect(run.copiedFile).toBeNull();
    expect(run.destinationFile).toBe('keep this file');
    expect(run.sourceStop).not.toHaveBeenCalled();
  });

  it('refuses Keep updated when the reviewed destination directory was replaced', async () => {
    const run = await runJourney('keep_synced', { mode: 'e2ee', yes: true, local: true, changeRoot: true });
    expect(run.result).toMatchObject({ ok: false, errorCode: 'approval_stale',
      failureCause: { phase: 'workspace_sync.target_bootstrap.approval' } });
    expect(run.copiedFile).toBeNull();
    expect(run.destinationFile).toBe('keep this file');
    expect(run.sourceStop).not.toHaveBeenCalled();
  });

  it.each([
    { caller: 'guest', errorCode: 'target_unavailable' },
    { caller: 'program', errorCode: 'approval_stale' },
  ] as const)('refuses the native reviewed input from a $caller', async ({ caller, errorCode }) => {
    const run = await runJourney('keep_synced', { mode: 'e2ee', yes: true, local: true, caller });
    expect(run.result).toMatchObject({ ok: false, errorCode });
    expect(run.copiedFile).toBeNull();
    expect(run.destinationFile).toBe('keep this file');
    expect(run.sourceStop).not.toHaveBeenCalled();
  });

  it('returns the target capture to the issuing App, which commits the exact pair before Sync starts', async () => {
    const run = await runJourney('keep_synced');
    expect(run.order).toEqual(['target_capture', 'app_handback', 'app_rows_committed', 'sync_prepare']);
    expect(run.prepare.mock.calls[0]?.[0]).toMatchObject({
      sourceWorkspaceRefId: 'source-ref', targetWorkspaceRefId: 'target-ref', targetRootPath: '/members/requester/workspace' });
    expect(run.accountRows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'source-ref', machineId: 'source', rootPath: '/source/workspace' }),
      expect.objectContaining({ id: 'target-ref', machineId: 'target', rootPath: '/members/requester/workspace' }),
    ]));
    expect(run.sourceStop).not.toHaveBeenCalled();
    expect(run.captures.at(-1)).toMatchObject({ release: true });
  });

  it('releases the paused operation when the App goes away, writing no rows and leaving the source running', async () => {
    const run = await runJourney('app_leaves');
    expect(run.order).toEqual(['target_capture', 'app_handback']);
    expect(run.accountRows).toEqual([]);
    expect(run.prepare).not.toHaveBeenCalled();
    expect(run.sourceStop).not.toHaveBeenCalled();
    expect(run.captures.at(-1)).toMatchObject({ release: true });
  });

  it.each(['plain', 'e2ee'] as const)('accepts a confirmed %s copy while its transfer is held and leaves the source running when stopped', async mode => {
    await runJourney('copy_once', { mode, yes: true, stopDuringCopy: true });
  });

  it('keeps the terminal RPC used by the CLI waiting while a copy runs', async () => {
    const run = await runJourney('copy_once', { mode: 'plain', yes: true, waitForCopy: true });
    expect(run.result).toMatchObject({ ok: false, errorCode: 'workspace_preparation_reached' });
  });

  it('never pauses a one-time copy', async () => {
    const run = await runJourney('copy_once');
    expect(run.order).toEqual(['target_capture', 'sync_prepare']);
  });

  it.each(['plain', 'e2ee'] as const)('starts a confirmed copy to a populated folder through a relayed %s request', async mode => {
    const run = await runJourney('copy_once', { mode, yes: true });
    expect(run.confirm.mock.calls, JSON.stringify(run.result)).toMatchObject([[{ preview: { handoffTargetReplacementApproval: {
      operationId: run.appRequestId, machineId: 'target', consequences: ['replace_nonempty_workspace_target'],
    } } }]]);
    expect(run.result).toMatchObject({ ok: false, errorCode: 'workspace_preparation_reached' });
    expect(run.prepare.mock.calls[0]?.[0]).toMatchObject({
      operationId: run.appRequestId,
      targetReplacementApproval: { operationId: run.appRequestId },
      targetReplacementApprovalActionInput: run.actionInput,
    });
  });

  it.each(['plain', 'e2ee'] as const)('does not contact the source when the person declines a %s copy', async mode => {
    const run = await runJourney('copy_once', { mode, yes: false });
    expect(run.confirm).toHaveBeenCalledTimes(1);
    expect(run.relayStart).not.toHaveBeenCalled();
    expect(run.order).toEqual([]);
    expect(run.sourceStop).not.toHaveBeenCalled();
    expect(run.destinationFile).toBe('keep this file');
  });

  it.each(['plain', 'e2ee'] as const)('copies files into a confirmed populated folder on the same %s computer', async mode => {
    const run = await runJourney('copy_once', { mode, yes: true, local: true });
    expect(run.confirm).toHaveBeenCalledTimes(1);
    expect(run.result, JSON.stringify(run.result)).toMatchObject({ ok: false, errorCode: 'workspace_preparation_reached' });
    expect(run.copiedFile).toBe('copy this file');
    expect(run.destinationFile).toBe('keep this file');
  });

  it('refuses a confirmed local copy if the reviewed destination directory was replaced', async () => {
    const run = await runJourney('copy_once', { mode: 'plain', yes: true, local: true, changeRoot: true });
    expect(run.result).toMatchObject({ ok: false, errorCode: 'approval_stale',
      failureCause: { phase: 'workspace_sync.target_bootstrap.approval' } });
    expect(run.copiedFile).toBeNull();
    expect(run.destinationFile).toBe('keep this file');
    expect(run.sourceStop).not.toHaveBeenCalled();
  });

  it('refuses a confirmed copy whose Action ID no longer names that confirmation', async () => {
    const run = await runJourney('copy_once', { mode: 'plain', yes: true, changeActionId: true });
    expect(run.confirm).toHaveBeenCalledTimes(1);
    expect(run.result).toMatchObject({ ok: false, errorCode: 'approval_stale' });
    expect(run.order).toEqual([]);
    expect(run.destinationFile).toBe('keep this file');
  });
});
