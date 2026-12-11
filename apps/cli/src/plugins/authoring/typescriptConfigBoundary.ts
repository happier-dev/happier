import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import type { TsconfigRaw } from 'esbuild';
import type ts from 'typescript';
import { isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';
import { realpathNearestExistingAncestor } from '@/utils/path/physicalAncestorPath';

function formatConfigDiagnostics(diagnostics: readonly ts.Diagnostic[], api: typeof ts): string {
  return diagnostics.map((diagnostic) => api.flattenDiagnosticMessageText(diagnostic.messageText, ' ')).join('; ');
}

async function assertConfigPathContained(params: Readonly<{
  packageRoot: string;
  label: string;
  targetPath: string;
}>): Promise<void> {
  const physicalAncestor = await realpathNearestExistingAncestor(resolve(params.targetPath));
  if (!isCanonicalAbsolutePathInsideRoot(params.packageRoot, physicalAncestor)) {
    throw new Error(
      `Plugin author TypeScript config ${params.label} resolves outside the physical package root`,
    );
  }
}

async function assertAliasTreeContained(params: Readonly<{
  packageRoot: string;
  pattern: string;
  target: string;
  targetRootPath: string;
}>): Promise<void> {
  let rootStats: Awaited<ReturnType<typeof lstat>>;
  try {
    rootStats = await lstat(params.targetRootPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return;
    throw error;
  }

  const rootPhysicalPath = await realpath(params.targetRootPath);
  if (!isCanonicalAbsolutePathInsideRoot(params.packageRoot, rootPhysicalPath)) {
    throw new Error(
      `Plugin author TypeScript config paths['${params.pattern}'] target '${params.target}' resolves outside the physical package root`,
    );
  }
  const rootPhysicalStats = rootStats.isSymbolicLink() ? await stat(rootPhysicalPath) : rootStats;
  if (!rootPhysicalStats.isDirectory()) return;

  const visitedDirectories = new Set<string>();

  // Walking from a verified physical directory via `readdir(..., { withFileTypes: true })`
  // guarantees regular files and non-symlink subdirectories stay inside `packageRoot`
  // without O(files) lstat/realpath syscalls; symlinks and unknown dirents are still resolved.
  const scanPhysicalDirectory = async (physicalDir: string): Promise<void> => {
    if (visitedDirectories.has(physicalDir)) return;
    visitedDirectories.add(physicalDir);
    let entries;
    try {
      entries = await readdir(physicalDir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return;
      throw error;
    }
    const childWork: Promise<void>[] = [];
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i]!;
      if (entry.isFile()) continue;
      const childPath = join(physicalDir, entry.name);
      if (entry.isDirectory()) {
        childWork.push(scanPhysicalDirectory(childPath));
        continue;
      }
      if (entry.isSymbolicLink()) {
        childWork.push((async () => {
          const physicalChild = await realpath(childPath);
          if (!isCanonicalAbsolutePathInsideRoot(params.packageRoot, physicalChild)) {
            throw new Error(
              `Plugin author TypeScript config paths['${params.pattern}'] target '${params.target}' resolves outside the physical package root`,
            );
          }
          const physicalStats = await stat(physicalChild);
          if (physicalStats.isDirectory()) {
            await scanPhysicalDirectory(physicalChild);
          }
        })());
        continue;
      }
      childWork.push((async () => {
        let childStats: Awaited<ReturnType<typeof lstat>>;
        try {
          childStats = await lstat(childPath);
        } catch (error) {
          if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return;
          throw error;
        }
        const physicalChild = await realpath(childPath);
        if (!isCanonicalAbsolutePathInsideRoot(params.packageRoot, physicalChild)) {
          throw new Error(
            `Plugin author TypeScript config paths['${params.pattern}'] target '${params.target}' resolves outside the physical package root`,
          );
        }
        const physicalStats = childStats.isSymbolicLink() ? await stat(physicalChild) : childStats;
        if (physicalStats.isDirectory()) {
          await scanPhysicalDirectory(physicalChild);
        }
      })());
    }
    if (childWork.length > 0) await Promise.all(childWork);
  };

  await scanPhysicalDirectory(rootPhysicalPath);
}

export type PluginAuthorTypeScriptConfigBoundary = Readonly<{
  tsconfigPath: string | null;
  aliases: Readonly<Record<string, string>>;
  bundlerTsconfigRaw: TsconfigRaw;
  /**
   * The package-root-relative directory this author's TypeScript compiler emits
   * JavaScript into, or `null` when the config emits none. Only a declared
   * `outDir` inside the package is reported: without one the compiler writes
   * beside each source file, which no daemon entry has ever been declared to
   * occupy, and an `outDir` outside the package is rejected by containment.
   */
  emitOutputRelativePath: string | null;
}>;

/**
 * The one directory a plugin daemon entry may never occupy: the author's own
 * TypeScript output. Both the compiler and the daemon bundler write whole files
 * there, so a shared path has two producers and the compiler's re-export module
 * silently replaces a self-contained bundle — which still resolves in a source
 * checkout through linked workspaces, and fails only once the plugin is packed.
 */
export function assertPluginDaemonEntryOutsideTypeScriptEmit(params: Readonly<{
  daemonRelativePath: string;
  emitOutputRelativePath: string | null;
}>): void {
  const emitOutputRelativePath = params.emitOutputRelativePath;
  if (emitOutputRelativePath === null) return;
  const daemonRelativePath = params.daemonRelativePath
    .replaceAll('\\', '/')
    .replace(/^\.\//u, '');
  if (
    daemonRelativePath !== emitOutputRelativePath
    && !daemonRelativePath.startsWith(`${emitOutputRelativePath}/`)
  ) return;
  throw new Error(
    `entrypoints.daemon must not resolve inside the TypeScript output directory `
    + `'${emitOutputRelativePath}/': the author TypeScript compiler and the plugin daemon `
    + `bundler would both produce '${daemonRelativePath}', and a compiler emit replaces the `
    + 'daemon bundle with a re-export module',
  );
}

function resolveEmitOutputRelativePath(params: Readonly<{
  packageRoot: string;
  options: ts.CompilerOptions;
}>): string | null {
  const options = params.options;
  if (options.noEmit === true || options.emitDeclarationOnly === true) return null;
  const outDir = options.outDir;
  if (typeof outDir !== 'string' || outDir.length === 0) return null;
  const relativeOutDir = relative(params.packageRoot, resolve(outDir));
  if (relativeOutDir.length === 0 || relativeOutDir === '..'
    || relativeOutDir.startsWith(`..${sep}`) || isAbsolute(relativeOutDir)) return null;
  return relativeOutDir.split(sep).join('/');
}

async function findContainedTsconfigPath(packageRoot: string, entryDir: string): Promise<string | null> {
  let current = entryDir;
  for (;;) {
    if (!isCanonicalAbsolutePathInsideRoot(packageRoot, current)) return null;
    const candidate = join(current, 'tsconfig.json');
    try {
      const metadata = await lstat(candidate);
      if (metadata.isFile() || metadata.isSymbolicLink()) return candidate;
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw error;
    }
    if (current === packageRoot) return null;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

export async function resolvePluginAuthorTypeScriptConfigBoundary(params: Readonly<{
  packageRootPath: string;
  entryPath: string;
}>): Promise<PluginAuthorTypeScriptConfigBoundary> {
  const packageRoot = await realpath(resolve(params.packageRootPath));
  const entryPath = await realpath(resolve(params.entryPath));
  // Avoid loading the ~10 MB TypeScript compiler when no tsconfig.json exists inside the package root.
  const configPath = await findContainedTsconfigPath(packageRoot, dirname(entryPath));
  if (!configPath || !isCanonicalAbsolutePathInsideRoot(packageRoot, resolve(configPath))) {
    return Object.freeze({
      tsconfigPath: null,
      aliases: Object.freeze({}),
      bundlerTsconfigRaw: Object.freeze({}),
      emitOutputRelativePath: null,
    });
  }
  const { default: ts } = await import('typescript');
  const physicalConfigPath = await realpath(configPath);
  if (!isCanonicalAbsolutePathInsideRoot(packageRoot, physicalConfigPath)) {
    throw new Error('Plugin author TypeScript config file resolves outside the physical package root');
  }

  const rootConfig = ts.readConfigFile(physicalConfigPath, ts.sys.readFile);
  if (rootConfig.error) {
    throw new Error(
      `Plugin author TypeScript config is invalid: ${formatConfigDiagnostics([rootConfig.error], ts)}`,
    );
  }

  const unrecoverableDiagnostics: ts.Diagnostic[] = [];
  // We consume only compilerOptions and extends provenance, never parsed.fileNames;
  // suppressing readDirectory avoids recursively scanning the entire package directory tree.
  const parsed = ts.getParsedCommandLineOfConfigFile(physicalConfigPath, {}, {
    ...ts.sys,
    readDirectory: () => [],
    onUnRecoverableConfigFileDiagnostic(diagnostic) {
      unrecoverableDiagnostics.push(diagnostic);
    },
  });
  const configErrors = [
    ...unrecoverableDiagnostics,
    ...(parsed?.errors ?? []),
  ].filter((diagnostic) => (
    diagnostic.category === ts.DiagnosticCategory.Error
    && diagnostic.code !== 18002
    && diagnostic.code !== 18003
  ));
  if (!parsed || configErrors.length > 0) {
    const detail = formatConfigDiagnostics(configErrors, ts) || 'configuration could not be parsed';
    throw new Error(`Plugin author TypeScript config is invalid: ${detail}`);
  }

  const configSourceFile = (parsed.options as ts.CompilerOptions & Readonly<{
    configFile?: ts.TsConfigSourceFile;
  }>).configFile;
  const rootDeclaresExtends = typeof rootConfig.config?.extends === 'string'
    || Array.isArray(rootConfig.config?.extends);
  const extendedSourceFiles = configSourceFile?.extendedSourceFiles;
  if (rootDeclaresExtends && !extendedSourceFiles) {
    throw new Error('Plugin author TypeScript config extends chain could not be verified');
  }
  if (extendedSourceFiles && extendedSourceFiles.length > 0) {
    await Promise.all(extendedSourceFiles.map(async (extendedSourceFile) => {
      const physicalExtendedSourceFile = await realpath(resolve(extendedSourceFile));
      if (!isCanonicalAbsolutePathInsideRoot(packageRoot, physicalExtendedSourceFile)) {
        throw new Error('Plugin author TypeScript config extends chain resolves outside the physical package root');
      }
    }));
  }

  if (parsed.options.baseUrl) {
    await assertConfigPathContained({
      packageRoot,
      label: 'baseUrl',
      targetPath: parsed.options.baseUrl,
    });
  }

  const pathsBasePath = parsed.options.baseUrl
    ?? (typeof parsed.options.pathsBasePath === 'string'
      ? parsed.options.pathsBasePath
      : dirname(physicalConfigPath));
  const aliases: Record<string, string> = {};
  const bundlerPaths: Record<string, string[]> = {};
  const checkedAliasRoots = new Set<string>();
  for (const [pattern, targets] of Object.entries(parsed.options.paths ?? {})) {
    if (targets.length !== 1) {
      throw new Error(
        `Plugin author TypeScript config paths['${pattern}'] must declare exactly one target`,
      );
    }
    const [target] = targets;
    const wildcardIndex = target.indexOf('*');
    const staticPrefix = wildcardIndex === -1 ? target : target.slice(0, wildcardIndex);
    if (wildcardIndex !== -1 && !staticPrefix.endsWith('/') && !staticPrefix.endsWith('\\')) {
      throw new Error(
        `Plugin author TypeScript config paths['${pattern}'] target '${target}' has an unsafe wildcard root that can resolve outside the physical package root`,
      );
    }
    if (!pattern.endsWith('/*')
      || pattern.indexOf('*') !== pattern.length - 1
      || !target.endsWith('/*')
      || target.indexOf('*') !== target.length - 1) {
      throw new Error(
        `Plugin author TypeScript config paths['${pattern}'] must use one terminal '/*' mapping supported by author evaluation`,
      );
    }
    const targetRootPath = resolve(pathsBasePath, staticPrefix || '.');
    if (!checkedAliasRoots.has(targetRootPath)) {
      await assertConfigPathContained({
        packageRoot,
        label: `paths['${pattern}'] target '${target}'`,
        targetPath: targetRootPath,
      });
      await assertAliasTreeContained({
        packageRoot,
        pattern,
        target,
        targetRootPath,
      });
      checkedAliasRoots.add(targetRootPath);
    }
    const absoluteTarget = resolve(pathsBasePath, target);
    aliases[pattern.slice(0, -1)] = absoluteTarget.slice(0, -1);
    bundlerPaths[pattern] = [absoluteTarget];
  }
  const bundlerTsconfigRaw: TsconfigRaw = Object.keys(bundlerPaths).length > 0
    ? { compilerOptions: { paths: bundlerPaths } }
    : {};
  return Object.freeze({
    tsconfigPath: physicalConfigPath,
    aliases: Object.freeze(aliases),
    bundlerTsconfigRaw: Object.freeze(bundlerTsconfigRaw),
    emitOutputRelativePath: resolveEmitOutputRelativePath({
      packageRoot,
      options: parsed.options,
    }),
  });
}
