import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync, type Dirent } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { builtinModules, createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import type ts from 'typescript';
import { workspaceSourceCompilerPaths } from '@happier-dev/cli-common/sourceRuntimeEntries';

import {
  resolveAuthoritativePackagedRuntimeProjectRoot,
  type AuthoritativePackagedRuntimeProjectRoot,
} from '@/packagedRuntime/resolvePackagedRuntimeEntrypoint';
import { defaultCanImportFirstPartyPluginSource } from '@/packagedRuntime/firstPartySourceRuntime';
import type { PluginSourceDependencyResolution } from '@/plugins/runtime/loadPluginModule';
import {
  findRepoRoot,
  resolveInternalWorkspacePackageNameClosure,
  resolveWorkspaceBundlesFromPackageJson,
  resolveWorkspaceSourceDir,
} from '@happier-dev/cli-common/workspaces';
import { canonicalAbsolutePathsEqual, isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';

import { resolveSameInstallNodeModulesRoot } from './packageInstallationRoot';

/**
 * The one resolver for the running host's public Plugin SDK package. It owns
 * the shipped binary-safe closure proof (the CLI must already declare and
 * physically bundle the SDK) and projects exact public specifier aliases for
 * the narrow dependency-free single-file development loader. Package-root
 * development shares the bundled-package resolver for prepublication
 * dependency preparation. Canonical first-party workspace roots additionally
 * consume the source runtime's export aliases; external roots keep package resolution.
 */
export const PLUGIN_SDK_PACKAGE_NAME = '@happier-dev/plugin-sdk';

const PROTOCOL_PACKAGE_NAME = '@happier-dev/protocol';
const requireFromHost = createRequire(import.meta.url);

const DIRECT_SOURCE_EXTENSIONS = ['.ts', '.mts', '.mjs'] as const;
const SHADOW_CANDIDATE_EXTENSIONS = [
  '.ts', '.mts', '.mjs', '.js', '.cjs', '.cts', '.tsx', '.jsx', '.json', '.node',
] as const;

function resolvePackageNameFromSpecifier(specifier: string): string {
  if (specifier.startsWith('@')) {
    const firstSlash = specifier.indexOf('/');
    if (firstSlash < 0) return specifier;
    const secondSlash = specifier.indexOf('/', firstSlash + 1);
    return secondSlash < 0 ? specifier : specifier.slice(0, secondSlash);
  }
  const slash = specifier.indexOf('/');
  return slash < 0 ? specifier : specifier.slice(0, slash);
}

function resolvePluginAuthorSourceWorkspaceInfo(projectRoot: string): Readonly<{
  repoRoot: string;
  physicalRoot: string;
  packageName: string;
  manifest: Record<string, unknown>;
}> | null {
  try {
    const physicalRoot = realpathSync(projectRoot);
    const manifest = readPackageJsonRecord(join(physicalRoot, 'package.json'), 'The plugin workspace');
    if (typeof manifest.name !== 'string' || !manifest.name.startsWith('@happier-dev/plugins-')) return null;
    const repoRoot = realpathSync(findRepoRoot(physicalRoot));
    const workspaceRoot = realpathSync(resolveWorkspaceSourceDir({ repoRoot, packageName: manifest.name }));
    return isCanonicalAbsolutePathInsideRoot(repoRoot, physicalRoot)
      && canonicalAbsolutePathsEqual(physicalRoot, workspaceRoot)
      ? { repoRoot, physicalRoot, packageName: manifest.name, manifest }
      : null;
  } catch {
    return null;
  }
}

/** Source dependency/tool resolution is available only at the package's canonical workspace root. */
export function resolvePluginAuthorSourceWorkspace(projectRoot: string): string | null {
  return resolvePluginAuthorSourceWorkspaceInfo(projectRoot)?.repoRoot ?? null;
}

/** Feed the source host's existing export projection to the single module evaluator. */
export async function resolvePluginAuthorWorkspaceLoadOptions(
  projectRoot: string,
  aliases: Readonly<Record<string, string>> = {},
): Promise<PluginSourceDependencyResolution & Readonly<{ aliases: Readonly<Record<string, string>> }>> {
  const workspaceInfo = resolvePluginAuthorSourceWorkspaceInfo(projectRoot);
  if (!workspaceInfo) return { aliases };
  const { repoRoot, packageName, manifest: pluginManifest } = workspaceInfo;
  // Candidates execute the runtime dependency closure, not repository tooling
  // or unrelated plugins. Keep public subpaths for lazy runtime imports, but
  // never project every workspace export into each candidate.
  const closure = resolveInternalWorkspacePackageNameClosure({ repoRoot, packageNames: [packageName] });
  const packages = new Map(closure.map(name => {
    const root = resolveWorkspaceSourceDir({ repoRoot, packageName: name });
    const manifest = name === packageName
      ? pluginManifest
      : readPackageJsonRecord(join(root, 'package.json'), 'The runtime workspace');
    return [name, { root, manifest }] as const;
  }));
  const paths = workspaceSourceCompilerPaths(packages);
  const sourceRootByPackage = new Map<string, string>();
  for (const [name, { root }] of packages) {
    sourceRootByPackage.set(name, join(root, 'src'));
  }

  // Read each unique parent directory at most once instead of issuing up to
  // 11 existsSync/statSync syscalls per exported specifier.
  const dirEntriesCache = new Map<string, ReadonlyMap<string, Dirent> | null>();
  const getDirEntries = (dirPath: string): ReadonlyMap<string, Dirent> | null => {
    const cached = dirEntriesCache.get(dirPath);
    if (cached !== undefined) return cached;
    try {
      const entries = new Map<string, Dirent>();
      for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
        entries.set(entry.name, entry);
      }
      dirEntriesCache.set(dirPath, entries);
      return entries;
    } catch {
      dirEntriesCache.set(dirPath, null);
      return null;
    }
  };
  const isExistingRegularFile = (filePath: string): boolean => {
    const entry = getDirEntries(dirname(filePath))?.get(basename(filePath));
    if (!entry) return false;
    if (entry.isFile()) return true;
    if (entry.isSymbolicLink()) return existsSync(filePath) && statSync(filePath).isFile();
    return false;
  };
  const candidateExists = (filePath: string): boolean => {
    const entry = getDirEntries(dirname(filePath))?.get(basename(filePath));
    if (!entry) return false;
    if (entry.isSymbolicLink()) return existsSync(filePath);
    return true;
  };

  const exact: Record<string, string> = { ...aliases };
  const prefixes: Record<string, string> = {};
  const pathEntries = Object.entries(paths);
  for (const [specifier, targets] of pathEntries) {
    const name = resolvePackageNameFromSpecifier(specifier);
    const sourceRoot = sourceRootByPackage.get(name);
    if (!sourceRoot) continue;
    const target = targets[0];
    const suffix = specifier.slice(name.length + 1);
    const stem = join(sourceRoot, suffix);
    const indexTarget = join(stem, 'index.ts');
    let matchesDirectTarget = false;
    for (const extension of DIRECT_SOURCE_EXTENSIONS) {
      if (stem + extension === target) {
        matchesDirectTarget = true;
        break;
      }
    }
    // Retain explicit file targets when extensionless resolution could pick
    // a sibling file; in particular foo.ts must not shadow foo/index.ts.
    let shadowed = isExistingRegularFile(stem);
    if (!shadowed) {
      for (const extension of SHADOW_CANDIDATE_EXTENSIONS) {
        const candidate = stem + extension;
        if (candidate !== target && candidateExists(candidate)) {
          shadowed = true;
          break;
        }
      }
    }
    if (suffix && !specifier.includes('*') && !shadowed && (matchesDirectTarget || target === indexTarget)) {
      prefixes[`${name}/`] = sourceRoot;
    } else {
      exact[specifier] = target;
    }
  }
  // Pathe also matches children of an exact alias. Keep their declarations
  // ahead of irregular parent exports such as hooks -> catalog.ts.
  const parentSet = new Set<string>();
  for (const specifier of Object.keys(exact)) {
    if (specifier.split('/').length > 2) parentSet.add(specifier);
  }
  if (parentSet.size > 0) {
    for (const [specifier, targets] of pathEntries) {
      let slashIndex = specifier.indexOf('/');
      while (slashIndex >= 0) {
        if (parentSet.has(specifier.slice(0, slashIndex))) {
          exact[specifier] = targets[0];
          break;
        }
        slashIndex = specifier.indexOf('/', slashIndex + 1);
      }
    }
  }
  const resolvedAliases = { ...exact, ...prefixes };
  if (!Object.values(resolvedAliases).every(target => isAbsolute(target))) {
    throw new Error('Source workspace aliases must resolve to absolute terminal paths');
  }
  const normalized = Object.fromEntries(Object.entries(resolvedAliases).sort(
    ([left], [right]) => right.split('/').length - left.split('/').length,
  ));
  // Pinned Jiti uses Pathe's shared marker to skip quadratic normalization in
  // every child loader. Absolute targets have no alias chains to rewrite.
  // Enumerable symbol metadata survives the evaluator's existing map copies.
  Object.defineProperty(normalized, Symbol.for('pathe:normalizedAlias'), { value: true, enumerable: true });
  const protocolSource = paths[PROTOCOL_PACKAGE_NAME]?.[0];
  if (!protocolSource || !defaultCanImportFirstPartyPluginSource() || !process.features?.require_module) {
    return { aliases: Object.freeze(normalized) };
  }

  const hostProtocolEntry = requireFromHost.resolve(PROTOCOL_PACKAGE_NAME);
  if (!canonicalAbsolutePathsEqual(hostProtocolEntry, protocolSource)) {
    return { aliases: Object.freeze(normalized) };
  }

  // Protocol belongs to the executing workspace's loader. Route exact public
  // requests through that loader before Jiti can recompile the dependency
  // graph. Jiti still owns the mutable candidate and its local children.
  const virtualModules = new Proxy<Record<string, unknown>>({}, {
    has(_target, specifier) {
      return typeof specifier === 'string'
        && (specifier === PROTOCOL_PACKAGE_NAME || specifier.startsWith(`${PROTOCOL_PACKAGE_NAME}/`));
    },
    get(_target, specifier) {
      return requireFromHost(String(specifier));
    },
  });
  return { aliases: Object.freeze(normalized), virtualModules };
}

export function resolvePluginAuthorWorkspaceUiBuilder(projectRoot: string): string | null {
  const repoRoot = resolvePluginAuthorSourceWorkspace(projectRoot);
  if (!repoRoot) return null;
  const sdkRoot = realpathSync(resolveWorkspaceSourceDir({ repoRoot, packageName: PLUGIN_SDK_PACKAGE_NAME }));
  if (!isCanonicalAbsolutePathInsideRoot(repoRoot, sdkRoot)
    || readPackageJsonRecord(join(sdkRoot, 'package.json'), 'The source Plugin SDK').name !== PLUGIN_SDK_PACKAGE_NAME) {
    throw new Error('Resolved source Plugin SDK must belong to its canonical workspace');
  }
  const builderPath = realpathSync(join(sdkRoot, 'src/ui/build/bin.ts'));
  if (!isCanonicalAbsolutePathInsideRoot(sdkRoot, builderPath) || !statSync(builderPath).isFile()) {
    throw new Error('Resolved Plugin UI source builder must be a contained regular file');
  }
  return builderPath;
}

/** The managed child uses the same source export authority as the source host. */
export function resolvePluginUiBuildArguments(params: Readonly<{
  projectRoot: string;
  builderPath: string;
  manifestPath?: string | null;
}>): readonly string[] {
  const repoRoot = resolvePluginAuthorSourceWorkspace(params.projectRoot);
  if (!repoRoot) return [
    params.builderPath, '--project-root', params.projectRoot,
    ...(params.manifestPath ? ['--manifest-path', params.manifestPath] : []),
  ];
  const sourceRuntimeRoot = resolveWorkspaceSourceDir({ repoRoot, packageName: '@happier-dev/cli-common' });
  const compilerUrl = pathToFileURL(join(dirname(params.builderPath), 'buildUniversalUiArtifacts.ts')).href;
  const resolverUrl = pathToFileURL(join(sourceRuntimeRoot, 'sourceRuntimeEntries.mjs')).href;
  return [
    '--conditions=happier-source',
    '--import', pathToFileURL(join(sourceRuntimeRoot, 'registerSourceRuntime.mjs')).href,
    '--input-type=module', '--eval', [
      `import { buildUniversalPluginUiArtifacts } from ${JSON.stringify(compilerUrl)};`,
      `import { packageNameOfSpecifier, readWorkspacePackages, resolveWorkspaceSource, SOURCE_CONDITION } from ${JSON.stringify(resolverUrl)};`,
      `const packages = await readWorkspacePackages(${JSON.stringify(repoRoot)});`,
      'await buildUniversalPluginUiArtifacts(process.argv[1], process.argv[2], {',
      '  exportConditions: [SOURCE_CONDITION],',
      '  resolveSourceImport: specifier => packages.has(packageNameOfSpecifier(specifier))',
      '    ? resolveWorkspaceSource(packages, specifier) : undefined,',
      '});',
    ].join('\n'),
    params.projectRoot,
    ...(params.manifestPath ? [params.manifestPath] : []),
  ];
}

export type RuntimePackageJson = Readonly<{
  name?: unknown;
  dependencies?: unknown;
  optionalDependencies?: unknown;
  bundleDependencies?: unknown;
  bundledDependencies?: unknown;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function readPackageJsonRecord(packageJsonPath: string, description: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
  if (!isRecord(parsed)) {
    throw new Error(`${description} must be a JSON object`);
  }
  return parsed;
}

export function isSourceWorkspaceAuthoringAuthority(authority: AuthoritativePackagedRuntimeProjectRoot): boolean {
  return (authority.provenance === 'source-module' || authority.provenance === 'source-snapshot')
    && resolveSourceBundleAuthorNodeModulesRoot(authority.root) === null;
}

function resolveSourceBundleAuthorNodeModulesRoot(runtimeRoot: string): string | null {
  const recordPath = resolve(runtimeRoot, '../..', 'source-bundle.json');
  let record: Record<string, unknown>;
  try {
    record = readPackageJsonRecord(recordPath, 'The source CLI bundle record');
  } catch (error) {
    if (error && typeof error === 'object' && Reflect.get(error, 'code') === 'ENOENT') return null;
    throw error;
  }
  // Validate the producer record before choosing the author preparation mode.
  if (typeof record.runtimeDir !== 'string' || typeof record.cliDir !== 'string'
    || realpathSync(record.runtimeDir) !== realpathSync(runtimeRoot)
    || realpathSync(record.cliDir) !== realpathSync(runtimeRoot)) {
    throw new Error('The source CLI bundle record does not own its runtime root');
  }
  // Revision trees retain a workspace install; explicit pack prepares its
  // author packages through the existing source-workspace preparation path.
  if (isRecord(record.sourceTree)) return null;
  return join(runtimeRoot, 'authoring', 'node_modules');
}

export function readRuntimePackageJson(runtimeRoot: string): RuntimePackageJson {
  const packageJsonPath = realpathSync(join(runtimeRoot, 'package.json'));
  if (!isCanonicalAbsolutePathInsideRoot(runtimeRoot, packageJsonPath)) {
    throw new Error('The running Happier CLI package manifest escapes its runtime root');
  }
  return readPackageJsonRecord(packageJsonPath, 'The running Happier CLI package manifest') as RuntimePackageJson;
}

export function assertPluginAuthorPrepublicationRuntimeDeclarations(
  runtimeRoot: string,
  packageNames: readonly string[] = [PLUGIN_SDK_PACKAGE_NAME],
): void {
  const packageJson = readRuntimePackageJson(runtimeRoot);
  const dependencies = packageJson.dependencies;
  const declaredDependencies = dependencies
    && typeof dependencies === 'object'
    && !Array.isArray(dependencies)
    ? (dependencies as Record<string, unknown>)
    : {};
  const bundledDependencies = new Set(
    Array.isArray(packageJson.bundledDependencies)
      ? packageJson.bundledDependencies.filter((value): value is string => typeof value === 'string')
      : [],
  );
  if (packageJson.name !== '@happier-dev/cli') {
    throw new Error('The running Happier CLI package manifest is invalid');
  }
  for (const packageName of packageNames) {
    const declaredVersion = declaredDependencies[packageName];
    if (
      (typeof declaredVersion !== 'string' || declaredVersion.trim().length === 0)
      && !bundledDependencies.has(packageName)
    ) {
      throw new Error(`The running Happier CLI does not declare its '${packageName}' runtime dependency`);
    }
  }
}

export function resolvePhysicalBundledWorkspacePackageRoot(params: Readonly<{
  candidatePath: string;
  allowedRootPath: string;
  packageName: string;
}>): string | null {
  try {
    const candidateStats = lstatSync(params.candidatePath);
    if (!candidateStats.isDirectory() || candidateStats.isSymbolicLink()) return null;
    const physicalPackageRoot = realpathSync(params.candidatePath);
    const physicalAllowedRoot = realpathSync(params.allowedRootPath);
    if (!isCanonicalAbsolutePathInsideRoot(physicalAllowedRoot, physicalPackageRoot)) return null;
    const packageJsonPath = realpathSync(join(physicalPackageRoot, 'package.json'));
    if (!isCanonicalAbsolutePathInsideRoot(physicalPackageRoot, packageJsonPath) || !statSync(packageJsonPath).isFile()) {
      return null;
    }
    const packageJson = readPackageJsonRecord(
      packageJsonPath,
      `Bundled workspace package '${params.packageName}' manifest`,
    );
    return packageJson.name === params.packageName ? physicalPackageRoot : null;
  } catch {
    return null;
  }
}

export function resolvePackagedCliBundledWorkspacePackageRoot(
  runtimeRoot: string,
  packageName: string,
): string {
  const sourceAuthorRoot = resolveSourceBundleAuthorNodeModulesRoot(runtimeRoot);
  if (sourceAuthorRoot) {
    const packageRoot = resolvePhysicalBundledWorkspacePackageRoot({
      candidatePath: join(sourceAuthorRoot, ...packageName.split('/')),
      allowedRootPath: runtimeRoot,
      packageName,
    });
    if (packageRoot) return packageRoot;
    throw new Error(`The source CLI has no physical bundled '${packageName}' author dependency`);
  }
  const candidateRoots: Array<Readonly<{ candidatePath: string; allowedRootPath: string }>> = [{
    candidatePath: join(runtimeRoot, 'node_modules', ...packageName.split('/')),
    // Managed code artifacts link this entire tree to their shared support
    // payload. Packages must remain physical children of that owned tree,
    // not necessarily of the separate code artifact.
    allowedRootPath: join(runtimeRoot, 'node_modules'),
  }];
  const sameInstallNodeModulesRoot = resolveSameInstallNodeModulesRoot(runtimeRoot);
  if (sameInstallNodeModulesRoot) {
    candidateRoots.push({
      candidatePath: join(sameInstallNodeModulesRoot, ...packageName.split('/')),
      allowedRootPath: sameInstallNodeModulesRoot,
    });
  }
  for (const candidate of candidateRoots) {
    const packageRoot = resolvePhysicalBundledWorkspacePackageRoot({ ...candidate, packageName });
    if (packageRoot) return packageRoot;
  }
  throw new Error(`The running Happier CLI has no physical bundled '${packageName}' dependency`);
}

/**
 * Resolves the package root of the public Plugin SDK owned by the *running*
 * host, whether the CLI executes from a source checkout or a packaged binary.
 * The shipped-closure declaration owner must already accept the runtime, so a
 * binary whose bundled closure lost the SDK fails closed instead of falling
 * back to some other resolution.
 */
export function resolveHostPluginSdkPackageRoot(
  options: Readonly<{ runtimeModuleUrl?: string }> = {},
): string {
  const runtimeAuthority = resolveAuthoritativePackagedRuntimeProjectRoot(
    options.runtimeModuleUrl === undefined ? {} : { moduleUrl: options.runtimeModuleUrl },
  );
  if (!runtimeAuthority) {
    throw new Error('The running Happier CLI runtime root is unavailable for Plugin SDK resolution');
  }
  const runtimeRoot = realpathSync(runtimeAuthority.root);
  assertPluginAuthorPrepublicationRuntimeDeclarations(runtimeRoot, [PLUGIN_SDK_PACKAGE_NAME]);
  if (isSourceWorkspaceAuthoringAuthority(runtimeAuthority)) {
    const repoRoot = findRepoRoot(runtimeRoot);
    const workspaceBundle = resolveWorkspaceBundlesFromPackageJson({
      repoRoot,
      hostPackageDir: runtimeRoot,
    }).find((bundle) => bundle.packageName === PLUGIN_SDK_PACKAGE_NAME);
    const packageRoot = workspaceBundle
      ? resolvePhysicalBundledWorkspacePackageRoot({
        candidatePath: workspaceBundle.srcDir,
        allowedRootPath: repoRoot,
        packageName: PLUGIN_SDK_PACKAGE_NAME,
      })
      : null;
    if (!packageRoot) {
      throw new Error(`The running Happier CLI source workspace does not bundle '${PLUGIN_SDK_PACKAGE_NAME}'`);
    }
    return packageRoot;
  }
  return resolvePackagedCliBundledWorkspacePackageRoot(runtimeRoot, PLUGIN_SDK_PACKAGE_NAME);
}

const PRIVATE_PLUGIN_SDK_SUBPATH_PREFIXES = Object.freeze([
  `${PLUGIN_SDK_PACKAGE_NAME}/host`,
  `${PLUGIN_SDK_PACKAGE_NAME}/first-party`,
  `${PLUGIN_SDK_PACKAGE_NAME}/testing`,
]);

function isNodeBuiltinSpecifier(specifier: string): boolean {
  return specifier.startsWith('node:')
    || builtinModules.includes(specifier)
    || builtinModules.includes(specifier.replace(/^node:/, ''));
}

function isPrivatePluginSdkSpecifier(specifier: string): boolean {
  return PRIVATE_PLUGIN_SDK_SUBPATH_PREFIXES.some((prefix) => (
    specifier === prefix || specifier.startsWith(`${prefix}/`)
  ));
}

function isPluginSdkSpecifier(specifier: string): boolean {
  return specifier === PLUGIN_SDK_PACKAGE_NAME || specifier.startsWith(`${PLUGIN_SDK_PACKAGE_NAME}/`);
}

/**
 * Establishes the intentionally narrow host resolution exception for literal
 * single-file development. Every import in the file is classified statically:
 * public plugin SDK specifiers are remembered for host aliasing, host-private
 * SDK subpaths and foreign packages are rejected with package-root guidance,
 * and relative or standard-library specifiers are left to normal resolution.
 * Package roots never call this boundary and keep resolving their declared
 * dependency closure through package semantics.
 */
export async function preparePluginSingleFileDevelopmentLoad(
  entryPath: string,
  options: Readonly<{ runtimeModuleUrl?: string }> = {},
): Promise<Readonly<Record<string, string>>> {
  const sourceText = await readFile(resolve(entryPath), 'utf8');
  const { default: ts } = await import('typescript');
  const source = ts.createSourceFile(
    resolve(entryPath),
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const sdkSpecifiers = new Set<string>();
  const inspectSpecifier = (node: ts.Expression | undefined): void => {
    if (!node) return;
    if (!ts.isStringLiteralLike(node)) {
      throw new Error('Dependency-free single-file development requires literal string import specifiers');
    }
    const specifier = node.text;
    if (
      specifier.startsWith('.')
      || specifier.startsWith('/')
      || isNodeBuiltinSpecifier(specifier)
    ) {
      return;
    }
    if (!isPluginSdkSpecifier(specifier)) {
      throw new Error(
        `Dependency-free single-file development may import only the public plugin SDK; rejected '${specifier}'.`
          + " Create a package root and declare its dependencies to use other packages.",
      );
    }
    if (isPrivatePluginSdkSpecifier(specifier)) {
      throw new Error(`Dependency-free single-file development cannot import host-private plugin SDK module '${specifier}'`);
    }
    sdkSpecifiers.add(specifier);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      inspectSpecifier(node.moduleSpecifier);
    } else if (ts.isImportEqualsDeclaration(node)) {
      if (!ts.isExternalModuleReference(node.moduleReference)) {
        throw new Error('Dependency-free single-file development cannot use internal import aliases');
      }
      inspectSpecifier(node.moduleReference.expression);
    } else if (
      ts.isCallExpression(node)
      && (node.expression.kind === ts.SyntaxKind.ImportKeyword
        || ts.isIdentifier(node.expression) && node.expression.text === 'require')
    ) {
      inspectSpecifier(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (sdkSpecifiers.size === 0) {
    return Object.freeze({});
  }

  // A resolvable local copy always wins: normal package resolution owns the
  // import graph and the host must not shadow a declared or locally prepared
  // dependency.
  try {
    createRequire(entryPath).resolve(PLUGIN_SDK_PACKAGE_NAME);
    return Object.freeze({});
  } catch {
    // No local copy resolves; the host's public SDK build may serve the file.
  }

  const sdkPackageRoot = resolveHostPluginSdkPackageRoot(options);
  const sdkRequire = createRequire(join(sdkPackageRoot, 'package.json'));
  const aliases: Record<string, string> = {};
  for (const specifier of sdkSpecifiers) {
    try {
      aliases[specifier] = sdkRequire.resolve(specifier);
    } catch (error) {
      throw new Error(
        `The running Happier CLI public plugin SDK build could not resolve '${specifier}'`
          + ` from '${PLUGIN_SDK_PACKAGE_NAME}': ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }
  return Object.freeze(aliases);
}
