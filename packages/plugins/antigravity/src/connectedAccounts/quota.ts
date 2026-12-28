import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createHappierTempDir, removeHappierTempDirAsync, reportTempDirCleanupFailure } from '@happier-dev/plugin-sdk/fs';
import { QuotaFetchError, type ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';

import {
  ANTIGRAVITY_BACKGROUND_PROBE_ENV, ANTIGRAVITY_FILE_TOKEN_STORAGE_ENV, ANTIGRAVITY_NATIVE_TOKEN_FILE,
} from '../agent/install/cliRuntime.js';
import { isAntigravityCliAtLeast } from '../agent/install/cliReleases.js';
import { ANTIGRAVITY_CLI_SYSTEM_TOOL_ID } from '../agent/systemTool.js';
import { encodeAgyNativeCliCredential } from './nativeTokenFile.js';
import { readAntigravityBucketModelFamily } from './usageModelFamilies.js';

type QuotaReader = NonNullable<ConnectedAccountRuntime['quota']>;
type Context = Parameters<QuotaReader>[0];
type Limit = Awaited<ReturnType<QuotaReader>>['limits'][number];
type ProcessResult = Awaited<ReturnType<Context['services']['exec']['run']>>;

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function text(value: unknown): string | null { return typeof value === 'string' && value.trim() ? value.trim() : null; }
function fraction(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}
/** `reason` names the failed check so the refresh log shows why (fixed codes only, never values). */
function fail(reason: string, code: 'malformed' | 'provider_backoff' = 'malformed'): never {
  throw new QuotaFetchError(`antigravity_${reason}`, { quotaFetchErrorCode: code });
}

/** One `agy usage` bucket. agy reports an unset reset as the Unix epoch, which is not a reset time. */
function limit(value: unknown, groupName: string | null, groupDescription: string | null): Limit {
  const bucket = object(value);
  const id = text(bucket?.id);
  if (!bucket || !id) return fail('usage_malformed:bucket_without_id');
  const remaining = fraction(bucket.remaining_fraction);
  if (remaining !== null && remaining > 1) return fail('usage_malformed:remaining_fraction_above_one');
  const resetText = text(bucket.reset_time);
  const reset = resetText ? Date.parse(resetText) : Number.NaN;
  const window = text(bucket.window);
  const disabled = bucket.disabled === true;
  const windowDurationMs = window === 'weekly' ? 604_800_000 : window === '5h' ? 18_000_000 : null;
  const note = text(bucket.description) ?? groupDescription;
  const modelFamily = readAntigravityBucketModelFamily(id);
  return { id, providerLimitId: id, limitScope: 'account',
    // Models in one group share its windows; the bucket id names the group, not the display name.
    ...(modelFamily ? { modelFamilies: [modelFamily] } : {}),
    scope: window === 'weekly' ? 'weekly' : window === '5h' ? 'five_hour' : 'unknown',
    ...(windowDurationMs ? { windowDurationMs } : {}),
    confidence: remaining === null ? 'unknown' : 'exact',
    label: [groupName, text(bucket.name) ?? id].filter(Boolean).join(' · '),
    used: null, limit: null, remaining: null,
    remainingPct: remaining === null ? null : remaining * 100,
    utilizationPct: remaining === null ? null : (1 - remaining) * 100,
    isExhausted: !disabled && remaining === 0,
    unit: 'unknown',
    resetsAtMs: Number.isFinite(reset) && reset > 0 ? reset : null,
    status: disabled || remaining === null ? 'unavailable' : 'ok',
    details: { ...(disabled ? { code: 'provider_disabled' } : {}), ...(window ? { rawScope: window } : {}),
      ...(note ? { note } : {}) } };
}

function exitCode(result: ProcessResult): number | null {
  return result.termination.observed.kind === 'exit' ? result.termination.observed.exitCode : null;
}

/** `agy usage --json` (agy 1.5.22+, no model turn): `{status, command: {name, data: {groups}}}`. */
function parseUsage(result: ProcessResult): Limit[] {
  if (exitCode(result) !== 0 && /please sign in/iu.test(new TextDecoder().decode(result.stderr))) {
    // agy refused the account's token; the host's auth-failure path takes over.
    throw new QuotaFetchError('antigravity_usage_signed_out', { quotaFetchErrorCode: 'auth_failure' });
  }
  let output: Record<string, unknown> | null;
  try { output = object(JSON.parse(new TextDecoder().decode(result.stdout))); }
  catch { return exitCode(result) === 0 ? fail('usage_malformed:not_json') : fail('usage_unavailable:command_failed', 'provider_backoff'); }
  if (exitCode(result) !== 0 || output?.status !== 'SUCCESS') return fail('usage_unavailable:command_failed', 'provider_backoff');
  const groups = object(object(output.command)?.data)?.groups;
  if (!Array.isArray(groups)) return fail('usage_malformed:without_groups');
  return groups.flatMap(value => {
    const group = object(value);
    if (!group || (group.buckets !== undefined && !Array.isArray(group.buckets))) return fail('usage_malformed:group_shape');
    return Array.isArray(group.buckets) ? group.buckets.map(bucket => limit(bucket, text(group.name), text(group.description))) : [];
  });
}

/**
 * Antigravity quota comes from the installed agy itself, run as the account: `agy usage --json` in a
 * throwaway profile holding only the account's token, with file-only token storage so the machine
 * login is never read. Top-level agy reads its profile from the home directory (`<home>/.gemini`; it
 * takes no `--gemini-dir` and ignores GEMINI_HOME), so the throwaway directory is the process home.
 * Happier itself makes no request to Google here; agy onboards a never-used account on its own first
 * run. Releases before `agy usage` get an actionable `agent_cli_update_required` outcome.
 */
export function createAntigravityQuotaReader(): QuotaReader {
  // `usageCommand` also implies file token storage, so a read can never reach the machine keyring login.
  let versionAdmitted = false;
  return async (context, options) => {
    const signal = options?.signal ?? context.signal;
    const [rawAccessToken, rawExpiry, rawEmail] = await Promise.all([
      context.credentials.get('accessToken', { signal }),
      context.credentials.get('expiresAtMs', { signal }),
      context.credentials.get('providerEmail', { signal }),
    ]);
    const accessToken = text(rawAccessToken);
    // A usage read needs only the fresh access token; agy 1.5.18 accepts an empty refresh token,
    // so the refresh token never leaves credential custody for the throwaway profile.
    if (!accessToken) {
      throw new QuotaFetchError('missing_antigravity_oauth_credentials', { quotaFetchErrorCode: 'missing_auth' });
    }
    const expiry = Number(rawExpiry);
    const email = text(rawEmail);
    const home = await createHappierTempDir({ purpose: 'happier-agy-usage' });
    try {
      const geminiDir = join(home, '.gemini');
      const env = { HOME: home, USERPROFILE: home, GEMINI_HOME: geminiDir, [ANTIGRAVITY_FILE_TOKEN_STORAGE_ENV]: '1',
        ...ANTIGRAVITY_BACKGROUND_PROBE_ENV };
      const run = (args: readonly string[]) => context.services.exec.run({
        executable: { kind: 'systemTool', id: ANTIGRAVITY_CLI_SYSTEM_TOOL_ID }, args, env, cwd: home,
      }, { signal });
      if (!versionAdmitted) {
        const version = await run(['--version']);
        const reported = exitCode(version) === 0 ? new TextDecoder().decode(version.stdout).trim() : null;
        if (!isAntigravityCliAtLeast(reported, 'usageCommand')) {
          throw new QuotaFetchError('antigravity_cli_update_required', {
            quotaFetchErrorCode: 'provider_backoff', providerCode: 'agent_cli_update_required' });
        }
        versionAdmitted = true;
      }
      const tokenFile = join(geminiDir, ANTIGRAVITY_NATIVE_TOKEN_FILE);
      await mkdir(dirname(tokenFile), { recursive: true, mode: 0o700 });
      await writeFile(tokenFile, encodeAgyNativeCliCredential({ accessToken, refreshToken: '',
        expiresAt: Number.isFinite(expiry) && expiry > 0 ? expiry : null, email, nowMs: Date.now() }), { mode: 0o600 });
      const limits = parseUsage(await run(['usage', '--json']));
      return { observedAtMs: Date.now(), planLabel: null, limits };
    } finally {
      await removeHappierTempDirAsync(home).catch(reportTempDirCleanupFailure);
    }
  };
}

export const readAntigravityQuota: QuotaReader = createAntigravityQuotaReader();
