import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readRecordedCliDistBuildManifestFingerprint } from '@happier-dev/cli-common/cliDistBuildManifest';
import { resolveInstalledFirstPartyComponentPaths } from '@happier-dev/cli-common/firstPartyRuntime/resolveInstalledComponentPaths';
import { readDefaultManagedReleaseChannelSync } from '@happier-dev/cli-common/firstPartyRuntime/resolveManagedCliReleaseChannel';
import { PUBLIC_RELEASE_RING_IDS, type PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';
import { projectPath } from '@/projectPath';
import { isEmbeddedBunBundlePath } from '@/packagedRuntime/js/isEmbeddedBunBundlePath';
import {
  isRunnerSnapshotRuntimeRoot,
  resolveRunnerSnapshotRuntimeRootFromPath,
  resolveRuntimeRootsFromLaunchedProcess,
} from '@/packagedRuntime/resolveRuntimeEntrypointArgv';

function normalizePathLike(pathLike: string): string {
  return String(pathLike ?? '').trim().replaceAll('\\', '/');
}

function normalizeExecutableBase(pathLike: string): string {
  return basename(normalizePathLike(pathLike)).toLowerCase().replace(/\.exe$/, '');
}

function isJavaScriptRuntimeExecutable(pathLike: string): boolean {
  const base = normalizeExecutableBase(pathLike);
  return base === 'node' || base === 'bun';
}

function resolveRuntimeRootFromBinaryPath(pathLike: string): string | null {
  const normalized = normalizePathLike(pathLike);
  if (!normalized || isEmbeddedBunBundlePath(normalized) || isJavaScriptRuntimeExecutable(normalized)) {
    return null;
  }
  return dirname(normalized);
}

function resolveManagedInstalledCliProjectRootForChannel(
  channel: PublicReleaseRingId,
): string | null {
  try {
    const paths = resolveInstalledFirstPartyComponentPaths({
      componentId: 'happier-cli',
      channel,
    });
    if (paths.resolvedNodeEntrypointPath && existsSync(paths.resolvedNodeEntrypointPath)) {
      return paths.resolvedCurrentPath;
    }
  } catch {
    return null;
  }
  return null;
}

function resolveManagedInstalledCliProjectRoot(): string | null {
  const channels: PublicReleaseRingId[] = [];
  try {
    channels.push(readDefaultManagedReleaseChannelSync());
  } catch {
    // fall through to canonical channel sweep
  }
  for (const channel of PUBLIC_RELEASE_RING_IDS) {
    if (!channels.includes(channel)) {
      channels.push(channel);
    }
  }
  for (const channel of channels) {
    const resolved = resolveManagedInstalledCliProjectRootForChannel(channel);
    if (resolved) {
      return resolved;
    }
  }
  return null;
}

export function resolvePackagedRuntimeProjectRoots(): string[] {
  const roots: string[] = [];
  const candidateRoots = [
    ...resolveRuntimeRootsFromLaunchedProcess(),
    resolveManagedInstalledCliProjectRoot(),
    resolveRuntimeRootFromBinaryPath(process.execPath),
    resolveRuntimeRootFromBinaryPath(process.argv[0]),
    (() => {
      const resolvedProjectPath = projectPath();
      return isEmbeddedBunBundlePath(resolvedProjectPath) ? null : resolvedProjectPath;
    })(),
  ];

  for (const candidate of candidateRoots) {
    if (candidate) {
      roots.push(candidate);
    }
  }
  return [...new Set(roots)];
}

const PACKAGED_RUNTIME_TREES = ['package-dist', 'dist'] as const;

export type PackagedRuntimeTree = (typeof PACKAGED_RUNTIME_TREES)[number];

function normalizeRootForEquality(root: string): string {
  const normalized = normalizePathLike(root).replace(/\/+$/u, '');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

/**
 * The packaged tree the *current* process is executing from, derived from this module's
 * own location. `bin/happier.mjs` rewrites `process.argv` to the wrapper path before the
 * runtime is imported (`bin/_importRuntimeEntrypoint.mjs`), so argv cannot report which of
 * `dist/` and `package-dist/` was actually loaded — but `import.meta.url` always can.
 */
export function resolveExecutingPackagedRuntimeTree(
  moduleUrl: string,
): Readonly<{ root: string; tree: PackagedRuntimeTree }> | null {
  try {
    const modulePath = normalizePathLike(fileURLToPath(moduleUrl));
    if (!modulePath || isEmbeddedBunBundlePath(modulePath)) return null;
    if (resolveRunnerSnapshotRuntimeRootFromPath(modulePath)) return null;
    let innermost: { root: string; tree: PackagedRuntimeTree } | null = null;
    let innermostIndex = -1;
    for (const tree of PACKAGED_RUNTIME_TREES) {
      const markerIndex = modulePath.lastIndexOf(`/${tree}/`);
      if (markerIndex < 0 || markerIndex <= innermostIndex) continue;
      innermostIndex = markerIndex;
      innermost = { root: modulePath.slice(0, markerIndex), tree };
    }
    if (innermost) return innermost.root ? innermost : null;
  } catch {
    // Module evidence is unavailable; the caller falls back to candidate probing.
  }
  return null;
}

export function resolvePackagedRuntimeEntrypoint(
  relativePath: string,
  options: Readonly<{ packageDistOnly?: boolean; moduleUrl?: string }> = {},
): string {
  const normalizedRelativePath = String(relativePath ?? '').trim();
  if (!normalizedRelativePath) {
    throw new Error('relativePath is required');
  }

  const executingRuntime = resolveExecutingPackagedRuntimeTree(options.moduleUrl ?? import.meta.url);
  const discoveredRoots = resolvePackagedRuntimeProjectRoots();
  const projectRoots = executingRuntime
    ? [
        executingRuntime.root,
        ...discoveredRoots.filter(
          (root) => normalizeRootForEquality(root) !== normalizeRootForEquality(executingRuntime.root),
        ),
      ]
    : discoveredRoots;
  let firstCandidate: string | null = null;

  for (const root of projectRoots) {
    const isSnapshotRoot = isRunnerSnapshotRuntimeRoot(root);
    if (options.packageDistOnly) {
      const candidates = isSnapshotRoot
        ? [join(root, normalizedRelativePath), join(root, 'package-dist', normalizedRelativePath)]
        : [join(root, 'package-dist', normalizedRelativePath)];
      firstCandidate ??= candidates[0] ?? null;
      for (const candidate of candidates) {
        if (existsSync(candidate)) return candidate;
      }
      continue;
    }

    if (isSnapshotRoot) {
      const snapshotEntrypoint = join(root, normalizedRelativePath);
      firstCandidate ??= snapshotEntrypoint;
      if (existsSync(snapshotEntrypoint)) return snapshotEntrypoint;
    }

    const inheritedTree = executingRuntime
      && normalizeRootForEquality(executingRuntime.root) === normalizeRootForEquality(root)
      ? executingRuntime.tree
      : null;
    const orderedTrees: readonly PackagedRuntimeTree[] = inheritedTree === 'dist'
      ? ['dist', 'package-dist']
      : PACKAGED_RUNTIME_TREES;
    const candidates = orderedTrees.map((tree) => join(root, tree, normalizedRelativePath));
    firstCandidate ??= candidates[0] ?? null;

    const existingCandidates = candidates.filter((candidate) => existsSync(candidate));
    if (existingCandidates.length === 0) continue;
    if (inheritedTree || existingCandidates.length === 1) {
      return existingCandidates[0]!;
    }

    const recordedCandidate = existingCandidates.find(
      (candidate) => readRecordedCliDistBuildManifestFingerprint(
        dirname(candidate),
      ) !== null,
    );
    return recordedCandidate ?? existingCandidates[0]!;
  }

  return firstCandidate ?? join(projectPath(), 'package-dist', normalizedRelativePath);
}
