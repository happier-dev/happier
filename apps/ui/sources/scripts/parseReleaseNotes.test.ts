import { spawnSync } from 'node:child_process';
import { createHash } from 'crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

import { describe, expect, it, onTestFinished } from 'vitest';

import { resetAssetIndexForTests, setAssetIndex } from '../changelog/releaseNotes/assetIndex';
import { doesAssetIndexCoverReleaseNotesManifest } from '../changelog/releaseNotes/manifestAssetCoverage';
import { parseReleaseNotesManifest } from '../changelog/releaseNotes/schema';
import { resolveStoryDeckImageSources, resolveStoryDeckMediaSources, resolveStoryDeckPosterImageSources } from '../components/ui/storyDeck/StoryDeckMediaSources';
import * as releaseNotesParser from './parseReleaseNotes';

type TranslationPathValidator = (source: string, keys: ReadonlyArray<string>) => string[];
type AssetIndexBuilder = (params: {
    releases: ReadonlyArray<{
        releaseId: string;
        cards: ReadonlyArray<{
            kind: 'image' | 'video';
            media: {
                key?: string;
                altKey?: string;
                localAssetKey?: string;
                posterKey?: string;
                localPosterAssetKey?: string;
                accessibilityLabelKey?: string;
                mobile?: {
                    key?: string;
                    localAssetKey?: string;
                    posterKey?: string;
                    localPosterAssetKey?: string;
                };
                desktop?: {
                    key?: string;
                    localAssetKey?: string;
                    posterKey?: string;
                    localPosterAssetKey?: string;
                };
            };
            titleKey: string;
            bodyKey: string;
        }>;
    }>;
    assetsDir: string;
    assetBaseUrl: string;
    generatedAt: string;
}) => unknown;

describe('release notes translation-key validation', () => {
    it('validates full nested paths under releaseNotes instead of loose segment names', () => {
        const moduleExports = releaseNotesParser as typeof releaseNotesParser & {
            validateTranslationKeyPathsForTests?: TranslationPathValidator;
        };
        expect(moduleExports.validateTranslationKeyPathsForTests).toBeTypeOf('function');

        const source = `
            export default {
                releaseNotes: {
                    v9_9_9: {
                        title: 'Release title',
                        cards: {
                            hero: {
                                title: 'Hero title',
                                body: 'Hero body',
                            },
                        },
                    },
                },
                unrelated: {
                    missing: {
                        path: 'segment names elsewhere must not satisfy release note keys',
                    },
                },
            };
        `;

        const missing = moduleExports.validateTranslationKeyPathsForTests?.(source, [
            'releaseNotes.v9_9_9.title',
            'releaseNotes.v9_9_9.cards.hero.body',
            'releaseNotes.v9_9_9.cards.missing.path',
        ]);

        expect(missing).toEqual(['releaseNotes.v9_9_9.cards.missing.path']);
    });
});

describe('release notes bundled asset index generation', () => {
    it('emits flat published filenames and integrity metadata for referenced media', () => {
        const moduleExports = releaseNotesParser as typeof releaseNotesParser & {
            buildReleaseNotesAssetIndexForTests?: AssetIndexBuilder;
        };
        expect(moduleExports.buildReleaseNotesAssetIndexForTests).toBeTypeOf('function');

        const root = mkdtempSync(join(tmpdir(), 'happier-release-notes-parser-'));
        onTestFinished(() => rmSync(root, { recursive: true, force: true }));
        const assetsDir = join(root, 'assets');
        mkdirSync(join(assetsDir, 'v9.9.9', 'nested'), { recursive: true });
        const assetBody = 'fixture-image';
        writeFileSync(join(assetsDir, 'v9.9.9', 'nested', 'hero.webp'), assetBody);

        const index = moduleExports.buildReleaseNotesAssetIndexForTests?.({
            releases: [{
                releaseId: 'v9.9.9',
                cards: [{
                    kind: 'image',
                    titleKey: 'releaseNotes.v9_9_9.cards.hero.title',
                    bodyKey: 'releaseNotes.v9_9_9.cards.hero.body',
                    media: {
                        key: 'nested/hero.webp',
                        altKey: 'releaseNotes.v9_9_9.cards.hero.alt',
                    },
                }],
            }],
            assetsDir,
            assetBaseUrl: 'https://cdn.example.test/release-notes/',
            generatedAt: '2026-05-09T00:00:00.000Z',
        }) as {
            assets?: Record<string, {
                assetKey?: string;
                releaseId?: string;
                fileName?: string;
                sha256?: string;
                sizeBytes?: number;
                contentType?: string;
            }>;
        } | undefined;

        expect(index?.assets?.['v9.9.9/nested/hero.webp']).toMatchObject({
            assetKey: 'v9.9.9/nested/hero.webp',
            releaseId: 'v9.9.9',
            fileName: 'release-notes__v9.9.9__nested__hero.webp',
            sha256: createHash('sha256').update(assetBody).digest('hex'),
            sizeBytes: Buffer.byteLength(assetBody),
            contentType: 'image/webp',
        });
    });

    it('does not require bundled image assets or bundled video posters in the remote asset index', () => {
        const moduleExports = releaseNotesParser as typeof releaseNotesParser & {
            buildReleaseNotesAssetIndexForTests?: AssetIndexBuilder;
        };
        expect(moduleExports.buildReleaseNotesAssetIndexForTests).toBeTypeOf('function');

        const root = mkdtempSync(join(tmpdir(), 'happier-release-notes-parser-local-'));
        onTestFinished(() => rmSync(root, { recursive: true, force: true }));
        const assetsDir = join(root, 'assets');
        mkdirSync(join(assetsDir, 'v9.9.9'), { recursive: true });
        writeFileSync(join(assetsDir, 'v9.9.9', 'demo.mp4'), 'fixture-video');

        const index = moduleExports.buildReleaseNotesAssetIndexForTests?.({
            releases: [{
                releaseId: 'v9.9.9',
                cards: [{
                    kind: 'image',
                    titleKey: 'releaseNotes.v9_9_9.cards.hero.title',
                    bodyKey: 'releaseNotes.v9_9_9.cards.hero.body',
                    media: {
                        localAssetKey: 'release-v9-hero',
                        altKey: 'releaseNotes.v9_9_9.cards.hero.alt',
                    },
                }, {
                    kind: 'video',
                    titleKey: 'releaseNotes.v9_9_9.cards.video.title',
                    bodyKey: 'releaseNotes.v9_9_9.cards.video.body',
                    media: {
                        key: 'demo.mp4',
                        localPosterAssetKey: 'release-v9-video-poster',
                        accessibilityLabelKey: 'releaseNotes.v9_9_9.cards.video.label',
                    },
                }],
            }],
            assetsDir,
            assetBaseUrl: 'https://cdn.example.test/release-notes/',
            generatedAt: '2026-05-09T00:00:00.000Z',
        }) as {
            assets?: Record<string, unknown>;
        } | undefined;

        expect(Object.keys(index?.assets ?? {})).toEqual(['v9.9.9/demo.mp4']);
    });

    it('indexes and publishes release-scoped media, including device overrides', () => {
        const root = mkdtempSync(join(tmpdir(), 'happier-release-notes-parser-overrides-'));
        onTestFinished(() => rmSync(root, { recursive: true, force: true }));
        const assetsDir = join(root, 'assets');
        mkdirSync(join(assetsDir, 'v9.9.9'), { recursive: true });
        writeFileSync(join(assetsDir, 'v9.9.9', 'hero-mobile.webp'), 'mobile-image');
        writeFileSync(join(assetsDir, 'v9.9.9', 'demo-mobile.mp4'), 'mobile-video');
        writeFileSync(join(assetsDir, 'v9.9.9', 'demo-desktop.mp4'), 'desktop-video');
        writeFileSync(join(assetsDir, 'v9.9.9', 'demo-desktop-poster.webp'), 'desktop-poster');
        mkdirSync(join(assetsDir, 'v9.9.8'));
        writeFileSync(join(assetsDir, 'v9.9.8', 'demo-mobile.mp4'), 'older-video');
        const directDesktop = { key: 'v9.9.8/demo-mobile.mp4', primaryUrl: 'https://media.example.test/desktop.mp4' };

        const releases = [{
            releaseId: 'v9.9.9',
            versionLabel: '9.9.9',
            publishedAt: '2026-05-09',
            titleKey: 'releaseNotes.v9_9_9.title',
            cards: [{
                kind: 'image',
                titleKey: 'releaseNotes.v9_9_9.cards.hero.title',
                bodyKey: 'releaseNotes.v9_9_9.cards.hero.body',
                media: {
                    localAssetKey: 'release-v9-hero',
                    altKey: 'releaseNotes.v9_9_9.cards.hero.alt',
                    mobile: {
                        key: 'hero-mobile.webp',
                    },
                },
            }, {
                kind: 'video',
                titleKey: 'releaseNotes.v9_9_9.cards.video.title',
                bodyKey: 'releaseNotes.v9_9_9.cards.video.body',
                media: {
                    key: 'demo-mobile.mp4',
                    localPosterAssetKey: 'release-v9-video-poster',
                    accessibilityLabelKey: 'releaseNotes.v9_9_9.cards.video.label',
                    desktop: {
                        key: 'demo-desktop.mp4',
                        posterKey: 'v9.9.9/demo-desktop-poster.webp',
                    },
                },
            }],
        }, {
            releaseId: 'v9.9.8',
            versionLabel: '9.9.8',
            publishedAt: '2026-05-08',
            titleKey: 'releaseNotes.v9_9_8.title',
            cards: [{
                kind: 'video',
                titleKey: 'releaseNotes.v9_9_8.cards.video.title',
                bodyKey: 'releaseNotes.v9_9_8.cards.video.body',
                media: {
                    key: 'demo-mobile.mp4',
                    localPosterAssetKey: 'release-v9-video-poster',
                    accessibilityLabelKey: 'releaseNotes.v9_9_8.cards.video.label',
                    desktop: directDesktop,
                },
            }],
        }] satisfies Parameters<typeof releaseNotesParser.buildReleaseNotesAssetIndexForTests>[0]['releases'];
        const assetBaseUrl = 'https://cdn.example.test/release-notes/';
        const generatedAt = '2026-05-09T00:00:00.000Z';
        const index = releaseNotesParser.buildReleaseNotesAssetIndexForTests({ releases, assetsDir, assetBaseUrl, generatedAt });
        const manifestPath = join(root, 'manifest.json');
        writeFileSync(manifestPath, JSON.stringify({
            schemaVersion: 'v1', latestReleaseId: 'v9.9.9', generatedAt, assetBaseUrl, releases,
        }));
        const output = join(root, 'published');
        const build = () => spawnSync(process.execPath, [
            resolve(__dirname, '../../../../scripts/pipeline/release/release-notes/build-release-notes-assets.mjs'),
            '--manifest', manifestPath, '--assets-dir', assetsDir, '--out-dir', output, '--assets-base-url', assetBaseUrl,
        ], { encoding: 'utf8' });
        const published = build();
        expect(published.status, published.stderr).toBe(0);
        const publishedIndex = setAssetIndex(JSON.parse(readFileSync(join(output, 'release-notes__assets-index.json'), 'utf8')));
        onTestFinished(resetAssetIndexForTests);
        const manifest = parseReleaseNotesManifest(JSON.parse(readFileSync(join(output, 'release-notes__manifest.json'), 'utf8')));
        if (!manifest || !publishedIndex) throw new Error('Published release notes must parse in the App');
        expect(publishedIndex.assets).toEqual(index.assets);
        expect(doesAssetIndexCoverReleaseNotesManifest(manifest, publishedIndex)).toBe(true);
        const [newer, older] = manifest.releases;
        const [image, video] = newer.cards;
        const [olderVideo] = older.cards;
        if (image?.kind !== 'image' || video?.kind !== 'video' || olderVideo?.kind !== 'video') {
            throw new Error('Published media cards are missing');
        }
        const publishedUrl = (key: string) => {
            const entry = publishedIndex.assets[key];
            if (!entry) throw new Error(`The published index is missing ${key}`);
            return `${assetBaseUrl}${entry.fileName}?v=${entry.sha256.slice(0, 12)}`;
        };
        expect(resolveStoryDeckMediaSources(video.media).primaryUrl).toEqual(publishedUrl('v9.9.9/demo-mobile.mp4'));
        expect(resolveStoryDeckMediaSources(olderVideo.media).primaryUrl).toEqual(publishedUrl('v9.9.8/demo-mobile.mp4'));
        expect(resolveStoryDeckMediaSources(olderVideo.media, { surface: 'desktop' }).primaryUrl).toBe(directDesktop.primaryUrl);
        expect(resolveStoryDeckMediaSources(video.media, { surface: 'desktop' }).primaryUrl).toEqual(publishedUrl('v9.9.9/demo-desktop.mp4'));
        const options = { resolveBundledImageAsset: () => null };
        expect(resolveStoryDeckPosterImageSources(video.media, { ...options, surface: 'desktop' }).primarySource)
            .toMatchObject({ uri: publishedUrl('v9.9.9/demo-desktop-poster.webp') });
        expect(resolveStoryDeckImageSources(image.media, { ...options, surface: 'mobile' }).primarySource)
            .toMatchObject({ uri: publishedUrl('v9.9.9/hero-mobile.webp') });
        for (const [file, contents] of [
            ['demo-desktop.mp4', 'desktop-video'],
            ['demo-desktop-poster.webp', 'desktop-poster'],
            ['hero-mobile.webp', 'mobile-image'],
        ]) {
            expect(readFileSync(join(output, 'release-notes__v9.9.9__' + file), 'utf8')).toBe(contents);
        }
        expect(readFileSync(join(output, 'release-notes__v9.9.8__demo-mobile.mp4'), 'utf8')).toBe('older-video');
        expect(readFileSync(join(output, 'release-notes__v9.9.9__demo-mobile.mp4'), 'utf8')).toBe('mobile-video');
        writeFileSync(join(assetsDir, 'v9.9.9', 'orphan.webp'), 'orphan');
        const withOrphan = build();
        expect(withOrphan.status).toBe(1);
        expect(withOrphan.stderr).toContain('Found unreferenced authored asset file(s): v9.9.9/orphan.webp');
    });
});
