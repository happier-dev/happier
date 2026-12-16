import { CLOUDFLARED_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';

import {
    hasPinnedArchiveManagedInstall,
    readPinnedArchiveManagedVersion,
    resolveInstalledPinnedArchiveExecutable,
} from '../agents/pinnedArchiveReceipt.js';
import type { CloudflaredExecutableAvailability } from './temporary.js';

/** Release asset per supported platform; the Machine Setup installer downloads the same names. */
export const CLOUDFLARED_RELEASE_ASSET_NAMES: Readonly<Record<string, string>> = {
    'linux-x64': 'cloudflared-linux-amd64',
    'linux-arm64': 'cloudflared-linux-arm64',
    'darwin-x64': 'cloudflared-darwin-amd64.tgz',
    'darwin-arm64': 'cloudflared-darwin-arm64.tgz',
    'win32-x64': 'cloudflared-windows-amd64.exe',
};

export function cloudflaredExecutableSubpath(platform: string): string {
    return platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
}

type Target = Readonly<{ platform?: string; arch?: string; env?: Readonly<Record<string, string | undefined>> }>;

/** The local receipt and executable integrity check describe the same managed installation. */
export async function resolveCloudflaredExecutable({ platform = process.platform, arch = process.arch, env }: Target = {})
    : Promise<Exclude<CloudflaredExecutableAvailability, { ok: true }> | Readonly<{ ok: true; executablePath: string; version: string }>> {
    const installId = CLOUDFLARED_RECIPE_REF_V1.recipeId;
    const target = `${platform}-${arch}`;
    if (!CLOUDFLARED_RELEASE_ASSET_NAMES[target]) return { ok: false, errorCode: 'cloudflared_unsupported_platform' };
    const installed = await readPinnedArchiveManagedVersion({ installId, env });
    const version = installed?.version.endsWith(`-${target}`) ? installed.version.slice(0, -target.length - 1) : null;
    if (installed && version && /^\d+\.\d+\.\d+$/.test(version)) {
        const executablePath = await resolveInstalledPinnedArchiveExecutable({
            installId, executableSubpath: cloudflaredExecutableSubpath(platform), version: installed.version, platform, env,
        });
        if (executablePath) return { ok: true, executablePath, version };
    }
    return { ok: false, errorCode: await hasPinnedArchiveManagedInstall({ installId, env })
        ? 'cloudflared_install_conflict' : 'cloudflared_setup_required' };
}
