import * as React from 'react';
import { EXECUTION_RUN_MACHINE_TRANSCRIPT_UPDATED_TYPE_V1 } from '@happier-dev/protocol/execution/runs/activityV1';
import { SESSION_CONSUMPTION_REPLACE_EVENT, SessionConsumptionReplaceV1Schema, SessionConsumptionReplaceAckV1Schema } from '@happier-dev/protocol/sessions/sessionConsumptionV1';
import { refuseActionOnSessionWithoutRequesterSignInV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { t } from '@/text';
import { Dimensions, Platform, View } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
    ExecutionRunCancelTurnRequestSchema} from '@happier-dev/protocol/execution/runs/cancelTurn';
import { ExecutionRunEnsureRequestSchema,
    ExecutionRunSendRequestSchema,
    ExecutionRunStopRequestSchema} from '@happier-dev/protocol/execution/runs/index';
import { ExecutionRunGetRequestSchema,
    ExecutionRunGetResponseSchema, ExecutionRunPublicStateSchema,
    type ExecutionRunPublicState,
} from '@happier-dev/protocol/execution/runs/responseSchemas';
import { FeaturesResponseSchema} from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import {
    normalizeActionsSettingsV1} from '@happier-dev/protocol/actions/actionSettings';
import {
    SessionAgentActivityHeadlineV1Schema} from '@happier-dev/protocol/sessions/work/agentActivity/agentActivityHeadlineV1';
import { buildRunScopedExecutionPermissionRequestId } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { toStructuredQuestionPermissionInput } from '@happier-dev/protocol/plugins/interactions/transientV1';
import { SessionMessagesPageV1Schema} from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { withParticipantRecipientV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';
import { SessionStoredMessageContentSchema} from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { RPC_ERROR_CODES, RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS, SocketRpcRequestIdSchema } from '@happier-dev/protocol/socketRpc';
import { createRpcCallError } from '@happier-dev/protocol/rpcErrors';
import { StopSessionResultSchema } from '@happier-dev/protocol/sessionStop';
import { QualifiedConnectedAccountGroupV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { MachineReadBatchRequestV1Schema, MachineReadBatchResponseV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { RawRecordSchema, type NormalizedMessage } from '@happier-dev/session-core/raw';
import type { Message } from '@happier-dev/session-core/messages';
import { AgentStateSchema } from '@happier-dev/session-core/state';

import { createDeferred, createPendingMessageFixture, createSessionFixture, flattenTestStyle,
    flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionMessagesFixture, createToolCallMessageFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { createPlainSessionByIdResponseFixture, createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { serveActionHomes, type ServedHomeRequest } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createHydratedPlainMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE } from '@/dev/testkit/fixtures/executionRunCapabilitiesDescribe';
import { createScmRunActionHttpBoundary } from '@/dev/testkit/harness/scmActionTransport';
import { bindExternalActionExecutionAuthorizationHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { projectExternalActionHttpError } from '@happier-dev/protocol/actions/externalActionHttpError';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { SessionExecutionRunPendingEnqueueRequestV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingExecutionRunMachineAdmissionV2';
import type { PendingMessageRequestedActionV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { readHostActionDiscoveryDefinition } from '@happier-dev/protocol/actions/actionCatalog';
import { DaemonExecutionRunListResponseSchema } from '@happier-dev/protocol/daemon/executionRuns';
import { reportPopoverContentLayout, withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { readComposerText } from '@/dev/testkit/readComposerText';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { AgentInput } from '@/components/sessions/agentInput';
import { PermissionPromptCard } from '@/components/tools/shell/permissions/PermissionPromptCard';
import { UserActionPromptCard } from '@/components/tools/shell/userActions/UserActionPromptCard';
import { getStorage } from '@/sync/domains/state/storageStore';
import { projectSessionEffectiveAccess } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { settingsDefaults, settingsParse } from '@/sync/domains/settings/settings';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { storage } from '@/sync/domains/state/storageStore';
import { disconnectActiveServerConnection, restoreConnectionToActiveServer } from '@/sync/runtime/orchestration/connectionManager';
import { notifyExecutionRunActivity, notifyExecutionRunActivityFromUpdate, readRunningExecutionRunRosterSnapshot, refreshRunningExecutionRunRoster } from '@/sync/runtime/executionRuns/executionRunActivityBus';
import { subscribeSessionRunningExecutionRunRoster } from '@/hooks/session/useSessionRunningExecutionRuns';
import { ensureSessionDraftRepositoryHydrated, resetSessionDraftRepositoryForTests } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { SessionParticipantComposer } from '@/components/sessions/participants/composer/SessionParticipantComposer';
import { SessionMessageDetailsView } from '@/components/sessions/transcript/details/SessionMessageDetailsView';
import { ChainTranscriptList } from '@/components/sessions/transcript/ChainTranscriptList';
import { PendingMessagesTranscriptBlock } from '@/components/sessions/pending/PendingMessagesTranscriptBlock';
import { ReviewFindingsMessageCard } from '@/components/sessions/reviews/messages/ReviewFindingsMessageCard';
import { SessionExecutionRunInfoCard } from './SessionExecutionRunInfoCard';
import { SessionExecutionRunDetailsView, type SessionExecutionRunDetailsViewHandle } from './SessionExecutionRunDetailsView';
import { VirtualizedList } from '@/components/ui/lists/virtualized';
import { RetainedPanelSurface } from '@/components/ui/panels/RetainedPanelSurface';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { SessionBrowserContextRuntimeProvider, useSessionBrowserContextRuntime,
    type SessionBrowserContextRuntime } from '@/components/sessions/browser/sessionBrowserContextRuntime';
import { Modal, ModalProvider } from '@/modal';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { SessionCockpitChromeRegistryProvider, useSessionCockpitBottomChromeHeightSetter } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { AppSessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/appSessionTranscriptSource';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import type { SessionTranscriptSource } from '@/components/sessions/transcript/source/types';
import { WorkspaceProvider } from '@/components/appShell/workspace/WorkspaceProvider';
import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';
import { Stack } from '@/components/appShell/workspace/destinationRoute';
import { resolveCompactAppDestinations, SESSIONS_DESTINATION_ID, useDestinationInstanceTitles } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import type { WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { BrowserContextItemV1Schema } from '@happier-dev/protocol/browser/context/v1';
import { attachBrowserContextToComposer, createBrowserContextState, markBrowserContextViewNavigation } from '@/sync/domains/browser/context';
import { getVoiceSessionAttemptId, beginVoiceSessionRuntimePreparation, resetVoiceSessionStoreForTests, retireVoiceSessionAttempt } from '@/voice/session/voiceSessionStore';
import { EXECUTION_RUN_WAIT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@expo/vector-icons', async () => {
    const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
    return createExpoVectorIconsMock();
});
// The native recycler needs measured cells; retain the real transcript and render its rows at this platform boundary.
const recyclerBoundary = vi.hoisted(() => ({ measured: false }));
vi.mock('@legendapp/list/react-native', async importOriginal => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({ original: await importOriginal<Record<string, unknown>>(),
        get renderItems() { return recyclerBoundary.measured; } }).module;
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key, values) => values
        ? key + '(' + Object.entries(values).map(([name, value]) => name + '=' + String(value)).join(',') + ')' : key });
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ renderCustomModals: true }).module;
});
const routeBoundary = vi.hoisted(() => ({ pathname: '/' }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: () => routeBoundary.pathname }).module;
});
vi.mock('@/sync/domains/state/browserRecordStorage', async () => {
    const { createBrowserRecordStorageModuleMock } = await import('@/dev/testkit/mocks/browserRecordStorage');
    return createBrowserRecordStorageModuleMock();
});

const boundary = vi.hoisted(() => {
    const requests: Array<Readonly<{ serverUrl: string; targetId: string; method: string; payload: unknown }>> = [];
    const messages: Array<Readonly<{ serverUrl: string; payload: unknown }>> = [];
    const frames: Array<Readonly<{ serverUrl: string; event: string; payload: unknown }>> = [];
    const accountSockets: Array<Readonly<{ serverUrl: string; isConnected: () => boolean;
        trigger: (event: string, payload: unknown) => void }>> = [];
    /** The connection each issued request travelled on. */
    const carriers = new Map<unknown, () => boolean>();
    return { call: vi.fn<(method: string, input: unknown) => Promise<unknown>>(), requests, messages, frames, accountSockets, carriers };
});
vi.mock('socket.io-client', async () => {
    const { createSocketIoBoundaryStub, resolveSocketIoBoundaryHomeUrl } = await import('@/dev/testkit/mocks/socketIo');
    return { io: (dialUrl: string, options?: { auth?: { clientType?: string; clientPurpose?: string } }) => {
        const serverUrl = resolveSocketIoBoundaryHomeUrl(dialUrl);
        const { socket, trigger } = createSocketIoBoundaryStub();
        if (options?.auth?.clientType === 'user-scoped' && options.auth.clientPurpose === 'sync') {
            boundary.accountSockets.push({ serverUrl, isConnected: () => socket.connected, trigger });
        }
        socket.emit.mockImplementation((event, payload) => { boundary.frames.push({ serverUrl, event, payload }); });
        socket.emitWithAck.mockImplementation(async (event, raw) => {
            if (event === 'message') boundary.messages.push({ serverUrl, payload: raw });
            boundary.frames.push({ serverUrl, event, payload: raw });
            if (event === SESSION_CONSUMPTION_REPLACE_EVENT) {
                return SessionConsumptionReplaceAckV1Schema.parse({ ok: true, ...SessionConsumptionReplaceV1Schema.parse(raw) });
            }
            if (event !== 'rpc-call') return { v: 1, ok: true, admittedSessionIds: ['s1'] };
            if (!raw || typeof raw !== 'object' || !('method' in raw) || typeof raw.method !== 'string' || !('params' in raw)) {
                throw new Error('Malformed Socket RPC boundary request');
            }
            const separator = raw.method.indexOf(':');
            const method = raw.method.slice(separator + 1);
            boundary.requests.push({ serverUrl, targetId: raw.method.slice(0, separator), method, payload: raw.params });
            if ('requestId' in raw) boundary.carriers.set(raw.requestId, () => socket.connected);
            return { ok: true, result: await boundary.call(method, raw.params) };
        });
        return socket;
    } };
});
// Only Socket, HTTP, credentials, local persistence and native/browser adapters are replaced.
// App bootstrap, exact Home/Account admission, store, Run operations, roster, transcript,
// composer, state transitions, result projection and rendered controls are all real.
await loadSyncSingletonForTests();

type Screen = Awaited<ReturnType<typeof renderScreen>>;
let screen: Screen;
let home: Awaited<ReturnType<typeof serveActionHomes>>;
let serverId: string;
let sequence = 0;
let runState: ExecutionRunPublicState;
let getReply: (input: ReturnType<typeof ExecutionRunGetRequestSchema.parse>) => Promise<unknown>;
let stopReply: () => Promise<unknown>;
let cancelReply: () => Promise<unknown>;
let resumeReply: () => Promise<unknown>;
let latestToolResult: unknown;
let structuredMeta: unknown;
let browserRuntime: SessionBrowserContextRuntime | null = null;
const httpReads: ServedHomeRequest[] = [];
let httpSessionAvailable = true;
let machineIds: readonly string[] = ['m1'];
/** The computer Home names to a guest of the Session: only one that is shared with them. */
let sharedMachineId: string | null = null;
let sessionMetadata: ReturnType<typeof createSessionMetadataHttpBoundary>;
let initialHistoryResponse: Promise<Response> | undefined;
let messageAcceptance: Promise<void> | undefined;
let admitSentMessage: ((message: unknown) => Promise<unknown>) | undefined;
/** Messages accepted by Home or by the Session's Machine through Home. */
const sentMessages: unknown[] = [];
let pendingActionApproval: Readonly<{ artifactId: string; read: ReturnType<typeof createDeferred<Response>> }> | undefined;
let sendReply: (input: ReturnType<typeof ExecutionRunSendRequestSchema.parse>) => Promise<unknown>;
let loseRunSendReply: boolean;
let loseNextSessionSendReply: boolean;
let loseNextSessionInputSchemaReply: boolean;
let waitReply: (() => Promise<unknown>) | undefined;
let pendingVersion = 1;
let keptRunAnswer: Readonly<Record<string, unknown>> | undefined;
let keptRunAgentState: ReturnType<typeof AgentStateSchema.parse> | undefined;
let keptRunComputerOfflineAt: number | undefined;
const savedPhoneMetadataPatchStatuses: number[] = [];
let savedPhoneSessionResponse: ReturnType<typeof createPlainSessionByIdResponseFixture> | undefined;
/** Holds the App's next read of the Run's queue: Home has answered, the answer is still on its way. */
let delayedPendingRead: Readonly<Record<'asked' | 'answer', ReturnType<typeof createDeferred<void>>>> | undefined;
let sidechainHistory: ReturnType<typeof SessionMessagesPageV1Schema.parse> | undefined;
const pendingRows: Array<Readonly<{
    localId: string; recipient: { kind: 'execution_run'; runId: string }; messageRole: 'user';
    content: ReturnType<typeof SessionStoredMessageContentSchema.parse>;
    requestedAction?: PendingMessageRequestedActionV1;
    status: 'queued'; deliveryStatus?: Readonly<{ status: 'blocked'; reason: 'session_input_target_unavailable' | 'steering_unavailable' | 'autonomous_check_in' }>;
    autonomousExchangeRoot?: Readonly<{ sessionId: string; localId: string }>;
    position: number; createdAt: number; updatedAt: number;
}>> = [];
const mutationMethods = [SESSION_RPC_METHODS.EXECUTION_RUN_STOP, SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1,
    SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE, SESSION_RPC_METHODS.EXECUTION_RUN_SEND];

function createRun(patch: Partial<ExecutionRunPublicState> = {}): ExecutionRunPublicState {
    return ExecutionRunPublicStateSchema.parse({
        runId: 'run_1', callId: 'toolu_1', sidechainId: 'toolu_1', intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only',
        retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'streaming',
        status: 'running', startedAtMs: 1, ...patch,
    });
}
function liveRun(patch: Partial<ExecutionRunPublicState> = {}) {
    return createRun({ runClass: 'long_lived', retentionPolicy: 'resumable',
        lifecycle: { v: 1, state: 'current' }, interaction: {
            kind: 'retained_agent_session.v1', capabilities: { open: ['create', 'resume'], delivery: ['newTurn', 'steer'], cancel: true },
        }, ...patch });
}
const explicitSessionStopPayload = { sessionId: 's1', stopIntent: 'explicit_stop' };
function shareWithGuest(machineId: string | null = null, level: 'view' | 'edit' = 'edit') {
    sharedMachineId = machineId;
    const { access, accessLevel } = createSessionFixture({ accessLevel: level, canApprovePermissions: false });
    getStorage().setState({ sessions: {}, sessionListRowsByServerId: {} });
    getStorage().getState().applySessions([createSessionFixture({ id: 's1', serverId, active: true, access, accessLevel,
        metadata: { path: '/repo', host: 'owner-computer', flavor: 'codex' } })]);
}
function daemonRunListReply() {
    return DaemonExecutionRunListResponseSchema.parse({ runs: [{ ...runState,
        happyHomeDir: '/tmp/happier', happySessionId: 's1', pid: 123, process: { pid: 123 },
        updatedAtMs: runState.finishedAtMs ?? runState.startedAtMs,
    }] });
}
function wireResult() {
    return ExecutionRunGetResponseSchema.parse({ run: runState,
        ...(latestToolResult !== undefined ? { latestToolResult } : {}),
        ...(structuredMeta !== undefined ? { structuredMeta } : {}) });
}
/** A departed Account's request ends by its own cancel, or with the connection it travelled on: Home cancels what that carried. */
function isWithdrawn(requestId: string) {
    return boundary.carriers.get(requestId)?.() === false || boundary.frames.some(frame => frame.event === SOCKET_RPC_EVENTS.CANCEL
        && frame.payload && typeof frame.payload === 'object' && Reflect.get(frame.payload, 'requestId') === requestId);
}
function calls(method: string) { return boundary.call.mock.calls.filter(([candidate]) => candidate === method); }
function composer() { return screen.findAllByType(SessionParticipantComposer); }

async function selectRunDelivery(choice: string) {
    const extraActionChips: React.ComponentProps<typeof AgentInput>['extraActionChips'] = screen.findByType(AgentInput).props.extraActionChips;
    const chip = extraActionChips?.find(candidate => candidate.key === 'execution-run-requested-action');
    const section = chip?.collapsedOptionsPopover?.rootStep?.sections[0];
    const option = section?.kind === 'static' && section.options.find(candidate => candidate.id === choice);
    if (!option || !option.onSelect) throw new Error('Missing Run delivery choice');
    await act(async () => { option.onSelect?.(); });
}
function info() { return screen.findByType(SessionExecutionRunInfoCard).props; }
async function mount(props: Partial<React.ComponentProps<typeof SessionExecutionRunDetailsView>> = {}, browser = false) {
    function BrowserOwner({ children }: React.PropsWithChildren) {
        const runtime = useSessionBrowserContextRuntime({ enabled: true, sessionId: 's1', scopeKey: serverId });
        browserRuntime = runtime;
        return <SessionBrowserContextRuntimeProvider runtime={runtime}>{children}</SessionBrowserContextRuntimeProvider>;
    }
    const view = <SessionExecutionRunDetailsView sessionId="s1" serverId={serverId} runId="run_1" presentation="panel" {...props} />;
    screen = await renderScreen(browser ? <BrowserOwner>{view}</BrowserOwner> : view);
    return screen;
}
async function loaded() { await vi.waitFor(() => expect(screen.findAllByType(SessionExecutionRunInfoCard), screen.getTextContent()).toHaveLength(1)); }

async function observeRunForVoice(exit: 'close details' | 'end Voice', skip: () => void) {
    const snapshot = { adapterId: 'local_conversation', sessionId: 'voice-home', status: 'connected', mode: 'idle', canStop: true } as const;
    const preparation = beginVoiceSessionRuntimePreparation({ ...snapshot, status: 'connecting' }, {
        accountScope: { serverId, accountId: 'account-1' }, conversationScope: null,
    });
    onTestFinished(() => { preparation.dispose(); resetVoiceSessionStoreForTests(); });
    const feature = await preparation.visualFeature;
    if (!feature?.available) { skip(); return; }
    preparation.adopt(snapshot);
    const observation = createDeferred<unknown>();
    waitReply = () => observation.promise;
    await mount();
    await loaded();
    await vi.waitFor(() => expect(screen.findByTestId('session-run-voice-watch-start')).not.toBeNull());
    await screen.pressByTestIdAsync('session-run-voice-watch-start');
    await vi.waitFor(() => expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_WAIT)).toEqual([
        [SESSION_RPC_METHODS.EXECUTION_RUN_WAIT, expect.objectContaining({ runId: 'run_1' })],
    ]));
    expect(screen.findByTestId('session-run-voice-watch-stop')).not.toBeNull();
    if (exit === 'close details') {
        await screen.unmount();
        await act(async () => observation.resolve({
            ok: true, status: 'succeeded', result: { run: createRun({ status: 'succeeded', finishedAtMs: 2 }) },
        }));
        await mount();
        await loaded();
        await vi.waitFor(() => expect(screen.findByTestId('session-run-voice-watch-result')).not.toBeNull());
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_WAIT)).toHaveLength(1);
        return;
    }
    await act(async () => {
        retireVoiceSessionAttempt(snapshot.adapterId, snapshot.sessionId);
        observation.resolve({ ok: true, status: 'succeeded', result: { run: createRun({ status: 'succeeded', finishedAtMs: 2 }) } });
    });
    expect(getVoiceSessionAttemptId()).not.toBeNull();
    expect(screen.findByTestId('session-run-voice-watch-result')).toBeNull();
    expect(screen.findByTestId('session-run-voice-watch-stop')).toBeNull();
    expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_STOP)).toEqual([]);
}

it('retains the Global Voice Run outcome after closing and reopening details', async ({ skip }) => {
    await observeRunForVoice('close details', skip);
});

it('suppresses a late Global Voice Run outcome after End', async ({ skip }) => {
    await observeRunForVoice('end Voice', skip);
});

async function refresh() {
    await act(async () => notifyExecutionRunActivity({ sessionId: 's1', serverId }, { runId: 'run_1' }));
    await vi.waitFor(() => expect(info().run).toEqual(runState));
}
async function menu() {
    await screen.pressByTestIdAsync('session-run-details-actions-menu');
    // Test Renderer cannot emit the native layout event that reveals measured portal content.
    await act(async () => reportPopoverContentLayout(screen, { width: 340, height: 300 }));
}
async function setActionPolicy(actionsSettingsV1: NonNullable<typeof settingsDefaults.actionsSettingsV1>) {
    const { sync } = await import('@/sync/sync');
    await sync.prepareAccountSettingsForDaemonSpawn();
    expect(getStorage().getState().settingsScope).toEqual({ serverId, accountId: 'account-1' });
    expect(getStorage().getState().settingsVersion).not.toBeNull();
    sync.applySettings({ actionsSettingsV1 }, { expectedSettingsScope: getStorage().getState().settingsScope });
    await sync.prepareAccountSettingsForDaemonSpawn();
    expect(getStorage().getState().settings.actionsSettingsV1).toMatchObject(actionsSettingsV1);
}
function publishMarker(status: ExecutionRunPublicState['status'] | null = 'running', input: Record<string, unknown> = {}) {
    const marker: NormalizedMessage = {
        id: 'tool-msg-1', localId: null, createdAt: 1, seq: 1, role: 'agent', isSidechain: false,
        content: [{ type: 'tool-call', id: 'toolu_1', name: 'SubAgentRun', description: null,
            uuid: 'run-marker', parentUUID: null, input: {
                runId: 'run_1', backendTarget: runState.backendTarget, intent: runState.intent,
                runClass: runState.runClass, ioMode: runState.ioMode, permissionMode: runState.permissionMode,
                retentionPolicy: runState.retentionPolicy, label: 'Reviewer A', ...input,
            } }],
    };
    const result: NormalizedMessage = {
        id: 'tool-result-1', localId: null, createdAt: 2, seq: 2, role: 'agent', isSidechain: false,
        content: [{ type: 'tool-result', tool_use_id: 'toolu_1', content: { ...runState, status },
            is_error: false, uuid: 'run-result', parentUUID: 'run-marker' }],
    };
    getStorage().getState().applyMessages('s1', status === null ? [marker] : [marker, result]);
    getStorage().getState().applyMessagesLoaded('s1');
}
let restorePopoverWebGlobals: (() => void) | undefined;
const animationFrames = new Set<ReturnType<typeof setTimeout>>();
beforeEach(async ({ task }) => {
    const savedRunPhone = task.name.startsWith('shows one kept Run question when a phone');
    const commandSuite = task.suite?.name === 'Teammate command Action admission';
    const walkthroughConversation = task.name.startsWith('sends a walkthrough conversation through');
    const runNotifications = task.name.startsWith('loads Notify me for a') || task.name.includes('its room under Notify me');
    const portableIdentity = 'srv_run_details_' + (sequence + 1);
    const stopPolicy = (commandSuite || task.suite?.name === 'Neighboring user Run Stop admission') && task.name.startsWith('refuses ')
        ? { actionsSettingsV1: { v: 1 as const, actions: {
            [commandSuite ? 'session.message.send' : 'execution.run.stop']: {
                enabled: false, enabledPlacements: [], disabledSurfaces: [], disabledPlacements: [],
            },
        } } } : {};
    // A composed real transcript needs browser frames to be asynchronous: the
    // popover-only harness's immediate default recursively re-enters held intent.
    restorePopoverWebGlobals = withPopoverWebGlobals({ frameScheduler: callback => {
        const timer = setTimeout(() => { animationFrames.delete(timer); callback(performance.now()); }, 0);
        animationFrames.add(timer);
        return Number(timer);
    } });
    resetSessionDraftRepositoryForTests();
    browserRuntime = null;
    recyclerBoundary.measured = false;
    latestToolResult = undefined;
    structuredMeta = undefined;
    httpSessionAvailable = true;
    machineIds = ['m1'];
    sharedMachineId = null;
    initialHistoryResponse = undefined;
    messageAcceptance = undefined;
    admitSentMessage = undefined;
    sentMessages.length = 0;
    pendingActionApproval = undefined;
    sidechainHistory = undefined;
    pendingRows.length = 0;
    keptRunAnswer = undefined;
    keptRunAgentState = undefined;
    keptRunComputerOfflineAt = undefined;
    savedPhoneSessionResponse = undefined;
    savedPhoneMetadataPatchStatuses.length = 0;
    pendingVersion = 1;
    delayedPendingRead = undefined;
    runState = createRun();
    getReply = async () => wireResult();
    stopReply = async () => ({ ok: true });
    cancelReply = async () => ({ ok: true, status: 'requested', runId: 'run_1', occurrenceId: 'occurrence-1', turnId: 'turn-1' });
    resumeReply = async () => ({ ok: true });
    sendReply = async () => ({ ok: true });
    loseRunSendReply = false;
    loseNextSessionSendReply = false;
    loseNextSessionInputSchemaReply = false;
    waitReply = undefined;
    boundary.call.mockReset();
    boundary.requests.length = 0;
    boundary.messages.length = 0;
    boundary.frames.length = 0;
    boundary.accountSockets.length = 0;
    vi.mocked(Modal.alert).mockReset();
    vi.mocked(Modal.confirm).mockReset();
    // The alert is a presentation boundary: keep recovery choices open until
    // their public button is pressed, just as ModalManager.alertAsync does.
    vi.mocked(Modal.alertAsync).mockImplementation((title, message, buttons) => new Promise(resolve => {
        Modal.alert(title, message, buttons?.map(button => ({ ...button, onPress: () => {
            button.onPress?.();
            resolve();
        } })));
    }));
    boundary.call.mockImplementation(async (method, input) => {
        if (method === SESSION_RPC_METHODS.EXECUTION_RUN_GET) return getReply(ExecutionRunGetRequestSchema.parse(input));
        if (method === SESSION_RPC_METHODS.EXECUTION_RUN_WAIT && waitReply) return waitReply();
        if (method === SESSION_RPC_METHODS.EXECUTION_RUN_STOP) { ExecutionRunStopRequestSchema.parse(input); return stopReply(); }
        if (method === SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1) { ExecutionRunCancelTurnRequestSchema.parse(input); return cancelReply(); }
        if (method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE) { ExecutionRunEnsureRequestSchema.parse(input); return resumeReply(); }
        if (method === SESSION_RPC_METHODS.EXECUTION_RUN_SEND) return sendReply(ExecutionRunSendRequestSchema.parse(input));
        if (method === SESSION_RPC_METHODS.EXECUTION_RUN_LIST) return { runs: [runState] };
        if (method === RPC_METHODS.CAPABILITIES_DESCRIBE) return EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE;
        if (method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: {
            'tool.executionRuns': { ok: true, checkedAt: Date.now(), data: { available: true, protocolVersion: 2,
                features: { detachedScope: true, startAndWait: true, exactInputResults: true },
                backends: { codex: { available: true, intents: ['review', 'delegate'] } } } },
        } };
        if (method === RPC_METHODS.STOP_SESSION) return StopSessionResultSchema.parse({ status: 'stopped' });
        if (method === RPC_METHODS.KILL_SESSION) return { status: 'requested' };
        return { errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND, error: 'Method not found' };
    });
    httpReads.length = 0;
    sessionMetadata = createSessionMetadataHttpBoundary(() => getStorage().getState().sessions);
    // Batch and single reads observe the same persisted tuple and refusal fixtures.
    const readMachineRow = (id: string) => createPlainMachineRowFixture({ id, accountId: 'account-1',
        machine: id === 'm1' && keptRunComputerOfflineAt !== undefined
            ? createHydratedPlainMachineFixture({ id, accountId: 'account-1', machine: {
                active: false, activeAt: keptRunComputerOfflineAt, presenceProtocolVersion: 1,
            } })
            : undefined,
    });
    const sessionReads = createSessionReadBatchHttpBoundary(async request => {
            if (request.path === '/v1/features') return Response.json(FeaturesResponseSchema.parse({
                features: { execution: { runs: { enabled: true } }, encryption: { plaintextStorage: { enabled: true }, accountOptOut: { enabled: true } } },
                capabilities: { session: { pendingInput: { protocolVersion: 3 } },
                    serverIdentity: { serverIdentityId: portableIdentity },
                    accountStoredContentCompatibility: { v: 1, currentProtocolVersion: 3, minimumProtocolVersion: 3, declarationTransport: 'http-header-and-socket-auth-v1' } },
            }));
            if (request.path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (runNotifications && request.path === '/v2/account/follows/sources' && request.method === 'GET') {
                httpReads.push(request);
                return Response.json({ follow: null });
            }
            if (request.path === managedMachineActionEndpointPathV1('machines.managed.list')) {
                return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            }
            if (request.path === '/v1/machines') return Response.json(machineIds.map(readMachineRow));
            const registeredMachineId = machineIds.find(id => request.path === `/v1/machines/${id}`);
            if (registeredMachineId) return Response.json({ machine: readMachineRow(registeredMachineId) });
            if (request.path === '/v1/machines/read-batch') {
                const { machineIds: requestedMachineIds } = MachineReadBatchRequestV1Schema.parse(request.body);
                return Response.json(MachineReadBatchResponseV1Schema.parse({ results: requestedMachineIds.map(machineId => machineIds.includes(machineId)
                    ? { machineId, status: 'found', machine: readMachineRow(machineId) }
                    : { machineId, status: 'not_found' }) }));
            }
            if (request.path === '/v2/sessions/s1' && !httpSessionAvailable) return Response.json({ error: 'Session not found' }, { status: 404 });
            if (request.path === '/v2/sessions/s1') {
                if (request.method === 'GET' && savedPhoneSessionResponse) {
                    httpReads.push(request);
                    return Response.json(savedPhoneSessionResponse);
                }
                // The real Session Stop first commits its explicit-stop metadata.
                // Serve that tuple's CAS through the shared persistence boundary.
                if (request.method === 'GET' && sessionMetadata.writes.length === 0) {
                    const session = getStorage().getState().sessions.s1;
                    if ((keptRunAnswer || keptRunAgentState) && session) {
                        const { session: projected } = createPlainSessionByIdResponseFixture({ ...session,
                            ...(keptRunAgentState ? { agentState: keptRunAgentState, agentStateVersion: 2 } : {}),
                            ...(keptRunComputerOfflineAt === undefined ? {} : { active: false, activeAt: keptRunComputerOfflineAt }),
                        });
                        return Response.json({ session: { ...projected, pendingVersion, pendingCount: 0 } });
                    }
                    const { ownerMetadata, ...sharedRecord } = createPlainSessionCurrentProjectionRecordFixture({ id: 's1', active: session?.active ?? true,
                        metadata: readSessionOwnerMetadataView(session ?? {}) ?? { path: '/worktree', host: 'localhost' },
                    });
                    const guestAccess = session!.access!.role === 'recipient' ? projectSessionEffectiveAccess(session!.access) : null;
                    sessionMetadata.replaceSession('s1', {
                        ...sharedRecord,
                        // Home keeps the owner's part of the Session from a guest.
                        ...(guestAccess ? { effectiveAccess: guestAccess, share: { accessLevel: 'edit', canApprovePermissions: guestAccess.capabilities.approveRuntimePermissions },
                            ...(sharedMachineId ? { computerMachineBinding: { homeId: portableIdentity, machineId: sharedMachineId } } : {}) }
                            : { ownerMetadata, effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }], capabilities: session!.access!.capabilities } }),
                        ...(commandSuite || walkthroughConversation || task.name.startsWith('clears an admitted Run draft')
                            || task.name.startsWith('offers Run replies') ? { pendingVersion: 1, pendingCount: 0 } : {}),
                    });
                }
                if (request.method === 'PATCH' && savedPhoneSessionResponse && savedPhoneMetadataPatchStatuses.length >= 5) {
                    // Let the test settle and report the repeated attempts even with a spinning writer.
                    savedPhoneMetadataPatchStatuses.push(500);
                    return Response.json({ error: 'Repeated Session metadata conflict' }, { status: 500 });
                }
                const response = sessionMetadata.handle(request.url, { method: request.method,
                    ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}) }) ?? undefined;
                if (request.method === 'PATCH' && savedPhoneSessionResponse && response) savedPhoneMetadataPatchStatuses.push(response.status);
                return response;
            }
            if (request.method === 'POST' && request.path === '/v2/sessions/s1/execution-runs/run_1/pending') {
                const input = SessionExecutionRunPendingEnqueueRequestV1Schema.parse(request.body);
                if (input.targetMachineId !== undefined && input.targetMachineId !== sharedMachineId) return Response.json({ error: 'forbidden' }, { status: 403 });
                const recipient = { kind: 'execution_run', runId: 'run_1' } as const;
                const record = input.content.t === 'plain' ? RawRecordSchema.parse(input.content.v) : undefined;
                const message = record?.role === 'user' && record.content.type === 'text' ? record.content.text : undefined;
                sentMessages.push({ message, recipient, targetMachineId: input.targetMachineId });
                const pending = { localId: input.localId, recipient, messageRole: 'user' as const, content: input.content,
                    requestedAction: input.requestedAction, status: 'queued' as const, position: pendingRows.length, createdAt: 1, updatedAt: 1 };
                pendingRows.push(pending);
                return Response.json({ didWrite: true, pending, requestedAction: input.requestedAction, pendingVersion: ++pendingVersion, recipient });
            }
            if (request.path === '/v2/sessions/s1/exchanges/run-root') {
                return Response.json({ observedRevision: 'session-message-row-revision:v1:1',
                    state: { v: 1, observedStarts: 5, pauseAtStarts: null, stopped: false, afterTurns: 5 } });
            }
            if (request.path.includes('/messages') || request.path.includes('/pending')) {
                httpReads.push(request);
                if (request.url.searchParams.get('targetExecutionRunId') === 'run_1'
                    && request.url.searchParams.get('role') === 'user'
                    && request.url.searchParams.get('scope') === 'all'
                    && request.url.searchParams.get('afterSeq') === '0'
                    && request.url.searchParams.get('limit') === '1') {
                    const row = sidechainHistory?.messages[0];
                    return Response.json({ messages: row ? [row] : [], hasMore: false, nextBeforeSeq: null });
                }
                if (request.path.includes('/messages/by-local-id/')) return Response.json({ error: 'message_not_found' }, { status: 404 });
                if (request.url.searchParams.get('scope') === 'sidechain' && sidechainHistory) return Response.json(sidechainHistory);
                if (request.path.includes('/messages') && initialHistoryResponse) return initialHistoryResponse;
                return Response.json(request.path.endsWith('/pending')
                    ? { pending: request.path.includes('/execution-runs/run_1/') ? pendingRows : keptRunAnswer ? [keptRunAnswer] : [],
                        discarded: [], pendingVersion, pendingCount: pendingRows.length }
                    : SessionMessagesPageV1Schema.parse({ messages: [], hasMore: false, nextBeforeSeq: null }));
            }
            if (request.path === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
            if (request.path === '/v1/artifacts') return Response.json([]);
            return undefined;
    });
    // These Actions cross the Home/daemon boundary with requester custody. Keep
    // their real UI admission and the canonical private-box fixture beneath it.
    const accountActions = await createScmRunActionHttpBoundary({
        serverUrl: 'https://run-details-' + (sequence + 1) + '.test', serverIdentityId: portableIdentity!,
        accountId: 'account-1', machineId: 'm1',
        actionIds: walkthroughConversation
            ? ['action.spec.get', 'session.message.send', 'scm.diffSummary.result.read', 'scm.diffSummary.discuss', 'execution.run.get', 'execution.run.send']
            : ['action.spec.get', 'session.message.send', 'execution.run.get', 'execution.run.send', 'execution.run.action', EXECUTION_RUN_WAIT_ACTION_ID_V1],
        async execute(actionId, input) {
            if (actionId === 'session.message.send') {
                const message = getActionSpec(actionId).inputSchema.parse(input) as Readonly<{ localId?: string }>;
                sentMessages.push(message);
                if (admitSentMessage) return admitSentMessage(message);
                await messageAcceptance;
                return { status: 'accepted', localId: message.localId ?? 'named-by-the-machine' };
            }
            // The Machine says which message input it takes before a structured message is sent.
            if (actionId === 'action.spec.get') return { actionSpec: readHostActionDiscoveryDefinition(getActionSpec('session.message.send'),
                { surface: 'ui', includeOutputSchema: false }) };
            const method = getActionSpec(actionId).bindings?.rpcMethod;
            if (!method) throw new Error(`Missing fixture RPC for ${actionId}`);
            return boundary.call(method, input);
        },
    });
    home = await serveActionHomes({
        homes: [{ key: 'home', serverUrl: 'https://run-details-' + (++sequence) + '.test',
            serverIdentityId: 'srv_run_details_' + sequence, accountId: 'account-1', settings: stopPolicy,
            currentAccount: true }],
        route: async request => {
            if (pendingActionApproval && request.path === `/v1/artifacts/${pendingActionApproval.artifactId}`) {
                return pendingActionApproval.read.promise;
            }
            if (savedRunPhone && keptRunComputerOfflineAt !== undefined && request.method === 'POST'
                && (request.path === '/v1/actions/execution.run.get'
                    || request.path === bindExternalActionExecutionAuthorizationHttpPathV1('execution.run.get'))) {
                httpReads.push(request);
                const { statusCode, payload } = projectExternalActionHttpError(
                    'target_unavailable', undefined, undefined, undefined, undefined,
                    { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' },
                );
                return Response.json(payload, { status: statusCode });
            }
            const response = await accountActions.handle(request.url, { method: request.method,
                ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}) });
            if (response && loseRunSendReply && request.path === '/v1/actions/execution.run.send') {
                return new Response('', { status: 502 });
            }
            if (response && loseNextSessionInputSchemaReply && request.path === '/v1/actions/action.spec.get') {
                loseNextSessionInputSchemaReply = false;
                return new Response('', { status: 502 });
            }
            if (response && loseNextSessionSendReply && request.path === '/v1/actions/session.message.send') {
                loseNextSessionSendReply = false;
                return new Response('', { status: 502 });
            }
            if (response && pendingActionApproval && request.path === '/v1/actions/execution.run.send') {
                const envelope = await response.json();
                return Response.json({ ...envelope, execution: { ok: true, result: {
                    kind: 'approval_request_created', artifactId: pendingActionApproval.artifactId, actionId: 'execution.run.send',
                } } });
            }
            const read = request.path.endsWith('/execution-runs/run_1/pending') ? delayedPendingRead : undefined;
            if (!read) return response ?? sessionReads.handle(request);
            delayedPendingRead = undefined;
            const answer = await sessionReads.handle(request);
            read.asked.resolve();
            await read.answer.promise;
            return answer;
        },
    });
    const { resolveServerProfileScopeIdForIdentifier, setServerProfileIdentityForUrl } = await import('@/sync/domains/server/serverProfiles');
    await setServerProfileIdentityForUrl(home.homes.home!.serverUrl, portableIdentity);
    serverId = resolveServerProfileScopeIdForIdentifier(home.homes.home!.id);
    await restoreConnectionToActiveServer((await TokenStorage.getCredentialsForServerUrl(home.homes.home!.serverUrl))!);
    getStorage().setState({
        sessions: {},
        sessionMessages: { s1: createSessionMessagesFixture({ isLoaded: true }) },
        sessionPending: { s1: { messages: [], discarded: [], isLoaded: true } },
        settings: settingsParse({ ...settingsDefaults, backendEnabledByTargetKey: {}, ...stopPolicy }),
        settingsScope: { serverId, accountId: 'account-1' }, profileScope: { serverId, accountId: 'account-1' },
    });
    await publishMachineInventoryForTest({ serverId, accountId: 'account-1' }, [
        createHydratedPlainMachineFixture({ id: 'm1', accountId: 'account-1', machine: { activeAt: Date.now() } }),
    ]);
    getStorage().getState().applySessions([createSessionFixture({ id: 's1', serverId, active: true,
        metadata: { path: '/repo', host: 'tester.local', machineId: 'm1', flavor: 'codex' } })]);
    await ensureSessionDraftRepositoryHydrated({ serverId, accountId: 'account-1' });
});
afterEach(async () => {
    routeBoundary.pathname = '/';
    standardCleanup();
    Modal.hideAll();
    pendingActionApproval?.read.resolve(Response.json({ error: 'not_found' }, { status: 404 }));
    for (const timer of animationFrames) clearTimeout(timer);
    animationFrames.clear();
    restorePopoverWebGlobals?.();
    await disconnectActiveServerConnection();
    await home?.dispose();
});

describe('SessionExecutionRunDetailsView — real Home, transcript and interaction owners', () => {
    it.each([
        { scope: 'machine', detached: true, source: { machineId: 'm1' } },
        { scope: 'Session', detached: false, source: { sessionId: 's1' } },
    ])('loads Notify me for a $scope Run', async ({ detached, source }) => {
        runState = liveRun();
        await mount(detached ? { sessionId: null, workspace: { machineId: 'm1', cwd: '/repo' } } : {});
        await loaded();

        await vi.waitFor(() => expect(screen.findByTestId('notify-run-needs_attention-switch:run_1')?.props.disabled).toBe(false));
        expect(httpReads.filter(request => request.path === '/v2/account/follows/sources')
            .map(request => JSON.parse(request.url.searchParams.get('sourceRef') ?? 'null')))
            .toContainEqual({ kind: 'execution_run', runId: 'run_1', ...source });
    });

    it('clears an admitted Run draft after a review follow-up page closes before the RPC acknowledgement', async () => {
        runState = liveRun({ turnInFlight: false });
        await setActionPolicy(normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'execution.run.action': ['ui'] } }));
        const acknowledgement = createDeferred<unknown>();
        const original = boundary.call.getMockImplementation()!;
        boundary.call.mockImplementation((method, input) => method === SESSION_RPC_METHODS.EXECUTION_RUN_ACTION
            ? acknowledgement.promise : original(method, input));
        const page = <ReviewFindingsMessageCard serverId={serverId} sessionId="s1" canSendMessages presentation="page" payload={{
            runRef: { runId: 'run_1', callId: 'toolu_1', backendId: 'codex', retentionPolicy: 'resumable' },
            summary: 'Review complete', overviewMarkdown: 'One finding', generatedAtMs: 1,
            findings: [{ id: 'f1', title: 'Check ownership', severity: 'high', category: 'correctness',
                summary: 'Check the retained draft', filePath: 'owner.ts', startLine: 1 }],
            questions: [], assumptions: [],
        }} />;
        screen = await renderScreen(page);
        const prompt = 'Explain the ownership finding';
        await vi.waitFor(() => expect(screen.findAllByType(AgentInput)).toHaveLength(1));
        const input = screen.findAllByTestId('new-session-composer-input').find(node => typeof node.props.onChangeText === 'function')!;
        await act(async () => input.props.onChangeText(prompt));
        expect(readComposerText(screen.findByType(AgentInput))).toBe(prompt);
        await act(async () => screen.findByType(AgentInput).props.onSend({ inputTextOverride: prompt }));
        await vi.waitFor(() => expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_ACTION)).toHaveLength(1));
        await act(async () => screen.tree.unmount());
        await act(async () => acknowledgement.resolve({ ok: true }));
        screen = await renderScreen(page);
        await vi.waitFor(() => expect(readComposerText(screen.findByType(AgentInput))).toBe(''));
    });
    it.each(['loading', 'error', 'loaded'] as const)('keeps partial review acceptance visible while the Run is %s', async state => {
        const held = createDeferred<unknown>();
        if (state === 'loading') getReply = () => held.promise;
        if (state === 'error') getReply = async () => ({ ok: false, error: 'host_unavailable' });
        try {
            await mount({ reviewersNotStarted: ['codex'] });
            if (state === 'error') await vi.waitFor(() => expect(screen.findByTestId('session-run-details-load-error')).not.toBeNull());
            if (state === 'loaded') await loaded();
            expect(screen.findByTestId('session-run-details-review-partial')).not.toBeNull();
            expect(screen.getTextContent()).toContain(t('runPage.review.reviewerNotStarted', { reviewer: 'codex' }));
            expect(Modal.alert).not.toHaveBeenCalled();
        } finally {
            await act(async () => held.resolve(wireResult()));
        }
    });
    it('names a discovered native model from the exact Home, Machine and checkout catalog in the Run header', async () => {
        const { buildDynamicModelProbeCacheKey } = await import('@/sync/domains/models/dynamicModelProbeCacheKey');
        const { writeDynamicModelProbeCacheSuccess, resetDynamicModelProbeCacheForTests } = await import('@/sync/domains/models/dynamicModelProbeCache');
        const { buildBackendTargetKeyV2, readBackendTargetRefV2 } = await import('@happier-dev/protocol/backends/targets/backendTargetRefV2');
        const targetKey = buildBackendTargetKeyV2(readBackendTargetRefV2(runState.backendTarget));
        const write = (homeId: string, cwd: string, name: string) => writeDynamicModelProbeCacheSuccess(
            buildDynamicModelProbeCacheKey({ serverId: homeId, machineId: 'm1', targetKey, providerConnectionId: null, cwd })!,
            { availableModels: [{ id: 'gpt-6-luna', name, capabilities: { structuredOutput: 'supported' } }], supportsFreeform: false });
        resetDynamicModelProbeCacheForTests();
        try {
            write(serverId, '/other-checkout', 'Wrong checkout model');
            write('another-home', '/repo', 'Wrong Home model');
            write(serverId, '/repo', 'GPT-6-Luna');
            runState = liveRun({ resolvedSelection: { source: 'explicit', modelId: 'gpt-6-luna' } });
            await mount();
            await loaded();
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('GPT-6-Luna'));
            expect(screen.getTextContent()).not.toContain('gpt-6-luna');
            expect(screen.getTextContent()).not.toContain('Wrong checkout model');
            expect(screen.getTextContent()).not.toContain('Wrong Home model');
            await act(async () => publishMarker());
            expect(screen.getTextContent()).toContain('GPT-6-Luna');
            // The already-admitted catalog supplies this display; no discovery request is required.
            expect(boundary.requests.filter(request => request.method === RPC_METHODS.CAPABILITIES_DETECT)
                .flatMap(request => (request.payload as { requests?: Array<{ id: string }> }).requests ?? [])
                .filter(request => request.id.includes('models'))).toEqual([]);
        } finally {
            standardCleanup();
            resetDynamicModelProbeCacheForTests();
        }
    });
    it('says plainly that a listed Run lost its details with its removed Session, and closes the panel', async () => {
        getReply = async () => ({ ok: false, error: 'Not found', errorCode: 'execution_run_not_found' });
        const close = vi.fn();
        await mount({ sessionId: null, workspace: { machineId: 'm1' }, sessionRemoved: true, onRequestClose: close });
        await vi.waitFor(() => expect(screen.findByTestId('session-run-details-gone')).not.toBeNull());
        const text = screen.getTextContent();
        expect(text).toContain('runPage.gone.sessionRemoved.title');
        expect(text).not.toContain('runPage.gone.title');
        expect(text).toContain('common.close');
        expect(text).not.toContain('runPage.gone.closeTab');
        // A removed Session is permanent: nothing to check again.
        expect(text).not.toContain('surfaceState.checkAgain');
        await screen.pressByTestIdAsync('session-run-details-gone-action');
        expect(close).toHaveBeenCalledOnce();
    });
    it.each(['succeeded', 'failed', 'cancelled', 'timeout'] as const)('deletes a %s detached conversation from its exact Machine after confirmation', async status => {
        runState = liveRun({ status });
        const original = boundary.call.getMockImplementation()!;
        boundary.call.mockImplementation(async (method, input) => {
            if (method !== 'session.delete') return original(method, input);
            getActionSpec('session.delete').inputSchema.parse(input);
            getReply = async () => ({ ok: false, errorCode: 'execution_run_not_found', error: 'Run not found' });
            return { success: true };
        });
        vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
        await mount({ sessionId: null, workspace: { machineId: 'm1' } });
        await loaded(); await menu();
        await screen.pressByTestIdAsync('session-run-details-delete');
        await vi.waitFor(() => expect(screen.findByTestId('session-run-details-gone')).not.toBeNull());
        expect(Modal.confirm).toHaveBeenCalledWith('sessionInfo.deleteSession', 'sessionInfo.deleteDetachedHistoryWarning',
            expect.objectContaining({ destructive: true }));
        expect(Modal.confirm).toHaveBeenCalledOnce();
        expect(boundary.requests.filter(request => request.method === 'session.delete')).toEqual([
            { serverUrl: home.homes.home!.serverUrl, targetId: 'm1', method: 'session.delete',
                payload: { machineId: 'm1', runId: 'run_1' } },
        ]);
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_STOP)).toEqual([]);
    });
    it.each(['cancel', 'refusal'] as const)('preserves detached conversation history after deletion %s', async outcome => {
        runState = liveRun({ status: 'cancelled' });
        const original = boundary.call.getMockImplementation()!;
        boundary.call.mockImplementation(async (method, input) => method === 'session.delete'
            ? { ok: false, errorCode: 'execution_run_not_found', error: 'history_delete_failed' }
            : original(method, input));
        vi.mocked(Modal.confirm).mockResolvedValueOnce(outcome !== 'cancel');
        await mount({ sessionId: null, workspace: { machineId: 'm1' } });
        await loaded(); await menu(); await screen.pressByTestIdAsync('session-run-details-delete');
        if (outcome === 'refusal') await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledWith('common.error', 'history_delete_failed'));
        expect(info().run).toEqual(runState);
        expect(screen.findByTestId('session-run-details-gone')).toBeNull();
        expect(calls('session.delete')).toHaveLength(outcome === 'cancel' ? 0 : 1);
    });
    it.each(['attached', 'running'] as const)('withholds detached-history Delete from an %s conversation', async kind => {
        runState = liveRun({ status: kind === 'running' ? 'running' : 'cancelled' });
        await mount(kind === 'running' ? { sessionId: null, workspace: { machineId: 'm1' } } : {});
        await loaded(); await menu();
        expect(screen.findByTestId('session-run-details-delete')).toBeNull();
    });
    it.each([
        { withMarker: false, writable: true },
        { withMarker: true, writable: true },
        { withMarker: true, writable: false },
    ])('offers Run replies at their destination (marker=$withMarker, writable=$writable)', async ({ withMarker, writable }) => {
        recyclerBoundary.measured = true;
        runState = writable ? liveRun({ intent: 'side_question' }) : createRun({ intent: 'delegate' });
        if (withMarker) publishMarker();
        const option = 'Explain the next line';
        getStorage().getState().applyMessages('s1', [{
            id: 'run-reply-options', localId: null, createdAt: 3, seq: 3,
            role: 'agent', isSidechain: true, sidechainId: 'toolu_1',
            content: [{ type: 'text', text: `What should I explain?\n\n<options>\n<option>${option}</option>\n</options>`,
                uuid: 'reply-options', parentUUID: null }],
        }]);
        getStorage().getState().applyMessagesLoaded('s1');
        getStorage().getState().applySessions([{ ...getStorage().getState().sessions.s1!, pendingVersion: 1, pendingCount: 0 }]);
        getStorage().setState(state => ({
            settings: { ...state.settings, sessionMessageSendMode: 'server_pending' },
        }));
        const draft = 'A separate unsent Run draft';
        if (writable) {
            const { writeExistingSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
            writeExistingSessionDraft({ scope: { serverId, accountId: 'account-1' },
                sessionId: 's1', runId: 'run_1', patch: { text: draft } });
        }
        await mount(); await loaded();
        const buttons = () => screen.findAllByType(HappierPressable)
            .filter(node => typeof node.props.onLongPress === 'function'
                && node.findAll(child => child.props.text === option).length > 0);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(option));
        if (!writable) {
            expect(composer()).toHaveLength(0);
            expect(buttons()).toHaveLength(0);
            expect(sentMessages).toEqual([]);
            return;
        }
        expect(composer()[0]?.props.recipient).toMatchObject({ kind: 'execution_run', runId: 'run_1' });
        await vi.waitFor(() => expect(readComposerText(screen.findByType(AgentInput))).toBe(draft));
        await vi.waitFor(() => expect(buttons()).toHaveLength(1));
        await act(async () => buttons()[0]!.props.onPress());
        await vi.waitFor(() => expect(sentMessages, JSON.stringify(vi.mocked(Modal.alert).mock.calls)).toEqual([
            expect.objectContaining({ sessionId: 's1', message: option,
                recipient: expect.objectContaining({ kind: 'execution_run', runId: 'run_1' }) }),
        ]));
        expect(readComposerText(screen.findByType(AgentInput))).toBe(draft);
    });

    it.each([
        { runBusy: false, parentBusy: true, withMarker: false },
        { runBusy: true, parentBusy: false, withMarker: true },
    ])('labels pending Send now by the Run turn (busy=$runBusy, marker=$withMarker)', async ({ runBusy, parentBusy, withMarker }) => {
        const originalPlatform = Platform.OS;
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
        onTestFinished(() => { Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform }); });
        recyclerBoundary.measured = true;
        runState = liveRun({ intent: 'agent', turnInFlight: runBusy });
        if (withMarker) publishMarker();
        const store = getStorage().getState();
        store.applySessions([{ ...store.sessions.s1!, active: true, thinking: parentBusy,
            runtimeActivityState: parentBusy ? 'active' : 'idle', runtimeActivityActiveCount: parentBusy ? 1 : 0 }]);
        const recipient = { kind: 'execution_run', runId: 'run_1' } as const;
        const queued = createPendingMessageFixture({ id: 'later', localId: 'later', recipient, text: 'Keep going' });
        pendingRows.push({ localId: 'later', recipient, messageRole: 'user',
            content: SessionStoredMessageContentSchema.parse({ t: 'plain', v: {
                role: 'user', content: { type: 'text', text: queued.text }, meta: {},
            } }), status: 'queued', position: 0, createdAt: 1, updatedAt: 1 });
        store.applyPendingSnapshot('s1', { messages: [queued], discarded: [] });
        await mount(); await loaded();
        const row = () => screen.findByTestId('pendingMessages.row:later');
        await vi.waitFor(() => expect(row()).not.toBeNull());
        await act(async () => { row()!.props.onPointerEnter(); });
        expect(screen.findByTestId('pendingMessages.sendNow:later')?.props.accessibilityLabel).toBe(
            runBusy ? 'session.pendingMessages.actions.sendNowInterrupt' : 'session.pendingMessages.actions.sendNow',
        );
    });

    it.each(['owner', 'viewer'] as const)('asks the %s about the exchange this Run paused in, beside its other waiting messages', async person => {
        recyclerBoundary.measured = true;
        runState = liveRun({ intent: 'agent', turnInFlight: false });
        if (person === 'viewer') shareWithGuest(null, 'view');
        const recipient = { kind: 'execution_run', runId: 'run_1' } as const;
        const row = (localId: string, position: number) => ({ localId, recipient, messageRole: 'user' as const,
            content: SessionStoredMessageContentSchema.parse({ t: 'plain', v: { role: 'user', content: { type: 'text', text: localId }, meta: {} } }),
            status: 'queued' as const, position, createdAt: 1, updatedAt: 1 });
        pendingRows.push(row('Keep going', 0), { ...row('Ask the other helper', 1),
            deliveryStatus: { status: 'blocked', reason: 'autonomous_check_in' }, autonomousExchangeRoot: { sessionId: 's1', localId: 'run-root' } });
        await mount(); await loaded();
        await vi.waitFor(() => expect(screen.findByTestId('pendingMessages.row:Ask the other helper')).not.toBeNull());
        expect(screen.findByTestId('pendingMessages.row:Keep going')).not.toBeNull();
        const notices = () => screen.findAllHostsByTestId('session.exchange-check-in');
        if (person === 'owner') {
            await vi.waitFor(() => expect(notices()).toHaveLength(1));
            expect(screen.findByTestId('session.exchange-check-in.continue')).not.toBeNull();
        } else {
            await act(async () => { await new Promise<void>(resolve => setTimeout(resolve, 0)); });
            expect(notices()).toHaveLength(0);
        }
    });

    it('sends a promoted Side Question follow-up to the same attached Run', async () => {
        const { buildExpressionAttachment } = await import('@/components/expressions/expressionChoice');
        const expression = buildExpressionAttachment({
            kind: 'pack_asset', packId: 'launch-crew', assetId: 'ship-it', version: '2', label: 'Ship it',
        }, 'Sticker');
        runState = createRun({ intent: 'side_question', promoted: true, retentionPolicy: 'resumable',
            status: 'succeeded', finishedAtMs: 2, lifecycle: { v: 1, state: 'recoverable_with_input' } });
        publishMarker('succeeded');
        const prompt = 'Explain the next line';
        const { writeExistingSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        writeExistingSessionDraft({
            scope: { serverId, accountId: 'account-1' },
            sessionId: 's1',
            runId: 'run_1',
            patch: { text: prompt, attachments: [expression] },
        });
        await mount(); await loaded();
        await vi.waitFor(() => expect(readComposerText(screen.findByType(AgentInput))).toBe(prompt));
        expect(Reflect.get(composer()[0]!.props, 'expressionAttachmentDelivery')).toBe('unavailable');
        await act(async () => screen.findByType(AgentInput).props.onSend({ inputTextOverride: prompt }));
        await vi.waitFor(() => expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_SEND)).toHaveLength(1));
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_SEND)[0]?.[1]).toMatchObject({
            runId: runState.runId,
            message: prompt,
            resume: true,
            delivery: 'prompt',
            structuredInput: { v: 1, composerAttachments: [expression] },
        });
        expect(home.requests.filter(request => request.method === 'POST' && request.path.includes('/pending'))).toEqual([]);
    });
    it('shows a background Run at work as soon as it took the next message', async () => {
        runState = liveRun({ turnInFlight: false });
        await mount({ sessionId: null, workspace: { machineId: 'm1' } });
        await loaded();
        expect(info().run.turnInFlight).toBe(false);
        sendReply = async () => { runState = liveRun({ turnInFlight: true }); return { ok: true }; };
        const input = screen.findAllByTestId('new-session-composer-input').find(node => typeof node.props.onChangeText === 'function')!;
        await act(async () => { input.props.onChangeText('And the credit notes'); });
        await screen.pressByTestIdAsync('new-session-composer-send');
        // No push from the computer arrives in this case: the answer to the send is the signal.
        await vi.waitFor(() => expect(info().run.turnInFlight).toBe(true));
    });
    it.each([
        { busy: false, pickerChoice: null, delivery: 'prompt' },
        { busy: true, pickerChoice: null, delivery: 'prompt' },
        { busy: true, pickerChoice: null, delivery: 'steer_if_supported' },
        { busy: true, pickerChoice: 'send_now', delivery: 'interrupt' },
        { busy: true, pickerChoice: 'steer_now', delivery: 'steer' },
    ])('reads and replies to a detached Run through its exact Machine ($busy, $pickerChoice)', async ({ busy, pickerChoice, delivery }) => {
        runState = liveRun({ turnInFlight: busy, ...(busy ? { runClass: 'bounded', retentionPolicy: 'ephemeral' } : {}) });
        const strictSteeringRefusal = pickerChoice === 'steer_now';
        const refusalMessage = 'This agent cannot steer the active turn';
        let refusals = strictSteeringRefusal ? 1 : 0;
        sendReply = async input => {
            if (runState.turnInFlight && input.localInputId) {
                return { ok: false, errorCode: 'execution_run_busy', error: 'Run is busy' };
            }
            return refusals-- > 0
                ? { ok: false, errorCode: 'execution_run_steer_unsupported', error: refusalMessage }
                : { ok: true };
        };
        latestToolResult = { text: 'The selected line is safe.' };
        await mount({ sessionId: null, workspace: { machineId: 'm1' } });
        await loaded();
        await act(async () => {
            getStorage().setState(state => ({
                settings: { ...state.settings, sessionMessageSendMode: 'server_pending',
                    sessionBusySteerSendPolicy: delivery === 'steer_if_supported' ? settingsDefaults.sessionBusySteerSendPolicy : 'server_pending' },
            }));
        });
        expect(info().run.runId).toBe('run_1');
        expect(boundary.requests.some(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET && request.targetId === 'm1')).toBe(true);
        if (pickerChoice) await selectRunDelivery(pickerChoice);
        const input = screen.findAllByTestId('new-session-composer-input').find(node => typeof node.props.onChangeText === 'function')!;
        await act(async () => { input.props.onChangeText('Explain the next line'); });
        await screen.pressByTestIdAsync('new-session-composer-send');
        await vi.waitFor(() => expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_SEND)).toHaveLength(1));
        const reply = ExecutionRunSendRequestSchema.parse(calls(SESSION_RPC_METHODS.EXECUTION_RUN_SEND)[0]?.[1]);
        expect(reply.message).toBe('Explain the next line');
        expect(reply.delivery).toBe(delivery);
        if (strictSteeringRefusal) {
            await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledWith('common.error', refusalMessage));
            expect(readComposerText(screen.findByType(AgentInput))).toBe('Explain the next line');
            expect(info().run.turnInFlight).toBe(true);
            // The refused message still waits here with its own choice.
            await screen.pressByTestIdAsync('new-session-composer-send');
            await vi.waitFor(() => expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_SEND)).toHaveLength(2));
            expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_SEND)[1]?.[1]).toMatchObject({ message: 'Explain the next line', delivery: 'steer' });
            return;
        }
        await vi.waitFor(() => expect(readComposerText(screen.findByType(AgentInput))).toBe(''));
        await act(async () => { input.props.onChangeText('And the following line?'); });
        await screen.pressByTestIdAsync('new-session-composer-send');
        await vi.waitFor(() => expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_SEND)).toHaveLength(2));
        // A choice counts for the message it was made for; the next one follows the setting.
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_SEND)[1]?.[1]).toMatchObject({ delivery: pickerChoice ? 'prompt' : delivery });
        const inputIds = calls(SESSION_RPC_METHODS.EXECUTION_RUN_SEND).map(([, payload]) => ExecutionRunSendRequestSchema.parse(payload).localInputId);
        if (busy) {
            expect(inputIds).toEqual([undefined, undefined]);
        } else {
            expect(inputIds.every(id => typeof id === 'string' && id.length > 0)).toBe(true);
            expect(new Set(inputIds).size).toBe(2);
        }
        expect(boundary.requests.filter(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_SEND)
            .every(request => request.targetId === 'm1')).toBe(true);
        expect(httpReads.filter(request => request.path.includes('/sessions/'))).toEqual([]);
    });
    it.each([
        { reason: 'machine_unavailable', message: 'errors.daemonUnavailableBody' },
        { reason: 'access_denied', message: 'errors.permissionDenied' },
    ])('shows $reason on the detached Run Stop and composer', async ({ reason, message }) => {
        runState = liveRun();
        const refusal = {
            ok: false,
            errorCode: 'RPC_FORBIDDEN',
            error: 'Forbidden',
            failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: reason, httpStatus: 403 },
        };
        stopReply = async () => refusal;
        sendReply = async () => refusal;
        await mount({ sessionId: null, workspace: { machineId: 'm1' } });
        await loaded();

        await menu();
        await screen.pressByTestIdAsync('session-run-details-stop');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(message));
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_STOP)).toHaveLength(1);
        expect(calls(RPC_METHODS.STOP_SESSION)).toHaveLength(0);

        const input = screen.findAllByTestId('new-session-composer-input').find(node => typeof node.props.onChangeText === 'function')!;
        await act(async () => { input.props.onChangeText('Explain the next line'); });
        await screen.pressByTestIdAsync('new-session-composer-send');
        await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledWith('common.error', message));
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_SEND)).toHaveLength(1);
        expect(readComposerText(screen.findByType(AgentInput))).toBe('Explain the next line');
    });

    describe('Run controls during a Home outage', () => {
        async function cutHome() {
            const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
            const { apiSocket } = await import('@/sync/api/session/apiSocket');
            let online = false;
            setRuntimeFetch(async (input, init) => {
                if (!online && new URL(String(input)).origin === home.homes.home!.serverUrl) {
                    throw new TypeError('Failed to fetch');
                }
                return home.fetch(input, init);
            });
            await act(async () => { await apiSocket.recheckHome(); });
            await vi.waitFor(() => expect(getStorage().getState().endpointStatus).toBe('offline'));
            return async () => {
                online = true;
                await act(async () => { await apiSocket.recheckHome(); });
            };
        }

        it('keeps detached history and names the Home outage when Delete cannot reach it', async () => {
            runState = liveRun({ status: 'cancelled' });
            await mount({ sessionId: null, workspace: { machineId: 'm1' } });
            await loaded(); await menu();
            vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
            await cutHome();
            await screen.pressByTestIdAsync('session-run-details-delete');
            await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledWith(
                'common.error', 'settingsPlugins.targetSelection.unreachableThisHome',
            ));
            expect(info().run).toEqual(runState);
            expect(calls('session.delete')).toEqual([]);
        });

        it.each(['detached', 'attached'] as const)('leaves the %s Run draft after two offline presses and sends once on manual retry', async scope => {
            const detached = scope === 'detached';
            runState = detached ? liveRun({ turnInFlight: true }) : createRun({
                intent: 'side_question', promoted: true, retentionPolicy: 'resumable',
                status: 'succeeded', finishedAtMs: 2, lifecycle: { v: 1, state: 'recoverable_with_input' },
            });
            if (!detached) publishMarker('succeeded');
            await mount(detached ? { sessionId: null, workspace: { machineId: 'm1' } } : {});
            await loaded();
            const inputId = detached ? 'new-session-composer-input' : 'session-composer-input';
            const sendId = detached ? 'new-session-composer-send' : 'session-composer-send';
            const input = screen.findAllByTestId(inputId).find(node => typeof node.props.onChangeText === 'function')!;
            const draft = 'Explain the next line';
            await act(async () => input.props.onChangeText(draft));

            const restoreHome = await cutHome();
            const reason = 'settingsPlugins.targetSelection.unreachableThisHome';
            const delivered = () => calls(SESSION_RPC_METHODS.EXECUTION_RUN_SEND).map(([, request]) => request);
            for (let press = 1; press <= 2; press += 1) {
                await screen.pressByTestIdAsync(sendId);
                await vi.waitFor(() => expect(vi.mocked(Modal.alert).mock.calls.map(([, message]) => message)).toEqual(Array(press).fill(reason)));
                expect(readComposerText(screen.findByType(AgentInput))).toBe(draft);
            }
            await restoreHome();
            expect(delivered()).toEqual([]);
            expect(readComposerText(screen.findByType(AgentInput))).toBe(draft);
            await screen.pressByTestIdAsync(sendId);
            await vi.waitFor(() => expect(readComposerText(screen.findByType(AgentInput))).toBe(''));
            expect(delivered()).toEqual([expect.objectContaining({ message: draft })]);
        });

        it.each(['detached', 'attached'] as const)('keeps Stop available on the %s Run and stops only on manual retry', async scope => {
            runState = liveRun();
            stopReply = async () => { runState = liveRun({ status: 'cancelled' }); return { ok: true }; };
            await mount(scope === 'detached' ? { sessionId: null, workspace: { machineId: 'm1' } } : {});
            await loaded();
            const restoreHome = await cutHome();

            await menu();
            await screen.pressByTestIdAsync('session-run-details-stop');
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('settingsPlugins.targetSelection.unreachableThisHome'));
            expect(info().stopAction?.stopping).toBe(false);
            expect(calls(RPC_METHODS.STOP_SESSION)).toEqual([]);
            await restoreHome();
            expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_STOP)).toEqual([]);
            expect(info().run.status).toBe('running');
            await menu();
            await screen.pressByTestIdAsync('session-run-details-stop');
            await vi.waitFor(() => expect(info().run.status).toBe('cancelled'));
            expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_STOP)).toHaveLength(1);
        });
    });

    it('steers a busy Run from the App through Action and the runtime', async () => {
        const { ExecutionRunHostBridge } = await import('../../../../../../cli/src/agent/runtime/bridges/executionRun/ExecutionRunHostBridge');
        const { startExecutionRun } = await import('../../../../../../cli/src/agent/runtime/bridges/executionRun/startExecutionRun');
        const { createTestExecutionRunHostRuntime } = await import('../../../../../../cli/src/agent/runtime/bridges/executionRun/testkit/runtime');
        const firstInput = createDeferred<void>();
        const turn = createDeferred<void>();
        const steered: string[] = [];
        const { runtime } = createTestExecutionRunHostRuntime({
            sendPrompt: () => { firstInput.resolve(); },
            waitForTurnCompletion: () => turn.promise,
            sendSteerPrompt: (_runtimeId, message) => { steered.push(message); },
            cancel: () => { turn.resolve(); },
        });
        const sendAcp = async () => {};
        const bridge = new ExecutionRunHostBridge({
            parentProvider: 'codex', cwd: process.cwd(), sendAcp,
        });
        const host = bridge as unknown as Pick<Parameters<typeof startExecutionRun>[0],
            'runs' | 'controllers' | 'enqueueMarkerWrite' | 'writeActivityMarker' | 'finishRun' | 'executeBoundedRun' | 'voiceAgentManager'>;
        onTestFinished(async () => {
            turn.resolve();
            await bridge.dispose();
        });
        const { runId } = await startExecutionRun({
            params: { sessionId: null, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
                instructions: 'Start working', permissionMode: 'read_only', retentionPolicy: 'resumable',
                runClass: 'long_lived', ioMode: 'streaming' },
            parentProvider: 'codex', sendAcp, streamedTranscriptSession: null,
            createRuntime: () => ({
                ...runtime,
                interaction: {
                    kind: 'retained_agent_session.v1',
                    capabilities: { open: ['create'], delivery: ['newTurn', 'steer'], cancel: true },
                },
            }),
            getNowMs: Date.now, budgetRegistry: null,
            runs: host.runs, controllers: host.controllers,
            enqueueMarkerWrite: host.enqueueMarkerWrite.bind(host), writeActivityMarker: host.writeActivityMarker.bind(host),
            finishRun: host.finishRun.bind(host), executeBoundedRun: host.executeBoundedRun.bind(host),
            send: bridge.send.bind(bridge), voiceAgentManager: host.voiceAgentManager,
        });
        await firstInput.promise;
        runState = ExecutionRunPublicStateSchema.parse(bridge.getPublic(runId));
        expect(runState.turnInFlight).toBe(true);
        sendReply = ({ runId, ...input }) => bridge.send(runId, input);

        await mount({ runId, sessionId: null, workspace: { machineId: 'm1' } });
        await loaded();
        await selectRunDelivery('steer_now');
        const prompt = 'Check the following line as well';
        const input = screen.findAllByTestId('new-session-composer-input').find(node => typeof node.props.onChangeText === 'function')!;
        await act(async () => input.props.onChangeText(prompt));
        await screen.pressByTestIdAsync('new-session-composer-send');
        await vi.waitFor(() => expect(steered).toEqual([prompt]));
        expect(ExecutionRunSendRequestSchema.parse(calls(SESSION_RPC_METHODS.EXECUTION_RUN_SEND)[0]?.[1]).delivery).toBe('steer');
        expect(bridge.getPublic(runId)?.turnInFlight).toBe(true);
        await vi.waitFor(() => expect(readComposerText(screen.findByType(AgentInput))).toBe(''));
    });
    it.each([
        { scope: 'detached', frame: { vendorGot: ['/compact'] } },
        { scope: 'attached', frame: { vendorGot: ['/clear'] } },
    ] as const)('keeps a refused special command in the $scope Run composer', async ({ scope, frame }) => {
        const [command] = frame.vendorGot;
        const detached = scope === 'detached';
        runState = liveRun({ intent: 'agent', turnInFlight: false });
        await mount(detached ? { sessionId: null, workspace: { machineId: 'm1' } } : {});
        await loaded();

        const inputId = detached ? 'new-session-composer-input' : 'session-composer-input';
        const sendId = detached ? 'new-session-composer-send' : 'session-composer-send';
        const sent = () => detached
            ? calls(SESSION_RPC_METHODS.EXECUTION_RUN_SEND).map(([, request]) => ExecutionRunSendRequestSchema.parse(request).message)
            : sentMessages.map(entry => typeof entry === 'object' && entry !== null && 'message' in entry ? entry.message : undefined);
        const pressSend = async (text: string) => {
            const input = screen.findAllByTestId(inputId).find(node => typeof node.props.onChangeText === 'function')!;
            await act(async () => input.props.onChangeText(text));
            await screen.pressByTestIdAsync(sendId);
        };
        // Prove ordinary input reaches this same Run before trying the command.
        await pressSend('Continue this conversation');
        await vi.waitFor(() => expect(sent()).toHaveLength(1));

        await pressSend(command);
        const refusal = () => screen.findByTestId('execution-run-first-send-error');
        await vi.waitFor(() => expect(refusal() !== null || sent().length > 1).toBe(true));
        expect(sent()).toHaveLength(1);
        expect(refusal()).not.toBeNull();
        expect(readComposerText(screen.findByType(AgentInput))).toBe(command);

        const prose = `${command} in this conversation`;
        await pressSend(prose);
        await vi.waitFor(() => expect(sent()).toEqual(['Continue this conversation', prose]));
        expect(refusal()).toBeNull();

        const { requestRegisteredComposerSubmit } = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
        const ref = screen.findByType(AgentInput).props.composerRef!;
        await act(async () => {
            const submission = requestRegisteredComposerSubmit({
                ref, scope: { serverId, accountId: 'account-1' },
                options: { inputTextOverride: command, preserveDraft: true },
            });
            expect(submission).not.toBeNull();
            await submission;
        });
        await vi.waitFor(() => expect(sent()).toEqual(['Continue this conversation', prose, command]));
        expect(refusal()).toBeNull();
    });

    it('keeps the detached Run composer Unicode-only while sending ordinary text to the exact Run', async () => {
        runState = liveRun();
        await mount({ sessionId: null, workspace: { machineId: 'm1' } });
        await loaded();
        expect(Reflect.get(composer()[0]!.props, 'expressionAttachmentDelivery')).toBe('unavailable');

        const input = screen.findAllByTestId('new-session-composer-input')
            .find(node => typeof node.props.onChangeText === 'function')!;
        await act(async () => { input.props.onChangeText('Explain the current Run'); });
        await screen.pressByTestIdAsync('new-session-composer-send');
        await vi.waitFor(() => expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_SEND)).toHaveLength(1));

        expect(ExecutionRunSendRequestSchema.parse(calls(SESSION_RPC_METHODS.EXECUTION_RUN_SEND)[0]?.[1])).toMatchObject({
            runId: 'run_1',
            message: 'Explain the current Run',
            localInputId: expect.any(String),
        });
    });
    it('names the detached Run reply control Send', async () => {
        runState = liveRun();
        await mount({ sessionId: null, workspace: { machineId: 'm1' } });
        await loaded();
        const submit = screen.findAllHostsByTestId('new-session-composer-send')[0];
        expect(submit?.props.accessibilityLabel ?? submit?.props['aria-label']).toBe('common.send');
    });

    it.each([
        { selected: 'account', target: { kind: 'profile', profileId: 'limit-account' }, name: 'Work account' },
        { selected: 'pool', target: { kind: 'group', groupId: 'limit-pool', profileId: null }, name: 'Daily pool' },
        { selected: 'public only', target: undefined, name: null },
    ])('renders the waiting Run recovery card for $selected', async ({ selected, target, name }) => {
        const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        getStorage().setState(state => ({
            profile: { ...state.profile,
                connectedAccountsV4: [{ ref: { service, accountId: 'limit-account' }, displayName: 'Work account',
                    status: 'connected', authenticationModeId: 'manual', revisionSemantics: 'revisioned',
                    credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: false, configurationRevision: null, scopes: [] }],
                connectedAccountGroupsV4: [QualifiedConnectedAccountGroupV4Schema.parse({
                    v: 1, ref: { service, groupId: 'limit-pool' }, incarnation: 'pool-incarnation', displayName: 'Daily pool',
                    policy: {}, generation: 1, runtimeStateRevision: 0, createdAt: 1, updatedAt: 1,
                    activeConnectedAccountId: 'limit-account',
                })],
            },
        }));
        const attached = selected === 'pool';
        const waitingRun = liveRun({ usageLimitRecovery: {
            status: 'waiting', reason: 'usage_limit', resetAtMs: null, nextCheckAtMs: Date.now() + 60_000,
        } });
        runState = attached ? liveRun() : waitingRun;
        getReply = async () => ({ ...wireResult(),
            ...(runState.usageLimitRecovery && target
                ? { usageLimitRecoveryTarget: { ...target, serviceId: 'happier.agent.codex/openai-codex' } } : {}),
        });
        await (attached ? mount() : mount({ sessionId: null, workspace: { machineId: 'm1' } }));
        await loaded();
        const pushState = () => act(async () => notifyExecutionRunActivityFromUpdate(serverId, {
            type: 'execution-run-updated', sessionId: 's1', run: runState,
        }));
        if (attached) {
            runState = waitingRun;
            await pushState();
        }
        const text = () => screen.getTextContent();
        if (name) await vi.waitFor(() => expect(text()).toContain(name));
        else expect(text()).not.toContain('session.usageLimitRecovery.banner.accountReached');
        expect(text()).toContain('session.usageLimitRecovery.banner.waitingTitle');
        expect(text()).not.toContain('limit-account');
        expect(text()).not.toContain('limit-pool');
        if (attached) {
            runState = liveRun();
            await pushState();
            expect(text()).not.toContain('Daily pool');
        }
    });

    it.each([
        { helper: 'in a worktree of its own', rootPath: '/worktrees/calm-otter', shown: true },
        { helper: 'in the folder of its lead', rootPath: '/repo/', shown: false },
    ])('says where the edits of a helper land when it works $helper', async ({ rootPath, shown }) => {
        runState = liveRun({ workspace: { serverId, workspaceId: 'helper-folder', machineId: 'm1', rootPath } });
        await mount();
        await loaded();
        expect(screen.getTextContent().includes('calm-otter')).toBe(shown);
        // Live updates leave the folder out: it stays on the page the person already reads.
        const { workspace: _workspace, ...pushed } = liveRun({ turnInFlight: true });
        await act(async () => notifyExecutionRunActivityFromUpdate(serverId, { type: 'execution-run-updated', sessionId: 's1', run: pushed }));
        expect(info().run.turnInFlight).toBe(true);
        expect(screen.getTextContent().includes('calm-otter')).toBe(shown);
        await menu();
        expect(screen.findAllByTestId('session-run-menu-fact-folder').length > 0).toBe(shown);
        expect(screen.getTextContent().includes('/worktrees/calm-otter')).toBe(shown);
    });

    it('shows the provider rate limit and scheduled retry in detached Run details', async () => {
        runState = liveRun({ usageLimitRecovery: {
            status: 'waiting', reason: 'rate_limit', resetAtMs: null, nextCheckAtMs: Date.now() + 60_000,
        } });
        await mount({ sessionId: null, workspace: { machineId: 'm1' } });
        await loaded();
        expect(screen.getTextContent()).toContain('session.usageLimitRecovery.banner.waitingTitle');
        expect(screen.getTextContent()).toContain('session.usageLimitRecovery.banner.retryAt');
    });

    it('renders and pages detached Run rows in the shared transcript beside its separate answer', async () => {
        recyclerBoundary.measured = true;
        runState = liveRun();
        latestToolResult = 'The Run answer';
        const row = (seq: number, messageRole: string, data: Record<string, unknown>) => ({
            id: `row-${seq}`, seq, localId: `row-${seq}`, messageRole, createdAt: seq * 100,
            content: { t: 'plain', v: {
                role: 'agent', content: { type: 'acp', agentId: 'codex', data }, meta: { source: 'cli' },
            } },
        });
        getReply = async input => ({
            ...wireResult(),
            ...(input.transcript ? { transcript: input.transcript.beforeSeq === 2 ? {
                messages: [row(1, 'event', { type: 'tool-call', callId: 'fixture-call', name: 'Bash', input: { command: 'pwd' } })],
                hasMore: false, nextBeforeSeq: null,
            } : {
                messages: [row(2, 'event', { type: 'tool-result', callId: 'fixture-call', output: '/fixture' }),
                    row(3, 'event', { type: 'event', id: 'notice-1',
                        data: { type: 'message', message: 'Guardian notice fixture' } }),
                    { id: 'input:run-workflow', seq: 4, localId: 'run-workflow', messageRole: 'user', createdAt: 400,
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Read the next page' },
                            meta: { executionRunInputActor: { actorKind: 'workflow', runId: 'workflow-run' } } } } }],
                hasMore: true, nextBeforeSeq: 2,
            } } : {}),
        });
        await mount({ sessionId: null, workspace: { machineId: 'm1' } });
        await loaded();
        const transcript = screen.findByType(ChainTranscriptList);
        expect(transcript.props.messages).toEqual([
            expect.objectContaining({ kind: 'agent-event', event: { type: 'message', message: 'Guardian notice fixture' } }),
            expect.objectContaining({ kind: 'user-text', text: 'Read the next page' }),
        ]);
        await act(async () => {
            expect(await transcript.props.loadOlder()).toMatchObject({ loaded: 1, hasMore: false });
        });
        expect(screen.findByType(ChainTranscriptList).props.messages).toEqual([
            expect.objectContaining({ kind: 'tool-call', tool: expect.objectContaining({ result: '/fixture' }) }),
            expect.objectContaining({ kind: 'agent-event', event: { type: 'message', message: 'Guardian notice fixture' } }),
            expect.objectContaining({ kind: 'user-text', text: 'Read the next page' }),
        ]);
        const workflowMessage = screen.findByType(ChainTranscriptList).props.messages.find(
            (message: { realID?: string }) => message.realID === 'input:run-workflow');
        expect(screen.findHostByTestId(`transcript-provenance-attribution:${workflowMessage.id}`)?.props.accessibilityLabel)
            .toBe('message.provenanceFrom(source=message.provenanceWorkflow)');
        await screen.pressByTestIdAsync('session-run-details-latest-tool-result-raw-toggle');
        expect(screen.findByTestId('session-run-details-latest-tool-result-raw')?.props.children)
            .toBe(JSON.stringify('The Run answer'));
    });

    it('shows a newly settled detached reply in the open inspector after the exact Machine Socket.IO hint', async () => {
        const previousReply = 'The previous reply';
        const newReply = 'The new reply from the settled input';
        const occurrenceId = 'retained-run-occurrence';
        runState = liveRun({
            inputTurns: { occurrenceId, last: {
                turnId: 'previous-turn', inputIds: ['previous-input'], state: 'completed',
                result: { kind: 'text', value: previousReply },
            } },
        });
        latestToolResult = previousReply;
        await mount({ sessionId: null, workspace: { machineId: 'm1' } });
        await loaded();
        act(() => screen.pressByTestId('session-run-details-latest-tool-result-raw-toggle'));
        const displayedResult = () => screen.findByTestId('session-run-details-latest-tool-result-raw')?.props.children;
        expect(displayedResult()).toBe(JSON.stringify(previousReply));

        const accountSocket = boundary.accountSockets.find(socket =>
            socket.serverUrl === home.homes.home!.serverUrl && socket.isConnected());
        expect(accountSocket, 'the active Home sync Socket.IO connection').toBeDefined();
        // The native host changed its durable result while this inspector stayed open.
        latestToolResult = newReply;
        runState = liveRun({
            inputTurns: { occurrenceId, last: {
                turnId: 'next-turn', inputIds: ['next-input'], state: 'completed',
                result: { kind: 'text', value: newReply },
            } },
        });
        const getCount = calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET).length;
        act(() => {
            accountSocket!.trigger('ephemeral', { type: 'execution-run-updated', machineId: 'm1', runId: 'another-run' });
            accountSocket!.trigger('ephemeral', { type: 'execution-run-updated', machineId: 'another-machine', runId: 'run_1' });
        });
        expect(displayedResult()).toBe(JSON.stringify(previousReply));
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET)).toHaveLength(getCount);

        act(() => {
            accountSocket!.trigger('ephemeral', { type: 'execution-run-updated', machineId: 'm1', runId: 'run_1' });
        });
        await vi.waitFor(() => expect(displayedResult(), 'the reply displayed in the open Run Details')
            .toBe(JSON.stringify(newReply)), { timeout: 5_000 });
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET).slice(getCount)).toEqual([
            [SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId: 'run_1', includeStructured: true, transcript: {} }],
        ]);
    });

    describe('an Agent asks to answer its own helper', () => {
        const requestId = 'birch-permission';
        const question = "printf 'two' > birch-2.txt";
        const openQuestion = { kind: 'permission_required' as const, requestIds: [requestId] };
        const helper = { display: { title: 'Birch helper' } };

        async function askToAnswer(answer: Readonly<Record<string, unknown>>, surface: 'card' | 'page' = 'card') {
            const { ApprovalPromptCard } = await import('@/components/tools/shell/approvals/ApprovalPromptCard');
            const { ApprovalDetailScreen } = await import('@/components/approvals/ApprovalDetailScreen');
            const { ApprovalRequestV2Schema } = await import('@happier-dev/protocol/approvals/approvalRequestV1');
            const { buildApprovalRequestArtifactHeaderV1 } = await import('@happier-dev/protocol/approvals/approvalArtifactHeaderV1');
            const { buildApprovalPreviewSummary } = await import('@happier-dev/protocol/actions/actionExecutor');
            const { createInboxApprovalArtifactFixture } = await import('@/dev/testkit/fixtures/inboxFixtures');
            const actionId = 'execution.run.permission.respond';
            const actionArgs = { runId: runState.runId, requestId, ...answer };
            const approval = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
                createdBy: { surface: 'session_agent', agentId: 'claude', sessionId: 's1' }, requestedSurface: 'agent',
                actionId, actionArgs, summary: buildApprovalPreviewSummary(getActionSpec(actionId), actionArgs),
                executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', actionId,
                    requestId: 'approval-invocation', serverId, serverIdentityId: 'srv_run_details_' + sequence, machineId: 'm1', sessionId: 's1',
                    caller: { kind: 'session', sessionId: 's1', starterDepth: 0, turnDepth: 0 },
                    target: { kind: 'machine', machineId: 'm1' } } });
            const artifact = { ...createInboxApprovalArtifactFixture({ id: 'answer-helper', sourceServerId: serverId }),
                header: buildApprovalRequestArtifactHeaderV1(approval), body: JSON.stringify(approval), title: approval.summary };
            getStorage().setState({ artifacts: { [artifact.id]: artifact } });
            screen = await renderScreen(surface === 'page' ? <ApprovalDetailScreen artifactId={artifact.id} />
                : <AppSessionTranscriptSourceProvider sessionId="s1" serverId={serverId}>
                    <ApprovalPromptCard artifact={artifact} approval={approval} sessionId="s1" chrome="inline" />
                </AppSessionTranscriptSourceProvider>);
        }

        it.each([
            { answer: { approved: true }, title: 'approvals.helperQuestion.allowTitle(agent=Claude,helper=Birch helper)' },
            { answer: { approved: false }, title: 'approvals.helperQuestion.denyTitle(agent=Claude,helper=Birch helper)' },
        ])('says who wants what for the open question ($answer.approved)', async ({ answer, title }) => {
            runState = liveRun({ ...helper, attention: openQuestion });
            getReply = async () => ({ ...wireResult(), permissionOffers: [
                { requestId: 'other-permission', tool: 'Bash', arguments: { command: 'other command' }, createdAt: 1 },
                { requestId, tool: 'Bash', arguments: { command: question }, createdAt: 2 },
            ] });
            await askToAnswer(answer);
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(title));
            const text = screen.getTextContent();
            expect(text).toContain(question);
            expect(text).not.toContain('other command');
            expect(text).not.toContain(requestId);
            expect(text).not.toContain(runState.runId);
            expect(screen.findByTestId('approval-prompt-approve')).not.toBeNull();
            // "Always" says it reaches every helper of this Session, before it is chosen.
            await screen.pressByTestIdAsync('approvals.session-consent:always');
            expect(screen.getTextContent()).toContain('sessionRemotePermissionGrants.consent.helperAnswersDescription(agent=Claude)');
        });

        it.each([
            { closed: 'answered', run: () => liveRun(helper), message: 'approvals.helperQuestion.answered' },
            { closed: 'ended', run: () => createRun({ ...helper, status: 'succeeded', finishedAtMs: 2 }), message: 'approvals.helperQuestion.ended' },
        ])('offers only to close the card once the question is $closed', async ({ run, message }) => {
            runState = run();
            for (const surface of ['card', 'page'] as const) {
                await askToAnswer({ approved: true }, surface);
                await vi.waitFor(() => expect(screen.getTextContent()).toContain(message));
                const prefix = surface === 'card' ? 'approval-prompt-' : 'approvals.';
                expect(screen.getTextContent()).toContain('approvals.helperQuestion.closedTitle(agent=Claude,helper=Birch helper)');
                expect(screen.findByTestId(`${prefix}approve`)).toBeNull();
                expect(screen.findByTestId('approvals.session-consent')).toBeNull();
                expect(screen.findByTestId(`${prefix}reject`)).not.toBeNull();
                expect(screen.getTextContent()).toContain('approvals.dismiss');
                expect(screen.findByTestId('approvals.status'), 'no open approval beside "nothing is left to do"').toBeNull();
                await screen.unmount();
            }
        });

        it('closes the card when the person answers the question while it is open', async () => {
            runState = liveRun({ ...helper, attention: openQuestion });
            getReply = async () => ({ ...wireResult(), permissionOffers: runState.attention
                ? [{ requestId, tool: 'Bash', arguments: { command: question }, createdAt: 2 }] : [] });
            await askToAnswer({ approved: true });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(question));
            runState = liveRun(helper);
            await act(async () => notifyExecutionRunActivity({ machineId: 'm1', serverId }, { runId: 'run_1' }));
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('approvals.helperQuestion.answered'));
            expect(screen.getTextContent()).not.toContain(question);
            expect(screen.findByTestId('approval-prompt-approve')).toBeNull();
        });

        it.each([
            { unknown: 'cannot be read', run: () => liveRun(helper), reply: async () => ({ ok: false, error: 'host_unavailable' }) },
            { unknown: 'is not live on its computer', run: () => liveRun({ ...helper, lifecycle: { v: 1, state: 'recovering' } }), reply: undefined },
            { unknown: 'still waits without its details', run: () => liveRun({ ...helper, attention: openQuestion }), reply: undefined },
        ])('keeps the request answerable while the helper $unknown', async ({ run, reply }) => {
            runState = run();
            if (reply) getReply = reply;
            await askToAnswer({ approved: true });
            await vi.waitFor(() => expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET).length).toBeGreaterThan(0));
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
            expect(screen.getTextContent()).not.toContain('approvals.helperQuestion');
            expect(screen.findByTestId('approval-prompt-approve')?.props.disabled).not.toBe(true);
            expect(screen.findByTestId('approval-prompt-reject')).not.toBeNull();
        });
    });

    it('receives each committed detached transcript row while its Run is still active', async () => {
        runState = liveRun({ turnInFlight: true });
        const messages = ['The first saved step'];
        getReply = async () => ({ ...wireResult(), transcript: {
            messages: messages.map((message, index) => ({
                id: `row-${index + 1}`, seq: index + 1, localId: `row-${index + 1}`, messageRole: 'event', createdAt: index + 1,
                content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'codex',
                    data: { type: 'event', id: `step-${index + 1}`, data: { type: 'message', message } },
                }, meta: { source: 'cli' } } },
            })), hasMore: false, nextBeforeSeq: null,
        } });
        await mount({ sessionId: null, workspace: { machineId: 'm1' } });
        await loaded();
        const visibleSteps = () => screen.findByType(ChainTranscriptList).props.messages.map(
            (row: { event: { message: string } }) => row.event.message);
        expect(visibleSteps()).toEqual(messages);
        const accountSocket = boundary.accountSockets.find(socket =>
            socket.serverUrl === home.homes.home!.serverUrl && socket.isConnected());
        expect(accountSocket).toBeDefined();
        const hint = (runId: string) => accountSocket!.trigger('ephemeral', {
            type: EXECUTION_RUN_MACHINE_TRANSCRIPT_UPDATED_TYPE_V1, machineId: 'm1', runId,
        });
        const detailReads = () => calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET).length;
        expect(detailReads()).toBe(1);
        for (const step of ['Second saved step', 'Third saved step', 'Fourth saved step']) {
            messages.push(step);
            await act(async () => hint('another-run'));
            expect(detailReads()).toBe(messages.length - 1);
            await act(async () => hint('run_1'));
            await vi.waitFor(() => expect(visibleSteps()).toEqual(messages));
            expect(detailReads()).toBe(messages.length);
            expect(info().run).toMatchObject({ status: 'running', turnInFlight: true });
        }

        const readsBeforeBurst = detailReads();
        const readJournal = getReply;
        const firstRead = createDeferred<void>();
        const trailingRead = createDeferred<void>();
        getReply = async input => {
            const snapshot = await readJournal(input);
            await (detailReads() === readsBeforeBurst + 1 ? firstRead.promise : trailingRead.promise);
            return snapshot;
        };
        try {
            messages.push('Step captured by the slow read');
            const firstSnapshot = [...messages];
            await act(async () => hint('run_1'));
            await vi.waitFor(() => expect(detailReads()).toBe(readsBeforeBurst + 1));
            await act(async () => {
                for (let index = 0; index < 10; index++) {
                    messages.push(`Step committed during the slow read ${index}`);
                    hint('run_1');
                }
            });
            expect(detailReads()).toBe(readsBeforeBurst + 1);
            await act(async () => firstRead.resolve());
            await vi.waitFor(() => {
                expect(visibleSteps()).toEqual(firstSnapshot);
                expect(detailReads()).toBe(readsBeforeBurst + 2);
            });
            await act(async () => trailingRead.resolve());
            await vi.waitFor(() => expect(visibleSteps()).toEqual(messages));
            expect(detailReads()).toBe(readsBeforeBurst + 2);
        } finally {
            firstRead.resolve();
            trailingRead.resolve();
        }
    });

    it('reads a retained detached Run only while its Details panel is presented', async () => {
        runState = liveRun();
        latestToolResult = 'Reply before switching tabs';
        const panel = (isActive: boolean) => <RetainedPanelSurface isActive={isActive} mode="flow">
            <SessionExecutionRunDetailsView sessionId={null} serverId={serverId} runId="run_1" presentation="panel"
                workspace={{ machineId: 'm1', cwd: '/repo' }} />
        </RetainedPanelSurface>;
        screen = await renderScreen(panel(true));
        await loaded();
        await screen.pressByTestIdAsync('session-run-details-latest-tool-result-raw-toggle');
        const composerInput = screen.findAllByTestId('new-session-composer-input')
            .find(node => typeof node.props.onChangeText === 'function')!;
        await act(async () => { composerInput.props.onChangeText('My unfinished follow-up'); });
        const accountSocket = boundary.accountSockets.find(socket =>
            socket.serverUrl === home.homes.home!.serverUrl && socket.isConnected());
        expect(accountSocket).toBeDefined();
        const hint = () => accountSocket!.trigger('ephemeral', {
            type: 'execution-run-updated', machineId: 'm1', runId: 'run_1',
        });
        const displayedResult = () => screen.findByTestId('session-run-details-latest-tool-result-raw')?.props.children;
        const getCount = () => calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET).length;
        expect(getCount()).toBe(1);
        await screen.update(panel(false));
        for (const reply of ['First hidden reply', 'Second hidden reply', 'Latest hidden reply']) {
            latestToolResult = reply;
            await act(async () => { hint(); });
        }
        expect(getCount()).toBe(1);
        await screen.update(panel(true));
        await vi.waitFor(() => expect(displayedResult()).toBe(JSON.stringify('Latest hidden reply')));
        expect(getCount()).toBe(2);
        expect(readComposerText(screen.findByType(AgentInput))).toBe('My unfinished follow-up');
        latestToolResult = 'Reply after returning to the tab';
        await act(async () => { hint(); });
        await vi.waitFor(() => expect(displayedResult()).toBe(JSON.stringify(latestToolResult)));
        expect(getCount()).toBe(3);
        expect(boundary.requests.filter(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET)
            .map(request => request.targetId)).toEqual(['m1', 'm1', 'm1']);
    });

    it('keeps an open detached Run and its draft when the computer goes offline during a refresh', async () => {
        runState = liveRun();
        const details = React.createRef<SessionExecutionRunDetailsViewHandle>();
        screen = await renderScreen(<SessionExecutionRunDetailsView ref={details} sessionId={null} serverId={serverId}
            runId="run_1" presentation="panel" workspace={{ machineId: 'm1' }} />);
        await loaded();
        const draft = 'Explain this part before moving on';
        const input = screen.findAllByTestId('new-session-composer-input')
            .find(node => typeof node.props.onChangeText === 'function')!;
        await act(async () => { input.props.onChangeText(draft); });

        getReply = async () => ({
            ok: false,
            errorCode: 'RPC_FORBIDDEN',
            error: 'Forbidden',
            failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'machine_unavailable', httpStatus: 403 },
        });
        await act(async () => { await details.current!.reload(); });

        expect(screen.findByTestId('session-run-details-load-error')).toBeNull();
        expect(readComposerText(screen.findByType(AgentInput))).toBe(draft);
        await menu();
        expect(screen.findByTestId('session-run-details-stop')).not.toBeNull();
    });

    it('sends a replacement past a waiting reply to a busy detached one-task Run', async () => {
        const { ExecutionRunHostBridge } = await import('../../../../../../cli/src/agent/runtime/bridges/executionRun/ExecutionRunHostBridge');
        const { startExecutionRun } = await import('../../../../../../cli/src/agent/runtime/bridges/executionRun/startExecutionRun');
        const { createTestExecutionRunHostRuntime } = await import('../../../../../../cli/src/agent/runtime/bridges/executionRun/testkit/runtime');
        const initialTurn = createDeferred<void>();
        const replacementTurn = createDeferred<void>();
        const waitingTurn = createDeferred<void>();
        const turns = [initialTurn, replacementTurn, waitingTurn];
        const prompts: string[] = [];
        const { runtime, emit } = createTestExecutionRunHostRuntime({
            sendPrompt: (_runtimeId, prompt) => { prompts.push(prompt); },
            waitForTurnCompletion: () => turns[prompts.length - 1]!.promise,
            cancel: () => { initialTurn.resolve(); },
        });
        const sendAcp = async () => {};
        const bridge = new ExecutionRunHostBridge({ parentProvider: 'codex', cwd: process.cwd(), sendAcp });
        const host = bridge as unknown as Pick<Parameters<typeof startExecutionRun>[0],
            'runs' | 'controllers' | 'enqueueMarkerWrite' | 'writeActivityMarker' | 'finishRun' | 'executeBoundedRun' | 'voiceAgentManager'>;
        onTestFinished(async () => {
            for (const turn of turns) turn.resolve();
            await bridge.dispose();
        });
        const { runId } = await startExecutionRun({
            params: { sessionId: null, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
                instructions: 'Start working', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
                runClass: 'bounded', ioMode: 'streaming' },
            parentProvider: 'codex', sendAcp, streamedTranscriptSession: null,
            createRuntime: () => ({
                ...runtime,
                interaction: {
                    kind: 'retained_agent_session.v1',
                    capabilities: { open: ['create'], delivery: ['newTurn'], cancel: true },
                },
            }),
            getNowMs: Date.now, budgetRegistry: null,
            runs: host.runs, controllers: host.controllers,
            enqueueMarkerWrite: host.enqueueMarkerWrite.bind(host), writeActivityMarker: host.writeActivityMarker.bind(host),
            finishRun: host.finishRun.bind(host), executeBoundedRun: host.executeBoundedRun.bind(host),
            send: bridge.send.bind(bridge), voiceAgentManager: host.voiceAgentManager,
        });
        await vi.waitFor(() => expect(prompts).toHaveLength(1));
        runState = ExecutionRunPublicStateSchema.parse(bridge.getPublic(runId));
        getReply = async () => {
            runState = ExecutionRunPublicStateSchema.parse(bridge.getPublic(runId));
            return wireResult();
        };
        sendReply = ({ runId, ...input }) => bridge.send(runId, input);
        const details = React.createRef<SessionExecutionRunDetailsViewHandle>();
        await mount({ runId, sessionId: null, workspace: { machineId: 'm1' }, ref: details });
        await loaded();
        await act(async () => {
            getStorage().setState(state => ({
                settings: { ...state.settings, sessionMessageSendMode: 'server_pending',
                    sessionBusySteerSendPolicy: 'steer_immediately' },
            }));
        });

        const waiting = 'Use the other example instead';
        const replacement = 'Stop and use the short example';
        const input = screen.findAllByTestId('new-session-composer-input').find(node => typeof node.props.onChangeText === 'function')!;
        await selectRunDelivery('enqueue');
        await act(async () => input.props.onChangeText(waiting));
        await screen.pressByTestIdAsync('new-session-composer-send');
        await vi.waitFor(() => expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_SEND)).toHaveLength(1));
        expect(composer()[0]!.props.executionRunRequestedAction).toEqual({ v: 1, kind: 'steer_if_active' });
        expect(screen.getTextContent()).toContain(waiting);
        expect(prompts).toHaveLength(1);

        await selectRunDelivery('send_now');
        await act(async () => input.props.onChangeText(replacement));
        await screen.pressByTestIdAsync('new-session-composer-send');
        // A second press on the now-empty box must not repeat its previous draft.
        await act(async () => screen.findByType(AgentInput).props.onSend());
        await vi.waitFor(() => expect(prompts).toHaveLength(2));
        expect(prompts[1]).toContain(replacement);
        expect(screen.getTextContent()).toContain(waiting);

        const revisedDraft = 'Keep this edit for the next turn';
        await act(async () => input.props.onChangeText(revisedDraft));
        await act(async () => {
            emit({ type: 'model-output', fullText: 'Here is the short example' });
            replacementTurn.resolve();
        });
        await vi.waitFor(() => expect(prompts).toHaveLength(3));
        expect(prompts[2]).toContain(waiting);
        await act(async () => {
            emit({ type: 'model-output', fullText: 'Here is the other example' });
            waitingTurn.resolve();
        });
        await vi.waitFor(() => expect(bridge.get(runId)).toMatchObject({ status: 'succeeded', latestToolResult: 'Here is the other example' }));
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_SEND).map(([, request]) =>
            ExecutionRunSendRequestSchema.parse(request))).toMatchObject([
            { message: waiting, delivery: 'prompt' },
            { message: replacement, delivery: 'interrupt' },
        ]);
        await vi.waitFor(() => expect(screen.getTextContent()).not.toContain(waiting));
        await act(async () => { await details.current!.reload(); });
        expect(readComposerText(screen.findByType(AgentInput))).toBe(revisedDraft);
        expect(Modal.alert).not.toHaveBeenCalled();
    });
    it.each(['bounded refusal', 'long-lived refusal', 'lost reply'] as const)(
        'preserves a busy detached Run draft and reloads after %s', async outcome => {
            const longLived = outcome === 'long-lived refusal';
            runState = liveRun({ turnInFlight: true, ...(longLived ? {} : { runClass: 'bounded', retentionPolicy: 'ephemeral' }) });
            latestToolResult = { text: 'The selected line is safe.' };
            loseRunSendReply = outcome === 'lost reply';
            const lostReplyReload = createDeferred<unknown>();
            sendReply = async () => {
                if (loseRunSendReply) {
                    getReply = () => lostReplyReload.promise;
                    return { ok: true };
                }
                runState = longLived
                    ? { ...runState, turnInFlight: false }
                    : createRun({ status: 'succeeded', finishedAtMs: 2, turnInFlight: false });
                return { ok: false, errorCode: 'execution_run_busy', error: 'Run is busy' };
            };
            await mount({ sessionId: null, workspace: { machineId: 'm1' } });
            await loaded();
            const readsBeforeSend = calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET).length;
            const prompt = 'Explain this part before moving on';
            const input = screen.findAllByTestId('new-session-composer-input').find(node => typeof node.props.onChangeText === 'function')!;
            await act(async () => input.props.onChangeText(prompt));
            await screen.pressByTestIdAsync('new-session-composer-send');
            await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledWith('common.error',
                loseRunSendReply ? 'session.pendingMessages.deliveryBlockedReasons.deliveryOutcomeUncertain' : 'Run is busy'), { timeout: 5_000 });
            await vi.waitFor(() => expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET).length).toBeGreaterThan(readsBeforeSend), { timeout: 5_000 });
            if (loseRunSendReply) {
                await act(async () => lostReplyReload.resolve({ ok: false, errorCode: 'target_unavailable', error: 'Machine unavailable' }));
                expect(info().run.status).toBe('running');
            } else if (longLived) {
                await vi.waitFor(() => expect(info().run.turnInFlight).toBe(false), { timeout: 5_000 });
            } else {
                await vi.waitFor(() => expect(info().run.status).toBe('succeeded'), { timeout: 5_000 });
                expect(screen.findByType(AgentInput).props.isSendDisabled).toBe(true);
                expect(screen.getTextContent()).toContain('sessionWork.notify.runFinished');
            }
            expect(readComposerText(screen.findByType(AgentInput))).toBe(prompt);
            expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_SEND)).toHaveLength(1);
            const sent = ExecutionRunSendRequestSchema.parse(calls(SESSION_RPC_METHODS.EXECUTION_RUN_SEND)[0]?.[1]);
            expect(sent.localInputId).toBeUndefined();
        },
    );
    it.each([false, true])('reads and replies to a detached Run without inheriting unavailable Session browser authority (detached=%s)', async detached => {
        runState = liveRun();
        await mount(detached ? { sessionId: null, workspace: { machineId: 'm1', cwd: '/repo' } } : {}, true);
        await loaded();
        const runtime = browserRuntime;
        if (!runtime) throw new Error('Expected the parent Session browser owner');
        const item = BrowserContextItemV1Schema.parse({ v: 1, contextId: 'parent-browser-context', kind: 'browserScreenshot',
            sourceViewId: 'parent-browser-view', sourceAdapterKind: 'chromiumSidecar', fidelity: 'cdp', capturedAtMs: 1,
            navigationGeneration: 1, lifecycleState: 'available', redactionLevel: 'metadataOnly',
            media: { mediaId: 'parent-browser-media', mediaKind: 'image', width: 10, height: 10, sizeBytes: 100 } });
        const attached = attachBrowserContextToComposer({ ...createBrowserContextState(),
            itemsById: { [item.contextId]: item }, itemOrder: [item.contextId] }, {
            attachmentId: 'parent-browser-attachment', contextId: item.contextId,
        });
        if (attached.status !== 'attached') throw new Error('Expected the parent browser attachment');
        await act(async () => runtime.browserShellContext.onStateChange(markBrowserContextViewNavigation(attached.state,
            { viewId: item.sourceViewId, navigationGeneration: 2 })));
        await vi.waitFor(() => expect(composer().some(node => node.props.canSendMessages === true)).toBe(true));
        const inputId = detached ? 'new-session-composer-input' : 'session-composer-input';
        await vi.waitFor(() => expect(screen.findAllByTestId(inputId).some(node => typeof node.props.onChangeText === 'function')).toBe(true));
        const input = screen.findAllByTestId(inputId).find(node => typeof node.props.onChangeText === 'function')!;
        await act(async () => input.props.onChangeText('Explain only the selected file text'));
        await screen.pressByTestIdAsync(detached ? 'new-session-composer-send' : 'session-composer-send');
        if (detached) {
            await vi.waitFor(() => expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_SEND)).toHaveLength(1));
            expect(JSON.stringify(calls(SESSION_RPC_METHODS.EXECUTION_RUN_SEND))).not.toContain('parent-browser-context');
            await vi.waitFor(() => expect(readComposerText(screen.findByType(AgentInput))).toBe(''));
        } else {
            await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledWith('common.error', 'browserContext.composer.contextUnavailable'));
            expect(readComposerText(screen.findByType(AgentInput))).toBe('Explain only the selected file text');
            expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_SEND)).toEqual([]);
        }
        expect(home.requests.some(request => request.method === 'POST' && request.path.includes('/pending'))).toBe(false);
    });
    it('publishes the loaded Run identity and its rename to the workspace, not the parent Agents chrome', async () => {
        routeBoundary.pathname = '/session/s1/runs/run_1';
        // The popover fixture supplies measurement, not a browser URL. Install
        // the actual route at the browser boundary before the Provider reads it.
        const events = new EventTarget();
        Object.assign(window, { location: new URL(`${routeBoundary.pathname}?serverId=${encodeURIComponent(serverId)}`, 'http://localhost:8081'),
            history: { state: null, pushState: () => {}, replaceState: () => {} }, sessionStorage: { getItem: () => 'main' },
            addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events),
            dispatchEvent: events.dispatchEvent.bind(events) });
        runState = createRun({ display: { title: 'Reviewer Atlas' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        function Body(props: Readonly<{ navigation: WorkspaceNavigationContextValue }>) {
            const group = props.navigation.state.groups[props.navigation.state.focusedGroupId];
            const tab = props.navigation.state.tabs[group.activeTabId];
            const entries = React.useMemo(() => [{ key: tab.id, ref: tab.target }], [tab]);
            const titles = useDestinationInstanceTitles(catalog, entries);
            return <>
                {React.createElement('RunTabTitles', { titles, target: tab.target, navigation: props.navigation, tabId: tab.id })}
                <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname={routeBoundary.pathname} focused visible navigation={props.navigation.navigationForTab(tab.id)}>
                    <Stack.Screen options={{ headerTitle: 'Agents' }} />
                    <SessionExecutionRunDetailsView sessionId="s1" serverId={serverId} runId={tab.target.params.runId ?? 'run_1'} presentation="screen" />
                </DestinationInstanceHost>
            </>;
        }
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.homes.home!.serverUrl);
        screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
            <WorkspaceProvider enabled catalog={catalog}>{navigation => <Body navigation={navigation} />}</WorkspaceProvider>
        </InjectedAuthProvider>);
        await loaded();
        expect(screen.root.findByType('RunTabTitles').props.target).toMatchObject({ kind: 'sessions',
            params: { workspacePathname: routeBoundary.pathname } });
        const titles = () => [...(screen.root.findByType('RunTabTitles').props.titles as ReadonlyMap<string, string>).values()];
        expect(titles()).toEqual(['Reviewer Atlas']);
        runState = createRun({ display: { title: 'Reviewer renamed' } });
        await refresh();
        expect(titles()).toEqual(['Reviewer renamed']);
        let finishRetarget: ((value: unknown) => void) | undefined;
        getReply = () => new Promise(resolve => { finishRetarget = resolve; });
        const tab = screen.root.findByType('RunTabTitles').props as { navigation: WorkspaceNavigationContextValue; tabId: string };
        await act(async () => { tab.navigation.openHref(`/session/s1/runs/run_2?serverId=${serverId}`, { tabId: tab.tabId }); });
        const retargeted = screen.root.findByType('RunTabTitles').props;
        expect(retargeted.navigation.readDestinationTitles?.()[retargeted.tabId]).toMatchObject({ ref: retargeted.target, title: null });
        // Unnamed registered destinations use their catalog title after the old page withdraws its identity.
        expect(titles()).toEqual([catalog.find(destination => destination.id === SESSIONS_DESTINATION_ID)?.title]);
        if (!finishRetarget) throw new Error('Retarget must start a new exact Run read');
        runState = createRun({ runId: 'run_2', display: { title: 'New exact Run' } });
        await act(async () => { finishRetarget?.(wireResult()); });
        await vi.waitFor(() => expect(titles()).toEqual(['New exact Run']));
    });
    async function mountHistorySource() {
        const source: { current: SessionTranscriptSource | null } = { current: null };
        function Probe() { source.current = useSessionTranscriptSource(); return null; }
        screen = await renderScreen(<AppSessionTranscriptSourceProvider sessionId="s1" serverId={serverId}>
            <Probe />
        </AppSessionTranscriptSourceProvider>);
        if (!source.current?.history.loadOlder) throw new Error('App history must be readable');
        return source.current.history.loadOlder;
    }
    it('hydrates initial app history on the exact Home, then does not refetch loaded exhausted history', async () => {
        getStorage().setState({ sessionMessages: { s1: createSessionMessagesFixture({ isLoaded: false }) } });
        const loadOlder = await mountHistorySource();
        await act(async () => expect(await loadOlder()).toMatchObject({ status: 'no_more', hasMore: false }));
        const initialReads = httpReads.filter(request => request.path.includes('/messages'));
        expect(initialReads.length).toBeGreaterThan(0);
        expect(initialReads.every(request => request.accountId === 'account-1' && request.home === 'home'
            && request.url.origin === home.homes.home!.serverUrl)).toBe(true);
        await act(async () => expect(await loadOlder()).toMatchObject({ status: 'no_more', hasMore: false }));
        expect(httpReads.filter(request => request.path.includes('/messages'))).toEqual(initialReads);
    });
    it('fails closed on refused initial app hydration instead of paging a previously exhausted cursor', async () => {
        getStorage().setState({ sessionMessages: { s1: createSessionMessagesFixture({ isLoaded: false }) } });
        const loadOlder = await mountHistorySource();
        await act(async () => expect(await loadOlder()).toMatchObject({ status: 'no_more' }));
        getStorage().setState({ sessionMessages: { s1: createSessionMessagesFixture({ isLoaded: false }) } });
        httpSessionAvailable = false;
        httpReads.length = 0;
        await act(async () => expect(await loadOlder()).toMatchObject({ status: 'not_ready', hasMore: true }));
        expect(httpReads.filter(request => request.path.includes('/messages'))).toEqual([]);
    });
    it.each([
        ['user_action', 'AskUserQuestion', 'userAction'],
        ['permission', 'Bash', 'permission'],
    ] as const)('announces the Run header’s attention for a pending %s', async (kind, name, attention) => {
        const question = createToolCallMessageFixture({ id: 'question', tool: {
            id: 'question-tool', name, state: 'running', input: {}, createdAt: 1,
            startedAt: 1, completedAt: null, description: null,
            permission: { id: 'question-permission', status: 'pending', kind },
        } });
        const marker = createToolCallMessageFixture({ id: 'tool-msg-1', tool: {
            id: 'toolu_1', name: 'SubAgentRun', state: 'running', input: { ...runState, label: 'Reviewer A' },
            createdAt: 1, startedAt: 1, completedAt: null, description: null,
        }, children: [question] });
        getStorage().setState({ sessionMessages: { s1: createSessionMessagesFixture({ isLoaded: true,
            messageIdsOldestFirst: [marker.id], messagesById: { [marker.id]: marker } }) } });
        await mount(); await loaded();
        const label = `sessionAgentActivity.attention.${attention}`;
        expect(info().attention).toMatchObject({ label });
        expect(screen.findByType(SessionExecutionRunInfoCard).findAll(node => node.props.label === label).length).toBeGreaterThan(0);
        expect(screen.findByTestId('session-run-details-accessibility-status')?.props.children.props.children).toContain(label);
    });
    it('renders the actual info and tool transcript under the app Session source, carrying mounted browser context', async () => {
        runState = liveRun();
        publishMarker();
        await mount({}, true); await loaded();
        const details = screen.findByType(SessionMessageDetailsView);
        expect(info().run).toMatchObject({ runId: 'run_1', backendTarget: runState.backendTarget });
        expect(boundary.requests.filter(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET)).toEqual(
            expect.arrayContaining([expect.objectContaining({ serverUrl: home.homes.home!.serverUrl, targetId: 's1',
                payload: { runId: 'run_1', includeStructured: true } })]),
        );
        expect(details.props).toMatchObject({ sessionId: 's1', recipientOverride: { kind: 'execution_run', runId: 'run_1' } });
        await vi.waitFor(() => expect(composer()).toHaveLength(1));
        expect(composer()[0]!.props.browserContextState).toBe(browserRuntime?.composerContext.state);
        expect(details.props).not.toHaveProperty('presentation');
    });
    it.each([false, 0])('shows a defined latest result %j, and hides it when absent', async (result) => {
        latestToolResult = result;
        await mount(); await loaded();
        expect(screen.findAllHostsByTestId('session-run-details-latest-tool-result')).toHaveLength(1);
        latestToolResult = undefined; await refresh();
        expect(screen.findAllHostsByTestId('session-run-details-latest-tool-result')).toHaveLength(0);
    });
    describe('the latest result beside the conversation', () => {
        const converse = (...answers: string[]) => {
            getStorage().getState().applyMessages('s1', answers.map((text, index): NormalizedMessage => ({
                id: `answer-${index}`, localId: null, createdAt: index + 2, seq: index + 2, role: 'agent',
                isSidechain: true, sidechainId: 'toolu_1',
                content: [{ type: 'text', text, uuid: `answer-text-${index}`, parentUUID: null }],
            })));
            getStorage().getState().applyMessagesLoaded('s1');
        };
        const box = () => screen.findAllHostsByTestId('session-run-details-latest-tool-result');
        it.each([
            ['the last answer', ['The checks are green.']],
            ['an earlier answer, after a stopped one', ['The checks are green.', 'Looking at the']],
        ])('says %s once', async (_name, answers) => {
            runState = liveRun({ intent: 'agent', turnInFlight: false });
            latestToolResult = 'The checks are green.\n';
            converse(...answers);
            await mount(); await loaded();
            await vi.waitFor(() => expect(screen.findByType(ChainTranscriptList).props.messages).toHaveLength(answers.length));
            expect(box()).toHaveLength(0);
        });
        it.each(['', ' \n', null])('shows no empty box after a stopped answer (%j)', async (result) => {
            runState = liveRun({ intent: 'agent', turnInFlight: false });
            latestToolResult = result;
            converse('Looking at the');
            await mount(); await loaded();
            await vi.waitFor(() => expect(screen.findByType(ChainTranscriptList).props.messages).toHaveLength(1));
            expect(box()).toHaveLength(0);
        });
        it.each([
            ['a text the conversation does not show', 'The checks are red.'],
            ['a result with fields', { stdout: 'The checks are green.', exitCode: 0 }],
        ])('keeps %s', async (_name, result) => {
            runState = liveRun({ intent: 'agent', turnInFlight: false });
            latestToolResult = result;
            converse('The checks are green.');
            await mount(); await loaded();
            await vi.waitFor(() => expect(screen.findByType(ChainTranscriptList).props.messages).toHaveLength(1));
            expect(box()).toHaveLength(1);
        });
        it.each([
            { name: 'says nothing for a stopped Run that used no tool', summary: 'Cancelled', boxes: 0 },
            { name: 'keeps what a stopped Run had to say', summary: 'Two of three files were checked.', boxes: 1 },
        ])('$name', async ({ summary, boxes }) => {
            runState = createRun({ status: 'cancelled', finishedAtMs: 2 });
            latestToolResult = { status: 'cancelled', summary, runId: 'run_1', callId: 'toolu_1', sidechainId: 'toolu_1',
                backendTarget: runState.backendTarget, intent: runState.intent, startedAtMs: 1, finishedAtMs: 2 };
            await mount({ sessionId: null, workspace: { machineId: 'm1' } }); await loaded();
            expect(box()).toHaveLength(boxes);
        });
        it('keeps the answer of a Run whose page shows no conversation', async () => {
            runState = liveRun({ intent: 'agent', turnInFlight: false });
            latestToolResult = 'The checks are green.';
            converse('The checks are green.');
            await mount({ sessionId: null, workspace: { machineId: 'm1' } }); await loaded();
            expect(screen.findAllByType(ChainTranscriptList)).toHaveLength(0);
            expect(box()).toHaveLength(1);
        });
    });
    it.each<Readonly<{ form: 'decision' | 'json'; answer: Record<string, string>; rows: [string, string][] }>>([
        { form: 'decision', answer: { decision: 'continue', reason: 'One check is still red.' }, rows: [['Decision', 'continue'], ['Reason', 'One check is still red.']] },
        { form: 'json', answer: { ticket: 'A-17', verdict: 'ready' }, rows: [['Ticket', 'A-17'], ['Verdict', 'ready']] },
    ])('shows every field of an answer in the asked $form form in words', async ({ form, answer, rows }) => {
        latestToolResult = answer;
        runState = liveRun({ inputTurns: { occurrenceId: 'run-occurrence', last: { turnId: 'turn-1', inputIds: ['input-1'], state: 'completed',
            result: form === 'json' ? { kind: 'json', value: answer } : { kind: 'decision', value: JSON.stringify(answer) } } } });
        await mount({ sessionId: null, workspace: { machineId: 'm1' } }); await loaded();
        const lists = screen.findAllByType(VirtualizedList as never).map(list => list.props.data);
        expect(lists).toContainEqual(rows.map(([label, text]) => expect.objectContaining({ label, text })));
    });
    it('projects a recognizable result while keeping raw JSON subordinate', async () => {
        latestToolResult = { stdout: 'Four checks passed', exitCode: 0, marker: 'plugin-private-field' };
        await mount(); await loaded();
        expect(screen.findByTestId('session-run-details-latest-tool-result-raw')).toBeNull();
        await screen.pressByTestIdAsync('session-run-details-latest-tool-result-raw-toggle');
        expect(screen.getTextContent()).toContain('Four checks passed');
    });
    it('lets the transcript tool own a failed Run result when there are agent messages', async () => {
        runState = createRun({ status: 'failed', finishedAtMs: 2,
            error: { code: 'codex_tool_restriction_unsupported_auth', message: 'private diagnostic' } });
        latestToolResult = { ...runState, summary: 'private diagnostic' };
        publishMarker('failed');
        getStorage().getState().applyMessages('s1', [{
            id: 'sc-agent', localId: null, createdAt: 2, seq: 3, role: 'agent',
            isSidechain: true, sidechainId: 'toolu_1',
            content: [{ type: 'text', text: 'Checking the changes', uuid: 'sc-text', parentUUID: null }],
        }]);
        await mount(); await loaded();
        expect(screen.findAllByType(SessionMessageDetailsView)).toHaveLength(1);
        expect(screen.findAllHostsByTestId('session-run-details-latest-tool-result')).toHaveLength(0);
        expect(screen.getTextContent()).not.toContain('private diagnostic');
        // SessionMessageDetailsView intentionally defers its body; inspect the mounted result.
        await vi.waitFor(() => expect(screen.getTextContent().split('toolView.actionOutcome.cause.toolPolicyUnsupportedAuth')).toHaveLength(2));
    });
    it('shows one start-content notice while the Run stays usable', async () => {
        runState = liveRun({ intent: 'agent', turnInFlight: false });
        getReply = async () => ({ ...wireResult(), run: {
            ...runState, startContentOmissions: ['skill', 'prompt_library', 'mcp_server', 'git_identity'],
        } });
        await mount(); await loaded();
        expect(screen.findAllHostsByTestId('session-run-start-content-warning')).toHaveLength(1);
        expect(screen.getTextContent()).toContain('capabilities.notice.contentNotLoaded');
        await vi.waitFor(() => expect(composer()[0]?.props.canSendMessages).toBe(true));
    });
    it('shows the default-account catalog warning while the Run stays usable', async () => {
        runState = liveRun({ intent: 'agent', turnInFlight: false });
        getReply = async () => ({ ...wireResult(), run: {
            ...runState,
            connectedServicesDefaultWarning: {
                v: 1, source: 'account_default', reason: 'connected_account_purpose_catalog_unavailable',
                phase: 'purpose_binding', catalogReason: 'unreachable',
            },
        } });
        await mount(); await loaded();
        expect(screen.findByTestId('session-run-connected-accounts-warning')).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('session.startFailure.defaultAccountsUnavailable'));
        expect(screen.getTextContent()).toContain('unreachable');
        await vi.waitFor(() => expect(composer()[0]?.props.canSendMessages).toBe(true));
    });
    it.each(['session', 'machine'] as const)('presents the failed native turn cause and recovery through its %s scope', async scope => {
        runState = createRun({ status: 'running', turnInFlight: false, inputTurns: { occurrenceId: 'quota-occurrence', last: {
            turnId: 'quota-turn', inputIds: ['quota-input'], state: 'failed', error: { code: 'usage_limit', runtimeIssueV1: {
                v: 1, scope: 'primary_session', status: 'failed', occurredAt: 1, code: 'usage_limit', source: 'usage_limit', agentId: 'codex',
                sanitizedPreview: 'Usage limit reached',
                usageLimit: { v: 1, recoverability: 'wait', quotaScope: 'account', resetAtMs: Date.now() + 3_600_000, retryAfterMs: null,
                    connectedService: { serviceId: 'openai-codex', profileId: 'quota-profile', groupId: null } },
                failureCause: { phase: 'turn', failureReason: 'usage_limit', requestId: 'req-quota-fixture', retryable: false },
            } },
        } } });
        await mount(scope === 'machine' ? { sessionId: null, workspace: { machineId: 'm1' } } : {}); await loaded();
        expect(screen.getTextContent()).toContain('Usage limit reached');
        expect(screen.getTextContent()).toContain('usage.board.plans.capacityResets');
        expect(screen.getTextContent()).toContain('session.usageLimitRecovery.actions.switchAccountNow');
        expect(screen.getTextContent()).toContain('req-quota-fixture');
        expect(screen.findByTestId('session-run-details-turn-failure')).not.toBeNull();
    });
    it.each([
        { starter: 'account-1', accessMode: 'apiKey', guest: false, replaces: true },
        { starter: 'account-1', accessMode: 'apiKey', guest: true, replaces: true },
        { starter: 'account-2', accessMode: 'apiKey', guest: true, replaces: false },
        { starter: 'account-1', accessMode: 'subscription', guest: false, replaces: false },
        { starter: undefined, accessMode: 'apiKey', guest: false, replaces: false },
        { starter: 'account-1', accessMode: 'apiKey', guest: false, replaces: false, binding: 'resolving' },
    ] as const)('offers exact account repair for a refused connected Run ($starter, $accessMode, shared=$guest, binding=$binding)', async row => {
        if (row.guest) shareWithGuest(null, 'view');
        const { AccountProfileSchema } = await import('@happier-dev/protocol/account/profile');
        const { BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID } =
            await import('@happier-dev/protocol/connect/generatedBuiltInLegacyConnectedAccountCompatibility');
        const { buildQualifiedPluginContributionKey } = await import('@happier-dev/protocol/plugins/contribution-identity');
        const service = BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID.openai.service;
        const accountId = 'refused-run-account';
        const store = getStorage();
        store.setState({ profile: AccountProfileSchema.parse({ ...store.getState().profile, id: 'account-1',
            connectedAccountsV4: [{
                ref: { service, accountId }, revisionSemantics: 'revisioned', credentialRevision: 'csr_abcdefghijklmnopqrstuv',
                configurationReady: true, configurationRevision: null, status: 'needs_reauth', authenticationModeId: row.accessMode === 'apiKey' ? 'api-key' : 'oauth',
                accessMode: row.accessMode, kind: row.accessMode === 'apiKey' ? 'token' : 'oauth', scopes: [],
            }],
        }) });
        const issue = {
            v: 1, scope: 'primary_session', status: 'failed', occurredAt: 3,
            code: 'connected_service_credential_reconnect_required', source: 'auth_error',
            failureCause: { phase: 'turn', failureReason: 'auth_expired', httpStatus: 401 },
            usageLimit: {
                v: 1, recoverability: 'switch_account', quotaScope: 'account', resetAtMs: null, retryAfterMs: null,
                limitCategory: 'auth_invalid',
                connectedService: { serviceId: buildQualifiedPluginContributionKey(service), profileId: accountId, groupId: null },
            },
        } as const;
        runState = createRun({ status: 'failed', startedByAccountId: row.starter,
            error: { code: issue.code, runtimeIssueV1: issue } });
        const { router } = await import('expo-router');
        vi.mocked(router.push).mockClear();
        if ('binding' in row) {
            const { ServerCredentialAccountScopeBindingProvider } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
            screen = await renderScreen(<ServerCredentialAccountScopeBindingProvider
                serverId={serverId} state={{ resolution: { kind: 'resolving' }, binding: null }}>
                <SessionExecutionRunDetailsView sessionId="s1" serverId={serverId} runId="run_1" presentation="panel" />
            </ServerCredentialAccountScopeBindingProvider>);
        } else {
            await mount();
        }
        await loaded();
        const button = () => screen.findByTestId('provider-key-recovery');
        if (row.replaces) {
            await vi.waitFor(() => expect(button()).not.toBeNull());
            expect(screen.getTextContent()).toContain(t('settingsProviders.errors.actions.replaceSecret'));
            await screen.pressByTestIdAsync('provider-key-recovery');
            expect(router.push).toHaveBeenCalledWith(expect.stringContaining('accountId=refused-run-account&configure=1'));
        } else {
            expect(button()).toBeNull();
            expect(screen.getTextContent().includes(t('session.usageLimitRecovery.actions.switchAccountNow')))
                .toBe(row.starter !== 'account-2');
        }
    });

    it.each([
        { presentation: 'panel', marker: true },
        { presentation: 'screen', marker: false },
    ] as const)('offers key replacement in the current Run notice on the $presentation', async ({ presentation, marker }) => {
        recyclerBoundary.measured = true;
        const { ProviderConnectionIdSchema } = await import('@happier-dev/protocol/providers/ids');
        const issue = { v: 1, scope: 'primary_session', status: 'failed', occurredAt: 3,
            code: 'provider_endpoint_unauthorized', source: 'auth_error', failureCause: {
                phase: 'authentication', failureReason: 'authentication_required', httpStatus: 401,
            } } as const;
        const model = { agentTargetKey: 'agent:codex', providerConnectionId: ProviderConnectionIdSchema.parse('pc_run'), modelId: 'gpt-test' };
        const selection = { intent: 'agent', resolvedSelection: { source: 'explicit', modelSelection: model } } as const;
        const turn = { turnId: 'refused', inputIds: ['input'] };
        const occurrenceId = 'occurrence';
        runState = liveRun({ ...selection, turnInFlight: true,
            inputTurns: { occurrenceId, current: { ...turn, state: 'active' } } });
        const store = getStorage().getState();
        const session = store.sessions.s1!;
        store.applySessions([{ ...session, updatedAt: session.updatedAt + 1, metadata: { ...session.metadata!,
            providerBindingV1: { v: 1, connectionId: 'pc_parent', contributionKey: null, connectionRevision: 1,
                protocol: 'openai-chat', materialization: 'spawnEnv', compatibilityFingerprint: 'compatibility',
                bindingSecurityFingerprint: 'binding', displaySnapshot: { providerName: 'Gateway', connectionName: 'Parent',
                    connectionRole: 'default', connectionDisplayNameMode: 'automatic' } },
        } }]);
        if (marker) publishMarker();
        const publishNotice = (occurredAt: number, text: string) => store.applyMessages('s1', [{
            id: 'key-refused-' + occurredAt, localId: null, createdAt: occurredAt, seq: occurredAt,
            role: 'agent', isSidechain: true, sidechainId: 'toolu_1',
            content: [{ type: 'text', text, uuid: 'key-refusal-' + occurredAt,
                parentUUID: marker ? 'run-marker' : null }],
            meta: { source: 'runtime', runtimeIssueV1: { ...issue, occurredAt } },
        }]);
        const olderAt = 2;
        publishNotice(olderAt, 'The API key is invalid');
        store.applyMessagesLoaded('s1');

        const { router } = await import('expo-router');
        const { TranscriptFailureNotice } = await import('@/components/sessions/transcript/events/TranscriptEventRow');
        vi.mocked(router.push).mockClear();
        await mount({ presentation }); await loaded();
        const buttons = () => screen.findAllHostsByTestId('provider-key-recovery');
        const notice = (occurredAt: number) => screen.findAllByType(TranscriptFailureNotice)
            .find(row => row.props.issue?.occurredAt === occurredAt);
        await vi.waitFor(() => expect(notice(olderAt)).toBeDefined());
        expect(buttons()).toHaveLength(0);

        const accountSocket = boundary.accountSockets.find(socket =>
            socket.serverUrl === home.homes.home!.serverUrl && socket.isConnected());
        expect(accountSocket, 'the active Home sync Socket.IO connection').toBeDefined();
        const failedWitness = { ...turn, state: 'failed' } as const;
        const activityRun = liveRun({ ...selection, turnInFlight: false,
            inputTurns: { occurrenceId, last: failedWitness } });
        runState = liveRun({ ...activityRun, inputTurns: { occurrenceId, last: {
            ...failedWitness, error: { code: issue.code, runtimeIssueV1: issue },
        } } });
        await act(async () => {
            publishNotice(issue.occurredAt, 'The API key was revoked');
            accountSocket!.trigger('ephemeral', { type: 'execution-run-updated', sessionId: 's1', run: activityRun });
        });

        await vi.waitFor(() => expect(notice(issue.occurredAt)).toBeDefined());
        await vi.waitFor(() => expect(buttons(), 'recovery in the already-open Run Details').toHaveLength(1));
        expect(notice(olderAt)?.findAll(node => node.props.testID === 'provider-key-recovery')).toHaveLength(0);
        expect(notice(issue.occurredAt)?.findAll(node => node.props.testID === 'provider-key-recovery').length).toBeGreaterThan(0);
        await screen.pressByTestIdAsync('provider-key-recovery');
        expect(router.push).toHaveBeenCalledWith(expect.stringContaining('/(app)/settings/providers/pc_run?'));
        await screen.unmount();
        await mount({ presentation }); await loaded();
        await vi.waitFor(() => expect(notice(issue.occurredAt)).toBeDefined());
        expect(buttons()).toHaveLength(1);

        runState = liveRun({ intent: 'agent', resolvedSelection: { source: 'explicit', modelSelection: model },
            inputTurns: { occurrenceId: 'occurrence', last: { turnId: 'recovered', inputIds: ['retry'], state: 'completed' } } });
        await refresh();
        expect(buttons()).toHaveLength(0);
        expect(notice(issue.occurredAt)).toBeDefined();
        await screen.unmount();
        await mount({ presentation }); await loaded();
        await vi.waitFor(() => expect(notice(issue.occurredAt)).toBeDefined());
        expect(buttons()).toHaveLength(0);
    });

    it('opens the refused connection from a kept background Run', async () => {
        const { ProviderConnectionIdSchema } = await import('@happier-dev/protocol/providers/ids');
        runState = createRun({ status: 'failed', finishedAtMs: 2, error: {
            code: 'provider_endpoint_unauthorized',
            runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', occurredAt: 1,
                code: 'provider_endpoint_unauthorized', source: 'auth_error', failureCause: {
                    phase: 'authentication', failureReason: 'authentication_required', httpStatus: 401,
                } },
        }, resolvedSelection: { source: 'explicit', modelSelection: {
            agentTargetKey: 'agent:codex', providerConnectionId: ProviderConnectionIdSchema.parse('pc_work'), modelId: 'gpt-test',
        } } });
        const { router } = await import('expo-router');
        vi.mocked(router.push).mockClear();
        await mount({ sessionId: null, workspace: { machineId: 'm1' } }); await loaded();
        const text = screen.getTextContent();
        expect(text).toContain(t('settingsProviders.errors.unauthorizedTitle'));
        expect(text).toContain(t('settingsProviders.errors.unauthorizedDescription'));
        expect(screen.findAllHostsByTestId('provider-key-recovery')).toHaveLength(1);
        await screen.pressByTestIdAsync('provider-key-recovery');
        expect(router.push).toHaveBeenCalledWith(expect.stringContaining('/(app)/settings/providers/pc_work?'));
    });

    it.each(['runs', 'machine'] as const)('dismisses the detached failed Run opened from %s before navigating to Credentials', async surface => {
        // J3's real detached native failure: no Session, and provider authentication failed with HTTP 401.
        runState = createRun({ status: 'failed', finishedAtMs: 2, error: {
            code: 'provider_endpoint_auth_required', message: 'Sign in to Codex or choose a Codex account.',
            runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', occurredAt: 1, agentId: 'codex',
                code: 'provider_endpoint_auth_required', source: 'auth_error', sanitizedPreview: 'Sign in to Codex or choose a Codex account.',
                usageLimit: { v: 1, quotaScope: 'account', recoverability: 'switch_account', resetAtMs: null, retryAfterMs: null,
                    connectedService: { serviceId: 'openai-codex', profileId: null, groupId: null } },
                failureCause: { code: 'provider_endpoint_auth_required', failureReason: 'authentication_required', phase: 'turn', httpStatus: 401 } },
        } });
        const original = boundary.call.getMockImplementation()!;
        boundary.call.mockImplementation(async (method, input) => method === RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST
            ? DaemonExecutionRunListResponseSchema.parse({ runs: [{ ...runState, happyHomeDir: '/tmp/happier',
                happySessionId: null, pid: 123, updatedAtMs: 2 }] }) : original(method, input));
        const { router } = await import('expo-router');
        router.setParams(surface === 'machine' ? { id: 'm1', page: 'runs', serverId } : {});
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.homes.home!.serverUrl);
        const Entry = surface === 'runs' ? (await import('@/app/(app)/runs')).default
            : (await import('@/app/(app)/machines/[id]/[page]')).WorkspaceRouteBody;
        screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><AppPaneProvider><ModalProvider>
            <Entry />
        </ModalProvider></AppPaneProvider></InjectedAuthProvider>);
        if (surface === 'runs') {
            const { SegmentedTabBar } = await import('@/components/ui/navigation/SegmentedTabBar');
            await act(async () => screen.findByType(SegmentedTabBar).props.onSelectTab('all'));
        } else {
            const { Switch } = await import('@/components/ui/forms/Switch');
            const { Item } = await import('@/components/ui/lists/Item');
            const finishedToggle = () => screen.findAllByType(Item).find(node => node.props.title === 'runs.showFinished')!.findByType(Switch);
            await vi.waitFor(() => expect(finishedToggle()).toBeDefined());
            await act(async () => finishedToggle().props.onValueChange?.(true));
        }
        const { ExecutionRunRow } = await import('@/components/sessions/runs/ExecutionRunRow');
        await vi.waitFor(() => expect(screen.findAllByType(ExecutionRunRow)).toHaveLength(1));
        await act(async () => screen.findByType(ExecutionRunRow).props.onPress());
        await loaded();
        expect(screen.findByTestId('session-run-details-turn-failure')).not.toBeNull();
        vi.mocked(Modal.hide).mockClear();
        vi.mocked(router.push).mockClear();
        await screen.pressByTestIdAsync('session-run-details-turn-failure-action');
        expect(screen.findAllByType(SessionExecutionRunInfoCard)).toHaveLength(0);
        expect(vi.mocked(router.push)).toHaveBeenCalledWith('/(app)/settings/connected-services');
        expect(vi.mocked(Modal.hide).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(router.push).mock.invocationCallOrder[0]!);
    });
    it('dismisses Run details before opening a pending Action approval', async () => {
        runState = liveRun({ turnInFlight: false });
        pendingActionApproval = { artifactId: 'run-send-approval', read: createDeferred<Response>() };
        const close = vi.fn();
        await mount({ sessionId: null, workspace: { machineId: 'm1' }, onRequestClose: close });
        await loaded();
        await vi.waitFor(() => expect(screen.findAllByType(AgentInput)).toHaveLength(1));
        // The Home reports pending approval for this real Run send. Its Artifact read stays in flight.
        await act(async () => { void screen.findByType(AgentInput).props.onSend({ inputTextOverride: 'Continue after approval' }); });
        const { ActionApprovalPendingNotice } = await import('@/components/approvals/ActionApprovalPendingNotice');
        await vi.waitFor(() => expect(screen.findAllByType(ActionApprovalPendingNotice)).toHaveLength(1));
        const { router } = await import('expo-router');
        vi.mocked(router.push).mockClear();
        await act(async () => screen.findByType(ActionApprovalPendingNotice).props.onOpenApproval());
        expect(close).toHaveBeenCalledOnce();
        expect(vi.mocked(router.push)).toHaveBeenCalledWith(`/inbox/approvals/run-send-approval?serverId=${encodeURIComponent(serverId)}`);
        expect(close.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(router.push).mock.invocationCallOrder[0]!);
    });
    it('offers replacement of the exact key rejected by a detached Run', async () => {
        const { createProviderErrorV1 } = await import('@happier-dev/protocol/providers/errors');
        runState = createRun({ status: 'failed', finishedAtMs: 2, error: {
            code: 'provider_endpoint_unauthorized',
            providerError: createProviderErrorV1('provider_endpoint_unauthorized', {
                connectedAccountTarget: { kind: 'account', account: {
                    service: { pluginId: 'fixture.provider', localId: 'api-key' }, accountId: 'refused-account',
                } },
            }),
        } });
        await mount({ sessionId: null, workspace: { machineId: 'm1' } });
        await loaded();
        expect(screen.getTextContent()).toContain('session.providerEndpointFailure.unauthorized');
        expect(screen.findAllHostsByTestId('provider-key-recovery')).toHaveLength(1);
        const { router } = await import('expo-router');
        vi.mocked(router.push).mockClear();
        await screen.pressByTestIdAsync('provider-key-recovery');
        expect(router.push).toHaveBeenCalledWith(expect.stringContaining('accountId=refused-account'));
    });
    it.each(['running', 'cancelled', 'failed'] as const)('shows the unfinished answer of a detached %s Run after opening its page', async status => {
        const partial = 'This is only the first part of the answer.';
        runState = createRun({
            status,
            ...(status === 'running' ? {} : { finishedAtMs: 2 }),
            ...(status === 'failed' ? { error: { code: 'usage_limit', message: 'Usage limit reached.' } } : {}),
            inputTurns: { occurrenceId: 'occurrence-1', last: {
                turnId: 'turn-1', inputIds: ['input-1'], state: status === 'failed' ? 'failed' : 'cancelled', result: { kind: 'text', value: partial },
            } },
        });
        latestToolResult = 'An older, completed answer.';
        await mount({ sessionId: null, workspace: { machineId: 'm1' } }); await loaded();
        expect(screen.getTextContent()).toContain(partial);
        expect(screen.getTextContent()).toContain('runs.runDetails.unfinishedAnswer');
        expect(screen.getTextContent()).not.toContain(latestToolResult);
        if (status === 'failed') expect(screen.findByTestId('session-run-details-turn-failure')).not.toBeNull();
    });
    it.each(['screen', 'panel'] as const)('shows a pre-message model failure above the transcript on the %s', async presentation => {
        const output = 'The provider could not find model fixture/missing. See its model list.';
        runState = createRun({ status: 'failed', finishedAtMs: 2, error: {
            code: 'execution_run_failed', message: output, runtimeIssueV1: {
                v: 1, scope: 'primary_session', status: 'failed', occurredAt: 1,
                code: 'opencode_provider_session_error', source: 'agent_session_error',
                failureCause: { phase: 'turn', failureReason: 'model_selection_invalid', providerErrorMessage: output },
            },
        } });
        if (presentation === 'panel') {
            publishMarker('failed');
            runState = createRun({ status: 'failed', finishedAtMs: 2 });
        }
        latestToolResult = { status: 'failed', summary: output };
        await mount({ presentation });
        await loaded();
        expect(screen.findAllHostsByTestId('transcript-event-runtime-issue')).toHaveLength(1);
        expect(screen.getTextContent().split('session.startFailure.modelUnavailable')).toHaveLength(2);
        expect(screen.getTextContent()).not.toContain('session.subagents.details.empty');
        expect(screen.findAllHostsByTestId('session-run-details-latest-tool-result')).toHaveLength(0);
        expect(screen.getTextContent()).not.toContain(output);
        await screen.pressByTestIdAsync('transcript-event-runtime-issue-details-toggle');
        expect(screen.getTextContent()).toContain(output);
    });
    it('says a failed Run\'s typed cause once, with its account action, instead of a raw tool-result block', async () => {
        const preview = 'Codex usage limit reached. Try another connected account or try again after your limit resets.';
        runState = createRun({ status: 'failed', finishedAtMs: 2, error: { code: 'usage_limit', message: preview, runtimeIssueV1: {
            v: 1, scope: 'primary_session', status: 'failed', occurredAt: 1, code: 'usage_limit', source: 'usage_limit', agentId: 'codex',
            sanitizedPreview: preview,
            usageLimit: { v: 1, recoverability: 'switch_account', quotaScope: 'account', resetAtMs: Date.now() + 3_600_000, retryAfterMs: null,
                connectedService: { serviceId: 'openai-codex', profileId: 'quota-profile', groupId: null } } } } });
        latestToolResult = preview;
        await mount({ presentation: 'screen' }); await loaded();
        expect(screen.findByTestId('session-run-details-turn-failure')).not.toBeNull();
        expect(screen.getTextContent()).toContain('usage.board.plans.capacityResets');
        expect(screen.findAllHostsByTestId('session-run-details-latest-tool-result')).toHaveLength(0);
        await screen.pressByTestIdAsync('session-run-details-turn-failure-action');
        const { router } = await import('expo-router');
        expect(vi.mocked(router.push)).toHaveBeenCalledWith('/(app)/settings/connected-services');
        expect(screen.findAllByType(SessionExecutionRunInfoCard)).toHaveLength(1);
    });
    it.each([
        ['provider_authorization_changed', 'settingsProviders.errors'],
        ['mystery_runner_code', 'runs.runDetails.failedWithoutCause'],
    ])('never leaves a failed Run without a sentence when it recorded only a code (%s)', async (code, expected) => {
        runState = createRun({ status: 'failed', finishedAtMs: 2, error: { code, message: code } });
        await mount(); await loaded();
        expect(screen.findByTestId('session-run-details-turn-failure')).not.toBeNull();
        expect(screen.getTextContent()).toContain(expected);
    });
    it('shows that the last response stopped and keeps the detached Run open for another message', async () => {
        runState = liveRun({ inputTurns: { occurrenceId: 'occurrence-1', last: {
            turnId: 'turn-1', inputIds: ['input-1'], state: 'cancelled',
        } } });
        await mount({ sessionId: null, workspace: { machineId: 'm1' } }); await loaded();
        expect(screen.findByTestId('session-run-details-turn-stopped')).not.toBeNull();
        expect(screen.findByTestId('session-run-details-turn-failure')).toBeNull();
        expect(screen.findAllByType(AgentInput)).toHaveLength(1);
    });
    it('says on a kept Run that goes on that its last turn ended on a refused tool', async () => {
        runState = liveRun({ inputTurns: { occurrenceId: 'occurrence-1', last: { turnId: 'turn-1', inputIds: ['input-1'], state: 'failed',
            error: { code: 'execution_run_tool_refused', message: 'raw', refusedTool: { name: 'Write', readOnly: true } } } } });
        await mount(); await loaded();
        expect(screen.findByTestId('session-run-details-turn-failure')).not.toBeNull();
        expect(screen.getTextContent()).toContain('runs.runDetails.toolRefusedNamed');
    });
    it.each(['a refused tool', 'the reason of the Agent', 'the reason the conversation states'] as const)('says %s once when the conversation has its failure too', async kind => {
        recyclerBoundary.measured = true;
        const refusedTool = kind === 'a refused tool' ? { name: 'Write', readOnly: true } : undefined;
        const code = refusedTool ? 'execution_run_tool_refused' : 'provider_error';
        const said = refusedTool ? 'runs.runDetails.toolRefusedNamed' : 'The model is not available.';
        const issue = { v: 1, scope: 'primary_session', status: 'failed', code, source: 'agent_session_error', occurredAt: 7,
            sanitizedPreview: 'Provider session failed' } as const;
        const issueWithReason = { ...issue, failureCause: { code, phase: 'turn', failureReason: 'unclassified_provider_error', providerErrorMessage: said } } as const;
        const rowIssue = kind === 'the reason the conversation states' ? issueWithReason : issue;
        runState = liveRun({ intent: 'agent', inputTurns: { occurrenceId: 'occurrence-1', last: { turnId: 'turn-1', inputIds: ['input-1'], state: 'failed',
            error: { code, message: 'raw', ...(refusedTool ? { refusedTool } : { runtimeIssueV1: issueWithReason }) } } } });
        const row = (id: string, seq: number, role: 'user' | 'agent', text: string, meta?: Record<string, unknown>) => ({
            id, seq, createdAt: seq, sidechainId: runState.sidechainId, messageRole: role,
            content: { t: 'plain', v: { role, isSidechain: true, sidechainId: runState.sidechainId,
                content: role === 'user' ? { type: 'text', text } : { type: 'acp', agentId: 'droid',
                    data: { type: 'message', message: text, sidechainId: runState.sidechainId } }, ...(meta ? { meta } : {}) } } });
        sidechainHistory = SessionMessagesPageV1Schema.parse({ hasMore: false, nextBeforeSeq: null, messages: [
            row('question', 6, 'user', 'Write the file'),
            row('failure', 7, 'agent', `Droid turn failed: ${said}`, { source: 'runtime', runtimeIssueCode: code, runtimeIssueV1: rowIssue,
                ...(kind === 'the reason the conversation states' ? { runtimeIssueHasNativeReason: true } : {}),
                ...(refusedTool ? { runtimeRefusedToolV1: refusedTool } : {}) }),
        ] });
        await mount(); await loaded();
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Write the file'));
        expect(screen.getTextContent().split(said)).toHaveLength(2);
        expect(screen.getTextContent()).not.toContain('Provider session failed');
        expect(screen.findByTestId('session-run-details-turn-failure') === null).toBe(kind !== 'the reason of the Agent');
    });
    it.each([
        { last: 'the same words', answer: 'Not the asked result.' },
        { last: 'other words', answer: 'Something else.' },
    ])('says once why a Run with its tool marker failed when the conversation ends in $last', async ({ answer }) => {
        recyclerBoundary.measured = true;
        const reason = 'Not the asked result.';
        runState = createRun({ intent: 'delegate', status: 'failed', finishedAtMs: 8, error: { code: 'invalid_output', message: reason } });
        publishMarker('failed');
        sidechainHistory = SessionMessagesPageV1Schema.parse({ hasMore: false, nextBeforeSeq: null, messages: [{
            id: 'answer', seq: 7, createdAt: 7, sidechainId: runState.sidechainId, messageRole: 'agent',
            content: { t: 'plain', v: { role: 'agent', isSidechain: true, sidechainId: runState.sidechainId,
                content: { type: 'acp', agentId: 'droid', data: { type: 'message', message: answer, sidechainId: runState.sidechainId } } } },
        }] });
        await mount(); await loaded();
        await vi.waitFor(() => expect(screen.findAllByType(ChainTranscriptList).some(list => list.props.messages.length > 0)).toBe(true));
        expect(screen.getTextContent()).toContain(answer);
        expect(screen.getTextContent().split(reason)).toHaveLength(2);
    });
    it.each(['before its tool marker', 'under its tool marker'] as const)('keeps the composer above the phone\'s bottom bar %s', async placement => {
        runState = liveRun();
        if (placement === 'under its tool marker') publishMarker();
        function PhoneBar({ height }: Readonly<{ height: number }>) {
            const setHeight = useSessionCockpitBottomChromeHeightSetter();
            React.useLayoutEffect(() => setHeight(height), [height, setHeight]);
            return null;
        }
        screen = await renderScreen(<SessionCockpitChromeRegistryProvider>
            <PhoneBar height={94} />
            <SessionExecutionRunDetailsView sessionId="s1" serverId={serverId} runId="run_1" presentation="panel" />
        </SessionCockpitChromeRegistryProvider>);
        await loaded();
        await vi.waitFor(() => expect(composer()).toHaveLength(1));
        // It stands in the composer band a Session's own composer uses, and one frame clears the bar: never twice.
        const cleared: number[] = [];
        const around: unknown[] = [];
        for (let node = composer()[0]!.parent; node; node = node.parent) {
            if (typeof node.type !== 'string') continue;
            around.push(node.props.testID);
            cleared.push(Number(flattenTestStyle(node.props.style).paddingBottom ?? 0));
        }
        expect(around).toContain('agent-content-input-footer');
        expect(cleared.filter(padding => padding >= 94)).toEqual([94]);
    });
    it.each([
        { device: 'phone', width: 390, height: 844, marker: false, scrolls: true },
        { device: 'phone', width: 390, height: 844, marker: true, scrolls: true },
        { device: 'desktop', width: 1440, height: 960, marker: false, scrolls: false },
    ])('leaves a $device conversation its room under Notify me (tool marker=$marker)', async ({ width, height, marker, scrolls }) => {
        const windowSize = vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height, scale: 1, fontScale: 1 });
        onTestFinished(() => windowSize.mockRestore());
        runState = liveRun();
        if (marker) publishMarker();
        await mount(); await loaded();
        const notify = 'notify-run-terminal-switch:run_1';
        await vi.waitFor(() => expect(screen.findAllByTestId(notify).length).toBeGreaterThan(0));
        // On a phone the choice scrolls with the conversation; beside a wide one it stands still above it.
        expect(screen.findAllByType(ChainTranscriptList).some(list => list.findAllByProps({ testID: notify }).length > 0)).toBe(scrolls);
    });
    it('mounts the exact retained Run composer before any tool marker, with canonical queue/steer controls', async () => {
        runState = liveRun();
        await mount({ retryInputLocalId: 'first-input-1' }); await loaded();
        await vi.waitFor(() => expect(composer()).toHaveLength(1));
        expect(composer()[0]!.props).toMatchObject({ sessionId: 's1', serverId, canSendMessages: true,
            recipient: { kind: 'execution_run', runId: 'run_1' }, initialLocalId: 'first-input-1',
            executionRunRequestedAction: { v: 1, kind: 'steer_if_active' },
            extraActionChips: expect.arrayContaining([expect.objectContaining({ key: 'execution-run-requested-action', controlId: 'delivery' })]),
        });
        // "To:" names the Run by what it is for, never by its id.
        const recipientChip = composer()[0]!.props.extraActionChips.find((chip: { controlId?: string }) => chip.controlId === 'recipient');
        expect(recipientChip?.collapsedOptionsPopover?.label).toEqual(expect.any(String));
        expect(recipientChip.collapsedOptionsPopover.label).not.toContain('run_1');
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_SEND)).toEqual([]);
        await vi.waitFor(() => expect(httpReads.some(request => request.path === '/v2/sessions/s1/execution-runs/run_1/pending')).toBe(true));
    });
    it('shows a canonical waiting state before a Run has a transcript marker or queued rows', async () => {
        // Current public Run state always names its transcript IDs, even before their rows arrive.
        runState = createRun();
        await mount(); await loaded();
        expect(screen.findByTestId('session-run-details-pre-marker-state')).not.toBeNull();
        expect(screen.getTextContent()).toContain('status.awaitingUpdates');
        expect(composer()).toHaveLength(0);
        await act(async () => publishMarker());
        expect(screen.findByTestId('session-run-details-pre-marker-state')).toBeNull();
    });
    it('opens the Session Run route on its Home before the first tool marker', async () => {
        runState = liveRun({ display: { title: 'Prepared handoff' } });
        await mount(); await loaded();
        const { router } = await import('expo-router');
        await screen.pressByTestIdAsync('session-run-details-open-run');
        const href = vi.mocked(router.push).mock.calls.at(-1)?.[0];
        if (typeof href !== 'string') throw new Error('Expected the clicked link to supply a URL');
        const url = new URL(href, 'https://happier.test');
        expect(url.pathname).toBe('/session/s1/runs/run_1');
        expect(url.searchParams.get('serverId')).toBe(serverId);
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        routeBoundary.pathname = url.pathname;
        const events = new EventTarget();
        Object.assign(window, { location: url,
            history: { state: null, pushState: () => {}, replaceState: () => {} }, sessionStorage: { getItem: () => 'main' },
            addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events),
            dispatchEvent: events.dispatchEvent.bind(events) });
        const { SessionRunDetailsScreen } = await import('@/app/(app)/session/[id]/runs/[runId]');
        const { renderRealAppRoute } = await import('@/dev/testkit/render/renderRealAppRoute');
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.homes.home!.serverUrl);
        await screen.unmount();
        // Opening from an already visible Session carries its current turn projection.
        const session = getStorage().getState().sessions.s1!;
        getStorage().getState().applySessions([{ ...session,
            sessionTurns: { v: 1, sessionId: session.id, updatedAt: session.updatedAt, turns: [] },
        }]);
        screen = await renderRealAppRoute(() => (
            <WorkspaceProvider enabled catalog={catalog}>{navigation => {
                const group = navigation.state.groups[navigation.state.focusedGroupId];
                const tab = navigation.state.tabs[group.activeTabId];
                expect(tab.target.params).toMatchObject({ id: 's1', runId: 'run_1', serverId });
                return <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname={url.pathname}
                    focused visible navigation={navigation.navigationForTab(tab.id)}>
                    <SessionRunDetailsScreen />
                </DestinationInstanceHost>;
            }}</WorkspaceProvider>
        ), credentials);
        await loaded();
        expect(info().run).toMatchObject({ runId: 'run_1', display: { title: 'Prepared handoff' } });
        expect(screen.findByTestId('session-run-details-open-run')).toBeNull();
    });
    it('preserves an unqualified Session address when opening the Run route', async () => {
        runState = liveRun();
        await mount({ serverId: undefined }); await loaded();
        const { router } = await import('expo-router');
        await screen.pressByTestIdAsync('session-run-details-open-run');
        expect(router.push).toHaveBeenLastCalledWith('/session/s1/runs/run_1');
    });
    it('does not announce waiting for updates for a finished empty Run', async () => {
        runState = createRun({ status: 'succeeded', finishedAtMs: 2 });
        await mount(); await loaded();
        expect(info().run.status).toBe('succeeded');
        expect(screen.findByTestId('session-run-details-pre-marker-state')).toBeNull();
        expect(screen.getTextContent()).not.toContain('status.awaitingUpdates');
        expect(composer()).toHaveLength(0);
    });
    it.each([false, true])('shows the person’s committed question in the Run transcript with a tool marker=%s', async (withMarker) => {
        recyclerBoundary.measured = true;
        runState = liveRun();
        if (withMarker) publishMarker();
        getStorage().getState().applyMessages('s1', [{ id: 'run-question', localId: 'question-input', createdAt: 2, seq: 23,
            role: 'user', isSidechain: false, content: { type: 'text', text: 'Captured evidence for the Run. Why keep the selection?' },
            meta: { displayText: 'Why keep the selection?', happier: { kind: 'participant_message.v1', payload: { recipient: { kind: 'execution_run', runId: 'run_1' } } } },
        }, { id: 'run-answer', localId: null, createdAt: 3, seq: 25, role: 'agent', isSidechain: true, sidechainId: 'toolu_1',
            content: [{ type: 'text', text: 'It survives refresh.', uuid: 'answer-text', parentUUID: null }],
        }]);
        getStorage().getState().applyMessagesLoaded('s1');
        await mount(); await loaded();
        await vi.waitFor(() => {
            const list = screen.findByType(ChainTranscriptList);
            expect(list.props.messages.map((message: Message) => message.kind)).toEqual(['user-text', 'agent-text']);
            expect(list.props.messages[0]).toMatchObject({ kind: 'user-text', localId: 'question-input', displayText: 'Why keep the selection?' });
            // On the Run's own page the question reads as the person's message, not a "To: <Run>" card.
            expect(list.props.messages[0].meta?.happier).toBeUndefined();
        });
        expect(screen.getTextContent()).toContain('Why keep the selection?');
        expect(screen.getTextContent()).not.toContain('Captured evidence for the Run.');
    });

    it.each([
        { reason: 'a Session Agent start', launchOrigin: { kind: 'session', sessionId: 's1' }, showTask: true },
        { reason: 'a Session Agent start that failed before its reply', launchOrigin: { kind: 'session', sessionId: 's1' }, showTask: true, failed: true },
        { reason: 'a person’s Session Run draft', launchOrigin: { kind: 'session', sessionId: 's1', draftCorrelationId: 'draft_1' }, showTask: false },
        { reason: 'an external start', launchOrigin: { kind: 'external', source: 'cli' }, showTask: false },
    ] as const)('uses the committed Run marker with the correct task attribution for $reason', async ({ launchOrigin, showTask, ...start }) => {
        const failed = 'failed' in start;
        recyclerBoundary.measured = true;
        const lastLine = 'Report the last finding too.';
        const shownTask = 'Review the **recovery** evidence.';
        const instructions = [shownTask, ...Array.from({ length: 60 }, (_, index) => `Check record ${index}.`), lastLine].join('\n\n');
        const answer = 'The Run can be recovered.';
        const senderLine = t('message.provenanceFrom', { source: 'Lead Session' });
        runState = liveRun({ intent: 'agent', launchOrigin, ...(failed ? {
            status: 'failed' as const, error: { code: 'execution_run_failed' },
        } : {}) });
        const store = getStorage().getState();
        const session = store.sessions.s1!;
        store.applySessions([{ ...session, updatedAt: session.updatedAt + 1, metadata: { ...session.metadata!,
            summary: { text: 'Lead Session', updatedAt: 1 } } }]);
        publishMarker(failed ? 'failed' : 'running', { instructions, launchOrigin });
        if (!failed) store.applyMessages('s1', [{
            id: 'run-answer', localId: null, createdAt: 3, seq: 25, role: 'agent', isSidechain: true, sidechainId: 'toolu_1',
            content: [{ type: 'text', text: answer, uuid: 'answer-text', parentUUID: null }],
        }]);

        await mount(); await loaded();

        await vi.waitFor(() => {
            const transcript = screen.getTextContent();
            if (!failed) expect(transcript).toContain(answer);
            if (showTask) {
                expect(transcript).toContain(senderLine);
                // Said once, and a long task is shown whole. (The test renderer prints Markdown as written.)
                expect(transcript.split(shownTask)).toHaveLength(2);
                expect(transcript).toContain(lastLine);
                expect(transcript.indexOf(senderLine)).toBeLessThan(transcript.indexOf(shownTask));
                if (!failed) expect(transcript.indexOf(lastLine)).toBeLessThan(transcript.indexOf(answer));
            } else {
                expect(transcript).not.toContain(senderLine);
                expect(transcript).not.toContain(shownTask);
            }
        });
    });

    it('shows only the Run activity after its tool marker arrives with tool calls hidden', async () => {
        const originalPlatform = Platform.OS;
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
        onTestFinished(() => { Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform }); });
        recyclerBoundary.measured = true;
        runState = liveRun({ intent: 'plan' });
        const store = getStorage();
        const { TranscriptSessionActivityLine } = await import('@/components/sessions/transcript/TranscriptSessionActivityLine');
        screen = await renderScreen(<>
            <TranscriptSessionActivityLine sessionId="s1" serverId={serverId} />
            <SessionExecutionRunDetailsView sessionId="s1" serverId={serverId} runId="run_1" presentation="panel" />
        </>);
        await loaded();
        expect(screen.findByTestId('session-run-details-accessibility-status')).not.toBeNull();
        expect(screen.findByTestId('transcript-session-activity-status')).toBeNull();

        await act(async () => publishMarker());
        await vi.waitFor(() => expect(screen.findByType(ChainTranscriptList).props.messageWrapperTestIdPrefix)
            .toBe('tool-fullview-transcript-message'));
        await act(async () => {
            const now = Date.now();
            const session = store.getState().sessions.s1!;
            store.setState({ settings: { ...store.getState().settings, transcriptToolCalls: 'hidden' } });
            store.getState().applySessions([{ ...session, active: true, activeAt: now, thinking: true, thinkingAt: now,
                latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: now }]);
        });
        expect(screen.findByTestId('session-run-details-accessibility-status')).not.toBeNull();
        expect(screen.findByTestId('transcript-session-activity-status')).not.toBeNull();
        const chain = screen.findByType(ChainTranscriptList);
        expect(chain.findAll(node => node.props.testID === 'transcript-session-activity-status')).toHaveLength(0);
    });

    it('keeps a saved walkthrough receipt navigable inside the tool-marker Run transcript', async () => {
        recyclerBoundary.measured = true;
        runState = liveRun();
        publishMarker();
        const { ScmDiffSummaryGenerateSuccessSchema } = await import('@happier-dev/protocol/scm');
        const payload = ScmDiffSummaryGenerateSuccessSchema.parse({ success: true, sourceKey: 'receipt-comparison', resultId: 'receipt-result', revision: 1,
            metadata: { source: { kind: 'workingTree' }, sourceKey: 'receipt-comparison' },
            comparison: { id: 'receipt-comparison', source: { kind: 'workingTree' }, repository: { rootPath: '/repo' }, endpoints: {},
                inventory: { state: 'complete', reasons: [], files: [] } }, requestedOutputs: ['walkthrough'],
            outputs: { walkthrough: { state: 'complete', value: { title: 'Saved reading', intro: '', stops: [], otherChangeRefs: [] } } },
            analysis: { suppliedChangeRefs: [], analysedChangeRefs: [], remainingChangeRefs: [] } });
        getStorage().getState().applyMessages('s1', [{ id: 'receipt-message', localId: null, createdAt: 3, seq: 3,
            role: 'agent', isSidechain: true, sidechainId: 'toolu_1',
            content: [{ type: 'text', text: 'Walkthrough written.', uuid: 'receipt-text', parentUUID: null }],
            meta: { happier: { kind: 'scm_diff_summary.v1', payload },
                scmResultUpdate: { status: 'published', canUndo: false, outputs: [{ kind: 'walkthrough', change: 'created' }] } },
        }]);
        await mount(); await loaded();
        await vi.waitFor(() => expect(screen.findByType(ChainTranscriptList).props.messages).toEqual([
            expect.objectContaining({ kind: 'agent-text', meta: expect.objectContaining({ scmResultUpdate: expect.anything() }) }),
        ]));
        expect(screen.findByTestId('scm-result-receipt')).not.toBeNull();
        await vi.waitFor(() => expect(screen.findByTestId('scm-result-receipt-open')).not.toBeNull());
        await screen.pressByTestIdAsync('scm-result-receipt-open');
        const { router } = await import('expo-router');
        expect(vi.mocked(router.push)).toHaveBeenCalledWith(expect.stringContaining('details=scmReview'));
        expect(vi.mocked(router.push)).toHaveBeenCalledWith(expect.stringContaining('receipt-comparison'));
        const href = vi.mocked(router.push).mock.calls.at(-1)?.[0];
        expect(typeof href).toBe('string');
        const { parseSessionPaneUrlState } = await import('@/components/sessions/panes/url/sessionPaneUrlState');
        const params = Object.fromEntries(new URL(String(href), 'https://happier.test').searchParams);
        if (!payload.comparison) throw new Error('Expected the saved receipt fixture to include its comparison');
        expect(parseSessionPaneUrlState(params)?.details).toMatchObject({ comparison: {
            comparisonId: payload.comparison.id,
            savedResult: { cwd: payload.comparison.repository.rootPath, resultId: payload.resultId },
        } });
    });

    it.each([false, true])('names a walkthrough conversation recipient before and after its tool marker=%s', async withMarker => {
        runState = liveRun({ intent: 'scm_diff_summary' });
        if (withMarker) publishMarker();
        const title = vi.fn();
        await mount({ openingTitle: 'Change summary', onTitleResolved: title }); await loaded();
        await vi.waitFor(() => expect(composer()).toHaveLength(1));
        expect(composer()[0]!.props.recipient).toMatchObject({ label: 'walkthrough.eyebrow' });
        expect(title).toHaveBeenCalledWith('walkthrough.conversationTitle');
    });

    it.each(['direct', 'tool-marker', 'detached'] as const)('sends a walkthrough conversation through the current saved result Action from %s', async entrance => {
        const detached = entrance === 'detached';
        const { ScmDiffSummaryResultSchema } = await import('@happier-dev/protocol/scm/diffSummaryResult');
        const current = ScmDiffSummaryResultSchema.parse({ resultId: 'conversation-result', revision: 7, canUndo: true,
            output: { success: true, resultId: 'conversation-result', revision: 7, runId: 'run_1', sourceKey: 'comparison',
                metadata: { source: { kind: 'workingTree' }, sourceKey: 'comparison' },
                comparison: { id: 'comparison', source: { kind: 'workingTree' }, repository: { rootPath: '/worktree' }, endpoints: {},
                    inventory: { state: 'complete', reasons: [], files: [] } }, requestedOutputs: ['walkthrough'],
                outputs: { walkthrough: { state: 'complete', value: { title: 'My current title', intro: '', stops: [], otherChangeRefs: [] } } },
                analysis: { suppliedChangeRefs: [], analysedChangeRefs: [], remainingChangeRefs: [] } } });
        runState = liveRun({ intent: 'scm_diff_summary' });
        structuredMeta = { kind: 'scm_diff_summary.v1', payload: { ...current.output, revision: 1 } };
        if (entrance === 'tool-marker') publishMarker();
        const original = boundary.call.getMockImplementation()!;
        boundary.call.mockImplementation(async (method, input) => {
            if (method === RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_READ) return { success: true, result: current };
            if (method === RPC_METHODS.SCM_DIFF_SUMMARY_DISCUSS) return { success: true, result: current, runId: 'run_1', inputId: 'refine-input' };
            return original(method, input);
        });
        await mount(detached ? { sessionId: null, workspace: { machineId: 'm1', cwd: '/worktree' } } : {}); await loaded();
        const inputId = detached ? 'new-session-composer-input' : 'session-composer-input';
        const sendId = detached ? 'new-session-composer-send' : 'session-composer-send';
        await vi.waitFor(() => expect(screen.findAllByTestId(inputId).some(node => typeof node.props.onChangeText === 'function')).toBe(true));
        const input = screen.findAllByTestId(inputId).find(node => typeof node.props.onChangeText === 'function')!;
        await act(async () => input.props.onChangeText('Explain this in ordinary prose; leave the saved walkthrough unchanged.'));
        await screen.pressByTestIdAsync(sendId);
        await vi.waitFor(() => expect(calls(RPC_METHODS.SCM_DIFF_SUMMARY_DISCUSS), JSON.stringify(vi.mocked(Modal.alert).mock.calls)).toHaveLength(1));
        expect(calls(RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_READ)).toHaveLength(1);
        expect(calls(RPC_METHODS.SCM_DIFF_SUMMARY_DISCUSS)[0]![1]).toMatchObject({ resultId: current.resultId,
            expectedRevision: current.revision, message: 'Explain this in ordinary prose; leave the saved walkthrough unchanged.' });
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_SEND)).toHaveLength(0);
        expect(boundary.messages).toHaveLength(0);
        await vi.waitFor(() => expect(readComposerText(screen.findByType(AgentInput))).toBe(''));
        expect(vi.mocked(Modal.alert)).not.toHaveBeenCalled();
        if (!detached) {
            const props = composer()[0]!.props as React.ComponentProps<typeof SessionParticipantComposer>;
            const picker = props.extraActionChips?.find(chip => chip.controlId === 'recipient')?.collapsedOptionsPopover;
            const lead = picker?.presentation === 'list' ? picker.rootStep?.sections.flatMap(section =>
                section.kind === 'static' ? section.options : []).find(option => option.id === 'lead') : undefined;
            if (!lead?.onSelect) throw new Error('Expected the shared Session recipient option');
            await act(async () => lead.onSelect!());
            expect(composer()[0]!.props.recipient).toBeNull();
            expect(composer()[0]!.props.submitPreparedMessage).toBeUndefined();
            getStorage().getState().applySessions([{ ...getStorage().getState().sessions.s1!, pendingVersion: 1, pendingCount: 0 }]);
            getStorage().setState(state => ({ settings: { ...state.settings, sessionMessageSendMode: 'server_pending' } }));
            expect(sentMessages).toEqual([]);
            await act(async () => input.props.onChangeText('Ask the Session agent instead'));
            await screen.pressByTestIdAsync(sendId);
            await vi.waitFor(() => expect(sentMessages, JSON.stringify(vi.mocked(Modal.alert).mock.calls)).toHaveLength(1));
            expect(sentMessages[0]).toMatchObject({ sessionId: 's1', message: 'Ask the Session agent instead' });
            expect(sentMessages[0]).not.toHaveProperty('recipient');
            expect(calls(RPC_METHODS.SCM_DIFF_SUMMARY_DISCUSS)).toHaveLength(1);
        }
    });

    it('restores full-content transcript demand when returning to a running Run panel', async () => {
        const { readMountedSessionRealtimeTranscriptConsumerSessionIds } = await import('@/sync/runtime/sessionRealtimeTranscriptConsumers');
        runState = liveRun({ intent: 'agent', ioMode: 'request_response', turnInFlight: true });
        await mount(); await loaded();
        await vi.waitFor(() => expect(readMountedSessionRealtimeTranscriptConsumerSessionIds(serverId)).toContain('s1'));
        await screen.unmount();
        expect(readMountedSessionRealtimeTranscriptConsumerSessionIds(serverId)).not.toContain('s1');
        await mount(); await loaded();
        await vi.waitFor(() => expect(readMountedSessionRealtimeTranscriptConsumerSessionIds(serverId)).toContain('s1'));
    });

    it('clears an admitted Run draft after navigation while preserving a newer draft on return', async () => {
        runState = liveRun({ intent: 'agent', ioMode: 'request_response', turnInFlight: false });
        const { getSessionDraftSnapshot, writeExistingSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { getSessionDraftDocumentField } = await import('@/sync/ops/sessionDrafts/sessionDraftDocumentFields');
        const scope = { serverId, accountId: 'account-1' };
        const address = { kind: 'run' as const, sessionId: 's1', runId: 'run_1' };
        const draftText = () => getSessionDraftDocumentField(getSessionDraftSnapshot(scope, address)?.document ?? null,
            { kind: 'composer', field: 'text' })?.value ?? '';
        getStorage().getState().applySessions([{ ...getStorage().getState().sessions.s1!, pendingVersion: 1, pendingCount: 0 }]);
        getStorage().setState(state => ({ settings: { ...state.settings, sessionMessageSendMode: 'server_pending' } }));
        writeExistingSessionDraft({ scope, sessionId: 's1', runId: 'run_1', patch: { text: 'An unsent Run draft' } });
        const admission = createDeferred<void>();
        messageAcceptance = admission.promise;
        await mount(); await loaded();
        await vi.waitFor(() => expect(readComposerText(screen.findByType(AgentInput))).toBe('An unsent Run draft'));
        await vi.waitFor(() => expect(composer().some(node => node.props.canSendMessages === true)).toBe(true));
        await vi.waitFor(() => expect(screen.findAllByTestId('session-composer-input').some(node => typeof node.props.onChangeText === 'function')).toBe(true));
        const input = screen.findAllByTestId('session-composer-input').find(node => typeof node.props.onChangeText === 'function')!;
        await act(async () => input.props.onChangeText('Continue this conversation'));
        expect(draftText()).toBe('Continue this conversation');
        expect(readComposerText(screen.findByType(AgentInput))).toBe('Continue this conversation');
        // Test Renderer has no mounted native editor to flush; deliver its public
        // send event with the live text while retaining the real admission path.
        await act(async () => screen.findByType(AgentInput).props.onSend({ inputTextOverride: 'Continue this conversation' }));
        await vi.waitFor(() => expect(sentMessages).toHaveLength(1));
        expect(sentMessages[0]).toMatchObject({ sessionId: 's1', message: 'Continue this conversation',
            recipient: { kind: 'execution_run', runId: 'run_1' } });
        // Sent: out of the box and in the Run's conversation, before anybody answered.
        const waitingRows = () => getStorage().getState().sessionPending.s1?.messages ?? [];
        expect(readComposerText(screen.findByType(AgentInput))).toBe('');
        expect(waitingRows()).toMatchObject([{ source: 'local_outbound', text: 'Continue this conversation', recipient: { runId: 'run_1' } }]);
        await screen.unmount();
        await act(async () => admission.resolve());
        await vi.waitFor(() => expect(draftText()).toBe(''));
        // The Run's queue no longer lists it, so no waiting row stays beside the Run's own message.
        await vi.waitFor(() => expect(waitingRows()).toEqual([]));
        await mount(); await loaded();
        await vi.waitFor(() => expect(readComposerText(screen.findByType(AgentInput))).toBe(''));
        await vi.waitFor(() => expect(composer().some(node => node.props.canSendMessages === true)).toBe(true));
        // A later edit belongs to the new mounted composer and survives an old admission.
        const laterAdmission = createDeferred<void>();
        messageAcceptance = laterAdmission.promise;
        const nextInput = screen.findAllByTestId('session-composer-input').find(node => typeof node.props.onChangeText === 'function')!;
        await act(async () => nextInput.props.onChangeText('Another submitted input'));
        await act(async () => screen.findByType(AgentInput).props.onSend({ inputTextOverride: 'Another submitted input' }));
        await vi.waitFor(() => expect(sentMessages).toHaveLength(2));
        await screen.unmount();
        writeExistingSessionDraft({ scope, sessionId: 's1', runId: 'run_1', patch: { text: 'A newer unsent edit' } });
        await act(async () => laterAdmission.resolve());
        await mount(); await loaded();
        await vi.waitFor(() => expect(readComposerText(screen.findByType(AgentInput))).toBe('A newer unsent edit'));
    });

    it.each(['before its transcript marker', 'from its transcript marker'] as const)(
        'keeps the unsent text and a refused message in view when a handed-off task finishes (opened %s)', async opened => {
        runState = liveRun({ intent: 'delegate', runClass: 'bounded', retentionPolicy: 'ephemeral', turnInFlight: true });
        if (opened === 'from its transcript marker') publishMarker();
        const { writeExistingSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        writeExistingSessionDraft({ scope: { serverId, accountId: 'account-1' }, sessionId: 's1', runId: 'run_1',
            patch: { text: 'And mention the fix' } });
        await mount(); await loaded();
        await vi.waitFor(() => expect(readComposerText(screen.findByType(AgentInput))).toBe('And mention the fix'));

        // Home could no longer hand the last message to the Run: it had just finished.
        const refused = createPendingMessageFixture({ id: 'refused-1', localId: 'refused-1',
            pendingOutboxScope: { serverId, accountId: 'account-1' }, recipient: { kind: 'execution_run', runId: 'run_1' }, text: 'Keep it short' });
        pendingRows.push({ localId: refused.localId!, recipient: { kind: 'execution_run', runId: 'run_1' },
            messageRole: 'user', content: SessionStoredMessageContentSchema.parse({ t: 'plain', v: {
                role: 'user', content: { type: 'text', text: refused.text }, meta: {},
            } }), status: 'queued', deliveryStatus: { status: 'blocked', reason: 'session_input_target_unavailable' },
            position: 0, createdAt: 1, updatedAt: 1 });
        getStorage().getState().applyPendingSnapshot('s1', { messages: [refused], discarded: [] });
        const { interaction: _interaction, ...finished } = runState;
        runState = { ...finished, status: 'succeeded', turnInFlight: false, finishedAtMs: 2 };
        structuredMeta = { kind: 'delegate_output.v1', payload: {
            runRef: { runId: 'run_1', callId: 'toolu_1', backendId: 'codex' },
            summary: 'Release notes tidied.', deliverables: [], generatedAtMs: 2,
        } };
        await refresh();
        await vi.waitFor(() => expect(info().run.status).toBe('succeeded'));
        expect(screen.getTextContent()).toContain('Release notes tidied.');
        await vi.waitFor(() => expect(readComposerText(screen.findByType(AgentInput))).toBe('And mention the fix'));
        expect(composer()).toHaveLength(1);
        expect(composer()[0]!.props.isSendDisabled).toBe(true);
        expect(screen.getTextContent()).toContain('sessionWork.notify.runFinished');
        expect(screen.findByType(PendingMessagesTranscriptBlock).props.pendingMessages)
            .toEqual([expect.objectContaining({ localId: 'refused-1', text: 'Keep it short' })]);
    });

    it.each([
        { role: 'owner alone', starter: 'account-1', recipient: false, shown: false },
        { role: 'colleague', starter: 'owner', recipient: true, shown: true },
        { role: 'owner with a colleague starter', starter: 'colleague', recipient: false, shown: true },
    ])('shows the Run starter only when someone else started it ($role)', async ({ starter, recipient, shown }) => {
        if (recipient) shareWithGuest();
        runState = liveRun({ intent: 'agent', startedByAccountId: starter });
        await mount(); await loaded();

        expect(screen.getTextContent().includes('sessionsList.library.startedBy')).toBe(shown);
    });

    it.each(['view', 'edit'] as const)('shows attached Run input, Stop and Cancel only with edit access (%s)', async (level) => {
        shareWithGuest('m1', level);
        runState = liveRun({ intent: 'agent', turnInFlight: true, inputTurns: { occurrenceId: 'occurrence-1', current: {
            turnId: 'turn-1', inputIds: ['input-1'], state: 'active',
        } } });
        await mount(); await loaded(); await menu();

        expect.soft(Boolean(screen.findByTestId('session-run-details-stop'))).toBe(level === 'edit');
        expect.soft(Boolean(screen.findByTestId('session-run-details-cancel-turn'))).toBe(level === 'edit');
        expect(composer()).toHaveLength(level === 'edit' ? 1 : 0);
    });

    it.each(['view', 'edit'] as const)('shows Resume only with edit access to the attached Session (%s)', async (level) => {
        shareWithGuest('m1', level);
        runState = liveRun({ status: 'succeeded', interaction: undefined, lifecycle: { v: 1, state: 'recoverable' } });
        await mount(); await loaded(); await menu();

        expect(Boolean(screen.findByTestId('session-run-details-resume'))).toBe(level === 'edit');
    });

    it.each(['view', 'edit'] as const)('offers to send a Run result to the lead Session only with edit access (%s)', async level => {
        shareWithGuest('m1', level);
        runState = liveRun({ status: 'succeeded' });
        latestToolResult = 'The Run result';
        await mount(); await loaded(); await menu();

        expect(screen.findByTestId('session-run-menu-copy-result')).not.toBeNull();
        expect(Boolean(screen.findByTestId('session-run-menu-send-to-session'))).toBe(level === 'edit');
    });

    it('shows Home’s refusal for an issued attached Run Stop without offering to stop the Session', async () => {
        runState = liveRun();
        stopReply = async () => ({ ok: false, errorCode: 'RPC_FORBIDDEN', error: 'Forbidden' });
        await mount(); await loaded(); await menu();
        await screen.pressByTestIdAsync('session-run-details-stop');

        await vi.waitFor(() => expect(screen.getTextContent()).toContain('errors.permissionDenied'));
        expect(screen.findByTestId('session-run-details-stop-failed-secondary-action')).toBeNull();
        expect(calls(RPC_METHODS.STOP_SESSION)).toHaveLength(0);
    });

    it.each([null, 'm1'])('sends the editor’s Run message through Home with computer projection %s', async machineId => {
        runState = liveRun({ intent: 'delegate', turnInFlight: true });
        shareWithGuest(machineId);
        await mount(); await loaded();
        await vi.waitFor(() => expect(composer()[0]?.props.canSendMessages).toBe(true));
        await act(async () => screen.findByType(AgentInput).props.onSend({ inputTextOverride: 'Look at the logs too' }));
        await vi.waitFor(() => expect(sentMessages).toEqual([{
            message: 'Look at the logs too', recipient: { kind: 'execution_run', runId: 'run_1' }, targetMachineId: undefined,
        }]));
    });

    /** What the Session waits for: this Run's question, another Run's, and its own Agent's. */
    async function publishRequests() {
        const ask = (command: string) => ({ tool: 'Bash', kind: 'permission' as const, arguments: { command }, createdAt: 1 });
        const session = getStorage().getState().sessions.s1!;
        await act(async () => getStorage().getState().applySessions([{ ...session, agentState: { requests: {
            [runRequestId]: ask('sleep 4'),
            'execution-run:run_2:occurrence:ask': ask('sleep 5'),
            'lead-ask': ask('sleep 6'),
        } } }]));
    }
    const runRequestId = 'execution-run:run_1:occurrence:ask';

    function prepareRunQuestion() {
        runState = liveRun({ backendTarget: { kind: 'builtInAgent', agentId: 'opencode' } });
        const toolCallId = 'call_colour';
        const turnId = 'turn-1';
        const requestId = buildRunScopedExecutionPermissionRequestId({
            runId: runState.runId, controllerOccurrenceId: 'occurrence-1', providerRequestId: toolCallId,
        });
        const question = 'Which colour?';
        const questionId = `${toolCallId}:0`;
        const choices = [
            { id: `${questionId}:choice:0`, label: 'Blue', description: 'Use blue' },
            { id: `${questionId}:choice:1`, label: 'Green', description: 'Use green' },
        ];
        const toolInput = { questions: [{ id: questionId, question, required: true, selection: 'single', options: choices, allowCustom: true }] };
        const requestInput = toStructuredQuestionPermissionInput({
            questions: [{ id: questionId, prompt: question, required: true, type: 'singleChoice', choices, allowCustom: true }],
        });
        const agentState = AgentStateSchema.parse({ requests: { [requestId]: {
            tool: 'AskUserQuestion', arguments: requestInput, kind: 'user_action', createdAt: 3,
            sidechainId: runState.sidechainId, turnId,
        } } });
        sidechainHistory = SessionMessagesPageV1Schema.parse({ hasMore: false, nextBeforeSeq: null, messages: [{
            id: 'run-question', seq: 2, createdAt: 2, sidechainId: runState.sidechainId, messageRole: 'agent',
            content: {
                t: 'plain',
                v: {
                    role: 'agent', isSidechain: true, sidechainId: runState.sidechainId,
                    content: {
                        type: 'acp', agentId: 'opencode',
                        data: { type: 'tool-call', callId: toolCallId, name: 'AskUserQuestion', input: toolInput, sidechainId: runState.sidechainId },
                    },
                },
            },
        }] });
        const queuedAnswer = {
            localId: 'd'.repeat(32), position: 0, createdAt: 4, updatedAt: 4, messageRole: 'user',
            authorAccountId: 'account-1', requestedAction: { v: 3, kind: 'respond_to_agent' }, status: 'queued',
            content: { t: 'plain', v: { id: requestId, requestCreatedAt: 3, turnId, approved: true, answers: { [questionId]: [choices[1]!.id] } } },
        };
        return { question, requestId, turnId, agentState, queuedAnswer };
    }

    function recordRunQuestionViewport(width: number, height: number) {
        const windowSize = vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height, scale: 1, fontScale: 1 });
        onTestFinished(() => windowSize.mockRestore());
    }

    async function waitForRunQuestionPage() {
        await vi.waitFor(() => expect(screen.findAllByType(SessionExecutionRunInfoCard).length).toBe(1));
    }

    function runQuestionText(surface: string) {
        return screen.getTextContent(screen.findHostByTestId(surface)!);
    }

    function countRunQuestionHosts(surface: string, testId: string) {
        return screen.findHostByTestId(surface)!.findAll(node =>
            typeof node.type === 'string' && node.props.testID === testId).length;
    }

    function expectOneKeptQuestion(surface: string) {
        const contents = runQuestionText(surface);
        expect(countRunQuestionHosts(surface, 'ask-user-question.answer-waiting'), contents).toBe(1);
        expect(countRunQuestionHosts(surface, 'ask-user-question'), contents).toBe(0);
        expect(contents).toContain('Green');
        expect(contents).not.toContain('Blue');
    }

    it('shows one kept Run question beside the lead when Home accepts the answer', async () => {
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        await import('@/components/tools/shell/views/ToolInlineBody');
        recyclerBoundary.measured = true;
        recordRunQuestionViewport(1440, 960);
        const { question, requestId, agentState, queuedAnswer } = prepareRunQuestion();

        function LeadQuestion() {
            const source = useSessionTranscriptSource();
            const request = source.usePendingUserActionRequest?.(requestId);
            const interaction = source.useInteraction();
            return <>
                {interaction.machineOffline && <View testID="lead-machine-offline" />}
                {request && <UserActionPromptCard request={request} metadata={null} location={null} questionPresentation="transcript"
                    sessionId="s1" serverId={serverId} canApprovePermissions={interaction.canApprovePermissions}
                    disabledReason={interaction.permissionDisabledReason} />}
            </>;
        }
        screen = await renderScreen(<AppPaneProvider>
            <View testID="lead">
                <AppSessionTranscriptSourceProvider sessionId="s1" serverId={serverId}>
                    <LeadQuestion />
                </AppSessionTranscriptSourceProvider>
            </View>
            <View testID="run">
                <SessionExecutionRunDetailsView sessionId="s1" serverId={serverId} runId="run_1" presentation="panel" />
            </View>
        </AppPaneProvider>);
        await waitForRunQuestionPage();
        const accountSocket = boundary.accountSockets.find(socket => socket.serverUrl === home.homes.home!.serverUrl && socket.isConnected())!;
        await act(async () => {
            keptRunAgentState = agentState;
            accountSocket.trigger('update', { id: 'question-opened', seq: 3, createdAt: 3, body: {
                t: 'update-session', id: 's1', agentState: { version: 2, value: JSON.stringify(agentState) },
                pendingUserActionRequestCount: 1, pendingRequestObservedAt: 3,
            } });
        });
        await vi.waitFor(() => {
            const transcript = runQuestionText('run');
            expect(transcript.split(question), transcript).toHaveLength(2);
            expect(countRunQuestionHosts('run', 'ask-user-question'), transcript).toBe(1);
        });
        await act(async () => {
            const activeAt = Date.now();
            keptRunComputerOfflineAt = activeAt;
            await publishMachineInventoryForTest({ serverId, accountId: 'account-1' }, [
                createHydratedPlainMachineFixture({ id: 'm1', accountId: 'account-1', machine: {
                    active: false, activeAt, presenceProtocolVersion: 1,
                } }),
            ]);
            accountSocket.trigger('update', { id: 'session-offline', seq: 4, createdAt: activeAt,
                body: { t: 'update-session', id: 's1', active: false, activeAt } });
        });
        await vi.waitFor(() => expect(screen.findHostByTestId('lead-machine-offline')).not.toBeNull());
        await act(async () => {
            keptRunAnswer = queuedAnswer;
            accountSocket.trigger('update', { id: 'answer-kept', seq: 5, createdAt: Date.now(),
                body: { t: 'pending-changed', sid: 's1', pendingCount: 0, pendingBlockedCount: 0, pendingVersion: ++pendingVersion } });
        });
        await vi.waitFor(() => expectOneKeptQuestion('run'));
        await vi.waitFor(() => expectOneKeptQuestion('lead'));
    });

    it('shows one kept Run question when a phone opens the saved Run offline', async () => {
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        await import('@/components/tools/shell/views/ToolInlineBody');
        recyclerBoundary.measured = true;
        recordRunQuestionViewport(390, 844);
        const { requestId, turnId, agentState, queuedAnswer } = prepareRunQuestion();
        keptRunComputerOfflineAt = Date.now();
        await publishMachineInventoryForTest({ serverId, accountId: 'account-1' }, [
            createHydratedPlainMachineFixture({ id: 'm1', accountId: 'account-1', machine: {
                active: false, activeAt: keptRunComputerOfflineAt, presenceProtocolVersion: 1,
            } }),
        ]);
        keptRunAgentState = agentState;
        keptRunAnswer = queuedAnswer;
        pendingVersion = 2;
        getStorage().setState({ sessionPending: {} });
        function WatchSavedQuestion() {
            const source = useSessionTranscriptSource();
            const request = source.usePendingUserActionRequest?.(requestId);
            const interaction = source.useInteraction();
            return <View testID={request && interaction.machineOffline ? 'saved-question-ready' : 'saved-question-loading'} />;
        }
        screen = await renderScreen(<AppPaneProvider>
            <AppSessionTranscriptSourceProvider sessionId="s1" serverId={serverId}>
                <WatchSavedQuestion />
            </AppSessionTranscriptSourceProvider>
        </AppPaneProvider>);
        const findHomeSocket = () => boundary.accountSockets.find(socket =>
            socket.serverUrl === home.homes.home!.serverUrl && socket.isConnected());
        await vi.waitFor(() => expect(Boolean(findHomeSocket())).toBe(true));
        const accountSocket = findHomeSocket()!;
        // Home supplies the Session's saved facts before the Run opens. Its pending reader reads the kept answer separately.
        await act(async () => {
            accountSocket.trigger('update', { id: 'offline-run-session', seq: 3, createdAt: keptRunComputerOfflineAt, body: {
                t: 'update-session', id: 's1', active: false, activeAt: keptRunComputerOfflineAt,
                agentState: { version: 2, value: JSON.stringify(agentState) },
                pendingUserActionRequestCount: 1, pendingRequestObservedAt: 3,
            } });
        });
        await vi.waitFor(() => {
            const session = getStorage().getState().sessions.s1;
            const request = session?.agentState?.requests?.[requestId];
            expect(session?.active).toBe(false);
            expect(request?.tool).toBe(agentState.requests?.[requestId]?.tool);
            expect(request?.turnId).toBe(turnId);
        });
        await vi.waitFor(() => expect(Boolean(screen.findHostByTestId('saved-question-ready'))).toBe(true));
        await screen.unmount();

        savedPhoneSessionResponse = createPlainSessionByIdResponseFixture({
            ...createSessionFixture({ id: 's1', serverId, active: false, activeAt: keptRunComputerOfflineAt,
                metadata: { path: '/repo', host: 'tester.local', machineId: 'm1', flavor: 'codex' } }),
            agentState, agentStateVersion: 2, pendingVersion, pendingCount: 0,
            pendingUserActionRequestCount: 1, pendingRequestObservedAt: 3,
        });
        expect(savedPhoneSessionResponse.session.agentState).toBe(JSON.stringify(agentState));
        publishMarker();
        getReply = async () => ({ ok: false, error: 'Run target unavailable', errorCode: 'execution_run_target_unavailable' });
        screen = await renderScreen(<AppPaneProvider>
            <View testID="run">
                <SessionExecutionRunDetailsView sessionId="s1" serverId={serverId} runId="run_1" presentation="screen" />
            </View>
        </AppPaneProvider>);
        await vi.waitFor(() => expectOneKeptQuestion('run'));
        await vi.waitFor(() => expect(savedPhoneMetadataPatchStatuses).toContain(409));
        await flushHookEffects({ cycles: 8, turns: 4 });
        expect(savedPhoneMetadataPatchStatuses).toEqual([409]);
        expect(httpReads.some(request => request.method === 'GET' && request.path === '/v2/sessions/s1/pending')).toBe(true);
        expect(screen.findAllByType(AgentInput).length, runQuestionText('run')).toBe(0);
        expect(runQuestionText('run')).toContain(t('runPage.savedConversation'));
        expect(httpReads.some(request => request.method === 'POST'
            && request.path === bindExternalActionExecutionAuthorizationHttpPathV1('execution.run.get'))).toBe(true);
    });

    it('reads the exact kept answer for a permission on the cold attached Run', async () => {
        runState = createRun();
        keptRunAnswer = {
            localId: 'd'.repeat(32), position: 0, createdAt: 2, updatedAt: 2, messageRole: 'user',
            authorAccountId: 'account-1', requestedAction: { v: 3, kind: 'respond_to_agent' }, status: 'queued',
            content: { t: 'plain', v: { id: runRequestId, requestCreatedAt: 1, approved: true } },
        };
        getStorage().setState({ sessionPending: {} });
        await publishRequests();
        getStorage().getState().applySessions([{ ...getStorage().getState().sessions.s1!, pendingVersion: 1 }]);
        await mount(); await loaded();
        const { readRetainedSessionAnswerMessage } = await import('@/sync/engine/pending/readWaitingSessionAnswer');
        await vi.waitFor(() => {
            expect(screen.findAllByType(PermissionPromptCard).map(card => card.props.request.id)).toEqual([runRequestId]);
            const queue = getStorage().getState().sessionPending.s1;
            expect(readRetainedSessionAnswerMessage(queue, { id: runRequestId, createdAt: 1 }, { serverId, accountId: 'account-1' })
                ?.pendingNativeAnswer).toMatchObject({ id: runRequestId, approved: true });
        });
        expect(httpReads.some(request => request.path === '/v2/sessions/s1/pending')).toBe(true);
    });

    it.each(['before its transcript marker', 'from its transcript marker'] as const)(
        'asks on the Run’s own page, once, and sends the answer to the Session’s own decision (opened %s)', async opened => {
        runState = liveRun({ intent: 'delegate', turnInFlight: true });
        if (opened === 'from its transcript marker') publishMarker();
        await mount(); await loaded();
        await publishRequests();
        await vi.waitFor(() => expect(screen.findAllByType(PermissionPromptCard).map(card => card.props.request.id)).toEqual([runRequestId]));
        await screen.pressByTestIdAsync('permission-footer.allow');
        await vi.waitFor(() => expect(calls(RPC_METHODS.SESSION_PERMISSION_RESPOND)).toEqual([[RPC_METHODS.SESSION_PERMISSION_RESPOND,
            expect.objectContaining({ id: runRequestId, approved: true })]]));
    });

    it.each(['before its transcript marker', 'from its transcript marker'] as const)(
        'asks once where the page has no composer, and takes the answer (opened %s)', async opened => {
        // A working Run that takes no messages.
        runState = createRun();
        if (opened === 'from its transcript marker') publishMarker();
        await mount(); await loaded();
        await publishRequests();
        await vi.waitFor(() => expect(screen.findAllByType(PermissionPromptCard).map(card => card.props.request.id)).toEqual([runRequestId]));
        expect(screen.findAllByType(AgentInput)).toHaveLength(0);
        await screen.pressByTestIdAsync('permission-footer.allow');
        await vi.waitFor(() => expect(calls(RPC_METHODS.SESSION_PERMISSION_RESPOND)).toEqual([[RPC_METHODS.SESSION_PERMISSION_RESPOND,
            expect.objectContaining({ id: runRequestId, approved: true })]]));
    });

    it.each(['reachable', 'offline'] as const)('asks a detached Run question once, below its transcript (computer %s)', async computer => {
        recyclerBoundary.measured = true;
        const callId = 'toolu_paper';
        const requestId = buildRunScopedExecutionPermissionRequestId({ runId: 'run_1', controllerOccurrenceId: 'occurrence_1', providerRequestId: callId });
        const prompt = 'Which paper do the price tags use?';
        let answered = false;
        const row = (seq: number, data: Record<string, unknown>) => ({
            id: `row-${seq}`, seq, localId: `row-${seq}`, messageRole: 'event', createdAt: seq * 100,
            content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'claude', data }, meta: { source: 'cli' } } },
        });
        getReply = async input => {
            runState = liveRun({ turnInFlight: !answered,
                ...(answered ? {} : { attention: { kind: 'user_action_required' as const, requestIds: [requestId] } }) });
            return {
                ...wireResult(),
                ...(answered ? {} : { questionOffers: [{ requestId, questions: [{ id: prompt, type: 'singleChoice', prompt, required: true,
                    allowCustom: true, choices: [{ id: 'choice-1', label: 'White card' }, { id: 'choice-2', label: 'Brown card' }] }] }] }),
                ...(input.transcript ? { transcript: { hasMore: false, nextBeforeSeq: null, messages: [
                    row(1, { type: 'tool-call', callId, name: 'AskUserQuestion', input: { questions: [{ question: prompt, header: 'Paper',
                        multiSelect: false, options: [{ label: 'White card', description: '' }, { label: 'Brown card', description: '' }] }] } }),
                    ...(answered ? [row(2, { type: 'tool-result', callId, output: {
                        content: 'User has answered your questions.', answers: { [prompt]: ['Brown card'] } } })] : []),
                ] } } : {}),
            };
        };
        const originalCall = boundary.call.getMockImplementation()!;
        boundary.call.mockImplementation(async (method, input) => {
            if (method !== RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND) return originalCall(method, input);
            answered = true;
            notifyExecutionRunActivity({ serverId, machineId: 'm1' }, { runId: 'run_1', transcriptChanged: true });
            return { ok: true };
        });
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        screen = await renderScreen(<AppPaneProvider>
            <SessionExecutionRunDetailsView sessionId={null} serverId={serverId} runId="run_1" presentation="panel" workspace={{ machineId: 'm1' }} />
        </AppPaneProvider>);
        await loaded();
        const transcript = () => screen.findByType(ChainTranscriptList);
        const inTranscript = (testID: string) => transcript().findAll(node => typeof node.type === 'string' && node.props.testID === testID);
        await vi.waitFor(() => expect(inTranscript('ask-user-question.asked-outside'), screen.getTextContent()).toHaveLength(1));
        if (computer === 'offline') {
            await act(async () => { await publishMachineInventoryForTest({ serverId, accountId: 'account-1' }, [
                createHydratedPlainMachineFixture({ id: 'm1', accountId: 'account-1', machine: { active: false, activeAt: Date.now(), presenceProtocolVersion: 1 } })]); });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('session.permissionUnreachable.detail'));
        }
        // The question stands in the conversation; its one form stands below it.
        expect(inTranscript('ask-user-question.asked-outside')).toHaveLength(1);
        expect(inTranscript('ask-user-question')).toHaveLength(0);
        expect(screen.findAll(node => typeof node.type === 'string' && node.props.testID === 'ask-user-question')).toHaveLength(1);
        expect(screen.getTextContent()).not.toContain('session.sharing.permissionApprovalsDisabledPublic');
        if (computer === 'offline') return;
        await screen.pressByTestIdAsync('ask-user-question.option:0:1');
        await screen.pressByTestIdAsync('ask-user-question.submit');
        await vi.waitFor(() => {
            expect(screen.findByTestId('user-action-prompt-card')).toBeNull();
            expect(inTranscript('ask-user-question.asked-outside')).toHaveLength(0);
        });
        expect(calls(RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND).at(-1)?.[1]).toMatchObject({ requestId, answers: { [prompt]: ['choice-2'] } });
        expect(screen.getTextContent()).toContain(prompt);
        expect(screen.getTextContent()).toContain('Brown card');
        expect(screen.getTextContent()).not.toContain('White card');
    });

    it('answers a detached permission through the Run Action and removes a question answered on another device', async () => {
        const permissionId = 'detached-permission';
        const questionId = 'detached-question';
        const removedQuestionId = 'removed-on-another-device';
        const pending = [permissionId, questionId, removedQuestionId];
        const readPending = () => {
            runState = liveRun({ intent: 'agent', turnInFlight: pending.length > 0, ...(pending.length ? {
                attention: pending.includes(permissionId)
                    ? { kind: 'permission_required', requestIds: [...pending], questionRequestIds: [questionId, removedQuestionId] }
                    : { kind: 'user_action_required', requestIds: [...pending] },
            } : {}) });
            return {
                ...wireResult(),
                ...(pending.includes(permissionId) ? { permissionOffers: [{
                    requestId: permissionId, tool: 'Bash', arguments: { command: 'printf runask' }, createdAt: 1,
                }] } : {}),
                questionOffers: [
                    ...(pending.includes(questionId) ? [{
                        requestId: questionId,
                        questions: [{ id: 'target', type: 'singleChoice', prompt: 'Where should the report go?', required: true,
                            allowCustom: false, choices: [{ id: 'inbox', label: 'Inbox' }, { id: 'drafts', label: 'Drafts' }] }],
                    }] : []),
                    ...(pending.includes(removedQuestionId) ? [{
                        requestId: removedQuestionId,
                        questions: [{ id: 'format', type: 'text', prompt: 'What format should the report use?', required: true }],
                    }] : []),
                ],
            };
        };
        getReply = async () => readPending();
        const originalCall = boundary.call.getMockImplementation()!;
        boundary.call.mockImplementation(async (method, input) => {
            if (method !== RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND) return originalCall(method, input);
            if (pending.includes(permissionId)) {
                if (calls(method).length === 1) return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Answer refused' };
            }
            const requestId = (input as { requestId: string }).requestId;
            pending.splice(pending.indexOf(requestId), 1);
            notifyExecutionRunActivity({ serverId, machineId: 'm1' }, { runId: 'run_1' });
            return { ok: true };
        });
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const mountDetachedPage = async () => {
            screen = await renderScreen(<AppPaneProvider>
                <SessionExecutionRunDetailsView sessionId={null} serverId={serverId} runId="run_1" presentation="panel"
                    workspace={{ machineId: 'm1' }} />
            </AppPaneProvider>);
        };
        await mountDetachedPage(); await loaded();
        expect(screen.findByTestId('permission-footer.allow')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Where should the report go?');
        await screen.pressByTestIdAsync('permission-footer.allow');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Answer refused'));
        await screen.pressByTestIdAsync('permission-footer.deny');
        await vi.waitFor(() => expect(boundary.requests.filter(request => request.method === RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND))
            .toEqual([true, false].map(approved => expect.objectContaining({ targetId: 'm1', payload: {
                runId: 'run_1', requestId: permissionId, approved,
            } }))));
        await vi.waitFor(() => expect(screen.findByTestId('permission-prompt-card')).toBeNull());
        await screen.unmount();
        await mountDetachedPage(); await loaded();
        expect(screen.getTextContent()).toContain('Where should the report go?');
        expect(screen.getTextContent()).toContain('What format should the report use?');
        pending.splice(pending.indexOf(removedQuestionId), 1);
        await act(async () => notifyExecutionRunActivity({ serverId, machineId: 'm1' }, { runId: 'run_1' }));
        await vi.waitFor(() => expect(screen.getTextContent()).not.toContain('What format should the report use?'));
        await screen.pressByTestIdAsync('ask-user-question.option:0:1');
        await screen.pressByTestIdAsync('ask-user-question.submit');
        await vi.waitFor(() => {
            expect(calls(RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND).at(-1)).toEqual([
                RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND,
                expect.objectContaining({ runId: 'run_1', requestId: questionId, answers: { target: ['drafts'] } }),
            ]);
            expect(screen.getTextContent()).not.toContain('Where should the report go?');
        });
    });

    it.each([
        { unavailable: 'Home', reason: 'settingsPlugins.targetSelection.unreachableThisHome' },
        { unavailable: 'computer', reason: 'errors.daemonUnavailableBody' },
    ])('explains why the detached permission cannot reach the $unavailable and lets the person retry', async ({ unavailable, reason }) => {
        const method = RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND;
        const requestId = 'outage-permission';
        runState = liveRun({ intent: 'agent', turnInFlight: true, attention: { kind: 'permission_required', requestIds: [requestId] } });
        getReply = async () => ({ ...wireResult(), ...(runState.attention ? { permissionOffers: [{
            requestId, tool: 'Bash', arguments: { command: 'printf runpage' }, createdAt: 1,
        }] } : {}) });
        const originalCall = boundary.call.getMockImplementation()!;
        let reachable = false;
        boundary.call.mockImplementation(async (rpcMethod, input) => {
            if (rpcMethod !== method) return originalCall(rpcMethod, input);
            if (!reachable && unavailable === 'computer') return {
                ok: false, errorCode: 'RPC_FORBIDDEN', error: 'Forbidden',
                failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'machine_unavailable', httpStatus: 403 },
            };
            runState = liveRun({ intent: 'agent', turnInFlight: true });
            notifyExecutionRunActivity({ serverId, machineId: 'm1' }, { runId: 'run_1' });
            return { ok: true };
        });
        await mount({ sessionId: null, workspace: { machineId: 'm1' } });
        await loaded();
        if (unavailable === 'Home') {
            const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
            const homeFetch = home.fetch;
            setRuntimeFetch(async (input, init) => {
                if (!reachable && new URL(String(input)).pathname === '/v1/auth/ping') {
                    throw new TypeError('Failed to fetch');
                }
                return homeFetch(input, init);
            });
            await act(async () => { storage.setState({ endpointStatus: 'offline' }); });
        }
        await screen.pressByTestIdAsync('permission-footer.allow');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(reason));
        expect(calls(method)).toHaveLength(unavailable === 'Home' ? 0 : 1);

        reachable = true;
        await screen.pressByTestIdAsync('permission-footer.allow');
        await vi.waitFor(() => expect(screen.findByTestId('permission-prompt-card')).toBeNull());
        expect(calls(method)).toHaveLength(unavailable === 'Home' ? 1 : 2);
    });

    it.each([
        { kind: 'permission', failure: 'lost reply' },
        { kind: 'question', failure: 'lost reply' },
        { kind: 'question', failure: 'unconfirmed provider submission' },
    ] as const)(
        'checks the detached $kind after $failure and only reads the Run', async ({ kind, failure }) => {
        const method = RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND;
        const requestId = `unconfirmed-${kind}`;
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const mountRun = async () => {
            screen = await renderScreen(<AppPaneProvider>
                <SessionExecutionRunDetailsView sessionId={null} serverId={serverId} runId="run_1" presentation="panel"
                    workspace={{ machineId: 'm1' }} />
            </AppPaneProvider>);
        };
        const prefix = kind === 'permission' ? 'permission-footer' : 'ask-user-question';
        const answer = `${prefix}.${kind === 'permission' ? 'allow' : 'submit'}`;
        const check = `${prefix}.check-again`;
        let unavailable = false;
        let pending = true;
        getReply = async () => {
            if (unavailable) return { ok: false, errorCode: 'execution_run_target_unavailable', error: 'Run unavailable' };
            runState = liveRun({ intent: 'agent', turnInFlight: true, ...(pending ? {
                attention: { kind: kind === 'permission' ? 'permission_required' : 'user_action_required', requestIds: [requestId] },
            } : {}) });
            return { ...wireResult(), ...(pending && kind === 'permission' ? { permissionOffers: [{
                requestId, tool: 'Bash', arguments: { command: 'printf runpage' }, createdAt: 1,
            }] } : {}), ...(pending && kind === 'question' ? { questionOffers: [{
                requestId, questions: [{ id: 'target', type: 'singleChoice', prompt: 'Where should the report go?', required: true,
                    allowCustom: false, choices: [{ id: 'inbox', label: 'Inbox' }, { id: 'drafts', label: 'Drafts' }] }],
            }] } : {}) };
        };
        const originalCall = boundary.call.getMockImplementation()!;
        const reply = createDeferred<void>();
        boundary.call.mockImplementation(async (rpcMethod, input) => {
            if (rpcMethod !== method) return originalCall(rpcMethod, input);
            await reply.promise;
            if (failure === 'unconfirmed provider submission') {
                return { ok: false, errorCode: 'STRUCTURED_QUESTION_SUBMISSION_UNCONFIRMED', error: 'Provider acknowledgment pending' };
            }
            throw new Error('socket has been disconnected');
        });

        await mountRun(); await loaded();
        const chooseAnswer = async () => {
            if (kind === 'question') await screen.pressByTestIdAsync('ask-user-question.option:0:1');
        };
        await chooseAnswer();
        await act(async () => { void screen.findByTestId(answer)?.props.onPress(); });
        await vi.waitFor(() => expect(calls(method)).toHaveLength(1));

        await act(async () => reply.resolve());
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('errors.permissionAnswerUnconfirmed'));
        await screen.unmount();
        await mountRun(); await loaded();
        expect(screen.getTextContent()).toContain('errors.permissionAnswerUnconfirmed');

        unavailable = true;
        await screen.pressByTestIdAsync(check);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('errors.permissionCheckAgainFailed'));
        expect(calls(method)).toHaveLength(1);

        unavailable = false;
        await screen.pressByTestIdAsync(check);
        if (failure === 'unconfirmed provider submission') {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('errors.permissionAnswerUnconfirmed'));
            expect(screen.findByTestId(answer)?.props.accessibilityState.disabled).toBe(true);
        } else {
            await vi.waitFor(() => expect(screen.findByTestId(check)).toBeNull());
        }
        expect(calls(method)).toHaveLength(1);

        if (failure === 'lost reply') {
            await chooseAnswer();
            await screen.pressByTestIdAsync(answer);
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('errors.permissionAnswerUnconfirmed'));
            expect(calls(method)).toHaveLength(2);
        }
        pending = false;
        await screen.pressByTestIdAsync(check);
        await vi.waitFor(() => expect(screen.findByTestId(answer)).toBeNull());
        expect(calls(method)).toHaveLength(failure === 'lost reply' ? 2 : 1);
    });

    it('does not resend a detached permission while its reply is pending or after the reply is lost', async () => {
        const method = RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND;
        const requestId = 'unconfirmed-permission';
        runState = liveRun({ intent: 'agent', turnInFlight: true, attention: { kind: 'permission_required', requestIds: [requestId] } });
        getReply = async () => ({ ...wireResult(), ...(runState.attention ? { permissionOffers: [{
            requestId, tool: 'Bash', arguments: { command: 'printf runpage' }, createdAt: 1,
        }] } : {}) });
        const originalCall = boundary.call.getMockImplementation()!;
        const reply = createDeferred<void>();
        boundary.call.mockImplementation(async (rpcMethod, input) => {
            if (rpcMethod !== method) return originalCall(rpcMethod, input);
            await reply.promise;
            throw new Error('socket has been disconnected');
        });
        await mount({ sessionId: null, workspace: { machineId: 'm1' } });
        await loaded();
        const allow = 'permission-footer.allow';
        await act(async () => { void screen.findByTestId(allow)?.props.onPress(); });
        await vi.waitFor(() => expect(calls(method)).toHaveLength(1));
        expect(screen.findByTestId(allow)?.props.disabled).toBe(true);
        expect(screen.getTextContent()).toContain('runs.send.sendingLabel');

        await act(async () => reply.resolve());
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('errors.permissionAnswerUnconfirmed'));
        expect(screen.getTextContent()).not.toContain('runs.send.sendingLabel');
        expect(screen.findByTestId(allow)?.props.disabled).toBe(true);
        expect(calls(method)).toHaveLength(1);

        runState = liveRun({ intent: 'agent', turnInFlight: true });
        await act(async () => notifyExecutionRunActivity({ serverId, machineId: 'm1' }, { runId: 'run_1' }));
        await vi.waitFor(() => expect(screen.findByTestId('permission-prompt-card')).toBeNull());
        expect(calls(method)).toHaveLength(1);
    });

    it('offers the detached Run Agent’s native permission choices and sends the selected choice unchanged', async () => {
        const requestId = 'native-permission';
        runState = liveRun({ intent: 'agent', turnInFlight: true, attention: {
            kind: 'permission_required', requestIds: [requestId],
            requests: [{ requestId, createdAt: 1, nativeChoices: {
                requirementId: 'native-offer', source: 'agent', choices: [
                    { id: 'approve-once', label: 'Allow once', decision: 'approved', scope: 'once', response: { approved: true } },
                    { id: 'skip-command', label: 'Skip command', decision: 'denied', scope: 'once', response: { approved: false } },
                ],
            } }],
        } });
        getReply = async () => ({ ...wireResult(), permissionOffers: [{
            requestId, tool: 'Bash', arguments: { command: 'printf runask' }, createdAt: 1,
        }] });
        const originalCall = boundary.call.getMockImplementation()!;
        boundary.call.mockImplementation(async (method, input) => method === RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND
            ? { ok: true } : originalCall(method, input));
        await mount({ sessionId: null, workspace: { machineId: 'm1' } }); await loaded();
        expect(screen.getTextContent()).toContain('Skip command');
        await screen.pressByTestIdAsync('permission-footer.choice.skip-command');
        await vi.waitFor(() => expect(calls(RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND)).toEqual([
            [RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND, expect.objectContaining({
                runId: 'run_1', requestId, nativeChoice: { requirementId: 'native-offer', choiceId: 'skip-command' },
            })],
        ]));
    });

    it('shows a guest who may not approve the question without a decision', async () => {
        runState = liveRun({ intent: 'delegate', turnInFlight: true });
        shareWithGuest('m1');
        await mount(); await loaded();
        await publishRequests();
        await vi.waitFor(() => expect(screen.findAllByType(PermissionPromptCard)).toHaveLength(1));
        expect(screen.findByType(PermissionPromptCard).props).toMatchObject({ canApprovePermissions: false, disabledReason: 'notGranted' });
        expect(screen.findByTestId('permission-footer.allow')).toBeNull();
    });

    function queuedRunRow(localId: string, text: string, kind: 'enqueue' | 'steer_now'): (typeof pendingRows)[number] {
        return { localId, recipient: { kind: 'execution_run', runId: 'run_1' }, messageRole: 'user', requestedAction: { v: 1, kind },
            content: SessionStoredMessageContentSchema.parse({ t: 'plain', v: {
                role: 'user', content: { type: 'text', text }, meta: {},
            } }), status: 'queued', position: 0, createdAt: 1, updatedAt: 1 };
    }

    function tellRunQueueChanged() {
        const accountSocket = boundary.accountSockets.find(socket => socket.serverUrl === home.homes.home!.serverUrl && socket.isConnected())!;
        accountSocket.trigger('update', { id: `pending-${++pendingVersion}`, seq: pendingVersion, createdAt: pendingVersion,
            body: { t: 'pending-changed', sid: 's1', pendingCount: 0, pendingBlockedCount: 0, pendingVersion,
                recipient: { kind: 'execution_run', runId: 'run_1' } } });
    }

    it('keeps a queued message in view from Send until the Run takes it', async () => {
        runState = liveRun({ intent: 'delegate', runClass: 'bounded', retentionPolicy: 'ephemeral', turnInFlight: true });
        getStorage().getState().applySessions([{ ...getStorage().getState().sessions.s1!, pendingVersion: 1, pendingCount: 0 }]);
        getStorage().setState(state => ({ settings: { ...state.settings, sessionMessageSendMode: 'server_pending' } }));
        const admission = createDeferred<void>();
        messageAcceptance = admission.promise;
        await mount(); await loaded();
        await vi.waitFor(() => expect(composer().some(node => node.props.canSendMessages === true)).toBe(true));
        await selectRunDelivery('enqueue');
        await act(async () => screen.findByType(AgentInput).props.onSend({ inputTextOverride: 'Then update the index' }));
        await vi.waitFor(() => expect(sentMessages).toHaveLength(1));
        const { localId } = sentMessages[0] as { localId: string };
        const waiting = () => getStorage().getState().sessionPending.s1?.messages ?? [];
        const seen: string[][] = [];
        const stop = getStorage().subscribe(() => { seen.push(waiting().map(message => message.text)); });

        // Home queues it and says so; its list is still on the way when the Send itself is answered.
        const read = { asked: createDeferred<void>(), answer: createDeferred<void>() };
        delayedPendingRead = read;
        pendingRows.push(queuedRunRow(localId, 'Then update the index', 'enqueue'));
        await act(async () => { tellRunQueueChanged(); await read.asked.promise; });
        await act(async () => { admission.resolve(); });
        await act(async () => { read.answer.resolve(); });
        await vi.waitFor(() => expect(waiting()).toEqual([expect.objectContaining({ source: 'server_pending', localId })]));
        stop();
        expect(seen.every(texts => texts.length === 1 && texts[0] === 'Then update the index')).toBe(true);

        pendingRows.length = 0;
        await act(async () => { tellRunQueueChanged(); });
        await vi.waitFor(() => expect(waiting()).toEqual([]));
    });

    it.each(['accepted', 'refused', 'lost reply'] as const)('queues two new messages for a kept Run in order while the first Send reply is in flight (%s)', async firstOutcome => {
        recyclerBoundary.measured = true;
        const { createLightSqliteHarness } = await import('../../../../../../server/sources/testkit/lightSqliteHarness');
        const { db } = await import('../../../../../../server/sources/storage/db');
        const { getOrCreateServerIdentityId } = await import('../../../../../../server/sources/app/serverIdentity/serverIdentity');
        const { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } = await import('@happier-dev/protocol');
        const { decodeBase64 } = await import('privacy-kit');
        const { enqueuePendingMessageByAuthenticatedMachine } = await import('../../../../../../server/sources/app/session/pending/pendingMessageService');
        const { SessionSendUserTextInputSchema } = await import('@happier-dev/protocol/actions/specs/session/messages');
        const database = await createLightSqliteHarness({ tempDirPrefix: 'happier-run-double-send-',
            initAuth: true, env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
        const firstReply = createDeferred<void>();
        onTestFinished(async () => { firstReply.resolve(); await database.close(); });

        await db.account.create({ data: { id: 'account-1', encryptionMode: 'plain' } });
        await db.session.create({ data: { id: 's1', accountId: 'account-1', tag: 'double-send',
            encryptionMode: 'plain', active: true, metadata: '{}',
            runtimeMachineTarget: { homeId: await getOrCreateServerIdentityId(), accountId: 'account-1', sessionId: 's1',
                machineId: 'm1', installationId: 'install-1' } } });
        await db.machine.create({ data: { id: 'm1', accountId: 'account-1', installationId: 'install-1',
            metadata: encodePlainMachineStoredContent({}), dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
            operationProtocolCapabilitiesRevision: 1 } });
        await db.accessKey.create({ data: { accountId: 'account-1', sessionId: 's1', machineId: 'm1', data: 'test-access' } });

        const receipts: Awaited<ReturnType<typeof enqueuePendingMessageByAuthenticatedMachine>>[] = [];
        admitSentMessage = async (input) => {
            const { sessionId, localId, message, messageMeta, recipient, requestedAction } = SessionSendUserTextInputSchema.parse(input);
            if (typeof sessionId !== 'string' || !localId || !message || recipient?.kind !== 'execution_run' || !requestedAction) {
                throw new Error('Expected an exact Run input from the App');
            }
            const isFirst = message === 'Check the links';
            if (isFirst && firstOutcome !== 'accepted') {
                await firstReply.promise;
                loseNextSessionSendReply = firstOutcome === 'lost reply';
                return { status: 'rejected', code: 'session_input_target_unavailable' };
            }
            const result = await enqueuePendingMessageByAuthenticatedMachine({
                accountId: 'account-1', sourceMachineId: 'm1', targetMachineId: 'm1', sessionId,
                targetExecutionRunId: recipient.runId, localId, requestedAction,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: message }, meta: messageMeta ?? {} } },
            });
            receipts.push(result);
            if (isFirst) await firstReply.promise;
            return result;
        };

        runState = liveRun({ intent: 'agent', turnInFlight: true });
        await mount(); await loaded();
        const typeAndSend = async (text: string) => {
            const input = screen.findAllByTestId('session-composer-input').find(node => typeof node.props.onChangeText === 'function')!;
            await act(async () => input.props.onChangeText(text));
            // The test renderer has no native editor to flush on Send.
            await act(async () => screen.findByType(AgentInput).props.onSend({ inputTextOverride: text }));
        };
        await selectRunDelivery('steer_now');
        await typeAndSend('Check the links');
        expect(readComposerText(screen.findByType(AgentInput))).toBe('');
        await vi.waitFor(() => expect(sentMessages).toHaveLength(1));
        const firstId = (sentMessages[0] as { localId: string }).localId;
        if (firstOutcome === 'accepted') {
            await vi.waitFor(() => expect(receipts).toEqual([{ status: 'accepted', localId: firstId }]));
        }

        runState = liveRun({ intent: 'agent', turnInFlight: false });
        await act(async () => notifyExecutionRunActivity({ sessionId: 's1', serverId }, { runId: 'run_1' }));
        await vi.waitFor(() => expect(info().run.turnInFlight).toBe(false));
        await selectRunDelivery('enqueue');
        await typeAndSend('Update the index');
        expect(readComposerText(screen.findByType(AgentInput))).toBe('');
        const pending = screen.findAllByType(PendingMessagesTranscriptBlock).flatMap(
            node => node.props.pendingMessages as React.ComponentProps<typeof PendingMessagesTranscriptBlock>['pendingMessages'],
        );
        const second = pending.find(message => message.text === 'Update the index')!;
        expect(second).toMatchObject({ localId: expect.any(String), source: 'local_outbound', deliveryStatus: 'queued' });
        expect(screen.findByTestId(`pendingMessages.row:${second.id}`)).not.toBeNull();
        await flushHookEffects({ cycles: 8, turns: 4 });
        expect(sentMessages).toHaveLength(1);

        await act(async () => firstReply.resolve());
        const firstMessage = { localId: firstId, message: 'Check the links', requestedAction: { v: 1, kind: 'steer_now' } };
        const secondMessage = { localId: second.localId, message: 'Update the index', requestedAction: { v: 1, kind: 'enqueue' } };
        await vi.waitFor(() => expect(sentMessages).toEqual([
            expect.objectContaining(firstMessage), expect.objectContaining(secondMessage),
        ]));
        expect(second.localId).not.toBe(firstId);
        const acceptedMessages = firstOutcome === 'accepted' ? [firstMessage, secondMessage] : [secondMessage];
        await vi.waitFor(() => expect(receipts).toEqual(
            acceptedMessages.map(({ localId }) => ({ status: 'accepted', localId })),
        ));
        const rows = await db.sessionPendingMessage.findMany({ where: { sessionId: 's1' }, orderBy: { position: 'asc' } });
        expect(rows).toEqual(acceptedMessages.map(({ localId, requestedAction, message }) => expect.objectContaining({
            localId, targetExecutionRunId: 'run_1', requestedAction,
            content: { t: 'plain', v: expect.objectContaining({ content: { type: 'text', text: message } }) },
        })));
        await vi.waitFor(() => expect(readComposerText(screen.findByType(AgentInput)))
            .toBe(firstOutcome === 'accepted' ? '' : 'Check the links'));
        if (firstOutcome === 'accepted') expect(Modal.alert).not.toHaveBeenCalled();
    });

    it.each([
        { failure: 'the input schema reply is lost', expected: 'errors.tryAgain' },
        { failure: 'the Run is missing', expected: 'session.pendingMessages.admissionRejected.targetUnavailable' },
    ] as const)('restores an attached Run draft and reports why when $failure', async ({ failure, expected }) => {
        runState = liveRun({ intent: 'agent', turnInFlight: true });
        const lostSchemaReply = failure === 'the input schema reply is lost';
        loseNextSessionInputSchemaReply = lostSchemaReply;
        if (!lostSchemaReply) {
            admitSentMessage = async () => ({
                status: 'rejected', code: 'session_input_target_unavailable',
                failureCause: { phase: 'session.message.pending_delivery', errorClass: 'Error',
                    errorCode: 'execution_run_not_found', httpStatus: null },
            });
        }
        await mount(); await loaded();
        const draft = 'Explain the next line';
        const input = screen.findAllByTestId('session-composer-input').find(node => typeof node.props.onChangeText === 'function')!;
        await act(async () => input.props.onChangeText(draft));
        await selectRunDelivery('steer_now');
        await act(async () => screen.findByType(AgentInput).props.onSend({ inputTextOverride: draft }));
        await vi.waitFor(() => expect(Modal.alert).toHaveBeenLastCalledWith('common.error', expected));
        expect(readComposerText(screen.findByType(AgentInput))).toBe(draft);
        const addressedMessage = expect.objectContaining({ message: draft, recipient: { kind: 'execution_run', runId: 'run_1' } });
        expect(sentMessages).toEqual(lostSchemaReply ? [] : [addressedMessage]);

        if (lostSchemaReply) {
            await act(async () => screen.findByType(AgentInput).props.onSend({ inputTextOverride: draft }));
            await vi.waitFor(() => expect(sentMessages).toEqual([addressedMessage]));
            expect(readComposerText(screen.findByType(AgentInput))).toBe('');
        }
    });

    it('keeps a "Steer now" message in view when the Run cannot take it', async () => {
        runState = liveRun({ intent: 'delegate', runClass: 'bounded', retentionPolicy: 'ephemeral', turnInFlight: true });
        getStorage().getState().applySessions([{ ...getStorage().getState().sessions.s1!, pendingVersion: 1, pendingCount: 0 }]);
        getStorage().setState(state => ({ settings: { ...state.settings, sessionMessageSendMode: 'server_pending' } }));
        await mount(); await loaded();
        await vi.waitFor(() => expect(composer().some(node => node.props.canSendMessages === true)).toBe(true));
        await selectRunDelivery('steer_now');
        await act(async () => screen.findByType(AgentInput).props.onSend({ inputTextOverride: 'Also check the links' }));
        await vi.waitFor(() => expect(sentMessages).toHaveLength(1));
        const recipient = { kind: 'execution_run' as const, runId: 'run_1' };
        expect(sentMessages[0]).toMatchObject({ message: 'Also check the links', recipient, requestedAction: { v: 1, kind: 'steer_now' } });
        const { localId } = sentMessages[0] as { localId: string };

        // Home hands it to the Run at once and the Run can't take it: each step is told before the App has read the one before.
        const row = queuedRunRow(localId, 'Also check the links', 'steer_now');
        const tellChanged = tellRunQueueChanged;
        const read = { asked: createDeferred<void>(), answer: createDeferred<void>() };
        delayedPendingRead = read;
        pendingRows.push(row);
        await act(async () => { tellChanged(); await read.asked.promise; });
        pendingRows.splice(0, 1, { ...row, deliveryStatus: { status: 'blocked', reason: 'steering_unavailable' } });
        await act(async () => { tellChanged(); tellChanged(); read.answer.resolve(); });
        await vi.waitFor(() => expect(screen.findByType(ChainTranscriptList).props.pendingMessages).toEqual([
            expect.objectContaining({ text: 'Also check the links', pendingDeliveryStatus: 'blocked' })]));

        await act(async () => screen.findByType(AgentInput).props.onSend({ inputTextOverride: 'Then update the index' }));
        await vi.waitFor(() => expect(sentMessages).toHaveLength(2));
        // "Steer now" counted for the first message; this one follows the Account's setting, by default "Add to turn".
        expect(sentMessages[1]).toMatchObject({ message: 'Then update the index', recipient, requestedAction: { v: 1, kind: 'steer_if_active' } });
    });

    it.each(['reachable', 'unavailable', 'no longer holding it', 'unavailable with another Run’s input'] as const)(
        'reads only the addressed Run’s retained turns on a cold open with the computer %s', async reachability => {
            recyclerBoundary.measured = true;
            runState = liveRun({ intent: 'agent', ioMode: 'request_response', turnInFlight: false });
            if (reachability !== 'reachable') {
                getReply = async () => ({ ok: false, error: 'Computer unavailable',
                    errorCode: reachability === 'no longer holding it' ? 'execution_run_not_found' : 'target_unavailable' });
            }
            const before = getStorage().getState().sessionMessages.s1!;
            const mainMessagesVersion = before.messagesVersion;
            const reducerVersion = before.reducerVersion;
            sidechainHistory = SessionMessagesPageV1Schema.parse({
                messages: [
                    { role: 'user', text: 'Reply exactly QAC68_INITIAL_OK.' },
                    { role: 'agent', text: 'QAC68_INITIAL_OK' },
                    { role: 'user', text: 'Reply exactly QAC68_CONTINUE_OK.' },
                    { role: 'agent', text: 'QAC68_CONTINUE_OK' },
                ].map(({ role, text }, index) => ({
                    id: `cold-row-${index}`, seq: index + 6, createdAt: index + 6,
                    ...(index === 0 ? { localId: reachability === 'unavailable'
                        ? 'application-generated-initial-input' : 'execution-run-initial:run_1' } : {}),
                    sidechainId: runState.sidechainId, messageRole: role,
                    content: { t: 'plain', v: {
                        role,
                        content: role === 'user' ? { type: 'text', text } : {
                            type: 'acp', agentId: 'codex', data: { type: 'message', message: text, sidechainId: runState.sidechainId },
                        },
                        isSidechain: true, sidechainId: runState.sidechainId,
                        ...(index === 0 ? { meta: withParticipantRecipientV1({}, {
                            kind: 'execution_run', runId: reachability === 'unavailable with another Run’s input' ? 'run_other' : 'run_1',
                        }) } : {}),
                    } },
                })), hasMore: false, nextBeforeSeq: null,
            });
            await mount({ serverId });
            if (reachability === 'reachable') {
                await loaded();
            } else {
                await vi.waitFor(() => expect(httpReads.some(request =>
                    request.url.searchParams.get('targetExecutionRunId') === 'run_1')).toBe(true));
            }
            if (reachability === 'unavailable with another Run’s input') {
                await vi.waitFor(() => expect(screen.findByTestId('session-run-details-load-error')).toBeTruthy());
                expect(httpReads.some(request => request.url.searchParams.get('scope') === 'sidechain')).toBe(false);
                return;
            }
            await vi.waitFor(() => expect(httpReads.filter(request => request.url.searchParams.get('scope') === 'sidechain'
                && request.url.searchParams.get('sidechainId') === runState.sidechainId)).toHaveLength(1));
            await vi.waitFor(() => expect(getStorage().getState().sessionMessages.s1?.reducerState?.sidechains.get(runState.sidechainId)
                ?.map(row => row.text)).toEqual([
                'Reply exactly QAC68_INITIAL_OK.', 'QAC68_INITIAL_OK', 'Reply exactly QAC68_CONTINUE_OK.', 'QAC68_CONTINUE_OK',
            ]));
            expect(getStorage().getState().sessionMessages.s1?.messagesVersion).toBe(mainMessagesVersion);
            expect(getStorage().getState().sessionMessages.s1?.reducerVersion).toBeGreaterThan(reducerVersion ?? 0);
            await vi.waitFor(() => expect(screen.findByType(ChainTranscriptList).props.messages).toEqual([
                expect.objectContaining({ kind: 'user-text', text: 'Reply exactly QAC68_INITIAL_OK.' }),
                expect.objectContaining({ kind: 'agent-text', text: 'QAC68_INITIAL_OK' }),
                expect.objectContaining({ kind: 'user-text', text: 'Reply exactly QAC68_CONTINUE_OK.' }),
                expect.objectContaining({ kind: 'agent-text', text: 'QAC68_CONTINUE_OK' }),
            ]));
            expect(screen.getTextContent()).toContain('QAC68_INITIAL_OK');
            expect(screen.getTextContent()).toContain('QAC68_CONTINUE_OK');
            expect(screen.findByTestId('session-run-details-pre-marker-state')).toBeNull();
            if (reachability !== 'reachable') {
                // The conversation stands; only the computer is missing, or has let the Run go.
                expect(screen.findByTestId('session-run-details-load-error')).toBeNull();
                const notice = reachability === 'unavailable' ? 'session-run-details-offline' : 'session-run-details-gone';
                expect(screen.findByTestId(notice)).not.toBeNull();
                expect(screen.findByTestId(`${notice}-action`)).not.toBeNull();
                expect(composer()).toHaveLength(0);
                expect(screen.findAllByType(SessionExecutionRunInfoCard)).toHaveLength(0);
            }
            expect(httpReads.filter(request => request.url.searchParams.get('scope') === 'sidechain'
                && request.url.searchParams.get('sidechainId') === runState.sidechainId)).toHaveLength(1);
        },
    );

    it('refreshes the live Run transcript when the Home saved rows after the opening read', async () => {
        recyclerBoundary.measured = true;
        runState = liveRun({ intent: 'delegate', ioMode: 'streaming', turnInFlight: true });
        const details = React.createRef<React.ElementRef<typeof SessionExecutionRunDetailsView>>();
        await mount({ ref: details, presentation: 'screen' });
        await loaded();
        const sidechainReads = () => httpReads.filter(request =>
            request.url.searchParams.get('scope') === 'sidechain'
                && request.url.searchParams.get('sidechainId') === runState.sidechainId);
        await vi.waitFor(() => expect(sidechainReads()).toHaveLength(1));
        expect(screen.findByTestId('session-run-details-pre-marker-state')).not.toBeNull();

        // Home has persisted a Claude text, Read and tool result. The open App
        // has seen no newer transcript delivery when the person presses Refresh.
        const sidechainId = runState.sidechainId;
        sidechainHistory = SessionMessagesPageV1Schema.parse({
            messages: [
                { type: 'message', message: 'Reading the draft now.' },
                { type: 'tool-call', callId: 'toolu_live_read', name: 'Read', input: { file_path: '/repo/draft.txt' } },
                { type: 'tool-result', callId: 'toolu_live_read', output: 'The prepared draft.', isError: false },
            ].map((data, index) => ({
                id: `read-row-${index}`, seq: index + 6, createdAt: index + 6,
                sidechainId, messageRole: 'agent',
                content: { t: 'plain', v: {
                    role: 'agent', isSidechain: true, sidechainId,
                    content: { type: 'acp', agentId: 'claude', data: { ...data, sidechainId } },
                } },
            })),
            hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
        });

        await act(async () => { await details.current!.reload(); });
        expect(sidechainReads()).toHaveLength(2);
        expect(sidechainReads()[1]?.url.searchParams.has('afterSeq')).toBe(true);
        expect(info().run).toMatchObject({ status: 'running', turnInFlight: true });
        expect(screen.findByType(ChainTranscriptList).props.messages).toEqual([
            expect.objectContaining({ kind: 'agent-text', text: 'Reading the draft now.' }),
            expect.objectContaining({ kind: 'tool-call', tool: expect.objectContaining({ name: 'Read',
                state: 'completed', result: 'The prepared draft.' }) }),
        ]);
        expect(screen.findByTestId('session-run-details-pre-marker-state')).toBeNull();
    });

    it('renders committed direct-start sidechain rows and the exact Run pending queue with one mounted composer', async () => {
        runState = liveRun();
        const child: NormalizedMessage = { id: 'sc-agent', localId: null, createdAt: 2, seq: 2, role: 'agent',
            isSidechain: true, sidechainId: 'toolu_1', content: [{ type: 'text', text: 'Working on it', uuid: 'sc-text', parentUUID: null }] };
        getStorage().getState().applyMessages('s1', [child]);
        getStorage().getState().applyMessagesLoaded('s1');
        const pending = createPendingMessageFixture({ id: 'queued-1', localId: 'queued-1',
            recipient: { kind: 'execution_run', runId: 'run_1' }, text: 'Continue this run' });
        pendingRows.push({ localId: pending.localId!, recipient: { kind: 'execution_run', runId: 'run_1' },
            messageRole: 'user', content: SessionStoredMessageContentSchema.parse({ t: 'plain', v: {
                role: 'user', content: { type: 'text', text: pending.text }, meta: {},
            } }), status: 'queued', position: 0, createdAt: 1, updatedAt: 1 });
        getStorage().getState().applyPendingSnapshot('s1', { messages: [pending], discarded: [] });
        await mount(); await loaded();
        await vi.waitFor(() => expect(screen.findByType(ChainTranscriptList).props.pendingMessages).toEqual(
            expect.arrayContaining([expect.objectContaining({ localId: 'queued-1', text: 'Continue this run' })]),
        ));
        const list = screen.findByType(ChainTranscriptList);
        expect(list.props).toMatchObject({ sessionId: 's1', serverId, pendingRecipient: { kind: 'execution_run', runId: 'run_1' } });
        expect(list.props.messages).toEqual(expect.arrayContaining([expect.objectContaining({ text: 'Working on it' })]));
        expect(composer()).toHaveLength(1);
        const input = composer()[0];
        await screen.update(<SessionExecutionRunDetailsView sessionId="s1" serverId={serverId} runId="run_1" presentation="panel" />);
        expect(composer()).toHaveLength(1); expect(composer()[0]).toBe(input);
    });
    it.each([
        ['unproven long-lived', { runClass: 'long_lived', retentionPolicy: 'resumable' }],
        ['bounded in-flight', { turnInFlight: true }],
        ['finished', { status: 'succeeded', turnInFlight: false }],
    ] satisfies ReadonlyArray<readonly [string, Partial<ExecutionRunPublicState>]>)
    ('keeps %s history read-only without a daemon-proven live retained interaction', async (_name, patch) => {
        runState = createRun(patch); publishMarker();
        await mount(); await loaded();
        expect(composer()).toHaveLength(0);
        expect(screen.findByTestId('session-run-details-send-input')).toBeNull();
    });
    it('does not expose input from an ambient same-ID Session in another Home', async () => {
        runState = liveRun();
        httpSessionAvailable = false;
        getStorage().setState(state => ({ sessions: { s1: { ...state.sessions.s1!, serverId: 'another-home' } } }));
        await mount();
        await vi.waitFor(() => expect(screen.findByTestId('session-run-details-load-error')).not.toBeNull());
        expect(composer()).toHaveLength(0);
        expect(screen.findByTestId('session-run-details-send-input')).toBeNull();
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET)).toEqual([]);
    });
    it('keeps a body-only host from mounting a second composer or a redundant info card', async () => {
        runState = liveRun(); publishMarker();
        await mount({ showSendComposer: false, showInfoCard: false });
        await vi.waitFor(() => expect(screen.findAllByType(SessionMessageDetailsView)).toHaveLength(1));
        expect(composer()).toHaveLength(0); expect(screen.findAllByType(SessionExecutionRunInfoCard)).toHaveLength(0);
    });
    it('does not refetch the selected Run on parent text deltas or unrelated committed messages', async () => {
        runState = liveRun(); publishMarker();
        const publishParentText = (text: string, updatedAtMs: number) => getStorage().getState().applyMessages('s1', [{
            id: 'parent-stream', localId: 'parent-stream', createdAt: 3, seq: 3, role: 'agent', isSidechain: false,
            content: [{ type: 'text', text, uuid: 'parent-text', parentUUID: null }],
            meta: { happierStreamSegmentV1: { v: 1, segmentKind: 'assistant', segmentLocalId: 'parent-stream',
                segmentState: 'streaming', startedAtMs: 3, updatedAtMs } },
        }]);
        publishParentText('Checking', 3);
        await mount(); await loaded();
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET)).toHaveLength(1);
        const deltas = ['Checking the', 'Checking the patch', 'Checking the patch now'];
        for (const [index, text] of deltas.entries()) {
            await act(async () => { publishParentText(text, 4 + index); });
            expect(Object.values(getStorage().getState().sessionMessages.s1?.messagesById ?? {})).toContainEqual(
                expect.objectContaining({ kind: 'agent-text', text }),
            );
        }
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET)).toHaveLength(1);
        expect(info().run).toEqual(runState);
        await act(async () => {
            getStorage().getState().applyMessages('s1', [{
                id: 'parent-unrelated', localId: null, createdAt: 4, seq: 4,
                role: 'user', isSidechain: false, content: { type: 'text', text: 'Parent prompt' },
            }]);
        });
        const reads = calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET).length - 1;
        expect(reads).toBe(0);
        expect(info().run).toEqual(runState);
    });

    it('shows a committed Run marker without refetching already loaded Run Details', async () => {
        runState = liveRun();
        await mount(); await loaded();
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET)).toHaveLength(1);

        await act(async () => publishMarker());
        await vi.waitFor(() => expect(screen.findAllByType(SessionMessageDetailsView)).toHaveLength(1));
        expect(info().run).toEqual(runState);
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET)).toHaveLength(1);
    });

    it('opens detached Run Details without Session Run inventory or clock demand', async ({ onTestFinished }) => {
        const { sessionListRuntimeClock } = await import('@/hooks/session/sessionListRuntimeClock');
        const subscribe = vi.spyOn(sessionListRuntimeClock, 'subscribe');
        onTestFinished(() => { subscribe.mockRestore(); });
        runState = liveRun();
        await mount({ sessionId: null, workspace: { machineId: 'm1' } });
        await loaded();
        expect(info().run).toEqual(runState);
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_LIST)).toHaveLength(0);
        expect(subscribe).toHaveBeenCalledTimes(0);
    });

    it('defers hidden Run reads and catches up only when a retained Run needs it', async () => {
        runState = liveRun();
        const view = (presented: boolean) => <PluginSurfaceFocusEligibilityProvider active={false} presentationActive={presented}>
            <SessionExecutionRunDetailsView sessionId="s1" serverId={serverId} runId="run_1" presentation="panel" />
        </PluginSurfaceFocusEligibilityProvider>;
        const reads = () => calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET).length;
        screen = await renderScreen(view(false));
        const initiallyHidden = reads();

        await screen.update(view(true));
        await loaded();
        const onFirstView = reads() - initiallyHidden;
        expect(info().run).toEqual(runState);

        await screen.update(view(false));
        runState = liveRun({ turnInFlight: true });
        await act(async () => notifyExecutionRunActivityFromUpdate(serverId, {
            type: 'execution-run-updated', sessionId: 's1', run: runState,
        }));
        await screen.update(view(true));
        expect(info().run).toEqual(runState);
        const afterCompletePush = reads() - initiallyHidden - onFirstView;

        await screen.update(view(false));
        const beforeHints = reads();
        await act(async () => notifyExecutionRunActivity({ sessionId: 's1', serverId }, { runId: 'run_1' }));
        runState = liveRun({ status: 'succeeded' });
        latestToolResult = { completed: true };
        await act(async () => notifyExecutionRunActivityFromUpdate(serverId, {
            type: 'execution-run-updated', sessionId: 's1', run: runState,
        }));
        const afterHints = reads();

        await screen.update(view(true));
        await vi.waitFor(() => expect(info().run.status).toBe('succeeded'));
        await screen.pressByTestIdAsync('session-run-details-latest-tool-result-raw-toggle');
        expect(screen.findByTestId('session-run-details-latest-tool-result-raw')?.props.children)
            .toBe(JSON.stringify(latestToolResult, null, 2));
        expect({ initiallyHidden, onFirstView, afterCompletePush, whileHidden: afterHints - beforeHints, onReturn: reads() - afterHints })
            .toEqual({ initiallyHidden: 0, onFirstView: 1, afterCompletePush: 0, whileHidden: 0, onReturn: 1 });
    });

    it('updates already-open details when the roster first discovers a kept Run lost its host', async () => {
        runState = liveRun();
        const address = { serverId, sessionId: 's1' };
        const release = subscribeSessionRunningExecutionRunRoster(address, () => {});
        try {
            await mount();
            await loaded();
            await vi.waitFor(() => expect(readRunningExecutionRunRosterSnapshot(address).runs).toEqual([runState]));
            expect(info().run.status).toBe('running');
            const detailReads = calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET).length;
            const rosterReads = calls(SESSION_RPC_METHODS.EXECUTION_RUN_LIST).length;

            runState = liveRun({ status: 'failed', finishedAtMs: 456, interaction: undefined,
                lifecycle: { v: 1, state: 'recoverable' },
                error: { code: 'execution_run_host_lost', message: 'host lost' },
            });
            await act(async () => refreshRunningExecutionRunRoster(address));
            await vi.waitFor(() => expect(readRunningExecutionRunRosterSnapshot(address).finishedRuns)
                .toMatchObject([{ runId: 'run_1', status: 'failed' }]));
            await vi.waitFor(() => expect(info().run).toMatchObject({
                status: 'failed', error: { code: 'execution_run_host_lost' },
            }));

            await act(async () => refreshRunningExecutionRunRoster(address));
            expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_LIST)).toHaveLength(rosterReads + 2);
            expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET)).toHaveLength(detailReads + 1);
        } finally {
            release();
        }
    });

    it('shows the message box on a page opened right after the start, once the task takes messages', async () => {
        const { interaction, ...justStarted } = liveRun({ intent: 'delegate', runClass: 'bounded', retentionPolicy: 'ephemeral', turnInFlight: true });
        runState = justStarted;
        await mount(); await loaded();
        expect(composer()).toHaveLength(0);
        const reads = calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET).length;
        await act(async () => notifyExecutionRunActivityFromUpdate(serverId, {
            type: 'execution-run-updated', sessionId: 's1', run: { ...justStarted, interaction },
        }));
        await vi.waitFor(() => expect(composer()).toHaveLength(1));
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET)).toHaveLength(reads);
    });

    it('reuses an attached Run fallback on clean reveal and reloads for a changed transcript marker', async () => {
        runState = liveRun();
        publishMarker(null);
        getReply = async () => ({ ok: false, error: 'Run not found', errorCode: 'execution_run_not_found' });
        expect(getStorage().getState().sessions.s1?.active).toBe(true);
        const view = (presented: boolean) => <PluginSurfaceFocusEligibilityProvider active={false} presentationActive={presented}>
            <SessionExecutionRunDetailsView sessionId="s1" serverId={serverId} runId="run_1" presentation="panel" />
        </PluginSurfaceFocusEligibilityProvider>;
        const reads = () => ({
            run: calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET).length,
            daemon: calls(RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST).length,
        });
        screen = await renderScreen(view(true));
        await loaded();
        expect(info().run.status).toBe('running');
        const initial = reads();
        expect(initial.run).toBeGreaterThan(0);

        await screen.update(view(false));
        await screen.update(view(true));
        await loaded();
        expect(reads()).toEqual(initial);

        await act(async () => publishMarker('failed'));
        await vi.waitFor(() => expect(reads().run).toBeGreaterThan(initial.run));
        await vi.waitFor(() => expect(info().run.status).toBe('failed'));
    });

    it('applies only exact Run activity and preserves the loaded composer through live refresh and completion', async () => {
        runState = liveRun();
        const original = boundary.call.getMockImplementation()!;
        boundary.call.mockImplementation(async (method, input) => method === RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST
            ? daemonRunListReply()
            : original(method, input));
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET)).toHaveLength(0);
        await mount(); await loaded();
        const mountedComposer = composer()[0]!;
        const before = calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET).length;
        expect(before).toBe(1);
        for (let index = 0; index < 1_000; index += 1) {
            await act(async () => {
                if (index % 2 === 0) notifyExecutionRunActivity({ sessionId: `other-session-${index}`, serverId }, { runId: 'run_1' });
                else notifyExecutionRunActivity({ sessionId: 's1', serverId }, { runId: `other-run-${index}` });
            });
        }
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET)).toHaveLength(before);
        for (let index = 0; index < 100; index += 1) {
            runState = liveRun({ inputTurns: { occurrenceId: 'occurrence-1', current: {
                turnId: `turn-${index}`, inputIds: [`input-${index}`], state: 'active',
            } } });
            await act(async () => notifyExecutionRunActivityFromUpdate(serverId, {
                type: 'execution-run-updated', sessionId: 's1', run: runState,
            }));
            expect(info().run).toEqual(runState);
            expect(composer()[0]).toBe(mountedComposer);
        }
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET)).toHaveLength(before);
        runState = liveRun({ status: 'succeeded' });
        latestToolResult = { completed: true };
        await act(async () => notifyExecutionRunActivityFromUpdate(serverId, {
            type: 'execution-run-updated', sessionId: 's1', run: runState,
        }));
        await vi.waitFor(() => expect(info().run.status).toBe('succeeded'));
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET)).toHaveLength(before + 1);
        await screen.pressByTestIdAsync('session-run-details-latest-tool-result-raw-toggle');
        expect(screen.findByTestId('session-run-details-latest-tool-result-raw')?.props.children).toBe(JSON.stringify(latestToolResult, null, 2));
        await refresh();
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET)).toHaveLength(before + 2);
        await act(async () => notifyExecutionRunActivity({ sessionId: 's1', serverId }));
        await vi.waitFor(() => expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET)).toHaveLength(before + 3));
        expect(screen.findByTestId('session-run-details-loading')).toBeNull(); expect(composer()).toHaveLength(0);
        expect(calls(RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST)).toHaveLength(0);
        await menu();
        await vi.waitFor(() => expect(screen.findByTestId('session-run-menu-fact-process')).not.toBeNull());
        expect(calls(RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST)).toHaveLength(1);

        console.info('flows.F.G1 selected Run reads', { beforeOpen: 0, onOpen: before, unrelatedActivity: 1_000,
            unrelatedReads: 0, nonTerminalPushes: 100, nonTerminalReads: 0, terminalReads: 1, missingStateReads: 1, unknownRunReads: 1 });
    });

    it('reads a changed settled turn once and shows a completed answer with its notice', async () => {
        const getCount = () => calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET).length;
        const notify = (run: ExecutionRunPublicState) => notifyExecutionRunActivityFromUpdate(serverId, {
            type: 'execution-run-updated', sessionId: 's1', run,
        });
        const publish = (run: ExecutionRunPublicState) => act(async () => notify(run));
        const occurrenceId = 'occurrence-1';
        const turn = { turnId: 'first-turn', inputIds: ['first-input'] };
        runState = liveRun({ intent: 'agent', inputTurns: { occurrenceId, current: { ...turn, state: 'active' } } });
        await mount(); await loaded();
        const initial = getCount();
        const failed = liveRun({ intent: 'agent', inputTurns: { occurrenceId, last: { ...turn, state: 'failed' } } });
        getReply = async () => ({ ok: false, error: 'Run not found', errorCode: 'execution_run_not_found' });
        await publish(failed);
        await vi.waitFor(() => expect(getCount()).toBeGreaterThan(initial));
        const countAfterFailure = getCount();
        let unrelatedAt2 = 0;
        for (let frame = 1; frame <= 20; frame += 1) {
            await publish({ ...failed, transcript: { persistenceMode: 'persistent', epoch: frame } });
            if (frame === 2) {
                unrelatedAt2 = getCount() - countAfterFailure;
                console.info('settled turn lookups after 2 unrelated frames', unrelatedAt2);
            }
        }
        const unrelatedAt20 = getCount() - countAfterFailure;
        console.info('settled turn lookups after 20 unrelated frames', unrelatedAt20);

        const nextTurn = { turnId: 'second-turn', inputIds: ['second-input'], state: 'completed' as const };
        const idle = liveRun({ intent: 'agent', inputTurns: { occurrenceId, last: nextTurn } });
        const notice = { code: 'agent_turn_output_limit', message: 'Output limit' };
        runState = { ...idle, inputTurns: { occurrenceId, last: { ...nextTurn, error: notice } } };
        latestToolResult = { stdout: 'The completed answer is here.', exitCode: 0 };
        getReply = async () => wireResult();
        // Two pushes can arrive before React commits the first.
        await act(async () => {
            notify(idle);
            notify({ ...idle, transcript: { persistenceMode: 'persistent', epoch: 21 } });
        });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('session.runtimeFailure.outputLimit'));
        const nextTurnReads = getCount() - countAfterFailure - unrelatedAt20;
        console.info('settled turn lookups on next real change', nextTurnReads);
        expect(nextTurnReads).toBe(1);

        await publish({ ...idle, transcript: { persistenceMode: 'persistent', epoch: 22 } });
        expect(screen.getTextContent()).toContain('The completed answer is here.');
        expect(screen.getTextContent()).toContain('session.runtimeFailure.outputLimit');
        expect(getCount() - countAfterFailure - unrelatedAt20).toBe(1);

        const completed = createRun({ intent: 'agent', status: 'succeeded', finishedAtMs: 23 });
        runState = { ...completed, error: notice };
        await publish(completed);
        await vi.waitFor(() => expect(info().run.status).toBe('succeeded'));
        expect(screen.getTextContent()).toContain('The completed answer is here.');
        expect({
            unrelatedReadsAfter2: unrelatedAt2,
            unrelatedReadsAfter20: unrelatedAt20,
            completionNoticeVisible: screen.getTextContent().includes('session.runtimeFailure.outputLimit'),
        }).toEqual({ unrelatedReadsAfter2: 0, unrelatedReadsAfter20: 0, completionNoticeVisible: true });
    });

    it('applies public Run pushes to lean reviewer reads and shared headers without another get', async () => {
        const runs = [{ kind: 'execution' as const, machineId: 'm1', sessionId: 's1', runId: 'run_1' }];
        let run = createRun();
        getReply = async () => ({ run });
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { createExecutionRunHeaderDemand } = await import('@/sync/runtime/executionRuns/executionRunHeaderReads');
        const { notifyExecutionRunActivityFromUpdate } = await import('@/sync/runtime/executionRuns/executionRunActivityBus');
        const { useReviewQuestionRuns } = await import('@/components/reviews/detail/useReviewQuestionRuns');
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        const address = { serverId: lifetime.scope.serverId, sessionId: 's1' };
        const source = { kind: 'execution_run', sessionId: 's1', runId: run.runId } as const;
        const header = createExecutionRunHeaderDemand(lifetime, () => {});
        let latest: ReturnType<typeof useReviewQuestionRuns> | undefined;
        function Reader() {
            latest = useReviewQuestionRuns({ runs, accountLifetime: lifetime, enabled: true, includeStructured: false,
                round: { ordinal: 1, state: 'running', startedAt: 1, finishedAt: null, reviewerIds: [], runs } });
            return null;
        }
        screen = await renderScreen(<Reader />);
        const gets = () => calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET).length;
        try {
            header.update([{ source, demanded: true, refreshKey: '' }]);
            await vi.waitFor(() => { expect(header.read(source).run?.runId).toBe(run.runId); expect(latest?.runs.get(run.runId)?.run).toEqual(run); });
            const initial = gets();
            for (let index = 0; index < 20; index++) {
                run = { ...run, turnInFlight: index % 2 === 0 };
                await act(async () => notifyExecutionRunActivityFromUpdate(address.serverId, {
                    type: 'execution-run-updated', sessionId: address.sessionId, run,
                }));

                expect(header.read(source).run).toEqual(run);
                expect(latest?.runs.get(run.runId)?.run).toEqual(run);
            }
            expect(gets()).toBe(initial);
            run = { ...run, status: 'succeeded' };
            await act(async () => notifyExecutionRunActivityFromUpdate(address.serverId, {
                type: 'execution-run-updated', sessionId: address.sessionId, run,
            }));
            await vi.waitFor(() => expect(gets()).toBe(initial + 2));
            await vi.waitFor(() => expect(latest?.runs.get(run.runId)?.run?.status).toBe('succeeded'));
            expect(header.read(source).run?.status).toBe('succeeded');
        } finally { header.dispose(); await screen.unmount(); }
    });

    it('ignores a Run response that resolves after a newer exact-address response', async () => {
        await mount(); await loaded();
        let resolveOlder!: (value: unknown) => void;
        const old = new Promise<unknown>(resolve => { resolveOlder = resolve; });
        getReply = () => old;
        await act(async () => notifyExecutionRunActivity({ sessionId: 's1', serverId }, { runId: 'run_1' }));
        runState = createRun({ status: 'succeeded' }); getReply = async () => wireResult(); await refresh();
        await act(async () => resolveOlder({ run: createRun({ status: 'running' }) }));
        expect(info().run.status).toBe('succeeded');
    });
    it.each([SESSION_RPC_METHODS.EXECUTION_RUN_GET, RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST])(
        'cancels an unanswered %s when the Run view unmounts', async method => {
            const original = boundary.call.getMockImplementation()!;
            let release!: () => void;
            const pending = new Promise<void>(resolve => { release = resolve; });
            boundary.call.mockImplementation(async (candidate, input) => {
                if (candidate === method) await pending;
                return original(candidate, input);
            });
            try {
                if (method === RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST) {
                    publishMarker('succeeded');
                    getReply = async () => ({ ok: false, error: 'RPC target unavailable', errorCode: 'target_unavailable' });
                }
                await mount();
                await vi.waitFor(() => expect(calls(method).length).toBeGreaterThan(0));
                const frame = boundary.frames.find(frame => frame.event === SOCKET_RPC_EVENTS.CALL
                    && frame.payload !== null && typeof frame.payload === 'object'
                    && String(Reflect.get(frame.payload, 'method')).endsWith(`:${method}`));
                if (!frame || !frame.payload || typeof frame.payload !== 'object') throw new Error('Missing issued Run read');
                const requestId = Reflect.get(frame.payload, 'requestId');
                await screen.unmount();
                expect(boundary.frames.filter(frame => frame.event === SOCKET_RPC_EVENTS.CANCEL)).toContainEqual({
                    serverUrl: home.homes.home!.serverUrl, event: SOCKET_RPC_EVENTS.CANCEL,
                    payload: { requestId: requestId ?? expect.any(String) },
                });
            } finally { release(); }
        },
    );
    it.each([{ inputIds: ['input-1'], label: 'a reply' }, { inputIds: [], label: 'an autonomous report' }])(
        'cancels $label through the rendered Run menu', async ({ inputIds }) => {
        runState = liveRun({ inputTurns: { occurrenceId: 'occurrence-1', current: { turnId: 'turn-1', inputIds, state: 'active' } } });
        await mount(); await loaded(); await menu();
        expect(screen.findByTestId('session-run-details-resume')).toBeNull();
        await screen.pressByTestIdAsync('session-run-details-cancel-turn');
        await vi.waitFor(() => expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1)).toHaveLength(1));
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1)[0]![1]).toEqual({ runId: 'run_1', occurrenceId: 'occurrence-1', turnId: 'turn-1' });
        expect(boundary.requests.filter(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1)).toEqual([
            { serverUrl: home.homes.home!.serverUrl, targetId: 's1', method: SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1,
                payload: { runId: 'run_1', occurrenceId: 'occurrence-1', turnId: 'turn-1' } },
        ]);
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_STOP)).toEqual([]);
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE)).toEqual([]);
    });
    it('does not expose turn cancellation without the exact current occurrence and turn witness', async () => {
        runState = liveRun(); await mount(); await loaded(); await menu();
        expect(screen.findByTestId('session-run-details-cancel-turn')).toBeNull();
        expect(screen.findByTestId('session-run-details-stop')).not.toBeNull();
    });
    it('disables only the pending turn interaction while preserving the whole-Run stop affordance', async () => {
        runState = liveRun({ inputTurns: { occurrenceId: 'occurrence-1', current: { turnId: 'turn-1', inputIds: ['input-1'], state: 'active' } } });
        let settle!: (value: unknown) => void;
        cancelReply = () => new Promise(resolve => { settle = resolve; });
        await mount(); await loaded(); await menu(); screen.pressByTestId('session-run-details-cancel-turn');
        await vi.waitFor(() => expect(info().cancelResponseAction?.pending).toBe(true));
        expect(info().stopAction?.stopping).toBe(false);
        await act(async () => settle({ ok: true, status: 'requested', runId: 'run_1', occurrenceId: 'occurrence-1', turnId: 'turn-1' }));
        await vi.waitFor(() => expect(info().cancelResponseAction?.pending).toBe(false));
    });
    it.each(['session-run-details-cancel-turn', 'session-run-details-stop'] as const)('says after %s that the person’s queued messages go on, until their turn ended', async control => {
        const turn = (turnId: string, state: 'active' | 'cancelled' | 'completed') => ({ turnId, inputIds: [`input-${turnId}`], state });
        const show = (inputTurns: Record<string, unknown>) => { runState = liveRun({ inputTurns: { occurrenceId: 'occurrence-1', ...inputTurns } as ExecutionRunPublicState['inputTurns'] }); };
        const note = () => screen.findByTestId('session-run-details-queued-go-on');
        show({ current: turn('turn-1', 'active') });
        const stopped = (reply: object) => async () => { show({ last: turn('turn-1', 'cancelled'), current: turn('turn-2', 'active') }); return reply; };
        cancelReply = stopped({ ok: true, status: 'requested', runId: 'run_1', occurrenceId: 'occurrence-1', turnId: 'turn-1', queuedPersonMessageCount: 2 });
        stopReply = stopped({ ok: true, queuedPersonMessageCount: 2 });
        await mount(); await loaded(); await menu();
        expect(note()).toBeNull();
        await screen.pressByTestIdAsync(control);
        await vi.waitFor(() => expect(note()).not.toBeNull());
        expect(screen.getTextContent()).toContain('stepIn.queuedGoOn');
        show({ last: turn('turn-2', 'completed') });
        await refresh();
        await vi.waitFor(() => expect(note()).toBeNull());
    });
    it('says nothing about queued messages when Stop names none', async () => {
        runState = liveRun({ inputTurns: { occurrenceId: 'occurrence-1', current: { turnId: 'turn-1', inputIds: ['input-1'], state: 'active' } } });
        await mount(); await loaded(); await menu();
        await screen.pressByTestIdAsync('session-run-details-cancel-turn');
        await vi.waitFor(() => expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1)).toHaveLength(1));
        await vi.waitFor(() => expect(info().cancelResponseAction?.pending).toBe(false));
        expect(screen.findByTestId('session-run-details-queued-go-on')).toBeNull();
    });
    it('offers explicit recoverable Resume, with pending accessibility state', async () => {
        runState = liveRun({ status: 'succeeded', interaction: undefined, lifecycle: { v: 1, state: 'recoverable' } });
        let settle!: (value: unknown) => void;
        resumeReply = () => new Promise(resolve => { settle = resolve; });
        await mount(); await loaded();
        const target = screen.findByTestId('session-run-details-resume')!;
        screen.pressByTestId('session-run-details-resume');
        await vi.waitFor(() => expect(screen.findByTestId('session-run-details-resume')?.props.accessibilityState).toMatchObject({ disabled: true, busy: true }));
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE)[0]![1]).toEqual({ runId: 'run_1', resume: true });
        await act(async () => settle({ ok: true }));
    });
    it.each(['succeeded', 'failed'] as const)('admits the person’s follow-up to a %s attached Run through Pending', async status => {
        runState = createRun({ runClass: 'bounded', retentionPolicy: 'resumable', status,
            finishedAtMs: 2, lifecycle: { v: 1, state: 'recoverable_with_input' } });
        publishMarker(status);
        await mount(); await loaded();
        await screen.pressByTestIdAsync('session-run-details-resume');

        const prompt = 'Continue the same Run';
        await act(async () => screen.findByType(AgentInput).props.onSend({ inputTextOverride: prompt }));
        await vi.waitFor(() => expect(sentMessages).toEqual([
            expect.objectContaining({ sessionId: 's1', message: prompt, localId: expect.any(String),
                recipient: { kind: 'execution_run', runId: runState.runId },
                requestedAction: { v: 2, kind: 'recover_execution_run' } }),
        ]));
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_SEND)).toHaveLength(0);
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE)).toHaveLength(0);
    });
    it('keeps the Run draft when Pending admission refuses an issued attachment handle', async () => {
        runState = createRun({ runClass: 'bounded', retentionPolicy: 'resumable', status: 'succeeded',
            finishedAtMs: 2, lifecycle: { v: 1, state: 'recoverable_with_input' } });
        publishMarker('succeeded');
        admitSentMessage = async () => ({ status: 'rejected', code: 'session_attachment_upload_checkpoint_stale' });
        await mount(); await loaded();
        await screen.pressByTestIdAsync('session-run-details-resume');
        const draft = 'Review the upload';
        const input = screen.findAllByTestId('session-composer-input')
            .find(node => typeof node.props.onChangeText === 'function')!;
        await act(async () => input.props.onChangeText(draft));
        expect(readComposerText(screen.findByType(AgentInput))).toBe(draft);
        const { buildSessionAttachmentIngressMeta } = await import('@/components/sessions/attachments/uploadAttachmentDraftsToSession');
        const handle = { v: 1, sessionId: 's1', id: 'upload-1' } as const;
        await act(async () => screen.findByType(AgentInput).props.onSend({
            inputTextOverride: draft,
            structuredInputMetaOverrides: buildSessionAttachmentIngressMeta([{ attachmentHandle: handle }]),
        }));
        expect(sentMessages).toEqual([expect.objectContaining({ message: draft,
            requestedAction: { v: 2, kind: 'recover_execution_run' },
            structuredInput: { v: 1, sessionAttachments: [handle] } })]);
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_SEND)).toHaveLength(0);
        expect(readComposerText(screen.findByType(AgentInput))).toBe(draft);
    });
    it('says the retained host loss once, with the localized reason above the Run result', async () => {
        const code = 'execution_run_host_lost';
        const summary = 'Execution host lost; output may be partial. Resume this run if recovery is available.';
        runState = liveRun({ status: 'failed', interaction: undefined, lifecycle: { v: 1, state: 'recoverable' },
            error: { code, message: summary } });
        latestToolResult = { status: 'failed', runId: runState.runId, callId: runState.callId,
            sidechainId: runState.sidechainId, errorCode: code, summary };
        await mount(); await loaded();
        expect(screen.getTextContent().split('runs.runDetails.hostLost')).toHaveLength(2);
        expect(screen.findAllHostsByTestId('session-run-details-latest-tool-result')).toHaveLength(0);
    });
    // Home can still list a Session as running for a while after its host was lost.
    it.each([['stopped', false], ['still listed as running', true]] as const)(
        'starts a Session without a host for Resume, then opens the Run (%s)', async (_name, active) => {
            runState = liveRun({ status: 'failed', interaction: undefined, lifecycle: { v: 1, state: 'recoverable' },
                error: { code: 'execution_run_host_lost', message: 'host lost' } });
            getStorage().getState().applySessions([createSessionFixture({ id: 's1', serverId, active, encryptionMode: 'plain',
                metadata: { path: '/repo', host: 'tester.local', machineId: 'm1', flavor: 'codex', version: '999.0.0', codexSessionId: 'thread-1' } })]);
            const order: string[] = [];
            let hosted = false;
            const original = boundary.call.getMockImplementation()!;
            boundary.call.mockImplementation(async (method, input) => {
                if (method === RPC_METHODS.SPAWN_HAPPY_SESSION || method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE) {
                    order.push('start'); hosted = true;
                    return { type: 'success', sessionId: 's1' };
                }
                return original(method, input);
            });
            resumeReply = async () => {
                order.push(hosted ? 'resume' : 'nobody');
                if (!hosted) throw createRpcCallError({ error: 'RPC method not available', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE });
                runState = liveRun({ lifecycle: { v: 1, state: 'current' } });
                return { ok: true };
            };
            await mount(); await loaded();
            await screen.pressByTestIdAsync('session-run-details-resume');
            await vi.waitFor(() => expect(info().run.status).toBe('running'));
            expect(order).toEqual(['nobody', 'start', 'resume']);
            expect(screen.getTextContent()).not.toContain('errors.actionTargetUnavailable');
        });
    it('refuses Resume through Action policy before issuing its transport', async () => {
        runState = liveRun({ status: 'succeeded', interaction: undefined, lifecycle: { v: 1, state: 'recoverable' } });
        await setActionPolicy(normalizeActionsSettingsV1({
            v: 1, actions: { 'execution.run.ensure': { disabledSurfaces: ['ui'] } },
        }));
        await mount(); await loaded();
        await screen.pressByTestIdAsync('session-run-details-resume');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('actionConfirmations.turnedOffUnnamedMessage'));
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE)).toHaveLength(0);
    });
    it.each([
        ['execution.run.stop', 'session-run-details-stop', SESSION_RPC_METHODS.EXECUTION_RUN_STOP],
        ['execution.run.cancel_turn', 'session-run-details-cancel-turn', SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1],
    ] as const)('refuses %s through Action policy before issuing its transport', async (actionId, testId, method) => {
        runState = liveRun({ inputTurns: { occurrenceId: 'occurrence-1', current: {
            turnId: 'turn-1', inputIds: ['input-1'], state: 'active',
        } } });
        await setActionPolicy(normalizeActionsSettingsV1({
            v: 1, actions: { [actionId]: { disabledSurfaces: ['ui'] } },
        }));
        await mount(); await loaded(); await menu();
        await screen.pressByTestIdAsync(testId);
        if (actionId === 'execution.run.stop') {
            await vi.waitFor(() => expect(info().stopAction?.stopping).toBe(false));
            expect(calls(method)).toHaveLength(0);
        }
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('actionConfirmations.turnedOffUnnamedMessage'));
        expect(screen.getTextContent()).not.toContain('action_disabled');
        expect(calls(method)).toHaveLength(0);
        expect(screen.findByTestId('session-run-details-stop-failed')).toBeNull();
    });
    it.each(['android', 'ios', 'web'] as const)('draws Resume at its padded label on %s, reached by hit area and never a drawn minimum', async (platform) => {
        runState = liveRun({ status: 'succeeded', interaction: undefined, lifecycle: { v: 1, state: 'recoverable' } });
        const originalPlatform = Platform.OS;
        const { serverUrl } = home.homes.home!;
        const credentials = (await TokenStorage.getCredentialsForServerUrl(serverUrl))!;
        try {
            Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
            // The person is signed in on this device: each platform keeps the sign-in in its own store.
            await TokenStorage.setCredentialsForServerUrl(serverUrl, {}, credentials);
            await mount(); await loaded();
            const target = screen.findByTestId('session-run-details-resume');
            expect(target).not.toBeNull();
            const drawn = flattenTestStyle(target!.props.style);
            expect(drawn.minWidth).toBeUndefined();
            expect(drawn.minHeight).toBeUndefined();
        } finally {
            Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform });
        }
    });
    it('stops on the exact Home and reloads terminal state when Stop races with completion', async () => {
        runState = liveRun();
        stopReply = async () => { runState = liveRun({ status: 'succeeded' }); return { ok: false, error: 'Already finished', errorCode: 'execution_run_not_allowed' }; };
        await mount(); await loaded(); await menu(); await screen.pressByTestIdAsync('session-run-details-stop');
        await vi.waitFor(() => expect(info().run.status).toBe('succeeded'));
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_STOP)[0]![1]).toEqual({ runId: 'run_1' });
        expect(boundary.requests.filter(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STOP)).toEqual([
            { serverUrl: home.homes.home!.serverUrl, targetId: 's1', method: SESSION_RPC_METHODS.EXECUTION_RUN_STOP,
                payload: { runId: 'run_1' } },
        ]);
        expect(info().stopAction).toBeNull();
        const accountReads = home.requests.filter(request => request.path !== '/v1/features');
        expect(accountReads.length).toBeGreaterThan(0);
        expect(accountReads.every(request => request.accountId === 'account-1')).toBe(true);
        // Features is the canonical anonymous discovery endpoint; every private
        // request must still authenticate as this Run's exact Account.
        expect(home.requests.filter(request => request.accountId !== 'account-1'
            && !(request.path === '/v1/features' && request.accountId === null))
            .map(request => ({ path: request.path, accountId: request.accountId }))).toEqual([]);
    });
    it('keeps whole-Run Stop busy until its actual transport request settles', async () => {
        runState = liveRun();
        let settle!: (value: unknown) => void;
        stopReply = () => new Promise(resolve => { settle = resolve; });
        await mount(); await loaded(); await menu(); screen.pressByTestId('session-run-details-stop');
        await vi.waitFor(() => expect(info().stopAction?.stopping).toBe(true));
        await act(async () => settle({ ok: true }));
        await vi.waitFor(() => expect(info().stopAction?.stopping).toBe(false));
    });
    it.each(['before', 'after'] as const)('uses retained transcript history arriving %s the Run is opened, without mutable controls or daemon-marker queries', async markerArrival => {
        if (markerArrival === 'before') publishMarker('succeeded');
        else getStorage().getState().applyMessagesLoaded('s1');
        getReply = async () => ({ ok: false, error: 'Run not found', errorCode: 'execution_run_not_found' });
        await mount({ serverId });
        if (markerArrival === 'after') {
            await vi.waitFor(() => expect(screen.findByTestId('session-run-details-gone')).not.toBeNull());
            await act(async () => publishMarker('succeeded'));
        }
        await loaded();
        expect(info().run).toMatchObject({ runId: 'run_1', status: 'succeeded' });
        expect(composer()).toHaveLength(0);
        expect(mutationMethods.flatMap(method => calls(method))).toEqual([]);
        expect(calls(RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST)).toEqual([]);
    });
    it.each([
        { errorCode: 'forbidden', error: 'Forbidden', testId: 'session-run-details-load-error-action' },
        { errorCode: 'execution_run_not_found', error: 'Run not found', testId: 'session-run-details-gone' },
    ])('settles an attached Run Get returning $errorCode without querying the known computer', async ({ errorCode, error, testId }) => {
        getStorage().getState().applyMessagesLoaded('s1');
        getReply = async () => ({ ok: false, errorCode, error });

        await mount({ serverId });
        await vi.waitFor(() => expect(screen.findByTestId(testId)).not.toBeNull());
        expect(calls(RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST)).toHaveLength(0);
    });
    it('says why the Run of a guest whose access was lowered can not be opened', async () => {
        getStorage().getState().applyMessagesLoaded('s1');
        getReply = async () => refuseActionOnSessionWithoutRequesterSignInV1();

        await mount({ serverId });
        await vi.waitFor(() => expect(screen.findByTestId('session-run-details-load-error')).not.toBeNull());
        expect(screen.getTextContent()).toContain(t('errors.sessionOnOthersMachineUnavailable'));
    });
    it('uses the known computer on the Run Home when an absent host has matching retained evidence', async () => {
        runState = liveRun();
        publishMarker('succeeded');
        getReply = async () => ({ ok: false, error: 'RPC target unavailable', errorCode: 'target_unavailable' });
        const original = boundary.call.getMockImplementation()!;
        boundary.call.mockImplementation(async (method, input) => method === RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST
            ? daemonRunListReply()
            : original(method, input));

        await mount({ serverId });
        await loaded();
        expect(info().run).toMatchObject({ runId: 'run_1', status: 'running' });
        expect(boundary.requests.filter(request => request.method === RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST)).toEqual([
            { serverUrl: home.homes.home!.serverUrl, targetId: 'm1', method: RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST, payload: {} },
        ]);
    });
    it.each(['owner', 'editor'] as const)('checks saved history again for the %s without disconnecting Home', async role => {
        if (role === 'editor') shareWithGuest();
        runState = liveRun();
        publishMarker('succeeded');
        getReply = async () => ({ ok: false, error: 'Run target unavailable', errorCode: 'execution_run_target_unavailable' });
        await mount({ serverId }); await loaded();
        expect(info().run.status).toBe('succeeded');
        expect(composer()).toHaveLength(0);

        getReply = async () => wireResult();
        await screen.pressByTestIdAsync('session-run-details-history-retry');
        await vi.waitFor(() => {
            expect(info().run.status).toBe('running');
            expect(composer()).toHaveLength(1);
        });
    });

    it('re-reads attached saved history once when the computer becomes reachable with Home still connected', async () => {
        const scope = { serverId, accountId: 'account-1' };
        const offlineAt = Date.now();
        await publishMachineInventoryForTest(scope, [
            createHydratedPlainMachineFixture({ id: 'm1', accountId: scope.accountId, machine: {
                active: false, activeAt: offlineAt, presenceProtocolVersion: 1,
            } }),
        ]);
        runState = liveRun({ status: 'succeeded', interaction: undefined, lifecycle: { v: 1, state: 'recoverable' } });
        publishMarker('succeeded');
        getReply = async () => ({ ok: false, error: 'Run target unavailable', errorCode: 'execution_run_target_unavailable' });
        await mount(); await loaded();
        const getCount = () => calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET).length;
        const initialReadCount = getCount();
        expect(initialReadCount).toBeGreaterThan(0);
        expect(screen.findByTestId('session-run-details-history-retry')).not.toBeNull();
        expect(screen.findByTestId('session-run-details-resume')).toBeNull();

        const retainedRead = createDeferred<unknown>();
        getReply = () => retainedRead.promise;
        const heartbeat = async (activeAt: number) => {
            await act(async () => getStorage().getState().applyMachineActivityUpdates([
                { id: 'm1', active: true, activeAt },
            ], { sourceServerId: serverId }));
        };
        try {
            await heartbeat(offlineAt + 1);
            await vi.waitFor(() => expect(getCount()).toBe(initialReadCount + 1));
            expect(screen.findByTestId('session-run-details-history-retry')).not.toBeNull();
            await heartbeat(offlineAt + 2);
            await heartbeat(offlineAt + 3);
            expect(getCount()).toBe(initialReadCount + 1);
        } finally {
            await act(async () => retainedRead.resolve(wireResult()));
        }
        await vi.waitFor(() => expect(screen.findByTestId('session-run-details-resume')).not.toBeNull());
        expect(screen.findByTestId('session-run-details-history-retry')).toBeNull();
        expect(getCount()).toBe(initialReadCount + 1);
    });

    it.each(['is still going', 'failed'] as const)('reads an attached Run again when the computer returns while its first read %s', async firstRead => {
        const scope = { serverId, accountId: 'account-1' };
        const offlineAt = Date.now();
        await publishMachineInventoryForTest(scope, [
            createHydratedPlainMachineFixture({ id: 'm1', accountId: scope.accountId, machine: {
                active: false, activeAt: offlineAt, presenceProtocolVersion: 1,
            } }),
        ]);
        runState = liveRun({ status: 'succeeded', interaction: undefined, lifecycle: { v: 1, state: 'recoverable' } });
        const getCount = () => calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET).length;
        const openingRead = createDeferred<unknown>();
        getReply = firstRead === 'failed'
            ? async () => ({ ok: false, error: 'socket hang up', errorCode: 'server_unreachable' })
            : () => openingRead.promise;
        await mount();
        if (firstRead === 'failed') {
            await vi.waitFor(() => expect(screen.findByTestId('session-run-details-load-error')).not.toBeNull());
        } else {
            await vi.waitFor(() => expect(getCount()).toBeGreaterThan(0));
        }
        getReply = async () => wireResult();
        try {
            await act(async () => getStorage().getState().applyMachineActivityUpdates([
                { id: 'm1', active: true, activeAt: offlineAt + 1 },
            ], { sourceServerId: serverId }));
            await vi.waitFor(() => expect(screen.findByTestId('session-run-details-resume')).not.toBeNull());
        } finally {
            await act(async () => openingRead.resolve({ ok: false, error: 'Run target unavailable', errorCode: 'execution_run_target_unavailable' }));
        }
        expect(screen.findByTestId('session-run-details-resume')).not.toBeNull();
        expect(screen.findByTestId('session-run-details-history-retry')).toBeNull();
    });

    it('restores the attached composer from a live Run update after the post-Resume read falls back to history', async () => {
        runState = liveRun({ status: 'failed', interaction: undefined, lifecycle: { v: 1, state: 'recoverable' },
            error: { code: 'execution_run_host_lost', message: 'host lost' } });
        publishMarker('failed');
        resumeReply = async () => {
            getReply = async () => ({
                ok: false, error: 'Run target unavailable', errorCode: 'execution_run_target_unavailable',
            });
            return { ok: true };
        };
        await mount({ serverId });
        await loaded();
        await screen.pressByTestIdAsync('session-run-details-resume');
        await vi.waitFor(() => expect(screen.findByTestId('session-run-details-history-retry')).not.toBeNull());
        expect(composer()).toHaveLength(0);

        runState = liveRun({ lifecycle: { v: 1, state: 'current' }, turnInFlight: false });
        getReply = async () => wireResult();
        await act(async () => notifyExecutionRunActivityFromUpdate(serverId, {
            type: 'execution-run-updated', sessionId: 's1', run: runState,
        }));
        await vi.waitFor(() => {
            expect(info().run.status).toBe('running');
            expect(composer()).toHaveLength(1);
            expect(screen.findByTestId('session-run-details-history-retry')).toBeNull();
        });
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE)).toHaveLength(1);
    });

    it('restores a Run and its editor’s composer after Home reconnects without a new transcript event', async () => {
        shareWithGuest();
        runState = liveRun();
        publishMarker('succeeded');
        getReply = async () => ({ ok: false, error: 'Run target unavailable', errorCode: 'execution_run_target_unavailable' });
        await mount({ serverId });
        await loaded();
        expect(info().run.status).toBe('succeeded');
        expect(composer()).toHaveLength(0);

        getReply = async () => wireResult();
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        await act(async () => publishHomeAccountChange(serverId, undefined, { source: 'connected', changesCatchUp: true }));
        await vi.waitFor(() => {
            expect(info().run.status).toBe('running');
            expect(composer()).toHaveLength(1);
        });
    });
    it('opens retained evidence when an attached Run host is unavailable', async () => {
        runState = liveRun();
        publishMarker('succeeded');
        getReply = async () => ({
            ok: false, error: 'Run target unavailable', errorCode: 'execution_run_target_unavailable',
        });
        await mount();
        await vi.waitFor(() => expect(screen.findByTestId('session-run-details-loading')).toBeNull());
        expect(screen.findByTestId('session-run-details-load-error-action')).toBeNull();
        expect(info().run).toMatchObject({ runId: 'run_1', status: 'succeeded' });
        expect(screen.findAllByType(SessionMessageDetailsView)).toHaveLength(1);
        expect(composer()).toHaveLength(0);
        expect(info().stopAction).toBeNull();
    });
    it.each(['panel', 'screen'] as const)('opens a stopped Run from Work transcript evidence in the %s after its parent stops', async presentation => {
        runState = createRun({ status: 'cancelled', finishedAtMs: 2 });
        publishMarker('cancelled');
        getStorage().getState().applySessions([{ ...getStorage().getState().sessions.s1!, active: false }]);
        getReply = async () => ({ ok: false, error: 'RPC target unavailable', errorCode: 'target_unavailable' });
        await mount({ presentation }); await loaded();
        // The Home answers; it is the Session that has stopped.
        expect(screen.getTextContent()).toContain(t('sessionPages.newRun.sessionStoppedReadOnly'));
        expect(info().run).toMatchObject({ runId: 'run_1', status: 'cancelled' });
        expect(screen.findAllByType(SessionMessageDetailsView)).toHaveLength(1);
        expect(composer()).toHaveLength(0);
        expect(info().stopAction).toBeNull();
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET)).toEqual([]);
        expect(calls(RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST)).toEqual([]);
        expect(mutationMethods.flatMap(method => calls(method))).toEqual([]);
    });
    it('names the offline computer instead of asking for a message beside a stopped parent Session', async () => {
        const { clearMachineRequestReachabilityForTest, recordMachineRequestFailed } = await import('@/sync/domains/machines/reachability/machineReachability');
        onTestFinished(clearMachineRequestReachabilityForTest);
        runState = liveRun();
        publishMarker();
        getStorage().getState().applySessions([{ ...getStorage().getState().sessions.s1!, active: false }]);
        getReply = async () => ({ ok: false, error: 'RPC target unavailable', errorCode: 'target_unavailable' });
        await mount(); await loaded();
        await act(async () => { recordMachineRequestFailed({ serverId, accountId: 'account-1', machineId: 'm1' }); });
        const machine = (await import('@/utils/sessions/machineDisplayNames')).readMachineName(getStorage().getState().machines.m1!) ?? 'tester.local';
        expect(screen.getTextContent()).toContain(t('session.transcriptNavigation.machineOffline', { machine }));
        expect(screen.getTextContent()).not.toContain(t('sessionPages.newRun.sessionStoppedReadOnly'));
    });
    it('loads main transcript history before failing closed on an absent Run, then offers a way out', async () => {
        getStorage().setState({ sessionMessages: { s1: createSessionMessagesFixture({ isLoaded: false }) } });
        getReply = async () => ({ ok: false, error: 'Run not found', errorCode: 'execution_run_not_found' });
        let respond!: (response: Response) => void;
        initialHistoryResponse = new Promise(resolve => { respond = resolve; });
        const { sync } = await import('@/sync/sync');
        // Opening the real Session route admits its initial page; the older-page
        // reader deliberately cannot fabricate pagination before this response.
        const hydration = sync.ensureSessionVisibleForMessageRoute('s1', {
            forceRefresh: true, serverId, awaitMessageHydration: true,
        });
        await vi.waitFor(() => expect(httpReads.some(request => request.path.includes('/messages')
            && request.url.searchParams.get('scope') === 'main')).toBe(true));
        const close = vi.fn();
        await mount({ onRequestClose: close });
        expect(screen.findByTestId('session-run-details-gone')).toBeNull();
        expect(close).not.toHaveBeenCalled();
        await act(async () => {
            respond(Response.json(SessionMessagesPageV1Schema.parse({ messages: [], hasMore: false, nextBeforeSeq: null })));
            expect(await hydration).toMatchObject({ kind: 'available' });
        });
        await vi.waitFor(() => expect(screen.findByTestId('session-run-details-gone')).not.toBeNull());
        expect(screen.findByTestId('session-run-details-loading')).toBeNull();
        await screen.pressByTestIdAsync('session-run-details-gone-action'); expect(close).toHaveBeenCalledOnce();
        expect(mutationMethods.flatMap(method => calls(method))).toEqual([]);
    });
    it('names the opening wait and reading source, then recovers a failed load in place', async () => {
        let settle!: (value: unknown) => void;
        getReply = () => new Promise(resolve => { settle = resolve; });
        await mount({ openingTitle: 'Review the settings modal fix' });
        expect(screen.findByTestId('session-run-details-loading')).not.toBeNull();
        expect(screen.getTextContent()).toContain('surfaceState.opening(name=Review the settings modal fix)');
        await act(async () => settle({ ok: false, error: 'Home unreachable', errorCode: 'unavailable' }));
        await vi.waitFor(() => expect(screen.findByTestId('session-run-details-load-error-action')).not.toBeNull());
        getReply = async () => wireResult();
        await screen.pressByTestIdAsync('session-run-details-load-error-action'); await loaded();
        expect(screen.findByTestId('session-run-details-load-error-action')).toBeNull();
    });
    it('announces one semantic status change without repeating an unchanged refresh', async () => {
        const ref = React.createRef<SessionExecutionRunDetailsViewHandle>();
        await mount({ ref }); await loaded();
        runState = createRun({ status: 'succeeded', finishedAtMs: 2 });
        await act(async () => ref.current?.reload());
        const status = screen.findByTestId('session-run-details-accessibility-status');
        expect(status?.props.children.props.children).toContain('succeeded');
        const before = status?.props.children;
        await act(async () => ref.current?.reload());
        expect(screen.findByTestId('session-run-details-accessibility-status')?.props.children).toBe(before);
    });
    it('shows a finished review result without mounting a conversation composer', async () => {
        runState = createRun({ status: 'succeeded' });
        structuredMeta = { kind: 'review_findings.v2', payload: {
            runRef: { runId: 'run_1', callId: 'toolu_1', backendId: 'codex' },
            summary: 'Two findings, one high.', overviewMarkdown: 'The retry banner can double-charge.',
            findings: [
                { id: 'retry', title: 'Retry charges twice', severity: 'high', category: 'correctness', summary: 'Retry repeats the purchase.' },
                { id: 'pending', title: 'Pending state is unclear', severity: 'low', category: 'correctness', summary: 'The banner hides progress.' },
            ], generatedAtMs: 2,
        } };
        await mount(); await loaded();
        expect(screen.getTextContent()).toContain('The retry banner can double-charge.');
        expect(screen.getTextContent()).toContain('Retry charges twice');
        expect(screen.getTextContent()).toContain('Pending state is unclear');
        expect(screen.findByTestId('session-run-details-pre-marker-state')).toBeNull();
        expect(screen.findByTestId('session-run-details-steps')).not.toBeNull();
        expect(composer()).toHaveLength(0);
    });
    it('keeps a walkthrough conversation as the page: no result-first steps disclosure for a kind without a result page', async () => {
        runState = createRun({ status: 'succeeded', intent: 'scm_diff_summary' });
        structuredMeta = { kind: 'scm_diff_summary.v1', payload: { success: true, summaryMarkdown: 'Saved.' } };
        await mount(); await loaded();
        expect(screen.findByTestId('session-run-details-steps')).toBeNull();
    });
    it('states the other live agents affected before an unconfirmed Run stop falls back to Session stop', async () => {
        runState = liveRun();
        // Execution Runs are locally projected from transcript/registry evidence,
        // not published in the provider workflow-only activity headline.
        const markers = Array.from({ length: 4 }, (_, index) => createToolCallMessageFixture({
            id: 'tool-msg-' + (index + 1), tool: {
                id: 'toolu_' + (index + 1), name: 'SubAgentRun', state: 'running',
                input: { ...runState, runId: 'run_' + (index + 1), label: 'Run ' + (index + 1) },
                createdAt: 1, startedAt: 1, completedAt: null, description: null,
            },
        }));
        getStorage().setState({ sessionMessages: { s1: createSessionMessagesFixture({ isLoaded: true,
            messageIdsOldestFirst: markers.map(marker => marker.id),
            messagesById: Object.fromEntries(markers.map(marker => [marker.id, marker])) }) } });
        stopReply = async () => ({ ok: false, error: 'Not confirmed', errorCode: 'rpc_timeout' });
        vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
        await mount(); await loaded(); await menu(); await screen.pressByTestIdAsync('session-run-details-stop');
        await vi.waitFor(() => expect(screen.findByTestId('session-run-details-stop-failed')).not.toBeNull());
        expect(screen.getTextContent()).toContain('count=3');
        await screen.pressByTestIdAsync('session-run-details-stop-failed-secondary-action');
        await vi.waitFor(() => expect(screen.findByTestId('session-run-details-stop-failed')).toBeNull());
        expect(calls(RPC_METHODS.STOP_SESSION)).toHaveLength(1);
    });
});

describe('Workflow activity Session-stop fallback', () => {
    it('states the other live workflow agents affected before an unconfirmed Run stop falls back to Session stop', async () => {
        runState = liveRun();
        const headline = SessionAgentActivityHeadlineV1Schema.parse({ v: 1, backendId: 'codex', updatedAt: 1,
            activeEntries: Array.from({ length: 3 }, (_, index) => ({ entryId: 'workflow_agent:workflow_1:agent_' + index,
                kind: 'workflow_agent', title: 'Agent ' + index, status: 'running', updatedAt: 1 })) });
        const session = getStorage().getState().sessions.s1!;
        getStorage().getState().applySessions([{ ...session, metadata: {
            ...session.metadata!, sessionAgentActivityHeadlineV1: headline,
        } }]);
        publishMarker();
        stopReply = async () => ({ ok: false, error: 'Not confirmed', errorCode: 'rpc_timeout' });
        vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
        await mount(); await loaded(); await menu(); await screen.pressByTestIdAsync('session-run-details-stop');
        await vi.waitFor(() => expect(screen.findByTestId('session-run-details-stop-failed')).not.toBeNull());
        expect(screen.getTextContent()).toContain('count=3');
        await screen.pressByTestIdAsync('session-run-details-stop-failed-secondary-action');
        await vi.waitFor(() => expect(screen.findByTestId('session-run-details-stop-failed')).toBeNull());
        expect(calls(RPC_METHODS.STOP_SESSION)).toHaveLength(1);
    });
});

describe('Neighboring user Run Stop admission', () => {
    it.each(['attached', 'detached'] as const)('cancels the captured %s Stop request after real Socket issuance', async target => {
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const execute = createFrontDoorActionExecute();
        const controller = new AbortController();
        let issued = false;
        let settle!: (result: unknown) => void;
        stopReply = () => new Promise(resolve => { settle = resolve; });
        const result = execute('execution.run.stop', { sessionId: target === 'attached' ? 's1' : null, runId: 'run_1' }, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId, expectedAccountId: 'account-1', executionRunTargetMachineId: 'm1',
            signal: controller.signal, onTransportIssued: () => { issued = true; },
        });
        await vi.waitFor(() => expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_STOP)).toHaveLength(1));
        const targetId = target === 'attached' ? 's1' : 'm1';
        const frame = boundary.frames.find(frame => frame.event === SOCKET_RPC_EVENTS.CALL
            && frame.payload !== null && typeof frame.payload === 'object'
            && Reflect.get(frame.payload, 'method') === `${targetId}:${SESSION_RPC_METHODS.EXECUTION_RUN_STOP}`);
        expect(frame).toBeDefined();
        if (!frame || !frame.payload || typeof frame.payload !== 'object') throw new Error('The issued Stop must carry a Socket request');
        const requestId = SocketRpcRequestIdSchema.parse(Reflect.get(frame.payload, 'requestId'));
        expect(issued).toBe(true);
        controller.abort();
        expect(await result).toMatchObject({ ok: false,
            errorCode: expect.stringMatching(/\S/), error: expect.stringMatching(/\S/) });
        expect(boundary.frames.filter(frame => frame.event === SOCKET_RPC_EVENTS.CANCEL)).toContainEqual({
            serverUrl: home.homes.home!.serverUrl, event: SOCKET_RPC_EVENTS.CANCEL, payload: { requestId },
        });
        expect(calls(RPC_METHODS.STOP_SESSION)).toEqual([]);
        await act(async () => settle({ ok: true }));
    });

    it('refuses a pre-aborted detached Stop before any Socket issuance', async () => {
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const controller = new AbortController();
        controller.abort();
        let issued = false;
        await expect(createFrontDoorActionExecute()('execution.run.stop', { sessionId: null, runId: 'run_1' }, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId, expectedAccountId: 'account-1', executionRunTargetMachineId: 'm1',
            signal: controller.signal, onTransportIssued: () => { issued = true; },
        })).rejects.toMatchObject({ name: 'AbortError' });
        expect(issued).toBe(false);
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_STOP)).toEqual([]);
        expect(boundary.frames.filter(frame => frame.event === SOCKET_RPC_EVENTS.CANCEL)).toEqual([]);
    });

    async function mountStopSurface(surface: 'runs' | 'machine' | 'subagent', viewer = false) {
        const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
        const profile = getServerProfileById(serverId);
        expect(profile?.serverIdentityId).toBe(serverId);
        const original = boundary.call.getMockImplementation()!;
        boundary.call.mockImplementation(async (method, input) => {
            if (method !== RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST) return original(method, input);
            return boundary.requests.at(-1)?.targetId === 'm1' ? daemonRunListReply() : { runs: [] };
        });
        getStorage().setState({ machineListStatusByServerId: { [serverId]: 'idle' } });
        if (surface === 'subagent') {
            const { SessionSubagentRow } = await import('@/components/sessions/agents/list/SessionSubagentRow');
            const row: React.ComponentProps<typeof SessionSubagentRow>['row'] = {
                subagent: { id: 'execution_run:run_1', kind: 'execution_run', status: 'running',
                        display: { title: 'Reviewer' }, transcript: { sidechainId: 'toolu_1' },
                        runRef: { runId: 'run_1', backendId: 'codex', intent: 'review' },
                        recipient: { kind: 'execution_run', runId: 'run_1' }, timestamps: {},
                        capabilities: { canOpen: true, canSend: true, canStop: true, canLaunchChild: false,
                            canDelete: false, canOpenAdvancedRun: true } },
                entry: { id: 'execution_run:run_1', kind: 'execution_run', status: 'running', title: 'Reviewer',
                    metaDetail: null, startedAtMs: null, endedAtMs: null, provenance: 'local', detailState: 'loaded',
                    parentId: null, runId: 'run_1', sidechainId: 'toolu_1', subagentId: 'execution_run:run_1', attentionKinds: [] },
            };
            screen = await renderScreen(<SessionSubagentRow sessionId="s1" serverId={serverId} row={row}
                onPress={() => {}} onOpenFull={null} />);
            return async () => { await act(async () => screen.findByTestId('session-subagent-actions:execution_run:run_1')!.props.onSelect('stop')); };
        }
        const { router } = await import('expo-router');
        // The machine's Runs and workflows are a page its Overview's Work here row pushes (machine-surfaces-1204).
        router.setParams(surface === 'machine' ? { id: 'm1', page: 'runs', serverId } : {});
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.homes.home!.serverUrl);
        const Screen = surface === 'runs' ? (await import('@/app/(app)/runs')).default
            : (await import('@/app/(app)/machines/[id]/[page]')).WorkspaceRouteBody;
        screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><AppPaneProvider><Screen /></AppPaneProvider></InjectedAuthProvider>);
        if (viewer) {
            const { ExecutionRunRow } = await import('@/components/sessions/runs/ExecutionRunRow');
            await vi.waitFor(() => expect(screen.findAllByType(ExecutionRunRow).length).toBeGreaterThan(0));
            return async () => {};
        }
        await vi.waitFor(() => expect(screen.findAllByProps({ accessibilityLabel: 'runs.stop.stopRunA11y' }).length,
            screen.getTextContent()).toBeGreaterThan(0));
        return async () => { await act(async () => {
            await screen.findAllByProps({ accessibilityLabel: 'runs.stop.stopRunA11y' })[0]!.props.onPress();
        }); };
    }

    it.each(['runs', 'machine', 'subagent'] as const)('keeps the Run visible without offering Stop to a viewer on %s', async surface => {
        shareWithGuest('m1', 'view');
        await mountStopSurface(surface, true);
        if (surface === 'subagent') {
            expect(screen.getTextContent()).toContain('Reviewer');
            expect(screen.findByTestId('session-subagent-actions:execution_run:run_1')).toBeNull();
        } else {
            expect(screen.findAllByProps({ accessibilityLabel: 'runs.stop.stopRunA11y' })).toHaveLength(0);
        }
    });

    it.each(['runs', 'machine', 'subagent'] as const)('refuses %s Stop through Action policy before transport or Session fallback', async surface => {
        await setActionPolicy(normalizeActionsSettingsV1({ v: 1, actions: {
            'execution.run.stop': { enabled: false, enabledPlacements: [], disabledSurfaces: [], disabledPlacements: [] },
        } }));
        const stop = await mountStopSurface(surface);
        const listsBeforeStop = calls(RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST).length;
        await stop();
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_STOP)).toEqual([]);
        await vi.waitFor(() => expect(vi.mocked(Modal.alert)).toHaveBeenCalledWith('common.error', 'actionConfirmations.turnedOffUnnamedMessage'));
        expect(calls(RPC_METHODS.STOP_SESSION)).toEqual([]);
        expect(calls(RPC_METHODS.KILL_SESSION)).toEqual([]);
        expect(vi.mocked(Modal.confirm)).not.toHaveBeenCalled();
        expect(calls(RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST)).toHaveLength(listsBeforeStop);
    });

    it.each(['runs', 'machine', 'subagent'] as const)('sends admitted %s Stop to the exact Session and Home', async surface => {
        const stop = await mountStopSurface(surface);
        await stop();
        await vi.waitFor(() => expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_STOP)).toHaveLength(1));
        expect(boundary.requests.filter(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STOP)).toEqual([
            { serverUrl: home.homes.home!.serverUrl, targetId: 's1', method: SESSION_RPC_METHODS.EXECUTION_RUN_STOP,
                payload: { runId: 'run_1' } },
        ]);
        expect(calls(RPC_METHODS.STOP_SESSION)).toEqual([]);
        expect(calls(RPC_METHODS.KILL_SESSION)).toEqual([]);
    });

    it('refreshes only the stopped Run Machine after admitted Runs Stop', async () => {
        machineIds = ['m1', 'm2'];
        await publishMachineInventoryForTest({ serverId, accountId: 'account-1' }, machineIds.map(id =>
            createHydratedPlainMachineFixture({ id, accountId: 'account-1', machine: { activeAt: Date.now() } })));
        const runLists = () => boundary.requests.filter(request => request.method === RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST);
        const stop = await mountStopSurface('runs');
        await vi.waitFor(() => expect(runLists().map(request => request.targetId).sort()).toEqual(['m1', 'm2']));
        const beforeStop = runLists().length;
        await stop();
        expect(boundary.requests.filter(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STOP)).toEqual([
            { serverUrl: home.homes.home!.serverUrl, targetId: 's1', method: SESSION_RPC_METHODS.EXECUTION_RUN_STOP,
                payload: { runId: 'run_1' } },
        ]);
        await vi.waitFor(() => expect(runLists().length).toBeGreaterThan(beforeStop));
        const refreshedMachines = runLists().slice(beforeStop).map(request => request.targetId);
        expect(refreshedMachines).toEqual(['m1']);
    });

    it.each(['runs', 'machine'] as const)('preserves %s explicit Session fallback after an issued Run Stop fails', async surface => {
        stopReply = async () => ({ ok: false, error: 'Unsupported response from session RPC' });
        vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
        await mountStopSurface(surface);
        let operation!: Promise<void>;
        await act(async () => {
            operation = screen.findAllByProps({ accessibilityLabel: 'runs.stop.stopRunA11y' })[0]!.props.onPress();
        });
        await vi.waitFor(() => expect(vi.mocked(Modal.alert)).toHaveBeenCalledWith('runs.stop.stopRunFailedTitle',
            'runs.stop.stopRunFailedBody', expect.any(Array)));
        await pressSessionStopRecovery();
        await operation;
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_STOP)).toHaveLength(1);
        expect(vi.mocked(Modal.confirm)).not.toHaveBeenCalled();
        // Both surfaces reach the real daemon Session-stop producer. A valid
        // stopped response must not fall through to a second runner stop.
        const method = RPC_METHODS.STOP_SESSION;
        await vi.waitFor(() => expect(calls(method)).toHaveLength(1));
        expect(boundary.requests.filter(request => request.method === method)).toEqual([
            { serverUrl: home.homes.home!.serverUrl, targetId: 'm1', method, payload: explicitSessionStopPayload },
        ]);
        expect(vi.mocked(Modal.alert).mock.calls.filter(([title]) => title === 'common.error')).toEqual([]);
        expect(calls(RPC_METHODS.KILL_SESSION)).toEqual([]);
    });

    it('retires a captured Runs Stop callback when its Home signs into another Account', async () => {
        await mountStopSurface('runs');
        const stop = screen.findAllByProps({ accessibilityLabel: 'runs.stop.stopRunA11y' })[0]!.props.onPress;
        await home.switchAccount('home', 'account-2');
        await act(async () => { await stop(); });
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_STOP)).toEqual([]);
        expect(calls(RPC_METHODS.STOP_SESSION)).toEqual([]);
        expect(vi.mocked(Modal.confirm)).not.toHaveBeenCalled();
    });

    it.each(['runs', 'machine'] as const)('withdraws %s issued Stop failure recovery when its Home Account retires', async surface => {
        let settle!: (result: unknown) => void;
        stopReply = () => new Promise(resolve => { settle = resolve; });
        await mountStopSurface(surface);
        const onPress = screen.findAllByProps({ accessibilityLabel: 'runs.stop.stopRunA11y' })[0]!.props.onPress;
        let operation!: Promise<void>;
        await act(async () => { operation = onPress(); });
        await vi.waitFor(() => expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_STOP)).toHaveLength(1));
        const frame = boundary.frames.find(frame => frame.event === SOCKET_RPC_EVENTS.CALL
            && frame.payload !== null && typeof frame.payload === 'object'
            && Reflect.get(frame.payload, 'method') === `s1:${SESSION_RPC_METHODS.EXECUTION_RUN_STOP}`);
        if (!frame || !frame.payload || typeof frame.payload !== 'object') throw new Error('Stop must reach the real Socket before retirement');
        const requestId = SocketRpcRequestIdSchema.parse(Reflect.get(frame.payload, 'requestId'));
        expect(isWithdrawn(requestId)).toBe(false);
        await act(async () => { await home.switchAccount('home', 'account-2'); await operation; });
        expect(isWithdrawn(requestId)).toBe(true);
        expect(vi.mocked(Modal.confirm)).not.toHaveBeenCalled();
        expect(vi.mocked(Modal.alert)).not.toHaveBeenCalled();
        expect(calls(RPC_METHODS.STOP_SESSION)).toEqual([]);
        await act(async () => settle({ ok: false, error: 'The retired Run Stop was not confirmed', errorCode: 'rpc_timeout' }));
        expect(vi.mocked(Modal.confirm)).not.toHaveBeenCalled();
        expect(calls(RPC_METHODS.STOP_SESSION)).toEqual([]);
    });
});

function sessionStopRecovery() {
    const recovery = vi.mocked(Modal.alert).mock.calls.find(([title]) => title === 'runs.stop.stopRunFailedTitle');
    const stop = recovery?.[2]?.find(button => button.text === 'runs.stop.stopSession');
    expect(stop?.onPress).toBeTypeOf('function');
    return stop!.onPress!;
}
async function pressSessionStopRecovery() {
    await act(async () => { await sessionStopRecovery()(); });
}

describe('Session Stop fallback Action policy', () => {
    const cases = (['runs', 'details', 'machine'] as const).flatMap(surface => [
        { surface, policy: 'Off', stops: 0, stopStatus: 'stopped' },
        { surface, policy: 'Ask rejected', stops: 0, stopStatus: 'stopped' },
        { surface, policy: 'Ask approved', stops: 1, stopStatus: 'stopped' },
        { surface, policy: 'Allowed', stops: 1, stopStatus: 'stopped' },
        { surface, policy: 'Allowed pending', stops: 1, stopStatus: 'requested' },
    ]);
    it.each(cases)('honors $policy for the $surface Session fallback after an issued Run Stop fails', async ({ surface, policy, stops, stopStatus }) => {
        await setActionPolicy(normalizeActionsSettingsV1({ v: 1, actions: { 'session.stop': policy === 'Off'
            ? { enabled: false } : policy.startsWith('Ask') ? { approvalRequiredSurfaces: ['ui'] } : {} } }));
        stopReply = async () => ({ ok: false, error: 'Not confirmed', errorCode: 'rpc_timeout' });
        vi.mocked(Modal.confirm).mockResolvedValue(policy !== 'Ask rejected');
        // An in-place Ask is the native confirmation: a plain confirm, or the review card that carries the
        // Action's facts. Answer whichever the presenter chooses and count them as one confirmation.
        const reviews: string[] = [];
        const present = vi.mocked(Modal.show).getMockImplementation()!;
        const reviewPresentation = vi.mocked(Modal.show).mockImplementation(config => {
            const id = present(config);
            const props = config.props;
            if (config.chrome?.testID === 'actions.confirmation-review.modal' && props
                && typeof props === 'object' && 'onAnswer' in props && typeof props.onAnswer === 'function') {
                reviews.push('actionId' in props && typeof props.actionId === 'string' ? props.actionId : '');
                props.onAnswer(policy !== 'Ask rejected');
                Modal.hide(id);
            }
            return id;
        });
        onTestFinished(() => { reviewPresentation.mockImplementation(present); });
        const confirmations = () => vi.mocked(Modal.confirm).mock.calls.length + reviews.length;
        const original = boundary.call.getMockImplementation()!;
        boundary.call.mockImplementation(async (method, input) => method === RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST
            ? daemonRunListReply()
            : method === RPC_METHODS.STOP_SESSION ? StopSessionResultSchema.parse({ status: stopStatus })
            : original(method, input));
        let operation: Promise<void> | undefined;
        if (surface !== 'details') {
            const { router } = await import('expo-router');
            router.setParams(surface === 'machine' ? { id: 'm1', page: 'runs', serverId } : {});
            const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
            const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
            const credentials = await TokenStorage.getCredentialsForServerUrl(home.homes.home!.serverUrl);
            const Runs = surface === 'runs' ? (await import('@/app/(app)/runs')).default
                : (await import('@/app/(app)/machines/[id]/[page]')).WorkspaceRouteBody;
            screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><AppPaneProvider><Runs /></AppPaneProvider></InjectedAuthProvider>);
            await vi.waitFor(() => expect(screen.findAllByProps({ accessibilityLabel: 'runs.stop.stopRunA11y' }).length).toBeGreaterThan(0));
            await act(async () => { operation = screen.findAllByProps({ accessibilityLabel: 'runs.stop.stopRunA11y' })[0]!.props.onPress(); });
            await vi.waitFor(() => expect(vi.mocked(Modal.alert)).toHaveBeenCalledWith('runs.stop.stopRunFailedTitle',
                'runs.stop.stopRunFailedBody', expect.any(Array)));
        } else {
            await mount(); await loaded(); await menu(); await screen.pressByTestIdAsync('session-run-details-stop');
            await vi.waitFor(() => expect(screen.findByTestId('session-run-details-stop-failed')).not.toBeNull());
        }
        expect(calls(SESSION_RPC_METHODS.EXECUTION_RUN_STOP)).toHaveLength(1);
        expect(calls(RPC_METHODS.STOP_SESSION)).toEqual([]);
        expect(confirmations()).toBe(0);
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        const fallback = surface !== 'details' ? sessionStopRecovery()
            : screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'session-run-details-stop-failed')!.props.secondaryAction.onPress;
        let fallbackOperation!: Promise<void>;
        await act(async () => { fallbackOperation = Promise.resolve(fallback()); });
        await act(async () => { await fallbackOperation; });
        if (operation) await act(async () => { await operation; });
        expect(calls(RPC_METHODS.STOP_SESSION)).toHaveLength(stops);
        expect(confirmations()).toBe(policy.startsWith('Ask') ? 1 : 0);
        expect(reviews.every(actionId => actionId === 'session.stop')).toBe(true);
        if (policy === 'Off') expect(vi.mocked(Modal.alert)).toHaveBeenCalledWith('common.error', 'actionConfirmations.turnedOffUnnamedMessage');
        if (stops) expect(boundary.requests.filter(request => request.method === RPC_METHODS.STOP_SESSION)).toEqual([
            { serverUrl: home.homes.home!.serverUrl, targetId: 'm1', method: RPC_METHODS.STOP_SESSION, payload: explicitSessionStopPayload },
        ]);
        if (stops) expect(vi.mocked(Modal.alert).mock.calls.filter(([title]) => title === 'common.error')).toEqual([]);
        expect(calls(RPC_METHODS.KILL_SESSION)).toEqual([]);
    });
});

describe('Session Stop fallback custody', () => {
    const cases = (['runs', 'details'] as const).flatMap(surface => (['daemon', 'runner'] as const).map(transport => ({ surface, transport })));
    it.each(cases)('retires the $surface fallback observer without retracting its issued $transport Session Stop', async ({ surface, transport }) => {
        stopReply = async () => ({ ok: false, error: 'Not confirmed', errorCode: 'rpc_timeout' });
        vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
        let settle!: (result: unknown) => void;
        const stopMethod = transport === 'daemon' ? RPC_METHODS.STOP_SESSION : RPC_METHODS.KILL_SESSION;
        const stopTarget = transport === 'daemon' ? 'm1' : 's1';
        const original = boundary.call.getMockImplementation()!;
        boundary.call.mockImplementation(async (method, input) => method === stopMethod
            ? new Promise(resolve => { settle = resolve; }) : method === RPC_METHODS.STOP_SESSION
                ? StopSessionResultSchema.parse({ status: 'not_found' }) : method === RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST
                ? daemonRunListReply()
                : original(method, input));
        if (surface === 'runs') {
            const { router } = await import('expo-router');
            router.setParams({});
            const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
            const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
            const credentials = await TokenStorage.getCredentialsForServerUrl(home.homes.home!.serverUrl);
            const Runs = (await import('@/app/(app)/runs')).default;
            screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><AppPaneProvider><Runs /></AppPaneProvider></InjectedAuthProvider>);
            await vi.waitFor(() => expect(screen.findAllByProps({ accessibilityLabel: 'runs.stop.stopRunA11y' }).length).toBeGreaterThan(0));
        } else {
            await mount(); await loaded(); await menu(); await screen.pressByTestIdAsync('session-run-details-stop');
            await vi.waitFor(() => expect(screen.findByTestId('session-run-details-stop-failed')).not.toBeNull());
        }
        let settled = false;
        let operation!: Promise<void>;
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        await act(async () => {
            const onPress = surface === 'runs'
                ? screen.findAllByProps({ accessibilityLabel: 'runs.stop.stopRunA11y' })[0]!.props.onPress
                : screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'session-run-details-stop-failed')!.props.secondaryAction.onPress;
            operation = Promise.resolve(onPress()).finally(() => { settled = true; });
        });
        if (surface === 'runs') {
            await vi.waitFor(() => expect(vi.mocked(Modal.alert)).toHaveBeenCalledWith('runs.stop.stopRunFailedTitle',
                'runs.stop.stopRunFailedBody', expect.any(Array)));
            await pressSessionStopRecovery();
        }
        await vi.waitFor(() => expect(calls(stopMethod)).toHaveLength(1));
        const issued = boundary.frames.find(frame => frame.event === SOCKET_RPC_EVENTS.CALL
            && frame.payload !== null && typeof frame.payload === 'object'
            && Reflect.get(frame.payload, 'method') === `${stopTarget}:${stopMethod}`);
        if (!issued?.payload || typeof issued.payload !== 'object') throw new Error('Missing issued Session Stop');
        try {
            await screen.unmount();
            await vi.waitFor(() => expect(settled).toBe(true));
            const requestId = SocketRpcRequestIdSchema.parse(Reflect.get(issued.payload, 'requestId'));
            expect(isWithdrawn(requestId)).toBe(false);
            await home.switchAccount('home', 'account-2');
            await vi.waitFor(() => expect(isWithdrawn(requestId)).toBe(true));
            expect(vi.mocked(Modal.alert).mock.calls.filter(([title]) => title === 'common.error')).toEqual([]);
            expect(calls(RPC_METHODS.STOP_SESSION)).toHaveLength(1);
            expect(calls(RPC_METHODS.KILL_SESSION)).toHaveLength(transport === 'runner' ? 1 : 0);
        } finally { await act(async () => settle({ status: 'stopped' })); await operation; }
    });
});

describe('Teammate command Action admission', () => {
    beforeEach(() => vi.mocked(Modal.alert).mockClear());
    it('delivers an Action-authored shutdown through the real scoped input sender', async () => {
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const execute = createFrontDoorActionExecute();
        const result = await execute('session.message.send', { sessionId: 's1', kind: 'sessionSubagentCommand',
            command: { kind: 'agent_team_member_delete', teamId: 'qa-team', memberId: 'alpha@qa-team', memberLabel: 'alpha' },
            localId: 'shutdown-action-1' }, { serverId, expectedAccountId: 'account-1', surface: 'ui',
            authority: 'present_user', actionCaller: { kind: 'host' } });
        expect(result).toMatchObject({ ok: true, result: { status: 'accepted', localId: 'shutdown-action-1' } });
        // The Session's Machine words the command for the Agent; the App hands it over unchanged.
        expect(sentMessages).toHaveLength(1);
        expect(sentMessages[0]).toMatchObject({ sessionId: 's1', kind: 'sessionSubagentCommand', localId: 'shutdown-action-1',
            command: { kind: 'agent_team_member_delete', teamId: 'qa-team', memberId: 'alpha@qa-team', memberLabel: 'alpha' } });
    });
    async function mountCommandSurface(surface: 'member' | 'team') {
        const { SessionSubagentRow } = await import('@/components/sessions/agents/list/SessionSubagentRow');
        const { SessionSubagentGroup } = await import('@/components/sessions/agents/list/SessionSubagentGroup');
        const row: React.ComponentProps<typeof SessionSubagentRow>['row'] = {
            subagent: { id: 'agent_team_member:qa-team:alpha', kind: 'agent_team_member', status: 'running',
                display: { title: 'alpha', groupKey: 'qa-team', groupLabel: 'qa-team' },
                transcript: { toolMessageRouteId: 'message_2', sidechainId: 'toolu_2', toolId: 'toolu_2' },
                recipient: { kind: 'agent_team_member', teamId: 'qa-team', memberId: 'alpha@qa-team', memberLabel: 'alpha' },
                capabilities: { canOpen: true, canSend: true, canStop: false, canLaunchChild: false,
                    canDelete: true, canOpenAdvancedRun: false }, timestamps: {} },
            entry: { id: 'agent_team_member:qa-team:alpha', kind: 'agent_team_member', status: 'running', title: 'alpha',
                metaDetail: null, startedAtMs: null, endedAtMs: null, provenance: 'local', detailState: 'loaded',
                parentId: null, runId: null, sidechainId: 'toolu_2', subagentId: 'agent_team_member:qa-team:alpha', attentionKinds: [] },
        };
        screen = await renderScreen(surface === 'member'
            ? <SessionSubagentRow sessionId="s1" serverId={serverId} row={row} onPress={() => {}}
                onOpenFull={null} />
            : <SessionSubagentGroup sessionId="s1" serverId={serverId} label="qa-team" rows={[row]}
                activityPreviewById={new Map()} onOpenPreview={() => {}} readFullPress={() => null} />);
        return async () => { await act(async () => {
            const menu = surface === 'member'
                ? screen.findByTestId('session-subagent-actions:agent_team_member:qa-team:alpha')!
                : screen.findByType(DropdownMenu);
            menu.props.onSelect(surface === 'member' ? 'delete' : 'delete-team');
        }); };
    }
    it.each(['member', 'team'] as const)('refuses %s shutdown through Action policy before input delivery', async surface => {
        const send = await mountCommandSurface(surface);
        await send();
        await vi.waitFor(() => expect(vi.mocked(Modal.alert)).toHaveBeenCalledWith('common.error', 'actionConfirmations.turnedOffUnnamedMessage'));
        expect(sentMessages).toEqual([]);
        expect(boundary.messages).toEqual([]);
    });
    it.each(['member', 'team'] as const)('delivers admitted %s shutdown as its exact command', async surface => {
        const send = await mountCommandSurface(surface);
        await send();
        await vi.waitFor(() => expect(sentMessages, JSON.stringify(vi.mocked(Modal.alert).mock.calls)).toHaveLength(1));
        const request = home.requests.find(({ method, path }) => method === 'POST' && path === '/v1/actions/session.message.send')!;
        expect(request.home).toBe('home');
        expect(request.accountId).toBe('account-1');
        expect(sentMessages[0]).toMatchObject({ sessionId: 's1', kind: 'sessionSubagentCommand', command: surface === 'member'
            ? { kind: 'agent_team_member_delete', teamId: 'qa-team', memberId: 'alpha@qa-team', memberLabel: 'alpha' }
            : { kind: 'agent_team_delete', teamId: 'qa-team' } });
        expect(vi.mocked(Modal.alert)).not.toHaveBeenCalled();
    });
});
