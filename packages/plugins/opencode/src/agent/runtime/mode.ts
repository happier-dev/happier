import { isPluginError } from '@happier-dev/plugin-sdk';
import type { ScopedSettingsService, SettingsService } from '@happier-dev/plugin-sdk/settings';

import { normalizeOpenCodeServerBaseUrl, readCanonicalOpenCodeAgentRuntimeDescriptorV1 } from '../../protocol/runtimeDescriptorV1.js';

export type OpenCodeBackendMode = 'server' | 'acp';

export const OPEN_CODE_BACKEND_MODE_ENV_KEY = 'HAPPIER_OPENCODE_BACKEND_MODE';

export type OpenCodeBackendModeInput = Readonly<{
  configuredBackendMode?: unknown;
  env?: Readonly<Record<string, string | undefined>> | null;
  accountSettings?: Readonly<Record<string, unknown>> | null;
  runtimeDescriptorV1?: unknown;
}>;

function normalizeOpenCodeBackendMode(value: unknown): OpenCodeBackendMode {
  return value === 'acp' ? 'acp' : 'server';
}

function readDecidedOpenCodeBackendMode(input: OpenCodeBackendModeInput): OpenCodeBackendMode | null {
  const descriptor = readCanonicalOpenCodeAgentRuntimeDescriptorV1(input.runtimeDescriptorV1);
  if (descriptor) return descriptor.backendMode;
  if (input.configuredBackendMode === 'server' || input.configuredBackendMode === 'acp') {
    return input.configuredBackendMode;
  }
  const rawEnvMode =
    typeof input.env?.[OPEN_CODE_BACKEND_MODE_ENV_KEY] === 'string'
      ? input.env[OPEN_CODE_BACKEND_MODE_ENV_KEY]?.trim().toLowerCase()
      : '';
  return rawEnvMode === 'acp' || rawEnvMode === 'server' ? rawEnvMode : null;
}

export function resolveOpenCodeBackendMode(input: OpenCodeBackendModeInput): OpenCodeBackendMode {
  return readDecidedOpenCodeBackendMode(input) ?? normalizeOpenCodeBackendMode(input.accountSettings?.opencodeBackendMode);
}

/** An unreadable choice refuses instead of guessing; without an Account of its own to ask, the declared default applies. */
export async function readOpenCodeAccountChoice<Choice>(
  settings: Pick<SettingsService, 'forScope'>,
  read: (account: ScopedSettingsService) => Promise<Choice>,
  withoutAccount: Choice,
): Promise<Choice> {
  try {
    return await read(settings.forScope({ kind: 'account' }));
  } catch (error) {
    if (isPluginError(error) && error.code === 'plugin_settings_scope_unavailable') return withoutAccount;
    throw error;
  }
}

/** The address the Account saved for this Home, as New session sends it. */
async function readOpenCodeHomeServerBaseUrl(
  account: ScopedSettingsService,
  homeServerIds: (() => Promise<readonly string[]>) | undefined,
): Promise<string | null> {
  const byHome = await account.get('opencodeServerBaseUrlByServerIdV1');
  if (!isRecord(byHome)) return null;
  const savedId = (await homeServerIds?.())?.find(id => Object.hasOwn(byHome, id));
  return savedId === undefined ? null : normalizeOpenCodeServerBaseUrl(byHome[savedId]);
}

export type OpenCodeStart = Readonly<{ backendMode: OpenCodeBackendMode; serverBaseUrl?: string }>;

/** A start that names no mode follows the Account's choices. */
export async function resolveOpenCodeStart(
  input: OpenCodeBackendModeInput,
  context: Readonly<{
    settings: Pick<SettingsService, 'forScope'>;
    homeServerIds?: () => Promise<readonly string[]>;
    /** The saved address is a preference: a start that needs a server Happier runs goes without it. */
    needsManagedServer?: boolean;
  }>,
): Promise<OpenCodeStart> {
  const decided = readDecidedOpenCodeBackendMode(input);
  if (decided) return { backendMode: decided };
  return await readOpenCodeAccountChoice(context.settings, async account => {
    const backendMode = normalizeOpenCodeBackendMode(await account.get('opencodeBackendMode'));
    const serverBaseUrl = backendMode === 'server' && !context.needsManagedServer
      ? await readOpenCodeHomeServerBaseUrl(account, context.homeServerIds) : null;
    return { backendMode, ...(serverBaseUrl ? { serverBaseUrl } : {}) };
  }, { backendMode: 'server' });
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readEnvRecord(value: unknown): Readonly<Record<string, string | undefined>> | undefined {
  if (!isRecord(value)) return undefined;
  const entries: Array<[string, string | undefined]> = [];
  for (const [key, raw] of Object.entries(value)) {
    if (typeof raw === 'string' || typeof raw === 'undefined') entries.push([key, raw]);
  }
  return Object.fromEntries(entries);
}

export function readOpenCodeBackendModeInputFromRuntimeParams(params: unknown): OpenCodeBackendModeInput {
  if (!isRecord(params)) return {};

  const isolation = isRecord(params.isolation) ? params.isolation : undefined;
  return {
    env: readEnvRecord(isolation?.env) ?? readEnvRecord(params.env),
    accountSettings: isRecord(params.accountSettings) ? params.accountSettings : null,
  };
}
