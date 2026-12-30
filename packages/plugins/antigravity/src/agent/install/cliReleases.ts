import { compareVersions } from '@happier-dev/plugin-sdk/agents/runtime';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

/**
 * The agy releases Happier behavior depends on, from Google's agy changelog and release binaries.
 * Every agy version decision reads its floor here.
 */
export const ANTIGRAVITY_CLI_RELEASES = {
  /** `agy acp` offers every model to every ACP client; 1.5.0 offered non-Gemini models only to allowlisted editors. */
  sessions: '1.5.1',
  /** `agy acp` awaits non-daemon commands instead of resuming generation while they run. */
  awaitsNonDaemonCommands: '1.5.15',
  /**
   * First release honouring AGY_CLI_FORCE_FILE_TOKEN_STORAGE (absent from 1.5.0, 1.5.8, 1.5.11, 1.5.13,
   * 1.5.14 and 1.5.15; present from 1.5.16), so a connected account stays isolated.
   */
  connectedAccounts: '1.5.16',
  /** First release with `agy usage`. */
  usageCommand: '1.5.22',
  restrictedRuns: '1.5.30',
} as const;

export type AntigravityCliRelease = keyof typeof ANTIGRAVITY_CLI_RELEASES;

/** The `x.y.z` an agy `--version` or ACP `agentInfo.version` reports, or null when unrecognized. */
export function readAntigravityCliVersion(reported: string | null | undefined): string | null {
  return reported?.trim().match(/^\d+\.\d+\.\d+/u)?.[0] ?? null;
}

/** Whether a reported agy version is at least `release`; an unrecognized version is not. */
export function isAntigravityCliAtLeast(reported: string | null | undefined, release: AntigravityCliRelease): boolean {
  const version = readAntigravityCliVersion(reported);
  return version !== null && compareVersions(version, ANTIGRAVITY_CLI_RELEASES[release]) >= 0;
}

/** The actionable `agent_cli_update_required` failure for a launch that needs `release`. */
export function antigravityCliUpdateRequired(reported: string | null | undefined, release: AntigravityCliRelease, requiredFor: string): PluginError {
  return new PluginError({ code: 'agent_cli_update_required',
    message: `Update the Antigravity CLI to ${ANTIGRAVITY_CLI_RELEASES[release]} or newer ${requiredFor} (found ${reported?.trim() || 'an unknown version'}). Run \`agy update\` and try again.` });
}
