import { accessSync, closeSync, constants as fsConstants, existsSync, openSync, readSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, win32 } from 'node:path';

import {
  BUNDLED_AGENT_CONTRIBUTION_IDENTITIES,
  isBundledAgentId,
  type BundledAgentId,
} from '@happier-dev/agents/agent-ids';
import {
  getAgentCliRuntimeSpec,
  type AgentCliRuntimeSpec,
  type AgentCliInstallPlatform,
  type AgentCliManagedInstallSpec,
  type AgentCliSourcePreference,
} from '@happier-dev/agents/cli/runtime';
import * as legacyCustomAcpCompat from '@happier-dev/agents/compat/customAcp';
import { buildBackendTargetKey } from '@happier-dev/protocol/backends/targets/backendTargetRef';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';

import { expandHomeDirPath, resolveHomeDirFromEnvironment } from '../path/expandHomeDirPath.js';
import { resolveExecutableCommand, resolveWindowsCommandPath } from '../process/index.js';
import {
  resolveExplicitJavaScriptRuntimeCommand,
  resolveJavaScriptRuntimeCommand,
} from './managedJavaScriptRuntime.js';
import { resolveManagedToolsRoot } from './managedToolsRoot.js';
import { resolveManagedPackageBin } from './managedPackageBin.js';

export type AgentCliResolutionSource = 'override' | 'system' | 'managed';

/**
 * Request-scoped selection of the sources one resolution may consider.
 *
 * `default` is the ordinary product behavior: an explicit override wins, then
 * the Agent's source preference decides between a system and a managed install.
 *
 * `managed_only` is a strict per-request policy for compositions that may run
 * only the executable they installed and validated themselves — currently the
 * temporary-computer Runner, whose activation-local Home must never launch an
 * endpoint's override, system, or global installation. It is deliberately not a
 * persisted `AgentCliSourcePreference` value: a preference is configurable
 * through the environment, and the whole point of this policy is that the
 * environment cannot widen it.
 *
 * `member` is the isolated-member policy: it ignores endpoint path overrides,
 * then accepts a runnable user/system install or the managed install. The
 * native member launch boundary separately qualifies the selected executable.
 */
export type AgentCliSourcePolicy = 'default' | 'managed_only' | 'member';

export type AgentCliCommandResolution = Readonly<{
  source: AgentCliResolutionSource;
  command: string;
  /** A member may execute explicitly shared code but never update that root. */
  readOnly?: true;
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
    /** The vendor can invoke GitHub CLI by name for native authentication. */
    usesGithubCliFallback?: true;
  }
>;

type RuntimeResolutionOptions = Readonly<{
  cwd?: string;
  isBunRuntime?: boolean;
  currentExecPath?: string | null;
}>;

export type AgentCliJavaScriptRuntimeKind = 'none' | 'node' | 'bun';
/**
 * Lookup ids answered from the generated bundled CLI runtime table.
 *
 * An externally installed Agent carries its own CLI descriptor from its plugin
 * manifest and resolves through the `*ForRuntime` family instead.
 */
type AgentCliLookupId = BundledAgentId | (typeof legacyCustomAcpCompat.LEGACY_COMPAT_AGENT_IDS)[number];

const AGENT_CLI_SOURCE_OVERRIDE_FILE_EXTENSIONS = /\.(?:[cm]?[jt]sx?)$/i;
const AGENT_CLI_SHEBANG_RUNTIME_FILE_EXTENSIONS = /\.(?:[cm]?tsx?|jsx)$/i;

function readBackendCliSourcePreferenceMap(processEnv: NodeJS.ProcessEnv): Partial<Record<string, AgentCliSourcePreference>> {
  const raw = typeof processEnv.HAPPIER_BACKEND_CLI_SOURCE_PREFERENCES_JSON === 'string'
    ? processEnv.HAPPIER_BACKEND_CLI_SOURCE_PREFERENCES_JSON.trim()
    : '';
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(([, value]) => value === 'system-first' || value === 'managed-first'),
    ) as Partial<Record<string, AgentCliSourcePreference>>;
  } catch {
    return {};
  }
}

function getAgentCliRuntimeSpecForLookupId(agentId: AgentCliLookupId): AgentCliRuntimeDescriptor {
  if (legacyCustomAcpCompat.isLegacyCustomAcpAgentId(agentId)) {
    return legacyCustomAcpCompat.getLegacyCustomAcpAgentCliRuntimeSpec();
  }
  // These legacy CLI entrypoints already require a native CLI descriptor;
  // catalog-only Agents use the nullable catalog reader rather than this contract.
  return getAgentCliRuntimeSpec(agentId)!;
}

export function readBackendCliSourcePreferenceForAgent(
  agentId: string,
  sourcePreferenceDefault: AgentCliSourcePreference,
  processEnv: NodeJS.ProcessEnv = process.env,
): AgentCliSourcePreference {
  const preferences = readBackendCliSourcePreferenceMap(processEnv);
  const bundledAgentId = isBundledAgentId(agentId) ? agentId : null;
  const buildTargetKeyV2 = (target: Parameters<typeof buildBackendTargetKeyV2>[0]): string | null => {
    try {
      return buildBackendTargetKeyV2(target);
    } catch {
      return null;
    }
  };
  // Persisted preferences are read, not rewritten, so every spelling a supported
  // writer can produce must resolve: current clients emit the qualified Agent
  // contribution key, released clients emit `backend:<agentId>`, and older ones
  // emit the V1 built-in Agent key or the bare Agent id. Most specific first.
  const qualifiedAgentTargetKeyV2 = bundledAgentId
    ? buildTargetKeyV2({ kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[bundledAgentId] })
    : buildTargetKeyV2({ kind: 'backend', backendId: agentId });
  const backendTargetKeyV2 = `backend:${agentId}`;
  const targetKey = bundledAgentId
    ? buildBackendTargetKey({ kind: 'builtInAgent', agentId: bundledAgentId })
    : null;
  return (qualifiedAgentTargetKeyV2 ? preferences[qualifiedAgentTargetKeyV2] : undefined)
    ?? (targetKey ? preferences[targetKey] : undefined)
    ?? preferences[backendTargetKeyV2]
    ?? preferences[agentId]
    ?? sourcePreferenceDefault;
}

export function readBackendCliSourcePreference(
  agentId: AgentCliLookupId,
  processEnv: NodeJS.ProcessEnv = process.env,
): AgentCliSourcePreference {
  return readBackendCliSourcePreferenceForAgent(
    agentId,
    getAgentCliRuntimeSpecForLookupId(agentId).sourcePreferenceDefault,
    processEnv,
  );
}

function resolveManagedCommandBasename(spec: AgentCliManagedInstallSpec, platform: string): string {
  if (platform !== 'win32') return spec.binaryName;
  return spec.kind === 'github_release_binary' ? `${spec.binaryName}.exe` : `${spec.binaryName}.cmd`;
}

/**
 * A platform an Agent CLI is installed for other than this Machine's own: a
 * Session target (container, VM) of another OS or CPU architecture. Its managed
 * install is staged on this Machine under `tools/targets/<platform>-<arch>/` and
 * never resolved as this Machine's CLI.
 */
export type AgentCliTargetPlatform = Readonly<{ platform: AgentCliInstallPlatform; arch: 'arm64' | 'x64' }>;

function isHostTargetPlatform(target: AgentCliTargetPlatform | undefined): boolean {
  return !target || (target.platform === process.platform && target.arch === process.arch);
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

export function resolveAgentCliOverrideEnvKey(agentId: string): string {
  const normalized = agentId.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').toUpperCase();
  return `HAPPIER_${normalized || agentId.toUpperCase()}_PATH`;
}

export function readAgentCliOverrideForRuntime(
  runtimeSpec: AgentCliRuntimeDescriptor,
  processEnv: NodeJS.ProcessEnv = process.env,
): string | null {
  const envKey = resolveAgentCliOverrideEnvKey(runtimeSpec.id);
  const override = expandHomeDirPath(
    typeof processEnv[envKey] === 'string' ? String(processEnv[envKey]).trim() : '',
    processEnv,
  );
  return override || null;
}

export function readAgentCliOverride(agentId: AgentCliLookupId, processEnv: NodeJS.ProcessEnv = process.env): string | null {
  return readAgentCliOverrideForRuntime(getAgentCliRuntimeSpecForLookupId(agentId), processEnv);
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

function resolveAgentCliOverride(runtimeSpec: AgentCliRuntimeDescriptor, processEnv: NodeJS.ProcessEnv, runtimeOptions: RuntimeResolutionOptions): string | null {
  const override = readAgentCliOverrideForRuntime(runtimeSpec, processEnv);
  if (!override) return null;
  if (process.platform === 'win32') {
    if (!win32.isAbsolute(override)) return resolveExecutableCommand(override, { env: processEnv, cwd: runtimeOptions.cwd });
    const normalizedOverride = resolveWindowsCommandPath(override, processEnv);
    if (normalizedOverride) return normalizedOverride;
  }
  if (!isAbsolute(override)) return null;
  return agentCliCandidatePathExists(runtimeSpec, override) ? override : null;
}

export function resolveAgentCliManagedInstallRootForRuntime(
  runtimeSpec: Pick<AgentCliRuntimeDescriptor, 'id'> & Partial<Pick<AgentCliRuntimeDescriptor, 'managedInstall'>>,
  opts: Readonly<{ happyHomeDir?: string | null; processEnv?: NodeJS.ProcessEnv; target?: AgentCliTargetPlatform }> = {},
): string {
  const processEnv = opts.processEnv ?? process.env;
  const env = typeof opts.happyHomeDir === 'string' && opts.happyHomeDir.trim().length > 0
    ? { ...processEnv, HAPPIER_HOME_DIR: opts.happyHomeDir.trim() }
    : processEnv;
  // On-disk layout contract: tools/providers/<agentId> is where existing managed installs live (kept in R.16).
  // Another platform's install (a Session target) is staged beside it; this Machine's own platform is the one root.
  // A pinned release names its own root there, so a catalog pin change stages that release instead of reusing the old one.
  if (!isHostTargetPlatform(opts.target)) {
    const root = join(resolveManagedToolsRoot(env), 'targets', `${opts.target!.platform}-${opts.target!.arch}`, 'providers', runtimeSpec.id);
    const releaseTag = runtimeSpec.managedInstall?.kind === 'github_release_binary' ? runtimeSpec.managedInstall.releaseTag : undefined;
    return releaseTag ? join(root, releaseTag) : root;
  }
  return join(resolveManagedToolsRoot(env), 'providers', runtimeSpec.id);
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

export function resolveAgentCliManagedCommandPath(
  agentId: AgentCliLookupId,
  opts: Readonly<{ happyHomeDir?: string | null; processEnv?: NodeJS.ProcessEnv }> = {},
): string {
  return resolveAgentCliManagedCommandPathForRuntime(getAgentCliRuntimeSpecForLookupId(agentId), opts);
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

function resolveBunRuntimeCommand(
  commandPath: string,
  processEnv: Readonly<Record<string, string | undefined>>,
  runtimeOptions: RuntimeResolutionOptions,
): string | null {
  const explicitRuntime = resolveExplicitJavaScriptRuntimeCommand(processEnv, runtimeOptions.cwd);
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

export function resolveAgentCliJavaScriptRuntimeCommand(
  commandPath: string,
  processEnv: Readonly<Record<string, string | undefined>>,
  runtimeOptions: RuntimeResolutionOptions,
): string | null {
  const runtimeKind = resolveAgentCliJavaScriptRuntimeKind(commandPath);
  if (runtimeKind === 'none') return null;
  if (runtimeKind === 'bun') {
    return resolveBunRuntimeCommand(commandPath, processEnv, runtimeOptions);
  }
  return resolveJavaScriptRuntimeCommand({
    isBunRuntime: runtimeOptions.isBunRuntime ?? (typeof process.versions.bun === 'string'),
    processEnv,
    currentExecPath: runtimeOptions.currentExecPath,
    cwd: runtimeOptions.cwd,
  });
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

function resolveAgentCliSystemCommand(
  runtimeSpec: AgentCliRuntimeDescriptor,
  processEnv: NodeJS.ProcessEnv,
  runtimeOptions: RuntimeResolutionOptions,
): string | null {
  const binaryNames = [runtimeSpec.binaryName, ...(runtimeSpec.alternativeBinaryNames ?? [])];
  const candidates = binaryNames.map((binaryName) => ({
    binaryName,
    knownUserCommand: resolveCommandInKnownUserDirs(runtimeSpec, binaryName, processEnv),
    pathCommand: resolveExecutableCommand(binaryName, { env: processEnv, cwd: runtimeOptions.cwd }),
  }));
  const knownUserFirst = runtimeSpec.systemCommandResolutionStrategy === 'known-user-first-runnable';
  for (const candidate of candidates) {
    const commands = knownUserFirst
      ? [candidate.knownUserCommand, candidate.pathCommand]
      : [candidate.pathCommand, candidate.knownUserCommand];
    for (const command of commands) {
      if (!command) continue;
      if (candidate.binaryName !== runtimeSpec.binaryName) {
        // Alternative names are aliases of the declared CLI, not independent
        // products. Cursor's installer, for example, links `agent` to
        // `cursor-agent`; another product can also own `agent` on PATH.
        // Resolve filesystem identity without executing a potentially
        // interactive program during detection, install checks or startup.
        try {
          const normalize = (name: string) => process.platform === 'win32'
            ? name.toLowerCase().replace(/\.(exe|cmd|bat|com)$/i, '') : name;
          if (normalize(basename(realpathSync(command))) !== normalize(runtimeSpec.binaryName)) continue;
        } catch { continue; }
      }
      if (!knownUserFirst || isAgentCliPathRunnable(command, processEnv, runtimeOptions)) return command;
    }
  }
  return null;
}

function resolveAgentCliManagedCommand(runtimeSpec: AgentCliRuntimeDescriptor, processEnv: NodeJS.ProcessEnv): string | null {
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

export function isAgentCliPathRunnable(
  commandPath: string,
  processEnv: NodeJS.ProcessEnv,
  runtimeOptions: RuntimeResolutionOptions,
): boolean {
  if (!agentCliPathRequiresJavaScriptRuntime(commandPath)) {
    return true;
  }

  return Boolean(resolveAgentCliJavaScriptRuntimeCommand(commandPath, processEnv, runtimeOptions));
}

export function resolveAgentCliCommand(
  agentId: AgentCliLookupId,
  opts: AgentCliCommandResolutionOptions = {},
): AgentCliCommandResolution | null {
  return resolveAgentCliCommandForRuntime(getAgentCliRuntimeSpecForLookupId(agentId), opts);
}

export function resolveAgentCliCommandForRuntime(
  runtimeSpec: AgentCliRuntimeDescriptor,
  opts: AgentCliCommandResolutionOptions = {},
): AgentCliCommandResolution | null {
  const processEnv = opts.processEnv ?? process.env;

  if (opts.sourcePolicy === 'managed_only') {
    const managedCommand = resolveAgentCliManagedCommand(runtimeSpec, processEnv);
    if (managedCommand && isAgentCliPathRunnable(managedCommand, processEnv, opts)) {
      return { source: 'managed', command: managedCommand };
    }
    return null;
  }

  if (opts.sourcePolicy === 'member') {
    // A member may use its own vendor/user install, but never an executable
    // inherited from the endpoint daemon's PATH. Known user directories are
    // resolved from the member launch environment below.
    const memberProcessEnv = { ...processEnv, PATH: '' };
    const sharedProcessEnv = opts.memberSharedManagedToolsRoot
      ? { ...memberProcessEnv, HAPPIER_MANAGED_TOOLS_ROOT: opts.memberSharedManagedToolsRoot }
      : undefined;
    const systemCommand = resolveAgentCliSystemCommand(runtimeSpec, memberProcessEnv, opts);
    if (systemCommand && (isAgentCliPathRunnable(systemCommand, memberProcessEnv, opts)
      || sharedProcessEnv && isAgentCliPathRunnable(systemCommand, sharedProcessEnv, opts))) {
      return { source: 'system', command: systemCommand };
    }
    const managedCommand = resolveAgentCliManagedCommand(runtimeSpec, processEnv);
    if (managedCommand && isAgentCliPathRunnable(managedCommand, processEnv, opts)) {
      return { source: 'managed', command: managedCommand };
    }
    if (sharedProcessEnv) {
      const sharedCommand = resolveAgentCliManagedCommand(runtimeSpec, sharedProcessEnv);
      if (sharedCommand && isAgentCliPathRunnable(sharedCommand, sharedProcessEnv, opts)) {
        return { source: 'managed', command: sharedCommand, readOnly: true };
      }
    }
    return null;
  }

  const rawOverride = readAgentCliOverrideForRuntime(runtimeSpec, processEnv);
  if (rawOverride) {
    const override = resolveAgentCliOverride(runtimeSpec, processEnv, opts);
    if (!override) return null;
    if (!isAgentCliPathRunnable(override, processEnv, opts)) return null;
    return { source: 'override', command: override };
  }

  const systemCommand = resolveAgentCliSystemCommand(runtimeSpec, processEnv, opts);
  const managedCommand = resolveAgentCliManagedCommand(runtimeSpec, processEnv);
  const sourcePreference = readBackendCliSourcePreferenceForAgent(
    runtimeSpec.id,
    runtimeSpec.sourcePreferenceDefault,
    processEnv,
  );

  if (sourcePreference === 'managed-first') {
    if (managedCommand && isAgentCliPathRunnable(managedCommand, processEnv, opts)) {
      return { source: 'managed', command: managedCommand };
    }
    if (systemCommand && isAgentCliPathRunnable(systemCommand, processEnv, opts)) {
      return { source: 'system', command: systemCommand };
    }
    return null;
  }

  if (systemCommand && isAgentCliPathRunnable(systemCommand, processEnv, opts)) {
    return { source: 'system', command: systemCommand };
  }
  if (managedCommand && isAgentCliPathRunnable(managedCommand, processEnv, opts)) {
    return { source: 'managed', command: managedCommand };
  }
  return null;
}
