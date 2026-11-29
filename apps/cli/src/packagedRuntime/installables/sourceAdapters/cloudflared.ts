import type { CloudflaredExecutableAvailability } from '@happier-dev/cli-common/relayAccess';
import { CLOUDFLARED_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';
import {
    hasPinnedArchiveManagedInstall, installPinnedArchive, resolveInstalledPinnedArchiveExecutable, type PinnedArchiveAsset,
} from './pinnedArchive';

const { recipeId: installId, revision: version } = CLOUDFLARED_RECIPE_REF_V1;

// SHA-256 values come from the exact GitHub release asset metadata. The macOS
// asset digests differ from the checksums typed into the release notes.
const releaseAssets = {
    'linux-x64': ['cloudflared-linux-amd64', '56f13335143ec0e22772963290683a84a04114a35ec64cbc794a4d39ff9bb8cf'],
    'linux-arm64': ['cloudflared-linux-arm64', '04a7b7f08bce85d56b26ffe1fdbfbb21a074495a363d16f0783c40e25b5c5281'],
    'darwin-x64': ['cloudflared-darwin-amd64.tgz', '6153d9ec629174882a3adbff2f7dc5a24b4f3bdd7ccc38eaa84fba26eb890311'],
    'darwin-arm64': ['cloudflared-darwin-arm64.tgz', 'f6d58eeec91ad1ec5fd1f7e4a587303772929b2625be5d24068033851c36ff55'],
    'win32-x64': ['cloudflared-windows-amd64.exe', '555b46c85582461d189cac30d14ad05480d612613801be9f110b8ce08c5b2113'],
} as const;

type Target = Readonly<{ platform?: string; arch?: string; env?: NodeJS.ProcessEnv }>;

function selectAsset(platform: string, arch: string): (PinnedArchiveAsset & Readonly<{ installedVersion: string }>) | null {
    const target = `${platform}-${arch}`;
    if (!(target in releaseAssets)) return null;
    const [filename, sha256] = releaseAssets[target as keyof typeof releaseAssets];
    return {
        archiveUrl: `https://github.com/cloudflare/cloudflared/releases/download/${version}/${filename}`,
        sha256,
        kind: platform === 'darwin' ? 'archive' : 'executable',
        executableSubpath: platform === 'win32' ? 'cloudflared.exe' : 'cloudflared',
        installedVersion: `${version}-${target}`,
    };
}

/** Installation and admission use the same exact retained vendor executable. */
export async function resolveCloudflaredExecutable({ platform = process.platform, arch = process.arch, env }: Target = {})
    : Promise<CloudflaredExecutableAvailability> {
    const asset = selectAsset(platform, arch);
    if (!asset) return { ok: false, errorCode: 'cloudflared_unsupported_platform' };
    const executablePath = await resolveInstalledPinnedArchiveExecutable({ installId, executableSubpath: asset.executableSubpath,
        version: asset.installedVersion, platform, env });
    if (executablePath) return { ok: true, executablePath };
    return { ok: false, errorCode: await hasPinnedArchiveManagedInstall({ installId, env })
        ? 'cloudflared_install_conflict' : 'cloudflared_setup_required' };
}

/** Invoked by the reviewed Machine Setup effect on the enrolled daemon user. */
export async function installCloudflaredArchive({ version: selected, signal, platform = process.platform,
    arch = process.arch, env }: Target & Readonly<{ version: string; signal?: AbortSignal }>) {
    const asset = selectAsset(platform, arch);
    if (!asset || selected !== version) return { ok: false, errorCode: 'verification-failed' } as const;
    return installPinnedArchive({ installId, version: asset.installedVersion, asset, platform, env, signal });
}
