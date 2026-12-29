import {
  constants,
  cpSync,
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import semver from 'semver';

const PACKAGE_NAME_SEGMENT_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/u;
const PREPUBLICATION_AUTHOR_PACKAGE_VERSION = '0.0.0';

export function isInternalWorkspacePackageName(packageName) {
  return packageName.startsWith('@happier-dev/');
}

export function isCanonicalWorkspacePackageLink({ srcDir, destDir }) {
  return existsSync(destDir) && realpathSync(destDir) === realpathSync(srcDir);
}

export function collectInternalRuntimeWorkspaceDepNames(packageJson) {
  const result = new Set();
  for (const deps of [packageJson?.dependencies, packageJson?.optionalDependencies]) {
    if (!deps || typeof deps !== 'object') continue;
    for (const name of Object.keys(deps)) {
      if (isInternalWorkspacePackageName(name)) result.add(name);
    }
  }
  return [...result].sort((left, right) => left.localeCompare(right));
}

export function resolveWorkspaceSourceDir({ repoRoot, packageName: rawPackageName }) {
  const packageName = String(rawPackageName ?? '').trim();
  const workspaceName = packageName.split('/').at(-1);
  if (!workspaceName) {
    throw new Error(`Unable to resolve workspace name from bundled dependency: ${packageName}`);
  }
  const pluginPrefix = '@happier-dev/plugins-';
  if (packageName.startsWith(pluginPrefix)) {
    return resolve(repoRoot, 'packages', 'plugins', packageName.slice(pluginPrefix.length));
  }
  return resolve(repoRoot, 'packages', workspaceName);
}

export function resolveInternalWorkspacePackageNameClosure({ repoRoot, packageNames }) {
  const emitted = new Set();
  const visiting = new Set();
  const orderedPackageNames = [];
  const visit = packageName => {
    const normalizedName = String(packageName ?? '').trim();
    if (!isInternalWorkspacePackageName(normalizedName) || emitted.has(normalizedName)) return;
    // Keep invalid publication cycles finite so the existing missing-closure
    // diagnostic remains actionable.
    if (visiting.has(normalizedName)) return;
    visiting.add(normalizedName);
    const sourcePackageJsonPath = resolve(resolveWorkspaceSourceDir({ repoRoot, packageName: normalizedName }), 'package.json');
    if (existsSync(sourcePackageJsonPath)) {
      const sourcePackageJson = JSON.parse(readFileSync(sourcePackageJsonPath, 'utf8'));
      for (const dependencyName of collectInternalRuntimeWorkspaceDepNames(sourcePackageJson)) visit(dependencyName);
    }
    visiting.delete(normalizedName);
    emitted.add(normalizedName);
    orderedPackageNames.push(normalizedName);
  };
  for (const packageName of [...packageNames].sort((left, right) => left.localeCompare(right))) visit(packageName);
  return orderedPackageNames;
}

export function isPrepublicationAuthorPackage(rawPackageJson) {
  const happier = rawPackageJson?.happier;
  const publicSdkRelease = happier?.publicSdkRelease;
  return (
    !!happier
    && typeof happier === 'object'
    && !Array.isArray(happier)
    && Object.keys(happier).length === 1
    && Object.prototype.hasOwnProperty.call(happier, 'publicSdkRelease')
    && !!publicSdkRelease
    && typeof publicSdkRelease === 'object'
    && !Array.isArray(publicSdkRelease)
    && publicSdkRelease.posture === 'developer_preview'
  );
}

/**
 * Public SDK API-governance records that are generated on demand and never
 * committed. The npm publication gate excludes them. Runtime bundles also
 * filter them from older package inventories, and the binary artifact finalizer
 * strips any copies. These paths share this list.
 * `capability-matrix.json` and `API.md` are committed runtime/author assets and
 * are deliberately absent.
 */
export const PUBLIC_SDK_GENERATED_GOVERNANCE_RECORDS = Object.freeze({
  '@happier-dev/plugin-sdk': Object.freeze(['api-declarations.md', 'api-surface.json']),
  '@happier-dev/plugin-ui': Object.freeze(['api-declarations.md', 'api-surface.json']),
  '@happier-dev/sdk': Object.freeze(['api-declarations.md', 'api-surface.json']),
});

export function isPublicSdkGeneratedGovernanceRecord(packageName, relativePath) {
  if (typeof packageName !== 'string') return false;
  return PUBLIC_SDK_GENERATED_GOVERNANCE_RECORDS[packageName]?.includes(relativePath) === true;
}

export function collectWorkspacePackageDeclaredFileEntries(rawPackageJson) {
  if (rawPackageJson?.files === undefined) return [];
  if (!Array.isArray(rawPackageJson.files) || rawPackageJson.files.some((entry) => typeof entry !== 'string')) {
    throw new Error('Bundled workspace package files must be an array of relative paths or patterns');
  }
  return [...new Set(rawPackageJson.files)].filter((entry) => {
    if (
      !entry
      || entry.includes('\\')
      || entry.startsWith('/')
      || entry.split('/').some((segment) => !segment || segment === '.' || segment === '..')
      || (isPrepublicationAuthorPackage(rawPackageJson) && /[*?{}[\]]/u.test(entry))
    ) {
      throw new Error(`Bundled workspace package file must be an exact relative path: '${entry}'`);
    }
    return entry !== 'package.json'
      && entry !== 'dist'
      && !entry.startsWith('dist/')
      && !isPublicSdkGeneratedGovernanceRecord(rawPackageJson.name, entry);
  });
}

/** Resolve the package-owned files declaration for both workspace and native payload staging. */
export function resolveWorkspacePackageDeclaredFileEntries(packageDir, relativePrefix) {
  const entries = collectWorkspacePackageDeclaredFileEntries(readJson(resolve(packageDir, 'package.json')));
  return [...new Set(entries
    .filter((entry) => !relativePrefix || entry === relativePrefix || entry.startsWith(`${relativePrefix}/`))
    .flatMap((entry) => {
      if (!/[*?{}[\]]/u.test(entry)) return [entry];
      const matches = fs.globSync(entry, { cwd: packageDir }).sort();
      // Keep missing declarations visible: publication rejects them, while
      // health/identity readers retain their existing missing-input behavior.
      return matches.length > 0 ? matches : [entry];
    }))];
}

/** Select declared packages supplied by the host's prepublication author closure. */
export function collectBundledPrepublicationAuthorPackageNames(packageJson) {
  if (!packageJson || typeof packageJson !== 'object' || Array.isArray(packageJson)) return [];
  const requested = new Set();
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    const dependencies = packageJson[field];
    if (!dependencies || typeof dependencies !== 'object' || Array.isArray(dependencies)) continue;
    for (const [packageName, specifier] of Object.entries(dependencies)) {
      if (packageName.startsWith('@happier-dev/')
        && typeof specifier === 'string'
        && semver.satisfies(PREPUBLICATION_AUTHOR_PACKAGE_VERSION, specifier.trim())) {
        requested.add(packageName);
      }
    }
  }
  return [...requested].sort((left, right) => left.localeCompare(right));
}

// Bundled copies publish compiled runtime inputs. Authored workspace source
// conditions belong to the source resolver, never to a partial installed tree.
export function omitWorkspaceSourceCondition(value) {
  if (Array.isArray(value)) return value.map(omitWorkspaceSourceCondition);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([condition]) => condition !== 'happier-source')
    .map(([condition, target]) => [condition, omitWorkspaceSourceCondition(target)]));
}

export function parsePackageNameSegments(packageName) {
  const normalizedPackageName = String(packageName ?? '').trim();
  const segments = normalizedPackageName.split('/');
  const valid = (
    (
      segments.length === 1
      && PACKAGE_NAME_SEGMENT_PATTERN.test(segments[0])
    )
    || (
      segments.length === 2
      && segments[0].startsWith('@')
      && PACKAGE_NAME_SEGMENT_PATTERN.test(segments[0].slice(1))
      && PACKAGE_NAME_SEGMENT_PATTERN.test(segments[1])
    )
  )
    && segments.every((segment) => segment !== '.' && segment !== '..')
    && !normalizedPackageName.includes('\\')
    && !normalizedPackageName.includes('%');
  if (!valid) {
    throw new Error(
      `Invalid package dependency name: ${normalizedPackageName || '<empty>'}`,
    );
  }
  return segments;
}

function sleepSync(ms) {
  if (!ms || ms <= 0) return;
  const buffer = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(buffer), 0, 0, ms);
}

function isMissingPathError(error) {
  return error?.code === 'ENOENT';
}

function isRetryableRenameError(error) {
  return (
    error?.code === 'ENOTEMPTY'
    || error?.code === 'EBUSY'
    || error?.code === 'EPERM'
    || error?.code === 'EACCES'
  );
}

function removePathSync(path, remove) {
  remove(path, { recursive: true, force: true });
}

function renameLivePathWithRetry({
  sourcePath,
  targetPath,
  rename,
  retries = 5,
  delayMs = 25,
}) {
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      rename(sourcePath, targetPath);
      return;
    } catch (error) {
      if (!isRetryableRenameError(error) || attempt === retries) throw error;
      sleepSync(delayMs);
    }
  }
}

function fileContentsMatch(leftPath, rightPath) {
  try {
    const leftStats = statSync(leftPath);
    const rightStats = statSync(rightPath);
    return (
      leftStats.isFile()
      && rightStats.isFile()
      && leftStats.size === rightStats.size
      && readFileSync(leftPath).equals(readFileSync(rightPath))
    );
  } catch {
    return false;
  }
}

function recordLivePathForRollbackSync({
  livePath,
  liveStats,
  rollbackDir,
  rollbackEntries,
  mkdir,
  rename,
}) {
  const backupPath = liveStats
    ? resolve(rollbackDir, `entry-${rollbackEntries.length}`)
    : null;
  if (backupPath) {
    mkdir(dirname(backupPath), { recursive: true });
    if (liveStats.isSymbolicLink()) {
      // Move the link itself so dangling targets and Windows junctions keep
      // their exact filesystem identity without copying or following them.
      renameLivePathWithRetry({ sourcePath: livePath, targetPath: backupPath, rename });
    } else if (liveStats.isFile()) {
      try {
        linkSync(livePath, backupPath);
      } catch {
        copyFileSync(livePath, backupPath);
      }
    } else {
      cpSync(livePath, backupPath, {
        recursive: true,
        dereference: false,
        verbatimSymlinks: true,
      });
    }
  }

  const entry = { livePath, backupPath, mutated: liveStats?.isSymbolicLink() ?? false };
  rollbackEntries.push(entry);
  return entry;
}

function rollbackLiveDirectoryReconciliationSync({
  rollbackEntries,
  exists,
  mkdir,
  rename,
  remove,
}) {
  for (let index = rollbackEntries.length - 1; index >= 0; index -= 1) {
    const entry = rollbackEntries[index];
    if (!entry.mutated) continue;
    removePathSync(entry.livePath, remove);
    if (!entry.backupPath || !exists(entry.backupPath)) continue;
    mkdir(dirname(entry.livePath), { recursive: true });
    renameLivePathWithRetry({
      sourcePath: entry.backupPath,
      targetPath: entry.livePath,
      rename,
    });
  }
}

function reconcileStagedDirectoryIntoLiveDirectorySync({
  stagedDir,
  liveDir,
  rollbackDir,
  rollbackEntries,
  exists,
  lstat,
  mkdir,
  readDir,
  rename,
  remove,
  pruneStale,
  retainUnstagedPaths,
  relativeDir = '',
  deferredRemovals,
}) {
  const pendingRemovals = deferredRemovals ?? [];
  const ownsDeferredRemovals = deferredRemovals === undefined;
  mkdir(liveDir, { recursive: true });

  const stagedEntries = readDir(stagedDir).sort((left, right) => {
    if (left.name === 'package.json') return 1;
    if (right.name === 'package.json') return -1;
    return left.name.localeCompare(right.name);
  });
  const stagedNames = new Set(stagedEntries.map((entry) => entry.name));

  for (const entry of stagedEntries) {
    const stagedPath = resolve(stagedDir, entry.name);
    const livePath = resolve(liveDir, entry.name);
    let liveStats = null;
    if (exists(livePath)) {
      try {
        liveStats = lstat(livePath);
      } catch (error) {
        if (!isMissingPathError(error)) throw error;
      }
    }

    if (entry.isDirectory()) {
      if (liveStats?.isDirectory()) {
        reconcileStagedDirectoryIntoLiveDirectorySync({
          stagedDir: stagedPath,
          liveDir: livePath,
          rollbackDir,
          rollbackEntries,
          exists,
          lstat,
          mkdir,
          readDir,
          rename,
          remove,
          pruneStale,
          retainUnstagedPaths,
          relativeDir: relativeDir ? `${relativeDir}/${entry.name}` : entry.name,
          deferredRemovals: pendingRemovals,
        });
        continue;
      }

      const rollbackEntry = recordLivePathForRollbackSync({
        livePath,
        liveStats,
        rollbackDir,
        rollbackEntries,
        mkdir,
        rename,
      });
      if (liveStats) {
        rollbackEntry.mutated = true;
        removePathSync(livePath, remove);
      }
      renameLivePathWithRetry({
        sourcePath: stagedPath,
        targetPath: livePath,
        rename,
      });
      rollbackEntry.mutated = true;
      continue;
    }

    if (entry.isFile() && liveStats?.isFile() && fileContentsMatch(stagedPath, livePath)) {
      removePathSync(stagedPath, remove);
      continue;
    }

    const rollbackEntry = recordLivePathForRollbackSync({
      livePath,
      liveStats,
      rollbackDir,
      rollbackEntries,
      mkdir,
      rename,
    });
    if (liveStats?.isDirectory()) {
      rollbackEntry.mutated = true;
      removePathSync(livePath, remove);
    }
    renameLivePathWithRetry({
      sourcePath: stagedPath,
      targetPath: livePath,
      rename,
    });
    rollbackEntry.mutated = true;
  }

  if (pruneStale) {
    const collectRetired = (directory, prefix, staged = new Set()) => {
      for (const entry of readDir(directory)) {
        const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (staged.has(entry.name) || retainUnstagedPaths.has(relativePath)) continue;
        const path = resolve(directory, entry.name);
        if (typeof pruneStale !== 'function' || pruneStale(relativePath, entry)) {
          pendingRemovals.push(path);
        } else if (entry.isDirectory()) {
          collectRetired(path, relativePath);
        }
      }
    };
    collectRetired(liveDir, relativeDir, stagedNames);
  }

  if (ownsDeferredRemovals) {
    for (const stalePath of pendingRemovals) {
      let staleStats = null;
      if (exists(stalePath)) {
        try {
          staleStats = lstat(stalePath);
        } catch (error) {
          if (!isMissingPathError(error)) throw error;
        }
      }
      const rollbackEntry = recordLivePathForRollbackSync({
        livePath: stalePath,
        liveStats: staleStats,
        rollbackDir,
        rollbackEntries,
        mkdir,
        rename,
      });
      rollbackEntry.mutated = true;
      removePathSync(stalePath, remove);
    }
  }
}

/**
 * `retainUnstagedPaths` names live paths (relative, `/`-separated) another
 * producer owns: pruning leaves them in place when the staged tree lacks them.
 * A pruneStale predicate selects which un-staged entries are retired; unmatched
 * directories are walked so a caller can prune their files independently.
 */
export function publishStagedDirectoryMountedSync({
  stagedDir,
  liveDir,
  rollbackDir,
  pruneStale = false,
  retainUnstagedPaths = [],
  fsOps = {},
}) {
  const lstat = fsOps.lstatSync ?? lstatSync;
  const exists = fsOps.existsSync ?? (path => lstat(path, { throwIfNoEntry: false }) !== undefined);
  const mkdir = fsOps.mkdirSync ?? mkdirSync;
  const readDir =
    fsOps.readdirSync ?? ((path) => readdirSync(path, { withFileTypes: true }));
  const rename = fsOps.renameSync ?? renameSync;
  const remove = fsOps.rmSync ?? rmSync;
  const rollbackEntries = [];
  let rollbackFailed = false;

  try {
    let liveStats = null;
    try {
      liveStats = lstat(liveDir);
    } catch (error) {
      if (!isMissingPathError(error)) throw error;
    }
    // Only physical consumer directories are mounted. A workspace link points
    // at producer inputs; publishing through it would rewrite that producer.
    if (liveStats?.isSymbolicLink()) {
      const entry = recordLivePathForRollbackSync({ livePath: liveDir, liveStats,
        rollbackDir, rollbackEntries, mkdir, rename });
      entry.mutated = true;
      removePathSync(liveDir, remove);
    }
    reconcileStagedDirectoryIntoLiveDirectorySync({
      stagedDir,
      liveDir,
      rollbackDir,
      rollbackEntries,
      exists,
      lstat,
      mkdir,
      readDir,
      rename,
      remove,
      pruneStale,
      retainUnstagedPaths: new Set(retainUnstagedPaths),
    });
  } catch (error) {
    try {
      rollbackLiveDirectoryReconciliationSync({
        rollbackEntries,
        exists,
        mkdir,
        rename,
        remove,
      });
    } catch (rollbackError) {
      rollbackFailed = true;
      throw new AggregateError(
        [error, rollbackError],
        `Failed to publish and roll back live directory: ${liveDir}`,
      );
    }
    throw error;
  } finally {
    if (!rollbackFailed) {
      removePathSync(rollbackDir, remove);
    }
  }
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

// The managed memory runtime is optional for CLI builds. The npm manifest
// keeps it dev-only so publishing the CLI does not activate ONNX's installer.
export function projectCliRuntimeDependencyManifest(manifest) {
  const packageName = '@huggingface/transformers';
  const declaredSpec = manifest?.devDependencies?.[packageName];
  if (!declaredSpec) return manifest;

  const devDependencies = { ...manifest.devDependencies };
  delete devDependencies[packageName];
  return {
    ...manifest,
    devDependencies,
    optionalDependencies: { ...manifest.optionalDependencies, [packageName]: declaredSpec },
  };
}

export function collectExternalRuntimeDependencies(packageJson) {
  const dependencies = packageJson?.dependencies && typeof packageJson.dependencies === 'object'
    ? packageJson.dependencies
    : {};
  const optionalDependencies =
    packageJson?.optionalDependencies && typeof packageJson.optionalDependencies === 'object'
      ? packageJson.optionalDependencies
      : {};

  const required = Object.keys(dependencies).flatMap((name) => {
    parsePackageNameSegments(name);
    return name.startsWith('@happier-dev/')
      ? []
      : [{
          name,
          optional: false,
          declaredSpec: typeof dependencies[name] === 'string' ? dependencies[name].trim() : '',
        }];
  });
  const optional = Object.keys(optionalDependencies).flatMap((name) => {
    parsePackageNameSegments(name);
    return name.startsWith('@happier-dev/')
      ? []
      : [{
          name,
          optional: true,
          declaredSpec:
            typeof optionalDependencies[name] === 'string'
              ? optionalDependencies[name].trim()
              : '',
        }];
  });

  return [...required, ...optional];
}

function parseNpmAliasSpec(spec) {
  if (!spec.startsWith('npm:')) return null;

  const target = spec.slice('npm:'.length);
  const versionSeparatorIndex = target.startsWith('@')
    ? target.indexOf('@', target.indexOf('/') + 1)
    : target.lastIndexOf('@');
  if (versionSeparatorIndex <= 0) return null;

  const packageName = target.slice(0, versionSeparatorIndex);
  const versionSpec = target.slice(versionSeparatorIndex + 1);
  return packageName && versionSpec ? { packageName, versionSpec } : null;
}

function readInstalledPnpmGraph(installedModules, lockfilePath) {
  // Use the author installation's YAML reader only when its graph could explain
  // a range mismatch. Shipped tooling without an installed lock uses semver alone.
  let parseAllDocuments;
  try {
    ({ parseAllDocuments } = createRequire(resolve(installedModules, '..', 'package.json'))('yaml'));
  } catch (error) {
    if (error?.code === 'MODULE_NOT_FOUND') return null;
    throw error;
  }
  const documents = parseAllDocuments(readFileSync(lockfilePath, 'utf8'));
  if (documents.some(document => document.errors.length)) return null;
  const graph = documents.at(-1)?.toJS();
  return String(graph?.lockfileVersion) === '9.0' ? graph : null;
}

function matchesInstalledRuntimeOverride({
  dependency, actualVersion, resolvedPackageJsonPath, dependencyResolveFrom, installedPnpmGraphs,
}) {
  if (!semver.valid(actualVersion)) return false;
  const requesterPath = realpathSync(dependencyResolveFrom);
  const targetPath = realpathSync(resolvedPackageJsonPath);
  for (let dir = dirname(requesterPath); dir !== dirname(dir); dir = dirname(dir)) {
    if (basename(dir) !== 'node_modules') continue;
    const lockfilePath = resolve(dir, '.pnpm', 'lock.yaml');
    if (!existsSync(lockfilePath)) continue;
    const targetFromInstall = relative(dir, targetPath);
    if (targetFromInstall === '..' || targetFromInstall.startsWith(`..${sep}`)
      || isAbsolute(targetFromInstall) || realpathSync(lockfilePath) !== lockfilePath) return false;
    if (!installedPnpmGraphs.has(lockfilePath)) {
      installedPnpmGraphs.set(lockfilePath, readInstalledPnpmGraph(dir, lockfilePath));
    }
    const graph = installedPnpmGraphs.get(lockfilePath);
    const requester = readJson(requesterPath);
    const requesterId = `${requester.name}@${requester.version}`;
    const override = graph?.overrides?.[`${requesterId}>${dependency.name}`] ?? graph?.overrides?.[dependency.name];
    if (override !== actualVersion) return false;
    // A package with peers is recorded as `name@version(peer@version)`.
    const snapshot = Object.entries(graph.snapshots ?? {})
      .find(([id]) => id === requesterId || id.startsWith(`${requesterId}(`))?.[1];
    const dependencyKind = dependency.optional ? 'optionalDependencies' : 'dependencies';
    return snapshot?.[dependencyKind]?.[dependency.name] === actualVersion;
  }
  return false;
}

export function assertResolvedRuntimeDependencyMatchesDeclaration({
  dependency,
  resolvedPackageJsonPath,
  resolvedPackageJson,
  dependencyResolveFrom,
  installedPnpmGraphs,
}) {
  const alias = parseNpmAliasSpec(dependency.declaredSpec);
  const expectedPackageName = alias?.packageName ?? dependency.name;
  const actualPackageName =
    typeof resolvedPackageJson?.name === 'string' ? resolvedPackageJson.name : '';
  if (actualPackageName !== expectedPackageName) {
    throw new Error(
      `Resolved runtime dependency ${dependency.name} has package identity `
        + `${actualPackageName || '<missing>'}; expected ${expectedPackageName} `
        + `(${resolvedPackageJsonPath})`,
    );
  }

  const versionSpec = alias?.versionSpec ?? dependency.declaredSpec;
  const validRange = semver.validRange(versionSpec);
  if (!validRange) return;

  const actualVersion =
    typeof resolvedPackageJson?.version === 'string' ? resolvedPackageJson.version : '';
  if (semver.satisfies(actualVersion, validRange)) return;
  if (dependencyResolveFrom && matchesInstalledRuntimeOverride({
    dependency, actualVersion, resolvedPackageJsonPath, dependencyResolveFrom, installedPnpmGraphs,
  })) return;
  throw new Error(
    `Resolved runtime dependency ${dependency.name}@${actualVersion || '<missing>'} `
      + `does not satisfy declared range ${versionSpec} (${resolvedPackageJsonPath})`,
  );
}

function readOwnSourceRevisionTree(physicalApprovedRoot) {
  // Only the running source tree can declare a second root. A record in some
  // other caller-approved directory cannot extend that directory's authority.
  const recordPath = fileURLToPath(new URL('../../source-bundle.json', import.meta.url));
  if (dirname(recordPath) !== physicalApprovedRoot) return null;
  try {
    const tree = readJson(recordPath)?.sourceTree;
    return typeof tree?.dir === 'string' && isAbsolute(tree.dir)
      && realpathSync(tree.dir) === physicalApprovedRoot ? tree : null;
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
    throw error;
  }
}

export function resolveRuntimeDependencyRoots({ physicalApprovedRoot, env = process.env, realpathSyncImpl = realpathSync }) {
  const sourceTree = readOwnSourceRevisionTree(physicalApprovedRoot);
  if (sourceTree) {
    const installDir = sourceTree.dependencyInstallDir;
    return typeof installDir === 'string' && isAbsolute(installDir) ? { dependencyRootDir: installDir } : {};
  }

  // Captured builds mount the source checkout's installed dependencies. Only
  // the capture's repository-wide boundary can approve that source repository;
  // inherited identity must not widen a package-local or unrelated copy root.
  // A worker or nested capture can have a physical source distinct from the
  // original producer identity, while external installs still resolve there.
  const captureRepoDir = env.HAPPIER_STACK_REPO_DIR;
  const identityRepoDir = env.HAPPIER_STACK_RUNTIME_IDENTITY_REPO_DIR;
  const dependencyRootDir = env.HAPPIER_WORKSPACE_CAPTURE_SOURCE_REPO_DIR;
  if (captureRepoDir && (dependencyRootDir || identityRepoDir)) {
    try {
      if (realpathSyncImpl(captureRepoDir) === physicalApprovedRoot) return { dependencyRootDir, identityRepoDir };
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error;
    }
  }
  // hstack-exec links the packages of a lane or a worker's copy from one installed checkout and names it here.
  const installedIn = resolve(physicalApprovedRoot, 'node_modules', '.installed');
  return existsSync(installedIn) ? { dependencyRootDir: installedIn } : {};
}

export function assertPhysicalPathWithinApprovedRoot({
  approvedRootDir,
  sourcePath,
  dependencyName,
  errorPrefix,
  realpathSyncImpl = realpathSync,
}) {
  const physicalApprovedRoot = realpathSyncImpl(approvedRootDir);
  const physicalSourcePath = realpathSyncImpl(sourcePath);
  const containsSource = (root) => {
    const relativeSourcePath = relative(root, physicalSourcePath);
    return relativeSourcePath !== '..'
      && !relativeSourcePath.startsWith(`..${sep}`)
      && !isAbsolute(relativeSourcePath);
  };
  if (containsSource(physicalApprovedRoot)) return physicalSourcePath;

  const { dependencyRootDir, identityRepoDir } = resolveRuntimeDependencyRoots({ physicalApprovedRoot, realpathSyncImpl });
  for (const root of new Set([dependencyRootDir, identityRepoDir].filter(Boolean))) {
    try {
      if (containsSource(realpathSyncImpl(root))) return physicalSourcePath;
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error;
    }
  }
  throw new Error(
    `${errorPrefix ?? `Resolved runtime dependency ${dependencyName} is outside the caller-approved root`}: `
      + `${physicalSourcePath} (root: ${physicalApprovedRoot})`,
  );
}

export function resolveInstalledRuntimePackage({
  packageName,
  resolveFromPackageJsonPath,
  dereferenceRootDir,
}) {
  const packageNameSegments = parsePackageNameSegments(packageName);
  const require = createRequire(pathToFileURL(resolveFromPackageJsonPath).href);
  const searchPaths = require.resolve.paths(packageName) ?? [];
  let aliasInstalledPackage = null;

  for (const searchPath of searchPaths) {
    const packageJsonPath = resolve(searchPath, ...packageNameSegments, 'package.json');
    if (!existsSync(packageJsonPath)) continue;
    const packageJson = readJson(packageJsonPath);
    const installedPackage = {
      packageDir: dirname(packageJsonPath),
      packageJsonPath,
      packageJson,
    };
    if (packageJson?.name === packageName) {
      if (dereferenceRootDir) {
        assertPhysicalPathWithinApprovedRoot({
          approvedRootDir: dereferenceRootDir,
          sourcePath: installedPackage.packageDir,
          dependencyName: packageName,
        });
      }
      return installedPackage;
    }
    aliasInstalledPackage ??= installedPackage;
  }

  if (aliasInstalledPackage) {
    if (dereferenceRootDir) {
      assertPhysicalPathWithinApprovedRoot({
        approvedRootDir: dereferenceRootDir,
        sourcePath: aliasInstalledPackage.packageDir,
        dependencyName: packageName,
      });
    }
    return aliasInstalledPackage;
  }

  let resolvedEntry = '';
  try {
    resolvedEntry = require.resolve(`${packageName}/package.json`);
  } catch {
    resolvedEntry = require.resolve(packageName);
  }

  let dir = dirname(resolvedEntry);
  for (let i = 0; i < 50; i += 1) {
    const packageJsonPath = resolve(dir, 'package.json');
    if (existsSync(packageJsonPath)) {
      const packageJson = readJson(packageJsonPath);
      if (packageJson?.name === packageName) {
        const installedPackage = { packageDir: dir, packageJsonPath, packageJson };
        if (dereferenceRootDir) {
          assertPhysicalPathWithinApprovedRoot({
            approvedRootDir: dereferenceRootDir,
            sourcePath: installedPackage.packageDir,
            dependencyName: packageName,
          });
        }
        return installedPackage;
      }
    }

    const parent = resolve(dir, '..');
    if (parent === dir) break;
    dir = parent;
  }

  throw new Error(
    `Failed to locate installed package.json for ${packageName} (resolved: ${resolvedEntry})`,
  );
}

/** Missing optional dependencies are omitted by runtime materialization. */
export function resolveInstalledRuntimeDependency({ dependency, resolveFromPackageJsonPath, dereferenceRootDir }) {
  try {
    return resolveInstalledRuntimePackage({
      packageName: dependency.name, resolveFromPackageJsonPath, dereferenceRootDir,
    });
  } catch (error) {
    if (dependency.optional && error?.code === 'MODULE_NOT_FOUND') return null;
    throw error;
  }
}

export function copyDirDereferenceContainedSync({
  sourceDir,
  destDir,
  dereferenceRootDir = sourceDir,
  shouldCopyPath = () => true,
}) {
  const physicalDereferenceRoot = realpathSync(dereferenceRootDir);

  const copyPath = (sourcePath, targetPath, activePhysicalDirectories) => {
    if (!shouldCopyPath(sourcePath)) return;
    const sourceLstat = lstatSync(sourcePath);
    if (sourceLstat.isSymbolicLink()) {
      assertPhysicalPathWithinApprovedRoot({
        approvedRootDir: physicalDereferenceRoot,
        sourcePath,
        dependencyName: sourcePath,
        errorPrefix: 'Dereferenced symlink target escapes copy source root',
      });
    }
    const sourceStats = statSync(sourcePath);
    if (sourceStats.isDirectory()) {
      const physicalSourceDirectory = realpathSync(sourcePath);
      if (activePhysicalDirectories.has(physicalSourceDirectory)) {
        throw new Error(
          `Dereferenced directory symlink cycle detected while copying: `
            + `${sourcePath} (${physicalSourceDirectory})`,
        );
      }
      const nextActivePhysicalDirectories = new Set(activePhysicalDirectories);
      nextActivePhysicalDirectories.add(physicalSourceDirectory);
      mkdirSync(targetPath, { recursive: true });
      for (const entry of readdirSync(sourcePath, { withFileTypes: true })) {
        copyPath(
          resolve(sourcePath, entry.name),
          resolve(targetPath, entry.name),
          nextActivePhysicalDirectories,
        );
      }
      return;
    }

    mkdirSync(dirname(targetPath), { recursive: true });
    copyFileSync(sourcePath, targetPath, constants.COPYFILE_FICLONE);
  };

  assertPhysicalPathWithinApprovedRoot({
    approvedRootDir: physicalDereferenceRoot,
    sourcePath: sourceDir,
    dependencyName: sourceDir,
  });
  copyPath(sourceDir, destDir, new Set());
}

/** Installed edges shared by vendoring and retained runtime capture. */
export function collectRuntimeDependencyEdges({ packageJson, resolveFromPackageJsonPath, dereferenceRootDir }) {
  const dependencies = collectExternalRuntimeDependencies(packageJson);
  let commonResolveFromPackageJsonPath;
  // These Transformers Node ESM entrypoints import Common without declaring it.
  // Resolve it from the Node runtime's dependencies to preserve its version.
  if (packageJson.name === '@huggingface/transformers'
    && (packageJson.version === '3.8.1' || packageJson.version === '4.3.2')
    && !dependencies.some((dependency) => dependency.name === 'onnxruntime-common')) {
    const nodeRuntime = resolveInstalledRuntimePackage({
      packageName: 'onnxruntime-node', resolveFromPackageJsonPath, dereferenceRootDir,
    });
    const commonDependency = collectExternalRuntimeDependencies(nodeRuntime.packageJson)
      .find((dependency) => dependency.name === 'onnxruntime-common');
    if (!commonDependency) throw new Error('Transformers Node runtime must declare onnxruntime-common');
    dependencies.push(commonDependency);
    commonResolveFromPackageJsonPath = nodeRuntime.packageJsonPath;
  }
  return dependencies.map(dependency => ({ dependency,
    resolveFromPackageJsonPath: dependency.name === 'onnxruntime-common'
      ? commonResolveFromPackageJsonPath ?? resolveFromPackageJsonPath
      : resolveFromPackageJsonPath,
  }));
}

export function vendorRuntimeDependencyTree(options) {
  return vendorRuntimeDependencyBranch(options, new Map());
}

function vendorRuntimeDependencyBranch({
  packageJsonPath,
  resolveFromPackageJsonPath = packageJsonPath,
  destNodeModulesDir,
  copyResolvedPackage,
  visited = new Set(),
  activeSourcePackageDirs = new Set(),
  validateResolvedPackage,
  dereferenceRootDir,
  excludeRootDependencies = [],
  omitOptionalDependencies,
  inspectOnly = false,
}, installedPnpmGraphs) {
  const packageJson = readJson(packageJsonPath);
  if (!inspectOnly) mkdirSync(destNodeModulesDir, { recursive: true });

  for (const { dependency, resolveFromPackageJsonPath: dependencyResolveFrom } of collectRuntimeDependencyEdges({
    packageJson, resolveFromPackageJsonPath, dereferenceRootDir,
  })) {
    if (excludeRootDependencies.includes(dependency.name)
      || (dependency.optional && omitOptionalDependencies?.has(dependency.name))) continue;
    const resolvedPackage = resolveInstalledRuntimeDependency({
      dependency,
      resolveFromPackageJsonPath: dependencyResolveFrom,
      dereferenceRootDir,
    });
    if (!resolvedPackage) continue;
    validateResolvedPackage?.({
      packageName: dependency.name,
      packageDir: resolvedPackage.packageDir,
      packageJsonPath: resolvedPackage.packageJsonPath,
    });
    assertResolvedRuntimeDependencyMatchesDeclaration({
      dependency,
      resolvedPackageJsonPath: resolvedPackage.packageJsonPath,
      resolvedPackageJson: resolvedPackage.packageJson,
      dependencyResolveFrom,
      installedPnpmGraphs,
    });

    const physicalSourcePackageDir = realpathSync(resolvedPackage.packageDir);
    if (activeSourcePackageDirs.has(physicalSourcePackageDir)) continue;
    const nextActiveSourcePackageDirs = new Set(activeSourcePackageDirs);
    nextActiveSourcePackageDirs.add(physicalSourcePackageDir);
    const physicalSourcePackageJsonPath = realpathSync(
      resolvedPackage.packageJsonPath,
    );

    const depDestDir = resolve(
      destNodeModulesDir,
      ...parsePackageNameSegments(dependency.name),
    );
    if (visited.has(depDestDir)) continue;
    visited.add(depDestDir);

    copyResolvedPackage({
      sourcePackageDir: resolvedPackage.packageDir,
      destPackageDir: depDestDir,
      dereferenceRootDir: dereferenceRootDir ?? resolvedPackage.packageDir,
    });

    vendorRuntimeDependencyBranch({
      packageJsonPath: resolvedPackage.packageJsonPath,
      resolveFromPackageJsonPath: physicalSourcePackageJsonPath,
      destNodeModulesDir: resolve(depDestDir, 'node_modules'),
      copyResolvedPackage,
      visited,
      activeSourcePackageDirs: nextActiveSourcePackageDirs,
      validateResolvedPackage,
      dereferenceRootDir,
      omitOptionalDependencies,
      inspectOnly,
    }, installedPnpmGraphs);
  }
}
