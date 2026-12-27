import { afterEach, describe, expect, it, vi } from 'vitest';

import { searchCopiedStockMedia } from './copyStockMedia';

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('searchCopiedStockMedia', () => {
    it('lets another search finish while an expired one is being read again', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const waiting = Promise.withResolvers<void>();
        let hold = false;
        const requested: string[] = [];
        vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
            const query = url.searchParams.get('q')!;
            requested.push(query);
            if (hold && query === 'compass') await Promise.race([waiting.promise, new Promise((_, reject) => {
                init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
            })]);
            return Response.json({ hits: [], totalHits: 0 });
        });
        const search = (query: string) => searchCopiedStockMedia('pixabay', { query }, 'key', new AbortController().signal);
        await search('compass');
        vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
        hold = true;
        const again = search('compass');
        await expect(search('lantern')).resolves.toMatchObject({ kind: 'results' });
        waiting.resolve();
        await expect(again).resolves.toMatchObject({ kind: 'results' });
        // Both answers are kept for the day the provider asks for.
        await search('compass');
        await search('lantern');
        expect(requested).toEqual(['compass', 'compass', 'lantern']);
    });
});
