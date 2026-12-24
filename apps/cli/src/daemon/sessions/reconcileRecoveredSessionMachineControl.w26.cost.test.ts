import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StoredCredentials } from '@/persistence';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';

import { createRecoveredSessionMachineControlReconciler } from './reconcileRecoveredSessionMachineControl';

const http = vi.hoisted(() => ({
  fetch: vi.fn(),
  patch: vi.fn(),
  tuple: vi.fn(),
  currentness: vi.fn(),
}));

// Only the existing HTTP adapters are mocked; tuple ownership, projection, encryption, and CAS remain real.
vi.mock('@/session/transport/http/sessionsHttp', () => ({
  fetchSessionByIdCompat: http.fetch,
  patchSessionMetadata: http.patch,
  patchSessionMetadataEnvelopeTuple: http.tuple,
}));

vi.mock('@/api/client/connectedServiceCredentialApi', () => ({
  fetchAccountEncryptionCurrentness: http.currentness,
}));

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function createStoredPlainSession(credentials: StoredCredentials, sessionId: string, hostPid: number, machineId = 'old-machine') {
  const fields = buildSessionMetadataEnvelopeFields({
    writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
    credentials,
    accountEncryptionMode: 'plain',
    storedContentMode: 'plain',
    metadata: createTestMetadata({ machineId, hostPid, path: '/workspace/repo' }),
    agentState: null,
  });
  return createSessionRecordFixture({
    id: sessionId,
    encryptionMode: 'plain',
    dataEncryptionKey: null,
    metadataLayoutVersion: 1,
    share: null,
    metadataVersion: 1,
    agentStateVersion: 0,
    metadata: fields.sharedMetadata.ciphertext,
    ownerMetadata: fields.ownerMetadata,
    agentState: fields.agentState,
  });
}

beforeEach(() => {
  http.fetch.mockReset();
  http.patch.mockReset();
  http.tuple.mockReset();
  http.currentness.mockReset();
  http.currentness.mockResolvedValue({
    mode: 'plain',
    version: 1,
    signingKeyFingerprint: null,
    contentKeyFingerprint: null,
    updatedAt: 1,
    recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('reconcileRecoveredSessionMachineControl bounded concurrency (W26-5)', () => {
  it('reconciles pending recovered sessions with bounded concurrency 4 and isolates per-session errors', async () => {
    const credentials: StoredCredentials = { token: 'w26-conc-token', encryption: null };
    const sessionIds = ['w26-conc-1', 'w26-conc-2', 'w26-conc-3', 'w26-conc-4', 'w26-conc-5', 'w26-conc-6'];
    const storedById = new Map(
      sessionIds.map((sessionId, index) => [sessionId, createStoredPlainSession(credentials, sessionId, 1000 + index)]),
    );

    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { accessKey: { id: 'binding' } } });

    let failSession3 = true;
    let inFlight = 0;
    let peakInFlight = 0;
    const fetchedIds: string[] = [];
    const patchedIds: string[] = [];

    http.fetch.mockImplementation(async ({ sessionId }: { sessionId: string }) => {
      fetchedIds.push(sessionId);
      inFlight += 1;
      if (inFlight > peakInFlight) peakInFlight = inFlight;
      try {
        await delay(30);
        if (failSession3 && sessionId === 'w26-conc-3') {
          throw new Error('transient-fetch-error');
        }
        return storedById.get(sessionId) ?? null;
      } finally {
        inFlight -= 1;
      }
    });

    http.tuple.mockImplementation(async (request: {
      sessionId: string;
      patch: { ownerMetadata?: ReturnType<typeof createStoredPlainSession>['ownerMetadata'] };
    }) => {
      const current = storedById.get(request.sessionId);
      if (!current || current.agentStateVersion === undefined) throw new Error('Missing stored session');
      const next: ReturnType<typeof createStoredPlainSession> = {
        ...current,
        ownerMetadata: request.patch.ownerMetadata ?? current.ownerMetadata,
        metadataVersion: current.metadataVersion + 1,
        agentStateVersion: current.agentStateVersion + 1,
      };
      storedById.set(request.sessionId, next);
      patchedIds.push(request.sessionId);
      return {
        success: true,
        metadataLayoutVersion: 1,
        sharedMetadata: { version: next.metadataVersion },
        agentState: { version: next.agentStateVersion },
      };
    });

    const errors: Array<{ sessionId: string; message: string }> = [];
    const recovery = createRecoveredSessionMachineControlReconciler({
      credentials,
      withSessionAccountContext: async (_sessionId, operation) => await operation(null),
      machineId: 'w26-conc-machine',
      recoveredSessionIds: sessionIds,
      getLiveSessions: () => sessionIds.map((happySessionId, index) => ({ happySessionId, pid: 1000 + index })),
      isMachineReady: () => true,
      onError: (error, sessionId) => {
        errors.push({ sessionId, message: error instanceof Error ? error.message : String(error) });
      },
    });

    await recovery.reconcilePending();

    // RED on HEAD (peakInFlight === 1); GREEN with bounded concurrency 4.
    expect(peakInFlight).toBe(4);
    expect(errors).toEqual([{ sessionId: 'w26-conc-3', message: 'transient-fetch-error' }]);
    expect(patchedIds.sort()).toEqual(['w26-conc-1', 'w26-conc-2', 'w26-conc-4', 'w26-conc-5', 'w26-conc-6']);

    // Retry pass must only re-attempt the failed session; succeeded sessions were removed from pending.
    failSession3 = false;
    fetchedIds.length = 0;
    patchedIds.length = 0;

    await recovery.reconcilePending();

    expect(fetchedIds).toEqual(['w26-conc-3']);
    expect(patchedIds).toEqual(['w26-conc-3']);

    // Once all pending sessions succeed, a subsequent pass performs zero work.
    fetchedIds.length = 0;
    await recovery.reconcilePending();
    expect(fetchedIds).toEqual([]);
  });

  it('coalesces concurrent reconcilePending callers behind inFlight without duplicating work', async () => {
    const credentials: StoredCredentials = { token: 'w26-coal-token', encryption: null };
    const sessionIds = ['w26-coal-1', 'w26-coal-2', 'w26-coal-3', 'w26-coal-4'];
    const storedById = new Map(
      sessionIds.map((sessionId, index) => [sessionId, createStoredPlainSession(credentials, sessionId, 2000 + index, 'w26-coal-machine')]),
    );

    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { accessKey: { id: 'binding' } } });

    let markStarted!: () => void;
    let releaseGate!: () => void;
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    const gate = new Promise<void>(resolve => { releaseGate = resolve; });
    const fetchCounts = new Map<string, number>();

    http.fetch.mockImplementation(async ({ sessionId }: { sessionId: string }) => {
      fetchCounts.set(sessionId, (fetchCounts.get(sessionId) ?? 0) + 1);
      markStarted();
      await gate;
      return storedById.get(sessionId) ?? null;
    });

    const errors: unknown[] = [];
    const recovery = createRecoveredSessionMachineControlReconciler({
      credentials,
      withSessionAccountContext: async (_sessionId, operation) => await operation(null),
      machineId: 'w26-coal-machine',
      recoveredSessionIds: sessionIds,
      getLiveSessions: () => sessionIds.map((happySessionId, index) => ({ happySessionId, pid: 2000 + index })),
      isMachineReady: () => true,
      onError: error => { errors.push(error); },
    });

    const first = recovery.reconcilePending();
    await started;
    const second = recovery.reconcilePending();
    const third = recovery.reconcilePending();
    releaseGate();
    await Promise.all([first, second, third]);

    expect(errors).toEqual([]);
    for (const sessionId of sessionIds) {
      expect(fetchCounts.get(sessionId)).toBe(1);
    }
  });

  it('preserves sessions enqueued during an active reconcilePending pass without dropping them', async () => {
    const credentials: StoredCredentials = { token: 'w26-enq-token', encryption: null };
    const liveSessions: Array<{ happySessionId: string; pid: number }> = [
      { happySessionId: 'w26-enq-1', pid: 3001 },
      { happySessionId: 'w26-enq-2', pid: 3002 },
    ];
    const storedById = new Map([
      ['w26-enq-1', createStoredPlainSession(credentials, 'w26-enq-1', 3001, 'w26-enq-machine')],
      ['w26-enq-2', createStoredPlainSession(credentials, 'w26-enq-2', 3002, 'w26-enq-machine')],
      ['w26-enq-3', createStoredPlainSession(credentials, 'w26-enq-3', 3003, 'w26-enq-machine')],
    ]);

    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { accessKey: { id: 'binding' } } });

    let markBlocked!: () => void;
    let releaseBlocked!: () => void;
    const blocked = new Promise<void>(resolve => { markBlocked = resolve; });
    const release = new Promise<void>(resolve => { releaseBlocked = resolve; });
    const fetchCounts = new Map<string, number>();

    http.fetch.mockImplementation(async ({ sessionId }: { sessionId: string }) => {
      fetchCounts.set(sessionId, (fetchCounts.get(sessionId) ?? 0) + 1);
      if (sessionId === 'w26-enq-1') {
        markBlocked();
        await release;
      }
      return storedById.get(sessionId) ?? null;
    });

    let machineReady = true;
    const errors: unknown[] = [];
    const recovery = createRecoveredSessionMachineControlReconciler({
      credentials,
      withSessionAccountContext: async (_sessionId, operation) => await operation(null),
      machineId: 'w26-enq-machine',
      recoveredSessionIds: ['w26-enq-1', 'w26-enq-2'],
      getLiveSessions: () => liveSessions,
      isMachineReady: () => machineReady,
      onError: error => { errors.push(error); },
    });

    const pass1 = recovery.reconcilePending();
    await blocked;

    // A new session is enqueued while pass1 is active and machine readiness briefly flaps.
    // pass1 must not inspect or drop it against pass1's stale live snapshot.
    liveSessions.push({ happySessionId: 'w26-enq-3', pid: 3003 });
    machineReady = false;
    await recovery.reconcileSession('w26-enq-3');
    machineReady = true;

    const pass2 = recovery.reconcilePending();
    releaseBlocked();
    await Promise.all([pass1, pass2]);

    expect(errors).toEqual([]);
    expect(fetchCounts.get('w26-enq-1')).toBe(1);
    expect(fetchCounts.get('w26-enq-2')).toBe(1);
    expect(fetchCounts.get('w26-enq-3')).toBe(1);
  });
});
