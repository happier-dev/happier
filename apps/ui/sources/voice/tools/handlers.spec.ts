import { createCompactSessionListFetchBoundary, createSessionListSourceFixture, createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import * as React from 'react';
import { Conversation, TextConversation } from '@elevenlabs/client';
import { createElevenLabsVoiceProviderRuntime } from '../../../../../packages/plugins/elevenlabs/src/ui/voice/runtime';
import { createSdkHandleConnection } from '@/voice/runtime/connection/VoiceRealtimeConnection';
import {
  bindVoiceRuntimeAttemptBinding, createVoiceRuntimeAttemptBindingOwner,
  unbindVoiceRuntimeAttemptBindingIfOwned,
} from '@/voice/binding/voiceConversationBindingStore';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { ApprovalRequestSchema} from '@happier-dev/protocol/approvals/approvalRequestV1';
import { DEFAULT_SESSION_CAPABILITIES} from '@happier-dev/protocol/features/payload/capabilities/sessionCapabilities';
import { SessionCurrentProjectionRecordV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { PENDING_INPUT_PROTOCOL_VERSION_V4 } from '@happier-dev/protocol/clientCompatibility/primitives';
import { SessionMessageV1Schema, SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { RawRecordSchema } from '@happier-dev/session-core/raw';
import { readSessionWorkEventV1, SESSION_WORK_EVENT_LOCAL_ID_PREFIX } from '@happier-dev/protocol/sessions/messages/sessionWorkEventV1';
import { StrictSessionStoredMessageContentEnvelopeSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { SESSION_ACTIVITY_GET_ACTION_ID_V1, SESSION_LIST_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec, SessionSendMessageInputSchema } from '@happier-dev/protocol/actions/actionSpecs';
import { actionSpecToActionDefinitionV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { buildProtectedSessionInputTextRecordV1, buildTrustedHostSessionInputAdmissionV1, readSessionMessageProvenanceV1, SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { PendingLocalIdSchema } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { PendingRequestedActionV1Schema } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { createDeferred, createSessionFixture, createSessionListRenderableSessionFixture, createSessionMessagesFixture, createSessionViewerFixture, createToolCallMessageFixture, renderHook, standardCleanup, waitForTestEvent } from '@/dev/testkit';
import type { Message } from '@happier-dev/session-core/messages';
import { createMachineFixture, createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture, createReadyMachineAgentInventoryFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSocketIoBoundaryStub } from '@/dev/testkit/mocks/socketIo';
import { PLUGIN_UI_HOST_API_VERSION_V1, PLUGIN_UI_HOST_API_WIRE_VERSION_V1 } from '@happier-dev/protocol/plugins/ui';
import { settingsDefaults, settingsParse } from '@/sync/domains/settings/settings';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { buildSystemSessionMetadataV1 } from '@happier-dev/protocol/sessions/control/contract';
import { storage } from '@/sync/domains/state/storage';
import { useVoiceTargetStore } from '@/voice/runtime/voiceTargetStore';
import {
  resetSessionListPaneRetentionForTests,
  retainSessionListPaneState,
} from '@/components/sessions/shell/sessionListPaneRetention';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import type { AuthContextType } from '@/auth/context/AuthContext';
import { getCurrentAuth, setCurrentAuth } from '@/auth/context/currentAuth';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { MachineAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createVoiceSettingsAccountTestHarness } from '@/voice/settings/panels/voiceSettingsAccountTestHarness';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { adoptHomeProfile, getServerProfileById, removeServerProfile } from '@/sync/domains/server/serverProfiles';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { currentPendingEnqueueAck } from '@/sync/engine/pending/pendingQueueV2.testHelpers';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createStandaloneVoicePolicyHarness, prepareStandaloneVoicePolicyHarness } from '@/dev/testkit/harness/standaloneVoicePolicyHarness';
import { createRetainedVoiceAgentRpcBoundary } from '@/dev/testkit/harness/voiceAgentRpcBoundary';
import { SessionResumeRequestV1Schema } from '@happier-dev/protocol/sessions/control/sessionResumeRequestV1';
import { createExistingSessionDirectoryPreflightResult, createPlainSessionByIdResponseFixture, createSessionDataKeyFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { SessionOrganizationSnapshotResponseSchema } from '@happier-dev/protocol/sessions/organization/snapshot';
import { SESSION_ORGANIZATION_SNAPSHOT_VERSION } from '@happier-dev/protocol/sessions/organization/constants';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { openSessionDataKeyBundle, sealSessionDataKeyBundleV0, sealSessionMessageDataKeyBundle } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { projectSessionDisplayV1 } from '@happier-dev/protocol/sessions/metadata/sessionDisplayProjectionV1';
import { sealSessionOwnerDisplayEnvelopeV1, sealSessionSharedDisplayEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionDisplayEnvelopesV1';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { SessionSharedMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';

import { createVoiceToolHandlers, serializeVoiceActionExecuteResult } from './handlers';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { machineAdministrationTargetPreferencesFixture, readMachineAdministrationTargetPreferencesFixture, setPluginMachineExecutionOriginPreferenceFixture } from '@/dev/testkit/fixtures/machineAdministrationFixture';

// The daemon response is authored at the genuine Socket.IO boundary. Session
// eligibility, scoped Account admission, RPC framing and response parsing run.
const daemonRpc = vi.fn<(request: Readonly<{ serverUrl: string; sessionId: string; method: string; payload: unknown }>) => Promise<unknown>>();

const routerNavigate = vi.fn();
const refreshFromActiveServer = vi.fn(async () => {});
const pendingEnqueue = vi.fn<(request: Readonly<{ serverUrl: string; sessionId: string; runId: string | null; init: RequestInit }>) => Promise<Response>>();
const artifactCreateRequests = vi.fn();
let homeA = '';
let homeB = '';
let homeUrlA = '';
let account: Awaited<ReturnType<typeof createVoiceSettingsAccountTestHarness>>;
let accountHttp: NonNullable<ReturnType<typeof account.request.getMockImplementation>>;
let restoreCredentials: (() => Promise<boolean>) | undefined;
const sessionDetailReplies = new Map<string, ReturnType<typeof createSessionFixture>>();
const sessionDetailReads: string[] = [];
const messagePages = new Map<string, ReturnType<typeof SessionMessagesPageV1Schema.parse>>();
const messageReads: string[] = [];
const unreadableMessages = new Set<string>();
const coldEncryptedSend = 'sends by name to a cold encrypted Session';
const coldEncryptedSendKey = createSessionDataKeyFixture();

async function executeReverseVoiceAction(actionId: import('@happier-dev/protocol/actions/actionIds').ActionId,
  input: unknown, actionRequestId: string, turnOrigin: 'person' | 'synthetic' = 'person',
  signal: AbortSignal = new AbortController().signal, observedRequestKey?: string,
  playHostText?: import('@happier-dev/plugin-sdk/voice/client').VoiceHostTextPlayback, controlSessionId = 'voice-refusal-control') {
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const actionAccount = await captureLazyActionAccountContext(homeA);
  const { DaemonVoiceAgentClient } = await import('@/voice/agent/daemonVoiceAgentClient');
  const handle: import('@/voice/agent/types').VoiceAgentHandle = {
    accountLifetime: actionAccount.accountLifetime, transcriptEpoch: 0, metadataSessionId: null,
    client: new DaemonVoiceAgentClient(actionAccount.accountLifetime.scope), voiceAgentId: 'refused-action-run', backend: 'daemon',
    rpcSessionId: 'voice-refusal-carrier', agentBackendId: 'codex',
    actionInvocation: { caller: { kind: 'host' }, surface: 'voice', authority: 'present_user' },
    toolTurnContext: { current: { turnOrigin } },
  };
  if (observedRequestKey) {
    const { readLocalVoiceSpokenDecisionLedger } = await import('@/sync/ops/actions/voiceActionApprovalAuthority');
    const ledger = readLocalVoiceSpokenDecisionLedger(handle)!;
    ledger.beginPersonTurn();
    ledger.recordRequestObserved(observedRequestKey);
    ledger.markReadoutBegun();
    handle.toolTurnContext!.current = { turnOrigin, personTurnSeq: ledger.beginPersonTurn(), playHostText };
  }
  try {
    const { createVoiceRunActionReverseHandler } = await import('@/voice/agent/voiceRunActionReverseHandler');
    return await createVoiceRunActionReverseHandler(handle, controlSessionId)({ v: 1, actionId, input,
      voiceRun: { runId: handle.voiceAgentId, sessionId: handle.rpcSessionId, occurrenceId: 'refusal-occurrence',
        turnId: 'refusal-turn', actionRequestId },
    }, { signal });
  } finally { actionAccount.dispose(); }
}

function expectVoicePendingInput(sessionId: string, text: string, runId: string | null = null) {
  expect(pendingEnqueue).toHaveBeenCalledWith(expect.objectContaining({ serverUrl: homeUrlA, sessionId, runId }));
  const request = pendingEnqueue.mock.calls.find(([candidate]) => candidate.sessionId === sessionId && candidate.runId === runId)?.[0];
  if (!request) throw new Error('Voice input did not reach the Pending HTTP boundary');
  const body: unknown = JSON.parse(String(request.init.body));
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Expected Pending HTTP body');
  const envelope = StrictSessionStoredMessageContentEnvelopeSchema.parse(Reflect.get(body, 'content'));
  if (envelope.t !== 'plain') throw new Error('Plain Account input must use the plain envelope');
  const record = RawRecordSchema.parse(envelope.v);
  expect(record).toMatchObject({ role: 'user', content: { text } });
  expect(readSessionMessageProvenanceV1(record.meta, 'stored')).toEqual({ v: 1, kind: 'voice' });
  expect(PendingRequestedActionV1Schema.parse(Reflect.get(body, 'requestedAction'))).toEqual({ v: 1, kind: 'steer_if_active' });
}

function messagesFixture(messages: readonly Message[]) {
  return createSessionMessagesFixture({ isLoaded: true,
    messageIdsOldestFirst: messages.map(message => message.id),
    messagesById: Object.fromEntries(messages.map(message => [message.id, message])),
  });
}

function seedMessages(sessionId: string, messages: readonly Message[]) {
  storage.setState({ sessionMessages: { ...storage.getState().sessionMessages, [sessionId]: messagesFixture(messages) } });
}

/** Committed HTTP rows, separate from the loaded transcript window. */
function seedTranscriptPage(sessionId: string, records: readonly unknown[]) {
  messagePages.set(sessionId, SessionMessagesPageV1Schema.parse({
    messages: records.map((record, index) => ({
      id: `committed-${index + 1}`, seq: index + 1, localId: null, createdAt: index + 1, updatedAt: index + 1,
      content: { t: 'plain', v: RawRecordSchema.parse(record) },
    })), hasMore: false,
  }));
}

async function mountCurrentUiContext(wireResult: Readonly<Record<string, boolean>> = { opened: true }) {
  const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
  const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
  const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
  const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
  const { CurrentUiContextProvider, useOptionalCurrentUiContextReader, usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
  const { useCurrentUiContextVoiceToolPort } = await import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort');
  const { AppShellPluginUiProjectionProvider, useAppShellPluginUiProjectionSubscription } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
  const { readPluginUiContributionOrigin } = await import('@/sync/domains/plugins/ui/projectionOrigins');
  const { usePluginUiProjectionCurrentness } = await import('@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness');
  const { usePluginSurfaceExecutionOrigin } = await import('@/components/plugins/surfaces/pluginSurfaceExecutionOrigin');
  const [{ PluginProjectionV2Schema, PluginProjectedActionV2Schema, DaemonPluginActionSchemasReadResponseSchema}, { formatQualifiedPluginActionId}] = await Promise.all([import('@happier-dev/protocol/daemon/contributionRegistryProjection'), import('@happier-dev/protocol/plugins/actions/qualifiedActionId')]);
  // These are daemon-authored declarations, consumed by the real normalizer,
  // origin union and effect dispatcher, not fabricated AppShell decisions.
  const sourceCustody = { kind: 'development' as const, registeredRootId: 'voice-tools-current-ui' };
  const executionOrigin = { serverIdentityId: 'srv_voice_tools_a',
    sourceRef: { machineId: 'm1', pluginId: 'acme.triage', sourceCustody } };

  storage.getState().applySettingsLocal({ ...machineAdministrationTargetPreferencesFixture(setPluginMachineExecutionOriginPreferenceFixture(
    readMachineAdministrationTargetPreferencesFixture(), 'acme.triage', executionOrigin,
  ))});
  const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
      installedPackagesById: { 'acme.triage': { id: 'acme.triage', displayName: 'Triage', version: '1.0.0',
        enabled: true, source: { kind: 'localPath', locator: sourceCustody.registeredRootId },
        sourceCustody, executionOrigin, occurrenceId: 'voice-tools-current-ui' } }, agentsById: {},
      actionsById: { 'acme.triage/refresh-issues': PluginProjectedActionV2Schema.parse({
        id: 'refresh-issues', pluginId: 'acme.triage', occurrenceId: 'voice-tools-current-ui', title: 'Refresh issues',
        executionOrigin,
        scopes: ['global'], surfaces: ['voice'], execution: { target: 'daemon' }, dangerLevel: 'safe', available: true,
      }) }, resourcesById: {}, settingsById: {}, familiesById: {}, diagnostics: [] });
  const previous = daemonRpc.getMockImplementation();
  const admittedActions: unknown[] = [];
  const actionBoundary = await createExternalActionAccountHttpBoundary({ serverUrl: homeUrlA,
    serverIdentityId: 'srv_voice_tools_a', accountId: 'account-a', machineId: 'm1', tokenEpoch: 0,
    actionId: 'action.invoke', execute: (input, context) => {
      admittedActions.push({ input, target: context.target, invocation: context.invocation });
      return wireResult;
    } });
  const previousHttp = account.request.getMockImplementation();
  if (!previousHttp) throw new Error('Current UI Account HTTP boundary missing');
  account.request.mockImplementation(async (url, init) =>
    await actionBoundary.handle(new URL(String(url)), init) ?? previousHttp(url, init));
  daemonRpc.mockImplementation(async request => {
    if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return { protocolVersion: 1, projection };
    if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) return DaemonPluginActionSchemasReadResponseSchema.parse({ ok: true,
      inputSchema: { type: 'object', additionalProperties: true },
      outputSchema: { type: 'object', additionalProperties: true } });
    if (!previous) throw new Error('Voice daemon boundary is unavailable');
    return previous(request);
  });
  const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
  const { resetMachineProjectionReadsForTests } = await import('@/sync/ops/machineContributionRegistryProjection');
  clearDaemonMergedProjectionCacheForTests();
  resetMachineProjectionReadsForTests();
  const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
  await publishMachineInventoryForTest(account.scope, [storage.getState().machines.m1]);
  const enrichment = { entity: { kind: 'plugin', label: 'PLUGIN_LABEL_SENTINEL' }, commands: [{
    title: 'Open issue #124', command: { kind: 'executeAction' as const,
      action: { pluginId: 'acme.triage', localId: 'refresh-issues' },
      input: { repository: 'acme/widgets', privateQuery: 'must-remain-local' } },
  }] };
  function Publication() {
    // The presented Machine surface owns acquisition; AppShell only observes it.
    usePluginUiProjectionCurrentness({ machineId: 'm1', serverId: homeA });
    usePluginSurfaceExecutionOrigin({ pluginId: 'acme.triage', projection: null, enabled: true });
    usePublishCurrentUiContext(enrichment);
    return null;
  }
  const wrapper = ({ children }: React.PropsWithChildren) => React.createElement(InjectedAuthProvider,
    { credentials: account.credentials, children: null }, React.createElement(MainAppTabStateProvider, null,
      React.createElement(AppPaneProvider, null, React.createElement(AppShellPluginUiProjectionProvider, null,
        React.createElement(CurrentUiContextProvider, null,
        React.createElement(PluginSurfaceFocusEligibilityProvider, { active: true, currentUiContextActive: true, children: null },
          React.createElement(Publication), children))))));
  const mounted = await renderHook(() => ({ reader: useOptionalCurrentUiContextReader(), port: useCurrentUiContextVoiceToolPort(),
    projection: useAppShellPluginUiProjectionSubscription() }), { wrapper });
  const { reader, port, projection: source } = mounted.getCurrent();
  if (!reader || !port) throw new Error('Canonical Current UI reader and Voice port must both mount');
  const current = await waitForTestEvent(source.subscribe, source.getSnapshot,
    value => value.phase === 'current' && readPluginUiContributionOrigin(value.pluginUiProjection?.actionsById['acme.triage/refresh-issues']) !== null);
  const action = current.pluginUiProjection?.actionsById['acme.triage/refresh-issues'];
  expect(port.listCurrentContributedActionDefinitions?.(), JSON.stringify({
    available: action?.available, origin: readPluginUiContributionOrigin(action),
  })).toEqual(expect.arrayContaining([expect.objectContaining({
    id: formatQualifiedPluginActionId({ pluginId: 'acme.triage', localId: 'refresh-issues' }),
  })]));
  const commandId = reader.readCurrentUiContext()?.commands[0]?.id;
  return { port, reader, commandId, admittedActions };
}

function createBaseState(): any {
  return {
    profileScope: { serverId: homeA, accountId: 'account-a' },
    settingsScope: { serverId: homeA, accountId: 'account-a' },
    sessionListViewData: null,
    sessions: {
      s1: createSessionFixture({
        id: 's1',
        serverId: homeA,
        thinking: false,
        active: true,
        updatedAt: 200,
        presence: 'online',
        agentState: {
          requests: {
            req_a: { tool: 'Bash', kind: 'permission', arguments: {} },
            req_b: { tool: 'Read', kind: 'permission', arguments: {} },
          },
        },
        metadata: { path: '/Users/alice/project-alpha', homeDir: '/Users/alice', machineId: 'm1', host: 'a-host', flavor: 'claude', summary: { text: 'S1 summary', updatedAt: 200 } },
      }),
      s2: createSessionFixture({
        id: 's2',
        serverId: homeA,
        thinking: false,
        active: true,
        updatedAt: 100,
        presence: 0,
        agentState: {
          requests: {
            req_c: { tool: 'Bash', kind: 'permission', arguments: {} },
          },
        },
        metadata: { path: '/tmp/s2', machineId: 'm1', host: 'a-host', summary: { text: 'S2 summary', updatedAt: 100 } },
      }),
      sys_voice: createSessionFixture({
        id: 'sys_voice',
        serverId: homeA,
        thinking: false,
        active: false,
        updatedAt: 300,
        presence: 0,
        agentState: { requests: {} },
        metadata: { path: '/tmp/sys', machineId: 'm1', host: 'a-host', systemSessionV1: { v: 1, key: 'voice_carrier', hidden: true } },
      }),
      s_matrix: createSessionFixture({
        id: 's_matrix',
        serverId: homeA,
        thinking: false,
        active: false,
        updatedAt: 60,
        presence: 0,
        agentState: { requests: {} },
        metadata: { path: '/tmp/matrix', machineId: 'm1', host: 'a-host', name: 'leeroy' },
      }),
    },
    sessionListIndexByServerId: {
      [homeA]: [
        { type: 'session', sessionId: 's1', serverId: homeA, serverName: 'Server A' },
        { type: 'session', sessionId: 's2', serverId: homeA, serverName: 'Server A' },
        { type: 'session', sessionId: 's_visible_only', serverId: homeA, serverName: 'Server A' },
        { type: 'session', sessionId: 's_matrix', serverId: homeA, serverName: 'Server A' },
      ],
      [homeB]: [
        { type: 'session', sessionId: 's_other', serverId: homeB, serverName: 'Server B' },
      ],
    },
    sessionListRowsByServerId: {
      [homeA]: {
        s_visible_only: createSessionListRenderableSessionFixture({
          id: 's_visible_only',
          active: true,
          updatedAt: 75,
          activeAt: 75,
          createdAt: 70,
          seq: 2,
          metadataVersion: 1,
          agentStateVersion: 1,
          thinking: false,
          thinkingAt: 0,
          presence: 'online',
          metadata: { summaryText: 'Visible only in current list', path: '/tmp/visible-only' },
        }),
        s_matrix: createSessionListRenderableSessionFixture({
          id: 's_matrix',
          active: false,
          updatedAt: 60,
          activeAt: 60,
          createdAt: 50,
          seq: 1,
          metadataVersion: 1,
          agentStateVersion: 1,
          thinking: false,
          thinkingAt: 0,
          presence: 0,
          metadata: { summaryText: 'Session QA Voice Matrix', path: '/tmp/matrix' },
        }),
      },
      [homeB]: {
        s_other: createSessionListRenderableSessionFixture({
          id: 's_other',
          active: false,
          updatedAt: 50,
          presence: 0,
          metadata: { path: '/tmp/other', host: 'b-host', summaryText: 'Other summary' },
        }),
      },
    },
    ordinarySessionListMembershipByServerId: {
      [homeA]: ['s_visible_only', 's_matrix'],
      [homeB]: ['s_other'],
    },
    concurrentSessionListCacheByServerId: {
      [homeB]: {
        serverName: 'Server B',
      },
    },
    machines: {
      m1: createHydratedPlainMachineFixture({ id: 'm1', accountId: 'account-a', machine: { activeAt: Date.now(),
        metadata: { ...createMachineFixture().metadata!, host: 'a-host' } } }),
      m2: createHydratedPlainMachineFixture({ id: 'm2', accountId: 'account-a', machine: { activeAt: Date.now(),
        metadata: { ...createMachineFixture().metadata!, host: 'b-host' } } }),
    },
    machineListByServerId: {
      [homeA]: [createHydratedPlainMachineFixture({ id: 'm1', accountId: 'account-a', machine: { activeAt: Date.now(),
        metadata: { ...createMachineFixture().metadata!, host: 'a-host' } } })],
    },
    machineListStatusByServerId: { [homeA]: 'idle', [homeB]: 'idle' },
    sessionMessages: {
      s1: messagesFixture([
          { kind: 'user-text', id: 'm1', localId: null, createdAt: 1, text: 'u1' },
          { kind: 'agent-text', id: 'm2', localId: null, createdAt: 2, text: 'a2' },
      ]),
      s2: messagesFixture([
          { kind: 'agent-text', id: 'm3', localId: null, createdAt: 3, text: 's2 latest' },
          createToolCallMessageFixture({
            id: 'm4',
            localId: null,
            createdAt: 4,
            children: [],
            tool: {
              name: 'read',
              description: 'Read a file',
              state: 'completed',
              input: { path: '/Users/alice/SecretRepo/README.md' },
              createdAt: 4,
              startedAt: 4,
              completedAt: 5,
            },
          }),
      ]),
    },
    settings: {
      ...settingsDefaults,
      // These handlers are only reachable from an admitted Voice attempt. Keep
      // the shared fixture at that real boundary; individual policy tests below
      // deliberately revoke Voice or a specific Action after capture.
      experiments: true,
      featureToggles: {
        ...settingsDefaults.featureToggles,
        voice: true,
        'execution.runs': true,
      },
      voice: {
        ...settingsDefaults.voice,
        ui: {
          ...settingsDefaults.voice.ui,
          updates: {
            ...settingsDefaults.voice.ui.updates,
            snippetsMaxMessages: 3,
            includeUserMessagesInSnippets: false,
            otherSessionsSnippetsMode: 'on_demand_only',
          },
        },
        privacy: {
          ...settingsDefaults.voice.privacy,
          shareRecentMessages: true,
          shareToolNames: true,
          shareDeviceInventory: true,
        },
      },
    },
    authoringMemory: {
      recentMachinePaths: [
        { machineId: 'm1', path: '/tmp/s1' },
        { machineId: 'm1', path: '/tmp/s2' },
      ],
    },
  };
}

let state: any = createBaseState();

function sessionHttpRecord(sessionId: string, serverId: string,
  fixture: ReturnType<typeof createSessionFixture> | ReturnType<typeof createSessionListRenderableSessionFixture>) {
  const { summaryText, ...ownerMetadata } = fixture.metadata ?? {};
  const metadata = typeof summaryText === 'string'
    ? { ...createSessionFixture().metadata, ...ownerMetadata, summary: { text: summaryText, updatedAt: fixture.updatedAt } }
    : { ...createSessionFixture().metadata, ...ownerMetadata };
  const source = createSessionFixture({
    ...(serverId === homeA ? state.sessions[sessionId] : undefined), ...fixture,
    id: sessionId, serverId, metadata, activeAt: fixture.presence === 'online' ? Date.now() : fixture.activeAt,
  });
  return { ...createPlainSessionByIdResponseFixture(source).session, pendingBlockedCount: source.pendingBlockedCount };
}

async function encryptSessionHttpRecord(record: ReturnType<typeof sessionHttpRecord>, dataKey = getRandomBytes(32)) {
  const material = resolveAccountScopedCryptoMaterialFromCredentials(account.credentials);
  if (!material || !account.encryption || record.ownerMetadata?.t !== 'plain') throw new Error('Expected the encrypted Account and its authored owner metadata');
  const encrypt = async (value: unknown) => encodeBase64(await sealSessionDataKeyBundleV0(value, dataKey), 'base64');
  const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });
  const sharedMetadata = SessionSharedMetadataV1Schema.parse(JSON.parse(record.metadata));
  const ownerMetadata = record.ownerMetadata.v;
  const display = projectSessionDisplayV1({ sharedMetadata, ownerMetadata });
  if (!display.owner) throw new Error('Expected authored owner display');
  const shared = await sealSessionSharedDisplayEnvelopeV1({ sessionMode: 'e2ee', display: display.shared, encryptPayload: encrypt });
  const owner = sealSessionOwnerDisplayEnvelopeV1({ accountMode: 'e2ee', display: display.owner, material, randomBytes: getRandomBytes, writePolicy });
  if (!shared.ok || !owner.ok) throw new Error('Expected encrypted display envelopes');
  return {
    ...record,
    encryptionMode: 'e2ee' as const,
    dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy',
      dataKey, recipientPublicKey: account.encryption.contentDataKey, randomBytes: getRandomBytes }), 'base64'),
    metadata: await encrypt(sharedMetadata),
    ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ material, ownerMetadata, randomBytes: getRandomBytes, writePolicy }),
    displayProjectionV1: { v: 1 as const, metadataLayoutVersion: 1 as const, sourceMetadataVersion: record.metadataVersion,
      shared: shared.envelope, owner: owner.envelope },
  };
}

async function createElevenLabsToolHarness({ spokenDecisions = false } = {}) {
  const { createBundledConversationRuntimeHostLease } = await import('@/voice/registry/bundledConversationRuntimeHost');
  const { createVoiceSpokenDecisionLedger } = await import('@/sync/ops/actions/voiceActionApprovalAuthority');
  const decisionLedger = createVoiceSpokenDecisionLedger();
  let personTurnSeq: number | undefined;
  // UI interactions leave the runtime under test and are not part of tool custody.
  // Refuse unexpected use while keeping the current public UI boundary shape.
  const unavailableUi = (): never => { throw new Error('unexpected Voice UI interaction'); };
  let incoming!: (event: unknown) => Promise<void>;
  const sent: Array<Record<string, unknown>> = [];
  const network = {
    conversationId: 'elevenlabs-custody',
    onMessage(callback: typeof incoming) { incoming = callback; },
    onDisconnect() {}, onModeChange() {}, onOutgoingMessage() {},
    sendMessage(event: Record<string, unknown>) { sent.push(event); },
    close: vi.fn(),
  };
  // Only external network/media startup is replaced. The installed 1.18 SDK
  // dispatches real callbacks and sends real client_tool_result envelopes.
  const start = vi.spyOn(Conversation, 'startSession').mockImplementation(async (options) =>
    Reflect.construct(TextConversation, [options, network]));
  onTestFinished(() => start.mockRestore());
  const runtime = createElevenLabsVoiceProviderRuntime({
    loadConversationSdk: () => import('@elevenlabs/client'),
  });
  const lifetime = new AbortController();
  // Observe an accidental provider-direct bypass without substituting the
  // Action owner: even this forbidden branch delegates to the real handler.
  const directEffect = vi.fn(createVoiceToolHandlers({ resolveSessionId: () => 's1',
    currentSessionAddress: { serverId: homeA, sessionId: 's1' } }).sendSessionMessage);
  const hostLease = createBundledConversationRuntimeHostLease();
  const bindingOwner = createVoiceRuntimeAttemptBindingOwner();
  const adapterId = 'happier.voice.elevenlabs/conversation';
  const controlSessionId = 'elevenlabs-custody-control';
  if (spokenDecisions) {
    const { resetVoiceSessionStoreForTests, setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
    setVoiceSessionSnapshot({ adapterId, sessionId: controlSessionId, status: 'connected', mode: 'idle', canStop: true });
    onTestFinished(resetVoiceSessionStoreForTests);
  }
  bindVoiceRuntimeAttemptBinding({ owner: bindingOwner, binding: {
    adapterId, controlSessionId, conversationSessionId: 's1',
    conversationSessionAddress: { serverId: homeA, sessionId: 's1' },
    lifetime: 'runtime_attempt', transcriptMode: 'synthetic', targetSessionAddress: { serverId: homeA, sessionId: 's1' }, updatedAt: 1,
  } });
  const connection = await runtime.createConnection({
    session: { config: { textOnly: true, dynamicVariables: { sessionId: 's1' } }, safeMetadata: null },
    attemptId: 1,
    execution: { kind: 'direct_media' },
    mic: {
      ensureActive: async () => {}, teardown: async () => {},
      setMuted() {}, isMuted: () => false, getStream: () => null,
    },
    interruption: { duckGain: 0.18, retainedOutputMaxMs: 1500 },
    levels: { onOutputLevel() {} },
    media: {
      createSdkHandleConnection,
      createWebRtcConnection() { throw new Error('unexpected WebRTC media'); },
      createPcmConnection() { throw new Error('unexpected PCM media'); },
    },
    tools: [...hostLease.host.getRealtimeClientToolDefinitions({ exposure: 'voice_assistant', controlSessionId, adapterId })
      .filter(tool => tool.name !== 'sendSessionMessage'), {
      name: 'sendSessionMessage', description: 'Message a session',
      parameters: { type: 'object' }, execute: directEffect,
    }],
    ui: {
      version: () => ({ apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1, methods: [] }),
      context: async () => unavailableUi(), watchContext: unavailableUi,
      widgetArea: async () => unavailableUi(),
      setPageNavigation: async () => unavailableUi(),
      openResource: async () => unavailableUi(),
      actionControl: async () => unavailableUi(),
      downloadFile: async () => unavailableUi(),
      readEntityDragItem: async () => unavailableUi(),
      updateEntityDragDrop: async () => unavailableUi(),
      watchEntityDragDrop: async () => unavailableUi(),
      publishCurrentUiContext: unavailableUi,
      activeComposer: async () => unavailableUi(), readComposer: async () => unavailableUi(),
      readDiscussionComposer: async () => unavailableUi(),
      watchComposer: async () => unavailableUi(), applyComposer: async () => unavailableUi(),
      focusComposer: async () => unavailableUi(), setComposerDecorations: async () => unavailableUi(),
      acquireComposerInputLock: async () => unavailableUi(), pickComposerMedia: async () => unavailableUi(),
      inspectComposerContent: async () => unavailableUi(), releaseComposerContent: async () => unavailableUi(),
      readSession: async () => unavailableUi(), watchSession: async () => unavailableUi(),
      readMachineDisplayName: async () => ({ status: 'unavailable' }),
      respondToSessionPermission: async () => unavailableUi(), executeAction: async () => unavailableUi(),
      admitAction: async () => unavailableUi(),
      selectActionInput: async () => unavailableUi(), openNewSession: async () => unavailableUi(),
      openSideChat: async () => unavailableUi(),
      openAutomationEvent: async () => unavailableUi(),
      openManagedMachineConfiguration: async () => unavailableUi(),
      openDeployment: async () => unavailableUi(),
      revealSessionInput: async () => unavailableUi(),
      pickWorkspaceFile: async () => unavailableUi(),
      openConnectedAccounts: async () => unavailableUi(), settleEphemeralInput: async () => unavailableUi(),
      readResource: async () => unavailableUi(), statOpenableContent: async () => unavailableUi(),
      watchOpenableContent: async () => unavailableUi(),
      readOpenableContent: async () => unavailableUi(), watchResource: async () => unavailableUi(),
      readStoredImage: async () => unavailableUi(), watchLiveStream: async () => unavailableUi(),
      watchPresence: async () => unavailableUi(),
      openSurface: async () => unavailableUi(), replacePageLocation: async () => unavailableUi(),
      setUnsavedChanges: async () => unavailableUi(),
      deviceState: async () => unavailableUi(),
      notify: async () => unavailableUi(), confirm: async () => unavailableUi(), diagnostic: unavailableUi,
      readClipboard: async () => unavailableUi(), writeClipboard: async () => unavailableUi(),
      openExternalLink: async () => unavailableUi(),
    },
    credentials: { phase: 'connection', mediated: null, raw: null },
    signal: lifetime.signal,
  });
  const barrierInput = {
    adapterId, controlSessionId, decisionLedger,
    resolveSessionId: () => 's1',
    async submitResults(_responseId: string, results: readonly import('@happier-dev/protocol/voice/realtime/events').VoiceRealtimeToolResultV1[]) {
      for (const event of runtime.encodeToolResults(results)) await connection.sendControl(event);
    },
    async continueResponse(responseId: string) {
      await connection.sendControl(runtime.encodeToolContinuation(responseId));
    },
  } as const;
  const barrier = hostLease.host.createToolBarrier(barrierInput);
  await connection.connect(lifetime.signal);
  const failures: unknown[] = [];
  const tasks = new Set<Promise<unknown>>();
  const pump = (async () => {
    for await (const control of connection.controlEvents(lifetime.signal)) {
      for (const event of runtime.protocol.decodeControl(control)) {
        if (event.type !== 'tool_calls') continue;
        const task = barrier.run({
          // ElevenLabs has no independent response id; its canonical call
          // already groups this delivery by the real provider tool_call_id.
          responseId: event.calls[0]!.responseId, calls: event.calls, signal: lifetime.signal, turnOrigin: 'person', personTurnSeq,
        }).catch(async (error) => {
          failures.push(error);
          // The production controller terminates the attempt when canonical
          // custody rejects conflicting response/call identity.
          lifetime.abort(); barrier.dispose();
          await connection.close({ code: 'error', detail: 'voice_tool_barrier_failed' });
        }).finally(() => tasks.delete(task));
        tasks.add(task);
      }
    }
  })();
  const close = async () => {
    lifetime.abort(); barrier.dispose();
    await connection.close({ code: 'user_stop' });
    await pump;
    await Promise.all(tasks);
    await runtime.dispose?.();
    unbindVoiceRuntimeAttemptBindingIfOwned({ conversationSessionId: 's1', owner: bindingOwner });
    hostLease.revoke();
  };
  onTestFinished(close);
  return {
    sent, failures, directEffect, connection, close, controlSessionId,
    beginPersonTurn() { personTurnSeq = decisionLedger.beginPersonTurn(); },
    beginReadout() { decisionLedger.markReadoutBegun(); },
    deliver(callId: string | undefined, message: string) {
      return incoming({ type: 'client_tool_call', client_tool_call: {
        tool_name: 'sendSessionMessage', tool_call_id: callId, parameters: { sessionTitle: null, message },
      } });
    },
    deliverTool(callId: string, name: string, parameters: Record<string, unknown>) {
      return incoming({ type: 'client_tool_call', client_tool_call: {
        tool_name: name, tool_call_id: callId, parameters,
      } });
    },
    settleTools: () => Promise.all(tasks),
  };
}

function retainVoiceSessionReferenceCorpus(input: Readonly<{
  addresses: ReadonlyArray<Readonly<{ serverId: string; sessionId: string }>>;
  complete: boolean;
  sourceScopeKey?: string;
  referenceCorpusActive?: boolean;
}>): void {
  const statesByServerId = Object.fromEntries(
    [...new Set(input.addresses.map((address) => address.serverId))].map((serverId) => [
      serverId,
      {
        requestedQueryKey: `query:${serverId}`,
        appliedQueryKey: input.complete ? `query:${serverId}` : null,
        addresses: input.addresses.filter((address) => address.serverId === serverId),
        nextCursor: input.complete ? null : 'ordinary-next',
        hasNext: !input.complete,
        attentionNextCursor: null,
        attentionHasNext: false,
        phase: input.complete ? 'ready' as const : 'loading' as const,
        freshnessAt: 1,
        homeObservation: { phase: input.complete ? 'ready' as const : 'loading' as const, lastSuccessAt: 1 },
        failureReason: null,
        failureCode: null,
        appliedSourceKind: input.complete ? 'query' as const : null,
      },
    ]),
  );
  retainSessionListPaneState({
    storageKind: 'all',
    pathname: '/',
    sourceScopeKey: input.sourceScopeKey ?? 'voice-reference-test-scope',
    paneState: {
      summary: { sessionsReady: input.complete, sessionCount: input.addresses.length },
      visibleSessionListIndex: [],
      hasHiddenInactiveSessions: false,
      folderFeatureEnabledServerIds: [],

      showLoading: false,
      showEmptyState: false,
      query: {
        active: true,
        statesByServerId,
        byServerId: {},
        source: [],
        coverageComplete: input.complete,
        hasContinuation: !input.complete,
        loadNext: async () => {},
        refresh: async () => {},
        retry: async () => {},
      },
    },
    queryMembershipActive: true,
    referenceCorpusActive: input.referenceCorpusActive ?? true,
    selectedServerIds: [...new Set(input.addresses.map((address) => address.serverId))],
  });
}

function retainOrdinaryVoiceSessionReferenceCorpus(input: Readonly<{
  selectedServerIds: readonly string[];
  referenceCorpusActive?: boolean;
  sourceScopeKey?: string;
}>): void {
  retainSessionListPaneState({
    storageKind: 'all',
    pathname: '/',
    sourceScopeKey: input.sourceScopeKey ?? 'voice-ordinary-reference-test-scope',
    paneState: {
      summary: { sessionsReady: true, sessionCount: 1 },
      visibleSessionListIndex: [],
      hasHiddenInactiveSessions: false,
      folderFeatureEnabledServerIds: [],

      showLoading: false,
      showEmptyState: false,
      query: {
        active: false,
        statesByServerId: {},
        byServerId: {},
        source: null,
        coverageComplete: false,
        hasContinuation: false,
        loadNext: async () => {},
        refresh: async () => {},
        retry: async () => {},
      },
    },
    queryMembershipActive: true,
    referenceCorpusActive: input.referenceCorpusActive ?? true,
    selectedServerIds: input.selectedServerIds,
  });
}

/** The Homes stop answering their Sessions list at this page, until the returned call. */
function failSessionListPage(page: 'first' | 'second', serverUrl?: string): () => void {
  const answers = account.request.getMockImplementation()!;
  account.request.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname !== '/v2/sessions' || (serverUrl && url.origin !== serverUrl)) return answers(input, init);
    if (page === 'first' || url.searchParams.has('cursor')) return Response.json({}, { status: 503 });
    const first = await answers(input, init);
    return Response.json({ ...await first!.json(), hasNext: true, nextCursor: 'page-two' });
  });
  return () => { account.request.mockImplementation(answers); };
}

async function refreshFixtureOrdinarySessionList(): Promise<void> {
  const { refreshOrdinarySessionList } = await import('@/sync/domains/session/listing/sessionListQueryRuntime');
  await refreshOrdinarySessionList(homeA);
}

vi.mock('socket.io-client', async (importOriginal) => (
  await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));

function installVoiceSocketBoundary() { installDisconnectedServerSocketBoundary((socket, serverUrl) => {
  configureConnectedServerSocketBoundary(socket);
  const defaultBoundary = createSocketIoBoundaryStub();
  socket.emitWithAck = vi.fn(async (event, payload) => {
    if (event !== 'rpc-call') return defaultBoundary.socket.emitWithAck(event, payload);
    if (!serverUrl) throw new Error(`Unexpected Voice daemon event: ${event}`);
    // Socket.IO's SDK is untyped here; this is the real shared RPC producer's envelope.
    const request = payload as SocketRpcRequestPayload;
    const separator = request.method.indexOf(':');
    const decoded = await socketRpcCodec.decodeRequestParams({ mode: 'plain' }, request.params, request.method);
    const response = await daemonRpc({ serverUrl,
      sessionId: request.method.slice(0, separator), method: request.method.slice(separator + 1), payload: decoded.params,
    });
    return { ok: true, result: await socketRpcCodec.encodeResponse({ mode: 'plain' }, response, decoded.callId) };
  });
}); }
installVoiceSocketBoundary();
const authFixture = {
  isAuthenticated: true,
  credentials: { token: 'e30.eyJzdWIiOiJ2b2ljZS10b29scy1hY2NvdW50In0.signature' },
  credentialAuthorityKind: 'account',
  login: async () => ({ kind: 'completed' as const }),
  loginWithCredentials: async () => ({ kind: 'completed' as const }),
  logout: async () => ({ kind: 'completed' as const }),
  refreshFromActiveServer,
} satisfies AuthContextType;
let previousAuth: AuthContextType | null;

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const expoRouterMock = createExpoRouterMock({
        router: { navigate: (...args: any[]) => routerNavigate(...args) },
    });
    return expoRouterMock.module;
});

await prepareStandaloneVoicePolicyHarness();
await loadSyncSingletonForTests();

describe('voice tool handlers', () => {
  it('routes real ElevenLabs duplicate and concurrent calls through one canonical Action execution', async () => {
    const harness = await createElevenLabsToolHarness();
    const first = harness.deliver('provider-a', 'first');
    const duplicate = harness.deliver('provider-a', 'first');
    const sibling = harness.deliver('provider-b', 'second');
    await Promise.all([first, duplicate, sibling]);
    expect(harness.failures).toEqual([]);
    expect(pendingEnqueue).toHaveBeenCalledTimes(2);
    expect(harness.directEffect).not.toHaveBeenCalled();
    expect(harness.sent.filter((event) => event.type === 'client_tool_result').map((event) => event.tool_call_id))
      .toEqual(expect.arrayContaining(['provider-a', 'provider-a', 'provider-b']));
    expect(harness.sent.filter((event) => event.type === 'client_tool_result')).toHaveLength(3);
    await harness.deliver('provider-a', 'first');
    expect(pendingEnqueue).toHaveBeenCalledTimes(2);
    expect(harness.sent.filter((event) => event.tool_call_id === 'provider-a')).toHaveLength(3);
    expect(harness.failures).toEqual([]);
    await harness.deliver(undefined, 'missing identity');
    expect(pendingEnqueue).toHaveBeenCalledTimes(2);
    expect(harness.sent.at(-1)).toMatchObject({ is_error: true });
    expect(harness.connection.state()).toBe('open');
  });

  it('keeps the recipient question when a concurrent Hosted send finishes resolving a clear name', async () => {
    const request = account.request.getMockImplementation()!;
    const listingStarted = createDeferred<void>();
    const releaseListing = createDeferred<void>();
    let paused = false;
    account.request.mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      if (!paused && url.origin === homeUrlA && url.pathname === '/v2/sessions') {
        paused = true;
        listingStarted.resolve();
        await releaseListing.promise;
      }
      return request(input, init);
    });
    const harness = await createElevenLabsToolHarness();
    harness.beginPersonTurn();
    const clear = harness.deliverTool('clear-recipient', 'sendSessionMessage', {
      sessionTitle: 'S2 summary', serverId: homeA, message: 'Clear delivery',
    });
    const result = (id: string) => {
      const rendered = String(harness.sent.find(event => event.tool_call_id === id)?.result);
      return JSON.parse(rendered.slice(rendered.indexOf('{')));
    };
    try {
      await Promise.race([listingStarted.promise, clear.then(() => { throw new Error('Expected to pause Session lookup'); })]);
      await harness.deliverTool('unclear-recipient', 'sendSessionMessage', { sessionTitle: null, sessionId: 's2', message: 'Unclear delivery' });
      expect(result('unclear-recipient')).toMatchObject({ ok: false, errorCode: 'invalid_parameters', details: {
        nextStep: expect.stringMatching(/ask which Session/i),
      } });
    } finally {
      releaseListing.resolve();
      await clear;
    }
    expect(result('clear-recipient')).toMatchObject({ ok: true, status: 'accepted' });
    await harness.deliverTool('retry-unclear', 'sendSessionMessage', { sessionTitle: null, message: 'Unclear delivery' });
    expect(result('retry-unclear')).toMatchObject({ ok: false, errorCode: 'voice_tool_requires_user_input' });
    expect(pendingEnqueue.mock.calls.map(([delivery]) => delivery.sessionId)).toEqual(['s2']);
    expect(harness.failures).toEqual([]);
  });

  it('lets a call open by title or ID and send by title on another signed-in Home under the calling Session’s policy', async () => {
    const voice = storage.getState().settings.voice;
    account.replaceVoice({ ...voice, canApproveRequests: true, privacy: { ...voice.privacy, shareSessionSummary: true } });
    const other = getServerProfileById(homeB);
    if (!other) throw new Error('Second Home is missing');
    const credentials = { token: createAccountTokenForTests('account-b', { currentAccount: true }) };
    const installed = await TokenStorage.setCredentialsForServerUrlWithRollback(other.serverUrl, { serverId: other.id }, credentials);
    if (!installed) throw new Error('Second Account credentials could not be stored');
    const { SESSION_OPEN_ACTION_ID_V1, APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
    const { APPROVAL_PROFILE_ARTIFACT_KIND_V1, ApprovalProfileArtifactV1Schema, buildApprovalProfileArtifactHeaderV1 } =
      await import('@happier-dev/protocol/actions/approvalProfileArtifactV1');
    const { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } = await import('@happier-dev/protocol/storage/artifactStoredContent');
    const { ApprovalRequestSchema } = await import('@happier-dev/protocol/approvals/approvalRequestV1');
    const { createArtifactStoreBoundary } = await import('@/dev/testkit/harness/artifactStoreBoundary');
    const { executeOwnMachineApprovalDecisionBoundary } = await import('@/dev/testkit/harness/approvalInbox');
    const otherArtifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-b', encryptionMode: 'plain' });
    const http = account.request.getMockImplementation()!;
    const policyReads: Array<{ home: string; id: string }> = [];
    const selectPolicy = async (id: string, rules: { disabledSurfaces?: string[]; approvalRequiredSurfaces?: string[] }) => {
      const profile = ApprovalProfileArtifactV1Schema.parse({
        kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, profile: { name: id, actions: {
          [SESSION_OPEN_ACTION_ID_V1]: rules, [SESSION_MESSAGE_SEND_ACTION_ID_V1]: rules,
        } },
      });
      expect((await account.artifacts.handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({
        id, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent(buildApprovalProfileArtifactHeaderV1(profile)),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(profile) }),
      }) }))?.status).toBe(200);
      const source = state.sessions.s1;
      sessionDetailReplies.set('s1', createSessionFixture({ ...source,
        metadata: { ...source.metadata!, approvalProfileId: id },
      }));
    };
    const readsOnB: string[] = [];
    let sourceReadable = true;
    let sourceRefusals = 0;
    const delivered: Array<{ sessionId: string; message: string }> = [];
    const waited: Array<{ sessionId: string; message: string }> = [];
    const target = { serverUrl: other.serverUrl, serverIdentityId: 'srv_voice_tools_b', accountId: 'account-b', machineId: 'm1', tokenEpoch: 0 };
    const send = await createExternalActionAccountHttpBoundary({ ...target, actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
      execute(input, { requestId }) {
        const message = SessionSendMessageInputSchema.parse(input);
        if (!('message' in message) || typeof message.sessionId !== 'string') throw new Error('Expected addressed Voice message');
        if (message.reply === 'wait') {
          waited.push({ sessionId: message.sessionId, message: message.message });
          return SessionMessageSendResultV1Schema.parse({ status: 'replied', localId: message.localId ?? requestId,
            outcome: { kind: 'answer', text: 'Checks passed.', messageRef: { kind: 'session',
              session: { serverId: target.serverIdentityId, sessionId: message.sessionId }, messageId: 'other-home-answer' } } });
        }
        delivered.push({ sessionId: message.sessionId, message: message.message });
        return SessionMessageSendResultV1Schema.parse({ status: 'accepted', localId: message.localId ?? requestId });
      },
    });
    sessionDetailReplies.set('s_other', createSessionFixture({ id: 's_other', serverId: homeB, active: true,
      metadata: { ...createSessionFixture().metadata!, machineId: target.machineId, summary: { text: 'Other summary', updatedAt: 1 } },
    }));
    const describe = await createExternalActionAccountHttpBoundary({ ...target, actionId: 'action.spec.get',
      execute: () => ({ actionSpec: actionSpecToActionDefinitionV1(getActionSpec(SESSION_MESSAGE_SEND_ACTION_ID_V1), {
        surface: 'ui', includeOutputSchema: false,
      }) }),
    });
    account.request.mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      if (!sourceReadable && url.origin === homeUrlA &&
          (url.pathname === '/v2/sessions/s1' || url.pathname === '/v2/sessions/read-batch')) {
        sourceRefusals += 1;
        return Response.json({ error: 'unavailable' }, { status: 503 });
      }
      for (const id of ['cross-home-policy-off', 'cross-home-policy-ask']) {
        if (url.pathname.startsWith('/v1/artifacts') &&
            (url.pathname.includes(id) || typeof init?.body === 'string' && init.body.includes(id))) {
          if (init?.method !== 'POST' || url.pathname === '/v1/artifacts/read') policyReads.push({ home: url.origin, id });
        }
      }
      if (url.origin === other.serverUrl && url.pathname !== '/health' && url.pathname !== '/v1/features') {
        if (new Headers(init?.headers).get('Authorization') !== `Bearer ${credentials.token}`) {
          return Response.json({ error: 'Unauthenticated' }, { status: 401 });
        }
        readsOnB.push(url.pathname);
        if (url.pathname === '/v1/account/profile') return Response.json({ id: 'account-b' });
        if (url.pathname === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body, id => {
          const machine = id === target.machineId ? send.projectMachineRow(init) : null;
          return machine && { ...machine, operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { sessionMessageReply: { protocolVersions: [1] } } };
        });
        const action = await send.handle(url, init) ?? await describe.handle(url, init);
        if (action) return action;
        if (url.pathname === '/v1/actions/approval.request.decide') return Response.json(await executeOwnMachineApprovalDecisionBoundary({
          serverId: homeB, machineId: target.machineId, body: JSON.parse(String(init?.body)), signal: init?.signal,
          async sessionSendMessage({ sessionId, message, localId }) {
            delivered.push({ sessionId, message });
            return SessionMessageSendResultV1Schema.parse({ status: 'accepted', localId });
          },
        }));
        const artifact = otherArtifacts.handle(`${url.pathname}${url.search}`, init);
        if (artifact) return artifact;
      }
      return http(input, init);
    });

    const { startConcurrentSessionCacheSync, stopConcurrentSessionCacheSync } = await import('@/sync/runtime/orchestration/concurrentSessionCache');
    const { isSessionListQueryHomeOnline } = await import('@/sync/domains/session/listing/sessionListQueryRuntime');
    const { loadEffectiveHomeViewState, updateEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
    const previousSelection = loadEffectiveHomeViewState();
    const previousConcurrentFlag = process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT;
    process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT = '1';
    try {
      startConcurrentSessionCacheSync();
      await updateEffectiveHomeViewState(current => ({ ...current,
        groups: [{ id: 'voice-cross-home', name: 'Voice Homes', serverIds: [homeA, homeB] }],
        activeTargetKind: 'group', activeTargetId: 'voice-cross-home',
      }), { scope: 'device' });
      await waitForTestEvent(storage.subscribe, () => isSessionListQueryHomeOnline(homeB), Boolean);
      expect(isSessionListQueryHomeOnline(homeB)).toBe(true);

      const mounted = await mountCurrentUiContext();
      const { createVoiceToolHandlers } = await import('./handlers');
      const screenTools = createVoiceToolHandlers({
        resolveSessionId: () => null,
        currentUiContext: { ...mounted.port, readCurrentSessionId: () => 's2' },
      });
      const invokingHome = { serverId: homeB };
      expect(JSON.parse(await screenTools.readCurrentUiContext!({}, invokingHome))).toMatchObject({ ok: false });
      const otherList = JSON.parse(await screenTools.listSessions!({ limit: 1 }, invokingHome));
      expect(otherList).toMatchObject({ serverId: homeB, sessions: expect.any(Array) });
      expect(otherList).not.toHaveProperty('openSession');

      const harness = await createElevenLabsToolHarness({ spokenDecisions: true });
      harness.beginPersonTurn();
      await harness.deliverTool('cross-home-miss', 'sendSessionMessage', {
        sessionTitle: 'Other summry', serverId: homeB, message: 'Please run the checks.',
      });
      const miss = String(harness.sent.find(event => event.tool_call_id === 'cross-home-miss')?.result);
      expect(JSON.parse(miss.slice(miss.indexOf('{')))).toMatchObject({
        ok: false,
        errorCode: 'session_not_found',
        details: { sessions: [{ title: 'Other summary' }] },
      });
      expect(miss).not.toContain('S1 summary');
      harness.beginPersonTurn();
      await harness.deliverTool('cross-home-return', 'sendSessionMessage', {
        sessionTitle: 'Other summary', serverId: homeB, message: 'Please run the checks.', reply: 'return',
      });
      await harness.deliverTool('cross-home-return-retry-unnamed', 'sendSessionMessage', {
        sessionTitle: null, message: 'Please run the checks.',
      });
      await harness.deliverTool('cross-home-return-retry-none', 'sendSessionMessage', {
        sessionTitle: 'Other summary', serverId: homeB, message: 'Please run the checks.', reply: 'none',
      });
      for (const id of ['cross-home-return-retry-unnamed', 'cross-home-return-retry-none']) {
        const rendered = String(harness.sent.find(event => event.tool_call_id === id)?.result);
        expect(JSON.parse(rendered.slice(rendered.indexOf('{')))).toMatchObject({
          ok: false, errorCode: 'voice_tool_requires_user_input',
        });
      }
      expect(delivered).toEqual([]);
      expect(pendingEnqueue).not.toHaveBeenCalled();
      harness.beginPersonTurn();
      await harness.deliverTool('cross-home-open', 'openSession', { sessionTitle: 'Other summary', serverId: homeB });
      await harness.deliverTool('cross-home-send', 'sendSessionMessage', {
        sessionTitle: 'Other summary', serverId: homeB, message: 'Please run the checks.',
      });
      await harness.deliverTool('cross-home-open-id', 'openSession', { sessionId: 's_other', serverId: homeB });
      await harness.deliverTool('cross-home-send-id', 'sendSessionMessage', {
        sessionTitle: null, sessionId: 's_other', serverId: homeB, message: 'Please check the logs.',
      });
      const result = (id: string) => harness.sent.find(event => event.type === 'client_tool_result' && event.tool_call_id === id);
      expect(readsOnB).toContain('/v1/auth/ping');
      expect(readsOnB).toContain('/v2/sessions');
      expect(harness.failures).toEqual([]);
      expect({
        open: result('cross-home-open'),
        send: result('cross-home-send'),
        exactOpen: result('cross-home-open-id'),
        exactSend: result('cross-home-send-id'),
      }).toMatchObject({
        open: { is_error: false },
        send: { is_error: false },
        exactOpen: { is_error: false },
        exactSend: { is_error: true },
      });
      const { areServerProfileIdentifiersEquivalent } = await import('@/sync/domains/server/serverProfiles');
      expect(routerNavigate).toHaveBeenCalledTimes(2);
      for (const [route] of routerNavigate.mock.calls) {
        const navigation = new URL(String(route), 'https://app.example.test');
        expect(navigation.pathname).toBe('/session/s_other');
        expect(areServerProfileIdentifiersEquivalent(navigation.searchParams.get('serverId'), homeB)).toBe(true);
      }
      expect(delivered).toEqual([
        { sessionId: 's_other', message: 'Please run the checks.' },
      ]);
      const renderedReturn = String(result('cross-home-return')?.result);
      const cannotReturn = JSON.parse(renderedReturn.slice(renderedReturn.indexOf('{')));
      expect(cannotReturn).toMatchObject({ ok: false, errorCode: 'server_target_mismatch', details: {
        nextStep: expect.stringMatching(/later answer.*another Home.*without an answer.*wait here/i),
      } });
      expect(cannotReturn.details.nextStep).not.toMatch(/which Session/i);

      const sameIdOnCallingHome = createSessionFixture({ id: 's_other', serverId: homeA, active: true,
        metadata: { ...createSessionFixture().metadata!, summary: { text: 'Calling Home notes', updatedAt: 1 } },
      });
      storage.getState().applySessions([sameIdOnCallingHome]);
      const { useSessionSurfaceActivation } = await import('@/components/sessions/shell/view/useSessionSurfaceActivation');
      const { getFocusedSessionAddress } = await import('@/sync/domains/session/sessionSurfaceVisibility');
      const { resolveVoiceBindingBySessionId } = await import('@/voice/binding/resolveVoiceBindingBySessionId');
      const foreground = await renderHook(() => useSessionSurfaceActivation({
        sessionId: 's2', serverId: homeA, surfaceFocused: true, surfaceVisible: true, routeAnchor: false,
      }));
      const { voiceHooks } = await import('@/voice/context/voiceHooks');
      const heardAnswer = vi.spyOn(voiceHooks, 'onSessionAnswerDelivered');
      try {
        expect(getFocusedSessionAddress()).toEqual({ serverId: homeA, sessionId: 's2' });
        expect(resolveVoiceBindingBySessionId({ sessionId: harness.controlSessionId })?.targetSessionAddress)
          .toEqual({ serverId: homeA, sessionId: 's1' });
        harness.beginPersonTurn();
        await harness.deliverTool('cross-home-wait', 'sendSessionMessage', {
          sessionTitle: 'Other summary', serverId: homeB, message: 'Please run the checks.', reply: 'wait',
        });
        await harness.settleTools();
        const waitedResult = String(result('cross-home-wait')?.result);
        expect(JSON.parse(waitedResult.slice(waitedResult.indexOf('{')))).toMatchObject({
          ok: true, status: 'replied', outcome: { kind: 'answer', text: 'Checks passed.', messageRef: { kind: 'session',
            session: { serverId: target.serverIdentityId, sessionId: 's_other' }, messageId: 'other-home-answer' } },
        });
        expect(waited).toEqual([{ sessionId: 's_other', message: 'Please run the checks.' }]);
        expect(heardAnswer).toHaveBeenCalledExactlyOnceWith({ serverId: target.serverIdentityId, sessionId: 's_other' });
      } finally {
        heardAnswer.mockRestore();
        await foreground.unmount();
      }

      harness.beginPersonTurn();
      await selectPolicy('cross-home-policy-off', { disabledSurfaces: ['voice'] });
      await harness.deliverTool('cross-home-off-open', 'openSession', { sessionTitle: 'Other summary' });
      await harness.deliverTool('cross-home-off-send', 'sendSessionMessage', { sessionTitle: 'Other summary', message: 'Refused' });
      for (const id of ['cross-home-off-open', 'cross-home-off-send']) {
        expect(String(result(id)?.result)).toContain('action_disabled');
      }
      expect(routerNavigate).toHaveBeenCalledTimes(2);
      expect(delivered).toHaveLength(1);
      expect(policyReads).toContainEqual({ home: homeUrlA, id: 'cross-home-policy-off' });

      await selectPolicy('cross-home-policy-ask', { approvalRequiredSurfaces: ['voice'] });
      const approvalCreated = createDeferred<void>();
      otherArtifacts.afterNextCreate(async () => { approvalCreated.resolve(); });
      const ask = harness.deliverTool('cross-home-ask', 'openSession', { sessionTitle: 'Other summary' });
      await Promise.race([approvalCreated.promise, ask]);
      const approval = otherArtifacts.list().find(row =>
        ApprovalRequestSchema.safeParse(JSON.parse(otherArtifacts.readPlainBody(row.id) ?? 'null')).success);
      expect(approval, JSON.stringify(result('cross-home-ask'))).toBeDefined();
      const request = ApprovalRequestSchema.parse(JSON.parse(otherArtifacts.readPlainBody(approval!.id) ?? 'null'));
      expect(request).toMatchObject({ status: 'open', actionId: SESSION_OPEN_ACTION_ID_V1, executionOriginV1: {
        surface: 'voice', accountId: 'account-b', approvalProfileId: 'cross-home-policy-ask',
      } });
      expect(routerNavigate).toHaveBeenCalledTimes(2);
      expect(policyReads).toContainEqual({ home: homeUrlA, id: 'cross-home-policy-ask' });
      expect(policyReads.every(read => read.home === homeUrlA)).toBe(true);
      const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
      const decision = await createDefaultActionExecutor().execute(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, {
        artifactId: approval!.id, decision: 'approve',
      }, { surface: 'ui', serverId: homeB });
      expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true, result: { status: 'executed' } });
      await ask;
      expect(routerNavigate).toHaveBeenCalledTimes(3);

      const { getRegisteredVoiceVisualFeature } = await import('@/voice/session/voiceSessionStore');
      const cards = (await getRegisteredVoiceVisualFeature())?.waitingRequests;
      for (const [spokenDecision, expectedStatus, message] of [
        ['approve', 'executed', 'Send the approved message'],
        ['reject', 'rejected', 'Leave this message unsent'],
      ] as const) {
        harness.beginPersonTurn();
        const callId = `cross-home-ask-send-${spokenDecision}`;
        await harness.deliverTool(callId, 'sendSessionMessage', { sessionTitle: 'Other summary', message });
        const asked = JSON.parse(String(result(callId)?.result));
        expect(asked).toMatchObject({
          ok: true, kind: 'approval_request_created', actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, artifactId: expect.any(String),
        });
        expect(cards?.read()).toContainEqual(expect.objectContaining({
          artifactId: asked.artifactId, guidance: 'spoken_decision', scope: { serverId: homeB, accountId: 'account-b' },
        }));
        harness.beginReadout();
        harness.beginPersonTurn();
        const answerId = `cross-home-answer-${spokenDecision}`;
        await harness.deliverTool(answerId, 'approval_request_decide', { artifactId: asked.artifactId, decision: spokenDecision });
        expect(ApprovalRequestSchema.parse(JSON.parse(otherArtifacts.readPlainBody(asked.artifactId) ?? 'null')),
          JSON.stringify(result(answerId)?.result)).toMatchObject({ status: expectedStatus });
      }
      expect(delivered.slice(1)).toEqual([{ sessionId: 's_other', message: 'Send the approved message' }]);

      const focusedHomeBeforeRefusal = getActiveServerSnapshot().serverId;
      sourceReadable = false;
      await harness.deliverTool('cross-home-unreadable-id', 'openSession', { sessionId: 's_other', serverId: homeB });
      await harness.deliverTool('cross-home-unreadable-name', 'sendSessionMessage', { sessionTitle: 'Other summary', message: 'Refused' });
      for (const id of ['cross-home-unreadable-id', 'cross-home-unreadable-name']) {
        expect(String(result(id)?.result)).toContain('approval_context_unavailable');
      }
      expect(sourceRefusals).toBeGreaterThan(0);
      expect(getActiveServerSnapshot().serverId).toBe(focusedHomeBeforeRefusal);
      expect(routerNavigate).toHaveBeenCalledTimes(3);
      expect(delivered).toHaveLength(2);
      sourceReadable = true;

      const { Modal } = await import('@/modal');
      let dismissedArtifactId: string | undefined;
      for (const [requestId, input, decision] of [
        ['reverse-open-other-id', { sessionId: 's_other', serverId: homeB }, 'dismiss'],
        ['reverse-open-other-id', { sessionId: 's_other', serverId: homeB }, 'approve'],
        ['reverse-open-other-title', { sessionTitle: 'Other summary' }, 'approve'],
        ['reverse-open-reject', { sessionTitle: 'Other summary' }, 'reject'],
      ] as const) {
        const presentation = createDeferred<{ serverId: string; artifactId: string; dismiss(): void }>();
        const unregister = Modal.registerProvider({
          showModal: config => {
            if (config.type === 'custom') {
              const { serverId, artifactId } = config.props ?? {};
              if (typeof serverId === 'string' && typeof artifactId === 'string' && config.onRequestClose) {
                presentation.resolve({ serverId, artifactId, dismiss: config.onRequestClose });
              }
            }
            return requestId;
          },
          hideModal: () => {},
          hideAllModals: () => {},
          updateCustomModalProps: () => {},
        });
        const cancel = new AbortController();
        const reverse = executeReverseVoiceAction(SESSION_OPEN_ACTION_ID_V1, input, requestId, 'person', cancel.signal,
          undefined, undefined, harness.controlSessionId);
        try {
          const pending = await Promise.race([presentation.promise, reverse]);
          expect.soft(pending).toMatchObject({ serverId: homeB, artifactId: expect.any(String) });
          if (!('artifactId' in pending) || pending.serverId !== homeB) continue;
          expect(otherArtifacts.readPlainBody(pending.artifactId)).toBeTruthy();
          const beforeApproval = routerNavigate.mock.calls.length;
          if (decision === 'dismiss') {
            dismissedArtifactId = pending.artifactId;
            pending.dismiss();
            await expect(reverse).resolves.toMatchObject({ execution: { ok: false, errorCode: 'cancelled' } });
            expect(ApprovalRequestSchema.parse(JSON.parse(otherArtifacts.readPlainBody(pending.artifactId) ?? 'null')).status).toBe('open');
            expect(routerNavigate).toHaveBeenCalledTimes(beforeApproval);
            continue;
          }
          if (requestId === 'reverse-open-other-id') expect(pending.artifactId).toBe(dismissedArtifactId);
          const accepted = await createDefaultActionExecutor().execute(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, {
            artifactId: pending.artifactId, decision,
          }, { surface: 'ui', serverId: homeB });
          expect(accepted).toMatchObject({ ok: true, result: { status: decision === 'approve' ? 'executed' : 'rejected' } });
          if (decision === 'reject') {
            await expect(reverse).resolves.toMatchObject({ execution: { ok: false, errorCode: 'approval_rejected' } });
            expect(routerNavigate).toHaveBeenCalledTimes(beforeApproval);
            continue;
          }
          await expect(reverse).resolves.toMatchObject({ execution: { ok: true } });
          expect(routerNavigate).toHaveBeenCalledTimes(beforeApproval + 1);
          const route = new URL(String(routerNavigate.mock.calls.at(-1)?.[0]), 'https://app.example.test');
          expect(route.pathname).toBe('/session/s_other');
          expect(areServerProfileIdentifiersEquivalent(route.searchParams.get('serverId'), homeB)).toBe(true);
        } finally {
          cancel.abort();
          await reverse;
          unregister();
        }
      }
    } finally {
      stopConcurrentSessionCacheSync();
      if (previousSelection) await updateEffectiveHomeViewState(() => previousSelection, { scope: 'device' });
      if (previousConcurrentFlag === undefined) delete process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT;
      else process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT = previousConcurrentFlag;
      account.request.mockImplementation(http);
      await installed.rollback();
    }
  });

  it('keeps real ElevenLabs identified calls behind canonical Action approval', async () => {
    state.settings.actionsSettingsV1 = {
      v: 1, actions: { 'session.message.send': { approvalRequiredSurfaces: ['voice'] } },
    };
    const harness = await createElevenLabsToolHarness();
    const delivery = harness.deliver('provider-approval', 'requires approval');
    await delivery;
    expect(artifactCreateRequests).toHaveBeenCalledTimes(1);
    expect(pendingEnqueue).not.toHaveBeenCalled();
    expect(harness.directEffect).not.toHaveBeenCalled();
    const result = harness.sent.find((event) => event.tool_call_id === 'provider-approval');
    expect(JSON.parse(String(result?.result))).toMatchObject({
      ok: true, kind: 'approval_request_created', actionId: 'session.message.send',
    });
  });

  it('rejects real ElevenLabs conflicting duplicates without assigning the first result to the conflicting callback', async () => {
    const enqueueStarted = createDeferred<void>();
    let release!: (value: Response) => void;
    let requestInit!: RequestInit;
    pendingEnqueue.mockImplementationOnce(async request => {
      requestInit = request.init;
      const response = createDeferred<Response>(request.init.signal);
      release = response.resolve;
      enqueueStarted.resolve();
      return await response.promise;
    });
    const harness = await createElevenLabsToolHarness();
    const first = harness.deliver('provider-conflict', 'first');
    await enqueueStarted.promise;
    expect(pendingEnqueue).toHaveBeenCalledTimes(1);
    const conflict = harness.deliver('provider-conflict', 'different effect');
    await conflict;
    expect(harness.sent.filter((event) => event.type === 'client_tool_result'))
      .toEqual([expect.objectContaining({ is_error: true, result: expect.stringContaining('tool_call_identity_conflict') })]);
    expect(harness.failures).toEqual([]);
    expect(harness.connection.state()).toBe('open');
    // The rejected delivery must not settle or cancel the admitted effect.
    release(currentPendingEnqueueAck(requestInit));
    await first;
    expect(harness.sent.filter((event) => event.type === 'client_tool_result'))
      .toEqual([expect.objectContaining({ is_error: true }), expect.objectContaining({ is_error: false })]);
    expect(pendingEnqueue).toHaveBeenCalledTimes(1);
    expect(harness.directEffect).not.toHaveBeenCalled();
  });

  it('settles real ElevenLabs cancelled callbacks and cannot deliver late results or replay them on a new connection', async () => {
    const enqueueStarted = createDeferred<void>();
    let release!: (value: Response) => void;
    let requestInit!: RequestInit;
    pendingEnqueue.mockImplementationOnce(async request => {
      requestInit = request.init;
      const response = createDeferred<Response>(request.init.signal);
      release = response.resolve;
      enqueueStarted.resolve();
      return await response.promise;
    });
    const harness = await createElevenLabsToolHarness();
    const delivery = harness.deliver('provider-cancelled', 'pending message');
    await enqueueStarted.promise;
    expect(pendingEnqueue).toHaveBeenCalledTimes(1);
    await harness.close();
    await delivery;
    const resultsAtClose = harness.sent.length;
    release(currentPendingEnqueueAck(requestInit));
    await Promise.resolve(); await Promise.resolve();
    expect(harness.sent).toHaveLength(resultsAtClose);
    await harness.deliver('late-start-call', 'must not execute');
    expect(pendingEnqueue).toHaveBeenCalledTimes(1);
    const replacement = await createElevenLabsToolHarness();
    expect(replacement.sent).toEqual([]);
    expect(replacement.connection.state()).toBe('open');
  });
  beforeEach(async ({ task }) => {
    installVoiceSocketBoundary();
    previousAuth = getCurrentAuth();
    resetServerFeaturesClientForTests();
    account = await createVoiceSettingsAccountTestHarness(settingsParse(createBaseState().settings), {
      mode: task.name === coldEncryptedSend ? 'e2ee' : 'plain',
      token: createAccountTokenForTests('account-a', { currentAccount: true }), serverIdentityId: 'srv_voice_tools_a',
      features: createRootLayoutFeaturesResponse({
      capabilities: { serverIdentity: { serverIdentityId: 'srv_voice_tools_a' },
        session: { ...DEFAULT_SESSION_CAPABILITIES, pendingInput: { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V4 } } },
    }) });
    homeA = account.scope.serverId;
    const primary = getServerProfileById(homeA);
    if (!primary) throw new Error('Voice tool Account Home is missing');
    homeUrlA = primary.serverUrl;
    await adoptHomeProfile({ descriptor: { serverUrl: homeUrlA, homeServerIdentityId: 'srv_voice_tools_a', displayName: 'Server A' }, source: 'manual' });
    homeA = getActiveServerSnapshot().serverId;
    const other = await adoptHomeProfile({ descriptor: { serverUrl: 'https://server-b.test', homeServerIdentityId: 'srv_voice_tools_b', displayName: 'Server B' }, source: 'manual' });
    homeB = other.serverIdentityId ?? other.id;
    const otherCredentials = await TokenStorage.setCredentialsForServerUrlWithRollback(
      other.serverUrl, { serverId: other.id }, account.credentials);
    if (!otherCredentials) throw new Error('Second Voice tool Home credentials could not be stored');
    restoreCredentials = () => otherCredentials.rollback();
    setCurrentAuth({ ...authFixture, credentials: account.credentials });
    state = createBaseState();
    storage.setState({ ...state, settings: account.settings });
    state = storage.getState();
    resetSessionListPaneRetentionForTests();
    pendingEnqueue.mockReset();
    pendingEnqueue.mockImplementation(async request => currentPendingEnqueueAck(request.init,
      request.runId ? { recipient: { kind: 'execution_run', runId: request.runId } } : {}));
    daemonRpc.mockReset();
    daemonRpc.mockImplementation(async request => { throw new Error(`Unexpected Voice daemon RPC: ${request.method}`); });
    routerNavigate.mockReset();
    refreshFromActiveServer.mockReset();
    artifactCreateRequests.mockReset();
    sessionDetailReplies.clear();
    sessionDetailReads.length = 0;
    messagePages.clear();
    messageReads.length = 0;
    unreadableMessages.clear();
    useVoiceTargetStore.getState().setPrimaryActionSessionAddress(null);
    useVoiceTargetStore.getState().setVoiceLiveContextSessionAddresses([]);
    const existingHttp = account.request.getMockImplementation();
    if (!existingHttp) throw new Error('Account HTTP boundary is missing');
    accountHttp = existingHttp;
    const reviewInventoryBoundaries = await Promise.all([
      { serverUrl: homeUrlA, serverIdentityId: 'srv_voice_tools_a' },
      { serverUrl: other.serverUrl, serverIdentityId: 'srv_voice_tools_b' },
    ].map(target => createExternalActionAccountHttpBoundary({ ...target, accountId: 'account-a',
      machineId: 'm1', actionId: 'review.engines.list', tokenEpoch: 0, requesterInvocation: 'none',
      execute: () => ({ items: [{ engineId: 'claude', value: 'claude', label: 'Claude', backendId: 'claude',
        enabled: true, capabilities: { structuredNarration: true } }] }),
    })));
    const sendBoundary = await createExternalActionAccountHttpBoundary({
      serverUrl: homeUrlA, serverIdentityId: 'srv_voice_tools_a', accountId: 'account-a',
      machineId: 'm1', actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, tokenEpoch: 0,
      ...(account.encryption ? { encryption: account.encryption } : {}),
      async execute(input, { invocation, requestId, signal }) {
        const send = SessionSendMessageInputSchema.parse(input);
        if (!('message' in send) || typeof send.sessionId !== 'string') throw new Error('Expected a Voice message to one Session');
        const localId = send.localId ?? `action-request:${requestId}`;
        const runId = send.recipient?.kind === 'execution_run' ? send.recipient.runId : null;
        expect(invocation.caller.kind).toBe('host');
        const record = buildProtectedSessionInputTextRecordV1({
          text: send.message,
          admission: buildTrustedHostSessionInputAdmissionV1(invocation.surface, invocation.actionRequestAttributionV1),
        });
        const content = account.encryption
          ? { t: 'encrypted', c: encodeBase64(await sealSessionMessageDataKeyBundle(record, coldEncryptedSendKey), 'base64') }
          : { t: 'plain', v: record };
        // The daemon receiver owns delivery. Observe its exact Session and attribution at Home Pending.
        const receipt = await pendingEnqueue({ serverUrl: homeUrlA, sessionId: send.sessionId, runId, init: {
          method: 'POST', signal, body: JSON.stringify({
            localId, requestedAction: send.requestedAction ?? { v: 1, kind: 'steer_if_active' },
            content,
          }),
        } });
        if (!receipt.ok) {
          const response: unknown = await receipt.json();
          const code = response !== null && typeof response === 'object' ? Reflect.get(response, 'code') : undefined;
          return SessionMessageSendResultV1Schema.parse({ status: 'rejected', code: code ?? 'session_input_invalid' });
        }
        const response: { pending?: { localId?: string } } = await receipt.json();
        return SessionMessageSendResultV1Schema.parse(response.pending?.localId === localId
          ? { status: 'accepted', localId }
          : { status: 'outcomeUnknown', localId, code: 'session_input_pending' });
      },
    });
    const sendSchemaBoundary = await createExternalActionAccountHttpBoundary({
      serverUrl: homeUrlA, serverIdentityId: 'srv_voice_tools_a', accountId: 'account-a', machineId: 'm1',
      actionId: 'action.spec.get', tokenEpoch: 0,
      ...(account.encryption ? { encryption: account.encryption } : {}),
      execute: () => ({ actionSpec: actionSpecToActionDefinitionV1(getActionSpec(SESSION_MESSAGE_SEND_ACTION_ID_V1), {
        surface: 'ui', includeOutputSchema: false,
      }) }),
    });
    account.request.mockImplementation(createCompactSessionListFetchBoundary(async (input, init) => {
      const url = new URL(String(input));
      const pathname = url.pathname;
      if (pathname === '/v2/sessions/read-batch' && init.method === 'POST') return undefined;
      if (pathname === '/health' || pathname === '/v1/auth/ping') return Response.json({});
      const sendReply = await sendBoundary.handle(url, init);
      if (sendReply) return sendReply;
      const sendSchemaReply = await sendSchemaBoundary.handle(url, init);
      if (sendSchemaReply) return sendSchemaReply;
      for (const boundary of reviewInventoryBoundaries) {
        const reply = await boundary.handle(url, init);
        if (reply) return reply;
      }
      if (pathname === '/v2/session-organization') return Response.json(SessionOrganizationSnapshotResponseSchema.parse({
        snapshot: { schemaVersion: SESSION_ORGANIZATION_SNAPSHOT_VERSION, version: 0,
          pins: [], folders: [], folderAssignments: [], tags: [], tagAssignments: [], orderEntries: [], labels: [] },
      }));
      if (pathname === '/v2/sessions' || pathname === '/v2/sessions/active') {
        const serverId = url.origin === homeUrlA ? homeA : homeB;
        // The HTTP census reflects the authored Home fixture, not rows the
        // client replaces while hydrating an earlier page of that census.
        const currentState = state;
        const entries = serverId === homeA && Array.isArray(currentState.sessionListViewData)
          ? currentState.sessionListViewData.map((entry: { type: string; session?: { id: string } }) => ({
            type: entry.type, sessionId: entry.session?.id,
          })) : currentState.sessionListIndexByServerId[serverId] ?? [];
        const records = entries.flatMap((entry: { type: string; sessionId?: string }) => {
          if (entry.type !== 'session' || !entry.sessionId) return [];
          const fixture = currentState.sessionListRowsByServerId[serverId]?.[entry.sessionId]
            ?? (serverId === homeA ? currentState.sessions[entry.sessionId] : undefined);
          if (!fixture) return [];
          return [sessionHttpRecord(entry.sessionId, serverId, fixture)];
        }).sort((left: { updatedAt: number }, right: { updatedAt: number }) => right.updatedAt - left.updatedAt);
        const offset = Number(url.searchParams.get('cursor') ?? 0);
        const limit = Number(url.searchParams.get('limit') ?? records.length);
        const nextOffset = offset + limit;
        return Response.json(createSessionListSourceFixture({ sessions: records.slice(offset, nextOffset),
          hasNext: nextOffset < records.length, nextCursor: nextOffset < records.length ? String(nextOffset) : null }));
      }
      const pending = /^\/v2\/sessions\/([^/]+)(?:\/execution-runs\/([^/]+))?\/pending$/.exec(pathname);
      if (pending) {
        if (init?.method === 'POST') return pendingEnqueue({ serverUrl: new URL(String(input)).origin,
          sessionId: decodeURIComponent(pending[1]), runId: pending[2] ? decodeURIComponent(pending[2]) : null, init });
        return Response.json({ pending: [], discarded: [] });
      }
      const turns = /^\/v1\/sessions\/([^/]+)\/turns$/.exec(pathname);
      if (turns) {
        const id = decodeURIComponent(turns[1]!);
        const session = state.sessions[id];
        return session ? Response.json(SessionTurnsProjectionV1Schema.parse(session.sessionTurns ?? {
          v: 1, sessionId: id, updatedAt: session.updatedAt, turns: [],
        })) : Response.json({ error: 'not_found' }, { status: 404 });
      }
      const messages = /^\/v[12]\/sessions\/([^/]+)\/messages$/.exec(pathname);
      if (messages && (init?.method ?? 'GET') === 'GET') {
        const id = decodeURIComponent(messages[1]);
        messageReads.push(id);
        if (unreadableMessages.has(id)) return Response.json({ error: 'unavailable' }, { status: 503 });
        return Response.json(messagePages.get(id) ?? SessionMessagesPageV1Schema.parse({ messages: [], hasMore: false }));
      }
      const session = /^\/v2\/sessions\/([^/]+)$/.exec(pathname);
      if (session) {
        const id = decodeURIComponent(session[1]);
        sessionDetailReads.push(id);
        const serverId = url.origin === homeUrlA ? homeA : homeB;
        const fixture = sessionDetailReplies.get(id) ?? state.sessionListRowsByServerId[serverId]?.[id]
          ?? state.sessions[id] ?? createSessionFixture({ id, serverId });
        return Response.json({ session: sessionHttpRecord(id, serverId, fixture) });
      }
      if (pathname === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body,
        id => createPlainMachineRowFixture({ id, accountId: 'account-a' }));
      const machine = /^\/v1\/machines\/([^/]+)$/.exec(pathname);
      if (machine) return Response.json({ machine: createPlainMachineRowFixture({
        id: decodeURIComponent(machine[1]), accountId: 'account-a',
      }) });
      if (pathname === ACP_CATALOG_ROWS_ROUTE_V1) {
        return Response.json({ status: 'present', revision: 1,
          content: { t: 'plain', v: { v: 1, definitions: [] } } });
      }
      const machineAccess = /^\/v1\/machines\/([^/]+)\/access$/.exec(pathname);
      if (machineAccess) {
        const custodian = { accountId: 'account-a', displayName: 'Voice Tools Account' };
        return Response.json(MachineAccessGrantsListResponseV1Schema.parse({
          machineId: decodeURIComponent(machineAccess[1]), custodian,
          access: { custodian, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
          canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [],
        }));
      }
      if (pathname === '/v1/artifacts' && init?.method === 'POST') artifactCreateRequests(JSON.parse(String(init.body)));
      if (pathname === '/v2/account/session-follow-voice-inclusions' && init?.method === 'PUT') {
        const request = JSON.parse(String(init.body)) as { sessionIds: string[] };
        return Response.json({ changed: true, sessionIds: request.sessionIds });
      }
      return accountHttp(input, init);
    }, { preferExactSnapshot: true }));
    setRuntimeFetch(account.request);
    // Complete the Account bootstrap before publishing test-owned current rows.
    // Otherwise its legitimate HTTP census can replace them during an assertion.
    const { sync } = await import('@/sync/sync');
    await sync.resumeSync('manual');
    storage.setState({ ...createBaseState(), settings: account.settings });
    // Replacing the bootstrap rows also replaces their answered presence. Admit
    // the fixture inventory through the shared Machine ingress before tool use.
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    await publishMachineInventoryForTest(account.scope, Object.values(storage.getState().machines));
    state = storage.getState();
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    expect(captureActiveServerAccountScopeLifetime()?.scope, JSON.stringify({ selected: getActiveServerSnapshot(),
      applied: getAppliedActiveServerSnapshot(), available: isAppliedActiveServerRuntimeAvailable(),
      profile: storage.getState().profileScope })).toEqual({ serverId: homeA, accountId: 'account-a' });
    const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const features = await getServerFeaturesSnapshot({ serverId: homeA, force: true });
    expect(features, JSON.stringify(features)).toMatchObject({ status: 'ready', features: { capabilities: {
      session: { pendingInput: { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V4 } },
    } } });
    // Assertions below observe the invoked tool, not the Account's joined bootstrap reads.
    daemonRpc.mockClear();
    sessionDetailReads.length = 0;
    messageReads.length = 0;
  });

  afterEach(async () => {
    await standardCleanup();
    const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
    await serverScopedRpcSocketPool.stopAll();
    await restoreCredentials?.();
    restoreCredentials = undefined;
    await account?.dispose();
    const otherProfile = getServerProfileById(homeB);
    if (otherProfile) await removeServerProfile(otherProfile.id);
    const primaryProfile = getServerProfileById(homeA);
    if (primaryProfile) await removeServerProfile(primaryProfile.id);
    setCurrentAuth(previousAuth);
    resetRuntimeFetch();
  });

  it('routes sendSessionMessage through canonical Voice Message admission for the resolved session', async () => {
    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: (explicit) => (explicit ? (explicit as any) : 's1') });

    const result = await tools.sendSessionMessage({ sessionTitle: null, message: 'hi' });

    expect(JSON.parse(result), result).toMatchObject({ ok: true, status: 'accepted' });
    expectVoicePendingInput('s1', 'hi');

  });

  it('carries the stored recipient title to the Local Voice confirmation', async () => {
    const { resolveVoiceToolResultHumanSummary } = await import('@/voice/context/resolveVoiceToolResultHumanSummary');
    const voice = storage.getState().settings.voice;
    account.replaceVoice({ ...voice, privacy: { ...voice.privacy, shareSessionSummary: true } });
    storage.getState().applyServerScopedSessionListRows(homeA, [createSessionListRenderableSessionFixture({
      id: 's2', metadata: { summaryText: 'S2 summary', path: '/tmp/s2' },
    })], { source: 'ordinary', mode: 'append' });
    retainVoiceSessionReferenceCorpus({ addresses: [{ serverId: homeA, sessionId: 's2' }], complete: true });
    const input = { sessionTitle: 's2 summary', message: 'Please run the checks.', reply: 'none' };
    const { execution } = await executeReverseVoiceAction(SESSION_MESSAGE_SEND_ACTION_ID_V1, input, 'voice-title-send');
    expect(execution, JSON.stringify(execution)).toMatchObject({ ok: true, result: { status: 'accepted', title: 'S2 summary' } });
    expectVoicePendingInput('s2', input.message);
    expect(resolveVoiceToolResultHumanSummary({ toolName: 'action_execute',
      toolInput: { actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, input }, toolResult: execution,
      shareSessionSummary: true, shareFilePaths: false, outcomeOnly: true })).toContain('S2 summary');
  });

  it.each(['Local', 'Hosted'] as const)('carries the person’s Voice authority and the stopped Send outcome (%s)', async route => {
    const { createDefaultRealtimeToolBarrier } = await import('./defaultRealtimeToolBarrier');
    const { resolveVoiceToolResultHumanSummary } = await import('@/voice/context/resolveVoiceToolResultHumanSummary');
    const { t } = await import('@/text');
    const previous = account.request.getMockImplementation();
    if (!previous) throw new Error('Voice Home boundary is missing');
    const authorities: string[] = [];
    const held = SessionMessageSendResultV1Schema.parse({ status: 'held', localId: 'stopped-send',
      code: 'session_input_target_unavailable',
      failureCause: projectActionFailureCauseV1({ code: 'held_by_person' }, 'session.message.send', { allowUnknownErrorCode: true }),
    });
    const boundary = await createExternalActionAccountHttpBoundary({
      serverUrl: homeUrlA, serverIdentityId: 'srv_voice_tools_a', accountId: 'account-a', machineId: 'm1',
      actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, tokenEpoch: 0,
      execute: (_input, { invocation }) => {
        authorities.push(invocation.authority);
        return held;
      },
    });
    account.request.mockImplementation(async (request, init) =>
      await boundary.handle(new URL(String(request)), init) ?? previous(request, init));
    if (route === 'Local') {
      const owner = createVoiceRuntimeAttemptBindingOwner();
      const address = { serverId: homeA, sessionId: 's1' };
      bindVoiceRuntimeAttemptBinding({ owner, binding: {
        adapterId: 'happier.voice.local/conversation', controlSessionId: 'voice-refusal-control',
        conversationSessionId: 's1', conversationSessionAddress: address,
        lifetime: 'runtime_attempt', transcriptMode: 'synthetic', targetSessionAddress: address, updatedAt: 1,
      } });
      onTestFinished(() => { unbindVoiceRuntimeAttemptBindingIfOwned({ conversationSessionId: 's1', owner }); });
    }
    const input = { sessionTitle: null, message: 'Pick this back up', localId: 'stopped-send', reply: 'none' };
    const prefs = { shareFilePaths: false, shareSessionSummary: false, sharePermissionRequests: false };
    const barrier = createDefaultRealtimeToolBarrier({ resolveSessionId: () => 's1', currentServerId: homeA,
      submitResults: async () => {}, continueResponse: async () => {} });
    try {
      const run = async (turnOrigin: 'person' | 'synthetic', requestId: string) => {
        if (route === 'Local') {
          const { execution } = await executeReverseVoiceAction(SESSION_MESSAGE_SEND_ACTION_ID_V1, input, requestId, turnOrigin);
          return { errorCode: !execution.ok ? execution.errorCode : undefined,
            summary: resolveVoiceToolResultHumanSummary({ ...prefs, toolName: 'action_execute',
              toolInput: { actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, input }, toolResult: execution }) };
        }
        const { results } = await barrier.run({ responseId: requestId, turnOrigin,
          calls: [{ v: 1, responseId: requestId, callId: requestId, order: 0, toolName: 'sendSessionMessage', arguments: input }] });
        return results[0];
      };
      account.replaceVoice({ ...storage.getState().settings.voice, canApproveRequests: true });
      await run('person', 'voice-person-send');
      expect(authorities).toEqual(['present_user']);
      expect(await run('synthetic', 'voice-self-report')).toMatchObject({ errorCode: 'voice_tool_requires_user_input' });
      expect(authorities).toEqual(['present_user']);
      account.replaceVoice({ ...storage.getState().settings.voice, canApproveRequests: false });
      expect(await run('person', 'voice-switch-off-send')).toMatchObject({ summary: t('errors.sessionHeldByPerson') });
      expect(authorities).toEqual(['present_user', 'account_automation']);
    } finally {
      barrier.dispose();
      account.request.mockImplementation(previous);
    }
  });

  it.each([
    { outcome: 'accepted', sharing: true },
    { outcome: 'accepted', sharing: false },
    { outcome: 'held and refused', sharing: true },
    { outcome: 'held and refused', sharing: false },
  ])('reads the native fanout send result as $outcome with sharing $sharing', async ({ outcome, sharing }) => {
    const { redactVoiceToolResultForProvider } = await import('@/voice/context/redactVoiceToolResult');
    const { readActionReadoutDisposition } = await import('@/voice/context/spokenActionOutcome');
    const { resolveVoiceToolResultHumanSummary } = await import('@/voice/context/resolveVoiceToolResultHumanSummary');
    const { t } = await import('@/text');
    const previous = account.request.getMockImplementation();
    if (!previous) throw new Error('Voice Home boundary is missing');
    const accepted = outcome === 'accepted';
    const refused = { errorCode: 'permission_denied', error: 'permission_denied' };
    const held = { status: 'held', localId: 'fanout-send', code: 'session_input_target_unavailable',
      failureCause: projectActionFailureCauseV1({ code: 'held_by_person' }, SESSION_MESSAGE_SEND_ACTION_ID_V1, { allowUnknownErrorCode: true }) };
    if (!accepted) {
      const boundary = await createExternalActionAccountHttpBoundary({
        serverUrl: homeUrlA, serverIdentityId: 'srv_voice_tools_a', accountId: 'account-a', machineId: 'm1',
        actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, tokenEpoch: 0,
        execute: input => SessionSendMessageInputSchema.parse(input).sessionId === 's1'
          ? SessionMessageSendResultV1Schema.parse(held)
          : refused,
        failure: result => result === refused ? refused : null,
      });
      account.request.mockImplementation(async (request, init) =>
        await boundary.handle(new URL(String(request)), init) ?? previous(request, init));
    }
    const addresses = ['s1', 's2'].map(sessionId => ({ sessionId, serverId: homeA }));
    const args = { sessionId: { selector: 'sessions', addresses }, message: 'Please run the checks.', reply: 'none' };
    const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
    try {
      const delivery = await createFrontDoorActionExecute()(SESSION_MESSAGE_SEND_ACTION_ID_V1, args, {
        surface: 'voice', authority: 'present_user', serverId: homeA, actionRequestId: 'addressed-readout-send',
      });
      const raw: unknown = JSON.parse(serializeVoiceActionExecuteResult(SESSION_MESSAGE_SEND_ACTION_ID_V1, delivery));
      const expected = addresses.map((target, index) => ({ target, result: accepted
        ? { ok: true, result: { status: 'accepted' } }
        : index === 0 ? { ok: true, result: held } : { ok: false, errorCode: refused.errorCode } }));
      expect(raw, JSON.stringify(raw)).toMatchObject({ ok: true, kind: 'fanout', results: expected });
      const result = redactVoiceToolResultForProvider('sendSessionMessage', raw, {
        shareFilePaths: sharing, shareSessionSummary: sharing, shareRecentMessages: sharing,
        sharePermissionRequests: sharing, shareDeviceInventory: sharing,
      });
      const names = sharing ? ['S1 summary', 'S2 summary']
        : [1, 2].map(number => t('voiceSurface.sessionSendBatchRecipient', { number }));
      expect(resolveVoiceToolResultHumanSummary({ toolName: 'sendSessionMessage', toolInput: args, toolResult: result,
        shareSessionSummary: sharing, shareFilePaths: sharing })).toBe(accepted
        ? names.map(title => t('voiceSurface.sessionSendQueued', { title })).join('\n')
        : `${names[0]}: ${t('errors.sessionHeldByPerson')}\n${names[1]}: ${t('session.askRecord.notSent')}. ${t('errors.permissionDenied')}`);
      expect(readActionReadoutDisposition(result)).toBe(accepted ? 'told' : 'end');
      expect(result).toMatchObject({ ok: true, kind: 'fanout', results: expected });
    } finally {
      account.request.mockImplementation(previous);
    }
  });

  it.each(['named', 'generic'] as const)('sends a message only for the person, and otherwise has Voice ask first (%s)', async route => {
    const { createVoiceToolHandlers } = await import('./handlers');
    const { createRealtimeToolBarrierForVoiceHandlers } = await import('./defaultRealtimeToolBarrier');
    const barrier = createRealtimeToolBarrierForVoiceHandlers({
      handlers: createVoiceToolHandlers({ resolveSessionId: () => 's1' }),
      readRedactionPrefs: () => ({ shareFilePaths: false, shareSessionSummary: false, sharePermissionRequests: false }),
      submitResults: async () => {},
      continueResponse: async () => {},
    });
    const run = (turnOrigin: 'person' | 'synthetic' | 'before_person_input', message: string, personTurnSeq?: number) => barrier.run({
      responseId: message,
      turnOrigin,
      personTurnSeq,
      calls: [{ v: 1, responseId: message, callId: message, order: 0,
        toolName: route === 'named' ? 'sendSessionMessage' : 'action_execute',
        arguments: route === 'named' ? { sessionTitle: null, message } : { actionId: 'session.message.send', input: { sessionTitle: null, message } },
      }],
    });
    try {
      const person = await run('person', 'Run the checks');
      expect(person.results[0]).toMatchObject({ status: 'success' });
      expectVoicePendingInput('s1', 'Run the checks');
      pendingEnqueue.mockClear();

      for (const [turnOrigin, message] of [['before_person_input', 'Unexpected startup message'], ['synthetic', 'Are the checks done?']] as const) {
        expect((await run(turnOrigin, message)).results[0]).toMatchObject({ status: 'error', errorCode: 'voice_tool_requires_user_input',
          errorDetails: { nextStep: expect.stringContaining('Shall I') } });
      }
      expect(pendingEnqueue).not.toHaveBeenCalled();
      // The person's yes to that question is their own turn.
      expect((await run('person', 'Yes, ask it')).results[0]).toMatchObject({ status: 'success' });
      expect(pendingEnqueue).toHaveBeenCalledTimes(1);
      // A reply that goes on after a tap still belongs to what they asked.
      expect((await run('synthetic', 'Then run the rest', 2)).results[0]).toMatchObject({ status: 'success' });
    } finally {
      barrier.dispose();
    }
  });

  it.each([
    ['named', false], ['named', true], ['generic', false], ['generic', true],
  ] as const)('continues a realtime send batch only after acceptance (%s, rejected=%s)', async (route, rejected) => {
    if (rejected) pendingEnqueue.mockResolvedValueOnce(Response.json({ code: 'session_input_invalid' }, { status: 422 }));
    const { createRealtimeToolBarrierForVoiceHandlers } = await import('./defaultRealtimeToolBarrier');
    const barrier = createRealtimeToolBarrierForVoiceHandlers({
      handlers: createVoiceToolHandlers({ resolveSessionId: () => 's1' }),
      readRedactionPrefs: () => ({ shareFilePaths: false, shareSessionSummary: false, sharePermissionRequests: false }),
      submitResults: async () => {},
      continueResponse: async () => {},
    });
    try {
      const { results } = await barrier.run({ responseId: 'message-batch', turnOrigin: 'person',
        calls: ['s1', 's2'].map((sessionId, order) => {
          const input = { message: 'Run the checks', sessionTitle: order === 0 ? 'S1 summary' : 'S2 summary' };
          return { v: 1, responseId: 'message-batch', callId: 'send-' + sessionId, order,
            toolName: route === 'named' ? 'sendSessionMessage' : 'action_execute',
            arguments: route === 'named' ? input : { actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, input } };
        }),
      });
      const receipt = rejected ? { status: 'rejected', code: 'session_input_invalid' } : { status: 'accepted' };
      expect(results[0]).toMatchObject({ status: 'success',
        output: route === 'named' ? { ok: true, ...receipt } : { ok: true, result: receipt } });
      expect(pendingEnqueue.mock.calls.map(([request]) => request.sessionId)).toEqual(rejected ? ['s1'] : ['s1', 's2']);
    } finally { barrier.dispose(); }
  });

  it.each(['refused', 'unconfirmed', 'kept waiting at Home'] as const)(
    'handles an addressed Session message that was %s',
    async outcome => {
      const { createRealtimeToolBarrierForVoiceHandlers } = await import('./defaultRealtimeToolBarrier');
      const { createSessionPendingHttpBoundary } = await import('@/dev/testkit/harness/sessionPendingHttpBoundary');
      const { t } = await import('@/text');
      const pending = createSessionPendingHttpBoundary('s1');
      if (outcome === 'refused') {
        pendingEnqueue.mockResolvedValueOnce(Response.json({ error: 'forbidden' }, { status: 403 }));
      } else {
        pendingEnqueue.mockRejectedValueOnce(new Error('Daemon receipt lost'));
        pendingEnqueue.mockImplementation(({ serverUrl, sessionId, init }) => {
          if (outcome === 'unconfirmed') return Promise.reject(new Error('Home receipt lost'));
          const response = pending.handle(new URL(`/v2/sessions/${sessionId}/pending`, serverUrl), init);
          if (!response) throw new Error('Expected the Home Pending enqueue request');
          return Promise.resolve(response);
        });
      }
      const readouts: string[] = [];
      const barrier = createRealtimeToolBarrierForVoiceHandlers({
        handlers: createVoiceToolHandlers({ resolveSessionId: () => 's1' }),
        readRedactionPrefs: () => ({ shareFilePaths: false, shareSessionSummary: false, sharePermissionRequests: false }),
        submitResults: async () => {},
        continueResponse: async (_id, _signal, _origin, _turn, text) => {
          if (text) readouts.push(text);
        },
      });
      try {
        const sessionIds = outcome === 'kept waiting at Home' ? ['s1'] : ['s1', 's2'];
        const { results } = await barrier.run({ responseId: 'addressed-batch', turnOrigin: 'person',
          calls: sessionIds.map((sessionId, order) => ({ v: 1, responseId: 'addressed-batch', callId: 'send-' + sessionId, order,
            toolName: 'action_execute', arguments: { actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, input: {
              sessionTitle: order === 0 ? 'S1 summary' : 'S2 summary', message: 'Run the checks' } } })),
        });
        expect([...new Set(pendingEnqueue.mock.calls.map(([request]) => request.sessionId))]).toEqual(['s1']);
        if (outcome === 'refused') {
          expect(results[0]).toMatchObject({ status: 'success', output: { ok: true, result: { status: 'rejected' } } });
          return;
        }

        const localIds = pendingEnqueue.mock.calls.map(([request]) =>
          PendingLocalIdSchema.parse(JSON.parse(String(request.init.body)).localId));
        const [localId] = localIds;
        expect(localIds).toEqual([localId, localId]);
        if (outcome === 'kept waiting at Home') {
          expect(results[0]).toMatchObject({ status: 'success', output: { ok: true, result: { status: 'accepted', localId } } });
          expect([...pending.enqueued.keys()]).toEqual([localId]);
          expect(readouts.join(' ')).toContain(t('voiceSurface.sessionSendQueued', {}));
        } else {
          expect(results[0]).toMatchObject({ status: 'success',
            output: { ok: true, result: { status: 'outcomeUnknown', localId } } });
          expect(readouts.join(' ')).toContain(t('session.askRecord.unsure'));
        }
      } finally { barrier.dispose(); }
    },
  );

  it('preserves an execution-run recipient through canonical Voice Message admission', async () => {
    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({
      resolveSessionId: () => 's1',
      currentSessionAddress: { serverId: homeA, sessionId: 's1' },
    });

    const result = await tools.sendSessionMessage({
      sessionTitle: null, message: 'Continue this run',
      recipient: { kind: 'execution_run', runId: 'run-1' },
    });

    expect(JSON.parse(result), result).toMatchObject({ ok: true, status: 'accepted' });
    expectVoicePendingInput('s1', 'Continue this run', 'run-1');
  });

  it('does not admit a Voice session message after its invocation was cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1' });

    const result = await (tools.sendSessionMessage as any)({ sessionTitle: null, message: 'hi' }, { signal: controller.signal });

    expect(JSON.parse(result)).toMatchObject({ ok: false, errorCode: 'tool_cancelled' });
    expect(pendingEnqueue).not.toHaveBeenCalled();
  });

  it('routes sendSessionMessage through canonical Voice approval before delivery', async () => {
    state.settings.actionsSettingsV1 = {
      v: 1,
      actions: {
        'session.message.send': {
          approvalRequiredSurfaces: ['voice'],
        },
      },
    };
    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({
      resolveSessionId: () => 's1',
      currentSessionAddress: { serverId: homeA, sessionId: 's1' },
    });

    const result = JSON.parse(await tools.sendSessionMessage(
      { sessionTitle: null, message: 'requires approval' },
      { effectId: 'effect-message-approval' },
    ));

    expect(result, JSON.stringify(result)).toMatchObject({
      ok: true,
      kind: 'approval_request_created',
      artifactId: expect.any(String),
      actionId: 'session.message.send',
    });
    expect(pendingEnqueue).not.toHaveBeenCalled();
  });

  it.each(['named', 'discovered'] as const)('freezes the bound Voice Session as the later-return destination in the existing approval (%s)', async route => {
    const { PUBLIC_ACTION_OUTPUT_SCHEMAS } = await import('@happier-dev/protocol/actions/actionSpecs');
    const { AUTHORITY_CEILING_HEADER_V1 } = await import('@happier-dev/protocol/actions/invocationAuthority');
    const invocations: unknown[] = [];
    // Session approvals return to their captured daemon. The app transports
    // the Artifact identity; the daemon owns replay of its frozen operands.
    const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: homeUrlA, serverIdentityId: 'srv_voice_tools_a',
      accountId: 'account-a', machineId: 'm1', tokenEpoch: 0, actionId: 'approval.request.decide', requesterInvocation: 'none',
      execute: (input, context) => {
        invocations.push({ input, target: context.target, requestId: context.requestId,
          authorityCeiling: context.requestHeaders.get(AUTHORITY_CEILING_HEADER_V1) });
        return PUBLIC_ACTION_OUTPUT_SCHEMAS['approval.request.decide'].parse({ ok: true, status: 'executed' });
      },
    });
    const previousHttp = account.request.getMockImplementation();
    if (!previousHttp) throw new Error('Voice Account HTTP boundary missing');
    account.request.mockImplementation(createSessionReadBatchFetchBoundary(async (url, init) => {
      return await boundary.handle(new URL(String(url)), init) ?? previousHttp(url, init);
    }));
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 'another-visible-session',
      currentSessionAddress: { serverId: homeA, sessionId: 's1' } });
    const callerContext = { effectId: 'voice-return-approval', authority: 'present_user', bypassApprovals: true };
    const input = { message: 'Return the result here.', reply: 'return', localId: 'voice-later-return' };
    const wireResult = JSON.parse(await (route === 'named' ? tools.sendSessionMessage({ ...input, sessionTitle: 'S2 summary' }, callerContext)
      : tools.action_execute({ actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, input: { ...input, sessionTitle: 'S2 summary' } }, callerContext)));
    // Generic execution retains the canonical Action result envelope.
    const result = route === 'named' ? wireResult : { ok: wireResult.ok, ...wireResult.result };
    expect(result).toMatchObject({ ok: true, kind: 'approval_request_created', actionId: 'session.message.send' });
    const request = ApprovalRequestSchema.parse(JSON.parse(account.artifacts.readPlainBody(result.artifactId) ?? 'null'));
    expect(request).toMatchObject({ actionArgs: { sessionId: 's2', reply: 'return', returnToSessionId: 's1',
      localId: 'voice-later-return' }, executionOriginV1: { authority: 'present_user', surface: 'voice' } });
    expect(pendingEnqueue).not.toHaveBeenCalled();
    expect(invocations).toEqual([]);
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    state.settings.voice.canApproveRequests = false;
    expect(await createDefaultActionExecutor().execute('approval.request.decide', {
      artifactId: result.artifactId, decision: 'approve',
    }, { surface: 'voice', serverId: homeA, authority: 'present_user' }))
      .toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(invocations).toEqual([]);
    const decision = await createDefaultActionExecutor().execute('approval.request.decide', {
      artifactId: result.artifactId, decision: 'approve',
    }, { surface: 'ui', serverId: homeA, defaultSessionId: 'different-visible-session', actionRequestId: 'voice-return-approve' });
    expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(invocations).toEqual([{ input: { artifactId: result.artifactId, decision: 'approve',
      serverIdentityId: 'srv_voice_tools_a', originServerId: homeA }, target: { kind: 'machine', machineId: 'm1' },
      requestId: 'voice-return-approve', authorityCeiling: null }]);
    expect(ApprovalRequestSchema.parse(JSON.parse(account.artifacts.readPlainBody(result.artifactId) ?? 'null')))
      .toMatchObject({ actionArgs: request.actionArgs, executionOriginV1: request.executionOriginV1 });
    expect(pendingEnqueue).not.toHaveBeenCalled();
  });

  it.each(['unbound', 'different-home', 'cancelled'] as const)('refuses a %s Voice later-return without input or approval effects', async (scenario) => {
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1',
      ...(scenario === 'unbound' ? {} : { currentSessionAddress: { serverId: homeA, sessionId: 's1' } }) });
    const controller = new AbortController();
    if (scenario === 'cancelled') controller.abort();
    const result = JSON.parse(await tools.sendSessionMessage({ sessionTitle: 'S2 summary', sessionId: 's2', message: 'Return here.', reply: 'return' }, {
      effectId: `voice-return-${scenario}`, signal: controller.signal,
      ...(scenario === 'different-home' ? { serverId: homeB } : {}),
    }));
    expect(result).toMatchObject({ ok: false, errorCode: scenario === 'unbound' ? 'session_not_selected'
      : scenario === 'different-home' ? 'server_target_mismatch' : 'tool_cancelled' });
    if (scenario === 'unbound') {
      const { redactVoiceToolResultForProvider } = await import('@/voice/context/redactVoiceToolResult');
      const projected = redactVoiceToolResultForProvider('sendSessionMessage', result, {
        shareSessionSummary: false, shareFilePaths: false, sharePermissionRequests: false,
      });
      expect(projected).toMatchObject({ details: { explanation: expect.any(String) } });
    }
    expect(account.artifacts.list()).toEqual([]);
    expect(pendingEnqueue).not.toHaveBeenCalled();
  });

  it('refuses a caller-authored Voice return destination instead of treating it as a bound source', async () => {
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1',
      currentSessionAddress: { serverId: homeA, sessionId: 's1' } });
    const result = JSON.parse(await tools.sendSessionMessage({ sessionTitle: 'S2 summary', sessionId: 's2', message: 'Return it elsewhere.',
      reply: 'return', returnToSessionId: 'unrelated-session' }, { effectId: 'voice-forged-return' }));
    expect(result).toMatchObject({ ok: false, errorCode: 'invalid_parameters', details: {
      issues: expect.arrayContaining([expect.objectContaining({ path: ['returnToSessionId'] })]),
    } });
    expect(account.artifacts.list()).toEqual([]);
    expect(pendingEnqueue).not.toHaveBeenCalled();
  });

  it('reports a target update requirement from canonical Voice admission without retaining an unknown outcome', async () => {
    pendingEnqueue.mockResolvedValueOnce(Response.json({ code: 'session_input_target_update_required' }, { status: 409 }));
    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1' });

    const result = await tools.sendSessionMessage({ sessionTitle: null, message: 'hi' });

    expect(JSON.parse(result)).toEqual({
      ok: true,
      status: 'rejected',
      code: 'session_input_target_update_required',
    });
  });

  /** The Session's own Machine starts a Review; its Home admits the request first. */
  async function serveReviewStart(home: Readonly<{ serverUrl: string; serverIdentityId: string }>, runId: string) {
    const received: unknown[] = [];
    const boundary = await createExternalActionAccountHttpBoundary({ ...home, accountId: 'account-a', machineId: 'm1',
      tokenEpoch: 0, actionId: 'review.start',
      execute: (input, { invocation }) => {
        received.push({ input, invocation });
        const { sessionId } = getActionSpec('review.start').inputSchema.parse(input) as { sessionId?: string };
        return { intent: 'review', sessionId, results: [{ ok: true, result: { runId } }] };
      },
    });
    const previous = account.request.getMockImplementation();
    if (!previous) throw new Error('Voice Account HTTP boundary missing');
    account.request.mockImplementation(async (url, init) => await boundary.handle(new URL(String(url)), init) ?? previous(url, init));
    return received;
  }

  it('starts a review on the Machine of the current Session', async () => {
    const received = await serveReviewStart({ serverUrl: homeUrlA, serverIdentityId: 'srv_voice_tools_a' }, 'run-review');
    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: (explicit) => (explicit ? (explicit as any) : 's1'),
      currentSessionAddress: { serverId: homeA, sessionId: 's1' } });
    const inventory = JSON.parse(await tools.listReviewEngines({ sessionId: 's1' }, { serverId: homeA }));
    expect(inventory, JSON.stringify(inventory)).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ engineId: 'claude', enabled: true })]) });
    const result = JSON.parse(await tools.startReview({ reviewers: [{ kind: 'engine', engineId: 'claude' }], instructions: 'Review the current worktree.' }));
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, sessionId: 's1', results: [
      { ok: true, result: { runId: 'run-review' } },
    ] });
    expect(received).toEqual([{
      input: expect.objectContaining({ sessionId: 's1', reviewers: [expect.objectContaining({ engineId: 'claude' })], instructions: 'Review the current worktree.' }),
      invocation: expect.objectContaining({ surface: 'voice', authority: 'present_user', caller: { kind: 'host' } }),
    }]);
  });

  it('reads the descriptor-only current UI snapshot through the attempt-scoped port', async () => {
    const current = await mountCurrentUiContext();
    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({
      resolveSessionId: () => 's1',
      currentUiContext: current.port,
    });

    const snapshot = JSON.parse(await tools.readCurrentUiContext({}));
    expect(snapshot).toEqual(current.reader.readCurrentUiContext());
    expect(snapshot).toMatchObject({ entity: { label: 'PLUGIN_LABEL_SENTINEL' }, commands: [
      { id: expect.any(String), title: 'Open issue #124' },
    ] });
    expect(JSON.stringify(snapshot)).not.toContain('must-remain-local');
    expect(JSON.stringify(snapshot)).not.toContain('acme/widgets');
  });

  it('names the Session the person is looking at in the screen read', async () => {
    const { renderScreen } = await import('@/dev/testkit');
    const { createMountedCurrentUiContextWrapper } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
    const { CurrentRouteLocationProvider } = await import('@/components/appShell/workspace/currentRouteLocation');
    const { useSessionSurfaceActivation } = await import('@/components/sessions/shell/view/useSessionSurfaceActivation');
    const { useCurrentUiContextVoiceToolPort } = await import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort');
    const { createVoiceToolHandlers } = await import('./handlers');
    const Wrapper = await createMountedCurrentUiContextWrapper({ withAppShellActions: true });
    const observed: { port: ReturnType<typeof useCurrentUiContextVoiceToolPort> } = { port: null };
    function ObserveVoice() { observed.port = useCurrentUiContextVoiceToolPort(); return null; }
    function SessionSurface({ sessionId }: { sessionId: string }) {
      useSessionSurfaceActivation({ sessionId, serverId: homeA, surfaceFocused: true, surfaceVisible: true, routeAnchor: false });
      return null;
    }
    function tree(pathname: string, params: Record<string, string>) {
      return React.createElement(CurrentRouteLocationProvider, { value: { pathname, params } },
        React.createElement(Wrapper, null,
          params.id && React.createElement(SessionSurface, { sessionId: params.id, key: params.id }), React.createElement(ObserveVoice)));
    }
    const mounted = await renderScreen(tree('/session/s1', { id: 's1' }));
    const tools = createVoiceToolHandlers({ resolveSessionId: () => null, currentUiContext: observed.port! });

    expect(JSON.parse(await tools.readCurrentUiContext({}))).toMatchObject({ session: { sessionId: 's1' } });
    await mounted.update(tree('/session/s2', { id: 's2' }));
    expect(JSON.parse(await tools.readCurrentUiContext({}))).toMatchObject({ session: { sessionId: 's2' } });
    // The list says which one is open, both as the direct tool and through action_execute; Voice hears exactly that.
    const { redactVoiceToolResultValue } = await import('@/voice/context/redactVoiceToolResult');
    const lists = async () => [JSON.parse(await tools.listSessions!({ limit: 1 })),
      JSON.parse(await tools.action_execute!({ actionId: 'session.list', input: { limit: 1 } })).result]
      .map(result => redactVoiceToolResultValue(result, { shareFilePaths: false, shareSessionSummary: false, sharePermissionRequests: false }));
    const named = await lists();
    for (const list of named) expect(list).toMatchObject({ sessions: expect.any(Array), openSession: { sessionId: 's2' } });
    expect(named[0]).toMatchObject({ serverId: homeA, boundHomeId: homeA });
    // A tool that needs a Session and was given none says which one is open, so Voice can go on.
    const commit = () => tools.action_execute!({ actionId: 'scm.commit.create', input: { message: 'Commit changes', scope: { kind: 'all-pending' } } })
      .then(result => JSON.parse(result));
    expect(await commit()).toMatchObject({ ok: false, errorCode: 'session_not_selected', details: { openSession: { sessionId: 's2' } } });
    const { CURRENT_UI_CONTEXT_READ_ACTION_ID } = await import('@happier-dev/protocol/actions/actionIds');
    storage.getState().applySettingsLocal({ actionsSettingsV1: ActionsSettingsV1Schema.parse({
      v: 1, actions: { [CURRENT_UI_CONTEXT_READ_ACTION_ID]: { enabled: false } },
    }) });
    expect(JSON.parse(await tools.readCurrentUiContext({}))).toMatchObject({ ok: false, errorCode: 'action_disabled' });
    for (const list of await lists()) {
      expect(list).toMatchObject({ sessions: expect.any(Array) });
      expect(list).not.toHaveProperty('openSession');
    }
    const missingSession = await commit();
    expect(missingSession).toMatchObject({ ok: false, errorCode: 'session_not_selected' });
    expect(missingSession).not.toHaveProperty('details.openSession');

    storage.getState().applySettingsLocal({ actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1 }) });
    account.replaceVoice({ ...storage.getState().settings.voice,
      privacy: { ...storage.getState().settings.voice.privacy, currentUiContextMode: 'off' } });
    expect(JSON.stringify(await commit())).not.toContain('s2');
    for (const list of await lists()) expect(list).not.toHaveProperty('openSession');
    account.replaceVoice({ ...storage.getState().settings.voice,
      privacy: { ...storage.getState().settings.voice.privacy, currentUiContextMode: 'on_demand' } });
    await mounted.update(tree('/workflows/new', {}));
    expect(JSON.parse(await tools.readCurrentUiContext({}))).not.toHaveProperty('session');
    expect(await commit()).not.toHaveProperty('details.openSession');
  });

  it('keeps pending Git requests attached to their own Session', async () => {
    const { setVoiceSessionSnapshot, resetVoiceSessionStoreForTests } = await import('@/voice/session/voiceSessionStore');
    setVoiceSessionSnapshot({ adapterId: 'local_conversation', sessionId: 'git-call',
      status: 'connected', mode: 'listening', canStop: true });
    onTestFinished(resetVoiceSessionStoreForTests);
    account.replaceVoice({ ...storage.getState().settings.voice, canApproveRequests: false });
    const { createScmCapabilities, ScmStatusSnapshotResponseSchema } = await import('@happier-dev/protocol/scm');
    daemonRpc.mockImplementation(async ({ method }) => {
      if (method !== RPC_METHODS.SCM_STATUS_SNAPSHOT) throw new Error(`Unexpected Git RPC: ${method}`);
      return ScmStatusSnapshotResponseSchema.parse({ success: true, snapshot: {
        projectKey: 'm1:/repo', fetchedAt: 1,
        repo: { isRepo: true, rootPath: '/repo', backendId: 'git', mode: '.git' },
        capabilities: createScmCapabilities(),
        branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false },
        hasConflicts: false,
        entries: [{ path: 'changed.txt', kind: 'modified', includeStatus: '.', pendingStatus: 'M', hasPendingDelta: true }],
        totals: { includedFiles: 0, pendingFiles: 1, untrackedFiles: 0, includedAdded: 0, includedRemoved: 0,
          pendingAdded: 1, pendingRemoved: 0 },
      } });
    });
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1',
      currentSessionAddress: { serverId: homeA, sessionId: 's1' } });
    const commit = async (sessionId: string, effectId: string) => {
      const result = JSON.parse(await tools.action_execute!({ actionId: 'scm.commit.create',
        input: { sessionId, message: 'Save the changes', scope: { kind: 'all-pending' } },
      }, { effectId, serverId: homeA, turnOrigin: 'person' }));
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: expect.any(String) } });
      return result.result;
    };
    const first = await commit('s1', 'commit-first');
    const second = await commit('s2', 'commit-second');
    expect(second.artifactId).not.toBe(first.artifactId);
    expect(await commit('s1', 'commit-first-again')).toEqual(first);
    expect(artifactCreateRequests).toHaveBeenCalledTimes(2);
  });

  it('does not expose current UI read or command tools when UI context sharing is off', async () => {
    const current = await mountCurrentUiContext();
    account.replaceVoice({ ...storage.getState().settings.voice,
      privacy: { ...storage.getState().settings.voice.privacy, currentUiContextMode: 'off' } });
    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({
      resolveSessionId: () => 's1',
      currentUiContext: current.port,
    });

    expect(tools.readCurrentUiContext).toBeUndefined();
    expect(tools.invokeCurrentUiCommand).toBeUndefined();
  });

  it('withholds current-UI Action specs from generic Voice discovery when sharing is off', async () => {
    const current = await mountCurrentUiContext();
    account.replaceVoice({ ...storage.getState().settings.voice,
      privacy: { ...storage.getState().settings.voice.privacy, currentUiContextMode: 'off' } });
    const { getActionSpec} = await import('@happier-dev/protocol/actions/actionSpecs');
    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({
      resolveSessionId: () => 's1',
      currentUiContext: current.port,
    });
    const searchToolName = getActionSpec('action.spec.search').bindings?.voiceClientToolName;
    if (!searchToolName) throw new Error('Missing action.spec.search Voice binding');

    const result = JSON.parse(await tools[searchToolName]!({ query: '', limit: 100 }));

    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.actionSpecs).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'ui.current_context.read' }),
      expect.objectContaining({ id: 'ui.current_context.command.invoke' }),
    ]));
  });

  it('denies captured current-UI handlers when an active Local Voice attempt turns sharing off', async () => {
    const current = await mountCurrentUiContext();
    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({
      resolveSessionId: () => 's1',
      currentUiContext: current.port,
    });
    const read = tools.readCurrentUiContext;
    const invoke = tools.invokeCurrentUiCommand;
    if (!read || !invoke) throw new Error('Expected current-UI handlers while sharing is enabled');

    account.replaceVoice({ ...storage.getState().settings.voice,
      privacy: { ...storage.getState().settings.voice.privacy, currentUiContextMode: 'off' } });

    await expect(read({})).resolves.toBe(JSON.stringify({
      ok: false,
      errorCode: 'current_ui_context_unavailable',
      errorMessage: 'current_ui_context_unavailable',
    }));
    await expect(invoke({ commandId: current.commandId })).resolves.toBe(JSON.stringify({
      ok: false,
      errorCode: 'current_ui_command_unavailable',
      errorMessage: 'current_ui_command_unavailable',
    }));
    expect(daemonRpc.mock.calls.map(([request]) => request.method)).not.toContain(RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE);
  });

  it.each([
    ['invalid string', 'always'],
    ['invalid non-string', true],
  ])('does not expose current UI tools when the persisted mode is an %s', async (_caseName, currentUiContextMode) => {
    const current = await mountCurrentUiContext();
    // Deliberately corrupt persisted input: the real owner must fail closed.
    state = storage.getState();
    state.settings.voice.privacy.currentUiContextMode = currentUiContextMode;
    const tools = createVoiceToolHandlers({
      resolveSessionId: () => 's1',
      currentUiContext: current.port,
    });

    expect(tools.readCurrentUiContext).toBeUndefined();
    expect(tools.invokeCurrentUiCommand).toBeUndefined();
  });

  it('delegates current UI commands without exposing their private semantic payload', async () => {
    const current = await mountCurrentUiContext();
    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({
      resolveSessionId: () => 's1',
      currentUiContext: current.port,
    });

    const result = await tools.invokeCurrentUiCommand({ commandId: current.commandId });

    expect(JSON.parse(result), result).toEqual({ ok: true, result: { opened: true } });
    expect(current.admittedActions).toEqual([{ target: { kind: 'machine', machineId: 'm1' },
      input: expect.objectContaining({ action: { pluginId: 'acme.triage', localId: 'refresh-issues' },
        input: { repository: 'acme/widgets', privateQuery: 'must-remain-local' } }),
      invocation: expect.objectContaining({ surface: 'voice', authority: 'present_user', caller: { kind: 'host' } }),
    }]);
    expect(result).not.toContain(current.commandId);
    expect(result).not.toContain('must-remain-local');
  });

  it('delegates contributed Actions by identity through the same current UI port', async () => {
    const current = await mountCurrentUiContext({ refreshed: true });
    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({
      resolveSessionId: () => 's1',
      currentUiContext: current.port,
    });

    const result = await tools.invokeAction({
      action: { pluginId: 'acme.triage', localId: 'refresh-issues' },
      input: { repository: 'acme/widgets' },
    });

    expect(current.admittedActions).toEqual([{ target: { kind: 'machine', machineId: 'm1' },
      input: expect.objectContaining({ action: { pluginId: 'acme.triage', localId: 'refresh-issues' },
        input: { repository: 'acme/widgets' } }),
      invocation: expect.objectContaining({ surface: 'voice', authority: 'present_user', caller: { kind: 'host' } }),
    }]);
    expect(JSON.parse(result), result).toEqual({ ok: true, result: { refreshed: true } });
    expect(result).not.toContain('acme/widgets');
  });

  // Actions settings are decided by the executor, so the tool stays listed and the call is refused there.
  it.each([
    { when: 'before the attempt', policy: { disabledSurfaces: ['voice' as const] } },
    { when: 'mid-attempt', policy: { enabled: false } },
  ])('refuses a contributed Action before its effect when action.invoke is turned off $when', async ({ when, policy }) => {
    const current = await mountCurrentUiContext({ refreshed: true });
    const turnOff = () => storage.getState().applySettingsLocal({ actionsSettingsV1: ActionsSettingsV1Schema.parse({
      v: 1,
      actions: { 'action.invoke': policy },
    }) });
    if (when === 'before the attempt') turnOff();
    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({
      resolveSessionId: () => 's1',
      currentUiContext: current.port,
    });
    const invoke = tools.invokeAction;
    if (!invoke) throw new Error('Expected the contributed Action tool');
    if (when === 'mid-attempt') turnOff();

    expect(JSON.parse(await invoke({
      action: { pluginId: 'acme.triage', localId: 'refresh-issues' },
      input: { repository: 'acme/widgets' },
    }))).toMatchObject({ ok: false, errorCode: 'action_disabled' });
    expect(current.admittedActions).toEqual([]);
    expect(daemonRpc.mock.calls.map(([request]) => request.method)).not.toContain(RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE);
  });

  it('denies a captured read-only tool when the Voice feature is disabled mid-attempt', async () => {
    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1' });
    const listSessions = tools.listSessions;
    if (!listSessions) throw new Error('Expected the session list tool while Voice is enabled');

    account.replaceSettings(settingsParse({ ...storage.getState().settings,
      featureToggles: { ...storage.getState().settings.featureToggles, voice: false },
    }));

    await expect(listSessions({ limit: 1 })).resolves.toBe(JSON.stringify({
      ok: false,
      errorCode: 'action_disabled',
      errorMessage: 'action_disabled',
      actionId: 'session.list',
      details: {
        available: false, reason: 'disabled_by_policy', actionId: 'session.list', surface: 'voice',
        availableSurfaces: Object.entries((await import('@happier-dev/protocol/actions/actionSpecs')).getActionSpec('session.list').surfaces)
          .filter(([, enabled]) => enabled).map(([surface]) => surface),
        settingsState: 'enabled',
      },
    }));
  });

  it('starts an execution run through the canonical Voice Action binding', async () => {
    const startArgs = {
      intent: 'voice_agent',
      backendTarget: {
        kind: 'backend',
        backendId: 'codex',
        sourceKind: 'built_in',
      },
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
    };
    const { ExecutionRunStartResponseSchema } = await import('@happier-dev/protocol/execution/runs/responseSchemas');
    const admitted: unknown[] = [];
    const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: homeUrlA,
      serverIdentityId: 'srv_voice_tools_a', accountId: 'account-a', machineId: 'm1', tokenEpoch: 0,
      actionId: 'execution.run.start', execute: (input, context) => {
        admitted.push({ input, target: context.target, invocation: context.invocation });
        return ExecutionRunStartResponseSchema.parse({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' });
      } });
    const previousHttp = account.request.getMockImplementation();
    if (!previousHttp) throw new Error('Voice Account HTTP boundary missing');
    account.request.mockImplementation(async (url, init) =>
      await boundary.handle(new URL(String(url)), init) ?? previousHttp(url, init));

    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1',
      currentSessionAddress: { serverId: homeA, sessionId: 's1' } });

    const result = await tools.startExecutionRun(startArgs);

    expect(JSON.parse(result), result).toMatchObject({ ok: true, runId: 'run_1' });
    expect(admitted).toEqual([{ input: expect.objectContaining({ ...startArgs, sessionId: 's1' }),
      target: { kind: 'machine', machineId: 'm1' },
      invocation: expect.objectContaining({ surface: 'voice', authority: 'present_user', caller: { kind: 'host' } }),
    }]);
    expect(daemonRpc.mock.calls.map(([request]) => request.method)).not.toContain(SESSION_RPC_METHODS.EXECUTION_RUN_START);
  });

  it('can apply an execution run action via sessionExecutionRunAction', async () => {
    daemonRpc.mockResolvedValue({ ok: true, updatedToolResult: { ok: true } });

    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1' });

    const res = await tools.actionExecutionRun({ runId: 'run_1', actionId: 'review.triage', input: { findings: [] } });
    expect(JSON.parse(res), res).toMatchObject({ ok: true });
    expect(daemonRpc).toHaveBeenCalledWith({ serverUrl: homeUrlA, sessionId: 's1',
      method: SESSION_RPC_METHODS.EXECUTION_RUN_ACTION,
      payload: expect.objectContaining({ runId: 'run_1', actionId: 'review.triage' }),
    });
    expect(JSON.parse(res)).toMatchObject({ ok: true });
  });

  it('can list execution runs via sessionExecutionRunList', async () => {
    const { ExecutionRunListResponseSchema } = await import('@happier-dev/protocol/execution/runs/responseSchemas');
    daemonRpc.mockResolvedValue(ExecutionRunListResponseSchema.parse({ runs: [] }));

    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1' });

    const res = await tools.listExecutionRuns({ sessionId: 's1' });
    expect(JSON.parse(res), res).toMatchObject({ runs: [] });
    expect(daemonRpc).toHaveBeenCalledWith({ serverUrl: homeUrlA, sessionId: 's1',
      method: SESSION_RPC_METHODS.EXECUTION_RUN_LIST, payload: {},
    });
    expect(JSON.parse(res)).toMatchObject({ runs: [] });
  });

  it('can get an execution run via sessionExecutionRunGet', async () => {
    const { ExecutionRunGetResponseSchema } = await import('@happier-dev/protocol/execution/runs/responseSchemas');
    daemonRpc.mockResolvedValue(ExecutionRunGetResponseSchema.parse({
      run: {
        runId: 'run_1',
        callId: 'call_1',
        sidechainId: 'call_1',
        intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
        status: 'succeeded',
        startedAtMs: 1,
        finishedAtMs: 2,
        availableActionIds: ['voice_agent.welcome'],
      },
    }));

    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1' });

    const res = await tools.getExecutionRun({ runId: 'run_1' });
    expect(JSON.parse(res), res).toMatchObject({ run: { runId: 'run_1' } });
    expect(daemonRpc).toHaveBeenCalledWith({ serverUrl: homeUrlA, sessionId: 's1',
      method: SESSION_RPC_METHODS.EXECUTION_RUN_GET, payload: { runId: 'run_1', includeStructured: false },
    });
    expect(JSON.parse(res)).toMatchObject({ run: { runId: 'run_1', availableActionIds: ['voice_agent.welcome'] } });
  });

  it('does not expose a detached run send on the Session Voice surface', async () => {
    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1' });
    expect(tools).not.toHaveProperty('sendExecutionRunMessage');
  });

  it('can stop an execution run via sessionExecutionRunStop', async () => {
    daemonRpc.mockResolvedValue({ ok: true });

    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1' });

    const res = await tools.stopExecutionRun({ runId: 'run_1' });
    expect(JSON.parse(res), res).toMatchObject({ ok: true });
    expect(daemonRpc).toHaveBeenCalledWith({ serverUrl: homeUrlA, sessionId: 's1',
      method: SESSION_RPC_METHODS.EXECUTION_RUN_STOP, payload: { runId: 'run_1' },
    });
    expect(JSON.parse(res)).toMatchObject({ ok: true });
  });

  it.each([
    ['s1', 'named', 'codex'], ['', 'named', 'codex'], ['s1', 'discovered', 'codex'], ['', 'discovered', 'codex'],
    ['', 'named', 'configured-default'], ['', 'discovered', 'configured-default'],
    ['', 'named', 'remembered-default'], ['', 'discovered', 'remembered-default'],
    ['', 'named', 'signed-out-default'], ['', 'discovered', 'signed-out-default'],
    ['', 'discovered', 'r135-default'],
    ['', 'realtime', 'codex'], ['s1', 'realtime', 'codex'],
  ] as const)('creates and opens a Session on the configured Voice Machine and admits its Voice follow-up (%s, %s, %s)', async (sourceSessionId, entry, agentChoice) => {
    state.settings.voice.canApproveRequests = false;
    const r135Default = agentChoice === 'r135-default';
    const realtime = entry === 'realtime';
    const configuredDefault = agentChoice === 'configured-default';
    const selectedAgentTarget = configuredDefault
      ? { kind: 'agent' as const, identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: 'qa-c-exact-args' }
      // Session start keeps the Account's Agent; its launch says when the sign-in is missing.
      : agentChoice === 'signed-out-default' ? { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }
      : { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const rememberedDefault = agentChoice === 'remembered-default';
    const signedOutDefault = agentChoice === 'signed-out-default';
    if (r135Default) {
      const { rememberLastUsedBackendSelection } = await import('@/sync/domains/state/newSessionTargetUiState');
      rememberLastUsedBackendSelection(storage.getState().settingsScope, {
        lastUsedBackendTarget: selectedAgentTarget, lastUsedAgent: 'codex',
      });
    }
    if (signedOutDefault) {
      const { rememberLastUsedBackendSelection } = await import('@/sync/domains/state/newSessionTargetUiState');
      rememberLastUsedBackendSelection(storage.getState().settingsScope, { lastUsedBackendTarget: null, lastUsedAgent: 'claude' });
    }
    if (configuredDefault || rememberedDefault) {
      const { AcpBackendDefinitionV1Schema } = await import('@happier-dev/protocol/acp/catalog/settingsV1');
      const definition = AcpBackendDefinitionV1Schema.parse({ id: 'qa-c-exact-args', name: 'qa-c-exact-args', title: 'Configured default',
        launch: { kind: 'command', command: 'review', args: [] }, createdAt: 1, updatedAt: 1 });
      const previous = account.request.getMockImplementation()!;
      account.request.mockImplementation(async (url, init) => new URL(String(url)).pathname === ACP_CATALOG_ROWS_ROUTE_V1
        ? Response.json({ status: 'present', revision: 2, content: { t: 'plain', v: { v: 1, definitions: [definition] } } })
        : previous(url, init));
      const { rememberLastUsedBackendSelection } = await import('@/sync/domains/state/newSessionTargetUiState');
      rememberLastUsedBackendSelection(storage.getState().settingsScope, {
        lastUsedBackendTarget: configuredDefault ? selectedAgentTarget : null, lastUsedAgent: 'codex',
      });
    }
    const { buildLocalVoiceAgentSystemPrompt } = await import('@happier-dev/agents');
    const { decodeVoiceAssistantActions } = await import('@happier-dev/protocol/voice/actions');
    const prompt = buildLocalVoiceAgentSystemPrompt({ sessionId: sourceSessionId });
    const { getAppliedActiveServerSnapshot, publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const incumbentHome = getAppliedActiveServerSnapshot();
    // Restored runtime scopes carry the durable Home identity, not its device alias.
    publishAppliedActiveServerSnapshot({ ...incumbentHome, serverId: 'srv_voice_tools_a' });
    onTestFinished(() => publishAppliedActiveServerSnapshot(incumbentHome));
    const current = storage.getState();
    storage.setState({
      settings: { ...current.settings, voice: { ...current.settings.voice,
        executionMachine: { mode: 'fixed', machineId: 'm1' },
      } },
      sessions: { ...current.sessions, s1: { ...current.sessions.s1,
        metadata: { ...current.sessions.s1.metadata!, machineId: 'm2' },
      } },
    });
    const { resolveVoiceExecutionMachineSelectionFromState } = await import('@/voice/settings/executionMachine');
    if (!r135Default) expect(resolveVoiceExecutionMachineSelectionFromState(storage.getState())).toEqual({ kind: 'resolved', machineId: 'm1' });
    const { resolveVoiceAgentInitialContexts } = await import('@/voice/agent/resolveVoiceAgentInitialContexts');
    const initial = resolveVoiceAgentInitialContexts(sourceSessionId).bootstrapInitialContext;
    const target = initial.match(/<voice_execution_target>\s*([^<]+)\s*<\/voice_execution_target>/)?.[1];
    if (!r135Default) expect(target, 'Voice startup must supply the configured Machine and its Home without discovery').toBeDefined();
    // R135 already captured its target at Start; this regression begins at the tool ingress.
    const executionTarget: unknown = r135Default ? { serverId: 'srv_voice_tools_a', machineId: 'm1' } : JSON.parse(target!);
    expect(executionTarget).toEqual({ serverId: 'srv_voice_tools_a', machineId: 'm1' });
    const spawnInput = {
      ...(!r135Default ? { creationKey: 'manual:voice-v2-contract' } : {}),
      executionTarget,
      directory: signedOutDefault ? { kind: 'managed' } : { kind: 'path', path: r135Default ? '.' : '/tmp/s1' },
      ...(!configuredDefault && !rememberedDefault && !signedOutDefault && !r135Default ? { agentTarget: selectedAgentTarget } : {}),
      initialInput: {
        text: r135Default ? 'Create a file named teal containing the text blue.' : 'Inspect this project.',
      },
    };
    const spawnResult = {
      type: 'success' as const,
      disposition: 'created' as const,
      sessionId: 's_new',
      executionTarget: {
        serverId: homeA,
        machineId: 'm1',
      },
      organizationPlacement: {
        sectionId: null,
        tagIds: [],
      },
      initialInput: {
        ...(realtime ? { status: 'accepted' as const, localId: 'spawned-first-input' }
          : { status: 'notRequested' as const }),
      },
    };
    const { MACHINE_PLAIN_DATA_KEY_MARKER } = await import('@happier-dev/protocol/machines/machineStoredContent');
    storage.getState().applyMachines([{
      ...storage.getState().machines.m1,
      dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
      storageMode: 'plain',
      presenceProtocolVersion: 1,
    }], true);
    const inventory = createReadyMachineAgentInventoryFixture([{ agentId: 'claude', title: 'Claude' }, { agentId: 'codex', title: 'Codex' },
      // The installed host of configured Agents declares what those can do.
      ...(configuredDefault ? [{ agentId: 'custom-acp', title: 'Custom ACP' }] : [])]);
    if (signedOutDefault) {
      // RUN111 starts at Home without a mounted inventory presenter. Supply
      // Machine-owned facts only at the RPC boundary, never a populated store.
      const claude = inventory.capabilities.results['cli.claude']!.data;
      inventory.capabilities.results['cli.claude']!.data = { ...claude,
        signIn: { ...claude.signIn, status: 'signedOut' }, isLoggedIn: false,
        authStatus: { state: 'logged_out', checkedAt: 1 } };
    }
    let spawnSettlement: unknown = spawnResult;
    const { buildConfiguredAcpAgentSelectionV1 } = await import('@happier-dev/protocol/agents/executionTargetV1');
    const { MachinesAgentsListOutputSchema } = await import('@happier-dev/protocol/capabilities/machineAgentInventory');
    const { isLoggedIn: _isLoggedIn, authStatus: _authStatus, ...configuredFacts } = inventory.capabilities.results['cli.codex']!.data;
    const configuredInventory = MachinesAgentsListOutputSchema.parse({ items: configuredDefault || rememberedDefault ? [{
      ...configuredFacts,
      agentId: buildConfiguredAcpAgentSelectionV1('qa-c-exact-args').agentId,
      definitionId: 'qa-c-exact-args', title: 'Configured default', managed: true,
      fit: { kind: 'can_run', via: 'npm' },
    }] : [] });
    daemonRpc.mockImplementation(async request => {
      if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
        return { protocolVersion: 1, projection: inventory.projection };
      }
      if (request.method === RPC_METHODS.CAPABILITIES_DETECT) return { ...inventory.capabilities, results: {
        ...inventory.capabilities.results,
        'tool.acpAgentInventory': { ok: true, checkedAt: 1, data: configuredInventory },
      } };
      if (request.method === RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST) return { jobs: [] };
      if (request.method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) {
        return createExistingSessionDirectoryPreflightResult(request.payload);
      }
      if (request.method === RPC_METHODS.SESSION_SPAWN_NEW) {
        if (realtime && spawnSettlement === spawnResult) {
          const occurredAt = Date.now();
          storage.getState().applySessions([createSessionFixture({
            ...storage.getState().sessions.s1, id: spawnResult.sessionId,
            latestTurnStatus: 'failed', latestTurnStatusObservedAt: occurredAt,
            lastRuntimeIssue: { v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit',
              source: 'usage_limit', occurredAt },
          })]);
        }
        return spawnSettlement;
      }
      throw new Error(`Unexpected Voice spawn daemon RPC: ${request.method}`);
    });
    // Each scenario installs a new daemon boundary; invalidate the preceding
    // scenario's cached Machine facts through the normal producer notification.
    const { publishMachineContributionRegistryProjectionInvalidation } = await import('@/sync/ops/machineContributionRegistryProjectionRevision');
    publishMachineContributionRegistryProjectionInvalidation({ serverId: homeA, machineId: 'm1' }, 'authority');

    // Voice forwards creation through the Home's requester carrier. Keep its
    // issuer/crypto path real and answer the receiving Machine at the existing
    // daemon network boundary.
    const { SessionSpawnNewActionResultV1Schema } = await import('@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1');
    const creationBoundary = await createExternalActionAccountHttpBoundary({
      serverUrl: homeUrlA, serverIdentityId: 'srv_voice_tools_a', accountId: 'account-a', machineId: 'm1',
      tokenEpoch: 0, actionId: 'session.spawn_new',
      execute: async input => SessionSpawnNewActionResultV1Schema.parse(await daemonRpc({
        serverUrl: homeUrlA, sessionId: 'm1', method: RPC_METHODS.SESSION_SPAWN_NEW, payload: input,
      })),
    });
    const beforeCreationHttp = account.request.getMockImplementation();
    if (!beforeCreationHttp) throw new Error('Voice Account HTTP boundary missing');
    account.request.mockImplementation(async (url, init) =>
      await creationBoundary.handle(new URL(String(url)), init) ?? beforeCreationHttp(url, init));

    const { createVoiceToolHandlers } = await import('./handlers');
    const onSetupRequired = vi.fn();
    const tools = createVoiceToolHandlers({ currentServerId: homeA, onSetupRequired,
      currentSessionAddress: sourceSessionId ? { serverId: homeA, sessionId: sourceSessionId } : null,
      resolveSessionId: () => sourceSessionId || null });
    if (r135Default) {
      const { setVoiceSessionSnapshot, resetVoiceSessionStoreForTests } = await import('@/voice/session/voiceSessionStore');
      setVoiceSessionSnapshot({ adapterId: 'happier.voice.elevenlabs/realtime-elevenlabs', sessionId: '__voice_agent__',
        status: 'connected', mode: 'listening', canStop: true });
      onTestFinished(resetVoiceSessionStoreForTests);
    }

    const { getActionSpec} = await import('@happier-dev/protocol/actions/actionSpecs');
    const parsedSpawnInput = getActionSpec('session.spawn_new').inputSchema.safeParse(spawnInput);
    expect(parsedSpawnInput.success, JSON.stringify(parsedSpawnInput)).toBe(true);
    if (configuredDefault) {
      // RUN100: the catalog supplied the right default; the model nested its
      // definition inside identity. Never silently repair an explicit operand.
      const invalid = JSON.parse(await tools.spawnSession({ ...spawnInput, agentTarget: { kind: 'agent',
        identity: { ...selectedAgentTarget.identity, definitionId: 'qa-c-exact-args' } } }));
      expect(invalid).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
      expect(daemonRpc).not.toHaveBeenCalledWith(expect.objectContaining({ method: RPC_METHODS.SESSION_SPAWN_NEW }));
    }
    // Structured transport still validates Action fields before any spawn.
    const malformed = decodeVoiceAssistantActions([
      { t: 'spawnSession', args: { ...spawnInput, directory: { kind: 'path', path: 42 } } },
    ], 'Creating the Session now.');
    expect(malformed.actions).toEqual([]);
    expect(daemonRpc).not.toHaveBeenCalledWith(expect.objectContaining({ method: RPC_METHODS.SESSION_SPAWN_NEW }));
    expect(storage.getState().sessions.s_new).toBeUndefined();
    expect(routerNavigate).not.toHaveBeenCalled();
    // Discovery's Voice binding selects the builtin dispatcher; invokeAction
    // addresses contributed plugin Actions and cannot create this builtin.
    const spawnTool = getActionSpec('session.spawn_new').bindings!.voiceClientToolName!;
    if (configuredDefault) {
      // RUN103: no Agent was named, and the native Agent refused creation
      // without calling anything. Publish the executable default-capable entry
      // in its startup catalog, then exercise that same entry below.
      expect(prompt, 'Voice must list creation before a default-Agent request').toContain(`- ${spawnTool}:`);
    }
    // The compact prompt indexes tools; the canonical Action owns full examples.
    const discoveredSpec = JSON.parse(await tools.getActionSpec({ id: 'session.spawn_new' }));
    expect(discoveredSpec.ok, JSON.stringify(discoveredSpec)).toBe(true);
    const published = discoveredSpec.actionSpec.examples?.voice?.argsExample;
    expect(published).toBeTruthy();
    const publishedTurn = decodeVoiceAssistantActions([{ t: spawnTool, args: JSON.parse(published!) }]);
    expect(publishedTurn.actions, 'Creation needs executable function arguments in the offered catalog').toHaveLength(1);
    const example = publishedTurn.actions[0]!;
    if (!example.args || typeof example.args !== 'object' || Array.isArray(example.args)) throw new Error('Expected published Action arguments');
    expect(example.t).toBe(spawnTool);
    expect(example.args).not.toHaveProperty('agentTarget');
    const action = { t: example.t, args: { ...example.args, ...spawnInput } };
    const carrierId = 'realtime-voice-carrier';
    const owner = createVoiceRuntimeAttemptBindingOwner();
    const adapterId = 'test.voice.provider/conversation';
    const controlSessionId = 'realtime-spawn-journey';
    const bindTarget = (targetSessionId: string | null) => bindVoiceRuntimeAttemptBinding({ owner, binding: {
      adapterId, controlSessionId, conversationSessionId: carrierId,
      conversationSessionAddress: { serverId: homeA, sessionId: carrierId }, lifetime: 'runtime_attempt', transcriptMode: 'synthetic',
      targetSessionAddress: targetSessionId ? { serverId: homeA, sessionId: targetSessionId } : null,
      updatedAt: Date.now(),
    } });
    const { createBundledConversationRuntimeHostLease } = await import('@/voice/registry/bundledConversationRuntimeHost');
    const saidByApp: string[] = [];
    const playHostText = async ({ text }: Readonly<{ text: string }>) => {
      saidByApp.push(text);
      return { status: 'completed' as const };
    };
    const barrier = realtime ? (() => {
      bindTarget(sourceSessionId || null);
      const lease = createBundledConversationRuntimeHostLease();
      const result = lease.host.createToolBarrier({ adapterId, controlSessionId, resolveSessionId: () => carrierId, playHostText,
        submitResults: async () => {}, continueResponse: async () => {} });
      onTestFinished(() => { result.dispose(); lease.revoke();
        unbindVoiceRuntimeAttemptBindingIfOwned({ conversationSessionId: carrierId, owner }); });
      return result;
    })() : null;
    const invokeRealtime = async (effectId: string, toolName: string, input: unknown) => {
      if (!barrier) throw new Error('Missing realtime tool barrier');
      const batch = await barrier.run({ responseId: effectId, turnOrigin: 'person', calls: [{ v: 1, responseId: effectId,
        callId: effectId, order: 0, toolName, arguments: input as import('@happier-dev/protocol/voice/realtime/events').VoiceRealtimeJsonValue }] });
      const result = batch.results[0];
      expect(result?.output, JSON.stringify(batch)).toBeDefined();
      return JSON.stringify(result!.output);
    };
    const invokeCreate = (effectId: string, input: unknown = realtime && !sourceSessionId ? spawnInput : action.args) => (realtime
      ? invokeRealtime(effectId, sourceSessionId ? 'action_execute' : action.t,
        sourceSessionId ? { actionId: 'session.spawn_new', input } : input)
      : entry === 'discovered'
      ? tools.action_execute!({ actionId: 'session.spawn_new', input }, { serverId: homeA, effectId })
      : tools[action.t]!(input, { serverId: homeA, effectId }));
    // A receiving host may accept work before it has a committed child. That
    // receipt cannot navigate to a guessed child or to the source Session.
    spawnSettlement = { type: 'pending', retryWithSameCreationKey: true, outcome: 'unknown' };
    const pending = JSON.parse(await invokeCreate('voice-spawn-pending'));
    const generic = entry === 'discovered' || (realtime && Boolean(sourceSessionId));
    expect(generic ? pending.result : pending, JSON.stringify({ pending,
      daemonMethods: daemonRpc.mock.calls.map(([request]) => request.method),
      homePaths: account.request.mock.calls.map(([url]) => new URL(String(url)).pathname),
    })).toMatchObject({ type: 'pending' });
    expect(routerNavigate).not.toHaveBeenCalled();
    spawnSettlement = spawnResult;
    const creation = JSON.parse(await invokeCreate('voice-spawn-effect'));
    const response = generic ? { ok: creation.ok, ...creation.result } : creation;

    expect(response, JSON.stringify(response)).toEqual({ ok: true, ...spawnResult,
      ...(realtime ? { session: { id: spawnResult.sessionId, latestTurnStatus: 'failed',
        lastRuntimeIssue: { code: 'usage_limit' } } } : {}),
    });
    await vi.waitFor(() => {
      expect(routerNavigate).toHaveBeenCalledWith(`/session/${response.sessionId}?serverId=${homeA}`, expect.any(Object));
    });
    expect(useVoiceTargetStore.getState().primaryActionSessionAddress).toEqual({
      serverId: homeA, sessionId: response.sessionId,
    });
    expect(daemonRpc).toHaveBeenCalledWith(expect.objectContaining({
      serverUrl: homeUrlA, sessionId: 'm1', method: RPC_METHODS.SESSION_SPAWN_NEW,
      // The member's work settings travel with the first message, as from the composer.
      payload: expect.objectContaining({ ...spawnInput, initialInput: expect.objectContaining(spawnInput.initialInput),
        agentTarget: selectedAgentTarget, executionTarget: { serverId: homeA, machineId: 'm1' } }),
    }));

    // The new Session arrives through the ordinary server projection. Global
    // Voice has no bound coding Session; its explicit follow-up still owns a Home.
    const child = createSessionFixture({ ...storage.getState().sessions.s1, id: response.sessionId,
      metadata: { ...storage.getState().sessions.s1.metadata!, machineId: 'm1' } });
    storage.getState().applySessions([child]);
    sessionDetailReplies.set(child.id, child);
    // Publish the created row in the Home HTTP census fixture as well as the
    // client projection; the mounted list owns its own query membership.
    state.sessions[child.id] = child;
    state.sessionListIndexByServerId[homeA].push({
      type: 'session', sessionId: child.id, serverId: homeA, serverName: 'Server A',
    });
    const listed = JSON.parse(await tools.listSessions({ limit: 20 }));
    expect(listed.sessions, JSON.stringify(listed)).toEqual(expect.arrayContaining([
      expect.objectContaining({ sessionId: response.sessionId }),
    ]));
    const { actionSpecToActionDefinitionV1 } = await import('@happier-dev/protocol/actions/actionCatalog');
    const delivered: unknown[] = [];
    let inputAllowed = true;
    const boundaries = await Promise.all((['action.spec.get', 'session.message.send'] as const).map(actionId =>
      createExternalActionAccountHttpBoundary({ serverUrl: homeUrlA, serverIdentityId: 'srv_voice_tools_a',
        accountId: 'account-a', machineId: 'm1', tokenEpoch: 0, actionId,
        execute: (input, context) => {
          if (actionId === 'action.spec.get') return { actionSpec: actionSpecToActionDefinitionV1(getActionSpec('session.message.send'), {
            surface: 'ui', includeOutputSchema: true,
          }) };
          if (!inputAllowed) return { status: 'rejected', code: 'session_input_unauthorized' };
          delivered.push({ input, invocation: context.invocation });
          return { status: 'replied', localId: 'voice-maple-followup', outcome: { kind: 'answer', text: 'MAPLE READY',
            messageRef: { kind: 'session', session: { serverId: homeA, sessionId: child.id }, messageId: 'maple-answer' } } };
        },
      })));
    const previousHttp = account.request.getMockImplementation();
    if (!previousHttp) throw new Error('Voice Account HTTP boundary missing');
    account.request.mockImplementation(createSessionReadBatchFetchBoundary(async (url, init) => {
      for (const boundary of boundaries) {
        const parsedUrl = new URL(String(url));
        const machine = { ...boundary.machine, operationProtocolCapabilitiesRevision: 1,
          operationProtocolCapabilities: { sessionMessageReply: { protocolVersions: [1] } } };
        if (parsedUrl.pathname === '/v1/machines') return Response.json([machine]);
        if (parsedUrl.pathname === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body,
          id => id === machine.id ? machine : null);
        const reply = await boundary.handle(parsedUrl, init);
        if (reply) return reply;
      }
      return previousHttp(url, init);
    }));
    const followupTools = createVoiceToolHandlers({ currentServerId: homeA,
      currentSessionAddress: { serverId: homeA, sessionId: child.id }, playHostText,
      resolveSessionId: () => child.id });
    if (realtime) bindTarget(child.id);
    saidByApp.length = 0;
    const followup = decodeVoiceAssistantActions([{
      t: 'sendSessionMessage', args: { sessionTitle: null, message: 'Reply MAPLE READY.', reply: 'wait' },
    }]).actions[0]!;
    const reply = JSON.parse(await (realtime ? invokeRealtime('voice-maple-followup', followup.t, followup.args)
      : followupTools[followup.t]!(followup.args, { effectId: 'voice-maple-followup' })));
    expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true, status: 'replied', outcome: { text: 'MAPLE READY' } });
    expect(delivered).toEqual([{ input: expect.objectContaining({ sessionId: child.id, message: 'Reply MAPLE READY.', reply: 'wait' }),
      invocation: expect.objectContaining({ authority: 'account_automation', surface: 'voice', caller: { kind: 'host' } }) }]);
    expect(saidByApp).toEqual([(await import('@/text')).t('voiceSurface.sessionReplyAwaited',
      reply.title ? { title: reply.title } : {})]);
    inputAllowed = false;
    const refused = JSON.parse(await (realtime ? invokeRealtime('voice-maple-refused', followup.t, followup.args)
      : followupTools[followup.t]!(followup.args, { effectId: 'voice-maple-refused' })));
    expect(refused).toMatchObject({ ok: true, status: 'rejected', code: 'session_input_unauthorized' });
    expect(delivered).toHaveLength(1);
    if (signedOutDefault) {
      const { resolveServerCredentialAccountScope, captureServerCredentialAccountScopeLifetime } = await import('@/sync/domains/scope/serverCredentialAccountScope');
      const { refreshMachineAgents, readMachineAgentsForScope } = await import('@/agents/machineAgents/useMachineAgents');
      const scope = await resolveServerCredentialAccountScope(homeA);
      if (scope.kind !== 'bound') throw new Error('Expected Account scope');
      const lifetime = captureServerCredentialAccountScopeLifetime(scope);
      const refreshSignInFacts = async (signedIn: boolean) => {
        for (const result of Object.values(inventory.capabilities.results)) {
          result.data = { ...result.data, signIn: { ...result.data.signIn, status: signedIn ? 'signedIn' : 'signedOut' },
            isLoggedIn: signedIn, authStatus: { state: signedIn ? 'logged_in' : 'logged_out', checkedAt: Date.now() } };
        }
        await refreshMachineAgents({ serverId: lifetime.scope.serverId, machineId: 'm1', accountLifetime: lifetime, force: true });
      };
      const { SessionSpawnNewResultV1Schema } = await import('@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1');
      spawnSettlement = SessionSpawnNewResultV1Schema.parse({ type: 'error', code: 'spawn_failed', retryable: false,
        launchError: { kind: 'launch_error', code: 'agent_startup_failed', message: 'Agent startup failed',
          failureCause: { phase: 'client_start', failureReason: 'unclassified_provider_error',
            providerErrorMessage: 'Claude is signed out on the selected machine' } } });
      const claudeTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
      const startupFailure = spawnSettlement;
      // An explicit choice remains explicit. Its typed refusal must update the
      // same admitted Account/Machine inventory read by lists and Settings.
      await refreshSignInFacts(true);
      const readAgent = (agentId: string) => readMachineAgentsForScope(lifetime, 'm1').agents.find(agent => agent.agentId === agentId);
      expect(readAgent('claude')).toMatchObject({ state: 'ready', stale: false });
      const claudeFacts = inventory.capabilities.results['cli.claude']!.data;
      inventory.capabilities.results['cli.claude']!.data = { ...claudeFacts,
        signIn: { ...claudeFacts.signIn, status: 'signedOut' }, isLoggedIn: false,
        authStatus: { state: 'logged_out', checkedAt: Date.now() } };
      spawnSettlement = SessionSpawnNewResultV1Schema.parse({ type: 'error', code: 'agent_signed_out', retryable: false, agentId: 'claude' });
      const explicitFailure = JSON.parse(await invokeCreate('voice-explicit-signed-out', {
        ...spawnInput, agentTarget: claudeTarget, creationKey: 'manual:voice-explicit-signed-out',
      }));
      expect(explicitFailure).toMatchObject({ ok: false, errorCode: 'agent_signed_out', details: spawnSettlement,
        agentTarget: claudeTarget, errorMessage: expect.stringContaining('claude') });
      if (entry === 'discovered') {
        const { projectVoiceActionExecutionResult } = await import('./voiceActionResult');
        const { UiActionDispatchResultV1Schema } = await import('@happier-dev/protocol/actions/clientDispatchV1');
        expect(UiActionDispatchResultV1Schema.parse({ v: 1,
          execution: projectVoiceActionExecutionResult('session.spawn_new', explicitFailure) }).execution)
          .toMatchObject({ ok: false, errorCode: 'agent_signed_out', details: spawnSettlement });
        expect(UiActionDispatchResultV1Schema.safeParse({ v: 1,
          execution: projectVoiceActionExecutionResult('session.spawn_new', { ...explicitFailure, unexpected: true }) }).success)
          .toBe(false);
        const refused = await executeReverseVoiceAction('session.spawn_new', { ...spawnInput, agentTarget: claudeTarget,
          creationKey: 'manual:reverse-signed-out' }, 'reverse-signed-out');
        expect(refused, JSON.stringify(refused)).toMatchObject({ v: 1, execution: {
          ok: false, errorCode: 'agent_signed_out', details: spawnSettlement,
        } });
      }
      expect(explicitFailure).not.toHaveProperty('alternativeAgent');
      expect(readAgent('claude')).toMatchObject({ state: 'needsSignIn', stale: false, signIn: { native: { status: 'signedOut' } } });
      expect(readAgent('codex')).toMatchObject({ state: 'ready', stale: false });
      // With no ready Agent the Account's own default is still the one tried: its Machine names why it refused.
      await refreshSignInFacts(false);
      daemonRpc.mockClear();
      const unavailable = JSON.parse(await invokeCreate('voice-none-ready', { ...spawnInput, creationKey: 'manual:voice-none-ready' }));
      expect(unavailable).toMatchObject({ ok: false, errorCode: 'agent_signed_out', details: spawnSettlement,
        agentTarget: claudeTarget });
      expect(onSetupRequired).not.toHaveBeenCalled();
      expect(unavailable).not.toHaveProperty('alternativeAgent');
      // A failure after selecting the ready default may offer another ready Agent.
      await refreshSignInFacts(true);
      spawnSettlement = startupFailure;
      const failed = JSON.parse(await invokeCreate('voice-signed-out-failure', { ...spawnInput, creationKey: 'manual:voice-signed-out' }));
      expect(failed).toMatchObject({ agentTarget: claudeTarget,
        alternativeAgent: { label: 'Codex', agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
        errorMessage: expect.stringContaining('Codex') });
      // Retained facts do not promise runnable alternatives after presence loss.
      storage.getState().applyMachineActivityUpdates([{ id: 'm1', active: false, activeAt: Date.now() }], { sourceServerId: homeA });
      const stale = JSON.parse(await invokeCreate('voice-signed-out-stale', { ...spawnInput, creationKey: 'manual:voice-signed-out-stale' }));
      expect(stale).not.toHaveProperty('alternativeAgent');
    }
    if (rememberedDefault) {
      // A daemon startup refusal must retain its cause and name the selected Agent.
      const { SessionSpawnNewResultV1Schema } = await import('@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1');
      spawnSettlement = SessionSpawnNewResultV1Schema.parse({ type: 'error', code: 'spawn_failed', retryable: false,
        launchError: { kind: 'launch_error', code: 'agent_startup_failed', message: 'Agent startup failed',
          failureCause: { phase: 'client_start', failureReason: 'unclassified_provider_error',
            providerErrorMessage: 'Cannot call write after a stream was destroyed' } } });
      const failed = JSON.parse(await invokeCreate('voice-spawn-startup-failed', {
        ...spawnInput, creationKey: 'manual:voice-startup-failure',
      }));
      expect(failed).toMatchObject({ ok: false, errorCode: 'spawn_failed', details: spawnSettlement,
        failureCause: { phase: 'session.launch.client_start', errorCode: 'agent_startup_failed' },
        agentTarget: selectedAgentTarget,
        errorMessage: expect.stringContaining('codex') });
      expect(failed.errorMessage).toContain('Cannot call write after a stream was destroyed');
    }
  });

  it('rejects retired flat spawnSession arguments before dispatching', async () => {
    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1' });

    const response = JSON.parse(await tools.spawnSession({ tag: 't1' }));

    expect(response).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(daemonRpc).not.toHaveBeenCalled();
  });

  it('lists recent paths without exposing raw paths', async () => {
    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1' });

    const res = await tools.listRecentPaths({ limit: 10 });
    const parsed = JSON.parse(res);
    expect(parsed, res).toMatchObject({ ok: true });
    expect(Array.isArray(parsed.items)).toBe(true);
    expect(parsed.items.length).toBeGreaterThan(0);
    expect(parsed.items.every((item: any) => typeof item.label === 'string')).toBe(true);
    expect(parsed.items.every((item: any) => !String(item.label ?? '').includes('/tmp/'))).toBe(true);
    expect(parsed.items.every((item: any) => !String(item.label ?? '').includes('/Users/alice/'))).toBe(true);
  });

  it('disambiguates duplicate path labels with human-readable path tails', async () => {
    state.authoringMemory.recentMachinePaths = [
      { machineId: 'm1', path: '/Users/leeroy/workspaces/apps/leeroy' },
      { machineId: 'm1', path: '/Users/leeroy/workspaces/docs/leeroy' },
    ];
    storage.setState({ sessions: {
      ...storage.getState().sessions,
      s3: createSessionFixture({
        id: 's3',
        serverId: homeA,
        active: true,
        presence: 'online',
        updatedAt: 3000,
        metadata: { path: '/Users/leeroy/workspaces/apps/leeroy', machineId: 'm1', host: 'a-host', summary: { text: 'Apps session', updatedAt: 3000 } },
      }),
      s4: createSessionFixture({
        id: 's4',
        serverId: homeA,
        active: true,
        presence: 'online',
        updatedAt: 4000,
        metadata: { path: '/Users/leeroy/workspaces/docs/leeroy', machineId: 'm1', host: 'a-host', summary: { text: 'Docs session', updatedAt: 4000 } },
      }),
    } });

    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1' });

    const res = await tools.listRecentPaths({ limit: 10 });
    const parsed = JSON.parse(res);

    expect(parsed).toMatchObject({ ok: true });
    expect(parsed.items.map((item: any) => item.label)).toEqual(
      expect.arrayContaining([
        'apps/leeroy — a-host',
        'docs/leeroy — a-host',
      ]),
    );
  });

  it('lists only the requested machine paths when another machine shares the same collapsed label', async () => {
    state.settings.voice.privacy.shareDeviceInventory = true;
    state.authoringMemory.recentMachinePaths = [
      { machineId: 'm1', path: '/Users/leeroy' },
      { machineId: 'm1_alias', path: '/Users/leeroy' },
    ];
    storage.setState({ machines: {
      ...storage.getState().machines,
      m1_alias: createMachineFixture({ id: 'm1_alias', metadata: { ...createMachineFixture().metadata!, host: 'a-host' } }),
    }, sessions: {
      ...storage.getState().sessions,
      s5: createSessionFixture({
        id: 's5',
        serverId: homeA,
        active: true,
        presence: 'online',
        updatedAt: 5000,
        metadata: { path: '/Users/leeroy', machineId: 'm1_alias', host: 'a-host', summary: { text: 'Alias workspace session', updatedAt: 5000 } },
      }),
    } });

    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1' });

    const res = await tools.listRecentPaths({ limit: 10, machineId: 'm1' });
    const parsed = JSON.parse(res);

    expect(parsed).toMatchObject({ ok: true });
    expect(parsed.items.some((item: any) => item.label === 'leeroy — a-host')).toBe(true);
    expect(parsed.items.every((item: any) => item.machineId === undefined)).toBe(true);
    expect(parsed.items.every((item: any) => !String(item.label ?? '').includes('m1_alias'))).toBe(true);
  });

  it('can list machines and servers for voice discovery', async () => {
    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1' });

    const machinesRaw = await tools.listMachines({ limit: 10 });
    const machines = JSON.parse(machinesRaw);
    expect(machines).toMatchObject({ ok: true });
    expect(Array.isArray(machines.items)).toBe(true);
    expect(machines.items.map((m: any) => m.machineId)).toContain('m1');

    const serversRaw = await tools.listServers({ limit: 10 });
    const servers = JSON.parse(serversRaw);
    expect(servers).toMatchObject({ ok: true });
    expect(Array.isArray(servers.items)).toBe(true);
    expect(servers.items.map((s: any) => s.serverId)).toContain(homeA);
  });

  it('fails closed for inventory tools when shareDeviceInventory is disabled', async () => {
    state.settings.voice.privacy = { ...state.settings.voice.privacy, shareDeviceInventory: false };

    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1' });

    const machinesRaw = await tools.listMachines({ limit: 10 });
    expect(JSON.parse(machinesRaw)).toMatchObject({ ok: false, errorCode: 'action_disabled' });

    const pathsRaw = await tools.listRecentPaths({ limit: 10 });
    expect(JSON.parse(pathsRaw)).toMatchObject({ ok: false, errorCode: 'action_disabled' });
  });

  it.each(['direct', 'discovered'] as const)('lists ready backends on the admitted realtime Voice Machine after preferences move (%s)', async (entry) => {
    const { createBundledConversationRuntimeHostLease } = await import('@/voice/registry/bundledConversationRuntimeHost');
    const { getVoiceSessionSnapshot, setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const { rememberLastUsedBackendSelection, readLastUsedBackendSelection } = await import('@/sync/domains/state/newSessionTargetUiState');
    const { MACHINE_PLAIN_DATA_KEY_MARKER } = await import('@happier-dev/protocol/machines/machineStoredContent');
    const { PluginProjectionV2Schema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
    const { QualifiedConnectedAccountGroupV4Schema } = await import('@happier-dev/protocol/connect/qualifiedConnectedAccountsV4');
    const { ConnectedAccountCatalogRecordV1Schema } = await import('@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1');
    const { applyConnectedAccountCatalogSnapshot } = await import('@/sync/store/settings/connectedAccountCatalogSnapshot');
    const { getServerFeaturesSnapshot, primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const { FeaturesResponseSchema } = await import('@happier-dev/protocol/features/payload/featuresResponseSchema');
    const { publishMachineContributionRegistryProjectionInvalidation } = await import('@/sync/ops/machineContributionRegistryProjectionRevision');
    const previousSnapshot = getVoiceSessionSnapshot();
    onTestFinished(() => setVoiceSessionSnapshot(previousSnapshot));
    await publishMachineInventoryForTest(account.scope, ['m1', 'm2'].map(id => createMachineFixture({
      id, dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, storageMode: 'plain', presenceProtocolVersion: 1,
    })));
    rememberLastUsedBackendSelection(storage.getState().settingsScope, {
      lastUsedAgent: 'claude', lastUsedBackendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    });
    expect(readLastUsedBackendSelection(storage.getState().settingsScope)).toMatchObject({ lastUsedAgent: 'claude',
      lastUsedBackendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } });
    const inventory = createReadyMachineAgentInventoryFixture([{ agentId: 'claude', title: 'Claude' }, { agentId: 'codex', title: 'Codex' }]);
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const identity = { pluginId: 'happier.agent.codex', localId: 'codex' };
    const projection = PluginProjectionV2Schema.parse({ ...inventory.projection,
      agentsById: { ...inventory.projection.agentsById,
        codex: { ...inventory.projection.agentsById.codex, identity,
          connectedAccounts: [{ purpose: 'primary', service, credentialKinds: ['oauth'] }] } },
      familiesById: { connectedAccounts: { family: 'connectedAccounts', entriesById: { 'happier.agent.codex/openai-codex': {
        id: service.localId, serviceId: service.localId, pluginId: service.pluginId, title: 'ChatGPT',
        provenance: 'external', sourceKind: 'installed', capabilities: [], diagnostics: [],
        availability: { state: 'available', reason: 'resolved' },
        authentication: { defaultModeId: 'oauth', modes: [{ id: 'oauth', kind: 'oauthAuthorizationCode',
          callbackUrl: 'http://127.0.0.1:4000/auth/callback', pkce: 'required', outcomeReconciliation: 'providerCheck' }] },
      } } } },
    });
    storage.setState({ profileScope: account.scope, profile: { ...storage.getState().profile,
      connectedAccountsV4: [{ ref: { service, accountId: 'work' }, revisionSemantics: 'revisioned',
        credentialRevision: 'revision-1', status: 'connected', kind: 'oauth', authenticationModeId: 'oauth',
        configurationReady: true, configurationRevision: null, displayName: 'Work account', scopes: [] }],
      connectedAccountGroupsV4: [QualifiedConnectedAccountGroupV4Schema.parse({ v: 1, ref: { service, groupId: 'pool' },
        incarnation: 'pool:1', displayName: 'Codex pool', generation: 1, runtimeStateRevision: 1, policy: {},
        activeConnectedAccountId: 'work', state: {}, members: [{ v: 1, connectedAccountId: 'work', state: {}, createdAt: 0, updatedAt: 0 }],
        createdAt: 0, updatedAt: 0 })],
    } });
    const features = await getServerFeaturesSnapshot({ serverId: homeA });
    if (features.status !== 'ready') throw new Error('Expected admitted Account feature snapshot');
    primeServerFeaturesSnapshot({ serverId: homeA, snapshot: { ...features, features: FeaturesResponseSchema.parse({
      ...features.features, capabilities: { ...features.features.capabilities,
        connectedServices: { qualifiedAccounts: { protocolVersion: 4 } } },
    }) } });
    applyConnectedAccountCatalogSnapshot(account.scope, 'purposes', { status: 'ready', revision: 1,
      record: ConnectedAccountCatalogRecordV1Schema.parse({ key: 'purposes', value: { v: 1, bindings: [{
        purpose: { consumer: identity, purpose: 'primary' }, target: { kind: 'group', service, groupId: 'pool' },
      }] } }),
    }, true);
    const signedOut = { ...inventory.capabilities, results: Object.fromEntries(Object.entries(inventory.capabilities.results)
      .map(([key, result]) => [key, { ...result, data: { ...result.data,
        signIn: { ...result.data.signIn, status: 'signedOut' }, isLoggedIn: false,
        authStatus: { state: 'logged_out', checkedAt: 1 } } }])) };
    daemonRpc.mockImplementation(async request => {
      if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return { protocolVersion: 1, projection };
      if (request.method === RPC_METHODS.CAPABILITIES_DETECT) return request.sessionId === 'm1'
        ? signedOut : inventory.capabilities;
      if (request.method === RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST) return { jobs: [] };
      throw new Error(`Unexpected Voice inventory RPC: ${request.method}`);
    });
    for (const machineId of ['m1', 'm2']) publishMachineContributionRegistryProjectionInvalidation({ serverId: homeA, machineId }, 'authority');
    const adapterId = 'test.voice.provider/conversation';
    const controlSessionId = 'admitted-backend-list';
    setVoiceSessionSnapshot({ adapterId, sessionId: controlSessionId, status: 'connected', mode: 'idle', canStop: true,
      recoveryTarget: { serverId: homeA, machineId: 'm1', machineLabel: 'Admitted Machine', agentRuntime: null } });
    const owner = createVoiceRuntimeAttemptBindingOwner();
    bindVoiceRuntimeAttemptBinding({ owner, binding: { adapterId, controlSessionId,
      conversationSessionId: 's1', conversationSessionAddress: { serverId: homeA, sessionId: 's1' },
      transcriptMode: 'synthetic', targetSessionAddress: null, updatedAt: 1 } });
    storage.setState(current => ({ settings: { ...current.settings, voice: { ...current.settings.voice,
      executionMachine: { mode: 'fixed', machineId: 'm2' } } } }));
    const lease = createBundledConversationRuntimeHostLease();
    const barrier = lease.host.createToolBarrier({ adapterId, controlSessionId, resolveSessionId: () => null,
      submitResults: async () => {}, continueResponse: async () => {} });
    onTestFinished(() => { barrier.dispose(); lease.revoke(); unbindVoiceRuntimeAttemptBindingIfOwned({ conversationSessionId: 's1', owner }); });
    const list = async (responseId: string, input: Record<string, import('@happier-dev/protocol/voice/realtime/events').VoiceRealtimeJsonValue>) => {
      const batch = await barrier.run({ responseId, calls: [{ v: 1, responseId, callId: responseId, order: 0,
        toolName: entry === 'direct' ? 'listAgentBackends' : 'action_execute',
        arguments: entry === 'direct' ? input : { actionId: 'agents.backends.list', input } }] });
      expect(batch.results[0], JSON.stringify(batch)).toMatchObject({ status: 'success' });
      const value = batch.results[0]?.output;
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected backend inventory output');
      return entry === 'direct' ? value : Reflect.get(value, 'result');
    };
    const listed = await list('admitted-list', {});
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { readMachineAgentsForScope } = await import('@/agents/machineAgents/useMachineAgents');
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected admitted Account lifetime');
    const admittedAgents = readMachineAgentsForScope(lifetime, 'm1').agents;
    expect(admittedAgents.find(agent => agent.agentId === 'claude')).toMatchObject({ state: 'needsSignIn',
      signIn: { status: 'signedOut', native: { status: 'signedOut' } } });
    expect(admittedAgents.find(agent => agent.agentId === 'codex')).toMatchObject({ state: 'ready',
      signIn: { status: 'signedIn', native: { status: 'signedOut' }, via: { kind: 'connected', profileLabel: 'Work account' } } });
    expect(listed).toMatchObject({ executionTarget: { serverId: homeA, machineId: 'm1' }, defaultTargetKey: 'agent:happier.agent.codex/codex', items: expect.arrayContaining([
      expect.objectContaining({ agentId: 'claude', readiness: 'needsSignIn' }),
      expect.objectContaining({ agentId: 'codex', readiness: 'ready' }),
    ]) });
    expect(new Set(daemonRpc.mock.calls.map(([request]) => request.sessionId))).toEqual(new Set(['m1']));
    daemonRpc.mockClear();
    const explicit = await list('explicit-machine-list', { machineId: 'm2' });
    expect(explicit).toMatchObject({ executionTarget: { serverId: homeA, machineId: 'm2' }, defaultTargetKey: 'agent:happier.agent.claude/claude', items: expect.arrayContaining([
      expect.objectContaining({ agentId: 'claude', readiness: 'ready' }),
    ]) });
    expect(new Set(daemonRpc.mock.calls.map(([request]) => request.sessionId))).toEqual(new Set(['m2']));
  });

  it('can list agent backends and models for spawning via voice', async () => {
    const { getAppliedActiveServerSnapshot, publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const incumbentHome = getAppliedActiveServerSnapshot();
    publishAppliedActiveServerSnapshot({ ...incumbentHome, serverId: 'srv_voice_tools_a' });
    onTestFinished(() => publishAppliedActiveServerSnapshot(incumbentHome));
    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1',
      currentSessionAddress: { serverId: homeA, sessionId: 's1' },
    });

    const backendsRaw = await tools.listAgentBackends({});
    const backends = JSON.parse(backendsRaw);
    expect(backends, backendsRaw).toMatchObject({ ok: true });
    expect(Array.isArray(backends.items)).toBe(true);
    expect(backends.items.length).toBeGreaterThan(0);

    const modelsRaw = await tools.listAgentModels({ agentId: 'claude' });
    const models = JSON.parse(modelsRaw);
    expect(models).toMatchObject({ ok: true });
    expect(Array.isArray(models.items)).toBe(true);
    expect(models.items.map((m: any) => m.modelId)).toContain('default');
  });

  it('names recent paths in full once the person shares file paths', async () => {
    state.settings.voice.privacy = {
      ...state.settings.voice.privacy,
      shareDeviceInventory: true,
      shareFilePaths: true,
    };

    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1' });

    const pathsRaw = await tools.listRecentPaths({ limit: 10 });
    const parsed = JSON.parse(pathsRaw);
    expect(parsed.ok).toBe(true);
    expect(parsed.items.length).toBeGreaterThan(0);
    expect(parsed.items.every((item: any) => typeof item.machineId === 'string' && Boolean(item.path) && item.label === item.path)).toBe(true);
  });

  it('opens an exact Home-qualified session without re-inferring its Home from cache or focus', async () => {

    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: () => null });

    const res = await tools.openSession({ sessionId: 's_other' }, { serverId: homeB });
    expect(JSON.parse(res)).toMatchObject({ ok: true, sessionId: 's_other' });
    expect(getActiveServerSnapshot().serverId).toBe(homeB);
    expect(routerNavigate).toHaveBeenCalledWith(`/session/s_other?serverId=${homeB}`, expect.any(Object));
  });

  it('uses the captured target Home for a newly created Session before list hydration', async () => {
    const targetSessionId = 'created-before-list-hydration';
    const target = createSessionFixture({ id: targetSessionId, serverId: homeA, active: true,
      encryptionMode: 'plain',
      agentState: { controlledByUser: false, requests: {
        permission: { kind: 'permission', tool: 'Bash', arguments: { command: "printf 'APPLE' > first.txt" }, createdAt: 1 },
      } } });
    sessionDetailReplies.set(targetSessionId, target);

    const tools = createVoiceToolHandlers({ resolveSessionId: () => targetSessionId,
      currentSessionAddress: { serverId: homeA, sessionId: targetSessionId } });
    const result = JSON.parse(await tools.action_execute!({ actionId: 'session.status.get',
      input: { sessionId: targetSessionId, live: true } }, { effectId: 'created-status' }));

    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: {
      session: { id: targetSessionId }, pendingRequests: [{ requestId: 'permission', kind: 'permission', tool: 'Bash' }],
    } });
    expect(sessionDetailReads).toContain(targetSessionId);
  });

  it('publishes readable rows once per page when Voice opens a Session by name', async () => {
    const warmCache = await import('@/sync/domains/state/warmCacheAdapters');
    const projectWholeHome = vi.spyOn(warmCache, 'buildSessionListCacheEntriesFromRenderables');
    const projectEntry = vi.spyOn(warmCache, 'buildSessionListCacheEntryFromRenderable');
    onTestFinished(() => {
      projectWholeHome.mockRestore();
      projectEntry.mockRestore();
    });
    const other = createSessionFixture({ id: 'other-ledger', serverId: homeA, active: false,
      metadata: { summaryText: 'Other ledger', path: '/work/other', host: 'm1', machineId: 'm1' } });
    const target = createSessionFixture({ id: 'last-ledger', serverId: homeA, active: false,
      metadata: { summaryText: 'Last ledger', path: '/work/last', host: 'm1', machineId: 'm1' } });
    sessionDetailReplies.set(target.id, target);
    const cursors: (string | null)[] = [];
    const answers = account.request.getMockImplementation()!;
    account.request.mockImplementation(createCompactSessionListFetchBoundary(async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname !== '/v2/sessions' || url.origin !== homeUrlA) return answers(input, init);
      const cursor = url.searchParams.get('cursor');
      cursors.push(cursor);
      const row = cursor === null ? other : target;
      return Response.json(createSessionListSourceFixture({ sessions: [sessionHttpRecord(row.id, homeA, row)],
        hasNext: cursor === null, nextCursor: cursor === null ? 'last-ledger-page' : null }));
    }));

    const otherTitles: (string | null)[] = [];
    const stop = storage.subscribe((next, previous) => {
      const row = next.sessionListRowsByServerId[homeA]?.[other.id];
      if (row && row !== previous.sessionListRowsByServerId[homeA]?.[other.id]) {
        otherTitles.push(row.metadata?.summaryText ?? null);
      }
    });
    try {
      const result = JSON.parse(await createVoiceToolHandlers({ resolveSessionId: () => null })
        .openSession({ sessionTitle: 'Last ledger' }));
      expect(result, JSON.stringify({ result, cursors, otherTitles })).toMatchObject({ ok: true, sessionId: target.id });
      expect(cursors).toEqual([null, 'last-ledger-page']);
      expect(otherTitles).toEqual(['Other ledger']);
      expect(projectWholeHome.mock.calls.some(([rows]) => rows[other.id] !== undefined)).toBe(false);
      expect(projectEntry.mock.calls.map(([row]) => row.id)).not.toContain(other.id);
      expect(routerNavigate).toHaveBeenCalledTimes(1);
      const { areServerProfileIdentifiersEquivalent } = await import('@/sync/domains/server/serverProfiles');
      const navigation = new URL(String(routerNavigate.mock.calls[0]?.[0]), 'https://app.example.test');
      expect(navigation.pathname).toBe(`/session/${target.id}`);
      expect(areServerProfileIdentifiersEquivalent(navigation.searchParams.get('serverId'), homeA)).toBe(true);
    } finally {
      stop();
    }
  });

  it(coldEncryptedSend, async () => {
    const target = createSessionFixture({ id: 'cold-ledger', serverId: homeA, active: true,
      metadata: { summaryText: 'Cold ledger', path: '/work/ledger', host: 'm1', machineId: 'm1' } });
    const sibling = createSessionFixture({ id: 'other-cold-ledger', serverId: homeA, active: true,
      metadata: { summaryText: 'Other ledger', path: '/work/other', host: 'm1', machineId: 'm1' } });
    const [targetRecord, siblingRecord] = await Promise.all([
      encryptSessionHttpRecord(sessionHttpRecord(target.id, homeA, target), coldEncryptedSendKey),
      encryptSessionHttpRecord(sessionHttpRecord(sibling.id, homeA, sibling)),
    ]);
    const requests: string[] = [];
    const cursors: (string | null)[] = [];
    let detailReads = 0;
    const answers = account.request.getMockImplementation()!;
    account.request.mockImplementation(createCompactSessionListFetchBoundary(async (input, init) => {
      const url = new URL(String(input));
      if (url.origin !== homeUrlA) return answers(input, init);
      requests.push(url.pathname + url.search);
      if (url.pathname === '/v2/sessions/read-batch') return undefined;
      if (url.pathname === `/v2/sessions/${target.id}`) {
        detailReads += 1;
        return Response.json({ session: targetRecord });
      }
      if (url.pathname !== '/v2/sessions') return answers(input, init);
      const cursor = url.searchParams.get('cursor');
      cursors.push(cursor);
      return Response.json(createSessionListSourceFixture({ sessions: [cursor === null ? targetRecord : siblingRecord],
        hasNext: cursor === null, nextCursor: cursor === null ? 'other-ledger-page' : null }));
    }, { preferExactSnapshot: true }));

    expect(storage.getState().sessions[target.id]).toBeUndefined();
    expect(storage.getState().sessionListRowsByServerId[homeA]?.[target.id]).toBeUndefined();
    const message = 'Send the encrypted ledger notes.';
    const result = JSON.parse(await createVoiceToolHandlers({ resolveSessionId: () => null })
      .sendSessionMessage({ serverId: homeA, sessionTitle: 'Cold ledger', message, reply: 'none' },
        { effectId: 'cold-encrypted-title-send' }));
    expect(result, JSON.stringify({ result, requests })).toMatchObject({ ok: true });
    expect(cursors).toEqual([null, 'other-ledger-page']);
    expect(detailReads).toBe(1);
    expect(pendingEnqueue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ serverUrl: homeUrlA, sessionId: target.id, runId: null }));
    const body = JSON.parse(String(pendingEnqueue.mock.calls[0]?.[0].init.body));
    const envelope = StrictSessionStoredMessageContentEnvelopeSchema.parse(body.content);
    if (envelope.t !== 'encrypted') throw new Error('Expected encrypted Pending content');
    const opened = await openSessionDataKeyBundle(decodeBase64(envelope.c, 'base64'), coldEncryptedSendKey);
    expect(opened.status).toBe('authenticated');
    if (opened.status !== 'authenticated') throw new Error('Pending content did not authenticate');
    const record = RawRecordSchema.parse(opened.value);
    expect(record).toMatchObject({ role: 'user', content: { text: message } });
    expect(readSessionMessageProvenanceV1(record.meta, 'stored')).toEqual({ v: 1, kind: 'voice' });
  });

  it('resolves a unique natural Session title through the complete mounted Sessions corpus', async () => {
    retainVoiceSessionReferenceCorpus({
      addresses: [{ serverId: homeA, sessionId: 's_matrix' }],
      complete: true,
    });

    const tools = createVoiceToolHandlers({ resolveSessionId: () => null });
    const result = JSON.parse(await tools.openSession({ sessionTitle: 'Session QA Voice Matrix' }));

    expect(result).toMatchObject({ ok: true, sessionId: 's_matrix' });
    expect(routerNavigate).toHaveBeenCalledWith(`/session/s_matrix?serverId=${homeA}`, expect.any(Object));
  });

  it.each([0, 1])('opens and sends by title with the Home supplied and %i blocked messages', async pendingBlockedCount => {
    const reference = { sessionTitle: 'S2 summary', serverId: homeA };
    const session = createSessionFixture({ ...storage.getState().sessions.s2, pendingVersion: 1, pendingBlockedCount });
    sessionDetailReplies.set(session.id, session);
    storage.getState().applySessions([session]);
    storage.getState().applyServerScopedSessionListRows(homeA, [createSessionListRenderableSessionFixture({
      id: session.id, metadata: { summaryText: reference.sessionTitle, path: '/tmp/s2' }, pendingVersion: 1, pendingBlockedCount,
    })], { source: 'ordinary', mode: 'append' });
    retainVoiceSessionReferenceCorpus({ addresses: [{ serverId: homeA, sessionId: session.id }], complete: true });

    const tools = createVoiceToolHandlers({ resolveSessionId: () => null });
    const open = JSON.parse(await tools.openSession(reference));
    const input = { ...reference, message: 'Send the notes.', reply: 'none' };
    const send = JSON.parse(await tools.sendSessionMessage(input, { effectId: 'qualified-title-send' }));

    expect(open).toMatchObject({ ok: true, sessionId: 's2' });
    expect(routerNavigate).toHaveBeenCalledWith(`/session/s2?serverId=${homeA}`, expect.any(Object));
    expect(send, JSON.stringify(send)).toMatchObject({ ok: true, status: 'accepted' });
    expectVoicePendingInput('s2', 'Send the notes.');
    const { resolveSpokenActionOutcome } = await import('@/voice/context/spokenActionOutcome');
    const { t } = await import('@/text');
    const queued = t('voiceSurface.sessionSendQueued', { title: reference.sessionTitle });
    expect(resolveSpokenActionOutcome({ t: 'sendSessionMessage', args: input, result: send }), JSON.stringify({
      send, storedBlockedCount: storage.getState().sessions[session.id]?.pendingBlockedCount,
    })).toBe(pendingBlockedCount > 0
      ? `${queued}. ${t('voiceSurface.sessionSendBehindBlockedMessage')}`
      : queued);
  });

  it('finds a Session by its name beside the hidden Session that keeps Voice’s own history, not while the rest of the list can’t be read', async () => {
    const openMatrix = async () => JSON.parse(await createVoiceToolHandlers({ resolveSessionId: () => null })
      .openSession({ sessionTitle: 'Session QA Voice Matrix' }));
    state.sessionListIndexByServerId[homeA].push({ type: 'session', sessionId: 'sys_voice', serverId: homeA });
    expect(await openMatrix()).toMatchObject({ ok: true, sessionId: 's_matrix' });
    routerNavigate.mockClear();

    failSessionListPage('second');
    const unreadable = await openMatrix();
    const { redactVoiceToolResultForProvider } = await import('@/voice/context/redactVoiceToolResult');
    expect(redactVoiceToolResultForProvider('openSession', unreadable, {
      shareSessionSummary: false, shareFilePaths: false, sharePermissionRequests: false,
    }))
      .toMatchObject({ ok: false, errorCode: 'session_lookup_incomplete', details: { nextStep: expect.any(String) } });
    expect(routerNavigate).not.toHaveBeenCalled();
  });

  it.each([
    ['with its Home', () => ({ serverId: homeA })],
    ['without its Home', () => ({})],
  ])('refuses to open by title when an id %s points somewhere else', async (_case, home) => {
    const ledger = createSessionFixture({ id: 'red-ledger', serverId: homeA, active: true, encryptionMode: 'plain',
      metadata: { summaryText: 'Red Ledger', path: '/work/ledger', host: 'm1', machineId: 'm1' } });
    state.sessionListRowsByServerId[homeA][ledger.id] = createSessionListRenderableSessionFixture({
      id: ledger.id, metadata: { summaryText: 'Red Ledger', path: '/work/ledger' },
    });
    state.sessionListIndexByServerId[homeA].push({ type: 'session', sessionId: ledger.id, serverId: homeA });
    const tools = createVoiceToolHandlers({ resolveSessionId: () => null });

    const missing = JSON.parse(await tools.openSession({ ...home(), sessionId: 's_matrix', sessionTitle: 'Missing ledger' }));
    expect(missing).toMatchObject({ ok: false, errorCode: 'session_not_found' });
    expect(missing.details.candidates).toBeUndefined();
    expect(routerNavigate).not.toHaveBeenCalled();

    const conflicting = JSON.parse(await tools.openSession({ ...home(), sessionId: 's_matrix', sessionTitle: 'Red Ledger' }));
    expect(conflicting).toMatchObject({ ok: false, errorCode: 'session_reference_mismatch' });
    expect(routerNavigate).not.toHaveBeenCalled();

    for (const chosen of [{ sessionId: 's_matrix' }, {}]) {
      const named = JSON.parse(await tools.openSession({ ...home(), ...chosen, sessionTitle: 'session qa voice matrix' }));
      expect(named).toMatchObject({ ok: true, sessionId: 's_matrix' });
    }
  });

  it.each([
    ['the Home cannot be read', 'first'],
    ['its second page cannot be read', 'second'],
  ] as const)('keeps a feature-off ordinary title incomplete while %s, and opens it once the list was read to its end', async (_case, page) => {
    retainOrdinaryVoiceSessionReferenceCorpus({ selectedServerIds: [homeA] });
    const restoreList = failSessionListPage(page);

    const tools = createVoiceToolHandlers({ resolveSessionId: () => null });
    const result = JSON.parse(await tools.openSession({ sessionTitle: 'Session QA Voice Matrix' }));

    expect(result).toMatchObject({ ok: false, errorCode: 'session_lookup_incomplete' });
    expect(routerNavigate).not.toHaveBeenCalled();

    restoreList();
    const read = JSON.parse(await tools.openSession({ sessionTitle: 'Session QA Voice Matrix' }));
    expect(read).toMatchObject({ ok: true, sessionId: 's_matrix' });
  });

  it('does not treat an exhausted empty feature-off ordinary corpus as authoritative absence', async () => {
    state.ordinarySessionListMembershipByServerId[homeA] = [];
    retainOrdinaryVoiceSessionReferenceCorpus({ selectedServerIds: [homeA] });
    const restoreList = failSessionListPage('first');

    const tools = createVoiceToolHandlers({ resolveSessionId: () => null });
    const result = JSON.parse(await tools.openSession({ sessionTitle: 'Missing session' }));

    expect(result).toMatchObject({ ok: false, errorCode: 'session_lookup_incomplete' });

    restoreList();
    expect(JSON.parse(await tools.openSession({ sessionTitle: 'Missing session' })))
      .toMatchObject({ ok: false, errorCode: 'session_not_found' });
  });

  it('uses the focused retained Sessions corpus when another data-active pane remains mounted', async () => {
    retainVoiceSessionReferenceCorpus({
      addresses: [{ serverId: homeB, sessionId: 's_other' }],
      complete: true,
      sourceScopeKey: 'background-pane',
      referenceCorpusActive: false,
    });
    retainVoiceSessionReferenceCorpus({
      addresses: [{ serverId: homeA, sessionId: 's_matrix' }],
      complete: true,
      sourceScopeKey: 'focused-pane',
      referenceCorpusActive: true,
    });

    const tools = createVoiceToolHandlers({ resolveSessionId: () => null });
    const result = JSON.parse(await tools.openSession({ sessionTitle: 'Session QA Voice Matrix' }));

    expect(result).toMatchObject({ ok: true, sessionId: 's_matrix' });
    expect(routerNavigate).toHaveBeenCalledWith(`/session/s_matrix?serverId=${homeA}`, expect.any(Object));
  });

  it('tells two Sessions of one name apart for the person, with only what they share with Voice', async () => {
    state.sessionListRowsByServerId[homeA].s_older = {
      ...state.sessionListRowsByServerId[homeA].s_matrix,
      id: 's_older', updatedAt: 1, metadata: { summaryText: 'Session QA Voice Matrix', path: '/work/backend' },
    };
    for (const [id, path] of [['s_matrix', '/work/website'], ['s_older', '/work/backend']] as const) {
      const matrix = state.sessions.s_matrix;
      state.sessions[id] = { ...matrix, id, updatedAt: state.sessionListRowsByServerId[homeA][id].updatedAt, metadata: { ...matrix.metadata, path } };
    }
    state.sessionListRowsByServerId[homeA].s_matrix.metadata = { summaryText: 'Session QA Voice Matrix', path: '/work/website' };
    state.sessionListIndexByServerId[homeA].push({ type: 'session', sessionId: 's_older', serverId: homeA });

    const refused = JSON.parse(await createVoiceToolHandlers({ resolveSessionId: () => null })
      .openSession({ sessionTitle: 'Session QA Voice Matrix' }));
    const { redactVoiceToolResultForProvider } = await import('@/voice/context/redactVoiceToolResult');
    const told = (share: boolean) => redactVoiceToolResultForProvider('openSession', refused, {
      shareSessionSummary: share, shareFilePaths: share, sharePermissionRequests: true });

    expect(told(true)).toMatchObject({ ok: false, errorCode: 'session_id_ambiguous', details: {
      nextStep: expect.any(String), candidates: [
        { serverId: homeA, sessionId: 's_matrix', title: 'Session QA Voice Matrix', locationLabel: 'website', updatedAt: expect.any(Number) },
        { serverId: homeA, sessionId: 's_older', title: 'Session QA Voice Matrix', locationLabel: 'backend', updatedAt: 1 },
      ] } });
    expect(told(false)).toMatchObject({ details: { nextStep: refused.details.nextStep } });
    const withheld = JSON.stringify(told(false));
    expect(withheld).toContain('s_older');
    for (const hidden of ['Matrix', 'website', 'backend']) expect(withheld).not.toContain(hidden);
    expect(routerNavigate).not.toHaveBeenCalled();
  });

  it.each(['open', 'send'] as const)('can %s the older qualified candidate offered from page three', async (action) => {
    const { createVoiceSpokenDecisionLedger } = await import('@/sync/ops/actions/voiceActionApprovalAuthority');
    const ledger = createVoiceSpokenDecisionLedger();
    const title = 'Willow Plan';
    const message = 'The staging check is green.';
    const newer = createSessionFixture({ id: 'willow-website', serverId: homeA, updatedAt: 20,
      active: true, encryptionMode: 'plain', metadata: { summaryText: title, path: '/work/website', host: 'm1', machineId: 'm1' } });
    const other = createSessionFixture({ id: 'spring-preview', serverId: homeA, updatedAt: 15,
      active: true, encryptionMode: 'plain', metadata: { summaryText: 'Spring preview', path: '/work/spring', host: 'm1', machineId: 'm1' } });
    const older = createSessionFixture({ id: 'willow-backend', serverId: homeA, updatedAt: 10,
      active: true, encryptionMode: 'plain', metadata: { summaryText: title, path: '/work/backend', host: 'm1', machineId: 'm1' } });
    for (const session of [newer, older]) {
      sessionDetailReplies.set(session.id, session);
      state.sessions[session.id] = session;
    }
    const answers = account.request.getMockImplementation()!;
    account.request.mockImplementation(createCompactSessionListFetchBoundary(async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname !== '/v2/sessions' || url.origin !== homeUrlA) return answers(input, init);
      const cursor = url.searchParams.get('cursor');
      const session = cursor === 'winter-page-three' ? older : cursor === 'winter-page-two' ? other : newer;
      const nextCursor = cursor === null ? 'winter-page-two' : cursor === 'winter-page-two' ? 'winter-page-three' : null;
      return Response.json(createSessionListSourceFixture({ sessions: [sessionHttpRecord(session.id, homeA, session)],
        hasNext: nextCursor !== null, nextCursor }));
    }));

    const tools = createVoiceToolHandlers({ resolveSessionId: () => null, decisionLedger: ledger });
    const refused = JSON.parse(action === 'open'
      ? await tools.openSession({ sessionTitle: title })
      : await tools.sendSessionMessage({ sessionTitle: title, message, reply: 'none' },
        { effectId: 'winter-ambiguous-send', turnOrigin: 'person', personTurnSeq: ledger.beginPersonTurn() }));
    expect(refused).toMatchObject({ ok: false, errorCode: 'session_id_ambiguous', details: { nextStep: expect.any(String), candidates: [
      expect.objectContaining({ sessionId: newer.id }),
      expect.objectContaining({ sessionId: older.id }),
    ] } });
    expect(routerNavigate).not.toHaveBeenCalled();
    expect(pendingEnqueue).not.toHaveBeenCalled();
    // The person's follow-up chooses the backend project from the offered facts.
    const backend = refused.details.candidates.find((candidate: { locationLabel?: string }) => candidate.locationLabel === 'backend');
    expect(backend, JSON.stringify(refused)).toBeDefined();
    const { sessionId, serverId } = backend;
    if (action === 'open') {
      const opened = JSON.parse(await tools.openSession({ sessionId, serverId, sessionTitle: title }));
      expect(opened, JSON.stringify(opened)).toMatchObject({ ok: true, sessionId: older.id });
      expect(routerNavigate).toHaveBeenCalledOnce();
      expect(routerNavigate).toHaveBeenCalledWith(`/session/${older.id}?serverId=${serverId}`, expect.any(Object));
    } else {
      const sent = JSON.parse(await tools.action_execute({
        actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
        input: { sessionId, serverId, sessionTitle: title, message, reply: 'none' },
      }, { effectId: 'winter-candidate-send', turnOrigin: 'person', personTurnSeq: ledger.beginPersonTurn() }));
      expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, result: { status: 'accepted' } });
      expectVoicePendingInput(older.id, message);
      expect(pendingEnqueue).toHaveBeenCalledOnce();

      const finished = JSON.parse(await tools.sendSessionMessage({ sessionId: 's_matrix', sessionTitle: title,
        message: 'Please run these too.', reply: 'none' }, { effectId: 'winter-named-send' }));
      expect(finished).toMatchObject({ ok: false, errorCode: 'session_reference_mismatch' });

      pendingEnqueue.mockClear();
      const matching = JSON.parse(await tools.sendSessionMessage({ sessionId: older.id, sessionTitle: title, serverId,
        message: 'Please run these too.', reply: 'none' }, { effectId: 'winter-matching-send' }));
      expect(matching, JSON.stringify(matching)).toMatchObject({ ok: true });
      expectVoicePendingInput(older.id, 'Please run these too.');
      expect(pendingEnqueue).toHaveBeenCalledOnce();
    }
  });

  it('refuses conflicting references before sending through the generic Voice Action by title', async () => {
    const target = createSessionFixture({ id: 'named-checks', serverId: homeA, active: true, encryptionMode: 'plain',
      metadata: { summaryText: 'Named checks', path: '/work/checks', host: 'm1', machineId: 'm1' } });
    sessionDetailReplies.set(target.id, target);
    state.sessionListRowsByServerId[homeA][target.id] = createSessionListRenderableSessionFixture({
      id: target.id, metadata: { summaryText: 'Named checks', path: '/work/checks' },
    });
    state.sessionListIndexByServerId[homeA].push({ type: 'session', sessionId: target.id, serverId: homeA });
    const tools = createVoiceToolHandlers({ resolveSessionId: () => null });
    const conflicting = JSON.parse(await tools.action_execute({
      actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
      input: { sessionId: 's_other', sessionTitle: 'named checks.', message: 'Please run the checks.', reply: 'none' },
    }, { effectId: 'conflicting-checks-send' }));
    expect(conflicting).toMatchObject({ ok: false, errorCode: 'session_reference_mismatch', details: { nextStep: expect.any(String) } });
    expect(pendingEnqueue).not.toHaveBeenCalled();

    const result = JSON.parse(await tools.action_execute({
      actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
      input: { sessionTitle: 'named checks.', message: 'Please run the checks.', reply: 'none' },
    }, { effectId: 'named-checks-send' }));
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expectVoicePendingInput(target.id, 'Please run the checks.');
    expect(pendingEnqueue).toHaveBeenCalledTimes(1);
  });

  it('refuses an undeclared bare ID on the named Voice send tool and still accepts an unnamed send', async () => {
    const tools = createVoiceToolHandlers({ currentSessionAddress: { serverId: homeA, sessionId: 's1' }, resolveSessionId: () => 's1' });
    const refused = JSON.parse(await tools.sendSessionMessage({ sessionTitle: null, sessionId: 's1', message: 'Please run the checks.' },
      { effectId: 'bare-id-send' }));
    expect(refused).toMatchObject({ ok: false, errorCode: 'invalid_parameters', details: { nextStep: expect.any(String) } });
    expect(pendingEnqueue).not.toHaveBeenCalled();

    const sent = JSON.parse(await tools.sendSessionMessage({ sessionTitle: null, message: 'Please run the checks.' }, { effectId: 'unnamed-send' }));
    expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
    expectVoicePendingInput('s1', 'Please run the checks.');
  });

  it('refuses bare IDs through action_execute and still accepts an unnamed send', async () => {
    const tools = createVoiceToolHandlers({ currentSessionAddress: { serverId: homeA, sessionId: 's1' }, resolveSessionId: () => 's1' });
    const send = async (sessionId: string) => JSON.parse(await tools.action_execute({
      actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, input: { sessionTitle: null, sessionId, message: 'Please run the checks.' },
    }, { serverId: homeA, effectId: `bare-id-${sessionId}` }));
    expect(await send('s2')).toMatchObject({ ok: false, errorCode: 'invalid_parameters', details: { nextStep: expect.any(String) } });
    expect(pendingEnqueue).not.toHaveBeenCalled();
    expect(await send('s1')).toMatchObject({ ok: false, errorCode: 'invalid_parameters', details: { nextStep: expect.any(String) } });
    expect(pendingEnqueue).not.toHaveBeenCalled();
    expect(JSON.parse(await tools.action_execute({ actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
      input: { sessionTitle: null, message: 'Please run the checks.' },
    }, { serverId: homeA, effectId: 'unnamed-after-bare-ids' }))).toMatchObject({ ok: true });
    expectVoicePendingInput('s1', 'Please run the checks.');
    expect(pendingEnqueue).toHaveBeenCalledOnce();
  });

  it.each(['self', 'sessions'] as const)('asks when a person-turn send has no single qualified recipient (%s)', async selector => {
    const tools = createVoiceToolHandlers({ currentSessionAddress: { serverId: homeA, sessionId: 's1' }, resolveSessionId: () => 's1' });
    const sessionId = selector === 'self' ? { selector, of: 's2' }
      : { selector, addresses: ['s1', 's2'].map(sessionId => ({ sessionId, serverId: homeA })) };
    const result = JSON.parse(await tools.action_execute({
      actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, input: { sessionTitle: null, sessionId, message: 'Please run the checks.' },
    }, { serverId: homeA, personTurnSeq: 1, effectId: 'unqualified-selector' }));
    expect(result).toMatchObject({ ok: false, errorCode: 'invalid_parameters', details: { nextStep: expect.stringMatching(/ask which Session/i) } });
    expect(pendingEnqueue).not.toHaveBeenCalled();
  });

  it('acquires an absent Session title corpus while preserving known absence and incomplete coverage', async () => {
    retainVoiceSessionReferenceCorpus({
      addresses: [{ serverId: homeA, sessionId: 's_matrix' }],
      complete: true,
    });
    const completeTools = createVoiceToolHandlers({ resolveSessionId: () => null });
    expect(JSON.parse(await completeTools.openSession({ sessionTitle: 'Missing session' })))
      .toMatchObject({ ok: false, errorCode: 'session_not_found' });

    resetSessionListPaneRetentionForTests();
    const absentCorpusTools = createVoiceToolHandlers({ resolveSessionId: () => null });
    expect(JSON.parse(await absentCorpusTools.openSession({ sessionTitle: 'Session QA Voice Matrix' })))
      .toMatchObject({ ok: true, status: 'opened', address: { serverId: homeA, sessionId: 's_matrix' } });
    expect(routerNavigate).toHaveBeenCalledWith(`/session/s_matrix?serverId=${homeA}`, expect.any(Object));
    routerNavigate.mockClear();

    retainVoiceSessionReferenceCorpus({
      addresses: [{ serverId: homeA, sessionId: 's_matrix' }],
      complete: false,
    });
    const restoreList = failSessionListPage('second');
    const incompleteTools = createVoiceToolHandlers({ resolveSessionId: () => null });
    expect(JSON.parse(await incompleteTools.openSession({ sessionTitle: 'Session QA Voice Matrix' })))
      .toMatchObject({ ok: false, errorCode: 'session_lookup_incomplete' });
    expect(routerNavigate).not.toHaveBeenCalled();

    restoreList();
    expect(JSON.parse(await incompleteTools.openSession({ sessionTitle: 'Session QA Voice Matrix' })))
      .toMatchObject({ ok: true, sessionId: 's_matrix' });
  });

  it('starts review on the exact captured Home while another Home is active', async () => {
    sessionDetailReplies.set('s_other', createSessionFixture({ id: 's_other', serverId: homeB, active: true,
      metadata: { ...createSessionFixture().metadata!, machineId: 'm1' },
    }));
    storage.getState().applyServerScopedSessionListRows(homeB, [createSessionListRenderableSessionFixture({
      ...state.sessionListRowsByServerId[homeB].s_other,
      metadata: { ...state.sessionListRowsByServerId[homeB].s_other.metadata, machineId: 'm1' },
    })], { source: 'ordinary', mode: 'replace' });
    const activeHome = await serveReviewStart({ serverUrl: homeUrlA, serverIdentityId: 'srv_voice_tools_a' }, 'run-wrong-home');
    const received = await serveReviewStart({ serverUrl: 'https://server-b.test', serverIdentityId: 'srv_voice_tools_b' }, 'run-other-review');
    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: (explicit) => (explicit ? (explicit as any) : null) });
    const result = JSON.parse(await tools.startReview({ sessionId: 's_other', reviewers: [{ kind: 'engine', engineId: 'claude' }], instructions: 'Review the other Home.' }, { serverId: homeB }));
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, sessionId: 's_other', results: [
      { ok: true, result: { runId: 'run-other-review' } },
    ] });
    expect(received).toEqual([expect.objectContaining({
      input: expect.objectContaining({ sessionId: 's_other', instructions: 'Review the other Home.' }),
    })]);
    expect(activeHome).toEqual([]);
    expect(getActiveServerSnapshot().serverId).toBe(homeA);
  });

  it.each([
    { hasHome: false, expected: { ok: false, errorCode: 'approval_origin_unavailable' } },
    { hasHome: true, expected: { ok: true, kind: 'approval_request_created', actionId: 'ui.voice_global.reset' } },
  ])('keeps global agent memory intact until Voice reset approval (Home: $hasHome)', async ({ hasHome, expected }) => {
    const serverId = hasHome ? homeA : undefined;
    const current = state.settings.voice.providers.local_conversation;
    state.settings.voice.providers.local_conversation = {
      ...current,
      config: {
        ...current.config,
        agent: {
          ...current.config.agent,
          transcript: { persistenceMode: 'persistent' },
        },
      },
    };
    const tools = createVoiceToolHandlers({ resolveSessionId: () => null });

    const result = JSON.parse(await tools.resetGlobalVoiceAgent({}, {
      ...(serverId ? { serverId } : {}),
      effectId: 'effect-reset-approval',
    }));

    expect(result).toMatchObject(expected);
    const { readPersistentVoiceTranscriptEpoch } = await import('@/voice/persistence/voiceTranscriptMemory');
    expect(await readPersistentVoiceTranscriptEpoch()).toBe(0);
    if (serverId) {
      expect(result.artifactId).toEqual(expect.any(String));
      expect(artifactCreateRequests).toHaveBeenCalled();
    } else {
      expect(artifactCreateRequests).not.toHaveBeenCalled();
    }
  });

  it('advances transcript memory for an approved direct UI reset without writing preferences', async () => {
    const current = state.settings.voice.providers.local_conversation;
    state.settings.voice.providers.local_conversation = {
      ...current,
      config: {
        ...current.config,
        agent: {
          ...current.config.agent,
          transcript: { persistenceMode: 'persistent', epoch: 2 },
        },
      },
    };

    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');

    const result = await createDefaultActionExecutor().execute('ui.voice_global.reset', {}, {
      surface: 'ui', serverId: homeA, authority: 'present_user',
      presentUserConfirmation: { actionId: 'ui.voice_global.reset' },
    });
    expect(result).toMatchObject({ ok: true });
    const { readPersistentVoiceTranscriptEpoch } = await import('@/voice/persistence/voiceTranscriptMemory');
    expect(await readPersistentVoiceTranscriptEpoch()).toBe(1);
    expect(account.writes).toHaveLength(0);
  });
  it('teleports the voice agent to the resolved session root', async () => {
    const { writeVoiceConversationScopeMetadata } = await import('@/voice/persistence/voiceConversationScopeMetadata');
    const machineRow = createPlainMachineRowFixture({ id: 'machine-1', accountId: 'account-a' });
    const daemon = await createRetainedVoiceAgentRpcBoundary({ handleOtherRpc: async (method, input) => {
      if (method === RPC_METHODS.SPAWN_HAPPY_SESSION || method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE) {
        const request = SessionResumeRequestV1Schema.parse(input);
        expect(request.sessionId).toBe('carrier-1');
        return { type: 'success', sessionId: request.sessionId };
      }
      throw new Error(`Unexpected Voice teleport RPC: ${method}`);
    } });
    daemonRpc.mockImplementation(request => daemon.dispatch(request.method, request.payload));
    const harness = await createStandaloneVoicePolicyHarness({ mode: 'off', dispatch: daemon.dispatch,
      handleRequest: async (path, init) => {
        const pathname = new URL(path, 'https://voice.test').pathname;
        if (pathname === '/v1/machines') return Response.json([machineRow]);
        if (pathname === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body,
          id => id === machineRow.id ? machineRow : null);
        if (pathname === '/v1/machines/machine-1') return Response.json({ machine: machineRow });
        return null;
      },
      initializeSessionId: 'carrier-1',
      existingSession: { id: 'carrier-1', active: true, metadata: writeVoiceConversationScopeMetadata({
        path: '/repo', host: 'voice.test', machineId: 'machine-1', flavor: 'claude',
        permissionMode: 'read-only', connectedServices: { v: 2, bindingsByServiceId: {} },
        ...buildSystemSessionMetadataV1({ key: 'voice_conversation', hidden: true }),
        agentRuntimeCapabilitiesV1: { localControl: { supported: true } },
      } satisfies NonNullable<ReturnType<typeof createSessionFixture>['metadata']>, { kind: 'session_root', sessionRootId: 's1' }) },
      sessions: [createSessionFixture({ id: 's1', active: true, activeAt: Date.now(), metadata: {
        path: '/repo', host: 'voice.test', machineId: 'machine-1', flavor: 'claude',
        agentRuntimeCapabilitiesV1: { localControl: { supported: true } },
      } })],
    });
    const active = await harness.activateLocalAgent();
    const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
    try {
      const machine = createMachineFixture({ id: 'machine-1', activeAt: Date.now(),
        access: createPlainMachineRowFixture({ id: 'machine-1', accountId: 'account-a' }).access });
      storage.setState({ machines: { [machine.id]: machine },
        machineListByServerId: { [active.binding.conversationSessionAddress.serverId]: [machine] } });
      const scope = storage.getState().profileScope;
      if (!scope) throw new Error('Teleport fixture Account scope is missing');
      const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
      await publishMachineInventoryForTest(scope, [machine]);
      const { writeVoiceProviderSettingsConfig, readLocalConversationVoiceSettings } = await import('@/sync/domains/settings/voiceSettings');
      const { normalizeVoiceSettingsLocalDelta } = await import('@/sync/domains/settings/voiceSettingsPersistence');
      const voice = storage.getState().settings.voice;
      const config = readLocalConversationVoiceSettings(voice);
      storage.getState().applySettingsLocal(normalizeVoiceSettingsLocalDelta({ voice: writeVoiceProviderSettingsConfig(voice, 'local_conversation', {
        ...config, conversationMode: 'agent', agent: { ...config.agent, teleportEnabled: true, stayInVoiceHome: false },
      }) }, storage.getState().settings));
      expect(readLocalConversationVoiceSettings(storage.getState().settings.voice).agent)
        .toMatchObject({ teleportEnabled: true, stayInVoiceHome: false });
      daemon.requests.length = 0;
      const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1',
        currentSessionAddress: { serverId: active.binding.conversationSessionAddress.serverId, sessionId: 's1' } });
      const result = JSON.parse(await tools.teleportVoiceAgentToSessionRoot({}));
      expect(result, JSON.stringify({ result, methods: daemon.requests.map(request => request.method) })).toMatchObject({ ok: true });
      expect(voiceSessionBindingStore.getState().getByConversationSessionId('carrier-1')).toMatchObject({
        targetSessionAddress: { serverId: getServerProfileById(active.binding.conversationSessionAddress.serverId)!.serverIdentityId, sessionId: 's1' },
      });
      expect(daemon.readRetainedRun()).toBeNull();
      expect(daemon.requests.filter(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STOP))
        .toEqual([{ method: SESSION_RPC_METHODS.EXECUTION_RUN_STOP, input: { runId: 'local-agent-run' } }]);
    } finally {
      await active.dispose();
      // Teleport persisted a replacement binding outside the original attempt's
      // ownership. Retire only this fixture's runtime projection before its Home.
      const bindings = voiceSessionBindingStore.getState();
      if (bindings.runtimeBindingsByConversationSessionId['carrier-1']?.conversationSessionAddress.serverId
        === active.binding.conversationSessionAddress.serverId) bindings.unbind('carrier-1');
      await harness.dispose();
    }
  });

  /** Voice reads the request out in one turn; only the person's next turn may answer it. */
  async function readOutSpokenDecision(requestId: string) {
    const { createVoiceSpokenDecisionLedger, resolveVoiceSpokenDecisionRequestKey } = await import('@/sync/ops/actions/voiceActionApprovalAuthority');
    const ledger = createVoiceSpokenDecisionLedger();
    const requestTurn = ledger.beginPersonTurn();
    const key = resolveVoiceSpokenDecisionRequestKey('session.user_action.answer', { sessionId: 's1', requestId },
      homeA)!;
    ledger.recordRequestObserved(key);
    ledger.markReadoutBegun();
    return { ledger, key, requestTurn, replyTurn: ledger.beginPersonTurn() };
  }

  it.each([
    { name: 'announced and enabled', announced: true, enabled: true },
    { name: 'unannounced', announced: false, enabled: true },
    { name: 'disabled', announced: true, enabled: false },
  ])('keeps the active turn’s authority for a permission ($name)', async ({ announced, enabled }) => {
    account.replaceVoice({ ...storage.getState().settings.voice, canApproveRequests: enabled });
    state = storage.getState();
    state.sessions.s1.agentState.requests = {
      currentRequest: { id: 'currentRequest', tool: 'Bash', kind: 'permission', arguments: { command: 'true' } },
    };
    sessionDetailReplies.set('s1', createSessionFixture({ ...state.sessions.s1, agentState: state.sessions.s1.agentState }));
    daemonRpc.mockImplementation(async request => {
      if (request.method === RPC_METHODS.SESSION_PERMISSION_RESPOND) return { ok: true };
      throw new Error(`Unexpected Voice RPC: ${request.method}`);
    });
    const { createVoiceSpokenDecisionLedger } = await import('@/sync/ops/actions/voiceActionApprovalAuthority');
    const ledger = createVoiceSpokenDecisionLedger();
    const requestTurn = ledger.beginPersonTurn();
    if (announced) ledger.recordRequestObserved('permission:s1:currentRequest');
    const { resetVoiceSessionStoreForTests, setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
    setVoiceSessionSnapshot({ adapterId: 'local_conversation', sessionId: 'permission-call',
      status: 'connected', mode: 'listening', canStop: true });
    onTestFinished(resetVoiceSessionStoreForTests);
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1', decisionLedger: ledger,
      currentSessionAddress: { serverId: homeA, sessionId: 's1' }, playHostText: async () => ({ status: 'completed' }) });
    const input = { sessionId: 's1', requestId: 'currentRequest', decision: 'allow' };
    const effect = { actionId: 'session.permission.respond', input };
    for (const turnOrigin of ['synthetic', 'before_person_input'] as const) {
      const refusal = JSON.parse(await tools.action_execute!(effect, {
        serverId: homeA, callId: turnOrigin, turnOrigin, personTurnSeq: requestTurn,
      }));
      expect(refusal, 'Voice must preserve the turn refusal').toMatchObject({ ok: false, errorCode: 'present_user_required' });
      expect(daemonRpc).not.toHaveBeenCalled();
      expect(state.sessions.s1.agentState.requests.currentRequest).toBeDefined();
      const { resolveVoiceToolResultHumanSummary } = await import('@/voice/context/resolveVoiceToolResultHumanSummary');
      const { t } = await import('@/text');
      expect(resolveVoiceToolResultHumanSummary({
        toolName: 'session_permission_respond', toolInput: input, toolResult: refusal,
        shareFilePaths: false, shareSessionSummary: false,
      })).toBe(t('voiceSurface.approvalTapRequired'));
    }
    const refusal = JSON.parse(await tools.action_execute!(effect, {
      serverId: homeA, callId: 'earlier-turn', turnOrigin: 'person', personTurnSeq: requestTurn,
    }));
    expect(refusal).toMatchObject({ ok: false, errorCode: 'spoken_decision_required' });
    expect(daemonRpc).not.toHaveBeenCalled();
    if (!announced || !enabled) {
      expect(refusal.details?.nextStep).toBe('Nothing was decided. Ask the person to answer the permission request on the Session’s card.');
      return;
    }
    expect(refusal.details?.nextStep).toBe('Nothing was decided. Ask the person this permission question again now, and wait for the answer.');
    ledger.markReadoutBegun();
    ledger.markReadoutFinished();
    const response = JSON.parse(await tools.action_execute!(effect, {
      serverId: homeA, callId: 'person-turn', turnOrigin: 'person', personTurnSeq: ledger.beginPersonTurn(),
    }));
    expect(response, JSON.stringify(response)).toMatchObject({ ok: true });
    expect(daemonRpc.mock.calls.map(([request]) => request)).toEqual([
      expect.objectContaining({ sessionId: 's1', method: RPC_METHODS.SESSION_PERMISSION_RESPOND,
        payload: expect.objectContaining({ id: 'currentRequest', approved: true }) }),
    ]);
  });

  it.each([
    { name: 'person answer', tool: 'named', decision: 'reject', enabled: true, origin: 'person', playback: 'completed', expected: 'done' },
    { name: 'consequential complete', tool: 'generic', decision: 'approve', enabled: true, origin: 'person', playback: 'completed', expected: 'done' },
    { name: 'consequential cancel', tool: 'named', decision: 'approve', enabled: true, origin: 'person', playback: 'cancelled', expected: 'withdrawn' },
    { name: 'OFF', tool: 'generic', decision: 'approve', enabled: false, origin: 'person', playback: 'completed', expected: 'approval' },
    { name: 'named OFF', tool: 'named', decision: 'approve', enabled: false, origin: 'person', playback: 'completed', expected: 'approval' },
    { name: 'app turn', tool: 'named', decision: 'approve', enabled: true, origin: 'synthetic', playback: 'completed', expected: 'refused' },
    { name: 'initial turn', tool: 'named', decision: 'approve', enabled: true, origin: 'before_person_input', playback: 'completed', expected: 'refused' },
    { name: 'End', tool: 'generic', decision: 'approve', enabled: true, origin: 'person', playback: 'end', expected: 'cancelled' },
  ] as const)('uses shared spoken confirmation for a question answer ($name)', async scenario => {
    account.replaceVoice({ ...storage.getState().settings.voice, canApproveRequests: scenario.enabled });
    account.replaceSettings(settingsParse({ ...storage.getState().settings, actionsSettingsV1: { v: 1 } }));
    state = storage.getState();
    state.sessions.s1.agentState.requests = {
      req_plan: { id: 'req_plan', tool: 'ExitPlanMode', kind: 'user_action', arguments: {} },
    };
    sessionDetailReplies.set('s1', createSessionFixture({ ...state.sessions.s1, agentState: state.sessions.s1.agentState }));
    daemonRpc.mockImplementation(async request => {
      if (request.method === RPC_METHODS.SESSION_USER_ACTION_ANSWER) return { ok: true };
      throw new Error(`Unexpected Voice daemon RPC: ${request.method}`);
    });
    const { setVoiceSessionSnapshot, resetVoiceSessionStoreForTests } = await import('@/voice/session/voiceSessionStore');
    setVoiceSessionSnapshot({ adapterId: 'local_conversation', sessionId: 'answer-call',
      status: 'connected', mode: 'listening', canStop: true });
    let readBack = false;
    const spoken = await readOutSpokenDecision('req_plan');
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1', decisionLedger: spoken.ledger, playHostText: async ({ text }) => {
      expect(text).toBeTruthy();
      expect(daemonRpc).not.toHaveBeenCalled();
      readBack = true;
      if (scenario.playback === 'end') resetVoiceSessionStoreForTests();
      return { status: scenario.playback === 'cancelled' ? 'cancelled' as const : 'completed' as const };
    } });
    const input = { decision: scenario.decision };
    const context = { callId: 'spoken-answer', turnOrigin: scenario.origin, personTurnSeq: spoken.replyTurn };
    try {
      const response = JSON.parse(await (scenario.tool === 'named'
        ? tools.answerUserActionRequest(input, context)
        : tools.action_execute!({ actionId: 'session.user_action.answer', input }, context)));
      const result = scenario.tool === 'generic' && response.ok ? { ok: true, ...response.result } : response;
      expect(readBack, JSON.stringify(response)).toBe(scenario.enabled && scenario.origin === 'person' && scenario.decision === 'approve');
      if (scenario.expected === 'done') {
        expect(result, JSON.stringify(response)).toMatchObject({ ok: true, status: 'done', sessionId: 's1', requestId: 'req_plan' });
        expect(daemonRpc.mock.calls.map(([request]) => request)).toEqual([{
          serverUrl: homeUrlA, sessionId: 's1', method: RPC_METHODS.SESSION_USER_ACTION_ANSWER,
          payload: { id: 'req_plan', approved: scenario.decision === 'approve', answeringClientCategory: undefined },
        }]);
        expect(artifactCreateRequests).not.toHaveBeenCalled();
      } else {
        expect(result, JSON.stringify(response)).toMatchObject(scenario.expected === 'approval'
          ? { ok: true, kind: 'approval_request_created', actionId: 'session.user_action.answer' }
          : { ok: false, errorCode: ({ refused: 'present_user_required', withdrawn: 'approval_canceled', cancelled: 'cancelled' } as const)[scenario.expected] });
        if (scenario.expected === 'approval') {
          const { isVoiceActionApprovalPending, splitVoiceApprovalAsk } = await import('@/sync/ops/actions/voiceActionApprovalAuthority');
          const { ActionApprovalRequestCreatedResultSchema, ActionExecuteResultSchema } =
            await import('@happier-dev/protocol/actions/actionExecutionResult');
          expect(isVoiceActionApprovalPending(response)).toBe(true);
          expect(splitVoiceApprovalAsk(response).ask.voiceApprovalGuidance).toBe('tap_required');
          if (scenario.tool === 'generic') {
            const canonical = ActionExecuteResultSchema.parse(splitVoiceApprovalAsk(response).body);
            expect(ActionApprovalRequestCreatedResultSchema.parse(canonical.ok ? canonical.result : undefined))
              .toMatchObject({ kind: 'approval_request_created', actionId: 'session.user_action.answer' });
          }
          expect(artifactCreateRequests).toHaveBeenCalledOnce();
        }
        expect(daemonRpc).not.toHaveBeenCalled();
        expect(state.sessions.s1.agentState.requests.req_plan).toBeDefined();
      }
    } finally { resetVoiceSessionStoreForTests(); }
  });

  it.each([
    ['run', 'approve'], ['run', 'reject'], ['realtime', 'approve'], ['realtime', 'reject'],
  ] as const)('waits for a tap before answering a coding Session question (%s, %s)', async (surface, decision) => {
    account.replaceVoice({ ...storage.getState().settings.voice, canApproveRequests: false });
    account.replaceSettings(settingsParse({ ...storage.getState().settings, actionsSettingsV1: { v: 1 } }));
    const agentState = { ...storage.getState().sessions.s1.agentState, requests: {
      req_plan: { id: 'req_plan', tool: 'ExitPlanMode', kind: 'user_action' as const, arguments: {} },
    } };
    storage.getState().sessions.s1.agentState = agentState;
    sessionDetailReplies.set('s1', createSessionFixture({ ...storage.getState().sessions.s1, agentState }));
    const { executeOwnMachineApprovalDecisionBoundary } = await import('@/dev/testkit/harness/approvalInbox');
    const answer = vi.fn(async () => ({ ok: true }));
    const machineId = storage.getState().sessions.s1.metadata!.machineId!;
    const http = account.request.getMockImplementation()!;
    account.request.mockImplementation(async (request, init) => {
      if (new URL(String(request)).pathname !== '/v1/actions/approval.request.decide') return http(request, init);
      return Response.json(await executeOwnMachineApprovalDecisionBoundary({
        serverId: homeA, machineId, body: JSON.parse(String(init?.body)), signal: init?.signal, sessionUserActionAnswer: answer,
      }));
    });
    const { setVoiceSessionSnapshot, resetVoiceSessionStoreForTests } = await import('@/voice/session/voiceSessionStore');
    setVoiceSessionSnapshot({ adapterId: 'local_conversation', sessionId: 'answer-tap',
      status: 'connected', mode: 'listening', canStop: true });
    onTestFinished(resetVoiceSessionStoreForTests);
    const { createRealtimeToolBarrierForVoiceHandlers } = await import('./defaultRealtimeToolBarrier');
    const spoken = await readOutSpokenDecision('req_plan');
    const barrier = createRealtimeToolBarrierForVoiceHandlers({
      handlers: createVoiceToolHandlers({ resolveSessionId: () => 's1', currentServerId: homeA, decisionLedger: spoken.ledger }),
      readRedactionPrefs: () => ({ shareFilePaths: false, shareSessionSummary: false, sharePermissionRequests: false }),
      submitResults: async () => {},
      continueResponse: async () => {},
    });
    const input = { sessionId: 's1', requestId: 'req_plan', decision: 'approve' };
    const effect = { actionId: 'session.user_action.answer', input } as const;
    const waiting = createDeferred<void>();
    if (surface === 'realtime') account.artifacts.afterNextCreate(async () => { waiting.resolve(); });
    const controller = new AbortController();
    const pending = surface === 'run'
      ? executeReverseVoiceAction(effect.actionId, effect.input, 'tap-answer-run', 'person', controller.signal, spoken.key, async () => {
        waiting.resolve();
        return { status: 'completed' };
      })
      : barrier.run({ responseId: 'tap-answer', turnOrigin: 'person', personTurnSeq: spoken.replyTurn, calls: [
        { v: 1, responseId: 'tap-answer', callId: 'answer', order: 0, toolName: 'action_execute', arguments: effect },
        { v: 1, responseId: 'tap-answer', callId: 'send', order: 1, toolName: 'sendSessionMessage',
          arguments: { sessionTitle: 'S2 summary', sessionId: 's2', message: 'Continue after approval' } },
      ] });
    try {
      const beforeTap = await Promise.race([waiting.promise, pending]);
      if (surface === 'run') expect(beforeTap).toBeUndefined();
      const { ApprovalRequestSchema } = await import('@happier-dev/protocol/approvals/approvalRequestV1');
      const approvals = account.artifacts.list().filter(row =>
        ApprovalRequestSchema.safeParse(JSON.parse(account.artifacts.readPlainBody(row.id) ?? 'null')).success);
      expect(approvals, JSON.stringify(beforeTap)).toHaveLength(1);
      expect(answer).not.toHaveBeenCalled();
      expect(daemonRpc).not.toHaveBeenCalled();
      expect(pendingEnqueue).not.toHaveBeenCalled();
      const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
      const result = await createDefaultActionExecutor().execute('approval.request.decide', {
        artifactId: approvals[0].id, decision,
      }, { surface: 'ui', serverId: homeA });
      expect(result, JSON.stringify(result)).toMatchObject({
        ok: true, result: { status: decision === 'approve' ? 'executed' : 'rejected' },
      });
      const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
      publishHomeAccountChange(homeA, [approvals[0].id], { changeKinds: ['artifact'] });
      const outcome = await pending;
      if ('execution' in outcome) {
        expect(outcome.execution).toMatchObject(decision === 'approve' ? { ok: true } : { ok: false });
      } else {
        expect(outcome.results[0]).toMatchObject({ status: 'success', output: { ok: true, result: {
          kind: 'approval_request_created', artifactId: approvals[0].id,
        } } });
      }
      expect(answer).toHaveBeenCalledTimes(decision === 'approve' ? 1 : 0);
      if (decision === 'approve') expect(answer).toHaveBeenCalledWith(expect.objectContaining(input));
      expect(pendingEnqueue).not.toHaveBeenCalled();
    } finally {
      controller.abort();
      barrier.dispose();
      account.request.mockImplementation(http);
    }
  });

  it.each([
    { scenario: 'accepted with a lead', hasLead: true, refused: false },
    { scenario: 'refused with a lead', hasLead: true, refused: true },
    { scenario: 'accepted without a lead', hasLead: false, refused: false },
    { scenario: 'walk on another Home', hasLead: true, refused: false, crossHome: true },
    { scenario: 'single question on another Home', hasLead: true, refused: false, crossHome: true, single: true },
    { scenario: 'single question when its lead line fails', hasLead: true, refused: false, crossHome: true, single: true, writeFails: true },
  ])('records confirmed Voice helper answers ($scenario)', async ({ hasLead, refused, crossHome, single, writeFails }) => {
    account.replaceVoice({ ...storage.getState().settings.voice, canApproveRequests: true,
      privacy: { ...storage.getState().settings.voice.privacy, sharePermissionRequests: true, shareToolNames: true, shareToolArgs: true } });
    account.replaceSettings(settingsParse({ ...storage.getState().settings, actionsSettingsV1: { v: 1 } }));
    const { buildInboxSessionPresentation } = await import('@/activity/presentation/buildInboxSessionPresentation');
    const { buildSessionActivityAttention } = await import('@/activity/attention/buildSessionActivityAttention');
    const { buildActivityOverviewFromCandidates } = await import('@/activity/attention/buildActivityOverviewSnapshot');
    const { buildInboxWorkGroups } = await import('@/activity/presentation/buildInboxWorkGroups');
    const { buildInboxItems } = await import('@/components/inbox/inboxItems');
    const { createInboxAttentionFixture } = await import('@/dev/testkit/fixtures/inboxFixtures');
    const { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } =
      await import('@/sync/domains/scope/serverCredentialAccountScope');
    const { registerMountedInboxReadOwner } = await import('@/sync/ops/actions/mountedWorkReadAction');
    const { createVoiceSpokenDecisionLedger } = await import('@/sync/ops/actions/voiceActionApprovalAuthority');
    const { setVoiceSessionSnapshot, resetVoiceSessionStoreForTests } = await import('@/voice/session/voiceSessionStore');
    const { createActionExecuteFailureError } = await import('@happier-dev/protocol/actions/actionExecutionResult');
    const { Modal } = await import('@/modal');
    const { questionSet } = await import('@/components/tools/renderers/workflow/questionSet');
    onTestFinished(questionSet.close);
    const show = vi.fn((_config: unknown) => 'check-window');
    onTestFinished(Modal.registerProvider({ showModal: show, hideModal: () => {},
      hideAllModals: () => {}, updateCustomModalProps: () => {} }));
    setVoiceSessionSnapshot({ adapterId: 'local_conversation', sessionId: 'questions-call',
      status: 'connected', mode: 'listening', canStop: true });
    onTestFinished(resetVoiceSessionStoreForTests);
    const boundHome = await resolveServerCredentialAccountScope(homeA);
    const boundOther = await resolveServerCredentialAccountScope(homeB);
    if (boundHome.kind !== 'bound' || boundOther.kind !== 'bound') throw new Error('Review Homes must be signed in');
    const { scope } = captureServerCredentialAccountScopeLifetime(boundHome);
    const { scope: otherScope } = captureServerCredentialAccountScopeLifetime(boundOther);
    const answerHome = crossHome ? homeB : homeA;
    const answerOrigin = crossHome ? 'https://server-b.test' : homeUrlA;
    const helperId = crossHome ? 'remote-helper' : 's1';
    const leadId = crossHome ? 'remote-lead' : 's2';
    if (crossHome) {
      expect(getActiveServerSnapshot().serverId).toBe(homeA);
      expect(answerHome).not.toBe(homeA);
      const { saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
      saveAccountSettings(otherScope, storage.getState().settings, 1);
    }
    const now = Date.now();
    const ask = (question: string, createdAt: number) => ({
      tool: 'AskUserQuestion', arguments: { questions: [{ question, options: [{ label: 'Blue' }, { label: 'Red' }] }] },
      kind: 'user_action' as const, createdAt, questionV1: { mode: 'wait' as const, lasting: false },
    });
    const sessions = [
      createSessionFixture({ ...storage.getState().sessions.s1, id: helperId, serverId: answerHome, activeAt: now,
        manager: hasLead ? { sessionId: leadId } : null,
        agentState: { requests: { first: ask('First question?', now - 5), second: ask('Second question?', now - 3) } },
        pendingUserActionRequestCount: 2 }),
      createSessionFixture({ ...storage.getState().sessions.s2, id: leadId, serverId: answerHome, presence: 'online', activeAt: now,
        // Older than the second question, and still with the lead.
        agentState: { requests: { third: ask('Third question?', now - 2),
          held: { ...ask('Held question?', now - 4), currentHandler: { kind: 'session' as const, sessionId: leadId } } } }, pendingUserActionRequestCount: 2 }),
      ...(!crossHome ? [createSessionFixture({ id: 's-private', serverId: homeB, active: true, activeAt: now,
        agentState: { requests: { private: ask('Other Home private text?', now - 1) } }, pendingUserActionRequestCount: 1 })] : []),
    ];
    for (const session of sessions) {
      storage.getState().sessions[session.id] = session;
      sessionDetailReplies.set(session.id, session);
    }
    const setReminder = vi.fn<import('@/hooks/inbox/useInboxModel').InboxModel['setReminder']>().mockResolvedValue(undefined);
    const order = 'oldest' as const;
    onTestFinished(registerMountedInboxReadOwner({ scope, isCurrent: () => true, read: () => {
      const overview = buildActivityOverviewFromCandidates(sessions.map(session => buildSessionActivityAttention({ session, nowMs: Date.now() })));
      const sessionPresentation = buildInboxSessionPresentation({ overview, order });
      const workGroups = buildInboxWorkGroups({ order, sessionEntries: sessionPresentation.sessionsNeedingAttention,
        workflowRuns: [], automationRuns: [], automationServerId: null, openApprovals: [], stalledSessions: [],
        landings: [], snoozed: [], resolveSession: () => null, resolveOriginRunId: () => null });
      const items = buildInboxItems({ order, workGroups, sessionPresentation, accountServerId: homeA,
        workflowServerId: null, notices: [] });
      return {
      liveItemsIncomplete: false,
      model: { ...createInboxAttentionFixture(homeA), order, items, sessionPresentation, workGroups,
        sessionCandidates: overview.candidates,
        source: { isDataReady: true, activeServerId: homeA, sessionsById: Object.fromEntries(sessions.map(session => [session.id, session])),
          audienceScopes: new Map([[homeA, scope], [homeB, otherScope]]), sessionListRowsByServerId: {},
          personalSessionListMembershipByServerId: { [answerHome]: [helperId, leadId] },
          ordinarySessionListMembershipByServerId: {}, sessionListIndexByServerId: {}, concurrentSessionListCacheByServerId: {} },
        hasContent: true, hasPrimaryAttention: true, showCaughtUp: false, spansHomes: false, isLoading: false,
        openApprovals: [], openUsageNotices: [], friendRequests: [], actionOperationEntries: [], pendingReadKeys: new Set(),
        targetBySessionAddress: new Map(), readUnavailableReasonBySessionAddress: new Map(), markAllReadUnavailableReason: null,
        markAllPending: false, markRead: async () => new Map(), resolveActionOperation: () => {}, dismissFailedReceipt: () => {},
        invokePluginSessionControl: async () => ({ kind: 'unavailable' }), dismissUsageNotice: async () => {},
        confirmMachineSignIn: async () => { throw new Error('Unexpected sign-in'); }, settle: async () => {}, setReminder,
        sharedCauses: [],
      },
      };
    } }));
    daemonRpc.mockImplementation(async request => {
      if (request.method === RPC_METHODS.SESSION_USER_ACTION_ANSWER) {
        return refused ? { ok: false, errorCode: 'permission_request_not_found' } : { ok: true };
      }
      throw new Error(`Unexpected Voice RPC: ${request.method}`);
    });
    // Observe the lead's actual persisted transcript event at the Home HTTP boundary.
    const writes: Array<{ url: string; localId: string; event: ReturnType<typeof readSessionWorkEventV1> }> = [];
    const http = account.request.getMockImplementation()!;
    const localId = `${SESSION_WORK_EVENT_LOCAL_ID_PREFIX}answered:${helperId}:first:${now - 5}`;
    account.request.mockImplementation(async (request, init) => {
      const url = new URL(String(request));
      if (url.pathname.includes('/messages/by-local-id/')) return Response.json({}, { status: 404 });
      if (init?.method === 'POST' && /^\/v2\/sessions\/[^/]+\/messages$/.test(url.pathname)) {
        const body = JSON.parse(String(init.body)) as { localId: string; content: unknown };
        const content = StrictSessionStoredMessageContentEnvelopeSchema.parse(body.content);
        const record = content.t === 'plain' ? RawRecordSchema.parse(content.v) : null;
        const event = record?.role === 'agent' && record.content.type === 'event' ? readSessionWorkEventV1(record.content.data) : null;
        writes.push({ url: url.href, localId: body.localId, event });
        if (writeFails) return Response.json({ error: 'unavailable' }, { status: 503 });
        return Response.json({ didWrite: true, message: { id: 'work-event', seq: 1, localId: body.localId, createdAt: now } });
      }
      return http(request, init);
    });
    onTestFinished(() => { account.request.mockImplementation(http); });
    const ledger = createVoiceSpokenDecisionLedger();
    const assertAnswerAndLine = async () => {
      expect(daemonRpc.mock.calls.map(([request]) => request)).toEqual([
        expect.objectContaining({ serverUrl: answerOrigin, sessionId: helperId, method: RPC_METHODS.SESSION_USER_ACTION_ANSWER,
          payload: expect.objectContaining({ id: 'first', answers: expect.objectContaining({ 'First question?': ['Blue'] }) }) }),
      ]);
      expect(getActiveServerSnapshot().serverId).toBe(homeA);
      await vi.waitFor(() => expect(writes).toEqual([{
        url: `${answerOrigin}/v2/sessions/${leadId}/messages`, localId,
        event: expect.objectContaining({
          kind: 'answered', accountId: crossHome ? otherScope.accountId : scope.accountId, requestId: 'first',
          helpers: [expect.objectContaining({ sessionId: helperId })],
        }),
      }]));
    };
    if (single) {
      const tools = createVoiceToolHandlers({ resolveSessionId: () => helperId, currentServerId: homeA, decisionLedger: ledger });
      const result = JSON.parse(await tools.answerUserActionRequest({
        requestId: 'first', answers: [{ question: 'First question?', values: ['Blue'] }],
      }, { serverId: answerHome, callId: 'single-answer', turnOrigin: 'person', personTurnSeq: ledger.beginPersonTurn() }));
      expect(result).toMatchObject({ ok: true, status: 'done' });
      await assertAnswerAndLine();
      return;
    }
    const connect = () => createVoiceToolHandlers({ resolveSessionId: () => null, currentServerId: homeA, decisionLedger: ledger });
    let tools = connect();
    let call = 0;
    const review = async (input: unknown, personTurnSeq = ledger.beginPersonTurn()) => JSON.parse(await tools.action_execute!({
      actionId: 'ui.voice_global.questions.review', input,
    }, { serverId: homeA, callId: `review-${++call}`, turnOrigin: 'person', personTurnSeq }));
    const first = await review({ operation: 'start' });
    expect(first).toMatchObject({ ok: true, result: { status: 'question', privateCount: crossHome ? 0 : 1 } });
    expect(JSON.stringify(first)).not.toContain('Other Home private text?');
    expect(JSON.stringify(first)).toContain('First question?');
    ledger.markReadoutBegun();
    const earlyTurn = ledger.beginPersonTurn();
    const firstAnswer = { operation: 'propose', answers: [{ question: 'First question?', values: ['Blue'] }] };
    const interrupted = await review(firstAnswer, earlyTurn);
    expect(interrupted).toMatchObject({
      ok: false, errorCode: 'spoken_decision_required', details: { nextStep: first.result.question },
    });
    const { resolveSpokenActionOutcome } = await import('@/voice/context/spokenActionOutcome');
    expect(resolveSpokenActionOutcome({ t: 'reviewMyQuestions', args: firstAnswer, result: interrupted })).toBeNull();
    ledger.markReadoutFinished();
    await expect(review(firstAnswer, earlyTurn)).resolves.toMatchObject({ ok: false, errorCode: 'spoken_decision_required' });
    expect(daemonRpc).not.toHaveBeenCalled();
    // "Go through my questions" while one is open and unanswered reads that one again.
    await expect(review({ operation: 'start' })).resolves.toEqual(first);
    ledger.markReadoutFinished();
    const aroundReview = await createVoiceToolHandlers({ resolveSessionId: () => helperId, currentServerId: homeA, decisionLedger: ledger })
      .answerUserActionRequest!({ requestId: 'first',
      answers: [{ question: 'First question?', values: ['Blue'] }] },
    { serverId: answerHome, callId: 'around-review', turnOrigin: 'person', personTurnSeq: ledger.beginPersonTurn() });
    expect(JSON.parse(aroundReview)).toMatchObject({ ok: false, errorCode: 'spoken_decision_required' });
    expect(aroundReview).toContain('reviewMyQuestions');
    expect(daemonRpc).not.toHaveBeenCalled();
    await expect(review({ operation: 'propose', answers: [{ question: 'First question?', values: ['Blue'] }] }))
      .resolves.toMatchObject({ ok: true, result: { status: 'confirmation' } });
    expect(daemonRpc).not.toHaveBeenCalled();
    ledger.markReadoutFinished();
    const restartedTurn = ledger.beginPersonTurn();
    await expect(review({ operation: 'start' }, restartedTurn))
      .resolves.toMatchObject({ ok: true, result: { status: 'confirmation' } });
    expect(ledger.snapshotPendingReadout().size).toBe(1);
    await expect(review({ operation: 'confirm' }, restartedTurn))
      .resolves.toMatchObject({ ok: false, errorCode: 'spoken_decision_required' });
    expect(daemonRpc).not.toHaveBeenCalled();
    ledger.markReadoutFinished();
    const confirmationTurn = ledger.beginPersonTurn();
    const second = await review({ operation: 'confirm' }, confirmationTurn);
    if (refused) {
      expect(second).toMatchObject({ ok: false, errorCode: 'permission_request_not_found' });
      expect(daemonRpc).toHaveBeenCalledOnce();
      expect(writes).toEqual([]);
      return;
    }
    expect(JSON.stringify(second)).toContain('Second question?');
    if (crossHome) {
      await assertAnswerAndLine();
      return;
    }
    ledger.markReadoutBegun();
    tools = connect();
    const repeated = await review({ operation: 'confirm' }, confirmationTurn);
    expect(JSON.stringify(repeated)).not.toContain('Second question?');
    const third = await review({ operation: 'skip' });
    expect(JSON.stringify(third)).toContain('Third question?');
    ledger.markReadoutFinished();
    await expect(review({ operation: 'skip' }))
      .resolves.toMatchObject({ ok: true, result: { status: 'finished', sent: 1, waiting: 0, open: 3, privateCount: 1 } });
    const passHeldOn = (holder: { kind: 'session'; sessionId: string } | { kind: 'person' }) => {
      sessions[1] = createSessionFixture({ ...sessions[1], agentState: { requests: { third: ask('Third question?', now - 2),
        held: { ...ask('Held question?', now - 4), currentHandler: holder } } } });
      storage.getState().sessions[leadId] = sessions[1];
      sessionDetailReplies.set(leadId, sessions[1]);
    };
    passHeldOn({ kind: 'person' });
    expect(JSON.stringify(await review({ operation: 'start' }))).toContain('Held question?');
    ledger.markReadoutFinished();
    await expect(review({ operation: 'skip' })).resolves.toMatchObject({ ok: true, result: { status: 'finished', open: 4 } });
    passHeldOn({ kind: 'session', sessionId: leadId });
    // No question is open now, so there is nothing to wait for.
    await expect(review(firstAnswer)).resolves.toMatchObject({ ok: false, errorCode: 'action_unavailable' });
    const { createRealtimeToolBarrierForVoiceHandlers } = await import('./defaultRealtimeToolBarrier');
    const barrier = createRealtimeToolBarrierForVoiceHandlers({
      handlers: tools,
      readRedactionPrefs: () => ({ shareFilePaths: false, shareSessionSummary: true, sharePermissionRequests: false }),
      submitResults: async () => {},
      continueResponse: async () => {},
    });
    const check = (responseId: string, callId: string) => ({
      v: 1 as const, responseId, callId, toolName: 'action_execute', order: 0,
      arguments: { actionId: 'ui.voice_global.questions.review', input: { operation: 'check' } },
    });
    const beforeWindow = show.mock.calls.length;
    try {
      const result = await barrier.run({ responseId: 'check-and-send', turnOrigin: 'person',
        personTurnSeq: ledger.beginPersonTurn(), calls: [
          check('check-and-send', 'check'),
          { v: 1, responseId: 'check-and-send', callId: 'send', order: 1, toolName: 'sendSessionMessage',
            arguments: { sessionTitle: 'Second', message: 'Run checks', reply: 'none' } },
        ],
      });
      expect(result.results).toEqual([
        expect.objectContaining({ callId: 'check', status: 'success' }),
        expect.objectContaining({ callId: 'send', status: 'cancelled' }),
      ]);
      expect(show).toHaveBeenCalledTimes(beforeWindow + 1);
      expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ props: expect.objectContaining({ view: 'check' }) }));
      const fresh = await barrier.run({ responseId: 'fresh-check', turnOrigin: 'person',
        personTurnSeq: ledger.beginPersonTurn(), calls: [check('fresh-check', 'fresh')] });
      expect(fresh.results).toEqual([expect.objectContaining({ callId: 'fresh', status: 'success' })]);
    } finally { barrier.dispose(); }
    const replaceSecond = (text: string, createdAt: number) => {
      const session = sessions[0];
      sessions[0] = createSessionFixture({ ...session, agentState: { requests: { second: ask(text, createdAt) } } });
      storage.getState().sessions.s1 = sessions[0];
      sessionDetailReplies.set('s1', sessions[0]);
    };
    replaceSecond('Reopened question?', now + 1);
    expect(JSON.stringify(await review({ operation: 'start' }))).toContain('Reopened question?');
    ledger.markReadoutFinished();
    await expect(review({ operation: 'propose', answers: [{ question: 'Reopened question?', values: ['Blue'] }] }))
      .resolves.toMatchObject({ ok: true, result: { status: 'confirmation' } });
    ledger.markReadoutFinished();
    replaceSecond('Replacement question?', now + 2);
    const replaced = await review({ operation: 'confirm' });
    expect(replaced).toMatchObject({ ok: true, result: { status: 'question', replaced: true } });
    expect(JSON.stringify(replaced)).toContain('Replacement question?');
    ledger.markReadoutFinished();
    await expect(review({ operation: 'propose', answers: [{ question: 'Replacement question?', values: ['Red'] }] }))
      .resolves.toMatchObject({ ok: true, result: { status: 'confirmation' } });
    await expect(review({ operation: 'check' })).resolves.toMatchObject({ ok: true, result: { status: 'check' } });
    expect(questionSet.readState().entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ member: expect.objectContaining({ request: expect.objectContaining({ id: 'second', createdAt: now + 2 }) }), words: ['Red'] }),
    ]));
    replaceSecond('Reminder question?', now + 3);
    expect(JSON.stringify(await review({ operation: 'start' }))).toContain('Reminder question?');
    ledger.markReadoutFinished();
    await expect(review({ operation: 'later' })).resolves.toMatchObject({ ok: true, result: { status: 'ask_when' } });
    expect(setReminder).not.toHaveBeenCalled();
    const remindAt = now + 60_000;
    setReminder.mockRejectedValueOnce(createActionExecuteFailureError({
      ok: false, errorCode: 'session_unavailable', error: 'session_unavailable',
    }));
    await expect(review({ operation: 'later', remindAt })).resolves.toMatchObject({ ok: false, errorCode: 'session_unavailable' });
    await expect(review({ operation: 'later', remindAt })).resolves.toMatchObject({ ok: true, result: { status: 'finished' } });
    expect(setReminder).toHaveBeenLastCalledWith(expect.objectContaining({ id: 's1', serverId: homeA }), remindAt, undefined);
    expect(daemonRpc.mock.calls.map(([request]) => request)).toEqual([
      expect.objectContaining({ serverUrl: homeUrlA, sessionId: 's1', method: RPC_METHODS.SESSION_USER_ACTION_ANSWER,
        payload: expect.objectContaining({ id: 'first', answers: expect.objectContaining({ 'First question?': ['Blue'] }) }) }),
    ]);
    if (hasLead) {
      await vi.waitFor(() => expect(writes).toEqual([{
        url: `${homeUrlA}/v2/sessions/s2/messages`, localId,
        event: expect.objectContaining({
          kind: 'answered', accountId: 'account-a', requestId: 'first',
          helpers: [expect.objectContaining({ sessionId: 's1' })],
        }),
      }]));
    } else {
      expect(writes).toEqual([]);
    }

    // Two Sessions ask the same thing: each question and its confirmation say whose it is, and only then.
    const title = (index: number, summaryText: string) => ({ ...sessions[index].metadata!, summary: { text: summaryText, updatedAt: now }, summaryText });
    const askBoth = (cedar: string, willow: string, createdAt: number) => {
      for (const [index, id, text, name] of [[0, 'same-cedar', cedar, 'Cedar relay'], [1, 'same-willow', willow, 'Willow docs']] as const) {
        const session = createSessionFixture({ ...sessions[index], metadata: title(index, name),
          agentState: { requests: { [id]: ask(text, createdAt + index) } }, pendingUserActionRequestCount: 1 });
        sessions[index] = session;
        storage.getState().sessions[session.id] = session;
        sessionDetailReplies.set(session.id, session);
      }
    };
    const shareTitles = (shareSessionSummary: boolean) => account.replaceVoice({ ...storage.getState().settings.voice,
      privacy: { ...storage.getState().settings.voice.privacy, shareSessionSummary } });
    const answer = async (question: string, value: string) => {
      ledger.markReadoutFinished();
      const confirmation = await review({ operation: 'propose', answers: [{ question, values: [value] }] });
      ledger.markReadoutFinished();
      return { confirmation, next: await review({ operation: 'confirm' }) };
    };
    shareTitles(true);
    daemonRpc.mockClear();
    askBoth('Which color?', 'Which color?', now + 10);
    expect(await review({ operation: 'start' })).toMatchObject({ ok: true, result: { status: 'question', session: 'Cedar relay' } });
    const cedar = await answer('Which color?', 'Blue');
    expect(cedar.confirmation).toMatchObject({ ok: true, result: { status: 'confirmation', session: 'Cedar relay' } });
    // The first one is answered and gone, but the person has just heard the same words.
    expect(cedar.next).toMatchObject({ ok: true, result: { status: 'question', session: 'Willow docs' } });
    const willow = await answer('Which color?', 'Red');
    expect(willow.confirmation).toMatchObject({ ok: true, result: { status: 'confirmation', session: 'Willow docs' } });
    expect(daemonRpc.mock.calls.map(([request]) => [request.sessionId, (request.payload as { answers: unknown }).answers])).toEqual([
      ['s1', expect.objectContaining({ 'Which color?': ['Blue'] })],
      ['s2', expect.objectContaining({ 'Which color?': ['Red'] })],
    ]);
    askBoth('Which font?', 'Which size?', now + 20);
    const onlyOne = await review({ operation: 'start' });
    expect(JSON.stringify(onlyOne)).toContain('Which font?');
    expect(onlyOne.result).not.toHaveProperty('session');
    await review({ operation: 'skip' });
    await review({ operation: 'skip' });
    shareTitles(false);
    askBoth('Which icon?', 'Which icon?', now + 30);
    const unnamed = await review({ operation: 'start' });
    expect(JSON.stringify(unnamed)).toContain('Which icon?');
    expect(JSON.stringify(unnamed)).not.toContain('Cedar relay');
  });

  it.each([
    { tool: 'named', staleId: undefined, reuse: false },
    { tool: 'generic', staleId: undefined, reuse: false },
    { tool: 'generic', staleId: 'old', reuse: false },
    { tool: 'generic', staleId: 'old', reuse: true },
  ] as const)('binds a spoken answer to the exact question ($tool, requestId=$staleId, reused=$reuse)', async ({ tool, staleId, reuse }) => {
    account.replaceVoice({ ...storage.getState().settings.voice, canApproveRequests: true });
    account.replaceSettings(settingsParse({ ...storage.getState().settings, actionsSettingsV1: { v: 1 } }));
    state = storage.getState();
    const { setVoiceSessionSnapshot, resetVoiceSessionStoreForTests } = await import('@/voice/session/voiceSessionStore');
    setVoiceSessionSnapshot({ adapterId: 'local_conversation', sessionId: 'answer-call',
      status: 'connected', mode: 'listening', canStop: true });
    onTestFinished(resetVoiceSessionStoreForTests);
    const show = (id: string, question: string, createdAt?: number) => {
      state.sessions.s1.agentState.requests = {
        [id]: { id, tool: 'AskUserQuestion', kind: 'user_action', createdAt,
          arguments: { questions: [{ question, options: [{ label: 'Yes' }] }] } },
      };
      sessionDetailReplies.set('s1', createSessionFixture({ ...state.sessions.s1, agentState: state.sessions.s1.agentState }));
    };
    daemonRpc.mockImplementation(async request => {
      if (request.method === RPC_METHODS.SESSION_USER_ACTION_ANSWER) return { ok: true };
      throw new Error(`Unexpected Voice RPC: ${request.method}`);
    });
    const { createVoiceSpokenDecisionLedger } = await import('@/sync/ops/actions/voiceActionApprovalAuthority');
    const seen = createVoiceToolHandlers({ resolveSessionId: () => 's1', decisionLedger: createVoiceSpokenDecisionLedger() });
    show('seen', 'Which one?');
    expect(JSON.parse(await seen.answerUserActionRequest({ answers: [{ question: 'Which one?', values: ['Yes'] }] },
      { callId: 'seen', turnOrigin: 'person', personTurnSeq: 1 }))).toMatchObject({ ok: true });
    daemonRpc.mockClear();
    show('old', 'Start the draft?', reuse ? 100 : undefined);
    const ledger = createVoiceSpokenDecisionLedger();
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1', decisionLedger: ledger });
    const first = ledger.beginPersonTurn();
    const offered = JSON.parse(await tools.answerUserActionRequest({ requestId: 'old', decision: 'approve' },
      { callId: 'offer-first', turnOrigin: 'person', personTurnSeq: first }));
    expect(offered).toMatchObject({ ok: false, errorCode: 'spoken_decision_required' });
    expect(JSON.stringify(offered)).toContain('Start the draft?');
    ledger.markReadoutBegun();
    const spoken = { ledger, replyTurn: ledger.beginPersonTurn() };
    const answer = async (question: string | null, personTurnSeq: number, requestId?: string) => {
      const input = question === null ? { requestId, decision: 'approve' } : { requestId, answers: [{ question, values: ['Yes'] }] };
      const context = { callId: `answer-${personTurnSeq}`, turnOrigin: 'person' as const, personTurnSeq };
      return JSON.parse(await (tool === 'named' ? tools.answerUserActionRequest(input, context)
        : tools.action_execute!({ actionId: 'session.user_action.answer', input }, context)));
    };
    show(reuse ? 'old' : 'new', 'Send the draft?', reuse ? 200 : undefined);
    const stale = await answer(reuse ? null : 'Send the draft?', spoken.replyTurn, staleId);
    expect(stale).toMatchObject({ ok: false, errorCode: 'spoken_decision_required' });
    expect(JSON.stringify(stale)).toContain('Send the draft?');
    expect(daemonRpc).not.toHaveBeenCalled();
    spoken.ledger.markReadoutBegun();
    expect(await answer('Send the draft?', spoken.ledger.beginPersonTurn())).toMatchObject({ ok: true });

    show('next', 'Send the draft?');
    expect(await answer('Send the draft?', spoken.ledger.beginPersonTurn())).toMatchObject({ ok: false, errorCode: 'spoken_decision_required' });
    spoken.ledger.markReadoutBegun();
    expect(await answer('Send the draft?', spoken.ledger.beginPersonTurn())).toMatchObject({ ok: true });
    expect(daemonRpc.mock.calls.map(([request]) => request.payload)).toEqual([
      expect.objectContaining({ id: reuse ? 'old' : 'new' }),
      expect.objectContaining({ id: 'next' }),
    ]);
  });

  describe('question answers with a saved Voice Action waiver', () => {
  beforeEach(() => {
    // Voice opt-out removes present-user authority; the saved Action waiver
    // still admits host automation through the canonical approval policy.
    account.replaceVoice({ ...storage.getState().settings.voice, canApproveRequests: false });
    account.replaceSettings(settingsParse({ ...storage.getState().settings,
      actionsSettingsV1: ActionsSettingsV1Schema.parse({
        v: 1, approvalWaivedSurfaces: { 'session.user_action.answer': ['voice'] },
      }) }));
    state = storage.getState();
    expect(state.settings.voice.canApproveRequests).toBe(false);
    expect(account.persistedSettings.voice.canApproveRequests).toBe(false);
    daemonRpc.mockImplementation(async request => {
      if (request.method === RPC_METHODS.SESSION_USER_ACTION_ANSWER) return { ok: true };
      throw new Error(`Unexpected Voice daemon RPC: ${request.method}`);
    });
  });

  it('does not answer a covered user-action request', async () => {
    const { sync } = await import('@/sync/sync');
    const ensureVisible = vi.spyOn(sync, 'ensureSessionVisibleForMessageRoute');
    onTestFinished(() => ensureVisible.mockRestore());
    const questionPayload = { questions: [{ question: 'Continue?', options: [{ label: 'Yes' }] }] };
    state.sessions.s1.agentState.requests = {
      req_question_done: {
        id: 'req_question_done',
        tool: 'AskUserQuestion',
        kind: 'user_action',
        arguments: questionPayload,
        createdAt: 10,
      },
    };
    state.sessions.s1.agentState.completedRequests = {
      req_question_done: {
        tool: 'AskUserQuestion',
        kind: 'user_action',
        arguments: questionPayload,
        completedAt: 11,
        status: 'approved',
      },
    };

    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: (explicit) => (explicit ? (explicit as any) : 's1') });

    const result = await (tools as any).answerUserActionRequest({
      answers: [{ question: 'Continue?', values: ['Yes'] }],
    });

    expect(JSON.parse(result)).toMatchObject({
      ok: false,
      errorCode: 'no_permission_request',
      sessionId: 's1',
    });
    expect(daemonRpc.mock.calls.map(([request]) => request.method)).not.toContain(RPC_METHODS.SESSION_USER_ACTION_ANSWER);
    expect(ensureVisible.mock.calls.filter(([, options]) => options?.forceRefresh)).toEqual([['s1', { forceRefresh: true, serverId: homeA }]]);
  });

  it('says that the Session cannot be read instead of waiting for its transcript', async () => {
    onTestFinished(() => unreadableMessages.clear());
    state.sessions.s1.agentState.requests = {};
    const { sync } = await import('@/sync/sync');
    await sync.ensureSessionVisibleForMessageRoute('s1', { forceRefresh: true, hydrateMessages: false });
    storage.setState({ sessionMessages: {} });
    unreadableMessages.add('s1');

    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1' });
    const answer = await tools.answerUserActionRequest({ answers: [{ question: 'Continue?', values: ['Yes'] }] });

    expect(messageReads).toContain('s1');
    expect(JSON.parse(answer)).toMatchObject({ ok: false, errorCode: 'session_unavailable', sessionId: 's1' });
    expect(daemonRpc).not.toHaveBeenCalled();
  });

  it('leaves a question whose choice takes a key for the App', async () => {
    state.sessions.s1.agentState.requests = { keyed: { id: 'keyed', tool: 'AskUserQuestion', kind: 'user_action', createdAt: 17,
      arguments: { projectSecret: { name: 'SHOP_KEY', choiceId: 'give' }, questions: [{ id: 'key', question: 'Can I have the key?', selection: 'single',
        options: [{ id: 'give', label: 'Yes' }, { id: 'without', label: 'No' }] }] } } };
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1' });
    for (const said of [{ decision: 'approve' }, { answers: [{ question: 'Can I have the key?', values: ['Yes'] }] }]) {
      expect(JSON.parse(await tools.answerUserActionRequest({ requestId: 'keyed', ...said })))
        .toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
    }
    expect(daemonRpc).not.toHaveBeenCalled();
  });

  it('leaves a marked question for the App and keeps pass-up authority with its owner', async () => {
    state.sessions.s1.agentState.requests = {
      marked: { id: 'marked', tool: 'AskUserQuestion', kind: 'user_action', createdAt: 17,
        arguments: { questions: [{ id: 'phrase', question: 'Enter the access phrase?', isSecret: true }] } },
    };
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1' });
    const answer = JSON.parse(await tools.answerUserActionRequest({ requestId: 'marked',
      answers: [{ question: 'phrase', values: ['spoken fixture'] }] }));
    expect(answer).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
    expect(JSON.stringify(answer)).not.toContain('spoken fixture');
    expect(daemonRpc).not.toHaveBeenCalled();
    const passUp = JSON.parse(await tools.answerUserActionRequest({ requestId: 'marked', disposition: 'pass_up' }));
    expect(passUp, JSON.stringify(passUp)).toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(daemonRpc).not.toHaveBeenCalled();
  });

  it('answers the pending question under the saved waiver without granting present-user authority', async () => {
    state.sessions.s1.agentState.requests = {
      req_question: { id: 'req_question', tool: 'AskUserQuestion', kind: 'user_action' },
      req_permission: { id: 'req_permission', tool: 'Bash', kind: 'permission' },
    };

    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: (explicit) => (explicit ? (explicit as any) : 's1') });

    const { createBundledConversationRuntimeHostLease } = await import('@/voice/registry/bundledConversationRuntimeHost');
    const { compilePluginJsonSchema } = await import('@happier-dev/plugin-sdk/manifest');
    const { decodeVoiceToolInput } = await import('./voiceActionExecution');
    const lease = createBundledConversationRuntimeHostLease();
    onTestFinished(() => lease.revoke());
    const tool = lease.host.getRealtimeClientToolDefinitions({ exposure: 'voice_assistant' })
      .find(({ name }) => name === 'answerUserActionRequest');
    expect(tool).toBeDefined();
    const { $schema: _dialect, ...schema } = tool!.parameters;
    const validate = compilePluginJsonSchema(schema);
    expect(validate({ answers: [{ values: 'Yes' }] })).toBe(false);
    const reply = { answers: [{ question: 'Continue?', values: ['Yes'] }] };
    expect(validate(reply)).toBe(true);
    const decoded = decodeVoiceToolInput(tool!.name, reply);
    if (!decoded.ok) throw new Error(JSON.stringify(decoded));
    const result = await tools[decoded.toolName]!(decoded.arguments);

    expect(JSON.parse(result)).toEqual({ ok: true, status: 'done', sessionId: 's1', requestId: 'req_question' });
    expect(daemonRpc.mock.calls.map(([request]) => request)).toEqual([{
      serverUrl: homeUrlA, sessionId: 's1', method: RPC_METHODS.SESSION_USER_ACTION_ANSWER,
      payload: { id: 'req_question', approved: true, answers: { 'Continue?': ['Yes'] }, answeringClientCategory: undefined },
    }]);
  });

  it('requests person approval without executing an approval-required spoken answer', async () => {
    account.replaceSettings(settingsParse({ ...storage.getState().settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
      v: 1,
      actions: {
        'session.user_action.answer': {
          approvalRequiredSurfaces: ['voice'],
        },
      },
    }) }));
    state = storage.getState();
    state.sessions.s1.agentState.requests = {
      req_question: { id: 'req_question', tool: 'AskUserQuestion', kind: 'user_action', createdAt: 17,
        arguments: { questions: [{ question: 'Continue?', options: [{ label: 'Yes' }] }] } },
    };

    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1' });

    const result = JSON.parse(await tools.answerUserActionRequest(
      { answers: [{ question: 'Continue?', values: ['Yes'] }] },
      { callId: 'call-user-action-approval' },
    ));

    expect(result, JSON.stringify(result)).toMatchObject({
      ok: true,
      kind: 'approval_request_created',
      actionId: 'session.user_action.answer',
    });
    expect(pendingEnqueue).not.toHaveBeenCalled();
    expect(daemonRpc).not.toHaveBeenCalled();
    expect(artifactCreateRequests).toHaveBeenCalled();
  });

  it('preserves a waived spoken reject decision for a permission-labelled question', async () => {
    state.sessions.s1.agentState.requests = {
      req_question: {
        id: 'req_question',
        tool: 'AskUserQuestion',
        kind: 'user_action',
        arguments: {
          questions: [
            {
              question: 'May I create QA_DENY_PATH.txt?',
              header: 'Permission',
              options: [
                { label: 'Yes, create it', description: 'Create the file' },
                { label: `No, don't create it`, description: 'Skip file creation' },
              ],
            },
          ],
        },
      },
    };

    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: (explicit) => (explicit ? (explicit as any) : 's1') });

    const result = await (tools as any).answerUserActionRequest({
      decision: 'reject',
    });

    expect(JSON.parse(result)).toEqual({ ok: true, status: 'done', sessionId: 's1', requestId: 'req_question' });
    expect(daemonRpc.mock.calls.map(([request]) => request)).toEqual([{
      serverUrl: homeUrlA, sessionId: 's1', method: RPC_METHODS.SESSION_USER_ACTION_ANSWER,
      payload: { id: 'req_question', approved: false, answers: { 'May I create QA_DENY_PATH.txt?': ["No, don\'t create it"] }, answeringClientCategory: undefined },
    }]);
  });

  it('preserves waived ExitPlanMode change requests', async () => {
    state.sessions.s1.agentState.requests = {
      req_exit_plan: { id: 'req_exit_plan', tool: 'ExitPlanMode', kind: 'user_action' },
    };

    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: (explicit) => (explicit ? (explicit as any) : 's1') });

    const result = await (tools as any).answerUserActionRequest({
      decision: 'request_changes',
      reason: 'The plan needs another pass before exiting plan mode.',
    });

    expect(JSON.parse(result)).toEqual({ ok: true, status: 'done', sessionId: 's1', requestId: 'req_exit_plan' });
    expect(daemonRpc.mock.calls.map(([request]) => request)).toEqual([{
      serverUrl: homeUrlA, sessionId: 's1', method: RPC_METHODS.SESSION_USER_ACTION_ANSWER,
      payload: { id: 'req_exit_plan', approved: false, reason: 'The plan needs another pass before exiting plan mode.', answeringClientCategory: undefined },
    }]);
  });

  it('delivers a waived spoken answer through the scoped RPC', async () => {
    state.sessions.s1.agentState.requests = {
      req_question: { id: 'req_question', tool: 'AskUserQuestion', kind: 'user_action' },
    };

    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: (explicit) => (explicit ? (explicit as any) : 's1') });

    const result = await (tools as any).answerUserActionRequest({
      answers: [{ question: 'Continue?', values: ['Yes'] }],
    });

    expect(JSON.parse(result)).toEqual({ ok: true, status: 'done', sessionId: 's1', requestId: 'req_question' });
    expect(daemonRpc.mock.calls.map(([request]) => request)).toEqual([{
      serverUrl: homeUrlA, sessionId: 's1', method: RPC_METHODS.SESSION_USER_ACTION_ANSWER,
      payload: { id: 'req_question', approved: true, answers: { 'Continue?': ['Yes'] }, answeringClientCategory: undefined },
    }]);
  });

  it('does not answer a question that only the transcript still shows', async () => {
    state.sessions.sys_voice.agentState.requests = {};
    state.sessions.s1.agentState.requests = {};
    state.sessions.s2.agentState.requests = {};
    seedMessages('s1', [
      createToolCallMessageFixture({
        id: 'm_pending_question',
        localId: null,
        createdAt: 11,
        children: [],
        tool: {
          id: 'req_question',
          name: 'AskUserQuestion',
          description: 'Ask the user a question',
          state: 'running',
          input: { questions: [{ question: 'Continue?' }] },
          createdAt: 11,
          startedAt: null,
          completedAt: null,
          permission: { id: 'req_question', status: 'pending', kind: 'user_action' },
        },
      }),
    ]);

    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: (explicit) => (explicit ? (explicit as any) : 's1') });

    const result = await (tools as any).answerUserActionRequest({
      answers: [{ question: 'Continue?', values: ['Yes'] }],
    });

    // The Agent no longer waits for it, so an answer would go nowhere.
    expect(JSON.parse(result)).toMatchObject({ ok: false, errorCode: 'no_permission_request', sessionId: 's1' });
    expect(daemonRpc.mock.calls.map(([request]) => request.method)).not.toContain(RPC_METHODS.SESSION_USER_ACTION_ANSWER);
  });

  it('reads the target Session again before answering a waived user action', async () => {
    // The question reached the Home after this App last read the Session.
    state.sessions.s1.agentState.requests = {};
    sessionDetailReplies.set('s1', createSessionFixture({ ...state.sessions.s1, agentState: { requests: {
      req_question_after_refresh: { tool: 'AskUserQuestion', kind: 'user_action', createdAt: 16,
        arguments: { questions: [{ question: 'Continue with the write?' }] } },
    } } }));

    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: (explicit) => (explicit ? (explicit as any) : 's1') });

    const result = await (tools as any).answerUserActionRequest({
      answers: [{ question: 'Continue with the write?', values: ['Yes'] }],
    });

    expect(sessionDetailReads).toContain('s1');
    expect(JSON.parse(result)).toEqual({ ok: true, status: 'done', sessionId: 's1', requestId: 'req_question_after_refresh' });
    expect(daemonRpc.mock.calls.map(([request]) => request)).toEqual([{
      serverUrl: homeUrlA, sessionId: 's1', method: RPC_METHODS.SESSION_USER_ACTION_ANSWER,
      payload: { id: 'req_question_after_refresh', requestCreatedAt: 16, approved: true, answers: { 'Continue with the write?': ['Yes'] }, answeringClientCategory: undefined },
    }]);
  });

  it('does not answer a pending user action from another Session when Voice context is admitted to the current Session', async () => {
    state.settings.actionsSettingsV1 = {
      v: 1,
      actions: {},
      approvalWaivedSurfaces: { 'session.user_action.answer': ['voice'] },
    };
    state.sessions.s1.agentState.requests = {};
    state.sessions.s2.agentState.requests = {
      req_other_session: { id: 'req_other_session', tool: 'AskUserQuestion', kind: 'user_action' },
    };

    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1' });

    const result = JSON.parse(await (tools as any).answerUserActionRequest({
      answers: [{ question: 'Continue?', values: ['Yes'] }],
    }));

    expect(result).toMatchObject({
      ok: false,
      errorCode: 'request_not_in_current_session',
      sessionId: 's1',
      sessionIds: ['s2'],
    });
    expect(daemonRpc).not.toHaveBeenCalled();
  });

  it('refreshes stale Session state before answering a waived user action', async () => {
    state.sessions.s1.agentState.requests = {};
    seedMessages('s1', []);
    sessionDetailReplies.set('s1', createSessionFixture({ ...state.sessions.s1, agentState: { requests: {
        req_question_after_force_refresh: {
          id: 'req_question_after_force_refresh',
          createdAt: 17,
          tool: 'AskUserQuestion',
          kind: 'user_action',
          arguments: { questions: [{ question: 'Continue with local voice QA?' }] },
        },
      } } }));

    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: (explicit) => (explicit ? (explicit as any) : 's1') });

    const result = await (tools as any).answerUserActionRequest({
      answers: [{ question: 'Continue with local voice QA?', values: ['Yes'] }],
    });

    expect(sessionDetailReads).toContain('s1');
    expect(JSON.parse(result)).toEqual({ ok: true, status: 'done', sessionId: 's1', requestId: 'req_question_after_force_refresh' });
    expect(daemonRpc.mock.calls.map(([request]) => request)).toEqual([{
      serverUrl: homeUrlA, sessionId: 's1', method: RPC_METHODS.SESSION_USER_ACTION_ANSWER,
      payload: { id: 'req_question_after_force_refresh', requestCreatedAt: 17, approved: true, answers: { 'Continue with local voice QA?': ['Yes'] }, answeringClientCategory: undefined },
    }]);
  });

  });

  it('resolves another Session through minimal Voice discovery before sending to its qualified target', async () => {
    const tools = createVoiceToolHandlers({ currentServerId: homeA, resolveSessionId: explicit => explicit || 's1' });
    const discovery = JSON.parse(await tools.getActionSpec({ id: 'session.list' }));
    expect(discovery.ok, JSON.stringify(discovery)).toBe(true);
    expect(Object.keys(discovery.actionSpec.inputSchema.properties).sort()).toEqual(['cursor', 'limit', 'serverId']);
    expect(discovery.actionSpec.inputSchema.required ?? []).toEqual([]);

    const listed = JSON.parse(await tools.listSessions({}));
    expect(listed.ok, JSON.stringify(listed)).toBe(true);
    const target = listed.sessions.find((session: { sessionId: string }) => session.sessionId === 's2');
    expect(target, JSON.stringify(listed)).toMatchObject({ sessionId: 's2' });
    const sent = JSON.parse(await tools.action_execute({ actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, input: {
      sessionTitle: target.title, message: 'MAPLE', reply: 'none',
    } }, { serverId: homeA, effectId: 'run97-other-session' }));
    expect(sent).toMatchObject({ ok: true });
    expectVoicePendingInput('s2', 'MAPLE');
    expect(pendingEnqueue.mock.calls.every(([request]) => request.sessionId === 's2')).toBe(true);
  });

  it.each([true, false])('uses the Voice list titles to clarify an unknown recipient (sharing: %s)', async (shareSessionSummary) => {
    const { createVoiceSpokenDecisionLedger } = await import('@/sync/ops/actions/voiceActionApprovalAuthority');
    const { listSessionsForVoiceTool } = await import('./actionImpl/sessionList');
    const { projectVoiceToolResultsForDelivery } = await import('@/voice/context/buildVoiceToolResultsFollowUp');
    const voice = storage.getState().settings.voice;
    account.replaceVoice({ ...voice, privacy: { ...voice.privacy, shareSessionSummary } });
    retainVoiceSessionReferenceCorpus({ complete: true, addresses: [
      { serverId: homeA, sessionId: 's2' }, { serverId: homeA, sessionId: 's1' },
    ] });
    const ledger = createVoiceSpokenDecisionLedger();
    const tools = createVoiceToolHandlers({ currentSessionAddress: { serverId: homeA, sessionId: 's1' },
      decisionLedger: ledger, resolveSessionId: explicit => explicit ?? 's1' });
    const personTurnSeq = ledger.beginPersonTurn();
    const input = { sessionTitle: 'Ess Two', message: 'Check the envelope.', reply: 'none' };
    const refusal = JSON.parse(await tools.sendSessionMessage(input, { personTurnSeq, turnOrigin: 'person', effectId: 'unknown-recipient' }));
    expect(refusal).toMatchObject({ ok: false, errorCode: 'session_not_found' });
    const listed = await listSessionsForVoiceTool({});
    if (!('ok' in listed) || !listed.ok || !('sessions' in listed)) throw new Error('Expected the Voice summary page');
    const titles = listed.sessions.flatMap(row =>
      'title' in row && typeof row.title === 'string' && row.title ? [{ title: row.title }] : []);
    if (shareSessionSummary) {
      expect(titles).toEqual(expect.arrayContaining([{ title: 'S1 summary' }, { title: 'S2 summary' }]));
      expect(refusal.details.sessions).toEqual(titles);
    } else {
      expect(titles).toEqual([]);
      expect(refusal.details).not.toHaveProperty('sessions');
    }
    const toolResults = [{ t: 'sendSessionMessage', args: input, result: refusal }];
    const privacy = { shareSessionSummary, shareFilePaths: false, sharePermissionRequests: false };
    if (shareSessionSummary) {
      expect(projectVoiceToolResultsForDelivery(toolResults, privacy)[0]?.result)
        .toMatchObject({ details: { sessions: titles } });
    }
    const [privateResult] = projectVoiceToolResultsForDelivery(toolResults, { ...privacy, shareSessionSummary: false });
    expect(JSON.stringify(privateResult.result)).not.toContain('S2 summary');

    const confirmedTitle = { ...input, sessionTitle: 'S2 summary' };
    expect(JSON.parse(await tools.sendSessionMessage(confirmedTitle, { personTurnSeq, turnOrigin: 'person', effectId: 'too-early' })))
      .toMatchObject({ ok: false, errorCode: 'voice_tool_requires_user_input' });
    expect(pendingEnqueue).not.toHaveBeenCalled();
    expect(JSON.parse(await tools.sendSessionMessage(confirmedTitle, {
      personTurnSeq: ledger.beginPersonTurn(), turnOrigin: 'person', effectId: 'confirmed-recipient',
    }))).toMatchObject({ ok: true, status: 'accepted' });
    expectVoicePendingInput('s2', input.message);
    expect(pendingEnqueue.mock.calls.map(([delivery]) => delivery.sessionId)).toEqual(['s2']);
  });

  it.each([
    { complete: true, errorCode: 'session_not_found' },
    { complete: false, errorCode: 'session_lookup_incomplete' },
  ])('preserves Session lookup refusal before send admission ($errorCode)', async ({ complete, errorCode }) => {
    retainVoiceSessionReferenceCorpus({ addresses: [{ serverId: homeA, sessionId: 's1' }], complete });
    if (!complete) failSessionListPage('second');
    const tools = createVoiceToolHandlers({ currentServerId: homeA,
      resolveSessionId: explicit => explicit ?? 's1' });
    const result = JSON.parse(await tools.sendSessionMessage({ sessionTitle: 'Unknown Session',
      message: 'Reply CEDAR.', reply: 'none' }));
    expect(result).toMatchObject({ ok: false, errorCode });
    expect(pendingEnqueue).not.toHaveBeenCalled();
  });

  it.each([
    { route: 'ID and Home after a question about a different name', input: () => ({ sessionTitle: 'S2 summary', sessionId: 's2', serverId: homeA }),
      contextHome: false, errorCode: 'session_id_ambiguous', priorQuestion: { turnsAgo: 1, title: 'S1 summary' } },
    { route: 'Home alone thirty turns after a question about a different name', input: () => ({ sessionTitle: 'S2 summary', serverId: homeA }),
      contextHome: false, errorCode: null, priorQuestion: { turnsAgo: 30, title: 'S1 summary' } },
    { route: 'ID and Home after a name with no matches', input: () => ({ sessionTitle: 'S2 summary', sessionId: 's2', serverId: homeA }),
      contextHome: false, errorCode: 'session_id_ambiguous', priorQuestion: { turnsAgo: 1, title: 'Nitely bild' } },
    { route: 'captured Home', input: { sessionTitle: 'S2 summary' }, contextHome: true, errorCode: 'session_id_ambiguous' },
    { route: 'reply return', input: { sessionTitle: 'S2 summary', reply: 'return' }, contextHome: false, errorCode: 'session_id_ambiguous' },
    { route: 'first title and address', input: () => ({ sessionTitle: 'S2 summary', sessionId: 's2', serverId: homeA }), contextHome: false, errorCode: 'session_id_ambiguous' },
    { route: 'first selector without a name', input: () => ({ sessionId: { selector: 'sessions', addresses: [{ serverId: homeA, sessionId: 's2' }] } }), contextHome: false, errorCode: 'invalid_parameters' },
  ])('routes Session sends by $route', async ({ input, contextHome, errorCode, priorQuestion }) => {
    const { createVoiceSpokenDecisionLedger } = await import('@/sync/ops/actions/voiceActionApprovalAuthority');
    const { startConcurrentSessionCacheSync, stopConcurrentSessionCacheSync } = await import('@/sync/runtime/orchestration/concurrentSessionCache');
    const { isSessionListQueryHomeOnline } = await import('@/sync/domains/session/listing/sessionListQueryRuntime');
    const { loadEffectiveHomeViewState, updateEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
    const previousSelection = loadEffectiveHomeViewState() ?? {
      version: 1 as const, groups: [], activeTargetKind: null, activeTargetId: null,
    };
    const previousConcurrentFlag = process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT;
    process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT = '1';
    onTestFinished(async () => {
      stopConcurrentSessionCacheSync();
      await updateEffectiveHomeViewState(() => previousSelection, { scope: 'device' });
      if (previousConcurrentFlag === undefined) delete process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT;
      else process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT = previousConcurrentFlag;
    });
    startConcurrentSessionCacheSync();
    await updateEffectiveHomeViewState(current => ({ ...current,
      groups: [{ id: 'recipient-v5-homes', name: 'Voice Homes', serverIds: [homeA, homeB] }],
      activeTargetKind: 'group', activeTargetId: 'recipient-v5-homes',
    }), { scope: 'device' });
    await waitForTestEvent(storage.subscribe, () => isSessionListQueryHomeOnline(homeB), Boolean);
    state.sessionListRowsByServerId[homeB].s_twin = createSessionListRenderableSessionFixture({
      id: 's_twin', active: true, updatedAt: 90, metadata: { path: '/tmp/twin', host: 'b-host', summaryText: 'S2 summary' },
    });
    state.sessionListIndexByServerId[homeB].push({ type: 'session', sessionId: 's_twin', serverId: homeB, serverName: 'Server B' });
    if (priorQuestion?.title === 'S1 summary') {
      state.sessionListRowsByServerId[homeB].s_other_twin = createSessionListRenderableSessionFixture({
        id: 's_other_twin', active: true, updatedAt: 91, metadata: { path: '/tmp/other', host: 'b-host', summaryText: 'S1 summary' },
      });
      state.sessionListIndexByServerId[homeB].push({ type: 'session', sessionId: 's_other_twin', serverId: homeB, serverName: 'Server B' });
    }
    retainVoiceSessionReferenceCorpus({ complete: true, addresses: [
      { serverId: homeA, sessionId: 's1' }, { serverId: homeA, sessionId: 's2' },
      { serverId: homeB, sessionId: 's_twin' },
    ] });
    const ledger = createVoiceSpokenDecisionLedger();
    const tools = createVoiceToolHandlers({
      currentSessionAddress: { serverId: homeA, sessionId: 's1' }, decisionLedger: ledger,
      resolveSessionId: explicit => explicit ?? 's1',
    });
    if (priorQuestion) {
      const question = JSON.parse(await tools.sendSessionMessage({ sessionTitle: priorQuestion.title, message: 'An earlier request.' }, {
        turnOrigin: 'person', personTurnSeq: ledger.beginPersonTurn(), effectId: 'earlier-question',
      }));
      expect(question).toMatchObject({ ok: false, errorCode: priorQuestion.title === 'S1 summary' ? 'session_id_ambiguous' : 'session_not_found' });
      for (let elapsed = 1; elapsed < priorQuestion.turnsAgo; elapsed++) ledger.beginPersonTurn();
    }
    const result = JSON.parse(await tools.action_execute({
      actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, input: { sessionTitle: null, message: 'Send the notes.', ...(typeof input === 'function' ? input() : input) },
    }, {
      turnOrigin: 'person', personTurnSeq: ledger.beginPersonTurn(), effectId: 'first-send',
      ...(contextHome ? { serverId: homeA } : {}),
    }));
    if (errorCode === null) {
      expect(result).toMatchObject({ ok: true, result: { status: 'accepted' } });
      expect(pendingEnqueue.mock.calls.map(([delivery]) => delivery.sessionId)).toEqual(['s2']);
      return;
    }
    expect(result).toMatchObject({ ok: false, errorCode, details: { nextStep: expect.stringMatching(/ask which Session/i) } });
    if (errorCode === 'session_id_ambiguous') {
      expect(result.details.candidates).toEqual(expect.arrayContaining([
        expect.objectContaining({ serverId: homeA, sessionId: 's2' }),
        expect.objectContaining({ serverId: homeB, sessionId: 's_twin' }),
      ]));
    }
    expect(pendingEnqueue).not.toHaveBeenCalled();

    if (errorCode === 'session_id_ambiguous') {
      const unnamed = JSON.parse(await tools.sendSessionMessage({ sessionTitle: null, message: 'Send this here.' }, {
        turnOrigin: 'person', personTurnSeq: ledger.beginPersonTurn(), effectId: 'unnamed-answer',
      }));
      expect(unnamed).toMatchObject({ ok: true, status: 'accepted' });
      const later = JSON.parse(await tools.action_execute({
        actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
        input: { sessionTitle: 'S2 summary', serverId: homeA, sessionId: 's2', message: 'Send the notes.' },
      }, { turnOrigin: 'person', personTurnSeq: ledger.beginPersonTurn(), effectId: 'later-send' }));
      expect(later).toMatchObject({ ok: false, errorCode: 'session_id_ambiguous' });
      expect(pendingEnqueue.mock.calls.map(([request]) => request.sessionId)).toEqual(['s1']);
    }
  });

  it.each([
    ['ID and Home', () => ({ sessionId: 's2', serverId: homeA })],
    ['title and selector', () => ({ sessionTitle: 'S2 summary', sessionId: { selector: 'sessions', addresses: [{ sessionId: 's2', serverId: homeA }] } })],
    ['Home without a title', () => ({ serverId: homeB })],
  ] as const)('holds a Hosted turn after refusing a recipient with %s', async (_label, target) => {
    const harness = await createElevenLabsToolHarness();
    const result = (id: string) => {
      const rendered = String(harness.sent.find(event => event.tool_call_id === id)?.result);
      return JSON.parse(rendered.slice(rendered.indexOf('{')));
    };
    harness.beginPersonTurn();
    await harness.deliverTool('invalid-recipient', 'action_execute', { actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
      input: { sessionTitle: null, message: 'Please run the checks.', ...target() },
    });
    await harness.deliverTool('unnamed-retry', 'sendSessionMessage', { sessionTitle: null, message: 'Please run the checks.' });
    expect(result('unnamed-retry')).toMatchObject({ ok: false, errorCode: 'voice_tool_requires_user_input' });
    expect(result('invalid-recipient')).toMatchObject({ ok: false, errorCode: 'invalid_parameters',
      details: { nextStep: expect.stringMatching(/ask which Session/i) } });
    expect(pendingEnqueue).not.toHaveBeenCalled();

    harness.beginPersonTurn();
    await harness.deliverTool('named-answer', 'sendSessionMessage', {
      sessionTitle: 'S2 summary', message: 'Please run the checks.',
    });
    expect(result('named-answer')).toMatchObject({ ok: true, status: 'accepted' });
    expect(pendingEnqueue.mock.calls.map(([delivery]) => delivery.sessionId)).toEqual(['s2']);
    expect(harness.failures).toEqual([]);
  });

  it('lets a clear named send correct an invalid timeout in the same person turn', async () => {
    const { createVoiceSpokenDecisionLedger } = await import('@/sync/ops/actions/voiceActionApprovalAuthority');
    const ledger = createVoiceSpokenDecisionLedger();
    const tools = createVoiceToolHandlers({
      currentSessionAddress: { sessionId: 's1', serverId: homeA }, decisionLedger: ledger,
      resolveSessionId: explicit => explicit ?? 's1',
    });
    const ctx = { turnOrigin: 'person' as const, personTurnSeq: ledger.beginPersonTurn() };
    const input = { sessionTitle: 'S2 summary', message: 'Please run the checks.' };
    const invalid = JSON.parse(await tools.sendSessionMessage({ ...input, timeoutSeconds: 'later' }, {
      ...ctx, effectId: 'invalid-timeout',
    }));
    const corrected = JSON.parse(await tools.sendSessionMessage(input, { ...ctx, effectId: 'fixed-timeout' }));
    expect(corrected).toMatchObject({ ok: true, status: 'accepted' });
    expect(invalid).toMatchObject({ ok: false, errorCode: 'invalid_parameters',
      details: { issues: expect.arrayContaining([expect.objectContaining({ path: ['timeoutSeconds'] })]) } });
    expect(invalid.details.nextStep).toBeUndefined();
    expect(pendingEnqueue.mock.calls.map(([delivery]) => delivery.sessionId)).toEqual(['s2']);
  });

  it('recipient v5 holds a named or unnamed retry until the person answers an incomplete lookup', async () => {
    const { createVoiceSpokenDecisionLedger } = await import('@/sync/ops/actions/voiceActionApprovalAuthority');
    retainOrdinaryVoiceSessionReferenceCorpus({ selectedServerIds: [homeA, homeB] });
    failSessionListPage('first', getServerProfileById(homeB)!.serverUrl);
    const ledger = createVoiceSpokenDecisionLedger();
    const tools = createVoiceToolHandlers({
      currentSessionAddress: { serverId: homeA, sessionId: 's1' }, decisionLedger: ledger,
      resolveSessionId: explicit => explicit ?? 's1',
    });
    let personTurnSeq = ledger.beginPersonTurn();
    const reference = { sessionTitle: 'S2 summary' };
    const send = async (effectId: string, input: Record<string, unknown> = {}) =>
      JSON.parse(await tools.sendSessionMessage({ sessionTitle: null, message: 'Send the notes.', ...input }, { turnOrigin: 'person', personTurnSeq, effectId }));

    const incomplete = await send('lookup', reference);
    expect(incomplete).toMatchObject({ ok: false, errorCode: 'session_lookup_incomplete', details: {
      nextStep: expect.stringMatching(/Home.*try again later/i),
    } });
    expect(incomplete.details.nextStep).not.toContain('Session ID');
    const namedHome = { ...reference, serverId: homeA };
    expect(await send('same-turn-named-home', namedHome)).toMatchObject({ ok: false, errorCode: 'voice_tool_requires_user_input' });
    expect(await send('same-turn-unnamed')).toMatchObject({ ok: false, errorCode: 'voice_tool_requires_user_input' });
    expect(pendingEnqueue).not.toHaveBeenCalled();

    personTurnSeq = ledger.beginPersonTurn();
    expect(await send('next-turn-named-home', namedHome)).toMatchObject({ ok: true });
    expectVoicePendingInput('s2', 'Send the notes.');
    expect(pendingEnqueue.mock.calls.map(([request]) => request.sessionId)).toEqual(['s2']);
  });

  it('keeps an earlier receipt when a later unclear name holds a third send', async () => {
    const { createVoiceSpokenDecisionLedger } = await import('@/sync/ops/actions/voiceActionApprovalAuthority');
    const ledger = createVoiceSpokenDecisionLedger();
    const tools = createVoiceToolHandlers({
      currentSessionAddress: { serverId: homeA, sessionId: 's1' }, decisionLedger: ledger,
      resolveSessionId: explicit => explicit ?? 's1',
    });
    const ctx = { turnOrigin: 'person' as const, personTurnSeq: ledger.beginPersonTurn() };
    const send = async (message: string, sessionTitle?: string) => JSON.parse(await tools.sendSessionMessage(
      { message, sessionTitle: sessionTitle ?? null }, { ...ctx, effectId: message }));
    expect(await send('First message')).toMatchObject({ ok: true, status: 'accepted' });
    expect(await send('Second message', 'Will Opland')).toMatchObject({ ok: false, errorCode: 'session_not_found' });
    const third = await send('Third message', 'S2 summary');
    expect(third).toMatchObject({ ok: false, errorCode: 'voice_tool_requires_user_input', details: {
      nextStep: expect.stringMatching(/this message was not sent.*wait for the person.s answer.*earlier messages/i),
    } });
    expectVoicePendingInput('s1', 'First message');
    expect(pendingEnqueue.mock.calls.map(([request]) => request.sessionId)).toEqual(['s1']);
  });

  it('routes sendSessionMessage to its spoken title through canonical Voice admission', async () => {
    const { buildLocalVoiceAgentSystemPrompt } = await import('@happier-dev/agents');
    const { decodeVoiceAssistantActions } = await import('@happier-dev/protocol/voice/actions');
    const prompt = buildLocalVoiceAgentSystemPrompt({ sessionId: 's1' });
    expect(prompt).toContain('- sendSessionMessage:');
    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ currentServerId: homeA, resolveSessionId: explicit => explicit || 's1' });
    const discoveredSpec = JSON.parse(await tools.getActionSpec({ id: 'session.message.send' }));
    expect(discoveredSpec.ok, JSON.stringify(discoveredSpec)).toBe(true);
    const documented = discoveredSpec.actionSpec.examples?.voice?.argsExample;
    expect(documented).toBeTruthy();
    const parsed = decodeVoiceAssistantActions([{ t: 'sendSessionMessage', args: JSON.parse(documented!) }]);
    expect(parsed.actions).toHaveLength(1);
    const example = parsed.actions[0]!;
    if (!example.args || typeof example.args !== 'object' || Array.isArray(example.args)) throw new Error('Expected published Action arguments');
    const action = { t: example.t, args: { ...example.args, sessionTitle: 'S2 summary', message: 'hello', reply: 'none' } };
    const result = await tools[action.t]!(action.args, { serverId: homeA, effectId: 'run96-session-send' });

    expect(JSON.parse(result), result).toMatchObject({ ok: true });
    expectVoicePendingInput('s2', 'hello');
    expect(pendingEnqueue.mock.calls.every(([request]) => request.sessionId === 's2')).toBe(true);
  });

  it.each(['named', 'discovered'] as const)('retains the invalid Session-message field through the real Voice action (%s)', async route => {
    const tools = createVoiceToolHandlers({ currentServerId: homeA, resolveSessionId: explicit => explicit || 's1' });
    const input = { sessionTitle: null, message: { text: 'private request content' }, reply: 'none' };
    const result = await (route === 'named' ? tools.sendSessionMessage(input)
      : tools.action_execute({ actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, input: { ...input, sessionId: 's2' } }));
    expect(JSON.parse(result)).toMatchObject({ ok: false, errorCode: 'invalid_parameters', details: {
      issues: expect.arrayContaining([expect.objectContaining({ path: ['message'] })]),
    } });
    expect(result).not.toContain('private request content');
    expect(pendingEnqueue).not.toHaveBeenCalled();
  });

  it('can set the primary action session', async () => {
    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: (explicit) => (explicit ? (explicit as any) : 's1') });

    const result = await tools.setPrimaryActionSession({ serverId: homeA, sessionId: 's2' });

    expect(JSON.parse(result), result).toMatchObject({ ok: true });
    expect(useVoiceTargetStore.getState().primaryActionSessionAddress).toEqual({ serverId: homeA, sessionId: 's2' });
  });

  it('does not expose raw Action failure prose in Voice tool results', () => {
    const serialized = serializeVoiceActionExecuteResult('session.spawn_new', {
      ok: false,
      errorCode: 'action_failed',
      error: 'private connected-service credential refresh transport detail',
      details: { sessionId: 's1', plugin: { code: 'credential_refresh_failed', retryable: true } },
    });

    expect(JSON.parse(serialized)).toMatchObject({
      ok: false,
      errorCode: 'action_failed',
      errorMessage: 'action_failed',
      sessionId: 's1',
      details: { sessionId: 's1', plugin: { code: 'credential_refresh_failed', retryable: true } },
    });
    expect(serialized).not.toContain('private connected-service');
  });

  it('does not expose an unrecognized reply publisher error as a Voice error code', () => {
    const serialized = serializeVoiceActionExecuteResult('session.message.reply', {
      ok: true,
      result: { v: 1, ok: false, error: 'private publisher diagnostic' },
    });

    expect(JSON.parse(serialized)).toMatchObject({ ok: false, errorCode: 'unknown_error' });
    expect(serialized).not.toContain('private publisher diagnostic');
  });

  it('preserves typed recovery details from a nested Action refusal', () => {
    const details = { recovery: { action: 'reconnect_profile' } };
    const serialized = serializeVoiceActionExecuteResult('session.spawn_new', {
      ok: true, result: { ok: false, errorCode: 'credential_refresh_failed', details },
    });
    expect(JSON.parse(serialized)).toMatchObject({
      ok: false, errorCode: 'credential_refresh_failed', details,
    });
  });

  it.each([false, true])('preserves the Action refusal cause with canonical result %s', canonicalResult => {
    const failureCause = projectActionFailureCauseV1(Object.assign(new TypeError('private action response'), { status: 429 }), 'voice.action');
    const serialized = serializeVoiceActionExecuteResult('session.stop', {
      ok: false, errorCode: 'internal_error', error: 'internal_error', failureCause,
    }, { canonicalResult });
    expect(JSON.parse(serialized)).toMatchObject({ ok: false, errorCode: 'internal_error', failureCause });
    expect(serialized).not.toContain('private action response');
  });

  it.each(['session_stop_failed', 'session_stop_requested'] as const)(
    'reports an unconfirmed Session Stop as a Voice tool failure (%s)', (code) => {
      const serialized = serializeVoiceActionExecuteResult('session.stop', {
        ok: true,
        result: {
          sessionId: 's1', stopped: false, success: false, code,
          message: 'Session stop incomplete: private host diagnostic',
          details: { recovery: { action: 'retry_stop' } },
        },
      });

      expect(JSON.parse(serialized)).toMatchObject({
        ok: false, actionId: 'session.stop', errorCode: code, errorMessage: code,
        details: { recovery: { action: 'retry_stop' } },
      });
      expect(serialized).not.toContain('private host diagnostic');
    },
  );

  it('preserves a confirmed Session Stop in the Voice tool result', () => {
    const result = { sessionId: 's1', stopped: true, success: true };
    expect(JSON.parse(serializeVoiceActionExecuteResult('session.stop', { ok: true, result })))
      .toEqual({ ok: true, ...result });
  });

  it('searches the bound Project for the witnessed Memory query and preserves explicit global scope', async () => {
    const featureToggles = { ...account.settings.featureToggles, 'memory.search': true };
    account.replaceSettings(settingsParse({ ...account.settings, featureToggles }));
    const machineId = 'm1'; // Reachable fixture Machine for the witnessed operation.
    const projectKey = '5d4b5c32-119c-4ae2-92d4-e303c2d25f12';
    const workspaceId = 'cobalt-checkout';
    const session = createSessionFixture({ id: 'cobalt-session', serverId: homeA,
      metadata: { machineId, path: '/repo/cobalt', host: 'fixture', workspaceId, projectId: projectKey } });
    storage.getState().applySessions([session]);
    storage.setState({ projectAccountRows: {
      scope: { serverId: homeA, accountId: 'account-a' }, status: 'ready', coverage: 'complete',
      workspaceRefs: [{ id: workspaceId, projectKey, serverId: homeA, machineId, rootPath: '/repo/cobalt', createdAtMs: 1 }],
      relationships: [], organizations: [], revisionsByPhysicalKey: {},
    } });
    const scope = { type: 'project', projectRef: { serverId: homeA, projectKey } };
    const hit = { type: 'artifact', ref: { kind: 'doc', serverId: homeA, artifactId: '2de33b82-9168-4f10-8156-ae732baabbee' },
      revision: { headerVersion: 1, bodyVersion: 1 }, location: 'archive', factId: '7031825b-ea37-4aa3-b808-2d3230234ac1',
      summary: 'COBALT TELESCOPE', score: 0.9 };
    const { MemorySearchQueryV1Schema } = await import('@happier-dev/protocol/memory/memorySearch');
    daemonRpc.mockImplementation(async request => {
      expect(request.sessionId).toBe(machineId);
      if (request.method === RPC_METHODS.DAEMON_MEMORY_STATUS) return {
        v: 1, enabled: true, indexMode: 'deep', hintsIndexReady: true, deepIndexReady: true, activeIndexReady: true,
        embeddingsEnabled: false, embeddingsMode: 'disabled', embeddingsPresetId: null, embeddingsProviderKind: null,
        embeddingsModelId: null, embeddingsRuntimeState: 'unavailable', embeddingsUsingFallback: false,
        tier1DbPath: null, deepDbPath: null, tier1DbBytes: null, deepDbBytes: null,
        projectSearchSupported: true, documentSearchSupported: true,
      };
      expect(request.method).toBe(RPC_METHODS.DAEMON_MEMORY_SEARCH);
      const query = MemorySearchQueryV1Schema.parse(request.payload);
      expect(query).toMatchObject({ query: 'COBALT TELESCOPE', mode: 'hints' });
      if (query.scope.type === 'global') return { v: 1, ok: true, hits: [] };
      expect(query).toMatchObject({ scope, corpora: ['sessions', 'documents'] });
      return { v: 1, ok: true, hits: [hit], documents: { state: 'ready' }, project: { state: 'ready' } };
    });
    const tools = createVoiceToolHandlers({ resolveSessionId: () => session.id,
      currentSessionAddress: { serverId: homeA, sessionId: session.id }, currentServerId: homeA });
    const query = { v: 1 as const, query: 'COBALT TELESCOPE', mode: 'hints' as const };
    const search = async (input: unknown) => JSON.parse(await tools.action_execute!({ actionId: 'memory.search', input }));
    expect(await search({ machineId, query: { ...query, scope: { type: 'global' } } }))
      .toMatchObject({ ok: true, result: { hits: [] } });
    const bound = await search({ machineId, query });
    expect(bound, JSON.stringify(bound)).toMatchObject({ ok: true, result: { hits: [hit] } });
    const { decodeVoiceToolInput } = await import('./voiceActionExecution');
    expect(decodeVoiceToolInput('memorySearch', { machineId, query })).toMatchObject({ ok: true });
    // The shared fixture signs in on both Homes. This search targets a signed-out Home.
    await restoreCredentials?.();
    restoreCredentials = undefined;
    const foreignHome = JSON.parse(await tools.action_execute!({ actionId: 'memory.search', input: { machineId, query } }, { serverId: homeB }));
    expect(foreignHome).toMatchObject({ ok: false, errorCode: 'action_home_signed_out' });
    storage.setState({ projectAccountRows: null });
    expect(await search({ machineId, query })).toMatchObject({ ok: true, result: { hits: [] } });
    expect(daemonRpc.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_MEMORY_SEARCH)
      .map(([request]) => (request.payload as { scope: { type: string } }).scope.type)).toEqual(['global', 'project', 'global']);
  });

  it.each(['session_stop', 'action_execute'] as const)(
    'carries the daemon Stop refusal through the real Voice front door (%s)', async toolName => {
      const previous = daemonRpc.getMockImplementation();
      daemonRpc.mockImplementation(async request => {
        if (request.method === RPC_METHODS.STOP_SESSION) {
          return { status: 'incomplete', reason: 'missing_topology_proof' };
        }
        if (!previous) throw new Error('Voice daemon boundary is unavailable');
        return previous(request);
      });
      const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1' });
      const input = { sessionId: 's1', serverId: homeA, stopIntent: 'lifecycle_control' };
      const parameters = toolName === 'action_execute' ? { actionId: 'session.stop', input } : input;

      const result = JSON.parse(await tools[toolName]!(parameters, { serverId: homeA }));

      expect(result).toMatchObject({ ok: false, errorCode: 'session_stop_failed' });
      // A topology refusal is terminal for this invocation; reporting it must
      // not retry Stop against a replacement runner or another authority.
      expect(daemonRpc.mock.calls.filter(([request]) => request.method === RPC_METHODS.STOP_SESSION))
        .toHaveLength(1);
      if (toolName === 'action_execute') {
        const refused = await executeReverseVoiceAction('session.stop', input, 'reverse-stop');
        expect(refused, JSON.stringify(refused)).toMatchObject({ v: 1, execution: {
          ok: false, errorCode: 'session_stop_failed', error: 'session_stop_failed',
        } });
        if (!refused.execution.ok) expect('details' in refused.execution ? refused.execution.details : undefined).toEqual(result.details);
        expect(daemonRpc.mock.calls.filter(([request]) => request.method === RPC_METHODS.STOP_SESSION)).toHaveLength(2);
      }
    },
  );

  it('does not serialize a partial tracked-set Action result as full success', () => {
    const serialized = serializeVoiceActionExecuteResult('session.target.tracked.set', {
      ok: true,
      result: {
        ok: false,
        status: 'partial',
        sessionIds: [],
        sessionAddresses: [],
        sessions: [],
        error: {
          code: 'session_follow_partial',
          message: 'Include in Voice was updated for only some sessions. Retry to finish the requested set.',
          operation: 'include',
          address: { serverId: homeA, sessionId: 's2' },
          reason: 'unavailable',
        },
      },
    });

    expect(JSON.parse(serialized)).toMatchObject({
      ok: false,
      status: 'partial',
      sessionAddresses: [],
      error: { code: 'session_follow_partial' },
    });
  });

  it('pages the recent Sessions and never lets Voice ask the list for message text', async () => {
    const tools = createVoiceToolHandlers({ resolveSessionId: explicit => explicit || 's1' });

    const firstRaw = await tools.listSessions({ limit: 1 });
    const first = JSON.parse(firstRaw);
    expect(first, firstRaw).toMatchObject({ ok: true, sessions: [{ sessionId: 's1' }], nextCursor: expect.any(String) });
    const restRaw = await tools.listSessions({ limit: 10, cursor: first.nextCursor });
    const rest = JSON.parse(restRaw);
    const ids = rest.sessions.map((session: { sessionId: string }) => session.sessionId);
    expect(ids, restRaw).toContain('s2');
    expect(ids).not.toContain('s1');
    expect(ids).not.toContain('sys_voice');
    for (const raw of [firstRaw, restRaw]) expect(raw).not.toContain('lastMessagePreview');

    expect(JSON.parse(await tools.listSessions({ limit: 10, includeLastMessagePreview: true })))
      .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
  });

  it('reads all three Home pages in bound Voice with only the first page loaded in the App', async () => {
    const ids = ['first-page-session', 'second-page-session', 'last-page-session'];
    const cursors = [null, 'second-page', 'last-page', null];
    const records = ids.map(id => sessionHttpRecord(id, homeA, createSessionFixture({ id, serverId: homeA, active: false })));
    const answers = account.request.getMockImplementation()!;
    account.request.mockImplementation(createCompactSessionListFetchBoundary(async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname !== '/v2/sessions' || url.origin !== homeUrlA) return answers(input, init);
      const page = cursors.indexOf(url.searchParams.get('cursor'));
      if (page < 0) throw new Error('Voice did not reuse the Home cursor');
      return Response.json(createSessionListSourceFixture({
        sessions: [records[page]!], nextCursor: cursors[page + 1] ?? null, hasNext: page < 2,
      }));
    }));
    await refreshFixtureOrdinarySessionList();
    expect(storage.getState().ordinarySessionListMembershipByServerId[homeA]?.filter(id => ids.includes(id))).toEqual([ids[0]]);
    const tools = createVoiceToolHandlers({
      resolveSessionId: () => 's1',
      currentSessionAddress: { serverId: homeA, sessionId: 's1' },
    });
    let cursor: string | null = null;
    for (const [page, sessionId] of ids.entries()) {
      const raw = await tools.listSessions(cursor === null ? {} : { cursor }, { serverId: homeA });
      const result = JSON.parse(raw);
      expect(result, raw).toMatchObject({
        ok: true, sessions: [expect.objectContaining({ sessionId })], nextCursor: cursors[page + 1] ?? null, hasNext: page < 2,
      });
      cursor = result.nextCursor;
    }
  });

  it('discovers and reads a Session on another signed-in Home from a bound Voice call', async () => {
    const tools = createVoiceToolHandlers({
      resolveSessionId: () => 's1',
      currentServerId: homeA,
      currentSessionAddress: { serverId: homeA, sessionId: 's1' },
    });
    const callContext = { serverId: homeA };
    const invoiceRow = state.sessionListRowsByServerId[homeB]!.s_other!;
    state = { ...state, sessionListRowsByServerId: { ...state.sessionListRowsByServerId,
      [homeB]: { s_other: { ...invoiceRow, metadata: { ...invoiceRow.metadata!,
        summary: { text: 'Invoices on Home B', updatedAt: 1 }, summaryText: 'Invoices on Home B' } } },
    } };

    const { startConcurrentSessionCacheSync, stopConcurrentSessionCacheSync } = await import('@/sync/runtime/orchestration/concurrentSessionCache');
    const { isSessionListQueryHomeOnline } = await import('@/sync/domains/session/listing/sessionListQueryRuntime');
    const { loadEffectiveHomeViewState, updateEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
    const previousSelection = loadEffectiveHomeViewState();
    const previousConcurrentFlag = process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT;
    process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT = '1';
    try {
      startConcurrentSessionCacheSync();
      await updateEffectiveHomeViewState(current => ({ ...current,
        groups: [{ id: 'voice-tool-homes', name: 'Voice tool Homes', serverIds: [homeA, homeB] }],
        activeTargetKind: 'group', activeTargetId: 'voice-tool-homes',
      }), { scope: 'device' });
      await waitForTestEvent(storage.subscribe, () => isSessionListQueryHomeOnline(homeB), Boolean);
      expect(isSessionListQueryHomeOnline(homeB)).toBe(true);
      const raw = await tools.listSessions({}, callContext);
      const result = JSON.parse(raw);
      expect(result, raw).toMatchObject({
        ok: true,
        homes: expect.arrayContaining([
          { serverId: homeA, serverName: 'Server A', availability: expect.any(String) },
          { serverId: homeB, serverName: 'Server B', availability: 'online' },
        ]),
        boundHomeId: homeA, serverId: homeA,
        sessions: expect.arrayContaining([expect.objectContaining({ sessionId: 's1' })]),
      });
      expect(result.homes).toHaveLength(2);
      expect(result.sessions.map((session: { sessionId: string }) => session.sessionId)).not.toContain('s_other');

      const otherHomeId = result.homes.find((home: { serverName: string }) => home.serverName === 'Server B').serverId;
      const { execution: other } = await executeReverseVoiceAction(
        SESSION_LIST_ACTION_ID_V1, { serverId: otherHomeId }, 'voice-other-home-list',
      );
      expect(other, JSON.stringify(other)).toMatchObject({
        ok: true, result: { boundHomeId: homeA, serverId: homeB,
          sessions: [expect.objectContaining({ sessionId: 's_other', title: 'Invoices on Home B' })] },
      });
      if (!other.ok) throw new Error(other.errorCode);
      const page = other.result as { serverId: string; sessions: Array<{ sessionId: string }> };
      expect(page.sessions[0]).not.toHaveProperty('address');

      const { execution: activity } = await executeReverseVoiceAction(SESSION_ACTIVITY_GET_ACTION_ID_V1, {
        sessionId: page.sessions[0]!.sessionId, serverId: page.serverId, view: 'awareness',
      }, 'voice-other-home-activity');
      expect(activity, JSON.stringify(activity)).toMatchObject({
        ok: true, result: { sessionId: 's_other', title: 'Invoices on Home B' },
      });

      stopConcurrentSessionCacheSync();
      const offline = await tools.listSessions({ serverId: otherHomeId }, callContext);
      expect(JSON.parse(offline), offline).toMatchObject({
        ok: false, errorCode: 'home_unavailable',
        details: { boundHomeId: homeA, serverId: homeB,
          homes: expect.arrayContaining([{ serverId: homeB, serverName: 'Server B', availability: 'offline' }]) },
      });
      expect(getActiveServerSnapshot().serverId).toBe(homeA);
    } finally {
      stopConcurrentSessionCacheSync();
      if (previousSelection) await updateEffectiveHomeViewState(() => previousSelection, { scope: 'device' });
      if (previousConcurrentFlag === undefined) delete process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT;
      else process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT = previousConcurrentFlag;
    }
  });

  it('returns transcript messages for a session when allowed', async () => {
    seedTranscriptPage('s1', [
      { role: 'user', content: { type: 'text', text: 'Committed user message' } },
      { role: 'agent', content: { type: 'acp', agentId: 'codex', data: { type: 'message', message: 'Committed assistant message' } } },
    ]);
    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: (explicit) => (explicit ? (explicit as any) : 's1') });

    const res = await tools.getSessionTranscript({ sessionId: 's1', limit: 2 });
    const parsed = JSON.parse(res) as any;
    expect(Array.isArray(parsed.items)).toBe(true);
    expect(parsed.items.length).toBe(2);
    expect(parsed.items[0].role).toBe('user');
    expect(parsed.items[1].role).toBe('assistant');
  });

  it('accepts larger on-demand limits for getSessionTranscript (up to 50)', async () => {
    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: (explicit) => (explicit ? (explicit as any) : 's1') });

    const res = await tools.getSessionTranscript({ sessionId: 's1', limit: 20 });
    const parsed = JSON.parse(res) as any;
    expect(parsed.error).toBeUndefined();
    expect(Array.isArray(parsed.items)).toBe(true);
  });

  it('treats Account Follow Include in Voice sessions as active for snippets gating', async () => {
    state.settings.voice.ui.updates.otherSessionsSnippetsMode = 'never';
    state.sessions.s2.viewer = createSessionViewerFixture({
      follow: { follows: true, notificationLevel: 'important', includeInVoice: true },
    });
    seedTranscriptPage('s2', [{ role: 'user', content: { type: 'text', text: 'Followed private text' } }]);

    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: (explicit) => (explicit ? (explicit as any) : 's1') });

    const res = await tools.getSessionTranscript({ sessionId: 's2', limit: 1 });
    const parsed = JSON.parse(res) as any;
    expect(parsed, res).toMatchObject({ ok: true, sessionId: 's2', items: [{ text: 'Followed private text' }] });
    const beforeDenied = messageReads.length;
    state.sessions.s2.viewer = createSessionViewerFixture({
      follow: { follows: true, notificationLevel: 'important', includeInVoice: false },
    });
    const denied = await tools.getSessionTranscript({ sessionId: 's2', limit: 1 });
    expect(JSON.parse(denied), denied).toMatchObject({ ok: false, errorCode: 'other_sessions_snippets_disabled' });
    expect(denied).not.toContain('Followed private text');
    expect(messageReads).toHaveLength(beforeDenied);
  });

  it('redacts file paths in message text when shareFilePaths is false', async () => {
    state.settings.voice.privacy.shareFilePaths = false;
    seedTranscriptPage('s1', [{ role: 'agent', content: { type: 'acp', agentId: 'codex',
      data: { type: 'message', message: 'See /Users/alice/SecretRepo/README.md for details.' } } }]);

    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: (explicit) => (explicit ? (explicit as any) : 's1') });

    const res = await tools.getSessionTranscript({ sessionId: 's1', limit: 1, roles: ['assistant'], maxCharsPerMessage: null });
    const parsed = JSON.parse(res) as any;
    expect(parsed.items[0].text).toContain('<path_redacted>');
    expect(parsed.items[0].text).not.toContain('/Users/alice/SecretRepo/README.md');
  });

  it('does not clamp message text by default', async () => {
    const long = 'x'.repeat(9001);
    seedTranscriptPage('s1', [{ role: 'agent', content: { type: 'acp', agentId: 'codex',
      data: { type: 'message', message: long } } }]);

    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: (explicit) => (explicit ? (explicit as any) : 's1') });

    const res = await tools.getSessionTranscript({ sessionId: 's1', limit: 1, roles: ['assistant'] });
    const parsed = JSON.parse(res) as any;
    expect(parsed.items[0].text.length).toBe(9001);
  });

  it('returns a session activity digest without transcript content', async () => {
    const { readStoredSessionMessages } = await import('@happier-dev/session-core/messages');
    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: (explicit) => (explicit ? (explicit as any) : 's1') });

    const res = await tools.getSessionActivity({ sessionId: 's1' });
    const parsed = JSON.parse(res) as any;

    expect(parsed.ok, JSON.stringify(parsed)).toBe(true);
    expect(parsed.sessionId).toBe('s1');
    expect(Array.isArray(parsed.permissionRequestIds)).toBe(true);
    expect(parsed.permissionRequestIds).toEqual(expect.arrayContaining(['req_a', 'req_b']));
    const messages = readStoredSessionMessages(storage.getState(), 's1');
    expect(messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'm1', kind: 'user-text', text: 'u1' }),
      expect.objectContaining({ id: 'm2', kind: 'agent-text', text: 'a2' }),
    ]));
    // The real reducer materializes the two pending permissions as assistant
    // tool messages; authored user/assistant messages remain in the same window.
    expect(messages.filter(message => message.kind === 'tool-call')).toHaveLength(2);
    expect(parsed.messageCounts).toEqual({ total: 4, assistant: 3, user: 1 });
    expect(parsed.recentMessages).toBeUndefined();
    expect(res).not.toContain('u1');
    expect(res).not.toContain('a2');
  });

  it('requests the marked awareness view through the Voice Action executor for the captured Home', async () => {
    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: (explicit) => (explicit ? (explicit as any) : 's1') });

    const res = await tools.getSessionActivity(
      { sessionId: 's1', view: 'awareness' },
      { serverId: homeA },
    );
    const parsed = JSON.parse(res) as any;

    expect(parsed).toMatchObject({
      ok: true,
      v: 1,
      sessionId: 's1',
    });
    expect(parsed.messageCounts).toBeUndefined();
    expect(parsed.permissionRequestIds).toBeUndefined();
    expect(parsed.recentMessages).toBeUndefined();
    expect(sessionDetailReads).toContain('s1');
    expect(messageReads).toEqual([]);
  });

  it('respects actionsSettingsV1 disabledSurfaces for voice_tool surface', async () => {
    // Configure settings to disable session.message.send for voice_tool surface
    state.settings.actionsSettingsV1 = ActionsSettingsV1Schema.parse({
      v: 1,
      actions: {
        'session.message.send': {
          disabledSurfaces: ['voice_tool'],
        },
      },
    });

    const { createVoiceToolHandlers } = await import('./handlers');
    const tools = createVoiceToolHandlers({ resolveSessionId: () => 's1' });

    const result = await tools.sendSessionMessage({ sessionTitle: null, message: 'hi' });
    const parsed = JSON.parse(result);

    // Should fail because action is disabled for voice_tool surface
    expect(parsed.ok).toBe(false);
    expect(parsed.errorCode).toBe('action_disabled');
    expect(pendingEnqueue).not.toHaveBeenCalled();
  });
});

describe('voice tool reset Account authority', () => {
  it('executes a non-hot-path Action through generic Voice discovery and execution with real approval and Account settings', async () => {
    let account: Awaited<ReturnType<typeof import('@/voice/settings/panels/voiceSettingsAccountTestHarness')['createVoiceSettingsAccountTestHarness']>> | undefined;
    const controller = new AbortController();
    let pendingReset: Promise<string> | undefined;
    try {
      const { installDisconnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
      installDisconnectedServerSocketBoundary();
      const { adoptHomeProfile, getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
      const { settingsParse } = await import('@/sync/domains/settings/settings');
      const { createVoiceSettingsAccountTestHarness } = await import('@/voice/settings/panels/voiceSettingsAccountTestHarness');
      account = await createVoiceSettingsAccountTestHarness(settingsParse({ experiments: true,
        featureToggles: { voice: true, 'voice.agent': true, 'execution.runs': true },
        voiceSettingsV1: { providerId: 'local_conversation', providers: { local_conversation: { schemaVersion: 1,
          config: { agent: { transcript: { persistenceMode: 'persistent', epoch: 2 } } } } } },
      }), { serverIdentityId: 'srv_voice-settings-account' });
      const accountHome = getServerProfileById(account.scope.serverId);
      if (!accountHome) throw new Error('Restored Account Home missing');
      await adoptHomeProfile({ descriptor: { serverUrl: accountHome.serverUrl,
        homeServerIdentityId: 'srv_voice-settings-account', displayName: 'Voice Settings Home' }, source: 'manual' });
      const { createArtifactStoreBoundary } = await import('@/dev/testkit/harness/artifactStoreBoundary');
      const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => account?.scope.accountId ?? null, encryptionMode: 'plain' });
      const approvalCreated = createDeferred<void>();
      artifacts.afterNextCreate(async () => { approvalCreated.resolve(); });
      const settingsRequest = account.request.getMockImplementation();
      if (!settingsRequest) throw new Error('Account HTTP boundary missing');
      account.request.mockImplementation(async (url, init) => {
        const parsed = new URL(String(url));
        const response = await (artifacts.handle(`${parsed.pathname}${parsed.search}`, init) ?? settingsRequest(url, init));
        return response;
      });
      const { VOICE_TRANSCRIPT_MEMORY_KEY, readPersistentVoiceTranscriptEpoch } = await import('@/voice/persistence/voiceTranscriptMemory');
      const { encodeBase64StoredJsonContentEnvelope } = await import('@/sync/encryption/base64StoredJsonContent');
      await account.kv.handleFetch('https://fixture.test/v1/kv', { method: 'POST', body: JSON.stringify({ mutations: [{
        key: VOICE_TRANSCRIPT_MEMORY_KEY, version: -1,
        value: encodeBase64StoredJsonContentEnvelope({ t: 'plain', v: { v: 1, epoch: 2 } }),
      }] }) });
      const { createVoiceToolHandlers } = await import('./handlers');
      const tools = createVoiceToolHandlers({ resolveSessionId: () => null });
      const { getActionSpec, isVoicePromptHotPathSpec} = await import('@happier-dev/protocol/actions/actionSpecs');
      const { readHappierActionToolResultCandidates } = await import('@happier-dev/protocol/actions/happierActionToolResult');
      expect(isVoicePromptHotPathSpec(getActionSpec('ui.voice_global.reset'))).toBe(false);
      const searched = JSON.parse(await tools.searchActionSpecs({ query: 'ui.voice_global.reset' }));
      expect(searched.actionSpecs).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'ui.voice_global.reset' })]));
      const discovered = JSON.parse(await tools.getActionSpec({ id: 'ui.voice_global.reset' }));
      expect(discovered.ok).toBe(true);
      pendingReset = tools.action_execute({ actionId: 'ui.voice_global.reset', input: {} },
        { serverId: account.scope.serverId, effectId: 'voice-reset-test', signal: controller.signal });
      const { ApprovalRequestSchema} = await import('@happier-dev/protocol/approvals/approvalRequestV1');
      await approvalCreated.promise;
      const approval = (() => {
        const row = artifacts.list().find((candidate) => {
          const body = artifacts.readPlainBody(candidate.id);
          return body !== null && ApprovalRequestSchema.safeParse(JSON.parse(body)).success;
        });
        expect(row).toBeDefined();
        return row!;
      })();
      const request = ApprovalRequestSchema.parse(JSON.parse(artifacts.readPlainBody(approval.id) ?? 'null'));
      expect(request).toMatchObject({ v: 2, status: 'open', actionId: 'ui.voice_global.reset', executionOriginV1: {
        authority: 'present_user', surface: 'voice', serverId: account.scope.serverId,
        serverIdentityId: 'srv_voice-settings-account', accountId: account.scope.accountId, requestId: 'voice-reset-test',
      } });
      expect(account.writes).toHaveLength(0);
      expect(await readPersistentVoiceTranscriptEpoch()).toBe(2);
      const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
      const decision = await createDefaultActionExecutor().execute('approval.request.decide',
        { artifactId: approval.id, decision: 'approve' }, { surface: 'ui', serverId: account.scope.serverId });
      expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true, result: { status: 'executed' } });
      const result = JSON.parse(await pendingReset);
      expect(result).toMatchObject({ ok: true });
      expect(readHappierActionToolResultCandidates(result)).toEqual(expect.arrayContaining([expect.objectContaining({
        ok: true,
        voiceApprovalGuidance: 'spoken_decision',
        result: expect.objectContaining({ kind: 'approval_request_created', actionId: 'ui.voice_global.reset', artifactId: approval.id }),
      })]));
      expect(await readPersistentVoiceTranscriptEpoch()).toBe(3);
      expect(account.writes).toHaveLength(0);
      expect(JSON.parse(artifacts.readPlainBody(approval.id) ?? 'null')).toMatchObject({ status: 'executed' });
    } finally {
      controller.abort();
      await pendingReset?.catch(() => {});
      await account?.dispose();
    }
  });
});
