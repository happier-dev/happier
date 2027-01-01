import * as React from 'react';
import { Text } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_MESSAGES_PAGE_SIZE, type SessionMessageV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DEFAULT_SESSION_CAPABILITIES } from '@happier-dev/protocol/features/payload/capabilities/sessionCapabilities';
import { MachineReadBatchRequestV1Schema, MachineReadBatchResponseV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import type { Message } from '@happier-dev/session-core/messages';
import { resolveTranscriptEventEmphasisByMessageId } from '../events/transcriptEventEmphasis';
import type { NormalizedMessage } from '@happier-dev/session-core/raw';
import {
    createPlainMachineRowFixture, createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture, createSessionListRenderableSessionFixture, createSessionMessagesFixture, createToolCallMessageFixture,
    renderHook, renderScreen, standardCleanup, flushHookEffects,
} from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { storage } from '@/sync/domains/state/storageStore';
import { getForkedTranscriptSnapshotCached } from '@/sync/domains/sessionFork/forkedTranscriptSnapshot';
import { getActiveServerSnapshot, setActiveServer } from '@/sync/domains/server/serverRuntime';
import { upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { listPendingRequestListsFromSession } from '@/sync/domains/session/pending/listPendingSessionRequests';
import type { TranscriptInteraction } from '@/utils/sessions/deriveTranscriptInteraction';
import { AppSessionTranscriptSourceProvider, TranscriptOriginSourceProvider, useSessionIntentionalRestartSourceEvents, useTranscriptMessage, useTranscriptMessagesByRefs } from './appSessionTranscriptSource';
import { useSessionTranscriptSource } from './SessionTranscriptSourceContext';
import type { SessionTranscriptSource } from './types';
import { useChatListRootState } from '../useChatListRootState';
import { resolveTranscriptToolRouteMessageId, useTranscriptSessionCommon } from '../transcriptSessionCommon';
import { projectUiSessionAwareness } from '@/sync/domains/session/awareness/sessionAwareness';
import { nowServerMs } from '@/sync/runtime/time';
import { serveSessionActionHome } from '@/dev/testkit/harness/sessionActionHome';
import { SessionCompanionContent } from '@/components/sessions/companion/SessionCompanionContent';
import { SessionCompanionScreen } from '@/components/sessions/companion/SessionCompanionScreen';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { useSessionCompanionController } from '@/components/sessions/companion/state/useSessionCompanionController';
import { SESSION_SUMMARY_COMPANION_ITEM } from '@/components/sessions/companion/state/sessionCompanionPreference';
import { TranscriptNavigationRailPreview } from '../navigation/TranscriptNavigationRailPreview';
import { syncPerformanceTelemetry } from '@/sync/runtime/syncPerformanceTelemetry';
import { readSessionMessagesSnapshot } from '@/sync/store/sessionMessagesSnapshot';
import { createRenderCommitCounter, useRenderCommitCounter } from '@/dev/testkit/performance/counts';

// The native viewport boundary mounts the real outline's list footer in this renderer.
vi.mock('react-native', async importOriginal => {
    const { createCapturingFlatListMock } = await import('@/dev/testkit/mocks/virtualizedList');
    return { ...await importOriginal<typeof import('react-native')>(), ...createCapturingFlatListMock().module };
});

const { routerPush, routerSetParams } = vi.hoisted(() => ({ routerPush: vi.fn(), routerSetParams: vi.fn() }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    pathname: '/session/source-jump',
    router: { push: routerPush, setParams: routerSetParams },
}).module);

const { sessionRpcTransport } = vi.hoisted(() => ({ sessionRpcTransport: vi.fn() }));
// Metro's lazy import is the loader boundary; keep the singleton and operations real.
// Replace only the canonical socket transport boundary. The app source,
// permission behavior, operation and preferred-Session scope resolver stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc', async (importOriginal) => {
    const { installServerScopedSessionRpcModuleMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return installServerScopedSessionRpcModuleMock({ sessionRpcWithServerScope: sessionRpcTransport })(importOriginal);
});

afterEach(standardCleanup);
let home: Awaited<ReturnType<typeof serveSessionActionHome>>;
const sessionAccountId = 'session-account';
const homeTranscriptRoutes = new Map<string, (url: URL) => Response | Promise<Response>>();
const homeSessionSnapshots = new Map<string, ReturnType<typeof createPlainSessionByIdResponseFixture>>();
function publishHomeSession(session: ReturnType<typeof createSessionFixture>) {
    homeSessionSnapshots.set(`/v2/sessions/${encodeURIComponent(session.id)}`, createPlainSessionByIdResponseFixture(session));
}
afterEach(async () => { await home.dispose(); });
beforeEach(async () => {
    sessionRpcTransport.mockReset(); sessionRpcTransport.mockResolvedValue(undefined);
    routerPush.mockClear(); routerSetParams.mockClear();
    homeSessionSnapshots.clear();
    homeTranscriptRoutes.clear();
    const machine = createPlainMachineRowFixture({ id: 'machine-1', accountId: sessionAccountId });
    home = await serveSessionActionHome({
        homes: [{ key: 'session', serverUrl: 'https://session-actions.test', accountId: sessionAccountId, currentAccount: true }],
        route: ({ method, path, accountId, body, url }) => {
            if (method === 'GET' && path === '/v1/features') {
                return Response.json(createRootLayoutFeaturesResponse({
                    capabilities: { session: { ...DEFAULT_SESSION_CAPABILITIES, messages: { role: true, turns: true } } },
                }));
            }
            if (accountId !== sessionAccountId) return undefined;
            if (method === 'POST' && path === '/v1/machines/read-batch') {
                const { machineIds } = MachineReadBatchRequestV1Schema.parse(body);
                return Response.json(MachineReadBatchResponseV1Schema.parse({ results: machineIds.map(machineId =>
                    machineId === machine.id ? { machineId, status: 'found', machine } : { machineId, status: 'not_found' }),
                }));
            }
            if (method !== 'GET') return undefined;
            if (path === '/v1/machines') return Response.json([machine]);
            const transcriptRoute = homeTranscriptRoutes.get(path);
            if (transcriptRoute) return transcriptRoute(url);
            const snapshot = homeSessionSnapshots.get(path);
            return snapshot ? Response.json(snapshot) : undefined;
        },
    });
});

describe('app transcript source', () => {
    it('pages a retained fork window into its unloaded parent at the start of child history', async () => {
        const { sync } = await import('@/sync/sync');
        const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { upsertPersistedSessionViewport, deletePersistedSessionViewport } = await import('@/sync/domains/state/sessionViewportPersistence');
        const { SessionTranscriptNavigationPane } = await import('@/components/sessions/panes/SessionTranscriptNavigationPane');
        const { TranscriptNavigationPanel } = await import('../navigation/TranscriptNavigationPanel');
        const previous = storage.getState();
        const parentId = 'retained-outline-parent';
        const childId = 'retained-outline-fork';
        const childPath = `/v1/sessions/${childId}/messages`;
        const parentPath = `/v1/sessions/${parentId}/messages`;
        const cutoff = 507;
        const prompt = (id: string, text: string, seq: number): SessionMessageV1 => ({
            id, seq, createdAt: seq, messageRole: 'user',
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text } } },
        });
        const childRows = Array.from({ length: 268 }, (_, index): SessionMessageV1 => {
            const seq = index + 1;
            return seq % 2 === 1 ? prompt(`child-${seq}`, `Child prompt ${seq}`, seq) : {
                id: `child-${seq}`, seq, createdAt: seq, messageRole: 'agent',
                content: { t: 'plain', v: { role: 'agent', content: { type: 'output', data: {
                    type: 'assistant', uuid: `child-block-${seq}`,
                    message: { role: 'assistant', content: [{ type: 'text', text: 'Reply' }] },
                } } } },
            };
        });
        const parentRows = [
            prompt('parent-after-fork', 'Parent continued', cutoff + 1),
            prompt('parent-late', 'Inherited late prompt', 501),
            prompt('parent-first', 'Inherited first prompt', 1),
        ];
        publishHomeSession(createSessionFixture({ id: parentId, serverId: home.serverId, encryptionMode: 'plain', seq: cutoff + 1 }));
        publishHomeSession(createSessionFixture({
            id: childId, serverId: home.serverId, encryptionMode: 'plain', seq: childRows.length,
            metadataLayoutVersion: 1,
            metadata: { path: '/repo', host: 'test', forkVisualsV1: { v: 1, copies: [] } },
            ownerMetadataView: {
                path: '/repo', host: 'test',
                forkV1: { v: 1, parentSessionId: parentId, parentCutoffSeqInclusive: cutoff,
                    createdAtMs: 1, strategy: 'replay', visualCopies: [] },
            },
        }));
        let releaseOlder!: () => void;
        const olderResponse = new Promise<void>(resolve => { releaseOlder = resolve; });
        homeTranscriptRoutes.set(childPath, async url => {
            const before = url.searchParams.get('beforeSeq');
            const after = url.searchParams.get('afterSeq');
            if (url.searchParams.get('projection') === 'turns') {
                const end = before === '189' ? 188 : childRows.length;
                const start = end - 80;
                return Response.json({ messages: childRows.slice(start, end).reverse(), hasMore: true, nextBeforeSeq: start + 1 });
            }
            if (before === '52') {
                await olderResponse;
                return Response.json({ messages: childRows.slice(0, 51).reverse(), hasMore: false });
            }
            if (after === '51') {
                return Response.json({ messages: childRows.slice(51, 201), hasMore: true, nextAfterSeq: 201 });
            }
            return Response.json({ messages: childRows.slice(201).reverse(), hasMore: true, nextBeforeSeq: 202 });
        });
        homeTranscriptRoutes.set(parentPath, url => Response.json({
            messages: parentRows.filter(message => message.seq < Number(url.searchParams.get('beforeSeq') ?? Infinity)),
            hasMore: false,
        }));

        const scope = getActiveServerAccountScope();
        upsertPersistedSessionViewport(childId, {
            isPinned: false, offsetY: 800, lastUpdatedAt: Date.now(),
            anchor: { kind: 'message', messageId: 'child-51', itemId: 'child-51', seq: 51, itemOffsetPx: 0, capturedAtMs: Date.now() },
        }, scope);
        let opening: Promise<unknown> | undefined;
        try {
            await expect(sync.ensureSessionVisibleForMessageRoute(childId, {
                serverId: home.serverId, awaitMessageHydration: true,
            })).resolves.toMatchObject({ kind: 'available' });
            const anchor = sync.getSessionViewport(childId)?.anchor;
            expect(anchor).toMatchObject({ messageId: 'child-51', seq: 51 });
            const requestsSinceOpen = home.httpRequests.length;
            const source = await renderHook(() => useSessionTranscriptSource(), {
                wrapper: ({ children }) => (
                    <AppSessionTranscriptSourceProvider sessionId={childId} serverId={home.serverId}>{children}</AppSessionTranscriptSourceProvider>
                ),
            });
            opening = source.getCurrent().history.loadTargetWindow?.({ kind: 'seq', seq: anchor!.seq! });
            const reads = () => home.httpRequests.slice(requestsSinceOpen)
                .filter(({ path }) => path === childPath || path === parentPath)
                .map(({ path, url }) => [path, url.searchParams.get('projection'), url.searchParams.get('beforeSeq'),
                    url.searchParams.get('afterSeq'), url.searchParams.get('limit')]);
            await vi.waitFor(() => expect(reads()).toEqual([[childPath, null, '52', null, '150']]));
            const screen = await renderScreen(<SessionTranscriptNavigationPane sessionId={childId} testIDPrefix="retained-fork" />);
            try {
                await vi.waitFor(() => expect(reads()).toContainEqual([childPath, 'turns', null, null, '40']));
                await act(async () => {
                    releaseOlder();
                    await expect(opening).resolves.toMatchObject({
                        status: 'loaded', hasMoreOlder: false, hasMoreNewer: true, newerCursor: 201,
                    });
                });
                expect(reads()).toEqual([
                    [childPath, null, '52', null, '150'],
                    [childPath, 'turns', null, null, '40'],
                    [childPath, null, null, '51', '150'],
                ]);
                expect(storage.getState().sessions[parentId]).toBeUndefined();
                expect(getForkedTranscriptSnapshotCached(storage.getState(), childId)?.segments.map(segment => segment.sessionId))
                    .toEqual([parentId, childId]);

                const panel = () => screen.tree.findByType(TranscriptNavigationPanel).props as React.ComponentProps<typeof TranscriptNavigationPanel>;
                expect(panel().hasEarlierTranscript).toBe(true);
                await screen.pressByTestIdAsync('retained-fork-load-earlier-action');
                await vi.waitFor(() => expect(panel().entries.map(entry => entry.promptPreview)).toContain('Inherited late prompt'));
                expect(panel().entries.filter(entry => entry.promptPreview === 'Inherited first prompt'))
                    .toMatchObject([{ seq: 1, contextSegment: { originSessionId: parentId } }]);
                expect(panel().entries.filter(entry => entry.promptPreview === 'Child prompt 1')).toHaveLength(1);
                expect(panel().entries.map(entry => entry.promptPreview)).not.toContain('Parent continued');
                expect(panel().hasEarlierTranscript).toBe(false);
                expect(reads().slice(3).filter(([, projection]) => projection === null))
                    .toEqual([[parentPath, null, '508', null, '150']]);

                const { useTranscriptRootMessages } = await import('../items/useTranscriptRootMessages');
                const root = await renderHook(() => useTranscriptRootMessages(childId), {
                    wrapper: ({ children }) => (
                        <AppSessionTranscriptSourceProvider sessionId={childId} serverId={home.serverId}>{children}</AppSessionTranscriptSourceProvider>
                    ),
                });
                try {
                    const snapshot = root.getCurrent().fork;
                    expect(snapshot?.segments[0]?.messageIdsOldestFirst).toHaveLength(2);
                    await act(async () => {
                        storage.getState().applySessions([createSessionFixture({ id: 'unrelated-fork-cache-session', serverId: home.serverId })]);
                    });
                    expect(root.getCurrent().fork).toBe(snapshot);
                } finally { await root.unmount(); }
            } finally { await screen.unmount(); }
        } finally {
            releaseOlder();
            await opening;
            deletePersistedSessionViewport(childId, scope);
            storage.setState(previous);
        }
    });

    it('keeps Navigate All paging a fresh replay fork after its own outline is complete', async () => {
        const { sync } = await import('@/sync/sync');
        const { SessionTranscriptNavigationPane } = await import('@/components/sessions/panes/SessionTranscriptNavigationPane');
        const { TranscriptNavigationPanel } = await import('../navigation/TranscriptNavigationPanel');
        const previous = storage.getState();
        const parentId = 'outline-parent';
        const childId = 'outline-fork';
        const parentPath = `/v1/sessions/${parentId}/messages`;
        const childPath = `/v1/sessions/${childId}/messages`;
        const prompt = (id: string, text: string, seq: number): SessionMessageV1 => ({
            id, seq, createdAt: seq, messageRole: 'user',
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text } } },
        });
        const parentPrompt = prompt('inherited-prompt', 'Inherited prompt', 1);
        const parentCutoff = 7;
        const parentAfterFork = prompt('parent-after-fork', 'Parent continued', parentCutoff + 1);
        const childPrompt = prompt('fork-prompt', 'Fork first prompt', 1);
        const latestPrompt = prompt('latest-prompt', 'Fork latest prompt', SESSION_MESSAGES_PAGE_SIZE + 1);
        const latestPage = [latestPrompt, ...Array.from({ length: SESSION_MESSAGES_PAGE_SIZE - 1 }, (_, index): SessionMessageV1 => ({
            id: `fork-reply-${index}`, seq: SESSION_MESSAGES_PAGE_SIZE - index, createdAt: SESSION_MESSAGES_PAGE_SIZE - index, messageRole: 'agent',
            content: { t: 'plain', v: { role: 'agent', content: { type: 'output', data: {
                type: 'assistant', uuid: `fork-reply-block-${index}`,
                message: { role: 'assistant', content: [{ type: 'text', text: 'Reply' }] },
            } } } },
        }))];
        const parent = createSessionFixture({ id: parentId, serverId: home.serverId, encryptionMode: 'plain', seq: parentAfterFork.seq });
        const child = createSessionFixture({
            id: childId, serverId: home.serverId, encryptionMode: 'plain', seq: latestPrompt.seq,
            metadataLayoutVersion: 1,
            metadata: { path: '/repo', host: 'test', forkVisualsV1: { v: 1, copies: [] } },
            ownerMetadataView: {
                path: '/repo', host: 'test',
                forkV1: { v: 1, parentSessionId: parentId, parentCutoffSeqInclusive: parentCutoff,
                    createdAtMs: 1, strategy: 'replay', visualCopies: [] },
            },
        });
        publishHomeSession(child);
        publishHomeSession(parent);
        homeTranscriptRoutes.set(childPath, url => {
            if (url.searchParams.has('role')) return Response.json({ messages: [latestPrompt, childPrompt], hasMore: false });
            if (url.searchParams.get('beforeSeq') === '2') return Response.json({ messages: [childPrompt], hasMore: false });
            return Response.json({ messages: latestPage, hasMore: true, nextBeforeSeq: 2 });
        });
        homeTranscriptRoutes.set(parentPath, url => Response.json({
            messages: [parentAfterFork, parentPrompt].filter(message => message.seq < Number(url.searchParams.get('beforeSeq') ?? Infinity)),
            hasMore: false,
        }));

        try {
            await expect(sync.ensureSessionVisibleForMessageRoute(childId, {
                serverId: home.serverId, awaitMessageHydration: true,
            })).resolves.toMatchObject({ kind: 'available' });
            const screen = await renderScreen(<SessionTranscriptNavigationPane sessionId={childId} testIDPrefix="fork-outline" />);
            const panel = () => screen.tree.findByType(TranscriptNavigationPanel).props as React.ComponentProps<typeof TranscriptNavigationPanel>;
            const entries = () => panel().entries;
            const matchPrompt = (text: string) => entries().filter(entry => entry.promptPreview === text);
            try {
                await vi.waitFor(() => expect(home.httpRequests.filter(({ path, url }) =>
                    path === childPath && url.searchParams.get('projection') === 'turns').map(({ path }) => path)).toEqual([childPath]));
                await vi.waitFor(() => expect(entries().map(entry => entry.promptPreview)).toContain('Fork first prompt'));
                const childTranscript = () => Object.values(storage.getState().sessionMessages[childId]?.messagesById ?? {});
                expect(childTranscript()).toHaveLength(SESSION_MESSAGES_PAGE_SIZE);
                expect(childTranscript().map(message => message.seq)).not.toContain(1);
                expect(matchPrompt('Inherited prompt')).toHaveLength(0);

                const snapshot = () => getForkedTranscriptSnapshotCached(storage.getState(), childId);
                expect(snapshot()?.segments.map(segment => segment.sessionId)).toEqual([parentId, childId]);
                expect(panel().hasEarlierTranscript).toBe(true);
                expect(screen.findByTestId('fork-outline-load-earlier')).toBeTruthy();
                await screen.pressByTestIdAsync('fork-outline-load-earlier-action');
                await vi.waitFor(() => {
                    expect(childTranscript().map(message => message.seq)).toContain(1);
                    expect(screen.findByTestId('fork-outline-load-earlier')).toBeTruthy();
                });

                await screen.pressByTestIdAsync('fork-outline-load-earlier-action');
                await vi.waitFor(() => expect(matchPrompt('Inherited prompt')).toHaveLength(1));
                expect(matchPrompt('Inherited prompt')[0]).toMatchObject({ seq: 1, contextSegment: { originSessionId: parentId } });
                expect(matchPrompt('Parent continued')).toHaveLength(0);
                expect(matchPrompt('Fork first prompt')).toEqual([expect.objectContaining({ sessionId: childId, seq: 1 })]);
                const combined = snapshot();
                const firstPrompts = combined?.combinedMessageIdsOldestFirst.flatMap(id => {
                    const message = combined.combinedMessagesById[id];
                    return message?.kind === 'user-text' && message.seq === 1
                        ? [[combined.messageOriginById[id]?.sessionId, message.text]] : [];
                });
                expect(firstPrompts).toEqual([[parentId, 'Inherited prompt'], [childId, 'Fork first prompt']]);
                await vi.waitFor(() => {
                    expect(panel().hasEarlierTranscript).toBe(false);
                    expect(screen.findByTestId('fork-outline-load-earlier')).toBeNull();
                });

                const olderReads = home.httpRequests.filter(({ path, url }) =>
                    (path === childPath || path === parentPath) && url.searchParams.has('beforeSeq') && !url.searchParams.has('role'));
                expect(olderReads.map(({ path, url }) => [path, url.searchParams.get('beforeSeq')]))
                    .toEqual([[childPath, '2'], [parentPath, String(parentCutoff + 1)]]);
                expect(home.httpRequests.filter(({ path, url }) =>
                    (path === childPath || path === parentPath) && url.searchParams.has('role'))
                    .map(({ path }) => path)).toEqual([childPath]);
            } finally { await screen.unmount(); }
        } finally { storage.setState(previous); }
    });

    it('publishes current native choice availability to transcript controls', async () => {
        const previous = storage.getState();
        const nativeChoices = { requirementId: 'native-owner', source: 'native', choices: [
            { id: 'once', label: 'Allow once', decision: 'approved' as const, scope: 'once' as const, response: { approved: true } },
            { id: 'remember', label: 'Remember', decision: 'approved' as const, scope: 'localPersistent' as const, response: { approved: true } },
        ] };
        const session = createSessionFixture({ id: 'source-native-owner', serverId: getActiveServerSnapshot().serverId,
            active: true, access: createSessionAccessFixture('edit', { approveRuntimePermissions: true }),
            ownerAccountId: 'owner-ada',
            agentState: { requests: { request: { tool: 'Shell', arguments: {}, nativeChoices } } } });
        try {
            storage.getState().applySessions([session]);
            const hook = await renderHook(() => useSessionTranscriptSource().usePendingRequests(), {
                wrapper: props => <AppSessionTranscriptSourceProvider sessionId={session.id} serverId={session.serverId}>{props.children}</AppSessionTranscriptSourceProvider>,
            });
            expect(hook.getCurrent().permissionRequests).toEqual([expect.objectContaining({
                nativeChoices, nativeChoiceAvailability: [
                    { choiceId: 'once', allowed: true }, { choiceId: 'remember', allowed: false, reason: 'owner_required' },
                ],
            })]);
            await act(async () => { storage.getState().applySessions([{ ...session, access: createSessionAccessFixture('owner') }]); });
            expect(hook.getCurrent().permissionRequests).toEqual([expect.objectContaining({
                nativeChoiceAvailability: [
                    { choiceId: 'once', allowed: true }, { choiceId: 'remember', allowed: true },
                ],
            })]);
            await hook.unmount();
        } finally { storage.setState(previous); }
    });
    it.each([false, true])('keeps history consumers quiet on message arrivals but publishes loading changes (ancestor=%s)', async (ancestor) => {
        const previous = storage.getState();
        const session = createSessionFixture({ id: 'source-history-locality', metadata: null });
        const counts = createRenderCommitCounter();
        storage.getState().applySessions([session]);
        storage.getState().applyMessagesLoaded(session.id);
        const hook = await renderHook(() => {
            useRenderCommitCounter(counts);
            return useSessionTranscriptSource().history.useState();
        }, { wrapper: (props) => ancestor
            ? <AppSessionTranscriptSourceProvider sessionId="source-history-child">
                <TranscriptOriginSourceProvider originSessionId={session.id} readOnly>{props.children}</TranscriptOriginSourceProvider>
            </AppSessionTranscriptSourceProvider>
            : <AppSessionTranscriptSourceProvider sessionId={session.id}>{props.children}</AppSessionTranscriptSourceProvider>,
        });
        try {
            expect(hook.getCurrent().isLoaded).toBe(true);
            const history = hook.getCurrent();
            counts.reset();
            for (let index = 0; index < 100; index += 1) {
                await act(async () => {
                    storage.getState().applyMessages(session.id, [{
                        id: `history-unrelated-${index}`, seq: index + 1, localId: null, createdAt: index + 1,
                        role: 'user', isSidechain: false, content: { type: 'text', text: 'new message' },
                    }]);
                });
            }
            expect(counts.read()).toEqual({ renders: 0, commits: 0 });
            expect(hook.getCurrent()).toBe(history);
            await act(async () => {
                const transcript = storage.getState().sessionMessages[session.id];
                storage.setState({ sessionMessages: { ...storage.getState().sessionMessages,
                    [session.id]: { ...transcript, isLoaded: false },
                } });
            });
            expect(hook.getCurrent().isLoaded).toBe(false);
            await act(async () => { storage.getState().applyMessagesLoaded(session.id); });
            expect(hook.getCurrent().isLoaded).toBe(true);
            expect(counts.read()).toEqual({ renders: 2, commits: 2 });
        } finally {
            await hook.unmount();
            storage.setState(previous);
        }
    });
    it.each([
        { forked: false, thinking: false, historySize: 10 },
        { forked: false, thinking: false, historySize: 1_000 },
        { forked: false, thinking: false, historySize: 2_000 },
        { forked: true, thinking: false, historySize: 100 },
        { forked: false, thinking: true, historySize: 100 },
        { forked: true, thinking: true, historySize: 100 },
    ])('publishes stream text to message and navigation leaves without rebuilding history (N=$historySize, fork=$forked, thinking=$thinking)', async ({ forked, thinking, historySize }) => {
        const previous = storage.getState();
        const parent = createSessionFixture({ id: 'root-stream-parent' });
        const session = createSessionFixture({ id: 'root-stream-locality', active: true, thinking, agentState: {}, ...(forked ? {
            metadata: { ...createSessionFixture().metadata!, forkV1: { v: 1, parentSessionId: parent.id,
                parentCutoffSeqInclusive: 0, createdAtMs: 1, strategy: 'replay' } },
        } : {}) });
        const stream = (text: string, tick: number, segmentState: 'streaming' | 'interrupted' | 'complete' = 'streaming'): NormalizedMessage => ({
            id: 'stream-row', localId: 'stream-row', createdAt: historySize + 2,
            sourceCreatedAt: historySize + 2, sourceUpdatedAt: tick,
            role: 'agent', isSidechain: false,
            content: [thinking ? { type: 'thinking', thinking: text, uuid: 'stream-row', parentUUID: null }
                : { type: 'text', text, uuid: 'stream-row', parentUUID: null }],
            meta: { happierStreamSegmentV1: { v: 1, segmentKind: thinking ? 'thinking' : 'assistant', segmentLocalId: 'stream-row',
                segmentState, startedAtMs: 2, updatedAtMs: tick } },
        });
        let rootRenders = 0;
        const derivations = () => syncPerformanceTelemetry.snapshot().events
            .filter(event => event.name.startsWith('ui.sessions.transcript.derived.'))
            .reduce((sum, event) => sum + event.count, 0);
        const telemetryEnabled = syncPerformanceTelemetry.isEnabled();
        let rowRenders = 0;
        let streamingId = '';
        let historyReads = 0;
        const initialNow = Date.now();
        let now = initialNow;
        const clock = thinking ? vi.spyOn(Date, 'now').mockImplementation(() => now) : null;
        function MessageLeaf({ id }: { id: string }) {
            rowRenders += 1;
            const message = useTranscriptMessage(id);
            return <><Text testID="stream-text">{message?.kind === 'agent-text' ? message.text : ''}</Text>
                <Text testID="stream-updated">{message?.sourceUpdatedAt}</Text></>;
        }
        function Root() {
            rootRenders += 1;
            const root = useChatListRootState({ session, sessionSurfaceKey: session.id });
            const items = root.internalProps.items;
            const entry = root.internalProps.transcriptNavigationEntries.at(-1);
            return <>
                <Text testID="root-order">{items.map((item: { id: string }) => item.id).join(',')}</Text>
                <MessageLeaf id={streamingId} />
                {entry ? <TranscriptNavigationRailPreview entry={entry} shown topPx={0} /> : null}
            </>;
        }
        try {
            syncPerformanceTelemetry.configure({ enabled: true });
            storage.getState().applySessions([parent, session]);
            storage.getState().applyMessages(session.id, [...Array.from({ length: historySize }, (_, index): NormalizedMessage => ({
                id: `historical-${index}`, seq: index + 1, localId: null, createdAt: index + 1,
                role: 'user', isSidechain: false, content: { type: 'text', text: `Earlier question ${index}` },
            })), { id: 'prompt', seq: historySize + 1, localId: null, createdAt: historySize + 1,
                role: 'user', isSidechain: false, content: { type: 'text', text: 'Check the project' } },
                // A blank row's first text makes it selectable, which is a structure change; count the text after it.
                stream('Progress', 2)]);
            storage.getState().applyMessagesLoaded(session.id);
            const transcript = storage.getState().sessionMessages[session.id]!;
            streamingId = transcript.messageIdsOldestFirst.at(-1)!;
            // Read-only instrumentation: retain every real row/reference and count
            // work against historical fields, not merely selected-result equality.
            for (const id of transcript.messageIdsOldestFirst.slice(0, historySize)) {
                const message = transcript.messagesById[id]!;
                const { kind, meta } = message;
                Object.defineProperties(message, {
                    kind: { enumerable: true, configurable: true, get: () => { historyReads += 1; return kind; } },
                    meta: { enumerable: true, configurable: true, get: () => { historyReads += 1; return meta; } },
                });
            }
            const screen = await renderScreen(<AppSessionTranscriptSourceProvider sessionId={session.id}><Root /></AppSessionTranscriptSourceProvider>);
            await flushHookEffects({ cycles: 5, turns: 2 });
            // The signed-in Home keeps loading after the mount; count only once the root has gone quiet.
            await vi.waitFor(async () => {
                const seen = rootRenders;
                await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)); });
                expect(rootRenders).toBe(seen);
            }, { timeout: 10_000 });
            const before = { rootRenders, derivations: derivations(), rowRenders, historyReads };
            expect(before.derivations).toBeGreaterThan(0);
            const order = screen.findByTestId('root-order')!.props.children;
            const timings: number[] = [];
            const chunkCount = historySize === 100 ? 5 : 50;
            for (let tick = 3; tick < 3 + chunkCount; tick += 1) {
                now = initialNow + tick * 10;
                const started = performance.now();
                await act(async () => { storage.getState().applyMessages(session.id, [stream(`Progress ${tick}`, tick)]); });
                timings.push(performance.now() - started);
                expect(screen.findByTestId('stream-text')!.props.children).toBe(`Progress ${tick}`);
                expect(screen.findByTestId('stream-updated')!.props.children).toBe(tick);
                if (thinking) expect(screen.findByTestId('transcript-navigation-rail.preview.body')).toBeNull();
                else expect(screen.findByTestId('transcript-navigation-rail.preview.body')!.props.children).toBe(`Progress ${tick}`);
                expect(screen.findByTestId('root-order')!.props.children).toBe(order);
            }
            // Thinking deltas keep the root's freshness selector true; text belongs to the live row.
            const work = { rootRenders: rootRenders - before.rootRenders, derivations: derivations() - before.derivations,
                rowRenders: rowRenders - before.rowRenders, historyReads: historyReads - before.historyReads };
            if (process.env.HAPPIER_TRANSCRIPT_STREAM_PROFILE === '1') {
                timings.sort((a, b) => a - b);
                console.info('transcript-stream-profile', { historySize, forked, thinking, chunkCount, ...work,
                    medianMs: timings[Math.floor(timings.length / 2)] });
            }
            expect(work).toEqual({ rootRenders: 0, derivations: 0, rowRenders: chunkCount, historyReads: 0 });
            await act(async () => { storage.getState().applyMessages(session.id, [stream('Finished', 3 + chunkCount, 'complete')]); });
            expect(rootRenders).toBeGreaterThan(before.rootRenders);
            expect(screen.findByTestId('stream-text')!.props.children).toBe('Finished');
            if (thinking) expect(screen.findByTestId('transcript-navigation-rail.preview.body')).toBeNull();
            else expect(screen.findByTestId('transcript-navigation-rail.preview.body')!.props.children).toBe('Finished');
            await screen.unmount();
        } finally { clock?.mockRestore(); syncPerformanceTelemetry.configure({ enabled: telemetryEnabled }); storage.setState(previous); }
    });
    it.each([false, true])('withdraws legacy live fields and messages when another Home is staged (retained=%s)', async (retained) => {
        const previous = storage.getState();
        const serverId = getActiveServerSnapshot().serverId;
        const session = createSessionFixture({ id: 'source-legacy-home', serverId: undefined, active: true,
            agentState: { requests: { permission: { tool: 'Bash', arguments: { command: 'pwd' }, createdAt: 1 } } } });
        const message = createToolCallMessageFixture({ id: 'legacy-message' });
        const transcript = createSessionMessagesFixture({ messageIdsOldestFirst: [message.id], messagesById: { [message.id]: message }, isLoaded: true });
        const ids = [message.id];
        try {
            storage.setState({ sessions: { [session.id]: session }, sessionLocalStateScope: { serverId, accountId: 'source-account' },
                sessionMessages: { [session.id]: transcript } });
            const hook = await renderHook(() => {
                const source = useSessionTranscriptSource();
                return { metadata: source.useMetadata(), agentState: source.useAgentState(),
                    ids: source.useMessageIdsOldestFirst(), byId: source.useMessagesById(),
                    message: source.useMessage(message.id), messages: source.useMessagesByIds(ids),
                    pending: source.usePendingRequests() };
            }, { wrapper: props => <AppSessionTranscriptSourceProvider sessionId={session.id} serverId={serverId}>{props.children}</AppSessionTranscriptSourceProvider> });
            expect(hook.getCurrent()).toMatchObject({ metadata: session.metadata, agentState: session.agentState,
                ids, byId: { [message.id]: message }, message, messages: [message] });
            expect(hook.getCurrent().pending.permissionRequests).toHaveLength(1);
            if (retained) {
                // The composer keeps this snapshot for a reload; this source has no composer.
                readSessionMessagesSnapshot(session.id, transcript.messageIdsOldestFirst, transcript.messagesById,
                    transcript.messagesVersion, transcript.isLoaded);
                await act(async () => { storage.setState({ sessionMessages: { [session.id]: {
                    ...transcript, messageIdsOldestFirst: [], messagesById: {}, messagesVersion: 1, isLoaded: false,
                } } }); });
                expect(hook.getCurrent()).toMatchObject({ ids, byId: { [message.id]: message }, message, messages: [message] });
            }
            await act(async () => {
                const nextHome = await upsertServerProfile({ serverUrl: 'https://source-staged-home.example.test' });
                await setActiveServer({ serverId: nextHome.id, scope: 'device' });
            });
            expect(selectHomeQualifiedSession(storage.getState(), session.id, serverId, getActiveServerSnapshot().serverId)).toBeNull();
            expect(hook.getCurrent()).toEqual({ metadata: null, agentState: null, ids: [], byId: {},
                message: null, messages: [], pending: { permissionRequests: [], userActionRequests: [] } });
            await hook.unmount();
        } finally { storage.setState(previous); }
    });

    it('projects both active target-window frontiers through source history and observes window-only changes', async () => {
        const { sync } = await import('@/sync/syncEngine');
        const { activateSessionMessagesWindow, createInactiveSessionMessagesWindowState } = await import('@/sync/runtime/sessionMessagesWindowState');
        const previous = storage.getState();
        const session = createSessionFixture({ id: 'source-find-frontiers', metadata: null });
        const owner = sync as unknown as { setSessionTargetWindowState(id: string, state: ReturnType<typeof createInactiveSessionMessagesWindowState>): void };
        const initialWindow = sync.getSessionTargetWindowState(session.id);
        try {
            storage.getState().applySessions([session]);
            storage.getState().applyMessagesLoaded(session.id);
            const hook = await renderHook(() => useSessionTranscriptSource().history.useState(), {
                wrapper: (props) => <AppSessionTranscriptSourceProvider sessionId={session.id}>{props.children}</AppSessionTranscriptSourceProvider>,
            });
            await act(async () => { owner.setSessionTargetWindowState(session.id, activateSessionMessagesWindow(createInactiveSessionMessagesWindowState(), {
                windowId: `${session.id}:main:seq:100`, targetSeq: 100, windowMinSeq: 95, windowMaxSeq: 105,
                olderCursor: 95, newerCursor: 105, hasMoreOlder: false, hasMoreNewer: true, activatedAtMs: Date.now(),
            })); });
            expect(hook.getCurrent()).toMatchObject({ hasOlder: false, hasNewer: true, targetWindow: { targetSeq: 100, olderCursor: 95, newerCursor: 105 } });
            await act(async () => { owner.setSessionTargetWindowState(session.id, { ...sync.getSessionTargetWindowState(session.id), hasMoreNewer: false }); });
            expect(hook.getCurrent()).toMatchObject({ hasOlder: false, hasNewer: false });
            await hook.unmount();
        } finally { owner.setSessionTargetWindowState(session.id, initialWindow); storage.setState(previous); }
    });
    it('skips older-history work for another Session’s updates and reports its own coverage', async () => {
        const { sync } = await import('@/sync/syncEngine');
        const previous = storage.getState();
        const session = createSessionFixture({ id: 'source-slice-current', active: true });
        const other = createSessionFixture({ id: 'source-slice-other' });
        const sessionsWithOther = (sibling: typeof other) => ({ ...previous.sessions, [session.id]: session, [other.id]: sibling });
        const availabilityReads = vi.spyOn(sync, 'getSessionOlderMessagesAvailability');
        storage.setState({ sessions: sessionsWithOther(other) });
        const hook = await renderHook(() => {
            const source = useSessionTranscriptSource();
            return { metadata: source.useMetadata(), pending: source.usePendingRequests(),
                events: useSessionIntentionalRestartSourceEvents(), history: source.history.useState() };
        }, { wrapper: props => <AppSessionTranscriptSourceProvider sessionId={session.id}>{props.children}</AppSessionTranscriptSourceProvider> });
        try {
            availabilityReads.mockClear();
            for (let index = 1; index <= 3; index += 1) {
                await act(async () => {
                    storage.setState({ sessions: sessionsWithOther({ ...other, activeAt: other.activeAt + index }) });
                    storage.getState().applyMessages(other.id, [{
                        id: `other-row-${index}`, localId: null, createdAt: index,
                        role: 'user', isSidechain: false, content: { type: 'text', text: 'Unrelated prompt' },
                    }]);
                });
            }
            expect(availabilityReads).not.toHaveBeenCalled();
            expect(hook.getCurrent().metadata).toBe(session.metadata);
            expect(hook.getCurrent().history.hasOlder).toBe(true);
            await act(async () => { storage.getState().applyMessages(session.id, [{
                id: 'current-message', localId: null, createdAt: 5, role: 'user', isSidechain: false,
                content: { type: 'text', text: 'Current prompt' },
            }]); });
            expect(hook.getCurrent().history.hasOlder).toBe(true);
            await act(async () => { storage.getState().markSessionMessagesHistoryStartLoaded(session.id); });
            expect(hook.getCurrent().history.hasOlder).toBe(false);
        } finally {
            await hook.unmount();
            availabilityReads.mockRestore();
            storage.setState(previous);
        }
    });

    it('notifies restart recovery only when switch evidence changes, preserving streamed-message locality', async () => {
        const previous = storage.getState();
        const session = createSessionFixture({ id: 'source-restart-events', active: true });
        const first = createToolCallMessageFixture({ id: 'first' });
        const initial = createSessionMessagesFixture({ messageIdsOldestFirst: [first.id], messagesById: { first }, isLoaded: true });
        let renders = 0;
        try {
            storage.setState({ sessions: { [session.id]: session }, sessionMessages: { [session.id]: initial } });
            const hook = await renderHook(() => { renders += 1; return useSessionIntentionalRestartSourceEvents(); }, {
                wrapper: (props) => <AppSessionTranscriptSourceProvider sessionId={session.id}>{props.children}</AppSessionTranscriptSourceProvider>,
            });
            const before = renders;
            const events = hook.getCurrent();
            await act(async () => { storage.setState({ sessionMessages: { [session.id]: { ...initial, messagesVersion: 1, messagesById: { first: { ...first, seq: 2 } } } } }); });
            expect(renders).toBe(before);
            expect(hook.getCurrent()).toBe(events);
            const switchEvent = { id: 'switch', kind: 'agent-event', localId: null, createdAt: 2, event: { type: 'connected-service-account-switch', serviceId: 'anthropic', groupId: null, fromProfileId: null, toProfileId: null, reason: 'manual', mode: 'restart_resume' } } satisfies Message;
            await act(async () => { storage.setState({ sessionMessages: { [session.id]: { ...initial, messagesVersion: 2, messageIdsOldestFirst: [first.id, switchEvent.id], messagesById: { first, switch: switchEvent } } } }); });
            expect(hook.getCurrent()).toEqual([{ event: switchEvent.event, createdAtMs: 2 }]);
            const failedAttempt = { id: 'failed-attempt', kind: 'agent-event', localId: null, createdAt: 3,
                event: { type: 'connected-service-account-switch-attempt', ok: false, action: 'restart_requested', attemptedContinuityMode: 'restart', outcome: 'terminal' },
            } satisfies Message;
            await act(async () => { storage.setState({ sessionMessages: { [session.id]: { ...initial, messagesVersion: 3,
                messageIdsOldestFirst: [first.id, switchEvent.id, failedAttempt.id], messagesById: { first, switch: switchEvent, 'failed-attempt': failedAttempt },
            } } }); });
            expect(hook.getCurrent()).toEqual([{ event: switchEvent.event, createdAtMs: 2 }, { event: failedAttempt.event, createdAtMs: 3 }]);
            const waiting = { id: 'waiting', kind: 'agent-event', localId: null, createdAt: 4, event: { type: 'connected-service-account-switch-deferral',
                policy: 'defer_until_turn_boundary', serviceId: 'happier.agent.claude/anthropic', groupId: null, toProfileId: 'mine' } } satisfies Message;
            await act(async () => { storage.setState({ sessionMessages: { [session.id]: { ...initial, messagesVersion: 3,
                messageIdsOldestFirst: [first.id, switchEvent.id, failedAttempt.id, waiting.id],
                messagesById: { first, switch: switchEvent, 'failed-attempt': failedAttempt, waiting },
            } } }); });
            expect(hook.getCurrent().at(-1)).toEqual({ event: waiting.event, createdAtMs: 4 });
            const switchEvidence = hook.getCurrent();
            await act(async () => { storage.setState({ sessionMessages: { [session.id]: { ...initial, messagesVersion: 3, messageIdsOldestFirst: [], messagesById: {}, isLoaded: false } } }); });
            expect(hook.getCurrent()).toBe(switchEvidence);
            await act(async () => { storage.setState({ sessionMessages: { [session.id]: { ...initial, messagesVersion: 4, messageIdsOldestFirst: [], messagesById: {}, isLoaded: true } } }); });
            expect(hook.getCurrent()).toEqual([]);
            await hook.unmount();
        } finally { storage.setState(previous); }
    });
    it('refreshes awareness at the canonical runtime freshness boundary without a store update', async () => {
        const previous = storage.getState();
        vi.useFakeTimers();
        vi.setSystemTime(1_000_000);
        const session = createSessionFixture({ id: 'source-awareness-time', active: true, activeAt: nowServerMs(), thinking: true, thinkingAt: nowServerMs(), pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0 });
        try {
            storage.setState({ sessions: { [session.id]: session } });
            const hook = await renderHook(() => useSessionTranscriptSource().useAwareness(), {
                wrapper: (props) => <AppSessionTranscriptSourceProvider sessionId={session.id}>{props.children}</AppSessionTranscriptSourceProvider>,
            });
            const before = hook.getCurrent();
            expect(before).toEqual(projectUiSessionAwareness(session, nowServerMs()));
            await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
            expect(hook.getCurrent()).toEqual(projectUiSessionAwareness(session, nowServerMs()));
            expect(hook.getCurrent()?.operational.primary).not.toBe(before?.operational.primary);
            await hook.unmount();
        } finally { vi.useRealTimers(); storage.setState(previous); }
    });
    it('uses the source interaction for the ChatList root even when the live Session allows sending', async () => {
        const previous = storage.getState();
        const session = createSessionFixture({ id: 'source-read-only-list', active: true });
        const interaction: TranscriptInteraction = { canSendMessages: false, canApprovePermissions: false, canFork: false, permissionDisabledReason: 'readOnly' };
        try {
            storage.setState({ sessions: { [session.id]: session } });
            const hook = await renderHook(() => useChatListRootState({ session, sessionSurfaceKey: 'source-read-only-list' }), {
                wrapper: (props) => <AppSessionTranscriptSourceProvider sessionId={session.id} interaction={interaction}>{props.children}</AppSessionTranscriptSourceProvider>,
            });
            expect(hook.getCurrent().internalProps.interaction).toEqual(interaction);
            await hook.unmount();
        } finally { storage.setState(previous); }
    });
    it('folds Ready emphasis from committed events and preserves it across unrelated transcript chunks', async () => {
        const previous = storage.getState();
        const session = createSessionFixture({ id: 'event-emphasis-source', serverId: getActiveServerSnapshot().serverId,
            active: true, agentState: {} });
        const event = (id: string, seq: number, content: Extract<NormalizedMessage, { role: 'event' }>['content']): NormalizedMessage =>
            ({ id, localId: id, seq, createdAt: seq, isSidechain: false, role: 'event', content });
        try {
            const store = storage.getState();
            store.applySessions([session]);
            store.applyMessages(session.id, [
                event('old-event', 10, { type: 'message', message: 'Earlier event' }),
                event('ready', 20, { type: 'message', message: 'Before authoritative correction' }),
                event('current-event', 30, { type: 'message', message: 'Current event' }),
            ]);
            // Ordinary Ready events are liveness-only. A server correction on an existing event
            // row exercises the path where Ready really participates in the rendered order.
            store.applyMessages(session.id, [{ ...event('ready', 20, { type: 'ready' }), isAuthoritativeUpdate: true }]);
            const oldId = storage.getState().sessionMessages[session.id]!.messageIdsOldestFirst[0]!;
            const hook = await renderHook(() => {
                const source = useSessionTranscriptSource();
                const ids = source.useMessageIdsOldestFirst();
                return source.useEventEmphasis?.(ids, true);
            }, {
                wrapper: props => <AppSessionTranscriptSourceProvider sessionId={session.id} serverId={session.serverId}>{props.children}</AppSessionTranscriptSourceProvider>,
            });
            const initial = hook.getCurrent();
            const { messageIdsOldestFirst, messagesById } = storage.getState().sessionMessages[session.id]!;
            expect(resolveTranscriptEventEmphasisByMessageId({
                messageIdsOldestFirst, messagesById, sessionActive: true,
            })).toEqual({ [oldId]: 'deemphasized' });
            expect(initial).toEqual({ [oldId]: 'deemphasized' });
            for (let i = 0; i < 12; i += 1) {
                await act(async () => {
                    store.applyMessages(session.id, [{ id: `chunk-${i}`, localId: null, seq: 40 + i,
                        createdAt: 40 + i, isSidechain: false, role: 'agent', content: [{ type: 'text', text: 'streamed', uuid: `chunk-${i}`, parentUUID: null }] }]);
                });
                expect(hook.getCurrent()).toBe(initial);
            }
            await act(async () => {
                store.applyMessages(session.id, [event('late-older-event', 5, { type: 'message', message: 'Older page' })]);
            });
            const newestOldId = storage.getState().sessionMessages[session.id]!.messageIdsOldestFirst[0]!;
            expect(hook.getCurrent()).toEqual({ [oldId]: 'deemphasized', [newestOldId]: 'deemphasized' });
            await act(async () => store.resetSessionMessages(session.id));
            expect(hook.getCurrent()).toEqual({});
            await hook.unmount();
        } finally { storage.setState(previous); }
    });

    it('does not notify pending-only consumers for transcript changes when projected counts prove no pending requests', async () => {
        const previous = storage.getState();
        const session = createSessionFixture({ id: 'source-no-pending', active: true, pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0 });
        const first = createToolCallMessageFixture({ id: 'first' });
        const initial = createSessionMessagesFixture({ messageIdsOldestFirst: [first.id], messagesById: { first }, isLoaded: true });
        let renders = 0;
        try {
            storage.setState({ sessions: { [session.id]: session }, sessionMessages: { [session.id]: initial } });
            const hook = await renderHook(() => { renders += 1; return useSessionTranscriptSource().usePendingRequests(); }, {
                wrapper: (props) => <AppSessionTranscriptSourceProvider sessionId={session.id}>{props.children}</AppSessionTranscriptSourceProvider>,
            });
            const before = renders;
            const pending = hook.getCurrent();
            await act(async () => {
                storage.setState({ sessionMessages: { [session.id]: { ...initial, messagesVersion: 1, messagesById: { first: { ...first, seq: 2 } } } } });
            });
            expect(renders).toBe(before);
            expect(hook.getCurrent()).toBe(pending);
            await hook.unmount();
        } finally { storage.setState(previous); }
    });

    it.each([
        { kind: 'permission' as const, tool: 'Bash', field: 'permissionRequests' as const },
        { kind: 'user_action' as const, tool: 'AskUserQuestion', field: 'userActionRequests' as const },
    ])('retains pending-reader locality without projected counts while updating $kind requests', async ({ kind, tool, field }) => {
        const previous = storage.getState();
        const session = createSessionFixture({ id: `source-pending-${kind}`, serverId: getActiveServerSnapshot().serverId,
            active: true, agentState: {} });
        const first: NormalizedMessage = { id: 'first-text', role: 'agent', localId: null, createdAt: 1,
            seq: 1, isSidechain: false, content: [{ type: 'text', text: 'First text', uuid: 'first-text', parentUUID: null }] };
        let renders = 0;
        try {
            storage.getState().applySessions([session]);
            storage.getState().applyMessages(session.id, [first]);
            storage.getState().applyMessagesLoaded(session.id);
            const hook = await renderHook(() => { renders += 1; return useSessionTranscriptSource().usePendingRequests(); }, {
                wrapper: props => <AppSessionTranscriptSourceProvider sessionId={session.id} serverId={session.serverId}>{props.children}</AppSessionTranscriptSourceProvider>,
            });
            const before = renders;
            const empty = hook.getCurrent();
            await act(async () => {
                storage.getState().applyMessages(session.id, [{ ...first, id: 'second-text', seq: 2,
                    content: [{ type: 'text', text: 'Second text', uuid: 'second-text', parentUUID: null }] }]);
                storage.getState().applySessions([{ ...storage.getState().sessions[session.id]!, seq: 2 }]);
            });
            expect(renders).toBe(before);
            expect(hook.getCurrent()).toBe(empty);

            const publishRequest = async (argumentsValue: Readonly<Record<string, unknown>> | null) => {
                await act(async () => {
                    const current = storage.getState().sessions[session.id]!;
                    storage.getState().applySessions([{ ...current, agentStateVersion: current.agentStateVersion + 1,
                        agentState: argumentsValue
                            ? { requests: { request: { tool, kind, arguments: argumentsValue, createdAt: 3 } } }
                            : { requests: {}, completedRequests: { request: { tool, kind, arguments: { value: 'changed' },
                                createdAt: 3, completedAt: 4, status: 'approved' } } } }]);
                });
            };
            await publishRequest({ value: 'first' });
            expect(hook.getCurrent()[field]).toEqual([expect.objectContaining({ id: 'request', kind, arguments: { value: 'first' } })]);
            await publishRequest({ value: 'changed' });
            expect(hook.getCurrent()[field]).toEqual([expect.objectContaining({ id: 'request', kind, arguments: { value: 'changed' } })]);
            await publishRequest(null);
            expect(hook.getCurrent()).toEqual({ permissionRequests: [], userActionRequests: [] });
            await hook.unmount();
        } finally { storage.setState(previous); }
    });

    it('reads transcript-only pending requests through the canonical normalized Session id', async () => {
        const previous = storage.getState();
        const session = createSessionFixture({ id: 'normalized-pending', serverId: getActiveServerSnapshot().serverId,
            active: true, agentState: { requests: { 'normalized-permission': {
                tool: 'Bash', arguments: { command: 'pwd' }, createdAt: 1,
            } } } });
        const toolCall: NormalizedMessage = { id: 'normalized-tool-call', role: 'agent', localId: null,
            createdAt: 1, seq: 1, isSidechain: false, content: [{ type: 'tool-call', id: 'normalized-permission',
                name: 'Bash', input: { command: 'pwd' }, description: null, uuid: 'normalized-tool-call', parentUUID: null }] };
        try {
            storage.getState().applySessions([session]);
            storage.getState().applyMessages(session.id, [toolCall]);
            storage.getState().applyMessagesLoaded(session.id);
            const current = storage.getState().sessions[session.id]!;
            storage.getState().applySessions([{ ...current, agentState: { requests: {} },
                agentStateVersion: current.agentStateVersion + 1 }]);
            expect(storage.getState().sessions[session.id]?.agentState?.requests).toEqual({});
            const hook = await renderHook(() => useSessionTranscriptSource().usePendingRequests(), {
                wrapper: props => <AppSessionTranscriptSourceProvider sessionId={`  ${session.id}  `} serverId={session.serverId}>{props.children}</AppSessionTranscriptSourceProvider>,
            });
            expect(hook.getCurrent().permissionRequests).toEqual([expect.objectContaining({ id: 'normalized-permission' })]);
            await act(async () => {
                storage.getState().applyMessages(session.id, [{ ...toolCall, id: 'normalized-tool-change', seq: 2,
                    content: [{ type: 'tool-call', id: 'normalized-permission', name: 'Bash', input: { command: 'ls' },
                        description: null, uuid: 'normalized-tool-change', parentUUID: null }] }]);
            });
            // Execution details do not rewrite the arguments the permission request captured.
            expect(hook.getCurrent().permissionRequests).toEqual([expect.objectContaining({
                id: 'normalized-permission', arguments: { command: 'pwd' },
            })]);
            await act(async () => {
                storage.getState().applyMessages(session.id, [{ id: 'normalized-tool-result', role: 'agent', localId: null,
                    createdAt: 4, seq: 3, isSidechain: false, content: [{ type: 'tool-result', tool_use_id: 'normalized-permission',
                        content: 'done', is_error: false, uuid: 'normalized-tool-result', parentUUID: null,
                        permissions: { date: 4, result: 'approved' } }] }]);
            });
            expect(hook.getCurrent()).toEqual({ permissionRequests: [], userActionRequests: [] });
            await hook.unmount();
        } finally { storage.setState(previous); }
    });

    it('keeps tool-route data local to tools while preserving nested result routing and completion', async () => {
        const previous = storage.getState();
        const session = createSessionFixture({ id: 'tool-route-locality', serverId: getActiveServerSnapshot().serverId,
            active: true, agentState: {}, pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0 });
        const parentCall: NormalizedMessage = { id: 'parent-call', role: 'agent', localId: null, createdAt: 1,
            seq: 1, isSidechain: false, content: [{ type: 'tool-call', id: 'parent-tool', name: 'Task',
                input: { prompt: 'Check the project' }, description: null, uuid: 'parent-call', parentUUID: null }] };
        const nestedCall: NormalizedMessage = { id: 'nested-call', role: 'agent', localId: null, createdAt: 2,
            seq: 2, isSidechain: true, sidechainId: 'parent-tool', content: [{ type: 'tool-call', id: 'nested-tool', name: 'Bash',
                input: { command: 'pwd' }, description: null, uuid: 'nested-call', parentUUID: null }] };
        try {
            storage.getState().applySessions([session]);
            storage.getState().applyMessages(session.id, [parentCall, nestedCall]);
            storage.getState().applyMessagesLoaded(session.id);
            const parentMessageId = Object.values(storage.getState().sessionMessages[session.id]!.messagesById)
                .find(message => message.kind === 'tool-call' && message.tool.id === 'parent-tool')?.id;
            if (!parentMessageId) throw new Error('The real parent tool must be present');
            const hook = await renderHook(() => ({ toolRoute: useTranscriptSessionCommon().toolRoute,
                parent: useTranscriptMessage(parentMessageId) }), {
                wrapper: props => <AppSessionTranscriptSourceProvider sessionId={session.id} serverId={session.serverId}>{props.children}</AppSessionTranscriptSourceProvider>,
            });
            const readNested = () => {
                const parent = hook.getCurrent().parent;
                if (parent?.kind !== 'tool-call') throw new Error('The real parent tool must be present');
                const nested = parent.children.find(message => message.kind === 'tool-call' && message.tool.id === 'nested-tool');
                if (nested?.kind !== 'tool-call') throw new Error('The real nested tool must be present');
                return nested;
            };
            const routeBefore = resolveTranscriptToolRouteMessageId(readNested(), hook.getCurrent().toolRoute);
            expect(routeBefore).toBe('server:nested-call');
            expect(readNested().tool.state).toBe('running');
            const initial = hook.getCurrent().toolRoute;
            await act(async () => {
                storage.getState().applyMessages(session.id, [{ id: 'ordinary-text', role: 'agent', localId: null,
                    createdAt: 3, seq: 3, isSidechain: false,
                    content: [{ type: 'text', text: 'Progress update', uuid: 'ordinary-text', parentUUID: null }] }]);
            });
            expect(hook.getCurrent().toolRoute).toBe(initial);
            await act(async () => {
                storage.getState().applyMessages(session.id, [{ id: 'nested-result', role: 'agent', localId: null,
                    createdAt: 4, seq: 4, isSidechain: true, sidechainId: 'parent-tool', content: [{ type: 'tool-result',
                        tool_use_id: 'nested-tool', content: 'done', is_error: false, uuid: 'nested-result', parentUUID: null }] }]);
            });
            expect(readNested().tool.state).toBe('completed');
            expect(resolveTranscriptToolRouteMessageId(readNested(), hook.getCurrent().toolRoute)).toBe(routeBefore);
            await hook.unmount();
        } finally { storage.setState(previous); }
    });

    it('notifies only the Script row for ten output updates and five child arrivals in a 200-row transcript', async () => {
        const previous = storage.getState();
        const session = createSessionFixture({ id: 'script-locality', serverId: getActiveServerSnapshot().serverId, active: true });
        const toolCall = (id: string, seq: number, name: string, sidechainId?: string): NormalizedMessage => ({
            id, seq, localId: null, createdAt: seq, role: 'agent', isSidechain: sidechainId !== undefined, sidechainId,
            content: [{ type: 'tool-call', id, name, input: {}, description: null, uuid: id, parentUUID: null }],
        });
        const scriptId = 'running-script';
        try {
            storage.getState().applySessions([session]);
            storage.getState().applyMessages(session.id, [
                toolCall(scriptId, 1, 'Script'),
                ...Array.from({ length: 199 }, (_, index) => toolCall(`sibling-${index}`, index + 2, 'Bash')),
            ]);
            storage.getState().applyMessagesLoaded(session.id);
            const stored = storage.getState().sessionMessages[session.id]!;
            const rows = stored.messageIdsOldestFirst;
            const parentId = rows.find(id => {
                const message = stored.messagesById[id];
                return message?.kind === 'tool-call' && message.tool.id === scriptId;
            })!;
            expect(rows).toHaveLength(200);
            expect(parentId).toBeDefined();
            const renders = new Map<string, number>();
            function Reader({ id }: { id: string }) {
                const row = useTranscriptMessage(id);
                renders.set(id, (renders.get(id) ?? 0) + 1);
                if (row?.kind !== 'tool-call' || row.tool.id !== scriptId) return null;
                return <Text testID="script-child-count">{row.children.length}</Text>;
            }
            const screen = await renderScreen(
                <AppSessionTranscriptSourceProvider sessionId={session.id} serverId={session.serverId}>
                    {rows.map(id => <Reader key={id} id={id} />)}
                </AppSessionTranscriptSourceProvider>,
            );
            renders.clear();
            for (let i = 0; i < 10; i++) {
                const id = `output-${i}`;
                await act(async () => {
                    storage.getState().applyMessages(session.id, [{ id, seq: 201 + i, localId: null,
                        createdAt: 201 + i, role: 'agent', isSidechain: true, sidechainId: scriptId,
                        content: [{ type: 'text', text: `output ${i}`, uuid: id, parentUUID: null }] }]);
                });
            }
            for (let i = 0; i < 5; i++) {
                await act(async () => {
                    storage.getState().applyMessages(session.id, [toolCall(`child-${i}`, 211 + i, 'Bash', scriptId)]);
                });
            }
            expect(renders).toEqual(new Map([[parentId, 15]]));
            const parent = storage.getState().sessionMessages[session.id]?.messagesById[parentId];
            expect(parent?.kind === 'tool-call' && parent.children.filter(child => child.kind === 'tool-call')).toHaveLength(5);
            await screen.unmount();
        } finally { storage.setState(previous); }
    });

    it('keeps a mounted message reader valid when its row moves between current and ancestor provenance', async () => {
        const previous = storage.getState();
        const own = createToolCallMessageFixture({ id: 'shared-id', seq: 1 });
        const ancestor = createToolCallMessageFixture({ id: 'shared-id', seq: 2 });
        try {
            storage.setState({
                sessionMessages: {
                    child: createSessionMessagesFixture({ messageIdsOldestFirst: [own.id], messagesById: { [own.id]: own }, isLoaded: true }),
                    ancestor: createSessionMessagesFixture({ messageIdsOldestFirst: [ancestor.id], messagesById: { [ancestor.id]: ancestor }, isLoaded: true }),
                },
            });
            const hook = await renderHook((props: { origin: string }) => useTranscriptMessage('shared-id', props.origin), {
                initialProps: { origin: 'child' },
                wrapper: (props) => <AppSessionTranscriptSourceProvider sessionId="child">{props.children}</AppSessionTranscriptSourceProvider>,
            });
            expect(hook.getCurrent()).toBe(own);
            await hook.rerender({ origin: 'ancestor' });
            expect(hook.getCurrent()).toBe(ancestor);
            await hook.rerender({ origin: 'child' });
            expect(hook.getCurrent()).toBe(own);
            await hook.unmount();
        } finally { storage.setState(previous); }
    });
    it('keeps mixed-group readers valid and ordered as current and ancestor provenance changes', async () => {
        const previous = storage.getState();
        const own = createToolCallMessageFixture({ id: 'group-id', seq: 1 });
        const ancestor = createToolCallMessageFixture({ id: 'group-id', seq: 2 });
        try {
            storage.setState({ sessionMessages: {
                'group-child': createSessionMessagesFixture({ messageIdsOldestFirst: [own.id], messagesById: { [own.id]: own }, isLoaded: true }),
                'group-ancestor': createSessionMessagesFixture({ messageIdsOldestFirst: [ancestor.id], messagesById: { [ancestor.id]: ancestor }, isLoaded: true }),
            } });
            const childRef = { sessionId: 'group-child', messageId: own.id };
            const ancestorRef = { sessionId: 'group-ancestor', messageId: ancestor.id };
            const hook = await renderHook((refs: readonly typeof childRef[]) => useTranscriptMessagesByRefs(refs), {
                initialProps: [childRef],
                wrapper: (props) => <AppSessionTranscriptSourceProvider sessionId="group-child">{props.children}</AppSessionTranscriptSourceProvider>,
            });
            expect(hook.getCurrent()).toEqual([own]);
            await hook.rerender([ancestorRef]);
            expect(hook.getCurrent()).toEqual([ancestor]);
            await hook.rerender([ancestorRef, childRef]);
            expect(hook.getCurrent()).toEqual([ancestor, own]);
            const unchanged = hook.getCurrent();
            await hook.rerender([{ ...ancestorRef }, { ...childRef }]);
            expect(hook.getCurrent()).toBe(unchanged);
            await hook.rerender([childRef, ancestorRef]);
            expect(hook.getCurrent()).toEqual([own, ancestor]);
            await hook.unmount();
        } finally { storage.setState(previous); }
    });
    it('disables transcript navigation for a frame while retaining session actions', async () => {
        const hook = await renderHook(() => useSessionTranscriptSource(), {
            wrapper: (props) => <AppSessionTranscriptSourceProvider sessionId="embedded" navigation="none">{props.children}</AppSessionTranscriptSourceProvider>,
        });
        expect(hook.getCurrent().navigate).toBeNull();
        expect(hook.getCurrent().actions).not.toBeNull();
        expect(routerPush).not.toHaveBeenCalled();
        await hook.unmount();
    });

    it('lets a read-only side question page its own history while withholding session actions', async () => {
        const loadOlder = vi.fn(async () => ({ status: 'loaded' as const, loaded: 2, hasMore: false }));
        const hook = await renderHook(() => useSessionTranscriptSource(), {
            wrapper: props => <AppSessionTranscriptSourceProvider sessionId="embedded" readOnly loadOlder={loadOlder}>{props.children}</AppSessionTranscriptSourceProvider>,
        });
        try {
            const source = hook.getCurrent();
            expect(source.actions).toBeNull();
            expect(source.loadSidechain).toBeNull();
            expect(source.history.loadTargetWindow).toBeNull();
            await expect(source.history.loadOlder?.()).resolves.toMatchObject({ status: 'loaded', hasMore: false });
            expect(loadOlder).toHaveBeenCalledOnce();
        } finally { await hook.unmount(); }
    });

    it('keeps paired and nested presentation roots bound to their own session', async () => {
        const seen: Record<string, string> = {};
        function Probe(props: { name: string }) {
            seen[props.name] = useSessionTranscriptSource().sessionId;
            return null;
        }
        const screen = await renderScreen(<>
            <AppSessionTranscriptSourceProvider sessionId="primary" serverId="home-a">
                <Probe name="primary" />
                <AppSessionTranscriptSourceProvider sessionId="chain" serverId="home-a">
                    <Probe name="chain" />
                </AppSessionTranscriptSourceProvider>
            </AppSessionTranscriptSourceProvider>
            <AppSessionTranscriptSourceProvider sessionId="embedded" serverId="home-b">
                <Probe name="embedded" />
            </AppSessionTranscriptSourceProvider>
        </>);
        expect(seen).toEqual({ primary: 'primary', chain: 'chain', embedded: 'embedded' });
        await screen.unmount();
    });

    it('keeps the source and unrelated row identity stable across interaction changes and a real-store append', async () => {
        const previous = storage.getState();
        const session = createSessionFixture({ id: 'source-session', serverId: 'source-home', active: true });
        const first = createToolCallMessageFixture({ id: 'first' });
        const second = createToolCallMessageFixture({ id: 'second' });
        const initial = createSessionMessagesFixture({ messageIdsOldestFirst: [first.id], messagesById: { first }, isLoaded: true });
        const allowed: TranscriptInteraction = { canSendMessages: true, canApprovePermissions: true };
        const denied: TranscriptInteraction = { canSendMessages: false, canApprovePermissions: false };
        let current: SessionTranscriptSource | null = null;
        let rowRenders = 0;
        function ContextProbe() { current = useSessionTranscriptSource(); return null; }
        const RowProbe = React.memo(function RowProbe() { rowRenders += 1; const source = useSessionTranscriptSource(); expect(source.useMessage('first')).toBe(first); return null; });
        function InteractionProbe() { const source = useSessionTranscriptSource(); return <React.Fragment>{String(source.useInteraction().canApprovePermissions)}</React.Fragment>; }
        const body = <><ContextProbe /><RowProbe /><InteractionProbe /></>;
        try {
            storage.setState({ sessions: { [session.id]: session }, sessionMessages: { [session.id]: initial } });
            const screen = await renderScreen(<AppSessionTranscriptSourceProvider sessionId={session.id} serverId={session.serverId} interaction={allowed}>{body}</AppSessionTranscriptSourceProvider>);
            const before = current;
            const beforeRowRenders = rowRenders;
            await screen.update(<AppSessionTranscriptSourceProvider sessionId={session.id} serverId={session.serverId} interaction={denied}>{body}</AppSessionTranscriptSourceProvider>);
            expect(current).toBe(before);
            await act(async () => { storage.setState({ sessionMessages: { [session.id]: { ...initial, messagesVersion: 1, messageIdsOldestFirst: ['first', 'second'], messagesById: { first, second } } } }); });
            expect(current).toBe(before);
            expect(rowRenders).toBe(beforeRowRenders);
            await screen.unmount();
        } finally { storage.setState(previous); }
    });

    it('projects canonical pending requests and delivers the Companion answer through the shared app action owner', async () => {
        const previous = storage.getState();
        const message = createToolCallMessageFixture({ id: 'pending-tool', tool: { name: 'Bash', state: 'running', input: { command: 'pwd' }, createdAt: 1, startedAt: 1, completedAt: null, description: null, permission: { id: 'permission', status: 'pending' } } });
        const serverId = getActiveServerSnapshot().serverId;
        const session = createSessionFixture({
            id: 'source-pending', serverId, active: true,
            metadata: { path: '/project', host: 'tester.local', homeDir: '/Users/tester', machineId: 'machine-1', flavor: 'claude' },
            agentState: { requests: { permission: { tool: 'Bash', arguments: { command: 'pwd' }, createdAt: 1, turnId: 'pending-turn' } } },
        });
        publishHomeSession(session);
        function Companion() {
            const controller = useSessionCompanionController({ sessionId: session.id, serverId, openFullSurface: routerPush });
            // This mounted selection is component input, not a replacement for
            // the real preference, pending-request, or permission-answer owners.
            return <SessionCompanionContent
                session={session} serverId={serverId}
                controller={{ ...controller, preference: { ...controller.preference, items: [SESSION_SUMMARY_COMPANION_ITEM] } }}
                boardBinding={null}
            />;
        }
        try {
            storage.setState({ sessions: { [session.id]: session }, sessionMessages: { [session.id]: createSessionMessagesFixture({ messageIdsOldestFirst: [message.id], messagesById: { [message.id]: message }, isLoaded: true }) } });
            // The Home-scoped row the prompt card's footer reads its interaction from, as the real producer writes it.
            storage.getState().applySessions([session]);
            const hook = await renderHook(() => useSessionTranscriptSource().usePendingRequests(), { wrapper: (props) => <AppSessionTranscriptSourceProvider sessionId={session.id}>{props.children}</AppSessionTranscriptSourceProvider> });
            expect(hook.getCurrent()).toEqual(listPendingRequestListsFromSession(session, [message]));
            const screen = await renderScreen(<AppSessionTranscriptSourceProvider sessionId={session.id} serverId={serverId}>
                <Companion />
            </AppSessionTranscriptSourceProvider>);
            // The Companion draws the chat tray's own prompt card and answers through its footer.
            expect(screen.findByTestId('session-companion-content-summary-allow')).toBeNull();
            expect(screen.findByTestId('permission-prompt-card')).not.toBeNull();
            await screen.pressByTestIdAsync('permission-footer.allow');
            expect(sessionRpcTransport).toHaveBeenCalledWith(expect.objectContaining({
                sessionId: session.id, method: RPC_METHODS.SESSION_PERMISSION_RESPOND,
                payload: expect.objectContaining({ id: 'permission', turnId: 'pending-turn', approved: true }),
            }));
            // Delivery is not the host's updated pending-request projection.
            expect(screen.findByTestId('session-companion-content-summary-ask')).not.toBeNull();
            await act(async () => { storage.getState().applySessions([{
                // A loaded pending tool remains evidence until the host covers
                // that exact request with its canonical completion fact.
                ...session, agentState: { requests: {}, completedRequests: { permission: {
                    tool: 'Bash', arguments: { command: 'pwd' }, createdAt: 1, completedAt: 2, status: 'approved',
                } } }, agentStateVersion: session.agentStateVersion + 1,
                updatedAt: session.updatedAt + 1,
            }]); });
            expect(hook.getCurrent()).toEqual({ permissionRequests: [], userActionRequests: [] });
            expect(screen.findByTestId('session-companion-content-summary-ask')).toBeNull();
            expect(screen.findByTestId('permission-prompt-card')).toBeNull();
            await hook.unmount();
            await screen.unmount();
        } finally { storage.setState(previous); }
    });

    it('changes real-store edit permission mode only after a delivered approval', async () => {
        const previous = storage.getState();
        const session = createSessionFixture({ id: 'source-edit-mode', serverId: home.serverId, active: true, permissionMode: 'default' });
        publishHomeSession(session);
        try {
            storage.setState({ sessions: { [session.id]: session } });
            const hook = await renderHook(() => useSessionTranscriptSource(), {
                wrapper: (props) => <AppSessionTranscriptSourceProvider sessionId={session.id} serverId={home.serverId}>{props.children}</AppSessionTranscriptSourceProvider>,
            });
            const actions = hook.getCurrent().actions;
            if (!actions) throw new Error('live app source must expose actions');
            sessionRpcTransport.mockImplementation(async ({ method }) => {
                if (method === RPC_METHODS.SESSION_PERMISSION_RESPOND) throw new Error('transport unavailable');
            });
            await expect(actions.respondToPermission({ id: 'edit-request', approved: true, mode: 'acceptEdits' })).rejects.toThrow('transport unavailable');
            expect(storage.getState().sessions[session.id]?.permissionMode).toBe('default');

            sessionRpcTransport.mockResolvedValue(undefined);
            await act(async () => { await actions.respondToPermission({ id: 'edit-request', approved: true, mode: 'acceptEdits' }); });
            expect(storage.getState().sessions[session.id]?.permissionMode).toBe('safe-yolo');
            expect(sessionRpcTransport).toHaveBeenCalledWith(expect.objectContaining({
                sessionId: session.id, method: RPC_METHODS.SESSION_PERMISSION_RESPOND,
                payload: expect.objectContaining({ id: 'edit-request', approved: true, mode: 'acceptEdits' }),
            }));
            await hook.unmount();
        } finally { storage.setState(previous); }
    });

    it('delivers the standalone Companion answer through its exact Session action owner without transcript context', async () => {
        const previous = storage.getState();
        const serverId = getActiveServerSnapshot().serverId;
        const session = createSessionFixture({
            id: 'standalone-companion-permission', serverId, active: true,
            metadata: { path: '/project', host: 'tester.local', homeDir: '/Users/tester', machineId: 'machine-1', flavor: 'claude' },
            agentState: { requests: { permission: { tool: 'Bash', arguments: { command: 'pwd' }, createdAt: 1, turnId: 'standalone-turn' } } },
        });
        publishHomeSession(session);
        try {
            storage.setState({ sessions: { [session.id]: session }, profileScope: { serverId, accountId: sessionAccountId } });
            storage.getState().applySessions([session]);
            const controller = await renderHook(() => useSessionCompanionController({ sessionId: session.id, serverId, openFullSurface: routerPush }));
            await act(async () => { expect(controller.getCurrent().show()).not.toBeNull(); });
            await controller.unmount();
            // Deliberately no transcript provider: the standalone surface binds
            // the shared app action owner directly to its exact Session.
            const credentials = await TokenStorage.getCredentialsForServerUrl(home.homes.session.serverUrl);
            if (!credentials) throw new Error('Companion fixture requires its served Home credentials');
            const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><AppPaneProvider><SessionCompanionScreen
                sessionId={session.id} address={{ sessionId: session.id, serverId }}
                onRevealBoardItem={routerPush} onRequestClose={routerPush}
            /></AppPaneProvider></InjectedAuthProvider>);
            // The Companion draws the chat tray's own prompt card and answers through its footer.
            expect(screen.findByTestId('session-companion-content-summary-allow')).toBeNull();
            expect(screen.findByTestId('permission-prompt-card')).not.toBeNull();
            await screen.pressByTestIdAsync('permission-footer.allow');
            expect(sessionRpcTransport).toHaveBeenCalledWith(expect.objectContaining({
                sessionId: session.id, method: RPC_METHODS.SESSION_PERMISSION_RESPOND,
                payload: expect.objectContaining({ id: 'permission', turnId: 'standalone-turn', approved: true }),
            }));
            // The standalone page shows the projected ask above the personal items until the Session withdraws it.
            expect(screen.findByTestId('session-companion-content-overview-ask')).not.toBeNull();
            await act(async () => { storage.getState().applySessions([{
                ...session, agentState: { requests: {} }, agentStateVersion: session.agentStateVersion + 1,
                updatedAt: session.updatedAt + 1,
            }]); });
            expect(screen.findByTestId('session-companion-content-overview-ask')).toBeNull();
            expect(screen.findByTestId('permission-prompt-card')).toBeNull();
            await screen.unmount();
        } finally { storage.setState(previous); }
    });

    it.each([
        { flavor: 'claude', modeAfterStop: 'read-only' },
        { flavor: 'codex', modeAfterStop: 'acceptEdits' },
    ] as const)('preserves $flavor stop permission policy in the real store', async ({ flavor, modeAfterStop }) => {
        const previous = storage.getState();
        const session = createSessionFixture({
            id: `source-stop-${flavor}`, serverId: home.serverId, active: true, permissionMode: 'acceptEdits',
            metadata: { path: '/project', host: 'tester.local', homeDir: '/Users/tester', machineId: 'machine-1', flavor },
        });
        publishHomeSession(session);
        try {
            storage.setState({ sessions: { [session.id]: session } });
            const hook = await renderHook(() => useSessionTranscriptSource(), {
                wrapper: (props) => <AppSessionTranscriptSourceProvider sessionId={session.id} serverId={home.serverId}>{props.children}</AppSessionTranscriptSourceProvider>,
            });
            const actions = hook.getCurrent().actions;
            if (!actions) throw new Error('live app source must expose actions');
            await act(async () => { await actions.respondToPermission({ id: 'stop-request', approved: false, decision: 'abort' }); });
            expect(storage.getState().sessions[session.id]?.permissionMode).toBe(modeAfterStop);
            expect(sessionRpcTransport.mock.calls.map(([request]) => request.method))
                .toEqual([RPC_METHODS.SESSION_PERMISSION_RESPOND, 'abort']);
            await hook.unmount();
        } finally { storage.setState(previous); }
    });

    it.each([
        { presentationAllowsInspection: false, ancestorAllowsInspection: true },
        { presentationAllowsInspection: true, ancestorAllowsInspection: false },
        { presentationAllowsInspection: true, ancestorAllowsInspection: true },
    ])('makes inherited app rows inspect-only without losing the ancestor dataset or authorship ($presentationAllowsInspection/$ancestorAllowsInspection)', async ({ presentationAllowsInspection, ancestorAllowsInspection }) => {
        const previous = storage.getState();
        const serverId = getActiveServerSnapshot().serverId;
        const viewerScope = { serverId, accountId: 'viewer-account' };
        const ancestor = createSessionFixture({ id: 'ancestor', serverId, active: true, hasOtherNamedCollaborator: true, access: createSessionAccessFixture('owner', { readTranscript: ancestorAllowsInspection }) });
        const child = createSessionFixture({ id: 'child', serverId, active: true, hasOtherNamedCollaborator: false });
        const inheritedMessage = createToolCallMessageFixture({ id: 'inherited-message' });
        try {
            storage.setState({
                sessions: { ancestor, child }, profileScope: viewerScope,
                sessionListRowsByServerId: { [serverId]: {
                    ancestor: createSessionListRenderableSessionFixture({ id: ancestor.id, active: true, access: ancestor.access, hasOtherNamedCollaborator: ancestor.hasOtherNamedCollaborator }),
                    child: createSessionListRenderableSessionFixture({ id: child.id, active: true, access: child.access, hasOtherNamedCollaborator: child.hasOtherNamedCollaborator }),
                } },
                sessionMessages: { ancestor: createSessionMessagesFixture({
                    messageIdsOldestFirst: [inheritedMessage.id], messagesById: { [inheritedMessage.id]: inheritedMessage }, isLoaded: true,
                }) },
            });
            const hook = await renderHook(() => {
                const source = useSessionTranscriptSource();
                return { source, interaction: source.useInteraction(), authorship: source.useAuthorship(), message: source.useMessage(inheritedMessage.id) };
            }, { wrapper: (props) => <AppSessionTranscriptSourceProvider sessionId={child.id} serverId={serverId} interaction={{ canSendMessages: true, canApprovePermissions: true, canOpenFiles: presentationAllowsInspection, canPreviewMedia: presentationAllowsInspection }}>
                <TranscriptOriginSourceProvider originSessionId={ancestor.id} readOnly>{props.children}</TranscriptOriginSourceProvider>
            </AppSessionTranscriptSourceProvider> });
            const { source, interaction, authorship, message } = hook.getCurrent();
            expect(source.kind).toBe('app');
            expect(source.sessionId).toBe(ancestor.id);
            expect(source.serverId).toBe(serverId);
            expect(message).toBe(inheritedMessage);
            expect(authorship).toEqual({ viewerScope, hasOtherNamedCollaborator: true });
            expect(interaction).toMatchObject({ canSendMessages: false, canApprovePermissions: false, canOpenFiles: presentationAllowsInspection && ancestorAllowsInspection, canPreviewMedia: presentationAllowsInspection && ancestorAllowsInspection, permissionDisabledReason: 'readOnly' });
            expect(source.actions).toBeNull();
            expect(source.navigate).toBeNull();
            expect(source.history.loadOlder).toBeNull();
            expect(source.history.loadTargetWindow).toBeNull();
            expect(source.loadSidechain).toBeNull();
            await hook.unmount();
        } finally { storage.setState(previous); }
    });

    it('jumps within the exact current Session without pushing a duplicate destination', async () => {
        const sessionId = 'source-jump';
        const serverId = 'home-a';
        const hook = await renderHook(() => useSessionTranscriptSource(), {
            wrapper: (props) => <AppSessionTranscriptSourceProvider sessionId={sessionId} serverId={serverId}>{props.children}</AppSessionTranscriptSourceProvider>,
        });
        const navigate = hook.getCurrent().navigate;
        if (!navigate) throw new Error('live app source must expose navigation');
        await act(async () => { navigate(buildScopedSessionRouteHref({ sessionId, serverId, query: { jumpSeq: 42 } })); });
        expect(routerSetParams).toHaveBeenCalledWith({ jumpSeq: '42' });
        expect(routerPush).not.toHaveBeenCalled();

        const destinations = [
            buildScopedSessionRouteHref({ sessionId: 'another-session', serverId, query: { jumpSeq: 42 } }),
            buildScopedSessionRouteHref({ sessionId, serverId: 'home-b', query: { jumpSeq: 42 } }),
            buildScopedSessionRouteHref({ sessionId, serverId, suffix: '/file', query: { path: '/project/file.ts' } }),
        ];
        await act(async () => { for (const href of destinations) navigate(href); });
        expect(routerPush.mock.calls.map(([href]) => href)).toEqual(destinations);
        expect(routerSetParams).toHaveBeenCalledTimes(1);
        await hook.unmount();
    });
});
