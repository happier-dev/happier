import { buildVoiceConversationBirthMetadataV1 } from '@happier-dev/protocol/voice/voiceConversationBirthV1';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { EXTERNAL_ACTION_RESOLVED_TARGET_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { decodeExternalActionResolvedTargetV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { HomeSessionDefaultsProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { admitSessionSpawnNewActionInputV2, SessionSpawnNewActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { projectSessionSpawnNewActionResultV1, SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { createSessionListSourceFixture, createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { rememberLastUsedBackendSelection, readLastUsedBackendSelection } from '@/sync/domains/state/newSessionTargetUiState';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import {
  GLOBAL_VOICE_AGENT_STARTUP_INSTRUCTIONS_ID,
  GLOBAL_VOICE_AGENT_STARTUP_INSTRUCTIONS_REVISION,
} from '@happier-dev/agents';
import {
  MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent} from '@happier-dev/protocol/machines/machineStoredContent';
import {
  AgentSessionRealtimeInspectResultV1Schema} from '@happier-dev/protocol/voice/realtime/agentSession';
import {
  PluginProjectionV2Schema} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { SessionCurrentProjectionRecordV1Schema} from '@happier-dev/protocol/sessions/listing/response';
import {
  SessionMetadataTuplePatchV1Schema} from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { SessionSpawnNewInputV2Schema} from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { MachineAccessGrantsListResponseV1Schema} from '@happier-dev/protocol/machines/machineAccessV1';
import { ManagedMachineActionOutputSchemasV1, managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import {
  SessionOrganizationSnapshotResponseSchema} from '@happier-dev/protocol/sessions/organization/snapshot';
import {
  SPAWN_SESSION_ERROR_CODES,
  type SpawnSessionResult,
} from '@happier-dev/protocol/spawnSession';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { createRetainedVoiceAgentActionHttpBoundaries, createRetainedVoiceAgentRpcBoundary } from '@/dev/testkit/harness/voiceAgentRpcBoundary';
import { buildDeferredDaemonProjectionSections, DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { SessionCreationCorrespondenceV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { ConnectedAccountCatalogRowReadResponseV1Schema, type ConnectedPurposeCatalogV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { SessionResumeRequestV1Schema } from '@happier-dev/protocol/sessions/control/sessionResumeRequestV1';
import { SessionCreationTargetPreparationRequestV1Schema, SessionCreationTargetPreparationResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionRunnerRuntimeStatusFixture } from '@/dev/testkit/fixtures/sessionRunnerRuntimeFixtures';
import { createSessionProviderBindingFingerprintV1, SessionProviderBindingMetadataV1Schema } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import {
  createAccountEncryptionCurrentnessFixtureForCredentials,
  createPlainAccountEncryptionCurrentnessFixture,
} from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { encodeBase64 } from '@/encryption/base64';
import { encodeAccountStoredJsonContent } from '@/sync/encryption/accountStoredJsonContent';
import { decodeBase64StoredJsonContentEnvelope } from '@/sync/encryption/base64StoredJsonContent';
import { VOICE_TRANSCRIPT_MEMORY_KV_KEY } from '@happier-dev/protocol/account/accountJsonKv';
import { TeamCredentialProviderModelSelectionV1Schema } from '@happier-dev/protocol/teams';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { clearDaemonMergedProjectionCacheForTests } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { forgetDaemonProjectionSectionStore } from '@/sync/ops/machineProjectionSectionStore';
import { resolveBundledAgentIdFromContributionIdentity } from '@/agents/catalog/catalog';
import { useVoiceTargetStore } from '@/voice/runtime/voiceTargetStore';
import { storage } from '@/sync/domains/state/storage';
import { publishMachineActivity } from '@/sync/domains/machines/machineActivity';
import { settingsParse } from '@/sync/domains/settings/settings';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { StorageState } from '@/sync/store/types';

vi.mock('socket.io-client', async importOriginal =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

type MachineContributionRegistryProjectionDescribeFn =
  typeof import('@/sync/ops/machineContributionRegistryProjection').machineContributionRegistryProjectionDescribe;
type WireSpawnFixtureInput = Omit<ReturnType<typeof SessionSpawnNewInputV2Schema.parse>, 'directory'> & {
  directory: string; machineId: string; serverId: string;
  backendTarget: { kind: 'backend'; backendId: string }; userAttemptId: string | undefined;
};
type HiddenSessionSpawnFixture = (
  input: WireSpawnFixtureInput,
  marker: NonNullable<ReturnType<typeof SessionSpawnNewInputV2Schema.parse>['agentSessionStartupInstructionsV1']>,
) => Promise<SpawnSessionResult>;
// Mutable external fixtures cover retained/malformed rows; actual wire schemas and readers remain real.
type TestState = {
  authoringMemory?: { recentMachinePaths: { machineId: string; path: string }[] };
  settingsScope?: { serverId: string; accountId: string } | null;
  settings: any;
  machines: Record<string, any>;
  sessions: Record<string, any>;
  sessionListRowsByServerId?: Record<string, Record<string, any>>;
  ordinarySessionListMembershipByServerId?: Record<string, string[]>;
  sessionListIndexByServerId?: StorageState['sessionListIndexByServerId'];
  concurrentSessionListCacheByServerId?: Record<string, any>;
};
let state: TestState;
let homeId = '';
let runActionBoundaries: Awaited<ReturnType<typeof createRetainedVoiceAgentActionHttpBoundaries>> = [];
const transcriptMemory = createAccountKvHttpFixture();
let accountEncryption: Awaited<ReturnType<typeof createEncryptionFromAuthCredentials>> | null = null;
let accountCurrentness = createPlainAccountEncryptionCurrentnessFixture();
const spawnHttpBoundaries = new Map<string, Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>>>();
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
const sessionRecords = new Map<string, ReturnType<typeof sessionWireRecord>>();
const projectionResponse = vi.fn<MachineContributionRegistryProjectionDescribeFn>();
let deferredProjection: ReturnType<typeof buildDeferredDaemonProjectionSections> | null = null;
const projectionSectionReads: string[] = [];
const spawnResponse = vi.fn();
const trustedSpawnResponse = vi.fn<HiddenSessionSpawnFixture>();
const spawnRequests = vi.fn();
const listResponse = vi.fn();
let sessionListWireOverride: Readonly<{ sessions: readonly unknown[]; hasNext?: boolean; nextCursor?: string | null }> | null = null;
const metadataPatchResponse = vi.fn<(sessionId: string) => Promise<void>>();
const metadataPatchStatuses: number[] = [];
let runnerInitWritesBeforePatch = 0;
let omitCommittedVoiceBirth = false;
const sessionDetailResponse = vi.fn();
const sessionRpcResponse = vi.fn();
const operationResponse = vi.fn();
const resumeResponse = vi.fn();
const unarchiveResponse = vi.fn<(sessionId: string) => Promise<Response>>();
let runnerObservedAtMs = 2000;
let purposeBindings: ConnectedPurposeCatalogV1 = { v: 1, bindings: [] };
let purposeCatalogUnavailable = false;
let purposeCatalogNetworkDown = false;
let purposeCatalogReads = 0;
const globalVoiceStartupInstructionsMarker = Object.freeze({
  v: 1 as const,
  id: GLOBAL_VOICE_AGENT_STARTUP_INSTRUCTIONS_ID,
  revision: GLOBAL_VOICE_AGENT_STARTUP_INSTRUCTIONS_REVISION,
});

function sessionCreationCorrespondence(input: Pick<ReturnType<typeof SessionSpawnNewInputV2Schema.parse>,
  'agentTarget' | 'executionTarget' | 'directory' | 'creationKey'> &
  Partial<ReturnType<typeof SessionSpawnNewInputV2Schema.parse>>) {
  return SessionCreationCorrespondenceV1Schema.parse({
    v: 1,
    sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'voice-test-daemon',
      creationKey: input.creationKey ?? 'direct-session' }),
    recipe: {
      execution: { machineId: input.executionTarget.machineId, directory: input.directory },
      organization: { folderId: null, tagIds: [] }, agentTarget: input.agentTarget,
      modelSelection: input.modelSelection ?? null, profileId: null, requestedPermissionMode: input.permissionMode ?? null, agentModeId: null,
      configuration: null, connectedServices: input.connectedServices ?? null, capabilitySelection: null,
      transcriptStorage: input.transcriptStorage ?? 'persisted', terminal: null,
      agentSessionStartupInstructionsMarkerV1: input.agentSessionStartupInstructionsV1
        ? { v: 1, id: input.agentSessionStartupInstructionsV1.id, revision: input.agentSessionStartupInstructionsV1.revision }
        : null,
      ...(input.initialVoiceConversation ? { initialVoiceConversation: input.initialVoiceConversation } : {}),
      checkout: null,
    },
  });
}

// Voice's real creator always records its admitted permission; retained fixtures need that same proof.
const voiceFixtureMetadataDefaults = { path: '/voice', host: 'voice.test', flavor: 'codex', permissionMode: 'read-only' } as const;

function sessionWireRecord(session: ReturnType<typeof createSessionFixture>) {
  const metadata = session.metadata ? { ...voiceFixtureMetadataDefaults, ...session.metadata,
    ...(session.permissionMode ? { permissionMode: session.permissionMode } : {}) } : null;
  const owner = session.metadataLayoutVersion === 1 ? createSessionOwnerMetadataV1({ metadata }) : null;
  if (owner && !owner.ok) throw new Error('Invalid split Session fixture owner metadata');
  return SessionCurrentProjectionRecordV1Schema.parse({
    id: session.id, seq: session.seq ?? 1, createdAt: session.createdAt ?? 1,
    updatedAt: session.updatedAt, active: session.active,
    activeAt: session.presence === 'online' ? Date.now() : session.activeAt ?? 1,
    archivedAt: session.archivedAt ?? null, encryptionMode: 'plain', metadataLayoutVersion: session.metadataLayoutVersion ?? 0,
    metadata: JSON.stringify(owner?.ok ? projectSessionSharedMetadataV1({ metadata }) : metadata),
    ...(owner?.ok ? { ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata) } : {}),
    metadataVersion: session.metadataVersion ?? 1,
    effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }], capabilities: createSessionFixture().access!.capabilities },
    responsibleAccountId: null, responsibleAccount: null, share: null,
    agentState: null, agentStateVersion: session.agentStateVersion ?? 0,
    pendingCount: 0, pendingVersion: 0, dataEncryptionKey: null,
  });
}
function commitFixtureSession(id: string) {
  if (sessionRecords.has(id)) return sessionRecords.get(id);
  const raw = state.sessions[id];
  const row = state.sessionListRowsByServerId?.[homeId]?.[id];
  const session = raw?.metadata ? raw : row?.metadata ? row : raw ?? row;
  if (!session) return undefined;
  const record = sessionWireRecord(createSessionFixture({ ...session, id, serverId: homeId }));
  sessionRecords.set(id, record);
  return record;
}
async function spawnHttpBoundary(machineId: string) {
  let boundary = spawnHttpBoundaries.get(machineId);
  if (!boundary) {
    boundary = await createExternalActionAccountHttpBoundary({
      serverUrl: 'https://voice-conversation.example.test', serverIdentityId: connection.home.serverIdentityId ?? 'srv_voice_conversation',
      accountId: 'account-1', machineId, installationId: 'test-installation', tokenEpoch: 0, actionId: 'session.spawn_new',
      execute: async input => projectSessionSpawnNewActionResultV1(SessionSpawnNewResultV1Schema.parse(
        await dispatchMachineRpc({ machineId, serverId: homeId, method: RPC_METHODS.SESSION_SPAWN_NEW,
          payload: admitSessionSpawnNewActionInputV2(SessionSpawnNewActionInputV2Schema.parse(input)) }))),
    });
    spawnHttpBoundaries.set(machineId, boundary);
  }
  return boundary;
}
// Real Sync owns tuple parsing, retries and projection application; only Home HTTP is synthetic.
async function respondToServerRequest(input: RequestInfo | URL, init?: RequestInit): Promise<Response | null> {
  const path = new URL(String(input)).pathname;
  if (path === '/v2/sessions/read-batch') return null;
  if (path.startsWith('/v1/actions/session.spawn_new')) {
    const body = JSON.parse(String(init?.body));
    const signedTarget = new Headers(init?.headers).get(EXTERNAL_ACTION_RESOLVED_TARGET_HEADER);
    const target = signedTarget ? decodeExternalActionResolvedTargetV1(signedTarget) : body.target;
    const machineId = body.machineId ?? (target?.kind === 'machine' ? target.machineId : undefined);
    const boundary = await spawnHttpBoundary(machineId);
    return boundary.handle(new URL(String(input)), init);
  }
  if (path.startsWith('/v1/actions/execution.run.')) {
    for (const boundary of runActionBoundaries) {
      const reply = await boundary.handle(new URL(String(input)), init);
      if (reply) return reply;
    }
  }
  if (path.startsWith('/v1/kv')) {
    const reply = await transcriptMemory.handleFetch(input, init);
    if (reply) return reply;
  }
  const json = (body: unknown) => Response.json(body);
  if (path === managedMachineActionEndpointPathV1('machines.managed.list')) {
    return json(ManagedMachineActionOutputSchemasV1['machines.managed.list'].parse({ machines: [] }));
  }
  if (path === '/health') return json({});
  if (path === '/v1/features' || path === '/v1/features/authenticated') {
    return json(FeaturesResponseSchema.parse({ features: { voice: { enabled: true } }, capabilities: {} }));
  }
  if (path === '/v2/cursor') return json({ cursor: 0, changesFloor: 0 });
  if (path === '/v2/changes') return json({ changes: [], nextCursor: 0 });
  if (path === '/v1/account/encryption') return json({ mode: accountCurrentness.mode, updatedAt: accountCurrentness.updatedAt });
  if (path === '/v1/account/profile') return json(AccountProfileSchema.parse({ id: 'account-1' }));
  if (path === '/v1/home/governance/get' && init?.method === 'POST') {
    return json(HomeSessionDefaultsProjectionV1Schema.parse({ homeDefaults: null }));
  }
  if (path === '/v2/account/settings') return json({ content: accountEncryption
    ? { t: 'encrypted', c: await accountEncryption.encryptRaw(state.settings) }
    : { t: 'plain', v: state.settings }, version: 1 });
  if (path === '/v1/account/encryption/currentness') return json(accountCurrentness);
  if (path === '/v1/account/entity-rows/connected-accounts/purposes') {
    purposeCatalogReads += 1;
    if (purposeCatalogNetworkDown) throw new TypeError('Failed to fetch');
    return purposeCatalogUnavailable ? new Response('{}', { status: 503 })
      : json(ConnectedAccountCatalogRowReadResponseV1Schema.parse({ status: 'present', revision: 1,
        content: { t: 'plain', v: { key: 'purposes', value: purposeBindings } } }));
  }
  if (path === ACP_CATALOG_ROWS_ROUTE_V1) return json({ status: 'present', revision: 1,
    content: { t: 'plain', v: { v: 1, definitions: [] } } });
  if (path === '/v1/account/authoring-memory') return json({ rows: [{ key: 'recentMachinePaths', revision: 1,
    content: { t: 'plain', v: state.authoringMemory?.recentMachinePaths ?? [] } }] });
  if (path.startsWith('/v1/account/authoring-memory/')) return json({ status: 'present', revision: 1,
    content: { t: 'plain', v: path.endsWith('/recentMachinePaths') ? state.authoringMemory?.recentMachinePaths ?? [] : null } });
  if (path === '/v1/account/project-rows/list') return json({ status: 'listed', rows: [], coverage: 'complete' });
  if (path === '/v1/artifacts') return json([]);
  if (path === '/v2/session-organization') {
    return json(SessionOrganizationSnapshotResponseSchema.parse({
    snapshot: { schemaVersion: 1, version: 0, pins: [], folders: [], folderAssignments: [],
      tags: [], tagAssignments: [], orderEntries: [], labels: [] },
    }));
  }
  const machineAccess = /^\/v1\/machines\/([^/]+)\/access$/.exec(path);
  if (machineAccess) {
    const custodian = { accountId: 'account-1', displayName: 'Voice Account' };
    const access = { custodian, role: 'manage', resourceMode: accountCurrentness.mode, accessState: 'ready' };
    return json(MachineAccessGrantsListResponseV1Schema.parse({ machineId: decodeURIComponent(machineAccess[1]),
      custodian, access, canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [] }));
  }
  if (/^\/v1\/sessions\/[^/]+\/messages$/.test(path)) return json({ messages: [], hasMore: false });
  if (path === '/v2/sessions/metadata-upgrades') return json({ sessionIds: [] });
  const unarchive = /^\/v2\/sessions\/([^/]+)\/unarchive$/.exec(path);
  if (unarchive && init?.method === 'POST') return await unarchiveResponse(decodeURIComponent(unarchive[1]));
  if (path === '/v2/sessions' || path === '/v2/sessions/active' || path === '/v1/sessions') {
    if (path !== '/v2/sessions/active') {
      const response = await listResponse();
      if (response instanceof Response) return response;
      if (sessionListWireOverride) return json(sessionListWireOverride);
    }
    for (const id of Object.keys(state.sessions)) commitFixtureSession(id);
    for (const id of Object.keys(state.sessionListRowsByServerId?.[homeId] ?? {})) commitFixtureSession(id);
    const sessions = [...sessionRecords.values()].map(record => {
      const row = state.sessionListRowsByServerId?.[homeId]?.[record.id];
      return record.metadataLayoutVersion === 0 && row
        ? sessionWireRecord(createSessionFixture({ ...row, id: record.id, serverId: homeId }))
        : record;
    });
    return json(createSessionListSourceFixture({ sessions, hasNext: false, nextCursor: null }));
  }
  const detail = /^\/v2\/sessions\/([^/]+)$/.exec(path);
  if (detail) {
    const id = decodeURIComponent(detail[1]);
    if (init?.method !== 'PATCH') {
      const response = await sessionDetailResponse(id, { serverId: homeId });
      if (response instanceof Response) return response;
    }
    let current = commitFixtureSession(id);
    if (current?.metadataLayoutVersion === 0 && current.metadata === JSON.stringify(null) && state.sessions[id]?.metadata) {
      current = sessionWireRecord(createSessionFixture({ ...state.sessions[id], id, serverId: homeId }));
      sessionRecords.set(id, current);
    }
    if (!current) return new Response('{}', { status: 404 });
    if (init?.method === 'PATCH') {
      const patch = SessionMetadataTuplePatchV1Schema.parse(JSON.parse(String(init.body)));
      if (patch.mode !== 'owner_migration' && patch.mode !== 'owner') throw new Error('Expected owner tuple mutation');
      const expectedVersion = patch.mode === 'owner_migration'
        ? patch.source.metadata.version : patch.sharedMetadata.expectedVersion;
      if (runnerInitWritesBeforePatch > 0) {
        runnerInitWritesBeforePatch -= 1;
        // A runner publication wins the shared tuple after the browser read.
        current = { ...current, metadataVersion: current.metadataVersion + 1 };
        sessionRecords.set(id, current);
      }
      if (expectedVersion !== current.metadataVersion) {
        metadataPatchStatuses.push(409);
        return Response.json({ code: 'session_metadata_version_conflict', metadataLayoutVersion: 1,
          sharedMetadata: { version: current.metadataVersion }, agentState: { version: current.agentStateVersion } }, { status: 409 });
      }
      await metadataPatchResponse(id);
      const target = patch.mode === 'owner_migration' ? patch.target : patch;
      const committed = SessionCurrentProjectionRecordV1Schema.parse({
        ...current, metadataLayoutVersion: 1, metadata: target.sharedMetadata.ciphertext,
        displayProjectionV1: target.displayProjectionV1 ?? undefined,
        metadataVersion: current.metadataVersion + 1, ownerMetadata: target.ownerMetadata,
        agentState: target.agentState.ciphertext, agentStateVersion: (current.agentStateVersion ?? 0) + 1,
      });
      sessionRecords.set(id, committed);
      metadataPatchStatuses.push(200);
      return json({ success: true, metadataLayoutVersion: 1,
        sharedMetadata: { version: committed.metadataVersion }, agentState: { version: committed.agentStateVersion } });
    }
    return json({ session: current });
  }
  const machineDetail = /^\/v1\/machines\/([^/]+)$/.exec(path);
  if (path === '/v1/machines' || path === '/v1/machines/read-batch' || machineDetail) {
    const defaults = createMachineFixture().metadata!;
    const boundaries = new Map(await Promise.all(Object.keys(state.machines).map(async id => [id, await spawnHttpBoundary(id)] as const)));
    const machines = await Promise.all(Object.values(state.machines).map(async machine => {
      const row = createPlainMachineRowFixture({ id: machine.id, accountId: 'account-1' });
      const metadata = machine.metadata ? { host: defaults.host, platform: defaults.platform,
        happyCliVersion: defaults.happyCliVersion, homeDir: '', happyHomeDir: '', ...machine.metadata } : null;
      const encryption = accountEncryption;
      const key = new Uint8Array(32).fill(11);
      if (encryption && !encryption.getMachineEncryption(machine.id)) {
        await encryption.initializeMachines(new Map([[machine.id, key]]));
      }
      return {
        ...row,
        ...machine, seq: machine.seq ?? 1, createdAt: 1, updatedAt: 1, activeAt: machine.activeAt ?? Date.now(),
        metadataVersion: machine.metadataVersion ?? 1, daemonStateVersion: 0,
        // Bootstrap can read before loadConversationSession normalizes the client
        // fixture. Publish the same complete Machine content at both times.
        metadata: !metadata ? null : encryption
          ? await encryption.getMachineEncryption(machine.id)!.encryptMetadata(metadata)
          : encodePlainMachineStoredContent(metadata),
        access: { ...row.access, resourceMode: accountCurrentness.mode },
        daemonState: null,
        dataEncryptionKey: encryption
          ? encodeBase64(await encryption.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'machine' }))
          : MACHINE_PLAIN_DATA_KEY_MARKER,
        installationId: boundaries.get(machine.id)!.machine.installationId,
        installationMlDsa65PublicKey: boundaries.get(machine.id)!.machine.installationMlDsa65PublicKey,
      };
    }));
    if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body,
      id => machines.find(machine => machine.id === id) ?? null);
    return json(machineDetail ? { machine: machines.find(machine => machine.id === decodeURIComponent(machineDetail[1])) } : machines);
  }
  return new Response('{}', { status: 404 });
}
installDisconnectedServerSocketBoundary(socket => {
  configureConnectedServerSocketBoundary(socket);
  // Scoped pool sockets may survive restoreAllMocks; the cold transport owns these for its lifetime.
  socket.timeout = vi.fn<typeof socket.timeout>(() => socket);
  socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (event, payload) => {
    if (event === 'rpc-call') {
      // The real Socket RPC owner encodes the target into the method prefix.
      const request = payload as { method: string; params: unknown };
      const separator = request.method.indexOf(':');
      const targetId = request.method.slice(0, separator);
      const method = request.method.slice(separator + 1);
      const machineEncryption = typeof request.params === 'string' ? accountEncryption?.getMachineEncryption(targetId) : null;
      const decodedParams = machineEncryption && typeof request.params === 'string'
        ? await machineEncryption.decryptRaw(request.params) : request.params;
      const result = method === 'session.agentRealtime.inspect'
        || method === SESSION_RPC_METHODS.EXECUTION_RUN_GET
        || method === SESSION_RPC_METHODS.EXECUTION_RUN_LIST
        || method === SESSION_RPC_METHODS.EXECUTION_RUN_STOP
        ? await sessionRpcResponse({ sessionId: targetId, serverId: homeId,
          method, payload: decodedParams })
        : await dispatchMachineRpc({ machineId: targetId, serverId: homeId, method, payload: decodedParams });
      return { ok: true, result: machineEncryption ? await machineEncryption.encryptRaw(result) : result };
    }
    if (event !== 'update-metadata') throw new Error(`Unexpected socket event: ${event}`);
    return { result: 'success', version: payload.expectedVersion + 1, metadata: payload.metadata };
  });
});
// Synthetic daemon responses sit below the real scoped transport, Action and catalogs.
function fixtureCommittedBirthMetadata(metadata: Record<string, unknown>,
  input: ReturnType<typeof SessionSpawnNewInputV2Schema.parse>, disposition?: 'created' | 'rejoined') {
  const correspondence = sessionCreationCorrespondence(input);
  const committed = { ...metadata, sessionCreationCorrespondenceV1: correspondence,
    ...(!omitCommittedVoiceBirth && disposition !== 'rejoined'
      ? buildVoiceConversationBirthMetadataV1(correspondence.recipe) : {}) };
  const owner = createSessionOwnerMetadataV1({ metadata: committed });
  if (!owner.ok) throw new Error(`Synthetic daemon published invalid owner metadata: ${owner.unsupportedFields.join(',')}`);
  return committed;
}

async function dispatchMachineRpc(request: { method: string; payload: unknown; machineId: string; serverId?: string }) {
    if (request.method === 'actionOperation.get.v2') return await operationResponse(request.payload);
    if (request.method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) {
      // Directory existence is an OS boundary; all Session admission remains real.
      const input = SessionCreationTargetPreparationRequestV1Schema.parse(request.payload);
      if (input.directory.kind !== 'path') throw new Error('Expected a direct Voice carrier directory');
      return SessionCreationTargetPreparationResultV1Schema.parse({
        ok: true, directory: input.directory.path, directoryKind: 'path',
        directoryCreationRequired: false, checkout: null,
      });
    }
    if (request.method === RPC_METHODS.SPAWN_HAPPY_SESSION || request.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE) {
      const input = SessionResumeRequestV1Schema.parse(request.payload);
      return resumeResponse({ ...request, payload: input });
    }
    if (request.method === RPC_METHODS.DAEMON_SESSION_RUNNER_STATUS_V2_GET) {
      const payload = request.payload as { sessionId: string };
      return createSessionRunnerRuntimeStatusFixture({ sessionId: payload.sessionId, machineId: request.machineId, wrapperPid: 122, observedAtMs: runnerObservedAtMs });
    }
    if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
      if (deferredProjection) {
        const payload = request.payload as Readonly<{
          sectionRead?: { digest: string; offset: number; includeDigests?: readonly string[] };
        }>;
        if (!payload.sectionRead) return deferredProjection.manifest;
        if (payload.sectionRead.offset === 0) projectionSectionReads.push(payload.sectionRead.digest, ...payload.sectionRead.includeDigests ?? []);
        return deferredProjection.read(payload.sectionRead.digest, payload.sectionRead.offset,
          payload.sectionRead.includeDigests);
      }
      const response = await projectionResponse(request.machineId, { serverId: request.serverId });
      return response.supported ? { protocolVersion: 1, projection: response.projection } : { error: 'RPC_METHOD_NOT_FOUND', errorCode: 'RPC_METHOD_NOT_FOUND' };
    }
    if (request.method !== RPC_METHODS.SESSION_SPAWN_NEW) throw new Error(`Unexpected machine RPC: ${request.method}`);
    const input = SessionSpawnNewInputV2Schema.parse(request.payload);
    spawnRequests(input);
    // A fixture view of transport fields keeps directory/currentness scenarios concise.
    // Agent identity comes from the real bundled catalog, never an alternate selection decision.
    const identity = input.agentTarget.identity;
    const backendId = resolveBundledAgentIdFromContributionIdentity(identity) ?? buildQualifiedPluginContributionKey(identity);
    const options = {
      ...input, machineId: input.executionTarget.machineId, serverId: input.executionTarget.serverId,
      directory: input.directory.kind === 'path' ? input.directory.path : '/daemon/managed/carrier',
      backendTarget: { kind: 'backend' as const, backendId }, userAttemptId: input.creationKey,
    };
    const spawned = input.agentSessionStartupInstructionsV1
      ? await trustedSpawnResponse(options, input.agentSessionStartupInstructionsV1)
      : await spawnResponse(options);
    if (spawned.type !== 'success') return spawned;
    const created = state.sessions[spawned.sessionId];
    if (created?.metadata) {
      created.metadata = fixtureCommittedBirthMetadata(created.metadata, input, spawned.disposition);
    }
    return { ...spawned, disposition: spawned.disposition ?? 'created', executionTarget: input.executionTarget,
      organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' } };
}
const { installRealActionExecutorModuleLoader } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
const restoreActionExecutorModuleLoader = await installRealActionExecutorModuleLoader();
await loadSyncSingletonForTests();
afterAll(() => restoreActionExecutorModuleLoader());
afterEach(async () => {
  runnerObservedAtMs = 2000;
  operationResponse.mockReset();
  await connection?.dispose();
  vi.restoreAllMocks();
});
async function restoreAccount(account: Partial<Pick<Parameters<typeof restoreServerAccountForTest>[0], 'serverIdentityId' | 'credentials'>> = {}) {
  unarchiveResponse.mockReset();
  unarchiveResponse.mockImplementation(async () => Response.json({ success: true, archivedAt: null }));
  purposeBindings = { v: 1, bindings: [] };
  purposeCatalogUnavailable = false;
  purposeCatalogNetworkDown = false;
  purposeCatalogReads = 0;
  sessionRecords.clear();
  spawnHttpBoundaries.clear();
  runActionBoundaries = [];
  transcriptMemory.reset();
  accountCurrentness = account.credentials
    ? createAccountEncryptionCurrentnessFixtureForCredentials(account.credentials)
    : createPlainAccountEncryptionCurrentnessFixture();
  accountEncryption = accountCurrentness.mode === 'e2ee' && account.credentials
    ? await createEncryptionFromAuthCredentials(account.credentials) : null;
  metadataPatchStatuses.length = 0;
  runnerInitWritesBeforePatch = 0;
  omitCommittedVoiceBirth = false;
  sessionListWireOverride = null;
  connection = await restoreServerAccountForTest({
    serverIdentityId: 'srv_voice_conversation',
    credentials: { token: createAccountTokenForTests('account-1', { currentAccount: true }) },
    ...account,
    serverUrl: 'https://voice-conversation.example.test', accountId: 'account-1',
    credentialScope: 'restored-home', activation: 'switch', request: createSessionReadBatchFetchBoundary(respondToServerRequest),
  });
  homeId = connection.serverId;
  state.settingsScope = { serverId: homeId, accountId: 'account-1' };
  // Finish the real bootstrap census before a case replaces its external
  // Machine rows. A refresh may otherwise join the older bootstrap census.
  const { sync } = await import('@/sync/sync');
  await sync.refreshMachines();
}
async function loadConversationSession() {
  rememberLastUsedBackendSelection(state.settingsScope ?? null, settingsParse(state.settings));
  const normalize = (id: string, session: Parameters<typeof createSessionFixture>[0]) =>
    createSessionFixture({ ...session, id, serverId: homeId,
      metadata: session?.metadata ? { ...voiceFixtureMetadataDefaults, ...session.metadata } : null });
  for (const [id, session] of Object.entries(state.sessions)) state.sessions[id] = normalize(id, session);
  for (const rows of Object.values(state.sessionListRowsByServerId ?? {})) {
    for (const [id, session] of Object.entries(rows)) rows[id] = normalize(id, session);
  }
  for (const machine of Object.values(state.machines)) {
    const defaults = createMachineFixture().metadata!;
    machine.metadata = machine.metadata ? { host: defaults.host, platform: defaults.platform,
      happyCliVersion: defaults.happyCliVersion, homeDir: '', happyHomeDir: '', ...machine.metadata } : null;
    // Tests replace external Machine content after Account bootstrap. Publish
    // its new revision so real selective hydration can observe that replacement.
    machine.metadataVersion = (machine.metadataVersion ?? 1) + 1;
    machine.activeAt = machine.active ? Date.now() : 0;
  }
  const { sync } = await import('@/sync/sync');
  await sync.refreshMachines();
  // Preserve the real hydration owner's content/access projection rather than
  // replacing it with the external fixture's unhydrated Machine inputs.
  storage.setState({ ...structuredClone(state), machines: storage.getState().machines, authoringMemory: {
    ...storage.getState().authoringMemory, ...state.authoringMemory,
  }, settings: settingsParse(state.settings), profileScope: { serverId: homeId, accountId: 'account-1' } });
  return import('./voiceConversationSession');
}
const { createBundledConversationRuntimeHostLease } = await import('@/voice/registry/bundledConversationRuntimeHost');
function enableCodexStartupInstructionsV1(): void {
  clearDaemonMergedProjectionCacheForTests();
  projectionResponse.mockResolvedValue({
    supported: true,
    projection: PluginProjectionV2Schema.parse({
      v: 2,
      generation: 1,
      agentsById: {
        codex: {
          id: 'codex',
          capabilities: {
            sessions: {
              open: ['create', 'resume'],
              delivery: ['newTurn'],
              cancel: true,
              startupInstructions: { versions: [1] },
            },
          },
        },
      },
      familiesById: {},
    }),
  });
}

/**
 * A novel external qualified Agent projected by the target machine, used by the
 * exact-target Voice selection corridors.
 */
function enableExternalVoiceAgentProjection(): void {
  clearDaemonMergedProjectionCacheForTests();
  projectionResponse.mockResolvedValue({
    supported: true,
    projection: PluginProjectionV2Schema.parse({
      v: 2,
      generation: 7,
      agentsById: {
        'acme-voice-agent': {
          id: 'acme-voice-agent',
          identity: {
            pluginId: 'acme.voice',
            localId: 'agent',
          },
          title: 'Acme Voice Agent',
          capabilities: {
            sessions: {
              open: ['create', 'resume'],
              delivery: ['newTurn'],
              cancel: true,
            },
          },
        },
      },
      familiesById: {},
    }),
  });
}

function enableCollidingQualifiedAgentProjection(): void {
  clearDaemonMergedProjectionCacheForTests();
  projectionResponse.mockResolvedValue({
    supported: true,
    projection: PluginProjectionV2Schema.parse({
      v: 2,
      generation: 1,
      agentsById: {
        codex: {
          id: 'codex',
          identity: {
            pluginId: 'happier.agent.codex',
            localId: 'codex',
          },
          isBuiltIn: true,
          capabilities: {
            sessions: {
              open: ['create', 'resume'],
              delivery: ['newTurn'],
              cancel: true,
              startupInstructions: { versions: [1] },
            },
          },
        },
        'acme.agent.codex/codex': {
          id: 'acme.agent.codex/codex',
          identity: {
            pluginId: 'acme.agent.codex',
            localId: 'codex',
          },
          channel: 'plugin',
          isBuiltIn: false,
          capabilities: {
            sessions: {
              open: ['create', 'resume'],
              delivery: ['newTurn'],
              cancel: true,
              startupInstructions: { versions: [1] },
            },
          },
        },
      },
      familiesById: {},
    }),
  });
}

function enableBundledCodexAgentOnlyProjection(): void {
  clearDaemonMergedProjectionCacheForTests();
  projectionResponse.mockResolvedValue({
    supported: true,
    projection: PluginProjectionV2Schema.parse({
      v: 2,
      generation: 1,
      agentsById: {
        codex: {
          id: 'codex',
          identity: {
            pluginId: 'happier.agent.codex',
            localId: 'codex',
          },
          isBuiltIn: true,
        },
      },
      familiesById: {},
    }),
  });
}

async function seedRememberedVoiceCarrier(id: string) {
  const value = await encodeAccountStoredJsonContent({ mode: accountCurrentness.mode, encryption: accountEncryption,
    value: { v: 1, epoch: 0, lastConversationIds: { 'machine:machine-1': id } } });
  await transcriptMemory.handleFetch('https://voice-conversation.example.test/v1/kv', { method: 'POST',
    body: JSON.stringify({ mutations: [{ key: VOICE_TRANSCRIPT_MEMORY_KV_KEY, version: -1, value }] }) });
}

function readPlainVoiceMemory() {
  const value = transcriptMemory.read(VOICE_TRANSCRIPT_MEMORY_KV_KEY)?.value;
  const envelope = value ? decodeBase64StoredJsonContentEnvelope(value) : null;
  return envelope?.t === 'plain' ? envelope.v : undefined;
}

function voiceMemoryReads() {
  return transcriptMemory.readRequests().filter(({ path }) => path === '/v1/kv/bulk').length;
}

function homeVoiceCarrier(id: string, metadataLayoutVersion: 0 | 1 = 0) {
  return sessionWireRecord(createSessionFixture({ id, metadataLayoutVersion, active: true, presence: 'online',
    metadata: { ...voiceFixtureMetadataDefaults, machineId: 'machine-1',
      systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
      voiceConversationScopeV1: { v: 1, kind: 'voice_home' } } }));
}

describe('ensureVoiceConversationSessionForVoiceHome', () => {
  beforeEach(async () => {
    useVoiceTargetStore.setState({ autoTargetMachineByScope: {}, primaryActionSessionAddress: null, lastFocusedSessionAddress: null });
    clearDaemonMergedProjectionCacheForTests();
    spawnResponse.mockReset();
    trustedSpawnResponse.mockReset();
    spawnRequests.mockReset();
    listResponse.mockReset();
    metadataPatchResponse.mockReset();
    sessionDetailResponse.mockReset();
    sessionRpcResponse.mockReset();
    resumeResponse.mockReset();
    resumeResponse.mockImplementation(async ({ payload }) => ({ type: 'success', sessionId: payload.sessionId }));
    projectionResponse.mockReset();
    deferredProjection = null;
    projectionSectionReads.length = 0;
    projectionResponse.mockResolvedValue({ supported: false, reason: 'not-supported' });

    state = {
      settingsScope: { serverId: homeId, accountId: 'account-1' },
      authoringMemory: {
        recentMachinePaths: [{ machineId: 'machine-1', path: '/Users/test/.happier/voice-agent' }],
      },
      settings: {
        lastUsedAgent: 'codex',
        voice: {
          executionMachine: { mode: 'auto', machineId: null },
          providers: {
            local_conversation: { schemaVersion: 1, config: {
              agent: {
                agentSource: 'session',
                voiceHomeSubdirName: 'voice-agent',
                rootSessionPolicy: 'continue',
              },
            } },
          },
        },
      },
      machines: {
        'machine-1': {
          id: 'machine-1',
          active: true,
          metadata: {
            happyHomeDir: '/Users/test/.happier',
          },
        },
      },
      sessions: {},
      sessionListRowsByServerId: {},
      ordinarySessionListMembershipByServerId: {},
      sessionListIndexByServerId: {},
      concurrentSessionListCacheByServerId: {},
    };

    spawnResponse.mockImplementation(async (params: any) => {
      state.sessions['voice-home-session'] = {
        id: 'voice-home-session',
        active: true,
        updatedAt: 1,
        metadata: {
          machineId: params.machineId,
          path: params.directory,
        },
      };
      return { type: 'success', sessionId: 'voice-home-session' };
    });
    trustedSpawnResponse.mockImplementation(async (params) => {
      state.sessions['voice-home-session'] = {
        id: 'voice-home-session',
        active: true,
        updatedAt: 1,
        metadata: {
          machineId: params.machineId,
          path: params.directory,
        },
      };
      return { type: 'success', sessionId: 'voice-home-session' };
    });
    metadataPatchResponse.mockResolvedValue(undefined);
    await restoreAccount();
    listResponse.mockClear();
    sessionDetailResponse.mockClear();
  });

  it.each(['plain', 'e2ee'] as const)('S316 continues a remembered carrier beyond 250 newer Sessions in a %s Account', async (mode) => {
    if (mode === 'e2ee') {
      await connection.dispose();
      await restoreAccount({ credentials: {
        token: createAccountTokenForTests('account-1', { currentAccount: true }),
        secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url'),
      } });
      listResponse.mockClear();
    }
    const carrierId = 'older-voice-conversation';
    const newerSessions = Array.from({ length: 250 }, (_, index) =>
      sessionWireRecord(createSessionFixture({ id: `newer-${index}`, createdAt: index + 10, updatedAt: index + 10 })));
    sessionListWireOverride = createSessionListSourceFixture({ sessions: newerSessions.slice(0, 200),
      hasNext: true, nextCursor: 'second-page' });
    sessionRecords.set(carrierId, homeVoiceCarrier(carrierId));
    await seedRememberedVoiceCarrier(carrierId);
    const readsBefore = voiceMemoryReads();
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe(carrierId);
    expect(spawnResponse).not.toHaveBeenCalled();
    expect(voiceMemoryReads() - readsBefore).toBe(1);
    expect(listResponse).not.toHaveBeenCalled();
    expect(transcriptMemory.read(VOICE_TRANSCRIPT_MEMORY_KV_KEY)?.version).toBe(0);
  });

  it('uses the same Home memory read when a deleted choice falls back to an existing conversation', async () => {
    const carrier = homeVoiceCarrier('existing-fallback');
    sessionRecords.set(carrier.id, carrier);
    state.sessions[carrier.id] = {
      id: carrier.id, serverId: homeId, active: true, updatedAt: 1,
      metadata: { ...voiceFixtureMetadataDefaults, machineId: 'machine-1',
        systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
        voiceConversationScopeV1: { v: 1, kind: 'voice_home' } },
    };
    await seedRememberedVoiceCarrier('deleted-carrier');
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe(carrier.id);
    await expect.poll(readPlainVoiceMemory).toEqual({ v: 1, epoch: 0,
      lastConversationIds: { 'machine:machine-1': carrier.id } });
    expect(voiceMemoryReads()).toBe(1);
  });

  it('S316 replaces a deleted carrier, remembers an explicit New, and clears both on Forget', async () => {
    await seedRememberedVoiceCarrier('deleted-carrier');
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe('voice-home-session');
    await expect.poll(readPlainVoiceMemory).toEqual({ v: 1, epoch: 0,
      lastConversationIds: { 'machine:machine-1': 'voice-home-session' } });
    expect(voiceMemoryReads()).toBe(1);
    spawnResponse.mockImplementationOnce(async ({ machineId, directory }) => {
      state.sessions['explicit-new-carrier'] = { id: 'explicit-new-carrier', active: true,
        metadata: { machineId, path: directory } };
      return { type: 'success', sessionId: 'explicit-new-carrier' };
    });
    await expect(ensureVoiceConversationSessionForVoiceHome(null, undefined, {
      kind: 'new', creationKey: 's316-explicit-new',
    })).resolves.toBe('explicit-new-carrier');
    await expect.poll(readPlainVoiceMemory).toEqual({ v: 1, epoch: 0,
      lastConversationIds: { 'machine:machine-1': 'explicit-new-carrier' } });
    const { invalidatePersistentVoiceTranscript } = await import('./invalidatePersistentVoiceTranscript');
    await expect(invalidatePersistentVoiceTranscript(state.settingsScope ?? null)).resolves.toBe(1);
    expect(readPlainVoiceMemory()).toEqual({ v: 1, epoch: 1 });
  });

  it('S316 keeps the two computers’ conversation IDs through separate cold Starts', async () => {
    state.machines['machine-2'] = { ...state.machines['machine-1'], id: 'machine-2' };
    state.settings.voice.executionMachine = { mode: 'fixed', machineId: 'machine-1' };
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe('voice-home-session');
    await expect.poll(readPlainVoiceMemory).toEqual({ v: 1, epoch: 0,
      lastConversationIds: { 'machine:machine-1': 'voice-home-session' } });
    state.settings.voice.executionMachine.machineId = 'machine-2';
    spawnResponse.mockImplementationOnce(async ({ machineId, directory }) => {
      state.sessions['other-machine-carrier'] = { id: 'other-machine-carrier', active: true,
        metadata: { machineId, path: directory } };
      return { type: 'success', sessionId: 'other-machine-carrier' };
    });
    await loadConversationSession();
    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe('other-machine-carrier');
    await expect.poll(readPlainVoiceMemory).toEqual({ v: 1, epoch: 0, lastConversationIds: {
      'machine:machine-1': 'voice-home-session', 'machine:machine-2': 'other-machine-carrier',
    } });
    state.sessions = {};
    sessionListWireOverride = createSessionListSourceFixture({ sessions: [] });
    for (const [machineId, carrierId] of [['machine-1', 'voice-home-session'], ['machine-2', 'other-machine-carrier']]) {
      state.settings.voice.executionMachine.machineId = machineId;
      await loadConversationSession();
      await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe(carrierId);
    }
    expect(spawnResponse).toHaveBeenCalledTimes(2);
  });

  it('S316 reads the remembered ID once and skips it for New or memory Off', async () => {
    const carrier = homeVoiceCarrier('listed-carrier', 1);
    sessionRecords.set(carrier.id, carrier);
    sessionListWireOverride = createSessionListSourceFixture({ sessions: [carrier] });
    await seedRememberedVoiceCarrier(carrier.id);
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe(carrier.id);
    expect(voiceMemoryReads()).toBe(1);
    const agent = state.settings.voice.providers.local_conversation.config.agent;
    agent.transcript = { persistenceMode: 'ephemeral' };
    sessionListWireOverride = createSessionListSourceFixture({ sessions: [] });
    await loadConversationSession();
    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe('voice-home-session');
    expect(voiceMemoryReads()).toBe(1);
    agent.transcript.persistenceMode = 'persistent';
    agent.rootSessionPolicy = 'new';
    spawnResponse.mockImplementationOnce(async ({ machineId, directory }) => {
      state.sessions['policy-new-carrier'] = { id: 'policy-new-carrier', active: true,
        metadata: { machineId, path: directory } };
      return { type: 'success', sessionId: 'policy-new-carrier' };
    });
    await loadConversationSession();
    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe('policy-new-carrier');
    expect(voiceMemoryReads()).toBe(1);
    expect(transcriptMemory.read(VOICE_TRANSCRIPT_MEMORY_KV_KEY)?.version).toBe(0);
  });

  it('cold Voice Home birth commits the initial binding and scope without PATCH conflicts', async () => {
    state.settings.voice.providers.local_conversation.config.conversationMode = 'agent';
    await loadConversationSession();
    runnerInitWritesBeforePatch = 2;
    const { createBuiltinVoiceAdapterAssembly } = await import('@/dev/testkit/harness/builtinVoiceAdapters');
    const { registerVoiceAdapters, resetVoiceAdapterRegistryForTests } = await import('@/voice/session/voiceAdapterRegistry');
    const { voiceSessionBindingManager } = await import('@/voice/binding/voiceConversationBindingRuntime');
    const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
    const assembly = await createBuiltinVoiceAdapterAssembly();
    registerVoiceAdapters(assembly.adapters);
    try {
      const binding = await voiceSessionBindingManager.ensureBound({ adapterId: 'local_conversation', controlSessionId: '__voice_agent__',
        requestedTargetSessionId: null, requestedTargetServerId: homeId,
        conversationSelection: { kind: 'new', creationKey: 'w4a-atomic' } });
      expect(binding?.conversationSessionId).toBe('voice-home-session');
      const { readVoiceSessionOwnerMetadataFromState } = await import('@/voice/shared/readVoiceSessionOwnerMetadata');
      expect(readVoiceSessionOwnerMetadataFromState(storage.getState(), 'voice-home-session')).toMatchObject({
        systemSessionV1: { key: 'voice_conversation' }, voiceConversationScopeV1: { kind: 'voice_home' },
        voiceConversationBindingV1: { adapterId: 'local_conversation', controlSessionId: '__voice_agent__' },
      });
      expect(metadataPatchStatuses.filter(status => status === 409)).toHaveLength(0);
      expect(metadataPatchStatuses).toEqual([]);
    } finally {
      voiceSessionBindingStore.getState().unbind('voice-home-session');
      resetVoiceAdapterRegistryForTests();
      await assembly.dispose();
    }
  });

  it.each(['Home default', 'configured Agent with connected services'] as const)(
    'loads the daemon projection once from new Home creation through Local Voice Run startup (%s)', async selection => {
    state.settings.experiments = true;
    state.settings.featureToggles = { voice: true, 'voice.agent': true, 'execution.runs': true };
    state.settings.voice.providers.local_conversation.config.conversationMode = 'agent';
    const agent = state.settings.voice.providers.local_conversation.config.agent;
    agent.transcript = { persistenceMode: 'ephemeral', epoch: 0 };
    if (selection === 'configured Agent with connected services') {
      const identity = { pluginId: 'acme.voice', localId: 'agent' };
      const service = { pluginId: 'acme.voice', localId: 'account' };
      agent.agentSource = 'agent';
      agent.agentId = 'acme-voice-agent';
      agent.agentIdentity = identity;
      agent.agentTargetKey = 'agent:acme.voice/agent';
      agent.connectedServices = { v: 2, bindingsByServiceId: {
        'acme.voice/account': { source: 'connected', selection: 'profile', profileId: 'voice-profile' },
      } };
      projectionResponse.mockResolvedValue({
        supported: true,
        projection: PluginProjectionV2Schema.parse({
          v: 2, generation: 1, agentsById: {
            'acme-voice-agent': {
              id: 'acme-voice-agent', identity,
              connectedAccounts: [{ purpose: 'primary', service, credentialKinds: ['oauth'] }],
            },
          },
        }),
      });
    }
    await loadConversationSession();
    const daemon = await createRetainedVoiceAgentRpcBoundary();
    runActionBoundaries = await createRetainedVoiceAgentActionHttpBoundaries({
      serverUrl: connection.home.serverUrl, serverIdentityId: connection.home.serverIdentityId!,
      accountId: 'account-1', machineId: 'machine-1', dispatch: daemon.dispatch,
    });
    sessionRpcResponse.mockImplementation(({ method, payload }) => daemon.dispatch(method, payload));
    const { createBuiltinVoiceAdapterAssembly } = await import('@/dev/testkit/harness/builtinVoiceAdapters');
    const { registerVoiceAdapters, resetVoiceAdapterRegistryForTests } = await import('@/voice/session/voiceAdapterRegistry');
    const { voiceSessionBindingManager } = await import('@/voice/binding/voiceConversationBindingRuntime');
    const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
    const { createVoiceExecutionTransport } = await import('@/voice/runtime/execution/VoiceExecutionTransport');
    const projections = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
    const load = vi.spyOn(projections, 'loadDaemonMergedProjectionInputs');
    const assembly = await createBuiltinVoiceAdapterAssembly();
    const transport = createVoiceExecutionTransport();
    const start = { adapterId: 'local_conversation', controlSessionId: '__voice_agent__',
      requestedTargetSessionId: null, requestedTargetServerId: homeId,
      conversationSelection: { kind: 'new' as const, creationKey: 'voice-start-load-once' } };
    registerVoiceAdapters(assembly.adapters);
    try {
      const binding = await voiceSessionBindingManager.ensureBound({ ...start, deferPersistence: true });
      expect(binding?.conversationSessionId).toBe('voice-home-session');
      await transport.prepareAgentSelection(start.controlSessionId, new AbortController().signal, binding?.carrierPreparation);
      await transport.ensureRunning(start.controlSessionId);
      expect(daemon.readRetainedRun()).toMatchObject({ status: 'running' });
      if (selection === 'configured Agent with connected services') {
        expect(spawnRequests).toHaveBeenCalledWith(expect.objectContaining({
          agentTarget: { kind: 'agent', identity: agent.agentIdentity },
        }));
      }
      expect(load).toHaveBeenCalledTimes(1);
    } finally {
      await transport.stop(start.controlSessionId).catch(() => {});
      voiceSessionBindingStore.getState().unbind('voice-home-session');
      resetVoiceAdapterRegistryForTests();
      await assembly.dispose();
    }
  });

  it('admits a retained Local Voice conversation while its metadata PATCH is still pending', async () => {
    state.settings.voice.providers.local_conversation.config.conversationMode = 'agent';
    const conversationSessionId = 'retained-voice';
    const controlSessionId = '__voice_agent__';
    state.sessions[conversationSessionId] = {
      id: conversationSessionId, active: true, presence: 'online', updatedAt: 1,
      metadata: {
        machineId: 'machine-1', path: '/voice', flavor: 'codex',
        systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
        voiceConversationScopeV1: { v: 1, kind: 'voice_home' },
      },
    };
    await loadConversationSession();
    const { createBuiltinVoiceAdapterAssembly } = await import('@/dev/testkit/harness/builtinVoiceAdapters');
    const { registerVoiceAdapters, resetVoiceAdapterRegistryForTests } = await import('@/voice/session/voiceAdapterRegistry');
    const { voiceSessionBindingManager } = await import('@/voice/binding/voiceConversationBindingRuntime');
    const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
    const assembly = await createBuiltinVoiceAdapterAssembly();
    const releasePatch = createDeferred<void>();
    let patchStarted = false;
    metadataPatchResponse.mockImplementation(async id => {
      expect(id).toBe(conversationSessionId);
      patchStarted = true;
      await releasePatch.promise;
    });
    let admittedSessionId: string | undefined;
    const controller = new AbortController();
    registerVoiceAdapters(assembly.adapters);
    const admission = voiceSessionBindingManager.ensureBound({
      adapterId: 'local_conversation', controlSessionId, requestedTargetSessionId: null, requestedTargetServerId: homeId,
      conversationSelection: { kind: 'continue', conversationSessionAddress: { serverId: homeId, sessionId: conversationSessionId } },
      deferPersistence: true, signal: controller.signal,
    }).then(binding => { admittedSessionId = binding?.conversationSessionId; });
    void admission.catch(() => {});
    try {
      await vi.waitFor(() => expect(patchStarted).toBe(true), { timeout: 5000 });
      expect(admittedSessionId).toBe(conversationSessionId);
      expect(voiceSessionBindingStore.getState().getByControlSessionId(controlSessionId)?.conversationSessionId).toBe(conversationSessionId);
      expect(metadataPatchStatuses).toEqual([]);
      releasePatch.resolve();
      await vi.waitFor(() => expect(metadataPatchStatuses).toContain(200), { timeout: 5000 });
    } finally {
      if (!patchStarted) controller.abort();
      releasePatch.resolve();
      await admission.catch(() => {});
      voiceSessionBindingStore.getState().unbind(conversationSessionId);
      resetVoiceAdapterRegistryForTests();
      await assembly.dispose();
    }
  });

  it('W4A loads projections and parses settings once during Home carrier creation', async () => {
    const projections = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
    const settings = await import('@/sync/domains/settings/voiceSettings');
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    const load = vi.spyOn(projections, 'loadDaemonMergedProjectionInputs');
    const parse = vi.spyOn(settings, 'voiceSettingsParse');
    await ensureVoiceConversationSessionForVoiceHome(null, undefined, { kind: 'new', creationKey: 'w4a-projection' });
    expect({ projectionLoads: load.mock.calls.length, settingsParses: parse.mock.calls.length })
      .toEqual({ projectionLoads: 1, settingsParses: 1 });
  });

  it('VI-LIFE creates fresh conversations without retiring or adopting an unrelated recipe candidate', async () => {
    state.settings.voice.providers.local_conversation.config.agent.rootSessionPolicy = 'new';
    let created = 0;
    spawnResponse.mockImplementation(async input => {
      const id = `conversation-${++created}`;
      state.sessions[id] = { id, active: true, updatedAt: created,
        metadata: { machineId: input.machineId, path: input.directory, flavor: 'codex' } };
      return { type: 'success', sessionId: id };
    });
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    const first = await ensureVoiceConversationSessionForVoiceHome();
    const firstKey = spawnRequests.mock.calls.at(-1)![0].creationKey;
    const second = await ensureVoiceConversationSessionForVoiceHome();
    expect(second).not.toBe(first);
    expect(spawnRequests.mock.calls.at(-1)![0].creationKey).not.toBe(firstKey);
    expect(readSessionOwnerMetadataView(storage.getState().sessions[first]!)).toMatchObject({
      systemSessionV1: { key: 'voice_conversation', hidden: true },
    });
  });

  it.each(['session', 'codex', 'external'] as const)('reads only Agent projection bodies for a %s Voice carrier while preserving native-auth creation', async selection => {
    await forgetDaemonProjectionSectionStore({ serverId: homeId, accountId: 'account-1' });
    const externalIdentity = { pluginId: 'acme.voice', localId: 'agent' };
    if (selection !== 'session') {
      const agent = state.settings.voice.providers.local_conversation.config.agent;
      agent.agentSource = 'agent';
      agent.agentId = selection === 'codex' ? 'codex' : 'acme-voice-agent';
      if (selection === 'external') {
        agent.agentIdentity = externalIdentity;
        agent.agentTargetKey = 'agent:acme.voice/agent';
      }
    }
    deferredProjection = buildDeferredDaemonProjectionSections(DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
      protocolVersion: 1, projectionDigest: 'a'.repeat(64), projection: {
        v: 2, generation: 1, agentsById: {
          codex: { id: 'codex', identity: { pluginId: 'happier.agent.codex', localId: 'codex' }, isBuiltIn: true },
          'acme-voice-agent': { id: 'acme-voice-agent', identity: externalIdentity, title: 'Acme Voice Agent' },
        },
        familiesById: { pluginUi: { family: 'pluginUi', entriesById: {} } },
      },
    }));
    const { ensureVoiceConversationSessionForVoiceHome, resolveQualifiedAgentBackendTargetForMachine } = await loadConversationSession();
    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe('voice-home-session');
    expect(spawnRequests).toHaveBeenCalledWith(expect.objectContaining({ agentTarget: {
      kind: 'agent', identity: selection === 'external' ? externalIdentity : { pluginId: 'happier.agent.codex', localId: 'codex' },
    } }));
    await expect(resolveQualifiedAgentBackendTargetForMachine({ machineId: 'machine-1', agent: externalIdentity }))
      .resolves.toEqual({ kind: 'backend', backendId: 'acme.voice/agent' });
    const requestedSections = Object.entries(deferredProjection.manifest.sections)
      .filter(([, digest]) => projectionSectionReads.includes(digest)).map(([section]) => section).sort();
    expect(requestedSections).toEqual(['agentsById', 'base', 'installedPackagesById']);
  });

  it.each(['codex', 'opencode'])('keeps the fixed Local Voice %s Agent and selected model on its Home carrier', async agentId => {
    const agent = state.settings.voice.providers.local_conversation.config.agent;
    agent.agentSource = 'agent';
    agent.agentId = agentId;
    agent.chatModelSource = 'custom';
    agent.chatModelId = 'gpt-6-luna';
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe('voice-home-session');
    expect(spawnRequests).toHaveBeenCalledWith(expect.objectContaining({
      agentTarget: { kind: 'agent', identity: { pluginId: `happier.agent.${agentId}`, localId: agentId } },
      modelSelection: expect.objectContaining({ ref: {
        agentTargetKey: `agent:happier.agent.${agentId}/${agentId}`, providerConnectionId: null, modelId: 'gpt-6-luna',
      } }),
    }));
  });

  it.each(['home', 'session'] as const)('preserves the configured Provider model ref from Voice settings through %s carrier creation', async entry => {
    const agent = state.settings.voice.providers.local_conversation.config.agent;
    const chat = { agentTargetKey: 'agent:happier.agent.opencode/opencode',
      providerConnectionId: 'pc_voice_gateway', modelId: 'openrouter/free' };
    agent.agentSource = 'agent';
    agent.agentId = 'opencode';
    agent.chatModelSource = 'custom';
    agent.chatModelId = chat.modelId;
    agent.providerChat = { status: 'configured', chat, commit: { ...chat, modelId: 'commit-model' } };
    state.sessions['root-session'] = { id: 'root-session', active: true, updatedAt: 1,
      metadata: { machineId: 'machine-1', path: '/work', flavor: 'codex' } };
    const { ensureVoiceConversationSessionForVoiceHome, ensureVoiceConversationSessionForSessionRoot } = await loadConversationSession();
    const conversationSelection = { kind: 'new' as const, creationKey: `ui-session-attempt-provider-${entry}` };
    await expect(entry === 'home'
      ? ensureVoiceConversationSessionForVoiceHome(null, undefined, conversationSelection)
      : ensureVoiceConversationSessionForSessionRoot({ sessionRootAddress: { serverId: homeId, sessionId: 'root-session' },
        conversationSelection })).resolves.toBe('voice-home-session');
    expect(spawnRequests).toHaveBeenCalledWith(expect.objectContaining({
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } },
      modelSelection: expect.objectContaining({ ref: chat }),
    }));
  });

  it.each(['provider_compatibility_unverified', 'provider_materialization_failed',
    'provider_incompatible_with_agent', 'provider_credential_transport_unavailable'] as const)(
    'retains %s from real Voice Home Start through presentation and shared recovery', async code => {
    const { createProviderErrorV1 } = await import('@happier-dev/protocol/providers/errors');
    const { transitionVoiceRuntimeToIdle } = await import('@/voice/runtime/machine/voiceConversationRuntimeHelpers');
    const { voiceConversationRuntimeMachine } = await import('@/voice/runtime/machine/VoiceConversationRuntimeMachine');
    const { deriveLocalVoiceSessionSnapshot } = await import('@/voice/runtime/machine/deriveLocalVoiceSessionSnapshot');
    const { projectVoiceAttemptPresentation } = await import('@/components/voice/attempt/projectVoiceAttemptPresentation');
    const { executeVoiceAttemptRecovery } = await import('@/components/voice/attempt/voiceAttemptRecovery');
    const { presentProviderError, presentProviderRecoveryAction } = await import('@/providers/connection/errorPresentation');
    const { VoiceAttemptPresentationSchema } = await import('@happier-dev/protocol/voice/attemptPresentation');
    const { t } = await import('@/text');
    const agent = state.settings.voice.providers.local_conversation.config.agent;
    const ref = { agentTargetKey: 'agent:happier.agent.opencode/opencode',
      providerConnectionId: 'pc_4d7bde6f-8271-4489-86ca-b89c8ca15aad', modelId: 'openrouter/free' };
    Object.assign(agent, { agentSource: 'agent', agentId: 'opencode', chatModelSource: 'custom',
      chatModelId: ref.modelId, providerChat: { status: 'configured', chat: ref, commit: ref } });
    const providerError = createProviderErrorV1(code, { connectionId: ref.providerConnectionId, machineId: 'machine-1' });
    spawnResponse.mockResolvedValue({ type: 'error', code: 'spawn_failed', retryable: false, providerError });
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    const error = await ensureVoiceConversationSessionForVoiceHome().then(() => null, (cause: unknown) => cause);
    expect(error).toMatchObject({ providerError });
    transitionVoiceRuntimeToIdle({ controlSessionId: '__voice_agent__', reason: 'spawn_failed', cause: error });
    const snapshot = deriveLocalVoiceSessionSnapshot('local_conversation', 'local', voiceConversationRuntimeMachine.getSnapshot());
    expect(snapshot).toMatchObject({ errorMessage: code, errorProviderError: providerError, errorPresentation: 'error' });
    const context = { connectRecoveryTarget: { kind: 'unavailable' as const }, runtimeRecoveryTarget: null,
      attemptSessionId: '__voice_agent__', startSessionId: null, globalStartAuthorized: true, providerError };
    const presentation = VoiceAttemptPresentationSchema.parse(projectVoiceAttemptPresentation({
      control: { availability: 'recoverable', live: false, canStart: false, canStop: false, canMute: false,
        muted: false, capturing: false, primaryAction: 'recover', recoveryAvailable: true,
        surfaceState: 'error', tone: 'error', stop: 'blush', sessionId: '__voice_agent__', markPose: 'blocked', statusCell: null },
      attemptId: 'provider-start', ended: false, ...snapshot, recoveryAction: snapshot.errorRecoveryAction ?? null,
      recoveryContext: context, serviceTitle: 'Voice', agentTitle: 'OpenCode', agentMachineLabel: 'Computer',
    }));
    const copy = presentProviderError(providerError);
    expect(presentation).toMatchObject({ providerError, failureTitle: t(copy.titleKey), failureMessage: t(copy.descriptionKey),
      recovery: { label: t(presentProviderRecoveryAction(providerError, {})!.titleKey) } });
    const destinations: unknown[] = [];
    await expect(executeVoiceAttemptRecovery({ recoveryAction: snapshot.errorRecoveryAction ?? null,
      setupIncomplete: false, context, navigate: href => { destinations.push(href); } })).resolves.toBe(true);
    const providersPath = '/(app)/settings/providers';
    const connectionPath = `${providersPath}/${ref.providerConnectionId}`;
    const recoveryPaths = {
      provider_compatibility_unverified: `${connectionPath}/models`,
      provider_materialization_failed: connectionPath,
      provider_incompatible_with_agent: providersPath,
      provider_credential_transport_unavailable: connectionPath,
    };
    expect(destinations).toEqual([recoveryPaths[code]]);
    voiceConversationRuntimeMachine.reset();
  });

  it.each([
    { launchCode: 'SPAWN_FAILED', failureCause: { phase: 'client_start' as const,
      failureReason: 'model_selection_required' as const, code: 'agent_startup_model_reconciliation_failed' } },
    { launchCode: 'database_transaction_timeout', failureCause: undefined },
  ])('presents the safe launch cause from the real Home spawn Action without exposing diagnostic prose ($launchCode)', async ({ launchCode, failureCause }) => {
    spawnResponse.mockResolvedValue({ type: 'error', code: 'spawn_failed', retryable: true,
      launchError: { kind: 'launch_error', code: launchCode, message: 'PRIVATE_LAUNCH_BODY',
        ...(failureCause ? { failureCause: { ...failureCause, providerErrorMessage: 'PRIVATE_PROVIDER_BODY' } } : {}) } });
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    const error = await ensureVoiceConversationSessionForVoiceHome().then(() => null, (cause: unknown) => cause);
    expect(error).toMatchObject({ code: launchCode });
    if (failureCause) expect(error).toHaveProperty('failureCause', failureCause);
    else expect(error).not.toHaveProperty('failureCause');
    const { transitionVoiceRuntimeToIdle } = await import('@/voice/runtime/machine/voiceConversationRuntimeHelpers');
    const { voiceConversationRuntimeMachine } = await import('@/voice/runtime/machine/VoiceConversationRuntimeMachine');
    const { deriveLocalVoiceSessionSnapshot } = await import('@/voice/runtime/machine/deriveLocalVoiceSessionSnapshot');
    const { projectVoiceAttemptPresentation } = await import('@/components/voice/attempt/projectVoiceAttemptPresentation');
    const { presentSessionStartupFailureCause } = await import('@/components/sessions/presentation/sessionRuntimeIssuePresentation');
    transitionVoiceRuntimeToIdle({ controlSessionId: '__voice_agent__', reason: launchCode, cause: error });
    const snapshot = deriveLocalVoiceSessionSnapshot('local_conversation', 'local', voiceConversationRuntimeMachine.getSnapshot());
    expect(snapshot.errorFailureCause).toEqual(failureCause ?? {
      phase: 'voice.runtime', errorClass: 'Error', errorCode: launchCode, httpStatus: null,
    });
    const presentation = projectVoiceAttemptPresentation({
      control: { availability: 'recoverable', live: false, canStart: false, canStop: false, canMute: false,
        muted: false, capturing: false, primaryAction: 'recover', recoveryAvailable: true,
        surfaceState: 'error', tone: 'error', stop: 'blush', sessionId: '__voice_agent__', markPose: 'blocked', statusCell: null },
      attemptId: 'launch-start', ended: false, ...snapshot, recoveryAction: snapshot.errorRecoveryAction ?? null,
      recoveryContext: { connectRecoveryTarget: { kind: 'unavailable' }, runtimeRecoveryTarget: null,
        attemptSessionId: '__voice_agent__', startSessionId: null, globalStartAuthorized: true },
      serviceTitle: 'Voice', agentTitle: 'Codex', agentMachineLabel: 'Computer',
    });
    const expectedMessage = presentSessionStartupFailureCause(failureCause?.code ?? launchCode, undefined, failureCause);
    expect(expectedMessage).not.toBeNull();
    expect(presentation.failureMessage).toBe(expectedMessage);
    expect(JSON.stringify({ error, snapshot, presentation })).not.toMatch(/PRIVATE_LAUNCH_BODY|PRIVATE_PROVIDER_BODY/);
    voiceConversationRuntimeMachine.reset();
  });

  it.each(['creation_conflict', 'update_required'] as const)('carries the typed %s refusal through the Voice producer', async code => {
    const details = { kind: 'update_required', operation: 'session.spawn_new', component: 'daemon', reason: 'unsupported_protocol' };
    spawnResponse.mockResolvedValue({ type: 'error', code, retryable: false,
      ...(code === 'update_required' ? { details } : {}) });
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    const error = await ensureVoiceConversationSessionForVoiceHome().catch((cause: unknown) => cause);
    const { isPluginError } = await import('@happier-dev/protocol/plugins/errors');
    expect(isPluginError(error)).toBe(true);
    expect(error).toMatchObject({ code, ...(code === 'update_required' ? { details } : {}) });
  });

  it('starts a new admitted creation after pool refusal and source change, preserving plain Retry identity', async () => {
    state.settings.voice.providers.local_conversation.config.conversationMode = 'agent';
    const agent = state.settings.voice.providers.local_conversation.config.agent;
    Object.assign(agent, { agentSource: 'agent', agentId: 'codex', connectedServices: { v: 2, bindingsByServiceId: {
      'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'voice-pool' },
    } } });
    await loadConversationSession();
    const { createBuiltinVoiceAdapterAssembly } = await import('@/voice/adapters/registerBuiltinVoiceAdapters');
    const { registerVoiceAdapters, resetVoiceAdapterRegistryForTests } = await import('@/voice/session/voiceAdapterRegistry');
    const { ensureVoiceConversationBindingResolution } = await import('@/voice/binding/resolveVoiceConversationBindingResolution');
    const assembly = createBuiltinVoiceAdapterAssembly({ bundledEntries: [] });
    registerVoiceAdapters(assembly.adapters);
    try {
      let selection: import('@/voice/binding/voiceConversationBindingTypes').VoiceConversationSelection = {
        kind: 'new', creationKey: 'ui-session-attempt-pool-source-retry',
      };
      const observe = (next: typeof selection) => { selection = next; };
      spawnResponse.mockResolvedValue({ type: 'error', code: 'spawn_failed', retryable: false,
        launchError: { kind: 'launch_error', code: 'no_eligible_member', message: 'no_eligible_member' } });
      const start = () => ensureVoiceConversationBindingResolution({ providerId: 'local_conversation',
        controlSessionId: '__voice_agent__', settings: storage.getState().settings,
        conversationSelection: selection, onConversationSelection: observe });
      await expect(start()).rejects.toMatchObject({ code: 'no_eligible_member' });
      const refusal = await start().catch((error: unknown) => error);
      const { isPluginError } = await import('@happier-dev/protocol/plugins/errors');
      expect(isPluginError(refusal)).toBe(true);
      const first = spawnRequests.mock.calls.at(-1)![0];
      await expect(start()).rejects.toMatchObject({ code: 'no_eligible_member' });
      expect(spawnRequests.mock.calls.at(-1)![0].creationKey).toBe(first.creationKey);
      agent.connectedServices = null;
      storage.setState({ settings: settingsParse(state.settings) });
      // The ordinary Session admission rejects reuse of one creation key with a
      // different immutable recipe. This boundary models that observed refusal.
      spawnResponse.mockImplementation(async (input) => input.creationKey === first.creationKey
        ? { type: 'error', code: 'creation_conflict', retryable: false }
        : { type: 'error', code: 'spawn_failed', retryable: false,
            launchError: { kind: 'launch_error', code: 'agent_signed_out', message: 'agent_signed_out' } });
      await expect(start()).rejects.toMatchObject({ code: 'agent_signed_out' });
      const changed = spawnRequests.mock.calls.at(-1)![0];
      expect(changed.creationKey).not.toBe(first.creationKey);
      expect(changed.connectedServices).toEqual({ v: 2, bindingsByServiceId: {} });
      await expect(start()).rejects.toMatchObject({ code: 'agent_signed_out' });
      expect(spawnRequests.mock.calls.at(-1)![0].creationKey).toBe(changed.creationKey);
    } finally {
      resetVoiceAdapterRegistryForTests();
      await assembly.dispose();
    }
  });

  it.each(['profile', 'group', 'native', 'default', 'stale'] as const)('uses the persisted Local Voice %s selection for a fresh Home carrier', async selection => {
    const agent = state.settings.voice.providers.local_conversation.config.agent;
    agent.agentSource = 'agent';
    agent.agentId = 'codex';
    if (selection !== 'default') agent.connectedServices = selection === 'native' ? null : { v: 2, bindingsByServiceId: {
      ...(selection === 'stale' ? {
        'happier.agent.claude/claude-subscription': { source: 'team_resource', resourceId: 'outgoing-account', deliveryMode: 'brokered' },
      } : {
        'happier.agent.codex/openai-codex': selection === 'profile'
          ? { source: 'connected', selection, profileId: 'voice-account' }
          : { source: 'connected', selection, groupId: 'voice-pool' },
      }),
    } };
    purposeBindings = { v: 1, bindings: [{ purpose: {
      consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'primary',
    }, target: { kind: 'group', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'account-default-pool' } }] };
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe('voice-home-session');
    const usesDefault = selection === 'default' || selection === 'stale';
    const expected = usesDefault ? { v: 2, bindingsByServiceId: {
      'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'account-default-pool' },
    } } : agent.connectedServices ?? { v: 2, bindingsByServiceId: {} };
    expect(spawnRequests).toHaveBeenCalledWith(expect.objectContaining({ connectedServices: expected }));
    expect(purposeCatalogReads).toBe(usesDefault ? 1 : 0);
  });

  it.each(['brokered', 'vendor-native'] as const)('carries the configured exact Team model into a fresh Home carrier (%s)', async deliveryMode => {
    const selection = TeamCredentialProviderModelSelectionV1Schema.parse({
      kind: 'team_credential_provider_model', teamId: 'team-custom', resourceId: 'resource-custom',
      expectedResourceRevision: 9, deliveryMode, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'custom-model',
      ...(deliveryMode === 'vendor-native' ? { nativeDelivery: {
        managedId: 'managed-custom', controllerInstallationId: 'controller-custom', guestInstallationId: 'guest-custom',
        bindingKey: 'binding-custom', placeholderRef: 'placeholder-custom', sourceRevision: 'source-custom',
        providerTicket: 't'.repeat(43),
      } } : {}),
    });
    Object.assign(state.settings.voice.providers.local_conversation.config.agent, {
      agentSource: 'agent', agentId: 'codex', chatModelSource: 'custom', chatModelId: selection.modelId,
      chatModelSelection: selection,
    });
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe('voice-home-session');
    expect(spawnRequests).toHaveBeenCalledWith(expect.objectContaining({
      teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' }, teamId: selection.teamId,
        resourceId: selection.resourceId, expectedResourceRevision: selection.expectedResourceRevision,
        deliveryMode, providerModelSelection: { agentTargetKey: selection.agentTargetKey, modelId: selection.modelId },
        ...(selection.nativeDelivery ? { nativeDelivery: selection.nativeDelivery } : {}),
      }],
    }));
    const { kind: _kind, ...ref } = selection;
    expect(spawnRequests.mock.calls.at(-1)?.[0].modelSelection).toMatchObject({ v: 2, ref: { source: 'team_resource', ...ref } });
  });

  it('carries the configured exact Team model only while its custom source is selected', async () => {
    Object.assign(state.settings.voice.providers.local_conversation.config.agent, {
      agentSource: 'agent', agentId: 'codex', chatModelSource: 'session', chatModelId: 'retained-custom-model',
      chatModelSelection: TeamCredentialProviderModelSelectionV1Schema.parse({
        kind: 'team_credential_provider_model', teamId: 'team-custom', resourceId: 'resource-custom',
        expectedResourceRevision: 9, deliveryMode: 'brokered', agentTargetKey: 'agent:happier.agent.codex/codex',
        modelId: 'retained-custom-model',
      }),
    });
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe('voice-home-session');
    const input = spawnRequests.mock.calls.at(-1)?.[0];
    expect(input.teamCredentialBindings).toBeUndefined();
    expect(input.modelSelection).toBeUndefined();
  });

  it.each(['team', 'provider'] as const)('starts the carrier with its own defaults when the retained %s model belongs to another Agent', async source => {
    const ref = { agentTargetKey: 'agent:happier.agent.opencode/opencode', modelId: 'retained-custom-model' };
    const chatModelSelection = source === 'team' ? TeamCredentialProviderModelSelectionV1Schema.parse({
      ...ref, kind: 'team_credential_provider_model', teamId: 'team-custom', resourceId: 'resource-custom',
      expectedResourceRevision: 9, deliveryMode: 'brokered',
    }) : { ...ref, providerConnectionId: null };
    Object.assign(state.settings.voice.providers.local_conversation.config.agent, {
      agentSource: 'agent', agentId: 'codex', chatModelSource: 'custom', chatModelId: ref.modelId, chatModelSelection,
    });
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe('voice-home-session');
    const input = spawnRequests.mock.calls.at(-1)?.[0];
    expect(input?.modelSelection).toBeUndefined();
    expect(input?.teamCredentialBindings).toBeUndefined();
  });

  it('R41 gives changed fixed-Agent authentication distinct carriers while keeping unchanged retries stable', async () => {
    state.settings.voice.providers.local_conversation.config.agent.agentSource = 'agent';
    state.settings.voice.providers.local_conversation.config.agent.agentId = 'codex';
    const createdByKey = new Map<string, string>();
    spawnResponse.mockImplementation(async input => {
      const key = input.userAttemptId!;
      const id = createdByKey.get(key) ?? `fixed-carrier-${createdByKey.size + 1}`;
      createdByKey.set(key, id);
      state.sessions[id] = { id, active: true, updatedAt: createdByKey.size,
        metadata: { machineId: input.machineId, path: input.directory, flavor: 'codex',
          connectedServices: input.connectedServices }, permissionMode: input.permissionMode };
      return { type: 'success', sessionId: id };
    });
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    const first = await ensureVoiceConversationSessionForVoiceHome();
    const firstRequest = spawnRequests.mock.calls.at(-1)![0];
    expect(firstRequest.connectedServices).toEqual({ v: 2, bindingsByServiceId: {} });
    // One demanded admission reads the one purpose row; no per-service catalog census.
    expect(purposeCatalogReads).toBe(1);
    purposeBindings = { v: 1, bindings: [{ purpose: {
      consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'primary',
    }, target: { kind: 'group', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'codex-pool' } }] };
    // A new fixed choice must not silently adopt the still-live old carrier.
    const secondSelection = { kind: 'new' as const, creationKey: 'ui-session-attempt-fixed-auth-2' };
    const second = await ensureVoiceConversationSessionForVoiceHome(null, undefined, secondSelection);
    const secondRequest = spawnRequests.mock.calls.at(-1)![0];
    expect(second).not.toBe(first);
    expect(secondRequest.creationKey).not.toBe(firstRequest.creationKey);
    expect(secondRequest.connectedServices?.bindingsByServiceId['happier.agent.codex/openai-codex'])
      .toMatchObject({ source: 'connected', selection: 'group', groupId: 'codex-pool' });
    state.sessions[second].active = false;
    storage.setState({ sessions: { ...storage.getState().sessions,
      [second]: { ...storage.getState().sessions[second]!, active: false } } });
    expect(await ensureVoiceConversationSessionForVoiceHome(null, undefined, secondSelection)).toBe(second);
    expect(spawnRequests.mock.calls.at(-1)![0].creationKey).toBe(secondRequest.creationKey);
    expect(sessionRecords.has(first)).toBe(true);
    expect(sessionRecords.has(second)).toBe(true);
  });

  it('R41 refuses an unavailable fixed-Agent purpose catalog before carrier creation', async () => {
    state.settings.voice.providers.local_conversation.config.agent.agentSource = 'agent';
    state.settings.voice.providers.local_conversation.config.agent.agentId = 'codex';
    purposeCatalogUnavailable = true;
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    // The storage-read owner classifies a Home answering 503 as unreachable; that typed cause passes through.
    await expect(ensureVoiceConversationSessionForVoiceHome()).rejects.toMatchObject({ code: 'server_unreachable' });
    expect(spawnRequests).not.toHaveBeenCalled();
  });

  it('passes the catalog owner\'s unreachable Home through as the Home-unreachable cause', async () => {
    state.settings.voice.providers.local_conversation.config.agent.agentSource = 'agent';
    state.settings.voice.providers.local_conversation.config.agent.agentId = 'codex';
    purposeCatalogNetworkDown = true;
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    // The Home did not answer: the Voice surfaces say so in the Home's words, not "accounts unavailable".
    await expect(ensureVoiceConversationSessionForVoiceHome()).rejects.toMatchObject({ code: 'server_unreachable' });
    expect(spawnRequests).not.toHaveBeenCalled();
  });

  it('R43 creates a new carrier after deletion instead of replaying the old creation Action', async () => {
    let created = 0;
    spawnResponse.mockImplementation(async input => {
      const id = `r43-deleted-carrier-${++created}`;
      state.sessions[id] = { id, active: true, updatedAt: created, metadata: {
        machineId: input.machineId, path: input.directory, flavor: 'codex',
      } };
      return { type: 'success', sessionId: id };
    });
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    const first = await ensureVoiceConversationSessionForVoiceHome();
    const firstKey = spawnRequests.mock.calls.at(-1)![0].creationKey;
    storage.getState().deleteSession(first, homeId);
    delete state.sessions[first];
    sessionRecords.delete(first);

    const second = await ensureVoiceConversationSessionForVoiceHome();
    expect(second).not.toBe(first);
    expect(spawnRequests.mock.calls.at(-1)![0].creationKey).not.toBe(firstKey);
    expect(storage.getState().sessions[first]).toBeUndefined();
    expect(storage.getState().sessions[second]).toBeDefined();
  });

  it.each(['account-1', 'other-account'])('keeps Voice preparation bound to %s while the canonical creation operation settles without a socket update', async accountId => {
    const spawn = spawnResponse.getMockImplementation()!;
    spawnResponse.mockImplementationOnce(async input => {
      const { sessionId } = await spawn(input);
      const carrier = state.sessions[sessionId];
      if (!carrier?.metadata) throw new Error('Pending fixture did not commit its Session');
      carrier.metadata = fixtureCommittedBirthMetadata(carrier.metadata, SessionSpawnNewInputV2Schema.parse(spawnRequests.mock.lastCall?.[0]));
      return { type: 'pending', outcome: 'accepted', retryWithSameCreationKey: true,
        operation: { serverId: homeId, machineId: 'machine-1', operationId: 'voice-pending' } };
    });
    const reading = createDeferred<void>();
    const terminal = createDeferred<void>();
    operationResponse.mockImplementation(async payload => {
      expect(payload).toEqual({ operationId: 'voice-pending', waitForTerminal: true });
      reading.resolve();
      await terminal.promise;
      return { kind: 'found', operation: { version: 1, operationId: 'voice-pending', revision: 3,
        actionId: 'session.spawn_new', state: 'succeeded', scope: { accountId, machineId: 'machine-1' },
        title: 'Create session', requestId: 'transport-request', createdAt: 1, startedAt: 2, settledAt: 3, cancellation: 'supported',
        result: { type: 'success', disposition: 'created', sessionId: 'voice-home-session',
          executionTarget: { serverId: homeId, machineId: 'machine-1' },
          organizationPlacement: { sectionId: null, tagIds: [] }, initialInput: { status: 'notRequested' } } } };
    });
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    const preparing = ensureVoiceConversationSessionForVoiceHome();
    try {
      await Promise.race([reading.promise, preparing.then(() => { throw new Error('Voice preparation skipped operation settlement'); })]);
      terminal.resolve();
      if (accountId === 'account-1') await expect(preparing).resolves.toBe('voice-home-session');
      else await expect(preparing).rejects.toMatchObject({ code: 'action_operation_result_unavailable' });
      expect(spawnRequests).toHaveBeenCalledTimes(1);
    } finally {
      terminal.resolve();
      await preparing.catch(() => undefined);
    }
  });

  it('uses the bundled backend when the daemon projects its exact Agent identity without backend entries', async () => {
    enableBundledCodexAgentOnlyProjection();
    const { resolveQualifiedAgentBackendTargetForMachine } = await loadConversationSession();

    await expect(resolveQualifiedAgentBackendTargetForMachine({
      machineId: 'machine-1',
      agent: {
        pluginId: 'happier.agent.codex',
        localId: 'codex',
      },
    })).resolves.toEqual({
      kind: 'backend',
      backendId: 'codex',
    });
  });

  it('uses the qualified routing id when an external Agent has no legacy backend alias', async () => {
    projectionResponse.mockResolvedValue({
      supported: true,
      projection: PluginProjectionV2Schema.parse({
        v: 2,
        generation: 1,
        agentsById: {
          'acme-voice-agent': {
            id: 'acme-voice-agent',
            identity: { pluginId: 'acme.voice', localId: 'agent' },
          },
        },
        familiesById: {},
      }),
    });
    const { resolveQualifiedAgentBackendTargetForMachine } = await loadConversationSession();

    await expect(resolveQualifiedAgentBackendTargetForMachine({
      machineId: 'machine-1',
      agent: { pluginId: 'acme.voice', localId: 'agent' },
    })).resolves.toEqual({
      kind: 'backend',
      backendId: 'acme.voice/agent',
    });
  });

  it.each(['bound Home', 'other Home'] as const)('admits a direct session through its exact Agent identity with focus on %s', async focus => {
    enableCollidingQualifiedAgentProjection();
    const matchingProjection = projectionResponse.getMockImplementation()!;
    projectionResponse.mockImplementation((machineId, options) => options?.serverId === homeId
      ? matchingProjection(machineId, options) : Promise.resolve({ supported: false, reason: 'not-supported' }));
    state.sessions['installed-codex-direct'] = {
      id: 'installed-codex-direct',
      serverId: homeId,
      active: true,
      updatedAt: 1,
      metadata: {
        machineId: 'machine-1',
        path: '/Users/test/workspace',
        runtimeDescriptorV1: { v: 1, agentId: 'acme.agent.codex/codex', agent: {} },
        sessionCreationCorrespondenceV1: sessionCreationCorrespondence({
          agentTarget: { kind: 'agent', identity: { pluginId: 'acme.agent.codex', localId: 'codex' } },
          executionTarget: { serverId: homeId, machineId: 'machine-1' },
          directory: { kind: 'path', path: '/Users/test/workspace' },
        }),
      },
    };
    sessionRpcResponse.mockResolvedValue({
      ok: true,
      status: 'available',
      transport: 'webrtc',
    });

    await loadConversationSession();
    if (focus === 'other Home') {
      const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
      await upsertAndActivateServer({ serverUrl: 'https://other-voice-home.example.test', name: 'Other Voice Home' });
    }
    const hostLease = createBundledConversationRuntimeHostLease();

    try {
      const resolveBinding = hostLease.host.resolveAgentRealtimeVoiceConversationBinding;
      if (!resolveBinding) throw new Error('Agent realtime binding resolver is unavailable');
      await expect(resolveBinding({
        provider: {
          pluginId: 'acme.voice.codex',
          localId: 'realtime-codex',
        },
        agent: {
          pluginId: 'acme.agent.codex',
          localId: 'codex',
        },
        controlSessionId: 'installed-codex-direct',
        requestedTargetSessionAddress: { serverId: homeId, sessionId: 'installed-codex-direct' },
        settings: state.settings,
      })).resolves.toEqual({
        conversationSessionAddress: { serverId: homeId, sessionId: 'installed-codex-direct' },
        transcriptMode: 'native_session',
        targetSessionAddress: { serverId: homeId, sessionId: 'installed-codex-direct' },
      });
      expect(sessionRpcResponse).toHaveBeenCalledWith({
        sessionId: 'installed-codex-direct',
        serverId: homeId,
        method: 'session.agentRealtime.inspect',
        payload: {
          v: 1,
          provider: {
            pluginId: 'acme.voice.codex',
            localId: 'realtime-codex',
          },
        },
      });
    } finally {
      hostLease.revoke();
    }
  });

  it('speaks with the person’s own Agent when Voice starts in a Session a colleague shared', async () => {
    enableCodexStartupInstructionsV1();
    state.sessions['colleague-codex'] = { id: 'colleague-codex', serverId: homeId, active: true, updatedAt: 1,
      accessLevel: 'edit', metadataLayoutVersion: 1, metadata: {}, ownerMetadataView: null };
    trustedSpawnResponse.mockImplementation(async params => {
      state.sessions['own-realtime'] = { id: 'own-realtime', active: true, updatedAt: 1,
        metadata: { machineId: params.machineId, path: params.directory,
          runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: {} }, connectedServices: params.connectedServices } };
      return { type: 'success', sessionId: 'own-realtime' };
    });
    sessionRpcResponse.mockResolvedValue(AgentSessionRealtimeInspectResultV1Schema.parse({
      ok: true, status: 'available', transport: 'webrtc',
    }));
    await loadConversationSession();
    const lease = createBundledConversationRuntimeHostLease();
    const target = { serverId: homeId, sessionId: 'colleague-codex' };
    try {
      const resolveBinding = lease.host.resolveAgentRealtimeVoiceConversationBinding;
      if (!resolveBinding) throw new Error('Agent realtime binding resolver is unavailable');
      await expect(resolveBinding({ provider: { pluginId: 'acme.voice', localId: 'realtime' },
        agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
        controlSessionId: target.sessionId, requestedTargetSessionAddress: target,
        settings: state.settings, connectedServices: { v: 2, bindingsByServiceId: {} },
      })).resolves.toMatchObject({ conversationSessionAddress: { sessionId: 'own-realtime' }, targetSessionAddress: target });
      expect(spawnRequests).toHaveBeenCalledWith(expect.objectContaining({ executionTarget: { serverId: homeId, machineId: 'machine-1' } }));
      expect(sessionRpcResponse.mock.calls.map(([request]) => request.sessionId)).toEqual(['own-realtime']);
    } finally { lease.revoke(); }
  });

  it('passes the selected Voice model through Home realtime composition', async () => {
    enableCodexStartupInstructionsV1();
    const agent = state.settings.voice.providers.local_conversation.config.agent;
    agent.agentSource = 'agent';
    agent.agentId = 'opencode';
    agent.rootSessionPolicy = 'continue';
    agent.chatModelSource = 'custom';
    agent.chatModelId = 'gpt-6-luna';
    state.sessions['last-local'] = { id: 'last-local', serverId: homeId, active: true, updatedAt: 20,
      metadata: { machineId: 'machine-1', path: '/Users/test/.happier/voice-agent', flavor: 'opencode',
        voiceConversationScopeV1: { v: 1, kind: 'voice_home' },
        systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true } } };
    trustedSpawnResponse.mockImplementation(async params => {
      state.sessions['realtime-home'] = { id: 'realtime-home', active: true, updatedAt: 1,
        metadata: { machineId: params.machineId, path: params.directory,
          runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: {} },
          connectedServices: params.connectedServices } };
      return { type: 'success', sessionId: 'realtime-home' };
    });
    sessionRpcResponse.mockResolvedValue(AgentSessionRealtimeInspectResultV1Schema.parse({
      ok: true, status: 'available', transport: 'webrtc',
    }));
    await loadConversationSession();
    const lease = createBundledConversationRuntimeHostLease();
    try {
      const resolveBinding = lease.host.resolveAgentRealtimeVoiceConversationBinding;
      if (!resolveBinding) throw new Error('Agent realtime binding resolver is unavailable');
      await expect(resolveBinding({ provider: { pluginId: 'acme.voice', localId: 'realtime' },
        agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
        controlSessionId: lease.host.globalVoiceSessionId, requestedTargetSessionAddress: null,
        settings: state.settings, connectedServices: { v: 2, bindingsByServiceId: {} },
      })).resolves.toMatchObject({ conversationSessionAddress: { sessionId: 'realtime-home' } });
      expect(spawnRequests).toHaveBeenCalledWith(expect.objectContaining({
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        modelSelection: expect.objectContaining({ ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'gpt-6-luna',
        } }),
      }));
    } finally { lease.revoke(); }
  });

  it('spawns a global hidden session with the exact qualified Agent backend when local ids collide', async () => {
    enableCollidingQualifiedAgentProjection();
    const connectedServices = {
      v: 2 as const,
      bindingsByServiceId: {
        'happier.agent.codex/openai-codex': {
          source: 'connected' as const,
          selection: 'profile' as const,
          profileId: 'acme-codex-work',
        },
      },
    };
    trustedSpawnResponse.mockImplementation(async (params) => {
      state.sessions['installed-codex-global'] = {
        id: 'installed-codex-global',
        serverId: homeId,
        active: true,
        updatedAt: 1,
        permissionMode: params.permissionMode,
        metadata: {
          machineId: params.machineId,
          path: params.directory,
          runtimeDescriptorV1: { v: 1, agentId: 'acme.agent.codex/codex', agent: {} },
          connectedServices: params.connectedServices,
        },
      };
      return { type: 'success', sessionId: 'installed-codex-global' };
    });
    sessionRpcResponse.mockResolvedValue({
      ok: true,
      status: 'available',
      transport: 'webrtc',
    });

    await loadConversationSession();
    const hostLease = createBundledConversationRuntimeHostLease();

    try {
      const resolveBinding = hostLease.host.resolveAgentRealtimeVoiceConversationBinding;
      if (!resolveBinding) throw new Error('Agent realtime binding resolver is unavailable');
      const bindingInput = {
        provider: {
          pluginId: 'acme.voice.codex',
          localId: 'realtime-codex',
        },
        agent: {
          pluginId: 'acme.agent.codex',
          localId: 'codex',
        },
        controlSessionId: hostLease.host.globalVoiceSessionId,
        requestedTargetSessionAddress: null,
        settings: state.settings,
        connectedServices,
      };
      await expect(resolveBinding(bindingInput)).resolves.toEqual({
        conversationSessionAddress: {
          serverId: connection.home.serverIdentityId ?? homeId,
          sessionId: 'installed-codex-global',
        },
        transcriptMode: 'native_session',
        targetSessionAddress: null,
      });
      expect(trustedSpawnResponse).toHaveBeenCalledWith(
        expect.objectContaining({
          backendTarget: {
            kind: 'backend',
            backendId: 'acme.agent.codex/codex',
          },
          connectedServices,
        }),
        expect.anything(),
      );
      expect(sessionRpcResponse).toHaveBeenLastCalledWith({
        sessionId: 'installed-codex-global', serverId: homeId,
        method: 'session.agentRealtime.inspect',
        payload: { v: 1, provider: bindingInput.provider },
      });
      sessionRpcResponse.mockResolvedValueOnce(AgentSessionRealtimeInspectResultV1Schema.parse({
        ok: false, status: 'unavailable', code: 'runtime_stale', message: 'Runtime stale', reason: 'update_required',
      }));
      await expect(resolveBinding(bindingInput)).rejects.toMatchObject({ code: 'update_required' });
    } finally {
      hostLease.revoke();
    }
  });

  it('spawns on the preferred machine and leaves carrier naming to the ordinary Session title owner', async () => {
    state.settings.voice.providers.local_conversation.config.agent.permissionIntent = 'read-only';
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();

    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe('voice-home-session');
    const { getSessionName } = await import('@/utils/sessions/sessionUtils');
    const { t } = await import('@/text');
    expect(getSessionName(storage.getState().sessions['voice-home-session']!)).toBe(t('voicePresence.title'));
    const metadata = readSessionOwnerMetadataView(storage.getState().sessions['voice-home-session']!);
    const { buildHappierSessionTitleGuidanceV1 } = await import('@happier-dev/protocol/prompts/systemPromptBaseV1');
    expect(buildHappierSessionTitleGuidanceV1({ sessionMetadata: metadata,
      settings: { codingPromptBehaviorV1: { sessionTitleUpdates: 'initial' } },
    })).toContain('change_title');
    expect(metadata?.summary).toBeUndefined();

    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    expect(await createDefaultActionExecutor().execute('session.title.set', {
      sessionId: 'voice-home-session', title: 'Plan the release',
    }, { surface: 'ui', serverId: homeId })).toMatchObject({ ok: true });
    expect(getSessionName(storage.getState().sessions['voice-home-session']!)).toBe('Plan the release');

    expect(spawnResponse).toHaveBeenCalledWith(expect.objectContaining({
      machineId: 'machine-1',
      directory: '/daemon/managed/carrier',
      permissionMode: 'read-only',
      serverId: homeId,
    }));
  });

  it('refuses an Account replacement during spawn without publishing sticky auto-target memory', async () => {
    const spawned = createDeferred<{ type: 'success'; sessionId: string }>();
    const spawnEntered = createDeferred<void>();
    spawnResponse.mockImplementation(async () => {
      spawnEntered.resolve();
      return await spawned.promise;
    });
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();

    const pending = ensureVoiceConversationSessionForVoiceHome();
    await spawnEntered.promise;
    expect(spawnResponse).toHaveBeenCalledOnce();
    storage.setState({ settingsScope: { serverId: 'server-2', accountId: 'account-2' } });
    state.sessions['voice-home-session'] = {
      id: 'voice-home-session',
      active: true,
      updatedAt: 1,
      metadata: { machineId: 'machine-1', path: '/Users/test/.happier/voice-agent' },
    };
    spawned.resolve({ type: 'success', sessionId: 'voice-home-session' });

    await expect(pending).rejects.toMatchObject({ code: 'VOICE_AGENT_SELECTION_UNAVAILABLE' });
    expect(useVoiceTargetStore.getState().autoTargetMachineByScope).toEqual({});
    expect(storage.getState().settings.voice.executionMachine).toMatchObject({ mode: 'auto', machineId: null });
  });

  it('spawns the configured external Agent through its exact projected backend target', async () => {
    enableExternalVoiceAgentProjection();
    state.settings.voice.providers.local_conversation.config.agent = {
      agentSource: 'agent',
      agentId: 'acme-voice-agent',
      agentTargetKey: 'agent:acme.voice/agent',
      agentIdentity: { pluginId: 'acme.voice', localId: 'agent' },
    };
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();

    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe('voice-home-session');

    expect(spawnResponse).toHaveBeenCalledWith(expect.objectContaining({
      machineId: 'machine-1',
      directory: '/daemon/managed/carrier',
      backendTarget: { kind: 'backend', backendId: 'acme.voice/agent' },
    }));
  });

  it('fails the voice-home spawn closed when the configured external Agent is no longer projected', async () => {
    // No machine projection carries the configured Agent: its exact selection
    // is stale/unsupported on this machine, so no spawn may silently fall back
    // to a different Agent.
    state.settings.voice.providers.local_conversation.config.agent = {
      agentSource: 'agent',
      agentId: 'acme-voice-agent',
      agentTargetKey: 'agent:acme.voice/agent',
      agentIdentity: { pluginId: 'acme.voice', localId: 'agent' },
    };
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();

    await expect(ensureVoiceConversationSessionForVoiceHome()).rejects.toMatchObject({
      code: 'VOICE_AGENT_SELECTION_UNAVAILABLE',
    });
    expect(spawnResponse).not.toHaveBeenCalled();
  });

  it('coalesces concurrent voice-home ensures while the spawn is pending', async () => {
    const spawned = createDeferred<{ type: 'success'; sessionId: string }>();
    const spawnEntered = createDeferred<void>();
    spawnResponse.mockImplementation((params: any) => {
      spawnEntered.resolve();
      state.sessions['voice-home-session'] = {
        id: 'voice-home-session',
        active: true,
        updatedAt: 1,
        metadata: {
          machineId: params.machineId,
          path: params.directory,
        },
      };
      return spawned.promise;
    });

    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    const first = ensureVoiceConversationSessionForVoiceHome();
    const second = ensureVoiceConversationSessionForVoiceHome();

    await spawnEntered.promise;
    expect(spawnResponse).toHaveBeenCalledTimes(1);

    spawned.resolve({ type: 'success', sessionId: 'voice-home-session' });

    await expect(Promise.all([first, second])).resolves.toEqual([
      'voice-home-session',
      'voice-home-session',
    ]);
  });

  it('releases one cancelled Voice Home reader while another reader completes the shared spawn', async () => {
    const spawned = createDeferred<{ type: 'success'; sessionId: string }>();
    const spawnEntered = createDeferred<void>();
    spawnResponse.mockImplementation((params: WireSpawnFixtureInput) => {
      spawnEntered.resolve();
      state.sessions['voice-home-session'] = { id: 'voice-home-session', active: true, updatedAt: 1,
        metadata: { machineId: params.machineId, path: params.directory } };
      return spawned.promise;
    });
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    const caller = new AbortController();
    let outcome = 'pending';
    const first = ensureVoiceConversationSessionForVoiceHome(null, caller.signal)
      .then(() => { outcome = 'resolved'; }, () => { outcome = 'cancelled'; });
    const second = ensureVoiceConversationSessionForVoiceHome();
    await spawnEntered.promise;
    expect(spawnResponse).toHaveBeenCalledTimes(1);
    caller.abort();
    try {
      await first;
      expect(outcome).toBe('cancelled');
      spawned.resolve({ type: 'success', sessionId: 'voice-home-session' });
      await expect(second).resolves.toBe('voice-home-session');
      await first;
      expect(spawnResponse).toHaveBeenCalledTimes(1);
    } finally {
      spawned.resolve({ type: 'success', sessionId: 'voice-home-session' });
      await Promise.allSettled([first, second]);
    }
  });

  it('releases a failed voice-home ensure so a later call can retry', async () => {
    const failedSpawn = createDeferred<{
      type: 'error';
      code: 'spawn_failed';
      retryable: true;
    }>();
    const spawnEntered = createDeferred<void>();
    spawnResponse.mockImplementationOnce(() => {
      spawnEntered.resolve();
      return failedSpawn.promise;
    });

    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    const first = ensureVoiceConversationSessionForVoiceHome();
    const second = ensureVoiceConversationSessionForVoiceHome();

    await spawnEntered.promise;
    expect(spawnResponse).toHaveBeenCalledTimes(1);

    failedSpawn.resolve({
      type: 'error',
      code: 'spawn_failed',
      retryable: true,
    });

    await expect(Promise.all([first, second])).rejects.toMatchObject({
      code: 'spawn_failed',
    });
    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe('voice-home-session');
    expect(spawnResponse).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])('keeps the connected account diagnostic through carrier creation (retryable=%s)', async retryable => {
    const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    await connection.dispose();
    await restoreAccount({ credentials: { token: createAccountTokenForTests('account-1', { currentAccount: true }) } });
    const { ConnectedServiceUxDiagnosticV1Schema } = await import('@happier-dev/protocol/connect/connectedServiceUxDiagnostics');
    const uxDiagnostic = ConnectedServiceUxDiagnosticV1Schema.parse({
      code: retryable ? 'connected_service_credential_refresh_unavailable' : 'connected_service_credential_reconnect_required',
      failurePhase: 'materialization', source: 'spawn_resume', serviceId: 'happier.agent.codex/openai-codex',
      profileId: 'voice-profile', retryable,
      suggestedActions: retryable ? ['retry', 'open_connected_accounts'] : ['reconnect_profile', 'open_connected_accounts'],
    });
    spawnResponse.mockResolvedValueOnce({ type: 'error', code: 'spawn_failed', retryable,
      launchError: { kind: 'launch_error', code: uxDiagnostic.code, message: 'PRIVATE_PROVIDER_BODY', uxDiagnostic } });
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    const rejection = await ensureVoiceConversationSessionForVoiceHome().then(() => null, (error: unknown) => error);
    expect(rejection).toMatchObject({ code: uxDiagnostic.code, message: uxDiagnostic.code, uxDiagnostic });
    expect(JSON.stringify(rejection)).not.toContain('PRIVATE_PROVIDER_BODY');
  });

  it('does not expose private raw spawn diagnostics across the canonical Action boundary', async () => {
    const errorDetail = {
      kind: 'connected_service_ux_diagnostic' as const,
      uxDiagnostic: {
        code: 'connected_service_credential_refresh_unavailable' as const,
        failurePhase: 'materialization' as const,
        source: 'spawn_resume' as const,
        serviceId: 'openai-codex',
        agentId: 'codex',
        profileId: 'voice-profile',
        retryable: true,
        suggestedActions: ['retry', 'open_connected_accounts'] as const,
        diagnostics: {
          reason: 'spawn_preflight',
          status: 'refresh_failed',
          category: 'network_error',
        },
      },
    };
    spawnResponse.mockRejectedValueOnce(Object.assign(new Error('private connected-service credential refresh transport detail'), { errorDetail }));

    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();

    const rejection = await ensureVoiceConversationSessionForVoiceHome().then(
      () => null,
      (error: unknown) => error,
    );
    expect(rejection).toMatchObject({ code: 'VOICE_CONVERSATION_SPAWN_PENDING', message: 'voice_conversation_spawn_pending' });
    expect(rejection).not.toHaveProperty('errorDetail');
    expect(JSON.stringify(rejection)).not.toContain('private connected-service credential refresh transport detail');
  });

  it('continues the explicitly selected absolute-directory conversation despite a home-relative current recipe', async () => {
    state.machines['machine-1'].metadata = {
      homeDir: '/Users/test',
    };
    state.authoringMemory!.recentMachinePaths = [{
      machineId: 'machine-1',
      path: '~/repo',
    }];
    state.sessions['absolute-voice-home-session'] = {
      id: 'absolute-voice-home-session',
      active: true,
      updatedAt: 10,
      metadata: {
        machineId: 'machine-1',
        path: '/Users/test/repo',
        voiceConversationScopeV1: { v: 1, kind: 'voice_home' },
        systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
      },
    };

    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();

    let prepared: { newlyCreated: boolean; hydratedInCurrentAttempt: boolean } | undefined;
    await expect(ensureVoiceConversationSessionForVoiceHome(null, undefined, {
      kind: 'continue', conversationSessionAddress: { serverId: homeId, sessionId: 'absolute-voice-home-session' },
    }, undefined, undefined, { onPrepared: preparation => { prepared = preparation; } })).resolves.toBe('absolute-voice-home-session');
    expect(spawnResponse).not.toHaveBeenCalled();
    expect(resumeResponse).not.toHaveBeenCalled();
    expect(prepared).toEqual({ newlyCreated: false, hydratedInCurrentAttempt: true });
  });

  it('keeps Home carrier creation independent of recent project paths with an explicit creation key', async () => {
    state.machines['machine-1'].metadata = {
      homeDir: '/Users/test',
    };
    state.authoringMemory!.recentMachinePaths = [{
      machineId: 'machine-1',
      path: '~/repo',
    }];

    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();

    await expect(ensureVoiceConversationSessionForVoiceHome(null, undefined, {
      kind: 'new', creationKey: 'ui-session-attempt-home-relative',
    })).resolves.toBe('voice-home-session');
    expect(spawnResponse).toHaveBeenCalledWith(expect.objectContaining({
      directory: '/daemon/managed/carrier',
      userAttemptId: 'ui-session-attempt-home-relative',
    }));
  });

  it('preserves the typed metadata failure with only a sanitized compensation identity when retirement also fails', async () => {
    const retirementFailure = new Error('private provider retirement payload');
    omitCommittedVoiceBirth = true;
    metadataPatchResponse.mockRejectedValue(retirementFailure);

    const {
      ensureVoiceConversationSessionForVoiceHome,
      VoiceConversationSessionMetadataCommitError,
    } = await loadConversationSession();

    const failedEnsure = await ensureVoiceConversationSessionForVoiceHome().then(
      () => null,
      (error: unknown) => error,
    );

    expect(failedEnsure).toBeInstanceOf(VoiceConversationSessionMetadataCommitError);
    expect(failedEnsure).toMatchObject({
      code: 'VOICE_CONVERSATION_METADATA_COMMIT_FAILED',
      sessionId: 'voice-home-session',
      compensationFailureCode: 'VOICE_CONVERSATION_RETIREMENT_FAILED',
    });
    expect(failedEnsure).toHaveProperty('reason', 'birth_metadata_missing');
    expect(JSON.stringify(failedEnsure)).not.toContain(retirementFailure.message);
  });

  it('refuses to open Voice when the committed carrier lacks its birth metadata', async () => {
    omitCommittedVoiceBirth = true;
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    const rejection = await ensureVoiceConversationSessionForVoiceHome().then(
      () => null,
      (error: unknown) => error,
    );
    expect(rejection).toMatchObject({ code: 'VOICE_CONVERSATION_METADATA_COMMIT_FAILED', sessionId: 'voice-home-session', reason: 'birth_metadata_missing' });
  });

  it('finalizes a fresh global carrier by exact address when it is absent from the ordinary Session list', async () => {
    spawnResponse.mockImplementation(async (params: WireSpawnFixtureInput) => {
      state.sessions['voice-home-session'] = {
        id: 'voice-home-session', active: true, updatedAt: 1, metadataLayoutVersion: 1,
        metadata: { machineId: params.machineId, path: params.directory },
      };
      return { type: 'success', sessionId: 'voice-home-session' };
    });
    sessionListWireOverride = { sessions: [], hasNext: false, nextCursor: null };
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();

    const refreshCount = listResponse.mock.calls.length;
    const result = await ensureVoiceConversationSessionForVoiceHome().catch((error: unknown) => error);
    // Only the question whether there is a conversation to continue; the new one isn't looked up there.
    expect(listResponse.mock.calls.length - refreshCount).toBe(1);
    expect(spawnResponse).toHaveBeenCalled();
    expect(result).toBe('voice-home-session');

    const carrier = storage.getState().sessions['voice-home-session'];
    expect(carrier?.serverId).toBe(homeId);
    expect(readSessionOwnerMetadataView(carrier!)).toMatchObject({
      machineId: 'machine-1',
      systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
      voiceConversationScopeV1: { v: 1, kind: 'voice_home' },
    });
    expect(sessionDetailResponse).toHaveBeenCalledWith('voice-home-session', { serverId: homeId });
  });

  it.each([
    [404, 'Session not found', 'missing', 'not_found'],
    [503, 'Service unavailable', 'retryable_failure', 'http_error'],
  ] as const)('settles carrier Start after a %s metadata read without waiting for a push', async (status, error, kind, errorCode) => {
    spawnResponse.mockImplementation(async () => {
      state.sessions['voice-home-session'] = { id: 'voice-home-session', active: true, updatedAt: 1, metadata: null };
      return { type: 'success', sessionId: 'voice-home-session' };
    });
    sessionDetailResponse.mockImplementation(async (id: string) => id === 'voice-home-session'
      ? Response.json({ error }, { status })
      : undefined);
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    const controller = new AbortController();
    const start = ensureVoiceConversationSessionForVoiceHome(null, controller.signal).catch((error: unknown) => error);
    try {
      let outcome: unknown;
      void start.then(result => { outcome = result; });
      await vi.waitFor(() => {
        expect(outcome).toMatchObject({ reason: 'session_refresh_failed' });
        expect((outcome as Error).cause).toMatchObject({ kind, errorCode, sessionId: 'voice-home-session' });
      }, { timeout: 3000 });
    } finally {
      controller.abort();
      await start;
    }
  });

  function deferCarrierMetadataToPush() {
    const reading = createDeferred<void>();
    const release = createDeferred<void>();
    sessionDetailResponse.mockImplementationOnce(async () => {
      reading.resolve();
      await release.promise;
      return Response.json({ error: 'Superseded metadata read' }, { status: 503 });
    });
    return async (start: Promise<unknown>) => {
      await Promise.race([reading.promise, start]);
      const { sync } = await import('@/sync/sync');
      const options = { serverId: homeId, hydrateMessages: false } as const;
      const joined = sync.ensureSessionVisibleForMessageRoute('voice-home-session', options);
      const fresh = sync.ensureSessionVisibleForMessageRoute('voice-home-session', { ...options, fresh: true });
      release.resolve();
      await expect(joined).resolves.toMatchObject({ kind: 'awaiting_push' });
      await fresh;
    };
  }

  it('uses delayed pushed exact-Home metadata once without polling after by-id ensure', async () => {
    spawnResponse.mockImplementation(async () => {
      state.sessions['voice-home-session'] = {
        id: 'voice-home-session',
        active: true,
        updatedAt: 1,
        metadata: null,
      };
      return { type: 'success', sessionId: 'voice-home-session' };
    });

    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();

    const polls: number[] = [];
    const waitForSupersededRead = deferCarrierMetadataToPush();
    const schedule = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation((...args: Parameters<typeof setTimeout>) => {
      const delay = args[1];
      if (delay === 100 && new Error().stack?.includes('voiceConversationSession.ts')) polls.push(delay);
      return schedule(...args);
    });
    const pending = ensureVoiceConversationSessionForVoiceHome();
    let settled = false;
    void pending.then(() => { settled = true; }, () => { settled = true; });
    await waitForSupersededRead(pending);
    // An identically named Session on another Home is not this Start's fact.
    const carrier = storage.getState().sessions['voice-home-session']!;
    storage.setState({ sessions: { ...storage.getState().sessions, 'voice-home-session': {
      ...carrier, serverId: 'wrong-home', metadata: { path: '/wrong', host: 'wrong', machineId: 'machine-1' },
    } } });
    await Promise.resolve();
    expect(settled).toBe(false);
    const request = SessionSpawnNewInputV2Schema.parse(spawnRequests.mock.calls[0]?.[0]);
    const metadata = { path: '/Users/test/.happier/voice-agent', host: 'voice.test', machineId: 'machine-1', flavor: 'codex',
      ...buildVoiceConversationBirthMetadataV1(sessionCreationCorrespondence(request).recipe) };
    state.sessions['voice-home-session'].metadata = metadata;
    sessionRecords.set('voice-home-session', sessionWireRecord(createSessionFixture({ id: 'voice-home-session', serverId: homeId, metadata })));
    storage.setState({ sessions: { ...storage.getState().sessions, 'voice-home-session': { ...carrier, serverId: homeId, metadata } } });
    await expect(pending).resolves.toBe('voice-home-session');
    expect(spawnResponse).toHaveBeenCalledTimes(1);
    expect(polls).toEqual([]);
  });

  it('End cancels an unresolved metadata wait without later finalization', async () => {
    spawnResponse.mockImplementation(async (input: WireSpawnFixtureInput) => {
      state.sessions['voice-home-session'] = { id: 'voice-home-session', active: true, updatedAt: 1,
        metadata: spawnResponse.mock.calls.length === 1 ? null
          : { path: input.directory, host: 'voice.test', machineId: input.machineId, flavor: 'codex' } };
      return { type: 'success', sessionId: 'voice-home-session' };
    });
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    const waitForSupersededRead = deferCarrierMetadataToPush();
    const controller = new AbortController();
    const pending = ensureVoiceConversationSessionForVoiceHome(null, controller.signal);
    await waitForSupersededRead(pending);
    const cancelled = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    await cancelled;
    // The abandoned wait never receives its missing push. A new Start must
    // still reach creation and finalize using that new request's owner facts.
    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe('voice-home-session');
    expect(spawnResponse).toHaveBeenCalledTimes(2);
    expect(metadataPatchStatuses).toEqual([]);
  });

  it('lets a raw online machine record reach the authoritative spawn operation without UI-only readiness projection', async () => {
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();

    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe('voice-home-session');
    expect(spawnResponse).toHaveBeenCalledWith(expect.objectContaining({
      machineId: 'machine-1',
      directory: '/daemon/managed/carrier',
      serverId: homeId,
    }));
  });

  it('preserves the typed launch refusal without exposing its diagnostic message', async () => {
    spawnResponse.mockResolvedValue({
      type: 'error',
      code: 'spawn_failed',
      retryable: true,
      launchError: {
        kind: 'launch_error',
        code: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
        message: 'private credential transport detail',
      },
    });

    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    await expect(ensureVoiceConversationSessionForVoiceHome()).rejects.toMatchObject({
      code: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      message: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
    });
  });

  it('surfaces the authoritative spawn operation failure for a raw online machine record', async () => {
    spawnResponse.mockResolvedValue({
      type: 'error',
      code: 'spawn_failed',
      retryable: true,
    });

    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();

    await expect(ensureVoiceConversationSessionForVoiceHome()).rejects.toMatchObject({
      code: 'spawn_failed',
      message: 'spawn_failed',
    });
    expect(spawnResponse).toHaveBeenCalledTimes(1);
  });

  it('routes recent voice-home spawn targets through active machine replacements', async () => {
    state.authoringMemory!.recentMachinePaths = [{
      machineId: 'machine-old',
      path: '/Users/test/.happier/voice-agent',
    }];
    state.machines = {
      'machine-old': {
        id: 'machine-old',
        active: false,
        replacedByMachineId: 'machine-new',
        replacedAt: 123,
        metadata: {},
      },
      'machine-new': {
        id: 'machine-new',
        active: true,
        metadata: {},
      },
    };

    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();

    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe('voice-home-session');

    expect(spawnResponse).toHaveBeenCalledWith(expect.objectContaining({
      machineId: 'machine-new',
      directory: '/daemon/managed/carrier',
      serverId: homeId,
    }));
  });

  it('trims the configured agent id before choosing the spawned voice-home agent', async () => {
    state.settings.lastUsedAgent = 'claude';
    state.settings.voice.providers.local_conversation.config.agent.agentSource = 'agent';
    state.settings.voice.providers.local_conversation.config.agent.agentId = ' codex ';

    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();

    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe('voice-home-session');

    expect(spawnResponse).toHaveBeenCalledWith(expect.objectContaining({
      backendTarget: {
        kind: 'backend',
        backendId: 'codex',
      },
    }));
  });

  it('spawns the voice home on an externally installed configured Agent', async () => {
    enableExternalVoiceAgentProjection();
    state.settings.lastUsedAgent = 'claude';
    state.settings.voice.providers.local_conversation.config.agent.agentSource = 'agent';
    state.settings.voice.providers.local_conversation.config.agent.agentId = 'acme-voice-agent';

    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();

    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe('voice-home-session');

    expect(spawnRequests).toHaveBeenCalledWith(
      expect.objectContaining({
        agentTarget: {
          kind: 'agent',
          identity: { pluginId: 'acme.voice', localId: 'agent' },
        },
      }),
    );
    expect(spawnResponse).toHaveBeenCalledWith(expect.objectContaining({
      backendTarget: {
        kind: 'backend',
        backendId: 'acme.voice/agent',
      },
    }));
  });

  it('does not treat the legacy customAcp voice-home fallback as permission to select a plugin backend from merged projection truth', async () => {
    state.settings.lastUsedAgent = 'customAcp';
    projectionResponse.mockResolvedValue({
      supported: true,
      projection: PluginProjectionV2Schema.parse({
        v: 2,
        generation: 1,
        agentsById: {
          'acme.review.provider': {
            id: 'acme.review.provider',
            title: 'Acme Review Provider',
            channel: 'plugin',
            isBuiltIn: false,
            providerOwnedEnvironmentKeys: [],
            settingsBackendId: 'acme.review.backend',
          },
        },
      }),
    });

    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();

    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe('voice-home-session');

    expect(projectionResponse).toHaveBeenCalledWith('machine-1', expect.objectContaining({
      serverId: homeId,
    }));
    expect(spawnResponse).toHaveBeenCalledWith(expect.objectContaining({
      backendTarget: {
        kind: 'backend',
        backendId: 'claude',
      },
    }));
  });

  it('keeps a stale configured Agent selection for repair without silently launching a bundled Agent', async () => {
    state.settings.lastUsedAgent = 'codex';
    state.settings.lastUsedBackendTarget = { kind: 'configuredAcpBackend', backendId: 'stale-review-bot' };
    spawnResponse.mockResolvedValue({ type: 'error', code: 'incompatible_target', retryable: false });

    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();

    await expect(ensureVoiceConversationSessionForVoiceHome()).rejects.toMatchObject({ code: 'incompatible_target' });
    expect(spawnRequests).toHaveBeenCalledWith(expect.objectContaining({
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' },
        definitionId: 'stale-review-bot' },
    }));
    expect(readLastUsedBackendSelection(storage.getState().settingsScope).lastUsedBackendTarget).toMatchObject({
      kind: 'agent', definitionId: 'stale-review-bot',
    });
  });

  it('uses the fixed machine target when the target mode is padded', async () => {
    state.machines['machine-2'] = {
      id: 'machine-2',
      active: true,
      metadata: {
        happyHomeDir: '/Users/fixed/.happier/',
      },
    };
    state.settings.voice.executionMachine = {
      mode: ' fixed ',
      machineId: ' machine-2 ',
    };

    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();

    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe('voice-home-session');

    expect(spawnResponse).toHaveBeenCalledWith(expect.objectContaining({
      machineId: 'machine-2',
      directory: '/daemon/managed/carrier',
      serverId: homeId,
    }));
  });

  it('reuses visible lookup metadata while waiting for a freshly spawned voice home session to hydrate', async () => {
    spawnResponse.mockImplementation(async () => {
      state.sessions['voice-home-session'] = {
        id: 'voice-home-session',
        active: true,
        updatedAt: 1,
        metadata: null,
      };
      return { type: 'success', sessionId: 'voice-home-session' };
    });
    const publishVisibleSession = async () => {
      state.sessionListRowsByServerId = {
        ...(state.sessionListRowsByServerId ?? {}),
        [homeId]: {
          ...(state.sessionListRowsByServerId?.[homeId] ?? {}),
          'voice-home-session': {
            id: 'voice-home-session',
            active: true,
            updatedAt: 1,
            presence: 'online',
            metadata: {
              machineId: 'machine-1',
              path: '/Users/test/.happier/voice-agent',
              voiceConversationScopeV1: {
                v: 1,
                kind: 'voice_home',
              },
              systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
            },
          },
        },
      };
      state.ordinarySessionListMembershipByServerId = {
        ...(state.ordinarySessionListMembershipByServerId ?? {}),
        [homeId]: ['voice-home-session'],
      };
      state.sessionListIndexByServerId = {
        ...(state.sessionListIndexByServerId ?? {}),
        [homeId]: [
          { type: 'session', sessionId: 'voice-home-session', serverId: homeId, serverName: 'Server 1' },
        ],
      };
      // The server now has this hydrated row. Both census and exact batch
      // reads expose it, replacing the earlier metadata-null spawn record.
      sessionRecords.delete('voice-home-session');
    };
    listResponse.mockImplementation(publishVisibleSession);
    sessionDetailResponse.mockImplementation(publishVisibleSession);

    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    const pending = ensureVoiceConversationSessionForVoiceHome();

    await expect(pending).resolves.toBe('voice-home-session');
    expect(spawnResponse).toHaveBeenCalledWith(expect.objectContaining({
      machineId: 'machine-1',
      directory: '/daemon/managed/carrier',
      serverId: homeId,
    }));
  });

  it('uses the sticky Machine without requiring a client-resolved Voice home directory', async () => {
    useVoiceTargetStore.getState().rememberAutoTargetMachine(state.settingsScope!, 'stale-machine');
    state.machines['stale-machine'] = {
      id: 'stale-machine',
      active: true,
      metadata: {},
    };

    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();

    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe('voice-home-session');
    expect(spawnRequests).toHaveBeenCalledWith(expect.objectContaining({
      executionTarget: { serverId: homeId, machineId: 'stale-machine' },
      directory: { kind: 'managed' },
    }));
  });

  it('fails closed instead of roaming when the sticky auto target is inactive', async () => {
    useVoiceTargetStore.getState().rememberAutoTargetMachine(state.settingsScope!, 'stale-machine');
    state.machines['stale-machine'] = {
      id: 'stale-machine',
      active: false,
      metadata: {
        happyHomeDir: '/Users/stale/.happier',
      },
    };

    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();

    await expect(ensureVoiceConversationSessionForVoiceHome()).rejects.toMatchObject({
      code: 'VOICE_AGENT_TARGET_MACHINE_OFFLINE',
    });
    expect(spawnResponse).not.toHaveBeenCalled();
  });

  it('keeps host-global auto selection independent from the focused session after handoff', async () => {
    state.machines['machine-target'] = {
      id: 'machine-target',
      active: true,
      metadata: {
        happyHomeDir: '/Users/target/.happier',
        host: 'target.local',
      },
    };
    state.machines['machine-stale'] = {
      id: 'machine-stale',
      active: false,
      replacedByMachineId: 'machine-target',
      replacedAt: 123,
      metadata: {
        host: 'source.local',
      },
    };
    state.sessions['focus-session'] = {
      id: 'focus-session',
      active: true,
      updatedAt: 5,
      metadata: {
        machineId: 'machine-stale',
        path: '/Users/test/workspace/rebound',
        homeDir: '/Users/test',
        host: 'source.local',
      },
    };

    useVoiceTargetStore.setState({ primaryActionSessionAddress: { serverId: 'server-a', sessionId: 'focus-session' }, lastFocusedSessionAddress: null });

    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();

    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe('voice-home-session');

    expect(spawnResponse).toHaveBeenCalledWith(expect.objectContaining({
      machineId: 'machine-1',
      directory: '/daemon/managed/carrier',
      serverId: homeId,
    }));
  });

  it('continues an explicit voice-home identity using fresh visible owner metadata', async () => {
    state.sessions['voice-home-session'] = {
      id: 'voice-home-session',
      active: true,
      updatedAt: 10,
      metadata: {
        machineId: 'machine-stale',
        path: '/Users/test/.happier/voice-agent-old',
        voiceAgentRunV1: {
          v: 1, runId: 'run-retired', backendId: 'codex', resumeHandle: null,
          updatedAtMs: 1, transcriptContractVersion: 2,
        },
        voiceConversationScopeV1: {
          v: 1,
          kind: 'voice_home',
        },
        systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
      },
    };
    state.sessionListRowsByServerId = {
      ...(state.sessionListRowsByServerId ?? {}),
      [homeId]: {
        ...(state.sessionListRowsByServerId?.[homeId] ?? {}),
        'voice-home-session': {
          id: 'voice-home-session',
          active: true,
          updatedAt: 10,
          presence: 'online',
          metadata: {
            machineId: 'machine-1',
            path: '/Users/test/.happier/voice-agent',
            voiceConversationScopeV1: {
              v: 1,
              kind: 'voice_home',
            },
            systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
          },
        },
      },
    };
    state.ordinarySessionListMembershipByServerId = {
      ...(state.ordinarySessionListMembershipByServerId ?? {}),
      [homeId]: ['voice-home-session'],
    };
    state.sessionListIndexByServerId = {
      ...(state.sessionListIndexByServerId ?? {}),
      [homeId]: [
        { type: 'session', sessionId: 'voice-home-session', serverId: homeId, serverName: 'Server 1' },
      ],
    };

    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    // Only this App's copy is stale: the Home already answers with the Machine that runs the conversation now.
    state.sessions['voice-home-session'].metadata = state.sessionListRowsByServerId[homeId]['voice-home-session'].metadata;

    await expect(ensureVoiceConversationSessionForVoiceHome(null, undefined, {
      kind: 'continue', conversationSessionAddress: { serverId: homeId, sessionId: 'voice-home-session' },
    })).resolves.toBe('voice-home-session');
    expect(spawnResponse).not.toHaveBeenCalled();
  });

  it('continues the explicit compatible voice-home identity without inspecting a newer candidate', async () => {
    enableCodexStartupInstructionsV1();
    state.sessions['newer-incompatible'] = {
      id: 'newer-incompatible',
      active: true,
      updatedAt: 20,
      metadata: {
        machineId: 'machine-1',
        path: '/Users/test/.happier/voice-agent',
        flavor: 'codex',
        connectedServices: {
          v: 2,
          bindingsByServiceId: {
            'happier.voice.openai/openai': {
              source: 'connected',
              selection: 'profile',
              profileId: 'realtime-work',
            },
          },
        },
        voiceConversationScopeV1: { v: 1, kind: 'voice_home' },
        systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
        voiceAgentStartupInstructionsV1: globalVoiceStartupInstructionsMarker,
      },
      permissionMode: 'read-only',
    };
    state.sessions['older-compatible'] = {
      id: 'older-compatible',
      active: true,
      updatedAt: 10,
      metadata: {
        machineId: 'machine-1',
        path: '/Users/test/.happier/voice-agent',
        flavor: 'codex',
        connectedServices: {
          v: 2,
          bindingsByServiceId: {
            'happier.voice.openai/openai': {
              source: 'connected',
              selection: 'profile',
              profileId: 'realtime-work',
            },
          },
        },
        voiceConversationScopeV1: { v: 1, kind: 'voice_home' },
        systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
        voiceAgentStartupInstructionsV1: globalVoiceStartupInstructionsMarker,
      },
      permissionMode: 'read-only',
    };

    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();

    await expect(ensureVoiceConversationSessionForVoiceHome({
      backendTarget: { kind: 'backend', backendId: 'codex' },
      connectedServices: {
        v: 2,
        bindingsByServiceId: {
          'happier.voice.openai/openai': {
            source: 'connected',
            selection: 'profile',
            profileId: 'realtime-work',
          },
        },
      },
      permissionIntent: 'read-only',
      coldResumeStartupInstructionsEffective: true,
    }, undefined, { kind: 'continue', conversationSessionAddress: { serverId: homeId, sessionId: 'older-compatible' } })).resolves.toBe('older-compatible');

    expect(spawnResponse).not.toHaveBeenCalled();
    expect(trustedSpawnResponse).not.toHaveBeenCalled();
  });

  it.each([true, false])('continues a native conversation with unproven cold-resume startup delivery only while active=%s', async active => {
    enableCodexStartupInstructionsV1();
    state.sessions['unproven-cold-resume'] = {
      id: 'unproven-cold-resume',
      active,
      updatedAt: 20,
      metadata: {
        machineId: 'machine-1',
        path: '/Users/test/.happier/voice-agent',
        flavor: 'codex',
        voiceConversationScopeV1: { v: 1, kind: 'voice_home' },
        systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
        voiceAgentStartupInstructionsV1: globalVoiceStartupInstructionsMarker,
      },
      permissionMode: 'read-only',
    };

    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();

    const ensured = ensureVoiceConversationSessionForVoiceHome({
      backendTarget: { kind: 'backend', backendId: 'codex' },
      permissionIntent: 'read-only',
      coldResumeStartupInstructionsEffective: false,
    }, undefined, { kind: 'continue', conversationSessionAddress: { serverId: homeId, sessionId: 'unproven-cold-resume' } });
    if (active) {
      await expect(ensured).resolves.toBe('unproven-cold-resume');
      expect(resumeResponse).not.toHaveBeenCalled(); // W4A-03: active reachable carrier uses lazy recovery.
    } else {
      await expect(ensured).rejects.toMatchObject({ code: 'VOICE_AGENT_STARTUP_INSTRUCTIONS_UNSUPPORTED' });
      expect(resumeResponse).not.toHaveBeenCalled();
    }
    expect(trustedSpawnResponse).not.toHaveBeenCalled();
    expect(spawnResponse).not.toHaveBeenCalled();
  });

  it('R43 refuses a rejoined Agent-realtime carrier when cold-resume instruction delivery is unproven', async () => {
    enableCodexStartupInstructionsV1();
    const create = trustedSpawnResponse.getMockImplementation()!;
    trustedSpawnResponse.mockImplementation(async (...args) => ({ ...await create(...args), disposition: 'rejoined' }));
    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();
    await expect(ensureVoiceConversationSessionForVoiceHome({
      backendTarget: { kind: 'backend', backendId: 'codex' },
      permissionIntent: 'read-only',
      coldResumeStartupInstructionsEffective: false,
    })).rejects.toMatchObject({ code: 'VOICE_AGENT_STARTUP_INSTRUCTIONS_UNSUPPORTED' });
    expect(resumeResponse).not.toHaveBeenCalled();
  });

  it('refuses exact native continuation with a stale connected-account binding', async () => {
    enableCodexStartupInstructionsV1();
    state.sessions['wrong-account'] = {
      id: 'wrong-account',
      active: true,
      updatedAt: 20,
      metadata: {
        machineId: 'machine-1',
        path: '/Users/test/.happier/voice-agent',
        flavor: 'codex',
        connectedServices: {
          v: 2,
          bindingsByServiceId: {
            'happier.voice.openai/openai': {
              source: 'connected',
              selection: 'profile',
              profileId: 'realtime-old',
            },
          },
        },
        voiceConversationScopeV1: { v: 1, kind: 'voice_home' },
        systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
        voiceAgentStartupInstructionsV1: globalVoiceStartupInstructionsMarker,
      },
      permissionMode: 'safe-yolo',
    };

    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();

    await expect(ensureVoiceConversationSessionForVoiceHome({
      backendTarget: { kind: 'backend', backendId: 'codex' },
      connectedServices: {
        v: 2,
        bindingsByServiceId: {
          'happier.voice.openai/openai': {
            source: 'connected',
            selection: 'profile',
            profileId: 'realtime-work',
          },
        },
      },
      permissionIntent: 'safe-yolo',
      coldResumeStartupInstructionsEffective: false,
    }, undefined, { kind: 'continue', conversationSessionAddress: { serverId: homeId, sessionId: 'wrong-account' } })).rejects.toMatchObject({
      code: 'VOICE_AGENT_STARTUP_INSTRUCTIONS_UNSUPPORTED',
    });

    expect(trustedSpawnResponse).not.toHaveBeenCalled();
    expect(resumeResponse).not.toHaveBeenCalled();
  });

  it.each(['wrong-backend', 'wrong-permission'])('refuses exact native continuation of %s before facet inspection', async sessionId => {
    enableCodexStartupInstructionsV1();
    state.sessions['wrong-backend'] = {
      id: 'wrong-backend',
      active: true,
      updatedAt: 30,
      metadata: {
        machineId: 'machine-1',
        path: '/Users/test/.happier/voice-agent',
        flavor: 'claude',
        voiceConversationScopeV1: { v: 1, kind: 'voice_home' },
        systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
        voiceAgentStartupInstructionsV1: globalVoiceStartupInstructionsMarker,
      },
      permissionMode: 'read-only',
    };
    state.sessions['wrong-permission'] = {
      id: 'wrong-permission',
      active: true,
      updatedAt: 20,
      metadata: {
        machineId: 'machine-1',
        path: '/Users/test/.happier/voice-agent',
        flavor: 'codex',
        permissionMode: 'yolo',
        voiceConversationScopeV1: { v: 1, kind: 'voice_home' },
        systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
        voiceAgentStartupInstructionsV1: globalVoiceStartupInstructionsMarker,
      },
      permissionMode: 'yolo',
    };

    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();

    await expect(ensureVoiceConversationSessionForVoiceHome({
      backendTarget: { kind: 'backend', backendId: 'codex' },
      permissionIntent: 'read-only',
      coldResumeStartupInstructionsEffective: false,
    }, undefined, { kind: 'continue', conversationSessionAddress: { serverId: homeId, sessionId } })).rejects.toMatchObject({
      code: 'VOICE_AGENT_STARTUP_INSTRUCTIONS_UNSUPPORTED',
    });

    expect(trustedSpawnResponse).not.toHaveBeenCalled();
    expect(resumeResponse).not.toHaveBeenCalled();
  });


  it('continues an explicitly selected released voice_carrier home Session without replacement', async () => {
    state.sessions['legacy-voice-home-session'] = {
      id: 'legacy-voice-home-session',
      active: true,
      updatedAt: 10,
      metadata: {
        machineId: 'machine-1',
        path: '/Users/test/.happier/voice-agent',
        systemSessionV1: { v: 1, key: 'voice_carrier', hidden: true },
      },
    };

    const {
      ensureVoiceConversationSessionForVoiceHome,
    } = await loadConversationSession();
    const pending = ensureVoiceConversationSessionForVoiceHome(null, undefined, {
      kind: 'continue', conversationSessionAddress: { serverId: homeId, sessionId: 'legacy-voice-home-session' },
    });

    await expect(pending).resolves.toBe('legacy-voice-home-session');
    expect(spawnResponse).not.toHaveBeenCalled();
    expect(readSessionOwnerMetadataView(storage.getState().sessions['legacy-voice-home-session']!)).toMatchObject({
      systemSessionV1: { v: 1, key: 'voice_carrier', hidden: true },
    });
  });

  it('leaves an unrelated externally linked legacy Session untouched when starting a new conversation', async () => {
    useVoiceTargetStore.setState({ primaryActionSessionAddress: null, lastFocusedSessionAddress: null });
    state.sessions['legacy-session'] = {
      id: 'legacy-session',
      active: false,
      updatedAt: 10,
      metadata: {
        machineId: 'machine-1',
        path: '/Users/test/.happier/voice-agent',
        externalSessionV1: {
          v: 1, agentId: 'codex', machineId: 'machine-1', remoteSessionId: 'remote-legacy',
          source: { kind: 'codexHome', home: 'user' },
        },
        voiceConversationScopeV1: { v: 1, kind: 'voice_home' },
        systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
      },
    };

    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();

    await expect(ensureVoiceConversationSessionForVoiceHome()).resolves.toBe('voice-home-session');

    // Ordinary Sync may upgrade the owner envelope; starting Voice must not
    // retire this unrelated Session or erase its external execution identity.
    expect(readSessionOwnerMetadataView(storage.getState().sessions['legacy-session']!)).toMatchObject({
      externalSessionV1: { remoteSessionId: 'remote-legacy' },
      systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
    });
  });

  it('does not recover a timed-out voice home spawn by scanning unrelated late sessions', async () => {
    spawnResponse.mockResolvedValue({
      type: 'pending',
      retryWithSameCreationKey: true,
      outcome: 'unknown',
    });
    listResponse.mockImplementation(async () => {
      state = {
        ...state,
        sessions: {
          ...state.sessions,
          'late-session': {
            id: 'late-session',
            active: true,
            updatedAt: 2,
            metadata: null,
          },
        },
      };
    });
    sessionDetailResponse.mockImplementation(async (sessionId: string) => {
      if (sessionId !== 'late-session') return;
      const nextRowsByServerId = {
        ...(state.sessionListRowsByServerId ?? {}),
        [homeId]: {
          ...(state.sessionListRowsByServerId?.[homeId] ?? {}),
          'late-session': {
            id: 'late-session',
            active: true,
            updatedAt: 2,
            presence: 'online',
            metadata: {
              machineId: 'machine-1',
              path: '/Users/test/.happier/voice-agent',
              voiceConversationScopeV1: {
                v: 1,
                kind: 'voice_home',
              },
              systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
            },
          },
        },
      };
      const nextIndexByServerId = {
        ...(state.sessionListIndexByServerId ?? {}),
        [homeId]: [
          { type: 'session' as const, sessionId: 'late-session', serverId: homeId, serverName: 'Server 1' },
        ],
      };
      state = {
        ...state,
        sessionListRowsByServerId: nextRowsByServerId,
        ordinarySessionListMembershipByServerId: {
          ...(state.ordinarySessionListMembershipByServerId ?? {}),
          [homeId]: ['late-session'],
        },
        sessionListIndexByServerId: nextIndexByServerId,
      };
    });

    const { ensureVoiceConversationSessionForVoiceHome } = await loadConversationSession();

    const selection = { kind: 'new' as const, creationKey: 'ui-session-attempt-timeout-home' };
    await expect(ensureVoiceConversationSessionForVoiceHome(null, undefined, selection)).rejects.toMatchObject({
      code: 'VOICE_CONVERSATION_SPAWN_PENDING',
    });
    await expect(ensureVoiceConversationSessionForVoiceHome(null, undefined, selection)).rejects.toMatchObject({
      code: 'VOICE_CONVERSATION_SPAWN_PENDING',
    });
    expect(spawnResponse.mock.calls[0]?.[0]).not.toHaveProperty('spawnAttemptKey');
    expect(spawnResponse.mock.calls[1]?.[0]).not.toHaveProperty('spawnAttemptKey');
    expect(spawnRequests.mock.calls[0]?.[0].creationKey).toBe(spawnRequests.mock.calls[1]?.[0].creationKey);
    expect(spawnRequests).toHaveBeenCalledTimes(2);
    // Account bootstrap may hydrate that row independently; unresolved create
    // custody must never adopt it or resume its runtime as this conversation.
    expect(resumeResponse).not.toHaveBeenCalled();
  });
});

describe('ensureVoiceConversationSessionForSessionRoot', () => {
  beforeEach(async () => {
    clearDaemonMergedProjectionCacheForTests();
    spawnResponse.mockReset();
    trustedSpawnResponse.mockReset();
    spawnRequests.mockReset();
    listResponse.mockReset();
    metadataPatchResponse.mockReset();
    sessionDetailResponse.mockReset();
    resumeResponse.mockReset();
    resumeResponse.mockImplementation(async ({ payload }) => ({ type: 'success', sessionId: payload.sessionId }));
    projectionResponse.mockReset();
    projectionResponse.mockResolvedValue({ supported: false, reason: 'not-supported' });

    state = {
      settings: {
        lastUsedAgent: 'codex',
        voice: {
          executionMachine: { mode: 'auto', machineId: null },
          providers: {
            local_conversation: { schemaVersion: 1, config: {
              agent: {
                agentSource: 'session',
                voiceHomeSubdirName: 'voice-agent',
              },
            } },
          },
        },
      },
      machines: {
        'machine-stale': {
          id: 'machine-stale',
          active: false,
          replacedByMachineId: 'machine-target',
          replacedAt: 123,
          metadata: {
            host: 'source.local',
          },
        },
        'machine-target': {
          id: 'machine-target',
          active: true,
          metadata: {
            happyHomeDir: '/Users/target/.happier',
            host: 'target.local',
          },
        },
      },
      sessions: {},
      sessionListRowsByServerId: {},
      ordinarySessionListMembershipByServerId: {},
      sessionListIndexByServerId: {},
      concurrentSessionListCacheByServerId: {},
    };

    spawnResponse.mockImplementation(async (params: any) => {
      state.sessions['voice-root-session'] = {
        id: 'voice-root-session',
        active: true,
        updatedAt: 1,
        metadata: {
          machineId: params.machineId,
          path: params.directory,
        },
      };
      return { type: 'success', sessionId: 'voice-root-session' };
    });

    metadataPatchResponse.mockResolvedValue(undefined);
    await restoreAccount();
    listResponse.mockClear();
    sessionDetailResponse.mockClear();
  });

  // Voice Team models are owner-approved; preserve their exact source through ordinary Session admission.
  it.each(['native', 'provider', 'team', 'team-native', 'connected'])('inherits the coding root Agent, model and connected account instead of Account defaults (%s)', async source => {
    state.settings.voice.providers.local_conversation.config.agent.chatModelSource = 'session';
    const providerConnectionId = source === 'provider' ? 'pc_root_gateway' : null;
    const connectedAccountSelection = source === 'connected' ? {
      source: 'connected_account',
      agentTargetKey: 'agent:happier.agent.claude/claude',
      modelId: 'claude-haiku-4-5',
      endpointTemplateId: 'messages',
      purpose: { consumer: { pluginId: 'acme.gateway', localId: 'gateway' }, purpose: 'inference' },
    } : null;
    const teamCredentialModel = source.startsWith('team') ? TeamCredentialProviderModelSelectionV1Schema.parse({
      kind: 'team_credential_provider_model', teamId: 'team-1', resourceId: 'team-resource',
      expectedResourceRevision: 7, deliveryMode: source === 'team-native' ? 'vendor-native' : 'brokered',
      agentTargetKey: 'agent:happier.agent.claude/claude', modelId: 'claude-haiku-4-5',
      ...(source === 'team-native' ? { nativeDelivery: {
        managedId: 'managed-1', controllerInstallationId: 'controller-1', guestInstallationId: 'guest-1',
        bindingKey: 'binding-1', placeholderRef: 'placeholder-1', sourceRevision: 'source-revision-1',
        providerTicket: 't'.repeat(43),
      } } : {}),
    }) : null;
    const connectedServices = { v: 2, bindingsByServiceId: {
      'happier.agent.claude/claude-subscription': { source: 'connected', selection: 'profile', profileId: 'claude-root-account' },
    } };
    state.sessions['root-session'] = { id: 'root-session', active: true, updatedAt: 5, metadata: {
      machineId: 'machine-target', path: '/Users/test/workspace/rebound', host: 'target.local',
      flavor: 'claude', modelOverrideV1: { v: 1, modelId: 'pending-unapplied-model', updatedAt: 20 }, connectedServices,
      sessionAppliedModelV1: { v: 1, provider: 'claude', modelId: 'last-accepted-model', updatedAt: 10,
        selection: { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId: 'last-accepted-model' } },
      sessionModelsV1: { v: 1, agentId: 'claude', updatedAt: 30, currentModelId: 'claude-haiku-4-5',
        availableModels: [{ id: 'claude-haiku-4-5', name: 'Haiku' }],
        activeSelectionV1: { v: teamCredentialModel || connectedAccountSelection ? 2 : 1, source: 'runtime_apply',
          selection: { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId, modelId: 'claude-haiku-4-5' },
          runner: { pid: 123, processStartTimeMs: 1000 },
          ...(teamCredentialModel ? { teamCredentialModel } : {}),
          ...(connectedAccountSelection ? { connectedAccountSelection } : {}),
        },
      },
    } };
    if (source === 'provider') {
      // Runtime metadata is an external boundary: the Session owner requires
      // the retained Provider binding as well as the exact runner model fact.
      const binding = SessionProviderBindingMetadataV1Schema.parse({
        v: 1, connectionId: providerConnectionId, contributionKey: 'plugin.openrouter/openrouter',
        connectionRevision: 1, model: { id: 'claude-haiku-4-5', name: 'Haiku' },
        protocol: 'openai-responses', materialization: 'engineConfig', adapterBindingKey: 'openrouter',
        compatibilityFingerprint: 'compatibility-v1', bindingSecurityFingerprint: 'pending',
        displaySnapshot: { providerName: 'OpenRouter', connectionName: 'Work',
          connectionRole: 'named', connectionDisplayNameMode: 'custom' },
        runtimeBindingBasis: {
          v: 1, deployment: { kind: 'external' }, agentTargetKey: 'agent:happier.agent.claude/claude',
          connectionId: providerConnectionId, contributionKey: 'plugin.openrouter/openrouter',
          endpoint: { endpointTemplateId: 'responses', normalizedUrl: 'https://provider.example/v1',
            protocol: 'openai-responses', publicHeaders: {} },
          runtimeCredentialTransport: { id: 'runtime-bearer', protocols: ['openai-responses'], uses: ['runtime'],
            destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } },
          prepared: { v: 1, materialization: 'engineConfig', adapterBindingKey: 'openrouter' }, adapterVersion: 1,
          credentialAuthorization: { connectionSecurityFingerprint: 'connection-v1', grantFingerprint: 'grant-v1',
            selectedSecretBindingId: 'binding-v1', selectedSecretRecordFingerprint: 'record-v1' },
          agentSupport: { acceptsProtocols: ['openai-responses'], required: { streaming: true },
            credentialSupport: { supportsNoAuth: false, apiKeyTransports: [{ protocol: 'openai-responses',
              destination: { kind: 'httpHeader', names: ['authorization'], formats: ['bearer'] } }] },
            authIsolation: { suppressConnectedServiceIds: [], ownedEnvKeys: ['OPENAI_API_KEY'] },
            materialization: 'engineConfig', applyPolicy: 'live', supportsFreeformModelIds: true },
        },
      });
      state.sessions['root-session'].metadata.providerBindingV1 = {
        ...binding, bindingSecurityFingerprint: createSessionProviderBindingFingerprintV1(binding),
      };
    }
    const { ensureVoiceConversationSessionForSessionRoot } = await loadConversationSession();
    await expect(ensureVoiceConversationSessionForSessionRoot({
      sessionRootAddress: { serverId: homeId, sessionId: 'root-session' },
    })).resolves.toBe('voice-root-session');
    expect(spawnRequests).toHaveBeenCalledWith(expect.objectContaining({
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      ...(teamCredentialModel ? { teamCredentialBindings: [{
        v: 1, slot: { kind: 'provider_model' }, teamId: 'team-1', resourceId: 'team-resource',
        expectedResourceRevision: 7, deliveryMode: teamCredentialModel.deliveryMode,
        ...(teamCredentialModel.nativeDelivery ? { nativeDelivery: teamCredentialModel.nativeDelivery } : {}),
        providerModelSelection: { agentTargetKey: 'agent:happier.agent.claude/claude', modelId: 'claude-haiku-4-5' },
      }] } : connectedAccountSelection ? { modelSelection: expect.objectContaining({ v: 2, ref: connectedAccountSelection }) }
      : { modelSelection: expect.objectContaining({ ref: {
        agentTargetKey: 'agent:happier.agent.claude/claude', modelId: 'claude-haiku-4-5', providerConnectionId,
      } }) }),
      connectedServices,
    }));
    if (teamCredentialModel) expect(spawnRequests.mock.calls.at(-1)?.[0].modelSelection).toMatchObject({ v: 2, ref: { source: 'team_resource', teamId: 'team-1', resourceId: 'team-resource', modelId: 'claude-haiku-4-5' } });
  });

  it('uses the Home default Agent when a Home carrier has persisted Session-source settings', async () => {
    state.sessions['root-session'] = { id: 'root-session', active: true, updatedAt: 5, metadata: {
      machineId: 'machine-target', path: '/Users/test/.happier/voice-agent', host: 'target.local', flavor: 'claude',
      voiceConversationScopeV1: { v: 1, kind: 'voice_home' },
      systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
    } };

    const { ensureVoiceConversationSessionForSessionRoot } = await loadConversationSession();
    const machine = storage.getState().machines['machine-target'];
    if (machine) publishMachineActivity(machine, { active: true, activeAt: Date.now() }, [machine]);
    await expect(ensureVoiceConversationSessionForSessionRoot({
      sessionRootAddress: { serverId: homeId, sessionId: 'root-session' },
      conversationSelection: { kind: 'new', creationKey: 'home-default-agent' },
    })).resolves.toBe('voice-root-session');
    expect(spawnRequests).toHaveBeenCalledWith(expect.objectContaining({
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    }));
  });

  it('preserves the deliberate New-conversation retry key across refreshed root model observations', async () => {
    state.settings.voice.providers.local_conversation.config.agent.chatModelSource = 'session';
    state.sessions['root-session'] = { id: 'root-session', active: true, updatedAt: 5, metadata: {
      machineId: 'machine-target', path: '/Users/test/workspace/rebound', host: 'target.local', flavor: 'claude',
      connectedServices: { v: 2, bindingsByServiceId: {
        'happier.agent.claude/claude-subscription': { source: 'connected', selection: 'profile', profileId: 'root-account' },
      } },
      sessionModelsV1: { v: 1, agentId: 'claude', updatedAt: 30, currentModelId: 'claude-haiku-4-5',
        availableModels: [{ id: 'claude-haiku-4-5', name: 'Haiku' }],
        activeSelectionV1: { v: 1, source: 'runtime_apply',
          selection: { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId: 'claude-haiku-4-5' },
          runner: { pid: 123, processStartTimeMs: 1000 },
        },
      },
    } };
    spawnResponse.mockResolvedValue({ type: 'pending', retryWithSameCreationKey: true, outcome: 'unknown' });
    const { ensureVoiceConversationSessionForSessionRoot } = await loadConversationSession();
    const conversationSelection = { kind: 'new' as const, creationKey: 'ui-session-attempt-root-model-retry' };
    for (const observedAtMs of [2000, 3000]) {
      runnerObservedAtMs = observedAtMs;
      await expect(ensureVoiceConversationSessionForSessionRoot({
        sessionRootAddress: { serverId: homeId, sessionId: 'root-session' },
        conversationSelection,
      })).rejects.toMatchObject({ code: 'VOICE_CONVERSATION_SPAWN_PENDING' });
    }
    const first = spawnRequests.mock.calls[0]?.[0];
    const retry = spawnRequests.mock.calls[1]?.[0];
    expect(first.modelSelection.updatedAt).toBe(2000);
    expect(retry.modelSelection.updatedAt).toBe(3000);
    expect(retry.modelSelection.ref).toEqual(first.modelSelection.ref);
    expect(retry.creationKey).toBe(first.creationKey);
  });

  it('creates from the coding root identity without adopting a differently configured unrelated conversation', async () => {
    state.settings.voice.providers.local_conversation.config.agent.permissionIntent = 'read-only';
    state.settings.voice.providers.local_conversation.config.agent.connectedServices = { v: 2, bindingsByServiceId: {
      'happier.agent.claude/claude-subscription': { source: 'connected', selection: 'profile', profileId: 'voice-only-account' },
    } };
    const rootBinding = { v: 2, bindingsByServiceId: {
      'happier.agent.claude/claude-subscription': { source: 'connected', selection: 'profile', profileId: 'root-account' },
    } };
    state.sessions['root-session'] = { id: 'root-session', active: true, updatedAt: 5, metadata: {
      machineId: 'machine-target', path: '/Users/test/workspace/rebound', host: 'target.local', flavor: 'claude',
      connectedServices: rootBinding,
    } };
    state.sessions['wrong-agent-carrier'] = { id: 'wrong-agent-carrier', active: false, updatedAt: 10, metadata: {
      machineId: 'machine-target', path: '/Users/test/workspace/rebound', host: 'target.local',
      flavor: 'codex',
      connectedServices: { v: 2, bindingsByServiceId: {
        'happier.agent.claude/claude-subscription': { source: 'connected', selection: 'profile', profileId: 'another-account' },
      } },
      voiceConversationScopeV1: { v: 1, kind: 'session_root', sessionRootId: 'root-session' },
      systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
      permissionMode: 'yolo',
    } };
    const { ensureVoiceConversationSessionForSessionRoot } = await loadConversationSession();
    await expect(ensureVoiceConversationSessionForSessionRoot({
      sessionRootAddress: { serverId: homeId, sessionId: 'root-session' },
    })).resolves.toBe('voice-root-session');
    expect(spawnRequests).toHaveBeenCalledWith(expect.objectContaining({
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      connectedServices: rootBinding,
      permissionMode: 'read-only',
    }));
    expect(resumeResponse).not.toHaveBeenCalled();
    expect(readSessionOwnerMetadataView(storage.getState().sessions['wrong-agent-carrier']!)).toMatchObject({
      flavor: 'codex',
      connectedServices: { v: 2, bindingsByServiceId: {
        'happier.agent.claude/claude-subscription': { source: 'connected', selection: 'profile', profileId: 'another-account' },
      } },
      systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
    });
  });

  it('keeps a root external Agent contribution qualified through carrier creation', async () => {
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'acme.voice', localId: 'assistant' } };
    state.sessions['root-session'] = { id: 'root-session', active: true, updatedAt: 5, metadata: {
      machineId: 'machine-target', path: '/Users/test/workspace/rebound', host: 'target.local',
      runtimeDescriptorV1: { v: 1, agentId: 'acme.voice/assistant', agent: {} },
      sessionCreationCorrespondenceV1: sessionCreationCorrespondence({ agentTarget,
        executionTarget: { serverId: homeId, machineId: 'machine-target' },
        directory: { kind: 'path', path: '/Users/test/workspace/rebound' },
      }),
    } };
    const { ensureVoiceConversationSessionForSessionRoot } = await loadConversationSession();
    await expect(ensureVoiceConversationSessionForSessionRoot({
      sessionRootAddress: { serverId: homeId, sessionId: 'root-session' },
    })).resolves.toBe('voice-root-session');
    expect(spawnRequests).toHaveBeenCalledWith(expect.objectContaining({ agentTarget }));
  });

  it('fails closed when a coding root does not declare an Agent', async () => {
    state.sessions['root-session'] = { id: 'root-session', active: true, updatedAt: 5, metadata: {
      machineId: 'machine-target', path: '/Users/test/workspace/rebound', host: 'target.local', flavor: 'unknown-agent',
    } };
    const { ensureVoiceConversationSessionForSessionRoot } = await loadConversationSession();
    await expect(ensureVoiceConversationSessionForSessionRoot({
      sessionRootAddress: { serverId: homeId, sessionId: 'root-session' },
    })).rejects.toMatchObject({ code: 'VOICE_AGENT_SELECTION_UNAVAILABLE' });
    expect(spawnRequests).not.toHaveBeenCalled();
  });

  it('refuses a root Session from an unmounted Home instead of spawning against the same id here', async () => {
    state.sessions['root-session'] = {
      id: 'root-session',
      active: true,
      updatedAt: 5,
      metadata: {
        machineId: 'machine-target',
        path: '/Users/test/workspace/rebound',
        homeDir: '/Users/test',
        host: 'target.local',
      },
    };

    const { ensureVoiceConversationSessionForSessionRoot } = await loadConversationSession();

    await expect(ensureVoiceConversationSessionForSessionRoot({
      sessionRootAddress: { serverId: 'server-2', sessionId: 'root-session' },
    })).rejects.toThrow('voice_conversation_session_home_not_mounted');
    expect(spawnResponse).not.toHaveBeenCalled();
    expect(spawnRequests).not.toHaveBeenCalled();
  });

  it('spawns on the reachable target machine when the root session metadata machine id is stale after handoff', async () => {
    state.sessions['root-session'] = {
      id: 'root-session',
      active: true,
      updatedAt: 5,
      metadata: {
        machineId: 'machine-stale',
        path: '/Users/test/workspace/rebound',
        homeDir: '/Users/test',
        host: 'source.local',
      },
    };

    const { ensureVoiceConversationSessionForSessionRoot } = await loadConversationSession();

    await expect(ensureVoiceConversationSessionForSessionRoot({ sessionRootAddress: { serverId: homeId, sessionId: 'root-session' } })).resolves.toBe('voice-root-session');

    expect(spawnResponse).toHaveBeenCalledWith(expect.objectContaining({
      machineId: 'machine-target',
      directory: '/Users/test/workspace/rebound',
      serverId: homeId,
    }));
    expect(spawnRequests).toHaveBeenCalledWith(expect.objectContaining({
      executionTarget: { machineId: 'machine-target', serverId: homeId },
    }));
  });

  it('continues an explicit root conversation using fresh visible owner metadata', async () => {
    state.sessions['root-session'] = {
      id: 'root-session',
      active: true,
      updatedAt: 5,
      metadata: {
        machineId: 'machine-target',
        path: '/Users/test/workspace/rebound',
        homeDir: '/Users/test',
        host: 'source.local',
      },
    };
    state.sessions['voice-root-session'] = {
      id: 'voice-root-session',
      active: true,
      updatedAt: 10,
      metadata: {
        machineId: 'machine-stale',
        path: '/Users/test/workspace/old',
        voiceConversationScopeV1: {
          v: 1,
          kind: 'voice_home',
        },
        systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
      },
    };
    state.sessionListRowsByServerId = {
        ...(state.sessionListRowsByServerId ?? {}),
        [homeId]: {
          ...(state.sessionListRowsByServerId?.[homeId] ?? {}),
          'voice-root-session': {
            id: 'voice-root-session',
            active: true,
            updatedAt: 10,
            presence: 'online',
            metadata: {
              machineId: 'machine-target',
              path: '/Users/test/workspace/rebound',
              voiceConversationScopeV1: {
                v: 1,
                kind: 'session_root',
                sessionRootId: 'root-session',
              },
              systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
            },
          },
      },
    };
    state.ordinarySessionListMembershipByServerId = {
      ...(state.ordinarySessionListMembershipByServerId ?? {}),
      [homeId]: ['voice-root-session'],
    };
    state.sessionListIndexByServerId = {
      ...(state.sessionListIndexByServerId ?? {}),
      [homeId]: [
        { type: 'session', sessionId: 'voice-root-session', serverId: homeId, serverName: 'Server 1' },
      ],
    };

    const { ensureVoiceConversationSessionForSessionRoot } = await loadConversationSession();

    await expect(ensureVoiceConversationSessionForSessionRoot({
      sessionRootAddress: { serverId: homeId, sessionId: 'root-session' },
      conversationSelection: { kind: 'continue', conversationSessionAddress: { serverId: homeId, sessionId: 'voice-root-session' } },
    })).resolves.toBe('voice-root-session');
    expect(spawnResponse).not.toHaveBeenCalled();
  });

  it('keeps hydration and lookup on the root Home when focus moves to another Home mid-refresh', async () => {
    // Both Homes hold the SAME candidate session id. The other Home has a hydrated,
    // non-hidden row for it, so a lookup that re-reads focus after the await would skip
    // hydration and resolve the wrong Session; the root Home's row is still unhydrated.
    const visibilityCalls: Array<{ sessionId: string; serverId: string | null }> = [];
    sessionDetailResponse.mockImplementation(async (sessionId: string, options?: any) => {
      visibilityCalls.push({ sessionId, serverId: options?.serverId ?? null });
      if (sessionId === 'root-session') {
        state.sessions['root-session'] = {
          id: 'root-session',
          active: false,
          updatedAt: 5,
          metadata: {
            machineId: 'machine-target',
            path: '/Users/test/workspace/rebound',
            homeDir: '/Users/test',
            host: 'target.local',
          },
        };
        return;
      }
      state.sessions['voice-root-session'] = {
        id: 'voice-root-session',
        active: false,
        updatedAt: 10,
        metadata: {
          machineId: 'machine-target',
          path: '/Users/test/workspace/rebound',
          voiceConversationScopeV1: { v: 1, kind: 'session_root', sessionRootId: 'root-session' },
          systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
        },
      };
    });
    const { ensureVoiceConversationSessionForSessionRoot } = await loadConversationSession();
    // Retire the real Account bootstrap list before installing the user's focus
    // change. Otherwise bootstrap can switch Home before this Start is admitted.
    const { sync } = await import('@/sync/sync');
    await sync.refreshSessions({ awaitSessionListHydration: true });
    listResponse.mockImplementation(async () => {
      // The user switches Home while the authoritative list is still loading.
      const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
      const otherHome = await upsertAndActivateServer({ serverUrl: 'https://voice-other.example.test', name: 'Other Home' });
      state.sessionListRowsByServerId ??= {};
      state.sessionListRowsByServerId[homeId] ??= {};
      state.sessionListRowsByServerId[homeId]['voice-root-session'] = {
        id: 'voice-root-session', active: false, updatedAt: 10, metadataVersion: 1, metadata: null,
      } as any;
      state.sessionListRowsByServerId[otherHome.id] ??= {};
      state.sessionListRowsByServerId[otherHome.id]['voice-root-session'] = {
        id: 'voice-root-session', active: true, updatedAt: 99, metadataVersion: 1,
        metadata: { path: '/other/home/project' },
      } as any;
      state.ordinarySessionListMembershipByServerId ??= {};
      state.ordinarySessionListMembershipByServerId[homeId] = ['voice-root-session'];
      return { sessionIds: ['voice-root-session'], nextCursor: null, hasNext: false, source: 'v2' };
    });

    // Reuse/spawn is the incumbent case's contract; this one owns the Home binding, so it only
    // requires the attempt to settle.
    let settlementFailureName: string | null = null;
    await ensureVoiceConversationSessionForSessionRoot({
      sessionRootAddress: { serverId: homeId, sessionId: 'root-session' },
    }).catch((error: unknown) => {
      settlementFailureName = error instanceof Error
        ? `${error.name}:${/^voice_[a-z_]+$/.test(error.message) ? error.message : 'non_voice_failure'}`
        : 'unknown';
    });

    // The candidate is still hydrated, and against the root Home rather than the newly focused
    // one: reading focus after the await would have consulted the other Home's hydrated row
    // and skipped this candidate entirely.
    expect(visibilityCalls, `settlement failure: ${settlementFailureName}`).toContainEqual({ sessionId: 'voice-root-session', serverId: homeId });
    expect(visibilityCalls.every((call) => call.serverId === homeId)).toBe(true);
  });

  it('awaits exact cold conversation hydration before resuming without scanning unrelated hidden Sessions', async () => {
    const sessionListHydration = createDeferred<void>();
    const carrierRead = createDeferred<void>();
    sessionDetailResponse.mockImplementation(async (sessionId: string) => {
      if (sessionId === 'root-session') {
        state.sessions['root-session'] = {
          id: 'root-session',
          active: false,
          updatedAt: 5,
          metadata: {
            machineId: 'machine-target',
            path: '/Users/test/workspace/rebound',
            homeDir: '/Users/test',
            host: 'target.local',
          },
        };
        return;
      }
      if (sessionId === 'unrelated-hidden-session') {
        return Response.json({ error: 'unavailable' }, { status: 503 });
      }
      expect(sessionId).toBe('voice-root-session');
      carrierRead.resolve();
      await sessionListHydration.promise;
      state.sessions['voice-root-session'] = {
        id: 'voice-root-session',
        active: false,
        updatedAt: 10,
        metadata: {
          machineId: 'machine-target',
          path: '/Users/test/workspace/rebound',
          voiceConversationScopeV1: {
            v: 1,
            kind: 'session_root',
            sessionRootId: 'root-session',
          },
          systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
        },
      };
    });
    listResponse.mockImplementation(async () => {
      state.sessionListRowsByServerId ??= {};
      state.sessionListRowsByServerId[homeId] ??= {};
      state.sessionListRowsByServerId[homeId]['voice-root-session'] = {
        id: 'voice-root-session',
        active: false,
        updatedAt: 10,
        metadataVersion: 1,
        metadata: null,
      } as any;
      state.sessionListRowsByServerId[homeId]['unrelated-hidden-session'] = {
        id: 'unrelated-hidden-session',
        active: false,
        updatedAt: 9,
        metadataVersion: 1,
        metadata: { hiddenSystemSession: true },
      } as any;
      state.ordinarySessionListMembershipByServerId ??= {};
      state.ordinarySessionListMembershipByServerId[homeId] = [
        'voice-root-session',
        'unrelated-hidden-session',
      ];
      return {
        sessionIds: ['voice-root-session', 'unrelated-hidden-session'],
        nextCursor: null,
        hasNext: false,
        source: 'v2',
      };
    });

    const { ensureVoiceConversationSessionForSessionRoot } = await loadConversationSession();
    const ensured = ensureVoiceConversationSessionForSessionRoot({
      sessionRootAddress: { serverId: homeId, sessionId: 'root-session' },
      conversationSelection: { kind: 'continue', conversationSessionAddress: { serverId: homeId, sessionId: 'voice-root-session' } },
    });
    // Observe failure immediately, and release external hydration even when an assertion fails.
    let ensureSettled = false;
    void ensured.then(
      () => { ensureSettled = true; },
      () => { ensureSettled = true; },
    );

    try {
      await carrierRead.promise;
      expect(sessionDetailResponse).not.toHaveBeenCalledWith('root-session', { serverId: homeId });
      expect(sessionDetailResponse).toHaveBeenCalledWith('voice-root-session', { serverId: homeId });
      expect(sessionDetailResponse).not.toHaveBeenCalledWith('unrelated-hidden-session', { serverId: homeId });
      expect(ensureSettled).toBe(false);
      expect(spawnResponse).not.toHaveBeenCalled();
      expect(resumeResponse).not.toHaveBeenCalled();

      sessionListHydration.resolve();

      await expect(ensured).resolves.toBe('voice-root-session');
      expect(spawnResponse).not.toHaveBeenCalled();
    } finally {
      sessionListHydration.resolve();
      await ensured.catch(() => undefined);
    }
  });

  it.each(['coding root', 'synced carrier'])('resumes the inactive exact carrier before returning its endpoint from %s', async entry => {
    state.sessions['root-session'] = {
      id: 'root-session',
      active: true,
      updatedAt: 5,
      metadata: {
        machineId: 'machine-target',
        path: '/Users/test/workspace/rebound',
        homeDir: '/Users/test',
        host: 'target.local',
      },
    };
    state.sessions['voice-root-session'] = {
      id: 'voice-root-session',
      active: false,
      updatedAt: 10,
      metadata: {
        machineId: 'machine-target',
        path: '/Users/test/workspace/rebound',
        voiceConversationScopeV1: {
          v: 1,
          kind: 'session_root',
          sessionRootId: 'root-session',
        },
        systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
      },
    };
    state.sessions['newer-unrelated-voice-session'] = {
      id: 'newer-unrelated-voice-session',
      active: true,
      updatedAt: 20,
      metadata: {
        machineId: 'machine-target',
        path: '/Users/test/workspace/other',
        voiceConversationScopeV1: {
          v: 1,
          kind: 'voice_home',
        },
        systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
      },
    };

    const { ensureVoiceConversationSessionForSessionRoot } = await loadConversationSession();
    const admitted = createDeferred<void>();
    const resumeEntered = createDeferred<void>();
    const order: string[] = [];
    resumeResponse.mockImplementation(async () => {
      order.push('resume');
      resumeEntered.resolve();
      await admitted.promise;
      return { type: 'success', sessionId: 'voice-root-session' };
    });
    const ensured = ensureVoiceConversationSessionForSessionRoot({ sessionRootAddress: {
      serverId: homeId, sessionId: entry === 'coding root' ? 'root-session' : 'voice-root-session',
    }, ...(entry === 'coding root' ? { conversationSelection: {
      kind: 'continue' as const, conversationSessionAddress: { serverId: homeId, sessionId: 'voice-root-session' },
    } } : {}) }).then(id => { order.push('endpoint'); return id; });
    try {
      await resumeEntered.promise;
      expect(order.length).toBeGreaterThan(0);
      expect(order).toEqual(['resume']);
      expect(resumeResponse).toHaveBeenCalledWith(expect.objectContaining({
        serverId: homeId, machineId: 'machine-target', payload: expect.objectContaining({
          type: 'resume-session', sessionId: 'voice-root-session', directory: '/Users/test/workspace/rebound',
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
          executionAuthorization: { provenance: 'user_request', requestId: expect.any(String) },
        }),
      }));
      admitted.resolve();
      await expect(ensured).resolves.toBe('voice-root-session');
      expect(order).toEqual(['resume', 'endpoint']);
      expect(spawnResponse).not.toHaveBeenCalled();
    } finally {
      admitted.resolve();
      await ensured.catch(() => undefined);
    }
  });

  it('refuses failed exact archive restoration without resuming or selecting a replacement', async () => {
    state.sessions['archived-explicit-carrier'] = {
      id: 'archived-explicit-carrier', active: false, archivedAt: 1234, updatedAt: 10,
      metadata: { machineId: 'machine-target', path: '/Users/test/workspace/rebound',
        voiceConversationScopeV1: { v: 1, kind: 'voice_home' },
        systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true } },
    };
    const { ensureVoiceConversationSessionForSessionRoot } = await loadConversationSession();
    unarchiveResponse.mockImplementation(async () => new Response('private restoration detail', { status: 503 }));

    await expect(ensureVoiceConversationSessionForSessionRoot({ sessionRootAddress: {
      serverId: homeId, sessionId: 'archived-explicit-carrier',
    } })).rejects.toMatchObject({ code: 'VOICE_CONVERSATION_UNARCHIVE_FAILED', message: 'voice_conversation_unarchive_failed' });

    expect(unarchiveResponse).toHaveBeenCalledWith('archived-explicit-carrier');
    expect(resumeResponse).not.toHaveBeenCalled();
    expect(spawnResponse).not.toHaveBeenCalled();
    expect(storage.getState().sessions['archived-explicit-carrier']?.archivedAt).toBe(1234);
  });

  it('refuses an unavailable retained carrier without exposing its endpoint or spawning a replacement', async () => {
    state.sessions['voice-offline'] = {
      id: 'voice-offline', active: false, updatedAt: 10,
      metadata: { machineId: 'machine-target', path: '/Users/test/workspace/rebound',
        voiceConversationScopeV1: { v: 1, kind: 'voice_home' },
        systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true } },
    };
    const { ensureVoiceConversationSessionForSessionRoot } = await loadConversationSession();
    resumeResponse.mockResolvedValue({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED, errorMessage: 'private runtime detail' });
    const error = await ensureVoiceConversationSessionForSessionRoot({ sessionRootAddress: {
      serverId: homeId, sessionId: 'voice-offline',
    } }).then(() => null, (error: unknown) => error);
    expect(error).toMatchObject({ code: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED, message: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED });
    // Diagnostics retain the launch owner's original failure privately; public
    // recovery and ordinary serialization must keep the sanitized refusal.
    expect(error).toMatchObject({ cause: { type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
      errorMessage: 'private runtime detail' } });
    expect(Object.getOwnPropertyDescriptor(error, 'cause')?.enumerable).toBe(false);
    expect(JSON.stringify(error)).not.toContain('private runtime detail');
    const { classifyVoiceMachineError } = await import('@/voice/runtime/machine/voiceMachineError');
    expect(classifyVoiceMachineError(error)).toMatchObject({ kind: 'provider_error', reason: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED });
    expect(spawnResponse).not.toHaveBeenCalled();
  });

  it.each([
    ['held_by_person', 'session_unavailable', 'none'],
    ['agent_signed_out', 'authentication_required', 'connect_agent'],
  ] as const)('preserves the retained carrier launch refusal %s through Voice recovery', async (code, kind, recoveryAction) => {
    state.sessions['voice-refused'] = {
      id: 'voice-refused', active: false, updatedAt: 10,
      metadata: { machineId: 'machine-target', path: '/Users/test/workspace/rebound',
        voiceConversationScopeV1: { v: 1, kind: 'voice_home' },
        systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true } },
    };
    const { ensureVoiceConversationSessionForSessionRoot } = await loadConversationSession();
    resumeResponse.mockResolvedValue({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      errorMessage: 'private launch diagnostic', errorDetail: { kind: 'launch_error', code, message: 'private launch diagnostic' } });
    const error = await ensureVoiceConversationSessionForSessionRoot({ sessionRootAddress: {
      serverId: homeId, sessionId: 'voice-refused',
    } }).then(() => null, (error: unknown) => error);
    expect(error).toMatchObject({ code, message: code });
    const { classifyVoiceMachineError } = await import('@/voice/runtime/machine/voiceMachineError');
    expect(classifyVoiceMachineError(error)).toMatchObject({ kind, reason: code, recoveryAction, presentation: 'error' });
    expect(resumeResponse).toHaveBeenCalledTimes(1);
    expect(spawnResponse).not.toHaveBeenCalled();
  });

  it('does not recover a timed-out session-root voice spawn by scanning unrelated late sessions', async () => {
    state.sessions['root-session'] = {
      id: 'root-session',
      active: true,
      updatedAt: 5,
      metadata: {
        machineId: 'machine-target',
        path: '/Users/test/workspace/rebound',
        homeDir: '/Users/test',
        host: 'target.local',
      },
    };
    spawnResponse.mockResolvedValue({
      type: 'pending',
      retryWithSameCreationKey: true,
      outcome: 'unknown',
    });
    listResponse.mockImplementation(async () => {
      state = {
        ...state,
        sessions: {
          ...state.sessions,
          'late-root-session': {
            id: 'late-root-session',
            active: true,
            updatedAt: 20,
            metadata: {
              machineId: 'machine-target',
              path: '/Users/test/workspace/rebound',
            },
          },
        },
      };
    });

    const { ensureVoiceConversationSessionForSessionRoot } = await loadConversationSession();

    const conversationSelection = { kind: 'new' as const, creationKey: 'ui-session-attempt-timeout-root' };
    await expect(ensureVoiceConversationSessionForSessionRoot({ sessionRootAddress: { serverId: homeId, sessionId: 'root-session' }, conversationSelection })).rejects.toMatchObject({
      code: 'VOICE_CONVERSATION_SPAWN_PENDING',
    });
    await expect(ensureVoiceConversationSessionForSessionRoot({ sessionRootAddress: { serverId: homeId, sessionId: 'root-session' }, conversationSelection })).rejects.toMatchObject({
      code: 'VOICE_CONVERSATION_SPAWN_PENDING',
    });
    expect(spawnResponse.mock.calls[0]?.[0]).not.toHaveProperty('spawnAttemptKey');
    expect(spawnResponse.mock.calls[1]?.[0]).not.toHaveProperty('spawnAttemptKey');
    expect(spawnRequests.mock.calls[0]?.[0].creationKey).toBe(spawnRequests.mock.calls[1]?.[0].creationKey);
    expect(spawnRequests).toHaveBeenCalledTimes(2);
  });
});
