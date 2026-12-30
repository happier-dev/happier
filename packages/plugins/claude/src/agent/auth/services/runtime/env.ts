import {
    CLAUDE_SUBSCRIPTION_MATERIALIZATION_CONTRACT_V1,
    HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_JSON_ENV,
    HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON_ENV,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { CLAUDE_CLOUD_SWITCH_ENV_KEYS } from '@happier-dev/plugin-sdk/agents';

const CONNECTED_SERVICE_SELECTIONS_ENV_KEY = HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON_ENV;
const CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY = HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_JSON_ENV;

export const CLAUDE_AUTH_ENV_KEYS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_OAUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_REFRESH_TOKEN',
  'CLAUDE_CODE_OAUTH_SCOPES',
  'CLAUDE_CODE_SETUP_TOKEN',
] as const;

export type ClaudeAuthEnvKey = typeof CLAUDE_AUTH_ENV_KEYS[number];

// Native Claude routing can select another upstream even when a token is set.
export const CLAUDE_AUTH_ROUTING_ENV_KEYS = [
  ...CLAUDE_CLOUD_SWITCH_ENV_KEYS,
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_CUSTOM_HEADERS',
  'ANTHROPIC_VERTEX_PROJECT_ID',
  'ANTHROPIC_VERTEX_REGION',
  'ANTHROPIC_VERTEX_BASE_URL',
  'CLOUD_ML_REGION',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'GOOGLE_CLOUD_PROJECT',
  'GCLOUD_PROJECT',
  'CLOUDSDK_CORE_PROJECT',
  'CLAUDE_CODE_SKIP_VERTEX_AUTH',
  'CLAUDE_CODE_SKIP_BEDROCK_AUTH',
  'ANTHROPIC_BEDROCK_BASE_URL',
  'AWS_BEARER_TOKEN_BEDROCK',
  'AWS_REGION',
  'AWS_DEFAULT_REGION',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AWS_SHARED_CREDENTIALS_FILE',
  'AWS_CONFIG_FILE',
  'AWS_ROLE_ARN',
  'AWS_WEB_IDENTITY_TOKEN_FILE',
  'AWS_PROFILE',
  'ANTHROPIC_UNIX_SOCKET',
  'CLAUDE_CODE_SKIP_MANTLE_AUTH',
  'ANTHROPIC_BEDROCK_MANTLE_BASE_URL',
  'CLAUDE_CODE_SKIP_ANTHROPIC_AWS_AUTH',
  'ANTHROPIC_AWS_API_KEY',
  'ANTHROPIC_AWS_BASE_URL',
  'ANTHROPIC_AWS_WORKSPACE_ID',
  'CLAUDE_CODE_SKIP_ANTHROPIC_GOOGLE_CLOUD_AUTH',
  'ANTHROPIC_GOOGLE_CLOUD_BASE_URL',
  'ANTHROPIC_GOOGLE_CLOUD_PROJECT',
  'ANTHROPIC_GOOGLE_CLOUD_LOCATION',
  'ANTHROPIC_GOOGLE_CLOUD_WORKSPACE_ID',
  'CLAUDE_CODE_SKIP_FOUNDRY_AUTH',
  'ANTHROPIC_FOUNDRY_API_KEY',
  'ANTHROPIC_FOUNDRY_AUTH_TOKEN',
  'ANTHROPIC_FOUNDRY_BASE_URL',
  'ANTHROPIC_FOUNDRY_RESOURCE',
  'ANTHROPIC_PROFILE',
  'ANTHROPIC_FEDERATION_RULE_ID',
  'ANTHROPIC_ORGANIZATION_ID',
  'ANTHROPIC_WORKSPACE_ID',
] as const;

export const CLAUDE_AUTH_ISOLATION_ENV_KEYS = [
  ...CLAUDE_AUTH_ENV_KEYS,
  ...CLAUDE_AUTH_ROUTING_ENV_KEYS,
] as const;

type ClaudeRuntimeAuthSelection<ServiceId extends 'anthropic' | 'claude-subscription'> =
  | Readonly<{
      kind: 'profile';
      serviceId: ServiceId;
      profileId: string;
      credentialRevision: string;
    }>
  | Readonly<{
      kind: 'group';
      serviceId: ServiceId;
      groupId: string;
      activeProfileId: string;
      fallbackProfileId: string;
      generation: number;
      credentialRevision: string;
      policy?: unknown;
    }>;

export type ClaudeSubscriptionRuntimeAuthSelection = ClaudeRuntimeAuthSelection<'claude-subscription'>;

export const CLAUDE_RUNTIME_REFRESH_SECRET_ENV_KEYS = [
  'CLAUDE_CODE_OAUTH_REFRESH_TOKEN',
  'CLAUDE_CODE_OAUTH_SCOPES',
] as const satisfies readonly ClaudeAuthEnvKey[];

export const CLAUDE_CONFIG_ENV_KEYS = [
  'CLAUDE_CONFIG_DIR',
] as const;

const CLAUDE_RUNTIME_AUTH_ENV_KEYS = [
  ...CLAUDE_AUTH_ENV_KEYS,
  ...CLAUDE_CONFIG_ENV_KEYS,
] as const;

export type ClaudeRuntimeAuthEnvDiagnostic = Readonly<{
  presentAuthEnvKeys: string[];
  hasAnthropicApiKey: boolean;
  hasAnthropicAuthToken: boolean;
  hasAnthropicOauthToken: boolean;
  hasClaudeCodeOauthToken: boolean;
  hasClaudeCodeSetupToken: boolean;
  hasClaudeCodeOauthRefreshToken: boolean;
  hasClaudeCodeOauthScopes: boolean;
  hasClaudeConfigDir: boolean;
  hasHappierConnectedServiceSelections: boolean;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function hasNonBlankEnvValue(env: Readonly<Record<string, string | undefined>>, key: string): boolean {
  const value = env[key];
  return typeof value === 'string' && value.trim().length > 0;
}

function parseJsonArray(value: string | undefined): readonly unknown[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function readNonnegativeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : null;
}

function readClaudeRuntimeAuthSelection<ServiceId extends 'anthropic' | 'claude-subscription'>(
  value: unknown,
  serviceId: ServiceId,
): ClaudeRuntimeAuthSelection<ServiceId> | null {
  if (!isRecord(value) || readClaudeConnectedServiceRuntimeServiceId(value.serviceId) !== `happier.agent.claude/${serviceId}`) return null;
  const credentialRevision = readString(value.credentialRevision);
  if (!credentialRevision || !/^csr_[A-Za-z0-9_-]{22,64}$/u.test(credentialRevision)) return null;
  if (value.kind === 'profile') {
    const profileId = readString(value.profileId);
    return profileId ? {
      kind: 'profile',
      serviceId,
      profileId,
      credentialRevision,
    } : null;
  }
  if (value.kind !== 'group') return null;
  const groupId = readString(value.groupId);
  const activeProfileId = readString(value.activeProfileId);
  const fallbackProfileId = readString(value.fallbackProfileId);
  const generation = readNonnegativeInteger(value.generation);
  if (!groupId || !activeProfileId || !fallbackProfileId || generation === null) return null;
  return {
    kind: 'group',
    serviceId,
    groupId,
    activeProfileId,
    fallbackProfileId,
    generation,
    credentialRevision,
    ...(Object.prototype.hasOwnProperty.call(value, 'policy') ? { policy: value.policy } : {}),
  };
}

function readClaudeRuntimeAuthSelectionFromItems<ServiceId extends 'anthropic' | 'claude-subscription'>(
  items: readonly unknown[],
  serviceId: ServiceId,
): ClaudeRuntimeAuthSelection<ServiceId> | null {
  for (const item of items) {
    const selection = readClaudeRuntimeAuthSelection(item, serviceId);
    if (selection) return selection;
  }
  return null;
}

export function readClaudeSubscriptionRuntimeAuthSelectionFromEnv(
  env: Readonly<Record<string, string | undefined>> | null | undefined,
): ClaudeSubscriptionRuntimeAuthSelection | null {
  return readClaudeRuntimeAuthSelectionFromItems(parseJsonArray(env?.[CONNECTED_SERVICE_SELECTIONS_ENV_KEY]), 'claude-subscription');
}

/** Launch-only preference from the existing admitted selection transport, before subprocess isolation. */
export function readClaudePoolNativeWaitingPreferenceFromEnv(
  env: Readonly<Record<string, string | undefined>> | null | undefined,
): boolean | undefined {
  for (const item of parseJsonArray(env?.[CONNECTED_SERVICE_SELECTIONS_ENV_KEY])) {
    if (!isRecord(item) || item.kind !== 'group') continue;
    if (readClaudeConnectedServiceRuntimeServiceId(readString(item.serviceId)) === null) continue;
    return isRecord(item.policy) && item.policy.nativeUsageLimitContinuation === true;
  }
  return undefined;
}

function readClaudeConnectedServiceRuntimeServiceId(
  value: unknown,
): 'happier.agent.claude/claude-subscription' | 'happier.agent.claude/anthropic' | null {
  const serviceId = value;
  if (serviceId === 'claude-subscription' || serviceId === 'happier.agent.claude/claude-subscription') {
    return 'happier.agent.claude/claude-subscription';
  }
  return serviceId === 'anthropic' || serviceId === 'happier.agent.claude/anthropic'
    ? 'happier.agent.claude/anthropic' : null;
}

export function readClaudeConnectedServiceRuntimeServiceFromEnv(
  env: Readonly<Record<string, string | undefined>> | null | undefined,
): 'happier.agent.claude/claude-subscription' | 'happier.agent.claude/anthropic' | null {
  return readClaudeConnectedServiceRuntimeService(parseJsonArray(env?.[CONNECTED_SERVICE_SELECTIONS_ENV_KEY]));
}

function readClaudeConnectedServiceRuntimeService(
  items: readonly unknown[],
): ReturnType<typeof readClaudeConnectedServiceRuntimeServiceFromEnv> {
  let hasAnthropic = false;
  for (const item of items) {
    const serviceId = readClaudeConnectedServiceRuntimeServiceId(isRecord(item) ? readString(item.serviceId) : null);
    if (serviceId === 'happier.agent.claude/claude-subscription') return serviceId;
    if (serviceId === 'happier.agent.claude/anthropic') hasAnthropic = true;
  }
  return hasAnthropic ? 'happier.agent.claude/anthropic' : null;
}

function readMaterializedEnvKeys(
  env: Readonly<Record<string, string | undefined>>,
): Set<string> {
  const keys = new Set<string>();
  for (const item of parseJsonArray(env[CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY])) {
    const key = readString(item);
    if (key) keys.add(key);
  }
  return keys;
}

export function readClaudeLaunchAuth(env: Readonly<Record<string, string | undefined>>) {
  const items = parseJsonArray(env[CONNECTED_SERVICE_SELECTIONS_ENV_KEY]);
  const serviceId = readClaudeConnectedServiceRuntimeService(items);
  if (!serviceId) return { serviceId, selection: null, materialized: false };
  const apiKey = serviceId === 'happier.agent.claude/anthropic';
  const selection = readClaudeRuntimeAuthSelectionFromItems(items, apiKey ? 'anthropic' : 'claude-subscription');
  if (!selection) return { serviceId, selection, materialized: false };

  const { setupToken, oauth } = CLAUDE_SUBSCRIPTION_MATERIALIZATION_CONTRACT_V1;
  const keys = apiKey ? ['ANTHROPIC_API_KEY'] : [setupToken.environmentKey, oauth.accessTokenEnvironmentKey];
  const materializedKeys = readMaterializedEnvKeys(env);
  const materialized = keys.some(key => materializedKeys.has(key) && hasNonBlankEnvValue(env, key));
  return { serviceId, selection, materialized };
}

export function stripConnectedServiceRuntimeMetadata<T extends Record<string, string | undefined>>(env: T): T {
  delete env[CONNECTED_SERVICE_SELECTIONS_ENV_KEY];
  delete env[CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY];
  return env;
}

function resolveAllowedConnectedAuthEnvKeys(
  env: Readonly<Record<string, string | undefined>>,
): ReadonlySet<string> | null {
  const serviceId = readClaudeConnectedServiceRuntimeServiceFromEnv(env);
  if (!serviceId) return null;

  const serviceAllowedKeys: readonly ClaudeAuthEnvKey[] = serviceId === 'happier.agent.claude/anthropic'
    ? ['ANTHROPIC_API_KEY']
    : ['CLAUDE_CODE_OAUTH_TOKEN'];
  const materializedKeys = readMaterializedEnvKeys(env);
  if (materializedKeys.size === 0) return new Set(serviceAllowedKeys);

  return new Set(serviceAllowedKeys.filter((key) => materializedKeys.has(key)));
}

export function resolveClaudeRuntimeAuthEnvDiagnostic(
  env: Readonly<Record<string, string | undefined>>,
): ClaudeRuntimeAuthEnvDiagnostic {
  const presentAuthEnvKeys = CLAUDE_RUNTIME_AUTH_ENV_KEYS
    .filter((key) => hasNonBlankEnvValue(env, key));

  return {
    presentAuthEnvKeys,
    hasAnthropicApiKey: hasNonBlankEnvValue(env, 'ANTHROPIC_API_KEY'),
    hasAnthropicAuthToken: hasNonBlankEnvValue(env, 'ANTHROPIC_AUTH_TOKEN'),
    hasAnthropicOauthToken: hasNonBlankEnvValue(env, 'ANTHROPIC_OAUTH_TOKEN'),
    hasClaudeCodeOauthToken: hasNonBlankEnvValue(env, 'CLAUDE_CODE_OAUTH_TOKEN'),
    hasClaudeCodeSetupToken: hasNonBlankEnvValue(env, 'CLAUDE_CODE_SETUP_TOKEN'),
    hasClaudeCodeOauthRefreshToken: hasNonBlankEnvValue(env, 'CLAUDE_CODE_OAUTH_REFRESH_TOKEN'),
    hasClaudeCodeOauthScopes: hasNonBlankEnvValue(env, 'CLAUDE_CODE_OAUTH_SCOPES'),
    hasClaudeConfigDir: hasNonBlankEnvValue(env, 'CLAUDE_CONFIG_DIR'),
    hasHappierConnectedServiceSelections: hasNonBlankEnvValue(env, CONNECTED_SERVICE_SELECTIONS_ENV_KEY),
  };
}

export function isolateClaudeRuntimeAuthCredentials<T extends Record<string, string | undefined>>(env: T): T {
  const allowedConnectedAuthKeys = resolveAllowedConnectedAuthEnvKeys(env);
  const blockedKeys: readonly string[] = allowedConnectedAuthKeys
    ? CLAUDE_AUTH_ISOLATION_ENV_KEYS.filter((key) => !allowedConnectedAuthKeys.has(key))
    : CLAUDE_RUNTIME_REFRESH_SECRET_ENV_KEYS;
  if (process.platform === 'win32') {
    const blocked = new Set(blockedKeys);
    for (const key of Object.keys(env)) {
      if (blocked.has(key.toUpperCase())) delete env[key];
    }
  } else {
    for (const key of blockedKeys) delete env[key];
  }
  return env;
}

export function isolateClaudeRuntimeAuthEnv<T extends Record<string, string | undefined>>(env: T): T {
  return stripConnectedServiceRuntimeMetadata(isolateClaudeRuntimeAuthCredentials(env));
}
