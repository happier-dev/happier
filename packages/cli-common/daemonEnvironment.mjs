// Plain JavaScript: Stack tooling started with plain Node loads this file as it is, without a package build.
import { readFileSync } from 'node:fs';

import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';

/**
 * Settings the Server declares that a daemon also reads, or that are ordinary names in a
 * person's own environment. Everything else the Server reads stays with the Server.
 */
export const DAEMON_SHARED_SERVER_ENV_NAMES = Object.freeze([
  // Which Home the daemon serves and how it reaches it.
  'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_CANONICAL_SERVER_URL', 'HAPPIER_WEBAPP_URL',
  'HAPPIER_IROH_RELAY_POLICY', 'HAPPIER_IROH_RELAY_URLS',
  'HAPPIER_TAILSCALE_SERVE_STATUS_TIMEOUT_MS',
  // Stack and release identity.
  'HAPPIER_STACK_STACK', 'HAPPIER_STACK_SHARED_DB_SOURCE_STACK',
  'HAPPIER_PUBLIC_RELEASE_CHANNEL', 'HAPPIER_GITHUB_REPO',
  'HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA', 'HAPPIER_DEV_GUEST_CLI_EXPORT',
  // Feature policy and diagnostics.
  'HAPPIER_FEATURE_POLICY_ENV', 'HAPPIER_EMBEDDED_POLICY_ENV',
  'HAPPIER_BUILD_FEATURES_ALLOW', 'HAPPIER_BUILD_FEATURES_DENY',
  'HAPPIER_LOG_LEVEL', 'HAPPIER_WEB_LATENCY_TRACE', 'DANGEROUSLY_LOG_TO_SERVER_FOR_AI_AUTO_DEBUGGING',
  // Public OAuth client ids and endpoints used to refresh connected accounts.
  'HAPPIER_CONNECTED_SERVICES_OPENAI_CODEX_OAUTH_CLIENT_ID', 'HAPPIER_CONNECTED_SERVICES_OPENAI_CODEX_OAUTH_TOKEN_URL',
  'HAPPIER_CONNECTED_SERVICES_CLAUDE_SUBSCRIPTION_OAUTH_CLIENT_ID', 'HAPPIER_CONNECTED_SERVICES_CLAUDE_SUBSCRIPTION_OAUTH_TOKEN_URL',
  // Settings of plugins that run in the daemon (SEO, telemetry).
  'HAPPIER_SEO_CRUX_API_KEY', 'HAPPIER_SEO_PSI_API_KEY', 'HAPPIER_ANALYTICS_RETENTION_DAYS',
  // Ordinary process names. Agents use the AWS names to reach Bedrock.
  'NODE_ENV', 'PORT', 'PUBLIC_URL', 'LOG_LEVEL', 'DO_NOT_TRACK', 'UV_THREADPOOL_SIZE',
  'AWS_REGION', 'AWS_ROLE_ARN', 'AWS_ROLE_SESSION_NAME', 'AWS_WEB_IDENTITY_TOKEN_FILE',
]);

/** Both processes read feature switches. */
const DAEMON_SHARED_PREFIX = 'HAPPIER_FEATURE_';

/** Server settings whose names the Protocol registry does not declare. */
const SERVER_ENV_NAMES = [
  'DIRECT_URL', 'PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK',
  'DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET', 'DISCORD_REDIRECT_URL',
  'POLAR_ACCESS_TOKEN', 'POLAR_SERVER', 'POLAR_WEBHOOK_SECRET', 'REVENUECAT_WEBHOOK_AUTH', 'AFFONSO_API_KEY',
  'VOICE_PROVIDER_USD_PER_MINUTE',
  'HAPPIER_CLOUD_BROKER_PIN_JSON',
  'HAPPIER_ANALYTICS_VISITOR_SALT_SECRET', 'HAPPIER_AUTOMATIONS__CONCURRENT_RUNS_MAX', 'HAPPIER_INGRESS__EVENTS_PER_MONTH_MAX',
  'HAPPIER_MACHINES__REGISTERED_PERSISTENT_MAX', 'HAPPIER_RUNS__CONCURRENT_INTERACTIVE_MAX', 'HAPPIER_SESSION_PINS__MAX',
  'HAPPIER_SEO_PSI_PROJECT_REQUESTS_PER_100_SECONDS', 'HAPPIER_SUPPORTER_PAYMENT_PROMPT_ENABLED', 'HAPPIER_TEAMS__MAX_MEMBERS',
  // The Stack's own managed Server infrastructure.
  'HAPPIER_SERVER_WAITS_FOR_ACTIVATION',
  'HAPPIER_STACK_PG_USER', 'HAPPIER_STACK_PG_PASSWORD', 'HAPPIER_STACK_PG_DATABASE',
  'HAPPIER_STACK_HANDY_MASTER_SECRET_FILE', 'HAPPIER_STACK_SHARED_DB_SOURCE_ENV_FILE', 'HAPPIER_STACK_REMOTE_SERVER_ENV_FILE',
];
const SERVER_ENV_PREFIXES = [
  'AUTH_RECOVERY_', 'AUTH_UI_', 'S3_', 'VOICE_BRIDGE_', 'VOICE_GLOBAL_',
  'HAPPIER_ALWAYS_ON_', 'HAPPIER_API_RATE_LIMIT', 'HAPPIER_ARTIFACT_', 'HAPPIER_AUTH_EMAIL_', 'HAPPIER_BACKUP_VAULT__',
  'HAPPIER_BILLING__', 'HAPPIER_COLLECTION_MAX_', 'HAPPIER_COMPUTE_', 'HAPPIER_COST_RATES__', 'HAPPIER_GROWTH_',
  'HAPPIER_HOSTED_ANALYTICS_', 'HAPPIER_PEER_MEDIATION_', 'HAPPIER_PLANS_', 'HAPPIER_PRIVATE_',
  'HAPPIER_PROVIDER_OFFERS__', 'HAPPIER_SERVER_AUTH_', 'HAPPIER_SERVER_RETENTION__', 'HAPPIER_SERVER_STORAGE_',
  'HAPPIER_SERVER_TRUST_PROXY', 'HAPPIER_SQL_TELEMETRY', 'HAPPIER_USAGE_', 'HAPPIER_VOICE_PACKS__',
];
/** The Server builds these names per API route. */
const SERVER_ROUTE_LIMIT_NAME = /^HAPPIER_[A-Z0-9_]+_RATE_LIMIT_(?:MAX|WINDOW)$/;

const shared = new Set(DAEMON_SHARED_SERVER_ENV_NAMES);
const serverNames = new Set([
  ...Object.values(SERVER_CONFIG).flatMap(({ key, aliases = [] }) => [key, ...aliases]),
  ...SERVER_ENV_NAMES,
]);

/** True for a setting that belongs to the Server alone. Windows names ignore case. */
export function isServerOnlyEnvName(name) {
  const key = name.toUpperCase();
  if (shared.has(key) || key.startsWith(DAEMON_SHARED_PREFIX)) return false;
  return serverNames.has(key) || SERVER_ROUTE_LIMIT_NAME.test(key) || SERVER_ENV_PREFIXES.some(prefix => key.startsWith(prefix));
}

/**
 * Variables an operator names in the Server's sign-in provider configuration. Its `...Env` fields
 * (`clientSecretEnv`) each hold the name of a variable. A configuration the Server cannot read names none.
 */
function readSignInProviderVariableNames(env) {
  const read = (name) => Object.entries(env).find(([key]) => key.toUpperCase() === name)?.[1]?.trim();
  const path = read('AUTH_PROVIDERS_CONFIG_PATH');
  let providers;
  try {
    providers = JSON.parse(path ? readFileSync(path, 'utf8') : read('AUTH_PROVIDERS_CONFIG_JSON') || '[]');
  } catch {
    return new Set();
  }
  return new Set((Array.isArray(providers) ? providers : [])
    .flatMap(provider => Object.entries(provider && typeof provider === 'object' ? provider : {}))
    .flatMap(([field, value]) => field.endsWith('Env') && typeof value === 'string' ? [value.trim().toUpperCase()] : []));
}

/** The environment for a daemon, or for any CLI command that can start one: without the Server's own settings. */
export function omitServerOnlyEnv(env) {
  const providerVariables = readSignInProviderVariableNames(env);
  return Object.fromEntries(Object.entries(env)
    .filter(([name]) => !isServerOnlyEnvName(name) && !providerVariables.has(name.toUpperCase())));
}
