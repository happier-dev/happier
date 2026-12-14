import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildConnectedServiceCredentialRecord } from '@happier-dev/protocol';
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

  it('reads a quota whose percent was omitted but whose reset is present as exhausted', () => {
    // Devin's response follows proto3 JSON and leaves zero-valued fields out.
    const raw = userStatusResponse();
    const planStatus = raw.userStatus.planStatus as Record<string, unknown>;
    (planStatus.planInfo as Record<string, unknown>).hideDailyQuota = false;
    delete planStatus.dailyQuotaRemainingPercent;
    delete planStatus.weeklyQuotaRemainingPercent;

    expect(mapDevinUserStatusToQuotaSnapshot({ raw, now: 1_000, staleAfterMs: 300_000 })?.meters).toMatchObject([
      { meterId: 'daily', remainingPct: 0, isExhausted: true },
      { meterId: 'weekly', remainingPct: 0, isExhausted: true },
    ]);

    delete planStatus.dailyQuotaResetAtUnix;
    delete planStatus.weeklyQuotaResetAtUnix;
    expect(mapDevinUserStatusToQuotaSnapshot({ raw, now: 1_000, staleAfterMs: 300_000 })?.meters).toEqual([]);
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
        env: { HOME: root, HAPPIER_DEVIN_CREDENTIALS_PATH: '~/devin/credentials.toml' },
        staleAfterMs: 60_000,
      });
      const record = await fetcher.readNativeCredentialForUsage?.(1_000);
      expect(record).not.toBeNull();
      const snapshot = await fetcher.fetch({ record: record!, now: 2_000, signal: new AbortController().signal });
      expect(fetchMock).toHaveBeenCalledWith('https://server.example/exa.seat_management_pb.SeatManagementService/GetUserStatus', expect.objectContaining({
        method: 'POST',
        redirect: 'error',
        headers: expect.objectContaining({ 'Connect-Protocol-Version': '1', 'Content-Type': 'application/json' }),
      }));
      const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown[] | undefined)?.[1] && ((fetchMock.mock.calls[0] as unknown[])[1] as RequestInit).body));
      expect(body.metadata).toMatchObject({
        apiKey: 'devin-session-token$test-token',
        ideName: 'devin-cli',
        ideType: 'chisel',
        ideVersion: expect.stringMatching(/^\d+\.\d+\.\d+$/),
        extensionName: 'chisel',
        extensionVersion: expect.stringMatching(/^\d+\.\d+\.\d+$/),
      });
      expect(snapshot).toMatchObject({ activeAccountId: 'user-123', planLabel: 'Max' });
      expect(snapshot?.meters[0]).toMatchObject({ meterId: 'weekly', remainingPct: 92 });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('refuses HTTP and redacts transport and response failures', async () => {
    const transport = vi.fn(async () => { throw new Error('test-token'); });
    vi.stubGlobal('fetch', transport);
    const fetcher = createDevinQuotaFetcher({ env: {}, staleAfterMs: 60_000 });
    const read = (apiServerUrl: string) => {
      const credential = buildConnectedServiceCredentialRecord({
        now: 1, serviceId: 'devin', profileId: 'native', kind: 'token',
        token: { token: 'test-token', providerAccountId: null, providerEmail: null },
      });
      if (credential.kind !== 'token') throw new Error('Expected a token credential');
      return fetcher.fetch({
        record: { ...credential, token: { ...credential.token, raw: { apiServerUrl } } },
        now: 1, signal: new AbortController().signal,
      });
    };
    await expect(read('http://server.example')).rejects.toMatchObject({ quotaFetchErrorCode: 'malformed' });
    expect(transport).not.toHaveBeenCalled();
    await expect(read('https://server.example')).rejects.toMatchObject({
      quotaFetchErrorCode: 'network', message: expect.not.stringContaining('test-token'),
    });
    vi.stubGlobal('fetch', async () => new Response('test-token'));
    await expect(read('https://server.example')).rejects.toMatchObject({
      quotaFetchErrorCode: 'malformed', message: expect.not.stringContaining('test-token'),
    });
  });

  it('exposes the provider retry delay without exposing the response body', async () => {
    vi.stubGlobal('fetch', async () => new Response('private response', {
      status: 429, headers: { 'Retry-After': '3600' },
    }));
    const fetcher = createDevinQuotaFetcher({ env: {}, staleAfterMs: 60_000 });
    const record = buildConnectedServiceCredentialRecord({
      now: 1, serviceId: 'devin', profileId: 'native', kind: 'token',
      token: { token: 'fixture', providerAccountId: null, providerEmail: null },
    });
    await expect(fetcher.fetch({ record, now: 1, signal: new AbortController().signal })).rejects.toMatchObject({
      quotaFetchErrorCode: 'provider_backoff', retryAfterMs: 3_600_000,
      message: expect.not.stringContaining('private response'),
    });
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
