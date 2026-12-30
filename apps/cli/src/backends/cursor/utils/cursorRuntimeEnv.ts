import {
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
  if (typeof params.cursorAgentFallbackEnabled === 'boolean') {
    env.HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED = params.cursorAgentFallbackEnabled ? '1' : '0';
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
  return buildCursorRuntimeEnv(resolveCursorSpawnExtrasFromSettings(accountSettings ?? {}));
}
