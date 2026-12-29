import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';

const navigation = vi.hoisted(() => ({ routes: [] as unknown[] }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push: (route) => navigation.routes.push(route) } }).module;
});
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
// test-policy-boundary: React-test-renderer has no DOM; exercise the real modal host above its Radix platform leaf.
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { getStorage } = await import('@/sync/domains/state/storage');
const [{ buildSessionMessagesPath}, { SessionCurrentProjectionRecordV1Schema}] = await Promise.all([import('@happier-dev/protocol/sessions/messages/sessionMessagesPageV1'), import('@happier-dev/protocol/sessions/listing/response')]);
const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
const { SessionViewerProjectionV1Schema } = await import('@happier-dev/protocol/sessions/personal/viewer');
const { useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { KeyboardShortcutProvider, useKeyboardCommand } = await import('@/keyboard/KeyboardShortcutProvider');
const { invokeNextPendingRequest, markSessionPendingAnswer, useSessionPendingAnswerToken, usePendingNavigationLanding } = await import('@/activity/source/pendingNavigationRuntime');
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
const { getActionSpec } = await import('@happier-dev/protocol/actions/actionSpecs');
const { NextPendingNavigationHost } = await import('./NextPendingNavigationHost');
const { usePrimaryFocusReturn } = await import('@/keyboard/focusReturn');
const { useInboxEmptyFocusRequest } = await import('@/activity/source/pendingNavigationRuntime');
const { View } = await import('react-native');
await import('@/components/inbox/actionOperations/ActionOperationDetailModal');
const initialState = getStorage().getState();
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
beforeEach(() => {
    // The real keyboard owner leaves the process only at the browser event target.
    vi.stubGlobal('window', new EventTarget());
    getStorage().setState({ artifactsLoaded: true });
});
afterEach(async () => {
    standardCleanup();
    vi.unstubAllGlobals();
    const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
    if (connection) await connection.dispose();
    else await disconnectActiveServerConnection();
    connection = undefined;
    getStorage().setState(initialState, true);
    await homes.reset();
    navigation.routes = [];
});

describe('mounted app-shell Next navigation', () => {
    it('opens the failed operation dialog from Next after an answer, whose seen row then leaves the Inbox empty', async () => {
        const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
        const { ModalProvider, useModal } = await import('@/modal/ModalProvider');
        const { actionOperationPresentationCoordinator } = await import('@/components/inbox/actionOperations/actionOperationPresentationRuntime');
        const serverId = await homes.addHome({ name: 'Failed operation Home', serverUrl: 'https://failed-next.test', accountId: 'next-owner' });
        await homes.selectHomes([serverId]);
        getStorage().setState({ isDataReady: true, profileScope: { serverId, accountId: 'next-owner' },
            sessions: {}, sessionListRowsByServerId: {}, ordinarySessionListMembershipByServerId: {} });
        actionOperationStore.mergeSnapshots({ serverId, snapshots: [{ version: 1, operationId: 'failed-create', revision: 1,
            actionId: 'session.spawn_new', state: 'failed', scope: { accountId: 'next-owner', machineId: 'machine' },
            title: 'Create session', createdAt: Date.now(), settledAt: Date.now(), cancellation: 'unsupported',
            error: { errorCode: 'agent_signed_out', error: 'Agent signed out' } }], snapshotComplete: true });
        let modals: ReturnType<typeof useModal>['state']['modals'] = [];
        function Observe() { modals = useModal().state.modals; return null; }
        try {
            await renderScreen(<ModalProvider><Observe /><KeyboardShortcutProvider handlers={{}}>
                <NextPendingNavigationHost />
            </KeyboardShortcutProvider></ModalProvider>);
            const answered = { serverId, sessionId: 'answered' };
            await act(async () => { markSessionPendingAnswer(answered, 'write'); });
            await act(async () => { await vi.dynamicImportSettled(); });
            expect(modals.some(modal => 'visible' in modal && modal.visible === true)).toBe(false);
            // Deciding something else leads back to the list; the failure keeps its row until the person opens it.
            let moved!: ReturnType<typeof invokeNextPendingRequest>;
            await act(async () => { moved = invokeNextPendingRequest({ excluding: answered, afterAnswer: true }); });
            await act(async () => { await moved; });
            await act(async () => { await vi.dynamicImportSettled(); });
            expect(modals.some(modal => 'visible' in modal && modal.visible === true)).toBe(false);
            expect(actionOperationStore.getSnapshot().seenAtByOperationKey.has(JSON.stringify([serverId, 'failed-create']))).toBe(false);
            expect(navigation.routes.at(-1)).toBe('/inbox');
            await act(async () => { void invokeNextPendingRequest({ excluding: answered }); });
            await waitForHomeGovernance(() => expect(modals.some(modal => 'visible' in modal && modal.visible === true)).toBe(true));
            await act(async () => { await vi.dynamicImportSettled(); });
            expect(modals).toMatchObject([{ type: 'custom', props: { serverId, operationId: 'failed-create' } }]);
            expect(actionOperationStore.getSnapshot().seenAtByOperationKey.has(JSON.stringify([serverId, 'failed-create']))).toBe(true);
            let next!: ReturnType<typeof invokeNextPendingRequest>;
            await act(async () => { next = invokeNextPendingRequest(); });
            await act(async () => { expect(await next).toEqual({ status: 'none' }); });
            expect(navigation.routes.at(-1)).toBe('/inbox');
            expect(modals.some(modal => 'visible' in modal && modal.visible === true)).toBe(true);
        } finally {
            actionOperationStore.reset();
            actionOperationPresentationCoordinator.reset();
        }
    });
    it('navigates a real pending request through the mounted runtime and keyboard seam, and retires on unmount', async () => {
        const serverId = await homes.addHome({ name: 'Next Home', serverUrl: 'https://next-home.test', accountId: 'next-owner' });
        await homes.selectHomes([serverId]);
        connection = await restoreServerAccountForTest({ serverUrl: 'https://next-home.test', accountId: 'next-owner',
            additionalRequestOrigins: ['https://other-next-home.test'], request: homes.request });
        const session = createSessionFixture({ id: 'needs-answer', serverId, active: true, activeAt: Date.now(), updatedAt: Date.now(),
            pendingRequestObservedAt: Date.now(),
            agentState: { requests: { question: { tool: 'AskUserQuestion', kind: 'user_action', arguments: {}, createdAt: Date.now() - 10 },
                sibling: { tool: 'AskUserQuestion', kind: 'user_action', arguments: {}, createdAt: Date.now() - 5 } } } });
        if (!session.access) throw new Error('Pending fixture requires owner access');
        const wireSession = SessionCurrentProjectionRecordV1Schema.parse({
            id: session.id, createdAt: 1, updatedAt: Date.now(), seq: 5,
            active: true, activeAt: Date.now(), encryptionMode: 'plain', dataEncryptionKey: null,
            pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 2,
            pendingRequestObservedAt: session.pendingRequestObservedAt,
            metadataLayoutVersion: 0, metadataVersion: 1, metadata: JSON.stringify({ ...session.metadata, name: 'Needs an answer' }),
            agentStateVersion: 1, agentState: JSON.stringify(session.agentState), share: null,
            effectiveAccess: { v: 1, level: session.access.level, sources: [{ kind: 'owner' }], capabilities: session.access.capabilities },
            responsibleAccountId: null, responsibleAccount: null,
            viewer: SessionViewerProjectionV1Schema.parse({
                latestFailureSeq: null,
                readState: { state: 'not_started' }, relevance: { relevant: true, reasons: ['owned_by_me'] },
                follow: { follows: false, notificationLevel: null }, notification: { level: 'important', source: 'owner' },
                attention: { needsAttention: true, reasons: ['user_action_required'], primary: 'user_action_required', presentation: 'full' },
            }),
        });
        homes.answer(serverId, '/v2/sessions/needs-answer', { body: { session: wireSession } });
        homes.answer(serverId, 'POST /v2/sessions/read-batch', { body: { results: [{ sessionId: session.id,
            detail: { status: 200, body: { session: wireSession } }, turns: { status: 404, body: { error: 'not_found' } },
        }] } });
        homes.answer(serverId, '/v2/sessions/active', { body: { sessions: [wireSession], hasNext: false, nextCursor: null } });
        session.viewer = wireSession.viewer;
        session.pendingUserActionRequestCount = 2;
        session.pendingPermissionRequestCount = 0;
        homes.answer(serverId, buildSessionMessagesPath({ sessionId: session.id, scope: 'all' }), {
            body: { messages: [], hasMore: false, nextBeforeSeq: null },
        });
        getStorage().setState({
            isDataReady: true,
            profileScope: { serverId, accountId: 'next-owner' },
            sessions: { [session.id]: session },
            sessionListRowsByServerId: { [serverId]: { [session.id]: buildSessionListRenderableFromSession(session) } },
            ordinarySessionListMembershipByServerId: { [serverId]: [session.id] },
        });
        let invokeCommand: ReturnType<typeof useKeyboardCommand> = () => false;
        let answerToken: number | null = null;
        let landing: ReturnType<typeof usePendingNavigationLanding> = null;
        let bindings: ReturnType<typeof useServerCredentialAccountScopeBindings> = new Map();
        function KeyboardProbe() {
            invokeCommand = useKeyboardCommand();
            bindings = useServerCredentialAccountScopeBindings([serverId]);
            return null;
        }
        function AnswerProbe({ address }: { address: SessionAddress | null }) {
            answerToken = useSessionPendingAnswerToken(address);
            landing = usePendingNavigationLanding({ serverId, sessionId: session.id });
            return null;
        }
        const screen = await renderScreen(<KeyboardShortcutProvider handlers={{}}>
            <NextPendingNavigationHost /><KeyboardProbe /><AnswerProbe address={null} />
        </KeyboardShortcutProvider>);
        expect(homes.requestsFor('/v2/sessions/needs-answer')).toHaveLength(0);
        await waitForHomeGovernance(() => expect(bindings.get(serverId)?.isCurrent()).toBe(true));
        const executor = createDefaultActionExecutor();
        const context = { serverId, surface: 'ui' as const, expectedAccountId: 'next-owner' };
        let result: Awaited<ReturnType<typeof executor.execute>> | undefined;
        let execution!: ReturnType<typeof executor.execute>;
        await act(async () => { execution = executor.execute('session.pending.next', {}, context); });
        await act(async () => { result = await execution; });
        expect(result, `HTTP paths: ${homes.requests.map(request => request.path).join(', ')}`)
            .toEqual({ ok: true, result: { status: 'opened' } });
        if (!result?.ok) throw new Error('Expected a successful Next Action');
        expect(getActionSpec('session.pending.next').outputSchema!.parse(result.result)).toEqual({ status: 'opened' });
        expect(navigation.routes.at(-1)).toBe(`/session/needs-answer?serverId=${encodeURIComponent(serverId)}`);
        expect(landing).toMatchObject({ address: { serverId, sessionId: session.id }, requestId: 'question',
            state: 'pending', focusTarget: 'prompt' });
        // From the Needs you pane the same selection opens the Session's row in that pane, landing on its request.
        const openedInPane: unknown[] = [];
        let paneNext!: ReturnType<typeof invokeNextPendingRequest>;
        await act(async () => { paneNext = invokeNextPendingRequest({ excluding: null, openItem: focus => { openedInPane.push(focus); } }); });
        await act(async () => { expect(await paneNext).toEqual({ status: 'opened' }); });
        expect(openedInPane).toEqual([expect.objectContaining({ kind: 'session', serverId, id: session.id })]);
        expect(navigation.routes).toHaveLength(1);
        expect(landing).toMatchObject({ address: { serverId, sessionId: session.id }, requestId: 'question', state: 'pending' });
        await act(async () => {
            expect(invokeCommand('session.pending.next')).toBe(true);
        });
        await waitForHomeGovernance(() => expect(navigation.routes).toHaveLength(2));
        const otherSession = { ...session, id: 'also-waiting', updatedAt: session.updatedAt - 100,
            pendingRequestObservedAt: session.updatedAt + 100,
            agentState: { requests: { another: { tool: 'AskUserQuestion', kind: 'user_action' as const,
                arguments: {}, createdAt: session.updatedAt + 100 } } }, pendingUserActionRequestCount: 1 };
        const otherWireSession = { ...wireSession, id: otherSession.id, agentState: JSON.stringify(otherSession.agentState),
            updatedAt: otherSession.updatedAt, pendingRequestObservedAt: otherSession.pendingRequestObservedAt, pendingUserActionRequestCount: 1 };
        homes.answer(serverId, '/v2/sessions/also-waiting', { body: { session: otherWireSession } });
        homes.answer(serverId, 'POST /v2/sessions/read-batch', { select: input => {
            const { sessionIds } = SessionReadBatchRequestV1Schema.parse(input);
            return { body: { results: [wireSession, otherWireSession].filter(record => sessionIds.includes(record.id)).map(record => ({
                sessionId: record.id, detail: { status: 200, body: { session: record } }, turns: { status: 404, body: { error: 'not_found' } },
            })) } };
        } });
        homes.answer(serverId, '/v2/sessions/active', { body: { sessions: [wireSession, otherWireSession], hasNext: false, nextCursor: null } });
        homes.answer(serverId, buildSessionMessagesPath({ sessionId: otherSession.id, scope: 'all' }), {
            body: { messages: [], hasMore: false, nextBeforeSeq: null },
        });
        await act(async () => {
            getStorage().setState(state => ({
                sessions: { ...state.sessions, [otherSession.id]: otherSession },
                sessionListRowsByServerId: { [serverId]: {
                    [session.id]: buildSessionListRenderableFromSession(session),
                    [otherSession.id]: buildSessionListRenderableFromSession(otherSession),
                } },
                ordinarySessionListMembershipByServerId: { [serverId]: [session.id, otherSession.id] },
            }));
        });
        const address = { serverId, sessionId: session.id };
        // Both replies still appear pending in the list and the detail response during the walk.
        const questionCreatedAt = session.agentState!.requests!.question!.createdAt!;
        await act(async () => { markSessionPendingAnswer(address, 'question', 'needs_you', { requestCreatedAt: questionCreatedAt }); });
        await waitForHomeGovernance(() => expect(navigation.routes).toHaveLength(3));
        expect(navigation.routes.at(-1)).toBe(`/session/needs-answer?serverId=${encodeURIComponent(serverId)}`);
        expect(landing).toMatchObject({ requestId: 'sibling' });
        const replacementCreatedAt = questionCreatedAt + 1;
        const replacementWire = { ...wireSession, agentState: JSON.stringify({ requests: {
            ...session.agentState!.requests,
            question: { ...session.agentState!.requests!.question, createdAt: replacementCreatedAt },
        } }), agentStateVersion: wireSession.agentStateVersion + 1 };
        homes.answer(serverId, 'POST /v2/sessions/read-batch', { select: input => {
            const { sessionIds } = SessionReadBatchRequestV1Schema.parse(input);
            return { body: { results: [replacementWire, otherWireSession].filter(record => sessionIds.includes(record.id)).map(record => ({
                sessionId: record.id, detail: { status: 200, body: { session: record } }, turns: { status: 404, body: { error: 'not_found' } },
            })) } };
        } });
        await act(async () => { markSessionPendingAnswer(address, 'sibling', 'needs_you'); });
        await waitForHomeGovernance(() => expect(navigation.routes).toHaveLength(4));
        expect(navigation.routes.at(-1)).toBe(`/session/needs-answer?serverId=${encodeURIComponent(serverId)}`);
        expect(landing).toMatchObject({ requestId: 'question', occurrence: { requestCreatedAt: replacementCreatedAt } });
        await act(async () => { markSessionPendingAnswer(address, 'question', 'needs_you', { requestCreatedAt: replacementCreatedAt }); });
        await waitForHomeGovernance(() => expect(navigation.routes.at(-1)).toBe(`/session/also-waiting?serverId=${encodeURIComponent(serverId)}`));

        homes.answer(serverId, 'POST /v2/sessions/read-batch', { status: 503, body: { error: 'unavailable' } });
        await act(async () => { execution = executor.execute('session.pending.next', {}, context); });
        await act(async () => {
            await expect(execution).resolves.toEqual({ ok: true,
                result: { status: 'unavailable', reason: 'details_unavailable' } });
        });
        expect(navigation.routes).toHaveLength(5);
        await expect(invokeNextPendingRequest({ expectedServerId: 'another-home' })).resolves.toEqual({ status: 'unavailable', reason: 'scope_changed' });
        const cancel = new AbortController();
        cancel.abort();
        await expect(invokeNextPendingRequest({ signal: cancel.signal })).resolves.toEqual({ status: 'unavailable', reason: 'cancelled' });
        await screen.update(<KeyboardShortcutProvider handlers={{}}><KeyboardProbe /><AnswerProbe address={null} /></KeyboardShortcutProvider>);
        // Removing the production host binding must make the public Action unavailable.
        await expect(executor.execute('session.pending.next', {}, context))
            .resolves.toEqual({ ok: true, result: { status: 'unavailable', reason: 'no_navigation_host' } });
        expect(navigation.routes).toHaveLength(5);
        let otherHome = '';
        await act(async () => {
            otherHome = await homes.addHome({ name: 'Other Home', serverUrl: 'https://other-next-home.test', accountId: 'other-owner' });
        });
        const otherAddress = { serverId: otherHome, sessionId: 'answered-in-other-home' };
        await screen.update(<KeyboardShortcutProvider handlers={{}}>
            <NextPendingNavigationHost /><KeyboardProbe /><AnswerProbe address={otherAddress} />
        </KeyboardShortcutProvider>);
        await act(async () => { markSessionPendingAnswer(otherAddress, 'other-question'); });
        const retainedAnswerToken = answerToken;
        expect(retainedAnswerToken).toEqual(expect.any(Number));
        await act(async () => { await homes.switchAccount(serverId, 'replacement-owner'); });
        expect(answerToken).toBe(retainedAnswerToken);
        await act(async () => { screen.tree.unmount(); });
        await expect(invokeNextPendingRequest()).resolves.toEqual({ status: 'unavailable', reason: 'no_navigation_host' });
    });

    it('distinguishes a mounted empty source from an unavailable client', async () => {
        const serverId = await homes.addHome({ name: 'Empty Home', serverUrl: 'https://empty-next-home.test', accountId: 'next-owner' });
        getStorage().setState({
            isDataReady: true,
            profileScope: { serverId, accountId: 'next-owner' },
            sessions: {}, sessionListRowsByServerId: {}, ordinarySessionListMembershipByServerId: {},
        });
        let focused = 0;
        function EmptyInbox() {
            const ref = usePrimaryFocusReturn(useInboxEmptyFocusRequest());
            return <View ref={ref} testID="empty-inbox" tabIndex={-1} />;
        }
        await renderScreen(<KeyboardShortcutProvider handlers={{}}><NextPendingNavigationHost /><EmptyInbox /></KeyboardShortcutProvider>, {
            createNodeMock: element => element.props.testID === 'empty-inbox' ? { focus: () => { focused++; } } : null,
        });
        focused = 0;
        let next!: ReturnType<typeof invokeNextPendingRequest>;
        await act(async () => { next = invokeNextPendingRequest(); });
        await act(async () => { await expect(next).resolves.toEqual({ status: 'none' }); });
        expect(navigation.routes).toEqual(['/inbox']);
        expect(focused).toBe(1);
        await act(async () => { next = invokeNextPendingRequest(); });
        await act(async () => { await expect(next).resolves.toEqual({ status: 'none' }); });
        expect(focused).toBe(2);
    });

    it('does not redraw when a Session update leaves the pending Homes unchanged', async () => {
        // The host reads only which Homes hold pending requests; every message on the Account redrew it.
        const serverId = await homes.addHome({ name: 'Quiet Home', serverUrl: 'https://quiet-next-home.test', accountId: 'next-owner' });
        const session = createSessionFixture({ id: 'quiet', serverId, active: true, activeAt: Date.now(), updatedAt: Date.now() });
        getStorage().setState({
            isDataReady: true,
            profileScope: { serverId, accountId: 'next-owner' },
            sessions: { [session.id]: session }, sessionListRowsByServerId: {}, ordinarySessionListMembershipByServerId: {},
        });
        let commits = 0;
        await renderScreen(<KeyboardShortcutProvider handlers={{}}>
            <React.Profiler id="next" onRender={() => { commits += 1; }}><NextPendingNavigationHost /></React.Profiler>
        </KeyboardShortcutProvider>);
        const before = commits;
        await act(async () => {
            for (let seq = 2; seq < 5; seq += 1) {
                getStorage().setState((state) => ({ sessions: { ...state.sessions, [session.id]: { ...session, seq, updatedAt: session.updatedAt + seq } } }));
            }
        });
        expect(commits - before).toBe(0);
    });

    it('stays quiet after an answer while the Inbox cannot tell what is next, and says so when the person asks for Next', async () => {
        const { readPresentationNotice, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
        retirePresentationNotice();
        const serverId = await homes.addHome({ name: 'Loading Home', serverUrl: 'https://loading-next-home.test', accountId: 'next-owner' });
        getStorage().setState({
            isDataReady: false,
            profileScope: { serverId, accountId: 'next-owner' },
            sessions: {}, sessionListRowsByServerId: {}, ordinarySessionListMembershipByServerId: {},
        });
        await renderScreen(<KeyboardShortcutProvider handlers={{}}><NextPendingNavigationHost /></KeyboardShortcutProvider>);
        const notices: unknown[] = [];
        await act(async () => { markSessionPendingAnswer({ serverId, sessionId: 'answered' }, 'question', 'needs_you'); });
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
        notices.push(readPresentationNotice());
        await act(async () => { await expect(invokeNextPendingRequest()).resolves.toMatchObject({ status: 'unavailable' }); });
        notices.push(readPresentationNotice());
        expect(notices).toEqual([null, expect.objectContaining({ severity: 'warning' })]);
        expect(navigation.routes).toEqual([]);
        retirePresentationNotice();
    });

    it('waits past the focused row for a later approval while Inbox is still loading', async () => {
        const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
        const { InboxModelProvider, useInboxModel } = await import('@/hooks/inbox/useInboxModel');
        const { setFocusedSessionId, clearFocusedSessionId } = await import('@/sync/domains/session/sessionSurfaceVisibility');
        const { ApprovalRequestV2Schema } = await import('@happier-dev/protocol/approvals/approvalRequestV1');
        const { buildApprovalRequestArtifactHeaderV1 } = await import('@happier-dev/protocol/approvals/approvalArtifactHeaderV1');
        const serverUrl = 'https://partial-next-home.test';
        const serverId = await homes.addHome({ name: 'Partial Inbox Home', serverUrl, accountId: 'next-owner' });
        await homes.selectHomes([serverId]);
        connection = await restoreServerAccountForTest({ serverUrl, accountId: 'next-owner', request: homes.request });
        const held = createDeferred<void>();
        homes.answer(serverId, 'GET /v1/artifacts', { select: async (_body, request) => {
            await held.promise;
            const url = new URL(request.url);
            const response = await homes.artifacts(serverId).handle(`${url.pathname}${url.search}`, { method: 'GET' });
            if (!response) throw new Error('Expected the Home artifact inventory');
            return { body: await response.json() };
        } });
        const now = Date.now();
        const focused = createSessionFixture({ id: 'focused', serverId, active: true, activeAt: now, updatedAt: now,
            pendingRequestObservedAt: now, pendingUserActionRequestCount: 1,
            agentState: { requests: { question: { tool: 'AskUserQuestion', kind: 'user_action', arguments: {}, createdAt: now - 1 } } },
        });
        focused.viewer = SessionViewerProjectionV1Schema.parse({
            latestFailureSeq: null, readState: { state: 'not_started' }, relevance: { relevant: true, reasons: ['owned_by_me'] },
            follow: { follows: false, notificationLevel: null }, notification: { level: 'important', source: 'owner' },
            attention: { needsAttention: true, reasons: ['user_action_required'], primary: 'user_action_required', presentation: 'full' },
        });
        getStorage().setState({
            isDataReady: true, profileScope: { serverId, accountId: 'next-owner' },
            sessions: { [focused.id]: focused },
            sessionListRowsByServerId: { [serverId]: { [focused.id]: buildSessionListRenderableFromSession(focused) } },
            ordinarySessionListMembershipByServerId: { [serverId]: [focused.id] },
            artifactsLoaded: false, artifactInboxLoaded: false, artifactInventoryKindsLoaded: [],
        });
        let model: ReturnType<typeof useInboxModel> | undefined;
        function Probe() { model = useInboxModel(); return null; }
        const screen = await renderScreen(<KeyboardShortcutProvider handlers={{}}>
            <InboxModelProvider hydratePendingRequests={false}><NextPendingNavigationHost /><Probe /></InboxModelProvider>
        </KeyboardShortcutProvider>);
        const approvalId = 'later-approval';
        const approval = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: now, updatedAtMs: now,
            createdBy: { surface: 'cli' }, actionId: 'account.name.set', actionArgs: { name: 'Captain' }, summary: 'Change name',
            executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli', caller: { kind: 'host' },
                serverId, actionId: 'account.name.set', requestId: approvalId },
        });
        const opened: unknown[] = [];
        let result: Awaited<ReturnType<typeof invokeNextPendingRequest>> | undefined;
        setFocusedSessionId(focused.id, serverId);
        try {
            await waitForHomeGovernance(() => {
                expect(model?.isLoading).toBe(true);
                expect(model?.items.filter(item => item.view === 'needs_you').map(item => item.focus))
                    .toEqual([expect.objectContaining({ kind: 'session', id: focused.id, serverId })]);
            });
            await act(async () => { void invokeNextPendingRequest({ openItem: item => opened.push(item) }).then(next => { result = next; }); });
            await act(async () => getStorage().getState().applyArtifacts([{
                id: approvalId, sourceServerId: serverId, title: approval.summary,
                header: buildApprovalRequestArtifactHeaderV1(approval), body: JSON.stringify(approval),
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: now, updatedAt: now, isDecrypted: true,
            }]));
            await waitForHomeGovernance(() => expect(result).toEqual({ status: 'opened' }));
            expect(opened).toEqual([expect.objectContaining({ kind: 'approval', id: approvalId, serverId })]);
            expect(model?.isLoading).toBe(true);
        } finally {
            clearFocusedSessionId(focused.id, serverId);
            await screen.unmount();
            held.resolve();
        }
    });

    it('says once, quietly, that nothing waits when the key finds no request (lab fnext ST), and stays silent for Actions', async () => {
        const { readPresentationNotice, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
        const { t } = await import('@/text');
        retirePresentationNotice();
        const serverId = await homes.addHome({ name: 'Quiet Home', serverUrl: 'https://quiet-next-home.test', accountId: 'next-owner' });
        getStorage().setState({
            isDataReady: true,
            profileScope: { serverId, accountId: 'next-owner' },
            sessions: {}, sessionListRowsByServerId: {}, ordinarySessionListMembershipByServerId: {},
        });
        let invokeCommand: ReturnType<typeof useKeyboardCommand> = () => false;
        function KeyboardProbe() {
            invokeCommand = useKeyboardCommand();
            return null;
        }
        await renderScreen(<KeyboardShortcutProvider handlers={{}}><NextPendingNavigationHost /><KeyboardProbe /></KeyboardShortcutProvider>);
        // An Agent or MCP caller gets the typed `none`; the person's screen is not interrupted.
        let next!: ReturnType<typeof invokeNextPendingRequest>;
        await act(async () => { next = invokeNextPendingRequest(); });
        await act(async () => { await expect(next).resolves.toEqual({ status: 'none' }); });
        expect(readPresentationNotice()).toBeNull();
        await act(async () => {
            expect(invokeCommand('session.pending.next')).toBe(true);
        });
        await waitForHomeGovernance(() => expect(readPresentationNotice()).toEqual(expect.objectContaining({
                severity: 'info',
                message: t('pendingNavigation.nothingWaiting'),
        })));
        expect(navigation.routes).toEqual(['/inbox', '/inbox']);
        retirePresentationNotice();
    });
});
