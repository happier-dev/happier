import { type RoleWorkspaceWritesV1 } from '@happier-dev/plugin-sdk/protocol';
import { formatMcpToolWireNameV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { expandHomePath, resolveHomeDirFromEnvironment } from '@happier-dev/plugin-sdk/fs';
import { projectSessionRuntimeFailureCause } from '@happier-dev/plugin-sdk/sessions';
import { CLAUDE_CLOUD_SWITCH_NAME, readClaudeSettingSourcesV2 } from '@happier-dev/plugin-sdk/agents';
import type { ClaudeSettingSourceV2 } from '../../protocol/remoteSettings.js';
import type { AgentLaunchEnvironment, AgentSessionConfigurationSnapshot, AgentSessionMcpToolPolicy, AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import { readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CLAUDE_MCP_DIRECT_HTTP_ENV_KEY } from '../mcp/materializeConfigArgs.js';
import { CLAUDE_DEFAULT_CLEANUP_PERIOD_DAYS } from '../../protocol/sessionRetention.js';
import { readClaudeCleanupPeriodDays } from '../settings/sessionRetention.js';
import { listClaudeManagedSettingsDropIns, readClaudeJsonFile, resolveClaudeProjectSettingsDirectories, resolveClaudeSettingsFiles } from '../settings/nativeSettingsFiles.js';
import { CLAUDE_CONFIG_DIR_ENV_KEYS, CLAUDE_NATIVE_CONFIG_DIR_ENV_KEY, resolveClaudeConfigDir, resolveClaudeConfigDirOverride } from '../environment.js';
import {
  isSessionPermissionShellToolName,
  matchSessionPermissionToolIdentifier,
  parseSessionPermissionToolIdentifier,
} from '@happier-dev/plugin-sdk/agents/runtime';

import {
  CLAUDE_REMOTE_AGENT_SETTINGS_DEFAULTS,
  parseClaudeRemoteAdvancedOptionsJson,
  type ClaudeRemoteAdvancedOptions,
} from '../../protocol/remoteSettings.js';
import { buildClaudeHookSettingsOverlay } from '../hooks/settings.js';
import { CLAUDE_PROVIDER_HELPER_ENV_KEYS, CLAUDE_PROVIDER_OWNED_ENV_KEYS } from '../providerBinding/adapter.js';
import { readClaudeOtherVendorSource } from './connectedAccountKeys.js';
import { readClaudePoolNativeWaitingPreferenceFromEnv } from '../auth/services/runtime/env.js';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import { CLAUDE_CODE_MODE_TOOL } from './codeModeEligibility.js';
import { CLAUDE_PROJECT_ID_MAX_LENGTH, resolveClaudeProjectScope, sanitizeClaudeProjectId } from '../projectScope.js';

type ClaudeProviderSettingsEnvKey = typeof CLAUDE_PROVIDER_OWNED_ENV_KEYS[number] | typeof CLAUDE_PROVIDER_HELPER_ENV_KEYS[number];
export type ClaudeProviderSettingsEnv = Readonly<Partial<Record<ClaudeProviderSettingsEnvKey, string>> & { [cloudSwitch: `CLAUDE_CODE_USE_${string}`]: string }>;

const CLAUDE_NATIVE_HISTORY_SETTING_KEY = 'claudeCodeIncludeInNativeHistory';
const CLAUDE_AGENT_TEAMS_SETTING_KEY = 'claudeCodeExperimentalAgentTeamsEnabled';
const CLAUDE_ADVANCED_OPTIONS_SETTING_KEY = 'claudeRemoteAdvancedOptionsJson';
const CLAUDE_AGENT_TEAMS_ENV_KEY = 'CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS';
const CLAUDE_PROMPT_SUGGESTION_ENV_KEY = 'CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION';
const CLAUDE_LOCAL_AUTH_USER_ENV_KEY = 'USER';
const CLAUDE_EXTERNAL_SANDBOX_ENV_KEY = 'IS_SANDBOX';
const CLAUDE_NATIVE_INHERITED_ENV_KEYS = [
  ...CLAUDE_CONFIG_DIR_ENV_KEYS,
  'HOME',
  'USERPROFILE',
  CLAUDE_LOCAL_AUTH_USER_ENV_KEY,
  CLAUDE_EXTERNAL_SANDBOX_ENV_KEY,
  CLAUDE_MCP_DIRECT_HTTP_ENV_KEY,
] as const;

type ClaudeSettingsReader = Readonly<{
  get?(key: string): unknown | Promise<unknown>;
  snapshot(): Promise<Readonly<{ values: Readonly<Record<string, unknown>> }>>;
}>;

export type ClaudeNativeToolPolicy = Pick<AgentSessionConfigurationSnapshot, 'allowedTools' | 'unlistedTools'>;

// Native spellings only: Session identity and scope interpretation are shared
// with the host matcher, not reimplemented by this adapter.
const CLAUDE_NATIVE_TOOL_SPELLINGS = new Map([
  'Agent', 'AskUserQuestion', 'Bash', 'Edit', 'EnterPlanMode', 'ExitPlanMode', 'Glob', 'Grep',
  'ListMcpResourcesTool', 'LS', 'MultiEdit', 'NotebookEdit', 'NotebookRead', 'Read', 'ReadMcpResourceTool',
  'SendMessage', 'Skill', 'Task', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskOutput', 'TaskStop', 'TaskUpdate',
  'TeamCreate', 'TeamDelete', 'TodoRead', 'TodoWrite', 'ToolSearch', 'WebFetch', 'WebSearch', 'Write',
].map(name => [name.toLowerCase(), name]));

function projectClaudeNativeToolRules(allowedTools: readonly string[], confined = false) {
  const builtins = new Set<string>();
  const rules: string[] = [];
  for (const rule of allowedTools) {
    const parsed = parseSessionPermissionToolIdentifier(rule);
    const normalizedName = parsed.name.toLowerCase();
    if (confined && normalizedName === CLAUDE_CODE_MODE_TOOL.toLowerCase()) continue;
    if (normalizedName.startsWith('mcp__')) {
      rules.push(rule);
      continue;
    }
    const name = isSessionPermissionShellToolName(parsed.name) ? 'Bash'
      : CLAUDE_NATIVE_TOOL_SPELLINGS.get(normalizedName) ?? parsed.name;
    const match = matchSessionPermissionToolIdentifier(rule, name);
    if (match) builtins.add(name);
    rules.push(!match ? rule : match.kind === 'tool' ? name : `${name}(${match.spec})`);
  }
  return { builtins: [...builtins], rules };
}

export function resolveClaudeControllerWorkspaceToolPolicy(toolNames: readonly string[]) {
  return {
    allowedTools: toolNames.map((toolName) => formatMcpToolWireNameV1('happier', toolName)),
    unlistedTools: 'deny' as const,
  };
}

/** Native availability only; argument/path decisions stay with the host permission owner. */
export function resolveClaudeNativeToolPolicyArgs(
  args: readonly string[],
  policy: ClaudeNativeToolPolicy,
): readonly string[] {
  if (policy.unlistedTools !== 'deny') {
    return policy.allowedTools === undefined ? args : [...args, '--allowedTools', projectClaudeNativeToolRules(policy.allowedTools).rules.join(',')];
  }
  const managedFlags = new Set(['--tools', '--allowedTools', '--allowed-tools', '--permission-mode',
    '--permission-prompt-tool', '--permission-prompts']);
  const booleanFlags = new Set(['--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', '--strict-mcp-config']);
  const confinedArgs: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const flag = arg.split('=', 1)[0];
    if (booleanFlags.has(flag)) continue;
    if (managedFlags.has(flag)) {
      if (!arg.includes('=')) {
        while (typeof args[index + 1] === 'string' && !args[index + 1].startsWith('-')) index += 1;
      }
      continue;
    }
    confinedArgs.push(arg);
  }
  // --tools is a native allow-only list of built-in names, including an empty list.
  // Preserve scoped arguments while using native names; PreToolUse enforces scope.
  const { builtins, rules } = projectClaudeNativeToolRules(policy.allowedTools ?? [], true);
  return [...confinedArgs, '--strict-mcp-config', '--tools', builtins.join(','), '--allowedTools', rules.join(','),
    '--permission-mode', 'dontAsk'];
}

export function resolveClaudeExternalSandboxEnv(
  env: Readonly<Record<string, string | undefined>>,
): Readonly<Record<string, string>> {
  return env[CLAUDE_EXTERNAL_SANDBOX_ENV_KEY] === '1'
    ? { [CLAUDE_EXTERNAL_SANDBOX_ENV_KEY]: '1' }
    : {};
}

function readHomeCleanupPeriodDays(home: string): Readonly<{ days: number | undefined }> | null {
  try {
    const settings: unknown = JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'));
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return null;
    const raw = (settings as Record<string, unknown>).cleanupPeriodDays;
    const days = readClaudeCleanupPeriodDays(raw);
    return raw !== undefined && days === undefined ? null : { days };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { days: undefined } : null;
  }
}

type SharedNativeProjects = Readonly<{ nativeHome: string; activeHome: string; path: string }>;

function resolveSharedNativeProjects(env: ClaudeLaunchSettingsOverlayInput['launchEnv']): SharedNativeProjects | null {
  const nativeHome = env?.[CLAUDE_NATIVE_CONFIG_DIR_ENV_KEY]?.trim();
  if (!nativeHome || !env) return null;
  const activeHome = resolveClaudeConfigDir(env);
  try {
    if (realpathSync(activeHome) === realpathSync(nativeHome)) return null;
    const path = realpathSync(join(nativeHome, 'projects'));
    return realpathSync(join(activeHome, 'projects')) === path ? { nativeHome, activeHome, path } : null;
  } catch {
    return null;
  }
}

function resolveSharedNativeTranscriptRetention(
  shared: SharedNativeProjects | null,
  proposedDays: number | undefined,
): number | undefined {
  if (!shared) return undefined;
  const { nativeHome, activeHome } = shared;
  try {
    if (realpathSync(join(activeHome, 'settings.json')) === realpathSync(join(nativeHome, 'settings.json'))) return undefined;
  } catch {
    // Missing settings files still represent separate user settings sources.
  }
  const native = readHomeCleanupPeriodDays(nativeHome);
  const active = readHomeCleanupPeriodDays(activeHome);
  if (!native || !active) return undefined;
  const sharedRetentionDays = Math.max(native.days ?? 0, active.days ?? 0);
  const launchRetentionDays = proposedDays ?? active.days ?? CLAUDE_DEFAULT_CLEANUP_PERIOD_DAYS;
  return sharedRetentionDays > launchRetentionDays ? sharedRetentionDays : undefined;
}

type ClaudeLaunchSettingsOverlayInput = Readonly<{
  nativeUsageLimitWaiting?: false;
  args: readonly string[];
  cwd?: string;
  interactionKind: 'interactive_terminal' | 'noninteractive_sdk';
  permissionMode: string | null;
  launchSettings: Readonly<Record<string, unknown>>;
  launchEnv?: Readonly<Record<string, string | undefined>>;
  idleCompaction?: AgentSessionOpenRequest['idleCompaction'];
  providerSettingsEnv?: ClaudeProviderSettingsEnv;
  skillOverrides?: Readonly<Record<string, 'off'>>;
  mcpToolPolicy?: Readonly<Record<string, AgentSessionMcpToolPolicy>>;
  workspaceWrites?: RoleWorkspaceWritesV1;
  nativeSandbox?: 'on' | 'off';
}> & ClaudeNativeToolPolicy;

const CLAUDE_MEMORY_LOCATION_ENV_KEYS = [
  'CLAUDE_COWORK_MEMORY_PATH_OVERRIDE', 'CLAUDE_CODE_REMOTE_MEMORY_DIR', 'CLAUDE_CODE_PROJECT_DIR_NAME',
];

async function resolveSharedNativeMemoryDirectory(
  shared: SharedNativeProjects,
  cwd: string,
  env: ClaudeLaunchSettingsOverlayInput['launchEnv'],
  warn?: (message: string) => void,
): Promise<string | undefined> {
  if (CLAUDE_MEMORY_LOCATION_ENV_KEYS.some(key => env?.[key])) return undefined;
  try {
    const { workspaceRoot, settingsRoot, memoryRoot } = await resolveClaudeProjectScope(cwd);
    const { user, project } = resolveClaudeSettingsFiles({
      configDir: shared.activeHome,
      projectDirectories: [...new Set([cwd, workspaceRoot, settingsRoot])],
      env: env ?? {},
    });
    for (const path of [user, ...project]) {
      const settings = await readClaudeJsonFile(path);
      if (settings && 'autoMemoryDirectory' in settings) return undefined;
    }
    const projectId = sanitizeClaudeProjectId(memoryRoot ?? settingsRoot);
    if (projectId.length <= CLAUDE_PROJECT_ID_MAX_LENGTH) return join(shared.path, projectId, 'memory');
    warn?.('Claude memory folder name is too long to infer safely; keeping Claude’s default.');
  } catch {
    warn?.('Could not confirm the shared Claude memory folder; keeping Claude’s default.');
  }
  return undefined;
}

export function resolveClaudeLaunchSettingsOverlayArgs(input: ClaudeLaunchSettingsOverlayInput): readonly string[] {
  return buildClaudeLaunchSettingsOverlayArgs(input, resolveSharedNativeProjects(input.launchEnv));
}

/** Real sessions can resolve memory asynchronously. Catalog and other preparation stay on the base overlay. */
export async function resolveClaudeSessionLaunchSettingsOverlayArgs(
  input: ClaudeLaunchSettingsOverlayInput,
  warn?: (message: string) => void,
): Promise<readonly string[]> {
  const shared = resolveSharedNativeProjects(input.launchEnv);
  const memory = shared && input.cwd && input.launchSettings.autoMemoryDirectory === undefined
    && (input.workspaceWrites === undefined || input.workspaceWrites === 'allow') && input.unlistedTools !== 'deny'
    ? await resolveSharedNativeMemoryDirectory(shared, input.cwd, input.launchEnv, warn)
    : undefined;
  return buildClaudeLaunchSettingsOverlayArgs(input, shared, memory);
}

function buildClaudeLaunchSettingsOverlayArgs(
  input: ClaudeLaunchSettingsOverlayInput,
  shared: SharedNativeProjects | null,
  memoryDirectory?: string,
): readonly string[] {
  const args = resolveClaudeNativeToolPolicyArgs(input.args, input);
  const roleAsks = input.workspaceWrites === 'ask';
  const nativeUsageLimitWaiting = input.nativeUsageLimitWaiting ?? readClaudePoolNativeWaitingPreferenceFromEnv(input.launchEnv);
  const mcpPolicies = Object.entries(input.mcpToolPolicy ?? {}).filter(([server]) => server !== 'happier');


  // Claude treats bypass selection and acknowledgement as distinct inputs. Happier's YOLO mode
  // is the user's explicit choice, so acknowledge it only in the trusted command-line settings
  // overlay. Never persist this key into project or account settings, and never apply it to SDK
  // protocols where Claude's ordinary permission/question handling remains authoritative.
  const launchSettings: Record<string, unknown> = {
    ...input.launchSettings,
    ...(nativeUsageLimitWaiting === undefined ? {} : { autoContinueAtUsageLimit: nativeUsageLimitWaiting }),
    ...(input.interactionKind === 'interactive_terminal' && input.idleCompaction
      ? { idleCompaction: input.idleCompaction.enabled } : {}),
    ...(input.unlistedTools !== 'deny' && input.interactionKind === 'interactive_terminal' && input.permissionMode === 'bypassPermissions'
      ? { skipDangerousModePermissionPrompt: true }
      : {}),
  };
  const argsWithoutSettings: string[] = [];
  let firstSettingsIndex: number | null = null;
  let existingSettingsValue: string | null = null;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--settings') {
      firstSettingsIndex ??= argsWithoutSettings.length;
      const value = args[index + 1];
      if (existingSettingsValue === null && typeof value === 'string') {
        existingSettingsValue = value;
      }
      if (typeof value === 'string') index += 1;
      continue;
    }
    if (arg.startsWith('--settings=')) {
      firstSettingsIndex ??= argsWithoutSettings.length;
      existingSettingsValue ??= arg.slice('--settings='.length);
      continue;
    }
    argsWithoutSettings.push(arg);
  }

  let baseSettings: Record<string, unknown> = {};
  let existingSettingsIsFile = false;
  if (existingSettingsValue !== null) {
    try {
      const inline = JSON.parse(existingSettingsValue) as unknown;
      if (inline && typeof inline === 'object' && !Array.isArray(inline)) {
        baseSettings = inline as Record<string, unknown>;
      } else {
        throw new Error('Claude inline settings are not an object');
      }
    } catch {
      existingSettingsIsFile = true;
      try {
        const fromFile = JSON.parse(readFileSync(resolve(input.cwd ?? '.', existingSettingsValue), 'utf8')) as unknown;
        if (!fromFile || typeof fromFile !== 'object' || Array.isArray(fromFile)) {
          throw new Error('Invalid Claude settings document');
        }
        baseSettings = fromFile as Record<string, unknown>;
      } catch (error) {
        throw Object.assign(new Error('Unable to read Claude launch settings', { cause: error }), {
          failureCause: projectSessionRuntimeFailureCause(error, 'client_start', 'agent.launch'),
        });
      }
    }
  }

  const mergedSettings: Record<string, unknown> = { ...baseSettings, ...launchSettings,
    // Command questions in plan mode come to Happier. The mode can change while Claude runs,
    // so every start with a chosen mode carries this.
    ...(input.permissionMode === null ? {} : { useAutoModeDuringPlan: false }) };
  if (input.nativeSandbox !== undefined || roleAsks) {
    const sandbox = mergedSettings.sandbox;
    mergedSettings.sandbox = {
      ...(sandbox && typeof sandbox === 'object' && !Array.isArray(sandbox) ? sandbox : {}),
      ...(input.nativeSandbox === undefined ? {} : { enabled: input.nativeSandbox === 'on' }),
      ...(roleAsks ? { autoAllowBashIfSandboxed: false } : {}),
    };
  }
  const sharedNativeRetention = resolveSharedNativeTranscriptRetention(
    shared, readClaudeCleanupPeriodDays(mergedSettings.cleanupPeriodDays),
  );
  // Memory inference alone must never convert the user's explicit settings file to inline JSON.
  const sharedNativeMemory = !existingSettingsIsFile && mergedSettings.autoMemoryDirectory === undefined
    ? memoryDirectory : undefined;
  if (input.interactionKind !== 'interactive_terminal' && input.permissionMode === null && input.workspaceWrites !== 'deny' && !roleAsks
    && input.nativeSandbox === undefined
    && input.providerSettingsEnv === undefined && input.unlistedTools !== 'deny'
    && Object.keys(input.skillOverrides ?? {}).length === 0 && mcpPolicies.length === 0
    && nativeUsageLimitWaiting === undefined && sharedNativeRetention === undefined && sharedNativeMemory === undefined) {
    if (existingSettingsValue === null) return args;
    argsWithoutSettings.splice(firstSettingsIndex ?? argsWithoutSettings.length, 0, '--settings', existingSettingsValue);
    return argsWithoutSettings;
  }
  if (sharedNativeRetention !== undefined) mergedSettings.cleanupPeriodDays = sharedNativeRetention;
  if (sharedNativeMemory !== undefined) mergedSettings.autoMemoryDirectory = sharedNativeMemory;
  const readSkillOverrides = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  if (baseSettings.skillOverrides !== undefined || launchSettings.skillOverrides !== undefined || Object.keys(input.skillOverrides ?? {}).length > 0) {
    mergedSettings.skillOverrides = { ...readSkillOverrides(baseSettings.skillOverrides),
      ...readSkillOverrides(launchSettings.skillOverrides), ...input.skillOverrides };
  }
  if (input.providerSettingsEnv !== undefined) {
    const existingEnv = mergedSettings.env && typeof mergedSettings.env === 'object' && !Array.isArray(mergedSettings.env)
      ? mergedSettings.env as Record<string, unknown> : {};
    // Claude settings.env overrides inherited process values. Protect the admitted
    // route and credentials in the existing private per-launch settings file.
    const ownedNames = new Set(Object.keys(input.providerSettingsEnv).map(name => name.toUpperCase()));
    const retainedEnv = Object.entries(existingEnv)
      .filter(([name]) => !ownedNames.has(name.toUpperCase()) && !CLAUDE_CLOUD_SWITCH_NAME.test(name));
    mergedSettings.env = { ...Object.fromEntries(retainedEnv), ...(input.interactionKind === 'interactive_terminal'
      ? projectTerminalProviderSettingsEnv(input.providerSettingsEnv) : input.providerSettingsEnv) };
    // The selected credential is the only one of this start, so no helper command. Claude 2.1.358 drops all of
    // these settings for null; empty works.
    mergedSettings.apiKeyHelper = '';
  }
  if (input.interactionKind === 'interactive_terminal' || input.workspaceWrites === 'deny' || roleAsks || input.unlistedTools === 'deny' || mcpPolicies.length > 0) {
    const basePermissions = baseSettings.permissions && typeof baseSettings.permissions === 'object' && !Array.isArray(baseSettings.permissions)
      ? baseSettings.permissions as Record<string, unknown> : {};
    const existingPermissions = mergedSettings.permissions;
    const permissions = existingPermissions && typeof existingPermissions === 'object' && !Array.isArray(existingPermissions)
      ? existingPermissions as Record<string, unknown>
      : {};
    const rules = (value: unknown) => Array.isArray(value) ? value.filter((rule): rule is string => typeof rule === 'string') : [];
    const existingAllow = [...rules(basePermissions.allow), ...rules(permissions.allow)]
      .filter(rule => !mcpPolicies.some(([server]) => rule === `mcp__${server}` || rule.startsWith(formatMcpToolWireNameV1(server, ''))));
    const mcpAsk: string[] = [];
    const mcpDeny: string[] = [];
    for (const [server, policy] of mcpPolicies) {
      // No live native rule replacement exists on this leaf. Keep Allow on the
      // host permission path, including detached Runs, so it cannot become stale.
      const hasExposedTools = Object.values(policy.tools).some(setting => setting === 'ask' || setting === 'allow');
      (policy.unlisted === 'deny' && !hasExposedTools ? mcpDeny : mcpAsk).push(formatMcpToolWireNameV1(server, '*'));
      for (const [tool, setting] of Object.entries(policy.tools)) {
        (setting === 'off' || setting === 'deny' ? mcpDeny : mcpAsk).push(formatMcpToolWireNameV1(server, tool));
      }
    }
    const writeTools = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash'];
    if (roleAsks) mcpAsk.push(...writeTools);
    const deny = [...rules(basePermissions.deny), ...rules(permissions.deny),
      ...(input.unlistedTools === 'deny' ? [CLAUDE_CODE_MODE_TOOL] : []),
      ...(input.workspaceWrites === 'deny' ? writeTools : []), ...mcpDeny];
    mergedSettings.permissions = {
      ...permissions,
      allow: input.unlistedTools === 'deny'
        ? projectClaudeNativeToolRules(input.allowedTools ?? [], true).rules
        : [...new Set([...existingAllow, ...(buildClaudeHookSettingsOverlay().permissions?.allow ?? [])])],
      ...(roleAsks ? { defaultMode: input.permissionMode ?? 'default', disableBypassPermissionsMode: 'disable', disableAutoMode: 'disable' } : {}),
      ...(input.unlistedTools === 'deny' ? { defaultMode: 'dontAsk', disableBypassPermissionsMode: 'disable' } : {}),
      ...(mcpAsk.length ? { ask: [...new Set([...rules(basePermissions.ask), ...rules(permissions.ask), ...mcpAsk])] } : {}),
      ...(deny.length ? { deny: [...new Set(deny)] } : {}),
    };
  }
  argsWithoutSettings.splice(
    firstSettingsIndex ?? argsWithoutSettings.length,
    0,
    '--settings',
    JSON.stringify(mergedSettings),
  );
  return argsWithoutSettings;
}

export function resolveClaudeNativeBaseLaunchEnvironment(input: Readonly<{
  launchEnvironment?: AgentLaunchEnvironment;
  processEnv?: Readonly<Record<string, string | undefined>>;
  exec?: Pick<ExecService, 'readEnvironment'>;
}>): Readonly<Record<string, string>> {
  const readEnvironment = input.exec?.readEnvironment;
  if (input.processEnv === undefined && input.exec && !readEnvironment) {
    throw new PluginError({ code: 'plugin_service_unavailable', message: 'Inherited Session environment is unavailable.' });
  }
  const processEnv = input.processEnv ?? readEnvironment?.(CLAUDE_NATIVE_INHERITED_ENV_KEYS) ?? process.env;
  const values = { ...(input.launchEnvironment?.values ?? {}) };
  const unset = input.launchEnvironment?.unset ?? [];
  const [nativeConfigKey, happierConfigKey] = CLAUDE_CONFIG_DIR_ENV_KEYS;
  if (unset.includes(nativeConfigKey)) {
    // The legacy selector reaches Claude only through its native key.
    delete values[nativeConfigKey];
    delete values[happierConfigKey];
  } else {
    const configDir = resolveClaudeConfigDirOverride(values) ?? resolveClaudeConfigDirOverride({
      [nativeConfigKey]: processEnv[nativeConfigKey],
      [happierConfigKey]: unset.includes(happierConfigKey) ? undefined : processEnv[happierConfigKey],
    });
    if (configDir) {
      values[nativeConfigKey] = expandHomePath(configDir, resolveHomeDirFromEnvironment({ ...processEnv, ...values }));
    }
  }
  if (
    values[CLAUDE_LOCAL_AUTH_USER_ENV_KEY] === undefined
    && !unset.includes(CLAUDE_LOCAL_AUTH_USER_ENV_KEY)
  ) {
    const user = processEnv[CLAUDE_LOCAL_AUTH_USER_ENV_KEY]?.trim();
    if (user) values[CLAUDE_LOCAL_AUTH_USER_ENV_KEY] = user;
  }
  if (
    values[CLAUDE_EXTERNAL_SANDBOX_ENV_KEY] === undefined
    && !unset.includes(CLAUDE_EXTERNAL_SANDBOX_ENV_KEY)
  ) {
    Object.assign(values, resolveClaudeExternalSandboxEnv(processEnv));
  }
  const byAddress = processEnv[CLAUDE_MCP_DIRECT_HTTP_ENV_KEY];
  if (byAddress && values[CLAUDE_MCP_DIRECT_HTTP_ENV_KEY] === undefined && !unset.includes(CLAUDE_MCP_DIRECT_HTTP_ENV_KEY)) {
    values[CLAUDE_MCP_DIRECT_HTTP_ENV_KEY] = byAddress;
  }
  return values;
}

export function resolveClaudeUnifiedTerminalLaunchEnvironment(
  launchEnv: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  return {
    ...launchEnv,
    // Claude suggestions look like composer input but are not user-authored drafts. Preserve the
    // unified draft guard's fail-closed protection by removing that ambiguity at process launch.
    [CLAUDE_PROMPT_SUGGESTION_ENV_KEY]: 'false',
  };
}

export function buildClaudeSettingSourcesArgs(sources: readonly ClaudeSettingSourceV2[] | undefined): string[] {
  return sources === undefined ? [] : ['--setting-sources', sources.join(',')];
}

// Network settings Claude 2.1.358 filters when the host manages the provider.
const CLAUDE_MANAGED_GATEWAY_NETWORK_ENV_KEYS = new Set([
  'HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy',
  'CLAUDE_CODE_PROXY_RESOLVES_HOSTS', 'NODE_EXTRA_CA_CERTS', 'NODE_TLS_REJECT_UNAUTHORIZED', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
  'CLAUDE_CODE_CERT_STORE', 'CLAUDE_CODE_CLIENT_CERT', 'CLAUDE_CODE_CLIENT_KEY', 'CLAUDE_CODE_CLIENT_KEY_PASSPHRASE',
]);

async function readClaudeProviderLaunchOverlays(
  launchEnv: Readonly<Record<string, string | undefined>>,
  source: NonNullable<ReturnType<typeof readClaudeOtherVendorSource>>,
  cwd: string | undefined,
  gatewaySettingSources?: readonly ClaudeSettingSourceV2[],
): Promise<{ providerSettingsEnv: ClaudeProviderSettingsEnv; gatewayNetworkEnv: Readonly<Record<string, string>> }> {
  // Claude reads settings from its starting directory as well as the repository root.
  const projectDirectories = cwd ? [cwd, ...await resolveClaudeProjectSettingsDirectories(cwd).catch(() => [])] : [];
  const { user, project, managed } = resolveClaudeSettingsFiles({
    configDir: resolveClaudeConfigDir(launchEnv), projectDirectories, env: process.env,
  });
  const readSettingsEnv = async (path: string) => {
    const settings = await readClaudeJsonFile(path).catch(() => null);
    const env = settings?.env;
    return env && typeof env === 'object' && !Array.isArray(env) ? Object.entries(env as Record<string, unknown>) : [];
  };
  const [userEnv, projectEnvs, managedEnv, dropInEnvs] = await Promise.all([
    readSettingsEnv(user),
    Promise.all(project.map(readSettingsEnv)),
    readSettingsEnv(managed.settingsFile),
    gatewaySettingSources === undefined ? [] : listClaudeManagedSettingsDropIns(managed.dropInsDir)
      .catch(() => []).then(files => Promise.all(files.map(readSettingsEnv))),
  ]);
  const providerSettingsEnv: Record<string, string> = {};
  const settingEntries = [userEnv, ...projectEnvs, managedEnv, ...dropInEnvs].flat();
  for (const name of [...Object.keys(launchEnv), ...settingEntries.map(([key]) => key)]) {
    if (CLAUDE_CLOUD_SWITCH_NAME.test(name)) providerSettingsEnv[name] = '';
  }
  for (const key of CLAUDE_PROVIDER_OWNED_ENV_KEYS) {
    // An empty value suppresses a competing credential or route from native settings.
    providerSettingsEnv[key] = launchEnv[key] ?? '';
  }
  if (source.pinsHelperModels) {
    for (const key of CLAUDE_PROVIDER_HELPER_ENV_KEYS) {
      const value = launchEnv[key];
      if (typeof value === 'string') providerSettingsEnv[key] = value;
    }
  }
  const gatewayNetworkEnv: Record<string, string> = {};
  if (gatewaySettingSources !== undefined) {
    // Managed files apply after user settings, which override matching environment variables.
    // Project settings stay in Claude's own trust and settings flow.
    const networkEntries = [gatewaySettingSources.includes('user') ? userEnv : [], managedEnv, ...dropInEnvs].flat();
    for (const [name, value] of networkEntries) {
      if (CLAUDE_MANAGED_GATEWAY_NETWORK_ENV_KEYS.has(name) && typeof value === 'string') gatewayNetworkEnv[name] = value;
    }
  }
  return { providerSettingsEnv, gatewayNetworkEnv };
}

/** The settings of every Claude start on a connected address: that address with its own credential. */
export async function readClaudeProviderSettingsEnv(
  launchEnv: Readonly<Record<string, string | undefined>>,
  source: NonNullable<ReturnType<typeof readClaudeOtherVendorSource>>,
  cwd: string | undefined,
): Promise<ClaudeProviderSettingsEnv> {
  return (await readClaudeProviderLaunchOverlays(launchEnv, source, cwd)).providerSettingsEnv;
}

/**
 * In the terminal Claude asks before it uses ANTHROPIC_API_KEY, but uses a token at once. The key was already chosen
 * in Happier, so it goes as the token and in its own header, as Claude itself sends the key of a helper command.
 */
function projectTerminalProviderSettingsEnv(settingsEnv: ClaudeProviderSettingsEnv): ClaudeProviderSettingsEnv {
  const key = settingsEnv.ANTHROPIC_API_KEY;
  return !key ? settingsEnv : { ...settingsEnv, ANTHROPIC_API_KEY: '',
    // A connection with a second credential already uses the token for that one.
    ANTHROPIC_AUTH_TOKEN: settingsEnv.ANTHROPIC_AUTH_TOKEN || key,
    ANTHROPIC_CUSTOM_HEADERS: [settingsEnv.ANTHROPIC_CUSTOM_HEADERS, `x-api-key: ${key}`].filter(Boolean).join('\n') };
}

/**
 * The host puts a gateway's key into the environment when the process starts; until then every value here is a
 * stand-in, also the one in the settings file. With this switch Claude (2.1.358) takes address, key and cloud
 * switches from its environment only, so the cloud switches turned off in the settings are turned off there too.
 */
function projectManagedGatewayEnv(settingsEnv: ClaudeProviderSettingsEnv): Readonly<Record<string, string>> {
  return { ...Object.fromEntries(Object.keys(settingsEnv).filter(name => CLAUDE_CLOUD_SWITCH_NAME.test(name)).map(name => [name, ''])),
    CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1' };
}

/** The gateway runs on this computer, so a proxy the person set never gets its requests. */
function projectGatewayProxyExclusion(env: Readonly<Record<string, string | undefined>>): Readonly<Record<string, string>> {
  const names = [env.NO_PROXY, env.no_proxy].flatMap(value => value?.split(/[\s,]+/).filter(Boolean) ?? []);
  if (names.includes('*')) return { NO_PROXY: '*', no_proxy: '*' };
  const noProxy = [...new Set([...names, '127.0.0.1'])].join(',');
  return { NO_PROXY: noProxy, no_proxy: noProxy };
}

export async function resolveClaudeNativeLaunchSettings(input: Readonly<{
  settings: ClaudeSettingsReader;
  launchEnv: Readonly<Record<string, string>>;
  includeAdvancedOptions: boolean;
  idleCompaction?: AgentSessionOpenRequest['idleCompaction'];
  request?: Parameters<typeof readClaudeOtherVendorSource>[0] & Readonly<{ cwd?: string }>;
}>): Promise<Readonly<{
  launchEnv: Readonly<Record<string, string>>;
  advancedOptions: ClaudeRemoteAdvancedOptions;
  localPermissionBridgeTimeoutSeconds?: number;
  settingSources: readonly ClaudeSettingSourceV2[];
  providerSettingsEnv?: ClaudeProviderSettingsEnv;
}>> {
  const settingsSnapshot = await input.settings.snapshot();
  const agentTeamsEnabled = settingsSnapshot.values[CLAUDE_AGENT_TEAMS_SETTING_KEY];
  const nativeHistorySetting = settingsSnapshot.values[CLAUDE_NATIVE_HISTORY_SETTING_KEY];
  const advancedOptionsJson = input.includeAdvancedOptions
    ? settingsSnapshot.values[CLAUDE_ADVANCED_OPTIONS_SETTING_KEY]
    : null;
  const maxThinkingTokens = input.includeAdvancedOptions
    ? settingsSnapshot.values.claudeRemoteMaxThinkingTokens
    : undefined;
  const localPermissionSeconds = settingsSnapshot.values.claudeLocalPermissionBridgeTimeoutSeconds;
  const localPermissionBridgeTimeoutSeconds = settingsSnapshot.values.claudeLocalPermissionBridgeWaitIndefinitely === false
    ? typeof localPermissionSeconds === 'number' ? localPermissionSeconds
      : CLAUDE_REMOTE_AGENT_SETTINGS_DEFAULTS.claudeLocalPermissionBridgeTimeoutSeconds
    : undefined;
  const includeInNativeHistory = typeof nativeHistorySetting === 'boolean'
    ? nativeHistorySetting
    : CLAUDE_REMOTE_AGENT_SETTINGS_DEFAULTS[CLAUDE_NATIVE_HISTORY_SETTING_KEY];
  const otherVendor = input.request ? readClaudeOtherVendorSource(input.request) : null;
  const usesManagedGateway = input.request?.providerBinding?.upstream.normalizedUrl === null;
  const settingSources = readClaudeSettingSourcesV2(CLAUDE_REMOTE_AGENT_SETTINGS_DEFAULTS, settingsSnapshot.values);
  const provider = otherVendor && await readClaudeProviderLaunchOverlays(
    input.launchEnv, otherVendor, input.request?.cwd, usesManagedGateway ? settingSources : undefined,
  );
  return {
    ...(provider ? { providerSettingsEnv: provider.providerSettingsEnv } : {}),
    ...(localPermissionBridgeTimeoutSeconds === undefined ? {} : { localPermissionBridgeTimeoutSeconds }),
    launchEnv: {
      ...input.launchEnv,
      ...(provider && usesManagedGateway ? { ...provider.gatewayNetworkEnv,
        ...projectGatewayProxyExclusion({ ...process.env, ...input.launchEnv, ...provider.gatewayNetworkEnv }),
        ...projectManagedGatewayEnv(provider.providerSettingsEnv) } : {}),
      ...(input.idleCompaction?.minContextTokens === undefined ? {} : {
        CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: String(input.idleCompaction.minContextTokens),
      }),
      ...(agentTeamsEnabled === true ? { [CLAUDE_AGENT_TEAMS_ENV_KEY]: '1' } : {}),
      // Claude Code honors this budget on fixed-thinking models and keeps adaptive thinking on supported models.
      ...(typeof maxThinkingTokens === 'number' && Number.isInteger(maxThinkingTokens) && maxThinkingTokens > 0
        ? { MAX_THINKING_TOKENS: String(maxThinkingTokens) } : {}),
      // Claude Code 2.1.283/2.1.296 rewrite cli to sdk-cli; happier remains distinct.
      ...(includeInNativeHistory ? { CLAUDE_CODE_ENTRYPOINT: 'happier' } : {}),
    },
    settingSources,
    advancedOptions: input.includeAdvancedOptions
      ? parseClaudeRemoteAdvancedOptionsJson(advancedOptionsJson)
      : {},
  };
}
