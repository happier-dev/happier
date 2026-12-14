import { readFile } from 'node:fs/promises';
import { posix, win32 } from 'node:path';

import {
  ConnectedServiceQuotaSnapshotV1Schema,
  type ConnectedServiceQuotaSnapshotV1,
  type ConnectedServiceCredentialRecordV1,
} from '@happier-dev/protocol';
import { expandHomeDirPath, resolveHomeDirFromEnvironment } from '@/utils/path/expandHomeDirPath';
import { parseRetryAfterHeader } from '@/daemon/connectedServices/quotas/normalization';
import { buildNativeProviderAccountUsageSourceProfileId } from '@/daemon/connectedServices/accountUsage/nativeSourceIdentity';

import {
  ConnectedServiceQuotaFetchError,
  type ConnectedServiceQuotaFetcher,
  type ConnectedServiceQuotaFetcherHostParams,
} from '@/daemon/connectedServices/quotas/types';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_API_SERVER_URL = 'https://server.codeium.com';
const GET_USER_STATUS_PATH = '/exa.seat_management_pb.SeatManagementService/GetUserStatus';
// GetUserStatus returns 400 unless both version fields hold a numeric version. Any numeric version
// is accepted, so this is the CLI release the contract was checked against, not the installed one.
const DEVIN_CLIENT_VERSION = '3000.17.16';

function asRecord(value: unknown): Record<string, unknown> | null {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readPercent(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < 0 || value > 100) return null;
  return Math.max(0, Math.min(100, value));
}

function readUnixMs(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed * 1000) : null;
}

function parseTomlString(contents: string, key: string): string | null {
  const match = contents.match(new RegExp(`^\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=\\s*"([^"]+)"\\s*$`, 'm'));
  return match?.[1]?.trim() || null;
}

export function resolveDevinCredentialsPath(env: NodeJS.ProcessEnv, platform = process.platform): string {
  const explicit = expandHomeDirPath(env.HAPPIER_DEVIN_CREDENTIALS_PATH?.trim() ?? '', env, platform);
  if (explicit) return explicit;
  const home = resolveHomeDirFromEnvironment(env, platform);
  const { join } = platform === 'win32' ? win32 : posix;
  const dataRoot = platform === 'win32'
    ? expandHomeDirPath(env.APPDATA?.trim() ?? '', env, platform) || join(home, 'AppData', 'Roaming')
    : expandHomeDirPath(env.XDG_DATA_HOME?.trim() ?? '', env, platform) || join(home, '.local', 'share');
  return join(dataRoot, 'devin', 'credentials.toml');
}

function resolveDevinApiEndpoint(value: string): URL {
  try {
    const endpoint = new URL(value);
    if (endpoint.protocol === 'https:' && !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash) {
      return new URL(GET_USER_STATUS_PATH, endpoint);
    }
  } catch {
    // Invalid local configuration never reaches the transport.
  }
  throw new ConnectedServiceQuotaFetchError('Devin requires a valid HTTPS API endpoint', { quotaFetchErrorCode: 'malformed' });
}

async function readDevinLocalCredentials(env: NodeJS.ProcessEnv): Promise<Readonly<{
  token: string;
  apiServerUrl: string;
}> | null> {
  let contents: string;
  try {
    contents = await readFile(resolveDevinCredentialsPath(env), 'utf8');
  } catch (error) {
    if (asRecord(error)?.code === 'ENOENT') return null;
    throw new ConnectedServiceQuotaFetchError('Devin CLI credentials could not be read', { quotaFetchErrorCode: 'missing_auth' });
  }
  const token = parseTomlString(contents, 'windsurf_api_key');
  if (!token) {
    throw new ConnectedServiceQuotaFetchError('Devin CLI credentials are missing a token', { quotaFetchErrorCode: 'missing_auth' });
  }
  return { token, apiServerUrl: parseTomlString(contents, 'api_server_url') ?? DEFAULT_API_SERVER_URL };
}

/** Devin omits zero-valued fields, so a quota that has a reset time but no percent is used up. */
function readRemainingPercent(value: unknown, resetsAt: number | null): number | null {
  return value === undefined && resetsAt !== null ? 0 : readPercent(value);
}

function buildPercentQuotaMeter(params: Readonly<{
  meterId: 'daily' | 'weekly';
  label: 'Daily' | 'Weekly';
  remainingPct: number;
  resetsAt: number | null;
}>) {
  const remainingPct = Math.max(0, Math.min(100, params.remainingPct));
  const usedPct = 100 - remainingPct;
  return {
    meterId: params.meterId,
    label: params.label,
    used: usedPct,
    limit: 100,
    remaining: remainingPct,
    remainingPct,
    usedPct,
    resetAtMs: params.resetsAt,
    resetSource: 'provider' as const,
    providerLimitId: `devin_${params.meterId}_quota`,
    windowDurationMs: (params.meterId === 'weekly' ? 7 : 1) * DAY_MS,
    isExhausted: remainingPct <= 0,
    unit: 'unknown' as const,
    utilizationPct: usedPct,
    resetsAt: params.resetsAt,
    status: 'ok' as const,
    source: 'provider_api' as const,
    details: {
      providerLimitId: `devin_${params.meterId}_quota`,
      limitCategory: 'usage_limit' as const,
      remainingPct,
    },
  };
}

export function mapDevinUserStatusToQuotaSnapshot(params: Readonly<{
  raw: unknown;
  now: number;
  staleAfterMs: number;
}>): ConnectedServiceQuotaSnapshotV1 | null {
  const root = asRecord(params.raw);
  const userStatus = asRecord(root?.userStatus) ?? root;
  const planStatus = asRecord(userStatus?.planStatus) ?? asRecord(root?.planStatus);
  const planInfo = asRecord(planStatus?.planInfo);
  const userId = readString(userStatus?.userId);
  if (!userStatus || !planStatus || !userId) return null;

  const hideDailyQuota = planInfo?.hideDailyQuota === true;
  const dailyResetAtMs = readUnixMs(planStatus.dailyQuotaResetAtUnix);
  const weeklyResetAtMs = readUnixMs(planStatus.weeklyQuotaResetAtUnix);
  const dailyPct = readRemainingPercent(planStatus.dailyQuotaRemainingPercent, dailyResetAtMs);
  const weeklyPct = hideDailyQuota && planStatus.dailyQuotaRemainingPercent !== undefined
    ? readPercent(planStatus.weeklyQuotaRemainingPercent)
    : readRemainingPercent(planStatus.weeklyQuotaRemainingPercent, weeklyResetAtMs);
  const meters = [];

  if (!hideDailyQuota && dailyPct !== null) {
    meters.push(buildPercentQuotaMeter({ meterId: 'daily', label: 'Daily', remainingPct: dailyPct, resetsAt: dailyResetAtMs }));
  }
  if (weeklyPct !== null) {
    meters.push(buildPercentQuotaMeter({ meterId: 'weekly', label: 'Weekly', remainingPct: weeklyPct, resetsAt: weeklyResetAtMs }));
  } else if (hideDailyQuota && dailyPct !== null) {
    // Devin Max reports one visible quota in the daily field even though the user-facing line is weekly.
    meters.push(buildPercentQuotaMeter({ meterId: 'weekly', label: 'Weekly', remainingPct: dailyPct, resetsAt: weeklyResetAtMs ?? dailyResetAtMs }));
  }

  const email = readString(userStatus.email);
  const name = readString(userStatus.name);
  const teamId = readString(userStatus.teamId);
  const planName = readString(planInfo?.planName);
  return ConnectedServiceQuotaSnapshotV1Schema.parse({
    v: 1,
    serviceId: 'devin',
    profileId: buildNativeProviderAccountUsageSourceProfileId({ kind: 'providerSubject', providerId: 'devin', material: userId }),
    fetchedAt: params.now,
    fetchedAtMs: params.now,
    staleAfterMs: params.staleAfterMs,
    staleAtMs: params.now + params.staleAfterMs,
    planLabel: planName,
    accountLabel: email ?? name,
    providerId: 'devin',
    activeAccountId: userId,
    ...(teamId ? { providerOrganizationId: teamId } : {}),
    source: 'provider_api',
    confidence: 'exact',
    meters,
  });
}

function readCredentialApiServerUrl(record: ConnectedServiceCredentialRecordV1): string {
  const raw = asRecord(record.token?.raw);
  return readString(raw?.apiServerUrl)?.replace(/\/+$/, '') ?? DEFAULT_API_SERVER_URL;
}

export function createDevinQuotaFetcher(host: ConnectedServiceQuotaFetcherHostParams): ConnectedServiceQuotaFetcher {
  return {
    serviceId: 'devin',
    sessionUsesNativeCredential: (sessionEnvironment) => {
      const env = { ...host.env, ...sessionEnvironment };
      return !env.WINDSURF_API_KEY?.trim()
        && resolveDevinCredentialsPath(env) === resolveDevinCredentialsPath(host.env);
    },
    readNativeCredentialForUsage: async (now) => {
      const credentials = await readDevinLocalCredentials(host.env);
      if (!credentials) return null;
      return {
        v: 1,
        serviceId: 'devin',
        profileId: 'native',
        kind: 'token',
        createdAt: now,
        updatedAt: now,
        expiresAt: null,
        oauth: null,
        token: {
          token: credentials.token,
          providerAccountId: null,
          providerEmail: null,
          raw: { apiServerUrl: credentials.apiServerUrl },
        },
      };
    },
    fetch: async ({ record, now, signal }) => {
      if (record.kind !== 'token' || !record.token?.token) {
        throw new ConnectedServiceQuotaFetchError('Devin credential is not a token credential', {
          quotaFetchErrorCode: 'missing_auth', reconnectRequired: true,
        });
      }
      const endpoint = resolveDevinApiEndpoint(readCredentialApiServerUrl(record));
      let response: Response;
      try {
        response = await fetch(endpoint.href, {
          redirect: 'error',
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'Connect-Protocol-Version': '1',
          },
          body: JSON.stringify({
            metadata: {
              apiKey: record.token.token,
              ideName: 'devin-cli',
              ideType: 'chisel',
              ideVersion: DEVIN_CLIENT_VERSION,
              extensionName: 'chisel',
              extensionVersion: DEVIN_CLIENT_VERSION,
              locale: 'en-US',
            },
          }),
          signal,
        });
      } catch {
        throw new ConnectedServiceQuotaFetchError('Devin user status request could not be completed', {
          quotaFetchErrorCode: 'network',
        });
      }
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          throw new ConnectedServiceQuotaFetchError(`Devin user status failed (${response.status})`, {
            status: response.status, quotaFetchErrorCode: 'auth_failure', reconnectRequired: true,
          });
        }
        throw new ConnectedServiceQuotaFetchError(`Devin user status failed (${response.status})`, {
          status: response.status, quotaFetchErrorCode: 'provider_backoff',
          retryAfterMs: parseRetryAfterHeader(response.headers.get('retry-after'), { nowMs: Date.now() }).retryAfterMs,
        });
      }
      let snapshot: ConnectedServiceQuotaSnapshotV1 | null;
      try {
        snapshot = mapDevinUserStatusToQuotaSnapshot({ raw: await response.json(), now, staleAfterMs: host.staleAfterMs });
      } catch {
        snapshot = null;
      }
      if (!snapshot) {
        throw new ConnectedServiceQuotaFetchError('Devin user status response is malformed', {
          status: response.status, quotaFetchErrorCode: 'malformed',
        });
      }
      if (record.token.providerAccountId && snapshot.activeAccountId !== record.token.providerAccountId) return null;
      return snapshot;
    },
  };
}
