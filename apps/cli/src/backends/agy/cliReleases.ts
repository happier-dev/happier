import { compareVersions } from '@happier-dev/cli-common/update';

import { ProviderCliVersionUnsupportedError } from '@/runtime/managedTools/requireProviderCliCommand';

/**
 * The agy releases Happier behavior depends on, from Google's agy changelog and release binaries.
 * Every agy version decision reads its floor here.
 */
export const AGY_CLI_RELEASES = {
  /** `agy acp` offers every model to every ACP client; 1.5.0 offered non-Gemini models only to allowlisted editors. */
  sessions: '1.5.1',
  /** `agy acp` awaits non-daemon commands instead of resuming generation while they run. */
  awaitsNonDaemonCommands: '1.5.15',
  /**
   * First release with the undocumented `AGY_CLI_FORCE_FILE_TOKEN_STORAGE` switch (absent from 1.5.0,
   * 1.5.8, 1.5.11, 1.5.13, 1.5.14 and 1.5.15; present from 1.5.16), so connected accounts can be isolated.
   */
  connectedAccounts: '1.5.16',
  /** First release with `agy usage`. */
  usageCommand: '1.5.22',
  /**
   * First release where `agy acp` honors saved `permissions` rules (`allow`, `deny`, `ask`) in
   * `settings.json`, required so restricted execution-run overlays fail closed instead of auto-writing.
   */
  restrictedExecutionRuns: '1.5.30',
} as const;

export type AgyCliRelease = keyof typeof AGY_CLI_RELEASES;

/** The `x.y.z` an agy `--version` or ACP `agentInfo.version` reports, or null when unrecognized. */
export function readAgyCliVersion(reported: string | null | undefined): string | null {
  return reported?.trim().match(/^\d+\.\d+\.\d+/)?.[0] ?? null;
}

/** Whether a reported agy version is at least `release`; an unrecognized version is not. */
export function isAgyCliAtLeast(reported: string | null | undefined, release: AgyCliRelease): boolean {
  const version = readAgyCliVersion(reported);
  return version !== null && compareVersions(version, AGY_CLI_RELEASES[release]) >= 0;
}

/** The actionable "update agy" failure for a launch that needs `release`. */
export function createAgyCliUpdateRequiredError(params: Readonly<{
  reported: string | null;
  release: AgyCliRelease;
  requiredFor: string;
}>): ProviderCliVersionUnsupportedError {
  return new ProviderCliVersionUnsupportedError({
    agentId: 'agy',
    requiredFor: params.requiredFor,
    foundVersion: params.reported,
    minimumVersion: AGY_CLI_RELEASES[params.release],
  });
}
