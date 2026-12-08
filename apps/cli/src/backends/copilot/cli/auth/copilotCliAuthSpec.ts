import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { getAgentAuthProbeConfig } from '@happier-dev/agents';
import { parse as parseJsonc, type ParseError } from 'jsonc-parser';

import { readGithubCliHostname, resolveGithubCliForChild } from '@/capabilities/deps/gh';
import { createCatalogCliAuthSpec } from '@/capabilities/cliAuth/createCatalogCliAuthSpec';
import { resolveCommonApiKeyStatus, runCliCommandBestEffort } from '@/capabilities/cliAuth/shared';
import { expandHomeDirPath } from '@/utils/path/expandHomeDirPath';
import type { CliAuthSpec } from '@/backends/types';

const DEFAULT_COPILOT_CLI_AUTH_PROBE_TIMEOUT_MS = 1_500;

function resolveCopilotCliAuthProbeTimeoutMs(): number {
  const raw = process.env.HAPPIER_COPILOT_CLI_AUTH_PROBE_TIMEOUT_MS;
  const normalized = typeof raw === 'string' ? raw.replaceAll('_', '').trim() : '';
  const parsed = normalized ? Number(normalized) : Number.NaN;
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }
  return DEFAULT_COPILOT_CLI_AUTH_PROBE_TIMEOUT_MS;
}

async function readGhAuthTokenStatus(): Promise<Readonly<{
  ok: boolean;
  exitCode: number | null;
}>> {
  const githubCli = resolveGithubCliForChild(process.env);
  if (!githubCli.binPath) return { ok: false, exitCode: null };

  const host = process.env.COPILOT_GH_HOST?.trim() || process.env.GH_HOST?.trim() || 'github.com';
  const hostname = readGithubCliHostname(host.includes('://') ? host : `https://${host}`);
  if (!hostname) return { ok: false, exitCode: null };
  const result = await runCliCommandBestEffort({
    resolvedPath: githubCli.binPath,
    args: ['auth', 'token', '--hostname', hostname],
    env: { ...process.env, ...githubCli.env },
    timeoutMs: resolveCopilotCliAuthProbeTimeoutMs(),
  });
  return {
    ok: result.ok && result.stdout.trim().length > 0,
    exitCode: result.exitCode,
  };
}

type CopilotLoginRecord =
  | Readonly<{ kind: 'unavailable' }>
  | Readonly<{ kind: 'read'; logins: ReadonlyArray<string>; lastLogin: string | null }>;

function readLoginName(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const login = (value as { login?: unknown }).login;
  return typeof login === 'string' && login.trim().length > 0 ? login.trim() : null;
}

// `copilot login` stores the token in the OS credential store (or a plain-text
// fallback) and records the signed-in accounts as `loggedInUsers` in the
// catalog's config path (`~/.copilot/config.json`), whose directory
// COPILOT_HOME replaces. The file is JSON with comment lines. Copilot has no
// status command, so this record is its only local sign-in signal. Shape
// observed with GitHub Copilot CLI 1.0.121.
function resolveCopilotConfigPath(): string | null {
  const catalogPath = getAgentAuthProbeConfig('copilot').credentialPaths?.[0];
  if (!catalogPath) return null;
  const copilotHome = expandHomeDirPath(process.env.COPILOT_HOME?.trim() ?? '', process.env);
  return copilotHome
    ? join(copilotHome, basename(catalogPath))
    : expandHomeDirPath(catalogPath, process.env);
}

async function readCopilotLoginRecord(): Promise<CopilotLoginRecord> {
  const configPath = resolveCopilotConfigPath();
  if (!configPath) return { kind: 'unavailable' };
  let text: string;
  try {
    text = await readFile(configPath, 'utf8');
  } catch {
    return { kind: 'unavailable' };
  }
  const errors: ParseError[] = [];
  const parsed: unknown = parseJsonc(text, errors);
  if (errors.length > 0 || !parsed || typeof parsed !== 'object') return { kind: 'unavailable' };

  const { loggedInUsers, lastLoggedInUser } = parsed as { loggedInUsers?: unknown; lastLoggedInUser?: unknown };
  if (!Array.isArray(loggedInUsers)) return { kind: 'unavailable' };
  const logins = loggedInUsers.map(readLoginName).filter((login): login is string => login !== null);
  if (loggedInUsers.length > 0 && logins.length === 0) return { kind: 'unavailable' };
  return { kind: 'read', logins, lastLogin: readLoginName(lastLoggedInUser) };
}

export const copilotCliAuthSpec: CliAuthSpec = createCatalogCliAuthSpec('copilot', {
  detectAuthStatus: async () => {
    const envStatus = resolveCommonApiKeyStatus(getAgentAuthProbeConfig('copilot').envVars ?? []);
    if (envStatus.state === 'logged_in') {
      return envStatus;
    }

    const loginRecord = await readCopilotLoginRecord();
    if (loginRecord.kind === 'read' && loginRecord.logins.length > 0) {
      const lastLogin = loginRecord.lastLogin;
      return {
        state: 'logged_in',
        method: 'oauth_cli',
        source: 'file',
        accountLabel: lastLogin && loginRecord.logins.includes(lastLogin) ? lastLogin : loginRecord.logins[0],
      };
    }

    const ghAuth = await readGhAuthTokenStatus();
    if (ghAuth.ok) {
      return {
        state: 'logged_in',
        method: 'oauth_cli',
        source: 'command',
      };
    }
    if (typeof ghAuth.exitCode === 'number') {
      return {
        state: 'logged_out',
        reason: 'missing_credentials',
        source: 'command',
      };
    }
    if (loginRecord.kind === 'read') {
      return {
        state: 'logged_out',
        reason: 'missing_credentials',
        source: 'file',
      };
    }

    return {
      state: 'unknown',
      reason: 'probe_failed',
      source: 'command',
    };
  },
});
