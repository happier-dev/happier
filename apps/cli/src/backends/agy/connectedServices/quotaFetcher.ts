import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommandCapture, type CommandCaptureResult } from '@happier-dev/cli-common/process';
import { listConnectedServiceQuotaModelFamilyIds } from '@happier-dev/agents';
import { ConnectedServiceQuotaSnapshotV1Schema, type ConnectedServiceQuotaMeterV1 } from '@happier-dev/protocol';
import { ConnectedServiceQuotaFetchError, type ConnectedServiceQuotaFetcher, type ConnectedServiceQuotaFetcherDescriptor } from '@/daemon/connectedServices/quotas/types';
import { readConnectedServiceQuotaStaleAfterMs } from '@/daemon/connectedServices/quotas/configuration';
import { resolveProviderCliLaunchSpec } from '@/runtime/managedTools/requireProviderCliLaunchSpec';
import { buildAgyAccountProbeEnv } from '../acp/agyAcpLaunch';
import { isAgyCliAtLeast } from '../cliReleases';
import { writeAgyNativeTokenFile } from '../cloud/nativeCredentials';

export type AgyUsageCommandRunner = (input: Readonly<{
  command: string;
  args: readonly string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
  signal: AbortSignal;
}>) => Promise<CommandCaptureResult>;

type AgyLaunch = Readonly<{ command: string; args: readonly string[] }>;

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function text(value: unknown): string | null { return typeof value === 'string' && value.trim() ? value.trim() : null; }
function fraction(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}
/** `reason` names the failed check so the refresh log shows why (fixed codes only, never values). */
function fail(reason: string, code: 'malformed' | 'provider_backoff' = 'malformed'): never {
  throw new ConnectedServiceQuotaFetchError(`antigravity_${reason}`, { quotaFetchErrorCode: code });
}

/** The declared model family a bucket id names (`gemini-weekly` -> `gemini`); unknown ids stay account-wide. */
function bucketModelFamily(bucketId: string): string | null {
  return listConnectedServiceQuotaModelFamilyIds('antigravity').find(family => bucketId.startsWith(`${family}-`)) ?? null;
}

/** One `agy usage` bucket. agy reports an unset reset as the Unix epoch, which is not a reset time. */
function meter(value: unknown, groupName: string | null): ConnectedServiceQuotaMeterV1 {
  const bucket = object(value);
  const bucketId = text(bucket?.id);
  if (!bucket || !bucketId) return fail('usage_malformed:bucket_without_id');
  const remaining = fraction(bucket.remaining_fraction);
  if (remaining !== null && remaining > 1) return fail('usage_malformed:remaining_fraction_above_one');
  const reset = text(bucket.reset_time) ? Date.parse(text(bucket.reset_time)!) : Number.NaN;
  const resetsAt = Number.isFinite(reset) && reset > 0 ? reset : null;
  const window = text(bucket.window);
  const disabled = bucket.disabled === true;
  const windowDurationMs = window === 'weekly' ? 604_800_000 : window === '5h' ? 18_000_000 : null;
  const modelFamily = bucketModelFamily(bucketId);
  return {
    meterId: bucketId,
    providerLimitId: bucketId,
    limitScope: 'account',
    // Models in one group share its windows; the group is named by the bucket id, not the display name.
    ...(modelFamily ? { modelFamilies: [modelFamily] } : {}),
    scope: window === 'weekly' ? 'weekly' : window === '5h' ? 'five_hour' : 'unknown',
    ...(windowDurationMs ? { windowDurationMs } : {}),
    source: 'provider_api',
    confidence: remaining === null ? 'unknown' : 'exact',
    label: [groupName, text(bucket.name) ?? bucketId].filter(Boolean).join(' · '),
    used: null,
    limit: null,
    remaining: null,
    remainingPct: remaining === null ? null : remaining * 100,
    utilizationPct: remaining === null ? null : (1 - remaining) * 100,
    isExhausted: !disabled && remaining === 0,
    unit: 'unknown',
    resetsAt,
    resetAtMs: resetsAt,
    status: disabled || remaining === null ? 'unavailable' : 'ok',
    details: {
      ...(disabled ? { code: 'provider_disabled' } : {}),
      ...(window ? { rawScope: window } : {}),
      ...(text(bucket.description) ? { note: text(bucket.description) } : {}),
    },
  };
}

function parseUsage(result: CommandCaptureResult): ConnectedServiceQuotaMeterV1[] {
  if (result.kind === 'aborted') throw result.error;
  if (result.kind !== 'exited') return fail(`usage_unavailable:${result.kind}`, 'provider_backoff');
  if (result.status !== 0 && /please sign in/i.test(result.stderr)) {
    // agy refused the account's token; the quota boundary's auth-failure path probes a refresh.
    throw new ConnectedServiceQuotaFetchError('antigravity_usage_signed_out', { quotaFetchErrorCode: 'auth_failure' });
  }
  let output: Record<string, unknown> | null;
  try { output = object(JSON.parse(result.stdout)); } catch { return fail('usage_malformed:not_json'); }
  if (result.status !== 0 || output?.status !== 'SUCCESS') return fail('usage_unavailable:command_failed', 'provider_backoff');
  const groups = object(object(output.command)?.data)?.groups;
  if (!Array.isArray(groups)) return fail('usage_malformed:without_groups');
  return groups.flatMap(value => {
    const group = object(value);
    if (!group || (group.buckets !== undefined && !Array.isArray(group.buckets))) return fail('usage_malformed:group_shape');
    return Array.isArray(group.buckets) ? group.buckets.map(bucket => meter(bucket, text(group.name))) : [];
  });
}

/**
 * Antigravity quota comes from the installed agy itself: `agy usage --json` (no model turn) runs as
 * the account with a throwaway home holding only its token, with file-only token storage so the
 * machine login is never read. Happier makes no request to Google for it; agy onboards a never-used
 * account on its own first run. Releases before `agy usage` get an actionable "update agy" outcome.
 */
export function createAgyQuotaFetcher(deps: Readonly<{
  runCommand?: AgyUsageCommandRunner;
  resolveLaunch?: () => AgyLaunch | null;
  staleAfterMs?: number;
}> = {}): ConnectedServiceQuotaFetcher {
  const runCommand: AgyUsageCommandRunner = deps.runCommand ?? (async (input) => await runCommandCapture({
    cmd: input.command, args: input.args, env: input.env, cwd: input.cwd, signal: input.signal }));
  const resolveLaunch = deps.resolveLaunch ?? (() => resolveProviderCliLaunchSpec('agy', { processEnv: process.env }));
  let admittedCommand: string | null = null;
  return { serviceId: 'antigravity', async fetch({ record, now, signal }) {
    // The quota boundary hands fetchers an access-token-only view (refresh tokens are stripped);
    // agy reads usage with the daemon-refreshed access token and an empty refresh token.
    if (record.serviceId !== 'antigravity' || record.kind !== 'oauth' || !record.oauth.accessToken) {
      throw new ConnectedServiceQuotaFetchError('missing_antigravity_oauth_record', { quotaFetchErrorCode: 'missing_auth' });
    }
    const launch = resolveLaunch();
    if (!launch) return fail('cli_unavailable', 'provider_backoff');
    const home = await mkdtemp(join(tmpdir(), 'happier-agy-usage-'));
    try {
      const env = buildAgyAccountProbeEnv(process.env, home);
      if (admittedCommand !== launch.command) {
        const version = await runCommand({ command: launch.command, args: [...launch.args, '--version'], env, cwd: home, signal });
        if (version.kind === 'aborted') throw version.error;
        // `usageCommand` also implies file token storage, so the read can never reach the machine login.
        if (!isAgyCliAtLeast(version.kind === 'exited' ? version.stdout : null, 'usageCommand')) {
          throw new ConnectedServiceQuotaFetchError('antigravity_cli_update_required', {
            quotaFetchErrorCode: 'provider_backoff', providerCode: 'agent_cli_update_required' });
        }
        admittedCommand = launch.command;
      }
      await writeAgyNativeTokenFile(join(home, '.gemini'), {
        accessToken: record.oauth.accessToken, refreshToken: record.oauth.refreshToken ?? '',
        expiresAt: record.expiresAt ?? null, email: record.oauth.providerEmail,
      });
      const meters = parseUsage(await runCommand({ command: launch.command,
        args: [...launch.args, 'usage', '--json'], env, cwd: home, signal }));
      return ConnectedServiceQuotaSnapshotV1Schema.parse({ v: 1, serviceId: 'antigravity', profileId: record.profileId,
        fetchedAt: now, staleAfterMs: deps.staleAfterMs ?? readConnectedServiceQuotaStaleAfterMs(process.env),
        planLabel: null, accountLabel: record.oauth.providerEmail ?? record.oauth.providerAccountId, meters });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  } };
}
export const agyQuotaFetcherDescriptor: ConnectedServiceQuotaFetcherDescriptor = { loadQuota: ({ staleAfterMs }) => createAgyQuotaFetcher({ staleAfterMs }) };
