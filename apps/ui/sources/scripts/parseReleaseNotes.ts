#!/usr/bin/env tsx
/**
 * Builds the bundled release-notes manifest from authored sources under
 * `apps/ui/release-notes/releases/<releaseId>.json`.
 *
 * Validation:
 *   - JSON schema (zod) for each authored release.
 *   - Translation-key references must exist in every host locale bundle.
 *   - Remote media-key references must resolve to a present authored asset.
 *   - Bundled image-key references must resolve to the story-deck asset registry.
 *
 * Failure semantics: exits non-zero with a clear message so `yarn ota` blocks.
 */

import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';

import { z } from 'zod/mini';

import { SUPPORTED_LANGUAGE_CODES } from '../text/_all';

import {
    STORY_DECK_LIST_CARD_MAX_ROWS,
    STORY_DECK_MAX_CARDS,
} from '../changelog/releaseNotes/storyDeckCardLimits';
import { collectReleaseMediaKeys } from '../changelog/releaseNotes/releaseMediaKeys';
import { hasStoryDeckBundledImageAssetKey } from '../components/ui/storyDeck/storyDeckBundledAssetRegistry';

const ROOT = path.resolve(__dirname, '../../');
const RELEASES_DIR = path.join(ROOT, 'release-notes/releases');
const ASSETS_DIR = path.join(ROOT, 'release-notes/assets');
const OUT_PATH = path.join(ROOT, 'sources/changelog/releaseNotes/manifest.generated.json');
const OUT_ASSET_INDEX_PATH = path.join(ROOT, 'sources/changelog/releaseNotes/asset-index.generated.json');

const ListCardSchema = z.object({
    kind: z.literal('list'),
    titleKey: z.string().check(z.minLength(1)),
    rows: z.array(z.object({
        iconId: z.string().check(z.minLength(1)),
        titleKey: z.string().check(z.minLength(1)),
        bodyKey: z.string().check(z.minLength(1)),
    })).check(z.minLength(1), z.maxLength(STORY_DECK_LIST_CARD_MAX_ROWS)),
});

const ImageMediaOverrideSchema = z.object({
    localAssetKey: z.optional(z.string().check(z.minLength(1))),
    key: z.optional(z.string().check(z.minLength(1))),
    altKey: z.optional(z.string().check(z.minLength(1))),
}).check(z.superRefine((media, ctx) => {
    if (media.localAssetKey || media.key) return;
    ctx.addIssue({
        code: "custom",
        message: 'Image media override must include localAssetKey or key.',
        path: ['key'],
    });
}));

const ImageCardSchema = z.object({
    kind: z.literal('image'),
    titleKey: z.string().check(z.minLength(1)),
    bodyKey: z.string().check(z.minLength(1)),
    media: z.object({
        localAssetKey: z.optional(z.string().check(z.minLength(1))),
        key: z.optional(z.string().check(z.minLength(1))),
        altKey: z.string().check(z.minLength(1)),
        mobile: z.optional(ImageMediaOverrideSchema),
        desktop: z.optional(ImageMediaOverrideSchema),
    }).check(z.superRefine((media, ctx) => {
        if (media.localAssetKey || media.key) return;
        ctx.addIssue({
            code: "custom",
            message: 'Image media must include localAssetKey or key.',
            path: ['key'],
        });
    })),
});

const VideoMediaOverrideSchema = z.object({
    key: z.optional(z.string().check(z.minLength(1))),
    localPosterAssetKey: z.optional(z.string().check(z.minLength(1))),
    posterKey: z.optional(z.string().check(z.minLength(1))),
    accessibilityLabelKey: z.optional(z.string().check(z.minLength(1))),
    loop: z.optional(z.boolean()),
    muted: z.optional(z.boolean()),
}).check(z.superRefine((media, ctx) => {
    if (media.key || media.localPosterAssetKey || media.posterKey) return;
    ctx.addIssue({
        code: "custom",
        message: 'Video media override must include key, localPosterAssetKey, or posterKey.',
        path: ['key'],
    });
}));

const VideoCardSchema = z.object({
    kind: z.literal('video'),
    titleKey: z.string().check(z.minLength(1)),
    bodyKey: z.string().check(z.minLength(1)),
    media: z.object({
        key: z.string().check(z.minLength(1)),
        localPosterAssetKey: z.optional(z.string().check(z.minLength(1))),
        posterKey: z.optional(z.string().check(z.minLength(1))),
        accessibilityLabelKey: z.string().check(z.minLength(1)),
        loop: z.optional(z.boolean()),
        muted: z.optional(z.boolean()),
        mobile: z.optional(VideoMediaOverrideSchema),
        desktop: z.optional(VideoMediaOverrideSchema),
    }).check(z.superRefine((media, ctx) => {
        if (media.localPosterAssetKey || media.posterKey) return;
        ctx.addIssue({
            code: "custom",
            message: 'Video media must include localPosterAssetKey or posterKey.',
            path: ['posterKey'],
        });
    })),
});

const CardSchema = z.discriminatedUnion('kind', [
    ListCardSchema,
    ImageCardSchema,
    VideoCardSchema,
]);

const AuthoredReleaseSchema = z.object({
    releaseId: z.string().check(z.minLength(1)),
    versionLabel: z.string().check(z.minLength(1)),
    publishedAt: z.string().check(z.minLength(1)),
    titleKey: z.string().check(z.minLength(1)),
    subtitleKey: z.optional(z.string()),
    cards: z.array(CardSchema).check(z.minLength(1), z.maxLength(STORY_DECK_MAX_CARDS)),
    actions: z.optional(z.object({
        viewFullReleaseNotes: z.optional(z.boolean()),
    })),
});

type AuthoredRelease = z.infer<typeof AuthoredReleaseSchema>;
type AuthoredCard = z.infer<typeof CardSchema>;

type ReleaseNotesAssetIndexEntry = Readonly<{
    assetKey: string;
    releaseId: string;
    path: string;
    fileName: string;
    sha256: string;
    contentType: string;
    sizeBytes: number;
}>;

function readJson(filePath: string): unknown {
    const raw = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(raw);
}

function listAuthoredReleases(): AuthoredRelease[] {
    if (!fs.existsSync(RELEASES_DIR)) {
        return [];
    }
    const files = fs.readdirSync(RELEASES_DIR).filter((name) => name.endsWith('.json'));
    const releases: AuthoredRelease[] = [];
    for (const fileName of files) {
        const fullPath = path.join(RELEASES_DIR, fileName);
        let raw: unknown;
        try {
            raw = readJson(fullPath);
        } catch (error) {
            throw new Error(`Failed to read ${fullPath}: ${(error as Error).message}`);
        }
        const result = AuthoredReleaseSchema.safeParse(raw);
        if (!result.success) {
            throw new Error(
                `Invalid authored release at ${fullPath}: ${JSON.stringify(result.error.issues, null, 2)}`,
            );
        }
        releases.push(result.data);
    }
    return releases;
}

function collectTranslationKeyRefs(card: AuthoredCard): string[] {
    const keys: string[] = [card.titleKey];
    if (card.kind === 'list') {
        for (const row of card.rows) {
            keys.push(row.titleKey, row.bodyKey);
        }
    } else if (card.kind === 'image') {
        keys.push(card.bodyKey, card.media.altKey);
        if (card.media.mobile?.altKey) keys.push(card.media.mobile.altKey);
        if (card.media.desktop?.altKey) keys.push(card.media.desktop.altKey);
    } else {
        keys.push(card.bodyKey, card.media.accessibilityLabelKey);
        if (card.media.mobile?.accessibilityLabelKey) keys.push(card.media.mobile.accessibilityLabelKey);
        if (card.media.desktop?.accessibilityLabelKey) keys.push(card.media.desktop.accessibilityLabelKey);
    }
    return keys;
}

export async function collectReleaseNotesTranslationErrors(keys: ReadonlySet<string>): Promise<string[]> {
    const { getHostTranslationValue, preloadLocaleBundle, readLocaleBundle } = await import('../text/localeBundlesSync');
    await Promise.all(SUPPORTED_LANGUAGE_CODES.map(preloadLocaleBundle));

    const errors: string[] = [];
    for (const locale of SUPPORTED_LANGUAGE_CODES) {
        const bundle = readLocaleBundle(locale);
        if (!bundle) throw new Error(`Could not load locale ${locale}`);
        // Release notes render with tLoose, which only displays string leaves.
        const missing = [...keys].filter((key) => typeof getHostTranslationValue(bundle.host, key) !== 'string');
        if (missing.length > 0) {
            errors.push(`Locale ${locale} is missing translation keys: ${missing.join(', ')}`);
        }
    }
    return errors;
}

function listAuthoredAssetKeys(): Set<string> {
    if (!fs.existsSync(ASSETS_DIR)) return new Set();
    const result = new Set<string>();
    function walk(dir: string, prefix: string): void {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const fullPath = path.join(dir, entry.name);
            const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
            if (entry.isDirectory()) {
                walk(fullPath, rel);
            } else {
                result.add(rel);
            }
        }
    }
    walk(ASSETS_DIR, '');
    return result;
}

function collectBundledImageAssetKeyRefs(release: AuthoredRelease): string[] {
    const keys: string[] = [];
    for (const card of release.cards) {
        if (card.kind === 'image') {
            if (card.media.localAssetKey) keys.push(card.media.localAssetKey);
            if (card.media.mobile?.localAssetKey) keys.push(card.media.mobile.localAssetKey);
            if (card.media.desktop?.localAssetKey) keys.push(card.media.desktop.localAssetKey);
        } else if (card.kind === 'video') {
            if (card.media.localPosterAssetKey) keys.push(card.media.localPosterAssetKey);
            if (card.media.mobile?.localPosterAssetKey) keys.push(card.media.mobile.localPosterAssetKey);
            if (card.media.desktop?.localPosterAssetKey) keys.push(card.media.desktop.localPosterAssetKey);
        }
    }
    return keys;
}

function buildFlatPublishedFileName(releaseId: string, logicalPath: string): string {
    return `release-notes__${releaseId}__${logicalPath.replace(/\//g, '__')}`;
}

function inferContentType(fileName: string): string {
    const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
    switch (ext) {
        case 'png': return 'image/png';
        case 'jpg':
        case 'jpeg': return 'image/jpeg';
        case 'webp': return 'image/webp';
        case 'gif': return 'image/gif';
        case 'mp4': return 'video/mp4';
        case 'mov': return 'video/quicktime';
        case 'json': return 'application/json';
        default: return 'application/octet-stream';
    }
}

function sha256OfFileSync(filePath: string): string {
    return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function buildReleaseNotesAssetIndex(params: {
    releases: ReadonlyArray<AuthoredRelease>;
    assetsDir: string;
    assetBaseUrl: string;
    generatedAt: string;
}): {
    schemaVersion: 'v1';
    generatedAt: string;
    assetsBaseUrl: string;
    assets: Record<string, ReleaseNotesAssetIndexEntry>;
} {
    const assets: Record<string, ReleaseNotesAssetIndexEntry> = {};
    for (const release of params.releases) {
        for (const assetKey of collectReleaseMediaKeys(release)) {
            const logicalPath = assetKey.slice(release.releaseId.length + 1);
            const assetPath = path.join(params.assetsDir, assetKey);
            if (!fs.existsSync(assetPath)) {
                throw new Error(`Release ${release.releaseId} references missing asset: ${assetKey}`);
            }
            const fileStat = fs.statSync(assetPath);
            const fileName = buildFlatPublishedFileName(release.releaseId, logicalPath);
            assets[assetKey] = {
                assetKey,
                releaseId: release.releaseId,
                path: logicalPath,
                fileName,
                sha256: sha256OfFileSync(assetPath),
                contentType: inferContentType(fileName),
                sizeBytes: fileStat.size,
            };
        }
    }
    return {
        schemaVersion: 'v1',
        generatedAt: params.generatedAt,
        assetsBaseUrl: params.assetBaseUrl,
        assets,
    };
}

function buildManifest(releases: AuthoredRelease[]): {
    schemaVersion: 'v1';
    latestReleaseId: string | null;
    generatedAt: string;
    assetBaseUrl: string;
    releases: AuthoredRelease[];
} {
    // Sort by publishedAt descending; latestReleaseId from first.
    const sorted = [...releases].sort((a, b) => {
        const aTs = Date.parse(a.publishedAt);
        const bTs = Date.parse(b.publishedAt);
        if (Number.isNaN(aTs) || Number.isNaN(bTs)) {
            return a.releaseId.localeCompare(b.releaseId);
        }
        return bTs - aTs;
    });

    return {
        schemaVersion: 'v1',
        latestReleaseId: sorted.length > 0 ? sorted[0].releaseId : null,
        generatedAt: new Date().toISOString(),
        assetBaseUrl: process.env.HAPPIER_RELEASE_NOTES_ASSET_BASE_URL
            || 'https://github.com/happier-dev/happier-assets/releases/download/release-notes/',
        releases: sorted,
    };
}

async function main() {
    console.log('Parsing release notes...');
    const releases = listAuthoredReleases();
    const generatedAt = new Date().toISOString();
    const assetBaseUrl = process.env.HAPPIER_RELEASE_NOTES_ASSET_BASE_URL
        || 'https://github.com/happier-dev/happier-assets/releases/download/release-notes/';

    if (releases.length === 0) {
        console.warn('No authored releases found. Writing empty manifest.');
        fs.writeFileSync(OUT_PATH, `${JSON.stringify({
            schemaVersion: 'v1',
            latestReleaseId: null,
            generatedAt,
            assetBaseUrl,
            releases: [],
        }, null, 4)}\n`);
        fs.writeFileSync(OUT_ASSET_INDEX_PATH, `${JSON.stringify({
            schemaVersion: 'v1',
            generatedAt,
            assetsBaseUrl: assetBaseUrl,
            assets: {},
        }, null, 4)}\n`);
        return;
    }

    const allTranslationKeys = new Set<string>();
    for (const release of releases) {
        allTranslationKeys.add(release.titleKey);
        if (release.subtitleKey) allTranslationKeys.add(release.subtitleKey);
        for (const card of release.cards) {
            for (const key of collectTranslationKeyRefs(card)) {
                allTranslationKeys.add(key);
            }
        }
    }

    const errors = await collectReleaseNotesTranslationErrors(allTranslationKeys);

    // Validate media keys.
    const authoredAssets = listAuthoredAssetKeys();
    for (const release of releases) {
        for (const key of collectReleaseMediaKeys(release)) {
            if (!authoredAssets.has(key)) {
                errors.push(`Release ${release.releaseId} references missing asset: ${key}`);
            }
        }
        for (const key of collectBundledImageAssetKeyRefs(release)) {
            if (!hasStoryDeckBundledImageAssetKey(key)) {
                errors.push(`Release ${release.releaseId} references missing bundled story-deck image asset: ${key}`);
            }
        }
    }

    if (errors.length > 0) {
        console.error('Release notes validation failed:');
        for (const err of errors) console.error(`  - ${err}`);
        process.exit(1);
    }

    const manifest = {
        ...buildManifest(releases),
        generatedAt,
        assetBaseUrl,
    };
    const assetIndex = buildReleaseNotesAssetIndex({
        releases: manifest.releases,
        assetsDir: ASSETS_DIR,
        assetBaseUrl: manifest.assetBaseUrl,
        generatedAt: manifest.generatedAt,
    });
    fs.writeFileSync(OUT_PATH, `${JSON.stringify(manifest, null, 4)}\n`);
    fs.writeFileSync(OUT_ASSET_INDEX_PATH, `${JSON.stringify(assetIndex, null, 4)}\n`);
    console.log(`Wrote ${OUT_PATH}`);
    console.log(`Wrote ${OUT_ASSET_INDEX_PATH}`);
    console.log(`Latest release id: ${manifest.latestReleaseId ?? '(none)'}`);
    console.log(`Total releases: ${manifest.releases.length}`);
}

if (require.main === module) {
    main().catch((error: unknown) => {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    });
}

export { main as parseReleaseNotes };
export { buildReleaseNotesAssetIndex as buildReleaseNotesAssetIndexForTests };
