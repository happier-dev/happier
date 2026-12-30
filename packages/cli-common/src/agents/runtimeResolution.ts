import { accessSync, closeSync, constants as fsConstants, existsSync, openSync, readSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, win32 } from 'node:path';

import {
  BUNDLED_AGENT_CONTRIBUTION_IDENTITIES,
  isBundledAgentId,
} from '@happier-dev/agents/agent-ids';
import type {
  AgentCliRuntimeSpec,
  AgentCliInstallPlatform,
  AgentCliManagedInstallSpec,
  AgentCliSourcePreference,
} from '@happier-dev/agents/cli/runtime';
import { getAgentCliBinaryNamesForRuntime, resolveAgentCliOverrideEnvKey } from '@happier-dev/protocol/agents/cliProgram';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';

import { absolutePathFromWorkingDirectory } from '../path/absolutePathFromWorkingDirectory.js';
import { expandHomeDirPath, resolveHomeDirFromEnvironment } from '../path/expandHomeDirPath.js';
import { resolveExecutableCommand } from '../process/resolveExecutableCommand.js';
import { resolveWindowsCommandPath } from '../../windowsCommandInvocation.mjs';
import { resolveAgentCliManagedInstallRootForRuntime } from './managedToolsRoot.js';
import { resolveManagedPackageBin } from './managedPackageBin.js';
import { readChosenAgentProgram, type AgentProgramPathSetting } from './chosenAgentProgram.js';

export * from './chosenAgentProgram.js';
export { resolveAgentCliOverrideEnvKey };

export type AgentCliResolutionSource = 'override' | 'system' | 'managed';

export type AgentCliSourcePolicy = 'default' | 'managed_only' | 'member';

export type AgentCliCommandResolution = Readonly<{
  source: AgentCliResolutionSource;
  command: string;
  /** A member may execute explicitly shared code but never update that root. */
  readOnly?: true;
}>;

export type RuntimeResolutionOptions = Readonly<{
  cwd?: string;
  isBunRuntime?: boolean;
  currentExecPath?: string | null;
}>;

export type AgentCliCommandResolutionOptions = Readonly<
  {
    processEnv?: NodeJS.ProcessEnv;
    sourcePolicy?: AgentCliSourcePolicy;
    /** Explicit public, read-only fallback for an isolated member's local install. */
    memberSharedManagedToolsRoot?: string;
  } & RuntimeResolutionOptions
>;

export type AgentCliRuntimeDescriptor = Readonly<
  Omit<AgentCliRuntimeSpec, 'id'> & {
    id: string;
    /** Ordered executable names from the selected Agent CLI tool. */
    systemBinaryNames?: readonly string[];
    /** The vendor can invoke GitHub CLI by name for native authentication. */
    usesGithubCliFallback?: true;
    programPathSetting?: AgentProgramPathSetting;
  }
>;

export type AgentCliJavaScriptRuntimeKind = 'none' | 'node' | 'bun';

export type AgentCliTargetPlatform = Readonly<{ platform: AgentCliInstallPlatform; arch: 'arm64' | 'x64' }>;

export type JavaScriptRuntimeResolutionDeps = Readonly<{
  resolveExplicitJavaScriptRuntimeCommand: (
    env: Readonly<Record<string, string | undefined>>,
    cwd?: string,
  ) => string | null;
  resolveJavaScriptRuntimeCommand: (params: Readonly<{
    isBunRuntime: boolean;
    processEnv?: Readonly<Record<string, string | undefined>>;
    currentExecPath?: string | null;
    cwd?: string;
  }>) => string | null;
}>;

const AGENT_CLI_SOURCE_OVERRIDE_FILE_EXTENSIONS = /\.(?:[cm]?[jt]sx?)$/i;
const AGENT_CLI_SHEBANG_RUNTIME_FILE_EXTENSIONS = /\.(?:[cm]?tsx?|jsx)$/i;

export function readBackendCliSourcePreferenceMap(
  processEnv: NodeJS.ProcessEnv,
): Partial<Record<string, AgentCliSourcePreference>> | null {
  const raw = typeof processEnv.HAPPIER_BACKEND_CLI_SOURCE_PREFERENCES_JSON === 'string'
    ? processEnv.HAPPIER_BACKEND_CLI_SOURCE_PREFERENCES_JSON.trim()
    : '';
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const entries = Object.entries(parsed).filter(([, value]) => value === 'system-first' || value === 'managed-first');
    if (entries.length === 0) return null;
    return Object.fromEntries(entries) as Partial<Record<string, AgentCliSourcePreference>>;
  } catch {
    return null;
  }
}

export async function readBackendCliSourcePreferenceForAgentAsync(
  agentId: string,
  sourcePreferenceDefault: AgentCliSourcePreference,
  processEnv: NodeJS.ProcessEnv = process.env,
): Promise<AgentCliSourcePreference> {
  const preferences = readBackendCliSourcePreferenceMap(processEnv);
  if (!preferences) return sourcePreferenceDefault;
  const bundledAgentId = isBundledAgentId(agentId) ? agentId : null;
  let qualifiedAgentTargetKeyV2: string | null = null;
  let targetKey: string | null = null;
  if (bundledAgentId) {
    qualifiedAgentTargetKeyV2 = `agent:${buildQualifiedPluginContributionKey(BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[bundledAgentId])}`;
    targetKey = `agent:${bundledAgentId}`;
  } else {
    const { buildBackendTargetKeyV2 } = await import('@happier-dev/protocol/backends/targets/backendTargetRefV2');
    try {
      qualifiedAgentTargetKeyV2 = buildBackendTargetKeyV2({ kind: 'backend', backendId: agentId });
    } catch {
      qualifiedAgentTargetKeyV2 = null;
    }
  }
  const backendTargetKeyV2 = `backend:${agentId}`;
  return (qualifiedAgentTargetKeyV2 ? preferences[qualifiedAgentTargetKeyV2] : undefined)
    ?? (targetKey ? preferences[targetKey] : undefined)
    ?? preferences[backendTargetKeyV2]
    ?? preferences[agentId]
    ?? sourcePreferenceDefault;
}

function resolveManagedCommandBasename(spec: AgentCliManagedInstallSpec, platform: string): string {
  if (platform !== 'win32') return spec.binaryName;
  return spec.kind === 'github_release_binary' ? `${spec.binaryName}.exe` : `${spec.binaryName}.cmd`;
}

export function resolveAgentCliManagedCommandRelativePathForRuntime(
  runtimeSpec: AgentCliRuntimeDescriptor,
  platform: string = process.platform,
): string {
  const managedInstall = runtimeSpec.managedInstall;
  if (!managedInstall) {
    throw new Error(`Agent ${runtimeSpec.id} does not define a managed CLI install path`);
  }
  return join('bin', resolveManagedCommandBasename(managedInstall, platform));
}

/** The one program choice that replaces the search: the Agent's own setting, then its environment variable. */
export function readAgentCliOverrideForRuntime(
  runtimeSpec: AgentCliRuntimeDescriptor,
  processEnv: NodeJS.ProcessEnv = process.env,
): string | null {
  const chosen = readChosenAgentProgram(runtimeSpec.programPathSetting, processEnv);
  if (chosen) return chosen;
  const envKey = resolveAgentCliOverrideEnvKey(runtimeSpec.id);
  const override = expandHomeDirPath(
    typeof processEnv[envKey] === 'string' ? String(processEnv[envKey]).trim() : '',
    processEnv,
  );
  return override || null;
}

function agentCliCandidatePathExists(runtimeSpec: AgentCliRuntimeDescriptor, candidatePath: string): boolean {
  const accessMode = process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK;
  try {
    accessSync(candidatePath, accessMode);
    return true;
  } catch {
    if (!runtimeSpec.acceptsJavaScriptFileOverride || process.platform === 'win32') return false;
    if (!AGENT_CLI_SOURCE_OVERRIDE_FILE_EXTENSIONS.test(candidatePath)) return false;
    try {
      accessSync(candidatePath, fsConstants.F_OK);
      return true;
    } catch {
      return false;
    }
  }
}

export function resolveAgentCliOverrideForRuntime(
  runtimeSpec: AgentCliRuntimeDescriptor,
  processEnv: NodeJS.ProcessEnv,
  runtimeOptions: RuntimeResolutionOptions,
): string | null {
  const override = readAgentCliOverrideForRuntime(runtimeSpec, processEnv);
  if (!override) return null;
  if (process.platform === 'win32') {
    if (!win32.isAbsolute(override)) return resolveExecutableCommand(override, { env: processEnv, cwd: runtimeOptions.cwd });
    const normalizedOverride = resolveWindowsCommandPath(override, processEnv);
    if (normalizedOverride) return normalizedOverride;
  }
  if (isAbsolute(override)) return agentCliCandidatePathExists(runtimeSpec, override) ? override : null;
  if (!runtimeOptions.cwd || !override.includes('/')) return null;
  const candidatePath = absolutePathFromWorkingDirectory(override, runtimeOptions.cwd);
  return agentCliCandidatePathExists(runtimeSpec, candidatePath) ? candidatePath : null;
}

export function resolveAgentCliManagedCommandPathForRuntime(
  runtimeSpec: AgentCliRuntimeDescriptor,
  opts: Readonly<{ happyHomeDir?: string | null; processEnv?: NodeJS.ProcessEnv; target?: AgentCliTargetPlatform }> = {},
): string {
  if (!runtimeSpec.managedInstall) throw new Error(`Agent ${runtimeSpec.id} does not define a managed CLI install path`);
  const installRoot = resolveAgentCliManagedInstallRootForRuntime(runtimeSpec, opts);
  const commandRelativePath = resolveAgentCliManagedCommandRelativePathForRuntime(runtimeSpec, opts.target?.platform);
  const activeCommandPath = join(installRoot, 'active', commandRelativePath);
  // Legacy runner snapshots keep resolving current; new POSIX promotions retain it and atomically switch active.
  if (process.platform !== 'win32' && existsSync(activeCommandPath)) return activeCommandPath;
  return join(installRoot, 'current', commandRelativePath);
}

function readFileHeader(candidatePath: string): string | null {
  let fd: number | null = null;
  try {
    fd = openSync(candidatePath, 'r');
    const header = Buffer.alloc(512);
    const bytesRead = readSync(fd, header, 0, header.length, 0);
    return header.subarray(0, Math.max(0, bytesRead)).toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Best-effort close for header probes.
      }
    }
  }
}

function resolveUnixScriptRuntimeKind(candidatePath: string): AgentCliJavaScriptRuntimeKind {
  const header = readFileHeader(candidatePath);
  if (!header?.startsWith('#!')) return 'none';
  const firstLine = header.split(/\r?\n/, 1)[0]?.trim() ?? '';
  if (!firstLine) return 'none';
  if (/(?:^#!.*\b(?:env(?:\s+-S)?\s+)?)\bnode(?:\s|$)/i.test(firstLine)) {
    return 'node';
  }
  if (/(?:^#!.*\b(?:env(?:\s+-S)?\s+)?)\bbun(?:\s|$)/i.test(firstLine)) {
    return 'bun';
  }
  return 'none';
}

function resolveJavaScriptSourceOverrideRuntimeKind(candidatePath: string): AgentCliJavaScriptRuntimeKind {
  const shebangRuntimeKind = process.platform === 'win32'
    ? 'none'
    : resolveUnixScriptRuntimeKind(candidatePath);
  if (shebangRuntimeKind !== 'none') {
    return shebangRuntimeKind;
  }

  // Source-file overrides still need a JS runtime even when the file itself
  // does not declare one via shebang. Prefer Bun for raw TS/TSX/JSX sources.
  return 'bun';
}

export function resolveAgentCliJavaScriptRuntimeKind(candidatePath: string): AgentCliJavaScriptRuntimeKind {
  if (/\.(?:c?js|mjs)$/i.test(candidatePath)) {
    return 'node';
  }

  if (AGENT_CLI_SHEBANG_RUNTIME_FILE_EXTENSIONS.test(candidatePath)) {
    return resolveJavaScriptSourceOverrideRuntimeKind(candidatePath);
  }

  if (process.platform === 'win32') {
    return 'none';
  }

  return resolveUnixScriptRuntimeKind(candidatePath);
}

export function agentCliPathRequiresJavaScriptRuntime(candidatePath: string): boolean {
  return resolveAgentCliJavaScriptRuntimeKind(candidatePath) !== 'none';
}

export function resolveBunRuntimeCommandWithDeps(
  commandPath: string | null,
  processEnv: Readonly<Record<string, string | undefined>>,
  runtimeOptions: RuntimeResolutionOptions,
  deps: Pick<JavaScriptRuntimeResolutionDeps, 'resolveExplicitJavaScriptRuntimeCommand'>,
): string | null {
  const explicitRuntime = deps.resolveExplicitJavaScriptRuntimeCommand(processEnv, runtimeOptions.cwd);
  if (explicitRuntime) {
    const normalized = process.platform === 'win32'
      ? explicitRuntime.toLowerCase()
      : explicitRuntime;
    if (/(^|[\\/])bun(?:\.exe)?$/i.test(normalized)) {
      return explicitRuntime;
    }
  }

  const currentExecPath =
    typeof runtimeOptions.currentExecPath === 'string' && runtimeOptions.currentExecPath.trim().length > 0
      ? runtimeOptions.currentExecPath.trim()
      : process.execPath;
  if (/(^|[\\/])bun(?:\.exe)?$/i.test(currentExecPath)) {
    try {
      accessSync(currentExecPath, process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK);
      return currentExecPath;
    } catch {
      // Fall through to sibling/PATH lookup.
    }
  }

  if (commandPath === null) {
    return resolveExecutableCommand(process.platform === 'win32' ? 'bun.exe' : 'bun', { env: processEnv, cwd: runtimeOptions.cwd });
  }

  const siblingBun = join(
    dirname(commandPath),
    process.platform === 'win32' ? 'bun.exe' : 'bun',
  );
  try {
    accessSync(siblingBun, process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK);
    return siblingBun;
  } catch {
    // Fall through to PATH lookup.
  }

  let currentDir = dirname(commandPath);
  let previousDir: string | null = null;
  while (currentDir !== previousDir) {
    if (/^\.bun$/i.test(currentDir.split(/[\\/]/).pop() ?? '')) {
      const bunFromEnclosingHome = join(
        currentDir,
        'bin',
        process.platform === 'win32' ? 'bun.exe' : 'bun',
      );
      try {
        accessSync(bunFromEnclosingHome, process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK);
        return bunFromEnclosingHome;
      } catch {
        break;
      }
    }
    previousDir = currentDir;
    currentDir = dirname(currentDir);
  }

  return resolveExecutableCommand('bun', { env: processEnv, cwd: runtimeOptions.cwd });
}

export function resolveAgentCliJavaScriptRuntimeCommandWithDeps(
  commandPath: string,
  processEnv: Readonly<Record<string, string | undefined>>,
  runtimeOptions: RuntimeResolutionOptions,
  deps: JavaScriptRuntimeResolutionDeps,
): string | null {
  const runtimeKind = resolveAgentCliJavaScriptRuntimeKind(commandPath);
  if (runtimeKind === 'none') return null;
  if (runtimeKind === 'bun') {
    return resolveBunRuntimeCommandWithDeps(commandPath, processEnv, runtimeOptions, deps);
  }
  return deps.resolveJavaScriptRuntimeCommand({
    isBunRuntime: runtimeOptions.isBunRuntime ?? (typeof process.versions.bun === 'string'),
    processEnv,
    currentExecPath: runtimeOptions.currentExecPath,
    cwd: runtimeOptions.cwd,
  });
}

export async function resolveAgentCliJavaScriptRuntimeCommandAsync(
  commandPath: string,
  processEnv: Readonly<Record<string, string | undefined>>,
  runtimeOptions: RuntimeResolutionOptions,
): Promise<string | null> {
  const runtimeKind = resolveAgentCliJavaScriptRuntimeKind(commandPath);
  if (runtimeKind === 'none') return null;
  const deps = await import('./managedJavaScriptRuntime.js');
  return resolveAgentCliJavaScriptRuntimeCommandWithDeps(commandPath, processEnv, runtimeOptions, deps);
}

function resolveCommandInKnownUserDirs(
  runtimeSpec: AgentCliRuntimeDescriptor,
  command: string,
  processEnv: NodeJS.ProcessEnv,
): string | null {
  const environmentDirs = (runtimeSpec.knownEnvironmentBinDirs ?? []).flatMap(({ envVar, relativeDir }) => {
    const root = expandHomeDirPath(processEnv[envVar]?.trim() ?? '', processEnv);
    return root ? [join(root, relativeDir)] : [];
  });
  const homeDir = resolveHomeDirFromEnvironment(processEnv);
  const knownDirs = [
    ...environmentDirs,
    ...(runtimeSpec.knownUserBinDirSuffixes ?? []).map((suffix) => join(homeDir, suffix)),
  ];
  for (const dir of knownDirs) {
    const candidate = join(dir, command);
    if (process.platform === 'win32') {
      const resolved = resolveWindowsCommandPath(candidate, processEnv);
      if (resolved) return resolved;
      continue;
    }
    if (!existsSync(candidate)) continue;
    try {
      accessSync(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  return null;
}

export function resolveAgentCliManagedCommandForRuntime(
  runtimeSpec: AgentCliRuntimeDescriptor,
  processEnv: NodeJS.ProcessEnv,
): string | null {
  if (!runtimeSpec.managedInstall) return null;
  const managedPath = resolveAgentCliManagedCommandPathForRuntime(runtimeSpec, { processEnv });
  const accessMode = process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK;
  try {
    accessSync(managedPath, accessMode);
    const setup = runtimeSpec.managedInstall.kind === 'managed_package' ? runtimeSpec.managedInstall.packageBinarySetup : null;
    if (setup?.kind === 'npm_package_bin' && !resolveManagedPackageBin({ workspaceDir: join(dirname(dirname(managedPath)), 'workspace'), ...setup })) return null;
    return managedPath;
  } catch {
    return null;
  }
}

export function collectAgentCliSystemCandidatesForRuntime(
  runtimeSpec: AgentCliRuntimeDescriptor,
  processEnv: NodeJS.ProcessEnv,
  runtimeOptions: RuntimeResolutionOptions,
): readonly string[] {
  const binaryNames = runtimeSpec.systemBinaryNames ?? getAgentCliBinaryNamesForRuntime(runtimeSpec, processEnv);
  const candidates = binaryNames.map((binaryName) => ({
    knownUserCommand: resolveCommandInKnownUserDirs(runtimeSpec, binaryName, processEnv),
    pathCommand: resolveExecutableCommand(binaryName, { env: processEnv, cwd: runtimeOptions.cwd }),
  }));
  const knownUserFirst = runtimeSpec.systemCommandResolutionStrategy === 'known-user-first-runnable';
  const filtered: string[] = [];
  for (const candidate of candidates) {
    const commands = knownUserFirst
      ? [candidate.knownUserCommand, candidate.pathCommand]
      : [candidate.pathCommand, candidate.knownUserCommand];
    for (const command of commands) {
      if (!command) continue;
      if (runtimeSpec.alternativeBinaryNames?.length) {
        try {
          const normalize = (name: string) => process.platform === 'win32'
            ? name.toLowerCase().replace(/\.(exe|cmd|bat|com)$/i, '') : name;
          if (normalize(basename(realpathSync(command))) !== normalize(runtimeSpec.binaryName)) continue;
        } catch { continue; }
      }
      filtered.push(command);
    }
  }
  return filtered;
}

export async function isAgentCliPathRunnableAsync(
  commandPath: string,
  processEnv: NodeJS.ProcessEnv,
  runtimeOptions: RuntimeResolutionOptions,
): Promise<boolean> {
  if (!agentCliPathRequiresJavaScriptRuntime(commandPath)) {
    return true;
  }
  return Boolean(await resolveAgentCliJavaScriptRuntimeCommandAsync(commandPath, processEnv, runtimeOptions));
}

async function resolveAgentCliSystemCommandAsync(
  runtimeSpec: AgentCliRuntimeDescriptor,
  processEnv: NodeJS.ProcessEnv,
  runtimeOptions: RuntimeResolutionOptions,
): Promise<string | null> {
  const knownUserFirst = runtimeSpec.systemCommandResolutionStrategy === 'known-user-first-runnable';
  for (const command of collectAgentCliSystemCandidatesForRuntime(runtimeSpec, processEnv, runtimeOptions)) {
    if (!knownUserFirst || await isAgentCliPathRunnableAsync(command, processEnv, runtimeOptions)) {
      return command;
    }
  }
  return null;
}

/**
 * Async single-owner runtime CLI resolver that avoids statically loading Zod,
 * `@happier-dev/agents/cli/runtime`, or `managedJavaScriptRuntime` (`tar`/`yauzl`)
 * unless the resolved executable actually needs them.
 */
export async function resolveAgentCliCommandForRuntimeAsync(
  runtimeSpec: AgentCliRuntimeDescriptor,
  opts: AgentCliCommandResolutionOptions = {},
): Promise<AgentCliCommandResolution | null> {
  const processEnv = opts.processEnv ?? process.env;

  if (opts.sourcePolicy === 'managed_only') {
    const managedCommand = resolveAgentCliManagedCommandForRuntime(runtimeSpec, processEnv);
    if (managedCommand && await isAgentCliPathRunnableAsync(managedCommand, processEnv, opts)) {
      return { source: 'managed', command: managedCommand };
    }
    return null;
  }

  if (opts.sourcePolicy === 'member') {
    const memberProcessEnv = { ...processEnv, PATH: '' };
    const sharedProcessEnv = opts.memberSharedManagedToolsRoot
      ? { ...memberProcessEnv, HAPPIER_MANAGED_TOOLS_ROOT: opts.memberSharedManagedToolsRoot }
      : undefined;
    const systemCommand = await resolveAgentCliSystemCommandAsync(runtimeSpec, memberProcessEnv, opts);
    if (systemCommand && (await isAgentCliPathRunnableAsync(systemCommand, memberProcessEnv, opts)
      || sharedProcessEnv && await isAgentCliPathRunnableAsync(systemCommand, sharedProcessEnv, opts))) {
      return { source: 'system', command: systemCommand };
    }
    const managedCommand = resolveAgentCliManagedCommandForRuntime(runtimeSpec, processEnv);
    if (managedCommand && await isAgentCliPathRunnableAsync(managedCommand, processEnv, opts)) {
      return { source: 'managed', command: managedCommand };
    }
    if (sharedProcessEnv) {
      const sharedCommand = resolveAgentCliManagedCommandForRuntime(runtimeSpec, sharedProcessEnv);
      if (sharedCommand && await isAgentCliPathRunnableAsync(sharedCommand, sharedProcessEnv, opts)) {
        return { source: 'managed', command: sharedCommand, readOnly: true };
      }
    }
    return null;
  }

  const rawOverride = readAgentCliOverrideForRuntime(runtimeSpec, processEnv);
  if (rawOverride) {
    const override = resolveAgentCliOverrideForRuntime(runtimeSpec, processEnv, opts);
    if (!override) return null;
    if (!await isAgentCliPathRunnableAsync(override, processEnv, opts)) return null;
    return { source: 'override', command: override };
  }

  const systemCommand = await resolveAgentCliSystemCommandAsync(runtimeSpec, processEnv, opts);
  const managedCommand = resolveAgentCliManagedCommandForRuntime(runtimeSpec, processEnv);
  const sourcePreference = await readBackendCliSourcePreferenceForAgentAsync(
    runtimeSpec.id,
    runtimeSpec.sourcePreferenceDefault,
    processEnv,
  );

  if (sourcePreference === 'managed-first') {
    if (managedCommand && await isAgentCliPathRunnableAsync(managedCommand, processEnv, opts)) {
      return { source: 'managed', command: managedCommand };
    }
    if (systemCommand && await isAgentCliPathRunnableAsync(systemCommand, processEnv, opts)) {
      return { source: 'system', command: systemCommand };
    }
    return null;
  }

  if (systemCommand && await isAgentCliPathRunnableAsync(systemCommand, processEnv, opts)) {
    return { source: 'system', command: systemCommand };
  }
  if (managedCommand && await isAgentCliPathRunnableAsync(managedCommand, processEnv, opts)) {
    return { source: 'managed', command: managedCommand };
  }
  return null;
}
