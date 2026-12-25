import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord } from '@happier-dev/plugin-sdk';
import { matchSessionPermissionToolIdentifier, parseSessionPermissionToolIdentifier } from '@happier-dev/plugin-sdk/agents/runtime';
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

type CodeBuddySettingsScope = Readonly<{ cwd?: string; environment: NodeJS.ProcessEnv }>;

/** The person's saved settings, nearest first: local, then project, then their own. */
function* savedCodeBuddySettings(input: CodeBuddySettingsScope): Generator<Record<string, unknown>> {
  const files = [...(input.cwd ? ['settings.local.json', 'settings.json'].map(name => join(input.cwd!, '.codebuddy', name)) : []),
    join(resolveConfiguredNativeHomePath(CODEBUDDY_NATIVE_HOME, input.environment), 'settings.json')];
  for (const file of files) {
    let settings: unknown;
    try { settings = JSON.parse(readFileSync(file, 'utf8')); } catch { continue; }
    if (isRecord(settings)) yield settings;
  }
}

/**
 * The person's saved variables for a start whose account or Provider Happier chose. Its `--settings` replace the saved
 * ones, and CodeBuddy writes `--settings` into its log, so these go to the process as variables.
 */
export function readCodeBuddySavedEnvironment(input: CodeBuddySettingsScope): Record<string, string> {
  // CodeBuddy 2.191.6 takes the whole `env` of the last settings that have one.
  for (const settings of savedCodeBuddySettings(input)) {
    if (isRecord(settings.env)) {
      return Object.fromEntries(Object.entries(settings.env)
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && !CODEBUDDY_SOURCE_VARIABLES.has(entry[0])));
    }
  }
  return {};
}

const CODEBUDDY_CHANGING_TOOLS = ['Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit'];
const CODEBUDDY_WEB_TOOLS = ['WebFetch', 'WebSearch'];

/**
 * The person's own `allow` rules that Read only, Plan or a tool list leaves out. CodeBuddy 2.191.9 follows them
 * without asking in every mode, and only a `deny` rule goes before them.
 */
export function readCodeBuddyOverruledRules(
  configuration: AgentSessionConfigurationSnapshot | undefined, scope: CodeBuddySettingsScope,
): string[] {
  const permission = configuration?.permissionIntent.value;
  const readsOnly = permission === 'read-only' || permission === 'plan';
  const listed = configuration?.unlistedTools === 'deny' ? configuration.allowedTools ?? [] : undefined;
  if (!readsOnly && !listed) return [];
  const saved = [...savedCodeBuddySettings(scope)].flatMap(({ permissions }) =>
    isRecord(permissions) && Array.isArray(permissions.allow) ? permissions.allow : []);
  return [...new Set(saved.filter((rule): rule is string => {
    if (typeof rule !== 'string') return false;
    const { name } = parseSessionPermissionToolIdentifier(rule);
    if (CODEBUDDY_CHANGING_TOOLS.includes(name) && readsOnly) return true;
    return listed !== undefined && (name.startsWith('mcp__') || [...CODEBUDDY_CHANGING_TOOLS, ...CODEBUDDY_WEB_TOOLS].includes(name))
      && !listed.some(tool => tool === rule || matchSessionPermissionToolIdentifier(tool, name)?.kind === 'tool');
  }))];
}

// CodeBuddy's --settings overlay selects the Bash sandbox without changing its saved settings. Over ACP Happier sets the
// mode itself and gives the overruled rules: a saved `bypassPermissions` would still let MCP tools run unasked in Plan.
export function codeBuddyLaunchSettings({ nativeSandbox, overruledRules }: Readonly<{
  nativeSandbox?: AgentSessionConfigurationSnapshot['nativeSandbox']; overruledRules?: readonly string[];
}>) {
  return { ...(nativeSandbox === undefined ? {} : { sandbox: { enabled: nativeSandbox === 'on' } }),
    ...(overruledRules === undefined ? {} : { permissions: { defaultMode: 'default',
      ...(overruledRules.length === 0 ? {} : { deny: overruledRules }) } }) };
}
