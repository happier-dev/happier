import * as React from 'react';
import { act } from 'react-test-renderer';
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createReducer } from '@happier-dev/session-core/reducer';
import { DEFAULT_HOME_ATMOSPHERE } from '@happier-dev/protocol/account/settings/accountSettings';

import {
    createMachineFixture,
    createSessionAccessFixture,
    createSessionFixture,
    createSessionListRenderableSessionFixture,
    renderHook,
    renderScreen,
    standardCleanup,
} from '@/dev/testkit';
import { dismissDropdownMenu, openDropdownMenu } from '@/dev/testkit/harness/dropdownMenuHarness';
import { observeStorageSubscriptionDeliveries } from '@/dev/testkit/performance/storageSubscriptionCensus';
import { getActiveServerSnapshot, removeServerProfile, setActiveServerId } from '@/sync/domains/server/serverProfiles';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';
import { markChangedStorageKeys } from '@/sync/domains/state/storageSubscriptions';
import { buildSessionListRenderableFromSession, type SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { Session } from '@/sync/domains/state/storageTypes';
import { BoardCardView } from '@/components/boards/cards/BoardCardView';
import type { BoardCard } from '@/components/boards/model/boardCards';
import { useDestinationInstanceTabPresentations } from '@/components/appShell/workspace/titleBar/useDestinationInstanceTabPresentations';
import { pictureStore } from '@/components/atmosphere/pictureStore.web';
import { useAtmosphere } from '@/components/atmosphere/useAtmosphere';
import {
    useSessionDisplayNameProjections,
    useSessionDisplayNameSource,
    useSessionForkSupportSource,
    useSessionInteractionSource,
    useSessionListPreferredMetadata,
    useSessionListRenderable,
    useSessionListRenderableWithServerScope,
    useSessionReferenceTarget,
    useSessionRpcAvailabilityState,
    useSessionUsage,
    useSessionWorkspacePath,
} from '@/sync/store/hooks';

const pictureAccountScope = { serverId: 'home-a', accountId: 'account-a' };

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});
vi.mock('@/components/atmosphere/pictureStore', async () => import('@/components/atmosphere/pictureStore.web'));
vi.mock('@/sync/sync', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/sync/sync')>();
    return {
        ...original,
        sync: {
            ...original.sync,
            hydrateSessionListRows: async () => undefined,
        },
    };
});

const initialStorageState = storage.getInitialState();
const createdServerIds: string[] = [];
const originalServerId = getActiveServerSnapshot().serverId;

afterEach(async () => {
    await standardCleanup();
    vi.restoreAllMocks();
    storage.setState(initialStorageState, true);
    for (const id of createdServerIds.splice(0)) {
        try {
            await removeServerProfile(id);
        } catch {
            // ignore already-removed server profile
        }
    }
    if (originalServerId) {
        try {
            await setActiveServerId(originalServerId);
        } catch {
            // ignore if original server is no longer present
        }
    }
});

function makeUsage(contextSize: number) {
    return {
        inputTokens: contextSize,
        outputTokens: 10,
        cacheCreation: 0,
        cacheRead: 0,
        contextSize,
        contextSnapshot: {
            v: 1 as const,
            modelId: 'gpt-5.4',
            usedTokens: contextSize,
            windowTokens: 200_000,
            totalProcessedTokens: contextSize,
            baselineTokens: null,
            isAutoCompactEnabled: null,
            categories: null,
            observedAtMs: 1_000 + contextSize,
            source: 'provider_turn' as const,
        },
        contextSnapshotStale: false,
        timestamp: 1_000 + contextSize,
    };
}

function makeMessagesRecord(latestUsage: ReturnType<typeof makeUsage> | null, version = 1) {
    const reducerState = createReducer();
    if (latestUsage) {
        reducerState.latestUsage = latestUsage;
    }
    return {
        messageIdsOldestFirst: [],
        messagesById: {},
        messagesMap: {},
        reducerState,
        latestThinkingMessageId: null,
        latestThinkingMessageActivityAtMs: null,
        messagesVersion: version,
        isLoaded: true,
    };
}

function makeSessionCard(serverId: string, sessionId: string, title: string): BoardCard {
    return {
        key: `session:${serverId}:${sessionId}`,
        ref: { kind: 'session', qualifiedId: { serverId, id: sessionId } },
        picked: true,
        availability: 'ready',
        title,
        status: { state: 'idle', attentionType: null, bucket: 'idle', tone: 'neutral', word: 'Idle' },
        body: { kind: 'session', serverId, sessionId },
    };
}

function makeTaskCardWithLinkedSession(serverId: string, taskId: string, sessionId: string): BoardCard {
    return {
        key: `task:${serverId}:${taskId}`,
        ref: { kind: 'task', pluginId: 'com.acme.tasks', qualifiedId: { serverId, id: taskId } },
        picked: true,
        availability: 'ready',
        title: `Task ${taskId}`,
        status: { state: 'working', attentionType: null, bucket: 'working', tone: 'neutral', word: 'In progress' },
        body: {
            kind: 'task',
            item: {
                title: `Task ${taskId}`,
                category: 'started',
                categoryLabel: 'In progress',
                linkedSessions: [{ serverId, sessionId }],
            },
        },
    };
}

describe('W17 UI session leaf subscription locality cost contracts', () => {
    it.each([1, 20])(
        'keeps all canonical single-session hooks at 0 deliveries and 0 renders across %i unrelated same-Home streaming sessions while delivering every real target update',
        async (unrelatedCount) => {
            const home = await upsertAndActivateServer({ serverUrl: `https://w17-hooks-${unrelatedCount}.example.test` });
            createdServerIds.push(home.id);
            await setActiveServerId(home.id);
            const serverId = home.id;
            const now = Date.now();

            const TARGET_ID = 's-target';
            const TARGET_SECOND_ID = 's-target-2';
            const TARGET_UNQUALIFIED_ID = 's-target-unqualified';
            const machine = createMachineFixture({
                id: 'machine-w17',
                active: true,
                activeAt: now,
                metadata: {
                    ...createMachineFixture().metadata!,
                    host: 'devbox-w17',
                    homeDir: '/Users/dev',
                },
            });

            const targetSession: Session = createSessionFixture({
                id: TARGET_ID,
                serverId,
                active: true,
                activeAt: now,
                access: createSessionAccessFixture('owner', { approveRuntimePermissions: true }),
                latestUsage: makeUsage(100),
                metadata: {
                    name: 'Target Primary',
                    path: '/Users/dev/repo-initial',
                    host: 'devbox-w17',
                    homeDir: '/Users/dev',
                    machineId: machine.id,
                },
            });
            const targetRow = createSessionListRenderableSessionFixture({
                id: TARGET_ID,
                active: true,
                activeAt: now,
                access: targetSession.access,
                metadata: {
                    name: 'Target Primary',
                    path: '/Users/dev/repo-initial',
                    host: 'devbox-w17',
                    homeDir: '/Users/dev',
                    machineId: machine.id,
                },
            });
            const targetSecondRow = createSessionListRenderableSessionFixture({
                id: TARGET_SECOND_ID,
                active: true,
                activeAt: now,
                metadata: { name: 'Target Second', path: '/Users/dev/repo-second', host: 'devbox-w17' },
            });
            const targetUnqualifiedRow = createSessionListRenderableSessionFixture({
                id: TARGET_UNQUALIFIED_ID,
                active: true,
                activeAt: now,
                metadata: { name: 'Target Unqualified', path: '/Users/dev/repo-unqualified', host: 'devbox-w17' },
            });

            const sessionsMap: Record<string, Session> = {
                [TARGET_ID]: targetSession,
            };
            const rowsMap: Record<string, SessionListRenderableSession> = {
                [TARGET_ID]: targetRow,
                [TARGET_SECOND_ID]: targetSecondRow,
                [TARGET_UNQUALIFIED_ID]: targetUnqualifiedRow,
            };
            const messagesMap: Record<string, ReturnType<typeof makeMessagesRecord>> = {
                [TARGET_ID]: makeMessagesRecord(makeUsage(120), 1),
            };
            const unrelatedIds: string[] = [];
            for (let i = 0; i < unrelatedCount; i += 1) {
                const otherId = `s-other-${i}`;
                unrelatedIds.push(otherId);
                sessionsMap[otherId] = createSessionFixture({
                    id: otherId,
                    serverId,
                    active: true,
                    activeAt: now,
                    latestUsage: makeUsage(50),
                    metadata: { name: `Other ${i}`, path: `/Users/dev/other-${i}`, host: 'devbox-w17', machineId: machine.id },
                });
                rowsMap[otherId] = createSessionListRenderableSessionFixture({
                    id: otherId,
                    active: true,
                    activeAt: now,
                    metadata: { name: `Other ${i}`, path: `/Users/dev/other-${i}`, host: 'devbox-w17', machineId: machine.id },
                });
                messagesMap[otherId] = makeMessagesRecord(makeUsage(60), 1);
            }

            storage.setState({
                isDataReady: true,
                sessions: sessionsMap,
                sessionMessages: messagesMap as any,
                machines: { [machine.id]: machine },
                sessionListRowsByServerId: { [serverId]: rowsMap },
                ordinarySessionListMembershipByServerId: {
                    [serverId]: [TARGET_ID, TARGET_SECOND_ID, TARGET_UNQUALIFIED_ID, ...unrelatedIds],
                },
                sessionListIndexByServerId: {
                    [serverId]: Object.keys(rowsMap).map((sessionId) => ({
                        type: 'session' as const,
                        serverId,
                        sessionId,
                        serverName: 'Home W17',
                    })),
                },
                concurrentSessionListCacheByServerId: {
                    [serverId]: { serverName: 'Home W17' },
                },
                sessionArchiveOperations: { [serverId]: {} },
                deletedSessionIds: {},
            });

            const displayAddresses = [
                { sessionId: TARGET_ID, serverId },
                { sessionId: TARGET_SECOND_ID, serverId },
            ] as const;
            const projectTitle = (source: ReturnType<typeof useSessionDisplayNameSource>) =>
                (source?.metadata && 'name' in source.metadata ? source.metadata.name : null) ?? null;

            let renders = 0;
            const delivery = observeStorageSubscriptionDeliveries();
            const hook = await renderHook(() => {
                renders += 1;
                return {
                    displayProjections: useSessionDisplayNameProjections(displayAddresses, projectTitle),
                    displayQualified: useSessionDisplayNameSource(TARGET_ID, serverId),
                    displayUnqualified: useSessionDisplayNameSource(TARGET_UNQUALIFIED_ID, null),
                    renderableActive: useSessionListRenderable(TARGET_ID),
                    renderableScoped: useSessionListRenderableWithServerScope(serverId, TARGET_ID),
                    interaction: useSessionInteractionSource(TARGET_ID, serverId),
                    usageExact: useSessionUsage(TARGET_ID, { serverId }),
                    usageBare: useSessionUsage(TARGET_ID),
                    rpcAvailability: useSessionRpcAvailabilityState(TARGET_ID, serverId),
                    referenceTarget: useSessionReferenceTarget(TARGET_ID, serverId),
                    forkSupport: useSessionForkSupportSource(TARGET_ID, serverId),
                    preferredMetadata: useSessionListPreferredMetadata({ serverId, sessionId: TARGET_ID }),
                    workspacePath: useSessionWorkspacePath(TARGET_ID, serverId),
                };
            });

            try {
                expect(hook.getCurrent().displayProjections).toEqual(['Target Primary', 'Target Second']);
                expect((hook.getCurrent().displayQualified?.metadata as { name?: string } | null)?.name).toBe('Target Primary');
                expect((hook.getCurrent().displayUnqualified?.metadata as { name?: string } | null)?.name).toBe('Target Unqualified');
                expect(hook.getCurrent().renderableActive?.id).toBe(TARGET_ID);
                expect(hook.getCurrent().renderableScoped?.id).toBe(TARGET_ID);
                expect(hook.getCurrent().interaction?.active).toBe(true);
                expect(hook.getCurrent().usageExact?.contextSize).toBe(120);
                expect(hook.getCurrent().usageBare?.contextSize).toBe(120);
                expect(hook.getCurrent().rpcAvailability).toEqual({ sessionExists: true, sessionRpcAvailable: true });
                expect(hook.getCurrent().referenceTarget.deleted).toBe(false);
                expect((hook.getCurrent().referenceTarget.metadata as { name?: string } | null)?.name).toBe('Target Primary');
                expect((hook.getCurrent().forkSupport?.metadata as { path?: string } | null)?.path).toBe('/Users/dev/repo-initial');
                expect(hook.getCurrent().preferredMetadata?.name).toBe('Target Primary');
                expect(hook.getCurrent().workspacePath).toBe('/Users/dev/repo-initial');

                // Phase 1: Stream mutations to every unrelated session on the SAME Home -> 0 deliveries, 0 renders.
                delivery.reset();
                const rendersBeforeUnrelated = renders;
                for (let i = 0; i < unrelatedIds.length; i += 1) {
                    const otherId = unrelatedIds[i]!;
                    await act(async () => {
                        const prev = storage.getState();
                        const prevHomeRows = prev.sessionListRowsByServerId[serverId]!;
                        const nextHomeRows = markChangedStorageKeys(
                            {
                                ...prevHomeRows,
                                [otherId]: {
                                    ...prevHomeRows[otherId]!,
                                    seq: 10 + i,
                                    updatedAt: now + (i + 1) * 100,
                                    activeAt: now + (i + 1) * 100,
                                    thinking: true,
                                },
                            },
                            prevHomeRows,
                            [otherId],
                        );
                        const nextRowsByServer = markChangedStorageKeys(
                            { ...prev.sessionListRowsByServerId, [serverId]: nextHomeRows },
                            prev.sessionListRowsByServerId,
                            [serverId],
                        );
                        const nextSessions = markChangedStorageKeys(
                            {
                                ...prev.sessions,
                                [otherId]: {
                                    ...prev.sessions[otherId]!,
                                    seq: 10 + i,
                                    updatedAt: now + (i + 1) * 100,
                                    latestUsage: makeUsage(200 + i),
                                },
                            },
                            prev.sessions,
                            [otherId],
                        );
                        const nextMessages = markChangedStorageKeys(
                            {
                                ...prev.sessionMessages,
                                [otherId]: makeMessagesRecord(makeUsage(250 + i), i + 2) as any,
                            },
                            prev.sessionMessages,
                            [otherId],
                        );
                        const prevHomeArchive = prev.sessionArchiveOperations[serverId] ?? {};
                        const nextHomeArchive = markChangedStorageKeys(
                            { ...prevHomeArchive, [otherId]: { serverId, sessionId: otherId } },
                            prevHomeArchive,
                            [otherId],
                        );
                        const nextArchive = markChangedStorageKeys(
                            { ...prev.sessionArchiveOperations, [serverId]: nextHomeArchive },
                            prev.sessionArchiveOperations,
                            [serverId],
                        );
                        const nextDeleted = markChangedStorageKeys(
                            { ...prev.deletedSessionIds, [`deleted-unrelated-${i}`]: serverId },
                            prev.deletedSessionIds,
                            [`deleted-unrelated-${i}`],
                        );
                        const nextIndex = markChangedStorageKeys(
                            { ...prev.sessionListIndexByServerId, [serverId]: [...(prev.sessionListIndexByServerId[serverId] ?? [])] },
                            prev.sessionListIndexByServerId,
                            [serverId],
                        );
                        const nextConcurrent = markChangedStorageKeys(
                            { ...prev.concurrentSessionListCacheByServerId, [serverId]: { serverName: `Home W17 ${i}` } },
                            prev.concurrentSessionListCacheByServerId,
                            [serverId],
                        );
                        storage.setState({
                            sessionListRowsByServerId: nextRowsByServer,
                            sessions: nextSessions,
                            sessionMessages: nextMessages,
                            sessionArchiveOperations: nextArchive,
                            deletedSessionIds: nextDeleted,
                            sessionListIndexByServerId: nextIndex,
                            concurrentSessionListCacheByServerId: nextConcurrent,
                        });
                    });
                }

                expect(delivery.count).toBe(0);
                expect(renders - rendersBeforeUnrelated).toBe(0);

                // Phase 2: Positive controls — every real target mutation delivers and updates accurately.
                // 2a. Target row + session update (name, path, active=false)
                await act(async () => {
                    const prev = storage.getState();
                    const prevHomeRows = prev.sessionListRowsByServerId[serverId]!;
                    const updatedTargetRow: SessionListRenderableSession = {
                        ...prevHomeRows[TARGET_ID]!,
                        active: false,
                        metadata: {
                            ...prevHomeRows[TARGET_ID]!.metadata!,
                            name: 'Target Renamed',
                            path: '/Users/dev/repo-renamed',
                        },
                    };
                    const updatedUnqualifiedRow: SessionListRenderableSession = {
                        ...prevHomeRows[TARGET_UNQUALIFIED_ID]!,
                        metadata: {
                            ...prevHomeRows[TARGET_UNQUALIFIED_ID]!.metadata!,
                            name: 'Target Unqualified Renamed',
                        },
                    };
                    const nextHomeRows = markChangedStorageKeys(
                        {
                            ...prevHomeRows,
                            [TARGET_ID]: updatedTargetRow,
                            [TARGET_UNQUALIFIED_ID]: updatedUnqualifiedRow,
                        },
                        prevHomeRows,
                        [TARGET_ID, TARGET_UNQUALIFIED_ID],
                    );
                    const updatedTargetSession: Session = {
                        ...prev.sessions[TARGET_ID]!,
                        active: false,
                        metadata: {
                            ...prev.sessions[TARGET_ID]!.metadata!,
                            name: 'Target Renamed',
                            path: '/Users/dev/repo-renamed',
                        },
                    };
                    storage.setState({
                        sessionListRowsByServerId: markChangedStorageKeys(
                            { ...prev.sessionListRowsByServerId, [serverId]: nextHomeRows },
                            prev.sessionListRowsByServerId,
                            [serverId],
                        ),
                        sessions: markChangedStorageKeys(
                            { ...prev.sessions, [TARGET_ID]: updatedTargetSession },
                            prev.sessions,
                            [TARGET_ID],
                        ),
                    });
                });

                expect(hook.getCurrent().displayProjections).toEqual(['Target Renamed', 'Target Second']);
                expect((hook.getCurrent().displayQualified?.metadata as { name?: string } | null)?.name).toBe('Target Renamed');
                expect((hook.getCurrent().displayUnqualified?.metadata as { name?: string } | null)?.name).toBe('Target Unqualified Renamed');
                expect(hook.getCurrent().renderableActive?.metadata?.name).toBe('Target Renamed');
                expect(hook.getCurrent().renderableScoped?.metadata?.name).toBe('Target Renamed');
                expect(hook.getCurrent().interaction?.active).toBe(false);
                expect(hook.getCurrent().rpcAvailability).toEqual({ sessionExists: true, sessionRpcAvailable: false });
                expect((hook.getCurrent().referenceTarget.metadata as { name?: string } | null)?.name).toBe('Target Renamed');
                expect((hook.getCurrent().forkSupport?.metadata as { path?: string } | null)?.path).toBe('/Users/dev/repo-renamed');
                expect(hook.getCurrent().preferredMetadata?.name).toBe('Target Renamed');
                expect(hook.getCurrent().workspacePath).toBe('/Users/dev/repo-renamed');

                // 2b. Target archive operation update
                let archiveOp: ReturnType<ReturnType<typeof storage.getState>['beginSessionArchive']> = null;
                await act(async () => {
                    archiveOp = storage.getState().beginSessionArchive({ serverId, sessionId: TARGET_ID });
                });
                expect(hook.getCurrent().renderableScoped?.archiving).toBe(true);
                await act(async () => {
                    if (archiveOp) storage.getState().finishSessionArchive(archiveOp);
                });
                expect(hook.getCurrent().renderableScoped?.archiving).toBeUndefined();

                // 2c. Target usage message update
                await act(async () => {
                    const prev = storage.getState();
                    storage.setState({
                        sessionMessages: markChangedStorageKeys(
                            { ...prev.sessionMessages, [TARGET_ID]: makeMessagesRecord(makeUsage(999), 5) as any },
                            prev.sessionMessages,
                            [TARGET_ID],
                        ),
                    });
                });
                expect(hook.getCurrent().usageExact?.contextSize).toBe(999);
                expect(hook.getCurrent().usageBare?.contextSize).toBe(999);

                // 2d. Target deletion updates useSessionReferenceTarget.deleted
                await act(async () => {
                    storage.getState().deleteSession(TARGET_ID, serverId);
                });
                expect(hook.getCurrent().referenceTarget.deleted).toBe(true);
            } finally {
                delivery.restore();
                await hook.unmount();
            }
        },
    );

    it.each([1, 20])(
        'keeps BoardCardView SessionContext and an open Task card menu at 0 deliveries and 0 renders for %i cards on unrelated same-Home row writes while updating target cards',
        async (cardCount) => {
            const home = await upsertAndActivateServer({ serverUrl: `https://w17-board-${cardCount}.example.test` });
            createdServerIds.push(home.id);
            await setActiveServerId(home.id);
            const serverId = home.id;
            const now = Date.now();

            const rows: Record<string, SessionListRenderableSession> = {};
            const sessionCards: BoardCard[] = [];
            for (let i = 0; i < cardCount; i += 1) {
                const sid = `card-sess-${i}`;
                rows[sid] = createSessionListRenderableSessionFixture({
                    id: sid,
                    active: true,
                    activeAt: now,
                    metadata: { name: `Card Session ${i}`, path: `/repo/card-${i}`, host: `host-card-${i}` },
                });
                sessionCards.push(makeSessionCard(serverId, sid, `Card Session ${i}`));
            }
            const linkedSessionId = 'task-linked-session';
            rows[linkedSessionId] = createSessionListRenderableSessionFixture({
                id: linkedSessionId,
                active: true,
                activeAt: now,
                metadata: { name: 'Linked Worker Initial', path: '/repo/worker', host: 'worker-host' },
            });
            const taskCard = makeTaskCardWithLinkedSession(serverId, 'task-1', linkedSessionId);

            const streamingId = 'unrelated-streaming-session';
            rows[streamingId] = createSessionListRenderableSessionFixture({
                id: streamingId,
                active: true,
                activeAt: now,
                metadata: { name: 'Streaming Other', path: '/repo/stream', host: 'stream-host' },
            });

            storage.setState({
                isDataReady: true,
                sessionListRowsByServerId: { [serverId]: rows },
            });

            let commits = 0;
            const delivery = observeStorageSubscriptionDeliveries();
            const menuId = `board-card:${taskCard.key}:menu`;
            const screen = await renderScreen(
                <React.Profiler id="w17-board-cards" onRender={() => { commits += 1; }}>
                    <>
                        {sessionCards.map((card) => (
                            <BoardCardView key={card.key} card={card} />
                        ))}
                        <BoardCardView card={taskCard} />
                    </>
                </React.Profiler>,
            );

            try {
                expect(screen.getTextContent()).toContain('host-card-0');
                // The linked Session is named in the Task's menu, which reads that name only while it is open.
                expect((await openDropdownMenu(screen, menuId)).items[0]!.title).toContain('Linked Worker Initial');

                delivery.reset();
                commits = 0;
                for (let tick = 1; tick <= 10; tick += 1) {
                    await act(async () => {
                        const prev = storage.getState().sessionListRowsByServerId;
                        const prevHome = prev[serverId]!;
                        const nextHome = markChangedStorageKeys(
                            {
                                ...prevHome,
                                [streamingId]: {
                                    ...prevHome[streamingId]!,
                                    seq: 10 + tick,
                                    updatedAt: now + tick * 100,
                                    activeAt: now + tick * 100,
                                },
                            },
                            prevHome,
                            [streamingId],
                        );
                        storage.setState({
                            sessionListRowsByServerId: markChangedStorageKeys(
                                { ...prev, [serverId]: nextHome },
                                prev,
                                [serverId],
                            ),
                        });
                    });
                }

                expect(delivery.count).toBe(0);
                expect(commits).toBe(0);

                // Positive control: updating card 0's host and linked task session's name updates UI.
                await act(async () => {
                    const prev = storage.getState().sessionListRowsByServerId;
                    const prevHome = prev[serverId]!;
                    const nextHome = markChangedStorageKeys(
                        {
                            ...prevHome,
                            'card-sess-0': {
                                ...prevHome['card-sess-0']!,
                                metadata: { ...prevHome['card-sess-0']!.metadata!, host: 'host-card-updated' },
                            },
                            [linkedSessionId]: {
                                ...prevHome[linkedSessionId]!,
                                metadata: { ...prevHome[linkedSessionId]!.metadata!, name: 'Linked Worker Updated' },
                            },
                        },
                        prevHome,
                        ['card-sess-0', linkedSessionId],
                    );
                    storage.setState({
                        sessionListRowsByServerId: markChangedStorageKeys(
                            { ...prev, [serverId]: nextHome },
                            prev,
                            [serverId],
                        ),
                    });
                });

                expect(screen.getTextContent()).toContain('host-card-updated');
                expect((await openDropdownMenu(screen, menuId)).items[0]!.title).toContain('Linked Worker Updated');
                await dismissDropdownMenu(screen, menuId);
            } finally {
                delivery.restore();
                await screen.unmount();
            }
        },
    );

    it.each([1, 20])(
        'keeps useDestinationInstanceTabPresentations at 0 deliveries and 0 renders for %i open tabs on unrelated same-Home row writes while updating an open tab',
        async (tabCount) => {
            const home = await upsertAndActivateServer({ serverUrl: `https://w17-tabs-${tabCount}.example.test` });
            createdServerIds.push(home.id);
            await setActiveServerId(home.id);
            const serverId = home.id;
            const now = Date.now();

            const rows: Record<string, SessionListRenderableSession> = {};
            const entries = Array.from({ length: tabCount }, (_, i) => {
                const sid = `tab-sess-${i}`;
                rows[sid] = createSessionListRenderableSessionFixture({
                    id: sid,
                    active: true,
                    activeAt: now,
                    latestTurnStatus: 'in_progress',
                });
                return { key: `tab-${i}`, ref: { kind: 'session' as const, params: { id: sid, serverId } } };
            });

            const unrelatedId = 'tab-unrelated-streaming';
            rows[unrelatedId] = createSessionListRenderableSessionFixture({
                id: unrelatedId,
                active: true,
                activeAt: now,
                latestTurnStatus: 'in_progress',
            });

            storage.setState({
                isDataReady: true,
                sessionListRowsByServerId: { [serverId]: rows },
            });

            let renders = 0;
            const delivery = observeStorageSubscriptionDeliveries();
            const hook = await renderHook(() => {
                renders += 1;
                return useDestinationInstanceTabPresentations(entries);
            });

            try {
                expect(hook.getCurrent().get('tab-0')?.status?.tone).toBe('working');

                delivery.reset();
                const rendersBefore = renders;
                for (let tick = 1; tick <= 10; tick += 1) {
                    await act(async () => {
                        const prev = storage.getState().sessionListRowsByServerId;
                        const prevHome = prev[serverId]!;
                        const nextHome = markChangedStorageKeys(
                            {
                                ...prevHome,
                                [unrelatedId]: {
                                    ...prevHome[unrelatedId]!,
                                    seq: 20 + tick,
                                    updatedAt: now + tick * 100,
                                    activeAt: now + tick * 100,
                                },
                            },
                            prevHome,
                            [unrelatedId],
                        );
                        storage.setState({
                            sessionListRowsByServerId: markChangedStorageKeys(
                                { ...prev, [serverId]: nextHome },
                                prev,
                                [serverId],
                            ),
                        });
                    });
                }

                expect(delivery.count).toBe(0);
                expect(renders - rendersBefore).toBe(0);

                // Positive control: clearing open tab-0 working turn updates its presentation immediately,
                // and restoring in_progress brings working chrome back.
                await act(async () => {
                    const prev = storage.getState().sessionListRowsByServerId;
                    const prevHome = prev[serverId]!;
                    const nextHome = markChangedStorageKeys(
                        {
                            ...prevHome,
                            'tab-sess-0': createSessionListRenderableSessionFixture({
                                id: 'tab-sess-0',
                                active: true,
                                activeAt: now + 2_000,
                                latestTurnStatus: undefined,
                            }),
                        },
                        prevHome,
                        ['tab-sess-0'],
                    );
                    storage.setState({
                        sessionListRowsByServerId: markChangedStorageKeys(
                            { ...prev, [serverId]: nextHome },
                            prev,
                            [serverId],
                        ),
                    });
                });

                expect(hook.getCurrent().get('tab-0')).toBeUndefined();

                await act(async () => {
                    const prev = storage.getState().sessionListRowsByServerId;
                    const prevHome = prev[serverId]!;
                    const nextHome = markChangedStorageKeys(
                        {
                            ...prevHome,
                            'tab-sess-0': createSessionListRenderableSessionFixture({
                                id: 'tab-sess-0',
                                active: true,
                                activeAt: now + 3_000,
                                latestTurnStatus: 'in_progress',
                            }),
                        },
                        prevHome,
                        ['tab-sess-0'],
                    );
                    storage.setState({
                        sessionListRowsByServerId: markChangedStorageKeys(
                            { ...prev, [serverId]: nextHome },
                            prev,
                            [serverId],
                        ),
                    });
                });

                expect(hook.getCurrent().get('tab-0')?.status?.tone).toBe('working');
            } finally {
                delivery.restore();
                await hook.unmount();
            }
        },
    );

    it.each([1, 20])(
        'keeps useAtmosphere session surface at 0 deliveries and 0 renders across %i unrelated same-Home row writes while updating on target session project changes',
        async (unrelatedCount) => {
            const home = await upsertAndActivateServer({ serverUrl: `https://w17-atmosphere-${unrelatedCount}.example.test` });
            createdServerIds.push(home.id);
            await setActiveServerId(home.id);
            const serverId = home.id;
            const scope = { serverId, accountId: 'acct-w17-atmo' };
            const project = { serverId, projectKey: 'proj-w17' };
            const targetId = 'atmo-target-session';

            const targetSession = createSessionFixture({
                id: targetId,
                serverId,
                ownerAccountId: scope.accountId,
                projectKey: project.projectKey,
                metadata: { path: '/repo/atmo', host: 'devbox', machineId: 'm-1' },
            });
            const rows: Record<string, SessionListRenderableSession> = {
                [targetId]: buildSessionListRenderableFromSession(targetSession),
            };
            const unrelatedIds: string[] = [];
            for (let i = 0; i < unrelatedCount; i += 1) {
                const otherId = `atmo-other-${i}`;
                unrelatedIds.push(otherId);
                rows[otherId] = createSessionListRenderableSessionFixture({
                    id: otherId,
                    active: true,
                    activeAt: Date.now(),
                    metadata: { name: `Atmo Other ${i}`, path: `/repo/other-${i}`, host: 'devbox' },
                });
            }

            const localId = `w17-atmo-pic-${unrelatedCount}`;
            await pictureStore.put({ localId, kind: 'user', accountScope: pictureAccountScope, data: new Blob(['w17 pixels']) });
            const projectOverride = {
                ...DEFAULT_HOME_ATMOSPHERE,
                source: 'picture' as const,
                showOn: ['sessions'] as ('sessions')[],
                picture: { ref: { kind: 'user' as const, localId }, layout: 'wallpaper' as const },
            };
            storage.setState((state) => ({
                settingsScope: scope,
                profileScope: scope,
                settings: {
                    ...state.settings,
                    homeAtmosphere: { ...DEFAULT_HOME_ATMOSPHERE, source: 'none' },
                },
                sessionListRowsByServerId: { [serverId]: rows },
            }));
            storage.getState().activateProjectAccountRowsScope(scope);
            storage.getState().applyProjectAccountRowsForScope(scope, {
                scope,
                status: 'ready',
                coverage: 'complete',
                workspaceRefs: [],
                relationships: [],
                organizations: [
                    {
                        key: { kind: 'project-organization', ...project },
                        revision: 1,
                        value: { atmosphere: projectOverride },
                    },
                ],
                revisionsByPhysicalKey: {},
            });

            let renders = 0;
            const surface = { session: { serverId, sessionId: targetId } } as const;
            const delivery = observeStorageSubscriptionDeliveries();
            const hook = await renderHook(() => {
                renders += 1;
                return useAtmosphere(surface);
            });

            try {
                await act(async () => { await pictureStore.get(localId); });
                expect(hook.getCurrent().source).toBe('picture');
                expect(hook.getCurrent().shown).toBe(true);

                delivery.reset();
                const rendersBefore = renders;
                for (let i = 0; i < unrelatedIds.length; i += 1) {
                    const otherId = unrelatedIds[i]!;
                    await act(async () => {
                        const prev = storage.getState().sessionListRowsByServerId;
                        const prevHome = prev[serverId]!;
                        const nextHome = markChangedStorageKeys(
                            {
                                ...prevHome,
                                [otherId]: {
                                    ...prevHome[otherId]!,
                                    seq: 30 + i,
                                    updatedAt: Date.now() + i * 100,
                                },
                            },
                            prevHome,
                            [otherId],
                        );
                        storage.setState({
                            sessionListRowsByServerId: markChangedStorageKeys(
                                { ...prev, [serverId]: nextHome },
                                prev,
                                [serverId],
                            ),
                        });
                    });
                }

                expect(delivery.count).toBe(0);
                expect(renders - rendersBefore).toBe(0);

                // Positive control: changing the target session's projectKey drops project override back to Home ('none').
                await act(async () => {
                    const prev = storage.getState().sessionListRowsByServerId;
                    const prevHome = prev[serverId]!;
                    const nextHome = markChangedStorageKeys(
                        {
                            ...prevHome,
                            [targetId]: {
                                ...prevHome[targetId]!,
                                projectKey: null,
                            },
                        },
                        prevHome,
                        [targetId],
                    );
                    storage.setState({
                        sessionListRowsByServerId: markChangedStorageKeys(
                            { ...prev, [serverId]: nextHome },
                            prev,
                            [serverId],
                        ),
                    });
                });

                expect(hook.getCurrent().source).toBe('none');
            } finally {
                delivery.restore();
                await hook.unmount();
                await pictureStore.remove(localId, pictureAccountScope);
            }
        },
    );
});
