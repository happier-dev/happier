import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
    accountSettingsParse, LIVE_ACTIVITY_CONTENT_STATE_MAX_BYTES, resolveAttentionDeliveryPolicyDecision,
} from '@happier-dev/protocol';
import { countLiveActivityContentBytes } from '@happier-dev/protocol/activity/live/remoteUpdates';

import {
    createDirectApnsLiveActivityTargetFixture, createDirectApnsProviderConfig,
} from '../../../server/sources/app/activity/liveActivities/providers/directApnsLiveActivityProvider.testkit';
import {
    encryptLiveActivityTargetSecret, sendDirectApnsLiveActivityUpdate,
} from '../../../server/sources/app/activity/liveActivities/providers/directApnsLiveActivityProvider';
import { sendExpoBackgroundWakeLiveActivityUpdate } from '../../../server/sources/app/activity/liveActivities/providers/expoBackgroundWakeProvider';
import { db } from '../../../server/sources/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '../../../server/sources/testkit/lightSqliteHarness';
import { buildLiveActivityRemoteUpdateRequest } from '../notifications/activity/liveActivity/buildLiveActivityRemoteUpdateRequest';

const expo = vi.hoisted(() => vi.fn(async (_messages: unknown[]) => [{ status: 'ok' }]));
vi.mock('expo-server-sdk', () => ({
    Expo: class {
        static isExpoPushToken(token: string) { return token.startsWith('ExponentPushToken['); }
        chunkPushNotifications(messages: unknown[]) { return [messages]; }
        sendPushNotificationsAsync(messages: unknown[]) { return expo(messages); }
    },
}));

let sqlite: LightSqliteHarness;
beforeAll(async () => {
    sqlite = await createLightSqliteHarness({ tempDirPrefix: 'happier-live-activity-payload-', initEncrypt: true });
}, 120_000);
afterAll(async () => { await sqlite?.close(); });

it('fits the same valid CLI question into APNs and Expo without changing the links or ask identity', async () => {
    const now = new Date();
    const policy = accountSettingsParse({ attentionDeliveryPolicyV1: {
        channels: { live_activity: { events: { user_action_request: { previewBehavior: 'include_preview' } } } },
        sounds: { eventSoundIds: { user_action_request: 'chime' } },
        liveActivityRemoteUpdates: { enabled: true, preferredMode: 'direct_apns' },
    } }).attentionDeliveryPolicyV1;
    const toolInput = { questions: [{
        id: 'release-location',
        question: 'Where should this deploy? ' + '🧪'.repeat(1_400),
        options: [{ id: 'live-target', label: 'Production' }, { id: 'test-target', label: 'Staging' }],
    }] };
    const request = buildLiveActivityRemoteUpdateRequest({
        decision: resolveAttentionDeliveryPolicyDecision({ policy, channel: 'live_activity', event: 'user_action_request', now }),
        nowMs: now.getTime(), serverId: 'server-1', requestId: 'provider-update',
        event: {
            topic: 'user_action_request', sessionId: 'session-budget', requestId: 'question-identity',
            sessionTitle: '🚀'.repeat(800), turnId: 'turn-budget', toolName: 'AskUserQuestion', toolInput,
        },
    });
    if (request?.event !== 'update' || !request.contentState.ask) throw new Error('Expected a valid CLI question with action links');
    expect(request.interruptiveAlert).toBeDefined();
    const { defaultTarget, sessionTarget, sessionId, ask } = request.contentState;
    const preserved = { defaultTarget, sessionTarget, sessionId, ask: {
        requestId: 'question-identity', replyTarget: ask.replyTarget, choices: ask.choices,
    } };

    const account = await db.account.create({ data: { publicKey: 'cli-question-envelope' } });
    const target = await createDirectApnsLiveActivityTargetFixture({
        accountId: account.id, sessionId, suffix: 'cli-question', encryptLiveActivityTargetSecret,
    });
    const sendApnsRequest = vi.fn(async (_request: { payload: unknown }) => ({ status: 200 }));

    const apnsResult = await sendDirectApnsLiveActivityUpdate({
        target, request, config: createDirectApnsProviderConfig(), now, sendApnsRequest,
    });
    const expoResult = await sendExpoBackgroundWakeLiveActivityUpdate({
        expoPushToken: 'ExponentPushToken[long-question]',
        request: { ...request, transportMode: 'background_wake_best_effort' },
    });
    expect.soft(apnsResult).toMatchObject({ status: 'sent' });
    expect.soft(expoResult).toMatchObject({ status: 'sent_best_effort' });

    const apnsMessage = sendApnsRequest.mock.calls[0]?.[0].payload;
    const expoMessage = expo.mock.calls[0]?.[0][0];
    expect.soft(apnsMessage).toMatchObject({ aps: { 'content-state': preserved, alert: request.interruptiveAlert } });
    expect.soft(expoMessage).toMatchObject({ data: {
        requestId: request.requestId, activityKey: request.activityKey, contentState: preserved,
    } });
    if (apnsMessage && expoMessage) {
        expect(countLiveActivityContentBytes(apnsMessage)).toBeLessThanOrEqual(LIVE_ACTIVITY_CONTENT_STATE_MAX_BYTES);
        expect(countLiveActivityContentBytes(expoMessage)).toBeLessThanOrEqual(LIVE_ACTIVITY_CONTENT_STATE_MAX_BYTES);
    }
});
