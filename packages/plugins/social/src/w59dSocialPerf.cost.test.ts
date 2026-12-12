import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { SOCIAL_SCHEDULED_POST_ACTION_V1, type ActionExecutionOptions } from '@happier-dev/plugin-sdk/actions';
import { weeklyLearning } from './workflows.js';
import { describeSocialWhen } from './ui/model.js';

afterEach(() => vi.restoreAllMocks());

function createConcurrencyTracker() {
    let inFlight = 0;
    let maxInFlight = 0;
    const wait = () => new Promise<void>((resolve) => setImmediate(resolve));
    return {
        get maxInFlight() {
            return maxInFlight;
        },
        async track<T>(fn: () => Promise<T>): Promise<T> {
            inFlight += 1;
            if (inFlight > maxInFlight) maxInFlight = inFlight;
            try {
                await wait();
                return await fn();
            } finally {
                inFlight -= 1;
            }
        },
    };
}

describe('W59-D Social performance cost contracts', () => {
    it('weeklyLearning overlaps feedbackMetrics action calls with bounded concurrency while preserving exact post order', async () => {
        const tracker = createConcurrencyTracker();
        const now = Date.UTC(2026, 7, 15, 12, 0, 0);
        const publishedAt = now - 50 * 3_600_000; // within [48h, 72h] feedback window
        const account = {
            service: { pluginId: 'happier.social', localId: 'bluesky' },
            accountId: 'did:plc:alice',
        };
        const rows = Array.from({ length: 12 }, (_, index) => ({
            rowId: `row-${index}`,
            revision: 1,
            value: {
                id: `row-${index}`,
                account,
                parts: [{ text: `Post ${index}` }],
                scheduledAt: publishedAt,
                automationId: null,
                outcome: {
                    status: 'published',
                    publishedAt,
                    posts: [{
                        id: `post-${index}`,
                        url: `https://bsky.app/profile/alice/post/${index}`,
                    }],
                },
            },
        }));

        let savedBody = '';
        const context = {
            invokedAtMs: now,
            signal: new AbortController().signal,
            services: {
                storage: {
                    account: {
                        collection: () => ({
                            async query() {
                                return { rows, nextCursor: null };
                            },
                        }),
                    },
                },
                actions: {
                    async execute(ref: string | { localId: string }, payload: Record<string, unknown>, options?: ActionExecutionOptions) {
                        if (ref === 'artifact.create') {
                            savedBody = String(payload.body ?? '');
                            return { artifactId: 'art-weekly' };
                        }
                        if (ref === SOCIAL_SCHEDULED_POST_ACTION_V1.list) {
                            options?.cloudSocialPost?.openedPage?.({ rows: [] });
                            return { count: 0 };
                        }
                        return tracker.track(async () => ({
                            status: 'available',
                            counts: { likes: Number(String(payload.postId).split('-')[1]) + 10 },
                        }));
                    },
                },
            },
        } as unknown as PluginInvocationContext;

        const result = await weeklyLearning({}, context);
        expect(result).toEqual({ artifactId: 'art-weekly', posts: 12 });
        // Exact deterministic order preserved
        const lines = savedBody.split('\n').filter((line) => line.startsWith('- https://bsky.app/'));
        expect(lines).toHaveLength(12);
        expect(lines[0]).toBe('- https://bsky.app/profile/alice/post/0 · likes 10');
        expect(lines[11]).toBe('- https://bsky.app/profile/alice/post/11 · likes 21');
        // On HEAD: serial loop yields maxInFlight = 1; after: bounded concurrency = 6.
        expect(tracker.maxInFlight).toBeGreaterThanOrEqual(4);
        expect(tracker.maxInFlight).toBeLessThanOrEqual(6);
    });

    it('Social UI dateTimeFormatter cache invalidates cleanly when Intl.DateTimeFormat constructor identity changes (Hermes-safe)', () => {
        const OrigDtf = Intl.DateTimeFormat;
        let count1 = 0;
        const Spy1 = vi.fn(function (this: unknown, ...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
            count1 += 1;
            return new OrigDtf(...args);
        }) as unknown as typeof Intl.DateTimeFormat;
        vi.stubGlobal('Intl', { ...Intl, DateTimeFormat: Spy1 });

        const now = Date.UTC(2026, 7, 15, 12, 0, 0);
        describeSocialWhen(now - 3600_000, now, 'en-US', 'UTC');
        const afterFirst = count1;
        expect(afterFirst).toBeGreaterThanOrEqual(1);

        // Swap Intl.DateTimeFormat constructor identity (e.g. Hermes polyfill or test stub)
        let count2 = 0;
        const Spy2 = vi.fn(function (this: unknown, ...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
            count2 += 1;
            return new OrigDtf(...args);
        }) as unknown as typeof Intl.DateTimeFormat;
        vi.stubGlobal('Intl', { ...Intl, DateTimeFormat: Spy2 });

        describeSocialWhen(now - 3600_000, now, 'en-US', 'UTC');
        // On HEAD: cache ignores constructor identity so count2 === 0; after: cache invalidates so count2 >= 1.
        expect(count2).toBeGreaterThanOrEqual(1);
    });
});
