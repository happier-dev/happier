import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CLI_DIST_BUILD_MANIFEST = '.build-manifest.json';
const CLI_DIST_BUILD_MANIFEST_TOOL_VERSION = '2';

const require = createRequire(import.meta.url);
let cachedBuildLockState;
let cachedCliDistBuildManifest;

function resolveCliCommonBootstrapModulePath(sourceFileName, packageExport) {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const sourcePath = resolve(repoRoot, 'packages', 'cli-common', sourceFileName);
  const isRepoSource = existsSync(resolve(repoRoot, 'package.json'))
    && existsSync(resolve(repoRoot, 'pnpm-lock.yaml'))
    && existsSync(resolve(repoRoot, 'pnpm-workspace.yaml'));
  return isRepoSource && existsSync(sourcePath) ? sourcePath : packageExport;
}

function loadJsonOwnerBuildLockState() {
  if (!cachedBuildLockState) {
    cachedBuildLockState = require(resolveCliCommonBootstrapModulePath(
      'jsonOwnerBuildLockState.cjs',
      '@happier-dev/cli-common/jsonOwnerBuildLockState',
    ));
  }
  return cachedBuildLockState;
}

function loadCliDistBuildManifest() {
  if (!cachedCliDistBuildManifest) {
    cachedCliDistBuildManifest = require(resolveCliCommonBootstrapModulePath(
      'cliDistBuildManifest.cjs',
      '@happier-dev/cli-common/cliDistBuildManifest',
    ));
  }
  return cachedCliDistBuildManifest;
}

function runtimeEntrypointCandidates(projectRoot, relativePath) {
  return [
    { outputDir: join(projectRoot, 'dist'), entrypoint: join(projectRoot, 'dist', relativePath) },
    { outputDir: join(projectRoot, 'package-dist'), entrypoint: join(projectRoot, 'package-dist', relativePath) },
    {
      outputDir: join(projectRoot, '.dist.hstack-backup'),
      entrypoint: join(projectRoot, '.dist.hstack-backup', relativePath),
    },
  ];
}

function readValidBuildManifestHeaderSync(entrypoint, outputDir) {
  const normalizedEntrypoint = String(entrypoint ?? '').trim();
  if (!normalizedEntrypoint || !existsSync(normalizedEntrypoint)) return null;
  try {
    if (readFileSync(normalizedEntrypoint, 'utf8').trim().length === 0) return null;
  } catch {
    return null;
  }
  const resolvedOutputDir = resolve(String(outputDir ?? dirname(resolve(normalizedEntrypoint))));
  const manifestPath = join(resolvedOutputDir, CLI_DIST_BUILD_MANIFEST);
  if (!existsSync(manifestPath)) return null;
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch {
    return null;
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return null;
  const recordedFingerprint = String(manifest.fingerprint ?? '').trim().toLowerCase();
  if (!/^[a-f0-9]{16}$/.test(recordedFingerprint)) return null;
  if (String(manifest.toolVersion ?? '').trim() !== CLI_DIST_BUILD_MANIFEST_TOOL_VERSION) return null;
  const recordedInputFingerprint = String(manifest.inputFingerprint ?? '').trim().toLowerCase();
  if (recordedInputFingerprint && !/^[a-f0-9]{64}$/.test(recordedInputFingerprint)) return null;
  const recordedWorkspaceRuntimeIdentity = String(manifest.workspaceRuntimeIdentity ?? '').trim().toLowerCase();
  if (recordedWorkspaceRuntimeIdentity && !/^[a-f0-9]{64}$/.test(recordedWorkspaceRuntimeIdentity)) return null;
  const recordedWorkspaceRuntimePackages = manifest.workspaceRuntimePackages;
  if (
    recordedWorkspaceRuntimePackages !== undefined
    && (
      !recordedWorkspaceRuntimeIdentity
      || !Array.isArray(recordedWorkspaceRuntimePackages)
      || recordedWorkspaceRuntimePackages.length === 0
      || new Set(recordedWorkspaceRuntimePackages).size !== recordedWorkspaceRuntimePackages.length
      || recordedWorkspaceRuntimePackages.some(
        (packageName) => typeof packageName !== 'string' || !/^@happier-dev\/[a-z0-9][a-z0-9._-]*$/.test(packageName),
      )
    )
  ) {
    return null;
  }
  const recordedFileCount = Number(manifest.fileCount);
  if (!Number.isInteger(recordedFileCount) || recordedFileCount <= 0) return null;
  return manifest;
}

export function readRuntimeSnapshotBuildManifest(entrypoint, outputDir) {
  if (process.env.HAPPIER_CLI_DIST_INTEGRITY_PROBE === '1') {
    const integrity = loadCliDistBuildManifest().readCliDistBuildManifest(entrypoint, { outputDir });
    return integrity.ok ? integrity.manifest : null;
  }
  return readValidBuildManifestHeaderSync(entrypoint, outputDir);
}

export function resolveValidRuntimeSnapshot(projectRoot, relativePath) {
  for (const candidate of runtimeEntrypointCandidates(projectRoot, relativePath)) {
    const manifest = readRuntimeSnapshotBuildManifest(candidate.entrypoint, candidate.outputDir);
    if (manifest) return { ...candidate, manifest };
  }
  return null;
}

export function resolveValidRuntimeEntrypoint(projectRoot, relativePath) {
  return resolveValidRuntimeSnapshot(projectRoot, relativePath)?.entrypoint ?? null;
}

export function isReachableImportClosureComplete(outputDir, entrypointPath) {
  return loadCliDistBuildManifest().readCliDistClosureFingerprint(entrypointPath, { outputDir }).ok;
}

function findRepoRoot(projectRoot) {
  let dir = resolve(projectRoot);
  for (let index = 0; index < 5; index += 1) {
    if (existsSync(join(dir, 'package.json')) && existsSync(join(dir, 'pnpm-lock.yaml')) && existsSync(join(dir, 'pnpm-workspace.yaml'))) {
      return dir;
    }
    const parent = resolve(dir, '..');
    if (parent === dir) break;
    dir = parent;
  }
  return resolve(projectRoot, '..', '..');
}

function isAnyCliDistBuildLockActive(projectRoot) {
  const repoRoot = findRepoRoot(projectRoot);
  const candidates = [
    join(repoRoot, '.project', 'tmp', 'cli-dist-build.lock'),
    join(projectRoot, '.dist.hstack-build.lock'),
  ];
  const { isJsonOwnerBuildLockActive } = loadJsonOwnerBuildLockState();
  return candidates.some((candidate) => isJsonOwnerBuildLockActive(candidate));
}

export function resolveRuntimeEntrypoint(projectRoot, relativePath) {
  const validSnapshot = resolveValidRuntimeSnapshot(projectRoot, relativePath);
  if (validSnapshot) return validSnapshot.entrypoint;

  // Published packages created before the build-manifest corridor retain the legacy
  // closure-aware selection path. Repo-local preparation requires a manifest-backed snapshot.
  const [distCandidate, packageDistCandidate, backupCandidate] = runtimeEntrypointCandidates(projectRoot, relativePath);
  const activeDistBuildLock = isAnyCliDistBuildLockActive(projectRoot);
  const shouldPreferBackup =
    existsSync(backupCandidate.entrypoint)
    && (
      activeDistBuildLock
      || !isReachableImportClosureComplete(distCandidate.outputDir, distCandidate.entrypoint)
    );
  const candidates = shouldPreferBackup
    ? [backupCandidate, distCandidate, packageDistCandidate]
    : [distCandidate, packageDistCandidate, backupCandidate];

  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    if (!existsSync(candidate.entrypoint)) continue;

    const hasExistingFallback = candidates.slice(index + 1).some((fallback) => existsSync(fallback.entrypoint));
    if (!hasExistingFallback || isReachableImportClosureComplete(candidate.outputDir, candidate.entrypoint)) {
      return candidate.entrypoint;
    }
  }

  return join(projectRoot, 'dist', relativePath);
}
