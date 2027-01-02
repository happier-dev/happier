import { chmod, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { MANAGED_TOOLS_ROOT_ENV_KEY } from '@happier-dev/cli-common/firstPartyRuntime';
import { assertProtectedNativeTarget, inspectNativeAncestors, isMissingNativeFile, machineStateRootStep, MachineSetupEffectError } from '@happier-dev/cli-common/machineSetup';
import { RAILPACK_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';
import { installPinnedArchive, readPinnedArchiveManagedVersion, resolveInstalledPinnedArchiveExecutable, type PinnedArchiveInstallResult } from './pinnedArchive';
import { GitHubReleaseRateLimitError } from '@happier-dev/release-runtime/github';
import { resolveStableGitHubReleaseArchive } from './stableGitHubReleaseArchive';

const installId = RAILPACK_RECIPE_REF_V1.recipeId;
const executableSubpath = 'railpack';
const releaseArch = { x64: 'x86_64', arm64: 'arm64' } as const;

type RailpackMachine = Readonly<{ platform?: string; arch?: string; machineStateRoot?: string }>;
export type RailpackExecutableAvailability = Readonly<{ ok: true; executablePath: string; version: string }>
  | Readonly<{ ok: false; errorCode: 'railpack_unsupported_platform' | 'railpack_setup_required' | 'railpack_install_conflict' }>;

function machineInstallEnvironment(root: string): NodeJS.ProcessEnv {
  return { [MANAGED_TOOLS_ROOT_ENV_KEY]: root };
}

/** Deploy admission reads the reviewed Machine install. A user PATH binary cannot satisfy it. */
export async function resolveRailpackExecutable(input: RailpackMachine = {}): Promise<RailpackExecutableAvailability> {
  const platform = input.platform ?? process.platform;
  const arch = input.arch ?? process.arch;
  if (platform !== 'linux' || (arch !== 'x64' && arch !== 'arm64')) return { ok: false, errorCode: 'railpack_unsupported_platform' };
  const root = input.machineStateRoot ?? machineStateRootStep.path;
  try {
    await assertProtectedNativeTarget(join(root, installId, 'current', executableSubpath), 0o755, true);
  } catch (error) {
    if (isMissingNativeFile(error)) return { ok: false, errorCode: 'railpack_setup_required' };
    if (error instanceof MachineSetupEffectError && error.reasonCode === 'foreign_effect_conflict') {
      return { ok: false, errorCode: 'railpack_install_conflict' };
    }
    throw error;
  }
  const env = machineInstallEnvironment(root);
  const receipt = await readPinnedArchiveManagedVersion({ installId, env });
  const version = receipt?.version.endsWith(`-${arch}`) ? receipt.version.slice(0, -arch.length - 1) : null;
  if (!receipt || !version || !/^\d+\.\d+\.\d+$/.test(version)) {
    return { ok: false, errorCode: 'railpack_setup_required' };
  }
  const executablePath = await resolveInstalledPinnedArchiveExecutable({ installId, executableSubpath,
    env, platform, version: receipt.version });
  return executablePath ? { ok: true, executablePath, version } : { ok: false, errorCode: 'railpack_setup_required' };
}

/** Only the reviewed, administrator-owned Machine Setup step calls this installer. */
export async function installRailpackArchive(input: RailpackMachine & Readonly<{ version: string; updateTo?: string; signal?: AbortSignal }>): Promise<PinnedArchiveInstallResult> {
  if (input.version !== 'latest') throw new MachineSetupEffectError('required_fact_unavailable');
  const platform = input.platform ?? process.platform;
  const arch = input.arch ?? process.arch;
  if (platform !== 'linux' || (arch !== 'x64' && arch !== 'arm64')) throw new MachineSetupEffectError('required_fact_unavailable');
  const root = input.machineStateRoot ?? machineStateRootStep.path;
  const installRoot = join(root, installId);
  // The same protected ancestor policy used by other root-owned Setup paths
  // covers the staging area and promotion lock before the generic installer writes.
  await inspectNativeAncestors(join(installRoot, '.tmp', 'archive'), true);
  await inspectNativeAncestors(join(installRoot, '.lock', 'install.lock'), true);
  const created = await mkdir(root, { mode: machineStateRootStep.mode, recursive: true });
  if (created) await chmod(root, machineStateRootStep.mode);
  input.signal?.throwIfAborted();
  let asset: Awaited<ReturnType<typeof resolveRailpackStableRelease>>;
  try {
    asset = await resolveRailpackStableRelease(arch, input.signal);
  } catch (error) {
    input.signal?.throwIfAborted();
    if (error instanceof Error && error.name === 'AbortError') throw error;
    if (error instanceof GitHubReleaseRateLimitError) {
      return { ok: false, errorCode: 'rate-limited', errorMessage: error.message, cause: error };
    }
    return { ok: false, errorCode: 'download-failed', errorMessage: 'Railpack stable release lookup failed' };
  }
  if (input.updateTo && asset.version !== input.updateTo) throw new MachineSetupEffectError('validation_failed');
  return installPinnedArchive({ installId, version: `${asset.version}-${arch}`,
    asset: { ...asset, executableSubpath }, platform, env: machineInstallEnvironment(root), signal: input.signal });
}

export function resolveRailpackStableRelease(arch: keyof typeof releaseArch, signal?: AbortSignal) {
  return resolveStableGitHubReleaseArchive({
    repo: 'railwayapp/railpack', assetName: (_version, tag) => `railpack-${tag}-${releaseArch[arch]}-unknown-linux-musl.tar.gz`,
    checksumAssetName: () => 'checksums.txt', signal: signal,
  });
}
