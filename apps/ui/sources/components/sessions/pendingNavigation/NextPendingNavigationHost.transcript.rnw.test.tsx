/** @vitest-environment jsdom */
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import type { Session } from '@/sync/domains/state/storageTypes';

// Real web hosts are essential: a focus spy cannot distinguish a mounted answer from BODY.
vi.mock('react-native', () => vi.importActual<typeof import('react-native-web')>('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const native = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    const mock = createReanimatedModuleMock();
    return { ...mock, View: native.View, Text: native.Text, ScrollView: native.ScrollView,
        default: { ...mock.default, View: native.View, Text: native.Text, ScrollView: native.ScrollView } };
});
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await installRealActionExecutorModuleLoader();
await loadSyncSingletonForTests();
const { createSessionFixture, createSessionMessagesFixture, createSessionViewerFixture, standardCleanup } = await import('@/dev/testkit');
const { createPlainSessionCurrentProjectionRecordFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
const { storage } = await import('@/sync/domains/state/storage');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { AgentStateSchema } = await import('@happier-dev/session-core/state');
const { createReducer, reducer } = await import('@happier-dev/session-core/reducer');
const { normalizeRawMessage } = await import('@happier-dev/session-core/raw');
const { sortTranscriptMessagesOldestFirst } = await import('@happier-dev/session-core/messages');
const { SessionCurrentProjectionRecordV1Schema } = await import('@happier-dev/protocol/sessions/listing/response');
const { SessionActionConfirmationsV1Schema } = await import('@happier-dev/protocol/sessions/metadata/sessionActionConfirmationsV1');
const { projectSessionSharedMetadataV1 } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1');
const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { KeyboardShortcutProvider } = await import('@/keyboard/KeyboardShortcutProvider');
const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
const { useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { useSessionScreenIsFocused } = await import('@/components/sessions/shell/useSessionScreenIsFocused');
const { useSessionSurfaceActivation } = await import('@/components/sessions/shell/view/useSessionSurfaceActivation');
const { Dimensions } = await import('react-native');
const { ChatList } = await import('@/components/sessions/transcript/ChatList');
const { ComposerKeyboardProvider } = await import('@/components/sessions/keyboardAvoidance/ComposerKeyboardContext');
const { useComposerKeyboardLayout } = await import('@/components/sessions/keyboardAvoidance/useComposerKeyboardLayout');
const { TRANSCRIPT_WEB_SCROLL_EVENT_THROTTLE_MS } = await import('@/components/sessions/transcript/_constants');
const { invokeNextPendingRequest, usePendingNavigationLanding } = await import('@/activity/source/pendingNavigationRuntime');
const { NextPendingNavigationHost } = await import('./NextPendingNavigationHost');
const { PendingNavigationPill } = await import('./PendingNavigationPill');
const { PendingNavigationSettledNotice } = await import('./PendingNavigationSettledNotice');
const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
const { deletePersistedSessionViewport, upsertPersistedSessionViewport } = await import('@/sync/domains/state/sessionViewportPersistence');

const initialState = storage.getState();
const originalScrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo');
const originalScrollBy = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollBy');
let root: Root | undefined;
let container: HTMLDivElement | undefined;
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let answerRpc: Parameters<typeof installSessionActionRpcBoundary>[0] = () => { throw new Error('Unexpected Session RPC'); };
const responses = installSessionActionRpcBoundary((request, context) => answerRpc(request, context));

beforeEach(() => { storage.setState({ artifactsLoaded: true }); });

afterEach(async () => {
    await React.act(async () => root?.unmount());
    root = undefined;
    container?.remove();
    container = undefined;
    standardCleanup();
    await connection?.dispose();
    connection = undefined;
    storage.setState(initialState, true);
    await homes.reset();
    responses.length = 0;
    if (originalScrollTo) Object.defineProperty(HTMLElement.prototype, 'scrollTo', originalScrollTo);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo');
    if (originalScrollBy) Object.defineProperty(HTMLElement.prototype, 'scrollBy', originalScrollBy);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollBy');
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('Next focus through the mounted RN-web transcript', () => {
    it.each([
        { nativeTranscript: false, nextKind: 'question' },
        { nativeTranscript: true, nextKind: 'question' },
        { nativeTranscript: false, nextKind: 'permission' },
        { nativeTranscript: true, nextKind: 'permission' },
    ] as const)('hands a native question to the transcript, then focuses the next $nextKind via the pill (persisted native row: $nativeTranscript)', async ({ nativeTranscript, nextKind }) => {
        // jsdom supplies no layout; only OS/browser measurement boundaries are substituted.
        vi.stubGlobal('ResizeObserver', class {
            observe() {} unobserve() {} disconnect() {}
        });
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            const height = this.style.overflowY === 'auto' || this.style.overflow === 'auto' ? 600 : 120;
            return { x: 0, y: 0, width: 800, height, top: 0, left: 0, right: 800, bottom: height, toJSON: () => ({}) };
        });
        vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
        vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
        vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(600);
        Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: function (this: HTMLElement, options: ScrollToOptions) {
            this.scrollTop = options.top ?? this.scrollTop;
        } });
        const serverUrl = 'https://next-transcript.test';
        const accountId = 'focus-owner';
        const serverId = await homes.addHome({ name: 'Next transcript', serverUrl, accountId });
        await homes.selectHomes([serverId]);
        connection = await restoreServerAccountForTest({ serverUrl, accountId, request: createSessionReadBatchFetchBoundary(homes.request) });
        const now = Date.now();
        const input = { questions: [{ question: 'Do you prefer River or Meadow?', header: 'Choice',
            options: [{ label: 'River', description: 'River' }, { label: 'Meadow', description: 'Meadow' }], multiSelect: false }] };
        const sessions = Object.fromEntries(['first', 'second'].map((id, index) => [id, createSessionFixture({
            id, serverId, active: true, activeAt: now, updatedAt: now,
            metadata: { path: '/tmp', host: 'test', flavor: 'claude' },
            agentState: AgentStateSchema.parse({ requests: { [id]: {
                tool: 'AskUserQuestion', kind: 'user_action', arguments: input, createdAt: now - 20 + index,
            } } }),
        })]));
        if (nextKind === 'permission') sessions.second = createSessionFixture({
            ...sessions.second!,
            metadata: { path: '/tmp', host: 'test', flavor: 'codex' },
            agentState: AgentStateSchema.parse({ requests: { second: {
                tool: 'Bash', kind: 'permission', arguments: { command: 'cat /tmp/note.txt' }, createdAt: now - 19,
            } } }),
        });
        sessions.origin = createSessionFixture({ id: 'origin', serverId, active: true,
            metadata: { path: '/tmp', host: 'test', flavor: 'claude' }, agentState: AgentStateSchema.parse({ requests: {} }) });
        sessions.inactive = createSessionFixture({ id: 'inactive', serverId, active: false, activeAt: now - 1_000,
            metadata: { path: '/tmp', host: 'test', flavor: 'claude' },
            agentState: AgentStateSchema.parse({ requests: { inactive: { tool: 'AskUserQuestion', kind: 'user_action',
                source: 'claude_unified_terminal_dialog_choice', arguments: input, createdAt: now - 1_000 } } }) });
        const actionConfirmationsV1 = SessionActionConfirmationsV1Schema.parse({ v: 1, completedRequests: {}, requests: {
            shared: { tool: 'Happier Action confirmation', kind: 'user_action', source: 'happier_action', turnId: 'turn-shared', createdAt: now - 10,
                arguments: { actionId: 'session.title.set', sessionId: 'shared', turnId: 'turn-shared', preview: { summary: 'Name the session' } },
                responseTarget: { kind: 'happier_action_confirmation_v1', requestId: 'shared', actionId: 'session.title.set',
                    inputDigestV1: `sha256:${'0'.repeat(64)}`, runtimeAccountId: accountId, sessionId: 'shared', turnId: 'turn-shared' } },
        } });
        sessions.shared = createSessionFixture({ id: 'shared', serverId, active: false, metadataLayoutVersion: 1,
            ownerMetadataView: { path: '/tmp', host: 'test', flavor: 'claude' },
            // The real layout-1 reader bridges strict shared metadata to the legacy Session metadata type.
            metadata: projectSessionSharedMetadataV1({ metadata: { path: '/tmp', host: 'test', flavor: 'claude', actionConfirmationsV1 } }) as unknown as Session['metadata'],
            agentState: AgentStateSchema.parse({ requests: {} }) });
        const sharedWire = createPlainSessionCurrentProjectionRecordFixture({ metadata: {
            path: '/tmp', host: 'test', flavor: 'claude', actionConfirmationsV1,
        } });
        // Project both the live sequence-less placeholder and the persisted native
        // transcript through the real normalizer/reducer, never a hand-built ToolCall.
        const transcript = Object.fromEntries(Object.values(sessions).map(session => {
            const reducerState = createReducer();
            const request = session.agentState?.requests?.[session.id];
            const raw = nativeTranscript ? [
                normalizeRawMessage(`${session.id}-prompt`, null, now - 30, {
                    role: 'user', content: { type: 'text', text: 'Ask whether I prefer River or Meadow.' },
                }, { seq: 1 }),
                normalizeRawMessage(`${session.id}-native`, null, now - 20, {
                    role: 'agent', content: session.id === 'second' && nextKind === 'permission'
                        ? { type: 'codex', data: { type: 'tool-call', callId: session.id,
                            name: request!.tool, input: request!.arguments } }
                        : { type: 'output', data: { type: 'assistant', uuid: `${session.id}-native`,
                        message: { role: 'assistant', content: [{ type: 'tool_use', id: session.id,
                            name: request?.tool ?? 'AskUserQuestion', input: request?.arguments ?? input }] },
                    } },
                }, { seq: 2 }),
            ] : [];
            const { messages } = reducer(reducerState, raw.filter(message => message !== null), session.agentState);
            return [session.id, createSessionMessagesFixture({ isLoaded: true, reducerState,
                messageIdsOldestFirst: messages.map(message => message.id),
                messagesById: Object.fromEntries(messages.map(message => [message.id, message])),
            })];
        }));
        let firstAnswered = false;
        let sharedAvailable = false;
        function publish() {
            // Later work arrives after the first answer. Its approval group otherwise precedes
            // the first question under the shared Inbox reading order.
            const visibleSessions = Object.values(sessions).filter(session => session.id === 'shared' || session.id === 'inactive'
                ? sharedAvailable : firstAnswered || session.id !== 'second');
            const wires = visibleSessions.map(session => {
                const shared = session.id === 'shared';
                const waiting = shared ? 1 : Object.keys(session.agentState?.requests ?? {}).length;
                const permission = shared || (session.id === 'second' && nextKind === 'permission');
                session.pendingPermissionRequestCount = permission ? waiting : 0;
                session.pendingUserActionRequestCount = permission ? 0 : waiting;
                session.pendingRequestObservedAt = now;
                session.viewer = createSessionViewerFixture({ relevance: { relevant: true, reasons: ['owned_by_me'] },
                    ...(waiting ? { attention: { needsAttention: true, reasons: [permission ? 'permission_required' : 'user_action_required'],
                        primary: permission ? 'permission_required' : 'user_action_required', presentation: 'full' } } : {}),
                });
                return SessionCurrentProjectionRecordV1Schema.parse({ ...session, metadataLayoutVersion: session.metadataLayoutVersion ?? 0,
                    ...(shared ? { ownerMetadata: sharedWire.ownerMetadata } : {}),
                    metadata: JSON.stringify(session.metadata), agentState: JSON.stringify(session.agentState),
                    dataEncryptionKey: null, share: null,
                    effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }], capabilities: session.access!.capabilities },
                    responsibleAccountId: null, responsibleAccount: null,
                });
            });
            for (const wire of wires) homes.answer(serverId, `/v2/sessions/${wire.id}`, { body: { session: wire } });
            homes.answer(serverId, '/v2/sessions/active', { body: { sessions: wires, hasNext: false, nextCursor: null } });
            storage.setState({ isDataReady: true, profileScope: { serverId, accountId },
                sessions: Object.fromEntries(visibleSessions.map(session => [session.id, session])),
                sessionMessages: transcript,
                // This host mounts the transcript alone, so its permissions are answered there; with a composer the tray answers them.
                settings: { ...initialState.settings, transcriptGroupingMode: 'turns', transcriptGroupToolCalls: true,
                    permissionPromptSurface: 'transcript' },
                sessionListRowsByServerId: { [serverId]: Object.fromEntries(visibleSessions
                    .map(session => [session.id, buildSessionListRenderableFromSession(session)])) },
                ordinarySessionListMembershipByServerId: { [serverId]: visibleSessions.map(session => session.id) },
            });
        }
        publish();
        answerRpc = request => {
            if (!request.method.endsWith('session.user_action.answer')) throw new Error(`Unexpected Session RPC: ${request.method}`);
            sessions.first = { ...sessions.first!, agentState: AgentStateSchema.parse({ requests: {} }) };
            firstAnswered = true;
            publish();
            return { ok: true };
        };
        let currentId = 'origin';
        let loaded = false;
        let bindingReady = false;
        let landing: ReturnType<typeof usePendingNavigationLanding> = null;
        const routes: string[] = [];
        function Destination() {
            bindingReady = useServerCredentialAccountScopeBindings([serverId]).get(serverId)?.isCurrent() === true;
            landing = usePendingNavigationLanding({ serverId, sessionId: currentId });
            return <><PendingNavigationPill address={{ serverId, sessionId: currentId }} presentation="composer" />
                {loaded ? <ChatList session={sessions[currentId]!} sessionSurfaceKey={`next:${currentId}`} /> : null}</>;
        }
        // The registration belongs to the app shell, outside the keyed Session
        // viewer scope that is replaced when a different destination opens.
        const tree = () => <InjectedAuthProvider credentials={connection!.credentials}><DestinationInstanceHost tabId="app-shell"
            ref={{ kind: 'newSession', params: {} }} pathname="/new" focused visible
            navigation={{ push: href => { routes.push(String(href)); }, replace: () => {}, back: () => {} }}>
            <AppPaneProvider><KeyboardShortcutProvider handlers={{}}><NextPendingNavigationHost />
                <DestinationInstanceHost tabId="next-transcript"
                    ref={{ kind: 'session', params: { id: currentId, serverId } }} pathname={`/session/${currentId}`} focused visible
                    navigation={{ push: href => { routes.push(String(href)); }, replace: () => {}, back: () => {} }}>
                    <AppSessionTranscriptSourceProvider sessionId={currentId} serverId={serverId}><Destination /></AppSessionTranscriptSourceProvider>
                </DestinationInstanceHost>
            </KeyboardShortcutProvider></AppPaneProvider>
        </DestinationInstanceHost></InjectedAuthProvider>;
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        await React.act(async () => root!.render(tree()));
        await waitForHomeGovernance(() => expect(bindingReady).toBe(true));
        // Account restoration publishes settings asynchronously; enable the real
        // shortcut only after that boundary has settled.
        await React.act(async () => storage.setState({ settings: { ...storage.getState().settings } }));
        const chord = new KeyboardEvent('keydown', { key: 'J', code: 'KeyJ', altKey: true, shiftKey: true, bubbles: true, cancelable: true });
        await React.act(async () => {
            window.dispatchEvent(chord);
        });
        await vi.waitFor(() => expect(routes.at(-1)).toBe(`/session/first?serverId=${encodeURIComponent(serverId)}`));
        expect(chord.defaultPrevented).toBe(true);
        currentId = 'first';
        await React.act(async () => root!.render(tree()));
        expect(landing).toMatchObject({ requestId: 'first', focusTarget: 'prompt' });
        loaded = true;
        await React.act(async () => root!.render(tree()));
        await vi.waitFor(() => {
            const answer = container!.querySelector('[data-testid="ask-user-question.option:0:0"]');
            expect(answer).not.toBeNull();
            expect(document.activeElement).toBe(answer);
        });
        expect(landing).toMatchObject({ requestId: 'first', focusTarget: 'transcript' });
        expect(responses).toHaveLength(0);
        await React.act(async () => container!.querySelector<HTMLElement>('[data-testid="ask-user-question.option:0:0"]')!.click());
        await React.act(async () => container!.querySelector<HTMLElement>('[data-testid="ask-user-question.submit"]')!.click());
        await vi.waitFor(() => expect(container!.querySelector('[data-testid="pending-navigation-composer"]')).not.toBeNull());
        expect(responses).toHaveLength(1);
        await React.act(async () => {
            const go = container!.querySelector<HTMLElement>('[data-testid="pending-navigation-composer"]')!;
            go.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
            go.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
            go.focus();
            expect(document.activeElement).toBe(go);
            go.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
            go.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
            go.click();
        });
        await vi.waitFor(() => expect(routes.at(-1)).toBe(`/session/second?serverId=${encodeURIComponent(serverId)}`));
        currentId = 'second';
        await React.act(async () => root!.render(tree()));
        const nextAnswerTestId = nextKind === 'permission' ? 'permission-footer.allow' : 'ask-user-question.option:0:0';
        await vi.waitFor(() => {
            const answer = container!.querySelector(`[data-testid="${nextAnswerTestId}"]`);
            expect(answer).not.toBeNull();
            expect(document.activeElement).toBe(answer);
        });
        expect(landing).toMatchObject({ requestId: 'second', focusTarget: 'transcript' });
        if (!nativeTranscript && nextKind === 'permission') {
            // The pending placeholder lands first; the native transcript then supplies
            // its persisted ordering coordinates without issuing another Next intent.
            const previous = transcript.second!;
            const raw = normalizeRawMessage('second-native', null, now - 20, {
                role: 'agent', content: { type: 'codex', data: {
                    type: 'tool-call', callId: 'second', name: 'Bash', input: { command: 'cat /tmp/note.txt' },
                } },
            }, { seq: 2 });
            if (!raw || !previous.reducerState) throw new Error('Missing native transcript fixture');
            const hydrated = reducer(previous.reducerState, [raw], sessions.second!.agentState);
            const messagesById = { ...previous.messagesById,
                ...Object.fromEntries(hydrated.messages.map(message => [message.id, message])) };
            transcript.second = createSessionMessagesFixture({ ...previous,
                messageIdsOldestFirst: Object.keys(messagesById), messagesById,
                messagesVersion: previous.messagesVersion + 1,
            });
            await React.act(async () => publish());
            await vi.waitFor(() => {
                const answer = container!.querySelector('[data-testid="permission-footer.allow"]');
                expect(answer).not.toBeNull();
                expect(document.activeElement).toBe(answer);
            });
        }
        expect(responses).toHaveLength(1);
        await React.act(async () => { sharedAvailable = true; publish(); });
        let next!: ReturnType<typeof invokeNextPendingRequest>;
        await React.act(async () => { next = invokeNextPendingRequest({ excluding: { serverId, sessionId: 'second' } }); });
        await React.act(async () => expect(await next).toEqual({ status: 'opened' }));
        expect(routes.at(-1)).toBe(`/session/shared?serverId=${encodeURIComponent(serverId)}`);
    });
});

describe('waiting plans through the mounted RN-web viewport', () => {
    const planText = 'Put the waterfront first';
    const requestId = 'waiting-plan';
    const planFootHeight = 52;

    async function openPlanJourney({ savedViewport = false, tallPlan = false, presentation = 'phone' }: {
        savedViewport?: boolean; tallPlan?: boolean; presentation?: 'header' | 'phone';
    } = {}) {
        const resizeObservers = new Map<ResizeObserverCallback, Set<Element>>();
        vi.stubGlobal('ResizeObserver', class {
            private readonly elements = new Set<Element>();
            constructor(private readonly callback: ResizeObserverCallback) {}
            observe(element: Element) {
                resizeObservers.set(this.callback, this.elements);
                this.elements.add(element);
            }
            unobserve(element: Element) { this.elements.delete(element); }
            disconnect() { resizeObservers.delete(this.callback); }
        });
        const intersectionObservers = new Set<() => void>();
        vi.stubGlobal('IntersectionObserver', class {
            private readonly report: () => void;
            constructor(callback: IntersectionObserverCallback) {
                this.report = () => callback([], this as unknown as IntersectionObserver);
            }
            observe() { intersectionObservers.add(this.report); }
            unobserve() {}
            disconnect() { intersectionObservers.delete(this.report); }
        });
        if (presentation === 'header') {
            vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1200, height: 900, fontScale: 1, scale: 1 });
        }
        const isScroller = (node: HTMLElement) => node.style.overflowY === 'auto' || node.style.overflow === 'auto';
        const planRow = () => [...container!.querySelectorAll<HTMLElement>('[data-testid^="transcript-item-"]')]
            .find(row => row.textContent?.includes(planText));
        const viewport = () => {
            const row = planRow();
            const ports = [...container!.querySelectorAll<HTMLElement>('div')].filter(isScroller);
            return ports.find(node => row && node.contains(row)) ?? ports[0];
        };
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            const row = this.closest<HTMLElement>('[data-testid^="transcript-item-"]')
                ?? this.querySelector<HTMLElement>('[data-testid^="transcript-item-"]');
            const port = viewport();
            const inPlanRow = row !== null && row === planRow();
            const planTop = tallPlan ? 850 : 980;
            const top = !isScroller(this) && row && port ? (inPlanRow ? planTop : 0) - port.scrollTop : 0;
            if (inPlanRow && getComputedStyle(this).position === 'sticky') {
                const rowBottom = top + (tallPlan ? 350 : 120);
                return new DOMRect(0, Math.max(top, Math.min(rowBottom, 300) - planFootHeight), 800, planFootHeight);
            }
            const height = isScroller(this) ? 300 : inPlanRow ? (tallPlan ? 350 : 120) : row ? planTop : 0;
            return new DOMRect(0, top, 800, height);
        });
        vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
            return this.getBoundingClientRect().height;
        });
        vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(800);
        vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300);
        vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
        vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1200);
        const scrollOffsets = new WeakMap<Element, number>();
        const lastScrollEventAt = new WeakMap<Element, number>();
        vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(function (this: Element) {
            return scrollOffsets.get(this) ?? 0;
        });
        vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (this: Element, top: number) {
            const offset = Math.max(0, Math.min(top, 900));
            if (offset === this.scrollTop) return;
            scrollOffsets.set(this, offset);
            queueMicrotask(() => {
                if (!this.isConnected) return;
                lastScrollEventAt.set(this, Date.now());
                this.dispatchEvent(new Event('scroll'));
            });
        });
        Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: function (this: HTMLElement, options: ScrollToOptions) {
            this.scrollTop = options.top ?? this.scrollTop;
        } });
        Object.defineProperty(HTMLElement.prototype, 'scrollBy', { configurable: true, value: function (this: HTMLElement, options: ScrollToOptions) {
            this.scrollTop += options.top ?? 0;
        } });

        const serverUrl = 'https://waiting-plan-transcript.test';
        const accountId = 'plan-owner';
        const serverId = await homes.addHome({ name: 'Waiting plan transcript', serverUrl, accountId });
        await homes.selectHomes([serverId]);
        connection = await restoreServerAccountForTest({ serverUrl, accountId, request: createSessionReadBatchFetchBoundary(homes.request) });
        const now = Date.now();
        const scope = getActiveServerAccountScope();
        const plan = { tool: 'ExitPlanMode', kind: 'permission', arguments: { plan: planText }, createdAt: now - 10,
            nativeChoices: { requirementId: requestId, source: 'native-test', choices: [
                { id: 'approve', label: 'Approve', decision: 'approved', scope: 'once', response: { approved: true } },
                { id: 'deny', label: 'Keep planning', decision: 'denied', scope: 'once', response: { approved: false } },
            ] } };
        const sessions = Object.fromEntries(['plan', 'other'].map(id => [id, createSessionFixture({
            id, serverId, active: true, activeAt: now, updatedAt: now,
            metadata: { path: '/tmp', host: 'test', flavor: 'claude' },
            agentState: AgentStateSchema.parse({ requests: id === 'plan' ? { [requestId]: plan }
                : { other: { tool: 'Bash', kind: 'permission', arguments: { command: 'ls' }, createdAt: now - 100 } } }),
        })]));
        const raw = [
            normalizeRawMessage('earlier-message', null, now - 30, {
                role: 'user', content: { type: 'text', text: 'Start with the plan.' },
            }, { seq: 1 }),
            normalizeRawMessage('plan-call', null, now - 10, {
                role: 'agent', content: { type: 'output', data: { type: 'assistant', uuid: 'plan-call',
                    message: { role: 'assistant', content: [{ type: 'tool_use', id: requestId, name: plan.tool, input: plan.arguments }] },
                } },
            }, { seq: 2 }),
        ].filter(message => message !== null);
        const reducerState = createReducer();
        const { messages } = reducer(reducerState, raw, sessions.plan!.agentState);
        const messageIdsOldestFirst = sortTranscriptMessagesOldestFirst(messages).map(message => message.id);
        const transcript = createSessionMessagesFixture({ isLoaded: true, reducerState, messageIdsOldestFirst,
            messagesById: Object.fromEntries(messages.map(message => [message.id, message])),
        });
        if (savedViewport) upsertPersistedSessionViewport('plan', {
            isPinned: false, offsetY: 900, lastUpdatedAt: now,
            anchor: { kind: 'message', messageId: messageIdsOldestFirst[0]!, itemId: messageIdsOldestFirst[0]!,
                seq: 1, itemOffsetPx: 0, capturedAtMs: now },
        }, scope);

        function publish() {
            const available = Object.values(sessions).map(session => {
                const waiting = Object.keys(session.agentState?.requests ?? {}).length;
                session.pendingPermissionRequestCount = waiting;
                session.pendingUserActionRequestCount = 0;
                session.pendingRequestObservedAt = now;
                session.viewer = createSessionViewerFixture({ relevance: { relevant: true, reasons: ['owned_by_me'] },
                    ...(waiting ? { attention: { needsAttention: true, reasons: ['permission_required'],
                        primary: 'permission_required', presentation: 'full' } } : {}),
                });
                const wire = SessionCurrentProjectionRecordV1Schema.parse({ ...session, metadataLayoutVersion: 0,
                    metadata: JSON.stringify(session.metadata), agentState: JSON.stringify(session.agentState),
                    dataEncryptionKey: null, share: null,
                    effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }], capabilities: session.access!.capabilities },
                    responsibleAccountId: null, responsibleAccount: null,
                });
                homes.answer(serverId, `/v2/sessions/${session.id}`, { body: { session: wire } });
                return wire;
            });
            homes.answer(serverId, '/v2/sessions/active', { body: { sessions: available, hasNext: false, nextCursor: null } });
            storage.setState({ isDataReady: true, profileScope: { serverId, accountId }, sessions: { ...sessions },
                settings: { ...initialState.settings, transcriptGroupingMode: 'linear', permissionPromptSurface: 'composer' },
                sessionListRowsByServerId: { [serverId]: Object.fromEntries(Object.values(sessions)
                    .map(session => [session.id, buildSessionListRenderableFromSession(session)])) },
                ordinarySessionListMembershipByServerId: { [serverId]: Object.keys(sessions) },
            });
        }
        publish();
        storage.setState({ sessionMessages: { plan: transcript, other: createSessionMessagesFixture({ isLoaded: true }) } });
        let currentId = 'plan';
        let bindingReady = false;
        let pendingJump = true;
        let focused = true;
        const routes: string[] = [];
        function Destination() {
            const keyboardLayout = useComposerKeyboardLayout({ safeAreaBottom: 0 });
            bindingReady = useServerCredentialAccountScopeBindings([serverId]).get(serverId)?.isCurrent() === true;
            const screenFocused = useSessionScreenIsFocused();
            useSessionSurfaceActivation({ sessionId: currentId, serverId, surfaceVisible: screenFocused, surfaceFocused: screenFocused, routeAnchor: screenFocused });
            const address = { serverId, sessionId: currentId };
            pendingJump = usePendingNavigationLanding(address)?.focusTarget === 'prompt';
            return <>
                <PendingNavigationPill address={address} presentation={presentation} />
                <ComposerKeyboardProvider layout={keyboardLayout}>
                    <ChatList session={sessions[currentId]!} sessionSurfaceKey={`plan:${currentId}`} />
                </ComposerKeyboardProvider>
                <PendingNavigationSettledNotice address={address} />
            </>;
        }
        const navigation = { push: (href: unknown) => { routes.push(String(href)); }, replace: () => {}, back: () => {} };
        const render = async (id: string) => {
            currentId = id;
            await React.act(async () => root!.render(<InjectedAuthProvider credentials={connection!.credentials}>
                <DestinationInstanceHost tabId="app-shell" ref={{ kind: 'newSession', params: {} }} pathname="/new" focused visible navigation={navigation}>
                    <AppPaneProvider><KeyboardShortcutProvider handlers={{}}><NextPendingNavigationHost />
                        <DestinationInstanceHost key={currentId} tabId={`waiting-${currentId}`} ref={{ kind: 'session', params: { id: currentId, serverId } }}
                            pathname={`/session/${currentId}`} focused={focused} visible={focused} navigation={navigation}>
                            <AppSessionTranscriptSourceProvider sessionId={currentId} serverId={serverId}>
                                <Destination />
                            </AppSessionTranscriptSourceProvider>
                        </DestinationInstanceHost>
                    </KeyboardShortcutProvider></AppPaneProvider>
                </DestinationInstanceHost>
            </InjectedAuthProvider>));
            await React.act(async () => {
                for (const [callback, elements] of resizeObservers) {
                    const entries = [...elements].map(target => ({
                        target, contentRect: target.getBoundingClientRect(), borderBoxSize: [],
                        contentBoxSize: [], devicePixelContentBoxSize: [],
                    }));
                    if (entries.length > 0) callback(entries, {} as ResizeObserver);
                }
            });
        };
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        await render('plan');
        await waitForHomeGovernance(() => expect(bindingReady).toBe(true));
        await vi.waitFor(() => expect(planRow()).toBeDefined());
        const planIsInView = () => {
            const rect = planRow()?.getBoundingClientRect();
            return rect !== undefined && rect.bottom > 0 && rect.top < 300;
        };
        const scrollTo = async (top: number) => {
            // A whole user gesture is represented by one event in jsdom.
            // Send it outside RN Web's throttle window for the previous write.
            const port = viewport()!;
            await vi.waitFor(() => expect(Date.now() - (lastScrollEventAt.get(port) ?? 0))
                .toBeGreaterThanOrEqual(TRANSCRIPT_WEB_SCROLL_EVENT_THROTTLE_MS));
            await React.act(async () => {
                port.dispatchEvent(new WheelEvent('wheel', { deltaY: top - port.scrollTop, bubbles: true }));
                port.scrollTop = top;
            });
            await React.act(async () => { for (const report of intersectionObservers) report(); });
        };
        const setWaiting = async (waiting: boolean) => {
            await React.act(async () => {
                sessions.plan = { ...sessions.plan!, agentStateVersion: (sessions.plan!.agentStateVersion ?? 0) + 1,
                    agentState: AgentStateSchema.parse({ requests: waiting ? { [requestId]: plan } : {} }) };
                publish();
                storage.getState().setSocketStatus('connected');
            });
        };
        return { routes, render, planIsInView, isLanding: () => pendingJump, scrollTo, setWaiting,
            async setFocused(next: boolean) {
                focused = next;
                await render(currentId);
            },
            refreshTranscript: async () => React.act(async () => storage.setState(state => ({
                sessionMessages: { ...state.sessionMessages, plan: { ...state.sessionMessages.plan!,
                    messagesVersion: (state.sessionMessages.plan!.messagesVersion ?? 0) + 1 } },
            }))),
            clearSavedViewport: () => deletePersistedSessionViewport('plan', scope),
        };
    }

    it.each(['header', 'phone', 'shortcut'] as const)('reveals an offscreen waiting plan on %s Next before leaving the Session', async entry => {
        const journey = await openPlanJourney({ presentation: entry === 'header' ? 'header' : 'phone', tallPlan: true });
        await vi.waitFor(() => {
            expect(journey.planIsInView()).toBe(true);
            expect(journey.isLanding()).toBe(false);
        });
        await journey.scrollTo(0);
        expect(journey.planIsInView()).toBe(false);
        // Browser movement arrives through the renderer's scroll frame.
        await vi.waitFor(() => expect(container!.querySelector('[data-testid="transcript-jump-to-bottom"]')).not.toBeNull());
        const press = async () => {
            if (entry === 'shortcut') {
                const chord = new KeyboardEvent('keydown', { key: 'J', code: 'KeyJ', altKey: true, shiftKey: true, bubbles: true, cancelable: true });
                await React.act(async () => { window.dispatchEvent(chord); });
            } else {
                const pill = await vi.waitFor(() => {
                    const button = container!.querySelector<HTMLElement>(`[data-testid="pending-navigation-${entry}"]`);
                    expect(button).not.toBeNull();
                    return button!;
                });
                await React.act(async () => pill.click());
            }
        };
        await press();
        await vi.waitFor(() => {
            expect(journey.routes).toEqual([]);
            expect(journey.planIsInView()).toBe(true);
            expect(journey.isLanding()).toBe(false);
        });
        await press();
        await vi.waitFor(() => expect(journey.routes.at(-1) ?? '').toContain('/session/other?'));
    });

    it('reveals a waiting plan on Back when the request arrives after cached transcript entry', async () => {
        const journey = await openPlanJourney();
        await vi.waitFor(() => expect(journey.planIsInView()).toBe(true));
        await journey.render('other');
        await journey.setWaiting(false);
        await journey.render('plan');
        await journey.scrollTo(0);
        expect(journey.planIsInView()).toBe(false);
        await journey.setWaiting(true);
        await vi.waitFor(() => expect(journey.planIsInView()).toBe(true));
    });

    it('returns to the waiting plan in a retained Session', async () => {
        const journey = await openPlanJourney();
        await vi.waitFor(() => {
            expect(journey.planIsInView()).toBe(true);
            expect(journey.isLanding()).toBe(false);
        });
        await journey.scrollTo(0);
        expect(journey.planIsInView()).toBe(false);
        await journey.setFocused(false);
        await journey.setFocused(true);
        await vi.waitFor(() => expect(journey.planIsInView()).toBe(true));
    });

    it('opens at the waiting plan from a saved older position and releases first paint', async () => {
        const journey = await openPlanJourney({ savedViewport: true });
        try {
            await vi.waitFor(() => {
                expect(journey.planIsInView()).toBe(true);
                expect(container!.querySelector('[data-testid="transcript-first-paint-placeholder"]')).toBeNull();
            });
            await journey.refreshTranscript();
            expect(journey.planIsInView()).toBe(true);
        } finally {
            journey.clearSavedViewport();
        }
    });

    it('keeps the web jump button 12 px above the answers of a waiting plan in view', async () => {
        const journey = await openPlanJourney({ tallPlan: true });
        const jump = () => container!.querySelector('[data-testid="transcript-jump-to-bottom"]');
        const jumpBottom = () => Number.parseFloat(container!.querySelector<HTMLElement>(
            '[data-testid="transcript-jump-to-bottom-keyboard-offset"]')?.style.bottom ?? '');
        await vi.waitFor(() => expect(journey.isLanding()).toBe(false));
        await journey.scrollTo(0);
        await vi.waitFor(() => expect(jump()).not.toBeNull());
        expect(jumpBottom()).toBe(12);
        await journey.scrollTo(620);
        expect(journey.planIsInView()).toBe(true);
        await vi.waitFor(() => expect(jumpBottom()).toBe(planFootHeight + 12));
        expect(jump()).not.toBeNull();
        await journey.scrollTo(0);
        await vi.waitFor(() => expect(jumpBottom()).toBe(12));
        expect(jump()).not.toBeNull();
    });

    it('ends an automatic landing quietly when another device answers', async () => {
        const journey = await openPlanJourney();
        await vi.waitFor(() => expect(journey.planIsInView()).toBe(true));
        await journey.setWaiting(false);
        expect(container!.querySelector('[data-testid="pending-navigation-settled"]')).toBeNull();
    });
});
