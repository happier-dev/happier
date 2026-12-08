import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';

vi.mock('@/session/transport/http/sessionsHttp', () => ({
  fetchSessionByIdCompat: vi.fn(),
}));

vi.mock('@/api/client/accountEncryptionCurrentnessObservation', () => ({
  readAccountEncryptionCurrentnessForRead: vi.fn(async () => ({
    mode: 'plain' as const,
    version: 1,
    signingKeyFingerprint: null,
    contentKeyFingerprint: null,
    updatedAt: 1,
  })),
}));

import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { resolveExistingSessionAttachContext } from './resolveExistingSessionAttachContext';

describe('C3 resolveExistingSessionAttachContext cost and reuse contract', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('reuses supplied rawSession and accountEncryptionMode with 0 HTTP reads and identical attach payload', async () => {
    const rawSession = createSessionRecordFixture({
      id: 'sess-c3-supplied',
      seq: 11,
      metadataVersion: 4,
      agentStateVersion: 2,
      encryptionMode: 'plain',
      metadata: JSON.stringify({ flavor: 'codex', path: '/tmp/c3', codexSessionId: 'resume-c3' }),
      agentState: JSON.stringify({ controlledByUser: false }),
      dataEncryptionKey: null,
    });

    const result = await resolveExistingSessionAttachContext({
      token: 'tok-c3',
      sessionId: 'sess-c3-supplied',
      credentials: null,
      rawSession,
      accountEncryptionMode: 'plain',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.reason);
    expect(result.vendorResumeId).toBe('resume-c3');
    expect(result.attachPayload).toMatchObject({
      v: 2,
      encryptionMode: 'plain',
      lastObservedMessageSeq: 11,
      snapshot: {
        metadataVersion: 4,
        agentStateVersion: 2,
      },
    });
    expect(vi.mocked(fetchSessionByIdCompat)).not.toHaveBeenCalled();
    expect(vi.mocked(readAccountEncryptionCurrentnessForRead)).not.toHaveBeenCalled();
  });

  it('passes credentials to readAccountEncryptionCurrentnessForRead and coalesces concurrent identical attach reads without post-settlement caching', async () => {
    const credentials = {
      token: 'tok-c3-coal',
      encryption: null,
    };
    const rawSession = createSessionRecordFixture({
      id: 'sess-c3-coal',
      encryptionMode: 'plain',
      metadata: JSON.stringify({ flavor: 'codex', path: '/tmp/c3' }),
      dataEncryptionKey: null,
    });

    let releaseFetch!: () => void;
    const gate = new Promise<void>(resolve => { releaseFetch = resolve; });
    vi.mocked(fetchSessionByIdCompat).mockImplementation(async () => {
      await gate;
      return rawSession;
    });

    await runWithServerHttpBaseUrl('https://home-c3.test', async () => {
      const p1 = resolveExistingSessionAttachContext({
        token: credentials.token,
        sessionId: 'sess-c3-coal',
        credentials,
      });
      const p2 = resolveExistingSessionAttachContext({
        token: credentials.token,
        sessionId: 'sess-c3-coal',
        credentials,
      });

      releaseFetch();
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.ok).toBe(true);
      expect(r2.ok).toBe(true);
      // Concurrent identical reads MUST coalesce into 1 detail read.
      expect(vi.mocked(fetchSessionByIdCompat)).toHaveBeenCalledTimes(1);
      // Credentials MUST be forwarded to readAccountEncryptionCurrentnessForRead.
      expect(vi.mocked(readAccountEncryptionCurrentnessForRead)).toHaveBeenCalledWith(
        expect.objectContaining({ token: credentials.token, credentials }),
      );

      // Subsequent sequential call after settlement MUST fetch fresh (strictly in-flight coalescing, no TTL cache).
      const r3 = await resolveExistingSessionAttachContext({
        token: credentials.token,
        sessionId: 'sess-c3-coal',
        credentials,
      });
      expect(r3.ok).toBe(true);
      expect(vi.mocked(fetchSessionByIdCompat)).toHaveBeenCalledTimes(2);
    });
  });
});
