import { isPluginError } from '@happier-dev/plugin-sdk';
import type { ScopedSettingsService, SettingsService } from '@happier-dev/plugin-sdk/settings';

import {
  normalizeOpenCodeServerBaseUrl,
  readCanonicalOpenCodeAgentRuntimeDescriptorV1,
  readOpenCodeCliGenerationChoice,
  type CanonicalOpenCodeAgentRuntimeDescriptorV1,
} from '../../protocol/runtimeDescriptorV1.js';
import { readOpenCodeServerEndpoint } from './server/endpoint.js';

export type OpenCodeBackendMode = 'server' | 'acp';

export const OPEN_CODE_BACKEND_MODE_ENV_KEY = 'HAPPIER_OPENCODE_BACKEND_MODE';

export type OpenCodeBackendModeInput = Readonly<{
  configuredBackendMode?: unknown;
  configuration?: Readonly<{ options: Readonly<Record<string, Readonly<{ value: unknown }>>> }>;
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
  if (rawEnvMode === 'acp' || rawEnvMode === 'server') return rawEnvMode;
  return normalizeOpenCodeServerBaseUrl(input.configuration?.options.opencodeServerBaseUrl?.value) ? 'server' : null;
}

export function resolveOpenCodeBackendMode(input: OpenCodeBackendModeInput): OpenCodeBackendMode {
  return readDecidedOpenCodeBackendMode(input) ?? normalizeOpenCodeBackendMode(input.accountSettings?.opencodeBackendMode);
}

/** An unreadable choice refuses instead of guessing; without an Account of its own to ask, the declared default applies. */
async function readOpenCodeAccountChoice<Choice>(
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

export async function readOpenCodeAccountCliGeneration(settings: Pick<SettingsService, 'forScope'>): Promise<unknown> {
  return await readOpenCodeAccountChoice(settings, account => account.get('opencodeCliGeneration'), null);
}

/** Stable selects a local command. An attached server can report its own generation. */
export function resolveOpenCodeAccountCliGeneration(value: unknown, externalAttach: boolean): 'v2' | 'stable' | undefined {
  if (value === 'v2' || (value === 'stable' && !externalAttach)) return value;
  return undefined;
}

/** The tool selected during import serves this Session until the person changes their choice. */
export function resolveOpenCodeSessionCliGeneration(
  configured: unknown,
  retained: CanonicalOpenCodeAgentRuntimeDescriptorV1 | null,
) {
  const choice = readOpenCodeCliGenerationChoice(configured);
  if (choice && (!retained?.cliGenerationChoice || choice.updatedAtMs > retained.cliGenerationChoice.updatedAtMs)) {
    return { cliGeneration: choice.value, cliGenerationChoice: choice };
  }
  return { cliGeneration: retained?.cliGeneration, cliGenerationChoice: retained?.cliGenerationChoice };
}

function resolveOpenCodeHomeServerBaseUrl(byHome: unknown, homeServerIds: readonly string[]): string | null {
  if (!isRecord(byHome)) return null;
  const savedId = homeServerIds.find(id => Object.hasOwn(byHome, id));
  return savedId === undefined ? null : normalizeOpenCodeServerBaseUrl(byHome[savedId]);
}

export type OpenCodeStart = Readonly<{ backendMode: OpenCodeBackendMode; serverBaseUrl?: string }>;

type OpenCodeStartContext = Readonly<{
  settings: Pick<SettingsService, 'forScope'>;
  homeServerIds?: () => Promise<readonly string[]>;
  /** The saved address is a preference: a start that needs a server Happier runs goes without it. */
  needsManagedServer?: boolean;
}>;

type OpenCodeStartSnapshot = Readonly<{ homeServerIds?: readonly string[] }>;

/** The same placement is used at Session start and when observing its native controls. */
export function resolveOpenCodeStart(input: OpenCodeBackendModeInput, context: OpenCodeStartContext): Promise<OpenCodeStart>;
export function resolveOpenCodeStart(input: OpenCodeBackendModeInput, context: OpenCodeStartSnapshot): OpenCodeStart;
export function resolveOpenCodeStart(
  input: OpenCodeBackendModeInput,
  context: OpenCodeStartContext | OpenCodeStartSnapshot,
): OpenCodeStart | Promise<OpenCodeStart> {
  const endpoint = readOpenCodeServerEndpoint({}, input);
  const decided = readDecidedOpenCodeBackendMode(input);
  const homeServerIds = readCanonicalOpenCodeAgentRuntimeDescriptorV1(input.runtimeDescriptorV1)
    || ('needsManagedServer' in context && context.needsManagedServer) ? undefined : context.homeServerIds;
  const canUseSaved = (backendMode: OpenCodeBackendMode) =>
    backendMode === 'server' && endpoint.mode === 'managed-spawn' && homeServerIds !== undefined;
  const finish = (backendMode: OpenCodeBackendMode, savedUrl?: string | null): OpenCodeStart => {
    const serverBaseUrl = endpoint.mode === 'external-attach' ? endpoint.baseUrl : savedUrl;
    return backendMode === 'server' && serverBaseUrl ? { backendMode, serverBaseUrl } : { backendMode };
  };

  if (!('settings' in context)) {
    const backendMode = decided ?? normalizeOpenCodeBackendMode(input.accountSettings?.opencodeBackendMode);
    return finish(backendMode, canUseSaved(backendMode) && typeof homeServerIds !== 'function'
      ? resolveOpenCodeHomeServerBaseUrl(input.accountSettings?.opencodeServerBaseUrlByServerIdV1, homeServerIds ?? [])
      : null);
  }

  if (decided && !canUseSaved(decided)) return Promise.resolve(finish(decided));
  return readOpenCodeAccountChoice(context.settings, async account => {
    const backendMode = decided ?? normalizeOpenCodeBackendMode(await account.get('opencodeBackendMode'));
    if (!canUseSaved(backendMode) || typeof homeServerIds !== 'function') return finish(backendMode);
    const byHome = await account.get('opencodeServerBaseUrlByServerIdV1');
    return finish(backendMode, isRecord(byHome) ? resolveOpenCodeHomeServerBaseUrl(byHome, await homeServerIds()) : null);
  }, finish(decided ?? 'server'));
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
