import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { storage } from '@/sync/domains/state/storageStore';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { Message } from "@happier-dev/session-core/messages";
import { SESSION_RUNTIME_STATUS_STALE_SIGNAL_MS } from '@/sync/domains/session/attention/runtimePresentation';
import type { Session } from '@/sync/domains/state/storageTypes';
import { createReducer } from "@happier-dev/session-core/reducer";
import type { SessionMessages } from '@/sync/store/domains/messages';
import type { StorageState } from '@/sync/store/types';
import { buildTranscriptRenderableAggregate } from '@/sync/domains/session/listing/transcriptRenderableAggregate';
import { createFaviconPermissionSnapshotSelector } from './faviconPermissionSnapshot';

function createSession(overrides: Partial<Session> & Pick<Session, 'id'>): Session {
    return createSessionFixture({
        metadata: null,
        metadataVersion: 0,
        agentState: null,
        agentStateVersion: 0,
        ...overrides,
    });
}

function createPermissionViewer(): NonNullable<Session['viewer']> {
    return {
        latestFailureSeq: null,
        readState: { state: 'tracking', lastViewedSessionSeq: 1, unreadSince: null },
        relevance: { relevant: true, reasons: ['followed_by_me'] },
        follow: { follows: true, notificationLevel: 'none' },
        notification: { level: 'none', source: 'preference' },
        attention: { needsAttention: true, reasons: ['permission_required'], primary: 'permission_required', presentation: 'full' },
    };
}

function createPermissionMessage(createdAt: number): Message {
    return {
        kind: 'tool-call',
        id: 'message-permission',
        localId: null,
        createdAt,
        children: [],
        tool: {
            id: 'request-permission',
            name: 'Bash',
            state: 'running',
            input: { command: 'ls' },
            createdAt,
            startedAt: createdAt,
            completedAt: null,
            description: null,
            permission: {
                id: 'request-permission',
                status: 'pending',
                kind: 'permission',
            },
        },
    };
}

function createTrackedMessagesById(message: Message, onRead: () => void): Record<string, Message> {
    const messagesById: Record<string, Message> = {};
    Object.defineProperty(messagesById, message.id, {
        enumerable: true,
        configurable: true,
        get: () => {
            onRead();
            return message;
        },
    });
    return messagesById;
}

function createState(overrides: Partial<StorageState>): StorageState {
    storage.setState({
        ...initialStorageState,
        sessions: {},
        sessionMessages: {},
        ...overrides,
    }, true);
    return storage.getState();
}

const initialStorageState = storage.getState();
afterEach(() => { storage.setState(initialStorageState, true); });

function createSessionMessages(overrides: Partial<SessionMessages> = {}): SessionMessages {
    return {
        messageIdsOldestFirst: [],
        messagesById: {},
        messagesMap: {},
        reducerState: createReducer(),
        latestThinkingMessageId: null,
        latestThinkingMessageActivityAtMs: null,
        latestReadyEventSeq: null,
        latestReadyEventAt: null,
        messagesVersion: 1,
        isLoaded: true,
        ...overrides,
    };
}

function expectNoObjectKeysOrValuesOnRecords(action: () => void, guardedRecords: readonly object[]): void {
    const originalObjectKeys = Object.keys.bind(Object);
    const originalObjectValues = Object.values.bind(Object);
    const keysSpy = vi.spyOn(Object, 'keys').mockImplementation(((value: object) => {
        if (guardedRecords.includes(value)) {
            throw new Error('selector materialized a guarded store record with Object.keys');
        }
        return originalObjectKeys(value);
    }) as typeof Object.keys);
    const valuesSpy = vi.spyOn(Object, 'values').mockImplementation(((value: object) => {
        if (guardedRecords.includes(value)) {
            throw new Error('selector materialized a guarded store record with Object.values');
        }
        return originalObjectValues(value);
    }) as typeof Object.values);

    try {
        expect(action).not.toThrow();
    } finally {
        keysSpy.mockRestore();
        valuesSpy.mockRestore();
    }
}

describe('createFaviconPermissionSnapshotSelector', () => {
    it('clears permission pressure on a viewer-only Unfollow update', () => {
        const session = createSession({ id: 'shared', active: true, pendingPermissionRequestCount: 1,
            pendingRequestObservedAt: Date.now(), viewer: {
                latestFailureSeq: null,
                readState: { state: 'tracking', lastViewedSessionSeq: 1, unreadSince: null },
                relevance: { relevant: true, reasons: ['followed_by_me'] },
                follow: { follows: true, notificationLevel: 'none' },
                notification: { level: 'none', source: 'preference' },
                attention: { needsAttention: true, reasons: ['permission_required'], primary: 'permission_required', presentation: 'full' },
            },
        });
        const selector = createFaviconPermissionSnapshotSelector();
        expect(selector(createState({ sessions: { shared: session } })).hasFreshPermission).toBe(true);
        const unfollowed = createSession({ ...session, viewer: { ...session.viewer!,
            readState: { state: 'not_started' }, follow: { follows: false, notificationLevel: 'none' },
            attention: { needsAttention: false, reasons: [], primary: null, presentation: 'full' },
        } });
        expect(selector(createState({ sessions: { shared: unfollowed } })).hasFreshPermission).toBe(false);
    });

    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('does not schedule permission refresh from unrelated active timestamps', () => {
        vi.setSystemTime(new Date(1_000));
        const snapshot = createFaviconPermissionSnapshotSelector()(createState({
            sessions: { permission: createSession({
                id: 'permission', active: true, activeAt: 900,
                pendingPermissionRequestCount: 1, pendingRequestObservedAt: 1_000,
                viewer: createPermissionViewer(),
            }) },
        }));
        expect(snapshot.hasFreshPermission).toBe(true);
        expect(snapshot.nextRefreshDelayMs).toBeNull();
    });

    it('retires the runtime freshness deadline without expiring an unresolved pre-viewer request', () => {
        vi.setSystemTime(new Date(1_000));
        const selector = createFaviconPermissionSnapshotSelector();
        const state = createState({ sessions: { permission: createSession({
            id: 'permission', active: true, activeAt: 1_000, presence: undefined,
            agentState: { controlledByUser: null, requests: {
                request: { tool: 'Bash', kind: 'permission', arguments: {}, createdAt: 1_000 },
            }, completedRequests: null },
        }) } });
        const { hasFreshPermission, nextRefreshDelayMs } = selector(state);
        expect(hasFreshPermission).toBe(true);
        if (nextRefreshDelayMs === null) throw new Error('Expected a runtime freshness deadline');
        vi.advanceTimersByTime(nextRefreshDelayMs);
        expect(selector(state)).toEqual({ hasFreshPermission: true, nextRefreshDelayMs: null });
    });

    it('keeps the published snapshot when a Session signature moves but the permission answer does not', () => {
        vi.setSystemTime(new Date(1_000));
        const selector = createFaviconPermissionSnapshotSelector();
        const first = selector(createState({
            sessions: { session1: createSession({ id: 'session1', activeAt: 1 }) },
        }));
        const second = selector(createState({
            sessions: { session1: createSession({ id: 'session1', activeAt: 2 }) },
        }));
        expect(second).toBe(first);
    });

    it('reuses the previous snapshot for unrelated session updates', () => {
        vi.setSystemTime(new Date(1_000));
        const selector = createFaviconPermissionSnapshotSelector();
        const first = selector(createState({
            sessions: {
                session1: createSession({ id: 'session1', updatedAt: 1, activeAt: 1 }),
            },
        }));

        const second = selector(createState({
            sessions: {
                session1: createSession({ id: 'session1', updatedAt: 2, activeAt: 1 }),
            },
        }));

        expect(second).toBe(first);
        expect(second.hasFreshPermission).toBe(false);
    });

    it('does not walk the account again when a store notification moves neither sessions nor messages', () => {
        vi.setSystemTime(new Date(1_000));
        const selector = createFaviconPermissionSnapshotSelector();
        let recordAccesses = 0;
        const countAccess = <T extends object>(record: T): T => new Proxy(record, {
            get(target, property, receiver) {
                recordAccesses += 1;
                return Reflect.get(target, property, receiver);
            },
            ownKeys(target) {
                recordAccesses += 1;
                return Reflect.ownKeys(target);
            },
        });
        // The favicon indicator is mounted at the web app root, so this selector
        // runs on every store notification for the whole account. A notification
        // that moved neither record cannot move the snapshot, so it must not read
        // a single session back.
        const sessions = countAccess({
            session1: createSession({ id: 'session1', updatedAt: 1 }),
            session2: createSession({ id: 'session2', updatedAt: 1 }),
        });
        const sessionMessages = countAccess<StorageState['sessionMessages']>({});

        const first = selector(createState({ sessions, sessionMessages }));
        const nextState = createState({ sessions, sessionMessages, isDataReady: true });
        recordAccesses = 0;

        const second = selector(nextState);

        expect(second).toBe(first);
        expect(recordAccesses).toBe(0);
    });

    it('derives permission snapshots without Object.keys or Object.values over store sessions', () => {
        vi.setSystemTime(new Date(1_000));
        const selector = createFaviconPermissionSnapshotSelector();
        const state = createState({
            sessions: {
                session1: createSession({
                    id: 'session1',
                    active: true,
                    activeAt: 1_000,
                    latestTurnStatus: 'in_progress',
                    latestTurnStatusObservedAt: 1_000,
                    presence: 'online',
                    agentState: {
                        controlledByUser: null,
                        requests: {
                            request1: {
                                tool: 'Bash',
                                kind: 'permission',
                                arguments: {},
                                createdAt: 1_000,
                            },
                        },
                        completedRequests: null,
                    },
                }),
            },
        });
        let snapshot: ReturnType<ReturnType<typeof createFaviconPermissionSnapshotSelector>> | undefined;

        expectNoObjectKeysOrValuesOnRecords(() => {
            snapshot = selector(state);
        }, [state.sessions]);

        expect(snapshot?.hasFreshPermission).toBe(true);
    });

    it('invalidates when stored transcript permissions change', () => {
        vi.setSystemTime(new Date(1_000));
        const selector = createFaviconPermissionSnapshotSelector();
        const session = createSession({
            id: 'session1',
            active: true,
            activeAt: 1_000,
            latestTurnStatus: 'in_progress',
            latestTurnStatusObservedAt: 1_000,
            presence: 'online',
        });
        const first = selector(createState({
            sessions: { session1: session },
        }));

        const second = selector(createState({
            sessions: { session1: session },
            sessionMessages: {
                session1: createSessionMessages({
                    messageIdsOldestFirst: ['message-permission'],
                    messagesById: {
                        'message-permission': createPermissionMessage(1_000),
                    },
                    messagesVersion: 2,
                }),
            },
        }));

        expect(first.hasFreshPermission).toBe(false);
        expect(second).not.toBe(first);
        expect(second.hasFreshPermission).toBe(true);
    });

    it('keeps permission attention for modern viewer and pre-viewer sessions past the old request-age window while the runtime is live', () => {
        vi.setSystemTime(new Date(1_000));
        const selector = createFaviconPermissionSnapshotSelector();
        const state = createState({
            sessions: {
                session1: createSession({
                    id: 'session1',
                    active: true,
                    activeAt: 0,
                    thinking: false,
                    thinkingAt: 0,
                    latestTurnStatusObservedAt: 0,
                    presence: 'online',
                    agentState: {
                        controlledByUser: null,
                        requests: {
                            request1: {
                                tool: 'Bash',
                                kind: 'permission',
                                arguments: {},
                                createdAt: 1_000,
                            },
                        },
                        completedRequests: null,
                    },
                }),
            },
        });

        const modernState = createState({ sessions: {
            session1: createSessionFixture({ ...state.sessions.session1, viewer: createPermissionViewer() }),
        } });
        const legacySelector = createFaviconPermissionSnapshotSelector();
        const legacyFreshSnapshot = legacySelector(state);
        const freshSnapshot = selector(modernState);

        vi.setSystemTime(new Date(1_000 + SESSION_RUNTIME_STATUS_STALE_SIGNAL_MS + 1));
        const staleSnapshot = selector(modernState);

        expect(freshSnapshot.hasFreshPermission).toBe(true);
        expect(staleSnapshot.hasFreshPermission).toBe(true);
        expect(legacyFreshSnapshot.hasFreshPermission).toBe(true);
        // A pending request no longer expires by observation age (6fbfe58bb3); only settlement or runtime liveness ends it.
        expect(legacySelector(state).hasFreshPermission).toBe(true);
    });

    it('keeps permission attention for modern viewer and pre-viewer transcript requests past the old request-age window while the runtime is live', () => {
        vi.setSystemTime(new Date(1_000));
        const selector = createFaviconPermissionSnapshotSelector();
        const state = createState({
            sessions: {
                session1: createSession({
                    id: 'session1',
                    active: true,
                    activeAt: 0,
                    thinking: false,
                    thinkingAt: 0,
                    latestTurnStatusObservedAt: 0,
                    presence: 'online',
                    agentState: {
                        controlledByUser: null,
                        requests: {},
                        completedRequests: null,
                    },
                }),
            },
            sessionMessages: {
                session1: createSessionMessages({
                    messageIdsOldestFirst: ['message-permission'],
                    messagesById: {
                        'message-permission': createPermissionMessage(1_000),
                    },
                    messagesVersion: 2,
                }),
            },
        });

        const modernState = createState({ ...state, sessions: {
            session1: createSessionFixture({ ...state.sessions.session1, viewer: createPermissionViewer() }),
        } });
        const legacySelector = createFaviconPermissionSnapshotSelector();
        const legacyFreshSnapshot = legacySelector(state);
        const freshSnapshot = selector(modernState);

        vi.setSystemTime(new Date(1_000 + SESSION_RUNTIME_STATUS_STALE_SIGNAL_MS + 1));
        const staleSnapshot = selector(modernState);

        expect(freshSnapshot.hasFreshPermission).toBe(true);
        expect(staleSnapshot.hasFreshPermission).toBe(true);
        expect(legacyFreshSnapshot.hasFreshPermission).toBe(true);
        // A pending request no longer expires by observation age (6fbfe58bb3); only settlement or runtime liveness ends it.
        expect(legacySelector(state).hasFreshPermission).toBe(true);
    });

    it('reuses derived transcript permission freshness for unrelated session updates', () => {
        vi.setSystemTime(new Date(1_000));
        const selector = createFaviconPermissionSnapshotSelector();
        let transcriptMessageReads = 0;
        const permissionMessage = createPermissionMessage(1_000);
        const session1 = createSession({
            id: 'session1',
            active: true,
            activeAt: 0,
            thinking: false,
            thinkingAt: 0,
            latestTurnStatusObservedAt: 0,
            presence: 'online',
            agentState: {
                controlledByUser: null,
                requests: {},
                completedRequests: null,
            },
        });
        const sessionMessages = createSessionMessages({
            messageIdsOldestFirst: [permissionMessage.id],
            messagesById: createTrackedMessagesById(permissionMessage, () => {
                transcriptMessageReads += 1;
            }),
            messagesVersion: 2,
        });
        const firstState = createState({
            sessions: {
                session1,
                unrelated: createSession({ id: 'unrelated', updatedAt: 1, activeAt: 1 }),
            },
            sessionMessages: {
                session1: sessionMessages,
            },
        });
        const secondState = createState({
            sessions: {
                session1,
                unrelated: createSession({ id: 'unrelated', updatedAt: 2, activeAt: 1 }),
            },
            sessionMessages: {
                session1: sessionMessages,
            },
        });

        const first = selector(firstState);
        const readsAfterFirstSelection = transcriptMessageReads;
        const second = selector(secondState);

        expect(first.hasFreshPermission).toBe(true);
        expect(second).toBe(first);
        expect(transcriptMessageReads).toBe(readsAfterFirstSelection);
    });

    it('invalidates permission freshness when same-id request coverage changes through arguments only', () => {
        vi.setSystemTime(new Date(10_000));
        const selector = createFaviconPermissionSnapshotSelector();
        const coveredSession = createSession({
            id: 'session1',
            active: true,
            activeAt: 0,
            thinking: false,
            thinkingAt: 0,
            latestTurnStatusObservedAt: 0,
            presence: 'online',
            agentState: {
                controlledByUser: null,
                requests: {
                    approve: {
                        tool: 'Bash',
                        kind: 'permission',
                        arguments: { command: 'git status' },
                        createdAt: 9_000,
                    },
                },
                completedRequests: {
                    approve: {
                        tool: 'Bash',
                        kind: 'permission',
                        arguments: { command: 'git status' },
                        completedAt: 9_100,
                        status: 'approved',
                    },
                },
            },
        });
        const uncoveredSession = createSession({
            ...coveredSession,
            agentState: {
                controlledByUser: null,
                requests: {
                    approve: {
                        tool: 'Bash',
                        kind: 'permission',
                        arguments: { command: 'git diff' },
                        createdAt: 9_000,
                    },
                },
                completedRequests: coveredSession.agentState?.completedRequests,
            },
        });

        const first = selector(createState({
            sessions: { session1: coveredSession },
        }));
        const second = selector(createState({
            sessions: { session1: uncoveredSession },
        }));

        expect(first.hasFreshPermission).toBe(false);
        expect(second).not.toBe(first);
        expect(second.hasFreshPermission).toBe(true);
    });

    it('reads pending transcript requests from the store aggregate instead of walking the transcript per apply', () => {
        vi.setSystemTime(new Date(1_000));
        const selector = createFaviconPermissionSnapshotSelector();
        const session = createSession({
            id: 'session1',
            active: true,
            activeAt: 1_000,
            latestTurnStatus: 'in_progress',
            latestTurnStatusObservedAt: 1_000,
            presence: 'online',
        });
        const permission = createPermissionMessage(1_000);
        let messageReads = 0;
        const stateAtVersion = (messagesVersion: number) => createState({
            sessions: { session1: session },
            sessionMessages: {
                session1: createSessionMessages({
                    messageIdsOldestFirst: [permission.id],
                    messagesById: createTrackedMessagesById(permission, () => { messageReads += 1; }),
                    // The messages domain keeps this aggregate current on every apply (O(changed)).
                    renderableAggregate: buildTranscriptRenderableAggregate({ messages: [permission], completedRequests: null }),
                    messagesVersion,
                }),
            },
        });

        // Each streamed apply bumps messagesVersion, which re-derives the snapshot.
        const snapshots = [2, 3, 4].map((version) => selector(stateAtVersion(version)));

        expect(snapshots.every((snapshot) => snapshot.hasFreshPermission)).toBe(true);
        expect(messageReads).toBe(0);
    });
});
