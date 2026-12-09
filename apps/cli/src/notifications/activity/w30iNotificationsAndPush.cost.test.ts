import { afterEach, describe, expect, it, vi } from 'vitest';
import * as accountSettingsModule from '@happier-dev/protocol/account/settings/accountSettings';
import { NotificationChannelRecordV1Schema } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import {
  buildProviderAccountUsageRecordId,
  ProviderAccountUsageSnapshotV1Schema,
} from '@happier-dev/protocol/connect/account-usage-primitives';

import { dispatchConnectedServiceQuotaLifecycleNotificationAsync } from '@/daemon/connectedServices/notifications/dispatchConnectedServiceQuotaLifecycleNotification';
import {
  bindAccountDeliveryPresence,
  hasAccountDeliveryPresenceBinding,
  readAccountDeliveryPresence,
} from './accountDeliveryPresence';
import { boundExpoPushMessage } from '@/api/boundExpoPushMessage';

function buildUsageSnapshot(observedAtMs: number, used: number) {
  const recordKey = {
    providerId: 'test',
    accountSubjectId: 'account',
    subjectKind: 'account' as const,
    quotaScope: 'account' as const,
  };
  return ProviderAccountUsageSnapshotV1Schema.parse({
    v: 1,
    recordId: buildProviderAccountUsageRecordId(recordKey),
    recordKey,
    providerId: 'test',
    accountSubject: { kind: 'providerSubject', id: 'account' },
    observedAtMs,
    fetchedAtMs: observedAtMs,
    staleAfterMs: 10_000,
    source: 'providerHttp',
    confidence: 'confirmed',
    meters: [{
      meterId: 'weekly',
      label: 'Window',
      used,
      limit: 100,
      unit: 'count',
      utilizationPct: used,
      resetsAt: 1000,
      resetAtMs: 1000,
      windowDurationMs: 1000,
      status: 'ok',
      confidence: 'exact',
    }],
  });
}

describe('W30-I CLI notification, presence & push bounding cost contracts', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('C1: skips dead accountSettingsParse on blocked/recovered, caches on observed, and overlaps multi-session quota dispatches', async () => {
    const settings = accountSettingsModule.accountSettingsParse({
      usageQuotaNotificationsV1: { pace: false },
      attentionDeliveryPolicyV1: {
        channels: {
          expo_push: {
            enabled: true,
            previewBehavior: 'include_preview',
            events: {
              connected_service_quota_blocked: { enabled: true },
              connected_service_quota_recovered: { enabled: true },
            },
          },
        },
      },
    });
    const catalog = {
      status: 'ready' as const,
      revision: 1,
      diagnostics: [],
      channels: [
        NotificationChannelRecordV1Schema.parse({
          v: 1,
          id: 'push',
          kind: 'expo_push',
          enabled: true,
          topics: {},
        }),
      ],
    };

    const parseSpy = vi.spyOn(accountSettingsModule, 'accountSettingsParse');

    let inFlight = 0;
    let maxInFlight = 0;
    const sentSessionIds: string[] = [];
    const sendToAllDevicesAsync = vi.fn(async (_title: string, _body: string, data: Record<string, unknown>) => {
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      sentSessionIds.push(String(data.sessionId));
      await new Promise((resolve) => setTimeout(resolve, 15));
      inFlight -= 1;
      return true;
    });

    // 1) blocked/recovered transition with 6 sessions: 0 accountSettingsParse calls + concurrent dispatch
    await dispatchConnectedServiceQuotaLifecycleNotificationAsync({
      settings,
      notificationChannelCatalog: catalog,
      pluginNotifications: null,
      expoPushSender: { sendToAllDevicesAsync },
      transition: {
        phase: 'blocked',
        serviceId: 'happier.agent.codex/openai-codex',
        groupId: 'main',
        activeProfileId: 'primary',
        sessionIds: ['s-1', 's-2', 's-3', 's-4', 's-5', 's-6'],
        issueFingerprint: 'quota-blocked:w30i',
        resetAtMs: 90_000,
        reason: 'connected_service_group_quota_exhausted',
      },
      nowMs: () => 30_000,
      dedupeWindowMs: 0,
    });

    expect(sentSessionIds).toHaveLength(6);
    expect(parseSpy).toHaveBeenCalledTimes(0);
    expect(maxInFlight).toBeGreaterThanOrEqual(2);

    // 2) 20 observed transitions with the same settings object parse usageQuotaNotificationsV1 at most once
    const prev = buildUsageSnapshot(500, 40);
    const curr = buildUsageSnapshot(600, 45);
    for (let i = 0; i < 20; i += 1) {
      await dispatchConnectedServiceQuotaLifecycleNotificationAsync({
        settings,
        notificationChannelCatalog: catalog,
        pluginNotifications: null,
        expoPushSender: { sendToAllDevicesAsync },
        transition: {
          phase: 'observed',
          serviceId: 'happier.agent.codex/openai-codex',
          profileId: 'account',
          previous: prev,
          snapshot: curr,
        },
        nowMs: () => 600,
        dedupeWindowMs: 0,
      });
    }
    expect(parseSpy.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it('C2: accountDeliveryPresence performs zero JSON.stringify calls on unbound and bound reads', () => {
    const scope = { token: 'tok-w30i', serverHttpBaseUrl: 'https://home.example.test/' };
    const stringifySpy = vi.spyOn(JSON, 'stringify');

    // Unbound reads
    for (let i = 0; i < 25; i += 1) {
      expect(hasAccountDeliveryPresenceBinding(scope)).toBe(false);
      expect(readAccountDeliveryPresence(scope)).toBeUndefined();
    }

    const presence = {
      workflowReceivers: true,
      personalSources: true,
      pushTokens: true,
      emptyNotificationChannelCatalogRevision: null,
      muteScopes: [],
    };
    const release = bindAccountDeliveryPresence(scope, () => presence);
    try {
      for (let i = 0; i < 25; i += 1) {
        expect(hasAccountDeliveryPresenceBinding({ token: 'tok-w30i', serverHttpBaseUrl: 'https://home.example.test' })).toBe(true);
        expect(readAccountDeliveryPresence({ token: 'tok-w30i', serverHttpBaseUrl: 'https://home.example.test' })).toBe(presence);
      }
    } finally {
      release();
    }

    expect(stringifySpy).toHaveBeenCalledTimes(0);
  });

  it('C3: boundExpoPushMessage truncates oversized payloads without O(log L) full-message JSON.stringify loops', () => {
    const longBody = 'Line "quoted" \\ path\n🚀 '.repeat(600); // > 12KB with ASCII, escapes, newlines & astral emoji
    const message = {
      to: 'ExponentPushToken[w30i]',
      title: 'Agent needs approval',
      subtitle: 'Session Alpha',
      body: longBody,
      data: {
        sessionId: 'sess-w30i',
        requestId: 'req-w30i',
        padding: 'x'.repeat(1200),
      },
    };

    const stringifySpy = vi.spyOn(JSON, 'stringify');
    const bounded = boundExpoPushMessage(message);

    const finalBytes = Buffer.byteLength(JSON.stringify(bounded), 'utf8');
    // Subtract our own 1 verification JSON.stringify call above
    const internalStringifies = stringifySpy.mock.calls.length - 1;

    expect(finalBytes).toBeLessThanOrEqual(4096);
    expect(bounded.body?.endsWith('…')).toBe(true);
    expect(bounded.data).toEqual(message.data);
    // Verify near-tight fit (could not fit 10 more ASCII chars without exceeding budget)
    expect(finalBytes).toBeGreaterThan(4080);
    // Cost contract: <= 3 JSON.stringify calls total (instead of ~16+ binary-search full-object stringifies)
    expect(internalStringifies).toBeLessThanOrEqual(3);
  });
});
