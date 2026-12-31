function isEnabled(value) {
  return ['1', 'true', 'yes', 'y'].includes(String(value ?? '').trim().toLowerCase());
}

export function shouldUseCliSourceEntrypoint(env) {
  return isEnabled(env.HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT
    ?? env.HAPPY_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT);
}

export function shouldSkipServerSharedDepsBuild(env) {
  return isEnabled(env.HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD
    ?? env.HAPPY_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD);
}

const SERVER_SOURCE_MODE = ['USE_SERVER_SOURCE_ENTRYPOINT', 'SKIP_SERVER_SHARED_DEPS_BUILD'];

function sourceDefaults(env, names) {
  return Object.fromEntries(names
    .filter(name => env[`HAPPIER_E2E_PROVIDER_${name}`] === undefined && env[`HAPPY_E2E_PROVIDER_${name}`] === undefined)
    .map(name => [`HAPPIER_E2E_PROVIDER_${name}`, '1']));
}

function serverSourceSetting(env) {
  return env.HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT ?? env.HAPPY_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT;
}

export function shouldUseServerSourceEntrypoint(env) {
  return isEnabled(serverSourceSetting(env));
}

export function resolveServerSourceModeDefaults(env) {
  // A dist launch still needs the build unless its caller already prepared it.
  if (serverSourceSetting(env) !== undefined && !shouldUseServerSourceEntrypoint(env)) return {};
  return sourceDefaults(env, SERVER_SOURCE_MODE);
}

/**
 * The core journeys run the CLI and server from source: a
 * strict dist build of the whole workspace closure took ~50 minutes per fresh
 * checkout. The strict build stays an explicit opt-in: any variable a run sets
 * (for example `=0`), under either prefix, is kept. Returns only the defaults to add.
 */
export function resolveCoreSourceModeDefaults(env) {
  return { ...resolveServerSourceModeDefaults(env), ...sourceDefaults(env, ['USE_CLI_SOURCE_ENTRYPOINT', 'SKIP_CLI_SHARED_DEPS_BUILD']) };
}
