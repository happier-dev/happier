import { isPluginError } from '@happier-dev/plugin-sdk';
import type { SettingsService } from '@happier-dev/plugin-sdk/settings';

import { readCanonicalOpenCodeAgentRuntimeDescriptorV1 } from '../../protocol/runtimeDescriptorV1.js';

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

/** A start that names no mode follows the Account's choice; an unreadable choice refuses the start instead of guessing. */
export async function resolveOpenCodeStartBackendMode(
  input: OpenCodeBackendModeInput,
  settings: Pick<SettingsService, 'forScope'>,
): Promise<OpenCodeBackendMode> {
  const decided = readDecidedOpenCodeBackendMode(input);
  if (decided) return decided;
  try {
    return normalizeOpenCodeBackendMode(await settings.forScope({ kind: 'account' }).get('opencodeBackendMode'));
  } catch (error) {
    // This start has no Account of its own to ask, so the declared default applies.
    if (isPluginError(error) && error.code === 'plugin_settings_scope_unavailable') return 'server';
    throw error;
  }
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
