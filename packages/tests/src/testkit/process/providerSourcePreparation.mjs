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

const CORE_SLOW_SOURCE_MODE = [
  'USE_CLI_SOURCE_ENTRYPOINT', 'USE_SERVER_SOURCE_ENTRYPOINT',
  'SKIP_CLI_SHARED_DEPS_BUILD', 'SKIP_SERVER_SHARED_DEPS_BUILD',
];

/**
 * Core-slow runs the CLI and server from source (P03 2026-12-14 r328): a
 * strict dist build of the whole workspace closure took ~50 minutes per fresh
 * checkout. The strict build stays an explicit opt-in: any variable a run sets
 * (for example `=0`), under either prefix, is kept. Returns only the defaults to add.
 */
export function resolveCoreSlowSourceModeDefaults(env) {
  return Object.fromEntries(CORE_SLOW_SOURCE_MODE
    .filter(name => env[`HAPPIER_E2E_PROVIDER_${name}`] === undefined && env[`HAPPY_E2E_PROVIDER_${name}`] === undefined)
    .map(name => [`HAPPIER_E2E_PROVIDER_${name}`, '1']));
}
