import { createServer, type IncomingMessage } from 'node:http';
import { once } from 'node:events';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { WebhookNotificationChannelRecordV1Schema,
  type WebhookNotificationChannelRecordV1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';

import type {
  PinnedHttpStreamRequest,
  PinnedHttpStreamResponse,
} from '@/network/pinnedHttp';

import type { ActivityNotificationEvent } from './activityNotificationEvent';
import { postWebhookJsonAsync, sendWebhookActivityNotificationAsync as sendWebhookActivityNotification } from './sendWebhookActivityNotification';
import { createSavedSecretMaterializerV1 } from '@/settings/secrets/savedSecretCatalog';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { buildProviderAccountUsageRecordId } from '@happier-dev/protocol/connect/account-usage-primitives';
import { clearActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot,
  resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createSavedSecretMaterializerFromSnapshotV1 } from '@/settings/secrets/savedSecretCatalog';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { readRuntimeNotificationCatalog } from './runtimeNotificationCatalog';

const READY_EVENT: ActivityNotificationEvent = {
  topic: 'ready',
  sessionId: 'session-1',
  sessionTitle: 'Review branch',
  waitingForCommandLabel: 'Codex',
  assistantPreviewText: 'The branch is ready to review.',
};

function sendWebhookActivityNotificationAsync(params: Parameters<typeof sendWebhookActivityNotification>[0]) {
  return sendWebhookActivityNotification({ savedSecretMaterializer: createSavedSecretMaterializerV1({ accountSettings: {},
    settingsSecretsReadKeys: [], resourceCatalogState: 'ready', resources: [{ resourceId: 'webhook-test-signing',
      ownerAccountId: 'account', displayName: 'Signing', kind: 'other', revision: 1, encryptionMode: 'plain', materialStatus: 'ready',
      storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'webhook-test-signing', mode: 'plain',
        content: { v: 1, name: 'Signing', kind: 'other', value: 'webhook-secret' } }) }] }), ...params });
}

function webhookChannel(url: string): WebhookNotificationChannelRecordV1 {
  return WebhookNotificationChannelRecordV1Schema.parse({
    v: 1,
    id: 'webhook-primary',
    kind: 'webhook',
    enabled: true,
    url,
    signingSecretRef: 'happier:shared-secret:v1:webhook-test-signing',
    topics: { ready: true, permissionRequest: true, userActionRequest: true },
    readyIncludeMessageText: true,
  });
}

type StubbedResponse = Readonly<{
  status: number;
  headers?: Readonly<Record<string, string | undefined>>;
}>;

function createRecordingTransport(...responses: readonly StubbedResponse[]) {
  const requests: PinnedHttpStreamRequest[] = [];
  let index = 0;
  const openPinnedStream = async (request: PinnedHttpStreamRequest): Promise<PinnedHttpStreamResponse> => {
    requests.push(request);
    const stubbed = responses[Math.min(index, responses.length - 1)] ?? { status: 202 };
    index += 1;
    return Object.freeze({
      status: stubbed.status,
      headers: stubbed.headers ?? {},
      contentLength: 0,
      read: async () => null,
      cancel: () => undefined,
    });
  };
  return { requests, openPinnedStream };
}

function resolvesTo(...addresses: readonly string[]) {
  return async () => addresses;
}

describe('workflow JSON webhook transport', () => {
  it('permits an explicitly authored public HTTP Action URL without weakening notification HTTPS', async () => {
    const transport = createRecordingTransport({ status: 202 });
    const network = { resolveAddresses: resolvesTo('93.184.216.34'), openPinnedStream: transport.openPinnedStream };
    await expect(postWebhookJsonAsync({ url: 'http://hooks.example.test/work', body: {},
      idempotencyKey: 'run/step/0', network })).resolves.toEqual({ status: 202, body: '' });
    await expect(sendWebhookActivityNotificationAsync({ channel: webhookChannel('http://hooks.example.test/work'),
      event: READY_EVENT, network })).rejects.toThrow('must use HTTPS');
    expect(transport.requests).toHaveLength(1);
  });
  it('posts JSON with the host idempotency identity and retains a redirect response without following it', async () => {
    const requests: PinnedHttpStreamRequest[] = [];
    const chunks = [Buffer.from('redirect '), Buffer.from('body')];
    let cancelled = false;
    const response = await postWebhookJsonAsync({
      url: 'https://hooks.example.test/work', body: { text: '$(not a command)', count: 2 },
      idempotencyKey: 'run/step/0',
      network: { resolveAddresses: resolvesTo('93.184.216.34'), openPinnedStream: async (request) => {
        requests.push(request);
        return { status: 302, headers: { location: 'http://169.254.169.254/' }, contentLength: 13,
          read: async () => chunks.shift() ?? null, cancel: () => { cancelled = true; } };
      } },
    });
    expect(response).toEqual({ status: 302, body: 'redirect body' });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: 'POST', validatedAddresses: ['93.184.216.34'],
      headers: { 'content-type': 'application/json', 'idempotency-key': 'run/step/0' } });
    expect(JSON.parse(Buffer.from(requests[0]!.body!).toString('utf8'))).toEqual({ text: '$(not a command)', count: 2 });
    expect(cancelled).toBe(true);
  });

  it.each(['192.168.1.20', '100.100.10.5', 'fd7a:115c:a1e0::5'])("reaches a name in the person's own network at %s, which a notification channel still refuses", async address => {
    const transport = createRecordingTransport({ status: 202 });
    const network = { resolveAddresses: resolvesTo(address), openPinnedStream: transport.openPinnedStream };
    await expect(postWebhookJsonAsync({ url: 'http://nas.home.example.test/work', body: {},
      idempotencyKey: 'run/step/0', network })).resolves.toEqual({ status: 202, body: '' });
    expect(transport.requests).toMatchObject([{ validatedAddresses: [address] }]);
    await expect(sendWebhookActivityNotificationAsync({ channel: webhookChannel('https://nas.home.example.test/work'),
      event: READY_EVENT, network })).rejects.toThrow('resolved to a non-public address');
    expect(transport.requests).toHaveLength(1);
  });

  it('refuses a name that resolves to a cloud metadata address before any JSON effect', async () => {
    const transport = createRecordingTransport({ status: 200 });
    await expect(postWebhookJsonAsync({ url: 'https://hooks.example.test/work', body: {}, idempotencyKey: 'run/step/0',
      network: { resolveAddresses: resolvesTo('169.254.169.254'), openPinnedStream: transport.openPinnedStream } }))
      .rejects.toThrow('unsafe_address');
    expect(transport.requests).toHaveLength(0);
  });
});

describe('sendWebhookActivityNotificationAsync', () => {
  it.each([false, true])('keeps an admitted signed=%s send across settings changes, refreshes the next send and preserves retirement/cancel', async signed => {
    for (const change of ['unrelated', 'catalog', 'retired', 'cancelled'] as const) {
      const credentials = { token: 'notification-operation-account', encryption: null };
      const channel = { ...webhookChannel('https://hooks.example.test/happier'),
        signingSecretRef: signed ? 'happier:shared-secret:v1:operation-signing' : null };
      let source: ActiveAccountSettingsSnapshot | null = {
        source: 'network', scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token),
        settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
        notificationChannelCatalog: { status: 'ready', channels: [channel], revision: 1, diagnostics: [] },
        savedSecretCatalogState: 'ready', savedSecretResources: [{ resourceId: 'operation-signing',
          ownerAccountId: 'account', displayName: 'Signing', kind: 'other', revision: 1,
          encryptionMode: 'plain', materialStatus: 'ready', storedContent: sealSavedSecretResourceStoredContentV1({
            resourceId: 'operation-signing', mode: 'plain',
            content: { v: 1, name: 'Signing', kind: 'other', value: 'operation-signing-bytes' },
          }) }],
      };
      const operation = createInvocationSavedSecretOperationContextV1({ credentials, snapshot: source,
        readSourceSnapshot: () => source, serverHttpBaseUrl: 'https://home.example.test', isCurrent: async () => true });
      const controller = new AbortController();
      const runtime = await readRuntimeNotificationCatalog({ settings: source.settings, operationContext: operation,
        signal: controller.signal });
      const transport = createRecordingTransport({ status: 204 });
      const send = sendWebhookActivityNotification({ channel, event: READY_EVENT,
        savedSecretMaterializer: runtime.savedSecretMaterializer, signal: controller.signal,
        assertCurrent: () => runtime.assertCurrent(controller.signal), network: {
          resolveAddresses: async () => {
            if (change === 'unrelated') source = { ...source!, settingsVersion: 2,
              settings: { ...source!.settings, analyticsOptOut: true } };
            else if (change === 'catalog') source = { ...source!, notificationChannelCatalog: {
              status: 'ready', revision: 2, diagnostics: [],
              channels: [{ ...channel, url: 'https://hooks.example.test/updated' }],
            } };
            else if (change === 'retired') source = null;
            else controller.abort();
            return ['93.184.216.34'];
          }, openPinnedStream: transport.openPinnedStream,
        } });
      if (change === 'unrelated' || change === 'catalog') {
        await expect(send).resolves.toBeUndefined();
        expect(transport.requests).toHaveLength(1);
        const posted = transport.requests[0]!;
        expect(posted.headers['x-happier-signature-256']).toBe(signed
          ? `sha256=${createHmac('sha256', 'operation-signing-bytes').update(Buffer.from(posted.body!)).digest('hex')}` : undefined);
        if (change === 'catalog') {
          const nextRuntime = await readRuntimeNotificationCatalog({ settings: source!.settings,
            operationContext: operation, signal: controller.signal });
          const nextChannel = nextRuntime.channels.find(candidate => candidate.id === channel.id);
          expect(nextChannel?.kind).toBe('webhook');
          if (nextChannel?.kind !== 'webhook') throw new Error('Updated webhook is missing');
          await sendWebhookActivityNotification({ channel: nextChannel, event: READY_EVENT,
            savedSecretMaterializer: nextRuntime.savedSecretMaterializer, signal: controller.signal,
            assertCurrent: () => nextRuntime.assertCurrent(controller.signal),
            network: { resolveAddresses: resolvesTo('93.184.216.34'), openPinnedStream: transport.openPinnedStream } });
          expect(transport.requests.map(request => String(request.url))).toEqual([
            channel.url, 'https://hooks.example.test/updated',
          ]);
        }
      } else {
        await expect(send).rejects.toMatchObject(change === 'retired'
          ? { code: 'notification_channel_catalog_unavailable', reason: 'scope-retired' } : { name: 'AbortError' });
        expect(transport.requests).toHaveLength(0);
      }
    }
  });
  it('delivers signed failure and timeout facts to the documented raw-body consumer and rejects tampering', async () => {
    const guide = readFileSync(fileURLToPath(new URL('../../../../docs/content/docs/extending/email-agent-recipes.mdx', import.meta.url)), 'utf8');
    const snippet = [...guide.matchAll(/```js\n([\s\S]*?)\n```/g)].find(match => match[1]!.includes('export function readWorkflowAlert'))?.[1];
    expect(snippet, 'The guide must supply its runnable signed-alert consumer').toBeDefined();
    const { readWorkflowAlert } = await import(`data:text/javascript;base64,${Buffer.from(snippet!).toString('base64')}`);
    const transport = createRecordingTransport({ status: 202 });
    for (const update of [
      { updateKind: 'failed', reason: { code: 'workflow_step_timeout' } },
      { updateKind: 'completed_with_failures', reason: { code: 'agent_failed' } },
      { updateKind: 'completed' },
    ] as const) {
      await sendWebhookActivityNotificationAsync({ channel: webhookChannel('https://hooks.example.test/work'),
        event: { topic: 'workflow_run_update', runId: 'brief-run', ...update },
        network: { resolveAddresses: resolvesTo('93.184.216.34'), openPinnedStream: transport.openPinnedStream } });
      const request = transport.requests.at(-1)!;
      const raw = Buffer.from(request.body!);
      const signature = request.headers['x-happier-signature-256'];
      expect(readWorkflowAlert(raw, signature, 'webhook-secret')).toEqual(update.updateKind === 'completed' ? null : { runId: 'brief-run', ...update });
      for (const header of [undefined, 'sha256=xyz', `${signature}00`, `sha256=${'0'.repeat(64)}`]) {
        expect(readWorkflowAlert(raw, header, 'webhook-secret')).toBeNull();
      }
      expect(readWorkflowAlert(raw, signature, 'wrong-secret')).toBeNull();
      expect(readWorkflowAlert(Buffer.concat([raw, Buffer.from(' ')]), signature, 'webhook-secret')).toBeNull();
      // Authentication precedes JSON parsing, including when the body is malformed.
      expect(readWorkflowAlert(Buffer.from('invalid json'), signature, 'webhook-secret')).toBeNull();
    }
  });

  it('carries witnessed Account usage evidence only when the canonical preview policy admits it', async () => {
    const transport = createRecordingTransport({ status: 202 });
    const event: ActivityNotificationEvent = { topic: 'connected_service_usage', kind: 'reset',
      serviceId: 'happier.agent.codex/openai-codex', profileId: 'account', issueFingerprint: 'window-reset',
      evidence: { recordId: buildProviderAccountUsageRecordId({ providerId: 'test', accountSubjectId: 'account',
        subjectKind: 'account', quotaScope: 'account' }), meterId: 'weekly', resetAtMs: 2000,
        windowStartAtMs: 1000, windowDurationMs: 1000, observedAtMs: 1100, previousObservedAtMs: 900,
        usedFraction: 0.01, elapsedFraction: 0.1, pace: 0.1, projectedResetUtilizationFraction: 0.1,
        qualification: 'estimated', sampleCount: 1 } };
    const params = { channel: webhookChannel('https://hooks.example.test/work'), event,
      network: { resolveAddresses: resolvesTo('93.184.216.34'), openPinnedStream: transport.openPinnedStream } };
    await sendWebhookActivityNotificationAsync({ ...params, previewBehavior: 'include_preview' });
    await sendWebhookActivityNotificationAsync({ ...params, previewBehavior: 'status_only' });
    const payloads = transport.requests.map(request => JSON.parse(Buffer.from(request.body!).toString('utf8')));
    expect(payloads[0]).toMatchObject({ topic: 'connected_service_usage', metadata: { kind: 'reset', evidence: event.evidence } });
    expect(payloads[0].session).toBeUndefined();
    expect(payloads[1].metadata).toEqual({ topic: 'connected_service_usage', kind: 'reset' });
    expect(JSON.stringify(payloads[1])).not.toContain('window-reset');
    expect(JSON.stringify(payloads[1])).not.toContain('weekly');
  });
  it('rechecks the selected resource after DNS before opening the outbound connection', async () => {
    const transport = createRecordingTransport({ status: 202 });
    const resourceId = 'retired-signing';
    setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), settingsVersion: 1,
      scopeKey: 'notification-signing-lifetime', loadedAtMs: 1, settingsSecretsReadKeys: [], savedSecretCatalogState: 'ready',
      savedSecretResources: [{ resourceId, ownerAccountId: 'account', displayName: 'Signing', kind: 'other', revision: 2,
        encryptionMode: 'plain', materialStatus: 'ready', storedContent: sealSavedSecretResourceStoredContentV1({
          resourceId, mode: 'plain', content: { v: 1, name: 'Signing', kind: 'other', value: 'signing-bytes' },
        }) }] });
    try {
      const snapshot = getActiveAccountSettingsSnapshot()!;
      const channel = webhookChannel('https://hooks.example.test/happier');
      await expect(sendWebhookActivityNotificationAsync({
        channel: { ...channel, signingSecretRef: `happier:shared-secret:v1:${resourceId}` },
        savedSecretMaterializer: createSavedSecretMaterializerFromSnapshotV1(snapshot), event: READY_EVENT,
        network: { resolveAddresses: async () => { clearActiveAccountSettingsSnapshot(); return ['93.184.216.34']; },
          openPinnedStream: transport.openPinnedStream },
      })).rejects.toMatchObject({ code: 'saved_secret_resolution_failed', status: 'temporarily_unavailable' });
      expect(transport.requests).toHaveLength(0);
    } finally { resetActiveAccountSettingsSnapshotForTests(); }
  });
  it('signs with exact SavedSecret resource bytes and refuses an unavailable selected resource', async () => {
    const transport = createRecordingTransport({ status: 202 });
    const value = '  exact signing bytes\n';
    const resourceId = 'webhook-signing';
    const materializer = createSavedSecretMaterializerV1({ accountSettings: {}, settingsSecretsReadKeys: [],
      resourceCatalogState: 'ready', resources: [{ resourceId, ownerAccountId: 'account', displayName: 'Signing', kind: 'other',
        revision: 2, encryptionMode: 'plain', materialStatus: 'ready', storedContent: sealSavedSecretResourceStoredContentV1({
          resourceId, mode: 'plain', content: { v: 1, name: 'Signing', kind: 'other', value },
        }) }] });
    const channel = webhookChannel('https://hooks.example.test/happier');
    const request = { channel: { ...channel, signingSecretRef: `happier:shared-secret:v1:${resourceId}` },
      event: READY_EVENT, savedSecretMaterializer: materializer,
      network: { resolveAddresses: resolvesTo('93.184.216.34'), openPinnedStream: transport.openPinnedStream } };
    await sendWebhookActivityNotificationAsync(request);
    const posted = transport.requests[0]!;
    expect(posted.headers['x-happier-signature-256']).toBe(`sha256=${createHmac('sha256', value)
      .update(Buffer.from(posted.body!)).digest('hex')}`);
    await expect(sendWebhookActivityNotificationAsync({ ...request, channel: { ...request.channel,
      signingSecretRef: 'happier:shared-secret:v1:revoked' } })).rejects.toMatchObject({ code: 'saved_secret_resolution_failed' });
    expect(transport.requests).toHaveLength(1);
  });
  it('projects a workflow update through the strict webhook arm without Session or private content', async () => {
    const transport = createRecordingTransport({ status: 202 });

    await sendWebhookActivityNotificationAsync({
      channel: webhookChannel('https://hooks.example.test/happier'),
      event: {
        topic: 'workflow_run_update',
        runId: 'run-42',
        updateKind: 'outcome_uncertain',
        reason: { code: 'continuation_unavailable' },
      },
      nowMs: () => 1_700_000_000_001,
      network: {
        resolveAddresses: resolvesTo('93.184.216.34'),
        openPinnedStream: transport.openPinnedStream,
      },
    });

    const payload = JSON.parse(Buffer.from(transport.requests[0]?.body ?? new Uint8Array()).toString('utf8'));
    expect(payload).toEqual({
      v: 1,
      channelId: 'webhook-primary',
      createdAt: 1_700_000_000_001,
      topic: 'workflow_run_update',
      content: {
        title: 'A workflow needs attention',
        body: 'Its outcome could not be confirmed.',
      },
      workflowRun: {
        runId: 'run-42',
        updateKind: 'outcome_uncertain',
        reason: { code: 'continuation_unavailable' },
      },
      navigation: { runId: 'run-42' },
    });
    expect(JSON.stringify(payload)).not.toContain('session');
  });

  it('delivers a signed payload to a public HTTPS destination over the pinned transport', async () => {
    const transport = createRecordingTransport({ status: 202 });

    await sendWebhookActivityNotificationAsync({
      channel: webhookChannel('https://hooks.example.test/happier'),
      event: READY_EVENT,
      nowMs: () => 1_700_000_000_000,
      network: {
        resolveAddresses: resolvesTo('93.184.216.34'),
        openPinnedStream: transport.openPinnedStream,
      },
    });

    expect(transport.requests).toHaveLength(1);
    const request = transport.requests[0]!;
    expect(request.url).toBe('https://hooks.example.test/happier');
    expect(request.method).toBe('POST');
    // The admitted answer, not a second resolution, decides the socket peer.
    expect(request.validatedAddresses).toEqual(['93.184.216.34']);
    expect(request.headers['content-type']).toBe('application/json');
    expect(request.headers['x-happier-signature-256']).toMatch(/^sha256=[a-f0-9]{64}$/);
    const payload = JSON.parse(Buffer.from(request.body ?? new Uint8Array()).toString('utf8'));
    expect(payload.topic).toBe('ready');
    expect(payload.content).toEqual({
      title: 'Review branch',
      body: 'The branch is ready to review.',
    });
  });

  it('refuses a public-looking host whose DNS answers are loopback', async () => {
    const transport = createRecordingTransport({ status: 202 });

    await expect(sendWebhookActivityNotificationAsync({
      channel: webhookChannel('https://hooks.example.test/happier'),
      event: READY_EVENT,
      network: {
        resolveAddresses: resolvesTo('127.0.0.1'),
        openPinnedStream: transport.openPinnedStream,
      },
    })).rejects.toThrow('Webhook notification destination resolved to a non-public address');

    expect(transport.requests).toHaveLength(0);
  });

  it('refuses a host that resolves into a private or link-local range', async () => {
    const transport = createRecordingTransport({ status: 202 });

    for (const address of ['10.1.2.3', '169.254.1.1', 'fd00::1']) {
      await expect(sendWebhookActivityNotificationAsync({
        channel: webhookChannel('https://hooks.example.test/happier'),
        event: READY_EVENT,
        network: {
          resolveAddresses: resolvesTo(address),
          openPinnedStream: transport.openPinnedStream,
        },
      })).rejects.toThrow('Webhook notification destination resolved to a non-public address');
    }

    expect(transport.requests).toHaveLength(0);
  });

  it('refuses a host that resolves onto a cloud metadata address', async () => {
    const transport = createRecordingTransport({ status: 202 });

    await expect(sendWebhookActivityNotificationAsync({
      channel: webhookChannel('https://hooks.example.test/happier'),
      event: READY_EVENT,
      network: {
        resolveAddresses: resolvesTo('169.254.169.254'),
        openPinnedStream: transport.openPinnedStream,
      },
    })).rejects.toThrow('Webhook notification destination rejected (unsafe_address)');

    expect(transport.requests).toHaveLength(0);
  });

  it('refuses a mixed answer set that pairs a public address with a private one', async () => {
    const transport = createRecordingTransport({ status: 202 });

    await expect(sendWebhookActivityNotificationAsync({
      channel: webhookChannel('https://hooks.example.test/happier'),
      event: READY_EVENT,
      network: {
        resolveAddresses: resolvesTo('93.184.216.34', '192.168.1.10'),
        openPinnedStream: transport.openPinnedStream,
      },
    })).rejects.toThrow('Webhook notification destination resolved to a non-public address');

    expect(transport.requests).toHaveLength(0);
  });

  it('refuses plaintext HTTP to a public destination', async () => {
    const transport = createRecordingTransport({ status: 202 });

    await expect(sendWebhookActivityNotificationAsync({
      channel: webhookChannel('http://hooks.example.test/happier'),
      event: READY_EVENT,
      network: {
        resolveAddresses: resolvesTo('93.184.216.34'),
        openPinnedStream: transport.openPinnedStream,
      },
    })).rejects.toThrow('Webhook notification destination must use HTTPS');

    expect(transport.requests).toHaveLength(0);
  });

  it('refuses a cloud metadata destination', async () => {
    const transport = createRecordingTransport({ status: 202 });

    await expect(sendWebhookActivityNotificationAsync({
      channel: webhookChannel('http://169.254.169.254/latest/meta-data/'),
      event: READY_EVENT,
      network: {
        resolveAddresses: resolvesTo('169.254.169.254'),
        openPinnedStream: transport.openPinnedStream,
      },
    })).rejects.toThrow('Webhook notification destination rejected (unsafe_address)');

    expect(transport.requests).toHaveLength(0);
  });

  it('never follows a redirect toward a private destination', async () => {
    const transport = createRecordingTransport({
      status: 302,
      headers: { location: 'http://127.0.0.1:9/internal' },
    });

    await expect(sendWebhookActivityNotificationAsync({
      channel: webhookChannel('https://hooks.example.test/happier'),
      event: READY_EVENT,
      network: {
        resolveAddresses: resolvesTo('93.184.216.34'),
        openPinnedStream: transport.openPinnedStream,
      },
    })).rejects.toMatchObject({ code: 'credential_request_redirect_refused', retryable: false, status: 302 });

    // The refusal must be observable as "no second hop", not merely as a thrown error.
    expect(transport.requests).toHaveLength(1);
    expect(transport.requests[0]?.url).toBe('https://hooks.example.test/happier');
  });

  it('reports a non-success status from the destination', async () => {
    const transport = createRecordingTransport({ status: 500 });

    await expect(sendWebhookActivityNotificationAsync({
      channel: webhookChannel('https://hooks.example.test/happier'),
      event: READY_EVENT,
      network: {
        resolveAddresses: resolvesTo('93.184.216.34'),
        openPinnedStream: transport.openPinnedStream,
      },
    })).rejects.toThrow('Webhook notification failed with status 500');
  });

  it('keeps delivering to a destination whose configured URL itself names a loopback address', async () => {
    const transport = createRecordingTransport({ status: 202 });

    await sendWebhookActivityNotificationAsync({
      channel: webhookChannel('http://127.0.0.1:8123/api/webhook/happier'),
      event: READY_EVENT,
      network: { openPinnedStream: transport.openPinnedStream },
    });

    expect(transport.requests).toHaveLength(1);
    expect(transport.requests[0]?.validatedAddresses).toEqual(['127.0.0.1']);
  });

  it('reaches a real receiver over the default transport', async () => {
    const received: Array<Readonly<{ headers: IncomingMessage['headers']; body: string }>> = [];
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      received.push({ headers: request.headers, body: Buffer.concat(chunks).toString('utf8') });
      response.statusCode = 202;
      response.end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP address');

    try {
      // No injected transport: this exercises the real DNS admission and the
      // real pinned socket owner, not a stub of them.
      await sendWebhookActivityNotificationAsync({
        channel: webhookChannel(`http://127.0.0.1:${address.port}/happier`),
        event: READY_EVENT,
      });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    expect(received).toHaveLength(1);
    expect(received[0]?.headers['content-type']).toBe('application/json');
    expect(received[0]?.headers['x-happier-signature-256']).toMatch(/^sha256=[a-f0-9]{64}$/);
    expect(JSON.parse(received[0]?.body ?? '{}').topic).toBe('ready');
  });
});
