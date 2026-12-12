import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildConnectedServiceCredentialRecord, type ProviderAccountUsageSnapshotV1 } from '@happier-dev/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDevinQuotaFetcher, mapDevinUserStatusToQuotaSnapshot } from './quotaFetcher';

function userStatusResponse(overrides?: Record<string, unknown>) {
  return {
    userStatus: {
      email: 'devin@example.com',
      userId: 'user-123',
      teamId: 'team-123',
      planStatus: {
        dailyQuotaRemainingPercent: 100,
        dailyQuotaResetAtUnix: '1795939200',
        weeklyQuotaRemainingPercent: 92,
        weeklyQuotaResetAtUnix: '1795939200',
        planInfo: {
          planName: 'Max',
          hideDailyQuota: true,
          isDevin: true,
          billingStrategy: 'BILLING_STRATEGY_QUOTA',
        },
        ...(overrides?.planStatus as Record<string, unknown> | undefined),
      },
      ...(overrides?.userStatus as Record<string, unknown> | undefined),
    },
  };
}

describe('mapDevinUserStatusToQuotaSnapshot', () => {
  it('maps the visible weekly Devin quota with account identity and reset time', () => {
    const snapshot = mapDevinUserStatusToQuotaSnapshot({
      raw: userStatusResponse(), now: 1_700_000_000_000, staleAfterMs: 60_000,
    });

    expect(snapshot).toMatchObject({
      serviceId: 'devin', providerId: 'devin', activeAccountId: 'user-123', providerOrganizationId: 'team-123',
      planLabel: 'Max', accountLabel: 'devin@example.com', source: 'provider_api', confidence: 'exact',
    });
    expect(snapshot?.meters).toEqual([expect.objectContaining({
      meterId: 'weekly', label: 'Weekly', remaining: 92, remainingPct: 92, used: 8, usedPct: 8,
      limit: 100, utilizationPct: 8, resetsAt: 1_795_939_200_000, resetAtMs: 1_795_939_200_000,
      status: 'ok', windowDurationMs: 7 * 24 * 60 * 60 * 1000,
    })]);
    expect(snapshot?.meters).toHaveLength(1);
  });

  it('uses the daily quota as Devin’s weekly line when the daily line is hidden and no weekly percent is present', () => {
    const raw = userStatusResponse();
    delete (raw.userStatus.planStatus as Record<string, unknown>).weeklyQuotaRemainingPercent;
    const snapshot = mapDevinUserStatusToQuotaSnapshot({ raw, now: 1, staleAfterMs: 60_000 });
    expect(snapshot?.meters).toEqual([expect.objectContaining({ meterId: 'weekly', remainingPct: 100 })]);
  });

  it('keeps a visible daily quota beside the weekly quota', () => {
    const raw = userStatusResponse();
    (raw.userStatus.planStatus.planInfo as Record<string, unknown>).hideDailyQuota = false;
    (raw.userStatus.planStatus as Record<string, unknown>).dailyQuotaRemainingPercent = 75;
    const snapshot = mapDevinUserStatusToQuotaSnapshot({ raw, now: 1, staleAfterMs: 60_000 });
    expect(snapshot?.meters.map((meter) => [meter.meterId, meter.remainingPct])).toEqual([['daily', 75], ['weekly', 92]]);
  });
});

describe('createDevinQuotaFetcher', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads the local Devin credential without exposing it and fetches GetUserStatus over Connect JSON', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-devin-quota-'));
    try {
      await mkdir(join(root, 'devin'), { recursive: true });
      await writeFile(join(root, 'devin', 'credentials.toml'), [
        'windsurf_api_key = "devin-session-token$test-token"',
        'api_server_url = "https://server.example"',
      ].join('\n'));
      const fetchMock = vi.fn(async () => new Response(JSON.stringify(userStatusResponse()), { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);
      const fetcher = createDevinQuotaFetcher({
        env: { HAPPIER_DEVIN_CREDENTIALS_PATH: join(root, 'devin', 'credentials.toml') } as NodeJS.ProcessEnv,
        staleAfterMs: 60_000,
      });
      const storedSnapshot = {
        providerId: 'devin',
        recordKey: { subjectKind: 'account', accountSubjectId: 'user-123' },
      } as ProviderAccountUsageSnapshotV1;
      const native = await fetcher.readNativeCredentialForUsage?.({
        snapshot: storedSnapshot, now: 1_000, signal: new AbortController().signal,
      });

      expect(native?.record).toMatchObject({
        serviceId: 'devin', kind: 'token',
        token: { token: 'devin-session-token$test-token', providerAccountId: 'user-123' },
      });
      expect((native?.record.token as { raw?: unknown }).raw).toEqual({ apiServerUrl: 'https://server.example' });

      const snapshot = await fetcher.fetch({ record: native!.record, now: 2_000, signal: new AbortController().signal });
      expect(fetchMock).toHaveBeenCalledWith('https://server.example/exa.seat_management_pb.SeatManagementService/GetUserStatus', expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'Connect-Protocol-Version': '1', 'Content-Type': 'application/json' }),
      }));
      const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown[] | undefined)?.[1] && ((fetchMock.mock.calls[0] as unknown[])[1] as RequestInit).body));
      expect(body.metadata).toMatchObject({
        apiKey: 'devin-session-token$test-token',
        ideName: 'devin-cli',
        ideType: 'chisel',
        extensionName: 'chisel',
      });
      expect(body.metadata.ideVersion).toMatch(/^3000\./);
      expect(body.metadata.extensionVersion).toBe(body.metadata.ideVersion);
      expect(snapshot).toMatchObject({ activeAccountId: 'user-123', planLabel: 'Max' });
      expect(snapshot?.meters[0]).toMatchObject({ meterId: 'weekly', remainingPct: 92 });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('classifies an expired Devin session token as an auth failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
    const fetcher = createDevinQuotaFetcher({ env: {} as NodeJS.ProcessEnv, staleAfterMs: 60_000 });
    const record = buildConnectedServiceCredentialRecord({
      now: 1, serviceId: 'devin', profileId: 'acct:test', kind: 'token',
      token: { token: 'devin-session-token$expired', providerAccountId: 'user-123', providerEmail: null },
    });
    await expect(fetcher.fetch({ record, now: 1, signal: new AbortController().signal })).rejects.toMatchObject({
      quotaFetchErrorCode: 'auth_failure', reconnectRequired: true,
    });
  });
});
