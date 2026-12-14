import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { openSealedProviderAccountUsageSnapshot, type SealedProviderAccountUsageSnapshotV1, type ProviderAccountUsageSnapshotV1 } from '@happier-dev/protocol';

import { createDevinQuotaFetcher } from '@/backends/devin/connectedServices/quotaFetcher';
import { createProviderAccountUsageStore } from '../accountUsage/store';
import { createProviderAccountUsagePersistenceScheduler } from '../accountUsage/persistence';
import { ConnectedServiceQuotasCoordinator } from './ConnectedServiceQuotasCoordinator';

describe('native account usage collection', () => {
  it.each(['plain', 'e2ee'] as const)('publishes the first Devin observation with consent (%s)', async (mode) => {
    const home = await mkdtemp(join(tmpdir(), 'happier-devin-usage-'));
    const data = join(home, 'devin');
    await mkdir(data);
    await writeFile(join(data, 'credentials.toml'), 'windsurf_api_key = "devin-session-token$fixture"');
    let allowed = false;
    let rejectPendingList = false;
    let rateLimitResponseDelayMs = 0;
    let subject = 'devin-user';
    let now = Date.now();
    const credentials = { token: 'test', encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(9) } };
    const published: ProviderAccountUsageSnapshotV1[] = [];
    let pending: string[] = [];
    const network = vi.fn(async () => {
      if (rateLimitResponseDelayMs > 0) {
        now += rateLimitResponseDelayMs;
        rateLimitResponseDelayMs = 0;
        return new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
      }
      return Response.json({
        userStatus: { userId: subject, planStatus: { dailyQuotaRemainingPercent: 80, dailyQuotaResetAtUnix: 1_795_939_200 } },
      });
    });
    vi.stubGlobal('fetch', network);
    const api = {
      getAccountEncryptionMode: async () => mode,
      listProviderAccountUsageRefreshRequests: async () => {
        if (rejectPendingList) throw new Error('Temporary service outage');
        return pending;
      },
      getConnectedServiceCredentialSealed: async () => null,
      getConnectedServiceQuotaSnapshotSealed: async () => null,
      registerProviderAccountUsageSnapshotPlain: async (input: { content: { v: ProviderAccountUsageSnapshotV1 } }) => {
        published.push(input.content.v);
      },
      registerProviderAccountUsageSnapshotSealed: async (input: { sealed: SealedProviderAccountUsageSnapshotV1 }) => {
        const snapshot = openSealedProviderAccountUsageSnapshot({ sealed: input.sealed, material: credentials.encryption });
        if (snapshot) published.push(snapshot);
      },
    };
    const store = createProviderAccountUsageStore();
    const persistence = createProviderAccountUsagePersistenceScheduler({ api, credentials, randomBytes, now: () => now });
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api, credentials, randomBytes, accountUsageStore: store, accountUsagePersistence: persistence,
      quotaFetchers: [createDevinQuotaFetcher({ env: { HAPPIER_DEVIN_CREDENTIALS_PATH: join(data, 'credentials.toml') }, staleAfterMs: 300_000 })],
      readAccountUsageReadSettings: () => allowed ? { byServiceId: { devin: true } } : null,
      now: () => now,
      failureBackoffMinMs: 1_000, failureBackoffJitterPct: 0,
    });
    try {
      await coordinator.tickOnce();
      expect(network).not.toHaveBeenCalled();
      expect(published).toHaveLength(0);

      allowed = true;
      await coordinator.tickOnce();
      await persistence.flush(1000);
      expect(published[0]).toMatchObject({
        providerId: 'devin', recordKey: { accountSubjectId: 'devin-user' },
        meters: [expect.objectContaining({ meterId: 'daily', utilizationPct: 20, resetsAt: 1_795_939_200_000 })],
      });
      const first = published[0]!;
      await coordinator.tickOnce();
      expect(network).toHaveBeenCalledTimes(1);

      pending = [first.recordId];
      now += 1_000;
      coordinator.requestNativeUsageRefresh();
      await coordinator.tickOnce();
      await persistence.flush(1000);
      expect(published[1]).toMatchObject({ recordId: first.recordId, fetchedAtMs: now });

      rejectPendingList = true;
      coordinator.requestNativeUsageRefresh();
      now += 1_000;
      await coordinator.tickOnce();
      await persistence.flush(1000);
      expect(published).toHaveLength(2);
      rejectPendingList = false;
      now += 1_000;
      await coordinator.tickOnce();
      await persistence.flush(1000);
      expect(published[2]).toMatchObject({ recordId: first.recordId, fetchedAtMs: now });

      rateLimitResponseDelayMs = 10_000;
      now += 1_000;
      coordinator.requestNativeUsageRefresh();
      await coordinator.tickOnce();
      const callsAfterRateLimit = network.mock.calls.length;
      const backoffEndsAt = now + 60_000;
      now = backoffEndsAt - 1;
      coordinator.requestNativeUsageRefresh();
      await coordinator.tickOnce();
      expect(network).toHaveBeenCalledTimes(callsAfterRateLimit);
      now = backoffEndsAt;
      await coordinator.tickOnce();
      await persistence.flush(1000);
      expect(network).toHaveBeenCalledTimes(callsAfterRateLimit + 1);
      expect(published[3]).toMatchObject({ recordId: first.recordId, fetchedAtMs: now });

      await rm(join(data, 'credentials.toml'));
      now += 1_000;
      coordinator.requestNativeUsageRefresh();
      await coordinator.tickOnce();
      expect(network).toHaveBeenCalledTimes(callsAfterRateLimit + 1);
      await writeFile(join(data, 'credentials.toml'), 'windsurf_api_key = "devin-session-token$fixture"');
      now += 1_000;
      coordinator.requestNativeUsageRefresh();
      await coordinator.tickOnce();
      await persistence.flush(1000);
      expect(published[4]).toMatchObject({ recordId: first.recordId, fetchedAtMs: now });

      const lastSameSubject = now;
      subject = 'other-devin-user';
      now += 1_000;
      coordinator.requestNativeUsageRefresh();
      await coordinator.tickOnce();
      await persistence.flush(1000);
      expect(published[5]?.recordId).not.toBe(first.recordId);
      expect(published[5]?.recordKey.accountSubjectId).toBe(subject);
      expect(published.filter(({ recordId }) => recordId === first.recordId).map(({ fetchedAtMs }) => fetchedAtMs))
        .toEqual([first.fetchedAtMs, first.fetchedAtMs + 1_000, first.fetchedAtMs + 3_000, backoffEndsAt, lastSameSubject]);
    } finally {
      coordinator.dispose();
      persistence.dispose();
      vi.unstubAllGlobals();
      await rm(home, { recursive: true, force: true });
    }
  });

  it('links the saved Devin record to Sessions that use the same native login', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-devin-usage-link-'));
    const credentialsPath = join(home, 'credentials.toml');
    await writeFile(credentialsPath, 'windsurf_api_key = "devin-session-token$fixture"');
    vi.stubGlobal('fetch', async () => Response.json({
      userStatus: { userId: 'devin-user', planStatus: { dailyQuotaRemainingPercent: 80 } },
    }));
    let now = Date.now();
    let allowed = true;
    let rejectSave = true;
    let rejectLink = false;
    const saved: string[] = [];
    const links: Array<Readonly<{ sessionId: string; recordId: string }>> = [];
    const sessions: Array<{ sessionId: string; agentId: string; environmentVariables?: Record<string, string> }> = [
      { sessionId: 'same-login', agentId: 'devin' },
      { sessionId: 'other-agent', agentId: 'claude' },
      { sessionId: 'own-key', agentId: 'devin', environmentVariables: { WINDSURF_API_KEY: 'other' } },
      { sessionId: 'other-login', agentId: 'devin', environmentVariables: { HAPPIER_DEVIN_CREDENTIALS_PATH: join(home, 'other.toml') } },
    ];
    const credentials = { token: 'test', encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(9) } };
    const api = {
      getAccountEncryptionMode: async () => 'plain' as const,
      getConnectedServiceCredentialSealed: async () => null,
      getConnectedServiceQuotaSnapshotSealed: async () => null,
      registerProviderAccountUsageSnapshotPlain: async (input: { recordId: string }) => {
        if (rejectSave) throw new Error('Temporary service outage');
        saved.push(input.recordId);
      },
    };
    const persistence = createProviderAccountUsagePersistenceScheduler({ api, credentials, randomBytes, now: () => now });
    const coordinator = new ConnectedServiceQuotasCoordinator({
      api, credentials, randomBytes, accountUsageStore: createProviderAccountUsageStore(), accountUsagePersistence: persistence,
      quotaFetchers: [createDevinQuotaFetcher({ env: { HAPPIER_DEVIN_CREDENTIALS_PATH: credentialsPath }, staleAfterMs: 300_000 })],
      readAccountUsageReadSettings: () => allowed ? { byServiceId: { devin: true } } : null,
      listNativeUsageSessions: () => sessions,
      publishAccountUsageRecordId: async (link) => {
        if (rejectLink) throw new Error('Temporary service outage');
        links.push(link);
      },
      now: () => now,
    });
    const tick = async () => {
      await coordinator.tickOnce();
      await persistence.flush(1000);
      await new Promise((resolve) => setImmediate(resolve));
    };
    try {
      await coordinator.tickOnce();
      await persistence.flush(100);
      expect(links).toEqual([]);

      rejectSave = false;
      now += 600_000;
      await tick();
      expect(saved).not.toHaveLength(0);
      expect(links).toEqual([{ sessionId: 'same-login', recordId: saved[0] }]);

      rejectLink = true;
      sessions.push({ sessionId: 'started-later', agentId: 'devin' });
      now += 60_000;
      await tick();
      rejectLink = false;
      now += 60_000;
      await tick();
      now += 60_000;
      await tick();
      expect(links).toEqual([
        { sessionId: 'same-login', recordId: saved[0] },
        { sessionId: 'started-later', recordId: saved[0] },
      ]);

      allowed = false;
      sessions.push({ sessionId: 'after-consent-withdrawn', agentId: 'devin' });
      now += 60_000;
      await tick();
      expect(links).toHaveLength(2);
    } finally {
      coordinator.dispose();
      persistence.dispose();
      vi.unstubAllGlobals();
      await rm(home, { recursive: true, force: true });
    }
  });
});
