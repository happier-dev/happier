import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { installationRecipientAnswerFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { answerOtherComputerSignInForTests } from '@/dev/testkit/fixtures/otherComputerSignIn';
import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io-client';
import {
    DaemonContributionRegistryProjectionDescribeResponseSchema,
    PluginProjectionV2Schema,
    type PluginProjectedComposerAttachmentEntryV1,
    type PluginProjectionV2,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { SessionFollowInputV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import type { SessionPeerWakeV1 } from '@happier-dev/protocol/sessions/awareness/projectionV1';
import { SessionPendingMessageComposerAdmissionPrepareRequestV1Schema } from '@happier-dev/protocol/sessions/userMessageRpc';
import { MachineAgentInventoryItemSchema } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/spawnSession';
import { RPC_METHODS, SESSION_RPC_METHODS, RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { createReactNavigationNativeMock } from '@/dev/testkit/mocks/reactNavigation';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { renderScreen, findTestInstanceByTypeWithProps } from '@/dev/testkit/render/renderScreen';
import { createSessionFixture, createSessionAccessFixture, createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { MENTION_KIND_V1, buildMentionRefForKindV1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { SessionCurrentProjectionRecordV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { resolveMachineReachability } from '@/sync/domains/machines/reachability/machineReachability';
import { createMachineFixture, createPlainMachineRowFixture, createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import type { createModalModuleMock } from '@/dev/testkit/mocks/modal';
import type { Session, PendingMessage } from '@/sync/domains/state/storageTypes';
import type { ChatListProps } from '@/components/sessions/transcript/chatListTypes';
import type { PendingMessagesDragReorderListProps } from '@/components/sessions/pending/PendingMessagesDragReorderList';
import type { ResumeSessionResult } from '@/sync/ops/sessions';
import { installSessionShellCommonModuleMocks } from './sessionShellTestHelpers';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installLegacyNativeMmkvBoundaryForTest } from '@/dev/testkit/harness/persistentUiState';
import { publishMachineActivityForTest, publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createExternalActionAccountHttpBoundary, type ExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { replayApprovedAsDaemon } from '@/dev/testkit/harness/approvalInbox';
import { StoredApprovalRequestSchema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { PendingResetStartBindingV1Schema } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { buildProviderAccountUsageRecordId, ProviderAccountUsageSnapshotV1Schema, type ProviderAccountUsageSnapshotV1 } from '@happier-dev/protocol/connect/account-usage-primitives';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { SESSION_HUMAN_PRESENCE_VISIBLE_REPLACE_EVENT, SessionHumanPresenceVisibleReplaceV1Schema } from '@happier-dev/protocol/sessions';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { parseActionExecuteFailure, projectActionFailureCauseV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { actionSpecToActionDefinitionV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec, SessionSendMessageInputSchema, type SessionMessageSendAuthoredInput } from '@happier-dev/protocol/actions/actionSpecs';
import { SessionMessageSendResultV1Schema, type SessionMessageSendResultV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRecordV1Schema, type AcpCatalogRecordV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { ManagedMachineV1Schema, type ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { AgentInputStatusBadge } from '@/components/sessions/agentInput/agentInputContracts';
import type { SessionViewPresentation } from './embedded/embeddedSessionPresentation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readComposerText } from '@/dev/testkit/readComposerText';
import { invokeTestInstanceHandler } from '@/dev/testkit/render/renderScreen';
import { getSessionDraftDocumentFieldValue } from '@/sync/ops/sessionDrafts/sessionDraftDocumentFields';

// The shell statically imports Sync before the pane harness can bind its Socket.
vi.mock('socket.io-client', async (importOriginal) => (
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal)
));
// Substitute Metro's lazy loader only; the public factory and Action admission remain real.

vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
    return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const previousDev = (globalThis as { __DEV__?: boolean }).__DEV__;
const routerPushSpy = vi.hoisted(() => vi.fn());
const viewport = vi.hoisted(() => ({ width: null as number | null }));
const modalMockState = vi.hoisted(() => ({
    current: null as ReturnType<typeof createModalModuleMock> | null,
}));
const themeColors = vi.hoisted(() => ({
    text: '#000',
    textSecondary: '#666',
    textLink: '#00f',
    surface: '#fff',
    surfaceHigh: '#f5f5f5',
    divider: '#ddd',
    border: '#ddd',
    indigo: '#5856D6',
    accent: {
        blue: '#007AFF',
        green: '#34C759',
        orange: '#FF9500',
        yellow: '#FFCC00',
        red: '#FF3B30',
        indigo: '#5856D6',
        purple: '#AF52DE',
    },
    modal: { border: '#ddd' },
    input: { background: '#f5f5f5' },
    header: { tint: '#000' },
    status: { error: '#f00' },
    radio: { active: '#007AFF' },
    shadow: { color: '#000', opacity: 0.2 },
    box: {
        warning: {
            background: '#fffbe6',
            border: '#ffe58f',
            text: '#8c6d1f',
        },
    },
    groupped: { background: '#F5F5F5', chevron: '#C7C7CC', sectionTitle: '#8E8E93' },
}));

vi.mock('expo-linear-gradient', () => ({
    LinearGradient: 'LinearGradient',
}));
vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));
vi.mock('react-native-safe-area-context', () => ({
    initialWindowMetrics: null,
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
    // No provider here: the optional-insets owner falls back to its own zero context.
    SafeAreaInsetsContext: undefined,
}));
vi.mock('expo-router/build/react-navigation/native/index', () => ({
    ...createReactNavigationNativeMock(),
    useFocusEffect: () => {},
    useIsFocused: () => true,
}));
installSessionShellCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            View: 'View',
            Text: 'Text',
            Pressable: 'Pressable',
            ActivityIndicator: 'ActivityIndicator',
            Easing: {
                bezier: vi.fn(() => ({})),
                linear: {},
            },
            Animated: {
                View: 'Animated.View',
                Value: class {
                    private _value: number;

                    constructor(value: number) {
                        this._value = value;
                    }

                    interpolate() {
                        return this;
                    }
                },
                timing: () => ({
                    start: (callback?: any) => callback?.({ finished: true }),
                }),
            },
            AccessibilityInfo: {
                isReduceMotionEnabled: vi.fn(async () => false),
                addEventListener: vi.fn(() => ({ remove: vi.fn() })),
            },
            Dimensions: {
                get: () => ({ width: viewport.width ?? 800, height: 600, scale: 2, fontScale: 1 }),
            },
            useWindowDimensions: () => ({ width: viewport.width ?? 1200, height: 800 }),
            Platform: {
                OS: 'ios',
                select: (spec: Record<string, unknown>) =>
                    spec && Object.prototype.hasOwnProperty.call(spec, 'ios')
                        ? (spec as any).ios
                        : (spec as any).default,
            },
        });
    },
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock({
            theme: themeColors,
        });
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({
            pathname: '/',
            router: {
                push: (...args: any[]) => routerPushSpy(...args),
                back: vi.fn(),
                replace: vi.fn(),
                setParams: vi.fn(),
            },
        }).module;
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        const translateWithParams = createTextModuleMock().t;
        return createTextModuleMock({
            translate: (key, params) => /^(sessionDirectoryRecovery|session\.agentAuthRequired|session\.pendingActivation\.beforeSend)\./.test(key) && params ? translateWithParams(key, params) : key,
        });
    },
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        const modalMock = createModalModuleMock({ confirmResult: true });
        modalMockState.current = modalMock;
        return modalMock.module;
    },
});

 // The shared shell helper's legacy domain stubs are not boundaries. Load the
 // actual owners before the runtime harness and SessionView import them.
vi.doUnmock('@/sync/domains/state/storage');
vi.doUnmock('@/hooks/session/useDraft');
vi.doUnmock('@/agents/registry/registryUiBehavior');

vi.mock('@/components/sessions/transcript/AgentContentView', () => ({
    AgentContentView: (props: React.ComponentProps<typeof import('@/components/sessions/transcript/AgentContentView').AgentContentView>) =>
        React.createElement('AgentContentView', props, queueComputerOffline || showQueueTranscript || showFullTranscript ? props.content : null, props.input ?? null),
}));
vi.mock('@/components/sessions/shell/view/SessionPaneHeader', () => ({
    SessionPaneHeader: () => null,
}));
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock());

vi.mock('@/components/sessions/transcript/ChatList', async (importOriginal) => {
    const { ChatList } = await importOriginal<typeof import('@/components/sessions/transcript/ChatList')>();
    const { PendingMessagesTranscriptBlock } = await import('@/components/sessions/pending/PendingMessagesTranscriptBlock');
    const { useSessionPendingMessages } = await import('@/sync/store/hooks');
    function PendingTranscript({ session, onEditPendingMessage }: ChatListProps) {
        const { messages, discarded } = useSessionPendingMessages(session.id);
        return <PendingMessagesTranscriptBlock sessionId={session.id} serverId={runtime.serverId}
            pendingMessages={messages} discardedMessages={discarded} onEditPendingMessage={onEditPendingMessage} />;
    }
    return {
        ChatList: (props: ChatListProps) => showFullTranscript ? <ChatList {...props} /> : showQueueTranscript
            ? <PendingTranscript {...props} /> : React.createElement('QueueTestTranscript', props),
    };
});
// Render the real pending rows without depending on the native list's layout measurements.
vi.mock('@/components/sessions/pending/PendingMessagesDragReorderList', () => ({
    PendingMessagesDragReorderList: ({ messages, footer, renderItem }: PendingMessagesDragReorderListProps) => <>
        {messages.map((message, index) => <React.Fragment key={message.id}>{renderItem({
            message, index, isDragging: false, isOrganizing: false, renderDragHandle: () => null,
        })}</React.Fragment>)}
        {footer}
    </>,
}));
vi.mock('@/components/ui/empty/EmptyMessages', () => ({
    EmptyMessages: () => null,
}));
vi.mock('@/components/ui/forms/Deferred', () => ({
    Deferred: (props: any) => React.createElement(React.Fragment, null, props.children),
}));
vi.mock('@/components/sessions/actions/SessionHeaderActionMenu', () => ({
    SessionHeaderActionMenu: () => null,
}));

let mountedAgentInput: typeof import('@/components/sessions/agentInput/AgentInput').AgentInput | undefined;
vi.mock('@/components/sessions/agentInput', () => ({
    AgentInput: (props: React.ComponentProps<typeof import('@/components/sessions/agentInput/AgentInput').AgentInput>) => (
        React.createElement('AgentInput', props, mountedAgentInput ? React.createElement(mountedAgentInput, props) : null)
    ),
}));

// Remaining presentation-only stubs are P2-deferred. No queue, custody,
// lifecycle, feature policy, projection, or Account owner is replaced here.
vi.mock('@/voice/session/voiceSession', () => ({
    useVoiceSessionSnapshot: () => ({ status: 'disconnected' }),
    voiceSessionManager: {},
}));
let runSessionOpenEffects = false;
vi.mock('@/utils/timing/runAfterInteractionsWithFallback', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/utils/timing/runAfterInteractionsWithFallback')>();
    return {
        runAfterInteractionsWithFallback: (callback: () => void) => runSessionOpenEffects
            ? actual.runAfterInteractionsWithFallback(callback) : () => {},
    };
});

type HttpWrite = Readonly<{ url: URL; method: string; body: Record<string, unknown>; authorization: string | null }>;
type RpcCall = Readonly<{ targetId: string; method: string; payload: unknown; token: unknown }>;
const httpWrites: HttpWrite[] = [];
const pendingReads: string[] = [];
const rpcCalls: RpcCall[] = [];
let enqueueResponse: (write: HttpWrite) => Promise<Response>;
let unarchiveResponse: () => Response;
type ComposerSendInput = Extract<SessionMessageSendAuthoredInput, { message: string }>;
const homeSends: Array<Readonly<{ input: ComposerSendInput; localId: string; machineId: string }>> = [];
const homeOrigin = 'https://session-pane.test';
let sendHome: ExternalActionAccountHttpBoundary | undefined;
let descriptorHome: ExternalActionAccountHttpBoundary | undefined;
const unavailableHomeSendRefusal = {
    ok: false, errorCode: 'target_unavailable', error: 'target_unavailable',
} as const satisfies ActionExecuteFailure;
const offlineHomeSendRefusal = {
    ...unavailableHomeSendRefusal,
    details: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' },
};
type HomeSendResult = SessionMessageSendResultV1 | ActionExecuteFailure;
let homeShowsMachine = true;
let homeMachineRevokedAt: number | null = null;
let replacementAgentInstalled = true;
let queueComputerOffline = false;
let showQueueTranscript = false;
let showFullTranscript = false;
let readStopRecordForTest: ((input: RequestInfo | URL, init?: RequestInit) => Promise<Response | null>) | null = null;
let focusedSocket: Socket | undefined;
let homeSendResult: (localId: string) => HomeSendResult | Promise<HomeSendResult>;
let resumeResponse: (call: RpcCall) => Promise<ResumeSessionResult>;
let loseResumeReply: Promise<void> | null = null;
let guestResumeHttp: Readonly<{ machine: ReturnType<typeof createPlainMachineRowFixture>;
    request: (input: Parameters<import('@/utils/system/runtimeFetch').RuntimeFetch>[0],
        init: Parameters<import('@/utils/system/runtimeFetch').RuntimeFetch>[1]) => Promise<Response | null> }> | null = null;
let sessionOpenDisabled = false;
let sessionOpenAskFirst = false;
let resetStartAskFirst = false;
let pendingProtocolVersion = 5;
let acpCatalog: AcpCatalogRecordV1 | undefined;
let providerBindingAnswer: (() => unknown) | null = null;
let resetQuotaSnapshot: ProviderAccountUsageSnapshotV1 | null = null;
let heldResetQuotaRead: Readonly<{ entered(): void; release: Promise<void> }> | null = null;
let managedInspectAskFirst = false;
let managedWakeMachine: ManagedMachineV1 | null = null;
let managedRecoveryCreatesAsk = false;
let homeKeepsMessageQueued = false;
let pendingReadOverride: (() => Response | Promise<Response>) | null = null;
let inventoryReadOverride: (() => Promise<Response>) | null = null;
let managedReadGate: Promise<void> | null = null;
let approvalArtifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
let projection: PluginProjectionV2 = PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {} });

function configureSocket(socket: Socket) {
    // Socket.IO is the external transport boundary. Its actual listener and
    // acknowledgement owners remain in use; no Sync or lifecycle method is spied.
    configureConnectedServerSocketBoundary(socket);
    if (typeof socket.auth === 'object' && socket.auth.clientPurpose === 'sync') focusedSocket = socket;
    vi.spyOn(socket, 'timeout').mockReturnValue(socket);
    // Fire-and-forget presence/demand packets also cross this cold Socket
    // boundary; no Engine.IO connection is created by the fixture.
    vi.spyOn(socket, 'emit').mockReturnValue(socket);
    vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event: string, payload: unknown) => {
        if (queueComputerOffline && event === SESSION_HUMAN_PRESENCE_VISIBLE_REPLACE_EVENT) {
            const request = SessionHumanPresenceVisibleReplaceV1Schema.parse(payload);
            return { v: 1, ok: true, admittedSessionIds: request.sessionIds,
                ...(request.locations ? { admittedLocations: request.locations } : {}),
                ...(request.pendingMessageEdits ? { admittedPendingMessageEdits: request.pendingMessageEdits } : {}),
            };
        }
        if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
        if (!payload || typeof payload !== 'object' || !('method' in payload)
            || typeof payload.method !== 'string' || !('params' in payload)) throw new Error('Malformed Socket RPC fixture request');
        const separator = payload.method.indexOf(':');
        const call: RpcCall = {
            targetId: payload.method.slice(0, separator), method: payload.method.slice(separator + 1),
            payload: payload.params, token: typeof socket.auth === 'object' ? socket.auth.token : undefined,
        };
        rpcCalls.push(call);
        if (!homeShowsMachine) return { ok: false, error: 'Forbidden', errorCode: RPC_ERROR_CODES.FORBIDDEN };
        if (call.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            return { ok: true, result: DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1, projection }) };
        }
        if (call.method === RPC_METHODS.CAPABILITIES_DETECT) {
            const installed = call.targetId === 'rebuilt-machine' ? replacementAgentInstalled : true;
            const { agentId: _agentId, title: _title, ...data } = MachineAgentInventoryItemSchema.parse({
                agentId: 'codex', title: 'Codex', installed, version: installed ? '1' : null, latestVersion: '1',
                update: { supported: false, command: null }, signIn: { status: 'signedIn', loginSupport: 'status_only' },
                platform: { supported: true }, install: { available: !installed, mode: installed ? 'none' : 'managed',
                    ...(installed ? {} : { executionScope: 'machine' }), sizeBytes: null, guideUrl: null }, dependencies: [],
            });
            return { ok: true, result: { protocolVersion: 1, results: {
                'cli.codex': { ok: true, checkedAt: Date.now(), data },
            } } };
        }
        if (call.method === RPC_METHODS.SPAWN_HAPPY_SESSION || call.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE) {
            if (loseResumeReply) {
                await loseResumeReply;
                return { ok: false, error: 'RPC target disconnected after request submission', errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN };
            }
            return { ok: true, result: await resumeResponse(call) };
        }
        if (call.method === RPC_METHODS.STOP_SESSION) return { ok: true, result: { status: 'stopped' } };
        if (call.method === RPC_METHODS.DAEMON_PROVIDERS_BINDING_STATUS && providerBindingAnswer) return providerBindingAnswer();
        if (call.method === SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_PREPARE_V1) {
            if (queueComputerOffline) {
                return { ok: false, error: 'RPC method not available', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE };
            }
            const request = SessionPendingMessageComposerAdmissionPrepareRequestV1Schema.parse(call.payload);
            return { ok: true, result: { ok: true, text: request.text, structuredInput: request.structuredInput, stagedMediaHandles: [] } };
        }
        if (call.method === SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_ACCEPTED_V1
            || call.method === SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_ABANDONED_V1) {
            return { ok: true, result: { ok: true } };
        }
        return { ok: false, error: 'RPC method not found', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND };
    });
}

const { readActionFailureDetails } = await import('@/dev/testkit/fixtures/actionFailureDetails');
const { configureConnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
const { installSessionPaneRuntimeTestHarness } = await import('../panes/sessionPaneRuntimeTestHarness');
const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
const { storage } = await import('@/sync/domains/state/storageStore');
const { clearSessionDraftValuesForSession, readSessionDraftValue, writeSessionDraftValue } = await import('@/dev/testkit/sessionDraftRepositoryTestkit');
function ownerMachineRow(id: string) {
    return {
        ...(id === sendHome?.machine.id ? sendHome.machine : createPlainMachineRowFixture({ id, accountId: 'account-a' })),
        operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
        operationProtocolCapabilitiesRevision: 1,
        ...(homeMachineRevokedAt === null ? {} : { active: false, revokedAt: homeMachineRevokedAt }) };
}

const runtime = installSessionPaneRuntimeTestHarness({
    sessionSeq: 0,
    configureSocket,
    credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) },
    features: () => {
        const response = createRootLayoutFeaturesResponse();
        if (providerBindingAnswer) tryWriteServerEnabledBitInPlace(response, 'providers', true);
        return { ...response, capabilities: { ...response.capabilities, session: {
            ...response.capabilities.session, pendingInput: { protocolVersion: pendingProtocolVersion },
        } } };
    },
    request: async (input, init) => {
        const url = new URL(String(input));
        const method = init?.method ?? 'GET';
        if (url.pathname === "/v2/sessions/s1/system-records/record" && readStopRecordForTest) {
            return readStopRecordForTest(input, init);
        }
        if (url.pathname === ACP_CATALOG_ROWS_ROUTE_V1 && acpCatalog) {
            return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: acpCatalog } });
        }
        const guestResponse = await guestResumeHttp?.request(input, init);
        if (guestResponse) return guestResponse;
        if (url.pathname === '/v1/machines/read-batch' && method === 'POST') {
            return createMachineReadBatchResponseFixture(init?.body, id => id === 'm-target' && homeShowsMachine
                ? guestResumeHttp?.machine ?? ownerMachineRow(id) : null);
        }
        if (method === 'GET' && url.pathname === '/v2/sessions/s1/pending') {
            pendingReads.push(url.pathname);
            if (pendingReadOverride) return pendingReadOverride();
        }
        if (method === 'GET' && url.pathname === '/v1/machines') {
            if (inventoryReadOverride) return inventoryReadOverride();
            const state = storage.getState();
            const machines = state.profileScope ? state.machineListByServerId[state.profileScope.serverId] ?? [] : [];
            return Response.json(machines.map(machine => ({
                ...ownerMachineRow(machine.id),
                active: machine.active, activeAt: machine.activeAt,
                metadata: encodePlainMachineStoredContent(machine.metadata), metadataVersion: machine.metadataVersion,
                daemonState: machine.daemonState ? encodePlainMachineStoredContent(machine.daemonState) : null,
                daemonStateVersion: machine.daemonStateVersion,
            })));
        }
        if (resetQuotaSnapshot && url.pathname.startsWith('/v4/connect/qualified/provider-account-usage/')) {
            if (url.pathname.endsWith('/sources/resolve') && heldResetQuotaRead) {
                heldResetQuotaRead.entered();
                // A cancelled request may still receive a late response from the transport.
                await heldResetQuotaRead.release;
            }
            const record = { content: { t: 'plain', v: resetQuotaSnapshot },
                metadata: { fetchedAt: resetQuotaSnapshot.fetchedAtMs, staleAfterMs: resetQuotaSnapshot.staleAfterMs, status: 'ok' },
                sources: [resetQuotaSource] };
            if (url.pathname.endsWith('/sources/resolve')) return Response.json({ source: resetQuotaSource,
                recordId: resetQuotaSnapshot.recordId, providerAccountId: resetQuotaSnapshot.recordKey.accountSubjectId,
                fetchedAt: resetQuotaSnapshot.fetchedAtMs, staleAfterMs: resetQuotaSnapshot.staleAfterMs });
            if (url.pathname.endsWith('/history')) return Response.json({ entries: [{ id: 'history-1',
                observedAtMs: resetQuotaSnapshot.fetchedAtMs, record }], nextCursor: null });
            if (url.pathname.endsWith('/record')) return Response.json(record);
        }
        if (url.pathname === '/v1/machines/managed/actions/get' && managedWakeMachine) {
            await managedReadGate;
            return Response.json(managedWakeMachine);
        }
        if (url.pathname === '/v1/machines/managed/actions/list' && managedWakeMachine) return Response.json({ machines: [managedWakeMachine] });
        if (url.pathname === '/v2/account/settings' && (sessionOpenDisabled || sessionOpenAskFirst || managedInspectAskFirst || resetStartAskFirst)) return Response.json({
            version: 1, content: { t: 'plain', v: {
                actionsSettingsV1: { v: 1, actions: {
                    ...(sessionOpenDisabled || sessionOpenAskFirst ? { 'session.open': sessionOpenDisabled
                        ? { disabledSurfaces: ['ui'] } : { approvalRequiredSurfaces: ['ui'] } } : {}),
                    ...(managedInspectAskFirst ? { 'machines.managed.inspect': { approvalRequiredSurfaces: ['ui'] } } : {}),
                    ...(resetStartAskFirst ? { 'session.pending.resetStart.set': { approvalRequiredSurfaces: ['ui'] } } : {}),
                } },
            } },
        });
        const artifactResponse = approvalArtifacts.handle(url.pathname, init);
        if (artifactResponse) return artifactResponse;
        if (url.pathname === '/v1/machines/m-target') return Response.json({
            machine: guestResumeHttp?.machine ?? ownerMachineRow('m-target'),
        });
        if (method === 'POST' && url.pathname.startsWith('/v1/actions/')) {
            const actionResponse = await sendHome?.handle(url, init) ?? await descriptorHome?.handle(url, init);
            if (actionResponse) return actionResponse;
        }
        if (method === 'POST' || method === 'PATCH') {
            const body: unknown = JSON.parse(String(init?.body ?? '{}'));
            if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Malformed HTTP write fixture');
            const write: HttpWrite = { url, method, body: body as Record<string, unknown>,
                authorization: new Headers(init?.headers).get('authorization') };
            httpWrites.push(write);
            if (url.pathname === '/v1/actions/machines.managed.inspect' && managedWakeMachine) {
                const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
                if (!envelope.target) throw new Error('Managed inspection requires its captured Machine target');
                if (managedInspectAskFirst) {
                    // The native daemon, not a client-local policy mock, owns this
                    // Ask receipt. Persist its real signed origin through the Home Artifact codec.
                    const [{ captureLazyActionAccountContext }, { readOriginalAccountActionAuthentication }] = await Promise.all([
                        import('@/sync/ops/actions/actionAccountContext'), import('@/sync/api/externalActionAccountTransport'),
                    ]);
                    const installationKey = installationKeyPairFixture(new Uint8Array(32).fill(7));
                    const account = await captureLazyActionAccountContext(runtime.serverId);
                    let artifactId: string;
                    try {
                        const controller = managedWakeMachine.controller;
                        if (!controller) throw new Error('The native managed-inspection fixture requires its installed controller.');
                        const authorization = { v: 1 as const, token: 'native-inspect-authorization', binding: {
                            accountId: 'account-a', authentication: readOriginalAccountActionAuthentication(account.credentials.token),
                            serverIdentityId: managedWakeMachine.homeId, machineId: controller.machineId,
                            custodianAccountId: 'account-a', installationId: controller.installationId,
                            actionId: 'machines.managed.inspect' as const, requestId: envelope.requestId, target: envelope.target,
                            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                        } };
                        const request = StoredApprovalRequestSchema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
                            createdBy: { surface: 'system' }, requestedSurface: 'ui', actionId: 'machines.managed.inspect',
                            actionArgs: envelope.input, summary: 'Inspect the retained Machine',
                            executionOriginV1: { v: 1, authority: 'present_user', surface: 'ui', caller: { kind: 'host' },
                                serverId: runtime.serverId, serverIdentityId: managedWakeMachine.homeId, accountId: 'account-a',
                                machineId: controller.machineId, target: envelope.target, actionId: 'machines.managed.inspect',
                                requestId: envelope.requestId, externalActionExecutionAuthorization: authorization,
                                externalActionInputSignature: signExternalActionApprovalInputV1({ authorizationToken: authorization.token,
                                    actionId: 'machines.managed.inspect', input: envelope.input, target: envelope.target,
                                    privateKey: installationKey.secretKey }) } });
                        artifactId = await account.createArtifact(buildApprovalRequestArtifactHeaderV1(request), JSON.stringify(request));
                    } finally { account.dispose(); }
                    return Response.json({ v: 1, actionId: 'machines.managed.inspect', requestId: envelope.requestId,
                        execution: { ok: true, result: { kind: 'approval_request_created', artifactId, actionId: 'machines.managed.inspect' } } });
                }
                return Response.json({ v: 1, actionId: 'machines.managed.inspect', requestId: envelope.requestId,
                    execution: { ok: true, result: { machine: managedWakeMachine } } });
            }
            if (url.pathname === '/v2/sessions/s1/unarchive' && method === 'POST') return unarchiveResponse();
            if (url.pathname === '/v2/sessions/s1/pending/wake-message/withdraw') return Response.json({ ok: true, outcome: 'removed' });
            if (url.pathname === '/v2/sessions/s1/pending' && method === 'POST') return enqueueResponse(write);
            if (url.pathname.startsWith('/v2/sessions/s1/pending/') && method === 'PATCH') {
                // The controller is outside this UI process. Its new Ask uses
                // the real Artifact writer and replay owner below; native
                // policy admission is exercised in managedMachineActionAdapter.test.ts.
                if (managedRecoveryCreatesAsk && write.body.resumeWhenAvailable === true) {
                    await createManagedStartAsk('fresh-wake-request');
                }
                // The route acknowledges the stored action it accepted, as the canonical result schema requires.
                return Response.json({ ok: true, didUpdate: !homeKeepsMessageQueued, requestedAction: write.body.requestedAction });
            }
        }
        return null;
    },
});
const { SessionView } = await import('@/components/sessions/shell/SessionView');
const { SessionChatFooter } = await import('@/components/sessions/transcript/ChatFooter');
const { useSessionDestinationAccountBinding } = await import('@/components/sessions/viewer/SessionViewerDestinationScope');
const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
const { emitSessionResumeRequest } = await import('@/components/sessions/model/sessionResumeRequests');
const { publishMachineContributionRegistryProjectionInvalidation } = await import('@/sync/ops/machineContributionRegistryProjection');
const { clearDaemonMergedProjectionCacheForTests, loadDaemonMergedProjectionCacheEntry } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
const { patchAgentInputLocalUiState, readAgentInputLocalUiState, clearAgentInputLocalUiState } = await import('@/sync/domains/input/draftValues/agentInputLocalUiStateStore');
const { deleteSessionDraft, getSessionDraftSnapshot, writeExistingSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
const { loadPendingOutboxForSession, removePendingOutboxMessage } = await import('@/sync/domains/state/pendingOutboxPersistence');

function scope() { return { serverId: runtime.serverId, accountId: 'account-a' }; }
const draftOwner = { kind: 'session', sessionId: 's1' } as const;
function currentSession() { return storage.getState().sessions.s1; }
function updateSession(patch: Partial<Session>) {
    storage.getState().applySessions([{ ...currentSession(), ...patch }]);
}
function setMachineOnline(online: boolean, facts: Parameters<typeof createMachineFixture>[0] = {}) {
    storage.getState().applyMachines([createMachineFixture({
        ...facts,
        id: 'm-target', storageMode: 'plain', active: online, activeAt: online ? Date.now() : 0,
    })], true, { sourceServerId: runtime.serverId });
}
function pendingWrites() { return httpWrites.filter(write => write.url.pathname === '/v2/sessions/s1/pending' && write.method === 'POST'); }
function actionWrites() { return httpWrites.filter(write => write.url.pathname.startsWith('/v2/sessions/s1/pending/') && write.method === 'PATCH'); }

async function createManagedStartAsk(requestId: string): Promise<string> {
    if (!managedWakeMachine?.controller) throw new Error('Missing managed wake controller fixture');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const actionId = 'machines.managed.power.set';
    const request = StoredApprovalRequestSchema.parse({ v: 2, status: 'open', createdAtMs: Date.now(), updatedAtMs: Date.now(),
        createdBy: { surface: 'system' }, requestedSurface: 'cli', approval: { flow: 'blocking', result: 'required' }, actionId,
        actionArgs: { homeId: managedWakeMachine.homeId, managedId: managedWakeMachine.id, intent: 'start', when: 'now', expectedRevision: 1 },
        summary: 'Start Build box', executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli', caller: { kind: 'host' },
            serverId: runtime.serverId, serverIdentityId: managedWakeMachine.homeId, accountId: 'account-a',
            machineId: managedWakeMachine.controller.machineId, target: { kind: 'machine', machineId: managedWakeMachine.controller.machineId },
            actionId, requestId },
    });
    const account = await captureLazyActionAccountContext(runtime.serverId);
    try { return await account.createArtifact(buildApprovalRequestArtifactHeaderV1(request), JSON.stringify(request)); }
    finally { account.dispose(); }
}
function resumeCalls() { return rpcCalls.filter(call => call.method === RPC_METHODS.SPAWN_HAPPY_SESSION || call.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE); }
function acceptedEnqueue(write: HttpWrite, didWrite = true) {
    return Response.json({ didWrite, requestedAction: write.body.requestedAction, pending: { localId: write.body.localId } });
}
function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(resolvePromise => { resolve = resolvePromise; });
    return { promise, resolve };
}
const issueAttachmentCatalogEntry = {
    id: 'acme.issues/issue', pluginId: 'acme.issues', identity: { pluginId: 'acme.issues', localId: 'issue' },
    occurrenceId: 'issues-generation-1',
    definition: { id: 'issue', title: 'Issue', icon: 'file', cardinality: 'many',
        valueSchema: { type: 'object', required: ['issueId'], properties: { issueId: { type: 'integer' } }, additionalProperties: false } },
} satisfies PluginProjectedComposerAttachmentEntryV1;
const composerAttachments = [{
    v: 1 as const, instanceId: 'issue-42', attachment: { pluginId: 'acme.issues', localId: 'issue' },
    key: '42', value: { issueId: 42 }, presentation: { label: 'Issue #42', typeLabel: 'Issue' },
}];
const resetQuotaSource = { bindingKind: 'account' as const,
    ref: { service: { pluginId: 'acme.quota', localId: 'oauth' }, accountId: 'work' } };
function configureResetQuota(stale = false) {
    const now = Date.now();
    const observedAtMs = stale ? now - 10_000 : now;
    const recordKey = { providerId: 'anthropic', accountSubjectId: 'work', subjectKind: 'account' as const, quotaScope: 'account' as const };
    resetQuotaSnapshot = ProviderAccountUsageSnapshotV1Schema.parse({ v: 1,
        recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: 'anthropic',
        accountSubject: { kind: 'providerSubject', id: 'work' }, observedAtMs, fetchedAtMs: observedAtMs,
        staleAfterMs: stale ? 1 : 60_000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data',
        meters: [{ meterId: 'requests', label: 'Requests', used: 50, limit: 100, utilizationPct: 50, unit: 'requests',
            resetsAt: now + 60_000, windowDurationMs: 3_600_000, status: 'ok', details: {} }],
    });
    return PendingResetStartBindingV1Schema.parse({ source: resetQuotaSource, recordId: resetQuotaSnapshot.recordId,
        meterId: 'requests', witness: { observedAtMs, id: 'history-1' } });
}
async function enableResetStartProtocol() {
    pendingProtocolVersion = 4;
    const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
    resetServerFeaturesClientForTests();
}
async function setComposerAttachmentProjection(entriesById: Readonly<Record<string, PluginProjectedComposerAttachmentEntryV1>>, generation = 1) {
    if (!storage.getState().machines['m-target']) setMachineOnline(true);
    projection = PluginProjectionV2Schema.parse({ v: 2, generation, familiesById: {
        composerAttachments: { family: 'composerAttachments', entriesById },
    } });
    publishMachineContributionRegistryProjectionInvalidation({ machineId: 'm-target', serverId: runtime.serverId }, 'authority');
    await loadDaemonMergedProjectionCacheEntry({ sections: 'complete', machineId: 'm-target', serverId: runtime.serverId });
    await flushHookEffects();
}
function durablePendingRow(localId: string, action: 'send_now' | 'enqueue' = 'send_now'): PendingMessage {
    return { id: `pending-${localId}`, localId, createdAt: 200, updatedAt: 200, source: 'server_pending', messageRole: 'user',
        pendingOutboxScope: scope(), pendingDeliveryStatus: 'server_queued', pendingRequestedAction: { v: 1, kind: action }, text: 'parked input',
        rawRecord: { role: 'user', content: { type: 'text', text: 'parked input' } } };
}
const conversationGone = {
    v: 1 as const, scope: 'primary_session' as const, status: 'failed' as const, source: 'agent_session_error' as const, occurredAt: 301,
    code: 'AGENT_RESUME_PROVIDER_STATE_MISSING',
    failureCause: { phase: 'thread_open' as const, failureReason: 'unclassified_provider_error' as const, retryable: false },
};
const refusedRow = { pendingDeliveryStatus: 'blocked', pendingDeliveryBlockedReason: 'provider_rejected_before_acceptance',
    pendingDeliveryRuntimeIssue: conversationGone } as const;
async function publishDurablePendingState(
    row: PendingMessage,
    authorization: Session['pendingActivationAuthorization'] = null,
    failureDetails?: Session['pendingActivationFailureDetails'],
) {
    await act(async () => {
        updateSession({ active: false, presence: 0, pendingActivationAuthorization: authorization ? {
            ...authorization, requestedAt: Math.max(authorization.requestedAt, currentSession().activeAt + 1),
        } : null, ...(failureDetails ? { pendingActivationFailureDetails: failureDetails } : {}) });
        storage.getState().applyPendingSnapshot('s1', { messages: [row], discarded: [] });
    });
}

describe('SessionView (sendMessage resumeInactive pendingQueue)', () => {
    function sessionViewFrame(props: Readonly<{
        routeServerId?: string;
        presentation?: SessionViewPresentation;
        presentationKey?: string;
        children?: React.ReactNode;
    }> = {}) {
        return (
            <DestinationInstanceHost tabId="queue-session" ref={{ kind: 'session', params: {
                id: 's1', serverId: props.routeServerId ?? runtime.serverId,
            } }} pathname="/session/s1" focused visible navigation={{
                push: routerPushSpy, pushRetainingCurrent: routerPushSpy, replace: vi.fn(), back: vi.fn(),
            }}>
                {props.children}
                <SessionView key={props.presentationKey} id="s1" routeServerId={props.routeServerId} presentation={props.presentation} />
            </DestinationInstanceHost>
        );
    }
    async function renderSessionView(props: Parameters<typeof sessionViewFrame>[0] = {}) {
        if (!storage.getState().machines['m-target']) setMachineOnline(true);
        const screen = await renderScreen(sessionViewFrame(props), { wrapper: runtime.Wrapper });
        await flushHookEffects();
        return screen;
    }
    function findAgentInput(screen: Awaited<ReturnType<typeof renderSessionView>>) {
        const inputs = screen.tree.findAllByType('AgentInput' as any);
        return inputs[inputs.length - 1] ?? findTestInstanceByTypeWithProps(screen.tree, 'AgentInput' as any, {});
    }
    // Queued input waiting on the Session speaks on the composer's one status line, with its one action.
    function queueLine(screen: Awaited<ReturnType<typeof renderSessionView>>) {
        return findAgentInput(screen).props.connectionStatus as
            | { text: string; detail?: string; wrapText?: boolean; action?: { label: string; onPress: () => unknown } }
            | undefined;
    }
    async function pressQueueLineAction(screen: Awaited<ReturnType<typeof renderSessionView>>, label: string) {
        const status = queueLine(screen);
        expect(status?.action?.label).toBe(label);
        await act(async () => { await status!.action!.onPress(); });
    }
    async function changeText(screen: Awaited<ReturnType<typeof renderSessionView>>, text: string) {
        await act(async () => { findAgentInput(screen).props.onChangeText(text); });
    }
    async function send(screen: Awaited<ReturnType<typeof renderSessionView>>, options?: Record<string, unknown>) {
        await act(async () => { findAgentInput(screen).props.onSend(options); });
    }
    async function waitForSubmittedDraft(screen: Awaited<ReturnType<typeof renderSessionView>>) {
        await vi.waitFor(() => expect(findAgentInput(screen).props.isSending).toBe(false));
        await flushHookEffects();
    }
    async function expectHomeSend(expected: Partial<ComposerSendInput>) {
        await vi.waitFor(() => expect(homeSends.at(-1)).toMatchObject({
            machineId: 'm-target',
            input: { sessionId: 's1', ...expected },
        }));
        return homeSends.at(-1)!.localId;
    }

    async function expectRestingPendingSend(message: string) {
        await vi.waitFor(() => expect(pendingWrites()).toHaveLength(1));
        const { body } = pendingWrites()[0]!;
        expect(body).toMatchObject({
            requestedAction: { v: 1, kind: 'enqueue' },
            resumeWhenAvailable: true,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: message } } },
        });
        expect(homeSends).toHaveLength(0);
        if (typeof body.localId !== 'string') throw new Error('Pending Send has no message identity');
        return body.localId;
    }

    async function sendPendingInput(screen: Awaited<ReturnType<typeof renderSessionView>>, text: string) {
        await changeText(screen, text);
        await send(screen);
        const localId = await expectRestingPendingSend(text);
        await waitForSubmittedDraft(screen);
        expect(readComposerText(findAgentInput(screen))).toBe('');
        return { ...durablePendingRow(localId, 'enqueue'), localId, text, authorAccountId: 'account-a',
            rawRecord: { role: 'user', content: { type: 'text', text } } as const };
    }

    async function publishFailedStoppedInput(
        row: Awaited<ReturnType<typeof sendPendingInput>>,
        details: NonNullable<Session['pendingActivationFailureDetails']>,
        issue?: PendingMessage['pendingDeliveryRuntimeIssue'],
    ) {
        // Home blocks the same admitted input and retains the daemon's activation stamp.
        await publishDurablePendingState({ ...row, pendingDeliveryStatus: 'blocked',
            pendingDeliveryBlockedReason: details.reason === 'spawn-rejected' ? 'runtime_config_blocked' : 'session_input_target_unavailable',
            ...(issue ? { pendingDeliveryRuntimeIssue: issue } : {}) },
        { requestId: row.localId, requestedAt: row.createdAt, status: 'failed', failureCode: 'runtime_start_failed' }, details);
        expect(storage.getState().sessionPending.s1.messages).toMatchObject([{ localId: row.localId, text: row.text }]);
        expect(modalMockState.current?.spies.alert).not.toHaveBeenCalled();
    }

    beforeEach(async () => {
        // The mounted composer is iOS. Use native MMKV for its attachment receipt keys.
        await installLegacyNativeMmkvBoundaryForTest();
        const home = {
            serverUrl: homeOrigin, serverIdentityId: runtime.serverIdentityId, accountId: 'account-a',
            machineId: 'm-target', installationId: 'owner-installation', tokenEpoch: 0,
        };
        [sendHome, descriptorHome] = await Promise.all([
            createExternalActionAccountHttpBoundary({
                ...home, actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
                failure: parseActionExecuteFailure,
                execute: async (authoredInput, { target, requestId }) => {
                    const input = SessionSendMessageInputSchema.parse(authoredInput);
                    if (!('message' in input) || !requestId) throw new Error('Expected a composer Send request');
                    // Home assigns a message identity when the authored input omits one.
                    const localId = input.localId ?? requestId;
                    homeSends.push({ input, localId, machineId: target.machineId });
                    const result = await homeSendResult(localId);
                    return 'ok' in result ? result : SessionMessageSendResultV1Schema.parse(result);
                },
            }),
            createExternalActionAccountHttpBoundary({
                ...home, actionId: 'action.spec.get',
                execute: () => ({ actionSpec: actionSpecToActionDefinitionV1(getActionSpec(SESSION_MESSAGE_SEND_ACTION_ID_V1), {
                    surface: 'ui', includeOutputSchema: false,
                }) }),
            }),
        ]);
        homeSends.length = 0;
        homeShowsMachine = true;
        homeMachineRevokedAt = null;
        replacementAgentInstalled = true;
        homeSendResult = localId => ({ status: 'accepted', localId });
        const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
        await prepareSessionDraftPersistenceStorage();
        (globalThis as { __DEV__?: boolean }).__DEV__ = false;
        httpWrites.length = 0;
        pendingReads.length = 0;
        runSessionOpenEffects = false;
        queueComputerOffline = false;
        showQueueTranscript = false;
        showFullTranscript = false;
        readStopRecordForTest = null;
        rpcCalls.length = 0;
        providerBindingAnswer = null;
        sessionOpenDisabled = false;
        sessionOpenAskFirst = false;
        resetStartAskFirst = false;
        pendingProtocolVersion = 5;
        resetQuotaSnapshot = null;
        heldResetQuotaRead = null;
        managedInspectAskFirst = false;
        managedWakeMachine = null;
        managedRecoveryCreatesAsk = false;
        homeKeepsMessageQueued = false;
        pendingReadOverride = null;
        inventoryReadOverride = null;
        managedReadGate = null;
        approvalArtifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {} });
        clearDaemonMergedProjectionCacheForTests();
        enqueueResponse = async write => acceptedEnqueue(write);
        unarchiveResponse = () => Response.json({ success: true, archivedAt: null });
        resumeResponse = async () => ({ type: 'error', errorCode: 'DAEMON_RPC_UNAVAILABLE', errorMessage: 'Daemon RPC is not available' });
        loseResumeReply = null;
        guestResumeHttp = null;
        storage.setState({ settings: { ...storage.getState().settings,
            actionsSettingsV1: { v: 1, actions: {} },
            experiments: true, featureToggles: {}, sessionMessageSendMode: 'server_pending',
            sessionBusySteerSendPolicy: 'steer_immediately', sessionInactiveResumePolicy: 'when_available',
        }, localSettings: { ...storage.getState().localSettings, uiMultiPanePanelsEnabled: false } });
        storage.getState().applySessions([createSessionFixture({
            id: 's1', serverId: runtime.serverId, active: false, activeAt: 100, presence: 0, seq: 0,
            pendingVersion: 2, metadata: { machineId: 'm-target', host: 'tester.local', flavor: 'codex', version: '999.0.0',
                path: '/tmp/target', homeDir: '/tmp', codexSessionId: 'codex-session-1' },
        })]);
        storage.getState().applyPendingSnapshot('s1', { messages: [], discarded: [] });
        clearSessionDraftValuesForSession(scope(), 's1', { reason: 'composerClear' });
        clearAgentInputLocalUiState(scope(), draftOwner);
        routerPushSpy.mockReset();
        modalMockState.current?.spies.alert.mockReset();
        modalMockState.current?.spies.confirm.mockReset();
        modalMockState.current?.spies.confirm.mockResolvedValue(true);
    });
    afterEach(async () => {
        acpCatalog = undefined;
        sendHome = undefined;
        descriptorHome = undefined;
        guestResumeHttp = null;
        sessionOpenDisabled = false;
        sessionOpenAskFirst = false;
        resetStartAskFirst = false;
        pendingProtocolVersion = 5;
        for (const row of await loadPendingOutboxForSession('s1', scope())) await removePendingOutboxMessage('s1', row.localId, scope());
        // The next test starts with another device key and could not open files that this one left.
        const { clearSessionAttachmentDrafts, resolveSessionAttachmentDraftScope, sessionAttachmentDraftKey } = await import('@/components/sessions/attachments/sessionAttachmentDraftStore');
        const { flushAttachmentDraftsForKey } = await import('@/components/sessions/attachments/attachmentDraftMemoryStore');
        const attachmentScope = resolveSessionAttachmentDraftScope({ ...scope(), sessionId: 's1' });
        clearSessionAttachmentDrafts(attachmentScope);
        await flushAttachmentDraftsForKey(sessionAttachmentDraftKey(attachmentScope));
        clearSessionDraftValuesForSession(scope(), 's1', { reason: 'composerClear' });
        clearAgentInputLocalUiState(scope(), draftOwner);
        (globalThis as { __DEV__?: boolean }).__DEV__ = previousDev;
    });

    it('counts the owner’s queued Follow as an update waiting for the next turn', async () => {
        const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
        const ownerAccountId = 'account-a';
        updateSession({ ownerAccountId, active: true, activeAt: Date.now(), presence: 'online' });
        const follow = SessionFollowInputV1Schema.parse({ v: 1, delivery: 'next_turn',
            original: { sourceSessionId: 'worker', sourceTurn: { id: 'turn-1', status: 'completed' } },
            event: { kind: 'finished' } });
        pendingReadOverride = () => Response.json({ pending: [{
            localId: 'queued-follow', messageRole: 'user', authorAccountId: ownerAccountId, hostFollowInput: follow,
            accountActor: { v: 1, accountId: ownerAccountId, profile: null },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Followed work finished' } } },
            status: 'queued', position: 0, createdAt: 200, updatedAt: 200,
        }] });
        await getSyncSingleton().fetchPendingMessages('s1');
        expect(storage.getState().sessionPending.s1?.messages).toEqual([
            expect.objectContaining({ localId: 'queued-follow', accountActor: expect.objectContaining({ accountId: ownerAccountId }) }),
        ]);
        const screen = await renderSessionView();
        try {
            expect(queueLine(screen)?.text).toContain('session.pendingMessages.updatesWaiting');
        } finally { await screen.unmount(); }
    });

    it('opens a new Session draft instead of retrying a non-retryable continuation refusal', async () => {
        showQueueTranscript = true;
        updateSession({ activeAt: 300, pendingActivationAuthorization: null, lastRuntimeIssue: {
            v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error', occurredAt: 301,
            code: 'codex_continuation_unreachable',
            failureCause: { phase: 'thread_open', failureReason: 'unclassified_provider_error', retryable: false },
        } });
        storage.getState().applyPendingSnapshot('s1', { messages: [{ ...durablePendingRow('refused'),
            pendingDeliveryStatus: 'blocked', pendingDeliveryBlockedReason: 'provider_rejected_before_acceptance',
        }], discarded: [] });
        const screen = await renderSessionView();
        try {
            // The refused message says why and holds the one step that helps; the composer doesn't say it again.
            expect(screen.findByTestId('pendingMessages.blockedDeliveryReason:pending-refused')?.props.children)
                .toContain('workflows.problem.conversationUnavailable');
            expect(queueLine(screen)).toBeUndefined();
            expect(screen.findByTestId('pendingMessages.sendNow:pending-refused')).toBeNull();
            expect(screen.getTextContent()).toContain('sessionInfo.newSessionSameSetup');
            await screen.pressByTestIdAsync('pendingMessages.recovery:pending-refused');
            await vi.waitFor(() => expect(routerPushSpy).toHaveBeenCalledWith(expect.objectContaining({
                pathname: '/new', params: expect.objectContaining({ draftId: expect.any(String) }),
            })));
            const route = routerPushSpy.mock.calls.at(-1)?.[0] as { params: { draftId: string } };
            const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
            expect(readNewSessionDraftFromRepository({ scope: scope(), draftId: route.params.draftId }))
                .toMatchObject({ selectedMachineId: 'm-target', input: '' });
            expect(resumeCalls()).toHaveLength(0);
            expect(pendingWrites()).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it.each([
        { name: 'a start failure whose conversation is gone', running: false },
        // Claude asks for its conversation with the first message, so the Session already runs when it is refused.
        { name: 'a message refused because the conversation is gone', running: true },
    ])('continues $name through the same draft flow as a failed Resume', async ({ running }) => {
        updateSession({ active: running, activeAt: 300, pendingActivationAuthorization: null, lastRuntimeIssue: running ? null : conversationGone });
        if (running) storage.getState().applyPendingSnapshot('s1', { messages: [{ ...durablePendingRow('refused'),
            pendingDeliveryStatus: 'blocked', pendingDeliveryBlockedReason: 'provider_rejected_before_acceptance',
            pendingDeliveryRuntimeIssue: conversationGone,
        }], discarded: [] });
        modalMockState.current?.spies.show.mockClear();
        const screen = await renderSessionView();
        try {
            await screen.pressByTestIdAsync('session-start-failure-continue-with-history');
            // The child is this Session to the person: the continuation carries its "allow for this Session" rows.
            await vi.waitFor(() => expect(routerPushSpy).toHaveBeenCalledWith(expect.objectContaining({
                pathname: '/new', params: expect.objectContaining({ draftId: expect.any(String) }),
            })));
            const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
            expect(readNewSessionDraftFromRepository({ scope: scope(), draftId: routerPushSpy.mock.calls.at(-1)![0].params.draftId })?.continuedSession)
                .toMatchObject({ sourceContext: { sourceSessionId: 's1', continuation: true } });
            expect(modalMockState.current?.spies.show).not.toHaveBeenCalled();
            expect(resumeCalls()).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it.each([
        { scenario: 'continued', outcome: 'hides the old refusal after the continuation is saved', offer: false },
        { scenario: 'forked', outcome: 'keeps the refusal after an ordinary replay fork', offer: true },
        { scenario: 'later-refusal', outcome: 'shows a later refusal in the old Session', offer: false },
        { scenario: 'queued-input', outcome: 'keeps the refusal while another input waits with a saved continuation', offer: true },
        { scenario: 'discarded-refusal', outcome: 'keeps the refusal while another input can still move with a saved continuation', offer: true },
    ])('$outcome', async ({ scenario, offer }) => {
        const continuation = scenario !== 'forked';
        const childId = `child-${scenario}`;
        updateSession({ active: false, activeAt: 300, seq: 2, lastRuntimeIssue: conversationGone, pendingActivationAuthorization: null });
        const action = 'session-start-failure-continue-with-history';
        const first = await renderSessionView();
        try {
            await first.pressByTestIdAsync(action);
            await vi.waitFor(() => expect(routerPushSpy).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/new' })));
        } finally { await first.unmount(); }

        const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const draftId = routerPushSpy.mock.calls.at(-1)![0].params.draftId;
        const source = readNewSessionDraftFromRepository({ scope: scope(), draftId })?.continuedSession?.sourceContext;
        expect(source).toMatchObject({ sourceSessionId: 's1', continuation: true });

        // Closing the authoring form before Send leaves the source available to continue.
        const returned = await renderSessionView();
        try {
            expect(returned.findByTestId(action)).not.toBeNull();

            // The Home publishes the child created by Send. No waiting input moved from the source transcript.
            const child = createSessionFixture({ id: childId, createdAt: 400, metadata: {
                path: '/tmp/target', host: 'tester.local', machineId: 'm-target', flavor: 'codex',
                forkV1: { v: 1, parentSessionId: source!.sourceSessionId, parentCutoffSeqInclusive: 2,
                    createdAtMs: 400, strategy: 'replay', ...(continuation ? { continuation: source!.continuation } : {}) },
            } });
            guestResumeHttp = { machine: ownerMachineRow('m-target'), request: async input =>
                new URL(String(input)).pathname === `/v2/sessions/${childId}`
                    ? Response.json(createPlainSessionByIdResponseFixture(child)) : null };
            const { sync } = await import('@/sync/sync');
            await act(async () => {
                await sync.ensureSessionVisibleForMessageRoute(childId, { serverId: runtime.serverId, hydrateMessages: false });
                if (scenario === 'queued-input' || scenario === 'discarded-refusal') {
                    const waiting = durablePendingRow('still-waiting', 'enqueue');
                    storage.getState().applyPendingSnapshot('s1', {
                        messages: scenario === 'queued-input' ? [waiting] : [],
                        discarded: scenario === 'discarded-refusal' ? [{
                            ...waiting, discardedAt: 402, discardedReason: 'resume_failed',
                            pendingFailure: { code: 'resume_failed', errorDetail: { kind: 'launch_error', code: conversationGone.code } },
                        }] : [],
                    });
                }
            });
            expect(storage.getState().sessionListRowsByServerId[runtime.serverId]?.[childId]?.forkV1).toMatchObject({
                parentSessionId: 's1', ...(continuation ? { continuation: true } : {}),
            });
            expect.soft(returned.findByTestId(action) !== null).toBe(offer);
            if (scenario === 'later-refusal') {
                await act(async () => updateSession({ lastRuntimeIssue: { ...conversationGone, occurredAt: 401 } }));
                expect.soft(returned.findByTestId(action)).not.toBeNull();
            }
        } finally { await returned.unmount(); }

        const reopened = await renderSessionView();
        try {
            expect(reopened.findByTestId(action) !== null).toBe(offer || scenario === 'later-refusal');
        } finally {
            await reopened.unmount();
            storage.getState().deleteSession(childId, runtime.serverId);
        }
    });

    it.each([
        { outcome: 'keeps the offer when the input moves before a Session is created', anotherWaiting: false },
        { outcome: 'keeps the refusal while another input waits', anotherWaiting: true },
        { outcome: 'keeps the refusal while another refused input can still move', anotherWaiting: 'refused' },
    ])('$outcome', async ({ anotherWaiting }) => {
        updateSession({ active: false, activeAt: 300, lastRuntimeIssue: conversationGone, pendingActivationAuthorization: null });
        const { normalizeRawMessage } = await import('@happier-dev/session-core/raw');
        const { SESSION_MESSAGE_MOVED_TO_NEW_SESSION_REASON_V1 } =
            await import('@happier-dev/protocol/sessions/messages/sessionMessageDeliveryResolutionV1');
        const question = normalizeRawMessage('moved-question', 'moved-question', 299, {
            role: 'user', content: { type: 'text', text: 'Question that moved' },
        }, { seq: 1 });
        if (!question) throw new Error('Expected the question to normalize');
        const second = durablePendingRow('still-waiting', 'enqueue');
        const messages = anotherWaiting === true ? [second] : [];
        const discarded = anotherWaiting === 'refused' ? [{
            ...second, discardedAt: 302, discardedReason: 'resume_failed' as const,
            pendingFailure: { code: 'resume_failed' as const, errorDetail: { kind: 'launch_error' as const, code: conversationGone.code } },
        }] : [];
        storage.getState().applyPendingSnapshot('s1', {
            messages: [{ ...durablePendingRow('moved-question'), ...refusedRow }, ...messages], discarded,
        });
        showFullTranscript = true;
        const screen = await renderSessionView();
        try {
            await screen.pressByTestIdAsync('session-start-failure-continue-with-history');
            await vi.waitFor(() => expect(routerPushSpy).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/new' })));
            await act(async () => {
                storage.getState().applyPendingSnapshot('s1', { messages, discarded });
                storage.getState().applyMessages('s1', [{
                    ...question, notDelivered: { reason: SESSION_MESSAGE_MOVED_TO_NEW_SESSION_REASON_V1 },
                }]);
            });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('session.sourceContext.movedAway'));
            expect(screen.findByTestId('session-start-failure-continue-with-history')).not.toBeNull();
            if (!anotherWaiting) {
                routerPushSpy.mockClear();
                await screen.pressByTestIdAsync('session-start-failure-continue-with-history');
                await vi.waitFor(() => expect(routerPushSpy).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/new' })));
            }
        } finally { await screen.unmount(); }
    });

    it.each([
        { name: 'whose computer was off when the message was sent', active: false, onSession: true, row: {
            pendingDeliveryStatus: 'blocked', pendingDeliveryBlockedReason: 'session_input_target_unavailable' } },
        { name: 'whose computer was on', active: true, onSession: false, row: refusedRow },
        { name: 'whose message came from the CLI', active: false, onSession: false, row: { ...refusedRow,
            rawRecord: { role: 'user', content: { type: 'text', text: 'parked input' }, meta: { sentFrom: 'cli' } } } },
        { name: 'read again after a reload', active: false, onSession: true, reload: true, row: refusedRow },
    ] satisfies readonly { name: string; active: boolean; onSession: boolean; reload?: true; row: Partial<PendingMessage> }[],
    )('offers to continue a Session $name once its conversation is gone', async ({ active, onSession, reload, row }) => {
        updateSession({ active, activeAt: 300, lastRuntimeIssue: onSession ? conversationGone : null, pendingActivationAuthorization: null });
        const messages = [{ ...durablePendingRow('waiting', 'enqueue'), ...row }];
        // A reloaded page has the Session before its queue.
        if (reload) storage.setState(state => ({ sessionPending: Object.fromEntries(
            Object.entries(state.sessionPending).filter(([sessionId]) => sessionId !== 's1')) }));
        else storage.getState().applyPendingSnapshot('s1', { messages, discarded: [] });
        const screen = await renderSessionView();
        try {
            if (reload) await act(async () => storage.getState().applyPendingSnapshot('s1', { messages, discarded: [] }));
            await vi.waitFor(() => expect(screen.findByTestId('session-start-failure-continue-with-history')).not.toBeNull());
        } finally { await screen.unmount(); }
    });

    it('puts the person\'s waiting messages into the new draft in order, and leaves them waiting until it is sent', async () => {
        const waiting = (localId: string, patch: Partial<PendingMessage> = {}): PendingMessage => ({ ...durablePendingRow(localId, 'enqueue'),
            text: localId, accountActor: { v: 1, profile: null, serverId: runtime.serverId, accountId: 'account-a' }, ...patch });
        updateSession({ active: false, activeAt: 300, lastRuntimeIssue: conversationGone, pendingActivationAuthorization: {
            requestId: 'never-taken', requestedAt: 302, status: 'failed', failureCode: 'runtime_start_failed' } });
        const messages = [
            waiting('refused', refusedRow),
            waiting('uncertain', { pendingDeliveryStatus: 'blocked', pendingDeliveryBlockedReason: 'delivery_outcome_uncertain' }),
            waiting('queued'),
            waiting('with-file', { ...refusedRow, text: 'Read this\n\n[files]\n/tmp/target/notes.txt', displayText: 'Read this',
                rawRecord: { role: 'user', content: { type: 'text', text: 'Read this' }, meta: { happier: { kind: 'attachments.v1',
                    payload: { attachments: [{ name: 'notes.txt', path: '/tmp/target/notes.txt', sizeBytes: 3 }] } } } } }),
            waiting('from-somebody-else', { accountActor: { v: 1, profile: null, serverId: runtime.serverId, accountId: 'account-b' } }),
            waiting('never-taken', { pendingDeliveryStatus: 'blocked', pendingDeliveryBlockedReason: 'session_input_target_unavailable' }),
        ];
        storage.getState().applyPendingSnapshot('s1', { discarded: [], messages });
        const screen = await renderSessionView();
        try {
            httpWrites.length = 0;
            await screen.pressByTestIdAsync('session-start-failure-continue-with-history');
            await vi.waitFor(() => expect(routerPushSpy).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/new' })));
            const { draftId } = routerPushSpy.mock.calls.at(-1)![0].params;
            const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
            const draft = readNewSessionDraftFromRepository({ scope: scope(), draftId });
            expect(draft?.input).toBe('refused\n\nqueued\n\nnever-taken');
            // The form says that the file and the message that may have arrived stay; another person's isn't theirs to send.
            expect(draft?.continuedSession?.waiting).toEqual({ someStay: true, messages: ['refused', 'queued', 'never-taken'].map(id => ({ localId: id, text: id })) });
            expect(storage.getState().sessionPending.s1.messages.map(message => message.localId)).toEqual(messages.map(message => message.localId));
            expect(httpWrites.filter(write => write.url.pathname.includes('/pending'))).toEqual([]);
            deleteSessionDraft({ scope: scope(), address: { kind: 'newSession', draftId } });
        } finally { await screen.unmount(); }
    });

    it('moves a retained failed Resume into the continuation draft and leaves other refusals alone', async () => {
        routerPushSpy.mockClear();
        updateSession({ active: false, activeAt: 300, lastRuntimeIssue: {
            ...conversationGone, code: 'codex_continuation_unreachable',
        }, pendingActivationAuthorization: null });
        const discarded = ['codex_continuation_unreachable', 'backend_disabled'].map(code => ({
            ...durablePendingRow(code), text: code, discardedAt: 302, discardedReason: 'resume_failed' as const,
            accountActor: { v: 1 as const, profile: null, serverId: runtime.serverId, accountId: 'account-a' },
            pendingFailure: { code: 'resume_failed' as const, errorDetail: { kind: 'launch_error' as const, code } },
        }));
        storage.getState().applyPendingSnapshot('s1', { messages: [], discarded });
        const screen = await renderSessionView();
        try {
            await screen.pressByTestIdAsync('session-start-failure-continue-with-history');
            await vi.waitFor(() => expect(routerPushSpy).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/new' })));
            const { draftId } = routerPushSpy.mock.calls.at(-1)![0].params;
            const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
            const draft = readNewSessionDraftFromRepository({ scope: scope(), draftId });
            expect(draft?.input).toBe('codex_continuation_unreachable');
            expect(draft?.continuedSession?.waiting?.messages).toEqual([
                { localId: 'codex_continuation_unreachable', text: 'codex_continuation_unreachable' },
            ]);
            expect(storage.getState().sessionPending.s1.discarded).toEqual(discarded);
        } finally { await screen.unmount(); }
    });

    it('names the configured Agent in the chat notice when the ACP endpoint refuses the helper start', async () => {
        const { execFile } = await import('node:child_process');
        const { promisify } = await import('node:util');
        const { fileURLToPath } = await import('node:url');
        const { SessionRuntimeIssueV1Schema } = await import('@happier-dev/protocol/sessions/control/runtimeIssueV1');
        const { buildConfiguredAcpAgentSelectionV1 } = await import('@happier-dev/protocol/agents/executionTargetV1');
        const { flavor, runtimeDescriptorV1, agentId } = buildConfiguredAcpAgentSelectionV1('aaw-signed-out');
        const cli = new URL('../../../../../cli/', import.meta.url);
        const loader = new URL('../../packages/cli-common/registerSourceRuntime.mjs', cli);
        const { stdout } = await promisify(execFile)(process.execPath, [
            '--conditions=happier-source', '--import', loader.href, '--input-type=module', '-e', `
            import { RequestError } from '@agentclientprotocol/sdk/unstable';
            import { AcpAgentPeer } from './src/agent/acp/connection/AcpAgentPeer.ts';
            import { createPublicAcpDiagnostic } from './src/agent/acp/runtime/publicSession/diagnostic.ts';
            import { classifyPrimarySessionRuntimeIssue } from './src/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue.ts';
            import { projectRuntimeIssueForServer } from './src/api/session/client/transport/mutations/projectRuntimeIssueForServer.ts';
            const peer = new AcpAgentPeer({ request: async () => { throw new RequestError(-32000, 'Authentication required'); } }, new AbortController().signal);
            const error = await peer.newSession({ cwd: '/tmp/target', mcpServers: [] }).catch(error => error);
            const issue = classifyPrimarySessionRuntimeIssue({ provider: process.argv[1], cause: 'session_error', startupPhase: 'client_start',
                error: createPublicAcpDiagnostic('acp_session_start_failed', error.message, error), occurredAt: 301 });
            process.stdout.write(JSON.stringify(projectRuntimeIssueForServer(issue)));
            `, agentId,
        ], { cwd: fileURLToPath(cli), env: { ...process.env, TSX_TSCONFIG_PATH: fileURLToPath(new URL('tsconfig.json', cli)) } });
        const issue = SessionRuntimeIssueV1Schema.parse(JSON.parse(stdout));
        expect(issue).toMatchObject({ code: 'provider_endpoint_auth_required', source: 'auth_error', failureCause: {
            phase: 'authentication', failureReason: 'authentication_required', providerErrorCode: -32000,
        } });
        acpCatalog = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{
            id: 'aaw-signed-out', name: 'letter', title: 'Letter agent',
            launch: { kind: 'npm', package: 'fixture', version: '1.0', args: [] }, createdAt: 1, updatedAt: 1,
        }] });
        updateSession({ activeAt: 300, lastRuntimeIssue: issue, metadata: { ...currentSession().metadata!,
            flavor, runtimeDescriptorV1, acpConfiguredBackendV1: { v: 1, updatedAt: 1, backendId: 'aaw-signed-out', title: 'Old name' },
        } });
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await vi.waitFor(() => {
                const notice = screen.findByTestId('session-start-failure');
                expect(notice).not.toBeNull();
                expect(screen.getTextContent(notice!)).toContain('session.agentAuthRequired.message(agent=Letter agent)');
            });
        } finally { await screen.unmount(); }
    });

    it.each([
        { name: 'opens the "Runs through" list for an Agent that supports connected accounts', connectedAccounts: true },
        { name: 'opens the Agent page for an Agent without connected accounts', connectedAccounts: false },
    ])('$name when its sign-in was refused', async ({ connectedAccounts }) => {
        setMachineOnline(true);
        projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {}, agentsById: {
            codex: { id: 'codex', title: 'Codex', identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
                catalogAgentId: 'codex', isBuiltIn: true,
                capabilities: { sessions: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true } },
                ...(connectedAccounts ? { connectedAccounts: [{ purpose: 'primary',
                    service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } }] } : {}),
            },
        } });
        updateSession({ activeAt: 300, pendingActivationAuthorization: null, lastRuntimeIssue: {
            v: 1, scope: 'primary_session', status: 'failed', source: 'auth_error', occurredAt: 301,
            code: 'provider_endpoint_auth_required', agentId: 'codex',
        } });
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            if (connectedAccounts) {
                await vi.waitFor(() => expect(screen.findByTestId('session-start-failure-choose-account')).not.toBeNull());
                await screen.pressByTestIdAsync('session-start-failure-choose-account');
                expect(findAgentInput(screen).props.openActionChipRequest).toMatchObject({ chipKey: expect.any(String) });
                expect(routerPushSpy).not.toHaveBeenCalled();
            } else {
                await flushHookEffects();
                expect(screen.findByTestId('session-start-failure-choose-account')).toBeNull();
                await screen.pressByTestIdAsync('session-start-failure-sign-in');
                expect(routerPushSpy).toHaveBeenCalledOnce();
            }
            expect(resumeCalls()).toHaveLength(0);
            expect(pendingWrites()).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it.each([
        { name: 'leaves the start to a waiting message\'s own Send now', waiting: true },
        { name: 'offers Retry when no message waits', waiting: false },
    ])('$name once another account was chosen for a refused sign-in', async ({ waiting }) => {
        setMachineOnline(true);
        const serviceId = 'happier.agent.codex/openai-codex';
        projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {}, agentsById: {
            codex: { id: 'codex', title: 'Codex', identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
                catalogAgentId: 'codex', isBuiltIn: true,
                capabilities: { sessions: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true } },
                connectedAccounts: [{ purpose: 'primary', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } }],
            },
        } });
        updateSession({ activeAt: 300, pendingActivationAuthorization: null, lastRuntimeIssue: {
            v: 1, scope: 'primary_session', status: 'failed', source: 'auth_error', occurredAt: 301,
            code: 'provider_endpoint_auth_required', agentId: 'codex',
        }, metadata: { ...currentSession().metadata!, connectedServicesUpdatedAt: 302, connectedServices: { v: 2,
            bindingsByServiceId: { [serviceId]: { source: 'team_resource', resourceId: 'shared', deliveryMode: 'brokered' } } } } });
        if (waiting) storage.getState().applyPendingSnapshot('s1', { messages: [{ ...durablePendingRow('refused'),
            pendingDeliveryStatus: 'blocked', pendingDeliveryBlockedReason: 'provider_rejected_before_acceptance',
        }], discarded: [] });
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await vi.waitFor(() => expect(screen.findByTestId('session-start-failure')).not.toBeNull());
            await flushHookEffects();
            expect(screen.findByTestId('session-start-failure-choose-account')).toBeNull();
            expect(screen.findByTestId('session-start-failure-sign-in')).toBeNull();
            expect(screen.findByTestId('session-start-failure-retry') === null).toBe(waiting);
        } finally { await screen.unmount(); }
    });

    it.each([true, false])('says an unreadable attachment once: on its message while that waits (%s), else on the notice', async (waiting) => {
        setMachineOnline(true);
        const failureCause = { phase: 'turn_start', failureReason: 'unknown', code: 'composer_attachment_resolution_failed', retryable: false,
            preparationCause: { code: 'plugin_account_execution_artifact_unavailable', stage: 'dispatch' } } as const;
        const failed = { v: 1, scope: 'primary_session', status: 'failed', source: 'dependency_failure', failureCause } as const;
        updateSession({ activeAt: 300, pendingActivationAuthorization: null, lastRuntimeIssue: {
            ...failed, occurredAt: 301, code: 'attachment_unavailable', sanitizedPreview: 'Provider dependency failed' } });
        if (waiting) storage.getState().applyPendingSnapshot('s1', { messages: [{ ...durablePendingRow('refused'),
            pendingDeliveryStatus: 'blocked', pendingDeliveryBlockedReason: 'provider_rejected_before_acceptance',
            pendingDeliveryRuntimeIssue: { ...failed, occurredAt: 302, code: 'composer_attachment_resolution_failed', inputRejected: true },
        }], discarded: [] });
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await vi.waitFor(() => expect(screen.findByTestId('session-start-failure')).not.toBeNull());
            await flushHookEffects();
            const { t } = await import('@/text');
            const card = screen.getTextContent(screen.findByTestId('session-start-failure')!);
            expect(card).toContain(t('session.startFailure.title'));
            expect(card.includes(t('session.runtimeFailure.composerAttachmentPluginUnavailable'))).toBe(!waiting);
            expect(card).not.toContain(t('errors.errorWithCode', { message: 'Provider dependency failed', code: 'plugin_account_execution_artifact_unavailable' }));
        } finally { await screen.unmount(); }
    });

    it('keeps failed-start Retry available offline and opens the same Session after reconnect', async () => {
        setMachineOnline(true);
        const firstInput = durablePendingRow('first-input', 'enqueue');
        await publishDurablePendingState(firstInput, {
            requestId: firstInput.localId!, requestedAt: 300, status: 'failed', failureCode: 'runtime_start_failed',
        });
        updateSession({ lastRuntimeIssue: {
            v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error', occurredAt: 301,
            code: 'agent_session_error', agentId: 'opencode',
            failureCause: {
                phase: 'client_start', failureReason: 'unknown', code: 'agent_startup_transport_failed',
                actionCause: { phase: 'managed_service.health', errorClass: 'Error',
                    errorCode: 'plugin_managed_server_process_exited', httpStatus: null },
                providerErrorCode: 127,
            },
        } });
        const retry = 'session-start-failure-retry';
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await vi.waitFor(() => expect(screen.findByTestId(retry)).not.toBeNull());

            await act(async () => {
                publishMachineActivityForTest([storage.getState().machines['m-target']!], { active: false, activeAt: 0 });
            });
            expect(resolveMachineReachability(scope(), storage.getState().machines['m-target']!)).toBe('unreachable');
            expect(screen.findByTestId(retry)).not.toBeNull();
            await screen.pressByTestIdAsync(retry);
            expect(modalMockState.current?.spies.alert.mock.calls.at(-1)?.[1]).toBe('session.machineOfflineCannotResume');
            expect(screen.findByTestId(retry)).not.toBeNull();
            expect(resumeCalls()).toHaveLength(0);
            expect(actionWrites()).toHaveLength(0);

            await act(async () => {
                publishMachineActivityForTest([storage.getState().machines['m-target']!], { active: true, activeAt: Date.now() });
            });
            expect(resumeCalls()).toHaveLength(0);
            resumeResponse = async () => ({ type: 'success', sessionId: 's1' });
            await screen.pressByTestIdAsync(retry);
            await vi.waitFor(() => expect(resumeCalls()).toMatchObject([{ targetId: 'm-target', payload: { sessionId: 's1' } }]));
            expect(storage.getState().sessionPending.s1.messages).toMatchObject([{ localId: firstInput.localId }]);
            expect(pendingWrites()).toHaveLength(0);
            expect(homeSends).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it('lets a start failure go once another permission mode was chosen, and keeps the message that waits', async () => {
        setMachineOnline(true);
        updateSession({ activeAt: 300, pendingActivationAuthorization: null, lastRuntimeIssue: {
            v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error', occurredAt: 301,
            code: 'agent_tool_list_unsupported', agentId: 'codex',
        }, metadata: { ...currentSession().metadata!, permissionMode: 'yolo', permissionModeUpdatedAt: 300 } });
        storage.getState().applyPendingSnapshot('s1', { messages: [{ ...durablePendingRow('refused'),
            pendingDeliveryStatus: 'blocked', pendingDeliveryBlockedReason: 'provider_rejected_before_acceptance',
        }], discarded: [] });
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await vi.waitFor(() => expect(screen.findByTestId('session-start-failure')).not.toBeNull());
            await act(async () => { updateSession({ metadataVersion: currentSession().metadataVersion + 1,
                ownerMetadataView: { ...readSessionOwnerMetadataView(currentSession())!, permissionMode: 'default', permissionModeUpdatedAt: 302 } }); });
            await flushHookEffects();
            expect(screen.findByTestId('session-start-failure')).toBeNull();
            expect(storage.getState().sessionPending.s1?.messages).toHaveLength(1);
        } finally { await screen.unmount(); }
    });

    it('settles a Side Chat composer handoff when owner facts prove context cannot be restored', async () => {
        updateSession({ metadata: { ...currentSession().metadata!, codexSessionId: '', forkV1: {
            v: 1, parentSessionId: 'parent', parentCutoffSeqInclusive: 7,
            createdAtMs: 1000, strategy: 'replay', agentHint: { agentId: 'codex' },
        } } });
        const screen = await renderSessionView();
        const { createSideChatPresentation } = await import('@/components/sessions/sideChat/sideChatPresentation');
        const { presentSideChatSessionComposer, registerSideChatActionOwner } = await import('@/components/sessions/sideChat/sideChatActionOwner');
        const presentation = createSideChatPresentation(scope().serverId, true);
        const releaseSideChat = registerSideChatActionOwner({
            lifetime: { scope: scope(), isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
            presentation,
            isWindowPresented: () => true,
            open: async target => {
                expect(presentation.open(target)).toBe(true);
                return { status: 'applied' };
            },
            close: presentation.close,
        });
        try {
            expect(readSessionOwnerMetadataView(currentSession())).not.toBeNull();
            expect(screen.tree.findAllByType('AgentInput' as never)).toHaveLength(0);
            const noticeSeat = screen.findByTestId('session-notice-seat');
            const [notices] = React.Children.toArray(noticeSeat?.props.children);
            const noticeChildren = React.isValidElement<{ children: React.ReactNode }>(notices)
                ? notices.props.children : null;
            expect(React.Children.toArray(noticeChildren)).toContainEqual(expect.objectContaining({
                type: SessionChatFooter,
                props: expect.objectContaining({ bottomNotice: {
                    title: 'session.inactiveNotResumableNoticeTitle',
                    body: expect.stringContaining('session.inactiveNotResumableNoticeBody'),
                } }),
            }));
            expect(resumeCalls()).toHaveLength(0);
            expect(screen.findByTestId('session-start-failure-retry')).toBeNull();
            let outcome: boolean | undefined;
            await act(async () => {
                void presentSideChatSessionComposer({ scope: scope(), sessionId: 's1', needsAttachmentComposition: true })
                    .then(result => { outcome = result; });
            });
            expect(outcome).toBe(false);
        } finally {
            releaseSideChat();
            await screen.unmount();
        }
    });

    it.each(['managed_power_required', null, 'initial-pending-failure'] as const)(
        'keeps the mounted wake line loading until Sync inventory and the protected read answer (hold: %s)', async holdReason => {
        const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
        const controller = { machineId: 'controller', installationId: 'controller-installation' };
        managedWakeMachine = ManagedMachineV1Schema.parse({ id: 'managed-guest', homeId: runtime.serverIdentityId, custodianAccountId: 'account-a',
            launch: { provider: { pluginId: 'custom.native', localId: 'vm' }, schemaVersion: 1, name: 'Build box', choices: {} },
            resource: { contributionRef: { pluginId: 'custom.native', localId: 'vm' }, schemaVersion: 1, value: {} },
            controller, enrolledMachineId: 'm-target', creationState: 'active', allocation: 'bound',
            desired: 'stop', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
            observation: { observedAt: 10, availability: 'present', power: 'stopped', storage: 'retained' },
        });
        const inventory = deferred<void>();
        const observation = deferred<void>();
        const pendingRead = deferred<void>();
        managedReadGate = observation.promise;
        inventoryReadOverride = async () => {
            await inventory.promise;
            return Response.json(['m-target', 'controller'].map(id => ({
                ...createPlainMachineRowFixture({ id, accountId: 'account-a' }), active: false, activeAt: 0,
            })));
        };
        const pendingResponse = () => Response.json({ pending: [{ localId: 'wake-message', messageRole: 'user',
            requestedAction: { v: 1, kind: 'enqueue' }, content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Keep my message' } } },
            status: 'queued', deliveryStatus: { status: 'queued' }, position: 0, createdAt: 200, updatedAt: 200,
            ...(holdReason === 'managed_power_required' ? { activationHoldReason: holdReason } : {}),
        }] });
        pendingReadOverride = holdReason === 'initial-pending-failure' ? async () => {
            await pendingRead.promise;
            throw new Error('Pending transport unavailable');
        } : pendingResponse;
        // A reload has no Machine inventory or pending read yet. Let the real
        // Sync readers apply the responses rather than injecting projected rows.
        storage.setState({ machines: {}, machineListByServerId: {}, machineListStatusByServerId: {}, sessionPending: {} });
        updateSession({ pendingActivationAuthorization: { requestId: 'wake-message', requestedAt: 200, status: 'failed', failureCode: 'runtime_start_failed',
            managedWakeTargetV1: { homeId: runtime.serverIdentityId, managedId: 'managed-guest', enrolledMachineId: 'm-target', expectedIntentRevision: 1,
                controller, reason: 'admitted-work', origin: { kind: 'session-input', session: { homeId: runtime.serverIdentityId, sessionId: 's1' },
                    pendingRequestId: 'wake-message', requestedAt: 200 } } } });
        const inventoryRead = getSyncSingleton().refreshMachines();
        const screen = await renderScreen(sessionViewFrame(), { wrapper: runtime.Wrapper });
        const badge = () => (findAgentInput(screen).props.statusBadges as AgentInputStatusBadge[])
            .find(candidate => candidate.key === 'session-managedWake');
        try {
            if (holdReason === 'initial-pending-failure') {
                const initialRead = getSyncSingleton().fetchPendingMessages('s1').catch(error => error);
                await act(async () => { inventory.resolve(); observation.resolve(); await inventoryRead; });
                await vi.waitFor(() => {
                    const content = badge()?.renderPopover?.({ open: true, anchorRef: { current: null }, onRequestClose: () => {} });
                    expect(React.isValidElement<{ projection: { observedAt?: number } }>(content) && content.props.projection.observedAt).toBe(10);
                });
                expect(badge()?.testID).toBe('session.managedWake.loading.badge');
                await act(async () => { pendingRead.resolve(); expect(await initialRead).toBeInstanceOf(Error); });
                await vi.waitFor(() => expect(badge()?.testID).toBe('session.managedWake.deliveryUnknown.badge'));
                expect(storage.getState().sessionPending.s1?.isLoaded ?? false).toBe(false);
                pendingReadOverride = pendingResponse;
                await act(async () => { await getSyncSingleton().fetchPendingMessages('s1'); });
                await vi.waitFor(() => expect(queueLine(screen)?.action?.label).toBe('session.pendingActivation.actions.process_when_online'));
                const retained = storage.getState().sessionPending.s1!.messages;
                pendingReadOverride = () => { throw new Error('Pending refresh unavailable'); };
                await act(async () => {
                    await expect(getSyncSingleton().fetchPendingMessages('s1')).rejects.toThrow('Pending refresh unavailable');
                });
                expect(storage.getState().sessionPending.s1!.messages).toBe(retained);
                // A failed transport read can make Machine reachability
                // unknown; keep the retained queued state without promising
                // a currently admissible power action.
                expect(queueLine(screen)?.text).toMatch(/^session\.pendingActivation\.queued(?:_offline)?\.title$/);
                expect(pendingWrites()).toHaveLength(0);
                expect(actionWrites()).toHaveLength(0);
                expect(resumeCalls()).toHaveLength(0);
                return;
            }
            await act(async () => { await getSyncSingleton().fetchPendingMessages('s1'); });
            expect(storage.getState().sessionPending.s1).toMatchObject({ isLoaded: true, messages: [{ localId: 'wake-message' }] });
            expect(badge()?.testID).toBe('session.managedWake.loading.badge');
            expect(badge()?.label).toBe('common.loading');
            if (holdReason) {
                // Inventory answers first; the protected row still has not been read.
                await act(async () => { inventory.resolve(); await inventoryRead; });
                await vi.waitFor(() => expect(storage.getState().machineListStatusByServerId[runtime.serverId]).toBe('idle'));
                expect(badge()?.testID).toBe('session.managedWake.loading.badge');
                await act(async () => { observation.resolve(); });
                await vi.waitFor(() => expect(queueLine(screen)?.text).toBe('managedWake.refused'));
            } else {
                // Protected row answers first; a stored failure must wait for inventory.
                await act(async () => { observation.resolve(); });
                await vi.waitFor(() => {
                    const content = badge()?.renderPopover?.({ open: true, anchorRef: { current: null }, onRequestClose: () => {} });
                    expect(React.isValidElement<{ projection: { observedAt?: number } }>(content) && content.props.projection.observedAt).toBe(10);
                });
                expect(storage.getState().machineListStatusByServerId[runtime.serverId]).not.toBe('idle');
                expect(badge()?.testID).toBe('session.managedWake.loading.badge');
                await act(async () => { inventory.resolve(); await inventoryRead; });
                await vi.waitFor(() => expect(queueLine(screen)?.action?.label).toBe('session.pendingActivation.actions.process_when_online'));
            }
            expect(pendingWrites()).toHaveLength(0);
            expect(actionWrites()).toHaveLength(0);
            expect(resumeCalls()).toHaveLength(0);
        } finally {
            inventory.resolve(); observation.resolve(); pendingRead.resolve();
            await inventoryRead;
            await screen.unmount();
        }
    });

    it.each(['waiting', 'starting', 'connecting', 'resuming', 'storageLost', 'resourceAbsent', 'unknown', 'unavailable', 'deliveryUnknown', 'agentStartFailed'] as const)(
        'mounts the managed %s badge and its observed-stage popover instead of a generic pending banner', async kind => {
        const controller = { machineId: 'controller', installationId: 'controller-installation' };
        managedWakeMachine = ManagedMachineV1Schema.parse({ id: 'managed-guest', homeId: runtime.serverIdentityId, custodianAccountId: 'account-a',
            launch: { provider: { pluginId: 'custom.native', localId: 'vm' }, schemaVersion: 1, name: 'Build box', choices: {} },
            resource: { contributionRef: { pluginId: 'custom.native', localId: 'vm' }, schemaVersion: 1, value: {} },
            controller, enrolledMachineId: 'm-target', creationState: 'active', allocation: 'bound',
            desired: 'start', desiredWhen: 'now', intentRevision: 1,
            retention: { kind: 'unused', afterMs: 3600000, effect: 'stop' }, wakeOnAcceptedMessage: kind !== 'waiting',
            ...(kind === 'unknown' ? {} : { observation: { observedAt: 10,
                availability: kind === 'resourceAbsent' ? 'absent' as const : kind === 'unavailable' ? 'unavailable' as const : 'present' as const,
                power: kind === 'resourceAbsent' || kind === 'unavailable' ? 'unknown' as const
                    : kind === 'waiting' || kind === 'starting' ? 'stopped' as const : 'running' as const,
                storage: kind === 'storageLost' ? 'lost' as const : 'retained' as const } }),
            ...(kind === 'starting' ? { submittedNativeEffect: { intent: 'start', intentRevision: 1, requestId: 'start-a', controller } } : {}) });
        setMachineOnline(kind === 'resuming' || kind === 'agentStartFailed');
        storage.getState().applyMachines([createMachineFixture({ id: 'controller', active: false, activeAt: 0,
            metadata: { ...createMachineFixture().metadata!, host: 'Controller Mac', displayName: 'Controller Mac' } })], false, { sourceServerId: runtime.serverId });
        const row = { ...durablePendingRow('wake-message'), displayText: 'Original typed wake request' };
        await publishDurablePendingState(kind === 'deliveryUnknown' ? { ...row, pendingDeliveryStatus: 'server_delivering' } : row, {
            requestId: row.localId!, requestedAt: 200,
            ...(kind === 'agentStartFailed' ? { status: 'failed' as const, failureCode: 'runtime_start_failed' as const } : { status: 'waiting' as const }),
            managedWakeTargetV1: { homeId: runtime.serverIdentityId, managedId: 'managed-guest', enrolledMachineId: 'm-target', expectedIntentRevision: 1, controller,
                reason: 'admitted-work', origin: { kind: 'session-input', session: { homeId: runtime.serverIdentityId, sessionId: 's1' },
                    pendingRequestId: row.localId!, requestedAt: 200 } },
        });
        if (kind === 'waiting') {
            // Check now invalidates pending through the real Sync path. The
            // retained server row must survive that read, just as it does live.
            pendingReadOverride = () => Response.json({ pending: [{ localId: row.localId, messageRole: 'user',
                requestedAction: row.pendingRequestedAction, content: { t: 'plain', v: row.rawRecord },
                status: 'queued', deliveryStatus: { status: 'queued' }, position: 0, createdAt: row.createdAt, updatedAt: row.updatedAt,
            }] });
            writeExistingSessionDraft({ scope: scope(), sessionId: 's1', patch: { text: 'Another unsent draft' } });
        }
        const screen = await renderSessionView();
        if (kind === 'resuming') await act(async () => { storage.getState().markSessionResuming('s1'); });
        let badge: AgentInputStatusBadge | undefined;
        await vi.waitFor(() => {
            badge = (findAgentInput(screen).props.statusBadges as AgentInputStatusBadge[]).find(candidate => candidate.key === 'session-managedWake');
            expect(badge?.testID).toBe(`session.managedWake.${kind}.badge`);
        });
        // On its way is never called offline: the line under the messages says the same as the one above them.
        if (kind === 'starting' || kind === 'connecting') expect(queueLine(screen)?.text).toContain('session.pendingActivation.waking.title');
        else expect(queueLine(screen)?.text ?? '').not.toContain('session.pendingActivation.waking.title');
        expect(badge?.renderPopover).toBeTypeOf('function');
        expect(screen.findAllByTestId('session-pendingActivation')).toHaveLength(0);
        expect(resumeCalls()).toHaveLength(0);
        const content = badge!.renderPopover!({ open: true, anchorRef: { current: null }, onRequestClose: () => {} });
        expect(React.isValidElement<{ projection: { kind: string }; controllerName: string }>(content)).toBe(true);
        if (React.isValidElement<{ projection: { kind: string }; controllerName: string; onRetry?: () => void; onWithdraw?: () => void; onCheckNow?: () => void }>(content)) {
            expect(content.props.projection.kind).toBe(kind);
            expect(content.props.controllerName).toBe('Controller Mac');
            expect(typeof content.props.onRetry).toBe(kind === 'agentStartFailed' ? 'function' : 'undefined');
            expect(typeof content.props.onWithdraw).toBe(kind === 'deliveryUnknown' ? 'undefined' : 'function');
            expect(content.props.onCheckNow).toBeTypeOf('function');
            if (kind === 'waiting') {
                await act(async () => { content.props.onCheckNow?.(); });
                await vi.waitFor(() => expect({ failures: modalMockState.current?.spies.alert.mock.calls,
                    nativeRequest: httpWrites.find(write => write.url.pathname === '/v1/actions/machines.managed.inspect')?.body })
                    .toMatchObject({ failures: [], nativeRequest: { v: 1, target: { kind: 'machine', machineId: 'controller' },
                        input: { homeId: runtime.serverIdentityId, managedId: 'managed-guest' } } }));
                expect(readComposerText(findAgentInput(screen))).toBe('Another unsent draft');
                expect(storage.getState().sessionPending.s1.messages).toMatchObject([{ localId: 'wake-message', pendingDeliveryStatus: 'server_queued' }]);
                expect(pendingWrites()).toHaveLength(0);
                expect(actionWrites()).toHaveLength(0);
                expect(httpWrites.filter(write => write.url.pathname.endsWith('/power.set'))).toHaveLength(0);
                expect(resumeCalls()).toHaveLength(0);
                await vi.waitFor(() => {
                    const current = (findAgentInput(screen).props.statusBadges as AgentInputStatusBadge[])
                        .find(candidate => candidate.key === 'session-managedWake')?.renderPopover?.({ open: true, anchorRef: { current: null }, onRequestClose: () => {} });
                    expect(React.isValidElement<{ busy: boolean }>(current) && current.props.busy).toBe(false);
                });
                managedInspectAskFirst = true;
                await act(async () => {
                    content.props.onCheckNow?.();
                });
                await vi.waitFor(() => expect(approvalArtifacts.list()).toHaveLength(1));
                const approvalBody = approvalArtifacts.readPlainBody(approvalArtifacts.list()[0]!.id);
                if (approvalBody === null) throw new Error('Missing managed inspection approval');
                expect(StoredApprovalRequestSchema.parse(JSON.parse(approvalBody))).toMatchObject({
                    status: 'open', actionId: 'machines.managed.inspect',
                    actionArgs: { homeId: runtime.serverIdentityId, managedId: 'managed-guest' },
                });
                await vi.waitFor(() => {
                    const current = (findAgentInput(screen).props.statusBadges as AgentInputStatusBadge[])
                        .find(candidate => candidate.key === 'session-managedWake')?.renderPopover?.({ open: true, anchorRef: { current: null }, onRequestClose: () => {} });
                    expect(React.isValidElement<{ busy: boolean }>(current) && current.props.busy).toBe(true);
                });
                expect(httpWrites.filter(write => write.url.pathname === '/v1/actions/machines.managed.inspect')).toHaveLength(2);
                expect(modalMockState.current?.spies.alert.mock.calls).toEqual([]);
                expect(readComposerText(findAgentInput(screen))).toBe('Another unsent draft');
                expect(storage.getState().sessionPending.s1.messages).toMatchObject([{ localId: 'wake-message', pendingDeliveryStatus: 'server_queued' }]);
            }
            if (kind === 'agentStartFailed') {
                resumeResponse = async () => ({ type: 'success', sessionId: 's1' });
                await act(async () => { content.props.onRetry?.(); });
                await vi.waitFor(() => expect({ failures: modalMockState.current?.spies.alert.mock.calls, calls: resumeCalls() })
                    .toMatchObject({ failures: [], calls: [expect.objectContaining({ targetId: 'm-target',
                        payload: expect.objectContaining({ resume: 'codex-session-1', directory: '/tmp/target' }) })] }));
                expect(storage.getState().sessionPending.s1.messages).toMatchObject([{ localId: 'wake-message', pendingDeliveryStatus: 'server_queued' }]);
                expect(pendingWrites()).toHaveLength(0);
                expect(actionWrites()).toHaveLength(0);
                expect(findAgentInput(screen).props.connectionStatus?.text).toBe('session.resuming');
            }
            if (kind === 'storageLost') {
                await act(async () => { content.props.onWithdraw?.(); });
                await vi.waitFor(() => expect(readComposerText(findAgentInput(screen))).toBe('Original typed wake request'));
                expect(storage.getState().sessionPending.s1.messages).toEqual([]);
                expect(httpWrites.find(write => write.url.pathname === '/v2/sessions/s1/pending/wake-message/withdraw')?.body).toEqual({});
                expect(pendingWrites()).toHaveLength(0);
                expect(resumeCalls()).toHaveLength(0);
            }
        }
        await screen.unmount();
    });

    it('passes persisted composer UI state and expansion controls to AgentInput', async () => {
        writeExistingSessionDraft({ scope: scope(), sessionId: 's1', patch: { text: 'hello' } });
        patchAgentInputLocalUiState(scope(), draftOwner, { expanded: false, scrollY: 12, selection: { start: 1, end: 1 }, textLength: 5, fontScale: 1 });
        const screen = await renderSessionView();
        const input = findAgentInput(screen);
        expect(input.props.inputPersistence).toMatchObject({
            initialScrollY: 12, initialSelection: { start: 1, end: 1 }, restoreToken: expect.any(String),
        });
        expect(input.props.inputExpansion).toMatchObject({ expanded: false, collapsedMaxHeight: expect.any(Number) });
        await act(async () => { input.props.inputExpansion.onToggle(); });
        expect(findAgentInput(screen).props.inputExpansion.expanded).toBe(true);
        expect(readAgentInputLocalUiState(scope(), draftOwner)?.expanded).toBe(true);
        await screen.unmount();
    });

    it('lets a present person submit reset-start under the saved Ask policy', async () => {
        resetStartAskFirst = true;
        await enableResetStartProtocol();
        storage.setState({ settings: { ...storage.getState().settings,
            actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'session.pending.resetStart.set': { approvalRequiredSurfaces: ['ui'] } } }),
        } });
        const screen = await renderSessionView();
        try {
            await changeText(screen, 'Wait for capacity');
            await send(screen, { resetStart: configureResetQuota() });
            await vi.waitFor(() => expect(pendingWrites()[0]?.body).toMatchObject({
                requestedAction: { v: 1, kind: 'reset_start' },
                content: { t: 'plain', v: { content: { text: 'Wait for capacity' } } },
            }));
            await waitForSubmittedDraft(screen);
            expect(readComposerText(findAgentInput(screen))).toBe('');
            expect(resumeCalls()).toEqual([]);
            expect(approvalArtifacts.list()).toEqual([]);
        } finally { await screen.unmount(); }
    });

    it.each([true, false])('admits reset-start content and composer attachments as one held Pending action without waking the Session (didWrite: %s)', async didWrite => {
        await enableResetStartProtocol();
        enqueueResponse = async write => acceptedEnqueue(write, didWrite);
        await setComposerAttachmentProjection({ [issueAttachmentCatalogEntry.id]: issueAttachmentCatalogEntry });
        writeSessionDraftValue(scope(), 's1', 'structuredInput.composerAttachments', composerAttachments);
        const allowedModel = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'restricted-model' };
        storage.getState().applySessions([{ ...storage.getState().sessions['s1']!, permissionMode: 'yolo' }]);
        const screen = await renderSessionView({ presentation: { kind: 'embedded', composer: 'auto',
            allowedModels: [allowedModel], permissionModePicker: ['default'] } });
        await changeText(screen, 'Wait with this issue');
        const reset = configureResetQuota();
        try {
            await send(screen, { resetStart: reset });
            await vi.waitFor(() => expect(pendingWrites()).toHaveLength(1));
            expect(pendingWrites()[0]?.body).toMatchObject({
                requestedAction: { v: 1, kind: 'reset_start', reset },
                content: { t: 'plain', v: { content: { text: 'Wait with this issue' },
                    meta: { happierStructuredInputV1: { v: 1, composerAttachments },
                        permissionMode: 'default', model: 'restricted-model', modelSelectionV1: { ref: allowedModel } } } },
            });
            await waitForSubmittedDraft(screen);
            expect(readComposerText(findAgentInput(screen))).toBe('');
            expect(readSessionDraftValue(scope(), 's1', 'structuredInput.composerAttachments') ?? []).toEqual([]);
            expect(resumeCalls()).toHaveLength(0);
            expect(actionWrites()).toHaveLength(0);
            expect(approvalArtifacts.list()).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it('returns the canonical stale quota reason through the reset Action and keeps the composer draft', async () => {
        await enableResetStartProtocol();
        const reset = configureResetQuota(true);
        const screen = await renderSessionView();
        await changeText(screen, 'Keep this stale draft');
        const [{ sync }, { createFrontDoorActionExecute }] = await Promise.all([
            import('@/sync/sync'), import('@/sync/ops/actions/frontDoorRuntimeActionExecutor'),
        ]);
        try {
            const prepared = await sync.preparePendingResetStartInput('s1', 'Keep this stale draft', undefined, undefined, { serverId: runtime.serverId });
            const result = await createFrontDoorActionExecute()('session.pending.resetStart.set', {
                sessionId: 's1', ...prepared, reset, serverId: runtime.serverId,
            }, { surface: 'ui', defaultSessionId: 's1', serverId: runtime.serverId, expectedAccountId: 'account-a' });
            expect(result).toMatchObject({ ok: false, errorCode: 'reset_start_unavailable', details: { reason: 'quota_stale' } });
            await send(screen, { resetStart: reset });
            await vi.waitFor(() => expect(modalMockState.current?.spies.alert).toHaveBeenCalled());
            expect(modalMockState.current?.spies.alert).toHaveBeenCalledWith('common.error', 'usage.board.plans.resetStartStale');
            await waitForSubmittedDraft(screen);
            expect(readComposerText(findAgentInput(screen))).toBe('Keep this stale draft');
            expect(pendingWrites()).toHaveLength(0);
            expect(actionWrites()).toHaveLength(0);
            expect(resumeCalls()).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it('does not admit cancelled reset-start input when a captured quota read completes late', async () => {
        await enableResetStartProtocol();
        const reset = configureResetQuota();
        const release = deferred<void>();
        let reading = false;
        heldResetQuotaRead = { entered: () => { reading = true; }, release: release.promise };
        const screen = await renderSessionView();
        const [{ sync }, { createFrontDoorActionExecute }] = await Promise.all([
            import('@/sync/sync'), import('@/sync/ops/actions/frontDoorRuntimeActionExecutor'),
        ]);
        const cancellation = new AbortController();
        try {
            const prepared = await sync.preparePendingResetStartInput('s1', 'Cancelled input', undefined, undefined, { serverId: runtime.serverId });
            const pendingResult = createFrontDoorActionExecute()('session.pending.resetStart.set', {
                sessionId: 's1', ...prepared, reset, serverId: runtime.serverId,
            }, { surface: 'ui', defaultSessionId: 's1', serverId: runtime.serverId,
                expectedAccountId: 'account-a', signal: cancellation.signal });
            await vi.waitFor(() => expect(reading).toBe(true));
            cancellation.abort();
            release.resolve();
            expect((await pendingResult).ok).toBe(false);
            expect(pendingWrites()).toHaveLength(0);
            expect(actionWrites()).toHaveLength(0);
            expect(resumeCalls()).toHaveLength(0);
        } finally { release.resolve(); await screen.unmount(); }
    });

    it('submits an attachment-only composer draft to Home as structured input', async () => {
        await setComposerAttachmentProjection({ [issueAttachmentCatalogEntry.id]: issueAttachmentCatalogEntry });
        writeSessionDraftValue(scope(), 's1', 'structuredInput.composerAttachments', composerAttachments);
        const screen = await renderSessionView();
        try {
            expect(findAgentInput(screen).props.hasSendableAttachments).toBe(true);
            await send(screen);
            await expectHomeSend({ structuredInput: { v: 1, composerAttachments } });
            await waitForSubmittedDraft(screen);
            expect(modalMockState.current?.spies.alert).not.toHaveBeenCalled();
            expect(readSessionDraftValue(scope(), 's1', 'structuredInput.composerAttachments') ?? []).toEqual([]);
            expect(findAgentInput(screen).props.hasSendableAttachments).toBe(false);
        } finally { await screen.unmount(); }
    });

    it('keeps an uninstalled or incompatible persisted attachment visible, refuses its text send, and retains the draft until the exact current generation returns', async () => {
        await setComposerAttachmentProjection({ [issueAttachmentCatalogEntry.id]: issueAttachmentCatalogEntry });
        writeSessionDraftValue(scope(), 's1', 'structuredInput.composerAttachments', composerAttachments);
        const screen = await renderSessionView();
        expect(findAgentInput(screen).props.hasSendableAttachments).toBe(true);
        await act(async () => { await setComposerAttachmentProjection({}, 2); });
        let input = findAgentInput(screen);
        expect(input.props.hasSendableAttachments).toBe(false);
        expect(input.props.attachmentRowItems).toEqual(expect.arrayContaining([expect.objectContaining({ availability: 'unavailable', onRemove: expect.any(Function) })]));
        await changeText(screen, 'Keep this unavailable Session draft');
        await send(screen);
        await waitForSubmittedDraft(screen);
        expect(pendingWrites()).toHaveLength(0);
        expect(httpWrites.filter(write => write.url.pathname.includes('/messages'))).toHaveLength(0);
        expect(modalMockState.current?.spies.alert).toHaveBeenCalledWith('common.error', 'common.unavailable');
        expect(readComposerText(findAgentInput(screen))).toBe('Keep this unavailable Session draft');
        expect(readSessionDraftValue(scope(), 's1', 'structuredInput.composerAttachments')).toEqual(composerAttachments);
        const reinstalled = { ...issueAttachmentCatalogEntry, occurrenceId: 'issues-generation-2' };
        await act(async () => { await setComposerAttachmentProjection({ [reinstalled.id]: reinstalled }, 3); });
        expect(findAgentInput(screen).props.hasSendableAttachments).toBe(true);
        const incompatible = { ...issueAttachmentCatalogEntry, occurrenceId: 'issues-generation-3', definition: {
            ...issueAttachmentCatalogEntry.definition,
            valueSchema: { type: 'object', required: ['slug'], properties: { slug: { type: 'string' } }, additionalProperties: false },
        } } satisfies PluginProjectedComposerAttachmentEntryV1;
        await act(async () => { await setComposerAttachmentProjection({ [incompatible.id]: incompatible }, 4); });
        input = findAgentInput(screen);
        expect(input.props.hasSendableAttachments).toBe(false);
        expect(input.props.attachmentRowItems).toEqual(expect.arrayContaining([expect.objectContaining({ availability: 'invalid', onRemove: expect.any(Function) })]));
        await changeText(screen, 'Keep this invalid Session draft');
        modalMockState.current?.spies.alert.mockClear();
        await send(screen);
        await waitForSubmittedDraft(screen);
        expect(pendingWrites()).toHaveLength(0);
        expect(modalMockState.current?.spies.alert).toHaveBeenCalledWith('common.error', 'common.unavailable');
        expect(readComposerText(findAgentInput(screen))).toBe('Keep this invalid Session draft');
        expect(readSessionDraftValue(scope(), 's1', 'structuredInput.composerAttachments')).toEqual(composerAttachments);
        await screen.unmount();
    });

    it('retries the durable failed-activation banner through the canonical resume action', async () => {
        const screen = await renderSessionView();
        await changeText(screen, 'hello');
        await send(screen);
        const localId = await expectRestingPendingSend('hello');
        await waitForSubmittedDraft(screen);
        expect(readComposerText(findAgentInput(screen))).toBe('');
        expect(modalMockState.current?.spies.alert).not.toHaveBeenCalled();
        await publishDurablePendingState(durablePendingRow(localId, 'enqueue'), {
            requestId: localId, requestedAt: 200, status: 'failed', failureCode: 'runtime_start_failed',
        });
        expect(storage.getState().profileScope).toEqual(scope());
        expect(currentSession().pendingActivationAuthorization).toMatchObject({
            requestId: localId, status: 'failed', failureCode: 'runtime_start_failed',
        });
        expect(currentSession().pendingActivationAuthorization!.requestedAt).toBeGreaterThan(currentSession().activeAt);
        expect(queueLine(screen)).toMatchObject({
            text: 'session.pendingActivation.failed.title',
            detail: 'session.pendingActivation.failed.body',
        });
        expect(screen.findAllByTestId('session-pendingActivation')).toHaveLength(0);
        resumeResponse = async () => ({ type: 'success', sessionId: 's1' });
        await pressQueueLineAction(screen, 'session.pendingActivation.actions.retry');
        await vi.waitFor(() => expect(resumeCalls().at(-1)).toMatchObject({
            targetId: 'm-target', payload: { sessionId: 's1' },
        }));
        expect(actionWrites()).toHaveLength(0);
        expect(findAgentInput(screen).props.connectionStatus?.text).toBe('session.resuming');
        expect(screen.findAllByTestId('session-pendingActivation')).toHaveLength(0);
        await screen.unmount();
    });

    it('shows Home activation waiting until the Agent takes the first pending input', async () => {
        const screen = await renderSessionView();
        try {
            await changeText(screen, 'hello');
            await send(screen);
            const localId = await expectRestingPendingSend('hello');
            await waitForSubmittedDraft(screen);
            expect(readComposerText(findAgentInput(screen))).toBe('');
            expect(resumeCalls()).toEqual([]);

            await publishDurablePendingState(durablePendingRow(localId, 'enqueue'), {
                requestId: localId, requestedAt: Date.now(), status: 'waiting',
            });
            expect(currentSession().active).toBe(false);
            expect(queueLine(screen)?.text).toBe('session.pendingActivation.waiting.title');
            await act(async () => {
                updateSession({ active: true, activeAt: Date.now(), presence: 'online' });
            });
            expect(queueLine(screen)?.text).toBe('session.pendingActivation.waiting.title');
            await act(async () => {
                updateSession({ latestTurnId: 'first-turn', latestTurnStatus: 'in_progress',
                    latestTurnStatusObservedAt: Date.now() });
            });
            expect(queueLine(screen)?.text).not.toBe('session.pendingActivation.waiting.title');
        } finally { await screen.unmount(); }
    });

    it('does not project a focused runtime ensure onto a same-id Session from another Home', async () => {
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { ensureSessionRuntimeForPendingInput } = await import('@/sync/ops/sessions');
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Missing admitting Account lifetime');
        setMachineOnline(true);
        updateSession({ serverId: 'another-home' });
        resumeResponse = async () => ({ type: 'success', sessionId: 's1' });

        await expect(ensureSessionRuntimeForPendingInput({
            sessionId: 's1', machineId: 'm-target', directory: '/tmp/target',
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            serverId: runtime.serverId, accountLifetime,
        })).resolves.toMatchObject({ type: 'success', sessionId: 's1' });

        expect(accountLifetime.isCurrent()).toBe(true);
        expect(resumeCalls()).toHaveLength(1);
        expect(resumeCalls()[0]).toMatchObject({ targetId: 'm-target', token: expect.any(String) });
        expect(currentSession().serverId).toBe('another-home');
        expect(currentSession().resumingAt ?? null).toBeNull();
    });

    it('does not clear a replacement Account resume projection when the focused wake retires', async () => {
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { ensureSessionRuntimeForPendingInput } = await import('@/sync/ops/sessions');
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Missing admitting Account lifetime');
        setMachineOnline(true);
        const wake = deferred<ResumeSessionResult>();
        resumeResponse = async () => wake.promise;
        const ensure = ensureSessionRuntimeForPendingInput({
            sessionId: 's1', machineId: 'm-target', directory: '/tmp/target',
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            serverId: runtime.serverId, accountLifetime,
        });
        try {
            await vi.waitFor(() => expect(resumeCalls()).toHaveLength(1));
            expect(currentSession().resumingAt).toEqual(expect.any(Number));
            const replacementScope = { serverId: runtime.serverId, accountId: 'replacement-account' };
            storage.getState().activateProfileScope(replacementScope);
            expect(accountLifetime.isCurrent()).toBe(false);
            storage.setState({ sessions: {} });
            storage.getState().applySessions([createSessionFixture({
                id: 's1', serverId: runtime.serverId, active: false,
            })]);
            storage.getState().markSessionResuming('s1');
            const replacementResumingAt = currentSession().resumingAt;
            expect(replacementResumingAt).toEqual(expect.any(Number));
            wake.resolve({ type: 'success', sessionId: 's1' });
            await expect(ensure).resolves.toMatchObject({ type: 'error' });
            expect(storage.getState().profileScope).toEqual(replacementScope);
            expect(currentSession().resumingAt).toBe(replacementResumingAt);
        } finally {
            wake.resolve({ type: 'success', sessionId: 's1' });
            await ensure;
        }
    });

    it('retains the original Send at the stopped Session’s cached Home while it starts', async () => {
        await stoppedSession();
        const text = 'Reply with the word awake.';
        const { createSessionPendingHttpBoundary } = await import('@/dev/testkit/harness/sessionPendingHttpBoundary');
        const home = createSessionPendingHttpBoundary('s1');
        const metadataHome = createSessionMetadataHttpBoundary(() => ({}));
        metadataHome.replaceSession('s1', SessionCurrentProjectionRecordV1Schema.parse(createPlainSessionByIdResponseFixture(currentSession()).session));
        guestResumeHttp = { machine: ownerMachineRow('m-target'), request: async (input, init) =>
            new URL(String(input)).pathname === '/v2/sessions/s1' ? metadataHome.handle(input, init) : null };
        enqueueResponse = async write => home.handle(write.url, { method: 'POST', body: JSON.stringify(write.body) })!;
        const screen = await renderSessionView();
        try {
            const row = await sendPendingInput(screen, text);
            expect([...home.enqueued.keys()]).toEqual([row.localId]);
            await vi.waitFor(() => expect(readSessionOwnerMetadataView(currentSession())).not.toHaveProperty('sessionExplicitStopV1'));
            await publishDurablePendingState(row, { requestId: row.localId, requestedAt: row.createdAt, status: 'waiting' });
            expect(queueLine(screen)).toMatchObject({ text: 'session.pendingActivation.waiting.title' });
            expect(currentSession().serverId).toBe(runtime.serverId);
            expect(modalMockState.current?.spies.alert).not.toHaveBeenCalled();
            expect(resumeCalls()).toEqual([]);
        } finally { await screen.unmount(); }
    });

    it.each([
        { state: 'starting' as const },
        { state: 'failed' as const, message: 'The selected account is used up.', draftId: 'launch-draft' },
    ])('leaves a launch-owned $state first message to state its outcome without Online or Resume', async pendingLaunch => {
        setMachineOnline(true);
        updateSession({ active: false, presence: 0, ...(pendingLaunch.state === 'failed' ? { archivedAt: 1 } : {}) });
        storage.getState().upsertPendingMessage('s1', {
            id: 'launch-first-turn', localId: 'launch-first-turn', createdAt: 1, updatedAt: 1,
            source: 'local_outbound', localAuthorScope: scope(), pendingLaunch, text: 'Start here', rawRecord: {},
        });
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            // The first message states the launch outcome; ordinary Online/Resume would contradict it.
            await vi.waitFor(() => expect(findAgentInput(screen)).toBeTruthy());
            expect(queueLine(screen)).toBeUndefined();
            expect(resumeCalls()).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it.each([
        { cause: 'held_by_person', stop: {}, detail: 'session.pendingActivation.held.body' },
        { cause: 'held_by_manager', stop: { managerSessionId: 'lead-session' }, detail: 'session.pendingActivation.held.managerBody' },
    ])('explains a $cause ordinary message on the existing status line with Resume', async ({ stop, detail }) => {
        storage.setState({ settings: { ...storage.getState().settings, sessionInactiveResumePolicy: 'manual' } });
        setMachineOnline(true);
        const { writeSessionExplicitStopV1ToMetadata } = await import('@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1');
        const { SessionGuardStateV1Schema } = await import('@happier-dev/protocol/machines/guard/sessionGuardStateV1');
        const ownerMetadataView = writeSessionExplicitStopV1ToMetadata({ ...readSessionOwnerMetadataView(currentSession())!,
            sessionGuardStateV1: SessionGuardStateV1Schema.parse({ v: 1, kind: 'stopped', at: 5, rule: 'idle_sessions', freedBytes: 1 }) },
            { v: 1, cause: 'explicit_stop', requestId: 'person-stop', requestedAtMs: 100, ...stop });
        updateSession({ metadataLayoutVersion: 1, ownerMetadataView, active: false, presence: 0 });
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            const text = 'Keep this until I resume.';
            await changeText(screen, text);
            await send(screen);
            await waitForSubmittedDraft(screen);
            expect(homeSends).toHaveLength(0);
            expect(pendingWrites()).toHaveLength(1);
            const { localId } = pendingWrites()[0]!.body;
            expect(typeof localId).toBe('string');
            expect(pendingWrites()[0]!.body).toMatchObject({ resumeWhenAvailable: false, requestedAction: { v: 1, kind: 'enqueue' } });
            // A held row has no failed start; the Home still carries the effective Stop in owner metadata.
            const row = durablePendingRow(String(localId), 'enqueue');
            await publishDurablePendingState({ ...row, text, rawRecord: { role: 'user', content: { type: 'text', text } } });
            expect(resumeCalls()).toEqual([]);
            expect(queueLine(screen)).toMatchObject({ text: 'session.pendingActivation.held.title',
                detail, action: { label: 'session.pendingActivation.actions.resume' } });
            expect(readComposerText(findAgentInput(screen))).toBe('');
            expect(storage.getState().sessionPending.s1.messages).toMatchObject([{ localId, pendingDeliveryStatus: 'server_queued' }]);
            expect(readSessionOwnerMetadataView(currentSession())?.sessionExplicitStopV1).toEqual(ownerMetadataView.sessionExplicitStopV1);
            expect(modalMockState.current?.spies.alert).not.toHaveBeenCalled();
        } finally { await screen.unmount(); }
    });

    async function stoppedSession() {
        storage.setState({ settings: { ...storage.getState().settings, sessionInactiveResumePolicy: 'online_only' } });
        setMachineOnline(true);
        const { writeSessionExplicitStopV1ToMetadata } = await import('@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1');
        const ownerMetadataView = writeSessionExplicitStopV1ToMetadata({ ...readSessionOwnerMetadataView(currentSession())! },
            { v: 1, cause: 'explicit_stop', requestId: 'person-stop', requestedAtMs: 100 });
        updateSession({ metadataLayoutVersion: 1, ownerMetadataView, active: false, presence: 0 });
    }

    it.each(['active during admission', 'active after dispatch', 'left during admission'] as const)(
        'keeps a guest Resume in flight when the Session is %s', async transition => {
        await stoppedSession();
        const { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema }
            = await import('@happier-dev/protocol/actions/externalActionApi');
        const key = installationKeyPairFixture(new Uint8Array(32).fill(23));
        const machine = createMachineFixture({ id: 'm-target', storageMode: 'plain', active: true, activeAt: Date.now(),
            installationId: 'guest-resume-installation', installationMlDsa65PublicKey: encodeBase64(key.publicKey, 'base64url'),
            access: { custodian: { accountId: 'custodian', displayName: 'Owner' }, role: 'use', resourceMode: 'plain', accessState: 'ready' } });
        storage.getState().applyMachines([machine], true, { sourceServerId: runtime.serverId });
        const reached = deferred<void>();
        const response = deferred<void>();
        let requestSignal: AbortSignal | null | undefined;
        let issued = 0;
        guestResumeHttp = { machine: { ...createPlainMachineRowFixture({ id: machine.id, accountId: 'custodian', machine }), accessClass: 'full' },
            request: async (input, init) => {
                const path = new URL(String(input)).pathname;
                if (path === '/v1/actions/session.open/execution-authorization') {
                    const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
                    if (transition !== 'active after dispatch') {
                        requestSignal = init?.signal;
                        reached.resolve();
                        await response.promise;
                    }
                    return Response.json(ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'guest-resume-proof', installationRecipient: installationRecipientAnswerFixture(key, machine.installationId), binding: {
                        serverIdentityId: runtime.serverIdentityId, accountId: 'account-a', authentication: { kind: 'account', tokenEpoch: 0 },
                        machineId: machine.id, installationId: machine.installationId, custodianAccountId: 'custodian',
                        accountEncryptionMode: 'plain', admittedMachineRole: 'use', actionId: 'session.open',
                        requestId: envelope.requestId, target: envelope.target,
                        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                    } }));
                }
                if (path !== '/v1/actions/session.open') return answerOtherComputerSignInForTests(input, init, 'account-a');
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
                expect(request.envelope).toMatchObject({ input: { sessionId: 's1', intent: 'resume' } });
                expect(request.executionAuthorization?.requesterAccountContext).toBeDefined();
                issued += 1;
                if (transition === 'active after dispatch') {
                    requestSignal = init?.signal;
                    reached.resolve();
                    await response.promise;
                }
                return Response.json({ v: 1, actionId: 'session.open', requestId: request.envelope.requestId,
                    execution: { ok: true, result: { status: 'opened', sessionId: 's1' } } });
            } };
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        let press: Promise<unknown> | undefined;
        try {
            const initiatingComposer = findAgentInput(screen);
            const action = queueLine(screen)?.action;
            expect(action?.label).toBe('session.pendingActivation.actions.resume');
            await act(async () => { press = Promise.resolve(action!.onPress()); });
            await reached.promise;
            expect(requestSignal).toBeDefined();
            expect(requestSignal?.aborted).toBe(false);
            if (transition === 'left during admission') {
                expect(issued).toBe(0);
                await screen.update(<></>);
            } else {
                await act(async () => { updateSession({ active: true, activeAt: Date.now(), presence: 'online' }); });
                await flushHookEffects();
                expect(currentSession().active).toBe(true);
                expect(screen.tree.findAllByType('AgentInput' as never)).toHaveLength(1);
                expect(findAgentInput(screen)).toBe(initiatingComposer);
                expect(requestSignal?.aborted).toBe(false);
            }
            await act(async () => { response.resolve(); await press; });
            await flushHookEffects();
            expect(issued).toBe(1);
            expect(resumeCalls()).toHaveLength(0);
            expect(modalMockState.current?.spies.alert).not.toHaveBeenCalled();
        } finally {
            response.resolve();
            await press;
            await screen.unmount();
        }
    });

    it('resumes a stopped session for the held original through the composer Resume, carrying its exact id once', async () => {
        await stoppedSession();
        resumeResponse = async () => ({ type: 'success', sessionId: 's1' });
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await publishDurablePendingState(durablePendingRow('held-input', 'enqueue'));
            await act(async () => {
                await expect(emitSessionResumeRequest('s1', runtime.serverId, undefined, { heldOriginalLocalId: 'held-input' })).resolves.toBe(true);
            });
            expect(resumeCalls()).toHaveLength(1);
            expect(resumeCalls()[0]?.payload).toMatchObject({ sessionId: 's1',
                executionAuthorization: { provenance: 'user_request', requestId: 'held-input' } });
            expect(pendingWrites()).toHaveLength(0);
            expect(modalMockState.current?.spies.alert).not.toHaveBeenCalled();
        } finally { await screen.unmount(); }
    });

    it.each([undefined, 'server_pending'] as const)('queues busy input on an armed model without restarting the runner (intent %s)', async deliveryIntent => {
        const now = Date.now();
        const agentTargetKey = 'agent:happier.agent.codex/codex';
        const selection = { agentTargetKey, providerConnectionId: null, modelId: 'next-model' };
        updateSession({ active: true, activeAt: now, presence: 'online', thinking: true, thinkingAt: now,
            latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: now,
            metadata: { path: '/repo', host: 'host', ...currentSession().metadata, modelSelectionIntentV1: { v: 1, updatedAt: now, selection },
                sessionModelsV1: { v: 1, agentId: 'codex', updatedAt: now - 1,
                    currentModelId: 'old-model', availableModels: [{ id: 'old-model', name: 'Old' }, { id: 'next-model', name: 'Next' }],
                    activeSelectionV1: { v: 1, source: 'runtime_readback', selection: { ...selection, modelId: 'old-model' },
                        runner: { pid: 42, processStartTimeMs: 10 } } } },
        });
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await changeText(screen, 'Deliver after the busy turn');
            expect(findAgentInput(screen).props.armedRouteContinuation).toMatchObject({ modelLabel: expect.any(String) });
            await send(screen, deliveryIntent ? { deliveryIntent } : undefined);
            await expectHomeSend({ message: 'Deliver after the busy turn', requestedAction: { v: 1, kind: 'enqueue' } });
            expect(findAgentInput(screen).props.sendMenuModes).toContain('server_pending');
            await waitForSubmittedDraft(screen);
            expect(readComposerText(findAgentInput(screen))).toBe('');
            expect(resumeCalls()).toHaveLength(0);
            expect(rpcCalls.some(call => call.method === SESSION_RPC_METHODS.SESSION_MODEL_TRANSITION)).toBe(false);
        } finally { await screen.unmount(); }
    });

    it.each([
        ['agent_queue', 'steer_now'],
        ['server_pending', 'enqueue'],
        ['interrupt', 'send_now'],
    ] as const)('honors a composer %s choice over standing send preferences', async (mode, action) => {
        storage.setState({ settings: { ...storage.getState().settings,
            sessionMessageSendMode: mode === 'interrupt' ? 'agent_queue' : 'interrupt',
            sessionBusySteerSendPolicy: 'server_pending',
        } });
        updateSession({ active: true, activeAt: Date.now(), presence: 'online', thinking: true, thinkingAt: Date.now(),
            agentStateVersion: 1, agentState: { controlledByUser: false,
                capabilities: { inFlightSteerSupported: true, inFlightSteerAvailable: true },
            },
        });
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await changeText(screen, 'chosen delivery');
            await send(screen, { deliveryIntent: mode });
            await expectHomeSend({ message: 'chosen delivery', requestedAction: { v: 1, kind: action } });
            await waitForSubmittedDraft(screen);
            expect(readComposerText(findAgentInput(screen))).toBe('');
        } finally { await screen.unmount(); }
    });

    it.each([390, 1440])('keeps Send with Stop in the queue until the original message is delivered at %i px', async width => {
        viewport.width = width;
        showFullTranscript = true;
        updateSession({ active: true, activeAt: Date.now(), presence: 'online', thinking: true, thinkingAt: Date.now(), agentStateVersion: 1 });
        const text = 'Review the next change';
        const { sync } = await import('@/sync/sync');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const { normalizeRawMessage } = await import('@happier-dev/session-core/raw');
        const completeDelivery = deferred<void>();
        let delivered = false;

        pendingReadOverride = () => Response.json({
            pending: homeSends.filter(() => !delivered)
                .map(({ input, localId }, position) => ({
                    localId, messageRole: 'user', authorAccountId: 'account-a',
                    requestedAction: input.requestedAction,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: input.message } } },
                    status: 'queued', deliveryStatus: { status: 'queued' },
                    position, createdAt: 200, updatedAt: 200,
                })),
        });

        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        const reloadPending = async () => {
            await act(async () => { await sync.fetchPendingMessages('s1', scope(), undefined, { invalidateSnapshot: true }); });
        };
        try {
            await changeText(screen, text);
            await send(screen, { deliveryIntent: 'interrupt' });
            const localId = await expectHomeSend({ message: text, requestedAction: { v: 1, kind: 'send_now' } });
            await waitForSubmittedDraft(screen);
            await reloadPending();

            const rowId = storage.getState().sessionPending.s1.messages.find(message => message.localId === localId)?.id;
            const rowTestId = `pendingMessages.row:${rowId}`;
            await vi.waitFor(() => expect(screen.findAllByTestId(rowTestId)).toHaveLength(1));
            expect(screen.findByTestId(`pendingMessages.message:${rowId}`)?.props.accessibilityLabel).toBe(text);
            expect(screen.findByTestId(`pendingMessages.pendingAffordanceLabel:${rowId}`)?.props.children)
                .toBe('session.pendingMessages.actions.sendNow');
            expect(readComposerText(findAgentInput(screen))).toBe('');

            const releaseRequests: unknown[] = [];
            guestResumeHttp = { machine: ownerMachineRow('m-target'), request: async (input, init) => {
                if (init?.method !== 'PATCH' || new URL(String(input)).pathname !== `/v2/sessions/s1/pending/${localId}/action`) return null;
                const { requestedAction } = JSON.parse(String(init.body));
                releaseRequests.push(requestedAction);
                await completeDelivery.promise;
                return Response.json({ ok: true, didUpdate: false, requestedAction, pendingCount: 1 });
            } };

            await act(async () => {
                updateSession({ thinking: false, thinkingAt: Date.now() });
                storage.getState().clearSessionOptimisticThinking('s1');
            });
            await screen.pressByTestIdAsync(`pendingMessages.message:${rowId}`);
            const rowMenu = await vi.waitFor(() => {
                const menu = screen.findAllByType(DropdownMenu).find(node => node.props.open
                    && node.props.items.some((item: { testID?: string }) => item.testID === `pendingMessages.menu.copy:${rowId}`));
                expect(menu?.props.items).toContainEqual(expect.objectContaining({
                    id: 'sendNow', title: 'session.pendingMessages.actions.sendNow',
                }));
                return menu!;
            });
            let release: Promise<unknown> | undefined;
            await act(async () => { release = rowMenu.props.onSelect('sendNow'); });
            await vi.waitFor(() => expect(releaseRequests).toEqual([{ v: 1, kind: 'send_now' }]));
            expect(screen.findAllByTestId(rowTestId)).toHaveLength(1);

            await act(async () => {
                completeDelivery.resolve();
                await release;
                const original = homeSends.find(send => send.localId === localId);
                if (!original) throw new Error('Pending delivery requires the accepted input');
                const message = normalizeRawMessage('delivered-message', original.localId, 201, {
                    role: 'user', content: { type: 'text', text: original.input.message },
                }, { seq: 1 });
                if (!message) throw new Error('Expected the committed message to normalize');
                delivered = true;
                storage.getState().applyMessages('s1', [message]);
            });
            await reloadPending();
            await vi.waitFor(() => {
                expect(screen.findByTestId(rowTestId)).toBeNull();
                expect(screen.getTextContent().split(text)).toHaveLength(2);
            });
            expect(releaseRequests).toEqual([{ v: 1, kind: 'send_now' }]);
            expect(homeSends).toHaveLength(1);
            expect(pendingWrites()).toEqual([]);
        } finally {
            completeDelivery.resolve();
            viewport.width = null;
            await screen.unmount();
        }
    });

    it.each([
        ['agent_queue', 'steer_now'], ['interrupt', 'send_now'],
    ] as const)('dispatches the existing queue head from an empty composer with %s', async (deliveryIntent, action) => {
        const row = durablePendingRow('queue-head', 'enqueue');
        const second = durablePendingRow('second-row', 'enqueue');
        pendingReadOverride = () => Response.json({ pending: [row, second].map((message, position) => ({
            localId: message.localId, messageRole: 'user',
            requestedAction: actionWrites().find(write => write.url.pathname.includes(message.localId!))?.body.requestedAction ?? message.pendingRequestedAction,
            content: { t: 'plain', v: message.rawRecord }, status: 'queued', deliveryStatus: { status: 'queued' },
            position, createdAt: message.createdAt, updatedAt: message.updatedAt,
        })) });
        await act(async () => {
            updateSession({ active: true, activeAt: Date.now(), presence: 'online', thinking: true, thinkingAt: Date.now(),
                agentStateVersion: 1, agentState: { controlledByUser: false,
                    capabilities: { inFlightSteerSupported: true, inFlightSteerAvailable: true } } });
            storage.getState().applyPendingSnapshot('s1', { messages: [row, second], discarded: [] });
        });
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await changeText(screen, '');
            await send(screen, { deliveryIntent, sendNextQueued: true });
            await vi.waitFor(() => expect(actionWrites()).toHaveLength(1));
            expect(actionWrites()[0]?.url.pathname).toContain('/pending/queue-head/');
            expect(actionWrites()[0]?.body).toMatchObject({ requestedAction: { v: 1, kind: action } });
            expect(pendingWrites()).toHaveLength(0);
            expect(readComposerText(findAgentInput(screen))).toBe('');
            expect(storage.getState().sessionPending.s1.messages.map(message => message.localId)).toEqual(['queue-head', 'second-row']);
        } finally { await screen.unmount(); }
    });

    it.each(['show the outgoing row', 'leave the Session'] as const)('takes a second Send while the first steer is outstanding (%s)', async scenario => {
        storage.setState({ settings: { ...storage.getState().settings,
            sessionMessageSendMode: 'agent_queue', sessionBusySteerSendPolicy: 'steer_immediately',
        } });
        const now = Date.now();
        updateSession({ active: true, activeAt: now, presence: 'online', thinking: true, thinkingAt: now,
            latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: now,
            agentStateVersion: 1, agentState: { controlledByUser: false,
                capabilities: { inFlightSteerSupported: true, inFlightSteerAvailable: true },
            },
        });
        const firstReply = deferred<void>();
        homeSendResult = async localId => {
            if (homeSends[0]?.localId === localId) await firstReply.promise;
            return { status: 'accepted', localId };
        };
        mountedAgentInput = (await import('@/components/sessions/agentInput/AgentInput')).AgentInput;
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        const leavesSession = scenario === 'leave the Session';
        try {
            await changeText(screen, 'First steer');
            await screen.pressByTestIdAsync('session-composer-send');
            const first = await expectHomeSend({ message: 'First steer', requestedAction: { v: 1, kind: 'steer_if_active' } });

            await changeText(screen, 'Second message');
            await screen.pressByTestIdAsync('session-composer-send');
            expect(readComposerText(findAgentInput(screen))).toBe('');
            expect(homeSends).toHaveLength(1);
            if (leavesSession) {
                await screen.update(<></>);
                expect(screen.tree.findAllByType('AgentInput' as never)).toHaveLength(0);
            } else {
                expect(storage.getState().sessionPending.s1?.messages).toEqual(expect.arrayContaining([
                    expect.objectContaining({ text: 'Second message', source: 'local_outbound' }),
                ]));
            }

            await act(async () => { firstReply.resolve(); });
            const second = await expectHomeSend({ message: 'Second message', requestedAction: { v: 1, kind: 'steer_if_active' } });
            if (!leavesSession) await waitForSubmittedDraft(screen);
            expect(homeSends.map(send => send.localId)).toEqual([first, second]);
            expect(second).not.toBe(first);
            if (!leavesSession) expect(readComposerText(findAgentInput(screen))).toBe('');
        } finally {
            firstReply.resolve();
            mountedAgentInput = undefined;
            await screen.unmount();
        }
    });

    it('takes a second Send while the first is outstanding just after a turn settles', async () => {
        const now = Date.now();
        updateSession({
            active: true, activeAt: now, presence: 'online', thinking: false,
            latestTurnStatus: 'completed', latestTurnStatusObservedAt: now,
            agentStateVersion: 1, agentState: { controlledByUser: false },
        });
        const firstReply = deferred<void>();
        homeSendResult = async localId => {
            if (homeSends[0]?.localId === localId) await firstReply.promise;
            return { status: 'accepted', localId };
        };
        mountedAgentInput = (await import('@/components/sessions/agentInput/AgentInput')).AgentInput;
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await changeText(screen, 'First message after Allow once');
            await screen.pressByTestIdAsync('session-composer-send');
            const first = await expectHomeSend({ message: 'First message after Allow once' });

            await changeText(screen, 'Second message after Allow once');
            await screen.pressByTestIdAsync('session-composer-send');
            expect(readComposerText(findAgentInput(screen))).toBe('');
            expect(storage.getState().sessionPending.s1?.messages).toEqual(expect.arrayContaining([
                expect.objectContaining({ text: 'Second message after Allow once', source: 'local_outbound' }),
            ]));
            expect(homeSends).toHaveLength(1);

            await act(async () => { firstReply.resolve(); });
            const second = await expectHomeSend({ message: 'Second message after Allow once' });
            expect(second).not.toBe(first);
            expect(homeSends.map(send => send.localId)).toEqual([first, second]);
        } finally {
            firstReply.resolve();
            mountedAgentInput = undefined;
            await screen.unmount();
        }
    });

    it('hands quick Run replies to Home in the order they left the composer', async () => {
        const { SessionParticipantComposer } = await import('@/components/sessions/participants/composer/SessionParticipantComposer');
        updateSession({ active: true, activeAt: Date.now(), presence: 'online', agentStateVersion: 1 });
        setMachineOnline(true);
        const firstReply = deferred<void>();
        const accepted: string[] = [];
        homeSendResult = async localId => {
            const message = homeSends.find(send => send.localId === localId)?.input.message;
            if (message === 'First Run reply') await firstReply.promise;
            if (message) accepted.push(message);
            return { status: 'accepted', localId };
        };
        mountedAgentInput = (await import('@/components/sessions/agentInput/AgentInput')).AgentInput;
        const recipient = { kind: 'execution_run', runId: 'run-test' } as const;
        const screen = await renderScreen(
            <DestinationInstanceHost tabId="queue-run" ref={{ kind: 'session', params: {
                id: 's1', serverId: runtime.serverId,
            } }} pathname="/session/s1" focused visible navigation={{
                push: routerPushSpy, pushRetainingCurrent: routerPushSpy, replace: vi.fn(), back: vi.fn(),
            }}>
                <SessionParticipantComposer sessionId="s1" serverId={runtime.serverId} canSendMessages
                    recipient={recipient} requestsOfRunId={recipient.runId} />
            </DestinationInstanceHost>, { wrapper: runtime.Wrapper },
        );
        try {
            await changeText(screen, 'First Run reply');
            await screen.pressByTestIdAsync('session-composer-send');
            const first = await expectHomeSend({ message: 'First Run reply', recipient });

            await changeText(screen, 'Second Run reply');
            await screen.pressByTestIdAsync('session-composer-send');
            expect(readComposerText(findAgentInput(screen))).toBe('');
            await flushHookEffects({ cycles: 8, frames: 1 });
            expect(accepted).toEqual([]);

            await act(async () => { firstReply.resolve(); });
            const second = await expectHomeSend({ message: 'Second Run reply', recipient });
            await vi.waitFor(() => expect(accepted).toEqual(['First Run reply', 'Second Run reply']));
            expect(homeSends.map(send => send.localId)).toEqual([first, second]);
            expect(second).not.toBe(first);
            expect(readComposerText(findAgentInput(screen))).toBe('');
        } finally {
            firstReply.resolve();
            mountedAgentInput = undefined;
            await screen.unmount();
        }
    });

    it('continues ordered Sends once Home shows the queued text even while the Send reply is outstanding', async () => {
        updateSession({ active: true, activeAt: Date.now(), presence: 'online', agentStateVersion: 1 });
        const firstReply = deferred<void>();
        const secondReply = deferred<void>();
        homeSendResult = async localId => {
            await (homeSends.length === 1 ? firstReply.promise : secondReply.promise);
            return { status: 'accepted', localId };
        };
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await changeText(screen, 'First queued message');
            await send(screen);
            const first = await expectHomeSend({ message: 'First queued message' });
            expect(readComposerText(findAgentInput(screen))).toBe('');
            await act(async () => {
                storage.getState().applyPendingSnapshot('s1', { messages: [durablePendingRow(first, 'enqueue')], discarded: [] });
            });
            await waitForSubmittedDraft(screen);

            await changeText(screen, 'Second queued message');
            await send(screen);
            await vi.waitFor(() => expect(homeSends).toHaveLength(2));
            expect(homeSends[1]?.input.message).toBe('Second queued message');
            await act(async () => { firstReply.resolve(); });
            expect(readComposerText(findAgentInput(screen))).toBe('');
            await act(async () => { secondReply.resolve(); });
            await waitForSubmittedDraft(screen);
        } finally {
            firstReply.resolve();
            secondReply.resolve();
            await screen.unmount();
        }
    });

    it('keeps both submitted messages in order when the sleeping computer has not accepted the first', async () => {
        await stoppedSession();
        setMachineOnline(false, {
            managedInputRuntime: { nativeReady: false, wakeState: 'asleep', state: 'asleep', asleepWake: 'onSend' },
        });
        const first = 'Reply with exactly: LIVE-11C-WAKE-FIRST';
        const second = 'Reply with exactly: LIVE-11C-WAKE-SECOND';
        const firstAdmission = deferred<void>();
        enqueueResponse = async write => {
            if (pendingWrites().length === 1) await firstAdmission.promise;
            return acceptedEnqueue(write);
        };
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await changeText(screen, first);
            await send(screen);
            await vi.waitFor(() => expect(pendingWrites()).toHaveLength(1));
            await changeText(screen, second);
            // The Enter handler needs the composer available before the first Pending reply.
            expect(findAgentInput(screen).props.isSending).toBe(false);
            await send(screen);
            expect(readComposerText(findAgentInput(screen))).toBe('');
            expect(pendingWrites()).toHaveLength(1);
            await act(async () => { firstAdmission.resolve(); });
            await vi.waitFor(() => expect(pendingWrites().map(({ body }) => body.content)).toMatchObject([
                { t: 'plain', v: { content: { type: 'text', text: first } } },
                { t: 'plain', v: { content: { type: 'text', text: second } } },
            ]));
            expect(new Set(pendingWrites().map(({ body }) => body.localId)).size).toBe(2);
            expect(readComposerText(findAgentInput(screen))).toBe('');
        } finally {
            await act(async () => { firstAdmission.resolve(); });
            await screen.unmount();
        }
    });

    it('empties the box at a forced immediate send and keeps the message and scroll until Home accepts', async () => {
        updateSession({ active: true, activeAt: Date.now(), presence: 'online', agentStateVersion: 1 });
        const handoff = deferred<void>();
        homeSendResult = async localId => {
            await handoff.promise;
            return { status: 'accepted', localId };
        };
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await changeText(screen, 'hello now');
            patchAgentInputLocalUiState(scope(), draftOwner, { scrollY: 12, textLength: 9, fontScale: 1 });
            await send(screen, { forceImmediate: true });
            await expectHomeSend({ message: 'hello now', requestedAction: { v: 1, kind: 'send_now' },
                messageMeta: { happierDeliveryIntentV1: 'explicit_immediate' } });
            expect(readComposerText(findAgentInput(screen))).toBe('');
            expect(readAgentInputLocalUiState(scope(), draftOwner)?.scrollY).toBe(12);
            await act(async () => { handoff.resolve(); });
            await waitForSubmittedDraft(screen);
            expect(readComposerText(findAgentInput(screen))).toBe('');
            expect(readAgentInputLocalUiState(scope(), draftOwner)?.scrollY).toBeUndefined();
            expect(pendingWrites()).toEqual([]);
        } finally {
            handoff.resolve();
            await screen.unmount();
        }
    });

    it.each([false, true])('clears its accepted durable draft without alerting after its Session view unmounts (reset-start: %s)', async resetStart => {
        if (resetStart) await enableResetStartProtocol();
        updateSession({ active: true, presence: 'online', agentStateVersion: 1 });
        const handoff = deferred<void>();
        homeSendResult = async localId => {
            await handoff.promise;
            return { status: 'accepted', localId };
        };
        const resetAccepted = deferred<string>();
        enqueueResponse = async write => {
            await handoff.promise;
            const localId = write.body.localId;
            if (typeof localId !== 'string') throw new Error('Expected a durable Pending identity');
            resetAccepted.resolve(localId);
            return acceptedEnqueue(write);
        };
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await changeText(screen, 'Send before leaving this Session');
            await send(screen, resetStart ? { resetStart: configureResetQuota() } : undefined);
            if (resetStart) await vi.waitFor(() => expect(pendingWrites()[0]?.body).toMatchObject({
                requestedAction: { kind: 'reset_start' },
            }));
            else await expectHomeSend({ message: 'Send before leaving this Session' });
        } finally {
            await screen.unmount();
            await act(async () => { handoff.resolve(); });
        }
        if (resetStart) await expect(resetAccepted.promise).resolves.toEqual(expect.any(String));
        await vi.waitFor(() => expect(getSessionDraftDocumentFieldValue(getSessionDraftSnapshot(scope(), draftOwner)?.document,
            { kind: 'composer', field: 'text' }) ?? '').toBe(''));
        expect(modalMockState.current?.spies.alert).not.toHaveBeenCalled();
        expect(resumeCalls()).toEqual([]);
    });

    it('keeps admitting a Home Send when the same destination replaces its responsive Session shell', async () => {
        const handoff = deferred<void>();
        enqueueResponse = async write => {
            await handoff.promise;
            return acceptedEnqueue(write);
        };
        let observedLifetime: ServerAccountScopeLifetime | null | undefined;
        function DestinationLifetimeProbe() {
            observedLifetime = useSessionDestinationAccountBinding('s1', runtime.serverId);
            return null;
        }
        const frame = { routeServerId: runtime.serverId, children: <DestinationLifetimeProbe /> };
        const screen = await renderSessionView({ ...frame, presentationKey: 'classic' });
        const lifetime = observedLifetime;
        expect(lifetime?.isCurrent()).toBe(true);
        try {
            await changeText(screen, 'Continue through the phone layout');
            await send(screen);
            const localId = await expectRestingPendingSend('Continue through the phone layout');
            await screen.update(sessionViewFrame({ ...frame, presentationKey: 'cockpit' }));
            expect(observedLifetime).toBe(lifetime);
            expect(lifetime?.isCurrent()).toBe(true);
            await act(async () => { handoff.resolve(); });
            await vi.waitFor(() => expect(readComposerText(findAgentInput(screen))).toBe(''));
            expect(pendingWrites().map(write => write.body.localId)).toEqual([localId]);
            expect(modalMockState.current?.spies.alert).not.toHaveBeenCalled();
        } finally {
            handoff.resolve();
            await screen.unmount();
        }
        expect(lifetime?.isCurrent()).toBe(false);
    });

    it.each([
        { name: 'under its original id while the draft is unchanged', typed: 'List the failing tests', original: true },
        { name: 'as a new message once the person changed it', typed: 'List the failing tests again', original: false },
    ])('sends a kept first message $name', async ({ typed, original }) => {
        const localId = 'original-first-message';
        const text = 'List the failing tests';
        updateSession({ active: true, activeAt: Date.now(), presence: 'online', agentStateVersion: 1 });
        const { buildLocalOutboundAccountActor } = await import('@/sync/domains/messages/outgoingUserMessage');
        storage.getState().upsertPendingMessage('s1', { id: localId, localId, createdAt: 1, updatedAt: 1, source: 'local_outbound',
            sendState: 'failed', pendingLaunch: { state: 'unresolved' }, text,
            localAuthorScope: scope(), accountActor: buildLocalOutboundAccountActor(scope()),
            rawRecord: { role: 'user', content: { type: 'text', text } } });
        const notice = () => storage.getState().sessionPending.s1?.messages.filter(message => message.pendingLaunch) ?? [];
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await changeText(screen, typed);
            await send(screen, { forceImmediate: true });
            const sentId = await expectHomeSend({ message: typed });
            await waitForSubmittedDraft(screen);
            expect(homeSends).toHaveLength(1);
            expect(readComposerText(findAgentInput(screen))).toBe('');
            if (original) expect(sentId).toBe(localId);
            else expect(sentId).not.toBe(localId);
            expect(notice()).toHaveLength(original ? 0 : 1);
        } finally { await screen.unmount(); }
    });

    it.each(['outcomeUnknown', 'rejected'] as const)('keeps the composer draft on Home Send %s', async status => {
        updateSession({ active: true, presence: 'online', agentStateVersion: 1 });
        homeSendResult = localId => status === 'outcomeUnknown'
            ? { status, localId, code: 'account_admission_outcome_unknown' }
            : { status, code: 'session_input_target_unavailable', effectAttempted: false };
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await changeText(screen, 'retry me');
            patchAgentInputLocalUiState(scope(), draftOwner, { scrollY: 12, textLength: 8, fontScale: 1 });
            await send(screen, { forceImmediate: true });
            await expectHomeSend({ message: 'retry me' });
            await waitForSubmittedDraft(screen);
            expect(readComposerText(findAgentInput(screen))).toBe('retry me');
            expect(readAgentInputLocalUiState(scope(), draftOwner)?.scrollY).toBe(12);
            expect(modalMockState.current?.spies.alert).toHaveBeenCalled();
            expect(pendingWrites()).toEqual([]);
        } finally { await screen.unmount(); }
    });

    it('retains both messages in composer order when Home refuses two quick Sends', async () => {
        updateSession({ active: true, activeAt: Date.now(), presence: 'online', agentStateVersion: 1 });
        const firstReply = deferred<void>();
        const secondReply = deferred<void>();
        homeSendResult = async localId => {
            await (homeSends[0]?.localId === localId ? firstReply.promise : secondReply.promise);
            return {
                ok: false, errorCode: 'action_forbidden', error: 'Permission denied',
                failureCause: { phase: 'home.authorization.verification_purpose', errorClass: 'Error',
                    errorCode: 'action_forbidden', httpStatus: 403 },
            };
        };
        mountedAgentInput = (await import('@/components/sessions/agentInput/AgentInput')).AgentInput;
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        const firstText = 'Check the release notes';
        const secondText = 'Include the migration instructions';
        const unsentText = 'Leave this in the composer';
        try {
            await changeText(screen, firstText);
            await screen.pressByTestIdAsync('session-composer-send');
            const first = await expectHomeSend({ message: firstText });

            await changeText(screen, secondText);
            await screen.pressByTestIdAsync('session-composer-send');
            expect(readComposerText(findAgentInput(screen))).toBe('');
            expect(homeSends).toHaveLength(1);
            await changeText(screen, unsentText);

            await act(async () => { firstReply.resolve(); });
            const second = await expectHomeSend({ message: secondText });
            expect(second).not.toBe(first);
            await act(async () => { secondReply.resolve(); });
            await waitForSubmittedDraft(screen);

            expect(readComposerText(findAgentInput(screen))).toBe([firstText, secondText, unsentText].join('\n\n'));
        } finally {
            firstReply.resolve();
            secondReply.resolve();
            mountedAgentInput = undefined;
            await screen.unmount();
        }
    });

    it.each([
        { turn: 'a finished turn', latestTurnStatus: 'completed' as const, active: true },
        { turn: 'no turn yet', latestTurnStatus: null, active: true },
        { turn: 'a finished turn', latestTurnStatus: 'completed' as const, active: false },
        { turn: 'a finished turn', latestTurnStatus: 'completed' as const, active: true, asleep: true },
    ])('names the offline Machine instead of saying the Session is ready ($turn, active $active)', async ({ latestTurnStatus, active, asleep }) => {
        updateSession({ active, ...(active ? { activeAt: Date.now(), presence: 'online' as const } : {}), latestTurnStatus, latestTurnStatusObservedAt: latestTurnStatus ? 50 : null });
        setMachineOnline(false, asleep ? { managedInputRuntime: { nativeReady: false, wakeState: null, state: 'asleep' } } : {});
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            // One its owner put to sleep isn't offline: it has the word the header uses.
            if (asleep) expect(queueLine(screen)?.text).toMatch(/ · managedPower\.asleep$/);
            else expect(queueLine(screen)?.text).toBe('session.pendingActivation.queued_offline.title');
            await act(async () => { setMachineOnline(true); });
            expect(queueLine(screen)?.text).not.toBe('session.pendingActivation.queued_offline.title');
        } finally { await screen.unmount(); }
    });

    it('says a waiting message needs the old terminal window closed until a 0.3 host has the Session', async () => {
        const metadata = { path: '/repo', host: 'studio', ...currentSession().metadata, version: '0.2.30',
            startedBy: 'terminal' as const, startedFromDaemon: false, hostPid: 998,
            hostProcessInstanceFingerprint: 'linux-proc:81234567' };
        setMachineOnline(true, { metadata: { ...createMachineFixture().metadata!, happyCliVersion: '0.3.0' } });
        updateSession({ active: true, activeAt: Date.now(), presence: 'online', metadata,
            latestTurnStatus: 'completed', latestTurnStatusObservedAt: 50 });
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        const line = 'session.pendingActivation.open_in_older_terminal';
        try {
            expect(queueLine(screen)?.text).not.toBe(line);
            await act(async () => { storage.getState().applyPendingSnapshot('s1', { messages: [durablePendingRow('waits', 'enqueue')], discarded: [] }); });
            expect(queueLine(screen)).toMatchObject({ text: line, wrapText: true });
            expect(queueLine(screen)?.action).toBeUndefined();
            await act(async () => { updateSession({ metadataVersion: currentSession().metadataVersion + 1,
                ownerMetadataView: { ...readSessionOwnerMetadataView(currentSession())!, startedBy: 'daemon', startedFromDaemon: true,
                    hostPid: 1912, hostProcessStartTimeMs: 1_767_358_000_000 } }); });
            expect(queueLine(screen)?.text).toContain('session.pendingMessages.indicator');
        } finally { await screen.unmount(); }
    });

    it('says that the Machine sleeps, not that its Provider has a problem, and still names a real one', async () => {
        const connectionId = ProviderConnectionIdSchema.parse('pc_sleep');
        const metadata = { path: '/repo', host: 'host', ...currentSession().metadata,
            modelSelectionIntentV1: { v: 1 as const, updatedAt: 1, selection: {
                agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId: 'model-a' } },
            providerBindingV1: { v: 1 as const, connectionId, contributionKey: null, connectionRevision: 1,
                protocol: 'openai-responses' as const, materialization: 'engineConfig' as const,
                compatibilityFingerprint: 'compatibility:v1:a', bindingSecurityFingerprint: 'binding-security:v1:a',
                displaySnapshot: { providerName: 'Gateway', connectionName: 'Work', connectionRole: 'named' as const,
                    connectionDisplayNameMode: 'custom' as const } } };
        updateSession({ active: true, activeAt: Date.now(), presence: 'online' as const, metadata,
            latestTurnStatus: 'completed', latestTurnStatusObservedAt: 50 });
        const reads = () => rpcCalls.filter(call => call.method === RPC_METHODS.DAEMON_PROVIDERS_BINDING_STATUS).length;
        let powerAt = Date.now();
        const power = (on: boolean, state: 'asleep' | 'starting' | null = on ? null : 'asleep') => act(async () => { storage.getState().applyMachines([createMachineFixture({
            id: 'm-target', storageMode: 'plain', presenceProtocolVersion: 1, active: on, activeAt: powerAt += 1,
            managedMachineRef: { homeId: 'home', managedId: 'managed' },
            ...(state ? { managedInputRuntime: { nativeReady: false, wakeState: null, state } } : {}),
        })], true, { sourceServerId: runtime.serverId }); });
        providerBindingAnswer = () => ({ ok: true, result: { status: 'current' } });
        const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
        resetServerFeaturesClientForTests();
        storage.setState({ settings: { ...storage.getState().settings, featureToggles: { providers: true } } });
        await power(true);
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await vi.waitFor(() => expect(reads()).toBe(1));
            // The frozen Machine still holds its connection, so the Home sends the question and then loses the answer.
            providerBindingAnswer = () => ({ ok: false, error: 'RPC target disconnected after request submission',
                errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN });
            await power(false);
            await vi.waitFor(() => expect(reads()).toBe(2));
            await flushHookEffects();
            expect(queueLine(screen)).toMatchObject({ text: expect.stringMatching(/ · managedPower\.asleep$/) });
            expect(queueLine(screen)?.action).toBeUndefined();

            // Connected again but still starting, it may not answer yet; once it is ready, nothing of that stays.
            await power(true, 'starting');
            await flushHookEffects();
            expect(queueLine(screen)?.text ?? '').not.toMatch(/settingsProviders|providerBinding/);
            // On again, but nothing there has answered yet: it still starts, and what was lost in its sleep isn't said.
            let answer!: (value: unknown) => void;
            providerBindingAnswer = () => new Promise(resolve => { answer = resolve; });
            await power(true);
            await flushHookEffects();
            expect(queueLine(screen)).toMatchObject({ text: 'managedWake.starting' });
            await act(async () => { answer({ ok: true, result: { status: 'current' } }); });
            await flushHookEffects();
            expect(queueLine(screen)?.text ?? '').not.toMatch(/settingsProviders|providerBinding|managedWake/);

            // The question can get lost while its connection comes back. That says nothing about the Provider.
            await power(false);
            await flushHookEffects();
            await power(true);
            await flushHookEffects();
            expect(queueLine(screen)).toMatchObject({ text: 'managedWake.starting' });
            await act(async () => { answer({ ok: false, error: 'RPC target disconnected after request submission',
                errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN }); });
            await flushHookEffects();
            expect(queueLine(screen)?.text ?? '').not.toMatch(/settingsProviders|providerBinding/);

            providerBindingAnswer = () => ({ ok: true, result: { status: 'disabled',
                error: createProviderErrorV1('provider_connection_disabled', { connectionId, machineId: 'm-target' }) } });
            await power(false);
            await power(true);
            await vi.waitFor(() => expect(queueLine(screen)?.text).toBe('session.providerBinding.disabledTitle'));
        } finally { await screen.unmount(); }
    });

    it.each([
        { policy: 'online_only', text: 'sessionInfo.inactiveNextMessageCanRestart' },
        { policy: 'manual', text: 'session.inactiveResumable' },
    ] as const)('promises a restart by the next message only when that setting starts one ($policy)', async ({ policy, text }) => {
        storage.setState({ settings: { ...storage.getState().settings, sessionInactiveResumePolicy: policy } });
        updateSession({ active: false, presence: 0 });
        setMachineOnline(true);
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            expect(queueLine(screen)?.text).toBe(text);
        } finally { await screen.unmount(); }
    });

    it.each([
        { name: 'its owner', policy: 'online_only', guest: false, latestTurnStatus: null, starts: true },
        { name: 'its owner, after a finished turn', policy: 'online_only', guest: false, latestTurnStatus: 'completed', starts: true },
        { name: 'its owner, who starts Sessions by hand', policy: 'manual', guest: false, latestTurnStatus: null, starts: false },
        { name: 'a guest', policy: 'online_only', guest: true, latestTurnStatus: null, starts: false },
    ] as const)('says that the next message starts a Session its owner stopped only where it does ($name)', async ({ policy, guest, latestTurnStatus, starts }) => {
        await stoppedSession();
        storage.setState({ settings: { ...storage.getState().settings, sessionInactiveResumePolicy: policy } });
        updateSession({ latestTurnStatus, latestTurnStatusObservedAt: latestTurnStatus ? 50 : null,
            ...(guest ? { access: createSessionAccessFixture('edit'), accessLevel: 'edit' as const, owner: 'alice' } : {}) });
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            const line = queueLine(screen);
            if (starts) expect(line?.text).toBe('sessionInfo.inactiveNextMessageCanRestart');
            else expect(line?.text).not.toBe('sessionInfo.inactiveNextMessageCanRestart');
            // Resume stays the held Session's action; a guest has none.
            expect(line?.action?.label).toBe(guest ? undefined : 'session.pendingActivation.actions.resume');
        } finally { await screen.unmount(); }
    });

    it.each(['allowed', 'forbidden'] as const)('handles the composer draft when unarchiving is %s', async decision => {
        updateSession({ active: false, presence: 0, archivedAt: 1 });
        setMachineOnline(true);
        const draft = 'Written to an archived Session';
        const effects: string[] = [];
        unarchiveResponse = () => {
            effects.push('unarchive');
            return decision === 'allowed' ? Response.json({ success: true, archivedAt: null })
                : Response.json({ error: 'Forbidden' }, { status: 403 });
        };
        enqueueResponse = async write => {
            effects.push('send');
            return acceptedEnqueue(write);
        };
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await changeText(screen, draft);
            await send(screen);
            await waitForSubmittedDraft(screen);
            if (decision === 'allowed') {
                await expectRestingPendingSend(draft);
                expect(effects).toEqual(['unarchive', 'send']);
                expect(currentSession().archivedAt).toBeNull();
                expect(readComposerText(findAgentInput(screen))).toBe('');
            } else {
                expect(effects).toEqual(['unarchive']);
                expect(modalMockState.current?.spies.alert.mock.calls.map(call => call[1])).toContain('errors.permissionDenied');
                expect(readComposerText(findAgentInput(screen))).toBe(draft);
                expect(pendingWrites()).toEqual([]);
            }
        } finally { await screen.unmount(); }
    });

    it.each([
        { state: 'archived', patch: { archivedAt: 1 }, text: 'session.inactiveArchived' },
        { state: 'on a deleted Machine', patch: { lifecycleStateReason: 'machine_deleted' }, text: 'session.machineDeleted' },
    ] as const)('never promises that a message wakes an idle-stopped Session it cannot start ($state)', async ({ patch, text }) => {
        updateSession({ metadataLayoutVersion: 1, active: false, presence: 0, ownerMetadataView: {
            ...readSessionOwnerMetadataView(currentSession())!,
            sessionGuardStateV1: { v: 1, kind: 'stopped', at: 100, rule: 'idle_sessions', idleMs: 900_000 },
        } });
        setMachineOnline(true);
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            expect(queueLine(screen)?.text).toBe('machineGuard.activity.because.idle_sessions');
            await act(async () => { updateSession(patch); });
            expect(queueLine(screen)?.text).toBe(text);
            expect(findAgentInput(screen).props.placeholder).not.toBe('machineGuard.session.wakePlaceholder');
        } finally { await screen.unmount(); }
    });

    it('says an idle stop once while its settled marker ends the transcript', async () => {
        const { normalizeRawMessage } = await import('@happier-dev/session-core/raw');
        const { buildSessionStopTranscriptEventV1 } = await import('@happier-dev/protocol/machines/guard/sessionGuardStateV1');
        const { buildSessionStopSystemRecordLocalId } = await import('@happier-dev/protocol/sessions/system/records/activity/activitySystemRecordKinds');
        const { SessionSystemRecordStoredSchema } = await import('@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes');
        const { createSessionSystemRecordHttpFixture } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const at = Date.now() - 10_000;
        const localId = buildSessionStopSystemRecordLocalId({ at });
        const requested = { v: 1, status: 'requested', at, rule: 'idle_sessions', idleMs: 900_000 } as const;
        const marker = normalizeRawMessage('stop-event', localId, at, {
            role: 'agent', content: { type: 'event', id: localId, data: buildSessionStopTranscriptEventV1(requested) },
        }, { seq: 1 });
        const laterMessage = normalizeRawMessage('later-message', null, at + 1000, {
            role: 'user', content: { type: 'text', text: 'Follow-up' },
        }, { seq: 2 });
        if (!marker || !laterMessage) throw new Error('Expected transcript fixtures to normalize');
        const record = SessionSystemRecordStoredSchema.parse({
            id: 'settled-stop', address: { owner: 'host', namespace: 'activity', kind: 'session_stop.v1', localId },
            content: { t: 'plain', v: { ...requested, status: 'stopped' } },
            revision: 'ssr1.AAAACHN5c3JlY18xAAAAAg', createdAt: new Date(at).toISOString(), updatedAt: new Date(at).toISOString(),
        });
        readStopRecordForTest = createSessionSystemRecordHttpFixture({ sessionId: 's1', records: [record] }).request;
        updateSession({ metadataLayoutVersion: 1, active: false, presence: 0, ownerMetadataView: {
            ...readSessionOwnerMetadataView(currentSession())!,
            sessionGuardStateV1: { v: 1, kind: 'stopped', at, rule: requested.rule, idleMs: requested.idleMs },
        } });
        showFullTranscript = true;
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            expect(queueLine(screen)?.text).toBe('machineGuard.activity.because.idle_sessions');
            await act(async () => { storage.getState().applyMessages('s1', [marker]); });
            await expect.poll(() => screen.getTextContent()).toContain('machineGuard.session.markerIdle');
            expect(queueLine(screen)).toBeUndefined();
            expect(findAgentInput(screen).props.placeholder).toBe('machineGuard.session.wakePlaceholder');
            await act(async () => { storage.getState().applyMessages('s1', [laterMessage]); });
            expect(screen.getTextContent()).toContain('Follow-up');
            expect(queueLine(screen)?.text).toBe('machineGuard.activity.because.idle_sessions');
        } finally { await screen.unmount(); }
    });

    it.each(['edit', 'remove', 'reorder'] as const)('can %s Home Pending while the computer is offline', async operation => {
        setMachineOnline(false);
        queueComputerOffline = true;
        showQueueTranscript = operation === 'remove';
        homeSendResult = () => offlineHomeSendRefusal;
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            for (const text of ['Keep this', 'Move or remove this']) {
                await changeText(screen, text);
                await send(screen);
                await waitForSubmittedDraft(screen);
            }
            const { sync } = await import('@/sync/sync');
            const [firstWrite, secondWrite] = pendingWrites();
            const firstId = String(firstWrite.body.localId);
            const secondId = String(secondWrite.body.localId);
            let rows = [firstWrite, secondWrite].map(({ body }) => ({
                localId: String(body.localId), messageRole: 'user', requestedAction: { v: 1, kind: 'enqueue' },
                content: body.content, status: 'queued', deliveryStatus: { status: 'queued' },
                createdAt: 200, updatedAt: 200,
            }));
            pendingReadOverride = () => Response.json({
                pending: rows.map((row, position) => ({ ...row, position })),
            });
            guestResumeHttp = { machine: ownerMachineRow('m-target'), request: async (input, init) => {
                const path = new URL(String(input)).pathname;
                if (operation === 'edit' && path === `/v2/sessions/s1/pending/${secondId}` && init?.method === 'PATCH') {
                    const { content } = JSON.parse(String(init.body));
                    expect(content).toMatchObject({ t: 'plain', v: { content: { type: 'text', text: 'Edited offline' } } });
                    rows = rows.map(row => row.localId === secondId ? { ...row, content, updatedAt: row.updatedAt + 1 } : row);
                    return Response.json({ ok: true, localId: secondId });
                }
                if (operation === 'remove' && path === `/v2/sessions/s1/pending/${secondId}/withdraw` && init?.method === 'POST') {
                    rows = rows.filter(row => row.localId !== secondId);
                    return Response.json({ ok: true, outcome: 'removed' });
                }
                if (operation === 'reorder' && path === '/v2/sessions/s1/pending/reorder' && init?.method === 'POST') {
                    expect(JSON.parse(String(init.body))).toEqual({ orderedLocalIds: [secondId, firstId] });
                    rows = [rows[1], rows[0]];
                    return Response.json({ ok: true });
                }
                return null;
            } };
            const reload = async () => {
                await act(async () => { await sync.fetchPendingMessages('s1', scope(), undefined, { invalidateSnapshot: true }); });
            };
            await reload();
            const [first, second] = storage.getState().sessionPending.s1.messages;
            expect([first?.text, second?.text]).toEqual(['Keep this', 'Move or remove this']);
            const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
            const execute = createFrontDoorActionExecute();
            const context = { surface: 'ui', authority: 'present_user', serverId: runtime.serverId,
                expectedAccountId: scope().accountId } as const;

            if (operation === 'edit') {
                const transcript = screen.tree.findByType('QueueTestTranscript' as React.ElementType);
                await act(async () => {
                    await transcript.props.onEditPendingMessage({ id: second.id, text: second.text, message: second });
                });
                expect(readComposerText(findAgentInput(screen))).toBe('Move or remove this');
                await changeText(screen, 'Edited offline');
                await send(screen);
                await waitForSubmittedDraft(screen);
                expect(readComposerText(findAgentInput(screen))).toBe('');
                await reload();
                expect(storage.getState().sessionPending.s1.messages).toMatchObject([
                    { localId: firstId, text: 'Keep this' },
                    { localId: secondId, text: 'Edited offline' },
                ]);
            } else if (operation === 'remove') {
                const { readPresentationNotices } = await import('@/components/sessions/presentation/presentationNotices');
                await changeText(screen, 'Still typing');
                const row = screen.findByTestId(`pendingMessages.row:${second.id}`);
                await act(async () => { invokeTestInstanceHandler(row, 'onPointerEnter', undefined, 'pending row'); });
                await screen.pressByTestIdAsync(`pendingMessages.remove:${second.id}`);
                await reload();
                expect(storage.getState().sessionPending.s1.messages).toMatchObject([{ localId: firstId }]);
                expect(modalMockState.current?.spies.confirm).not.toHaveBeenCalled();
                expect(readComposerText(findAgentInput(screen))).toBe('Still typing');
                const notice = readPresentationNotices().find(entry => entry.message === 'session.pendingMessages.removed');
                // Undo brings the words back below what the person is typing.
                await act(async () => { notice?.undo?.run(); });
                expect(readComposerText(findAgentInput(screen))).toMatch(/^Still typing\s+Move or remove this$/);
            } else {
                const result = await execute('session.pending.reorder', {
                    scope: scope(), sessionId: 's1', recipient: null, sourceId: secondId,
                    position: { anchorId: firstId, placement: 'before' },
                }, context);
                expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'applied' } });
                await reload();
                expect(storage.getState().sessionPending.s1.messages).toMatchObject([{ localId: secondId }, { localId: firstId }]);
            }
            expect(rpcCalls.some(call => call.method === SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_PREPARE_V1)).toBe(false);
            expect(modalMockState.current?.spies.alert).not.toHaveBeenCalled();
        } finally { await screen.unmount(); }
    });

    it.each(['online_only', 'when_available'] as const)('holds ordinary Send in Home Pending while the Machine is offline (%s)', async (policy) => {
        storage.setState({ settings: { ...storage.getState().settings, sessionInactiveResumePolicy: policy } });
        setMachineOnline(false);
        homeSendResult = () => offlineHomeSendRefusal;
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await changeText(screen, 'Keep this queued draft');
            const pendingReadsBeforeSend = pendingReads.length;
            await send(screen);
            await waitForSubmittedDraft(screen);
            expect(pendingWrites()).toHaveLength(1);
            expect(pendingWrites()[0]?.body).toMatchObject({
                requestedAction: { v: 1, kind: 'enqueue' },
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Keep this queued draft' } } },
            });
            expect(pendingWrites()[0]?.body.resumeWhenAvailable).toBe(policy === 'when_available' ? true : undefined);
            expect(pendingReads).toHaveLength(pendingReadsBeforeSend);
            expect(homeSends).toHaveLength(0);
            expect(resumeCalls()).toHaveLength(0);
            expect(readComposerText(findAgentInput(screen))).toBe('');
            const localId = String(pendingWrites()[0]?.body.localId);
            expect(storage.getState().sessionPending.s1.messages).toMatchObject([
                { localId, deliveryStatus: 'accepted' },
            ]);
            const authorization = policy === 'when_available'
                ? { requestId: localId, requestedAt: 300, status: 'waiting' } as const
                : null;
            await publishDurablePendingState(durablePendingRow(localId, 'enqueue'), authorization);
            expect(storage.getState().sessionPending.s1.messages).toMatchObject([
                { localId, pendingDeliveryStatus: 'server_queued' },
            ]);
            const notice = policy === 'when_available' ? 'waiting_offline' : 'queued_offline';
            expect(queueLine(screen)).toMatchObject({ text: `session.pendingActivation.${notice}.title`,
                detail: `session.pendingActivation.${notice}.body` });
            expect(modalMockState.current?.spies.alert).not.toHaveBeenCalled();
        } finally { await screen.unmount(); }
    });

    it('shows how to pair the same Machine again while the Session message waits', async () => {
        storage.setState({ settings: { ...storage.getState().settings, sessionInactiveResumePolicy: 'manual' } });
        setMachineOnline(false, { pairingRequired: true });
        homeSendResult = () => offlineHomeSendRefusal;
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            expect(queueLine(screen)).toMatchObject({ text: 'machineDetailPage.pairAgain.signedOut' });
            await changeText(screen, 'Keep this queued draft');
            await send(screen);
            await waitForSubmittedDraft(screen);
            const localId = String(pendingWrites()[0]?.body.localId);
            await publishDurablePendingState(durablePendingRow(localId, 'enqueue'));

            expect(queueLine(screen)).toMatchObject({ text: 'machineDetailPage.pairAgain.signedOut' });
            await pressQueueLineAction(screen, 'machineDetailPage.pairAgain.action');
            expect(modalMockState.current?.spies.alert.mock.calls.at(-1)?.[1]).toContain('happier auth login --force --keep-machine-id');

            await act(async () => { setMachineOnline(true); });
            expect(queueLine(screen)).toMatchObject({ text: 'session.pendingActivation.queued.title',
                action: { label: 'session.pendingActivation.actions.resume' } });
        } finally { await screen.unmount(); }
    });

    it.each([
        { away: 'asleep', text: 'status.permissionRequired · managedPower.asleep' },
        { away: 'offline', text: 'session.permissionUnreachable.status' },
    ] as const)('keeps saying that a permission question waits while its Machine is $away', async ({ away, text }) => {
        updateSession({ active: false, presence: 0, agentStateVersion: 1, agentState: { controlledByUser: false,
            requests: { 'perm-1': { tool: 'Bash', kind: 'permission', arguments: { command: 'date' }, createdAt: 100 } } } });
        setMachineOnline(false, away === 'asleep' ? { managedInputRuntime: { nativeReady: false, wakeState: null, state: 'asleep' } } : {});
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            expect(queueLine(screen)?.text).toBe(text);
            // Its card stays above the composer and takes the answer.
            expect(findAgentInput(screen).props).toMatchObject({ canApprovePermissions: true, permissionRequests: [{ id: 'perm-1' }] });
            // Without an open question the Session is simply out of reach.
            await act(async () => { updateSession({ agentStateVersion: 2, agentState: { controlledByUser: false, requests: {},
                completedRequests: { 'perm-1': { tool: 'Bash', kind: 'permission', arguments: { command: 'date' }, createdAt: 100, completedAt: 200, status: 'denied' } } } }); });
            expect(queueLine(screen)?.text).toBe('session.inactiveMachineOffline');
        } finally { await screen.unmount(); }
    });

    it.each(['archived', 'stopped'] as const)('takes no answer any more on a page that stays open while its Session is %s', async (end) => {
        const { writeSessionExplicitStopV1ToMetadata } = await import('@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1');
        updateSession({ metadataLayoutVersion: 1, ownerMetadataView: readSessionOwnerMetadataView(currentSession())!, active: false, presence: 0, agentStateVersion: 1,
            agentState: { controlledByUser: false, requests: { 'perm-1': { tool: 'Bash', kind: 'permission', arguments: { command: 'date' }, createdAt: 100, turnId: 'turn-1' } } } });
        setMachineOnline(false);
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            expect(findAgentInput(screen).props).toMatchObject({ canApprovePermissions: true });
            await act(async () => { updateSession(end === 'archived' ? { archivedAt: 5 } : { ownerMetadataView: writeSessionExplicitStopV1ToMetadata(
                readSessionOwnerMetadataView(currentSession())!, { v: 1, cause: 'explicit_stop', requestId: 'person-stop', requestedAtMs: 100 }) }); });
            expect(findAgentInput(screen).props).toMatchObject({ canApprovePermissions: false });
        } finally { await screen.unmount(); }
    });

    it.each(['Bash', 'AskUserQuestion', 'ExitPlanMode'])('says only that the Machine is away once the answer to %s waits for it, also after a reload', async (tool) => {
        const request = (createdAt: number) => tool === 'Bash'
            ? { tool, kind: 'permission' as const, arguments: { command: 'date' }, createdAt, turnId: 'turn-1' }
            : { tool, kind: 'user_action' as const, arguments: { plan: 'Go', questions: [{ header: 'Colour', question: 'Which?', options: [{ label: 'Green', description: '' }] }] }, createdAt, turnId: 'turn-1' };
        updateSession({ active: false, presence: 0, agentStateVersion: 1,
            agentState: { controlledByUser: false, requests: { first: request(100), second: request(101) } } });
        setMachineOnline(false);
        const keep = (...ids: string[]) => act(async () => { storage.getState().applyPendingSnapshot('s1', { discarded: [],
            messages: ids.map(id => ({ ...durablePendingRow(`kept-${id}`), messageRole: 'non_user' as const, text: '', rawRecord: null,
                pendingRequestedAction: { v: 3, kind: 'respond_to_agent' }, pendingNativeAnswer: { id, turnId: 'turn-1', approved: true } })) }); });
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        const away = 'session.inactiveMachineOffline';
        try {
            const open = queueLine(screen)?.text;
            if (tool !== 'ExitPlanMode') expect(open).not.toBe(away);
            // One of two answered: the line stays, for the other.
            await keep('first');
            expect(queueLine(screen)?.text).toBe(open);
            await keep('first', 'second');
            expect(queueLine(screen)?.text).toBe(away);
        } finally { await screen.unmount(); }
    });

    it('reads the kept permission answer from Home after a fresh App Account restore', async () => {
        updateSession({ active: false, presence: 0, agentStateVersion: 1, agentState: { controlledByUser: false,
            requests: { 'perm-1': { tool: 'Bash', kind: 'permission', arguments: { command: 'date' },
                createdAt: 100, turnId: 'turn-1' } } } });
        setMachineOnline(false);
        const first = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            expect(queueLine(first)?.text).toBe('session.permissionUnreachable.status');
        } finally { await first.unmount(); }

        const homeSession = { ...currentSession(), pendingVersion: 3, pendingCount: 1 };
        const answerId = 'kept-permission-answer';
        pendingReadOverride = () => Response.json({ pending: [{
            localId: answerId, messageRole: 'non_user', authorAccountId: 'account-a',
            status: 'queued', deliveryStatus: { status: 'queued' }, position: 0, createdAt: 200, updatedAt: 200,
            requestedAction: { v: 3, kind: 'respond_to_agent' },
            content: { t: 'plain', v: { id: 'perm-1', turnId: 'turn-1', approved: true } },
        }] });
        await runtime.restoreRealm({ accountId: 'account-a' });
        storage.getState().applySessions([{ ...homeSession, serverId: runtime.serverId }]);
        setMachineOnline(false);
        expect(storage.getState().sessionPending.s1?.messages ?? []).toEqual([]);
        const readsBeforeMount = pendingReads.length;
        runSessionOpenEffects = true;
        const fresh = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await vi.waitFor(() => {
                expect(pendingReads.length).toBeGreaterThan(readsBeforeMount);
                expect(storage.getState().sessionPending.s1?.messages).toEqual([
                    expect.objectContaining({ localId: answerId }),
                ]);
                expect(queueLine(fresh)?.text).toBe('session.inactiveMachineOffline');
            });
        } finally { await fresh.unmount(); }
    });

    it('starts the sleeping Machine from the line that says a permission question waits', async () => {
        const controller = { machineId: 'controller', installationId: 'controller-installation' };
        const launch = { provider: { pluginId: 'custom.native', localId: 'vm' }, schemaVersion: 1, name: 'Build box', choices: {} };
        managedWakeMachine = ManagedMachineV1Schema.parse({ id: 'managed-guest', homeId: runtime.serverIdentityId, custodianAccountId: 'account-a',
            launch,
            resource: { contributionRef: { pluginId: 'custom.native', localId: 'vm' }, schemaVersion: 1, value: {} },
            controller, enrolledMachineId: 'm-target', creationState: 'active', allocation: 'bound',
            desired: 'stop', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            observation: { observedAt: 10, availability: 'present', power: 'stopped', storage: 'retained' },
            reviewedFacts: { launch, controller, optionStatus: 'current', billing: { location: 'local', stoppedBilling: 'not-billed' },
                prerequisites: [], retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
                retentionCapabilities: { supportedIntents: ['start', 'stop', 'delete'] } },
        });
        updateSession({ active: false, presence: 0, agentStateVersion: 1, agentState: { controlledByUser: false,
            requests: { 'perm-1': { tool: 'Bash', kind: 'permission', arguments: { command: 'date' }, createdAt: 100 } } } });
        setMachineOnline(false, { managedInputRuntime: { nativeReady: false, wakeState: null, state: 'asleep' } });
        storage.getState().applyMachines([createMachineFixture({ id: 'controller', active: true, activeAt: Date.now() })], false, { sourceServerId: runtime.serverId });
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await vi.waitFor(() => expect(queueLine(screen)?.action?.label).toBe('managedMachines.actions.start'));
            await pressQueueLineAction(screen, 'managedMachines.actions.start');
            await vi.waitFor(() => expect(httpWrites.filter(write => write.url.pathname === '/v1/actions/machines.managed.power.set')).toHaveLength(1));
        } finally { await screen.unmount(); }
    });

    it.each([
        { policy: 'online_only', starts: true },
        { policy: 'manual', starts: false },
    ] as const)('says what happens to a message for an idle-stopped Session whose Machine is away ($policy)', async ({ policy, starts }) => {
        storage.setState({ settings: { ...storage.getState().settings, sessionInactiveResumePolicy: policy } });
        updateSession({ metadataLayoutVersion: 1, active: false, presence: 0, ownerMetadataView: {
            ...readSessionOwnerMetadataView(currentSession())!,
            sessionGuardStateV1: { v: 1, kind: 'stopped', at: 100, rule: 'idle_sessions', idleMs: 900_000 },
        } });
        setMachineOnline(false);
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            expect(queueLine(screen)?.text).toBe(starts ? 'machineGuard.activity.because.idle_sessions' : 'session.inactiveMachineOffline');
            expect(findAgentInput(screen).props.placeholder === 'machineGuard.session.wakePlaceholder').toBe(starts);
            await changeText(screen, 'Go on');
            await send(screen);
            await waitForSubmittedDraft(screen);
            expect(pendingWrites()).toHaveLength(1);
            expect(pendingWrites()[0]?.body.requestedAction).toEqual({ v: 1, kind: 'enqueue' });
            expect(pendingWrites()[0]?.body.resumeWhenAvailable).toBe(starts);
            const localId = String(pendingWrites()[0]?.body.localId);
            await publishDurablePendingState(durablePendingRow(localId, 'enqueue'),
                starts ? { requestId: localId, requestedAt: 300, status: 'waiting' } : null);
            expect(queueLine(screen)?.text).toBe(`session.pendingActivation.${starts ? 'waiting_offline' : 'queued_offline'}.title`);
            if (starts) return;
            // Nothing starts it by itself, so the line offers the start once the Machine is back.
            await act(async () => { setMachineOnline(true); });
            expect(queueLine(screen)).toMatchObject({ text: 'session.pendingActivation.queued.title',
                action: { label: 'session.pendingActivation.actions.resume' } });
        } finally { await screen.unmount(); }
    });

    it.each([
        { policy: 'when_available', machine: 'on', starts: true },
        { policy: 'when_available', machine: 'off', starts: true },
        { policy: 'online_only', machine: 'on', starts: true },
        { policy: 'online_only', machine: 'off', starts: false },
        { policy: 'manual', machine: 'on', starts: false },
        { policy: 'online_only', machine: 'on', stopped: true, starts: true },
        { policy: 'manual', machine: 'on', stopped: true, starts: false },
    ] as const)('asks the Home to start a Session on a shared Machine as the sender chose ($policy, $machine, $stopped)', async row => {
        // The guest's own record names the Machine and the folder, never the Agent's conversation there.
        updateSession({ metadataLayoutVersion: 1, ownerMetadataView: { machineId: 'm-target', host: 'tester.local', path: '/tmp/target', homeDir: '/tmp' } });
        if ('stopped' in row) await stoppedSession();
        storage.setState({ settings: { ...storage.getState().settings, sessionInactiveResumePolicy: row.policy } });
        // That Machine runs the Session without this person's sign-in, so only the Home can ask it to start.
        storage.getState().applyMachines([createMachineFixture({ id: 'm-target', storageMode: 'plain', active: row.machine === 'on',
            activeAt: row.machine === 'on' ? Date.now() : 0,
            access: { custodian: { accountId: 'custodian', displayName: 'Owner' }, role: 'use', resourceMode: 'plain',
                accessState: 'ready', sessionStart: 'scoped' } })], true, { sourceServerId: runtime.serverId });
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await changeText(screen, 'Go on');
            await send(screen);
            await waitForSubmittedDraft(screen);
            expect(pendingWrites()).toHaveLength(1);
            expect(pendingWrites()[0]?.body.requestedAction).toEqual({ v: 1, kind: 'enqueue' });
            expect(pendingWrites()[0]?.body.resumeWhenAvailable).toBe(row.starts ? true : row.policy === 'manual' ? false : undefined);
            expect(homeSends).toHaveLength(0);
            expect(resumeCalls()).toHaveLength(0);
            expect(modalMockState.current?.spies.alert).not.toHaveBeenCalled();
        } finally { await screen.unmount(); }
    });

    it.each(['Send', 'Resume', 'Send, stopped again meanwhile', 'Send, the Stop can\'t be ended'] as const)(
        'ends the Stop its person sees once a shared Machine is asked to start the Session (%s)', async kind => {
        await stoppedSession();
        storage.setState({ settings: { ...storage.getState().settings, sessionInactiveResumePolicy: 'when_available' } });
        const { writeSessionExplicitStopV1ToMetadata } = await import('@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1');
        const atHome = (session: Session) => SessionCurrentProjectionRecordV1Schema.parse(createPlainSessionByIdResponseFixture(session).session);
        const home = createSessionMetadataHttpBoundary(() => ({}));
        home.replaceSession('s1', atHome(currentSession()));
        const stopAtHome = async () => (await home.handle('https://home.test/v2/sessions/s1')!.json()).session.ownerMetadata.v.runtime?.sessionExplicitStopV1?.requestId;
        let refusedWrites = 0;
        const machine = createMachineFixture({ id: 'm-target', storageMode: 'plain', active: true, activeAt: Date.now(),
            access: { custodian: { accountId: 'custodian', displayName: 'Owner' }, role: 'use', resourceMode: 'plain',
                accessState: 'ready', sessionStart: 'scoped' } });
        storage.getState().applyMachines([machine], true, { sourceServerId: runtime.serverId });
        guestResumeHttp = { machine: ownerMachineRow(machine.id),
            request: async (input, init) => {
                if (new URL(String(input)).pathname !== '/v2/sessions/s1') return null;
                if (init?.method === 'PATCH' && kind === 'Send, the Stop can\'t be ended') {
                    refusedWrites += 1;
                    return Response.json({ error: 'Failed to update session' }, { status: 500 });
                }
                return home.handle(input, init);
            } };
        expect(await stopAtHome()).toBe('person-stop');
        if (kind === 'Send, stopped again meanwhile') enqueueResponse = async write => {
            home.replaceSession('s1', atHome({ ...currentSession(), metadataVersion: currentSession().metadataVersion + 1,
                ownerMetadataView: writeSessionExplicitStopV1ToMetadata(readSessionOwnerMetadataView(currentSession())!,
                    { v: 1, cause: 'explicit_stop', requestId: 'stop-on-the-phone', requestedAtMs: 200 }) }));
            return acceptedEnqueue(write);
        };
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            if (kind === 'Resume') {
                await act(async () => { await queueLine(screen)!.action!.onPress(); });
            } else {
                await changeText(screen, 'Go on');
                await send(screen);
                await waitForSubmittedDraft(screen);
            }
            await vi.waitFor(() => expect(pendingWrites()).toHaveLength(1));
            expect(pendingWrites()[0]?.body.resumeWhenAvailable).toBe(true);
            await vi.waitFor(() => expect(home.writes.length + refusedWrites).toBeGreaterThan(0));
            const ended = kind === 'Send' || kind === 'Resume';
            await vi.waitFor(async () => expect(await stopAtHome())
                .toBe(ended ? undefined : kind === 'Send, stopped again meanwhile' ? 'stop-on-the-phone' : 'person-stop'));
            expect(modalMockState.current?.spies.alert).not.toHaveBeenCalled();
            if (ended) await vi.waitFor(() => expect(readSessionOwnerMetadataView(currentSession())).not.toHaveProperty('sessionExplicitStopV1'));

            // Their next Send would see the newer Stop and end that one too.
            if (kind === 'Send, stopped again meanwhile') return;

            // A later message for that Machine while it is off asks for the start too, also when that Stop is still shown.
            await act(async () => { publishMachineActivityForTest([storage.getState().machines['m-target']!], { active: false, activeAt: 0 }); });
            expect(resolveMachineReachability(scope(), storage.getState().machines['m-target']!)).toBe('unreachable');
            await changeText(screen, 'And this while it is off');
            await send(screen);
            await waitForSubmittedDraft(screen);
            expect(pendingWrites()).toHaveLength(2);
            expect(pendingWrites()[1]?.body.resumeWhenAvailable).toBe(true);
        } finally { await screen.unmount(); }
    });

    it.each(['after a Stop', 'ended'] as const)('keeps a message queued for an own reachable Machine when the sender never starts automatically (%s)', async end => {
        if (end === 'after a Stop') await stoppedSession();
        storage.setState({ settings: { ...storage.getState().settings, sessionInactiveResumePolicy: 'manual' } });
        setMachineOnline(true);
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await changeText(screen, 'Not now');
            await send(screen);
            await waitForSubmittedDraft(screen);
            // The Machine starts the Session for any message it is handed, so this one waits at the Home.
            expect(homeSends).toHaveLength(0);
            expect(pendingWrites()).toHaveLength(1);
            expect(pendingWrites()[0]?.body.requestedAction).toEqual({ v: 1, kind: 'enqueue' });
            expect(pendingWrites()[0]?.body.resumeWhenAvailable).toBe(false);
            expect(resumeCalls()).toHaveLength(0);
            expect(readComposerText(findAgentInput(screen))).toBe('');
            expect(modalMockState.current?.spies.alert).not.toHaveBeenCalled();
        } finally { await screen.unmount(); }
    });

    it('explains an offline Machine Send now refusal before admission and keeps the unqueued draft', async () => {
        await stoppedSession();
        setMachineOnline(false);
        homeSendResult = () => offlineHomeSendRefusal;
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await changeText(screen, 'Keep this unsent draft');
            await send(screen, { forceImmediate: true });
            await expectHomeSend({ message: 'Keep this unsent draft', requestedAction: { v: 1, kind: 'send_now' } });
            await waitForSubmittedDraft(screen);
            await vi.waitFor(() => expect(modalMockState.current?.spies.alert).toHaveBeenCalled());
            expect(readComposerText(findAgentInput(screen))).toBe('Keep this unsent draft');
            expect(pendingWrites()).toEqual([]);
            expect(storage.getState().sessionPending.s1.messages).toEqual([]);
            expect(await loadPendingOutboxForSession('s1', scope())).toEqual([]);
            const alert = modalMockState.current?.spies.alert.mock.calls.at(-1);
            expect(alert?.slice(0, 2)).toEqual(['common.error', 'errors.machineNotAnswering']);
            const technical = alert?.[2]?.find(button => button.text === 'approvals.technicalDetails');
            expect(technical?.onPress).toBeTypeOf('function');
            await act(async () => { technical?.onPress?.(); });
            expect(readActionFailureDetails(modalMockState.current?.spies.alert.mock.calls.at(-1)?.[1])).toMatchObject({
                code: 'target_unavailable', reason: 'machine_offline',
            });
        } finally { await screen.unmount(); }
    });

    it.each([
        { session: 'running', policy: 'online_only', starts: undefined },
        { session: 'stopped', policy: 'online_only', starts: true },
        // Its runner may already be gone, and this person starts Sessions themselves.
        { session: 'running', policy: 'manual', starts: false },
    ] as const)('leaves a message waiting at the Home when the Home knows before the app that its Machine is away ($session, $policy)', async ({ session, policy, starts }) => {
        storage.setState({ settings: { ...storage.getState().settings, sessionInactiveResumePolicy: policy } });
        setMachineOnline(true);
        updateSession(session === 'running' ? { active: true, presence: 'online', agentStateVersion: 1 } : { active: false, presence: 0 });
        homeSendResult = () => offlineHomeSendRefusal;
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await changeText(screen, 'Send while Happier restarts');
            await send(screen);
            const localId = session === 'stopped'
                ? await expectRestingPendingSend('Send while Happier restarts')
                : await expectHomeSend({ message: 'Send while Happier restarts' });
            await waitForSubmittedDraft(screen);
            expect(pendingWrites()).toHaveLength(1);
            expect(pendingWrites()[0]?.body).toMatchObject({ localId, requestedAction: { v: 1, kind: 'enqueue' } });
            // The person's setting for stopped Sessions decides; a running one takes the message itself.
            expect(pendingWrites()[0]?.body.resumeWhenAvailable).toBe(starts);
            expect(homeSends).toHaveLength(session === 'stopped' ? 0 : 1);
            expect(readComposerText(findAgentInput(screen))).toBe('');
            expect(modalMockState.current?.spies.alert).not.toHaveBeenCalled();
        } finally { await screen.unmount(); }
    });

    it('keeps an ordinary Send draft when Home refuses it without a reason and retries the same input after recovery', async () => {
        setMachineOnline(true);
        updateSession({ active: true, presence: 'online', agentStateVersion: 1 });
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        const alert = modalMockState.current!.spies.alert;
        try {
            await changeText(screen, 'Send while the daemon is ready');
            await send(screen);
            await expectHomeSend({ message: 'Send while the daemon is ready' });
            await vi.waitFor(() => expect(readComposerText(findAgentInput(screen))).toBe(''));
            expect(alert).not.toHaveBeenCalled();

            homeSendResult = () => unavailableHomeSendRefusal;
            const draft = 'Keep this draft through the reconnect';
            await changeText(screen, draft);
            await send(screen);
            const localId = await expectHomeSend({ message: draft });
            await vi.waitFor(() => expect(alert.mock.calls.at(-1)?.slice(0, 2))
                .toEqual(['common.error', 'errors.actionTargetUnavailable']));
            await waitForSubmittedDraft(screen);
            expect(readComposerText(findAgentInput(screen))).toBe(draft);
            expect(findAgentInput(screen).props.isSendDisabled).toBe(false);
            expect(homeSends).toHaveLength(2);
            expect(homeSends[1]?.input.localId).toBe(localId);
            // The message Home took before still stands there; the refused one is back in the box only.
            expect(storage.getState().sessionPending.s1.messages).toMatchObject([{ text: 'Send while the daemon is ready', deliveryStatus: 'accepted' }]);
            expect(await loadPendingOutboxForSession('s1', scope())).toEqual([]);
            expect(pendingWrites()).toEqual([]);

            homeSendResult = retryLocalId => ({ status: 'accepted', localId: retryLocalId });
            await send(screen);
            await vi.waitFor(() => expect(readComposerText(findAgentInput(screen))).toBe(''));
            expect(homeSends).toHaveLength(3);
            expect(homeSends[2]?.input).toMatchObject({ message: draft, localId });
            expect(alert).toHaveBeenCalledTimes(1);
        } finally { await screen.unmount(); }
    });

    it('keeps the draft for a sleeping Machine that messages don\'t start, and leads to its page', async () => {
        setMachineOnline(true);
        updateSession({ active: true, presence: 'online', agentStateVersion: 1 });
        homeSendResult = () => ({ ...unavailableHomeSendRefusal, failureCause: { phase: 'machines.managed.wake', errorClass: 'Error',
            errorCode: 'target_unavailable', nativeErrorReason: 'managed_power_required', httpStatus: null } });
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        const alert = modalMockState.current!.spies.alert;
        try {
            await changeText(screen, 'Are you awake');
            await send(screen);
            await vi.waitFor(() => expect(alert.mock.calls.at(-1)?.slice(0, 2)).toEqual(['managedPower.asleep', 'managedWake.startBeforeSend']));
            await waitForSubmittedDraft(screen);
            expect(readComposerText(findAgentInput(screen))).toBe('Are you awake');
            expect(pendingWrites()).toEqual([]);
            alert.mock.calls.at(-1)?.[2]?.find((button: { text: string }) => button.text === 'runs.openMachine')?.onPress?.();
            expect(JSON.stringify(routerPushSpy.mock.calls.at(-1))).toContain('machines');
        } finally { await screen.unmount(); }
    });

    it('enqueues signed-in locally attached input when the send action explicitly requests the server pending queue', async () => {
        setMachineOnline(true);
        const { useMachineAgent } = await import('@/agents/machineAgents/useMachineAgents');
        const { renderHook } = await import('@/dev/testkit/hooks/renderHook');
        projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {}, agentsById: {
            codex: { id: 'codex', title: 'Codex', identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
                catalogAgentId: 'codex', isBuiltIn: true,
                capabilities: { sessions: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true } },
            },
        } });
        storage.setState({ settings: { ...storage.getState().settings, sessionMessageSendMode: 'agent_queue' } });
        updateSession({ active: true, presence: 'online', agentStateVersion: 1, agentState: {
            controlledByUser: true, capabilities: { inFlightSteer: true, inFlightSteerSupported: true, inFlightSteerAvailable: true },
        } });
        const auth = await renderHook(() => useMachineAgent({ serverId: runtime.serverId, machineId: 'm-target', agentId: 'codex' }));
        try {
            await vi.waitFor(() => expect(auth.getCurrent()?.signIn.status).toBe('signedIn'));
            const screen = await renderSessionView({ routeServerId: runtime.serverId });
            try {
                await changeText(screen, 'queue me');
                await send(screen, { deliveryIntent: 'server_pending' });
                await expectHomeSend({ message: 'queue me', requestedAction: { v: 1, kind: 'enqueue' } });
                await waitForSubmittedDraft(screen);
                expect(readComposerText(findAgentInput(screen))).toBe('');
                expect(pendingWrites()).toEqual([]);
                expect(modalMockState.current?.spies.alert).not.toHaveBeenCalled();
            } finally { await screen.unmount(); }
        } finally {
            await auth.unmount();
        }
    });

    it('states an offline queued message on the status line and authorizes the exact durable row for processing when online', async () => {
        setMachineOnline(false);
        const screen = await renderSessionView();
        await publishDurablePendingState(durablePendingRow('queued-row', 'enqueue'));
        expect(screen.findAllByTestId('session-pendingActivation')).toHaveLength(0);
        expect(queueLine(screen)?.text).toBe('session.pendingActivation.queued_offline.title');
        await pressQueueLineAction(screen, 'session.pendingActivation.actions.process_when_online');
        await vi.waitFor(() => expect(actionWrites()).toHaveLength(1));
        expect(actionWrites()[0]?.url.pathname).toContain('queued-row');
        expect(actionWrites()[0]?.body).toMatchObject({ requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true });
        expect(resumeCalls()).toHaveLength(0);
        await screen.unmount();
    });

    it('says that the message stays queued when the Home cannot start the Session for it', async () => {
        homeKeepsMessageQueued = true;
        setMachineOnline(false);
        const row = durablePendingRow('queued-row', 'enqueue');
        pendingReadOverride = () => Response.json({ pending: [{ localId: row.localId, messageRole: 'user',
            requestedAction: row.pendingRequestedAction, content: { t: 'plain', v: row.rawRecord },
            status: 'queued', deliveryStatus: { status: 'queued' }, position: 0, createdAt: row.createdAt, updatedAt: row.updatedAt }] });
        const screen = await renderSessionView();
        try {
            await publishDurablePendingState(row);
            await pressQueueLineAction(screen, 'session.pendingActivation.actions.process_when_online');
            await vi.waitFor(() => expect(actionWrites()).toHaveLength(1));
            await vi.waitFor(() => expect(modalMockState.current?.spies.alert)
                .toHaveBeenCalledWith('session.pendingActivation.queued.title', 'session.pendingActivation.queued.body'));
            await vi.waitFor(() => expect(queueLine(screen)?.text).toBe('session.pendingActivation.queued_offline.title'));
        } finally { await screen.unmount(); }
    });

    it.each(['resume', 'process_when_online', 'refused', 'stale-start'] as const)(
        'recovers a failed stopped managed wake through the ordinary pending owner (%s)', async entry => {
        const controller = { machineId: 'controller', installationId: 'controller-installation' };
        managedWakeMachine = ManagedMachineV1Schema.parse({ id: 'managed-guest', homeId: runtime.serverIdentityId, custodianAccountId: 'account-a',
            launch: { provider: { pluginId: 'custom.native', localId: 'vm' }, schemaVersion: 1, name: 'Build box', choices: {} },
            resource: { contributionRef: { pluginId: 'custom.native', localId: 'vm' }, schemaVersion: 1, value: {} },
            controller, enrolledMachineId: 'm-target', creationState: 'active', allocation: 'bound',
            desired: 'stop', desiredWhen: 'now', intentRevision: 1,
            retention: { kind: 'unused', afterMs: 3600000, effect: 'stop' }, wakeOnAcceptedMessage: true,
            observation: { observedAt: 10, availability: 'present', power: 'stopped', storage: 'retained' },
        });
        setMachineOnline(false);
        const row = { ...durablePendingRow('wake-message', 'enqueue'),
            ...(entry === 'resume' || entry === 'stale-start' ? {} : { pendingActivationHoldReason: entry === 'refused'
                ? 'managed_power_required' as const : 'resume_not_requested' as const }),
        };
        // The Home read must retain its admitted row when PATCH invalidates the
        // pending list; the harness's ordinary empty-list default cannot model it.
        pendingReadOverride = () => Response.json({ pending: [{ localId: row.localId, messageRole: 'user',
            requestedAction: row.pendingRequestedAction, content: { t: 'plain', v: row.rawRecord },
            status: 'queued', deliveryStatus: { status: 'queued' }, position: 0, createdAt: row.createdAt, updatedAt: row.updatedAt,
            ...(row.pendingActivationHoldReason ? { activationHoldReason: row.pendingActivationHoldReason } : {}),
        }] });
        await publishDurablePendingState(row, { requestId: row.localId!, requestedAt: 200,
            ...(entry === 'stale-start'
                ? { status: 'waiting' as const }
                : { status: 'failed' as const, failureCode: 'managed_start_denied' as const }),
            managedWakeTargetV1: { homeId: runtime.serverIdentityId, managedId: 'managed-guest', enrolledMachineId: 'm-target', expectedIntentRevision: 1, controller,
                reason: 'admitted-work', origin: { kind: 'session-input', session: { homeId: runtime.serverIdentityId, sessionId: 's1' },
                    pendingRequestId: row.localId!, requestedAt: 200 } },
        });
        const staleStart = entry === 'stale-start';
        if (staleStart) {
            const artifactId = await createManagedStartAsk('lost-live-invocation');
            await replayApprovedAsDaemon({ serverId: runtime.serverId, machineId: controller.machineId, artifactId, decision: 'approve' });
            await replayApprovedAsDaemon({ serverId: runtime.serverId, machineId: controller.machineId, artifactId });
            const body = approvalArtifacts.readPlainBody(artifactId);
            expect(body).not.toBeNull();
            expect(StoredApprovalRequestSchema.parse(JSON.parse(body!))).toMatchObject({ status: 'failed',
                execution: { ok: false, errorCode: 'approval_origin_unavailable', effectAttempted: false,
                    details: { reason: 'live_invocation_unavailable' } } });
            managedRecoveryCreatesAsk = true;
        }
        writeExistingSessionDraft({ scope: scope(), sessionId: 's1', patch: { text: 'Keep my other draft' } });
        const screen = await renderSessionView();
        try {
            // Wait for the real exact-resource read, not only the retained target.
            await vi.waitFor(() => expect((findAgentInput(screen).props.statusBadges as AgentInputStatusBadge[])
                .some(badge => badge.testID === 'session.managedWake.agentStartFailed.badge') || queueLine(screen)?.text === 'managedWake.refused'
                || queueLine(screen)?.action?.label === 'session.pendingActivation.actions.process_when_online').toBe(true));
            if (entry === 'process_when_online' || entry === 'stale-start') await pressQueueLineAction(screen, 'session.pendingActivation.actions.process_when_online');
            else await act(async () => { await emitSessionResumeRequest('s1'); });
            if (entry === 'refused') {
                expect(queueLine(screen)?.text).toBe('managedWake.refused');
                expect(actionWrites()).toHaveLength(0);
                expect(modalMockState.current?.spies.alert).toHaveBeenCalledWith('session.resumeFailed', 'managedWake.refused');
            } else {
                await vi.waitFor(() => expect(actionWrites()).toHaveLength(1));
                expect(actionWrites()[0]?.url.pathname).toContain('/v2/sessions/s1/pending/wake-message/');
                expect(actionWrites()[0]?.body).toMatchObject({ requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true });
                expect(modalMockState.current?.spies.alert).not.toHaveBeenCalled();
            }
            expect(resumeCalls()).toHaveLength(0);
            expect(pendingWrites()).toHaveLength(0);
            expect(httpWrites.filter(write => write.url.pathname.includes('power.set'))).toHaveLength(0);
            expect(readComposerText(findAgentInput(screen))).toBe('Keep my other draft');
            expect(storage.getState().sessionPending.s1.messages).toMatchObject([{ localId: 'wake-message', pendingDeliveryStatus: 'server_queued' }]);
            expect(readSessionOwnerMetadataView(currentSession())?.codexSessionId).toBe('codex-session-1');
            if (staleStart) {
                // HTTP dispatch is recorded before the controller's Artifact write settles.
                await vi.waitFor(() => expect(approvalArtifacts.list()).toHaveLength(2));
                const fresh = approvalArtifacts.list().find(artifact => {
                    const body = approvalArtifacts.readPlainBody(artifact.id);
                    return body && StoredApprovalRequestSchema.parse(JSON.parse(body)).status === 'open';
                });
                expect(fresh).toBeDefined();
                expect(StoredApprovalRequestSchema.parse(JSON.parse(approvalArtifacts.readPlainBody(fresh!.id)!)))
                    .toMatchObject({ actionId: 'machines.managed.power.set', actionArgs: { managedId: 'managed-guest', intent: 'start', expectedRevision: 1 } });
            }
        } finally { await screen.unmount(); }
    });

    it('resumes through the canonical session action from the online queued status line', async () => {
        resumeResponse = async () => ({ type: 'success', sessionId: 's1' });
        const screen = await renderSessionView();
        await publishDurablePendingState(durablePendingRow('queued-row', 'enqueue'));
        expect(queueLine(screen)?.text).toBe('session.pendingActivation.queued.title');
        await pressQueueLineAction(screen, 'session.pendingActivation.actions.resume');
        await vi.waitFor(() => expect(resumeCalls()).toHaveLength(1));
        expect(actionWrites()).toHaveLength(0);
        expect(findAgentInput(screen).props.connectionStatus?.text).toBe('session.resuming');
        expect(screen.findAllByTestId('session-pendingActivation')).toHaveLength(0);
        await screen.unmount();
    });

    it.each(['Resume', 'Send now'] as const)('uses %s to recover a queued message after a Rebuild', async action => {
        const { listNewSessionDraftProjections, purgeSessionDraftPresentation } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        for (const { draftId } of listNewSessionDraftProjections(scope())) {
            await purgeSessionDraftPresentation({ scope: scope(), address: { kind: 'newSession', draftId } });
        }
        const replacementId = 'rebuilt-queue-machine';
        const continuation = { status: 'resume' as const, predecessorMachineId: 'm-target',
            machineId: replacementId, installationId: 'rebuilt-installation' };
        const row = { ...durablePendingRow('queued-during-rebuild', 'enqueue'), authorAccountId: 'account-a' };
        pendingReadOverride = () => Response.json({ pending: [{ localId: row.localId, messageRole: 'user', authorAccountId: row.authorAccountId,
            requestedAction: row.pendingRequestedAction, content: { t: 'plain', v: row.rawRecord },
            status: 'queued', deliveryStatus: { status: 'queued' }, position: 0, createdAt: row.createdAt, updatedAt: row.updatedAt,
        }] });
        await publishDurablePendingState(row, { requestId: row.localId!, requestedAt: row.createdAt, status: 'waiting',
            // A fresh owner detail omits the retired admission. The App may still have the earlier update.
            ...(action === 'Send now' ? { admittedTarget: { homeId: runtime.serverIdentityId, accountId: 'account-a', sessionId: 's1',
                machineId: continuation.predecessorMachineId, installationId: 'retired-installation' } } : {}),
        });
        const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const replacement = createHydratedPlainMachineFixture({ id: replacementId, accountId: 'account-a', machine: {
            installationId: continuation.installationId, active: true, activeAt: Date.now(), accessClass: 'full',
        } });
        const predecessor = { ...ownerMachineRow('m-target'), active: false, activeAt: 0, replacedByMachineId: replacementId };
        const successor = createPlainMachineRowFixture({ id: replacementId, accountId: 'account-a', machine: replacement });
        setMachineOnline(false);
        const retired = { ...storage.getState().machines['m-target']!, replacedByMachineId: replacementId };
        const replacementHome: NonNullable<typeof guestResumeHttp> = { machine: predecessor, request: async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v1/machines') return Response.json([predecessor, successor]);
            if (url.pathname === '/v1/machines/read-batch' && init?.method === 'POST') {
                return createMachineReadBatchResponseFixture(init.body,
                    id => id === replacementId ? successor : id === predecessor.id ? predecessor : null);
            }
            if (url.pathname === `/v1/machines/${replacementId}`) return Response.json({ machine: successor });
            if (url.pathname !== '/v2/sessions/s1') return null;
            const { session } = createPlainSessionByIdResponseFixture(currentSession());
            return Response.json({ session: { ...session, replacementContinuation: continuation } });
        } };
        storage.setState({ settings: { ...storage.getState().settings, sessionReplayEnabled: true } });
        resumeResponse = async () => ({ type: 'error', errorCode: 'SPAWN_FAILED',
            errorMessage: 'Agent native Session construction failed',
            errorDetail: { kind: 'launch_error', code: 'AGENT_RESUME_PROVIDER_STATE_MISSING', message: 'Conversation absent' },
        });
        const offline = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            expect(queueLine(offline)?.text).toBe('session.pendingActivation.waiting_offline.title');
            expect(resumeCalls()).toHaveLength(0);
        } finally { await offline.unmount(); }

        guestResumeHttp = replacementHome;
        await publishMachineInventoryForTest(scope(), [retired, replacement]);
        updateSession({ replacementContinuation: continuation });
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            if (action === 'Resume') await pressQueueLineAction(screen, 'session.pendingActivation.actions.resume');
            else await send(screen, { deliveryIntent: 'interrupt', sendNextQueued: true });

            await vi.waitFor(() => expect(modalMockState.current?.spies.alert.mock.calls.at(-1)?.[2])
                .toEqual(expect.arrayContaining([expect.objectContaining({ text: 'session.startFailure.continueWithHistory' })])));
            expect(resumeCalls().map(call => call.targetId)).toEqual([replacementId]);
            const continuationButton = modalMockState.current?.spies.alert.mock.calls.at(-1)?.[2]
                ?.find(button => button.text === 'session.startFailure.continueWithHistory');
            await act(async () => { continuationButton?.onPress?.(); });
            await vi.waitFor(() => expect(routerPushSpy).toHaveBeenCalledWith(expect.objectContaining({
                pathname: '/new', params: expect.objectContaining({ draftId: expect.any(String) }),
            })));
            const { draftId } = routerPushSpy.mock.calls.at(-1)![0].params;
            const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
            expect(readNewSessionDraftFromRepository({ scope: scope(), draftId })).toMatchObject({
                selectedMachineId: replacementId,
                input: row.text,
                continuedSession: { sourceContext: { sourceSessionId: 's1', continuation: true },
                    waiting: { messages: [{ localId: row.localId, text: row.text }] } },
            });
            expect(storage.getState().sessionPending.s1.messages).toMatchObject([{ localId: row.localId, pendingRequestedAction: { kind: 'enqueue' } }]);
            expect(pendingWrites()).toEqual([]);
            expect(actionWrites()).toEqual([]);
        } finally { await screen.unmount(); }
    });

    it.each([
        { delivery: 'socket push', staleActive: false },
        { delivery: 'early Send before offline reaches the App', staleActive: true },
        { delivery: 'Send between native settlement and replacement enrollment', staleActive: true },
        { delivery: 'reconnect', staleActive: false },
        { delivery: 'socket push before the inactive update', staleActive: true },
    ])('offers Resume in the open Session after a Rebuild via $delivery', async ({ delivery, staleActive }) => {
        const { createSessionListRenderableSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { deliverServerSocketUpdate } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { publishMachineActivityForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { getVisibleSessionSurfaces } = await import('@/sync/domains/session/sessionSurfaceVisibility');
        const { sync } = await import('@/sync/syncEngine');
        const replacementId = 'open-session-replacement';
        const continuation = { status: 'resume' as const, predecessorMachineId: 'm-target',
            machineId: replacementId, installationId: 'replacement-installation' };
        const successor = createHydratedPlainMachineFixture({ id: replacementId, accountId: 'account-a', machine: {
            accessClass: 'full', installationId: continuation.installationId, active: true, activeAt: Date.now(),
        } });
        const successorRow = createPlainMachineRowFixture({ id: replacementId, accountId: 'account-a', machine: successor });
        const isBetweenEnrollments = delivery === 'Send between native settlement and replacement enrollment';
        const earlySend = delivery === 'early Send before offline reaches the App' || isBetweenEnrollments;
        const managedMachineRef = { homeId: runtime.serverIdentityId, managedId: 'managed-rebuild' };
        setMachineOnline(earlySend, earlySend ? { managedMachineRef } : {});
        const closed = Array.from({ length: 50 }, (_, index) => createSessionListRenderableSessionFixture({
            id: `closed-${index}`, metadata: { ...currentSession().metadata!, machineId: 'm-target' },
        }));
        storage.getState().applyServerScopedSessionListRows(runtime.serverId, closed, { source: 'ordinary', mode: 'append' });

        const oldMachine = { ...ownerMachineRow('m-target'), active: false, activeAt: 0 };
        const replacedAt = Date.now();
        const retired = { ...oldMachine, active: false, replacedByMachineId: replacementId, replacedAt,
            replacementReason: 'managed_native_rebuild', replacementSource: 'automatic' };
        let linked = false;
        let finiteSends = 0;
        if (earlySend) sendHome = await createExternalActionAccountHttpBoundary({
            serverUrl: homeOrigin, serverIdentityId: runtime.serverIdentityId, accountId: 'account-a',
            machineId: 'm-target', tokenEpoch: 0, actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
            machine: { active: true, activeAt: Date.now(), managedMachineRef },
            execute: () => { finiteSends++; return null; },
            failure: () => ({ errorCode: 'target_unavailable', error: 'target_unavailable', effectAttempted: false,
                ...(isBetweenEnrollments ? { details: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } }
                    : { failureCause: { phase: 'machines.managed.wake', errorClass: 'Error', errorCode: 'target_unavailable',
                        nativeErrorReason: 'managed_lifecycle_pending', httpStatus: null } }) }),
        });
        const detailReads: string[] = [];
        guestResumeHttp = { machine: earlySend ? sendHome!.machine : oldMachine, request: async (input, init) => {
            const url = new URL(String(input));
            const predecessor = linked ? retired : earlySend ? sendHome!.machine : oldMachine;
            if (url.pathname === '/v1/machines') return Response.json(linked ? [predecessor, successorRow] : [predecessor]);
            if (url.pathname === '/v1/machines/read-batch') {
                return createMachineReadBatchResponseFixture(init?.body,
                    id => id === successor.id && linked ? successorRow : id === predecessor.id ? predecessor : null);
            }
            if (url.pathname === '/v2/changes') {
                const changes = linked && Number(url.searchParams.get('after')) < 2
                    ? [{ cursor: 2, kind: 'machine', entityId: predecessor.id, changedAt: replacedAt }]
                    : [];
                return Response.json({ changes, nextCursor: linked ? 2 : 0 });
            }
            const id = /^\/v2\/sessions\/(s1|closed-\d+)$/.exec(url.pathname)?.[1];
            if (!id || (init?.method ?? 'GET') !== 'GET') return null;
            if (linked) detailReads.push(id);
            if (id !== 's1') return new Response(null, { status: 404 });
            const current = currentSession();
            const { session } = createPlainSessionByIdResponseFixture({
                ...current, ...(linked ? { active: false, presence: 0 } : {}),
                pendingCount: current.pendingActivationAuthorization ? 1 : 0,
            });
            return Response.json({ session: linked ? { ...session, replacementContinuation: continuation } : session });
        } };
        resumeResponse = async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING,
            errorMessage: 'Agent executable is missing' });

        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await changeText(screen, 'Keep this queued input');
            await send(screen);
            await waitForSubmittedDraft(screen);
            expect(finiteSends).toBe(earlySend ? 1 : 0);
            expect(pendingWrites()).toHaveLength(1);
            const [accepted] = pendingWrites();
            expect(accepted!.body).toMatchObject({ requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true });
            const row = { ...durablePendingRow(String(accepted!.body.localId), 'enqueue'), authorAccountId: 'account-a' };
            pendingReadOverride = () => Response.json({ pending: [{ localId: row.localId, messageRole: 'user',
                authorAccountId: row.authorAccountId, requestedAction: row.pendingRequestedAction, content: { t: 'plain', v: row.rawRecord },
                status: 'queued', deliveryStatus: { status: 'queued' }, position: 0, createdAt: row.createdAt, updatedAt: row.updatedAt,
            }] });
            await publishDurablePendingState(row, { requestId: row.localId!, requestedAt: row.createdAt, status: 'waiting' });
            expect(modalMockState.current?.spies.alert).not.toHaveBeenCalled();
            const socket = focusedSocket;
            if (!socket?.connected) throw new Error('Expected the connected Account sync socket');
            expect(queueLine(screen)?.text).toBe(earlySend ? 'session.pendingActivation.waiting.title'
                : 'session.pendingActivation.waiting_offline.title');
            expect(currentSession().replacementContinuation).toBeFalsy();
            expect(getVisibleSessionSurfaces()).toContainEqual({ serverId: runtime.serverId, sessionId: 's1' });
            expect(closed.filter(session => storage.getState().sessionListRowsByServerId[runtime.serverId]?.[session.id])).toHaveLength(50);
            if (staleActive) {
                // The client still has the old run's active status when the replacement link arrives.
                await act(async () => { updateSession({ active: true, presence: 'online' }); });
                expect(currentSession().active).toBe(true);
            }
            const publishReplacement = (seq: number) => deliverServerSocketUpdate(socket, { id: `rebuilt-${seq}`, seq, createdAt: replacedAt,
                body: { t: 'update-machine', machineId: retired.id, active: false, devcontainerChild: null,
                    replacedByMachineId: replacementId, replacedAt, replacementReason: retired.replacementReason,
                    replacementSource: retired.replacementSource, replacementActorUserId: 'account-a' },
            });
            await act(async () => {
                linked = true;
                publishMachineActivityForTest([successor]);
                storage.getState().applyMachines([successor], false, { sourceServerId: runtime.serverId });
                if (delivery === 'reconnect') {
                    socket.connected = false;
                    for (const listener of socket.listeners('disconnect')) listener('transport close');
                    socket.connect();
                    await sync.resumeSync('socket-reconnect');
                } else {
                    publishReplacement(2);
                }
            });
            await vi.waitFor(() => expect(storage.getState().machineRecordsByServerId[runtime.serverId]?.[retired.id]?.replacedByMachineId)
                .toBe(replacementId));
            await vi.waitFor(() => expect(detailReads).toEqual(['s1']));
            await vi.waitFor(() => expect(currentSession().replacementContinuation).toEqual(continuation));
            await vi.waitFor(() => expect(queueLine(screen)?.action?.label).toBe('session.pendingActivation.actions.resume'));
            await act(async () => { publishReplacement(3); });
            await flushHookEffects();
            expect(detailReads).toEqual(['s1']);

            await pressQueueLineAction(screen, 'session.pendingActivation.actions.resume');
            await vi.waitFor(() => expect(modalMockState.current?.spies.alert.mock.calls.at(-1)?.[0]).toBe('machineAgents.spawnCliMissing'));
            expect(resumeCalls().map(call => call.targetId)).toEqual([replacementId]);
            expect(storage.getState().sessionPending.s1.messages.map(message => message.localId)).toEqual([row.localId]);
            expect(pendingWrites()).toHaveLength(1);
            expect(actionWrites()).toEqual([]);
        } finally { await screen.unmount(); }
    });

    it('shows waiting while offline and keeps the exact durable row queued', async () => {
        setMachineOnline(false);
        const screen = await renderSessionView();
        await publishDurablePendingState(durablePendingRow('waiting-row'), { requestId: 'waiting-row', requestedAt: 200, status: 'waiting' });
        expect(storage.getState().profileScope).toEqual(scope());
        expect(currentSession().pendingActivationAuthorization).toMatchObject({ requestId: 'waiting-row', status: 'waiting' });
        expect(currentSession().pendingActivationAuthorization!.requestedAt).toBeGreaterThan(currentSession().activeAt);
        expect(queueLine(screen)?.text).toBe('session.pendingActivation.waiting_offline.title');
        await pressQueueLineAction(screen, 'session.pendingActivation.actions.keepQueued');
        await vi.waitFor(() => expect(actionWrites()).toHaveLength(1));
        expect(actionWrites()[0]?.url.pathname).toContain('waiting-row');
        expect(actionWrites()[0]?.body).toMatchObject({ requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: false });
        // No computer is starting anything, so there is nothing to stop.
        expect(rpcCalls.filter(call => call.method === RPC_METHODS.STOP_SESSION)).toEqual([]);
        await screen.unmount();
    });

    it('stops the start that is already on its way when the message is kept queued', async () => {
        updateSession({ metadataLayoutVersion: 1, ownerMetadataView: readSessionOwnerMetadataView(currentSession())! });
        const home = createSessionMetadataHttpBoundary(() => ({}));
        home.replaceSession('s1', SessionCurrentProjectionRecordV1Schema.parse(createPlainSessionByIdResponseFixture(currentSession()).session));
        guestResumeHttp = { machine: ownerMachineRow('m-target'),
            request: async (input, init) => new URL(String(input)).pathname === '/v2/sessions/s1' ? home.handle(input, init) : null };
        setMachineOnline(true);
        const screen = await renderSessionView();
        await publishDurablePendingState(durablePendingRow('waiting-row'), { requestId: 'waiting-row', requestedAt: 200, status: 'waiting' });
        await pressQueueLineAction(screen, 'session.pendingActivation.actions.keepQueued');
        const stops = () => rpcCalls.filter(call => call.method === RPC_METHODS.STOP_SESSION);
        await vi.waitFor(() => expect(stops()).toHaveLength(1));
        // The request to start goes first, or the computer could start the Session again after the Stop.
        expect(actionWrites()).toHaveLength(1);
        expect(actionWrites()[0]?.body).toMatchObject({ requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: false });
        expect(stops()[0]).toMatchObject({ targetId: 'm-target', payload: { sessionId: 's1', stopIntent: 'explicit_stop' } });
        // The Session then stays stopped until its person resumes it.
        await vi.waitFor(async () => expect((await home.handle('https://home.test/v2/sessions/s1')!.json()).session.ownerMetadata.v.runtime)
            .toMatchObject({ sessionExplicitStopV1: { cause: 'explicit_stop' } }));
        expect(modalMockState.current?.spies.alert).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it.each(['warning', 'technical details', 'ready before reply'] as const)(
        'retires an unconfirmed Resume only after the Session is active (%s)', async (view) => {
        await stoppedSession();
        const reply = deferred<void>();
        loseResumeReply = reply.promise;
        const { Modal } = await import('@/modal/ModalManager');
        const visible = new Map<string, Omit<import('@/modal/types').AlertModalConfig, 'id'>>();
        let nextModalId = 0;
        const unregister = Modal.registerProvider({
            showModal: (config) => {
                const id = String(++nextModalId);
                if (config.type === 'alert') visible.set(id, config);
                return id;
            },
            hideModal: (id) => { visible.delete(id); },
            hideAllModals: () => { visible.clear(); },
            updateCustomModalProps: () => {},
        });
        const { alert, alertAsync } = modalMockState.current!.spies;
        alert.mockImplementation(Modal.alert);
        alertAsync.mockImplementation(Modal.alertAsync);
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        const publishActive = () => updateSession({ active: true, activeAt: Date.now(), presence: 'online' });
        try {
            let resume: Promise<boolean> | undefined;
            await act(async () => { resume = emitSessionResumeRequest('s1'); });
            await vi.waitFor(() => expect(resumeCalls()).toHaveLength(1));
            if (view === 'ready before reply') await act(async () => { publishActive(); });
            await act(async () => {
                reply.resolve();
                await resume;
            });
            if (view !== 'ready before reply') {
                const [id, warning] = Array.from(visible.entries())[0] ?? [];
                expect(warning?.title).toBe('session.resumeOutcomeUnknown');
                if (view === 'technical details') {
                    await act(async () => {
                        warning?.buttons?.find(button => button.text === 'approvals.technicalDetails')?.onPress?.();
                        visible.delete(id!);
                        Modal.resolveAlert(id!);
                    });
                    expect(readActionFailureDetails(Array.from(visible.values())[0]?.message))
                        .toMatchObject({ code: RPC_ERROR_CODES.OUTCOME_UNKNOWN, phase: 'session.open' });
                }
                await act(async () => { updateSession({ activeAt: 200 }); });
                expect(visible.size).toBe(1);
                await act(async () => { publishActive(); });
            }
            expect(visible.size).toBe(0);
            expect(resumeCalls()).toHaveLength(1);
        } finally {
            reply.resolve();
            await screen.unmount();
            for (const id of visible.keys()) Modal.resolveAlert(id);
            unregister();
            alert.mockReset();
            alertAsync.mockReset();
        }
    });

    it.each(['conversation-gone', 'native-state-missing', 'conversation-gone-replay-off', 'transient'] as const)(
        'offers Continue from the transcript only when Resume finds the native conversation gone (%s)', async variant => {
        storage.setState({ settings: { ...storage.getState().settings, sessionReplayEnabled: variant !== 'conversation-gone-replay-off' } });
        await stoppedSession();
        // The daemon's typed session.open refusal, as captured live on build #137 (RESUME-CONTINUE-1121 open-1.json).
        const code = variant === 'transient' ? 'SESSION_WEBHOOK_TIMEOUT'
            : variant === 'native-state-missing' ? 'AGENT_RESUME_PROVIDER_STATE_MISSING' : 'codex_continuation_unreachable';
        resumeResponse = async () => ({ type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'Agent native Session construction failed',
            errorDetail: { kind: 'launch_error', code, message: 'Agent native Session construction failed',
                ...(variant === 'transient' ? {} : { failureCause: { phase: 'client_start', failureReason: 'unclassified_provider_error',
                    providerErrorCode: code } }) } });
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await act(async () => { await emitSessionResumeRequest('s1'); });
            await vi.waitFor(() => expect(resumeCalls()).toHaveLength(1));
            await vi.waitFor(() => expect(modalMockState.current?.spies.alert).toHaveBeenCalledOnce());
            const [title, body, buttons = []] = modalMockState.current!.spies.alert.mock.calls[0]!;
            const labels = buttons.map(button => button.text);
            if (variant === 'transient') {
                expect(title).toBe('session.resumeFailed');
                expect(labels).not.toContain('session.startFailure.continueWithHistory');
                // Resume stays the next step for a failure a retry can recover.
                expect(findAgentInput(screen).props.connectionStatus?.action).toMatchObject({ label: 'session.pendingActivation.actions.resume' });
                return;
            }
            expect([title, body]).toEqual(['session.resumeFailed', 'session.resumeConversationUnavailable']);
            if (variant === 'conversation-gone-replay-off') {
                expect(labels).toEqual(['approvals.technicalDetails', 'common.ok']);
                return;
            }
            expect(labels).toEqual(['session.startFailure.continueWithHistory', 'approvals.technicalDetails', 'common.ok']);
            await act(async () => { buttons.find(button => button.text === 'approvals.technicalDetails')?.onPress?.(); });
            expect(readActionFailureDetails((modalMockState.current!.spies.alert.mock.calls.at(-1)?.[1])))
                .toMatchObject({ code, phase: 'session.open', reasonCode: code });
            await act(async () => { buttons.find(button => button.text === 'session.startFailure.continueWithHistory')?.onPress?.(); });
            await vi.waitFor(() => expect(routerPushSpy).toHaveBeenCalledWith(expect.objectContaining({
                pathname: '/new', params: expect.objectContaining({ draftId: expect.any(String) }),
            })));
            expect(resumeCalls()).toHaveLength(1);
        } finally { await screen.unmount(); }
    });

    it.each(['resource_unavailable', 'retained_reauthorization'] as const)(
        'shows the retained Resume explanation and exact Technical details for %s', async code => {
        await stoppedSession();
        const message = 'Retained managed Provider authority could not be reauthorized';
        const actionCause: import('@happier-dev/protocol/actions/actionExecutionResult').ActionFailureCauseV1 = { phase: 'plugin_services.retained_reauthorization', errorClass: 'Error',
            errorCode: code, httpStatus: null };
        resumeResponse = async () => ({ type: 'error', errorCode: 'CHILD_EXITED_BEFORE_WEBHOOK', errorMessage: message,
            errorDetail: { kind: 'launch_error', code: 'CHILD_EXITED_BEFORE_WEBHOOK', message,
                failureCause: { phase: 'client_start', failureReason: 'unknown', actionCause } } });
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await act(async () => { await emitSessionResumeRequest('s1'); });
            await vi.waitFor(() => expect(resumeCalls()).toHaveLength(1));
            const alert = modalMockState.current?.spies.alert.mock.calls.at(-1);
            expect(alert?.[1]).toBe(code === 'resource_unavailable' ? 'errors.errorWithCode' : message);
            const details = alert?.[2]?.find(button => button.text === 'approvals.technicalDetails');
            expect(details?.onPress).toBeTypeOf('function');
            await act(async () => { details?.onPress?.(); });
            expect(readActionFailureDetails(modalMockState.current?.spies.alert.mock.calls.at(-1)?.[1]))
                .toMatchObject({ code, causeCode: code, phase: actionCause.phase });
        } finally { await screen.unmount(); }
    });

    it('authors a replay continuation through New Session with source context instead of the legacy creator', async () => {
        storage.setState({ settings: { ...storage.getState().settings, sessionReplayEnabled: true,
            sessionReplayStrategy: 'recent_messages', sessionReplayRecentMessagesCount: 100, sessionReplayMaxSeedChars: 120000, sessionReplaySummaryRunnerV1: null } });
        const { codexSessionId: _vendorId, ...metadata } = currentSession().metadata!;
        // An omitted legacy field retains the previous runtime-local id; an
        // explicit empty id is canonical unavailable native-resume evidence.
        updateSession({ metadata: { ...metadata, codexSessionId: '', forkV1: {
            v: 1, parentSessionId: 'replay-parent', parentCutoffSeqInclusive: 7,
            createdAtMs: 1000, strategy: 'replay', agentHint: { agentId: 'codex' },
        }, replaySeedV1: {
            v: 1, seedText: '', sourceSessionId: 'replay-parent', sourceCutoffSeqInclusive: 7,
            createdAtMs: 1000, appliedToLocalId: 'replay-input', appliedAtMs: 2000,
        } } });
        const screen = await renderSessionView();
        let resumed: boolean | null = null;
        await act(async () => { resumed = await emitSessionResumeRequest('s1'); });
        // The New Session page says what it carries over; nothing asks before it opens.
        expect({ confirmations: modalMockState.current?.spies.confirm.mock.calls.length,
            alerts: modalMockState.current?.spies.alert.mock.calls }).toMatchObject({ confirmations: 0, alerts: [] });
        expect(routerPushSpy).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/new',
            params: expect.objectContaining({ draftId: expect.any(String) }) }));
        expect(resumeCalls()).toHaveLength(0);
        expect(modalMockState.current?.spies.alert).not.toHaveBeenCalled();
        // Opening the continuation did not resume this Session; an armed-continuation banner and its queued row stay.
        expect(resumed).toBe(false);
        await screen.unmount();
    });

    it('uses the cached owning server scope for auth, resume capabilities, installables, and resume when the route serverId is missing', async () => {
        const screen = await renderSessionView();
        await act(async () => { await emitSessionResumeRequest('s1'); });
        expect(resumeCalls()).toHaveLength(1);
        expect(resumeCalls()[0]).toMatchObject({ targetId: 'm-target', payload: { directory: '/tmp/target', resume: 'codex-session-1' } });
        expect(rpcCalls.filter(call => call.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE).length).toBeGreaterThan(0);
        expect(rpcCalls.every(call => typeof call.token === 'string')).toBe(true);
        expect(currentSession().serverId).toBe(runtime.serverId);
        await screen.unmount();
    });

    it('refuses a mounted manual resume when session.open is disabled on the owning Home', async () => {
        sessionOpenDisabled = true;
        storage.setState({ settings: { ...storage.getState().settings,
            actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'session.open': { disabledSurfaces: ['ui'] } } }),
        } });
        resumeResponse = async () => ({ type: 'success', sessionId: 's1' });
        const screen = await renderSessionView();
        try {
            await act(async () => { await emitSessionResumeRequest('s1'); });
            expect(resumeCalls()).toHaveLength(0);
            expect(currentSession().resumingAt ?? null).toBeNull();
            expect(modalMockState.current?.spies.alert).toHaveBeenCalled();
        } finally {
            await screen.unmount();
        }
    });

    it('keeps an agent Resume command behind session.open policy across the exact-Home composer event', async () => {
        const { useCurrentUiContextLocalCommands } = await import('@/components/appShell/currentUiContext/CurrentUiContextCommands');
        type Invocation = import('@/components/appShell/currentUiContext/CurrentUiContextCommands').CurrentUiContextCommandInvocation;
        type CommandPort = ReturnType<typeof useCurrentUiContextLocalCommands>;
        let port: CommandPort | undefined;
        const emit: (id: string, home: string, invocation: Invocation) => Promise<boolean> = emitSessionResumeRequest;
        function ResumeCommand() {
            port = useCurrentUiContextLocalCommands(React.useMemo(() => [{ key: 'composer-resume', title: 'Resume',
                invoke: (_input: unknown, _context: unknown, invocation: Invocation) => emit('s1', runtime.serverId, invocation),
            }], []), { unbound: 'local' });
            return null;
        }
        storage.setState({ settings: { ...storage.getState().settings,
            actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'session.open': {
                disabledSurfaces: ['agent'], approvalRequiredSurfaces: [],
            } } }),
        } });
        resumeResponse = async () => ({ type: 'success', sessionId: 's1' });
        if (!storage.getState().machines['m-target']) setMachineOnline(true);
        const screen = await renderScreen(<><ResumeCommand />{sessionViewFrame()}</>, { wrapper: runtime.Wrapper });
        await flushHookEffects();
        try {
            await act(async () => { await port!.invoke('composer-resume', undefined, {
                serverId: runtime.serverId, surface: 'agent', authority: 'account_automation', defaultSessionId: 's1',
                actionCaller: { kind: 'session', sessionId: 's1', starterDepth: 0, turnDepth: 0 },
            }); });
            expect.soft(resumeCalls()).toHaveLength(0);
            expect.soft(currentSession().resumingAt ?? null).toBeNull();
            await act(async () => { await port!.invoke('composer-resume'); });
            expect(resumeCalls()).toHaveLength(1);
        } finally { await screen.unmount(); }
    });

    it('lets a mounted manual Resume proceed under the owning Home Ask policy', async () => {
        sessionOpenAskFirst = true;
        storage.setState({ settings: { ...storage.getState().settings,
            actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'session.open': { approvalRequiredSurfaces: ['ui'] } } }),
        } });
        resumeResponse = async () => ({ type: 'success', sessionId: 's1' });
        const screen = await renderSessionView();
        try {
            await act(async () => { await emitSessionResumeRequest('s1'); });
            await vi.waitFor(() => expect(resumeCalls().at(-1)).toMatchObject({
                targetId: 'm-target', payload: { sessionId: 's1' },
            }));
            expect(queueLine(screen)?.text).toBe('session.resuming');
            expect(approvalArtifacts.list()).toEqual([]);
        } finally { await screen.unmount(); }
    });

    it('keeps ordinary public session.open navigation independent from process resume', async () => {
        const screen = await renderSessionView();
        try {
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            const executor = createDefaultActionExecutor();
            await expect(executor.execute('session.open', { sessionId: 's1', serverId: runtime.serverId }, {
                surface: 'ui', authority: 'present_user', serverId: runtime.serverId,
                expectedAccountId: 'account-a', actionCaller: { kind: 'host' },
            })).resolves.toMatchObject({ ok: true, result: { status: 'opened', sessionId: 's1', serverId: runtime.serverId } });
            expect(resumeCalls()).toHaveLength(0);
            expect(approvalArtifacts.list()).toHaveLength(0);
        } finally {
            await screen.unmount();
        }
    });

    it.each([
        { producer: 'launch detail', spawnErrorCode: 'SPAWN_VALIDATION_FAILED' },
        { producer: 'signed child exit', spawnErrorCode: 'CHILD_EXITED_BEFORE_WEBHOOK' },
    ] as const)('continues the exact waiting input from history after a $producer reports a missing conversation', async ({ spawnErrorCode }) => {
        const { listNewSessionDraftProjections, purgeSessionDraftPresentation } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        for (const { draftId } of listNewSessionDraftProjections(scope())) {
            await purgeSessionDraftPresentation({ scope: scope(), address: { kind: 'newSession', draftId } });
        }
        await stoppedSession();
        showQueueTranscript = true;
        const machineId = 'rebuilt-machine';
        storage.getState().applyMachines([createMachineFixture({ id: machineId, active: true, activeAt: Date.now() })],
            true, { sourceServerId: runtime.serverId });
        storage.setState({ settings: { ...storage.getState().settings, sessionReplayEnabled: true } });
        const draft = 'Keep the waiting input';
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            const row = await sendPendingInput(screen, draft);
            await publishFailedStoppedInput(row, { reason: 'spawn-rejected', spawnErrorCode,
                runtimeReason: 'AGENT_RESUME_PROVIDER_STATE_MISSING' });
            expect(screen.getTextContent()).toContain('workflows.problem.conversationUnavailable');
            expect(screen.getTextContent()).toContain('session.startFailure.continueWithHistory');
            guestResumeHttp = { machine: ownerMachineRow('m-target'), request: async input => {
                if (new URL(String(input)).pathname !== '/v2/sessions/s1') return null;
                const { session } = createPlainSessionByIdResponseFixture(currentSession());
                return Response.json({ session: { ...session, replacementContinuation: { status: 'resume',
                    predecessorMachineId: 'm-target', machineId, installationId: 'rebuilt-installation' } } });
            } };
            await screen.pressByTestIdAsync(`pendingMessages.recovery:${row.id}`);
            await vi.waitFor(() => expect(routerPushSpy).toHaveBeenCalledWith(expect.objectContaining({
                pathname: '/new', params: expect.objectContaining({ draftId: expect.any(String) }),
            })));
            const { draftId } = routerPushSpy.mock.calls.at(-1)![0].params;
            const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
            expect(readNewSessionDraftFromRepository({ scope: scope(), draftId })).toMatchObject({
                selectedMachineId: machineId, input: draft,
                continuedSession: { sourceContext: { sourceSessionId: 's1', continuation: true, forkPoint: { type: 'latest' } } },
            });
            expect(pendingWrites()).toHaveLength(1);
            expect(resumeCalls()).toEqual([]);
        } finally { await screen.unmount(); }
    });

    it('leads to Agent setup from the failed Home start and resumes with the same input', async () => {
        await stoppedSession();
        showQueueTranscript = true;
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            const row = await sendPendingInput(screen, 'Keep this input while I restore the Agent');
            await publishFailedStoppedInput(row, { reason: 'spawn-rejected', spawnErrorCode: SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING });
            expect(screen.getTextContent()).toContain('session.collaboration.readiness.cause.agentNotInstalled');
            expect(screen.getTextContent()).toContain('machineAgents.setUp');
            await screen.pressByTestIdAsync(`pendingMessages.recovery:${row.id}`);
            const { machinePageHref } = await import('@/components/machines/page/machinePageHref');
            expect(routerPushSpy).toHaveBeenCalledWith(machinePageHref({ door: 'rail', page: 'agents',
                target: { machineId: 'm-target', serverId: runtime.serverId }, agentId: 'codex' }));
            resumeResponse = async () => ({ type: 'success', sessionId: 's1' });
            await act(async () => { await emitSessionResumeRequest('s1'); });
            await vi.waitFor(() => expect(resumeCalls()).toMatchObject([{ targetId: 'm-target', payload: { sessionId: 's1' } }]));
            expect(storage.getState().sessionPending.s1.messages).toMatchObject([{ localId: row.localId, text: row.text }]);
            expect(pendingWrites()).toHaveLength(1);
            expect(modalMockState.current?.spies.alert).not.toHaveBeenCalled();
        } finally { await screen.unmount(); }
    });

    it.each(['install then resume', 'close setup then resume', 'take out and send again', 'daemon unavailable'] as const)(
        'keeps one first Send at Home when the replacement cannot start (%s)', async recovery => {
        await stoppedSession();
        showQueueTranscript = true;
        const text = 'Keep this input while I restore the Agent';
        const { createSessionPendingHttpBoundary } = await import('@/dev/testkit/harness/sessionPendingHttpBoundary');
        const { sync } = await import('@/sync/sync');
        const homePending = createSessionPendingHttpBoundary('s1');
        const admittedIds: string[] = [];
        const delivered: Array<{ localId: string; content: unknown }> = [];
        const readPending = () => [...homePending.enqueued.values()].map((message, position) => ({
            ...message, messageRole: 'user', authorAccountId: 'account-a',
            status: 'queued', deliveryStatus: { status: 'queued' }, position, createdAt: 200, updatedAt: 200,
        }));
        const continuation = { status: 'resume' as const, predecessorMachineId: 'm-target',
            machineId: 'rebuilt-machine', installationId: 'rebuilt-installation' };
        const replacementSendHome = await createExternalActionAccountHttpBoundary({
            serverUrl: homeOrigin, serverIdentityId: runtime.serverIdentityId, accountId: 'account-a',
            machineId: continuation.machineId, installationId: continuation.installationId, tokenEpoch: 0,
            actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
            execute: (authoredInput, { target, requestId }) => {
                const input = SessionSendMessageInputSchema.parse(authoredInput);
                if (!('message' in input) || !requestId) throw new Error('Expected the retried Send');
                const localId = input.localId ?? requestId;
                homeSends.push({ input, localId, machineId: target.machineId });
                return { status: 'accepted', localId };
            },
        });
        const successor = { ...replacementSendHome.machine, active: true, activeAt: Date.now() };
        const machine = createMachineFixture({ id: successor.id, storageMode: 'plain',
            installationId: continuation.installationId, active: true, activeAt: successor.activeAt });
        const predecessor = { ...ownerMachineRow(continuation.predecessorMachineId),
            active: false, activeAt: 0, replacedByMachineId: machine.id };
        setMachineOnline(false, { replacedByMachineId: machine.id });
        await publishMachineInventoryForTest(scope(), [storage.getState().machines[predecessor.id]!, machine]);
        guestResumeHttp = { machine: predecessor, request: async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v1/machines') return Response.json([predecessor, successor]);
            if (url.pathname === '/v1/machines/read-batch' && init?.method === 'POST') {
                return createMachineReadBatchResponseFixture(init.body,
                    id => id === machine.id ? successor : id === predecessor.id ? predecessor : null);
            }
            if (url.pathname === `/v1/machines/${machine.id}`) return Response.json({ machine: successor });
            if (url.pathname === '/v2/sessions/s1/pending' && init?.method !== 'POST') {
                return Response.json({ pending: readPending() });
            }
            if (url.pathname !== '/v2/sessions/s1') {
                const pending = homePending.handle(url, init);
                if (pending) {
                    const { pending: admitted } = await pending.clone().json();
                    admittedIds.push(admitted.localId);
                    return pending;
                }
                const withdrawal = /^\/v2\/sessions\/s1\/pending\/([^/]+)\/withdraw$/.exec(url.pathname);
                if (withdrawal && init?.method === 'POST') {
                    const removed = homePending.enqueued.delete(decodeURIComponent(withdrawal[1]!));
                    return Response.json({ ok: true, outcome: removed ? 'removed' : 'delivery_unknown' });
                }
                return replacementSendHome.handle(url, init);
            }
            const { session } = createPlainSessionByIdResponseFixture(currentSession());
            return Response.json({ session: session.active ? session : { ...session, replacementContinuation: continuation } });
        } };
        replacementAgentInstalled = false;
        projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {}, agentsById: {
            codex: { id: 'codex', title: 'Codex', identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
                catalogAgentId: 'codex', isBuiltIn: true,
                capabilities: { sessions: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true } },
            },
        } });
        function requireMetadata(session: Session) {
            if (!session.metadata) throw new Error('Expected metadata on the Session fixture');
            return session.metadata;
        }
        updateSession({ metadata: { ...requireMetadata(currentSession()), agent: 'codex' } });
        resumeResponse = async () => {
            if (recovery === 'daemon unavailable') return {
                type: 'error', errorCode: 'DAEMON_RPC_UNAVAILABLE', errorMessage: 'Daemon RPC is not available',
                errorDetail: {
                    kind: 'launch_error', code: 'DAEMON_RPC_UNAVAILABLE', message: 'Daemon RPC is not available',
                    failureCause: { phase: 'client_start', failureReason: 'unknown', actionCause: {
                        phase: 'rpc.session_runner', errorClass: 'RpcError', errorCode: 'session_runner_unavailable', httpStatus: null,
                    } },
                },
            };
            if (!replacementAgentInstalled) return {
                type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING, errorMessage: 'Agent executable is missing',
            };
            // The replacement daemon is the process boundary. A ready runner consumes
            // exactly the input admitted through the Home double, never a fixture row.
            for (const { localId, content } of readPending()) {
                delivered.push({ localId, content });
                homePending.enqueued.delete(localId);
            }
            const current = currentSession();
            updateSession({ active: true, presence: 'online',
                ownerMetadataView: { ...readSessionOwnerMetadataView(current)!, machineId: machine.id },
                metadata: { ...requireMetadata(current), machineId: machine.id } });
            return { type: 'success', sessionId: 's1' };
        };
        const screen = await renderSessionView();
        try {
            const reloadPending = async () => {
                await act(async () => { await sync.fetchPendingMessages('s1', scope(), undefined, { invalidateSnapshot: true }); });
            };
            await changeText(screen, text);
            await send(screen);
            await waitForSubmittedDraft(screen);
            expect(resumeCalls().map(call => call.targetId)).toEqual([machine.id]);
            expect(homeSends).toHaveLength(0);
            const [original] = readPending();
            expect(original).toMatchObject({ content: { t: 'plain', v: { content: { text } } } });
            const localId = original!.localId;
            expect(resumeCalls()[0]?.payload).toMatchObject({
                executionAuthorization: { provenance: 'user_request', requestId: localId },
            });
            expect(readPending()).toHaveLength(1);
            expect(delivered).toEqual([]);
            expect(readComposerText(findAgentInput(screen))).toBe('');
            await reloadPending();
            expect(storage.getState().sessionPending.s1.messages).toMatchObject([{ localId, text, source: 'server_pending' }]);
            const rowId = storage.getState().sessionPending.s1.messages[0]!.id;
            const rowTestId = `pendingMessages.row:${rowId}`;
            await vi.waitFor(() => expect(screen.findByTestId(rowTestId)).toBeTruthy());
            expect(screen.findAllByTestId(rowTestId)).toHaveLength(1);
            const alerts = modalMockState.current!.spies.alert;
            const alert = alerts.mock.calls.at(-1);
            if (recovery === 'daemon unavailable') {
                expect(alerts).toHaveBeenCalledOnce();
                expect(alert?.[1]).toBeTruthy();
                const details = alert?.[2]?.find(button => button.text === 'approvals.technicalDetails');
                expect(details?.onPress).toBeTypeOf('function');
                await act(async () => { details?.onPress?.(); });
                expect(readActionFailureDetails(alerts.mock.calls.at(-1)?.[1])).toMatchObject({
                    code: 'DAEMON_RPC_UNAVAILABLE', phase: 'rpc.session_runner',
                    errorClass: 'RpcError', causeCode: 'session_runner_unavailable',
                });
                expect(admittedIds).toEqual([localId]);
                expect(readPending().map(row => row.localId)).toEqual([localId]);
                expect(resumeCalls()).toHaveLength(1);
                return;
            }
            expect(alert?.[0]).toBe('machineAgents.spawnCliMissing');
            const setup = alert?.[2]?.find(button => button.text === 'machineAgents.setUp');
            expect(setup?.onPress).toBeTypeOf('function');
            await act(async () => { setup?.onPress?.(); });
            await vi.waitFor(() => expect(modalMockState.current?.spies.show).toHaveBeenLastCalledWith(expect.objectContaining({
                chrome: expect.objectContaining({ testID: 'agent-setup-sheet' }),
                props: { target: expect.objectContaining({
                    serverId: runtime.serverId,
                    machineId: machine.id,
                    agent: expect.objectContaining({ agentId: 'codex', installed: false }),
                }) },
            })));
            if (recovery === 'close setup then resume') {
                const config = modalMockState.current?.spies.show.mock.calls.at(-1)?.[0];
                if (!config) throw new Error('Expected the Agent setup sheet');
                const onClose = vi.fn();
                const sheet = await renderScreen(<config.component {...config.props} onClose={onClose} />, { wrapper: runtime.Wrapper });
                try {
                    await sheet.pressByTestIdAsync('agent-setup-sheet.close');
                    expect(onClose).toHaveBeenCalledOnce();
                } finally { await sheet.unmount(); }
                expect(readPending().map(row => row.localId)).toEqual([localId]);
                expect(delivered).toEqual([]);
            }
            replacementAgentInstalled = true;
            await flushHookEffects();
            expect(delivered).toEqual([]);
            if (recovery === 'take out and send again') {
                const messageTestId = `pendingMessages.message:${rowId}`;
                // Carry the displayed text across the clipboard/paste boundary in the renderer.
                const copied = screen.findByTestId(messageTestId)?.props.accessibilityLabel;
                expect(copied).toBe(text);
                await screen.pressByTestIdAsync(messageTestId);
                const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
                const rowMenu = screen.findAllByType(DropdownMenu).find(node =>
                    node.props.items.some((item: { testID?: string }) => item.testID === `pendingMessages.menu.copy:${rowId}`));
                expect(rowMenu?.props.items ?? []).toContainEqual(expect.objectContaining({ id: 'remove' }));
                await act(async () => { await rowMenu!.props.onSelect('remove'); });
                await vi.waitFor(() => expect(readPending()).toEqual([]));
                await reloadPending();
                expect(storage.getState().sessionPending.s1.messages).toEqual([]);
                await changeText(screen, copied);
                await send(screen);
                await waitForSubmittedDraft(screen);
            } else {
                await pressQueueLineAction(screen, 'session.pendingActivation.actions.resume');
            }
            await vi.waitFor(() => expect(delivered).toMatchObject([{
                ...(recovery !== 'take out and send again' ? { localId } : {}),
                content: { t: 'plain', v: { content: { text } } },
            }]));
            expect(resumeCalls().map(call => call.targetId)).toEqual([machine.id, machine.id]);
            expect(admittedIds).toEqual(recovery === 'take out and send again'
                ? [localId, delivered[0]!.localId] : [localId]);
            if (recovery === 'take out and send again') {
                expect(delivered[0]!.localId).not.toBe(localId);
                expect(resumeCalls()[1]?.payload).toMatchObject({
                    executionAuthorization: { provenance: 'user_request', requestId: delivered[0]!.localId },
                });
            }
            await reloadPending();
            expect(readPending()).toEqual([]);
            expect(storage.getState().sessionPending.s1.messages).toEqual([]);
            expect(homeSends).toEqual([]);
            expect(readComposerText(findAgentInput(screen))).toBe('');
        } finally { await screen.unmount(); }
    });

    it('puts the withdrawn model share and its recovery on the retained Home input', async () => {
        await stoppedSession();
        showQueueTranscript = true;
        const { teamCredentialRefusalCodeV1 } = await import('@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1');
        const { PendingActivationRuntimeFailureReasonV1Schema } = await import('@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1');
        const screen = await renderSessionView();
        try {
            const row = await sendPendingInput(screen, 'Keep this input after the share ends');
            const runtimeReason = PendingActivationRuntimeFailureReasonV1Schema.parse(teamCredentialRefusalCodeV1('access_removed'));
            await publishFailedStoppedInput(row, { reason: 'spawn-rejected', spawnErrorCode: 'SPAWN_VALIDATION_FAILED', runtimeReason },
                { v: 1, scope: 'primary_session', source: 'agent_session_error', status: 'failed', code: runtimeReason, occurredAt: Date.now() });
            expect(screen.getTextContent()).toContain('session.startFailure.teamCredentialBinding.access_removed');
            expect(screen.getTextContent()).toContain('session.providerBinding.chooseModelAction');
            const pickerBefore = findAgentInput(screen).props.openModelPickerRequestKey;
            await screen.pressByTestIdAsync(`pendingMessages.recovery:${row.id}`);
            expect(findAgentInput(screen).props.openModelPickerRequestKey).not.toBe(pickerBefore);
            expect(resumeCalls()).toEqual([]);
        } finally { await screen.unmount(); }
    });

    it.each(([
        { reason: 'no_eligible_member', code: 'SPAWN_VALIDATION_FAILED',
            cause: 'connectedServices.diagnostics.title.no_eligible_group_member',
            detail: 'connectedServices.diagnostics.body.no_eligible_group_member' },
        { reason: 'SOURCE_RUNTIME_RELOAD_REQUIRED', code: 'SPAWN_FAILED',
            cause: 'session.startFailure.cause.SOURCE_RUNTIME_RELOAD_REQUIRED',
            detail: 'workflows.recovery.reloadSourceRuntime' },
    ] as const).flatMap(refusal => [false, true].map(stopped => ({ ...refusal, stopped }))))(
        'shows $reason recovery below the same Home input (explicit Stop: $stopped)', async ({ reason, code, cause, detail, stopped }) => {
        if (stopped) await stoppedSession();
        showQueueTranscript = true;
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        const draft = 'Keep this input for recovery';
        try {
            const row = await sendPendingInput(screen, draft);
            await publishFailedStoppedInput(row, { reason: 'spawn-rejected', spawnErrorCode: code, runtimeReason: reason });
            const rendered = screen.getTextContent();
            expect(rendered).toContain(cause);
            expect(screen.findHostByTestId('pendingMessages.failureDetail')?.props.accessibilityLabel).toBe(`${cause}. ${detail}`);
            expect(rendered.replace(cause, '')).not.toContain('SOURCE_RUNTIME_RELOAD_REQUIRED');
            expect(rendered).not.toContain('Private launch diagnostic');
            expect(rendered).not.toContain('private-profile');
            expect(readComposerText(findAgentInput(screen))).toBe('');
            expect(storage.getState().sessionPending.s1.messages).toMatchObject([{ localId: row.localId, text: draft }]);
            expect(modalMockState.current?.spies.alert).not.toHaveBeenCalled();
            if (reason === 'no_eligible_member') {
                await screen.pressByTestIdAsync(`pendingMessages.recovery:${row.id}`);
                expect(routerPushSpy).toHaveBeenCalledWith('/(app)/settings/connected-services');
            }
        } finally { await screen.unmount(); }
    });

    it('asks before recreating the private directory of a stopped Session with retained input', async () => {
        await stoppedSession();
        const draft = 'Keep this input until I can resume';
        updateSession({ metadata: { ...currentSession().metadata!, sessionDirectoryV1: { v: 1, kind: 'managed' } } });
        const screen = await renderSessionView();
        try {
            const row = await sendPendingInput(screen, draft);
            await publishFailedStoppedInput(row, { reason: 'session-directory-missing',
                spawnErrorCode: 'SESSION_DIRECTORY_MISSING', runtimeReason: 'workspace_managed_missing' });
            await vi.waitFor(() => expect(screen.findByTestId('session-directory-missing')).toBeTruthy());
            expect(resumeCalls()).toEqual([]);
            resumeResponse = async () => ({ type: 'success', sessionId: 's1' });
            await screen.pressByTestIdAsync('session-directory-missing-continue');
            await vi.waitFor(() => expect(resumeCalls()).toMatchObject([{ payload: { approvedNewDirectoryCreation: true } }]));
            expect(pendingWrites()).toHaveLength(1);
        } finally { await screen.unmount(); }
    });

    it('keeps the queued message accepted while exposing missing-folder recovery after an automatic wake', async () => {
        updateSession({ metadata: { ...currentSession().metadata!, sessionDirectoryV1: { v: 1, kind: 'managed' } } });
        const screen = await renderSessionView();
        try {
            await changeText(screen, 'keep this prompt');
            await send(screen);
            const localId = await expectRestingPendingSend('keep this prompt');
            const row = { ...durablePendingRow(localId, 'enqueue'), pendingDeliveryStatus: 'blocked' as const,
                pendingDeliveryBlockedReason: 'session_input_target_unavailable' as const };
            await publishDurablePendingState(row, {
                requestId: localId, requestedAt: row.createdAt, status: 'failed', failureCode: 'runtime_start_failed',
            }, { reason: 'session-directory-missing', spawnErrorCode: 'SESSION_DIRECTORY_MISSING' });
            await vi.waitFor(() => expect(screen.findByTestId('session-directory-missing')).toBeTruthy());
            expect(readComposerText(findAgentInput(screen))).toBe('');
            expect(modalMockState.current?.spies.alert).not.toHaveBeenCalled();
            expect(actionWrites()).toHaveLength(0);
            await screen.pressByTestIdAsync('session-directory-missing-details');
            const details = modalMockState.current?.spies.alert.mock.calls.at(-1);
            expect(details?.[0]).toBe('approvals.technicalDetails');
            expect(readActionFailureDetails((details?.[1]))).toMatchObject({ code: 'SESSION_DIRECTORY_MISSING', phase: 'session.open' });
            expect(resumeCalls()).toEqual([]);
        } finally { await screen.unmount(); }
    });

    it.each([
        { folder: 'private', marker: { v: 1, kind: 'managed' } as const, expected: 'sessionDirectoryRecovery.title(machine=Worker Mac)' },
        { folder: 'chosen', marker: undefined, expected: 'sessionDirectoryRecovery.chosenTitle(folder=walk4,machine=Worker Mac)' },
    ])('names the $folder folder and target Machine before asking for recreation consent', async ({ marker, expected }) => {
        updateSession({ metadata: { ...currentSession().metadata!, path: '/root/walk4', host: 'Controller Mac', sessionDirectoryV1: marker } });
        storage.getState().applyMachines([createMachineFixture({ id: 'm-target', storageMode: 'plain', active: true, activeAt: Date.now(),
            metadata: { ...createMachineFixture().metadata!, displayName: 'Worker Mac', host: 'worker.local' },
        })], true, { sourceServerId: runtime.serverId });
        resumeResponse = async () => resumeCalls().length === 1
            ? { type: 'error', errorCode: 'SESSION_DIRECTORY_MISSING', errorMessage: 'Session folder is missing' }
            : { type: 'success', sessionId: 's1' };
        const screen = await renderSessionView();
        await act(async () => { await emitSessionResumeRequest('s1'); });
        expect(resumeCalls()).toHaveLength(1);
        expect(resumeCalls()[0]?.payload).not.toMatchObject({ approvedNewDirectoryCreation: true });
        expect(screen.findByTestId('session-directory-missing')).toBeTruthy();
        expect(screen.tree.findAll(node => typeof node.type === 'string'
            && node.props.children === expected)).not.toHaveLength(0);
        expect(modalMockState.current?.spies.alert).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('session-directory-missing-continue');
        await vi.waitFor(() => expect({ resumes: resumeCalls().length, alerts: modalMockState.current?.spies.alert.mock.calls })
            .toMatchObject({ resumes: 2, alerts: [] }));
        expect(resumeCalls()[1]?.payload).toMatchObject({ approvedNewDirectoryCreation: true });
        await screen.unmount();
    });

    it('keeps a live Edit recipient sending without a Machine grant or requester recovery', async () => {
        updateSession({ active: true, activeAt: Date.now(), presence: 'online', access: createSessionAccessFixture('edit'),
            accessLevel: 'edit', owner: 'alice' });
        const screen = await renderSessionView();
        try {
            await act(async () => { storage.setState({ machineListByServerId: { [runtime.serverId]: [] },
                machineListStatusByServerId: { [runtime.serverId]: 'idle' } }); });
            expect(screen.findByTestId('session-requester-access-removed')).toBeNull();
            expect(findAgentInput(screen)).toBeDefined();
            await changeText(screen, 'Message to the shared live Session');
            await send(screen);
            await waitForSubmittedDraft(screen);
            expect(modalMockState.current?.spies.alert.mock.calls).toEqual([]);
            expect(pendingWrites()).toHaveLength(1);
            expect(pendingWrites()[0]?.body.resumeWhenAvailable).toBeUndefined();
            expect(readComposerText(findAgentInput(screen))).toBe('');
            expect(resumeCalls()).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it.each([
        { policy: 'online_only', asks: true }, { policy: 'when_available', asks: true }, { policy: 'manual', asks: false },
    ] as const)('lets an Edit recipient write to a stopped Session, and asks its computer for a start ($policy: $asks)', async ({ policy, asks }) => {
        storage.setState({ settings: { ...storage.getState().settings, sessionInactiveResumePolicy: policy } });
        updateSession({ access: createSessionAccessFixture('edit'), accessLevel: 'edit', owner: 'alice', ownerMetadataView: null });
        const screen = await renderSessionView();
        try {
            await act(async () => { storage.setState({ machineListByServerId: { [runtime.serverId]: [] },
                machineListStatusByServerId: { [runtime.serverId]: 'idle' } }); });
            expect(readSessionOwnerMetadataView(currentSession())).toBeNull();
            await changeText(screen, 'Message to the shared stopped Session');
            await send(screen);
            await waitForSubmittedDraft(screen);
            expect(modalMockState.current?.spies.alert.mock.calls).toEqual([]);
            expect(pendingWrites()).toHaveLength(1);
            // The Home and the computer decide whether it may start; only the owner's own App starts one directly.
            expect(pendingWrites()[0]?.body.resumeWhenAvailable).toBe(asks);
            expect(resumeCalls()).toHaveLength(0);
            expect(readComposerText(findAgentInput(screen))).toBe('');
        } finally { await screen.unmount(); }
    });

    it('tells a guest whom a message to a closed shared Session waits for, and offers no Resume', async () => {
        updateSession({ access: createSessionAccessFixture('edit'), accessLevel: 'edit', ownerAccountId: 'alice', ownerMetadataView: null });
        await act(async () => { storage.getState().applyUsers({ alice: { id: 'alice', firstName: 'Alice', lastName: 'Martin', name: 'Alice Martin',
            username: 'alice', avatar: null, bio: null, badges: [], status: 'none' } as never }); });
        const screen = await renderSessionView();
        try {
            expect(findAgentInput(screen).props.connectionStatus?.action).toBeUndefined();
            await publishDurablePendingState(durablePendingRow('queued-row', 'enqueue'));
            expect(queueLine(screen)?.text).toBe('session.pendingActivation.waiting_for_owner.title');
            expect(queueLine(screen)?.action).toBeUndefined();
        } finally { await screen.unmount(); }
    });

    describe('what a message to a colleague’s Session will do', () => {
        const peerWakeReads: string[] = [];
        /** The Home answers the one exact question; every other read of a Session goes on as before. */
        function answerPeerWake(answers: () => unknown, row: Readonly<Record<string, unknown>> = {}) {
            peerWakeReads.length = 0;
            guestResumeHttp = { machine: ownerMachineRow('m-target'), request: async (input) => {
                const url = new URL(String(input));
                if (url.searchParams.get('peerWake') !== '1') return null;
                const id = url.pathname.split('/').at(-1)!;
                peerWakeReads.push(id);
                const peerWake = answers();
                const { session } = createPlainSessionByIdResponseFixture({ ...currentSession(), encryptionMode: 'plain', id });
                return Response.json({ session: { ...session, ...row, ownerAccountId: 'alice', ...(peerWake ? { peerWake } : {}) } });
            } };
        }
        const shared = { access: createSessionAccessFixture('edit'), accessLevel: 'edit', ownerAccountId: 'alice', ownerMetadataView: null } as const;
        async function knowAlice() {
            await act(async () => { storage.getState().applyUsers({ alice: { id: 'alice', firstName: 'Alice', lastName: 'Martin', name: 'Alice Martin',
                username: 'alice', avatar: null, bio: null, badges: [], status: 'none' } as never }); });
        }
        const line = 'session.pendingActivation.beforeSend';

        it.each([
            { name: 'wakes', wake: { kind: 'wakes_on_send' }, text: `${line}.wakes` },
            { name: 'wakes, and the Team pays', wake: { kind: 'wakes_on_send', payer: 'team_connection' }, text: `${line}.wakes · ${line}.paidByTeam` },
            { name: 'waits for its owner', wake: { kind: 'held_by_person' }, text: `${line}.held(owner=Alice Martin)` },
        ])('says in a stopped shared Session that sending $name', async ({ wake, text }) => {
            updateSession(shared);
            await knowAlice();
            answerPeerWake(() => wake);
            const screen = await renderSessionView();
            try {
                await vi.waitFor(() => expect(queueLine(screen)?.text).toBe(text));
                expect(queueLine(screen)?.wrapText).toBe(true);
                expect(queueLine(screen)?.action).toBeUndefined();
                await changeText(screen, 'Typing asks');
                await changeText(screen, 'Typing asks nothing');
                expect(peerWakeReads).toEqual(['s1']);
            } finally { await screen.unmount(); }
        });

        it.each([
            { name: 'a plain Account', encryptionMode: 'plain', online: true, text: `${line}.wakesUnlessStopped` },
            { name: 'an encrypted Account', encryptionMode: 'e2ee', online: true, text: `${line}.wakesUnlessStopped` },
            { name: 'an encrypted Account', encryptionMode: 'e2ee', online: false, text: `${line}.waitsForOwner(owner=Alice Martin)` },
            { name: 'an encrypted Account', encryptionMode: 'e2ee', online: null, text: `${line}.wakesIfComputerOn` },
            { name: 'an encrypted Account', encryptionMode: 'e2ee', online: 'asleep, woken by a message', text: `${line}.wakesUnlessStopped` },
        ] as const)('says the rule where the Home of $name can’t tell why the Session stopped (computer online: $online)', async ({ encryptionMode, online, text }) => {
            updateSession({ ...shared, encryptionMode });
            await knowAlice();
            answerPeerWake(() => null, { encryptionMode, ...(online === null ? {}
                : { computerMachineBinding: { homeId: runtime.serverId, machineId: 'm-target' } }) });
            setMachineOnline(online === true, typeof online !== 'string' ? {}
                : { managedInputRuntime: { nativeReady: false, wakeState: null, state: 'asleep', asleepWake: 'onSend' } });
            const screen = await renderSessionView();
            try {
                await vi.waitFor(() => expect(queueLine(screen)?.text).toBe(text));
                expect(peerWakeReads).toEqual(['s1']);
                await act(async () => { updateSession({ active: true, activeAt: Date.now(), presence: 'online' }); });
                await vi.waitFor(() => expect(peerWakeReads).toHaveLength(2));
                expect(queueLine(screen)?.text ?? '').not.toMatch(/wakes|waits|held/);
            } finally { await screen.unmount(); }
        });

        it.each([
            { name: 'its owner', patch: { access: createSessionAccessFixture('owner') } },
            { name: 'somebody who may only read it', patch: { ...shared, access: createSessionAccessFixture('view'), accessLevel: 'view' } },
        ] as const)('asks and says nothing for $name', async ({ patch }) => {
            updateSession(patch as Partial<Session>);
            answerPeerWake(() => ({ kind: 'wakes_on_send' }));
            const screen = await renderSessionView();
            try {
                await flushHookEffects();
                expect(peerWakeReads).toEqual([]);
                expect(screen.tree.findAllByType('AgentInput' as any).map(input => input.props.connectionStatus?.text ?? '').join()).not.toContain(line);
            } finally { await screen.unmount(); }
        });

        it('turns to the running Session’s own status once the message woke it, and keeps who pays', async () => {
            updateSession(shared);
            answerPeerWake(() => ({ kind: currentSession().active ? 'running' : 'wakes_on_send', payer: 'team_connection' }));
            const screen = await renderSessionView();
            try {
                await vi.waitFor(() => expect(queueLine(screen)?.text).toBe(`${line}.wakes · ${line}.paidByTeam`));
                await act(async () => { updateSession({ active: true, activeAt: Date.now(), presence: 'online' }); });
                await vi.waitFor(() => expect(peerWakeReads).toEqual(['s1', 's1']));
                await vi.waitFor(() => expect(queueLine(screen)?.text).toMatch(new RegExp(`^(?!.*wakes).+ · ${line}.paidByTeam$`)));
                await act(async () => { updateSession({ metadataVersion: currentSession().metadataVersion + 1 }); });
                await flushHookEffects();
                expect(peerWakeReads).toHaveLength(2);
            } finally { await screen.unmount(); }
        });

        it.each<Readonly<{
            wake: SessionPeerWakeV1 | null;
            text: string | null;
            active?: boolean;
            accessLevel?: 'view';
        }>>([
            { wake: { kind: 'running', payer: 'team_connection' }, text: `Auth fix · ${line}.running · ${line}.paidByTeam` },
            { wake: { kind: 'wakes_on_send' }, text: `Auth fix · ${line}.wakes` },
            { wake: { kind: 'held_by_person' }, text: `Auth fix · ${line}.held(owner=Alice Martin)` },
            { wake: null, text: `Auth fix · ${line}.wakesIfComputerOn` },
            { wake: null, active: true, text: `Auth fix · ${line}.running` },
            { wake: null, accessLevel: 'view', text: null },
        ])('says it beside a Session chosen with @, and only then ($text)', async ({ wake, text, active, accessLevel }) => {
            await knowAlice();
            updateSession({ access: createSessionAccessFixture('owner') });
            answerPeerWake(() => wake);
            // The Home answers for a colleague's Session, which isn't loaded here.
            const own = guestResumeHttp!;
            guestResumeHttp = { ...own, request: async (input, init) => {
                const before = currentSession();
                const response = await own.request(input, init);
                if (!response) return response;
                const { session } = createPlainSessionByIdResponseFixture({ ...before, ...shared, id: 's-peer',
                    ...(accessLevel ? { access: createSessionAccessFixture(accessLevel), accessLevel } : {}), active: active === true || wake?.kind === 'running' } as Session);
                return Response.json({ session: { ...session, ownerAccountId: 'alice', ...(wake ? { peerWake: wake } : {}) } });
            } };
            const ref = buildMentionRefForKindV1(MENTION_KIND_V1.session, 's-peer');
            const tokenText = formatInlineReferenceTokenV1({ label: 'Auth fix', ref });
            const screen = await renderSessionView();
            const card = () => (findAgentInput(screen).props.statusCard as React.ReactElement | undefined);
            try {
                await changeText(screen, 'No Session chosen');
                expect(peerWakeReads).toEqual([]);
                expect(card()).toBeUndefined();
                await act(async () => {
                    findAgentInput(screen).props.onChangeText(`${tokenText} please look`);
                    writeSessionDraftValue(scope(), 's1', 'structuredInput.mentions', [{ kind: MENTION_KIND_V1.session, ref, tokenText,
                        label: 'Auth fix', start: 0, end: tokenText.length }]);
                });
                await vi.waitFor(() => expect(peerWakeReads).toEqual(['s-peer']));
                await flushHookEffects();
                if (text === null) return expect(card()).toBeUndefined();
                await vi.waitFor(() => expect(card()).toBeDefined());
                const shown = await renderScreen(card()!);
                expect(shown.getTextContent()).toBe(text);
                await shown.unmount();
            } finally { await screen.unmount(); }
        });
    });

    it.each([
        { name: 'a guest who can’t see the computer', own: false, title: 'queued', detail: 'waiting' },
        { name: 'the owner, whose Session runs on somebody else’s computer', own: true, title: 'waiting_offline', detail: 'waiting_offline' },
    ] as const)('never says "Starting" to $name while that computer is off', async ({ own, title, detail }) => {
        updateSession(own ? { access: createSessionAccessFixture('owner') }
            : { access: createSessionAccessFixture('edit'), accessLevel: 'edit', ownerAccountId: 'alice', ownerMetadataView: null });
        await act(async () => { storage.getState().applyMachines(own ? [createMachineFixture({ id: 'm-target', storageMode: 'plain', active: false,
            activeAt: 1, access: { custodian: { accountId: 'alice', displayName: 'Alice Martin' }, role: 'use', resourceMode: 'plain',
                accessState: 'ready', sessionStart: 'scoped' } as never })] : [], true, { sourceServerId: runtime.serverId }); });
        const screen = await renderSessionView();
        try {
            await publishDurablePendingState(durablePendingRow('queued-row', 'enqueue'),
                { requestId: 'queued-row', requestedAt: 300, status: 'waiting' });
            expect(queueLine(screen)).toMatchObject({ text: `session.pendingActivation.${title}.title`,
                detail: `session.pendingActivation.${detail}.body` });
        } finally { await screen.unmount(); }
    });

    it('keeps Resume for a person’s own stopped Session on somebody else’s computer', async () => {
        updateSession({ access: createSessionAccessFixture('owner') });
        await act(async () => { storage.getState().applyMachines([createMachineFixture({ id: 'm-target', storageMode: 'plain', active: true,
            activeAt: Date.now(), access: { custodian: { accountId: 'alice', displayName: 'Alice Martin' }, role: 'use', resourceMode: 'plain',
                accessState: 'ready', sessionStart: 'scoped' } as never })], true,
            { sourceServerId: runtime.serverId }); });
        const screen = await renderSessionView();
        try {
            await publishDurablePendingState(durablePendingRow('queued-row', 'enqueue'));
            expect(queueLine(screen)?.text).toBe('session.pendingActivation.queued.title');
            expect(queueLine(screen)?.action?.label).toBe('session.pendingActivation.actions.resume');
        } finally { await screen.unmount(); }
    });

    it('keeps the composer mounted when the owner Machine leaves and returns to the settled inventory', async () => {
        setMachineOnline(true);
        const screen = await renderSessionView();
        try {
            for (const present of [false, true]) {
                await act(async () => {
                    storage.getState().applyMachines(present ? [createMachineFixture({ id: 'm-target', active: true })] : [],
                        true, { sourceServerId: runtime.serverId });
                    storage.getState().markMachineListSettled(runtime.serverId);
                });
                expect(screen.tree.findAll(node => node.props.testID === 'session-requester-access-removed')).toHaveLength(0);
                expect(findAgentInput(screen)).toBeDefined();
            }
        } finally { await screen.unmount(); }
    });

    it('keeps requester history mounted after typed access withdrawal and authors continuation through the ordinary composer', async () => {
        setMachineOnline(true);
        const screen = await renderSessionView();
        try {
            await act(async () => {
                storage.getState().applyMachines([], true, { sourceServerId: runtime.serverId });
                storage.getState().markMachineListSettled(runtime.serverId);
                updateSession({ active: false, metadata: { ...currentSession().metadata!, lifecycleState: 'stopped',
                    lifecycleStateReason: 'machine_access_withdrawn' } });
            });
            expect(storage.getState().machineListByServerId[runtime.serverId]).toEqual([]);
            expect(screen.findByTestId('session-requester-access-removed')).toBeTruthy();
            expect(readSessionOwnerMetadataView(currentSession())?.codexSessionId).toBe('codex-session-1');
            await act(async () => { await emitSessionResumeRequest('s1'); });
            expect(resumeCalls()).toHaveLength(0);
            await screen.pressByTestIdAsync('session-requester-continue-elsewhere');
            expect(routerPushSpy).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/new', params: expect.objectContaining({ draftId: expect.any(String) }) }));
            const route = routerPushSpy.mock.calls.at(-1)?.[0] as { params: { draftId: string } };
            const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
            expect(readNewSessionDraftFromRepository({ scope: scope(), draftId: route.params.draftId }))
                .toMatchObject({ selectedMachineId: null, executionTarget: null });
            expect(readSessionOwnerMetadataView(currentSession())?.codexSessionId).toBe('codex-session-1');
            expect(resumeCalls()).toHaveLength(0);
        } finally {
            await screen.unmount();
        }
    });

    it.each(['the Home', 'the runner'])('gives the message box back once the withdrawn computer is in the list again, recorded by %s', async (recorder) => {
        setMachineOnline(true);
        const screen = await renderSessionView();
        try {
            await act(async () => {
                storage.getState().applyMachines([], true, { sourceServerId: runtime.serverId });
                storage.getState().markMachineListSettled(runtime.serverId);
                const lifecycleStateReason = 'machine_access_withdrawn';
                if (recorder === 'the Home') {
                    updateSession({ active: false, lifecycleStateReason });
                } else {
                    const metadata = currentSession().metadata;
                    if (!metadata) throw new Error('Expected session metadata');
                    updateSession({ active: false, metadata: { ...metadata, lifecycleState: 'stopped', lifecycleStateReason } });
                }
            });
            expect(screen.findByTestId('session-requester-access-removed')).toBeTruthy();
            expect(screen.tree.findAllByType('AgentInput' as never)).toHaveLength(0);
            await act(async () => { setMachineOnline(true); });
            expect(screen.findByTestId('session-requester-access-removed')).toBeNull();
            expect(screen.tree.findAllByType('AgentInput' as never)).not.toHaveLength(0);
            await act(async () => { await emitSessionResumeRequest('s1'); });
            expect(resumeCalls()).toHaveLength(1);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps a Session with an old withdrawal usable while the computer list is still being read, and says so once it is read', async () => {
        setMachineOnline(true);
        const screen = await renderSessionView();
        try {
            await act(async () => {
                storage.getState().applyMachines([], true, { sourceServerId: runtime.serverId });
                storage.setState(state => ({ machineListStatusByServerId: { ...state.machineListStatusByServerId, [runtime.serverId]: 'loading' } }));
                updateSession({ active: false, lifecycleStateReason: 'machine_access_withdrawn' });
            });
            expect(screen.findByTestId('session-requester-access-removed')).toBeNull();
            expect(screen.findByTestId('session-requester-continue-elsewhere')).toBeNull();
            await act(async () => { storage.getState().markMachineListSettled(runtime.serverId); });
            expect(screen.findByTestId('session-requester-access-removed')).toBeTruthy();
        } finally { await screen.unmount(); }
    });

    it('says that access was withdrawn when a send is refused during the last turn, and takes the draft along to a new Session', async () => {
        setMachineOnline(true);
        updateSession({ active: true, presence: 'online', agentStateVersion: 1 });
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        try {
            await act(async () => {
                homeShowsMachine = false;
                storage.getState().applyMachines([], true, { sourceServerId: runtime.serverId });
                storage.getState().markMachineListSettled(runtime.serverId);
            });
            await changeText(screen, 'Written after access ended');
            await send(screen);
            await vi.waitFor(() => expect(modalMockState.current?.spies.alert).toHaveBeenCalled());
            const alert = modalMockState.current?.spies.alert.mock.calls.at(-1);
            expect(alert?.[1]).toContain('session.accessWithdrawnBody');
            expect(alert?.[1]).toContain('session.accessWithdrawnContinue');
            await waitForSubmittedDraft(screen);
            expect(readComposerText(findAgentInput(screen))).toBe('Written after access ended');

            // With a file the upload is refused before the message is sent.
            const { resolveSessionAttachmentDraftScope, writeSessionAttachmentDrafts } = await import('@/components/sessions/attachments/sessionAttachmentDraftStore');
            const file = { kind: 'memory' as const, name: 'notes.txt', mimeType: 'text/plain', bytes: new Uint8Array([1, 2]) };
            await act(async () => { writeSessionAttachmentDrafts(resolveSessionAttachmentDraftScope({ ...scope(), sessionId: 's1' }),
                [{ id: 'file-1', source: file, status: 'pending' }]); });
            modalMockState.current?.spies.alert.mockClear();
            await send(screen);
            await vi.waitFor(() => expect(modalMockState.current?.spies.alert).toHaveBeenCalled());
            expect(modalMockState.current?.spies.alert.mock.calls.at(-1)?.[1]).toContain('session.accessWithdrawnBody');
            await waitForSubmittedDraft(screen);
            await changeText(screen, 'Written after access ended, see [notes.txt](happier-ref:attachment:file-1)');

            await act(async () => { updateSession({ active: false, lifecycleStateReason: 'machine_access_withdrawn' }); });
            expect(screen.tree.findAllByType('AgentInput' as never)).toHaveLength(0);
            await screen.pressByTestIdAsync('session-requester-continue-elsewhere');
            await vi.waitFor(() => expect(routerPushSpy).toHaveBeenCalled());
            const route = routerPushSpy.mock.calls.at(-1)?.[0] as { params: { draftId: string } };
            const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
            expect(readNewSessionDraftFromRepository({ scope: scope(), draftId: route.params.draftId }))
                .toMatchObject({ input: 'Written after access ended, see notes.txt', selectedMachineId: null });
            const { loadAttachmentDraftsForKey } = await import('@/components/sessions/attachments/attachmentDraftMemoryStore');
            const { newSessionAttachmentDraftKey, readNewSessionAttachmentDrafts } = await import('@/components/sessions/new/attachments/newSessionAttachmentDraftStore');
            const { resolveNewSessionDraftAttachmentFlowId } = await import('@/components/sessions/new/attachments/newSessionDraftAttachmentFlowId');
            const flowId = resolveNewSessionDraftAttachmentFlowId(route.params.draftId);
            await loadAttachmentDraftsForKey(newSessionAttachmentDraftKey(flowId, scope()));
            expect(readNewSessionAttachmentDrafts(flowId, scope()))
                .toEqual([expect.objectContaining({ id: 'file-1', source: expect.objectContaining({ name: 'notes.txt', bytes: file.bytes }) })]);
        } finally { await screen.unmount(); }
    });

    it('keeps the stopped Session draft and explains a refused Send after its computer was deleted', async () => {
        const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
        setMachineOnline(true);
        const screen = await renderSessionView({ routeServerId: runtime.serverId });
        const alert = modalMockState.current!.spies.alert;
        const draft = 'Written after the computer was deleted';
        try {
            homeMachineRevokedAt = Date.now();
            // The owner census still includes the removed computer. The already stopped Session has no deletion reason.
            inventoryReadOverride = async () => Response.json([ownerMachineRow('m-target')]);
            await act(async () => { await getSyncSingleton().refreshMachines(); });
            expect(storage.getState().machineRecordsByServerId[runtime.serverId]?.['m-target']?.revokedAt)
                .toBe(homeMachineRevokedAt);
            expect(currentSession().lifecycleStateReason).toBeUndefined();

            await changeText(screen, draft);
            for (const _attempt of ['first', 'again']) {
                alert.mockClear();
                await send(screen);
                await vi.waitFor(() => expect(alert.mock.calls.at(-1)?.[0]).toBe('session.machineDeleted'));
                expect(alert.mock.calls.at(-1)?.[1]).toContain('session.machineNoLongerAvailable');
                expect(alert.mock.calls.at(-1)?.[1]).toContain('session.accessWithdrawnContinue');
                await waitForSubmittedDraft(screen);
                expect(readComposerText(findAgentInput(screen))).toBe(draft);
            }
            expect(homeSends).toHaveLength(0);
            expect(pendingWrites()).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it('offers Continue for recovered historical content without submitting to the old Session', async () => {
        const screen = await renderSessionView();
        try {
            await act(async () => { updateSession({ historicalContentReadOnly: true }); });
            expect(currentSession().historicalContentReadOnly).toBe(true);
            await vi.waitFor(() => expect(screen.findByTestId('session-recovered-history')).toBeTruthy());
            expect(screen.tree.findAllByType('AgentInput' as any)).toHaveLength(0);
            await act(async () => { await emitSessionResumeRequest('s1'); });
            expect(resumeCalls()).toHaveLength(0);
            await screen.pressByTestIdAsync('session-recovered-history-continue');
            await vi.waitFor(() => expect(routerPushSpy).toHaveBeenCalledWith(expect.objectContaining({
                pathname: '/new', params: expect.objectContaining({ draftId: expect.any(String) }),
            })));
            expect(pendingWrites()).toHaveLength(0);
        } finally {
            await screen.unmount();
        }
    });

    it('does not call a loading machine inventory or unavailable encryption removed access', async () => {
        setMachineOnline(true);
        storage.setState({ machineListByServerId: { [runtime.serverId]: [] }, machineListStatusByServerId: { [runtime.serverId]: 'loading' } });
        const screen = await renderSessionView();
        try {
            expect(screen.tree.findAll(node => node.props.testID === 'session-requester-access-removed')).toHaveLength(0);
            const machine = createMachineFixture({ id: 'm-target', isShared: true, active: true, activeAt: Date.now(),
                access: { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'use', resourceMode: 'e2ee', accessState: 'refused' },
                availability: { kind: 'locked', reason: 'recipient_access_refused' },
            });
            await act(async () => { storage.setState({ machineListByServerId: { [runtime.serverId]: [machine] }, machineListStatusByServerId: { [runtime.serverId]: 'idle' } }); });
            expect(screen.tree.findAll(node => node.props.testID === 'session-requester-access-removed')).toHaveLength(0);
        } finally { await screen.unmount(); }
    });
});
