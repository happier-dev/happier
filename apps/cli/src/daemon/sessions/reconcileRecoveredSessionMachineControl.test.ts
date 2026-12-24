import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAccountScopedCryptoMaterialSnapshotV1,
  convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
} from '@happier-dev/protocol';
import type { StoredCredentials } from '@/persistence';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { readSessionMetadataTupleWriterSnapshot } from '@/session/metadata/updateSessionMetadataWithRetry';
import type { TrackedSession } from '@/daemon/types';
import { mintSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { createRequesterSessionAccountContextCustody } from '@/daemon/sessionEncryption/requesterSessionAccountContextCustody';
import { createRequesterSessionRuntimeContextResolver, type RequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { createRecoveredSessionMachineControlReconciler, reconcileRecoveredSessionMachineControl } from './reconcileRecoveredSessionMachineControl';

const http = vi.hoisted(() => ({
  fetch: vi.fn(), patch: vi.fn(), tuple: vi.fn(), currentness: vi.fn(),
}));
// These are the existing HTTP adapters; tuple ownership, projection, encryption and CAS remain real.
vi.mock('@/session/transport/http/sessionsHttp', () => ({
  fetchSessionByIdCompat: http.fetch,
  patchSessionMetadata: http.patch,
  patchSessionMetadataEnvelopeTuple: http.tuple,
}));
vi.mock('@/api/client/connectedServiceCredentialApi', () => ({
  fetchAccountEncryptionCurrentness: http.currentness,
}));
beforeEach(() => { http.fetch.mockReset(); http.patch.mockReset(); http.tuple.mockReset(); http.currentness.mockReset(); });
afterEach(() => vi.restoreAllMocks());

describe('recovered runner machine control', () => {
  it.each(['plain', 'e2ee'] as const)('repairs %s owner-envelope routing without retiring the publisher', async (mode) => {
    const secret = new Uint8Array(32).fill(7);
    const credentials: StoredCredentials = { token: 'recovered-' + mode, encryption: mode === 'plain' ? null : { type: 'legacy', secret } };
    const currentness = {
      mode, version: 1, signingKeyFingerprint: null,
      contentKeyFingerprint: mode === 'plain' ? null
        : convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
          createAccountScopedCryptoMaterialSnapshotV1({
            accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret },
          }).contentPublicKeyFingerprint,
        ),
      updatedAt: 1,
      recipientEnvelopeReadiness: mode === 'plain'
        ? { status: 'unavailable' as const, reason: 'plain_account' as const } : { status: 'available' as const },
    };
    http.currentness.mockResolvedValue(currentness);
    const initial = createTestMetadata({
      machineId: 'old-machine', hostPid: 1234, path: '/workspace/repo',
      summary: { text: 'Keep this', updatedAt: 1 },
      sessionWorkspaceLocationV1: { v: 1, machineId: 'old-machine', agentPath: '/sandbox/repo', machinePath: '/workspace/repo' },
    });
    const fields = buildSessionMetadataEnvelopeFields({
      writePolicy: admitAccountWritePolicy({ mode: mode, accountScopedWriteV2At: null }),
      credentials, accountEncryptionMode: mode, metadata: initial, agentState: null,
      ...(mode === 'plain' ? { storedContentMode: 'plain' as const }
        : { storedContentMode: 'e2ee' as const, encryptionKey: secret, encryptionVariant: 'legacy' as const }),
    });
    let stored = createSessionRecordFixture({
      id: 'recovered-' + mode, encryptionMode: mode, dataEncryptionKey: null,
      metadataLayoutVersion: 1, share: null, metadataVersion: 3, agentStateVersion: 0,
      metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata,
      agentState: fields.agentState,
    });
    http.fetch.mockImplementation(async () => stored);
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { accessKey: { id: 'binding' } } });
    http.tuple.mockImplementation(async (request) => {
      if (stored.agentStateVersion === undefined) throw new Error('Missing Agent-state version');
      stored = { ...stored, ownerMetadata: request.patch.ownerMetadata,
        metadataVersion: stored.metadataVersion + 1, agentStateVersion: stored.agentStateVersion + 1 };
      return { success: true, metadataLayoutVersion: 1,
        sharedMetadata: { version: stored.metadataVersion }, agentState: { version: stored.agentStateVersion } };
    });
    const params = { credentials, sessionId: stored.id, machineId: 'new-machine', runnerPid: 1234 };
    await reconcileRecoveredSessionMachineControl(params);
    const snapshot = await readSessionMetadataTupleWriterSnapshot({ credentials, accountEncryptionCurrentness: currentness, rawSession: stored });
    expect(snapshot.value.metadata).toMatchObject({
      machineId: 'new-machine', hostPid: 1234, path: initial.path, summary: initial.summary,
      sessionWorkspaceLocationV1: { ...initial.sessionWorkspaceLocationV1, machineId: 'new-machine' },
    });
    const version = stored.metadataVersion;
    await reconcileRecoveredSessionMachineControl(params);
    expect(stored.metadataVersion).toBe(version);
  });
  it('preserves the owner envelope of a different current runner', async () => {
    const credentials: StoredCredentials = { token: 'different-runner', encryption: null };
    http.currentness.mockResolvedValue({
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
    });
    const fields = buildSessionMetadataEnvelopeFields({
      writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
      credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
      metadata: createTestMetadata({ machineId: 'handoff-target', hostPid: 5678 }), agentState: null,
    });
    const stored = createSessionRecordFixture({
      id: 'already-moved', encryptionMode: 'plain', metadataLayoutVersion: 1, share: null,
      dataEncryptionKey: null, metadataVersion: 9,
      metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata, agentState: fields.agentState,
    });
    http.fetch.mockResolvedValue(stored);
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { accessKey: { id: 'binding' } } });
    await reconcileRecoveredSessionMachineControl({
      credentials, sessionId: stored.id, machineId: 'new-machine', runnerPid: 1234,
    });
    expect(http.tuple).not.toHaveBeenCalled();
    expect(stored.ownerMetadata).toEqual(fields.ownerMetadata);
  });

  it('repairs an adopted session without waiting for unrelated blocked recovery', async () => {
    const credentials: StoredCredentials = { token: 'scope-recovery-token', encryption: null };
    http.currentness.mockResolvedValue({
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
    });
    let releaseBlocked!: () => void;
    let markBlocked!: () => void;
    const blocked = new Promise<void>(resolve => { markBlocked = resolve; });
    const release = new Promise<void>(resolve => { releaseBlocked = resolve; });
    const requests: string[] = [];
    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      const value = String(url);
      const sessionId = value.includes('scope-blocked') ? 'scope-blocked' : 'scope-adopted';
      if (value.includes('/access-keys/')) {
        requests.push(sessionId);
        if (sessionId === 'scope-blocked') { markBlocked(); await release; }
        return { status: 200, data: { accessKey: { id: 'binding' } } };
      }
      throw new Error('Unexpected HTTP request: ' + String(url));
    });
    http.fetch.mockImplementation(async ({ sessionId }: { sessionId: string }) => {
      const fields = buildSessionMetadataEnvelopeFields({
        writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
        credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
        metadata: createTestMetadata({ machineId: 'scope-machine', hostPid: 2 }), agentState: null,
      });
      return createSessionRecordFixture({
        id: sessionId, encryptionMode: 'plain', dataEncryptionKey: null,
        metadataLayoutVersion: 1, share: null, metadataVersion: 1, agentStateVersion: 0,
        metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata, agentState: fields.agentState,
      });
    });
    const failures: unknown[] = [];
    const recovery = createRecoveredSessionMachineControlReconciler({
      credentials, machineId: 'scope-machine', recoveredSessionIds: ['scope-blocked'],
      withSessionAccountContext: async (_sessionId, operation) => await operation(null),
      getLiveSessions: () => [
        { happySessionId: 'scope-blocked', pid: 1 },
        { happySessionId: 'scope-adopted', pid: 2 },
      ],
      isMachineReady: () => true,
      onError: error => { failures.push(error); },
    });
    const background = recovery.reconcilePending();
    await blocked;
    let repaired = false;
    const adopted = recovery.reconcileSession('scope-adopted').then(() => { repaired = true; });
    try {
      // The HTTP boundary above resolves immediately for the adopted session;
      // one event-loop turn drains those promise continuations without releasing A.
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(repaired).toBe(true);
      expect(failures).toEqual([]);
    } finally {
      releaseBlocked();
      await Promise.all([background, adopted]);
    }
    expect(requests.filter(id => id === 'scope-adopted')).toHaveLength(1);
  });

  it("takes a guest's Session over as the guest, and leaves one alone whose person's sign-in isn't here", async () => {
    const owner: StoredCredentials = { token: 'computer-owner-token', encryption: null };
    const guest: StoredCredentials = { token: 'guest-token', encryption: null };
    const attribution = { serverId: 'home', accountId: 'guest', machineId: 'person-machine', installationId: 'installation' };
    const track = (happySessionId: string, pid: number, extra: Partial<TrackedSession>): TrackedSession =>
      ({ trackingKey: mintSessionTrackingKey(), startedBy: 'daemon', happySessionId, pid, ...extra });
    // The kept sign-in stands in for its Home observation; the custody that chooses it is the daemon's own.
    const kept = { bootstrap: { attribution, credentials: guest, serverHttpBaseUrl: 'https://home.test',
      getBoundSessionId: () => 'person-guest' }, isCurrent: async () => true } as unknown as RequesterSessionRuntimeContext;
    const tracked = [
      track('person-owner', 1, {}),
      track('person-guest', 2, { requesterWorkAttributionV1: attribution, requesterSessionRuntimeContext: kept }),
      track('person-without-sign-in', 3, { scopedSessionRequester: { attribution, homeServerIdentityId: 'home' } }),
    ];
    const trackedSessions = new Map(tracked.map(session => [session.trackingKey!, session]));
    const { withSessionAccountContext } = createRequesterSessionAccountContextCustody({ trackedSessions,
      resolveRequesterSessionRuntimeContext: createRequesterSessionRuntimeContextResolver({ trackedSessions,
        getCreateRuntime: () => null, recoverBootstrap: async () => null }),
      serverId: 'home', machineId: 'person-machine', externalActionAccountId: 'owner', isRetired: () => false });
    http.currentness.mockResolvedValue({
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
    });
    const calls: string[] = [];
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      calls.push(`${String(url).split('/').at(-2)}: ${String(config?.headers?.Authorization)}`);
      return { status: 200, data: { accessKey: { id: 'binding' } } };
    });
    http.fetch.mockImplementation(async ({ sessionId, token }: { sessionId: string; token: string }) => {
      calls.push(`${sessionId}: Bearer ${token}`);
      const fields = buildSessionMetadataEnvelopeFields({
        writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
        credentials: owner, accountEncryptionMode: 'plain', storedContentMode: 'plain',
        metadata: createTestMetadata({ machineId: 'person-machine', hostPid: 2 }), agentState: null,
      });
      return createSessionRecordFixture({
        id: sessionId, encryptionMode: 'plain', dataEncryptionKey: null,
        metadataLayoutVersion: 1, share: null, metadataVersion: 1, agentStateVersion: 0,
        metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata, agentState: fields.agentState,
      });
    });
    const failures: string[] = [];
    await createRecoveredSessionMachineControlReconciler({
      credentials: owner, withSessionAccountContext, machineId: 'person-machine',
      recoveredSessionIds: tracked.map(session => session.happySessionId!), getLiveSessions: () => tracked,
      isMachineReady: () => true, onError: (_error, sessionId) => { failures.push(sessionId); },
    }).reconcilePending();
    expect(new Set(calls)).toEqual(new Set(['person-owner: Bearer computer-owner-token', 'person-guest: Bearer guest-token']));
    expect(failures).toEqual(['person-without-sign-in']);
  });

});
