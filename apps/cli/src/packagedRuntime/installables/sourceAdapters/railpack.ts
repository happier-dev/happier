import { chmod, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { MANAGED_TOOLS_ROOT_ENV_KEY } from '@happier-dev/cli-common/firstPartyRuntime';
import { assertProtectedNativeTarget, inspectNativeAncestors, isMissingNativeFile, machineStateRootStep, MachineSetupEffectError } from '@happier-dev/cli-common/machineSetup';
import { RAILPACK_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';
import { installPinnedArchive, resolveInstalledPinnedArchiveExecutable, type PinnedArchiveAsset } from './pinnedArchive';

export const RAILPACK_VERSION = RAILPACK_RECIPE_REF_V1.revision;
export const RAILPACK_FRONTEND = 'ghcr.io/railwayapp/railpack-frontend:v0.44.0@sha256:ca7b4f62a572e1910cf51dc181bd5b51111a07efe6604f80536e16a9923ffae2';
const installId = RAILPACK_RECIPE_REF_V1.recipeId;
const executableSubpath = 'railpack';

// Both release archives contain the native executable at their root.
const releaseAssets = {
  x64: { machine: 'x86_64', sha256: '50b55b6762321c4eb2a2b8850ea0ffcb70b3250f1a2b15519b4901b17ce09411' },
  arm64: { machine: 'arm64', sha256: '8f0d88077cf903faeaa463db192221900609f5d7c89d9430d9c3a0800479d18f' },
} as const;

type RailpackMachine = Readonly<{ platform?: string; arch?: string; machineStateRoot?: string }>;
export type RailpackExecutableAvailability = Readonly<{ ok: true; executablePath: string }>
  | Readonly<{ ok: false; errorCode: 'railpack_unsupported_platform' | 'railpack_setup_required' | 'railpack_install_conflict' }>;

function selectAsset(platform: string, arch: string): (PinnedArchiveAsset & Readonly<{ installedVersion: string }>) | null {
  if (platform !== 'linux' || (arch !== 'arm64' && arch !== 'x64')) return null;
  const asset = releaseAssets[arch];
  return { archiveUrl: `https://github.com/railwayapp/railpack/releases/download/v${RAILPACK_VERSION}/railpack-v${RAILPACK_VERSION}-${asset.machine}-unknown-linux-musl.tar.gz`,
    sha256: asset.sha256, executableSubpath, installedVersion: `${RAILPACK_VERSION}-${arch}` };
}

function machineInstallEnvironment(root: string): NodeJS.ProcessEnv {
  return { [MANAGED_TOOLS_ROOT_ENV_KEY]: root };
}

/** Deploy admission reads the reviewed Machine install. A user PATH binary cannot satisfy it. */
export async function resolveRailpackExecutable(input: RailpackMachine = {}): Promise<RailpackExecutableAvailability> {
  const platform = input.platform ?? process.platform;
  const asset = selectAsset(platform, input.arch ?? process.arch);
  if (!asset) return { ok: false, errorCode: 'railpack_unsupported_platform' };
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
  const executablePath = await resolveInstalledPinnedArchiveExecutable({ installId, executableSubpath,
    env: machineInstallEnvironment(root), platform, version: asset.installedVersion });
  return executablePath ? { ok: true, executablePath } : { ok: false, errorCode: 'railpack_setup_required' };
}

/** Only the reviewed, administrator-owned Machine Setup step calls this installer. */
export async function installRailpackArchive(input: RailpackMachine & Readonly<{ version: string; signal?: AbortSignal }>) {
  if (input.version !== RAILPACK_VERSION) throw new MachineSetupEffectError('required_fact_unavailable');
  const platform = input.platform ?? process.platform;
  const asset = selectAsset(platform, input.arch ?? process.arch);
  if (!asset) throw new MachineSetupEffectError('required_fact_unavailable');
  const root = input.machineStateRoot ?? machineStateRootStep.path;
  const installRoot = join(root, installId);
  // The same protected ancestor policy used by other root-owned Setup paths
  // covers the staging area and promotion lock before the generic installer writes.
  await inspectNativeAncestors(join(installRoot, '.tmp', 'archive'), true);
  await inspectNativeAncestors(join(installRoot, '.lock', 'install.lock'), true);
  const created = await mkdir(root, { mode: machineStateRootStep.mode, recursive: true });
  if (created) await chmod(root, machineStateRootStep.mode);
  input.signal?.throwIfAborted();
  return installPinnedArchive({ installId, version: asset.installedVersion, asset, platform,
    env: machineInstallEnvironment(root), signal: input.signal });
}
