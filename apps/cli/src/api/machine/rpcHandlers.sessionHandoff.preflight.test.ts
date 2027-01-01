import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { SessionHandoffPrepareTargetRequestSchema, SessionHandoffStartResponseSchema } from '@happier-dev/protocol/sessions/control/handoff/handoffSchemas';
import { SessionRequesterHandoffPreflightBootstrapRpcRequestV1Schema } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerMachineRpcHandlers } from './rpcHandlers';
import { registerMachineSessionHandoffRpcHandlers } from './sessionHandoff/handlers';
import { createSessionHandoffPreflightMachineRpc } from '@/session/handoff/sessionHandoffPreflightMachineRpc';
import { createSessionHandoffSourceExportStore } from '@/session/handoff/state/sessionHandoffSourceExportStore';
import { SPAWN_SESSION_ERROR_CODES } from '@/session/shared/spawnSessionContract';
import axios from 'axios';
import { EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, ExternalActionExecutionAuthorizationRequestV1Schema,
  ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createRpcCallError } from '@happier-dev/protocol/rpcErrors';
import { openExternalActionRequestV2, projectExternalActionEncryptionBindingV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { buildActionExecutorContextForRpc, type RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { prepareRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { createRequesterEncryptionResolver, requesterActionContext, type RequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createTrackedSessionHandoffCoordinator } from '@/daemon/actionOperations/createTrackedSessionHandoffCoordinator';
import { createWorkspaceSyncHandoffAdapter } from '@/workspaces/sync/workspaceSyncHandoffAdapter';
import { createAccountEncryptionCurrentnessFixture, createAccountEncryptionCurrentnessRequestFixture, createEncryptedSessionContentFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { logger } from '@/ui/logger';

const filesystem = vi.hoisted(() => ({ root: '' }));
// Configuration and stored credentials are process/filesystem boundaries, not handoff logic.
vi.mock('@/configuration', async importOriginal => {
  const actual = await importOriginal<typeof import('@/configuration')>();
  return { ...actual, configuration: { ...actual.configuration,
    get activeServerDir() { return `${filesystem.root}/server`; },
    get happyHomeDir() { return filesystem.root; } } };
});
vi.mock('@/persistence', async importOriginal => {
  const actual = await importOriginal<typeof import('@/persistence')>();
  return { ...actual, readStoredCredentials: async () => null };
});
// The fixture serves Home HTTP and exercises its normal Account-read fallback.
vi.mock('socket.io-client', () => ({ io: () => { throw new Error('No observation socket in this fixture'); } }));

afterEach(async () => {
  vi.restoreAllMocks();
  logger.flushSync();
  if (filesystem.root) await rm(filesystem.root, { recursive: true, force: true, maxRetries: 3 });
});

describe('installed source handoff preflight', () => {
  it('refuses to probe custodian native state for a Use handoff on the receiver', async () => {
    filesystem.root = await mkdtemp(join(tmpdir(), 'happier-receiver-handoff-preflight-'));
    const loadLocalSessionMetadata = vi.fn(async () => null);
    const manager = new RpcHandlerManager({ scopePrefix: 'target', localMachineId: 'target', encryptionMode: 'plain',
      // Home delivery is the transport boundary. The real receiver owns native-state lookup.
      authorizeRequest: async () => ({ ok: true }), logger: () => undefined });
    registerMachineSessionHandoffRpcHandlers({
      rpcHandlerManager: manager, localMachineId: 'target', loadLocalSessionMetadata,
      loadSessionMetadata: async () => null,
      admitExistingSessionState: async () => null,
      requesterBootstrapBoundary: { serverId: 'home', serverHttpBaseUrl: 'https://home.invalid',
        happyHomeDir: filesystem.root, getObservedServerIdentityId: () => 'home' },
      runtimeConfig: { activeServerDir: filesystem.root },
    });
    const result = await manager.handleRequest({ method: `target:${RPC_METHODS.DAEMON_SESSION_HANDOFF_EXISTING_STATE_CHECK_V3}`,
      callerAuthority: 'present_user', machineAdmission: { actorAccountId: 'requester',
        custodianAccountId: 'custodian', machineId: 'target', installationId: 'target-install',
        role: 'use', encryptionMode: 'plain' },
      params: { sessionId: 'session', sourceMachineId: 'source', targetMachineId: 'target',
        targetPath: '/home/custodian', sourceSessionStorageMode: 'persisted' } });
    expect(result).toMatchObject({ ok: false, errorCode: 'existing_session_state_unavailable' });
    expect(loadLocalSessionMetadata).not.toHaveBeenCalled();
  });

  it('asks the source for V3 and the target for its state, and returns missing target state before source stop', async () => {
    filesystem.root = await mkdtemp(join(tmpdir(), 'happier-installed-handoff-preflight-'));
    let stopped = false;
    const visited: string[] = [];
    const callMachine = createSessionHandoffPreflightMachineRpc({ callMachine: async input => {
      visited.push(`${input.machineId}:${input.method}`);
      return input.method === RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V3_GET
        ? { protocolVersion: 3, atomicTargetResume: false, targetCleanup: false, existingState: true }
        : { ok: false, errorCode: 'existing_session_state_unavailable' };
    } });
    const manager = new RpcHandlerManager({ scopePrefix: 'source', localMachineId: 'source', encryptionMode: 'plain',
      // The authenticated transport is the only ingress mock.
      authorizeRequest: async () => ({ ok: true }), logger: () => undefined });
    registerMachineRpcHandlers({ rpcHandlerManager: manager,
      handlers: { spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST, errorMessage: 'Unexpected launch' }),
        stopSession: async () => { stopped = true; return { status: 'stopped' }; },
        isSessionActive: async () => true, requestShutdown: () => undefined,
        loadLocalSessionMetadata: async () => ({ exportMetadata: { machineId: 'source', path: '/source', transcriptStorage: 'persisted' } }), },
      deps: {
        sessionHandoffPreflight: { readCredentials: async () => ({ token: 'requester', encryption: null }), callMachine },
        requesterBootstrapBoundary: { serverId: 'home', serverHttpBaseUrl: 'https://home.invalid', happyHomeDir: filesystem.root,
          getObservedServerIdentityId: () => 'home' },
        resolveServerFeaturesSnapshot: async () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
          features: { sessions: { enabled: true, handoff: { enabled: true } }, machines: { enabled: true, transfer: { enabled: true, directPeer: { enabled: true } } } }, capabilities: {} }) }),
      } });
    expect(await manager.handleRequest({ method: `source:${RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V3_GET}`, params: {} }))
      .toMatchObject({ protocolVersion: 3, existingState: true });
    expect(await manager.handleRequest({ method: `source:${RPC_METHODS.DAEMON_SESSION_HANDOFF_START_V3}`,
      params: { sessionId: 'session', sourceMachineId: 'source', targetMachineId: 'target', targetPath: '/target',
        sessionStorageMode: 'persisted', stateTransfer: 'existing', workspaceAction: { kind: 'none' },
        preferredTransportStrategies: ['direct_peer'], negotiatedTransportStrategy: 'direct_peer' } }))
      .toMatchObject({ ok: false, errorCode: 'existing_session_state_unavailable' });
    expect(stopped).toBe(false);
    expect(visited).toContain(`source:${RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V3_GET}`);
    expect(visited).toContain(`target:${RPC_METHODS.DAEMON_SESSION_HANDOFF_EXISTING_STATE_CHECK_V3}`);
  });

  it.each([
    ['source', 'prepare'],
    ['target', 'prepare'],
    ['target', 'resumed-during-stop'],
    ['target', 'native-refusal'],
    ['target', 'signed-owner'],
    ['target', 'requester-refusal'],
    ['target', 'peer-refusal'],
    ['source', 'unsupported-peer'],
    ['target', 'missing-target-method'],
    ['target', 'cancelled'],
  ] as const)('admits a tracked existing-state move to %s once before %s', async (targetMachineId, outcome) => {
    filesystem.root = await mkdtemp(join(tmpdir(), 'happier-tracked-handoff-preflight-'));
    const sourcePath = join(filesystem.root, 'workspace');
    await mkdir(sourcePath);
    const sessionId = `c${'e'.repeat(24)}`;
    const metadata = { machineId: 'source', path: sourcePath, transcriptStorage: 'persisted' };
    const signedOwner = outcome === 'signed-owner';
    const encryptedCredentials = { token: 'requester-token', encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(9) } };
    const machineKey = deriveAccountMachineKeyFromRecoverySecret(encryptedCredentials.encryption.secret);
    const content = signedOwner ? createEncryptedSessionContentFixture({ sessionId,
      metadata: createTestMetadata({ flavor: 'opencode', machineId: 'source', path: sourcePath }), machineKey,
      contentRoot: encryptedCredentials.encryption.secret, keyMadeByAccount: false })
      : { encryptionMode: 'plain' as const, dataEncryptionKey: null, share: null, metadata: JSON.stringify(metadata) };
    const encryptionMode = content.encryptionMode;
    const requesterBoundary = { serverId: 'home', serverHttpBaseUrl: 'https://home.invalid', happyHomeDir: filesystem.root,
      getObservedServerIdentityId: () => 'srv_requester' };
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: encryptionMode, updatedAt: 0 } };
      if (path === '/v1/account/encryption/currentness') return signedOwner
        ? await createAccountEncryptionCurrentnessRequestFixture(encryptedCredentials)() : { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (path === '/v1/account/profile') return { status: 200, data: { id: 'bob' } };
      if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: createSessionRecordFixture({
        id: sessionId, ...content,
      }) } };
      throw new Error(`Unexpected Home read ${path}`);
    });
    vi.spyOn(axios, 'request').mockImplementation(async config => {
      if (!config.url) throw new Error('Missing Home URL');
      return await axios.get(config.url, config);
    });
    const events: string[] = [];
    const controller = new AbortController();
    const visitedModes: unknown[] = [];
    const readCredentials = vi.fn(async () => ({ token: 'installed-token', encryption: null }));
    let requesterContext: RpcHandlerContext | undefined;
    let handoffAuthorization: Parameters<typeof createSessionHandoffPreflightMachineRpc>[0]['authorization'];
    if (outcome === 'requester-refusal' || signedOwner) {
      const machineAdmission = { actorAccountId: 'bob', custodianAccountId: signedOwner ? 'bob' : 'alice', machineId: 'source',
        installationId: 'source-installation', role: 'manage' as const, encryptionMode };
      const verifyMachineAdmissionCurrent = async () => true;
      const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'accepted-root', binding: {
        accountId: 'bob', accountEncryptionMode: encryptionMode,
        authentication: { kind: 'account', tokenEpoch: 7 }, serverIdentityId: 'srv_requester',
        machineId: 'source', custodianAccountId: machineAdmission.custodianAccountId, installationId: 'source-installation', actionId: 'session.handoff',
        requestId: 'tracked-existing', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'source' },
        handoffAdmission: { sessionId, sourceMachineId: 'source', targetMachineId: 'target',
          sourceInstallationId: 'source-installation', targetInstallationId: 'target-installation' },
      } });
      requesterContext = { signal: controller.signal, callerAuthority: 'present_user', machineAdmission,
        verifyMachineAdmissionCurrent, callerInputAuthorization: root };
      if (signedOwner) {
        // The authenticated Account ingress lends its private transport context, with no bound Session.
        const transport: RequesterAccountActionTransportContext = { authorization: root, credentials: encryptedCredentials,
          serverHttpBaseUrl: requesterBoundary.serverHttpBaseUrl, isCurrent: verifyMachineAdmissionCurrent,
          resolveEncryption: createRequesterEncryptionResolver(encryptedCredentials, 'srv_requester', verifyMachineAdmissionCurrent) };
        Object.defineProperty(root, 'requesterAccountProjection', { value: { [requesterActionContext]: transport } });
      } else {
        const requester = await prepareRequesterSessionBootstrap({ ownRequestEvidence: { kind: 'admitted' }, credentials: { token: 'requester-token', encryption: null },
          attribution: { serverId: 'home', accountId: 'bob', machineId: 'source', installationId: 'source-installation' },
          boundary: requesterBoundary, machineAdmission, verifyMachineAdmissionCurrent, boundSessionId: sessionId });
        if (!requester) throw new Error('Requester custody was not admitted');
        onTestFinished(() => requester.cleanupOnFailure());
        requesterContext = { ...requesterContext, requesterSessionBootstrap: requester.admitted };
      }
      const keys = installationKeyPairFixture(new Uint8Array(32).fill(21));
      handoffAuthorization = { serverHttpBaseUrl: requesterBoundary.serverHttpBaseUrl,
        readSourceInstallation: () => ({ machineId: 'source', installationId: 'source-installation', privateKey: keys.secretKey }) };
      vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
        const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        expect(request.handoffPreflight).toEqual({ authorization: root });
        expect(verifyExternalActionMachineRequestV1({ authorizationToken: root.token, effectActionId: 'session.handoff',
          target: root.binding.target, installationId: 'source-installation', requestId: root.binding.requestId,
          method: 'POST', path: new URL(String(url)).pathname, body, publicKey: keys.publicKey,
          signature: String(config?.headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]) })).toBe(true);
        const machineId = request.machineId;
        return { status: 200, data: { v: 1, token: `read-child-${machineId}`, binding: { ...root.binding,
          machineId, installationId: `${machineId}-installation`, target: request.envelope.target,
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
          handoffPreflight: { rootRequestId: root.binding.requestId, rootRequestEnvelopeDigest: root.binding.requestEnvelopeDigest },
        } } };
      });
    }
    const callMachine: NonNullable<Parameters<typeof createTrackedSessionHandoffCoordinator>[0]['callMachine']> = async input => {
      if (outcome === 'requester-refusal' || signedOwner) {
        expect(input.credentials.token).toBe('requester-token');
        expect(input.externalAction?.context.externalActionExecutionAuthorization?.binding.handoffPreflight)
          .toMatchObject({ rootRequestId: 'tracked-existing' });
      }
      if (input.method === RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V3_GET) {
        events.push(`capability:${input.machineId}`);
        if (outcome === 'peer-refusal') return { ok: false, errorCode: `${input.machineId}_peer_refused` };
        if (outcome === 'unsupported-peer' && input.machineId === targetMachineId) return { protocolVersion: 2 };
        return { protocolVersion: 3, atomicTargetResume: false, targetCleanup: false, existingState: true };
      }
      if (input.method === RPC_METHODS.DAEMON_SESSION_HANDOFF_EXISTING_STATE_CHECK_V3) {
        events.push(`native:${input.machineId}`);
        const carrier = SessionRequesterHandoffPreflightBootstrapRpcRequestV1Schema.parse(input.request);
        expect(carrier.input.targetPath).toBe(sourcePath);
        if (outcome === 'requester-refusal' || signedOwner) expect(carrier.requesterBootstrap).toMatchObject({
          disposition: 'ordinary_requester', credentials: { token: 'requester-token' },
        });
        visitedModes.push(carrier.input.targetSessionStorageMode);
        if (outcome === 'cancelled') controller.abort();
        if (outcome === 'missing-target-method') throw createRpcCallError({ error: 'Method not found', errorCode: 'RPC_METHOD_NOT_FOUND' });
        return outcome === 'native-refusal' || outcome === 'requester-refusal' || signedOwner
          ? { ok: false, errorCode: 'existing_session_state_unavailable' } : { ok: true };
      }
      if (input.method === RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_V3) {
        events.push('prepare');
        expect(SessionHandoffPrepareTargetRequestSchema.parse(input.request)).toMatchObject({
          stateTransfer: 'existing', sessionId, targetMachineId, targetPath: sourcePath,
          sourceSessionStorageMode: 'persisted', targetSessionStorageMode: 'direct',
        });
        return { ok: false, errorCode: 'target_state_disappeared_after_stop' };
      }
      if (input.method === RPC_METHODS.DAEMON_SESSION_HANDOFF_ABORT_V3) return { ok: true };
      throw new Error(`Unexpected Machine RPC ${input.method}`);
    };
    const manager = new RpcHandlerManager({ scopePrefix: 'source', localMachineId: 'source',
      ...(signedOwner
        ? { encryptionMode: 'e2ee' as const, encryptionKey: machineKey, encryptionVariant: 'dataKey' as const }
        : { encryptionMode: 'plain' as const }),
      authorizeRequest: async () => ({ ok: true }), logger: () => undefined });
    const coordinate = createTrackedSessionHandoffCoordinator({ expectedAccountServerId: 'home',
      readCredentials: signedOwner ? async () => encryptedCredentials : readCredentials, callMachine,
      ...(handoffAuthorization ? { handoffAuthorization: { ...handoffAuthorization,
        sourceExportStore: createSessionHandoffSourceExportStore({ activeServerDir: filesystem.root }) } } : {}),
      workspaceSyncAdapter: createWorkspaceSyncHandoffAdapter({ sync: {} as never,
        bootstrap: async () => { throw new Error('Unexpected workspace bootstrap'); } }),
    });
    registerMachineRpcHandlers({ rpcHandlerManager: manager,
      handlers: { spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST, errorMessage: 'Unexpected launch' }),
        stopSession: async () => { events.push('stop'); return { status: 'stopped' }; },
        isSessionActive: async () => outcome === 'resumed-during-stop' || !events.includes('stop'), requestShutdown: () => undefined,
        loadLocalSessionMetadata: async () => ({ exportMetadata: metadata }), },
      deps: {
        currentMachineId: 'source',
        sessionHandoffPreflight: { readCredentials, callMachine: createSessionHandoffPreflightMachineRpc({ callMachine, authorization: handoffAuthorization }) },
        requesterBootstrapBoundary: requesterBoundary,
        resolveServerFeaturesSnapshot: async () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
          features: { sessions: { enabled: true, handoff: { enabled: true } }, machines: { enabled: true, transfer: { enabled: true, directPeer: { enabled: true } } } }, capabilities: {} }) }),
      } });

    const result = await coordinate({ operationId: 'tracked-existing',
      actionInput: { sessionId, targetMachineId, stateTransfer: 'existing', ...(signedOwner ? {} : { targetSessionStorageMode: 'direct' }) },
      start: async privateInput => {
        const started = await manager.invokeLocal(RPC_METHODS.DAEMON_SESSION_HANDOFF_START_V3, privateInput, {
          signal: controller.signal, ...(requesterContext ? { rpcContext: requesterContext } : {}),
        });
        if (outcome === 'prepare') expect(SessionHandoffStartResponseSchema.parse(started)).toMatchObject({ targetPath: sourcePath });
        return { ok: true, result: started };
      },
      ...(requesterContext ? { context: buildActionExecutorContextForRpc({ ...requesterContext,
        defaultSessionId: sessionId, actionId: 'session.handoff' }) } : {}),
      signal: controller.signal, publishOwnerUpdate() {},
    });
    expect(result).toMatchObject({ ok: false, errorCode: {
      prepare: 'target_state_disappeared_after_stop',
      'resumed-during-stop': 'source_stop_failed',
      'native-refusal': 'existing_session_state_unavailable',
      'signed-owner': 'existing_session_state_unavailable',
      'requester-refusal': 'existing_session_state_unavailable',
      'peer-refusal': 'source_peer_refused',
      'unsupported-peer': 'handoff_existing_state_update_required',
      'missing-target-method': 'handoff_existing_state_update_required',
      cancelled: 'cancelled',
    }[outcome] });
    if (outcome === 'resumed-during-stop') {
      expect(events).toContain('stop');
      expect(events).not.toContain('prepare');
      return;
    }
    // Both reads start together; the target's state check also answers whether it supports the move.
    expect(events).toEqual(['capability:source', `native:${targetMachineId}`,
      ...(outcome === 'prepare' ? ['stop', 'prepare'] : []),
    ]);
    if (!signedOwner) expect(visitedModes).toEqual(['direct']);
    if (requesterContext) expect(readCredentials).not.toHaveBeenCalled();
  });

  // A Manage member hands off their e2ee Session from another Account's SOURCE to their own TARGET.
  // Their retained custody holds the Account recovery secret (`legacy`), as the app's sign-in stores it.
  it.each(['requester secret', 'no requester material'] as const)('prepares the TARGET preflight child from the requester Account (%s)', async material => {
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(7));
    const secret = new Uint8Array(32).fill(9);
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'handoff-root', binding: {
      // A signed-in person's root carries its sign-in evidence, as Home issues it.
      accountId: 'member', authentication: { kind: 'account', tokenEpoch: 0, evidence: [{ kind: 'home_method', methodId: 'password' }] },
      serverIdentityId: 'srv_home',
      machineId: 'source', custodianAccountId: 'owner', installationId: 'source-installation', actionId: 'session.handoff',
      requestId: 'handoff-request', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'source' },
      accountEncryptionMode: 'e2ee', handoffAdmission: { sessionId: 'session', sourceMachineId: 'source', targetMachineId: 'target',
        sourceInstallationId: 'source-installation', targetInstallationId: 'target-installation' },
    } });
    // Home is the HTTP boundary: it checks the SOURCE installation signature and opens the
    // sealed request with the requester Account's content key, as its child admission does.
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
      const { target } = request.envelope;
      if (!target) throw new Error('Expected the child request to name its target');
      const signed = verifyExternalActionMachineRequestV1({ authorizationToken: root.token, effectActionId: 'session.handoff',
        target: root.binding.target, installationId: 'source-installation', requestId: root.binding.requestId,
        method: 'POST', path: new URL(String(url)).pathname, body, publicKey: keys.publicKey,
        signature: String(config?.headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]) });
      const opened = openExternalActionRequestV2({ envelope: request.envelope,
        binding: projectExternalActionEncryptionBindingV2({ ...root.binding, target }),
        material: { type: 'dataKey', machineKey: deriveAccountMachineKeyFromRecoverySecret(secret) },
        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
      if (!signed || !opened) return { status: 403, data: { error: 'action_forbidden' } };
      return { status: 200, data: { v: 1, token: 'target-preflight-child', binding: { ...root.binding,
        machineId: 'target', installationId: 'target-installation', target,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
        handoffPreflight: { rootRequestId: root.binding.requestId, rootRequestEnvelopeDigest: root.binding.requestEnvelopeDigest } } } };
    });
    // Sealing first reads the requester Account's current encryption state from Home.
    const currentness = createAccountEncryptionCurrentnessRequestFixture({ token: 'member-token', encryption: { type: 'legacy', secret } });
    vi.spyOn(axios, 'get').mockImplementation(currentness);
    vi.spyOn(axios, 'request').mockImplementation(currentness);
    const targetCalls: unknown[] = [];
    const preflight = createSessionHandoffPreflightMachineRpc({
      callMachine: async input => { targetCalls.push(input.externalAction?.context.externalActionExecutionAuthorization?.token);
        return { protocolVersion: 3, atomicTargetResume: false, targetCleanup: false, existingState: true }; },
      authorization: { serverHttpBaseUrl: 'https://home.test',
        readSourceInstallation: () => ({ machineId: 'source', installationId: 'source-installation', privateKey: keys.secretKey }) },
    });
    const result = await preflight({ machineId: 'target', method: RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V3_GET,
      credentials: { token: 'member-token', encryption: material === 'requester secret' ? { type: 'legacy', secret } : null },
      request: { sessionId: 'session', sourceMachineId: 'source', targetMachineId: 'target', targetPath: '/target',
        sourceSessionStorageMode: 'persisted' },
      context: { surface: 'ui', authority: 'present_user', externalActionExecutionAuthorization: root,
        signal: new AbortController().signal } as RpcActionExecutorContext });
    if (material === 'no requester material') {
      // An e2ee root without the requester's own material is refused before Home, and says why.
      expect(result).toMatchObject({ ok: false, errorCode: 'target_unavailable',
        failureCause: { phase: 'session.handoff.preflight.child', nativeErrorReason: 'account_material_unavailable' } });
      expect(post).not.toHaveBeenCalled();
      expect(targetCalls).toEqual([]);
      return;
    }
    expect(result).toMatchObject({ protocolVersion: 3 });
    expect(post).toHaveBeenCalledOnce();
    expect(targetCalls).toEqual(['target-preflight-child']);
  });
});
