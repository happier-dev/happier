import { delimiter, resolve } from 'node:path';

export const CODEX_ACP_TIMEOUT_ENV_KEYS = {
  initialize: 'HAPPIER_CODEX_ACP_INIT_TIMEOUT_MS',
  npxInitialize: 'HAPPIER_CODEX_ACP_NPX_INIT_TIMEOUT_MS',
  preToolCallIdle: 'HAPPIER_CODEX_ACP_PRE_TOOL_IDLE_TIMEOUT_MS',
} as const;

export const CODEX_ACP_UNSET_ENV_KEYS = [
  'CODEX_THREAD_ID',
  'CODEX_INTERNAL_ORIGINATOR_OVERRIDE',
  'CODEX_SHELL',
] as const;

export function buildCodexAcpEnvOverrides(params?: Readonly<{
  baseEnv?: Readonly<Record<string, string | undefined>>;
  projectDir?: string;
  inheritedPath?: string;
}>): Record<string, string> {
  const projectDir = params?.projectDir ?? process.cwd();
  const shimsDir = resolve(projectDir, 'scripts', 'shims');
  // Windows reads `PATH` and `Path` as one variable, and a launch there usually spells it `Path`.
  const isPath = (key: string) => (process.platform === 'win32' ? key.toUpperCase() : key) === 'PATH';
  let basePath = params?.baseEnv === undefined ? process.env.PATH : params.inheritedPath;
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(params?.baseEnv ?? {})) {
    if (typeof value !== 'string') continue;
    if (isPath(key)) basePath = value;
    else if (!CODEX_ACP_UNSET_ENV_KEYS.some(unset => unset === (process.platform === 'win32' ? key.toUpperCase() : key))) {
      env[key] = value;
    }
  }
  env.PATH = [shimsDir, basePath?.trim()].filter(Boolean).join(delimiter);
  return env;
}
