import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1, FeaturesResponseSchema } from '@happier-dev/protocol';
import { createProjectSessionRuntimeFixture } from '@/daemon/testkit/projectSessionRuntimeFixture';
import { createExternalSessionOperationExclusion, type ExternalSessionOperationClaim } from '@/session/external/operationExclusion';
import { createManagedSessionDirectories } from '@/session/creation/managedSessionDirectories';
import { createSessionHandoffPrepareTargetJobStore } from '@/session/handoff/prepare/sessionHandoffPrepareTargetJobStore';
import { createSessionHandoffSourceExportStore } from '@/session/handoff/state/sessionHandoffSourceExportStore';
import { createSessionHandoffCommitActionHandler } from './commit';
import { createSessionHandoffAbortActionHandler } from './abort';
import { buildPrepareJobRecord, buildSourceExportOnlyPrepareJobId, buildStartPendingStatus, invalidRequest, readPersistedPrepareJob } from './prepareTargetState';
import { createRequesterSessionCredentialCustody, requesterSessionCredentialPath } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { registerMachineSessionHandoffRpcHandlers } from './handlers';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createTargetedActionRpcRequestV1 } from '@happier-dev/protocol/actions/actionRpcTransport';
import { SessionHandoffCommitResponseSchema, SessionHandoffStartResponseSchema } from '@happier-dev/protocol/sessions/control/handoff/handoffSchemas';
import { SESSION_HANDOFF_PREPARE_TARGET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { RequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { registerSessionLifecycleRpcHandlers } from '@/rpc/handlers/sessionLifecycle';

describe('managed handoff target lifecycle', () => {
  it.each([
    { method: RPC_METHODS.DAEMON_SESSION_HANDOFF_COMMIT_V3, input: { mode: 'source_cleanup' }, settled: 'completed' },
    { method: RPC_METHODS.DAEMON_SESSION_HANDOFF_ABORT_V3, input: { reason: 'cancel handoff' }, settled: 'aborted' },
  ])('returns $settled when transfer files could not be removed', async ({ method, input, settled }) => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-handoff-cleanup-'));
    const sessionId = `c${'a'.repeat(24)}`;
    const exclusion = createExternalSessionOperationExclusion({ activeServerDir, ownerId: 'source-handoff-cleanup' });
    const acquireNext = () => exclusion.acquire({
      kind: 'materialize', sessionId, requestId: 'next', sourceIdentity: 'source', sourceGeneration: 'one',
    });
    let nextClaim: ExternalSessionOperationClaim | undefined;
    try {
      const store = createSessionHandoffPrepareTargetJobStore({ activeServerDir });
      const manager = new RpcHandlerManager({ scopePrefix: 'source', localMachineId: 'source', encryptionMode: 'plain',
        authorizeRequest: async () => ({ ok: true }), logger: () => undefined });
      const features = FeaturesResponseSchema.parse({
        features: { sessions: { enabled: true, handoff: { enabled: true } }, machines: {
          enabled: true, transfer: { enabled: true, directPeer: { enabled: true }, serverRouted: { enabled: true } },
        } },
        capabilities: {},
      });
      registerMachineSessionHandoffRpcHandlers({
        rpcHandlerManager: manager, localMachineId: 'source', runtimeConfig: { activeServerDir },
        sessionOperationExclusion: exclusion,
        loadSessionMetadata: async () => ({ machineId: 'source', path: activeServerDir }),
        resolveServerFeaturesSnapshot: () => ({ status: 'ready', features }),
        stopSessionForHandoff: async () => 'stopped',
        exportSessionBundle: async () => ({ targetPath: activeServerDir, agentBundle: {
          agentId: 'claude', remoteSessionId: 'native-source', transcriptBase64: 'e30K',
        } }),
      });
      const started = await manager.invokeLocal(RPC_METHODS.DAEMON_SESSION_HANDOFF_START_V3, {
        sessionId, sourceMachineId: 'source', targetMachineId: 'target', sessionStorageMode: 'persisted',
        preferredTransportStrategies: ['direct_peer', 'server_routed_stream'], negotiatedTransportStrategy: 'direct_peer',
      }, { verifiedPeerAuthority: 'present_user' });
      const { handoffId } = SessionHandoffStartResponseSchema.parse(started);
      const conflict = await acquireNext();
      expect(conflict.status).toBe('conflict');
      const blockedFile = join(activeServerDir, 'session-handoff', handoffId, 'agent-bundle.bin');
      // Obstruct the real transfer artifact after the source has exported it.
      await rm(blockedFile);
      await mkdir(blockedFile);
      const invoke = () => manager.invokeLocal(method, { handoffId, ...input });
      const result = await invoke();
      const status = (await store.findByHandoffId(handoffId))?.status;
      expect(status?.status).toBe(settled);
      expect(result).toMatchObject({ handoffId, status, warning: { code: 'source_cleanup_failed' } });
      await rm(blockedFile, { recursive: true });
      const next = await acquireNext();
      expect(next.status).toBe('acquired');
      if (next.status === 'acquired') nextClaim = next.claim;
      await expect(invoke()).resolves.toEqual({ handoffId, status });
    } finally {
      await nextClaim?.release();
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('settles only the exact admitted member handoff when the target phase omits Session and continuation', async () => {
    const sessionId = `c${'a'.repeat(24)}`;
    const session = await createProjectSessionRuntimeFixture({ accountId: 'requester', boundSessionId: sessionId,
      machineAccess: { custodianAccountId: 'custodian', role: 'use' } });
    const activeServerDir = session.directory;
    const { accountId, machineId, installationId, serverId } = session.bootstrap.attribution;
    const handoffId = 'admitted-handoff';
    const requestId = 'original-request';
    const binding = { accountId, authentication: { kind: 'account' as const, tokenEpoch: 1 }, serverIdentityId: serverId,
      machineId, installationId, custodianAccountId: 'custodian', admittedMachineRole: 'use' as const,
      actionId: SESSION_HANDOFF_PREPARE_TARGET_ACTION_ID_V1, requestId, requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine' as const, machineId }, handoffAdmission: { sessionId, sourceMachineId: 'source',
        sourceInstallationId: 'source-installation', targetMachineId: machineId, targetInstallationId: installationId } };
    const authorization = { v: 1 as const, token: 'home-admitted-target', binding };
    const store = createSessionHandoffPrepareTargetJobStore({ activeServerDir });
    const exports = createSessionHandoffSourceExportStore({ activeServerDir });
    for (const id of [handoffId, 'other-handoff']) {
      const jobId = `prepare_${id}`;
      await exports.save({ handoffId: id, sessionId, sourceMachineId: 'source', targetMachineId: machineId, exportedAtMs: 1,
        requesterSessionCredentialBinding: { sessionId, attribution: session.bootstrap.attribution } });
      const status = { handoffId: id, jobId, status: 'ready_for_cutover' as const, phase: 'staging_target' as const, recoveryActions: [] };
      await store.write({ jobId, handoffId: id, createdAtMs: 1, updatedAtMs: 1, status,
        prepareTargetResult: { handoffId: id, status, remoteSessionId: 'target-native',
          directSource: { kind: 'claudeConfig', configDir: null, projectId: null },
          resume: { directory: activeServerDir, agent: 'claude', resume: 'target-native', transcriptStorage: 'persisted',
            approvedNewDirectoryCreation: true } },
        prepareTargetAuthorization: { ...authorization, token: id === handoffId ? authorization.token : 'another-job-token',
          binding: { ...binding, handoffContinuation: { handoffId: id, holdTarget: true, rootRequestId: requestId,
            rootRequestEnvelopeDigest: 'b'.repeat(43) } } } });
      await store.upgradeReadyV1ToPreparedV2({ jobId, sessionId });
    }
    const resolvedSessions: string[] = [];
    const requesterSessionRuntime = { serverId,
      // The installed runner is the boundary. Session bootstrap admission and job settlement stay real.
      resolve: async (resolvedSessionId: string) => {
        resolvedSessions.push(resolvedSessionId);
        expect(resolvedSessionId).toBe(sessionId);
        return { bootstrap: session.bootstrap } as RequesterSessionRuntimeContext;
      },
      release: async () => undefined,
    };
    const manager = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain',
      authorizeRequest: async () => ({ ok: true }), logger: () => undefined });
    registerMachineSessionHandoffRpcHandlers({ rpcHandlerManager: manager, localMachineId: machineId,
      runtimeConfig: { activeServerDir }, requesterSessionRuntime });
    registerSessionLifecycleRpcHandlers({ rpcHandlerManager: manager, requesterSessionRuntime, actionIds: ['session.stop'],
      actionExecutor: { execute: async () => { throw new Error('Handoff proof must not reach Session stop'); } } });
    const invoke = (method: string, input: unknown, callerInputAuthorization: ExternalActionExecutionAuthorizationV1 = authorization) =>
      manager.invokeLocal(method, input, { signal: session.signal, rpcContext: { callerInputAuthorization,
        callerAuthority: 'account_automation', verifyMachineAdmissionCurrent: async () => true,
        machineAdmission: { actorAccountId: accountId, custodianAccountId: 'custodian', machineId, installationId,
          role: 'use', encryptionMode: 'plain' } } });
    const commit = RPC_METHODS.DAEMON_SESSION_HANDOFF_COMMIT_V3;
    const commitInput = { handoffId, mode: 'target' };
    const refusal = { ok: false, errorCode: 'target_unavailable' };
    await expect(invoke(commit, { ...commitInput, handoffId: 'other-handoff' })).resolves.toMatchObject(refusal);
    await expect(invoke(commit, { ...commitInput, mode: 'source_cleanup' })).resolves.toMatchObject(refusal);
    await expect(invoke(commit, commitInput, { ...authorization, binding: { ...binding, handoffAdmission: {
      ...binding.handoffAdmission, targetMachineId: 'wrong-machine' } } })).resolves.toMatchObject(refusal);
    await expect(invoke(commit, commitInput, { ...authorization, binding: { ...binding, admittedMachineRole: 'manage' } }))
      .resolves.toMatchObject(refusal);
    await expect(invoke(RPC_METHODS.STOP_SESSION, { handoffId })).resolves.toMatchObject(refusal);
    const retainedAuthorization = (await store.findByHandoffId(handoffId))!.prepareTargetAuthorization!;
    await expect(invoke(RPC_METHODS.STOP_SESSION, { handoffId }, retainedAuthorization)).resolves.toMatchObject(refusal);
    expect(resolvedSessions).toEqual([]);
    expect((await store.findByHandoffId('other-handoff'))?.status.status).toBe('ready_for_cutover');

    await expect(invoke(RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_RESULT_GET_V3, { handoffId }))
      .resolves.toMatchObject({ handoffId, remoteSessionId: 'target-native' });
    const result = await invoke(commit, commitInput);
    expect(result).toMatchObject({ handoffId, status: { status: 'completed' } });
    expect(SessionHandoffCommitResponseSchema.parse(result).handoffId).toBe(handoffId);
    expect((await store.findByHandoffId(handoffId))?.status.status).toBe('completed');
    await expect(invoke(RPC_METHODS.DAEMON_SESSION_HANDOFF_ABORT_V3,
      { handoffId: 'other-handoff', reason: 'cancel admitted handoff' }, { ...authorization, token: 'another-job-token' }))
      .resolves.toMatchObject({ handoffId: 'other-handoff', status: { status: 'aborted' } });
  });

  it.each(['requester', 'custodian', undefined])('binds a Use member’s standalone follow-up to the recorded Account %s', async recordedAccountId => {
    const sessionId = 'requester-session';
    const session = await createProjectSessionRuntimeFixture({
      accountId: 'requester', boundSessionId: sessionId,
      machineAccess: { custodianAccountId: 'custodian', role: 'use' },
    });
    const activeServerDir = session.directory;
    const { accountId, machineId, installationId, serverId } = session.bootstrap.attribution;
    const handoffId = 'recorded-handoff';
    const jobId = 'prepare_recorded-handoff';
    await createSessionHandoffSourceExportStore({ activeServerDir }).save({
      handoffId, sessionId, sourceMachineId: 'source', targetMachineId: machineId, exportedAtMs: 1,
      ...(recordedAccountId === undefined ? {} : { requesterSessionCredentialBinding: {
        sessionId, attribution: { ...session.bootstrap.attribution, accountId: recordedAccountId },
      } }),
    });
    const status = { handoffId, jobId, status: 'ready_for_cutover' as const, phase: 'staging_target' as const, recoveryActions: [] };
    const store = createSessionHandoffPrepareTargetJobStore({ activeServerDir });
    await store.write({ handoffId, jobId, createdAtMs: 1, updatedAtMs: 1, status });
    const manager = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain',
      authorizeRequest: async () => ({ ok: true }), logger: () => undefined });
    registerMachineSessionHandoffRpcHandlers({ rpcHandlerManager: manager, localMachineId: machineId, runtimeConfig: { activeServerDir } });
    const invoke = (
      method: string,
      actionId: 'session.handoff.status.get' | 'session.handoff.prepare_target.resume',
      input: unknown,
    ) => manager.invokeLocal(method, input, { signal: session.signal, rpcContext: {
      machineAdmission: { actorAccountId: accountId, custodianAccountId: 'custodian', machineId, installationId,
        role: 'use', encryptionMode: 'plain' },
      requesterSessionBootstrap: session.bootstrap,
      callerInputAuthorization: { v: 1, token: 'fixture-root', binding: {
        accountId, principalId: accountId, credentialId: '11111111-1111-4111-8111-111111111111', grant: API_TOKEN_FULL_GRANT_V1,
        serverIdentityId: serverId, machineId, custodianAccountId: 'custodian', installationId, actionId,
        requestId: 'fixture-root', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId },
      } },
    } });
    const refusal = { ok: false, errorCode: 'target_unavailable', failureCause: { phase: 'session.handoff.requester.binding' } };
    const isRequesterRecord = recordedAccountId === accountId;
    const statusMethod = RPC_METHODS.DAEMON_SESSION_HANDOFF_STATUS_GET_V3;
    const statusAction = 'session.handoff.status.get';
    const target = { kind: 'machine', machineId } as const;
    expect.soft(await invoke(statusMethod, statusAction, { handoffId }))
      .toMatchObject(isRequesterRecord ? { handoffId, status } : refusal);
    expect.soft(await invoke(statusMethod, statusAction, createTargetedActionRpcRequestV1({ handoffId, sessionId }, target)))
      .toMatchObject(isRequesterRecord ? { handoffId, status } : refusal);
    expect(await invoke(RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_RESUME_V3, 'session.handoff.prepare_target.resume', {
      handoffId, jobId, expectedRevision: 0, attemptId: 'resume-attempt',
    })).toMatchObject(isRequesterRecord ? { ok: false, error: { code: 'invalid_state' } } : refusal);
    if (isRequesterRecord) {
      expect(await invoke(statusMethod, statusAction, createTargetedActionRpcRequestV1({ handoffId: 'missing-handoff', sessionId }, target)))
        .toMatchObject(refusal);
      await writeFile(join(activeServerDir, 'session-handoff', handoffId, 'source-export.json'), '{');
      await expect(invoke(statusMethod, statusAction, createTargetedActionRpcRequestV1({ handoffId, sessionId }, target)))
        .rejects.toThrow('Invalid session handoff source export record');
    }
  });

  it('refuses signed predecessor abort without widening legacy route authority or touching native runners', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-handoff-signed-predecessor-abort-'));
    try {
      const sessionId = `c${'a'.repeat(24)}`;
      const store = createSessionHandoffPrepareTargetJobStore({ activeServerDir });
      const status = { handoffId: 'signed-predecessor', jobId: 'prepare_signed-predecessor',
        status: 'ready_for_cutover' as const, phase: 'staging_target' as const, recoveryActions: [] };
      await store.write({ jobId: status.jobId, handoffId: status.handoffId, createdAtMs: 1, updatedAtMs: 1, status,
        prepareTargetResult: { handoffId: status.handoffId, status, remoteSessionId: 'same-native',
          directSource: { kind: 'claudeConfig', configDir: null, projectId: null }, resume: { directory: '/repo',
            agent: 'claude', resume: 'same-native', transcriptStorage: 'persisted', approvedNewDirectoryCreation: true } } });
      await store.upgradeReadyV1ToPreparedV2({ jobId: status.jobId, sessionId });
      await store.transitionPredecessorV2(status.jobId, current => ({ ...current, transitionRevision: current.transitionRevision + 1,
        updatedAtMs: 2, resume: { status: 'attempted', attemptId: 'owned-native-nonce', acceptedAtMs: 2 } }));
      const stopWitnesses: Array<string | undefined> = [];
      const manager = new RpcHandlerManager({ scopePrefix: 'target', localMachineId: 'target', encryptionMode: 'plain',
        // This is the authenticated Home ingress boundary, not a substitute for handoff domain logic.
        authorizeRequest: async () => ({ ok: true }), logger: () => undefined });
      registerMachineSessionHandoffRpcHandlers({ rpcHandlerManager: manager, runtimeConfig: { activeServerDir },
        stopSessionForHandoff: async (id, options) => {
          expect(id).toBe(sessionId);
          stopWitnesses.push(options?.expectedSpawnNonce);
          return options?.expectedSpawnNonce === 'owned-native-nonce' ? 'stopped' : 'failed';
        } });
      const origin = { v: 1 as const, requestId: 'original-request', sourceTurnId: 'source-turn',
        caller: { kind: 'session' as const, sessionId, starterDepth: 1, turnDepth: 2 }, callerPermissionMode: 'read-only' as const };
      const request = { method: `target:${RPC_METHODS.DAEMON_SESSION_HANDOFF_ABORT_V2}`,
        params: { handoffId: status.handoffId, sessionId, reason: 'failed confirmation' }, callerAuthority: 'account_automation',
        sessionActionOrigin: origin, machineAdmission: { actorAccountId: 'bob', custodianAccountId: 'alice', machineId: 'target',
          installationId: 'target-installation', role: 'use', encryptionMode: 'plain' },
        callerInputAuthorization: { v: 1, token: 'home-verified-child', binding: {
          accountId: 'bob', authentication: { kind: 'account', tokenEpoch: 1 }, serverIdentityId: 'home', machineId: 'target',
          custodianAccountId: 'alice', installationId: 'target-installation', actionId: 'session.handoff.abort',
          requestId: origin.requestId, requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'target' },
          sessionActionOrigin: origin, sessionActionSource: { machineId: 'source', installationId: 'source-installation' },
          handoffAdmission: { sessionId, sourceMachineId: 'source', targetMachineId: 'target',
            sourceInstallationId: 'source-installation', targetInstallationId: 'target-installation' },
          handoffContinuation: { handoffId: status.handoffId, rootRequestId: origin.requestId, rootRequestEnvelopeDigest: 'b'.repeat(43) },
        } } } as const;
      const mismatched = { ...request, callerInputAuthorization: { ...request.callerInputAuthorization,
        binding: { ...request.callerInputAuthorization.binding, handoffAdmission: {
          ...request.callerInputAuthorization.binding.handoffAdmission, sessionId: `c${'b'.repeat(24)}` } } } };
      expect(await manager.handleRequest(mismatched)).toMatchObject({ errorCode: 'RPC_FORBIDDEN' });
      expect(stopWitnesses).toEqual([]);
      const response = await manager.handleRequest(request);
      expect(response).toMatchObject({ errorCode: 'RPC_FORBIDDEN' });
      expect(stopWitnesses).toEqual([]);
      expect(await store.findByHandoffId(status.handoffId)).toMatchObject({ terminal: { status: 'open' },
        resume: { status: 'attempted', attemptId: 'owned-native-nonce' } });
    } finally { await rm(activeServerDir, { recursive: true, force: true }); }
  });
  it.each(['stopped', 'failed', 'preexisting_unowned'] as const)('settles only the admitted target runner before requester custody release: %s', async stopResult => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-handoff-target-private-abort-'));
    try {
      const activeServerDir = join(happyHomeDir, 'server');
      const prepareJobStore = createSessionHandoffPrepareTargetJobStore({ activeServerDir });
      const sourceExportStore = createSessionHandoffSourceExportStore({ activeServerDir, happyHomeDir });
      const binding = { happyHomeDir, sessionId: 'session', attribution: { serverId: 'home', accountId: 'bob',
        machineId: 'target', installationId: 'target-installation' } };
      await createRequesterSessionCredentialCustody({ ...binding, credentials: { token: 'target-private-bearer', encryption: null } });
      await sourceExportStore.save({ handoffId: 'handoff', sessionId: binding.sessionId, sourceMachineId: 'source',
        targetMachineId: 'target', exportedAtMs: 1, requesterSessionCredentialBinding: {
          sessionId: binding.sessionId, attribution: binding.attribution } });
      const status = { handoffId: 'handoff', jobId: 'prepare_handoff', status: 'ready_for_cutover' as const,
        phase: 'staging_target' as const, recoveryActions: [] };
      await prepareJobStore.write({ jobId: status.jobId, handoffId: status.handoffId, createdAtMs: 1, updatedAtMs: 1, status,
        prepareTargetResult: { handoffId: status.handoffId, status, remoteSessionId: 'same-native',
          directSource: { kind: 'claudeConfig', configDir: null, projectId: null },
          resume: { directory: '/repo', agent: 'claude', resume: 'same-native', transcriptStorage: 'persisted',
            approvedNewDirectoryCreation: true } } });
      await prepareJobStore.upgradeReadyV1ToPreparedV2({ jobId: status.jobId, sessionId: binding.sessionId });
      await prepareJobStore.transitionPredecessorV2(status.jobId, current => ({ ...current, updatedAtMs: 2,
        transitionRevision: current.transitionRevision + 1,
        resume: stopResult === 'preexisting_unowned' ? { status: 'preexisting_unowned' }
          : { status: 'attempted', attemptId: 'admitted-spawn-nonce', acceptedAtMs: 2 } }));
      let stopped = false;
      const abort = createSessionHandoffAbortActionHandler({ activeServerDir, prepareJobStore, sourceExportStore,
        readPersistedPrepareJob, buildPrepareJobRecord, buildStartPendingStatus,
        buildSourceExportOnlyPrepareJobId, invalidRequest,
        stopSessionForHandoff: async (sessionId: string, options?: Readonly<{ expectedSpawnNonce: string }>) => {
          expect(stopResult).not.toBe('preexisting_unowned');
          expect(sessionId).toBe(binding.sessionId);
          expect(options?.expectedSpawnNonce).toBe('admitted-spawn-nonce');
          // The physical stop boundary must settle while its ordinary credential still exists.
          await access(requesterSessionCredentialPath(binding));
          const aborting = await prepareJobStore.read(status.jobId);
          expect(aborting).toMatchObject({ terminal: { status: 'aborting' } });
          await expect(prepareJobStore.write({ jobId: status.jobId, handoffId: status.handoffId, createdAtMs: 1,
            updatedAtMs: Date.now(), status: { ...status, status: 'pending' } }, 'prepare'))
            .resolves.toEqual({ kind: 'refused', errorCode: 'not_ready' });
          await expect(prepareJobStore.read(status.jobId)).resolves.toEqual(aborting);
          stopped = true;
          return stopResult === 'stopped' ? 'stopped' : 'failed';
        },
      });
      const result = await abort({ handoffId: status.handoffId, reason: 'target confirmation failed' });
      expect(stopped).toBe(stopResult !== 'preexisting_unowned');
      if (stopResult === 'stopped') {
        expect(result).toMatchObject({ status: { status: 'aborted' } });
        await expect(access(requesterSessionCredentialPath(binding))).rejects.toMatchObject({ code: 'ENOENT' });
      } else if (stopResult === 'failed') {
        expect(result).toMatchObject({ ok: false, errorCode: 'target_stop_failed' });
        await access(requesterSessionCredentialPath(binding));
      } else {
        expect(result).toMatchObject({ status: { status: 'aborted' } });
        await access(requesterSessionCredentialPath(binding));
      }
    } finally { await rm(happyHomeDir, { recursive: true, force: true }); }
  });
  it('aborts only its uncommitted allocation and preserves committed, source and fork files', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-managed-target-lifecycle-'));
    try {
      const owner = createManagedSessionDirectories({ activeServerDir });
      const source = await owner.materializeForFreshSpawn({ sessionCreationTag: 'source-tag' });
      await owner.bind({ allocationId: source.allocationId, sessionId: 'session' });
      const child = await owner.materializeForFreshSpawn({ sessionCreationTag: 'fork-tag' });
      await owner.bind({ allocationId: child.allocationId, sessionId: 'child' });
      await writeFile(join(child.directory, 'keep.txt'), 'fork files');
      const prepareJobStore = createSessionHandoffPrepareTargetJobStore({ activeServerDir });
      const sourceExportStore = createSessionHandoffSourceExportStore({ activeServerDir });
      const deps = { activeServerDir, prepareJobStore, sourceExportStore,
        readPersistedPrepareJob, buildPrepareJobRecord, buildStartPendingStatus, buildSourceExportOnlyPrepareJobId,
        invalidRequest,
      };
      const ready = async (operationId: string, status: 'pending' | 'ready_for_cutover' = 'ready_for_cutover') => {
        const allocated = await owner.allocateForHandoff({ operationId, sessionId: 'session' });
        await prepareJobStore.write(buildPrepareJobRecord({ jobId: `prepare_${operationId}`, handoffId: operationId,
          createdAtMs: 1, status: { handoffId: operationId, status, phase: 'staging_target', recoveryActions: [] },
          prepareTargetRequest: { handoffId: operationId, operationId, sessionId: 'session', targetDirectory: { kind: 'managed' },
            sourceMachineId: 'a', targetMachineId: 'b', targetPath: '/untrusted', negotiatedTransportStrategy: 'server_routed_stream',
            sourceSessionStorageMode: 'persisted', endpointCandidates: [],
          },
        }));
        return allocated;
      };
      const committed = await ready('committed_operation');
      await writeFile(join(committed.directory, 'keep.txt'), 'committed files');
      expect(await createSessionHandoffCommitActionHandler(deps)({ handoffId: 'committed_operation', mode: 'target' })).toMatchObject({ status: { status: 'completed' } });
      expect(await createSessionHandoffAbortActionHandler(deps)({ handoffId: 'committed_operation', reason: 'late cancellation' })).toMatchObject({ status: { status: 'completed' } });
      expect(await readFile(join(committed.directory, 'keep.txt'), 'utf8')).toBe('committed files');
      const abandoned = await ready('abandoned_operation', 'pending');
      expect(await createSessionHandoffAbortActionHandler(deps)({ handoffId: 'abandoned_operation', reason: 'cancel operation' })).toMatchObject({ status: { status: 'aborted' } });
      await expect(access(abandoned.directory)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(access(source.directory)).resolves.toBeUndefined();
      expect(await readFile(join(child.directory, 'keep.txt'), 'utf8')).toBe('fork files');
    } finally { await rm(activeServerDir, { recursive: true, force: true }); }
  });
});
