import { createCliChannelsJourney as journey } from './channelsJourney.composed.testkit';
import { describe, expect, it, vi } from 'vitest';
import axios, { CanceledError } from 'axios';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import credentialAxios from '@/api/client/credentialAxios';
import { Client } from '@modelcontextprotocol/client';
import { McpServer, InMemoryTransport } from '@modelcontextprotocol/server';
import { registerHappierMcpBuiltInTools } from '@/mcp/server/registerHappierMcpBuiltInTools';
import { createDeferred } from '@/testkit/async/deferred';
import { AccountEncryptionCurrentnessResponseSchema, materializeWorkflowAcceptedSnapshotV1, type WorkflowDefinitionV1, SessionSharedMetadataV1Schema, SessionOwnerMetadataV1Schema, createPlainSessionOwnerMetadataEnvelopeV1, V2SessionByIdResponseSchema } from '@happier-dev/protocol';
import { ConversationObservationV1Schema, type ConversationObservationV1, ConversationDeliveryResolveInputV1Schema, ConversationDeliveryResolveResultV1Schema } from '@happier-dev/channels-protocol/v1';
import { parsePluginManifest } from '@happier-dev/plugin-sdk/manifest';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions';
import { CONVERSATION_MANAGEMENT_ACTION_IDS_V1, READ_CHANNEL_ANSWER_ROUTE_ACTION_ID, SEND_CHANNEL_ANSWER_ACTION_ID, SEND_CHANNEL_ANSWER_ACTION_REF } from '@happier-dev/channels-protocol/v1';
import { ActionPolicyInputSchemas } from '@happier-dev/protocol/actions/actionPolicyActionFamily';
import { isActionPolicyActionId } from '@happier-dev/protocol/actions/actionPolicyActionIds';
import { executeSessionApprovalConsentPolicyV1 } from '@happier-dev/protocol/actions/sessionApprovalConsentPolicyV1';
import { loadSessionApprovalConsentsV1, type SessionApprovalConsentsStoreV1 } from '@happier-dev/protocol/actions/sessionApprovalConsentsV1';
import { TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { admitTargetActionApprovalTransition } from '@happier-dev/protocol/approvals/targetActionApprovalRequestTransition';
import { createExternalActionRuntime } from '@/daemon/externalActions/externalActionRuntime.testkit';
import { createDaemonExternalActionContributedApprovalReplay, createDaemonExternalActionContributedInvoker } from '@/daemon/externalActions/createDaemonExternalActionContributedInvoker';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';
import { resolveActionApprovalRouting } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { createPluginJsonSchemaZodValueAdapter } from '@happier-dev/protocol/plugins/actions/json-schema-validation';

import { CHANNEL_DELIVERIES_COLLECTION } from '../../../../../packages/plugins/channels/src/collections';
import { CHANNELS_PLUGIN } from '../../../../../packages/plugins/channels/src/manifest';
import { readConversationOutwardDeliveryResolutionPage } from '../../../../../packages/plugins/channels/src/outwardDelivery';
import { callSessionRpc } from '@/session/transport/rpc/sessionRpc';
import { createTargetActionInvocationRegistry } from '@/plugins/runtime/invocation/targetActionRegistry';
import { createTargetActionHostBindingResolver } from '@/plugins/runtime/hostAccess/resolve';
import { createUnavailablePluginServicesFactory } from '@/plugins/runtime/invocation/services/factory';
import { createManagedPluginSourceCustody } from '@/plugins/runtime/lifecycle/contributions/runtimeIdentity.testkit';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { buildWorkflowActionContext } from '@/daemon/workflows/daemonRuntime';
import { createWorkflowCoordinator } from '@/daemon/workflows/coordinator';
import { createInMemoryWorkflowCoordinatorStore } from '@/daemon/workflows/workflowCoordinator.testkit';
import { buildPluginContributionRegistry } from '@/plugins/projection/registry/normalize/package';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { createCommittedContributedActionSchemaReader } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { ActionDefinitionV1Schema } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { requestInactiveSessionResume } from './requestInactiveSessionResume';
import { tryDecryptSessionOwnerMetadata, tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { createBaseSessionForAttach } from '@/agent/runtime/createBaseSessionForAttach';
import { ApiClient } from '@/api/api';
import { createHappierMcpServer } from '@/mcp/createHappierMcpServer';
import { createSessionDaemonAuthorityFixture } from '@/mcp/runtime/sessionDaemonAuthority.testkit';
import { createScopedRuntimeActionSettingsProvider } from '@/settings/scopedRuntimeActionSettingsProvider';
import { actionSpecToActionDefinitionV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { READ_CHANNEL_ANSWER_ROUTE_ACTION_REF } from '@happier-dev/channels-protocol/v1';
import { BasePermissionHandler } from '@/agent/permissions/BasePermissionHandler';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import type { Metadata } from '@/api/types';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';

// Only the child process's Socket.IO transport is replaced. Its attach owner,
// Session client constructor and runtime-handler registration remain real.
vi.mock('socket.io-client', () => ({ io: () => createApiSessionSocketStub() }));

// External authentication and RPC transport are system boundaries. The real
// Session Action executor beneath them owns spawn, archive and turn control.
vi.mock('@/auth/validateStoredAuthTokenAgainstActiveServer', async importOriginal => ({
  ...await importOriginal<typeof import('@/auth/validateStoredAuthTokenAgainstActiveServer')>(),
  validateStoredAuthTokenAgainstActiveServer: async () => ({ state: 'valid' }),
}));
vi.mock('@/session/transport/rpc/sessionRpc', async importOriginal => ({
  ...await importOriginal<typeof import('@/session/transport/rpc/sessionRpc')>(), callSessionRpc: vi.fn(),
}));
vi.mock('@/session/transport/rpc/machineRpc', async importOriginal => ({
  ...await importOriginal<typeof import('@/session/transport/rpc/machineRpc')>(),
  callExactMachineRpc: vi.fn(),
  callMachineRpc: vi.fn(),
}));

class CustomerQuestionHandler extends BasePermissionHandler {
  protected getLogPrefix() { return '[Customer question]'; }
}

const pluginId = 'test.channel.journey';
const endpoint = { kind: 'direct', audience: 'direct', id: 'mailbox' } as const;
const currentness = AccountEncryptionCurrentnessResponseSchema.parse({ mode: 'plain', version: 1,
  signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });

function observation(id: string, text: string, thread = false): ConversationObservationV1 {
  const now = Date.now();
  return ConversationObservationV1Schema.parse({ v: 1, occurrenceId: `occurrence:${id}`, occurredAt: now,
    transport: { kind: 'poll' }, endpoint: thread ? { kind: 'thread', audience: 'direct', id: 'thread-1', parentId: endpoint.id, label: 'Furniture lead' } : endpoint,
    actor: { principalId: 'sender-1', label: 'Ada', kind: 'human', isIntegrationSelf: false },
    message: { id, text, providerTimestamp: now, addressingEvidence: 'none', contentProvenance: 'original' } });
}

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an object');
  return value as Record<string, unknown>;
}


describe('registered Channels composed journeys through real CLI Session admission', { timeout: 60_000 }, () => {
  it.each([
    { accountMode: 'plain', bot: true, audience: 'shared', replyMode: 'ask_first' },
    { accountMode: 'e2ee', bot: true, audience: 'shared', replyMode: 'ask_first' },
    { accountMode: 'plain', bot: false, audience: 'shared', replyMode: undefined },
    { accountMode: 'plain', bot: true, audience: 'direct', replyMode: undefined },
  ] as const)('defaults a new Link from verified Session and audience facts ($accountMode, Bot=$bot, $audience)', async ({
    accountMode, bot, audience, replyMode,
  }) => {
    const sessionId = 'kept-session-for-link';
    const fixture = await journey({ accountMode, sessionId, markInitialSessionAsBot: bot, router: true });
    try {
      const connection = await fixture.state.get('connection-1');
      if (!connection) throw new Error('Expected the provider-backed connection');
      const shared = audience === 'shared';
      const endpointSelection = shared
        ? { query: 'Customer room', selected: { kind: 'shared', audience, id: 'public-customer-room' } }
        : { query: 'Owner inbox', selected: { kind: 'direct', audience, id: 'owner-inbox' } };
      const principalSelection = shared
        ? { query: 'Ada', selected: [{ id: 'sender-1', kind: 'human' }] }
        : { query: 'Owner', selected: [{ id: 'fixture-owner', kind: 'human' }] };
      const result = await fixture.invoke(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingCreate, {
        connectionId: 'connection-1', expectedConnectionRevision: connection.revision,
        endpointSelection, principalSelection, inputMode: shared ? 'directMentionsOnly' : 'allAllowedMessages',
        target: { kind: 'session', sessionId, policy: {
          deliveryMode: 'repliesOnly', permissionCeiling: 'read-only', approvals: { kind: 'off' }, newSession: { kind: 'off' },
        } },
      });
      expect(result).toMatchObject({ kind: 'created', binding: {
        endpoint: { id: endpointSelection.selected.id }, target: { kind: 'session', sessionId },
      } });
      const bindingId = String(record(record(result).binding).id);
      const saved = await fixture.state.get(bindingId);
      expect(record(record(record(saved?.value.payload).target).policy).replyMode).toBe(replyMode);
      expect(fixture.admissions).toHaveLength(0);
      expect(fixture.delivered).toHaveLength(0);
    } finally { await fixture.dispose(); }
  });

  it.each([
    ['plain', 'parent', 'Furniture lead'],
    ['e2ee', 'parent', 'Furniture lead'],
    ['plain', 'thread', 'Furniture lead'],
  ] as const)('edits, sends and changes consent for a customer’s reply (%s, linked %s)', async (accountMode, linkedDestination, conversationName) => {
    const sessionId = 'session-journey-1';
    const fixture = await journey({ accountMode, sessionId, replyMode: 'ask_first' });
    const parsedManifest = normalizePluginManifestV2(CHANNELS_PLUGIN.manifest);
    const declaredAction = parsedManifest.contributes.actions.find(action => action.id === SEND_CHANNEL_ANSWER_ACTION_ID);
    const registeredAction = fixture.kit.registration('actions', SEND_CHANNEL_ANSWER_ACTION_ID);
    if (!declaredAction || !registeredAction) throw new Error('The active Channels plugin must declare and register reviewed send');
    const action = { pluginId: CHANNELS_PLUGIN.manifest.id, localId: SEND_CHANNEL_ANSWER_ACTION_ID };
    const createUnavailableServices = createUnavailablePluginServicesFactory();
    const runtime = createExternalActionRuntime('session', action.pluginId, undefined, undefined, undefined, undefined, {
      resolveHostBinding: createTargetActionHostBindingResolver(),
      createServices: (seed, binding) => ({ ...createUnavailableServices(seed, binding), storage: fixture.storage, actions: fixture.actions }),
    }, 'writesRemote', undefined, { localId: action.localId, declaredAction, registeredAction, hostAccess: parsedManifest.hostAccess?.required });
    const readRouteDeclaration = parsedManifest.contributes.actions.find(action => action.id === READ_CHANNEL_ANSWER_ROUTE_ACTION_ID);
    const readRouteRegistration = fixture.kit.registration('actions', READ_CHANNEL_ANSWER_ROUTE_ACTION_ID);
    if (!readRouteDeclaration || !readRouteRegistration) throw new Error('The active Channels plugin must declare and register the read');
    const readRouteRuntime = createExternalActionRuntime('session', action.pluginId, undefined, undefined, undefined, undefined, {
      resolveHostBinding: createTargetActionHostBindingResolver(),
      createServices: (seed, binding) => ({ ...createUnavailableServices(seed, binding), storage: fixture.storage }),
    }, 'safe', undefined, {
      localId: READ_CHANNEL_ANSWER_ROUTE_ACTION_ID,
      declaredAction: readRouteDeclaration, registeredAction: readRouteRegistration, hostAccess: parsedManifest.hostAccess?.required,
      readLocalObservationAccount: async () => ({
        credentials: { token: `fixture.${Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url')}.signature`, encryption: null },
        serverUrl: 'https://channels-home.example.test',
        serverId: 'server-external',
      }),
    });
    const acquireRuntimeRegistryLease = async () => ({ registry: runtime, source: 'ephemeral' as const, durableRevision: -1, release: async () => {} });
    // Durable rows stand in for the Home transport. Admission, transition, policy and execution use their real owners.
    const approvals = new Map<string, TargetActionApprovalRequestV1>();
    const read = async (id: string) => approvals.has(id) ? structuredClone(approvals.get(id)!) : null;
    const invokeContributedAction = createDaemonExternalActionContributedInvoker({
      acquireRuntimeRegistryLease,
      requestCurrentIntent: createTargetActionCurrentIntentAdapter({
        read, create: async request => {
          const artifactId = `answer-approval-${approvals.size + 1}`;
          approvals.set(artifactId, TargetActionApprovalRequestV1Schema.parse(request));
          return { artifactId, request };
        },
      }),
    });
    const readRouteExecutor = createActionExecutor({
      invokeContributedAction: createDaemonExternalActionContributedInvoker({
        acquireRuntimeRegistryLease: async () => ({
          registry: readRouteRuntime, source: 'ephemeral', durableRevision: -1, release: async () => {},
        }),
      }),
    });
    let consents: Awaited<ReturnType<SessionApprovalConsentsStoreV1['list']>>['items'][number] | undefined;
    const consentStore: SessionApprovalConsentsStoreV1 = {
      list: async () => ({ items: consents ? [consents] : [] }),
      create: async ({ header, body }) => {
        const revision = { headerVersion: 1, bodyVersion: 1 };
        consents = { artifactId: 'session-consent', access: 'owner', header, body, revision };
        return { artifactId: consents.artifactId, revision };
      },
      update: async ({ artifactId, expectedRevision, header, body }) => {
        const revision = { ...expectedRevision, bodyVersion: expectedRevision.bodyVersion + 1 };
        consents = { artifactId, access: 'owner', header, body, revision };
        return { ok: true, revision };
      },
    };
    const openExecutor = () => createActionExecutor({
      invokeContributedAction,
      approvalsGet: ({ artifactId }) => read(artifactId),
      readSessionApprovalConsents: context => context.actionCaller?.kind === 'session'
        ? loadSessionApprovalConsentsV1(consentStore, context.actionCaller.sessionId, context.signal) : Promise.resolve(null),
      settingsDeclarationAction: async ({ actionId, input, context }) => isActionPolicyActionId(actionId)
        ? await executeSessionApprovalConsentPolicyV1(consentStore, actionId, ActionPolicyInputSchemas[actionId].parse(input), context.signal) ?? {}
        : {},
      targetActionApprovalReplay: createDaemonExternalActionContributedApprovalReplay({
        credentials: { token: 'fixture', encryption: null }, acquireRuntimeRegistryLease, isApprovalExecutionOriginCurrent: async () => true,
        targetActionApprovals: {
          targetActionApprovalsGet: ({ artifactId }) => read(artifactId),
          targetActionApprovalsUpdate: async ({ artifactId, request }) => {
            const previous = approvals.get(artifactId);
            if (!previous) throw new Error('Missing approval');
            const transition = admitTargetActionApprovalTransition(previous, request);
            if (transition.ok) approvals.set(artifactId, TargetActionApprovalRequestV1Schema.parse(request));
            return transition;
          },
        },
      }),
    });
    let executor = openExecutor();
    const person: ActionExecutorContext = {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      runtimeAccountId: 'account-1', actionRequestId: 'owner-decision',
    };
    const agent: ActionExecutorContext = {
      surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
      defaultSessionId: sessionId, serverId: 'server-external', serverIdentityId: 'srv_home', runtimeAccountId: 'account-1',
      executionRunTargetMachineId: 'machine-local',
    };
    const applyMode = (mode: 'allowed' | 'ask_first', scope?: NonNullable<TargetActionApprovalRequestV1['approvalPreparation']>['sessionConsentScope'], instruction?: string) => executor.execute('actions.policy.set', {
      actionId: SEND_CHANNEL_ANSWER_ACTION_REF, audience: 'agent', session: { sessionId }, mode,
      ...(scope ? { scope } : {}),
      ...(instruction === undefined ? {} : { instruction }),
    }, person);
    const approve = (artifactId: string, text: string, context = person) =>
      executor.execute('approval.request.decide', { artifactId, decision: 'approve', narrowedInput: { text } }, context);
    const ask = async (id: string, text: string) => {
      fixture.pending.push(observation(id, 'When will my parcel arrive?', true));
      await fixture.poll();
      const admission = fixture.admissions.at(-1);
      const ingress = [...fixture.state.rows.values()]
        .filter(row => row.value['record-kind'] === 'ingress-obligation')
        .map(row => record(row.value.payload).lifecycle);
      expect(admission, JSON.stringify({ diagnostics: fixture.diagnostics, ingress })).toMatchObject({
        sessionId, content: { t: accountMode === 'e2ee' ? 'encrypted' : 'plain' },
      });
      if (!admission?.localId) throw new Error('Missing accepted Session input');
      if (id === 'customer-1') {
        fixture.pending.push(observation('later-customer', 'Can I change my address?', true));
        await fixture.poll();
        expect(fixture.admissions.at(-1)?.localId).not.toBe(admission.localId);
      }
      return executor.execute('action.invoke', {
        action, input: { text, replyToLocalId: admission.localId },
      }, { ...agent, actionRequestId: id });
    };
    try {
      const parent = await fixture.state.get('binding-1');
      if (!parent) throw new Error('Missing linked conversation');
      const linkedEndpoint = linkedDestination === 'thread'
        ? observation('customer-1', 'When will my parcel arrive?', true).endpoint
        : { ...endpoint, label: 'Customer service' };
      await fixture.state.put({ ...parent.value, payload: { ...record(parent.value.payload), endpoint: linkedEndpoint } },
        { expectedRevision: parent.revision });
      await fixture.poll();
      const requested = await ask('customer-1', 'Your parcel arrives Friday.');
      expect(requested, JSON.stringify(requested)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'answer-approval-1' } });
      expect(await read('answer-approval-1')).toMatchObject({
        approvalPreparation: { preview: {
          from: { accountName: 'Parcel support' }, to: { conversationName },
          question: 'When will my parcel arrive?', text: 'Your parcel arrives Friday.',
        } },
      });
      fixture.answer('An ordinary final answer cannot escape review.');
      await fixture.outward();
      expect(fixture.delivered).toEqual([]);

      const other = { ...person, runtimeAccountId: 'recipient' };
      expect(await approve('answer-approval-1', 'My parcel is free.', other)).toMatchObject({ ok: false, errorCode: 'present_user_required' });
      const edited = await approve('answer-approval-1', 'Your parcel arrives Saturday.');
      expect(edited, JSON.stringify(edited)).toMatchObject({ ok: true, result: { status: 'executed' } });
      await fixture.outward();
      expect(fixture.delivered).toHaveLength(1);
      expect(fixture.delivered[0]).toMatchObject({
        endpoint: { kind: 'thread', id: 'thread-1', parentId: endpoint.id },
        replyContext: { replyToMessageId: 'customer-1', threadId: 'thread-1' },
        content: { text: 'Your parcel arrives Saturday.' },
      });
      executor = openExecutor();
      expect(await approve('answer-approval-1', 'Another press after reconnect.')).toMatchObject({ ok: true, result: { status: 'executed' } });
      await fixture.outward();
      expect(fixture.delivered).toHaveLength(1);

      const sessionConsentScope = (await read('answer-approval-1'))?.approvalPreparation?.sessionConsentScope;
      if (!sessionConsentScope) throw new Error('The review did not retain an exact consent scope');
      const replyToLocalId = fixture.admissions[0]?.localId;
      if (!replyToLocalId) throw new Error('Missing accepted Session input');
      const profileRead = vi.spyOn(credentialAxios, 'get').mockResolvedValueOnce({
        status: 200, data: { id: 'account-1', name: 'Parker' },
      });
      const serverUrl = 'https://channels-home.example.test';
      const session = createMutableApiSessionClientFixture({
        sessionId, serverBinding: { serverId: 'server-external', serverUrl }, metadata: createTestMetadata(),
        overrides: { readQuestionSessionSnapshot: async id => ({
          sessionId: id, accountId: 'account-1', managerSessionId: null,
          managerPolicy: { preset: 'everything' }, available: true, answersWorkerQuestions: true,
        }) },
      });
      new CustomerQuestionHandler(session);
      const daemon = await createSessionDaemonAuthorityFixture({ sessionId, execute: async operation => {
        if (operation.actionId === 'action.spec.get') {
          expect(operation.input).toEqual({ id: READ_CHANNEL_ANSWER_ROUTE_ACTION_REF });
          const spec = actionSpecToActionDefinitionV1(getActionSpec('action.spec.get'), { includeOutputSchema: false });
          return { ok: true, result: { actionSpec: {
            ...spec, id: READ_CHANNEL_ANSWER_ROUTE_ACTION_REF, executionPlacement: 'machine',
          } } };
        }
        expect(operation.actionId).toBe('action.invoke');
        expect(operation.input).toEqual({
          action: { ...action, localId: READ_CHANNEL_ANSWER_ROUTE_ACTION_ID }, input: { replyToLocalId },
        });
        return await readRouteExecutor.execute('action.invoke', operation.input, agent);
      } });
      const turn = new AbortController();
      const sessionMcp = createHappierMcpServer({
        ...session,
        getWorkDepth: () => 0,
        getHostTurnWorkDepth: () => 0,
        getActiveTurnAdmissionWitness: () => ({
          turnId: 'customer-turn', inputId: replyToLocalId, userMessageSeq: 1, userMessageSeqs: [1],
          agentStartCaller: { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 },
          causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'default' as const },
        }),
        getActiveTurnPermissionWitness: () => ({
          turnId: 'customer-turn', inputId: replyToLocalId,
          causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'default' as const },
        }),
      }, {
        authorityScope: 'session',
        sessionCredentials: { token: 'channels-session-token', encryption: null },
        actionsSettingsProvider: createScopedRuntimeActionSettingsProvider(normalizeActionsSettingsV1({ v: 1 })),
        toolExecutionSignal: turn.signal,
      });
      const questionClient = new Client({ name: 'channels-consent-proposal', version: '1' });
      const [questionClientTransport, questionServerTransport] = InMemoryTransport.createLinkedPair();
      try {
        await sessionMcp.mcp.connect(questionServerTransport);
        await questionClient.connect(questionClientTransport);
        const proposal = { actionRef: SEND_CHANNEL_ANSWER_ACTION_REF, sentence: 'Answer delivery questions.', replyToLocalId };
        const proposed = await runWithServerHttpBaseUrl(serverUrl, () => questionClient.callTool({
          name: 'session_needs_you_raise',
          arguments: { type: 'decision', mode: 'continue', assumption: 'Keep asking before sending.', lasting: false, questionKind: 'wording', proposal },
        }));
        expect(proposed, JSON.stringify(proposed)).not.toHaveProperty('isError', true);
        expect(Object.values(session.getAgentStateSnapshot()?.requests ?? {})).toMatchObject([{ questionV1: {
          proposal: { actionRef: proposal.actionRef, sentence: proposal.sentence, accountName: 'Parcel support',
            ownerName: 'Parker', people: conversationName, scope: sessionConsentScope },
        } }]);
      } finally {
        turn.abort();
        await questionClient.close();
        await sessionMcp.mcp.close();
        await daemon.close();
        profileRead.mockRestore();
      }
      await fixture.outward();
      expect(fixture.delivered).toHaveLength(1);
      expect(await applyMode('allowed', sessionConsentScope)).toMatchObject({ ok: true, result: { mode: 'allowed' } });
      expect(await ask('customer-missing-instruction', 'An answer without a confirmed instruction.')).toMatchObject({
        ok: true, result: { kind: 'approval_request_created' },
      });
      await fixture.outward();
      expect(fixture.delivered).toHaveLength(1);
      const confirmed = Object.values(session.getAgentStateSnapshot()?.requests ?? {})[0]?.questionV1?.proposal;
      if (!confirmed?.scope) throw new Error('Missing durable customer answer proposal');
      expect(await applyMode('allowed', confirmed.scope, confirmed.sentence)).toMatchObject({ ok: true, result: { mode: 'allowed' } });
      const mcp = new McpServer({ name: 'channels-consent', version: '1' });
      const client = new Client({ name: 'channels-consent-client', version: '1' });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      let automatic: Awaited<ReturnType<typeof ask>> | undefined;
      registerHappierMcpBuiltInTools(mcp, { sessionId, surface: 'agent', deps: {
        changeTitle: async () => ({ success: true }),
        async executeActionByToolName() {
          automatic = await ask('customer-2', 'The parcel has shipped.');
          return automatic;
        },
      } });
      try {
        await mcp.connect(serverTransport);
        await client.connect(clientTransport);
        const rendered = await client.callTool({ name: 'action_execute', arguments: {
          actionId: SEND_CHANNEL_ANSWER_ACTION_REF, input: { text: 'The parcel has shipped.' },
        } });
        expect(automatic, JSON.stringify(automatic)).toMatchObject({
          ok: true, result: { kind: 'accepted', custodyId: expect.any(String), answer: { consentSentence: confirmed.sentence } }, allowedInSession: true,
        });
        expect(rendered.isError).toBe(false);
        if (!automatic?.ok || !Array.isArray(rendered.content)) throw new Error('Expected accepted reply custody');
        expect(rendered.content.flatMap(block => block.type === 'text' ? [JSON.parse(block.text)] : []))
          .toEqual([automatic.result, { allowedInSession: true }]);
      } finally {
        await client.close();
        await mcp.close();
      }
      await fixture.outward();
      expect(fixture.delivered).toHaveLength(2);
      expect(fixture.delivered[1]).toMatchObject({ content: { text: 'The parcel has shipped.' } });

      const wrongSession = await executor.execute('action.invoke', { action, input: { text: 'Wrong Session', bindingId: 'binding-1' } }, {
        ...agent, defaultSessionId: 'unbound-session', actionRequestId: 'wrong-session',
        actionCaller: { kind: 'session', sessionId: 'unbound-session', starterDepth: 0, turnDepth: 0 },
      });
      expect(wrongSession).toMatchObject({ ok: false, errorCode: 'channels_session_answer_binding_unavailable' });
      expect(await applyMode('ask_first')).toMatchObject({ ok: true, result: { mode: 'ask_first' } });
      expect((await loadSessionApprovalConsentsV1(consentStore, sessionId))?.rows)
        .toEqual([{ actionId: SEND_CHANNEL_ANSWER_ACTION_REF, audience: 'agent', mode: 'ask_first' }]);
      const next = await ask('customer-3', 'The parcel has arrived.');
      expect(next, JSON.stringify(next)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'answer-approval-3' } });
      const binding = await fixture.state.get('binding-1');
      if (!binding) throw new Error('Missing linked conversation');
      await fixture.state.put({ ...binding.value, payload: { ...record(binding.value.payload), endpoint: { ...endpoint, id: 'other-mailbox' } } },
        { expectedRevision: binding.revision });
      const refused = await approve('answer-approval-3', 'The parcel arrived today.');
      expect(refused, JSON.stringify(refused)).toMatchObject({
        ok: false, errorCode: 'channels_session_answer_binding_changed',
      });
      expect(await read('answer-approval-3')).toMatchObject({
        status: 'failed', execution: { ok: false, errorCode: 'channels_session_answer_binding_changed' },
      });
      await fixture.outward();
      expect(fixture.delivered).toHaveLength(2);

      const currentBinding = await fixture.state.get('binding-1');
      if (!currentBinding) throw new Error('Missing current conversation');
      await fixture.state.put({ ...currentBinding.value, payload: { ...record(currentBinding.value.payload), endpoint } },
        { expectedRevision: currentBinding.revision });
      expect(await applyMode('allowed', confirmed.scope, confirmed.sentence)).toMatchObject({ ok: true, result: { mode: 'allowed' } });
      const secondBindingId = 'binding-2';
      await fixture.state.put({ ...currentBinding.value, id: secondBindingId, 'binding-id': secondBindingId,
        payload: { ...record(currentBinding.value.payload), endpoint: { ...endpoint, id: 'another-customer' } },
      }, { expectedRevision: 'absent' });
      const secondDestination = await executor.execute('action.invoke', {
        action, input: { text: 'Your order reached our dispatch desk.', bindingId: secondBindingId },
      }, { ...agent, actionRequestId: 'second-destination' });
      expect(secondDestination, JSON.stringify(secondDestination)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    } finally {
      await readRouteRuntime.dispose();
      await runtime.dispose();
      await fixture.dispose();
    }
  });

  it('sends a reply to the Session through its own Home while serving another Home', async () => {
    const sessionId = 'owned-by-channels-home';
    const fixture = await journey({ sessionId, beforeSessionDetailResponse: async () => {} });
    try {
      await fixture.poll();
      const session = fixture.sessions.get(sessionId);
      if (!session) throw new Error('Expected the bound Session');
      // Sending after restore refreshes the archived Session via the actual HTTP transport.
      fixture.sessions.set(sessionId, { ...session, archivedAt: Date.now() });
      const get = vi.mocked(axios.get);
      get.mockClear();
      fixture.pending.push(observation('two-home-input', 'Reply from the Session Home'));
      await runWithServerHttpBaseUrl('https://other-home.example.test', () => fixture.poll());

      const details = get.mock.calls.map(([url]) => new URL(String(url)))
        .filter(url => url.pathname === `/v2/sessions/${sessionId}`);
      expect(details.length).toBeGreaterThan(1);
      expect([...new Set(details.map(url => url.origin))]).toEqual(['https://channels-home.example.test']);
      expect(fixture.admissions.map(request => request.sessionId)).toEqual([sessionId]);
    } finally { await fixture.dispose(); }
  });

  it('cancels the inbound Session detail request with the plugin invocation', async () => {
    const releaseResponse = createDeferred();
    let holdResponse = false;
    let lookupStarted = false;
    let requestCancelled = false;
    const fixture = await journey({ beforeSessionDetailResponse: async signal => {
      if (!holdResponse) return;
      lookupStarted = true;
      await new Promise<void>((resolve, reject) => {
        signal?.addEventListener?.('abort', () => {
          requestCancelled = true;
          reject(new CanceledError());
        }, { once: true });
        void releaseResponse.promise.then(resolve);
      });
    } });
    let settled: Promise<unknown> | undefined;
    try {
      await fixture.poll();
      holdResponse = true;
      fixture.pending.push(observation('cancelled-detail', 'Check the Session', true));
      const controller = new AbortController();
      let outcome: unknown;
      settled = fixture.pollWithSignal(controller.signal).then(result => { outcome = result; }, error => { outcome = error; });
      await expect.poll(() => lookupStarted).toBe(true);
      controller.abort();
      await expect.poll(() => outcome).toMatchObject({ code: 'channels_ingress_cancelled' });
      expect(requestCancelled).toBe(true);
      expect(fixture.admissions).toEqual([]);
    } finally {
      releaseResponse.resolve();
      await settled;
      await fixture.dispose();
    }
  });

  it.each(['waiting at start', 'arriving during a turn'] as const)('delivers an isolated reply to each external thread %s', async timing => {
    const fixture = await journey({ allowedPrincipalIds: ['sender-1', 'sender-2'] });
    try {
      const first = observation('existing-thread-message', 'First private question', true);
      const second = ConversationObservationV1Schema.parse({
        ...observation('new-thread-message', 'Second private question', true),
        endpoint: { ...first.endpoint, id: 'thread-2' },
        actor: { ...first.actor, principalId: 'sender-2', label: 'Lin' },
      });
      const pollFollowUp = async () => {
        fixture.pending.push(second, first);
        await fixture.poll();
      };
      await fixture.poll();
      fixture.pending.push(first);
      await fixture.poll();
      if (timing === 'waiting at start') await pollFollowUp();
      await fixture.answerQueuedInputs(timing === 'arriving during a turn' ? pollFollowUp : undefined);
      expect(fixture.admissions).toHaveLength(2);
      await fixture.outward();
      await fixture.outward();
      expect(fixture.delivered.map(({ content, replyContext }) => [content.text, replyContext])).toEqual([
        ['First private question', { replyToMessageId: 'existing-thread-message', threadId: 'thread-1' }],
        ['Second private question', { replyToMessageId: 'new-thread-message', threadId: 'thread-2' }],
      ]);
    } finally { await fixture.dispose(); }
  });

  it('keeps a correction behind a queued input for another thread', async () => {
    const fixture = await journey();
    try {
      await fixture.poll();
      const first = observation('first-input', 'First question', true);
      const other = ConversationObservationV1Schema.parse({
        ...observation('other-input', 'Other question', true),
        endpoint: { ...first.endpoint, id: 'thread-2' },
      });
      fixture.pending.push(first);
      await fixture.poll();
      await fixture.answerQueuedInputs(async () => {
        fixture.pending.push(other, observation('correction', 'Use the other file', true));
        await fixture.poll();
      });
      await fixture.outward();
      await fixture.outward();
      expect(fixture.admissions.map(({ requestedAction }) => requestedAction.kind)).toEqual([
        'steer_if_active', 'enqueue', 'enqueue',
      ]);
      expect(fixture.delivered.map(({ content, replyContext }) => [content.text, replyContext])).toEqual([
        ['First question', { replyToMessageId: 'first-input', threadId: 'thread-1' }],
        ['Other question', { replyToMessageId: 'other-input', threadId: 'thread-2' }],
        ['Use the other file', { replyToMessageId: 'correction', threadId: 'thread-1' }],
      ]);
    } finally { await fixture.dispose(); }
  });

  it('uses the ordinary steering policy once the other thread has been answered', async () => {
    const fixture = await journey();
    try {
      await fixture.poll();
      const first = observation('answered-input', 'First question', true);
      fixture.pending.push(first);
      await fixture.poll();
      await fixture.answerQueuedInputs();
      await fixture.outward();
      expect(fixture.delivered).toHaveLength(1);
      fixture.pending.push(ConversationObservationV1Schema.parse({
        ...observation('later-input', 'Other question', true),
        endpoint: { ...first.endpoint, id: 'thread-2' },
      }));
      await fixture.poll();
      expect(fixture.admissions.map(({ requestedAction }) => requestedAction.kind)).toEqual([
        'steer_if_active', 'steer_if_active',
      ]);
    } finally { await fixture.dispose(); }
  });

  it('restores same-thread steering after a later turn answers following a stopped turn', async () => {
    const fixture = await journey();
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    async function pollThread(threadId: string, messageId: string, text: string) {
      now += 1;
      const message = observation(messageId, text, true);
      fixture.pending.push(ConversationObservationV1Schema.parse({
        ...message, endpoint: { ...message.endpoint, id: threadId },
      }));
      await fixture.poll();
    }
    try {
      await fixture.poll();
      await pollThread('thread-1', 'stopped-input', 'Stopped question');
      await fixture.answerQueuedInputs(undefined, { stopWithoutReply: true });
      await fixture.outward();
      expect(fixture.delivered).toHaveLength(0);
      await pollThread('thread-2', 'answered-input', 'Separate question');
      expect(fixture.admissions[1]?.requestedAction.kind).toBe('enqueue');
      await fixture.answerQueuedInputs(undefined, { startIndex: 1 });
      await fixture.outward();
      expect(fixture.delivered.map(({ content }) => content.text)).toEqual(['Separate question']);

      await pollThread('thread-3', 'later-input', 'Another question');
      await fixture.answerQueuedInputs(async () => {
        await pollThread('thread-3', 'later-correction', 'Use the other file');
      }, { startIndex: 2 });
      await fixture.outward();
      expect(fixture.admissions.map(({ requestedAction }) => requestedAction.kind)).toEqual([
        'steer_if_active', 'enqueue', 'steer_if_active', 'steer_if_active',
      ]);
      expect(fixture.delivered.map(({ content, replyContext }) => [content.text, replyContext])).toEqual([
        ['Separate question', { replyToMessageId: 'answered-input', threadId: 'thread-2' }],
        ['Another question + Use the other file', { replyToMessageId: 'later-correction', threadId: 'thread-3' }],
      ]);
    } finally {
      clock.mockRestore();
      await fixture.dispose();
    }
  });

  it('keeps an unanswered thread separate when it shares the last answered input’s creation time', async () => {
    const fixture = await journey();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    try {
      await fixture.poll();
      const first = observation('first-input', 'First question', true);
      fixture.pending.push(first, ConversationObservationV1Schema.parse({
        ...observation('other-input', 'Other question', true),
        endpoint: { ...first.endpoint, id: 'thread-2' },
      }));
      await fixture.poll();
      fixture.answer('First answer', [fixture.admissions[0]!.localId]);
      await fixture.outward();
      expect(fixture.delivered.map(({ content }) => content.text)).toEqual(['First answer']);

      fixture.pending.push(observation('correction', 'Use the other file', true));
      await fixture.poll();
      expect(fixture.admissions.map(({ requestedAction }) => requestedAction.kind)).toEqual([
        'steer_if_active', 'enqueue', 'enqueue',
      ]);
    } finally {
      clock.mockRestore();
      await fixture.dispose();
    }
  });

  it('rejoins a queued send after its admission response is lost and the other thread is answered', async () => {
    const fixture = await journey({ loseAdmissionResponseFor: 'Other question' });
    try {
      await fixture.poll();
      const first = observation('first-input', 'First question', true);
      fixture.pending.push(first, ConversationObservationV1Schema.parse({
        ...observation('other-input', 'Other question', true),
        endpoint: { ...first.endpoint, id: 'thread-2' },
      }));
      await fixture.poll();
      expect(fixture.admissions.map(({ requestedAction }) => requestedAction.kind)).toEqual([
        'steer_if_active', 'enqueue',
      ]);
      fixture.answer('First answer', [fixture.admissions[0]!.localId]);
      await fixture.outward();
      expect(fixture.delivered.map(({ content }) => content.text)).toEqual(['First answer']);
      const due = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
      try {
        await fixture.due();
      } finally {
        due.mockRestore();
      }
      expect(fixture.admissions).toHaveLength(2);
      fixture.answer('Other answer', [fixture.admissions[1]!.localId]);
      await fixture.outward();
      expect(fixture.delivered.map(({ content, replyContext }) => [content.text, replyContext])).toEqual([
        ['First answer', { replyToMessageId: 'first-input', threadId: 'thread-1' }],
        ['Other answer', { replyToMessageId: 'other-input', threadId: 'thread-2' }],
      ]);
    } finally { await fixture.dispose(); }
  });

  it.each([false, true])('steers a correction to the same reply destination and sends one answer (thread: %s)', async thread => {
    const fixture = await journey();
    try {
      await fixture.poll();
      fixture.pending.push(observation('first-input', 'First question', thread));
      await fixture.poll();
      await fixture.answerQueuedInputs(async () => {
        fixture.pending.push(observation('correction', 'Use the other file', thread));
        await fixture.poll();
      });
      expect(fixture.admissions).toHaveLength(2);
      await fixture.outward();
      await fixture.outward();
      expect(fixture.delivered.map(({ content, replyContext }) => [content.text, replyContext])).toEqual([
        ['First question + Use the other file', { replyToMessageId: 'correction', ...(thread ? { threadId: 'thread-1' } : {}) }],
      ]);
    } finally { await fixture.dispose(); }
  });

  it('settles a missing Machine placement refusal through real plugin Session admission and replies once', async () => {
    const fixture = await journey();
    try {
      await fixture.poll();
      fixture.pending.push(observation('first-input', 'First input'));
      await fixture.poll();
      expect(fixture.admissions).toHaveLength(1);
      expect(fixture.deliveries.rows.size).toBe(0);
      const session = fixture.sessions.get('session-journey-1');
      if (!session) throw new Error('Expected the admitted Session');
      const ownerMetadata = session.ownerMetadata;
      if (ownerMetadata?.t !== 'plain') throw new Error('Expected the plain owner envelope');
      fixture.sessions.set(session.id, V2SessionByIdResponseSchema.parse({ session: { ...session,
        ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(SessionOwnerMetadataV1Schema.parse({
          ...ownerMetadata.v, workspace: { ...ownerMetadata.v.workspace, machineId: null },
        })),
      } }).session);
      // The real Session handle and Action admission produce the closed typed
      // refusal: no fixture supplies a rejected result to Channels.
      const handle = await fixture.inventory.get(session.id);
      if (!handle) throw new Error('Expected the same Session handle');
      await expect(handle.send({ kind: 'userText', text: 'Follow-up probe', idempotencyKey: 'metadata-refusal-probe' }))
        .resolves.toMatchObject({ status: 'rejected', code: 'session_input_target_unavailable',
          failureCause: { phase: 'session.message.machine_target' } });
      const followUp = observation('follow-up', 'Follow-up input');
      fixture.pending.push(followUp);
      await fixture.poll();
      fixture.pending.push(followUp);
      await fixture.poll();
      expect(fixture.admissions).toHaveLength(1);
      const obligations = [...fixture.state.rows.values()].filter(row => row.value['record-kind'] === 'ingress-obligation');
      expect(obligations.map(row => row.value.payload)).toContainEqual(expect.objectContaining({
        disposition: 'rejected', lifecycle: expect.objectContaining({ phase: 'terminal' }), normalizedIngress: null,
        nonAdmission: { reason: 'targetUnavailable', senderFeedbackEligible: true },
      }));
      const refusals = [...fixture.deliveries.rows.values()].filter(row => row.value['record-kind'] === 'outward-delivery');
      expect(refusals).toHaveLength(1);
      expect(refusals[0]?.value.payload).toMatchObject({
        source: { kind: 'controlResponse', controlKind: 'refusal' }, replyContext: { replyToMessageId: 'follow-up' },
      });
      await fixture.outward();
      await fixture.outward();
      expect(fixture.delivered).toEqual([expect.objectContaining({
        content: { text: expect.stringMatching(/trusted Machine.*online.*reopen.*session/i) },
        replyContext: expect.objectContaining({ replyToMessageId: 'follow-up' }),
      })]);
      fixture.validateWrites();
    } finally { await fixture.dispose(); }
  });

  it('rejoins committed thread births and recovers the same creation key after rollback without resetting the checkpoint', async () => {
    const fixture = await journey({ router: true, refuseSecondCreation: true });
    try {
      await fixture.poll();
      const first = observation('b04', 'First thread', true);
      fixture.pending.push(first);
      await fixture.poll();
      const firstTag = deriveSessionCreationTagV1({ callerCreationNamespace: 'plugin:happier.channels',
        creationKey: 'channel-thread:binding-1:thread-1' });
      const firstSessionId = fixture.creations.get(firstTag);
      expect(firstSessionId).toBeDefined();
      expect(fixture.admissions.map(request => request.sessionId)).toEqual([firstSessionId]);
      const second = ConversationObservationV1Schema.parse({ ...observation('b05', 'Second thread', true),
        endpoint: { ...first.endpoint, id: 'thread-2' } });
      const checkpointBefore = [...fixture.state.rows.values()].find(row => row.value['record-kind'] === 'checkpoint');
      expect(checkpointBefore).toBeDefined();
      fixture.pending.push(second);
      await expect(fixture.poll()).resolves.toEqual({ kind: 'retry' });
      const failure = record(record(fixture.state.rows.get('connection-1')?.value.payload).pollFailure);
      expect(failure).toMatchObject({
        phase: 'retryDue', evidence: { kind: 'action', code: 'spawn_failed' },
      });
      expect(fixture.creations.size).toBe(1);
      expect([...fixture.state.rows.values()].find(row => row.rowId === checkpointBefore!.rowId)).toEqual(checkpointBefore);
      const retryNotBeforeMs = failure.retryNotBeforeMs;
      if (typeof retryNotBeforeMs !== 'number') throw new Error('Expected the retained poll retry time');
      const clock = vi.spyOn(Date, 'now').mockReturnValue(retryNotBeforeMs - 1);
      try {
        await expect(fixture.poll()).resolves.toEqual({ kind: 'ineligible' });
        clock.mockReturnValue(retryNotBeforeMs);
        // The provider redelivers its retained batch on the next eligible poll.
        fixture.pending.push(first, second);
        await expect(fixture.poll()).resolves.toMatchObject({ kind: 'committed' });
      } finally {
        clock.mockRestore();
      }
      fixture.pending.push(ConversationObservationV1Schema.parse({ ...observation('follow-up', 'Original thread follow-up', true) }));
      await fixture.poll();
      const secondTag = deriveSessionCreationTagV1({ callerCreationNamespace: 'plugin:happier.channels',
        creationKey: 'channel-thread:binding-1:thread-2' });
      expect([...fixture.creations.keys()].sort()).toEqual([firstTag, secondTag].sort());
      expect(fixture.spawnRequests.map(request => request.existingSessionId)).toEqual([firstSessionId, fixture.creations.get(secondTag)]);
      expect(fixture.admissions.map(request => request.sessionId)).toEqual([firstSessionId, fixture.creations.get(secondTag), firstSessionId]);
      expect([...fixture.state.rows.values()].filter(row => row.value['record-kind'] === 'binding'
        && record(row.value.payload).parentBindingId === 'binding-1')).toHaveLength(2);
      fixture.validateWrites();
    } finally { await fixture.dispose(); }
  });
  it('retries transient Account currentness through the registered outward cycle and delivers once', async () => {
    const fixture = await journey({ router: true });
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const get = fixture.state.get.bind(fixture.state);
    let unavailable = true;
    const read = vi.spyOn(fixture.state, 'get').mockImplementation(async rowId => {
      const attempting = [...fixture.deliveries.rows.values()].some(row => record(row.value.payload).state === 'attempting');
      if (unavailable && attempting && rowId === 'connection-1') {
        unavailable = false;
        throw new Error('Account read transport disconnected');
      }
      return await get(rowId);
    });
    try {
      const admitted = record(await fixture.invoke('conversation/start-v1', {
        routerBindingId: 'binding-1', audienceGroupId: 'brief', subject: 'Recoverable brief',
        content: { text: 'A transient read must retain this body.' }, sessionId: 'session-journey-1',
      }));
      const request = { custodyId: String(admitted.custodyId) };
      await fixture.outward();
      expect(await fixture.invoke('delivery/read-v1', request)).toMatchObject({ kind: 'ready', delivery: {
        state: 'retryDue', lastOutcome: 'pending',
      } });
      expect(fixture.delivered).toEqual([]);
      unavailable = false;
      await fixture.outward();
      expect(fixture.delivered).toEqual([]);
      now += 1_000;
      await fixture.outward();
      await fixture.outward();
      expect(fixture.delivered).toHaveLength(1);
      expect(await fixture.invoke('delivery/read-v1', request)).toMatchObject({ kind: 'ready', delivery: {
        state: 'delivered', lastOutcome: 'delivered',
      } });
      fixture.validateWrites();
    } finally { read.mockRestore(); clock.mockRestore(); await fixture.dispose(); }
  });

  it.each(['mismatch', 'attempted', 'misbound'] as const)('preserves %s settlement through the registered outward cycle', async scenario => {
    const fixture = await journey({ router: true, ambiguousStart: scenario === 'attempted', wrongDelivery: scenario === 'misbound' });
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const admitted = record(await fixture.invoke('conversation/start-v1', {
        routerBindingId: 'binding-1', audienceGroupId: 'brief', subject: 'Settlement control',
        content: { text: 'Preserve the currentness boundary.' }, sessionId: 'session-journey-1',
      }));
      const request = { custodyId: String(admitted.custodyId) };
      if (scenario === 'mismatch') {
        const binding = await fixture.state.get('binding-1');
        if (!binding) throw new Error('Expected router binding');
        await fixture.state.put({ ...binding.value, payload: { ...record(binding.value.payload), allowedPrincipalIds: [] } },
          { expectedRevision: binding.revision });
      }
      await fixture.outward();
      const expected = scenario === 'mismatch' ? 'notSent' : 'outcomeUnknown';
      expect(await fixture.invoke('delivery/read-v1', request)).toMatchObject({ kind: 'ready', delivery: { state: expected } });
      if (scenario === 'mismatch') {
        // Restoring valid authority never reactivates historical suppression.
        const binding = await fixture.state.get('binding-1');
        if (!binding) throw new Error('Expected router binding');
        await fixture.state.put({ ...binding.value, payload: { ...record(binding.value.payload), allowedPrincipalIds: ['sender-1'] } },
          { expectedRevision: binding.revision });
      }
      now += 60_000;
      await fixture.outward();
      expect(fixture.delivered).toHaveLength(scenario === 'attempted' ? 1 : 0);
      expect(await fixture.invoke('delivery/read-v1', request)).toMatchObject({ kind: 'ready', delivery: { state: expected } });
      fixture.validateWrites();
    } finally { clock.mockRestore(); await fixture.dispose(); }
  });

  it('retries a failed first runtime start in the same committed Session with its recipe and pending inputs intact', async () => {
    const fixture = await journey({ router: true, socket: true, failedBirth: true });
    try {
      const observed = ConversationObservationV1Schema.parse({ ...observation('failed-birth', 'Original input', true), transport: { kind: 'socket' } });
      const entry = { observation: { kind: 'fullText' as const, observation: observed }, eventCandidate: null };
      await expect(fixture.ingest({ connectionId: 'connection-1', entry }))
        .rejects.toMatchObject({ code: 'channels_ingress_stale_authority' });
      await expect(fixture.ingest({ connectionId: 'connection-1', authorityEpoch: 2, entry }))
        .rejects.toMatchObject({ code: 'channels_ingress_stale_authority' });
      expect(fixture.creations.size).toBe(0);
      await fixture.ingest({ connectionId: 'connection-1', authorityEpoch: 1, entry });
      const sessionId = fixture.admissions[0]?.sessionId;
      const session = sessionId ? fixture.sessions.get(sessionId) : undefined;
      if (!session) throw new Error('The failed native start must retain its committed Session and input');
      expect(session.active).toBe(false);
      expect(session.agentState).toBeNull();
      const credentials = { token: 'journey-token', encryption: null };
      const metadata = tryDecryptSessionOwnerMetadataView({ credentials, rawSession: session, accountEncryptionMode: 'plain' });
      if (!metadata) throw new Error('The real committed birth metadata must be readable');
      const requests: unknown[] = [];
      const machineRpcTransport = async (_method: string, request: unknown) => {
        requests.push(request);
        const ownerMetadata = tryDecryptSessionOwnerMetadata({ credentials, rawSession: session, accountEncryptionMode: 'plain' });
        if (!ownerMetadata || !session.ownerMetadata) throw new Error('The child requires the committed owner envelope');
        const attached = await createBaseSessionForAttach({ existingSessionId: session.id,
          metadata: createTestMetadata({ flavor: 'claude', path: '/repo/channels', machineId: 'machine-1' }),
          state: { controlledByUser: false }, sessionAttachSecret: { encryptionMode: 'plain', snapshot: {
            metadata: SessionSharedMetadataV1Schema.parse(JSON.parse(session.metadata)) as Metadata,
            metadataVersion: session.metadataVersion, metadataLayoutVersion: 1,
            ownerMetadata, ownerMetadataEnvelope: session.ownerMetadata,
            agentState: null, agentStateVersion: session.agentStateVersion,
          } },
        });
        const api = await ApiClient.create(credentials);
        const child = await api.sessionSyncClient(attached, { durableMutationDeliveryInitiallyActive: false });
        try {
          expect(child.getMetadataSnapshot()).toMatchObject({ flavor: 'claude',
            sessionCreationCorrespondenceV1: metadata.sessionCreationCorrespondenceV1 });
        } finally { await child.close(); }
        return { type: 'success', sessionId: session.id };
      };
      const resume = (savedMetadata: Record<string, unknown>) => requestInactiveSessionResume({ credentials,
        sessionId: session.id, rawSession: session, metadata: savedMetadata, requestId: 'person-retry', machineRpcTransport });
      // Removing the actual creator's correspondence must refuse before launch.
      const { sessionCreationCorrespondenceV1: _correspondence, ...unbound } = metadata;
      expect(await resume(unbound)).toMatchObject({ ok: false, code: 'unsupported' });
      expect(requests).toEqual([]);
      expect(await resume(metadata)).toEqual({ ok: true });
      expect(requests).toMatchObject([{ type: 'resume-session', sessionId: session.id,
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        permissionMode: 'read-only', modelSelection: { ref: { modelId: 'recipe-model' } },
        sessionCreationCorrespondence: expect.objectContaining({ recipe: expect.objectContaining({ allowedTools: [], unlistedTools: 'deny' }) }),
      }]);
      await fixture.ingest({ connectionId: 'connection-1', authorityEpoch: 1, entry });
      expect(fixture.creations.size).toBe(1);
      expect(fixture.admissions.map(request => request.sessionId)).toEqual([session.id]);
      fixture.validateWrites();
    } finally { await fixture.dispose(); }
  });
  it('reads accepted custody through the registered safe delivery Action before and after provider delivery', async () => {
    const fixture = await journey({ router: true });
    // The host materializes put results through this exact stored-value
    // decoder. A mutable Collection alone misses union-field demotion.
    const storedDeliverySchema = createStoredReadSchema(createPluginJsonSchemaZodValueAdapter(CHANNEL_DELIVERIES_COLLECTION.schema));
    const putDelivery = fixture.deliveries.put.bind(fixture.deliveries);
    fixture.deliveries.put = async (...args: Parameters<typeof fixture.deliveries.put>) => {
      const row = await putDelivery(...args);
      const decoded = { ...row, value: record(storedDeliverySchema.parse(row.value)) };
      fixture.deliveries.rows.set(row.rowId, decoded);
      return decoded;
    };
    try {
      const admitted = record(await fixture.invoke('conversation/start-v1', {
        routerBindingId: 'binding-1', audienceGroupId: 'brief', subject: 'Private read subject',
        content: { text: 'Private read body', html: '<p>' + 'a'.repeat(120 * 1024) + '</p>' }, sessionId: 'session-journey-1',
      }));
      const request = { custodyId: String(admitted.custodyId) };
      const queued = await fixture.invoke('delivery/read-v1', request);
      expect(queued).toMatchObject({ kind: 'ready', delivery: {
        custodyId: request.custodyId, revision: expect.any(Number), state: 'ready', lastOutcome: 'pending',
      } });
      expect(JSON.stringify(queued)).not.toContain('Private read');
      await fixture.outward();
      expect(await fixture.invoke('delivery/read-v1', request)).toMatchObject({ kind: 'ready', delivery: {
        custodyId: request.custodyId, state: 'delivered', lastOutcome: 'delivered',
      } });
      fixture.validateWrites();
    } finally { await fixture.dispose(); }
  });

  it('projects the missing started-thread endpoint and accepts its current custody without resending', async () => {
    const fixture = await journey({ router: true, ambiguousStart: true });
    try {
      await fixture.poll();
      await fixture.invoke('conversation/start-v1', {
        routerBindingId: 'binding-1', audienceGroupId: 'brief', subject: 'Private brief subject',
        content: { text: 'Private brief body' }, sessionId: 'session-journey-1',
      });
      await fixture.outward();
      const page = await readConversationOutwardDeliveryResolutionPage({
        deliveriesCollection: fixture.deliveries as never, connectionId: 'connection-1',
      });
      expect(page.rows).toEqual([expect.objectContaining({
        state: 'outcomeUnknown', createdThreadEndpointRequired: { parentId: 'mailbox' },
      })]);
      expect(JSON.stringify(page)).not.toContain('Private brief');
      const row = page.rows[0]!;
      const request = { custodyId: row.custodyId, expectedRevision: row.revision, resolution: 'accepted' } as const;
      await expect(fixture.invoke('delivery/resolve-v1', request))
        .rejects.toMatchObject({ code: 'channels_delivery_resolve_endpoint_required' });
      await expect(fixture.invoke('delivery/resolve-v1', { ...request,
        endpoint: { kind: 'thread', audience: 'direct', id: 'thread-1', parentId: 'another-mailbox' },
      })).rejects.toMatchObject({ code: 'channels_delivery_resolve_endpoint_required' });
      const accepted = ConversationDeliveryResolveInputV1Schema.parse({ ...request,
        endpoint: { kind: 'thread', audience: 'direct', id: 'thread-1', parentId: 'mailbox' },
      });
      expect(ConversationDeliveryResolveResultV1Schema.parse(await fixture.invoke('delivery/resolve-v1', accepted)))
        .toMatchObject({ kind: 'resolved', custodyId: row.custodyId, resolution: 'accepted' });
      await fixture.outward();
      await fixture.outward();
      expect(fixture.delivered).toHaveLength(1);
      const children = [...fixture.state.rows.values()].filter(child => child.value['record-kind'] === 'binding'
        && record(child.value.payload).parentBindingId === 'binding-1');
      expect(children).toHaveLength(1);
      expect(children[0]?.value.payload).toMatchObject({
        endpoint: accepted.endpoint, target: { kind: 'session', sessionId: 'session-journey-1' },
      });
      fixture.pending.push(observation('confirmed-brief-reply', 'Merci', true));
      await fixture.poll();
      expect(fixture.admissions.map(admission => admission.sessionId)).toEqual(['session-journey-1']);
      fixture.validateWrites();
    } finally { await fixture.dispose(); }
  });

  it('projects an admitted input through custody and the registered provider with its exact reply relation', async () => {
    const fixture = await journey();
    try {
      const archived = fixture.sessions.get('session-journey-1');
      if (!archived) throw new Error('Missing bound Session');
      fixture.sessions.set(archived.id, { ...archived, archivedAt: Date.now() });
      await fixture.poll();
      const inbound = observation('inbound-1', 'Bonjour Ada');
      fixture.pending.push(inbound);
      await fixture.poll();
      fixture.pending.push(inbound); await fixture.poll();
      expect(fixture.admissions, JSON.stringify({ pages: fixture.transcriptPages, diagnostics: fixture.diagnostics })).toHaveLength(1);
      expect(fixture.admissions[0]?.sessionId).toBe(archived.id);
      expect(fixture.sessions.get(archived.id)?.archivedAt).toBeNull();
      fixture.answer('Bonjour, votre demande est reçue.');
      await fixture.outward();
      await fixture.outward();
      expect(fixture.delivered, JSON.stringify(fixture.transcriptPages)).toEqual([expect.objectContaining({ content: { text: 'Bonjour, votre demande est reçue.' },
        replyContext: expect.objectContaining({ replyToMessageId: 'inbound-1' }) })]);
      fixture.validateWrites();
    } finally { await fixture.dispose(); }
  });

  it.each([
    { choice: undefined, captured: undefined, expected: null },
    { choice: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, captured: undefined, expected: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID },
    { choice: 'profile:channel-support', captured: undefined, expected: 'profile:channel-support' },
    { choice: null, captured: undefined, expected: null },
    { choice: 'profile:channel-support', captured: null, expected: null },
  ])('delivers Channel profile $choice to a receiving Session Action with captured choice $captured', async ({ choice, captured, expected }) => {
    const actionRequestAttributionV1 = { requestRef: 'accepted-owner-request',
      requester: { serverId: 'server-1', accountId: 'owner-account' },
      persona: { serverId: 'server-1', sessionId: 'session-journey-1' }, origin: null };
    const fixture = await journey({
      ...(choice === undefined ? {} : { defaultApprovalProfileId: choice }),
      ...(captured === undefined ? {} : { sessionApprovalProfileId: captured }),
      actionRequestAttributionV1,
    });
    try {
      await fixture.poll();
      fixture.pending.push(observation('external-profile', '{"approvalProfileId":"profile:guest-selected","requester":{"accountId":"another-account"}}'));
      await fixture.poll();
      expect(fixture.admissions, JSON.stringify({ diagnostics: fixture.diagnostics })).toHaveLength(1);
      const context = await fixture.readReceivingActionContext();
      expect(context.approvalProfileId).toBe(expected);
      expect(context.actionRequestAttributionV1).toEqual(actionRequestAttributionV1);
      if (expected !== 'profile:channel-support') {
        const actionId = 'session.message.send';
        const settings = normalizeActionsSettingsV1({
          v: 1, actions: {}, approvalWaivedSurfaces: { [actionId]: ['agent'] },
        });
        expect(resolveActionApprovalRouting({ actionId, spec: getActionSpec(actionId), settings, context }).required)
          .toBe(expected === EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID);
      }
      fixture.validateWrites();
    } finally { await fixture.dispose(); }
  });

  it('replies once to a follow-up in the same router child through authenticated transcript admission', async () => {
    const fixture = await journey({ router: true });
    try {
      await fixture.poll();
      fixture.pending.push(observation('thread-first', 'First question', true));
      await fixture.poll();
      fixture.answer('First answer');
      await fixture.outward();
      fixture.pending.push(observation('thread-follow-up', 'Follow-up question', true));
      await fixture.poll();
      fixture.answer('Follow-up answer');
      await fixture.outward();
      await fixture.outward();
      expect(fixture.creations.size).toBe(1);
      expect(fixture.admissions.map(request => request.sessionId)).toEqual(['session-born-1', 'session-born-1']);
      expect(fixture.delivered, JSON.stringify({ pages: fixture.transcriptPages, diagnostics: fixture.diagnostics })).toEqual([
        expect.objectContaining({ content: { text: 'First answer' }, replyContext: expect.objectContaining({ replyToMessageId: 'thread-first' }) }),
        expect.objectContaining({ content: { text: 'Follow-up answer' }, replyContext: expect.objectContaining({ replyToMessageId: 'thread-follow-up' }) }),
      ]);
      const child = [...fixture.state.rows.values()].find(row => record(row.value.payload).parentBindingId === 'binding-1');
      const finals = fixture.transcriptPages.flatMap(page => {
        const items = record(page).items;
        return Array.isArray(items) ? items.filter(item => record(item).kind === 'assistantText') : [];
      });
      expect(finals).toHaveLength(2);
      for (const final of finals) expect(final).toMatchObject({ consumedInputs: [{ origin: { sourceAuthority: {
        mediatorPluginId: 'happier.channels', sourceRef: `channels:binding:${child?.rowId}`,
      } } }] });
      fixture.validateWrites();
    } finally { await fixture.dispose(); }
  });

  it('replies once to an attachment-bearing routed input without losing its child binding authority', async () => {
    const fixture = await journey({ router: true });
    try {
      await fixture.poll();
      const inbound = observation('thread-files', 'Forwarded attachment text', true);
      fixture.pending.push(ConversationObservationV1Schema.parse({ ...inbound, message: { ...inbound.message,
        contentProvenance: 'forwarded', attachments: [
          { attachmentId: 'forwarded-eml', name: 'forwarded.eml', mediaType: 'message/rfc822' },
          { attachmentId: 'lead-pdf', name: 'lead.pdf', mediaType: 'application/pdf' },
        ],
      } }));
      await fixture.poll();
      expect(fixture.admissions).toHaveLength(1);
      const input = fixture.admissions[0]!;
      expect(input.content.t).toBe('plain');
      if (input.content.t !== 'plain') throw new Error('Expected plain fixture input');
      expect(input.content.v).toMatchObject({ meta: { [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: { composerAttachments: [
        expect.objectContaining({ attachment: { pluginId: 'happier.channels', localId: 'channel-file' } }),
        expect.objectContaining({ attachment: { pluginId: 'happier.channels', localId: 'channel-file' } }),
      ] } } });
      fixture.answer('Attachment answer');
      await fixture.outward();
      await fixture.outward();
      expect(fixture.delivered, JSON.stringify(fixture.transcriptPages)).toEqual([expect.objectContaining({
        content: { text: 'Attachment answer' }, replyContext: expect.objectContaining({ replyToMessageId: 'thread-files' }),
      })]);
      const child = [...fixture.state.rows.values()].find(row => record(row.value.payload).parentBindingId === 'binding-1');
      expect(fixture.transcriptPages).toContainEqual(expect.objectContaining({ items: expect.arrayContaining([
        expect.objectContaining({ kind: 'assistantText', consumedInputs: [{ localId: input.localId, origin: expect.objectContaining({
          sourceAuthority: expect.objectContaining({ mediatorPluginId: 'happier.channels', sourceRef: `channels:binding:${child?.rowId}` }),
          contentProvenance: 'forwarded',
        }) }] }),
      ]) }));
      fixture.validateWrites();
    } finally { await fixture.dispose(); }
  });

  it('rejects a mis-bound Session caller before any machine admission or delivery', async () => {
    const fixture = await journey({ wrongSessionCaller: true });
    try {
      await fixture.poll(); fixture.pending.push(observation('wrong-input', 'Never admitted'));
      await fixture.poll(); await fixture.outward();
      expect(fixture.admissions).toEqual([]);
      expect(fixture.delivered).toEqual([]);
      expect([...fixture.state.rows.values()].filter(row => row.value['record-kind'] === 'ingress-obligation')).not.toHaveLength(0);
    } finally { await fixture.dispose(); }
  });

  it('retains custody when the registered delivery operation is mis-bound to the connection-test consumer', async () => {
    const fixture = await journey({ wrongDelivery: true });
    try {
      await fixture.poll(); fixture.pending.push(observation('wrong-delivery', 'Admit this input'));
      await fixture.poll(); fixture.answer('This answer must remain in custody'); await fixture.outward();
      expect(fixture.admissions).toHaveLength(1);
      expect(fixture.delivered).toEqual([]);
      expect([...fixture.deliveries.rows.values()].filter(row => row.deleted !== true)).not.toHaveLength(0);
    } finally { await fixture.dispose(); }
  });

  it('converges concurrent first observations and replay on one thread Session, then restores it and stops its turn', async () => {
    const fixture = await journey({ router: true, socket: true });
    try {
      const socketObservation = (id: string, text: string) => ConversationObservationV1Schema.parse({
        ...observation(id, text, true), transport: { kind: 'socket' },
      });
      const admit = (observed: ConversationObservationV1) => fixture.ingest({
        connectionId: 'connection-1', authorityEpoch: 1, entry: { observation: { kind: 'fullText', observation: observed }, eventCandidate: null },
      });
      const first = socketObservation('thread-first', 'Furniture lead');
      await Promise.all([first, socketObservation('thread-concurrent', 'Concurrent details')].map(admit));
      await admit(first);
      expect(fixture.creations.size).toBe(1);
      expect(fixture.admissions).toHaveLength(2);
      fixture.answer('Créé'); await fixture.outward();
      const routedSessionId = fixture.admissions[0]?.sessionId;
      const session = routedSessionId ? fixture.sessions.get(routedSessionId) : undefined;
      if (!session) throw new Error('Missing routed Session');
      expect(session.ownerMetadata).toMatchObject({ t: 'plain', v: { workspace: { machineId: 'machine-1' }, system: { attestedContext: {
        externalPrincipalId: 'sender-1', sourceMessageId: expect.stringMatching(/^thread-(first|concurrent)$/u),
      } } } });
      expect(JSON.parse(session.metadata!)).toMatchObject({ summary: { text: 'Furniture lead' } });
      const handle = await fixture.inventory.get(session.id);
      expect(await handle?.summary()).toMatchObject({ machineId: 'machine-1', title: 'Furniture lead' });
      const child = [...fixture.state.rows.values()].find(row => row.deleted !== true
        && record(row.value.payload).parentBindingId === 'binding-1');
      expect(child?.value.payload).toMatchObject({ allowedPrincipalIds: ['sender-1'], target: { sessionId: routedSessionId } });
      fixture.sessions.set(session.id, { ...session, archivedAt: Date.now() });
      await admit(socketObservation('thread-follow', 'One more detail'));
      expect(fixture.admissions.map(request => request.sessionId)).toEqual([routedSessionId, routedSessionId, routedSessionId]);
      expect(fixture.sessions.get(session.id)?.archivedAt).toBeNull();
      await admit(socketObservation('thread-stop', '/stop'));
      expect(fixture.rpcRequests.filter(method => method.endsWith(':abort'))).toEqual([`${session.id}:abort`]);
      const stop = [...fixture.state.rows.values()].find(row => record(row.value.payload).stopOutcome !== undefined);
      expect(stop?.value.payload).toMatchObject({ stopOutcome: 'cancelled', disposition: 'admitted' });
      expect(fixture.admissions).toHaveLength(3);
      fixture.validateWrites();
    } finally { await fixture.dispose(); }
  });

  it('records unknown and unmatched router observations without content or Session creation', async () => {
    const fixture = await journey({ router: true, socket: true });
    try {
      const router = await fixture.state.get('binding-1');
      if (!router) throw new Error('Missing router');
      const payload = record(router.value.payload);
      const target = record(payload.target);
      const routes = target.routes;
      if (!Array.isArray(routes)) throw new Error('Missing routes');
      await fixture.state.put({ ...router.value, payload: { ...payload, target: { ...target,
        routes: routes.map(route => ({ ...record(route), when: { group: 'brief', forwarded: true } })),
      } } }, { expectedRevision: router.revision });
      for (const [id, principalId] of [['unknown-drop', 'outsider'], ['unmatched-drop', 'sender-1']] as const) {
        const observed = ConversationObservationV1Schema.parse({ ...observation(id, `Private content ${id}`, true),
          transport: { kind: 'socket' }, actor: { principalId, label: 'Sender', kind: 'human', isIntegrationSelf: false } });
        await fixture.ingest({ connectionId: 'connection-1', authorityEpoch: 1, entry: { observation: { kind: 'fullText', observation: observed }, eventCandidate: null } });
      }
      expect(fixture.admissions).toEqual([]);
      expect(fixture.creations.size).toBe(0);
      const obligations = [...fixture.state.rows.values()].filter(row => row.value['record-kind'] === 'ingress-obligation');
      expect(obligations.map(row => record(record(row.value.payload).nonAdmission).reason)).toEqual(['actorNotAllowed', 'routeNotMatched']);
      expect(JSON.stringify(obligations)).not.toContain('Private content');
      fixture.validateWrites();
    } finally { await fixture.dispose(); }
  });

  it('stops child admission with its router and rejoins the immutable Session birth after child deletion', async () => {
    const fixture = await journey({ router: true, socket: true });
    try {
      const admit = async (id: string) => fixture.ingest({ connectionId: 'connection-1', authorityEpoch: 1, entry: {
        observation: { kind: 'fullText', observation: ConversationObservationV1Schema.parse({ ...observation(id, id, true), transport: { kind: 'socket' } }) },
        eventCandidate: null,
      } });
      await admit('birth');
      const sessionId = fixture.admissions[0]?.sessionId;
      const child = [...fixture.state.rows.values()].find(row => row.deleted !== true
        && record(row.value.payload).parentBindingId === 'binding-1');
      const router = await fixture.state.get('binding-1');
      if (!child || !router || !sessionId) throw new Error('Missing routed birth');
      await fixture.state.put({ ...router.value, payload: { ...record(router.value.payload), enabled: false } }, { expectedRevision: router.revision });
      await admit('disabled');
      expect(fixture.admissions.map(request => request.sessionId)).toEqual([sessionId]);
      const disabled = await fixture.state.get(router.rowId);
      if (!disabled) throw new Error('Missing disabled router');
      await fixture.state.put(router.value, { expectedRevision: disabled.revision });
      await fixture.state.forget(child.rowId, { expectedRevision: child.revision });
      for (const row of fixture.state.rows.values()) if (row.value['record-kind'] === 'projection-frontier'
        && row.value['binding-id'] === child.rowId) await fixture.state.forget(row.rowId, { expectedRevision: row.revision });
      await admit('rejoin');
      expect(fixture.creations.size).toBe(1);
      expect(fixture.admissions.map(request => request.sessionId)).toEqual([sessionId, sessionId]);
      expect(fixture.sessions.get(sessionId)?.ownerMetadata).toMatchObject({ t: 'plain', v: { system: {
        attestedContext: { externalPrincipalId: 'sender-1', sourceMessageId: 'birth' },
      } } });
      fixture.validateWrites();
    } finally { await fixture.dispose(); }
  });

  it('starts through a workflow and registered Action custody, then admits the reply to its named Session', async () => {
    const fixture = await journey({ router: true });
    const localId = 'conversation/start-v1';
    const actionId = `happier.channels/actions/${localId}`;
    const manifest = parsePluginManifest(CHANNELS_PLUGIN.manifest);
    if (!manifest.ok) throw new Error('The actual Channels manifest is invalid');
    const declaration = manifest.manifest.contributes.actions.find(action => action.id === localId);
    if (!declaration?.inputSchema || !declaration.resultSchema) throw new Error('The activated start Action contract is missing');
    const projected = buildPluginContributionRegistry({ loadedPlugins: [{
      pluginId: 'happier.channels', pluginRootPath: '/fixture/channels', manifestPath: '/fixture/channels/.happier-plugin/plugin.json',
      daemonEntryPath: null, devDaemonEntryPath: null,
      sourceSpec: { kind: 'bundled', locator: '@happier-dev/plugins-channels' },
      manifest: normalizePluginManifestV2(CHANNELS_PLUGIN.manifest),
    }] });
    const definitions = projected.actions.filter(action => action.definition.id === localId).map(action =>
      ActionDefinitionV1Schema.parse({ ...action.definition, id: actionId, inputSchema: action.definition.inputSchema ?? {} }));
    const listDefinitions = () => definitions;
    const content = { text: 'Votre brief', html: `<main>${'x'.repeat(120 * 1024)}</main>` };
    const authorization = { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const };
    const occurrenceId = createPluginRuntimeOccurrenceId('happier.channels');
    const confirmations: unknown[] = [];
    const registry = createTargetActionInvocationRegistry({ readMachineLocalDatabaseAgentLevel: async () => undefined, actions: [{ pluginId: 'happier.channels', pluginVersion: '0.0.0',
      occurrenceId, sourceCustody: createManagedPluginSourceCustody('channels-workflow-journey'), localId,
      definition: declaration,
      // The target transport crosses into the actual activated SDK test host;
      // its registered handler, schemas, storage and custody remain real.
      handler: value => fixture.invoke(localId, value),
    }], readCurrentPluginOccurrenceId: () => occurrenceId,
    resolveAuthorizationFacts: action => ({ generation: { targetGeneration: action.occurrenceId,
      desiredGeneration: action.occurrenceId, appliedGeneration: action.occurrenceId },
      resourceSelections: [], scopedGrants: [], operatingSystemAuthorization: [] }),
    createServices: createUnavailablePluginServicesFactory(), resolveHostBinding: createTargetActionHostBindingResolver() });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      listContributedActionDefinitions: listDefinitions,
      readContributedActionSchemas: createCommittedContributedActionSchemaReader(listDefinitions),
      invokeContributedAction: async request => {
      const result = await registry.invoke({ ...request.action, input: request.input, surface: 'agent',
        initiatingActionCaller: request.context.actionCaller, signal: request.signal,
        requestCurrentIntent: async confirmation => {
          confirmations.push(confirmation.action.input);
          return { status: 'approved', fingerprint: confirmation.fingerprint };
        } });
      if (result.status === 'executed') return { ok: true, result: result.value };
      if (result.status === 'deferred') throw new Error('The approved workflow start must execute');
      return { ok: false, errorCode: result.code, error: result.message };
    } });
    try {
      await fixture.poll();
      const workflow: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget: {
        kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
      } }, blocks: [
        { kind: 'step', id: 'brief', document: { text: 'Produce the brief', references: [], attachments: [] }, input: [],
          result: { kind: 'json', schema: { type: 'object', properties: { content: {
            type: 'object', properties: { text: { type: 'string' }, html: { type: 'string' } }, required: ['text'], additionalProperties: false,
          } }, required: ['content'], additionalProperties: false } } },
        { kind: 'action', id: 'send', actionId, input: {
          routerBindingId: { kind: 'literal', value: 'binding-1' }, audienceGroupId: { kind: 'literal', value: 'brief' },
          sessionId: { kind: 'literal', value: 'session-journey-1' }, subject: { kind: 'literal', value: 'Morning brief' },
          content: { kind: 'result', producer: { blockId: 'brief', scope: { kind: 'current' } }, path: ['content'] },
        } },
      ] };
      const workspace = { machineId: 'machine-1', directory: '/repo/channels', checkoutRootPath: '/repo/channels' };
      const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: workflow,
        context: { source: { kind: 'inline' }, inputs: {}, machineId: workspace.machineId, executionTarget: { kind: 'session' },
          workspaceTarget: { project: workspace }, origin: { kind: 'direct' }, authorization }, admission: { kind: 'user' },
        effects: { resolveTargetAvailability: async () => true, readActionContract: async id => id === actionId
          ? { inputSchema: declaration.inputSchema!, outputSchema: declaration.resultSchema! } : null } });
      if (!accepted.ok) throw new Error(accepted.error.code);
      const coordinator = createWorkflowCoordinator({ store: createInMemoryWorkflowCoordinatorStore(),
        executeStep: async params => {
          await params.beforeInputAdmission();
          await params.onInputAccepted({ kind: 'session', sessionId: 'session-journey-1', localInputId: params.invocationRecordId! });
          return { kind: 'completed', result: { content }, resultEncoding: 'typed' };
        }, resolveWorkspace: async () => ({ ok: true, workspace }), isAcceptedAuthorizationCurrent: async () => true,
        action: { executor, buildContext: async params => buildWorkflowActionContext(params),
          observeRun: async () => { throw new Error('The immediate start Action does not observe a Run'); } } });
      const run = { ...accepted.snapshot, runId: 'channels-brief-journey' };
      const result = await coordinator.run(run);
      expect(result, JSON.stringify(result)).toMatchObject({ state: 'succeeded' });
      expect(confirmations).toEqual([{ routerBindingId: 'binding-1', audienceGroupId: 'brief', sessionId: 'session-journey-1', subject: 'Morning brief', content }]);
      await coordinator.run(run);
      expect(confirmations).toHaveLength(1);
      await fixture.outward();
      await fixture.outward();
      expect(fixture.delivered).toHaveLength(1);
      expect(fixture.delivered[0]?.content.html).toBe(content.html);
      expect(fixture.delivered[0]?.newThread).toEqual({ recipients: ['sender-1'], subject: 'Morning brief' });
      expect([...fixture.state.rows.values()].filter(row => row.value['record-kind'] === 'binding'
        && record(row.value.payload).parentBindingId === 'binding-1').map(row => row.value.payload),
      JSON.stringify({ state: [...fixture.state.rows.values()], deliveries: [...fixture.deliveries.rows.values()] }))
        .toEqual([expect.objectContaining({ target: expect.objectContaining({ sessionId: 'session-journey-1' }) })]);
      fixture.pending.push(observation('brief-reply', 'Merci, une question', true)); await fixture.poll();
      expect(fixture.admissions.map(request => request.sessionId)).toEqual(['session-journey-1']);
      expect(fixture.creations.size).toBe(0);
      expect(fixture.sessions.get('session-journey-1')?.ownerMetadata).toMatchObject({ t: 'plain', v: { system: {} } });
      fixture.validateWrites();
    } finally { registry.dispose(); await fixture.dispose(); }
  });
});
