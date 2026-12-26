import { lstat, readFile, stat, utimes } from 'node:fs/promises';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listBundledPluginUiArtifactExports, PLUGIN_UI_DIST_DIRECTORY, WORKSPACE_PACKAGE_BUILD_INPUT_RECORD } from '../../../packages/cli-common/packageBuildOutputTargets.mjs';
import { readJsonIfExists } from '../../stack/scripts/utils/fs/json.mjs';
import { isWorkspaceBuildInputIgnoredPath, isWorkspaceBuildSourcePath } from '../../stack/scripts/utils/fs/workspaceBuildInputs.mjs';
import { readIndexedBundledDeclarationManifest } from '../src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { pluginPackageNameToPackageId, readBundledPluginPackages } from './build-owned/bundledPluginMembership.ts';
import { bundledPluginManifestAssetRelativePath } from './build-owned/bundledPlugins/manifestAssetPath.mjs';

const compilerRepo = fileURLToPath(new URL('../../../', import.meta.url));

async function sourceCliUiPackages({ repoRoot, workspaceNames, pluginFailures = [], changedOnly = false }) {
  const excluded = new Set(pluginFailures.map(failure => failure.packageName));
  const members = workspaceNames
    ? await Promise.all(workspaceNames.filter(name => name.startsWith('plugins-')).map(async workspaceName => {
      const name = `@happier-dev/${workspaceName}`;
      if (excluded.has(name)) return { name, packageJson: null };
      const path = resolve(repoRoot, 'packages/plugins', pluginPackageNameToPackageId(name), 'package.json');
      const packageJson = changedOnly ? await readJsonIfExists(path) : JSON.parse(await readFile(path, 'utf8'));
      return { name, packageJson };
    }))
    : readBundledPluginPackages(repoRoot, { requireManifestSource: false, includeMissingPackageJson: changedOnly });
  const packages = await Promise.all(members.map(async ({ name, packageJson }) => {
    if (excluded.has(name)) return null;
    const directory = pluginPackageNameToPackageId(name);
    const root = resolve(repoRoot, 'packages/plugins', directory);
    const output = resolve(root, 'dist', PLUGIN_UI_DIST_DIRECTORY);
    const recordPath = resolve(output, WORKSPACE_PACKAGE_BUILD_INPUT_RECORD);
    if (!listBundledPluginUiArtifactExports(packageJson).length) {
      // If the package manifest disappeared, still let the publisher handle a
      // previously built graph rather than treating the missing input as fresh.
      if (packageJson || !changedOnly || !(await fileDates(recordPath))) return null;
    }
    return {
      directory, root, output, recordPath,
      declaration: resolve(repoRoot, 'apps/cli', bundledPluginManifestAssetRelativePath(directory)),
    };
  }));
  return packages.filter(Boolean);
}

async function readRecordedUiInputs(recordPath) {
  const record = await readJsonIfExists(recordPath);
  return { sourceFiles: record?.sourceInputs?.files ?? [], compilerFiles: record?.compilerInputs?.files ?? [] };
}

async function fileDates(path, inspect = lstat) {
  try {
    return await inspect(path);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}

async function partitionByInputDate({ repoRoot, packages }) {
  // Many graphs share input paths. Observe each path once per preparation.
  const dates = new Map();
  const newestDate = path => {
    if (!dates.has(path)) dates.set(path, fileDates(path).then(async entry => {
      if (!entry) return Infinity;
      const target = entry.isSymbolicLink() ? await fileDates(path, stat) : entry;
      return target ? Math.max(entry.mtimeMs, entry.ctimeMs, target.mtimeMs, target.ctimeMs) : Infinity;
    }));
    return dates.get(path);
  };
  const changed = await Promise.all(packages.map(async ({ root, recordPath, declaration }) => {
    // Use only the record's mtime. Acknowledging a successful check via utimes
    // changes its ctime, which could hide an input edited during the check.
    const [recordDates, { sourceFiles, compilerFiles }] = await Promise.all([
      fileDates(recordPath), readRecordedUiInputs(recordPath),
    ]);
    if (!recordDates || sourceFiles.length === 0) return true;
    const inputs = [
      resolve(root, 'package.json'), declaration, resolve(repoRoot, 'node_modules/.modules.yaml'),
      ...sourceFiles.map(path => resolve(repoRoot, path)),
      ...compilerFiles.map(path => resolve(compilerRepo, path)),
    ];
    return (await Promise.all(inputs.map(newestDate))).some(date => date > recordDates.mtimeMs);
  }));
  return {
    selected: packages.filter((_, index) => changed[index]),
    retainedArtifactOutputDirs: Object.fromEntries(packages.filter((_, index) => !changed[index])
      .map(({ directory, output }) => [directory, output])),
  };
}

/** The daemon loader never visits portable screens. Use the existing compiler
 * publication record for their dependencies, including shared workspace files. */
export async function sourceCliPluginUiInputsReach(repoRoot, changed) {
  const paths = new Set(changed.filter(path => !isWorkspaceBuildInputIgnoredPath(path)));
  if (!paths.size) return false;
  const relativePath = path => relative(repoRoot, path).split(sep).join('/');
  const packages = await sourceCliUiPackages({ repoRoot });
  const matches = await Promise.all(packages.map(async ({ root, declaration, recordPath }) => {
    const packagePath = relativePath(root);
    if (paths.has(relativePath(declaration)) || paths.has(`${packagePath}/package.json`)) return true;
    const { sourceFiles, compilerFiles } = await readRecordedUiInputs(recordPath);
    if ([...sourceFiles, ...compilerFiles].some(path => paths.has(path))) return true;
    // Without a successful graph, an edit of this plugin's source can fix it.
    return sourceFiles.length === 0 && [...paths].some(path => path.startsWith(`${packagePath}/`)
      && isWorkspaceBuildSourcePath(path.slice(packagePath.length + 1)));
  }));
  return matches.includes(true);
}

/** Source CLI locators read workspace package roots. Materialize their graphs
 * from the CLI's own bundled declarations through the shared source compiler.
 * Return per-plugin failures so optional hosts can keep healthy graphs available. */
export async function prepareSourceCliPluginUiArtifacts({ repoRoot, workspaceNames, pluginFailures, inputCacheDir,
  cacheOnly = false, changedOnly = false }) {
  const startedAt = changedOnly ? new Date() : null;
  const packages = await sourceCliUiPackages({ repoRoot, workspaceNames, pluginFailures, changedOnly });
  const { selected, retainedArtifactOutputDirs } = changedOnly
    ? await partitionByInputDate({ repoRoot, packages }) : { selected: packages };
  if (selected.length === 0) return null;
  const plugins = selected.map(({ directory, declaration }) => ({
    directory, loadManifest: () => readIndexedBundledDeclarationManifest(declaration),
  }));
  const artifactOutputDirs = Object.fromEntries(selected.map(({ directory, output }) => [directory, output]));
  await import('../../../packages/cli-common/registerSourceRuntime.mjs');
  const { prepareSourcePluginUiArtifacts } = await import('../../ui/scripts/prepareSourcePluginUiArtifacts.mjs');
  const result = await prepareSourcePluginUiArtifacts({ repoRoot, plugins, artifactOutputDirs, retainedArtifactOutputDirs, inputCacheDir,
    cacheOnly, outputDir: resolve(repoRoot, '.project/tmp/source-cli-plugin-ui') });
  if (startedAt && result) {
    await Promise.all(result.reusedInputRecords.map(async path => {
      const dates = await lstat(path);
      await utimes(path, dates.atime, startedAt);
    }));
  }
  return result;
}

/** Publish retained graphs, or report that at least one graph needs compilation. */
export async function tryReuseSourceCliPluginUiArtifacts(options) {
  return await prepareSourceCliPluginUiArtifacts({ ...options, cacheOnly: true }) !== false;
}
