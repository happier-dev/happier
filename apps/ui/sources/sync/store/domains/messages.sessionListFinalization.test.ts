import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { ConcurrentSessionListCacheByServerId } from '../../domains/session/listing/concurrentSessionListCache';
import type { SessionListIndexItem } from '../../domains/sessionList/sessionListIndex';
import type { Session } from '../../domains/state/storageTypes';
import type { StoreGet, StoreSet } from './_shared';
import type { NormalizedMessage } from '@happier-dev/session-core/raw';
import type { MessagesDomain } from './messages';
import type { SessionPending } from './pending';
import type { SessionListRenderableDelta } from './sessionListIndexFinalization';

type HarnessState = MessagesDomain & {
    sessions: Record<string, Session>;
    sessionPending: Record<string, SessionPending>;
    sessionListRenderableDelta: SessionListRenderableDelta;
    sessionListRowsByServerId: Readonly<Record<string, Readonly<Record<string, SessionListRenderableSession>>>>;
    ordinarySessionListMembershipByServerId: Readonly<Record<string, readonly string[] | undefined>>;
    sessionListIndexByServerId: Readonly<Record<string, SessionListIndexItem[] | null | undefined>>;
    concurrentSessionListCacheByServerId: ConcurrentSessionListCacheByServerId;
    machines: Record<string, never>;
    machineDisplayById: Record<string, never>;
    profile: { id?: string | null } | null;
    settings: {
        sessionListLayoutV1?: 'projects' | 'recent_activity';
    };
    getProjectForSession?: (sessionId: string) => null;
};

function createSession(overrides: Partial<Session> = {}): Session {
    return {
        id: 's1',
        serverId: 'server_1',
        seq: 10,
        createdAt: 1_000,
        updatedAt: 2_000,
        active: true,
        activeAt: 2_000,
        archivedAt: null,
        lastViewedSessionSeq: 10,
        metadata: {
            machineId: 'm1',
            path: '/home/u/repo',
            homeDir: '/home/u',
        },
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        latestTurnStatus: 'in_progress',
        latestTurnStatusObservedAt: 2_000,
        permissionMode: null,
        permissionModeUpdatedAt: 0,
        ...overrides,
    } as Session;
}

function createRenderable(overrides: Partial<SessionListRenderableSession> = {}): SessionListRenderableSession {
    return {
        id: 's1',
        seq: 10,
        createdAt: 1_000,
        updatedAt: 2_000,
        active: true,
        activeAt: 2_000,
        archivedAt: null,
        lastViewedSessionSeq: 10,
        metadata: {
            machineId: 'm1',
            path: '/home/u/repo',
            homeDir: '/home/u',
        },
        metadataVersion: 1,
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        latestTurnStatus: 'in_progress',
        latestTurnStatusObservedAt: 2_000,
        hasPendingPermissionRequests: false,
        hasPendingUserActionRequests: false,
        pendingRequestObservedAt: null,
        hasUnreadMessages: false,
        keepVisibleWhenInactive: false,
        ...overrides,
    };
}

async function createHarness(options?: {
    session?: Session;
    rows?: HarnessState['sessionListRowsByServerId'];
}) {
    vi.doMock('../../domains/server/serverRuntime', () => ({
        getActiveServerSnapshot: vi.fn(() => ({
            serverId: 'server_1',
            serverUrl: 'http://server.test',
            generation: 1,
        })),
    }));

    const { createMessagesDomain } = await import('./messages');
    const renderable = createRenderable();
    let state: HarnessState;
    const get: StoreGet<HarnessState> = () => state;
    const set: StoreSet<HarnessState> = (updater, replace) => {
        const next = typeof updater === 'function' ? updater(state) : updater;
        state = replace ? (next as HarnessState) : { ...state, ...next };
    };
    const domain = createMessagesDomain<HarnessState>({ get, set });
    state = {
        ...domain,
        sessions: {
            s1: options?.session ?? createSession({
                agentState: {
                    controlledByUser: null,
                    requests: {
                        req_1: {
                            tool: 'Bash',
                            kind: 'permission',
                            arguments: { command: 'pwd' },
                            createdAt: 2_100,
                        },
                    },
                    completedRequests: null,
                },
                agentStateVersion: 2,
            }),
        },
        sessionPending: {},
        sessionListRenderableDelta: { revision: 0, changedSessionIds: [], removedSessionIds: [], rebuiltSessionListIndex: false },
        sessionListRowsByServerId: options?.rows ?? { server_1: { s1: renderable } },
        ordinarySessionListMembershipByServerId: { server_1: ['s1'] },
        sessionListIndexByServerId: { server_1: null },
        concurrentSessionListCacheByServerId: {},
        machines: {},
        machineDisplayById: {},
        profile: null,
        settings: {
            sessionListLayoutV1: 'projects',
        },
    };

    return { domain, get };
}

beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.useRealTimers();
});

describe('messages domain: session list finalization', () => {
    it('keeps the focused Home’s title and project when a same-id Session opens from another Home', async () => {
        const focusedMetadata = { name: 'Focused Session', machineId: 'm1', host: 'm1', path: '/home/u/focused' };
        const openedMetadata = { name: 'Opened Session', machineId: 'm2', host: 'm2', path: '/home/u/opened' };
        const { domain, get } = await createHarness({
            session: createSession({ serverId: 'server_2', metadata: openedMetadata }),
            rows: {
                server_1: { s1: createRenderable({ serverId: 'server_1', metadata: focusedMetadata }) },
                server_2: { s1: createRenderable({ serverId: 'server_2', metadata: openedMetadata }) },
            },
        });

        const answer = { id: 'm11', seq: 11, localId: null, createdAt: 3_000, role: 'agent', isSidechain: false,
            content: [{ type: 'text', text: 'Opened Session’s reply', uuid: 'u11', parentUUID: null }] } as NormalizedMessage;
        domain.applyMessages('s1', [answer], { replaceExisting: true });

        expect(get().sessionListRowsByServerId.server_1.s1).toMatchObject({
            serverId: 'server_1', metadata: focusedMetadata,
        });
        expect(get().sessionListRowsByServerId.server_2.s1).toMatchObject({
            serverId: 'server_2', metadata: openedMetadata,
        });
    });

    it('publishes the activity that belongs to a committed message with that message, and ignores older activity', async () => {
        const { domain, get } = await createHarness();
        const answer = { id: 'm11', seq: 11, localId: null, createdAt: 3_000, role: 'agent', isSidechain: false,
            content: [{ type: 'text', text: 'Done', uuid: 'u11', parentUUID: null }] } as NormalizedMessage;
        const activity = { seq: 11, updatedAt: 3_000, meaningfulActivityAt: 3_000, latestTurnStatus: 'completed' as const,
            latestTurnStatusObservedAt: 3_000, latestReadyEventSeq: 11, latestReadyEventAt: 3_000,
            lastViewedSessionSeq: 10, unreadSince: 3_000 };

        domain.applyMessages('s1', [answer], { sessionActivity: activity });
        expect(get().sessions.s1).toMatchObject(activity);

        domain.applyMessages('s1', [], { sessionActivity: { ...activity, seq: 9, latestTurnStatus: 'in_progress' } });
        expect(get().sessions.s1).toMatchObject(activity);
    });

    it('updates server-scoped row state when agent-state messages do not advance the session seq', async () => {
        const { domain, get } = await createHarness();

        expect(get().sessionListRowsByServerId.server_1?.s1?.hasPendingPermissionRequests).toBe(false);

        domain.applyMessages('s1', []);

        expect(get().sessionListRowsByServerId.server_1?.s1?.hasPendingPermissionRequests).toBe(true);
        expect(get().sessionListRowsByServerId.server_1?.s1?.pendingRequestObservedAt).toBe(2_100);
        expect(get().sessionListRowsByServerId.server_1?.s1?.hasPendingPermissionRequests).toBe(true);
        expect(get().sessionListRowsByServerId.server_1?.s1?.pendingRequestObservedAt).toBe(2_100);
    });
});
