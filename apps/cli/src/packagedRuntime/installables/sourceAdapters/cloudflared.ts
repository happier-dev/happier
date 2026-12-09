import { AgentCliDownloadError } from '@happier-dev/cli-common/agents';
import type { CloudflaredExecutableAvailability } from '@happier-dev/cli-common/relayAccess';
import { CLOUDFLARED_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';
import { GitHubReleaseRateLimitError } from '@happier-dev/release-runtime/github';
import {
    hasPinnedArchiveManagedInstall, installPinnedArchive, readPinnedArchiveManagedVersion, resolveInstalledPinnedArchiveExecutable,
    type PinnedArchiveInstallResult,
} from './pinnedArchive';
import { resolveStableGitHubReleaseArchive } from './stableGitHubReleaseArchive';

const { recipeId: installId } = CLOUDFLARED_RECIPE_REF_V1;

const assetNames: Readonly<Record<string, string>> = {
    'linux-x64': 'cloudflared-linux-amd64',
    'linux-arm64': 'cloudflared-linux-arm64',
    'darwin-x64': 'cloudflared-darwin-amd64.tgz',
    'darwin-arm64': 'cloudflared-darwin-arm64.tgz',
    'win32-x64': 'cloudflared-windows-amd64.exe',
};

type Target = Readonly<{ platform?: string; arch?: string; env?: NodeJS.ProcessEnv }>;
type Availability = Exclude<CloudflaredExecutableAvailability, { ok: true }>
    | Readonly<{ ok: true; executablePath: string; version: string }>;

function executableSubpath(platform: string): string {
    return platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
}

/** The local receipt and executable integrity check describe the same managed installation. */
export async function resolveCloudflaredExecutable({ platform = process.platform, arch = process.arch, env }: Target = {})
    : Promise<Availability> {
    const target = `${platform}-${arch}`;
    if (!assetNames[target]) return { ok: false, errorCode: 'cloudflared_unsupported_platform' };
    const installed = await readPinnedArchiveManagedVersion({ installId, env });
    const version = installed?.version.endsWith(`-${target}`) ? installed.version.slice(0, -target.length - 1) : null;
    if (installed && version && /^\d+\.\d+\.\d+$/.test(version)) {
        const executablePath = await resolveInstalledPinnedArchiveExecutable({
            installId, executableSubpath: executableSubpath(platform), version: installed.version, platform, env,
        });
        if (executablePath) return { ok: true, executablePath, version };
    }
    return { ok: false, errorCode: await hasPinnedArchiveManagedInstall({ installId, env })
        ? 'cloudflared_install_conflict' : 'cloudflared_setup_required' };
}

/** Invoked by the reviewed Machine Setup effect on the enrolled daemon user. */
export async function installCloudflaredArchive({ version, updateTo, signal, platform = process.platform,
    arch = process.arch, env }: Target & Readonly<{ version: string; updateTo?: string; signal?: AbortSignal }>): Promise<PinnedArchiveInstallResult> {
    const filename = assetNames[`${platform}-${arch}`];
    if (!filename || version !== 'latest') return {
        ok: false, errorCode: 'verification-failed', errorMessage: 'Cloudflared requires a supported platform and the reviewed stable channel',
    };
    try {
        const release = await resolveCloudflaredStableRelease({ platform, arch, signal, env });
        if (updateTo && release.version !== updateTo) {
            return { ok: false, errorCode: 'verification-failed', errorMessage: 'The reviewed cloudflared release changed' };
        }
        return await installPinnedArchive({ installId, version: `${release.version}-${platform}-${arch}`, asset: {
            ...release, kind: platform === 'darwin' ? 'archive' : 'executable', executableSubpath: executableSubpath(platform),
        }, platform, env, signal });
    } catch (error) {
        signal?.throwIfAborted();
        return {
            ok: false,
            errorMessage: error instanceof Error ? error.message : 'Cloudflared stable release lookup failed',
            errorCode: error instanceof AgentCliDownloadError ? error.errorCode
                : error instanceof GitHubReleaseRateLimitError ? 'rate-limited' : 'download-failed',
        };
    }
}

export function resolveCloudflaredStableRelease({ platform = process.platform, arch = process.arch, signal, env }:
    Target & Readonly<{ signal?: AbortSignal }> = {}) {
    const filename = assetNames[`${platform}-${arch}`];
    if (!filename) throw new Error('Unsupported cloudflared platform');
    return resolveStableGitHubReleaseArchive({ repo: 'cloudflare/cloudflared', assetName: () => filename, signal, env });
}
