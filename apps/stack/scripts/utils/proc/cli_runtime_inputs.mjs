import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';

import { readBundledWorkspacePackageNames, resolveInternalWorkspacePackageNameClosure, resolveWorkspaceSourceDir, resolveWorkspaceBundlesFromPackageJson } from '@happier-dev/cli-common/workspaces';
import { isDevRuntimeReloadIgnoredPath, readWatchSourcePath } from '../dev/watchSignature.mjs';
import { forgetCachedFileDigest, readCachedFileDigest } from '../fs/cached_file_digest.mjs';
import { createWorkspaceBuildInputIgnorePath, resolveWorkspaceBuildInputWatchPaths } from '../fs/workspaceBuildInputs.mjs';

export function createHappyCliRuntimeInputIgnorePath({ cliDir, includeShippedFiles = false, excludeGeneratedPluginArtifacts = false }) {
  return createWorkspaceBuildInputIgnorePath(collectHappyCliRuntimePackageDirs({ cliDir }).map(({ dir }) => dir),
    { repoDir: resolve(cliDir, '..', '..'), hostDir: cliDir, includeShippedFiles, excludeGeneratedPluginArtifacts });
}

export function collectHappyCliRuntimePackageDirs({
  cliDir,
  repoRoot = resolve(cliDir, '..', '..'),
}) {
  // Input observation is not publication admission. Watch the complete closure
  // even while a new dependency has not yet joined bundledDependencies.
  const manifest = JSON.parse(readFileSync(join(cliDir, 'package.json'), 'utf8'));
  return resolveInternalWorkspacePackageNameClosure({ repoRoot,
    packageNames: readBundledWorkspacePackageNames(manifest) }).map(packageName => ({
    id: packageName.split('/')[1] ?? packageName,
    dir: resolveWorkspaceSourceDir({ repoRoot, packageName }),
  }));
}

export function resolveHappyCliRuntimeInputGroups({
  cliDir,
  existsSyncImpl = existsSync,
  includeShippedFiles = false,
  excludeGeneratedPluginArtifacts = false,
} = {}) {
  const lexicalCliDir = resolve(cliDir);
  let resolvedCliDir = lexicalCliDir;
  try {
    resolvedCliDir = realpathSync.native(lexicalCliDir);
  } catch {
    // Descriptor construction also supports not-yet-materialized fixture paths.
  }
  const repoRoot = resolve(resolvedCliDir, '..', '..');
  let runtimePackages = [];
  let observeWorkspaceRoot = false;
  try {
    runtimePackages = collectHappyCliRuntimePackageDirs({ cliDir: resolvedCliDir, repoRoot });
  } catch (error) {
    // A partially edited manifest is a build failure, not an observation
    // failure. Keep corrections observable while a retained process serves.
    observeWorkspaceRoot = true;
    console.warn(`[local] CLI input discovery failed; observing workspace corrections. ${error.message}`);
  }
  const groups = [
    {
      id: 'daemon:cli',
      target: 'daemon',
      paths: [
        join(resolvedCliDir, 'src'),
        join(resolvedCliDir, 'bin'),
        join(resolvedCliDir, 'codex'),
        join(resolvedCliDir, 'scripts'),
        join(resolvedCliDir, 'package.json'),
        join(resolvedCliDir, 'tsconfig.json'),
        join(resolvedCliDir, 'tsconfig.build.json'),
        join(resolvedCliDir, 'pkgroll.config.mjs'),
      ],
    },
    {
      id: 'build:workspace',
      target: 'daemon',
      paths: [
        join(repoRoot, 'scripts', 'workspaces'),
        join(repoRoot, 'package.json'),
        join(repoRoot, 'pnpm-lock.yaml'),
        join(repoRoot, 'pnpm-workspace.yaml'),
      ],
    },
    ...runtimePackages.map(({ id, dir }) => ({
      // The matching server descriptor promotes a shared package to both consumers when
      // descriptors are merged; a CLI-only package remains daemon-only.
      id: `shared:${id}`,
      target: 'daemon',
      paths: resolveWorkspaceBuildInputWatchPaths(dir, { existsSyncImpl, includeShippedFiles, excludeGeneratedPluginArtifacts }),
    })),
    ...(observeWorkspaceRoot ? [{ id: 'shared:workspace-observation', target: 'shared', paths: [join(repoRoot, 'packages')] }] : []),
  ];

  return groups
    .map((group) => ({ ...group, paths: group.paths.filter((path) => existsSyncImpl(path)) }))
    .filter((group) => group.paths.length > 0);
}

export function resolveHappyCliRuntimeInputPaths(options) {
  return resolveHappyCliRuntimeInputGroups(options).flatMap((group) => group.paths);
}

export async function readHappyCliRuntimeInputFreshness(cliDir, {
  identityRepoDir = process.env.HAPPIER_STACK_RUNTIME_IDENTITY_REPO_DIR,
  includeShippedFiles = false,
  excludeGeneratedPluginArtifacts = false,
  inputEntries,
} = {}) {
  const repoRoot = resolve(cliDir, '..', '..');
  // Build freshness still validates publication inputs; descriptor discovery
  // must not make that decision before last-green runtime admission.
  resolveWorkspaceBundlesFromPackageJson({ repoRoot, hostPackageDir: cliDir });
  const ignorePath = includeShippedFiles
    ? createHappyCliRuntimeInputIgnorePath({ cliDir, includeShippedFiles, excludeGeneratedPluginArtifacts })
    : isDevRuntimeReloadIgnoredPath;
  let newestMtimeNs = null;
  const fingerprint = createHash('sha256');
  const collect = async (path) => {
    if (ignorePath(path)) return null;
    let fileStat;
    let observation;
    try {
      observation = await readWatchSourcePath(path);
      fileStat = observation?.stats;
      if (!fileStat) return null;
    } catch {
      forgetCachedFileDigest(path);
      return null;
    }
    if (fileStat.isDirectory()) {
      let names;
      try {
        names = [...observation.names].sort((left, right) => left.localeCompare(right));
      } catch {
        return { path, fileStat, observation, nodeType: 'dir', children: null };
      }
      const children = await Promise.all(names.map((name) => collect(join(path, name))));
      return { path, fileStat, observation, nodeType: 'dir', children };
    }
    if (fileStat.isFile()) {
      const digest = await readCachedFileDigest(path, fileStat);
      return { path, fileStat, observation, nodeType: 'file', digest };
    }
    return { path, fileStat, observation, nodeType: 'other' };
  };

  const apply = (node) => {
    if (!node) return;
    const { path, fileStat, observation, nodeType } = node;
    newestMtimeNs = newestMtimeNs === null || fileStat.mtimeNs > newestMtimeNs
      ? fileStat.mtimeNs
      : newestMtimeNs;
    // A dedicated build checkout reads its own bytes, but retains the original
    // producer path labels in the existing fingerprint recipe.
    fingerprint.update(identityRepoDir ? join(identityRepoDir, relative(repoRoot, path)) : path);
    fingerprint.update('\0');
    fingerprint.update(nodeType);
    fingerprint.update('\0');
    const entry = [];
    const append = value => {
      fingerprint.update(value);
      fingerprint.update('\0');
      entry.push(value);
    };
    const record = () => {
      if (inputEntries) inputEntries[relative(repoRoot, path).replaceAll('\\', '/')] = JSON.stringify([nodeType, ...entry]);
    };
    if (nodeType === 'dir') {
      record();
      if (!node.children) return;
      for (const child of node.children) apply(child);
      return;
    }
    append(String(fileStat.size));
    if (nodeType === 'file') {
      append(node.digest);
      record();
      return;
    }
    // Source transfer preserves link contents, not filesystem timestamps.
    // Ordinary development freshness retains its existing metadata behavior.
    if (includeShippedFiles && fileStat.isSymbolicLink()) {
      append(observation.link);
      record();
      return;
    }
    append(String(fileStat.mtimeNs));
    append(String(fileStat.ctimeNs));
    record();
  };

  // Resolving the runtime inputs is a build-configuration decision: it fails
  // when the host package.json is unreadable or its bundled workspace closure is
  // incomplete, and it names the exact package that is missing. Callers render a
  // null result as "must be a non-empty fingerprint", so that error has to reach
  // them. Only the traversal below tolerates failure, because a file removed
  // mid-walk genuinely means the inputs are not currently fingerprintable.
  const inputPaths = resolveHappyCliRuntimeInputPaths({ cliDir, includeShippedFiles, excludeGeneratedPluginArtifacts });
  try {
    const trees = await Promise.all(inputPaths.map((path) => collect(path)));
    for (const tree of trees) apply(tree);
  } catch {
    return null;
  }
  return {
    fingerprint: fingerprint.digest('hex'),
    newestMtimeNs,
  };
}

export function happyCliRuntimeInputFreshnessEqual(left, right) {
  return left?.fingerprint === right?.fingerprint;
}
