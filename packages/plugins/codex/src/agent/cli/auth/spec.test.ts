import { describe, expect, it } from 'vitest';

import {
  CODEX_CLI_AUTH_STATUS_ARGS,
  DEFAULT_CODEX_CLI_AUTH_PROBE_TIMEOUT_MS,
  detectCodexCliAuthStatus,
  resolveCodexCliAuthStatus,
} from './spec';

describe('Codex CLI auth spec policy', () => {
  it('declares one bounded, noninteractive Codex login-status command', () => {
    expect(CODEX_CLI_AUTH_STATUS_ARGS).toEqual(['login', 'status']);
    expect(DEFAULT_CODEX_CLI_AUTH_PROBE_TIMEOUT_MS).toBe(6_000);
  });

  it('interprets only the host-provided bounded command result', () => {
    expect(
      resolveCodexCliAuthStatus({
        commandStatus: { ok: true, exitCode: 0 },
      }),
    ).toEqual({
      state: 'logged_in',
      method: 'oauth_cli',
      source: 'command',
    });
    expect(
      resolveCodexCliAuthStatus({
        commandStatus: { ok: false, exitCode: 1 },
      }),
    ).toEqual({
      state: 'logged_out',
      reason: 'missing_credentials',
    });
    expect(
      resolveCodexCliAuthStatus({
        commandStatus: { ok: false, exitCode: null },
      }),
    ).toEqual({
      state: 'unknown',
      reason: 'probe_failed',
      source: 'command',
    });
  });

  it('only qualifies the selected Cloud source, using native ChatGPT login and both exec options', async () => {
    const calls: string[][] = [];
    const runDeclaredSystemToolCommand = async ({ args }: { args: readonly string[] }) => {
      calls.push([...args]);
      return args[0] === 'exec'
        ? { ok: true, exitCode: 0, stdout: '      --cloud\n      --env <ENV>\n', stderr: '' }
        : { ok: true, exitCode: 0, stdout: '', stderr: 'Logged in using ChatGPT\n' };
    };
    await expect(detectCodexCliAuthStatus({ runDeclaredSystemToolCommand })).resolves.toMatchObject({ state: 'logged_in' });
    expect(calls).toEqual([['login', 'status']]);
    await expect(detectCodexCliAuthStatus({ sessionSource: 'cloud', runDeclaredSystemToolCommand })).resolves.toMatchObject({
      state: 'logged_in', method: 'oauth_cli', cloudSupport: 'supported',
    });
    expect(calls.slice(1).sort()).toEqual([['exec', '--help'], ['login', 'status']]);
  });

  it.each(['      --env <ENV>', '      --cloud', '      --cloud-other\n      --env-else <ENV>'])(
    'reports an update when Cloud help lacks either exact option (%s)', async (help) => {
      await expect(detectCodexCliAuthStatus({
        sessionSource: 'cloud',
        runDeclaredSystemToolCommand: async ({ args }) => ({
          ok: true, exitCode: 0, stdout: args[0] === 'exec' ? help : '', stderr: 'Logged in using ChatGPT',
        }),
      })).resolves.toMatchObject({ state: 'logged_in', cloudSupport: 'agent_cli_update_required' });
    },
  );

  it('does not qualify API-key login or guess support when help fails', async () => {
    const result = await detectCodexCliAuthStatus({
      sessionSource: 'cloud',
      runDeclaredSystemToolCommand: async ({ args }) => args[0] === 'exec'
        ? { ok: false, exitCode: null, stdout: '', stderr: '' }
        : { ok: true, exitCode: 0, stdout: '', stderr: 'API key configured - [redacted]' },
    });
    expect(result).toMatchObject({ state: 'logged_out', reason: 'missing_credentials' });
    expect(result).not.toHaveProperty('cloudSupport');
  });
});
