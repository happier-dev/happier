import { basename, dirname } from 'node:path';
import { realpathSync } from 'node:fs';

import { PUBLIC_RELEASE_RING_IDS, type PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';

import { resolveFirstPartyComponentPublicReleaseVariant } from './componentCatalog.js';
import { readDefaultManagedReleaseChannelSync } from './defaultReleaseChannelState.js';
import { resolveFirstPartyInstallLayout } from './installLayout.js';
import { readInstalledVersionMarkersSync } from './versionMarkers.js';
import { resolveInstalledFirstPartyComponentPaths } from './resolveInstalledComponentPaths.js';
import { isAbsolutePathForPathShape, normalizePathForComparison } from '../path/pathShape.js';

export type ManagedCliShimInstall = Readonly<{
  channel: PublicReleaseRingId;
  happierHomeDir: string;
}>;

function resolveCliVariant(channel: PublicReleaseRingId) {
  return resolveFirstPartyComponentPublicReleaseVariant({ componentId: 'happier-cli', channel });
}

function normalizePathLike(pathLike: string): string {
  return String(pathLike ?? '').trim().replaceAll('\\', '/');
}

function normalizeExecutableBase(pathLike: string): string {
  return basename(normalizePathLike(pathLike)).toLowerCase().replace(/\.exe$/, '');
}

// The stable `happier` shim is the default shim: installs link it to the default release channel's
// binary (see `resolveDesiredShimTargets`), so its channel is that home's default, not stable.
const DEFAULT_CLI_SHIM_NAME = normalizeExecutableBase(resolveCliVariant('stable').installShims[0] ?? 'happier');

const CHANNEL_SHIM_NAMES = new Map<string, PublicReleaseRingId>(
  PUBLIC_RELEASE_RING_IDS.flatMap((channel) => {
    const legacyShimAliases =
      channel === 'preview'
        ? ['happier-preview']
        : channel === 'publicdev'
          ? ['happier-dev']
          : [];
    return [...resolveCliVariant(channel).installShims, ...legacyShimAliases]
      .map((shimName) => normalizeExecutableBase(shimName))
      .filter((shimName) => shimName !== DEFAULT_CLI_SHIM_NAME)
      .map((shimName) => [shimName, channel] as const);
  }),
);

/**
 * The managed install a `<happierHome>/bin/<shim>` executable runs, or `null` when the path is not
 * a managed CLI shim.
 */
export function resolveManagedCliShimInstall(execPath: string): ManagedCliShimInstall | null {
  const trimmed = normalizePathLike(execPath);
  if (!trimmed) return null;

  const binaryDir = dirname(trimmed);
  if (basename(normalizePathLike(binaryDir)).toLowerCase() !== 'bin') return null;
  const happierHomeDir = dirname(binaryDir);

  const shimName = normalizeExecutableBase(trimmed);
  const channel = shimName === DEFAULT_CLI_SHIM_NAME
    ? readDefaultManagedReleaseChannelSync({
        processEnv: { ...process.env, HAPPIER_HOME_DIR: happierHomeDir },
      })
    : CHANNEL_SHIM_NAMES.get(shimName);
  if (!channel) return null;

  return {
    channel,
    happierHomeDir,
  };
}

function readComparablePaths(path: string): string[] {
  const written = normalizePathForComparison(path);
  try { return [written, normalizePathForComparison(realpathSync(path))]; } catch { return [written]; }
}

/** Match managed launchers by layout, including default and channel aliases. */
export function doesCliLauncherUseInstallation(params: Readonly<{
  launcher: readonly string[];
  installationRoots: readonly string[];
  shimPaths?: readonly string[];
}>): boolean {
  const roots = params.installationRoots.filter(isAbsolutePathForPathShape).flatMap(readComparablePaths);
  const shims = new Set((params.shimPaths ?? []).filter(isAbsolutePathForPathShape).map(normalizePathForComparison));
  const matches = (path: string): boolean => shims.has(path)
    || roots.some((root) => path === root || path.startsWith(`${root}/`));
  return params.launcher.filter(isAbsolutePathForPathShape).some((executable) => {
    if (readComparablePaths(executable).some(matches)) return true;
    const shim = resolveManagedCliShimInstall(executable);
    if (!shim) return false;
    const paths = resolveInstalledFirstPartyComponentPaths({
      componentId: 'happier-cli', channel: shim.channel,
      processEnv: { ...process.env, HAPPIER_HOME_DIR: shim.happierHomeDir },
    });
    return matches(normalizePathForComparison(paths.binaryPath))
      || Boolean(paths.resolvedBinaryPath && matches(normalizePathForComparison(paths.resolvedBinaryPath)));
  });
}

/** Read the selected payload, or return null if this launcher is outside the managed install. */
export function readManagedCliLauncherSelection(params: Readonly<{
  homeDir: string;
  publicReleaseRing: PublicReleaseRingId;
  execPath: string;
}>): Readonly<{ currentVersionId: string | null }> | null {
  const layout = resolveFirstPartyInstallLayout({
    componentId: 'happier-cli',
    channel: params.publicReleaseRing,
    processEnv: { HAPPIER_HOME_DIR: params.homeDir },
  });
  const shim = resolveManagedCliShimInstall(params.execPath);
  if (shim && readComparablePaths(shim.happierHomeDir).some(path => readComparablePaths(layout.happyHomeDir).includes(path))) {
    // A surviving process may have started through an alias since retargeted
    // by rollback. It is still managed even when its old ring is unselected.
    if (shim.channel !== layout.channel) return { currentVersionId: null };
  } else if (!doesCliLauncherUseInstallation({ launcher: [params.execPath], installationRoots: [layout.installRoot] })) {
    const otherRoots = PUBLIC_RELEASE_RING_IDS.filter(channel => channel !== layout.channel).map(channel =>
      resolveFirstPartyInstallLayout({ componentId: 'happier-cli', channel, processEnv: { HAPPIER_HOME_DIR: layout.happyHomeDir } }).installRoot);
    return doesCliLauncherUseInstallation({ launcher: [params.execPath], installationRoots: otherRoots })
      ? { currentVersionId: null } : null;
  }
  const { currentVersionId } = readInstalledVersionMarkersSync(layout);
  return { currentVersionId };
}
