import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as storedReadSchemaMod from '@happier-dev/protocol/json/storedReadSchema';
import type { PublicProfileReadResultV1 } from '@happier-dev/protocol/account/publicProfilePublication';

import { moderateCommunityIndex } from './moderation';
import { readCommunityIndexCatalog, readCommunityIndexListing, readCommunityIndexVersion } from './read';
import { parsePublicProfileRecord } from '@/app/account/profile/publicProfileStorage';
import { readPublicProfileFont, readPublicProfilePlanetFont } from '@/app/account/profile/render/publicProfileFonts';
import { renderPublicProfileSvg } from '@/app/account/profile/render/publicProfileSvg';
import { PUBLIC_PROFILE_PALETTES } from '@/app/account/profile/render/publicProfileEnvironment';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import * as sharpRuntime from '@/storage/blob/sharpRuntime';

describe('W27-F Server Public Profiles & Community Index cost contracts', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-w27f-cost-', initAuth: true, initEncrypt: true });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    it('reads the initialized catalog revision once and skips listing reads for a matching validator', async () => {
        await readCommunityIndexCatalog(undefined);
        const requests: string[] = [];
        const stop = observeSqliteRequests({
            before: ({ model, action }) => { requests.push(`${model}.${action}`); },
        });
        try {
            const catalog = await readCommunityIndexCatalog(undefined);
            expect(catalog.status).toBe('ready');
            expect(requests.filter(request => request === 'SimpleCache.findUnique')).toHaveLength(1);
            if (catalog.status !== 'ready') throw new Error('Expected catalog');
            requests.length = 0;
            expect(await readCommunityIndexCatalog(catalog.etag)).toEqual({ status: 'not_modified', etag: catalog.etag });
            expect(requests).toEqual(['SimpleCache.findUnique']);
        } finally {
            stop();
        }
    });

    it('reads Community Index versions without extra findUnique round-trips and moderates with 1 listing lookup', async () => {
        const [creator, operator] = await Promise.all([
            db.account.create({ data: { publicKey: 'w27f-creator', encryptionMode: 'plain' } }),
            db.account.create({ data: { publicKey: 'w27f-operator', homeRole: 'owner', encryptionMode: 'plain' } }),
        ]);

        const workflowPayload = {
            kind: 'workflow',
            version: '1.0.0',
            format: 'happier-workflow-bundle-v1',
            title: 'Weekly Review',
            workflow: { id: 'wf-1', name: 'Weekly Review', steps: [] },
        };
        const workflowListing = await db.communityIndexListing.create({
            data: {
                slug: 'w27f-weekly-review',
                kind: 'workflow',
                publisherAccountId: creator.id,
                publisherByline: 'Creator',
                title: 'Weekly Review',
                summary: 'Automated review',
                markdownDescription: '# Weekly Review',
                galleryKeys: [],
                tags: ['review'],
                license: 'MIT',
                status: 'live',
                versions: {
                    create: {
                        version: '1.0.0',
                        changelog: 'Initial',
                        payloadBytes: Buffer.from(JSON.stringify(workflowPayload), 'utf8'),
                        byteSize: BigInt(128),
                    },
                },
            },
        });

        const report = await db.communityIndexReport.create({
            data: {
                listingId: workflowListing.id,
                reporterAccountId: null,
                kind: 'abuse',
                details: 'Test report',
                status: 'open',
            },
        });

        const countOps = async <T>(fn: () => Promise<T>) => {
            const counts: Record<string, number> = {};
            const stop = observeSqliteRequests({
                before: ({ model, action }) => {
                    const key = model ? `${model}.${action}` : action;
                    counts[key] = (counts[key] ?? 0) + 1;
                },
            });
            try {
                const result = await fn();
                return { result, counts };
            } finally {
                stop();
            }
        };

        // 1. Cold version read (no If-None-Match): must NOT do a second CommunityIndexVersion.findUniqueOrThrow.
        const coldVersion = await countOps(() => readCommunityIndexVersion('w27f-weekly-review', '1.0.0', undefined));
        expect(coldVersion.result.status).toBe('ready');
        expect(coldVersion.counts['CommunityIndexVersion.findUniqueOrThrow'] ?? 0).toBe(0);

        // 2. Warm conditional version read (matching If-None-Match): still 304 without fetching payloadBytes separately.
        const etag = coldVersion.result.status === 'ready' ? coldVersion.result.etag : '';
        const warmVersion = await countOps(() => readCommunityIndexVersion('w27f-weekly-review', '1.0.0', etag));
        expect(warmVersion.result.status).toBe('not_modified');
        expect(warmVersion.counts['CommunityIndexVersion.findUniqueOrThrow'] ?? 0).toBe(0);

        // 3. Moderation restrict & restore: 1 CommunityIndexListing.findUnique each instead of 2 sequential lookups of the same row.
        const restrictOp = await countOps(() =>
            moderateCommunityIndex(operator.id, { operation: 'restrict', slug: 'w27f-weekly-review', reason: 'policy' }),
        );
        expect(restrictOp.result.status).toBe(200);
        expect(restrictOp.counts['CommunityIndexListing.findUnique'] ?? 0).toBe(1);

        const restoreOp = await countOps(() =>
            moderateCommunityIndex(operator.id, { operation: 'restore', slug: 'w27f-weekly-review', reason: 'resolved' }),
        );
        expect(restoreOp.result.status).toBe(200);
        expect(restoreOp.counts['CommunityIndexListing.findUnique'] ?? 0).toBe(1);

        // 4. Moderation dismiss: 0 separate CommunityIndexListing.findUnique after CommunityIndexReport.findUnique.
        const dismissOp = await countOps(() =>
            moderateCommunityIndex(operator.id, { operation: 'dismiss', reportId: report.id, reason: 'reviewed' }),
        );
        expect(dismissOp.result.status).toBe(200);
        expect(dismissOp.counts['CommunityIndexListing.findUnique'] ?? 0).toBe(0);
    });

    it('skips workflow preview payload reads on conditional 304 listing hits while keeping distinct projection ETags', async () => {
        const creator = await db.account.create({ data: { publicKey: 'w27f-preview-creator', encryptionMode: 'plain' } });
        const workflowPayload = {
            kind: 'workflow',
            definition: {
                version: 1,
                inputs: [],
                defaults: {},
                blocks: [{
                    kind: 'group',
                    id: 'release',
                    name: 'Release',
                    body: [{
                        kind: 'step',
                        id: 'review',
                        name: 'Review changes',
                        document: { text: 'Check diff', references: [], attachments: [] },
                    }],
                }],
            },
        };
        const slug = 'w27f-workflow-preview-304';
        await db.communityIndexListing.create({
            data: {
                slug,
                kind: 'workflow',
                publisherAccountId: creator.id,
                publisherByline: 'Creator',
                title: 'Workflow Preview',
                summary: 'Preview test',
                markdownDescription: '# Preview',
                galleryKeys: [],
                tags: ['release'],
                license: 'MIT',
                status: 'live',
                versions: {
                    create: {
                        version: '1.0.0',
                        changelog: 'Initial',
                        payloadBytes: Buffer.from(JSON.stringify(workflowPayload), 'utf8'),
                        byteSize: BigInt(256),
                    },
                },
            },
        });

        const countOps = async <T>(fn: () => Promise<T>) => {
            const counts: Record<string, number> = {};
            const stop = observeSqliteRequests({
                before: ({ model, action }) => {
                    const key = model ? `${model}.${action}` : action;
                    counts[key] = (counts[key] ?? 0) + 1;
                },
            });
            try {
                const result = await fn();
                return { result, counts };
            } finally {
                stop();
            }
        };

        const coldPreview = await countOps(() => readCommunityIndexListing(slug, undefined, { includeWorkflowPreview: true }));
        expect(coldPreview.result.status).toBe('ready');
        if (coldPreview.result.status !== 'ready') throw new Error('Expected ready listing');
        expect(coldPreview.result.value.workflowPreview).toEqual([
            { nodeId: 'release', parentNodeId: null, label: 'Release' },
            { nodeId: 'review', parentNodeId: 'release', label: 'Review changes' },
        ]);
        expect(coldPreview.counts['CommunityIndexVersion.findUniqueOrThrow'] ?? 0).toBe(1);
        const previewEtag = coldPreview.result.etag;

        // Warm 304 hit must skip fetching/parsing payloadBytes for workflowPreview.
        const warmPreview304 = await countOps(() => readCommunityIndexListing(slug, previewEtag, { includeWorkflowPreview: true }));
        expect(warmPreview304.result).toEqual({ status: 'not_modified', etag: previewEtag });
        expect(warmPreview304.counts['CommunityIndexVersion.findUniqueOrThrow'] ?? 0).toBe(0);

        // Distinct projections must never share ETags across includeWorkflowPreview or includeListingDetails.
        const withoutPreview = await countOps(() => readCommunityIndexListing(slug, previewEtag, { includeWorkflowPreview: false }));
        expect(withoutPreview.result.status).toBe('ready');
        if (withoutPreview.result.status !== 'ready') throw new Error('Expected ready plain listing');
        expect(withoutPreview.result.etag).not.toBe(previewEtag);
        expect(withoutPreview.result.value.workflowPreview).toBeUndefined();
        expect(withoutPreview.counts['CommunityIndexVersion.findUniqueOrThrow'] ?? 0).toBe(0);

        const withDetails = await countOps(() => readCommunityIndexListing(slug, previewEtag, { includeWorkflowPreview: true, includeListingDetails: true }));
        expect(withDetails.result.status).toBe('ready');
        if (withDetails.result.status !== 'ready') throw new Error('Expected ready details listing');
        expect(withDetails.result.etag).not.toBe(previewEtag);
        expect(withDetails.result.value.tags).toEqual(['release']);

        const withDetails304 = await countOps(() => readCommunityIndexListing(slug, withDetails.result.status === 'ready' ? withDetails.result.etag : undefined, { includeWorkflowPreview: true, includeListingDetails: true }));
        expect(withDetails304.result.status).toBe('not_modified');
        expect(withDetails304.counts['CommunityIndexVersion.findUniqueOrThrow'] ?? 0).toBe(0);
    });

    it('precompiles public-profile stored read schemas once instead of rebuilding 6 schemas per parsePublicProfileRecord call', () => {
        const spy = vi.spyOn(storedReadSchemaMod, 'createStoredReadSchema');
        const now = new Date('2026-12-07T00:00:00.000Z');
        const row = {
            accountId: 'acct_pp_cost',
            state: 'draft',
            removedAt: null,
            removedByAccountId: null,
            removalReason: null,
            policyJson: JSON.stringify({
                indexable: false,
                fields: {
                    bio: false, links: false, projects: false, tokens: true,
                    activeDays: true, streak: false, agentTime: false,
                    mergedPrs: false, peakParallel: false, models: false, agents: false,
                },
            }),
            metadataJson: JSON.stringify({
                disclosure: { bio: null, links: [], projects: [] },
                projectSelections: [],
            }),
            queryJson: JSON.stringify({ period: { kind: 'relative', days: 30 } }),
            snapshotJson: null,
            layoutJson: JSON.stringify({ v: 1, items: [] }),
            appearanceJson: JSON.stringify({ atmosphere: { source: 'none' }, theme: 'auto' }),
            publishedAt: null,
            createdAt: now,
            updatedAt: now,
        } as Parameters<typeof parsePublicProfileRecord>[0];

        try {
            // Warm once so lazy protocol thunks resolve, then verify 10 repeated parses trigger 0 stored-schema rebuilds
            // (BEFORE: 50 calls across 10 parses; AFTER: 0 calls across 10 parses).
            parsePublicProfileRecord(row);
            spy.mockClear();
            for (let i = 0; i < 10; i += 1) {
                parsePublicProfileRecord(row);
            }
            expect(spy.mock.calls.length).toBe(0);
        } finally {
            spy.mockRestore();
        }
    });

    it('caches immutable bundled public-profile font reads instead of hitting disk on every render call', async () => {
        // Warm once to settle first-process read, then verify subsequent reads reuse the exact cached Buffer without re-reading disk.
        const firstRegular = await readPublicProfileFont('regular');
        const firstPlanet = await readPublicProfilePlanetFont();
        expect(firstRegular.bytes.length).toBeGreaterThan(0);
        expect(firstPlanet.bytes.length).toBeGreaterThan(0);

        for (let i = 0; i < 12; i += 1) {
            const regular = await readPublicProfileFont('regular');
            const planet = await readPublicProfilePlanetFont();
            expect(regular).toBe(firstRegular);
            expect(regular.bytes).toBe(firstRegular.bytes);
            expect(planet).toBe(firstPlanet);
            expect(planet.bytes).toBe(firstPlanet.bytes);
        }
    });

    it('overlaps independent glyph renders in renderPublicProfileSvg instead of awaiting every text box serially', async () => {
        const realSharp = await sharpRuntime.loadSharp();
        let activeTextRenders = 0;
        let peakTextRenders = 0;
        const wrappedSharp = ((...args: Parameters<typeof realSharp>) => {
            const first = args[0] as { text?: unknown } | undefined;
            const instance = realSharp(...args);
            if (first && typeof first === 'object' && 'text' in first && first.text) {
                const origPng = instance.png.bind(instance);
                instance.png = ((...pngArgs: Parameters<typeof origPng>) => {
                    const pngInst = origPng(...pngArgs);
                    const origToBuffer = pngInst.toBuffer.bind(pngInst);
                    pngInst.toBuffer = (async (...bufArgs: Parameters<typeof origToBuffer>) => {
                        activeTextRenders += 1;
                        peakTextRenders = Math.max(peakTextRenders, activeTextRenders);
                        await new Promise(resolve => setTimeout(resolve, 15));
                        try {
                            return await (origToBuffer as (...a: unknown[]) => Promise<unknown>)(...bufArgs);
                        } finally {
                            activeTextRenders -= 1;
                        }
                    }) as typeof origToBuffer;
                    return pngInst;
                }) as typeof origPng;
            }
            return instance;
        }) as typeof realSharp;

        const spy = vi.spyOn(sharpRuntime, 'loadSharp').mockResolvedValue(wrappedSharp);
        const now = Date.now();
        const published: PublicProfileReadResultV1 = {
            kind: 'published',
            view: {
                v: 1,
                handle: 'w27f',
                indexable: true,
                service: { displayName: 'Happier', publicBaseUrl: 'https://happier.dev' },
                state: 'published',
                identity: {
                    name: 'Ada Lovelace',
                    sinceMs: now - 86_400_000,
                    avatar: { kind: 'planet', reason: 'account_image_unavailable' },
                },
                metadata: { links: [], projects: [] },
                snapshot: {
                    v: 1,
                    computedAtMs: now,
                    period: { startMs: now - 30 * 86_400_000, endMs: now, timeZoneOffsetMinutes: 0 },
                    coverage: { status: 'partial', method: 'runtime' },
                    fieldCoverage: {},
                    facts: { tokens: 123456, activeDays: 14, currentStreakDays: 7 },
                },
                layout: { v: 1, items: [] },
                appearance: { atmosphere: { source: 'none' }, theme: 'light' },
                urls: {
                    page: 'https://happier.dev/@w27f',
                    json: 'https://happier.dev/v1/public/profiles/w27f',
                    badgeBase: 'https://happier.dev/@w27f/badge',
                    card: 'https://happier.dev/@w27f/card.svg',
                    og: 'https://happier.dev/@w27f/og.png',
                    report: 'mailto:abuse@happier.dev',
                },
            },
        };
        const labels = {
            brand: 'Happier',
            paused: 'Paused',
            unavailable: 'Unavailable',
            empty: 'No activity',
            supporter: () => 'Supporter',
            period: () => 'Last 30 days',
            synced: () => 'Synced just now',
            metricLabel: (m: string) => m,
            formatMetric: (_m: string, v: number) => String(v),
        };
        try {
            const svg = await renderPublicProfileSvg(published, {
                kind: 'card',
                theme: 'light',
                labels,
                palette: PUBLIC_PROFILE_PALETTES,
            });
            expect(svg).toContain('<svg');
            // 9 independent card text glyphs overlap via Promise.all (BEFORE: 3 from fallback init, 1 during serial summary).
            expect(peakTextRenders).toBeGreaterThanOrEqual(6);
        } finally {
            spy.mockRestore();
        }
    });
});
