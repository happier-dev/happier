import { readFileSync } from 'node:fs';

import { isServerOnlyEnvName } from '@happier-dev/protocol/serverConfig/serverOnlyEnvironment';

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * Variables an operator names in the Server's sign-in provider configuration. Its `...Env` fields
 * (`clientSecretEnv`) each hold the name of a variable. A configuration the Server cannot read names none.
 */
function readSignInProviderVariableNames(env: Environment): ReadonlySet<string> {
  const read = (name: string) => Object.entries(env).find(([key]) => key.toUpperCase() === name)?.[1]?.trim();
  const path = read('AUTH_PROVIDERS_CONFIG_PATH');
  let providers: unknown;
  try {
    providers = JSON.parse(path ? readFileSync(path, 'utf8') : read('AUTH_PROVIDERS_CONFIG_JSON') || '[]');
  } catch {
    return new Set();
  }
  return new Set((Array.isArray(providers) ? providers : [])
    .flatMap((provider: unknown) => Object.entries(provider && typeof provider === 'object' ? provider : {}))
    .flatMap(([field, value]: [string, unknown]) => field.endsWith('Env') && typeof value === 'string' ? [value.trim().toUpperCase()] : []));
}

/** The environment for a daemon, or for any CLI command that can start one: without the Server's own settings. */
export function omitServerOnlyEnv(env: Environment): Record<string, string | undefined> {
  const providerVariables = readSignInProviderVariableNames(env);
  return Object.fromEntries(Object.entries(env)
    .filter(([name]) => !isServerOnlyEnvName(name) && !providerVariables.has(name.toUpperCase())));
}
