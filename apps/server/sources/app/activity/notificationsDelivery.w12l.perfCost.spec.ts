import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const boundary = await vi.hoisted(async () => ({
    tx: {} as Record<string, unknown>,
    createPrivateKeyCalls: 0,
    sendPushChunks: [] as unknown[][],
}));

vi.mock('node:crypto', async (original) => {
    const mod = await original<typeof import('node:crypto')>();
    return {
        ...mod,
        createPrivateKey: ((...args: Parameters<typeof mod.createPrivateKey>) => {
            boundary.createPrivateKeyCalls += 1;
            return mod.createPrivateKey(...args);
        }) as typeof mod.createPrivateKey,
    };
});

vi.mock('expo-server-sdk', () => {
    class MockExpo {
        static isExpoPushToken(token: unknown) {
            return typeof token === 'string' && token.startsWith('ExponentPushToken[');
        }
        chunkPushNotifications<T>(messages: T[]): T[][] {
            const chunks: T[][] = [];
            for (let i = 0; i < messages.length; i += 100) {
                chunks.push(messages.slice(i, i + 100));
            }
            return chunks;
        }
        async sendPushNotificationsAsync(chunk: unknown[]) {
            boundary.sendPushChunks.push(chunk);
            return chunk.map(() => ({ status: 'ok', id: 'ticket-1' }));
        }
    }
    return { Expo: MockExpo };
});

vi.mock('@/app/home/settings/requestHomeEnv', () => ({
    readRequestHomeEnv: async () => process.env,
}));

vi.mock('@/app/activity/liveActivities/providers/apnsLiveActivityHttp2Sender', () => ({
    sendApnsLiveActivityHttp2Request: async () => ({ status: 200, apnsId: 'apns-w12l-1' }),
}));

import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from 'fastify-type-provider-zod';
import { resolveLiveActivityRemoteTransportConfig } from './liveActivities/resolveLiveActivityRemoteTransport';
import { computeAccountActivityBadgeCountsInTx } from './accountActivityBadge';
import { backgroundDeliveryAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import {
    sendExpoBackgroundWakeLiveActivityUpdate,
    sendExpoBackgroundWakeLiveActivityUpdates,
} from './liveActivities/providers/expoBackgroundWakeProvider';
import { liveActivityHostedRelayRoutes } from '@/app/api/routes/activity/liveActivityHostedRelayRoutes';

afterEach(() => {
    boundary.createPrivateKeyCalls = 0;
    boundary.sendPushChunks = [];
});

describe('W12-L Notifications & Live Activity performance cost contracts', () => {
    it('caches OpenSSL createPrivateKey validation across repeated resolveLiveActivityRemoteTransportConfig calls', () => {
        const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
        const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
        const dir = mkdtempSync(join(tmpdir(), 'happier-apns-key-cache-'));
        const keyPath = join(dir, 'AuthKey.p8');
        writeFileSync(keyPath, pem, 'utf8');

        try {
            const env = {
                HAPPIER_LIVE_ACTIVITY_REMOTE_UPDATES_ENABLED: '1',
                HAPPIER_LIVE_ACTIVITY_REMOTE_UPDATE_MODE: 'direct_apns',
                HAPPIER_LIVE_ACTIVITY_APNS_TEAM_ID: 'TEAM123456',
                HAPPIER_LIVE_ACTIVITY_APNS_KEY_ID: 'KEY1234567',
                HAPPIER_LIVE_ACTIVITY_APNS_PRIVATE_KEY_FILE: keyPath,
                HAPPIER_LIVE_ACTIVITY_APNS_BUNDLE_IDS: 'dev.happier.app',
                HAPPIER_LIVE_ACTIVITY_APNS_ENVIRONMENT: 'production',
            } as NodeJS.ProcessEnv;

            boundary.createPrivateKeyCalls = 0;
            for (let i = 0; i < 50; i += 1) {
                const resolved = resolveLiveActivityRemoteTransportConfig(env);
                expect(resolved.directApns.configured).toBe(true);
            }
            // Previously parsed EC P-256 PEM via OpenSSL + readFileSync 50 times (once per /v1/features call).
            expect(boundary.createPrivateKeyCalls).toBe(1);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('passes accountActive=true from computeAccountActivityBadgeCountsInTx so resolveEffectiveSessionAccessWhere issues 0 per-account Account.findUnique queries', async () => {
        const accountIds = Array.from({ length: 20 }, (_, index) => `acc-${index}`);
        let accountFindUniqueCalls = 0;

        const tx = {
            account: {
                findMany: async () => accountIds.map((id) => ({ id })),
                findUnique: async () => {
                    accountFindUniqueCalls += 1;
                    return { status: 'active' };
                },
            },
            sessionGrant: {
                findMany: async () => [],
            },
            sessionShare: {
                findMany: async () => [],
            },
            teamMembership: {
                findMany: async () => [],
            },
            teamMember: {
                findMany: async () => [],
            },
            session: {
                findMany: async () => [],
            },
            discussionReadState: {
                findMany: async () => [],
            },
            discussion: {
                findMany: async () => [],
            },
        };

        const counts = await computeAccountActivityBadgeCountsInTx(
            tx as never,
            accountIds,
            backgroundDeliveryAuthentication(),
        );

        expect(counts.size).toBe(20);
        // Previously issued 20 sequential tx.account.findUnique queries despite already filtering status='active'.
        expect(accountFindUniqueCalls).toBe(0);
    });

    it('batches multiple background-wake Live Activity updates in one Expo push request instead of N calls', async () => {
        const request = {
            v: 1 as const,
            requestId: 'req-1',
            createdAt: Date.now(),
            transportMode: 'background_wake_best_effort' as const,
            event: 'update' as const,
            activityKey: {
                serverId: 'srv-1',
                sessionId: 'sess-1',
                activityName: 'happier_focus' as const,
            },
            snapshotFingerprint: 'fp-1',
            contentState: {
                attentionState: 'idle' as const,
                staleAt: Date.now() + 60_000,
            },
        };
        const items = Array.from({ length: 25 }, (_, index) => ({
            expoPushToken: `ExponentPushToken[token-${index}]`,
            request: request as unknown as Parameters<typeof sendExpoBackgroundWakeLiveActivityUpdate>[0]['request'],
        }));
        boundary.sendPushChunks = [];
        const results = await sendExpoBackgroundWakeLiveActivityUpdates(items);
        expect(results).toHaveLength(25);
        expect(results.every((result) => result.status === 'sent_best_effort')).toBe(true);
        // 25 targets sent in ONE chunked Expo push request instead of 25 separate requests.
        expect(boundary.sendPushChunks).toHaveLength(1);
        expect(boundary.sendPushChunks[0]).toHaveLength(25);
    });

    it('evicts oldest hosted relay duplicate entries without wiping recent entries at cache cap', async () => {
        const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
        vi.stubEnv('HAPPIER_LIVE_ACTIVITY_HOSTED_RELAY_SERVICE_ENABLED', '1');
        vi.stubEnv('HAPPIER_LIVE_ACTIVITY_HOSTED_RELAY_ACCESS_KEYS', 'relay-key');
        vi.stubEnv('HAPPIER_LIVE_ACTIVITY_HOSTED_RELAY_MAX_SKEW_MS', '999999999999');
        vi.stubEnv('HAPPIER_LIVE_ACTIVITY_HOSTED_RELAY_DUPLICATE_CACHE_MAX_ENTRIES', '3');
        vi.stubEnv('HAPPIER_LIVE_ACTIVITY_HOSTED_RELAY_DUPLICATE_TTL_MS', '600000');
        vi.stubEnv('HAPPIER_LIVE_ACTIVITY_APNS_TEAM_ID', 'TEAMID1234');
        vi.stubEnv('HAPPIER_LIVE_ACTIVITY_APNS_KEY_ID', 'KEYID1234');
        vi.stubEnv('HAPPIER_LIVE_ACTIVITY_APNS_PRIVATE_KEY', privateKey.export({ format: 'pem', type: 'pkcs8' }).toString());
        vi.stubEnv('HAPPIER_LIVE_ACTIVITY_APNS_BUNDLE_IDS', 'dev.happier.app');
        vi.stubEnv('HAPPIER_LIVE_ACTIVITY_APNS_ENVIRONMENT', 'sandbox');

        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        liveActivityHostedRelayRoutes(app.withTypeProvider<ZodTypeProvider>() as never);

        const now = Date.now();
        const makePayload = (requestId: string) => ({
            v: 1,
            requestId,
            createdAt: now,
            bundleId: 'dev.happier.app',
            environment: 'sandbox',
            activityName: 'HappierFocusLiveActivity',
            activityId: 'activity-1',
            activityKitUpdateToken: 'activitykit-update-token',
            update: {
                v: 1,
                requestId,
                createdAt: now,
                transportMode: 'hosted_happier_relay',
                activityKey: {
                    serverId: 'server-1',
                    sessionId: 'session-1',
                    activityName: 'HappierFocusLiveActivity',
                },
                snapshotFingerprint: `fp-${requestId}`,
                event: 'update',
                contentState: {
                    version: 1,
                    generatedAt: now,
                    staleAt: now + 30_000,
                    sessionId: 'session-1',
                    title: 'Working',
                    subtitle: null,
                    previewText: null,
                    statusText: 'Thinking',
                    attentionState: 'thinking',
                    defaultTarget: 'happier://inbox',
                    sessionTarget: 'happier://session/server-1/session-1',
                    overflowCount: 0,
                    totalAttentionCount: 1,
                    allowActionButtons: false,
                    labels: {
                        title: 'Happier',
                        openLabel: 'Open',
                        inboxLabel: 'Inbox',
                        attentionLabel: 'Attention',
                    },
                },
            },
        });

        try {
            for (const id of ['req-cap-1', 'req-cap-2', 'req-cap-3', 'req-cap-4']) {
                const res = await app.inject({
                    method: 'POST',
                    url: '/v1/live-activity-hosted-relay',
                    headers: { authorization: 'Bearer relay-key' },
                    payload: makePayload(id),
                });
                expect(res.statusCode).toBe(200);
                expect(res.json().status).toBe('sent');
            }

            // Oldest (req-cap-1) was evicted, while recent (req-cap-4) is STILL preserved and coalesced
            // (previously the entire cache was wiped via .clear() upon hitting maxEntries!).
            const replayRecent = await app.inject({
                method: 'POST',
                url: '/v1/live-activity-hosted-relay',
                headers: { authorization: 'Bearer relay-key' },
                payload: makePayload('req-cap-4'),
            });
            expect(replayRecent.statusCode).toBe(200);
            expect(replayRecent.json()).toMatchObject({ status: 'coalesced', duplicate: true });
        } finally {
            vi.unstubAllEnvs();
            await app.close();
        }
    });
});
