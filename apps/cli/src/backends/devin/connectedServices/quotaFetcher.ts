import { homedir, platform } from 'node:os';
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';

import {
  buildConnectedServiceCredentialRecord,
  ConnectedServiceQuotaSnapshotV1Schema,
  type ConnectedServiceQuotaSnapshotV1,
  type ConnectedServiceCredentialRecordV1,
} from '@happier-dev/protocol';
import { buildNativeProviderAccountUsageSourceProfileId } from '@/daemon/connectedServices/accountUsage/nativeSourceIdentity';

import {
  ConnectedServiceQuotaFetchError,
  type ConnectedServiceQuotaFetcher,
  type ConnectedServiceQuotaFetcherHostParams,
} from '@/daemon/connectedServices/quotas/types';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_API_SERVER_URL = 'https://server.codeium.com';
const GET_USER_STATUS_PATH = '/exa.seat_management_pb.SeatManagementService/GetUserStatus';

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

export function resolveDevinCredentialsPath(env: NodeJS.ProcessEnv): string {
  const explicit = readString(env.HAPPIER_DEVIN_CREDENTIALS_PATH);
  if (explicit) return explicit;
  if (platform() === 'win32') {
    return join(readString(env.APPDATA) ?? join(homedir(), 'AppData', 'Roaming'), 'devin', 'credentials.toml');
  }
  return join(readString(env.XDG_DATA_HOME) ?? join(homedir(), '.local', 'share'), 'devin', 'credentials.toml');
}


function compareDevinCliVersions(left: string, right: string): number {
  const leftParts = left.split('.').map((part) => Number(part));
  const rightParts = right.split('.').map((part) => Number(part));
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function resolveInstalledDevinCliVersion(env: NodeJS.ProcessEnv): string {
  try {
    const versionsDir = join(dirname(resolveDevinCredentialsPath(env)), 'cli', '_versions');
    const versions = readdirSync(versionsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^\d+(?:\.\d+)*$/.test(entry.name))
      .map((entry) => entry.name)
      .sort(compareDevinCliVersions);
    if (versions.length > 0) return versions[versions.length - 1]!;
  } catch {
    // Fall through to the executable path.
  }
  const executable = platform() === 'win32' ? 'devin.exe' : 'devin';
  for (const entry of (env.PATH ?? '').split(delimiter)) {
    if (!entry.trim()) continue;
    try {
      const candidate = join(entry, executable);
      if (!existsSync(candidate)) continue;
      const resolved = realpathSync(candidate);
      const match = resolved.match(/[\\/]_versions[\\/]([^\\/]+)[\\/]bin[\\/]devin(?:\.exe)?$/);
      if (match?.[1]) return match[1];
    } catch {
      // Try the next PATH entry.
    }
  }
  return '3000.15.14';
}

export async function readDevinLocalCredentials(env: NodeJS.ProcessEnv): Promise<Readonly<{
  token: string;
  apiServerUrl: string;
}> | null> {
  try {
    const contents = await readFile(resolveDevinCredentialsPath(env), 'utf8');
    const token = parseTomlString(contents, 'windsurf_api_key');
    if (!token) return null;
    const apiServerUrl = (parseTomlString(contents, 'api_server_url') ?? DEFAULT_API_SERVER_URL).replace(/\/+$/, '');
    return { token, apiServerUrl };
  } catch {
    return null;
  }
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
  const dailyPct = readPercent(planStatus.dailyQuotaRemainingPercent);
  const weeklyPct = readPercent(planStatus.weeklyQuotaRemainingPercent);
  const dailyResetAtMs = readUnixMs(planStatus.dailyQuotaResetAtUnix);
  const weeklyResetAtMs = readUnixMs(planStatus.weeklyQuotaResetAtUnix);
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

async function readDevinCredentialForSubject(params: Readonly<{
  env: NodeJS.ProcessEnv;
  now: number;
  accountSubjectId: string;
  providerEmail?: string | null;
}>): Promise<ConnectedServiceCredentialRecordV1 | null> {
  const credentials = await readDevinLocalCredentials(params.env);
  if (!credentials) return null;
  const record = buildConnectedServiceCredentialRecord({
    now: params.now,
    serviceId: 'devin',
    profileId: buildNativeProviderAccountUsageSourceProfileId({ kind: 'providerSubject', providerId: 'devin', material: params.accountSubjectId }),
    kind: 'token',
    token: {
      token: credentials.token,
      providerAccountId: params.accountSubjectId,
      providerEmail: params.providerEmail ?? null,
    },
  });
  // The token payload has a raw extension slot; keep the non-secret endpoint there so deployments
  // using a non-default Devin server are queried at the same server their CLI uses.
  return {
    ...record,
    token: { ...record.token!, raw: { apiServerUrl: credentials.apiServerUrl } },
  } as ConnectedServiceCredentialRecordV1;
}

export function createDevinQuotaFetcher(host: ConnectedServiceQuotaFetcherHostParams): ConnectedServiceQuotaFetcher {
  const staleAfterMs = host.staleAfterMs ?? 5 * 60_000;
  return {
    serviceId: 'devin',
    nativeUsageProviderId: 'devin',
    readNativeCredentialForUsage: async ({ snapshot, now }) => {
      if (snapshot.providerId !== 'devin') return null;
      const subjectId = snapshot.recordKey.accountSubjectId.trim();
      if (!subjectId) return null;
      const record = await readDevinCredentialForSubject({
        env: host.env,
        now,
        accountSubjectId: subjectId,
        providerEmail: snapshot.accountLabel,
      });
      return record ? { providerId: 'devin', record } : null;
    },
    fetch: async ({ record, now, signal }) => {
      if (record.kind !== 'token' || !record.token?.token) {
        throw new ConnectedServiceQuotaFetchError('Devin credential is not a token credential', {
          quotaFetchErrorCode: 'missing_auth', reconnectRequired: true,
        });
      }
      const apiServerUrl = readCredentialApiServerUrl(record);
      const cliVersion = resolveInstalledDevinCliVersion(host.env);
      let response: Response;
      try {
        response = await fetch(`${apiServerUrl}${GET_USER_STATUS_PATH}`, {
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
              ideVersion: cliVersion,
              extensionName: 'chisel',
              extensionVersion: cliVersion,
              locale: 'en-US',
            },
          }),
          signal,
        });
      } catch (error) {
        throw new ConnectedServiceQuotaFetchError(error instanceof Error ? error.message : String(error), {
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
        });
      }
      let raw: unknown;
      try {
        raw = await response.json();
      } catch (error) {
        throw new ConnectedServiceQuotaFetchError(error instanceof Error ? error.message : String(error), {
          status: response.status, quotaFetchErrorCode: 'malformed',
        });
      }
      const snapshot = mapDevinUserStatusToQuotaSnapshot({ raw, now, staleAfterMs });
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
