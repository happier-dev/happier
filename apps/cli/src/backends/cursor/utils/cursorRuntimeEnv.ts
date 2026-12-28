import {
  normalizeCursorAgentFallbackEnabled,
  normalizeCursorApiEndpoint,
  normalizeCursorBinaryPath,
  resolveCursorSpawnExtrasFromSettings,
} from '@happier-dev/agents';

export type CursorRuntimeEnvOptions = Readonly<{
  cursorBinaryPath?: string | null;
  cursorAgentFallbackEnabled?: boolean | null;
  cursorApiEndpoint?: string | null;
}>;

export function buildCursorRuntimeEnv(params: CursorRuntimeEnvOptions): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  const cursorBinaryPath = normalizeCursorBinaryPath(params.cursorBinaryPath);
  if (cursorBinaryPath) {
    env.HAPPIER_CURSOR_PATH = cursorBinaryPath;
  }
  if (params.cursorAgentFallbackEnabled === false) {
    env.HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED = '0';
  }
  const cursorApiEndpoint = normalizeCursorApiEndpoint(params.cursorApiEndpoint);
  if (cursorApiEndpoint) {
    env.HAPPIER_CURSOR_API_ENDPOINT = cursorApiEndpoint;
  }
  return env;
}

export function buildCursorAccountSettingsEnv(
  accountSettings?: Readonly<Record<string, unknown>> | null,
): NodeJS.ProcessEnv {
  const settings = accountSettings ?? {};
  const env = buildCursorRuntimeEnv(resolveCursorSpawnExtrasFromSettings(settings));
  // `resolveCursorSpawnExtrasFromSettings` omits `cursorAgentFallbackEnabled` when it normalizes
  // to `true`, so check explicit own settings to override ambient `'0'` in options/process env.
  if (Object.prototype.hasOwnProperty.call(settings, 'cursorAgentFallbackEnabled')) {
    const raw = settings.cursorAgentFallbackEnabled;
    if (raw !== undefined && raw !== null && !(typeof raw === 'string' && raw.trim().length === 0)) {
      const normalized = normalizeCursorAgentFallbackEnabled(raw);
      env.HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED = normalized ? '1' : '0';
    }
  }
  return env;
}
