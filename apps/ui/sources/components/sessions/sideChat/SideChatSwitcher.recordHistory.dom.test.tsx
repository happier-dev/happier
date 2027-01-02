/** @vitest-environment jsdom */
import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import {
    deriveSessionRecordAssociationKeyV1,
    SESSION_RECORD_HISTORY_PATH_V1,
    SessionRecordHistoryRequestV1Schema,
} from '@happier-dev/protocol/sessions/listing/recordHistory';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';

import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createPlainSessionWithDisplayRecordFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { isSessionListRowVisible } from '@/sync/domains/session/sessionSurfaceVisibility';
import { storage } from '@/sync/domains/state/storage';
import { getHomeAccountChangeDemandedServerIds, publishSessionRecordHistorySocketUpdate } from '@/sync/runtime/orchestration/homeAccountChange';
import { t } from '@/text';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type { CurrentUiContextRecordRef } from '@/components/appShell/currentUiContext/currentUiContextModel';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { openSideChatFromUi } from './openSideChatFromUi';
import { registerSideChatActionOwner } from './sideChatActionOwner';
import { createSideChatPresentation } from './sideChatPresentation';
import { SideChatSwitcher } from './SideChatSwitcher';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => {
    const { View, ScrollView, Text } = await import('react-native');
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
});
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
vi.mock('@/utils/web/reactDomCjs', async () => {
    const dom = await import('react-dom');
    return { requireReactDOM: () => dom };
});
vi.mock('react-native-keyboard-controller', () => ({
    KeyboardAvoidingView: (props: React.PropsWithChildren<Record<string, unknown>>) => React.createElement('div', props),
}));

it('loads only visible record history, retires an old page and applies exact row pushes without refetching', async () => {
    const accountId = 'side-chat-record-account';
    const firstRecord = { kind: 'workflow', id: 'first-record' };
    const nextRecord = { kind: 'workflow', id: 'next-record' };
    const first = { sessionId: 'session-first-record', createdAt: 123 };
    const next = { sessionId: 'session-next-record', createdAt: 321 };
    const later = { sessionId: 'session-later-record', createdAt: 300 };
    const laterTitle = 'Release checklist decisions';
    const titles = new Map([
        [first.sessionId, 'Initial planning'], [next.sessionId, 'Current planning'],
        [later.sessionId, laterTitle], ['pushed-session', 'Recently linked'],
    ]);
    const sessions = createSessionReadBatchHttpBoundary(request => {
        if (request.home !== 'record' || request.method !== 'GET') return undefined;
        if (request.path === '/v2/sessions') return Response.json({
            sessions: [createPlainSessionWithDisplayRecordFixture({
                id: 'unrelated-session', metadata: { path: '/release', host: 'runner', name: 'Unrelated planning' },
            })],
            hasNext: false, nextCursor: null,
        });
        if (!request.path.startsWith('/v2/sessions/')) return undefined;
        const id = request.path.slice('/v2/sessions/'.length);
        const name = titles.get(id);
        return name ? Response.json({ session: createPlainSessionWithDisplayRecordFixture({
            id, metadata: { path: '/release', host: 'runner', name },
        }) }) : undefined;
    });
    const firstPageKey = deriveSessionRecordAssociationKeyV1({ accountId, record: firstRecord });
    const nextPageKey = deriveSessionRecordAssociationKeyV1({ accountId, record: nextRecord });
    let finishOldPage: ((response: Response) => void) | undefined;
    let socketCount = 0;
    let rpcCount = 0;
    const sockets = installDisconnectedServerSocketBoundary(socket => {
        socketCount++;
        socket.onAnyOutgoing(event => {
            if (event === SOCKET_RPC_EVENTS.CALL) rpcCount++;
        });
    });
    const { serveAccountHomes } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const homes = await serveAccountHomes({
        homes: [
            { key: 'record', serverUrl: 'https://side-chat-record-history.test', accountId, currentAccount: true },
            { key: 'focused', serverUrl: 'https://side-chat-focused.test', accountId: 'side-chat-focused-account' },
        ],
        route(request) {
            if (request.path !== SESSION_RECORD_HISTORY_PATH_V1) return sessions.handle(request);
            const input = SessionRecordHistoryRequestV1Schema.parse(request.body);
            if (input.associationKey === nextPageKey) return Response.json(input.cursor
                ? { sessions: [later], nextCursor: null }
                : { sessions: [next], nextCursor: next });
            if (input.associationKey !== firstPageKey) return Response.json({ sessions: [], nextCursor: null });
            if (input.cursor) return new Promise<Response>(resolve => { finishOldPage = resolve; });
            return Response.json({ sessions: [first], nextCursor: first });
        },
    });
    const home = homes.homes.record!.id;
    const { warmUiActionAutomationIndexV1 } = await import('@/sync/ops/actions/actionAutomations');
    await warmUiActionAutomationIndexV1({ serverId: homes.homes.focused!.id, accountId: 'side-chat-focused-account' });
    const previousRows = storage.getState().sessionListRowsByServerId;
    const initialDemand = getHomeAccountChangeDemandedServerIds();
    const initialSocketCount = socketCount;
    const initialRpcCount = rpcCount;
    const recordScope = { serverId: home, accountId };
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const presentation = createSideChatPresentation(home, true, { recents: [], rects: {}, placement: 'docked' });
    const releaseActionOwner = registerSideChatActionOwner({
        lifetime: { scope: recordScope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
        presentation,
        isWindowPresented: () => true,
        open: (target, record, isCurrent) => presentation.openExisting(target, record, {
            isCurrent: isCurrent ?? (() => true),
            // The indexed Session is available and the Home accepts its private route claim.
            resolve: async () => null,
            claim: async () => ({ status: 'applied' }),
        }),
        close: presentation.close,
    });
    const execute = createFrontDoorActionExecute();
    const open = vi.fn((target: SessionAddress, record?: CurrentUiContextRecordRef) =>
        openSideChatFromUi(execute, target, { expectedAccountId: accountId }, record));
    const close = vi.fn();
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 100, y: 120, width: 200, height: 40, top: 120, left: 100, right: 300, bottom: 160, toJSON: () => ({}),
    });
    function Harness({ record, visible = true }: Readonly<{ record?: typeof firstRecord; visible?: boolean }>) {
        const anchorRef = React.useRef<HTMLButtonElement>(null);
        return <>
            <button ref={anchorRef}>Switcher</button>
            {visible ? <SideChatSwitcher anchorRef={anchorRef} active={[]} recents={[]} serverId={home} open={open} onClose={close}
                recordScope={recordScope} recordRef={record} /> : null}
        </>;
    }
    const testNode = (id: string) => document.querySelector<HTMLElement>('[data-testid="' + id + '"]');
    const historyRow = (id: string) => testNode('side-chat-switcher-record-' + id);
    const historyRequests = () => homes.httpRequests.filter(request => request.path === SESSION_RECORD_HISTORY_PATH_V1);
    try {
        expect(initialDemand).not.toContain(home);
        await act(async () => root.render(<Harness record={firstRecord} visible={false} />));
        expect(historyRequests()).toHaveLength(0);
        expect(getHomeAccountChangeDemandedServerIds()).toEqual(initialDemand);
        await act(async () => root.render(<Harness />));
        await vi.waitFor(() => expect(testNode('side-chat-switcher-all-sessions')).not.toBeNull());
        expect(historyRequests()).toHaveLength(0);
        expect(getHomeAccountChangeDemandedServerIds()).toEqual(initialDemand);

        await act(async () => root.render(<Harness record={firstRecord} />));
        await vi.waitFor(() => expect(historyRow(first.sessionId)?.textContent).toContain(titles.get(first.sessionId)));
        expect(getHomeAccountChangeDemandedServerIds()).toContain(home);
        expect(historyRequests()).toHaveLength(1);
        await act(async () => testNode('side-chat-switcher-record-more')?.click());
        await vi.waitFor(() => expect(historyRequests()).toHaveLength(2));
        expect(historyRequests()[1]?.body).toMatchObject({ cursor: first });

        await act(async () => root.render(<Harness record={nextRecord} />));
        expect(historyRow(first.sessionId)).toBeNull();
        expect(isSessionListRowVisible(first.sessionId, home)).toBe(false);
        await vi.waitFor(() => expect(historyRow(next.sessionId)?.textContent).toContain(titles.get(next.sessionId)));
        expect(historyRequests()[1]?.signal?.aborted).toBe(true);
        await act(async () => finishOldPage?.(Response.json({ sessions: [first], nextCursor: null })));
        expect(historyRow(first.sessionId)).toBeNull();
        expect(historyRequests()).toHaveLength(3);
        expect(historyRequests().every(request => request.home === 'record' && request.accountId === accountId)).toBe(true);

        const pushedSession = {
            t: 'new-session', id: 'pushed-session', createdAt: 456, updatedAt: 456,
            recordAssociationKey: nextPageKey, seq: 0, metadata: '{}', metadataVersion: 0,
            agentState: null, agentStateVersion: 0, dataEncryptionKey: null, active: false, activeAt: 0,
        } as const;
        await act(async () => {
            publishSessionRecordHistorySocketUpdate(home, 'another-account', { ...pushedSession, id: 'foreign-account' });
            publishSessionRecordHistorySocketUpdate('another-home', accountId, { ...pushedSession, id: 'foreign-home' });
            publishSessionRecordHistorySocketUpdate(home, accountId, {
                ...pushedSession, id: 'foreign-record', recordAssociationKey: firstPageKey,
            });
            publishSessionRecordHistorySocketUpdate(home, accountId, pushedSession);
        });
        expect(historyRow('foreign-account')).toBeNull();
        expect(historyRow('foreign-home')).toBeNull();
        expect(historyRow('foreign-record')).toBeNull();
        expect(historyRow(pushedSession.id)).not.toBeNull();
        expect(historyRow(next.sessionId)).not.toBeNull();
        expect(historyRequests()).toHaveLength(3);

        const search = document.querySelector<HTMLInputElement>(`input[placeholder="${t('sideChat.findSessionOrBot')}"]`);
        expect(search).not.toBeNull();
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, laterTitle);
            search!.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(historyRow(next.sessionId)).toBeNull();
        expect(historyRow(later.sessionId)).toBeNull();
        const recordMore = testNode('side-chat-switcher-record-more');
        expect(recordMore).not.toBeNull();
        act(() => recordMore!.click());
        await vi.waitFor(() => expect(historyRequests()).toHaveLength(4));
        expect(historyRequests()[3]?.body).toMatchObject({ cursor: next });
        await vi.waitFor(() => expect(historyRow(later.sessionId)?.textContent).toContain(laterTitle));
        expect(testNode('side-chat-switcher-recent-' + later.sessionId)).toBeNull();
        await act(async () => root.render(<Harness record={nextRecord} visible={false} />));
        expect(getHomeAccountChangeDemandedServerIds()).toEqual(initialDemand);
        expect(socketCount).toBe(initialSocketCount);
        expect(rpcCount).toBe(initialRpcCount);
        expect(isSessionListRowVisible(later.sessionId, home)).toBe(false);
        const sessionReads = () => homes.httpRequests.filter(request => /^\/v[12]\/sessions(?:\/|$)/.test(request.path)
            && request.path !== '/v2/sessions' && request.path !== SESSION_RECORD_HISTORY_PATH_V1);
        const displayReads = sessionReads();
        expect(displayReads.length).toBeGreaterThan(0);
        expect(displayReads.every(request => request.home === 'record' && request.accountId === accountId
            && request.path === '/v2/sessions/read-batch')).toBe(true);
        expect(displayReads).toHaveLength(4);
        for (const [index, id] of [first.sessionId, next.sessionId, pushedSession.id, later.sessionId].entries()) {
            expect(displayReads[index]?.body).toMatchObject({
                sessionIds: [id], includeSnapshot: true, includeTurns: false, includeMessages: false,
            });
        }
        expect(sessions.componentRequests.map(request => request.path)).toEqual(
            [first.sessionId, next.sessionId, pushedSession.id, later.sessionId].map(id => '/v2/sessions/' + id),
        );

        // Opening a Session explicitly creates Home demand after the passive history checks.
        await act(async () => root.render(<Harness record={nextRecord} />));
        await vi.waitFor(() => expect(historyRow(next.sessionId)).not.toBeNull());
        await act(async () => testNode('side-chat-switcher-record-more')!.click());
        await vi.waitFor(() => expect(historyRow(later.sessionId)?.textContent).toContain(laterTitle));
        expect(sessionReads()).toEqual(displayReads);
        // The whole history is read: its count stands in the heading, above the rows it counts.
        const count = () => [...document.querySelectorAll('*')].find(node => node.children.length === 0
            && node.textContent === t('sideChat.agentHistory', { count: 2 }));
        await vi.waitFor(() => expect(count()).toBeDefined());
        expect(count()!.compareDocumentPosition(historyRow(next.sessionId)!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        await act(async () => {
            historyRow(later.sessionId)!.click();
            expect(await open.mock.results[0]?.value).toEqual({ status: 'applied' });
        });
        expect(presentation.read()).toMatchObject([{
            address: { serverId: home, sessionId: later.sessionId }, recordRef: nextRecord, collapsed: false,
        }]);
        expect(open.mock.calls).toEqual([[{ serverId: home, sessionId: later.sessionId }, nextRecord]]);
        expect(close).toHaveBeenCalledOnce();
    } finally {
        finishOldPage?.(Response.json({ sessions: [], nextCursor: null }));
        await act(async () => root.unmount());
        releaseActionOwner();
        measure.mockRestore();
        storage.setState({ sessionListRowsByServerId: previousRows });
        await homes.dispose();
        sockets.dispose();
        container.remove();
    }
});
