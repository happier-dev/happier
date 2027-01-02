import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
} from 'node:fs';
import { copyFile, cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import type {
  build as EsbuildBuild,
  Plugin as EsbuildPlugin,
  transform as EsbuildTransform,
} from 'esbuild';
import {
  SOURCE_CONDITION,
  SOURCE_RUNTIME_COMMONJS_BANNER,
  SOURCE_RUNTIME_COMMONJS_DEFINE,
  SOURCE_RUNTIME_OUTPUT_OPTIONS,
  assertSourceRuntimeCode,
  bundleCliSourceSidecars,
  createCliSourceProjectionResolver,
  createWorkspaceSourceResolver,
  readCliSourceEntries,
  readWorkspacePackages,
  runtimePackageExports,
  dropRedundantSourceRuntimeChunkImports,
  stripUnusedSourceRuntimeBanners,
} from '../../sourceRuntimeEntries.mjs';

import cliDistBuildManifest from '../../cliDistBuildManifest.cjs';
import { getCliBinaryArtifactSupportTargetUnavailableReason } from '../../componentArtifactTarget.mjs';
import {
  BUNDLED_PLUGIN_PUBLICATION_FAILURES_RELATIVE_PATH as BUNDLED_PLUGIN_FAILURES_RELATIVE_PATH,
} from '../../bundledPluginPublicationPolicy.mjs';
import {
  assertResolvedRuntimeDependencyMatchesDeclaration,
  collectExternalRuntimeDependencies,
  projectCliRuntimeDependencyManifest,
  resolveInstalledRuntimePackage,
  resolveRuntimeDependencyRoots,
} from '../../workspaceRuntimeDependencies.mjs';
import {
  CLI_BINARY_TARGETS,
  resolveCliToolsPlatformDir,
  resolveCurrentBinaryTarget,
  resolveExecutableName,
  type BinaryTarget,
} from './targets.js';
import {
  commandExists,
  ensureFileExists,
  execOrThrow,
  resolvePnpmCommand,
  type RunCommand,
} from './commands.js';
import { compileNodeSingleExecutable } from './nodeSingleExecutable.js';
import {
  bundleInstalledPackageWithRuntimeDependencies,
  resolveWorkspaceBundlesFromPackageJson,
  resolveWorkspacePackageDeclaredFileEntries,
  vendorBundledPackageRuntimeDependencies,
} from '../workspaces/index.js';
import { readCliNodeWorkspaceRuntimeIdentityFromRuntimeRoot } from './copyCliNodeRuntimePayload.js';
import { finalizeRuntimeArtifactPayload } from './finalizeRuntimeArtifactPayload.js';
import { stageCliProxyApiManagedRuntime } from './stageCliProxyApiManagedRuntime.js';
import { stageProcessCustodyRuntime, stageProcessCustodyTargetRuntimes } from './stageProcessCustodyRuntime.js';
import { readValidatedWindowsServiceLauncher, WINDOWS_SERVICE_LAUNCHER_FILE_NAME } from '../service/windowsLauncher.js';
import { writeCliBinaryArtifactRuntimeAssetBuildManifest } from './refreshCliBinaryArtifactRuntimeAssetBuildManifest.js';
import { stageIrohNativeReleaseEvidence } from './stageIrohNativeReleaseEvidence.js';
import { IROH_NATIVE_PACKAGE_NAME, readIrohNativeRuntimeInputPaths, stageIrohNativeRuntime } from './stageIrohNativeRuntime.js';
import { stageCliTargetRuntimeDependencies } from './stageCliTargetRuntimeDependencies.js';

export { getCliBinaryArtifactSupportTargetUnavailableReason } from '../../componentArtifactTarget.mjs';

export const CLI_RUNTIME_EXTERNAL_PACKAGES = [
  'sharp',
  '@huggingface/transformers',
  'ffmpeg-static',
  'sherpa-onnx-node',
  'node-pty',
  '@homebridge/node-pty-prebuilt-multiarch',
] as const;

const CLI_OPTIONAL_RUNTIME_PACKAGES: readonly string[] = [
  '@huggingface/transformers',
  'sherpa-onnx-node',
  'sherpa-onnx-darwin-arm64',
  'sherpa-onnx-darwin-x64',
  'sherpa-onnx-linux-arm64',
  'sherpa-onnx-linux-x64',
  'sherpa-onnx-win-arm64',
  'sherpa-onnx-win-x64',
];

// Pino and ThreadStream locate workers relative to their packages, and Jiti
// lazily requires its Babel transform from its own dist directory.
const CLI_PACKAGE_RELATIVE_EXTERNAL_PACKAGES = ['pino', 'thread-stream', 'jiti'] as const;
const CLI_PACKAGE_RELATIVE_IMPORT = new RegExp(`^(${CLI_PACKAGE_RELATIVE_EXTERNAL_PACKAGES.join('|')})(/|$)`);
const CLI_NATIVE_CHUNK_DIR = 'package-dist/chunks';

function assertNativeCliAuthoredInputs(inputs: readonly string[]): void {
  const distInputs = inputs.map((path) => path.replaceAll('\\', '/')).filter((path) => {
    if (!/^(?:packages|apps)\//.test(path)) return false;
    const outputIndex = path.search(/\/(?:dist|package-dist|\.happier-plugin|\.happier-plugin-build)\//);
    if (outputIndex < 0) return false;
    const packagePath = path.slice(0, outputIndex);
    const dependencyPrefix = '/node_modules/';
    const dependencyIndex = packagePath.lastIndexOf(dependencyPrefix);
    // Installed third-party packages ship compiled code. An installed workspace
    // copy is still first-party and must come through source resolution.
    return dependencyIndex < 0 || packagePath.slice(dependencyIndex + dependencyPrefix.length).startsWith('@happier-dev/');
  });
  if (distInputs.length) {
    throw new Error(`[component-artifacts] native CLI consumed first-party built code: ${distInputs.join(', ')}`);
  }
}

const DAEMON_SUPPORT_ENTRYPOINT = '.happier-daemon-support.json';
const CLIPROXYAPI_MANAGED_RUNTIME_RELATIVE_PATH = join(
  'tools',
  'unpacked',
  'happier-cliproxyapi-managed',
);

type CliToolUnpackModule = {
  unpackTools?: (
    options: Readonly<{
      platformDir: string;
      toolsDir: string;
      tools: readonly string[];
    }>,
  ) => Promise<unknown> | unknown;
};

type CliPackageJson = Readonly<{
  dependencies?: Record<string, unknown>;
  optionalDependencies?: Record<string, unknown>;
}>;

export type CliBinaryArtifactSupportIdentity = Readonly<{
  fingerprint: string;
  workspaceRuntimeIdentity: string | null;
}>;

export type CliBinaryArtifactCodePayload = Readonly<{
  executableName: string;
  entrypoint: string;
  workspaceRuntimeIdentity: string;
  runtimeAssetRelativePath: string;
}>;

function assertCliNativeRuntimeTargetMatchesHost(
  target: BinaryTarget,
  commandProbe = commandExists,
): void {
  const reason = getCliBinaryArtifactSupportTargetUnavailableReason({
    target,
    commandProbe,
  });
  if (reason) throw new Error(reason);
}

function compareSupportIdentityPathNames(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function assertPhysicalPathWithinRepoRoot(
  repoRoot: string,
  path: string,
): string {
  const physicalRepoRoot = realpathSync(repoRoot);
  const physicalPath = realpathSync(path);
  const relativePath = relative(physicalRepoRoot, physicalPath);
  if (
    relativePath === '..' ||
    relativePath.startsWith(`..${sep}`) ||
    isAbsolute(relativePath)
  ) {
    throw new Error(
      `[component-artifacts] daemon support input escapes the repository root: ${physicalPath} (root: ${physicalRepoRoot})`,
    );
  }
  return physicalPath;
}

function hashSupportInputTree({
  hash,
  repoRoot,
  sourcePath,
  label,
}: Readonly<{
  hash: ReturnType<typeof createHash>;
  repoRoot: string;
  sourcePath: string;
  label: string;
}>): void {
  const activeDirectories = new Set<string>();

  const visit = (path: string, relativePath: string): void => {
    const entry = lstatSync(path);
    if (entry.isSymbolicLink()) {
      const resolvedTarget = assertPhysicalPathWithinRepoRoot(repoRoot, path);
      hash.update(`link\0${label}\0${relativePath.replaceAll('\\', '/')}\0`);
      visit(resolvedTarget, relativePath);
      return;
    }
    if (entry.isDirectory()) {
      const physicalPath = assertPhysicalPathWithinRepoRoot(repoRoot, path);
      if (activeDirectories.has(physicalPath)) {
        throw new Error(
          `[component-artifacts] daemon support input contains a directory symlink cycle: ${path}`,
        );
      }
      activeDirectories.add(physicalPath);
      hash.update(`dir\0${label}\0${relativePath.replaceAll('\\', '/')}\0`);
      for (const child of readdirSync(path, { withFileTypes: true }).sort(
        (left, right) => compareSupportIdentityPathNames(left.name, right.name),
      )) {
        visit(
          join(path, child.name),
          relativePath ? join(relativePath, child.name) : child.name,
        );
      }
      activeDirectories.delete(physicalPath);
      return;
    }
    if (!entry.isFile()) {
      throw new Error(
        `[component-artifacts] daemon support input has an unsupported file type: ${path}`,
      );
    }
    const bytes = readFileSync(path);
    hash.update(
      `file\0${label}\0${relativePath.replaceAll('\\', '/')}\0${entry.mode & 0o7777}\0${bytes.byteLength}\0`,
    );
    hash.update(bytes);
    hash.update('\0');
  };

  assertPhysicalPathWithinRepoRoot(repoRoot, sourcePath);
  visit(sourcePath, '');
}

function hashRequiredSupportInputPath({
  hash,
  repoRoot,
  sourcePath,
  label,
}: Readonly<{
  hash: ReturnType<typeof createHash>;
  repoRoot: string;
  sourcePath: string;
  label: string;
}>): void {
  if (!existsSync(sourcePath)) {
    throw new Error(
      `[component-artifacts] missing daemon support input: ${sourcePath}`,
    );
  }
  hashSupportInputTree({ hash, repoRoot, sourcePath, label });
}

function readCliPackageJson(repoRoot: string): CliPackageJson {
  const packageJsonPath = join(repoRoot, 'apps', 'cli', 'package.json');
  return JSON.parse(readFileSync(packageJsonPath, 'utf8')) as CliPackageJson;
}

function readRequiredCliRuntimePackageSpecs(repoRoot: string): ReadonlyArray<
  Readonly<{
    packageName: string;
    declaredSpec: string;
  }>
> {
  const cliPackageJson = projectCliRuntimeDependencyManifest(readCliPackageJson(repoRoot));
  return CLI_RUNTIME_EXTERNAL_PACKAGES.map((packageName) => {
    const declaredSpec =
      cliPackageJson.dependencies?.[packageName] ??
      cliPackageJson.optionalDependencies?.[packageName];
    if (typeof declaredSpec !== 'string' || !declaredSpec.trim()) {
      throw new Error(
        `[component-artifacts] missing CLI runtime dependency declaration for ${packageName}`,
      );
    }
    return { packageName, declaredSpec: declaredSpec.trim() };
  });
}

function hashRuntimeDependencyTree({
  hash,
  repoRoot,
  packageJsonPath,
  resolveFromPackageJsonPath = packageJsonPath,
  destinationNodeModulesPath,
  visitedDestinations = new Set<string>(),
  activeSourcePackageDirs = new Set<string>(),
}: Readonly<{
  hash: ReturnType<typeof createHash>;
  repoRoot: string;
  packageJsonPath: string;
  resolveFromPackageJsonPath?: string;
  destinationNodeModulesPath: string;
  visitedDestinations?: Set<string>;
  activeSourcePackageDirs?: Set<string>;
}>): void {
  const packageJson = JSON.parse(
    readFileSync(packageJsonPath, 'utf8'),
  ) as CliPackageJson;
  for (const dependency of collectExternalRuntimeDependencies(packageJson)) {
    let resolvedPackage: ReturnType<typeof resolveInstalledRuntimePackage>;
    try {
      resolvedPackage = resolveInstalledRuntimePackage({
        packageName: dependency.name,
        resolveFromPackageJsonPath,
        dereferenceRootDir: repoRoot,
      });
    } catch (error) {
      if (
        dependency.optional &&
        (error as NodeJS.ErrnoException | undefined)?.code ===
          'MODULE_NOT_FOUND'
      ) {
        continue;
      }
      throw error;
    }
    assertResolvedRuntimeDependencyMatchesDeclaration({
      dependency,
      resolvedPackageJsonPath: resolvedPackage.packageJsonPath,
      resolvedPackageJson: resolvedPackage.packageJson,
    });
    const physicalSourcePackageDir = assertPhysicalPathWithinRepoRoot(
      repoRoot,
      resolvedPackage.packageDir,
    );
    if (activeSourcePackageDirs.has(physicalSourcePackageDir)) continue;

    const destinationPath = join(
      destinationNodeModulesPath,
      ...dependency.name.split('/'),
    );
    if (visitedDestinations.has(destinationPath)) continue;
    visitedDestinations.add(destinationPath);
    hash.update(
      `runtime-package\0${destinationPath.replaceAll('\\', '/')}\0${dependency.declaredSpec}\0`,
    );
    hashSupportInputTree({
      hash,
      repoRoot,
      sourcePath: resolvedPackage.packageDir,
      label: `runtime-package:${destinationPath.replaceAll('\\', '/')}`,
    });

    const nextActiveSourcePackageDirs = new Set(activeSourcePackageDirs);
    nextActiveSourcePackageDirs.add(physicalSourcePackageDir);
    hashRuntimeDependencyTree({
      hash,
      repoRoot,
      packageJsonPath: resolvedPackage.packageJsonPath,
      resolveFromPackageJsonPath: realpathSync(resolvedPackage.packageJsonPath),
      destinationNodeModulesPath: join(destinationPath, 'node_modules'),
      visitedDestinations,
      activeSourcePackageDirs: nextActiveSourcePackageDirs,
    });
  }
}

/**
 * The daemon support artifact is intentionally owned by the CLI artifact
 * builder. Its identity is the exact source closure that the existing support
 * bundlers stage, plus the platform and Go toolchain that produce the managed
 * CLIProxyAPI executable. It is not a reusable cross-component layer format.
 */
export function readCliBinaryArtifactSupportIdentity({
  repoRoot,
  target = resolveCurrentBinaryTarget({ availableTargets: CLI_BINARY_TARGETS }),
  goVersion,
  cliProxyApiManagedRuntimeExecutablePath,
  processCustodyRuntimeExecutablePath,
  dependencyRootDir = repoRoot,
  sourceTree = false,
}: Readonly<{
  repoRoot: string;
  target?: BinaryTarget;
  goVersion: string;
  cliProxyApiManagedRuntimeExecutablePath?: string;
  processCustodyRuntimeExecutablePath?: string;
  /** Installed packages resolve under this root (default: repoRoot). */
  dependencyRootDir?: string;
  sourceTree?: boolean;
}>): CliBinaryArtifactSupportIdentity {
  const normalizedGoVersion = String(goVersion ?? '').trim();
  if (!normalizedGoVersion) {
    throw new Error(
      '[component-artifacts] daemon support identity requires a Go toolchain version',
    );
  }

  const hash = createHash('sha256');
  hash.update('happier:daemon-runtime-support:v3\0');
  // Source trees mount their packages, but retained guest payloads still use
  // this fingerprint to invalidate on changes to those installed inputs.
  if (sourceTree) hash.update('source-tree\0');
  hash.update(`target\0${target.os}\0${target.arch}\0${target.exeExt}\0`);
  hash.update(`node\0${process.version}\0`);
  hash.update(`go\0${normalizedGoVersion}\0`);
  const cliDir = join(repoRoot, 'apps', 'cli');
  const workspacePackages = resolveWorkspaceBundlesFromPackageJson({
    repoRoot,
    hostPackageDir: cliDir,
  }).map(({ packageName, srcDir }) => ({
    packageName,
    packageJsonPath: join(srcDir, 'package.json'),
  }));
  for (const { packageName, packageJsonPath } of workspacePackages) {
    hash.update(`workspace-package\0${packageName}\0`);
    hashRuntimeDependencyTree({
      hash,
      repoRoot: dependencyRootDir,
      packageJsonPath,
      destinationNodeModulesPath: join(
        'node_modules',
        ...packageName.split('/'),
        'node_modules',
      ),
    });
    if (packageName === IROH_NATIVE_PACKAGE_NAME) {
      // Staging builds these outputs from the Rust inputs; checkout outputs are not inputs.
      for (const sourcePath of readIrohNativeRuntimeInputPaths(dirname(packageJsonPath)))
        hashRequiredSupportInputPath({ hash, repoRoot, sourcePath,
          label: `workspace-support:${packageName}/${relative(dirname(packageJsonPath), sourcePath).replaceAll('\\', '/')}` });
      continue;
    }
    for (const name of resolveWorkspacePackageDeclaredFileEntries(dirname(packageJsonPath), 'native')) {
      const sourcePath = join(dirname(packageJsonPath), name);
      if (existsSync(sourcePath))
        hashSupportInputTree({
          hash,
          repoRoot,
          sourcePath,
          label: `workspace-support:${packageName}/${name}`,
        });
    }
  }

  const cliPackageJsonPath = join(cliDir, 'package.json');
  hashRuntimeDependencyTree({
    hash,
    repoRoot: dependencyRootDir,
    packageJsonPath: cliPackageJsonPath,
    destinationNodeModulesPath: 'node_modules',
  });
  for (const {
    packageName,
    declaredSpec,
  } of readRequiredCliRuntimePackageSpecs(repoRoot)) {
    hash.update(`required-runtime-package\0${packageName}\0${declaredSpec}\0`);
  }

  hashRequiredSupportInputPath({
    hash,
    repoRoot,
    sourcePath: join(repoRoot, 'apps', 'cli', 'tools', 'archives'),
    label: 'tools:archives',
  });
  hashRequiredSupportInputPath({
    hash,
    repoRoot,
    sourcePath: join(repoRoot, 'apps', 'cli', 'tools', 'licenses'),
    label: 'tools:licenses',
  });
  hashRequiredSupportInputPath({
    hash,
    repoRoot,
    sourcePath: join(repoRoot, 'apps', 'cli', 'scripts', 'unpack-tools.cjs'),
    label: 'tools:unpack-script',
  });
  hashRequiredSupportInputPath({
    hash,
    repoRoot,
    sourcePath: join(
      repoRoot,
      'packages',
      'plugins',
      'cliproxyapi',
      'package.json',
    ),
    label: 'cliproxyapi:package-json',
  });
  hashRequiredSupportInputPath({
    hash,
    repoRoot,
    sourcePath: join(
      repoRoot,
      'packages',
      'plugins',
      'cliproxyapi',
      'managed-runtime',
    ),
    label: 'cliproxyapi:managed-runtime',
  });
  if (cliProxyApiManagedRuntimeExecutablePath) {
    hashRequiredSupportInputPath({
      hash,
      repoRoot,
      sourcePath: cliProxyApiManagedRuntimeExecutablePath,
      label: 'cliproxyapi:prebuilt-runtime',
    });
  }

  // The native process-custody runtime is part of the same publication
  // closure. Its Go module source is always an identity input; the staged
  // bytes are hashed when a release caller supplies an exact prebuilt. Without
  // one, this source closure is the canonical workspace-build input.
  hashRequiredSupportInputPath({
    hash,
    repoRoot,
    sourcePath: join(repoRoot, 'apps', 'cli', 'native', 'processcustody'),
    label: 'process-custody:module-source',
  });
  if (processCustodyRuntimeExecutablePath) {
    hashRequiredSupportInputPath({
      hash,
      repoRoot,
      sourcePath: processCustodyRuntimeExecutablePath,
      label: 'process-custody:prebuilt-runtime',
    });
  } else {
    hash.update('process-custody:runtime-input\0workspace-source\0');
  }

  // The support payload can change when its owner’s staging/finalization
  // semantics change. Keep those implementation inputs owner-local rather
  // than giving a component consumer a second closure decision.
  for (const relativePath of [
    'packages/cli-common/src/componentArtifacts/buildCliBinaryArtifactPayload.ts',
    'packages/cli-common/src/componentArtifacts/stageCliTargetRuntimeDependencies.ts',
    'packages/cli-common/src/componentArtifacts/finalizeRuntimeArtifactPayload.ts',
    'packages/cli-common/src/componentArtifacts/projectDuplicateRuntimePackages.ts',
    'packages/cli-common/src/componentArtifacts/selectUnreadDependencyFiles.ts',
    'packages/cli-common/src/componentArtifacts/targets.ts',
    'packages/cli-common/nodePtySpawnHelperPermissions.cjs',
    'packages/cli-common/src/componentArtifacts/stageCliProxyApiManagedRuntime.ts',
    'packages/cli-common/src/componentArtifacts/stageProcessCustodyRuntime.ts',
    'packages/cli-common/src/componentArtifacts/stageIrohNativeRuntime.ts',
    'packages/cli-common/src/service/windowsLauncher.ts',
    'packages/cli-common/src/componentArtifacts/cliRuntimeSidecars.ts',
    'packages/cli-common/src/workspaces/index.ts',
    'packages/cli-common/src/workspaces/authorDeclarationArchive.ts',
    'packages/cli-common/workspaceRuntimeDependencies.mjs',
    'packages/cli-common/componentArtifactTarget.mjs',
  ]) {
    hashRequiredSupportInputPath({
      hash,
      repoRoot,
      sourcePath: join(repoRoot, relativePath),
      label: `owner:${relativePath}`,
    });
  }

  return {
    fingerprint: hash.digest('hex'),
    workspaceRuntimeIdentity: null,
  };
}

export async function copyCliRuntimeTools(
  repoRoot: string,
  payloadDir: string,
  target: BinaryTarget,
  includeDifftastic = false,
): Promise<void> {
  const sourceToolsDir = join(repoRoot, 'apps', 'cli', 'tools');
  const targetToolsDir = join(payloadDir, 'tools');
  const targetArchivesDir = join(targetToolsDir, 'archives');
  await mkdir(targetToolsDir, { recursive: true });
  await rm(targetArchivesDir, { recursive: true, force: true });
  await cp(join(sourceToolsDir, 'archives'), targetArchivesDir, {
    recursive: true,
  });
  await cp(join(sourceToolsDir, 'licenses'), join(targetToolsDir, 'licenses'), {
    recursive: true,
    dereference: true,
  });

  const unpackToolsScript = join(
    repoRoot,
    'apps',
    'cli',
    'scripts',
    'unpack-tools.cjs',
  );
  const requireFromUnpackTools = createRequire(unpackToolsScript);
  const unpackToolsModule = requireFromUnpackTools(
    unpackToolsScript,
  ) as CliToolUnpackModule;
  if (typeof unpackToolsModule.unpackTools !== 'function') {
    throw new Error(
      '[component-artifacts] apps/cli/scripts/unpack-tools.cjs must export unpackTools()',
    );
  }

  await unpackToolsModule.unpackTools({
    platformDir: resolveCliToolsPlatformDir(target),
    toolsDir: targetToolsDir,
    tools: includeDifftastic ? ['ripgrep', 'zellij', 'difftastic'] : ['ripgrep', 'zellij'],
  });
  await rm(targetArchivesDir, { recursive: true, force: true });
}

type CliBinaryArtifactCodeOptions = {
  repoRoot: string;
  payloadDir: string;
  target?: BinaryTarget;
  externals?: string[];
  runCommand?: RunCommand;
  controllerBuildOrigin?: 'official';
};

/** How an installed CLI names its entry points: always the one build in `package-dist`. */
export function projectCliRuntimeEntrypoints(manifest: Readonly<{ exports?: object; imports?: object }>) {
  return {
    type: 'module',
    main: './package-dist/index.mjs',
    module: './package-dist/index.mjs',
    exports: Object.fromEntries(
      Object.keys(manifest.exports ?? {}).map((key) => [
        key,
        `./package-dist/${key === '.' ? 'index' : key.slice(2)}.mjs`,
      ]),
    ),
    imports: Object.fromEntries(
      Object.entries(manifest.imports ?? {}).map(([key, value]) => [
        key,
        `./package-dist/${String(
          (value as Record<string, unknown>)[SOURCE_CONDITION],
        )
          .slice('./src/'.length)
          .replace(/\.[^.]+$/, '')}.mjs`,
      ]),
    ),
  };
}

export async function buildCliBinaryArtifactCodePayload({
  target = resolveCurrentBinaryTarget({ availableTargets: CLI_BINARY_TARGETS }),
  compileBinary = compileNodeSingleExecutable,
  ...options
}: CliBinaryArtifactCodeOptions & {
  commandProbe?: (cmd: string) => boolean;
  compileBinary?: typeof compileNodeSingleExecutable;
}): Promise<CliBinaryArtifactCodePayload> {
  const { code } = await stageCliBinaryArtifactCodePayload({ ...options, target });
  await compileBinary({
    repoRoot: options.repoRoot,
    target,
    outfile: join(options.payloadDir, code.executableName),
    runCommand: options.runCommand,
  });
  return code;
}

// Older Stack tooling tests for the former prepareCliBinaryArtifactCodePayload
// export to enable its old retention protocol. Its absence keeps those callers
// on the full build path when they select a revision with this producer.
/** Compile and stage the authored bundle, optionally recording its consumed source. */
export async function stageCliBinaryArtifactCodePayload({
  repoRoot,
  payloadDir,
  target = resolveCurrentBinaryTarget({ availableTargets: CLI_BINARY_TARGETS }),
  externals = [],
  runCommand = execOrThrow,
  recordCodeInputs = false,
  controllerBuildOrigin,
}: CliBinaryArtifactCodeOptions & { recordCodeInputs?: boolean }): Promise<{
  code: CliBinaryArtifactCodePayload;
  codeInputFiles?: string[];
}> {
  const physicalRepoRoot = realpathSync(repoRoot);
  const cliDir = join(repoRoot, 'apps', 'cli');
  const requireFromProject = createRequire(join(cliDir, 'package.json'));
  const esbuild = requireFromProject('esbuild') as Readonly<{
    build: typeof EsbuildBuild;
    transform: typeof EsbuildTransform;
  }>;
  const manifest = readCliPackageJson(repoRoot) as CliPackageJson & {
    exports?: Record<string, unknown>;
    imports?: Record<string, unknown>;
  };
  const workspacePackages = await readWorkspacePackages(repoRoot);
  // Native code payloads also serve local source builds. Derive their locator,
  // manifest assets and failures together without publishing into the checkout.
  const generatorPath = join(cliDir, 'scripts/build-owned/generateBundledPluginEntries.ts');
  const sourceRegistrationUrl = pathToFileURL(join(repoRoot, 'packages/cli-common/registerSourceRuntime.mjs')).href;
  const derivesDaemonProjections = existsSync(generatorPath) || existsSync(join(repoRoot, 'packages/plugins'));
  await mkdir(payloadDir, { recursive: true });
  const daemonProjectionRoot = derivesDaemonProjections
    ? await mkdtemp(join(payloadDir, '.source-daemon-projections-'))
    : undefined;
  const consumed = new Set<string>();
  const traceInputs: EsbuildPlugin = {
    name: 'cli-payload-consumed-source',
    setup(builder) {
      builder.onLoad({ filter: /.*/, namespace: 'file' }, ({ path }) => {
        const key = relative(physicalRepoRoot, path).replaceAll('\\', '/');
        if (key.startsWith('../') || isAbsolute(key) || key.split('/').includes('node_modules')) return;
        consumed.add(key);
      });
    },
  };
  // Observe file inputs before specialized loaders consume them.
  const build: typeof EsbuildBuild = options => esbuild.build(recordCodeInputs
    ? { ...options, plugins: [traceInputs, ...(options.plugins ?? [])] }
    : options);
  try {
    if (daemonProjectionRoot) {
      // The publisher's required-package policy refuses missing host code here,
      // before bundling or native compilation. Optional failures stay with the
      // payload's projections and diagnostics for runtime exclusion.
      await runCommand(process.execPath, [
        '--conditions=happier-source', '--experimental-strip-types',
        '--import', sourceRegistrationUrl, generatorPath,
        '--daemon-projections', '--daemon-output-root', daemonProjectionRoot,
      ], { cwd: repoRoot });
      await ensureFileExists(join(daemonProjectionRoot,
        'apps/cli/src/plugins/projection/registry/sources/generatedBundledPluginManifests.ts'));
    }
    const { entries, pluginMetadata, privatePluginEntryResolver, lazySourceEntryResolver } = await readCliSourceEntries({
      repoDir: repoRoot,
      projectionRoot: daemonProjectionRoot ?? repoRoot,
      manifest,
      transform: esbuild.transform,
      cliPrefix: '',
      mainOutput: 'package-dist/index',
      publicPrefix: 'package-dist',
      privatePluginEntryForwarderDir: CLI_NATIVE_CHUNK_DIR,
      chunkDir: CLI_NATIVE_CHUNK_DIR,
      pluginPrefix: (name) => `node_modules/${name}`,
    });
    // Give these existing dynamic imports stable entry files in the same split
    // graph so the release verifier can run their packed implementations.
    for (const [name, source] of Object.entries({
      'archiveExtraction': 'packages/release-runtime/src/archiveExtraction.ts',
      'workflowDocumentV1': 'packages/protocol/src/workflows/workflowDocumentV1.ts',
      'pushNotifications': 'apps/cli/src/api/pushNotifications.ts',
    })) {
      const sourcePath = join(repoRoot, source);
      if (existsSync(sourcePath)) entries[`package-dist/runtime/${name}`] = sourcePath;
    }
    const mergedExternals = [
      ...new Set([
        ...CLI_RUNTIME_EXTERNAL_PACKAGES,
        ...externals.map((value) => value.trim()).filter(Boolean),
      ]),
    ];
    const dependencyRoot = resolveRuntimeDependencyRoots({ physicalApprovedRoot: physicalRepoRoot }).dependencyRootDir ?? repoRoot;
    const packageRelativeImports = new Map<string, { name: string; importer: string }>();
    await build({
      absWorkingDir: repoRoot,
      entryPoints: entries,
      outdir: payloadDir,
      bundle: true,
      splitting: true,
      format: 'esm',
      platform: 'node',
      target: 'node20',
      ...SOURCE_RUNTIME_OUTPUT_OPTIONS,
      // Each authored entry keeps its own tsconfig. Forcing the CLI tsconfig on
      // third-party JavaScript wrongly parses legacy CommonJS as strict modules.
      conditions: [SOURCE_CONDITION],
      // The full split graph can exceed the Node esbuild service string limit.
      // Its entry paths and chunk directory already identify every emitted script.
      chunkNames: `${CLI_NATIVE_CHUNK_DIR}/[name]-[hash]`,
      logLevel: 'silent',
      banner: { js: SOURCE_RUNTIME_COMMONJS_BANNER },
      define: {
        ...SOURCE_RUNTIME_COMMONJS_DEFINE,
        ...(controllerBuildOrigin && { __HAPPIER_CONTROLLER_BUILD_ORIGIN__: JSON.stringify(controllerBuildOrigin) }),
      },
      plugins: [
        ...(daemonProjectionRoot ? [createCliSourceProjectionResolver({ projectionRoot: daemonProjectionRoot })] : []),
        privatePluginEntryResolver,
        ...(lazySourceEntryResolver ? [lazySourceEntryResolver] : []),
        {
          name: 'native-cli-package-relative-dependencies',
          setup(builder) {
            builder.onResolve({ filter: CLI_PACKAGE_RELATIVE_IMPORT, namespace: 'file' }, ({ path, importer }) => {
              const name = path.split('/', 1)[0]!;
              const installed = resolveInstalledRuntimePackage({ packageName: name,
                resolveFromPackageJsonPath: importer, dereferenceRootDir: dependencyRoot });
              const packageDir = realpathSync(installed.packageDir);
              if (manifest.dependencies?.[name] || manifest.optionalDependencies?.[name]) {
                const host = resolveInstalledRuntimePackage({ packageName: name,
                  resolveFromPackageJsonPath: join(cliDir, 'package.json'), dereferenceRootDir: dependencyRoot });
                if (realpathSync(host.packageDir) === packageDir) return { path, external: true };
              }
              // Shared chunks can import different installed copies of the same
              // dependency. A package alias keeps each lookup in its own scope.
              const inputPath = relative(dependencyRoot, packageDir).replaceAll('\\', '/');
              const scope = createHash('sha256').update(inputPath).digest('hex');
              const alias = `@happier-native-dependencies/${name}-${scope}`;
              packageRelativeImports.set(alias, { name, importer });
              return { path: alias + path.slice(name.length), external: true };
            });
          },
        },
        createWorkspaceSourceResolver({
          workspacePackages,
          requireFromProject,
          externalPackages: mergedExternals,
        }),
        {
          name: 'native-cli-authored-inputs',
          setup(builder) {
            builder.onLoad({ filter: /[/\\](dist|package-dist|\.happier-plugin|\.happier-plugin-build)[/\\]/, namespace: 'file' }, ({ path }) => {
              assertNativeCliAuthoredInputs([relative(physicalRepoRoot, path)]);
            });
          },
        },
      ],
    });
    for (const [alias, { name, importer }] of packageRelativeImports) {
      bundleInstalledPackageWithRuntimeDependencies({ packageName: name, resolveFromPackageJsonPath: importer,
        destNodeModulesDir: join(payloadDir, 'node_modules'), destPackageName: alias, dereferenceRootDir: dependencyRoot });
    }
    const sidecars = await bundleCliSourceSidecars({
      repoDir: repoRoot,
      outputDir: join(payloadDir, 'scripts'),
      build,
      workspacePackages,
      requireFromProject,
    });
    assertNativeCliAuthoredInputs(Object.keys(sidecars.metafile.inputs));
    const chunkDir = join(payloadDir, CLI_NATIVE_CHUNK_DIR);
    const emitted = [
      ...Object.keys(entries).map((name) => join(payloadDir, `${name}.js`)),
      ...(existsSync(chunkDir) ? readdirSync(chunkDir).map((name) => join(chunkDir, name)) : []),
      ...sidecars.codeFiles,
    ];
    await stripUnusedSourceRuntimeBanners(emitted);
    await dropRedundantSourceRuntimeChunkImports(emitted);
    await assertSourceRuntimeCode(emitted);
    const assets = join(cliDir, 'assets');
    if (existsSync(assets))
      await cp(assets, join(payloadDir, 'assets'), {
        recursive: true,
        filter: (path) => !daemonProjectionRoot || path !== join(assets, 'bundled-plugin-manifests'),
      });
    if (daemonProjectionRoot) {
      const projectedCliDir = join(daemonProjectionRoot, 'apps/cli');
      const projectedAssets = join(projectedCliDir, 'assets');
      if (existsSync(projectedAssets))
        await cp(projectedAssets, join(payloadDir, 'assets'), { recursive: true });
      const failuresTarget = join(payloadDir, BUNDLED_PLUGIN_FAILURES_RELATIVE_PATH);
      await mkdir(dirname(failuresTarget), { recursive: true });
      await copyFile(join(projectedCliDir, BUNDLED_PLUGIN_FAILURES_RELATIVE_PATH), failuresTarget);
    }
    for (const key of Object.keys(entries).filter((key) =>
      key.startsWith('package-dist/'),
    )) {
      await writeFile(
        join(payloadDir, key + '.mjs'),
        `export * from './${key.split('/').at(-1)}.js';\n`,
      );
    }
    await writeFile(
      join(payloadDir, 'package.json'),
      JSON.stringify({
        ...manifest,
        ...projectCliRuntimeEntrypoints(manifest),
        bundledDependencies: pluginMetadata.map((item) =>
          String(item.package.name),
        ),
      }),
    );
    for (const item of pluginMetadata) {
      const pluginDir = join(payloadDir, item.prefix);
      await mkdir(join(pluginDir, '.happier-plugin'), { recursive: true });
      await writeFile(
        join(pluginDir, 'package.json'),
        JSON.stringify({
          ...item.package,
          type: 'module',
          exports: runtimePackageExports(item.package.exports),
          imports: runtimePackageExports(item.package.imports),
        }),
      );
      for (const path of (item.package.files as string[] | undefined) ?? []) {
        if (
          path === 'package.json' ||
          path === 'src' ||
          path === 'dist' ||
          path.includes('*')
        )
          continue;
        // Source binary payloads build executable leaves from source above; never copy stale generated bytes.
        if (path === '.happier-plugin' || path.startsWith('.happier-plugin/')
          || path === '.happier-plugin-build' || path.startsWith('.happier-plugin-build/')) continue;
        const source = join(item.sourceDir, path);
        if (existsSync(source))
          await cp(source, join(pluginDir, path), { recursive: true });
      }
      await writeFile(
        join(pluginDir, '.happier-plugin/plugin.json'),
        JSON.stringify(item.manifest),
      );
    }
    if (pluginMetadata.some((item) => item.manifest.contributes !== undefined)) {
      const uiPreparationDir = await mkdtemp(
        join(payloadDir, '.source-plugin-ui-'),
      );
      try {
        await runCommand(
          process.execPath,
          [
            '--conditions=happier-source',
            '--import',
            sourceRegistrationUrl,
            join(repoRoot, 'apps/ui/scripts/prepareSourcePluginUiArtifacts.mjs'),
          ],
          {
            cwd: repoRoot,
            input: JSON.stringify({
              repoRoot,
              outputDir: uiPreparationDir,
              plugins: pluginMetadata.map((item) => ({
                directory: String(item.package.name).slice(
                  '@happier-dev/plugins-'.length,
                ),
                manifest: item.manifest,
              })),
              artifactOutputDirs: Object.fromEntries(
                pluginMetadata.map((item) => [
                  String(item.package.name).slice('@happier-dev/plugins-'.length),
                  join(payloadDir, item.prefix, 'dist/happier-plugin-ui'),
                ]),
              ),
            }),
          },
        );
      } finally {
        await rm(uiPreparationDir, { recursive: true, force: true });
      }
    }
    const staticAssets = join(
      cliDir,
      'src/plugins/projection/registry/static-assets',
    );
    if (existsSync(staticAssets))
      await cp(
        staticAssets,
        join(
          payloadDir,
          'package-dist/plugins/projection/registry/static-assets',
        ),
        { recursive: true },
      );
    const workspaceRuntimePackages = pluginMetadata.map((item) =>
      String(item.package.name),
    );
    const workspaceRuntimeIdentity =
      readCliNodeWorkspaceRuntimeIdentityFromRuntimeRoot({
        runtimeRoot: payloadDir,
        packageNames: workspaceRuntimePackages,
      }).fingerprint;
    const executableName = resolveExecutableName({ baseName: 'happier', target });
    const code = {
      executableName,
      entrypoint: executableName,
      workspaceRuntimeIdentity,
      runtimeAssetRelativePath:
        `${CLIPROXYAPI_MANAGED_RUNTIME_RELATIVE_PATH}${target.exeExt}`.replaceAll(
          '\\',
          '/',
        ),
    };
    const projectionPrefix = daemonProjectionRoot && relative(physicalRepoRoot, daemonProjectionRoot).replaceAll('\\', '/') + '/';
    const codeInputFiles = recordCodeInputs ? [...consumed].filter(path => !projectionPrefix || !path.startsWith(projectionPrefix)).sort() : undefined;
    cliDistBuildManifest.writeCliDistBuildManifest(
      join(payloadDir, 'package-dist/index.mjs'),
      {
        workspaceRuntimeIdentity,
        ...(workspaceRuntimePackages.length ? { workspaceRuntimePackages } : {}),
      },
    );
    if (daemonProjectionRoot) {
      await runCommand(process.execPath, [
        '--conditions=happier-source', '--experimental-strip-types',
        '--import', sourceRegistrationUrl, generatorPath, '--packaged-registry-root', payloadDir,
        join(daemonProjectionRoot, 'apps/cli/src/plugins/projection/registry/sources/generatedBundledPluginManifests.ts'),
      ], { cwd: repoRoot });
    }
    return { code, codeInputFiles };
  } finally {
    if (daemonProjectionRoot) await rm(daemonProjectionRoot, { recursive: true, force: true });
  }
}

export async function buildCliBinaryArtifactSupportPayload({
  repoRoot,
  payloadDir,
  target = resolveCurrentBinaryTarget({ availableTargets: CLI_BINARY_TARGETS }),
  runCommand = execOrThrow,
  commandProbe = commandExists,
  cliProxyApiManagedRuntimeExecutablePath,
  processCustodyRuntimeExecutablePath,
  supportArtifactFingerprint,
  goVersion,
  preserveCompilePayloadAssets = false,
  bundleDevelopmentTools = true,
  includeIrohNativeReleaseEvidence = false,
  dependencyRootDir = repoRoot,
  sourceTree = false,
}: {
  repoRoot: string;
  payloadDir: string;
  target?: BinaryTarget;
  runCommand?: RunCommand;
  commandProbe?: (cmd: string) => boolean;
  cliProxyApiManagedRuntimeExecutablePath?: string;
  processCustodyRuntimeExecutablePath?: string;
  supportArtifactFingerprint?: string;
  goVersion?: string;
  preserveCompilePayloadAssets?: boolean;
  bundleDevelopmentTools?: boolean;
  includeIrohNativeReleaseEvidence?: boolean;
  /** Installed packages resolve under this root (default: repoRoot); a source revision tree mounts its checkout's installation. */
  dependencyRootDir?: string;
  sourceTree?: boolean;
}): Promise<
  Readonly<{
    entrypoint: string;
    workspaceRuntimeIdentity: string;
    runtimeAssetRelativePath?: string;
  }>
> {
  assertCliNativeRuntimeTargetMatchesHost(target, commandProbe);
  const expectedSupportFingerprint = String(
    supportArtifactFingerprint ?? '',
  ).trim();
  const normalizedGoVersion = String(goVersion ?? '').trim();
  if (expectedSupportFingerprint && !normalizedGoVersion) {
    throw new Error(
      '[component-artifacts] daemon support publication requires its Go toolchain identity',
    );
  }
  if (expectedSupportFingerprint) {
    const before = readCliBinaryArtifactSupportIdentity({
      repoRoot,
      target,
      goVersion: normalizedGoVersion,
      cliProxyApiManagedRuntimeExecutablePath,
      processCustodyRuntimeExecutablePath,
      dependencyRootDir,
      sourceTree,
    });
    if (before.fingerprint !== expectedSupportFingerprint) {
      throw new Error(
        `[component-artifacts] daemon support publication changed before staging (expected ${expectedSupportFingerprint}, found ${before.fingerprint})`,
      );
    }
  }

  const pnpm = resolvePnpmCommand({ commandProbe });
  await mkdir(payloadDir, { recursive: true });
  const runtimeSupportDirectories = preserveCompilePayloadAssets
    ? []
    : ['node_modules', 'tools', '.project'];
  await Promise.all(
    runtimeSupportDirectories.map(async (name) => {
      await rm(join(payloadDir, name), { recursive: true, force: true });
    }),
  );

  if (!sourceTree) {
    vendorBundledPackageRuntimeDependencies({
      srcPackageJsonPath: join(repoRoot, 'apps/cli/package.json'),
      destPackageDir: payloadDir,
      dereferenceRootDir: dependencyRootDir,
      excludeRootDependencies: CLI_OPTIONAL_RUNTIME_PACKAGES,
    });
  }
  const workspaceBundles = resolveWorkspaceBundlesFromPackageJson({
    repoRoot,
    hostPackageDir: join(repoRoot, 'apps/cli'),
  });
  for (const { srcDir, packageName } of workspaceBundles) {
    const destination = join(
      payloadDir,
      'node_modules',
      ...packageName.split('/'),
    );
    if (!sourceTree) {
      vendorBundledPackageRuntimeDependencies({
        srcPackageJsonPath: join(srcDir, 'package.json'),
        destPackageDir: destination,
        dereferenceRootDir: dependencyRootDir,
      });
    }
    // Native/static support is consumed beside the source-bundled graph.
    // Authored TypeScript and private package dist never enter this tree.
    if (packageName === IROH_NATIVE_PACKAGE_NAME)
      await stageIrohNativeRuntime({ packageDir: srcDir, nativeDir: join(destination, 'native'), target, runCommand });
    else for (const name of resolveWorkspacePackageDeclaredFileEntries(srcDir, 'native')) {
      const source = join(srcDir, name);
      if (existsSync(source)) {
        await mkdir(dirname(join(destination, name)), { recursive: true });
        await cp(source, join(destination, name), { recursive: true });
      }
    }
    if (existsSync(join(destination, 'native')))
      await copyFile(
        join(srcDir, 'package.json'),
        join(destination, 'package.json'),
      );
  }
  if (!sourceTree) {
    await stageCliTargetRuntimeDependencies({
      repoRoot,
      payloadDir,
      target,
      runCommand,
      commandProbe,
    });
  }
  await copyCliRuntimeTools(repoRoot, payloadDir, target, bundleDevelopmentTools);
  const cliProxyApiManagedRuntime = bundleDevelopmentTools ? await stageCliProxyApiManagedRuntime({
    repoRoot,
    payloadDir,
    target,
    pnpm,
    runCommand,
    prebuiltExecutablePath: cliProxyApiManagedRuntimeExecutablePath,
  }) : null;
  await stageProcessCustodyRuntime({
    repoRoot,
    payloadDir,
    target,
    runCommand,
    prebuiltExecutablePath: processCustodyRuntimeExecutablePath,
  });
  // Static Linux helpers the Session holder bootstrap places in container targets.
  await stageProcessCustodyTargetRuntimes({ repoRoot, payloadDir, runCommand });
  if (target.os === 'windows' && target.arch === 'x64') {
    const launcher = join(repoRoot, 'packages', 'cli-common', 'native', 'windows', 'bin', 'windows-x64', WINDOWS_SERVICE_LAUNCHER_FILE_NAME);
    await writeFile(join(payloadDir, WINDOWS_SERVICE_LAUNCHER_FILE_NAME), await readValidatedWindowsServiceLauncher(launcher));
  }
  await stageIrohNativeReleaseEvidence({
    repoRoot,
    payloadDir,
    required: includeIrohNativeReleaseEvidence,
    runCommand,
  });
  if (expectedSupportFingerprint) {
    await writeFile(
      join(payloadDir, DAEMON_SUPPORT_ENTRYPOINT),
      `${JSON.stringify({ version: 1, artifactFingerprint: expectedSupportFingerprint })}\n`,
      'utf8',
    );
  }
  // Only a complete CLI payload includes the standalone Node executable.
  await finalizeRuntimeArtifactPayload(payloadDir, target, { omitSharpMusl: preserveCompilePayloadAssets });
  const supportHash = createHash('sha256');
  for (const name of ['node_modules', 'tools']) {
    hashRequiredSupportInputPath({
      hash: supportHash,
      repoRoot: payloadDir,
      sourcePath: join(payloadDir, name),
      label: name,
    });
  }

  if (expectedSupportFingerprint) {
    const after = readCliBinaryArtifactSupportIdentity({
      repoRoot,
      target,
      goVersion: normalizedGoVersion,
      cliProxyApiManagedRuntimeExecutablePath,
      processCustodyRuntimeExecutablePath,
      dependencyRootDir,
      sourceTree,
    });
    if (after.fingerprint !== expectedSupportFingerprint) {
      throw new Error(
        `[component-artifacts] daemon support publication changed while staging (expected ${expectedSupportFingerprint}, found ${after.fingerprint})`,
      );
    }
  }

  return {
    entrypoint: DAEMON_SUPPORT_ENTRYPOINT,
    workspaceRuntimeIdentity: supportHash.digest('hex'),
    runtimeAssetRelativePath: cliProxyApiManagedRuntime
      ? relative(payloadDir, cliProxyApiManagedRuntime.executablePath).replaceAll('\\', '/')
      : undefined,
  };
}

/**
 * Self-contained payload builder for release packaging and explicit guest
 * payloads. Managed daemon artifacts call the two owner-local functions
 * above, then reference the immutable support payload instead.
 */
export async function buildCliBinaryArtifactPayload({
  repoRoot,
  payloadDir,
  target = resolveCurrentBinaryTarget({ availableTargets: CLI_BINARY_TARGETS }),
  externals = [],
  runCommand = execOrThrow,
  commandProbe = commandExists,
  compileBinary = compileNodeSingleExecutable,
  bundleDevelopmentTools = false,
  cliProxyApiManagedRuntimeExecutablePath,
  processCustodyRuntimeExecutablePath,
  includeIrohNativeReleaseEvidence = false,
  dependencyRootDir = repoRoot,
  recordCodeInputs = false,
  controllerBuildOrigin,
}: {
  repoRoot: string;
  payloadDir: string;
  target?: BinaryTarget;
  externals?: string[];
  runCommand?: RunCommand;
  commandProbe?: (cmd: string) => boolean;
  compileBinary?: typeof compileNodeSingleExecutable;
  bundleDevelopmentTools?: boolean;
  cliProxyApiManagedRuntimeExecutablePath?: string;
  processCustodyRuntimeExecutablePath?: string;
  includeIrohNativeReleaseEvidence?: boolean;
  /** Installed packages resolve under this root (default: repoRoot). */
  dependencyRootDir?: string;
  recordCodeInputs?: boolean;
  controllerBuildOrigin?: 'official';
}): Promise<{ executableName: string; entrypoint: string; identity: string; codeInputFiles?: string[] }> {
  assertCliNativeRuntimeTargetMatchesHost(target, commandProbe);
  await rm(payloadDir, { recursive: true, force: true });
  await mkdir(payloadDir, { recursive: true });
  const { code, codeInputFiles } = await stageCliBinaryArtifactCodePayload({ repoRoot, payloadDir, target, externals, runCommand, recordCodeInputs, controllerBuildOrigin });
  await compileBinary({ repoRoot, target, outfile: join(payloadDir, code.executableName), runCommand });
  const support = await buildCliBinaryArtifactSupportPayload({
    repoRoot,
    payloadDir,
    target,
    runCommand,
    commandProbe,
    bundleDevelopmentTools,
    cliProxyApiManagedRuntimeExecutablePath,
    processCustodyRuntimeExecutablePath,
    // The release payload keeps everything the code payload already wrote
    // beside the executable. New immutable daemon support artifacts stage
    // into an empty payload instead.
    preserveCompilePayloadAssets: true,
    includeIrohNativeReleaseEvidence,
    dependencyRootDir,
  });
  writeCliBinaryArtifactRuntimeAssetBuildManifest({
    payloadDir,
    relativePath: support.runtimeAssetRelativePath,
    workspaceRuntimeIdentity: code.workspaceRuntimeIdentity,
  });
  if (target.os === 'windows' && target.arch === 'x64') {
    writeCliBinaryArtifactRuntimeAssetBuildManifest({ payloadDir, relativePath: WINDOWS_SERVICE_LAUNCHER_FILE_NAME });
  }
  // Hash the complete finalized output after runtime-asset manifests are written.
  // This does not promise deterministic compiler output from identical source.
  const identityHash = createHash('sha256');
  hashSupportInputTree({ hash: identityHash, repoRoot: payloadDir,
    sourcePath: payloadDir, label: 'payload' });
  return {
    executableName: code.executableName,
    entrypoint: code.entrypoint,
    identity: identityHash.digest('hex'),
    ...(codeInputFiles ? { codeInputFiles } : {}),
  };
}
