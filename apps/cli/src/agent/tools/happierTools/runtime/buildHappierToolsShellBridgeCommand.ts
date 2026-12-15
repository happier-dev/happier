import { buildHappyCliSubprocessLaunchSpec } from '@/utils/spawnHappyCLI';
import {
  buildPosixShellCommand,
  buildPosixShellEnvironmentAssignments,
} from '@happier-dev/agents/process/shellCommand';
import { parseHappierToolsShellBridgeCommand } from '@happier-dev/protocol/tools/happierToolsShellBridge';
import type { HappierToolsShellBridgeCommand } from '@happier-dev/protocol';
import { configuration } from '@/configuration';
import { resolveHappierRuntimeContextEnvFromConfiguration } from '@/utils/env/resolveHappierRuntimeContextEnvFromConfiguration';
import { supportsSessionMcpLocalTransport } from '@/mcp/runtime/sessionMcpLocalContext';
import { sessionProcessEnvironment, sessionWorkingDirectory } from '@/agent/runtime/lifecycle/hostedSessionScope';

/** What a `happier` subprocess is launched from: this installation's own paths and runtime. */
export const HAPPIER_SUBPROCESS_ENV_KEYS = [
  'HAPPIER_HOME_DIR',
  'HOME',
  'USERPROFILE',
  'PATH',
  'PATHEXT',
  'HAPPIER_CLI_SUBPROCESS_RUNTIME',
  'HAPPIER_CLI_SUBPROCESS_ENTRYPOINT',
  'HAPPIER_CLI_SUBPROCESS_ALLOW_TSX_FALLBACK',
  'HAPPIER_CLI_SUBPROCESS_PREFER_TSX',
  'HAPPIER_CLI_SUBPROCESS_STACK_RUNTIME_STATE_PATH',
  'HAPPIER_CLI_SUBPROCESS_DIST_ENTRYPOINT',
  'HAPPIER_CLI_SUBPROCESS_DAEMON_DIST_CLOSURE_FINGERPRINT',
  'HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD',
  'HAPPIER_CLI_SUBPROCESS_RUNTIME_BACKED',
  'HAPPIER_VARIANT',
  'HAPPIER_STACK_REPO_DIR',
  'HAPPIER_STACK_CLI_ROOT_DIR',
  'HAPPIER_STACK_STACK',
  'HAPPIER_STACK_ENV_FILE',
  'HAPPIER_STACK_CLI_HOME_DIR',
  'HAPPIER_STACK_STORAGE_DIR',
  'HAPPIER_WINDOWS_SESSION_RUNNER_BINARY',
  'HAPPIER_JS_RUNTIME_PATH',
  'HAPPIER_MANAGED_TOOLS_ROOT',
  'HAPPIER_PUBLIC_RELEASE_CHANNEL',
  'HAPPIER_RELEASE_CHANNEL',
  'HAPPIER_SHELL_BRIDGE_CONTEXT_ENV',
  'HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID',
] as const;

const MAX_SHELL_BRIDGE_PREFIX_CACHE_ENTRIES = 16;
const cachedShellBridgePrefixByScopeKey = new Map<string, string>();

function buildShellBridgePrefixCacheKey(): string {
  const env = sessionProcessEnvironment();
  const posixLocalTransport = supportsSessionMcpLocalTransport();
  const parts: string[] = [
    process.platform,
    posixLocalTransport ? '1' : '0',
    process.execPath,
    process.argv[0] ?? '',
    process.argv[1] ?? '',
    process.execArgv.join('\u0001'),
    sessionWorkingDirectory(),
    process.env.HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID ?? '',
  ];
  for (const key of HAPPIER_SUBPROCESS_ENV_KEYS) {
    parts.push(env[key] ?? '');
  }
  if (!posixLocalTransport) {
    parts.push(
      configuration.shellBridgeContextEnvMode,
      configuration.happyHomeDir,
      configuration.activeServerId,
      configuration.serverUrl,
      configuration.apiServerUrl,
      configuration.webappUrl,
    );
  }
  return parts.join('\u0000');
}

function resolveCachedHappierToolsShellBridgePrefix(): string {
  const cacheKey = buildShellBridgePrefixCacheKey();
  const cached = cachedShellBridgePrefixByScopeKey.get(cacheKey);
  if (cached !== undefined) return cached;

  const launchSpec = buildHappyCliSubprocessLaunchSpec(['tools']);
  const command = buildPosixShellCommand([launchSpec.filePath, ...launchSpec.args]);
  const env = { ...resolveHappierToolsShellBridgeContextEnv(), ...(launchSpec.env ?? {}) };
  const prefix = Object.keys(env).length === 0
    ? command
    : `${buildPosixShellEnvironmentAssignments(env)} ${command}`;

  if (cachedShellBridgePrefixByScopeKey.size >= MAX_SHELL_BRIDGE_PREFIX_CACHE_ENTRIES) {
    const oldestKey = cachedShellBridgePrefixByScopeKey.keys().next().value;
    if (oldestKey !== undefined) cachedShellBridgePrefixByScopeKey.delete(oldestKey);
  }
  cachedShellBridgePrefixByScopeKey.set(cacheKey, prefix);
  return prefix;
}

/**
 * Build the POSIX shell command a shell_bridge provider runs to invoke
 * `happier tools ...`.
 *
 * POSIX inherits Session MCP context from its admitted Agent launch. Windows
 * keeps its existing opt-in, non-secret home/server context for current-user tools.
 *
 * `launchSpec.env` (e.g. TSX_TSCONFIG_PATH in dev) is the launch-mechanism env for
 * this specific CLI invocation.
 */
/**
 * Every command this module generates is run by an Agent's shell, never typed by
 * the operator, so the provenance marker belongs to the generated shape itself
 * rather than to each caller. Stamping it here keeps the producer, the exact
 * recognizer below and the `happier tools` dispatcher agreeing on one fact: the
 * invocation is Agent automation, including the retained Windows credentialed path.
 */
function withAgentBridgeMarker(args: readonly string[]): string[] {
  const [subcommand, ...rest] = args;
  if (subcommand === undefined) return [];
  return [subcommand, '--agent-bridge', ...rest.filter((arg) => arg !== '--agent-bridge')];
}

export function buildHappierToolsShellBridgeCommand(args: readonly string[]): string {
  const prefix = resolveCachedHappierToolsShellBridgePrefix();
  const bridgedArgs = withAgentBridgeMarker(args);
  if (bridgedArgs.length === 0) return prefix;
  return `${prefix} ${buildPosixShellCommand(bridgedArgs)}`;
}

function resolveHappierToolsShellBridgeContextEnv(): Record<string, string> {
  if (supportsSessionMcpLocalTransport() || configuration.shellBridgeContextEnvMode === 'off') return {};
  const context = resolveHappierRuntimeContextEnvFromConfiguration();
  if (configuration.shellBridgeContextEnvMode === 'full') return context;
  const homeDir = context.HAPPIER_HOME_DIR;
  return typeof homeDir === 'string' && homeDir.trim() ? { HAPPIER_HOME_DIR: homeDir } : {};
}

function buildCanonicalBridgeArgs(command: HappierToolsShellBridgeCommand): string[] {
  const args: string[] = [command.kind];
  if (command.sessionId) args.push('--session-id', command.sessionId);
  if (command.directory) args.push('--directory', command.directory);
  if (command.kind === 'call') {
    args.push('--source', command.source, '--tool', command.tool);
    if (command.argsJson != null) args.push('--args-json', command.argsJson);
  }
  if (command.json) args.push('--json');
  return args;
}

/**
 * Authorization-grade recognition for the shell bridge.
 *
 * Parsing proves that the command is one complete tools invocation. Exact
 * regeneration additionally constrains its launcher, arguments, and optional
 * environment to the canonical shape this CLI would generate. It does not prove
 * provenance, so authorization callers must still allowlist the parsed operation.
 */
export function parseTrustedHappierToolsShellBridgeCommand(
  command: string,
): HappierToolsShellBridgeCommand | null {
  const parsed = parseHappierToolsShellBridgeCommand(command);
  // Only exact list and call commands can inherit shell bridge trust.
  if (!parsed || (parsed.kind !== 'list' && parsed.kind !== 'call')) return null;
  const expected = buildHappierToolsShellBridgeCommand(buildCanonicalBridgeArgs(parsed));
  return parsed.rawCommand === expected ? parsed : null;
}
