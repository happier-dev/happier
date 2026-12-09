import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { QuotaFetchError, type ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';

import { createAntigravityQuotaReader } from './quota.js';

type Context = Parameters<NonNullable<ConnectedAccountRuntime['quota']>>[0];
type RunRequest = Parameters<Context['services']['exec']['run']>[0];
type Run = Readonly<{ args: readonly string[]; env: Readonly<Record<string, string>>; cwd: string; tokenFile: string | null }>;

const USAGE = {
  status: 'SUCCESS',
  command: { name: 'usage', data: { groups: [
    { name: 'Gemini', buckets: [
      { id: 'gemini-weekly', name: 'Weekly', window: 'weekly', remaining_fraction: 0.4, reset_time: '2026-12-01T00:00:00Z' },
      { id: 'gemini-5h', name: '5 hours', window: '5h', remaining_fraction: 0, reset_time: '1970-01-01T00:00:00Z' },
    ] },
    { name: 'Other', description: 'Other models', buckets: [{ id: 'other', name: 'Other', window: 'weekly', remaining_fraction: 1, disabled: true }] },
  ] } },
};

function processResult(stdout: string, exitCode = 0, stderr = '') {
  return { termination: { observed: { kind: 'exit' as const, exitCode }, requestedBy: { kind: 'none' as const } },
    stdout: new TextEncoder().encode(stdout), stderr: new TextEncoder().encode(stderr), stdoutTruncated: false, stderrTruncated: false };
}

// The installed agy process and the host credential store are the genuine boundaries.
function context(input: Readonly<{ version?: string; usage?: unknown; usageExitCode?: number; usageStderr?: string }> = {}) {
  const runs: Run[] = [];
  const requestedKeys: string[] = [];
  const values = new Map([['accessToken', 'selected-access'], ['refreshToken', 'selected-refresh'], ['expiresAtMs', '1900000000000']]);
  const account = { service: { pluginId: 'happier.agent.antigravity', localId: 'antigravity-account' }, accountId: 'selected-account' };
  const run = async (request: RunRequest) => {
    const env = request.env ?? {};
    const tokenPath = join(env.HOME ?? '', '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
    const tokenFile = await readFile(tokenPath, 'utf8').catch(() => null);
    runs.push({ args: request.args ?? [], env, cwd: String(request.cwd), tokenFile });
    expect(request.executable).toEqual({ kind: 'systemTool', id: 'antigravity-cli' });
    if (request.args?.[0] === '--version') return processResult(`${input.version ?? '1.5.22'}\n`);
    if (request.args?.[0] !== 'usage') return processResult('', 2, `unexpected argument "${request.args?.[0]}"`);
    return processResult(input.usageStderr ? '' : JSON.stringify(input.usage ?? USAGE), input.usageExitCode ?? 0, input.usageStderr);
  };
  const value = { account, credentials: { async get(key: string) { requestedKeys.push(key); return values.get(key) ?? null; } }, signal: new AbortController().signal,
    configuration: { target: { kind: 'account', account, modeId: 'oauth-personal' }, revision: 'config-1', values: {}, async getSecret() { return null; } },
    services: {
      exec: { run },
      http: { async request() { throw new Error('Antigravity quota must not call Google directly'); } },
    },
  } as unknown as Context;
  return { context: value, runs, requestedKeys };
}

describe('Antigravity quota from the installed agy', () => {
  it('runs agy usage as the account in a throwaway profile and maps its buckets', async () => {
    const { context: ctx, runs, requestedKeys } = context();
    const quota = await createAntigravityQuotaReader()(ctx);
    // A usage read needs only the fresh access token; the refresh token never leaves custody.
    expect(requestedKeys).not.toContain('refreshToken');
    expect(runs.map(run => run.args)).toEqual([['--version'], ['usage', '--json']]);
    const usage = runs[1]!;
    // A background read never starts agy's self-updater (agy honors only "true").
    expect(usage.env).toEqual({ HOME: usage.cwd, USERPROFILE: usage.cwd, GEMINI_HOME: join(usage.cwd, '.gemini'),
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1', AGY_CLI_DISABLE_AUTO_UPDATE: 'true' });
    expect(runs[0]!.env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe('true');
    // Only this account's token is in the profile agy reads, and the profile is gone afterwards.
    expect(JSON.parse(usage.tokenFile ?? '{}')).toMatchObject({ token: { access_token: 'selected-access', refresh_token: '' } });
    await expect(stat(usage.cwd)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(quota.limits).toMatchObject([
      { id: 'gemini-weekly', label: 'Gemini · Weekly', scope: 'weekly', windowDurationMs: 604_800_000, remainingPct: 40,
        resetsAtMs: Date.parse('2026-12-01T00:00:00Z'), status: 'ok', isExhausted: false },
      // agy reports an unset reset as the Unix epoch: no reset time, not a reset in the past.
      { id: 'gemini-5h', scope: 'five_hour', windowDurationMs: 18_000_000, remainingPct: 0, resetsAtMs: null, isExhausted: true },
      { id: 'other', status: 'unavailable', isExhausted: false, details: { code: 'provider_disabled', note: 'Other models' } },
    ]);
    // A group's windows apply to its models only; the bucket id names the group. Unknown ids stay account-wide.
    expect(quota.limits.map(limit => limit.modelFamilies)).toEqual([['gemini'], ['gemini'], undefined]);
  });

  it('admits the agy version once per reader', async () => {
    const reader = createAntigravityQuotaReader();
    const first = context();
    await reader(first.context);
    const second = context();
    await reader(second.context);
    expect(second.runs.map(run => run.args[0])).toEqual(['usage']);
  });

  it.each(['1.5.15', '1.5.21', 'agy development build'])('asks for an agy update without running usage on %s', async (version) => {
    // Before 1.5.22 there is no `agy usage`; before 1.5.16 a read would also use the machine login.
    const { context: ctx, runs } = context({ version });
    const error = await createAntigravityQuotaReader()(ctx).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(QuotaFetchError);
    expect(error).toMatchObject({ quotaFetchErrorCode: 'provider_backoff', providerCode: 'agent_cli_update_required' });
    expect(runs.map(run => run.args[0])).toEqual(['--version']);
  });

  it('reports an account agy says is signed out as an auth failure', async () => {
    const { context: ctx } = context({ usageExitCode: 1, usageStderr: 'Error: please sign in to continue' });
    const error = await createAntigravityQuotaReader()(ctx).catch((caught: unknown) => caught);
    expect(QuotaFetchError.readCode(error)).toBe('auth_failure');
  });

  it.each([
    ['a failed command', { status: 'ERROR' }, 0, 'provider_backoff'],
    ['a nonzero exit', USAGE, 1, 'provider_backoff'],
    ['output without groups', { status: 'SUCCESS', command: { name: 'usage', data: {} } }, 0, 'malformed'],
    ['a bucket above one', { status: 'SUCCESS', command: { name: 'usage', data: { groups: [{ name: 'G', buckets: [{ id: 'b', remaining_fraction: 2 }] }] } } }, 0, 'malformed'],
  ] as const)('reports %s as a typed failure without inventing quota', async (_name, usage, usageExitCode, code) => {
    const { context: ctx } = context({ usage, usageExitCode });
    const error = await createAntigravityQuotaReader()(ctx).catch((caught: unknown) => caught);
    expect(QuotaFetchError.readCode(error)).toBe(code);
  });
});
