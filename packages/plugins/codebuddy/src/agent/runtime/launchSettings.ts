import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord } from '@happier-dev/plugin-sdk';
import type { AgentSessionConfigurationSnapshot } from '@happier-dev/plugin-sdk/agents/runtime';
import { resolveConfiguredNativeHomePath } from '@happier-dev/plugin-sdk/fs';
import { CODEBUDDY_NATIVE_HOME } from '../externalSessions/source.js';

export const CODEBUDDY_PROVIDER_OWNED_ENV_KEYS = Object.freeze([
  'ACC_PRODUCT_CONFIG_V3', 'ACC_PRODUCT_CONFIG_PATH', 'CODEBUDDY_DISABLE_CUSTOM_MODELS_FILE',
  'CODEBUDDY_RESPONSES_STORE_ENABLED', 'CODEBUDDY_DISABLE_PRODUCT_CACHE', 'CODEBUDDY_CODE_MAX_OUTPUT_TOKENS',
  'CODEBUDDY_AUTH_TOKEN', 'CODEBUDDY_API_KEY', 'CODEBUDDY_BASE_URL', 'CODEBUDDY_CUSTOM_HEADERS',
] as const);

// Every variable that decides which account, key, address or model CodeBuddy uses.
const CODEBUDDY_SOURCE_VARIABLES: ReadonlySet<string> = new Set([
  ...CODEBUDDY_PROVIDER_OWNED_ENV_KEYS,
  'CODEBUDDY_INTERNET_ENVIRONMENT', CODEBUDDY_NATIVE_HOME.environmentKey,
  'CODEBUDDY_MODEL', 'CODEBUDDY_SMALL_FAST_MODEL', 'CODEBUDDY_BIG_SLOW_MODEL', 'CODEBUDDY_CODE_SUBAGENT_MODEL',
]);

/**
 * The person's saved variables for a start whose account or Provider Happier chose. Its `--settings` replace the saved
 * ones, and CodeBuddy writes `--settings` into its log, so these go to the process as variables.
 */
export function readCodeBuddySavedEnvironment(input: Readonly<{ cwd?: string; environment: NodeJS.ProcessEnv }>): Record<string, string> {
  // CodeBuddy 2.191.6 takes the whole `env` of the last settings that have one: local, then project, then the person's.
  const files = [...(input.cwd ? ['settings.local.json', 'settings.json'].map(name => join(input.cwd!, '.codebuddy', name)) : []),
    join(resolveConfiguredNativeHomePath(CODEBUDDY_NATIVE_HOME, input.environment), 'settings.json')];
  for (const file of files) {
    let settings: unknown;
    try { settings = JSON.parse(readFileSync(file, 'utf8')); } catch { continue; }
    if (isRecord(settings) && isRecord(settings.env)) {
      return Object.fromEntries(Object.entries(settings.env)
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && !CODEBUDDY_SOURCE_VARIABLES.has(entry[0])));
    }
  }
  return {};
}

// CodeBuddy's --settings overlay selects the Bash sandbox without changing
// its separately configured permission mode or saved settings.
export function codeBuddyNativeSandboxSettings(nativeSandbox: AgentSessionConfigurationSnapshot['nativeSandbox']) {
  return nativeSandbox === undefined ? {} : { sandbox: { enabled: nativeSandbox === 'on' } };
}
