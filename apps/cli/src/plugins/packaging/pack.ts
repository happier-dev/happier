import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { access, copyFile, cp, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createHappierTempDir, removeHappierTempDirAsync } from '@happier-dev/cli-common/tempDirs';

import { createMarketplaceNpmDiscoveryProjectionV1, deriveMarketplaceNpmDiscoveryKeywordsV1 } from '@happier-dev/protocol/marketplace/marketplaceIndexV1';
import { createPluginCompatibilityProjectionV1 } from '@happier-dev/protocol/plugins/availability/compatibilityProjectionV1';
import { derivePluginDaemonContributionRegistrationRights } from '@happier-dev/protocol/plugins/contributions/catalog';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import type { PluginUiArtifactsManifestV2 } from '@happier-dev/protocol/plugins/ui';

import {
  type ResolvedLocalPathPluginSourceSuccess,
} from '@/plugins/discovery/sources/localPath';
import { serializeCanonicalPluginManifest } from '@/plugins/manifest/serialize';
import type { CanonicalPluginManifest } from '@/plugins/manifest/types';
import type { PluginCompatibilityDiagnostic } from '@/plugins/validation/diagnostics/types';
import {
  expandHomeDirPath,
  isCanonicalAbsolutePathInsideRoot,
} from '@/utils/path/expandHomeDirPath';

import { normalizeNpmPackageName } from '../distribution/npm/normalize';
import { readBundledDaemonDependenciesFromRoot } from '../distribution/npm/bundledDaemonDependencies';
import { readDeferredOptionalDependencies } from '../distribution/npm/deferredOptionalDependencies';
import { readPortableNpmPackageFiles } from '../distribution/npm/packageFiles';
import {
  createPortablePathRegistry,
  readPortableArchiveEntryPath,
} from '../distribution/archive/path';
import {
  rejectPortableArchiveCause,
  validateStagedNpmCompatiblePluginTree,
} from '../distribution/archive/stage';
import {
  DEFAULT_PORTABLE_ARCHIVE_LIMITS,
  PortableArchiveError,
  type PortableArchiveFile,
  type PortableArchiveLimits,
} from '../distribution/archive/types';
import { readGeneratedPluginUiArtifactsManifest } from '../install/ui/generatedArtifacts';
import { archiveSha256IntegrityFromDigest } from '../distribution/archive/integrity';
import type { GeneratedPluginActionContractBarrel } from '../authoring/actionContracts';
import { PLUGIN_SDK_PACKAGE_NAME } from '../authoring/hostSdkResolution';
import {
  cleanupPluginDaemonOutputManifest,
  isPluginDaemonOutputManifestPath,
} from '../authoring/daemonOutputManifest';
import { PluginAuthorSourceError } from '../authoring/sourceEntrypoint';
import { resolvePluginAuthoringSource } from '../authoring/sourceModule';
import type { ValidatedAgentSessionRunnerFactoryFactV1 } from '../runtime/activationSources';

export type PackPluginPublicationMetadata = Readonly<{
  packageName?: string;
  title?: string;
  description?: string;
  version?: string;
  keywords?: readonly string[];
  readme?: string;
  changelog?: string;
  icon?: NonNullable<CanonicalPluginManifest['brand']>;
  iconSource?: Readonly<{ dataBase64: string; contentType: 'image/png' }>;
}>;

export type PackPluginPublicationChecks = Readonly<{
  /** Effective manifest and packed candidate passed the existing admission path. */
  validation: Readonly<{ status: 'passed' }>;
  /** Code-defined runtime bundling completed; descriptor packages have no build. */
  build: Readonly<{ status: 'passed' | 'not_configured' }>;
  tests: Readonly<{ status: 'passed' | 'not_configured' }>;
  sdkVersion: string | null;
}>;

export type PackLocalPluginResult =
  | Readonly<{
      ok: true;
      pluginId: string;
      title: string;
      version: string;
      packageRootPath: string;
      /**
       * The author-declared manifest source. For a code-defined plugin this is
       * the author entry module, not manifest JSON, so consumers read
       * `manifest` rather than re-parsing this path.
       */
      manifestPath: string;
      manifest: CanonicalPluginManifest;
      archivePath: string;
      archiveDigest: string;
      archiveIntegrity: string;
      digestPath: string;
      archiveSizeBytes: number;
      publicationChecks?: PackPluginPublicationChecks;
    }>
  | Readonly<{
      ok: false;
      diagnostics: readonly PluginCompatibilityDiagnostic[];
    }>;

/** Packing fails for many reasons; only a manifest the source evaluation refused is an invalid manifest. */
function createDiagnostic(
  message: string,
  code: 'plugin_package_build_failed' | 'plugin_manifest_invalid' = 'plugin_package_build_failed',
): PluginCompatibilityDiagnostic {
  return { code, message };
}

async function canonicalPluginSdkSpecifier(): Promise<string> {
  const { PUBLIC_TOOLCHAIN_SCAFFOLD_BINDINGS_V1 } = await import('@happier-dev/plugin-sdk/ui/build');
  const specifier = PUBLIC_TOOLCHAIN_SCAFFOLD_BINDINGS_V1.dependencies[PLUGIN_SDK_PACKAGE_NAME];
  if (typeof specifier !== 'string' || specifier.trim().length === 0) {
    throw new Error('The public toolchain compatibility packet does not declare a Plugin SDK dependency');
  }
  return specifier;
}

type PluginSdkDependencyDeclaration = Readonly<{
  status: 'absent' | 'declared';
  specifier: string | null;
}>;

async function readPluginSdkRuntimeDependencyDeclaration(
  packageRootPath: string,
): Promise<PluginSdkDependencyDeclaration | null> {
  let packageJson: unknown;
  try {
    packageJson = JSON.parse(await readFile(join(packageRootPath, 'package.json'), 'utf8'));
  } catch {
    // No readable package manifest: a literal standalone file has no package
    // dependency owner and is rejected later by the pack package contract.
    return null;
  }
  if (!isRecord(packageJson)) return null;
  if (!isRecord(packageJson.dependencies)) return { status: 'absent', specifier: null };
  const specifier = packageJson.dependencies[PLUGIN_SDK_PACKAGE_NAME];
  if (typeof specifier !== 'string') return { status: 'absent', specifier: null };
  return { status: 'declared', specifier };
}

function isForbiddenDistributableSdkSpecifier(specifier: string): boolean {
  return /^(?:file|link|workspace):/i.test(specifier)
    || specifier.startsWith('.')
    || specifier.startsWith('/')
    || specifier.startsWith('~')
    || /^[a-zA-Z]:[\\/]/u.test(specifier);
}

/**
 * Typed, actionable pack rejection for the public SDK dependency contract.
 * A packed package is a distributable artifact: it must declare the public
 * Plugin SDK in its canonical runtime dependency field with the exact
 * supported specifier from the toolchain compatibility packet, so consumers
 * resolve it through normal package semantics. Host SDK resolution is never
 * used to make pack pass.
 */
async function createPluginSdkDependencyDiagnostic(
  declaration: PluginSdkDependencyDeclaration,
  failure?: Readonly<{ cause: string }>,
): Promise<PluginCompatibilityDiagnostic> {
  const canonicalSpecifier = await canonicalPluginSdkSpecifier();
  if (declaration.status === 'absent' || declaration.specifier === null) {
    return {
      code: 'plugin_pack_sdk_dependency_invalid',
      message: `Plugin pack requires '${PLUGIN_SDK_PACKAGE_NAME}': '${canonicalSpecifier}' in package.json dependencies`
        + ' so the packed plugin resolves the public SDK through normal package semantics',
    };
  }
  if (isForbiddenDistributableSdkSpecifier(declaration.specifier)) {
    return {
      code: 'plugin_pack_sdk_dependency_invalid',
      message: `Plugin pack rejects the '${PLUGIN_SDK_PACKAGE_NAME}' dependency specifier '${declaration.specifier}'`
        + ' because local, workspace, and link forms cannot ship in a distributable plugin package;'
        + ` declare '${canonicalSpecifier}' in package.json dependencies`,
    };
  }
  if (declaration.specifier !== canonicalSpecifier) {
    return {
      code: 'plugin_pack_sdk_dependency_invalid',
      message: `Plugin pack requires the '${PLUGIN_SDK_PACKAGE_NAME}' dependency to use the supported specifier '${canonicalSpecifier}'`
        + ` but package.json declares '${declaration.specifier}'; update package.json dependencies`,
    };
  }
  return {
    code: 'plugin_pack_sdk_dependency_invalid',
    message: `Plugin pack declares '${PLUGIN_SDK_PACKAGE_NAME}': '${declaration.specifier}' but it could not be resolved from the isolated pack environment`
      + `${failure ? `: ${failure.cause}` : ''};`
      + ' prepare the declared dependency closure and pack again',
  };
}

async function validatePackPluginSdkDependency(
  operationRootPath: string,
): Promise<PluginCompatibilityDiagnostic | null> {
  const declaration = await readPluginSdkRuntimeDependencyDeclaration(operationRootPath);
  if (declaration === null) return null;
  if (
    declaration.status === 'absent'
    || declaration.specifier === null
    || isForbiddenDistributableSdkSpecifier(declaration.specifier)
    || declaration.specifier !== await canonicalPluginSdkSpecifier()
  ) {
    return await createPluginSdkDependencyDiagnostic(declaration);
  }
  return null;
}

async function createPluginSdkEvaluationFailureDiagnostic(
  packageRootPath: string,
  error: unknown,
): Promise<PluginCompatibilityDiagnostic | null> {
  const message = error instanceof Error ? error.message : String(error);
  // Only an actual unresolved import of the bare SDK specifier upgrades to the
  // SDK contract diagnostic; other resolution failures keep their own message.
  if (!/@happier-dev\/plugin-sdk(?![\w./-])/.test(message)) return null;
  const declaration = await readPluginSdkRuntimeDependencyDeclaration(packageRootPath);
  if (declaration === null) return null;
  return await createPluginSdkDependencyDiagnostic(declaration, { cause: message });
}

function sanitizeArchiveSegment(value: string): string {
  const sanitized = value.trim().replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return sanitized || 'plugin';
}

function defaultArchiveFileName(pluginId: string, version: string): string {
  return `${sanitizeArchiveSegment(pluginId)}-${sanitizeArchiveSegment(version)}.happier-plugin.tgz`;
}

const PACK_OPERATION_EXCLUDED_SOURCE_ENTRIES = new Set(['.git', 'node_modules']);

function isPackOperationExcludedSourceEntry(entryName: string): boolean {
  return PACK_OPERATION_EXCLUDED_SOURCE_ENTRIES.has(entryName)
    || entryName.startsWith('.happier-plugin-pack-');
}

async function copyPackOperationSourceTree(params: Readonly<{
  sourceRootPath: string;
  destinationRootPath: string;
}>): Promise<void> {
  async function copyDirectory(sourceDir: string, destinationDir: string): Promise<void> {
    const entries = await readdir(sourceDir, { withFileTypes: true });
    entries.sort((left, right) => compareCodeUnits(left.name, right.name));
    const subdirs: Array<readonly [string, string]> = [];
    const files: Array<readonly [string, string]> = [];
    for (const entry of entries) {
      if (isPackOperationExcludedSourceEntry(entry.name)) continue;
      const sourcePath = join(sourceDir, entry.name);
      const destinationPath = join(destinationDir, entry.name);
      if (entry.isSymbolicLink()) {
        throw new Error(`Plugin pack source contains an unsupported symbolic link: ${sourcePath}`);
      }
      if (entry.isDirectory()) {
        subdirs.push([sourcePath, destinationPath] as const);
        continue;
      }
      if (entry.isFile()) {
        files.push([sourcePath, destinationPath] as const);
        continue;
      }
      const stats = await lstat(sourcePath);
      if (stats.isSymbolicLink()) {
        throw new Error(`Plugin pack source contains an unsupported symbolic link: ${sourcePath}`);
      }
      if (stats.isDirectory()) {
        subdirs.push([sourcePath, destinationPath] as const);
      } else if (stats.isFile()) {
        files.push([sourcePath, destinationPath] as const);
      } else {
        throw new Error(`Plugin pack source contains an unsupported filesystem entry: ${sourcePath}`);
      }
    }
    await Promise.all([
      ...files.map(([sourcePath, destinationPath]) => copyFile(sourcePath, destinationPath)),
      ...subdirs.map(async ([sourcePath, destinationPath]) => {
        await mkdir(destinationPath);
        await copyDirectory(sourcePath, destinationPath);
      }),
    ]);
  }

  await copyDirectory(params.sourceRootPath, params.destinationRootPath);
}

type PackOperationSource = Readonly<{
  originalRootPath: string;
  operationRootPath: string;
  locator: string;
  authoringKind: 'code' | 'manifest';
  authoringEntryKind?: 'singleFile' | 'packageRoot';
  cleanup: () => Promise<void>;
}>;

async function createPackOperationSource(locator: string): Promise<
  | Readonly<{ ok: true; source: PackOperationSource }>
  | Readonly<{ ok: false; diagnostics: readonly PluginCompatibilityDiagnostic[] }>
> {
  const sourceResolution = await resolvePluginAuthoringSource(locator);
  if (!sourceResolution.ok) return sourceResolution;

  const originalRootPath = sourceResolution.kind === 'manifest'
    ? sourceResolution.source.pluginRootPath
    : sourceResolution.entry.packageRoot;
  // The operation copy must stay outside the author tree: a remote one-way
  // replica owns that tree and can remove process-created sibling directories.
  // Package-root dependency preparation stays scoped to this copied project;
  // unpublished SDKs use the existing supplied-registry seam.
  // Canonicalize the copy root: the operation maps its resolved paths back to
  // the author tree with `relative(operationRootPath, ...)`, and every path the
  // copy resolves is already canonical. `tmpdir()` is a symlink on macOS, so an
  // uncanonicalized copy root makes that mapping escape the package root.
  const operationParentPath = await realpath(
    createHappierTempDir({ purpose: 'plugin-pack-source' }),
  );
  const operationRootPath = join(operationParentPath, 'package');
  try {
    await mkdir(operationRootPath);
    await copyPackOperationSourceTree({
      sourceRootPath: originalRootPath,
      destinationRootPath: operationRootPath,
    });
    const operationLocator = sourceResolution.kind === 'manifest'
      ? join(operationRootPath, relative(originalRootPath, sourceResolution.source.manifestPath))
      : sourceResolution.entry.kind === 'packageRoot'
        ? operationRootPath
        : join(
            operationRootPath,
            relative(originalRootPath, sourceResolution.entry.entryPath),
          );
    return {
      ok: true,
      source: Object.freeze({
        originalRootPath,
        operationRootPath,
        locator: operationLocator,
        authoringKind: sourceResolution.kind,
        ...(sourceResolution.kind === 'code'
          ? { authoringEntryKind: sourceResolution.entry.kind }
          : {}),
        cleanup: async () => await removeHappierTempDirAsync(operationParentPath),
      }),
    };
  } catch (error) {
    await removeHappierTempDirAsync(operationParentPath).catch(() => undefined);
    return {
      ok: false,
      diagnostics: [createDiagnostic(error instanceof Error ? error.message : 'Plugin pack source isolation failed')],
    };
  }
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

async function resolveArchivePath(params: Readonly<{
  outPath?: string | null;
  defaultFileName: string;
  defaultDirectory: string;
}>): Promise<string> {
  const rawOutPath = String(params.outPath ?? '').trim();
  if (!rawOutPath) {
    return resolve(params.defaultDirectory, params.defaultFileName);
  }

  const resolved = resolve(expandHomeDirPath(rawOutPath));
  try {
    const outputStat = await lstat(resolved);
    if (outputStat.isDirectory()) {
      return join(resolved, params.defaultFileName);
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code !== 'ENOENT') {
      throw error;
    }
  }
  return resolved;
}

async function resolvePhysicalDestinationPath(destinationPath: string): Promise<string> {
  const missingParentSegments: string[] = [];
  let existingParentPath = dirname(destinationPath);

  while (true) {
    try {
      const physicalParentPath = await realpath(existingParentPath);
      return resolve(
        physicalParentPath,
        ...missingParentSegments.reverse(),
        basename(destinationPath),
      );
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      const parentPath = dirname(existingParentPath);
      if (code !== 'ENOENT' || parentPath === existingParentPath) {
        throw error;
      }
      missingParentSegments.push(basename(existingParentPath));
      existingParentPath = parentPath;
    }
  }
}

type PackPackageContract = Readonly<{
  name: string;
  version: string;
  files: readonly string[];
}>;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readPackPackageContract(params: Readonly<{
  packageRootPath: string;
  pluginVersion: string;
}>): Promise<PackPackageContract> {
  let value: unknown;
  try {
    value = JSON.parse(await readFile(join(params.packageRootPath, 'package.json'), 'utf8'));
  } catch {
    throw new Error('Plugin pack requires a valid package.json');
  }
  if (!isRecord(value)) throw new Error('Plugin package.json must contain an object');
  if (typeof value.name !== 'string' || !value.name.trim()) {
    throw new Error('Plugin package.json must declare a package name');
  }
  const packageName = normalizeNpmPackageName(value.name);
  if (value.version !== params.pluginVersion) {
    throw new Error('Plugin package.json version must match the canonical plugin manifest version');
  }
  const declaresPublicKeyword = Array.isArray(value.keywords)
    && value.keywords.every((keyword) => typeof keyword === 'string')
    && value.keywords.includes('happier-plugin');
  const declaresPublicManifest = isRecord(value.happier)
    && value.happier.manifest === '.happier-plugin/plugin.json';
  if (!declaresPublicKeyword) {
    throw new Error('Plugin package.json must declare the happier-plugin keyword');
  }
  if (!declaresPublicManifest) {
    throw new Error('Plugin package.json happier.manifest must be exactly .happier-plugin/plugin.json');
  }
  const files = readPortableNpmPackageFiles(value.files);
  return Object.freeze({
    name: packageName,
    version: params.pluginVersion,
    files,
  });
}

async function collectSelectedFiles(params: Readonly<{
  packageRootPath: string;
  selectors: readonly string[];
  actionContractBarrel?: GeneratedPluginActionContractBarrel;
}>): Promise<readonly string[]> {
  const selected = new Set<string>();
  const verifiedDirs = new Set<string>();

  async function visitDirectory(relativeDir: string, absoluteDir: string): Promise<void> {
    const entries = await readdir(absoluteDir, { withFileTypes: true });
    const subdirs: Array<readonly [string, string]> = [];
    for (const entry of entries) {
      const childRelative = `${relativeDir}/${entry.name}`;
      if (entry.isSymbolicLink()) {
        throw new Error(`Plugin selected files contain unsupported symbolic link '${childRelative}'`);
      }
      if (entry.isFile()) {
        selected.add(childRelative);
        continue;
      }
      if (entry.isDirectory()) {
        subdirs.push([childRelative, join(absoluteDir, entry.name)] as const);
        continue;
      }
      const stat = await lstat(join(absoluteDir, entry.name));
      if (stat.isSymbolicLink()) {
        throw new Error(`Plugin selected files contain unsupported symbolic link '${childRelative}'`);
      }
      if (stat.isFile()) {
        selected.add(childRelative);
      } else if (stat.isDirectory()) {
        subdirs.push([childRelative, join(absoluteDir, entry.name)] as const);
      } else {
        throw new Error(`Plugin selected path is not a regular file or directory: ${childRelative}`);
      }
    }
    if (subdirs.length > 0) {
      await Promise.all(subdirs.map(([childRelative, childAbsolute]) => visitDirectory(childRelative, childAbsolute)));
    }
  }

  async function visitSelector(relativePath: string): Promise<void> {
    const segments = relativePath.split('/');
    let absolutePath = params.packageRootPath;
    let stat: Awaited<ReturnType<typeof lstat>> | undefined;
    for (let i = 0; i < segments.length; i += 1) {
      absolutePath = join(absolutePath, segments[i]!);
      if (i < segments.length - 1 && verifiedDirs.has(absolutePath)) {
        continue;
      }
      try {
        stat = await lstat(absolutePath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
          throw new Error(`package.json files entry does not exist: ${relativePath}`);
        }
        throw error;
      }
      if (stat.isSymbolicLink()) {
        throw new Error(`Plugin selected files contain unsupported symbolic link '${relativePath}'`);
      }
      if (stat.isDirectory()) {
        verifiedDirs.add(absolutePath);
      }
    }
    if (!stat) throw new Error(`package.json files entry does not exist: ${relativePath}`);
    if (stat.isFile()) {
      selected.add(relativePath);
      return;
    }
    if (!stat.isDirectory()) {
      throw new Error(`Plugin selected path is not a regular file or directory: ${relativePath}`);
    }
    await visitDirectory(relativePath, absolutePath);
  }

  await visitSelector('package.json');
  for (const selector of params.selectors) await visitSelector(selector);
  const barrel = params.actionContractBarrel;
  if (barrel && (selected.has(barrel.runtime) || selected.has(barrel.declaration)) && !selected.has(barrel.moduleScope)) {
    await visitSelector(barrel.moduleScope);
  }
  return Object.freeze([...selected].sort(compareCodeUnits));
}

async function selectAuthorOwnedPackFiles(params: Readonly<{
  packageRootPath: string;
  selectors: readonly string[];
  generatedDaemonEntrypoint: string | null;
}>): Promise<readonly string[]> {
  if (!params.generatedDaemonEntrypoint) return params.selectors;
  const generatedDaemonEntrypoint = params.generatedDaemonEntrypoint.replace(/^\.\//u, '');
  const authorOwnedSelectors: string[] = [];
  for (const selector of params.selectors) {
    const selectsGeneratedDaemonOutput = generatedDaemonEntrypoint === selector
      || generatedDaemonEntrypoint.startsWith(`${selector}/`);
    if (
      selectsGeneratedDaemonOutput
      && !(await pathExists(join(params.packageRootPath, ...selector.split('/'))))
    ) {
      // Code-defined packages name their generated daemon directory in
      // `package.json#files` before it exists (the canonical scaffold uses
      // `dist`). The pack owner emits that output directly into staging below
      // and rewrites `files` from its exact outputs. Only defer this proven
      // generated selector; every author-owned selector still receives the
      // ordinary existence and symbolic-link validation.
      continue;
    }
    authorOwnedSelectors.push(selector);
  }
  return Object.freeze(authorOwnedSelectors);
}

function isInternalPluginPackPath(relativePath: string): boolean {
  const normalizedPath = relativePath.replaceAll('\\', '/');
  // Toolchain metadata is never a public plugin artifact. Keep this
  // exclusion independent of executable-vs-descriptor classification so a
  // code-defined package selecting its whole .happier-plugin directory cannot
  // publish the authoring transition record. All other selected paths are
  // author-owned unless an exact prior-bundle manifest removed them earlier.
  return isPluginDaemonOutputManifestPath(normalizedPath);
}

function filterInternalPluginPackFiles(params: Readonly<{
  selectedFiles: readonly string[];
}>): Readonly<{ files: readonly string[]; filtered: boolean }> {
  const files = params.selectedFiles.filter((relativePath) => (
    !isInternalPluginPackPath(relativePath)
  ));
  return Object.freeze({
    files: Object.freeze(files),
    filtered: files.length !== params.selectedFiles.length,
  });
}

type StagedTreeEntry = Readonly<{
  archivePath: string;
  absolutePath: string;
  kind: 'directory' | 'file' | 'symlink' | 'other';
}>;

type StagedArchiveEntries = Readonly<{
  archiveEntries: readonly string[];
  fileRelativePathByArchivePath: ReadonlyMap<string, string>;
}>;

const EMPTY_FILE_SHA256_DIGEST = `sha256:${createHash('sha256').digest('hex')}` as const;

function isAsyncIterableUint8Array(value: unknown): value is AsyncIterable<Uint8Array> {
  return typeof value === 'object' && value !== null && Symbol.asyncIterator in value;
}

function isIterableUint8Array(value: unknown): value is Iterable<Uint8Array> {
  return typeof value === 'object' && value !== null && Symbol.iterator in value;
}

function assertPortableFileBytesWithinLimit(
  byteLength: number,
  relativePath: string,
  limits: PortableArchiveLimits,
): void {
  if (!Number.isSafeInteger(byteLength) || (limits.maxFileBytes !== null && byteLength > limits.maxFileBytes)) {
    throw new PortableArchiveError('archive_limit_file_bytes', `Archive file exceeds its byte limit: ${relativePath}`);
  }
}

function assertPortableExpandedBytesWithinLimit(
  expandedBytes: number,
  limits: PortableArchiveLimits,
): void {
  if (!Number.isSafeInteger(expandedBytes) || (limits.maxExpandedBytes !== null && expandedBytes > limits.maxExpandedBytes)) {
    throw new PortableArchiveError('archive_limit_expanded_bytes', 'Archive exceeds expanded-byte limit');
  }
}

async function collectStagedArchiveEntries(
  stagingDir: string,
  limits: PortableArchiveLimits,
  signal?: AbortSignal,
): Promise<StagedArchiveEntries> {
  const rawEntries: StagedTreeEntry[] = [];

  async function visitDirectory(relativePath: string, absolutePath: string): Promise<void> {
    rawEntries.push({ archivePath: relativePath, absolutePath, kind: 'directory' });
    const children = await readdir(absolutePath, { withFileTypes: true });
    const subdirs: Array<readonly [string, string]> = [];
    for (const child of children) {
      const childRelative = `${relativePath}/${child.name}`;
      const childAbsolute = join(absolutePath, child.name);
      if (child.isSymbolicLink()) {
        rawEntries.push({ archivePath: childRelative, absolutePath: childAbsolute, kind: 'symlink' });
      } else if (child.isDirectory()) {
        subdirs.push([childRelative, childAbsolute] as const);
      } else if (child.isFile()) {
        rawEntries.push({ archivePath: childRelative, absolutePath: childAbsolute, kind: 'file' });
      } else {
        const stat = await lstat(childAbsolute);
        if (stat.isSymbolicLink()) {
          rawEntries.push({ archivePath: childRelative, absolutePath: childAbsolute, kind: 'symlink' });
        } else if (stat.isDirectory()) {
          subdirs.push([childRelative, childAbsolute] as const);
        } else if (stat.isFile()) {
          rawEntries.push({ archivePath: childRelative, absolutePath: childAbsolute, kind: 'file' });
        } else {
          rawEntries.push({ archivePath: childRelative, absolutePath: childAbsolute, kind: 'other' });
        }
      }
    }
    if (subdirs.length > 0) {
      await Promise.all(subdirs.map(([childRelative, childAbsolute]) => visitDirectory(childRelative, childAbsolute)));
    }
  }

  const rootAbsolute = join(stagingDir, 'package');
  const rootStat = await lstat(rootAbsolute);
  if (rootStat.isSymbolicLink()) {
    rawEntries.push({ archivePath: 'package', absolutePath: rootAbsolute, kind: 'symlink' });
  } else if (rootStat.isDirectory()) {
    await visitDirectory('package', rootAbsolute);
  } else if (rootStat.isFile()) {
    rawEntries.push({ archivePath: 'package', absolutePath: rootAbsolute, kind: 'file' });
  } else {
    rawEntries.push({ archivePath: 'package', absolutePath: rootAbsolute, kind: 'other' });
  }

  rawEntries.sort((left, right) => compareCodeUnits(left.archivePath, right.archivePath));

  const pathRegistry = createPortablePathRegistry();
  const fileRelativePathByArchivePath = new Map<string, string>();
  let entryCount = 0;
  let fileCount = 0;

  for (const entry of rawEntries) {
    signal?.throwIfAborted();
    entryCount += 1;
    if (limits.maxEntries !== null && entryCount > limits.maxEntries) {
      throw new PortableArchiveError('archive_limit_entries', 'Archive contains too many entries');
    }
    if (entry.kind !== 'file' && entry.kind !== 'directory') {
      const entryType = entry.kind === 'symlink' ? 'SymbolicLink' : 'Unsupported';
      throw new PortableArchiveError('archive_entry_type_unsupported', `Archive entry type is unsupported: ${entryType}`);
    }
    const portable = readPortableArchiveEntryPath({
      rawPath: entry.archivePath,
      expectedRootDirectory: 'package',
      entry: { type: entry.kind === 'directory' ? 'Directory' : 'File' },
      maxPathBytes: limits.maxPathBytes,
      maxPathDepth: limits.maxPathDepth,
    });
    if (portable.isRootDirectory) continue;
    pathRegistry.add(portable.relativePath, portable.kind);
    if (portable.kind === 'file') {
      fileCount += 1;
      if (limits.maxFiles !== null && fileCount > limits.maxFiles) {
        throw new PortableArchiveError('archive_limit_files', 'Archive contains too many files');
      }
      fileRelativePathByArchivePath.set(entry.archivePath, portable.relativePath);
    }
  }

  return Object.freeze({
    archiveEntries: Object.freeze(rawEntries.map((entry) => entry.archivePath)),
    fileRelativePathByArchivePath,
  });
}

async function createStagedTarArchiveWithInventory(params: Readonly<{
  stagingDir: string;
  archiveOutputPath: string;
  stagedEntries: StagedArchiveEntries;
  limits: PortableArchiveLimits;
  deterministicMtime: boolean;
  signal?: AbortSignal;
}>): Promise<Readonly<{
  inventory: readonly PortableArchiveFile[];
  expandedBytes: number;
  archiveSizeBytes: number;
  archiveDigest: `sha256:${string}`;
}>> {
  const { limits, signal, stagedEntries } = params;
  signal?.throwIfAborted();
  const tar = await import('tar');
  const archiveHash = createHash('sha256');
  const inventory: PortableArchiveFile[] = [];
  let archiveSizeBytes = 0;
  let plannedExpandedBytes = 0;
  let expandedBytes = 0;
  let filterError: unknown = null;

  const hashTransform = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      archiveSizeBytes += chunk.byteLength;
      archiveHash.update(chunk);
      callback(null, chunk);
    },
  });

  await pipeline(
    tar.c({
      gzip: true,
      cwd: params.stagingDir,
      portable: true,
      noDirRecurse: true,
      // Publication prepares the reviewed input again at the point of effect.
      // Filesystem timestamps must not change that candidate's integrity.
      ...(params.deterministicMtime ? { mtime: new Date(0) } : {}),
      filter(entryPath, stat) {
        if (filterError !== null) throw filterError;
        try {
          signal?.throwIfAborted();
          if (!('isFile' in stat) || typeof stat.isFile !== 'function') {
            throw new PortableArchiveError('archive_entry_type_unsupported', 'Archive entry type is unsupported: Unsupported');
          }
          if (stat.isDirectory()) return true;
          if (!stat.isFile()) {
            const entryType = stat.isSymbolicLink() ? 'SymbolicLink' : 'Unsupported';
            throw new PortableArchiveError('archive_entry_type_unsupported', `Archive entry type is unsupported: ${entryType}`);
          }
          const relativePath = stagedEntries.fileRelativePathByArchivePath.get(entryPath);
          if (!relativePath) {
            throw new PortableArchiveError('archive_path_invalid', `Unexpected archive file entry: ${entryPath}`);
          }
          assertPortableFileBytesWithinLimit(stat.size, relativePath, limits);
          plannedExpandedBytes += stat.size;
          assertPortableExpandedBytesWithinLimit(plannedExpandedBytes, limits);
          return true;
        } catch (error) {
          filterError = error;
          throw error;
        }
      },
      onWriteEntry(entry) {
        signal?.throwIfAborted();
        if (entry.type === 'Directory') return;
        if (entry.type !== 'File') {
          throw new PortableArchiveError('archive_entry_type_unsupported', `Archive entry type is unsupported: ${entry.type}`);
        }
        const relativePath = stagedEntries.fileRelativePathByArchivePath.get(entry.path);
        if (!relativePath) {
          throw new PortableArchiveError('archive_path_invalid', `Unexpected archive file entry: ${entry.path}`);
        }
        const body = entry.body;
        if (body === undefined) {
          if (entry.size !== 0) {
            throw new PortableArchiveError('archive_format_invalid', `Archive file body missing for non-empty entry: ${relativePath}`);
          }
          assertPortableFileBytesWithinLimit(0, relativePath, limits);
          assertPortableExpandedBytesWithinLimit(expandedBytes, limits);
          inventory.push({
            path: relativePath,
            byteLength: 0,
            digest: EMPTY_FILE_SHA256_DIGEST,
          });
          return;
        }
        if (body instanceof Uint8Array) {
          const byteLength = body.byteLength;
          assertPortableFileBytesWithinLimit(byteLength, relativePath, limits);
          expandedBytes += byteLength;
          assertPortableExpandedBytesWithinLimit(expandedBytes, limits);
          inventory.push({
            path: relativePath,
            byteLength,
            digest: `sha256:${createHash('sha256').update(body).digest('hex')}`,
          });
          return;
        }
        assertPortableFileBytesWithinLimit(entry.size, relativePath, limits);
        assertPortableExpandedBytesWithinLimit(expandedBytes + entry.size, limits);
        if (isAsyncIterableUint8Array(body)) {
          entry.body = (async function* streamHashAsyncBody(): AsyncGenerator<Uint8Array> {
            const fileHash = createHash('sha256');
            let byteLength = 0;
            for await (const chunk of body) {
              signal?.throwIfAborted();
              byteLength += chunk.byteLength;
              assertPortableFileBytesWithinLimit(byteLength, relativePath, limits);
              expandedBytes += chunk.byteLength;
              assertPortableExpandedBytesWithinLimit(expandedBytes, limits);
              fileHash.update(chunk);
              yield chunk;
            }
            inventory.push({
              path: relativePath,
              byteLength,
              digest: `sha256:${fileHash.digest('hex')}`,
            });
          })();
          return;
        }
        if (isIterableUint8Array(body)) {
          entry.body = (function* streamHashSyncBody(): Generator<Uint8Array> {
            const fileHash = createHash('sha256');
            let byteLength = 0;
            for (const chunk of body) {
              signal?.throwIfAborted();
              byteLength += chunk.byteLength;
              assertPortableFileBytesWithinLimit(byteLength, relativePath, limits);
              expandedBytes += chunk.byteLength;
              assertPortableExpandedBytesWithinLimit(expandedBytes, limits);
              fileHash.update(chunk);
              yield chunk;
            }
            inventory.push({
              path: relativePath,
              byteLength,
              digest: `sha256:${fileHash.digest('hex')}`,
            });
          })();
          return;
        }
        throw new PortableArchiveError('archive_format_invalid', `Unsupported archive entry body stream: ${relativePath}`);
      },
    }, [...stagedEntries.archiveEntries]),
    hashTransform,
    createWriteStream(params.archiveOutputPath),
    ...(signal ? [{ signal }] : []),
  );

  signal?.throwIfAborted();
  if (inventory.length !== stagedEntries.fileRelativePathByArchivePath.size) {
    throw new PortableArchiveError('archive_format_invalid', 'Staged archive files changed while creating archive');
  }
  inventory.sort((left, right) => left.path.localeCompare(right.path));

  return Object.freeze({
    inventory: Object.freeze(inventory),
    expandedBytes,
    archiveSizeBytes,
    archiveDigest: `sha256:${archiveHash.digest('hex')}`,
  });
}

async function writeStagedCanonicalManifest(params: Readonly<{
  manifest: CanonicalPluginManifest;
  stagedManifestPath: string;
}>): Promise<void> {
  await mkdir(dirname(params.stagedManifestPath), { recursive: true });
  await writeFile(
    params.stagedManifestPath,
    serializeCanonicalPluginManifest(params.manifest),
    'utf8',
  );
}

function canonicalManifestDigest(manifest: CanonicalPluginManifest): `sha256:${string}` {
  return `sha256:${createHash('sha256')
    .update(serializeCanonicalPluginManifest(manifest))
    .digest('hex')}`;
}

async function writeStagedPackageFiles(params: Readonly<{
  stagedRootPath: string;
  selectedFiles: readonly string[];
  manifest: CanonicalPluginManifest;
  generatedRuntimeSelectors?: readonly string[];
  rewriteSelectedFiles?: boolean;
}>): Promise<void> {
  const packageJsonPath = join(params.stagedRootPath, 'package.json');
  const packageJson = JSON.parse(await readFile(packageJsonPath, 'utf8')) as Record<string, unknown>;
  if (params.generatedRuntimeSelectors || params.rewriteSelectedFiles) {
    packageJson.files = [...new Set([
      ...params.selectedFiles.filter((path) => path !== 'package.json'),
      '.happier-plugin/plugin.json',
      ...(params.generatedRuntimeSelectors ?? []),
    ])].sort(compareCodeUnits);
  }
  if (!isRecord(packageJson.happier) || packageJson.happier.manifest !== '.happier-plugin/plugin.json') {
    throw new Error('Plugin pack requires a public package.json happier.manifest contract');
  }
  const generatedUiArtifacts: PluginUiArtifactsManifestV2 =
    await readGeneratedPluginUiArtifactsManifest(params.stagedRootPath)
    ?? { version: 2, entries: [] };
  const compatibilityProjection = createPluginCompatibilityProjectionV1({
    manifest: params.manifest,
    uiArtifacts: generatedUiArtifacts,
  });
  const marketplaceDiscovery = createMarketplaceNpmDiscoveryProjectionV1({
    compatibility: compatibilityProjection,
    manifestDigest: canonicalManifestDigest(params.manifest),
  });
  const authoredKeywords: readonly string[] = Array.isArray(packageJson.keywords)
    ? packageJson.keywords.filter((keyword: unknown): keyword is string => typeof keyword === 'string') : [];
  packageJson.keywords = [...new Set([...authoredKeywords, ...deriveMarketplaceNpmDiscoveryKeywordsV1(marketplaceDiscovery)])];
  packageJson.happier = {
    ...packageJson.happier,
    compatibilityProjection,
    marketplaceDiscovery,
  };
  await writeFile(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`, 'utf8');
}

type ResolvedPackSource = Readonly<{
  pluginRootPath: string;
  manifestPath: string;
  manifest: CanonicalPluginManifest;
  authorEntryPath: string | null;
  actionContracts: unknown;
  sessionRunnerFactories: readonly ValidatedAgentSessionRunnerFactoryFactV1[];
}>;

function projectLocalPackSource(
  resolvedSource: ResolvedLocalPathPluginSourceSuccess,
): Readonly<{ ok: true; source: ResolvedPackSource }> {
  return {
    ok: true,
    source: {
      pluginRootPath: resolvedSource.pluginRootPath,
      manifestPath: resolvedSource.manifestPath,
      manifest: resolvedSource.manifest,
      authorEntryPath: null,
      actionContracts: undefined,
      sessionRunnerFactories: Object.freeze([]),
    },
  };
}

async function resolvePackSource(locator: string): Promise<
  | Readonly<{ ok: true; source: ResolvedPackSource }>
  | Readonly<{ ok: false; diagnostics: readonly PluginCompatibilityDiagnostic[] }>
> {
  const sourceResolution = await resolvePluginAuthoringSource(locator);
  if (!sourceResolution.ok) return sourceResolution;
  if (sourceResolution.kind === 'manifest') {
    return projectLocalPackSource(sourceResolution.source);
  }

  try {
    const { evaluatePluginAuthorRuntimeStagingSource } = await import('../authoring/runtimeStagingSource');
    const runtimeSource = await evaluatePluginAuthorRuntimeStagingSource({
      locator: sourceResolution.entry.locator,
      rootPath: sourceResolution.entry.packageRoot,
    });
    const { evaluated, sessionRunnerFactories } = runtimeSource;
    if (evaluated.entry.kind === 'singleFile' && sessionRunnerFactories.length > 0) {
      throw new Error(
        'One-file plugin authoring is limited to simple plugins; Session Agents require a package root with a distinct named runner leaf',
      );
    }
    return {
      ok: true,
      source: {
        pluginRootPath: evaluated.entry.packageRoot,
        manifestPath: evaluated.entry.entryPath,
        manifest: evaluated.manifest,
        authorEntryPath: evaluated.entry.entryPath,
        actionContracts: evaluated.actionContracts,
        sessionRunnerFactories,
      },
    };
  } catch (error) {
    // An author source that imports the SDK without a resolvable canonical
    // runtime dependency must fail with the SDK contract diagnostic, not a
    // bare module-resolution error. The host alias never applies here, so a
    // package cannot borrow host resolution to make pack pass.
    if (sourceResolution.kind === 'code') {
      const sdkDiagnostic = await createPluginSdkEvaluationFailureDiagnostic(
        sourceResolution.entry.packageRoot,
        error,
      );
      if (sdkDiagnostic) {
        return { ok: false, diagnostics: [sdkDiagnostic] };
      }
    }
    return {
      ok: false,
      diagnostics: [createDiagnostic(
        error instanceof Error ? error.message : 'Plugin author source evaluation failed',
        error instanceof PluginAuthorSourceError && error.code === 'plugin_author_manifest_invalid' ? 'plugin_manifest_invalid' : undefined,
      )],
    };
  }
}

async function preparePackOperationAuthoringSource(
  operation: PackOperationSource,
  sdkRegistryOrigin: string | null,
  bundledDaemonDependencies: ReadonlyMap<string, string>,
  signal?: AbortSignal,
): Promise<readonly PluginCompatibilityDiagnostic[] | null> {
  // Package-root author projects prepare only the operation copy. That keeps
  // dependency resolution, author evaluation, declared UI output, runtime
  // bundling, and archive traversal on one immutable-for-the-operation view.
  if (operation.authoringKind !== 'code') return null;

  // A literal standalone file has no package dependency owner. A single-file
  // locator inside a package still resolves through that package's copied
  // manifest and therefore needs the same SDK/dependency preparation as a
  // package-root locator before evaluation.
  if (operation.authoringEntryKind === 'singleFile') {
    try {
      await access(join(operation.operationRootPath, 'package.json'));
    } catch {
      return null;
    }
  }

  // The public SDK dependency contract is verified before any dependency
  // preparation so the author receives the actionable declaration error
  // instead of an installer or module-resolution failure.
  const sdkDependencyDiagnostic = await validatePackPluginSdkDependency(operation.operationRootPath);
  if (sdkDependencyDiagnostic) return [sdkDependencyDiagnostic];

  const { preparePluginAuthorDependencies } = await import('../authoring/toolchain');
  const preparation = await preparePluginAuthorDependencies({
    projectRoot: operation.operationRootPath,
    includeForeignOptionalDependencies: bundledDaemonDependencies.size > 0,
    ...(sdkRegistryOrigin ? { sdkRegistryOrigin } : {}),
    ...(signal ? { signal } : {}),
  });
  if (!preparation.ok) return [createDiagnostic(preparation.diagnostic.message)];

  // Retire only outputs claimed by the preceding daemon bundle before the
  // current source evaluation and archive selection. This preserves
  // author-owned and UI files that share `dist` while preventing a prior
  // daemon/chunk graph from entering the new archive ahead of the freshly
  // staged runtime below.
  await cleanupPluginDaemonOutputManifest(preparation.projectRoot);
  return null;
}

async function applyReviewedPublicationMetadata(params: Readonly<{
  source: ResolvedPackSource;
  publication: PackPluginPublicationMetadata;
}>): Promise<ResolvedPackSource> {
  const { source, publication } = params;
  const title = publication.title ?? resolvePluginLocalizedStringV2Text(source.manifest.displayName);
  const description = publication.description ?? (source.manifest.description === undefined
    ? undefined
    : resolvePluginLocalizedStringV2Text(source.manifest.description));
  const addedFiles: string[] = [];
  let uploadedIcon: Readonly<{ iconResourceId: string; resourcePath: string }> | undefined;
  if (publication.iconSource) {
    const iconBytes = Buffer.from(publication.iconSource.dataBase64, 'base64');
    const { decodePortablePluginBrandPng } = await import('../runtime/invocation/services/resources');
    if (!await decodePortablePluginBrandPng(iconBytes)) {
      throw new Error('Publication icon must be a supported square PNG brand image');
    }
    const digest = createHash('sha256').update(iconBytes).digest('hex');
    const iconResourceId = `publication-icon-${digest}`;
    const resourcePath = `.happier-plugin/${iconResourceId}.png`;
    await mkdir(dirname(join(source.pluginRootPath, resourcePath)), { recursive: true });
    await writeFile(join(source.pluginRootPath, resourcePath), iconBytes);
    addedFiles.push(resourcePath);
    uploadedIcon = { iconResourceId, resourcePath };
  }
  const { normalizePluginManifestV2 } = await import('@/plugins/manifest/normalize');
  const manifest = normalizePluginManifestV2({
    ...source.manifest,
    displayName: title,
    ...(description !== undefined ? { description } : {}),
    ...(publication.version !== undefined ? { version: publication.version } : {}),
    ...(uploadedIcon ? {
      brand: { iconResourceId: uploadedIcon.iconResourceId },
      contributes: {
        ...source.manifest.contributes,
        resources: [
          ...source.manifest.contributes.resources.filter((resource) => resource.id !== uploadedIcon.iconResourceId),
          { id: uploadedIcon.iconResourceId, kind: 'asset', path: uploadedIcon.resourcePath, contentType: 'image/png' },
        ],
      },
    } : publication.icon !== undefined ? { brand: publication.icon } : {}),
  });
  const packageJsonPath = join(source.pluginRootPath, 'package.json');
  const packageJsonValue: unknown = JSON.parse(await readFile(packageJsonPath, 'utf8'));
  if (!isRecord(packageJsonValue)) throw new Error('Plugin package.json must contain an object');
  const packageJson: Record<string, unknown> = packageJsonValue;
  if (publication.packageName !== undefined) packageJson.name = normalizeNpmPackageName(publication.packageName);
  if (publication.version !== undefined) packageJson.version = manifest.version;
  if (description !== undefined) packageJson.description = description;
  if (publication.keywords !== undefined) {
    packageJson.keywords = [...new Set([...publication.keywords, 'happier-plugin'])];
  }
  for (const [fileName, content] of [['README.md', publication.readme], ['CHANGELOG.md', publication.changelog]] as const) {
    if (content === undefined) continue;
    await writeFile(join(source.pluginRootPath, fileName), content, 'utf8');
    addedFiles.push(fileName);
  }
  if (addedFiles.length > 0) {
    packageJson.files = [...new Set([...readPortableNpmPackageFiles(packageJson.files), ...addedFiles])];
  }
  await writeFile(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`, 'utf8');
  return { ...source, manifest };
}

export async function packLocalPlugin(params: Readonly<{
  locator: string;
  outPath?: string | null;
  sdkRegistryOrigin?: string | null;
  publication?: PackPluginPublicationMetadata;
  archiveLimits?: Partial<PortableArchiveLimits>;
  signal?: AbortSignal;
}>): Promise<PackLocalPluginResult> {
  params.signal?.throwIfAborted();
  let sdkRegistryOrigin: string | null = null;
  if (typeof params.sdkRegistryOrigin === 'string' && params.sdkRegistryOrigin.trim().length > 0) {
    const { normalizePluginSdkRegistryOrigin } = await import('../authoring/toolchain');
    try {
      sdkRegistryOrigin = normalizePluginSdkRegistryOrigin(params.sdkRegistryOrigin);
    } catch (error) {
      const { projectActionFailureCauseV1 } = await import('@happier-dev/protocol/actions/actionExecutionResult');
      return {
        ok: false,
        diagnostics: [{
          ...createDiagnostic('Plugin SDK registry must be a credential-free HTTPS origin or loopback HTTP origin'),
          details: { failureCause: projectActionFailureCauseV1(error, 'plugin.pack') },
        }],
      };
    }
  }
  const operationResolution = await createPackOperationSource(params.locator);
  if (!operationResolution.ok) return operationResolution;
  const operation = operationResolution.source;

  try {
    // Evaluation, canonical projection, generated runtime/UI work, selected-file
    // traversal, and archive assembly all begin from this one operation-local
    // copy. No later phase rereads the mutable author tree.
    let bundledDaemonDependencies: ReadonlyMap<string, string>;
    try {
      bundledDaemonDependencies = await readBundledDaemonDependenciesFromRoot(operation.operationRootPath);
    } catch (error) {
      return { ok: false, diagnostics: [createDiagnostic(error instanceof Error ? error.message : 'Plugin bundleDependencies declaration is invalid')] };
    }
    const authoringPreparationDiagnostics = await preparePackOperationAuthoringSource(
      operation, sdkRegistryOrigin, bundledDaemonDependencies, params.signal,
    );
    if (authoringPreparationDiagnostics) {
      return { ok: false, diagnostics: authoringPreparationDiagnostics };
    }
    const sourceResolution = await resolvePackSource(operation.locator);
    if (!sourceResolution.ok) return sourceResolution;
    params.signal?.throwIfAborted();
    let resolvedSource = sourceResolution.source;
    if (params.publication) {
      try {
        resolvedSource = await applyReviewedPublicationMetadata({ source: resolvedSource, publication: params.publication });
      } catch (error) {
        return { ok: false, diagnostics: [createDiagnostic(error instanceof Error ? error.message : 'Publication metadata is invalid')] };
      }
    }
    // Manifest-only/UI-only sources do not run the executable author build, so
    // remove reserved outputs from the isolated pack copy before selected-file
    // traversal. The author tree itself remains untouched.
    if (resolvedSource.authorEntryPath === null) {
      await cleanupPluginDaemonOutputManifest(operation.operationRootPath);
      const actionContractsPath = join(operation.operationRootPath, '.happier-plugin', 'action-contracts.json');
      if (await pathExists(actionContractsPath)) {
        const { cleanupPluginAuthorActionContracts } = await import('../authoring/actionContracts');
        await cleanupPluginAuthorActionContracts(operation.operationRootPath);
      }
    } else {
      // The Plugin UI builder consumes the canonical source manifest. A cold
      // code-defined package has no authored JSON file, so publish the already
      // evaluated canonical manifest into the isolated operation copy before
      // invoking that existing builder. The author tree remains untouched and
      // archive staging below rewrites the same canonical bytes.
      await writeStagedCanonicalManifest({
        manifest: resolvedSource.manifest,
        stagedManifestPath: join(
          operation.operationRootPath,
          '.happier-plugin',
          'plugin.json',
        ),
      });
      const { runPluginUiArtifactBuild } = await import('../authoring/toolchain');
      const uiBuild = await runPluginUiArtifactBuild({
        projectRoot: operation.operationRootPath,
        ...(params.signal ? { signal: params.signal } : {}),
      });
      if (!uiBuild.ok) {
        return {
          ok: false,
          diagnostics: uiBuild.diagnostics.map((diagnostic) => (
            createDiagnostic(diagnostic.message)
          )),
        };
      }
    }

    const archivePath = await resolveArchivePath({
      outPath: params.outPath,
      defaultDirectory: dirname(operation.originalRootPath),
      defaultFileName: defaultArchiveFileName(resolvedSource.manifest.id, resolvedSource.manifest.version),
    });
    const resolvedArchivePath = resolve(archivePath);
    const physicalArchivePath = await resolvePhysicalDestinationPath(resolvedArchivePath);
    const digestPath = `${resolvedArchivePath}.sha256`;

    if (!resolvedArchivePath.endsWith('.tgz') && !resolvedArchivePath.endsWith('.tar.gz')) {
      return {
        ok: false,
        diagnostics: [
          createDiagnostic(`Plugin pack output must use a .tgz or .tar.gz archive path: ${resolvedArchivePath}`),
        ],
      };
    }

    if (isCanonicalAbsolutePathInsideRoot(operation.originalRootPath, physicalArchivePath)) {
      return {
        ok: false,
        diagnostics: [
          createDiagnostic('Plugin pack output must be outside the plugin package root'),
        ],
      };
    }

    const [archiveExists, digestExists] = await Promise.all([
      pathExists(resolvedArchivePath),
      pathExists(digestPath),
    ]);
    if (archiveExists) {
      return {
        ok: false,
        diagnostics: [
          createDiagnostic(`Plugin pack output already exists: ${resolvedArchivePath}`),
        ],
      };
    }

    if (digestExists) {
      return {
        ok: false,
        diagnostics: [
          createDiagnostic(`Plugin pack digest output already exists: ${digestPath}`),
        ],
      };
    }

    const outputDir = dirname(resolvedArchivePath);
    await mkdir(outputDir, { recursive: true });
    const stagingDir = await mkdtemp(join(outputDir, '.happier-plugin-pack-'));
    const stagedRoot = join(stagingDir, 'package');
    let publicationChecks: Pick<PackPluginPublicationChecks, 'tests' | 'sdkVersion'> | undefined;
    let archiveDigest: `sha256:${string}`;
    let archiveSizeBytes = 0;
    try {
      let actionContractBarrel: GeneratedPluginActionContractBarrel | undefined;
      if (resolvedSource.authorEntryPath !== null) {
        // Pack reruns the same canonical projection against the already
        // evaluated author value so selected files cannot carry stale output;
        // this is an idempotent verification/current-output step, not a
        // second declaration producer.
        const { generatePluginActionContracts } = await import('../authoring/actionContracts');
        actionContractBarrel = await generatePluginActionContracts({
          projectRoot: resolvedSource.pluginRootPath,
          manifest: resolvedSource.manifest,
          actionContracts: resolvedSource.actionContracts,
        });
      }
      const packageContract = await readPackPackageContract({
        packageRootPath: resolvedSource.pluginRootPath,
        pluginVersion: resolvedSource.manifest.version,
      });
      const authorOwnedSelectors = await selectAuthorOwnedPackFiles({
        packageRootPath: resolvedSource.pluginRootPath,
        selectors: packageContract.files,
        generatedDaemonEntrypoint: resolvedSource.authorEntryPath === null
          ? null
          : (resolvedSource.manifest.entrypoints?.daemon ?? null),
      });
      const selectedFiles = await collectSelectedFiles({
        packageRootPath: resolvedSource.pluginRootPath,
        selectors: authorOwnedSelectors,
        ...(actionContractBarrel ? { actionContractBarrel } : {}),
      });
      const filteredPackFiles = filterInternalPluginPackFiles({
        selectedFiles,
      });
      const stagedParentDirs = new Set<string>();
      const copyPairs = filteredPackFiles.files.map((selectedFile) => {
        const segments = selectedFile.split('/');
        const destination = join(stagedRoot, ...segments);
        stagedParentDirs.add(dirname(destination));
        return [join(resolvedSource.pluginRootPath, ...segments), destination] as const;
      });
      await Promise.all([...stagedParentDirs].map((dir) => mkdir(dir, { recursive: true })));
      await Promise.all(copyPairs.map(([sourcePath, destination]) => cp(sourcePath, destination, { force: true })));
      const stagedManifestPath = join(stagedRoot, '.happier-plugin', 'plugin.json');
      if (resolvedSource.authorEntryPath === null && !selectedFiles.includes('.happier-plugin/plugin.json')) {
        throw new Error('package.json files must select .happier-plugin/plugin.json');
      }
      await writeStagedCanonicalManifest({
        manifest: resolvedSource.manifest,
        stagedManifestPath,
      });
      let generatedRuntimeSelectors: readonly string[] | undefined;
      if (resolvedSource.authorEntryPath !== null) {
        const daemonEntrypoint = resolvedSource.manifest.entrypoints?.daemon;
        // The package lists its generated manifest also when it runs nothing on the computer.
        generatedRuntimeSelectors = [];
        if (daemonEntrypoint) {
          const { stagePluginDaemonRuntime } = await import('../authoring/bundleDaemonRuntime');
          const stagedRuntime = await stagePluginDaemonRuntime({
            sourceRootPath: resolvedSource.pluginRootPath,
            sourceEntryPath: resolvedSource.authorEntryPath,
            stagedRootPath: stagedRoot,
            daemonEntrypoint,
            bundledDaemonDependencies,
            sessionRunnerFactories: resolvedSource.sessionRunnerFactories,
            ...(params.publication ? { effectiveManifest: resolvedSource.manifest } : {}),
          });
          generatedRuntimeSelectors = stagedRuntime.outputRelativePaths;
        } else if (bundledDaemonDependencies.size > 0
          || derivePluginDaemonContributionRegistrationRights(resolvedSource.manifest.contributes).length > 0) {
          throw new Error('This plugin runs code on the computer, so packing requires entrypoints.daemon');
        }
      }
      if (bundledDaemonDependencies.size > 0) {
        if (resolvedSource.authorEntryPath === null) {
          throw new Error('Plugin pack requires a code-defined daemon to bundle runtime dependencies');
        }
        const { bundleInstalledPackageWithRuntimeDependencies } = await import('@happier-dev/cli-common/workspaces');
        const authorRoot = resolvedSource.pluginRootPath;
        const deferredOptionalDependencies = await readDeferredOptionalDependencies(authorRoot);
        const omitOptionalDependencies = new Set(Object.values(deferredOptionalDependencies ?? {}).map(({ name }) => name));
        for (const [packageName, declaredSpec] of bundledDaemonDependencies) {
          params.signal?.throwIfAborted();
          bundleInstalledPackageWithRuntimeDependencies({
            packageName, declaredSpec, omitOptionalDependencies,
            resolveFromPackageJsonPath: join(authorRoot, 'package.json'),
            dereferenceRootDir: authorRoot,
            destNodeModulesDir: join(stagedRoot, 'node_modules'),
          });
        }
      }
      await writeStagedPackageFiles({
        stagedRootPath: stagedRoot,
        selectedFiles: filteredPackFiles.files,
        manifest: resolvedSource.manifest,
        ...(generatedRuntimeSelectors ? { generatedRuntimeSelectors } : {}),
        ...(filteredPackFiles.filtered ? { rewriteSelectedFiles: true } : {}),
      });
      if (params.publication) {
        let testStatus: PackPluginPublicationChecks['tests']['status'] = 'not_configured';
        if (await pathExists(join(resolvedSource.pluginRootPath, 'test', 'index.test.mjs'))) {
          // Keep non-published tests and prepared dependencies in the operation
          // copy, replacing its public files with the finalized candidate bytes.
          // Running tests here cannot add test fixtures/output to the archive.
          await cp(stagedRoot, resolvedSource.pluginRootPath, {
            recursive: true,
            force: true,
            filter: (source) => source !== join(stagedRoot, 'node_modules'),
          });
          const { runPreparedPluginAuthorTests } = await import('../authoring/toolchain');
          const tests = await runPreparedPluginAuthorTests({
            projectRoot: resolvedSource.pluginRootPath,
            ...(params.signal ? { signal: params.signal } : {}),
          });
          if (!tests.ok) {
            return { ok: false, diagnostics: tests.diagnostics.map((diagnostic) => createDiagnostic(diagnostic.message)) };
          }
          testStatus = 'passed';
        }
        let sdkVersion: string | null = null;
        try {
          const sdkPackage: unknown = JSON.parse(await readFile(join(resolvedSource.pluginRootPath, 'node_modules', PLUGIN_SDK_PACKAGE_NAME, 'package.json'), 'utf8'));
          if (isRecord(sdkPackage) && typeof sdkPackage.version === 'string') sdkVersion = sdkPackage.version;
        } catch {
          // Descriptor-only packages need no SDK runtime dependency.
        }
        publicationChecks = { tests: { status: testStatus }, sdkVersion };
      }
      const archiveLimits: PortableArchiveLimits = params.archiveLimits
        ? { ...DEFAULT_PORTABLE_ARCHIVE_LIMITS, ...params.archiveLimits }
        : DEFAULT_PORTABLE_ARCHIVE_LIMITS;
      let stagedEntries: StagedArchiveEntries;
      try {
        stagedEntries = await collectStagedArchiveEntries(stagingDir, archiveLimits, params.signal);
      } catch (cause) {
        const rejection = rejectPortableArchiveCause(cause, params.signal);
        throw new Error(`Packed npm candidate rejected (${rejection.code}): ${rejection.message}`);
      }
      const stagedArchivePath = join(stagingDir, '.archive.tgz');
      let packedArchive: Awaited<ReturnType<typeof createStagedTarArchiveWithInventory>>;
      try {
        packedArchive = await createStagedTarArchiveWithInventory({
          stagingDir,
          archiveOutputPath: stagedArchivePath,
          stagedEntries,
          limits: archiveLimits,
          deterministicMtime: Boolean(params.publication),
          signal: params.signal,
        });
      } catch (cause) {
        if (cause instanceof PortableArchiveError || params.signal?.aborted) {
          const rejection = rejectPortableArchiveCause(cause, params.signal);
          throw new Error(`Packed npm candidate rejected (${rejection.code}): ${rejection.message}`);
        }
        throw cause;
      }
      const validated = await validateStagedNpmCompatiblePluginTree({
        rootPath: stagedRoot,
        inventory: packedArchive.inventory,
        expectedPackage: {
          name: packageContract.name,
          version: packageContract.version,
        },
        signal: params.signal,
      });
      if (!validated.ok) {
        throw new Error(`Packed npm candidate rejected (${validated.rejection.code}): ${validated.rejection.message}`);
      }
      params.signal?.throwIfAborted();
      archiveSizeBytes = packedArchive.archiveSizeBytes;
      if (
        archiveLimits.maxCompressionRatio !== null
        && archiveSizeBytes > 0
        && packedArchive.expandedBytes / archiveSizeBytes > archiveLimits.maxCompressionRatio
      ) {
        const rejection = rejectPortableArchiveCause(
          new PortableArchiveError('archive_limit_compression_ratio', 'Archive exceeds compression-ratio limit'),
          params.signal,
        );
        throw new Error(`Packed npm candidate rejected (${rejection.code}): ${rejection.message}`);
      }
      await rename(stagedArchivePath, resolvedArchivePath);
      archiveDigest = packedArchive.archiveDigest;
    } catch (error) {
      await rm(resolvedArchivePath, { force: true }).catch(() => undefined);
      return {
        ok: false,
        diagnostics: [
          createDiagnostic(error instanceof Error ? error.message : 'Plugin pack failed'),
        ],
      };
    } finally {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    }

    await writeFile(digestPath, `${archiveDigest}  ${basename(resolvedArchivePath)}\n`, 'utf8');
    const manifestPath = join(
      operation.originalRootPath,
      relative(operation.operationRootPath, resolvedSource.manifestPath),
    );

    return {
      ok: true,
      pluginId: resolvedSource.manifest.id,
      title: resolvePluginLocalizedStringV2Text(resolvedSource.manifest.displayName),
      version: resolvedSource.manifest.version,
      packageRootPath: operation.originalRootPath,
      manifestPath,
      manifest: resolvedSource.manifest,
      archivePath: resolvedArchivePath,
      archiveDigest,
      archiveIntegrity: archiveSha256IntegrityFromDigest(archiveDigest),
      digestPath,
      archiveSizeBytes,
      ...(publicationChecks ? { publicationChecks: {
        ...publicationChecks,
        validation: { status: 'passed' as const },
        build: { status: resolvedSource.authorEntryPath !== null ? 'passed' as const : 'not_configured' as const },
      } } : {}),
    };
  } finally {
    await operation.cleanup().catch(() => undefined);
  }
}
