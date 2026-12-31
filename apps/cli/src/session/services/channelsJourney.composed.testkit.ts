import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { randomBytes } from 'node:crypto';
import axios, { type AxiosRequestConfig } from 'axios';
import { expect, vi } from 'vitest';
import { definePlugin, type PluginServices } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { createNativeAgentSessionOperations } from '@happier-dev/agent-session-host/nativeSessionOperations';
import { publishAgentSessionInputCustody, type AgentSessionRuntimeEvent, type AgentSessionSendRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import {
  AccountEncryptionCurrentnessResponseSchema, V2SessionByIdResponseSchema, SessionOwnerMetadataV1Schema,
  createPlainSessionOwnerMetadataEnvelopeV1, FeaturesResponseSchema, accountSettingsParse, admitAccountWritePolicy,
  sealSessionOwnerMetadataEnvelopeV1, StrictSessionStoredMessageContentEnvelopeSchema,
  SessionInputRequestV1Schema, SessionMessageProvenanceV1Schema, settleSessionInputRequestV1,
  settleSessionMessageProvenanceV1, withSessionInputAuthorityV1,
  type SessionPendingEnqueueByMachineRequestV1, type SessionPendingExecutionRunEnqueueByMachineRequestV2,
  SessionTurnV1Schema, type SessionTurnV1, serializeSessionInputRequestEqualityIntentV1,
} from '@happier-dev/protocol';
import {
  ConversationPollResultV1Schema, ConversationDeliveryInputV1Schema, ConversationProvidersContributionProtocolV1,
  type ConversationObservationV1, type ConversationDeliveryInputV1, ConversationBindingTargetV1Schema,
} from '@happier-dev/channels-protocol/v1';
import { createConversationProviderSetupResultV1Fixture } from '@happier-dev/channels-protocol/testing/v1';
import { compilePluginJsonSchema, isValidPluginJsonSchemaValue, parsePluginManifest } from '@happier-dev/plugin-sdk/manifest';
import { createCliActionExecutorHarness } from '../actions/createCliActionExecutorHarness';
import { executePluginSessionMessageAction } from './executePluginSessionMessageAction';
import { createPluginSessionsInventory, type PluginSessionsInventoryParams } from './pluginSessionsInventory';
import { createChannelIngressSessions } from '@/plugins/runtime/channelIngressSessions';
import { projectExternalShareableTranscriptPage } from './transcript/projectExternalShareableTranscriptPage';
import { selectPendingProviderInvocation } from '../../../../server/sources/app/session/pending/selectPendingProviderInvocation';
import { createChannelsJourneyFixture } from '../../../../../packages/plugins/channels/src/testkit/channelsJourney';
import { channelsTargetedContributionServices } from '../../../../../packages/plugins/channels/src/testkit/operationOnlyTargetedContributionsFixture';
import { createCurrentConversationConnectionFixture } from '../../../../../packages/plugins/channels/src/testkit/currentConnectionFixture';
import { CHANNEL_STATE_COLLECTION, CHANNEL_DELIVERIES_COLLECTION } from '../../../../../packages/plugins/channels/src/collections';
import { CHANNELS_PROVIDER_POINT_REF, PLUGIN_MANIFEST } from '../../../../../packages/plugins/channels/src/manifest';
import { CHANNEL_FILE_ATTACHMENT_RUNTIME } from '../../../../../packages/plugins/channels/src/channelAttachmentRuntime';
import { createConversationSessionProjectionFrontierRow } from '../../../../../packages/plugins/channels/src/sessionProjection';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import * as sessionRpc from '@/session/transport/rpc/sessionRpc';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { SpawnDaemonSessionRequestSchema } from '@/rpc/handlers/spawnSessionOptionsContract';
import { createPluginInvocationActionsService } from '@/plugins/runtime/invocation/services/actions';
import { registerPrivateSpawnSessionRpcHandlers } from '@/rpc/handlers/sessionLifecycle';
import { createSpawnNewSessionLifecycleActionHandler } from '@/session/actions/lifecycle/createSpawnNewSessionLifecycleActionHandler';
import type { RpcHandler } from '@/api/rpc/types';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createTargetComposerAttachmentRegistry } from '@/plugins/runtime/lifecycle/contributions/targetComposerAttachments';
import { SessionExternalShareableMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { createStablePluginSettingsHost, type StablePluginSettingsRecordStore } from '@/plugins/runtime/invocation/services/settings';
import { createStablePluginEventsBroker } from '@/plugins/runtime/invocation/services/events';
import { materializeSessionInputCausalPermissionAuthorityV1, readSessionInputAuthority, readSessionInputCausalPermissionAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { encryptStoredSessionPayload } from '@/session/transport/encryption/sessionEncryptionContext';
import { openSessionStoredContent, sealSessionStoredContent, type SessionStoredContentCryptoContext } from '@/session/transport/encryption/sessionStoredContentCodec';
import { createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import type { ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';

const pluginId = 'test.channel.journey';
const policy = { deliveryMode: 'repliesOnly', permissionCeiling: 'read-only', approvals: { kind: 'off' }, newSession: { kind: 'off' } } as const;
const endpoint = { kind: 'direct', audience: 'direct', id: 'mailbox' } as const;

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an object');
  return value as Record<string, unknown>;
}

export async function createCliChannelsJourney(input: {
  beforeSessionDetailResponse?: (signal: AxiosRequestConfig['signal']) => Promise<void>;
  machineId?: string;
  accountMode?: 'plain' | 'e2ee';
  replyMode?: 'ask_first';
  sessionId?: string;
  markInitialSessionAsBot?: boolean;
  loseAdmissionResponseFor?: string;
  machineAdmissionTransport?: Parameters<typeof createCliActionExecutorHarness>[0]['machineAdmissionTransport'];
  settingsRecordStore?: StablePluginSettingsRecordStore;
  allowedPrincipalIds?: string[];
  router?: boolean; socket?: boolean; wrongDelivery?: boolean; wrongSessionCaller?: boolean;
  ambiguousStart?: boolean; failedBirth?: boolean; refuseSecondCreation?: boolean;
  defaultApprovalProfileId?: string | null;
  sessionApprovalProfileId?: string | null;
  actionRequestAttributionV1?: ActionRequestAttributionV1;
} = {}) {
  const machineId = input.machineId ?? 'machine-1';
  const token = 'journey-token';
  const serverHttpBaseUrl = 'https://channels-home.example.test';
  const mode = input.accountMode ?? 'plain';
  const secret = randomBytes(32);
  const credentials = { token, encryption: mode === 'e2ee' ? { type: 'legacy' as const, secret } : null };
  const crypto: SessionStoredContentCryptoContext = mode === 'e2ee'
    ? { mode, ctx: { encryptionKey: secret, encryptionVariant: 'legacy' } }
    : { mode, ctx: null };
  const currentness = AccountEncryptionCurrentnessResponseSchema.parse((await createAccountEncryptionCurrentnessRequestFixture(credentials)()).data);
  const sealMessage = (payload: unknown) => {
    const envelope = StrictSessionStoredMessageContentEnvelopeSchema.parse({ t: 'plain', v: payload });
    if (envelope.t !== 'plain') throw new Error('Expected the committed Session payload');
    return sealSessionStoredContent({ ...crypto, payload: envelope.v });
  };
  const sessionId = input.sessionId ?? 'session-journey-1';
  const providerMaterialization = { pluginId, machineId, materializationId: 'journey-provider' };
  const channelMaterialization = { pluginId: 'happier.channels', machineId, materializationId: 'journey-core' };
  const pending: ConversationObservationV1[] = [];
  const delivered: ConversationDeliveryInputV1[] = [];
  const roles = ConversationProvidersContributionProtocolV1.operations;
  const definition = definePlugin({ id: pluginId, version: '0.0.0', actions: {
    setup: { title: 'Set up fixture provider', surfaces: roles.setup.declaration.surfaces, dangerLevel: roles.setup.declaration.dangerLevel,
      inputSchema: { type: 'object' }, resultSchema: roles.setup.declaration.resultSchema.jsonSchema,
      run: async () => createConversationProviderSetupResultV1Fixture() },
    inspect: { title: 'Inspect fixture provider', surfaces: roles.connectionTest.declaration.surfaces,
      dangerLevel: roles.connectionTest.declaration.dangerLevel, inputSchema: roles.connectionTest.declaration.input.schema.jsonSchema,
      resultSchema: roles.connectionTest.declaration.resultSchema.jsonSchema, run: async () => ({ kind: 'notReady', reason: 'network' }) },
    poll: { title: 'Poll fixture provider', surfaces: roles.observationsPoll.declaration.surfaces,
      dangerLevel: roles.observationsPoll.declaration.dangerLevel, inputSchema: roles.observationsPoll.declaration.input.schema.jsonSchema,
      resultSchema: roles.observationsPoll.declaration.resultSchema.jsonSchema,
      run: async request => {
        const batch = roles.observationsPoll.declaration.input.schema.parse(request).checkpoint === null ? [] : pending.splice(0);
        return ConversationPollResultV1Schema.parse(batch.length === 0
          ? { kind: 'checkpointOnly', checkpointAfterBatch: { cursor: Date.now() } }
          : { kind: 'batch', observations: batch.map(observed => ({ observation: { kind: 'fullText', observation: observed }, eventCandidate: null })),
            checkpointAfterBatch: { cursor: Date.now() } });
      } },
    'endpoint-resolve': { title: 'Resolve fixture endpoint', surfaces: roles.endpointResolve.declaration.surfaces,
      dangerLevel: roles.endpointResolve.declaration.dangerLevel, inputSchema: roles.endpointResolve.declaration.input.schema.jsonSchema,
      resultSchema: roles.endpointResolve.declaration.resultSchema.jsonSchema, run: async request => ({ kind: 'resolved',
        candidates: [record(request).query === 'Customer room'
          ? { kind: 'shared', audience: 'shared', id: 'public-customer-room', label: 'Customer room' }
          : { kind: 'direct', audience: 'direct', id: 'owner-inbox', label: 'Owner inbox' }] }) },
    'principal-resolve': { title: 'Resolve fixture sender', surfaces: roles.principalResolve.declaration.surfaces,
      dangerLevel: roles.principalResolve.declaration.dangerLevel, inputSchema: roles.principalResolve.declaration.input.schema.jsonSchema,
      resultSchema: roles.principalResolve.declaration.resultSchema.jsonSchema, run: async request => ({ kind: 'resolved',
        candidates: [record(request).query === 'Ada'
          ? { id: 'sender-1', label: 'Ada', kind: 'human' }
          : { id: 'fixture-owner', label: 'Owner', kind: 'human' }] }) },
    deliver: { title: 'Deliver fixture provider', surfaces: roles.messageDeliver.declaration.surfaces,
      dangerLevel: roles.messageDeliver.declaration.dangerLevel, inputSchema: roles.messageDeliver.declaration.input.schema.jsonSchema,
      resultSchema: roles.messageDeliver.declaration.resultSchema.jsonSchema,
      run: async request => {
        if (input.wrongDelivery) roles.connectionTest.declaration.input.schema.parse(request);
        const value = ConversationDeliveryInputV1Schema.parse(request);
        delivered.push(value);
        if (value.newThread && input.ambiguousStart) return { kind: 'outcomeUnknown' };
        return { kind: 'delivered', providerMessageIds: [`receipt-${delivered.length}`],
          ...(value.newThread ? { endpoint: { kind: 'thread', audience: 'direct', id: 'thread-1', parentId: endpoint.id } } : {}) };
      } },
  }, contributesTo: { 'happier.channels': { providers: { fixture: ConversationProvidersContributionProtocolV1.contribute({ descriptor: { v: 1, displayName: 'Journey provider',
    pullRequests: { repositoryKind: 'github', deployment: 'https://github.com', urlTemplate: 'https://github.com/{repository}/pull/{number}',
      repositoryConnectionKeyPrefix: 'github:repository:', publicationInstructions: 'Confirm the exact pull request with its source.' } }, operations: {
    setup: roles.setup.bind('setup'), connectionTest: roles.connectionTest.bind('inspect'), observationsPoll: roles.observationsPoll.bind('poll'),
    messageDeliver: roles.messageDeliver.bind('deliver'),
    endpointResolve: roles.endpointResolve.bind('endpoint-resolve'), principalResolve: roles.principalResolve.bind('principal-resolve'),
  } }) } } } });
  const provider = await createPluginTestkit({ manifest: definition.manifest, module: definition,
    resolveCurrentPluginMaterializationRef: () => providerMaterialization });
  const sessions = new Map<string, ReturnType<typeof V2SessionByIdResponseSchema.parse>['session']>();
  const rows: Parameters<typeof projectExternalShareableTranscriptPage>[0]['rows'][number][] = [];
  const rowSessions = new Map<unknown, string>();
  const inputAdmissionReceipts = new Map<unknown, { v: 1; issuer: 'authenticatedMachine' }>();
  const turns: SessionTurnV1[] = [];
  const admissions: Array<SessionPendingEnqueueByMachineRequestV1 | SessionPendingExecutionRunEnqueueByMachineRequestV2> = [];
  const creations = new Map<string, string>();
  let refusedCreation = false;
  function addSession(id: string, attestedContext?: { externalPrincipalId: string; sourceMessageId: string }) {
    const ownerMetadata = SessionOwnerMetadataV1Schema.parse({ v: 1,
      workspace: { path: '/repo/channels', host: 'fixture', machineId },
      system: attestedContext ? { attestedContext } : {},
      ...(id === sessionId && input.markInitialSessionAsBot ? { work: { bot: { kind: 'bot' }, createdAsBot: true } } : {}),
      ...(id === sessionId && input.sessionApprovalProfileId !== undefined ? { runtime: { approvalProfileId: input.sessionApprovalProfileId } } : {}),
    });
    const session = V2SessionByIdResponseSchema.parse({ session: { id, seq: 0, createdAt: 1, updatedAt: 2,
      active: true, activeAt: 2, encryptionMode: mode,
      metadata: encryptStoredSessionPayload({ ...crypto, payload: { v: 1 } }), metadataVersion: 1, metadataLayoutVersion: 1,
      ownerMetadata: mode === 'e2ee' ? sealSessionOwnerMetadataEnvelopeV1({ ownerMetadata,
        writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
        material: { type: 'legacy', secret }, randomBytes,
      }) : createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata),
      dataEncryptionKey: null, share: null, agentState: null, agentStateVersion: 1 } }).session;
    sessions.set(id, session);
    return session;
  }
  addSession(sessionId);
  const spawnRequests: ReturnType<typeof SpawnDaemonSessionRequestSchema.parse>[] = [];
  const transcriptPages: unknown[] = [];
  const diagnostics: unknown[] = [];
  const rpcRequests: string[] = [];
  const rpcBoundary = vi.spyOn(sessionRpc, 'callSessionRpc').mockImplementation(async request => {
    rpcRequests.push(request.method);
    if (!request.method.endsWith(':abort')) throw new Error(`Unexpected Session RPC ${request.method}`);
    // Native abort handlers acknowledge delivery without an application result.
    // The canonical CLI cancellation owner must project this acknowledgement.
    return undefined;
  });
  // Session birth preflights plain-path directories and checks installed Agent
  // readiness through authenticated Machine RPC (49abd3d602d, 42272298ecd).
  const invokeMachineBoundary = async (request: Readonly<{ machineId: string; method: string }>) => {
    if (request.machineId !== machineId) throw new Error(`Unexpected Machine RPC target ${request.machineId}`);
    if (request.method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT
      || request.method === RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE) {
      return { ok: true, directory: '/repo/channels', directoryKind: 'path', directoryCreationRequired: false, checkout: null };
    }
    if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
      return { protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: {
        claude: { id: 'claude', title: 'Claude', capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } },
      } } };
    }
    if (request.method === RPC_METHODS.CAPABILITIES_DETECT) {
      return { protocolVersion: 1, results: { 'cli.claude': { ok: true, checkedAt: Date.now(), data: {
        installed: true, available: true, resolvedPath: '/agent/claude', version: '1.0', latestVersion: null,
        update: { supported: false, command: null }, signIn: { status: 'signedIn', loginSupport: 'unsupported' },
        platform: { supported: true }, install: { available: false, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [],
      } } } };
    }
    throw new Error(`Unexpected Machine RPC ${request.method}`);
  };
  const exactMachineRpcBoundary = vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(invokeMachineBoundary);
  const machineRpcBoundary = vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(invokeMachineBoundary);
  resetServerFeaturesClientForTests();
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify(FeaturesResponseSchema.parse({
    features: { sharing: { session: { enabled: true } } },
    capabilities: { encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain' } },
  })),
  { status: 200, headers: { 'content-type': 'application/json' } }));
  // HTTP and authenticated machine transport are genuine process boundaries.
  // The Session handle, Action adapter/executor, admission envelope and
  // transcript producer beneath these boundaries are the production owners.
  const http = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: currentness };
    const messages = new URL(String(url));
    const messageSessionId = decodeURIComponent(messages.pathname.split('/')[3] ?? '');
    const sessionRows = rows.filter(row => rowSessions.get(row.id) === messageSessionId);
    if (messages.pathname.endsWith('/delivery-mutes')) return { status: 200, data: { scopes: [] } };
    if (messages.pathname.endsWith('/pending')) return { status: 200, data: { pending: [] } };
    if (messages.pathname.includes('/messages/by-local-id/')) {
      const localId = decodeURIComponent(messages.pathname.split('/').at(-1)!);
      const message = sessionRows.find(row => row.localId === localId);
      if (!message) throw new axios.AxiosError('Message not found', 'ERR_BAD_REQUEST', undefined, undefined,
        { status: 404, statusText: 'Not Found', headers: {}, config: { headers: new axios.AxiosHeaders() }, data: { error: 'Message not found' } });
      return { status: 200, data: { message: {
        ...message, updatedAt: message.createdAt, inputAdmissionReceipt: inputAdmissionReceipts.get(message.id),
      } } };
    }
    if (messages.pathname.endsWith('/messages')) {
      const afterSeq = Number(messages.searchParams.get('afterSeq') ?? 0);
      return { status: 200, data: SessionExternalShareableMessagesPageV1Schema.parse({ messages: sessionRows.filter(row => Number(row.seq) > afterSeq), hasMore: false,
        externalShareableSnapshot: { turns, referencedUserRows: sessionRows.filter(row => row.messageRole === 'user')
          .map(({ sidechainId: _sidechainId, ...row }) => ({ ...row, updatedAt: row.createdAt })) } }) };
    }
    const id = [...sessions.keys()].find(candidate => String(url).includes(`/v2/sessions/${candidate}`));
    if (id) {
      await input.beforeSessionDetailResponse?.(config?.signal);
      return { status: 200, data: { session: sessions.get(id) } };
    }
    if (String(url).includes('/v1/access-keys/')) return { status: 200, data: { accessKey: 'existing' } };
    throw new Error(`Unexpected HTTP read ${String(url)}`);
  });
  // This boundary stores the real creator's row and indexes its tag. It does
  // not derive a creation identity, recipe, attestation or rejoin decision.
  const writes = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    const request = record(body ?? {});
    if (String(url).endsWith('/lookup-by-tags')) {
      const tags = Array.isArray(request.tags) ? request.tags : [];
      return { status: 200, data: { sessions: tags.flatMap(tag => {
        const id = creations.get(String(tag));
        return id ? [sessions.get(id)] : [];
      }) } };
    }
    if (String(url).endsWith('/v1/sessions')) {
      const tag = String(request.tag);
      if (input.refuseSecondCreation && creations.size === 1 && !refusedCreation) {
        refusedCreation = true;
        return { status: 503, data: { error: 'database_transaction_conflict_exhausted', statusCode: 503 } };
      }
      const existingId = creations.get(tag);
      if (existingId) return { status: 200, data: { session: sessions.get(existingId), created: false } };
      const id = `session-born-${creations.size + 1}`;
      const shared = record(request.sharedMetadata);
      const created = V2SessionByIdResponseSchema.parse({ session: { ...addSession(id),
        active: false, metadata: shared.ciphertext, ownerMetadata: request.ownerMetadata } }).session;
      sessions.set(id, created); creations.set(tag, id);
      return { status: 200, data: { session: created, created: true } };
    }
    const id = [...sessions.keys()].find(candidate => String(url).includes(`/sessions/${candidate}/unarchive`));
    if (id) {
      const session = sessions.get(id)!;
      sessions.set(id, { ...session, archivedAt: null });
      return { status: 200, data: { success: true, archivedAt: null } };
    }
    throw new Error(`Unexpected HTTP write ${String(url)}`);
  });
  // The OS launch acknowledgement is the boundary. The private RPC settlement
  // remains real, including its advertised fresh-create outcome requirement.
  const privateSpawnHandlers = new Map<string, RpcHandler>();
  registerPrivateSpawnSessionRpcHandlers({
    rpcHandlerManager: { registerHandler(method, handler) { privateSpawnHandlers.set(method, handler); } },
    requireSessionCreationOutcome: true,
    spawnLifecycleHandler: createSpawnNewSessionLifecycleActionHandler({
      spawnSession: async request => {
        if (!request.existingSessionId || !sessions.has(request.existingSessionId)) throw new Error('Expected committed Session');
        // Native initialization may fail after process-launch acknowledgement.
        if (input.failedBirth) return { type: 'success', sessionId: request.existingSessionId };
        const session = sessions.get(request.existingSessionId)!;
        sessions.set(session.id, { ...session, active: true, activeAt: Date.now() });
        return { type: 'success', sessionId: request.existingSessionId };
      },
      awaitAgentSessionOpen: async ({ sessionId: openedSessionId }) => ({
        status: 'opened', request: { kind: 'resume', sessionId: openedSessionId, cwd: '/repo/channels' },
      }),
      stopSession: async () => true,
    }),
  });
  let attachments: ReturnType<typeof createTargetComposerAttachmentRegistry> | undefined;
  const { executor, deps } = createCliActionExecutorHarness({ token, credentials,
    sessionId, ...crypto, rawSession: {}, serverId: 'server-1', serverHttpBaseUrl,
    actionsSettingsProvider: createActionSettingsProvider({ getAccountSettings: () => accountSettingsParse({}) }),
    resolveComposerAttachmentSendPreparation: () => attachments ?? null,
    sessionSpawnDirectTargetTransport: { machineId: machineId,
      readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1, metadata: {} }),
      prepare: async () => ({ ok: true, directory: '/repo/channels', directoryKind: 'path', directoryCreationRequired: false, checkout: null }),
      spawnedSession: { spawn: async raw => {
        const request = SpawnDaemonSessionRequestSchema.parse(raw);
        spawnRequests.push(request);
        if (!request.existingSessionId || !sessions.has(request.existingSessionId)) throw new Error('Spawn must reach the real committed Session');
        return await privateSpawnHandlers.get(RPC_METHODS.SPAWN_HAPPY_SESSION)!(request);
      }, resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }) } },
    machineAdmissionTransport: async request => {
      const repeated = admissions.find(previous => previous.localId === request.localId);
      if (repeated) {
        const equalityIntent = (row: typeof request) => serializeSessionInputRequestEqualityIntentV1({
          requestEnvelope: row.content, requestedAction: row.requestedAction,
        });
        return equalityIntent(repeated) === equalityIntent(request)
          ? { status: 'alreadyAccepted', localId: request.localId }
          : { status: 'rejected', code: 'session_input_idempotency_conflict' };
      }
      admissions.push(request);
      if (input.machineAdmissionTransport) return await input.machineAdmissionTransport(request);
      const body = record(openSessionStoredContent({ ...crypto, content: request.content }));
      const meta = record(body.meta);
      const protectedRequest = SessionInputRequestV1Schema.parse(meta.happierInputRequestV1);
      const receipt = { v: 1, issuer: 'authenticatedMachine' } as const;
      const authority = settleSessionInputRequestV1({ request: protectedRequest, currentSessionPermissionCeiling: 'read-only', inputAdmissionReceipt: receipt });
      const provenance = settleSessionMessageProvenanceV1({ request: protectedRequest,
        requestedProvenance: SessionMessageProvenanceV1Schema.parse(meta.happierProvenanceV1), inputAdmissionReceipt: receipt });
      rows.push({ id: `user-${rows.length + 1}`, seq: rows.length + 1, localId: request.localId, createdAt: Date.now(),
        messageRole: 'user', sidechainId: null, externalShareableActor: 'machine',
        content: sealMessage({ ...body, meta: { ...withSessionInputAuthorityV1(meta, authority), happierProvenanceV1: provenance } }) });
      rowSessions.set(rows.at(-1)!.id, request.sessionId);
      inputAdmissionReceipts.set(rows.at(-1)!.id, receipt);
      if (input.loseAdmissionResponseFor !== undefined && record(body.content).text === input.loseAdmissionResponseFor) {
        return { status: 'outcomeUnknown', localId: request.localId, code: 'session_input_action_execution_failed' };
      }
      return { status: 'accepted', localId: request.localId };
    } });
  const unavailable = async (): Promise<never> => { throw new Error('This journey does not use external Session or system record boundaries'); };
  let activeCore: Awaited<ReturnType<typeof createChannelsJourneyFixture>> | undefined;
  const currentCore = () => {
    if (!activeCore) throw new Error('The Channels occurrence is unavailable');
    return activeCore.kit.readTargetedContributionFixture(CHANNELS_PROVIDER_POINT_REF);
  };
  const isCoreCurrent = () => { try { currentCore(); return true; } catch { return false; } };
  const parsedChannels = parsePluginManifest(PLUGIN_MANIFEST);
  if (!parsedChannels.ok) throw new Error('Expected current Channels declarations');
  const settings = input.settingsRecordStore ? createStablePluginSettingsHost({
    declarations: parsedChannels.manifest.contributes.settings.map(contribution => ({ pluginId: 'happier.channels', contribution })),
    recordStore: input.settingsRecordStore, broker: createStablePluginEventsBroker(),
    onPluginSettingsUnavailable: ({ error }) => { throw error; },
  }).bind({ plugin: { id: 'happier.channels', version: '0.0.0' },
    contribution: { id: 'journey/poll', qualifiedId: 'happier.channels/actions/journey/poll' },
    get occurrenceId() { return currentCore().occurrenceId; }, get sourceCustody() { return currentCore().sourceCustody; },
    correlationId: 'journey-settings', surface: 'background', signal: new AbortController().signal, isOccurrenceCurrent: isCoreCurrent,
  }) : null;
  const createInventory = (channelIngressSessionId?: string) => createPluginSessionsInventory({ credentials, signal: new AbortController().signal,
    currentSessionId: null, sessionScopes: [{ access: ['read', 'write'],
      ...(channelIngressSessionId === undefined ? {} : { sessionIds: [channelIngressSessionId] }) }], isCurrent: isCoreCurrent,
    ...(channelIngressSessionId === undefined ? {} : { channelIngressSessionId }),
    readStoragePolicy: async () => 'optional', readAccountEncryptionCurrentness: async () => currentness,
    ...(input.beforeSessionDetailResponse ? {} : { fetchById: async ({ sessionId }) => sessions.get(sessionId) ?? null }),
    external: { capabilities: unavailable, list: unavailable, closeList: unavailable, attach: unavailable,
      readTranscript: unavailable, followTranscript: unavailable, takeover: unavailable },
    createHandleCapabilities: () => ({ listSystemRecords: unavailable, upsertSystemRecord: unavailable,
      readSystemRecord: unavailable, deleteSystemRecord: unavailable }),
    executeMessageAction: params => executePluginSessionMessageAction({ ...params, execute: executor.execute,
      pluginId: input.wrongSessionCaller ? '' : 'happier.channels', contributionLocalId: 'journey/poll',
      occurrenceId: currentCore().occurrenceId, sourceCustody: currentCore().sourceCustody,
      resolveCallerMaterialization: () => channelMaterialization,
      ...(input.actionRequestAttributionV1 ? { admittedAuthority: { actionRequestAttributionV1: input.actionRequestAttributionV1,
        // The connection's own Account asked. Another person's work never writes with it (ce83016004e).
        runtimeAccountId: input.actionRequestAttributionV1.requester?.accountId } } : {}),
    }),
  } satisfies PluginSessionsInventoryParams);
  const actions = createPluginInvocationActionsService({ seed: {
    plugin: { id: 'happier.channels', version: '0.0.0' }, contribution: { id: 'journey/poll', qualifiedId: 'happier.channels/actions/journey/poll' },
    get occurrenceId() { return currentCore().occurrenceId; }, get sourceCustody() { return currentCore().sourceCustody; }, surface: 'background',
    signal: new AbortController().signal, isOccurrenceCurrent: isCoreCurrent, resolveCurrentPluginMaterializationRef: () => channelMaterialization,
  }, actionExecutor: { async execute(action, value, context) {
    const result = await executor.execute(action, value, context);
    if (action === 'session.transcript.get') transcriptPages.push(result.ok ? result.result : result);
    return result;
  } }, invokeContributedAction: unavailable });
  const inventory = createInventory();
  const forChannelIngress: PluginServices['sessions']['forChannelIngress'] = async (_row, targetId) => {
    // This starts at the scoped host port. The production registry owns Account admission.
    return createChannelIngressSessions({
      homeUrl: serverHttpBaseUrl,
      boundSessionId: targetId,
      createExactInventory: id => createInventory(id),
      runAtHome: runWithServerHttpBaseUrl,
      executeAction: actions.execute,
    });
  };
  const connection = createCurrentConversationConnectionFixture({ connectionId: 'connection-1',
    ...(input.socket ? { transport: { kind: 'socket' as const }, replayContinuity: 'sessionBound' as const } : {}), authority: {
    providerPluginId: pluginId, providerContributionSelection: { contributionId: 'fixture' }, providerSetupInput: {}, credentialRef: null,
    transportOrigin: { serverIdentityId: 'srv_plugin_testkit', materializationRef: providerMaterialization },
    providerConnectionKey: 'fixture:provider', providerConfig: {}, integrationPrincipal: { id: 'fixture:integration', label: 'Parcel support' },
    routingIdentityKey: 'r'.repeat(43), authorityEpoch: 1 } });
  const binding = { id: 'binding-1', 'record-kind': 'binding', v: 1, 'connection-id': connection.id, 'binding-id': 'binding-1',
    'created-at': 1, 'updated-at': 1, ...(!input.router ? { 'session-id': sessionId } : {}), payload: { endpoint, authorityEpoch: 1, enabled: true, deletionState: 'none',
      target: ConversationBindingTargetV1Schema.parse(input.router ? { kind: 'threadRouter', principalGroups: [{ id: 'brief', principalIds: ['sender-1'] }], routes: [{ id: 'intake',
        when: { group: 'brief', forwarded: 'any' }, policy, recipe: { executionTarget: { serverId: 'server-1', machineId: machineId },
          directory: { kind: 'path', path: '/repo/channels' }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
          connectedServices: { v: 2, bindingsByServiceId: {} }, memoryEnabled: false,
          ...(input.failedBirth ? { permissionMode: 'read-only', allowedTools: [], unlistedTools: 'deny',
            configuration: { mode: { value: null, updatedAtMs: 1 }, model: { value: 'recipe-model', updatedAtMs: 1 },
              permissionIntent: { value: 'read-only', updatedAtMs: 1 }, options: {} } } : {}) } }] }
        : { kind: 'session', sessionId, policy: { ...policy, ...(input.replyMode ? { replyMode: input.replyMode } : {}) } }), allowedPrincipalIds: input.allowedPrincipalIds ?? ['sender-1'], allowBotSenders: false,
      inputMode: 'allAllowedMessages', inboundDebounceMs: 0, linkPreviewPolicy: 'suppress', senderFeedback: 'off',
      ...(input.defaultApprovalProfileId === undefined ? {} : { defaultApprovalProfileId: input.defaultApprovalProfileId }) } };
  const core = await createChannelsJourneyFixture({ provider, providerManifest: definition.manifest, connection, binding,
    sessions: { ...inventory, forChannelIngress }, actions,
    notifications: { send: async () => ({ deliveries: [], replayed: false }) },
    ...(settings ? { settings } : {}),
    logger: { debug() {}, info: (_message, fields) => { diagnostics.push(fields); },
      warn: (_message, fields) => { diagnostics.push(fields); }, error() {}, diagnostic() {} },
    resolveCurrentProviderExecutionOrigin: () => ({ serverIdentityId: 'srv_plugin_testkit', materializationRef: providerMaterialization }),
    resolveCurrentPluginMaterializationRef: () => channelMaterialization }).catch(async error => {
      await provider.dispose(); http.mockRestore(); writes.mockRestore(); rpcBoundary.mockRestore();
      exactMachineRpcBoundary.mockRestore(); machineRpcBoundary.mockRestore();
      vi.unstubAllGlobals(); resetServerFeaturesClientForTests();
      throw error;
    });
  activeCore = core;
  attachments = createTargetComposerAttachmentRegistry({
    declaredAttachments: (PLUGIN_MANIFEST.contributes?.composerAttachments ?? []).map(declaration => ({
      ...declaration, attachment: { pluginId: 'happier.channels', localId: declaration.id },
    })),
    targetRegistrations: [{ pluginId: 'happier.channels', occurrenceId: currentCore().occurrenceId,
      registration: { family: 'composerAttachments', localId: 'channel-file', value: CHANNEL_FILE_ATTACHMENT_RUNTIME } }],
    resolveOccurrenceLifecycle: () => ({ isCurrent: isCoreCurrent, retirementSignal: new AbortController().signal }),
    activateAttachmentOnDemand: async () => {},
    createInvocationContext: () => { throw new Error('Channel-file has no admission-phase callback'); },
  });
  if (!input.router) await core.state.put(createConversationSessionProjectionFrontierRow({ bindingId: binding.id,
    targetSessionId: sessionId, transcriptCursor: null, lastScannedSeq: 0, revision: 1, now: Date.now() }), { expectedRevision: 'absent' });
  function answer(text: string, consumedLocalIds?: readonly string[]) {
    const users = consumedLocalIds
      ? consumedLocalIds.map(localId => rows.find(row => row.localId === localId))
      : [rows.at(-1)];
    const [user] = users;
    if (!user || users.some(row => !row)) throw new Error('Answer requires admitted inputs');
    const seq = rows.length + 1;
    rows.push({ id: `answer-${seq}`, seq, localId: null, createdAt: Date.now(), messageRole: 'agent', sidechainId: null,
      content: sealMessage({ role: 'agent', content: { type: 'text', text } }) });
    rowSessions.set(rows.at(-1)!.id, rowSessions.get(user.id)!);
    turns.push(SessionTurnV1Schema.parse({ turnId: `turn-${seq}`, status: 'completed', startedAt: 1, updatedAt: 2,
      transcriptAnchors: { startSeqInclusive: Number(user.seq), endSeqInclusive: seq, userMessageSeqs: users.map(row => Number(row!.seq)), finalAssistantMessageSeq: seq } }));
  }
  async function answerQueuedInputs(afterFirstDispatch?: () => Promise<void>, options: {
    startIndex?: number;
    stopWithoutReply?: boolean;
  } = {}) {
    type RuntimeEvent = AgentSessionRuntimeEvent extends infer Event
      ? Event extends AgentSessionRuntimeEvent ? Omit<Event, 'sessionId' | 'sequence' | 'emittedAtMs'> : never
      : never;
    let sequence = 0;
    let observe: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    const emit = (event: RuntimeEvent) => observe?.({
      ...event, sessionId, sequence: ++sequence, emittedAtMs: Date.now(),
    });
    const dispatched: AgentSessionSendRequest[] = [];
    const { operations: runtime } = createNativeAgentSessionOperations({
      host: {
        logger: { debug() {}, warn() {}, infoFile() {} },
        classifyRuntimeIssue() { throw new Error('Unexpected Agent runtime exit'); },
      },
      expectedSessionId: sessionId,
      conversation: {
        signal: new AbortController().signal, delivery: ['newTurn', 'steer'], cancellation: { declared: false },
      },
      session: {
        watch(listener) {
          observe = listener;
          return { dispose() { observe = undefined; } };
        },
        dispose() {},
        async send(request) {
          expect(request.causalPermissionAuthority?.sourceAuthority?.sourceRevisionOrEpoch).toBe('1:1');
          dispatched.push(request);
          publishAgentSessionInputCustody(request, { kind: 'accepted' }, emit);
          return { status: 'admitted' };
        },
      },
    });

    const finish = async (turnId: string) => {
      // The Agent echoes only messages the real host dispatched into this turn.
      // The in-memory Home boundary records those committed inputs and output.
      const inputs = dispatched.splice(0);
      if (options.stopWithoutReply) {
        const userMessageSeqs = inputs.flatMap(request => request.inputIds.map(localId =>
          Number(rows.find(row => row.localId === localId)?.seq)));
        turns.push(SessionTurnV1Schema.parse({ turnId, status: 'cancelled', startedAt: 1, updatedAt: 2,
          transcriptAnchors: { startSeqInclusive: userMessageSeqs[0], endSeqInclusive: userMessageSeqs.at(-1), userMessageSeqs } }));
        emit({ kind: 'turn-cancelled', turnId, cause: 'user' });
        await runtime.waitForTurnCompletion();
        return;
      }
      const text = inputs.map(request => request.input.text).join(' + ');
      answer(text, inputs.flatMap(request => request.inputIds));
      emit({ kind: 'transcript-message-committed', turnId, role: 'assistant', text, messageId: `agent-${turnId}` });
      emit({ kind: 'turn-complete', turnId });
      await runtime.waitForTurnCompletion();
    };
    let activeTurnId: string | undefined;
    try {
      const startIndex = options.startIndex ?? 0;
      for (let index = startIndex; index < admissions.length; index += 1) {
        const admission = admissions[index]!;
        const row = rows.find(row => row.localId === admission.localId);
        if (!row) throw new Error('Expected the committed input');
        const envelope = record(row.content);
        if (envelope.t !== 'plain') throw new Error('Expected a plain input envelope');
        const body = record(envelope.v);
        const meta = {
          localId: admission.localId,
          userMessageSeq: Number(row.seq),
          causalPermissionAuthority: readSessionInputCausalPermissionAuthorityV1(record(body.meta), 'stored') ?? undefined,
        };
        const { text } = record(body.content);
        if (typeof text !== 'string') throw new Error('Expected the stored prompt text');
        const candidate = { localId: admission.localId, position: index, requestedAction: admission.requestedAction };
        if (activeTurnId) {
          const selection = selectPendingProviderInvocation({ rows: [candidate], foregroundState: 'active_steerable',
            deliveryTiming: 'after_runtime_idle', readRuntimeActivity: () => 'active' });
          if ('providerAction' in selection && selection.providerAction === 'steer') {
            await runtime.steerInFlightTurn(text, meta);
            continue;
          }
          await finish(activeTurnId);
        }
        expect(selectPendingProviderInvocation({ rows: [candidate], foregroundState: 'ready',
          deliveryTiming: 'after_runtime_idle', readRuntimeActivity: () => 'idle' }))
          .toEqual({ localId: admission.localId, providerAction: 'send' });
        activeTurnId = `channel-turn-${index + 1}`;
        await runtime.sendTurnPrompt(text, { ...meta, turnId: activeTurnId });
        emit({ kind: 'turn-start', startedBy: 'host', turnId: activeTurnId });
        if (index === startIndex) await afterFirstDispatch?.();
      }
      if (activeTurnId) await finish(activeTurnId);
    } finally {
      await runtime.resetOrDisposeRuntime('runtime_recovery');
    }
  }
  function validateWrites() {
    for (const [collection, schema] of [[core.state, CHANNEL_STATE_COLLECTION.schema], [core.deliveries, CHANNEL_DELIVERIES_COLLECTION.schema]] as const) {
      const compiled = compilePluginJsonSchema(schema);
      for (const row of collection.rows.values()) expect(isValidPluginJsonSchemaValue(compiled, row.value), row.rowId).toBe(true);
    }
  }
  async function readReceivingActionContext() {
    const user = [...rows].reverse().find(row => row.messageRole === 'user');
    const { meta } = record(openSessionStoredContent({ ...crypto, content: user?.content }));
    const context = {
      surface: 'agent' as const,
      authority: 'account_automation' as const,
      defaultSessionId: sessionId,
      actionCaller: { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 },
      causalPermissionAuthority: materializeSessionInputCausalPermissionAuthorityV1(readSessionInputCausalPermissionAuthorityV1(meta, 'stored')),
      actionRequestAttributionV1: readSessionInputAuthority(meta, 'stored')?.actionRequestAttributionV1,
    };
    const reference = await deps.readActionApprovalProfileId?.(context);
    if (!reference || 'ok' in reference) throw new Error('Expected the receiving Session Action profile');
    return { ...context, ...reference };
  }
  return { ...core, actions, pending, delivered, admissions, sessions, inventory, creations, spawnRequests, transcriptPages, diagnostics, answer, answerQueuedInputs, validateWrites, rpcRequests, readReceivingActionContext,
    pollWithSignal: (signal: AbortSignal) => core.kit.invokeAction('journey/poll', {}, {
      surface: 'plugin', signal, services: channelsTargetedContributionServices(core.kit, [definition.manifest]),
    }),
    async dispose() { await core.dispose(); await provider.dispose(); http.mockRestore(); writes.mockRestore(); rpcBoundary.mockRestore();
      exactMachineRpcBoundary.mockRestore(); machineRpcBoundary.mockRestore();
      activeCore = undefined;
      vi.unstubAllGlobals(); resetServerFeaturesClientForTests(); } };
}

