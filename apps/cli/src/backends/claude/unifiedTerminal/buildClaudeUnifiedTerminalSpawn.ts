import { chmodSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { argvOptionIndices } from '@/cli/commands/shared/argvFlags';
import {
  createNativeSpawnReceiptReader,
  createUnreadTerminalArtifactsCleanup,
  removeNativeSpawnResult,
  writeTerminalLaunchSpec,
  type TerminalSpawn,
} from '@/terminal/runtime/terminalLaunchSpec';

import type { CommandInvocation } from '@happier-dev/cli-common/process';
import { resolveWindowsCommandInvocation } from '@happier-dev/cli-common/process';
import { HAPPIER_BASE_SYSTEM_PROMPT_V1 } from '@happier-dev/protocol';

import { resolveClaudeSdkPermissionModeFromEnhancedMode, shouldAllowClaudePermissionBypass } from '../utils/permissionMode';
import { getClaudeSystemPrompt } from '../utils/systemPrompt';
import { isClaudeCliJavaScriptFile, resolveClaudeCliPath } from '../utils/resolveClaudeCliPath';
import { ensureClaudeJsRuntimeExecutable } from '../utils/ensureClaudeJsRuntimeExecutable';
import { buildClaudeSubprocessEnv } from '../spawn/buildClaudeSubprocessEnv';
import { isWindowsSystemEnvKey } from '@/utils/env/windowsSystemEnv';
import {
  buildClaudeStatuslineOverlaySettings,
  resolveClaudeStatuslineOriginalCommand,
  type ClaudeStatuslineOverlaySettings,
} from '../statusline/buildClaudeStatuslineOverlay';
import { resolveClaudeSessionEnvOverlay } from '../spawn/resolveClaudeSessionEnvOverlay';
import { buildMissingJavaScriptRuntimeMessage } from '@/runtime/js/buildMissingJavaScriptRuntimeMessage';
import { resolveJavaScriptRuntimeExecutable } from '@/runtime/js/resolveJavaScriptRuntimeExecutable';
import { isBun } from '@/utils/runtime';
import { isEmbeddedBunBundlePath } from '@/runtime/js/isEmbeddedBunBundlePath';
import { resolveCliRuntimeAssetPath } from '@/runtime/assets/resolveCliRuntimeAssetPath';
import { isAllowedExactEnvKey } from '@/utils/env/isAllowedExactEnvKey';
import {
  readConnectedServiceMaterializedEnvKeysFromEnv,
} from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { configuration } from '@/configuration';
import type { EnhancedMode } from '../loop';
import {
  resolveClaudeTerminalCliOptions,
  type ClaudeTerminalCliOptionsDiagnostic,
} from '../cli/terminalOptions';
import { countClaudeCliOptionValues } from '../cli/flagArity';
import {
  buildClaudePermissionModeLaunchSettings,
  resolveClaudeLaunchSettingsOverlayArg,
} from '../utils/resolveClaudeLaunchSettingsOverlay';
import { materializeClaudeMcpConfigArgsForSpawn } from '../utils/materializeClaudeMcpConfigArgsForSpawn';
import {
  normalizeCurrentHappierSessionId,
  withCurrentHappierSessionId,
} from '@/agent/runtime/session/currentSessionIdEnv';

export type ClaudeUnifiedTerminalSpawn = TerminalSpawn & Readonly<{
  /** The actual provider process, excluding shell shims and the launch-spec runner. */
  providerInvocation?: Readonly<{ command: string; args: readonly string[] }>;
}>;

export class ClaudeUnifiedTerminalUnsupportedOptionError extends Error {
  readonly code = 'claude_unified_terminal_unsupported_option';
  readonly diagnostics: readonly ClaudeTerminalCliOptionsDiagnostic[];

  constructor(diagnostics: readonly ClaudeTerminalCliOptionsDiagnostic[]) {
    super('Claude unified terminal options include values that cannot be mapped safely to the terminal runtime.');
    this.name = 'ClaudeUnifiedTerminalUnsupportedOptionError';
    this.diagnostics = diagnostics;
  }
}

type ClaudeUnifiedTerminalManagedSettingsDiagnostic = Readonly<{
  code: 'managed_settings_option';
  option: '--settings';
}>;

export class ClaudeUnifiedTerminalManagedSettingsOptionError extends Error {
  readonly code = 'claude_unified_terminal_managed_settings_option';
  readonly diagnostics: readonly ClaudeUnifiedTerminalManagedSettingsDiagnostic[];

  constructor(diagnostics: readonly ClaudeUnifiedTerminalManagedSettingsDiagnostic[]) {
    super('Claude unified terminal owns --settings so managed hooks, statusline, and ultracode cannot be shadowed.');
    this.name = 'ClaudeUnifiedTerminalManagedSettingsOptionError';
    this.diagnostics = diagnostics;
  }
}

export function isClaudeUnifiedTerminalManagedSettingsOptionError(
  error: unknown,
): error is ClaudeUnifiedTerminalManagedSettingsOptionError {
  return Boolean(error)
    && typeof error === 'object'
    && (error as { code?: unknown }).code === 'claude_unified_terminal_managed_settings_option';
}

function chmodPrivateFileIfSupported(path: string): void {
  if (process.platform === 'win32') return;
  try {
    chmodSync(path, 0o600);
  } catch {
    // Best-effort hardening; write mode still applies on first creation.
  }
}

type ClaudeUnifiedTerminalSpawnDeps = Readonly<{
  resolveClaudeCliPath: () => string;
  isClaudeCliJavaScriptFile: (path: string) => boolean;
  ensureClaudeJsRuntimeExecutable: () => Promise<string | null>;
  claudeLocalLauncherPath: string;
  terminalLaunchSpecRunnerPath: string;
  statuslineForwarderScriptPath: string;
  /** Same node-binary resolution as the hook artifacts (`generateHookSettings`). */
  resolveStatuslineNodeExecutable: () => string | null;
  resolveCommandInvocation: (params: Readonly<{
    command: string;
    args: readonly string[];
    env: NodeJS.ProcessEnv;
  }>) => CommandInvocation;
}>;

type ClaudeUnifiedTerminalSpawnInput<Mode extends EnhancedMode = EnhancedMode> = Readonly<{
  path: string;
  reportNativeSpawn?: boolean;
  happySessionId?: string | null | undefined;
  first: Readonly<{ message: string; mode: Mode }>;
  claudeArgs?: readonly string[] | undefined;
  hookSettingsPath?: string | undefined;
  hookPluginDir?: string | null | undefined;
  happierMcpConfigJson?: string | undefined;
  envOverlay?: Readonly<Record<string, string>> | undefined;
  systemPromptText?: string | null | undefined;
  /**
   * Session hook-server coordinates for the statusline forwarder wrapper. When present, a
   * `statusLine` command pointing at `statusline_forwarder.cjs` is merged into the single
   * `--settings` overlay (the user's original statusline command is exec-chained by the wrapper).
   */
  statuslineForwarder?: Readonly<{ port: number; secret: string }> | undefined;
  /**
   * Variables naming the terminal Claude runs in, as its host declares them. They reach Claude from
   * the launch environment (this terminal's when Claude runs as this process's child, the host's
   * when the host runs the launch) and are never written to the launch spec.
   */
  terminalEnvKeys?: readonly string[] | undefined;
  deps?: Partial<ClaudeUnifiedTerminalSpawnDeps> | undefined;
}>;

function resolveFallbackSystemPrompt(): string {
  const providerBlocks = getClaudeSystemPrompt();
  return providerBlocks.trim().length > 0
    ? `${HAPPIER_BASE_SYSTEM_PROMPT_V1}\n\n${providerBlocks}`
    : HAPPIER_BASE_SYSTEM_PROMPT_V1;
}

const managedClaudeArgFlagsWithValue = new Set([
  '--model',
  '--effort',
  '--fallback-model',
  '--system-prompt',
  '--append-system-prompt',
  '--settings',
]);

const managedClaudeArgFlagsWithoutValue = new Set([
  '--strict-mcp-config',
  '--allow-dangerously-skip-permissions',
]);

function appendClaudeArgsWithoutManagedPromptAndSpawnMode(
  target: string[],
  claudeArgs: readonly string[] | undefined,
): void {
  const input = claudeArgs ?? [];
  for (let index = 0; index < input.length; index += 1) {
    const arg = input[index];
    if (typeof arg !== 'string') continue;
    if (arg === '--dangerously-skip-permissions') continue;
    if (arg === '--print' || arg === '-p') {
      const next = index + 1 < input.length ? input[index + 1] : undefined;
      if (typeof next === 'string' && !next.startsWith('-')) index += 1;
      continue;
    }
    if (arg.startsWith('--print=') || arg.startsWith('-p=')) continue;
    if (arg === '--permission-mode') {
      if (index + 1 < input.length) index += 1;
      continue;
    }
    if (arg.startsWith('--permission-mode=')) continue;
    if (managedClaudeArgFlagsWithoutValue.has(arg)) continue;
    if ([...managedClaudeArgFlagsWithValue].some((flag) => arg.startsWith(`${flag}=`))) continue;
    if (managedClaudeArgFlagsWithValue.has(arg)) {
      if (index + 1 < input.length) index += 1;
      continue;
    }
    if (!arg.startsWith('-')) continue;
    const valueCount = countClaudeCliOptionValues(input, index);
    target.push(...input.slice(index, index + 1 + valueCount));
    index += valueCount;
  }
}

function assertNoUserSettingsArg(claudeArgs: readonly string[] | undefined): void {
  const args = claudeArgs ?? [];
  for (const index of argvOptionIndices(args, countClaudeCliOptionValues)) {
    const arg = args[index];
    if (arg === '--settings' || arg.startsWith('--settings=')) {
      throw new ClaudeUnifiedTerminalManagedSettingsOptionError([
        { code: 'managed_settings_option', option: '--settings' },
      ]);
    }
  }
}

function writePrivateStatuslineSecretFile(params: Readonly<{
  hookSettingsPath: string;
  secret: string;
}>): string | null {
  const secretPath = params.hookSettingsPath.replace(/\.json$/, '.statusline-secret');
  if (secretPath === params.hookSettingsPath) return null;
  try {
    writeFileSync(secretPath, params.secret, { mode: 0o600 });
    chmodPrivateFileIfSupported(secretPath);
    return secretPath;
  } catch {
    return null;
  }
}

/**
 * Build the statusline forwarder `statusLine` overlay value, or undefined when forwarding is
 * not requested or cannot be honored. STRICTLY fail-open: any miss (no wrapper runtime, missing
 * script asset) leaves the user's own statusline configuration in charge.
 */
function resolveStatuslineOverlaySettings<Mode extends EnhancedMode>(params: Readonly<{
  input: ClaudeUnifiedTerminalSpawnInput<Mode>;
  deps: ClaudeUnifiedTerminalSpawnDeps;
  env: Readonly<Record<string, string>>;
}>): ClaudeStatuslineOverlaySettings | undefined {
  const forwarder = params.input.statuslineForwarder;
  if (!forwarder) return undefined;
  const scriptPath = params.deps.statuslineForwarderScriptPath;
  if (
    !existsSync(scriptPath)
    && !isEmbeddedBunBundlePath(scriptPath)
    && !params.input.deps?.statuslineForwarderScriptPath
  ) {
    return undefined;
  }
  const nodeExecutable = params.deps.resolveStatuslineNodeExecutable();
  if (!nodeExecutable) return undefined;
  const hookSettingsPath = params.input.hookSettingsPath;
  if (!hookSettingsPath) return undefined;
  const secretFilePath = writePrivateStatuslineSecretFile({
    hookSettingsPath,
    secret: forwarder.secret,
  });
  if (!secretFilePath) return undefined;
  return buildClaudeStatuslineOverlaySettings({
    nodeExecutable,
    forwarderScriptPath: scriptPath,
    port: forwarder.port,
    secretFilePath,
    original: resolveClaudeStatuslineOriginalCommand({ env: { ...params.env } }),
  });
}

function buildClaudeArgs<Mode extends EnhancedMode>(
  input: ClaudeUnifiedTerminalSpawnInput<Mode>,
  statuslineSettings: ClaudeStatuslineOverlaySettings | undefined,
  env: Readonly<NodeJS.ProcessEnv>,
): string[] {
  const args: string[] = [];
  const terminalOptions = resolveClaudeTerminalCliOptions({
    mode: input.first.mode,
    claudeArgs: input.claudeArgs,
  });
  if (terminalOptions.diagnostics.length > 0) {
    throw new ClaudeUnifiedTerminalUnsupportedOptionError(terminalOptions.diagnostics);
  }
  const systemPromptText = typeof input.systemPromptText === 'string' ? input.systemPromptText.trim() : '';
  const appendSystemPrompt = terminalOptions.appendSystemPrompt.trim();
  if (terminalOptions.customSystemPrompt.trim()) {
    args.push('--system-prompt', terminalOptions.customSystemPrompt.trim());
  }
  args.push(
    '--append-system-prompt',
    [systemPromptText || resolveFallbackSystemPrompt(), appendSystemPrompt].filter(Boolean).join('\n\n'),
  );
  appendClaudeArgsWithoutManagedPromptAndSpawnMode(args, input.claudeArgs);
  args.push(...terminalOptions.extraArgs);

  if (input.hookPluginDir) {
    args.push('--plugin-dir', input.hookPluginDir);
  }
  const permissionMode = resolveClaudeSdkPermissionModeFromEnhancedMode(input.first.mode);
  const settingsOverlay = resolveClaudeLaunchSettingsOverlayArg({
    args,
    // Connected-service markers belong to the runner and are stripped from Claude's env.
    env: { ...process.env, ...input.envOverlay, ...env },
    settingsPath: input.hookSettingsPath,
    cwd: input.path,
    launchSettings: {
      ...(terminalOptions.ultracodeEnabled ? { ultracode: true } : {}),
      ...(statuslineSettings ? { statusLine: statuslineSettings } : {}),
      ...buildClaudePermissionModeLaunchSettings(permissionMode),
    },
    unsafeInlineKeys: ['statusLine'],
  });
  if (settingsOverlay) {
    args.push('--settings', settingsOverlay);
  }
  if (typeof input.happierMcpConfigJson === 'string' && input.happierMcpConfigJson.trim().length > 0) {
    args.push('--mcp-config', input.happierMcpConfigJson.trim());
  }

  if (shouldAllowClaudePermissionBypass(env)) {
    args.push('--allow-dangerously-skip-permissions');
  }

  if (permissionMode !== 'default') {
    args.push('--permission-mode', permissionMode);
  }
  return args;
}

function readMaterializedEnvKeySet(env: Pick<NodeJS.ProcessEnv, string>): Set<string> {
  return new Set(readConnectedServiceMaterializedEnvKeysFromEnv(env));
}

function buildClaudeEnv(envOverlay: Readonly<Record<string, string>> | undefined): Record<string, string> {
  const env = buildClaudeSubprocessEnv({
    envOverlay: {
      DISABLE_AUTOUPDATER: '1',
      // Do not force IS_DEMO: Claude then hides workspace trust while still suppressing plugin hooks.
      ...(envOverlay ?? {}),
      // Claude's dim prompt suggestions are visually composer-like but are not real input. The
      // unified draft guard must preserve genuine terminal drafts, so prevent this ambiguous
      // placeholder at the process boundary instead of weakening draft detection.
      CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: 'false',
    },
  });
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
}

function buildTerminalLauncherProcessEnv(baseEnv: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const allowExact = new Set([
    'PATH',
    'HOME',
    'USER',
    'LOGNAME',
    'SHELL',
    'TERM',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
    'TMPDIR',
    'TEMP',
    'TMP',
    'FORCE_COLOR',
    'NO_COLOR',
    'COLORTERM',
    '__CF_USER_TEXT_ENCODING',
  ]);
  const allowPrefixes = ['LC_', 'TERM_', 'XDG_', 'HAPPIER_E2E_', 'HAPPY_E2E_'];
  const out: Record<string, string> = Object.create(null);
  for (const [key, value] of Object.entries(baseEnv)) {
    if (typeof value !== 'string') continue;
    if (isWindowsSystemEnvKey(key) || isAllowedExactEnvKey(key, allowExact) || allowPrefixes.some((prefix) => key.startsWith(prefix))) {
      out[key] = value;
    }
  }
  return out;
}

type SplitTerminalLaunchEnv = Readonly<{
  persistedEnv: Record<string, string>;
  passthroughEnv: Record<string, string>;
  passthroughKeys: string[];
}>;

const terminalLaunchSpecSecretEnvKeyPattern =
  /(?:^ANTHROPIC_|^CLAUDE_CODE_|(?:^|_)(?:TOKEN|SECRET|PASSWORD|PRIVATE_KEY|API_KEY|AUTHORIZATION|BEARER|CREDENTIAL)(?:_|$))/i;

function splitTerminalLaunchSpecEnv(
  env: Readonly<Record<string, string>>,
  terminalEnvKeys: readonly string[],
): SplitTerminalLaunchEnv {
  const persistedEnv: Record<string, string> = Object.create(null);
  const passthroughEnv: Record<string, string> = Object.create(null);
  const passthroughKeys = new Set(terminalEnvKeys);
  for (const key of terminalEnvKeys) {
    const value = process.env[key];
    if (typeof value === 'string') passthroughEnv[key] = value;
  }

  for (const [key, value] of Object.entries(env)) {
    if (passthroughKeys.has(key)) continue;
    if (terminalLaunchSpecSecretEnvKeyPattern.test(key)) {
      passthroughEnv[key] = value;
      passthroughKeys.add(key);
      continue;
    }
    persistedEnv[key] = value;
  }

  return { persistedEnv, passthroughEnv, passthroughKeys: [...passthroughKeys] };
}

function defaultDeps(inputDeps: Partial<ClaudeUnifiedTerminalSpawnDeps> | undefined): ClaudeUnifiedTerminalSpawnDeps {
  return {
    resolveClaudeCliPath: inputDeps?.resolveClaudeCliPath ?? resolveClaudeCliPath,
    isClaudeCliJavaScriptFile: inputDeps?.isClaudeCliJavaScriptFile ?? isClaudeCliJavaScriptFile,
    ensureClaudeJsRuntimeExecutable:
      inputDeps?.ensureClaudeJsRuntimeExecutable
      ?? (async () => (await ensureClaudeJsRuntimeExecutable()) ?? null),
    claudeLocalLauncherPath:
      inputDeps?.claudeLocalLauncherPath ?? resolveCliRuntimeAssetPath('scripts', 'claude_local_launcher.cjs'),
    terminalLaunchSpecRunnerPath:
      inputDeps?.terminalLaunchSpecRunnerPath ?? resolveCliRuntimeAssetPath('scripts', 'terminal_launch_spec_runner.cjs'),
    statuslineForwarderScriptPath:
      inputDeps?.statuslineForwarderScriptPath ?? resolveCliRuntimeAssetPath('scripts', 'statusline_forwarder.cjs'),
    resolveStatuslineNodeExecutable:
      inputDeps?.resolveStatuslineNodeExecutable
      ?? (() => resolveJavaScriptRuntimeExecutable({ isBunRuntime: isBun() })),
    resolveCommandInvocation:
      inputDeps?.resolveCommandInvocation
      ?? ((params) => resolveWindowsCommandInvocation({
        command: params.command,
        args: [...params.args],
        env: params.env,
      })),
  };
}

export async function buildClaudeUnifiedTerminalSpawn<Mode extends EnhancedMode = EnhancedMode>(
  input: ClaudeUnifiedTerminalSpawnInput<Mode>,
): Promise<ClaudeUnifiedTerminalSpawn> {
  assertNoUserSettingsArg(input.claudeArgs);
  const deps = defaultDeps(input.deps);
  const resolvedClaudeCliPath = deps.resolveClaudeCliPath();
  // Env first: the statusline overlay resolves the user's original statusline command from the
  // EFFECTIVE config root of the spawned process (CLAUDE_CONFIG_DIR / HOME in the child env).
  const happierSessionId = normalizeCurrentHappierSessionId(input.happySessionId);
  const env = withCurrentHappierSessionId(buildClaudeEnv({
    ...input.envOverlay,
    ...resolveClaudeSessionEnvOverlay({ claudeCodeIncludeInNativeHistory: input.first.mode.claudeCodeIncludeInNativeHistory }),
  }), happierSessionId ?? '');
  const statuslineSettings = resolveStatuslineOverlaySettings({ input, deps, env });
  const materializedMcpConfig = await materializeClaudeMcpConfigArgsForSpawn(
    buildClaudeArgs(input, statuslineSettings, env),
  );
  const args = materializedMcpConfig.args;

  try {
    const nodeExecutable = await deps.ensureClaudeJsRuntimeExecutable();
    if (!nodeExecutable) {
      throw new ReferenceError(buildMissingJavaScriptRuntimeMessage('Claude unified terminal launcher'));
    }
    if (
      !existsSync(deps.terminalLaunchSpecRunnerPath)
      && !isEmbeddedBunBundlePath(deps.terminalLaunchSpecRunnerPath)
      && !input.deps?.terminalLaunchSpecRunnerPath
    ) {
      throw new Error('Claude unified terminal launch-spec runner not found. Please ensure CLI runtime assets are present next to the running bundle.');
    }

    const isJavaScriptCli = deps.isClaudeCliJavaScriptFile(resolvedClaudeCliPath);
    let childInvocation: CommandInvocation;
    if (isJavaScriptCli) {
      if (
        !existsSync(deps.claudeLocalLauncherPath)
        && !isEmbeddedBunBundlePath(deps.claudeLocalLauncherPath)
        && !input.deps?.claudeLocalLauncherPath
      ) {
        throw new Error('Claude local launcher not found. Please ensure CLI runtime assets are present next to the running bundle.');
      }
      if (!env.HAPPIER_CLAUDE_PATH && !env.HAPPY_CLAUDE_PATH) {
        env.HAPPIER_CLAUDE_PATH = resolvedClaudeCliPath;
      }
      childInvocation = {
        command: nodeExecutable,
        args: [deps.claudeLocalLauncherPath, ...args],
      };
    } else {
      childInvocation = deps.resolveCommandInvocation({
        command: resolvedClaudeCliPath,
        args,
        env,
      });
    }

    const splitEnv = splitTerminalLaunchSpecEnv(env, input.terminalEnvKeys ?? []);
    const happySessionId = happierSessionId ?? '';
    const specPath = await writeTerminalLaunchSpec({
      command: childInvocation.command,
      args: childInvocation.args,
      ...(childInvocation.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      cwd: input.path,
      env: splitEnv.persistedEnv,
      ...(splitEnv.passthroughKeys.length > 0 ? { envPassthroughKeys: splitEnv.passthroughKeys } : {}),
      ...(materializedMcpConfig.cleanupPaths.length > 0
        ? { cleanupPaths: materializedMcpConfig.cleanupPaths }
        : {}),
      ...(happySessionId.length > 0 || input.reportNativeSpawn
        ? {
            diagnostics: {
              ...(happySessionId.length > 0 ? { sessionId: happySessionId } : {}),
              logsDir: join(configuration.logsDir, 'terminal-runner'),
              sessionExitDir: join(configuration.logsDir, 'session-exit'),
            },
          }
        : {}),
    }, input.reportNativeSpawn ? { reportNativeSpawn: true } : undefined);

    return {
      spawnArgv: [nodeExecutable, deps.terminalLaunchSpecRunnerPath, specPath],
      ...(!childInvocation.windowsVerbatimArguments
        && (!isJavaScriptCli
          || (env.HAPPIER_CLAUDE_PATH ?? env.HAPPY_CLAUDE_PATH) === resolvedClaudeCliPath)
        ? { providerInvocation: { command: childInvocation.command, args: childInvocation.args } }
        : {}),
      spawnEnv: {
        ...buildTerminalLauncherProcessEnv(),
        ...splitEnv.passthroughEnv,
      },
      launchSpecPath: specPath,
      ...(input.reportNativeSpawn ? { awaitNativeSpawnReceipt: createNativeSpawnReceiptReader(specPath) } : {}),
      cleanupUnreadArtifacts: createUnreadTerminalArtifactsCleanup({
        launchSpecPath: specPath,
        cleanup: async () => {
          const results = await Promise.allSettled([
            materializedMcpConfig.cleanup(),
            ...(input.reportNativeSpawn ? [removeNativeSpawnResult(specPath)] : []),
          ]);
          const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
          if (failures.length > 0) throw new AggregateError(failures, 'Claude terminal launch cleanup failed');
        },
      }),
    };
  } catch (error) {
    try { await materializedMcpConfig.cleanup(); } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Claude terminal launch preparation failed with incomplete cleanup', { cause: error });
    }
    throw error;
  }
}
