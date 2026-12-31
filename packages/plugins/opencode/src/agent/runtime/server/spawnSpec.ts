import { type RoleWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import type { ManagedServiceSpec } from '@happier-dev/plugin-sdk/managed-services';
import { AGENT_SESSION_MCP_CONTEXT_FILE_ENV, isWindowsSystemEnvKey, OPEN_CODE_STYLE_CONTINUE_AFTER_REJECT_CONFIG, resolveOpenCodeStylePermissions } from '@happier-dev/plugin-sdk/agents/runtime';
import { OPEN_CODE_REQUEST_AUTH_PROVIDERS } from '../../auth/services/purposes.js';
import { resolveOpenCodeRequestAuthPluginPath, resolveOpenCodeRequestAuthV2PluginDir, resolveOpenCodeRequestAuthV2PluginSourcePath } from '../../auth/services/requestAuth/assets.js';

import { OPENCODE_SERVER_PASSWORD_ENV_KEY } from './endpoint.js';
import { buildOpenCodePermissionEnv } from '../../permissions/policy.js';
import {
  OPENCODE_CONFIG_CONTENT_ENV_KEY,
  OPENCODE_PROVIDER_OWNED_ENV_KEYS,
} from '../../providerBinding/adapter.js';
import {
  OPEN_CODE_REQUEST_AUTH_CAPABILITY_PATH_ENV,
} from '../../auth/services/requestAuth/env.js';
import type { OpenCodeSystemToolId } from '../../systemTool.js';
import { OPEN_CODE_MANAGED_SERVER_STARTUP_TIMEOUT_MS } from './timeoutPolicy.js';
import {
  OPEN_CODE_V2_HEALTH_PROBE,
  OPEN_CODE_V2_INFO_PATH,
  OPEN_CODE_V2_INFO_PROBE,
  openCodeServerHealthPath,
  type OpenCodeServerDialect,
} from './dialect.js';
import {
  mergeOpenCodeConfigContent,
  readOpenCodeConfigPart,
  type OpenCodeConfigPart,
} from './opencodeConfigContent.js';

/**
 * The complete ambient environment an owned `opencode serve` child may inherit.
 * The host replaces rather than merges the child environment, so this list is
 * the whole inheritance. `PATH` is the command lookup the host composed for
 * this Session's native launch; without it the server's shell tool cannot find
 * ordinary commands. The Session's context file tells a `happier` command in
 * that shell which Session it belongs to.
 *
 * `XDG_DATA_HOME` and `OPENCODE_DB` are deliberately absent and must stay
 * absent: OpenCode resolves its data root as
 * `(XDG_DATA_HOME ?? os.homedir() + '/.local/share') + '/opencode'` and its
 * database as `<data root>/opencode.db`. Forwarding or synthesizing either key
 * — for instance toward plugin storage, by analogy with the managed Provider
 * filesystem roots — repoints the server at an empty database, and every read
 * silently returns zero sessions instead of the user's corpus.
 *
 * On Windows the child also keeps the system folders (`SystemRoot`, `ComSpec`,
 * `PATHEXT`, `windir`, …) and its temp folders, without which shells and child
 * programs cannot start. `USERPROFILE` is the Windows home and is excluded like
 * `HOME`.
 */
export const OPENCODE_CHILD_LAUNCH_ENV_KEYS = Object.freeze([
  ...OPENCODE_PROVIDER_OWNED_ENV_KEYS,
  'PATH',
  'XDG_CONFIG_HOME',
  AGENT_SESSION_MCP_CONTEXT_FILE_ENV,
  OPEN_CODE_REQUEST_AUTH_CAPABILITY_PATH_ENV,
] as const);

/**
 * Environment keys that would repoint the owned server away from the user's
 * OpenCode data root. Exported so the negative requirement is assertable rather
 * than only documented.
 */
export const OPENCODE_DATA_ROOT_OVERRIDE_ENV_KEYS = Object.freeze([
  'XDG_DATA_HOME',
  'OPENCODE_DB',
  'HOME',
  'USERPROFILE',
] as const);

const OPENCODE_WINDOWS_TEMP_ENV_KEYS: ReadonlySet<string> = new Set(['TEMP', 'TMP']);

/** Windows system and temp folders, in the launch's own spelling. */
function readWindowsChildEntries(env: Readonly<Record<string, string>> | undefined): [string, string][] {
  if (process.platform !== 'win32') return [];
  return Object.entries(env ?? {}).filter(([name]) => (
    isWindowsSystemEnvKey(name, 'win32') || OPENCODE_WINDOWS_TEMP_ENV_KEYS.has(name.toUpperCase())
  ));
}

/** Windows environment names are case-insensitive; a launch may carry `Path`. */
function readInheritedEntry(
  env: Readonly<Record<string, string>> | undefined,
  key: string,
): [string, string][] {
  if (typeof env?.[key] === 'string') return [[key, env[key]]];
  if (process.platform !== 'win32') return [];
  const entry = Object.entries(env ?? {}).find(([name]) => name.toUpperCase() === key.toUpperCase());
  return entry ? [entry] : [];
}

export function buildOpenCodeConfigLaunchEnvironment(
  env: Readonly<Record<string, string>> | undefined,
  configParts: readonly OpenCodeConfigPart[] = [],
): Readonly<Record<string, string>> {
  const { [OPENCODE_CONFIG_CONTENT_ENV_KEY]: baseContent, ...values } = env ?? {};
  const parts = [
    ...(baseContent === undefined ? [] : [readOpenCodeConfigPart(baseContent)]),
    ...configParts,
  ];
  return Object.freeze({
    ...values,
    ...(parts.length === 0 ? {} : { [OPENCODE_CONFIG_CONTENT_ENV_KEY]: mergeOpenCodeConfigContent(parts) }),
  });
}

export function buildOpenCodeManagedLaunchEnvironment(
  env: Readonly<Record<string, string>> | undefined,
  permissionMode: string | null | undefined,
  configParts: readonly OpenCodeConfigPart[] = [],
  additionalEnv?: Readonly<Record<string, string>>,
  workspaceWrites?: RoleWorkspaceWritesV1,
  policyConfigParts: readonly OpenCodeConfigPart[] = [],
): Readonly<Record<string, string>> {
  const { [OPENCODE_CONFIG_CONTENT_ENV_KEY]: additionalContent, ...additionalValues } = additionalEnv ?? {};
  const permissionEnv = buildOpenCodePermissionEnv(permissionMode, workspaceWrites);
  return buildOpenCodeConfigLaunchEnvironment({
    ...Object.fromEntries(readWindowsChildEntries(env)),
    ...Object.fromEntries(OPENCODE_CHILD_LAUNCH_ENV_KEYS.flatMap((key) => readInheritedEntry(env, key))),
    ...permissionEnv,
    ...additionalValues,
    ...((workspaceWrites === 'deny' || workspaceWrites === 'ask') ? permissionEnv : {}),
  }, [
    ...configParts,
    ...(additionalContent === undefined ? [] : [readOpenCodeConfigPart(additionalContent)]),
    ...policyConfigParts,
    ...((workspaceWrites === 'deny' || workspaceWrites === 'ask') ? [{ permission: resolveOpenCodeStylePermissions(permissionMode, workspaceWrites) }] : []),
  ]);
}

/**
 * The one owned-`opencode serve` specification. It carries no Session identity
 * and no open request: a spawned server is a data-root-scoped process, so the
 * Session runtime and the External Sessions browse surface describe the same
 * process the same way and cannot drift apart.
 *
 * The executable resolution supplies the dialect and preferred health path.
 * Both V2 response shapes are valid regardless of the executable's name.
 */
export function buildOpenCodeManagedServerSpawnSpec(params: Readonly<{
  id: string;
  dialect: OpenCodeServerDialect;
  healthPath?: string;
  systemToolId: OpenCodeSystemToolId;
  env?: Readonly<Record<string, string>>;
  permissionMode?: string | null;
  workspaceWrites?: RoleWorkspaceWritesV1;
  configParts?: readonly OpenCodeConfigPart[];
  /** Config this host generated to enforce its own policy; never user or Provider input. */
  policyConfigParts?: readonly OpenCodeConfigPart[];
  additionalEnv?: Readonly<Record<string, string>>;
  durableLog?: boolean;
}>): ManagedServiceSpec {
  const env = buildOpenCodeManagedLaunchEnvironment(params.env, params.permissionMode,
    // OpenCode 1 refuses every waiting call with the one a person rejected and would end the turn. A person's own content stays as it is.
    [...(params.dialect === 'v1' && params.env?.[OPENCODE_CONFIG_CONTENT_ENV_KEY] === undefined ? [OPEN_CODE_STYLE_CONTINUE_AFTER_REJECT_CONFIG] : []),
      ...params.configParts ?? []], params.additionalEnv, params.workspaceWrites, params.policyConfigParts);
  // Only this composition can tell generated policy from admitted Provider or
  // raw config. One such input makes the whole value Provider input again.
  const configIsHostPolicy = env[OPENCODE_CONFIG_CONTENT_ENV_KEY] !== undefined
    && params.env?.[OPENCODE_CONFIG_CONTENT_ENV_KEY] === undefined
    && params.additionalEnv?.[OPENCODE_CONFIG_CONTENT_ENV_KEY] === undefined
    && !params.configParts?.length;
  const configHome = env.XDG_CONFIG_HOME;
  const plugins = env[OPENCODE_CONFIG_CONTENT_ENV_KEY] === undefined ? undefined
    : readOpenCodeConfigPart(env[OPENCODE_CONFIG_CONTENT_ENV_KEY]).plugins;
  // Materialization owns these generated plugin paths. Declare the source file
  // used by the selected native dialect; the native file owner alone admits it.
  const requiredFiles = configHome && Array.isArray(plugins)
    ? OPEN_CODE_REQUEST_AUTH_PROVIDERS.filter(provider => plugins.includes(resolveOpenCodeRequestAuthV2PluginDir(configHome, provider)))
      .map(provider => params.dialect === 'v1' ? resolveOpenCodeRequestAuthPluginPath(configHome, provider)
        : resolveOpenCodeRequestAuthV2PluginSourcePath(configHome, provider))
    : [];
  const healthPath = params.healthPath ?? openCodeServerHealthPath(params.dialect);
  return {
    id: params.id,
    mode: {
      kind: 'spawn',
      launch: {
        executable: {
          kind: 'systemTool',
          id: params.systemToolId,
        },
        args: [
          'serve',
          '--hostname',
          '127.0.0.1',
        ],
        cwd: { root: 'workspace', relativePath: '' },
        env,
        ...(configIsHostPolicy ? { hostPolicyEnvKeys: [OPENCODE_CONFIG_CONTENT_ENV_KEY] } : {}),
        requiredFiles,
      },
      endpoint: {
        kind: 'assignAndInject',
        host: '127.0.0.1',
        port: { kind: 'allocated' },
        inject: { argument: '--port' },
      },
    },
    healthCheck: {
      kind: 'http',
      ...(params.dialect === 'v2'
        ? {
            alternatives: healthPath === OPEN_CODE_V2_INFO_PATH
              ? [OPEN_CODE_V2_INFO_PROBE, OPEN_CODE_V2_HEALTH_PROBE]
              : [OPEN_CODE_V2_HEALTH_PROBE, OPEN_CODE_V2_INFO_PROBE],
          }
        : { target: { kind: 'servicePath', path: healthPath } }),
      timeoutMs: 5_000,
    },
    clientAccess: {
      kind: 'hostBasic',
      // OpenCode's Basic-auth middleware defaults the username to `opencode`
      // and is enabled solely by the password environment variable, so the host
      // injects only the password and must not send a username variable.
      username: 'opencode',
      injectPasswordEnvironmentKey: OPENCODE_SERVER_PASSWORD_ENV_KEY,
    },
    healthPolicy: {
      intervalMs: 10_000,
      consecutiveFailures: 3,
    },
    startupTimeoutMs: OPEN_CODE_MANAGED_SERVER_STARTUP_TIMEOUT_MS,
    // Durable per-server log: tee post-spawn stdout/stderr to a secret-redacted log file for later
    // incident diagnosis. Handled generically by the host (shared with other managed-server
    // providers); the OpenCode plugin only opts in.
    ...(params.durableLog === false ? {} : { durableLog: { enabled: true } }),
  };
}
