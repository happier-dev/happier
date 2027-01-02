import React from 'react';
import 'fake-indexeddb/auto';
import { normalizeActionsSettingsV1, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { buildSessionMessageReactionsPathV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import { Modal } from '@/modal';
import { parseToken } from '@/utils/auth/parseToken';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { flushSessionDraft, writeNewSessionDraft, getSessionDraftSnapshot, resetSessionDraftRepositoryForTests } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { SESSION_DRAFT_ROUTE_MUTATE } from '@happier-dev/protocol/drafts/sessionDrafts';
import { SESSION_DRAFT_V2_ROUTE_MUTATE, SessionDraftMutateRequestV2Schema } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { invokeTestInstanceHandler, renderScreen as renderFixtureScreen } from '@/dev/testkit/render/renderScreen';
import { installBrowserClipboardBoundary } from '@/dev/testkit';
import { SessionFollowInputV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { renderWorkerUpdatePromptBlockV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import type { WorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { buildProtectedSessionInputTextRecordV1, buildTrustedHostSessionInputAdmissionV1, SESSION_INPUT_AUTHORITY_META_KEY, SessionInputRequestV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { PendingMessage, DiscardedPendingMessage, Session } from '@/sync/domains/state/storageTypes';
import { normalizePendingDeliveryStatusV1, type PendingDeliveryFailureCauseV1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { projectSessionRuntimeIssueMetadataV1, projectSessionRuntimeIssueForRecipientV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueMetadataV1';
import { HOME_PICTURE_UPLOAD_IDS_META_KEY } from '@happier-dev/protocol/sessions/messages/homePictureUploadIdsV1';
import { t } from '@/text';
import { formatMoment } from '@/utils/datetime/formatMoment';
import { resolvePendingMessagesPresentationByRecipient } from './pendingMessageVisualState';
import { PENDING_MESSAGE_ACTION_ROW_HEIGHT_PX, resolvePendingQueueHeadMaxHeightPx } from './pendingQueueContentClipping';
import { writeSessionExplicitStopV1ToMetadata } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { wrapWithSessionTranscriptSource } from '@/dev/testkit/sessionTranscriptSource';
import { storage } from '@/sync/domains/state/storage';
import { fetchAndApplyPendingMessagesV2 } from '@/sync/engine/pending/pendingQueueV2';
import { buildLocalOutboundAccountActor } from '@/sync/domains/messages/outgoingUserMessage';
import { loadPendingOutboxForSession, removePendingOutboxMessage } from '@/sync/domains/state/pendingOutboxPersistence';
import { clearPersistenceStorage, getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { LOCAL_SETTINGS_STORAGE_KEY } from '@/sync/domains/state/persistenceStorageKeys';
import { createDiscardedPendingMessageFixture, createPendingMessageFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { COMPOSER_EXPRESSION_ATTACHMENT_V1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { settingsParse } from '@/sync/domains/settings/settings';
import { standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { serveSessionActionHome } from '@/dev/testkit/harness/sessionActionHome';
import { createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture, createPlainSharedMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { PendingResetStartSetResultV1Schema, PendingRequestedActionV1Schema } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';

import { TRANSCRIPT_MARKDOWN_TEXT_STYLES } from '@/components/sessions/transcript/transcriptMarkdownTypography';
import { SessionManagedRunContext, type SessionManagedRunPresentation } from './ManagedRunTranscriptSurface';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { SessionDeliveryFailureContext, type SessionDeliveryFailureLine } from './sessionDeliveryFailureContext';
import { VisibleUsageLimitFailureContext } from '@/components/sessions/usageLimitRecovery/VisibleUsageLimitFailureContext';

/** The transcript body line height here: the test host's primary pointer is precise (no touch), as on desktop web. */
const LINE_PX = TRANSCRIPT_MARKDOWN_TEXT_STYLES.precise.lineHeight;
/** The head stays fully visible; the collapsed backlog scrolls in the compact strip beneath it. */
// Web paints the head's status and action strip, which the head bound holds with its lines.
const QUEUE_CAP_PX = resolvePendingQueueHeadMaxHeightPx(LINE_PX, PENDING_MESSAGE_ACTION_ROW_HEIGHT_PX) + 80;


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

async function loadPendingMessagesTranscriptBlock() {
    return PendingMessagesTranscriptBlockAtHome;
}

/** Every product host renders the block at its Session's exact Home; unnamed renders use the active one. */
function PendingMessagesTranscriptBlockAtHome(props: React.ComponentProps<typeof PendingMessagesTranscriptBlockComponent>) {
    return React.createElement(PendingMessagesTranscriptBlockComponent, { serverId: homeA, ...props });
}

/** The retained identity, exact Home and requester reach the real HTTP mutation once. */
function pendingPath(localId: string, sessionId = 's1', targetExecutionRunId?: string) {
    const queue = `/v2/sessions/${encodeURIComponent(sessionId)}`
        + (targetExecutionRunId ? `/execution-runs/${encodeURIComponent(targetExecutionRunId)}` : '') + '/pending';
    return `${queue}/${encodeURIComponent(localId)}`;
}

async function expectPendingMutation(operation: string, localId: string, sessionId = 's1', serverId = homeA,
    targetExecutionRunId?: string) {
    const key = serverId === homeA ? 'a' : 'b';
    await vi.waitFor(() => expect(pendingWrites).toContainEqual(expect.objectContaining({ home: key, accountId: `account-${key}`,
        method: 'POST', path: `${pendingPath(localId, sessionId, targetExecutionRunId)}/${operation}` })));
}

async function expectSendNowAction(input: Readonly<{ localId: string; deliveryIntent: 'steer_now' | 'interrupt_and_send';
    targetExecutionRunId?: string }>, sessionId = 's1', serverId = homeA) {
    const key = serverId === homeA ? 'a' : 'b';
    await vi.waitFor(() => expect(pendingWrites, JSON.stringify({ alerts: modalAlert.mock.calls,
        approvals: vi.mocked(Modal.show).mock.calls, requests: home.requests.map(({ method, path }) => ({ method, path })) })).toContainEqual(expect.objectContaining({ home: key, accountId: `account-${key}`,
        method: 'PATCH', path: `${pendingPath(input.localId, sessionId, input.targetExecutionRunId)}/action`,
        body: { requestedAction: { v: 1, kind: input.deliveryIntent === 'steer_now' ? 'steer_now' : 'send_now' } } })));
}

const pendingOrganizeMode = vi.hoisted(() => ({ active: false }));
vi.mock('./PendingMessagesDragReorderList', () => ({
    PendingMessagesDragReorderList: (props: any) => {
        const children = Array.isArray(props.messages)
            ? props.messages.map((m: any, index: number) =>
                props.renderItem({
                    message: m,
                    index,
                    isDragging: false,
                    isOrganizing: pendingOrganizeMode.active,
                    renderDragHandle: ({ testID, accessibilityLabel }: { testID?: string; accessibilityLabel?: string }) => React.createElement('View', { testID, accessibilityLabel }),
                }),
            )
            : null;
        return React.createElement('PendingMessagesDragReorderList', props,
            React.createElement('ScrollView', { ...props.scroll, testID: 'pendingMessages.scroll' }, children, props.footer));
    },
}));

const navigation = vi.hoisted(() => ({ pushes: [] as unknown[] }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push: route => navigation.pushes.push(route) } }).module;
});

const modalConfirm = vi.fn();
const modalAlert = vi.fn();
const modalPrompt = vi.fn();
const writeClipboardText = vi.fn(async (_value: string) => {});
// The window size the device-type owner reads (Dimensions is the platform boundary); a phone is 390 wide.
const windowSize = vi.hoisted(() => ({ width: 1280, height: 900 }));

let home: Awaited<ReturnType<typeof serveSessionActionHome>>;
let homeA: string;
let homeB: string;
let launchDraftId: string | null;
const initialStorage = storage.getState();
const servedSessions = new Map<string, Session>();
type SessionRpcRequest = { serverUrl: string | undefined; accountId: string | null; method: string; params: unknown };
const sessionRpcRequests: SessionRpcRequest[] = [];
let sessionRpcResponse: unknown;
let storedMessageResponse: (() => Response) | null = null;
let pendingResponse: ((request: Parameters<NonNullable<Parameters<typeof serveSessionActionHome>[0]>['route']>[0]) => Response | Promise<Response> | undefined) | null = null;
const pendingWrites: Array<{ home: string; accountId: string | null; method: string; path: string; body: unknown }> = [];

let actionPolicy = createAllowedActionPolicy();
let pendingProtocolVersion = 3;
let reactionWakeStatus: 'already_delivered' | undefined;
let waitingInputMachine: ReturnType<typeof createPlainSharedMachineRowFixture> | null = null;
function createAllowedActionPolicy() {
    return normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
        'session.pending.sendNow': ['ui'], 'session.pending.requeue': ['ui'],
        'session.pending.withdraw': ['ui'], 'session.pending.markHandled': ['ui'],
        'session.pending.dismiss': ['ui'], 'session.pending.sendAsNew': ['ui'],
        'session.terminalComposer.clear': ['ui'], 'session.pendingInput.interruptAndRun': ['ui'],
    } });
}
function requireFixtureApproval(actionId: ActionId) {
    actionPolicy = setActionApprovalOverride({ settings: actionPolicy, actionId, surface: 'ui', approvalRequired: true });
    home.replaceAccountSettings('a', { settings: { ...settingValues, actionsSettingsV1: actionPolicy }, version: 2 });
}

let sessionValue: any = null;
let settingValues: Record<string, unknown> = {};

/** Publish inputs through the store before mounting or updating the real consumer. */
async function renderScreen(element: Parameters<typeof renderFixtureScreen>[0], wrap = (child: typeof element) => child) {
    async function publishInputs(next: typeof element) {
        const visit = (node: React.ReactNode): void => {
            if (!React.isValidElement(node)) return;
            const props = node.props as Readonly<{ sessionId?: string; serverId?: string;
                pendingMessages?: readonly PendingMessage[]; discardedMessages?: readonly DiscardedPendingMessage[];
                children?: React.ReactNode }>;
            if (props.sessionId && props.pendingMessages && props.discardedMessages) {
                const defaults = createSessionFixture();
                const session = createSessionFixture({ activeAt: sessionValue?.active ? Date.now() : defaults.activeAt, ...sessionValue,
                    metadata: { ...defaults.metadata, version: '999.0.0', ...sessionValue?.metadata },
                    id: props.sessionId, serverId: props.serverId ?? homeA });
                servedSessions.set(`${session.serverId}:${session.id}`, session);
                storage.getState().applySessions([session]);
                storage.getState().applyPendingSnapshot(props.sessionId, {
                    messages: [...props.pendingMessages], discarded: [...props.discardedMessages],
                });
            }
            React.Children.forEach(props.children, visit);
        };
        await act(async () => {
            storage.getState().applySettings(settingsParse({ ...settingValues, actionsSettingsV1: actionPolicy }), 1);
            visit(next);
        });
    }
    await publishInputs(element);
    const screen = await renderFixtureScreen(wrap(element));
    return {
        ...screen,
        get root() { return screen.root; },
        async update(next: typeof element) {
            await publishInputs(next);
            await screen.update(wrap(next));
        },
    };
}


vi.mock('@/modal', async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({
            spies: {
                confirm: (...args: any[]) => modalConfirm(...args),
                alert: (...args: any[]) => modalAlert(...args),
                prompt: (...args: any[]) => modalPrompt(...args),
            },
        }).module;
    });

vi.mock('react-native', async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock(
            {
                View: 'View',
                Text: 'Text',
                Pressable: 'Pressable',
                ScrollView: 'ScrollView',
                ActivityIndicator: 'ActivityIndicator',
                Platform: {
                    OS: 'web',
                    select: (value: any) => value?.web ?? value?.default,
                },
                Dimensions: {
                    get: () => ({ ...windowSize, scale: 1, fontScale: 1 }),
                    addEventListener: () => ({ remove: () => {} }),
                },
            }
        );
    });

vi.mock('react-native-unistyles', async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock({
            theme: {
                colors: {
                    textSecondary: '#666',
                    surfaceHighest: '#eee',
                    surfacePressedOverlay: '#eee',
                    input: { background: '#fff' },
                    button: {
                        // Match app theme shape: secondary has tint but no background.
                        secondary: { tint: '#000' },
                    },
                    box: {
                        // Match app theme shape: error (not danger).
                        error: { background: '#fdd', text: '#a00' },
                    },
                    textDestructive: '#a00',
                    textLink: '#00f',
                    userMessageBackground: '#eee',
                    userMessageText: '#000',
                },
            },
        });
    });

vi.mock('@expo/vector-icons', async () => ({
        Ionicons: 'Ionicons',
    }));

// Install the suite's boundary fixtures before import, and charge cold transforms to collection.
const { PendingMessagesTranscriptBlock: PendingMessagesTranscriptBlockComponent } = await import('./PendingMessagesTranscriptBlock');
const { useSessionResumeRequestListener } = await import('@/components/sessions/model/sessionResumeRequests');
await import('@/components/approvals/ActionConfirmationReview');

vi.mock('@/components/markdown/MarkdownView', () => ({
    MarkdownView: 'MarkdownView',
}));

vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: any) => {
        const trigger = typeof props.trigger === 'function'
            ? props.trigger({
                open: props.open,
                toggle: () => props.onOpenChange(!props.open),
                openMenu: () => props.onOpenChange(true),
                closeMenu: () => props.onOpenChange(false),
                selectedItem: null,
            })
            : props.trigger ?? null;
        const items = props.open
            ? props.items.map((item: any) => React.createElement(
                'DropdownMenuItem',
                {
                    key: item.id,
                    testID: item.testID,
                    accessibilityRole: 'button',
                    accessibilityLabel: item.title,
                    disabled: item.disabled,
                    onPress: () => {
                        if (!item.disabled) props.onSelect(item.id);
                    },
                },
                item.title,
            ))
            : null;
        return React.createElement('DropdownMenu', {
            open: props.open,
            popoverAnchor: props.popoverAnchor,
            placement: props.placement,
            matchTriggerWidth: props.matchTriggerWidth,
        }, trigger, items);
    },
}));

vi.mock('@/components/ui/scroll/ScrollEdgeFades', () => ({
    ScrollEdgeFades: () => null,
}));

vi.mock('@/components/ui/scroll/ScrollEdgeIndicators', () => ({
    ScrollEdgeIndicators: () => null,
}));

vi.mock('@/components/ui/scroll/useScrollEdgeFades', () => ({
    useScrollEdgeFades: () => ({
        canScrollX: false,
        canScrollY: false,
        visibility: { top: false, bottom: false, left: false, right: false },
        onViewportLayout: () => {},
        onContentSizeChange: () => {},
        onScroll: () => {},
    }),
}));

vi.mock('@/components/ui/layout/layout', () => ({
    layout: { maxWidth: 800, headerMaxWidth: 800 },
    useLayoutMaxWidth: () => 800,
    useLayoutMaxWidthStyle: () => ({ maxWidth: 800 }),
}));

describe('PendingMessagesTranscriptBlock', () => {
    beforeEach(async () => {
        storage.setState(initialStorage, true);
        servedSessions.clear();
        pendingWrites.length = 0;
        launchDraftId = null;
        sessionRpcRequests.length = 0;
        sessionRpcResponse = undefined;
        pendingResponse = null;
        storedMessageResponse = null;
        resetServerFeaturesClientForTests();
        resetSessionDraftRepositoryForTests();
        navigation.pushes.length = 0;
        actionPolicy = createAllowedActionPolicy();
        pendingProtocolVersion = 3;
        reactionWakeStatus = undefined;
        waitingInputMachine = null;
        installDisconnectedServerSocketBoundary((socket, serverUrl) => {
            socket.connect = vi.fn(() => { socket.connected = true;
                for (const listener of socket.listeners('connect')) listener(); return socket; });
            vi.spyOn(socket, 'timeout').mockReturnValue(socket);
            vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event, payload) => {
                if (event !== 'rpc-call') return { v: 1, ok: true, admittedSessionIds: [] };
                if (!payload || typeof payload !== 'object' || !('method' in payload)
                    || typeof payload.method !== 'string' || !('params' in payload)) throw new Error('Malformed Session RPC fixture request');
                const accountId = typeof socket.auth === 'object' && typeof socket.auth.token === 'string'
                    ? parseToken(socket.auth.token) : null;
                sessionRpcRequests.push({ serverUrl, accountId, method: payload.method, params: payload.params });
                return { ok: true, result: sessionRpcResponse ?? (payload.method.endsWith(SESSION_RPC_METHODS.SESSION_TERMINAL_COMPOSER_CLEAR)
                    ? { ok: true, status: 'cleared', sessionId: 's1' }
                    : { ok: true, status: 'interrupted', sessionId: 's1', localId: 'p-delivering' }) };
            });
        });
        home = await serveSessionActionHome({
            homes: [
                { key: 'b', serverUrl: 'https://pending-b.example.test', accountId: 'account-b', currentAccount: true, settings: { actionsSettingsV1: actionPolicy } },
                { key: 'a', serverUrl: 'https://pending-a.example.test', accountId: 'account-a', currentAccount: true, settings: { actionsSettingsV1: actionPolicy } },
            ],
            route: async request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
                    const baseline = createRootLayoutFeaturesResponse();
                    const features = createRootLayoutFeaturesResponse({ capabilities: {
                        session: { ...baseline.capabilities.session, pendingInput: { protocolVersion: pendingProtocolVersion } },
                    } });
                    tryWriteServerEnabledBitInPlace(features, 'sessions.drafts', true);
                    return Response.json(features);
                }
                if (launchDraftId && request.home === 'a' && request.method === 'POST'
                    && (request.path === SESSION_DRAFT_ROUTE_MUTATE || request.path === SESSION_DRAFT_V2_ROUTE_MUTATE)) {
                    const { address, content } = SessionDraftMutateRequestV2Schema.parse(request.body);
                    if (address.kind === 'newSession' && address.draftId === launchDraftId) {
                        return Response.json({ status: 'updated', record: {
                            address, content, revision: 1, createdAt: 1, updatedAt: 1,
                        } });
                    }
                }
                const targetHome = home?.homes[request.home]?.id;
                const waitingMachine = request.home === 'a' ? waitingInputMachine : null;
                if (request.method === 'GET' && request.path === '/v1/machines' && waitingMachine) {
                    return Response.json([waitingMachine]);
                }
                if (request.method === 'POST' && request.path === '/v1/machines/read-batch') {
                    return createMachineReadBatchResponseFixture(request.body, machineId => {
                        if (waitingMachine?.id === machineId) return waitingMachine;
                        const session = [...servedSessions.values()].find(session => session.serverId === targetHome
                            && session.metadata?.machineId === machineId);
                        return session && request.accountId ? createPlainMachineRowFixture({ id: machineId, accountId: request.accountId }) : null;
                    });
                }
                const byId = /^\/v2\/sessions\/([^/]+)$/.exec(request.path);
                if (request.method === 'GET' && byId && byId[1] !== 'active') {
                    const session = servedSessions.get(`${targetHome}:${decodeURIComponent(byId[1]!)}`);
                    return session ? Response.json(createPlainSessionByIdResponseFixture(session))
                        : Response.json({ error: 'not_found' }, { status: 404 });
                }
                const turns = /^\/v1\/sessions\/([^/]+)\/turns$/.exec(request.path);
                if (request.method === 'GET' && turns) return Response.json({
                    v: 1, sessionId: decodeURIComponent(turns[1]!), updatedAt: 1, turns: [],
                });
                if (request.method === 'PUT' && request.path === buildSessionMessageReactionsPathV1('s1', 'committed-1')) {
                    return Response.json({ facts: [], wakeStatus: reactionWakeStatus });
                }
                if (request.method === 'GET' && request.path.includes('/messages/by-local-id/')) return storedMessageResponse?.()
                    ?? Response.json({ error: 'Message not found' }, { status: 404 });
                if (request.path.includes('/pending')) {
                    if (request.method === 'GET') return await pendingResponse?.(request) ?? Response.json({ pending: [] });
                    pendingWrites.push(request);
                    const response = await pendingResponse?.(request);
                    if (response) return response;
                    if (request.path.endsWith('/action')) {
                        const body = request.body as { requestedAction: unknown };
                        const requestedAction = PendingRequestedActionV1Schema.parse(body.requestedAction);
                        return Response.json(PendingResetStartSetResultV1Schema.parse({ didUpdate: true, requestedAction }));
                    }
                    if (request.path.endsWith('/withdraw')) return Response.json({ ok: true, outcome: 'removed' });
                    if (request.path.endsWith('/send-as-new')) return Response.json({ ok: true, newLocalId: 'replacement' });
                    return Response.json({ ok: true });
                }
                return undefined;
            },
        });
        homeA = home.homes.a!.id;
        homeB = home.homes.b!.id;

        modalConfirm.mockReset();
        vi.mocked(Modal.show).mockClear();
        modalAlert.mockReset();
        modalPrompt.mockReset();
        // The row actions act for the viewer's exact Account; the real store owns the active scope.
        (await import('@/sync/domains/state/storageStore')).storage.getState()
            .activateProfileScope({ serverId: homeA, accountId: 'account-a' });
        writeClipboardText.mockReset();
        writeClipboardText.mockResolvedValue(undefined);
        installBrowserClipboardBoundary(writeClipboardText);
        sessionValue = null;
        settingValues = {};
    });

    afterEach(async () => {
        await standardCleanup();
        await home.dispose();
        storage.setState(initialStorage, true);
    });

    function flattenStyle(style: any): Record<string, any> {
        if (!style) return {};
        if (Array.isArray(style)) {
            return style.reduce((acc, item) => Object.assign(acc, flattenStyle(item)), {} as Record<string, any>);
        }
        if (typeof style === 'object') return style as Record<string, any>;
        return {};
    }

    async function hoverPendingMessageRow(screen: Awaited<ReturnType<typeof renderScreen>>, messageId: string) {
        const row = screen.findByTestId(`pendingMessages.row:${messageId}`);
        expect(row).toBeTruthy();
        await act(async () => {
            invokeTestInstanceHandler(row, 'onPointerEnter', undefined, `pendingMessages.row:${messageId}`);
        });
    }

    async function hoverDiscardedMessageRow(screen: Awaited<ReturnType<typeof renderScreen>>, messageId: string) {
        const row = screen.findByTestId(`pendingMessages.discarded.row:${messageId}`);
        expect(row).toBeTruthy();
        await act(async () => {
            invokeTestInstanceHandler(row, 'onPointerEnter', undefined, `pendingMessages.discarded.row:${messageId}`);
        });
    }

    function createFreshSteerCapableSession(): Record<string, unknown> {
        return {
            active: true,
            activeAt: Date.now(),
            thinking: true,
            thinkingAt: Date.now(),
            presence: 'online',
            agentStateVersion: 1,
            agentState: { controlledByUser: false, capabilities: { inFlightSteer: true } },
        };
    }

    function queuedMessage(id: string, createdAt: number): PendingMessage {
        return {
            id,
            localId: id,
            text: `command-${id}`,
            displayText: undefined,
            createdAt,
            updatedAt: createdAt,
            rawRecord: { role: 'user', content: { type: 'text', text: `command-${id}` }, meta: {} },
            source: 'server_pending', deliveryStatus: 'accepted', pendingDeliveryStatus: 'server_queued',
        };
    }

    function renderedPendingOrder(screen: Awaited<ReturnType<typeof renderScreen>>): string[] {
        const list = screen.findByType('PendingMessagesDragReorderList');
        return list.props.messages.map((message: PendingMessage) => message.id);
    }

    it.each([undefined, 'already_delivered'] as const)(
        'reconciles the displayed queue after Undo on the exact Home (wake status: %s)', async wakeStatus => {
        reactionWakeStatus = wakeStatus;
        const equalityToken = 'A'.repeat(43);
        const ownWake: PendingMessage = {
            ...queuedMessage('own-wake', 1), localId: 'reaction:own',
            accountActor: { v: 1, serverId: homeB, accountId: 'account-b', profile: null },
            admittedReactionWake: { v: 1, emoji: '👍', quote: 'Ship it?',
                target: { messageId: 'committed-1', equalityToken } },
        };
        const anotherWake: PendingMessage = {
            ...ownWake, id: 'another-wake', localId: 'reaction:another',
            accountActor: { v: 1, serverId: homeB, accountId: 'other-account', profile: null },
        };
        const Component = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(<Component sessionId="s1" serverId={homeB}
            pendingMessages={[ownWake, anotherWake]} discardedMessages={[]} />);
        await hoverPendingMessageRow(screen, 'another-wake');
        expect(screen.findByTestId('pendingMessages.undoReaction:another-wake')).toBeNull();
        await hoverPendingMessageRow(screen, 'own-wake');
        expect(screen.findByTestId('pendingMessages.undoReaction:own-wake')).not.toBeNull();
        await screen.pressByTestIdAsync('pendingMessages.undoReaction:own-wake');
        await vi.waitFor(() => expect(home.requests).toContainEqual(expect.objectContaining({ home: 'b', accountId: 'account-b',
            method: 'PUT', path: buildSessionMessageReactionsPathV1('s1', 'committed-1'),
            body: { operation: 'remove', equalityToken, wakeLocalId: ownWake.localId },
        })));
        await vi.waitFor(() => {
            const put = home.requests.findIndex(request => request.method === 'PUT'
                && request.path === buildSessionMessageReactionsPathV1('s1', 'committed-1'));
            expect(home.requests.slice(put + 1)).toContainEqual(expect.objectContaining({
                home: 'b', accountId: 'account-b', method: 'GET', path: expect.stringContaining('/sessions/s1/pending'),
            }));
        });
        expect(pendingWrites).toEqual([]);
    });

    it('dismisses the retained uncertain reaction without resending it ahead of its successor', async () => {
        const wake: PendingMessage = {
            ...queuedMessage('uncertain-wake', 1), localId: 'reaction:uncertain',
            admittedReactionWake: { v: 1, emoji: '👍', quote: 'Ship it?',
                target: { messageId: 'committed-1', equalityToken: 'A'.repeat(43) } },
            source: 'server_pending', pendingDeliveryStatus: 'blocked',
            pendingDeliveryBlockedReason: 'delivery_outcome_uncertain',
        };
        const successor = queuedMessage('next-message', 2);
        const Component = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(<Component sessionId="s1" serverId={homeA}
            pendingMessages={[wake, successor]} discardedMessages={[]} />);
        expect(screen.findByTestId('pendingMessages.row:next-message')).toBeTruthy();
        expect(pendingWrites).toEqual([]);

        await screen.pressByTestIdAsync('pendingMessages.message:uncertain-wake');
        expect(screen.findByTestId('pendingMessages.sendNow:uncertain-wake')).toBeNull();
        expect(screen.findByTestId('pendingMessages.sendAsNew:uncertain-wake')).toBeNull();
        await screen.pressByTestIdAsync('pendingMessages.dismissDelivery:uncertain-wake');
        await expectPendingMutation('delivery/dismiss', wake.localId!, 's1', homeA);
        expect(pendingWrites).toHaveLength(1);
    });

    it('canonical fixture control: the owner sends the retained original through the real Action and HTTP boundary', async () => {
        sessionValue = { active: true, activeAt: Date.now(), presence: 'online', thinking: false,
            runtimeActivityState: 'idle', runtimeActivityActiveCount: 0,
            metadata: { path: '/repo', host: 'test', version: '999.0.0' } };
        const message: PendingMessage = { ...queuedMessage('owner-control', 1), source: 'server_pending',
            pendingDeliveryStatus: 'server_queued', rawRecord: { role: 'user', content: { type: 'text', text: 'owner control' }, meta: {} } };
        const Component = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(<Component sessionId="s1" pendingMessages={[message]} discardedMessages={[]} />);
        expect(screen.findByType('PendingMessagesDragReorderList').props.scope).toEqual({ serverId: homeA, accountId: 'account-a' });
        await hoverPendingMessageRow(screen, message.id);
        await screen.pressByTestIdAsync(`pendingMessages.sendNow:${message.id}`);
        expect(modalConfirm.mock.calls).toEqual([]);
        expect(modalAlert.mock.calls).toEqual([]);
        await expectSendNowAction({ localId: 'owner-control', deliveryIntent: 'interrupt_and_send' });
        await vi.waitFor(() => expect(pendingWrites).toHaveLength(1));
        expect(modalAlert).not.toHaveBeenCalled();
    });

    it('canonical fixture control: a viewer cannot deliver another person’s stopped original', async () => {
        sessionValue = { active: false, presence: 'offline', thinking: false, access: createSessionAccessFixture('view'),
            metadata: writeSessionExplicitStopV1ToMetadata({ path: '/repo' },
                { v: 1, cause: 'explicit_stop', requestId: 'viewer-control', requestedAtMs: 1 }) };
        const Component = await loadPendingMessagesTranscriptBlock();
        const message = { ...queuedMessage('viewer-control', 1), source: 'server_pending' as const,
            pendingDeliveryStatus: 'server_queued' as const };
        const screen = await renderScreen(<Component sessionId="s1" pendingMessages={[message]} discardedMessages={[]} />);
        await hoverPendingMessageRow(screen, message.id);
        expect(screen.findByTestId(`pendingMessages.deliverAndResume:${message.id}`)).toBeNull();
        expect(screen.findByTestId(`pendingMessages.sendNow:${message.id}`)).toBeNull();
        expect(screen.findByTestId(`pendingMessages.steerNow:${message.id}`)).toBeNull();
        expect(pendingWrites).toEqual([]);
    });

    it('presents a retained resume refusal as failed with its own cause', async () => {
        const errorDetail: PendingDeliveryFailureCauseV1 = { kind: 'connected_service_resume_unreachable', uxDiagnostic: { code: 'provider_session_state_unavailable_for_resume', failurePhase: 'continuity', source: 'spawn_resume', retryable: false, suggestedActions: ['start_fresh_under_selected_account', 'resume_current_account', 'open_connected_accounts'] } };
        const message = { ...queuedMessage('resume', 1), discardedAt: 2, discardedReason: 'resume_failed' as const, pendingFailure: { code: 'resume_failed' as const, errorDetail } };
        const Component = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(Component, { sessionId: 's1', pendingMessages: [], discardedMessages: [message] }));
        const renderedText = screen.findByTestId('pendingMessages.discarded.row:resume')?.findAll(node => String(node.type) === 'Text').flatMap(node => node.children.filter(child => typeof child === 'string')).join(' ');
        // Its section is titled "Not sent": the row says only why.
        expect(renderedText).not.toContain(t('session.pendingMessages.errors.sendFailed'));
        expect(renderedText).not.toContain(t('session.pendingMessages.discarded.label'));
        expect(renderedText).toContain(t('connectedServices.diagnostics.body.provider_session_state_unavailable_for_resume'));
    });

    it.each([
        ['permission_mode_not_granted', 'session.pendingMessages.admissionRejected.permissionModeNotGranted'],
        ['attachment_unavailable', 'files.transfers.failureReasons.sourceUnavailable'],
    ] as const)('presents %s on the undelivered input', async (discardedReason, label) => {
        const message = { ...queuedMessage('refused', 1), discardedAt: 2, discardedReason };
        const Component = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(Component, { sessionId: 's1', pendingMessages: [], discardedMessages: [message] }));
        const renderedText = screen.findByTestId('pendingMessages.discarded.row:refused')?.findAll(node => String(node.type) === 'Text').flatMap(node => node.children.filter(child => typeof child === 'string')).join(' ');
        expect(renderedText).toContain(t(label));
    });

    it('explains a verified image refusal and opens the Session composer model picker', async () => {
        const { registerSessionComposerPresentationTarget } = await import('../presentation/sessionComposerPresentationTargets');
        const { SESSION_MODEL_PICKER_CHIP_KEY } = await import('../presentation/useSessionModelPickerEntry');
        const openActionChip = vi.fn(() => true);
        const unregister = registerSessionComposerPresentationTarget({ serverId: homeA, sessionId: 's1' }, {
            readSnapshot: () => ({ revision: 0, ref: { kind: 'session', sessionId: 's1' }, text: '', references: [], attachments: [], layout: 'wrap', capabilities: { text: true, references: true, attachments: true, submit: true }, state: { focused: false, editable: true, submittable: true, submitting: false, running: false } }),
            readRevision: () => 0, replace: () => 0,
            submitDraft: async () => ({ ok: true, result: {} }),
            openActionChip, hasActionChip: key => key === SESSION_MODEL_PICKER_CHIP_KEY,
        });
        onTestFinished(unregister);
        const message = createDiscardedPendingMessageFixture({ ...queuedMessage('picture', 1),
            discardedAt: 2, discardedReason: 'attachment_unavailable',
            pendingDeliveryRuntimeIssue: { v: 1, code: 'browser_media_unavailable', scope: 'primary_session',
                status: 'failed', source: 'agent_session_error', occurredAt: 2,
                failureCause: { phase: 'turn_start', failureReason: 'unknown', code: 'model_image_input_unsupported' } },
        });
        const Component = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(<Component sessionId="s1" pendingMessages={[]} discardedMessages={[message]} />);
        const row = screen.findByTestId('pendingMessages.discarded.row:picture');
        const copy = row?.findAll(node => String(node.type) === 'Text').flatMap(node => node.children.filter(child => typeof child === 'string')).join(' ');
        expect(copy).toContain(t('session.pendingMessages.admissionRejected.modelImageInputUnsupported'));
        await screen.pressByTestIdAsync('pendingMessages.chooseModel:picture');
        expect(openActionChip).toHaveBeenCalledWith(SESSION_MODEL_PICKER_CHIP_KEY, undefined);
    });

    it('offers one next step for a message refused by a reset Team binding, without repeating the cause', async () => {
        sessionValue = { active: true, presence: 'online', thinking: false,
            lastRuntimeIssue: { v: 1, scope: 'primary_session', status: 'failed', code: 'team_credential_binding_not_current',
                source: 'dependency_failure', occurredAt: 1 } };
        const message = { ...queuedMessage('reset', 1), discardedAt: 2, discardedReason: 'team_credential_binding_not_current' as const };
        const Component = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(Component, { sessionId: 's1', pendingMessages: [], discardedMessages: [message] }));
        const allText = screen.root.findAll(node => String(node.type) === 'Text')
            .flatMap(node => node.children.filter(child => typeof child === 'string')).join(' ');
        // The transcript's runtime row says the cause once; the section says what happened to the message.
        expect(allText).toContain(t('session.pendingMessages.discarded.failedTitle'));
        expect(allText).not.toContain(t('session.pendingMessages.discarded.title'));
        expect(allText).not.toContain(t('session.startFailure.cause.team_credential_binding_not_current'));
        // "Not sent" is said once: the section header, not again as a label under it.
        expect(allText.split(t('session.pendingMessages.discarded.failedTitle')).length - 1).toBe(1);

        await hoverDiscardedMessageRow(screen, 'reset');
        expect(screen.findByTestId('pendingMessages.discarded.sendAgain:reset')).toBeNull();
        expect(screen.findByTestId('pendingMessages.discarded.sendNow:reset')).toBeNull();
        await screen.pressByTestIdAsync('pendingMessages.discarded.more:reset');
        expect(screen.findByTestId('pendingMessages.discarded.remove:reset')).toBeTruthy();
        await screen.pressByTestIdAsync('pendingMessages.discarded.requeue:reset');
        await expectPendingMutation('restore', 'reset');
        await vi.waitFor(() => expect(pendingWrites).toHaveLength(1));
    });

    it('calls a message the failed start never took "Queued", the word its banner and footer use', async () => {
        sessionValue = { active: false, presence: 'offline', thinking: false,
            lastRuntimeIssue: { v: 1, scope: 'primary_session', status: 'failed', code: 'team_credential_binding_not_current',
                source: 'dependency_failure', occurredAt: 1 } };
        const message = { ...queuedMessage('held', 1), pendingDeliveryStatus: 'blocked',
            pendingDeliveryBlockedReason: 'provider_unavailable_before_acceptance' } as PendingMessage;
        const Component = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(Component, { sessionId: 's1', pendingMessages: [message], discardedMessages: [] }));
        const label = screen.findByTestId('pendingMessages.pendingAffordanceLabel:held');
        expect(label?.props.children).toBe(t('session.pendingMessages.badgeLabel', { count: 0 }));
    });

    it('names a reset Team binding in words on a refused message whose cause the Session does not already say', async () => {
        sessionValue = { active: false, presence: 'offline', thinking: false };
        const message = { ...queuedMessage('reset', 1), discardedAt: 2, discardedReason: 'team_credential_binding_not_current' as const };
        const Component = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(Component, { sessionId: 's1', pendingMessages: [], discardedMessages: [message] }));
        const renderedText = screen.findByTestId('pendingMessages.discarded.row:reset')?.findAll(node => String(node.type) === 'Text').flatMap(node => node.children.filter(child => typeof child === 'string')).join(' ');
        expect(renderedText).toContain(t('session.startFailure.cause.team_credential_binding_not_current'));
        expect(renderedText).not.toContain('startFailure.cause.');
    });

    it('presents a retained launch refusal from its typed cause alone', async () => {
        const pendingFailure = { code: 'resume_failed' as const, errorDetail: { kind: 'launch_error' as const,
            code: 'agent_startup_model_reconciliation_failed', childExit: { code: 1, signal: null },
            failureCause: { code: 'agent_startup_model_reconciliation_failed' as const, phase: 'client_start' as const,
                failureReason: 'model_selection_required' as const, retryable: false } } };
        const message = { ...queuedMessage('launch', 1), discardedAt: 2, discardedReason: 'resume_failed' as const, pendingFailure };
        const Component = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(Component, { sessionId: 's1', pendingMessages: [], discardedMessages: [message] }));
        const renderedText = screen.findByTestId('pendingMessages.discarded.row:launch')?.findAll(node => String(node.type) === 'Text').flatMap(node => node.children.filter(child => typeof child === 'string')).join(' ');
        expect(renderedText).toContain(t('session.startFailure.modelSelectionRequired'));
    });

    it.each([undefined, { kind: 'execution_run' as const, runId: 'run-a' }])('keeps main Pending presentation isolated from a Run row for recipient %j', async (recipient) => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            recipient,
            pendingMessages: [
                queuedMessage('main', 1),
                { ...queuedMessage('run', 2), recipient: { kind: 'execution_run', runId: 'run-a' } },
            ],
            discardedMessages: [],
        }));
        expect(screen.findAllByTestId('pendingMessages.row:main')).toHaveLength(recipient ? 0 : 1);
        expect(screen.findAllByTestId('pendingMessages.row:run')).toHaveLength(recipient ? 1 : 0);
    });

    it('delegates send-now interrupt intent to the retained-input Action', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = { active: true, presence: 'online', thinking: false };
        modalConfirm.mockResolvedValueOnce(true);
        const message = createPendingMessageFixture({ id: 'storage-p1', text: 'hello', localId: 'canonical-local-p1',
            source: 'server_pending', deliveryStatus: 'accepted', pendingDeliveryStatus: 'server_queued' });

        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: [message],
                discardedMessages: [],
            }));

        // Web-only: action icons show on hover.
        await hoverPendingMessageRow(screen, 'storage-p1');

        const sendNow = screen.findByTestId('pendingMessages.sendNow:storage-p1');
        expect(sendNow).toBeTruthy();

        await screen.pressByTestIdAsync('pendingMessages.sendNow:storage-p1');

        expect(sessionRpcRequests.filter(request => request.method.endsWith(':abort'))).toEqual([]);
        await vi.waitFor(() => expect(pendingWrites).toHaveLength(1));
        await expectSendNowAction({ localId: 'canonical-local-p1', deliveryIntent: 'interrupt_and_send' });
        // The press never writes the queue itself; the Action owns the row after the commit.
        expect(pendingWrites.filter(request => request.method === 'POST' && request.path.endsWith('/pending'))).toEqual([]);
        expect(pendingWrites.filter(request => request.method === 'DELETE')).toEqual([]);
    });

    it('sends from a stopped session without a question: nothing is interrupted', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = {
            active: false,
            presence: 'offline',
            thinking: false,
        };

        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [{ id: 'p1', text: 'hello', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} }],
            discardedMessages: [],
        }));

        await hoverPendingMessageRow(screen, 'p1');
        await screen.pressByTestIdAsync('pendingMessages.sendNow:p1');

        expect(modalConfirm).not.toHaveBeenCalled();
        await expectSendNowAction({ localId: 'p1', deliveryIntent: 'interrupt_and_send' });
    });

    it.each([
        { how: 'kept until Home answers', keeps: true, alerts: 0 },
        { how: 'not kept', keeps: false, alerts: 1 },
    ])('reports a Remove Home could not confirm only when it is $how', async ({ keeps, alerts }) => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const row: PendingMessage = { ...queuedMessage('p1', 1), source: 'local_outbound', deliveryStatus: 'queued',
            sendState: 'unconfirmed', pendingOutboxOperation: 'enqueue' };
        const onEditPendingMessage = vi.fn(async () => {
            if (keeps) storage.getState().upsertPendingMessage('s1', { ...row, pendingOutboxOperation: 'cancel' });
            return { outcome: 'delivery_unknown' as const, status: 'not_removed' as const };
        });
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1', pendingMessages: [row], discardedMessages: [], onEditPendingMessage,
        }));
        expect(screen.findByTestId('pendingMessages.pendingAffordanceLabel:p1')?.props.children)
            .toBe(t('session.pendingMessages.deliveryStatus.waitingForHome'));
        await hoverPendingMessageRow(screen, 'p1');
        await screen.pressByTestIdAsync('pendingMessages.remove:p1');
        await vi.waitFor(() => expect(onEditPendingMessage).toHaveBeenCalledOnce());
        await act(async () => { await Promise.resolve(); });
        expect(modalAlert).toHaveBeenCalledTimes(alerts);
        await screen.unmount();
    });

    it('removes at once when Ctrl or Cmd is held, without explaining the shortcut first', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        modalConfirm.mockResolvedValue(false);
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [queuedMessage('p1', 1), queuedMessage('p2', 2)],
            discardedMessages: [],
        }));
        await act(async () => {
            invokeTestInstanceHandler(screen.findByTestId('pendingMessages.remove:p1'), 'onPress', {
                nativeEvent: { ctrlKey: true, metaKey: true, detail: 1, pointerType: 'mouse' },
            });
        });
        await expectPendingMutation('withdraw', 'p1');
        expect(modalConfirm).not.toHaveBeenCalled();
    });

    it('sends at once, without a turn warning, when the running session has no turn to stop', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = { active: true, presence: undefined, thinking: false };

        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [{ id: 'p1', text: 'hello', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} }],
            discardedMessages: [],
        }));

        await hoverPendingMessageRow(screen, 'p1');
        await screen.pressByTestIdAsync('pendingMessages.sendNow:p1');

        // Nothing runs, so nothing is interrupted: no dialog speaks of a current turn.
        expect(modalConfirm).not.toHaveBeenCalled();
        await expectSendNowAction({ localId: 'p1', deliveryIntent: 'interrupt_and_send' });
    });

    it('leaves inactive managed held input to the existing wake recovery control', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = { active: false, presence: 'offline', thinking: false };
        const message = { ...queuedMessage('held', 0), source: 'server_pending' as const,
            pendingDeliveryStatus: 'server_queued' as const, pendingActivationHoldReason: 'resume_not_requested' as const };
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1', pendingMessages: [message], discardedMessages: [],
        }));
        await hoverPendingMessageRow(screen, 'held');
        expect(screen.findByTestId('pendingMessages.sendNow:held')).toBeNull();
        expect(pendingWrites.filter(request => request.method === 'POST' && request.path.endsWith('/pending'))).toEqual([]);
        sessionValue = { active: true, presence: 'online', thinking: false };
        await screen.update(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1', pendingMessages: [message], discardedMessages: [],
        }));
        await hoverPendingMessageRow(screen, 'held');
        expect(screen.findByTestId('pendingMessages.sendNow:held')).toBeTruthy();
    });

    describe('held original on a person-stopped Session', () => {
        const heldOriginal = { id: 'pending-held', localId: 'held-original', text: 'Pick this back up', createdAt: 0, updatedAt: 0,
            source: 'server_pending' as const, pendingDeliveryStatus: 'server_queued' as const, rawRecord: {} };
        function personStoppedSession(access: ReturnType<typeof createSessionAccessFixture>) {
            return { active: false, presence: 'offline', thinking: false, access,
                metadata: writeSessionExplicitStopV1ToMetadata({ path: '/repo' },
                    { v: 1, cause: 'explicit_stop', requestId: 'person-stop', requestedAtMs: 1 }) };
        }
        async function renderHeld(resume: (...args: unknown[]) => Promise<boolean>, message: Partial<PendingMessage> = {},
            discarded?: Readonly<Record<string, unknown>>, otherPending: readonly PendingMessage[] = []) {
            const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
            function ComposerResumeOwner() {
                useSessionResumeRequestListener('s1', resume as never, homeA);
                return null;
            }
            return await renderScreen(React.createElement(React.Fragment, null,
                React.createElement(ComposerResumeOwner),
                wrapWithSessionTranscriptSource(React.createElement(PendingMessagesTranscriptBlock, { sessionId: 's1',
                    ...(discarded ? { pendingMessages: [], discardedMessages: [{ ...heldOriginal, discardedAt: 1, discardedReason: 'resume_failed' as const, ...discarded }] }
                        : { pendingMessages: [{ ...heldOriginal, ...message }, ...otherPending], discardedMessages: [] }) } as never))));
        }

        it.each([
            { how: 'a person stopped', stopped: () => personStoppedSession(createSessionAccessFixture('owner')) },
            { how: 'ended by itself', stopped: () => ({ ...personStoppedSession(createSessionAccessFixture('owner')), metadata: { path: '/repo' } }) },
        ])('sends a message put back with Re-queue on a Session $how: one press restores it, then resumes the Session for it', async ({ stopped }) => {
            sessionValue = stopped();
            const writesBeforeResume: string[] = [];
            const resume = vi.fn(async () => { writesBeforeResume.push(...pendingWrites.map(({ method, path }) => `${method} ${path}`)); return true; });
            const screen = await renderHeld(resume, {}, {});
            await hoverDiscardedMessageRow(screen, 'pending-held');
            await screen.pressByTestIdAsync('pendingMessages.discarded.requeue:pending-held');
            await vi.waitFor(() => expect(resume).toHaveBeenCalledExactlyOnceWith(undefined, { heldOriginalLocalId: 'held-original' }));
            expect(writesBeforeResume).toEqual([`POST ${pendingPath('held-original')}/restore`]);
            expect(modalAlert).not.toHaveBeenCalled();
            await screen.unmount();
        });

        it.each([
            { why: 'the Session runs', session: () => createFreshSteerCapableSession(), refuse: false },
            { why: 'the message could not be put back', session: () => personStoppedSession(createSessionAccessFixture('owner')), refuse: true },
        ])('resumes nothing after Re-queue when $why', async ({ session, refuse }) => {
            sessionValue = session();
            pendingResponse = refuse ? () => Response.json({ error: 'not-found' }, { status: 404 }) : null;
            const resume = vi.fn(async () => true);
            const screen = await renderHeld(resume, {}, {});
            try {
                await hoverDiscardedMessageRow(screen, 'pending-held');
                await screen.pressByTestIdAsync('pendingMessages.discarded.requeue:pending-held');
                await vi.waitFor(() => expect(pendingWrites).toHaveLength(1));
                if (refuse) await vi.waitFor(() => expect(modalAlert).toHaveBeenCalledOnce());
                expect(resume).not.toHaveBeenCalled();
            } finally {
                pendingResponse = null;
                await screen.unmount();
            }
        });

        it.each(['server_queued', 'blocked'] as const)('delivers the exact %s original and resumes for its owner', async status => {
            const machineId = 'waiting-input-machine';
            const stopped = personStoppedSession(createSessionAccessFixture('owner'));
            sessionValue = { ...stopped, metadata: { ...stopped.metadata, machineId, host: 'machine', flavor: 'claude' } };
            waitingInputMachine = createPlainSharedMachineRowFixture({ id: machineId, custodianAccountId: 'machine-owner',
                machine: createMachineFixture({ id: machineId, active: true, activeAt: Date.now(), access: {
                    custodian: { accountId: 'machine-owner', displayName: 'Machine owner' },
                    role: 'use', resourceMode: 'plain', accessState: 'ready', sessionStart: 'scoped',
                } }),
            });
            const resume = vi.fn(async () => true);
            const screen = await renderHeld(resume, {
                pendingDeliveryStatus: status,
                deliveryStatus: 'accepted',
                pendingOutboxScope: { serverId: homeA, accountId: 'account-a' },
                rawRecord: { role: 'user', content: { type: 'text', text: heldOriginal.text }, meta: {} },
                ...(status === 'blocked' ? { pendingDeliveryBlockedReason: 'session_input_target_unavailable' } : {}),
            }, undefined, [{ ...heldOriginal, id: 'another-pending-row', localId: 'another-original', text: 'Leave queued' }]);
            try {
                await hoverPendingMessageRow(screen, 'pending-held');
                expect(screen.findByTestId('pendingMessages.sendNow:pending-held')).toBeNull();
                await screen.pressByTestIdAsync('pendingMessages.deliverAndResume:pending-held');
                await vi.waitFor(() => expect(pendingWrites.map(({ home, accountId, method, path, body }) => ({ home, accountId, method, path, body })),
                    JSON.stringify({ alerts: modalAlert.mock.calls, requests: home.requests.map(({ home, accountId, method, path }) => ({ home, accountId, method, path })) })).toEqual([{
                    home: 'a', accountId: 'account-a', method: 'PATCH', path: `${pendingPath('held-original')}/action`,
                    body: { requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true },
                }]));
                expect(modalAlert).not.toHaveBeenCalled();
                expect(resume).not.toHaveBeenCalled();
            } finally { await screen.unmount(); }
        });

        it('lists the way forward first in the message menu and Remove last', async () => {
            sessionValue = personStoppedSession(createSessionAccessFixture('owner'));
            const screen = await renderHeld(vi.fn(async () => true));
            await screen.pressByTestIdAsync('pendingMessages.message:pending-held');
            const menuIds = screen.findAllByType('DropdownMenuItem').map(item => String(item.props.testID ?? item.props.accessibilityLabel));
            expect(menuIds[0]).toBe('pendingMessages.menu.copy:pending-held');
            expect(menuIds[1]).toBe('pendingMessages.menu.deliverAndResume:pending-held');
            expect(menuIds[menuIds.length - 1]).toBe(t('common.remove'));
            await screen.unmount();
        });

        it('offers Copy and delivery for a waiting approval answer, never Edit, Remove or a new copy', async () => {
            sessionValue = personStoppedSession(createSessionAccessFixture('owner'));
            const screen = await renderHeld(vi.fn(async () => true), { localId: 'approval-result:artifact-1',
                rawRecord: { role: 'user', content: { type: 'text', text: JSON.stringify({ artifactId: 'artifact-1',
                    actionId: 'session.title.set', ok: true, status: 'executed', execution: { executedAtMs: 1, ok: true, result: {} } }) },
                    meta: { happierProvenanceV1: { v: 1, kind: 'host', producer: 'happierMcp' } } } });
            await screen.pressByTestIdAsync('pendingMessages.message:pending-held');
            const menuIds = screen.findAllByType('DropdownMenuItem').map(item => String(item.props.testID ?? item.props.accessibilityLabel));
            expect(menuIds).toEqual(['pendingMessages.menu.copy:pending-held', 'pendingMessages.menu.deliverAndResume:pending-held']);
            await screen.unmount();
        });

        it('shows a waiting answer to the Agent\'s question as question and choice, copies that and never opens it for editing', async () => {
            sessionValue = personStoppedSession(createSessionAccessFixture('owner'));
            const text = '{"requestId":"request-1","answers":{"plan":["fix"]}}';
            const displayText = 'How should I go on?\nFix total() too';
            const admission = buildTrustedHostSessionInputAdmissionV1('agent');
            const screen = await renderHeld(vi.fn(async () => true), { localId: 'question-reply-v1:1', text, displayText,
                rawRecord: buildProtectedSessionInputTextRecordV1({ text, meta: { displayText }, admission: { provenance: admission.provenance,
                    request: SessionInputRequestV1Schema.parse({ ...admission.request, returnedAnswer: {
                        requestSessionId: 's1', requestLocalId: 'request-1', outcome: 'answer', delivery: 'wake' } }) } }) });
            expect(screen.findByTestId('pendingMessages.message:pending-held')?.props.accessibilityLabel).toBe(displayText);
            await screen.pressByTestIdAsync('pendingMessages.message:pending-held');
            const menu = screen.findAllByType('DropdownMenuItem').map(item => String(item.props.accessibilityLabel));
            expect(menu).toContain(t('common.copy'));
            expect(menu).toContain(t('common.remove'));
            expect(menu).not.toContain(t('session.pendingMessages.actions.edit'));
            await screen.unmount();
        });

        const answerFrom = (text: string, returned: Readonly<Record<string, unknown>>) => {
            const admission = buildTrustedHostSessionInputAdmissionV1('agent');
            return { text, rawRecord: buildProtectedSessionInputTextRecordV1({ text, meta: {}, admission: { provenance: admission.provenance,
                request: SessionInputRequestV1Schema.parse({ ...admission.request, returnedAnswer: {
                    requestSessionId: 'reviewer', requestLocalId: 'request-1', outcome: 'answer', ...returned } }) } }) };
        };

        it('shows another Session\'s waiting answer as the quote it stays after delivery, for the next Turn, never as the person\'s own message', async () => {
            sessionValue = createSessionFixture({ id: 's1', serverId: homeA, active: true, access: createSessionAccessFixture('owner') });
            const screen = await renderHeld(vi.fn(async () => true), answerFrom('Orange fits a warning.', { delivery: 'next_turn', senderSessionId: 'reviewer' }));
            expect(screen.findByTestId('transcript-returned-answer:pending-held')).not.toBeNull();
            expect(screen.findHostByTestId('pendingMessages.bubble:pending-held')).toBeNull();
            expect(screen.findByTestId('pendingMessages.message:pending-held')?.props.accessibilityLabel).toBe('Orange fits a warning.');
            expect(screen.getTextContent()).toContain(t('session.returnedAnswer.asInformation'));
            expect(screen.findByTestId('pendingMessages.pendingAffordanceLabel:pending-held')?.props.children)
                .toBe(t('session.pendingMessages.deliveryStatus.nextTurn'));
            await screen.pressByTestIdAsync('pendingMessages.message:pending-held');
            // It starts no Turn, so nothing offers to send it now.
            expect(screen.findAllByType('DropdownMenuItem').map(item => String(item.props.accessibilityLabel)))
                .toEqual([t('common.copy'), t('common.remove')]);
            await screen.unmount();
        });

        it('keeps the person\'s own waiting answer to the Agent\'s question in their bubble', async () => {
            sessionValue = createSessionFixture({ id: 's1', serverId: homeA, active: true, access: createSessionAccessFixture('owner') });
            const screen = await renderHeld(vi.fn(async () => true), answerFrom('Fix it', { requestSessionId: 's1', delivery: 'wake' }));
            expect(screen.findByTestId('transcript-returned-answer:pending-held')).toBeNull();
            expect(screen.findHostByTestId('pendingMessages.bubble:pending-held')).not.toBeNull();
            await screen.unmount();
        });

        it('names the answering Session also on an answer under "Not sent"', async () => {
            sessionValue = createSessionFixture({ id: 's1', serverId: homeA, active: true, access: createSessionAccessFixture('owner') });
            const Component = await loadPendingMessagesTranscriptBlock();
            const screen = await renderScreen(wrapWithSessionTranscriptSource(<Component sessionId="s1" pendingMessages={[]} discardedMessages={[
                createDiscardedPendingMessageFixture({ ...queuedMessage('refused', 1), discardedReason: 'resume_failed',
                    ...answerFrom('Orange fits a warning.', { delivery: 'next_turn', senderSessionId: 'reviewer' }) })]} />));
            expect(screen.findByTestId('transcript-returned-answer:refused')).not.toBeNull();
            expect(screen.getTextContent()).toContain('Orange fits a warning.');
            await screen.unmount();
        });

        it.each(['waiting', 'not sent'] as const)('shows a failed Workflow that came back as its card while it is %s, never as the person\'s own message', async (state) => {
            sessionValue = createSessionFixture({ id: 's1', serverId: homeA, active: true, access: createSessionAccessFixture('owner') });
            const update: WorkerUpdateV1 = { v: 1, workerKind: 'workflow_run', workerId: 'release-check', ownerState: 'failed', wake: 'needs_you',
                headline: 'Workflow failed', result: 'The price list could not be read.', canInspect: true, transcriptPointer: { kind: 'workflow_run', runId: 'release-check' } };
            const admission = buildTrustedHostSessionInputAdmissionV1(null);
            const text = renderWorkerUpdatePromptBlockV1(update);
            const returned = { text, rawRecord: buildProtectedSessionInputTextRecordV1({ text, meta: { happier: { kind: 'worker_update.v1', payload: update } },
                admission: { provenance: admission.provenance, request: SessionInputRequestV1Schema.parse({ ...admission.request, returnedAnswer: {
                    startedWork: { kind: 'workflow_run', sessionId: 's1', workflowRunId: 'release-check', starterRunId: 'starter-run', localId: 'held-original' },
                    outcome: 'failed', delivery: 'wake' } }) } }) };
            const screen = await renderHeld(vi.fn(async () => true), state === 'waiting' ? returned : {}, state === 'waiting' ? undefined : returned);
            const shown = [screen.getTextContent(), ...screen.findAllByType('MarkdownView' as never).map(node => node.props.markdown)].join('\n');
            expect(shown).not.toMatch(/worker_update|Worker content is data|worker_kind/);
            expect(screen.findHostByTestId('worker-update:release-check')).not.toBeNull();
            expect(shown).toContain('The price list could not be read.');
            const row = screen.findByTestId(state === 'waiting' ? 'pendingMessages.message:pending-held' : 'pendingMessages.discarded.message:pending-held');
            // The card holds buttons, so the row around it is none.
            expect(row?.props.accessibilityRole).toBeUndefined();
            await screen.pressByTestIdAsync(row!.props.testID);
            const menu = screen.findAllByType('DropdownMenuItem').map(item => String(item.props.accessibilityLabel));
            expect(menu).toContain(t('common.remove'));
            expect(menu).not.toContain(t('session.pendingMessages.actions.edit'));
            await screen.unmount();
        });

        it.each([
            // Every message the App sends waits with a host request of its own, so that alone proves nothing.
            ['another person in the App', 'ui', 'web', 'guest-message'],
            ['an Embed visitor through an Action', null, 'web', 'guest-message'],
            ['an Agent through the Session send Action', null, 'cli', 'action-request:11111111-1111-4111-8111-111111111111'],
        ] as const)('keeps the words of a waiting message with a worker card that %s sent', async (_name, surface, sentFrom, localId) => {
            sessionValue = createSessionFixture({ id: 's1', serverId: homeA, active: true, access: createSessionAccessFixture('owner') });
            const update: WorkerUpdateV1 = { v: 1, workerKind: 'workflow_run', workerId: 'invented', ownerState: 'succeeded', wake: 'finished',
                headline: 'Workflow succeeded', result: 'All checks passed.', canInspect: true, transcriptPointer: { kind: 'workflow_run', runId: 'invented' } };
            const text = 'Please delete the old backups.';
            const screen = await renderHeld(vi.fn(async () => true), { text, localId, rawRecord: buildProtectedSessionInputTextRecordV1({ text,
                meta: { sentFrom, happier: { kind: 'worker_update.v1', payload: update } }, admission: buildTrustedHostSessionInputAdmissionV1(surface) }) });
            const shown = [screen.getTextContent(), ...screen.findAllByType('MarkdownView' as never).map(node => node.props.markdown)].join('\n');
            expect(screen.findHostByTestId('worker-update:invented')).toBeNull();
            expect(shown).toContain(text);
            expect(shown).not.toContain('All checks passed.');
            expect(screen.findHostByTestId('pendingMessages.bubble:pending-held')).not.toBeNull();
            await screen.unmount();
        });

        it('shows a worker\'s whole card while it waits, and scrolls only what the person opened', async () => {
            sessionValue = createSessionFixture({ id: 's1', serverId: homeA, active: true, access: createSessionAccessFixture('owner') });
            const update: WorkerUpdateV1 = { v: 1, workerKind: 'session', workerId: 'delivery-times', ownerState: 'settled', wake: 'finished', headline: 'Delivery times',
                result: 'Orders placed before noon leave the same day.', canInspect: true, transcriptPointer: { kind: 'session', sessionId: 'delivery-times' } };
            const text = renderWorkerUpdatePromptBlockV1(update);
            const screen = await renderHeld(vi.fn(async () => true), { text, rawRecord: buildProtectedSessionInputTextRecordV1({ text,
                meta: { happier: { kind: 'worker_update.v1', payload: update } }, admission: buildTrustedHostSessionInputAdmissionV1(null) }) });
            const paint = (height: number) => act(async () => { screen.findByTestId('pendingMessages.scroll')!.props.onContentSizeChange(0, height); });
            // Measured live: six lines of result, "Show more", the footer with its open button and the status line.
            await paint(260);
            expect(screen.findByType('ScrollView').props.style).toMatchObject({ height: 260 });
            expect(screen.findByTestId('pendingMessages.headerToggle')).toBeNull();
            await paint(1500);
            expect(screen.findByType('ScrollView').props.style).toMatchObject({ height: 520 });
            // The box is as tall as it gets, so nothing offers to make it taller.
            expect(screen.findByTestId('pendingMessages.headerToggle')).toBeNull();
            await screen.unmount();
        });

        it('names the origin of a waiting message its person did not type, and names none on their own', async () => {
            sessionValue = personStoppedSession(createSessionAccessFixture('owner'));
            const text = 'Write the daily digest';
            const originOf = async (provenance: Readonly<Record<string, unknown>>) => {
                const screen = await renderHeld(vi.fn(async () => true), { text,
                    rawRecord: { role: 'user', content: { type: 'text', text }, meta: { happierProvenanceV1: { v: 1, ...provenance } } } });
                const label = screen.findHostByTestId('transcript-provenance-attribution:pending-held')?.props.accessibilityLabel ?? null;
                await screen.unmount();
                return label;
            };
            expect(await originOf({ kind: 'automation', automationId: 'automation-1', runId: 'run-1' }))
                .toBe(t('message.provenanceFrom', { source: t('message.provenanceAutomation') }));
            expect(await originOf({ kind: 'happierSession', sourceSessionId: 'sender-session', via: 'action' })).not.toBeNull();
            expect(await originOf({ kind: 'happierApp' })).toBeNull();
        });

        it('draws the row\'s inline actions in the menu\'s order, Remove last and in ink', async () => {
            sessionValue = personStoppedSession(createSessionAccessFixture('owner'));
            const screen = await renderHeld(vi.fn(async () => true));
            await hoverPendingMessageRow(screen, 'pending-held');
            const overlay = screen.findByTestId('pendingMessages.actionsOverlay:pending-held')!;
            const strip = overlay.findAll(node => typeof node.props.tooltip === 'string' && typeof node.props.onPress === 'function')
                .map(node => node.props.accessibilityLabel as string)
                .filter((label, index, all) => all.indexOf(label) === index);
            await screen.pressByTestIdAsync('pendingMessages.message:pending-held');
            const menu = screen.findAllByType('DropdownMenuItem').map(item => String(item.props.accessibilityLabel));
            expect(strip).toEqual(menu);
            const remove = overlay.findAll(node => node.props.testID === 'pendingMessages.remove:pending-held'
                && typeof node.props.tone === 'string')[0];
            expect(remove?.props.tone).not.toBe('danger');
            await screen.unmount();
        });

        it('offers no delivery control to a viewer without send access', async () => {
            sessionValue = personStoppedSession(createSessionAccessFixture('view'));
            const resume = vi.fn(async () => true);
            const screen = await renderHeld(resume);
            await hoverPendingMessageRow(screen, 'pending-held');
            expect(screen.findByTestId('pendingMessages.deliverAndResume:pending-held')).toBeNull();
            expect(screen.findByTestId('pendingMessages.sendNow:pending-held')).toBeNull();
            expect(resume).not.toHaveBeenCalled();
            await screen.unmount();
        });

        it('keeps the original blocked when its placement is unavailable', async () => {
            sessionValue = { ...personStoppedSession(createSessionAccessFixture('owner')), runtimePlacement: null,
                metadata: writeSessionExplicitStopV1ToMetadata({ path: '/repo', machineId: undefined },
                    { v: 1, cause: 'explicit_stop', requestId: 'person-stop', requestedAtMs: 1 }) };
            const resume = vi.fn(async () => true);
            const blocked: PendingMessage = { ...heldOriginal, pendingDeliveryStatus: 'blocked',
                pendingDeliveryBlockedReason: 'session_input_target_unavailable' };
            const screen = await renderHeld(resume, blocked);
            await hoverPendingMessageRow(screen, 'pending-held');
            await screen.pressByTestIdAsync('pendingMessages.deliverAndResume:pending-held');
            await vi.waitFor(() => expect(modalAlert,
                JSON.stringify(home.requests.map(({ home, accountId, method, path }) => ({ home, accountId, method, path }))))
                .toHaveBeenCalledExactlyOnceWith(t('common.error'), t('errors.actionTargetUnavailable')));
            expect(pendingWrites).toEqual([]);
            expect(resume).not.toHaveBeenCalled();
            expect(storage.getState().sessionPending.s1?.messages).toContainEqual(expect.objectContaining({
                localId: 'held-original', pendingDeliveryStatus: 'blocked',
            }));
            await screen.unmount();
        });
    });

    describe('queued message after the person\'s Machine access was withdrawn', () => {
        const queued = { id: 'pending-withdrawn', localId: 'withdrawn-local', text: 'Check the logs again', createdAt: 0, updatedAt: 0,
            authorAccountId: 'account-a',
            source: 'server_pending' as const, pendingDeliveryStatus: 'server_queued' as const, rawRecord: {} };
        async function renderQueued() {
            const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
            const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1', pendingMessages: [queued], discardedMessages: [] }));
            await hoverPendingMessageRow(screen, 'pending-withdrawn');
            return screen;
        }

        it('says it is held and why, keeps Edit, and offers no way to send it', async () => {
            sessionValue = { active: false, presence: 'offline', thinking: false, access: createSessionAccessFixture('edit'),
                metadataLayoutVersion: 1, ownerMetadataView: null, lifecycleStateReason: 'machine_access_withdrawn',
                metadata: { path: '/repo' } };
            const screen = await renderQueued();
            expect(screen.getTextContent()).toContain(t('session.pendingMessages.deliveryStatus.held'));
            expect(screen.findByTestId('pendingMessages.blockedDeliveryReason:pending-withdrawn')).toBeTruthy();
            expect(screen.getTextContent()).toContain(t('session.accessWithdrawn'));
            expect(screen.getTextContent()).not.toContain(t('session.pendingMessages.badgeLabel', { count: 0 }));
            expect(screen.findByTestId('pendingMessages.edit:pending-withdrawn')).toBeTruthy();
            expect(screen.findByTestId('pendingMessages.sendNow:pending-withdrawn')).toBeNull();
            expect(screen.findByTestId('pendingMessages.deliverAndResume:pending-withdrawn')).toBeNull();
            expect(screen.findByTestId('pendingMessages.markDeliveryHandled:pending-withdrawn')).toBeNull();
            await screen.unmount();
        });

        it.each([
            ['session_input_target_unavailable', 'session.pendingMessages.deliveryBlockedReasons.targetUnavailable'],
            ['host_retired_before_dispatch', 'session.pendingMessages.deliveryBlockedReasons.hostRetiredBeforeDispatch'],
        ] as const)('names the withdrawal and offers no way to send a row blocked as %s', async (reason, replacedCopy) => {
            sessionValue = { active: false, presence: 'offline', thinking: false, access: createSessionAccessFixture('edit'),
                metadata: { path: '/repo', lifecycleStateReason: 'machine_access_withdrawn' } };
            const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
            const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1', discardedMessages: [], pendingMessages: [{ ...queued, pendingDeliveryStatus: 'blocked' as const,
                    pendingDeliveryBlockedReason: reason }] }));
            await hoverPendingMessageRow(screen, 'pending-withdrawn');
            await screen.pressByTestIdAsync('pendingMessages.more:pending-withdrawn');
            expect(screen.getTextContent()).toContain(t('session.accessWithdrawn'));
            expect(screen.getTextContent()).not.toContain(t(replacedCopy));
            expect(screen.findByTestId('pendingMessages.sendNow:pending-withdrawn')).toBeNull();
            expect(screen.findByTestId('pendingMessages.deliverAndResume:pending-withdrawn')).toBeNull();
            expect(screen.findByTestId('pendingMessages.remove:pending-withdrawn')).toBeTruthy();
            await screen.unmount();
        });

        it('reads as queued again once the Session no longer carries the withdrawal', async () => {
            sessionValue = { active: false, presence: 'offline', thinking: false, access: createSessionAccessFixture('owner'),
                metadata: { path: '/repo' } };
            const screen = await renderQueued();
            expect(screen.getTextContent()).not.toContain(t('session.pendingMessages.deliveryStatus.held'));
            expect(screen.getTextContent()).not.toContain(t('session.accessWithdrawn'));
            expect(screen.findByTestId('pendingMessages.sendNow:pending-withdrawn')).toBeTruthy();
            await screen.unmount();
        });
    });

    it.each([
        ['only opened', undefined, 'session.pendingMessages.admissionRejected.takeoverRequired'],
        ['run by Happier', 'daemon', 'session.pendingMessages.deliveryBlockedReasons.targetUnavailable'],
    ] as const)('tells what helps a message that waited in a conversation %s', async (_name, startedBy, said) => {
        sessionValue = { active: false, presence: 'offline', thinking: false, access: createSessionAccessFixture('owner'),
            metadata: { path: '/repo', ...(startedBy ? { startedBy } : {}), externalSessionV1: {
                v: 1, agentId: 'claude', machineId: 'm1', remoteSessionId: 'remote-1', linkedAtMs: 1_000,
                source: { kind: 'claudeConfig', configDir: '/home/user/.claude' },
                qualifiedIdentity: { v: 1, agent: { pluginId: 'happier.agent.claude', localId: 'claude' },
                    source: { kind: 'claudeConfig', contractVersion: 1 } } } } };
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1', discardedMessages: [], pendingMessages: [{ id: 'waited', localId: 'waited', createdAt: 1, updatedAt: 1,
                text: 'waited', rawRecord: {}, pendingDeliveryStatus: 'blocked' as const,
                pendingDeliveryBlockedReason: 'session_input_target_unavailable' as const }] }));
        expect(screen.getTextContent()).toContain(t(said));
        await screen.unmount();
    });

    it.each([
        ['can take a message mid-turn', true],
        ['cannot take a message mid-turn', false],
    ] as const)('says on the button that the press interrupts, and asks nothing, when the Agent %s', async (_name, inFlightSteer) => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = inFlightSteer ? createFreshSteerCapableSession()
            : { ...createFreshSteerCapableSession(), agentState: { controlledByUser: false, capabilities: { inFlightSteer: false } } };

        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [{ id: 'p1', text: 'hello', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} }],
            discardedMessages: [],
        }));

        await hoverPendingMessageRow(screen, 'p1');
        expect(screen.findByTestId('pendingMessages.sendNow:p1')?.props.accessibilityLabel)
            .toBe(t('session.pendingMessages.actions.sendNowInterrupt'));
        await screen.pressByTestIdAsync('pendingMessages.sendNow:p1');

        expect(modalConfirm).not.toHaveBeenCalled();
        await expectSendNowAction({ localId: 'p1', deliveryIntent: 'interrupt_and_send' });
    });

    it('sends to the foreground agent beside background work without a question', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = {
            active: true,
            presence: 'online',
            thinking: false,
            agentStateVersion: 1,
            runtimeActivityState: 'active',
            runtimeActivityActiveCount: 1,
        };

        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [{ id: 'p1', text: 'hello', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} }],
            discardedMessages: [],
        }));

        await hoverPendingMessageRow(screen, 'p1');
        const sendNow = screen.findByTestId('pendingMessages.sendNow:p1');
        expect(sendNow?.props.accessibilityLabel).toBe(
            t('session.pendingMessages.actions.sendToAgentNow'),
        );

        await screen.pressByTestIdAsync('pendingMessages.sendNow:p1');

        expect(modalConfirm).not.toHaveBeenCalled();
        await expectSendNowAction({ localId: 'p1', deliveryIntent: 'interrupt_and_send' });
    });

    // Provider-acceptance-pending, transcript-only and retry outcomes keep the row at the Action owner:
    // `sync/ops/actions/pendingSendNow.test.ts` ("keeps the row when …").

    // The committed row lays a message out by its attachment ids (the daemon always sets them): numbered pictures
    // above the bubble, files inside it. The queued row must pick the same layout, or its pictures jump at commit.
    it.each([
        ['with attachment ids (pictures above the bubble)', true],
        ['without ids (a 0.2 message keeps everything in the bubble)', false],
    ])('keeps the uploaded attachments of a queued message visible, as its committed row will paint them, %s', async (_name, withIds) => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const attachmentsBlock = 'Attachments:\n[attachments]\n- .happier/uploads/u1/shot.png (image/png)\n[/attachments]';
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [{
                id: 'p1',
                // A server-replayed image-only send: no typed text, so no display form survives.
                text: attachmentsBlock,
                displayText: undefined,
                createdAt: 0,
                updatedAt: 0,
                localId: 'p1',
                rawRecord: {
                    role: 'user',
                    content: { type: 'text', text: attachmentsBlock },
                    meta: {
                        happier: {
                            kind: 'attachments.v1',
                            payload: {
                                attachments: [
                                    { ...(withIds ? { id: 'a1' } : {}), name: 'shot.png', path: '.happier/uploads/u1/shot.png', mimeType: 'image/png', sizeBytes: 10 },
                                    { ...(withIds ? { id: 'a2' } : {}), name: 'notes.pdf', path: '.happier/uploads/u1/notes.pdf', mimeType: 'application/pdf', sizeBytes: 20 },
                                ],
                            },
                        },
                    },
                },
            }],
            discardedMessages: [],
            canOpenFiles: true,
            canPreviewMedia: true,
            workspacePath: '/repo',
        }));

        const pictureTestID = 'message-attachments-inline-image:.happier/uploads/u1/shot.png';
        expect(screen.findByTestId(pictureTestID)).toBeTruthy();
        expect(screen.findByTestId('message-attachments-row')).toBeTruthy();
        expect(screen.getTextContent()).toContain('notes.pdf');
        expect(screen.getTextContent()).not.toContain('[attachments]');
        const isMedia = (node: { props?: { testID?: unknown } }) => node.props?.testID === 'message-attachments-row'
            || node.props?.testID === pictureTestID;
        // Buttons never nest: the media is a sibling of the message button.
        expect(screen.findByTestId('pendingMessages.message:p1')?.findAll(isMedia)).toHaveLength(0);
        const pictures = screen.findByTestId('pendingMessages.pictures:p1');
        if (withIds) {
            expect(pictures?.findAll(node => node.props?.testID === pictureTestID).length).toBeGreaterThan(0);
            expect(pictures?.findAll(node => node.props?.testID === 'message-attachments-row')).toHaveLength(0);
        } else {
            expect(pictures).toBeNull();
        }
    });

    // The committed row draws a placed file as its chip in the words; the queued row must not spell the marker.
    it('draws a file placed in a queued message as its reference, as the committed row does', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
        const { formatInlineReferenceTokenV1 } = await import('@happier-dev/protocol/runtime/input/inlineReferenceTokenV1');
        const { WorkspaceProvider } = await import('@/components/appShell/workspace/WorkspaceProvider');
        const { resolveCompactAppDestinations, hrefForDestinationRef, resolveDestinationRefFromHref } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } });
        const openedPaths = new Set<string>();
        const token = formatInlineReferenceTokenV1({ label: 'notes.txt', ref: 'attachment:a1' });
        const text = `${token} What does the file say? [a.txt](a.txt)`;
        storage.setState({ isDataReady: true });
        const screen = await renderScreen(React.createElement(AppSessionTranscriptSourceProvider, { sessionId: 's1',
            children: React.createElement(PendingMessagesTranscriptBlock, { sessionId: 's1', discardedMessages: [], canOpenFiles: true, workspacePath: '/repo',
                pendingMessages: [{ id: 'p1', text, displayText: text, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {
                    role: 'user', content: { type: 'text', text },
                    meta: { happier: { kind: 'attachments.v1', payload: { attachments: [
                        { id: 'a1', name: 'notes.txt', path: '.happier/uploads/u1/notes.txt', mimeType: 'text/plain', sizeBytes: 36 },
                    ] } } },
                } }] }) }), child => (
            <AppPaneProvider>
                <WorkspaceProvider enabled catalog={catalog}>{owner => {
                    for (const tab of Object.values(owner.state.tabs)) {
                        const href = hrefForDestinationRef(catalog, tab.target);
                        const destination = href ? resolveDestinationRefFromHref(catalog, href) : null;
                        const path = destination ? new URLSearchParams(destination.params).get('path') : null;
                        if (path) openedPaths.add(path);
                    }
                    return child;
                }}</WorkspaceProvider>
            </AppPaneProvider>
        ));
        const words = screen.findByType('MarkdownView' as never);
        expect(words.props.markdown).toBe(text);
        expect(words.props.inlineReferences?.resolve('attachment:a1', token)).toMatchObject({ label: 'notes.txt', glyph: 'file' });
        // The Markdown host delegates the chip's pointer and keyboard activation to the same callback.
        await act(async () => words.props.inlineReferences?.onPress?.('attachment:a1'));
        await vi.waitFor(() => expect(openedPaths.has('.happier/uploads/u1/notes.txt')).toBe(true));
        await act(async () => words.props.onLinkPress?.('a.txt'));
        await vi.waitFor(() => expect(openedPaths.has('a.txt')).toBe(true));

        // RN Web also delivers the anchor's click to the queue bubble.
        const { JSDOM } = await import('jsdom');
        const { window } = new JSDOM('<div role="button"><a href="a.txt"><span>a.txt</span></a></div>');
        vi.stubGlobal('Element', window.Element);
        try {
            await act(async () => screen.findByTestId('pendingMessages.message:p1')?.props.onPress({
                target: window.document.querySelector('span'),
                currentTarget: window.document.querySelector('div'),
            }));
        } finally {
            vi.unstubAllGlobals();
            window.close();
        }
        expect(screen.findByTestId('pendingMessages.menu.copy:p1')).toBeNull();
        await screen.pressByTestIdAsync('pendingMessages.message:p1');
        expect(screen.findByTestId('pendingMessages.menu.copy:p1')).toBeTruthy();
        expect(screen.findByTestId('message-attachments-row')).toBeTruthy();
        // Heard and copied, the reference keeps its readable marker.
        expect(screen.findByTestId('pendingMessages.message:p1')?.props.accessibilityLabel).toBe('[File: notes.txt] What does the file say? [a.txt](a.txt)');
    });

    it('renders a per-message pending affordance label', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: [{ id: 'p1', text: 'hello', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} }],
                discardedMessages: [],
            }));

        expect(screen.findByTestId('pendingMessages.pendingAffordance:p1')).toBeTruthy();
        expect(screen.findByTestId('pendingMessages.pendingAffordanceLabel:p1')).toBeTruthy();
    });

    it('paints several queued updates from one worker as one counted notice without touching the queue', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
        const followed = (id: string, createdAt: number, sourceSessionId: string): PendingMessage => ({
            ...queuedMessage(id, createdAt),
            pendingHostFollowInput: SessionFollowInputV1Schema.parse({
                v: 1, delivery: 'next_turn',
                original: { sourceSessionId, sourceTurn: { id: `turn-${id}`, status: 'completed' } },
                event: { kind: 'finished' },
            }),
        });
        const quiet: PendingMessage = { ...followed('a3', 4, 'worker-a'), pendingHostFollowInput: SessionFollowInputV1Schema.parse({
            v: 1, delivery: 'next_turn', original: { sourceSessionId: 'worker-a', sourceMessage: { localId: 'quiet', seq: 9 } },
            event: { kind: 'helper_quiet' },
        }) };
        const pendingMessages = [followed('a1', 1, 'worker-a'), followed('b1', 2, 'worker-b'), followed('a2', 3, 'worker-a'), quiet];
        await act(async () => storage.getState().applySessions([createSessionFixture({ id: 'worker-a', serverId: homeA,
            metadata: { ...createSessionFixture().metadata!, summary: { text: 'Page', updatedAt: 1 } } })]));
        const screen = await renderScreen(React.createElement(AppSessionTranscriptSourceProvider, { sessionId: 's1',
            children: React.createElement(PendingMessagesTranscriptBlock, { sessionId: 's1', pendingMessages, discardedMessages: [] }) }));
        expect(['a1', 'b1', 'a2', 'a3'].map((id) => screen.findAllByTestId(`pendingMessages.row:${id}`).length)).toEqual([1, 1, 0, 0]);
        // The row says what waits: the latest update in words, and how many stand behind it.
        const row = () => screen.findByTestId('pendingMessages.row:a1');
        const finished = t('sessionWork.workerUpdate.state.finished');
        const words = () => JSON.stringify(row()!.findAll(node => typeof node.type === 'string').flatMap(node => node.children.filter(child => typeof child === 'string')));
        expect(words()).toContain(`Page ${t('sessionWork.workerUpdate.state.quiet')}`);
        expect(words()).toContain(t('sessionWork.workerUpdate.andMore', { count: 2 }));
        expect(words()).not.toContain(finished);
        // Opened, it says each of them, in the order they came; pressed again, it closes.
        await screen.pressByTestIdAsync('pendingMessages.message:a1');
        expect(words().split(finished)).toHaveLength(3);
        expect(words().indexOf(finished)).toBeLessThan(words().indexOf(t('sessionWork.workerUpdate.state.quiet')));
        expect(words()).not.toContain(t('sessionWork.workerUpdate.andMore', { count: 2 }));
        await screen.pressByTestIdAsync('pendingMessages.message:a1');
        expect(words()).toContain(t('sessionWork.workerUpdate.andMore', { count: 2 }));
        expect(renderedPendingOrder(screen)).toEqual(['a1', 'b1', 'a2', 'a3']);
    });

    it('exposes pending and discarded rows by their message-specific accessible names', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [
                { id: 'p1', text: 'first queued instruction', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} },
                { id: 'p2', text: 'second queued instruction', displayText: undefined, createdAt: 1, updatedAt: 1, localId: 'p2', rawRecord: {} },
            ],
            discardedMessages: [
                { id: 'd1', text: 'first discarded instruction', displayText: undefined, createdAt: 0, updatedAt: 0, discardedAt: 1, discardedReason: 'manual', localId: 'd1', rawRecord: {} },
                { id: 'd2', text: 'second discarded instruction', displayText: undefined, createdAt: 1, updatedAt: 1, discardedAt: 2, discardedReason: 'manual', localId: 'd2', rawRecord: {} },
            ],
        }));

        const pendingFirst = screen.findByTestId('pendingMessages.message:p1')?.props.accessibilityLabel;
        const pendingSecond = screen.findByTestId('pendingMessages.message:p2')?.props.accessibilityLabel;
        const discardedFirst = screen.findByTestId('pendingMessages.discarded.message:d1')?.props.accessibilityLabel;
        const discardedSecond = screen.findByTestId('pendingMessages.discarded.message:d2')?.props.accessibilityLabel;

        expect(pendingFirst).toContain('first queued instruction');
        expect(pendingSecond).toContain('second queued instruction');
        expect(discardedFirst).toContain('first discarded instruction');
        expect(discardedSecond).toContain('second discarded instruction');
        expect(pendingFirst).not.toBe(pendingSecond);
        expect(discardedFirst).not.toBe(discardedSecond);
    });

    it('uses the transcript markdown typography for pending message markdown rows', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: [{ id: 'p1', text: 'hello', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} }],
                discardedMessages: [],
            }));

        const markdownView = screen.findByType('MarkdownView' as any);
        // A precise pointer (this host, desktop web) reads the transcript at the `reading` role; touch keeps 16/24.
        expect(markdownView.props.textStyle).toEqual(TRANSCRIPT_MARKDOWN_TEXT_STYLES.precise);
        const message = screen.findByTestId('pendingMessages.message:p1');
        expect(flattenStyle(message!.props.style({ pressed: false }))).toMatchObject({
            textAlign: 'left',
        });
    });

    it('titles the queue with its count, so queued messages never read as delivered ones (owner 11-10)', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: [
                    { id: 'p1', text: 'hello', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} },
                    { id: 'p2', text: 'world', displayText: undefined, createdAt: 1, updatedAt: 1, localId: 'p2', rawRecord: {} },
                ],
                discardedMessages: [],
            }));

        const label = screen.findByTestId('pendingMessages.headerLabel');
        expect(label).toBeTruthy();
        expect(screen.getTextContent()).toContain('(2)');
        // A queue that fits its bound has nothing to expand.
        expect(screen.findByTestId('pendingMessages.headerToggle')).toBeNull();
    });

    describe('messages collected for a resting Session', () => {
        const waiting = (collectUntilMs: number | undefined) => ({ active: true, presence: 'online', thinking: false,
            agentState: collectUntilMs === undefined ? {} : { collectUntilMs } });
        async function renderQueue(ids: readonly string[]) {
            const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
            return renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1', pendingMessages: ids.map((id, index) => queuedMessage(id, index + 1)), discardedMessages: [] }));
        }
        const line = (screen: Awaited<ReturnType<typeof renderQueue>>) => screen.findByTestId('pendingMessages.headerLabel')?.props.children;
        afterEach(() => { vi.useRealTimers(); });

        it('says how many wait and when they go in, minute by minute, until the time is over', async () => {
            vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
            sessionValue = waiting(Date.now() + 120_000);
            const screen = await renderQueue(['p1', 'p2', 'p3']);
            expect(line(screen)).toBe('3 messages waiting, delivered in 2 minutes');
            await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
            expect(line(screen)).toBe('3 messages waiting, delivered in 1 minute');
            // Past the deadline it promises nothing any more: today's counted head stands until the Agent takes them.
            await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
            expect(line(screen)).toBe(`${t('session.pendingMessages.title')} (3)`);
            expect(screen.findByTestId('pendingMessages.deliverNow')).toBeNull();
        });

        it('says it for one message too, which has no counted head otherwise', async () => {
            sessionValue = waiting(Date.now() + 120_000);
            expect(line(await renderQueue(['p1']))).toBe('1 message waiting, delivered in 2 minutes');
        });

        it('delivers them now through the first waiting message', async () => {
            sessionValue = waiting(Date.now() + 120_000);
            const screen = await renderQueue(['p1', 'p2']);
            await screen.pressByTestIdAsync('pendingMessages.deliverNow');
            await expectSendNowAction({ localId: 'p1', deliveryIntent: 'interrupt_and_send' });
            expect(pendingWrites).toHaveLength(1);
        });

        it('leaves the queue as it is when the Session has no time for it', async () => {
            sessionValue = waiting(undefined);
            const screen = await renderQueue(['p1', 'p2']);
            expect(line(screen)).toBe(`${t('session.pendingMessages.title')} (2)`);
            expect(screen.findByTestId('pendingMessages.deliverNow')).toBeNull();
        });
    });

    it('lets a lone queued row say it is queued without a counted head over it (design ruling 2026-11-25)', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: [{ id: 'p1', text: 'hello', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} }],
                discardedMessages: [],
            }));

        expect(screen.findByTestId('pendingMessages.headerLabel')).toBeNull();
        expect(screen.findByTestId('pendingMessages.pendingAffordanceLabel:p1')?.props.children).toBe('Queued');
    });

    it('shows an unconfirmed direct Send without offering queue mutations', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [{ id: 'p1', localId: 'p1', text: 'hello', source: 'local_outbound', sendState: 'unconfirmed',
                deliveryStatus: 'queued', createdAt: 0, updatedAt: 0, rawRecord: {} }],
            discardedMessages: [],
        }));

        expect(screen.findByTestId('pendingMessages.pendingAffordanceLabel:p1')?.props.children)
            .toBe(t('session.pendingMessages.deliveryBlockedReasons.deliveryOutcomeUncertain'));
        expect(screen.findByTestId('pendingMessages.remove:p1')).toBeNull();
    });

    describe('the Session machine run (machine-pick-1204 group G)', () => {
        const queued = (id: string) => ({ id, text: 'Fix the flaky checkout test', displayText: undefined, createdAt: 0, updatedAt: 0, localId: id, rawRecord: {} });
        const steps = [
            { id: 'create', label: 'Create machine', state: 'succeeded' as const, durationMs: 6_000 },
            { id: 'install', label: 'Install Happier', state: 'running' as const, durationMs: 9_000 },
            { id: 'setup', label: 'Set up', state: 'pending' as const },
            { id: 'ready', label: 'Ready', state: 'pending' as const },
        ];
        async function renderWithRun(run: SessionManagedRunPresentation, rows: readonly string[]) {
            const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
            return renderScreen(React.createElement(SessionManagedRunContext.Provider, { value: run },
                React.createElement(PendingMessagesTranscriptBlock, {
                    sessionId: 's1', pendingMessages: rows.map(queued), discardedMessages: [],
                })));
        }

        it('stands the run directly above the queued message it waits for, and nowhere else', async () => {
            const run: SessionManagedRunPresentation = { kind: 'run', rowId: 'p1', title: 'Starting vercel-node22-7f3a', mark: null,
                steps, activeStepStartedAtMs: null, failure: null, busy: false, onCancel: vi.fn() };
            const owning = await renderWithRun(run, ['p1']);
            expect(owning.findByTestId('pendingMessages.managedRun.title')?.props.children).toBe('Starting vercel-node22-7f3a');
            await owning.unmount();
            // Another recipient's block (a run's own queue) never draws the Session's machine run.
            const other = await renderWithRun(run, ['p2']);
            expect(other.findByTestId('pendingMessages.managedRun')).toBeNull();
            await other.unmount();
        });

        it('offers Cancel while it runs, and the cause with Retry once it failed', async () => {
            const onCancel = vi.fn();
            const running = await renderWithRun({ kind: 'run', rowId: 'p1', title: 'Starting vercel-node22-7f3a', mark: null,
                steps, activeStepStartedAtMs: null, failure: null, busy: false, onCancel }, ['p1']);
            await act(async () => { invokeTestInstanceHandler(running.findByTestId('pendingMessages.managedRun.cancel')!, 'onPress'); });
            expect(onCancel).toHaveBeenCalledTimes(1);
            await running.unmount();
            const onRetry = vi.fn();
            const failed = await renderWithRun({ kind: 'run', rowId: 'p1', title: 'Couldn’t start vercel-node22-7f3a', mark: null,
                steps: [{ id: 'create', label: 'Create machine', state: 'failed', durationMs: 4_000 }], activeStepStartedAtMs: null,
                // A Session's failed start offers no Cancel: the Session exists, so its ways forward are Retry or another machine.
                failure: { cause: 'Vercel refused (Error managed_start_refused)' }, busy: false, onRetry }, ['p1']);
            expect(failed.findByTestId('pendingMessages.managedRun.cause')).not.toBeNull();
            expect(failed.findByTestId('pendingMessages.managedRun.cancel')).toBeNull();
            expect(failed.findByTestId('pendingMessages.managedRun.editSettings')).toBeNull();
            await act(async () => { invokeTestInstanceHandler(failed.findByTestId('pendingMessages.managedRun.retry')!, 'onPress'); });
            expect(onRetry).toHaveBeenCalledTimes(1);
            await failed.unmount();
        });

        it('leaves a failure without a known cause to the failed step above, and keeps its technical details', async () => {
            const screen = await renderWithRun({ kind: 'run', rowId: 'p1', title: 'Couldn’t start box', mark: null,
                steps: [{ id: 'create', label: 'Create machine', state: 'succeeded' }, { id: 'install', label: 'Install Happier', state: 'failed' }],
                activeStepStartedAtMs: null, failure: { cause: '', details: 'bootstrap.failed' }, busy: false }, ['p1']);
            expect(screen.findByTestId('pendingMessages.managedRun.details')).not.toBeNull();
            const row = screen.findByTestId('pendingMessages.managedRun.cause')!;
            expect(row.findAll(node => node.props.name === 'warning')).toEqual([]);
            await screen.unmount();
        });

        it.each([null, 'installation_failed'])('names what Cancel does when its producer says so (failure %s)', async cause => {
            const screen = await renderWithRun({ kind: 'run', rowId: 'p1', title: 'Starting box', mark: null, steps, activeStepStartedAtMs: null,
                failure: cause ? { cause } : null, busy: false, onCancel: vi.fn(), cancelLabel: 'Cancel and delete' }, ['p1']);
            expect(screen.findByTestId('pendingMessages.managedRun.cancel')?.props.accessibilityLabel).toBe('Cancel and delete');
            await screen.unmount();
        });

        it('says one-stage work (a wake) as one status line whose Cancel withdraws the message', async () => {
            const onCancel = vi.fn();
            const screen = await renderWithRun({ kind: 'line', rowId: 'p1', label: 'Starting gpu-box', startedAtMs: null, busy: false, onCancel }, ['p1']);
            expect(screen.findByTestId('pendingMessages.managedRun.line')).not.toBeNull();
            expect(screen.findByTestId('pendingMessages.managedRun')).toBeNull();
            await act(async () => { invokeTestInstanceHandler(screen.findByTestId('pendingMessages.managedRun.cancel')!, 'onPress'); });
            expect(onCancel).toHaveBeenCalledTimes(1);
            await screen.unmount();
        });
    });

    it('passes the main Session queue to the shared semantic reorder binding', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: [
                    { id: 'p1', text: 'one', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} },
                    { id: 'p2', text: 'two', displayText: undefined, createdAt: 1, updatedAt: 1, localId: 'p2', rawRecord: {} },
                ],
                discardedMessages: [],
            }));

        const list = screen.findByType('PendingMessagesDragReorderList');
        expect(list.props.sessionId).toBe('s1');
        expect(list.props.recipient).toBeNull();
        expect(list.props.onReorderIds).toBeUndefined();
    });

    it('keeps pending remove and send-now on the mounted exact Home', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = { active: true, presence: 'online', thinking: false };
        modalConfirm.mockResolvedValue(true);
        (await import('@/sync/domains/state/storageStore')).storage.getState()
            .activateProfileScope({ serverId: homeB, accountId: 'account-b' });
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            serverId: homeB,
            sessionId: 'same-session',
            pendingMessages: [
                queuedMessage('p1', 1),
                queuedMessage('p2', 2),
            ],
            discardedMessages: [],
        }));

        await screen.pressByTestIdAsync('pendingMessages.remove:p1');
        await screen.pressByTestIdAsync('pendingMessages.sendNow:p2');

        await expectPendingMutation('withdraw', 'p1', 'same-session', homeB);
        await expectSendNowAction({ localId: 'p2', deliveryIntent: 'interrupt_and_send' }, 'same-session', homeB);
    });

    it('draws no scroll track for a one-row queue whose rows fit its bound', async () => {
        // The last row's action targets keep their 24 px floor and reach a little under it; that is not queue to scroll.
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1', pendingMessages: [{ id: 'p1', text: 'hello', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} }],
            discardedMessages: [] }));
        const scroll = screen.findAll(node => node.props.testID === 'pendingMessages.scroll'
            && 'showsVerticalScrollIndicator' in node.props)[0];
        expect(scroll?.props.showsVerticalScrollIndicator).toBe(false);
        await screen.unmount();
    });

    it('keeps a queued row\'s actions in their band and reveals them on hover, like a committed message', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: [{ id: 'p1', text: 'hello', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} }],
                discardedMessages: [],
            }));

        // A hidden slot is not clickable: the shared reveal says so through the prop or, on web, its style.
        const overlayPointerEvents = () => {
            const overlay = screen.findHostByTestId('pendingMessages.actionsOverlay:p1')!;
            return overlay.props.pointerEvents ?? flattenStyle(overlay.props.style).pointerEvents;
        };
        expect(overlayPointerEvents()).toBe('none');
        expect(screen.findByTestId('pendingMessages.copy:p1')).toBeTruthy();
        await act(async () => {
            screen.findHostByTestId('pendingMessages.row:p1')!.props.onPointerEnter();
        });
        expect(overlayPointerEvents()).toBe('auto');

        const remove = screen.findByTestId('pendingMessages.remove:p1');
        expect(remove).toBeTruthy();
        expect(remove!.props.disabled).not.toBe(true);
        await act(async () => {
            screen.findHostByTestId('pendingMessages.row:p1')!.props.onPointerLeave();
        });
        expect(overlayPointerEvents()).toBe('none');
    });

    it('keeps the move handle touchable in Organize list without hovering the row', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        pendingOrganizeMode.active = true;
        try {
            const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: [queuedMessage('p1', 1), queuedMessage('p2', 2)],
                discardedMessages: [],
            }));
            expect(screen.findByTestId('pendingMessages.reorder:p1')).toBeTruthy();
            const overlay = screen.findHostByTestId('pendingMessages.actionsOverlay:p1')!;
            expect(overlay.props.pointerEvents ?? flattenStyle(overlay.props.style).pointerEvents).toBe('auto');
        } finally {
            pendingOrganizeMode.active = false;
        }
    });

    it('copies the visible pending-message text', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [{ id: 'p1', text: 'raw text', displayText: 'visible text', createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} }],
            discardedMessages: [],
        }));

        await screen.pressByTestIdAsync('pendingMessages.copy:p1');

        expect(writeClipboardText).toHaveBeenCalledWith('visible text');
    });

    it('reports clipboard failures', async () => {
        writeClipboardText.mockRejectedValueOnce(new DOMException('', 'NotAllowedError'));
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [{ id: 'p1', text: 'hello', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} }],
            discardedMessages: [],
        }));

        await screen.pressByTestIdAsync('pendingMessages.copy:p1');

        expect(modalAlert).toHaveBeenCalledWith(t('common.error'), t('items.failedToCopyToClipboard'));
    });

    it('anchors a pending-message menu to the visible press point', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [{ id: 'p1', text: 'x'.repeat(600), displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} }],
            discardedMessages: [],
        }));

        await act(async () => {
            invokeTestInstanceHandler(
                screen.findByTestId('pendingMessages.message:p1')!,
                'onPress',
                { nativeEvent: { pageX: 120, pageY: 360 } },
            );
        });

        const menu = screen.findByType('DropdownMenu' as any);
        expect(menu?.props.open).toBe(true);
        expect(menu?.props.popoverAnchor).toEqual({
            kind: 'rect',
            rect: { left: 120, top: 360, height: 1 },
        });
        expect(menu?.props.placement).toBe('auto-vertical');
        expect(menu?.props.matchTriggerWidth).toBe(false);

        await screen.pressByTestIdAsync('pendingMessages.menu.copy:p1');
        expect(writeClipboardText).toHaveBeenCalledWith('x'.repeat(600));
    });

    it('on a phone, hangs a pending-message menu from the bubble it acts on instead of covering it', async () => {
        windowSize.width = 390;
        windowSize.height = 844;
        vi.stubGlobal('navigator', { ...globalThis.navigator, userAgent: 'iPhone', maxTouchPoints: 5 });
        try {
            const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
            const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: [{ id: 'p1', text: 'Reply only when this Session can run again.', displayText: undefined,
                    createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} }],
                discardedMessages: [],
            }));
            const bubble = { getBoundingClientRect: () => ({ left: 80, top: 600, width: 294, height: 72 }) };
            await act(async () => {
                invokeTestInstanceHandler(screen.findByTestId('pendingMessages.message:p1')!, 'onPress',
                    { nativeEvent: { pageX: 200, pageY: 620 }, currentTarget: bubble });
            });
            const menu = screen.findByType('DropdownMenu' as any);
            expect(menu?.props.open).toBe(true);
            // Placed above or below the bubble's edge by the menu's auto-vertical placement, never at the press point.
            expect(menu?.props.popoverAnchor).toEqual({ kind: 'view', ref: { current: bubble } });
            expect(menu?.props.placement).toBe('auto-vertical');
        } finally {
            windowSize.width = 1280;
            windowSize.height = 900;
            vi.unstubAllGlobals();
        }
    });

    it('sends steer-now directly while a steer-capable session is thinking and does not abort the turn', async () => {
	        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
	        sessionValue = createFreshSteerCapableSession();

        const message = createPendingMessageFixture({ id: 'storage-p1', text: 'hello', localId: 'canonical-local-p1',
            source: 'server_pending', deliveryStatus: 'accepted', pendingDeliveryStatus: 'server_queued' });

        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: [message],
                discardedMessages: [],
            }));

        await hoverPendingMessageRow(screen, 'storage-p1');

        const steerNow = screen.findByTestId('pendingMessages.steerNow:storage-p1');
        expect(steerNow).toBeTruthy();

        await screen.pressByTestIdAsync('pendingMessages.steerNow:storage-p1');

        expect(sessionRpcRequests.filter(request => request.method.endsWith(':abort'))).toEqual([]);
        expect(modalConfirm).toHaveBeenCalledTimes(0);
        await vi.waitFor(() => expect(pendingWrites).toHaveLength(1));
        await expectSendNowAction({ localId: 'canonical-local-p1', deliveryIntent: 'steer_now' });
    });

    it('dispatches a later exact steer target without mutating durable FIFO order', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = createFreshSteerCapableSession();

        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [
                queuedMessage('a', 0),
                queuedMessage('b', 1),
                queuedMessage('c', 2),
            ],
            discardedMessages: [],
        }));

        await hoverPendingMessageRow(screen, 'c');
        await screen.pressByTestIdAsync('pendingMessages.steerNow:c');

        expect(renderedPendingOrder(screen)).toEqual(['a', 'b', 'c']);
        expect(pendingWrites.filter(request => request.path.endsWith('/reorder'))).toEqual([]);
        await expectSendNowAction({ localId: 'c', deliveryIntent: 'steer_now' });
    });

    it('does not reprioritize when steer-now targets the head message', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = createFreshSteerCapableSession();

        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [
                { id: 'a', text: 'aaa', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'a', rawRecord: {} },
                { id: 'b', text: 'bbb', displayText: undefined, createdAt: 1, updatedAt: 1, localId: 'b', rawRecord: {} },
                { id: 'c', text: 'ccc', displayText: undefined, createdAt: 2, updatedAt: 2, localId: 'c', rawRecord: {} },
            ],
            discardedMessages: [],
        }));

        await hoverPendingMessageRow(screen, 'a');
        await screen.pressByTestIdAsync('pendingMessages.steerNow:a');

        expect(pendingWrites.filter(request => request.path.endsWith('/reorder'))).toEqual([]);
        await expectSendNowAction({ localId: 'a', deliveryIntent: 'steer_now' });
    });

    it('dispatches a later exact send-now target without mutating durable FIFO order', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = createFreshSteerCapableSession();
        modalConfirm.mockResolvedValueOnce(true);

        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [
                queuedMessage('a', 0),
                queuedMessage('b', 1),
                queuedMessage('c', 2),
            ],
            discardedMessages: [],
        }));

        await hoverPendingMessageRow(screen, 'c');
        await screen.pressByTestIdAsync('pendingMessages.sendNow:c');

        expect(renderedPendingOrder(screen)).toEqual(['a', 'b', 'c']);
        expect(pendingWrites.filter(request => request.path.endsWith('/reorder'))).toEqual([]);
        await expectSendNowAction({ localId: 'c', deliveryIntent: 'interrupt_and_send' });
    });

    it('preserves durable FIFO order when the send-now action fails', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = createFreshSteerCapableSession();
        modalConfirm.mockResolvedValueOnce(true);
        pendingResponse = () => Response.json({ error: 'send_failed' }, { status: 500 });

        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [
                queuedMessage('a', 0),
                queuedMessage('b', 1),
                queuedMessage('c', 2),
            ],
            discardedMessages: [],
        }));

        await hoverPendingMessageRow(screen, 'c');
        await screen.pressByTestIdAsync('pendingMessages.sendNow:c');

        expect(renderedPendingOrder(screen)).toEqual(['a', 'b', 'c']);
        expect(pendingWrites.filter(request => request.path.endsWith('/reorder'))).toEqual([]);
        await expectSendNowAction({ localId: 'c', deliveryIntent: 'interrupt_and_send' });
        expect(pendingWrites.filter(request => request.method === 'DELETE')).toEqual([]);
        expect(pendingWrites.filter(request => request.path.endsWith('/discard'))).toEqual([]);
        await vi.waitFor(() => expect(modalAlert).toHaveBeenCalledTimes(1));
    });

    it('offers Re-queue as the only recovery for a manual discard even on a steerable Session', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = createFreshSteerCapableSession();
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [],
            discardedMessages: [
                { id: 'discarded-projection-d1', text: 'hello', displayText: undefined, createdAt: 0, updatedAt: 0, discardedAt: 1, discardedReason: 'manual', localId: 'canonical-local-d1', rawRecord: {} },
            ],
        }));

        await hoverDiscardedMessageRow(screen, 'discarded-projection-d1');

        expect(screen.findByTestId('pendingMessages.discarded.steerNow:discarded-projection-d1')).toBeNull();
        expect(screen.findByTestId('pendingMessages.discarded.sendNow:discarded-projection-d1')).toBeNull();

        await screen.pressByTestIdAsync('pendingMessages.discarded.requeue:discarded-projection-d1');
        await expectPendingMutation('restore', 'canonical-local-d1');
        await vi.waitFor(() => expect(pendingWrites).toHaveLength(1));
    });

    it.each(['dismissed_uncertain', 'resent_as_new'] as const)(
        'keeps %s uncertainty tombstones visible but non-mutating',
        async (discardedReason) => {
            const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
            sessionValue = createFreshSteerCapableSession();
            const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: [],
                discardedMessages: [{
                    id: 'd1', localId: 'd1', text: 'archived uncertainty', displayText: undefined,
                    createdAt: 0, updatedAt: 0, discardedAt: 1, discardedReason, rawRecord: {},
                }],
            }));

            expect(screen.findByTestId('pendingMessages.discarded.row:d1')).toBeTruthy();
            await hoverDiscardedMessageRow(screen, 'd1');
            expect(screen.findByTestId('pendingMessages.discarded.copy:d1')).toBeTruthy();
            expect(screen.findByTestId('pendingMessages.discarded.requeue:d1')).toBeNull();
            expect(screen.findByTestId('pendingMessages.discarded.remove:d1')).toBeNull();
            expect(screen.findByTestId('pendingMessages.discarded.steerNow:d1')).toBeNull();
            expect(screen.findByTestId('pendingMessages.discarded.sendNow:d1')).toBeNull();

            await act(async () => {
                invokeTestInstanceHandler(
                    screen.findByTestId('pendingMessages.discarded.message:d1')!,
                    'onPress',
                    { nativeEvent: { pageX: 180, pageY: 400 } },
                );
            });
            await screen.pressByTestIdAsync('pendingMessages.discarded.menu.copy:d1');
            expect(writeClipboardText).toHaveBeenCalledWith('archived uncertainty');
        },
    );

    it('does not offer steer-now when stale thinking follows a completed primary turn projection', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = {
            ...createFreshSteerCapableSession(),
            thinkingAt: 1_000,
            latestTurnStatus: 'completed',
            latestTurnStatusObservedAt: 2_000,
        };

        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [{ id: 'p1', text: 'hello', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} }],
            discardedMessages: [],
        }));

        await hoverPendingMessageRow(screen, 'p1');

        expect(screen.findByTestId('pendingMessages.steerNow:p1')).toBeNull();
    });

    it('uses canonical input readiness when an inactive runtime retains an in-progress turn', async () => {
        const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(130_000);
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = {
            thinking: false,
            active: false,
            activeAt: 100_000,
            presence: 'online',
            latestTurnStatus: 'in_progress',
            latestTurnStatusObservedAt: 129_500,
            agentStateVersion: 0,
            agentState: {
                controlledByUser: false,
                capabilities: {
                    inFlightSteer: true,
                    inFlightSteerSupported: true,
                    inFlightSteerAvailable: true,
                },
            },
        };

        try {
            const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: [{ id: 'p1', text: 'hello', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} }],
                discardedMessages: [],
            }));

            // An inactive runtime is not running, so it offers no in-flight steering to explain.
            expect(screen.findByTestId('pendingMessages.nonSteerableNotice')).toBeNull();

            await hoverPendingMessageRow(screen, 'p1');

            expect(screen.findByTestId('pendingMessages.steerNow:p1')).toBeNull();
            expect(screen.findByTestId('pendingMessages.sendNow:p1')).toBeTruthy();
            expect(screen.findByTestId('pendingMessages.edit:p1')).toBeTruthy();
            expect(screen.findByTestId('pendingMessages.remove:p1')).toBeTruthy();
        } finally {
            nowSpy.mockRestore();
        }
    });

    it('keeps force-send available when a recent in-progress turn is no longer live', async () => {
        const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(130_000);
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = {
            thinking: false,
            active: false,
            activeAt: 100_000,
            presence: 'offline',
            latestTurnStatus: 'in_progress',
            latestTurnStatusObservedAt: 129_500,
            agentStateVersion: 1,
            agentState: {
                controlledByUser: false,
                capabilities: {
                    inFlightSteer: true,
                    inFlightSteerSupported: true,
                    inFlightSteerAvailable: true,
                },
            },
        };

        try {
            const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: [{ id: 'p1', text: 'hello', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} }],
                discardedMessages: [],
            }));

            await hoverPendingMessageRow(screen, 'p1');

            expect(screen.findByTestId('pendingMessages.steerNow:p1')).toBeNull();
            expect(screen.findByTestId('pendingMessages.sendNow:p1')).toBeTruthy();
            expect(screen.findByTestId('pendingMessages.edit:p1')).toBeTruthy();
            expect(screen.findByTestId('pendingMessages.remove:p1')).toBeTruthy();
        } finally {
            nowSpy.mockRestore();
        }
    });


    /**
     * CALM-1110: a blocked row states its reason as meta in its own status row ("Blocked · reason"), never as a
     * separate bordered notice. Where the row is narrow the reason wraps, so the person can read all of it.
     */
    it('states a blocked reason whole inside the status row and paints no separate notice', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const row = (overrides: Partial<PendingMessage>): PendingMessage => ({
            id: 'p1',
            localId: 'p1',
            text: 'hello',
            displayText: undefined,
            createdAt: 0,
            updatedAt: 0,
            rawRecord: {},
            source: 'server_pending',
            ...overrides,
        } as PendingMessage);

        const cases: readonly Readonly<{ blocked: boolean; message: PendingMessage }>[] = [
            { blocked: false, message: row({ pendingDeliveryStatus: 'server_queued' }) },
            { blocked: false, message: row({ pendingDeliveryStatus: 'server_delivering' }) },
            { blocked: false, message: row({ source: 'local_outbound' }) },
            { blocked: false, message: row({ source: 'local_outbound', sendState: 'failed' }) },
            { blocked: true, message: row({ pendingDeliveryStatus: 'blocked', pendingDeliveryBlockedReason: 'provider_unavailable_before_acceptance' }) },
        ];

        for (const { blocked, message } of cases) {
            const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: [message],
                discardedMessages: [],
            }));
            const label = JSON.stringify(message.pendingDeliveryStatus ?? message.sendState ?? message.source);
            expect(screen.findByTestId('pendingMessages.blockedDeliveryNotice:p1'), label).toBeNull();
            const reason = screen.findByTestId('pendingMessages.blockedDeliveryReason:p1');
            expect(reason !== null, label).toBe(blocked);
            if (!reason) continue;
            const affordance = screen.findByTestId('pendingMessages.pendingAffordance:p1')!;
            expect(affordance.findAll(node => node === reason)).toHaveLength(1);
            for (let node: typeof reason.parent = reason; node && node !== affordance; node = node.parent) {
                expect(node.props.numberOfLines).toBeUndefined();
            }
            const reasonText = t('session.pendingMessages.deliveryBlockedReasons.providerUnavailableBeforeAcceptance');
            expect(String(affordance.props.accessibilityLabel)).toContain(reasonText);
        }
    });

    describe('a message that could not be sent', () => {
        const refused = (id: string, overrides: Partial<PendingMessage> = {}): PendingMessage => ({
            ...queuedMessage(id, Number(id.slice(1))), source: 'server_pending', pendingDeliveryStatus: 'blocked',
            pendingDeliveryBlockedReason: 'attempt_expired_before_write', ...overrides,
        });
        const reason = () => t('session.pendingMessages.deliveryBlockedReasons.attemptExpiredBeforeWrite');
        async function renderRefused(messages: readonly PendingMessage[], failure: SessionDeliveryFailureLine | null = null) {
            const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
            sessionValue = { active: true, presence: 'online', thinking: false };
            return renderScreen(<SessionDeliveryFailureContext.Provider value={failure}>
                <PendingMessagesTranscriptBlock sessionId="s1" serverId={homeA} pendingMessages={messages} discardedMessages={[]} />
            </SessionDeliveryFailureContext.Provider>);
        }
        const shows = (screen: Awaited<ReturnType<typeof renderScreen>>, part: string, id: string) =>
            screen.findByTestId(`pendingMessages.${part}:${id}`) !== null;

        it('says why under the message, with one step in words and the other actions behind More', async () => {
            const screen = await renderRefused([refused('p1')]);
            expect(screen.findByTestId('pendingMessages.blockedDeliveryReason:p1')?.props.children).toBe(reason());
            // The reason already says it wasn't sent: no state word beside it.
            expect(shows(screen, 'pendingAffordanceLabel', 'p1')).toBe(false);
            for (const quiet of ['copy', 'markDeliveryHandled', 'remove']) expect(shows(screen, quiet, 'p1'), quiet).toBe(false);
            expect(screen.getTextContent()).toContain(t('session.pendingMessages.actions.sendAgain'));

            await screen.pressByTestIdAsync('pendingMessages.more:p1');
            for (const quiet of ['menu.copy', 'markDeliveryHandled', 'remove']) expect(shows(screen, quiet, 'p1'), quiet).toBe(true);

            await screen.pressByTestIdAsync('pendingMessages.sendNow:p1');
            await expectSendNowAction({ localId: 'p1', deliveryIntent: 'interrupt_and_send' });
        });

        it.each([false, true])('recovers the exact blocked guest input with the Session active=%s', async active => {
            const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
            const machineId = 'guest-input-machine';
            waitingInputMachine = createPlainSharedMachineRowFixture({ id: machineId, custodianAccountId: 'machine-owner',
                machine: createMachineFixture({ id: machineId, active: true, activeAt: Date.now(), access: {
                    custodian: { accountId: 'machine-owner', displayName: 'Machine owner' },
                    role: 'use', resourceMode: 'plain', accessState: 'ready', sessionStart: 'scoped',
                } }),
            });
            sessionValue = { active, presence: active ? 'online' : 'offline', thinking: false, activeAt: active ? Date.now() : 1,
                latestTurnStatus: 'completed', access: createSessionAccessFixture('owner'),
                metadata: writeSessionExplicitStopV1ToMetadata({ path: '/repo', machineId, host: 'machine', flavor: 'claude' },
                    { v: 1, cause: 'explicit_stop', requestId: 'person-stop', requestedAtMs: 2 }),
                pendingActivationAuthorization: active
                    ? { requestId: 'second', requestedAt: Date.now(), status: 'waiting' }
                    : { requestId: 'first', requestedAt: 4, status: 'failed', failureCode: 'runtime_start_failed' },
                pendingActivationFailureDetails: active ? null : { reason: 'identity-unavailable' },
            };
            const first = refused('first', { createdAt: 3, updatedAt: 5, pendingDeliveryBlockedReason: 'session_input_target_unavailable',
                pendingRecovery: { canSendAsNew: false } });
            const second = queuedMessage('second', 6);
            const screen = await renderScreen(<PendingMessagesTranscriptBlock sessionId="s1" serverId={homeA}
                pendingMessages={[first, second]} discardedMessages={[]} />);
            try {
                expect(screen.findByTestId('pendingMessages.blockedDeliveryReason:first')?.props.children).toBe(t(active
                    ? 'session.pendingMessages.discarded.failedTitle' : 'session.pendingMessages.deliveryBlockedReasons.startNotPossible'));
                expect(screen.getTextContent()).toContain(t('session.pendingMessages.queuedReasons.waitingForBlockedPredecessor'));
                const retry = active ? 'sendNow' : 'deliverAndResume';
                await screen.pressByTestIdAsync(`pendingMessages.${retry}:first`);
                await vi.waitFor(() => expect(pendingWrites.map(({ home, accountId, method, path, body }) =>
                    ({ home, accountId, method, path, body }))).toEqual([{
                    home: 'a', accountId: 'account-a', method: 'PATCH', path: `${pendingPath('first')}/action`,
                    body: active ? { requestedAction: { v: 1, kind: 'send_now' } }
                        : { requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true },
                }]));
            } finally { await screen.unmount(); }
        });

        it('states the Session failure once, under the message that carries it, with the step that helps', async () => {
            const onPress = vi.fn();
            const config = { pendingDeliveryBlockedReason: 'runtime_config_blocked' as const };
            const screen = await renderRefused([refused('p1', config), refused('p2', config)],
                { rowId: 'p1', text: 'Not sent: the model is gone.', detail: 'Pick one your account has.', action: { label: 'Choose model', onPress } });
            expect(screen.getTextContent().split('Not sent: the model is gone.')).toHaveLength(2);
            // The step says what to do; its longer explanation waits in the shared tooltip.
            expect(screen.getTextContent()).not.toContain('Pick one your account has.');
            expect(screen.findByTestId('pendingMessages.pendingAffordance:p1')?.props.accessibilityLabel).toContain('Pick one your account has.');
            await screen.pressByTestIdAsync('pendingMessages.recovery:p1');
            expect(onPress).toHaveBeenCalledOnce();
            for (const id of ['p1', 'p2']) {
                expect(shows(screen, 'sendNow', id), id).toBe(false);
                expect(shows(screen, 'more', id), id).toBe(true);
            }
            expect(shows(screen, 'recovery', 'p2')).toBe(false);
            expect(screen.findByTestId('pendingMessages.pendingAffordanceLabel:p2')?.props.children)
                .toBe(t('session.pendingMessages.deliveryStatus.blocked'));
        });

        it('heads a pool without a usable account with what the pool needs, not a missing "fallback"', async () => {
            const { presentSessionActivationFailure } = await import('../presentation/sessionRuntimeIssuePresentation');
            const { message, detail } = presentSessionActivationFailure({ reason: 'spawn-rejected', spawnErrorCode: 'SPAWN_VALIDATION_FAILED',
                runtimeReason: 'no_eligible_member' });
            const screen = await renderRefused([refused('p1', { pendingDeliveryBlockedReason: 'runtime_config_blocked' })],
                { rowId: 'p1', text: message, detail });
            expect(screen.getTextContent()).toContain('This pool needs a usable account');
            expect(screen.getTextContent()).not.toContain('fallback');
        });

        it('offers Send again where the Session failure has no step of its own', async () => {
            const screen = await renderRefused([refused('p1', { pendingDeliveryBlockedReason: 'runtime_config_blocked' })],
                { rowId: 'p1', text: 'Not sent: the session couldn’t start.' });
            await screen.pressByTestIdAsync('pendingMessages.sendNow:p1');
            await expectSendNowAction({ localId: 'p1', deliveryIntent: 'interrupt_and_send' });
        });

        it('says a cause two messages share once and keeps a step under each', async () => {
            const screen = await renderRefused([refused('p1'), refused('p2')]);
            expect(shows(screen, 'blockedDeliveryReason', 'p1')).toBe(true);
            expect(shows(screen, 'blockedDeliveryReason', 'p2')).toBe(false);
            expect(screen.findByTestId('pendingMessages.pendingAffordance:p2')?.props.accessibilityLabel).toContain(reason());
            for (const id of ['p1', 'p2']) expect(shows(screen, 'sendNow', id), id).toBe(true);
        });

        it('gives messages under "Not sent" the same line: why once, Send again in words, the rest behind More', async () => {
            const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
            sessionValue = { active: true, presence: 'online', thinking: false };
            const notSent = (id: string, at: number) => createDiscardedPendingMessageFixture({ ...queuedMessage(id, at),
                discardedAt: at, discardedReason: 'model_not_granted',
                accountActor: { v: 1, serverId: homeA, accountId: 'account-a', profile: null } });
            const screen = await renderScreen(<PendingMessagesTranscriptBlock sessionId="s1" serverId={homeA} pendingMessages={[]}
                discardedMessages={[notSent('n1', 1), notSent('n2', 2)]} onEditPendingMessage={async () => undefined} />);
            const why = t('session.pendingMessages.admissionRejected.modelNotGranted');
            expect(screen.getTextContent().split(why)).toHaveLength(2);
            expect(screen.getTextContent().split(t('session.pendingMessages.actions.sendAgain'))).toHaveLength(3);
            for (const quiet of ['copy', 'edit', 'remove']) expect(shows(screen, `discarded.${quiet}`, 'n1'), quiet).toBe(false);
            await screen.pressByTestIdAsync('pendingMessages.discarded.more:n1');
            for (const quiet of ['menu.copy', 'edit', 'remove']) expect(shows(screen, `discarded.${quiet}`, 'n1'), quiet).toBe(true);
            await screen.pressByTestIdAsync('pendingMessages.discarded.requeue:n1');
            await expectPendingMutation('restore', 'n1');
        });

        it('leaves a Workflow’s discarded input for the Run to resume', async () => {
            const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
            sessionValue = { active: true, presence: 'online', thinking: false };
            const notSent = createDiscardedPendingMessageFixture({ ...queuedMessage('step', 1),
                discardedAt: 1, discardedReason: 'model_not_granted',
                pendingRecovery: { canSendAsNew: false, restoreBlocked: true },
                accountActor: { v: 1, serverId: homeA, accountId: 'account-a', profile: null } });
            const screen = await renderScreen(<PendingMessagesTranscriptBlock sessionId="s1" serverId={homeA} pendingMessages={[]}
                discardedMessages={[notSent]} />);
            expect(shows(screen, 'discarded.requeue', 'step')).toBe(false);
            await screen.pressByTestIdAsync('pendingMessages.discarded.more:step');
            expect(shows(screen, 'discarded.menu.requeue', 'step')).toBe(false);
            expect(shows(screen, 'discarded.menu.copy', 'step')).toBe(true);
        });

        it('leaves a usage limit to the card above the composer, in the queue and under "Not sent"', async () => {
            const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
            sessionValue = { active: true, presence: 'online', thinking: false };
            const queued = refused('p1', { pendingDeliveryBlockedReason: 'provider_rejected_before_acceptance', pendingDeliveryRuntimeIssue: {
                v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit', code: 'usage_limit', occurredAt: 1 } });
            const notSent = createDiscardedPendingMessageFixture({ ...queuedMessage('n1', 2), discardedAt: 2, discardedReason: 'resume_failed',
                pendingFailure: { code: 'resume_failed' as const, errorDetail: { kind: 'launch_error' as const, code: 'CHILD_EXITED_BEFORE_WEBHOOK',
                    failureCause: { phase: 'thread_open' as const, failureReason: 'usage_limit' as const } } } });
            const render = (card: string | null) => <VisibleUsageLimitFailureContext.Provider value={card}>
                <PendingMessagesTranscriptBlock sessionId="s1" serverId={homeA} pendingMessages={[queued]} discardedMessages={[notSent]} />
            </VisibleUsageLimitFailureContext.Provider>;
            const screen = await renderScreen(render(null));
            for (const [part, id] of [['blockedDeliveryReason', 'p1'], ['discarded.reason', 'n1']] as const) expect(shows(screen, part, id), part).toBe(true);
            await screen.update(render('usage-limit:claude:turn:1'));
            for (const [part, id] of [['blockedDeliveryReason', 'p1'], ['discarded.reason', 'n1']] as const) expect(shows(screen, part, id), part).toBe(false);
            // The step and the other actions stay.
            expect(shows(screen, 'more', 'p1')).toBe(true);
            expect(shows(screen, 'discarded.requeue', 'n1')).toBe(true);
        });

        it('leads messages refused by one cause to the Session step once, and offers none that would be refused again', async () => {
            const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
            const onPress = vi.fn();
            const notSent = (id: string, at: number) => createDiscardedPendingMessageFixture({ ...queuedMessage(id, at),
                discardedAt: at, discardedReason: 'resume_failed', pendingFailure: { code: 'resume_failed' as const, errorDetail: {
                    kind: 'provider_error' as const, providerError: createProviderErrorV1('provider_not_enabled_on_machine', { connectionId: 'pc_off' }) } } });
            const screen = await renderScreen(<SessionDeliveryFailureContext.Provider value={{ rowId: 'n1', text: 'Provider is off',
                action: { label: 'Review connection', onPress } }}>
                <PendingMessagesTranscriptBlock sessionId="s1" serverId={homeA} pendingMessages={[]} discardedMessages={[notSent('n1', 1), notSent('n2', 2)]} />
            </SessionDeliveryFailureContext.Provider>);
            expect(screen.getTextContent().split('Provider is off')).toHaveLength(2);
            expect(screen.getTextContent()).not.toContain(t('settingsProviders.errors.notEnabledOnMachineTitle'));
            await screen.pressByTestIdAsync('pendingMessages.recovery:n1');
            expect(onPress).toHaveBeenCalledOnce();
            for (const id of ['n1', 'n2']) {
                expect(shows(screen, 'discarded.requeue', id), id).toBe(false);
                expect(shows(screen, 'discarded.more', id), id).toBe(true);
            }
        });

        it('folds a long message so its reason and step stay in view', async () => {
            const screen = await renderRefused([refused('p1', { text: 'A long message. '.repeat(80) })]);
            expect(shows(screen, 'viewMore', 'p1')).toBe(true);
        });
    });

    it('gives a launch-owned first message no second writer and settles a refusal on the row with its draft', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const { t } = await import('@/text');
        const draftId = '00000000-0000-4000-8000-000000000081';
        launchDraftId = draftId;
        const account = await captureLazyActionAccountContext(homeA);
        const scope = account.accountLifetime.scope;
        await prepareSessionDraftPersistenceStorage();
        writeNewSessionDraft({ scope, draftId, materializationIntent: 'userEdit', patch: { text: 'Start here' } });
        expect(await flushSessionDraft({ scope, address: { kind: 'newSession', draftId } })).toEqual({ status: 'clean' });
        const savedDraft = getSessionDraftSnapshot(scope, { kind: 'newSession', draftId });
        const launchRow = (pendingLaunch: PendingMessage['pendingLaunch']): PendingMessage => ({
            id: 'first-turn', localId: 'first-turn', text: 'Start here', createdAt: 0, updatedAt: 0, rawRecord: {},
            source: 'local_outbound', pendingLaunch,
        });
        const menuIds = (screen: Awaited<ReturnType<typeof renderScreen>>) => screen.findAllByType('DropdownMenuItem')
            .map(item => String(item.props.testID ?? item.props.title));

        const starting = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1', serverId: homeA, pendingMessages: [launchRow({ state: 'starting' })], discardedMessages: [],
        }));
        expect(starting.findByTestId('pendingMessages.startingIndicator:first-turn')).toBeTruthy();
        expect(starting.findByTestId('pendingMessages.pendingAffordanceLabel:first-turn')?.props.children).toBe(t('newSession.startingSession'));
        await hoverPendingMessageRow(starting, 'first-turn');
        for (const control of ['retrySend', 'remove', 'sendNow', 'reorder', 'openDraft']) {
            expect(starting.findByTestId(`pendingMessages.${control}:first-turn`), control).toBeNull();
        }
        await starting.pressByTestIdAsync('pendingMessages.message:first-turn');
        expect(menuIds(starting)).toEqual(['pendingMessages.menu.copy:first-turn']);

        const failed = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1', serverId: homeA, discardedMessages: [],
            pendingMessages: [launchRow({ state: 'failed', message: 'The selected model is unavailable.', draftId })],
        }));
        expect(failed.findByTestId('pendingMessages.pendingAffordanceLabel:first-turn')?.props.children)
            .toBe(t('session.pendingMessages.deliveryStatus.notStarted'));
        expect(failed.findByTestId('pendingMessages.blockedDeliveryReason:first-turn')?.props.children)
            .toBe('The selected model is unavailable.');
        expect(failed.findByTestId('pendingMessages.openDraft:first-turn')).toBeTruthy();
        expect(failed.findByTestId('pendingMessages.retrySend:first-turn')).toBeNull();
        await failed.pressByTestIdAsync('pendingMessages.message:first-turn');
        expect(menuIds(failed)).toEqual(['pendingMessages.menu.copy:first-turn', 'pendingMessages.menu.openDraft:first-turn']);
        // Open draft is the public `session.draft.open` Action agents reach too, never a private route push.
        await failed.pressByTestIdAsync('pendingMessages.openDraft:first-turn');
        await vi.waitFor(() => expect(navigation.pushes).toEqual([{ pathname: '/new', params: {
            draftId, draftServerId: homeA, draftAccountId: 'account-a',
        } }]));
        expect(getSessionDraftSnapshot(scope, { kind: 'newSession', draftId })).toEqual(savedDraft);
        expect(pendingWrites.filter(request => request.method === 'POST' && request.path.endsWith('/pending'))).toEqual([]);
        expect(pendingWrites.filter(request => request.method === 'DELETE')).toEqual([]);
        expect(pendingWrites.filter(request => request.path.endsWith('/discard'))).toEqual([]);
    });

    it('keeps direct send and steer actions available without a provider reissue action for blocked pending delivery rows', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = createFreshSteerCapableSession();
        modalConfirm.mockResolvedValueOnce(true);

        const pendingMessage: PendingMessage = {
            id: 'p1',
            localId: 'p1',
            text: 'blocked delivery',
            displayText: undefined,
            createdAt: 0,
            updatedAt: 0,
            rawRecord: {},
            source: 'server_pending',
            pendingDeliveryStatus: 'blocked',
            pendingDeliveryBlockedReason: 'provider_unavailable_before_acceptance',
        } as PendingMessage;
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            serverId: homeA,
            pendingMessages: [pendingMessage],
            discardedMessages: [],
        }));

        await hoverPendingMessageRow(screen, 'p1');
        await screen.pressByTestIdAsync('pendingMessages.more:p1');

        expect(screen.findByTestId('pendingMessages.blockedDeliveryReason:p1')).toBeTruthy();
        expect(screen.findByTestId('pendingMessages.retryDelivery:p1')).toBeNull();
        expect(screen.findByTestId('pendingMessages.markDeliveryHandled:p1')).toBeTruthy();
        expect(screen.findByTestId('pendingMessages.steerNow:p1')).toBeTruthy();
        expect(screen.findByTestId('pendingMessages.sendNow:p1')).toBeTruthy();

        expect(pendingWrites.filter(request => request.method === 'POST' && request.path.endsWith('/pending'))).toEqual([]);
        expect(sessionRpcRequests.filter(request => request.method.endsWith(':abort'))).toEqual([]);

        await screen.pressByTestIdAsync('pendingMessages.markDeliveryHandled:p1');
        await expectPendingMutation('delivery/handled', 'p1');
        await vi.waitFor(() => expect(pendingWrites).toHaveLength(1));
        expect(pendingWrites.filter(request => request.path.endsWith('/delivery/handled'))).toHaveLength(1);
    });

    it('splits the action row gap between neighbouring touch targets, so Edit never lands on Remove', async () => {
        const { HappierUiPlatformProvider } = await import('@happier-dev/plugin-ui/environment');
        const { layoutHitArea, hitAreaOverlap } = await import('@/dev/testkit/harness/hitFrameReach');
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = createFreshSteerCapableSession();
        const pendingMessage = {
            id: 'p1', localId: 'p1', text: 'queued message', displayText: undefined, createdAt: 0, updatedAt: 0,
            rawRecord: {}, source: 'server_pending', pendingDeliveryStatus: 'server_queued',
        } as PendingMessage;
        const screen = await renderScreen(
            <HappierUiPlatformProvider platform={{ platform: 'ios', colorScheme: 'light' }}>
                <PendingMessagesTranscriptBlock sessionId="s1" serverId="home-a" pendingMessages={[pendingMessage]} discardedMessages={[]}
                    onEditPendingMessage={async () => undefined} />
            </HappierUiPlatformProvider>,
        );
        await hoverPendingMessageRow(screen, 'p1');
        const row = flattenStyle(screen.findHostByTestId('pendingMessages.actionsOverlay:p1')!.props.style);
        const drawn = { width: 18, height: 18 };
        const edit = await layoutHitArea(() => screen.findHostByTestId('pendingMessages.edit:p1'), drawn);
        const remove = await layoutHitArea(() => screen.findHostByTestId('pendingMessages.remove:p1'), drawn);
        // Neighbours meet halfway across the row's real gap; the destructive Remove never takes Edit's side.
        expect(hitAreaOverlap(edit, remove, { axis: 'horizontal', gap: Number(row.gap) })).toBe(0);
        // Above the row is the message's own press target: each action reaches only half the gap to it.
        expect(edit.insets.top).toBeLessThanOrEqual(Number(row.marginTop) / 2);
        expect(remove.insets.top).toBeLessThanOrEqual(Number(row.marginTop) / 2);
        // The band leaves enough room that each small action still meets the 24 px pointer floor (WCAG 2.5.8).
        for (const area of [edit, remove]) {
            expect(drawn.width + area.insets.left + area.insets.right).toBeGreaterThanOrEqual(24);
            expect(drawn.height + area.insets.top + area.insets.bottom).toBeGreaterThanOrEqual(24);
        }
    });

    it.each([
        // An effect may already have started, so this reason gets its own sentence instead of the
        // generic `unknown` label ("Delivery status needs review"), which reads like nothing was sent.
        ['delivery_outcome_uncertain', 'This may already have reached the agent — check before resending'],
    ] as const)('keeps effect-possible blocked reason %s visible with truthful manual recovery actions', async (
        pendingDeliveryBlockedReason,
        expectedLabel,
    ) => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = createFreshSteerCapableSession();
        modalConfirm.mockResolvedValueOnce(true);
        const pendingMessage: PendingMessage = {
            id: 'p1',
            localId: 'p1',
            text: 'effect-possible delivery',
            displayText: undefined,
            createdAt: 0,
            updatedAt: 0,
            rawRecord: {},
            source: 'server_pending',
            pendingDeliveryStatus: 'blocked',
            pendingDeliveryBlockedReason,
            pendingRecovery: { canSendAsNew: true },
        } as PendingMessage;
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            serverId: homeA,
            pendingMessages: [
                pendingMessage,
                {
                    ...pendingMessage,
                    id: 'p2',
                    localId: 'p2',
                    text: 'later queued delivery',
                    pendingDeliveryStatus: 'server_queued',
                    pendingDeliveryBlockedReason: undefined,
                } as PendingMessage,
            ],
            discardedMessages: [],
        }));

        await hoverPendingMessageRow(screen, 'p1');
        await screen.pressByTestIdAsync('pendingMessages.more:p1');

        expect(screen.findByTestId('pendingMessages.blockedDeliveryReason:p1')?.props.children).toBe(expectedLabel);
        expect(screen.findByTestId('pendingMessages.retryDelivery:p1')).toBeNull();
        expect(screen.findByTestId('pendingMessages.markDeliveryHandled:p1')).toBeTruthy();
        expect(screen.findByTestId('pendingMessages.dismissDelivery:p1')).toBeTruthy();
        expect(screen.findByTestId('pendingMessages.sendAsNew:p1')).toBeTruthy();
        expect(screen.findByTestId('pendingMessages.edit:p1')).toBeNull();
        expect(screen.findByTestId('pendingMessages.remove:p1')).toBeNull();
        expect(screen.findByTestId('pendingMessages.steerNow:p1')).toBeNull();
        expect(screen.findByTestId('pendingMessages.sendNow:p1')).toBeNull();
        expect(screen.findByTestId('pendingMessages.reorder:p1')).toBeNull();

        await screen.pressByTestIdAsync('pendingMessages.markDeliveryHandled:p1');

        await expectPendingMutation('delivery/handled', 'p1');
        await vi.waitFor(() => expect(pendingWrites).toHaveLength(1));
        expect(pendingWrites.filter(request => request.path.endsWith('/delivery/handled'))).toHaveLength(1);
        expect(pendingWrites.filter(request => request.method === 'POST' && request.path.endsWith('/pending'))).toEqual([]);
        expect(pendingWrites.filter(request => request.method === 'DELETE')).toEqual([]);
        expect(pendingWrites.filter(request => request.path.endsWith('/discard'))).toEqual([]);
        expect(sessionRpcRequests.filter(request => request.method.endsWith(':abort'))).toEqual([]);
    });

    it.each(['before dispatch', 'after native acceptance'] as const)('shows the disposition of a withdrawal %s', async phase => {
        sessionValue = createSessionFixture({ id: 's1', serverId: homeA, active: true, access: createSessionAccessFixture('owner') });
        storage.getState().applySessions([createSessionFixture({ id: 's1', serverId: homeA, encryptionMode: 'plain' })]);
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const record = buildProtectedSessionInputTextRecordV1({
            text: 'Original request',
            admission: buildTrustedHostSessionInputAdmissionV1('ui'),
        });
        await fetchAndApplyPendingMessagesV2({
            sessionId: 's1', outboxScope: { serverId: homeA, accountId: 'account-a' }, encryption: null,
            request: async () => Response.json({
                pending: [{ localId: 'withdrawn', messageRole: 'user', content: { t: 'plain', v: record },
                    status: 'queued', deliveryStatus: { status: 'blocked', reason: 'team_access_removed',
                        ...(phase === 'before dispatch' ? { disposition: 'rejected_before_effect' } : {}),
                        runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', source: 'team_credential',
                            code: 'team_access_removed', occurredAt: 1, failureCause: { phase: 'turn_start',
                                failureReason: 'permission_denied', providerErrorCode: 'access_removed', retryable: false } } },
                    position: 0, createdAt: 1, updatedAt: 2 }],
            }),
        });
        const pending = storage.getState().sessionPending.s1;
        const screen = await renderFixtureScreen(<PendingMessagesTranscriptBlock sessionId="s1" serverId={homeA}
            pendingMessages={pending?.messages ?? []} discardedMessages={[]} />);
        expect(screen.findByTestId('pendingMessages.pendingAffordanceLabel:withdrawn')?.props.children)
            .toBe(t(phase === 'before dispatch' ? 'session.askRecord.notSent'
                : 'session.pendingMessages.deliveryBlockedReasons.deliveryOutcomeUncertain'));
        expect(screen.findByTestId('pendingMessages.blockedDeliveryReason:withdrawn')?.props.children)
            .toBe(t('session.accessWithdrawn'));
    });

    it.each([['Session', 'team'], ['Run', 'team'], ['Session', 'personal'], ['Run', 'personal']] as const)('says that a withdrawn shared model did not get a message to a %s (%s share)', async (target, share) => {
        sessionValue = createSessionFixture({ id: 's1', serverId: homeA, active: true, access: createSessionAccessFixture('owner') });
        storage.getState().applySessions([createSessionFixture({ id: 's1', serverId: homeA, encryptionMode: 'plain' })]);
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const recipient = target === 'Run' ? { recipient: { kind: 'execution_run' as const, runId: 'run-1' } } : {};
        const { registerSessionComposerPresentationTarget } = await import('../presentation/sessionComposerPresentationTargets');
        const { SESSION_MODEL_PICKER_CHIP_KEY } = await import('../presentation/useSessionModelPickerEntry');
        const openActionChip = vi.fn(() => true);
        onTestFinished(registerSessionComposerPresentationTarget({ serverId: homeA, sessionId: 's1' }, {
            readSnapshot: () => ({ revision: 0, ref: { kind: 'session', sessionId: 's1' }, text: '', references: [], attachments: [],
                layout: 'wrap', capabilities: { text: true, references: true, attachments: true, submit: true },
                state: { focused: false, editable: true, submittable: true, submitting: false, running: false } }),
            readRevision: () => 0, replace: () => 0,
            submitDraft: async () => ({ ok: true, result: {} }),
            openActionChip, hasActionChip: key => key === SESSION_MODEL_PICKER_CHIP_KEY,
        }));
        // What the computer reports, as Home stores and lists it.
        const deliveryStatus = normalizePendingDeliveryStatusV1({
            status: 'queued', deliveryState: 'blocked', deliveryBlockedReason: 'team_access_removed',
            deliveryFailure: projectSessionRuntimeIssueMetadataV1({
                v: 1, scope: 'primary_session', status: 'failed', source: 'team_credential', occurredAt: 1,
                code: 'session_team_credential_binding_rejected',
                failureCause: { code: 'session_team_credential_binding_rejected', phase: 'turn_start', retryable: false,
                    failureReason: 'permission_denied', providerErrorCode: 'access_removed',
                    actionCause: { phase: 'providers.team_credential.direct', errorClass: 'Error', errorCode: 'access_removed',
                        httpStatus: null, nativeErrorReason: share } },
            }),
        });
        await fetchAndApplyPendingMessagesV2({
            sessionId: 's1', outboxScope: { serverId: homeA, accountId: 'account-a' }, encryption: null, ...recipient,
            request: async () => Response.json({
                pending: [{ localId: 'withdrawn', messageRole: 'user', ...recipient, content: { t: 'plain', v: buildProtectedSessionInputTextRecordV1({
                    text: 'Original request', admission: buildTrustedHostSessionInputAdmissionV1('ui') }) },
                    status: 'queued', deliveryStatus, position: 0, createdAt: 1, updatedAt: 2 }],
            }),
        });
        const screen = await renderFixtureScreen(<PendingMessagesTranscriptBlock sessionId="s1" serverId={homeA} {...recipient}
            pendingMessages={storage.getState().sessionPending.s1?.messages ?? []} discardedMessages={[]} />);
        expect(screen.findByTestId('pendingMessages.pendingAffordanceLabel:withdrawn')?.props.children).toBe(t('session.askRecord.notSent'));
        expect(screen.findByTestId('pendingMessages.blockedDeliveryReason:withdrawn')?.props.children)
            .toBe(t('session.startFailure.teamCredentialBinding.access_removed'));
        expect(screen.getTextContent()).not.toContain(t('session.pendingMessages.deliveryBlockedReasons.deliveryOutcomeUncertain'));
        if (target === 'Session') {
            await screen.pressByTestIdAsync('pendingMessages.chooseModel:withdrawn');
            expect(openActionChip).toHaveBeenCalledWith(SESSION_MODEL_PICKER_CHIP_KEY, undefined);
            expect(screen.findByTestId('pendingMessages.sendAsNew:withdrawn')).toBeNull();
        } else {
            expect(screen.findByTestId('pendingMessages.chooseModel:withdrawn')).toBeNull();
        }
    });

    it.each(['owner', 'edit'] as const)('gives the %s the appropriate recovery for withdrawn Team access', async level => {
        sessionValue = createSessionFixture({ id: 's1', serverId: homeA, active: true, access: createSessionAccessFixture(level) });
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const blocked: PendingMessage = {
            id: 'withdrawn', localId: 'withdrawn', text: 'Original request', createdAt: 0, updatedAt: 0,
            rawRecord: {}, source: 'server_pending', pendingDeliveryStatus: 'blocked', pendingDeliveryBlockedReason: 'team_access_removed',
            pendingRecovery: { canSendAsNew: true },
        };
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1', serverId: homeA, pendingMessages: [blocked], discardedMessages: [],
        }));
        await hoverPendingMessageRow(screen, blocked.id);
        const reason = screen.findByTestId('pendingMessages.blockedDeliveryReason:withdrawn')?.props.children;
        expect(reason).toBe(level === 'owner'
            ? t('session.pendingMessages.deliveryBlockedReasons.deliveryOutcomeUncertain')
            : t('session.pendingMessages.deliveryBlockedReasons.teamAccessRemoved'));
        expect(screen.findByTestId('pendingMessages.sendAsNew:withdrawn')).toBeTruthy();
        expect(screen.findByTestId('pendingMessages.retryDelivery:withdrawn')).toBeNull();
    });

    it.each(['Original request', ''])('shows a blocked Home picture after reopening its Pending row (%j)', async text => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const uploadId = 'protected-picture-upload-id';
        const path = `/v2/sessions/s1/pending/wire-local/pictures/${uploadId}`;
        const requests: string[] = [];
        pendingResponse = request => {
            if (request.path !== path || request.accountId !== 'account-a') return undefined;
            requests.push(request.path);
            const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL5sAAAAASUVORK5CYII='), char => char.charCodeAt(0));
            return new Response(bytes, { headers: { 'Content-Type': 'image/png' } });
        };
        storage.getState().applySessions([createSessionFixture({ id: 's1', serverId: homeA, encryptionMode: 'plain' })]);
        const outboxScope = { serverId: homeA, accountId: 'account-a' };
        const record = buildProtectedSessionInputTextRecordV1({
            text,
            admission: buildTrustedHostSessionInputAdmissionV1('ui'),
            meta: { [HOME_PICTURE_UPLOAD_IDS_META_KEY]: [uploadId] },
        });
        await fetchAndApplyPendingMessagesV2({
            sessionId: 's1', outboxScope, encryption: null,
            request: async () => Response.json({
                pending: [{ localId: 'wire-local', messageRole: 'user', content: { t: 'plain', v: record },
                    status: 'queued', deliveryStatus: { status: 'blocked', reason: 'delivery_outcome_uncertain' },
                    position: 0, createdAt: 1, updatedAt: 2 }],
            }),
        });
        const pending = storage.getState().sessionPending.s1;
        const screen = await renderFixtureScreen(<PendingMessagesTranscriptBlock sessionId="s1" serverId={homeA}
            canPreviewMedia pendingMessages={pending?.messages ?? []} discardedMessages={[]} />);
        await vi.waitFor(() => expect(screen.findByTestId(`message-attachments-inline-image-preview:${uploadId}`)).not.toBeNull());
        expect(requests).toEqual([path]);
    });

    it.each([true, false])('uses projected Send as new eligibility on the uncertain picture row and its menu (%s)', async canSendAsNew => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const pendingMessage: PendingMessage = {
            id: 'reply-custody', localId: 'reply-custody', text: 'uncertain original',
            createdAt: 0, updatedAt: 0, source: 'server_pending',
            rawRecord: { role: 'user', content: { type: 'text', text: 'uncertain original' },
                meta: { [HOME_PICTURE_UPLOAD_IDS_META_KEY]: ['protected-picture-upload-id'] } },
            pendingDeliveryStatus: 'blocked', pendingDeliveryBlockedReason: 'delivery_outcome_uncertain',
            pendingRecovery: { canSendAsNew },
        };
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1', serverId: homeA, pendingMessages: [pendingMessage], discardedMessages: [],
        }));
        await hoverPendingMessageRow(screen, pendingMessage.id);
        expect(Boolean(screen.findByTestId('pendingMessages.sendAsNew:reply-custody'))).toBe(canSendAsNew);
        await screen.pressByTestIdAsync('pendingMessages.more:reply-custody');
        const menuItems = screen.findAllByType('DropdownMenuItem');
        expect(menuItems.some(item => item.props.testID === 'pendingMessages.menu.sendAsNew:reply-custody')).toBe(canSendAsNew);
        expect(menuItems.some(item => item.props.testID === 'pendingMessages.dismissDelivery:reply-custody')).toBe(true);
    });

    it.each([
        ['delivery_outcome_uncertain', undefined],
        ['delivery_outcome_uncertain', { kind: 'execution_run', runId: 'run-a' }],
        ['provider_unavailable_before_acceptance', undefined],
        ['provider_unavailable_before_acceptance', { kind: 'execution_run', runId: 'run-a' }],
    ] satisfies [PendingMessage['pendingDeliveryBlockedReason'], PendingMessage['recipient']][])(
        'offers Mark handled on the Session delivery only (%s, %j)', async (pendingDeliveryBlockedReason, recipient) => {
            const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
            const pendingMessage: PendingMessage = {
                id: 'p1', localId: 'p1', recipient, text: 'blocked delivery', createdAt: 0, updatedAt: 0,
                rawRecord: {}, source: 'server_pending', pendingDeliveryStatus: 'blocked', pendingDeliveryBlockedReason,
            };
            const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1', serverId: homeA, recipient, pendingMessages: [pendingMessage], discardedMessages: [],
            }));

            await hoverPendingMessageRow(screen, pendingMessage.id);
            await screen.pressByTestIdAsync('pendingMessages.more:p1');
            const menuLabels = screen.findAllByType('DropdownMenuItem').map(item => item.props.accessibilityLabel);
            expect(menuLabels.includes('Mark handled')).toBe(recipient === undefined);
        },
    );

    it.each([undefined, { kind: 'execution_run' as const, runId: 'run-a' }])('dismisses or sends an uncertain delivery as a new identity without retrying the original (%j)', async recipient => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const pendingMessage: PendingMessage = {
            id: 'p1', localId: 'wire-local', recipient, text: 'uncertain delivery', displayText: undefined,
            createdAt: 0, updatedAt: 0, rawRecord: {}, source: 'server_pending',
            pendingDeliveryStatus: 'blocked', pendingDeliveryBlockedReason: 'delivery_outcome_uncertain',
            pendingRecovery: { canSendAsNew: true },
        } as PendingMessage;

        const dismissScreen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1', serverId: homeA, recipient, pendingMessages: [pendingMessage], discardedMessages: [],
        }));
        await dismissScreen.pressByTestIdAsync('pendingMessages.message:p1');
        await dismissScreen.pressByTestIdAsync('pendingMessages.dismissDelivery:p1');
        await expectPendingMutation('delivery/dismiss', 'wire-local', 's1', homeA, recipient?.runId);
        expect(pendingWrites.filter(request => request.path.endsWith('/delivery/dismiss'))).toHaveLength(1);
        expect(pendingWrites.filter(request => request.path.endsWith('/discard'))).toEqual([]);

        const sendScreen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1', serverId: homeA, recipient, pendingMessages: [pendingMessage], discardedMessages: [],
        }));
        await sendScreen.pressByTestIdAsync('pendingMessages.message:p1');
        await sendScreen.pressByTestIdAsync('pendingMessages.sendAsNew:p1');
        await expectPendingMutation('delivery/send-as-new', 'wire-local', 's1', homeA, recipient?.runId);
        expect(pendingWrites.filter(request => request.path.endsWith('/delivery/send-as-new'))).toHaveLength(1);
        expect(pendingWrites.filter(request => request.method === 'POST' && request.path.endsWith('/pending'))).toEqual([]);
    });

    it('keeps canceled recovery quiet and retains the original Pending row', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        requireFixtureApproval('session.pending.dismiss');
        modalConfirm.mockResolvedValueOnce(false);
        const pendingMessage: PendingMessage = {
            id: 'p1', localId: 'p1', text: 'uncertain delivery', createdAt: 0, updatedAt: 0,
            rawRecord: {}, source: 'server_pending', pendingDeliveryStatus: 'blocked', pendingDeliveryBlockedReason: 'delivery_outcome_uncertain',
        };
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1', serverId: homeA, pendingMessages: [pendingMessage], discardedMessages: [],
        }));
        await screen.pressByTestIdAsync('pendingMessages.message:p1');
        await screen.pressByTestIdAsync('pendingMessages.dismissDelivery:p1');
        await vi.waitFor(() => expect(modalConfirm).toHaveBeenCalledTimes(1));
        expect(Modal.show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            chrome: expect.objectContaining({ testID: 'actions.confirmation-review.modal' }),
        }));
        expect(pendingWrites).toEqual([]);
        expect(pendingWrites.filter(request => request.path.endsWith('/delivery/dismiss'))).toHaveLength(0);
        expect(modalAlert).not.toHaveBeenCalled();
        expect(screen.findByTestId('pendingMessages.row:p1')).toBeTruthy();
    });

    it('continues waiting on a delivery-outcome uncertainty without invoking a delivery operation', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const pendingMessage: PendingMessage = {
            id: 'p1',
            localId: 'p1',
            text: 'effect-possible delivery',
            displayText: undefined,
            createdAt: 0,
            updatedAt: 0,
            rawRecord: {},
            source: 'server_pending',
            pendingDeliveryStatus: 'blocked',
            pendingDeliveryBlockedReason: 'delivery_outcome_uncertain',
        } as PendingMessage;
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [pendingMessage],
            discardedMessages: [],
        }));

        await screen.pressByTestIdAsync('pendingMessages.message:p1');
        const continueWaiting = screen.findByTestId('pendingMessages.continueWaiting:p1');
        expect(continueWaiting?.props.accessibilityLabel).toBe('Continue waiting');

        await screen.pressByTestIdAsync('pendingMessages.continueWaiting:p1');

        expect(screen.findByTestId('pendingMessages.row:p1')).toBeTruthy();
        expect(screen.findByTestId('pendingMessages.continueWaiting:p1')).toBeNull();
        expect(modalConfirm).not.toHaveBeenCalled();
        expect(pendingWrites.filter(request => request.path.endsWith('/delivery/handled'))).toHaveLength(0);
        expect(pendingWrites.filter(request => request.method === 'POST' && request.path.endsWith('/pending'))).toEqual([]);
        expect(pendingWrites.filter(request => request.method === 'DELETE')).toEqual([]);
        expect(pendingWrites.filter(request => request.path.endsWith('/discard'))).toEqual([]);
        expect(sessionRpcRequests.filter(request => request.method.endsWith(':abort'))).toEqual([]);
    });

    it('ignores duplicate mark-handled presses while the Action is unresolved', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const actionDeferred = createDeferred<Response>();
        pendingResponse = () => actionDeferred.promise;
        const pendingMessage: PendingMessage = {
            id: 'p1',
            localId: 'p1',
            text: 'blocked delivery',
            displayText: undefined,
            createdAt: 0,
            updatedAt: 0,
            rawRecord: {},
            source: 'server_pending',
            pendingDeliveryStatus: 'blocked',
            pendingDeliveryBlockedReason: 'provider_unavailable_before_acceptance',
        } as PendingMessage;
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            serverId: homeA,
            pendingMessages: [pendingMessage],
            discardedMessages: [],
        }));

        await hoverPendingMessageRow(screen, 'p1');
        await screen.pressByTestIdAsync('pendingMessages.more:p1');
        const markHandled = screen.findByTestId('pendingMessages.markDeliveryHandled:p1');
        expect(markHandled).toBeTruthy();

        await act(async () => {
            invokeTestInstanceHandler(markHandled, 'onPress', undefined, 'pendingMessages.markDeliveryHandled:p1');
            invokeTestInstanceHandler(markHandled, 'onPress', undefined, 'pendingMessages.markDeliveryHandled:p1');
            await Promise.resolve();
        });

        await vi.waitFor(() => expect(pendingWrites).toHaveLength(1));
        expect(modalConfirm).not.toHaveBeenCalled();
        expect(pendingWrites.filter(request => request.path.endsWith('/delivery/handled'))).toHaveLength(1);

        await act(async () => {
            actionDeferred.resolve(Response.json({ ok: true }));
            await actionDeferred.promise;
            await Promise.resolve();
        });

        await vi.waitFor(() => expect(pendingWrites).toHaveLength(1));
        expect(pendingWrites.filter(request => request.path.endsWith('/delivery/handled'))).toHaveLength(1);
    });

    it('offers only duplicate-safe send-as-new recovery for a server-delivering row', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = createFreshSteerCapableSession();
        modalConfirm.mockResolvedValueOnce(true);

        const pendingMessage: PendingMessage = {
            id: 'p-delivering',
            localId: 'p-delivering',
            text: 'delivering delivery',
            displayText: undefined,
            createdAt: 0,
            updatedAt: 0,
            rawRecord: {},
            source: 'server_pending',
            pendingDeliveryStatus: 'server_delivering',
            pendingRecovery: { canSendAsNew: true },
        } as PendingMessage;
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            serverId: homeA,
            pendingMessages: [
                pendingMessage,
                {
                    ...pendingMessage,
                    id: 'p-queued',
                    localId: 'p-queued',
                    text: 'later queued delivery',
                    pendingDeliveryStatus: 'server_queued',
                } as PendingMessage,
            ],
            discardedMessages: [],
        }));

        await hoverPendingMessageRow(screen, 'p-delivering');

        expect(screen.findByTestId('pendingMessages.pendingAffordance:p-delivering')?.props.accessibilityLabel).toBe('Delivering');
        expect(screen.findByTestId('pendingMessages.deliveringIndicator:p-delivering')).toBeTruthy();
        expect(screen.findByTestId('pendingMessages.retryDelivery:p-delivering')).toBeNull();
        expect(screen.findByTestId('pendingMessages.markDeliveryHandled:p-delivering')).toBeNull();
        expect(screen.findByTestId('pendingMessages.discardDelivery:p-delivering')).toBeNull();
        expect(screen.findByTestId('pendingMessages.sendAsNew:p-delivering')).toBeTruthy();
        expect(screen.findByTestId('pendingMessages.edit:p-delivering')).toBeNull();
        expect(screen.findByTestId('pendingMessages.remove:p-delivering')).toBeNull();
        expect(screen.findByTestId('pendingMessages.steerNow:p-delivering')).toBeNull();
        expect(screen.findByTestId('pendingMessages.sendNow:p-delivering')).toBeNull();
        expect(screen.findByTestId('pendingMessages.reorder:p-delivering')).toBeNull();

        expect(pendingWrites.filter(request => request.method === 'DELETE')).toEqual([]);
        expect(pendingWrites.filter(request => request.path.endsWith('/discard'))).toEqual([]);
        expect(pendingWrites.filter(request => request.method === 'POST' && request.path.endsWith('/pending'))).toEqual([]);
        expect(sessionRpcRequests.filter(request => request.method.endsWith(':abort'))).toEqual([]);

        await screen.pressByTestIdAsync('pendingMessages.sendAsNew:p-delivering');
        await expectPendingMutation('delivery/send-as-new', 'p-delivering');
        await vi.waitFor(() => expect(pendingWrites).toHaveLength(1));
        expect(pendingWrites.filter(request => request.path.endsWith('/delivery/send-as-new'))).toHaveLength(1);
        expect(pendingWrites.filter(request => request.method === 'POST' && request.path.endsWith('/pending'))).toEqual([]);
    });

    it('keeps an external-handoff row visible without mutation actions', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = createFreshSteerCapableSession();
        const pendingMessage = {
            id: 'p-handoff', localId: 'p-handoff', text: 'external handoff', displayText: undefined,
            createdAt: 0, updatedAt: 0, rawRecord: {}, source: 'server_pending',
            pendingDeliveryStatus: 'external_handoff',
        } as PendingMessage;
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1', pendingMessages: [pendingMessage], discardedMessages: [],
        }));
        await hoverPendingMessageRow(screen, 'p-handoff');
        expect(screen.findByTestId('pendingMessages.sendAsNew:p-handoff')).toBeNull();
        expect(screen.findByTestId('pendingMessages.markDeliveryHandled:p-handoff')).toBeNull();
        expect(screen.findByTestId('pendingMessages.sendNow:p-handoff')).toBeNull();
    });

    it('renders the registry-provided Claude custody label and interrupt action', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        pendingProtocolVersion = 1;
        sessionValue = {
            ...createFreshSteerCapableSession(),
            metadata: { flavor: 'claude', path: '/repo', host: 'host' },
            agentState: {
                controlledByUser: false,
                capabilities: {
                    pendingInputInterruptAndRunLocalId: 'p-delivering',
                    pendingInputInterruptAndRunStateAt: 42,
                },
            },
        };

        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            serverId: homeB,
            sessionId: 's1',
            pendingMessages: [{
                id: 'server-p-delivering',
                localId: 'p-delivering',
                text: 'delivering delivery',
                displayText: undefined,
                createdAt: 0,
                updatedAt: 0,
                rawRecord: {},
                source: 'server_pending',
                pendingDeliveryStatus: 'server_delivering',
            } as PendingMessage],
            discardedMessages: [],
        }));

        expect(screen.findByTestId('pendingMessages.pendingAffordanceLabel:server-p-delivering')?.props.children)
            .toBe('Queued in Claude · sends after the current step');
        expect(pendingWrites).toEqual([]);

        modalConfirm.mockResolvedValueOnce(true);
        await screen.pressByTestIdAsync('pendingMessages.message:server-p-delivering');
        await screen.pressByTestIdAsync('pendingMessages.interruptAndRun:server-p-delivering');

        await vi.waitFor(() => expect(sessionRpcRequests, JSON.stringify({ alerts: modalAlert.mock.calls,
            approvals: vi.mocked(Modal.show).mock.calls, requests: home.requests.map(({ method, path }) => ({ method, path })) })).toContainEqual({
            serverUrl: 'https://pending-b.example.test', accountId: 'account-b',
            method: `s1:${SESSION_RPC_METHODS.SESSION_PENDING_INPUT_INTERRUPT_AND_RUN}`,
            params: { sessionId: 's1', localId: 'p-delivering', expectedStateAtMs: 42 },
        }));
        expect(pendingWrites.filter(request => request.method === 'POST' && request.path.endsWith('/pending'))).toEqual([]);
        expect(pendingWrites.filter(request => request.method === 'DELETE')).toEqual([]);
    });

    it('keeps non-retry direct actions available for pre-effect server rows with stale client delivery metadata', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = createFreshSteerCapableSession();

        const pendingMessage: PendingMessage = {
            id: 'p-accepted-blocked',
            localId: 'p-accepted-blocked',
            text: 'accepted blocked delivery',
            displayText: undefined,
            createdAt: 0,
            updatedAt: 0,
            rawRecord: {},
            source: 'server_pending',
            deliveryStatus: 'accepted',
            pendingDeliveryStatus: 'blocked',
            pendingDeliveryBlockedReason: 'provider_unavailable_before_acceptance',
        } as PendingMessage;
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [pendingMessage],
            discardedMessages: [],
        }));

        await hoverPendingMessageRow(screen, 'p-accepted-blocked');
        await screen.pressByTestIdAsync('pendingMessages.more:p-accepted-blocked');

        expect(screen.findByTestId('pendingMessages.retryDelivery:p-accepted-blocked')).toBeNull();
        expect(screen.findByTestId('pendingMessages.markDeliveryHandled:p-accepted-blocked')).toBeTruthy();
        expect(screen.findByTestId('pendingMessages.discardDelivery:p-accepted-blocked')).toBeNull();
        expect(screen.findByTestId('pendingMessages.edit:p-accepted-blocked')).toBeNull();
        expect(screen.findByTestId('pendingMessages.remove:p-accepted-blocked')).toBeTruthy();
        expect(screen.findByTestId('pendingMessages.steerNow:p-accepted-blocked')).toBeTruthy();
        expect(screen.findByTestId('pendingMessages.sendNow:p-accepted-blocked')).toBeTruthy();
    });

    it('keeps direct send and steer actions available for server-owned queued rows', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = createFreshSteerCapableSession();

        const pendingMessage: PendingMessage = {
            id: 'p-queued',
            localId: 'p-queued',
            text: 'queued delivery',
            displayText: undefined,
            createdAt: 0,
            updatedAt: 0,
            rawRecord: {},
            source: 'server_pending',
            pendingDeliveryStatus: 'server_queued',
        } as PendingMessage;
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [pendingMessage],
            discardedMessages: [],
        }));

        await hoverPendingMessageRow(screen, 'p-queued');

        expect(screen.findByTestId('pendingMessages.steerNow:p-queued')).toBeTruthy();
        expect(screen.findByTestId('pendingMessages.sendNow:p-queued')).toBeTruthy();
        expect(pendingWrites.filter(request => request.method === 'POST' && request.path.endsWith('/pending'))).toEqual([]);
        expect(sessionRpcRequests.filter(request => request.method.endsWith(':abort'))).toEqual([]);
    });

    it('asks once before removing a message whose words cannot come back', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const confirmDeferred = createDeferred<boolean>();
        modalConfirm.mockReturnValueOnce(confirmDeferred.promise);
        const pendingMessage: PendingMessage = {
            id: 'p-delivering',
            localId: 'p-delivering',
            text: 'delivering delivery',
            displayText: undefined,
            createdAt: 0,
            updatedAt: 0,
            rawRecord: {},
            source: 'server_pending',
            pendingDeliveryStatus: 'blocked',
            pendingDeliveryBlockedReason: 'provider_unavailable_before_acceptance',
        } as PendingMessage;
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [pendingMessage],
            discardedMessages: [],
            // The composer can't take these words back, so nothing was removed yet.
            onEditPendingMessage: async () => undefined,
        }));

        await hoverPendingMessageRow(screen, 'p-delivering');
        await screen.pressByTestIdAsync('pendingMessages.more:p-delivering');
        const remove = screen.findByTestId('pendingMessages.remove:p-delivering');
        expect(remove).toBeTruthy();

        await act(async () => {
            invokeTestInstanceHandler(remove, 'onPress', undefined, 'pendingMessages.remove:p-delivering');
            invokeTestInstanceHandler(remove, 'onPress', undefined, 'pendingMessages.remove:p-delivering');
            await Promise.resolve();
        });

        expect(modalConfirm).toHaveBeenCalledTimes(1);
        expect(pendingWrites.filter(request => request.method === 'DELETE')).toEqual([]);
        expect(pendingWrites.filter(request => request.path.endsWith('/discard'))).toEqual([]);

        await act(async () => {
            confirmDeferred.resolve(true);
            await confirmDeferred.promise;
            await Promise.resolve();
        });

        await vi.waitFor(() => expect(pendingWrites).toHaveLength(1));
        await expectPendingMutation('withdraw', 'p-delivering');
        expect(pendingWrites.filter(request => request.path.endsWith('/discard'))).toEqual([]);
    });

    it('shows a non-steerable notice and interrupt action when active-turn steer is unavailable', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = {
            active: true,
            thinking: true,
            thinkingAt: Date.now(),
            presence: 'online',
            agentStateVersion: 1,
            agentState: {
                controlledByUser: false,
                capabilities: {
                    inFlightSteer: true,
                    inFlightSteerSupported: true,
                    inFlightSteerAvailable: false,
                },
            },
        };

        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [{ id: 'p1', text: 'hello', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} }],
            discardedMessages: [],
        }));

        expect(screen.findByTestId('pendingMessages.nonSteerableNotice')).toBeTruthy();
        await hoverPendingMessageRow(screen, 'p1');

        expect(screen.findByTestId('pendingMessages.steerNow:p1')).toBeFalsy();
        expect(screen.findByTestId('pendingMessages.sendNow:p1')).toBeTruthy();
    });

    it.each([
        { name: 'the first message, which could not be sent', blocked: 'p1', shown: false },
        { name: 'a later message, which could not be sent', blocked: 'p2', shown: true },
    ])('promises that the first message runs next unless it is blocked: $name', async ({ blocked, shown }) => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = {
            active: true, thinking: true, thinkingAt: Date.now(), presence: 'online', agentStateVersion: 1,
            agentState: { controlledByUser: false, capabilities: {
                inFlightSteer: true, inFlightSteerSupported: true, inFlightSteerAvailable: false,
            } },
        };
        const message = (id: string): PendingMessage => ({
            id, text: id, displayText: undefined, createdAt: 0, updatedAt: 0, localId: id, rawRecord: {},
            ...(id === blocked ? { source: 'server_pending', pendingDeliveryStatus: 'blocked',
                pendingDeliveryBlockedReason: 'attempt_expired_before_write' } : {}),
        });

        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1', pendingMessages: [message('p1'), message('p2')], discardedMessages: [],
        }));

        expect(screen.getTextContent()).toContain(t('session.pendingMessages.deliveryBlockedReasons.attemptExpiredBeforeWrite'));
        expect(screen.findByTestId('pendingMessages.nonSteerableNotice') !== null).toBe(shown);
    });

    it.each([
        { name: 'nothing runs', thinking: false, shown: false },
        { name: 'a turn runs', thinking: true, shown: true },
    ])('does not take a message that waits for its Home for a running turn: $name', async ({ thinking, shown }) => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = {
            active: true, thinking, thinkingAt: Date.now(), presence: 'online', agentStateVersion: 1,
            agentState: { controlledByUser: false, capabilities: {
                inFlightSteer: true, inFlightSteerSupported: true, inFlightSteerAvailable: false,
            } },
        };
        const waiting: PendingMessage = { ...queuedMessage('p1', Date.now()), source: 'local_outbound', deliveryStatus: 'queued',
            sendState: 'unconfirmed', pendingOutboxOperation: 'enqueue' };

        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1', pendingMessages: [waiting], discardedMessages: [],
        }));

        expect(screen.findByTestId('pendingMessages.pendingAffordanceLabel:p1')?.props.children)
            .toBe(t('session.pendingMessages.deliveryStatus.waitingForHome'));
        expect(screen.findByTestId('pendingMessages.nonSteerableNotice') !== null).toBe(shown);
    });

    it('keeps a queued wake waiting while the Session has no open turn', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = {
            active: true, thinking: false, latestTurnStatus: 'failed',
            presence: 'online', agentStateVersion: 1,
            agentState: { controlledByUser: false, capabilities: {
                inFlightSteer: true, inFlightSteerSupported: true, inFlightSteerAvailable: false,
            } },
        };
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1', pendingMessages: [queuedMessage('p1', Date.now())], discardedMessages: [],
        }));
        await act(async () => { storage.getState().markSessionOptimisticThinking('s1'); });

        expect(screen.findByTestId('pendingMessages.nonSteerableNotice')).toBeNull();
    });

    it('shows the terminal-draft variant of the notice when the CLI published user_terminal_draft', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = {
            active: true,
            thinking: true,
            thinkingAt: Date.now(),
            presence: 'online',
            agentStateVersion: 1,
            agentState: {
                controlledByUser: false,
                capabilities: {
                    inFlightSteer: true,
                    inFlightSteerSupported: true,
                    inFlightSteerAvailable: false,
                    inFlightSteerUnavailableReason: 'user_terminal_draft',
                },
            },
        };

        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [{ id: 'p1', text: 'hello', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} }],
            discardedMessages: [],
        }));

        expect(screen.findByTestId('pendingMessages.nonSteerableNotice')).toBeTruthy();
        expect(screen.findByTestId('pendingMessages.steerBlockedTerminalDraftNotice')).toBeTruthy();
        expect(screen.findByTestId('pendingMessages.clearTerminalComposer')).toBeFalsy();
    });

    it('offers to clear the terminal composer for active-turn terminal draft blockage', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        modalConfirm.mockResolvedValueOnce(true);
        sessionValue = {
            active: true,
            thinking: true,
            thinkingAt: Date.now(),
            presence: 'online',
            agentStateVersion: 1,
            agentState: {
                controlledByUser: false,
                capabilities: {
                    inFlightSteer: true,
                    inFlightSteerSupported: true,
                    inFlightSteerAvailable: false,
                    inFlightSteerUnavailableReason: 'user_terminal_draft',
                    inFlightSteerStateAt: 42,
                    terminalComposerClearSupported: true,
                    terminalComposerDraftPresent: true,
                },
            },
        };

        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            serverId: homeB,
            sessionId: 's1',
            pendingMessages: [{ id: 'p1', text: 'hello', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} }],
            discardedMessages: [],
        }));

        expect(screen.findByTestId('pendingMessages.clearTerminalComposer')).toBeTruthy();
        await screen.pressByTestIdAsync('pendingMessages.clearTerminalComposer');

        expect(modalConfirm).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(sessionRpcRequests).toContainEqual({
            serverUrl: 'https://pending-b.example.test', accountId: 'account-b', method: `s1:${SESSION_RPC_METHODS.SESSION_TERMINAL_COMPOSER_CLEAR}`,
            params: { sessionId: 's1', expectedStateAtMs: 42 },
        }));
    });

    it('offers to clear the terminal composer when an idle session reports a terminal draft', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = {
            active: true,
            thinking: false,
            presence: 'online',
            agentStateVersion: 1,
            agentState: {
                controlledByUser: false,
                capabilities: {
                    terminalComposerClearSupported: true,
                    terminalComposerDraftPresent: true,
                },
            },
        };

        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [{ id: 'p1', text: 'hello', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} }],
            discardedMessages: [],
        }));

        expect(screen.findByTestId('pendingMessages.nonSteerableNotice')).toBeTruthy();
        expect(screen.findByTestId('pendingMessages.steerBlockedTerminalDraftNotice')).toBeTruthy();
        expect(screen.findByTestId('pendingMessages.clearTerminalComposer')).toBeTruthy();
    });

    it.each([undefined, false])('keeps an active terminal draft visible without advertising Clear when support is %s', async supported => {
        sessionValue = { active: true, thinking: false, agentState: { controlledByUser: false,
            capabilities: { terminalComposerDraftPresent: true, terminalComposerClearSupported: supported } } };
        const Component = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(<Component sessionId="s1" pendingMessages={[queuedMessage('unsupported-clear', 1)]} discardedMessages={[]} />);
        expect(screen.findByTestId('pendingMessages.nonSteerableNotice')).toBeTruthy();
        expect(screen.findByTestId('pendingMessages.clearTerminalComposer')).toBeNull();
        expect(sessionRpcRequests).toEqual([]);
    });

    it('ignores a sticky terminal-draft capability when the session is inactive (no runtime, no ghost draft)', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = {
            active: false,
            thinking: false,
            presence: 'online',
            agentStateVersion: 1,
            agentState: {
                controlledByUser: false,
                capabilities: {
                    terminalComposerClearSupported: true,
                    terminalComposerDraftPresent: true,
                    inFlightSteerUnavailableReason: 'user_terminal_draft',
                },
            },
        };

        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [{ id: 'p1', text: 'hello', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} }],
            discardedMessages: [],
        }));

        expect(screen.findByTestId('pendingMessages.steerBlockedTerminalDraftNotice')).toBeNull();
        expect(screen.findByTestId('pendingMessages.clearTerminalComposer')).toBeNull();
    });

    it('keeps the pending row when the clear Action confirmation is canceled', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        requireFixtureApproval('session.terminalComposer.clear');
        modalConfirm.mockResolvedValueOnce(false);
        sessionValue = {
            active: true,
            thinking: false,
            presence: 'online',
            agentStateVersion: 1,
            agentState: {
                controlledByUser: false,
                capabilities: {
                    terminalComposerClearSupported: true,
                    terminalComposerDraftPresent: true,
                },
            },
        };

        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [{ id: 'p1', text: 'hello', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} }],
            discardedMessages: [],
        }));

        await screen.pressByTestIdAsync('pendingMessages.clearTerminalComposer');

        await vi.waitFor(() => expect(modalConfirm).toHaveBeenCalledTimes(1));
        expect(Modal.show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            chrome: expect.objectContaining({ testID: 'actions.confirmation-review.modal' }),
        }));
        expect(sessionRpcRequests).toEqual([]);
        expect(pendingWrites).toEqual([]);
        expect(modalAlert).not.toHaveBeenCalled();
        expect(screen.findByTestId('pendingMessages.row:p1')).toBeTruthy();
    });

    it('keeps pending rows and alerts when terminal composer clear fails', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        modalConfirm.mockResolvedValueOnce(true);
        sessionRpcResponse = { ok: false, status: 'dialog_open', error: 'dialog_open', sessionId: 's1' };
        sessionValue = {
            active: true,
            thinking: false,
            presence: 'online',
            agentStateVersion: 1,
            agentState: {
                controlledByUser: false,
                capabilities: {
                    terminalComposerClearSupported: true,
                    terminalComposerDraftPresent: true,
                },
            },
        };

        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [{ id: 'p1', text: 'hello', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} }],
            discardedMessages: [],
        }));

        await screen.pressByTestIdAsync('pendingMessages.clearTerminalComposer');

        await vi.waitFor(() => expect(sessionRpcRequests).toHaveLength(1));
        await vi.waitFor(() => expect(modalAlert).toHaveBeenCalledTimes(1));
        expect(screen.findByTestId('pendingMessages.row:p1')).toBeTruthy();
    });

	    it('does not offer steer-now or send-now for pending rows that failed to decrypt', async () => {
	        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
	        sessionValue = createFreshSteerCapableSession();

	        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
	                sessionId: 's1',
	                pendingMessages: [{
	                    id: 'p1',
	                    text: '',
	                    displayText: 'Failed to decrypt',
	                    pendingDecryptFailure: { kind: 'decrypt_failed' },
	                    createdAt: 0,
	                    updatedAt: 0,
	                    localId: 'p1',
	                    rawRecord: {},
	                }],
	                discardedMessages: [],
	            }));

	        await hoverPendingMessageRow(screen, 'p1');

	        expect(screen.findByTestId('pendingMessages.steerNow:p1')).toBeNull();
	        expect(screen.findByTestId('pendingMessages.sendNow:p1')).toBeNull();
	        expect(screen.findByTestId('pendingMessages.edit:p1')).toBeTruthy();
	        expect(screen.findByTestId('pendingMessages.remove:p1')).toBeTruthy();
	    });

    it('keeps content controls back while a queued row is still loading, and offers them once its reader opens it', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = createFreshSteerCapableSession();
        // The pending owner's own placeholder for an encrypted row whose Session reader hasn't arrived.
        const loadingRow: PendingMessage = {
            id: 'p1',
            localId: 'p1',
            createdAt: 0,
            updatedAt: 0,
            source: 'server_pending',
            pendingDeliveryStatus: 'server_queued',
            text: '',
            displayText: t('common.loading'),
            pendingDecryption: { kind: 'loading' },
            rawRecord: { pendingDecryption: { kind: 'loading' } },
        };
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [loadingRow],
            discardedMessages: [],
        }));

        await hoverPendingMessageRow(screen, 'p1');

        expect(screen.findByTestId('pendingMessages.steerNow:p1')).toBeNull();
        expect(screen.findByTestId('pendingMessages.sendNow:p1')).toBeNull();
        expect(screen.findByTestId('pendingMessages.edit:p1')).toBeNull();
        expect(screen.findByTestId('pendingMessages.copy:p1')).toBeNull();
        expect(screen.findByTestId('pendingMessages.remove:p1')).toBeTruthy();

        await screen.update(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [{
                id: 'p1', localId: 'p1', createdAt: 0, updatedAt: 0,
                source: 'server_pending', pendingDeliveryStatus: 'server_queued',
                text: 'Ship the release notes', rawRecord: {},
            } satisfies PendingMessage],
            discardedMessages: [],
        }));
        await hoverPendingMessageRow(screen, 'p1');

        expect(screen.findByTestId('pendingMessages.edit:p1')).toBeTruthy();
        expect(screen.findByTestId('pendingMessages.sendNow:p1')).toBeTruthy();
        expect(screen.findByTestId('pendingMessages.steerNow:p1')).toBeTruthy();
        expect(screen.findByTestId('pendingMessages.remove:p1')).toBeTruthy();
    });

	    it('renders with app theme shape (no secondary background / no danger box)', async () => {
	        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
	        await expect((async () => {
            await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                        sessionId: 's1',
                        pendingMessages: [{ id: 'p1', text: 'hello', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} }],
                        discardedMessages: [],
                    }));
            })()).resolves.toBeUndefined();
    });

    it('does not delete or close when send fails', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = { active: true, presence: 'online', thinking: false };
        modalConfirm.mockResolvedValueOnce(true);
        pendingResponse = () => Response.json({ error: 'send_failed' }, { status: 500 });

        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: [queuedMessage('p1', 1)],
                discardedMessages: [],
            }));

        await hoverPendingMessageRow(screen, 'p1');

        const sendNow = screen.findByTestId('pendingMessages.sendNow:p1');
        expect(sendNow).toBeTruthy();

        await screen.pressByTestIdAsync('pendingMessages.sendNow:p1');

        expect(pendingWrites.filter(request => request.method === 'DELETE')).toEqual([]);
        await vi.waitFor(() => expect(modalAlert).toHaveBeenCalledTimes(1));
    });

    it('keeps the pending row when send-now is queued for retry', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        modalConfirm.mockResolvedValueOnce(true);
        sessionValue = { active: true, presence: 'online', thinking: false };

        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: [queuedMessage('p1', 1)],
                discardedMessages: [],
            }));

        await hoverPendingMessageRow(screen, 'p1');
        await screen.pressByTestIdAsync('pendingMessages.sendNow:p1');

        await expectSendNowAction({ localId: 'p1', deliveryIntent: 'interrupt_and_send' });
        expect(screen.findByTestId('pendingMessages.row:p1')).toBeTruthy();
        expect(renderedPendingOrder(screen)).toEqual(['p1']);
        expect(pendingWrites.filter(request => request.method === 'DELETE')).toEqual([]);
        expect(pendingWrites.filter(request => request.path.endsWith('/discard'))).toEqual([]);
        expect(modalAlert).toHaveBeenCalledTimes(0);
    });

    describe('send crossover: one queued utterance paints like its committed bubble', () => {
        const longText = 'x'.repeat(400);
        const crossoverSettings = {
            transcriptPendingQueueMaxHeightPx: 80,
            transcriptPendingQueueExpandedMaxHeightPx: 520,
            transcriptPendingMessageCollapseThresholdChars: 160,
            transcriptPendingMessageCollapsedLines: 2,
        };

        function longPendingMessage(id: string, createdAt: number) {
            return { id, text: longText, displayText: undefined, createdAt, updatedAt: createdAt, localId: id, rawRecord: {} };
        }

        it('never truncates the head, and bounds it well above the compact backlog strip', async () => {
            settingValues = crossoverSettings;
            const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
            const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: [longPendingMessage('p1', 0)],
                discardedMessages: [],
            }));

            const scroll = screen.findByTestId('pendingMessages.scroll');
            expect(scroll!.props.style?.maxHeight).toBe(resolvePendingQueueHeadMaxHeightPx(LINE_PX, PENDING_MESSAGE_ACTION_ROW_HEIGHT_PX));
            expect(scroll!.props.style?.maxHeight).toBeGreaterThan(80);
            expect(screen.findByType('MarkdownView' as any)).toBeTruthy();
            expect(screen.findByTestId('pendingMessages.viewMore:p1')).toBeNull();

            // Under the head bound nothing is hidden, and the queue has no header toggle at all.
            await act(async () => {
                scroll!.props.onContentSizeChange(0, 120);
            });
            expect(screen.findByTestId('pendingMessages.headerToggle')).toBeNull();
        });

        /**
         * A second message collapses the ROWS BEHIND the head, never the head itself: the head is
         * the next message to be processed, so it keeps the shape it will cross over in and its
         * bubble keeps reporting the painted height the committed row inherits.
         */
        it('collapses the backlog behind the head, and keeps the head itself intact', async () => {
            settingValues = crossoverSettings;
            const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
            const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: [longPendingMessage('p1', 0), longPendingMessage('p2', 1)],
                discardedMessages: [],
            }));

            expect(screen.findByTestId('pendingMessages.scroll')!.props.style?.maxHeight).toBe(QUEUE_CAP_PX);
            // p1 is the head: never clamped, so it has no "View more". p2 is backlog: clamped.
            expect(screen.findByTestId('pendingMessages.viewMore:p1')).toBeNull();
            expect(screen.findByTestId('pendingMessages.viewMore:p2')!.props.role ?? screen.findByTestId('pendingMessages.viewMore:p2')!.props.accessibilityRole).toBe('button');
            expect(screen.findByTestId('pendingMessages.viewMore:p2')!.props['aria-expanded']).toBe(false);

            await screen.pressByTestIdAsync('pendingMessages.viewMore:p2');

            expect(screen.findByTestId('pendingMessages.viewMore:p2')!.props['aria-expanded']).toBe(true);
        });

        // On the web a button role renders a <button>; a toggle inside the message's press target
        // is a <button> inside a <button>, which React rejects and browsers re-parent.
        it('keeps the "View more" toggle beside the message\'s press target, never inside it', async () => {
            settingValues = crossoverSettings;
            const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
            const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: [longPendingMessage('p1', 0), longPendingMessage('p2', 1)],
                discardedMessages: [],
            }));

            const message = screen.findHostByTestId('pendingMessages.message:p2')!;
            expect(screen.findHostByTestId('pendingMessages.viewMore:p2')).toBeTruthy();
            expect(message.findAll((node) => node.props?.testID === 'pendingMessages.viewMore:p2')).toHaveLength(0);
        });
    });

    /**
     * PRODUCER side of the crossover carry. The committed row inherits the bubble height this block
     * measures, so exactly one row may publish it: the HEAD, which is the message about to cross
     * over and the only one painted in full.
     *
     * A backlog row must NOT publish: it is line-clamped (not the height its twin will have) and,
     * once expanded, paints a "View less" Pressable INSIDE the measured bubble that the committed
     * row never has — an overshoot, and Legend accumulates overshoot into a gap under the tail.
     */
    describe('publishing the painted bubble height', () => {
        function longPending(id: string, createdAt: number) {
            return {
                id,
                text: 'x'.repeat(400),
                displayText: undefined,
                createdAt,
                updatedAt: createdAt,
                localId: `local-${id}`,
                rawRecord: {},
            };
        }

        async function measureBubbles(pendingMessages: ReturnType<typeof longPending>[]) {
            const measured: { localId: string; bubbleHeightPx: number }[] = [];
            const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
            const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock as any, {
                sessionId: 's1',
                pendingMessages,
                discardedMessages: [],
                onPaintedUtteranceBubbleMeasured: (m: { localId: string; bubbleHeightPx: number }) => {
                    measured.push(m);
                },
            }));
            const publishesLayout: string[] = [];
            for (const message of pendingMessages) {
                const bubble = screen.findByTestId(`pendingMessages.bubble:${message.id}`);
                expect(bubble).toBeTruthy();
                // The measured node is the painted prompt surface the committed row inherits: it holds
                // the message, never the row's status mark, byline or actions (their height is not the
                // committed bubble's).
                expect(bubble!.findAll((node) => node.props?.testID === `pendingMessages.message:${message.id}`).length).toBeGreaterThan(0);
                expect(bubble!.findAll((node) => node.props?.testID === `pendingMessages.pendingAffordance:${message.id}`)).toHaveLength(0);
                // A row that must not publish does not merely return early — it attaches no
                // `onLayout` at all, so there is no path from its layout to the carried height.
                if (typeof bubble?.props?.onLayout !== 'function') continue;
                publishesLayout.push(message.id);
                await act(async () => {
                    invokeTestInstanceHandler(
                        bubble,
                        'onLayout',
                        { nativeEvent: { layout: { height: 160 } } },
                        `pendingMessages.bubble:${message.id}`,
                    );
                });
            }
            return { measured, publishesLayout, screen };
        }

        it('publishes the head bubble, and only the head', async () => {
            settingValues = {
                transcriptPendingQueueMaxHeightPx: 80,
                transcriptPendingQueueExpandedMaxHeightPx: 520,
                transcriptPendingMessageCollapseThresholdChars: 160,
                transcriptPendingMessageCollapsedLines: 2,
            };
            const { measured, publishesLayout } = await measureBubbles([longPending('p1', 0), longPending('p2', 1)]);

            expect(publishesLayout).toEqual(['p1']);
            expect(measured).toEqual([{ localId: 'local-p1', bubbleHeightPx: 160 }]);
        });

        it('publishes a lone utterance, which is always the head', async () => {
            settingValues = {
                transcriptPendingQueueMaxHeightPx: 80,
                transcriptPendingQueueExpandedMaxHeightPx: 520,
                transcriptPendingMessageCollapseThresholdChars: 160,
                transcriptPendingMessageCollapsedLines: 2,
            };
            const { measured, publishesLayout } = await measureBubbles([longPending('p1', 0)]);

            expect(publishesLayout).toEqual(['p1']);
            expect(measured).toEqual([{ localId: 'local-p1', bubbleHeightPx: 160 }]);
        });
    });

    function queuedPendingMessages() {
        return [
            { id: 'p1', text: 'hello', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} },
            { id: 'p2', text: 'world', displayText: undefined, createdAt: 1, updatedAt: 1, localId: 'p2', rawRecord: {} },
        ];
    }

    it('bounds a queue at the head cap plus the compact backlog strip', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: queuedPendingMessages(),
                discardedMessages: [],
            }));

        const scroll = screen.findByType('ScrollView');
        expect(scroll.props.style?.maxHeight).toBe(QUEUE_CAP_PX);
        expect(scroll.props.style?.marginTop).toBe(0);
        expect(scroll.props.contentContainerStyle).toMatchObject({ paddingTop: 6, paddingBottom: 0 });
    });

    it('keeps an overflowing queue inside its compact bound, scrolling under its edge fades', async () => {
        settingValues = {
            transcriptPendingQueueMaxHeightPx: 80,
            transcriptPendingQueueReorderRowHeightPx: 24,
        };
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: queuedPendingMessages(),
                discardedMessages: [],
            }));

        const scroll = screen.findByTestId('pendingMessages.scroll');
        await act(async () => {
            scroll!.props.onContentSizeChange(0, QUEUE_CAP_PX + 40);
        });

        expect(screen.findByType('ScrollView').props.style?.maxHeight).toBe(QUEUE_CAP_PX);
        expect(screen.findByType('ScrollView').props.style?.height).toBe(QUEUE_CAP_PX);
    });

    it('releases the transcript row reservation when the queue header expands or collapses the overflowing queue', async () => {
        settingValues = {
            transcriptPendingQueueMaxHeightPx: 80,
            transcriptPendingQueueExpandedMaxHeightPx: 520,
            transcriptPendingQueueReorderRowHeightPx: 24,
        };
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const { TranscriptRowLayoutMutationProvider } = await import(
            '@/components/sessions/transcript/measurement/TranscriptRowLayoutMutationContext'
        );
        const prepareRowLayout = vi.fn();
        const screen = await renderScreen(
            <TranscriptRowLayoutMutationProvider value={prepareRowLayout}>
                <PendingMessagesTranscriptBlock sessionId="s1" pendingMessages={queuedPendingMessages()} discardedMessages={[]} />
            </TranscriptRowLayoutMutationProvider>,
        );

        await act(async () => {
            screen.findByTestId('pendingMessages.scroll')!.props.onContentSizeChange(0, 400);
        });
        expect(prepareRowLayout).not.toHaveBeenCalled();
        expect(screen.findByType('ScrollView').props.style?.maxHeight).toBe(QUEUE_CAP_PX);

        const toggle = screen.findByTestId('pendingMessages.headerToggle');
        expect(toggle).toBeTruthy();
        await act(async () => { toggle!.props.onPress(); });
        expect(screen.findByType('ScrollView').props.style?.maxHeight).toBe(520);
        expect(screen.findByType('ScrollView').props.style?.height).toBe(400);
        expect(prepareRowLayout).toHaveBeenLastCalledWith({ reason: 'expand', sourceId: 'pending-queue' });

        await act(async () => { screen.findByTestId('pendingMessages.headerToggle')!.props.onPress(); });
        expect(screen.findByType('ScrollView').props.style?.maxHeight).toBe(QUEUE_CAP_PX);
        expect(prepareRowLayout).toHaveBeenLastCalledWith({ reason: 'collapse', sourceId: 'pending-queue' });
    });

    it('does not show a header toggle when pending content fits the compact height', async () => {
        settingValues = {
            transcriptPendingQueueMaxHeightPx: 80,
            transcriptPendingQueueReorderRowHeightPx: 24,
        };
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: queuedPendingMessages(),
                discardedMessages: [],
            }));

        const scroll = screen.findByTestId('pendingMessages.scroll');
        await act(async () => {
            scroll!.props.onContentSizeChange(0, 72);
        });

        expect(screen.findByTestId('pendingMessages.headerToggle')).toBeNull();
        expect(screen.findByType('ScrollView').props.style?.maxHeight).toBe(QUEUE_CAP_PX);
    });

    it('keeps the pending queue viewport above the row estimate when web content measurement underflows', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: queuedPendingMessages().slice(0, 1),
                discardedMessages: [],
            }));

        const scroll = screen.findByTestId('pendingMessages.scroll');
        await act(async () => {
            scroll!.props.onContentSizeChange(0, 6);
        });

        expect(screen.findByType('ScrollView').props.style?.height).toBe(72);
        expect(screen.findByTestId('pendingMessages.headerToggle')).toBeNull();
    });

    it('shows the queued affordance instead of a loading spinner for accepted pending rows', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: [{ id: 'p1', text: 'hello', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', deliveryStatus: 'accepted', rawRecord: {} }],
                discardedMessages: [],
            }));

        expect(screen.findByTestId('pendingMessages.acceptedIndicator:p1')).toBeNull();
        expect(screen.findByTestId('pendingMessages.queuedIndicator:p1')).toBeNull();
        expect(screen.findByTestId('pendingMessages.pendingAffordanceLabel:p1')).toBeTruthy();
    });

    it('renders explicit queued actions and malformed actions with truthful visible labels', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = { active: true, presence: 'online' };
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [{ ...queuedMessage('steer', 0), pendingRequestedAction: { v: 1, kind: 'steer_now' } }],
            discardedMessages: [],
        }));

        expect(screen.findByTestId('pendingMessages.pendingAffordanceLabel:steer')?.props.children).toBe('Steer now');

        await screen.update(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [{ ...queuedMessage('send', 0), pendingRequestedAction: { v: 1, kind: 'send_now' } }],
            discardedMessages: [],
        }));
        expect(screen.findByTestId('pendingMessages.pendingAffordanceLabel:send')?.props.children).toBe('Send now');

        await screen.update(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [{ ...queuedMessage('malformed', 0), pendingRequestedActionMalformed: true }],
            discardedMessages: [],
        }));
        expect(screen.findByTestId('pendingMessages.pendingAffordanceLabel:malformed')?.props.children).toBe('Delivery action needs review');
    });

    it.each(['enqueue', 'send_now'] as const)('marks %s "Queued" while Home waits for a person and the Session still looks running', async kind => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = { active: true, presence: 'online' };
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [{ ...queuedMessage('visitor', 0), pendingRequestedAction: { v: 1, kind },
                pendingActivationHoldReason: 'waits_for_person' }],
            discardedMessages: [],
        }));
        expect(screen.findByTestId('pendingMessages.pendingAffordanceLabel:visitor')?.props.children).toBe('Queued');
    });

    it('marks a waiting message "Queued" and keeps its own defer reason for assistive tech', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const { sync } = await import('@/sync/sync');
        const { settingsVersion, settingsScope } = storage.getState();
        // The shared render fixture publishes version 1.
        const version = Math.max(settingsVersion ?? 0, 1) + 1;
        home.replaceAccountSettings('a', { version, settings: {
            actionsSettingsV1: actionPolicy, sessionPendingQueueDeliveryTiming: 'after_runtime_idle',
        } });
        await sync.refreshAccountSettingsFromServer(version, settingsScope);
        sessionValue = {
            active: true,
            presence: 'online',
            runtimeActivityState: 'active',
            runtimeActivityActiveCount: 1,
            runtimeActivityObservedAt: Date.now(),
            runtimeActivityRevision: 1,
        };
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [queuedMessage('head', 0), queuedMessage('later', 1)],
            discardedMessages: [],
        }));

        expect(screen.findByTestId('pendingMessages.pendingAffordanceLabel:head')?.props.children).toBe('Queued');
        expect(screen.findByTestId('pendingMessages.pendingAffordanceLabel:later')?.props.children).toBe('Queued');
        expect(screen.findByTestId('pendingMessages.pendingAffordance:head')?.props.accessibilityLabel)
            .toBe('Queued. Waiting for the current work to finish');
        expect(screen.findByTestId('pendingMessages.pendingAffordance:later')?.props.accessibilityLabel)
            .toBe('Queued. Waiting for an earlier message');
    });

    it.each(['native', 'connected', 'failed check', 'shared with a guest'] as const)('marks a message that waits for the Session limit "Queued" and tells assistive tech when it resets (%s)', async kind => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const resetAtMs = Date.now() + 2 * 60 * 60_000;
        sessionValue = { active: false, presence: 'offline', thinking: false, metadata: kind === 'shared with a guest' ? { usageLimitWaitV1: {
            status: 'waiting', issueFingerprint: 'usage-limit:codex:turn-1:1:no-reset', armedAtMs: 1, resetAtMs, nextCheckAtMs: resetAtMs, attemptCount: 0,
        } } : { sessionUsageLimitRecoveryV1: {
            v: 1, status: 'waiting', resumePromptMode: 'standard', issueFingerprint: 'usage-limit:codex:turn-1:1:no-reset', armedAtMs: 1,
            resetAtMs, nextCheckAtMs: kind === 'failed check' ? null : resetAtMs, attemptCount: 0, maxAttempts: 3, lastProbeError: null, selectedAuth: { kind: 'native' },
            // The Home does not hold messages once no check is due.
            ...(kind === 'connected' ? { runtimeAuthRecoveryAttemptId: 'attempt-1' } : {}) } } };
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [queuedMessage('head', 0), queuedMessage('later', 1),
                { ...queuedMessage('urgent', 2), pendingRequestedAction: { v: 1, kind: 'send_now' } }],
            discardedMessages: [],
        }));
        const label = (id: string) => screen.findByTestId(`pendingMessages.pendingAffordanceLabel:${id}`)?.props.children;

        // The card above the composer says the limit and its reset.
        expect(label('head')).toBe('Queued');
        const spoken = screen.findByTestId('pendingMessages.pendingAffordance:head')?.props.accessibilityLabel;
        if (kind === 'failed check') expect(spoken).not.toContain('usage limit');
        else expect(spoken).toBe(`Queued. Waiting for usage limit reset · resets ${formatMoment(resetAtMs, Date.now())}`);
        expect(label('later')).toBe('Queued');
        expect(label('urgent')).not.toContain('usage limit');
    });

    it.each([false, true])('names the blocked predecessor while the runtime is offline (split transcript rows: %s)', async (splitRows) => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = { active: false, presence: 'offline', runtimeActivityState: 'unknown' };
        const blocked: PendingMessage = {
            ...queuedMessage('stuck', 0),
            text: 'Continue the retry cap review',
            source: 'server_pending',
            pendingDeliveryStatus: 'blocked',
            pendingDeliveryBlockedReason: 'provider_rejected_before_acceptance',
        };
        const queue = [queuedMessage('ahead', 0), blocked, queuedMessage('held', 2)];
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: splitRows ? [queue[2]!] : queue,
            ...(splitRows ? { pendingQueueContexts: resolvePendingMessagesPresentationByRecipient(queue) } : {}),
            discardedMessages: [],
        }));

        expect(screen.findByTestId('pendingMessages.pendingAffordanceLabel:held')?.props.children)
            .toBe('Behind a blocked message · Waiting for “Continue the retry cap review”');
        expect(screen.findByTestId('pendingMessages.pendingAffordance:held')?.props.accessibilityLabel)
            .toBe('Behind a blocked message · Waiting for “Continue the retry cap review”');
        // A row ahead of the blocked one is not held by it.
        if (splitRows) {
            expect(screen.findByTestId('pendingMessages.pendingAffordanceLabel:ahead')).toBeNull();
            expect(screen.findByTestId('pendingMessages.reorder:held')).not.toBeNull();
        } else {
            expect(screen.findByTestId('pendingMessages.pendingAffordanceLabel:ahead')?.props.children).toBe('Queued');
        }
    });

    it('opens the Session model picker from the missing-model blocked input', async () => {
        const { registerSessionComposerPresentationTarget } = await import('../presentation/sessionComposerPresentationTargets');
        const { SESSION_MODEL_PICKER_CHIP_KEY } = await import('../presentation/useSessionModelPickerEntry');
        const openActionChip = vi.fn(() => true);
        onTestFinished(registerSessionComposerPresentationTarget({ serverId: homeA, sessionId: 's1' }, {
            readSnapshot: () => ({ revision: 0, ref: { kind: 'session', sessionId: 's1' }, text: '', references: [], attachments: [], layout: 'wrap', capabilities: { text: true, references: true, attachments: true, submit: true }, state: { focused: false, editable: true, submittable: true, submitting: false, running: false } }),
            readRevision: () => 0, replace: () => 0,
            submitDraft: async () => ({ ok: true, result: {} }),
            openActionChip, hasActionChip: key => key === SESSION_MODEL_PICKER_CHIP_KEY,
        }));
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = { active: true };
        const blocked: PendingMessage = {
            ...queuedMessage('retired-model', 0), source: 'server_pending', pendingDeliveryStatus: 'blocked',
            pendingDeliveryBlockedReason: 'provider_unavailable_before_acceptance',
            pendingDeliveryRuntimeIssue: {
                v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
                code: 'agent_session_error', occurredAt: 2, inputRejected: true,
                failureCause: { phase: 'turn', failureReason: 'unknown', code: 'agent_session_error', providerErrorCode: 'model_not_found' },
            },
        };
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1', pendingMessages: [blocked, queuedMessage('later', 1)], discardedMessages: [],
        }));

        expect(screen.findByTestId('pendingMessages.blockedDeliveryReason:retired-model')?.props.children)
            .toBe(t('session.startFailure.modelUnavailable'));
        await screen.pressByTestIdAsync('pendingMessages.chooseModel:retired-model');
        expect(openActionChip).toHaveBeenCalledWith(SESSION_MODEL_PICKER_CHIP_KEY, undefined);
        expect(pendingWrites).toEqual([]);

        await hoverPendingMessageRow(screen, 'retired-model');
        await screen.pressByTestIdAsync('pendingMessages.more:retired-model');
        await screen.pressByTestIdAsync('pendingMessages.menu.sendNow:retired-model');
        await expectSendNowAction({ localId: 'retired-model', deliveryIntent: 'interrupt_and_send' });
        expect(pendingWrites).toHaveLength(1);
    });

    it.each(['owner', 'viewer'] as const)('explains a broken attachment plugin from shared metadata (%s)', async role => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = { active: true, ...(role === 'viewer' ? { access: createSessionAccessFixture('view') } : {}) };
        const localId = 'task-start';
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [{
                ...queuedMessage(localId, 0), text: 'Fix this.', source: 'server_pending', pendingDeliveryStatus: 'blocked',
                pendingDeliveryBlockedReason: 'provider_rejected_before_acceptance',
                pendingDeliveryRuntimeIssue: projectSessionRuntimeIssueForRecipientV1(projectSessionRuntimeIssueMetadataV1({
                    v: 1, scope: 'primary_session', status: 'failed', source: 'dependency_failure',
                    code: 'composer_attachment_resolution_failed', occurredAt: 2, inputRejected: true,
                    failureCause: {
                        phase: 'turn_start', failureReason: 'unknown', code: 'composer_attachment_resolution_failed', retryable: false,
                        preparationCause: { code: 'plugin_daemon_module_load_failed', stage: 'dispatch' },
                    },
                }), role === 'owner') ?? undefined,
            }],
            discardedMessages: [],
        }));

        expect(screen.findByTestId(`pendingMessages.blockedDeliveryReason:${localId}`)?.props.children)
            .toMatch(/read the attachment.*plugin/i);
        await hoverPendingMessageRow(screen, localId);
        if (role === 'viewer') {
            expect(screen.findByTestId(`pendingMessages.sendNow:${localId}`)).toBeNull();
            return;
        }
        expect(screen.findByTestId(`pendingMessages.sendNow:${localId}`)?.props.accessibilityLabel).toBe('Try again');
        await screen.pressByTestIdAsync(`pendingMessages.sendNow:${localId}`);
        await expectSendNowAction({ localId, deliveryIntent: 'interrupt_and_send' });
        expect(pendingWrites).toHaveLength(1);
    });

    it('keeps a message and its retry when the attachment needs the sender’s Account', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = { active: true };
        const localId = 'guest-attachment';
        const issue = projectSessionRuntimeIssueMetadataV1({
            v: 1, scope: 'primary_session', status: 'failed', source: 'dependency_failure',
            code: 'composer_attachment_resolution_failed', occurredAt: 2, inputRejected: true,
            failureCause: {
                phase: 'turn_start', failureReason: 'unknown', code: 'composer_attachment_resolution_failed', retryable: false,
                preparationCause: { code: 'plugin_action_caller_unavailable', stage: 'dispatch', requestId: 'private-request-id' },
            },
        });
        expect(issue.failureCause?.preparationCause).toEqual({ code: 'plugin_action_caller_unavailable', stage: 'dispatch' });
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [{
                ...queuedMessage(localId, 0), text: 'Read my selection', source: 'server_pending', pendingDeliveryStatus: 'blocked',
                pendingDeliveryBlockedReason: 'provider_rejected_before_acceptance', pendingDeliveryRuntimeIssue: issue,
            }],
            discardedMessages: [],
        }));

        expect(screen.findByTestId(`pendingMessages.blockedDeliveryReason:${localId}`)?.props.children)
            .toBe(t('session.runtimeFailure.composerAttachmentAccountUnavailable'));
        await hoverPendingMessageRow(screen, localId);
        await screen.pressByTestIdAsync(`pendingMessages.sendNow:${localId}`);
        await expectSendNowAction({ localId, deliveryIntent: 'interrupt_and_send' });
    });

    it('shows why a Follow report was held before provider delivery', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = { active: true };
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [{
                ...queuedMessage('follow-block', 0),
                source: 'server_pending',
                pendingDeliveryStatus: 'blocked',
                pendingDeliveryBlockedReason: 'provider_unavailable_before_acceptance',
                pendingDeliveryRuntimeIssue: {
                    v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
                    code: 'session_follow_context_unavailable', occurredAt: 2,
                },
            }],
            discardedMessages: [],
        }));

        expect(screen.findByTestId('pendingMessages.blockedDeliveryReason:follow-block')?.props.children)
            .toBe(t('session.follow.notificationBody.sourceUnavailable'));
    });

    it('shows the recorded startup cause for its blocked input and keeps the reason for a Provider failure', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = { active: true };
        const startupIssue = {
            v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
            code: 'agent_session_error', occurredAt: 2,
            failureCause: { phase: 'client_start', code: 'agent_startup_transport_failed', failureReason: 'unclassified_provider_error' },
        } as const;
        const reason = "Claude couldn't start: Wrong program: expected Claude.";
        storage.getState().applyMessages('s1', [
            { id: 'matching-diagnostic', role: 'agent', seq: 2, localId: 'startup-block:runtime_issue', createdAt: 2, isSidechain: false,
                content: [{ type: 'text', text: reason, uuid: 'matching-diagnostic', parentUUID: null }], meta: { source: 'runtime', runtimeIssueV1: startupIssue,
                    runtimeIssueHasNativeReason: true } },
            { id: 'other-diagnostic', role: 'agent', seq: 3, localId: 'other-input:runtime_issue', createdAt: 3, isSidechain: false,
                content: [{ type: 'text', text: "Claude couldn't start: a different cause.", uuid: 'other-diagnostic', parentUUID: null }], meta: { source: 'runtime',
                    runtimeIssueV1: startupIssue, runtimeIssueHasNativeReason: true } },
        ]);
        const blocked = (id: string, index: number): PendingMessage => ({
            ...queuedMessage(id, index), source: 'server_pending', pendingDeliveryStatus: 'blocked',
            pendingDeliveryBlockedReason: 'provider_unavailable_before_acceptance',
        });
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [{ ...blocked('startup-block', 0), pendingDeliveryRuntimeIssue: startupIssue }, blocked('provider-block', 1)],
            discardedMessages: [],
        }));

        expect(screen.findByTestId('pendingMessages.blockedDeliveryReason:startup-block')?.props.children).toBe(reason);
        expect(screen.findByTestId('pendingMessages.blockedDeliveryReason:provider-block')?.props.children)
            .toBe(t('session.pendingMessages.deliveryBlockedReasons.providerUnavailableBeforeAcceptance'));
    });

    it.each([undefined, { kind: 'execution_run' as const, runId: 'run-1' }])('selects exact recipient context from a mixed queue (%j)', async (recipient) => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = { active: true, presence: 'online', runtimeActivityState: 'idle', runtimeActivityActiveCount: 0 };
        const run = { ...queuedMessage('run', 0), recipient: { kind: 'execution_run' as const, runId: 'run-1' } };
        const main = queuedMessage('main', 1);
        const queue = [run, main];
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1', recipient, pendingMessages: queue,
            pendingQueueContexts: resolvePendingMessagesPresentationByRecipient(queue), discardedMessages: [],
        }));
        expect(screen.findByTestId(`pendingMessages.row:${recipient ? 'run' : 'main'}`)).not.toBeNull();
        expect(screen.findByTestId(`pendingMessages.row:${recipient ? 'main' : 'run'}`)).toBeNull();
    });

    it('delegates pending edit to the composer owner without opening a prompt', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const onEditPendingMessage = vi.fn();
        const message: PendingMessage = {
            id: 'p1',
            text: 'hello\nfrom queue',
            displayText: 'hello\nfrom queue',
            createdAt: 0,
            updatedAt: 0,
            localId: 'p1',
            rawRecord: {},
        };
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: [message],
                discardedMessages: [],
                onEditPendingMessage,
            }));

        await hoverPendingMessageRow(screen, 'p1');
        await screen.pressByTestIdAsync('pendingMessages.edit:p1');

        expect(modalPrompt).toHaveBeenCalledTimes(0);
        expect(onEditPendingMessage).toHaveBeenCalledTimes(1);
        expect(onEditPendingMessage).toHaveBeenCalledWith({
            id: 'p1',
            text: 'hello\nfrom queue',
            displayText: 'hello\nfrom queue',
            message,
        });
    });

    it.each([
        ['their own refused message', {}, 'withdraw'],
        ['their own refused message that Send now put back in the queue', { admitted: true }, 'withdraw'],
        ['a message an Embed visitor or a limited token sent', { pendingSentWithLimitedAccess: true }, null],
        ["another person's message", { author: 'other-account' }, null],
        ['a message to a helper Run', { recipient: { kind: 'execution_run' as const, runId: 'run-1' } }, null],
    ] as const)('takes %s back to the composer with Edit, or offers no Edit', async (_case, { admitted, author, ...fields }: Readonly<{
        admitted?: true; author?: string; pendingSentWithLimitedAccess?: true; recipient?: PendingMessage['recipient'];
    }>, mode) => {
        sessionValue = { active: true, activeAt: Date.now(), presence: 'online', thinking: false,
            runtimeActivityState: 'idle', runtimeActivityActiveCount: 0 };
        const { request } = buildTrustedHostSessionInputAdmissionV1('ui');
        const message: PendingMessage = {
            ...queuedMessage('refused', 1), ...fields, source: 'server_pending',
            accountActor: { v: 1, serverId: homeA, accountId: author ?? 'account-a', profile: null },
            ...(admitted ? { pendingDeliveryStatus: 'server_queued' as const, rawRecord: { role: 'user', content: { type: 'text', text: 'refused' },
                meta: { [SESSION_INPUT_AUTHORITY_META_KEY]: { ...request, permission: { admittedPermissionCeiling: 'default' } } } } }
                : { pendingDeliveryStatus: 'blocked' as const, pendingDeliveryBlockedReason: 'provider_rejected_before_acceptance' as const }),
        };
        const onEditPendingMessage = vi.fn();
        const Component = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(<Component sessionId="s1" pendingMessages={[message]} discardedMessages={[]}
            recipient={fields.recipient} onEditPendingMessage={onEditPendingMessage} />);

        await hoverPendingMessageRow(screen, 'refused');
        if (!admitted) await screen.pressByTestIdAsync('pendingMessages.more:refused');
        expect(screen.findByTestId('pendingMessages.edit:refused') !== null).toBe(mode !== null);
        if (!mode) return;
        onEditPendingMessage.mockResolvedValue({
            status: 'not_removed', outcome: 'delivery_unknown',
            failure: { ok: false, errorCode: 'approval_rejected', error: 'approval_rejected' },
        });
        await screen.pressByTestIdAsync('pendingMessages.edit:refused');
        expect(onEditPendingMessage).toHaveBeenCalledWith(expect.objectContaining({ id: 'refused', message, mode }));
        expect(screen.findByTestId('pendingMessages.row:refused')).not.toBeNull();
        expect(modalAlert).not.toHaveBeenCalled();
    });

    it.each([
        ['their own message', {}, true],
        ['a message an Embed visitor or a limited token sent', { pendingSentWithLimitedAccess: true }, false],
        ["another person's message", { author: 'other-account' }, false],
        ['a message without a known writer', { author: null }, false],
        ['a message that was already sent as a new one', { discardedReason: 'resent_as_new' }, false],
        ["an answer to another Session's question", { returnedAnswer: true }, false],
        ['a message this device cannot open', { pendingDecryptFailure: { kind: 'decrypt_failed' } }, false],
    ] as const)('takes %s under "Not sent" back to the composer with Edit, or offers no Edit', async (_case, { author, returnedAnswer, ...fields }: Readonly<{
        author?: string | null; pendingSentWithLimitedAccess?: true; discardedReason?: 'resent_as_new'; returnedAnswer?: true;
        pendingDecryptFailure?: PendingMessage['pendingDecryptFailure'];
    }>, offered) => {
        const admission = buildTrustedHostSessionInputAdmissionV1('agent');
        const message = createDiscardedPendingMessageFixture({ ...queuedMessage('refused', 1), discardedReason: 'resume_failed', ...fields,
            ...(returnedAnswer ? { rawRecord: buildProtectedSessionInputTextRecordV1({ text: 'refused', meta: {}, admission: { provenance: admission.provenance,
                request: SessionInputRequestV1Schema.parse({ ...admission.request, returnedAnswer: {
                    requestSessionId: 's1', requestLocalId: 'request-1', outcome: 'answer', delivery: 'wake' } }) } }) } : {}),
            accountActor: author === null ? null : { v: 1, serverId: homeA, accountId: author ?? 'account-a', profile: null } });
        const onEditPendingMessage = vi.fn();
        const Component = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(<Component sessionId="s1" pendingMessages={[]} discardedMessages={[message]}
            onEditPendingMessage={onEditPendingMessage} />);

        const more = screen.findByTestId('pendingMessages.discarded.more:refused');
        if (more) await screen.pressByTestIdAsync('pendingMessages.discarded.more:refused');
        expect(screen.findByTestId('pendingMessages.discarded.edit:refused') !== null).toBe(offered);
        if (!offered) return;
        await screen.pressByTestIdAsync('pendingMessages.discarded.edit:refused');
        expect(onEditPendingMessage).toHaveBeenCalledWith(expect.objectContaining({ id: 'refused', message, mode: 'withdraw' }));
    });

    it('shows the exact textless sticker in both queued and retained failed prompts', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const sticker = (assetId: string, label: string) => ({
            text: '',
            rawRecord: { meta: { happierStructuredInputV1: {
                v: 1,
                composerAttachments: [{
                    v: 1,
                    instanceId: assetId,
                    attachment: COMPOSER_EXPRESSION_ATTACHMENT_V1,
                    key: `pinned-pack:${assetId}`,
                    value: { kind: 'pack_asset', packId: 'pinned-pack', assetId, version: '1.0.0', label },
                    presentation: { label, typeLabel: 'Sticker' },
                }],
            } } },
        });
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [createPendingMessageFixture({
                ...sticker('blue', 'Pinned blue'), id: 'queued-sticker', localId: 'queued-sticker',
            })],
            discardedMessages: [createDiscardedPendingMessageFixture({
                ...sticker('violet', 'Pinned violet'), id: 'failed-sticker', localId: 'failed-sticker',
                discardedReason: 'attachment_unavailable',
            })],
        }));

        expect(screen.findByTestId('transcript-composer-expression:queued-sticker:blue')).not.toBeNull();
        expect(screen.findByTestId('transcript-composer-expression:failed-sticker:violet')).not.toBeNull();
        expect(screen.getTextContent()).toContain(':Pinned blue:');
        expect(screen.getTextContent()).toContain(':Pinned violet:');
    });

    it('keeps the piece cut out of a file while a message waits and after it failed', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const { TranscriptComposerAttachmentDisplayContext } = await import('@/components/sessions/transcript/composerAttachments/messageComposerAttachments');
        const rawRecord = { meta: { happierStructuredInputV1: { v: 1, composerAttachments: [{
            v: 1, instanceId: 'prices', attachment: { pluginId: 'happier.document-previews', localId: 'office-selection' },
            key: 'prices', value: {}, presentation: { typeLabel: 'Office selection', label: 'Prices, B4 to B9' },
        }] } } };
        const screen = await renderScreen(
            <TranscriptComposerAttachmentDisplayContext.Provider value={() => ({ content: React.createElement('Piece') })}>
                <PendingMessagesTranscriptBlock sessionId="s1" serverId="home-a"
                    pendingMessages={[createPendingMessageFixture({ id: 'waits', localId: 'waits', text: 'The third price should be €19.', rawRecord })]}
                    discardedMessages={[createDiscardedPendingMessageFixture({ id: 'failed', localId: 'failed', text: 'The third price should be €19.', rawRecord,
                        discardedReason: 'resume_failed' })]} />
            </TranscriptComposerAttachmentDisplayContext.Provider>,
        );
        expect(screen.findByTestId('transcript-composer-attachment:waits:prices')).not.toBeNull();
        expect(screen.findByTestId('transcript-composer-attachment:failed:prices')).not.toBeNull();
    });

    it('shows an attached Task under the words while a message waits and after it failed, unless it stands in the words', async () => {
        const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const { formatInlineReferenceTokenV1 } = await import('@happier-dev/protocol/runtime/input/inlineReferenceTokenV1');
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const rawRecord = { meta: { happierStructuredInputV1: { v: 1, composerAttachments: [{
            v: 1, instanceId: 'crates', attachment: { pluginId: 'happier.triage', localId: 'entry' },
            key: 'crates', value: {}, presentation: { typeLabel: 'Task', label: 'Stack the empty crates', description: 'Happier tasks' },
        }] } } };
        const screen = await renderScreen(<AppPaneProvider><AppSessionTranscriptSourceProvider sessionId="s1"><PendingMessagesTranscriptBlock sessionId="s1" serverId="home-a"
            pendingMessages={[
                createPendingMessageFixture({ id: 'waits', localId: 'waits', text: 'What is this Task about?', rawRecord }),
                createPendingMessageFixture({ id: 'placed', localId: 'placed', text: `Do ${formatInlineReferenceTokenV1({
                    ref: 'attachment:crates', label: 'Stack the empty crates' })} now`, rawRecord }),
            ]}
            discardedMessages={[createDiscardedPendingMessageFixture({ id: 'failed', localId: 'failed', text: 'What is this Task about?', rawRecord,
                discardedReason: 'resume_failed' })]} /></AppSessionTranscriptSourceProvider></AppPaneProvider>);

        for (const id of ['waits', 'failed']) {
            const chip = screen.findByTestId(`transcript-composer-attachment:${id}:crates`);
            expect(chip?.props.accessibilityLabel).toBe('Task — Stack the empty crates — Happier tasks');
        }
        expect(screen.findByTestId('transcript-composer-attachment:placed:crates')).toBeNull();
    });

    it('shows discarded action icons without hover on web', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: [],
                discardedMessages: [
                    { id: 'd1', text: 'hello', displayText: undefined, createdAt: 0, updatedAt: 0, discardedAt: 1, discardedReason: 'manual', localId: 'd1', rawRecord: {} },
                ],
            }));

        const overlay = screen.findByTestId('pendingMessages.discarded.actionsOverlay:d1');
        expect(overlay).toBeTruthy();
        expect(overlay!.props.pointerEvents).toBe('auto');
        expect(screen.findByTestId('pendingMessages.discarded.copy:d1')).toBeTruthy();
    });

    it('copies discarded pending-message text', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [],
            discardedMessages: [
                { id: 'd1', text: 'discarded raw', displayText: 'discarded visible', createdAt: 0, updatedAt: 0, discardedAt: 1, discardedReason: 'manual', localId: 'd1', rawRecord: {} },
            ],
        }));

        await screen.pressByTestIdAsync('pendingMessages.discarded.copy:d1');

        expect(writeClipboardText).toHaveBeenCalledWith('discarded visible');
    });

    it('anchors a discarded-message menu to the visible press point', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [],
            discardedMessages: [
                { id: 'd1', text: 'x'.repeat(600), displayText: undefined, createdAt: 0, updatedAt: 0, discardedAt: 1, discardedReason: 'manual', localId: 'd1', rawRecord: {} },
            ],
        }));

        await act(async () => {
            invokeTestInstanceHandler(
                screen.findByTestId('pendingMessages.discarded.message:d1')!,
                'onPress',
                { nativeEvent: { pageX: 200, pageY: 420 } },
            );
        });

        const menu = screen.findByType('DropdownMenu' as any);
        expect(menu?.props.open).toBe(true);
        expect(menu?.props.popoverAnchor).toEqual({
            kind: 'rect',
            rect: { left: 200, top: 420, height: 1 },
        });
        expect(menu?.props.placement).toBe('auto-vertical');
        expect(menu?.props.matchTriggerWidth).toBe(false);

        await screen.pressByTestIdAsync('pendingMessages.discarded.menu.copy:d1');
        expect(writeClipboardText).toHaveBeenCalledWith('x'.repeat(600));
    });

    it('keeps pending status chips visible while hovering another message on web', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: [
                    { id: 'p1', text: 'one', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} },
                    { id: 'p2', text: 'two', displayText: undefined, createdAt: 1, updatedAt: 1, localId: 'p2', rawRecord: {} },
                ],
                discardedMessages: [],
            }));

        const chipP2Before = screen.findByTestId('pendingMessages.pendingAffordance:p2');
        expect(chipP2Before).toBeTruthy();
        expect(flattenStyle(chipP2Before!.props.style).opacity).not.toBe(0);

        await hoverPendingMessageRow(screen, 'p1');

        const chipP2After = screen.findByTestId('pendingMessages.pendingAffordance:p2');
        expect(chipP2After).toBeTruthy();
        expect(flattenStyle(chipP2After!.props.style).opacity).not.toBe(0);
    });

    it('does not render per-message up/down chevron actions', async () => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1',
                pendingMessages: [
                    { id: 'p1', text: 'one', displayText: undefined, createdAt: 0, updatedAt: 0, localId: 'p1', rawRecord: {} },
                    { id: 'p2', text: 'two', displayText: undefined, createdAt: 1, updatedAt: 1, localId: 'p2', rawRecord: {} },
                ],
                discardedMessages: [],
            }));

        await hoverPendingMessageRow(screen, 'p2');
        expect(screen.findByTestId('pendingMessages.moveUp:p2')).toBeFalsy();
        expect(screen.findByTestId('pendingMessages.moveDown:p1')).toBeFalsy();
    });

    it.each(['failed', 'unconfirmed'] as const)('keeps a durable %s outbox enqueue on retry-or-remove actions until its exact envelope settles', async (sendState) => {
        const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
        sessionValue = createFreshSteerCapableSession();
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: 's1',
            pendingMessages: [{
                id: 'p1', text: 'durable prompt', createdAt: 0, updatedAt: 0, localId: 'p1',
                source: 'local_outbound', deliveryStatus: 'queued', sendState,
                pendingOutboxScope: { serverId: homeA, accountId: 'account-a' },
                pendingOutboxOperation: 'enqueue', rawRecord: {},
            }],
            discardedMessages: [],
        }));

        await hoverPendingMessageRow(screen, 'p1');
        if (sendState === 'failed') await screen.pressByTestIdAsync('pendingMessages.more:p1');
        expect(screen.findByTestId('pendingMessages.retrySend:p1')).toBeTruthy();
        expect(screen.findByTestId('pendingMessages.remove:p1')).toBeTruthy();
        expect(screen.findByTestId('pendingMessages.edit:p1')).toBeNull();
        expect(screen.findByTestId('pendingMessages.steerNow:p1')).toBeNull();
        expect(screen.findByTestId('pendingMessages.sendNow:p1')).toBeNull();
    });

    describe('a new Session first message that was refused or not confirmed', () => {
        let localId = '';
        let nextId = 0;
        beforeEach(() => { localId = `original-first-message-${nextId += 1}`; });
        // The stored send queue outlives a test and reloads into the next one's Session.
        afterEach(async () => {
            const scope = { serverId: homeA, accountId: 'account-a' };
            for (const row of await loadPendingOutboxForSession('s1', scope)) await removePendingOutboxMessage('s1', row.localId, scope, 'enqueue');
        });
        const text = 'Keep this first message';

        async function renderNotice(pendingLaunch: PendingMessage['pendingLaunch'], authorAccountId = 'account-a') {
            const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
            sessionValue = { ...createFreshSteerCapableSession(), access: createSessionAccessFixture('edit') };
            const row: PendingMessage = {
                id: localId, localId, source: 'local_outbound', sendState: 'failed', createdAt: 1, updatedAt: 1, text, pendingLaunch,
                accountActor: buildLocalOutboundAccountActor({ serverId: homeA, accountId: authorAccountId }),
                rawRecord: { role: 'user', content: { type: 'text', text } },
            };
            storage.getState().upsertPendingMessage('s1', row);
            return renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1', pendingMessages: [row], discardedMessages: [],
            }));
        }
        const refuse = (code: string) => {
            pendingResponse = request => request.method === 'POST'
                ? Response.json({ error: code, code }, { status: 400 })
                : undefined;
        };
        const storedMessage = (stored: string) => Response.json({ message: { id: 'committed-first', seq: 1, localId, createdAt: 1,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: stored } } } } });
        const storedRow = () => storage.getState().sessionPending.s1?.messages ?? [];

        it('sends an unconfirmed first message again as the requester with its original identity', async () => {
            pendingResponse = () => Response.json({
                requestedAction: { v: 1, kind: 'send_now' }, terminal: true, didWrite: false,
                message: { id: 'existing-first-message', seq: 1, localId },
            });
            const screen = await renderNotice({ state: 'unresolved' });

            expect(screen.findByTestId(`pendingMessages.message:${localId}`)).toBeTruthy();
            await screen.pressByTestIdAsync(`pendingMessages.retrySend:${localId}`);
            await vi.waitFor(() => expect(pendingWrites).toEqual([expect.objectContaining({
                accountId: 'account-a', home: 'a', method: 'POST', path: '/v2/sessions/s1/pending',
                body: expect.objectContaining({ localId, requestedAction: { v: 1, kind: 'send_now' },
                    content: { t: 'plain', v: expect.objectContaining({ content: { type: 'text', text } }) } }),
            })]));
            await vi.waitFor(() => expect(storedRow().filter(row => row.pendingLaunch || row.sendState === 'failed')).toEqual([]));
            expect(modalAlert).not.toHaveBeenCalled();
        });

        it('hands the message to the ordinary queue when Home gives no answer and keeps the text when its retry is refused', async () => {
            const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
            pendingResponse = () => Response.json({ error: 'unavailable' }, { status: 503 });
            const screen = await renderNotice({ state: 'unresolved' });

            await screen.pressByTestIdAsync(`pendingMessages.retrySend:${localId}`);

            await vi.waitFor(() => expect(storedRow()).toEqual([
                expect.objectContaining({ localId, text, pendingOutboxOperation: 'enqueue' }),
            ]));
            expect(modalAlert).not.toHaveBeenCalled();

            refuse('session_input_unauthorized');
            await vi.waitFor(() => expect(storedRow()).toEqual([expect.objectContaining({ localId, text, sendState: 'failed' })]));
            await screen.update(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1', pendingMessages: storedRow(), discardedMessages: [],
            }));
            expect(screen.findAllByType('MarkdownView' as never).map(node => node.props.markdown)).toEqual([text]);
            expect(new Set(pendingWrites.map(write => (write.body as { localId: string }).localId))).toEqual(new Set([localId]));
        });

        it.each([
            { stored: text, arrived: true },
            { stored: null, arrived: false },
        ])('settles an id conflict on the queue retry by the text Home stores (arrived: $arrived)', async ({ stored, arrived }) => {
            storedMessageResponse = () => stored === null ? Response.json({ error: 'not_found' }, { status: 404 }) : storedMessage(stored);
            pendingResponse = () => Response.json({ error: 'unavailable' }, { status: 503 });
            const screen = await renderNotice({ state: 'unresolved' });
            await screen.pressByTestIdAsync(`pendingMessages.retrySend:${localId}`);
            await vi.waitFor(() => expect(storedRow()).toEqual([expect.objectContaining({ localId, sendState: 'unconfirmed' })]));

            const storedReads = () => home.requests.filter(request => request.path.includes('/messages/by-local-id/')).length;
            refuse('session_input_idempotency_conflict');
            await vi.waitFor(() => expect(storedReads()).toBe(1));

            if (arrived) await vi.waitFor(() => expect(storedRow()).toEqual([]));
            else {
                const writes = pendingWrites.length;
                // Longer than the queue's next delay: nothing retries it, and nobody calls it failed.
                await new Promise(resolve => setTimeout(resolve, 3_000));
                expect(pendingWrites).toHaveLength(writes);
                expect(storedRow()).toEqual([expect.objectContaining({ localId, text, sendState: 'unconfirmed' })]);
            }
            expect(modalAlert).not.toHaveBeenCalled();
        });

        it('keeps the message and names a definite refusal, and Remove is local', async () => {
            refuse('session_input_unauthorized');
            const screen = await renderNotice({ state: 'failed', draftId: null, message: 'Machine not reachable' });

            await screen.pressByTestIdAsync(`pendingMessages.retrySend:${localId}`);
            await vi.waitFor(() => expect(modalAlert).toHaveBeenCalledWith(
                t('newSession.initialInputRejectedTitle'), t('session.pendingMessages.admissionRejected.unauthorized')));
            expect(pendingWrites).toHaveLength(1);
            expect(storedRow()).toEqual([expect.objectContaining({ localId, text, sendState: 'failed' })]);

            await hoverPendingMessageRow(screen, localId);
            await screen.pressByTestIdAsync(`pendingMessages.more:${localId}`);
            await screen.pressByTestIdAsync(`pendingMessages.remove:${localId}`);
            await vi.waitFor(() => expect(storedRow()).toEqual([]));
            expect(pendingWrites).toHaveLength(1);
        });

        it.each([
            { stored: text, arrived: true },
            { stored: null, arrived: false },
        ])('settles an id conflict by the text Home already stores (arrived: $arrived)', async ({ stored, arrived }) => {
            refuse('session_input_idempotency_conflict');
            storedMessageResponse = () => stored === null ? Response.json({ error: 'not_found' }, { status: 404 }) : storedMessage(stored);
            const screen = await renderNotice({ state: 'failed', draftId: null, message: 'Machine not reachable' });

            await screen.pressByTestIdAsync(`pendingMessages.retrySend:${localId}`);

            if (arrived) {
                await vi.waitFor(() => expect(storedRow()).toEqual([]));
                expect(modalAlert).not.toHaveBeenCalled();
            } else {
                await vi.waitFor(() => expect(modalAlert).toHaveBeenCalledWith(
                    t('newSession.initialInputNotConfirmedTitle'), t('newSession.initialInputNotConfirmed')));
                expect(storedRow()).toEqual([expect.objectContaining({ localId, text, pendingLaunch: { state: 'unresolved' } })]);
            }
            expect(pendingWrites).toHaveLength(1);
        });

        it('hides a queued message of another Account', async () => {
            const PendingMessagesTranscriptBlock = await loadPendingMessagesTranscriptBlock();
            sessionValue = createFreshSteerCapableSession();
            const queued = (accountId: string): PendingMessage => createPendingMessageFixture({ id: `queued-${accountId}`, localId: `queued-${accountId}`,
                source: 'local_outbound', deliveryStatus: 'queued', sendState: 'unconfirmed', pendingOutboxOperation: 'enqueue',
                pendingOutboxScope: { serverId: homeA, accountId }, text: `Queued by ${accountId}`,
                rawRecord: { role: 'user', content: { type: 'text', text: `Queued by ${accountId}` } } });
            const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
                sessionId: 's1', pendingMessages: [queued('account-b'), queued('account-a')], discardedMessages: [],
            }));

            expect(screen.findByTestId('pendingMessages.message:queued-account-a')).toBeTruthy();
            expect(screen.findByTestId('pendingMessages.message:queued-account-b')).toBeNull();
            expect(screen.findAllByType('MarkdownView' as never).map(node => node.props.markdown)).toEqual(['Queued by account-a']);
            expect(screen.getTextContent()).not.toContain('(2)');
        });

        it('shows another Account neither the text nor an action', async () => {
            const screen = await renderNotice({ state: 'unresolved' }, 'account-b');

            expect(screen.findAllByType('MarkdownView' as never)).toEqual([]);
            expect(screen.getTextContent()).not.toContain('(1)');
            for (const id of ['message', 'retrySend', 'remove']) expect(screen.findByTestId(`pendingMessages.${id}:${localId}`)).toBeNull();
            expect(pendingWrites).toEqual([]);
        });
    });
});
