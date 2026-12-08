import { join } from 'node:path';

import { findConnectedServiceChildSelection } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { expandHomeDirPath, resolveHomeDirFromEnvironment } from '@/utils/path/expandHomeDirPath';
import { createAgyCliUpdateRequiredError, isAgyCliAtLeast, readAgyCliVersion } from '../cliReleases';

/**
 * Undocumented `agy` switch (see `AGY_CLI_RELEASES.connectedAccounts`). With it, the profile token
 * file is the only credential source and refreshes stay in that file; without it an empty profile
 * silently falls back to the machine keyring login.
 */
export const AGY_FILE_TOKEN_STORAGE_ENV_KEY = 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE';
/** `agy acp --app-data-dir` default: the profile subdirectory holding the token, conversations and settings. */
export const AGY_APP_DATA_DIR = 'antigravity-cli';
/**
 * Every agy process Happier starts on its own (version, help and usage probes) carries this, so a
 * background check never starts agy's self-updater and changes the user's install. agy honors only
 * the string `true`. Sessions keep the user's own update behavior: Happier does not own the agy
 * install and offers `agy update` explicitly.
 */
export const AGY_BACKGROUND_PROBE_ENV: Readonly<Record<string, string>> = { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };

export type AgyAcpLaunch = Readonly<{
  kind: 'machine' | 'connected';
  /** The `--gemini-dir` profile root, or null for the CLI default (`~/.gemini`). */
  profileDir: string | null;
  args: readonly string[];
  env: Readonly<Record<string, string>>;
  unsetEnv: readonly string[];
  admitInitializedAgent?: (agent: Readonly<{ version: string | null }>) => void;
}>;

/** The machine login's profile root: released `GEMINI_HOME` semantics, else `~/.gemini`. */
export function resolveAgyMachineProfileDir(env: NodeJS.ProcessEnv): string {
  const configured = env.GEMINI_HOME?.trim();
  return configured ? expandHomeDirPath(configured, env) : join(resolveHomeDirFromEnvironment(env), '.gemini');
}

/** Whether this agy release can run a connected account in isolation (file-only token storage). */
export function supportsAgyConnectedAccountIsolation(version: string | null): boolean {
  return isAgyCliAtLeast(version, 'connectedAccounts');
}

/** agy 1.5.0 serves an unknown ACP client Gemini models only; a peer reporting no version is let through. */
function admitMachineLoginAgent(agent: Readonly<{ version: string | null }>): void {
  if (readAgyCliVersion(agent.version) === null || isAgyCliAtLeast(agent.version, 'sessions')) return;
  throw createAgyCliUpdateRequiredError({ reported: agent.version, release: 'sessions', requiredFor: 'Antigravity sessions' });
}

function admitConnectedAccountAgent(agent: Readonly<{ version: string | null }>): void {
  if (supportsAgyConnectedAccountIsolation(agent.version)) return;
  throw createAgyCliUpdateRequiredError({ reported: agent.version, release: 'connectedAccounts', requiredFor: 'Connected Antigravity accounts' });
}

/**
 * The environment of a top-level agy run as one account (`agy usage`): `home` is a throwaway
 * process home holding only that account's `~/.gemini` token. Top-level agy ignores GEMINI_HOME and
 * has no `--gemini-dir`, so inherited profile overrides are dropped and file-only token storage keeps
 * the machine keyring login out of reach.
 */
export function buildAgyAccountProbeEnv(processEnv: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
  const { GEMINI_HOME: _geminiHome, ANTIGRAVITY_GEMINI_DIR: _profileDir, ...inherited } = processEnv;
  return { ...inherited, HOME: home, USERPROFILE: home, [AGY_FILE_TOKEN_STORAGE_ENV_KEY]: '1', ...AGY_BACKGROUND_PROBE_ENV };
}

/** The profile a launch with this environment reads and writes: `--gemini-dir`, else the machine profile. */
export function resolveAgyLaunchProfileDir(env: NodeJS.ProcessEnv): string {
  return resolveAgyAcpLaunch(env).profileDir ?? resolveAgyMachineProfileDir(env);
}

/**
 * The single Antigravity launch decision for sessions, resumes, execution runs and probes.
 * Connected accounts run in their materialized profile with file-only token storage, so the
 * machine keyring login can neither be used nor changed; machine login never forces file storage.
 */
export function resolveAgyAcpLaunch(env: NodeJS.ProcessEnv): AgyAcpLaunch {
  if (!findConnectedServiceChildSelection(env, 'antigravity')) {
    const profileDir = env.GEMINI_HOME?.trim() ? resolveAgyMachineProfileDir(env) : null;
    return {
      kind: 'machine',
      profileDir,
      args: profileDir ? ['--gemini-dir', profileDir] : [],
      env: {},
      unsetEnv: [AGY_FILE_TOKEN_STORAGE_ENV_KEY],
      admitInitializedAgent: admitMachineLoginAgent,
    };
  }
  const profileDir = env.GEMINI_HOME?.trim();
  if (!profileDir) {
    throw new Error('The selected Antigravity account profile is not available on this machine. Select the account again.');
  }
  return {
    kind: 'connected',
    profileDir,
    args: ['--gemini-dir', profileDir, '--app-data-dir', AGY_APP_DATA_DIR],
    env: { [AGY_FILE_TOKEN_STORAGE_ENV_KEY]: '1' },
    unsetEnv: [],
    admitInitializedAgent: admitConnectedAccountAgent,
  };
}
