import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { HAPPIER_FOCUS_LIVE_ACTIVITY_NAME, LiveActivityRemoteUpdateRequestV1Schema } from '@happier-dev/protocol';
import type { LiveActivityRemoteUpdateRequestV1 } from '@happier-dev/protocol';

import { createP8PrivateKey } from '../../../server/sources/app/activity/liveActivities/providers/directApnsLiveActivityProvider.testkit';
import { auth } from '../../../server/sources/app/auth/auth';
import { liveActivityRemoteUpdateRoutes } from '../../../server/sources/app/api/routes/activity/liveActivityRemoteUpdateRoutes';
import { liveActivityTargetsRoutes } from '../../../server/sources/app/api/routes/activity/liveActivityTargetsRoutes';
import { featuresRoutes } from '../../../server/sources/app/api/routes/features/featuresRoutes';
import { createAuthenticatedTestApp } from '../../../server/sources/app/api/testkit/sqliteFastify';
import { db } from '../../../server/sources/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '../../../server/sources/testkit/lightSqliteHarness';
import { resolveLiveActivityRemoteRegistrationPlan } from '../../../ui/sources/activity/adapters/ios/runtime/liveActivityRemoteTargetRuntime';
import { fetchServerFeaturesSnapshot } from '../features/serverFeaturesClient';
import { createSessionHostHomeFeatures, projectSessionHostHomeFeatures } from '../features/sessionHostHomeFeatures';
import { dispatchActivityNotificationAsync } from '../notifications/activity/dispatchActivityNotification';
import { notificationSettingsFixture } from '../notifications/activity/activityNotification.testkit';
import { createSessionNotificationContextFixture } from '../testkit/backends/sessionFixtures';
import { logger } from '../ui/logger';
import { PushNotificationClient } from './pushNotifications';

const expo = vi.hoisted(() => vi.fn(async (_messages: unknown[]) => [{ status: 'ok' }]));
const apns = vi.hoisted(() => vi.fn<() => Promise<{ status: number; apnsId: string; reason?: string }>>(async () => ({ status: 200, apnsId: 'live-activity' })));
vi.mock('expo-server-sdk', () => ({
    Expo: class {
        static isExpoPushToken(token: string) { return token.startsWith('ExponentPushToken['); }
        chunkPushNotifications(messages: unknown[]) { return [messages]; }
        sendPushNotificationsAsync(messages: unknown[]) { return expo(messages); }
    },
}));
vi.mock('../../../server/sources/app/activity/liveActivities/providers/apnsLiveActivityHttp2Sender', () => ({
    sendApnsLiveActivityHttp2Request: apns,
}));

const wake = 'background_wake_best_effort';
const direct = 'direct_apns';
const bundleId = 'dev.happier.custom';
const pushToken = 'ExponentPushToken[live-activity]';
const privateTitle = 'Private Live Activity preview';
let sqlite: LightSqliteHarness;

beforeAll(async () => {
    sqlite = await createLightSqliteHarness({ tempDirPrefix: 'happier-live-activity-composed-', initAuth: true, initEncrypt: true });
}, 120_000);
afterAll(async () => { await sqlite?.close(); });

it.each([
    { name: 'direct preference with wake fallback', homeMode: wake, encrypted: false, enroll: true, expected: wake },
    { name: 'encrypted-only with wake', homeMode: wake, encrypted: true, enroll: true, expected: wake },
    { name: 'encrypted-only with APNs', homeMode: direct, encrypted: true, enroll: true, expected: 'local_only' },
    { name: 'local Home with usable APNs', homeMode: 'local_only', encrypted: false, enroll: true, expected: 'local_only' },
    { name: 'direct Home with usable APNs', homeMode: direct, encrypted: false, enroll: true, expected: direct },
    { name: 'clear an approval inside the wake interval', homeMode: wake, encrypted: false, enroll: true, expected: wake },
    { name: 'Live Activity only approval with failed APNs', homeMode: direct, encrypted: false, enroll: true, expected: direct },
    { name: 'wake with no targets', homeMode: wake, encrypted: false, enroll: false, expected: wake },
] as const)('$name', async ({ name, homeMode, encrypted, enroll, expected }) => {
    expo.mockClear();
    apns.mockClear();
    sqlite.resetEnv({
        HAPPIER_LIVE_ACTIVITY_REMOTE_UPDATES_ENABLED: '1',
        HAPPIER_LIVE_ACTIVITY_REMOTE_UPDATE_MODE: homeMode,
        HAPPIER_LIVE_ACTIVITY_BACKGROUND_WAKE_ENABLED: homeMode === wake ? '1' : '0',
        HAPPIER_LIVE_ACTIVITY_APNS_TEAM_ID: 'TEAMID1234',
        HAPPIER_LIVE_ACTIVITY_APNS_KEY_ID: 'KEYID1234',
        HAPPIER_LIVE_ACTIVITY_APNS_PRIVATE_KEY: createP8PrivateKey(),
        HAPPIER_LIVE_ACTIVITY_APNS_BUNDLE_IDS: bundleId,
        HAPPIER_LIVE_ACTIVITY_APNS_ENVIRONMENT: 'sandbox',
    });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    const submitted: LiveActivityRemoteUpdateRequestV1[] = [];
    let featureReads = 0;
    app.addHook('preHandler', async (request) => {
        if (request.url.startsWith('/v1/features')) featureReads += 1;
        if (request.url === '/v1/live-activity-remote-updates') {
            submitted.push(LiveActivityRemoteUpdateRequestV1Schema.parse(request.body));
        }
    });
    featuresRoutes(app);
    liveActivityTargetsRoutes(app);
    liveActivityRemoteUpdateRoutes(app);
    const signal = new AbortController();
    try {
        const url = await app.listen({ host: '127.0.0.1', port: 0 });
        const account = await db.account.create({ data: { publicKey: name } });
        const token = await auth.createToken(account.id, undefined, { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } });
        const session = await db.session.create({
            data: { accountId: account.id, tag: name, metadata: '{}', metadataVersion: 1, agentStateVersion: 0 },
        });
        await db.accountPushToken.create({ data: { accountId: account.id, token: pushToken } });
        const serverId = 'home';
        const now = Date.now();
        const activityName = HAPPIER_FOCUS_LIVE_ACTIVITY_NAME;
        const contentState = {
            version: 1, generatedAt: now, staleAt: now + 60_000, sessionId: session.id,
            title: privateTitle, subtitle: null, previewText: privateTitle, statusText: null, attentionState: 'permission_required',
            defaultTarget: 'happier://inbox', sessionTarget: 'happier://inbox',
            overflowCount: 0, totalAttentionCount: 1, allowActionButtons: false,
        } as const;
        const snapshot = {
            ...contentState, serverId, activityName, activityInstanceKey: `${serverId}:${activityName}:${session.id}`,
            presentationTemplate: 'urgentAttention', apnsPriority: 10, relevanceScore: 100, titleKey: 'liveActivity.state',
        } as const;
        const features = await fetchServerFeaturesSnapshot({ serverUrl: url });
        expect(features.status).toBe('ready');
        if (features.status !== 'ready') throw new Error('Home features unavailable');
        const startupReads = featureReads;
        const plan = resolveLiveActivityRemoteRegistrationPlan({
            snapshot,
            accountSettings: { attentionDeliveryPolicyV1: {
                v: 1, privacy: { encryptedContentOnly: encrypted },
                liveActivityRemoteUpdates: { enabled: true, preferredMode: direct, allowBackgroundWakeFallback: !encrypted },
            } },
            localSettings: { attentionDeviceOverridesV1: { v: 1, liveActivities: { registerRemoteUpdateTargets: true } } },
            serverFeaturesSnapshot: { status: 'ready', serverIds: [serverId], snapshotsByServerId: { [serverId]: features } },
        });
        const enrollment = enroll && plan.status === 'remote_available' ? await app.inject({
            method: 'POST', url: '/v1/live-activity-targets', headers: { authorization: `Bearer ${token}` },
            payload: {
                deviceId: 'phone', serverId, sessionId: session.id, activityName, activityId: 'activity',
                activityInstanceKey: snapshot.activityInstanceKey, transportMode: plan.mode,
                ...(plan.mode === wake ? { tokenKind: 'expo_push_token', expoPushToken: pushToken }
                    : { tokenKind: 'activitykit_update_token', rawToken: 'abba', bundleId, environment: 'sandbox' }),
            },
        }) : null;

        const host = createSessionHostHomeFeatures();
        host.hold(serverId, signal.signal)(projectSessionHostHomeFeatures(features));
        const client = new PushNotificationClient(token, { encryption: {
            type: 'rotatedContent', contentRoot: new Uint8Array(32).fill(5), recoveryLocator: new Uint8Array(32),
        } }, url, serverId);
        if (name === 'clear an approval inside the wake interval' || name === 'Live Activity only approval with failed APNs') {
            const onChannelNotReached = vi.fn();
            const receipt = vi.spyOn(logger, 'infoFile');
            const event = {
                topic: 'permission_request', sessionId: session.id, sessionTitle: privateTitle,
                requestId: 'permission-1', toolName: 'Bash', toolInput: { command: 'echo approval' },
            } as const;
            const dispatch = (dispatchEvent: Parameters<typeof dispatchActivityNotificationAsync>[0]['event']) => host.run(serverId, url,
                () => dispatchActivityNotificationAsync({
                    settings: notificationSettingsFixture({ attentionDeliveryPolicyV1: {
                        v: 1, liveActivityRemoteUpdates: { enabled: true, preferredMode: expected },
                    } }),
                    event: dispatchEvent,
                    nowMs: () => now,
                    dedupeWindowMs: 0,
                    pluginNotifications: null,
                    notificationChannelCatalog: { status: 'ready', revision: 1, channels: [], diagnostics: [] },
                    readAccountSessionDeliveryMutedScopes: async () => [],
                    fetchSessionNotificationContext: async () => createSessionNotificationContextFixture(session.id),
                    liveActivityRemoteSender: {
                        serverId, sendLiveActivityRemoteUpdateAsync: client.sendLiveActivityRemoteUpdateAsync.bind(client),
                    },
                    onChannelNotReached,
                }));
            try {
                expect(enrollment?.statusCode).toBe(200);
                if (name === 'Live Activity only approval with failed APNs') {
                    apns.mockResolvedValueOnce({ status: 503, apnsId: 'failed-update', reason: 'ServiceUnavailable' });
                    expect(await dispatch(event)).toEqual({ attemptedChannels: 1, deliveredChannels: 0 });
                    expect(apns).toHaveBeenCalledTimes(1);
                    expect.soft(onChannelNotReached).toHaveBeenCalledWith('live_activity', 'ServiceUnavailable');
                    expect.soft(receipt).toHaveBeenCalledWith('[activityNotifications] Dispatch outcome', expect.objectContaining({
                        channels: [expect.objectContaining({ status: 'failed', cause: { errorCode: 'ServiceUnavailable', retryable: true } })],
                    }));
                } else {
                    expect(await dispatch(event)).toEqual({ attemptedChannels: 1, deliveredChannels: 1 });
                    const changed = { ...event, topic: 'ready', waitingForCommandLabel: 'Agent' } as const;
                    expect(await dispatch(changed)).toEqual({ attemptedChannels: 1, deliveredChannels: 0 });
                    const cleared = { ...event, liveActivityRequest: { cleared: true, turnStartedAtMs: now - 500 } };
                    expect.soft(await dispatch(cleared)).toEqual({ attemptedChannels: 1, deliveredChannels: 1 });
                    expect.soft(await dispatch(cleared)).toEqual({ attemptedChannels: 1, deliveredChannels: 1 });
                    expect.soft(expo).toHaveBeenCalledTimes(2);
                    expect.soft(submitted.map((request) => request.contentState?.attentionState)).toEqual([
                        'permission_required', 'unread', 'thinking', 'thinking',
                    ]);
                }
                expect(featureReads).toBe(1);
                return;
            } finally {
                receipt.mockRestore();
            }
        }
        const accepted = await host.run(serverId, url, () => client.sendLiveActivityRemoteUpdateAsync({
            v: 1, requestId: 'test-update', event: 'update', createdAt: now, transportMode: direct,
            activityKey: { serverId, sessionId: session.id, activityName },
            snapshotFingerprint: 'test-update', contentState,
        }, { encryptedContentOnly: encrypted, allowBackgroundWakeFallback: !encrypted }));

        console.info(`Live Activity feature requests (${name}): ${startupReads} startup, ${featureReads - startupReads} notification`);
        expect.soft(startupReads).toBe(1);
        expect.soft(featureReads - startupReads).toBe(0);
        expect.soft(features.features.capabilities.liveActivities.remoteUpdates.capabilities.perActivityUpdate.availableModes).toEqual(homeMode === 'local_only' ? [] : [homeMode]);
        expect.soft(plan.mode).toBe(expected);
        if (enroll && expected !== 'local_only') expect.soft(enrollment?.statusCode).toBe(200);
        expect.soft(submitted.map((request) => request.transportMode)).toEqual(expected === 'local_only' ? [] : [expected]);
        expect.soft(accepted).toEqual(enroll && expected !== 'local_only' ? true : { errorCode: 'not_accepted', retryable: false });
        expect.soft(expo).toHaveBeenCalledTimes(enroll && expected === wake ? 1 : 0);
        expect.soft(apns).toHaveBeenCalledTimes(expected === direct ? 1 : 0);
        if (encrypted && expected === wake) {
            expect.soft(submitted[0]).toHaveProperty('encryptedContentStateV1');
            expect.soft(JSON.stringify([submitted, expo.mock.calls])).not.toContain(privateTitle);
        }
    } finally {
        signal.abort();
        await app.close();
    }
}, 30_000);
