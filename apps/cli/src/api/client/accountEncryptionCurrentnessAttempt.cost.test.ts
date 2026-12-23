import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import axios from '@/api/client/credentialAxios';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import {
  fetchAccountEncryptionCurrentness,
  resetAccountEncryptionCurrentnessHttpCacheForTests,
} from '@/api/client/accountEncryptionCurrentness';
import { readAccountEncryptionModeFromCurrentness } from '@/api/client/accountEncryptionMode';
import * as observationModule from '@/api/client/accountEncryptionCurrentnessObservation';
import { resolveWorkflowAuthorizedSession } from '@/daemon/workflows/invocationRecoveryObserver';
import { observeWorkflowSessionInputResult } from '@/daemon/workflows/stepExecution';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createSessionRecordFixture } from '@/testkit';

describe('account encryption currentness within-attempt reuse & security boundaries', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetAccountEncryptionCurrentnessHttpCacheForTests();
  });

  it('issues 0 extra currentness GETs across repeated resolveWorkflowAuthorizedSession calls on a warm daemon', async () => {
    const accountId = 'wf-currentness-warm';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.sig`;
    const credentials = { token, encryption: null };
    const sessionId = 'c444444444444444444444444';
    let currentnessReads = 0;
    let sessionReads = 0;

    const channel = await createRequesterCurrentnessSocketHarness();
    const server = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/v1/account/encryption/currentness') {
        currentnessReads += 1;
        res.end(JSON.stringify({
          mode: 'plain',
          version: 1,
          signingKeyFingerprint: null,
          contentKeyFingerprint: null,
          updatedAt: 1,
        }));
        return;
      }
      if (req.url === `/v2/sessions/${sessionId}`) {
        sessionReads += 1;
        res.end(JSON.stringify({
          session: createSessionRecordFixture({
            id: sessionId,
            encryptionMode: 'plain',
            active: true,
            metadata: JSON.stringify({ machineId: 'm1', path: '/repo', flavor: 'claude' }),
          }),
        }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'not_found' }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const holder = observationModule.acquireRequesterAccountEncryptionCurrentness({
      accountId,
      token,
      serverBaseUrl: base,
    });
    try {
      await holder.read();
      const readsAfterWarm = currentnessReads;
      expect(readsAfterWarm).toBe(1);

      await runWithServerHttpBaseUrl(base, async () => {
        for (let i = 0; i < 3; i += 1) {
          const resolved = await resolveWorkflowAuthorizedSession({
            credentials,
            sessionId,
            machineId: 'm1',
          });
          expect(resolved?.machineId).toBe('m1');
        }
        // Recovery observes the input through the Session it just authorized, not a second lookup.
        const authorized = await resolveWorkflowAuthorizedSession({ credentials, sessionId, machineId: 'm1' });
        if (!authorized) throw new Error('Expected the authorized Session');
        const authorizedReads = sessionReads;
        await observeWorkflowSessionInputResult({ credentials, sessionId, localId: 'input-1', snapshotAtMs: Date.now(),
          resolvedSessionTarget: authorized.target }).catch(() => undefined);
        expect(sessionReads).toBe(authorizedReads);
      });

      // Warm daemon Workflow tick must borrow the live observation (0 extra HTTP GETs, not 3).
      expect(currentnessReads - readsAfterWarm).toBe(0);
    } finally {
      await holder.dispose();
      await channel.close();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });

  it('reuses checked read currentness within one attempt only when requester, resource, scope, and revision match, while keeping final effects fresh and evicting on rotation/revocation', async () => {
    const runAttempt = (observationModule as Record<string, unknown>).runWithAccountEncryptionCurrentnessAttempt as
      | (<T>(fn: () => Promise<T>) => Promise<T>)
      | undefined;
    expect(typeof runAttempt).toBe('function');

    let version = 3;
    let revoked = false;
    const calls: Array<{ url: string; auth: string; extra: string }> = [];
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      const headers = (config?.headers ?? {}) as Record<string, string>;
      calls.push({
        url: String(url),
        auth: String(headers.Authorization ?? headers.authorization ?? ''),
        extra: String(headers['X-Test-Header'] ?? ''),
      });
      if (revoked) {
        return { status: 401, data: { error: 'unauthorized' }, headers: {} } as never;
      }
      return {
        status: 200,
        data: {
          mode: 'plain',
          version,
          signingKeyFingerprint: null,
          contentKeyFingerprint: null,
          updatedAt: version,
        },
        headers: {},
      } as never;
    });

    const tokenA = `header.${Buffer.from(JSON.stringify({ sub: 'acct-a' })).toString('base64url')}.sigA`;
    const tokenB = `header.${Buffer.from(JSON.stringify({ sub: 'acct-b' })).toString('base64url')}.sigB`;
    const readForRead = observationModule.readAccountEncryptionCurrentnessForRead as (
      params: Parameters<typeof observationModule.readAccountEncryptionCurrentnessForRead>[0] & { expectedRevision?: number },
    ) => Promise<{ mode: 'plain' | 'e2ee'; version: number }>;

    await runAttempt!(async () => {
      // 1. Same requester, resource, scope, revision -> 1 HTTP GET across 3 reads.
      const r1 = await readForRead({ token: tokenA, serverBaseUrl: 'https://home-a.test' });
      const r2 = await readForRead({ token: tokenA, serverBaseUrl: 'https://home-a.test', expectedRevision: 3 });
      const r3 = await readForRead({ token: tokenA, serverBaseUrl: 'https://home-a.test' });
      expect([r1.version, r2.version, r3.version]).toEqual([3, 3, 3]);
      expect(calls).toHaveLength(1);

      // 2. Different requester -> fresh HTTP GET.
      await readForRead({ token: tokenB, serverBaseUrl: 'https://home-a.test' });
      expect(calls).toHaveLength(2);

      // 3. Different signed authorization header -> fresh HTTP GET.
      await readForRead({
        token: tokenA,
        serverBaseUrl: 'https://home-a.test',
        authorizationHeaders: { Authorization: `Bearer ${tokenA}`, 'X-Test-Header': 'sig-1' },
      });
      expect(calls).toHaveLength(3);

      // 4. Different resource (Home URL) -> fresh HTTP GET.
      await readForRead({ token: tokenA, serverBaseUrl: 'https://home-b.test' });
      expect(calls).toHaveLength(4);

      // 5. Different scope (allowCredentialRecovery: false) -> fresh HTTP GET.
      await readForRead({ token: tokenA, serverBaseUrl: 'https://home-a.test', allowCredentialRecovery: false });
      expect(calls).toHaveLength(5);

      // 6. Revision mismatch -> fresh HTTP GET.
      version = 4;
      const rRev = await readForRead({ token: tokenA, serverBaseUrl: 'https://home-a.test', expectedRevision: 4 });
      expect(rRev.version).toBe(4);
      expect(calls).toHaveLength(6);

      // 7. Final effect (fetchAccountEncryptionCurrentness) ALWAYS hits Home fresh, and rotation evicts attempt cache.
      version = 5;
      const freshEffect = await fetchAccountEncryptionCurrentness({ token: tokenA, serverBaseUrl: 'https://home-a.test' });
      expect(freshEffect.version).toBe(5);
      expect(calls).toHaveLength(7);

      // Subsequent read sees eviction and fetches version 5 (not stale version 4).
      const afterRotation = await readForRead({ token: tokenA, serverBaseUrl: 'https://home-a.test' });
      expect(afterRotation.version).toBe(5);
      expect(calls).toHaveLength(8);

      // The requester mode reader borrows the same attempt, but refresh overrides identity.
      const scope = { token: tokenA, serverBaseUrl: 'https://home-a.test' };
      await expect(readAccountEncryptionModeFromCurrentness(scope, { usage: 'identity' })).resolves.toBe('plain');
      expect(calls).toHaveLength(8);
      revoked = true;
      await expect(readAccountEncryptionModeFromCurrentness(scope, { usage: 'identity', refresh: true }))
        .rejects.toMatchObject({ code: 'account_encryption_currentness_unavailable' });
      expect(calls).toHaveLength(9);
      await expect(readForRead({ token: tokenA, serverBaseUrl: 'https://home-a.test' })).rejects.toThrow();
      expect(calls).toHaveLength(10);
    });
  });
});
