import { spawn as spawnChild } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, readlink, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHappierTempDir, removeHappierTempDirAsync } from '@happier-dev/cli-common/tempDirs';
import { resolveNativeTypeScriptBin, resolvePluginUiBuildBin } from './toolEntrypoints';
export { resolveNativeTypeScriptBin, resolvePluginUiBuildBin } from './toolEntrypoints';

import type {
  buildManagedPnpmEnvironment,
  ensureManagedPnpmCommand,
  managedPnpmBinPath,
} from '@/packagedRuntime/managedTools/pnpm/managedPnpm';
import type {
  ensureManagedJavaScriptRuntimeCommand,
  managedJavaScriptRuntimeBinPath,
} from '@/packagedRuntime/js/managedJavaScriptRuntime';
import {
  resolveAuthoritativePackagedRuntimeProjectRoot,
} from '@/packagedRuntime/authoritativeRuntimeRoot';
import { isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';
import { resolveWindowsCommandInvocation } from '@happier-dev/cli-common/process';
import { attachPluginAuthorChildAbort, throwIfPluginAuthorAborted } from './abortProcess';
import {
  findRepoRoot,
  type materializePrepublicationWorkspacePackageRoots,
  readBundledWorkspacePackageNames,
  resolveWorkspaceBundlesFromPackageJson,
  resolveWorkspaceSourceDir,
} from '@happier-dev/cli-common/workspaces';
import {
  assertResolvedRuntimeDependencyMatchesDeclaration,
  collectBundledPrepublicationAuthorPackageNames,
  resolveInstalledRuntimePackage,
} from '@happier-dev/cli-common/workspaceRuntimeDependencies';
import { isLoopbackHostname } from '@happier-dev/protocol/server/urls/loopbackHostname';
import type { PluginAuthorAdmissionRefusalCode } from './toolchainDiagnostics';

let cachedToolchainDiagnosticsModule: typeof import('./toolchainDiagnostics') | null = null;
async function loadToolchainDiagnostics() {
  return cachedToolchainDiagnosticsModule ??= await import('./toolchainDiagnostics');
}

import type { ParsedPluginManifestV2 } from '@happier-dev/protocol';
import {
  type PluginDiagnosticSourceLocation,
} from '@/plugins/validation/diagnostics/sourceLocation';
import { PLUGIN_MANIFEST_RELATIVE_PATH } from '@/plugins/store/pathLayout';
import { isPluginAuthorTransientWorkspaceConfig, PLUGIN_AUTHOR_TRANSIENT_PNPM_WORKSPACE_MARKER } from './developmentDependencyInputs';
import {
  cleanupPluginDaemonOutputManifest,
  PLUGIN_DAEMON_OUTPUT_MANIFEST_RELATIVE_PATH,
  readPluginDaemonOutputManifest,
} from './daemonOutputManifest';

const GENERATED_PLUGIN_MANIFEST_POSIX_PATH = '.happier-plugin/plugin.json';
import {
  assertPluginAuthorPrepublicationRuntimeDeclarations,
  PLUGIN_SDK_PACKAGE_NAME,
  isSourceWorkspaceAuthoringAuthority,
  readRuntimePackageJson,
  resolvePackagedCliBundledWorkspacePackageRoot,
  resolvePhysicalBundledWorkspacePackageRoot,
  resolvePluginAuthorSourceWorkspace,
  resolvePluginUiBuildArguments,
  type RuntimePackageJson,
  readPackageJsonRecord,
} from './hostSdkResolution';

export type PluginAuthorToolchainOperation = 'install' | 'typecheck' | 'build' | 'test';

export type PluginAuthorToolchainDiagnostic = Readonly<{
  code:
    | 'plugin_author_invalid_input'
    | 'plugin_author_managed_tool_unavailable'
    | 'plugin_author_tool_failed'
    | PluginAuthorAdmissionRefusalCode;
  message: string;
  /**
   * Where the author has to look, relative to their own project root. The
   * toolchain runs the compiler and the Plugin UI builder with the project
   * root as cwd, so their reported paths already belong to the author's
   * project — this only reads the first one back out of the tool output and
   * proves it is contained by that root.
   */
  source?: PluginDiagnosticSourceLocation;
}>;

export type PluginAuthorToolchainResult =
  | Readonly<{
      ok: true;
      operation: PluginAuthorToolchainOperation;
      projectRoot: string;
    }>
  | Readonly<{
      ok: false;
      operation: PluginAuthorToolchainOperation;
      projectRoot: string;
      diagnostics: readonly PluginAuthorToolchainDiagnostic[];
    }>;

export type PluginAuthorToolchainSpawnInput = Readonly<{
  command: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}>;

export type PluginAuthorToolchainSpawnResult = Readonly<{
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}>;

export type PluginAuthorToolchainSpawnInvocation = PluginAuthorToolchainSpawnInput & Readonly<{
  windowsVerbatimArguments?: boolean;
}>;

export type PluginAuthorToolchainDeps = Readonly<{
  ensureManagedPnpmCommand: typeof ensureManagedPnpmCommand;
  managedPnpmBinPath: typeof managedPnpmBinPath;
  buildManagedPnpmEnvironment: typeof buildManagedPnpmEnvironment;
  ensureManagedJavaScriptRuntimeCommand: typeof ensureManagedJavaScriptRuntimeCommand;
  managedJavaScriptRuntimeBinPath: typeof managedJavaScriptRuntimeBinPath;
  resolveNativeTypeScriptBin: (projectRoot: string) => string;
  resolvePluginUiBuildBin?: (projectRoot: string) => string | null;
  materializeBundledPrepublicationPackages?: (
    packageNames: readonly string[],
    options?: Readonly<{ signal?: AbortSignal }>,
  ) => Promise<PluginAuthorBundledPrepublicationMaterialization>;
  generatePluginActionContracts?: (params: Readonly<{ projectRoot: string }>) => Promise<void>;
  bundlePluginDaemonRuntime?: (projectRoot: string) => Promise<void>;
  spawn: (input: PluginAuthorToolchainSpawnInput) => Promise<PluginAuthorToolchainSpawnResult>;
  processEnv: NodeJS.ProcessEnv;
}>;

export function normalizePluginSdkRegistryOrigin(value: string | null | undefined): string | null {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const parsed = new URL(raw);
  const allowed = parsed.protocol === 'https:'
    || (parsed.protocol === 'http:' && isLoopbackHostname(parsed.hostname));
  if (!allowed || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('Plugin SDK registry must be a credential-free HTTPS origin or loopback HTTP origin');
  }
  return parsed.origin;
}

function resolveProjectRoot(pathLike: string): string {
  const trimmed = pathLike.trim();
  if (!trimmed) throw new Error('Plugin author project root is required');
  return resolve(trimmed);
}

const TRANSIENT_PNPM_WORKSPACE_FILE_NAME = 'pnpm-workspace.yaml';
const PLUGIN_AUTHOR_TYPECHECK_BUILD_INFO_PATH =
  'node_modules/.cache/happier/plugin-author.typecheck.tsbuildinfo';
const PLUGIN_AUTHOR_TEST_OUTPUT_PATH =
  'node_modules/.cache/happier/plugin-author-test';
const PLUGIN_AUTHOR_TEST_BUILD_INFO_PATH =
  'node_modules/.cache/happier/plugin-author-test.tsbuildinfo';

export type PluginAuthorBundledPrepublicationMaterialization = Readonly<{
  packageRootsByName: ReadonlyMap<string, string>;
  cleanup: () => Promise<void>;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

type PrepublicationWorkspaceBundle = Parameters<
  typeof materializePrepublicationWorkspacePackageRoots
>[0]['bundles'][number];

function remapWorkspaceBundleDestinations(params: Readonly<{
  materializationRoot: string;
  bundles: ReadonlyArray<PrepublicationWorkspaceBundle>;
}>): PrepublicationWorkspaceBundle[] {
  return params.bundles.map((bundle) => ({
    ...bundle,
    destDir: join(params.materializationRoot, 'node_modules', ...bundle.packageName.split('/')),
  }));
}

function resolveMaterializedPrepublicationAuthorPackageRoots(
  materializationRoot: string,
  packageNames: readonly string[],
): ReadonlyMap<string, string> {
  return new Map(packageNames.map((packageName) => {
    const packageRoot = resolvePhysicalBundledWorkspacePackageRoot({
      candidatePath: join(materializationRoot, 'node_modules', ...packageName.split('/')),
      allowedRootPath: materializationRoot,
      packageName,
    });
    if (!packageRoot) {
      throw new Error(`The running Happier CLI could not materialize a complete '${packageName}' package`);
    }
    try {
      const manifest = readPackageJsonRecord(join(packageRoot, 'package.json'), `The '${packageName}' package`);
      const runtimeEntrypoint = realpathSync(join(packageRoot, String(manifest.main)));
      const declarationEntrypoint = realpathSync(join(packageRoot, String(manifest.types)));
      if (
        !isCanonicalAbsolutePathInsideRoot(packageRoot, runtimeEntrypoint)
        || !isCanonicalAbsolutePathInsideRoot(packageRoot, declarationEntrypoint)
        || !statSync(runtimeEntrypoint).isFile()
        || !statSync(declarationEntrypoint).isFile()
      ) {
        throw new Error('missing contained package entrypoints');
      }
    } catch {
      throw new Error(`The running Happier CLI could not materialize a complete '${packageName}' package`);
    }
    return [packageName, packageRoot] as const;
  }));
}

export async function materializePrepublicationAuthorWorkspacePackages(params: Readonly<{
  projectRoot: string;
  bundles: ReadonlyArray<PrepublicationWorkspaceBundle>;
  packageNames: readonly string[];
  sourceRuntimeRoot?: string;
  signal?: AbortSignal;
}>): Promise<PluginAuthorBundledPrepublicationMaterialization> {
  const signal = params.signal;
  throwIfPluginAuthorAborted(signal);
  const materializationRoot = createHappierTempDir({ purpose: 'plugin-author-packages' });
  let installRoot: string | undefined;
  try {
    const bundles = remapWorkspaceBundleDestinations({ materializationRoot, bundles: params.bundles });
    const { materializeAuthorPackagesInChild } = await import('./materializationProcess');
    throwIfPluginAuthorAborted(signal);
    const materializedPackageNames = await materializeAuthorPackagesInChild({
      bundles,
      rootPackageNames: params.packageNames,
    }, signal ? { signal } : undefined);
    throwIfPluginAuthorAborted(signal);
    if (params.sourceRuntimeRoot) {
      const runtimeCommand = signal
        ? await defaultEnsureManagedJavaScriptRuntimeCommand(process.env, {}, { signal })
        : await defaultEnsureManagedJavaScriptRuntimeCommand(process.env);
      throwIfPluginAuthorAborted(signal);
      if (!runtimeCommand) throw new Error('The Happier-managed JavaScript runtime is unavailable');
      const compilerPath = resolveNativeTypeScriptBin(params.sourceRuntimeRoot);
      const { emitSourceAuthorDeclarations } = await import('./sourceDeclarations');
      await emitSourceAuthorDeclarations(
        materializedPackageNames.map(packageName =>
          join(materializationRoot, 'node_modules', ...packageName.split('/'))),
        async (projectPath, workingDirectory, compileOptions) => {
          const effectiveSignal = compileOptions?.signal ?? signal;
          const result = await spawn({
            command: runtimeCommand,
            args: [compilerPath, '-p', projectPath],
            cwd: workingDirectory,
            env: process.env,
            ...(effectiveSignal ? { signal: effectiveSignal } : {}),
          });
          if (result.exitCode !== 0 || result.signal !== null) {
            throw Object.assign(new Error('Source Plugin SDK declaration compilation failed'), {
              code: result.signal ?? result.exitCode,
              stderr: result.stderr,
              stdout: result.stdout,
            });
          }
        },
        { sourceRuntimeRoot: params.sourceRuntimeRoot, ...(signal ? { signal } : {}) },
      );
      throwIfPluginAuthorAborted(signal);
    }
    // pnpm includes the file override's pathname in its virtual-store identity.
    // Hash the complete physical closure (including package identity/version),
    // never the random staging path, so unchanged preparations reuse that entry.
    type CollectedClosureEntry =
      | Readonly<{ kind: 'file'; path: string; relativePath: string }>
      | Readonly<{ kind: 'link'; path: string; relativePath: string }>;
    const collectOrderedEntries = async (path: string, relativePath: string): Promise<CollectedClosureEntry[]> => {
      throwIfPluginAuthorAborted(signal);
      const entries = await readdir(path, { withFileTypes: true });
      throwIfPluginAuthorAborted(signal);
      entries.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
      // Traverse sibling subdirectories in parallel while reassembling in exact sorted DFS order.
      const nestedByIndex = new Map<number, Promise<CollectedClosureEntry[]>>();
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i]!;
        if (entry.isDirectory()) {
          nestedByIndex.set(i, collectOrderedEntries(join(path, entry.name), `${relativePath}/${entry.name}`));
        }
      }
      const collected: CollectedClosureEntry[] = [];
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i]!;
        const entryPath = join(path, entry.name);
        const entryRelativePath = `${relativePath}/${entry.name}`;
        if (entry.isDirectory()) {
          collected.push(...await nestedByIndex.get(i)!);
        } else if (entry.isFile()) {
          collected.push({ kind: 'file', path: entryPath, relativePath: entryRelativePath });
        } else if (entry.isSymbolicLink()) {
          collected.push({ kind: 'link', path: entryPath, relativePath: entryRelativePath });
        } else {
          throw new Error('Plugin author package closure contains an unsupported file type');
        }
      }
      return collected;
    };
    const orderedEntries = await collectOrderedEntries(materializationRoot, '');
    const hash = createHash('sha256');
    const HASH_READ_CONCURRENCY = 32;
    for (let i = 0; i < orderedEntries.length; i += HASH_READ_CONCURRENCY) {
      throwIfPluginAuthorAborted(signal);
      const batch = orderedEntries.slice(i, i + HASH_READ_CONCURRENCY);
      const payloads = await Promise.all(batch.map((item) => (
        item.kind === 'file' ? readFile(item.path) : readlink(item.path)
      )));
      for (let j = 0; j < batch.length; j += 1) {
        const item = batch[j]!;
        const payload = payloads[j]!;
        if (item.kind === 'file') {
          const bytes = payload as Buffer;
          hash.update(JSON.stringify(['file', item.relativePath, bytes.length]));
          hash.update(bytes);
        } else {
          hash.update(JSON.stringify(['link', item.relativePath, payload as string]));
        }
      }
    }
    throwIfPluginAuthorAborted(signal);
    const cacheParentSegments = ['node_modules', '.cache', 'happier', 'plugin-author-packages'];
    const cacheLeaf = hash.digest('hex');
    let cacheParentPath = params.projectRoot;
    for (const segment of cacheParentSegments) {
      cacheParentPath = join(cacheParentPath, segment);
      try {
        const metadata = await lstat(cacheParentPath);
        if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
          throw new Error('Plugin author package cache must contain only physical directories');
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw error;
        await mkdir(cacheParentPath);
      }
    }
    const cachePath = join(cacheParentPath, cacheLeaf);
    let cacheLeafExists = false;
    try {
      const metadata = await lstat(cachePath);
      if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
        throw new Error('Plugin author package cache must contain only physical directories');
      }
      cacheLeafExists = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw error;
    }
    installRoot = cachePath;
    let movedInPlace = false;
    if (!cacheLeafExists) {
      try {
        await rename(materializationRoot, installRoot);
        movedInPlace = true;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | null)?.code;
        if (code !== 'EXDEV' && code !== 'EEXIST' && code !== 'ENOTEMPTY' && code !== 'EPERM') throw error;
      }
    }
    if (!movedInPlace) {
      await mkdir(installRoot, { recursive: true });
      await cp(materializationRoot, installRoot, { recursive: true });
      await rm(materializationRoot, { recursive: true, force: true });
    }
    throwIfPluginAuthorAborted(signal);
    return Object.freeze({
      packageRootsByName: resolveMaterializedPrepublicationAuthorPackageRoots(
        installRoot,
        materializedPackageNames,
      ),
      cleanup: async () => {
        try {
          await rm(installRoot!, { recursive: true, force: true });
        } finally {
          await removeHappierTempDirAsync(materializationRoot);
        }
      },
    });
  } catch (error) {
    try {
      if (installRoot) await rm(installRoot, { recursive: true, force: true }).catch(() => {});
    } finally {
      await removeHappierTempDirAsync(materializationRoot).catch(() => {});
    }
    throw error;
  }
}

type SourceAuthorWorkspaceBuildOptions = Readonly<{
  waitForAdmission?: boolean;
  signal?: AbortSignal;
}>;

export async function materializeSourceCliBundledPrepublicationPackages(
  runtimeRoot: string,
  packageNames: readonly string[],
  projectRoot: string,
  { waitForAdmission, signal }: SourceAuthorWorkspaceBuildOptions = {},
): Promise<PluginAuthorBundledPrepublicationMaterialization> {
  throwIfPluginAuthorAborted(signal);
  const repoRoot = findRepoRoot(runtimeRoot);
  // The repository publisher is loaded only by the source workspace host.
  const publisher: unknown = await import(pathToFileURL(join(runtimeRoot, 'scripts', 'buildSharedDeps.mjs')).href);
  if (!isRecord(publisher) || typeof publisher.prepareSourceDevAuthorPackages !== 'function') {
    throw new Error('The source Happier CLI public author package publisher is unavailable');
  }
  await publisher.prepareSourceDevAuthorPackages({ repoRoot, packageNames, waitForAdmission, signal });
  return await materializePrepublicationAuthorWorkspacePackages({
    projectRoot,
    bundles: resolveWorkspaceBundlesFromPackageJson({
      repoRoot,
      hostPackageDir: runtimeRoot,
    }),
    packageNames,
    ...(signal ? { signal } : {}),
  });
}

function resolvePackagedCliBundledWorkspaceBundles(params: Readonly<{
  runtimeRoot: string;
  runtimePackageJson: RuntimePackageJson;
}>): PrepublicationWorkspaceBundle[] {
  const packageNames = readBundledWorkspacePackageNames(params.runtimePackageJson);
  if (packageNames.length === 0) {
    throw new Error('The running Happier CLI does not declare bundled internal workspace dependencies');
  }
  return packageNames.map((packageName) => ({
    packageName,
    srcDir: resolvePackagedCliBundledWorkspacePackageRoot(params.runtimeRoot, packageName),
    destDir: join(params.runtimeRoot, 'node_modules', ...packageName.split('/')),
  }));
}

async function materializePackagedCliBundledPrepublicationPackages(params: Readonly<{
  runtimeRoot: string;
  runtimePackageJson: RuntimePackageJson;
  packageNames: readonly string[];
  projectRoot: string;
  sourceRuntime: boolean;
  signal?: AbortSignal;
}>): Promise<PluginAuthorBundledPrepublicationMaterialization> {
  return await materializePrepublicationAuthorWorkspacePackages({
    projectRoot: params.projectRoot,
    bundles: resolvePackagedCliBundledWorkspaceBundles(params),
    packageNames: params.packageNames,
    ...(params.sourceRuntime ? { sourceRuntimeRoot: params.runtimeRoot } : {}),
    ...(params.signal ? { signal: params.signal } : {}),
  });
}

async function materializeBundledPrepublicationPackages(
  packageNames: readonly string[],
  projectRoot: string,
  workspaceBuild: SourceAuthorWorkspaceBuildOptions,
): Promise<PluginAuthorBundledPrepublicationMaterialization> {
  throwIfPluginAuthorAborted(workspaceBuild.signal);
  const runtimeAuthority = resolveAuthoritativePackagedRuntimeProjectRoot();
  if (!runtimeAuthority) {
    throw new Error('The running Happier CLI runtime root is unavailable for Plugin SDK resolution');
  }
  const runtimeRoot = realpathSync(runtimeAuthority.root);
  assertPluginAuthorPrepublicationRuntimeDeclarations(runtimeRoot, packageNames);
  const runtimePackageJson = readRuntimePackageJson(runtimeRoot);
  if (isSourceWorkspaceAuthoringAuthority(runtimeAuthority)) {
    return await materializeSourceCliBundledPrepublicationPackages(runtimeRoot, packageNames, projectRoot, workspaceBuild);
  }
  return await materializePackagedCliBundledPrepublicationPackages({
    runtimeRoot,
    runtimePackageJson,
    packageNames,
    projectRoot,
    sourceRuntime: runtimeAuthority.provenance === 'source-module' || runtimeAuthority.provenance === 'source-snapshot',
    ...(workspaceBuild.signal ? { signal: workspaceBuild.signal } : {}),
  });
}

async function readRequestedBundledPrepublicationPackages(params: Readonly<{
  projectRoot: string;
  registryOrigin: string | null;
  args: readonly string[];
}>): Promise<readonly string[]> {
  if (params.registryOrigin || params.args[0] !== 'install') return [];
  try {
    const packageJson = JSON.parse(await readFile(join(params.projectRoot, 'package.json'), 'utf8')) as unknown;
    return collectBundledPrepublicationAuthorPackageNames(packageJson);
  } catch {
    // Let the managed package materializer report malformed or missing author
    // package metadata through its normal diagnostic path.
    return [];
  }
}

function withTransientBundledAuthorPackageInstallArgs(args: readonly string[]): readonly string[] {
  if (args[0] !== 'install') return args;
  const withoutLockfileConflicts = args.filter((arg) => (
    arg !== '--frozen-lockfile'
    && !arg.startsWith('--frozen-lockfile=')
    && !arg.startsWith('--lockfile=')
  ));
  return [...withoutLockfileConflicts, '--lockfile=false'];
}

async function writeTransientBundledPrepublicationWorkspaceConfig(params: Readonly<{
  projectRoot: string;
  packageRootsByName: ReadonlyMap<string, string>;
}>): Promise<() => Promise<void>> {
  const workspaceConfigPath = join(params.projectRoot, TRANSIENT_PNPM_WORKSPACE_FILE_NAME);
  const contents = [
    PLUGIN_AUTHOR_TRANSIENT_PNPM_WORKSPACE_MARKER,
    // These overrides are preparation-owned and their source roots are released
    // immediately. Retaining obsolete virtual-store closures for seven days
    // caused the observed author-store leak; pnpm owns pruning its unused graph.
    'modulesCacheMaxAge: 0',
    'overrides:',
    ...[...params.packageRootsByName]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([packageName, packageRoot]) => (
        `  ${JSON.stringify(packageName)}: ${JSON.stringify(pathToFileURL(packageRoot).href)}`
      )),
    '',
  ].join('\n');
  let flag: 'wx' | 'w' = 'wx';
  try {
    const existingStat = await lstat(workspaceConfigPath);
    if (!existingStat.isFile() || existingStat.isSymbolicLink()) {
      throw new Error('Public author package resolution refuses to replace an author-owned pnpm workspace configuration');
    }
    const existingContents = await readFile(workspaceConfigPath, 'utf8');
    if (!isPluginAuthorTransientWorkspaceConfig(existingContents)) {
      throw new Error('Public author package resolution refuses to replace an author-owned pnpm workspace configuration');
    }
    // Reclaim our interrupted install's file, including a zero-byte file left
    // by a crash before its contents reached disk. Never follow a source link.
    flag = 'w';
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw error;
  }

  try {
    await writeFile(workspaceConfigPath, contents, { encoding: 'utf8', flag });
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'EEXIST') {
      throw new Error('Public author package resolution refuses to replace an author-owned pnpm workspace configuration');
    }
    throw error;
  }

  return async () => {
    let currentContents: string;
    try {
      currentContents = await readFile(workspaceConfigPath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return;
      throw error;
    }
    if (currentContents !== contents) {
      throw new Error('Public author package workspace configuration changed during dependency preparation');
    }
    await rm(workspaceConfigPath);
  };
}

async function prepareBundledPrepublicationResolution(params: Readonly<{
  projectRoot: string;
  registryOrigin: string | null;
  args: readonly string[];
  signal?: AbortSignal;
  materialize: (
    packageNames: readonly string[],
    options?: Readonly<{ signal?: AbortSignal }>,
  ) => Promise<PluginAuthorBundledPrepublicationMaterialization>;
}>): Promise<Readonly<{
  args: readonly string[];
  cleanup: () => Promise<void>;
}> | null> {
  const requestedPackageNames = await readRequestedBundledPrepublicationPackages(params);
  if (requestedPackageNames.length === 0) return null;
  // Preserve managed-pnpm cancellation semantics: a command that has already
  // been cancelled must reach the managed process with its signal instead of
  // first paying for a transient physical SDK materialization.
  if (params.signal?.aborted) return null;
  const materialization = params.signal
    ? await params.materialize(requestedPackageNames, { signal: params.signal })
    : await params.materialize(requestedPackageNames);
  if (params.signal?.aborted) {
    await materialization.cleanup().catch(() => {});
    return null;
  }
  try {
    for (const packageName of requestedPackageNames) {
      if (!materialization.packageRootsByName.has(packageName)) {
        throw new Error(`The running Happier CLI could not materialize declared public author package '${packageName}'`);
      }
    }
    const cleanupWorkspaceConfig = await writeTransientBundledPrepublicationWorkspaceConfig({
      projectRoot: params.projectRoot,
      packageRootsByName: materialization.packageRootsByName,
    });
    return Object.freeze({
      args: withTransientBundledAuthorPackageInstallArgs(params.args),
      cleanup: async () => {
        try {
          await cleanupWorkspaceConfig();
        } finally {
          await materialization.cleanup();
        }
      },
    });
  } catch (error) {
    await materialization.cleanup().catch(() => {});
    throw error;
  }
}

export function resolvePluginAuthorToolchainSpawnInvocation(
  input: PluginAuthorToolchainSpawnInput,
): PluginAuthorToolchainSpawnInvocation {
  const invocation = resolveWindowsCommandInvocation({
    command: input.command,
    args: input.args,
    env: input.env,
  });
  return {
    ...input,
    command: invocation.command,
    args: invocation.args,
    ...(invocation.windowsVerbatimArguments !== undefined
      ? { windowsVerbatimArguments: invocation.windowsVerbatimArguments }
      : {}),
  };
}

async function spawn(input: PluginAuthorToolchainSpawnInput): Promise<PluginAuthorToolchainSpawnResult> {
  const signal = input.signal;
  throwIfPluginAuthorAborted(signal);
  const invocation = resolvePluginAuthorToolchainSpawnInvocation(input);
  return await new Promise((resolveSpawn, rejectSpawn) => {
    const child = spawnChild(invocation.command, [...invocation.args], {
      cwd: invocation.cwd,
      env: invocation.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => stdout.push(Buffer.from(chunk)));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(Buffer.from(chunk)));

    const abortControl = attachPluginAuthorChildAbort(child, signal);

    child.once('error', (error) => {
      abortControl.onError(error, rejectSpawn);
    });

    child.once('close', (exitCode, exitSignal) => {
      abortControl.onClose(() => {
        resolveSpawn({
          exitCode,
          signal: exitSignal,
          stdout: Buffer.concat(stdout).toString('utf8'),
          stderr: Buffer.concat(stderr).toString('utf8'),
        });
      }, rejectSpawn);
    });
  });
}

let cachedManagedPnpmModule: typeof import('@/packagedRuntime/managedTools/pnpm/managedPnpm') | null = null;
async function loadManagedPnpmModule() {
  return cachedManagedPnpmModule ??= await import('@/packagedRuntime/managedTools/pnpm/managedPnpm');
}

const defaultEnsureManagedPnpmCommand: typeof ensureManagedPnpmCommand = async (...args) => (
  (await loadManagedPnpmModule()).ensureManagedPnpmCommand(...args)
);
const defaultManagedPnpmBinPath: typeof managedPnpmBinPath = (...args) => {
  if (!cachedManagedPnpmModule) {
    throw new Error('Managed pnpm bin path requested before managed pnpm module loaded');
  }
  return cachedManagedPnpmModule.managedPnpmBinPath(...args);
};
const defaultBuildManagedPnpmEnvironment: typeof buildManagedPnpmEnvironment = (...args) => {
  if (!cachedManagedPnpmModule) {
    throw new Error('Managed pnpm environment requested before managed pnpm module loaded');
  }
  return cachedManagedPnpmModule.buildManagedPnpmEnvironment(...args);
};

let cachedManagedJsRuntimeModule: typeof import('@/packagedRuntime/js/managedJavaScriptRuntime') | null = null;
async function loadManagedJsRuntimeModule() {
  return cachedManagedJsRuntimeModule ??= await import('@/packagedRuntime/js/managedJavaScriptRuntime');
}
const defaultEnsureManagedJavaScriptRuntimeCommand: typeof ensureManagedJavaScriptRuntimeCommand = async (...args) => (
  (await loadManagedJsRuntimeModule()).ensureManagedJavaScriptRuntimeCommand(...args)
);
const defaultManagedJavaScriptRuntimeBinPath: typeof managedJavaScriptRuntimeBinPath = (...args) => {
  if (!cachedManagedJsRuntimeModule) {
    throw new Error('Managed JS runtime bin path requested before managed JS runtime module loaded');
  }
  return cachedManagedJsRuntimeModule.managedJavaScriptRuntimeBinPath(...args);
};

let loadedActionContractsModule: typeof import('./actionContracts') | null = null;
const defaultGeneratePluginActionContracts: NonNullable<PluginAuthorToolchainDeps['generatePluginActionContracts']> = async (params) => {
  loadedActionContractsModule ??= await import('./actionContracts');
  await loadedActionContractsModule.generatePluginActionContracts(params);
};

let loadedBundleDaemonRuntimeModule: typeof import('./bundleDaemonRuntime') | null = null;
const defaultBundlePluginDaemonRuntime: NonNullable<PluginAuthorToolchainDeps['bundlePluginDaemonRuntime']> = async (projectRoot) => {
  loadedBundleDaemonRuntimeModule ??= await import('./bundleDaemonRuntime');
  await loadedBundleDaemonRuntimeModule.bundlePluginDaemonRuntime(projectRoot);
};

const defaultDeps: PluginAuthorToolchainDeps = {
  ensureManagedPnpmCommand: defaultEnsureManagedPnpmCommand,
  managedPnpmBinPath: defaultManagedPnpmBinPath,
  buildManagedPnpmEnvironment: defaultBuildManagedPnpmEnvironment,
  ensureManagedJavaScriptRuntimeCommand: defaultEnsureManagedJavaScriptRuntimeCommand,
  managedJavaScriptRuntimeBinPath: defaultManagedJavaScriptRuntimeBinPath,
  resolveNativeTypeScriptBin,
  resolvePluginUiBuildBin,
  generatePluginActionContracts: defaultGeneratePluginActionContracts,
  bundlePluginDaemonRuntime: defaultBundlePluginDaemonRuntime,
  spawn,
  processEnv: process.env,
};

export type ManagedPluginPnpmRunResult =
  | Readonly<{ ok: true; result: PluginAuthorToolchainSpawnResult }>
  | Readonly<{ ok: false; message: string }>;

/** Source-workspace dependencies belong to the repository installer, not pnpm's author install. */
function prepareSourceWorkspacePluginDependencies(projectRoot: string): boolean {
  if (!resolvePluginAuthorSourceWorkspace(projectRoot)) return false;
  let packageJson: unknown;
  try {
    packageJson = JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8'));
  } catch {
    // Malformed/missing author metadata is still diagnosed by the materializer.
    return false;
  }
  if (!isRecord(packageJson) || typeof packageJson.name !== 'string'
    || !packageJson.name.startsWith('@happier-dev/plugins-')) return false;
  // Check the declarations through ordinary package resolution. No host alias,
  // public-author override, install or shared-tree refresh is involved. Missing
  // required dependencies remain an explicit preparation failure.
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies'] as const) {
    const dependencies = packageJson[field];
    if (dependencies === undefined) continue;
    if (!isRecord(dependencies)) throw new Error(`Plugin workspace ${field} must be an object`);
    for (const [packageName, declaredSpec] of Object.entries(dependencies)) {
      if (typeof declaredSpec !== 'string' || !declaredSpec.trim()) {
        throw new Error(`Plugin workspace dependency '${packageName}' has an invalid declaration`);
      }
      let installed: ReturnType<typeof resolveInstalledRuntimePackage>;
      try {
        installed = resolveInstalledRuntimePackage({
          packageName,
          resolveFromPackageJsonPath: join(projectRoot, 'package.json'),
        });
      } catch (error) {
        const code = error && typeof error === 'object' ? Reflect.get(error, 'code') : undefined;
        if (field === 'optionalDependencies' && (code === 'MODULE_NOT_FOUND' || code === 'ENOENT')) continue;
        throw error;
      }
      assertResolvedRuntimeDependencyMatchesDeclaration({
        dependency: { name: packageName, optional: field === 'optionalDependencies', declaredSpec },
        resolvedPackageJsonPath: installed.packageJsonPath,
        resolvedPackageJson: installed.packageJson,
      });
    }
  }
  return true;
}

/**
 * The sole author-root dependency preparation owner. Every author command
 * that resolves project-local tooling reaches this function before evaluation,
 * compilation, testing, or packing begins. Daemon development materialization
 * uses this same owner against the trusted author root in place.
 */
export type PluginAuthorDependencyPreparationResult =
  | Readonly<{
      ok: true;
      projectRoot: string;
    }>
  | Readonly<{
      ok: false;
      projectRoot: string;
      diagnostic: PluginAuthorToolchainDiagnostic;
    }>;

export async function runManagedPluginPnpm(
  params: Readonly<{
    projectRoot: string;
    args: readonly string[];
    sdkRegistryOrigin?: string | null;
    waitForWorkspaceBuildAdmission?: boolean;
    signal?: AbortSignal;
  }>,
  deps: Pick<
    PluginAuthorToolchainDeps,
    | 'ensureManagedPnpmCommand'
    | 'managedPnpmBinPath'
    | 'buildManagedPnpmEnvironment'
    | 'materializeBundledPrepublicationPackages'
    | 'spawn'
    | 'processEnv'
  > = defaultDeps,
): Promise<ManagedPluginPnpmRunResult> {
  const projectRoot = resolveProjectRoot(params.projectRoot);
  const registryOrigin = normalizePluginSdkRegistryOrigin(params.sdkRegistryOrigin);
  if (!params.signal?.aborted && params.args[0] === 'install' && prepareSourceWorkspacePluginDependencies(projectRoot)) {
    return { ok: true, result: { exitCode: 0, signal: null, stdout: '', stderr: '' } };
  }
  const pnpmCommand = params.signal
    ? await deps.ensureManagedPnpmCommand(deps.processEnv, {}, { signal: params.signal })
    : await deps.ensureManagedPnpmCommand(deps.processEnv);
  if (!pnpmCommand) {
    return { ok: false, message: 'The Happier-managed package materializer is unavailable' };
  }
  if (!isApprovedManagedPnpmCommand(pnpmCommand, deps.managedPnpmBinPath(deps.processEnv))) {
    return {
      ok: false,
      message: 'Plugin dependency installation refuses a PATH package-manager fallback; the Happier-managed package materializer is required',
    };
  }
  const prepublicationResolution = await prepareBundledPrepublicationResolution({
    projectRoot,
    registryOrigin,
    args: params.args,
    ...(params.signal ? { signal: params.signal } : {}),
    materialize: deps.materializeBundledPrepublicationPackages
      ?? ((packageNames, options) => {
        const effectiveSignal = options?.signal ?? params.signal;
        return materializeBundledPrepublicationPackages(packageNames, projectRoot, {
          waitForAdmission: params.waitForWorkspaceBuildAdmission,
          ...(effectiveSignal ? { signal: effectiveSignal } : {}),
        });
      }),
  });
  let failed = false;
  try {
    return {
      ok: true,
      result: await deps.spawn({
        command: pnpmCommand,
        args: [
          ...(prepublicationResolution?.args ?? params.args),
          ...(registryOrigin ? [`--config.@happier-dev:registry=${registryOrigin}`] : []),
        ],
        cwd: projectRoot,
        env: deps.buildManagedPnpmEnvironment(deps.processEnv),
        ...(params.signal ? { signal: params.signal } : {}),
      }),
    };
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      await prepublicationResolution?.cleanup();
    } catch (cleanupError) {
      if (!failed) throw cleanupError;
    }
  }
}

/**
 * Cheap idempotent probe for a materialized author root. It answers only
 * whether the package materializer has already produced a resolvable package
 * tree in the directory the author edits, so development commands can prepare
 * an author root exactly once instead of reinstalling before each check.
 * Refreshing a stale tree stays the explicit job of
 * `happier plugins dev install`.
 *
 * A bare `node_modules` is not that evidence: the managed package materializer
 * creates its store directory before any package lands, so an interrupted first
 * `plugins dev` leaves a directory that looks materialized and resolves nothing
 * the author declared. The probe therefore stats the one dependency every
 * scaffold declares, which exists only once its bytes are really in place.
 * First-party source workspaces retain their installed-declaration validation
 * through the same owner used by managed dependency preparation.
 */
export async function isPluginAuthorRootMaterialized(projectRoot: string): Promise<boolean> {
  try {
    if (prepareSourceWorkspacePluginDependencies(resolveProjectRoot(projectRoot))) return true;
    return (await stat(join(
      resolveProjectRoot(projectRoot),
      'node_modules',
      PLUGIN_SDK_PACKAGE_NAME,
      'package.json',
    ))).isFile();
  } catch {
    return false;
  }
}

export async function preparePluginAuthorDependencies(
  params: Readonly<{
    projectRoot: string;
    includeForeignOptionalDependencies?: boolean;
    sdkRegistryOrigin?: string | null;
    signal?: AbortSignal;
  }>,
  deps: Pick<
    PluginAuthorToolchainDeps,
    | 'ensureManagedPnpmCommand'
    | 'managedPnpmBinPath'
    | 'buildManagedPnpmEnvironment'
    | 'spawn'
    | 'processEnv'
  > = defaultDeps,
): Promise<PluginAuthorDependencyPreparationResult> {
  let projectRoot: string;
  try {
    projectRoot = resolveProjectRoot(params.projectRoot);
  } catch (error) {
    const { createDiagnostic } = await loadToolchainDiagnostics();
    return {
      ok: false,
      projectRoot: params.projectRoot,
      diagnostic: createDiagnostic(
        'plugin_author_invalid_input',
        error instanceof Error ? error.message : 'Plugin author project root is invalid',
      ),
    };
  }

  try {
    const managedPnpm = await runManagedPluginPnpm({
      projectRoot,
      args: [
        'install',
        '--ignore-scripts',
        // Packing starts with a fresh operation root. Keep the published
        // optional bindings so packages can choose at the destination.
        ...(params.includeForeignOptionalDependencies ? ['--force', '--config.force-ignores-platform=true'] : []),
      ],
      sdkRegistryOrigin: params.sdkRegistryOrigin,
      ...(params.signal ? { signal: params.signal } : {}),
    }, deps);
    if (!managedPnpm.ok) {
      const { createDiagnostic } = await loadToolchainDiagnostics();
      return {
        ok: false,
        projectRoot,
        diagnostic: createDiagnostic('plugin_author_managed_tool_unavailable', managedPnpm.message),
      };
    }
    if (managedPnpm.result.exitCode !== 0 || managedPnpm.result.signal !== null) {
      const { processFailureDiagnostic } = await loadToolchainDiagnostics();
      return {
        ok: false,
        projectRoot,
        diagnostic: processFailureDiagnostic({
          operation: 'install',
          projectRoot,
          code: 'plugin_author_tool_failed',
          result: managedPnpm.result,
        }),
      };
    }
    return { ok: true, projectRoot };
  } catch (error) {
    const { createDiagnostic, childToolFailureMessage, readPluginAuthorAdmissionRefusalCode } = await loadToolchainDiagnostics();
    return {
      ok: false,
      projectRoot,
      diagnostic: createDiagnostic(
        readPluginAuthorAdmissionRefusalCode(error) ?? 'plugin_author_tool_failed',
        childToolFailureMessage(error, 'Plugin author dependency preparation failed'),
      ),
    };
  }
}

/**
 * The one failed-toolchain result builder. It takes a finished diagnostic so a
 * source location resolved upstream — by `processFailureDiagnostic` or by
 * dependency preparation — reaches the author instead of being flattened back
 * into a code and a message here.
 */
function failedResult(params: Readonly<{
  operation: PluginAuthorToolchainOperation;
  projectRoot: string;
  diagnostic: PluginAuthorToolchainDiagnostic;
}>): PluginAuthorToolchainResult {
  return {
    ok: false,
    operation: params.operation,
    projectRoot: params.projectRoot,
    diagnostics: [params.diagnostic],
  };
}

function isApprovedManagedPnpmCommand(
  command: string,
  expectedManagedPath: string,
): boolean {
  const normalizePath = (value: string): string => {
    const normalized = resolve(value);
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  };
  return expectedManagedPath.trim().length > 0
    && normalizePath(command) === normalizePath(expectedManagedPath.trim());
}

function isApprovedManagedJavaScriptRuntimeCommand(
  command: string,
  expectedManagedPath: string,
): boolean {
  const normalizePath = (value: string): string => {
    const normalized = resolve(value);
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  };
  return expectedManagedPath.trim().length > 0
    && normalizePath(command) === normalizePath(expectedManagedPath.trim());
}

export type PluginAuthorDaemonBuildClassification = 'required' | 'not-required';

/**
 * Removes outputs owned by the executable authoring pipeline when a manifest
 * transitions to a descriptor/UI-only shape. Ownership comes from the exact
 * prior-bundle manifest and marker-owned Action contracts, never from a
 * source-owned pathname convention.
 */
export async function cleanupPluginAuthorGeneratedArtifacts(projectRoot: string): Promise<void> {
  const resolvedProjectRoot = resolveProjectRoot(projectRoot);
  await cleanupPluginDaemonOutputManifest(resolvedProjectRoot);
  loadedActionContractsModule ??= await import('./actionContracts');
  await loadedActionContractsModule.cleanupPluginAuthorActionContracts(resolvedProjectRoot);
}

/**
 * Classifies daemon staging from the canonical cold manifest when one exists.
 *
 * A directory with no cold manifest is the code-defined author shape, so its
 * executable module remains authoritative and the daemon bundler must run. A
 * valid cold manifest without an executable entrypoint is descriptor/UI-only;
 * compiling its source and building its declared UI surface must not require a
 * named `manifest`/`activate` module. A development entrypoint is valid for
 * local source execution, but cannot produce a publishable author artifact;
 * reject that shape here before compiler, Action, UI, or daemon publication.
 *
 * The manifest is read under the authority the author root actually carries and
 * as the local working tree it is. The reserved `happier.*` namespace and the
 * release-stamped engine range stop a *distributed* artifact from impersonating
 * a first-party plugin; a project root on this machine is not one, and the dev
 * loop reaches this classifier through `plugins.dev.build`/`test`. Enforcing
 * them here refused external authors the loop bundled plugins get, while the
 * rules stay fully enforced where custody actually transfers — archive staging
 * on install rejects the same id whatever produced it.
 */
export async function classifyPluginAuthorDaemonBuild(
  projectRoot: string,
): Promise<PluginAuthorDaemonBuildClassification> {
  const priorGeneratedOutputs = existsSync(join(projectRoot, PLUGIN_DAEMON_OUTPUT_MANIFEST_RELATIVE_PATH))
    ? await readPluginDaemonOutputManifest(projectRoot)
    : null;
  if (priorGeneratedOutputs?.outputs.includes(GENERATED_PLUGIN_MANIFEST_POSIX_PATH)) {
    return 'required';
  }
  const manifestPath = join(projectRoot, PLUGIN_MANIFEST_RELATIVE_PATH);
  const manifestAuthority = 'external' as const;
  const { readPluginManifest } = await import('@/plugins/manifest/read');
  const manifestRead = await readPluginManifest({ manifestPath, manifestAuthority, sourceProvenance: 'localSource', purpose: 'authoring' });
  if (!manifestRead.ok) {
    if (manifestRead.diagnostics.every((diagnostic) => diagnostic.code === 'plugin_manifest_missing')) {
      return 'required';
    }
    throw new Error(manifestRead.diagnostics.map((diagnostic) => diagnostic.message).join('; '));
  }
  if (manifestRead.manifest.entrypoints?.daemon) return 'required';
  if (manifestRead.manifest.entrypoints?.development) {
    throw new Error(
      'Plugin production build requires entrypoints.daemon; entrypoints.development is source-runtime only',
    );
  }
  return 'not-required';
}

async function bundlePluginDaemonRuntimeIfRequired(
  projectRoot: string,
  deps: PluginAuthorToolchainDeps,
  classification?: PluginAuthorDaemonBuildClassification,
): Promise<void> {
  if ((classification ?? await classifyPluginAuthorDaemonBuild(projectRoot)) !== 'required') return;
  await (deps.bundlePluginDaemonRuntime ?? defaultBundlePluginDaemonRuntime)(projectRoot);
}

export type PluginUiArtifactBuildResult =
  | Readonly<{
      ok: true;
      projectRoot: string;
      /** False only when an injected test boundary explicitly reports no build. */
      built: boolean;
    }>
  | Readonly<{
      ok: false;
      projectRoot: string;
      diagnostics: readonly PluginAuthorToolchainDiagnostic[];
    }>;

/**
 * Run the canonical plugin UI artifact build (`happier-plugin-build-ui`) for one
 * author project.
 *
 * This is the single owner of "produce the plugin's UI artifact tree". Both
 * `happier plugins dev build` and the `happier plugins dev` watch loop call
 * it; daemon-owned development materialization needs it WITHOUT the TypeScript
 * emit and daemon bundling steps, because a development plugin's daemon half
 * runs from source. The CLI development loop only observes and submits edits.
 */
export async function runPluginUiArtifactBuild(
  params: Readonly<{ projectRoot: string; development?: boolean; manifest?: ParsedPluginManifestV2; signal?: AbortSignal }>,
  deps: PluginAuthorToolchainDeps = defaultDeps,
): Promise<PluginUiArtifactBuildResult> {
  let projectRoot: string;
  try {
    projectRoot = resolveProjectRoot(params.projectRoot);
  } catch (error) {
    const { createDiagnostic } = await loadToolchainDiagnostics();
    return {
      ok: false,
      projectRoot: params.projectRoot,
      diagnostics: [createDiagnostic(
        'plugin_author_invalid_input',
        error instanceof Error ? error.message : 'Plugin author project root is invalid',
      )],
    };
  }

  let uiBuildBin: string | null;
  try {
    uiBuildBin = (deps.resolvePluginUiBuildBin ?? resolvePluginUiBuildBin)(projectRoot);
  } catch (error) {
    const { createDiagnostic } = await loadToolchainDiagnostics();
    return {
      ok: false,
      projectRoot,
      diagnostics: [createDiagnostic(
        'plugin_author_tool_failed',
        error instanceof Error ? error.message : 'Plugin UI build tooling is unavailable',
      )],
    };
  }
  if (!uiBuildBin) {
    return { ok: true, projectRoot, built: false };
  }

  const { runPluginAuthorPhase } = await import('./phaseLog');
  return runPluginAuthorPhase({ phase: 'build', projectRoot }, async (): Promise<PluginUiArtifactBuildResult> => {
    const runtimeCommand = await deps.ensureManagedJavaScriptRuntimeCommand(deps.processEnv);
    if (
      !runtimeCommand
      || !isApprovedManagedJavaScriptRuntimeCommand(
        runtimeCommand,
        deps.managedJavaScriptRuntimeBinPath(deps.processEnv),
      )
    ) {
      const { createDiagnostic } = await loadToolchainDiagnostics();
      return {
        ok: false,
        projectRoot,
        diagnostics: [createDiagnostic(
          'plugin_author_managed_tool_unavailable',
          'The Happier-managed JavaScript runtime is unavailable',
        )],
      };
    }

    // Development evaluates code in place; it has no emitted cold manifest.
    // Give the same UI compiler that evaluated declaration without publishing a
    // second manifest into the author's tree or bundling their daemon runtime.
    const manifestDirectory = params.manifest
      ? await mkdtemp(join(tmpdir(), 'happier-plugin-ui-manifest-'))
      : null;
    let result: PluginAuthorToolchainSpawnResult | undefined;
    try {
      const manifestPath = manifestDirectory ? join(manifestDirectory, 'plugin.json') : null;
      if (manifestPath && params.manifest) {
        const { serializeCanonicalPluginManifest } = await import('@/plugins/manifest/serialize');
        await writeFile(manifestPath, serializeCanonicalPluginManifest(params.manifest), 'utf8');
      }
      // Fast-path for 0-UI plugins when running against the real OS subprocess boundary:
      // consult the single canonical discovery owner and, if no executable or hosted-web
      // artifacts exist, emit the exact empty ui-artifacts.json in-process without spawning
      // a fresh Node subprocess. Any declared UI artifact, discovery error, or injected
      // test spawn double falls straight through to the normal child process path.
      const usesDefaultSpawn = deps.spawn === spawn
        && (deps.resolvePluginUiBuildBin === undefined || deps.resolvePluginUiBuildBin === resolvePluginUiBuildBin);
      if (usesDefaultSpawn && !params.signal?.aborted) {
        const exportConditions = resolvePluginAuthorSourceWorkspace(projectRoot) ? ['happier-source'] : undefined;
        const effectiveManifestPath = manifestPath ?? join(projectRoot, PLUGIN_MANIFEST_RELATIVE_PATH);
        const builderExt = uiBuildBin.endsWith('.ts') ? '.ts' : '.js';
        const discoveryModulePath = join(dirname(uiBuildBin), `manifestArtifactDiscovery${builderExt}`);
        const compilerModulePath = join(dirname(uiBuildBin), `buildUniversalUiArtifacts${builderExt}`);
        try {
          if (existsSync(discoveryModulePath) && existsSync(compilerModulePath)) {
            const discoveryMod = await import(pathToFileURL(discoveryModulePath).href) as {
              discoverAllPluginUiArtifacts?: (
                projectRoot: string,
                manifestPath?: string,
                exportConditions?: readonly string[],
              ) => Promise<Readonly<{ executable: readonly unknown[]; hostedStatic: readonly unknown[] }>>;
            };
            const compilerMod = await import(pathToFileURL(compilerModulePath).href) as {
              buildUniversalPluginUiArtifacts?: (
                projectRootInput: string,
                manifestPath?: string,
                options?: Readonly<{ outputDir?: string; exportConditions?: readonly string[] }>,
              ) => Promise<unknown>;
            };
            if (
              typeof discoveryMod.discoverAllPluginUiArtifacts === 'function'
              && typeof compilerMod.buildUniversalPluginUiArtifacts === 'function'
            ) {
              const discovered = await discoveryMod.discoverAllPluginUiArtifacts(
                projectRoot,
                effectiveManifestPath,
                exportConditions,
              );
              if (discovered.executable.length === 0 && discovered.hostedStatic.length === 0) {
                if (params.signal?.aborted) {
                  throw Object.assign(new Error('The operation was aborted'), { code: 'ABORT_ERR' });
                }
                const configuredOutputDir = deps.processEnv.HAPPIER_WORKSPACE_DIST_OUTPUT_DIR?.trim();
                await compilerMod.buildUniversalPluginUiArtifacts(projectRoot, effectiveManifestPath, {
                  ...(exportConditions ? { exportConditions } : {}),
                  ...(configuredOutputDir ? { outputDir: join(resolve(configuredOutputDir), 'happier-plugin-ui') } : {}),
                });
                return { ok: true, projectRoot, built: true };
              }
            }
          }
        } catch (cause) {
          if (params.signal?.aborted || (cause as NodeJS.ErrnoException | null)?.code === 'ABORT_ERR') {
            throw cause;
          }
          // Fall through to the managed subprocess so discovery/schema errors format identically.
        }
      }
      result = await deps.spawn({
        command: runtimeCommand,
        args: resolvePluginUiBuildArguments({ projectRoot, builderPath: uiBuildBin, manifestPath }),
        cwd: projectRoot,
        env: params.development
          ? { ...deps.processEnv, HAPPIER_PLUGIN_UI_BUILD_FROM_SOURCE: '1' }
          : deps.processEnv,
        ...(params.signal ? { signal: params.signal } : {}),
      });
    } finally {
      if (manifestDirectory) await rm(manifestDirectory, { recursive: true, force: true });
    }
    if (result.exitCode !== 0 || result.signal !== null) {
      const { processFailureDiagnostic } = await loadToolchainDiagnostics();
      return {
        ok: false,
        projectRoot,
        diagnostics: [processFailureDiagnostic({
          operation: 'build',
          projectRoot,
          code: 'plugin_author_tool_failed',
          result,
        })],
      };
    }
    return { ok: true, projectRoot, built: true };
  }, (result) => result.ok);
}

type PluginAuthorToolchainInput = Readonly<{
  operation: PluginAuthorToolchainOperation;
  projectRoot: string;
  sdkRegistryOrigin?: string | null;
  signal?: AbortSignal;
}>;

export async function runPluginAuthorToolchain(
  params: PluginAuthorToolchainInput,
  deps: PluginAuthorToolchainDeps = defaultDeps,
): Promise<PluginAuthorToolchainResult> {
  return await runPluginAuthorToolchainImplementation(params, deps);
}

/** Run the ordinary author tests after the caller has prepared the candidate. */
export async function runPreparedPluginAuthorTests(
  params: Readonly<{ projectRoot: string; signal?: AbortSignal }>,
  deps: PluginAuthorToolchainDeps = defaultDeps,
): Promise<PluginAuthorToolchainResult> {
  return await runPluginAuthorToolchainImplementation({ ...params, operation: 'test', preparedTest: true }, deps);
}

async function runPluginAuthorToolchainImplementation(
  params: PluginAuthorToolchainInput & Readonly<{ preparedTest?: boolean }>,
  deps: PluginAuthorToolchainDeps = defaultDeps,
): Promise<PluginAuthorToolchainResult> {
  let projectRoot: string;
  try {
    projectRoot = resolveProjectRoot(params.projectRoot);
  } catch (error) {
    const { createDiagnostic } = await loadToolchainDiagnostics();
    return failedResult({
      operation: params.operation,
      projectRoot: params.projectRoot,
      diagnostic: createDiagnostic(
        'plugin_author_invalid_input',
        error instanceof Error ? error.message : 'Plugin author project root is invalid',
      ),
    });
  }

  try {
    let invocation: PluginAuthorToolchainSpawnInput;
    let daemonBuildClassification: PluginAuthorDaemonBuildClassification | undefined;
    let runtimeCommand: string | undefined;
    if (params.operation !== 'install') {
      if (!params.preparedTest && (params.operation === 'build' || params.operation === 'test')) {
        // Reject an author shape that cannot be built before mutating its
        // dependency tree. This validates the command boundary; it is not a
        // compiler or candidate-materialization step.
        daemonBuildClassification = await classifyPluginAuthorDaemonBuild(projectRoot);
      }
      const resolvedRuntimeCommand = await deps.ensureManagedJavaScriptRuntimeCommand(deps.processEnv);
      if (!resolvedRuntimeCommand) {
        const { createDiagnostic } = await loadToolchainDiagnostics();
        return failedResult({
          operation: params.operation,
          projectRoot,
          diagnostic: createDiagnostic(
            'plugin_author_managed_tool_unavailable',
            'The Happier-managed JavaScript runtime is unavailable',
          ),
        });
      }
      if (!isApprovedManagedJavaScriptRuntimeCommand(
        resolvedRuntimeCommand,
        deps.managedJavaScriptRuntimeBinPath(deps.processEnv),
      )) {
        const { createDiagnostic } = await loadToolchainDiagnostics();
        return failedResult({
          operation: params.operation,
          projectRoot,
          diagnostic: createDiagnostic(
            'plugin_author_managed_tool_unavailable',
            'Plugin author checks refuse the host process runtime; the Happier-managed JavaScript runtime is required',
          ),
        });
      }
      runtimeCommand = resolvedRuntimeCommand;
    }

    // `plugins dev` and the focused checks share one author-root readiness
    // owner. Once the SDK resolves, rerunning pnpm before every typecheck,
    // build, or test adds no compiler evidence; dependency refresh stays the
    // explicit `plugins dev install` operation. An explicit registry selection
    // is itself a request to rematerialize from that source.
    const shouldPrepareDependencies = !params.preparedTest && (params.operation === 'install'
      || typeof params.sdkRegistryOrigin === 'string'
      || !(await isPluginAuthorRootMaterialized(projectRoot)));
    if (shouldPrepareDependencies) {
      const dependencyPreparation = await preparePluginAuthorDependencies({
        projectRoot,
        sdkRegistryOrigin: params.sdkRegistryOrigin,
        ...(params.signal ? { signal: params.signal } : {}),
      }, deps);
      if (!dependencyPreparation.ok) {
        return failedResult({
          operation: params.operation,
          projectRoot: dependencyPreparation.projectRoot,
          diagnostic: dependencyPreparation.diagnostic,
        });
      }
      projectRoot = dependencyPreparation.projectRoot;
    }
    if (params.operation === 'install') {
      return { ok: true, operation: params.operation, projectRoot };
    }
    if (!runtimeCommand) {
      const { createDiagnostic } = await loadToolchainDiagnostics();
      return failedResult({
        operation: params.operation,
        projectRoot,
        diagnostic: createDiagnostic(
          'plugin_author_managed_tool_unavailable',
          'The Happier-managed JavaScript runtime is unavailable',
        ),
      });
    }

    // A successful preparation is the boundary after which every project-local
    // compiler, test, UI builder, or bundle resolution may begin.
    if (daemonBuildClassification === 'not-required') {
      // Remove only prior executable outputs before TypeScript emits the
      // current descriptor/UI build. Fresh compiler output is not stale.
      await cleanupPluginAuthorGeneratedArtifacts(projectRoot);
    } else if (daemonBuildClassification === 'required') {
      // Retire the preceding daemon bundle before TypeScript can reuse one of
      // its former paths as current author output. The subsequent bundle
      // writes one fresh exact-output claim; retaining a cumulative claim
      // would later delete that compiler-owned path on a descriptor transition.
      await cleanupPluginDaemonOutputManifest(projectRoot);
    }

    {
      if (params.operation === 'test') {
        if (!params.preparedTest) {
          const compilerPath = deps.resolveNativeTypeScriptBin(projectRoot);
          await rm(join(projectRoot, PLUGIN_AUTHOR_TEST_OUTPUT_PATH), { recursive: true, force: true });
          await rm(join(projectRoot, PLUGIN_AUTHOR_TEST_BUILD_INFO_PATH), { force: true });
          const compileResult = await deps.spawn({
            command: runtimeCommand,
            args: [
              compilerPath,
              '--noEmit',
              'false',
              '--outDir',
              PLUGIN_AUTHOR_TEST_OUTPUT_PATH,
              '--tsBuildInfoFile',
              PLUGIN_AUTHOR_TEST_BUILD_INFO_PATH,
              '-p',
              'tsconfig.json',
            ],
            cwd: projectRoot,
            env: deps.processEnv,
            ...(params.signal ? { signal: params.signal } : {}),
          });
          if (compileResult.exitCode !== 0 || compileResult.signal !== null) {
            const { processFailureDiagnostic } = await loadToolchainDiagnostics();
            return failedResult({
              operation: params.operation,
              projectRoot,
              diagnostic: processFailureDiagnostic({
                operation: params.operation,
                projectRoot,
                code: 'plugin_author_tool_failed',
                result: compileResult,
              }),
            });
          }
          await bundlePluginDaemonRuntimeIfRequired(projectRoot, deps, daemonBuildClassification);
          const uiBuildResult = await runPluginUiArtifactBuild({
            projectRoot,
            ...(params.signal ? { signal: params.signal } : {}),
          }, deps);
          if (!uiBuildResult.ok) {
            return {
              ok: false,
              operation: params.operation,
              projectRoot,
              diagnostics: uiBuildResult.diagnostics,
            };
          }
        }
        invocation = {
          command: runtimeCommand,
          args: ['--test', 'test/index.test.mjs'],
          cwd: projectRoot,
          env: deps.processEnv,
          ...(params.signal ? { signal: params.signal } : {}),
        };
      } else {
        const compilerPath = deps.resolveNativeTypeScriptBin(projectRoot);
        invocation = {
          command: runtimeCommand,
          args: [
            compilerPath,
            ...(params.operation === 'typecheck'
              ? ['--noEmit', '--tsBuildInfoFile', PLUGIN_AUTHOR_TYPECHECK_BUILD_INFO_PATH]
              : []),
            '-p',
            'tsconfig.json',
          ],
          cwd: projectRoot,
          env: deps.processEnv,
          ...(params.signal ? { signal: params.signal } : {}),
        };
      }
    }

    const result = await deps.spawn(invocation);
    if (result.exitCode !== 0 || result.signal !== null) {
      const { processFailureDiagnostic } = await loadToolchainDiagnostics();
      return failedResult({
        operation: params.operation,
        projectRoot,
        diagnostic: processFailureDiagnostic({
          operation: params.operation,
          projectRoot,
          code: 'plugin_author_tool_failed',
          result,
        }),
      });
    }
    if (params.operation === 'build') {
      const buildClassification = daemonBuildClassification ?? 'required';
      const usesDefaultActionContracts = deps.generatePluginActionContracts === undefined
        || deps.generatePluginActionContracts === defaultGeneratePluginActionContracts
        || (loadedActionContractsModule !== null
          && deps.generatePluginActionContracts === loadedActionContractsModule.generatePluginActionContracts);
      const usesDefaultDaemonBundler = deps.bundlePluginDaemonRuntime === undefined
        || deps.bundlePluginDaemonRuntime === defaultBundlePluginDaemonRuntime
        || (loadedBundleDaemonRuntimeModule !== null
          && deps.bundlePluginDaemonRuntime === loadedBundleDaemonRuntimeModule.bundlePluginDaemonRuntime);
      if (buildClassification === 'required' && usesDefaultActionContracts && usesDefaultDaemonBundler) {
        // Evaluate the plugin author source once and reuse the canonical projection
        // across Action-contract generation and daemon runtime staging.
        const physicalProjectRoot = realpathSync(resolve(projectRoot));
        const [
          { evaluatePluginAuthorRuntimeStagingSource },
          actionContractsModule,
          bundleDaemonRuntimeModule,
        ] = await Promise.all([
          import('./runtimeStagingSource'),
          loadedActionContractsModule ? Promise.resolve(loadedActionContractsModule) : import('./actionContracts'),
          loadedBundleDaemonRuntimeModule ? Promise.resolve(loadedBundleDaemonRuntimeModule) : import('./bundleDaemonRuntime'),
        ]);
        loadedActionContractsModule = actionContractsModule;
        loadedBundleDaemonRuntimeModule = bundleDaemonRuntimeModule;
        const runtimeSource = await evaluatePluginAuthorRuntimeStagingSource({
          locator: physicalProjectRoot,
          rootPath: physicalProjectRoot,
        });
        await actionContractsModule.generatePluginActionContracts({
          projectRoot: physicalProjectRoot,
          manifest: runtimeSource.evaluated.manifest,
          actionContracts: runtimeSource.evaluated.actionContracts,
        });
        await bundleDaemonRuntimeModule.bundlePluginDaemonRuntime(physicalProjectRoot, { preEvaluatedRuntimeSource: runtimeSource });
      } else {
        if (buildClassification === 'required' && deps.generatePluginActionContracts) {
          // The author build owns the one generated Action-contract projection;
          // pack may rerun this same owner against its evaluated value.
          await deps.generatePluginActionContracts({ projectRoot });
        }
        await bundlePluginDaemonRuntimeIfRequired(projectRoot, deps, buildClassification);
      }
      const uiBuildResult = await runPluginUiArtifactBuild({
        projectRoot,
        ...(params.signal ? { signal: params.signal } : {}),
      }, deps);
      if (!uiBuildResult.ok) {
        return {
          ok: false,
          operation: params.operation,
          projectRoot,
          diagnostics: uiBuildResult.diagnostics,
        };
      }
    }
    return { ok: true, operation: params.operation, projectRoot };
  } catch (error) {
    const { createDiagnostic, readPluginAuthorAdmissionRefusalCode } = await loadToolchainDiagnostics();
    return failedResult({
      operation: params.operation,
      projectRoot,
      diagnostic: createDiagnostic(
        error instanceof Error && (error as { code?: unknown }).code === 'plugin_author_bundler_unavailable'
          ? 'plugin_author_managed_tool_unavailable'
          : readPluginAuthorAdmissionRefusalCode(error) ?? 'plugin_author_tool_failed',
        error instanceof Error ? error.message : `Plugin author ${params.operation} failed`,
      ),
    });
  }
}
