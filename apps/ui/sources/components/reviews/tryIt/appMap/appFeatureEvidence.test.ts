import { afterEach, describe, expect, it, vi } from 'vitest';
import { findReviewTryItStepV1, type ReviewTryItReportV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

import type { MediaPlayerFrameOptions, MediaPlayerVideoControls } from '@/components/workspaces/files/file/videoFrameAccess';
import { installImageAnnotationCanvasBoundary } from '@/dev/testkit/mocks/imageAnnotationCanvas';

import type { AppFeatureUpdate } from './appFeatureDiscoveries';
import { readAppFeatureMoments, resolveAppFeatureEvidence } from './appFeatureEvidence';
import { renderAppFeatureCover } from './renderAppFeatureCover';

vi.mock('@/components/workspaces/files/file/videoFrameAccess', () => ({
    withVideoFrameSource: (_uri: string, render: (controls: MediaPlayerVideoControls) => Promise<unknown>) => render({
        seekTo: () => {},
        readFrame: async (options?: MediaPlayerFrameOptions) => {
            if (options?.timeSeconds !== 0.228 || options.width !== undefined) throw new Error('Expected the source-size frame at 228 ms');
            return { width: dimensions.width, height: dimensions.height, timeSeconds: 0.228, uri: 'data:image/png;base64,AAAA' };
        },
    }),
}));

let dimensions = { width: 10, height: 7 };
afterEach(() => {
    dimensions = { width: 10, height: 7 };
    vi.unstubAllGlobals();
});

const step = {
    scenarioId: 'sale', stepId: 'open', targetId: 'main', attempt: 2, occurrence: 3, row: 'customer',
    title: 'Open the sale', verdict: 'passed' as const,
    actions: [{ requestId: 'open-request', actionId: 'browser.automation.click', status: 'succeeded' as const }],
    moments: [{ recordingId: 'film', chapterId: 'open-chapter' }],
};
const film = {
    recordingId: 'film', sessionId: 'tester', targetId: 'main', coverage: 'complete' as const,
    mediaRef: { refKind: 'sessionMedia' as const, mediaKind: 'video' as const, mediaId: 'video', mimeType: 'video/mp4', sizeBytes: 1200 },
    chapters: [{ v: 1 as const, chapterId: 'open-chapter', actionId: 'browser.automation.click', actionKind: 'click',
        startOffsetMs: 200, endOffsetMs: 290, status: 'succeeded' as const, requesterClass: 'agent' as const, diagnosticsRefs: [] }],
};
const report: ReviewTryItReportV1 = {
    v: 1, targets: [{ targetId: 'main', kind: 'browser' }], scenarios: [{ scenarioId: 'sale', title: 'Sale' }],
    sourceTurn: { sessionId: 'tester', startSeqInclusive: 6, endSeqInclusive: 12, invocationRecordId: 'turn' },
    steps: [step], recordings: [film], notCovered: [],
};
const source = { address: { reviewId: 'review', roundOrdinal: 5, reviewerId: 'reviewer' }, sessionId: 'tester', report };
const crop = { x: 16, y: 30, width: 640, height: 400 };
const update: AppFeatureUpdate = {
    seq: 9,
    discovery: {
        page: { name: 'sale', title: 'Sale', way: ['Open sale'], tests: [] },
        evidence: { requestId: 'open-request', targetId: 'main' },
        picture: { kind: 'request', requestId: 'open-request', crop },
    },
};

describe('App Map evidence', () => {
    it('holds a step address with its actual attempt, occurrence and row only once the report resolves the request', () => {
        expect(resolveAppFeatureEvidence(update, { ...source, report: { ...report, steps: [] } })).toEqual({});
        expect(resolveAppFeatureEvidence(update, { ...source, sessionId: 'other-tester' })).toEqual({});
        expect(resolveAppFeatureEvidence({ ...update, seq: 5 }, source)).toEqual({});
        expect(resolveAppFeatureEvidence(update, { ...source, report: { ...report, steps: [{ ...step, targetId: 'other-target' }] } })).toEqual({});
        expect(resolveAppFeatureEvidence(update, source)).toEqual({
            recording: { ...source.address, scenarioId: 'sale', stepId: 'open', targetId: 'main', attempt: 2, occurrence: 3, row: 'customer' },
            cover: { recording: film, chapterId: 'open-chapter', atMs: 290, crop },
        });
    });

    it('resolves a saved address from before size splitting to the same step', () => {
        const { recording } = resolveAppFeatureEvidence(update, source);
        expect(recording && findReviewTryItStepV1(report, recording)).toBe(step);
    });

    it('keeps the picture and unambiguous step address for both sizes of one tester', () => {
        const desktop = { ...step, targetId: 'desktop', scenarioId: 'refund',
            moments: [{ recordingId: 'desktop-film', chapterId: 'open-chapter' }] };
        const desktopFilm = { ...film, targetId: 'desktop', recordingId: 'desktop-film', sessionId: 'desktop-tester' };
        const desktopUpdate = { ...update, discovery: { ...update.discovery,
            page: { ...update.discovery.page, name: 'refund' },
            evidence: { ...update.discovery.evidence!, targetId: 'desktop' } } };
        const { sourceTurn, ...legacy } = report;
        const joined = { ...legacy, steps: [step, desktop], recordings: [film, desktopFilm],
            sourceTurnsByTarget: { main: sourceTurn!, desktop: { ...sourceTurn!, sessionId: 'desktop-tester' } } };
        const phone = resolveAppFeatureEvidence(update, { ...source, report: joined });
        const large = resolveAppFeatureEvidence(desktopUpdate, { ...source, sessionId: 'desktop-tester', report: joined });
        expect(phone.cover?.recording).toBe(film);
        expect(large.cover?.recording).toBe(desktopFilm);
        expect(phone.recording && findReviewTryItStepV1(joined, phone.recording)).toBe(step);
        expect(large.recording && findReviewTryItStepV1(joined, large.recording)).toBe(desktop);
        expect(resolveAppFeatureEvidence(desktopUpdate, { ...source, report: joined })).toEqual({});
    });

    it('leaves the cover open when a request matches repeated Actions and accepts a precise moment in that step', () => {
        const repeated = { ...step, actions: [...step.actions, { ...step.actions[0]!, requestId: 'another-click' }] };
        const matching = { ...source, report: { ...report, steps: [repeated] } };
        expect(resolveAppFeatureEvidence(update, matching)).not.toHaveProperty('cover');
        const picture = { kind: 'moment' as const, recordingId: 'film', chapterId: 'open-chapter', atMs: 228, crop };
        expect(resolveAppFeatureEvidence(update, matching, picture)).toMatchObject({ cover: { atMs: 228, crop } });
        expect(resolveAppFeatureEvidence(update, matching, { ...picture, atMs: 305 })).not.toHaveProperty('cover');
        expect(resolveAppFeatureEvidence(update, matching, { ...picture, chapterId: 'unrelated' })).not.toHaveProperty('cover');
    });

    it('offers the other recorded moments of the same feature, and none of a step that belongs to another one', () => {
        const later = { ...step, stepId: 'pay', actions: [], moments: [{ recordingId: 'film', chapterId: 'pay-chapter' }] };
        const other = { ...later, scenarioId: 'refund', stepId: 'refund', moments: [{ recordingId: 'film', chapterId: 'refund-chapter' }] };
        const chapters = [...film.chapters, { ...film.chapters[0]!, chapterId: 'pay-chapter', startOffsetMs: 300, endOffsetMs: 400 },
            { ...film.chapters[0]!, chapterId: 'refund-chapter', startOffsetMs: 500, endOffsetMs: 600 }];
        const offered = readAppFeatureMoments(update, { ...source, report: { ...report, steps: [{ ...step, moments: [...step.moments, ...later.moments] }, other], recordings: [{ ...film, chapters }] } });
        expect(offered.map(choice => choice.kind === 'moment' && choice.atMs)).toEqual([290, 400]);
    });

    it('renders the source pixels inside the 16:10 rectangle and refuses a crop outside the frame', async () => {
        const pixels = Uint8ClampedArray.from({ length: 10 * 7 * 4 }, (_, index) => index % 251);
        const canvas = installImageAnnotationCanvasBoundary({ width: 10, height: 7, pixels });
        const selection = { atMs: 228, crop: { x: 1, y: 1, width: 8, height: 5 } };

        expect(await renderAppFeatureCover('held-recording', selection)).toEqual({
            ok: true, width: 8, height: 5, png: new Uint8Array([9, 8, 7]),
        });
        expect(canvas.outputs[0]).toEqual(Uint8ClampedArray.from(
            Array.from({ length: 5 }, (_, y) => Array.from(pixels.slice(((y + 1) * 10 + 1) * 4, ((y + 1) * 10 + 9) * 4))).flat(),
        ));
        expect(await renderAppFeatureCover('held-recording', { ...selection, crop: { ...selection.crop, x: 10 } }))
            .toEqual({ ok: false, reason: 'invalidCrop' });
        expect(canvas.encodeCount()).toBe(1);
    });
    it.each([
        { crop: { x: 61, y: 1, width: 801, height: 500 }, expected: { x: 58, y: 0, width: 808, height: 505 } },
        { crop: { x: 701, y: 24, width: 299, height: 201 }, expected: { x: 672, y: 22, width: 328, height: 205 } },
        { crop: { x: 450, y: 100, width: 26, height: 121 }, expected: { x: 363, y: 98, width: 200, height: 125 } },
        { crop: { x: 0, y: 77, width: 1000, height: 250 }, expected: { x: 20, y: 0, width: 960, height: 600 } },
        { crop: { x: 986, y: 24, width: 20, height: 20 }, expected: { x: 40, y: 0, width: 960, height: 600 } },
    ])('fits a frame crop $crop inside the source', async ({ crop, expected }) => {
        dimensions = { width: 1000, height: 600 };
        const pixels = Uint8ClampedArray.from({ length: dimensions.width * dimensions.height * 4 }, (_, index) => index % 251);
        const canvas = installImageAnnotationCanvasBoundary({ ...dimensions, pixels });
        expect(await renderAppFeatureCover('held-recording', { atMs: 228, crop })).toMatchObject({
            ok: true, width: expected.width, height: expected.height,
        });
        const firstPixel = (expected.y * dimensions.width + expected.x) * 4;
        expect(canvas.outputs[0]?.slice(0, 4)).toEqual(pixels.slice(firstPixel, firstPixel + 4));
    });
});
