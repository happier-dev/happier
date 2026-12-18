import { afterEach, describe, expect, it, vi } from 'vitest';

import type { MachineProfileV1, WebhookNotificationChannelV1 } from '@happier-dev/protocol';

import { sendWebhookActivityNotificationAsync } from './sendWebhookActivityNotification';

const STRICT_PROFILE: MachineProfileV1 = {
  v: 1,
  privacyMode: 'strict_local_only',
  appearance: { tint: 'blue', vibrationPattern: 'short', sound: 'default' },
  requireLongPressToSend: false,
  completionQuickPrompts: [],
  shareMachineTelemetry: false,
};

const CHANNEL: WebhookNotificationChannelV1 = {
  v: 1,
  id: 'webhook-primary',
  kind: 'webhook',
  enabled: true,
  url: 'https://hooks.example.test/happier',
  topics: {
    ready: true,
    permissionRequest: true,
    userActionRequest: true,
    connectedServiceAccountSwitch: true,
    connectedServiceQuotaBlocked: true,
    connectedServiceQuotaRecovered: true,
  },
  readyIncludeMessageText: true,
  requestIncludeMessageText: true,
  signingSecret: null,
};

describe('sendWebhookActivityNotificationAsync strict local-only', () => {
  const fetchSpy = vi.fn();

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchSpy.mockReset();
  });

  it('removes the session title and request details from the outbound webhook payload', async () => {
    fetchSpy.mockResolvedValue({ ok: true, status: 202 });
    vi.stubGlobal('fetch', fetchSpy);

    await sendWebhookActivityNotificationAsync({
      channel: CHANNEL,
      machineProfile: STRICT_PROFILE,
      event: {
        topic: 'permission_request',
        sessionId: 'session-1',
        sessionTitle: 'Fix D:\\secret\\payments\\charge.ts',
        requestId: 'request-1',
        toolName: 'Bash',
        toolInput: { command: 'cat /etc/passwd' },
      },
    });

    const [, init] = fetchSpy.mock.calls[0] ?? [];
    const payload = JSON.parse(String(init.body));
    expect(payload.content.title).toBe('Session');
    expect(payload.session).toEqual({ sessionId: 'session-1', title: 'Session' });
    expect(payload.request).toMatchObject({
      requestId: 'request-1',
      kind: 'permission',
      toolName: 'redacted',
      toolDetails: null,
    });
    expect(JSON.stringify(payload)).not.toContain('secret');
    expect(JSON.stringify(payload)).not.toContain('passwd');
  });
});
