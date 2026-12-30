import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { act } from 'react-test-renderer';
import Constants from 'expo-constants';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { resolveStoryDeckImageSources } from '@/components/ui/storyDeck/StoryDeckMediaSources';

import { resolveReleaseNotesLaunchOutcome } from './launchPolicy';
import { useReleaseNotesUnread } from './useReleaseNotesUnread';
import { commitRemoteAssetIndex, getAssetIndex, resetAssetIndexForTests } from './assetIndex';
import { resolveAssetUrl } from './assetUrlResolver';
import { commitRemoteManifest, getActiveManifest, resetManifestRuntimeCacheForTests } from './manifestRuntime';
import { parseReleaseNotesAssetIndex, parseReleaseNotesManifest } from './schema';
import { resetRemoteManifestForTests, revalidateRemoteManifest } from './remoteManifest';
import * as releaseNotesStorage from './storage';

vi.mock('expo-constants', () => ({ default: { expoConfig: { version: '0.0.0' } } }));
vi.mock('./manifest.generated.json', () => ({ default: {
    schemaVersion: 'v1', latestReleaseId: 'v9.9.9', generatedAt: '2026-05-10',
    assetBaseUrl: 'https://bundled.example/releases/',
    releases: [{
        releaseId: 'v9.9.9', versionLabel: 'v9.9.9', publishedAt: '2026-05-10',
        titleKey: 'releaseNotes.v9.title',
        cards: [{
            kind: 'image', titleKey: 'releaseNotes.v9.card.title', bodyKey: 'releaseNotes.v9.card.body',
            media: { key: 'v9.9.9/hero.webp', altKey: 'releaseNotes.v9.card.alt' },
        }],
    }],
} }));
vi.mock('./asset-index.generated.json', () => ({ default: {
    schemaVersion: 'v1', generatedAt: '2026-05-10', assetsBaseUrl: 'https://bundled.example/releases/',
    assets: {
        'v9.9.9/hero.webp': {
            assetKey: 'v9.9.9/hero.webp', releaseId: 'v9.9.9', path: 'v9.9.9/hero.webp',
            fileName: 'release-notes__v9.9.9__hero.webp', sha256: 'bundled12345',
            contentType: 'image/webp', sizeBytes: 123,
        },
    },
} }));

function responseWithText(body: string, ok = true): Response {
    return new Response(body, { status: ok ? 200 : 503 });
}

const validManifest = JSON.stringify({
    schemaVersion: 'v1',
    latestReleaseId: 'v0.0.0',
    generatedAt: '2026-05-09T00:00:00.000Z',
    assetBaseUrl: 'https://cdn.example/releases/',
    releases: [{
        releaseId: 'v0.0.0',
        versionLabel: 'v0.0.0',
        publishedAt: '2026-05-09T00:00:00.000Z',
        titleKey: 'releaseNotes.v0.title',
        cards: [{
            kind: 'image',
            titleKey: 'releaseNotes.v0.card.title',
            bodyKey: 'releaseNotes.v0.card.body',
            media: { key: 'v0.0.0/hero.webp', altKey: 'releaseNotes.v0.card.alt' },
        }],
    }],
});

const validAssetIndex = JSON.stringify({
    schemaVersion: 'v1',
    generatedAt: '2026-05-09T00:00:00.000Z',
    assetsBaseUrl: 'https://cdn.example/releases/',
    assets: {
        'v0.0.0/hero.webp': {
            assetKey: 'v0.0.0/hero.webp',
            releaseId: 'v0.0.0',
            path: 'v0.0.0/hero.webp',
            fileName: 'release-notes__v0.0.0__hero.webp',
            sha256: 'feedfacecafebeef',
            contentType: 'image/webp',
            sizeBytes: 123,
        },
    },
});

const nextManifest = validManifest.replaceAll('v0.0.0', 'v0.0.1');

function expectLastGoodPair(): void {
    expect(getActiveManifest()).toEqual(JSON.parse(validManifest));
    expect(getAssetIndex()).toEqual(JSON.parse(validAssetIndex));
    expect(releaseNotesStorage.getCachedManifestRaw()).toBe(validManifest);
    expect(releaseNotesStorage.getCachedAssetIndexRaw()).toBe(validAssetIndex);
}

function seedLastGoodPair(): void {
    expect(commitRemoteManifest(validManifest)).not.toBeNull();
    expect(commitRemoteAssetIndex(validAssetIndex)).not.toBeNull();
    expectLastGoodPair();
    // A valid next manifest must be refused only because its index is unavailable/mismatched.
    expect(parseReleaseNotesManifest(JSON.parse(nextManifest))).not.toBeNull();
}

describe('revalidateRemoteManifest', () => {
    beforeEach(() => {
        releaseNotesStorage.clearCachedManifest();
        releaseNotesStorage.clearCachedAssetIndex();
        resetManifestRuntimeCacheForTests();
        resetAssetIndexForTests();
        resetRemoteManifestForTests();
        (Constants as { expoConfig: { version: string } }).expoConfig.version = '0.0.0';
    });

    afterEach(() => {
        standardCleanup();
        releaseNotesStorage.clearLastSeenReleaseId();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        releaseNotesStorage.clearCachedManifest();
        releaseNotesStorage.clearCachedAssetIndex();
        resetManifestRuntimeCacheForTests();
        resetAssetIndexForTests();
        resetRemoteManifestForTests();
    });

    it('fetches the manifest and asset index with cache busting', async () => {
        const fetchMock = vi.fn(async (url: string) => {
            if (url.includes('release-notes__assets-index.json')) {
                return responseWithText(validAssetIndex);
            }
            return responseWithText(validManifest);
        });
        vi.stubGlobal('fetch', fetchMock);

        const result = await revalidateRemoteManifest();

        expect(result).toMatchObject({
            manifest: { committed: true },
            assetIndex: { committed: true },
        });
        expectLastGoodPair();
        const fetchedUrls = fetchMock.mock.calls.map(([url]) => String(url));
        expect(fetchedUrls).toHaveLength(2);
        expect(fetchedUrls.some((url) => url.includes('release-notes__manifest.json'))).toBe(true);
        expect(fetchedUrls.some((url) => url.includes('release-notes__assets-index.json'))).toBe(true);
        expect(fetchedUrls.every((url) => url.includes('happierCacheBust='))).toBe(true);
    });

    it('reloads a cached asset index after the in-memory index is reset', async () => {
        vi.stubGlobal('fetch', vi.fn(async (url: string) => (
            String(url).includes('release-notes__assets-index.json')
                ? responseWithText(validAssetIndex)
                : responseWithText(validManifest)
        )));

        await revalidateRemoteManifest();
        resetAssetIndexForTests();

        const resolved = resolveAssetUrl('v0.0.0/hero.webp');

        expect(resolved?.primary.uri).toBe(
            'https://cdn.example/releases/release-notes__v0.0.0__hero.webp?v=feedfacecafe',
        );
    });

    it('resolves an admitted relative hero key to the pipeline file through the deck', async () => {
        (Constants as { expoConfig: { version: string } }).expoConfig.version = '9.9.9';
        vi.stubGlobal('fetch', vi.fn(async (url: string) => (
            String(url).includes('release-notes__assets-index.json')
                ? responseWithText(validAssetIndex.replaceAll('v0.0.0', 'v9.9.9'))
                : responseWithText(validManifest.replaceAll('v0.0.0', 'v9.9.9').replace('v9.9.9/hero.webp', 'hero.webp'))
        )));
        const result = await revalidateRemoteManifest();
        expect(result.manifest.committed).toBe(true);
        const card = getActiveManifest()?.releases[0]?.cards[0];
        expect(card?.kind).toBe('image');
        expect(resolveStoryDeckImageSources(card?.kind === 'image' ? card.media : null).primarySource)
            .toMatchObject({ uri: 'https://cdn.example/releases/release-notes__v9.9.9__hero.webp?v=feedfacecafe' });
    });

    it('keeps the unread installed story and its bundle assets when a remote pair lags', async () => {
        (Constants as { expoConfig: { version: string } }).expoConfig.version = '9.9.9';
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_ALLOW', 'app.ui.releaseNotes');
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY', '');
        releaseNotesStorage.setLastSeenReleaseId('v0.0.0');
        const badge = await renderHook(useReleaseNotesUnread);
        const expectInstalledStory = () => {
            const outcome = resolveReleaseNotesLaunchOutcome();
            expect(outcome).toMatchObject({ kind: 'open-story', release: { releaseId: 'v9.9.9' } });
            expect(badge.getCurrent().hasUnread).toBe(true);
            const card = outcome.kind === 'open-story' ? outcome.release.cards[0] : null;
            expect(resolveStoryDeckImageSources(card?.kind === 'image' ? card.media : null).primarySource)
                .toMatchObject({ uri: 'https://bundled.example/releases/release-notes__v9.9.9__hero.webp?v=bundled12345' });
        };
        expectInstalledStory();

        vi.stubGlobal('fetch', vi.fn(async (url: string) => (
            String(url).includes('release-notes__assets-index.json')
                ? responseWithText(validAssetIndex)
                : responseWithText(validManifest)
        )));
        await act(async () => { await revalidateRemoteManifest(); });
        expectInstalledStory();

        resetManifestRuntimeCacheForTests();
        resetAssetIndexForTests();
        expectInstalledStory();
        const reopenedBadge = await renderHook(useReleaseNotesUnread);
        expect(reopenedBadge.getCurrent().hasUnread).toBe(true);
    });

    it('does not activate a remote manifest without its matching asset index', async () => {
        seedLastGoodPair();
        vi.stubGlobal('fetch', vi.fn(async (url: string) => (
            String(url).includes('release-notes__assets-index.json')
                ? responseWithText('not-json')
                : responseWithText(nextManifest)
        )));

        const result = await revalidateRemoteManifest();

        expect(result).toMatchObject({
            manifest: { committed: false },
            assetIndex: { committed: false },
        });
        expectLastGoodPair();
        resetManifestRuntimeCacheForTests();
        resetAssetIndexForTests();
        expectLastGoodPair();
    });

    it('does not activate a remote manifest when a valid asset index is stale or mismatched', async () => {
        const emptyAssetIndex = JSON.stringify({
            schemaVersion: 'v1',
            generatedAt: '2026-05-09T00:00:00.000Z',
            assetsBaseUrl: 'https://cdn.example/releases/',
            assets: {},
        });
        // Preserve both the valid-empty boundary and an older nonempty index.
        for (const assetIndex of [emptyAssetIndex, validAssetIndex]) {
            resetRemoteManifestForTests();
            seedLastGoodPair();
            expect(parseReleaseNotesAssetIndex(JSON.parse(assetIndex))).not.toBeNull();
            vi.stubGlobal('fetch', vi.fn(async (url: string) => (
                String(url).includes('release-notes__assets-index.json')
                    ? responseWithText(assetIndex)
                    : responseWithText(nextManifest)
            )));

            const result = await revalidateRemoteManifest();

            expect(result).toMatchObject({
                manifest: { committed: false },
                assetIndex: { committed: false },
            });
            expectLastGoodPair();
            resetManifestRuntimeCacheForTests();
            resetAssetIndexForTests();
            expectLastGoodPair();
        }
    });
});
