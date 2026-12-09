import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import {
    FeaturesResponseSchema,
    buildLiveActivityRemoteUpdateCapabilityDiagnostics,
} from '@happier-dev/protocol';

import { createHomeWidgetPublisher, type HomeWidgetStorage } from './adapters/ios/widgets/homeWidgetPublisher';
import type { HomeWidgetSubject } from './adapters/ios/widgets/homeWidgetData';
import { resolveLiveActivityRemoteRegistrationPlan } from './adapters/ios/runtime/liveActivityRemoteTargetRuntime';
import { AttentionDeviceOverridesV1Schema } from '@/sync/domains/settings/attentionDeviceOverridesV1';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { localSettingsDefaults } from '@/sync/domains/settings/localSettings';
import {
    createActivityStoreSigner,
    observeActivityStore,
    readActivityStoreChangeScope,
} from './source/activityStoreSignatures';
import { createActivityAttentionStoreSourceSelector } from './source/createActivityAttentionStoreSourceSelector';
import { fetchAndApplyFeed } from '@/sync/engine/social/syncFeed';
import { createFeedDomain } from '@/sync/store/domains/feed';
import type { FeedItem } from '@/sync/domains/social/feedTypes';
import type { StorageState } from '@/sync/store/types';
import { FeedResponseSchema } from '@/sync/domains/social/feedTypes';
import type { ServerFetch } from '@/sync/http/client';

vi.mock('expo-constants', () => ({
    default: {
        expoConfig: {
            ios: { bundleIdentifier: 'dev.happier.custom' },
            plugins: [['expo-widgets', { enablePushNotifications: true, widgets: [] }]],
        },
        installationId: 'device-1',
    },
}));

vi.mock('@/sync/api/session/apiLiveActivityTargets', () => ({
    registerLiveActivityTarget: vi.fn(async () => ({ targetId: 'target-1' })),
    markLiveActivityTargetEnded: vi.fn(async () => undefined),
}));

vi.mock('@/sync/domains/state/pushTokenRegistration', () => ({
    loadLastRegisteredExpoPushToken: () => null,
}));

vi.mock('@/log', () => ({
    log: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

function makeWidgetSubject(index: number, overrides: Partial<HomeWidgetSubject> = {}): HomeWidgetSubject {
    const id = index.toString(16).padStart(64, '0');
    return {
        kind: index % 2 === 0 ? 'sessions' : 'usage',
        id,
        title: `Subject ${index}`,
        subtitle: `Sub ${index}`,
        source: 'home',
        glyph: 'terminal',
        recency: 1000 + index,
        state: 'ok',
        privacy: 'include_preview',
        unit: { kind: 'count' },
        window: { start: 0, end: 1000, label: 'Now' },
        data: { template: 'figure', value: index },
        ...overrides,
    };
}

function makeFeedItem(counter: number): FeedItem {
    return {
        id: `feed-${counter}`,
        cursor: `0-${counter}`,
        counter,
        createdAt: counter,
        repeatKey: null,
        body: { kind: 'text', text: `Item ${counter}` },
    };
}

describe('W30-I UI widgets, Live Activity, activity source & feed cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('U1: homeWidgetPublisher skips JSON.parse and JSON.stringify on unchanged steady-state publishes while propagating real changes', async () => {
        const subjects = Array.from({ length: 8 }, (_, idx) => makeWidgetSubject(idx + 1));
        const placementsJson = JSON.stringify({
            v: 1,
            placements: subjects.slice(0, 4).map((subject, idx) => ({
                id: `pin-${idx}`,
                kind: subject.kind,
                entityId: subject.id,
                showSensitive: true,
            })),
        });
        const files = new Map<string, string>([['placements.json', placementsJson]]);
        const reloads: Array<ReadonlySet<string>> = [];
        const storage: HomeWidgetStorage = {
            read: async (name) => files.get(name) ?? null,
            list: () => [...files.keys()],
            replace: async (name, contents) => { files.set(name, contents); },
            remove: (name) => { files.delete(name); },
            reload: (kinds) => { reloads.push(new Set(kinds)); },
        };

        const publisher = createHomeWidgetPublisher(storage);
        await publisher.publish(subjects);
        expect(reloads).toHaveLength(1);

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const parseSpy = vi.spyOn(JSON, 'parse');

        for (let i = 0; i < 15; i += 1) {
            await publisher.publish(subjects);
        }

        // Cost contract: 15 unchanged publishes perform 0 JSON.stringify and 0 JSON.parse
        expect(stringifySpy).toHaveBeenCalledTimes(0);
        expect(parseSpy).toHaveBeenCalledTimes(0);
        expect(reloads).toHaveLength(1);

        // Real-change control: modifying 1 subject publishes only its affected kind + pin and triggers reload
        const updatedSubjects = subjects.map((subject, idx) =>
            idx === 0 ? { ...subject, title: 'Updated Subject 1' } : subject,
        );
        await publisher.publish(updatedSubjects);
        expect(reloads).toHaveLength(2);
        expect(reloads[1]?.has('usage')).toBe(true);
        expect(files.get(`snapshot-${updatedSubjects[0]!.kind}-pin-0.json`)).toContain('Updated Subject 1');
    });

    it('U2: resolveLiveActivityRemoteRegistrationPlan caches immutable accountSettings/deviceOverrides parsing across reconciliations', () => {
        const featuresPayload = FeaturesResponseSchema.parse({
            features: {},
            capabilities: {
                liveActivities: {
                    remoteUpdates: buildLiveActivityRemoteUpdateCapabilityDiagnostics({
                        expoWidgetsPushNotificationsEnabled: true,
                        hostedRelay: { allowed: false, capabilityAvailable: false, providerImplemented: false },
                        directApns: { configured: true },
                        backgroundWake: { enabled: false },
                    }),
                },
            },
        });
        const accountSettings = {
            ...settingsDefaults,
            attentionDeliveryPolicyV1: {
                ...settingsDefaults.attentionDeliveryPolicyV1,
                v: 1 as const,
                liveActivityRemoteUpdates: {
                    ...settingsDefaults.attentionDeliveryPolicyV1.liveActivityRemoteUpdates,
                    enabled: true,
                    preferredMode: 'direct_apns' as const,
                    allowBackgroundWakeFallback: false,
                },
            },
        };
        const localSettings = {
            ...localSettingsDefaults,
            attentionDeviceOverridesV1: {
                ...localSettingsDefaults.attentionDeviceOverridesV1,
                v: 1 as const,
                liveActivities: {
                    ...localSettingsDefaults.attentionDeviceOverridesV1.liveActivities,
                    registerRemoteUpdateTargets: true,
                },
            },
        };
        const serverFeaturesSnapshot = {
            status: 'ready' as const,
            serverIds: ['server-a'],
            snapshotsByServerId: {
                'server-a': { status: 'ready' as const, features: featuresPayload },
            },
        };
        const snapshot = {
            serverId: 'server-a',
            sessionId: 'sess-1',
            activityName: 'HappierFocusLiveActivity',
            activityInstanceKey: 'server-a:HappierFocusLiveActivity:sess-1',
        } as never;

        const overrideParseSpy = vi.spyOn(AttentionDeviceOverridesV1Schema, 'parse');

        for (let i = 0; i < 40; i += 1) {
            const plan = resolveLiveActivityRemoteRegistrationPlan({
                snapshot,
                accountSettings,
                localSettings,
                serverFeaturesSnapshot,
            });
            expect(plan.status).toBe('remote_available');
            expect(plan.mode).toBe('direct_apns');
        }

        // Cost contract: 40 calls with same immutable settings parse device overrides at most once
        expect(overrideParseSpy.mock.calls.length).toBeLessThanOrEqual(1);

        // Real-change control: a new disabled settings revision immediately changes the plan
        const disabledPlan = resolveLiveActivityRemoteRegistrationPlan({
            snapshot,
            accountSettings: {
                ...accountSettings,
                attentionDeliveryPolicyV1: {
                    ...accountSettings.attentionDeliveryPolicyV1,
                    liveActivityRemoteUpdates: {
                        ...accountSettings.attentionDeliveryPolicyV1.liveActivityRemoteUpdates,
                        enabled: false,
                    },
                },
            },
            localSettings,
            serverFeaturesSnapshot,
        });
        expect(disabledPlan.status).toBe('disabled');
    });

    it('U3: activity source selector & signer avoid per-commit Set/Object.keys/workspace-ref work on unrelated commits and streamed chunks', () => {
        const sessionMessages: Record<string, any> = {};
        const sessions: Record<string, any> = {};
        for (let i = 0; i < 30; i += 1) {
            const id = `sess-${i}`;
            sessions[id] = { id, serverId: 'srv-1', active: true, presence: 'online', thinking: false, seq: 1 };
            sessionMessages[id] = { isLoaded: true, messagesVersion: 1, messageIdsOldestFirst: ['m1'] };
        }
        let workspaceRefReads = 0;
        const projectAccountRows = {
            scope: { serverId: 'srv-1', accountId: 'acct-1' },
            status: 'ready',
            coverage: 'complete',
            get workspaceRefs() {
                workspaceRefReads += 1;
                return [];
            },
            relationships: [],
            organizations: [],
            revisionsByPhysicalKey: {},
        };
        const baseState = {
            isDataReady: true,
            sessions,
            sessionListRowsByServerId: {},
            ordinarySessionListMembershipByServerId: { 'srv-1': Object.keys(sessions) },
            sessionListIndexByServerId: {},
            concurrentSessionListCacheByServerId: {},
            sessionMessages,
            sessionListRenderableDelta: {
                revision: 1,
                changedSessionIds: [],
                removedSessionIds: [],
            },
            sessionOrganizationTagAssignmentsBySessionKey: {},
            sessionOrganizationFolderAssignmentsBySessionKey: {},
            profileScope: { serverId: 'srv-1', accountId: 'acct-1' },
            projectAccountRows,
            settings: {},
        } as unknown as StorageState;

        // 1) Shared frozen empty change scope on unchanged commits
        const obs = observeActivityStore(baseState, baseState.sessionListRenderableDelta);
        const scopeA = readActivityStoreChangeScope(obs, baseState, baseState.sessionListRenderableDelta);
        const scopeB = readActivityStoreChangeScope(obs, baseState, baseState.sessionListRenderableDelta);
        expect(scopeA).toBe(scopeB);

        // 2) Unrelated store commits do not re-read workspace refs
        const selector = createActivityAttentionStoreSourceSelector({}, { includeSessionMessages: true });
        const first = selector(baseState);
        const readsAfterInitial = workspaceRefReads;
        for (let i = 0; i < 50; i += 1) {
            const nextState = { ...baseState, unrelatedCounter: i } as unknown as StorageState;
            expect(selector(nextState)).toBe(first);
        }
        expect(workspaceRefReads).toBe(readsAfterInitial);

        // 3) Streamed transcript chunks do not allocate Object.keys arrays in signTranscriptsOf
        const signer = createActivityStoreSigner({
            signSession: (s) => `${s.id}:${s.seq}`,
            signRow: (r) => r.id,
            fixedRowMemberships: [],
            transcripts: { fixedMemberships: [] },
        });
        signer.update(baseState, { complete: true }, { sessions: true, rows: true, membership: true, transcripts: true });

        const objectKeysSpy = vi.spyOn(Object, 'keys');
        for (let chunk = 2; chunk <= 31; chunk += 1) {
            const nextMessages = {
                ...sessionMessages,
                'sess-0': { isLoaded: true, messagesVersion: chunk, messageIdsOldestFirst: ['m1', `m${chunk}`] },
            };
            const nextState = { ...baseState, sessionMessages: nextMessages } as unknown as StorageState;
            const moved = signer.update(
                nextState,
                { complete: false, sessionIds: new Set(), ordinaryMembershipChanges: [] },
                { sessions: false, rows: false, membership: false, transcripts: true },
            );
            expect(moved).toBe(true);
        }
        expect(objectKeysSpy).toHaveBeenCalledTimes(0);
    });

    it('U4: syncFeed uses O(1) Set lookup across pages and feed domain skips full sort on single newest live pushes', async () => {
        // Part A: fetchAndApplyFeed O(N + M) vs O(N * M)
        const total = 450;
        const allServerItems = Array.from({ length: total }, (_, idx) => makeFeedItem(total - idx));
        const existingRaw = allServerItems.slice(250); // 200 existing items (counters 200..1)
        let existingIdReads = 0;
        const existingProxied = existingRaw.map((item) => new Proxy(item, {
            get(target, prop, receiver) {
                if (prop === 'id') existingIdReads += 1;
                return Reflect.get(target, prop, receiver);
            },
        }));

        const request = vi.fn<ServerFetch>(async (path) => {
            const { searchParams } = new URL(path, 'https://server.example.test');
            const before = searchParams.get('before');
            const after = searchParams.get('after');
            const limit = Number(searchParams.get('limit') ?? 100);
            const selected = allServerItems
                .filter((item) => before !== null ? item.counter < Number(before.slice(2))
                    : after !== null ? item.counter > Number(after.slice(2)) : true)
                .slice(0, limit + 1);
            return Response.json(FeedResponseSchema.parse({
                items: selected.slice(0, limit),
                hasMore: selected.length > limit,
            }));
        });

        let applied: FeedItem[] = [];
        await fetchAndApplyFeed({
            credentials: { token: 'tok', secret: 'sec' },
            getFeedItems: () => existingProxied,
            getFeedHead: () => existingRaw[0]!.cursor,
            assumeUsers: async () => {},
            getUsers: () => ({}),
            applyFeedItems: (items) => { applied = items; },
            request,
            log: { log: vi.fn() },
        });

        expect(applied.length).toBeGreaterThanOrEqual(250);
        // Cost contract: each existing item's id read ONCE to build Set (200 reads, not 200 * 250 = 50,000!)
        expect(existingIdReads).toBeLessThanOrEqual(existingRaw.length);

        // Part B: createFeedDomain skips O(N log N) sort on single-item newest live pushes & unchanged echoes
        type State = ReturnType<typeof createFeedDomain> & { friendsLoaded: boolean };
        const store = createStore<State>((set, get) => ({
            friendsLoaded: true,
            ...createFeedDomain<State>({ get, set }),
        }));
        store.getState().applyFeedItems(Array.from({ length: 300 }, (_, i) => makeFeedItem(i + 1)));

        const sortSpy = vi.spyOn(Array.prototype, 'sort');
        for (let nextCounter = 301; nextCounter <= 320; nextCounter += 1) {
            store.getState().applyFeedItems([makeFeedItem(nextCounter)]);
        }
        // Also test unchanged single-item echo
        const beforeEcho = store.getState();
        store.getState().applyFeedItems([makeFeedItem(320)]);
        expect(store.getState()).toBe(beforeEcho);

        // Cost contract: 0 full sorts across 20 newest single-item pushes + 1 unchanged echo
        expect(sortSpy).toHaveBeenCalledTimes(0);
        expect(store.getState().feedItems[0]?.counter).toBe(320);
        expect(store.getState().feedHead).toBe('0-320');
    });
});
