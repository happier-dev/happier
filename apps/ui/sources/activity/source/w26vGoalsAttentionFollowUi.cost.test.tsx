import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storageStore';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { Session } from '@/sync/domains/state/storageTypes';
import { useSharedActivitySourceProjection } from './sharedActivitySourceProjection';
import { useActivityStoreSourceDetail } from './useActivityAttentionSource';
import { useSessionKeepGoingTrigger } from '@/components/sessions/workState/useSessionKeepGoingTrigger';
import { SessionAttentionReminderRuntime } from '@/activity/attention/runtime/SessionAttentionReminderRuntime';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverProfiles';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const NOW_MS = 1_700_000_000_000;
const initialState = storage.getState();

function makeSession(id: string, serverId = 'server-a'): Session {
    return createSessionFixture({
        id,
        serverId,
        active: true,
        presence: 'online',
        createdAt: NOW_MS - 10_000,
        updatedAt: NOW_MS - 10_000,
        activeAt: NOW_MS - 10_000,
        seq: 1,
        lastViewedSessionSeq: 1,
        agentState: { requests: {}, completedRequests: {} },
    });
}

describe('W26-V UI goals, attention & follow subscription cost contracts', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW_MS);
    });

    afterEach(() => {
        standardCleanup();
        storage.setState(initialState, true);
        vi.useRealTimers();
    });

    it('projects a shared Activity source exactly once per publication across 4 mounted consumers (not 4x via Proxy identity misses)', async () => {
        const s1 = makeSession('sess-1', getActiveServerSnapshot().serverId);
        const rows = { [s1.id]: buildSessionListRenderableFromSession(s1) };
        storage.setState({
            ...storage.getState(),
            isDataReady: true,
            sessions: { [s1.id]: s1 },
            sessionListRowsByServerId: { [s1.serverId!]: rows },
            ordinarySessionListMembershipByServerId: { [s1.serverId!]: [s1.id] },
            sessionListRenderableDelta: { revision: 1, changedSessionIds: [s1.id], removedSessionIds: [], rebuiltSessionListIndex: false },
        }, true);

        let projectCalls = 0;
        const createProjector = () => ({
            project: ({ source }: { source: { sessionsById: Record<string, Session> } }) => {
                projectCalls += 1;
                return {
                    seq: source.sessionsById['sess-1']?.seq ?? 0,
                    nextAttentionBoundaryMs: null,
                };
            },
        });
        const retain = (prev: { seq: number; nextAttentionBoundaryMs: null } | undefined, next: { seq: number; nextAttentionBoundaryMs: null }) =>
            prev && prev.seq === next.seq ? prev : next;

        function Consumer({ presented = true }: Readonly<{ presented?: boolean }>) {
            useSharedActivitySourceProjection(createProjector, retain, { changeDetection: 'identity', presented });
            return null;
        }

        await renderScreen(<>
            <Consumer />
            <Consumer />
            <Consumer />
            <Consumer />
            <Consumer presented={false} />
        </>);

        // Reset after initial mount.
        projectCalls = 0;

        // Publish one Session seq update:
        // BEFORE: previousState === state ALWAYS missed because scopedStorage creates a fresh Proxy per consumer,
        // so project() ran multiple times or re-evaluated selectSource per consumer!
        // AFTER: exactly 1 project() call across all 4 presented consumers (and 0 for the hidden consumer).
        const updated = { ...s1, seq: 2 };
        await act(async () => {
            storage.setState({
                sessions: { [updated.id]: updated },
                sessionListRowsByServerId: { [updated.serverId!]: { [updated.id]: buildSessionListRenderableFromSession(updated) } },
                sessionListRenderableDelta: { revision: 2, changedSessionIds: [updated.id], removedSessionIds: [], rebuiltSessionListIndex: false },
            });
        });

        expect(projectCalls).toBe(1);
    });

    it('avoids O(N) full-session-map scans in useActivityStoreSourceDetail on row-level session updates', async () => {
        const previousStackLimit = Error.stackTraceLimit;
        Error.stackTraceLimit = 80;
        const serverId = getActiveServerSnapshot().serverId;
        const count = 200;
        const sessions = Object.fromEntries(Array.from({ length: count }, (_, i) => {
            const id = `bulk-${i}`;
            return [id, makeSession(id, serverId)];
        }));

        let audienceSelectorReads = 0;
        const fromAudienceSelector = () => /useActivityAttentionSource\.tsx?:/.test(new Error().stack ?? '');
        const wrapSessions = (record: Record<string, Session>): Record<string, Session> => new Proxy(record, {
            get(target, prop, receiver) {
                if (typeof prop === 'string' && prop.startsWith('bulk-') && fromAudienceSelector()) {
                    audienceSelectorReads += 1;
                }
                return Reflect.get(target, prop, receiver);
            },
        });

        try {
            storage.setState({
                ...storage.getState(),
                isDataReady: true,
                sessions: wrapSessions(sessions),
                ordinarySessionListMembershipByServerId: { [serverId]: Object.keys(sessions) },
                sessionListRenderableDelta: { revision: 10, changedSessionIds: Object.keys(sessions), removedSessionIds: [], rebuiltSessionListIndex: false },
            }, true);

            function DetailReader() {
                useActivityStoreSourceDetail();
                return null;
            }

            await renderScreen(<DetailReader />);
            audienceSelectorReads = 0;

            // Apply 10 row-level seq updates to existing sessions (same serverId, no sessions added/removed):
            // BEFORE: 10 * 200 = 2,000 session property reads + 10 full JSON.stringify calls inside useActivityAttentionSource.
            // AFTER: O(1) per update (only inspects the 1 changed session id -> <= 20 reads total across 10 updates!).
            for (let i = 0; i < 10; i += 1) {
                const id = `bulk-${i}`;
                const currentSessions = storage.getState().sessions;
                const nextSession = { ...currentSessions[id]!, seq: (currentSessions[id]!.seq ?? 1) + 1 };
                await act(async () => {
                    storage.setState({
                        sessions: wrapSessions({ ...currentSessions, [id]: nextSession }),
                        sessionListRenderableDelta: {
                            revision: 11 + i,
                            changedSessionIds: [id],
                            removedSessionIds: [],
                            rebuiltSessionListIndex: false,
                        },
                    });
                });
            }

            expect(audienceSelectorReads).toBeLessThanOrEqual(20);
        } finally {
            Error.stackTraceLimit = previousStackLimit;
        }
    });

    it('narrows workflow trigger subscriptions in useSessionKeepGoingTrigger so unrelated query updates cause 0 selector reads', async () => {
        const previousStackLimit = Error.stackTraceLimit;
        Error.stackTraceLimit = 80;
        let selectorReads = 0;
        const fromAutomationsSelector = () => /automations\.ts:/.test(new Error().stack ?? '');
        const wrapTriggerQueryMap = (record: Record<string, readonly string[]>) => new Proxy(record, {
            get(target, prop, receiver) {
                if (prop === 'session:sess-target' && fromAutomationsSelector()) selectorReads += 1;
                return Reflect.get(target, prop, receiver);
            },
        });

        const activeScope = await activateStorageAccountScope({ serverId: getActiveServerSnapshot().serverId, accountId: 'account-a' });
        try {
            const accountLifetime = captureActiveServerAccountScopeLifetime();
            expect(accountLifetime).not.toBeNull();
            storage.setState({
                ...storage.getState(),
                workflowTriggerSetIdsByQuery: wrapTriggerQueryMap({}),
            }, true);

            function KeepGoingHost() {
                useSessionKeepGoingTrigger({ target: { sessionId: 'sess-target', machineId: 'm1', accountLifetime }, enabled: true });
                return null;
            }

            await renderScreen(<KeepGoingHost />);
            expect(selectorReads).toBeGreaterThan(0);
            selectorReads = 0;

            // Mutate an unrelated query key in workflowTriggerSetIdsByQuery:
            // BEFORE: unscoped useStorage subscribed to the entire workflowTriggerSetIdsByQuery map and re-ran selector.
            // AFTER: narrowed scope ['session:sess-target', 'account_all'] -> 0 selector reads on unrelated query key.
            await act(async () => {
                storage.setState({
                    workflowTriggerSetIdsByQuery: wrapTriggerQueryMap({
                        'session:unrelated-other-session': ['auto-999'],
                    }),
                });
            });

            expect(selectorReads).toBe(0);
        } finally {
            await act(async () => { activeScope.dispose(); });
            Error.stackTraceLimit = previousStackLimit;
        }
    });

    it('scopes SessionAttentionReminderRuntime concurrent-cache subscription to tracked Homes', async () => {
        const previousStackLimit = Error.stackTraceLimit;
        Error.stackTraceLimit = 80;
        const activeServerId = getActiveServerSnapshot().serverId;
        let selectorReads = 0;
        const fromReminderSelector = () => /SessionAttentionReminderRuntime\.tsx:/.test(new Error().stack ?? '');
        const wrapConcurrentCache = (record: Record<string, unknown>) => new Proxy(record, {
            get(target, prop, receiver) {
                if (prop === activeServerId && fromReminderSelector()) selectorReads += 1;
                return Reflect.get(target, prop, receiver);
            },
        });

        try {
            storage.setState({
                ...storage.getState(),
                concurrentSessionListCacheByServerId: wrapConcurrentCache({}) as never,
            }, true);

            await renderScreen(<SessionAttentionReminderRuntime />);
            selectorReads = 0;

            // Update an unrelated serverId in concurrentSessionListCacheByServerId:
            // BEFORE: unscoped useStorage woke and ran Object.fromEntries(serverIds.map(...)) reading activeServerId.
            // AFTER: narrowed scope { concurrentSessionListCacheByServerId: serverIds } -> 0 selector reads on foreign Home updates.
            await act(async () => {
                storage.setState({
                    concurrentSessionListCacheByServerId: wrapConcurrentCache({
                        'untracked-foreign-home': {
                            serverName: 'Foreign',
                            listObservation: { phase: 'ready', lastSuccessAt: NOW_MS },
                        },
                    }) as never,
                });
            });

            expect(selectorReads).toBe(0);
        } finally {
            Error.stackTraceLimit = previousStackLimit;
        }
    });
});
