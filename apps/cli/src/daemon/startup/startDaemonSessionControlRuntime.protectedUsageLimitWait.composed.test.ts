import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import type { Socket } from 'socket.io';
import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import { beforeEach, afterEach, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import nacl from 'tweetnacl';
import type { SessionRuntimeIssueV1, SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';
import {
  accountSettingsParse, FeaturesResponseSchema, MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent,
  projectSessionAccessCapabilitiesV1,
  SessionMetadataTuplePatchSuccessV1Schema, SessionMetadataTuplePatchV1Schema,
} from '@happier-dev/protocol';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
  EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, ExternalActionExecutionAuthorizationV1Schema,
  ExternalActionRequestEnvelopeV1Schema, type ExternalActionExecutionAuthorizationV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import {
  computeExternalActionRequestEnvelopeDigestV1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { resolveSocketRpcSessionWriteAuthorization } from '@happier-dev/protocol/rpc/socket';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { buildUsageLimitIssueFingerprint } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { SessionTurnMutationV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { createInitialHostRuntimeActivityMutation } from '@/agent/runtime/session/activity/createHostRuntimeActivityProjection';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import type { SessionClientTransport } from '@/api/session/client/transport/sessionClientTransport';
import { ApiSessionClient } from '@/api/session/sessionClient';
import { reloadConfiguration } from '@/configuration';
import { createInactiveUsageLimitRecoveryCheckOwner } from '@/daemon/connectedServices/usageLimitRecovery/inactiveUsageLimitRecoveryCheckOwner';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createGuardSessionRunnerStop } from '@/daemon/guard/actuators/sessionRunnerStop';
import { createFirstConversationAgentFixture } from '@/daemon/testkit/firstConversationAgent.testkit';
import { runInstalledFirstConversationRuntime } from '@/daemon/testkit/firstConversationRuntime.testkit';
import { hostedSessionFixture } from '@/daemon/testkit/hostedSession.testkit';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { resolveCliFeatureDecisionForServer } from '@/features/featureDecisionService';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { bindRequesterSessionCredentialScope, type StoredCredentials } from '@/persistence';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { readEncryptedSessionSharedMetadata, sealSessionMessageContent, tryDecryptSessionOwnerMetadataView, tryOpenSessionOwnerMetadata } from '@/session/transport/encryption/sessionEncryptionContext';
import { buildRecoveryIntentFromUsageLimitIssue } from '@/session/usageLimitRecoveryControls/buildUsageLimitRecoveryIntent';
import {
  createApiSessionSocketStub, createSessionRuntimeActivityHomeStub, createSessionTranscriptHomeStub,
  createSessionTurnMutationAppliedSocketAck, resolveApiSessionSocketDefaultAck,
} from '@/testkit/backends/apiSessionSocketHarness';
import { answerLatestTurnInputsRead, createTurnInputFixture } from '@/testkit/backends/latestTurnInputs';
import { createAccountEncryptionCurrentnessFixture, createPlainSessionFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { logger } from '@/ui/logger';
import { deterministicStringify } from '@/utils/deterministicJson';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const boundary = vi.hoisted(() => ({ control: null as unknown,
  machineRpc: null as null | ((request: { method: string; request: unknown }) => Promise<unknown>) }));
// The Home's relay between a running Session and its own computer.
vi.mock('@/session/transport/rpc/machineRpc', async original => {
  const actual = await original<typeof import('@/session/transport/rpc/machineRpc')>();
  return { ...actual, callMachineRpc: async (request: Parameters<typeof actual.callMachineRpc>[0]) =>
    await (boundary.machineRpc ? boundary.machineRpc(request) : actual.callMachineRpc(request)) };
});
// Substitute only the OS listener; retain the actual startup and private dispatcher.
vi.mock('@/daemon/controlServer', async original => {
  const actual = await original<typeof import('@/daemon/controlServer')>();
  return { ...actual, startDaemonControlServer: async (input: Parameters<typeof actual.startDaemonControlServer>[0]) => {
    boundary.control = input;
    const app = actual.createDaemonControlApp(input);
    return { port: 46312, stop: async () => { await app.close(); } };
  } };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  boundary.control = null;
  reloadConfiguration();
});

const protectedHomeIdentity = 'srv_protected_wait';
const protectedSessionId = 'project-session';
const custodianToken = `e30.${Buffer.from(JSON.stringify({ sub: 'custodian' })).toString('base64url')}.fixture`;
const outsiderToken = `e30.${Buffer.from(JSON.stringify({ sub: 'outsider' })).toString('base64url')}.fixture`;
const noManagedMcp = { v: 1, managedServersEnabled: false, happierToolsEnabled: false,
  forceIncludeServerIds: [], forceExcludeServerIds: [] } as const;
const protectedSettings = accountSettingsParse({ usageLimitRecoverySettingsV1: { v: 1, mode: 'auto_wait' } });
const protectedFeatures = FeaturesResponseSchema.parse({
  features: { sessions: { enabled: true, usageLimitRecovery: { enabled: true } },
    sharing: { pendingQueueV2: { enabled: true } } },
  capabilities: { serverIdentity: { serverIdentityId: protectedHomeIdentity },
    session: { runtimeActivity: { protocolVersion: 2 }, pendingInput: { protocolVersion: 3 },
      publisherAuthority: { protocolVersion: 1 } } },
});

async function createProtectedRecoveryHome(ownMachine = false, accountSettings = protectedSettings) {
  resetServerFeaturesClientForTests();
  onTestFinished(resetServerFeaturesClientForTests);
  const token = `e30.${Buffer.from(JSON.stringify({ sub: 'requester',
    ...(ownMachine ? { provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } } : {}),
  })).toString('base64url')}.fixture`;
  const machineKey = nacl.box.keyPair();
  const contentRoot = nacl.randomBytes(32);
  const credentials = { token, encryption: {
    type: 'dataKey' as const, machineKey: machineKey.secretKey, publicKey: machineKey.publicKey, contentRoot,
  } };
  const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 });
  const currentness = createAccountEncryptionCurrentnessFixture({
    mode: 'e2ee', accountScopedWriteV2At: 1, settingsVersion: 1,
    contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(machineKey.publicKey),
  });
  const settings = { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
    writePolicy, kind: 'account_settings', material: { type: 'contentRoot', contentRoot },
    payload: accountSettings, randomBytes: nacl.randomBytes,
  }) };
  const material = await createResourceDataKey({ credentials, mode: 'e2ee', suite: 'self', purpose: 'session' });
  if (material.mode !== 'e2ee') throw new Error('Expected the requester Session key');
  const flavor = buildQualifiedPluginContributionKey({ pluginId: 'acme.project-launch', localId: 'agent' });
  const metadata = createTestMetadata({ machineId: 'machine', flavor,
    mcpSelectionV1: { ...noManagedMcp, forceIncludeServerIds: [], forceExcludeServerIds: [] } });
  const createFields = (value: typeof metadata) => buildSessionMetadataEnvelopeFields({ credentials, writePolicy,
    accountEncryptionMode: 'e2ee', storedContentMode: 'e2ee', encryptionKey: material.dataKey,
    encryptionVariant: 'dataKey', metadata: value, agentState: null });
  const fields = createFields(metadata);
  const row = createSessionRecordFixture({ id: protectedSessionId, active: true, share: null,
    machineId: 'machine', ownerAccountId: 'requester', encryptionMode: 'e2ee', metadataLayoutVersion: 1,
    metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata,
    agentState: fields.agentState, dataEncryptionKey: material.dataEncryptionKey,
    effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
      capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
  });
  const reads: string[] = [];
  const writes: string[] = [];
  let wait: NonNullable<Extract<ReturnType<typeof SessionMetadataTuplePatchV1Schema.parse>, { mode: 'owner' }>['usageLimitWaitV1']>
    | { status: 'armed'; dueAtMs: number | null } | undefined;
  const h = await createInstalledProjectAgentDaemonFixture(
    () => boundary.control as Parameters<typeof startDaemonControlServer>[0],
    undefined, true, createFirstConversationAgentFixture('quota fixture', {
      nativeSession: { providerSessionId: 'protected-native-child' },
    }), undefined, {
      credentials: ownMachine ? credentials : { token: custodianToken, encryption: null },
      ...(ownMachine ? { accountActionCredentials: credentials } : {}),
      requesterCredentials: credentials, freshRequesterCustody: true,
      machineAccess: { custodianAccountId: ownMachine ? 'requester' : 'custodian', role: 'use', admitted: true },
      homeServerIdentityId: protectedHomeIdentity,
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: protectedHomeIdentity }),
      resolveServerFeaturesSnapshot: async () => ({ status: 'ready', features: protectedFeatures }),
      homeFeatures: protectedFeatures,
      readAdditionalHttpResponse: async (url, request) => {
        const path = new URL(url).pathname;
        const bearer = String(new Headers(request?.headers as Record<string, string>).get('authorization'));
        if (path === '/v1/features' || path === '/v1/features/authenticated') return { status: 200, data: protectedFeatures };
        if (path === '/v2/sessions' || path === '/v2/sessions/archived') {
          return { status: 200, data: { sessions: [], nextCursor: null, hasNext: false } };
        }
        if (path === '/v1/machines' && bearer === `Bearer ${token}`) {
          return { status: 200, data: [{ id: 'predecessor', replacedByMachineId: 'machine' }, { id: 'machine' }] };
        }
        if (path === `/v2/sessions/${protectedSessionId}`) {
          reads.push(bearer);
          return bearer === `Bearer ${token}`
            ? { status: 200, data: { session: { ...row } } }
            : { status: 404, data: { error: 'session_not_found' } };
        }
        if (path === '/v1/account/profile' && bearer === `Bearer ${custodianToken}`) {
          return { status: 200, data: { id: 'custodian' } };
        }
        if (bearer === `Bearer ${outsiderToken}`) {
          if (path === '/v1/account/profile') return { status: 200, data: { id: 'outsider' } };
          if (path === '/v1/account/encryption/currentness') {
            return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
          }
        }
        if (bearer !== `Bearer ${token}`) return undefined;
        if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
        if (path === '/v2/account/settings') return { status: 200, data: { content: settings, version: 1 } };
        return undefined;
      },
    });
  const { decision } = await resolveCliFeatureDecisionForServer({
    featureId: 'sessions.usageLimitRecovery', serverUrl: h.requester.bootstrap.serverHttpBaseUrl,
  });
  expect(decision, 'Protected recovery fixture Home feature decision').toMatchObject({ state: 'enabled' });
  const readRecovery = () => tryOpenSessionOwnerMetadata({ credentials, accountEncryptionMode: 'e2ee', rawSession: row })
    ?.ownerMetadata.runtime?.sessionUsageLimitRecoveryV1;
  vi.spyOn(axios, 'patch').mockImplementation(async (url, body, request) => {
    expect(new URL(url).pathname).toBe(`/v2/sessions/${protectedSessionId}`);
    const bearer = String(new Headers(request?.headers as Record<string, string>).get('authorization'));
    expect(bearer === `Bearer ${token}`, 'Only the Session requester may write the tuple').toBe(true);
    const patch = SessionMetadataTuplePatchV1Schema.parse(body);
    if (patch.mode !== 'owner') throw new Error('Expected an owner patch');
    expect(patch.sharedMetadata.expectedVersion).toBe(row.metadataVersion);
    expect(patch.agentState.expectedVersion).toBe(row.agentStateVersion);
    row.ownerMetadata = patch.ownerMetadata;
    row.metadata = patch.sharedMetadata.ciphertext;
    row.metadataVersion += 1;
    row.agentState = patch.agentState.ciphertext;
    wait = patch.usageLimitWaitV1 ?? wait;
    writes.push(bearer);
    return { status: 200, data: SessionMetadataTuplePatchSuccessV1Schema.parse({
      success: true, metadataLayoutVersion: 1, sharedMetadata: { version: row.metadataVersion },
      agentState: { version: row.agentStateVersion },
    }) };
  });
  const { tracked, daemon } = h;
  if (!ownMachine) tracked.hostedSession = hostedSessionFixture();
  const checkOwner = createInactiveUsageLimitRecoveryCheckOwner();
  const scheduler = checkOwner.createScheduler({ nowMs: Date.now });
  onTestFinished(() => scheduler.dispose());
  const registration = h.machine.setRPCHandlers({ spawnSession: daemon.spawnSession, stopSession: daemon.stopSession, requestShutdown() {} }, {
    currentMachineId: 'machine',
    ownsProtectedSessionUsageLimitRecovery: daemon.ownsProtectedSessionUsageLimitRecovery,
    settleLostRuntimeAuthUsageLimitWait: daemon.settleLostRuntimeAuthUsageLimitWait,
    checkRuntimeAuthUsageLimitRecovery: daemon.checkRuntimeAuthUsageLimitRecovery,
    cancelConnectedServiceRuntimeAuthRecovery: daemon.cancelConnectedServiceRuntimeAuthRecovery,
    cancelTemporaryThrottleRecovery: daemon.cancelTemporaryThrottleRecovery,
    ...(ownMachine ? { stageUsageLimitRecoveryMutation: h.requester.daemonSessionMutationCustody.stage } : {}),
    scheduleInactiveSessionUsageLimitRecoveryCheck: input => checkOwner.schedule({ ...input, scheduler }),
    ...(daemon.externalActionIngressOwner ? { externalActionIngressOwner: daemon.externalActionIngressOwner } : {}),
  });
  if (!ownMachine) expect(h.requester.bootstrap.allowNativeAccountCredentials).toBe(false);
  const sealAccountCredential = (values: Readonly<Record<string, string>>) => sealQualifiedConnectedAccountContentEnvelope({
    writePolicy, kind: 'credential', accountMode: 'e2ee', material: { type: 'contentRoot', contentRoot },
    payload: { v: 1, values }, randomBytes: nacl.randomBytes,
  });
  const storeMetadata = (values: Parameters<typeof createTestMetadata>[0]) => {
    const stored = createFields(createTestMetadata({ machineId: 'machine', flavor, ...values }));
    row.metadata = stored.sharedMetadata.ciphertext;
    row.ownerMetadata = stored.ownerMetadata;
    row.metadataVersion += 1;
  };
  const seedLinkedWaitOnPredecessor = (recovery: SessionUsageLimitRecoveryV1) => {
    storeMetadata({ machineId: 'predecessor', sessionUsageLimitRecoveryV1: recovery });
    row.machineId = 'predecessor';
    wait = { status: 'armed', dueAtMs: recovery.nextCheckAtMs };
  };
  return { h, row, reads, writes, scheduler, registration, readRecovery, readWait: () => wait,
    metadata, material, machineKey, token, credentials, accountSettings, storeMetadata, seedLinkedWaitOnPredecessor, sealAccountCredential };
}

function makeUsageLimitIssue(now: number, turnId: string): SessionRuntimeIssueV1 {
  return { v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit',
    code: 'usage_limit', agentId: 'codex', agentTurnId: turnId, occurredAt: now,
    usageLimit: { v: 1, resetAtMs: now + 60_000, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' } };
}

type ProtectedRecoveryHome = Awaited<ReturnType<typeof createProtectedRecoveryHome>>;

function createWaitRunnerClient(home: ProtectedRecoveryHome, credentials: StoredCredentials, metadata = home.metadata) {
  const { h, row, material, token } = home;
  const { serverHttpBaseUrl: serverUrl, attribution } = h.requester.bootstrap;
  const activity = createSessionRuntimeActivityHomeStub({ machineId: 'machine' });
  const transcript = createSessionTranscriptHomeStub();
  const committedTurns = new Set<string>();
  const socket = createApiSessionSocketStub({ connected: true, emitWithAck: (event, payload) => {
    if (event !== 'session-turn-mutation') {
      return activity.answer(event, payload) ?? transcript.answer(event, payload) ?? resolveApiSessionSocketDefaultAck(event, payload);
    }
    const turn = SessionTurnMutationV1Schema.parse(payload);
    if (!committedTurns.has(turn.mutationId)) {
      committedTurns.add(turn.mutationId);
      if (turn.action === 'begin' || turn.action === 'fail' || turn.action === 'complete' || turn.action === 'cancel') {
        row.latestTurnId = turn.turnId;
        row.latestTurnStatus = turn.action === 'begin' ? 'in_progress' : turn.action === 'fail' ? 'failed'
          : turn.action === 'cancel' ? 'cancelled' : 'completed';
        row.latestTurnStatusObservedAt = turn.observedAt;
        if (turn.action === 'fail') row.lastRuntimeIssue = turn.issue;
      }
    }
    return createSessionTurnMutationAppliedSocketAck(turn);
  } });
  return new ApiSessionClient(token, { ...createPlainSessionFixture({ id: h.sessionId }), metadata,
    encryptionMode: 'e2ee', encryptionKey: material.dataKey, encryptionVariant: 'dataKey',
    metadataLayoutVersion: 1, ownerMetadata: row.ownerMetadata,
    metadataVersion: row.metadataVersion, agentStateVersion: row.agentStateVersion,
  }, { localMachineId: 'machine', metadataAuthority: { kind: 'owner', credentials },
    initialRegisteredSessionStateFieldMutations: [createInitialHostRuntimeActivityMutation({
      sessionId: h.sessionId, agentRuntimeApplicability: 'supported',
    })],
    durableMutationDeliveryInitiallyActive: false,
    getServerFeaturesSnapshot: () => ({ status: 'ready', features: protectedFeatures }),
    actionsSettingsProvider: { getActionsSettings: () => home.accountSettings.actionsSettingsV1, getAccountSettings: () => home.accountSettings },
    transport: { serverId: attribution.serverId, serverUrl,
      createSessionSocketTransport: () => ({
        socket: socket as unknown as ReturnType<SessionClientTransport['createSessionSocketTransport']>['socket'],
        transport: { isConnected: () => socket.connected,
          connect: async () => { socket.connect(); }, disconnect: async () => { socket.disconnect(); },
          destroy: async () => { socket.disconnect(); },
          onConnected: listener => { socket.on('connect', listener); return () => { socket.off('connect', listener); }; },
          onDisconnected: listener => { socket.on('disconnect', listener); return () => { socket.off('disconnect', listener); }; },
          onError: listener => { socket.on('connect_error', listener); return () => { socket.off('connect_error', listener); }; },
        },
      }),
      createAccountUpdatesSocket: () => createApiSessionSocketStub({ connected: true }),
    },
  });
}

function startOwnWaitRunner(home: ProtectedRecoveryHome) {
  const currentMetadata = tryDecryptSessionOwnerMetadataView({
    credentials: home.credentials, accountEncryptionMode: 'e2ee', rawSession: home.row,
  });
  const runner = createWaitRunnerClient(home, home.credentials, { ...home.metadata, ...currentMetadata });
  const relayed: string[] = [];
  boundary.machineRpc = async ({ method, request }) => {
    relayed.push(method);
    return await runWithServerHttpBaseUrl(home.h.requester.bootstrap.serverHttpBaseUrl, () => home.h.rpc.invokeLocal(method, request));
  };
  onTestFinished(() => { boundary.machineRpc = null; runner.close(); });
  expect(runner.canWriteOwnerMetadata()).toBe(true);
  return Object.assign(runner, { relayed });
}

function invokeWaitMachine({ h }: ProtectedRecoveryHome, method: typeof RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE
  | typeof RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL, input: object) {
  return runWithServerHttpBaseUrl(h.requester.bootstrap.serverHttpBaseUrl, () => h.rpc.invokeLocal(method, input));
}

/** The real protected runner holds the Session key. */
async function startProtectedRunner(home: ProtectedRecoveryHome) {
  const { h, metadata, machineKey, token } = home;
  const { serverHttpBaseUrl: serverUrl, attribution } = h.requester.bootstrap;
  const credentials = bindRequesterSessionCredentialScope({
    token, encryption: { type: 'dataKey', machineKey: machineKey.secretKey, publicKey: machineKey.publicKey },
  }, { serverId: attribution.serverId, serverHttpBaseUrl: serverUrl,
    requesterSession: { sessionId: h.sessionId, attribution, homeServerIdentityId: protectedHomeIdentity } });
  const { metadata: sharedMetadata } = readEncryptedSessionSharedMetadata({
    rawSession: home.row, ctx: { encryptionKey: home.material.dataKey, encryptionVariant: 'dataKey' },
  });
  const client = createWaitRunnerClient(home, credentials, { ...metadata, ...sharedMetadata });
  const published: string[] = [];
  let lastSupersession: Extract<Parameters<typeof h.dispatch>[0], { kind: 'session.open.attest' }> | undefined;
  const runtime = await runInstalledFirstConversationRuntime({ fixture: h, homeServerIdentityId: protectedHomeIdentity,
    control: boundary.control as Parameters<typeof startDaemonControlServer>[0], protectedSession: { client, credentials, mcpSelection: metadata.mcpSelectionV1! },
    beforeDaemonHttpRequest: async operation => {
      if (operation.kind !== 'session.open.attest') return;
      const recovery = operation.ownerRuntimeFacts?.usageLimitRecovery;
      if (!recovery) return;
      published.push(recovery.kind === 'supersede' ? `supersede:${recovery.turnId}` : recovery.kind);
      if (recovery.kind === 'supersede') lastSupersession = operation;
    },
  });
  onTestFinished(async () => {
    await Promise.all([runtime.stop(), client.close()]);
  });
  const fatal = runtime.outcome.then(() => { throw new Error('Host settled before the protected wait test finished'); });
  void fatal.catch(() => undefined);
  const reach = <T>(stage: string, operation: Promise<T>) => new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Fixture did not reach ${stage}`)), 5_000);
    void Promise.race([operation, fatal]).then(resolve, reject).finally(() => clearTimeout(timer));
  });
  expect(client.hasOwnerMetadataAuthority()).toBe(true);
  expect(client.canWriteOwnerMetadata()).toBe(false);
  const opened = await Promise.race([
    h.daemon.awaitAgentSessionOpen({ sessionId: h.sessionId, timeoutMs: null, signal: h.signal }),
    fatal,
  ]);
  expect(opened).toMatchObject({ status: 'opened', request: { sessionId: h.sessionId } });
  const turn = (turnId: string) => ({ v: 1 as const, sessionId: h.sessionId, turnId, agentId: 'codex' as const });
  const beginTurn = async (turnId: string, observedAt: number) => {
    await client.enqueueSessionTurnMutation({ ...turn(turnId), action: 'begin', mutationId: `${turnId}-begin`, observedAt });
    await reach(`${turnId} begin publication`, client.awaitTurnPublication(turnId, h.signal));
  };
  const refuseTurn = async (issue: SessionRuntimeIssueV1) => {
    const turnId = issue.agentTurnId!;
    await client.enqueueSessionTurnMutation({ ...turn(turnId), action: 'fail',
      mutationId: `${turnId}-fail`, observedAt: issue.occurredAt, issue });
  };
  const failTurn = async (turnId: string, observedAt: number) => {
    const issue = makeUsageLimitIssue(observedAt + 1, turnId);
    await beginTurn(turnId, observedAt);
    await refuseTurn(issue);
    return issue;
  };
  const answerTurn = async (turnId: string, observedAt: number) => {
    await client.enqueueSessionTurnMutation({ ...turn(turnId), action: 'complete',
      mutationId: `${turnId}-complete`, observedAt });
  };
  const completeTurn = async (turnId: string, observedAt: number) => {
    await beginTurn(turnId, observedAt);
    await answerTurn(turnId, observedAt + 1);
  };
  return { beginTurn, refuseTurn, answerTurn, stopTurn: (turnId: string, observedAt: number) =>
    client.settleExplicitStopTurn(turnId, observedAt), failTurn, completeTurn, published, readLastSupersession: () => lastSupersession };
}

/** The daemon's admitted control route, as the Session's own Agent or as an unrelated Account. */
function createSignedControls({ h }: ProtectedRecoveryHome, sourceTurnId: string) {
  const target = { kind: 'session' as const, sessionId: h.sessionId };
  const installationId = h.f.installation.installationId;
  const installed = 'custodian';
  const signedByHome = new Map<string, ExternalActionExecutionAuthorizationV1>();
  const verified = new Set<string>();
  const originalPost = vi.mocked(axios.post).getMockImplementation()!;
  const verifiedTransport = new Set<string>();
  vi.mocked(axios.post).mockImplementation(async (url, body, request) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v2/sessions/lookup-by-tags') return { status: 200, data: { sessions: [] } };
    if (!path.endsWith('/execution-authorization/verify')) return await originalPost(url, body, request);
    verifiedTransport.add(path);
    const token = request?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER];
    const admitted = typeof token === 'string' ? signedByHome.get(token) : undefined;
    const effectActionId = request?.headers?.[EXTERNAL_ACTION_EFFECT_ACTION_HEADER];
    const signature = request?.headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER];
    if (!admitted || effectActionId !== admitted.binding.actionId || typeof signature !== 'string'
      || deterministicStringify(body?.binding) !== deterministicStringify(admitted.binding)
      || !verifyExternalActionMachineRequestV1({ authorizationToken: admitted.token, effectActionId, target,
        installationId, requestId: admitted.binding.requestId, method: 'POST', path, body, signature,
        publicKey: readInstallationMlDsa65PublicKey(h.f.installation) })) {
      return { status: 403, data: { error: 'access_denied' } };
    }
    verified.add(admitted.binding.requestId);
    return { status: 200, data: { ok: true } };
  });
  const admissionRefusals = vi.spyOn(logger, 'warnLocalFile');
  const ingress = h.daemon.externalActionIngressOwner;
  if (!ingress?.prepareRequesterAccountContext) throw new Error('Daemon startup did not publish signed requester admission');
  return async (actionId: typeof waitResumeEnable | typeof waitResumeCancel, input: Record<string, unknown>, foreign = false) => {
    const requestId = `${actionId}-${foreign ? 'outsider' : 'agent'}`;
    const caller = { kind: 'session' as const, sessionId: h.sessionId, starterDepth: 0, turnDepth: 0 };
    const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId, target, input });
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: `home-admitted-${requestId}`, binding: {
      accountId: foreign ? 'outsider' : 'requester', custodianAccountId: installed,
      authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: foreign ? 'plain' : 'e2ee',
      serverIdentityId: protectedHomeIdentity, machineId: 'machine', installationId, actionId, admittedMachineRole: 'use',
      requestId, target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      ...(!foreign ? { sessionActionOrigin: { v: 1, caller, sourceTurnId,
        callerPermissionMode: 'default', requestId }, sessionActionSource: { machineId: 'machine', installationId } } : {}),
    } });
    signedByHome.set(authorization.token, authorization);
    const carrier = foreign ? sealExternalActionRequesterAccountContextV1({ authorization, purpose: { kind: 'external_action' },
      ...await readOwnInstallationRecipient(h.f.installation), credentials: { token: outsiderToken },
      randomBytes: nacl.randomBytes }) : authorization;
    const admitted = await ingress.prepareRequesterAccountContext!({ authorization: carrier });
    if (!admitted) {
      const phases = admissionRefusals.mock.calls.flatMap(([label, event]) =>
        label === '[external-action-phase]' && typeof event === 'object' && event && 'phase' in event
          ? [{ phase: event.phase, errorClass: 'errorClass' in event ? event.errorClass : undefined,
            stackFrames: 'stackFrames' in event ? event.stackFrames : undefined }] : []);
      throw new Error(`Signed ${foreign ? 'outsider' : 'Session Agent'} admission failed (Home received=${verifiedTransport.size}, verified=${verified.has(requestId)}, phases=${JSON.stringify(phases)})`);
    }
    try {
      expect(verified.has(requestId)).toBe(true);
      const origin = admitted.authorization.binding.sessionActionOrigin;
      if (!foreign) expect(origin?.caller).toEqual(caller);
      return await runWithServerHttpBaseUrl(h.requester.bootstrap.serverHttpBaseUrl, () => h.rpc.invokeLocal(actionId === waitResumeEnable
        ? RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE : RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL,
      input, { signal: h.signal, rpcContext: { callerInputAuthorization: admitted.authorization,
        ...(origin ? { sessionActionOrigin: origin } : {}) },
        localActionContext: { ...(origin ? { actionCaller: origin.caller, authority: 'account_automation' as const }
          : { authority: 'present_user' as const }), externalActionExecutionAuthorization: admitted.authorization } }));
    } finally { await admitted.dispose(); }
  };
}

const { waitResumeEnable, waitResumeCancel } = SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1;

it("saves a protected Session's automatic wait on its Home and ends it when a new turn runs", async () => {
  const home = await createProtectedRecoveryHome();
  const { h, row, readRecovery, readWait, scheduler } = home;
  const runner = await startProtectedRunner(home);
  const now = Date.now();
  await runner.completeTurn('first-ordinary', now);
  const issue = await runner.failTurn('quota-turn', now + 2);
  const expectedWait = { status: 'waiting', issueFingerprint: buildUsageLimitIssueFingerprint(issue),
    nextCheckAtMs: issue.usageLimit!.resetAtMs, selectedAuth: { kind: 'native' } };
  await expect.poll(readRecovery).toMatchObject(expectedWait);
  expect(readWait()).toMatchObject({ status: 'armed', dueAtMs: issue.usageLimit!.resetAtMs });
  await expect.poll(() => scheduler.read(h.sessionId)).toMatchObject(expectedWait);

  await runner.completeTurn('send-now', now + 4);
  await expect.poll(readRecovery, { message: 'Send now superseded protected native wait' })
    .toMatchObject({ ...expectedWait, status: 'cancelled', nextCheckAtMs: null });
  expect(readWait()).toMatchObject({ status: 'cleared', dueAtMs: null });

  expect(runner.published).not.toContain('supersede:first-ordinary');

  const later = await runner.failTurn('later-quota', now + 6);
  const laterFingerprint = buildUsageLimitIssueFingerprint(later);
  await expect.poll(readRecovery).toMatchObject({ status: 'waiting', issueFingerprint: laterFingerprint });
  const laterVersion = row.metadataVersion;
  const supersession = runner.readLastSupersession();
  if (!supersession) throw new Error('The superseding turn did not publish an owner fact');
  const replay = await h.dispatch({ ...supersession, requestId: h.operationBase().requestId });
  expect(replay).toMatchObject({ ok: true, result: { status: 'recorded' } });
  expect(row.metadataVersion).toBe(laterVersion);
  expect(readWait()).toMatchObject({ status: 'armed', dueAtMs: later.usageLimit!.resetAtMs });
  // Ordinary turns ask nothing of the daemon once the wait is gone.
  await runner.completeTurn('after-wait', now + 10);
  await expect.poll(readRecovery).toMatchObject({ status: 'cancelled', issueFingerprint: laterFingerprint });
  await expect.poll(() => runner.published.filter(event => event === 'supersede:after-wait')).toHaveLength(2);
  const settledCount = runner.published.length;
  await runner.completeTurn('ordinary', now + 20);
  expect(runner.published).toHaveLength(settledCount);
}, 30_000);

/** Connect the daemon's metadata HTTP write to the real Home wait and queue claim. */
async function openHomeQueue({ h, row }: ProtectedRecoveryHome) {
  const { createLightSqliteHarness } = await import('../../../../server/sources/testkit/lightSqliteHarness');
  const { db } = await import('../../../../server/sources/storage/db');
  const { inTx } = await import('../../../../server/sources/storage/inTx');
  const { publishSessionUsageLimitWaitInTx } = await import('../../../../server/sources/app/session/metadata/sessionUsageLimitWait');
  const { createSessionMachineAccessKeyInTx } = await import('../../../../server/sources/app/accessKeys/sessionMachineAccessKeyMutations');
  const { createPresentUserSessionAccessAuthentication } = await import('../../../../server/sources/app/session/access/sessionAccessAuthentication.testkit');
  const { createSessionPublisherPresence } = await import('../../../../server/sources/app/presence/sessionPublisherPresence');
  const { createFakeSocket } = await import('../../../../server/sources/app/api/testkit/socketHarness');
  const { enqueuePendingMessage, materializeNextPendingMessage, resolveAcceptedPendingDelivery } =
    await import('../../../../server/sources/app/session/pending/pendingMessageService');
  const harness = await createLightSqliteHarness({ tempDirPrefix: 'protected-usage-limit-claim-', initAuth: true,
    env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
  onTestFinished(() => harness.close());
  const account = await db.account.create({ data: { publicKey: 'requester', encryptionMode: 'plain' } });
  const sessionId = h.sessionId;
  await db.session.create({ data: { id: sessionId, accountId: account.id, tag: sessionId, metadata: '{}', encryptionMode: 'plain' } });
  const machine = await db.machine.create({ data: { id: 'machine', accountId: account.id, installationId: 'limit-test-installation',
    metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
    dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
    operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
    operationProtocolCapabilitiesRevision: 1 } });
  const binding = { accountId: account.id, sessionId, machineId: machine.id };
  expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { ...binding, data: 'key' }))).toMatchObject({ ok: true });
  for (const localId of ['message-3', 'message-4']) {
    expect(await enqueuePendingMessage({ actorUserId: account.id, authentication: createPresentUserSessionAccessAuthentication(),
      sessionId, localId, targetMachineId: machine.id, requestedAction: { v: 1, kind: 'enqueue' },
      content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: localId } } } })).toMatchObject({ ok: true });
  }
  const registered = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
    binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
  if (registered.status !== 'registered') throw new Error('Home did not register the test publisher');

  const patchHome = vi.mocked(axios.patch).getMockImplementation()!;
  vi.mocked(axios.patch).mockImplementation(async (url, body, request) => {
    const response = await patchHome(url, body, request);
    const patch = SessionMetadataTuplePatchV1Schema.parse(body);
    if (patch.mode === 'owner' && patch.usageLimitWaitV1) {
      const wait = patch.usageLimitWaitV1;
      await inTx(tx => publishSessionUsageLimitWaitInTx(tx, { sessionId, accountId: account.id, archived: false,
        intentRevision: patch.sharedMetadata.expectedVersion + 1, wait }));
    }
    return response;
  });
  const publisherAuthority = { ...binding, committedFence: registered.committedFence };
  const claim = async () => {
    // The test transport commits the runner's turn to the Session row it serves.
    await db.session.update({ where: { id: sessionId }, data: {
      latestTurnId: row.latestTurnId, latestTurnStatus: row.latestTurnStatus,
      latestTurnStatusObservedAt: row.latestTurnStatusObservedAt == null ? null : BigInt(row.latestTurnStatusObservedAt),
      lastRuntimeIssue: row.lastRuntimeIssue ? JSON.stringify(row.lastRuntimeIssue) : null,
    } });
    return materializeNextPendingMessage({ actorUserId: account.id, sessionId, deliveryState: 'provider', foregroundState: 'ready',
      deliveryTiming: 'after_foreground_ready', publisherAuthority });
  };
  return { claim, accept: (localId: string) => resolveAcceptedPendingDelivery({
    actorUserId: account.id, sessionId, localId, publisherAuthority,
  }) };
}

it.each(['answered', 'stopped', 'refused again'] as const)('keeps a connected-account wait through continuation begin (%s)', async outcome => {
  const home = await createProtectedRecoveryHome(true);
  const { h, row, readRecovery, readWait } = home;
  const queue = outcome === 'answered' ? await openHomeQueue(home) : null;
  h.tracked.hostedSession = hostedSessionFixture();
  const resetAtMs = Date.now() + 60_000;
  const runner = await startProtectedRunner(home);
  const { issue, scheduler, report } = seedAccountLimit(home, resetAtMs);
  row.active = true;
  const sentToSession = recordSentToSession(home);
  await runner.beginTurn(issue.agentTurnId!, issue.occurredAt - 1);
  await runner.refuseTurn(issue);
  const { attemptId } = await report();
  if (!attemptId) throw new Error('Expected the connected-account limit to create an attempt');
  await scheduler.wake({ sessionId: h.sessionId, reason: 'manual', attemptId });
  await expect.poll(readRecovery, { timeout: 5_000 }).toMatchObject({
    status: 'waiting', runtimeAuthRecoveryAttemptId: attemptId, nextCheckAtMs: resetAtMs,
  });

  const cancel = { sessionId: h.sessionId, issueFingerprint: buildUsageLimitIssueFingerprint(issue),
    armedAtMs: readRecovery()!.armedAtMs, runtimeAuthRecoveryAttemptId: attemptId };
  await expect(invokeWaitMachine(home, RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL, cancel))
    .resolves.toMatchObject({ ok: true, status: 'cancelled' });
  const rearmed = await invokeWaitMachine(home, RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE, {
    sessionId: h.sessionId, issueFingerprint: buildUsageLimitIssueFingerprint(issue), resumePromptMode: 'standard',
  });
  expect(rearmed).toMatchObject({ ok: true, status: 'waiting' });
  const rearmedAttempt = readRecovery();
  expect(rearmedAttempt?.runtimeAuthRecoveryAttemptId).toBeTruthy();
  expect(rearmedAttempt?.runtimeAuthRecoveryAttemptId).toBe(attemptId);

  vi.spyOn(Date, 'now').mockReturnValue(resetAtMs);
  await scheduler.wake({ sessionId: h.sessionId, reason: 'timer', attemptId: rearmedAttempt!.runtimeAuthRecoveryAttemptId! });
  const readAttempt = () => scheduler.readForSession(h.sessionId).find(intent => intent.attemptId === attemptId);
  expect(readAttempt()).toMatchObject({ status: 'resumed_awaiting_proof' });
  expect(sentToSession).toHaveLength(1);

  const continuation = sentToSession[0]!;
  await runner.beginTurn(continuation, resetAtMs + 1);
  await expect.poll(() => runner.published).toContain(`supersede:${continuation}`);
  expect(readAttempt()).toMatchObject({ status: 'resumed_awaiting_proof' });
  expect(readWait()).toMatchObject({ status: 'armed' });
  if (queue) await expect(queue.claim()).resolves.toMatchObject({
    ok: true, didMaterialize: false, deferredReason: 'waiting_for_quota_reset',
  });

  if (outcome === 'refused again') {
    const attemptCount = readAttempt()!.attemptCount;
    await runner.refuseTurn({ ...issue, agentTurnId: continuation, occurredAt: resetAtMs + 2,
      usageLimit: { ...issue.usageLimit!, resetAtMs: null } });
    await scheduler.settleResultByKey({ sessionId: h.sessionId, serviceId: issue.usageLimit!.connectedService!.serviceId,
      profileId: 'work', groupId: null, expectedAttemptId: attemptId, classificationFailureKind: 'usage_limit',
      classificationResetsAtMs: null, result: { status: 'not_group_selection' } });
    expect(readAttempt()).toMatchObject({ status: 'waiting', attemptCount: attemptCount + 1 });
    expect(readWait()).toMatchObject({ status: 'armed' });
    expect(sentToSession).toHaveLength(1);
    return;
  }

  if (outcome === 'stopped') await runner.stopTurn(continuation, resetAtMs + 2);
  else await runner.answerTurn(continuation, resetAtMs + 2);
  if (queue) {
    await expect.poll(queue.claim, { timeout: 5_000 }).toMatchObject({
      ok: true, didMaterialize: true, message: { localId: 'message-3', providerAction: 'send' },
    });
    await expect(queue.accept('message-3')).resolves.toMatchObject({ ok: true, didResolve: true });
  }
  await expect.poll(readWait, { timeout: 5_000 }).toMatchObject({ status: 'cleared', dueAtMs: null });
  expect(readAttempt()).toMatchObject({
    status: outcome === 'answered' ? 'recovered' : 'cancelled',
    terminalReason: 'usage_limit_recovery_superseded',
  });
  if (outcome === 'stopped') return;

  const thirdRefusal: SessionRuntimeIssueV1 = { ...issue, agentTurnId: 'message-3', occurredAt: resetAtMs + 4,
    usageLimit: { ...issue.usageLimit!, resetAtMs: resetAtMs + 60_000 } };
  vi.mocked(Date.now).mockReturnValue(resetAtMs + 3);
  await runner.beginTurn('message-3', resetAtMs + 3);
  vi.mocked(Date.now).mockReturnValue(thirdRefusal.occurredAt);
  await runner.refuseTurn(thirdRefusal);
  const next = await report('message-3-limit', thirdRefusal);
  expect(next).toMatchObject({ status: 'scheduled', attemptId: expect.any(String) });
  expect(next.attemptId).not.toBe(attemptId);
  // Follow the daemon's in-band failure intake: settle the failure before
  // publishing the new wait to Home and releasing the running Session.
  const waiting = await scheduler.settleResultByKey({ sessionId: h.sessionId, serviceId: issue.usageLimit!.connectedService!.serviceId,
    profileId: 'work', groupId: null, expectedAttemptId: next.attemptId, classificationFailureKind: 'usage_limit',
    classificationResetsAtMs: thirdRefusal.usageLimit!.resetAtMs, result: { status: 'not_group_selection' } });
  if (waiting?.status !== 'waiting') throw new Error('The second refusal did not schedule its own wait');
  await (boundary.control as Parameters<typeof startDaemonControlServer>[0]).commitRuntimeAuthUsageLimitWait!(waiting);
  await expect.poll(readWait, { timeout: 5_000 }).toMatchObject({ status: 'armed', dueAtMs: thirdRefusal.usageLimit!.resetAtMs });
  expect(sentToSession).toEqual([continuation]);
  if (queue) await expect(queue.claim()).resolves.toMatchObject({
    ok: true, didMaterialize: false, deferredReason: 'waiting_for_quota_reset',
  });
}, 60_000);

it('ends a wait that was turned on while the protected Session was stopped once Send now runs', async () => {
  const home = await createProtectedRecoveryHome();
  const { h, row, writes, readRecovery, readWait, token } = home;
  const now = Date.now();
  const issue = makeUsageLimitIssue(now, 'quota-turn');
  Object.assign(row, { active: false, latestTurnStatus: 'failed', latestTurnId: issue.agentTurnId,
    latestTurnStatusObservedAt: issue.occurredAt, lastRuntimeIssue: issue });
  const invoke = createSignedControls(home, issue.agentTurnId!);
  const fingerprint = buildUsageLimitIssueFingerprint(issue);
  await expect(invoke(waitResumeEnable, { sessionId: h.sessionId, issueFingerprint: fingerprint, resumePromptMode: 'off' }))
    .resolves.toMatchObject({ ok: true, status: 'waiting' });
  await expect.poll(readRecovery).toMatchObject({ status: 'waiting', issueFingerprint: fingerprint });
  expect(readWait()).toMatchObject({ status: 'armed', dueAtMs: issue.usageLimit!.resetAtMs });

  row.active = true;
  const runner = await startProtectedRunner(home);
  await runner.completeTurn('send-now', Date.now() + 1);
  await expect.poll(readRecovery, { message: 'Send now ended the wait' })
    .toMatchObject({ status: 'cancelled', issueFingerprint: fingerprint, nextCheckAtMs: null });
  expect(readWait()).toMatchObject({ status: 'cleared', dueAtMs: null });
  expect(new Set(writes)).toEqual(new Set([`Bearer ${token}`]));
}, 30_000);

it("ends a protected Session's wait with its own Account when it is stopped on another person's computer", async () => {
  const home = await createProtectedRecoveryHome();
  const { h, row, reads, readRecovery, readWait, seedLinkedWaitOnPredecessor } = home;
  const now = Date.now();
  seedLinkedWaitOnPredecessor({ v: 1, status: 'waiting', resumePromptMode: 'standard', issueFingerprint: 'usage-limit:stop',
    armedAtMs: now, resetAtMs: now + 60_000, nextCheckAtMs: now + 60_000, attemptCount: 0, maxAttempts: 0,
    lastProbeError: null, selectedAuth: { kind: 'native' } });
  row.machineId = 'machine';
  // The operating system's signal is the boundary; this process stands in for the runner.
  vi.spyOn(process, 'kill').mockReturnValue(true);
  void h.daemon.stopSession(h.sessionId).catch(() => undefined);
  await expect.poll(readRecovery).toMatchObject({ status: 'cancelled', nextCheckAtMs: null });
  expect(readWait()).toMatchObject({ status: 'cleared', dueAtMs: null });
  expect(reads.includes(`Bearer ${custodianToken}`)).toBe(false);
}, 30_000);

it("clears the protected wait only after foreground Stop settles, even without a scheduler attempt", async () => {
  const home = await createProtectedRecoveryHome();
  const { h, row, reads, token, readRecovery, readWait, seedLinkedWaitOnPredecessor } = home;
  const now = Date.now();
  seedLinkedWaitOnPredecessor({ v: 1, status: 'waiting', resumePromptMode: 'standard', issueFingerprint: 'usage-limit:stop',
    armedAtMs: now, resetAtMs: now + 60_000, nextCheckAtMs: now + 60_000, attemptCount: 0, maxAttempts: 0,
    lastProbeError: null, selectedAuth: { kind: 'native' } });
  row.machineId = 'machine';
  row.active = true;
  expect(readWait()).toMatchObject({ status: 'armed', dueAtMs: now + 60_000 });
  const notify = (boundary.control as Parameters<typeof startDaemonControlServer>[0]).handleConnectedServiceTurnLifecycle!;
  await expect(notify({ sessionId: h.sessionId, event: 'foreground_stop_requested' }))
    .resolves.toMatchObject({ status: 'foreground_stop_recorded' });
  expect(readWait()).toMatchObject({ status: 'armed', dueAtMs: now + 60_000 });
  await notify({ sessionId: h.sessionId, event: 'foreground_stop_settled', stopRequestedAtMs: now - 1 });
  expect(readWait()).toMatchObject({ status: 'armed', dueAtMs: now + 60_000 });
  await expect(notify({ sessionId: h.sessionId, event: 'foreground_stop_settled', stopRequestedAtMs: now }))
    .resolves.toMatchObject({ status: 'foreground_stop_recorded' });
  await expect.poll(readWait, { timeout: 5_000 }).toMatchObject({ status: 'cleared', dueAtMs: null });
  expect(readRecovery()).toMatchObject({ status: 'cancelled', nextCheckAtMs: null });
  expect(reads).toContain(`Bearer ${token}`);
  expect(reads).not.toContain(`Bearer ${custodianToken}`);
}, 30_000);

it('keeps a wait when the computer itself stops the Session', async () => {
  const home = await createProtectedRecoveryHome();
  const { h, writes, readRecovery, readWait, seedLinkedWaitOnPredecessor, row } = home;
  const now = Date.now();
  seedLinkedWaitOnPredecessor({ v: 1, status: 'waiting', resumePromptMode: 'standard', issueFingerprint: 'usage-limit:idle',
    armedAtMs: now, resetAtMs: now + 60_000, nextCheckAtMs: now + 60_000, attemptCount: 0, maxAttempts: 0,
    lastProbeError: null, selectedAuth: { kind: 'native' } });
  row.machineId = 'machine';
  // The operating system's signal is the boundary; this process stands in for the runner.
  vi.spyOn(process, 'kill').mockReturnValue(true);
  const stop = createGuardSessionRunnerStop({ stopSession: h.daemon.stopSession, withAccess: async () => undefined as never });
  await stop(h.sessionId, h.tracked, h.signal);
  expect(h.tracked.stopRequestedAtMs).toBeTypeOf('number');
  expect(readRecovery()).toMatchObject({ status: 'waiting', nextCheckAtMs: now + 60_000 });
  expect(readWait()).toMatchObject({ status: 'armed', dueAtMs: now + 60_000 });
  expect(writes).toEqual([]);
}, 30_000);

it("turns a running protected Session's wait on and off through its daemon, refuses a stranger, and ends a wait whose recovery is lost", async () => {
  const home = await createProtectedRecoveryHome();
  const { h, row, reads, writes, registration, readRecovery, readWait, token, seedLinkedWaitOnPredecessor } = home;
  const issue = makeUsageLimitIssue(Date.now(), 'agent-quota-turn');
  row.latestTurnStatus = 'failed';
  row.latestTurnId = issue.agentTurnId;
  row.latestTurnStatusObservedAt = issue.occurredAt;
  row.lastRuntimeIssue = issue;
  const invoke = createSignedControls(home, issue.agentTurnId!);
  const fingerprint = buildUsageLimitIssueFingerprint(issue);
  const enableInput = { sessionId: h.sessionId, issueFingerprint: fingerprint, resumePromptMode: 'off' };
  expect(await invoke(waitResumeEnable, enableInput)).toEqual(expect.objectContaining({ ok: true, status: 'waiting' }));
  await expect.poll(() => writes).toEqual([`Bearer ${token}`]);
  await expect(invoke(waitResumeEnable, enableInput, true)).resolves.toMatchObject({ ok: false, errorCode: 'session_not_found' });
  expect(writes).toEqual([`Bearer ${token}`]);
  const recovery = await vi.waitFor(() => {
    const candidate = readRecovery();
    expect(candidate).toMatchObject({ status: 'waiting', issueFingerprint: fingerprint });
    return candidate!;
  });
  expect(readWait()).toMatchObject({ status: 'armed', dueAtMs: issue.usageLimit!.resetAtMs });
  const cancelInput = { sessionId: h.sessionId, issueFingerprint: fingerprint, armedAtMs: recovery.armedAtMs };
  const before = writes.length;
  await expect(invoke(waitResumeCancel, cancelInput, true)).resolves.toMatchObject({ ok: false, errorCode: 'session_not_found' });
  expect(writes).toHaveLength(before);
  await expect(invoke(waitResumeCancel, cancelInput)).resolves.toMatchObject({ ok: true, status: 'cancelled' });
  await expect.poll(readRecovery).toMatchObject({ status: 'cancelled', issueFingerprint: fingerprint, armedAtMs: recovery.armedAtMs });
  expect(readWait()).toMatchObject({ status: 'armed', dueAtMs: null });
  expect(reads.includes(`Bearer ${custodianToken}`)).toBe(false);
  expect(reads.includes(`Bearer ${outsiderToken}`), 'Outsider reaches Home only as their own Account').toBe(true);
  expect(writes).toEqual([`Bearer ${token}`, `Bearer ${token}`]);

  const linked = { ...recovery, runtimeAuthRecoveryAttemptId: 'lost-requester-attempt' };
  seedLinkedWaitOnPredecessor(linked);
  h.daemon.activateRuntimeAuthRecoveryAfterStatePublication();
  await registration.restoreSessionAccountUsageLimitRecovery(h.sessionId);
  await expect.poll(readRecovery, { message: 'requester wait restored through predecessor locality' })
    .toMatchObject({ status: 'cancelled', runtimeAuthRecoveryAttemptId: linked.runtimeAuthRecoveryAttemptId });
  expect(readWait()).toMatchObject({ status: 'cleared', dueAtMs: null });
  expect(writes).toEqual([`Bearer ${token}`, `Bearer ${token}`, `Bearer ${token}`]);
}, 30_000);

/** A stopped Session whose last turn met the limit of one of its Account's connected accounts. */
function seedAccountLimit(home: ProtectedRecoveryHome, resetAtMs: number | null) {
  const { h, row, material, storeMetadata } = home;
  const now = Date.now();
  const serviceId = 'happier.agent.codex/openai-codex';
  storeMetadata({ connectedServices: { v: 2, bindingsByServiceId: { [serviceId]: { source: 'connected', selection: 'profile', profileId: 'work' } } } });
  const issue = makeUsageLimitIssue(now, 'account-turn');
  issue.usageLimit = { ...issue.usageLimit!, resetAtMs, connectedService: { serviceId, profileId: 'work', groupId: null } };
  Object.assign(row, { active: false, latestTurnStatus: 'failed', latestTurnId: issue.agentTurnId, latestTurnStatusObservedAt: now, lastRuntimeIssue: issue });
  const readHome = vi.mocked(axios.get).getMockImplementation()!;
  const turnInput = createTurnInputFixture({ content: sealSessionMessageContent({ mode: 'e2ee',
    ctx: { encryptionKey: material.dataKey, encryptionVariant: 'dataKey' }, payload: { role: 'user', content: { type: 'text', text: 'Work on it.' } } }) });
  const accountReads: string[] = [];
  vi.mocked(axios.get).mockImplementation(async (url, request) => {
    const turnRead = answerLatestTurnInputsRead(String(url), h.sessionId, row.latestTurnId ?? issue.agentTurnId!, [turnInput]);
    if (turnRead) return turnRead;
    if (String(url).endsWith('/pending')) return { status: 200, data: { pending: [] } };
    if (new URL(String(url)).pathname !== '/v4/connect/qualified/credential') return await readHome(url, request);
    accountReads.push(String(new Headers(request?.headers as Record<string, string>).get('authorization')));
    return { status: 200, data: { ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'work' },
      authenticationModeId: 'oauth', revisionSemantics: 'revisioned', credentialRevision: 'csr_abcdefghijklmnopqrstuv', configurationRevision: null,
      metadata: { scopes: [], providerIdentity: { accountId: 'provider-work' } }, content: home.sealAccountCredential({ token: 'account-token' }) } };
  });
  const scheduler = (boundary.control as Parameters<typeof startDaemonControlServer>[0]).runtimeAuthRecoveryScheduler!;
  const report = async (reportId = 'account-wait', refusal = issue) => await scheduler.beginClassifiedFailure({ reportId, sessionId: h.sessionId, switchesThisTurn: 0, classification: {
    kind: 'usage_limit', limitCategory: 'usage_limit', serviceId, profileId: 'work', groupId: null, resetsAtMs: refusal.usageLimit!.resetAtMs, retryAfterMs: null,
    quotaScope: 'account', providerLimitId: null, action: null, planType: null, rateLimits: null, source: 'structured_provider_error',
    sourceProviderAccountId: 'provider-work', runtimeIssueFingerprint: buildUsageLimitIssueFingerprint(refusal),
  } });
  return { issue, scheduler, report, accountReads };
}

it("keeps an account's wait without a reset time while this computer cannot read the account yet", async () => {
  const home = await createProtectedRecoveryHome();
  const { h, token } = home;
  const { scheduler, report, accountReads } = seedAccountLimit(home, null);
  const sentToSession = recordSentToSession(home);
  await report();
  await scheduler.wake({ sessionId: h.sessionId, reason: 'timer' });
  expect(new Set(accountReads)).toEqual(new Set([`Bearer ${token}`]));
  expect(sentToSession).toEqual([]);
  expect(scheduler.readForSession(h.sessionId)).toEqual([expect.objectContaining({ status: 'waiting' })]);
}, 30_000);

/** What Home receives for the Session: each entry asks the Agent, and so its vendor, once. */
function recordSentToSession({ h }: ProtectedRecoveryHome): string[] {
  const answerPost = vi.mocked(axios.post).getMockImplementation()!;
  const sentToSession: string[] = [];
  vi.mocked(axios.post).mockImplementation(async (url, body, request) => {
    const path = new URL(String(url)).pathname;
    const localId = String((body as { localId?: unknown }).localId);
    if (path === `/v2/sessions/${h.sessionId}/pending`) {
      sentToSession.push(localId);
      return { status: 200, data: { didWrite: true, terminal: false } };
    }
    if (path !== `/v2/sessions/${h.sessionId}/messages`) return await answerPost(url, body, request);
    return { status: 200, data: { didWrite: true, message: { id: localId, seq: 1, localId, createdAt: Date.now() } } };
  });
  return sentToSession;
}

it.each(['running', 'stopped'] as const)("waits for a connected account's reset again when 'wait and resume' is pressed after Cancel in a %s Session", async activity => {
  const home = await createProtectedRecoveryHome(true);
  const { h, readRecovery, readWait } = home;
  const resetAtMs = Date.now() + 60_000;
  const { issue, scheduler, report } = seedAccountLimit(home, resetAtMs);
  const sentToSession = recordSentToSession(home);
  const issueFingerprint = buildUsageLimitIssueFingerprint(issue);
  const { attemptId } = await report();
  const readWaits = () => scheduler.readForSession(h.sessionId);
  await scheduler.wake({ sessionId: h.sessionId, reason: 'manual', attemptId: attemptId! });
  await expect.poll(readRecovery, { timeout: 5_000 }).toMatchObject({ status: 'waiting', runtimeAuthRecoveryAttemptId: attemptId, nextCheckAtMs: resetAtMs });

  home.row.active = activity === 'running';
  const runner = home.row.active ? startOwnWaitRunner(home) : null;
  const cancel = { sessionId: h.sessionId, issueFingerprint, armedAtMs: readRecovery()!.armedAtMs, runtimeAuthRecoveryAttemptId: attemptId };
  // A guest reaches only the running Session, never its computer.
  const press = async (operation: 'ENABLE' | 'CANCEL', request: object) => runner
    ? await runner.rpcHandlerManager.invokeLocal(SESSION_RPC_METHODS[`SESSION_USAGE_LIMIT_WAIT_RESUME_${operation}`], request)
    : await invokeWaitMachine(home, RPC_METHODS[`DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_${operation}`], request);
  await expect(press('CANCEL', cancel)).resolves.toMatchObject({ ok: true, status: 'cancelled' });
  await expect.poll(readRecovery, { timeout: 5_000 }).toMatchObject({ status: 'cancelled' });
  expect(readWaits()).toEqual([expect.objectContaining({ status: 'cancelled' })]);

  const earlier = buildUsageLimitIssueFingerprint({ ...issue, agentTurnId: 'an-earlier-turn', occurredAt: issue.occurredAt - 60_000 });
  await expect(press('ENABLE', { sessionId: h.sessionId, issueFingerprint: earlier, resumePromptMode: 'off' }))
    .resolves.toMatchObject({ ok: false, errorCode: 'session_usage_limit_recovery_control_issue_mismatch' });
  expect(readWaits()).toEqual([expect.objectContaining({ status: 'cancelled' })]);
  const pressWait = async () => await expect(press('ENABLE', { sessionId: h.sessionId, issueFingerprint, resumePromptMode: 'standard' }))
    .resolves.toMatchObject({ ok: true, status: 'waiting' });
  await pressWait();
  await expect.poll(readRecovery, { timeout: 5_000 }).toMatchObject({ status: 'waiting', nextCheckAtMs: resetAtMs });
  expect(readWait()).toMatchObject({ status: 'armed', dueAtMs: resetAtMs });
  expect(readWaits()).toEqual([expect.objectContaining({ status: 'waiting', nextRetryAtMs: resetAtMs })]);
  await pressWait();
  expect(readWaits()).toEqual([expect.objectContaining({ status: 'waiting', nextRetryAtMs: resetAtMs })]);
  expect(sentToSession).toEqual([]);

  vi.spyOn(Date, 'now').mockReturnValue(resetAtMs);
  await scheduler.wake({ sessionId: h.sessionId, reason: 'timer' });
  await scheduler.wake({ sessionId: h.sessionId, reason: 'timer' });
  expect(sentToSession).toHaveLength(1);
  expect(readWaits()).toEqual([expect.objectContaining({ status: 'resumed_awaiting_proof' })]);
}, 30_000);

it.each(['cancelled', 'never started'] as const)("asks once for each press of Resume when an account's credit is used up and its wait was %s", async wait => {
  const home = await createProtectedRecoveryHome(true, accountSettingsParse({ usageLimitRecoverySettingsV1: { v: 1, mode: 'ask' } }));
  const { h, row, readRecovery } = home;
  const { issue, scheduler, report } = seedAccountLimit(home, null);
  Object.assign(issue.usageLimit!, { recoverability: 'manual', recoveryDecision: 'manual_intervention' });
  const sentToSession = recordSentToSession(home);
  row.active = true;
  const press = async (operation: 'ENABLE' | 'CANCEL', request: object) => await startOwnWaitRunner(home).rpcHandlerManager
    .invokeLocal(SESSION_RPC_METHODS[`SESSION_USAGE_LIMIT_WAIT_RESUME_${operation}`], { sessionId: h.sessionId, ...request });
  const resumeWithoutWait = async (attemptId: string, asked: number) => {
    const issueFingerprint = buildUsageLimitIssueFingerprint(issue);
    await scheduler.settleResultByKey({ sessionId: h.sessionId, ...issue.usageLimit!.connectedService as { serviceId: string; profileId: string; groupId: null },
      expectedAttemptId: attemptId, classificationFailureKind: 'usage_limit', classificationResetsAtMs: null,
      result: wait === 'never started' ? { status: 'awaiting_limit_reset' }
        : { status: 'recovery_action_required', action: { kind: 'profile_action_required', reason: 'usage_limit' } } });
    // The running Session reads its wait from Home, so each press starts from what Home has.
    if (wait === 'cancelled') {
      await expect.poll(readRecovery, { timeout: 5_000 }).toMatchObject({
        status: 'waiting', issueFingerprint, runtimeAuthRecoveryAttemptId: attemptId, nextCheckAtMs: null });
      await expect(press('CANCEL', { issueFingerprint, armedAtMs: readRecovery()!.armedAtMs, runtimeAuthRecoveryAttemptId: attemptId }))
        .resolves.toMatchObject({ ok: true, status: 'cancelled' });
    }
    await expect.poll(readRecovery, { timeout: 5_000 }).toMatchObject({ status: 'cancelled', issueFingerprint, runtimeAuthRecoveryAttemptId: attemptId });
    expect(sentToSession).toHaveLength(asked);
    await expect(press('ENABLE', { issueFingerprint, resumePromptMode: 'standard' })).resolves.toMatchObject({ ok: true });
    await scheduler.wake({ sessionId: h.sessionId, reason: 'timer', attemptId });
    expect(sentToSession).toHaveLength(asked + 1);
    expect(scheduler.readForSession(h.sessionId)).toContainEqual(expect.objectContaining({ attemptId, status: 'resumed_awaiting_proof' }));
  };
  await resumeWithoutWait((await report()).attemptId!, 0);

  // The vendor refuses the continued turn too, so the person can press Resume again.
  const now = Date.now() + 1;
  Object.assign(issue, { agentTurnId: 'refused-again-turn', occurredAt: now });
  Object.assign(row, { latestTurnId: issue.agentTurnId, latestTurnStatus: 'failed', latestTurnStatusObservedAt: now });
  await resumeWithoutWait((await report('refused-again')).attemptId!, 1);
}, 30_000);

it.each(['owner', 'guest'] as const)('cancels the connected temporary throttle wait through the running Session as %s', async caller => {
  const home = await createProtectedRecoveryHome(true);
  const { h, row, readRecovery, storeMetadata } = home;
  const serviceId = 'happier.agent.codex/openai-codex';
  const connectedServices = { v: 2 as const, bindingsByServiceId: {
    [serviceId]: { source: 'connected' as const, selection: 'profile' as const, profileId: 'work' },
  } };
  storeMetadata({ connectedServices });
  if (!h.tracked.spawnOptions) throw new Error('Expected the active runner spawn options');
  h.tracked.spawnOptions.connectedServices = connectedServices;
  const issue: SessionRuntimeIssueV1 = { v: 1, scope: 'primary_session', status: 'failed', source: 'agent_status_error',
    code: 'provider_temporary_throttle', agentId: 'codex', agentTurnId: 'throttled-turn', occurredAt: Date.now(),
    temporaryThrottle: { v: 1, retryAfterMs: 60_000, recoverability: 'retry' } };
  Object.assign(row, { latestTurnId: issue.agentTurnId, latestTurnStatus: 'failed',
    latestTurnStatusObservedAt: issue.occurredAt, lastRuntimeIssue: issue });
  const control = boundary.control as Parameters<typeof startDaemonControlServer>[0];
  await expect(control.handleConnectedServiceRuntimeAuthFailure!({
    sessionId: h.sessionId, switchesThisTurn: 0, interruptedOriginId: issue.agentTurnId!, resumePromptMode: 'standard',
    classification: { kind: 'temporary_throttle', limitCategory: 'rate_limit', serviceId, profileId: 'work', groupId: null,
      resetsAtMs: null, retryAfterMs: 60_000, quotaScope: 'provider', planType: null, rateLimits: null, source: 'structured_provider_error' },
  })).resolves.toMatchObject({ status: 'temporary_retry_armed' });
  await expect.poll(readRecovery).toMatchObject({ status: 'waiting', issueFingerprint: expect.stringMatching(/^temporary-throttle:/) });
  const { issueFingerprint, armedAtMs } = readRecovery()!;
  const runner = startOwnWaitRunner(home);
  const method = SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL;
  // The Home socket is the boundary here. Its integration suite exercises guest admission.
  const owner = caller === 'owner';
  const access = projectSessionAccessCapabilitiesV1({ owner, grants: owner ? [] : [{ accessLevel: 'edit', canApprovePermissions: false }] });
  expect(resolveSocketRpcSessionWriteAuthorization(`${h.sessionId}:${method}`)?.authority).toBe('submitAgentInput');
  expect(access.submitAgentInput).toBe(true);
  const cancel = owner ? { sessionId: h.sessionId, issueFingerprint, armedAtMs } : { sessionId: h.sessionId };
  if (caller === 'guest') {
    await expect(runner.rpcHandlerManager.invokeLocal(method, { ...cancel, sessionId: 'another-session' }))
      .resolves.toMatchObject({ ok: false });
    expect(runner.relayed).toEqual([]);
  }
  await expect(runner.rpcHandlerManager.invokeLocal(method, cancel)).resolves.toMatchObject({ ok: true, status: 'cancelled' });
  expect(h.daemon.readTemporaryThrottleRecovery(h.sessionId)).toMatchObject({ status: 'cancelled' });
  expect(runner.relayed).toEqual([RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL]);
  await expect.poll(readRecovery).toMatchObject({ status: 'cancelled' });
}, 30_000);

it('does not arm a daemon throttle wait for the engine sign-in', async () => {
  const { h, readRecovery } = await createProtectedRecoveryHome(true);
  const control = boundary.control as Parameters<typeof startDaemonControlServer>[0];
  await expect(control.handleConnectedServiceRuntimeAuthFailure!({
    sessionId: h.sessionId, switchesThisTurn: 0, interruptedOriginId: 'native-throttle', resumePromptMode: 'standard',
    classification: { kind: 'temporary_throttle', limitCategory: 'rate_limit', serviceId: 'happier.agent.codex/openai-codex',
      profileId: null, groupId: null, resetsAtMs: null, retryAfterMs: 60_000, quotaScope: 'provider',
      planType: null, rateLimits: null, source: 'structured_provider_error' },
  })).resolves.toMatchObject({ status: 'recovery_superseded', reason: 'source_tuple_unavailable' });
  expect(h.daemon.readTemporaryThrottleRecovery(h.sessionId)).toBeNull();
  expect(readRecovery()).toBeUndefined();
}, 30_000);

it("starts a wait for the provider's own sign-in after an earlier connected wait was cancelled", async () => {
  const home = await createProtectedRecoveryHome(true, accountSettingsParse({ usageLimitRecoverySettingsV1: { v: 1, mode: 'ask' } }));
  const { h, row, storeMetadata } = home;
  const now = Date.now();
  const nativeIssue = makeUsageLimitIssue(now, 'native-turn');
  const earlierIssue = makeUsageLimitIssue(now - 1_000, 'earlier-connected-turn');
  earlierIssue.usageLimit = { ...earlierIssue.usageLimit!, connectedService: {
    serviceId: 'happier.agent.codex/openai-codex', profileId: 'work', groupId: null,
  } };
  const earlierIntent = buildRecoveryIntentFromUsageLimitIssue({ issue: earlierIssue, resumePromptMode: 'standard' })!;
  storeMetadata({ sessionUsageLimitRecoveryV1: {
    ...earlierIntent, status: 'cancelled', nextCheckAtMs: null, runtimeAuthRecoveryAttemptId: 'earlier-connected-attempt',
  } });
  Object.assign(row, { latestTurnId: nativeIssue.agentTurnId, latestTurnStatus: 'failed',
    latestTurnStatusObservedAt: now, lastRuntimeIssue: nativeIssue });
  const runner = startOwnWaitRunner(home);
  const request = { sessionId: h.sessionId, issueFingerprint: buildUsageLimitIssueFingerprint(nativeIssue) };
  await expect(runner.rpcHandlerManager.invokeLocal(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE, request))
    .resolves.toMatchObject({ ok: true, status: 'waiting' });
  expect(runner.getMetadataSnapshot()?.sessionUsageLimitRecoveryV1).toMatchObject({
    issueFingerprint: request.issueFingerprint, status: 'waiting', selectedAuth: { kind: 'native' },
  });
  expect(runner.relayed).toEqual([]);
}, 30_000);
