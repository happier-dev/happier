import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  resolveWorkspaceBundleLockPath,
  withWorkspaceBundleLock,
} from '@happier-dev/cli-common/workspaceBundleLock';

import { repoRootDir } from '../paths';
import { shouldUseCliSourceEntrypoint } from './providerSourcePreparation.mjs';
import {
  ensureCliBundledPluginProjectionsCurrent,
  ensureCliDistSnapshotEntrypoint,
  ensureCliSharedDepsBuilt,
  ensureCliSourceDevSharedDepsCurrent,
  shouldSkipCliSharedDepsBuild,
} from './cliDist';
import {
  ensureCliDistSnapshotNodeModules,
  hasCliDistSnapshotFirstPartyCopyClosure,
} from './cliDistSnapshotNodeModules';
import { resolveTsxImportHookSpecifier, withWorkspaceSourceRuntime } from './tsxImportHook';
import { resolveCliWorkspacePackageDir } from './workspacePackageResolution';

export type CliTestLaunchSpec = Readonly<{
  command: string;
  args: string[];
  cwd?: string;
  env?: Readonly<Record<string, string | undefined>>;
  cleanup?: () => void | Promise<void>;
}>;

export async function resolveCliTestLaunchSpecOrOverride(
  explicit: CliTestLaunchSpec | undefined,
  resolveDefault: () => Promise<CliTestLaunchSpec>,
): Promise<CliTestLaunchSpec> {
  return explicit ?? await resolveDefault();
}

type CliLaunchOptions = Parameters<typeof ensureCliDistSnapshotEntrypoint>[1] & {
  preferSourceEntrypoint?: boolean;
  preparedDistSnapshotOnly?: boolean;
};

type CliLaunchRequestOptions = Omit<CliLaunchOptions, 'snapshotDir'> & { snapshotDir?: string };

function resolveCliSourceEntrypoint(rootDir: string): string {
  return resolve(rootDir, 'apps', 'cli', 'src', 'index.ts');
}

function resolveCliSnapshotSourceEntrypoint(snapshotDir: string): string {
  return resolve(snapshotDir, 'src', 'index.ts');
}

function resolveCliTsconfigPath(snapshotDir: string): string {
  return resolve(snapshotDir, 'tsconfig.json');
}

function resolvePreparedDistSnapshotEntrypoint(snapshotDir: string): string {
  const packageEntrypoint = resolve(snapshotDir, 'dist', 'index.mjs');
  const releaseEntrypoint = resolve(snapshotDir, 'package-dist', 'index.mjs');
  const entrypoint = existsSync(packageEntrypoint) ? packageEntrypoint : releaseEntrypoint;
  const readyMarker = resolve(snapshotDir, '.cli-dist-snapshot.ready.json');
  const nodeModulesDir = resolve(snapshotDir, 'node_modules');
  if (!existsSync(readyMarker) || !existsSync(entrypoint) || !existsSync(nodeModulesDir)) {
    throw new Error(`Expected an already-prepared CLI dist snapshot at ${snapshotDir}`);
  }
  return entrypoint;
}

let sourceSnapshotGeneration = 0;

/** A source launch runs the workspace itself, which needs no built package, unless a caller asks for an isolated copy. */
function wantsCliSourceCopy(env: NodeJS.ProcessEnv): boolean {
  const raw = (env.HAPPIER_E2E_CLI_SNAPSHOT_NODE_MODULES_MODE ?? '').trim().toLowerCase();
  return raw !== '' && raw !== 'auto' && raw !== 'symlink';
}

function materializeCliSourceCopy(snapshotDir: string, rootDir: string): void {
  mkdirSync(snapshotDir, { recursive: true });
  for (const relPath of ['src', 'scripts', 'tools', 'bin', 'assets']) {
    const target = resolve(rootDir, 'apps', 'cli', relPath);
    if (!existsSync(target)) continue;
    cpSync(target, resolve(snapshotDir, relPath), { recursive: true, dereference: true, preserveTimestamps: true });
  }
  ensureCliDistSnapshotNodeModules({
    snapshotDir,
    snapshotDistDir: resolve(snapshotDir, 'dist'),
    rootDir,
    firstPartyClosureMode: 'bundled-only',
  });

  for (const relPath of ['package.json', 'tsconfig.json']) {
    const target = resolve(rootDir, 'apps', 'cli', relPath);
    if (!existsSync(target)) continue;
    const dest = resolve(snapshotDir, relPath);
    if (existsSync(dest)) continue;
    writeFileSync(dest, readFileSync(target));
  }
}

type CliSourceSnapshotOutputSignature = Readonly<{
  path: string;
  size: number;
  mtimeMs: number;
}>;

type CliSourceSnapshotPackageAdmission = Readonly<{
  dependencies: readonly string[];
  outputs: readonly CliSourceSnapshotOutputSignature[];
  dist: Readonly<{
    fileCount: number;
    totalBytes: number;
  }>;
}>;

function normalizeSnapshotRelativePath(path: string): string {
  return path.replaceAll('\\', '/');
}

function isSafeSnapshotWorkspaceName(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value);
}

function listPackageOutputSignatures(packageDir: string): CliSourceSnapshotOutputSignature[] {
  const outputPaths = new Set<string>(['package.json']);

  let packageJson: Record<string, unknown> = {};
  try {
    packageJson = JSON.parse(readFileSync(resolve(packageDir, 'package.json'), 'utf8')) as Record<string, unknown>;
  } catch {
    // The closure validator below will reject a missing or malformed manifest.
  }
  const collectDeclaredOutputTargets = (value: unknown): void => {
    if (typeof value === 'string') {
      if (value.startsWith('./') && !value.includes('*')) {
        outputPaths.add(normalizeSnapshotRelativePath(value.slice(2)));
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) collectDeclaredOutputTargets(item);
      return;
    }
    if (!value || typeof value !== 'object') return;
    for (const nested of Object.values(value)) collectDeclaredOutputTargets(nested);
  };
  collectDeclaredOutputTargets(packageJson.main);
  collectDeclaredOutputTargets(packageJson.module);
  collectDeclaredOutputTargets(packageJson.types);
  collectDeclaredOutputTargets(packageJson.exports);

  return [...outputPaths]
    .sort()
    .map((relativePath) => {
      const stats = statSync(resolve(packageDir, ...relativePath.split('/')));
      if (!stats.isFile()) {
        throw new Error(`CLI source snapshot package output is not a file: ${relativePath}`);
      }
      return {
        path: relativePath,
        size: stats.size,
        mtimeMs: stats.mtimeMs,
      };
    });
}

function readPackageDistAggregate(packageDir: string): { fileCount: number; totalBytes: number } {
  let fileCount = 0;
  let totalBytes = 0;
  const visit = (dir: string): void => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const absolutePath = resolve(dir, entry.name);
      const stats = lstatSync(absolutePath);
      if (stats.isSymbolicLink()) {
        throw new Error(`CLI source snapshot package dist contains a symlink: ${absolutePath}`);
      }
      if (stats.isDirectory()) {
        visit(absolutePath);
        continue;
      }
      if (!stats.isFile()) continue;
      fileCount += 1;
      totalBytes += stats.size;
    }
  };
  visit(resolve(packageDir, 'dist'));
  return { fileCount, totalBytes };
}

function readInternalWorkspaceDependencies(packageJsonPath: string): string[] {
  const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as {
    dependencies?: Record<string, unknown>;
    optionalDependencies?: Record<string, unknown>;
  };
  const dependencies = new Set<string>();
  for (const dependencyMap of [packageJson.dependencies, packageJson.optionalDependencies]) {
    if (!dependencyMap || typeof dependencyMap !== 'object') continue;
    for (const dependencyName of Object.keys(dependencyMap)) {
      if (!dependencyName.startsWith('@happier-dev/')) continue;
      const workspaceName = dependencyName.slice('@happier-dev/'.length).trim();
      if (!isSafeSnapshotWorkspaceName(workspaceName)) {
        throw new Error(`CLI source snapshot has an invalid workspace dependency name: ${dependencyName}`);
      }
      dependencies.add(workspaceName);
    }
  }
  return [...dependencies].sort();
}

function hasNoSymlinkEntries(rootPath: string): boolean {
  if (!existsSync(rootPath)) return true;
  if (lstatSync(rootPath).isSymbolicLink()) return false;
  if (!lstatSync(rootPath).isDirectory()) return true;
  return readdirSync(rootPath, { withFileTypes: true }).every((entry) =>
    hasNoSymlinkEntries(resolve(rootPath, entry.name)));
}

function publishCliSourceSnapshotAdmission(snapshotDir: string, rootDir: string): void {
  for (const relativePath of ['src', 'scripts', 'tools', 'bin', 'assets', 'package.json', 'tsconfig.json']) {
    const candidatePath = resolve(snapshotDir, relativePath);
    if (!hasNoSymlinkEntries(candidatePath)) {
      throw new Error(`CLI source copy snapshot aliases live source/config: ${candidatePath}`);
    }
  }

  const packages: Record<string, CliSourceSnapshotPackageAdmission> = {};
  const scopeDir = resolve(snapshotDir, 'node_modules', '@happier-dev');
  for (const entry of readdirSync(scopeDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    if (!isSafeSnapshotWorkspaceName(entry.name)) {
      throw new Error(`CLI source snapshot has an invalid workspace package name: ${entry.name}`);
    }
    const packageDir = resolve(scopeDir, entry.name);
    if (lstatSync(packageDir).isSymbolicLink()) {
      throw new Error(`CLI source snapshot package aliases live node_modules: ${packageDir}`);
    }
    const packageJsonPath = resolve(packageDir, 'package.json');
    const workspacePackageJsonPath = resolve(
      resolveCliWorkspacePackageDir(rootDir, entry.name),
      'package.json',
    );
    packages[entry.name] = {
      dependencies: readInternalWorkspaceDependencies(
        existsSync(workspacePackageJsonPath)
          ? workspacePackageJsonPath
          : packageJsonPath,
      ),
      outputs: listPackageOutputSignatures(packageDir),
      dist: readPackageDistAggregate(packageDir),
    };
  }
  for (const [workspaceName, packageAdmission] of Object.entries(packages)) {
    for (const dependencyWorkspaceName of packageAdmission.dependencies) {
      if (packages[dependencyWorkspaceName]) continue;
      throw new Error(
        `CLI source snapshot workspace closure is missing ${dependencyWorkspaceName}, required by ${workspaceName}`,
      );
    }
  }

  writeFileSync(
    resolve(snapshotDir, '.cli-source-snapshot-admission.json'),
    `${JSON.stringify({ version: 1, packages })}\n`,
    'utf8',
  );
}

function publishCliSourceCopySnapshot(
  snapshotDir: string,
  rootDir: string,
): Readonly<{ snapshotDir: string; cleanup: () => Promise<void> }> {
  sourceSnapshotGeneration += 1;
  const generationSuffix = `${process.pid}-${Date.now()}-${sourceSnapshotGeneration}`;
  const snapshotParentDir = dirname(snapshotDir);
  const publishedSnapshotDir = resolve(
    snapshotParentDir,
    `cli-source-snapshot-source-${generationSuffix}`,
  );
  const stagingSnapshotDir = `${publishedSnapshotDir}.source-snapshot-tmp.${generationSuffix}`;

  mkdirSync(snapshotParentDir, { recursive: true });
  rmSync(stagingSnapshotDir, { recursive: true, force: true });
  try {
    materializeCliSourceCopy(stagingSnapshotDir, rootDir);
    if (!hasCliDistSnapshotFirstPartyCopyClosure({ snapshotDir: stagingSnapshotDir, rootDir })) {
      throw new Error(
        `CLI source snapshot first-party dependency closure is incomplete or aliases live node_modules: ${stagingSnapshotDir}`,
      );
    }
    publishCliSourceSnapshotAdmission(stagingSnapshotDir, rootDir);
    renameSync(stagingSnapshotDir, publishedSnapshotDir);
    return {
      snapshotDir: publishedSnapshotDir,
      cleanup: async () => await rm(publishedSnapshotDir, { recursive: true, force: true }),
    };
  } catch (error) {
    rmSync(stagingSnapshotDir, { recursive: true, force: true });
    throw error;
  }
}

async function resolveCliSourceLaunchSpec(
  params: Readonly<{ testDir: string; env: NodeJS.ProcessEnv }>,
  rootDir: string,
  options: CliLaunchOptions,
): Promise<CliTestLaunchSpec> {
  const workspaceSourceLoader = pathToFileURL(resolve(rootDir, 'packages/cli-common/registerSourceRuntime.mjs')).href;
  const hasWorkspaceSourceLoader = params.env.NODE_OPTIONS?.includes(workspaceSourceLoader);
  if (!wantsCliSourceCopy(params.env) || hasWorkspaceSourceLoader) {
    const sourceEntrypoint = resolveCliSourceEntrypoint(rootDir);
    if (!existsSync(sourceEntrypoint)) {
      throw new Error(`CLI source entrypoint missing for test launch: ${sourceEntrypoint}`);
    }
    return {
      command: process.execPath,
      args: [sourceEntrypoint],
      cwd: resolve(rootDir, 'apps/cli'),
      env: { NODE_OPTIONS: hasWorkspaceSourceLoader
        ? params.env.NODE_OPTIONS
        : withWorkspaceSourceRuntime(params.env, rootDir).NODE_OPTIONS },
    };
  }
  const skipSharedDepsBuild = shouldSkipCliSharedDepsBuild(params.env);
  const ensureSharedDeps = async (env: NodeJS.ProcessEnv): Promise<void> => {
    await ensureCliSharedDepsBuilt(
      { ...params, env },
      {
        repoRoot: rootDir,
        runCommand: options.runCommand,
        skipSourceFreshnessCheck: options.skipSourceFreshnessCheck,
        timeoutMs: options.timeoutMs,
        pollIntervalMs: options.pollIntervalMs,
        staleAfterMs: options.staleAfterMs,
        buildTimeoutMs: options.buildTimeoutMs,
      },
    );
  };

  const { snapshotDir, cleanup } = await withWorkspaceBundleLock(
    async ({ heldLockValue }) => {
      const lockedEnv = {
        ...params.env,
        HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD: heldLockValue,
      };
      await ensureSharedDeps(lockedEnv);
      if (skipSharedDepsBuild || options.skipSourceFreshnessCheck === true) {
        await ensureCliSourceDevSharedDepsCurrent(
          { ...params, env: lockedEnv },
          {
            repoRoot: rootDir,
            runCommand: options.runCommand,
            buildTimeoutMs: options.buildTimeoutMs,
          },
        );
      }
      await ensureCliBundledPluginProjectionsCurrent(
        { ...params, env: lockedEnv },
        {
          repoRoot: rootDir,
          runCommand: options.runCommand,
          buildTimeoutMs: options.buildTimeoutMs,
        },
      );
      return publishCliSourceCopySnapshot(options.snapshotDir, rootDir);
    },
    {
      lockPath: resolveWorkspaceBundleLockPath(rootDir),
      heldLockValue: params.env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD,
      timeoutMs: options.timeoutMs,
      pollIntervalMs: options.pollIntervalMs,
      staleAfterMs: options.staleAfterMs,
      errorLabel: 'CLI source snapshot dependency-closure lock',
    },
  );

  try {
    const sourceEntrypoint = resolveCliSnapshotSourceEntrypoint(snapshotDir);
    if (!existsSync(sourceEntrypoint)) {
      throw new Error(`CLI source entrypoint missing for test launch: ${sourceEntrypoint}`);
    }

    const tsxHookSpecifier = resolveTsxImportHookSpecifier();
    if (!tsxHookSpecifier) {
      throw new Error('tsx import hook is required for CLI source entrypoint mode but could not be resolved');
    }

    return {
      command: process.execPath,
      args: ['--preserve-symlinks', '--preserve-symlinks-main', '--import', tsxHookSpecifier, sourceEntrypoint],
      cwd: snapshotDir,
      env: {
        NODE_OPTIONS: withWorkspaceSourceRuntime(params.env, rootDir).NODE_OPTIONS,
        TSX_TSCONFIG_PATH: resolveCliTsconfigPath(snapshotDir),
      },
      cleanup,
    };
  } catch (error) {
    try {
      await cleanup();
    } catch (cleanupError) {
      const primary = error instanceof Error ? error : new Error(String(error));
      const cleanupFailure = cleanupError instanceof Error
        ? cleanupError
        : new Error(String(cleanupError));
      throw new AggregateError(
        [primary, cleanupFailure],
        'CLI source launch-spec publication and cleanup failed',
      );
    }
    throw error;
  }
}

export { shouldUseCliSourceEntrypoint };
export async function resolveCliTestLaunchSpec(
  params: Readonly<{ testDir: string; env: NodeJS.ProcessEnv }>,
  options: CliLaunchRequestOptions = {},
): Promise<CliTestLaunchSpec> {
  const rootDir = options.repoRoot ?? repoRootDir();
  const snapshotOptions = (kind: 'dist' | 'source'): CliLaunchOptions => ({
    ...options,
    snapshotDir: options.snapshotDir ?? resolve(rootDir, '.project', 'tmp', `cli-${kind}-snapshot`),
  });

  if (options.preparedDistSnapshotOnly) {
    return {
      command: process.execPath,
      args: ['--preserve-symlinks', resolvePreparedDistSnapshotEntrypoint(snapshotOptions('dist').snapshotDir)],
    };
  }

  if (options.preferSourceEntrypoint || shouldUseCliSourceEntrypoint(params.env)) {
    return await resolveCliSourceLaunchSpec(params, rootDir, snapshotOptions('source'));
  }

  let snapshotEntrypoint: string;
  try {
    snapshotEntrypoint = await ensureCliDistSnapshotEntrypoint(params, snapshotOptions('dist'));
  } catch (error) {
    if (!existsSync(resolveCliSourceEntrypoint(rootDir))) {
      throw error;
    }
    return resolveCliSourceLaunchSpec(params, rootDir, snapshotOptions('source'));
  }

  return {
    command: process.execPath,
    args: ['--preserve-symlinks', snapshotEntrypoint],
  };
}
