import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { backoff } from '@/utils/timing/time';
import { HappyError } from '@/utils/errors/errors';
import { FeedResponseSchema, FeedItem } from '@/sync/domains/social/feedTypes';
import { log } from '@/log';
import { createServerFetchForActiveServer, type ServerFetch } from '@/sync/http/client';
import {
    buildHttpConditionalCacheKey,
    deleteConditionalHttpCacheEntry,
    readConditionalHttpCache,
    resolveHttpConditionalScope,
    runCoalescedConditionalHttpRequest,
    writeConditionalHttpCache,
} from '@/sync/api/httpConditionalCache';

type FeedResult = { items: FeedItem[]; hasMore: boolean };

/**
 * Fetch user's feed with pagination
 */
export async function fetchFeed(
    credentials: AuthCredentials,
    options?: {
        limit?: number;
        before?: string;
        after?: string;
        retry?: 'default' | 'none';
        request?: ServerFetch;
    }
): Promise<{ items: FeedItem[]; hasMore: boolean }> {
    const request = options?.request ?? createServerFetchForActiveServer();
    const params = new URLSearchParams();
    if (options?.limit) params.set('limit', options.limit.toString());
    if (options?.before) params.set('before', options.before);
    if (options?.after) params.set('after', options.after);

    const url = `/v1/feed${params.toString() ? `?${params}` : ''}`;
    const scope = resolveHttpConditionalScope({
        namespace: 'feed',
        token: credentials.token,
        credentials,
        request,
    });
    const cacheKey = buildHttpConditionalCacheKey(scope, url);

    const run = async (): Promise<FeedResult> => {
        log.log(`📰 Fetching feed: ${url}`);
        const cached = readConditionalHttpCache<FeedResult>(cacheKey);
        const response = await request(url, {
            method: 'GET',
            headers: {
                'Authorization': `Bearer ${credentials.token}`,
                ...(cached ? { 'If-None-Match': cached.etag } : {}),
            }
        }, { includeAuth: false, retry: options?.retry });

        if (response.status === 304 && cached) {
            return { items: [...cached.value.items], hasMore: cached.value.hasMore };
        }

        if (!response.ok) {
            if (response.status === 401 || response.status === 403 || response.status === 404) {
                deleteConditionalHttpCacheEntry(cacheKey);
            }
            if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
                let message = 'Failed to fetch feed';
                try {
                    const error = await response.json();
                    if (error?.error) message = error.error;
                } catch {
                    // ignore
                }
                throw new HappyError(message, false);
            }
            throw new Error(`Failed to fetch feed: ${response.status}`);
        }

        const data = await response.json();
        const parsed = FeedResponseSchema.safeParse(data);

        if (!parsed.success) {
            console.error('Failed to parse feed response:', parsed.error);
            throw new Error('Invalid feed response format');
        }

        // Add counter field from cursor
        const itemsWithCounter: FeedItem[] = parsed.data.items.map(item => ({
            ...item,
            counter: parseInt(item.cursor.substring(2), 10) // Extract counter from cursor format "0-{counter}"
        }));

        const result: FeedResult = {
            items: itemsWithCounter,
            hasMore: parsed.data.hasMore
        };
        const etag = response.headers?.get?.('etag')?.trim();
        writeConditionalHttpCache(scope, cacheKey, etag ? { etag, value: result } : null);
        return result;
    };

    const result = await runCoalescedConditionalHttpRequest(
        cacheKey,
        () => (options?.retry === 'none' ? run() : backoff(run)),
    );
    return { items: [...result.items], hasMore: result.hasMore };
}
