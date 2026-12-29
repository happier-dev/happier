import { accessSync, constants as fsConstants } from 'node:fs';
import { access, readFile, realpath } from 'node:fs/promises';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

import {
  getReleaseRingCatalogEntry,
  PUBLIC_RELEASE_RING_IDS,
  normalizePublicReleaseRingId,
  resolveCliInvokerNameForPublicRing,
  resolvePublicReleaseRingIdForCliInvokerName,
  type PublicReleaseRingId,
  type PublicReleaseRingLabel,
} from '@happier-dev/release-runtime/releaseRings';

import { FIRST_PARTY_COMPONENT_IDS, type FirstPartyComponentId } from '../../firstPartyRuntime/componentCatalog.js';
import { resolveFirstPartyInstallLayout } from '../../firstPartyRuntime/installLayout.js';
import { resolveRelayRuntimeDefaults } from '../../firstPartyRuntime/relayRuntime.js';
import { resolveInstalledFirstPartyComponentPaths } from '../../firstPartyRuntime/resolveInstalledComponentPaths.js';
import { resolveDesiredShimTargets } from '../../firstPartyRuntime/resolveDesiredShimTargets.js';
import { resolveWindowsNpmShimTarget } from '../../firstPartyRuntime/npmGlobalPackageLocation.js';
import { normalizePathForComparison } from '../../path/pathShape.js';
import { resolveWindowsCommandInvocation, resolveWindowsCommandOnPath } from '../../process/windows/resolveWindowsCommandInvocation.js';
import type { HappierActiveInvocation, HappierInstallation, HappierInstallationInventory, HappierInstallationSource } from '../types.js';
import { isHappierRuntimePathWithinRoot, normalizeHappierRuntimePath } from '../runtimePathMatching.js';

type DiscoverFs = Readonly<{
  access?: typeof access;
  readFile?: typeof readFile;
  realpath?: typeof realpath;
}>;

type DiscoverCommandRunner = Readonly<{
  run?: (input: Readonly<{ cmd: string; args: readonly string[] }>) => string | null;
}>;

function uniqueById<T extends { id: string }>(items: readonly T[]): T[] {
  const byId = new Map<string, T>();
  for (const item of items) {
    byId.set(item.id, item);
  }
  return [...byId.values()];
}

async function pathExists(path: string, fsApi: DiscoverFs): Promise<boolean> {
  try {
    await (fsApi.access ?? access)(path, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function readJsonVersion(packageJsonPath: string, fsApi: DiscoverFs): Promise<string | null> {
  try {
    const raw = await (fsApi.readFile ?? readFile)(packageJsonPath, 'utf8');
    const parsed = JSON.parse(String(raw)) as { version?: unknown };
    const version = typeof parsed.version === 'string' ? parsed.version.trim() : '';
    return version || null;
  } catch {
    return null;
  }
}

async function readTrimmedText(path: string, fsApi: DiscoverFs): Promise<string | null> {
  try {
    const value = String(await (fsApi.readFile ?? readFile)(path, 'utf8')).trim();
    return value || null;
  } catch {
    return null;
  }
}

async function resolveRealPathSafe(path: string, fsApi: DiscoverFs): Promise<string | null> {
  try {
    return await (fsApi.realpath ?? realpath)(path);
  } catch {
    return null;
  }
}

function installationComponentsFor(componentId: FirstPartyComponentId): string[] {
  if (componentId === 'happier-cli') {
    return ['happier-cli', 'happier-daemon'];
  }
  return [componentId];
}

function createManagedInstallationId(params: Readonly<{
  ring: PublicReleaseRingLabel | null;
  currentPath: string;
}>): string {
  return `managed:${params.ring ?? 'unknown'}:${params.currentPath}`;
}

function inferVersionFromManagedRealPath(realPath: string | null): string | null {
  const normalized = String(realPath ?? '').trim();
  if (!normalized) {
    return null;
  }
  const versionId = basename(normalized);
  if (!versionId || versionId === 'current' || versionId === 'previous') {
    return null;
  }
  const parentDir = basename(dirname(normalized));
  return parentDir === 'versions' ? versionId : null;
}

async function resolveManagedInstallationVersion(params: Readonly<{
  currentPath: string;
  installRoot: string;
  realPath: string | null;
  fsApi: DiscoverFs;
}>): Promise<string | null> {
  return (
    await readJsonVersion(join(params.currentPath, 'package.json'), params.fsApi)
    ?? await readJsonVersion(join(params.realPath ?? '', 'package.json'), params.fsApi)
    ?? await readTrimmedText(join(params.installRoot, 'current.version'), params.fsApi)
    ?? inferVersionFromManagedRealPath(params.realPath)
  );
}

const DISCOVERY_PROBE_CONCURRENCY = 6;

function createConcurrencyLimiter(limit: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= limit) {
      await new Promise<void>((resolve) => {
        waiting.push(resolve);
      });
    }
    active += 1;
    try {
      return await task();
    } finally {
      active -= 1;
      const next = waiting.shift();
      next?.();
    }
  };
}

function wrapFsWithLimiter(fsApi: DiscoverFs, limit: <T>(task: () => Promise<T>) => Promise<T>): DiscoverFs {
  const accessFn = fsApi.access ?? access;
  const readFileFn = fsApi.readFile ?? readFile;
  const realpathFn = fsApi.realpath ?? realpath;
  return {
    access: ((...args: Parameters<typeof access>) => limit(() => accessFn(...args))) as typeof access,
    readFile: ((...args: Parameters<typeof readFile>) => limit(() => readFileFn(...args))) as typeof readFile,
    realpath: ((...args: Parameters<typeof realpath>) => limit(() => realpathFn(...args))) as typeof realpath,
  };
}

async function mapWithBoundedConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex;
        nextIndex += 1;
        results[index] = await worker(items[index]!, index);
      }
    }),
  );
  return results;
}

async function discoverManagedInstallationEntries(params: Readonly<{
  processEnv: NodeJS.ProcessEnv;
  fsApi: DiscoverFs;
}>): Promise<HappierInstallation[]> {
  const componentIds: FirstPartyComponentId[] = ['happier-cli', 'hstack', 'happier-server', 'mutagen-engine'];
  const targets: Array<Readonly<{ componentId: FirstPartyComponentId; channel: PublicReleaseRingId }>> = [];
  for (const componentId of componentIds) {
    for (const channel of PUBLIC_RELEASE_RING_IDS) {
      targets.push({ componentId, channel });
    }
  }
  const probed = await mapWithBoundedConcurrency(
    targets,
    DISCOVERY_PROBE_CONCURRENCY,
    async ({ componentId, channel }): Promise<HappierInstallation | null> => {
      const paths = resolveInstalledFirstPartyComponentPaths({
        componentId,
        channel,
        processEnv: params.processEnv,
      });
      const currentPath = paths.resolvedCurrentPath ?? paths.currentPath;
      const nodeEntrypointPath = paths.resolvedNodeEntrypointPath ?? paths.nodeEntrypointPath;
      const [hasCurrent, hasBinary, hasEntrypoint] = await Promise.all([
        pathExists(currentPath, params.fsApi),
        pathExists(paths.resolvedBinaryPath ?? paths.binaryPath, params.fsApi),
        nodeEntrypointPath ? pathExists(nodeEntrypointPath, params.fsApi) : Promise.resolve(false),
      ]);
      if (!hasCurrent && !hasBinary && !hasEntrypoint) {
        return null;
      }
      const installLayout = resolveFirstPartyInstallLayout({ componentId, channel, processEnv: params.processEnv });
      const realPath = await resolveRealPathSafe(currentPath, params.fsApi);
      const version = await resolveManagedInstallationVersion({
        currentPath,
        installRoot: installLayout.installRoot,
        realPath,
        fsApi: params.fsApi,
      });
      const ring = getReleaseRingCatalogEntry(channel).publicLabel;
      return {
        id: createManagedInstallationId({ ring, currentPath: paths.currentPath }),
        source: componentId === 'hstack' ? 'stackManaged' : 'firstPartyManaged',
        components: installationComponentsFor(componentId),
        ring,
        version,
        path: paths.currentPath,
        realPath,
        shimName: basename(paths.shimPaths[0] ?? '') || null,
        onPath: false,
        pathOrder: null,
        managedRoot: installLayout.installRoot,
        packageManager: null,
      };
    },
  );
  return probed.filter((entry): entry is HappierInstallation => entry !== null);
}

type SelfHostRuntimeState = Readonly<{
  channel: PublicReleaseRingId | null;
  mode: 'user' | 'system' | null;
  version: string | null;
}>;

async function readSelfHostRuntimeState(params: Readonly<{
  installRoot: string;
  fsApi: DiscoverFs;
}>): Promise<SelfHostRuntimeState | null> {
  try {
    const raw = await (params.fsApi.readFile ?? readFile)(join(params.installRoot, 'self-host-state.json'), 'utf8');
    const parsed = JSON.parse(String(raw)) as {
      channel?: unknown;
      mode?: unknown;
      version?: unknown;
    };
    const channel = normalizePublicReleaseRingId(parsed.channel) || null;
    const rawMode = String(parsed.mode ?? '').trim();
    const mode = rawMode === 'user' || rawMode === 'system' ? rawMode : null;
    const version = typeof parsed.version === 'string' && parsed.version.trim()
      ? parsed.version.trim()
      : null;
    return { channel, mode, version };
  } catch {
    return null;
  }
}

async function discoverSelfHostInstallationEntries(params: Readonly<{
  processEnv: NodeJS.ProcessEnv;
  fsApi: DiscoverFs;
}>): Promise<HappierInstallation[]> {
  const platform = process.platform;
  const executableName = platform === 'win32' ? 'happier-server.exe' : 'happier-server';
  const targets: Array<Readonly<{ channel: PublicReleaseRingId; mode: 'user' | 'system' }>> = [];
  for (const channel of PUBLIC_RELEASE_RING_IDS) {
    for (const mode of ['user', 'system'] as const) {
      targets.push({ channel, mode });
    }
  }

  const probed = await mapWithBoundedConcurrency(
    targets,
    DISCOVERY_PROBE_CONCURRENCY,
    async ({ channel, mode }): Promise<HappierInstallation | null> => {
      const defaults = resolveRelayRuntimeDefaults({
        channel,
        mode,
        platform,
        homeDir: params.processEnv.HOME ?? params.processEnv.USERPROFILE ?? '',
      });
      const installRoot = defaults.installRoot;
      const binaryPath = join(installRoot, 'bin', executableName);
      const [hasState, hasBinary] = await Promise.all([
        pathExists(join(installRoot, 'self-host-state.json'), params.fsApi),
        pathExists(binaryPath, params.fsApi),
      ]);
      if (!hasState && !hasBinary) {
        return null;
      }

      const shimPath = join(defaults.binDir, executableName);
      const [state, hasShim, realPath] = await Promise.all([
        readSelfHostRuntimeState({ installRoot, fsApi: params.fsApi }),
        pathExists(shimPath, params.fsApi),
        resolveRealPathSafe(installRoot, params.fsApi),
      ]);
      const resolvedChannel = state?.channel ?? channel;
      const ring = getReleaseRingCatalogEntry(resolvedChannel).publicLabel;

      return {
        id: `selfHostManaged:${mode}:${ring}:${installRoot}`,
        source: 'selfHostManaged',
        components: ['happier-server'],
        ring,
        version: state?.version ?? null,
        path: installRoot,
        realPath,
        shimName: hasShim ? 'happier-server' : null,
        onPath: false,
        pathOrder: null,
        managedRoot: installRoot,
        packageManager: null,
      };
    },
  );

  return probed.filter((entry): entry is HappierInstallation => entry !== null);
}

function resolveCommandPathsOnPath(command: string, processEnv: NodeJS.ProcessEnv): string[] {
  const isWindows = process.platform === 'win32';
  const dirs = String(processEnv.PATH ?? (isWindows ? processEnv.Path : '') ?? '')
    .split(delimiter).map((value) => value.trim()).filter(Boolean);
  const extensions = isWindows
    ? (processEnv.PATHEXT ?? processEnv.Pathext ?? '.EXE;.CMD;.BAT;.COM').split(';').map((value) => value.trim()).filter(Boolean)
    : [''];
  const seen = new Set<string>();
  const matches: string[] = [];

  for (const dir of dirs) {
    for (const extension of extensions) {
      const candidate = isWindows && extension && !command.toLowerCase().endsWith(extension.toLowerCase())
        ? join(dir, `${command}${extension}`)
        : join(dir, command);
      try {
        accessSync(candidate, isWindows ? fsConstants.F_OK : fsConstants.F_OK | fsConstants.X_OK);
        const resolvedCandidate = resolve(candidate);
        if (!seen.has(resolvedCandidate)) {
          seen.add(resolvedCandidate);
          matches.push(resolvedCandidate);
        }
      } catch {
        continue;
      }
    }
  }
  if (matches.length === 0 && process.platform === 'win32') {
    const fallback = resolveWindowsCommandOnPath(command, processEnv);
    if (fallback) matches.push(fallback);
  }
  return matches;
}

function defaultCommandRunner(input: Readonly<{ cmd: string; args: readonly string[] }>, env: NodeJS.ProcessEnv): string | null {
  try {
    const invocation = resolveWindowsCommandInvocation({ command: input.cmd, args: [...input.args], env });
    const result = spawnSync(invocation.command, invocation.args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
      env,
      encoding: 'utf8',
    });
    return result.status === 0 ? result.stdout.trim() || null : null;
  } catch {
    return null;
  }
}

function inferRingFromVersion(version: string | null): PublicReleaseRingLabel | null {
  const normalized = String(version ?? '').trim().toLowerCase();
  if (!normalized) return null;
  if (normalized.includes('preview')) return 'preview';
  if (normalized.includes('dev')) return 'dev';
  return 'stable';
}

async function discoverNpmInstallationEntries(params: Readonly<{
  processEnv: NodeJS.ProcessEnv;
  fsApi: DiscoverFs;
  commands?: DiscoverCommandRunner;
}>): Promise<HappierInstallation[]> {
  const runner = params.commands?.run ?? ((input) => defaultCommandRunner(input, params.processEnv));
  const npmExecutable = process.platform === 'win32'
    ? resolveWindowsCommandOnPath('npm', params.processEnv)
    : resolveCommandPathsOnPath('npm', params.processEnv)[0];
  if (!npmExecutable && params.commands?.run === undefined) {
    return [];
  }

  const prefix = String(runner({ cmd: npmExecutable || 'npm', args: ['prefix', '-g'] }) ?? '').trim();
  const npmRoot = String(runner({ cmd: npmExecutable || 'npm', args: ['root', '-g'] }) ?? '').trim();
  if (!prefix && !npmRoot) {
    return [];
  }

  const packageRoots = [
    {
      packageDir: npmRoot ? join(npmRoot, '@happier-dev', 'cli') : '',
      components: ['happier-cli', 'happier-daemon'],
    },
    {
      packageDir: npmRoot ? join(npmRoot, '@happier-dev', 'stack') : '',
      components: ['hstack'],
    },
  ];

  const entries: HappierInstallation[] = [];
  for (const packageRoot of packageRoots) {
    if (!packageRoot.packageDir || !(await pathExists(packageRoot.packageDir, params.fsApi))) {
      continue;
    }
    const version = await readJsonVersion(join(packageRoot.packageDir, 'package.json'), params.fsApi);
    entries.push({
      id: `npmGlobal:${packageRoot.packageDir}`,
      source: 'npmGlobal',
      components: [...packageRoot.components],
      ring: packageRoot.components.includes('hstack') ? null : inferRingFromVersion(version),
      version,
      path: packageRoot.packageDir,
      realPath: await resolveRealPathSafe(packageRoot.packageDir, params.fsApi),
      shimName: null,
      onPath: false,
      pathOrder: null,
      managedRoot: prefix || null,
      packageManager: packageRoot.components.includes('happier-cli')
        ? {
          kind: 'npmGlobal',
          executablePath: npmExecutable || null,
          packageName: '@happier-dev/cli',
        }
        : {
          kind: 'npmGlobal',
          executablePath: npmExecutable || null,
          packageName: '@happier-dev/stack',
        },
    });
  }
  return entries;
}

async function resolveInstallationRealPath(command: string, fsApi: DiscoverFs): Promise<string | null> {
  if (process.platform === 'win32' && /\.(?:cmd|ps1)$/iu.test(command)) {
    const script = await readTrimmedText(command, fsApi);
    const target = script && resolveWindowsNpmShimTarget(command, script);
    if (target) {
      const realTarget = await resolveRealPathSafe(target, fsApi);
      if (realTarget) return realTarget;
    }
  }
  return resolveRealPathSafe(command, fsApi);
}

async function findNearestPackageVersion(startPath: string, fsApi: DiscoverFs): Promise<string | null> {
  let currentDir = dirname(startPath);
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = join(currentDir, 'package.json');
    const version = await readJsonVersion(candidate, fsApi);
    if (version) {
      return version;
    }
    const parent = dirname(currentDir);
    if (parent === currentDir) break;
    currentDir = parent;
  }
  return null;
}

function classifyPathInstallation(params: Readonly<{
  commandName: string;
  commandPath: string;
  realPath: string | null;
  managedInstallations: readonly HappierInstallation[];
  windowsCliShims: ReadonlyMap<string, HappierInstallation>;
}>): Readonly<{
  source: HappierInstallationSource;
  ring: PublicReleaseRingLabel | null;
  components: string[];
  managedMatch: HappierInstallation | null;
}> {
  const resolvedPath = params.realPath ?? params.commandPath;
  const ringId = resolvePublicReleaseRingIdForCliInvokerName(params.commandName);
  const ring = ringId ? getReleaseRingCatalogEntry(ringId).publicLabel : null;
  const windowsShimMatch = params.windowsCliShims.size > 0
    ? params.windowsCliShims.get(normalizePathForComparison(params.commandPath))
    : undefined;
  const managedMatch = windowsShimMatch ?? params.managedInstallations.find((entry) => {
    const candidates = [entry.path, entry.realPath].filter((value): value is string => Boolean(value));
    return candidates.some((candidate) => isHappierRuntimePathWithinRoot(resolvedPath, candidate));
  }) ?? null;
  if (managedMatch) {
    return {
      source: managedMatch.source,
      ring: managedMatch.ring,
      components: managedMatch.components,
      managedMatch,
    };
  }
  if (resolvedPath.includes('/node_modules/@happier-dev/cli/') || resolvedPath.includes('\\node_modules\\@happier-dev\\cli\\')) {
    return { source: 'npmGlobal', ring: ring ?? 'stable', components: ['happier-cli', 'happier-daemon'], managedMatch: null };
  }
  if (resolvedPath.includes('/node_modules/@happier-dev/stack/') || resolvedPath.includes('\\node_modules\\@happier-dev\\stack\\')) {
    return { source: 'npmGlobal', ring: null, components: ['hstack'], managedMatch: null };
  }
  if (resolvedPath.endsWith('/apps/cli/bin/happier-dev.mjs') || resolvedPath.endsWith('\\apps\\cli\\bin\\happier-dev.mjs')) {
    return {
      source: 'fromSource',
      ring: 'dev',
      components: ['happier-cli', 'happier-daemon'],
      managedMatch: null,
    };
  }
  if (resolvedPath.endsWith('/apps/cli/bin/happier.mjs') || resolvedPath.endsWith('\\apps\\cli\\bin\\happier.mjs')) {
    return {
      source: 'fromSource',
      ring: (() => {
        const ringId = resolvePublicReleaseRingIdForCliInvokerName(params.commandName);
        return ringId ? getReleaseRingCatalogEntry(ringId).publicLabel : 'stable';
      })(),
      components: ['happier-cli', 'happier-daemon'],
      managedMatch: null,
    };
  }
  if (resolvedPath.endsWith('/apps/stack/bin/hstack.mjs') || resolvedPath.endsWith('\\apps\\stack\\bin\\hstack.mjs')) {
    return { source: 'fromSource', ring: null, components: ['hstack'], managedMatch: null };
  }
  return {
    source: 'pathBinary',
    ring,
    components: params.commandName === 'hstack' ? ['hstack'] : params.commandName === 'happier-server' ? ['happier-server'] : ['happier-cli', 'happier-daemon'],
    managedMatch: null,
  };
}

async function discoverPathInstallationEntries(params: Readonly<{
  processEnv: NodeJS.ProcessEnv;
  fsApi: DiscoverFs;
  managedInstallations: readonly HappierInstallation[];
  windowsCliShims: ReadonlyMap<string, HappierInstallation>;
}>): Promise<HappierInstallation[]> {
  const commandNames = [...PUBLIC_RELEASE_RING_IDS.map(resolveCliInvokerNameForPublicRing), 'hstack', 'happier-server'];
  const candidates: Array<Readonly<{ commandName: string; commandPath: string; pathOrder: number }>> = [];
  for (const commandName of commandNames) {
    const commandPaths = resolveCommandPathsOnPath(commandName, params.processEnv);
    for (let pathOrder = 0; pathOrder < commandPaths.length; pathOrder += 1) {
      candidates.push({ commandName, commandPath: commandPaths[pathOrder]!, pathOrder });
    }
  }
  const observations = await mapWithBoundedConcurrency(
    candidates,
    DISCOVERY_PROBE_CONCURRENCY,
    async ({ commandName, commandPath, pathOrder }): Promise<HappierInstallation> => {
      const realPath = await resolveInstallationRealPath(commandPath, params.fsApi);
      const classified = classifyPathInstallation({
        commandName,
        commandPath,
        realPath,
        managedInstallations: params.managedInstallations,
        windowsCliShims: params.windowsCliShims,
      });
      if (classified.managedMatch) {
        return {
          ...classified.managedMatch,
          onPath: true,
          shimName: commandName,
          pathOrder,
        };
      }
      return {
        id: `${classified.source}:${realPath ?? commandPath}`,
        source: classified.source,
        components: classified.components,
        ring: classified.ring,
        version: await findNearestPackageVersion(realPath ?? commandPath, params.fsApi),
        path: commandPath,
        realPath,
        shimName: commandName,
        onPath: true,
        pathOrder,
        managedRoot: null,
        packageManager: null,
      };
    },
  );
  const seen = new Set<string>();
  return observations.filter((entry) => {
    const key = `${entry.shimName}:${entry.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function installationContainsInvocationPath(entry: HappierInstallation, invocationPath: string): boolean {
  const normalizedInvocationPath = normalizeHappierRuntimePath(invocationPath);
  if (!normalizedInvocationPath) {
    return false;
  }
  const roots = [entry.path, entry.realPath]
    .map(normalizeHappierRuntimePath)
    .filter((value): value is string => Boolean(value));
  return roots.some((root) => isHappierRuntimePathWithinRoot(normalizedInvocationPath, root));
}

function scoreActiveInvocationMatch(entry: HappierInstallation, invocationPath: string): number {
  const normalizedInvocationPath = normalizeHappierRuntimePath(invocationPath);
  if (!normalizedInvocationPath) {
    return Number.NEGATIVE_INFINITY;
  }

  const normalizedPath = normalizeHappierRuntimePath(entry.path);
  const normalizedRealPath = normalizeHappierRuntimePath(entry.realPath);
  const roots = [normalizedPath, normalizedRealPath].filter((value): value is string => Boolean(value));
  const longestContainingRootLength = roots
    .filter((root) => isHappierRuntimePathWithinRoot(normalizedInvocationPath, root))
    .reduce((longest, root) => Math.max(longest, root.length), 0);

  return (
    (entry.packageManager ? 1_000_000 : 0)
    + (entry.onPath ? 0 : 100_000)
    + longestContainingRootLength
  );
}

async function buildActiveInvocation(params: Readonly<{
  invokedPath: string | null;
  invokerName: string | null;
  installations: readonly HappierInstallation[];
  pathInstallations: readonly HappierInstallation[];
  windowsCliShims: ReadonlyMap<string, HappierInstallation>;
  fsApi: DiscoverFs;
}>): Promise<HappierActiveInvocation | null> {
  const invokedPath = String(params.invokedPath ?? '').trim();
  const invokerName = String(params.invokerName ?? '').trim() || null;
  if (!invokedPath && !invokerName) {
    return null;
  }

  if (invokedPath) {
    const invokedRealPath = await resolveInstallationRealPath(invokedPath, params.fsApi);
    const directMatches = params.installations.filter((entry) => {
      const candidates = [entry.path, entry.realPath].filter((value): value is string => Boolean(value));
      return candidates.includes(invokedPath)
        || (invokedRealPath ? candidates.includes(invokedRealPath) : false)
        || installationContainsInvocationPath(entry, invokedRealPath ?? invokedPath);
    });
    const directMatch = directMatches
      .sort((left, right) => (
        scoreActiveInvocationMatch(right, invokedRealPath ?? invokedPath)
        - scoreActiveInvocationMatch(left, invokedRealPath ?? invokedPath)
      ))[0] ?? null;

    if (directMatch) {
      const invocationRing = directMatch.source === 'npmGlobal' && invokerName
        ? (() => {
            const ringId = resolvePublicReleaseRingIdForCliInvokerName(invokerName);
            return ringId ? getReleaseRingCatalogEntry(ringId).publicLabel : directMatch.ring ?? null;
          })()
        : directMatch.ring ?? null;
      return {
        path: invokedPath,
        realPath: invokedRealPath ?? directMatch.realPath ?? null,
        invokerName,
        ring: invocationRing,
        version: directMatch.version ?? null,
        installationId: directMatch.id ?? null,
      };
    }

    const classified = classifyPathInstallation({
      commandName: invokerName ?? basename(invokedPath).replace(/\.exe$/i, '').replace(/\.m?js$/i, ''),
      commandPath: invokedPath,
      realPath: invokedRealPath,
      managedInstallations: params.installations,
      windowsCliShims: params.windowsCliShims,
    });

    if (classified.managedMatch) {
      return {
        path: invokedPath,
        realPath: classified.managedMatch.realPath ?? invokedRealPath,
        invokerName,
        ring: classified.managedMatch.ring ?? null,
        version: classified.managedMatch.version ?? null,
        installationId: classified.managedMatch.id ?? null,
      };
    }

    return {
      path: invokedPath,
      realPath: invokedRealPath,
      invokerName,
      ring: classified.ring ?? null,
      version: await findNearestPackageVersion(invokedRealPath ?? invokedPath, params.fsApi),
      installationId: `${classified.source}:${invokedRealPath ?? invokedPath}`,
    };
  }

  const installation = params.pathInstallations.find((entry) => entry.shimName === invokerName)
    ?? params.installations.find((entry) => invokerName && entry.shimName === invokerName) ?? null;
  return {
    path: invokedPath || installation?.path || '',
    realPath: installation?.realPath ?? null,
    invokerName,
    ring: installation?.ring ?? null,
    version: installation?.version ?? null,
    installationId: installation?.id ?? null,
  };
}

export async function discoverHappierInstallations(params: Readonly<{
  processEnv?: NodeJS.ProcessEnv;
  invokedPath?: string | null;
  invokerName?: string | null;
  fs?: DiscoverFs;
  commands?: DiscoverCommandRunner;
}> = {}): Promise<HappierInstallationInventory> {
  const processEnv = params.processEnv ?? process.env;
  const fsApi = wrapFsWithLimiter(params.fs ?? {}, createConcurrencyLimiter(DISCOVERY_PROBE_CONCURRENCY));
  const [firstPartyManagedInstallations, selfHostInstallations, npmInstallations] = await Promise.all([
    discoverManagedInstallationEntries({ processEnv, fsApi }),
    discoverSelfHostInstallationEntries({ processEnv, fsApi }),
    discoverNpmInstallationEntries({
      processEnv,
      fsApi,
      commands: params.commands,
    }),
  ]);
  const managedInstallations = uniqueById([...firstPartyManagedInstallations, ...selfHostInstallations]);
  // Windows copies and hardlinks resolve to the shim itself. The publisher's exact
  // shim paths identify the installed payload, including the selected default ring.
  const windowsCliShims = new Map<string, HappierInstallation>();
  if (process.platform === 'win32') {
    for (const installation of firstPartyManagedInstallations) {
      if (!installation.components.includes('happier-cli')) continue;
      const channel = normalizePublicReleaseRingId(installation.ring);
      if (!channel) continue;
      const targets = await resolveDesiredShimTargets({ componentId: 'happier-cli', channel, processEnv });
      for (const { shimPath } of targets) windowsCliShims.set(normalizePathForComparison(shimPath), installation);
    }
  }
  const pathInstallations = await discoverPathInstallationEntries({
    processEnv,
    fsApi,
    managedInstallations,
    windowsCliShims,
  });
  const installations = uniqueById([...managedInstallations, ...pathInstallations, ...npmInstallations])
    .sort((left, right) => left.path.localeCompare(right.path));
  return {
    activeInvocation: await buildActiveInvocation({
      invokedPath: params.invokedPath ?? null,
      invokerName: params.invokerName ?? null,
      installations,
      pathInstallations,
      windowsCliShims,
      fsApi,
    }),
    installations,
    pathInstallations,
  };
}
