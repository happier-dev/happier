import { lstat, realpath } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';

import type {
  ResolvedLocalPathPluginSourceFailure,
  ResolvedLocalPathPluginSourceSuccess,
} from '@/plugins/discovery/sources/localPath';
import { expandHomeDirPath } from '@/utils/path/expandHomeDirPath';
import { readPackageJsonRecord } from './hostSdkResolution';

const SUPPORTED_PLUGIN_AUTHOR_SOURCE_EXTENSIONS = new Set([
  '.ts',
  '.mts',
  '.js',
  '.mjs',
]);

export function isSupportedPluginAuthorSourceExtension(entryPath: string): boolean {
  return SUPPORTED_PLUGIN_AUTHOR_SOURCE_EXTENSIONS.has(
    extname(entryPath).toLowerCase(),
  );
}

export type PluginAuthorSourceEntry = Readonly<{
  kind: 'singleFile' | 'packageRoot';
  locator: string;
  packageRoot: string;
  entryPath: string;
}>;

export type ResolvedPluginAuthoringSource =
  | Readonly<{ ok: true; kind: 'manifest'; source: ResolvedLocalPathPluginSourceSuccess }>
  | Readonly<{ ok: true; kind: 'code'; entry: PluginAuthorSourceEntry }>
  | ResolvedLocalPathPluginSourceFailure;

type PluginAuthorSourceErrorCode =
  | 'plugin_author_source_missing'
  | 'plugin_author_entry_missing'
  | 'plugin_author_entry_ambiguous'
  | 'plugin_author_entry_kind_unsupported'
  | 'plugin_author_module_invalid'
  | 'plugin_author_manifest_invalid';

export class PluginAuthorSourceError extends Error {
  readonly code: PluginAuthorSourceErrorCode;

  constructor(code: PluginAuthorSourceErrorCode, message: string) {
    super(message);
    this.name = 'PluginAuthorSourceError';
    this.code = code;
  }
}

async function regularFileExists(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return false;
    throw error;
  }
}

export function assertAuthorEntryExtension(entryPath: string): void {
  if (isSupportedPluginAuthorSourceExtension(entryPath)) return;
  throw new PluginAuthorSourceError(
    'plugin_author_entry_kind_unsupported',
    `Plugin author entry must be a .ts, .mts, .js, or .mjs daemon module: ${entryPath}`,
  );
}

export async function resolvePluginAuthorSourceEntrypoint(
  locator: string,
): Promise<PluginAuthorSourceEntry> {
  const resolvedLocator = resolve(expandHomeDirPath(locator.trim()));
  let locatorStats: Awaited<ReturnType<typeof lstat>>;
  try {
    locatorStats = await lstat(resolvedLocator);
  } catch (error) {
    throw new PluginAuthorSourceError(
      'plugin_author_source_missing',
      `Plugin author source is unavailable: ${error instanceof Error ? error.message : resolvedLocator}`,
    );
  }

  if (locatorStats.isFile()) {
    const entryPath = await realpath(resolvedLocator);
    assertAuthorEntryExtension(entryPath);
    return Object.freeze({
      kind: 'singleFile',
      locator: entryPath,
      packageRoot: await realpath(dirname(entryPath)),
      entryPath,
    });
  }
  if (!locatorStats.isDirectory()) {
    throw new PluginAuthorSourceError(
      'plugin_author_source_missing',
      `Plugin author source must be a regular file or directory: ${resolvedLocator}`,
    );
  }

  const packageRoot = await realpath(resolvedLocator);
  const srcEntryPath = join(packageRoot, 'src', 'index.ts');
  const rootEntryPath = join(packageRoot, 'index.ts');
  const [hasSrcEntry, hasRootEntry] = await Promise.all([
    regularFileExists(srcEntryPath),
    regularFileExists(rootEntryPath),
  ]);
  if (hasSrcEntry && hasRootEntry) {
    throw new PluginAuthorSourceError(
      'plugin_author_entry_ambiguous',
      `Plugin author source is ambiguous because both src/index.ts and index.ts exist: ${packageRoot}`,
    );
  }
  let entryPath = hasSrcEntry ? srcEntryPath : hasRootEntry ? rootEntryPath : null;
  // Conventional author source wins over a package's built entry. JavaScript
  // packages can select their source explicitly without a development manifest.
  const packageJsonPath = join(packageRoot, 'package.json');
  if (!entryPath && await regularFileExists(packageJsonPath)) {
    let packageJson: Record<string, unknown>;
    try {
      packageJson = readPackageJsonRecord(packageJsonPath, 'The plugin author package manifest');
    } catch {
      throw new PluginAuthorSourceError(
        'plugin_author_manifest_invalid',
        `Expected a readable JSON object in the plugin author package manifest: ${packageJsonPath}`,
      );
    }
    if (typeof packageJson.main === 'string' && packageJson.main.trim()) {
      const declaredEntryPath = resolve(packageRoot, packageJson.main.trim());
      assertAuthorEntryExtension(declaredEntryPath);
      if (await regularFileExists(declaredEntryPath)) entryPath = declaredEntryPath;
    }
  }
  if (!entryPath) {
    throw new PluginAuthorSourceError(
      'plugin_author_entry_missing',
      `Plugin author directory must contain exactly one of src/index.ts or index.ts, or declare an existing .ts, .mts, .js, or .mjs module in package.json main: ${packageRoot}`,
    );
  }
  return Object.freeze({
    kind: 'packageRoot',
    locator: packageRoot,
    packageRoot,
    entryPath: await realpath(entryPath),
  });
}

export async function resolvePluginAuthoringSource(
  locator: string,
): Promise<ResolvedPluginAuthoringSource> {
  const expandedLocator = expandHomeDirPath(String(locator ?? '').trim());
  if (!expandedLocator) {
    const { resolveLocalPathPluginSource } = await import('@/plugins/discovery/sources/localPath');
    const source = await resolveLocalPathPluginSource({ locator, purpose: 'authoring' });
    return source.ok ? { ok: true, kind: 'manifest', source } : source;
  }
  const absoluteLocator = resolve(expandedLocator);
  let metadata: Awaited<ReturnType<typeof lstat>>;
  try {
    metadata = await lstat(absoluteLocator);
  } catch {
    const { resolveLocalPathPluginSource } = await import('@/plugins/discovery/sources/localPath');
    const source = await resolveLocalPathPluginSource({ locator, purpose: 'authoring' });
    return source.ok ? { ok: true, kind: 'manifest', source } : source;
  }

  const isCodeFile = metadata.isFile()
    && isSupportedPluginAuthorSourceExtension(absoluteLocator);
  if (isCodeFile) {
    return {
      ok: true,
      kind: 'code',
      entry: await resolvePluginAuthorSourceEntrypoint(absoluteLocator),
    };
  }
  // Explicit author operations keep the package source authoritative after a
  // build emits its cold manifest projection. Descriptor-only packages and
  // explicit manifest locators still use the static discovery owner below.
  if (metadata.isDirectory()) {
    try {
      return {
        ok: true,
        kind: 'code',
        entry: await resolvePluginAuthorSourceEntrypoint(absoluteLocator),
      };
    } catch (error) {
      if (!(error instanceof PluginAuthorSourceError)) throw error;
      if (error.code === 'plugin_author_manifest_invalid') {
        return { ok: false, diagnostics: [{ code: 'plugin_manifest_invalid', message: error.message }] };
      }
      if (error.code !== 'plugin_author_entry_missing') throw error;
    }
  }

  const { resolveLocalPathPluginSource } = await import('@/plugins/discovery/sources/localPath');
  const source = await resolveLocalPathPluginSource({ locator: absoluteLocator, purpose: 'authoring' });
  return source.ok ? { ok: true, kind: 'manifest', source } : source;
}
