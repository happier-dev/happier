import { describe, expect, it } from 'vitest';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { AutomationDefinitionListItemSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { WorkflowTriggerSetV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { MachinePoolViewV1 } from '@happier-dev/protocol/machines/pools/v1';

import { createAutomationDefinitionSummary } from '@/sync/domains/automations/automationDefinitionProjection';
import { publishStoragePaths, subscribeStoragePaths } from '@/sync/domains/state/storageSubscriptions';
import type { UserProfile } from '@/sync/domains/social/friendTypes';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';
import { createPendingQueueRequest } from '@/sync/engine/pending/createPendingQueueRequest';
import { syncPerformanceTelemetry } from '@/sync/runtime/syncPerformanceTelemetry';
import { createAutomationRunFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';

import { createAuthoringMemoryDomain, type AuthoringMemoryDomain } from './authoringMemory';
import { createAutomationsDomain, type AutomationsDomain } from './automations';
import { createFriendsDomain, type FriendsDomain } from './friends';
import { createMachinePoolsDomain, type MachinePoolsDomain } from './machinePools';
import { createMessagesDomain } from './messages';
import { createPendingDomain, hasUncommittedLocalOutboundProjection, type PendingDomain } from './pending';
import { createTranscriptLoadingDomain, type TranscriptLoadingDomain } from './transcriptLoading';
import { createWorkflowRunsDomain, type WorkflowRunsDomain } from './workflowRuns';

function createPublishTrackedStore<S extends object>(
    initializer: (set: StoreApi<S>['setState'], get: StoreApi<S>['getState']) => S,
) {
    const store = createStore<S>()(initializer);
    let counting = false;
    let publishReads = 0;
    let suppressPublish = false;

    store.subscribe((nextState, prevState) => {
        if (suppressPublish) return;
        counting = true;
        try {
            publishStoragePaths(
                ['state'],
                nextState,
                prevState,
                { kind: 'state', state: nextState as any, previous: prevState as any },
            );
        } finally {
            counting = false;
        }
    });

    function measureKeyedWrite<K extends keyof S>(
        sliceKeys: readonly K[],
        mutate: () => void,
    ): { publishReads: number; bySlice: Record<string, number> } {
        const bySlice: Record<string, number> = {};
        const patched: Partial<S> = {};
        const current = store.getState();
        for (const sliceKey of sliceKeys) {
            const name = String(sliceKey);
            bySlice[name] = 0;
            const raw = current[sliceKey] as unknown as Record<PropertyKey, unknown>;
            patched[sliceKey] = new Proxy(raw, {
                get(target, prop, receiver) {
                    if (counting) {
                        publishReads += 1;
                        bySlice[name] = (bySlice[name] ?? 0) + 1;
                    }
                    return Reflect.get(target, prop, receiver);
                },
            }) as S[K];
        }
        suppressPublish = true;
        try {
            store.setState(patched);
        } finally {
            suppressPublish = false;
        }
        publishReads = 0;
        mutate();
        return { publishReads, bySlice };
    }

    return { store, measureKeyedWrite };
}

function makePending(
    id: string,
    overrides: Partial<PendingMessage> = {},
): PendingMessage {
    return {
        id,
        localId: id,
        createdAt: 1_000,
        updatedAt: 1_000,
        source: 'local_outbound',
        deliveryStatus: 'accepted',
        text: `pending-${id}`,
        rawRecord: { role: 'user', content: { type: 'text', text: `pending-${id}` } } as any,
        ...overrides,
    };
}

function makeCommittedUserNormalized(index: number, overrides: Record<string, unknown> = {}) {
    return {
        id: `committed-msg-${index}`,
        seq: index + 1,
        localId: `committed-local-${index}`,
        createdAt: 1_000 + index,
        isSidechain: false,
        role: 'user',
        content: { type: 'text', text: `message-${index}` },
        ...overrides,
    } as any;
}

function makeUserProfile(id: string, overrides: Partial<UserProfile> = {}): UserProfile {
    return {
        id,
        name: `User ${id}`,
        firstName: id,
        lastName: null,
        username: id,
        bio: null,
        avatar: null,
        badges: [],
        status: 'friend',
        publicKey: null,
        ...overrides,
    };
}

function makeMachinePoolView(id: string, revision: number): MachinePoolViewV1 {
    return {
        pool: {
            id,
            name: `Pool ${id}`,
            description: null,
            revision,
            createdAt: 1,
            updatedAt: revision,
            members: [],
        },
        availability: {
            state: 'known',
            connectedCount: 0,
            enabledCount: 0,
        },
    };
}

function makeAutomationSummary(id: string, templateVersion = 1) {
    return createAutomationDefinitionSummary(AutomationDefinitionListItemSchema.parse({
        id,
        name: `Automation ${id}`,
        description: null,
        enabled: true,
        triggers: [{
            id: `trigger-${id}`,
            revision: 1,
            enabled: true,
            createdAt: 1,
            updatedAt: 2,
            kind: 'pluginEvent',
            eventRef: { pluginId: 'happier.scm.github', localId: 'repository-event-v1' },
            sourceSelectorId: '11111111-1111-4111-8111-111111111111',
            sourceContractVersion: 1,
            observation: {
                kind: 'checkpointedPull',
                watcher: {
                    machineId: 'machine-1',
                    machineInstallationId: 'installation-1',
                    pluginId: 'happier.scm.github',
                    materializationId: 'materialization-1',
                },
            },
            sourceStatus: null,
            sourceCatalogStatus: null,
        }],
        targetType: 'existingSession',
        existingSessionId: `session-${id}`,
        templateVersion,
        lastRunAt: null,
        createdAt: 1,
        updatedAt: templateVersion + 1,
        assignments: [],
    }));
}

function makeTriggerSet(automationId: string, sessionId: string, revision = 1) {
    return WorkflowTriggerSetV1Schema.parse({
        automationId,
        revision,
        enabled: true,
        health: 'available',
        scopeSessionId: sessionId,
        triggers: [{
            id: `trigger-${automationId}`,
            revision,
            enabled: true,
            createdAt: 1,
            updatedAt: revision + 1,
            kind: 'pluginEvent',
            eventRef: { pluginId: 'happier.scm.github', localId: 'repository-event-v1' },
            sourceSelectorId: '11111111-1111-4111-8111-111111111111',
            sourceContractVersion: 1,
            observation: {
                kind: 'checkpointedPull',
                watcher: {
                    machineId: 'machine-1',
                    machineInstallationId: 'installation-1',
                    pluginId: 'happier.scm.github',
                    materializationId: 'materialization-1',
                },
            },
            sourceStatus: null,
            sourceCatalogStatus: null,
            triggerDefinitionEnvelope: '{"t":"plain","v":{}}',
        }],
    });
}

describe('UI sync store domains: pending O(1) lookup and markChangedStorageKeys contracts', () => {
    it('uses reducerState.localIds in O(1) per pending item instead of O(K x M) Object.values(messagesById) scans', () => {
        syncPerformanceTelemetry.configure({ enabled: false });

        let state: any = {
            sessions: {},
            sessionListRowsByServerId: {},
            ordinarySessionListMembershipByServerId: {},
            archivedSessionListMembershipByServerId: {},
            sessionListViewData: null,
            sessionListViewDataByServerId: {},
            machines: {},
            machineDisplayById: {},
            settings: {},
            sessionPending: {},
            sessionMessages: {},
        };
        const get = () => state;
        const set = (updater: any) => {
            const next = typeof updater === 'function' ? updater(state) : updater;
            if (next === state) return;
            state = { ...state, ...next };
        };
        const messages = createMessagesDomain({ get, set } as any);
        const pending = createPendingDomain({ get, set } as any);
        state = { ...state, ...messages, ...pending };

        const SESSION_ID = 's-large';
        const MESSAGE_COUNT = 400;
        const PENDING_COUNT = 20;

        messages.applyMessages(
            SESSION_ID,
            Array.from({ length: MESSAGE_COUNT }, (_, i) => makeCommittedUserNormalized(i)),
        );

        let ownKeysCalls = 0;
        let getCalls = 0;
        const rawMessagesById = state.sessionMessages[SESSION_ID].messagesById;
        const trackedMessagesById = new Proxy(rawMessagesById, {
            ownKeys(target) {
                ownKeysCalls += 1;
                return Reflect.ownKeys(target);
            },
            get(target, prop, receiver) {
                getCalls += 1;
                return Reflect.get(target, prop, receiver);
            },
        });
        state.sessionMessages[SESSION_ID] = {
            ...state.sessionMessages[SESSION_ID],
            messagesById: trackedMessagesById,
            messagesMap: trackedMessagesById,
        };

        // 20 uncommitted locally-owned outbound projections
        for (let i = 0; i < PENDING_COUNT; i += 1) {
            pending.upsertPendingMessage(SESSION_ID, makePending(`uncommitted-${i}`));
        }
        // Upserting an already-committed local_outbound message must be rejected in O(1)
        pending.upsertPendingMessage(SESSION_ID, makePending('committed-local-10'));
        expect(state.sessionPending[SESSION_ID].messages).toHaveLength(PENDING_COUNT);

        // Snapshot with a committed local_outbound (dropped), committed server_pending (preserved),
        // and new server_pending (kept), while retaining all 20 uncommitted local_outbound rows
        pending.applyPendingSnapshot(SESSION_ID, {
            messages: [
                makePending('committed-local-5', { source: 'local_outbound' }),
                makePending('server-committed', { localId: 'committed-local-6', source: 'server_pending' }),
                makePending('server-fresh', { localId: 'server-fresh', source: 'server_pending' }),
            ],
            discarded: [],
        });
        expect(state.sessionPending[SESSION_ID].messages.map((m: PendingMessage) => m.id)).toEqual([
            'server-committed',
            'server-fresh',
            ...Array.from({ length: PENDING_COUNT }, (_, i) => `uncommitted-${i}`),
        ]);

        // pruneServerPendingMessages retires server_pending rows and retains all 20 uncommitted local rows
        pending.pruneServerPendingMessages(SESSION_ID);
        expect(state.sessionPending[SESSION_ID].messages.map((m: PendingMessage) => m.id)).toEqual(
            Array.from({ length: PENDING_COUNT }, (_, i) => `uncommitted-${i}`),
        );

        // hasUncommittedLocalOutboundProjection returns true without scanning transcript
        expect(hasUncommittedLocalOutboundProjection(state, SESSION_ID)).toBe(true);

        // Zero full-transcript enumerations; property reads scale with committed candidate hits only
        expect(ownKeysCalls).toBe(0);
        expect(getCalls).toBeLessThanOrEqual(PENDING_COUNT * 2);
    });

    it('preserves recovered-history and non-user-text semantics and batches fallback scans when reducerState is absent', () => {
        syncPerformanceTelemetry.configure({ enabled: false });

        let state: any = {
            sessions: {},
            sessionListRowsByServerId: {},
            ordinarySessionListMembershipByServerId: {},
            archivedSessionListMembershipByServerId: {},
            sessionListViewData: null,
            sessionListViewDataByServerId: {},
            machines: {},
            machineDisplayById: {},
            settings: {},
            sessionPending: {},
            sessionMessages: {},
        };
        const get = () => state;
        const set = (updater: any) => {
            const next = typeof updater === 'function' ? updater(state) : updater;
            if (next === state) return;
            state = { ...state, ...next };
        };
        const messages = createMessagesDomain({ get, set } as any);
        const pending = createPendingDomain({ get, set } as any);
        state = { ...state, ...messages, ...pending };

        // 1. Reducer-backed session: recovered-history user message & agent message sharing localId
        //    must NOT be treated as committed user-text proof.
        messages.applyMessages('s-edge', [
            makeCommittedUserNormalized(0, {
                localId: 'history-local',
                transcriptObservationProvenance: { kind: 'non_dependent', source: 'history' },
            }),
            {
                id: 'agent-stream-1',
                seq: 2,
                localId: 'agent-local',
                createdAt: 2_000,
                isSidechain: false,
                role: 'agent',
                content: [{ type: 'text', text: 'streamed' }],
                meta: {
                    happierStreamSegmentV1: {
                        v: 1,
                        segmentKind: 'assistant',
                        segmentLocalId: 'agent-local',
                        segmentState: 'complete',
                    },
                },
            } as any,
        ]);

        expect(state.sessionMessages['s-edge'].reducerState.localIds.has('agent-local')).toBe(true);
        pending.applyPendingMessages('s-edge', [
            makePending('history-local'),
            makePending('agent-local'),
        ]);
        expect(state.sessionPending['s-edge'].messages.map((m: PendingMessage) => m.localId)).toEqual([
            'history-local',
            'agent-local',
        ]);

        // 2. Synthetic fixture without reducerState: K=20 pending items over M=300 messages
        //    must scan messagesById once (O(M)) instead of K times (O(K x M)).
        const MESSAGE_COUNT = 300;
        const PENDING_COUNT = 20;
        const rawSynthetic: Record<string, any> = {};
        for (let i = 0; i < MESSAGE_COUNT; i += 1) {
            rawSynthetic[`m-${i}`] = {
                id: `m-${i}`,
                kind: 'user-text',
                localId: `syn-local-${i}`,
                createdAt: 1_000 + i,
                text: `msg-${i}`,
            };
        }
        let ownKeysCalls = 0;
        let getCalls = 0;
        const trackedSynthetic = new Proxy(rawSynthetic, {
            ownKeys(target) {
                ownKeysCalls += 1;
                return Reflect.ownKeys(target);
            },
            get(target, prop, receiver) {
                getCalls += 1;
                return Reflect.get(target, prop, receiver);
            },
        });
        state.sessionMessages['s-synthetic'] = { messagesById: trackedSynthetic };
        // Seed 19 committed local_outbound + 1 uncommitted local_outbound directly
        state.sessionPending['s-synthetic'] = {
            messages: [
                ...Array.from({ length: PENDING_COUNT - 1 }, (_, i) => makePending(`syn-local-${i}`)),
                makePending('syn-uncommitted'),
            ],
            discarded: [],
            isLoaded: true,
        };

        ownKeysCalls = 0;
        getCalls = 0;
        expect(hasUncommittedLocalOutboundProjection(state, 's-synthetic')).toBe(true);
        expect(ownKeysCalls).toBe(1);
        expect(getCalls).toBeLessThanOrEqual(MESSAGE_COUNT);

        ownKeysCalls = 0;
        getCalls = 0;
        pending.pruneServerPendingMessages('s-synthetic');
        expect(state.sessionPending['s-synthetic'].messages.map((m: PendingMessage) => m.id)).toEqual([
            'syn-uncommitted',
        ]);
        expect(ownKeysCalls).toBe(1);
        expect(getCalls).toBeLessThanOrEqual(MESSAGE_COUNT);
    });

    it('marks exact changed sessionPending keys across all pending.ts writers for O(1) scoped dispatch', () => {
        const SESSION_COUNT = 120;
        const { store, measureKeyedWrite } = createPublishTrackedStore<PendingDomain>(
            (set, get) => createPendingDomain<PendingDomain>({ set, get }),
        );

        for (let i = 0; i < SESSION_COUNT; i += 1) {
            store.getState().upsertPendingMessage(`s-${i}`, makePending(`init-${i}`, { source: 'server_pending' }));
        }

        const woken: string[] = [];
        const unsubs = Array.from({ length: SESSION_COUNT }, (_, i) =>
            subscribeStoragePaths([['state', 'sessionPending', `s-${i}`]], () => woken.push(`s-${i}`)),
        );

        try {
            const scope = { serverId: 'home-a', accountId: 'acct-a' };
            const operations: Array<{ name: string; run: () => void; target: string }> = [
                {
                    name: 'setPendingReadState',
                    target: 's-0',
                    run: () => store.getState().setPendingReadState('s-0', scope, 'loading'),
                },
                {
                    name: 'applyPendingLoaded',
                    target: 's-0',
                    run: () => store.getState().applyPendingLoaded('s-0'),
                },
                {
                    name: 'applyPendingSnapshot',
                    target: 's-0',
                    run: () => store.getState().applyPendingSnapshot('s-0', {
                        messages: [makePending('snap-1', { source: 'server_pending' })],
                        discarded: [],
                        mainSnapshot: { scope, version: 1 },
                    }),
                },
                {
                    name: 'invalidatePendingMainSnapshot',
                    target: 's-0',
                    run: () => store.getState().invalidatePendingMainSnapshot('s-0', scope),
                },
                {
                    name: 'applyPendingMessages',
                    target: 's-0',
                    run: () => store.getState().applyPendingMessages('s-0', [
                        makePending('srv-1', { source: 'server_pending' }),
                        makePending('loc-1', { source: 'local_outbound' }),
                    ]),
                },
                {
                    name: 'applyDiscardedPendingMessages',
                    target: 's-0',
                    run: () => store.getState().applyDiscardedPendingMessages('s-0', [{
                        ...makePending('disc-1', { source: 'server_pending' }),
                        discardedAt: 2_000,
                        discardedReason: 'manual',
                    }]),
                },
                {
                    name: 'upsertPendingMessage',
                    target: 's-0',
                    run: () => store.getState().upsertPendingMessage('s-0', makePending('loc-2', { source: 'local_outbound' })),
                },
                {
                    name: 'pruneServerPendingMessages',
                    target: 's-0',
                    run: () => store.getState().pruneServerPendingMessages('s-0'),
                },
                {
                    name: 'removePendingMessage',
                    target: 's-0',
                    run: () => store.getState().removePendingMessage('s-0', 'loc-2'),
                },
            ];

            for (const op of operations) {
                woken.length = 0;
                const { bySlice } = measureKeyedWrite(['sessionPending'], op.run);
                expect(woken, op.name).toEqual([op.target]);
                expect(bySlice.sessionPending, op.name).toBe(1);
            }

            // Unsubscribed session write must visit 0 subscribed keys
            woken.length = 0;
            const { bySlice: offscreen } = measureKeyedWrite(['sessionPending'], () => {
                store.getState().upsertPendingMessage('s-offscreen', makePending('off-1'));
            });
            expect(woken).toEqual([]);
            expect(offscreen.sessionPending).toBe(0);
        } finally {
            for (const unsub of unsubs) unsub();
        }
    });

    it('preserves beyond-current mainSnapshot updates and AbortSignal cancellation on the real pending domain and request owner', async () => {
        const SESSION_COUNT = 40;
        const scope = { serverId: 'home-a', accountId: 'acct-a' };
        const otherScope = { serverId: 'home-b', accountId: 'acct-b' };
        const { store, measureKeyedWrite } = createPublishTrackedStore<PendingDomain>(
            (set, get) => createPendingDomain<PendingDomain>({ set, get }),
        );

        for (let i = 0; i < SESSION_COUNT; i += 1) {
            store.getState().applyPendingSnapshot(`s-${i}`, {
                messages: [makePending(`init-${i}`, { source: 'server_pending' })],
                discarded: [],
                mainSnapshot: { scope, version: 5 },
            });
        }

        const woken: string[] = [];
        const unsubs = Array.from({ length: SESSION_COUNT }, (_, i) =>
            subscribeStoragePaths([['state', 'sessionPending', `s-${i}`]], () => woken.push(`s-${i}`)),
        );

        try {
            // 1. Equal mainSnapshot revision stays quiet (0 notifications, 0 publish reads)
            const beforeState = store.getState();
            woken.length = 0;
            const equalRes = measureKeyedWrite(['sessionPending'], () => {
                store.getState().applyPendingSnapshot('s-0', {
                    messages: [makePending('init-0', { source: 'server_pending' })],
                    discarded: [],
                    mainSnapshot: { scope, version: 5 },
                });
            });
            expect(store.getState().sessionPending['s-0']).toBe(beforeState.sessionPending['s-0']);
            expect(woken).toEqual([]);
            expect(equalRes.bySlice.sessionPending).toBe(0);

            // 2. Beyond-current mainSnapshot update (version 5 -> 6) advances revision and wakes ONLY s-0
            woken.length = 0;
            const beyondRes = measureKeyedWrite(['sessionPending'], () => {
                store.getState().applyPendingSnapshot('s-0', {
                    messages: [
                        makePending('init-0', { source: 'server_pending' }),
                        makePending('beyond-6', { source: 'server_pending', updatedAt: 6_000 }),
                    ],
                    discarded: [],
                    mainSnapshot: { scope, version: 6 },
                });
            });
            expect(store.getState().sessionPending['s-0']?.mainSnapshot).toEqual({ scope, version: 6 });
            expect(store.getState().sessionPending['s-0']?.messages.map((m) => m.id)).toEqual(['init-0', 'beyond-6']);
            expect(woken).toEqual(['s-0']);
            expect(beyondRes.bySlice.sessionPending).toBe(1);

            // 3. Cross-scope invalidation is ignored (0 wakeups), matching-scope invalidation wakes ONLY s-0
            woken.length = 0;
            const foreignInvalidate = measureKeyedWrite(['sessionPending'], () => {
                store.getState().invalidatePendingMainSnapshot('s-0', otherScope);
            });
            expect(store.getState().sessionPending['s-0']?.mainSnapshot).toEqual({ scope, version: 6 });
            expect(woken).toEqual([]);
            expect(foreignInvalidate.bySlice.sessionPending).toBe(0);

            woken.length = 0;
            const ownedInvalidate = measureKeyedWrite(['sessionPending'], () => {
                store.getState().invalidatePendingMainSnapshot('s-0', scope);
            });
            expect(store.getState().sessionPending['s-0']?.mainSnapshot).toBeUndefined();
            expect(woken).toEqual(['s-0']);
            expect(ownedInvalidate.bySlice.sessionPending).toBe(1);

            // 4. Cancellation (AbortSignal): cancelling an in-flight pending write via upstream AbortController
            //    aborts immediately (never misclassified as timeout) and retires the locally owned projection in O(1)
            store.getState().upsertPendingMessage('s-0', makePending('cancel-local-1', { source: 'local_outbound' }));
            expect(hasUncommittedLocalOutboundProjection(store.getState(), 's-0')).toBe(true);

            let observedSignalAborted = false;
            let observedReason: unknown;
            const pendingRequest = createPendingQueueRequest({
                writeTimeoutMs: 60_000,
                request: async (_path, init) => await new Promise<Response>((_resolve, reject) => {
                    const onAbort = () => {
                        observedSignalAborted = init?.signal?.aborted === true;
                        observedReason = (init?.signal as (AbortSignal & { reason?: unknown }) | undefined)?.reason;
                        const error = new Error('aborted by caller');
                        error.name = 'AbortError';
                        reject(error);
                    };
                    if (init?.signal?.aborted) {
                        onAbort();
                        return;
                    }
                    init?.signal?.addEventListener('abort', onAbort, { once: true });
                }),
            });

            const callerAbort = new AbortController();
            const inflightWrite = pendingRequest('/v2/sessions/s-0/pending', {
                method: 'POST',
                signal: callerAbort.signal,
            });
            callerAbort.abort('user-cancelled');
            await expect(inflightWrite).rejects.toMatchObject({ name: 'AbortError' });
            expect(observedSignalAborted).toBe(true);
            expect(observedReason).toBe('user-cancelled');

            woken.length = 0;
            const cancelRetire = measureKeyedWrite(['sessionPending'], () => {
                store.getState().removePendingMessage('s-0', 'cancel-local-1');
            });
            expect(hasUncommittedLocalOutboundProjection(store.getState(), 's-0')).toBe(false);
            expect(woken).toEqual(['s-0']);
            expect(cancelRetire.bySlice.sessionPending).toBe(1);
        } finally {
            for (const unsub of unsubs) unsub();
        }
    });

    it('marks exact changed session keys across all transcriptLoading.ts writers for O(1) scoped dispatch', () => {
        const SESSION_COUNT = 120;
        const { store, measureKeyedWrite } = createPublishTrackedStore<TranscriptLoadingDomain>(
            (set, get) => createTranscriptLoadingDomain<TranscriptLoadingDomain>({ set, get }),
        );

        const woken: string[] = [];
        const unsubs: Array<() => void> = [];
        for (let i = 0; i < SESSION_COUNT; i += 1) {
            const sid = `tl-${i}`;
            unsubs.push(
                subscribeStoragePaths([['state', 'sessionCatchUpNewerInFlight', sid]], () => woken.push(`catchup:${sid}`)),
                subscribeStoragePaths([['state', 'sessionTailContiguousBoundary', sid]], () => woken.push(`tail:${sid}`)),
                subscribeStoragePaths([['state', 'sessionTranscriptLoadIssues', sid]], () => woken.push(`load:${sid}`)),
                subscribeStoragePaths([['state', 'sessionCloudTranscriptObservations', sid]], () => woken.push(`cloud:${sid}`)),
            );
        }

        try {
            const ops: Array<{
                name: string;
                slice: keyof Pick<
                    TranscriptLoadingDomain,
                    | 'sessionCatchUpNewerInFlight'
                    | 'sessionTailContiguousBoundary'
                    | 'sessionTranscriptLoadIssues'
                    | 'sessionCloudTranscriptObservations'
                >;
                expectedWake: string[];
                expectedReads: number;
                run: () => void;
            }> = [
                {
                    name: 'beginSessionCatchUpNewer',
                    slice: 'sessionCatchUpNewerInFlight',
                    expectedWake: ['catchup:tl-0'],
                    expectedReads: 1,
                    run: () => store.getState().beginSessionCatchUpNewer('tl-0'),
                },
                {
                    name: 'endSessionCatchUpNewer',
                    slice: 'sessionCatchUpNewerInFlight',
                    expectedWake: ['catchup:tl-0'],
                    expectedReads: 1,
                    run: () => store.getState().endSessionCatchUpNewer('tl-0'),
                },
                {
                    name: 'setSessionTailContiguousBoundary(set)',
                    slice: 'sessionTailContiguousBoundary',
                    expectedWake: ['tail:tl-0'],
                    expectedReads: 1,
                    run: () => store.getState().setSessionTailContiguousBoundary('tl-0', { kind: 'seq', seq: 12 }),
                },
                {
                    name: 'setSessionTailContiguousBoundary(clear)',
                    slice: 'sessionTailContiguousBoundary',
                    expectedWake: ['tail:tl-0'],
                    expectedReads: 1,
                    run: () => store.getState().setSessionTailContiguousBoundary('tl-0', null),
                },
                {
                    name: 'setSessionTranscriptLoadIssue(set)',
                    slice: 'sessionTranscriptLoadIssues',
                    expectedWake: ['load:tl-0'],
                    expectedReads: 1,
                    run: () => store.getState().setSessionTranscriptLoadIssue('tl-0', { kind: 'source_discontinuity' }),
                },
                {
                    name: 'setSessionTranscriptLoadIssue(clear)',
                    slice: 'sessionTranscriptLoadIssues',
                    expectedWake: ['load:tl-0'],
                    expectedReads: 1,
                    run: () => store.getState().setSessionTranscriptLoadIssue('tl-0', null),
                },
                {
                    name: 'setSessionCloudTranscriptObservation(unavailable)',
                    slice: 'sessionCloudTranscriptObservations',
                    expectedWake: ['cloud:tl-0'],
                    expectedReads: 1,
                    run: () => store.getState().setSessionCloudTranscriptObservation('tl-0', {
                        status: 'unavailable',
                        code: 'provider_unavailable',
                    }),
                },
                {
                    name: 'setSessionCloudTranscriptObservation(observed)',
                    slice: 'sessionCloudTranscriptObservations',
                    expectedWake: ['cloud:tl-0'],
                    expectedReads: 1,
                    run: () => store.getState().setSessionCloudTranscriptObservation('tl-0', {
                        status: 'observed',
                    }),
                },
                {
                    name: 'setSessionCloudTranscriptObservation(clear)',
                    slice: 'sessionCloudTranscriptObservations',
                    expectedWake: ['cloud:tl-0'],
                    expectedReads: 1,
                    run: () => store.getState().setSessionCloudTranscriptObservation('tl-0', null),
                },
                {
                    name: 'offscreen catchup write',
                    slice: 'sessionCatchUpNewerInFlight',
                    expectedWake: [],
                    expectedReads: 0,
                    run: () => store.getState().beginSessionCatchUpNewer('tl-offscreen'),
                },
            ];

            for (const op of ops) {
                woken.length = 0;
                const { bySlice } = measureKeyedWrite([op.slice], op.run);
                expect(woken, op.name).toEqual(op.expectedWake);
                expect(bySlice[op.slice], op.name).toBe(op.expectedReads);
            }
        } finally {
            for (const unsub of unsubs) unsub();
        }
    });

    it('marks exact changed keys in authoringMemory.ts, machinePools.ts, friends.ts, and automations.ts', () => {
        // 1. authoringMemory.ts
        {
            const { store, measureKeyedWrite } = createPublishTrackedStore<AuthoringMemoryDomain>(
                (set, get) => createAuthoringMemoryDomain<AuthoringMemoryDomain>({ set, get }),
            );
            const keys = [
                'recentMachinePaths',
                'lastUsedProfile',
                'workflowProjectTargetsByDefinitionId',
                'lastEngineSelectionsByScopeV1',
                'currentRememberedEngineSelectionsByScopeV1',
            ] as const;
            const woken: string[] = [];
            const unsubs = keys.map((key) =>
                subscribeStoragePaths([['state', 'authoringMemory', key]], () => woken.push(key)),
            );
            try {
                const applyRes = measureKeyedWrite(['authoringMemory'], () => {
                    store.getState().applyAuthoringMemory({ lastUsedProfile: 'profile-1' });
                });
                expect(woken).toEqual(['lastUsedProfile']);
                expect(applyRes.bySlice.authoringMemory).toBe(1);

                woken.length = 0;
                const resetRes = measureKeyedWrite(['authoringMemory'], () => {
                    store.getState().resetAuthoringMemory();
                });
                expect(woken).toEqual(['lastUsedProfile']);
                expect(resetRes.bySlice.authoringMemory).toBe(1);
            } finally {
                for (const unsub of unsubs) unsub();
            }
        }

        // 2. machinePools.ts
        {
            const SERVER_COUNT = 60;
            const { store, measureKeyedWrite } = createPublishTrackedStore<MachinePoolsDomain>(
                (set, get) => createMachinePoolsDomain<MachinePoolsDomain>({ set, get }),
            );
            for (let i = 0; i < SERVER_COUNT; i += 1) {
                store.getState().beginMachinePoolAccountScope(`home-${i}`, 'acct-1');
            }
            const woken: string[] = [];
            const unsubs: Array<() => void> = [];
            for (let i = 0; i < SERVER_COUNT; i += 1) {
                const sid = `home-${i}`;
                unsubs.push(
                    subscribeStoragePaths([['state', 'machinePoolListByServerId', sid]], () => woken.push(`list:${sid}`)),
                    subscribeStoragePaths([['state', 'machinePoolListStatusByServerId', sid]], () => woken.push(`status:${sid}`)),
                    subscribeStoragePaths([['state', 'machinePoolAccountIdByServerId', sid]], () => woken.push(`acct:${sid}`)),
                );
            }
            try {
                const poolId = '00000000-0000-4000-8000-000000000001';
                const scope = { sourceServerId: 'home-0', sourceAccountId: 'acct-1' };

                woken.length = 0;
                const r1 = measureKeyedWrite(['machinePoolListByServerId', 'machinePoolListStatusByServerId'], () => {
                    store.getState().replaceMachinePools([makeMachinePoolView(poolId, 1)], scope);
                });
                expect(woken).toEqual(['list:home-0', 'status:home-0']);
                expect(r1.bySlice.machinePoolListByServerId).toBe(1);
                expect(r1.bySlice.machinePoolListStatusByServerId).toBe(1);

                woken.length = 0;
                const r2 = measureKeyedWrite(['machinePoolListByServerId'], () => {
                    store.getState().patchMachinePool(makeMachinePoolView(poolId, 2), scope);
                });
                expect(woken).toEqual(['list:home-0']);
                expect(r2.bySlice.machinePoolListByServerId).toBe(1);

                woken.length = 0;
                const r3 = measureKeyedWrite(['machinePoolListStatusByServerId'], () => {
                    store.getState().setMachinePoolListStatus('home-0', 'loading');
                });
                expect(woken).toEqual(['status:home-0']);
                expect(r3.bySlice.machinePoolListStatusByServerId).toBe(1);

                woken.length = 0;
                const r4 = measureKeyedWrite(['machinePoolListByServerId'], () => {
                    store.getState().removeMachinePool(poolId, scope);
                });
                expect(woken).toEqual(['list:home-0']);
                expect(r4.bySlice.machinePoolListByServerId).toBe(1);

                woken.length = 0;
                const r5 = measureKeyedWrite(
                    ['machinePoolListByServerId', 'machinePoolListStatusByServerId', 'machinePoolAccountIdByServerId'],
                    () => {
                        store.getState().beginMachinePoolAccountScope('home-0', 'acct-2');
                    },
                );
                expect(woken).toEqual(['list:home-0', 'status:home-0', 'acct:home-0']);
                expect(r5.bySlice.machinePoolListByServerId).toBe(1);
                expect(r5.bySlice.machinePoolListStatusByServerId).toBe(1);
                expect(r5.bySlice.machinePoolAccountIdByServerId).toBe(1);

                woken.length = 0;
                const r6 = measureKeyedWrite(
                    ['machinePoolListByServerId', 'machinePoolListStatusByServerId', 'machinePoolAccountIdByServerId'],
                    () => {
                        store.getState().clearMachinePoolsForServer('home-0');
                    },
                );
                expect(woken).toEqual(['acct:home-0']);
                expect(r6.bySlice.machinePoolAccountIdByServerId).toBe(1);
            } finally {
                for (const unsub of unsubs) unsub();
            }
        }

        // 3. friends.ts
        {
            const USER_COUNT = 60;
            type FriendsState = FriendsDomain & { profile: { id: string } };
            const { store, measureKeyedWrite } = createPublishTrackedStore<FriendsState>((set, get) => ({
                profile: { id: 'me' },
                ...createFriendsDomain<FriendsState>({ set, get }),
            }));
            const friends = Array.from({ length: USER_COUNT }, (_, i) => makeUserProfile(`u-${i}`));
            store.getState().applyFriends(friends);
            store.getState().applyUsers(
                Object.fromEntries(Array.from({ length: USER_COUNT }, (_, i) => [`u-${i}`, makeUserProfile(`u-${i}`)])),
            );
            const woken: string[] = [];
            const unsubs: Array<() => void> = [];
            for (let i = 0; i < USER_COUNT; i += 1) {
                const uid = `u-${i}`;
                unsubs.push(
                    subscribeStoragePaths([['state', 'friends', uid]], () => woken.push(`friend:${uid}`)),
                    subscribeStoragePaths([['state', 'users', uid]], () => woken.push(`user:${uid}`)),
                );
            }
            try {
                woken.length = 0;
                const f1 = measureKeyedWrite(['friends'], () => {
                    store.getState().applyFriends(friends.slice(1).map((friend) =>
                        friend.id === 'u-1' ? { ...friend, name: 'Renamed' } : friend));
                });
                expect(woken.sort()).toEqual(['friend:u-0', 'friend:u-1']);
                expect(f1.bySlice.friends).toBe(2);

                woken.length = 0;
                const f2 = measureKeyedWrite(['friends'], () => {
                    store.getState().applyRelationshipUpdate({
                        fromUserId: 'me',
                        toUserId: 'u-1',
                        status: 'none',
                        action: 'deleted',
                        timestamp: 2,
                    });
                });
                expect(woken).toEqual(['friend:u-1']);
                expect(f2.bySlice.friends).toBe(1);

                woken.length = 0;
                const u1 = measureKeyedWrite(['users'], () => {
                    store.getState().applyUsers({ 'u-0': makeUserProfile('u-0', { bio: 'Updated' }) });
                });
                expect(woken).toEqual(['user:u-0']);
                expect(u1.bySlice.users).toBe(1);
            } finally {
                for (const unsub of unsubs) unsub();
            }
        }

        // 4. automations.ts
        {
            const AUTOMATION_COUNT = 60;
            type AutoState = AutomationsDomain & WorkflowRunsDomain & {
                profileScope: { serverId: string; accountId: string };
            };
            const { store, measureKeyedWrite } = createPublishTrackedStore<AutoState>((set, get) => ({
                profileScope: { serverId: 'home-a', accountId: 'acct-a' },
                ...createWorkflowRunsDomain<AutoState>({ set, get }),
                ...createAutomationsDomain<AutoState>({ set, get }),
            }));
            store.getState().applyAutomations(
                Array.from({ length: AUTOMATION_COUNT }, (_, i) => makeAutomationSummary(`a-${i}`, 1)),
                null,
            );
            for (let i = 0; i < AUTOMATION_COUNT; i += 1) {
                store.getState().setAutomationRuns(
                    `a-${i}`,
                    [createAutomationRunFixture({ id: `run-${i}`, automationId: `a-${i}` })],
                    null,
                );
                store.getState().applyWorkflowTriggerSetPage({
                    queryKey: `session:s-${i}`,
                    sets: [makeTriggerSet(`a-${i}`, `s-${i}`, 1)],
                });
            }

            const woken: string[] = [];
            const unsubs: Array<() => void> = [];
            for (let i = 0; i < AUTOMATION_COUNT; i += 1) {
                const aid = `a-${i}`;
                const qid = `session:s-${i}`;
                unsubs.push(
                    subscribeStoragePaths([['state', 'automations', aid]], () => woken.push(`auto:${aid}`)),
                    subscribeStoragePaths([['state', 'automationRunIdsByAutomationId', aid]], () => woken.push(`runs:${aid}`)),
                    subscribeStoragePaths([['state', 'workflowTriggerSetsById', aid]], () => woken.push(`tset:${aid}`)),
                    subscribeStoragePaths([['state', 'workflowTriggerSetIdsByQuery', qid]], () => woken.push(`tquery:${qid}`)),
                );
            }

            try {
                woken.length = 0;
                const a1 = measureKeyedWrite(['automations'], () => {
                    store.getState().upsertAutomation(makeAutomationSummary('a-0', 2));
                });
                expect(woken).toEqual(['auto:a-0']);
                expect(a1.bySlice.automations).toBe(1);

                woken.length = 0;
                const a2 = measureKeyedWrite(['automationRunIdsByAutomationId'], () => {
                    store.getState().upsertAutomationRun(
                        createAutomationRunFixture({ id: 'run-new', automationId: 'a-0', updatedAt: 10, createdAt: 10 }),
                    );
                });
                expect(woken).toEqual(['runs:a-0']);
                expect(a2.bySlice.automationRunIdsByAutomationId).toBe(1);

                woken.length = 0;
                const a3 = measureKeyedWrite(['workflowTriggerSetsById', 'workflowTriggerSetIdsByQuery'], () => {
                    store.getState().applyWorkflowTriggerSetPage({
                        queryKey: 'session:s-0',
                        sets: [makeTriggerSet('a-0', 's-0', 2), makeTriggerSet('a-extra', 's-0', 1)],
                    });
                });
                expect(woken).toEqual(['tset:a-0', 'tquery:session:s-0']);
                expect(a3.bySlice.workflowTriggerSetsById).toBe(1);
                expect(a3.bySlice.workflowTriggerSetIdsByQuery).toBe(1);

                woken.length = 0;
                const a4 = measureKeyedWrite(
                    ['automations', 'automationRunIdsByAutomationId', 'workflowTriggerSetsById', 'workflowTriggerSetIdsByQuery'],
                    () => {
                        store.getState().removeAutomation('a-0', 3);
                    },
                );
                expect(woken).toEqual(['auto:a-0', 'runs:a-0', 'tset:a-0', 'tquery:session:s-0']);
                expect(a4.bySlice.automations).toBe(1);
                expect(a4.bySlice.automationRunIdsByAutomationId).toBe(1);
                expect(a4.bySlice.workflowTriggerSetsById).toBe(1);
                expect(a4.bySlice.workflowTriggerSetIdsByQuery).toBe(1);

                // Delayed ACK for the removed revision beyond the previously displayed revision (2 -> 3)
                // must not resurrect a-0 or wake any subscriber.
                woken.length = 0;
                const delayedAfterDelete = measureKeyedWrite(
                    ['workflowTriggerSetsById', 'workflowTriggerSetIdsByQuery'],
                    () => {
                        store.getState().upsertWorkflowTriggerSet({
                            queryKey: 'session:s-0',
                            set: makeTriggerSet('a-0', 's-0', 3),
                        });
                    },
                );
                expect(store.getState().workflowTriggerSetsById['a-0']).toBeUndefined();
                expect(woken).toEqual([]);
                expect(delayedAfterDelete.bySlice.workflowTriggerSetsById).toBe(0);
            } finally {
                for (const unsub of unsubs) unsub();
            }
        }
    });
});
