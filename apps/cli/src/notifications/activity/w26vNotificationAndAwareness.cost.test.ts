import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    accountSettingsParse,
    SessionAwarenessProjectionV1Schema,
} from '@happier-dev/protocol';
import { NotificationChannelRecordV1Schema } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import * as policyDecision from '@happier-dev/protocol/account/settings/attentionDeliveryPolicyDecision';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import axios from 'axios';
import {
    resetActiveAccountSettingsSnapshotForTests,
    setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { PinnedHttpStreamResponse } from '@/network/pinnedHttp';
import {
    dispatchActivityNotificationAsync,
    listActivityNotificationChannels,
} from './dispatchActivityNotification';
import { createCliAwarenessActionDeps } from '@/session/actions/cliActionDeps/awareness';

vi.mock('axios', async (importOriginal) => {
    const actual = await importOriginal<typeof import('axios')>();
    return { ...actual, default: { ...actual.default, get: vi.fn(), patch: vi.fn(), isAxiosError: () => false } };
});

vi.mock('@/api/session/sockets', () => ({
    createUserScopedSocketConnection: () => {
        const socket = Object.assign(new EventEmitter(), { connected: false, connect() {}, disconnect() {}, close() {} });
        return { socket, transport: createSocketTransportAdapter(socket) };
    },
}));

afterEach(() => {
    resetActiveAccountSettingsSnapshotForTests();
    vi.restoreAllMocks();
});

describe('W26-V CLI notification & awareness delivery cost contracts', () => {
    it('overlaps push token fetch and plugin host channel discovery concurrently in listActivityNotificationChannels', async () => {
        const settings = accountSettingsParse({
            attentionDeliveryPolicyV1: { v: 1, channels: { expo_push: { enabled: true } } },
        });
        const expoChannel = NotificationChannelRecordV1Schema.parse({
            v: 1,
            kind: 'expo_push',
            id: 'expo-default',
            enabled: true,
            topics: {},
        });
        setActiveAccountSettingsSnapshot({
            settings,
            source: 'network',
            rawSettings: {},
            settingsVersion: 1,
            loadedAtMs: 1,
            settingsSecretsReadKeys: [],
            scopeKey: 'w26v-list-channels-parallel',
            notificationChannelCatalog: {
                status: 'ready',
                revision: 1,
                diagnostics: [],
                channels: [expoChannel],
            },
        });

        let inFlight = 0;
        let maxInFlight = 0;
        let releaseBarrier!: () => void;
        const barrier = new Promise<void>((resolve) => {
            releaseBarrier = resolve;
        });

        const enter = async () => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            if (inFlight >= 2) releaseBarrier();
            await Promise.race([barrier, new Promise((resolve) => setTimeout(resolve, 60))]);
            inFlight -= 1;
        };

        const channels = await listActivityNotificationChannels({
            settings,
            pushTokenReader: {
                fetchPushTokens: async () => {
                    await enter();
                    return [{ id: 't1', token: 'ExponentPushToken[abc]', createdAt: 1, updatedAt: 1 }];
                },
            },
            pluginNotifications: {
                availableHostChannels: async () => {
                    await enter();
                    return [{ value: 'plug-1', label: 'Plugin 1', kind: 'plugin' as const }];
                },
            },
        });

        expect(channels).toHaveLength(2);
        // BEFORE: serial await (maxInFlight === 1). AFTER: concurrent Promise.all (maxInFlight === 2).
        expect(maxInFlight).toBe(2);
    });

    it('evaluates webhook delivery policy decision once per dispatch instead of 3xW across 5 webhook channels', async () => {
        const settings = accountSettingsParse({
            attentionDeliveryPolicyV1: { v: 1, channels: { webhook: { enabled: true } } },
        });
        const webhookChannels = Array.from({ length: 5 }, (_, i) =>
            NotificationChannelRecordV1Schema.parse({
                v: 1,
                kind: 'webhook',
                id: `wh-${i + 1}`,
                topics: {},
                url: `https://receiver-${i + 1}.example/hook`,
                signingSecretRef: null,
            }),
        );
        setActiveAccountSettingsSnapshot({
            settings,
            source: 'network',
            rawSettings: {},
            settingsVersion: 1,
            loadedAtMs: 1,
            settingsSecretsReadKeys: [],
            scopeKey: 'w26v-webhook-decision-memo',
            notificationChannelCatalog: {
                status: 'ready',
                revision: 1,
                diagnostics: [],
                channels: webhookChannels,
            },
        });

        const decisionSpy = vi.spyOn(policyDecision, 'resolveAttentionDeliveryPolicyDecision');
        const openPinnedStream = vi.fn(async (): Promise<PinnedHttpStreamResponse> => ({
            status: 200,
            headers: {},
            contentLength: 0,
            read: async () => null,
            cancel() {},
        }));

        const outcome = await dispatchActivityNotificationAsync({
            settings,
            pluginNotifications: null,
            event: { topic: 'notify_me', message: 'Decision cache check' },
            webhookNetwork: {
                resolveAddresses: async () => ['93.184.216.34'],
                openPinnedStream,
            },
        });

        expect(outcome.deliveredChannels).toBe(5);
        const webhookDecisionCalls = decisionSpy.mock.calls.filter(([input]) => input.channel === 'webhook').length;
        // BEFORE: 15 calls (3x5 across flatMap, signing preflight, and dispatch loop).
        // AFTER: 1 call (memoized per channel kind per dispatch!).
        expect(webhookDecisionCalls).toBe(1);
    });

    it('overlaps readAwareness and fetchSessionTurnsProjection concurrently in sessionAwarenessWait(turn_terminal)', async () => {
        const sessionId = 'c123456789012345678901234';
        const turnId = 'turn-w26v-1';
        const credentials = { token: 'w26v-overlap-token', encryption: null } as const;
        const awarenessFixture = SessionAwarenessProjectionV1Schema.parse({
            v: 1,
            sessionId,
            lifecycle: 'ready',
            runtime: 'idle',
            freshness: 'live',
            encryption: 'plain',
            availability: 'complete',
            operational: { primary: 'none', reasons: [] },
        });

        let inFlight = 0;
        let maxInFlight = 0;
        let releaseBarrier!: () => void;
        const barrier = new Promise<void>((resolve) => {
            releaseBarrier = resolve;
        });

        const enter = async () => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            if (inFlight >= 2) releaseBarrier();
            await Promise.race([barrier, new Promise((resolve) => setTimeout(resolve, 60))]);
            inFlight -= 1;
        };

        vi.mocked(axios.get).mockImplementation(async (url) => {
            await enter();
            const target = String(url);
            if (target.includes(`/v1/sessions/${sessionId}/turns`)) {
                return {
                    status: 200,
                    data: {
                        v: 1,
                        sessionId,
                        updatedAt: 1_700_000_001_000,
                        turns: [{
                            turnId,
                            agentId: 'codex',
                            status: 'completed',
                            startedAt: 1_700_000_000_000,
                            terminalAt: 1_700_000_001_000,
                            updatedAt: 1_700_000_001_000,
                        }],
                    },
                };
            }
            throw new Error(`Unexpected GET ${target}`);
        });

        const awarenessDeps = createCliAwarenessActionDeps(
            { credentials, serverId: 'home-1', token: credentials.token },
            {
                isSameActionHomeId: () => true,
                resolveServerRequestHeaders: () => ({ Authorization: `Bearer ${credentials.token}` }),
                readServerFeaturesSnapshot: async () => undefined,
            },
        );

        const result = await awarenessDeps.sessionAwarenessWait!({
            context: {},
            input: {
                target: { kind: 'session', serverId: 'home-1', sessionId },
                condition: { kind: 'turn_terminal', turnId },
            },
            options: { condition: { kind: 'turn_terminal', turnId }, timeoutMs: null, deadlineMs: Date.now() + 5_000 },
            readAwareness: async () => {
                await enter();
                return awarenessFixture;
            },
        });

        expect(result).toMatchObject({ disposition: 'matched' });
        // BEFORE: serial await readAwareness() -> await fetchSessionTurnsProjection() (maxInFlight === 1).
        // AFTER: overlapped concurrently (maxInFlight === 2).
        expect(maxInFlight).toBe(2);
    });
});
