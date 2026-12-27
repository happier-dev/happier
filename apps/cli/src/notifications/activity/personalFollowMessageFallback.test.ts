import { once } from 'node:events';
import { createServer } from 'node:http';
import { Expo } from 'expo-server-sdk';
import axios from 'axios';
import nacl from 'tweetnacl';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { afterEach, expect, it, vi } from 'vitest';
import { PushNotificationClient } from '@/api/pushNotifications';
import { configuration } from '@/configuration';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { buildAcpAgentMessageEnvelope } from '@/api/session/acpMessageEnvelope';
import { encodeBase64, encrypt } from '@/api/encryption';
import { sealSessionStoredContent } from '@/session/transport/encryption/sessionEncryptionContext';
import { createAccountEncryptionCurrentnessFixture, createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { createNotificationAccountSnapshotFixture } from '@/testkit/notificationAccountSnapshot';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { capturePersonalFollowMessageFallback } from './personalFollowMessageFallback';

afterEach(() => { vi.restoreAllMocks(); resetActiveAccountSettingsSnapshotForTests(); });

it.each((['plain', 'e2ee'] as const).flatMap(mode =>
  (['current', 'stale-publisher', 'mismatched-turn', 'already-accepted', 'historical', 'status-changed'] as const).map(availability => ({ mode, availability }))))(
  'uses the verified host Turn for ordinary $mode failure fallback without private census or Session effects ($availability)', async ({ mode, availability }) => {
    const server = { serverId: configuration.activeServerId, serverUrl: 'https://ordinary-fallback.test' };
    const machineKey = new Uint8Array(32).fill(11);
    const publicKey = nacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    const key = new Uint8Array(32).fill(23);
    const credentials = { token: 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature',
      encryption: mode === 'plain' ? null : { type: 'dataKey' as const, machineKey, publicKey } };
    const ctx = { encryptionKey: key, encryptionVariant: 'dataKey' as const };
    const sourceSessionId = 'c333333333333333333333333';
    const source = { ...createSessionNotificationContextFixture(sourceSessionId), ownerAccountId: 'account-1',
      encryptionMode: mode, dataEncryptionKey: mode === 'plain' ? null : encodeBase64(sealEncryptedDataKeyEnvelopeV1({
        purpose: 'session',
        suite: 'legacy',
        dataKey: key, recipientPublicKey: publicKey, randomBytes: length => new Uint8Array(length).fill(17) })),
      metadata: mode === 'plain' ? JSON.stringify({ path: '/work', host: 'host', machineId: 'machine' })
        : encodeBase64(encrypt(key, 'dataKey', { path: '/work', host: 'host', machineId: 'machine' })),
      latestTurnId: availability === 'historical' ? 'successor-turn' : 'host-turn',
      latestTurnStatus: availability === 'historical' ? 'completed' as const : 'failed' as const, seq: 7 };
    setActiveAccountSettingsSnapshot(createNotificationAccountSnapshotFixture({
      scopeKey: runWithServerHttpBaseUrl(server.serverUrl, () => resolveAccountSettingsScopeKey(credentials)),
    }));
    const sent: unknown[] = [];
    // These methods are HTTP delivery/read boundaries; all source normalization,
    // personal eligibility and channel selection remain real.
    vi.spyOn(PushNotificationClient.prototype, 'sendToAllDevicesAsync').mockImplementation(async (...args) => { sent.push(args); return true; });
    vi.spyOn(PushNotificationClient.prototype, 'fetchSessionNotificationContext').mockResolvedValue(source);
    vi.spyOn(PushNotificationClient.prototype, 'readAccountSessionDeliveryMutedScopes').mockResolvedValue([]);
    const reads: string[] = [];
    const payload = buildAcpAgentMessageEnvelope({ provider: 'codex',
      body: { type: availability === 'status-changed' ? 'task_complete' : 'turn_failed', id: 'provider-turn' },
      meta: { source: 'runtime', runtimeTurnId: 'host-turn' } });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      reads.push(path);
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode }) };
      if (path === `/v2/sessions/${sourceSessionId}`) return { status: 200, data: { session: source } };
      if (path.endsWith('/messages')) return { status: 200, data: { messages: [{ id: 'native-row', localId: 'native-failure',
        seq: 7, messageRole: 'agent', sidechainId: null, createdAt: 1, updatedAt: 1,
        content: mode === 'plain' ? sealSessionStoredContent({ mode, ctx: null, payload })
          : sealSessionStoredContent({ mode, ctx, payload }),
      }], hasMore: false } };
      throw new Error(`Unexpected read ${path}`);
    });
    const verifications: unknown[] = [];
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      expect(new URL(String(url)).pathname).toBe(`/v2/sessions/${sourceSessionId}/follows/occurrence-routes`);
      verifications.push(body);
      return availability === 'current' || availability === 'historical' ? { status: 200, data: { ok: true, v: 1, sourceSessionId, routes: [] } }
        : { status: 403, data: { ok: false, v: 1, error: 'forbidden' } };
    });
    const input = { credentials, server, sessionId: sourceSessionId, sourceMessage: { localId: 'native-failure', seq: 7 },
      sourcePublisher: { machineId: 'machine', publisherGeneration: '9', committedFenceMs: 42 },
      evidence: { v: 1 as const, ownerAccountId: 'account-1', event: { kind: 'failed_or_stopped' as const },
        facts: { serverId: server.serverId, kind: 'session' as const } },
      signal: new AbortController().signal, isCurrent: async () => true };
    const fallback = capturePersonalFollowMessageFallback(input);
    expect(fallback).not.toBeNull();
    await fallback!(availability === 'already-accepted' ? { personalFollow: { accepted: true,
      sourceSessionId, sourceMessage: { ...input.sourceMessage, policies: [{ preset: 'important' }] } } } : undefined);
    expect(verifications).toEqual(availability === 'already-accepted' || availability === 'status-changed' ? []
      : [expect.objectContaining({ sourcePublisher: input.sourcePublisher,
        sourceTurn: { id: 'host-turn', status: 'failed' } })]);
    expect(sent).toHaveLength(availability === 'current' || availability === 'historical' ? 1 : 0);
    expect(reads.some(path => path.includes('session-follow-rules'))).toBe(false);
  },
);

it.each(['accepted', 'rejected', 'muted'] as const)(
  'sends one phone push for an ordinary streaming original with first revision %s', async first => {
    const sessionId = 'c333333333333333333333333';
    const credentials = { token: 'e30.eyJzdWIiOiJhY2NvdW50LTEifQ.signature', encryption: null };
    const source = createSessionNotificationContextFixture(sessionId);
    let muted = first === 'muted';
    const home = createServer((request, response) => {
      const path = new URL(request.url ?? '/', 'http://localhost').pathname;
      response.setHeader('content-type', 'application/json');
      switch (path) {
        case `/v2/sessions/${sessionId}`:
          return response.end(JSON.stringify({ session: { ...source, viewer: { ...source.viewer,
            follow: { follows: true, notificationLevel: null, policy: { preset: 'custom', events: { message: { delivery: 'interrupt' } } } },
          } } }));
        case '/v2/account/session-delivery-mutes':
          return response.end(JSON.stringify({ scopes: muted ? [{ kind: 'sender_session', sessionId }] : [] }));
        case '/v1/push-tokens':
          return response.end(JSON.stringify({ tokens: [{ token: 'ExponentPushToken[personal-follow-fixture]' }] }));
        default:
          response.statusCode = 404;
          return response.end('{}');
      }
    });
    home.listen(0, '127.0.0.1');
    await once(home, 'listening');
    const address = home.address();
    if (!address || typeof address === 'string') throw new Error('Expected a local TCP Home fixture');
    const server = { serverId: configuration.activeServerId, serverUrl: `http://127.0.0.1:${address.port}` };
    const signal = new AbortController().signal;
    const commit = (localId: string) => {
      const fallback = capturePersonalFollowMessageFallback({ credentials, server, sessionId,
        sourceMessage: { localId, seq: localId === 'streamed-answer' ? 7 : 8 },
        evidence: { v: 1, ownerAccountId: 'account-1', event: { kind: 'message' },
          facts: { serverId: server.serverId, kind: 'session' } }, signal, isCurrent: async () => true });
      expect(fallback).not.toBeNull();
      return fallback!(undefined);
    };
    const receiptStarted = Promise.withResolvers<void>();
    const releaseReceipt = Promise.withResolvers<void>();
    let original: Promise<void> | undefined;
    let overlap: Promise<void> | undefined;
    try {
      setActiveAccountSettingsSnapshot(createNotificationAccountSnapshotFixture({
        scopeKey: runWithServerHttpBaseUrl(server.serverUrl, () => resolveAccountSettingsScopeKey(credentials)),
      }));
      const submitted = vi.spyOn(Expo.prototype, 'sendPushNotificationsAsync')
        .mockResolvedValue([{ status: 'ok', id: '' }]);
      if (first !== 'muted') {
        submitted.mockResolvedValueOnce([{ status: 'ok', id: 'first-receipt' }]);
        vi.spyOn(Expo.prototype, 'getPushNotificationReceiptsAsync').mockImplementationOnce(async () => {
          receiptStarted.resolve();
          await releaseReceipt.promise;
          return { 'first-receipt': first === 'rejected'
            ? { status: 'error', message: 'Fixture delivery rejected' }
            : { status: 'ok' } };
        });
        original = commit('streamed-answer');
        await Promise.race([receiptStarted.promise, original]);
        expect(submitted).toHaveBeenCalledTimes(1);
        overlap = commit('streamed-answer');
        releaseReceipt.resolve();
        await Promise.all([original, overlap]);
      } else {
        await commit('streamed-answer');
        expect(submitted).not.toHaveBeenCalled();
        muted = false;
      }
      await commit('streamed-answer');
      await commit('streamed-answer');
      await commit('next-answer');
      expect(submitted.mock.calls.flatMap(([messages]) => messages.map(({ title, body, data }) =>
        [title, body, data?.activityEventLocalId]))).toEqual([
        ...Array.from({ length: first === 'rejected' ? 2 : 1 }, () =>
          ['Session has a new message', '', 'streamed-answer']),
        ['Session has a new message', '', 'next-answer'],
      ]);
    } finally {
      releaseReceipt.resolve();
      await Promise.allSettled([original, overlap]);
      await new Promise<void>((resolve, reject) => home.close(error => error ? reject(error) : resolve()));
    }
  },
);
