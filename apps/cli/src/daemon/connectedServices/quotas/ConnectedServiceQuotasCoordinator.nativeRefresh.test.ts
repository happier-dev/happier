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
    let subject = 'devin-user';
    let now = Date.now();
    const credentials = { token: 'test', encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(9) } };
    const published: ProviderAccountUsageSnapshotV1[] = [];
    let pending: string[] = [];
    const network = vi.fn(async () => Response.json({
      userStatus: { userId: subject, planStatus: { dailyQuotaRemainingPercent: 80, dailyQuotaResetAtUnix: 1_795_939_200 } },
    }));
    vi.stubGlobal('fetch', network);
    const api = {
      getAccountEncryptionMode: async () => mode,
      listProviderAccountUsageRefreshRequests: async () => pending,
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
      quotaFetchers: [createDevinQuotaFetcher({ env: { XDG_DATA_HOME: home }, staleAfterMs: 300_000 })],
      readAccountUsageReadSettings: () => allowed ? { byServiceId: { devin: true } } : null,
      now: () => now,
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

      subject = 'other-devin-user';
      now += 1_000;
      coordinator.requestNativeUsageRefresh();
      await coordinator.tickOnce();
      await persistence.flush(1000);
      expect(published[2]?.recordId).not.toBe(first.recordId);
      expect(published[2]?.recordKey.accountSubjectId).toBe(subject);
      expect(published.filter(({ recordId }) => recordId === first.recordId).map(({ fetchedAtMs }) => fetchedAtMs))
        .toEqual([first.fetchedAtMs, now - 1_000]);
    } finally {
      coordinator.dispose();
      persistence.dispose();
      vi.unstubAllGlobals();
      await rm(home, { recursive: true, force: true });
    }
  });
});
