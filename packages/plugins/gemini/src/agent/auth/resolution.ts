import { stat } from 'node:fs/promises';
import { GEMINI_API_KEY_ENV, GEMINI_SERVICE_ACCOUNT_MATERIALIZATION_V1 } from '@happier-dev/plugin-sdk/connected-accounts';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
  AGENT_STARTUP_FAILURE_PREVIEWS,
  GEMINI_ACP_CREDENTIALS_UNAVAILABLE,
  GEMINI_ACP_VERTEX_CONFIGURATION_INCOMPLETE,
} from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';

export const GEMINI_ACP_AUTH_METHOD_ENV = 'HAPPIER_GEMINI_ACP_AUTH_METHOD';
export const GEMINI_ACP_AUTH_META_ENV = 'HAPPIER_GEMINI_ACP_AUTH_META';
export { GEMINI_API_KEY_ENV };
export const GOOGLE_API_KEY_ENV = 'GOOGLE_API_KEY';
export const {
  vertexEnvironmentKey: GOOGLE_GENAI_USE_VERTEXAI_ENV,
  projectEnvironmentKey: GOOGLE_CLOUD_PROJECT_ENV,
  locationEnvironmentKey: GOOGLE_CLOUD_LOCATION_ENV,
} = GEMINI_SERVICE_ACCOUNT_MATERIALIZATION_V1;

function isTruthyEnv(value: string | undefined): boolean {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on';
}

export type GeminiAuthConfig = {
  mode: 'api-key' | 'vertex';
  authMethodId: string;
  shouldInjectApiKeyEnv: boolean;
  shouldUseIsolatedMcpHome: boolean;
  launchEnv?: Readonly<Record<string, string>>;
};

function readNonEmptyEnv(env: Readonly<Record<string, string | undefined>>, key: string): string | null {
  const value = env[key];
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function resolveGeminiApiKeyFromEnv(env: Readonly<Record<string, string | undefined>>): string | null {
  return readNonEmptyEnv(env, GEMINI_API_KEY_ENV) ?? readNonEmptyEnv(env, GOOGLE_API_KEY_ENV);
}

export function hasGeminiAcpCredentialEnv(env: Readonly<Record<string, string | undefined>>): boolean {
  if (resolveGeminiApiKeyFromEnv(env)) return true;
  return isTruthyEnv(env[GOOGLE_GENAI_USE_VERTEXAI_ENV])
    && readNonEmptyEnv(env, GOOGLE_CLOUD_PROJECT_ENV) !== null
    && readNonEmptyEnv(env, GOOGLE_CLOUD_LOCATION_ENV) !== null;
}

function hasIncompleteVertexEnv(env: Readonly<Record<string, string | undefined>>): boolean {
  if (!isTruthyEnv(env[GOOGLE_GENAI_USE_VERTEXAI_ENV])) return false;
  return readNonEmptyEnv(env, GOOGLE_CLOUD_PROJECT_ENV) === null
    || readNonEmptyEnv(env, GOOGLE_CLOUD_LOCATION_ENV) === null;
}

export function assertCompleteGeminiVertexEnv(env: Readonly<Record<string, string | undefined>>): void {
  if (!hasIncompleteVertexEnv(env)) return;
  throw new PluginError({
    code: GEMINI_ACP_VERTEX_CONFIGURATION_INCOMPLETE,
    message: AGENT_STARTUP_FAILURE_PREVIEWS[GEMINI_ACP_VERTEX_CONFIGURATION_INCOMPLETE],
  });
}

export function resolveGeminiAuthConfig(env: Readonly<Record<string, string | undefined>>, apiKey: string | null): GeminiAuthConfig {
  const configuredMethod = env[GEMINI_ACP_AUTH_METHOD_ENV]?.trim();
  if (configuredMethod === 'vertex-ai') {
    assertCompleteGeminiVertexEnv({
      ...env,
      [GOOGLE_GENAI_USE_VERTEXAI_ENV]: '1',
    });
    return {
      mode: 'vertex',
      authMethodId: 'vertex-ai',
      shouldInjectApiKeyEnv: false,
      shouldUseIsolatedMcpHome: true,
      launchEnv: {
        [GOOGLE_GENAI_USE_VERTEXAI_ENV]: '1',
      },
    };
  }
  assertCompleteGeminiVertexEnv(env);
  if (isTruthyEnv(env[GOOGLE_GENAI_USE_VERTEXAI_ENV])) {
    return {
      mode: 'vertex',
      authMethodId: 'vertex-ai',
      shouldInjectApiKeyEnv: false,
      shouldUseIsolatedMcpHome: true,
      launchEnv: {
        [GOOGLE_GENAI_USE_VERTEXAI_ENV]: '1',
      },
    };
  }
  if (apiKey) {
    return {
      mode: 'api-key',
      authMethodId: 'gemini-api-key',
      shouldInjectApiKeyEnv: true,
      shouldUseIsolatedMcpHome: true,
    };
  }
  throw new PluginError({
    code: GEMINI_ACP_CREDENTIALS_UNAVAILABLE,
    message: AGENT_STARTUP_FAILURE_PREVIEWS[GEMINI_ACP_CREDENTIALS_UNAVAILABLE],
  });
}

export type GeminiAcpFlag = '--acp' | '--experimental-acp';

function isAbortLikeError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === 'AbortError';
}

function createAbortError(): Error {
  const error = new Error('Gemini ACP flag probe was aborted.');
  error.name = 'AbortError';
  return error;
}

type GeminiAcpFlagCacheEntry = Readonly<{ binary: string; flag: GeminiAcpFlag }>;
const geminiAcpFlagByExecutablePath = new Map<string, GeminiAcpFlagCacheEntry>();

async function statLocalGeminiBinary(executablePath: string | undefined): Promise<string | null> {
  if (!executablePath) return null;
  return await stat(executablePath)
    .then((file) => `${file.size}:${file.mtimeMs}:${file.ino}`)
    .catch(() => null);
}

export async function resolveGeminiAcpFlag(
  exec: Pick<ExecService, 'run'> & Partial<Pick<ExecService, 'systemTools'>>,
  params: {
    env?: Readonly<Record<string, string>>;
    signal?: AbortSignal;
  },
): Promise<GeminiAcpFlag> {
  if (params.signal?.aborted) throw createAbortError();
  let executablePath: string | undefined;
  let binaryKey: string | null = null;
  if (exec.systemTools?.resolve) {
    try {
      const resolved = await exec.systemTools.resolve({
        toolId: 'gemini-cli',
        purpose: 'Probe Gemini CLI ACP flag',
        ...(params.signal ? { signal: params.signal } : {}),
      });
      executablePath = resolved.executablePath;
      binaryKey = await statLocalGeminiBinary(executablePath);
      if (binaryKey !== null && executablePath) {
        const cached = geminiAcpFlagByExecutablePath.get(executablePath);
        if (cached?.binary === binaryKey) return cached.flag;
      }
    } catch (error) {
      if (isAbortLikeError(error)) throw error;
      // Fall through to the direct exec.run probe below.
    }
  }
  let probeSucceeded = false;
  const flag = await resolveGeminiAcpFlagFromHelpProbe(async () => {
    const result = await exec.run({
      executable: { kind: 'systemTool', id: 'gemini-cli' },
      args: ['--help'],
      env: params.env,
      timeoutMs: 2000,
    }, { signal: params.signal });
    probeSucceeded = result.termination.observed.kind === 'exit' && result.termination.observed.exitCode === 0;
    const decoder = new TextDecoder();
    return `${decoder.decode(result.stdout)}\n${decoder.decode(result.stderr)}`;
  }, params.signal);
  if (probeSucceeded && binaryKey !== null && executablePath) {
    geminiAcpFlagByExecutablePath.set(executablePath, { binary: binaryKey, flag });
  }
  return flag;
}

/** The native launcher and preflight share one interpretation of the vendor help surface. */
export async function resolveGeminiAcpFlagFromHelpProbe(
  readHelp: () => Promise<string>,
  signal?: AbortSignal,
): Promise<GeminiAcpFlag> {
  if (signal?.aborted) throw createAbortError();
  try {
    const output = await readHelp();
    if (signal?.aborted) throw createAbortError();
    if (output.includes('--acp')) return '--acp';
    if (output.includes('--experimental-acp')) return '--experimental-acp';
  } catch (error) {
    if (isAbortLikeError(error)) throw error;
    // Keep the existing native launch owner's fallback when help is unavailable.
  }
  return '--acp';
}
