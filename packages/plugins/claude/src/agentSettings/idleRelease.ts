import type { SettingsService } from '@happier-dev/plugin-sdk/settings';

export const CLAUDE_IDLE_RELEASE_ENABLED_SETTING_KEY = 'claudeRemoteIdleReclaimEnabled';
export const CLAUDE_IDLE_RELEASE_TIMEOUT_SETTING_KEY = 'claudeRemoteIdleReclaimTimeoutMinutes';
export const DEFAULT_CLAUDE_IDLE_RELEASE_TIMEOUT_MINUTES = 30;
/** The longest delay `setTimeout` supports; Node fires a longer one after 1 ms. */
export const MAX_CLAUDE_IDLE_RELEASE_TIMEOUT_MINUTES = Math.floor((2 ** 31 - 1) / 60_000);

/** The quiet period after which an idle Claude process ends, or null when the person did not choose this. */
export async function readClaudeIdleReleaseMs(
  settings: Pick<ReturnType<SettingsService['forScope']>, 'get'>,
): Promise<number | null> {
  try {
    if (await settings.get(CLAUDE_IDLE_RELEASE_ENABLED_SETTING_KEY) !== true) return null;
    const minutes = await settings.get(CLAUDE_IDLE_RELEASE_TIMEOUT_SETTING_KEY);
    const isValid = typeof minutes === 'number' && Number.isInteger(minutes)
      && minutes > 0 && minutes <= MAX_CLAUDE_IDLE_RELEASE_TIMEOUT_MINUTES;
    return (isValid ? minutes : DEFAULT_CLAUDE_IDLE_RELEASE_TIMEOUT_MINUTES) * 60_000;
  } catch {
    return null;
  }
}
