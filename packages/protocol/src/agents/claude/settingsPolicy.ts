export const CLAUDE_SETTING_SOURCES_V2 = ['user', 'project', 'local'] as const;

export const CLAUDE_REMOTE_DEBUG_CATEGORIES = ['api', 'mcp', 'hooks', 'file', '1p'] as const;

export const CLAUDE_UNIFIED_TERMINAL_HOSTS = ['auto', 'tmux', 'zellij', 'herdr', 'agent_manager'] as const;
export type ClaudeUnifiedTerminalHost = (typeof CLAUDE_UNIFIED_TERMINAL_HOSTS)[number];

export const CLAUDE_UNIFIED_TERMINAL_RESUME_CHOICES = [
  'ask_every_time',
  'resume_from_summary',
  'resume_full_session',
] as const;
export type ClaudeUnifiedTerminalResumeChoice =
  (typeof CLAUDE_UNIFIED_TERMINAL_RESUME_CHOICES)[number];
export const DEFAULT_CLAUDE_UNIFIED_TERMINAL_RESUME_CHOICE:
  ClaudeUnifiedTerminalResumeChoice = 'ask_every_time';

export const MAX_CLAUDE_REMOTE_ADVANCED_OPTIONS_JSON_CHARS = 16_384;

export function normalizeClaudeUnifiedTerminalHost(raw: unknown): ClaudeUnifiedTerminalHost | null {
  if (typeof raw !== 'string') return null;
  return (CLAUDE_UNIFIED_TERMINAL_HOSTS as readonly string[]).includes(raw) ? (raw as ClaudeUnifiedTerminalHost) : null;
}

function normalizeEnum<TValue extends string>(
  raw: unknown,
  values: readonly TValue[],
): TValue | null {
  return typeof raw === 'string' && (values as readonly string[]).includes(raw)
    ? raw as TValue
    : null;
}

export function normalizeClaudeUnifiedTerminalResumeChoice(
  raw: unknown,
): ClaudeUnifiedTerminalResumeChoice | null {
  return normalizeEnum(raw, CLAUDE_UNIFIED_TERMINAL_RESUME_CHOICES);
}

export function isValidClaudeRemoteAdvancedOptionsJson(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (trimmed.length > MAX_CLAUDE_REMOTE_ADVANCED_OPTIONS_JSON_CHARS) return false;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed));
  } catch {
    return false;
  }
}

export function normalizeClaudeRemoteAdvancedOptionsJson(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (!isValidClaudeRemoteAdvancedOptionsJson(trimmed)) return '';
  const parsed = JSON.parse(trimmed) as unknown;
  const normalized = JSON.stringify(parsed);
  return normalized.length <= MAX_CLAUDE_REMOTE_ADVANCED_OPTIONS_JSON_CHARS ? normalized : '';
}

/** Turn Claude to a cloud instead of an address. */
export const CLAUDE_CLOUD_SWITCH_ENV_KEYS = [
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CODE_USE_MANTLE',
  'CLAUDE_CODE_USE_ANTHROPIC_AWS', 'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD', 'CLAUDE_CODE_USE_GATEWAY', 'CLAUDE_CODE_USE_GATEWAY_AUTH',
] as const;
/** The same by name, so that it also covers a later Claude. The four excepted names turn on tools and plugins (2.1.358). */
export const CLAUDE_CLOUD_SWITCH_NAME = /^CLAUDE_CODE_USE_(?!(?:POWERSHELL_TOOL|NATIVE_FILE_SEARCH|COWORK_PLUGINS|CCR_V2)$)/iu;

export const CLAUDE_UNIFIED_TERMINAL_RESPONSE_LOCATIONS = ['app_and_terminal', 'app_only', 'terminal_only'] as const;
export type ClaudeUnifiedTerminalResponseLocation = (typeof CLAUDE_UNIFIED_TERMINAL_RESPONSE_LOCATIONS)[number];

export function resolveClaudeUnifiedTerminalResponseLocations(settings: Readonly<Record<string, unknown>>): Readonly<{
  question: ClaudeUnifiedTerminalResponseLocation;
  permission: ClaudeUnifiedTerminalResponseLocation;
}> {
  const fallback = settings.claudeLocalPermissionBridgeEnabled === false ? 'terminal_only' : 'app_and_terminal';
  return {
    question: normalizeEnum(settings.claudeUnifiedTerminalQuestionResponseLocation, CLAUDE_UNIFIED_TERMINAL_RESPONSE_LOCATIONS) ?? fallback,
    permission: normalizeEnum(settings.claudeUnifiedTerminalPermissionResponseLocation, CLAUDE_UNIFIED_TERMINAL_RESPONSE_LOCATIONS) ?? fallback,
  };
}

/** Retained 0.2 flat Account settings must be translated before plugin declaration defaults. */
export function backfillClaudeUnifiedTerminalResponseLocations(settings: Record<string, unknown>): Record<string, unknown> {
  if (settings.claudeLocalPermissionBridgeEnabled !== false) return settings;
  const locations = resolveClaudeUnifiedTerminalResponseLocations(settings);
  return {
    ...settings,
    claudeUnifiedTerminalQuestionResponseLocation: locations.question,
    claudeUnifiedTerminalPermissionResponseLocation: locations.permission,
  };
}
