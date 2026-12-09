import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildActivityBadgeState } from './buildActivityBadgeState';
import { createSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionMessagesFixture, createToolCallMessageFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import type { StorageState } from '@/sync/store/types';

const storageState = vi.hoisted(() => ({
    sessionMessages: {} as Record<string, unknown>,
}));

const readMockStorageState = () => storageState as unknown as StorageState;

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
        storage: {
            getState: () => storageState,
            getInitialState: () => storageState,
            setState: () => undefined,
            subscribe: () => () => undefined,
            destroy: () => undefined,
        },
    } as any);
});

beforeEach(async () => {
    vi.useRealTimers();
    const { registerStorageStateReader } = await import('@/sync/domains/state/storageStateReaderBridge');
    registerStorageStateReader(readMockStorageState);
    storageState.sessionMessages = {};
});

afterEach(() => {
    vi.useRealTimers();
});

describe('buildActivityBadgeState', () => {
    it('keeps canonical failure attention when unread presentation is disabled', () => {
        const state = buildActivityBadgeState({
            sessions: [{
                id: 's-mixed',
                seq: 5,
                active: true,
                latestTurnStatus: 'failed',
                lastRuntimeIssue: JSON.stringify({
                    v: 1,
                    scope: 'primary_session',
                    status: 'failed',
                    code: 'agent_status_error',
                    occurredAt: 1,
                }),
                metadata: { path: '', host: '' },
                // Failure attention is anchored to the committed failure seq the Home projects for this viewer.
                viewer: createSessionViewerFixture({
                    latestFailureSeq: 5,
                    readState: { state: 'tracking', lastViewedSessionSeq: 1, unreadSince: 1 },
                    relevance: { relevant: true, reasons: ['owned_by_me'] },
                    attention: { needsAttention: true, reasons: ['failed', 'unread'], primary: 'failed', presentation: 'full' },
                }),
            } as any],
            numericInboxCount: 0,
            hasNonNumericInboxAttention: false,
            sessionOptions: { showUnread: false },
        });

        expect(state.count).toBe(1);
    });

    it('counts a session once even when multiple attention reasons are active', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(1_000));
        const state = buildActivityBadgeState({
            sessions: [
                createSessionFixture({
                    id: 's1',
                    seq: 5,
                    latestReadyEventSeq: 5,
                    lastViewedSessionSeq: 3,
                    active: true,
                    presence: 'online',
                    pendingRequestObservedAt: 1_000,
                    pendingPermissionRequestCount: 2,
                    pendingUserActionRequestCount: 1,
                    pendingCount: 4,
                    metadata: { path: '', host: '' },
                    agentState: {
                        requests: {
                            permission1: { tool: 'Bash', kind: 'permission', arguments: { command: 'ls' }, createdAt: 1_000 },
                            permission2: { tool: 'Bash', kind: 'permission', arguments: { command: 'pwd' }, createdAt: 1_000 },
                            question: { tool: 'AskUserQuestion', kind: 'user_action', arguments: {}, createdAt: 1_000 },
                        },
                        completedRequests: {},
                    },
                }),
            ],
            numericInboxCount: 2,
            hasNonNumericInboxAttention: false,
        });

        expect(state).toEqual({
            count: 3,
            showNonNumericDot: false,
        });
    });

    it('does not count queued user input as badge attention', () => {
        const state = buildActivityBadgeState({
            sessions: [
                {
                    id: 's1',
                    seq: 5,
                    active: true,
                    lastViewedSessionSeq: 5,
                    pendingCount: 4,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    metadata: { path: '', host: '' },
                } as any,
            ],
            numericInboxCount: 0,
            hasNonNumericInboxAttention: false,
        });

        expect(state).toEqual({
            count: 0,
            showNonNumericDot: false,
        });
    });

    it('counts blocked pending delivery as badge attention without counting ordinary queued input', () => {
        const state = buildActivityBadgeState({
            sessions: [
                {
                    id: 's1',
                    seq: 5,
                    active: true,
                    presence: 'online',
                    lastViewedSessionSeq: 5,
                    pendingCount: 4,
                    pendingBlockedCount: 1,
                    pendingPermissionRequestCount: 0,
                    pendingUserActionRequestCount: 0,
                    metadata: { path: '', host: '' },
                } as any,
            ],
            numericInboxCount: 0,
            hasNonNumericInboxAttention: false,
        });

        expect(state).toEqual({
            count: 1,
            showNonNumericDot: false,
        });
    });

    it('does not count pending permission/user-action requests for inactive sessions', () => {
        const state = buildActivityBadgeState({
            sessions: [
                {
                    id: 's1',
                    seq: 5,
                    active: false,
                    lastViewedSessionSeq: 5,
                    pendingPermissionRequestCount: 2,
                    pendingUserActionRequestCount: 1,
                    pendingCount: 0,
                    metadata: { path: '', host: '' },
                } as any,
            ],
            numericInboxCount: 0,
            hasNonNumericInboxAttention: false,
        });

        expect(state).toEqual({
            count: 0,
            showNonNumericDot: false,
        });
    });

    it('does not count stale pending requests when the transcript already marked them canceled', () => {
        storageState.sessionMessages = {
            s1: {
                messages: [
                    {
                        kind: 'tool-call',
                        id: 'm-tool-1',
                        localId: null,
                        createdAt: 100,
                        children: [],
                        tool: {
                            id: 'req1',
                            name: 'AskUserQuestion',
                            state: 'error',
                            input: { q: 'continue?' },
                            createdAt: 100,
                            completedAt: 101,
                            permission: {
                                id: 'req1',
                                status: 'canceled',
                                kind: 'user_action',
                            },
                        },
                    },
                ],
            },
        };

        const state = buildActivityBadgeState({
            sessions: [
                {
                    id: 's1',
                    seq: 5,
                    active: true,
                    lastViewedSessionSeq: 5,
                    pendingCount: 0,
                    metadata: { path: '', host: '' },
                    agentState: {
                        controlledByUser: null,
                        requests: {
                            req1: {
                                tool: 'AskUserQuestion',
                                kind: 'user_action',
                                arguments: { q: 'continue?' },
                                createdAt: 100,
                            },
                        },
                        completedRequests: null,
                    },
                } as any,
            ],
            numericInboxCount: 0,
            hasNonNumericInboxAttention: false,
        });

        expect(state).toEqual({
            count: 0,
            showNonNumericDot: false,
        });
    });

    it('counts hydrated pending permission transcript requests for active sessions before a fresh pending fetch completes', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(150));
        const message = createToolCallMessageFixture({
            id: 'm-tool-pending-1',
            createdAt: 100,
            tool: {
                ...createToolCallMessageFixture({ createdAt: 100 }).tool,
                id: 'req1',
                name: 'Bash',
                input: { command: 'ls' },
                permission: { id: 'req1', status: 'pending', kind: 'permission' },
            },
        });
        storageState.sessionMessages = {
            s1: createSessionMessagesFixture({
                messageIdsOldestFirst: [message.id],
                messagesById: { [message.id]: message },
                isLoaded: true,
            }),
        };

        const state = buildActivityBadgeState({
            sessions: [
                createSessionFixture({
                    id: 's1',
                    seq: 5,
                    active: true,
                    presence: 'online',
                    lastViewedSessionSeq: 5,
                    pendingCount: 0,
                    metadata: { path: '', host: '' },
                    agentState: {
                        controlledByUser: null,
                        requests: {},
                        completedRequests: null,
                    },
                }),
            ],
            numericInboxCount: 0,
            hasNonNumericInboxAttention: false,
        });

        expect(state).toEqual({
            count: 1,
            showNonNumericDot: false,
        });
    });

    it('shows a non-numeric dot when only dot-only inbox attention exists', () => {
        const state = buildActivityBadgeState({
            sessions: [],
            numericInboxCount: 0,
            hasNonNumericInboxAttention: true,
        });

        expect(state).toEqual({
            count: 0,
            showNonNumericDot: true,
        });
    });

    it('counts canonical due-reminder attention without reclassifying it as unread', () => {
        const state = buildActivityBadgeState({
            sessions: [
                {
                    id: 'reminder-due',
                    serverId: 'server-a',
                    seq: 20,
                    active: true,
                    metadata: { path: '', host: '' },
                    viewer: {
                        latestFailureSeq: null,
                        readState: { state: 'not_started' },
                        relevance: { relevant: true, reasons: ['explicit_attention'] },
                        follow: { follows: false, notificationLevel: null },
                        notification: { level: 'none', source: 'none' },
                        attention: {
                            needsAttention: true,
                            reasons: ['reminder_due'],
                            primary: 'reminder_due',
                            presentation: 'full',
                        },
                    },
                } as any,
            ],
            numericInboxCount: 0,
            hasNonNumericInboxAttention: false,
        });

        expect(state).toEqual({ count: 1, showNonNumericDot: false });
    });

    it('respects badge filters and does not count queued input when that badge reason is disabled', () => {
        const state = buildActivityBadgeState({
            sessions: [
                {
                    id: 's1',
                    seq: 5,
                    active: true,
                    pendingCount: 2,
                    lastViewedSessionSeq: 5,
                    metadata: { path: '', host: '' },
                } as any,
            ],
            numericInboxCount: 0,
            hasNonNumericInboxAttention: false,
            sessionOptions: {
                showQueuedUserInput: false,
            },
        });

        expect(state).toEqual({
            count: 0,
            showNonNumericDot: false,
        });
    });
});
