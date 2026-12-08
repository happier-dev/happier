import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import cliDistBuildManifest from '@happier-dev/cli-common/cliDistBuildManifest';
import {
  assertValidFirstPartyVersionId,
  FirstPartyVersionRootIdentityError,
  FIRST_PARTY_INSTALL_HOME_ENV_KEY,
  readDefaultManagedReleaseChannelSync,
  resolveFirstPartyInstallLayout,
  resolveFirstPartyVersionRootIdentity,
  resolveInstalledFirstPartyComponentPaths,
  resolveInstalledCliRuntimeLayout,
} from '@happier-dev/cli-common/firstPartyRuntime';
import { PUBLIC_RELEASE_RING_IDS, type PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';
import type { BundledPackagedRuntimeCustodyV1 } from '@happier-dev/protocol';
import { projectPath } from '@/projectPath';
import { isEmbeddedBunBundlePath } from '@/packagedRuntime/js/isEmbeddedBunBundlePath';
import { resolveAgentIsolationMemberCliVersionRoot } from '@/daemon/agentIsolation/memberCliRuntime';
export { defaultCanImportFirstPartyPluginSource } from './firstPartySourceRuntime';
import {
  resolveAuthoritativeRuntimeAuthority,
  type AuthoritativePackagedRuntimeProjectRoot,
  type RuntimeAuthorityParams,
} from './authoritativeRuntimeRoot';
export {
  isExecutingFirstPartySourceRuntime,
  resolveAuthoritativePackagedRuntimeProjectRoot,
  type AuthoritativePackagedRuntimeProjectRoot,
  type RuntimeAuthorityParams,
} from './authoritativeRuntimeRoot';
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
    // Probe — and return — the JUNCTION-FREE versioned path. On Windows the
    // `<installRoot>/current` junction is unreliable to traverse for fs APIs
    // (see `resolveJunctionFreeCurrentPath` for the kernel-level reason), so
    // checking `existsSync(paths.nodeEntrypointPath)` returns `false` even
    // when the entrypoint is present at the junction's target. That used to
    // make this resolver fall through to wrong-channel fallbacks when running
    // from a bundled JS runtime.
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

export type AuthoritativePackagedRuntimeCustody = Readonly<{
  root: string;
  packagedRuntime: BundledPackagedRuntimeCustodyV1;
  provenance: Extract<
    AuthoritativePackagedRuntimeProjectRoot['provenance'],
    `packaged-${string}`
  >;
}>;

/**
 * Resolve first-party packaged custody to either the exact executing runner
 * snapshot, Stack daemon artifact, or immutable managed version root. A
 * retained version is resolved within the store that owns the executing root.
 */
export function resolveAuthoritativePackagedRuntimeCustody(
  params: RuntimeAuthorityParams & Readonly<{ retainedVersionRootId?: string }> = {},
): AuthoritativePackagedRuntimeCustody | null {
  const authority = resolveAuthoritativeRuntimeAuthority(params);
  if (authority && isRunnerSnapshotRuntimeRoot(authority.runtimeRoot)) {
    const snapshotRoot = realpathSync(authority.runtimeRoot);
    return Object.freeze({
      root: snapshotRoot,
      packagedRuntime: Object.freeze({
        kind: 'pinned_runner_snapshot',
        snapshotId: basename(snapshotRoot),
      }),
      provenance: 'packaged-snapshot',
    });
  }
  if (
    !authority
    || authority.provenance === 'source-module'
    || authority.provenance === 'source-snapshot'
  ) return null;

  // Stack snapshots link `cli` to the producer's immutable daemon artifact.
  // Resolve that link before identifying custody so native and Node launches,
  // and snapshots sharing an artifact, retain the same bundled-plugin identity.
  // The producer manifest binds the exact payload and artifact id; a directory
  // name alone cannot establish custody. Managed installs retain marker checks.
  try {
    const root = realpathSync(authority.runtimeRoot);
    const artifactDir = dirname(root);
    if (
      basename(root) === 'payload'
      && basename(dirname(artifactDir)) === 'daemon'
      && basename(dirname(dirname(artifactDir))) === 'artifacts'
    ) {
      const manifest: unknown = JSON.parse(readFileSync(join(artifactDir, 'manifest.json'), 'utf8'));
      if (
        manifest && typeof manifest === 'object' && !Array.isArray(manifest)
        && 'version' in manifest && manifest.version === 1
        && 'component' in manifest && manifest.component === 'daemon'
        && 'payloadDir' in manifest && manifest.payloadDir === 'payload'
        && 'artifactFingerprint' in manifest && manifest.artifactFingerprint === basename(artifactDir)
      ) {
        return Object.freeze({
          root,
          packagedRuntime: Object.freeze({
            kind: 'pinned_runner_snapshot',
            snapshotId: manifest.artifactFingerprint,
          }),
          provenance: authority.provenance,
        });
      }
    }
  } catch {
    // Unavailable or unbound artifacts still fail through the typed identity
    // owner below; never substitute another installed channel's runtime.
  }

  const { retainedVersionRootId } = params;
  if (retainedVersionRootId !== undefined) assertValidFirstPartyVersionId(retainedVersionRootId);
  const memberVersion = resolveAgentIsolationMemberCliVersionRoot(authority.runtimeRoot, retainedVersionRootId);
  if (memberVersion) return Object.freeze({
    root: memberVersion.root,
    packagedRuntime: Object.freeze({ kind: 'cli_version_root', versionRootId: memberVersion.versionRootId }),
    provenance: authority.provenance,
  });

  const processEnv = params.processEnv ?? process.env;
  // A copied/hardlinked managed shim proves its installation home. A loaded
  // immutable module can outlive channel/version pointer changes, so validate
  // every ring there through the same identity owner as the configured home.
  const argv = params.argv ?? process.argv;
  const shimLayouts = [...new Set([params.currentExecPath ?? process.execPath, argv[0] ?? ''])]
    .map((execPath) => resolveInstalledCliRuntimeLayout(execPath, processEnv));
  const installEnvs = [
    ...shimLayouts.flatMap((layout) => layout
      ? [{ ...processEnv, [FIRST_PARTY_INSTALL_HOME_ENV_KEY]: layout.happyHomeDir }]
      : []),
    processEnv,
  ];
  const layouts = installEnvs.flatMap((env) => PUBLIC_RELEASE_RING_IDS.map((channel) => (
    resolveFirstPartyInstallLayout({ componentId: 'happier-cli', channel, processEnv: env })
  )));
  let outsideLayoutError: FirstPartyVersionRootIdentityError | null = null;
  for (const layout of layouts) {
    let executingVersion;
    try {
      executingVersion = resolveFirstPartyVersionRootIdentity({
        layout,
        runtimeRoot: authority.runtimeRoot,
      });
    } catch (error) {
      if (
        error instanceof FirstPartyVersionRootIdentityError
        && error.code === 'FIRST_PARTY_VERSION_ROOT_OUTSIDE_LAYOUT'
      ) {
        outsideLayoutError = error;
        continue;
      }
      throw error;
    }
    const identity = retainedVersionRootId !== undefined && retainedVersionRootId !== executingVersion.versionRootId
      ? resolveFirstPartyVersionRootIdentity({ layout, runtimeRoot: join(layout.versionsDir, retainedVersionRootId) })
      : executingVersion;
    return Object.freeze({
      root: identity.root,
      packagedRuntime: Object.freeze({ kind: 'cli_version_root', versionRootId: identity.versionRootId }),
      provenance: authority.provenance,
    });
  }
  throw outsideLayoutError ?? new FirstPartyVersionRootIdentityError(
    'FIRST_PARTY_VERSION_ROOT_OUTSIDE_LAYOUT',
    authority.runtimeRoot,
    'The packaged CLI runtime root is outside every managed install layout',
  );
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
    // A pinned runner snapshot is its own runtime root and is selected before any tree.
    if (resolveRunnerSnapshotRuntimeRootFromPath(modulePath)) return null;
    // The innermost tree wins, so a runtime nested under a directory that merely happens to be
    // named `dist`/`package-dist` still reports its own root.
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
  // Module evidence is the strongest statement of which installation is executing — the same
  // authority order `resolveAuthoritativePackagedRuntimeProjectRoot` already applies. Without it
  // a checkout launched through its `bin/` wrapper hands children a managed install's bundle,
  // because argv carries the wrapper path rather than a runtime entrypoint.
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

    // A child process must execute the same runtime bundle as its parent. Without this the
    // resolver re-derives a tree from scratch and hands the child whatever `package-dist`
    // happens to contain — on a development checkout, a bundle from the last package build.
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

    // Two trees and no inherited evidence (a source/tsx parent). Presence alone is what let a
    // build-in-progress directory win, so prefer a tree whose build recorded a manifest — a
    // build writes it last. Presence remains the fallback for installed payloads published
    // before the build-manifest corridor, which carry no manifest at all.
    //
    // This is deliberately the *recorded* read, not `readCliDistBuildManifest`: that one walks
    // and hashes the entire closure (~2s for a real bundle) and this runs on every CLI and
    // daemon subprocess spawn. Closure integrity is verified where the bytes are executed, by
    // `bin/_resolveRuntimeEntrypoint.mjs`.
    const recordedCandidate = existingCandidates.find(
      (candidate) => cliDistBuildManifest.readRecordedCliDistBuildManifestFingerprint(
        dirname(candidate),
      ) !== null,
    );
    return recordedCandidate ?? existingCandidates[0]!;
  }

  return firstCandidate ?? join(projectPath(), 'package-dist', normalizedRelativePath);
}
