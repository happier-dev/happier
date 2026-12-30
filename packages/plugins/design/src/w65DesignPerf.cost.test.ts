import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { projectDesignLinkReview, type DesignLinkReviewComment } from './actions/designCommentActions.js';
import { sanitizeDesignSvgBytes } from './artifacts/designMediaImport.js';
import type { DesignWorkV1 } from './artifacts/designWorkV1.js';
import { loadPreviousLinkReviewHistory } from './ui/editor/designLinkReviewHistory.js';
import { designDateLabel } from './ui/native/designCatalog.js';
import { designLocale, setDesignTranslations } from './ui/designText.js';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('W65-PLUGINS-P6 Design performance cost contracts', () => {
    it('caches Intl.DateTimeFormat across projectDesignLinkReview and designDateLabel and resets on constructor swap', () => {
        const OrigDtf = Intl.DateTimeFormat;
        let constructions = 0;
        const DtfSpy = vi.fn(function (this: unknown, ...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
            constructions += 1;
            return new OrigDtf(...args);
        }) as unknown as typeof Intl.DateTimeFormat;
        vi.stubGlobal('Intl', { ...Intl, DateTimeFormat: DtfSpy });

        const work = { roots: [], frames: {}, nodes: {} } as unknown as DesignWorkV1;
        const comments: DesignLinkReviewComment[] = Array.from({ length: 80 }, (_, idx) => ({
            id: `c-${idx}`,
            ...(idx > 0 ? { replyTo: 'c-0' } : {}),
            createdAt: 1_700_000_000_000 + idx * 60_000,
            hidden: false,
            author: idx % 2 === 0 ? 'guest' : 'owner',
            content: {
                parts: [{ t: 'text', text: `Comment ${idx}` }],
                publicReview: { name: idx % 2 === 0 ? 'Alex' : 'Owner' },
            },
        }));

        const toLocaleTimeSpy = vi.spyOn(Date.prototype, 'toLocaleTimeString');
        const toLocaleDateSpy = vi.spyOn(Date.prototype, 'toLocaleDateString');

        const threads = projectDesignLinkReview(comments, { artifactId: 'art-1', shareId: 'share-1' }, work);
        expect(threads).toHaveLength(1);
        expect(threads[0]!.messages).toHaveLength(80);

        const now = Date.UTC(2026, 11, 10, 12, 0, 0);
        for (let i = 0; i < 60; i += 1) {
            const label = designDateLabel(now - (i + 3) * 86_400_000, now);
            expect(label.length).toBeGreaterThan(0);
        }

        // On HEAD: calls Date.prototype.toLocaleTimeString 80 times and toLocaleDateString 60 times;
        // after: 0 toLocale* calls and <= 2 cached Intl.DateTimeFormat constructions.
        expect(toLocaleTimeSpy).toHaveBeenCalledTimes(0);
        expect(toLocaleDateSpy).toHaveBeenCalledTimes(0);
        expect(constructions).toBeLessThanOrEqual(2);

        // Constructor identity swap invalidates cache cleanly
        let constructions2 = 0;
        const DtfSpy2 = vi.fn(function (this: unknown, ...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
            constructions2 += 1;
            return new OrigDtf(...args);
        }) as unknown as typeof Intl.DateTimeFormat;
        vi.stubGlobal('Intl', { ...Intl, DateTimeFormat: DtfSpy2 });
        designDateLabel(now - 5 * 86_400_000, now);
        expect(constructions2).toBe(1);
    });

    it('reuses old catalog date formatters within each language and switches them when the host locale changes', () => {
        const previousLocale = designLocale();
        onTestFinished(() => setDesignTranslations({ locale: previousLocale ?? 'en-US', translations: {} }));
        const DateTimeFormat = Intl.DateTimeFormat;
        const now = Date.UTC(2026, 11, 10, 12);
        const olderDates = [Date.UTC(2026, 11, 5, 12), Date.UTC(2026, 10, 20, 12)];
        const options = { month: 'short', day: 'numeric' } as const;
        const expected = (locale: string) => {
            const formatter = new DateTimeFormat(locale, options);
            return olderDates.map(date => formatter.format(date));
        };
        const format = vi.fn(function (this: unknown, ...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
            return new DateTimeFormat(...args);
        });
        vi.stubGlobal('Intl', { ...Intl, DateTimeFormat: format });

        setDesignTranslations({ locale: 'en-US', translations: {} });
        expect(olderDates.map(date => designDateLabel(date, now))).toEqual(expected('en-US'));
        expect(format).toHaveBeenCalledTimes(1);

        setDesignTranslations({ locale: 'fr-FR', translations: {} });
        expect(olderDates.map(date => designDateLabel(date, now))).toEqual(expected('fr-FR'));
        expect(format).toHaveBeenCalledTimes(2);
    });

    it('loadPreviousLinkReviewHistory overlaps historical discussion reads concurrently while preserving order', async () => {
        let inFlight = 0;
        let peakInFlight = 0;
        const ids = ['d-1', 'd-2', 'd-3', 'd-4', 'd-5'];

        const result = await loadPreviousLinkReviewHistory({
            artifactId: 'art-1',
            fetchHistory: async () => ({
                discussions: ids.map((id) => ({ id })),
                next: null,
            }),
            readDiscussion: async (discussionId) => {
                inFlight += 1;
                if (inFlight > peakInFlight) peakInFlight = inFlight;
                await new Promise((resolve) => setTimeout(resolve, 15));
                inFlight -= 1;
                return {
                    messages: [{
                        id: `m-${discussionId}`,
                        createdAt: 1_700_000_000_000,
                        replyTo: null,
                        producer: { kind: 'public_share_guest' },
                        content: {
                            parts: [{ t: 'text', text: `Body ${discussionId}` }],
                            publicReview: { name: 'Reviewer' },
                        },
                    }],
                };
            },
        });

        expect(result.entries.map((entry) => entry.discussionId)).toEqual(ids);
        // On HEAD: serial for-of loop has peakInFlight === 1; after: >= 4.
        expect(peakInFlight).toBeGreaterThanOrEqual(4);
    });

    it('sanitizeDesignSvgBytes reuses module-level TextDecoder and TextEncoder without per-call constructions', () => {
        const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>');
        const OrigDecoder = globalThis.TextDecoder;
        const OrigEncoder = globalThis.TextEncoder;
        let decoderCount = 0;
        let encoderCount = 0;
        vi.stubGlobal('TextDecoder', vi.fn(function (this: unknown, ...args: ConstructorParameters<typeof TextDecoder>) {
            decoderCount += 1;
            return new OrigDecoder(...args);
        }));
        vi.stubGlobal('TextEncoder', vi.fn(function (this: unknown) {
            encoderCount += 1;
            return new OrigEncoder();
        }));

        for (let i = 0; i < 20; i += 1) {
            const out = sanitizeDesignSvgBytes(svgBytes);
            expect(out.byteLength).toBeGreaterThan(0);
        }
        expect(decoderCount).toBe(0);
        expect(encoderCount).toBe(0);
    });
});
