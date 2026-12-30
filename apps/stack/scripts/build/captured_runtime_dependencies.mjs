import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, symlinkSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { collectExternalRuntimeDependencies, copyDirDereferenceContainedSync, resolveInstalledRuntimePackage } from '../../../../packages/cli-common/workspaceRuntimeDependencies.mjs';
import { CLI_OPTIONAL_NODE_RUNTIME_ENTRYPOINTS } from '../../../../packages/cli-common/cliRuntimeSidecars.mjs';
import { packageNameOfSpecifier } from '../../../../packages/cli-common/sourceRuntimeEntries.mjs';
import { removeOwnedDirectorySync } from '../utils/fs/fs.mjs';
import { readSourceRuntimeDependencyIdentity } from './source_author_inputs.mjs';
import { cloneTree } from './source_revision_install.mjs';

async function linkRetainedDependencyTree({ retainedRuntime, captureIdentity, target, signal }) {
  const retained = retainedRuntime?.runtimeDependencyClosure;
  if (process.platform === 'win32' || retained?.captureIdentity !== captureIdentity || !retained.captured) return false;
  const source = join(dirname(dirname(retainedRuntime.runtimeDir)), 'runtime-dependencies');
  try {
    const sealed = await lstat(source);
    if (!sealed.isDirectory() || (sealed.mode & 0o222) !== 0) return false;
    // The publication walker skips sealed subtrees, so linked files never
    // enter its per-file content comparison.
    await cloneTree(source, target, { base: source, clone: target, sealDirectories: true, signal });
    return true;
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'EXDEV', 'EMLINK', 'EPERM', 'ENOTSUP'].includes(error.code)) throw error;
    removeOwnedDirectorySync(target);
    console.error(`[source-bundle] phase=runtime-dependency-capture retained-copy reason=${error.code}`);
    return false;
  }
}

/** Capture the same external package graph the source dependency owner inventories.
 * Physical packages are copied once; edges retain peer/version resolution and cycles.
 * All links terminate inside this bundle, including plugin and runner imports. */
export async function captureRuntimeDependencies({ imports, outputDir, sourceRepoDir, manifestPath, retainedRuntime, server = false, signal }) {
  const started = performance.now();
  // Resolution starts in the installation; a revision's own installation holds
  // no sources, so its manifest comes from the capture (`manifestPath`).
  const projectManifestPath = join(sourceRepoDir, 'apps', server ? 'server' : 'cli', 'package.json');
  const dependencies = new Set(collectExternalRuntimeDependencies(
    JSON.parse(readFileSync(manifestPath ?? projectManifestPath, 'utf8')),
  ).map(entry => entry.name));
  // Configured optional runtimes load by file URL, outside the emitted import
  // graph. Retain their installed closure through the same dependency owner.
  const optionalImports = (server ? [
    // Prisma and Sentry resolve these at runtime. Pino loads its development
    // transport by name. None of those loads appear as emitted static imports.
    '@prisma/client', 'prisma', 'prisma-migrate-cli', '@sentry/profiling-node', 'pino-pretty',
  ] : [
    ...Object.values(CLI_OPTIONAL_NODE_RUNTIME_ENTRYPOINTS)
      .map(entry => entry.replace(/^node_modules\//, '')),
    // The native provider, Node relay and recording adapter select these by variable.
    'node-pty', '@homebridge/node-pty-prebuilt-multiarch', 'ffmpeg-static',
  ])
    .filter(entry => dependencies.has(packageNameOfSpecifier(entry)))
    .map(path => ({ path, resolveFrom: projectManifestPath }));
  // Generated Prisma clients carry their own copy of the @prisma/client runtime,
  // so what that runtime requires must also resolve from the bundle's root.
  const generatedClientImports = server && dependencies.has('@prisma/client')
    ? collectExternalRuntimeDependencies(resolveInstalledRuntimePackage({
      packageName: '@prisma/client', resolveFromPackageJsonPath: projectManifestPath,
    }).packageJson).map(({ name }) => ({ path: name, resolveFrom: projectManifestPath }))
    : [];
  imports = [...imports, ...optionalImports, ...generatedClientImports];
  // The migration tool uses a hoisted runtime file outside its declared
  // dependencies. Capture the package selected by the server's layout owner,
  // with the migration CLI itself as the consumer.
  const migrationTool = server && dependencies.has('prisma-migrate-cli')
    ? (await import('../../../server/scripts/prismaInstallLayout.mjs')).resolveServerPrismaMigrationToolLayout({
      serverRoot: dirname(projectManifestPath),
    })
    : null;
  const installedImports = migrationTool
    ? [...imports, { path: migrationTool.proxyStubPath, resolveFrom: migrationTool.cliPackageJsonPath }]
    : imports;
  const dependencyDir = join(outputDir, 'runtime-dependencies');
  const packages = new Map();
  const edges = [];
  const installedIdentity = readSourceRuntimeDependencyIdentity({ imports: installedImports, signal, onPackage({ name, packageDir, resolveFrom }) {
    const physical = realpathSync(packageDir);
    if (!packages.has(physical)) {
      // Native addons resolve sibling libraries relative to their physical package.
      // Keep those siblings together without merging different peer/version graphs.
      const modules = join(dependencyDir, String(packages.size), 'node_modules');
      const target = join(modules, name);
      packages.set(physical, { target, modules });
    }
    edges.push({ name, physical, resolveFrom });
  } });
  // The installed digest supplies the bytes and physical resolution. The roots
  // distinguish emitted specifier changes that still resolve to one package.
  const captureIdentity = createHash('sha256').update(JSON.stringify([
    'runtime-dependencies/v1', sourceRepoDir, installedIdentity,
    installedImports.map(({ path, resolveFrom }) => JSON.stringify([path, resolveFrom])).sort(),
  ])).digest('hex');
  const reused = packages.size > 0 && await linkRetainedDependencyTree({
    retainedRuntime, captureIdentity, target: dependencyDir, signal,
  });
  if (!reused) for (const [source, { target }] of packages) {
    signal?.throwIfAborted();
    copyDirDereferenceContainedSync({ sourceDir: source, destDir: target, dereferenceRootDir: sourceRepoDir,
      shouldCopyPath: path => path === source || !relative(source, path).split(/[\\/]/).includes('node_modules') });
  }
  const linked = new Set();
  const packageFiles = new Set();
  for (const { name, physical, resolveFrom } of edges) {
    const parent = packages.get(realpathSync(dirname(resolveFrom)));
    const link = join(parent?.modules ?? join(outputDir, 'node_modules'), name);
    if (server) packageFiles.add(relative(outputDir, join(link, 'package.json')));
    if (reused && parent) continue; // Internal edges are already in the cloned tree.
    const target = packages.get(physical).target;
    if (link === target) continue;
    if (linked.has(link)) continue;
    linked.add(link);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(process.platform === 'win32' ? target : relative(dirname(link), target), link,
      process.platform === 'win32' ? 'junction' : 'dir');
  }
  const capturedImports = imports.map(item => ({ ...item, resolveFrom: join(outputDir, 'package.json') }));
  if (migrationTool) {
    const cli = packages.get(realpathSync(migrationTool.cliPackageDir)).target;
    capturedImports.push({ path: basename(migrationTool.nodeFetchNativeDir), resolveFrom: join(cli, 'package.json') });
  }
  const identity = reused ? retainedRuntime.runtimeDependencyClosure.identity
    : readSourceRuntimeDependencyIdentity({ imports: capturedImports, identityPathFor: path => relative(outputDir, path), signal });
  console.log(`[source-bundle] phase=runtime-dependency-capture elapsedMs=${Math.round(performance.now() - started)} packages=${packages.size} status=${reused ? 'linked' : 'copied'}`);
  return { imports: capturedImports, identity, captureIdentity, captured: true,
    ...(server ? { packageFiles: [...packageFiles].sort() } : {}) };
}
