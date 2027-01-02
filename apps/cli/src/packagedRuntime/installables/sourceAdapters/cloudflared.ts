import { AgentCliDownloadError } from '@happier-dev/cli-common/agents';
import { CLOUDFLARED_RELEASE_ASSET_NAMES, cloudflaredExecutableSubpath, resolveCloudflaredExecutable as resolveSharedCloudflaredExecutable } from '@happier-dev/cli-common/relayAccess';
import { CLOUDFLARED_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';
import { GitHubReleaseRateLimitError } from '@happier-dev/release-runtime/github';
import { configuration } from '@/configuration';
import { installPinnedArchive, type PinnedArchiveInstallResult } from './pinnedArchive';
import { resolveStableGitHubReleaseArchive } from './stableGitHubReleaseArchive';

const { recipeId: installId } = CLOUDFLARED_RECIPE_REF_V1;

const assetNames = CLOUDFLARED_RELEASE_ASSET_NAMES;
const executableSubpath = cloudflaredExecutableSubpath;

type Target = Readonly<{ platform?: string; arch?: string; env?: NodeJS.ProcessEnv }>;

/** The CLI's own Happier home is the default install location; the resolver itself is shared with the Home. */
export function resolveCloudflaredExecutable({ env, ...target }: Target = {}) {
    return resolveSharedCloudflaredExecutable({ ...target, env: env ?? { ...process.env, HAPPIER_HOME_DIR: configuration.happyHomeDir } });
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
            ...(error instanceof GitHubReleaseRateLimitError ? { cause: error } : {}),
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
