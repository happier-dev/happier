import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod/mini';
import { AgentCliDownloadError, downloadGitHubReleaseAsset } from '@happier-dev/cli-common/agents';
import { createHappierTempDir, removeHappierTempDirAsync } from '@happier-dev/cli-common/tempDirs';
import { findSha256 } from '@happier-dev/release-runtime/checksums';
import { readGitHubReleaseAssets } from '@happier-dev/release-runtime/github';
import { fetchGitHubLatestReleaseForInstall } from '@/capabilities/cliUpdate/githubReleaseLookup';

const releaseManifestSchema = z.object({
    assets: z.array(z.object({
        name: z.string(),
        sha256: z.string().check(z.regex(/^[0-9a-f]{64}$/i)),
    })),
});

function readReleaseManifestSha256(text: string, filename: string): string | undefined {
    let json: unknown;
    try {
        json = JSON.parse(text);
    } catch {
        throw new AgentCliDownloadError('verification-failed', 'The stable release checksum manifest is invalid JSON');
    }
    const manifest = releaseManifestSchema.safeParse(json);
    if (!manifest.success) {
        throw new AgentCliDownloadError('verification-failed', 'The stable release checksum manifest is malformed');
    }
    const matches = manifest.data.assets.filter(asset => asset.name === filename);
    return matches.length === 1 ? matches[0]?.sha256.toLowerCase() : undefined;
}

const officialHosts = ['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'] as const;

/** Select the vendor's exact platform asset from the same GitHub stable release used by Codex. */
export async function resolveStableGitHubReleaseArchive(params: Readonly<{
    repo: string;
    tagPrefix?: string;
    requireChecksum?: boolean;
    assetName: (version: string, tag: string) => string;
    checksumAssetName?: (version: string, tag: string) => string;
    signal?: AbortSignal;
    env?: NodeJS.ProcessEnv;
}>) {
    const isCuaRepo = params.repo === 'trycua/cua';
    const isCuaDriver = isCuaRepo && params.tagPrefix === 'cua-driver-rs-v';
    const withdrawnVersions = isCuaDriver ? await fetchCuaDriverWithdrawnVersions(params.signal) : undefined;
    const release = await fetchGitHubLatestReleaseForInstall({
        githubRepo: params.repo,
        userAgent: 'happier-cli',
        githubToken: (params.env ?? process.env).GITHUB_TOKEN,
        signal: params.signal,
        ...(params.tagPrefix ? { family: { tagPrefix: params.tagPrefix,
            // Cua's installer selects from the first ten 100-row release pages.
            ...(isCuaRepo ? { maxPages: 10 } : {}),
            ...(isCuaDriver ? { allowStableFormPrereleases: true, withdrawnVersions } : {}),
        } } : {}),
    });
    if (!release || typeof release !== 'object' || !('tag_name' in release)
        || typeof release.tag_name !== 'string'
        || (!isCuaDriver && 'prerelease' in release && release.prerelease !== false)
        || ('draft' in release && release.draft !== false)) {
        throw new Error('GitHub did not return a stable release');
    }
    const tag = release.tag_name;
    const releaseTag = params.tagPrefix && tag.startsWith(params.tagPrefix) ? tag.slice(params.tagPrefix.length) : tag;
    const version = /^v?(\d+\.\d+\.\d+|\d{4}-\d{2}-\d{2})$/.exec(releaseTag)?.[1];
    if (!version) throw new Error('GitHub did not return a supported stable release tag');
    const name = params.assetName(version, tag);
    const officialUrl = (filename: string) => `https://github.com/${params.repo}/releases/download/${tag}/${filename}`;
    const archiveUrl = officialUrl(name);
    const assets = readGitHubReleaseAssets(release);
    const asset = assets.find(item => item.name === name && item.browser_download_url === archiveUrl);
    if (!asset) throw new Error(`The stable release does not provide the official archive ${name}`);
    const digest = asset.digest;
    if (digest !== null && (typeof digest !== 'string' || !/^sha256:[0-9a-f]{64}$/i.test(digest))) {
        throw new AgentCliDownloadError('verification-failed', `The stable release publishes an invalid digest for ${name}`);
    }
    let sha256 = digest ? digest.slice(7).toLowerCase() : undefined;
    const checksumsName = params.checksumAssetName?.(version, tag);
    const checksums = assets.find(item => item.name === checksumsName);
    if (!sha256 && checksums) {
        const url = officialUrl(checksums.name);
        if (checksums.browser_download_url !== url) {
            throw new AgentCliDownloadError('verification-failed', 'The stable release checksum is outside the official release');
        }
        const scratch = createHappierTempDir({ purpose: 'stable-release-checksums' });
        try {
            const destinationPath = join(scratch, 'checksums');
            await downloadGitHubReleaseAsset({ url, destinationPath, officialHosts, digest: checksums.digest,
                signal: params.signal, userAgent: 'happier-cli' });
            const checksumsText = await readFile(destinationPath, 'utf8');
            sha256 = checksums.name === 'release-manifest.json'
                ? readReleaseManifestSha256(checksumsText, name)
                : findSha256({ checksumsText, filename: name }) ?? undefined;
            if (!sha256) throw new AgentCliDownloadError('verification-failed', `The stable release checksum is missing for ${name}`);
        } finally {
            await removeHappierTempDirAsync(scratch);
        }
    }
    if (params.requireChecksum && !sha256) {
        throw new AgentCliDownloadError('verification-failed', `The stable release has no checksum for ${name}`);
    }
    return { archiveUrl, version, officialHosts, ...(sha256 ? { sha256 } : {}) };
}


// The vendor release-state file is the source used to generate the installer's
// withdrawal list. A failed or malformed read must not admit a withdrawn build.
async function fetchCuaDriverWithdrawnVersions(signal?: AbortSignal): Promise<ReadonlySet<string>> {
    const url = 'https://raw.githubusercontent.com/trycua/cua/main/.github/release-state/cua-driver-rs-withdrawn-versions';
    const response = await fetch(url, { signal, redirect: 'error' });
    if (!response.ok) throw new Error('Cua Driver withdrawal list is unavailable');
    const versions = (await response.text()).split(/\r?\n/)
        .map(line => line.split('#', 1)[0]?.trim() ?? '').filter(Boolean);
    if (versions.some(version => !/^\d+\.\d+\.\d+$/.test(version))) {
        throw new Error('Cua Driver withdrawal list is malformed');
    }
    return new Set(versions);
}
