import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { SESSION_PENDING_ADMISSION_SETTLEMENT_EVENT_V1, SessionPendingAdmissionSettlementRequestV1Schema,
  SessionPendingAdmissionSettlementResponseV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingAdmissionSettlementV1';

import { createPermissionModeQueueState } from '@/agent/runtime/createPermissionModeQueueState';
import { createInitialHostRuntimeActivityMutation } from '@/agent/runtime/session/activity/createHostRuntimeActivityProjection';
import { encodeBase64, encrypt } from '@/api/encryption';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import type { StoredCredentials } from '@/persistence';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { createApiSessionSocketStub, createSessionRuntimeActivityHomeStub, createSessionTranscriptHomeStub, bindApiSessionSocketPairMock } from '@/testkit/backends/apiSessionSocketHarness';
import { createAccountEncryptionCurrentnessRequestFixture, createPlainSessionFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestApiSessionClient } from '@/testkit/backends/createTestApiSessionClient';
import { createSessionProviderInputConsumer } from './sessionProviderInputConsumer';
import { createSessionProviderInputConsumerSessionAdapter, waitForNextPermissionModeMessage } from '../../waitForNextPermissionModeMessage';
import { createSessionModeOverrideSynchronizer } from '../../sessionModeOverrideSync';

const { mockIo } = vi.hoisted(() => ({ mockIo: vi.fn() }));
// Only network transports are replaced; the client, wake and drain owners stay real.
vi.mock('socket.io-client', () => ({ io: mockIo }));
vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  const unavailable = async () => { throw new Error('test transport disconnected'); };
  return { ...actual, default: { ...actual.default, get: unavailable, post: unavailable, request: unavailable } };
});

describe('active-turn pending wake recovery', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('delivers idle control metadata through the shared waiter without granting materialization of blocked Pending rows', async () => {
    const testHome = await mkdtemp(join(tmpdir(), 'happier-idle-control-wake-'));
    vi.stubEnv('HAPPIER_HOME_DIR', testHome);
    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    const { ApiSessionClient } = await import('@/api/session/sessionClient');
    const sessionSocket = createApiSessionSocketStub();
    const userSocket = createApiSessionSocketStub();
    userSocket.connect.mockImplementation(() => userSocket);
    sessionSocket.connect.mockImplementation(() => sessionSocket);
    bindApiSessionSocketPairMock(mockIo, { sessionSocket, userSocket, fallbackSocket: sessionSocket });
    const session = { ...createPlainSessionFixture({ id: 'idle-control' }), pendingCount: 1, pendingBlockedCount: 1, pendingVersion: 1 };
    const client = createTestApiSessionClient(ApiSessionClient, 'test-token', session);
    const posts = vi.spyOn(axios, 'post');
    const nativeModes: string[] = [];
    const sync = createSessionModeOverrideSynchronizer({
      session: client, isStarted: () => true,
      // The provider/native operation is outside this host input corridor. All metadata and override logic stays real.
      runtime: { async setSessionMode(modeId) { nativeModes.push(modeId); return { status: 'applied', timing: 'current_window' }; } },
    });
    const controller = new AbortController();
    const wait = waitForNextPermissionModeMessage({
      session: client, messageQueue: new MessageQueue2<{ id: string }>(() => 'mode'), abortSignal: controller.signal,
      onMetadataUpdate: async () => { sync.syncFromMetadata(); await sync.flushPendingAfterStart(); },
    });
    const update = (sid: string, version: number) => userSocket.trigger('update', {
      id: `control-${sid}-${version}`, seq: version, createdAt: version,
      body: { t: 'update-session', sid, metadata: { version, value: JSON.stringify({
        ...session.metadata, sessionModeOverrideV1: { v: 1, modeId: 'plan', updatedAt: 2 },
      }) } },
    });
    try {
      await vi.waitFor(() => expect(client.listenerCount('metadata-updated')).toBeGreaterThan(0));
      expect(client.shouldAttemptPendingMaterialization()).toBe(false);
      update('other-session', 2);
      update(session.id, 0);
      await Promise.resolve();
      expect(nativeModes).toEqual([]);
      update(session.id, 2);
      await vi.waitFor(() => expect(nativeModes).toEqual(['plan']));
      expect(client.getPendingQueueState()).toMatchObject({ pendingCount: 1, pendingBlockedCount: 1, pendingVersion: 1 });
      expect(posts.mock.calls.filter(([url]) => String(url).includes('/pending/materialize-next'))).toEqual([]);
      controller.abort();
      await expect(wait).resolves.toBeNull();
    } finally {
      controller.abort(); await wait; await client.close();
      await rm(testHome, { recursive: true, force: true });
      vi.unstubAllEnvs(); reloadConfiguration();
    }
  });

  it('takes an encrypted message that arrived while the Session and Account connections were both down', async () => {
    const testHome = await mkdtemp(join(tmpdir(), 'happier-missed-pending-'));
    vi.stubEnv('HAPPIER_HOME_DIR', testHome);
    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    const { ApiSessionClient } = await import('@/api/session/sessionClient');
    const sessionId = 'c333333333333333333333333';
    const credentials: StoredCredentials = { token: 'test-token', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) } };
    const key = await createResourceDataKey({ credentials, mode: 'e2ee', purpose: 'session', suite: 'legacy' });
    if (key.mode !== 'e2ee') throw new Error('Expected an encrypted Session key');
    const plain = createPlainSessionFixture({ id: sessionId, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 1 });
    const fields = buildSessionMetadataEnvelopeFields({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), credentials,
      accountEncryptionMode: 'e2ee', storedContentMode: 'e2ee', encryptionKey: key.dataKey, encryptionVariant: 'dataKey',
      metadata: plain.metadata, agentState: null,
    });
    // The Home keeps the message; nothing pushes it, because no connection is open when it arrives.
    const home = { online: true, waiting: false, claimed: false, changesReads: 0, refusedWhileOffline: 0 };
    const reachHome = () => {
      if (home.online) return;
      home.refusedWhileOffline += 1;
      throw new Error('test transport disconnected');
    };
    const localId = 'sent-while-offline';
    const pendingState = () => ({ pendingCount: home.waiting && !home.claimed ? 1 : 0, pendingBlockedCount: 0,
      pendingVersion: home.claimed ? 3 : home.waiting ? 2 : 1 });
    const readCurrentness = createAccountEncryptionCurrentnessRequestFixture(credentials);
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      reachHome();
      const { pathname, searchParams } = new URL(String(url));
      if (pathname === '/v1/account/profile') return { status: 200, data: { id: 'owner-account' } };
      if (pathname === `/v1/access-keys/${sessionId}/machine-1`) return { status: 200, data: { accessKey: { id: 'existing' } } };
      if (pathname === '/v1/account/encryption/currentness') return await readCurrentness();
      if (pathname === '/v2/changes') {
        home.changesReads += 1;
        const after = Number(searchParams.get('after'));
        return { status: 200, data: home.waiting && after < 5
          ? { changes: [{ cursor: 5, kind: 'session', entityId: sessionId, changedAt: 5, hint: pendingState() }], nextCursor: 5 }
          : { changes: [], nextCursor: after } };
      }
      if (pathname === `/v2/sessions/${sessionId}/messages`) return { status: 200, data: { messages: [], nextAfterSeq: null } };
      if (pathname === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: createSessionRecordFixture({
        id: sessionId, active: true, encryptionMode: 'e2ee', dataEncryptionKey: key.dataEncryptionKey, share: null,
        metadataLayoutVersion: 1, metadata: fields.sharedMetadata.ciphertext, metadataVersion: plain.metadataVersion,
        ownerMetadata: fields.ownerMetadata, ...pendingState() }) } };
      return { status: pathname === '/v1/auth/ping' ? 200 : 404, data: {} };
    });
    vi.stubGlobal('fetch', vi.fn(async () => {
      reachHome();
      return Response.json(FeaturesResponseSchema.parse({ features: { sharing: { pendingQueueV2: { enabled: true } } },
        capabilities: { session: { runtimeActivity: { protocolVersion: 2 }, pendingInput: { protocolVersion: 5 },
          publisherAuthority: { protocolVersion: 1 } } } }));
    }));
    const activity = createSessionRuntimeActivityHomeStub({ machineId: 'machine-1' });
    const transcript = createSessionTranscriptHomeStub();
    const open: Array<{ clientType: unknown; socket: ReturnType<typeof createApiSessionSocketStub> }> = [];
    let claims = 0;
    mockIo.mockReset().mockImplementation((_url: string, options?: { auth?: { clientType?: string } }) => {
      const socket = createApiSessionSocketStub({ emitWithAck: (event, payload) => {
        if (event === SESSION_PENDING_ADMISSION_SETTLEMENT_EVENT_V1) {
          return SessionPendingAdmissionSettlementResponseV1Schema.parse({ v: 1, result: { status: 'accepted',
            localId: SessionPendingAdmissionSettlementRequestV1Schema.parse(payload).localId } });
        }
        if (event !== 'pending-materialize-next') {
          return activity.answer(event, payload) ?? transcript.answer(event, payload) ?? { ok: false };
        }
        claims += 1;
        if (!home.waiting || home.claimed) return { ok: true, didMaterialize: false, ...pendingState() };
        home.claimed = true;
        return { ok: true, didMaterialize: true, didWrite: false, localId, ...pendingState(), message: {
          id: null, seq: null, localId, providerAction: 'send', messageRole: 'user',
          content: { t: 'encrypted', c: encodeBase64(encrypt(key.dataKey, 'dataKey', {
            role: 'user', content: { type: 'text', text: 'Sent while the computer was offline.' }, meta: {} })) },
          createdAt: 1, updatedAt: 1, deliveryState: { mode: 'provider', unresolved: true } } };
      } });
      open.push({ clientType: options?.auth?.clientType, socket });
      return socket;
    });
    const connected = (clientType: string) => open.some(entry => entry.clientType === clientType && entry.socket.connected);
    const client = createTestApiSessionClient(ApiSessionClient, credentials.token, {
      ...plain, encryptionMode: 'e2ee', encryptionKey: key.dataKey, encryptionVariant: 'dataKey', metadataLayoutVersion: 1,
      ownerMetadata: fields.ownerMetadataValue, ownerMetadataEnvelope: fields.ownerMetadata,
    }, {
      localMachineId: 'machine-1',
      metadataAuthority: { kind: 'owner', credentials, readCurrentCredentials: async () => credentials },
      initialRegisteredSessionStateFieldMutations: [createInitialHostRuntimeActivityMutation({ sessionId,
        agentRuntimeApplicability: 'supported' })],
    });
    const controller = new AbortController();
    let input: Promise<unknown> | undefined;
    try {
      await client.claimCurrentSessionPublisherAuthorityForStartup();
      await client.activateDurableMutationDelivery();
      const { messageQueue } = createPermissionModeQueueState({ session: client,
        agentTargetKey: 'agent:happier.agent.codex/codex', initialPermissionMode: 'default' });
      const consumer = createSessionProviderInputConsumer({ messageQueue, reconcileWhenEmpty: 'skip',
        session: createSessionProviderInputConsumerSessionAdapter(client) });
      let received: { localId?: string | null; text?: string } | undefined;
      input = consumer.waitForNextInput({ abortSignal: controller.signal }).then(batch => {
        received = batch ? { localId: batch.message.localId, text: batch.message.text } : undefined;
      });
      await vi.waitFor(() => {
        expect({ session: connected('session-scoped'), account: connected('user-scoped') }).toEqual({ session: true, account: true });
        expect(home.changesReads).toBeGreaterThan(0);
      }, { timeout: 10_000 });

      home.online = false;
      for (const { socket } of open.filter(entry => entry.socket.connected)) {
        socket.connected = false;
        socket.trigger('disconnect', 'transport close');
      }
      const claimsBeforeReconnect = claims;
      home.waiting = true;
      await vi.waitFor(() => expect(home.refusedWhileOffline).toBeGreaterThan(0), { timeout: 10_000 });
      expect({ session: connected('session-scoped'), account: connected('user-scoped') }).toEqual({ session: false, account: false });
      expect(client.getPendingQueueState()).toMatchObject({ pendingCount: 0 });
      expect(claims).toBe(claimsBeforeReconnect);
      home.online = true;

      await vi.waitFor(() => expect(received).toEqual({ localId, text: 'Sent while the computer was offline.' }), { timeout: 30_000 });
      expect(claims).toBeGreaterThan(claimsBeforeReconnect);
    } finally {
      controller.abort();
      await input;
      await client.close();
      vi.unstubAllGlobals();
      await rm(testHome, { recursive: true, force: true });
      vi.unstubAllEnvs();
      reloadConfiguration();
    }
  }, 60_000);

  it.each([
    { phase: 'active', updateTiming: 'after_rearm' },
    { phase: 'active', updateTiming: 'during_backoff' },
    { phase: 'active', updateTiming: 'repeated_disconnect_during_backoff' },
    { phase: 'idle', updateTiming: 'during_backoff' },
  ] as const)('$phase input survives repeated disconnects and resumes on a pending update $updateTiming without polling', async ({ phase, updateTiming }) => {
    const testHome = await mkdtemp(join(tmpdir(), 'happier-pending-wake-'));
    vi.stubEnv('HAPPIER_HOME_DIR', testHome);
    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    const { ApiSessionClient } = await import('@/api/session/sessionClient');
    const sessionSocket = createApiSessionSocketStub();
    const userSocket = createApiSessionSocketStub();
    // A disconnected transport remains disconnected until the test supplies a server event.
    userSocket.connect.mockImplementation(() => userSocket);
    sessionSocket.connect.mockImplementation(() => sessionSocket);
    bindApiSessionSocketPairMock(mockIo, { sessionSocket, userSocket, fallbackSocket: sessionSocket });
    const session = {
      ...createPlainSessionFixture({ id: 'pending-wake-session' }),
      pendingCount: 0,
      pendingBlockedCount: 0,
      pendingVersion: 0,
    };
    const client = createTestApiSessionClient(ApiSessionClient, 'test-token', session);
    const materialize = vi.spyOn(client, 'materializeNextPendingMessageSafely');
    const consumer = createSessionProviderInputConsumer({
      messageQueue: new MessageQueue2<{ id: string }>(() => 'mode'),
      session: {
        waitForMetadataUpdate: (signal) => client.waitForMetadataUpdate(signal),
        materializeNextPendingMessageSafely: (options) => client.materializeNextPendingMessageSafely(options),
      },
      reconcileWhenEmpty: 'skip',
    });
    const controller = new AbortController();
    const disconnectListenersBeforePump = userSocket.getHandlers('disconnect').length;
    let finished = false;
    vi.useFakeTimers();
    const pump = (phase === 'active'
      ? consumer.pumpPendingWhileActive({
          abortSignal: controller.signal,
          reason: 'socket-disconnect-recovery',
        })
      : consumer.waitForNextInput({ abortSignal: controller.signal })
    ).then(() => { finished = true; });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(materialize).toHaveBeenCalledTimes(1);
      for (let disconnect = 0; disconnect < 2; disconnect += 1) {
        userSocket.trigger('disconnect', 'transport close');
        await vi.advanceTimersByTimeAsync(250);
      }
      expect(finished).toBe(false);
      expect(materialize).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(materialize).toHaveBeenCalledTimes(1);

      if (updateTiming !== 'after_rearm') {
        userSocket.trigger('disconnect', 'transport close');
        await vi.advanceTimersByTimeAsync(0);
      }
      if (updateTiming === 'repeated_disconnect_during_backoff') {
        userSocket.trigger('disconnect', 'transport close');
        await vi.advanceTimersByTimeAsync(0);
      }
      // A dropped Account connection delivers nothing until its replacement opens; meanwhile the
      // Session connection carries the same update.
      if (updateTiming === 'after_rearm') {
        const accountConnections = () => mockIo.mock.calls
          .filter(([, options]) => options?.auth?.clientType === 'user-scoped').length;
        await vi.waitFor(() => expect(accountConnections()).toBe(2), { timeout: 60_000 });
        expect(materialize).toHaveBeenCalledTimes(1);
      }
      const deliveringSocket = updateTiming === 'after_rearm' ? userSocket : sessionSocket;
      deliveringSocket.trigger('update', {
        id: 'pending-wake-update', seq: 1, createdAt: 1,
        body: { t: 'pending-changed', sid: session.id, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 1 },
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(materialize).toHaveBeenCalledTimes(2);
      expect(finished).toBe(false);
      userSocket.trigger('disconnect', 'transport close');
      await vi.advanceTimersByTimeAsync(0);
      controller.abort();
      await pump;
      expect(userSocket.getHandlers('disconnect')).toHaveLength(disconnectListenersBeforePump);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(materialize).toHaveBeenCalledTimes(2);
    } finally {
      controller.abort();
      await pump;
      vi.useRealTimers();
      const metadataListenersBeforeClose = client.listenerCount('metadata-updated');
      const closingMetadataWait = client.waitForMetadataUpdate();
      await client.close();
      await expect(closingMetadataWait).resolves.toBe(false);
      await expect(client.waitForMetadataUpdate()).resolves.toBe(false);
      expect(client.listenerCount('metadata-updated')).toBe(metadataListenersBeforeClose);
      await rm(testHome, { recursive: true, force: true });
      vi.unstubAllEnvs();
      reloadConfiguration();
    }
    expect(finished).toBe(true);
  }, 90_000);
});
