import { basename, dirname } from 'node:path';

import { resolveInstalledCliRuntimeRootPath } from '@happier-dev/cli-common/firstPartyRuntime/resolveSelfContainedCliRuntimeRoot';
import {
  isEmbeddedBunBundlePath,
  resolveRunnerSnapshotRuntimeRootFromPath,
  resolveRuntimeRootFromEntrypointPath,
} from '@happier-dev/cli-common/firstPartyRuntime/runtimePaths';

export {
  resolveRunnerSnapshotRuntimeRootFromPath,
  resolveRuntimeRootFromEntrypointPath,
} from '@happier-dev/cli-common/firstPartyRuntime/runtimePaths';

const RUNTIME_ENTRYPOINT_ARGV_SCAN_LIMIT = 3;

function normalizePathLike(pathLike: string): string {
  return String(pathLike ?? '').trim().replaceAll('\\', '/');
}

export function resolveRunnerSnapshotBackingRuntimeRootFromPath(
  pathLike: string | null | undefined,
): string | null {
  const normalized = normalizePathLike(String(pathLike ?? '')).replace(/\/+$/, '');
  if (!normalized || isEmbeddedBunBundlePath(normalized)) {
    return null;
  }
  for (const snapshotMarker of ['/dist/.runner-snapshots/', '/.runner-snapshots/']) {
    const snapshotIndex = normalized.lastIndexOf(snapshotMarker);
    if (snapshotIndex < 0) continue;
    const afterMarker = normalized.slice(snapshotIndex + snapshotMarker.length);
    const snapshotName = afterMarker.split('/')[0]?.trim();
    if (!snapshotName) continue;
    return normalized.slice(0, snapshotIndex);
  }
  return null;
}

export function isRunnerSnapshotRuntimeRoot(pathLike: string | null | undefined): boolean {
  const normalized = normalizePathLike(String(pathLike ?? '')).replace(/\/+$/, '');
  return resolveRunnerSnapshotRuntimeRootFromPath(normalized) === normalized;
}

export function resolveLaunchedRuntimeEntrypointsFromArgv(
  argv: readonly string[] = process.argv,
): string[] {
  const entrypoints: string[] = [];
  const seen = new Set<string>();
  for (const arg of argv.slice(1, RUNTIME_ENTRYPOINT_ARGV_SCAN_LIMIT)) {
    const entrypoint = String(arg ?? '').trim();
    if (!entrypoint || seen.has(entrypoint)) {
      continue;
    }
    if (!resolveRuntimeRootFromEntrypointPath(entrypoint)) {
      continue;
    }
    entrypoints.push(entrypoint);
    seen.add(entrypoint);
  }
  return entrypoints;
}

export function resolveRuntimeRootsFromLaunchedArgv(
  argv: readonly string[] = process.argv,
): string[] {
  const roots: string[] = [];
  for (const entrypoint of resolveLaunchedRuntimeEntrypointsFromArgv(argv)) {
    const root = resolveRuntimeRootFromEntrypointPath(entrypoint);
    if (root) {
      roots.push(root);
    }
  }
  return [...new Set(roots)];
}

export function resolveRuntimeRootFromPackagedBinaryPath(pathLike: string | null | undefined): string | null {
  const normalized = normalizePathLike(String(pathLike ?? ''));
  if (!normalized || isEmbeddedBunBundlePath(normalized)) {
    return null;
  }
  const installedShimRoot = resolveInstalledCliRuntimeRootPath(normalized);
  if (installedShimRoot) return installedShimRoot;
  const fileName = basename(normalized).toLowerCase();
  if (!['happier', 'happier.exe', 'happier-dev', 'happier-dev.exe'].includes(fileName)) {
    return null;
  }
  return dirname(normalized);
}

export function resolveRuntimeRootsFromLaunchedProcess(params?: Readonly<{
  argv?: readonly string[] | null;
  currentExecPath?: string | null;
}>): string[] {
  const argv = params?.argv ?? process.argv;
  const roots = [
    ...resolveRuntimeRootsFromLaunchedArgv(argv),
    resolveRuntimeRootFromPackagedBinaryPath(params?.currentExecPath ?? process.execPath),
    resolveRuntimeRootFromPackagedBinaryPath(argv[0]),
  ].filter((root): root is string => Boolean(root));
  return [...new Set(roots)];
}
