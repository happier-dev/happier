import { getProfileEnvironmentVariables, type AIBackendProfile } from '@happier-dev/protocol';

import { DEFAULT_ANTHROPIC_BASE_URL } from '@/backends/claude/models/fetchAnthropicModels';
import { readConnectedServiceMaterializedEnvKeysFromEnv } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { parseExplicitSpawnEnvKeysFromProcessEnv } from '@/daemon/spawn/spawnExplicitEnvKeysMarker';
import { readProfilesFromAccountSettings } from '@/settings/profiles/readProfilesFromAccountSettings';
import { resolveProfileForAgent } from '@/settings/profiles/resolveProfileForAgent';
import { expandEnvironmentVariables } from '@/utils/expandEnvVars';

import { CLAUDE_AUTH_ENV_KEYS } from './claudeAuthEnvKeys';

const ENDPOINT_KEY_ENV_KEYS = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY'] as const;
const ENDPOINT_ENV_KEYS = [
  'ANTHROPIC_BASE_URL', ...CLAUDE_AUTH_ENV_KEYS, 'ANTHROPIC_CUSTOM_HEADERS',
  // With one of these Claude can leave the address and key above. Its own list of them, up to 2.1.358.
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CODE_USE_MANTLE', 'CLAUDE_CODE_USE_ANTHROPIC_AWS',
  'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD', 'CLAUDE_CODE_USE_GATEWAY', 'CLAUDE_CODE_USE_GATEWAY_AUTH',
] as const;
/** A later Claude can bring another such switch, so every name of the family counts except those that only choose a tool or a file. */
const ENDPOINT_SWITCH = /^CLAUDE_CODE_USE_(?!(?:POWERSHELL_TOOL|NATIVE_FILE_SEARCH|COWORK_PLUGINS|CCR_V2)$)/;

/** `null`: no address, or Anthropic's own. */
export function normalizeExplicitBaseUrl(env: Readonly<NodeJS.ProcessEnv>): string | null | 'invalid' {
  const raw = env.ANTHROPIC_BASE_URL?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'invalid';
    const defaultOrigin = new URL(DEFAULT_ANTHROPIC_BASE_URL);
    if (
      parsed.origin === defaultOrigin.origin
      && (parsed.pathname === '' || parsed.pathname === '/')
      && parsed.search === ''
      && parsed.hash === ''
    ) {
      return null;
    }
    return parsed.toString();
  } catch {
    return 'invalid';
  }
}

/** Whether these variables name an address other than Anthropic's together with a key for it. */
export function hasClaudeEndpointWithKey(env: Readonly<NodeJS.ProcessEnv>): boolean {
  return normalizeExplicitBaseUrl(env) !== null && ENDPOINT_KEY_ENV_KEYS.some((key) => Boolean(env[key]?.trim()));
}

/** Whether the profile chosen for a start brings its own address and key, so that no connected account belongs to it. */
export function profileBringsClaudeEndpoint(params: Readonly<{
  profile: AIBackendProfile | null;
  accountSettings: Readonly<Record<string, unknown>> | null | undefined;
  environmentVariables?: Readonly<Record<string, string>>;
  processEnv: NodeJS.ProcessEnv;
}>): boolean {
  const savedSecrets = params.profile
    ? readProfilesFromAccountSettings(params.accountSettings ?? {}).secretBindingsByProfileId[params.profile.id]
    : undefined;
  const variables: Record<string, string> = {
    // The profile only names these keys. Without its required key the start ends and says which one is missing.
    ...Object.fromEntries((params.profile?.envVarRequirements ?? [])
      .filter(({ name, required }) => required === true || savedSecrets?.[name] || params.processEnv[name]?.trim())
      .map(({ name }) => [name, params.processEnv[name]?.trim() || `\${${name}}`])),
    ...(params.profile ? getProfileEnvironmentVariables(params.profile) : {}),
    ...params.environmentVariables,
  };
  return hasClaudeEndpointWithKey(expandEnvironmentVariables(
    variables, { ...params.processEnv, ...variables }, { warnOnUndefined: false },
  ));
}

export function spawnBringsClaudeEndpoint(params: Readonly<{
  profileId: string | undefined;
  environmentVariables: Readonly<Record<string, string>>;
  accountSettings: Readonly<Record<string, unknown>> | null | undefined;
  processEnv: NodeJS.ProcessEnv;
}>): boolean {
  let profile: AIBackendProfile | null = null;
  if (params.profileId) {
    try {
      profile = resolveProfileForAgent({
        agentId: 'claude', query: params.profileId,
        customProfiles: readProfilesFromAccountSettings(params.accountSettings ?? {}).customProfiles,
      });
    } catch {
      // The environment owner ends this start and names the profile.
    }
  }
  return profileBringsClaudeEndpoint({ ...params, profile });
}

/**
 * Address and key that this Session's profile brought, with an empty value for every other sign-in. `null` when the
 * profile has no address and key of its own. `launchSettingsEnv` is the `env` of the settings given with this start.
 */
export function readSessionClaudeEndpointEnv(
  env: NodeJS.ProcessEnv, launchSettingsEnv: object = {},
): Record<string, string> | null {
  // A connected account's own variables are marked as chosen too, but they aren't the profile's.
  const fromAccount = new Set(readConnectedServiceMaterializedEnvKeysFromEnv(env));
  const chosen = new Set(parseExplicitSpawnEnvKeysFromProcessEnv(env).filter((key) => !fromAccount.has(key)));
  const switches = Object.keys({ ...env, ...launchSettingsEnv }).filter((key) => ENDPOINT_SWITCH.test(key));
  const endpoint = Object.fromEntries([...ENDPOINT_ENV_KEYS, ...switches].map((key) => [key, chosen.has(key) ? env[key] ?? '' : '']));
  return hasClaudeEndpointWithKey(endpoint) ? endpoint : null;
}
