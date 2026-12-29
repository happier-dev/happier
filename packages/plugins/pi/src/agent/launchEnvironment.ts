import { GEMINI_SERVICE_ACCOUNT_MATERIALIZATION_V1, KIMI_CODE_API_BASE_ENV } from '@happier-dev/plugin-sdk/connected-accounts';
import { PI_QUALIFIED_CONNECTED_ACCOUNT_PURPOSES } from './auth/services/qualifiedPurposes.js';
import { PI_NATIVE_PROVIDER_AUTH_ENV_KEYS } from './auth/nativeProviderAuthEnv.generated.js';
import { PI_THINKING_LEVEL_ENV } from '../protocol/thinking.js';
import {
  PI_REQUEST_AUTH_CAPABILITY_PATH_ENV,
} from './auth/services/requestAuth/index.js';
import { resolveSessionFileStoreLaunchEnvironment } from '@happier-dev/plugin-sdk/sessions/file-stores';
import { PI_SESSION_FILE_STORE_DESCRIPTOR_V1 } from './sessionFileStoreDescriptor.js';

export const PI_NATIVE_TERMINAL_ENV = 'HAPPIER_PI_NATIVE_TERMINAL';
export const PI_NATIVE_TERMINAL_LANGUAGE_ENV = 'HAPPIER_PI_NATIVE_TERMINAL_LANGUAGE';
export const PI_PROVIDER_SECRET_ENV_KEY = 'HAPPIER_PI_PROVIDER_API_KEY';
export const PI_CONNECTED_ACCOUNT_MODEL_ENV = 'HAPPIER_PI_CONNECTED_ACCOUNT_MODEL';

export const PI_DIRECT_AUTH_ENV_KEYS = Object.freeze([...new Set([
  ...PI_QUALIFIED_CONNECTED_ACCOUNT_PURPOSES.flatMap((row): readonly string[] => 'environmentKeys' in row.native ? row.native.environmentKeys : []),
  ...PI_QUALIFIED_CONNECTED_ACCOUNT_PURPOSES.flatMap((row) => 'serviceAccount' in row.native ? [row.native.serviceAccount.environmentKey] : []),
  ...PI_NATIVE_PROVIDER_AUTH_ENV_KEYS,
])]);

// Provider settings are passed to Pi separately from the evidence of a sign-in.
const PI_SIGN_IN_SETTING_ENV_KEYS: readonly string[] = [
  KIMI_CODE_API_BASE_ENV,
  GEMINI_SERVICE_ACCOUNT_MATERIALIZATION_V1.vertexEnvironmentKey,
  GEMINI_SERVICE_ACCOUNT_MATERIALIZATION_V1.projectEnvironmentKey,
  GEMINI_SERVICE_ACCOUNT_MATERIALIZATION_V1.locationEnvironmentKey,
];
export const PI_CREDENTIAL_ENV_KEYS = Object.freeze(PI_DIRECT_AUTH_ENV_KEYS.filter(name => !PI_SIGN_IN_SETTING_ENV_KEYS.includes(name)));

const PI_INTERNAL_LAUNCH_ENV_KEYS = Object.freeze([
  PI_PROVIDER_SECRET_ENV_KEY,
  PI_CONNECTED_ACCOUNT_MODEL_ENV,
  PI_THINKING_LEVEL_ENV,
  'PI_OFFLINE',
  PI_REQUEST_AUTH_CAPABILITY_PATH_ENV,
  'NODE_ENV',
  'DEBUG',
  'CI',
] as const);

const PI_ISOLATED_HOME_ENV_KEYS = Object.freeze([
  'HOME',
  'XDG_CONFIG_HOME',
  'USERPROFILE',
] as const);

const PI_MATERIALIZED_ENV_KEYS = Object.freeze([
  PI_SESSION_FILE_STORE_DESCRIPTOR_V1.agentDirEnvVar,
] as const);

export const PI_LAUNCH_ENV_KEYS = Object.freeze([
  ...PI_INTERNAL_LAUNCH_ENV_KEYS,
  ...PI_DIRECT_AUTH_ENV_KEYS,
  ...PI_ISOLATED_HOME_ENV_KEYS,
  ...PI_MATERIALIZED_ENV_KEYS,
] as const);

export type PiLaunchEnvironmentSelection = Readonly<{
  values: Readonly<Record<string, string>>;
  unset: readonly string[];
}>;

export function selectPiLaunchEnvironment(
  candidate: Readonly<Record<string, string | undefined>> | null | undefined,
): PiLaunchEnvironmentSelection {
  const values: Record<string, string> = {};
  const unset: string[] = [];
  const source = candidate ?? {};

  for (const key of PI_LAUNCH_ENV_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
    const value = source[key];
    if (typeof value === 'string') {
      values[key] = value;
    } else {
      unset.push(key);
    }
  }

  return Object.freeze({
    values: Object.freeze(values),
    unset: Object.freeze(unset),
  });
}

export function resolvePiSessionRuntimePreferences(params: Readonly<{
  settings?: Readonly<Record<string, unknown>>;
  environment: Readonly<Record<string, string | undefined>>;
  cwd?: string;
}>): Readonly<{
  environmentVariables?: Readonly<Record<string, string>>;
  unsetEnvironmentVariables?: readonly string[];
}> {
  const selected = selectPiLaunchEnvironment(params.environment);
  const configuredAgentDir = resolveSessionFileStoreLaunchEnvironment({
    product: PI_SESSION_FILE_STORE_DESCRIPTOR_V1,
    settings: params.settings,
    env: params.environment,
    cwd: params.cwd,
  });
  const values = Object.freeze({ ...selected.values, ...configuredAgentDir });
  return Object.freeze({
    ...(Object.keys(values).length > 0
      ? { environmentVariables: values }
      : {}),
    ...(selected.unset.length > 0
      ? { unsetEnvironmentVariables: selected.unset }
      : {}),
  });
}
