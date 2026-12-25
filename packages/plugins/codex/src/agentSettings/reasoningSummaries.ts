import type { SettingsService } from '@happier-dev/plugin-sdk/settings';

export const CODEX_REASONING_SUMMARIES_SETTING_KEY = 'codexReasoningSummaries';
export const CODEX_REASONING_SUMMARIES_OPTIONS = [
  { value: 'default', title: 'Default', description: 'Use your Codex configuration or model default.' },
  { value: 'enabled', title: 'On', description: 'Request summaries when the model supports them.' },
  { value: 'disabled', title: 'Off', description: 'Do not generate reasoning summaries.' },
] as const;
export type CodexReasoningSummaries = (typeof CODEX_REASONING_SUMMARIES_OPTIONS)[number]['value'];

/** Reads the person's choice for a start; anything unreadable leaves Codex to its own configuration. */
export async function readCodexReasoningSummaries(
  settings: Pick<SettingsService, 'forScope'>,
): Promise<CodexReasoningSummaries> {
  try {
    const value = await settings.forScope({ kind: 'account' }).get(CODEX_REASONING_SUMMARIES_SETTING_KEY);
    return value === 'enabled' || value === 'disabled' ? value : 'default';
  } catch {
    return 'default';
  }
}

export function buildCodexReasoningSummaryConfig(
  choice: CodexReasoningSummaries | undefined,
): Readonly<Record<string, string>> {
  if (choice === 'enabled') return { model_reasoning_summary: 'auto' };
  if (choice === 'disabled') return { model_reasoning_summary: 'none' };
  return {};
}
