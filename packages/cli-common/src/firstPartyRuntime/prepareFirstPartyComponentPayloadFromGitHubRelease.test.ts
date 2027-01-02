import { statfs } from 'node:fs/promises';
import { dirname } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:fs/promises', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    return { ...actual, statfs: vi.fn(actual.statfs) };
});

const {
    fetchGitHubReleaseByTagMock,
    resolveReleaseAssetBundleMock,
    downloadVerifiedReleaseAssetBundleMock,
    extractReleasePayloadRootFromArchiveMock,
} = vi.hoisted(() => ({
    fetchGitHubReleaseByTagMock: vi.fn(),
    resolveReleaseAssetBundleMock: vi.fn(),
    downloadVerifiedReleaseAssetBundleMock: vi.fn(),
    extractReleasePayloadRootFromArchiveMock: vi.fn(),
}));

vi.mock('@happier-dev/release-runtime/github', () => ({
    fetchGitHubReleaseByTag: fetchGitHubReleaseByTagMock,
}));

vi.mock('@happier-dev/release-runtime/assets', () => ({
    resolveReleaseAssetBundle: resolveReleaseAssetBundleMock,
}));

vi.mock('@happier-dev/release-runtime/verifiedDownload', () => ({
    downloadVerifiedReleaseAssetBundle: downloadVerifiedReleaseAssetBundleMock,
}));

vi.mock('./extractReleasePayloadRootFromArchive.js', () => ({
    extractReleasePayloadRootFromArchive: extractReleasePayloadRootFromArchiveMock,
}));

import { prepareFirstPartyComponentPayloadFromGitHubRelease, resolveFirstPartyComponentRelease } from './prepareFirstPartyComponentPayloadFromGitHubRelease.js';

describe('prepareFirstPartyComponentPayloadFromGitHubRelease', () => {
    afterEach(() => {
        vi.clearAllMocks();
    });

    it.each([
        { folder: 'download', error: new Error('archive write failed', { cause: Object.assign(new Error('disk full'), { code: 'ENOSPC' }) }), canReadDisk: true },
        { folder: 'extract', error: new Error('tar: No space left on device'), canReadDisk: true },
        { folder: 'extract', error: new Error('tar: No space left on device'), canReadDisk: false },
    ])('explains a full disk at $folder (stat available: $canReadDisk)', async ({ folder, error, canReadDisk }) => {
        fetchGitHubReleaseByTagMock.mockResolvedValue({ assets: [] });
        resolveReleaseAssetBundleMock.mockReturnValue({ version: '1.2.3', archive: { url: 'https://example.test/asset' } });
        const readCapacity = vi.mocked(statfs);
        if (canReadDisk) {
            readCapacity.mockResolvedValue({ type: 0, bsize: 4096, blocks: 65536, bfree: 32768, bavail: 32768, files: 100, ffree: 50 });
        } else {
            readCapacity.mockRejectedValue(new Error('filesystem unavailable'));
        }
        let writtenTo: string | undefined;
        downloadVerifiedReleaseAssetBundleMock.mockImplementation(async ({ destDir }) => {
            if (folder === 'download') {
                writtenTo = destDir;
                throw error;
            }
            return { archivePath: '/scratch/release.tgz', archiveName: 'release.tgz' };
        });
        extractReleasePayloadRootFromArchiveMock.mockImplementation(async ({ extractDir }) => {
            writtenTo = dirname(extractDir);
            throw error;
        });
        try {
            const failure = await prepareFirstPartyComponentPayloadFromGitHubRelease({
                componentId: 'happier-server', channel: 'stable', keepsInstalledVersion: true,
            }).catch((failure: unknown) => failure);
            expect(writtenTo).toBeDefined();
            expect(readCapacity).toHaveBeenCalledExactlyOnceWith(writtenTo);
            expect(failure).toMatchObject({
                phase: folder === 'download' ? 'resolvingRelease' : 'unpacking',
                message: "This computer doesn't have enough free disk space to install Happier."
                    + (canReadDisk ? ` 128 MB are free in ${writtenTo}.` : '')
                    + ' Free up some space, then try again. The version you have keeps running.',
            });
        } finally {
            readCapacity.mockReset();
        }
    });

    it('resolves unauthenticated public release assets without spending the GitHub REST quota', async () => {
        fetchGitHubReleaseByTagMock.mockResolvedValue({ assets: [] });
        resolveReleaseAssetBundleMock.mockReturnValue({ version: '1.2.3' });

        await resolveFirstPartyComponentRelease({ componentId: 'happier-cli', channel: 'stable', os: 'linux', arch: 'x64' });

        expect(fetchGitHubReleaseByTagMock).toHaveBeenCalledWith(expect.objectContaining({
            githubRepo: 'happier-dev/happier',
            tag: 'cli-stable',
            githubToken: '',
            assetsOnly: true,
        }));
    });

    it('uses an explicit GitHub release source override when provided', async () => {
        fetchGitHubReleaseByTagMock.mockResolvedValue({
            assets: [
                { name: 'hstack-v1.2.3-linux-x64.tar.gz', browser_download_url: 'https://example.test/archive.tgz' },
                { name: 'checksums-hstack-v1.2.3.txt', browser_download_url: 'https://example.test/checksums.txt' },
                { name: 'checksums-hstack-v1.2.3.txt.minisig2', browser_download_url: 'https://example.test/checksums.txt.minisig2' },
            ],
        });
        resolveReleaseAssetBundleMock.mockReturnValue({
            version: '1.2.3',
            archive: { name: 'hstack-v1.2.3-linux-x64.tar.gz', url: 'https://example.test/archive.tgz' },
            checksums: { name: 'checksums-hstack-v1.2.3.txt', url: 'https://example.test/checksums.txt' },
            checksumsSig: { name: 'checksums-hstack-v1.2.3.txt.minisig2', url: 'https://example.test/checksums.txt.minisig2' },
        });
        downloadVerifiedReleaseAssetBundleMock.mockResolvedValue({
            archivePath: '/tmp/archive.tgz',
            archiveName: 'hstack-v1.2.3-linux-x64.tar.gz',
        });
        extractReleasePayloadRootFromArchiveMock.mockResolvedValue('/tmp/payload-root');

        const params = {
            componentId: 'hstack',
            channel: 'stable',
            os: 'linux',
            arch: 'x64',
            artifactSource: {
                kind: 'github-release',
                githubRepo: 'acme/private-hstack',
                githubToken: 'secret-token',
                userAgent: 'custom-agent',
            },
        } as unknown as Parameters<typeof prepareFirstPartyComponentPayloadFromGitHubRelease>[0] & Readonly<{
            artifactSource: Readonly<{
                kind: 'github-release';
                githubRepo: string;
                githubToken: string;
                userAgent: string;
            }>;
        }>;

        const result = await prepareFirstPartyComponentPayloadFromGitHubRelease(params);

        expect(fetchGitHubReleaseByTagMock).toHaveBeenCalledWith(expect.objectContaining({
            githubRepo: 'acme/private-hstack',
            tag: 'stack-stable',
            githubToken: 'secret-token',
            userAgent: 'custom-agent',
            assetsOnly: false,
        }));
        expect(result).toMatchObject({
            componentId: 'hstack',
            channel: 'stable',
            versionId: '1.2.3',
            payloadRoot: '/tmp/payload-root',
            source: 'https://example.test/archive.tgz',
        });
    });

    it('uses release source environment overrides when no explicit source is provided', async () => {
        const previousRepo = process.env.HAPPIER_FIRST_PARTY_RELEASE_REPO;
        const previousToken = process.env.HAPPIER_FIRST_PARTY_RELEASE_TOKEN;
        const previousUserAgent = process.env.HAPPIER_FIRST_PARTY_RELEASE_USER_AGENT;

        try {
            process.env.HAPPIER_FIRST_PARTY_RELEASE_REPO = 'acme/env-hstack';
            process.env.HAPPIER_FIRST_PARTY_RELEASE_TOKEN = 'env-secret-token';
            process.env.HAPPIER_FIRST_PARTY_RELEASE_USER_AGENT = 'env-agent';

            fetchGitHubReleaseByTagMock.mockResolvedValue({
                assets: [
                    { name: 'hstack-v1.2.3-linux-x64.tar.gz', browser_download_url: 'https://example.test/archive.tgz' },
                    { name: 'checksums-hstack-v1.2.3.txt', browser_download_url: 'https://example.test/checksums.txt' },
                    { name: 'checksums-hstack-v1.2.3.txt.minisig2', browser_download_url: 'https://example.test/checksums.txt.minisig2' },
                ],
            });
            resolveReleaseAssetBundleMock.mockReturnValue({
                version: '1.2.3',
                archive: { name: 'hstack-v1.2.3-linux-x64.tar.gz', url: 'https://example.test/archive.tgz' },
                checksums: { name: 'checksums-hstack-v1.2.3.txt', url: 'https://example.test/checksums.txt' },
                checksumsSig: { name: 'checksums-hstack-v1.2.3.txt.minisig2', url: 'https://example.test/checksums.txt.minisig2' },
            });
            downloadVerifiedReleaseAssetBundleMock.mockResolvedValue({
                archivePath: '/tmp/archive.tgz',
                archiveName: 'hstack-v1.2.3-linux-x64.tar.gz',
            });
            extractReleasePayloadRootFromArchiveMock.mockResolvedValue('/tmp/payload-root');

            await prepareFirstPartyComponentPayloadFromGitHubRelease({
                componentId: 'hstack',
                channel: 'stable',
                os: 'linux',
                arch: 'x64',
            });

            expect(fetchGitHubReleaseByTagMock).toHaveBeenCalledWith(expect.objectContaining({
                githubRepo: 'acme/env-hstack',
                tag: 'stack-stable',
                githubToken: 'env-secret-token',
                userAgent: 'env-agent',
                assetsOnly: false,
            }));
        } finally {
            if (previousRepo === undefined) {
                delete process.env.HAPPIER_FIRST_PARTY_RELEASE_REPO;
            } else {
                process.env.HAPPIER_FIRST_PARTY_RELEASE_REPO = previousRepo;
            }
            if (previousToken === undefined) {
                delete process.env.HAPPIER_FIRST_PARTY_RELEASE_TOKEN;
            } else {
                process.env.HAPPIER_FIRST_PARTY_RELEASE_TOKEN = previousToken;
            }
            if (previousUserAgent === undefined) {
                delete process.env.HAPPIER_FIRST_PARTY_RELEASE_USER_AGENT;
            } else {
                process.env.HAPPIER_FIRST_PARTY_RELEASE_USER_AGENT = previousUserAgent;
            }
        }
    });

    it('surfaces a source-aware error when GitHub release lookup returns 404', async () => {
        const error = new Error('Not Found');
        Reflect.set(error, 'status', 404);
        fetchGitHubReleaseByTagMock.mockRejectedValue(error);

        const params = {
            componentId: 'hstack',
            channel: 'preview',
            os: 'linux',
            arch: 'x64',
            artifactSource: {
                kind: 'github-release',
                githubRepo: 'acme/private-hstack',
                githubToken: '',
                userAgent: 'custom-agent',
            },
        } as unknown as Parameters<typeof prepareFirstPartyComponentPayloadFromGitHubRelease>[0] & Readonly<{
            artifactSource: Readonly<{
                kind: 'github-release';
                githubRepo: string;
                githubToken: string;
                userAgent: string;
            }>;
        }>;

        const sourceError = await prepareFirstPartyComponentPayloadFromGitHubRelease(params).then(
            () => null,
            (cause: unknown) => cause,
        );

        expect(sourceError).toBeInstanceOf(Error);
        expect((sourceError as Error).message).toMatch(/acme\/private-hstack/i);
        expect((sourceError as Error).message).toMatch(/stack-preview/i);
        expect((sourceError as Error).message).toContain('No GitHub token was configured');
    });

    it('does not suggest a GitHub token when the release exists but its assets are incomplete', async () => {
        fetchGitHubReleaseByTagMock.mockResolvedValue({ assets: [] });
        resolveReleaseAssetBundleMock.mockImplementation(() => {
            throw new Error('missing release asset: happier-v0.2.12-preview.1-darwin-arm64.tar.gz');
        });

        const error = await prepareFirstPartyComponentPayloadFromGitHubRelease({
            componentId: 'happier-cli',
            channel: 'preview',
            os: 'darwin',
            arch: 'arm64',
            artifactSource: {
                kind: 'github-release',
                githubRepo: 'happier-dev/happier',
                githubToken: '',
            },
        }).then(
            () => null,
            (cause: unknown) => cause,
        );

        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toContain('missing release asset');
        expect((error as Error).message).not.toContain('No GitHub token was configured');
    });
});
